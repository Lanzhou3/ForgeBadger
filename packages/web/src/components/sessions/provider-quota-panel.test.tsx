// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderQuotaPanel, SessionQuotaPill, SessionQuotaStrip } from "./provider-quota-panel";
import {
  checkProviderBalance,
  getCliAccount,
  getAppliedProviderForAdapter,
  refreshCliAccountQuota,
  type AppliedProviderInfo,
  type CliAccountOverview,
  type ProviderBalanceResult,
} from "@/lib/api";

vi.mock("@/hooks/use-language", () => ({ useLanguage: () => ({ t: (key: string) => key }), useUiLocale: () => "en-US" }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/api", () => ({
  getAppliedProviderForAdapter: vi.fn(),
  checkProviderBalance: vi.fn(),
  getCliAccount: vi.fn(),
  refreshCliAccountQuota: vi.fn(),
  runtimeAdapterIds: ["claude", "opencode", "codex", "kimi", "pi", "mcode", "grok", "agy"] as const,
  // Adapters with a native login/quota surface; opencode, pi, and agy are excluded.
  CLI_ACCOUNT_ADAPTERS: ["claude", "codex", "kimi", "mcode", "grok"] as const,
}));

const FETCHED_AT = "2026-09-22T12:00:00Z";

const applied: AppliedProviderInfo = {
  providerProfileId: "p1",
  providerName: "OpenAI",
  providerStatus: "active",
  modelProfileId: null,
  appliedAt: FETCHED_AT,
};

const balance: ProviderBalanceResult = {
  supported: true,
  balances: [{ label: "Credits", unit: "count", remaining: 800, limit: 1000 }],
  checkedAt: FETCHED_AT,
};

function readyWithQuota(): CliAccountOverview {
  return {
    login: { adapter: "claude", state: "ready", method: "claude.ai" },
    quota: {
      supported: true,
      planLabel: "Max",
      entries: [
        { label: "5h window", unit: "percent", usedPercent: 30, resetsAt: "2026-09-22T18:00:00Z" },
        { label: "Requests", unit: "count", remaining: 800, limit: 1000 },
      ],
      fetchedAt: FETCHED_AT,
    },
  };
}

function notAuthenticated(): CliAccountOverview {
  return { login: { adapter: "claude", state: "not_authenticated" } };
}

function renderPanel(aiTool: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProviderQuotaPanel aiTool={aiTool} />
    </QueryClientProvider>
  );
  return client;
}

function panelText(): string {
  return screen.getByTestId("provider-quota-panel").textContent ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAppliedProviderForAdapter).mockResolvedValue({ appliedProvider: null });
});

/**
 * Regression guard for the session terminal's top-right quota block: mcode was
 * missing from the native-adapter list, so a signed-in MiniMax account showed
 * nothing there. The list must be derived, not re-spelled per adapter.
 */
describe("native account adapter selection", () => {
  it("probes the native account endpoint for every adapter that has one", async () => {
    for (const adapter of ["claude", "codex", "kimi", "mcode"] as const) {
      vi.mocked(getAppliedProviderForAdapter).mockResolvedValue({ appliedProvider: null });
      vi.mocked(getCliAccount).mockResolvedValue({
        overview: { login: { adapter, state: "ready", method: "oauth" } }
      });

      renderPanel(adapter);

      await waitFor(() => {
        expect(getCliAccount).toHaveBeenCalledWith(adapter);
      });
    }
  });

  it("does not probe adapters with no native account surface", async () => {
    for (const adapter of ["opencode", "pi", "agy"]) {
      renderPanel(adapter);
    }

    await waitFor(() => {
      expect(getAppliedProviderForAdapter).toHaveBeenCalled();
    });
    expect(getCliAccount).not.toHaveBeenCalled();
  });
});
afterEach(cleanup);

describe("provider-quota-panel dual display (applied provider + native login)", () => {
  it("shows both the provider balance and the labeled native quota behind one combined refresh button", async () => {
    vi.mocked(getAppliedProviderForAdapter).mockResolvedValue({ appliedProvider: applied });
    vi.mocked(checkProviderBalance).mockResolvedValue(balance);
    vi.mocked(getCliAccount).mockResolvedValue({ overview: readyWithQuota() });
    vi.mocked(refreshCliAccountQuota).mockResolvedValue({ overview: readyWithQuota() });
    renderPanel("claude");

    // Provider block: balance rows under the provider name label (remaining-first).
    expect((await screen.findByRole("progressbar", { name: /Credits/ })).getAttribute("aria-valuenow")).toBe(
      "80"
    );
    // Native block: CLI quota rows under the native login label (remaining-first).
    expect((await screen.findByRole("progressbar", { name: /5h window/ })).getAttribute("aria-valuenow")).toBe(
      "70"
    );
    // Each source label appears twice: once in the header badge, once as its block label.
    expect(panelText().split("OpenAI").length - 1).toBe(2);
    expect(panelText().split("sessions.providerQuotaNative · claude.ai").length - 1).toBe(2);
    expect(getCliAccount).toHaveBeenCalled();

    // Both sources share one combined refresh button with the neutral label;
    // clicking it refreshes the provider balance and the native quota together.
    expect(screen.getAllByRole("button")).toHaveLength(1);
    const providerCallsBefore = vi.mocked(checkProviderBalance).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "sessions.providerQuotaRefresh" }));
    await waitFor(() => expect(refreshCliAccountQuota).toHaveBeenCalledWith("claude"));
    await waitFor(() =>
      expect(vi.mocked(checkProviderBalance).mock.calls.length).toBeGreaterThan(providerCallsBefore)
    );
  });

  it("shows only the provider block when the native CLI is not logged in", async () => {
    vi.mocked(getAppliedProviderForAdapter).mockResolvedValue({ appliedProvider: applied });
    vi.mocked(checkProviderBalance).mockResolvedValue(balance);
    vi.mocked(getCliAccount).mockResolvedValue({ overview: notAuthenticated() });
    renderPanel("claude");

    expect((await screen.findByRole("progressbar", { name: /Credits/ })).getAttribute("aria-valuenow")).toBe(
      "80"
    );
    await waitFor(() => expect(getCliAccount).toHaveBeenCalled());
    expect(screen.queryByRole("progressbar", { name: /5h window/ })).toBeNull();
    expect(panelText()).not.toContain("sessions.providerQuotaNative");

    // Single source: the one refresh button refreshes the provider balance
    // only (the native CLI is not logged in).
    expect(screen.getAllByRole("button")).toHaveLength(1);
    const providerCallsBefore = vi.mocked(checkProviderBalance).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "sessions.providerQuotaRefresh" }));
    await waitFor(() =>
      expect(vi.mocked(checkProviderBalance).mock.calls.length).toBeGreaterThan(providerCallsBefore)
    );
    expect(refreshCliAccountQuota).not.toHaveBeenCalled();
  });
});

describe("provider-quota-panel native login fallback", () => {
  it("falls back to the native login quota when no provider is applied", async () => {
    vi.mocked(getCliAccount).mockResolvedValue({ overview: readyWithQuota() });
    renderPanel("claude");
    await waitFor(() => expect(panelText()).toContain("sessions.providerQuotaNative"));
    expect((await screen.findByRole("progressbar", { name: /5h window/ })).getAttribute("aria-valuenow")).toBe(
      "70"
    );
    expect(screen.getByRole("button", { name: "sessions.providerQuotaRefresh" })).toBeTruthy();
  });

  it("shows the per-CLI login hint when the native CLI is not authenticated", async () => {
    vi.mocked(getCliAccount).mockResolvedValue({
      overview: { login: { adapter: "claude", state: "not_authenticated" } },
    });
    renderPanel("claude");
    await waitFor(() => expect(panelText()).toContain("models.cliAccountLoginHintClaude"));
  });

  it("collapses to the empty state without leaking gateway errors when the account query fails", async () => {
    vi.mocked(getCliAccount).mockRejectedValue(new Error("gateway down"));
    renderPanel("claude");
    await waitFor(() => expect(panelText()).toContain("sessions.providerQuotaEmpty"));
    expect(panelText()).not.toContain("gateway down");
  });
});

describe("provider-quota-panel CLIs without a native account endpoint", () => {
  it("keeps the plain empty state and never calls the account endpoint", async () => {
    renderPanel("pi");
    await waitFor(() => expect(panelText()).toContain("sessions.providerQuotaEmpty"));
    expect(getCliAccount).not.toHaveBeenCalled();
  });
});

describe("SessionQuotaStrip and SessionQuotaPill", () => {
  function renderStrip(aiTool: string) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <SessionQuotaStrip aiTool={aiTool} />
      </QueryClientProvider>
    );
  }

  function renderPill(aiTool: string) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <SessionQuotaPill aiTool={aiTool} />
      </QueryClientProvider>
    );
  }

  it("shows remaining-first chips in SessionQuotaStrip and toggles details on click", async () => {
    vi.mocked(getAppliedProviderForAdapter).mockResolvedValue({ appliedProvider: applied });
    vi.mocked(checkProviderBalance).mockResolvedValue(balance);
    vi.mocked(getCliAccount).mockResolvedValue({ overview: readyWithQuota() });
    renderStrip("claude");

    const strip = await screen.findByTestId("session-quota-strip");
    await waitFor(() => {
      expect(strip.textContent).toContain("Credits");
      expect(strip.textContent).toContain("80%");
      expect(strip.textContent).toContain("70%");
    });
    expect(screen.queryByTestId("provider-quota-panel")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /展开额度详情|额度/ }));
    expect(await screen.findByTestId("provider-quota-panel")).toBeTruthy();
  });

  it("renders nothing in SessionQuotaStrip when the adapter has no quota signal", async () => {
    const { container } = renderStrip("pi");
    await waitFor(() => expect(getAppliedProviderForAdapter).toHaveBeenCalledWith("pi"));
    expect(screen.queryByTestId("session-quota-strip")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("opens full quota details from SessionQuotaPill popover trigger", async () => {
    vi.mocked(getCliAccount).mockResolvedValue({ overview: readyWithQuota() });
    renderPill("claude");

    const trigger = await screen.findByTestId("session-quota-pill");
    expect(trigger.textContent).toContain("70%");
    fireEvent.click(trigger);
    expect(await screen.findByTestId("provider-quota-panel")).toBeTruthy();
  });
});
