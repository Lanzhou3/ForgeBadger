import { randomUUID } from 'node:crypto';
import type { Database } from '../../db/types.js';
import type { AgentStackDeps } from '../agent/agent-stack.js';
import { copilotTeamRoster } from '../agent/team-roster.js';
import { AgentError } from '../agent/types.js';
import { dispatchTaskToMember } from '../execution/dispatch.js';
import {
  planActions, planBoardErrors, planShapeErrors, planSummary,
  type FleetPlanDocument, type PlanAction, type PlanNode, type PlanState, type PlanStatus
} from '../execution/plan.js';
import { loadScope, taskStore } from '../execution/store.js';
import { updateTaskStatus } from '../execution/task-status.js';
import { runScopeCheck } from '../execution/verify.js';
import { FleetStore } from './fleet-store.js';

/**
 * The fleet plan as a durable, editable artifact
 * (docs/2026-11-30-fleet-hardening-plan.md Phase 5).
 *
 * The plan captures the flagship's mechanical decision — which task, which member,
 * in which order — once, as a document the owner can read and change. `preview`
 * answers "what would a runner do with this plan right now" from board state alone,
 * which is also what the owner page and the flagship use to reason about it.
 *
 * `advanceFleetPlan` is that runner. It calls the execution operations
 * (`dispatchTaskToMember`, `runScopeCheck`, `updateTaskStatus`) rather than the
 * model tools, which is why it can work without a run: same gates, no model turn.
 * It owns dispatch and verify/pass only; review and integration stay with the
 * flagship, which learns about them from the board.
 */

export const MAX_PLAN_NODES = 50;

export interface SavePlanInput {
  nodes: readonly PlanNode[];
  status?: PlanStatus | undefined;
}

export class FleetPlans {
  constructor(private db: Database, private userId: string) {}

  get(fleetId: string): FleetPlanDocument | undefined {
    const row = this.db.prepare('SELECT version, status, nodes_json, updated_at FROM fleet_plans WHERE user_id=? AND fleet_id=?')
      .get(this.userId, fleetId) as { version: number; status: string; nodes_json: string; updated_at: number } | undefined;
    if (!row) return undefined;
    let nodes: PlanNode[] = [];
    try {
      const parsed = JSON.parse(row.nodes_json) as unknown;
      if (Array.isArray(parsed)) nodes = parsed as PlanNode[];
    } catch { nodes = []; }
    const status: PlanStatus = row.status === 'active' || row.status === 'paused' ? row.status : 'draft';
    return { version: row.version, status, nodes, updatedAt: row.updated_at };
  }

  /**
   * Whole document replaced, version bumped. Validation is at the boundary: shape
   * first, then the board, so a typo never becomes a silent no-op node.
   */
  save(fleetId: string, input: SavePlanInput): FleetPlanDocument {
    const store = new FleetStore(this.db, this.userId);
    if (!store.getFleet(fleetId)) throw new AgentError('COPILOT_NOT_FOUND', 'Fleet not found');
    if (input.nodes.length > MAX_PLAN_NODES) throw new AgentError('FLEET_INPUT_INVALID', `A plan takes at most ${MAX_PLAN_NODES} nodes`);
    const shape = planShapeErrors(input.nodes);
    if (shape.length) throw new AgentError('FLEET_INPUT_INVALID', shape.slice(0, 3).join('; '));
    const board = planBoardErrors(input.nodes, store.listTasks(fleetId));
    if (board.length) throw new AgentError('FLEET_INPUT_INVALID', board.slice(0, 3).join('; '));
    const existing = this.get(fleetId);
    const status = input.status ?? existing?.status ?? 'draft';
    const version = (existing?.version ?? 0) + 1;
    const now = Date.now();
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO fleet_plans(id,user_id,fleet_id,version,status,nodes_json,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(user_id,fleet_id) DO UPDATE SET version=excluded.version, status=excluded.status,
          nodes_json=excluded.nodes_json, updated_at=excluded.updated_at`)
        .run(randomUUID(), this.userId, fleetId, version, status, JSON.stringify(input.nodes), now, now);
      store.appendJournal(fleetId, null, `Plan v${version} written: ${input.nodes.length} node(s), ${status}.`);
    }).immediate();
    return this.get(fleetId)!;
  }

  /** Board state plus the caps the scheduler applies; the runner will use the same state. */
  state(fleetId: string, plan: FleetPlanDocument): PlanState {
    const tasks = taskStore(this.db, this.userId, fleetId).listTasks(fleetId);
    return {
      nodes: plan.nodes,
      tasks,
      running: tasks.filter(task => task.dispatch_status === 'running').length,
      limit: copilotTeamRoster().maxParallelWriters
    };
  }

  /** What a runner would do with this plan right now, without doing it. */
  preview(fleetId: string): { plan: FleetPlanDocument; actions: PlanAction[]; summary: ReturnType<typeof planSummary>; running: number; limit: number } | undefined {
    const plan = this.get(fleetId);
    if (!plan) return undefined;
    const state = this.state(fleetId, plan);
    return { plan, actions: planActions(state), summary: planSummary(state), running: state.running, limit: state.limit };
  }

  /** Archive a plan without deleting its history: the row stays, it just stops being active. */
  setStatus(fleetId: string, status: PlanStatus): FleetPlanDocument {
    const plan = this.get(fleetId);
    if (!plan) throw new AgentError('COPILOT_NOT_FOUND', 'This fleet has no plan');
    this.db.prepare('UPDATE fleet_plans SET status=?, updated_at=? WHERE user_id=? AND fleet_id=?').run(status, Date.now(), this.userId, fleetId);
    return this.get(fleetId)!;
  }
}

const MAX_DISPATCHES_PER_PASS = 4;
const MAX_VERIFIES_PER_PASS = 1;

export type PlanRunStatus = 'inactive' | 'paused' | 'not-active' | 'busy' | 'dispatched' | 'verified' | 'idle';

export interface PlanRunResult {
  status: PlanRunStatus;
  dispatched: string[];
  verified: Array<{ taskId: string; exitCode: number; passed: boolean }>;
  deferred: Array<{ taskId: string; seq: number; reason: string }>;
}

/** Test seams: the real operations, replaced in unit tests. */
export interface PlanRunnerOptions {
  dispatch?: ((input: { fleetId: string; node: PlanNode }) => Promise<void>) | undefined;
  verify?: ((input: { fleetId: string; taskId: string; command: string }) => Promise<{ exitCode: number }>) | undefined;
  pass?: ((input: { fleetId: string; taskId: string; evidence: string }) => Promise<void>) | undefined;
  limit?: number | undefined;
  verifyBudget?: number | undefined;
}

function defers(actions: readonly PlanAction[]): Array<{ taskId: string; seq: number; reason: string }> {
  return actions.filter(action => action.kind === 'defer')
    .map(action => ({ taskId: action.taskId, seq: action.seq, reason: action.kind === 'defer' ? action.reason : '' }));
}

/**
 * Advance one fleet's plan once. Returns what it did instead of throwing: it runs
 * inside the worker's periodic pass, where one fleet must not stop the others.
 */
export async function advanceFleetPlan(
  deps: AgentStackDeps, userId: string, fleetId: string, options: PlanRunnerOptions = {}
): Promise<PlanRunResult> {
  const empty = (status: PlanRunStatus): PlanRunResult => ({ status, dispatched: [], verified: [], deferred: [] });
  if (!deps.db.open) return empty('inactive');

  const plans = new FleetPlans(deps.db, userId);
  const plan = plans.get(fleetId);
  if (!plan) return empty('not-active');
  if (plan.status !== 'active') return empty(plan.status === 'paused' ? 'paused' : 'not-active');

  const store = new FleetStore(deps.db, userId);
  const fleet = store.getFleet(fleetId);
  if (!fleet) return empty('inactive');
  if (fleet.status !== 'active') return empty('paused');
  // The flagship has work of its own: let it go first, or both would act on the same stale board.
  if (store.hasActiveGoalRun(fleetId) || store.hasActiveRun(fleet.conversation_id)) return empty('busy');

  const tasks = taskStore(deps.db, userId, fleetId).listTasks(fleetId);
  const state: PlanState = {
    nodes: plan.nodes,
    tasks,
    running: tasks.filter(task => task.dispatch_status === 'running').length,
    limit: options.limit ?? copilotTeamRoster().maxParallelWriters,
    verifyBudget: options.verifyBudget ?? MAX_VERIFIES_PER_PASS
  };
  const actions = planActions(state);
  const dispatches = actions.filter((action): action is Extract<PlanAction, { kind: 'dispatch' }> => action.kind === 'dispatch')
    .slice(0, MAX_DISPATCHES_PER_PASS);
  const verifies = actions.filter((action): action is Extract<PlanAction, { kind: 'verify' }> => action.kind === 'verify');

  const dispatched: string[] = [];
  for (const action of dispatches) {
    try {
      const node: PlanNode = { taskId: action.taskId, ...(action.memberId !== undefined ? { memberId: action.memberId } : {}), parallel: action.parallel };
      if (options.dispatch) await options.dispatch({ fleetId, node });
      else {
        const task = tasks.find(entry => entry.id === action.taskId);
        if (!task) continue;
        await dispatchTaskToMember({
          db: deps.db, userId, scopeId: fleetId, taskId: action.taskId,
          instructions: `[ForgeBadger plan] Work on task ${action.taskId} as described on the fleet board.`,
          ...(action.memberId !== undefined ? { memberId: action.memberId } : {}),
          parallel: action.parallel, sessionManager: deps.sessionManager,
          masterKey: deps.masterKey as string | undefined,
          ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
          runId: null
        });
      }
      dispatched.push(action.taskId);
    } catch (error) {
      // A node that cannot start is the flagship's decision, not a crash: journal and stop this pass.
      store.appendJournal(fleetId, null, `Plan dispatch of task ${action.taskId} failed: ${error instanceof AgentError ? error.code : 'PLAN_DISPATCH_FAILED'}`, action.taskId);
      break;
    }
  }
  if (dispatched.length) store.appendJournal(fleetId, null, `Plan runner dispatched ${dispatched.length} task(s): ${dispatched.join(', ')}.`);

  const verified: PlanRunResult['verified'] = [];
  for (const action of verifies) {
    if (!loadScope(deps.db, userId, fleetId)) break;
    try {
      const checked = options.verify
        ? await options.verify({ fleetId, taskId: action.taskId, command: action.command })
        : await runScopeCheck({ db: deps.db, userId, scopeId: fleetId, taskId: action.taskId, command: action.command, guard: { runId: null } });
      const exitCode = ('result' in checked ? checked.result.exitCode : checked.exitCode) ?? -1;
      let passed = false;
      if (exitCode === 0) {
        const evidence = `plan: ${action.command} exited 0`;
        if (options.pass) await options.pass({ fleetId, taskId: action.taskId, evidence });
        else await updateTaskStatus({ db: deps.db, userId, scopeId: fleetId, taskId: action.taskId, status: 'passes', evidence });
        passed = true;
        store.appendJournal(fleetId, null, `Plan runner verified task ${action.taskId} and marked it passes.`, action.taskId);
      } else {
        // Record the failed run so the next pass defers instead of re-running the
        // same shell command every sweep. Verified_at stays null (no receipt):
        // a new dispatch or a contract change clears the exit code again.
        store.recordFailedVerification(fleetId, action.taskId, exitCode, `verify: ${action.command} exited ${exitCode}`);
        store.appendJournal(fleetId, null, `Plan runner verification of task ${action.taskId} exited ${exitCode}; the flagship decides what to change.`, action.taskId);
      }
      verified.push({ taskId: action.taskId, exitCode, passed });
    } catch (error) {
      // A refusal here is a gate doing its job (stale receipt, missing red→green, moved tree).
      store.appendJournal(fleetId, null, `Plan runner could not close task ${action.taskId}: ${error instanceof AgentError ? error.code : 'PLAN_VERIFY_FAILED'}`, action.taskId);
      verified.push({ taskId: action.taskId, exitCode: -1, passed: false });
    }
  }

  const status: PlanRunStatus = dispatched.length ? 'dispatched' : verified.length ? 'verified' : 'idle';
  return { status, dispatched, verified, deferred: defers(actions) };
}

/** Advance every active plan once; one fleet's failure must not stop the others. */
export async function advanceActivePlans(deps: AgentStackDeps, options: PlanRunnerOptions = {}): Promise<number> {
  if (!deps.db.open) return 0;
  const rows = deps.db.prepare("SELECT user_id, fleet_id FROM fleet_plans WHERE status='active'").all() as Array<{ user_id: string; fleet_id: string }>;
  let acted = 0;
  for (const row of rows) {
    try {
      const result = await advanceFleetPlan(deps, row.user_id, row.fleet_id, options);
      acted += result.dispatched.length + result.verified.length;
    } catch { /* the next pass retries; a failed node is journaled */ }
  }
  return acted;
}