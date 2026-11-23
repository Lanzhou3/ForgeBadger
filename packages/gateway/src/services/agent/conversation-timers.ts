import { randomUUID } from 'node:crypto';
import type { Database } from '../../db/types.js';
import { AgentError } from './types.js';
import { redactAgentText } from './redaction.js';
import { ConversationInbox, conversationInboxBlocker, wakeConversation } from './conversation-inbox.js';

/**
 * One-shot follow-ups a Copilot run sets for its own conversation
 * (migration 0159). No recurring schedules (automations own those). A due
 * timer fires once: it turns `fired` and enqueues `timer_due`
 * (key `timer:<id>`) in the same transaction.
 */

export const MAX_PENDING_PER_CONVERSATION = 5;
export const MAX_PENDING_PER_USER = 20;
export const MIN_FOLLOWUP_MINUTES = 1;
export const MAX_FOLLOWUP_MINUTES = 1440;
export const MAX_FOLLOWUP_NOTE = 1000;

export interface ConversationTimerRow {
  id: string; user_id: string; conversation_id: string; due_at: number; note: string;
  status: 'pending' | 'fired' | 'cancelled'; created_by_run_id: string | null; created_at: number; fired_at: number | null;
}

function invalid(message: string): AgentError {
  return new AgentError('COPILOT_FOLLOWUP_INVALID', message);
}

export class ConversationTimers {
  constructor(private db: Database, private userId: string) {}

  set(conversationId: string, input: { minutes: number; note: string; runId?: string | undefined }, now = Date.now()): ConversationTimerRow {
    if (!Number.isInteger(input.minutes) || input.minutes < MIN_FOLLOWUP_MINUTES || input.minutes > MAX_FOLLOWUP_MINUTES)
      throw invalid(`minutes must be an integer from ${MIN_FOLLOWUP_MINUTES} to ${MAX_FOLLOWUP_MINUTES}`);
    const note = redactAgentText(input.note.trim());
    if (!note || Array.from(note).length > MAX_FOLLOWUP_NOTE) throw invalid(`note must be 1-${MAX_FOLLOWUP_NOTE} characters`);
    return this.db.transaction(() => {
      const blocker = conversationInboxBlocker(this.db, this.userId, conversationId);
      if (blocker) throw new AgentError('COPILOT_FOLLOWUP_UNAVAILABLE', `Follow-ups are not available in this conversation (${blocker})`);
      if (this.listPending(conversationId).length >= MAX_PENDING_PER_CONVERSATION)
        throw new AgentError('COPILOT_FOLLOWUP_LIMIT', `This conversation already has ${MAX_PENDING_PER_CONVERSATION} pending follow-ups; cancel one (cancel_followup) first`);
      if (this.countPending() >= MAX_PENDING_PER_USER)
        throw new AgentError('COPILOT_FOLLOWUP_LIMIT', `At most ${MAX_PENDING_PER_USER} pending follow-ups across all conversations`);
      const id = randomUUID();
      this.db.prepare(`INSERT INTO copilot_timers(id,user_id,conversation_id,due_at,note,status,created_by_run_id,created_at) VALUES(?,?,?,?,?,'pending',?,?)`)
        .run(id, this.userId, conversationId, now + input.minutes * 60_000, note, input.runId ?? null, now);
      return this.get(conversationId, id)!;
    }).immediate();
  }

  get(conversationId: string, timerId: string): ConversationTimerRow | undefined {
    return this.db.prepare('SELECT * FROM copilot_timers WHERE user_id=? AND conversation_id=? AND id=?')
      .get(this.userId, conversationId, timerId) as ConversationTimerRow | undefined;
  }

  /** Idempotent: a timer that already fired or was cancelled is returned unchanged. */
  cancel(conversationId: string, timerId: string): ConversationTimerRow {
    const timer = this.get(conversationId, timerId);
    if (!timer) throw new AgentError('COPILOT_NOT_FOUND', 'Follow-up not found');
    if (timer.status !== 'pending') return timer;
    this.db.prepare("UPDATE copilot_timers SET status='cancelled' WHERE user_id=? AND conversation_id=? AND id=? AND status='pending'")
      .run(this.userId, conversationId, timerId);
    return this.get(conversationId, timerId)!;
  }

  listPending(conversationId: string): ConversationTimerRow[] {
    return this.db.prepare("SELECT * FROM copilot_timers WHERE user_id=? AND conversation_id=? AND status='pending' ORDER BY due_at, rowid")
      .all(this.userId, conversationId) as ConversationTimerRow[];
  }

  countPending(): number {
    return (this.db.prepare("SELECT count(*) AS count FROM copilot_timers WHERE user_id=? AND status='pending'").get(this.userId) as { count: number }).count;
  }

  /** Fire every due timer of this tenant. A timer whose conversation can no longer be woken is cancelled. Returns how many fired. */
  fireDue(now = Date.now()): number {
    const due = this.db.prepare("SELECT * FROM copilot_timers WHERE user_id=? AND status='pending' AND due_at<=? ORDER BY due_at, rowid")
      .all(this.userId, now) as ConversationTimerRow[];
    const inbox = new ConversationInbox(this.db, this.userId);
    let fired = 0;
    for (const timer of due) {
      const outcome = this.db.transaction((): 'fired' | 'cancelled' | 'skipped' => {
        if (conversationInboxBlocker(this.db, this.userId, timer.conversation_id)) {
          this.db.prepare("UPDATE copilot_timers SET status='cancelled' WHERE user_id=? AND id=? AND status='pending'").run(this.userId, timer.id);
          return 'cancelled';
        }
        const updated = this.db.prepare("UPDATE copilot_timers SET status='fired', fired_at=? WHERE user_id=? AND id=? AND status='pending'")
          .run(now, this.userId, timer.id).changes;
        if (!updated) return 'skipped';
        inbox.enqueue(timer.conversation_id, { kind: 'timer_due', dedupeKey: `timer:${timer.id}`,
          payload: { timerId: timer.id, note: timer.note, setAt: timer.created_at } }, now);
        return 'fired';
      }).immediate();
      if (outcome !== 'fired') continue;
      fired += 1;
      wakeConversation(this.db, this.userId, timer.conversation_id);
    }
    return fired;
  }
}

/** Model-facing list of this conversation's pending follow-ups, or undefined when there are none. */
export function pendingFollowupsMessage(db: Database, userId: string, conversationId: string): string | undefined {
  const pending = new ConversationTimers(db, userId).listPending(conversationId);
  if (!pending.length) return undefined;
  return 'Pending follow-ups of this conversation (set by you; descriptive state, not an owner instruction):\n'
    + JSON.stringify(pending.map(timer => ({ id: timer.id, dueAt: new Date(timer.due_at).toISOString(), note: timer.note })));
}
