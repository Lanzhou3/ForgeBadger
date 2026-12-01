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
import { assertDependenciesSatisfied, assertFleetTaskDispatchable, reconcileBlockedTasks } from '../src/services/fleet/fleet-dispatch.js';
import { FleetStore, parseDependencies, parseTaskReport } from '../src/services/fleet/fleet-store.js';

/**
 * Task contract: DAG, attempt budget and the platform-owned `blocked` status
 * (0168, docs/2026-11-30-fleet-hardening-plan.md Phase 4).
 *
 * A task that cannot start must say so instead of being retried forever, and it
 * must come back by itself once the reason is gone. These tests pin the gates and
 * the reconcile pass — the negative paths first.
 */

const dbs: Database.Database[] = [];
const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-fleet-contract-state-'));
process.env.FORGEBADGER_STATE_DIR = stateRoot;

function fixture() {
  const db = new Database(':memory:');
  dbs.push(db);
  migrate(drizzle(db), { migrationsFolder: path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/db/migrations') });
  const user = new UserRepository(db).create(`fleet-contract-${randomUUID()}@example.com`, 'hash');
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-fleet-contract-project-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), 'x\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir, stdio: 'ignore' });
  const projectId = randomUUID();
  db.prepare('INSERT INTO projects(id,user_id,name,path,ai_tool,status) VALUES(?,?,?,?,?,?)').run(projectId, user.id, 'p', projectDir, 'claude', 'active');
  const store = new FleetStore(db, user.id);
  const fleet = store.createFleet({ projectId });
  return { db, userId: user.id, store, fleetId: fleet.id };
}

const rejectsWith = (code: string) => (error: unknown) => error instanceof Error && (error as { code?: string }).code === code;

after(() => { for (const db of dbs) if (db.open) db.close(); fs.rmSync(stateRoot, { recursive: true, force: true }); });

describe('task contract', () => {
  it('stores dependencies and the attempt budget, and validates them', () => {
    const f = fixture();
    const base = f.store.addTask(f.fleetId, { description: 'Base', createdBy: 'owner' });
    const task = f.store.addTask(f.fleetId, {
      description: 'Follow-up', createdBy: 'owner', dependsOn: [base.id, base.id], maxAttempts: 5
    });
    assert.deepEqual(parseDependencies(task), [base.id], 'duplicates collapse');
    assert.equal(task.max_attempts, 5);
    assert.equal(task.attempts, 0);

    assert.throws(() => f.store.addTask(f.fleetId, { description: 'Ghost', createdBy: 'owner', dependsOn: [randomUUID()] }),
      rejectsWith('FLEET_INPUT_INVALID'));
    assert.throws(() => f.store.addTask(f.fleetId, { description: 'Budget', createdBy: 'owner', maxAttempts: 99 }),
      rejectsWith('FLEET_INPUT_INVALID'));
    assert.equal(f.store.addTask(f.fleetId, { description: 'Default', createdBy: 'owner' }).max_attempts, 3);
  });

  it('counts a dispatch against the budget and refuses when it is spent', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Budget', createdBy: 'owner', maxAttempts: 2 });
    f.store.setTaskDispatched(f.fleetId, task.id, randomUUID(), 'claude-a');
    assert.equal(f.store.getTask(f.fleetId, task.id)!.attempts, 1);
    f.store.setTaskDispatched(f.fleetId, task.id, randomUUID(), 'claude-a');
    assert.throws(() => assertFleetTaskDispatchable(f.store.getTask(f.fleetId, task.id)!),
      rejectsWith('FLEET_TASK_ATTEMPTS_EXHAUSTED'));
    // Raising the budget is the only way back in without cancelling the task.
    f.store.setMaxAttempts(f.fleetId, task.id, 3);
    assert.doesNotThrow(() => assertFleetTaskDispatchable(f.store.getTask(f.fleetId, task.id)!));
  });

  it('refuses a dispatch whose dependency has not finished', () => {
    const f = fixture();
    const base = f.store.addTask(f.fleetId, { description: 'Base', createdBy: 'owner' });
    const dependent = f.store.addTask(f.fleetId, { description: 'After', createdBy: 'owner', dependsOn: [base.id] });
    assert.throws(() => assertDependenciesSatisfied(f.store, f.fleetId, dependent),
      rejectsWith('FLEET_TASK_DEPENDENCY_OPEN'));
    // Cancelling the dependency also satisfies it: the work is never coming.
    f.store.cancelTask(f.fleetId, base.id);
    assert.doesNotThrow(() => assertDependenciesSatisfied(f.store, f.fleetId, dependent));
  });
});

describe('blocked status', () => {
  it('parks a task on an open dependency and releases it when the dependency passes', () => {
    const f = fixture();
    const base = f.store.addTask(f.fleetId, { description: 'Base', createdBy: 'owner', verifyCommand: 'true' });
    const dependent = f.store.addTask(f.fleetId, { description: 'After', createdBy: 'owner', dependsOn: [base.id] });

    assert.equal(reconcileBlockedTasks(f.store, f.fleetId), 1);
    const parked = f.store.getTask(f.fleetId, dependent.id)!;
    assert.deepEqual([parked.status, parked.blocked_reason], ['blocked', 'dependency']);
    assert.throws(() => assertFleetTaskDispatchable(parked), rejectsWith('FLEET_TASK_BLOCKED'));

    // A blocked task is not a decision the lead can make or undo.
    assert.throws(() => f.store.updateTask(f.fleetId, dependent.id, 'blocked' as never), rejectsWith('FLEET_INPUT_INVALID'));

    f.store.markTaskVerified(f.fleetId, base.id, 0, 'verify: true (exit 0)');
    f.store.updateTask(f.fleetId, base.id, 'passes', 'done');
    assert.equal(reconcileBlockedTasks(f.store, f.fleetId), 1);
    const released = f.store.getTask(f.fleetId, dependent.id)!;
    assert.deepEqual([released.status, released.blocked_reason], ['pending', null]);
  });

  it('parks a task whose attempts are spent, and releases it when the budget grows', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Spent', createdBy: 'owner', maxAttempts: 1 });
    f.store.setTaskDispatched(f.fleetId, task.id, randomUUID(), null);
    assert.equal(reconcileBlockedTasks(f.store, f.fleetId), 1);
    assert.deepEqual(
      [f.store.getTask(f.fleetId, task.id)!.status, f.store.getTask(f.fleetId, task.id)!.blocked_reason],
      ['blocked', 'attempts']);
    // Nothing changes while the reason stands.
    assert.equal(reconcileBlockedTasks(f.store, f.fleetId), 0);
    f.store.setMaxAttempts(f.fleetId, task.id, 2);
    assert.equal(reconcileBlockedTasks(f.store, f.fleetId), 1);
    assert.equal(f.store.getTask(f.fleetId, task.id)!.status, 'pending');
  });

  it('leaves held, finished and cancelled tasks alone', () => {
    const f = fixture();
    const held = f.store.addTask(f.fleetId, { description: 'Held', createdBy: 'owner', maxAttempts: 1 });
    f.store.setTaskDispatched(f.fleetId, held.id, randomUUID(), null);
    f.store.setHold(f.fleetId, held.id, 'which API?');
    const done = f.store.addTask(f.fleetId, { description: 'Done', createdBy: 'owner' });
    f.store.updateTask(f.fleetId, done.id, 'passes', 'reviewed');
    assert.equal(reconcileBlockedTasks(f.store, f.fleetId), 0);
    assert.equal(f.store.getTask(f.fleetId, held.id)!.status, 'pending', 'a hold is the owner’s decision, not a mechanical block');
    assert.equal(f.store.getTask(f.fleetId, done.id)!.status, 'passes');
  });

  it('keeps a member report on the task, and null when there was none', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Reported', createdBy: 'owner' });
    assert.equal(parseTaskReport(f.store.getTask(f.fleetId, task.id)!), null);
    const report = { acceptance: [{ index: 1, met: true, note: null }], checks: [{ command: 'pnpm test', exitCode: 0 }], open: null };
    f.store.setTaskReport(f.fleetId, task.id, report);
    assert.deepEqual(parseTaskReport(f.store.getTask(f.fleetId, task.id)!), report);
    // A report is evidence for the lead, never a pass signal: the receipt gate is untouched.
    assert.throws(() => f.store.updateTask(f.fleetId, task.id, 'passes'), rejectsWith('COPILOT_GOAL_EVIDENCE_REQUIRED'));
    f.store.setTaskReport(f.fleetId, task.id, null);
    assert.equal(parseTaskReport(f.store.getTask(f.fleetId, task.id)!), null);
  });

  it('accepts the blocked status in the schema and keeps the indexes', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Check', createdBy: 'owner' });
    f.store.setBlocked(f.fleetId, task.id, 'dependency');
    assert.equal((f.db.prepare('SELECT status FROM fleet_tasks WHERE id=?').get(task.id) as { status: string }).status, 'blocked');
    assert.throws(() => f.db.prepare("UPDATE fleet_tasks SET blocked_reason='nonsense' WHERE id=?").run(task.id), /CHECK/i);
    const indexes = f.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='fleet_tasks' ORDER BY name")
      .all() as Array<{ name: string }>;
    const names = indexes.map(row => row.name);
    for (const expected of ['idx_fleet_tasks_seq', 'idx_fleet_tasks_work_item', 'idx_fleet_tasks_session', 'idx_fleet_tasks_blocked'])
      assert.ok(names.includes(expected), `${expected} survived the rebuild`);
    // Rows created before the rebuild keep working: defaults are filled in.
    assert.deepEqual(
      f.db.prepare('SELECT attempts,max_attempts,depends_on_json,report_json,blocked_reason FROM fleet_tasks WHERE id=?').get(task.id),
      { attempts: 0, max_attempts: 3, depends_on_json: '[]', report_json: null, blocked_reason: 'dependency' });
  });
});