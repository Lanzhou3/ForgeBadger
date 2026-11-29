import type {
  AcpNoticeItem,
  AcpSessionDetail,
  AcpTimelineItem,
  AcpToolContent,
  AcpToolItem,
  AcpTurnEndItem,
  AcpUserItem,
} from "@/lib/acp-api";

/**
 * Folds a delta response into the detail we already hold. The server only
 * appends timeline items and updates them in place (stamping `rev`), so a
 * delta is "replace by id, append the rest" in server order.
 */
export function mergeAcpDetail(prev: AcpSessionDetail | undefined, next: AcpSessionDetail): AcpSessionDetail {
  if (!prev || next.timelineComplete || prev.id !== next.id) return next;
  if (next.timeline.length === 0) return { ...next, timeline: prev.timeline, timelineComplete: true };
  const index = new Map(prev.timeline.map((item, i) => [item.id, i] as const));
  const timeline = prev.timeline.slice();
  for (const item of next.timeline) {
    const at = index.get(item.id);
    if (at === undefined) {
      index.set(item.id, timeline.length);
      timeline.push(item);
    } else {
      timeline[at] = item;
    }
  }
  return { ...next, timeline, timelineComplete: true };
}

export type AgentStep = Exclude<AcpTimelineItem, AcpUserItem | AcpTurnEndItem>;

export interface AcpTurnBlock {
  type: "turn";
  key: string;
  user: AcpUserItem | null;
  steps: AgentStep[];
  end: AcpTurnEndItem | null;
}

export interface AcpNoticeBlock {
  type: "notice";
  key: string;
  notice: AcpNoticeItem;
}

export type AcpBlock = AcpTurnBlock | AcpNoticeBlock;

/** Groups the flat timeline into turns (user message → agent steps → end). */
export function groupTimeline(timeline: readonly AcpTimelineItem[]): AcpBlock[] {
  const blocks: AcpBlock[] = [];
  const byTurn = new Map<string, AcpTurnBlock>();
  for (const item of timeline) {
    if (item.turnId === null) {
      if (item.kind === "notice") blocks.push({ type: "notice", key: item.id, notice: item });
      continue;
    }
    let block = byTurn.get(item.turnId);
    if (!block) {
      block = { type: "turn", key: item.turnId, user: null, steps: [], end: null };
      byTurn.set(item.turnId, block);
      blocks.push(block);
    }
    if (item.kind === "user") block.user = item;
    else if (item.kind === "turn_end") block.end = item;
    else block.steps.push(item);
  }
  return blocks;
}

export interface TurnSummary {
  tools: number;
  files: string[];
  added: number;
  removed: number;
}

export function summarizeSteps(steps: readonly AgentStep[]): TurnSummary {
  const files = new Set<string>();
  let tools = 0;
  let added = 0;
  let removed = 0;
  for (const step of steps) {
    if (step.kind !== "tool") continue;
    tools += 1;
    for (const content of step.content) {
      if (content.type !== "diff") continue;
      files.add(content.path);
      const stats = diffStats(content.oldText, content.newText);
      added += stats.added;
      removed += stats.removed;
    }
  }
  return { tools, files: [...files], added, removed };
}

/** Files the agent edited across the whole conversation, newest first. */
export function collectTouchedFiles(timeline: readonly AcpTimelineItem[]): Array<{ path: string; added: number; removed: number }> {
  const files = new Map<string, { path: string; added: number; removed: number }>();
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const item = timeline[i]!;
    if (item.kind !== "tool") continue;
    for (const content of item.content) {
      if (content.type !== "diff") continue;
      const stats = diffStats(content.oldText, content.newText);
      const entry = files.get(content.path) ?? { path: content.path, added: 0, removed: 0 };
      entry.added += stats.added;
      entry.removed += stats.removed;
      files.set(content.path, entry);
    }
  }
  return [...files.values()];
}

export type DiffLine = { type: "ctx" | "add" | "del"; text: string; oldNo?: number; newNo?: number };
export type DiffRow = DiffLine | { type: "gap"; hidden: number };

const MAX_LCS_CELLS = 2_000_000;

function splitLines(text: string | null): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Line diff: common prefix/suffix trimmed, LCS on the middle (bounded). */
export function diffLines(oldText: string | null, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i += 1) out.push({ type: "ctx", text: a[i]!, oldNo: i + 1, newNo: i + 1 });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length * midB.length > MAX_LCS_CELLS) {
    midA.forEach((text, i) => out.push({ type: "del", text, oldNo: start + i + 1 }));
    midB.forEach((text, i) => out.push({ type: "add", text, newNo: start + i + 1 }));
  } else {
    const n = midA.length;
    const m = midB.length;
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i]![j] = midA[i] === midB[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        out.push({ type: "ctx", text: midA[i]!, oldNo: start + i + 1, newNo: start + j + 1 });
        i += 1;
        j += 1;
      } else if (i < n && (j >= m || dp[i + 1]![j]! >= dp[i]![j + 1]!)) {
        // Deletions before additions, as unified diffs read.
        out.push({ type: "del", text: midA[i]!, oldNo: start + i + 1 });
        i += 1;
      } else {
        out.push({ type: "add", text: midB[j]!, newNo: start + j + 1 });
        j += 1;
      }
    }
  }
  const tailOffsetA = endA;
  const tailOffsetB = endB;
  for (let k = 0; k < a.length - endA; k += 1) {
    out.push({ type: "ctx", text: a[tailOffsetA + k]!, oldNo: tailOffsetA + k + 1, newNo: tailOffsetB + k + 1 });
  }
  return out;
}

/** Collapses unchanged runs longer than 2×context into a "gap" row. */
export function collapseContext(lines: readonly DiffLine[], context = 3): DiffRow[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.type === "ctx") return;
    for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k += 1) keep[k] = true;
  });
  if (!keep.includes(true)) return lines.slice(0, context * 2);
  const rows: DiffRow[] = [];
  let hidden = 0;
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (hidden > 0) rows.push({ type: "gap", hidden });
      hidden = 0;
      rows.push(line);
    } else {
      hidden += 1;
    }
  });
  if (hidden > 0) rows.push({ type: "gap", hidden });
  return rows;
}

export function diffStats(oldText: string | null, newText: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diffLines(oldText, newText)) {
    if (line.type === "add") added += 1;
    else if (line.type === "del") removed += 1;
  }
  return { added, removed };
}

/** A short path for chips: last two segments, relative to the workspace when possible. */
export function shortPath(path: string, workingDir?: string): string {
  let rel = path;
  if (workingDir && path.startsWith(workingDir)) rel = path.slice(workingDir.length).replace(/^[\\/]+/, "");
  const parts = rel.split(/[\\/]/).filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : parts.join("/") || rel;
}

export function relativePath(path: string, workingDir?: string): string {
  if (workingDir && path.startsWith(workingDir)) return path.slice(workingDir.length).replace(/^[\\/]+/, "") || path;
  return path;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function isToolActive(tool: AcpToolItem): boolean {
  return tool.status === "pending" || tool.status === "in_progress";
}

export function primaryToolContent(tool: AcpToolItem): AcpToolContent | undefined {
  return tool.content.find((c) => c.type === "diff") ?? tool.content[0];
}
