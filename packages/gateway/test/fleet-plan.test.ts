import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

import { UserRepository } from '../src/db/repositories/user-repository.js';
import { ForgeBadgerEventBus } from '../src/services/event-bus.js';
import { planActions, planBoardErrors, planShapeErrors, planSummary } from '../src/services/execution/plan.js';
import { FleetPlans, advanceFleetPlan } from '../src/services/fleet/fleet-plan.js';
import { FleetStore, type FleetTaskRow } from '../src/services/fleet/fleet-store.js';

/**
 * Plan as code (0169, docs/2026-11-30-fleet-hardening-plan.md Phase 5).
 *
 * Two halves: the stored document (validated at the boundary) and the pure
 * scheduler (board state in, batch out). Same plan + same board = same batch is the
 * property that makes a fleet comparable, so it is what the tests pin.
 */

const dbs: Database.Database[] = [];
const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-fleet-plan-state-'));
process.env.FORGEBADGER_STATE_DIR = stateRoot;

function fixture() {
  const db = new Database(':memory:');
  dbs.push(db);
  migrate(drizzle(db), { migrationsFolder: path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/db/migrations') });
  const user = new UserRepository(db).create(`fleet-plan-${randomUUID()}@example.com`, 'hash');
  const other = new UserRepository(db).create(`fleet-plan-other-${randomUUID()}@example.com`, 'hash');
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-fleet-plan-project-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), 'x\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir, stdio: 'ignore' });
  const projectId = randomUUID();
  db.prepare('INSERT INTO projects(id,user_id,name,path,ai_tool,status) VALUES(?,?,?,?,?,?)').run(projectId, user.id, 'p', projectDir, 'claude', 'active');
  const store = new FleetStore(db, user.id);
  const fleet = store.createFleet({ projectId });
  return { db, userId: user.id, otherId: other.id, store, fleetId: fleet.id, deps: { db, masterKey: 'k', eventBus: new ForgeBadgerEventBus() } as never };
}

/** A task row shaped for the pure scheduler. */
function row(overrides: Partial<FleetTaskRow> & { id: string; seq: number }): FleetTaskRow {
  return {
    user_id: 'u', goal_id: 'f', description: 'd', status: 'pending', evidence: null,
    verify_command: null, verified_at: null, verify_exit_code: null,
    dispatched_session_id: null, dispatch_status: null, dispatch_updated_at: null,
    work_item_id: null, created_at: 1, updated_at: 1,
    fleet_id: 'f', details: null, member_id: null, file_scope_json: null, acceptance_json: null,
    hold_question: null, hold_asked_at: null, created_by: 'owner',
    task_digest: null, verified_commit: null, depends_on_json: '[]', attempts: 0, max_attempts: 3,
    report_json: null, blocked_reason: null,
    ...overrides
  } as FleetTaskRow;
}

after(() => { for (const db of dbs) if (db.open) db.close(); fs.rmSync(stateRoot, { recursive: true, force: true }); });

describe('plan validation', () => {
  it('rejects duplicate, empty and off-board nodes', () => {
    assert.deepEqual(planShapeErrors([{ taskId: 'a' }, { taskId: 'a' }]), ['node 1: task a appears twice']);
    assert.deepEqual(planShapeErrors([{ taskId: '  ' }]), ['node 0: taskId is required']);
    assert.deepEqual(planShapeErrors('nope'), ['nodes must be an array']);
    assert.deepEqual(planBoardErrors([{ taskId: 'a' }], [row({ id: 'b', seq: 1 })]), ["task a is not on this fleet's board"]);
  });

  it('refuses a plan with an unknown task and keeps a versioned document', () => {
    const f = fixture();
    const plans = new FleetPlans(f.db, f.userId);
    const task = f.store.addTask(f.fleetId, { description: 'One', createdBy: 'owner' });
    assert.throws(() => plans.save(f.fleetId, { nodes: [{ taskId: randomUUID() }] }), /not on this fleet's board/);
    const first = plans.save(f.fleetId, { nodes: [{ taskId: task.id }] });
    assert.deepEqual([first.version, first.status, first.nodes.length], [1, 'draft', 1]);
    const second = plans.save(f.fleetId, { nodes: [{ taskId: task.id, memberId: 'claude-a' }], status: 'active' });
    assert.deepEqual([second.version, second.status, second.nodes[0]!.memberId], [2, 'active', 'claude-a']);
    assert.ok(f.store.recentJournal(f.fleetId, 5).some(entry => entry.note.startsWith('Plan v2 written: 1 node(s), active')));
    // One plan per fleet, and it belongs to its tenant.
    assert.equal(new FleetPlans(f.db, f.otherId).get(f.fleetId), undefined);
    assert.throws(() => new FleetPlans(f.db, f.otherId).save(f.fleetId, { nodes: [] }), /Fleet not found/);
  });
});

describe('deterministic scheduler', () => {
  it('proposes dispatches in plan order up to the writer cap', () => {
    const tasks = [row({ id: 'a', seq: 1 }), row({ id: 'b', seq: 2 }), row({ id: 'c', seq: 3 })];
    const actions = planActions({ nodes: [{ taskId: 'c' }, { taskId: 'a' }, { taskId: 'b' }], tasks, running: 0, limit: 2 });
    assert.deepEqual(actions.map(action => [action.kind, action.taskId]),
      [['dispatch', 'c'], ['dispatch', 'a'], ['defer', 'b']]);
    assert.equal((actions[2] as { reason: string }).reason, 'limit');
  });

  it('defers hold, blocked, running and dependency-open tasks', () => {
    const base = row({ id: 'base', seq: 1, status: 'passes' });
    const tasks = [
      base,
      row({ id: 'held', seq: 2, hold_question: 'which API?' }),
      row({ id: 'parked', seq: 3, status: 'blocked', blocked_reason: 'attempts' }),
      row({ id: 'live', seq: 4, dispatch_status: 'running' }),
      row({ id: 'waits', seq: 5, depends_on_json: JSON.stringify(['base']) }),
      row({ id: 'gap', seq: 6, depends_on_json: JSON.stringify(['missing']) })
    ];
    const actions = planActions({ nodes: tasks.map(task => ({ taskId: task.id })), tasks, running: 1, limit: 6 });
    const reasons = actions.map(action => action.kind === 'defer' ? action.reason : action.kind);
    // base is finished -> no action; waits may start (dependency passed); gap is parked.
    assert.deepEqual(reasons, ['hold', 'blocked', 'running', 'dispatch', 'blocked']);
  });

  it('turns a settled turn into a verify action, at most once per pass', () => {
    const tasks = [
      row({ id: 'done', seq: 1, dispatch_status: 'completed', verify_command: 'pnpm test' }),
      row({ id: 'also', seq: 2, dispatch_status: 'completed', verify_command: 'pnpm lint' })
    ];
    const actions = planActions({ nodes: [{ taskId: 'done' }, { taskId: 'also' }], tasks, running: 0, limit: 6, verifyBudget: 1 });
    const kinds = actions.map(action => [action.kind, action.taskId]);
    assert.deepEqual(kinds, [['verify', 'done'], ['defer', 'also']]);
    assert.equal((actions[0] as { command: string }).command, 'pnpm test');
    assert.equal((actions[1] as { reason: string }).reason, 'limit');
  });

  it('never re-verifies a task that already carries a receipt, and defers tasks with no check', () => {
    const tasks = [
      row({ id: 'verified', seq: 1, dispatch_status: 'completed', verify_command: 'pnpm test', verified_at: 10 }),
      row({ id: 'no-check', seq: 2, dispatch_status: 'completed' }),
      // A check that already ran and failed for this attempt: the lead decides, the
      // runner must not run the same shell command again on the next pass.
      row({ id: 'red', seq: 3, dispatch_status: 'completed', verify_command: 'pnpm test', verify_exit_code: 2 })
    ];
    const actions = planActions({ nodes: [{ taskId: 'verified' }, { taskId: 'no-check' }, { taskId: 'red' }], tasks, running: 0, limit: 6 });
    assert.deepEqual(actions.map(action => action.kind === 'defer' ? action.reason : action.kind), ['evidence', 'evidence', 'evidence']);
  });

  it('summarises a batch for the owner and the flagship', () => {
    const tasks = [row({ id: 'a', seq: 1 }), row({ id: 'b', seq: 2, hold_question: 'q' })];
    assert.deepEqual(planSummary({ nodes: [{ taskId: 'a' }, { taskId: 'b' }], tasks, running: 0, limit: 6 }),
      { dispatch: 1, verify: 0, deferred: { hold: 1 } });
  });
});

describe('plan runner', () => {
  const activate = (f: ReturnType<typeof fixture>, nodes: Array<{ taskId: string; parallel?: boolean }>) =>
    new FleetPlans(f.db, f.userId).save(f.fleetId, { nodes, status: 'active' });

  it('does nothing without an active plan, or while the fleet is paused', async () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'One', acceptance: ['works'], createdBy: 'owner' });
    assert.equal((await advanceFleetPlan(f.deps, f.userId, f.fleetId)).status, 'not-active');
    new FleetPlans(f.db, f.userId).save(f.fleetId, { nodes: [{ taskId: task.id }] });
    assert.equal((await advanceFleetPlan(f.deps, f.userId, f.fleetId)).status, 'not-active', 'draft does not run');
    activate(f, [{ taskId: task.id }]);
    f.store.setStatus(f.fleetId, 'paused', 'owner');
    assert.equal((await advanceFleetPlan(f.deps, f.userId, f.fleetId)).status, 'paused');
  });

  it('lets the flagship go first while it has a run', async () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'One', acceptance: ['works'], createdBy: 'owner' });
    activate(f, [{ taskId: task.id }]);
    const fleet = f.store.getFleet(f.fleetId)!;
    f.db.prepare(`INSERT INTO copilot_runs(id,user_id,conversation_id,status,goal_id,runtime_version,input_json,created_at,updated_at)
        VALUES(?,?,?,'running',?,1,'{}',?,?)`).run(randomUUID(), f.userId, fleet.conversation_id, f.fleetId, Date.now(), Date.now());
    assert.equal((await advanceFleetPlan(f.deps, f.userId, f.fleetId)).status, 'busy');
  });

  it('dispatches open nodes in plan order, journals them and defers the rest', async () => {
    const f = fixture();
    const first = f.store.addTask(f.fleetId, { description: 'A', acceptance: ['a'], createdBy: 'owner' });
    const second = f.store.addTask(f.fleetId, { description: 'B', acceptance: ['b'], createdBy: 'owner' });
    const held = f.store.addTask(f.fleetId, { description: 'C', acceptance: ['c'], createdBy: 'owner' });
    f.store.setHold(f.fleetId, held.id, 'which API?');
    activate(f, [{ taskId: second.id }, { taskId: first.id }, { taskId: held.id }]);
    const calls: string[] = [];
    const result = await advanceFleetPlan(f.deps, f.userId, f.fleetId, {
      limit: 2,
      dispatch: async ({ node }) => { calls.push(node.taskId); }
    });
    assert.deepEqual([result.status, calls], ['dispatched', [second.id, first.id]]);
    assert.deepEqual(result.deferred, [{ taskId: held.id, seq: 3, reason: 'hold' }]);
    assert.ok(f.store.recentJournal(f.fleetId, 3).some(entry => entry.note.includes('Plan runner dispatched 2 task(s)')));
  });

  it('verifies a settled turn and closes the task when the command passes', async () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Checked', acceptance: ['a'], verifyCommand: 'pnpm test', createdBy: 'owner' });
    f.store.setTaskDispatched(f.fleetId, task.id, randomUUID(), null);
    f.store.settleDispatch(task.id, 'completed');
    activate(f, [{ taskId: task.id }]);
    const checks: string[] = [];
    const passed: string[] = [];
    const result = await advanceFleetPlan(f.deps, f.userId, f.fleetId, {
      verify: async ({ command }) => { checks.push(command); return { exitCode: 0 }; },
      pass: async ({ taskId, evidence }) => { passed.push(`${taskId}:${evidence}`); }
    });
    assert.deepEqual([result.status, result.verified], ['verified', [{ taskId: task.id, exitCode: 0, passed: true }]]);
    assert.deepEqual(checks, ['pnpm test']);
    assert.deepEqual(passed, [`${task.id}:plan: pnpm test exited 0`]);
  });

  it('leaves a failed verification to the flagship and does not run it again', async () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Checked', acceptance: ['a'], verifyCommand: 'pnpm test', createdBy: 'owner' });
    f.store.setTaskDispatched(f.fleetId, task.id, randomUUID(), null);
    f.store.settleDispatch(task.id, 'completed');
    activate(f, [{ taskId: task.id }]);
    let passes = 0;
    let runs = 0;
    const result = await advanceFleetPlan(f.deps, f.userId, f.fleetId, {
      verify: async () => { runs += 1; return { exitCode: 2 }; },
      pass: async () => { passes += 1; }
    });
    assert.deepEqual([result.verified[0]!.exitCode, result.verified[0]!.passed, passes], [2, false, 0]);
    assert.ok(f.store.recentJournal(f.fleetId, 3).some(entry => entry.note.includes('exited 2; the flagship decides')));
    // The failed run is recorded, so the next pass defers instead of re-running it.
    const after = f.store.getTask(f.fleetId, task.id)!;
    assert.deepEqual([after.verified_at, after.verify_exit_code, after.task_digest], [null, 2, null]);
    const second = await advanceFleetPlan(f.deps, f.userId, f.fleetId, {
      verify: async () => { runs += 1; return { exitCode: 2 }; },
      pass: async () => { passes += 1; }
    });
    assert.deepEqual([second.status, runs], ['idle', 1]);
    assert.deepEqual(second.deferred, [{ taskId: task.id, seq: 1, reason: 'evidence' }]);
    // A fresh dispatch clears it, so the new attempt gets its check as usual.
    f.store.setTaskDispatched(f.fleetId, task.id, randomUUID(), null);
    assert.equal(f.store.getTask(f.fleetId, task.id)!.verify_exit_code, null);
  });
});
describe('plan preview', () => {
  it('reports what a runner would do without doing it', () => {
    const f = fixture();
    const ready = f.store.addTask(f.fleetId, { description: 'Ready', createdBy: 'owner' });
    const held = f.store.addTask(f.fleetId, { description: 'Held', createdBy: 'owner' });
    f.store.setHold(f.fleetId, held.id, 'which API?');
    const plans = new FleetPlans(f.db, f.userId);
    plans.save(f.fleetId, { nodes: [{ taskId: ready.id, memberId: 'claude-a' }, { taskId: held.id }], status: 'active' });
    const preview = plans.preview(f.fleetId)!;
    assert.deepEqual(preview.actions.map(action => action.kind), ['dispatch', 'defer']);
    assert.deepEqual([preview.summary.dispatch, preview.summary.deferred.hold], [1, 1]);
    assert.equal(preview.plan.status, 'active');
    // Nothing ran: the task is still pending and undispatched.
    assert.deepEqual([f.store.getTask(f.fleetId, ready.id)!.status, f.store.getTask(f.fleetId, ready.id)!.dispatch_status], ['pending', null]);
    // Pausing is a document change, not a deletion.
    assert.equal(plans.setStatus(f.fleetId, 'paused').status, 'paused');
    assert.equal(plans.get(f.fleetId)!.nodes.length, 2);
  });
});