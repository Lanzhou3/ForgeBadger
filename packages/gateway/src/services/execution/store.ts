import type { Database } from '../../db/types.js';
import {
  type GoalDispatchStatus, type GoalJournalRow, type GoalTaskInput, type GoalTaskRow, type GoalTaskStatus,
  type GoalWorkspaceRecord
} from '../agent/goal-store.js';
import { FleetStore } from '../fleet/fleet-store.js';
import { scopeOfFleet, type Scope, type ScopeKind } from './scope.js';

/**
 * Execution scope seam (docs/2026-11-30-fleet-hardening-plan.md Phase 2).
 *
 * Member dispatch, task worktrees, verification, review and integration work
 * against this method set. It deliberately does NOT expose the scope's own
 * record: callers that need the title/spec/workspace/status ask `loadScope` and
 * get a `Scope`. That is what removed `WorkStore.getGoal` and its fake goal row —
 * a fleet never has to pretend to be a goal to be executed.
 */
export interface TaskStore {
  listTasks(scopeId: string): GoalTaskRow[];
  addTasks(scopeId: string, tasks: ReadonlyArray<string | GoalTaskInput>): GoalTaskRow[];
  updateTask(scopeId: string, taskId: string, status: GoalTaskStatus, evidence?: string): GoalTaskRow | undefined;
  markTaskVerified(scopeId: string, taskId: string, exitCode: number, evidenceSummary: string,
    binding?: { commit?: string | null | undefined } | undefined): GoalTaskRow;
  setWorkspace(scopeId: string, workspace: GoalWorkspaceRecord): Scope;
  setWorkspaceBase(scopeId: string, baseCommit: string): void;
  setTaskDispatched(scopeId: string, taskId: string, sessionId: string, memberId?: string | null): GoalTaskRow;
  settleDispatch(taskId: string, status: Exclude<GoalDispatchStatus, 'running'>): GoalTaskRow | undefined;
  runningDispatchesForSession(sessionId: string): GoalTaskRow[];
  touchTask(scopeId: string, taskId: string): void;
  appendJournal(scopeId: string, runId: string | null, note: string, taskId?: string | null): GoalJournalRow;
  recentJournal(scopeId: string, limit?: number, taskId?: string): GoalJournalRow[];
  hasActiveGoalRun(scopeId: string): boolean;
  hasActiveRun(conversationId: string): boolean;
  /** Platform-owned parking for tasks that cannot start (see fleet-dispatch reconcileBlockedTasks). */
  setBlocked(scopeId: string, taskId: string, reason: 'dependency' | 'attempts'): GoalTaskRow;
  clearBlocked(scopeId: string, taskId: string): GoalTaskRow;
  setMaxAttempts(scopeId: string, taskId: string, maxAttempts: number): GoalTaskRow;
}

/** 'fleet' when this tenant owns a fleet with the scope id, otherwise undefined. */
export function scopeKind(db: Database, userId: string, scopeId: string): ScopeKind | undefined {
  return db.prepare('SELECT 1 FROM fleets WHERE user_id=? AND id=?').get(userId, scopeId) ? 'fleet' : undefined;
}

/** The scope's task board; an unknown id reports "not found" through its reads. */
export function taskStore(db: Database, userId: string, _scopeId: string): FleetStore {
  return new FleetStore(db, userId);
}

/** The scope record the kernel reads, or undefined when this tenant has no such fleet. */
export function loadScope(db: Database, userId: string, scopeId: string): Scope | undefined {
  const fleet = new FleetStore(db, userId).getFleet(scopeId);
  return fleet ? scopeOfFleet(fleet) : undefined;
}

/**
 * Narrowing helper: is this store the fleet one (today the only implementation)?
 * Kept as a type guard for call sites that need fleet-only methods; it grants
 * nothing by itself.
 */
export function isFleetStore(store: TaskStore): store is FleetStore {
  return store instanceof FleetStore;
}

/** Historical name for `taskStore`; new code should call it `taskStore`. */
export { taskStore as workStore };
/** Historical name for `TaskStore`. */
export type { TaskStore as WorkStore };