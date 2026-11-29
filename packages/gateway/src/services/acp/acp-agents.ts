import type { CanonicalAdapterId } from "../../lib/adapter-ids.js";

/**
 * How a CLI speaks ACP:
 * - native: the CLI itself has an ACP stdio entry point (`opencode acp`).
 * - bridge: a separate adapter process wraps the CLI/SDK (`codex-acp`).
 * - unsupported: no known ACP entry point; the CLI stays terminal-only.
 */
export type AcpSupportKind = "native" | "bridge" | "unsupported";

export interface AcpLaunchSpec {
  command: string;
  args: string[];
  env?: Record<string, string> | undefined;
}

export interface AcpAgentDefinition {
  /** Stable id; equals the terminal adapter id for the built-in CLIs. */
  id: string;
  /** Terminal adapter this agent drives, for branding and notifications. */
  cliId: CanonicalAdapterId | null;
  label: string;
  support: AcpSupportKind;
  /** Tried in order; the first whose command resolves is launched. */
  launch: AcpLaunchSpec[];
  /** One-line install command for the bridge, shown when it is missing. */
  installHint?: string | undefined;
  /** Why a CLI has no ACP mode, shown instead of a launch option. */
  unsupportedReason?: string | undefined;
}

/**
 * ACP entry points for the eight terminal CLIs ForgeBadger already manages.
 * Sources: each CLI's `--help` and the ACP registry
 * (cdn.agentclientprotocol.com/registry/v1). Credentials and model defaults
 * stay in each CLI's own config, exactly like the terminal launch: the ACP
 * process inherits the same host environment.
 */
export const BUILTIN_ACP_AGENTS: readonly AcpAgentDefinition[] = [
  {
    id: "claude",
    cliId: "claude",
    label: "Claude Code",
    support: "bridge",
    launch: [{ command: "claude-agent-acp", args: [] }],
    installHint: "npm i -g @agentclientprotocol/claude-agent-acp",
  },
  {
    id: "codex",
    cliId: "codex",
    label: "Codex",
    support: "bridge",
    launch: [{ command: "codex-acp", args: [] }],
    installHint: "npm i -g @agentclientprotocol/codex-acp",
  },
  {
    id: "opencode",
    cliId: "opencode",
    label: "OpenCode",
    support: "native",
    launch: [{ command: "opencode", args: ["acp"] }],
  },
  {
    id: "kimi",
    cliId: "kimi",
    label: "Kimi Code",
    support: "native",
    launch: [{ command: "kimi", args: ["acp"] }],
  },
  {
    id: "pi",
    cliId: "pi",
    label: "PI",
    support: "bridge",
    launch: [{ command: "pi-acp", args: [] }],
    installHint: "npm i -g pi-acp",
  },
  {
    id: "grok",
    cliId: "grok",
    label: "Grok",
    support: "native",
    launch: [{ command: "grok", args: ["agent", "stdio"] }],
  },
  {
    id: "agy",
    cliId: "agy",
    label: "Antigravity",
    support: "native",
    launch: [{ command: "agy", args: ["acp"] }],
  },
  {
    id: "mcode",
    cliId: "mcode",
    label: "MiniMax Code",
    support: "unsupported",
    launch: [],
    unsupportedReason: "MiniMax Code has no ACP entry point yet; use the terminal mode.",
  },
];
