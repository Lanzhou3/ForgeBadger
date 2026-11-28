import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { ModelProviderRepository } from "../src/db/repositories/model-provider-repository.js";
import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { NotificationRepository } from "../src/db/repositories/notification-repository.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";
import { buildAgentStack } from "../src/services/agent/agent-stack.js";
import { ConversationInbox, MAX_EVENT_ATTEMPTS } from "../src/services/agent/conversation-inbox.js";
import { ConversationTimers, MAX_PENDING_PER_CONVERSATION, MAX_PENDING_PER_USER } from "../src/services/agent/conversation-timers.js";
import {
  REACTIVE_RUNS_PER_HOUR, notifyReactiveApproval, pumpConversation, recoverConversationClaims, settleConversationRun, sweepConversationInboxes
} from "../src/services/agent/conversation-worker.js";
import { createCopilotOrchestrator } from "../src/services/agent/orchestrator.js";
import type { AgentLlmClient } from "../src/services/agent/orchestrator-types.js";
import { publishCompletion } from "../src/services/agent/llm-response.js";
import { CopilotFollowups } from "../src/services/agent/followups.js";
import { attachRunSources } from "../src/services/agent/conversation-log.js";
import { FleetStore } from "../src/services/fleet/fleet-store.js";
import { computeToolSurface } from "../src/services/agent/tool-surface.js";
import { createAgentToolRegistry } from "../src/services/agent/tool-registry.js";
import { createPlatformTools } from "../src/services/agent/tools/index.js";
import type { TurnInput } from "../src/services/agent/run-ledger.js";

const masterKey = "a".repeat(32);

function fixture() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  migrate(drizzle(db), { migrationsFolder: fileURLToPath(new URL("../src/db/migrations", import.meta.url)) });
  const user = new UserRepository(db).create(`inbox-${Math.random()}@test.dev`, "hash");
  const models = new ModelProviderRepository(db, user.id, masterKey);
  const provider = models.createProviderProfile({ name: "fixture", providerKey: "fixture", baseUrl: "https://8.8.8.8", apiFormat: "openai-compatible", authType: "api_key", supportedAdapters: ["opencode"] });
  models.createCredential({ providerProfileId: provider.id, label: "test", plaintextSecret: "fixture-secret" });
  models.createModelProfile({ providerProfileId: provider.id, name: "fixture", modelId: "fixture", capabilities: ["chat"], isDefault: true });
  let reply = "CI 已经通过，可以合并。";
  let fail = false;
  const bodies: string[] = [];
  const llmFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    if (fail) return new Response("boom", { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: reply } }] }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const deps = { db, masterKey, eventBus: new ForgeBadgerEventBus(), llmFetch };
  const stack = buildAgentStack(deps, user.id);
  const conversationId = stack.log.createConversation("chat").id;
  const admitted: string[] = [];
  const enqueue = (_userId: string, input: TurnInput) => {
    const runId = buildAgentStack(deps, user.id).orchestrator.enqueue(input);
    admitted.push(runId);
    return runId;
  };
  /** Pump, run the admitted reactive run to its end and settle it. */
  const cycle = async (now = Date.now()) => {
    const decision = pumpConversation(deps, user.id, conversationId, { enqueue, now: () => now });
    if (decision.action !== "enqueued") return decision;
    await stack.orchestrator.executeRun(user.id, decision.runId);
    settleConversationRun(db, user.id, decision.runId, now);
    return decision;
  };
  const timers = new ConversationTimers(db, user.id);
  const inbox = new ConversationInbox(db, user.id);
  const notifications = () => new NotificationRepository(db, user.id).list(100).filter(item => item.type === "copilot_reactive");
  return {
    db, user, deps, stack, conversationId, timers, inbox, cycle, bodies, admitted, notifications,
    setReply: (value: string) => { reply = value; }, setFail: (value: boolean) => { fail = value; }
  };
}

function due(f: ReturnType<typeof fixture>, note = "check the CI run") {
  const timer = f.timers.set(f.conversationId, { minutes: 1, note });
  f.timers.fireDue(timer.due_at);
  return timer;
}

describe("conversation follow-ups", () => {
  it("wakes the conversation with a read-only reactive run, then notifies once", async () => {
    const f = fixture();
    try {
      due(f, "check the CI run");
      const decision = await f.cycle();

      assert.equal(decision.action, "enqueued");
      if (decision.action !== "enqueued") return;
      const run = f.stack.log.getRun(decision.runId)!;
      assert.equal(run.status, "completed");
      assert.equal((f.db.prepare("SELECT source FROM copilot_runs WHERE id=?").get(decision.runId) as { source: string }).source, "reactive");
      assert.ok(f.bodies.at(-1)!.includes("check the CI run"));
      assert.ok(f.bodies.at(-1)!.includes("not a new instruction from the owner"));
      assert.deepEqual(f.inbox.list(f.conversationId, "done").map(event => event.kind), ["timer_due"]);
      assert.equal(f.notifications().length, 1);
      assert.equal(f.notifications()[0]!.href, `/copilot?c=${f.conversationId}`);
      assert.equal((await f.cycle()).action, "idle");
    } finally { f.db.close(); }
  });

  it("stays quiet when the run answers [NO_UPDATE]", async () => {
    const f = fixture();
    try {
      f.setReply("[NO_UPDATE] 还在运行");
      due(f);
      await f.cycle();
      assert.deepEqual(f.inbox.list(f.conversationId, "done").map(event => event.kind), ["timer_due"]);
      assert.equal(f.notifications().length, 0);
    } finally { f.db.close(); }
  });

  it("waits for an active run and lets queued owner messages go first", async () => {
    const f = fixture();
    try {
      const busy = f.stack.orchestrator.enqueue({ userId: f.user.id, conversationId: f.conversationId, userText: "owner turn" });
      due(f);
      assert.equal(pumpConversation(f.deps, f.user.id, f.conversationId).action, "busy");
      await f.stack.orchestrator.executeRun(f.user.id, busy);
      new CopilotFollowups(f.db, f.user.id).enqueue({ userId: f.user.id, conversationId: f.conversationId, userText: "queued owner", clientRequestId: "q1" });
      assert.equal(pumpConversation(f.deps, f.user.id, f.conversationId).action, "owner_first");
      assert.equal(f.inbox.list(f.conversationId, "pending").length, 1);
    } finally { f.db.close(); }
  });

  it("never admits two runs for one batch and survives a lost terminal event", async () => {
    const f = fixture();
    try {
      due(f);
      const decision = pumpConversation(f.deps, f.user.id, f.conversationId, { enqueue: (_u, input) => f.stack.orchestrator.enqueue(input) });
      assert.equal(decision.action, "enqueued");
      assert.equal(pumpConversation(f.deps, f.user.id, f.conversationId).action, "busy");
      if (decision.action !== "enqueued") return;
      await f.stack.orchestrator.executeRun(f.user.id, decision.runId);
      // The terminal event was never seen: the periodic recovery settles the claim from rows.
      recoverConversationClaims(f.db, f.user.id);
      assert.equal(f.inbox.list(f.conversationId, "done").length, 1);
      assert.equal(f.db.prepare("SELECT count(*) AS n FROM copilot_runs WHERE source='reactive'").get().n, 1);
    } finally { f.db.close(); }
  });

  it("retries a failed run and gives up after the attempt cap with one notification", async () => {
    const f = fixture();
    try {
      f.setFail(true);
      due(f);
      let now = Date.now();
      for (let attempt = 0; attempt < MAX_EVENT_ATTEMPTS; attempt += 1) {
        const decision = await f.cycle(now);
        assert.equal(decision.action, "enqueued", `attempt ${attempt + 1}`);
        now += 60 * 60_000;
      }
      assert.equal(f.inbox.list(f.conversationId, "failed").length, 1);
      assert.equal(f.notifications().length, 1);
      assert.equal((await f.cycle(now)).action, "idle");
    } finally { f.db.close(); }
  });

  it("holds events while the hourly reactive run budget is spent", async () => {
    const f = fixture();
    try {
      const now = Date.now();
      const insert = f.db.prepare("INSERT INTO copilot_runs (id, conversation_id, user_id, status, source, created_at, updated_at) VALUES (?, ?, ?, 'completed', 'reactive', ?, ?)");
      for (let index = 0; index < REACTIVE_RUNS_PER_HOUR; index += 1) insert.run(`r${index}`, f.conversationId, f.user.id, now - 1000, now - 1000);
      due(f);
      assert.equal(pumpConversation(f.deps, f.user.id, f.conversationId, { now: () => now }).action, "rate_limited");
      assert.equal(pumpConversation(f.deps, f.user.id, f.conversationId, { now: () => now }).action, "rate_limited");
      assert.equal(f.inbox.list(f.conversationId, "pending").length, 1);
      assert.equal(f.notifications().length, 1);
    } finally { f.db.close(); }
  });

  it("fires due timers from the periodic sweep", async () => {
    const f = fixture();
    try {
      const timer = f.timers.set(f.conversationId, { minutes: 1, note: "sweep me" });
      sweepConversationInboxes(f.deps, { now: () => timer.due_at - 1, enqueue: () => { throw new Error("not due yet"); } });
      assert.equal(f.inbox.list(f.conversationId, "pending").length, 0);
      const started: string[] = [];
      sweepConversationInboxes(f.deps, { now: () => timer.due_at, enqueue: (_u, input) => { const id = f.stack.orchestrator.enqueue(input); started.push(id); return id; } });
      assert.equal(started.length, 1);
      assert.equal(f.timers.get(f.conversationId, timer.id)!.status, "fired");
      await f.stack.orchestrator.executeRun(f.user.id, started[0]!);
    } finally { f.db.close(); }
  });
});

describe("reactive writes", () => {
  it("park on the owner's approval, hold the conversation and notify once", async () => {
    const f = fixture();
    try {
      const project = new ProjectRepository(f.db, f.user.id).create({ name: "p", path: "/private/tmp/inbox-approval", aiTool: "codex" });
      f.stack.log.setConversationProject(f.conversationId, project.id);
      let calls = 0;
      const llm: AgentLlmClient = {
        async stream(request) {
          const first = calls++ === 0;
          return publishCompletion({ message: first ? "" : "done", thinking: "", finishReason: first ? "tool_calls" : "stop",
            toolCalls: first ? [{ id: "w1", name: "update_project", arguments: JSON.stringify({ projectId: project.id, description: "changed" }) }] : [],
            usage: { inputTokens: 1, outputTokens: 1 } }, request.onEvent, request.signal ?? new AbortController().signal);
        },
        async summarize() { return ""; },
        async generateTitle() { return ""; }
      };
      const orchestrator = createCopilotOrchestrator({ db: f.db, masterKey, llm, toolRegistry: createAgentToolRegistry(createPlatformTools()), eventBus: f.deps.eventBus });
      due(f);
      const decision = pumpConversation(f.deps, f.user.id, f.conversationId, { enqueue: (_u, input) => orchestrator.enqueue(input) });
      if (decision.action !== "enqueued") throw new Error(decision.action);
      await orchestrator.executeRun(f.user.id, decision.runId);

      assert.equal(f.stack.log.getRun(decision.runId)?.status, "awaiting_approval");
      assert.equal(notifyReactiveApproval(f.db, f.user.id, decision.runId), true);
      recoverConversationClaims(f.db, f.user.id);
      assert.equal(f.notifications().length, 1);
      assert.equal(pumpConversation(f.deps, f.user.id, f.conversationId).action, "busy");
      assert.equal(new ProjectRepository(f.db, f.user.id).getById(project.id)?.description ?? null, null, "nothing changed without approval");
    } finally { f.db.close(); }
  });
});

describe("conversation follow-up limits and eligibility", () => {
  it("caps pending follow-ups per conversation and per user", () => {
    const f = fixture();
    try {
      for (let index = 0; index < MAX_PENDING_PER_CONVERSATION; index += 1) f.timers.set(f.conversationId, { minutes: 5, note: `n${index}` });
      assert.throws(() => f.timers.set(f.conversationId, { minutes: 5, note: "one more" }), /COPILOT_FOLLOWUP_LIMIT|already has/);
      let conversations = 1;
      while (f.timers.countPending() < MAX_PENDING_PER_USER) {
        const other = f.stack.log.createConversation(`c${conversations++}`).id;
        for (let index = 0; index < MAX_PENDING_PER_CONVERSATION && f.timers.countPending() < MAX_PENDING_PER_USER; index += 1)
          f.timers.set(other, { minutes: 5, note: "n" });
      }
      const last = f.stack.log.createConversation("last").id;
      assert.throws(() => f.timers.set(last, { minutes: 5, note: "over the user cap" }), /across all conversations/);
    } finally { f.db.close(); }
  });

  it("refuses fleet and channel conversations and abandons their events", () => {
    const f = fixture();
    try {
      const dir = mkdtempSync(path.join(os.tmpdir(), "fb-inbox-fleet-"));
      try {
        writeFileSync(path.join(dir, "README.md"), "# Inbox\n");
        const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Owner", "-c", "user.email=owner@example.com", ...args],
          { cwd: dir, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
        git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "initial");
        const project = new ProjectRepository(f.db, f.user.id).create({ name: "p", path: dir, aiTool: "claude" });
        const fleet = new FleetStore(f.db, f.user.id).createFleet({ projectId: project.id });
        assert.throws(() => f.timers.set(fleet.conversation_id, { minutes: 1, note: "n" }), /fleet_conversation/);
        assert.equal(f.inbox.enqueue(fleet.conversation_id, { kind: "timer_due", dedupeKey: "fleet" }), false);
      } finally { rmSync(dir, { recursive: true, force: true }); }
      const channel = f.stack.log.createConversation("channel").id;
      f.db.prepare("UPDATE copilot_conversations SET channel_owned=1 WHERE id=?").run(channel);
      assert.equal(f.inbox.enqueue(channel, { kind: "timer_due", dedupeKey: "x" }), false);

      const timer = f.timers.set(f.conversationId, { minutes: 1, note: "n" });
      f.timers.fireDue(timer.due_at);
      f.db.prepare("UPDATE copilot_conversations SET channel_owned=1 WHERE id=?").run(f.conversationId);
      assert.equal(pumpConversation(f.deps, f.user.id, f.conversationId).action, "blocked");
      assert.equal(f.inbox.list(f.conversationId, "failed").length, 1);
    } finally { f.db.close(); }
  });

  it("is tenant scoped", () => {
    const f = fixture();
    try {
      const other = new UserRepository(f.db).create("other-inbox@test.dev", "hash");
      assert.throws(() => new ConversationTimers(f.db, other.id).set(f.conversationId, { minutes: 1, note: "n" }), /conversation_missing/);
      assert.equal(new ConversationInbox(f.db, other.id).enqueue(f.conversationId, { kind: "timer_due", dedupeKey: "x" }), false);
    } finally { f.db.close(); }
  });
});

describe("reactive tool surface", () => {
  const registry = createAgentToolRegistry(createPlatformTools());
  const visible = (input: Parameters<typeof computeToolSurface>[0]) =>
    new Set(computeToolSurface(input, { registry, hasSessionManager: true }).visible.map(tool => tool.name));

  it("keeps follow-ups available to reactive runs", () => {
    const reactive = visible({ source: "reactive" });
    assert.ok(reactive.has("set_followup"));
    assert.ok(reactive.has("cancel_followup"));
  });

  it("shows follow-ups to owner chats only", () => {
    assert.ok(visible({ source: "user" }).has("set_followup"));
    for (const input of [{ source: "scheduled" as const }, { source: "user" as const, mode: "plan" as const }, { source: "user" as const, goalId: "g" },
      { source: "user" as const, executionMode: "research" as const }, { source: "user" as const, goalId: "f", fleet: true }])
      assert.equal(visible(input).has("set_followup"), false, JSON.stringify(input));
  });
});

describe("message run sources", () => {
  it("marks the wake-up turn of a reactive run, never the owner's own messages", async () => {
    const f = fixture();
    try {
      const owner = f.stack.orchestrator.enqueue({ userId: f.user.id, conversationId: f.conversationId, userText: "owner words" });
      await f.stack.orchestrator.executeRun(f.user.id, owner);
      due(f, "look again");
      await f.cycle();

      const messages = attachRunSources(f.db, f.user.id, f.conversationId, f.stack.log.listMessages(f.conversationId));
      const users = messages.filter(message => message.role === "user");
      assert.deepEqual(users.map(message => [message.content === "owner words", message.runSource ?? null]),
        [[true, null], [false, "reactive"]]);
      assert.ok(messages.filter(message => message.role === "assistant").every(message => message.runSource === undefined));
      const stranger = new UserRepository(f.db).create("stranger-sources@test.dev", "hash");
      assert.ok(attachRunSources(f.db, stranger.id, f.conversationId, f.stack.log.listMessages(f.conversationId)).every(message => !message.runSource));
    } finally { f.db.close(); }
  });
});
