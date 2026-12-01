import { z } from 'zod';
import type { Database } from '../../../db/types.js';
import { ProjectRepository } from '../../../db/repositories/project-repository.js';
import { AgentError } from '../types.js';
import type { GoalRow, GoalTaskRow } from '../goal-store.js';
import { taskStore, loadScope } from '../../execution/store.js';
import { FleetStore } from '../../fleet/fleet-store.js';
import type { Scope } from '../../execution/scope.js';
import { assertFleetChangesInScope, assertScopeTaskOpen, findModifiedVerifySurfacePaths } from '../../fleet/fleet-dispatch.js';
import { ensureGoalWorkspace } from '../../execution/workspace.js';
import { hasAvailableCrossCliReviewer, readReviewState, writerAdapterOf } from '../../execution/review.js';
import { ensureTaskWorkspace, integrateTaskWorkspace, listTaskWorkspaceChanges, sharedTreeWriters, taskWorkspaceIdentity, taskWorkspaceState, taskWorktreeExists } from '../../execution/task-worktree.js';
import { goalIdForRun } from './fleet-task-tool.js';
import type { AgentTool } from '../tool-registry.js';

/**
 * `fleet_integrate_task`: merge one task's worktree branch into the goal
 * branch. It mutates only the Copilot-owned goal branch (never the project
 * branch or working tree, which stay behind the owner's HTTP merge), so like
 * fleet_file_write it runs without per-call approval and needs no grant.
 * Goal runs only: it is not on the coding sub-run surface.
 */

const MAX_REPORTED_FILES = 50;

const integrateInput = z.object({ taskId: z.string().trim().min(1).max(128) }).strict();

export function createFleetIntegrateTools(): AgentTool[] {
  return [{
    name: 'fleet_integrate_task',
    stateMoving: true,
    description: 'Merge a parallel task\'s worktree into the fleet branch after its verifyCommand passed there (fleet_run_checks with taskId). Serialized and never overwrites: on a conflict nothing changes and the error lists the files; re-dispatch the member to merge the fleet branch into its task branch and re-verify, or integrate in another order. Such a task cannot pass before it is integrated; the project is untouched until the owner merges. 把任务 worktree 并入舰队分支。',
    risk: 'read',
    requiresApproval: false,
    inputSchema: integrateInput,
    async execute(input, context) {
      const db = context.db as Database;
      const goalId = goalIdForRun(context);
      const { taskId } = integrateInput.parse(input);
      const store = taskStore(db, context.userId, goalId);
      const goal = loadScope(db, context.userId, goalId);
      if (!goal?.project_id) throw new AgentError('COPILOT_GOAL_PROJECT_REQUIRED', 'This goal has no project; task integration is unavailable');
      const task = store.listTasks(goalId).find(entry => entry.id === taskId);
      if (!task) throw new AgentError('COPILOT_NOT_FOUND', 'Task not found');
      assertScopeTaskOpen(store, goalId, taskId);
      const project = new ProjectRepository(db, context.userId).getById(goal.project_id);
      if (!project) throw new AgentError('COPILOT_PROJECT_NOT_FOUND', 'Goal project no longer exists');
      await ensureGoalWorkspace(db, context.userId, goal, project);
      const fresh = loadScope(db, context.userId, goalId)!;
      await assertReady(db, context.userId, fresh, task);
      let modifiedVerifyFiles: string[] = [];
      let verifySurfaceWarning: string | undefined;
      const fleetMode = store instanceof FleetStore;
      if (fleetMode) {
        const pendingChanges = await listTaskWorkspaceChanges(db, fresh, taskId);
        const fleetTask = store.getTask(goalId, taskId)!;
        assertFleetChangesInScope(fleetTask, pendingChanges.map(change => change.path));
        modifiedVerifyFiles = findModifiedVerifySurfacePaths(pendingChanges);
        if (modifiedVerifyFiles.length) {
          const verified = verifiedTree(task.evidence);
          const state = readReviewState(db, goalId, taskId);
          const approved = !!verified && state.attempts.some(attempt => attempt.status === 'reported' && attempt.tree === verified && attempt.report?.verdict === 'approve');
          if (!approved) {
            if (hasAvailableCrossCliReviewer(writerAdapterOf(db, context.userId, task))) {
              throw new AgentError('COPILOT_GOAL_REVIEW_REQUIRED',
                `Task #${fleetTask.seq} modified or deleted existing test/verify files (${modifiedVerifyFiles.slice(0, 10).join(', ')}). `
                + 'Run a cross-CLI review (fleet_review_task) and get an \'approve\' verdict on the current verified tree before integrating, or hold the task (fleet_hold_task) for the owner.');
            }
            verifySurfaceWarning = `Task #${fleetTask.seq} modified or deleted existing test/verify files (${modifiedVerifyFiles.slice(0, 10).join(', ')}); no cross-CLI reviewer is configured, so verify carefully before passing.`;
          }
        }
      }
      const { commit, changes } = await integrateTaskWorkspace(db, context.userId, fresh, taskId);
      const changedFiles = changes.map(change => `${change.status}: ${change.path}`);
      const runId = typeof context.runId === 'string' ? context.runId : null;
      store.appendJournal(goalId, runId,
        `Integrated task '${taskId}' into the goal branch at ${commit.slice(0, 12)} (${changes.length ? `${changes.length} files` : 'nothing new'}).`);
      if (verifySurfaceWarning) store.appendJournal(goalId, runId, verifySurfaceWarning);
      let concurrentTasks: Array<{ id: string; seq: number; description: string; status: string }> | undefined;
      let recommendedFleetChecks: string[] | undefined;
      if (fleetMode) {
        const tasksAfter = store.listTasks(goalId);
        concurrentTasks = tasksAfter
          .filter(other => other.id !== taskId && other.status !== 'passes' && other.status !== 'cancelled'
            && (other.dispatch_status === 'running' || taskWorktreeExists(db, fresh, other.id)))
          .map(other => ({ id: other.id, seq: other.seq, description: other.description, status: other.status }));
        recommendedFleetChecks = [...new Set(tasksAfter.map(entry => entry.verify_command?.trim()).filter((cmd): cmd is string => Boolean(cmd)))].slice(0, 10);
      }
      return {
        integrated: true, commit, changedFiles: changedFiles.slice(0, MAX_REPORTED_FILES),
        changedFileCount: changedFiles.length, conflicts: [],
        ...(modifiedVerifyFiles.length ? { modifiedVerifyFiles: modifiedVerifyFiles.slice(0, 20) } : {}),
        ...(verifySurfaceWarning ? { verifySurfaceWarning } : {}),
        ...(concurrentTasks ? { concurrentTasks } : {}),
        ...(recommendedFleetChecks ? { recommendedFleetChecks } : {}),
        note: 'Tasks were verified separately: re-run the relevant checks on the goal tree (fleet_run_checks without taskId) before relying on the combined result.'
      };
    }
  }];
}

/** The last `verified-tree:` fingerprint recorded in the task evidence by a fleet_run_checks run in the task worktree. */
function verifiedTree(evidence: string | null): string | undefined {
  const matches = [...(evidence ?? '').matchAll(/verified-tree: ([a-f0-9]{40,64})/g)];
  return matches.at(-1)?.[1];
}

async function assertReady(db: Database, userId: string, goal: Scope, task: GoalTaskRow): Promise<void> {
  const notReady = (message: string) => new AgentError('COPILOT_GOAL_TASK_NOT_READY', message);
  if (task.status === 'cancelled') throw new AgentError('COPILOT_GOAL_TASK_CANCELLED', `Task '${task.description}' was cancelled; it cannot be integrated`);
  if (await taskWorkspaceState(db, goal, task.id) === 'none')
    throw new AgentError('COPILOT_GOAL_TASK_WORKSPACE_UNAVAILABLE', 'This task has no worktree (it was not dispatched with parallel: true); nothing to integrate');
  if (task.dispatch_status === 'running') throw notReady('The task\'s CLI turn is still running; wait for it to finish');
  const sharedWriter = sharedTreeWriters(db, goal)[0];
  if (sharedWriter) throw notReady(`Task '${sharedWriter.id}' is still writing in the shared goal tree; wait for it before integrating`);
  // Dispatch clears the verify record, so a reworked task must be verified again; the fingerprint catches edits after verification.
  if (task.verified_at === null || task.verify_exit_code !== 0)
    throw notReady('Run the task verify_command in its worktree first (fleet_run_checks with taskId) and get exit code 0');
  const verified = verifiedTree(task.evidence);
  if (!verified) throw notReady('The verification of this task was not recorded against its worktree; re-run fleet_run_checks with taskId');
  if (await taskWorkspaceState(db, goal, task.id) === 'lost') await ensureTaskWorkspace(db, userId, goal, task.id);
  if (await taskWorkspaceIdentity(db, goal, task.id) !== verified)
    throw notReady('The task worktree changed after its verification; re-run fleet_run_checks with taskId before integrating');
}
