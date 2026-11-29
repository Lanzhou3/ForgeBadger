import fs from "node:fs";

import { SessionRepository } from "../db/repositories/session-repository.js";
import type { Database } from "../db/types.js";
import type { ForgeBadgerEventBus } from "./event-bus.js";
import { inspectDirectoryGitSummaryCached } from "./project-git.js";

export type AttentionCategory =
  | "copilot_approval"
  | "fleet_approval"
  | "session_permission"
  | "session_error"
  | "session_completed"
  | "worktree_changes"
  | "fleet_paused";

export type AttentionUrgency = "urgent" | "high" | "normal";

export interface AttentionInboxItem {
  itemKey: string;
  category: AttentionCategory;
  urgency: AttentionUrgency;
  priorityScore: number;
  title: string;
  subtitle: string;
  href: string;
  projectId?: string;
  projectName?: string;
  sessionId?: string;
  fleetId?: string;
  branch?: string;
  updatedAt: number;
  snoozedUntil?: number;
}

export interface AttentionInboxCounts {
  total: number;
  urgent: number;
  high: number;
  normal: number;
  snoozed: number;
}

export interface AttentionInboxData {
  items: AttentionInboxItem[];
  counts: AttentionInboxCounts;
  snapshotAt: number;
}

interface TriageRow {
  item_key: string;
  state: "snoozed" | "dismissed";
  snooze_until: number | null;
  updated_at: number;
}

function toEpochMs(raw: number | null | undefined, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return fallback;
  return raw < 1_000_000_000_000 ? raw * 1000 : raw;
}

function hasTable(db: Database, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
  );
}

function listTriageMap(db: Database, userId: string): Map<string, TriageRow> {
  const map = new Map<string, TriageRow>();
  if (!hasTable(db, "attention_triage")) return map;
  const rows = db
    .prepare(
      "SELECT item_key, state, snooze_until, updated_at FROM attention_triage WHERE user_id = ?",
    )
    .all(userId) as TriageRow[];
  for (const row of rows) {
    map.set(row.item_key, row);
  }
  return map;
}

export function snoozeAttentionItem(
  db: Database,
  userId: string,
  itemKey: string,
  durationMinutes = 30,
): { itemKey: string; state: "snoozed"; snoozeUntil: number } {
  const now = Date.now();
  const clampedMinutes = Math.max(5, Math.min(1440, Math.trunc(durationMinutes)));
  const snoozeUntil = now + clampedMinutes * 60_000;
  db.prepare(
    `INSERT INTO attention_triage (user_id, item_key, state, snooze_until, updated_at)
     VALUES (?, ?, 'snoozed', ?, ?)
     ON CONFLICT(user_id, item_key) DO UPDATE SET
       state = 'snoozed',
       snooze_until = excluded.snooze_until,
       updated_at = excluded.updated_at`,
  ).run(userId, itemKey, snoozeUntil, now);
  return { itemKey, state: "snoozed", snoozeUntil };
}

export function dismissAttentionItem(
  db: Database,
  userId: string,
  itemKey: string,
): { itemKey: string; state: "dismissed" } {
  const now = Date.now();
  db.prepare(
    `INSERT INTO attention_triage (user_id, item_key, state, snooze_until, updated_at)
     VALUES (?, ?, 'dismissed', NULL, ?)
     ON CONFLICT(user_id, item_key) DO UPDATE SET
       state = 'dismissed',
       snooze_until = NULL,
       updated_at = excluded.updated_at`,
  ).run(userId, itemKey, now);
  return { itemKey, state: "dismissed" };
}

export function restoreAttentionItem(
  db: Database,
  userId: string,
  itemKey: string,
): { itemKey: string; restored: boolean } {
  const info = db
    .prepare("DELETE FROM attention_triage WHERE user_id = ? AND item_key = ?")
    .run(userId, itemKey);
  return { itemKey, restored: info.changes > 0 };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function buildAttentionInbox(
  db: Database,
  userId: string,
  eventBus?: ForgeBadgerEventBus,
  options: { includeSnoozed?: boolean } = {},
): Promise<AttentionInboxData> {
  const now = Date.now();
  const candidates: AttentionInboxItem[] = [];

  // 1. Copilot pending approvals & Fleet deferred approvals
  if (hasTable(db, "copilot_pending_actions") && hasTable(db, "copilot_runs")) {
    const actionRows = db
      .prepare(
        `SELECT a.id, a.tool, a.status, a.created_at, a.updated_at,
                r.conversation_id, r.goal_id,
                c.title AS conversation_title, c.project_id AS conversation_project_id,
                f.id AS fleet_id, f.title AS fleet_title, f.project_id AS fleet_project_id
         FROM copilot_pending_actions a
         JOIN copilot_runs r ON r.id = a.run_id AND r.user_id = a.user_id
         LEFT JOIN copilot_conversations c ON c.id = r.conversation_id AND c.user_id = a.user_id
         LEFT JOIN fleets f ON f.id = r.goal_id AND f.user_id = a.user_id
         WHERE a.user_id = ? AND a.status IN ('pending', 'deferred')
         ORDER BY a.updated_at DESC
         LIMIT 50`,
      )
      .all(userId) as Array<{
        id: string;
        tool: string;
        status: string;
        created_at: number;
        updated_at: number;
        conversation_id: string;
        goal_id: string | null;
        conversation_title: string | null;
        conversation_project_id: string | null;
        fleet_id: string | null;
        fleet_title: string | null;
        fleet_project_id: string | null;
      }>;

    for (const row of actionRows) {
      const isDeferredFleet = row.status === "deferred" && Boolean(row.fleet_id);
      const projectId = row.fleet_project_id ?? row.conversation_project_id ?? undefined;
      candidates.push({
        itemKey: `approval:${row.id}`,
        category: isDeferredFleet ? "fleet_approval" : "copilot_approval",
        urgency: "urgent",
        priorityScore: isDeferredFleet ? 95 : 100,
        title: isDeferredFleet
          ? `Fleet approval: ${row.tool}`
          : `Copilot approval: ${row.tool}`,
        subtitle: row.fleet_title || row.conversation_title || "Action awaits owner confirmation",
        href: row.fleet_id
          ? `/fleet/${encodeURIComponent(row.fleet_id)}`
          : `/copilot?conversation=${encodeURIComponent(row.conversation_id)}`,
        ...(projectId ? { projectId } : {}),
        ...(row.fleet_id ? { fleetId: row.fleet_id } : {}),
        updatedAt: toEpochMs(row.updated_at ?? row.created_at, now),
      });
    }
  }

  // 2. Unread session permission / failure / completion notifications (latest per session+type)
  if (hasTable(db, "notifications")) {
    const notifRows = db
      .prepare(
        `SELECT n.id, n.type, n.message, n.href, n.session_id, n.created_at,
                s.name AS session_name, s.ai_tool, s.project_id, p.name AS project_name
         FROM notifications n
         LEFT JOIN sessions s ON s.id = n.session_id AND s.user_id = n.user_id
         LEFT JOIN projects p ON p.id = s.project_id AND p.user_id = n.user_id
         WHERE n.user_id = ? AND n.is_read = 0 AND n.session_id IS NOT NULL
           AND n.type IN ('permission_prompt', 'task_failed', 'task_completed')
         ORDER BY n.created_at DESC
         LIMIT 60`,
      )
      .all(userId) as Array<{
        id: string;
        type: string;
        message: string;
        href: string;
        session_id: string;
        created_at: number;
        session_name: string | null;
        ai_tool: string | null;
        project_id: string | null;
        project_name: string | null;
      }>;

    const seenSessionNotifs = new Set<string>();
    for (const row of notifRows) {
      const dedupeKey = `${row.session_id}:${row.type}`;
      if (seenSessionNotifs.has(dedupeKey)) continue;
      seenSessionNotifs.add(dedupeKey);

      const category: AttentionCategory =
        row.type === "permission_prompt"
          ? "session_permission"
          : row.type === "task_failed"
            ? "session_error"
            : "session_completed";
      const urgency: AttentionUrgency =
        row.type === "permission_prompt"
          ? "urgent"
          : row.type === "task_failed"
            ? "high"
            : "normal";
      const priorityScore =
        row.type === "permission_prompt" ? 98 : row.type === "task_failed" ? 82 : 60;

      candidates.push({
        itemKey: `session_notif:${row.session_id}:${row.type}`,
        category,
        urgency,
        priorityScore,
        title: row.session_name
          ? `${row.session_name}${row.ai_tool ? ` (${row.ai_tool})` : ""}`
          : "CLI Session",
        subtitle: row.message,
        href: row.href || `/sessions/${encodeURIComponent(row.session_id)}`,
        ...(row.project_id ? { projectId: row.project_id } : {}),
        ...(row.project_name ? { projectName: row.project_name } : {}),
        sessionId: row.session_id,
        updatedAt: toEpochMs(row.created_at, now),
      });
    }
  }

  // 3. Session health (error/lost) and idle worktrees with unmerged working-tree edits
  const sessions = hasTable(db, "sessions") ? new SessionRepository(db, userId).list() : [];
  const worktreeCandidates: typeof sessions = [];
  for (const session of sessions) {
    if (session.status === "error" || session.status === "lost") {
      candidates.push({
        itemKey: `session_status:${session.id}`,
        category: "session_error",
        urgency: "high",
        priorityScore: 85,
        title: `${session.name} (${session.aiTool})`,
        subtitle:
          session.errorMessage ||
          (session.status === "lost"
            ? "Session runtime lost and needs restart"
            : "Session encountered an error"),
        href: `/sessions/${encodeURIComponent(session.id)}`,
        projectId: session.projectId,
        ...(session.projectName ? { projectName: session.projectName } : {}),
        sessionId: session.id,
        ...(session.workspaceBranch ? { branch: session.workspaceBranch } : {}),
        updatedAt: session.updatedAt instanceof Date ? session.updatedAt.getTime() : now,
      });
      continue;
    }

    if (
      session.workspaceKind === "worktree" &&
      session.workingDir &&
      fs.existsSync(session.workingDir)
    ) {
      const workState = eventBus?.getSessionWorkState(userId, session.id);
      if (workState?.state !== "working") {
        worktreeCandidates.push(session);
      }
    }
  }

  if (worktreeCandidates.length > 0) {
    const summaries = await mapWithConcurrency(worktreeCandidates.slice(0, 20), 4, async (session) => {
      try {
        const summary = await inspectDirectoryGitSummaryCached(session.workingDir);
        return { session, summary };
      } catch {
        return { session, summary: { isGitRepo: false, branch: null, changedCount: 0 } };
      }
    });
    for (const { session, summary } of summaries) {
      if (!summary.isGitRepo || summary.changedCount <= 0) continue;
      candidates.push({
        itemKey: `worktree_changes:${session.id}`,
        category: "worktree_changes",
        urgency: "normal",
        priorityScore: 50,
        title: `${session.name} · ${summary.changedCount} uncommitted file(s)`,
        subtitle: session.workspaceBranch
          ? `Worktree ${session.workspaceBranch} ready for review or merge`
          : "Isolated worktree has pending changes",
        href: `/sessions/${encodeURIComponent(session.id)}`,
        projectId: session.projectId,
        ...(session.projectName ? { projectName: session.projectName } : {}),
        sessionId: session.id,
        ...(session.workspaceBranch ? { branch: session.workspaceBranch } : {}),
        updatedAt: session.updatedAt instanceof Date ? session.updatedAt.getTime() : now,
      });
    }
  }

  // 4. Paused fleets requiring attention
  if (hasTable(db, "fleets")) {
    const pausedFleets = db
      .prepare(
        `SELECT f.id, f.title, f.project_id, f.paused_reason, f.updated_at, p.name AS project_name
         FROM fleets f
         LEFT JOIN projects p ON p.id = f.project_id AND p.user_id = f.user_id
         WHERE f.user_id = ? AND f.status = 'paused' AND f.paused_reason IS NOT NULL
         ORDER BY f.updated_at DESC
         LIMIT 20`,
      )
      .all(userId) as Array<{
        id: string;
        title: string;
        project_id: string;
        paused_reason: string;
        updated_at: number;
        project_name: string | null;
      }>;

    for (const fleet of pausedFleets) {
      candidates.push({
        itemKey: `fleet_paused:${fleet.id}`,
        category: "fleet_paused",
        urgency: "high",
        priorityScore: 75,
        title: `Fleet paused: ${fleet.title}`,
        subtitle: `Paused (${fleet.paused_reason})`,
        href: `/fleet/${encodeURIComponent(fleet.id)}`,
        projectId: fleet.project_id,
        ...(fleet.project_name ? { projectName: fleet.project_name } : {}),
        fleetId: fleet.id,
        updatedAt: toEpochMs(fleet.updated_at, now),
      });
    }
  }

  // Apply per-user Snooze / Dismiss triage
  const triage = listTriageMap(db, userId);
  const visible: AttentionInboxItem[] = [];
  let snoozedCount = 0;

  for (const item of candidates) {
    const entry = triage.get(item.itemKey);
    if (entry?.state === "dismissed") {
      continue;
    }
    if (entry?.state === "snoozed" && entry.snooze_until !== null && entry.snooze_until > now) {
      snoozedCount += 1;
      if (options.includeSnoozed) {
        visible.push({ ...item, snoozedUntil: entry.snooze_until });
      }
      continue;
    }
    visible.push(item);
  }

  visible.sort((a, b) => b.priorityScore - a.priorityScore || b.updatedAt - a.updatedAt);
  const items = visible.slice(0, 100);

  let urgent = 0;
  let high = 0;
  let normal = 0;
  for (const item of items) {
    if (item.snoozedUntil && item.snoozedUntil > now) continue;
    if (item.urgency === "urgent") urgent += 1;
    else if (item.urgency === "high") high += 1;
    else normal += 1;
  }

  return {
    items,
    counts: {
      total: urgent + high + normal,
      urgent,
      high,
      normal,
      snoozed: snoozedCount,
    },
    snapshotAt: now,
  };
}
