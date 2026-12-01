import type { Scope } from '../execution/scope.js';
import type { Database } from '../../db/types.js';
import { ProjectRepository } from '../../db/repositories/project-repository.js';
import {
  ProjectManagerRepository, type ProjectManagerWorkItem, type ProjectManagerWorkItemStatus
} from '../../db/repositories/project-manager-repository.js';
import { governedProject } from '../project-manager/access.js';
import { readTaskDispatchAttempt } from '../project-manager/task-execution.js';
import type { GoalTaskInput, GoalTaskRow, GoalTaskStatus } from '../agent/goal-store.js';
import { workStore } from './store.js';
import { AgentError } from '../agent/types.js';

/**
 * Fleet task ↔ project board linkage. A fleet task may adopt an open work item
 * of its personal project (or get one from a confirmed plan); its progress is
 * mirrored onto that item. Acceptance (`done`) is never written from here.
 * Shared/team projects keep their delivery workflow and are not linked.
 */

const GOAL_TO_BOARD: Record<Exclude<GoalTaskStatus, 'cancelled'>, ProjectManagerWorkItemStatus> = {
  pending: 'todo', in_progress: 'in_progress', passes: 'ready_for_review', failed: 'blocked', blocked: 'blocked'
};
const FINAL_BOARD_STATUSES: readonly ProjectManagerWorkItemStatus[] = ['done', 'cancelled'];

/** The goal's project id when it has a personal board to link with. */
export function goalBoardProject(db: Database, userId: string, goal: Scope): string | undefined {
  if (!goal.project_id || governedProject(db, goal.project_id)) return undefined;
  return new ProjectRepository(db, userId).getById(goal.project_id) ? goal.project_id : undefined;
}

export type GoalTaskDraft = Omit<GoalTaskInput, 'description'> & { description?: string | undefined };

/**
 * Resolve board links for new fleet tasks inside the caller's transaction:
 * adopted items must exist, be open and not already linked to an open fleet
 * task. The fleet board is the plan, so no work items are created here.
 * Without a board, adoption is refused and plain tasks pass through unlinked.
 */
export function linkGoalTasksToBoard(db: Database, userId: string, goal: Scope, drafts: GoalTaskDraft[]): GoalTaskInput[] {
  const projectId = goalBoardProject(db, userId, goal);
  if (!projectId) {
    if (drafts.some(draft => draft.workItemId))
      throw new AgentError('COPILOT_GOAL_BOARD_UNAVAILABLE', 'This goal has no personal project board; workItemId cannot be linked');
    return drafts.map(draft => {
      if (!draft.description) throw new AgentError('COPILOT_GOAL_INPUT_INVALID', 'Each task needs a description');
      return { ...draft, description: draft.description };
    });
  }
  const repo = new ProjectManagerRepository(db, userId);
  // One live fleet task per work item: two tasks mirroring the same item would fight.
  const linked = new Set((db.prepare(`SELECT f.work_item_id FROM fleet_tasks f WHERE f.user_id=? AND f.work_item_id IS NOT NULL
      AND (f.fleet_id=? OR f.status NOT IN ('passes','cancelled'))`)
    .all(userId, goal.id) as { work_item_id: string }[]).map(row => row.work_item_id));
  return drafts.map(draft => {
    if (!draft.workItemId) {
      if (!draft.description) throw new AgentError('COPILOT_GOAL_INPUT_INVALID', 'A new task needs a description');
      return { ...draft, description: draft.description };
    }
    const item = repo.getWorkItem(projectId, draft.workItemId);
    if (!item) throw new AgentError('COPILOT_NOT_FOUND', `Work item ${draft.workItemId} is not on this goal's project board`);
    if (FINAL_BOARD_STATUSES.includes(item.status))
      throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Work item "${item.title}" is already ${item.status}`);
    if (linked.has(item.id)) throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Work item "${item.title}" is already linked to an open fleet task`);
    linked.add(item.id);
    return { ...draft, description: draft.description ?? Array.from(item.title).slice(0, 500).join(''), workItemId: item.id };
  });
}

/** Shortest legal board path to `target` (the transition table only allows single steps). */
function boardPath(from: ProjectManagerWorkItemStatus, target: ProjectManagerWorkItemStatus): ProjectManagerWorkItemStatus[] {
  const direct: Record<ProjectManagerWorkItemStatus, ProjectManagerWorkItemStatus[]> = {
    todo: ['in_progress', 'blocked'], in_progress: ['blocked', 'ready_for_review'], blocked: ['todo', 'in_progress'],
    ready_for_review: ['in_progress'], done: [], cancelled: []
  };
  const queue: ProjectManagerWorkItemStatus[][] = [[from]];
  const seen = new Set([from]);
  while (queue.length) {
    const route = queue.shift()!;
    const last = route[route.length - 1]!;
    if (last === target) return route.slice(1);
    for (const next of direct[last]) if (!seen.has(next)) { seen.add(next); queue.push([...route, next]); }
  }
  return [];
}

/**
 * A board dispatch owns the item while it is in flight or uncertain; a
 * reconciled one (turn report consumed) or a not-sent one releases it. An
 * attempt that no longer parses is treated as live (conservative).
 */
function liveBoardDispatch(item: ProjectManagerWorkItem): boolean {
  const packet = item.details.taskPacket;
  const raw = packet && typeof packet === 'object' ? (packet as { attempt?: unknown }).attempt : undefined;
  if (raw === undefined) return false;
  const attempt = readTaskDispatchAttempt(item);
  if (!attempt) return true;
  if (attempt.status === 'not_sent') return false;
  return attempt.status !== 'dispatched' || !attempt.consumedNotificationId;
}

/**
 * Mirror one goal task's status onto its work item. Best effort: board
 * conflicts (final items, a live board dispatch owning the item, concurrent
 * edits) are journaled and never fail the goal tool.
 */
export function mirrorGoalTaskToBoard(db: Database, userId: string, goal: Scope, task: GoalTaskRow): void {
  if (!task.work_item_id || task.status === 'cancelled') return;
  const projectId = goalBoardProject(db, userId, goal);
  if (!projectId) return;
  const store = workStore(db, userId, goal.id);
  try {
    const repo = new ProjectManagerRepository(db, userId);
    const item = repo.getWorkItem(projectId, task.work_item_id);
    if (!item || FINAL_BOARD_STATUSES.includes(item.status) || liveBoardDispatch(item)) return;
    const target = GOAL_TO_BOARD[task.status];
    if (item.status === target) return;
    const steps = boardPath(item.status, target);
    db.transaction(() => {
      steps.forEach((status, index) => {
        const last = index === steps.length - 1;
        repo.updateWorkItemStatus(projectId, item.id, {
          status,
          ...(last && task.status === 'passes'
            ? { evidenceRefs: [{ kind: 'copilot_goal', label: 'Copilot goal task passed', ref: `copilot-goal:${goal.id}/task:${task.id}` }] }
            : {}),
          details: { copilotGoal: { goalId: goal.id, taskId: task.id, taskStatus: task.status } }
        });
      });
    })();
  } catch (error) {
    store.appendJournal(goal.id, null, `Board sync skipped for task '${task.id}': ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}.`);
  }
}

/** Board view of a linked task for the model context and the goal DTO. */
export function boardStatusOf(db: Database, userId: string, goal: Scope, task: GoalTaskRow): ProjectManagerWorkItemStatus | null {
  const projectId = goalBoardProject(db, userId, goal);
  if (!projectId || !task.work_item_id) return null;
  return new ProjectManagerRepository(db, userId).getWorkItem(projectId, task.work_item_id)?.status ?? null;
}

/** The linked work item of a goal task, when the goal has a board. */
export function linkedWorkItem(db: Database, userId: string, goal: Scope, task: GoalTaskRow): { repo: ProjectManagerRepository; item: ProjectManagerWorkItem } | undefined {
  const projectId = goalBoardProject(db, userId, goal);
  if (!projectId || !task.work_item_id) return undefined;
  const repo = new ProjectManagerRepository(db, userId);
  const item = repo.getWorkItem(projectId, task.work_item_id);
  return item ? { repo, item } : undefined;
}
