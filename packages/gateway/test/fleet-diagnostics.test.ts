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
import { FLEET_LIMITS, FLEET_LIMIT_PROVENANCE } from '../src/services/fleet/fleet-defaults.js';
import { fleetDiagnostics } from '../src/services/fleet/fleet-diagnostics.js';
import { resetSweepTimings, recordSweepPhase, sweepTimings } from '../src/services/fleet/fleet-metrics.js';
import { FleetStore } from '../src/services/fleet/fleet-store.js';

/**
 * Fleet diagnostics (docs/2026-11-30-fleet-hardening-plan.md Phase 0): the fleet's
 * state and its own cost in one bounded read, and the governance limits with their
 * provenance. Rows + in-process timings only — no git, no transcripts.
 */

const dbs: Database.Database[] = [];
const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-fleet-diag-state-'));
process.env.FORGEBADGER_STATE_DIR = stateRoot;

function fixture() {
  const db = new Database(':memory:');
  dbs.push(db);
  migrate(drizzle(db), { migrationsFolder: path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/db/migrations') });
  const user = new UserRepository(db).create(`fleet-diag-${randomUUID()}@example.com`, 'hash');
  const other = new UserRepository(db).create(`fleet-diag-other-${randomUUID()}@example.com`, 'hash');
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-fleet-diag-project-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), 'x\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir, stdio: 'ignore' });
  const projectId = randomUUID();
  db.prepare('INSERT INTO projects(id,user_id,name,path,ai_tool,status) VALUES(?,?,?,?,?,?)').run(projectId, user.id, 'p', projectDir, 'claude', 'active');
  const store = new FleetStore(db, user.id);
  const fleet = store.createFleet({ projectId });
  return { db, userId: user.id, otherId: other.id, store, fleetId: fleet.id, projectId };
}

after(() => { for (const db of dbs) if (db.open) db.close(); fs.rmSync(stateRoot, { recursive: true, force: true }); });

describe('fleet diagnostics', () => {
  it('reports board counts, evidence freshness and the limits with provenance', () => {
    const f = fixture();
    const verified = f.store.addTask(f.fleetId, { description: 'Checked', verifyCommand: 'pnpm test', createdBy: 'owner' });
    f.store.setAcceptance(f.fleetId, verified.id, ['suite green']);
    f.store.markTaskVerified(f.fleetId, verified.id, 0, 'verify: pnpm test (exit 0)');
    const bare = f.store.addTask(f.fleetId, { description: 'Bare', createdBy: 'lead' });
    f.store.setHold(f.fleetId, bare.id, 'which API?');

    const d = fleetDiagnostics(f.db, f.userId, f.fleetId)!;
    assert.equal(d.tasks.total, 2);
    assert.deepEqual(d.tasks.evidence, { fresh: 1, stale: 0, none: 1 });
    const checked = d.tasks.rows.find(row => row.id === verified.id)!;
    assert.deepEqual([checked.acceptance, checked.verifyCommand, checked.evidence, checked.hold], [1, true, 'fresh', false]);
    assert.deepEqual(d.tasks.rows.find(row => row.id === bare.id)!.hold, true);
    for (const [key, entry] of Object.entries(d.limits)) {
      assert.equal(typeof entry.value, 'number', key);
      assert.ok(FLEET_LIMIT_PROVENANCE[key as keyof typeof FLEET_LIMITS] === entry.provenance, key);
    }
    assert.equal(d.limits.leadRunsPerHour.value, FLEET_LIMITS.leadRunsPerHour);
    assert.equal(d.status.status, 'active');
    assert.equal(d.runtime.pendingApproval, null);
  });

  it('flags a receipt recorded against another contract as stale', () => {
    const f = fixture();
    const task = f.store.addTask(f.fleetId, { description: 'Checked', verifyCommand: 'pnpm test', createdBy: 'owner' });
    f.store.markTaskVerified(f.fleetId, task.id, 0, 'verify: pnpm test (exit 0)');
    // A contract change that bypassed setAcceptance leaves the receipt in place.
    f.db.prepare('UPDATE fleet_tasks SET acceptance_json=? WHERE user_id=? AND id=?').run('["changed"]', f.userId, task.id);
    assert.equal(fleetDiagnostics(f.db, f.userId, f.fleetId)!.tasks.rows[0]!.evidence, 'stale');
  });

  it('lists recent fleet runs with their duration', () => {
    const f = fixture();
    const created = Date.now() - 5_000;
    f.db.prepare(`INSERT INTO copilot_runs(id,user_id,conversation_id,status,goal_id,steps,created_at,updated_at,completed_at)
        VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(randomUUID(), f.userId, f.store.getFleet(f.fleetId)!.conversation_id, 'completed', f.fleetId, 4, created, created, Date.now());
    const run = fleetDiagnostics(f.db, f.userId, f.fleetId)!.runs[0]!;
    assert.deepEqual([run.status, run.steps, run.stopReason], ['completed', 4, null]);
    assert.ok((run.durationMs ?? 0) > 0);
  });

  it('keeps a fleet inside its tenant', () => {
    const f = fixture();
    assert.equal(fleetDiagnostics(f.db, f.otherId, f.fleetId), undefined);
  });
});

describe('sweep timings', () => {
  it('summarises p50/p95/max per phase and resets', () => {
    const f = fixture();
    assert.deepEqual(sweepTimings(f.db).phases, {});
    for (let ms = 1; ms <= 10; ms += 1) recordSweepPhase(f.db, 'total', ms, 1_000);
    const total = sweepTimings(f.db).phases.total!;
    assert.deepEqual([total.count, total.p50, total.p95, total.max], [10, 5, 10, 10]);
    assert.equal(sweepTimings(f.db).lastSweepAt, 1_000);
    resetSweepTimings(f.db);
    assert.deepEqual(sweepTimings(f.db).phases, {});
    // Negative and non-finite readings are ignored instead of poisoning the percentile.
    recordSweepPhase(f.db, 'pump', -3);
    recordSweepPhase(f.db, 'pump', Number.NaN);
    assert.deepEqual(sweepTimings(f.db).phases, {});
  });
});