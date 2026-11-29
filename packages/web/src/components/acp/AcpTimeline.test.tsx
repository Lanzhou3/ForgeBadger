// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AcpSessionDetail, AcpTimelineItem } from "@/lib/acp-api";
import { AcpTimeline } from "./AcpTimeline";

vi.mock("@/hooks/use-language", () => ({
  useLanguage: () => ({ language: "en", t: (key: string) => key }),
}));

function detail(timeline: AcpTimelineItem[], extra: Partial<AcpSessionDetail> = {}): AcpSessionDetail {
  return {
    id: "s1", projectId: "p", projectName: "P", agentId: "codex", agentLabel: "Codex", cliId: "codex", title: "",
    status: "awaiting_permission", workingDir: "/w", workspaceKind: "project", live: true, canResume: false,
    pendingPermissionCount: 1, queuedCount: 0, turnCount: 1, createdAt: 1, updatedAt: 1, lastActivityAt: 1, revision: 5,
    remoteSessionId: "r", capabilities: { loadSession: true, image: false, embeddedContext: false }, authMethods: [],
    modes: null, models: null, configOptions: [], commands: [], plan: null, usage: null, queue: [],
    activeTurnId: "t1", turnStartedAt: 0, timeline, timelineComplete: true, ...extra,
  };
}

const base = { turnId: "t1", rev: 1, createdAt: 1 };
const timeline: AcpTimelineItem[] = [
  { ...base, kind: "user", id: "u1", text: "Fix the bug" },
  { ...base, kind: "tool", id: "tc1", title: "Edit a.ts", toolKind: "edit", status: "pending", updatedAt: 1,
    content: [{ type: "diff", path: "/w/a.ts", oldText: "old", newText: "new" }], locations: [{ path: "/w/a.ts", line: 3 }] },
  { ...base, kind: "permission", id: "p1", title: "Edit a.ts", toolCallId: "tc1", state: "pending",
    options: [
      { optionId: "once", name: "Allow", kind: "allow_once" },
      { optionId: "always", name: "Always", kind: "allow_always" },
      { optionId: "no", name: "Reject", kind: "reject_once" },
    ] },
];

describe("AcpTimeline", () => {
  afterEach(cleanup);

  it("renders the permission card with the diff preview and labelled options", () => {
    render(<AcpTimeline detail={detail(timeline)} now={1000} onRespond={vi.fn()} respondPending={false} />);
    expect(screen.getByRole("alertdialog", { name: "Codex wants to run an action" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Allow once/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Always allow/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Reject/ })).toBeTruthy();
    expect(screen.getAllByText("a.ts").length).toBeGreaterThan(0);
    expect(screen.getByText("Fix the bug")).toBeTruthy();
  });

  it("answers with number keys and Escape, but never while typing", () => {
    const onRespond = vi.fn();
    render(
      <>
        <textarea aria-label="composer" />
        <AcpTimeline detail={detail(timeline)} now={1000} onRespond={onRespond} respondPending={false} />
      </>,
    );
    fireEvent.keyDown(screen.getByLabelText("composer"), { key: "2" });
    expect(onRespond).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "2" });
    expect(onRespond).toHaveBeenLastCalledWith({ requestId: "p1", optionId: "always" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onRespond).toHaveBeenLastCalledWith({ requestId: "p1", optionId: "no" });
  });

  it("collapses resolved permissions and shows a turn summary", () => {
    const done: AcpTimelineItem[] = [
      timeline[0]!,
      { ...(timeline[1] as Extract<AcpTimelineItem, { kind: "tool" }>), status: "completed" },
      { ...(timeline[2] as Extract<AcpTimelineItem, { kind: "permission" }>), state: "approved", chosenOptionId: "once" },
      { ...base, kind: "agent", id: "a1", text: "All fixed." },
      { ...base, kind: "turn_end", id: "e1", stopReason: "end_turn", durationMs: 42_000 },
    ];
    render(
      <AcpTimeline
        detail={detail(done, { status: "idle", activeTurnId: null, pendingPermissionCount: 0 })}
        now={1000}
        onRespond={vi.fn()}
        respondPending={false}
      />,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText("Allowed")).toBeTruthy();
    expect(screen.getByText("All fixed.")).toBeTruthy();
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText(/42s/)).toBeTruthy();
    expect(screen.getByText(/1 actions/)).toBeTruthy();
  });
});
