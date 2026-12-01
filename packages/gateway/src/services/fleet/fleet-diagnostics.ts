import type { Database } from '../../db/types.js';
import { parseAcceptance, parseDependencies, parseFileScope, parseTaskReport, FleetStore, type FleetTaskRow } from './fleet-store.js';
import { summarizeReport } from './fleet-report.js';
import { receiptCoversContract } from './fleet-evidence.js';
import { FLEET_LIMITS, FLEET_LIMIT_PROVENANCE } from './fleet-defaults.js';
import { openFleetApprovals } from './fleet-approvals.js';
import { FleetInbox } from './fleet-inbox.js';
import { sweepTimings } from './fleet-metrics.js';
import { scopeKind, loadScope } from '../execution/store.js';

/**
 * "Why is this fleet like this?" in one bounded read
 * (docs/2026-11-30-fleet-hardening-plan.md Phase 0).
 *
 * Composed only from rows plus in-process sweep timings: no git, no transcripts,
 * no model calls. The point is to make the fleet's state and its own cost
 * visible, so tuning a constant is a decision instead of a guess. Every limit is
 * reported with where it came from (`provenance`).
 */

const TASK_LIMIT = 100;
const RUN_LIMIT = 10;
const JOURNAL_LIMIT = 8;
const JOURNAL_CHARS = 200;

export interface FleetTaskDiagnostic {
  id: string; seq: number; status: string;
  dispatchStatus: string | null; dispatchedSessionId: string | null; memberId: string | null;
  hold: boolean;
  /** Attempts used out of the budget, and why the platform parked the task (0168). */
  attempts: number; maxAttempts: number; blockedReason: string | null; dependsOn: number;
  acceptance: number;
  fileScope: number;
  verifyCommand: boolean;
  verifyExitCode: number | null;
  /** `none` = never verified; `stale` = receipt predates the current contract (0167). */
  evidence: 'none' | 'stale' | 'fresh';
  /** The member's own last claim, summarised (untrusted). */
  report: { acceptance: string; failedChecks: number; open: boolean } | null;
  isolatedWorktree: boolean;
  updatedAt: number;
}

export interface FleetRunDiagnostic {
  id: string; status: string; stopReason: string | null; steps: number;
  createdAt: number; completedAt: number | null; durationMs: number | null;
}

function evidenceOf(task: FleetTaskRow): FleetTaskDiagnostic['evidence'] {
  if (task.verified_at === null) return 'none';
  return receiptCoversContract(task) ? 'fresh' : 'stale';
}

function clip(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : value;
}

export function fleetDiagnostics(db: Database, userId: string, fleetId: string, now = Date.now()) {
  const store = new FleetStore(db, userId);
  const fleet = store.getFleet(fleetId);
  if (!fleet) return undefined;
  const tasks = store.listTasks(fleetId);

  const byStatus: Record<string, number> = {};
  const byDispatch: Record<string, number> = {};
  for (const task of tasks) {
    byStatus[task.status] = (byStatus[task.status] ?? 0) + 1;
    const dispatch = task.dispatch_status ?? 'none';
    byDispatch[dispatch] = (byDispatch[dispatch] ?? 0) + 1;
  }
  const evidence = { fresh: 0, stale: 0, none: 0 };
  for (const task of tasks) evidence[evidenceOf(task)] += 1;

  // Hoisted: one read for the scope, then per-task work only from the row.
  const scopeRecord = loadScope(db, userId, fleetId);
  const taskRows: FleetTaskDiagnostic[] = tasks.slice(0, TASK_LIMIT).map(task => ({
      id: task.id, seq: task.seq, status: task.status,
      dispatchStatus: task.dispatch_status, dispatchedSessionId: task.dispatched_session_id, memberId: task.member_id,
      hold: task.hold_question !== null,
      attempts: task.attempts, maxAttempts: task.max_attempts, blockedReason: task.blocked_reason,
      dependsOn: parseDependencies(task).length,
      acceptance: parseAcceptance(task.acceptance_json).length,
      fileScope: parseFileScope(task.file_scope_json).length,
      verifyCommand: task.verify_command !== null,
      verifyExitCode: task.verify_exit_code,
      evidence: evidenceOf(task),
      report: summarizeReport(parseTaskReport(task)),
      // Cheaper than a git call: the row tells us whether the task was ever dispatched,
      // and the scope tells us whether this fleet works in worktrees at all.
      isolatedWorktree: scopeRecord?.workspace_kind === 'worktree' && task.dispatch_status !== null,
      updatedAt: task.updated_at
    }));

  const runs = (db.prepare(`SELECT id, status, stop_reason, steps, created_at, completed_at FROM copilot_runs
      WHERE user_id=? AND goal_id=? ORDER BY created_at DESC LIMIT ?`).all(userId, fleetId, RUN_LIMIT) as Array<{
      id: string; status: string; stop_reason: string | null; steps: number; created_at: number; completed_at: number | null;
    }>).map(run => ({
      id: run.id, status: run.status, stopReason: run.stop_reason, steps: run.steps,
      createdAt: run.created_at, completedAt: run.completed_at,
      durationMs: run.completed_at !== null ? run.completed_at - run.created_at : null
    }));

  const journal = store.recentJournal(fleetId, JOURNAL_LIMIT).map(entry => ({
    at: entry.created_at, runId: entry.run_id, taskId: entry.task_id, note: clip(entry.note, JOURNAL_CHARS)
  }));

  const approval = store.activeApproval(fleetId);
  return {
    fleetId,
    generatedAt: now,
    scope: { kind: scopeKind(db, userId, fleetId) ?? null, workspaceKind: fleet.workspace_kind, branch: fleet.workspace_branch },
    status: {
      status: fleet.status, pausedReason: fleet.paused_reason, idleLeadRuns: fleet.idle_lead_runs,
      leadActive: store.hasActiveGoalRun(fleetId) || store.hasActiveRun(fleet.conversation_id),
      pendingEvents: new FleetInbox(db, userId).countPending(fleetId),
      openApprovals: openFleetApprovals(db, userId, fleetId).length,
      approvedAwaiting: store.activeApproval(fleetId) !== null
    },
    tasks: { total: tasks.length, byStatus, byDispatch, evidence, rows: taskRows, truncated: tasks.length > taskRows.length },
    runs,
    journal,
    /** Effective governance constants and where they came from. */
    limits: Object.fromEntries(Object.entries(FLEET_LIMITS).map(([key, value]) =>
      [key, { value, provenance: FLEET_LIMIT_PROVENANCE[key as keyof typeof FLEET_LIMITS] }])),
    sweep: sweepTimings(db),
    runtime: { pendingApproval: approval }
  };
}

export type FleetDiagnostics = NonNullable<ReturnType<typeof fleetDiagnostics>>;