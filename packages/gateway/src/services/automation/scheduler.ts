/**
 * Automation scheduler — the 60s tick that dispatches due automations.
 *
 * One in-process interval drives all users. Each due automation is claimed via
 * its run slot (unique index) so overlapping ticks / processes are idempotent.
 * The timer is `.unref()`d so it never keeps the process alive in tests, and
 * the whole tick is wrapped so a single automation's failure never aborts the
 * rest.
 */
import type { AgentStackDeps } from "../agent/agent-stack.js";
import { AutomationRepository, type Automation } from "./automation-repository.js";
import { nextFireAfter, slotKey } from "./schedule-parser.js";
import { attemptCopilotRun, isActiveCopilotRun, runAutomationTurn, settleAutomationAttempt } from "./runner.js";
import { AgentError } from "../agent/types.js";

const TICK_MS = 60_000;
const DEFAULT_LEASE_MS = 10 * 60_000;

export interface AutomationScheduler {
  stop(): void;
}

export function startAutomationScheduler(deps: AgentStackDeps, options?: { tickMs?: number; leaseMs?: number }): AutomationScheduler {
  const tickMs = options?.tickMs ?? TICK_MS;
  const leaseMs = options?.leaseMs ?? DEFAULT_LEASE_MS;

  const timer = setInterval(() => {
    void runAutomationSchedulerTick(deps, new Date(), leaseMs).catch(() => undefined);
  }, tickMs);
  timer.unref?.();

  return {
    stop() {
      clearInterval(timer);
    }
  };
}

/**
 * One scheduler pass, rows first (the run table is the automation inbox):
 * 1) settle attempts whose runner was lost (claim expired), 2) start due
 * retries, 3) claim newly due slots. Each automation runs in its own Copilot
 * conversation, so automations of one user run side by side; one automation
 * never has two unsettled runs.
 */
export async function runAutomationSchedulerTick(deps: AgentStackDeps, now: Date, leaseMs = DEFAULT_LEASE_MS): Promise<void> {
  recoverStaleRuns(deps, now, leaseMs);
  const work = [
    ...listDueRetries(deps, now).map((row) => dispatchRetry(deps, row, now, leaseMs)),
    ...listDueAutomations(deps, now).map((automation) => dispatchDue(deps, automation, now, leaseMs))
  ];
  await Promise.allSettled(work);
}

interface RunRef { id: string; user_id: string; automation_id: string }

/** Claimed/running attempts whose claim expired: the runner died or never started. */
function recoverStaleRuns(deps: AgentStackDeps, now: Date, leaseMs: number): void {
  const rows = deps.db.prepare(`SELECT id, user_id, automation_id FROM copilot_automation_runs
    WHERE status IN ('claimed', 'running') AND claim_expires_at IS NOT NULL AND claim_expires_at <= ?
    ORDER BY claim_expires_at LIMIT 100`).all(now.getTime()) as RunRef[];
  for (const row of rows) {
    try {
      const repo = new AutomationRepository(deps.db, row.user_id, deps.masterKey);
      const automation = repo.get(row.automation_id);
      const run = repo.getRun(row.id);
      if (!automation || !run) continue;
      const copilot = attemptCopilotRun(deps.db, row.user_id, run);
      // Still executing (the Copilot recovery sweep owns it): keep the claim instead of retrying.
      if (copilot && isActiveCopilotRun(copilot.status)) { repo.extendClaim(run.id, new Date(now.getTime() + leaseMs)); continue; }
      settleAutomationAttempt(deps, automation, run,
        copilot ? undefined : new AgentError("AUTOMATION_LEASE_EXPIRED", "Run lease expired before completion"), now);
    } catch {
      // One damaged row must not stop recovery of the others.
    }
  }
}

function listDueRetries(deps: AgentStackDeps, now: Date): RunRef[] {
  return deps.db.prepare(`SELECT id, user_id, automation_id FROM copilot_automation_runs
    WHERE status = 'pending' AND not_before <= ? ORDER BY not_before LIMIT 100`).all(now.getTime()) as RunRef[];
}

async function dispatchRetry(deps: AgentStackDeps, row: RunRef, now: Date, leaseMs: number): Promise<void> {
  try {
    const repo = new AutomationRepository(deps.db, row.user_id, deps.masterKey);
    const automation = repo.get(row.automation_id);
    const pending = repo.getRun(row.id);
    if (!automation || !pending) return;
    // A paused automation stops its scheduled retries; a manual run retries regardless.
    if (pending.triggerKind === "schedule" && automation.status !== "enabled") {
      repo.cancelRun(row.id, "AUTOMATION_NOT_ENABLED", "Automation was paused before the retry");
      return;
    }
    const run = repo.claimRetry(row.id, now, leaseMs);
    if (!run) return; // another tick took it
    await runAutomationTurn(deps, automation, run, leaseMs);
  } catch {
    // A malformed run must not abort the tick for other automations.
  }
}

async function dispatchDue(deps: AgentStackDeps, automation: Automation, now: Date, leaseMs: number): Promise<void> {
  try {
    const repo = new AutomationRepository(deps.db, automation.userId, deps.masterKey);
    // An unsettled run (running, or a pending retry) keeps the schedule where
    // it is: the next tick after it settles fires the due slot once.
    if (repo.hasActiveRun(automation.id, now)) return;
    const due = automation.nextRunAt ?? now;
    const slot = slotKey(automation.scheduleKind, automation.scheduleExpression, due);
    const run = repo.claimSlot({ automation, scheduledSlot: slot, triggerKind: "schedule", now, leaseMs });
    if (!run) return; // already claimed by another tick/process

    // Advance to the next fire before running; the slot row itself carries
    // retries and crash recovery, so the slot is never re-claimed.
    const next = nextFireAfter(automation.scheduleKind, automation.scheduleExpression, automation.timezone, due);
    repo.advanceSchedule(automation.id, due, next ?? null);

    await runAutomationTurn(deps, automation, run, leaseMs);
  } catch {
    // A malformed automation must not abort the tick for other automations.
  }
}

/** Due automations across all users, grouped by (user, next_run_at). */
function listDueAutomations(deps: AgentStackDeps, now: Date): Automation[] {
  const rows = deps.db.prepare(`
    SELECT * FROM copilot_automations
    WHERE status = 'enabled' AND next_run_at IS NOT NULL AND next_run_at <= ?
    ORDER BY next_run_at ASC
  `).all(now.getTime()) as Array<{
    id: string;
    user_id: string;
    name: string;
    status: string;
    scope_type: string;
    scope_policy: string;
    prompt: string;
    schedule_kind: string;
    schedule_expression: string;
    timezone: string;
    delivery_plan: string;
    authority_snapshot: string;
    revision: number;
    next_run_at: number | null;
    last_run_at: number | null;
    created_at: number;
    updated_at: number;
  }>;

  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    name: row.name,
    status: row.status as Automation["status"],
    scopeType: row.scope_type as Automation["scopeType"],
    scopePolicy: row.scope_policy,
    prompt: row.prompt,
    scheduleKind: row.schedule_kind as Automation["scheduleKind"],
    scheduleExpression: row.schedule_expression,
    timezone: row.timezone,
    deliveryPlan: row.delivery_plan,
    authoritySnapshot: row.authority_snapshot,
    revision: row.revision,
    nextRunAt: row.next_run_at !== null ? new Date(row.next_run_at) : null,
    lastRunAt: row.last_run_at !== null ? new Date(row.last_run_at) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at)
  }));
}
