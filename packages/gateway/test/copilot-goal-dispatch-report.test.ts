import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import type { FleetStore } from "../src/services/fleet/fleet-store.js";
import { addGitProject, createTestFleet, insertScopedRun } from "./helpers/fleet-fixture.js";
import { AgentError } from "../src/services/agent/types.js";
import { createFleetDispatchTools } from "../src/services/agent/tools/fleet-dispatch-tool.js";
import { createCopilotOrchestrator } from "../src/services/agent/orchestrator.js";
import type { AgentLlmClient, AgentLlmStreamEvent } from "../src/services/agent/orchestrator-types.js";
import { createAgentToolRegistry } from "../src/services/agent/tool-registry.js";
import { ForgeBadgerEventBus, type ForgeBadgerEvent } from "../src/services/event-bus.js";
import type { AgentToolContext } from "../src/services/agent/tool-registry.js";
import { InMemorySessionManager } from "../src/services/session-manager.js";
import { settleFleetDispatchFromHook } from "../src/services/fleet/fleet-worker.js";
import { defaultCopilotTeam, setCopilotTeamRoster } from "../src/services/agent/team-roster.js";
import { scopeOfFleet } from "../src/services/execution/scope.js";

const masterKey = "abcdef0123456789abcdef0123456789";
// Session launch materializes Claude settings; keep them out of the real ~/.claude.
const stateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-goal-dispatch-state-")));
process.env.FORGEBADGER_STATE_DIR = stateRoot;
process.env.CLAUDE_CONFIG_DIR = path.join(stateRoot, "claude-config");
const adapterCommandRunner = async (command: string) => ({ exitCode: 0, stdout: `${command} 1.0.0`, stderr: "" });

/** Claude-shaped fake terminal: composer ready, staged text echoed, Enter consumes it. */
function claudeSessionManager(): InMemorySessionManager {
  const ready = "some output\n────────────\n❯ \n────────────\n";
  let pane = ready;
  return new InMemorySessionManager({
    async createSession() {}, async killSession() {}, async listSessions() { return []; }, async hasSession() { return true; },
    async capturePane() { return pane; }, async inspectPane() { return { content: pane, dead: false }; },
    async stageProgrammaticInput(_name: string, data: string) { pane = `────────────\n❯ ${data}\n────────────\n`; },
    async pressEnter() { pane = ready; }
  } as never, undefined, undefined, { sleep: async () => {} });
}

function createTestDb(): Database.Database {
  const db = new Database(":memory:");
  const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/db/migrations");
  migrate(drizzle(db), { migrationsFolder });
  return db;
}

interface DispatchFixture {
  db: Database.Database;
  userId: string;
  goalId: string;
  taskId: string;
  verifyTaskId: string;
  projectDir: string;
  tool: { execute(input: unknown, context: AgentToolContext): Promise<unknown> };
  context: AgentToolContext;
  store: FleetStore;
  sessionManager: InMemorySessionManager;
  workspaceDir(): string;
}

function dispatchFixture(): DispatchFixture {
  const db = createTestDb();
  const user = new UserRepository(db).create("goal-dispatch@example.com", "hash");
  const { projectId, projectDir } = addGitProject(db, user.id, { "README.md": "# Dispatch\n" }, "dispatch-project");
  const { store, fleet } = createTestFleet(db, user.id, projectId);
  const goalId = fleet.id;
  const [task] = store.addTasks(goalId, [{ description: "Dispatch task", acceptance: ["The CLI did the work"] }]);
  const [verifyTask] = store.addTasks(goalId, [{ description: "Verified dispatch task", verifyCommand: "make check", acceptance: ["make check passes"] }]);
  const runId = insertScopedRun(db, user.id, fleet.conversation_id, goalId);
  const tool = createFleetDispatchTools().find(entry => entry.name === "fleet_dispatch_task")!;
  const sessionManager = claudeSessionManager();
  return {
    db, userId: user.id, goalId, taskId: task.id, verifyTaskId: verifyTask.id,
    projectDir, tool, store,
    context: { db, userId: user.id, masterKey: "k", runId, sessionManager, adapterCommandRunner, eventBus: new ForgeBadgerEventBus() } as AgentToolContext,
    sessionManager,
    workspaceDir: () => scopeOfFleet(store.getFleet(goalId)!).workspace_path!
  };
}


describe("fleet dispatch settle report", () => {
  const dbs: Database.Database[] = [];
  function tracked(fixture: DispatchFixture) { dbs.push(fixture.db); return fixture; }
  after(() => {
    setCopilotTeamRoster(defaultCopilotTeam());
    for (const db of dbs) if (db.open) db.close();
    fs.rmSync(stateRoot, { recursive: true, force: true });
  });

  async function dispatched() {
    setCopilotTeamRoster({ maxParallelWriters: 3, members: [{ id: "claude-writer", name: "Claude", title: "", description: "",
      adapter: "claude", roles: ["writer"], enabled: true }] });
    const fixture = tracked(dispatchFixture());
    const { sessionId } = await fixture.tool.execute(
      { taskId: fixture.taskId, aiTool: "claude", instructions: "work" }, fixture.context) as { sessionId: string };
    return { fixture, sessionId };
  }
  const hook = (fixture: DispatchFixture, sessionId: string, patch: Record<string, unknown> = {}) => ({
    type: "session_notification", userId: fixture.userId, sessionId, hookEventName: "Stop",
    notificationType: "task_completed", message: "done", adapter: "claude", ...patch
  }) as unknown as ForgeBadgerEvent;
  const summary = (text: string) => ({ version: 1, runtimeEpoch: "e", identityQuality: "exact_turn", state: "done", observedAt: 1,
    progress: [], verification: [], result: { text, source: "native_final_message" } });
  const lastNote = (fixture: DispatchFixture) => fixture.store.recentJournal(fixture.goalId).map(entry => entry.note)
    .find(note => note.includes("reported task_completed"))!;

  it("includes the CLI final message and changed files in the journal note", async () => {
    const { fixture, sessionId } = await dispatched();
    const wt = fixture.workspaceDir();
    fs.writeFileSync(path.join(wt, "README.md"), "# changed\n");
    fs.writeFileSync(path.join(wt, "new-file.ts"), "export {};\n");
    const out = settleFleetDispatchFromHook(fixture.db, hook(fixture, sessionId, { cliSummary: summary("Implemented the parser.") }));
    assert.deepEqual(out, [{ userId: fixture.userId, fleetId: fixture.goalId }]);
    const note = lastNote(fixture);
    assert.ok(note.includes("not verification"));
    assert.ok(note.includes('CLI report (unverified, from the CLI): "Implemented the parser."'));
    assert.ok(note.includes("README.md") && note.includes("new-file.ts"));
    assert.match(note, /changed files \(\d+\)/);
    assert.ok(note.length <= 1500);
  });

  it("leaves ForgeBadger-managed CLI hook files out of the changed files", async () => {
    const { fixture, sessionId } = await dispatched();
    const wt = fixture.workspaceDir();
    fs.mkdirSync(path.join(wt, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(wt, ".claude", "settings.local.json"), "{}\n");
    fs.writeFileSync(path.join(wt, "work.ts"), "export {};\n");
    settleFleetDispatchFromHook(fixture.db, hook(fixture, sessionId));
    const note = lastNote(fixture);
    assert.ok(note.includes("work.ts"));
    assert.ok(!note.includes("settings.local.json"));
  });

  it("says so when the adapter reports no final message", async () => {
    const { fixture, sessionId } = await dispatched();
    settleFleetDispatchFromHook(fixture.db, hook(fixture, sessionId));
    assert.ok(lastNote(fixture).includes("no final message reported by this adapter"));
  });

  it("degrades without throwing when the workspace is missing or git fails", async () => {
    const { fixture, sessionId } = await dispatched();
    fs.rmSync(fixture.workspaceDir(), { recursive: true, force: true });
    const out = settleFleetDispatchFromHook(fixture.db, hook(fixture, sessionId, { cliSummary: summary("ok") }));
    assert.equal(out.length, 1);
    assert.equal(fixture.store.listTasks(fixture.goalId).find(t => t.id === fixture.taskId)!.dispatch_status, "completed");
    assert.ok(lastNote(fixture).includes("changed files: unavailable"));
  });

  it("caps the file list at 30 paths and reports the remainder", async () => {
    const { fixture, sessionId } = await dispatched();
    const wt = fixture.workspaceDir();
    for (let i = 0; i < 45; i += 1) fs.writeFileSync(path.join(wt, `f${String(i).padStart(2, "0")}.ts`), "x");
    settleFleetDispatchFromHook(fixture.db, hook(fixture, sessionId));
    const note = lastNote(fixture);
    assert.match(note, /changed files \(\d+\)/);
    assert.match(note, /… \d+ more/);
    assert.ok(note.length <= 1500);
  });

  it("reports the task worktree's changed files for a parallel task, not the fleet tree's", async () => {
    setCopilotTeamRoster({ maxParallelWriters: 3, members: [{ id: "claude-writer", name: "Claude", title: "", description: "",
      adapter: "claude", roles: ["writer"], enabled: true }] });
    const fixture = tracked(dispatchFixture());
    const { sessionId } = await fixture.tool.execute(
      { taskId: fixture.verifyTaskId, aiTool: "claude", instructions: "work", parallel: true }, fixture.context) as { sessionId: string };
    const taskDir = (fixture.db.prepare("SELECT working_dir FROM sessions WHERE id=?").get(sessionId) as { working_dir: string }).working_dir;
    assert.notEqual(taskDir, fixture.workspaceDir());
    fs.writeFileSync(path.join(taskDir, "member.ts"), "export {};\n");
    fs.writeFileSync(path.join(fixture.workspaceDir(), "lead.ts"), "export {};\n");
    settleFleetDispatchFromHook(fixture.db, hook(fixture, sessionId, { cliSummary: summary("Done in my worktree.") }));
    const note = lastNote(fixture);
    assert.ok(note.includes("member.ts"), note);
    assert.ok(!note.includes("lead.ts"), note);
    assert.ok(note.includes("Done in my worktree."));
  });

  it("nativeSubagent events do not settle or write a report", async () => {
    const { fixture, sessionId } = await dispatched();
    assert.deepEqual(settleFleetDispatchFromHook(fixture.db, hook(fixture, sessionId, { nativeSubagent: true, cliSummary: summary("sub") })), []);
    assert.equal(fixture.store.listTasks(fixture.goalId).find(t => t.id === fixture.taskId)!.dispatch_status, "running");
    assert.equal(fixture.store.recentJournal(fixture.goalId).some(e => e.note.includes("CLI report")), false);
  });
});
