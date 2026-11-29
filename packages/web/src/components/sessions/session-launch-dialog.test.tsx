// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdapterDiscovery, RuntimeAdapterId } from "@/lib/api";
import { SessionLaunchDialog } from "./session-launch-dialog";

const { discoverAdaptersMock, createSessionMock, listTerminalShellsMock, getProjectWorkspaceConfigMock } = vi.hoisted(() => ({
  discoverAdaptersMock: vi.fn(),
  createSessionMock: vi.fn(),
  listTerminalShellsMock: vi.fn(),
  getProjectWorkspaceConfigMock: vi.fn(),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api")>(),
  discoverAdapters: discoverAdaptersMock,
  createSession: createSessionMock,
  listTerminalShells: listTerminalShellsMock,
  getProjectWorkspaceConfig: getProjectWorkspaceConfigMock,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/acp-api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/acp-api")>(),
  listAcpAgents: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/hooks/use-language", () => ({
  useLanguage: () => ({ language: "en", t: (key: string) => key }),
}));

function adapter(id: RuntimeAdapterId, status: AdapterDiscovery["status"]): AdapterDiscovery {
  return { id, label: id, command: id, configDir: `.${id}`, supportLevel: "supported",
    launchEnabled: true, runtimeModes: ["terminal"], available: status === "available", status };
}
function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>
    <SessionLaunchDialog projectId="p1" open onOpenChange={vi.fn()} onCreated={vi.fn()} />
  </QueryClientProvider>);
}

describe("SessionLaunchDialog CLI discovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    Element.prototype.releasePointerCapture = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    discoverAdaptersMock.mockResolvedValue({ adapters: [
      adapter("claude", "available"), adapter("codex", "missing"), adapter("kimi", "check_failed"),
    ] });
    listTerminalShellsMock.mockResolvedValue({ platform: "darwin", shells: [{ shell: "sh", available: true }] });
    getProjectWorkspaceConfigMock.mockResolvedValue({
      isGitRepo: false,
      isSharedProject: false,
      worktreeSupported: false,
      configPresent: false,
      config: null,
    });
    createSessionMock.mockResolvedValue({ session: { id: "s1" } });
  });
  afterEach(cleanup);

  it("hides missing CLIs, keeps failed probes disabled, and creates a session with the selected CLI", async () => {
    renderDialog();
    const select = await screen.findByRole("combobox", { name: "common.aiTool" });
    await waitFor(() => expect(select.hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(select, { key: "Enter" });
    expect(await screen.findByRole("option", { name: "claude" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /codex/i })).toBeNull();
    expect(
      screen.getByRole("option", { name: "kimi (projects.runtimeCheckFailed)" }).getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("option", { name: "claude" }));
    fireEvent.click(screen.getByRole("button", { name: "projects.newSession" }));
    await waitFor(() => expect(createSessionMock).toHaveBeenCalledWith({ projectId: "p1", aiTool: "claude" }));
  });

  it("prevents CLI creation when all probes are missing or failed", async () => {
    discoverAdaptersMock.mockResolvedValue({ adapters: [adapter("codex", "missing"), adapter("kimi", "check_failed")] });
    renderDialog();
    await screen.findByRole("combobox", { name: "common.aiTool" });
    expect(screen.getByRole("button", { name: "projects.newSession" }).hasAttribute("disabled")).toBe(true);
    expect(createSessionMock).not.toHaveBeenCalled();
  });

  it("allows launching an isolated Git worktree session with opt-in forgebadger.json setupCommand", async () => {
    getProjectWorkspaceConfigMock.mockResolvedValue({
      isGitRepo: true,
      isSharedProject: false,
      worktreeSupported: true,
      configPresent: true,
      config: {
        version: 1,
        sharedPaths: ["node_modules"],
        setupCommand: "pnpm build",
      },
    });
    renderDialog();
    const worktreeBtn = await screen.findByRole("button", { name: "sessions.workspaceModeWorktree" });
    await waitFor(() => expect(worktreeBtn.hasAttribute("disabled")).toBe(false));
    fireEvent.click(worktreeBtn);
    const setupCheckbox = await screen.findByRole("checkbox");
    fireEvent.click(setupCheckbox);
    fireEvent.click(screen.getByRole("button", { name: "projects.newSession" }));
    await waitFor(() =>
      expect(createSessionMock).toHaveBeenCalledWith({
        projectId: "p1",
        aiTool: "claude",
        workspaceMode: "worktree",
        runSetup: true,
      }),
    );
  });
});
