// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LanguageProvider } from "@/hooks/use-language";
import type { Session } from "@/lib/api";
import type { SessionTab } from "@/lib/session-tabs";
import { SessionSplitPane } from "./SessionSplitPane";

const { connectSessionMock, terminalViewMock } = vi.hoisted(() => ({
  connectSessionMock: vi.fn(),
  terminalViewMock: vi.fn(({ sessionId, attachToken }: { sessionId: string; attachToken: string }) => (
    <div data-testid="mock-terminal">{`${sessionId}:${attachToken}`}</div>
  )),
}));

vi.mock("@/lib/api", () => ({
  connectSession: connectSessionMock,
}));

vi.mock("@/components/terminal-view", () => ({
  TerminalView: terminalViewMock,
}));

const openTabs: SessionTab[] = [
  {
    id: "s-primary",
    label: "Primary",
    projectId: "p1",
    projectName: "Alpha Project",
    aiTool: "claude",
    status: "running",
    updatedAt: 100,
  },
  {
    id: "s-beta",
    label: "Beta Task",
    projectId: "p2",
    projectName: "Beta Project",
    aiTool: "codex",
    status: "running",
    updatedAt: 200,
  },
];

const allSessions: Session[] = [
  {
    id: "s-primary",
    projectId: "p1",
    projectName: "Alpha Project",
    name: "Primary",
    aiTool: "claude",
    status: "running",
    createdAt: "2026-11-29T00:00:00Z",
  },
  {
    id: "s-beta",
    projectId: "p2",
    projectName: "Beta Project",
    name: "Beta Task",
    aiTool: "codex",
    status: "running",
    workspaceKind: "worktree",
    workspaceBranch: "forgebadger/session-s-beta",
    createdAt: "2026-11-29T00:00:00Z",
  },
];

describe("SessionSplitPane", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connectSessionMock.mockResolvedValue({
      session: {
        ...allSessions[1]!,
        attachToken: "attach-beta-123",
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("handles quick-pick cross-project session, focus indicator, swap, zoom, and close", async () => {
    const onSelectSession = vi.fn();
    const onClosePane = vi.fn();
    const onFocusPane = vi.fn();
    const onSwapPane = vi.fn();
    const onToggleZoom = vi.fn();

    const { rerender } = render(
      <LanguageProvider>
        <SessionSplitPane
          paneIndex={1}
          sessionId=""
          authToken="jwt-token"
          focused={false}
          zoomed={false}
          canSwap
          usedSessionIds={new Set(["s-primary"])}
          availableTabs={openTabs}
          allSessions={allSessions}
          onFocusPane={onFocusPane}
          onSelectSession={onSelectSession}
          onPromoteToPrimary={vi.fn()}
          onSwapPane={onSwapPane}
          onToggleZoom={onToggleZoom}
          onClosePane={onClosePane}
        />
      </LanguageProvider>,
    );

    const betaQuickPick = screen.getByRole("button", { name: /Beta Project.*Beta Task/ });
    fireEvent.click(betaQuickPick);
    expect(onSelectSession).toHaveBeenCalledWith("s-beta");

    rerender(
      <LanguageProvider>
        <SessionSplitPane
          paneIndex={1}
          sessionId="s-beta"
          authToken="jwt-token"
          focused
          zoomed={false}
          canSwap
          usedSessionIds={new Set(["s-primary", "s-beta"])}
          availableTabs={openTabs}
          allSessions={allSessions}
          onFocusPane={onFocusPane}
          onSelectSession={onSelectSession}
          onPromoteToPrimary={vi.fn()}
          onSwapPane={onSwapPane}
          onToggleZoom={onToggleZoom}
          onClosePane={onClosePane}
        />
      </LanguageProvider>,
    );

    await waitFor(() => {
      expect(connectSessionMock).toHaveBeenCalledWith("s-beta");
      expect(screen.getByTestId("mock-terminal").textContent).toBe("s-beta:attach-beta-123");
      expect(screen.getByText("forgebadger/session-s-beta")).toBeTruthy();
      expect(screen.getByTestId("split-pane-1").getAttribute("data-focused")).toBe("true");
    });

    fireEvent.click(screen.getByRole("button", { name: /互换窗格|Swap panes/ }));
    expect(onSwapPane).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /放大此窗格|Maximize pane/ }));
    expect(onToggleZoom).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /关闭此分屏|Close split pane/ }));
    expect(onClosePane).toHaveBeenCalledTimes(1);
  });
});
