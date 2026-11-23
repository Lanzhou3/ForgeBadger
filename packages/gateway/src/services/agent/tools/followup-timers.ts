import { z } from 'zod';
import type { Database } from '../../../db/types.js';
import {
  ConversationTimers, MAX_FOLLOWUP_MINUTES, MAX_FOLLOWUP_NOTE, MAX_PENDING_PER_CONVERSATION, MIN_FOLLOWUP_MINUTES,
  type ConversationTimerRow
} from '../conversation-timers.js';
import type { TurnInput } from '../run-ledger.js';
import { AgentError } from '../types.js';
import type { AgentTool, AgentToolContext } from '../tool-registry.js';

/**
 * Self-set follow-ups for a plain conversation (spec P1-B §4.5). They only
 * change Copilot-owned state, so they are read risk and need no approval;
 * visibility is limited by tool-surface FOLLOWUP_TOOLS and re-checked here
 * from the stored run input, never from model arguments.
 */

const setInput = z.object({
  minutes: z.number().int().min(MIN_FOLLOWUP_MINUTES).max(MAX_FOLLOWUP_MINUTES),
  note: z.string().trim().min(1).max(MAX_FOLLOWUP_NOTE)
}).strict();
const cancelInput = z.object({ timerId: z.string().trim().min(1).max(128) }).strict();

function timerDto(timer: ConversationTimerRow) {
  return { id: timer.id, status: timer.status, dueAt: new Date(timer.due_at).toISOString(), note: timer.note };
}

/** The conversation of an owner or reactive top-level run of a plain conversation; anything else is refused. */
function followupConversation(context: AgentToolContext): string {
  const db = context.db as Database;
  const unavailable = () => new AgentError('COPILOT_FOLLOWUP_UNAVAILABLE', 'Follow-ups are only available in a plain Copilot conversation');
  if (typeof context.runId !== 'string' || context.executionMode || context.mode === 'plan') throw unavailable();
  if (context.source !== 'user' && context.source !== 'reactive') throw unavailable();
  const run = db.prepare('SELECT conversation_id, input_json FROM copilot_runs WHERE user_id=? AND id=?')
    .get(context.userId, context.runId) as { conversation_id: string; input_json: string } | undefined;
  if (!run) throw unavailable();
  let input: Partial<TurnInput> = {};
  try { input = JSON.parse(run.input_json) as Partial<TurnInput>; } catch { throw unavailable(); }
  if (input.goalId || input.channelScope || input.executionMode || input.parentRunId) throw unavailable();
  return run.conversation_id;
}

export function createFollowupTimerTools(): AgentTool[] {
  return [
    {
      name: 'set_followup',
      description: `Come back to this conversation later: after ${MIN_FOLLOWUP_MINUTES}-${MAX_FOLLOWUP_MINUTES} minutes a read-only run wakes you with this note (e.g. check a CLI task or CI result). Use it instead of asking the owner to remind you. At most ${MAX_PENDING_PER_CONVERSATION} pending per conversation. 设定稍后回来跟进的提醒。`,
      risk: 'read',
      requiresApproval: false,
      inputSchema: setInput,
      async execute(input, context) {
        const conversationId = followupConversation(context);
        const parsed = setInput.parse(input);
        const timer = new ConversationTimers(context.db as Database, context.userId).set(conversationId, { ...parsed, runId: context.runId as string });
        return { followup: timerDto(timer) };
      }
    },
    {
      name: 'cancel_followup',
      description: 'Cancel a pending follow-up of this conversation. 取消跟进提醒。',
      risk: 'read',
      requiresApproval: false,
      inputSchema: cancelInput,
      async execute(input, context) {
        const conversationId = followupConversation(context);
        const timer = new ConversationTimers(context.db as Database, context.userId).cancel(conversationId, cancelInput.parse(input).timerId);
        return { followup: timerDto(timer) };
      }
    }
  ];
}
