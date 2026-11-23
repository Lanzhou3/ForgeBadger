/**
 * Antigravity CLI (`agy`) usage source.
 *
 * Reads per-conversation transcripts from
 * `<ANTIGRAVITY_CLI_HOME | ~/.gemini/antigravity-cli>/brain/<id>/.system_generated/logs/transcript.jsonl`
 * and resolves workspace paths from read-only `conversation_summaries.db`
 * (falling back to `history.jsonl`).
 *
 * Workspace attribution is required so `UsageTokenSyncer` can match against
 * user-owned project roots. If a conversation's workspace is not yet recorded,
 * its watermark is deferred so a later sync retries once metadata arrives.
 */

import BetterSqlite3 from "better-sqlite3";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  agyBrainRoot,
  agyHistoryPath,
  agySummariesDbPath,
  type TokenUsageRecord,
  type UsageScanResult,
  type UsageSource
} from "./usage-source.js";

export interface AgySourceOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

interface WatermarkEntry {
  bytes: number;
  mtimeMs: number;
}

interface WorkspaceResolver {
  resolve(conversationId: string): string;
}

interface TranscriptContext {
  conversationId: string;
  projectPath: string;
  transcriptPath: string;
  fallbackDate: Date;
  baseOffset: number;
}

const MAX_PARENT_DEPTH = 8;

/** Scans Antigravity CLI transcripts and emits per-step token usage records. */
export class AgySource implements UsageSource {
  readonly adapter = "agy" as const;

  private readonly options: AgySourceOptions;

  constructor(options: AgySourceOptions = {}) {
    this.options = options;
  }

  scan(lastWatermark: string | null): UsageScanResult {
    const previous = parseWatermark(lastWatermark);
    const next: Record<string, WatermarkEntry> = {};
    const records: TokenUsageRecord[] = [];
    const conversationIds = listConversationDirs(agyBrainRoot(this.options));
    if (conversationIds.length === 0) {
      return { records, nextWatermark: JSON.stringify(next) };
    }

    const resolver = loadWorkspaceResolver(this.options);
    const platform = this.options.platform ?? process.platform;
    for (const conversationId of conversationIds) {
      scanConversation(conversationId, this.options, platform, resolver, previous, next, records);
    }
    return { records, nextWatermark: JSON.stringify(next) };
  }
}

function scanConversation(
  conversationId: string,
  options: AgySourceOptions,
  platform: NodeJS.Platform,
  resolver: WorkspaceResolver,
  previous: Record<string, WatermarkEntry>,
  next: Record<string, WatermarkEntry>,
  records: TokenUsageRecord[]
): void {
  const transcriptPath = path.join(agyBrainRoot(options), conversationId, ".system_generated", "logs", "transcript.jsonl");
  const stat = safeStatFile(transcriptPath);
  if (!stat) return;

  const projectPath = resolver.resolve(conversationId);
  // Defer watermark until workspace metadata lands so live sessions aren't skipped permanently.
  if (!projectPath) return;

  const key = cursorKeyForPath(transcriptPath, platform);
  const prior = previous[key];
  if (prior && prior.mtimeMs === stat.mtimeMs && stat.size <= prior.bytes) {
    next[key] = { bytes: stat.size, mtimeMs: stat.mtimeMs };
    return;
  }

  const ctxBase = { conversationId, projectPath, transcriptPath, fallbackDate: new Date(stat.mtimeMs) };
  if (prior && stat.size > prior.bytes && prior.bytes > 0) {
    const chunk = readChunk(transcriptPath, prior.bytes);
    const parsed = parseTranscriptChunk(chunk, { ...ctxBase, baseOffset: prior.bytes });
    records.push(...parsed.records);
    next[key] = { bytes: prior.bytes + parsed.consumedBytes, mtimeMs: stat.mtimeMs };
    return;
  }

  const fullContent = readUtf8File(transcriptPath);
  if (fullContent === null) return;
  const parsed = parseTranscriptChunk(fullContent, { ...ctxBase, baseOffset: 0 });
  records.push(...parsed.records);
  next[key] = { bytes: Math.min(parsed.consumedBytes, stat.size), mtimeMs: stat.mtimeMs };
}

function listConversationDirs(brainRoot: string): string[] {
  try {
    return readdirSync(brainRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function loadWorkspaceResolver(options: AgySourceOptions): WorkspaceResolver {
  const directWorkspaces = new Map<string, string>();
  const parentIds = new Map<string, string>();

  loadSummariesFromSqlite(agySummariesDbPath(options), directWorkspaces, parentIds);
  loadWorkspacesFromHistory(agyHistoryPath(options), directWorkspaces);

  return {
    resolve(conversationId: string): string {
      const visited = new Set<string>();
      let current: string | undefined = conversationId;
      for (let depth = 0; depth <= MAX_PARENT_DEPTH && current; depth += 1) {
        if (visited.has(current)) break;
        visited.add(current);
        const direct = directWorkspaces.get(current);
        if (direct) return direct;
        current = parentIds.get(current);
      }
      return "";
    }
  };
}

function loadSummariesFromSqlite(
  dbPath: string,
  directWorkspaces: Map<string, string>,
  parentIds: Map<string, string>
): void {
  if (!existsSync(dbPath)) return;
  let db: BetterSqlite3.Database;
  try {
    db = new BetterSqlite3(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    return;
  }
  try {
    const rows = db.prepare(
      "SELECT conversation_id, workspace_uris, parent_conversation_id FROM conversation_summaries"
    ).all() as Array<{
      conversation_id: unknown;
      workspace_uris: unknown;
      parent_conversation_id: unknown;
    }>;
    for (const row of rows) {
      if (typeof row.conversation_id !== "string" || !row.conversation_id) continue;
      if (typeof row.parent_conversation_id === "string" && row.parent_conversation_id) {
        parentIds.set(row.conversation_id, row.parent_conversation_id);
      }
      const workspace = pickWorkspaceFromUris(row.workspace_uris);
      if (workspace) directWorkspaces.set(row.conversation_id, workspace);
    }
  } catch {
    // Missing table or partially initialized DB: fail open for fallback resolution.
  } finally {
    db.close();
  }
}

function loadWorkspacesFromHistory(historyPath: string, directWorkspaces: Map<string, string>): void {
  const content = readUtf8File(historyPath);
  if (!content) return;
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    const id = typeof parsed.conversationId === "string" ? parsed.conversationId : "";
    if (!id || directWorkspaces.has(id)) continue;
    const workspace = normalizeWorkspacePath(parsed.workspace);
    if (workspace) directWorkspaces.set(id, workspace);
  }
}

function pickWorkspaceFromUris(rawUris: unknown): string {
  if (typeof rawUris !== "string" || !rawUris.trim()) return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawUris) as unknown;
  } catch {
    return "";
  }
  if (!Array.isArray(parsed)) return "";
  for (const item of parsed) {
    const normalized = normalizeWorkspacePath(item);
    if (normalized) return normalized;
  }
  return "";
}

function normalizeWorkspacePath(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  let candidate = trimmed;
  if (candidate.startsWith("file://")) {
    try {
      candidate = fileURLToPath(candidate);
    } catch {
      return "";
    }
  }
  if (!path.isAbsolute(candidate)) return "";
  try {
    return realpathSync(candidate);
  } catch {
    return path.resolve(candidate);
  }
}

function parseTranscriptChunk(
  content: string,
  ctx: TranscriptContext
): { records: TokenUsageRecord[]; consumedBytes: number } {
  const records: TokenUsageRecord[] = [];
  const lines = content.split("\n");
  let consumedBytes = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const isLast = i === lines.length - 1;
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (isLast && !line.trim()) {
      consumedBytes += lineBytes;
      break;
    }
    if (!line.trim()) {
      consumedBytes += lineBytes + (isLast ? 0 : 1);
      continue;
    }

    const entry = parseJsonObject(line);
    if (!entry) {
      // Torn trailing line from a live writer: roll back so next scan retries it.
      if (isLast) break;
      // Skip corrupt middle line so scanning stays unstuck.
      consumedBytes += lineBytes + 1;
      continue;
    }

    const record = toUsageRecord(entry, ctx, ctx.baseOffset + consumedBytes);
    if (record) records.push(record);
    consumedBytes += lineBytes + (isLast ? 0 : 1);
  }

  return { records, consumedBytes };
}

function toUsageRecord(
  entry: Record<string, unknown>,
  ctx: TranscriptContext,
  lineStartOffset: number
): TokenUsageRecord | null {
  if (entry.type !== "PLANNER_RESPONSE") return null;
  if (typeof entry.status === "string" && entry.status !== "DONE") return null;

  const inputTokens = nonNegativeNumber(entry.input_tokens);
  const outputTokens = nonNegativeNumber(entry.output_tokens);
  const cacheReadTokens = nonNegativeNumber(entry.cache_read_tokens);
  const cacheWriteTokens = nonNegativeNumber(entry.cache_write_tokens);
  const reasoningTokens = nonNegativeNumber(entry.reasoning_tokens);
  if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + reasoningTokens <= 0) {
    return null;
  }

  const requestId = typeof entry.step_index === "number" && Number.isFinite(entry.step_index)
    ? `${ctx.conversationId}:step:${Math.trunc(entry.step_index)}`
    : `${ctx.conversationId}:offset:${lineStartOffset}`;
  const modelId = typeof entry.model === "string" && entry.model.trim() ? entry.model.trim() : null;

  return {
    adapter: "agy",
    sessionId: ctx.conversationId,
    projectPath: ctx.projectPath,
    modelId,
    requestId,
    occurredAt: parseTimestamp(entry.created_at) ?? ctx.fallbackDate,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    sourceFile: ctx.transcriptPath
  };
}

function safeStatFile(filePath: string): { size: number; mtimeMs: number } | null {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return null;
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

function readChunk(filePath: string, fromBytes: number): string {
  try {
    return readFileSync(filePath).subarray(fromBytes).toString("utf8");
  } catch {
    return "";
  }
}

function readUtf8File(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function parseJsonObject(line: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(line) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseTimestamp(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function cursorKeyForPath(absolutePath: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? absolutePath.toLowerCase() : absolutePath;
}

function parseWatermark(watermark: string | null): Record<string, WatermarkEntry> {
  if (!watermark) return {};
  try {
    const parsed = JSON.parse(watermark) as unknown;
    if (!isRecord(parsed)) return {};
    const result: Record<string, WatermarkEntry> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!isRecord(value)) continue;
      const bytes = nonNegativeNumber(value.bytes);
      const mtimeMs = nonNegativeNumber(value.mtimeMs);
      result[key] = { bytes, mtimeMs };
    }
    return result;
  } catch {
    return {};
  }
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
