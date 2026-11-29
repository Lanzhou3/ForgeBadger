import { z } from 'zod';
import type { Database } from '../../../db/types.js';
import { AgentError } from '../types.js';
import { isFleetStore, workStore, type WorkStore } from '../work-store.js';
import { normalizeAcceptance, normalizeFileScope, parseAcceptance, type FleetStore, type FleetTaskRow } from '../../fleet/fleet-store.js';
import { taskWorkspaceStatus } from '../goal-task-workspace.js';
import { linkGoalTasksToBoard, mirrorGoalTaskToBoard } from '../goal-board.js';
import type { AgentTool, AgentToolContext } from '../tool-registry.js';

/**
 * Board self-management tools of a fleet lead run. They mutate only
 * Copilot-owned fleet state (tasks and the handover journal), so they execute
 * without owner approval. The fleet id is resolved from the current run row
 * (copilot_runs.goal_id); calls outside a fleet run fail with a guidance error.
 */

/** Checkable statements of done; dispatch and delegation refuse a task without them. */
const acceptanceField = z.array(z.string().trim().min(1).max(300)).min(1).max(10);
const fleetTaskFields = {
  details: z.string().trim().min(1).max(8000).optional(),
  fileScope: z.array(z.string().min(1).max(200)).min(1).max(20).optional(),
  acceptance: acceptanceField.optional()
};
const taskInput = z.union([
  z.string().trim().min(1).max(500),
  z.object({ description: z.string().trim().min(1).max(500), verifyCommand: z.string().trim().min(1).max(1024).optional(), ...fleetTaskFields }).strict(),
  // Adopt an existing work item from the goal's project board.
  z.object({ workItemId: z.string().trim().min(1).max(128), description: z.string().trim().min(1).max(500).optional(),
    verifyCommand: z.string().trim().min(1).max(1024).optional(), ...fleetTaskFields }).strict()
]);

const addTasksInput = z.object({
  descriptions: z.array(taskInput).min(1).max(50)
}).strict();

const updateTaskInput = z.object({
  taskId: z.string().trim().min(1).max(128),
  status: z.enum(['pending', 'in_progress', 'passes', 'failed']).optional(),
  evidence: z.string().trim().min(1).max(8000).optional(),
  /** Replaces the task's acceptance criteria. */
  acceptance: acceptanceField.optional()
}).strict().refine(value => value.status !== undefined || value.acceptance !== undefined, { message: 'status or acceptance is required' })
  .refine(value => value.evidence === undefined || value.status !== undefined, { message: 'evidence goes with a status' });

const writeJournalInput = z.object({
  note: z.string().trim().min(1).max(8000)
}).strict();

/** A task with its own worktree (directory or kept branch) may only pass once that work is in the goal branch; otherwise the owner would merge a goal branch missing it. */
async function assertTaskIntegrated(db: Database, store: WorkStore, goalId: string, taskId: string): Promise<void> {
  const goal = store.getGoal(goalId);
  if (!goal) return;
  const state = await taskWorkspaceStatus(db, goal, taskId);
  if (!state.exists && !state.lost) return;
  if (state.integrated) return;
  throw new AgentError('COPILOT_GOAL_TASK_NOT_INTEGRATED', state.lost
    ? 'The worktree directory of this task is missing and its branch holds work that is not in the goal branch; run goal_integrate_task (it restores the worktree) or re-dispatch the task, then mark it passes'
    : `This task works in its own worktree and its changes are ${state.dirty ? 'not committed and ' : ''}not in the goal branch yet; run goal_integrate_task first, then mark it passes`);
}

/** The lead replaces a task's criteria; a real change is journaled. */
function setLeadAcceptance(store: FleetStore, fleetId: string, taskId: string, acceptance: string[], runId: unknown): FleetTaskRow {
  const current = store.getTask(fleetId, taskId);
  if (!current) throw new AgentError('COPILOT_NOT_FOUND', 'Task not found');
  const updated = store.setAcceptance(fleetId, taskId, acceptance);
  if (updated.acceptance_json !== current.acceptance_json) {
    const criteria = parseAcceptance(updated.acceptance_json).map((entry, index) => `${index + 1}. ${entry}`).join(' ');
    store.appendJournal(fleetId, typeof runId === 'string' ? runId : null, `Lead set the acceptance criteria of task #${updated.seq}: ${criteria}`, taskId);
  }
  return updated;
}

export function goalIdForRun(context: AgentToolContext): string {
  const runId = context.runId;
  if (typeof runId !== 'string' || !runId)
    throw new AgentError('COPILOT_GOAL_CONTEXT_REQUIRED', 'Goal tools can only run inside a Copilot run');
  const row = (context.db as Database)
    .prepare('SELECT goal_id FROM copilot_runs WHERE user_id=? AND id=?')
    .get(context.userId, runId) as { goal_id: string | null } | undefined;
  if (!row?.goal_id)
    throw new AgentError('COPILOT_GOAL_CONTEXT_REQUIRED', 'This run is not part of a goal; goal tools are unavailable');
  return row.goal_id;
}

function scopeStore(context: AgentToolContext, scopeId: string): WorkStore {
  return workStore(context.db as Database, context.userId, scopeId);
}

export function createGoalTools(): AgentTool[] {
  return [
    {
      name: 'goal_add_tasks',
      description: 'Add tasks to the fleet board. Optional per task: acceptance (1-10 checkable criteria, required before dispatch or delegation), verifyCommand (must exit 0 via goal_run_checks before the task can pass), details, fileScope (repository-relative path prefixes; parallel dispatches with overlapping scopes are refused). {workItemId} adopts an open board work item (see pm_get_plan); no work items are created. Each entry is a plain description string or an object, e.g. {"descriptions":["Fix README typo",{"description":"Retry failed fetches","acceptance":["3 retries on 5xx"],"verifyCommand":"pnpm test retry","fileScope":["src/net/"]}]}. 向舰队看板添加任务。',
      risk: 'read',
      requiresApproval: false,
      inputSchema: addTasksInput,
      async execute(input, context) {
        const db = context.db as Database;
        const goalId = goalIdForRun(context);
        const store = scopeStore(context, goalId);
        const goal = store.getGoal(goalId);
        if (!goal) throw new AgentError('COPILOT_NOT_FOUND', 'Fleet not found');
        const drafts = addTasksInput.parse(input).descriptions.map(entry => typeof entry === 'string' ? { description: entry } : entry);
        for (const draft of drafts) {
          if ('fileScope' in draft) normalizeFileScope(draft.fileScope);
          if ('acceptance' in draft) normalizeAcceptance(draft.acceptance);
        }
        // Board items and goal tasks are created together or not at all.
        const tasks = db.transaction(() => store.addTasks(goalId, linkGoalTasksToBoard(db, context.userId, goal, drafts))).immediate();
        return { tasks };
      }
    },
    {
      name: 'goal_update_task',
      description: 'Set a fleet task\'s status (pending/in_progress/passes/failed) and/or replace its acceptance criteria (1-10; not from a delegated sub-run). passes needs evidence, an exit-0 goal_run_checks with that taskId when the task has a verifyCommand, and goal_integrate_task first when it has its own worktree. Give status and/or acceptance; evidence only together with a status, e.g. {"taskId":"…","status":"passes","evidence":"goal_run_checks exit 0: pnpm test"}. 推进舰队任务状态。',
      risk: 'read',
      requiresApproval: false,
      inputSchema: updateTaskInput,
      async execute(input, context) {
        const goalId = goalIdForRun(context);
        const { taskId, status, evidence, acceptance } = updateTaskInput.parse(input);
        const delegated = typeof context.delegateTaskId === 'string';
        if (delegated && context.delegateTaskId !== taskId)
          throw new AgentError('COPILOT_GOAL_TASK_SCOPE', `This delegated sub-run may only update task ${context.delegateTaskId}`);
        // The worker never rewrites the contract it is judged against.
        if (delegated && acceptance !== undefined)
          throw new AgentError('COPILOT_GOAL_TASK_SCOPE', 'A delegated sub-run cannot change acceptance criteria; report disagreements to the lead');
        const store = scopeStore(context, goalId);
        const db = context.db as Database;
        if (acceptance !== undefined && !isFleetStore(store)) throw new AgentError('COPILOT_GOAL_CONTEXT_REQUIRED', 'Acceptance criteria are fleet task fields');
        if (status === 'passes') await assertTaskIntegrated(db, store, goalId, taskId);
        // Criteria and status change together or not at all.
        const task = db.transaction(() => {
          let updated: ReturnType<WorkStore['updateTask']> = acceptance !== undefined && isFleetStore(store) ? setLeadAcceptance(store, goalId, taskId, acceptance, context.runId) : undefined;
          if (status !== undefined) {
            updated = store.updateTask(goalId, taskId, status, evidence);
            if (updated) mirrorGoalTaskToBoard(db, context.userId, store.getGoal(goalId)!, updated);
          }
          return updated;
        }).immediate();
        return { task };
      }
    },
    {
      name: 'goal_write_journal',
      description: 'Write a handover journal note for the current goal so the next run can pick up context. 为当前 Goal 写交接笔记。',
      risk: 'read',
      requiresApproval: false,
      inputSchema: writeJournalInput,
      async execute(input, context) {
        const goalId = goalIdForRun(context);
        const note = writeJournalInput.parse(input).note;
        const journal = scopeStore(context, goalId).appendJournal(goalId, typeof context.runId === 'string' ? context.runId : null, note);
        return { journal };
      }
    }
  ];
}
