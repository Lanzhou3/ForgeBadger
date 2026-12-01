import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import express from "express";

import { signJwt } from "../src/auth/jwt.js";
import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { createAcpRoutes } from "../src/routes/acp.js";
import type { AcpAgentDefinition } from "../src/services/acp/acp-agents.js";
import { AcpRuntimeManager } from "../src/services/acp/acp-manager.js";
import type { AcpSessionDetail, AcpTimelineItem } from "../src/services/acp/acp-types.js";
import { ForgeBadgerEventBus, type ForgeBadgerEvent } from "../src/services/event-bus.js";

const secret = "0123456789abcdef0123456789abcdef";

function createTestDb(stateDir: string): Database.Database {
  const db = new Database(path.join(stateDir, "test.db"));
  db.pragma("foreign_keys = ON");
  migrate(drizzle(db), {
    migrationsFolder: path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/db/migrations"),
  });
  return db;
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

/**
 * A scripted ACP agent. MOCK_MODE=auth fails session/new with -32000.
 * Prompts containing "permission" ask for approval; "slow" waits for cancel.
 * session/load replays one history message (which the client must ignore).
 */
const MOCK_AGENT = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const mode = process.env.MOCK_MODE || "";
let pendingPromptId = null;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const update = (u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "remote-1", update: u } });
const finish = (reason) => { const id = pendingPromptId; pendingPromptId = null; send({ jsonrpc: "2.0", id, result: { stopReason: reason } }); };
const modes = { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }] };
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "mock", title: "Mock Agent", version: "1.2.3" },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
      authMethods: [{ id: "login", name: "Log in", description: "Run mock login" }] } });
    return;
  }
  if (msg.method === "session/new") {
    if (mode === "auth") { send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } }); return; }
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "remote-1", modes } });
    update({ sessionUpdate: "available_commands_update", availableCommands: [
      { name: "review", description: "Review changes", input: { hint: "target" } },
      ...Array.from({ length: 249 }, (_, i) => ({ name: "cmd-" + i, description: "Command " + i })),
    ] });
    return;
  }
  if (msg.method === "session/load") {
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REPLAYED HISTORY" } });
    send({ jsonrpc: "2.0", id: msg.id, result: { modes } });
    return;
  }
  if (msg.method === "session/set_mode") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    pendingPromptId = msg.id;
    const blocks = msg.params.prompt;
    const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
    const images = blocks.filter((b) => b.type === "image");
    const imageNote = images.length ? " [" + images.length + " image " + images.map((i) => i.mimeType).join(",") + "]" : "";
    update({ sessionUpdate: "plan", entries: [{ content: "Inspect", priority: "high", status: "in_progress" }] });
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking " } });
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hard" } });
    update({ sessionUpdate: "tool_call", toolCallId: "tc-1", title: "Edit a.ts", kind: "edit", status: "pending",
      locations: [{ path: "/w/a.ts", line: 3 }], rawInput: { path: "a.ts" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "in_progress",
      content: [{ type: "diff", path: "/w/a.ts", oldText: "a", newText: "b" }] });
    if (text.includes("permission")) {
      send({ jsonrpc: "2.0", id: 9001, method: "session/request_permission", params: { sessionId: "remote-1",
        toolCall: { toolCallId: "tc-1" },
        options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }, { optionId: "always", kind: "allow_always", name: "Always" },
          { optionId: "no", kind: "reject_once", name: "Reject" }] } });
      return;
    }
    if (text.includes("slow")) return;
    update({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed" });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done " + text + imageNote } });
    finish("end_turn");
    return;
  }
  if (msg.id === 9001) {
    const outcome = msg.result && msg.result.outcome;
    if (outcome && outcome.outcome === "cancelled") return;
    update({ sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: outcome.optionId === "no" ? "failed" : "completed" });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "picked " + outcome.optionId } });
    finish("end_turn");
    return;
  }
  if (msg.method === "session/cancel" && pendingPromptId !== null) {
    finish("cancelled");
  }
});
`;

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, label: string): Promise<T> {
  let last: T | undefined;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    last = await read();
    if (ok(last)) return last;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`timed out waiting for ${label}: ${JSON.stringify(last)?.slice(0, 600)}`);
}

describe("ACP runtime", () => {
  const cleanupDirs: string[] = [];
  let db: Database.Database;
  let manager: AcpRuntimeManager;
  let server: http.Server;
  let baseUrl: string;
  let ownerToken: string;
  let otherToken: string;
  let projectId: string;
  let eventBus: ForgeBadgerEventBus;
  let storeDir: string;
  let agents: AcpAgentDefinition[];
  const events: ForgeBadgerEvent[] = [];

  async function mount(): Promise<void> {
    manager = new AcpRuntimeManager({ db, eventBus, agents, storeDir });
    const app = express();
    // Mirrors the route-scoped limit in server.ts so pasted images parse.
    app.use(express.json({ limit: "16mb" }));
    app.locals.jwtSecret = secret;
    app.locals.db = db;
    app.use("/api/v1/acp", createAcpRoutes(manager));
    server = http.createServer(app);
    baseUrl = await listen(server);
  }

  async function unmount(): Promise<void> {
    await manager.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async function api<T = unknown>(method: string, route: string, body?: unknown, token = ownerToken) {
    const res = await fetch(`${baseUrl}/api/v1/acp${route}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json()) as { data: T; details?: { code: string } };
    return { status: res.status, data: json.data, code: json.details?.code };
  }

  const detail = async (id: string, since?: number) =>
    (await api<{ session: AcpSessionDetail }>("GET", `/sessions/${id}${since ? `?since=${since}` : ""}`)).data.session;

  async function createSession(agentId = "mock", prompt?: string): Promise<string> {
    const res = await api<{ session: AcpSessionDetail }>("POST", "/sessions", { projectId, agentId, ...(prompt ? { prompt } : {}) });
    assert.equal(res.status, 201);
    assert.equal(res.data.session.status, "initializing");
    return res.data.session.id;
  }

  const kinds = (timeline: AcpTimelineItem[]) => timeline.map((item) => item.kind);

  beforeEach(async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-acp-test-")));
    cleanupDirs.push(tmp);
    const stateDir = path.join(tmp, "state");
    const projectDir = path.join(tmp, "project");
    storeDir = path.join(tmp, "acp-sessions");
    fs.mkdirSync(stateDir, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });
    const script = path.join(tmp, "mock-agent.cjs");
    fs.writeFileSync(script, MOCK_AGENT);

    db = createTestDb(stateDir);
    const users = new UserRepository(db);
    const owner = users.create("acp-owner@example.com", "hash");
    const other = users.create("acp-other@example.com", "hash");
    ownerToken = signJwt({ userId: owner.id, email: owner.email }, secret);
    otherToken = signJwt({ userId: other.id, email: other.email }, secret);
    projectId = new ProjectRepository(db, owner.id).create({ name: "ACP Project", path: projectDir, aiTool: "codex" }).id;

    events.length = 0;
    eventBus = new ForgeBadgerEventBus();
    eventBus.on("event", (event: ForgeBadgerEvent) => events.push(event));
    agents = [
      { id: "mock", cliId: "codex", label: "Mock", support: "native", launch: [{ command: process.execPath, args: [script] }] },
      { id: "mock-auth", cliId: null, label: "Mock Auth", support: "native",
        launch: [{ command: process.execPath, args: [script], env: { MOCK_MODE: "auth" } }] },
      { id: "missing", cliId: null, label: "Missing", support: "bridge",
        launch: [{ command: "/nonexistent/acp-bridge", args: [] }], installHint: "npm i -g missing-acp" },
      { id: "none", cliId: null, label: "None", support: "unsupported", launch: [], unsupportedReason: "no acp" },
    ];
    await mount();
  });

  afterEach(async () => {
    await unmount();
    db.close();
    while (cleanupDirs.length > 0) fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  });

  it("lists agents with availability and install hints", async () => {
    const res = await api<{ agents: Array<{ id: string; available: boolean; installHint?: string; support: string }> }>("GET", "/agents");
    const byId = Object.fromEntries(res.data.agents.map((agent) => [agent.id, agent]));
    assert.equal(byId.mock?.available, true);
    assert.equal(byId.missing?.available, false);
    assert.equal(byId.missing?.installHint, "npm i -g missing-acp");
    assert.equal(byId.none?.support, "unsupported");

    const missing = await api("POST", "/sessions", { projectId, agentId: "missing" });
    assert.equal(missing.status, 409);
    assert.equal(missing.code, "ACP_AGENT_NOT_INSTALLED");
    const none = await api("POST", "/sessions", { projectId, agentId: "none" });
    assert.equal(none.status, 400);
  });

  it("runs a non-blocking turn with permission, timeline, deltas and tenant isolation", async () => {
    const id = await createSession();
    const ready = await waitFor(() => detail(id), (s) => s.status === "idle", "idle");
    assert.equal(ready.agentInfo?.name, "Mock Agent");
    assert.equal(ready.capabilities.loadSession, true);
    assert.equal(ready.modes?.currentId, "default");
    const withCommands = await waitFor(() => detail(id), (s) => s.commands.length > 0, "commands");
    assert.equal(withCommands.commands[0]?.name, "review");
    // OpenCode already publishes ~200; the list must not be truncated at that scale.
    assert.equal(withCommands.commands.length, 250);

    assert.equal((await api("GET", `/sessions/${id}`, undefined, otherToken)).status, 404);

    const sent = await api<{ session: { status: string } }>("POST", `/sessions/${id}/prompt`, { text: "needs permission" });
    assert.equal(sent.status, 202);

    const waiting = await waitFor(() => detail(id), (s) => s.status === "awaiting_permission", "permission");
    const permission = waiting.timeline.find((item) => item.kind === "permission");
    assert.ok(permission && permission.kind === "permission");
    assert.equal(permission.title, "Edit a.ts");
    assert.deepEqual(permission.options.map((o) => o.kind), ["allow_once", "allow_always", "reject_once"]);
    assert.equal(waiting.pendingPermissionCount, 1);
    assert.ok(events.some((e) => e.type === "session_notification" && e.notificationType === "permission_prompt"));

    const bad = await api("POST", `/sessions/${id}/permissions/${permission.id}`, { optionId: "nope" });
    assert.equal(bad.status, 400);
    const ok = await api("POST", `/sessions/${id}/permissions/${permission.id}`, { optionId: "always" });
    assert.equal(ok.status, 200);

    const done = await waitFor(() => detail(id), (s) => s.status === "idle" && s.turnCount === 1, "turn end");
    assert.deepEqual(kinds(done.timeline), ["user", "plan", "thought", "tool", "permission", "agent", "turn_end"]);
    const tool = done.timeline.find((item) => item.kind === "tool");
    assert.ok(tool && tool.kind === "tool");
    assert.equal(tool.status, "completed");
    assert.equal(tool.toolKind, "edit");
    assert.deepEqual(tool.content[0], { type: "diff", path: "/w/a.ts", oldText: "a", newText: "b" });
    assert.equal(tool.locations[0]?.line, 3);
    const thought = done.timeline.find((item) => item.kind === "thought");
    assert.equal(thought && thought.kind === "thought" ? thought.text : "", "Thinking hard");
    const resolved = done.timeline.find((item) => item.kind === "permission");
    assert.equal(resolved && resolved.kind === "permission" ? resolved.state : "", "approved");
    assert.equal(done.title, "needs permission");
    await waitFor(
      async () => events.filter((e) => e.type === "acp_session_updated" && e.sessionId === id).at(-1),
      (e) => e?.type === "acp_session_updated" && e.revision === done.revision,
      "throttled update event carrying the final revision",
    );
    assert.ok(events.some((e) => e.type === "session_work_state_changed" && e.sessionId === id && e.state === "working"));
    assert.ok(events.some((e) => e.type === "session_notification" && e.notificationType === "task_completed"));

    const delta = await detail(id, done.revision - 1);
    assert.equal(delta.timelineComplete, false);
    assert.ok(delta.timeline.length < done.timeline.length);
    assert.equal((await detail(id, done.revision)).timeline.length, 0);
  });

  it("queues prompts sent while a turn runs and cancels with pending permissions", async () => {
    const id = await createSession("mock", "first");
    await waitFor(() => detail(id), (s) => s.turnCount === 1 && s.status === "idle", "initial prompt ran");

    await api("POST", `/sessions/${id}/prompt`, { text: "slow job" });
    await waitFor(() => detail(id), (s) => s.status === "running", "running");
    const queued = await api<{ session: { queuedCount: number } }>("POST", `/sessions/${id}/prompt`, { text: "later" });
    assert.equal(queued.data.session.queuedCount, 1);
    const withQueue = await detail(id);
    const removed = await api<{ session: { queuedCount: number } }>("DELETE", `/sessions/${id}/queue/${withQueue.queue[0]!.id}`);
    assert.equal(removed.data.session.queuedCount, 0);
    await api("POST", `/sessions/${id}/prompt`, { text: "after slow" });

    await api("POST", `/sessions/${id}/cancel`);
    const cancelled = await waitFor(() => detail(id), (s) => s.status === "idle", "cancelled");
    const ends = cancelled.timeline.filter((item) => item.kind === "turn_end");
    assert.equal(ends.at(-1)?.kind === "turn_end" ? ends.at(-1)!.stopReason : "", "cancelled");
    assert.equal(cancelled.queue.length, 0, "cancel clears the queue");
    assert.equal(cancelled.turnCount, 2);

    await api("POST", `/sessions/${id}/prompt`, { text: "permission please" });
    const waiting = await waitFor(() => detail(id), (s) => s.status === "awaiting_permission", "permission");
    await api("POST", `/sessions/${id}/cancel`);
    const after = await waitFor(() => detail(id), (s) => s.status === "idle", "idle after cancel");
    const perm = after.timeline.filter((item) => item.kind === "permission").at(-1);
    assert.equal(perm && perm.kind === "permission" ? perm.state : "", "cancelled");
    assert.ok(waiting.revision < after.revision);
  });

  it("persists transcripts, resumes with session/load and switches modes", async () => {
    const id = await createSession("mock", "remember me");
    await waitFor(() => detail(id), (s) => s.turnCount === 1 && s.status === "idle", "first turn");
    const mode = await api("POST", `/sessions/${id}/mode`, { modeId: "plan" });
    assert.equal(mode.status, 200);
    assert.equal((await detail(id)).modes?.currentId, "plan");

    // Simulate a Gateway restart: a new manager reads the stored transcript.
    await unmount();
    await mount();
    const list = await api<{ sessions: Array<{ id: string; status: string; live: boolean; canResume: boolean; title: string }> }>("GET", "/sessions");
    const stored = list.data.sessions.find((s) => s.id === id);
    assert.ok(stored);
    assert.equal(stored.status, "stopped");
    assert.equal(stored.live, false);
    assert.equal(stored.canResume, true);
    assert.equal(stored.title, "remember me");

    const inactive = await api("POST", `/sessions/${id}/prompt`, { text: "hello" });
    assert.equal(inactive.status, 409);

    await api("POST", `/sessions/${id}/resume`);
    const resumed = await waitFor(() => detail(id), (s) => s.status === "idle" && s.live, "resumed");
    assert.ok(resumed.timeline.some((item) => item.kind === "notice" && item.code === "RESUMED"));
    assert.ok(!JSON.stringify(resumed.timeline).includes("REPLAYED HISTORY"), "replayed history is not duplicated");
    assert.ok(resumed.timeline.some((item) => item.kind === "user" && item.text === "remember me"));

    assert.equal((await api("DELETE", `/sessions/${id}`)).status, 200);
    assert.equal((await api("GET", `/sessions/${id}`)).status, 404);
    assert.equal(fs.existsSync(path.join(storeDir, `${id}.json`)), false);
  });

  it("reports auth-required agents with their auth methods", async () => {
    const id = await createSession("mock-auth");
    const failed = await waitFor(() => detail(id), (s) => s.status === "error", "auth error");
    assert.equal(failed.errorCode, "AUTH_REQUIRED");
    assert.equal(failed.authMethods[0]?.name, "Log in");
    assert.equal(failed.live, false);
    assert.equal(failed.canResume, true);
  });

  it("forwards pasted images as ACP image blocks and keeps them in the transcript", async () => {
    const id = await createSession();
    await waitFor(() => detail(id), (s) => s.status === "idle", "idle");
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const image = { mimeType: "image/png", data: png };

    assert.equal((await api("POST", `/sessions/${id}/prompt`, { text: "look here", images: [image] })).status, 202);
    const done = await waitFor(() => detail(id), (s) => s.status === "idle" && s.turnCount === 1, "image turn");
    const user = done.timeline.find((item) => item.kind === "user");
    assert.ok(user && user.kind === "user");
    assert.deepEqual(user.images, [image]);
    const agent = done.timeline.find((item) => item.kind === "agent");
    assert.equal(agent && agent.kind === "agent" ? agent.text : "", "Done look here [1 image image/png]");

    // An image alone is a valid prompt; the agent decides what it can do with it.
    assert.equal((await api("POST", `/sessions/${id}/prompt`, { images: [image] })).status, 202);
    const onlyImage = await waitFor(() => detail(id), (s) => s.status === "idle" && s.turnCount === 2, "image-only turn");
    const lastUser = onlyImage.timeline.filter((item) => item.kind === "user").at(-1);
    assert.ok(lastUser && lastUser.kind === "user");
    assert.equal(lastUser.text, "");

    const reject = async (body: unknown) => (await api("POST", `/sessions/${id}/prompt`, body)).status;
    assert.equal(await reject({}), 400, "empty prompt");
    assert.equal(await reject({ text: "   " }), 400, "blank text");
    assert.equal(await reject({ text: "x", images: [{ mimeType: "image/svg+xml", data: png }] }), 400, "unsupported type");
    assert.equal(await reject({ text: "x", images: [{ mimeType: "image/png", data: "not base64!" }] }), 400, "bad base64");
    assert.equal(await reject({ text: "x", images: Array.from({ length: 5 }, () => image) }), 400, "more than four images");
    assert.equal(
      await reject({ text: "x", images: [{ mimeType: "image/png", data: "A".repeat(2_900_001) }] }),
      400,
      "image over 2 MB",
    );

    // A paste while a turn runs queues the image and drains it with the text.
    await api("POST", `/sessions/${id}/prompt`, { text: "permission please" });
    const waiting = await waitFor(() => detail(id), (s) => s.status === "awaiting_permission", "permission");
    await api("POST", `/sessions/${id}/prompt`, { text: "queued with image", images: [image] });
    const queuedDetail = await waitFor(() => detail(id), (s) => s.queuedCount === 1, "queued image");
    assert.equal(queuedDetail.queue[0]?.images?.length, 1);
    const pending = waiting.timeline.find((item) => item.kind === "permission");
    assert.ok(pending && pending.kind === "permission");
    await api("POST", `/sessions/${id}/permissions/${pending.id}`, { optionId: "yes" });
    const drained = await waitFor(() => detail(id), (s) => s.status === "idle" && s.turnCount === 4, "drained queue");
    const lastAgent = drained.timeline.filter((item) => item.kind === "agent").at(-1);
    assert.equal(lastAgent && lastAgent.kind === "agent" ? lastAgent.text : "", "Done queued with image [1 image image/png]");
  });
});
