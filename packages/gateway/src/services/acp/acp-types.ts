import type { AcpSupportKind } from "./acp-agents.js";

export type AcpSessionStatus =
  | "initializing"
  | "idle"
  | "running"
  | "awaiting_permission"
  | "stopped"
  | "error";

export type AcpErrorCode =
  | "AUTH_REQUIRED"
  | "SPAWN_FAILED"
  | "INITIALIZE_FAILED"
  | "PROCESS_EXITED"
  | "PROMPT_FAILED";

export interface AcpPlanEntry {
  content: string;
  priority?: string | undefined;
  status: string;
}

export type AcpToolContent =
  | { type: "text"; text: string; truncated?: boolean }
  | { type: "diff"; path: string; oldText: string | null; newText: string; truncated?: boolean }
  | { type: "terminal"; terminalId: string }
  | { type: "resource"; uri: string; name?: string | undefined };

export interface AcpToolLocation {
  path: string;
  line?: number | undefined;
}

export type AcpPermissionState = "pending" | "approved" | "rejected" | "cancelled" | "expired";

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  /** allow_once | allow_always | reject_once | reject_always (other values pass through). */
  kind: string;
}

export interface TimelineBase {
  id: string;
  /** Session revision at which this item last changed; drives delta fetches. */
  rev: number;
  turnId: string | null;
  createdAt: number;
}

export type AcpPermissionItem = Extract<AcpTimelineItem, { kind: "permission" }>;

/** An image the user attached to a prompt; `data` is bare base64, no data: prefix. */
export interface AcpImageRef {
  mimeType: string;
  data: string;
}

export type AcpTimelineItem =
  | (TimelineBase & { kind: "user"; text: string; images?: AcpImageRef[] | undefined })
  | (TimelineBase & { kind: "agent"; text: string })
  | (TimelineBase & { kind: "thought"; text: string })
  | (TimelineBase & {
      kind: "tool";
      title: string;
      toolKind: string;
      status: string;
      content: AcpToolContent[];
      locations: AcpToolLocation[];
      rawInput?: string | undefined;
      rawOutput?: string | undefined;
      updatedAt: number;
    })
  | (TimelineBase & { kind: "plan"; entries: AcpPlanEntry[] })
  | (TimelineBase & {
      kind: "permission";
      title: string;
      toolCallId?: string | undefined;
      options: AcpPermissionOption[];
      state: AcpPermissionState;
      chosenOptionId?: string | undefined;
      resolvedAt?: number | undefined;
    })
  | (TimelineBase & {
      kind: "turn_end";
      stopReason: string;
      durationMs: number;
      errorMessage?: string | undefined;
    })
  | (TimelineBase & { kind: "notice"; level: "info" | "warning" | "error"; code: string; text: string });

export interface AcpSelectOption {
  id: string;
  name: string;
  description?: string | undefined;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  category?: string | undefined;
  currentValue: string;
  options: AcpSelectOption[];
}

export interface AcpCommand {
  name: string;
  description: string;
  hint?: string | undefined;
}

export interface AcpQueuedPrompt {
  id: string;
  text: string;
  createdAt: number;
  images?: AcpImageRef[] | undefined;
}

export interface AcpUsage {
  used?: number | undefined;
  size?: number | undefined;
  costAmount?: number | undefined;
  costCurrency?: string | undefined;
}

export interface AcpSessionSummary {
  id: string;
  projectId: string;
  projectName: string;
  agentId: string;
  agentLabel: string;
  cliId: string | null;
  title: string;
  status: AcpSessionStatus;
  errorCode?: AcpErrorCode | undefined;
  errorMessage?: string | undefined;
  workingDir: string;
  workspaceKind: "project" | "worktree";
  workspaceBranch?: string | undefined;
  /** True while the agent process is attached. */
  live: boolean;
  /** Stopped sessions whose agent can be relaunched. */
  canResume: boolean;
  pendingPermissionCount: number;
  queuedCount: number;
  turnCount: number;
  lastPrompt?: string | undefined;
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number;
}

export interface AcpSessionDetail extends AcpSessionSummary {
  revision: number;
  remoteSessionId: string | null;
  agentInfo?: { name: string; version?: string | undefined } | undefined;
  capabilities: { loadSession: boolean; image: boolean; embeddedContext: boolean };
  authMethods: Array<{ id: string; name: string; description?: string | undefined }>;
  modes: { currentId: string; available: AcpSelectOption[] } | null;
  models: { currentId: string; available: AcpSelectOption[] } | null;
  configOptions: AcpConfigOption[];
  commands: AcpCommand[];
  plan: AcpPlanEntry[] | null;
  usage: AcpUsage | null;
  queue: AcpQueuedPrompt[];
  activeTurnId: string | null;
  turnStartedAt: number | null;
  timeline: AcpTimelineItem[];
  /** False when `timeline` only holds items changed since the requested revision. */
  timelineComplete: boolean;
}

export interface AcpAgentInfo {
  id: string;
  cliId: string | null;
  label: string;
  support: AcpSupportKind;
  available: boolean;
  /** The resolved command line, or the first candidate when none resolves. */
  command: string | null;
  args: string[];
  installHint?: string | undefined;
  unsupportedReason?: string | undefined;
}
