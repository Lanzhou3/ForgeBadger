import type { AdapterDiscovery as RuntimeAdapter } from "@/lib/api";
import type { TranslationKey } from "@/lib/i18n";

export type CliBrandId = "claude" | "codex" | "kimi" | "opencode" | "pi" | "mcode" | "grok" | "agy" | "terminal";

export interface CliBrand {
  id: CliBrandId | "unknown";
  /** Full display name, e.g. "Claude Code". */
  label: string;
  /** Compact display name for dense UI, e.g. "Claude". */
  shortLabel: string;
  /** Accent color taken from the CLI's own brand/theme. */
  color: string;
}

/**
 * Accent colors follow each CLI's own branding:
 * - Claude Code: Anthropic terracotta/coral (#D97757, taken from the official mark)
 * - Codex: violet accent (#AD9DF8, sampled from OpenAI's Codex app icon)
 * - Kimi Code: Kimi blue (#1783FF, taken from the official mark)
 * - OpenCode: OpenCode grayscale (#B7B1B1, from the official dark logo variant;
 *   the opencode.ai brand is deliberately monochrome)
 * - PI: PI blue (#4D9ABF, from the official pi.dev π mark)
 * - MiniMax Code: the product brands itself in blue — the CLI's built-in TUI
 *   "minimax" theme uses #68C0FF as its brand color (and the official app
 *   icon / favicon sit on a #7DC6FF tile). The MiniMax corporate logo's
 *   magenta→coral gradient is not part of the product's own identity.
 */
const CLI_BRANDS: Record<CliBrandId, CliBrand> = {
  claude: { id: "claude", label: "Claude Code", shortLabel: "Claude", color: "#d97757" },
  codex: { id: "codex", label: "Codex", shortLabel: "Codex", color: "#ad9df8" },
  kimi: { id: "kimi", label: "Kimi Code", shortLabel: "Kimi", color: "#1783ff" },
  opencode: { id: "opencode", label: "OpenCode", shortLabel: "OpenCode", color: "#b7b1b1" },
  pi: { id: "pi", label: "PI", shortLabel: "PI", color: "#4d9abf" },
  mcode: { id: "mcode", label: "MiniMax Code", shortLabel: "MiniMax", color: "#68c0ff" },
  // Near-white mark for the dark-first UI. The icon itself uses currentColor.
  grok: { id: "grok", label: "Grok", shortLabel: "Grok", color: "#f5f5f5" },
  // Google Antigravity blue accent (#4285F4).
  agy: { id: "agy", label: "Antigravity", shortLabel: "AGY", color: "#4285f4" },
  terminal: { id: "terminal", label: "Terminal", shortLabel: "Terminal", color: "#71717a" },
};

const UNKNOWN_CLI_BRAND: CliBrand = {
  id: "unknown",
  label: "CLI",
  shortLabel: "CLI",
  color: "#71717a",
};

export function getCliBrand(aiTool?: string | null): CliBrand {
  if (!aiTool) return UNKNOWN_CLI_BRAND;
  if (aiTool === "terminal") return CLI_BRANDS.terminal;
  const normalized = aiTool.trim().toLowerCase() as CliBrandId;
  return CLI_BRANDS[normalized] ?? UNKNOWN_CLI_BRAND;
}

/** Option label for a runtime CLI adapter, with availability suffixes. */
export function runtimeAdapterLabel(
  adapter: Pick<RuntimeAdapter, "label" | "available" | "launchEnabled">,
  t: (key: TranslationKey) => string
): string {
  if (!adapter.available) {
    return `${adapter.label} (${t("projects.runtimeUnavailable")})`;
  }
  if (!adapter.launchEnabled) {
    return `${adapter.label} (${t("projects.runtimeLaunchDisabled")})`;
  }
  return adapter.label;
}
