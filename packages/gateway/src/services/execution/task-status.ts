import type { Database } from '../../db/types.js';
import { AgentError } from '../agent/types.js';
import type { GoalTaskRow, GoalTaskStatus } from '../agent/goal-store.js';
import { mirrorGoalTaskToBoard } from './board.js';
import { parseAcceptance, type FleetTaskRow } from '../fleet/fleet-store.js';
import { taskWorkspaceStatus } from './task-worktree.js';
import { loadScope, taskStore } from './store.js';

/**
 * Task status as an operation (docs/2026-11-30-fleet-hardening-plan.md Phase 5b).
 *
 * The body used to live inside the `fleet_update_task` tool, so the plan runner
 * could not mark anything passed without a model turn. Moved here unchanged: the
 * three gates (the task must be integrated when it has its own worktree, a real
 * acceptance edit is journaled, every change is mirrored onto the board) plus the
 * attempt budget and the pass checks the store already enforces.
 *
 * The tool keeps what is model-facing: the delegate-scope refusal and the
 * "acceptance is a fleet field" check.
 */

/** A task with its own worktree may only pass once that work is in the fleet branch. */
async function assertIntegrated(db: Database, userId: string, scopeId: string, taskId: string): Promise<void> {
  const goal = loadScope(db, userId, scopeId);
  if (!goal) return;
  const state = await taskWorkspaceStatus(db, goal, taskId);
  if (!state.exists && !state.lost) return;
  if (state.integrated) return;
  throw new AgentError('COPILOT_GOAL_TASK_NOT_INTEGRATED', state.lost
    ? 'The worktree directory of this task is missing and its branch holds work that is not in the goal branch; run fleet_integrate_task (it restores the worktree) or re-dispatch the task, then mark it passes'
    : `This task works in its own worktree and its changes are ${state.dirty ? 'not committed and ' : ''}not in the goal branch yet; run fleet_integrate_task first, then mark it passes`);
}

export interface UpdateTaskStatusInput {
  db: Database; userId: string; scopeId: string; taskId: string;
  status?: GoalTaskStatus | undefined;
  evidence?: string | undefined;
  /** Replaces the acceptance criteria; a real change invalidates the receipt (fleet-store). */
  acceptance?: readonly string[] | undefined;
  maxAttempts?: number | undefined;
  /** For the journal line on a real acceptance change. */
  runId?: string | null | undefined;
}

/** Apply a status/acceptance/budget change with the scope's gates, then mirror it onto the board. */
export async function updateTaskStatus(input: UpdateTaskStatusInput): Promise<GoalTaskRow | undefined> {
  const { db, userId, scopeId, taskId, status } = input;
  const store = taskStore(db, userId, scopeId);
  if (status === 'passes') await assertIntegrated(db, userId, scopeId, taskId);
  const changed = db.transaction((): GoalTaskRow | undefined => {
    if (input.maxAttempts !== undefined) store.setMaxAttempts(scopeId, taskId, input.maxAttempts);
    let updated: GoalTaskRow | undefined;
    if (input.acceptance !== undefined) {
      // Acceptance is a fleet-only field: the store rows are FleetTaskRow even though
      // the seam types them as the shared GoalTaskRow.
      const current = store.listTasks(scopeId).find(entry => entry.id === taskId) as FleetTaskRow | undefined;
      if (!current) throw new AgentError('COPILOT_NOT_FOUND', 'Task not found');
      const accepted = store.setAcceptance(scopeId, taskId, input.acceptance) as FleetTaskRow;
      updated = accepted;
      if (accepted.acceptance_json !== current.acceptance_json) {
        const criteria = parseAcceptance(accepted.acceptance_json).map((entry, index) => `${index + 1}. ${entry}`).join(' ');
        store.appendJournal(scopeId, typeof input.runId === 'string' ? input.runId : null,
          `Lead set the acceptance criteria of task #${accepted.seq}: ${criteria}`, taskId);
      }
    }
    if (status !== undefined) {
      updated = store.updateTask(scopeId, taskId, status, input.evidence);
      const goal = loadScope(db, userId, scopeId);
      if (updated && goal) mirrorGoalTaskToBoard(db, userId, goal, updated);
    }
    return updated;
  }).immediate();
  return changed;
}