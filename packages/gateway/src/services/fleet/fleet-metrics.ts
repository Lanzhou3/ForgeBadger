import type { Database } from '../../db/types.js';

/**
 * In-process timing for the fleet sweep (docs/2026-11-30-fleet-hardening-plan.md Phase 0).
 *
 * The sweep is the only periodic work the fleet does, and its cost grows with
 * tasks × git calls. Without a measurement nobody can tell whether a change made
 * it slower — so phases are timed and kept in a bounded ring buffer, keyed per
 * database (tests create many short-lived databases and must not share numbers).
 *
 * Deliberately not persisted: these are operational readings, not history.
 */

export const MANUAL_PHASES = ['dispatches', 'reviews', 'approvals', 'pump'] as const;
export type SweepPhase = (typeof MANUAL_PHASES)[number] | 'total';

const WINDOW = 200;

export interface PhaseTiming {
  count: number;
  p50: number;
  p95: number;
  max: number;
  lastAt: number;
}

interface Metrics {
  samples: Map<SweepPhase, number[]>;
  lastSweepAt: number;
}

const store = new WeakMap<Database, Metrics>();

function metricsOf(db: Database): Metrics {
  let metrics = store.get(db);
  if (!metrics) { metrics = { samples: new Map(), lastSweepAt: 0 }; store.set(db, metrics); }
  return metrics;
}

/** Record one phase duration in milliseconds. Negative values are ignored (clock skew). */
export function recordSweepPhase(db: Database, phase: SweepPhase, durationMs: number, now = Date.now()): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  const metrics = metricsOf(db);
  let list = metrics.samples.get(phase);
  if (!list) { list = []; metrics.samples.set(phase, list); }
  list.push(durationMs);
  if (list.length > WINDOW) list.shift();
  if (phase === 'total') metrics.lastSweepAt = now;
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return Math.round(sorted[index]! * 10) / 10;
}

/** Per-phase readings; empty object before the first pass. */
export function sweepTimings(db: Database): { lastSweepAt: number | null; phases: Partial<Record<SweepPhase, PhaseTiming>> } {
  const metrics = metricsOf(db);
  const phases: Partial<Record<SweepPhase, PhaseTiming>> = {};
  for (const [phase, samples] of metrics.samples) {
    if (!samples.length) continue;
    const sorted = [...samples].sort((left, right) => left - right);
    phases[phase] = {
      count: samples.length,
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      max: Math.round(sorted[sorted.length - 1]! * 10) / 10,
      lastAt: metrics.lastSweepAt
    };
  }
  return { lastSweepAt: metrics.lastSweepAt || null, phases };
}

/** Test seam: forget everything recorded for this database. */
export function resetSweepTimings(db: Database): void {
  store.delete(db);
}