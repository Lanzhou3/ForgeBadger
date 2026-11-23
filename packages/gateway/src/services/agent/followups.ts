import { randomUUID } from 'node:crypto';
import type { Database } from '../../db/types.js';
import { CopilotRunLedger, inputDigest, type TurnInput } from './run-ledger.js';
import { AgentError } from './types.js';
import { redactAgentText } from './redaction.js';
import { prepareChannelAdmission } from '../channels/channel-run-scope.js';
import { traceRunEvent } from './run-trace.js';

/** The per-conversation queue cap (enqueue refuses an eleventh queued follow-up). */
const MAX_QUEUED_FOLLOWUPS = 10;
/** A full queue can become one run. */
export const MAX_FOLLOWUP_BATCH = MAX_QUEUED_FOLLOWUPS;
/** Matches the HTTP message size limit, so a merged turn is never larger than one message may be. */
export const MAX_FOLLOWUP_BATCH_CHARS = 32 * 1024;

export interface Followup { id: string; conversation_id: string; status: string; run_id: string | null; error: string | null; created_at: number; input_json: string }

/** Queued text is not part of the transcript until transactional promotion. */
export class CopilotFollowups {
  constructor(private db: Database, private userId: string) {}

  enqueue(input: TurnInput): Followup {
    return this.db.transaction(() => {
      input = prepareChannelAdmission(this.db, this.userId, input);
      const ledger = new CopilotRunLedger(this.db, this.userId);
      ledger.validateScope(input);
      if (input.source && input.source !== 'user') throw new AgentError('COPILOT_QUEUE_SOURCE', 'Only owner follow-ups can be queued');
      if (!input.clientRequestId || input.clientRequestId.length > 128 || input.skipUserMessage || input.editMessageId)
        throw new AgentError('COPILOT_REQUEST_KEY_INVALID', 'A follow-up request key is required');
      const digest = inputDigest(JSON.stringify(input));
      const previous = this.db.prepare('SELECT * FROM copilot_followups WHERE user_id=? AND conversation_id=? AND request_key=?')
        .get(this.userId, input.conversationId, input.clientRequestId) as (Followup & { request_digest: string }) | undefined;
      if (previous) {
        if (previous.request_digest !== digest) throw new AgentError('COPILOT_REQUEST_CONFLICT', 'Follow-up key was used for another request');
        return previous;
      }
      if ((this.db.prepare("SELECT count(*) AS count FROM copilot_followups WHERE user_id=? AND conversation_id=? AND status='queued'").get(this.userId, input.conversationId) as { count: number }).count >= MAX_QUEUED_FOLLOWUPS)
        throw new AgentError('COPILOT_QUEUE_FULL', 'At most ten follow-ups can be queued');
      const id = randomUUID();
      this.db.prepare('INSERT INTO copilot_followups(id,user_id,conversation_id,request_key,request_digest,input_json,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(id, this.userId, input.conversationId, input.clientRequestId, digest,
          JSON.stringify({ ...input, userText: redactAgentText(input.userText) }), Date.now());
      return this.get(id)!;
    }).immediate();
  }

  get(id: string): Followup | undefined {
    return this.db.prepare('SELECT * FROM copilot_followups WHERE user_id=? AND id=?').get(this.userId, id) as Followup | undefined;
  }

  list(conversationId: string): Followup[] {
    return this.db.prepare("SELECT * FROM copilot_followups WHERE user_id=? AND conversation_id=? ORDER BY (status='queued') DESC,created_at DESC,id LIMIT 100")
      .all(this.userId, conversationId) as Followup[];
  }

  cancel(id: string): boolean {
    return this.db.prepare("UPDATE copilot_followups SET status='cancelled' WHERE user_id=? AND id=? AND status='queued'")
      .run(this.userId, id).changes > 0;
  }

  /**
   * Admit queued follow-ups of idle conversations. Consecutive compatible
   * messages of one conversation become ONE run (each kept as its own user
   * message), so a burst of messages gets a single reply.
   */
  promote(): string[] {
    const conversations = this.db.prepare(`SELECT f.conversation_id FROM copilot_followups f WHERE f.user_id=? AND f.status='queued'
        AND NOT EXISTS (SELECT 1 FROM copilot_runs r WHERE r.user_id=f.user_id AND r.conversation_id=f.conversation_id AND r.status IN ('pending','running','awaiting_approval'))
      GROUP BY f.conversation_id ORDER BY min(f.created_at), f.conversation_id LIMIT 100`)
      .all(this.userId) as Array<{ conversation_id: string }>;
    const admitted: string[] = [];
    for (const { conversation_id: conversationId } of conversations) {
      // A rejected batch must not strand the messages queued behind it.
      for (let attempt = 0; attempt < MAX_QUEUED_FOLLOWUPS; attempt += 1) {
        const outcome = this.promoteNextBatch(conversationId);
        if (outcome === 'idle') break;
        if (outcome !== 'rejected') { admitted.push(outcome); break; }
      }
    }
    return admitted;
  }

  private promoteNextBatch(conversationId: string): string | 'idle' | 'rejected' {
    return this.db.transaction((): string | 'idle' | 'rejected' => {
      const ledger = new CopilotRunLedger(this.db, this.userId);
      if (ledger.log.listRuns(conversationId).some(run => ['pending', 'running', 'awaiting_approval'].includes(run.status))) return 'idle';
      const queued = this.db.prepare("SELECT * FROM copilot_followups WHERE user_id=? AND conversation_id=? AND status='queued' ORDER BY created_at,rowid LIMIT ?")
        .all(this.userId, conversationId, MAX_FOLLOWUP_BATCH) as Followup[];
      if (!queued.length) return 'idle';
      const batch = takeBatch(queued);
      if (!batch) {
        this.fail([queued[0]!.id]);
        return 'rejected';
      }
      try {
        const id = this.admitBatch(ledger, batch);
        traceRunEvent(this.db, this.userId, id, ledger.get(id)?.fence ?? 0, 'followup_promoted',
          { source: batch.inputs[0]!.source ?? 'user', ...(batch.rows.length > 1 ? { batchSize: batch.rows.length } : {}) });
        const started = this.db.prepare("UPDATE copilot_followups SET status='started',run_id=? WHERE user_id=? AND id=? AND status='queued'");
        for (const row of batch.rows) started.run(id, this.userId, row.id);
        return id;
      } catch {
        this.fail(batch.rows.map(row => row.id));
        return 'rejected';
      }
    }).immediate();
  }

  /** One message keeps the original admission; a batch appends every message to the one run in order. */
  private admitBatch(ledger: CopilotRunLedger, batch: FollowupBatch): string {
    const first = batch.inputs[0]!;
    ledger.validateScope(first);
    if (batch.inputs.length === 1) return ledger.admit(first, 16);
    const id = ledger.admit({ ...first, userText: batch.inputs.map(input => input.userText).join('\n\n'), skipUserMessage: true }, 16);
    for (const input of batch.inputs) ledger.append(id, { role: 'user', kind: 'text', content: input.userText });
    return id;
  }

  private fail(ids: readonly string[]): void {
    const failed = this.db.prepare("UPDATE copilot_followups SET status='failed',error='Follow-up admission rejected' WHERE user_id=? AND id=?");
    for (const id of ids) failed.run(this.userId, id);
  }
}

interface FollowupBatch { rows: Followup[]; inputs: TurnInput[] }

/** Everything but the text and request key must match for two follow-ups to share a run. */
function batchKey(input: TurnInput): string {
  const { userText: _text, clientRequestId: _key, ...rest } = input;
  return JSON.stringify(rest, Object.keys(rest).sort());
}

/** Same detection as parseSlashInput (slash-commands.ts imports this module, so no import back). */
function isSlashCommand(text: string): boolean {
  return text.trim().startsWith('/');
}

function parseInput(row: Followup): TurnInput | undefined {
  try { return JSON.parse(row.input_json) as TurnInput; } catch { return undefined; }
}

/**
 * The leading run of compatible follow-ups: same admission settings, no slash
 * command (a command always runs alone), and within the message size limit.
 * Undefined when the first row cannot be parsed.
 */
function takeBatch(queued: Followup[]): FollowupBatch | undefined {
  const firstInput = parseInput(queued[0]!);
  if (!firstInput) return undefined;
  const batch: FollowupBatch = { rows: [queued[0]!], inputs: [firstInput] };
  if (isSlashCommand(firstInput.userText)) return batch;
  const key = batchKey(firstInput);
  let length = firstInput.userText.length;
  for (const row of queued.slice(1, MAX_FOLLOWUP_BATCH)) {
    const input = parseInput(row);
    if (!input || isSlashCommand(input.userText) || batchKey(input) !== key) break;
    length += input.userText.length + 2;
    if (length > MAX_FOLLOWUP_BATCH_CHARS) break;
    batch.rows.push(row);
    batch.inputs.push(input);
  }
  return batch;
}
