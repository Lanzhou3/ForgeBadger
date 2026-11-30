import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import Database from 'better-sqlite3';

import {
  cachedReviewTaskIds, cachedTaskWorkspaceStatus, invalidateFleetWorktrees, invalidateReviewTaskIds,
  invalidateTaskWorktree, resetFleetReadCaches
} from '../src/services/execution/read-cache.js';
import type { TaskWorkspaceStatus } from '../src/services/execution/task-worktree.js';

/**
 * Read-through caches for the periodic pass (docs/2026-11-30-fleet-hardening-plan.md Phase 3).
 *
 * The sweep asks the same expensive questions every 5 s (a git call per
 * unintegrated task, a directory listing per fleet). These tests pin the two
 * properties that make caching safe here: the real work happens at most once per
 * TTL window, and every transition this process causes drops the reading.
 */

const dbs: Database.Database[] = [];
function db(): Database.Database {
  const database = new Database(':memory:');
  dbs.push(database);
  return database;
}
after(() => { for (const database of dbs) if (database.open) database.close(); });

const status = (dirty: boolean): TaskWorkspaceStatus => ({ exists: true, dirty, integrated: false });

describe('task worktree reads', () => {
  it('serves one reading for the TTL window, then asks again', async () => {
    const database = db();
    let calls = 0;
    const loader = async () => { calls += 1; return status(calls > 1); };

    const first = await cachedTaskWorkspaceStatus(database, { id: 'f' }, 't', loader, 1_000);
    const second = await cachedTaskWorkspaceStatus(database, { id: 'f' }, 't', loader, 4_000);
    assert.deepEqual([calls, first.dirty, second.dirty], [1, false, false], 'reused inside the window');

    const third = await cachedTaskWorkspaceStatus(database, { id: 'f' }, 't', loader, 6_100);
    assert.deepEqual([calls, third.dirty], [2, true], 're-read after the TTL');
  });

  it('drops a task reading on demand and a whole fleet at once', async () => {
    const database = db();
    let calls = 0;
    const loader = async () => { calls += 1; return status(false); };
    await cachedTaskWorkspaceStatus(database, { id: 'f' }, 'a', loader, 1_000);
    await cachedTaskWorkspaceStatus(database, { id: 'f' }, 'b', loader, 1_000);
    assert.equal(calls, 2);

    invalidateTaskWorktree(database, 'f', 'a');
    await cachedTaskWorkspaceStatus(database, { id: 'f' }, 'a', loader, 1_100);
    await cachedTaskWorkspaceStatus(database, { id: 'f' }, 'b', loader, 1_100);
    assert.equal(calls, 3, 'only the invalidated task was re-read');

    invalidateFleetWorktrees(database, 'f');
    await cachedTaskWorkspaceStatus(database, { id: 'f' }, 'a', loader, 1_200);
    await cachedTaskWorkspaceStatus(database, { id: 'f' }, 'b', loader, 1_200);
    assert.equal(calls, 5, 'both tasks re-read after the fleet-wide invalidation');

    // Another fleet keeps its own entries.
    await cachedTaskWorkspaceStatus(database, { id: 'other' }, 'a', loader, 1_300);
    invalidateFleetWorktrees(database, 'f');
    await cachedTaskWorkspaceStatus(database, { id: 'other' }, 'a', loader, 1_400);
    assert.equal(calls, 6);
  });

  it('keeps databases apart and can be reset', async () => {
    const first = db();
    const second = db();
    let calls = 0;
    const loader = async () => { calls += 1; return status(false); };
    await cachedTaskWorkspaceStatus(first, { id: 'f' }, 't', loader, 1_000);
    await cachedTaskWorkspaceStatus(second, { id: 'f' }, 't', loader, 1_000);
    assert.equal(calls, 2, 'a second database never sees the first one’s reading');
    resetFleetReadCaches(first);
    await cachedTaskWorkspaceStatus(first, { id: 'f' }, 't', loader, 1_100);
    assert.equal(calls, 3);
  });
});

describe('review directory reads', () => {
  it('caches per fleet and invalidates on a started or cleaned-up attempt', () => {
    const database = db();
    let calls = 0;
    const loader = () => { calls += 1; return ['t1']; };
    assert.deepEqual(cachedReviewTaskIds(database, 'f', loader, 1_000), ['t1']);
    cachedReviewTaskIds(database, 'f', loader, 3_000);
    assert.equal(calls, 1, 'reused inside the window');
    cachedReviewTaskIds(database, 'g', loader, 3_000);
    assert.equal(calls, 2, 'another fleet is another answer');
    invalidateReviewTaskIds(database, 'f');
    cachedReviewTaskIds(database, 'f', loader, 1_100);
    assert.equal(calls, 3);
    cachedReviewTaskIds(database, 'f', loader, 20_000);
    assert.equal(calls, 4, 'expired after the TTL');
  });
});