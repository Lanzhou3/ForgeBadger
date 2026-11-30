import type { Database } from '../../db/types.js';
import type { TaskWorkspaceStatus } from './task-worktree.js';
import { FLEET_LIMITS } from '../fleet/fleet-defaults.js';

/**
 * Short-lived read-through caches for the two expensive reads of the periodic
 * pass (docs/2026-11-30-fleet-hardening-plan.md Phase 3).
 *
 * Both answers come from outside SQLite — `taskWorkspaceStatus` shells out to git
 * per task, `reviewTaskIdsOnDisk` lists a directory — and the sweep asks the same
 * questions every 5 s for every fleet. A per-database cache with a TTL equal to
 * the sweep interval bounds the staleness to "one pass"; caller-driven
 * invalidation covers the transitions this process causes itself (dispatch,
 * integration, review start/cleanup).
 *
 * The loader is passed in rather than imported: the callers already have it, and
 * the cache stays free of cycles with the modules that own the real work.
 * Keyed by `Database` so tests never share readings.
 */

interface Entry<T> {
  value: T;
  at: number;
}

interface Caches {
  worktrees: Map<string, Entry<TaskWorkspaceStatus>>;
  reviewIds: Map<string, Entry<string[]>>;
}

const stores = new WeakMap<Database, Caches>();

function cachesOf(db: Database): Caches {
  let caches = stores.get(db);
  if (!caches) { caches = { worktrees: new Map(), reviewIds: new Map() }; stores.set(db, caches); }
  return caches;
}

const worktreeKey = (goalId: string, taskId: string) => `${goalId}:${taskId}`;

/** A task worktree's state, reused for at most one sweep interval. */
export async function cachedTaskWorkspaceStatus(
  db: Database,
  goal: { id: string },
  taskId: string,
  loader: (db: Database, goal: never, taskId: string) => Promise<TaskWorkspaceStatus>,
  now = Date.now()
): Promise<TaskWorkspaceStatus> {
  const key = worktreeKey(goal.id, taskId);
  const cache = cachesOf(db).worktrees;
  const hit = cache.get(key);
  if (hit && now - hit.at < FLEET_LIMITS.sweepCacheTtlMs) return hit.value;
  const value = await loader(db, goal as never, taskId);
  cache.set(key, { value, at: now });
  return value;
}

/** Task ids that have a review file on disk for this scope, reused for at most one sweep interval. */
export function cachedReviewTaskIds(
  db: Database,
  goalId: string,
  loader: (db: Database, goalId: string) => string[],
  now = Date.now()
): string[] {
  const cache = cachesOf(db).reviewIds;
  const hit = cache.get(goalId);
  if (hit && now - hit.at < FLEET_LIMITS.sweepCacheTtlMs) return hit.value;
  const value = loader(db, goalId);
  cache.set(goalId, { value, at: now });
  return value;
}

/** Call after this process changed a task's worktree (dispatch, integration, restore). */
export function invalidateTaskWorktree(db: Database, goalId: string, taskId: string): void {
  cachesOf(db).worktrees.delete(worktreeKey(goalId, taskId));
}

/** Call after a dispatch/integration may have created or moved any worktree of the fleet. */
export function invalidateFleetWorktrees(db: Database, goalId: string): void {
  const cache = cachesOf(db).worktrees;
  const prefix = `${goalId}:`;
  for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
}

/** Call after this process changed the review directory (attempt started or cleaned up). */
export function invalidateReviewTaskIds(db: Database, goalId: string): void {
  cachesOf(db).reviewIds.delete(goalId);
}

/** Test seam: forget every reading for this database. */
export function resetFleetReadCaches(db: Database): void {
  stores.delete(db);
}