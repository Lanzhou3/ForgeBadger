/**
 * Fleet governance constants, in one place, with provenance
 * (docs/2026-11-30-fleet-hardening-plan.md Phase 0).
 *
 * Every one of these gates behaviour: how often the flagship may start, when a
 * fleet pauses itself, how many calls may wait for the owner, how long a wake-up
 * may be retried. Until now they were literals scattered across
 * worker/inbox/approvals/dispatch, so nobody could answer "why 30?" without
 * grepping. `provisional` means exactly that: picked by judgement, not measured.
 * Flip a value to `measured` only together with the run that justified it
 * (ShellBench 2611.32946: cost per attempt varies ~6x, so defaults are the wrong
 * place to guess).
 */

export type Provenance = 'provisional' | 'measured';

export const FLEET_LIMITS = {
  /** Lead runs in the guard window before the fleet pauses itself. */
  leadRunsPerHour: 30,
  /** Consecutive completed lead runs that changed nothing before pausing. */
  noProgressRunLimit: 6,
  /** Attempts per inbox event before it is given up on. */
  maxEventAttempts: 3,
  /** Backoff unit for a returned event: delay × attempt. */
  retryDelayMs: 15_000,
  /** Periodic recovery/scheduling pass. */
  sweepIntervalMs: 5_000,
  /** Calls waiting for the owner per fleet (deferred approvals). */
  maxUndecidedApprovals: 3,
  /** Undecided approval expiry. */
  undecidedTtlMs: 24 * 60 * 60_000,
  /** An approved call must start within this window or it expires. */
  approvedExecuteWindowMs: 15 * 60_000,
  /** Files named in a concurrent-integration notice. */
  maxConcurrentFiles: 20,
  /** Pending one-shot timers per fleet. */
  maxPendingTimers: 20,
  /** A sweep slower than this is logged once (no per-run noise). */
  slowSweepMs: 250,
  /** How long the periodic pass may reuse a worktree/review-directory reading. */
  sweepCacheTtlMs: 5_000
} as const;

export type FleetLimit = keyof typeof FLEET_LIMITS;

/** Why each number is what it is. `measured` requires a run that justified it. */
export const FLEET_LIMIT_PROVENANCE: Record<FleetLimit, Provenance> = {
  leadRunsPerHour: 'provisional',
  noProgressRunLimit: 'provisional',
  maxEventAttempts: 'provisional',
  retryDelayMs: 'provisional',
  sweepIntervalMs: 'provisional',
  maxUndecidedApprovals: 'provisional',
  undecidedTtlMs: 'provisional',
  approvedExecuteWindowMs: 'provisional',
  maxConcurrentFiles: 'provisional',
  maxPendingTimers: 'provisional',
  slowSweepMs: 'provisional',
  sweepCacheTtlMs: 'provisional'
};