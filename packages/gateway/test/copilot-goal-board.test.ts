import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { ProjectManagerRepository } from "../src/db/repositories/project-manager-repository.js";
import { createFleetTaskTools } from "../src/services/agent/tools/fleet-task-tool.js";
import { createFleetDispatchTools } from "../src/services/agent/tools/fleet-dispatch-tool.js";
import type { AgentToolContext } from "../src/services/agent/tool-registry.js";
import { AgentError } from "../src/services/agent/types.js";
import { computeToolSurface } from "../src/services/agent/tool-surface.js";
import { createAgentToolRegistry } from "../src/services/agent/tool-registry.js";
import { createPlatformTools } from "../src/services/agent/tools/index.js";
import { defaultCopilotTeam, setCopilotTeamRoster } from "../src/services/agent/team-roster.js";
import { fleetContextMessage } from "../src/services/fleet/fleet-context.js";
import type { FleetStore } from "../src/services/fleet/fleet-store.js";
import { addGitProject, createTestFleet, insertScopedRun, migratedDb } from "./helpers/fleet-fixture.js";

const stateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-goal-board-state-")));
process.env.FORGEBADGER_STATE_DIR = stateRoot;

interface Fixture {
  db: Database.Database;
  userId: string;
  projectId: string;
  goalId: string;
  store: FleetStore;
  board: ProjectManagerRepository;
  context: AgentToolContext;
  tool(name: string): { execute(input: unknown, context: AgentToolContext): Promise<unknown> };
}

function fixture(): Fixture {
  const db = migratedDb();
  const user = new UserRepository(db).create(`goal-board-${randomUUID()}@example.com`, "hash");
  const { projectId } = addGitProject(db, user.id, { "README.md": "# Board\n" }, "board-project");
  const { store, fleet } = createTestFleet(db, user.id, projectId);
  const runId = insertScopedRun(db, user.id, fleet.conversation_id, fleet.id);
  const tools = new Map([...createFleetTaskTools(), ...createFleetDispatchTools()].map(tool => [tool.name, tool]));
  return {
    db, userId: user.id, projectId, goalId: fleet.id, store, board: new ProjectManagerRepository(db, user.id),
    context: { db, userId: user.id, masterKey: "k", runId } as AgentToolContext,
    tool: name => tools.get(name)!
  };
}

async function addTasks(f: Fixture, descriptions: unknown[]) {
  return (await f.tool("fleet_add_tasks").execute({ descriptions }, f.context) as { tasks: Array<{ id: string; work_item_id: string | null }> }).tasks;
}

async function updateTask(f: Fixture, taskId: string, status: string, evidence?: string) {
  return f.tool("fleet_update_task").execute({ taskId, status, ...(evidence ? { evidence } : {}) }, f.context);
}

function rejectsWith(code: string) {
  return (error: unknown) => error instanceof AgentError && error.code === code;
}

describe("fleet tasks on the project board", () => {
  const dbs: Database.Database[] = [];
  function tracked(f: Fixture): Fixture { dbs.push(f.db); return f; }
  after(() => { for (const db of dbs) if (db.open) db.close(); fs.rmSync(stateRoot, { recursive: true, force: true }); });

  it("creates no board work items for new fleet tasks", async () => {
    const f = tracked(fixture());
    const tasks = await addTasks(f, ["Write the parser", { description: "Wire the CLI", verifyCommand: "npm test" }]);
    assert.deepEqual(tasks.map(task => task.work_item_id), [null, null]);
    assert.equal(f.board.listWorkItems(f.projectId).length, 0);
  });

  it("adopts existing open work items and refuses invalid adoptions atomically", async () => {
    const f = tracked(fixture());
    const existing = f.board.createWorkItem(f.projectId, { title: "Existing board task", acceptanceCriteria: ["Done right"] });
    const [adopted] = await addTasks(f, [{ workItemId: existing.id }]);
    assert.equal(adopted!.work_item_id, existing.id);
    assert.equal(f.store.listTasks(f.goalId)[0]!.description, "Existing board task");

    const before = f.board.listWorkItems(f.projectId).length;
    await assert.rejects(addTasks(f, ["Would be orphaned", { workItemId: existing.id }]), rejectsWith("COPILOT_GOAL_INPUT_INVALID"));
    await assert.rejects(addTasks(f, ["Would be orphaned", { workItemId: randomUUID() }]), rejectsWith("COPILOT_NOT_FOUND"));
    assert.equal(f.board.listWorkItems(f.projectId).length, before, "no board item survives a refused batch");
    assert.equal(f.store.listTasks(f.goalId).length, 1, "a refused batch adds no task");

    const closed = f.board.createWorkItem(f.projectId, { title: "Closed" });
    f.board.updateWorkItemStatus(f.projectId, closed.id, { status: "cancelled" });
    await assert.rejects(addTasks(f, [{ workItemId: closed.id }]), rejectsWith("COPILOT_GOAL_INPUT_INVALID"));
  });

  it("mirrors fleet task progress onto an adopted item but never accepts it", async () => {
    const f = tracked(fixture());
    const item = f.board.createWorkItem(f.projectId, { title: "Ship feature", acceptanceCriteria: ["works"] });
    const [task] = await addTasks(f, [{ workItemId: item.id }]);
    const status = () => f.board.getWorkItem(f.projectId, item.id)!.status;
    await updateTask(f, task!.id, "in_progress");
    assert.equal(status(), "in_progress");
    await updateTask(f, task!.id, "failed");
    assert.equal(status(), "blocked");
    await updateTask(f, task!.id, "pending");
    assert.equal(status(), "todo");
    await updateTask(f, task!.id, "passes", "unit tests green");
    assert.equal(status(), "ready_for_review", "todo reaches review through in_progress");
    const mirrored = f.board.getWorkItem(f.projectId, item.id)!;
    assert.ok(mirrored.evidenceRefs.some(ref => ref.ref === `copilot-goal:${f.goalId}/task:${task!.id}`));
    assert.notEqual(mirrored.status, "done");
  });

  it("leaves a work item alone while a board dispatch owns it", async () => {
    const f = tracked(fixture());
    const item = f.board.createWorkItem(f.projectId, { title: "Board-dispatched", acceptanceCriteria: ["x"] });
    const [task] = await addTasks(f, [{ workItemId: item.id }]);
    f.board.updateWorkItem(f.projectId, item.id, { details: { taskPacket: { attempt: { status: "dispatched" } } } });
    await updateTask(f, task!.id, "in_progress");
    assert.equal(f.board.getWorkItem(f.projectId, item.id)!.status, "todo");
  });

  it("mirrors again once a board dispatch is reconciled", async () => {
    const f = tracked(fixture());
    const item = f.board.createWorkItem(f.projectId, { title: "Was board-dispatched", acceptanceCriteria: ["x"] });
    const [task] = await addTasks(f, [{ workItemId: item.id }]);
    const attempt = { id: "a1", originIntentId: "i1", sessionId: "s1", promptDigest: "d", notificationBaseline: 0, status: "dispatched",
      createdAt: new Date().toISOString(), consumedNotificationId: "n1" };
    f.board.updateWorkItem(f.projectId, item.id, { details: { taskPacket: { attempt } } });
    await updateTask(f, task!.id, "in_progress");
    assert.equal(f.board.getWorkItem(f.projectId, item.id)!.status, "in_progress");
  });

  it("does not sync owner board decisions back into the fleet task", async () => {
    const f = tracked(fixture());
    const item = f.board.createWorkItem(f.projectId, { title: "Owner-accepted", acceptanceCriteria: ["x"] });
    const [task] = await addTasks(f, [{ workItemId: item.id }]);
    f.board.updateWorkItemStatus(f.projectId, item.id, { status: "in_progress" });
    f.board.updateWorkItemStatus(f.projectId, item.id, { status: "done", manualCompletionReason: "Reviewed by owner" });
    assert.equal(f.store.listTasks(f.goalId).find(entry => entry.id === task!.id)!.status, "pending");
    // A final board item is never rewritten by the mirror.
    await updateTask(f, task!.id, "in_progress");
    assert.equal(f.board.getWorkItem(f.projectId, item.id)!.status, "done");
  });

  it("keeps shared projects off the board link", async () => {
    const f = tracked(fixture());
    const member = new UserRepository(f.db).create(`member-${randomUUID()}@example.com`, "hash");
    f.db.prepare("INSERT INTO collaboration_members(project_id,user_id,member_id,role) VALUES(?,?,?,?)").run(f.projectId, f.userId, member.id, "developer");
    const [task] = await addTasks(f, ["Unlinked"]);
    assert.equal(task!.work_item_id, null);
    assert.equal(f.board.listWorkItems(f.projectId).length, 0);
    await assert.rejects(addTasks(f, [{ workItemId: randomUUID() }]), rejectsWith("COPILOT_GOAL_BOARD_UNAVAILABLE"));
  });

  it("refuses to dispatch a task whose board blockers are not done", async () => {
    setCopilotTeamRoster({ maxParallelWriters: 3, members: [{ id: "claude-writer", name: "Claude", title: "", description: "",
      adapter: "claude", roles: ["writer"], enabled: true }] });
    try {
      const f = tracked(fixture());
      const schemaItem = f.board.createWorkItem(f.projectId, { title: "Schema", acceptanceCriteria: ["x"] });
      const apiItem = f.board.createWorkItem(f.projectId, { title: "API", acceptanceCriteria: ["x"] });
      const [, api] = await addTasks(f, [{ workItemId: schemaItem.id }, { workItemId: apiItem.id }]);
      f.board.addWorkItemDependency(f.projectId, apiItem.id, schemaItem.id);
      await assert.rejects(f.tool("fleet_dispatch_task").execute({ taskId: api!.id, aiTool: "claude", instructions: "build the API" }, f.context),
        (error: unknown) => rejectsWith("COPILOT_GOAL_TASK_BLOCKED")(error) && /Schema/.test((error as Error).message));
    } finally { setCopilotTeamRoster(defaultCopilotTeam()); }
  });

  it("offers board planning tools to fleet runs, not to plain chat", () => {
    const registry = createAgentToolRegistry(createPlatformTools());
    const visible = (input: Record<string, unknown>) => new Set(computeToolSurface(input, { registry, hasSessionManager: true }).visible.map(tool => tool.name));
    const planning = ["pm_get_plan", "pm_set_goal", "pm_update_task_plan", "pm_manage_stage", "pm_manage_dependency", "pm_attach_evidence"];
    const chat = visible({ source: "user" });
    for (const name of planning) assert.equal(chat.has(name), false, `${name} hidden in plain chat`);
    const fleetRun = visible({ source: "user", goalId: randomUUID(), fleet: true });
    for (const name of planning) assert.ok(fleetRun.has(name), `${name} visible in a fleet run`);
    for (const name of ["pm_review_task", "pm_delete_work_item"]) assert.equal(fleetRun.has(name), false);
  });

  it("gives the model task ids and verify commands in the fleet context", async () => {
    const f = tracked(fixture());
    const [task] = await addTasks(f, [{ description: "Context task", verifyCommand: "npm test" }]);
    const message = fleetContextMessage(f.db, f.userId, f.goalId)!;
    const state = JSON.parse(message.slice(message.indexOf("{"))) as { tasks: Array<Record<string, unknown>> };
    assert.deepEqual({ id: state.tasks[0]!.id, verifyCommand: state.tasks[0]!.verifyCommand }, { id: task!.id, verifyCommand: "npm test" });
  });
});
