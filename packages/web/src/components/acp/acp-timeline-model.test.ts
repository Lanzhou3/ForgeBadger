import { describe, expect, it } from "vitest";

import type { AcpSessionDetail, AcpTimelineItem } from "@/lib/acp-api";
import {
  collapseContext,
  collectTouchedFiles,
  diffLines,
  diffStats,
  formatDuration,
  groupTimeline,
  mergeAcpDetail,
  shortPath,
  summarizeSteps,
} from "./acp-timeline-model";

function detail(timeline: AcpTimelineItem[], extra: Partial<AcpSessionDetail> = {}): AcpSessionDetail {
  return {
    id: "s1", projectId: "p", projectName: "P", agentId: "codex", agentLabel: "Codex", cliId: "codex", title: "",
    status: "idle", workingDir: "/w", workspaceKind: "project", live: true, canResume: false, pendingPermissionCount: 0,
    queuedCount: 0, turnCount: 1, createdAt: 1, updatedAt: 1, lastActivityAt: 1, revision: 1, remoteSessionId: "r",
    capabilities: { loadSession: false, image: false, embeddedContext: false }, authMethods: [], modes: null, models: null,
    configOptions: [], commands: [], plan: null, usage: null, queue: [], activeTurnId: null, turnStartedAt: null,
    timeline, timelineComplete: true, ...extra,
  };
}

const user = (id: string, turnId: string, rev = 1): AcpTimelineItem => ({ kind: "user", id, turnId, rev, createdAt: 1, text: "hi" });
const agent = (id: string, turnId: string, text: string, rev = 1): AcpTimelineItem => ({ kind: "agent", id, turnId, rev, createdAt: 1, text });
const edit = (id: string, turnId: string, oldText: string | null, newText: string): AcpTimelineItem => ({
  kind: "tool", id, turnId, rev: 1, createdAt: 1, updatedAt: 1, title: "Edit", toolKind: "edit", status: "completed",
  content: [{ type: "diff", path: "/w/src/a.ts", oldText, newText }], locations: [],
});

describe("mergeAcpDetail", () => {
  it("replaces changed items in place, appends new ones and keeps untouched identities", () => {
    const keep = user("u1", "t1");
    const prev = detail([keep, agent("a1", "t1", "Hel")]);
    const next = detail([agent("a1", "t1", "Hello", 3), agent("a2", "t1", "More", 3)], { revision: 3, timelineComplete: false });
    const merged = mergeAcpDetail(prev, next);
    expect(merged.timeline.map((item) => item.id)).toEqual(["u1", "a1", "a2"]);
    expect(merged.timeline[0]).toBe(keep);
    expect(merged.timeline[1]).toMatchObject({ text: "Hello" });
    expect(merged.revision).toBe(3);
    expect(merged.timelineComplete).toBe(true);
  });

  it("takes complete snapshots as-is and keeps the timeline on empty deltas", () => {
    const prev = detail([user("u1", "t1")]);
    expect(mergeAcpDetail(prev, detail([], { revision: 2, timelineComplete: false })).timeline).toBe(prev.timeline);
    const full = detail([user("u9", "t9")], { revision: 9 });
    expect(mergeAcpDetail(prev, full)).toBe(full);
  });
});

describe("groupTimeline", () => {
  it("groups items into turns and keeps between-turn notices standalone", () => {
    const blocks = groupTimeline([
      { kind: "notice", id: "n1", turnId: null, rev: 1, createdAt: 1, level: "info", code: "RESUMED", text: "" },
      user("u1", "t1"),
      agent("a1", "t1", "x"),
      { kind: "turn_end", id: "e1", turnId: "t1", rev: 1, createdAt: 1, stopReason: "end_turn", durationMs: 10 },
    ]);
    expect(blocks.map((block) => block.type)).toEqual(["notice", "turn"]);
    const turn = blocks[1]!;
    expect(turn.type === "turn" && turn.user?.id).toBe("u1");
    expect(turn.type === "turn" && turn.steps.map((step) => step.id)).toEqual(["a1"]);
    expect(turn.type === "turn" && turn.end?.stopReason).toBe("end_turn");
  });
});

describe("diff helpers", () => {
  it("produces a minimal line diff with line numbers", () => {
    const lines = diffLines("a\nb\nc\n", "a\nB\nc\nd\n");
    expect(lines.map((line) => `${line.type}:${line.text}`)).toEqual(["ctx:a", "del:b", "add:B", "ctx:c", "add:d"]);
    expect(lines.find((line) => line.text === "d")?.newNo).toBe(4);
    expect(diffStats("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual({ added: 2, removed: 1 });
    expect(diffStats(null, "x\ny")).toEqual({ added: 2, removed: 0 });
  });

  it("collapses long unchanged runs into gaps", () => {
    const old = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
    const next = old.replace("l15", "changed");
    const rows = collapseContext(diffLines(old, next));
    expect(rows.filter((row) => row.type === "gap")).toEqual([
      { type: "gap", hidden: 12 },
      { type: "gap", hidden: 11 },
    ]);
    expect(rows.some((row) => row.type === "add" && row.text === "changed")).toBe(true);
  });

  it("summarizes turns and collects edited files", () => {
    const steps = [edit("t-1", "t1", "a", "b"), edit("t-2", "t1", null, "x\ny")];
    const summary = summarizeSteps(steps as never);
    expect(summary).toEqual({ tools: 2, files: ["/w/src/a.ts"], added: 3, removed: 1 });
    expect(collectTouchedFiles(steps)).toEqual([{ path: "/w/src/a.ts", added: 3, removed: 1 }]);
  });

  it("formats paths and durations for dense UI", () => {
    expect(shortPath("/w/src/deep/file.ts", "/w")).toBe("…/deep/file.ts");
    expect(shortPath("/w/a.ts", "/w")).toBe("a.ts");
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(125_000)).toBe("2m 5s");
    expect(formatDuration(3_900_000)).toBe("1h 5m");
  });
});
