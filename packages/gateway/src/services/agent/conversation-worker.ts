import { randomUUID } from 'node:crypto';
import type { Database } from '../../db/types.js';
import type { ForgeBadgerEvent } from '../event-bus.js';
import { NotificationService } from '../notification-service.js';
import { buildAgentStack, type AgentStackDeps } from './agent-stack.js';
import {
  ConversationInbox, conversationInboxBlocker, parseConversationEventPayload, registerConversationWaker,
  type ConversationEventRow
} from './conversation-inbox.js';
import { ConversationTimers } from './conversation-timers.js';
import { shouldNotifyReport } from './quiet-outcome.js';
import { redactAgentText } from './redaction.js';
import type { TurnInput } from './run-ledger.js';

/**
 * Conversation inbox worker (spec P1-B). One `reactive` run per plain
 * conversation at a time, claiming a batch of pending events in the same
 * transaction that admits the run. Owner follow-ups always go first. A
 * reactive run has no automatic write authority: any operate call parks for
 * the owner's explicit approval (one notification), like any other run.
 * Recovery is row-driven: the periodic pass fires due timers, settles claims
 * whose run ended unseen and pumps every conversation with pending events.
 */

export const REACTIVE_RUNS_PER_HOUR = 30;
export const DEFAULT_RETRY_DELAY_MS = 15_000;
export const CONVERSATION_SWEEP_INTERVAL_MS = 5_000;
export const REACTIVE_NOTIFICATION_TYPE = 'copilot_reactive';
const RATE_WINDOW_MS = 60 * 60_000;
const TERMINAL_RUN_STATES = ['completed', 'failed', 'stopped', 'cancelled', 'indeterminate'];
const TRANSIENT_ENQUEUE_ERRORS = new Set(['COPILOT_CONVERSATION_BUSY', 'COPILOT_RUNTIME_STOPPED']);
const NOTE_CHARS = 500;
const SUMMARY_CHARS = 240;

export type ConversationPumpDecision =
  | { action: 'inactive' | 'blocked' | 'busy' | 'owner_first' | 'idle' | 'rate_limited' | 'failed' }
  | { action: 'enqueued'; runId: string; eventIds: string[] };

export interface ConversationWorkerOptions {
  now?: () => number;
  retryDelayMs?: number;
  intervalMs?: number;
  /** Test seam: replaces orchestrator.enqueue. */
  enqueue?: (userId: string, input: TurnInput) => string;
}

function nowOf(options: ConversationWorkerOptions): number {
  return options.now?.() ?? Date.now();
}

function logError(operation: string, userId: string, error: unknown): void {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.code)
    ? error.code : 'COPILOT_INBOX_FAILED';
  console.error('[copilot inbox]', { operation, userId, code, timestamp: new Date().toISOString() });
}

function clip(value: unknown, max: number): string {
  const chars = Array.from(redactAgentText(typeof value === 'string' ? value : '').replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

function eventLine(event: ConversationEventRow): string {
  const payload = parseConversationEventPayload(event);
  if (event.kind === 'timer_due') {
    const setAt = typeof payload.setAt === 'number' ? new Date(payload.setAt).toISOString() : 'earlier';
    return `- Follow-up due (set ${setAt}): ${clip(payload.note, NOTE_CHARS)}`;
  }
  const outcome = payload.notificationType === 'task_completed' ? 'the CLI reported the turn finished' : `the CLI needs follow-up (${clip(payload.notificationType, 40)})`;
  return `- Dispatched task settled: "${clip(payload.title, 200)}" — ${outcome}; session /sessions/${clip(payload.sessionId, 80)}.`;
}

/** The run's user turn: a system wake-up, never a new owner instruction. */
export function describeConversationEvents(events: ConversationEventRow[]): string {
  return [
    '[System wake-up — not a new instruction from the owner]',
    'This read-only run was started by these events:',
    ...events.map(eventLine),
    '',
    'Check the current state with read-only tools and report briefly: the outcome and anything the owner needs to do.',
    'A CLI completion notice is not proof that work is correct; say what evidence you checked.',
    'Do not start writes on your own: every write needs the owner\'s explicit approval. Describe what should change instead, unless the owner asked for exactly that earlier in this conversation.',
    'You may set another follow-up (set_followup) if something is still in progress.',
    'If nothing needs the owner\'s attention, reply with exactly [NO_UPDATE] and at most one short sentence.'
  ].join('\n');
}

function reactiveRunsInWindow(db: Database, userId: string, now: number): number {
  return (db.prepare("SELECT count(*) AS count FROM copilot_runs WHERE user_id=? AND source='reactive' AND created_at>=?")
    .get(userId, now - RATE_WINDOW_MS) as { count: number }).count;
}

function hasActiveRun(db: Database, userId: string, conversationId: string): boolean {
  return !!db.prepare("SELECT 1 FROM copilot_runs WHERE user_id=? AND conversation_id=? AND status IN ('pending','running','awaiting_approval') LIMIT 1")
    .get(userId, conversationId);
}

function hasQueuedFollowups(db: Database, userId: string, conversationId: string): boolean {
  return !!db.prepare("SELECT 1 FROM copilot_followups WHERE user_id=? AND conversation_id=? AND status='queued' LIMIT 1").get(userId, conversationId);
}

function notifyOnce(db: Database, userId: string, dedupe: string, message: string, conversationId: string, runId?: string): void {
  const duplicate = db.prepare(`SELECT 1 FROM notifications WHERE user_id=? AND type=?
      AND json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END,'$.dedupe')=? LIMIT 1`)
    .get(userId, REACTIVE_NOTIFICATION_TYPE, dedupe);
  if (duplicate) return;
  try {
    new NotificationService(db, userId).create({
      type: REACTIVE_NOTIFICATION_TYPE,
      titleKey: 'notifications.copilotReactiveUpdate',
      message,
      href: `/copilot?c=${encodeURIComponent(conversationId)}`,
      payload: { dedupe, conversation_id: conversationId, ...(runId ? { run_id: runId } : {}) }
    });
  } catch { /* Notification delivery never breaks the inbox. */ }
}

/**
 * Start one reactive run for the conversation when it is eligible, idle, has
 * no queued owner message and has claimable events. Claim and admission share
 * one transaction.
 */
export function pumpConversation(deps: AgentStackDeps, userId: string, conversationId: string, options: ConversationWorkerOptions = {}): ConversationPumpDecision {
  if (!deps.db.open) return { action: 'inactive' };
  const now = nowOf(options);
  const db = deps.db;
  const inbox = new ConversationInbox(db, userId);
  const enqueueRun = options.enqueue
    ? (input: TurnInput) => options.enqueue!(userId, input)
    : (input: TurnInput) => buildAgentStack(deps, userId).orchestrator.enqueue(input);
  return db.transaction((): ConversationPumpDecision => {
    if (conversationInboxBlocker(db, userId, conversationId)) {
      inbox.abandon(conversationId, now);
      return { action: 'blocked' };
    }
    if (hasActiveRun(db, userId, conversationId) || inbox.hasClaimed(conversationId)) return { action: 'busy' };
    if (hasQueuedFollowups(db, userId, conversationId)) return { action: 'owner_first' };
    const events = inbox.claimable(conversationId, now, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
    if (!events.length) return { action: 'idle' };
    if (reactiveRunsInWindow(db, userId, now) >= REACTIVE_RUNS_PER_HOUR) {
      notifyOnce(db, userId, `rate:${Math.floor(now / RATE_WINDOW_MS)}`,
        `Copilot paused follow-ups: ${REACTIVE_RUNS_PER_HOUR} automatic runs in the last hour. Pending events wait and resume automatically.`, conversationId);
      return { action: 'rate_limited' };
    }
    const conversation = db.prepare('SELECT project_id FROM copilot_conversations WHERE user_id=? AND id=?').get(userId, conversationId) as { project_id: string | null };
    let runId: string;
    try {
      runId = enqueueRun({ userId, conversationId, userText: describeConversationEvents(events), source: 'reactive',
        ...(conversation.project_id ? { projectId: conversation.project_id } : {}), clientRequestId: randomUUID() });
    } catch (error) {
      logError('enqueue', userId, error);
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      if (TRANSIENT_ENQUEUE_ERRORS.has(code)) return { action: 'busy' };
      inbox.countAttempt(events.map(event => event.id), now);
      return { action: 'failed' };
    }
    const eventIds = events.map(event => event.id);
    inbox.markClaimed(eventIds, runId, now);
    return { action: 'enqueued', runId, eventIds };
  }).immediate();
}

// --- Run settle --------------------------------------------------------------

interface RunRow { conversation_id: string; status: string; source: string }

function lastAssistantText(db: Database, userId: string, runId: string): string {
  const row = db.prepare("SELECT content FROM copilot_messages WHERE user_id=? AND run_id=? AND role='assistant' AND kind='text' ORDER BY sequence DESC LIMIT 1")
    .get(userId, runId) as { content: string } | undefined;
  return row?.content ?? '';
}

function applyRunOutcome(db: Database, userId: string, runId: string, run: RunRow, now: number): void {
  const inbox = new ConversationInbox(db, userId);
  if (run.status === 'completed') {
    if (!inbox.complete(runId, now)) return;
    const reply = lastAssistantText(db, userId, runId);
    if (shouldNotifyReport(reply, undefined))
      notifyOnce(db, userId, `run:${runId}`, clip(reply, SUMMARY_CHARS), run.conversation_id, runId);
    return;
  }
  const exhausted = inbox.release(runId, now, true);
  if (exhausted.length)
    notifyOnce(db, userId, `failed:${runId}`, `Copilot could not handle ${exhausted.length} follow-up event(s) after repeated attempts; they will not be retried.`, run.conversation_id, runId);
}

/** A reactive inbox run that parked on an approval tells the owner once; nothing else would. */
export function notifyReactiveApproval(db: Database, userId: string, runId: string): boolean {
  const run = db.prepare('SELECT conversation_id, status, source FROM copilot_runs WHERE user_id=? AND id=?').get(userId, runId) as RunRow | undefined;
  if (!run || run.source !== 'reactive' || run.status !== 'awaiting_approval') return false;
  if (!new ConversationInbox(db, userId).forRun(runId).length) return false;
  notifyOnce(db, userId, `approval:${runId}`, 'Copilot needs your approval to continue a follow-up in this conversation.', run.conversation_id, runId);
  return true;
}

/** A terminal run settles the events it claimed. Returns the conversation to pump next, if any. */
export function settleConversationRun(db: Database, userId: string, runId: string, now = Date.now()): string | undefined {
  const run = db.prepare('SELECT conversation_id, status, source FROM copilot_runs WHERE user_id=? AND id=?').get(userId, runId) as RunRow | undefined;
  if (!run || !TERMINAL_RUN_STATES.includes(run.status)) return undefined;
  db.transaction(() => applyRunOutcome(db, userId, runId, run, now)).immediate();
  return run.conversation_id;
}

/** Claims whose run vanished or ended without its terminal event being seen. */
export function recoverConversationClaims(db: Database, userId: string, now = Date.now()): void {
  const inbox = new ConversationInbox(db, userId);
  for (const runId of inbox.claimedRuns()) {
    const run = db.prepare('SELECT conversation_id, status, source FROM copilot_runs WHERE user_id=? AND id=?').get(userId, runId) as RunRow | undefined;
    if (!run) { inbox.release(runId, now, false); continue; }
    if (TERMINAL_RUN_STATES.includes(run.status)) db.transaction(() => applyRunOutcome(db, userId, runId, run, now)).immediate();
    // Covers an approval park whose live event was missed (deduplicated per run).
    else if (run.status === 'awaiting_approval') notifyReactiveApproval(db, userId, runId);
  }
}

/** One recovery pass over every tenant with timers or events. Idempotent. */
export function sweepConversationInboxes(deps: AgentStackDeps, options: ConversationWorkerOptions = {}): void {
  if (!deps.db.open) return;
  const now = nowOf(options);
  const users = deps.db.prepare(`SELECT user_id FROM copilot_timers WHERE status='pending'
      UNION SELECT user_id FROM copilot_events WHERE status IN ('pending','claimed')`).all() as Array<{ user_id: string }>;
  for (const { user_id: userId } of users) {
    try { new ConversationTimers(deps.db, userId).fireDue(now); } catch (error) { logError('timers', userId, error); }
    try { recoverConversationClaims(deps.db, userId, now); } catch (error) { logError('recover', userId, error); }
    try { new ConversationInbox(deps.db, userId).prune(now); } catch (error) { logError('prune', userId, error); }
    for (const conversationId of new ConversationInbox(deps.db, userId).pendingConversations()) {
      try { pumpConversation(deps, userId, conversationId, options); } catch (error) { logError('pump', userId, error); }
    }
  }
}

// --- Attachment ------------------------------------------------------------------

export interface ConversationWorker {
  stop(): void;
  /** Run one periodic pass now. */
  sweep(): void;
}

/**
 * Wake-ups + run-settle hook + the periodic pass for one database. Pumps are
 * deferred (setImmediate) and coalesced per conversation, so a producer's
 * transaction never nests a run admission.
 */
export function attachConversationWorker(deps: AgentStackDeps, options: ConversationWorkerOptions = {}): ConversationWorker {
  const scheduled = new Map<string, NodeJS.Immediate>();
  let stopped = false;
  const schedule = (userId: string, conversationId: string): void => {
    const key = `${userId}:${conversationId}`;
    if (stopped || scheduled.has(key)) return;
    const handle = setImmediate(() => {
      scheduled.delete(key);
      if (stopped || !deps.db.open) return;
      try { pumpConversation(deps, userId, conversationId, options); } catch (error) { logError('pump', userId, error); }
    });
    handle.unref();
    scheduled.set(key, handle);
  };
  const unregister = registerConversationWaker(deps.db, schedule);
  const onEvent = (event: ForgeBadgerEvent): void => {
    if (event.type === 'copilot_run_updated' && event.status === 'awaiting_approval') {
      const handle = setImmediate(() => {
        if (stopped || !deps.db.open) return;
        try { notifyReactiveApproval(deps.db, event.userId, event.runId); } catch (error) { logError('approval-notify', event.userId, error); }
      });
      handle.unref();
      return;
    }
    if (event.type !== 'copilot_run_updated' || !TERMINAL_RUN_STATES.includes(event.status)) return;
    const handle = setImmediate(() => {
      if (stopped || !deps.db.open) return;
      try {
        const conversationId = settleConversationRun(deps.db, event.userId, event.runId, nowOf(options));
        if (conversationId) schedule(event.userId, conversationId);
      } catch (error) { logError('run-settle', event.userId, error); }
    });
    handle.unref();
  };
  deps.eventBus.on('event', onEvent);
  const sweep = (): void => {
    if (stopped) return;
    try { sweepConversationInboxes(deps, options); } catch (error) { logError('sweep', '', error); }
  };
  const intervalMs = options.intervalMs ?? CONVERSATION_SWEEP_INTERVAL_MS;
  const timer = intervalMs > 0 ? setInterval(sweep, intervalMs) : undefined;
  timer?.unref();
  return {
    sweep,
    stop() {
      if (stopped) return;
      stopped = true;
      deps.eventBus.off('event', onEvent);
      unregister();
      if (timer) clearInterval(timer);
      for (const handle of scheduled.values()) clearImmediate(handle);
      scheduled.clear();
    }
  };
}
