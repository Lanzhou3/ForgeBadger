import type { BrandStorage } from "@/lib/brand-storage";
import { sessionTabGroupColor, sessionTabGroupKey, type SessionTab } from "@/lib/session-tabs";

export type SplitLayout = "horizontal" | "vertical" | "grid";
export type SplitDropZone = "left" | "right" | "bottom";

export interface SplitGroup {
  id: string;
  /** 2..4 pane slots; empty string represents an unassigned picker slot. */
  sessionIds: string[];
  layout: SplitLayout;
  /** Percentage sizes (clamped 20..80): [primaryPct] for 2-pane, [colPct, rowPct] for grid. */
  ratios: number[];
  focusedSessionId: string;
  zoomedSessionId?: string | null;
  updatedAt: number;
}

const SESSION_SPLITS_KEY = "forgebadger.sessionSplits.v1";
export const SESSION_SPLITS_EVENT = "forgebadger-session-splits-changed";

const MIN_RATIO = 20;
const MAX_RATIO = 80;

export function clampSplitRatio(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, Math.round(value)));
}

function defaultRatiosFor(layout: SplitLayout): number[] {
  return layout === "grid" ? [50, 50] : [50];
}

function normalizeRatios(layout: SplitLayout, raw?: readonly number[]): number[] {
  if (layout === "grid") {
    return [clampSplitRatio(raw?.[0] ?? 50), clampSplitRatio(raw?.[1] ?? 50)];
  }
  return [clampSplitRatio(raw?.[0] ?? 50)];
}

function normalizeSlotList(sessionIds: readonly string[], layout: SplitLayout): string[] {
  const maxSlots = layout === "grid" ? 4 : 2;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of sessionIds) {
    if (result.length >= maxSlots) break;
    if (typeof id !== "string") continue;
    if (id === "") {
      result.push("");
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  while (layout !== "grid" && result.length < 2) {
    result.push("");
  }
  if (layout === "grid") {
    while (result.length < 2) result.push("");
  }
  return result;
}

function isSplitGroupRecord(value: unknown): value is SplitGroup {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    Array.isArray(record.sessionIds) &&
    (record.layout === "horizontal" || record.layout === "vertical" || record.layout === "grid") &&
    typeof record.focusedSessionId === "string" &&
    typeof record.updatedAt === "number"
  );
}

function normalizeGroups(groups: readonly SplitGroup[]): SplitGroup[] {
  const claimedSessions = new Set<string>();
  const normalized: SplitGroup[] = [];

  for (const group of groups) {
    const layout = group.layout;
    const deduplicated: string[] = [];
    for (const id of group.sessionIds) {
      if (typeof id !== "string") continue;
      if (id === "") {
        deduplicated.push("");
        continue;
      }
      if (claimedSessions.has(id)) continue;
      claimedSessions.add(id);
      deduplicated.push(id);
    }

    const sessionIds = normalizeSlotList(deduplicated, layout);
    const nonEmpty = sessionIds.filter(Boolean);
    if (nonEmpty.length === 0 || sessionIds.length < 2) {
      continue;
    }

    const focusedSessionId = nonEmpty.includes(group.focusedSessionId)
      ? group.focusedSessionId
      : nonEmpty[0]!;
    const zoomedSessionId =
      typeof group.zoomedSessionId === "string" && nonEmpty.includes(group.zoomedSessionId)
        ? group.zoomedSessionId
        : null;

    normalized.push({
      id: group.id,
      sessionIds,
      layout,
      ratios: normalizeRatios(layout, group.ratios),
      focusedSessionId,
      ...(zoomedSessionId ? { zoomedSessionId } : {}),
      updatedAt: group.updatedAt,
    });
  }

  return normalized;
}

export function readSplitGroups(
  storage: BrandStorage = window.localStorage,
): SplitGroup[] {
  try {
    const raw = storage.getItem(SESSION_SPLITS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeGroups(parsed.filter(isSplitGroupRecord));
  } catch {
    return [];
  }
}

export function writeSplitGroups(
  groups: readonly SplitGroup[],
  storage: BrandStorage = window.localStorage,
): SplitGroup[] {
  const normalized = normalizeGroups(groups);
  try {
    storage.setItem(SESSION_SPLITS_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota errors cleanly.
  }
  return normalized;
}

export function notifySessionSplitsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SESSION_SPLITS_EVENT));
}

export function findSplitGroupForSession(
  groups: readonly SplitGroup[],
  sessionId: string,
): SplitGroup | undefined {
  return groups.find((group) => group.sessionIds.includes(sessionId));
}

export interface SplitGroupProjectMeta {
  key: string;
  name: string;
  color: string;
}

export function splitGroupProjects(
  group: SplitGroup,
  tabs: readonly SessionTab[],
  unknownProjectLabel = "Project",
): SplitGroupProjectMeta[] {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const projects = new Map<string, SplitGroupProjectMeta>();
  for (const sessionId of group.sessionIds) {
    if (!sessionId) continue;
    const tab = byId.get(sessionId);
    if (!tab) continue;
    const key = sessionTabGroupKey(tab);
    if (projects.has(key)) continue;
    const name = tab.projectName ?? unknownProjectLabel;
    projects.set(key, {
      key,
      name,
      color: sessionTabGroupColor(name),
    });
  }
  return Array.from(projects.values());
}

export function isCrossProjectSplitGroup(
  group: SplitGroup,
  tabs: readonly SessionTab[],
): boolean {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const projectKeys = new Set<string>();
  for (const sessionId of group.sessionIds) {
    if (!sessionId) continue;
    const tab = byId.get(sessionId);
    if (!tab) continue;
    projectKeys.add(sessionTabGroupKey(tab));
    if (projectKeys.size >= 2) return true;
  }
  return false;
}

function makeGroupId(now: number, seed: string): string {
  return `split-${now.toString(36)}-${seed.slice(0, 6)}`;
}

/**
 * Detaches `sessionId` from whichever split group currently contains it.
 * Dissolves any group that ends up with fewer than 2 slots (or only 1 real session left).
 */
export function removeSessionFromSplit(
  groups: readonly SplitGroup[],
  sessionId: string,
  now = Date.now(),
): SplitGroup[] {
  if (!sessionId) return normalizeGroups(groups);
  const next: SplitGroup[] = [];
  for (const group of groups) {
    if (!group.sessionIds.includes(sessionId)) {
      next.push(group);
      continue;
    }
    const remaining = group.sessionIds.filter((id) => id !== sessionId);
    const nonEmpty = remaining.filter(Boolean);
    if (nonEmpty.length < 2) {
      continue;
    }
    const nextLayout: SplitLayout =
      nonEmpty.length <= 2 && group.layout === "grid" ? "horizontal" : group.layout;
    next.push({
      ...group,
      layout: nextLayout,
      ratios: normalizeRatios(nextLayout, group.ratios),
      sessionIds: remaining,
      focusedSessionId:
        group.focusedSessionId === sessionId ? nonEmpty[0]! : group.focusedSessionId,
      zoomedSessionId: group.zoomedSessionId === sessionId ? null : group.zoomedSessionId ?? null,
      updatedAt: now,
    });
  }
  return normalizeGroups(next);
}

export function removeSlotFromSplitGroup(
  groups: readonly SplitGroup[],
  groupId: string,
  slotIndex: number,
  now = Date.now(),
): SplitGroup[] {
  const next: SplitGroup[] = [];
  for (const group of groups) {
    if (group.id !== groupId) {
      next.push(group);
      continue;
    }
    const remaining = group.sessionIds.filter((_, idx) => idx !== slotIndex);
    const nonEmpty = remaining.filter(Boolean);
    if (remaining.length < 2 || nonEmpty.length === 0) {
      continue;
    }
    if (nonEmpty.length === 1 && group.sessionIds[slotIndex] !== "") {
      // Closing the last real peer dissolves back to single-pane cleanly.
      continue;
    }
    const nextLayout: SplitLayout =
      remaining.length <= 2 && group.layout === "grid" ? "horizontal" : group.layout;
    const removedId = group.sessionIds[slotIndex];
    next.push({
      ...group,
      layout: nextLayout,
      ratios: normalizeRatios(nextLayout, group.ratios),
      sessionIds: remaining,
      focusedSessionId:
        removedId && group.focusedSessionId === removedId ? nonEmpty[0]! : group.focusedSessionId,
      zoomedSessionId:
        removedId && group.zoomedSessionId === removedId ? null : group.zoomedSessionId ?? null,
      updatedAt: now,
    });
  }
  return normalizeGroups(next);
}

export function dissolveSplitGroup(
  groups: readonly SplitGroup[],
  groupId: string,
): SplitGroup[] {
  return normalizeGroups(groups.filter((group) => group.id !== groupId));
}

export function createOrAddToSplit(
  groups: readonly SplitGroup[],
  anchorId: string,
  targetId: string,
  options: { position?: SplitDropZone; layout?: SplitLayout; now?: number } = {},
): SplitGroup[] {
  const now = options.now ?? Date.now();
  if (!anchorId || anchorId === targetId) return normalizeGroups(groups);

  // Detach targetId from any unrelated group first.
  let working = targetId ? removeSessionFromSplit(groups, targetId, now) : [...groups];
  const existing = findSplitGroupForSession(working, anchorId);

  if (!existing) {
    const layout: SplitLayout =
      options.position === "bottom"
        ? "vertical"
        : options.layout ?? "horizontal";
    const sessionIds =
      options.position === "left" ? [targetId, anchorId] : [anchorId, targetId];
    working.unshift({
      id: makeGroupId(now, anchorId),
      sessionIds,
      layout,
      ratios: defaultRatiosFor(layout),
      focusedSessionId: targetId || anchorId,
      zoomedSessionId: null,
      updatedAt: now,
    });
    return normalizeGroups(working);
  }

  working = working.map((group) => {
    if (group.id !== existing.id) return group;
    const nextIds = [...group.sessionIds];
    const emptyIdx = nextIds.indexOf("");
    if (emptyIdx >= 0 && targetId) {
      nextIds[emptyIdx] = targetId;
      return {
        ...group,
        sessionIds: nextIds,
        focusedSessionId: targetId,
        zoomedSessionId: null,
        updatedAt: now,
      };
    }

    if (nextIds.length < 4 && targetId) {
      if (options.position === "left") {
        nextIds.unshift(targetId);
      } else {
        nextIds.push(targetId);
      }
      const nextLayout: SplitLayout = nextIds.length > 2 ? "grid" : group.layout;
      return {
        ...group,
        layout: nextLayout,
        ratios: normalizeRatios(nextLayout, group.ratios),
        sessionIds: nextIds,
        focusedSessionId: targetId,
        zoomedSessionId: null,
        updatedAt: now,
      };
    }

    if (targetId) {
      // Group is already at 4 panes: replace the last non-anchor pane.
      let replaceIdx = -1;
      for (let i = nextIds.length - 1; i >= 0; i -= 1) {
        if (nextIds[i] !== anchorId) {
          replaceIdx = i;
          break;
        }
      }
      if (replaceIdx >= 0) {
        nextIds[replaceIdx] = targetId;
      }
    }
    return {
      ...group,
      sessionIds: nextIds,
      focusedSessionId: targetId || group.focusedSessionId,
      zoomedSessionId: null,
      updatedAt: now,
    };
  });

  return normalizeGroups(working);
}

export function swapSplitGroupPanes(
  groups: readonly SplitGroup[],
  groupId: string,
  indexA = 0,
  indexB = 1,
  now = Date.now(),
): SplitGroup[] {
  return normalizeGroups(
    groups.map((group) => {
      if (group.id !== groupId) return group;
      if (
        indexA < 0 ||
        indexB < 0 ||
        indexA >= group.sessionIds.length ||
        indexB >= group.sessionIds.length ||
        indexA === indexB
      ) {
        return group;
      }
      const nextIds = [...group.sessionIds];
      const temp = nextIds[indexA]!;
      nextIds[indexA] = nextIds[indexB]!;
      nextIds[indexB] = temp;
      return {
        ...group,
        sessionIds: nextIds,
        updatedAt: now,
      };
    }),
  );
}

export function setSplitGroupLayout(
  groups: readonly SplitGroup[],
  groupId: string,
  layout: SplitLayout,
  now = Date.now(),
): SplitGroup[] {
  return normalizeGroups(
    groups.map((group) => {
      if (group.id !== groupId) return group;
      const maxSlots = layout === "grid" ? 4 : 2;
      const nonEmpty = group.sessionIds.filter(Boolean);
      const nextIds =
        layout === "grid"
          ? [...group.sessionIds]
          : nonEmpty.slice(0, maxSlots);
      while (layout !== "grid" && nextIds.length < 2) nextIds.push("");
      if (layout === "grid") {
        while (nextIds.length < 4 && nextIds.length < Math.max(3, group.sessionIds.length)) {
          nextIds.push("");
        }
      }
      return {
        ...group,
        layout,
        ratios: normalizeRatios(layout, group.ratios),
        sessionIds: nextIds,
        zoomedSessionId: null,
        updatedAt: now,
      };
    }),
  );
}

export function setSplitGroupRatios(
  groups: readonly SplitGroup[],
  groupId: string,
  ratios: readonly number[],
  now = Date.now(),
): SplitGroup[] {
  return normalizeGroups(
    groups.map((group) => {
      if (group.id !== groupId) return group;
      return {
        ...group,
        ratios: normalizeRatios(group.layout, ratios),
        updatedAt: now,
      };
    }),
  );
}

export function setSplitGroupFocus(
  groups: readonly SplitGroup[],
  groupId: string,
  sessionId: string,
): SplitGroup[] {
  if (!sessionId) return [...groups];
  return groups.map((group) => {
    if (group.id !== groupId || !group.sessionIds.includes(sessionId)) return group;
    if (group.focusedSessionId === sessionId) return group;
    return {
      ...group,
      focusedSessionId: sessionId,
    };
  });
}

export function toggleSplitGroupZoom(
  groups: readonly SplitGroup[],
  groupId: string,
  sessionId: string,
): SplitGroup[] {
  if (!sessionId) return [...groups];
  return groups.map((group) => {
    if (group.id !== groupId || !group.sessionIds.includes(sessionId)) return group;
    const nextZoom = group.zoomedSessionId === sessionId ? null : sessionId;
    return {
      ...group,
      focusedSessionId: sessionId,
      zoomedSessionId: nextZoom,
    };
  });
}

export function replaceSplitGroupSlot(
  groups: readonly SplitGroup[],
  groupId: string,
  slotIndex: number,
  newSessionId: string,
  now = Date.now(),
): SplitGroup[] {
  let working = newSessionId ? removeSessionFromSplit(groups, newSessionId, now) : [...groups];
  working = working.map((group) => {
    if (group.id !== groupId) return group;
    if (slotIndex < 0 || slotIndex >= group.sessionIds.length) return group;
    const nextIds = [...group.sessionIds];
    nextIds[slotIndex] = newSessionId;
    return {
      ...group,
      sessionIds: nextIds,
      focusedSessionId: newSessionId || group.focusedSessionId,
      zoomedSessionId: null,
      updatedAt: now,
    };
  });
  return normalizeGroups(working);
}

export function pruneSplitGroups(
  groups: readonly SplitGroup[],
  validSessionIds: ReadonlySet<string>,
): SplitGroup[] {
  const next: SplitGroup[] = [];
  for (const group of groups) {
    const filtered = group.sessionIds.filter((id) => id === "" || validSessionIds.has(id));
    const nonEmpty = filtered.filter(Boolean);
    if (nonEmpty.length < 2) continue;
    next.push({
      ...group,
      sessionIds: filtered,
      focusedSessionId: nonEmpty.includes(group.focusedSessionId)
        ? group.focusedSessionId
        : nonEmpty[0]!,
      zoomedSessionId:
        group.zoomedSessionId && nonEmpty.includes(group.zoomedSessionId)
          ? group.zoomedSessionId
          : null,
    });
  }
  return normalizeGroups(next);
}
