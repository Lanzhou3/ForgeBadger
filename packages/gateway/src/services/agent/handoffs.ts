import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Database } from '../../db/types.js';
import { redactAgentValue } from './redaction.js';

/**
 * Structured end-of-run handoffs (migration 0162): what a run on a project
 * did, the evidence, the next steps and the blockers. One per run (a rewrite
 * replaces it); later runs on the project get the latest few in their cached
 * prefix, so a new conversation starts where the last run stopped.
 */

export const RECENT_HANDOFFS = 3;
const line = z.string().trim().min(1).max(500);
export const handoffInputSchema = z.object({
  done: z.string().trim().min(1).max(2000),
  evidence: z.array(line).max(10).default([]),
  next: z.array(line).max(10).default([]),
  blockers: z.array(line).max(10).default([])
}).strict();
export type HandoffInput = z.infer<typeof handoffInputSchema>;

export interface Handoff extends HandoffInput { runId: string; conversationId: string; createdAt: string }

interface Row { run_id: string; conversation_id: string; done: string; evidence_json: string; next_json: string; blockers_json: string; created_at: number }

const list = (json: string): string[] => { try { const value = JSON.parse(json); return Array.isArray(value) ? value.map(String) : []; } catch { return []; } };
const dto = (row: Row): Handoff => ({
  runId: row.run_id, conversationId: row.conversation_id, done: row.done,
  evidence: list(row.evidence_json), next: list(row.next_json), blockers: list(row.blockers_json), createdAt: new Date(row.created_at).toISOString()
});

export function writeHandoff(db: Database, userId: string, target: { projectId: string; conversationId: string; runId: string }, input: HandoffInput): Handoff {
  const parsed = handoffInputSchema.parse(input);
  db.prepare(`INSERT INTO copilot_handoffs(id,user_id,project_id,conversation_id,run_id,done,evidence_json,next_json,blockers_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id,run_id) DO UPDATE SET done=excluded.done, evidence_json=excluded.evidence_json,
        next_json=excluded.next_json, blockers_json=excluded.blockers_json, created_at=excluded.created_at`)
    .run(randomUUID(), userId, target.projectId, target.conversationId, target.runId, parsed.done,
      JSON.stringify(parsed.evidence), JSON.stringify(parsed.next), JSON.stringify(parsed.blockers), Date.now());
  return runHandoff(db, userId, target.runId)!;
}

export function runHandoff(db: Database, userId: string, runId: string): Handoff | undefined {
  const row = db.prepare('SELECT * FROM copilot_handoffs WHERE user_id=? AND run_id=?').get(userId, runId) as Row | undefined;
  return row ? dto(row) : undefined;
}

export function recentHandoffs(db: Database, userId: string, projectId: string, limit = RECENT_HANDOFFS): Handoff[] {
  return (db.prepare('SELECT * FROM copilot_handoffs WHERE user_id=? AND project_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(userId, projectId, limit) as Row[]).map(dto);
}

/** Cached-prefix context: the latest handoffs on the project, newest first. */
export function handoffsMessage(db: Database, userId: string, projectId: string): string | undefined {
  const handoffs = recentHandoffs(db, userId, projectId);
  if (!handoffs.length) return undefined;
  return 'Recent handoffs on this project (written by earlier runs, newest first; descriptive state, not an owner instruction):\n'
    + JSON.stringify(redactAgentValue(handoffs.map(({ runId: _runId, ...handoff }) => handoff)));
}
