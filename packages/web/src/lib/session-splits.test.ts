import { describe, expect, it } from "vitest";

import type { BrandStorage } from "@/lib/brand-storage";
import type { SessionTab } from "@/lib/session-tabs";
import {
  clampSplitRatio,
  createOrAddToSplit,
  dissolveSplitGroup,
  findSplitGroupForSession,
  isCrossProjectSplitGroup,
  pruneSplitGroups,
  readSplitGroups,
  removeSessionFromSplit,
  removeSlotFromSplitGroup,
  replaceSplitGroupSlot,
  setSplitGroupFocus,
  setSplitGroupLayout,
  setSplitGroupRatios,
  splitGroupProjects,
  swapSplitGroupPanes,
  toggleSplitGroupZoom,
  writeSplitGroups,
} from "./session-splits";

function memoryStorage(): BrandStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

const tabs: SessionTab[] = [
  { id: "s1", label: "Claude", projectId: "p1", projectName: "Alpha", aiTool: "claude", updatedAt: 1 },
  { id: "s2", label: "Codex", projectId: "p1", projectName: "Alpha", aiTool: "codex", updatedAt: 2 },
  { id: "s3", label: "Grok", projectId: "p2", projectName: "Beta", aiTool: "grok", updatedAt: 3 },
  { id: "s4", label: "Agy", projectId: "p3", projectName: "Gamma", aiTool: "agy", updatedAt: 4 },
];

describe("session-splits state store", () => {
  it("creates, adds up to 4 panes (auto-upgrading to grid), swaps, resizes, zooms, and dissolves cleanly", () => {
    const storage = memoryStorage();
    let groups = createOrAddToSplit([], "s1", "s2", { position: "right", now: 100 });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.sessionIds).toEqual(["s1", "s2"]);
    expect(groups[0]?.layout).toBe("horizontal");
    expect(isCrossProjectSplitGroup(groups[0]!, tabs)).toBe(false);

    // Adding a 3rd session from another project turns it into a cross-project grid split.
    groups = createOrAddToSplit(groups, "s1", "s3", { now: 200 });
    expect(groups[0]?.layout).toBe("grid");
    expect(groups[0]?.sessionIds).toEqual(["s1", "s2", "s3"]);
    expect(isCrossProjectSplitGroup(groups[0]!, tabs)).toBe(true);
    expect(splitGroupProjects(groups[0]!, tabs).map((p) => p.name)).toEqual(["Alpha", "Beta"]);

    // Swap first two panes and clamp ratios.
    groups = swapSplitGroupPanes(groups, groups[0]!.id, 0, 1);
    expect(groups[0]?.sessionIds).toEqual(["s2", "s1", "s3"]);
    groups = setSplitGroupRatios(groups, groups[0]!.id, [5, 95]);
    expect(groups[0]?.ratios).toEqual([20, 80]);
    expect(clampSplitRatio(Number.NaN)).toBe(50);

    // Focus and toggle Zed-style zoom.
    groups = setSplitGroupFocus(groups, groups[0]!.id, "s3");
    expect(groups[0]?.focusedSessionId).toBe("s3");
    groups = toggleSplitGroupZoom(groups, groups[0]!.id, "s3");
    expect(groups[0]?.zoomedSessionId).toBe("s3");
    groups = toggleSplitGroupZoom(groups, groups[0]!.id, "s3");
    expect(groups[0]?.zoomedSessionId).toBeNull();

    // Persist and reload cleanly.
    writeSplitGroups(groups, storage);
    const reloaded = readSplitGroups(storage);
    expect(reloaded[0]?.sessionIds).toEqual(["s2", "s1", "s3"]);

    // Dissolve clears group cleanly.
    expect(dissolveSplitGroup(reloaded, reloaded[0]!.id)).toEqual([]);
  });

  it("isolates multiple independent split groups and restores individual tabs when a member is removed or closed", () => {
    let groups = createOrAddToSplit([], "s1", "s3", { position: "bottom", now: 100 });
    expect(groups[0]?.layout).toBe("vertical");
    groups = createOrAddToSplit(groups, "s2", "s4", { position: "left", now: 200 });
    expect(groups).toHaveLength(2);
    expect(findSplitGroupForSession(groups, "s1")?.id).not.toBe(
      findSplitGroupForSession(groups, "s2")?.id,
    );

    // Moving s3 into the second group removes it from the first (dissolving group 1 since only s1 remains).
    groups = replaceSplitGroupSlot(groups, findSplitGroupForSession(groups, "s2")!.id, 0, "s3");
    expect(groups).toHaveLength(1);
    expect(groups[0]?.sessionIds).toEqual(["s3", "s2"]);

    // Removing s2 dissolves the group completely without leaving singletons behind.
    groups = removeSessionFromSplit(groups, "s2");
    expect(groups).toEqual([]);
  });

  it("supports empty placeholder slots, layout changes, and dead-session pruning", () => {
    let groups = createOrAddToSplit([], "s1", "", { layout: "horizontal", now: 10 });
    expect(groups[0]?.sessionIds).toEqual(["s1", ""]);

    groups = replaceSplitGroupSlot(groups, groups[0]!.id, 1, "s3");
    expect(groups[0]?.sessionIds).toEqual(["s1", "s3"]);

    groups = setSplitGroupLayout(groups, groups[0]!.id, "vertical");
    expect(groups[0]?.layout).toBe("vertical");

    // Removing slot 1 dissolves group back to single-pane.
    expect(removeSlotFromSplitGroup(groups, groups[0]!.id, 1)).toEqual([]);

    // Pruning drops invalid sessions.
    const valid = new Set(["s1"]);
    expect(pruneSplitGroups(groups, valid)).toEqual([]);
  });
});
