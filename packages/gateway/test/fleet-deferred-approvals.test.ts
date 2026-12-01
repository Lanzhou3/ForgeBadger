import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { NotificationRepository } from "../src/db/repositories/notification-repository.js";
import type { AgentStackDeps } from "../src/services/agent/agent-stack.js";
import { CopilotConversationLog } from "../src/services/agent/conversation-log.js";
import { createCopilotOrchestrator } from "../src/services/agent/orchestrator.js";
import type { AgentLlmClient, AgentLlmStreamEvent } from "../src/services/agent/orchestrator-types.js";
import { createAgentToolRegistry } from "../src/services/agent/tool-registry.js";
import type { TurnInput } from "../src/services/agent/run-ledger.js";
import { createFleetTaskTools } from "../src/services/agent/tools/fleet-task-tool.js";
import { createFleetDispatchTools } from "../src/services/agent/tools/fleet-dispatch-tool.js";
import { createFleetSandboxTools } from "../src/services/agent/tools/fleet-sandbox-tool.js";
import { createFleetReviewTools } from "../src/services/agent/tools/fleet-review-tool.js";
import { defaultCopilotTeam, setCopilotTeamRoster, type TeamMember } from "../src/services/agent/team-roster.js";
import { AgentError } from "../src/services/agent/types.js";
import {
  decideFleetApproval, listFleetApprovals, MAX_UNDECIDED_PER_FLEET, seededApprovalUsable, setFleetDeferredApprovals
} from "../src/services/fleet/fleet-approvals.js";
import { FleetInbox } from "../src/services/fleet/fleet-inbox.js";
import { FleetStore } from "../src/services/fleet/fleet-store.js";
import { pumpFleet } from "../src/services/fleet/fleet-worker.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";
import { InMemorySessionManager } from "../src/services/session-manager.js";

const masterKey = "abcdef0123456789abcdef0123456789";
const stateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-fleet-deferred-state-")));
process.env.FORGEBADGER_STATE_DIR = stateRoot;
process.env.CLAUDE_CONFIG_DIR = path.join(stateRoot, "claude-config");
const adapterCommandRunner = async (command: string) => ({ exitCode: 0, stdout: `${command} 1.0.0`, stderr: "" });

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8",
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "O", GIT_AUTHOR_EMAIL: "o@example.com",
      GIT_COMMITTER_NAME: "O", GIT_COMMITTER_EMAIL: "o@example.com" }
  }).trim();
}

function terminalManager(): InMemorySessionManager {
  const ready = "some output\n› Ask Codex to do anything\n────────────\n❯ \n────────────\n";
  let pane = ready;
  return new InMemorySessionManager({
    async createSession() {}, async killSession() {}, async listSessions() { return []; }, async hasSession() { return true; },
    async capturePane() { return pane; }, async inspectPane() { return { content: pane, dead: false }; },
    async stageProgrammaticInput(_name: string, data: string) { pane = `› ${data}\n────────────\n❯ ${data}\n────────────\n`; },
    async pressEnter() { pane = ready; }
  } as never, undefined, undefined, { sleep: async () => {} });
}

/** A model turn: call one tool, or answer. Turns are consumed in order across runs; every request is recorded. */
type Turn = { tool: string; args: Record<string, unknown> } | { text: string };

function fixture() {
  const db = new Database(":memory:");
  migrate(drizzle(db), { migrationsFolder: path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/db/migrations") });
  const user = new UserRepository(db).create(`fleet-deferred-${randomUUID()}@example.com`, "hash");
  const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-fleet-deferred-project-")));
  fs.writeFileSync(path.join(projectDir, "README.md"), "x\n");
  git(projectDir, "init", "-q", "-b", "main"); git(projectDir, "add", "-A"); git(projectDir, "commit", "-q", "-m", "init");
  const projectId = randomUUID();
  db.prepare("INSERT INTO projects(id,user_id,name,path,ai_tool,status) VALUES(?,?,?,?,?,?)").run(projectId, user.id, "p", projectDir, "claude", "active");
  const store = new FleetStore(db, user.id);
  const fleet = store.createFleet({ projectId });
  const turns: Turn[] = [];
  const requests: string[] = [];
  const llm: AgentLlmClient = {
    async stream(request) {
      requests.push(JSON.stringify(request.messages));
      const turn = turns.shift() ?? { text: "done" };
      if ("tool" in turn) {
        (request.onEvent as (event: AgentLlmStreamEvent) => void)({ type: "tool_call", toolCall: { id: `call-${randomUUID()}`, name: turn.tool, arguments: JSON.stringify(turn.args) } });
        return { message: "" };
      }
      return { message: turn.text };
    },
    async summarize() { return ""; },
    async generateTitle() { return ""; }
  };
  const sessionManager = terminalManager();
  const orchestrator = createCopilotOrchestrator({
    db, masterKey, llm, eventBus: new ForgeBadgerEventBus(), sessionManager, adapterCommandRunner,
    toolRegistry: createAgentToolRegistry([...createFleetTaskTools(), ...createFleetDispatchTools(), ...createFleetSandboxTools(), ...createFleetReviewTools()])
  });
  const deps = { db, masterKey, eventBus: new ForgeBadgerEventBus() } as AgentStackDeps;
  const log = new CopilotConversationLog(db, user.id);
  /** Admit and drive one lead run to its end. */
  const leadRun = async (userText = "event batch") => {
    const runId = orchestrator.enqueue({ userId: user.id, conversationId: fleet.conversation_id, userText, source: "user", clientRequestId: randomUUID(), goalId: fleet.id });
    await new Promise(resolve => setImmediate(resolve));
    await orchestrator.executeRun(user.id, runId);
    return runId;
  };
  /** Let the fleet pump admit the next lead run through the real orchestrator, then drive it. */
  const pumpAndRun = async () => {
    const decision = pumpFleet(deps, user.id, fleet.id, { enqueue: (_userId, input) => orchestrator.enqueue(input) });
    assert.equal(decision.action, "enqueued");
    const runId = (decision as { runId: string }).runId;
    await new Promise(resolve => setImmediate(resolve));
    await orchestrator.executeRun(user.id, runId);
    return runId;
  };
  const task = (description = "Feature") => store.addTask(fleet.id, { description, acceptance: ["It works"], createdBy: "owner" });
  const dispatch = (taskId: string, instructions = "go") => ({ tool: "fleet_dispatch_task", args: { taskId, memberId: "claude-a", instructions } });
  const actions = () => db.prepare("SELECT * FROM copilot_pending_actions WHERE user_id=? ORDER BY created_at, rowid").all(user.id) as Array<{ id: string; status: string; run_id: string; step_id: string; input_json: string; decided_at: number | null }>;
  const results = (runId: string) => log.listMessages(fleet.conversation_id).filter(message => message.runId === runId && message.kind === "tool_result").map(message => message.content);
  return { db, user, store, fleet, deps, log, turns, requests, leadRun, pumpAndRun, task, dispatch, actions, results, projectDir };
}

function member(id: string, adapter: TeamMember["adapter"], roles: TeamMember["roles"]): TeamMember {
  return { id, name: id, title: "Engineer", description: "Careful", adapter, roles, enabled: true };
}
const rejectsWith = (code: string) => (error: unknown) => error instanceof AgentError && error.code === code;

describe("fleet deferred approvals", () => {
  const dbs: Database.Database[] = [];
  const tracked = <T extends { db: Database.Database }>(f: T): T => { dbs.push(f.db); return f; };
  beforeEach(() => {
    setCopilotTeamRoster({ maxParallelWriters: 3, members: [member("claude-a", "claude", ["writer"]), member("codex-rev", "codex", ["reviewer"])] });
    setFleetDeferredApprovals(true);
  });
  afterEach(() => setFleetDeferredApprovals(false));
  after(() => { setCopilotTeamRoster(defaultCopilotTeam()); for (const db of dbs) if (db.open) db.close(); fs.rmSync(stateRoot, { recursive: true, force: true }); });

  it("defers an uncovered call, keeps the fleet free, and runs the approved call once as the next lead run's first step", async () => {
    const f = tracked(fixture());
    const t = f.task();
    f.turns.push(f.dispatch(t.id));
    const first = await f.leadRun();

    // The run finished instead of parking; the call waits as a fleet approval.
    assert.equal(f.log.getRun(first)?.status, "completed");
    assert.match(f.results(first)[0]!, /"deferred":true/);
    const [deferred] = f.actions();
    assert.equal(deferred!.status, "deferred");
    assert.equal(f.store.getTask(f.fleet.id, t.id)!.dispatch_status, null, "nothing ran yet");
    assert.equal(new NotificationRepository(f.db, f.user.id).list(20).filter(item => item.type === "copilot_fleet").length, 1);
    assert.deepEqual(listFleetApprovals(f.db, f.user.id, f.fleet.id).map(item => [item.id, item.status, item.taskId]), [[deferred!.id, "pending", t.id]]);

    // The conversation is free: another lead run is admitted and sees the open approval in its context.
    const second = await f.leadRun("another event");
    assert.equal(f.log.getRun(second)?.status, "completed");
    assert.match(f.requests.at(-1)!, /awaitingOwnerApproval/);

    const approval = decideFleetApproval(f.db, f.user.id, f.fleet.id, deferred!.id, true);
    assert.equal(approval.status, "approved");
    assert.throws(() => decideFleetApproval(f.db, f.user.id, f.fleet.id, deferred!.id, false), rejectsWith("FLEET_APPROVAL_STATE"), "decided once");

    const third = await f.pumpAndRun();
    assert.equal(f.log.getRun(third)?.status, "completed");
    const row = f.store.getTask(f.fleet.id, t.id)!;
    assert.deepEqual([row.dispatch_status, row.member_id], ["running", "claude-a"], "the approved dispatch ran");
    assert.equal(f.actions().find(action => action.id === deferred!.id)!.status, "deferred_consumed");
    // The model's first request in that run already has the event line and the call's result in its latest turn.
    const firstRequest = f.requests.at(-1)!;
    assert.match(firstRequest, /runs as the first step of this run/);
    assert.match(firstRequest, /fleet_dispatch_task/);
    assert.ok(f.results(third).length === 1 && !f.results(third)[0]!.includes("Denied"), "one executed result");

    // Nothing left to seed: the next pump finds no event and no approval.
    assert.equal(pumpFleet(f.deps, f.user.id, f.fleet.id, { enqueue: () => { throw new Error("must not run"); } }).action, "idle");
  });

  it("consumes an approval at most once", async () => {
    const f = tracked(fixture());
    const t = f.task();
    f.turns.push(f.dispatch(t.id));
    await f.leadRun();
    const [deferred] = f.actions();
    decideFleetApproval(f.db, f.user.id, f.fleet.id, deferred!.id, true);
    const step = { id: "s", tool_call_id: `fbd_${deferred!.id.replace(/-/g, "")}`, tool_name: "fleet_dispatch_task",
      input_json: deferred!.input_json, input_digest: (f.db.prepare("SELECT input_digest FROM copilot_pending_actions WHERE id=?").get(deferred!.id) as { input_digest: string }).input_digest } as never;
    assert.equal(seededApprovalUsable(f.db, f.user.id, f.fleet.id, step, true), true);
    assert.equal(seededApprovalUsable(f.db, f.user.id, f.fleet.id, step, true), false);
    // A different input on the same seeded id never matches.
    const altered = { ...(step as object), input_json: deferred!.input_json.replace("go", "rm") } as never;
    assert.equal(seededApprovalUsable(f.db, f.user.id, f.fleet.id, altered, false), false);
  });

  it("tells the lead about a rejection and runs nothing", async () => {
    const f = tracked(fixture());
    const t = f.task();
    f.turns.push(f.dispatch(t.id));
    await f.leadRun();
    const [deferred] = f.actions();
    decideFleetApproval(f.db, f.user.id, f.fleet.id, deferred!.id, false);
    const runId = await f.pumpAndRun();
    assert.match(f.requests.at(-1)!, /The owner rejected your deferred fleet_dispatch_task call/);
    assert.equal(f.results(runId).length, 0);
    assert.equal(f.store.getTask(f.fleet.id, t.id)!.dispatch_status, null);
  });

  it("expires an approval that did not start within the window, and one whose fleet was paused", async () => {
    const f = tracked(fixture());
    const a = f.task("A"); const b = f.task("B");
    f.turns.push(f.dispatch(a.id), f.dispatch(b.id));
    await f.leadRun();
    const [first, second] = f.actions();
    decideFleetApproval(f.db, f.user.id, f.fleet.id, first!.id, true);
    f.db.prepare("UPDATE copilot_pending_actions SET decided_at=? WHERE id=?").run(Date.now() - 16 * 60_000, first!.id);
    const runId = await f.pumpAndRun();
    assert.match(f.requests.at(-1)!, /expired before it could run/);
    assert.equal(f.results(runId).length, 0);
    assert.equal(f.actions().find(action => action.id === first!.id)!.status, "deferred_expired");

    decideFleetApproval(f.db, f.user.id, f.fleet.id, second!.id, true);
    // Seeded, then the owner pauses before the run starts: the run stops and the approval is gone.
    const decision = pumpFleet(f.deps, f.user.id, f.fleet.id, { enqueue: (_userId, input) => createRunFor(f, input) });
    assert.equal(decision.action, "enqueued");
    f.store.setStatus(f.fleet.id, "paused", "owner");
    assert.equal(f.actions().find(action => action.id === second!.id)!.status, "deferred_expired");
    assert.equal(f.store.getTask(f.fleet.id, b.id)!.dispatch_status, null);
  });

  it("refuses a second call on a task whose call waits for the owner, and caps open approvals", async () => {
    const f = tracked(fixture());
    const t = f.task();
    f.turns.push(f.dispatch(t.id), f.dispatch(t.id, "different input"));
    const runId = await f.leadRun();
    const [, refused] = f.results(runId);
    assert.match(refused!, /waiting for the owner/);
    assert.equal(f.actions().length, 1);

    const others = Array.from({ length: MAX_UNDECIDED_PER_FLEET }, (_, index) => f.task(`T${index}`));
    for (const other of others) f.turns.push(f.dispatch(other.id));
    const capped = await f.leadRun();
    assert.match(f.results(capped).at(-1)!, /already wait for the owner's approval/);
    assert.equal(f.actions().filter(action => action.status === "deferred").length, MAX_UNDECIDED_PER_FLEET);
  });

  it("ignores a forged approval event and refuses another tenant, a tampered input and a paused fleet", async () => {
    const f = tracked(fixture());
    const t = f.task();
    f.turns.push(f.dispatch(t.id));
    await f.leadRun();
    const [deferred] = f.actions();

    // An approval_decided event without an owner decision only wakes the lead; nothing is seeded.
    new FleetInbox(f.db, f.user.id).enqueue(f.fleet.id, { kind: "approval_decided", dedupeKey: "forged", payload: { actionId: deferred!.id } });
    const runId = await f.pumpAndRun();
    assert.match(f.requests.at(-1)!, /is still waiting for the owner/);
    assert.equal(f.results(runId).length, 0);
    assert.equal(f.actions().find(action => action.id === deferred!.id)!.status, "deferred");

    const stranger = new UserRepository(f.db).create(`stranger-${randomUUID()}@example.com`, "hash");
    assert.throws(() => decideFleetApproval(f.db, stranger.id, f.fleet.id, deferred!.id, true), rejectsWith("COPILOT_NOT_FOUND"));

    f.db.prepare("UPDATE copilot_pending_actions SET input_json=? WHERE id=?").run(deferred!.input_json.replace("go", "rm -rf"), deferred!.id);
    assert.throws(() => decideFleetApproval(f.db, f.user.id, f.fleet.id, deferred!.id, true), rejectsWith("FLEET_APPROVAL_STATE"));
    assert.equal(f.actions().find(action => action.id === deferred!.id)!.status, "deferred_expired");

    f.turns.push(f.dispatch(f.task("Next").id));
    await f.leadRun();
    const next = f.actions().at(-1)!;
    f.store.setStatus(f.fleet.id, "paused", "owner");
    assert.throws(() => decideFleetApproval(f.db, f.user.id, f.fleet.id, next.id, true), rejectsWith("FLEET_APPROVAL_STATE"));
  });

  it("keeps the classic park when the setting is off", async () => {
    const f = tracked(fixture());
    setFleetDeferredApprovals(false);
    const t = f.task();
    f.turns.push(f.dispatch(t.id));
    const runId = await f.leadRun();
    assert.equal(f.log.getRun(runId)?.status, "awaiting_approval");
    assert.deepEqual(f.actions().map(action => action.status), ["pending"]);
    assert.deepEqual(listFleetApprovals(f.db, f.user.id, f.fleet.id), []);
  });
});

/** Admission only (no execution), for steps that must not run. */
function createRunFor(f: ReturnType<typeof fixture>, input: TurnInput): string {
  const id = randomUUID();
  f.db.prepare(`INSERT INTO copilot_runs(id,user_id,conversation_id,status,goal_id,runtime_version,input_json,created_at,updated_at) VALUES(?,?,?,'pending',?,1,?,?,?)`)
    .run(id, f.user.id, input.conversationId, input.goalId ?? null, JSON.stringify(input), Date.now(), Date.now());
  return id;
}
