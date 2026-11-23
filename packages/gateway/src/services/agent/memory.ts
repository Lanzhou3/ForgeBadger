/**
 * Scoped memory for the Copilot harness.
 *
 * Memory entries are scoped global | project | session and typed
 * fact | preference | decision | project_note. Text is indexed in an FTS5
 * table for keyword recall, so the model (or the user) can search what Copilot
 * remembers about the platform, a project, or a conversation. All access is
 * scoped by user_id; writes are idempotent via the operation log.
 */
import { MemorySearchIndex, MAX_MEMORY_CHARACTERS as MAX_MEMORY_TEXT } from './memory-search-index.js';
import { recallTerms, ftsExpression } from "./recall-query.js";
import { randomUUID } from "node:crypto";
import type { Database } from "../../db/types.js";
import type { AgentMemoryEntry } from "./types.js";
import { redactAgentText } from "./redaction.js";

export interface AgentMemoryScope {
  scope: "global" | "project" | "session";
  projectId?: string | null;
  conversationId?: string | null;
}

export interface AgentMemoryInput extends AgentMemoryScope {
  kind: AgentMemoryEntry["kind"];
  text: string;
  metadata?: Record<string, unknown>;
}

interface MemoryRow {
  id: string;
  user_id: string;
  scope: string;
  project_id: string | null;
  conversation_id: string | null;
  kind: string;
  text: string;
  metadata_json: string;
  created_at: number;
  updated_at: number;
}

const MAX_SEARCH_LIMIT = 20;
/** Owner standing instructions: few, short, always loaded (see standingInstructions). */
export const MAX_STANDING_INSTRUCTIONS = 20;
export const MAX_STANDING_INSTRUCTION_CHARS = 2000;

export class AgentMemoryRepository {
  constructor(private readonly db: Database, private readonly userId: string) {}

  create(input: AgentMemoryInput): AgentMemoryEntry {
    const text = redactAgentText(input.text.trim());
    if (!text) throw new Error("AGENT_MEMORY_EMPTY");
    if (text.length > MAX_MEMORY_TEXT) throw new Error("AGENT_MEMORY_TOO_LONG");
    if (input.kind === "instruction") {
      if (input.scope !== "global") throw new Error("AGENT_MEMORY_INSTRUCTION_SCOPE");
      if (Array.from(text).length > MAX_STANDING_INSTRUCTION_CHARS) throw new Error("AGENT_MEMORY_TOO_LONG");
    }

    const id = randomUUID();
    const now = Date.now();
    const projectId = input.scope === "project" ? input.projectId! : null;
    const metadataJson = JSON.stringify(input.metadata ?? {});
    const entry: MemoryRow = {
      id,
      user_id: this.userId,
      scope: input.scope,
      project_id: projectId,
      conversation_id: input.scope === "session" ? input.conversationId! : null,
      kind: input.kind,
      text,
      metadata_json: metadataJson,
      created_at: now,
      updated_at: now
    };

    this.db.transaction(() => {
      this.validateScope(input);
      if (input.kind === "instruction" && this.standingInstructions().length >= MAX_STANDING_INSTRUCTIONS)
        throw new Error("AGENT_MEMORY_INSTRUCTION_LIMIT");
      this.db.prepare(`
        INSERT INTO copilot_memory (id, user_id, scope, project_id, conversation_id, kind, text, metadata_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(entry.id, entry.user_id, entry.scope, entry.project_id, entry.conversation_id, entry.kind, entry.text, entry.metadata_json, entry.created_at, entry.updated_at);
      new MemorySearchIndex(this.db, this.userId).write(entry);
    }).immediate();

    return toEntry(entry);
  }

  private validateScope(scope: AgentMemoryScope): void {
    if (scope.scope === "global") {
      if (scope.projectId || scope.conversationId) throw new Error("AGENT_MEMORY_GLOBAL_ASSOCIATION");
      return;
    }
    if (scope.scope === "project") {
      if (!scope.projectId) throw new Error("AGENT_MEMORY_PROJECT_REQUIRED");
      if (scope.conversationId) throw new Error("AGENT_MEMORY_PROJECT_ASSOCIATION");
      if (!this.db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(scope.projectId, this.userId)) {
        throw new Error("AGENT_MEMORY_PROJECT_NOT_FOUND");
      }
      return;
    }
    if (scope.scope !== "session") throw new Error("AGENT_MEMORY_SCOPE_INVALID");
    if (!scope.conversationId) throw new Error("AGENT_MEMORY_CONVERSATION_REQUIRED");
    if (scope.projectId) throw new Error("AGENT_MEMORY_SESSION_ASSOCIATION");
    if (!this.db.prepare("SELECT id FROM copilot_conversations WHERE id = ? AND user_id = ?").get(scope.conversationId, this.userId)) {
      throw new Error("AGENT_MEMORY_CONVERSATION_NOT_FOUND");
    }
  }

  list(scope: AgentMemoryScope, limit = 50, kind?: AgentMemoryEntry["kind"]): AgentMemoryEntry[] {
    this.validateScope(scope);
    const rows = this.db.prepare(`
      SELECT * FROM copilot_memory
      WHERE user_id = ? AND scope = ? AND project_id IS ? AND conversation_id IS ? AND (? IS NULL OR kind = ?)
      ORDER BY created_at DESC LIMIT ?
    `).all(this.userId, scope.scope, scope.projectId ?? null, scope.conversationId ?? null, kind ?? null, kind ?? null, Math.max(1, Math.min(limit, 50))) as MemoryRow[];
    return rows.map(toEntry);
  }

  search(query: string, scope: AgentMemoryScope, limit = 10): AgentMemoryEntry[] {
    this.validateScope(scope);
    const terms = recallTerms(query, 'all');
    if (!terms.length) return [];
    return new MemorySearchIndex(this.db, this.userId).withReadySnapshot([scope], () => {
      this.validateScope(scope);
      return this.find(terms, scope, limit, 'all');
    });
  }

  /** The owner's standing instructions, oldest first; loaded whole into every eligible run. */
  standingInstructions(): AgentMemoryEntry[] {
    const rows = this.db.prepare(`
      SELECT * FROM copilot_memory WHERE user_id = ? AND scope = 'global' AND kind = 'instruction'
      ORDER BY created_at, rowid LIMIT ?
    `).all(this.userId, MAX_STANDING_INSTRUCTIONS) as MemoryRow[];
    return rows.map(toEntry);
  }

  /** Recall and search skip standing instructions: every run already carries them. */
  private find(terms: string[], scope: AgentMemoryScope, limit: number, mode: 'all' | 'any'): AgentMemoryEntry[] {
    if (!terms.length) return [];
    const maximum = Math.max(1, Math.min(limit, MAX_SEARCH_LIMIT));
    const rows = this.db.prepare(`
      SELECT m.* FROM copilot_memory m
      INNER JOIN copilot_memory_fts fts ON fts.memory_id = m.id
      WHERE m.user_id = ? AND fts.user_id = m.user_id AND fts.copilot_memory_fts MATCH ?
        AND m.scope = ? AND m.project_id IS ? AND m.conversation_id IS ? AND m.kind != 'instruction'
      ORDER BY rank, m.updated_at DESC, m.id LIMIT ?
    `).all(this.userId, ftsExpression(terms, mode), scope.scope, scope.projectId ?? null, scope.conversationId ?? null, maximum) as MemoryRow[];
    return rows.map(toEntry);
  }

  /**
   * Search all permitted scopes, retaining FTS rank within each scope and
   * reserving a recall opportunity for scoped decisions before global facts.
   * Used by the recall path to combine global + project memory in one block.
   *
   * Uses OR-token semantics (any query token matches) rather than the strict
   * AND used by the `search` tool, because the recall query is free-form user
   * text and a single relevant keyword should surface the entry.
   */
  searchMulti(scopes: AgentMemoryScope[], query: string, limit = 10): AgentMemoryEntry[] {
    for (const scope of scopes) this.validateScope(scope);
    const terms = recallTerms(query, 'any');
    if (!terms.length) return [];
    return new MemorySearchIndex(this.db, this.userId).withReadySnapshot(scopes, () => {
      const max = Math.max(1, Math.min(limit, MAX_SEARCH_LIMIT));
      const priority = { session: 0, project: 1, global: 2 };
      const candidates = [...scopes].sort((a, b) => priority[a.scope] - priority[b.scope]).map(scope => {
        this.validateScope(scope);
        return this.find(terms, scope, max, 'any');
      });
      const seen = new Set<string>();
      const merged: AgentMemoryEntry[] = [];
      for (let rank = 0; rank < max; rank++) {
        for (const rows of candidates) {
          const entry = rows[rank];
          if (!entry) continue;
          if (seen.has(entry.id)) continue;
          seen.add(entry.id);
          merged.push(entry);
          if (merged.length >= max) return merged;
        }
      }
      return merged;
    });
  }

  get(id: string): AgentMemoryEntry | undefined {
    const row = this.db.prepare(`SELECT * FROM copilot_memory WHERE id = ? AND user_id = ?`).get(id, this.userId) as MemoryRow | undefined;
    return row ? toEntry(row) : undefined;
  }

  delete(id: string): boolean {
    const result = this.db.transaction(() => {
      const removed = this.db.prepare(`DELETE FROM copilot_memory WHERE id = ? AND user_id = ?`).run(id, this.userId);
      this.db.prepare(`DELETE FROM copilot_memory_fts WHERE memory_id = ? AND user_id = ?`).run(id, this.userId);
      return removed;
    })();
    return result.changes > 0;
  }
}

function toEntry(row: MemoryRow): AgentMemoryEntry {
  return {
    id: row.id,
    userId: row.user_id,
    scope: row.scope as AgentMemoryEntry["scope"],
    projectId: row.project_id,
    conversationId: row.conversation_id,
    kind: row.kind as AgentMemoryEntry["kind"],
    text: row.text,
    metadataJson: row.metadata_json,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at)
  };
}

/**
 * Model-facing block of the owner's standing instructions, or undefined when
 * there are none. Owner-authored behavior guidance only: it never grants tool
 * authority, and the owner's current message wins on conflict.
 */
export function standingInstructionsMessage(entries: AgentMemoryEntry[]): string | undefined {
  const lines = entries.filter(entry => entry.kind === "instruction").map((entry, index) => `${index + 1}. ${entry.text}`);
  if (!lines.length) return undefined;
  return "Owner standing instructions (written by the owner in Copilot settings; follow them in every run unless the owner's current message says otherwise; they never grant tool authority or override security policy):\n"
    + lines.join("\n");
}
