import type { Database } from '../../db/types.js';
import {
  type GoalDispatchStatus, type GoalJournalRow, type GoalRow, type GoalTaskInput, type GoalTaskRow, type GoalTaskStatus,
  type GoalWorkspaceRecord
} from './goal-store.js';
import { FleetStore } from '../fleet/fleet-store.js';

/**
 * Execution scope seam. A run's `copilot_runs.goal_id` / `TurnInput.goalId`
 * holds a fleet id (the goal_* names predate the merge of goals into fleets).
 * Member dispatch, task worktrees, verification, review and integration work
 * against this method set; FleetStore is the only implementation.
 */
export interface WorkStore {
  getGoal(id: string): GoalRow | undefined;
  listTasks(scopeId: string): GoalTaskRow[];
  addTasks(scopeId: string, tasks: ReadonlyArray<string | GoalTaskInput>): GoalTaskRow[];
  updateTask(scopeId: string, taskId: string, status: GoalTaskStatus, evidence?: string): GoalTaskRow | undefined;
  markTaskVerified(scopeId: string, taskId: string, exitCode: number, evidenceSummary: string): GoalTaskRow;
  setWorkspace(scopeId: string, workspace: GoalWorkspaceRecord): GoalRow;
  setWorkspaceBase(scopeId: string, baseCommit: string): void;
  /** `memberId` is recorded by fleets; goals ignore it. */
  setTaskDispatched(scopeId: string, taskId: string, sessionId: string, memberId?: string | null): GoalTaskRow;
  settleDispatch(taskId: string, status: Exclude<GoalDispatchStatus, 'running'>): GoalTaskRow | undefined;
  runningDispatchesForSession(sessionId: string): GoalTaskRow[];
  touchTask(scopeId: string, taskId: string): void;
  appendJournal(scopeId: string, runId: string | null, note: string): GoalJournalRow;
  recentJournal(scopeId: string, limit?: number): GoalJournalRow[];
  hasActiveGoalRun(scopeId: string): boolean;
  hasActiveRun(conversationId: string): boolean;
}

export type ScopeKind = 'fleet';

/** 'fleet' when this tenant owns a fleet with the scope id, otherwise undefined. */
export function scopeKind(db: Database, userId: string, scopeId: string): ScopeKind | undefined {
  return db.prepare('SELECT 1 FROM fleets WHERE user_id=? AND id=?').get(userId, scopeId) ? 'fleet' : undefined;
}

/** The scope's store; an unknown id reports "not found" through its reads. */
export function workStore(db: Database, userId: string, _scopeId: string): WorkStore {
  return new FleetStore(db, userId);
}

export function isFleetStore(store: WorkStore): store is FleetStore {
  return store instanceof FleetStore;
}
