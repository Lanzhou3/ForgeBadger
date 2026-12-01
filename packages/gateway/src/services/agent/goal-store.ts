import { AgentError } from './types.js';

/**
 * Row shapes shared by the fleet execution tools. FleetStore projects fleet
 * rows into these goal-shaped rows (the names predate the merge of goals into
 * fleets); there is no goal table any more.
 */

export const GOAL_STATUSES = ['active', 'paused', 'completed', 'blocked', 'cancelled'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];
export const GOAL_TASK_STATUSES = ['pending', 'in_progress', 'passes', 'failed', 'cancelled', 'blocked'] as const;
/** Statuses the model may set; `cancelled` only comes from the owner's board. */
/** Tasks that no longer gate goal completion. */
export const RESOLVED_TASK_STATUSES: readonly GoalTaskStatus[] = ['passes', 'cancelled'];
export type GoalTaskStatus = (typeof GOAL_TASK_STATUSES)[number];
export type GoalWorkspaceKind = 'worktree';
/** CLI turn state of a dispatched task; only `running` holds the goal driver. */
export type GoalDispatchStatus = 'running' | 'completed' | 'failed' | 'ended';
export interface GoalWorkspaceRecord { kind: GoalWorkspaceKind; path: string; branch?: string; baseCommit?: string; targetBranch?: string }

export interface GoalRow {
  id: string; user_id: string; conversation_id: string; project_id: string | null;
  title: string; spec: string; status: GoalStatus;
  blocked_reason: string | null; pending_question: string | null;
  grants_json: string;
  /** 0 = single-run plan execution: the driver pauses instead of enqueueing a continuation. */
  auto_continue: number;
  /** One owner-authorized continuation awaiting durable admission. */
  single_run_request_id: string | null;
  workspace_kind: GoalWorkspaceKind | null; workspace_path: string | null; workspace_branch: string | null;
  workspace_base_commit: string | null; workspace_target_branch: string | null;
  created_at: number; updated_at: number; completed_at: number | null;
}
export interface GoalTaskRow {
  id: string; user_id: string; goal_id: string; seq: number; description: string;
  status: GoalTaskStatus; evidence: string | null;
  verify_command: string | null; verified_at: number | null; verify_exit_code: number | null;
  dispatched_session_id: string | null;
  dispatch_status: GoalDispatchStatus | null; dispatch_updated_at: number | null;
  work_item_id: string | null;
  created_at: number; updated_at: number;
}
export interface GoalTaskInput {
  description: string; verifyCommand?: string | undefined; workItemId?: string | undefined;
  /** Fleet scope only (goals reject them at the tool boundary). */
  details?: string | undefined; fileScope?: string[] | undefined; acceptance?: string[] | undefined;
  /** Fleet scope only: task ids that must pass first. */
  dependsOn?: string[] | undefined;
  /** Fleet scope only: CLI attempt budget (1-10, default 3). */
  maxAttempts?: number | undefined;
}
export interface GoalJournalRow { id: string; user_id: string; goal_id: string; run_id: string | null; note: string; created_at: number }

const MAX_TASKS_PER_CALL = 50;
const MAX_TASK_DESCRIPTION = 500;
const MAX_VERIFY_COMMAND = 1024;

/** Accepts the M1 plain-string form and the M2 {description, verifyCommand} form. */
export function normalizeTaskInputs(tasks: ReadonlyArray<string | GoalTaskInput>): GoalTaskInput[] {
  if (!tasks.length || tasks.length > MAX_TASKS_PER_CALL)
    throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Between 1 and ${MAX_TASKS_PER_CALL} task descriptions are required`);
  return tasks.map(task => {
    const value: GoalTaskInput = typeof task === 'string' ? { description: task } : task;
    if (!value.description.trim() || value.description.length > MAX_TASK_DESCRIPTION)
      throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Task descriptions must be 1-${MAX_TASK_DESCRIPTION} characters`);
    if (value.verifyCommand !== undefined && (typeof value.verifyCommand !== 'string' || !value.verifyCommand.trim() || value.verifyCommand.length > MAX_VERIFY_COMMAND))
      throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `verifyCommand must be 1-${MAX_VERIFY_COMMAND} characters`);
    return value;
  });
}
