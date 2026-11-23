import assert from "node:assert/strict";
import { describe, it } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";
import { AgentError } from "../src/services/agent/types.js";
import { AutomationRepository } from "../src/services/automation/automation-repository.js";
import { AUTOMATION_NO_UPDATE, createReadOnlyRegistry, runAutomationTurn } from "../src/services/automation/runner.js";
import { runAutomationSchedulerTick } from "../src/services/automation/scheduler.js";
import { ModelProviderRepository } from "../src/db/repositories/model-provider-repository.js";
import { NotificationRepository } from "../src/db/repositories/notification-repository.js";
import { classifyAutomationFailure } from "../src/services/automation/failure-classifier.js";

const masterKey = "abcdef0123456789abcdef0123456789";

function createTestDb(): Database.Database {
  const db = new Database(":memory:");
  const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/db/migrations");
  migrate(drizzle(db), { migrationsFolder });
  return db;
}

describe("automation runner read-only registry", () => {
  it("exposes only read tools", () => {
    const registry = createReadOnlyRegistry();
    const schemas = registry.toModelSchemas();
    assert.ok(schemas.length > 0);
    for (const [name, tool] of registry.tools) {
      assert.equal(tool.risk, "read", `${name} must be read-only`);
    }
    // The operate-only Project Manager dispatch tool is stripped.
    assert.ok(!registry.tools.has("pm_prepare_task_packet"));
  });
});

describe("automation failure classifier", () => {
  it("classifies no-model as an actionable config error", () => {
    const result = classifyAutomationFailure(new AgentError("AGENT_NO_MODEL", "No model provider configured"));
    assert.equal(result.category, "no_model");
  });

  it("falls back to generic for unknown errors", () => {
    const result = classifyAutomationFailure(new Error("boom"));
    assert.equal(result.category, "generic");
  });
});

describe("runAutomationTurn", () => {
  it("marks the run failed with AGENT_NO_MODEL when no provider is configured", async () => {
    const db = createTestDb();
    try {
      const user = new UserRepository(db).create("auto-run@example.com", "hash");
      const repo = new AutomationRepository(db, user.id, masterKey);
      const automation = repo.create({
        name: "简报",
        scopeType: "global",
        scopePolicy: {},
        prompt: "汇总",
        scheduleKind: "once",
        scheduleExpression: "2026-01-01T09:00:00.000Z",
        timezone: "UTC",
        deliveryPlan: { notify: false, conversation: false },
        authoritySnapshot: { readOnly: true, tools: [] }
      });
      const run = repo.claimSlot({ automation, scheduledSlot: "once:x", triggerKind: "manual", now: new Date(), leaseMs: 60_000 })!;

      await runAutomationTurn({ db, masterKey, eventBus: new ForgeBadgerEventBus() }, automation, run);

      const refreshed = repo.getRun(run.id)!;
      assert.equal(refreshed.status, "failed");
      assert.equal(refreshed.lastErrorCode, "AGENT_NO_MODEL");
    } finally {
      db.close();
    }
  });
});

// ── Per-automation conversation, silent outcome, scheduler gating ─────────

interface LlmCall { body: string }

function fixtureWithModel(reply: (call: LlmCall) => string, delayMs = 0) {
  const db = createTestDb();
  db.pragma("foreign_keys=ON");
  const user = new UserRepository(db).create(`auto-${Math.random()}@example.com`, "hash");
  const models = new ModelProviderRepository(db, user.id, masterKey);
  const provider = models.createProviderProfile({ name: "fixture", providerKey: "fixture", baseUrl: "https://8.8.8.8", apiFormat: "openai-compatible", authType: "api_key", supportedAdapters: ["opencode"] });
  models.createCredential({ providerProfileId: provider.id, label: "test", plaintextSecret: "fixture-secret" });
  models.createModelProfile({ providerProfileId: provider.id, name: "fixture", modelId: "fixture", capabilities: ["chat"], isDefault: true });
  const calls: LlmCall[] = [];
  const llmFetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const call = { body: String(init?.body ?? "") };
    calls.push(call);
    if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
    return new Response(JSON.stringify({ choices: [{ message: { content: reply(call) } }] }), { headers: { "content-type": "application/json" } });
  };
  const deps = { db, masterKey, eventBus: new ForgeBadgerEventBus(), llmFetch: llmFetch as typeof fetch };
  const repo = new AutomationRepository(db, user.id, masterKey);
  const create = (name: string, notify = true) => repo.create({
    name, scopeType: "global", scopePolicy: {}, prompt: `检查 ${name}`, scheduleKind: "interval", scheduleExpression: "60",
    timezone: "UTC", deliveryPlan: { notify, conversation: true }, authoritySnapshot: { readOnly: true, tools: [] }
  });
  const claim = (automation: ReturnType<typeof create>, slot: string) =>
    repo.claimSlot({ automation, scheduledSlot: slot, triggerKind: "manual", now: new Date(), leaseMs: 60_000 })!;
  const notifications = () => new NotificationRepository(db, user.id).list(100).filter(item => item.type === "copilot_automation");
  return { db, user, deps, repo, create, claim, calls, notifications };
}

function conversationOf(db: Database.Database, userId: string, executionId: string | null): string | undefined {
  if (!executionId) return undefined;
  return (db.prepare("SELECT conversation_id FROM copilot_runs WHERE user_id=? AND id=?").get(userId, executionId) as { conversation_id: string } | undefined)?.conversation_id;
}

describe("runAutomationTurn conversations", () => {
  it("runs two automations of the same user concurrently without a busy conflict", async () => {
    const f = fixtureWithModel(() => "报告内容", 30);
    try {
      const first = f.create("A");
      const second = f.create("B");
      const runs = [f.claim(first, "s:a"), f.claim(second, "s:b")];

      await Promise.all([runAutomationTurn(f.deps, first, runs[0]!), runAutomationTurn(f.deps, second, runs[1]!)]);

      const [a, b] = runs.map(run => f.repo.getRun(run.id)!);
      assert.equal(a!.status, "completed", a!.lastErrorCode ?? "");
      assert.equal(b!.status, "completed", b!.lastErrorCode ?? "");
      assert.notEqual(conversationOf(f.db, f.user.id, a!.executionId), conversationOf(f.db, f.user.id, b!.executionId));
    } finally { f.db.close(); }
  });

  it("reuses the automation's own conversation and shows the previous report to the model", async () => {
    let reply = "第一次报告：CI 全绿";
    const f = fixtureWithModel(() => reply);
    try {
      const automation = f.create("A");
      const firstRun = f.claim(automation, "s:1");
      await runAutomationTurn(f.deps, automation, firstRun);
      reply = "第二次报告：发现失败";
      const secondRun = f.claim(automation, "s:2");
      await runAutomationTurn(f.deps, automation, secondRun);

      const first = f.repo.getRun(firstRun.id)!;
      const second = f.repo.getRun(secondRun.id)!;
      assert.equal(second.status, "completed");
      assert.equal(conversationOf(f.db, f.user.id, first.executionId), conversationOf(f.db, f.user.id, second.executionId));
      assert.ok(f.calls.at(-1)!.body.includes("第一次报告：CI 全绿"), "previous report must reach the model");
      assert.equal(f.notifications().length, 2);
    } finally { f.db.close(); }
  });
});

describe("runAutomationTurn delivery", () => {
  it("delivers nothing when the model reports no update", async () => {
    let reply = "基线报告";
    const f = fixtureWithModel(() => reply);
    try {
      const automation = f.create("A");
      await runAutomationTurn(f.deps, automation, f.claim(automation, "s:1"));
      reply = `${AUTOMATION_NO_UPDATE} 与上次相比无变化`;
      const quiet = f.claim(automation, "s:2");
      await runAutomationTurn(f.deps, automation, quiet);

      assert.equal(f.repo.getRun(quiet.id)!.status, "completed");
      assert.equal(f.notifications().length, 1);
    } finally { f.db.close(); }
  });

  it("does not notify twice for an identical report", async () => {
    const f = fixtureWithModel(() => "完全相同的报告");
    try {
      const automation = f.create("A");
      await runAutomationTurn(f.deps, automation, f.claim(automation, "s:1"));
      await runAutomationTurn(f.deps, automation, f.claim(automation, "s:2"));
      assert.equal(f.notifications().length, 1);
    } finally { f.db.close(); }
  });

  it("does not offer the silent option on the first run", async () => {
    const f = fixtureWithModel(() => "基线报告");
    try {
      const automation = f.create("A");
      await runAutomationTurn(f.deps, automation, f.claim(automation, "s:1"));
      assert.ok(!f.calls[0]!.body.includes(AUTOMATION_NO_UPDATE));
    } finally { f.db.close(); }
  });
});

describe("automation scheduler tick", () => {
  it("leaves a due automation alone while its previous run is still active", async () => {
    const f = fixtureWithModel(() => "报告");
    try {
      const automation = f.create("A");
      f.repo.setStatus(automation.id, "enabled");
      const due = new Date(Date.now() - 1000);
      f.repo.advanceSchedule(automation.id, due, due);
      f.claim(automation, "s:active");

      await runAutomationSchedulerTick(f.deps, new Date(), 60_000);

      assert.equal(f.repo.listRuns(automation.id).length, 1);
      assert.equal(f.repo.get(automation.id)!.nextRunAt!.getTime(), due.getTime());
    } finally { f.db.close(); }
  });

  it("runs every due automation of one user", async () => {
    const f = fixtureWithModel(() => "报告", 20);
    try {
      const due = new Date(Date.now() - 1000);
      const automations = [f.create("A"), f.create("B")];
      for (const automation of automations) {
        f.repo.setStatus(automation.id, "enabled");
        f.repo.advanceSchedule(automation.id, due, due);
      }

      await runAutomationSchedulerTick(f.deps, new Date(), 60_000);

      for (const automation of automations) {
        const runs = f.repo.listRuns(automation.id);
        assert.equal(runs.length, 1);
        assert.equal(runs[0]!.status, "completed", runs[0]!.lastErrorCode ?? "");
      }
    } finally { f.db.close(); }
  });
});

describe("automation context", () => {
  it("sends only the current turn, not the automation conversation history", async () => {
    let reply = "第一份报告 alpha-marker";
    const f = fixtureWithModel(() => reply);
    try {
      const automation = f.create("A");
      await runAutomationTurn(f.deps, automation, f.claim(automation, "s:1"));
      reply = "第二份报告";
      await runAutomationTurn(f.deps, automation, f.claim(automation, "s:2"));
      reply = "第三份报告";
      await runAutomationTurn(f.deps, automation, f.claim(automation, "s:3"));

      const body = f.calls.at(-1)!.body;
      assert.ok(body.includes("第二份报告"), "previous report is in the prompt");
      assert.ok(!body.includes("alpha-marker"), "older history is not replayed");
    } finally { f.db.close(); }
  });
});
