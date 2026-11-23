// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplyToCliDialog, maskSecrets } from "./apply-to-cli-dialog";
import { ADAPTER_DISCOVERY_QUERY_KEY } from "@/components/adapter-select";
import { applyCliConfigToAdapter, getClaudeRoute, previewCliConfigApply, setClaudeRoute, type AdapterDiscovery, type ModelProfile, type ProviderCredentialSummary, type ProviderProfile } from "@/lib/api";

vi.mock("@/hooks/use-language", () => ({ useLanguage: () => ({ t: (key: string) => key }), useUiLocale: () => "en-US" }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/api", () => ({
  discoverAdapters: vi.fn(async () => ({ adapters: [] })),
  getAdapterOrder: vi.fn(async () => ({ order: [] })),
  getClaudeRoute: vi.fn(async () => ({ enabled: false })),
  setClaudeRoute: vi.fn(async () => ({ enabled: true })),
  previewCliConfigApply: vi.fn(async () => ({ files: [], warnings: [] })),
  applyCliConfigToAdapter: vi.fn(async () => ({ files: [] })),
  isAdapterLaunchable: (adapter: { available: boolean; launchEnabled: boolean }) =>
    adapter.available && adapter.launchEnabled,
}));

const provider: ProviderProfile = {
  id: "provider-1", providerKey: "custom", name: "Custom", baseUrl: "https://example.com/v1",
  apiFormat: "openai-compatible", authType: "api_key", supportedAdapters: ["claude"], status: "active",
};

function makeModel(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: "model-1", providerProfileId: "provider-1", providerKey: "custom", providerName: "Custom",
    baseUrl: "https://example.com/v1", name: "First Model", modelId: "m-1",
    capabilities: [], contextWindow: null, supportEfforts: [], defaultEffort: null, status: "active", isDefault: true, ...overrides
  };
}

function setup(
  overrides: Partial<ProviderProfile> = {},
  models: ModelProfile[] = [],
  adapters: AdapterDiscovery[] = [],
  initialAdapter?: string,
  credentials: ProviderCredentialSummary[] = []
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(ADAPTER_DISCOVERY_QUERY_KEY, { adapters });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(
    <QueryClientProvider client={client}>
      <ApplyToCliDialog provider={{ ...provider, ...overrides }} models={models} credentials={credentials} open onOpenChange={vi.fn()} initialAdapter={initialAdapter} />
    </QueryClientProvider>
  );
  return invalidate;
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("distinguishes unnamed API keys and previews the selected credential", async () => {
  const credentials = ["credential-1", "credential-2", "credential-3"].map((id, index) => ({
    id,
    providerProfileId: provider.id,
    label: index === 2 ? "Legacy key" : null,
    status: "active",
    secretPreview: "********",
    generation: 1,
  }));
  setup({ apiFormat: "anthropic" }, [], [], undefined, credentials);

  const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "models.credentials" });
  expect(Array.from(select.options).slice(1).map((option) => option.text)).toEqual([
    "models.apiKey · credential-1", "models.apiKey · credential-2", "Legacy key",
  ]);
  fireEvent.change(select, { target: { value: "credential-2" } });
  fireEvent.click(screen.getByRole("button", { name: "models.applyChangeSummary" }));
  await waitFor(() => expect(previewCliConfigApply).toHaveBeenCalledWith("claude", expect.objectContaining({
    credentialId: "credential-2",
  })));
});

describe("Claude endpoint routing", () => {
  it.each([
    { apiFormat: "openai-responses" as const, anthropicBaseUrl: "https://example.com/anthropic", openaiBaseUrl: "https://example.com/v1" },
    { apiFormat: "openai-compatible" as const, anthropicBaseUrl: "https://example.com/anthropic" },
    { apiFormat: "anthropic" as const },
  ])("applies native Anthropic configuration directly by default: %j", async (overrides) => {
    const invalidate = setup(overrides);
    fireEvent.click(screen.getByRole("button", { name: "models.applyChangeSummary" }));
    await waitFor(() => expect(previewCliConfigApply).toHaveBeenCalled());
    // The optional-routing checkbox is off by default: no route flag.
    expect(vi.mocked(previewCliConfigApply).mock.calls[0]?.[1]).not.toHaveProperty("routeThroughGateway");
    fireEvent.click(screen.getByRole("button", { name: "models.applyConfig" }));
    await waitFor(() => expect(applyCliConfigToAdapter).toHaveBeenCalled());
    expect(vi.mocked(applyCliConfigToAdapter).mock.calls[0]?.[1]).not.toHaveProperty("routeThroughGateway");
    expect(setClaudeRoute).not.toHaveBeenCalled();
    // The route state is fetched to render the optional-routing hint.
    await waitFor(() => expect(getClaudeRoute).toHaveBeenCalled());
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["claude-route"] }));
  });

  it("offers optional Gateway routing for Anthropic providers and applies through it when checked", async () => {
    setup({ apiFormat: "anthropic" });
    fireEvent.click(screen.getByRole("button", { name: "models.applyAdvancedOptions" }));
    const checkbox = screen.getByRole("checkbox", { name: "models.claudeRouteOptional" });
    fireEvent.click(checkbox);
    // Route is disabled (mock): the button offers the one-tap enable+apply.
    const button = screen.getByRole("button", { name: "models.claudeRouteEnableAndApply" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(applyCliConfigToAdapter).toHaveBeenCalledWith("claude", expect.objectContaining({ routeThroughGateway: true })));
    expect(setClaudeRoute).toHaveBeenCalledWith(true);
  });

  it("does not offer the optional routing checkbox for OpenAI-only providers (route is mandatory there)", async () => {
    setup({ apiFormat: "openai-compatible" });
    fireEvent.click(screen.getByRole("button", { name: "models.applyAdvancedOptions" }));
    expect(screen.queryByRole("checkbox", { name: "models.claudeRouteOptional" })).toBeNull();
  });

  it.each(["openai-responses", "openai-compatible"] as const)("enables routing for %s without Anthropic", async (apiFormat) => {
    setup({ apiFormat });
    await waitFor(() => expect(getClaudeRoute).toHaveBeenCalled());
    const button = screen.getByRole("button", { name: "models.claudeRouteEnableAndApply" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(applyCliConfigToAdapter).toHaveBeenCalledWith("claude", expect.objectContaining({ routeThroughGateway: true })));
    expect(setClaudeRoute).toHaveBeenCalledWith(true);
  });
});

describe("Kimi permission mode", () => {
  it("applies Ask When Needed as yolo and leaves the setting untouched by default", async () => {
    setup({ supportedAdapters: ["kimi"] }, [makeModel()]);
    fireEvent.click(screen.getByRole("button", { name: "models.applyConfig" }));
    await waitFor(() => expect(applyCliConfigToAdapter).toHaveBeenCalledWith("kimi", expect.not.objectContaining({ permissionMode: expect.anything() })));

    fireEvent.click(screen.getByRole("button", { name: "models.applyAdvancedOptions" }));
    fireEvent.change(screen.getByLabelText("models.kimiDefaultPermissionMode"), { target: { value: "yolo" } });
    fireEvent.click(screen.getByRole("button", { name: "models.applyConfig" }));
    await waitFor(() => expect(applyCliConfigToAdapter).toHaveBeenCalledWith("kimi", expect.objectContaining({ permissionMode: "yolo" })));
  });
});

describe("PI apply model selection semantics", () => {
  it("labels the single selection as the startup default and explains all models are applied", () => {
    setup(
      { supportedAdapters: ["pi"] },
      [makeModel(), makeModel({ id: "model-2", name: "Second Model", modelId: "m-2", isDefault: false })]
    );
    // t() is mocked to return the key itself, so assert on the keys.
    expect(screen.getByText("models.applyToCliDefaultModel")).toBeTruthy();
    expect(screen.getByText("models.applyToCliPiHint")).toBeTruthy();
    expect(screen.getByLabelText("models.applyToCliDefaultModel")).toBeTruthy();
    // Both models stay selectable: the selection does not restrict the apply.
    const select = screen.getByLabelText("models.applyToCliDefaultModel") as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(["First Model", "Second Model"]);
  });

  it("keeps the plain model label and no PI hint for other adapters", () => {
    setup({ supportedAdapters: ["claude"] }, [makeModel()]);
    expect(screen.getByText("projects.model")).toBeTruthy();
    expect(screen.queryByText("models.applyToCliPiHint")).toBeNull();
    expect(screen.queryByText("models.applyToCliDefaultModel")).toBeNull();
  });

  it("still submits the selected model id for PI (default pin unchanged)", async () => {
    setup(
      { supportedAdapters: ["pi"] },
      [makeModel(), makeModel({ id: "model-2", name: "Second Model", modelId: "m-2", isDefault: false })]
    );
    const select = screen.getByLabelText("models.applyToCliDefaultModel") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "model-2" } });
    fireEvent.click(screen.getByRole("button", { name: "models.applyConfig" }));
    await waitFor(() => expect(applyCliConfigToAdapter).toHaveBeenCalledWith("pi", expect.objectContaining({ modelProfileId: "model-2" })));
  });
});

describe("Codex wire API blocker", () => {
  it("renders the localized blocker banner and filters the raw marker code", async () => {
    vi.mocked(previewCliConfigApply).mockResolvedValueOnce({
      files: [],
      warnings: [
        "CODEX_WIRE_API_UNSUPPORTED",
        "Codex (installed: codex-cli 0.157.1) no longer supports wire_api = \"chat\"."
      ]
    } as never);
    setup({ supportedAdapters: ["codex"] }, [makeModel()]);

    fireEvent.click(screen.getByRole("button", { name: "models.applyChangeSummary" }));
    await waitFor(() => expect(screen.getByText("models.codexWireApiBlocked")).toBeTruthy());
    // The machine-readable marker never renders verbatim; the human message does.
    expect(screen.queryByText("CODEX_WIRE_API_UNSUPPORTED")).toBeNull();
    expect(
      screen.getByText((content) => content.includes("no longer supports wire_api"))
    ).toBeTruthy();
    // The apply action is hard-blocked while the marker is present.
    const applyButton = screen.getByRole("button", { name: "models.applyConfig" }) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(true);
  });

  it("does not render the blocker banner for other warning sets", async () => {
    vi.mocked(previewCliConfigApply).mockResolvedValueOnce({
      files: [],
      warnings: ["Applying this change may normalize TOML comments and formatting in the config file."]
    } as never);
    setup({ supportedAdapters: ["codex"] }, [makeModel()]);

    fireEvent.click(screen.getByRole("button", { name: "models.applyChangeSummary" }));
    await waitFor(() =>
      expect(
        screen.getByText((content) => content.includes("normalize TOML"))
      ).toBeTruthy()
    );
    expect(screen.queryByText("models.codexWireApiBlocked")).toBeNull();
  });
});

describe("uninstalled CLI gating", () => {
  const missingClaude: AdapterDiscovery = {
    id: "claude", label: "Claude Code", command: "claude",
    supportLevel: "supported", launchEnabled: false, configDir: ".claude", runtimeModes: ["terminal"],
    available: false, status: "missing", error: "command not found"
  };
  const installedCodex: AdapterDiscovery = {
    id: "codex", label: "Codex", command: "codex",
    supportLevel: "supported", launchEnabled: true, configDir: ".codex", runtimeModes: ["terminal"],
    available: true, status: "available", version: "codex-cli 0.1.0"
  };

  it("falls back to an installed supported CLI when the preset is missing", () => {
    // Entered from the (uninstalled) claude status cell: the preset must not
    // win over the selectability check.
    setup({ supportedAdapters: ["claude", "codex"] }, [makeModel()], [missingClaude, installedCodex], "claude");
    const trigger = screen.getByLabelText("common.aiTool") as HTMLElement;
    expect(trigger.textContent).toContain("Codex");
    const applyButton = screen.getByRole("button", { name: "models.applyConfig" }) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(false);
    expect(screen.queryByTestId("apply-cli-missing")).toBeNull();
  });

  it("blocks apply and shows the missing banner when the only supported CLI is missing", () => {
    // anthropicBaseUrl keeps the test on the plain applyConfig button (no route branch).
    setup({ supportedAdapters: ["claude"], anthropicBaseUrl: "https://example.com/anthropic" }, [makeModel()], [missingClaude], "claude");
    expect(screen.getByTestId("apply-cli-missing")).toBeTruthy();
    const applyButton = screen.getByRole("button", { name: "models.applyConfig" }) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(true);
  });

  it("does not flag a selected adapter while discovery is still unknown", () => {
    // No detection rows: unknown adapters stay optimistic (existing behavior).
    setup({ supportedAdapters: ["claude"], anthropicBaseUrl: "https://example.com/anthropic" }, [makeModel()], [], "claude");
    expect(screen.queryByTestId("apply-cli-missing")).toBeNull();
    const applyButton = screen.getByRole("button", { name: "models.applyConfig" }) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(false);
  });

  it("hides vault credential selection for Google subscription OAuth providers applied to agy", async () => {
    setup(
      {
        providerKey: "google-antigravity",
        name: "Google Antigravity 订阅登录",
        baseUrl: "https://antigravity.google",
        productType: "subscription",
        apiFormat: "google",
        authType: "oauth",
        supportedAdapters: ["agy"],
      },
      [makeModel({ id: "m-agy", name: "Gemini 4 Neon", modelId: "gemini-4-neon-high" })],
      [],
      "agy"
    );
    expect(screen.queryByRole("combobox", { name: "models.credentials" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "models.applyConfig" }));
    await waitFor(() =>
      expect(applyCliConfigToAdapter).toHaveBeenCalledWith("agy", {
        providerProfileId: "provider-1",
        modelProfileId: "m-agy",
      })
    );
  });
});

describe("maskSecrets", () => {
  it("masks existing and extended token shapes while leaving normal text alone", () => {
    expect(maskSecrets("key: sk-abc1234567890")).toBe("key: sk-ab…");
    expect(maskSecrets("Authorization: Bearer abcdef1234567890")).toBe("Authorization: Bearer abcdef…");
    expect(maskSecrets("token ghp_abcd1234567890")).toBe("token ghp_abcd…");
    expect(maskSecrets("pat github_pat_abcd1234567890")).toBe("pat github_pat_abcd…");
    expect(maskSecrets("slack xoxb-1234-5678-9012")).toBe("slack xoxb-1234…");
    expect(maskSecrets("aws AKIAIOSFODNN7EXAMPLE")).toBe("aws AKIAIOSF…");
    expect(maskSecrets("google AIzaSyD4iE7xn0xABC123DEF")).toBe("google AIzaSyD4…");
    expect(maskSecrets("jwt eyJhbGciOiJIUzI1NiJ9.payload.signature")).toBe("jwt eyJhbGc…");

    // Non-secret text passes through untouched.
    expect(maskSecrets("model: claude-sonnet-4-5")).toBe("model: claude-sonnet-4-5");
    expect(maskSecrets("baseUrl: https://api.example.com/v1")).toBe("baseUrl: https://api.example.com/v1");
  });

  it("keeps a recognizable prefix so the shape stays identifiable", () => {
    const masked = maskSecrets("api_key=sk-live2eQ7wTy9");
    expect(masked.startsWith("api_key=sk-li…".slice(0, 10))).toBe(true);
    expect(masked).not.toContain("2eQ7wTy9");
  });
});
