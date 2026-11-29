// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import type { AdapterDiscovery, CopilotTeamRoster, RuntimeSettingsState } from "@/lib/api";
import { FleetTeamSetup, planTeamSetup } from "./fleet-team-setup";

const { getRuntimeSettings, discoverAdapters, updateRuntimeSettings, useAuth } = vi.hoisted(() => ({
  getRuntimeSettings: vi.fn(), discoverAdapters: vi.fn(), updateRuntimeSettings: vi.fn(), useAuth: vi.fn(),
}));
vi.mock("@/lib/api", async (original) => ({ ...await original<typeof import("@/lib/api")>(), getRuntimeSettings, discoverAdapters, updateRuntimeSettings }));
vi.mock("@/hooks/use-auth", () => ({ useAuth }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const adapter = (id: AdapterDiscovery["id"], label: string, over: Partial<AdapterDiscovery> = {}): AdapterDiscovery => ({
  id, label, command: id, supportLevel: "supported", launchEnabled: true, configDir: "", runtimeModes: ["terminal"], available: true, status: "available", ...over,
});
const ADAPTERS = [adapter("claude", "Claude Code"), adapter("codex", "Codex"), adapter("kimi", "Kimi Code", { available: false, status: "missing" }), adapter("grok", "Grok")];
const SUPPORT = { claude: true, codex: true, kimi: true, grok: false };
const empty: CopilotTeamRoster = { maxParallelWriters: 3, members: [] };
const settings = (roster: CopilotTeamRoster, readonly = false): RuntimeSettingsState => ({
  settings: [{ key: "copilot_team", value: roster, source: "settings", hot: true }], readonly, capabilities: { programmaticDispatch: SUPPORT },
});
const noWriter = { members: [{ id: "x", name: "Rex", title: "", adapter: "codex", roles: ["reviewer"] }], maxParallelWriters: 3, tasks: [] };

function mount(team = noWriter) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <LanguageProvider><FleetTeamSetup fleetId="f1" team={team} /></LanguageProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.setItem("forgebadger-language", "en");
});
afterEach(cleanup);

describe("planTeamSetup", () => {
  it("adds one writer per installed CLI the Gateway can drive", () => {
    const { roster, added } = planTeamSetup(empty, ADAPTERS, SUPPORT);
    expect(added).toEqual(["Claude Code", "Codex"]);
    expect(roster.members.map((m) => [m.id, m.adapter, m.roles, m.enabled])).toEqual([
      ["claude-writer", "claude", ["writer", "reviewer"], true], ["codex-writer", "codex", ["writer", "reviewer"], true],
    ]);
  });

  it("enables an existing member of that CLI instead of adding a copy, and skips writers that already exist", () => {
    const roster: CopilotTeamRoster = { maxParallelWriters: 2, members: [
      { id: "claude-writer", name: "Ada", title: "", description: "", adapter: "claude", roles: ["writer"], enabled: true },
      { id: "rex", name: "Rex", title: "", description: "", adapter: "codex", roles: ["reviewer"], enabled: false },
    ] };
    const plan = planTeamSetup(roster, ADAPTERS, SUPPORT);
    expect(plan.added).toEqual(["Rex"]);
    expect(plan.roster.members[1]).toMatchObject({ id: "rex", enabled: true, roles: ["reviewer", "writer"] });
    expect(plan.roster.members).toHaveLength(2);
    expect(planTeamSetup(plan.roster, ADAPTERS, SUPPORT).added).toEqual([]);
  });

  it("adds nothing without programmatic support information", () => {
    expect(planTeamSetup(empty, ADAPTERS, undefined).added).toEqual([]);
  });
});

describe("FleetTeamSetup", () => {
  it("renders nothing once the team has a writer", () => {
    mount({ ...noWriter, members: [{ id: "a", name: "Ada", title: "", adapter: "claude", roles: ["writer"] }] });
    expect(screen.queryByRole("status")).toBeNull();
    expect(useAuth).not.toHaveBeenCalled();
  });

  it("lets an admin add the drivable CLIs in one click", async () => {
    useAuth.mockReturnValue({ user: { role: "admin" } });
    getRuntimeSettings.mockResolvedValue(settings(empty));
    discoverAdapters.mockResolvedValue({ adapters: ADAPTERS });
    updateRuntimeSettings.mockImplementation(async (patch: { copilot_team: CopilotTeamRoster }) => settings(patch.copilot_team));
    mount();
    expect(screen.getByText("No member can write code yet")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Add Claude Code, Codex" }));
    await waitFor(() => expect(updateRuntimeSettings).toHaveBeenCalledTimes(1));
    expect(updateRuntimeSettings.mock.calls[0]![0].copilot_team.members.map((m: { adapter: string }) => m.adapter)).toEqual(["claude", "codex"]);
    expect(screen.getByRole("link", { name: "Team settings" }).getAttribute("href")).toBe("/copilot/settings#copilot-team");
  });

  it("says so when no CLI can be driven, and never writes read-only settings", async () => {
    useAuth.mockReturnValue({ user: { role: "admin" } });
    getRuntimeSettings.mockResolvedValue(settings(empty));
    discoverAdapters.mockResolvedValue({ adapters: [adapter("grok", "Grok")] });
    mount();
    expect(await screen.findByText(/No CLI on this machine can be driven automatically/)).toBeTruthy();
    cleanup();
    getRuntimeSettings.mockResolvedValue(settings(empty, true));
    discoverAdapters.mockResolvedValue({ adapters: ADAPTERS });
    mount();
    await screen.findByRole("link", { name: "Team settings" });
    await waitFor(() => expect(discoverAdapters).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
  });

  it("asks a non-admin to contact an admin without reading admin settings", () => {
    useAuth.mockReturnValue({ user: { role: "member" } });
    mount();
    expect(screen.getByText("Ask an admin to add team members in Copilot settings.")).toBeTruthy();
    expect(getRuntimeSettings).not.toHaveBeenCalled();
  });
});
