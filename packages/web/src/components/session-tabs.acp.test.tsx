// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { LanguageProvider } from "@/hooks/use-language";
import { writeSessionTabs, type SessionTab } from "@/lib/session-tabs";
import { SessionTabs } from "./session-tabs";

const { pushMock, workSnapshotMock, acpListMock } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  workSnapshotMock: vi.fn(),
  acpListMock: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  getSessionWorkStates: workSnapshotMock,
}));

// The strip reads chat sessions from the shared list hook; the board uses the
// same query, so one stubbed list covers status and permission badges.
vi.mock("@/components/acp/use-acp-session", () => ({
  useAcpSessionList: (enabled: boolean) => ({ data: enabled ? acpListMock() : [] }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => "/sessions/acp/chat-1",
}));

vi.mock("@/lib/toast", () => ({ toast: { info: vi.fn() } }));

function seedTabs(tabs: SessionTab[]) {
  writeSessionTabs(tabs);
}

function renderTabs(activeSessionId: string, onToggleSplitTab?: (id: string) => void) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <LanguageProvider>
        <SessionTabs activeSessionId={activeSessionId} onToggleSplitTab={onToggleSplitTab} />
      </LanguageProvider>
    </QueryClientProvider>,
  );
}

const chatSummary = (extra: Partial<Record<string, unknown>> = {}) => ({
  id: "chat-1",
  projectId: "p1",
  projectName: "Alpha",
  agentId: "pi",
  agentLabel: "PI",
  cliId: "pi",
  title: "Fix the login form",
  status: "awaiting_permission",
  workingDir: "/w",
  workspaceKind: "project",
  live: true,
  canResume: false,
  pendingPermissionCount: 2,
  queuedCount: 0,
  turnCount: 3,
  createdAt: 1,
  updatedAt: 5,
  lastActivityAt: 5,
  ...extra,
});

describe("SessionTabs with ACP conversations", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    window.localStorage.clear();
    workSnapshotMock.mockResolvedValue({ states: [], snapshotAt: 0 });
    acpListMock.mockReturnValue([chatSummary()]);
    Element.prototype.scrollIntoView = vi.fn();
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  it("routes a chat tab to its own page and keeps it out of split view", async () => {
    seedTabs([
      { id: "term-1", label: "Terminal", status: "running", updatedAt: 1 },
      { id: "chat-1", label: "Fix the login form", runtime: "acp", status: "running", updatedAt: 2 },
    ]);
    renderTabs("chat-1", vi.fn());

    await waitFor(() => expect(screen.getByText("Fix the login form")).toBeTruthy());
    const chatLink = screen.getByText("Fix the login form").closest("a");
    expect(chatLink?.getAttribute("href")).toBe("/sessions/acp/chat-1");
    const terminalLink = screen.getByText("Terminal").closest("a");
    expect(terminalLink?.getAttribute("href")).toBe("/sessions/term-1");

    // Splits render PTY panes, so the affordance is absent on the chat tab and
    // still present on the terminal tab.
    expect(screen.queryByRole("button", { name: "加入分屏 Fix the login form" })).toBeNull();
    expect(screen.getByRole("button", { name: "加入分屏 Terminal" })).toBeTruthy();
  });

  it("shows how many approvals the chat is waiting on", async () => {
    seedTabs([{ id: "chat-1", label: "Fix the login form", runtime: "acp", status: "running", updatedAt: 2 }]);
    renderTabs("chat-1");
    await waitFor(() => expect(screen.getByLabelText("待你确认 2 项")).toBeTruthy());
  });

  it("pulses the chat tab while the agent is working", async () => {
    seedTabs([{ id: "chat-1", label: "Fix the login form", runtime: "acp", status: "running", updatedAt: 2 }]);
    renderTabs("chat-1");
    await waitFor(() =>
      expect(document.querySelector('[data-session-work-id="chat-1"]')?.getAttribute("data-work-state")).toBe("working"),
    );
  });

  it("stops polling chat status once no chat tabs remain", async () => {
    seedTabs([{ id: "term-1", label: "Terminal", status: "running", updatedAt: 1 }]);
    acpListMock.mockClear();
    renderTabs("term-1");
    await waitFor(() => expect(screen.getByText("Terminal")).toBeTruthy());
    expect(acpListMock).not.toHaveBeenCalled();
  });
});
