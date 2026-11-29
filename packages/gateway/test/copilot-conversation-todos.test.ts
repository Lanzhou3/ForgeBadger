import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import express from "express";
import { signJwt } from "../src/auth/jwt.js";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { createCopilotRoutes } from "../src/routes/copilot.js";
import { readConversationTodos, todosContextMessage, writeConversationTodos } from "../src/services/agent/conversation-todos.js";
import { createCopilotOrchestrator } from "../src/services/agent/orchestrator.js";
import type { AgentLlmRequest } from "../src/services/agent/orchestrator-types.js";
import { CopilotRunLedger } from "../src/services/agent/run-ledger.js";
import { createAgentToolRegistry } from "../src/services/agent/tool-registry.js";
import { computeToolSurface } from "../src/services/agent/tool-surface.js";
import { createPlatformTools } from "../src/services/agent/tools/index.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";
import { addGitProject, createTestFleet, migratedDb } from "./helpers/fleet-fixture.js";

const stateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-todos-")));
process.env.FORGEBADGER_STATE_DIR = stateRoot;
after(() => fs.rmSync(stateRoot, { recursive: true, force: true }));

const masterKey = "a".repeat(32);
const jwtSecret = "b".repeat(32);
const registry = createAgentToolRegistry(createPlatformTools());
const list = [
  { title: "Read the code", status: "completed" as const },
  { title: "Rewrite the handler", status: "in_progress" as const },
  { title: "Add tests", status: "pending" as const }
];

type Script = (call: number, request: AgentLlmRequest) => string;

function setup(script: Script) {
  const db = migratedDb();
  const users = new UserRepository(db);
  const userId = users.create(`todos-${Math.random()}@example.test`, "hash").id;
  const otherUserId = users.create(`todos-other-${Math.random()}@example.test`, "hash").id;
  const ledger = new CopilotRunLedger(db, userId);
  let calls = 0;
  const orchestrator = createCopilotOrchestrator({ db, masterKey, eventBus: new ForgeBadgerEventBus(), toolRegistry: registry,
    llm: {
      async stream(request) { return { message: script(calls++, request) }; },
      async summarize() { return ""; },
      async generateTitle() { return ""; }
    } });
  return { db, userId, otherUserId, ledger, orchestrator };
}

const toolCall = (request: AgentLlmRequest, id: string, name: string, args: unknown) =>
  request.onEvent({ type: "tool_call", toolCall: { id, name, arguments: JSON.stringify(args) } } as never);
const todoContext = (request: AgentLlmRequest) => request.messages.find(message => message.content.startsWith("Current todo list"))?.content;
const toolNames = (request: AgentLlmRequest) => request.tools.map(tool => tool.name);

describe("copilot conversation todos", () => {
  it("lets an Execute run replace the list and feeds the open list back on later calls", async () => {
    const seen: AgentLlmRequest[] = [];
    const { db, userId, ledger, orchestrator } = setup((call, request) => {
      seen.push(request);
      if (call === 0) toolCall(request, "t1", "update_todos", { todos: list });
      return call === 0 ? "" : "done";
    });
    try {
      const conversationId = ledger.log.createConversation("todos").id;
      const runId = await orchestrator.runTurn({ userId, conversationId, userText: "do the work", mode: "execute" });
      assert.ok(toolNames(seen[0]!).includes("update_todos"));
      assert.equal(todoContext(seen[0]!), undefined, "no list yet");
      assert.match(todoContext(seen[1]!) ?? "", /Rewrite the handler/);
      const stored = readConversationTodos(db, userId, conversationId)!;
      assert.deepEqual(stored.todos, list);
      assert.ok(stored.updatedAt);
      const result = ledger.steps(runId).find(step => step.tool_call_id === "t1")!;
      assert.match(result.result_json ?? "", /"progress":"1\/3"/);
    } finally { db.close(); }
  });

  it("validates the list: at most one in_progress, at most 30 items, and an empty list clears it", async () => {
    const { db, userId, ledger } = setup(() => "");
    try {
      const conversationId = ledger.log.createConversation("v").id;
      assert.throws(() => writeConversationTodos(db, userId, conversationId,
        [{ title: "a", status: "in_progress" }, { title: "b", status: "in_progress" }]), /At most one todo/);
      assert.throws(() => writeConversationTodos(db, userId, conversationId,
        Array.from({ length: 31 }, (_, index) => ({ title: `t${index}`, status: "pending" as const }))));
      assert.ok(writeConversationTodos(db, userId, conversationId, list));
      assert.ok(writeConversationTodos(db, userId, conversationId, []));
      assert.deepEqual(readConversationTodos(db, userId, conversationId)?.todos, []);
      assert.equal(db.prepare("SELECT todos_json FROM copilot_conversations WHERE id=?").pluck().get(conversationId), null);
    } finally { db.close(); }
  });

  it("drops the list from model context once every item is completed", () => {
    const { db, userId, ledger } = setup(() => "");
    try {
      const conversationId = ledger.log.createConversation("done").id;
      writeConversationTodos(db, userId, conversationId, list);
      assert.match(todosContextMessage(db, userId, conversationId) ?? "", /Add tests/);
      writeConversationTodos(db, userId, conversationId, list.map(todo => ({ ...todo, status: "completed" as const })));
      assert.equal(todosContextMessage(db, userId, conversationId), undefined);
    } finally { db.close(); }
  });

  it("hides update_todos from Plan Mode, fleet runs and sub-runs, and the tool refuses them itself", async () => {
    const surface = (input: Parameters<typeof computeToolSurface>[0]) =>
      computeToolSurface(input, { registry, hasSessionManager: false }).visible.some(tool => tool.name === "update_todos");
    assert.equal(surface({ mode: "execute" }), true);
    assert.equal(surface({ source: "reactive" }), true);
    assert.equal(surface({ mode: "plan" }), false);
    assert.equal(surface({ goalId: "fleet-1", fleet: true }), false);
    assert.equal(surface({ executionMode: "research" }), false);
    assert.equal(surface({ executionMode: "coding" }), false);

    const { db, userId, ledger } = setup(() => "");
    try {
      const conversationId = ledger.log.createConversation("refuse").id;
      const tool = registry.tools.get("update_todos")!;
      const runId = ledger.admit({ userId, conversationId, userText: "x" }, 16);
      const base = { db, userId, masterKey, runId, conversationId };
      await assert.rejects(tool.execute({ todos: list }, { ...base, mode: "plan" }), /COPILOT_TODOS_UNAVAILABLE|only available/);
      await assert.rejects(tool.execute({ todos: list }, { ...base, executionMode: "research" }), /only available/);
      const { projectId } = addGitProject(db, userId);
      const { fleet } = createTestFleet(db, userId, projectId);
      const fleetRun = ledger.admit({ userId, conversationId: fleet.conversation_id, userText: "x", goalId: fleet.id }, 16);
      await assert.rejects(tool.execute({ todos: list }, { ...base, runId: fleetRun }), /only available/);
      assert.deepEqual(readConversationTodos(db, userId, conversationId)?.todos, []);
    } finally { db.close(); }
  });

  it("serves the list over GET /conversations/:id/todos to its owner only", async () => {
    const { db, userId, otherUserId, ledger } = setup(() => "");
    const app = express();
    app.locals.jwtSecret = jwtSecret;
    app.use(express.json());
    app.use("/api/v1/copilot", createCopilotRoutes({ db, masterKey, eventBus: new ForgeBadgerEventBus() }));
    const server = app.listen(0);
    try {
      const port = (server.address() as { port: number }).port;
      const conversationId = ledger.log.createConversation("route").id;
      writeConversationTodos(db, userId, conversationId, list);
      const get = (asUser: string) => fetch(`http://127.0.0.1:${port}/api/v1/copilot/conversations/${conversationId}/todos`,
        { headers: { Authorization: `Bearer ${signJwt({ userId: asUser, email: "x@example.test" }, jwtSecret)}` } });
      const mine = await get(userId);
      assert.equal(mine.status, 200);
      const body = await mine.json() as { code: number; data: { todos: unknown; updatedAt: string | null } };
      assert.deepEqual(body.data.todos, list);
      assert.ok(body.data.updatedAt);
      assert.equal((await get(otherUserId)).status, 404);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      db.close();
    }
  });
});
