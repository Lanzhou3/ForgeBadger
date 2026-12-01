import type { FleetTaskRow } from '../fleet/fleet-store.js';
import { parseDependencies } from '../fleet/fleet-store.js';

/**
 * Plan as code: the deterministic half of fleet orchestration
 * (docs/2026-11-30-fleet-hardening-plan.md Phase 5).
 *
 * The flagship's judgement — which task, which member, in which order — is
 * captured once in an editable artifact instead of being re-decided every run.
 * The scheduler turns board state into a batch; same plan + same board = same
 * batch, which is what makes a fleet comparable and re-runnable.
 *
 * Everything here is pure: tasks and limits in, actions out. Persistence is
 * `services/fleet/fleet-plan.ts`.
 */

export interface PlanNode {
  taskId: string;
  /** Roster member to dispatch to; the fleet policy still checks it is an enabled writer. */
  memberId?: string | undefined;
  /** Work in the task's own git worktree (needs a verify_command). */
  parallel?: boolean | undefined;
}

export type PlanStatus = 'draft' | 'active' | 'paused';

export interface FleetPlanDocument {
  version: number;
  status: PlanStatus;
  nodes: PlanNode[];
  updatedAt: number;
}

/** Start this task now. */
export interface PlanDispatch {
  kind: 'dispatch';
  taskId: string;
  seq: number;
  memberId?: string | undefined;
  parallel: boolean;
}

/** The turn ended and the task has a machine check: run it before anything else. */
export interface PlanVerify {
  kind: 'verify';
  taskId: string;
  seq: number;
  command: string;
}

/**
 * A task the batch leaves alone, with the reason. `hold`/`blocked`/`limit` are
 * decisions; `evidence` means the task has no machine check, so only the lead can
 * close it; `running` means a CLI turn is in flight.
 */
export interface PlanDeferral {
  kind: 'defer';
  taskId: string;
  seq: number;
  reason: 'hold' | 'blocked' | 'running' | 'evidence' | 'limit';
}

export type PlanAction = PlanDispatch | PlanVerify | PlanDeferral;

export interface PlanState {
  nodes: readonly PlanNode[];
  tasks: readonly FleetTaskRow[];
  /** Dispatches currently in flight for this fleet. */
  running: number;
  /** The team's parallel writer cap. */
  limit: number;
  /** How many verifications this pass may run (they execute shell, so they are capped). */
  verifyBudget?: number | undefined;
}

const FINAL = new Set(['passes', 'cancelled']);

/** Shape errors that need no board access: duplicate ids, unusable fields. */
export function planShapeErrors(nodes: unknown): string[] {
  if (!Array.isArray(nodes)) return ['nodes must be an array'];
  const errors: string[] = [];
  const seen = new Set<string>();
  nodes.forEach((node, index) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) { errors.push(`node ${index}: must be an object`); return; }
    const entry = node as Record<string, unknown>;
    if (typeof entry.taskId !== 'string' || !entry.taskId.trim()) errors.push(`node ${index}: taskId is required`);
    else if (seen.has(entry.taskId)) errors.push(`node ${index}: task ${entry.taskId} appears twice`);
    else seen.add(entry.taskId);
    if (entry.memberId !== undefined && (typeof entry.memberId !== 'string' || !entry.memberId.trim()))
      errors.push(`node ${index}: memberId must be a non-empty string`);
    if (entry.parallel !== undefined && typeof entry.parallel !== 'boolean') errors.push(`node ${index}: parallel must be a boolean`);
  });
  return errors;
}

/** Board errors: every node must point at a task of this fleet. */
export function planBoardErrors(nodes: readonly PlanNode[], tasks: readonly FleetTaskRow[]): string[] {
  const byId = new Set(tasks.map(task => task.id));
  return nodes.filter(node => !byId.has(node.taskId)).map(node => `task ${node.taskId} is not on this fleet's board`);
}

/**
 * The next batch, from board state alone, in plan order.
 *
 * At most `limit - running` dispatches are proposed; verifications are proposed
 * for tasks whose turn already ended and whose machine check has not run for that
 * turn yet. Everything else is a deferral, never a silent drop.
 */
export function planActions(state: PlanState): PlanAction[] {
  const byId = new Map(state.tasks.map(task => [task.id, task]));
  const running = new Set(state.tasks.filter(task => task.dispatch_status === 'running').map(task => task.id));
  let writers = state.running;
  let verifies = state.verifyBudget ?? 1;
  const actions: PlanAction[] = [];
  for (const node of state.nodes) {
    const task = byId.get(node.taskId);
    if (!task) continue;
    if (FINAL.has(task.status)) continue;
    if (running.has(task.id)) { actions.push(defer(task, 'running')); continue; }
    if (task.hold_question) { actions.push(defer(task, 'hold')); continue; }
    if (task.status === 'blocked') { actions.push(defer(task, 'blocked')); continue; }

    // A turn already ended: the machine check (if any) comes before another dispatch.
    const settled = task.dispatch_status === 'completed' || task.dispatch_status === 'failed' || task.dispatch_status === 'ended';
    if (settled) {
      if (!task.verify_command) { actions.push(defer(task, 'evidence')); continue; }
      // A receipt, or a check that already ran for this attempt and did not pass:
      // either way the lead decides, and the same command must not run again next pass.
      if (task.verified_at !== null || task.verify_exit_code !== null) { actions.push(defer(task, 'evidence')); continue; }
      if (verifies <= 0) { actions.push(defer(task, 'limit')); continue; }
      verifies -= 1;
      actions.push({ kind: 'verify', taskId: task.id, seq: task.seq, command: task.verify_command });
      continue;
    }

    // Never dispatch a task the platform would park anyway.
    if (task.attempts >= task.max_attempts) { actions.push(defer(task, 'blocked')); continue; }
    const depsOpen = parseDependencies(task).some(id => {
      const dependency = byId.get(id);
      return !dependency || !FINAL.has(dependency.status);
    });
    if (depsOpen) { actions.push(defer(task, 'blocked')); continue; }
    if (writers >= state.limit) { actions.push(defer(task, 'limit')); continue; }
    writers += 1;
    actions.push({
      kind: 'dispatch', taskId: task.id, seq: task.seq,
      ...(node.memberId !== undefined ? { memberId: node.memberId } : {}),
      parallel: node.parallel === true
    });
  }
  return actions;
}

function defer(task: FleetTaskRow, reason: PlanDeferral['reason']): PlanDeferral {
  return { kind: 'defer', taskId: task.id, seq: task.seq, reason };
}

/** Counts for the owner UI and for "is this plan finished". */
export function planSummary(state: PlanState): { dispatch: number; verify: number; deferred: Record<string, number> } {
  const actions = planActions(state);
  const deferred: Record<string, number> = {};
  for (const action of actions) if (action.kind === 'defer') deferred[action.reason] = (deferred[action.reason] ?? 0) + 1;
  return {
    dispatch: actions.filter(action => action.kind === 'dispatch').length,
    verify: actions.filter(action => action.kind === 'verify').length,
    deferred
  };
}