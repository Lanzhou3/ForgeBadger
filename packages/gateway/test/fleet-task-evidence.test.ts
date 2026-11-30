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
import { fleetTaskDigest, receiptCoversContract } from '../src/services/fleet/fleet-evidence.js';
import { FleetStore, type FleetTaskRow } from '../src/services/fleet/fleet-store.js';

/**
 * Verification receipts bound to the task contract (0167,
 * docs/2026-11-30-fleet-hardening-plan.md Phase 1).
 *
 * The digest names the contract a green check was produced for; `passes` must
 * refuse a receipt whose contract no longer matches. These are the negative
 * paths — the ones that keep an old green from surviving a redefinition of
 * "done" — plus the positive path that must keep working.
 */

const dbs: Database.Database[] = [];
const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-fleet-evidence-state-'));
process.env.FORGEBADGER_STATE_DIR = stateRoot;

function fixture() {
  const db = new Database(':memory:');
  dbs.push(db);
  migrate(drizzle(db), { migrationsFolder: path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/db/migrations') });
  const user = new UserRepository(db).create(`fleet-evidence-${randomUUID()}@example.com`, 'hash');
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-fleet-evidence-project-'));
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

describe('task digest', () => {
  it('covers the semantic contract and ignores presentation fields', () => {
    const base = { description: 'd', details: null, verify_command: 'pnpm test', file_scope_json: null, acceptance_json: null };
    const digest = fleetTaskDigest(base);
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(fleetTaskDigest({ ...base }), digest, 'same contract, same digest');
    for (const change of [{ description: 'other' }, { details: 'note' }, { verify_command: 'pnpm build' },
      { file_scope_json: '["src"]' }, { acceptance_json: '["a"]' }]) {
      assert.notEqual(fleetTaskDigest({ ...base, ...change }), digest, `changing ${Object.keys(change)[0]} changes the digest`);
    }
    // Status, evidence and dispatch state are not part of the contract.
    const row = { ...base, verified_at: 1, task_digest: digest } as FleetTaskRow;
    assert.equal(receiptCoversContract(row), true);
    assert.equal(receiptCoversContract({ ...row, task_digest: null }), false, 'a receipt without a digest never covers');
  });
});

describe('passes requires a receipt for the current contract', () => {
  it('records the digest and the tree commit, and lets the task pass', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Verify', verifyCommand: 'pnpm test', createdBy: 'owner' });
    const verified = f.store.markTaskVerified(f.fleetId, task.id, 0, 'verify: pnpm test (exit 0)', { commit: 'a'.repeat(40) });
    assert.equal(verified.verified_commit, 'a'.repeat(40));
    assert.equal(verified.task_digest, fleetTaskDigest(verified));
    assert.equal(f.store.updateTask(f.fleetId, task.id, 'passes', 'done')!.status, 'passes');
  });

  it('refuses passes after the acceptance criteria changed, and clears the receipt', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Verify', verifyCommand: 'pnpm test', createdBy: 'owner' });
    f.store.setAcceptance(f.fleetId, task.id, ['the suite is green']);
    f.store.markTaskVerified(f.fleetId, task.id, 0, 'verify: pnpm test (exit 0)');
    assert.equal(f.store.updateTask(f.fleetId, task.id, 'passes', 'done')!.status, 'passes');

    // A second task, verified and then redefined before passing.
    const second = f.store.addTask(f.fleetId, { description: 'Redefined', verifyCommand: 'pnpm test', createdBy: 'owner' });
    f.store.setAcceptance(f.fleetId, second.id, ['first wording']);
    f.store.markTaskVerified(f.fleetId, second.id, 0, 'verify: pnpm test (exit 0)');
    const redefined = f.store.setAcceptance(f.fleetId, second.id, ['a stricter wording']);
    assert.deepEqual([redefined.verified_at, redefined.verify_exit_code, redefined.task_digest, redefined.verified_commit], [null, null, null, null],
      'the receipt is cleared with the old contract');
    assert.throws(() => f.store.updateTask(f.fleetId, second.id, 'passes', 'done'), rejectsWith('COPILOT_GOAL_VERIFY_REQUIRED'));
    assert.ok(f.store.recentJournal(f.fleetId, 5, second.id).some(entry => entry.note.includes('no longer covers the task')));
  });

  it('refuses passes when the recorded digest belongs to another contract', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Verify', verifyCommand: 'pnpm test', createdBy: 'owner' });
    f.store.markTaskVerified(f.fleetId, task.id, 0, 'verify: pnpm test (exit 0)');
    // Simulates a contract edit that bypassed setAcceptance (e.g. a future edit path).
    f.db.prepare('UPDATE fleet_tasks SET acceptance_json=? WHERE user_id=? AND id=?').run('["silently loosened"]', f.userId, task.id);
    assert.throws(() => f.store.updateTask(f.fleetId, task.id, 'passes', 'done'), rejectsWith('FLEET_TASK_EVIDENCE_STALE'));
  });

  it('refuses passes for a task verified before 0167 (no digest)', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Legacy', verifyCommand: 'pnpm test', createdBy: 'owner' });
    f.db.prepare('UPDATE fleet_tasks SET verified_at=?, verify_exit_code=0 WHERE user_id=? AND id=?').run(Date.now(), f.userId, task.id);
    assert.throws(() => f.store.updateTask(f.fleetId, task.id, 'passes', 'done'), rejectsWith('FLEET_TASK_EVIDENCE_STALE'));
  });

  it('keeps the non-verify path unchanged: evidence alone still lets a task pass', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'No check', createdBy: 'owner' });
    assert.equal(f.store.updateTask(f.fleetId, task.id, 'passes', 'reviewed by hand')!.status, 'passes');
    assert.throws(() => f.store.updateTask(f.fleetId, f.store.addTask(f.fleetId, { description: 'Bare', createdBy: 'owner' }).id, 'passes'),
      rejectsWith('COPILOT_GOAL_EVIDENCE_REQUIRED'));
  });
});
