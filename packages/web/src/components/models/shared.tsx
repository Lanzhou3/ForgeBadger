import type {
  AdapterAppliedStatus,
  ProviderApiFormat,
  ProviderAuthType,
  ProviderBalanceEntry,
  ProviderCredentialSummary,
  ProviderProductType,
  ProviderProfile,
  ProviderSupportedAdapter,
} from "@/lib/api";

export interface CustomProviderForm {
  name: string;
  providerKey: string;
  productType?: ProviderProductType;
  apiFormat: ProviderApiFormat;
  authType: ProviderAuthType;
  /** Raw stored endpoint; kept so an edit never drops a provider's bare baseUrl. */
  baseUrl: string;
  anthropicBaseUrl: string;
  openaiBaseUrl: string;
  supportedAdapters: ProviderSupportedAdapter[];
  allowPlaintextHttp: boolean;
  allowPrivateNetworks: boolean;
}

export interface CredentialForm {
  plaintextSecret: string;
}

export function credentialDisplayName(credential: Pick<ProviderCredentialSummary, "id" | "label">, apiKeyLabel: string): string {
  return credential.label?.trim() || `${apiKeyLabel} · ${credential.id}`;
}

export interface ModelForm {
  name: string;
  modelId: string;
  /** Checked common capability tags. */
  capabilities: string[];
  /** Free-form supplement for capabilities outside the common set. */
  customCapabilities: string;
  contextWindow: string;
  /** Checked thinking effort levels (Kimi Code support_efforts). */
  supportEfforts: string[];
  /** Default thinking effort (Kimi Code default_effort); "" = unset. */
  defaultEffort: string;
}

export type DeleteTarget =
  | { kind: "provider"; providerId: string; name: string }
  | { kind: "model"; modelId: string; name: string }
  | { kind: "credential"; credentialId: string; name: string };

export type Translate = (key: any) => string;

export const emptyCustomProvider: CustomProviderForm = {
  name: "",
  providerKey: "",
  productType: "payg_api",
  apiFormat: "anthropic",
  authType: "api_key",
  baseUrl: "",
  anthropicBaseUrl: "",
  openaiBaseUrl: "",
  supportedAdapters: ["claude"],
  allowPlaintextHttp: false,
  allowPrivateNetworks: false,
};

export function slugifyProviderKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Build the provider-dialog form from a stored provider profile. Providers
 * created outside this dialog may carry only a bare baseUrl, so when neither
 * format-specific field is set, fall back to it on the side matching the
 * provider's wire format (anthropic vs. everything else).
 */
export function hydrateCustomProviderForm(provider: ProviderProfile): CustomProviderForm {
  const anthropicBaseUrl = provider.anthropicBaseUrl ?? "";
  const openaiBaseUrl = provider.openaiBaseUrl ?? "";
  const baseUrl = provider.baseUrl ?? "";
  const fallbackBaseUrl = baseUrl && !anthropicBaseUrl && !openaiBaseUrl ? baseUrl : "";
  return {
    name: provider.name,
    providerKey: provider.providerKey,
    productType: provider.productType ?? "payg_api",
    apiFormat: provider.apiFormat,
    authType: provider.authType,
    baseUrl,
    anthropicBaseUrl: anthropicBaseUrl || (provider.apiFormat === "anthropic" ? fallbackBaseUrl : ""),
    openaiBaseUrl: openaiBaseUrl || (provider.apiFormat === "anthropic" ? "" : fallbackBaseUrl),
    supportedAdapters: [...provider.supportedAdapters],
    allowPlaintextHttp: provider.allowPlaintextHttp ?? false,
    allowPrivateNetworks: provider.allowPrivateNetworks ?? false,
  };
}

/** Endpoint submitted as the provider's bare baseUrl. */
export function customProviderPrimaryBaseUrl(form: CustomProviderForm): string {
  return form.anthropicBaseUrl.trim() || form.openaiBaseUrl.trim() || form.baseUrl.trim();
}

export function customProviderHasEndpoint(form: CustomProviderForm): boolean {
  return Boolean(customProviderPrimaryBaseUrl(form));
}

export function customProviderHasPlaintextHttp(form: CustomProviderForm): boolean {
  const urls = [form.baseUrl, form.anthropicBaseUrl, form.openaiBaseUrl].map((url) => url.trim()).filter(Boolean);
  return urls.some((url) => url.toLowerCase().startsWith("http://"));
}

/** True when any configured endpoint points at a loopback / private / single-label host. */
export function customProviderHasPrivateNetworkUrl(form: CustomProviderForm): boolean {
  const urls = [form.baseUrl, form.anthropicBaseUrl, form.openaiBaseUrl].map((url) => url.trim()).filter(Boolean);
  return urls.some((url) => {
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return false;
    }
    if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
    if (host === "localhost" || host === "::1") return true;
    if (host.startsWith("fd") || host.startsWith("fc")) return true; // IPv6 unique-local
    if (host.endsWith(".local")) return true;
    if (!host.includes(".")) return true; // single-label: mDNS / LAN / docker service name
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      const octets = host.split(".").map((segment) => Number.parseInt(segment, 10));
      const a = octets[0] ?? 0;
      const b = octets[1] ?? 0;
      if (a === 127 || a === 10 || a === 0) return true;
      if (a === 192 && b === 168) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 169 && b === 254) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
    }
    return false;
  });
}

export const emptyCredential: CredentialForm = {
  plaintextSecret: "",
};

export const emptyModel: ModelForm = {
  name: "",
  modelId: "",
  capabilities: ["chat", "code"],
  customCapabilities: "",
  contextWindow: "",
  supportEfforts: [],
  defaultEffort: "",
};

export function adapterLabel(adapter: ProviderSupportedAdapter): string {
  if (adapter === "claude") return "Claude Code";
  if (adapter === "opencode") return "OpenCode";
  if (adapter === "codex") return "Codex";
  if (adapter === "kimi") return "Kimi Code";
  if (adapter === "agy") return "Antigravity";
  return adapter;
}

export function productTypeLabel(productType: string | null | undefined, t: Translate): string {
  if (productType === "coding_plan") return t("models.productTypeCodingPlan");
  if (productType === "token_plan") return t("models.productTypeTokenPlan");
  if (productType === "subscription") return t("models.productTypeSubscription");
  if (productType === "local") return t("models.productTypeLocal");
  return t("models.productTypePaygApi");
}

export function formatCheckedAt(value: string, locale: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}

/**
 * Derive the 0-100 *used* percentage for a balance entry. Percent-denominated
 * entries (e.g. MiniMax quota windows report remaining %) are inverted;
 * bounded quota windows (e.g. Kimi request limits) use 1 - remaining/limit.
 * Plain currency balances have no bound and return undefined (no progress bar).
 */
export function balanceEntryUsedPercent(
  entry: Pick<ProviderBalanceEntry, "remaining" | "unit" | "limit">
): number | undefined {
  if (entry.unit === "%") return clampPercent(100 - entry.remaining);
  if (entry.limit !== undefined && entry.limit > 0) {
    return clampPercent((1 - entry.remaining / entry.limit) * 100);
  }
  return undefined;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

export function applyTargetsForProvider(provider: ProviderProfile | undefined): ProviderSupportedAdapter[] {
  if (!provider) return [];
  return [...provider.supportedAdapters];
}

/** Human-readable API protocol label; never expose the raw enum to users. */
export function apiFormatLabel(format: ProviderApiFormat, t: Translate): string {
  switch (format) {
    case "anthropic": return t("models.apiFormatAnthropic");
    case "openai-responses": return t("models.apiFormatOpenaiResponses");
    case "openai-compatible": return t("models.apiFormatOpenaiChat");
    case "google": return t("models.apiFormatGoogle");
    default: return format;
  }
}

/** Short hint shown next to the API format option in the provider form. */
export function apiFormatHint(format: ProviderApiFormat, t: Translate): string {
  switch (format) {
    case "anthropic": return t("models.apiFormatHintAnthropic");
    case "openai-responses": return t("models.apiFormatHintOpenaiResponses");
    case "openai-compatible": return t("models.apiFormatHintOpenaiChat");
    case "google": return t("models.apiFormatHintGoogle");
    default: return "";
  }
}

/** Human-readable credential auth label; never expose the raw enum to users. */
export function authTypeLabel(authType: ProviderAuthType, t: Translate): string {
  switch (authType) {
    case "api_key": return t("models.authTypeApiKey");
    case "bearer_token": return t("models.authTypeBearerToken");
    case "oauth": return t("models.authTypeOauth");
    case "none": return t("models.authTypeNone");
    default: return authType;
  }
}

/** Short hint shown next to the auth type option in the provider form. */
export function authTypeHint(authType: ProviderAuthType, t: Translate): string {
  switch (authType) {
    case "api_key": return t("models.authTypeHintApiKey");
    case "bearer_token": return t("models.authTypeHintBearerToken");
    case "oauth": return t("models.authTypeHintOauth");
    case "none": return t("models.authTypeHintNone");
    default: return "";
  }
}

/** Common capability tags offered as one-tap checkboxes in the model form. */
export const COMMON_MODEL_CAPABILITIES = ["chat", "code", "vision", "video", "tools", "reasoning", "embedding"] as const;

/**
 * Thinking effort levels understood by Kimi Code model entries
 * (config.toml support_efforts / default_effort). Mirrors the Gateway enum;
 * Codex's minimal|low|medium|high request-parameter ladder is a separate
 * mechanism and is not part of this list.
 */
export const THINKING_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

export function parseCapabilities(input: string): string[] {
  const seen = new Set<string>();
  for (const item of input.split(",")) {
    const capability = item.trim();
    if (capability) seen.add(capability);
  }
  return [...seen];
}

/**
 * Merge the checked common capabilities with a free-form supplement input into
 * a de-duplicated, order-stable list (common tags first, extras appended).
 */
export function mergeCapabilities(checked: readonly string[], customInput: string): string[] {
  const merged: string[] = [];
  for (const capability of [...checked, ...parseCapabilities(customInput)]) {
    if (capability && !merged.includes(capability)) merged.push(capability);
  }
  return merged;
}

/** Split stored capabilities into common checkbox values + custom remainder. */
export function splitCapabilities(capabilities: readonly string[]): { checked: string[]; custom: string } {
  const common = new Set<string>(COMMON_MODEL_CAPABILITIES);
  const checked: string[] = [];
  const custom: string[] = [];
  for (const capability of capabilities) {
    if (common.has(capability)) checked.push(capability);
    else custom.push(capability);
  }
  return { checked, custom: custom.join(",") };
}

export function appliedStatusForAdapter(
  statuses: readonly AdapterAppliedStatus[] | undefined,
  adapter: ProviderSupportedAdapter
): AdapterAppliedStatus | null {
  return statuses?.find((status) => status.adapter === adapter) ?? null;
}

/** True when the given provider is the one currently applied to this CLI. */
export function isProviderActiveOnAdapter(
  status: AdapterAppliedStatus | null | undefined,
  providerId: string
): boolean {
  return Boolean(status?.applied && status.applied.providerProfileId === providerId);
}

export function EmptyLine({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center rounded-md border border-dashed border-border/70 px-4 py-6 text-center text-sm text-muted-foreground">
      {text}
    </div>
  );
}

export function SummaryCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate text-sm font-medium">{value}</div>
    </div>
  );
}
