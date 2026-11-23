import { randomUUID } from 'node:crypto';
import type { Database } from '../../db/types.js';
import { AgentError } from './types.js';

/**
 * The inbox of a plain Copilot conversation (migration 0159): every non-owner
 * wake-up reason is a row in copilot_events, deduplicated per conversation by
 * `dedupe_key` (INSERT … ON CONFLICT DO NOTHING). The table is the source of
 * truth: a worker that restarts resumes from these rows alone. Fleets keep
 * their own inbox (fleet_events); this one follows the same lifecycle:
 *
 * pending → claimed (with the run id, atomically with the run admission) →
 * done (run completed) | pending again (run failed/stopped, attempt_count+1)
 * | failed (MAX_EVENT_ATTEMPTS reached, or the conversation stopped being
 * eligible). All statements are parameterized and tenant scoped by user_id.
 */

export const CONVERSATION_EVENT_KINDS = ['timer_due', 'dispatch_settled'] as const;
export type ConversationEventKind = (typeof CONVERSATION_EVENT_KINDS)[number];
export type ConversationEventStatus = 'pending' | 'claimed' | 'done' | 'failed';

export const MAX_EVENT_ATTEMPTS = 3;
export const EVENT_BATCH_SIZE = 20;
const MAX_DEDUPE_KEY = 300;
const MAX_PAYLOAD_BYTES = 16 * 1024;
const RETAIN_PROCESSED_MS = 14 * 24 * 60 * 60_000;
const PRUNE_BATCH = 500;

export interface ConversationEventRow {
  id: string; user_id: string; conversation_id: string; kind: ConversationEventKind; dedupe_key: string;
  payload_json: string; status: ConversationEventStatus; run_id: string | null; attempt_count: number;
  created_at: number; claimed_at: number | null; processed_at: number | null;
}

export interface ConversationEventInput {
  kind: ConversationEventKind;
  dedupeKey: string;
  payload?: Record<string, unknown> | undefined;
}

export function parseConversationEventPayload(row: ConversationEventRow): Record<string, unknown> {
  try {
    const value = JSON.parse(row.payload_json) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

/**
 * Why a conversation may not be woken, or undefined when it may. Only plain
 * owner conversations take events: fleet conversations have their own inbox,
 * an unsettled goal drives its conversation itself, and channel conversations
 * never run without a channel message.
 */
export function conversationInboxBlocker(db: Database, userId: string, conversationId: string): string | undefined {
  const conversation = db.prepare('SELECT status, channel_owned FROM copilot_conversations WHERE user_id=? AND id=?')
    .get(userId, conversationId) as { status: string; channel_owned: number } | undefined;
  if (!conversation || conversation.status === 'deleted') return 'conversation_missing';
  if (conversation.channel_owned === 1) return 'channel_conversation';
  if (db.prepare('SELECT 1 FROM fleets WHERE user_id=? AND conversation_id=? LIMIT 1').get(userId, conversationId)) return 'fleet_conversation';
  if (db.prepare("SELECT 1 FROM copilot_goals WHERE user_id=? AND conversation_id=? AND status NOT IN ('completed','cancelled') LIMIT 1")
    .get(userId, conversationId)) return 'goal_conversation';
  return undefined;
}

export class ConversationInbox {
  constructor(private db: Database, private userId: string) {}

  /** True when a new row was written; a duplicate key, a foreign or an ineligible conversation writes nothing. */
  enqueue(conversationId: string, input: ConversationEventInput, now = Date.now()): boolean {
    if (!(CONVERSATION_EVENT_KINDS as readonly string[]).includes(input.kind)) throw new AgentError('COPILOT_EVENT_INVALID', `Unknown event kind: ${input.kind}`);
    if (!input.dedupeKey || input.dedupeKey.length > MAX_DEDUPE_KEY) throw new AgentError('COPILOT_EVENT_INVALID', 'Invalid event dedupe key');
    const payload = JSON.stringify(input.payload ?? {});
    if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) throw new AgentError('COPILOT_EVENT_INVALID', 'Event payload is too large');
    if (conversationInboxBlocker(this.db, this.userId, conversationId)) return false;
    return this.db.prepare(`INSERT INTO copilot_events(id,user_id,conversation_id,kind,dedupe_key,payload_json,status,attempt_count,created_at)
        VALUES(?,?,?,?,?,?,'pending',0,?) ON CONFLICT(user_id,conversation_id,dedupe_key) DO NOTHING`)
      .run(randomUUID(), this.userId, conversationId, input.kind, input.dedupeKey, payload, now).changes > 0;
  }

  /** Conversations of this tenant with pending events, oldest first. */
  pendingConversations(limit = 100): string[] {
    return (this.db.prepare(`SELECT conversation_id FROM copilot_events WHERE user_id=? AND status='pending'
        GROUP BY conversation_id ORDER BY min(created_at), conversation_id LIMIT ?`).all(this.userId, limit) as Array<{ conversation_id: string }>)
      .map(row => row.conversation_id);
  }

  list(conversationId: string, status: ConversationEventStatus): ConversationEventRow[] {
    return this.db.prepare('SELECT * FROM copilot_events WHERE user_id=? AND conversation_id=? AND status=? ORDER BY created_at, rowid')
      .all(this.userId, conversationId, status) as ConversationEventRow[];
  }

  hasClaimed(conversationId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM copilot_events WHERE user_id=? AND conversation_id=? AND status='claimed' LIMIT 1").get(this.userId, conversationId);
  }

  /** Pending events whose retry delay (retryDelayMs × attempt_count since the last attempt) has elapsed, oldest first. */
  claimable(conversationId: string, now: number, retryDelayMs: number, limit = EVENT_BATCH_SIZE): ConversationEventRow[] {
    return this.db.prepare(`SELECT * FROM copilot_events WHERE user_id=? AND conversation_id=? AND status='pending'
        AND (attempt_count=0 OR claimed_at IS NULL OR claimed_at + attempt_count * ? <= ?)
      ORDER BY created_at, rowid LIMIT ?`).all(this.userId, conversationId, retryDelayMs, now, limit) as ConversationEventRow[];
  }

  /** Caller holds the transaction that also admitted the run. */
  markClaimed(eventIds: readonly string[], runId: string, now: number): void {
    const statement = this.db.prepare("UPDATE copilot_events SET status='claimed', run_id=?, claimed_at=? WHERE user_id=? AND id=? AND status='pending'");
    for (const id of eventIds) statement.run(runId, now, this.userId, id);
  }

  forRun(runId: string): ConversationEventRow[] {
    return this.db.prepare("SELECT * FROM copilot_events WHERE user_id=? AND run_id=? AND status='claimed' ORDER BY created_at, rowid")
      .all(this.userId, runId) as ConversationEventRow[];
  }

  /** Distinct runs that still hold claimed events. */
  claimedRuns(): string[] {
    return (this.db.prepare("SELECT DISTINCT run_id FROM copilot_events WHERE user_id=? AND status='claimed' AND run_id IS NOT NULL")
      .all(this.userId) as Array<{ run_id: string }>).map(row => row.run_id);
  }

  complete(runId: string, now: number): number {
    return this.db.prepare("UPDATE copilot_events SET status='done', processed_at=? WHERE user_id=? AND run_id=? AND status='claimed'")
      .run(now, this.userId, runId).changes;
  }

  /** Return the run's events to pending; a counted release adds an attempt and gives up at MAX_EVENT_ATTEMPTS. Returns the exhausted rows. */
  release(runId: string, now: number, counted: boolean): ConversationEventRow[] {
    return this.db.transaction(() => {
      const claimed = this.forRun(runId);
      if (!counted) {
        this.db.prepare("UPDATE copilot_events SET status='pending', run_id=NULL WHERE user_id=? AND run_id=? AND status='claimed'").run(this.userId, runId);
        return [];
      }
      return this.countAttempt(claimed.map(event => event.id), now);
    })();
  }

  /** One failed attempt for each pending/claimed event; returns the events that reached the attempt cap. */
  countAttempt(eventIds: readonly string[], now: number): ConversationEventRow[] {
    const update = this.db.prepare(`UPDATE copilot_events SET attempt_count=attempt_count+1,
        status=CASE WHEN attempt_count+1 >= ? THEN 'failed' ELSE 'pending' END,
        run_id=CASE WHEN attempt_count+1 >= ? THEN run_id ELSE NULL END,
        claimed_at=?,
        processed_at=CASE WHEN attempt_count+1 >= ? THEN ? ELSE processed_at END
      WHERE user_id=? AND id=? AND status IN ('pending','claimed')`);
    const read = this.db.prepare('SELECT * FROM copilot_events WHERE user_id=? AND id=?');
    const exhausted: ConversationEventRow[] = [];
    for (const id of eventIds) {
      update.run(MAX_EVENT_ATTEMPTS, MAX_EVENT_ATTEMPTS, now, MAX_EVENT_ATTEMPTS, now, this.userId, id);
      const row = read.get(this.userId, id) as ConversationEventRow | undefined;
      if (row?.status === 'failed') exhausted.push(row);
    }
    return exhausted;
  }

  /** The conversation can no longer be woken: its pending events end as failed. */
  abandon(conversationId: string, now: number): number {
    return this.db.prepare("UPDATE copilot_events SET status='failed', processed_at=? WHERE user_id=? AND conversation_id=? AND status='pending'")
      .run(now, this.userId, conversationId).changes;
  }

  /** Drop done/failed events older than the retention window, a bounded batch per call. */
  prune(now: number): number {
    return this.db.prepare(`DELETE FROM copilot_events WHERE id IN (SELECT id FROM copilot_events WHERE user_id=? AND status IN ('done','failed')
        AND COALESCE(processed_at, created_at) < ? LIMIT ?)`).run(this.userId, now - RETAIN_PROCESSED_MS, PRUNE_BATCH).changes;
  }
}

// --- Wake-up seam ----------------------------------------------------------

/** Called after a new event row exists; the worker defers the pump (never runs inside the caller's transaction). */
export type ConversationWaker = (userId: string, conversationId: string) => void;
const wakers = new WeakMap<Database, Set<ConversationWaker>>();

export function registerConversationWaker(db: Database, waker: ConversationWaker): () => void {
  let set = wakers.get(db);
  if (!set) { set = new Set(); wakers.set(db, set); }
  set.add(waker);
  return () => { wakers.get(db)?.delete(waker); };
}

export function wakeConversation(db: Database, userId: string, conversationId: string): void {
  for (const waker of wakers.get(db) ?? []) {
    try { waker(userId, conversationId); } catch { /* a waker never breaks the producer */ }
  }
}

/** Insert one event and wake the worker when it is new. */
export function enqueueConversationEvent(db: Database, userId: string, conversationId: string, input: ConversationEventInput): boolean {
  const inserted = new ConversationInbox(db, userId).enqueue(conversationId, input);
  if (inserted) wakeConversation(db, userId, conversationId);
  return inserted;
}

// --- Settings ----------------------------------------------------------------

/** Process-wide: pushed by the runtime-settings applier (`copilot_dispatch_review`), default off. */
let dispatchReview = false;

export function setDispatchReviewEnabled(enabled: boolean): void {
  dispatchReview = enabled;
}

export function dispatchReviewEnabled(): boolean {
  return dispatchReview;
}
