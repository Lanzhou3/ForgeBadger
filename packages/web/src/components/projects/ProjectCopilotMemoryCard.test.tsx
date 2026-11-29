// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import { GatewayApiError } from "@/lib/api";
import type { CopilotProjectMemory } from "@/lib/copilot-api";
import { ProjectCopilotMemoryCard } from "./ProjectCopilotMemoryCard";

const { getMemory, listRevisions, saveMemory, toastError } = vi.hoisted(() => ({
  getMemory: vi.fn(), listRevisions: vi.fn(), saveMemory: vi.fn(), toastError: vi.fn(),
}));
vi.mock("@/lib/copilot-api", () => ({ getProjectMemory: getMemory, listProjectMemoryRevisions: listRevisions, saveProjectMemory: saveMemory }));
vi.mock("@/lib/toast", () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn() } }));

const revision = (n: number, content: string, author: "copilot" | "owner" = "copilot"): CopilotProjectMemory =>
  ({ revision: n, content, author, reason: n === 1 ? "learned the build" : null, runId: null, createdAt: "2026-11-28T00:00:00.000Z" });

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LanguageProvider><ProjectCopilotMemoryCard projectId="project-1" /></LanguageProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.setItem("forgebadger-language", "en");
});
afterEach(cleanup);

describe("ProjectCopilotMemoryCard", () => {
  it("shows the current memory and saves an owner edit against the loaded revision", async () => {
    getMemory.mockResolvedValue({ memory: revision(2, "Use pnpm."), maxChars: 20 });
    saveMemory.mockResolvedValue({ memory: revision(3, "Use pnpm. Never edit dist/.", "owner") });
    mount();
    expect(await screen.findByText("Use pnpm.")).toBeTruthy();
    expect(screen.getByText(/Rev 2 · Copilot/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole("textbox", { name: "Copilot memory" });
    fireEvent.change(editor, { target: { value: "Use pnpm. Never edit dist/." } });
    expect(screen.getByText("27/20")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(editor, { target: { value: "Use pnpm. No dist/." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saveMemory).toHaveBeenCalledWith("project-1", { content: "Use pnpm. No dist/.", baseRevision: 2 }));
    expect(await screen.findByText("Use pnpm. Never edit dist/.")).toBeTruthy();
    expect(screen.getByText(/Rev 3 · You/)).toBeTruthy();
  });

  it("reloads instead of overwriting when the memory moved on", async () => {
    getMemory.mockResolvedValue({ memory: revision(1, "Old"), maxChars: 8000 });
    saveMemory.mockRejectedValue(new GatewayApiError("conflict", 409));
    mount();
    await screen.findByText("Old");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("The memory was just updated; reloaded the latest version"));
    await waitFor(() => expect(getMemory).toHaveBeenCalledTimes(2));
  });

  it("lists revisions and restores an older one as a new revision", async () => {
    getMemory.mockResolvedValue({ memory: revision(2, "Newer"), maxChars: 8000 });
    listRevisions.mockResolvedValue({ revisions: [revision(2, "Newer"), revision(1, "Older")] });
    saveMemory.mockResolvedValue({ memory: revision(3, "Older", "owner") });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Revisions" }));
    fireEvent.click(await screen.findByRole("button", { name: /Rev 1/ }));
    expect(screen.getAllByText("Older").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Restore this revision" }));
    await waitFor(() => expect(saveMemory).toHaveBeenCalledWith("project-1", { content: "Older", restoredFrom: 1, baseRevision: 2 }));
  });

  it("shows the empty state and hides history before the first write", async () => {
    getMemory.mockResolvedValue({ memory: null, maxChars: 8000 });
    mount();
    expect(await screen.findByText("No memory yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Revisions" })).toBeNull();
  });
});
