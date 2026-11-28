import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { ProjectManagerRepository } from "../src/db/repositories/project-manager-repository.js";
import { CopilotRunLedger } from "../src/services/agent/run-ledger.js";
import { confirmPlan, attachPlanProposals, planExecutionMaxSteps } from "../src/services/agent/plan-confirmation.js";
import { submitPlanInputSchema } from "../src/services/agent/tools/plan.js";
import { AgentError } from "../src/services/agent/types.js";
import { FleetStore } from "../src/services/fleet/fleet-store.js";
import type { TurnInput } from "../src/services/agent/run-ledger.js";

function fixture() {
  const db = new Database(":memory:");
  migrate(drizzle(db), { migrationsFolder: fileURLToPath(new URL("../src/db/migrations/", import.meta.url)) });
  const userId = new UserRepository(db).create("plan-exec@example.test", "hash").id;
  const ledger = new CopilotRunLedger(db, userId);
  const conversationId = ledger.log.createConversation().id;
  return { db, userId, ledger, conversationId };
}

const todo = (title: string, extra: object = {}) => ({ title, ...extra });

describe("plan TODO schema", () => {
  const base = { title: "T", summary: "S" };
  it("accepts the extended optional fields", () => {
    const result = submitPlanInputSchema.safeParse({ ...base, todos: [
      todo("a", { files: ["src/**/*.ts"], risk: "low", parallelizable: true, executor: "cli" }),
      todo("b", { dependsOn: [0] }),
    ] });
    assert.equal(result.success, true);
  });
  it("rejects forward, self and duplicate dependencies and unsafe paths", () => {
    for (const todos of [
      [todo("a", { dependsOn: [0] })],
      [todo("a", { dependsOn: [1] }), todo("b")],
      [todo("a"), todo("b", { dependsOn: [0, 0] })],
      [todo("a", { files: ["/etc/passwd"] })],
      [todo("a", { files: ["../x"] })],
      [todo("a", { files: ["a/../../x"] })],
      [todo("a", { risk: "extreme" })],
      [todo("a", { executor: "robot" })],
    ]) assert.equal(submitPlanInputSchema.safeParse({ ...base, todos }).success, false);
  });
});

function seedProposal(f: ReturnType<typeof fixture>, projectId: string | null, todos: object[], title: string) {
  const run = f.ledger.log.createRun(f.conversationId, {});
  f.db.prepare("UPDATE copilot_runs SET input_json=?, source='user' WHERE id=?")
    .run(JSON.stringify({ userId: f.userId, conversationId: f.conversationId, mode: "plan", userText: "p", ...(projectId ? { projectId } : {}) }), run.id);
  const content = JSON.stringify({ status: "plan_proposed", plan: { title, summary: "s", constraints: [], acceptanceCriteria: [], todos } });
  const stepId = randomUUID();
  const callId = randomUUID();
  f.db.prepare(`INSERT INTO copilot_run_steps(id,user_id,run_id,ordinal,kind,tool_name,tool_call_id,status,result_json)
    VALUES(?,?,?,1,'tool','submit_plan',?,'completed',?)`).run(stepId, f.userId, run.id, callId, content);
  const seq = (f.db.prepare("SELECT COALESCE(MAX(sequence),0)+1 AS n FROM copilot_messages WHERE conversation_id=?").get(f.conversationId) as { n: number }).n;
  f.db.prepare(`INSERT INTO copilot_messages(id,conversation_id,run_id,step_id,user_id,role,kind,content,tool_name,tool_call_id,sequence,created_at)
    VALUES(?,?,?,?,?,'tool','tool_result',?,'submit_plan',?,?,?)`).run(randomUUID(), f.conversationId, run.id, stepId, f.userId, content, callId, seq, Date.now());
  return stepId;
}

describe("plan confirmation", () => {
  it("saves valid TODOs whose detailed file list exceeds the board description limit", () => {
    const f = fixture();
    try {
      const projectId = new ProjectRepository(f.db, f.userId).create({ name: "P", path: "/tmp/plan-files", aiTool: "" }).id;
      f.ledger.log.setConversationProject(f.conversationId, projectId);
      const description = "D".repeat(2000);
      const files = Array.from({ length: 20 }, (_, index) => `src/${"a".repeat(245)}-${index}.ts`);
      const proposed = todo("Inspect files", { description, files, risk: "high", executor: "delegate" });
      assert.equal(submitPlanInputSchema.safeParse({ title: "Plan", summary: "S", todos: [proposed] }).success, true);
      const step = seedProposal(f, projectId, [proposed], "Plan");

      confirmPlan(f.db, f.userId, f.conversationId, step, { action: "save", todoIndexes: [0] }, () => "r");

      const [item] = new ProjectManagerRepository(f.db, f.userId).listWorkItems(projectId);
      assert.ok(item?.description?.startsWith(description));
      assert.ok(item.description.length <= 4000);
      assert.ok(item.description.includes(files[0]!));
      assert.match(item.description, /see confirmed plan/);
      assert.match(item.description, /Risk: high/);
    } finally { f.db.close(); }
  });

  it("remaps dependsOn to the selected order, drops unselected deps, and writes board dependencies", () => {
    const f = fixture();
    try {
      const projectId = new ProjectRepository(f.db, f.userId).create({ name: "P", path: "/tmp/plan-exec-p", aiTool: "" }).id;
      f.ledger.log.setConversationProject(f.conversationId, projectId);
      const step = seedProposal(f, projectId, [
        todo("A"), todo("B", { dependsOn: [0], files: ["src/b.ts"], risk: "high" }), todo("C", { dependsOn: [0, 1] }),
      ], "Plan");
      const turns: TurnInput[] = [];
      const receipt = confirmPlan(f.db, f.userId, f.conversationId, step, { action: "save", todoIndexes: [1, 2] }, t => { turns.push(t); return "run"; });
      assert.deepEqual(receipt, { action: "save", todoIndexes: [1, 2] });
      const pm = new ProjectManagerRepository(f.db, f.userId);
      const items = pm.listWorkItems(projectId);
      const byTitle = new Map(items.map(item => [item.title, item]));
      assert.match(byTitle.get("B")!.description ?? "", /Files: src\/b\.ts/);
      assert.match(byTitle.get("B")!.description ?? "", /Risk: high/);
      assert.match(byTitle.get("B")!.description ?? "", /unselected TODO 1/);
      const links = pm.listWorkItemLinks(projectId);
      assert.equal(links.length, 1);
      assert.equal(links[0]!.blockedWorkItemId, byTitle.get("C")!.id);
      assert.equal(links[0]!.blockerWorkItemId, byTitle.get("B")!.id);
    } finally { f.db.close(); }
  });

  it("execute enqueues a plain run with a scaled step budget, with or without a project, and never creates a goal or fleet", () => {
    const f = fixture();
    try {
      const projectId = new ProjectRepository(f.db, f.userId).create({ name: "P", path: "/tmp/plan-exec-q", aiTool: "" }).id;
      f.ledger.log.setConversationProject(f.conversationId, projectId);
      f.ledger.log.writeConversationMode(f.conversationId, "plan");
      const step = seedProposal(f, projectId, [todo("A"), todo("B", { dependsOn: [0] })], "Plan");
      const turns: TurnInput[] = [];
      const receipt = confirmPlan(f.db, f.userId, f.conversationId, step, { action: "execute", todoIndexes: [0, 1] }, t => { turns.push(t); return "run-1"; });
      assert.equal(receipt.runId, "run-1");
      assert.equal(receipt.fleetId, undefined);
      assert.equal(turns[0]!.goalId, undefined);
      assert.equal(turns[0]!.projectId, projectId);
      assert.equal(turns[0]!.maxSteps, 24);
      assert.equal(planExecutionMaxSteps(30), 64);
      assert.equal(new ProjectManagerRepository(f.db, f.userId).listWorkItems(projectId).length, 2);
      assert.equal((f.db.prepare("SELECT count(*) AS n FROM fleets").get() as { n: number }).n, 0);
      // Confirmation itself leaves Plan Mode.
      assert.equal(f.ledger.log.getConversation(f.conversationId)!.mode, "execute");
    } finally { f.db.close(); }

    const g = fixture();
    try {
      const step = seedProposal(g, null, [todo("A")], "Plan");
      const turns: TurnInput[] = [];
      const receipt = confirmPlan(g.db, g.userId, g.conversationId, step, { action: "execute", todoIndexes: [0] }, t => { turns.push(t); return "r"; });
      assert.equal(receipt.fleetId, undefined);
      assert.equal(turns[0]!.goalId, undefined);
      assert.equal(turns[0]!.maxSteps, 20);
    } finally { g.db.close(); }
  });

  it("marks older unconfirmed proposals superseded, links the chain, and rejects their confirmation with 409 semantics", () => {
    const f = fixture();
    try {
      const first = seedProposal(f, null, [todo("A")], "v1");
      const second = seedProposal(f, null, [todo("A2")], "v2");
      const messages = attachPlanProposals(f.db, f.userId, f.conversationId, f.ledger.log.listMessages(f.conversationId));
      const proposals = messages.map(m => (m as { planProposal?: Record<string, unknown> }).planProposal);
      assert.equal(proposals[0]!.supersededBy, second);
      assert.equal(proposals[0]!.previousStepId, undefined);
      assert.equal(proposals[1]!.previousStepId, first);
      assert.equal(proposals[1]!.supersededBy, undefined);
      assert.throws(() => confirmPlan(f.db, f.userId, f.conversationId, first, { action: "save", todoIndexes: [0] }, () => "r"),
        (error: unknown) => error instanceof AgentError && error.code === "COPILOT_PLAN_SUPERSEDED");
    } finally { f.db.close(); }
  });

  it("never supersedes a confirmed proposal and keeps its receipt idempotent", () => {
    const f = fixture();
    try {
      const first = seedProposal(f, null, [todo("A")], "v1");
      const input = { action: "execute" as const, todoIndexes: [0] };
      const receipt = confirmPlan(f.db, f.userId, f.conversationId, first, input, () => "run-x");
      seedProposal(f, null, [todo("B")], "v2");
      const messages = attachPlanProposals(f.db, f.userId, f.conversationId, f.ledger.log.listMessages(f.conversationId));
      const firstProposal = (messages[0] as { planProposal: Record<string, unknown> }).planProposal;
      assert.equal(firstProposal.supersededBy, undefined);
      assert.deepEqual(confirmPlan(f.db, f.userId, f.conversationId, first, input, () => "other"), receipt);
    } finally { f.db.close(); }
  });
});

describe("plan confirmation: fleet", () => {
  const dirs: string[] = [];
  after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });
  function projectDir(gitRepo: boolean): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-plan-fleet-")));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "README.md"), "# Plan\n");
    if (gitRepo) {
      const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Owner", "-c", "user.email=owner@example.com", ...args],
        { cwd: dir, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
      git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "initial");
    }
    return dir;
  }
  const rejectsWith = (code: string) => (error: unknown) => error instanceof AgentError && error.code === code;
  const never = () => { throw new Error("fleet confirmation must not enqueue a run"); };

  it("creates the project's fleet, adopts board items as owner tasks, queues events and is idempotent per receipt", () => {
    const f = fixture();
    try {
      const projectId = new ProjectRepository(f.db, f.userId).create({ name: "Fleet P", path: projectDir(true), aiTool: "" }).id;
      f.ledger.log.setConversationProject(f.conversationId, projectId);
      const step = seedProposal(f, projectId, [
        todo("A", { description: "Do A", verifyCommand: "pnpm test", risk: "low" }), todo("B", { dependsOn: [0] }), todo("Unselected"),
      ], "Fleet plan");
      const input = { action: "fleet" as const, todoIndexes: [0, 1] };
      const receipt = confirmPlan(f.db, f.userId, f.conversationId, step, input, never);
      assert.equal(receipt.action, "fleet");
      assert.equal(receipt.runId, undefined);

      const store = new FleetStore(f.db, f.userId);
      const fleet = store.getFleetByProject(projectId)!;
      assert.equal(receipt.fleetId, fleet.id);
      const tasks = store.listTasks(fleet.id);
      assert.deepEqual(tasks.map(task => task.description), ["A", "B"]);
      assert.equal(tasks[0]!.verify_command, "pnpm test");
      assert.match(tasks[0]!.details ?? "", /Do A/);
      assert.match(tasks[0]!.details ?? "", /Risk: low/);
      const board = new ProjectManagerRepository(f.db, f.userId);
      assert.deepEqual(board.listWorkItems(projectId).map(item => item.title).sort(), ["A", "B"]);
      assert.deepEqual(tasks.map(task => task.work_item_id).sort(), board.listWorkItems(projectId).map(item => item.id).sort());

      const events = f.db.prepare("SELECT kind FROM fleet_events WHERE fleet_id=? ORDER BY rowid").all(fleet.id) as Array<{ kind: string }>;
      assert.deepEqual(events.map(event => event.kind).sort(), ["owner_message", "task_added", "task_added"]);
      assert.match((f.db.prepare("SELECT payload_json FROM fleet_events WHERE fleet_id=? AND kind='owner_message'").get(fleet.id) as { payload_json: string }).payload_json, /Fleet plan/);

      assert.deepEqual(confirmPlan(f.db, f.userId, f.conversationId, step, input, never), receipt);
      assert.equal(store.listTasks(fleet.id).length, 2);
      assert.equal(board.listWorkItems(projectId).length, 2);
      assert.throws(() => confirmPlan(f.db, f.userId, f.conversationId, step, { action: "fleet", todoIndexes: [0] }, never), rejectsWith("COPILOT_REQUEST_CONFLICT"));
    } finally { f.db.close(); }
  });

  it("reuses an existing fleet instead of creating a second one", () => {
    const f = fixture();
    try {
      const projectId = new ProjectRepository(f.db, f.userId).create({ name: "Fleet P", path: projectDir(true), aiTool: "" }).id;
      f.ledger.log.setConversationProject(f.conversationId, projectId);
      const existing = new FleetStore(f.db, f.userId).createFleet({ projectId });
      const step = seedProposal(f, projectId, [todo("A")], "Plan");
      const receipt = confirmPlan(f.db, f.userId, f.conversationId, step, { action: "fleet", todoIndexes: [0] }, never);
      assert.equal(receipt.fleetId, existing.id);
      assert.equal((f.db.prepare("SELECT count(*) AS n FROM fleets").get() as { n: number }).n, 1);
    } finally { f.db.close(); }
  });

  it("requires a project and a git project, and leaves nothing behind when refused", () => {
    const f = fixture();
    try {
      const noProject = seedProposal(f, null, [todo("A")], "No project");
      assert.throws(() => confirmPlan(f.db, f.userId, f.conversationId, noProject, { action: "fleet", todoIndexes: [0] }, never), rejectsWith("COPILOT_PLAN_PROJECT_REQUIRED"));

    } finally { f.db.close(); }

    const g = fixture();
    try {
      const projectId = new ProjectRepository(g.db, g.userId).create({ name: "Plain", path: projectDir(false), aiTool: "" }).id;
      g.ledger.log.setConversationProject(g.conversationId, projectId);
      const step = seedProposal(g, projectId, [todo("A")], "Plain project");
      assert.throws(() => confirmPlan(g.db, g.userId, g.conversationId, step, { action: "fleet", todoIndexes: [0] }, never), rejectsWith("FLEET_GIT_REQUIRED"));
      assert.equal(new ProjectManagerRepository(g.db, g.userId).listWorkItems(projectId).length, 0, "board writes roll back with the refusal");
      assert.equal((g.db.prepare("SELECT count(*) AS n FROM fleets").get() as { n: number }).n, 0);
      assert.equal((g.db.prepare("SELECT count(*) AS n FROM fleet_events").get() as { n: number }).n, 0);
    } finally { g.db.close(); }
  });
});
