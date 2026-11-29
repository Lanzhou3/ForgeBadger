import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import express from "express";
import { z } from "zod";

import { signJwt } from "../src/auth/jwt.js";
import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { createCopilotRoutes } from "../src/routes/copilot.js";
import { recentHandoffs, runHandoff, writeHandoff } from "../src/services/agent/handoffs.js";
import { createCopilotOrchestrator } from "../src/services/agent/orchestrator.js";
import type { AgentLlmRequest } from "../src/services/agent/orchestrator-types.js";
import { CopilotProjectMemory, KEEP_PROJECT_MEMORY_REVISIONS, MAX_PROJECT_MEMORY_CHARS } from "../src/services/agent/project-memory.js";
import { CopilotRunLedger } from "../src/services/agent/run-ledger.js";
import { listRunTrace } from "../src/services/agent/run-trace.js";
import { createAgentToolRegistry, type AgentTool } from "../src/services/agent/tool-registry.js";
import { computeToolSurface } from "../src/services/agent/tool-surface.js";
import { createPlatformTools } from "../src/services/agent/tools/index.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";
import { migratedDb } from "./helpers/fleet-fixture.js";

const stateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-project-memory-")));
process.env.FORGEBADGER_STATE_DIR = stateRoot;
after(() => fs.rmSync(stateRoot, { recursive: true, force: true }));

const masterKey = "a".repeat(32);
const jwtSecret = "b".repeat(32);
let operateRuns = 0;
const operateTool: AgentTool = {
  name: "test_change_project", description: "Test-only project change", risk: "operate", requiresApproval: false,
  inputSchema: z.object({}).strict(), async execute() { operateRuns += 1; return { changed: true }; }
};
const registry = createAgentToolRegistry([...createPlatformTools(), operateTool]);

type Script = (call: number, request: AgentLlmRequest) => string;

function setup(script: Script = () => "done") {
  const db = migratedDb();
  const users = new UserRepository(db);
  const userId = users.create(`memory-${Math.random()}@example.test`, "hash").id;
  const otherUserId = users.create(`memory-other-${Math.random()}@example.test`, "hash").id;
  const dir = fs.mkdtempSync(path.join(stateRoot, "project-"));
  const projectId = new ProjectRepository(db, userId).create({ name: path.basename(dir), path: dir, aiTool: "" }).id;
  const ledger = new CopilotRunLedger(db, userId);
  const requests: AgentLlmRequest[] = [];
  let calls = 0;
  const orchestrator = createCopilotOrchestrator({ db, masterKey, eventBus: new ForgeBadgerEventBus(), toolRegistry: registry,
    llm: {
      async stream(request) { requests.push(request); return { message: script(calls++, request) }; },
      async summarize() { return ""; },
      async generateTitle() { return ""; }
    } });
  return { db, userId, otherUserId, projectId, ledger, orchestrator, requests };
}

const toolCall = (request: AgentLlmRequest, id: string, name: string, args: unknown) =>
  request.onEvent({ type: "tool_call", toolCall: { id, name, arguments: JSON.stringify(args) } } as never);
const contextWith = (request: AgentLlmRequest, prefix: string) => request.messages.find(message => message.content.startsWith(prefix))?.content;
/** The test operate call parks for the owner like any operate call; approve it and let the run finish. */
async function approveAll(env: ReturnType<typeof setup>, runId: string) {
  for (const action of env.ledger.log.listPendingActions(runId).filter(item => item.status === "pending"))
    await env.orchestrator.resumeAfterApproval({ userId: env.userId, runId, actionId: action.id, approved: true });
}
const handoff = { done: "Rewrote the handler", evidence: ["pnpm test: 12 passed"], next: ["Wire the UI"], blockers: [] };

describe("copilot project memory", () => {
  it("keeps every write as a revision, skips unchanged content, caps length and prunes old revisions", () => {
    const { db, userId, otherUserId, projectId } = setup();
    try {
      const memory = new CopilotProjectMemory(db, userId);
      assert.equal(memory.current(projectId), undefined);
      assert.equal(memory.write(projectId, { content: " Use pnpm. ", author: "copilot", reason: "learned" }).revision, 1);
      assert.equal(memory.write(projectId, { content: "Use pnpm.", author: "copilot" }).revision, 1, "unchanged content writes nothing");
      const second = memory.write(projectId, { content: "Use pnpm.\nTests: node --test", author: "owner", baseRevision: 1 });
      assert.deepEqual([second.revision, second.author], [2, "owner"]);
      assert.throws(() => memory.write(projectId, { content: "stale", author: "owner", baseRevision: 1 }), /changed since it was loaded/);
      assert.throws(() => memory.write(projectId, { content: "x".repeat(MAX_PROJECT_MEMORY_CHARS + 1), author: "copilot" }), /limited to/);
      assert.throws(() => new CopilotProjectMemory(db, otherUserId).write(projectId, { content: "intrude", author: "owner" }), /Project not found/);
      for (let index = 0; index < KEEP_PROJECT_MEMORY_REVISIONS + 5; index++) memory.write(projectId, { content: `v${index}`, author: "copilot" });
      const revisions = memory.revisions(projectId);
      assert.equal(revisions.length, KEEP_PROJECT_MEMORY_REVISIONS);
      assert.equal(revisions[0]!.revision, KEEP_PROJECT_MEMORY_REVISIONS + 7);
      assert.equal(db.prepare("SELECT count(*) FROM copilot_project_memory WHERE project_id=?").pluck().get(projectId), KEEP_PROJECT_MEMORY_REVISIONS);
    } finally { db.close(); }
  });

  it("keeps one handoff per run and lists the latest per project", () => {
    const { db, userId, projectId, ledger } = setup();
    try {
      const conversationId = ledger.log.createConversation("h").id;
      for (const runId of ["run-a", "run-b"]) writeHandoff(db, userId, { projectId, conversationId, runId }, { ...handoff, done: `done ${runId}` });
      writeHandoff(db, userId, { projectId, conversationId, runId: "run-a" }, { ...handoff, done: "rewritten a" });
      assert.equal(runHandoff(db, userId, "run-a")!.done, "rewritten a");
      assert.deepEqual(recentHandoffs(db, userId, projectId).map(item => item.done).sort(), ["done run-b", "rewritten a"]);
    } finally { db.close(); }
  });

  it("shows the tools only to top-level project runs outside Plan Mode, channels and sub-runs", () => {
    const visible = (input: Parameters<typeof computeToolSurface>[0]) => {
      const names = computeToolSurface(input, { registry, hasSessionManager: false }).visible.map(tool => tool.name);
      return [names.includes("update_project_memory"), names.includes("write_handoff")];
    };
    assert.deepEqual(visible({ projectId: "p" }), [true, true]);
    assert.deepEqual(visible({ projectId: "p", goalId: "f", fleet: true }), [true, true]);
    assert.deepEqual(visible({}), [false, false]);
    assert.deepEqual(visible({ projectId: "p", mode: "plan" }), [false, false]);
    assert.deepEqual(visible({ projectId: "p", channelScope: { channelId: "c" } as never }), [false, false]);
    assert.deepEqual(visible({ projectId: "p", executionMode: "research" }), [false, false]);
  });

  it("carries the memory and the latest handoffs in the prefix of runs on the project only", async () => {
    const { db, userId, projectId, ledger, orchestrator, requests } = setup();
    try {
      new CopilotProjectMemory(db, userId).write(projectId, { content: "Never edit generated files.", author: "owner" });
      const old = ledger.log.createConversation("old").id;
      writeHandoff(db, userId, { projectId, conversationId: old, runId: "earlier" }, handoff);
      const fresh = ledger.log.createConversation("fresh").id;
      await orchestrator.runTurn({ userId, conversationId: fresh, projectId, userText: "continue", mode: "execute" });
      assert.match(contextWith(requests[0]!, "Project memory") ?? "", /Never edit generated files/);
      assert.match(contextWith(requests[0]!, "Recent handoffs") ?? "", /Wire the UI/);
      const plain = ledger.log.createConversation("plain").id;
      await orchestrator.runTurn({ userId, conversationId: plain, userText: "hi", mode: "execute" });
      assert.equal(contextWith(requests[1]!, "Project memory"), undefined);
      assert.equal(contextWith(requests[1]!, "Recent handoffs"), undefined);
    } finally { db.close(); }
  });

  it("lets Copilot replace the memory through the tool, scoped to the run's project", async () => {
    const { db, userId, projectId, ledger, orchestrator } = setup((call, request) => {
      if (call === 0) toolCall(request, "m1", "update_project_memory", { content: "Build: pnpm -r build", reason: "found the build command" });
      return call === 0 ? "" : "noted";
    });
    try {
      const conversationId = ledger.log.createConversation("m").id;
      const runId = await orchestrator.runTurn({ userId, conversationId, projectId, userText: "remember the build", mode: "execute" });
      const current = new CopilotProjectMemory(db, userId).current(projectId)!;
      assert.deepEqual([current.content, current.author, current.runId, current.reason], ["Build: pnpm -r build", "copilot", runId, "found the build command"]);
      assert.equal(ledger.get(runId)!.status, "completed");
      assert.equal(runHandoff(db, userId, runId), undefined, "a memory write alone owes no handoff");
    } finally { db.close(); }
  });

  it("forces one handoff call after a run that changed things, then completes without another model call", async () => {
    operateRuns = 0;
    const env = setup((call, request) => {
      if (call === 0) toolCall(request, "op", "test_change_project", {});
      if (call === 2) toolCall(request, "h", "write_handoff", handoff);
      return call === 1 ? "All changed." : "";
    });
    const { db, userId, projectId, ledger, orchestrator, requests } = env;
    try {
      const conversationId = ledger.log.createConversation("work").id;
      const runId = await orchestrator.runTurn({ userId, conversationId, projectId, userText: "change it", mode: "execute" });
      await approveAll(env, runId);
      assert.equal(operateRuns, 1);
      assert.equal(requests.length, 3, "one extra model call, none after the handoff");
      assert.deepEqual(requests[2]!.tools.map(tool => tool.name), ["write_handoff"]);
      assert.match(requests[2]!.messages.at(-1)!.content, /Call write_handoff now/);
      assert.equal(ledger.get(runId)!.status, "completed");
      assert.equal(runHandoff(db, userId, runId)!.done, handoff.done);
      assert.ok(listRunTrace(db, userId, runId).some(entry => entry.event === "handoff_requested"));
      const replies = ledger.log.listMessages(conversationId).filter(message => message.role === "assistant" && message.kind === "text");
      assert.deepEqual(replies.map(message => message.content).filter(Boolean), ["All changed."]);
    } finally { db.close(); }
  });

  it("asks only once, and never for read-only runs or runs that already wrote a handoff", async () => {
    const ignoring = setup((call, request) => {
      if (call === 0) toolCall(request, "op", "test_change_project", {});
      return call === 0 ? "" : "Changed.";
    });
    try {
      const conversationId = ignoring.ledger.log.createConversation("ignore").id;
      const runId = await ignoring.orchestrator.runTurn({ userId: ignoring.userId, conversationId, projectId: ignoring.projectId, userText: "change", mode: "execute" });
      await approveAll(ignoring, runId);
      assert.equal(ignoring.requests.length, 3, "the model ignored the request: the run still completes");
      assert.equal(ignoring.ledger.get(runId)!.status, "completed");
    } finally { ignoring.db.close(); }

    const reading = setup();
    try {
      const conversationId = reading.ledger.log.createConversation("read").id;
      await reading.orchestrator.runTurn({ userId: reading.userId, conversationId, projectId: reading.projectId, userText: "explain", mode: "execute" });
      assert.equal(reading.requests.length, 1);
    } finally { reading.db.close(); }

    const diligent = setup((call, request) => {
      if (call === 0) { toolCall(request, "op", "test_change_project", {}); toolCall(request, "h", "write_handoff", handoff); }
      return call === 0 ? "" : "Done.";
    });
    try {
      const conversationId = diligent.ledger.log.createConversation("diligent").id;
      const runId = await diligent.orchestrator.runTurn({ userId: diligent.userId, conversationId, projectId: diligent.projectId, userText: "change", mode: "execute" });
      await approveAll(diligent, runId);
      assert.equal(diligent.ledger.get(runId)!.status, "completed");
      assert.equal(diligent.requests.length, 2);
    } finally { diligent.db.close(); }
  });

  it("serves the memory to its owner: read, edit with conflict detection, restore and revisions", async () => {
    const { db, userId, otherUserId, projectId } = setup();
    const app = express();
    app.locals.jwtSecret = jwtSecret;
    app.use(express.json());
    app.use("/api/v1/copilot", createCopilotRoutes({ db, masterKey, eventBus: new ForgeBadgerEventBus() }));
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/copilot/projects/${projectId}/memory`;
      const headers = (who = userId) => ({ Authorization: `Bearer ${signJwt({ userId: who, email: "x@example.test" }, jwtSecret)}`, "Content-Type": "application/json" });
      const put = (body: unknown, who = userId) => fetch(base, { method: "PUT", headers: headers(who), body: JSON.stringify(body) });
      const empty = await (await fetch(base, { headers: headers() })).json() as { data: { memory: null; maxChars: number } };
      assert.deepEqual(empty.data, { memory: null, maxChars: MAX_PROJECT_MEMORY_CHARS });

      const first = await put({ content: "Owner rule", baseRevision: 0 });
      assert.equal(first.status, 200);
      assert.equal(((await first.json()) as { data: { memory: { revision: number } } }).data.memory.revision, 1);
      new CopilotProjectMemory(db, userId).write(projectId, { content: "Copilot rewrite", author: "copilot" });
      const stale = await put({ content: "Owner edit", baseRevision: 1 });
      assert.equal(stale.status, 409);
      assert.equal((await put({ content: "x".repeat(MAX_PROJECT_MEMORY_CHARS + 1), baseRevision: 2 })).status, 422);
      assert.equal((await put({ content: 5, baseRevision: 2 })).status, 400);
      const restored = await put({ content: "Owner rule", baseRevision: 2, restoredFrom: 1 });
      const memory = ((await restored.json()) as { data: { memory: { revision: number; reason: string; author: string } } }).data.memory;
      assert.deepEqual([memory.revision, memory.reason, memory.author], [3, "Restored revision 1", "owner"]);
      const revisions = await (await fetch(`${base}/revisions`, { headers: headers() })).json() as { data: { revisions: Array<{ revision: number }> } };
      assert.deepEqual(revisions.data.revisions.map(item => item.revision), [3, 2, 1]);

      assert.equal((await fetch(base, { headers: headers(otherUserId) })).status, 404);
      assert.equal((await put({ content: "intrude", baseRevision: 3 }, otherUserId)).status, 404);
      assert.equal((await fetch(`${base}/revisions`, { headers: headers(otherUserId) })).status, 404);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      db.close();
    }
  });
});

describe("0162 merges the fleet memo into the project memory", () => {
  it("turns each fleet-scope note into revision 1 of its project's memory and keeps task and member notes", () => {
    const source = fileURLToPath(new URL("../src/db/migrations/", import.meta.url));
    const dir = fs.mkdtempSync(path.join(stateRoot, "migrations-"));
    fs.cpSync(source, dir, { recursive: true });
    fs.rmSync(path.join(dir, "0162_copilot_project_memory.sql"));
    const journalPath = path.join(dir, "meta", "_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    journal.entries = journal.entries.filter(entry => entry.tag < "0162_copilot_project_memory");
    fs.writeFileSync(journalPath, JSON.stringify(journal));

    const db = new Database(":memory:");
    try {
      db.pragma("foreign_keys=ON");
      migrate(drizzle(db), { migrationsFolder: dir });
      const userId = new UserRepository(db as never).create("merge@example.test", "hash").id;
      const projectId = new ProjectRepository(db as never, userId).create({ name: "merge", path: path.join(stateRoot, "merge"), aiTool: "" }).id;
      db.prepare("INSERT INTO copilot_conversations(id,user_id,status,mode,created_at,updated_at) VALUES('conv',?,'active','execute',1,1)").run(userId);
      db.prepare(`INSERT INTO fleets(id,user_id,project_id,conversation_id,title,created_at,updated_at) VALUES('fleet',?,?,'conv','Fleet',1,1)`).run(userId, projectId);
      const note = db.prepare("INSERT INTO fleet_notes(id,user_id,fleet_id,scope,ref_id,body,updated_at) VALUES(?,?,?,?,?,?,?)");
      note.run("n1", userId, "fleet", "fleet", "", "Fleet memo body", 1_700_000_000_000);
      note.run("n2", userId, "fleet", "member", "claude-a", "Member memo", 1);

      migrate(drizzle(db), { migrationsFolder: source });
      const current = new CopilotProjectMemory(db as never, userId).current(projectId)!;
      assert.deepEqual([current.revision, current.content, current.author, current.reason], [1, "Fleet memo body", "copilot", "Merged from the fleet memo"]);
      assert.deepEqual(db.prepare("SELECT scope FROM fleet_notes ORDER BY scope").pluck().all(), ["member"]);
    } finally { db.close(); }
  });
});
