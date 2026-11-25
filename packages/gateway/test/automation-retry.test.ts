import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { ModelProviderRepository } from "../src/db/repositories/model-provider-repository.js";
import { NotificationRepository } from "../src/db/repositories/notification-repository.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";
import { AutomationRepository } from "../src/services/automation/automation-repository.js";
import { MAX_AUTOMATION_ATTEMPTS, runAutomationTurn, settleAutomationAttempt } from "../src/services/automation/runner.js";
import { runAutomationSchedulerTick } from "../src/services/automation/scheduler.js";

const masterKey = "abcdef0123456789abcdef0123456789";
const LEASE_MS = 60_000;

/** Reply text, or an HTTP status to fail the model call with. */
type Reply = string | { status: number };

function fixture(replies: Reply[], fallback: Reply = "报告") {
  const db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  migrate(drizzle(db), { migrationsFolder: fileURLToPath(new URL("../src/db/migrations", import.meta.url)) });
  const user = new UserRepository(db).create(`retry-${Math.random()}@example.com`, "hash");
  const models = new ModelProviderRepository(db, user.id, masterKey);
  const provider = models.createProviderProfile({ name: "fixture", providerKey: "fixture", baseUrl: "https://8.8.8.8", apiFormat: "openai-compatible", authType: "api_key", supportedAdapters: ["opencode"] });
  models.createCredential({ providerProfileId: provider.id, label: "test", plaintextSecret: "fixture-secret" });
  models.createModelProfile({ providerProfileId: provider.id, name: "fixture", modelId: "fixture", capabilities: ["chat"], isDefault: true });
  let calls = 0;
  const llmFetch = (async () => {
    const reply = replies[calls++] ?? fallback;
    if (typeof reply !== "string") return new Response("provider unavailable", { status: reply.status });
    return new Response(JSON.stringify({ choices: [{ message: { content: reply } }] }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const deps = { db, masterKey, eventBus: new ForgeBadgerEventBus(), llmFetch };
  const repo = new AutomationRepository(db, user.id, masterKey);
  const automation = repo.create({
    name: "CI", scopeType: "global", scopePolicy: {}, prompt: "检查 CI", scheduleKind: "interval", scheduleExpression: "60",
    timezone: "UTC", deliveryPlan: { notify: true, conversation: true }, authoritySnapshot: { readOnly: true, tools: [] }
  });
  repo.setStatus(automation.id, "enabled");
  const claim = (now = new Date()) => repo.claimSlot({ automation: repo.get(automation.id)!, scheduledSlot: `s:${now.getTime()}`, triggerKind: "schedule", now, leaseMs: LEASE_MS })!;
  const notifications = () => new NotificationRepository(db, user.id).list(100).filter(item => item.type === "copilot_automation");
  const later = (run: { notBefore: Date }) => new Date(run.notBefore.getTime() + 1000);
  return { db, user, deps, repo, automation, claim, notifications, later, calls: () => calls };
}

describe("automation retries", () => {
  it("retries a transient model failure after a backoff and delivers once", async () => {
    const f = fixture([{ status: 400 }, "恢复后的报告"]);
    try {
      const run = f.claim();
      await runAutomationTurn(f.deps, f.repo.get(f.automation.id)!, run);

      const waiting = f.repo.getRun(run.id)!;
      assert.equal(waiting.status, "pending");
      assert.equal(waiting.attemptCount, 1);
      assert.ok(waiting.notBefore.getTime() > Date.now(), "the retry waits for its backoff");
      assert.ok(waiting.lastErrorCode);
      assert.equal(f.notifications().length, 0);

      await runAutomationSchedulerTick(f.deps, new Date(), LEASE_MS);
      assert.equal(f.repo.getRun(run.id)!.status, "pending", "not before the backoff elapses");
      await runAutomationSchedulerTick(f.deps, f.later(waiting), LEASE_MS);

      const done = f.repo.getRun(run.id)!;
      assert.equal(done.status, "completed");
      assert.equal(done.attemptCount, 2);
      assert.equal(f.repo.decryptContent(run.id), "恢复后的报告");
      assert.equal(f.notifications().length, 1);
      assert.equal(f.repo.listRuns(f.automation.id).length, 1, "a retry reuses its slot row");
    } finally { f.db.close(); }
  });

  it(`gives up after ${MAX_AUTOMATION_ATTEMPTS} attempts`, async () => {
    const f = fixture([], { status: 400 });
    try {
      const run = f.claim();
      await runAutomationTurn(f.deps, f.repo.get(f.automation.id)!, run);
      for (let attempt = 2; attempt <= MAX_AUTOMATION_ATTEMPTS; attempt += 1)
        await runAutomationSchedulerTick(f.deps, f.later(f.repo.getRun(run.id)!), LEASE_MS);
      const failed = f.repo.getRun(run.id)!;
      assert.equal(failed.status, "failed");
      assert.equal(failed.attemptCount, MAX_AUTOMATION_ATTEMPTS);
      assert.equal(f.calls(), MAX_AUTOMATION_ATTEMPTS);
    } finally { f.db.close(); }
  });

  it("does not retry a configuration failure", async () => {
    const f = fixture(["unused"]);
    try {
      f.db.prepare("DELETE FROM provider_credentials").run();
      const run = f.claim();
      await runAutomationTurn(f.deps, f.repo.get(f.automation.id)!, run);
      const failed = f.repo.getRun(run.id)!;
      assert.equal(failed.status, "failed");
      assert.equal(failed.lastErrorCode, "AGENT_NO_CREDENTIAL");
    } finally { f.db.close(); }
  });

  it("cancels a pending scheduled retry once the automation is paused", async () => {
    const f = fixture([{ status: 400 }]);
    try {
      const run = f.claim();
      await runAutomationTurn(f.deps, f.repo.get(f.automation.id)!, run);
      f.repo.setStatus(f.automation.id, "paused");
      await runAutomationSchedulerTick(f.deps, f.later(f.repo.getRun(run.id)!), LEASE_MS);
      assert.equal(f.repo.getRun(run.id)!.status, "cancelled");
      assert.equal(f.calls(), 1);
    } finally { f.db.close(); }
  });

  it("holds the next due slot while a retry is pending", async () => {
    const f = fixture([{ status: 400 }]);
    try {
      const run = f.claim();
      await runAutomationTurn(f.deps, f.repo.get(f.automation.id)!, run);
      const due = new Date(Date.now() - 1000);
      f.repo.advanceSchedule(f.automation.id, due, due);
      await runAutomationSchedulerTick(f.deps, new Date(), LEASE_MS);
      assert.equal(f.repo.listRuns(f.automation.id).length, 1);
    } finally { f.db.close(); }
  });
});

describe("automation recovery after a lost runner", () => {
  it("delivers a run whose Copilot turn completed after the runner was lost", async () => {
    const f = fixture(["崩溃前完成的报告"]);
    try {
      const run = f.claim();
      await runAutomationTurn(f.deps, f.repo.get(f.automation.id)!, run);
      // Simulate a Gateway that died after the Copilot turn but before settling the automation run.
      f.db.prepare("UPDATE copilot_automation_runs SET status='running', completed_at=NULL, generated_content_encrypted=NULL, claim_expires_at=? WHERE id=?").run(Date.now() - 1, run.id);
      f.db.prepare("DELETE FROM notifications").run();

      await runAutomationSchedulerTick(f.deps, new Date(), LEASE_MS);

      assert.equal(f.repo.getRun(run.id)!.status, "completed");
      assert.equal(f.repo.decryptContent(run.id), "崩溃前完成的报告");
      assert.equal(f.notifications().length, 1);
      assert.equal(f.calls(), 1, "no second model call");
    } finally { f.db.close(); }
  });

  it("retries a claim that expired before its Copilot turn was admitted", async () => {
    const f = fixture(["重试成功"]);
    try {
      const run = f.claim(new Date(Date.now() - 2 * LEASE_MS));
      await runAutomationSchedulerTick(f.deps, new Date(), LEASE_MS);
      const waiting = f.repo.getRun(run.id)!;
      assert.equal(waiting.status, "pending");
      assert.equal(waiting.lastErrorCode, "AUTOMATION_LEASE_EXPIRED");
      await runAutomationSchedulerTick(f.deps, f.later(waiting), LEASE_MS);
      assert.equal(f.repo.getRun(run.id)!.status, "completed");
    } finally { f.db.close(); }
  });

  it("extends the claim of a run whose Copilot turn is still active", async () => {
    const f = fixture([]);
    try {
      const run = f.claim();
      const conversation = f.db.prepare("INSERT INTO copilot_conversations (id, user_id, created_at, updated_at) VALUES ('c1', ?, 1, 1)").run(f.user.id);
      assert.ok(conversation.changes);
      f.db.prepare("INSERT INTO copilot_runs (id, conversation_id, user_id, status, source, client_request_id, created_at, updated_at) VALUES ('r1', 'c1', ?, 'running', 'scheduled', ?, 1, 1)")
        .run(f.user.id, `automation:${run.id}`);
      f.db.prepare("UPDATE copilot_automation_runs SET status='running', claim_expires_at=? WHERE id=?").run(Date.now() - 1, run.id);
      const now = new Date();
      await runAutomationSchedulerTick(f.deps, now, LEASE_MS);
      const still = f.repo.getRun(run.id)!;
      assert.equal(still.status, "running");
      assert.ok(still.claimExpiresAt!.getTime() >= now.getTime() + LEASE_MS - 1);
    } finally { f.db.close(); }
  });

  it("settles an attempt once even when the runner and recovery race", async () => {
    const f = fixture(["一次就好"]);
    try {
      const run = f.claim();
      await runAutomationTurn(f.deps, f.repo.get(f.automation.id)!, run);
      settleAutomationAttempt(f.deps, f.repo.get(f.automation.id)!, f.repo.getRun(run.id)!);
      assert.equal(f.notifications().length, 1);
    } finally { f.db.close(); }
  });
});
