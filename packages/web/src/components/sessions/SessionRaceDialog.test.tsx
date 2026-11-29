// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LanguageProvider } from "@/hooks/use-language";
import { SessionRaceDialog } from "./SessionRaceDialog";

const {
  discoverAdaptersMock,
  listSessionRacesMock,
  startSessionRaceMock,
  adoptSessionRaceWinnerMock,
} = vi.hoisted(() => ({
  discoverAdaptersMock: vi.fn(),
  listSessionRacesMock: vi.fn(),
  startSessionRaceMock: vi.fn(),
  adoptSessionRaceWinnerMock: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  discoverAdapters: discoverAdaptersMock,
  listSessionRaces: listSessionRacesMock,
  startSessionRace: startSessionRaceMock,
  adoptSessionRaceWinner: adoptSessionRaceWinnerMock,
}));

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LanguageProvider>
        <SessionRaceDialog
          open
          onOpenChange={vi.fn()}
          projects={[{ id: "p1", name: "Core Repo" }]}
        />
      </LanguageProvider>
    </QueryClientProvider>,
  );
}

describe("SessionRaceDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    discoverAdaptersMock.mockResolvedValue({
      adapters: [
        { id: "claude", label: "Claude Code", launchEnabled: true },
        { id: "codex", label: "Codex", launchEnabled: true },
      ],
    });
    listSessionRacesMock.mockResolvedValue([
      {
        raceId: "race-1",
        projectId: "p1",
        projectName: "Core Repo",
        baseCommit: "abcdef1234567890",
        status: "active",
        winnerSessionId: null,
        createdAt: Date.now(),
        contenders: [
          {
            sessionId: "s1",
            sessionName: "Core Repo · Race #1 (claude)",
            aiTool: "claude",
            branch: "forgebadger/session-s1",
            workingDir: "/tmp/s1",
            status: "running",
            promptDispatch: "none",
            changedFilesCount: 2,
            changedFiles: ["src/a.ts", "src/b.ts"],
          },
          {
            sessionId: "s2",
            sessionName: "Core Repo · Race #2 (codex)",
            aiTool: "codex",
            branch: "forgebadger/session-s2",
            workingDir: "/tmp/s2",
            status: "running",
            promptDispatch: "none",
            changedFilesCount: 1,
            changedFiles: ["src/c.ts"],
          },
        ],
      },
    ]);
    adoptSessionRaceWinnerMock.mockResolvedValue({
      race: {
        raceId: "race-1",
        projectId: "p1",
        projectName: "Core Repo",
        baseCommit: "abcdef1234567890",
        status: "adopted",
        winnerSessionId: "s1",
        createdAt: Date.now(),
        contenders: [],
      },
      cleanedUpSessionIds: ["s2"],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("displays contender diffs and adopts winner on click", async () => {
    renderDialog();

    await waitFor(() => {
      expect(screen.getByText("forgebadger/session-s1")).toBeTruthy();
      expect(screen.getByText("src/a.ts")).toBeTruthy();
      expect(screen.getByText("src/c.ts")).toBeTruthy();
    });

    const adoptButtons = screen.getAllByRole("button", { name: /采纳此方案|Adopt winner/ });
    expect(adoptButtons.length).toBe(2);
    fireEvent.click(adoptButtons[0]!);

    await waitFor(() => {
      expect(adoptSessionRaceWinnerMock).toHaveBeenCalledWith("race-1", {
        winnerSessionId: "s1",
        cleanupLosers: true,
      });
    });
  });
});
