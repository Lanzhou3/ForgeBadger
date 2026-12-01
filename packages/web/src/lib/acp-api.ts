import { fetchJson, type ProjectGitChanges } from "@/lib/api";

export type AcpSupportKind = "native" | "bridge" | "unsupported";

export interface AcpAgentInfo {
  id: string;
  cliId: string | null;
  label: string;
  support: AcpSupportKind;
  available: boolean;
  command: string | null;
  args: string[];
  installHint?: string;
  unsupportedReason?: string;
}

export type AcpSessionStatus = "initializing" | "idle" | "running" | "awaiting_permission" | "stopped" | "error";
export type AcpErrorCode = "AUTH_REQUIRED" | "SPAWN_FAILED" | "INITIALIZE_FAILED" | "PROCESS_EXITED" | "PROMPT_FAILED";

export interface AcpPlanEntry {
  content: string;
  priority?: string;
  status: string;
}

export type AcpToolContent =
  | { type: "text"; text: string; truncated?: boolean }
  | { type: "diff"; path: string; oldText: string | null; newText: string; truncated?: boolean }
  | { type: "terminal"; terminalId: string }
  | { type: "resource"; uri: string; name?: string };

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

interface TimelineBase {
  id: string;
  rev: number;
  turnId: string | null;
  createdAt: number;
}

export type AcpUserItem = TimelineBase & { kind: "user"; text: string; images?: AcpImageRef[] };
export type AcpAgentItem = TimelineBase & { kind: "agent"; text: string };
export type AcpThoughtItem = TimelineBase & { kind: "thought"; text: string };
export type AcpToolItem = TimelineBase & {
  kind: "tool";
  title: string;
  toolKind: string;
  status: string;
  content: AcpToolContent[];
  locations: Array<{ path: string; line?: number }>;
  rawInput?: string;
  rawOutput?: string;
  updatedAt: number;
};
export type AcpPlanItem = TimelineBase & { kind: "plan"; entries: AcpPlanEntry[] };
export type AcpPermissionItem = TimelineBase & {
  kind: "permission";
  title: string;
  toolCallId?: string;
  options: AcpPermissionOption[];
  state: "pending" | "approved" | "rejected" | "cancelled" | "expired";
  chosenOptionId?: string;
  resolvedAt?: number;
};
export type AcpTurnEndItem = TimelineBase & {
  kind: "turn_end";
  stopReason: string;
  durationMs: number;
  errorMessage?: string;
};
export type AcpNoticeItem = TimelineBase & { kind: "notice"; level: "info" | "warning" | "error"; code: string; text: string };

export type AcpTimelineItem =
  | AcpUserItem
  | AcpAgentItem
  | AcpThoughtItem
  | AcpToolItem
  | AcpPlanItem
  | AcpPermissionItem
  | AcpTurnEndItem
  | AcpNoticeItem;

export interface AcpSelectOption {
  id: string;
  name: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  category?: string;
  currentValue: string;
  options: AcpSelectOption[];
}

export interface AcpCommand {
  name: string;
  description: string;
  hint?: string;
}

/** An image attached to a prompt; `data` is bare base64, no data: prefix. */
export interface AcpImageRef {
  mimeType: string;
  data: string;
}

/** Context consumption reported by the agent through `usage_update`. */
export interface AcpUsage {
  used?: number;
  size?: number;
  costAmount?: number;
  costCurrency?: string;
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
  errorCode?: AcpErrorCode;
  errorMessage?: string;
  workingDir: string;
  workspaceKind: "project" | "worktree";
  workspaceBranch?: string;
  live: boolean;
  canResume: boolean;
  pendingPermissionCount: number;
  queuedCount: number;
  turnCount: number;
  lastPrompt?: string;
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number;
}

export interface AcpSessionDetail extends AcpSessionSummary {
  revision: number;
  remoteSessionId: string | null;
  agentInfo?: { name: string; version?: string };
  capabilities: { loadSession: boolean; image: boolean; embeddedContext: boolean };
  authMethods: Array<{ id: string; name: string; description?: string }>;
  modes: { currentId: string; available: AcpSelectOption[] } | null;
  models: { currentId: string; available: AcpSelectOption[] } | null;
  configOptions: AcpConfigOption[];
  commands: AcpCommand[];
  plan: AcpPlanEntry[] | null;
  usage: AcpUsage | null;
  queue: Array<{ id: string; text: string; createdAt: number; images?: AcpImageRef[] }>;
  activeTurnId: string | null;
  turnStartedAt: number | null;
  timeline: AcpTimelineItem[];
  timelineComplete: boolean;
}

const base = "/api/v1/acp";
const enc = encodeURIComponent;

function post<T>(path: string, body?: unknown): Promise<T> {
  return fetchJson<T>(path, { method: "POST", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
}

export async function listAcpAgents(): Promise<AcpAgentInfo[]> {
  return (await fetchJson<{ agents: AcpAgentInfo[] }>(`${base}/agents`)).agents;
}

export async function listAcpSessions(): Promise<AcpSessionSummary[]> {
  return (await fetchJson<{ sessions: AcpSessionSummary[] }>(`${base}/sessions`)).sessions;
}

export async function createAcpSession(input: {
  projectId: string;
  agentId: string;
  workspaceMode?: "project" | "worktree";
  prompt?: string;
}): Promise<AcpSessionDetail> {
  return (await post<{ session: AcpSessionDetail }>(`${base}/sessions`, input)).session;
}

export async function getAcpSession(id: string, since?: number): Promise<AcpSessionDetail> {
  const query = since ? `?since=${since}` : "";
  return (await fetchJson<{ session: AcpSessionDetail }>(`${base}/sessions/${enc(id)}${query}`)).session;
}

export async function sendAcpPrompt(id: string, text: string, images: AcpImageRef[] = []): Promise<AcpSessionSummary> {
  return (await post<{ session: AcpSessionSummary }>(`${base}/sessions/${enc(id)}/prompt`, {
    text,
    ...(images.length > 0 ? { images } : {}),
  })).session;
}

export async function removeAcpQueuedPrompt(id: string, queueId: string): Promise<AcpSessionSummary> {
  return (
    await fetchJson<{ session: AcpSessionSummary }>(`${base}/sessions/${enc(id)}/queue/${enc(queueId)}`, { method: "DELETE" })
  ).session;
}

export async function respondAcpPermission(
  id: string,
  requestId: string,
  decision: { optionId: string } | { decision: "allow" | "reject" },
): Promise<AcpSessionSummary> {
  return (await post<{ session: AcpSessionSummary }>(`${base}/sessions/${enc(id)}/permissions/${enc(requestId)}`, decision)).session;
}

export async function cancelAcpTurn(id: string): Promise<AcpSessionSummary> {
  return (await post<{ session: AcpSessionSummary }>(`${base}/sessions/${enc(id)}/cancel`)).session;
}

export async function setAcpMode(id: string, modeId: string): Promise<AcpSessionSummary> {
  return (await post<{ session: AcpSessionSummary }>(`${base}/sessions/${enc(id)}/mode`, { modeId })).session;
}

export async function setAcpModel(id: string, modelId: string): Promise<AcpSessionSummary> {
  return (await post<{ session: AcpSessionSummary }>(`${base}/sessions/${enc(id)}/model`, { modelId })).session;
}

export async function setAcpConfigOption(id: string, configId: string, value: string): Promise<AcpSessionSummary> {
  return (await post<{ session: AcpSessionSummary }>(`${base}/sessions/${enc(id)}/config`, { configId, value })).session;
}

export async function stopAcpSession(id: string): Promise<AcpSessionSummary> {
  return (await post<{ session: AcpSessionSummary }>(`${base}/sessions/${enc(id)}/stop`)).session;
}

export async function resumeAcpSession(id: string): Promise<AcpSessionSummary> {
  return (await post<{ session: AcpSessionSummary }>(`${base}/sessions/${enc(id)}/resume`)).session;
}

export async function deleteAcpSession(id: string): Promise<{ deleted: true }> {
  return fetchJson<{ deleted: true }>(`${base}/sessions/${enc(id)}`, { method: "DELETE" });
}

export async function getAcpSessionGitChanges(id: string): Promise<ProjectGitChanges> {
  return (await fetchJson<{ git: ProjectGitChanges }>(`${base}/sessions/${enc(id)}/git/changes`)).git;
}

export const ACP_SESSIONS_QUERY_KEY = ["acp-sessions"] as const;
export const ACP_AGENTS_QUERY_KEY = ["acp-agents"] as const;
export const acpSessionQueryKey = (id: string) => ["acp-session", id] as const;
