import { randomUUID } from 'node:crypto';
import type { Database } from '../../db/types.js';
import { inputDigest, type CopilotRunLedger, type RunStep } from '../agent/run-ledger.js';
import { traceRunEvent } from '../agent/run-trace.js';
import { AgentError } from '../agent/types.js';
import { FleetInbox } from './fleet-inbox.js';
import { FLEET_LIMITS } from './fleet-defaults.js';

/**
 * Deferred fleet approvals (P1-D, `.planning/COPILOT-DEFERRED-APPROVAL-REVIEW-2026-11-23.md` §6-7).
 *
 * With the runtime setting `fleet_deferred_approvals` on, an uncovered
 * goal_* operate call of a fleet lead run does not park the run: its step
 * ends with a "submitted for approval" result and the run goes on. The call
 * lives on as a copilot_pending_actions row with its own status namespace,
 * so the classic approval readers (which only know 'pending') never see it:
 *
 *   deferred → deferred_approved | deferred_rejected   (owner, HTTP only)
 *   deferred_approved → deferred_consumed               (its seeded step starts)
 *   deferred | deferred_approved → deferred_expired     (TTL, fleet left 'active')
 *
 * An owner decision enqueues `approval_decided`, which only wakes the fleet:
 * the pump reads the rows. For an approved call it seeds a tool step in the
 * next lead run (the stored input verbatim, plus an 'approved' copy row bound
 * to that step), so the normal tool gate re-checks everything when it runs.
 */

/** Fleet execution tools without a platform intent; platform-command tools keep the classic park. */
export const DEFERRABLE_TOOLS: ReadonlySet<string> = new Set(['fleet_dispatch_task', 'fleet_review_task', 'fleet_run_checks']);
export const MAX_UNDECIDED_PER_FLEET = FLEET_LIMITS.maxUndecidedApprovals;
/** An approved call must start within this window after the decision, or it expires. */
export const APPROVED_EXECUTE_WINDOW_MS = FLEET_LIMITS.approvedExecuteWindowMs;
/** An undecided call expires after this long. */
export const UNDECIDED_TTL_MS = FLEET_LIMITS.undecidedTtlMs;
const SEED_CALL_PREFIX = 'fbd_';

let deferredApprovals = false;
/** Process-wide: pushed by the runtime-settings applier (`fleet_deferred_approvals`), default off. */
export function setFleetDeferredApprovals(enabled: boolean): void { deferredApprovals = enabled; }
export function fleetDeferredApprovalsEnabled(): boolean { return deferredApprovals; }

export type DeferredStatus = 'deferred' | 'deferred_approved' | 'deferred_rejected' | 'deferred_consumed' | 'deferred_expired';
const PUBLIC_STATUS: Record<DeferredStatus, FleetApproval['status']> = {
  deferred: 'pending', deferred_approved: 'approved', deferred_rejected: 'rejected', deferred_consumed: 'executed', deferred_expired: 'expired'
};

export interface FleetApproval {
  id: string; runId: string; tool: string; input: unknown; taskId: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'expired'; createdAt: number; decidedAt: number | null;
}

interface ActionRow {
  id: string; run_id: string; tool: string; input_json: string; input_digest: string;
  status: DeferredStatus; created_at: number; decided_at: number | null;
}

/** Deferred rows of one fleet: bound to a run of that fleet (goal_id = fleet id), same tenant. */
const FLEET_ACTIONS = `SELECT a.id, a.run_id, a.tool, a.input_json, a.input_digest, a.status, a.created_at, a.decided_at
  FROM copilot_pending_actions a JOIN copilot_runs r ON r.id=a.run_id AND r.user_id=a.user_id
  WHERE a.user_id=? AND r.goal_id=?`;

function taskIdOf(inputJson: string): string | null {
  try {
    const value = (JSON.parse(inputJson) as { taskId?: unknown }).taskId;
    return typeof value === 'string' ? value : null;
  } catch { return null; }
}

function toApproval(row: ActionRow): FleetApproval {
  let input: unknown = null;
  try { input = JSON.parse(row.input_json); } catch { /* shown as null */ }
  return { id: row.id, runId: row.run_id, tool: row.tool, input, taskId: taskIdOf(row.input_json), status: PUBLIC_STATUS[row.status],
    createdAt: row.created_at, decidedAt: row.decided_at };
}

function fleetIsActive(db: Database, userId: string, fleetId: string): boolean {
  return !!db.prepare("SELECT 1 FROM fleets WHERE user_id=? AND id=? AND status='active'").get(userId, fleetId);
}

function actionOf(db: Database, userId: string, fleetId: string, actionId: string): ActionRow | undefined {
  return db.prepare(`${FLEET_ACTIONS} AND a.id=? AND a.status IN ('deferred','deferred_approved','deferred_rejected','deferred_consumed','deferred_expired')`)
    .get(userId, fleetId, actionId) as ActionRow | undefined;
}

export function seedCallId(actionId: string): string { return SEED_CALL_PREFIX + actionId.replace(/-/g, ''); }

/** The deferred action a seeded tool call executes, or undefined for any other call. */
export function seededActionId(toolCallId: string | null): string | undefined {
  const hex = toolCallId?.startsWith(SEED_CALL_PREFIX) ? toolCallId.slice(SEED_CALL_PREFIX.length) : '';
  if (!/^[0-9a-f]{32}$/.test(hex)) return undefined;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type DeferOutcome = { actionId: string; created: boolean } | { refused: string };

/** Turn a lead run's uncovered call into a deferred action (or reuse the identical undecided one). Run inside the run's commit. */
export function deferFleetAction(db: Database, userId: string, fleetId: string, runId: string, step: RunStep, now = Date.now()): DeferOutcome {
  if (!step.input_json || inputDigest(step.input_json) !== step.input_digest) return { refused: 'Tool input digest mismatch' };
  const same = db.prepare(`${FLEET_ACTIONS} AND a.status='deferred' AND a.tool=? AND a.input_digest=? LIMIT 1`)
    .get(userId, fleetId, step.tool_name, step.input_digest) as ActionRow | undefined;
  if (same) return { actionId: same.id, created: false };
  const undecided = (db.prepare(`SELECT COUNT(*) AS n FROM (${FLEET_ACTIONS} AND a.status='deferred')`).get(userId, fleetId) as { n: number }).n;
  if (undecided >= MAX_UNDECIDED_PER_FLEET)
    return { refused: `${undecided} calls already wait for the owner's approval; work on other tasks and retry after a decision arrives` };
  const id = randomUUID();
  db.prepare(`INSERT INTO copilot_pending_actions(id,run_id,step_id,tool_call_id,user_id,tool,input_json,input_digest,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'deferred',?,?)`)
    .run(id, runId, step.id, step.tool_call_id, userId, step.tool_name, step.input_json, step.input_digest, now, now);
  return { actionId: id, created: true };
}

/** The tool result the lead sees for a deferred call. */
export function deferredResult(actionId: string): string {
  return JSON.stringify({ deferred: true, actionId,
    message: 'Submitted for the owner\'s approval. Do not call it again; continue with other work. The decision arrives as an approval_decided fleet event, and an approved call runs at the start of that lead run.' });
}

/** A model-initiated call on a task that already has a call waiting for (or approved by) the owner is refused. */
export function deferredTaskGuard(db: Database, userId: string, fleetId: string, toolName: string, raw: unknown): string | undefined {
  if (!DEFERRABLE_TOOLS.has(toolName)) return undefined;
  const taskId = (raw as { taskId?: unknown } | null)?.taskId;
  if (typeof taskId !== 'string') return undefined;
  const open = (db.prepare(`${FLEET_ACTIONS} AND a.status IN ('deferred','deferred_approved')`).all(userId, fleetId) as ActionRow[])
    .find(row => taskIdOf(row.input_json) === taskId);
  return open ? `Task ${taskId} has a ${open.tool} call waiting for the owner (action ${open.id}); wait for the approval_decided event` : undefined;
}

/** Owner decision (Web only). One transaction: CAS, then the wake-up event. */
export function decideFleetApproval(db: Database, userId: string, fleetId: string, actionId: string, approved: boolean, now = Date.now()): FleetApproval {
  const outcome = db.transaction((): FleetApproval | 'expired' => {
    const row = actionOf(db, userId, fleetId, actionId);
    if (!row) throw new AgentError('COPILOT_NOT_FOUND', 'Approval not found');
    if (!fleetIsActive(db, userId, fleetId)) throw new AgentError('FLEET_APPROVAL_STATE', 'The fleet is not active');
    if (row.status !== 'deferred') throw new AgentError('FLEET_APPROVAL_STATE', 'This approval was already decided or has expired');
    // Committed before the refusal, so a stale or tampered call never comes back as decidable.
    if (now - row.created_at > UNDECIDED_TTL_MS || inputDigest(row.input_json) !== row.input_digest) {
      setStatus(db, userId, row.id, 'deferred', 'deferred_expired', now);
      return 'expired';
    }
    if (!setStatus(db, userId, row.id, 'deferred', approved ? 'deferred_approved' : 'deferred_rejected', now))
      throw new AgentError('FLEET_APPROVAL_STATE', 'This approval was already decided');
    new FleetInbox(db, userId).enqueue(fleetId, { kind: 'approval_decided', dedupeKey: `approval:${row.id}`, payload: { actionId: row.id } }, now);
    const fence = (db.prepare('SELECT fence FROM copilot_runs WHERE user_id=? AND id=?').get(userId, row.run_id) as { fence: number } | undefined)?.fence ?? 0;
    traceRunEvent(db, userId, row.run_id, fence, 'approval_decided', { decision: approved ? 'approved' : 'rejected', toolName: row.tool, reason: 'deferred' });
    return toApproval(actionOf(db, userId, fleetId, row.id)!);
  }).immediate();
  if (outcome === 'expired') throw new AgentError('FLEET_APPROVAL_STATE', 'This approval has expired');
  return outcome;
}

function setStatus(db: Database, userId: string, id: string, from: DeferredStatus, to: DeferredStatus, now: number): boolean {
  return db.prepare(`UPDATE copilot_pending_actions SET status=?, updated_at=?${to === 'deferred_approved' || to === 'deferred_rejected' ? ', decided_at=?' : ''}
      WHERE user_id=? AND id=? AND status=?`)
    .run(...(to === 'deferred_approved' || to === 'deferred_rejected' ? [to, now, now] : [to, now]), userId, id, from).changes > 0;
}

/** Owner-visible list: everything still open, plus the latest settled ones. */
export function listFleetApprovals(db: Database, userId: string, fleetId: string, limit = 20): FleetApproval[] {
  const rows = db.prepare(`${FLEET_ACTIONS} AND a.status IN ('deferred','deferred_approved','deferred_rejected','deferred_consumed','deferred_expired')
      ORDER BY CASE a.status WHEN 'deferred' THEN 0 WHEN 'deferred_approved' THEN 1 ELSE 2 END, a.created_at DESC LIMIT ?`)
    .all(userId, fleetId, limit) as ActionRow[];
  return rows.map(toApproval);
}

/** Undecided/unexecuted calls for the lead's context (descriptive state). */
export function openFleetApprovals(db: Database, userId: string, fleetId: string): FleetApproval[] {
  return (db.prepare(`${FLEET_ACTIONS} AND a.status IN ('deferred','deferred_approved') ORDER BY a.created_at`).all(userId, fleetId) as ActionRow[]).map(toApproval);
}

/** TTLs: undecided after 24 h, approved-but-not-started after 15 min. Idempotent; run by the fleet sweep. */
export function expireStaleFleetApprovals(db: Database, userId: string, fleetId: string, now = Date.now()): number {
  return db.prepare(`UPDATE copilot_pending_actions SET status='deferred_expired', updated_at=?
      WHERE user_id=? AND id IN (SELECT a.id FROM copilot_pending_actions a JOIN copilot_runs r ON r.id=a.run_id AND r.user_id=a.user_id
        WHERE a.user_id=? AND r.goal_id=? AND ((a.status='deferred' AND a.created_at<?) OR (a.status='deferred_approved' AND a.decided_at<?)))`)
    .run(now, userId, userId, fleetId, now - UNDECIDED_TTL_MS, now - APPROVED_EXECUTE_WINDOW_MS).changes;
}

/** A fleet that leaves 'active' (any pause reason) drops every open call: nothing runs after the owner stopped it. */
export function expireOpenFleetApprovals(db: Database, userId: string, fleetId: string, now = Date.now()): number {
  return db.prepare(`UPDATE copilot_pending_actions SET status='deferred_expired', updated_at=?
      WHERE user_id=? AND id IN (SELECT a.id FROM copilot_pending_actions a JOIN copilot_runs r ON r.id=a.run_id AND r.user_id=a.user_id
        WHERE a.user_id=? AND r.goal_id=? AND a.status IN ('deferred','deferred_approved'))`)
    .run(now, userId, userId, fleetId).changes;
}

/** Approved calls the next lead run should execute first. Call after expireStaleFleetApprovals in the pump transaction. */
export function approvedFleetActions(db: Database, userId: string, fleetId: string): ActionRow[] {
  return (db.prepare(`${FLEET_ACTIONS} AND a.status='deferred_approved' ORDER BY a.decided_at, a.created_at`).all(userId, fleetId) as ActionRow[])
    .filter(row => inputDigest(row.input_json) === row.input_digest);
}

/** Seed one approved call as the first tool step(s) of the lead run just admitted (same transaction as the admission). */
export function seedApprovedActions(db: Database, userId: string, ledger: CopilotRunLedger, runId: string, rows: readonly ActionRow[], now = Date.now()): void {
  for (const row of rows) {
    const toolCallId = seedCallId(row.id);
    const step = ledger.addStep(runId, { kind: 'tool', toolCallId, toolName: row.tool, inputJson: row.input_json, effect: 'write' });
    ledger.append(runId, { role: 'assistant', kind: 'tool_call', content: row.tool, toolName: row.tool, toolInputJson: row.input_json, toolCallId }, step.id);
    db.prepare(`INSERT INTO copilot_pending_actions(id,run_id,step_id,tool_call_id,user_id,tool,input_json,input_digest,status,created_at,decided_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,'approved',?,?,?)`)
      .run(randomUUID(), runId, step.id, toolCallId, userId, row.tool, row.input_json, row.input_digest, now, row.decided_at ?? now, now);
  }
}

/**
 * Whether a seeded step may still run: its deferred action is approved,
 * within the execute window, for an active fleet, and the same call.
 * `consume` additionally marks it consumed (call inside the step-start commit).
 */
export function seededApprovalUsable(db: Database, userId: string, fleetId: string, step: RunStep, consume: boolean, now = Date.now()): boolean {
  const actionId = seededActionId(step.tool_call_id);
  if (!actionId) return false;
  const row = actionOf(db, userId, fleetId, actionId);
  if (!row || row.status !== 'deferred_approved' || (row.decided_at ?? 0) < now - APPROVED_EXECUTE_WINDOW_MS) return false;
  if (row.tool !== step.tool_name || row.input_json !== step.input_json || row.input_digest !== step.input_digest || inputDigest(row.input_json) !== row.input_digest) return false;
  if (!fleetIsActive(db, userId, fleetId)) return false;
  return consume ? setStatus(db, userId, row.id, 'deferred_approved', 'deferred_consumed', now) : true;
}

/** The lead-run event line for one approval_decided event, from the action row (never from the event payload). */
export function approvalEventLine(db: Database, userId: string, fleetId: string, actionId: unknown, seeded: ReadonlySet<string>): string {
  const row = typeof actionId === 'string' ? actionOf(db, userId, fleetId, actionId) : undefined;
  if (!row) return '[owner] An approval decision arrived for a call that no longer exists.';
  const task = taskIdOf(row.input_json);
  const what = `your deferred ${row.tool} call (action ${row.id}${task ? `, task ${task}` : ''})`;
  if (seeded.has(row.id)) return `[owner] The owner approved ${what}; it runs as the first step of this run. Read its result before acting on that task.`;
  switch (row.status) {
    case 'deferred_rejected': return `[owner] The owner rejected ${what}. Do not repeat it unless the owner asks.`;
    case 'deferred_expired': return `[owner] ${what} expired before it could run. Request it again only if it is still needed.`;
    case 'deferred_consumed': return `[owner] ${what} already ran.`;
    default: return `[owner] ${what} is still waiting for the owner.`;
  }
}
