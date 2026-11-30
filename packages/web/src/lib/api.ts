import { clearToken, clearUser, getToken } from "@/lib/auth";
import type { NotificationCategory, StoredNotification } from "@/lib/notifications";
import { getGatewayBaseUrl } from "@/lib/runtime-config";

export interface GateASession {
  id: string;
  attachToken: string;
  /** Historical API field name; identifies the built-in terminal session. */
  runtimeSessionName: string;
  status: string;
}

export interface User {
  id: string;
  email: string;
  role?: "admin" | "user" | string;
  status?: "active" | "disabled" | string;
}

export interface AuthPayload {
  token: string;
  user: User;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  rootPath?: string;
  source?: string;
  aiTool?: string;
  templateId?: string | null;
  description?: string | null;
  status?: string;
}

export interface ProjectManagerEvidenceRef {
  kind?: string;
  label?: string;
  status?: string;
  ref?: string;
  path?: string;
  sessionId?: string;
  feishuChatId?: string;
  feishuMessageId?: string;
  createdAt?: string;
}

export interface ProjectManagerGoal {
  id: string;
  projectId: string;
  summary: string;
  constraints: string[];
  acceptanceCriteria: string[];
  status: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectManagerGoalInput {
  summary: string;
  constraints?: string[];
  acceptanceCriteria?: string[];
  status?: string;
}

export type ProjectManagerWorkItemStatus =
  | "todo"
  | "in_progress"
  | "blocked"
  | "ready_for_review"
  | "done"
  | "cancelled";

export type ProjectManagerTaskPacketQueueStatus =
  | "planned"
  | "running"
  | "waiting_for_review"
  | "blocked"
  | "completed"
  | "cancelled";

export interface ProjectManagerWorkItem {
  manualCompletion?: {reason: string; actorId: string; createdAt: number} | null;
  revision?: number;
  assigneeId?: string | null;
  reviewerId?: string | null;
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  status: ProjectManagerWorkItemStatus;
  priority: number;
  acceptanceCriteria: string[];
  evidenceRefCount: number;
  evidenceRefs: ProjectManagerEvidenceRef[];
  stageId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectManagerTaskPacket {
  id: string;
  projectId: string;
  workItemId: string;
  workItemStatus: ProjectManagerWorkItemStatus;
  queueStatus: ProjectManagerTaskPacketQueueStatus;
  title: string;
  updatedAt: number;
  prompt: string;
  acceptanceCriteria: string[];
  expectedVerification: string[];
  evidenceRequirements: string[];
  runtime: {
    adapter: string;
    templateId: string;
  };
  sessionLink: {
    sessionId: string;
    status: string;
    aiTool: string;
    href: string;
  } | null;
  blockedReason: "no_linked_session" | "linked_session_not_running" | null;
}

export interface ProjectManagerStarterPack {
  id: string;
  name: string;
  description: string;
  recommendedAdapter: "claude" | "opencode" | "codex" | "kimi" | "pi" | "mcode" | "grok" | "agy";
  promptFrame: string;
  acceptanceChecklist: string[];
  verificationGuidance: string[];
  evidenceFields: string[];
}

export interface ProjectManagerWorkItemInput {
  assigneeId?: string | null;
  reviewerId?: string | null;
  title: string;
  description?: string | null;
  priority?: number;
  acceptanceCriteria?: string[];
  evidenceRefs?: ProjectManagerEvidenceRef[];
  stageId?: string | null;
}

export interface ProjectManagerWorkItemUpdateInput {
  expectedRevision?: number;
  assigneeId?: string | null;
  reviewerId?: string | null;
  title?: string;
  description?: string | null;
  priority?: number;
  acceptanceCriteria?: string[];
  stageId?: string | null;
}

export interface ProjectManagerWorkItemStatusInput {
  expectedRevision?: number;
  status: ProjectManagerWorkItemStatus;
  evidenceRefs?: ProjectManagerEvidenceRef[];
  manualCompletionReason?: string;
}

export interface ProjectManagerBatchStatusInput {
  updates: Array<{
    expectedRevision?: number;
    workItemId: string;
    status: ProjectManagerWorkItemStatus;
    evidenceRefs?: ProjectManagerEvidenceRef[];
    manualCompletionReason?: string;
  }>;
}

export interface ProjectManagerWorkItemDeleteInput {
  expectedRevision?: number;
  confirm: true;
}

export interface ProjectManagerEvidenceInput {
  expectedRevision?: number;
  evidenceRefs: ProjectManagerEvidenceRef[];
}

export type ProjectManagerLedgerEventType =
  | "goal_updated"
  | "work_item_created"
  | "work_item_updated"
  | "work_item_deleted"
  | "work_item_status_changed"
  | "evidence_attached"
  | "blocker_recorded"
  | "blocker_resolved"
  | "feishu_reference_linked"
  | "next_step_proposed"
  | "manual_completion_recorded"
  | "stage_created"
  | "stage_updated"
  | "stage_deleted"
  | "dependency_added"
  | "dependency_removed";

export interface ProjectManagerLedgerTrace {
  actionType?: "create_work_item" | "update_work_item_status" | "attach_evidence" | string;
  targetType?: "project" | "work_item" | string;
  targetId?: string;
  evidenceRefCount?: number;
  approvalStatus?: "approved" | "failed" | "rejected" | string;
  executionStatus?: "succeeded" | "failed" | string;
}

export interface ProjectManagerLedgerEvent {
  id: string;
  projectId: string;
  workItemId: string | null;
  eventType: ProjectManagerLedgerEventType;
  status: ProjectManagerWorkItemStatus | null;
  evidenceRefCount: number;
  trace?: ProjectManagerLedgerTrace;
  createdAt: number;
}

export interface Template {
  id: string;
  userId?: string | null;
  name: string;
  adapter?: string;
  description?: string | null;
  version?: string;
  visibility?: "private" | "shared" | "admin";
  builtin?: boolean;
  isBuiltin?: boolean;
  status?: string;
  files?: TemplateFile[];
  usageCount?: number;
}

export interface TemplateFile {
  id?: number;
  templateId?: string;
  filePath: string;
  content: string;
  fileType?: string;
  sizeBytes?: number;
}

export interface TemplateInput {
  name: string;
  description?: string;
  adapter?: string;
  version?: string;
  visibility?: "private" | "shared" | "admin";
  files?: Array<{
    filePath: string;
    content: string;
    fileType?: string;
  }>;
}

export interface TemplateUpdateInput {
  name?: string;
  description?: string;
  version?: string;
  visibility?: "private" | "shared" | "admin";
  status?: string;
}

export interface TemplatePackage {
  name: string;
  description?: string | null;
  version: string;
  files: Array<{
    filePath: string;
    content: string;
    fileType: string;
  }>;
  exportedAt: string;
}

export interface TemplateVersion extends TemplatePackage {
  id: number;
  templateId: string;
  action: string;
  createdAt: string;
}

export interface Session {
  id: string;
  attachToken?: string;
  /** Session Server runtime session identifier. */
  runtimeSessionName?: string | null;
  /** Native CLI session id; when present, relaunch resumes that conversation. */
  nativeSessionId?: string | null;
  workspaceKind?: "project" | "worktree";
  workspaceBranch?: string | null;
  workspaceBaseCommit?: string | null;
  workspaceTargetBranch?: string | null;
  status: string;
  name?: string;
  projectId?: string;
  projectName?: string;
  aiTool?: string;
  /** Most recent user prompt, reported by terminals or stored by the Gateway. */
  lastPrompt?: string | null;
  /** ISO timestamp of the last recorded activity, when the Gateway provides it. */
  lastActive?: string | null;
  /** ISO timestamp of session creation, when the Gateway provides it. */
  createdAt?: string | null;
  /** "acp" marks a structured chat session (see lib/acp-api); default terminal. */
  runtime?: "terminal" | "acp";
  /** Permission requests waiting on the user (ACP chat sessions). */
  pendingApprovals?: number;
}

export interface SessionBoardTask {
  id: string;
  title: string;
  status: ProjectManagerWorkItemStatus;
  priority: number;
  projectId: string;
  updatedAt: number;
}

export interface SessionBoard {
  projects: Project[];
  sessions: Session[];
  sessionTasks: Record<string, SessionBoardTask[]>;
}

export interface DependencyStatus {
  name: string;
  available: boolean;
  required?: boolean;
  version?: string;
  error?: string;
}

export interface TerminalRuntimeStatus {
  persistence: "session-server";
  mode: "ready" | "unavailable";
  supported: boolean;
  message: string;
}

export interface DependencyReport {
  dependencies: DependencyStatus[];
  terminalRuntime?: TerminalRuntimeStatus;
}

export type FeishuAuthState = "authenticated" | "unauthenticated" | "unknown";
export type FeishuIdentityMode = "user" | "bot" | "unknown";

export interface FeishuIntegrationStatus {
  available: boolean;
  version?: string;
  authState: FeishuAuthState;
  identityMode: FeishuIdentityMode;
  enabled: boolean;
  emergencyDisabled?: boolean;
  error?: string;
}

export interface FeishuAppAccount {
  appId: string;
  enabled: boolean;
  secretConfigured: boolean;
}

export interface FeishuChannelAccount extends FeishuAppAccount {
  id: string;
  connectionState: string;
  configRevision: number;
  updatedAt: string;
}

export interface FeishuConnectionHealth {
  state: "disabled" | "connecting" | "connected" | "reconnecting" | "unhealthy" | "stopped" | string;
  accountId: string | null;
  configRevision: number | null;
  reconnectAttempt: number;
  lastConnectedAt: string | null;
  lastErrorMessage: string | null;
}

export interface FeishuIntegrationConfig {
  enabled: boolean;
  emergencyDisabled: boolean;
  identityMode: FeishuIdentityMode;
  allowedChatIds: string[];
  commandPrefix: string;
}

export interface UpdateFeishuIntegrationConfigInput {
  enabled?: boolean;
  emergencyDisabled?: boolean;
  identityMode?: FeishuIdentityMode;
  allowedChatIds?: string[];
  commandPrefix?: string;
}

export type ChannelPlatform = "feishu" | "telegram";

export interface TelegramChannelAccount {
  id: string;
  botUsername: string | null;
  enabled: boolean;
  secretConfigured: boolean;
  connectionState: string;
  configRevision: number;
  lastConnectedAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  updatedAt: string;
}

export interface SaveTelegramChannelAccountInput {
  botToken?: string;
  enabled: boolean;
}

export interface TelegramIntegrationConfig {
  enabled: boolean;
  emergencyDisabled: boolean;
  allowedChatIds: string[];
}

export interface UpdateTelegramIntegrationConfigInput {
  enabled?: boolean;
  emergencyDisabled?: boolean;
  allowedChatIds?: string[];
}

export interface ChannelDiagnosticCheck {
  status?: 'passed' | 'failed' | 'untested' | 'pending';
  key: "credentials" | "connection" | "identity" | "route" | "model" | "delivery";
  ok: boolean;
  detail: string;
  fixHint: string;
}

export interface ChannelDiagnostics {
  channel: ChannelPlatform;
  generatedAt: number;
  checks: ChannelDiagnosticCheck[];
}

export interface FeishuUserMapping {
  id: string;
  feishuUserId: string;
  forgebadgerUserId: string;
  displayName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReplaceFeishuUserMappingInput {
  feishuUserId: string;
  forgebadgerUserId: string;
  displayName?: string | null;
}

export interface LocalDiagnosticsExport {
  generatedAt: string;
  app: {
    name: "ForgeBadger";
    version: string;
  };
  runtime: {
    node: string;
    platform: string;
    arch: string;
  };
  counts: Record<string, number>;
  dashboardHealth: unknown;
  adapters: Array<{
    id: string;
    command: string;
    runtimeModes: string[];
  }>;
  modelProviders: {
    counts: {
      providers: number;
      activeProviders: number;
      models: number;
      activeModels: number;
      credentials: number;
      activeCredentials: number;
      defaultModels: number;
    };
    apiFormats: Record<string, number>;
    providers: Array<{
      id: string;
      name: string;
      providerKey: string;
      apiFormat: string;
      authType: string;
      status: string;
      modelCount: number;
      activeModelCount: number;
      credentialCount: number;
      activeCredentialCount: number;
      hasDefaultModel: boolean;
      readyForUse: boolean;
    }>;
  };
  integrations?: {
    feishu?: FeishuIntegrationStatus;
  };
  environment: Record<string, unknown>;
}

export interface Skill {
  /** Null or absent means this entry contains Markdown only. */
  resourceManifest?: string | null;
  id: string;
  name: string;
  source: string;
  description?: string | null;
  content?: string;
  version?: string;
  visibility?: "private" | "shared" | "admin";
  isEnabled: boolean;
  /** JSON-serialized SkillRemoteProvenance for skills installed from a remote repository. */
  remoteProvenance?: string | null;
}

export interface SkillRemoteProvenanceLastCheck {
  checkedAt: string;
  latestCommitSha: string;
  updateAvailable: boolean;
}

export interface SkillRemoteProvenance {
  storage?: "database";
  legacyGlobalMirror?: boolean;
  sourceUrl?: string;
  packageHash?: string;
  kind: "github" | "marketplace" | string;
  repo: string;
  ref: string;
  path?: string;
  resolvedCommitSha: string;
  contentHash: string;
  installedAt: string;
  marketplaceSourceId?: string;
  pluginName?: string;
  lastCheck?: SkillRemoteProvenanceLastCheck;
}

export function parseSkillRemoteProvenance(
  skill: Pick<Skill, "remoteProvenance">
): SkillRemoteProvenance | null {
  const raw = skill.remoteProvenance;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SkillRemoteProvenance> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.repo !== "string" ||
      typeof parsed.resolvedCommitSha !== "string"
    ) {
      return null;
    }
    return parsed as SkillRemoteProvenance;
  } catch {
    return null;
  }
}

export interface SkillDiscovery {
  rejectedSkills?: { path: string; reason: string }[];
  roots: string[];
  discoveredRoots?: string[];
  discoveredCount: number;
  createdCount: number;
  updatedCount: number;
  deletedCount: number;
  skippedCount: number;
}

export interface SkillTemplate {
  id: "plan" | "review" | "verify" | "debug" | "release" | string;
  name: string;
  title: string;
  description: string;
  source: string;
  version: string;
  content: string;
}

export interface AdminUser {
  id: string;
  email: string;
  role: "admin" | "user" | string;
  status: "active" | "disabled" | string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AdminUserUpdateInput {
  role?: "admin" | "user";
  status?: "active" | "disabled";
}

export interface SkillSource {
  id: string;
  label: string;
  description: string;
  installMode: "manual" | "catalog" | "remote";
  starterContent: string;
  defaultVersion: string;
}

export interface CatalogSource {
  id: string;
  sourceId: string;
  type: "skill" | "template";
  label: string;
  url: string;
  status: string;
  lastRefreshedAt?: string | null;
}

export interface CatalogItem {
  id: string;
  sourceId: string;
  itemType: "skill" | "template";
  externalId: string;
  name: string;
  description?: string | null;
  version?: string | null;
  metadata?: unknown;
  fetchedAt: string;
}

export interface ProjectSkill {
  skillId: string;
  name: string;
  description?: string | null;
  source: string;
  content: string;
  version: string;
  isEnabled: boolean;
  selectionState?: "inherited_enabled" | "inherited_disabled" | "project_enabled" | "project_disabled";
}

export type ProviderAuthType = "api_key" | "bearer_token" | "oauth" | "none";
/** Wire protocol the provider endpoint speaks (not the vendor). */
export type ProviderApiFormat = "anthropic" | "openai-responses" | "openai-compatible" | "google";
export type ProviderSupportedAdapter = "claude" | "opencode" | "codex" | "kimi" | "pi" | "mcode" | "grok" | "agy";

/**
 * Canonical adapter id list for the web surface.
 *
 * The gateway derives `AdapterDiscovery["id"]` from its own single source, but
 * the hand-written unions above still had to be extended one adapter at a
 * time — and that already drifted (several pickers shipped without `pi`).
 * UIs that enumerate adapters should build from this instead of re-spelling
 * the list.
 */
export const runtimeAdapterIds = [
  "claude",
  "opencode",
  "codex",
  "kimi",
  "pi",
  "mcode",
  "grok",
  "agy"
] as const satisfies readonly ProviderSupportedAdapter[];
export type ProviderProductType = "payg_api" | "coding_plan" | "token_plan" | "subscription" | "local";

export interface ProviderProfile {
  id: string;
  providerKey: string;
  name: string;
  baseUrl: string | null;
  anthropicBaseUrl?: string | null;
  openaiBaseUrl?: string | null;
  region?: string | null;
  productType?: ProviderProductType | null;
  authType: ProviderAuthType;
  apiFormat: ProviderApiFormat;
  supportedAdapters: ProviderSupportedAdapter[];
  opencodeNpm?: string | null;
  allowPlaintextHttp?: boolean;
  allowPrivateNetworks?: boolean;
  status: string;
}

export interface ModelProfile {
  id: string;
  providerProfileId: string;
  providerKey: string;
  providerName: string;
  baseUrl: string | null;
  anthropicBaseUrl?: string | null;
  openaiBaseUrl?: string | null;
  name: string;
  modelId: string;
  capabilities: string[];
  contextWindow: number | null;
  supportEfforts: string[];
  defaultEffort: string | null;
  status: string;
  isDefault: boolean;
}

export interface ProviderModelSyncResult {
  fetchedCount: number;
  createdCount: number;
  updatedCount?: number;
  models: ModelProfile[];
}

export interface ProviderBalanceEntry {
  label: string;
  remaining: number;
  unit: string;
  isAvailable?: boolean;
  limit?: number;
  resetsAt?: string;
}

export interface ProviderBalanceResult {
  supported: boolean;
  detectedProvider?: string;
  balances: ProviderBalanceEntry[];
  checkedAt: string;
  cached?: boolean;
}

/**
 * Read-only view of a CLI's native login state / subscription quota, as
 * reported by GET /cli-accounts. Mirrors the gateway cli-account types.
 */
export type CliAccountAdapter = "claude" | "codex" | "kimi" | "mcode" | "grok";

/**
 * Adapters the gateway can observe a native login/quota for. Narrower than
 * {@link runtimeAdapterIds}: opencode and pi ship no account surface, so the
 * gateway answers 400 for them and the quota panel must not probe them.
 */
export const CLI_ACCOUNT_ADAPTERS = ["claude", "codex", "kimi", "mcode", "grok"] as const satisfies
  readonly CliAccountAdapter[];

export type CliLoginState = "ready" | "custom_endpoint" | "not_authenticated" | "cli_missing" | "unknown";

export interface CliLoginStatus {
  adapter: CliAccountAdapter;
  state: CliLoginState;
  /** Login method, e.g. claude "claude.ai", codex "chatgpt"|"api", kimi "oauth"|"api_key". */
  method?: string;
  /** Human-facing account hint (e.g. email) when the CLI exposes one. */
  accountLabel?: string;
  /** Machine-readable qualifier for ambiguous states (e.g. "token_expired"). */
  detailCode?: string;
}

export type CliQuotaUnsupportedReason =
  | "keychain"
  | "no_native_login"
  | "api_key_mode"
  | "token_expired"
  | "setup_token_scope"
  | "upstream_error";

export interface CliQuotaEntry {
  label: string;
  unit: "percent" | "count" | "currency";
  /** 0-100 usage percentage when the endpoint reports one. */
  usedPercent?: number;
  remaining?: number;
  limit?: number;
  /** ISO timestamp when the quota window resets, when reported. */
  resetsAt?: string;
}

export interface CliQuotaResult {
  supported: boolean;
  unsupportedReason?: CliQuotaUnsupportedReason;
  planLabel?: string;
  entries: CliQuotaEntry[];
  fetchedAt: string;
}

export interface CliAccountOverview {
  login: CliLoginStatus;
  quota?: CliQuotaResult;
}

export interface AppliedProviderInfo {
  providerProfileId: string;
  providerName: string;
  providerStatus: string;
  modelProfileId: string | null;
  appliedAt: string;
}

export interface AdapterAppliedProvider {
  providerProfileId: string;
  providerName: string | null;
  providerStatus: string | null;
  modelProfileId: string | null;
  modelId: string | null;
  modelName: string | null;
  appliedAt: string;
}

/** Aggregated per-CLI applied pointer returned by GET /model-providers/applied. */
export interface AdapterAppliedStatus {
  adapter: ProviderSupportedAdapter;
  applied: AdapterAppliedProvider | null;
  /** CLI config default model; always null for non-admin users. */
  configDefaultModel: string | null;
  /** Pointer disagrees with the CLI config (or references a deleted record). */
  stale: boolean;
}

export interface ModelProviderEndpointHealth {
  healthy: boolean;
  endpoint: string;
  latencyMs: number;
  timeoutMs: number;
  statusCode?: number;
  checkedAt: string;
  error?: string;
}

export interface ProviderCredentialSummary {
  id: string;
  providerProfileId: string;
  label: string | null;
  status: string;
  secretPreview: string;
  generation: number;
}

export interface SessionActivity {
  id: string;
  sessionId?: string | null;
  projectId?: string | null;
  type: string;
  status: "info" | "success" | "warning" | "error" | string;
  message: string;
  metadata?: unknown;
  createdAt: string;
}

export interface AiConfigFile {
  relativePath: string;
  scope: "project" | "global";
  role: "instructions" | "settings" | "agent" | "command" | "skill" | "hook" | "other" | string;
  fileType: string;
  exists: boolean;
  editable: boolean;
  content: string;
  sizeBytes: number;
}

export interface AiConfigSnapshot {
  adapter: "claude" | "opencode" | "codex" | "kimi" | string;
  projectRoot: string;
  files: AiConfigFile[];
}

export interface WorkspaceTreeEntry {
  name: string;
  path: string;
  kind: "directory" | "file" | "symlink" | "other" | string;
  sizeBytes?: number;
  updatedAt?: string;
  children?: WorkspaceTreeEntry[];
}

export interface WorkspaceTreeSnapshot {
  projectId: string;
  rootPath: string;
  path: string;
  entries: WorkspaceTreeEntry[];
  truncated: boolean;
}

export interface WorkspaceFileSnapshot {
  projectId: string;
  rootPath: string;
  path: string;
  name: string;
  sizeBytes: number;
  updatedAt: string;
  encoding: "utf8" | string;
  content: string;
  truncated: boolean;
  binary: boolean;
}

export interface AuditLog {
  id: number;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  details: unknown;
  ipAddress?: string | null;
  createdAt: string;
}

export interface AuditLogListOptions {
  resourceType?: string;
  resourceId?: string;
  limit?: number;
  action?: string;
}

export interface UsageSummary {
  totalSessions: number;
  totalDurationMs: number;
  estimatedCostUsd: number;
  costLabel: "estimated";
  byAdapter: Array<{ key: string; adapter: string; sessions: number; durationMs: number; estimatedCostUsd: number }>;
  byProject: Array<{ key: string; sessions: number; durationMs: number; estimatedCostUsd: number }>;
  byModel: Array<{ key: string; sessions: number; durationMs: number; estimatedCostUsd: number }>;
}

export interface UsageRate {
  id: string;
  modelId: string;
  hourlyRateUsd: number;
}

export interface TokenUsageBucket {
  key: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  requestCount: number;
  cacheHitRate: number | null;
}

export interface TokenUsageSummary {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalReasoningTokens: number;
  totalTokens: number;
  requestCount: number;
  cacheHitRate: number | null;
  byAdapter: TokenUsageBucket[];
  byProject: TokenUsageBucket[];
  byModel: TokenUsageBucket[];
}

export interface TokenDailyPoint {
  day: string;
  group: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface UsageSyncResultItem {
  adapter: "claude" | "opencode" | "codex" | "kimi" | "pi" | "mcode" | "grok" | "agy";
  scanned: number;
  inserted: number;
}

export interface UsageSyncResult {
  byAdapter: UsageSyncResultItem[];
  totalInserted: number;
}

export interface AdapterDiscovery {
  id: "claude" | "opencode" | "codex" | "kimi" | "pi" | "mcode" | "grok" | "agy";
  label: string;
  command: string;
  supportLevel: "supported" | "prototype";
  launchEnabled: boolean;
  configDir: string;
  runtimeModes: Array<"terminal" | string>;
  available: boolean;
  status: "available" | "missing" | "check_failed";
  version?: string;
  error?: string;
}

export type RuntimeAdapterId = AdapterDiscovery["id"];

export interface AdapterUpdateStatus {
  id: RuntimeAdapterId;
  state: "missing" | "check_failed" | "up_to_date" | "update_available";
  installedVersion?: string;
  latestVersion?: string;
  latestSource?: "npm" | "homebrew" | "official";
  command: string;
  installCommand: string;
  installRequiresNode?: string;
  error?: string;
}

export interface AdapterInstallResult {
  id: RuntimeAdapterId;
  command: string;
  installedVersion?: string;
  commandAvailable: boolean;
}

export interface AdapterUpdateResult {
  id: RuntimeAdapterId;
  previousVersion: string;
  installedVersion: string;
  latestVersion: string;
  command: string;
  versionStillBehind: boolean;
}

export interface AdapterOperation {
  id: string;
  adapterId: RuntimeAdapterId;
  kind: "install" | "update";
  state: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt?: string;
  result?: AdapterInstallResult | AdapterUpdateResult;
  error?: string;
  errorCode?: "timeout" | "network" | "permission" | "install_method" | "cleanup_uncertain";
}

export type CredentialMode = "host_environment" | "stored_encrypted_key";

export interface SkillInput {
  name: string;
  description?: string;
  source?: string;
  content: string;
  version?: string;
  visibility?: "private" | "shared" | "admin";
}

export interface SkillUpdateInput {
  name?: string;
  description?: string;
  source?: string;
  content?: string;
  version?: string;
  visibility?: "private" | "shared" | "admin";
}

export interface SkillInstallInput {
  sourceId: string;
  name: string;
  description?: string;
  content?: string;
  version?: string;
  url?: string;
  skillId?: string;
  enable?: boolean;
}

export interface GitHubSkillSourcePreviewInput {
  /** "owner/repo" or "owner/repo/sub/path" shorthand. */
  repo: string;
  ref?: string;
}

export interface GitHubSkillPreviewEntry {
  path: string;
  name: string;
  description?: string;
  version?: string;
}

export interface GitHubSkillSourcePreview {
  sha: string;
  /** Normalized "owner/repo" of the previewed source (may differ from the input shorthand). */
  repo?: string;
  skills: GitHubSkillPreviewEntry[];
}

export interface SkillUpdateCheckResult {
  updateAvailable: boolean;
  currentSha: string;
  latestSha: string;
}

export interface SkillUpdateCheckEntry {
  skillId: string;
  name: string;
  updateAvailable: boolean;
  currentSha: string;
  latestSha: string;
  error?: string;
}

export interface SkillUpdateCheckSummary {
  results: SkillUpdateCheckEntry[];
}

export interface MarketplaceRefreshInput {
  /** "owner/repo" shorthand of a GitHub marketplace repository. */
  repo: string;
  label?: string;
  timeoutMs?: number;
}

export interface MarketplaceRefreshResult {
  source: CatalogSource;
  items: CatalogItem[];
  skipped?: { name: string; reason: string }[];
  sha?: string;
  marketplaceName?: string | null;
}

export interface ApiKeySummary {
  id: string;
  userId?: string;
  provider: string;
  label?: string | null;
  status?: string;
  lastUsedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ApiKeyInput {
  provider: string;
  name: string;
  plaintextKey: string;
}

export interface ConfigFilePreview {
  relativePath: string;
  sha256: string;
}

export interface ConfigConflict {
  relativePath: string;
  conflictType: string;
  allowedActions: string[];
  existingSha256?: string;
  incomingSha256?: string;
  diffPreview?: Array<{ line: number; existing: string; incoming: string }>;
}

export interface ConfigPreview {
  plan: {
    dryRun: boolean;
    files: ConfigFilePreview[];
  };
  conflicts: ConfigConflict[];
}

export interface ConfigSyncSummary {
  templateId: string;
  totalFiles: number;
  missingFiles: string[];
  identicalFiles: string[];
  modifiedFiles: string[];
  unsafeFiles: string[];
  requiresDecision: string[];
}

export interface ConfigComplianceSummary extends ConfigSyncSummary {
  status: "compliant" | "needs_attention";
  staleFiles: string[];
}

export interface ConfigSyncPreview extends ConfigPreview {
  summary: ConfigSyncSummary;
}

export interface ConfigComplianceReport {
  compliance: ConfigComplianceSummary;
  conflicts: ConfigConflict[];
  files: ConfigFilePreview[];
}

export interface ConfigWriteResult {
  result: {
    writtenFiles: string[];
    skippedFiles: string[];
    backupPath: string;
    conflicts: ConfigConflict[];
    rollbackAvailable: boolean;
  };
}

export interface ConfigSyncWriteResult extends ConfigWriteResult {
  summary: ConfigSyncSummary;
}

export type ConfigDecision = "skip" | "overwrite";

export interface DashboardStats {
  acceptedDeliveries?: number;
  projects: number;
  sessions: number;
  runningSessions: number;
  skills: number;
  models: number;
  apiKeys: number;
  templates: number;
}

export interface DashboardHealthItem {
  healthy: boolean;
  count?: number;
  /** Stable machine key for the current state; map via dashboard-copy. Optional for older Gateways. */
  code?: string;
  message: string;
}

export interface DashboardHealth {
  gateway: DashboardHealthItem;
  database: DashboardHealthItem;
  projectConfig: DashboardHealthItem;
  models: DashboardHealthItem;
  credentials: DashboardHealthItem;
  sessions: DashboardHealthItem;
  skills: DashboardHealthItem;
}

export interface DashboardSummary {
  stats: DashboardStats;
  health: DashboardHealth;
}

export interface NotificationList {
  notifications: StoredNotification[];
  unreadCount: number;
}

export function defaultConfigConflictDecisions(
  conflicts: ConfigConflict[]
): Record<string, ConfigDecision> {
  return Object.fromEntries(
    conflicts
      .filter((conflict) => conflict.allowedActions.includes("skip"))
      .map((conflict) => [conflict.relativePath, "skip" as const])
  );
}

interface ApiEnvelope<T> {
  code: number;
  data?: T;
  message: string;
  details?: Record<string, unknown>;
}

const DEFAULT_API_TIMEOUT_MS = 30_000;
interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
}

export const gatewayBaseUrl = getGatewayBaseUrl();

export class GatewayApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "GatewayApiError";
  }
}

/** True when the request never reached the Gateway (connection-level failure). */
export function isGatewayUnreachable(error: unknown): boolean {
  return error instanceof GatewayApiError && error.details?.code === "GATEWAY_UNREACHABLE";
}

export function apiUrl(path: string): string {
  const baseUrl = getGatewayBaseUrl().replace(/\/+$/, "");
  return `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
}

export async function fetchJson<T = unknown>(path: string, options: ApiRequestOptions = {}) {
  return (await fetchEnvelope<T>(path, options)).data as T;
}

export async function fetchEnvelope<T = unknown>(path: string, options: ApiRequestOptions = {}) {
  const token = getToken();
  const { request, cleanup } = buildApiRequest(options, token);
  try {
    return await awaitApiRequest(async () => {
      const res = await fetch(apiUrl(path), request);
      const envelope = await readApiEnvelope<T>(res);
      request.signal!.throwIfAborted();
      if (!res.ok) {
        handleUnauthorized(path, token !== null, res.status);
        throw errorFromResponse(res, envelope);
      }
      if (!envelope) throw new GatewayApiError("API request failed", res.status);
      if (envelope.code !== 0) throw errorFromEnvelope(envelope, res.status);
      return envelope;
    }, request.signal!);
  } catch (error) {
    normalizeFetchError(error);
  } finally {
    cleanup();
  }
}

/** The deadline includes headers, body consumption and envelope validation. */
function awaitApiRequest<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) { abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    read().then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function buildApiRequest(options: ApiRequestOptions, token: string | null): {
  request: RequestInit;
  cleanup: () => void;
} {
  const { timeoutMs = DEFAULT_API_TIMEOUT_MS, ...requestOptions } = options;
  const controller = new AbortController();
  const caller = requestOptions.signal;
  const cancel = () => controller.abort(new GatewayApiError(
    "Gateway request cancelled. Sync the operation status before retrying.",
    undefined, { code: "GATEWAY_REQUEST_CANCELLED" }
  ));
  if (caller?.aborted) cancel();
  else caller?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(() => controller.abort(new GatewayApiError(
    "Gateway request timed out. Check that the Gateway service is running.",
    undefined, { code: "GATEWAY_REQUEST_TIMEOUT" }
  )), timeoutMs);
  return {
    request: {
      ...requestOptions,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...requestOptions.headers,
      },
    },
    cleanup: () => {
      clearTimeout(timeout);
      caller?.removeEventListener("abort", cancel);
    },
  };
}

function formatHttpError(res: Response): string {
  return `Gateway request failed with HTTP ${res.status}`;
}

/**
 * A 401 with a locally stored token means the token is expired or revoked.
 * Clear the stale session and bounce to the login page (with a return path)
 * instead of leaving the dashboard in a half-broken pseudo-logged-in state.
 * Auth endpoints manage their own credentials state and are exempt: a failed
 * login attempt must not trigger a redirect loop.
 */
/** Login/register/logout carry the credentials themselves; a 401 there is a
 * wrong password, not a stale session, and must not trigger a redirect.
 * change-password likewise answers 401 for a wrong current password. */
const AUTH_CREDENTIAL_PATHS = [
  "/api/v1/auth/team-invitations/",
  "/api/v1/auth/login",
  "/api/v1/auth/register",
  "/api/v1/auth/logout",
  "/api/v1/auth/change-password",
  "/api/v1/auth/reset-password"
];

/** Provider-credential reveal also answers 401 for a wrong account password. */
function isPasswordChallengePath(path: string): boolean {
  return /^\/api\/v1\/model-providers\/[^/]+\/credentials\/[^/]+\/reveal$/u.test(path);
}

function handleUnauthorized(path: string, hadToken: boolean, status: number): void {
  if (status !== 401 || !hadToken) return;
  if (AUTH_CREDENTIAL_PATHS.some((authPath) => path.startsWith(authPath))) return;
  if (isPasswordChallengePath(path)) return;
  if (typeof window === "undefined") return;
  clearToken();
  clearUser();
  if (window.location.pathname.startsWith("/login")) return;
  const next = window.location.pathname + window.location.search;
  window.location.href = `/login?next=${encodeURIComponent(next)}`;
}

function normalizeFetchError(error: unknown): never {
  if (error instanceof GatewayApiError) {
    throw error;
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    throw new GatewayApiError("Gateway request timed out. Check that the Gateway service is running.");
  }
  // Browsers (and Node) reject fetch with TypeError when the gateway is
  // unreachable at the network level (connection refused, DNS, CORS). Wrap it
  // with the resolved base URL so a stale port or runtime config shows up in
  // the UI instead of a generic "check your credentials" hint.
  if (error instanceof TypeError) {
    throw new GatewayApiError(
      `Cannot reach the Gateway at ${getGatewayBaseUrl()}.`,
      undefined,
      { code: "GATEWAY_UNREACHABLE" }
    );
  }
  throw error;
}

async function readApiEnvelope<T>(res: Response): Promise<ApiEnvelope<T> | null> {
  try {
    return (await res.json()) as ApiEnvelope<T>;
  } catch {
    return null;
  }
}

function errorFromResponse<T>(res: Response, envelope: ApiEnvelope<T> | null): GatewayApiError {
  if (envelope && isErrorEnvelope(envelope)) {
    return errorFromEnvelope(envelope, res.status);
  }
  return new GatewayApiError(formatHttpError(res), res.status);
}

function errorFromEnvelope<T>(envelope: ApiEnvelope<T>, status?: number): GatewayApiError {
  return new GatewayApiError(envelope.message || "API request failed", status, envelope.details);
}

function isErrorEnvelope<T>(envelope: ApiEnvelope<T>): boolean {
  return envelope.code !== 0 || Boolean(envelope.message) || Boolean(envelope.details);
}

export async function login(email: string, password: string) {
  return fetchEnvelope<AuthPayload>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export async function register(email: string, password: string, recoveryKey: string, inviteCode?: string) {
  return fetchEnvelope<AuthPayload>("/api/v1/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password, recoveryKey, ...(inviteCode ? {inviteCode}: {}) }),
  });
}

export async function getMe() {
  return fetchEnvelope<User>("/api/v1/auth/me", { method: "GET" });
}

export async function getAuthBootstrapStatus(signal?: AbortSignal) {
  return fetchEnvelope<{ localSingleUser: boolean }>("/api/v1/auth/bootstrap-status", {
    method: "GET",
    ...(signal ? { signal } : {}),
  });
}

export async function bootstrapLocalSession(signal?: AbortSignal) {
  return fetchEnvelope<AuthPayload & { bootstrapped?: boolean }>("/api/v1/auth/local-bootstrap", {
    method: "POST",
    ...(signal ? { signal } : {}),
    body: JSON.stringify({}),
  });
}

export interface AuthSessionSummary {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent: string | null;
  current: boolean;
}

export async function listAuthSessions(): Promise<{ sessions: AuthSessionSummary[] }> {
  return fetchJson("/api/v1/auth/sessions") as Promise<{ sessions: AuthSessionSummary[] }>;
}

export async function revokeAuthSession(id: string): Promise<{ revoked: number }> {
  return fetchJson(`/api/v1/auth/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE"
  }) as Promise<{ revoked: number }>;
}

export async function revokeOtherAuthSessions(): Promise<{ revoked: number }> {
  return fetchJson("/api/v1/auth/sessions", { method: "DELETE" }) as Promise<{ revoked: number }>;
}

export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<{ revokedSessions: boolean }> {
  return fetchJson("/api/v1/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ currentPassword, newPassword })
  }) as Promise<{ revokedSessions: boolean }>;
}

export async function resetPassword(input: {
  email: string;
  recoveryKey: string;
  newPassword: string;
}): Promise<{ revokedSessions: boolean; recoveryKeyRotated: boolean }> {
  return fetchJson("/api/v1/auth/reset-password", {
    method: "POST",
    body: JSON.stringify(input)
  }) as Promise<{ revokedSessions: boolean; recoveryKeyRotated: boolean }>;
}

export async function getDependencies(): Promise<DependencyReport> {
  return fetchJson("/api/v1/gate-a/dependencies", {
    cache: "no-store"
  }) as Promise<DependencyReport>;
}

export async function getFeishuIntegrationStatus(): Promise<FeishuIntegrationStatus> {
  const data = await fetchJson<{ status: FeishuIntegrationStatus }>("/api/v1/integrations/feishu/status", {
    cache: "no-store"
  });
  return data.status;
}

export async function getFeishuAppAccount(): Promise<FeishuAppAccount | null> {
  const data = await fetchJson<{ account: FeishuAppAccount | null }>("/api/v1/integrations/feishu/account", {
    cache: "no-store"
  });
  return data.account;
}

export async function saveFeishuAppAccount(input: {
  appId: string;
  appSecret?: string;
  enabled: boolean;
}): Promise<FeishuAppAccount> {
  const data = await fetchJson<{ account: FeishuAppAccount }>("/api/v1/integrations/feishu/account", {
    method: "PUT",
    body: JSON.stringify(input)
  });
  return data.account;
}

const CONNECTION_HEALTH_FALLBACK: FeishuConnectionHealth = {
  state: "disabled",
  accountId: null,
  configRevision: null,
  reconnectAttempt: 0,
  lastConnectedAt: null,
  lastErrorMessage: null
};

export async function getFeishuChannelAccount(): Promise<FeishuChannelAccount | null> {
  const data = await fetchJson<{ account: FeishuChannelAccount | null }>("/api/v1/integrations/feishu/account", {
    cache: "no-store"
  });
  return data.account ?? null;
}

export async function saveFeishuChannelAccount(input: {
  appId: string;
  appSecret?: string;
  enabled: boolean;
}): Promise<FeishuChannelAccount> {
  const data = await fetchJson<{ account: FeishuChannelAccount }>("/api/v1/integrations/feishu/account", {
    method: "PUT",
    body: JSON.stringify(input)
  });
  return data.account;
}

export async function getFeishuConnectionHealth(): Promise<FeishuConnectionHealth> {
  const data = await fetchJson<{ health: FeishuConnectionHealth }>("/api/v1/integrations/feishu/health", {
    cache: "no-store"
  });
  return data.health ?? CONNECTION_HEALTH_FALLBACK;
}

export async function emergencyStopFeishu(): Promise<void> {
  await fetchJson("/api/v1/integrations/feishu/emergency-stop", { method: "POST", body: "{}" });
}

export async function getFeishuIntegrationConfig(): Promise<FeishuIntegrationConfig> {
  const data = await fetchJson<{ config: FeishuIntegrationConfig }>("/api/v1/integrations/feishu/config", {
    cache: "no-store"
  });
  return data.config;
}

export async function updateFeishuIntegrationConfig(
  input: UpdateFeishuIntegrationConfigInput
): Promise<FeishuIntegrationConfig> {
  const data = await fetchJson<{ config: FeishuIntegrationConfig }>("/api/v1/integrations/feishu/config", {
    method: "PATCH",
    body: JSON.stringify(input)
  });
  return data.config;
}

export async function listFeishuUserMappings(): Promise<FeishuUserMapping[]> {
  const data = await fetchJson<{ mappings: FeishuUserMapping[] }>("/api/v1/integrations/feishu/user-mappings", {
    cache: "no-store"
  });
  return data.mappings;
}

export async function replaceFeishuUserMappings(
  mappings: ReplaceFeishuUserMappingInput[]
): Promise<FeishuUserMapping[]> {
  const data = await fetchJson<{ mappings: FeishuUserMapping[] }>("/api/v1/integrations/feishu/user-mappings", {
    method: "PUT",
    body: JSON.stringify({ mappings })
  });
  return data.mappings;
}

export async function getTelegramChannelAccount(): Promise<TelegramChannelAccount | null> {
  const data = await fetchJson<{ account: TelegramChannelAccount | null }>("/api/v1/integrations/telegram/account", {
    cache: "no-store"
  });
  return data.account ?? null;
}

export async function saveTelegramChannelAccount(
  input: SaveTelegramChannelAccountInput
): Promise<TelegramChannelAccount> {
  const data = await fetchJson<{ account: TelegramChannelAccount }>("/api/v1/integrations/telegram/account", {
    method: "PUT",
    body: JSON.stringify(input)
  });
  return data.account;
}

export async function getTelegramConnectionHealth(): Promise<FeishuConnectionHealth> {
  const data = await fetchJson<{ health: FeishuConnectionHealth }>("/api/v1/integrations/telegram/health", {
    cache: "no-store"
  });
  return data.health ?? CONNECTION_HEALTH_FALLBACK;
}

export async function getTelegramIntegrationConfig(): Promise<TelegramIntegrationConfig> {
  const data = await fetchJson<{ config: TelegramIntegrationConfig }>("/api/v1/integrations/telegram/config", {
    cache: "no-store"
  });
  return data.config ?? { enabled: true, emergencyDisabled: false, allowedChatIds: [] };
}

export async function updateTelegramIntegrationConfig(
  input: UpdateTelegramIntegrationConfigInput
): Promise<TelegramIntegrationConfig> {
  const data = await fetchJson<{ config: TelegramIntegrationConfig }>("/api/v1/integrations/telegram/config", {
    method: "PATCH",
    body: JSON.stringify(input)
  });
  return data.config ?? { enabled: true, emergencyDisabled: false, allowedChatIds: [] };
}

export async function emergencyStopTelegram(): Promise<void> {
  await fetchJson("/api/v1/integrations/telegram/emergency-stop", { method: "POST", body: "{}" });
}

export async function getChannelDiagnostics(channel: ChannelPlatform): Promise<ChannelDiagnostics> {
  const data = await fetchJson<ChannelDiagnostics>(`/api/v1/channels/${channel}/diagnostics`, {
    cache: "no-store"
  });
  return {
    channel: data.channel ?? channel,
    generatedAt: typeof data.generatedAt === "number" ? data.generatedAt : 0,
    checks: Array.isArray(data.checks) ? data.checks : []
  };
}

export async function getDashboardSummary(): Promise<DashboardSummary> {
  return fetchJson("/api/v1/dashboard/summary") as Promise<DashboardSummary>;
}

export async function listAdminUsers(): Promise<{ users: AdminUser[] }> {
  return fetchJson("/api/v1/admin/users") as Promise<{ users: AdminUser[] }>;
}

export async function updateAdminUser(
  id: string,
  data: AdminUserUpdateInput
): Promise<{ user: AdminUser }> {
  return fetchJson(`/api/v1/admin/users/${id}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  }) as Promise<{ user: AdminUser }>;
}

export interface ListNotificationsOptions {
  category?: NotificationCategory;
}

/** REST rows carry the raw event payload; app_action details live inside it. */
type ServerNotification = Omit<StoredNotification, "category" | "status" | "action"> & {
  category?: NotificationCategory;
  payload?: { action?: unknown; status?: unknown } | null;
};

export async function listNotifications(
  options: ListNotificationsOptions = {}
): Promise<NotificationList> {
  const searchParams = new URLSearchParams();
  if (options.category) searchParams.set("category", options.category);
  const query = searchParams.toString();
  const data = (await fetchJson(
    `/api/v1/notifications${query ? `?${query}` : ""}`
  )) as Partial<{ notifications: ServerNotification[]; unreadCount: number }>;
  return {
    notifications: (data.notifications ?? []).map(mapServerNotification),
    unreadCount: data.unreadCount ?? 0,
  };
}

function mapServerNotification(notification: ServerNotification): StoredNotification {
  const status = notification.payload?.status;
  const action = notification.payload?.action;
  return {
    ...notification,
    category: notification.category ?? "session_event",
    status: status === "success" || status === "error" ? status : undefined,
    action: typeof action === "string" && action.length > 0 ? action : undefined,
  };
}

export async function listAuditLogs(
  options: AuditLogListOptions = {}
): Promise<{ auditLogs: AuditLog[] }> {
  const searchParams = new URLSearchParams();
  if (options.resourceType) searchParams.set("resourceType", options.resourceType);
  if (options.resourceId) searchParams.set("resourceId", options.resourceId);
  if (options.limit !== undefined) searchParams.set("limit", String(options.limit));
  if (options.action) searchParams.set("action", options.action);
  const query = searchParams.toString();
  return fetchJson(`/api/v1/audit-logs${query ? `?${query}` : ""}`) as Promise<{ auditLogs: AuditLog[] }>;
}

export async function exportDiagnostics(): Promise<{ report: LocalDiagnosticsExport }> {
  return fetchJson("/api/v1/diagnostics/export") as Promise<{ report: LocalDiagnosticsExport }>;
}

export async function listActivities(params: {
  sessionId?: string;
  projectId?: string;
  types?: string[];
  limit?: number;
} = {}): Promise<{ activities: SessionActivity[] }> {
  const searchParams = new URLSearchParams();
  if (params.sessionId) searchParams.set("sessionId", params.sessionId);
  if (params.projectId) searchParams.set("projectId", params.projectId);
  if (params.types && params.types.length > 0) searchParams.set("type", params.types.join(","));
  if (params.limit !== undefined) searchParams.set("limit", String(params.limit));
  const query = searchParams.toString();
  return fetchJson(`/api/v1/activities${query ? `?${query}` : ""}`) as Promise<{ activities: SessionActivity[] }>;
}

export async function getUsageSummary(): Promise<{ summary: UsageSummary }> {
  return fetchJson("/api/v1/usage/summary") as Promise<{ summary: UsageSummary }>;
}

export async function getTokenUsageSummary(params: {
  from?: string;
  to?: string;
} = {}): Promise<{ summary: TokenUsageSummary }> {
  const searchParams = new URLSearchParams();
  if (params.from) searchParams.set("from", params.from);
  if (params.to) searchParams.set("to", params.to);
  const query = searchParams.toString();
  return fetchJson(`/api/v1/usage/token-summary${query ? `?${query}` : ""}`) as Promise<{
    summary: TokenUsageSummary;
  }>;
}

export async function getProjectActivity(params: {
  from?: string;
  to?: string;
} = {}): Promise<{ series: TokenDailyPoint[] }> {
  const searchParams = new URLSearchParams();
  if (params.from) searchParams.set("from", params.from);
  if (params.to) searchParams.set("to", params.to);
  const query = searchParams.toString();
  return fetchJson(`/api/v1/usage/project-activity${query ? `?${query}` : ""}`) as Promise<{
    series: TokenDailyPoint[];
  }>;
}

export async function syncUsageTokens(): Promise<{ result: UsageSyncResult }> {
  return fetchJson("/api/v1/usage/sync", { method: "POST" }) as Promise<{
    result: UsageSyncResult;
  }>;
}

export async function listUsageRates(): Promise<{ rates: UsageRate[] }> {
  return fetchJson("/api/v1/usage/rates") as Promise<{ rates: UsageRate[] }>;
}

export async function setUsageRate(modelId: string, hourlyRateUsd: number): Promise<{ rate: UsageRate }> {
  return fetchJson(`/api/v1/usage/rates/${modelId}`, {
    method: "PUT",
    body: JSON.stringify({ hourlyRateUsd }),
  }) as Promise<{ rate: UsageRate }>;
}

export async function markNotificationRead(id: string): Promise<{ notification: StoredNotification }> {
  return fetchJson(`/api/v1/notifications/${id}/read`, {
    method: "POST",
  }) as Promise<{ notification: StoredNotification }>;
}

export async function markAllNotificationsRead(): Promise<{ updated: number }> {
  return fetchJson("/api/v1/notifications/read-all", {
    method: "POST",
  }) as Promise<{ updated: number }>;
}

export async function clearServerNotifications(): Promise<{ deleted: number }> {
  return fetchJson("/api/v1/notifications", {
    method: "DELETE",
  }) as Promise<{ deleted: number }>;
}

export async function discoverAdapters(): Promise<{ adapters: AdapterDiscovery[] }> {
  return fetchJson("/api/v1/adapters/discovery") as Promise<{ adapters: AdapterDiscovery[] }>;
}

export async function getAdapterOrder(): Promise<{ order: RuntimeAdapterId[] }> {
  return fetchJson("/api/v1/adapters/order") as Promise<{ order: RuntimeAdapterId[] }>;
}

export async function putAdapterOrder(order: RuntimeAdapterId[]): Promise<{ order: RuntimeAdapterId[] }> {
  return fetchJson("/api/v1/adapters/order", {
    method: "PUT",
    body: JSON.stringify({ order })
  }) as Promise<{ order: RuntimeAdapterId[] }>;
}

export async function checkAdapterUpdates(refresh = false): Promise<{ updates: AdapterUpdateStatus[]; canUpdate: boolean; canInstall: boolean }> {
  return fetchJson(`/api/v1/adapters/updates${refresh ? "?refresh=true" : ""}`) as Promise<{ updates: AdapterUpdateStatus[]; canUpdate: boolean; canInstall: boolean }>;
}

export async function listAdapterOperations(): Promise<{ operations: AdapterOperation[] }> {
  return fetchJson("/api/v1/adapters/operations") as Promise<{ operations: AdapterOperation[] }>;
}

export async function getAdapterOperation(id: string): Promise<{ operation: AdapterOperation }> {
  return fetchJson(`/api/v1/adapters/operations/${id}`) as Promise<{ operation: AdapterOperation }>;
}

export async function updateAdapter(id: RuntimeAdapterId): Promise<AdapterOperation> {
  const { operation } = await fetchJson<{ operation: AdapterOperation }>(`/api/v1/adapters/${id}/update`, { method: "POST" });
  return operation;
}

export async function installAdapter(id: RuntimeAdapterId): Promise<AdapterOperation> {
  const { operation } = await fetchJson<{ operation: AdapterOperation }>(`/api/v1/adapters/${id}/install`, { method: "POST" });
  return operation;
}

export async function createGateASession(cwd: string): Promise<GateASession> {
  const { session } = await fetchJson<{ session: GateASession }>("/api/v1/gate-a/sessions", {
    method: "POST",
    body: JSON.stringify({ cwd }),
  });
  return session;
}

// Projects
export function isAdapterLaunchable(adapter: Pick<AdapterDiscovery, "available" | "launchEnabled">): boolean {
  return adapter.available && adapter.launchEnabled;
}

export function chooseDefaultRuntimeAdapter(
  adapters: readonly AdapterDiscovery[],
  preferred?: RuntimeAdapterId | string | null
): RuntimeAdapterId | undefined {
  const preferredAdapter = adapters.find((adapter) => adapter.id === preferred);
  if (preferredAdapter && isAdapterLaunchable(preferredAdapter)) {
    return preferredAdapter.id;
  }
  return adapters.find(isAdapterLaunchable)?.id;
}

function projectManagerPath(projectId: string, suffix: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/project-manager${suffix}`;
}

function projectWorkspacePath(projectId: string, suffix: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/workspace${suffix}`;
}

export async function listProjects(): Promise<{ projects: Project[] }> {
  return fetchJson("/api/v1/projects") as Promise<{ projects: Project[] }>;
}

export interface ProjectGitSummary {
  isGitRepo: boolean;
  branch: string | null;
  changedCount: number;
}

export async function getProjectGitSummaries(): Promise<{ summaries: Record<string, ProjectGitSummary> }> {
  return fetchJson("/api/v1/projects/git-summaries") as Promise<{
    summaries: Record<string, ProjectGitSummary>;
  }>;
}

export async function createProject(data: {
  name: string;
  path: string;
  description?: string;
  templateId?: string;
  initGit?: boolean;
}): Promise<{ project: Project; gitInitialized?: boolean; gitInitError?: string }> {
  return fetchJson("/api/v1/projects", {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ project: Project; gitInitialized?: boolean; gitInitError?: string }>;
}

export async function getProject(id: string): Promise<{ project: Project }> {
  return fetchJson(`/api/v1/projects/${id}`) as Promise<{ project: Project }>;
}

export async function updateProjectMetadata(
  projectId: string,
  input: {
    name?: string;
    description?: string | null;
    templateId?: string | null;
  }
): Promise<{ project: Project }> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  }) as Promise<{ project: Project }>;
}

/**
 * 更新项目与模板的跟踪关系:传 `null` 解除跟踪;传模板 ID 切换/绑定;缺省(undefined)保持不变。
 */
export async function updateProjectTemplate(
  projectId: string,
  templateId: string | null | undefined
): Promise<{ project: Project }> {
  const body = templateId === undefined ? {} : { templateId };
  return fetchJson(`/api/v1/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  }) as Promise<{ project: Project }>;
}

/** 识别 Gateway 的"项目未跟踪任何模板"(404 + TEMPLATE_NOT_TRACKED)错误。 */
export function isTemplateNotTrackedError(error: unknown): boolean {
  return (
    error instanceof GatewayApiError &&
    error.status === 404 &&
    error.details?.code === "TEMPLATE_NOT_TRACKED"
  );
}


/**
 * 从项目已有 AI CLI 配置(根指令文件 + 适配器配置目录)提取为新模板,
 * 可选同时绑定到该项目。返回模板本体与被提取/跳过的文件清单。
 */
export interface ExtractProjectTemplateInput {
  name: string;
  description?: string;
  adapter?: string;
  bind?: boolean;
}

export interface ExtractedTemplateFile {
  filePath: string;
  sizeBytes: number;
}

export interface SkippedTemplateFile {
  path: string;
  reason: string;
}

export interface ExtractProjectTemplateResult {
  template: Template;
  extracted: ExtractedTemplateFile[];
  skipped: SkippedTemplateFile[];
}

export async function extractProjectTemplate(
  projectId: string,
  data: ExtractProjectTemplateInput
): Promise<ExtractProjectTemplateResult> {
  return fetchJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/templates`,
    {
      method: "POST",
      body: JSON.stringify(data),
    }
  ) as Promise<ExtractProjectTemplateResult>;
}

function aiConfigQuery(aiTool?: string): string {
  return aiTool ? `?aiTool=${encodeURIComponent(aiTool)}` : "";
}

export async function getProjectAiConfig(
  id: string,
  aiTool?: RuntimeAdapterId
): Promise<AiConfigSnapshot> {
  return fetchJson(
    `/api/v1/projects/${encodeURIComponent(id)}/ai-config${aiConfigQuery(aiTool)}`
  ) as Promise<AiConfigSnapshot>;
}

export async function getGlobalAiConfig(
  id: string,
  aiTool?: RuntimeAdapterId
): Promise<AiConfigSnapshot> {
  return fetchJson(
    `/api/v1/projects/${encodeURIComponent(id)}/ai-config/global${aiConfigQuery(aiTool)}`
  ) as Promise<AiConfigSnapshot>;
}

// CLI global config (per-CLI config files such as ~/.kimi-code/config.toml)
export interface CliConfigFileEntry {
  relativePath: string;
  fileType: string;
  exists: boolean;
  sizeBytes: number;
  content?: string;
}

export interface CliProviderEntry {
  id: string;
  name: string;
  protocol: string;
  baseUrl: string;
  hasApiKey: boolean;
  envKey?: string;
  isActive: boolean;
}

export interface CliModelEntry {
  alias: string;
  provider: string;
  modelId: string;
}

export interface CliConfigSnapshot {
  adapter: RuntimeAdapterId;
  configRoot: string;
  configFile: string;
  files: CliConfigFileEntry[];
  providers: CliProviderEntry[];
  models: CliModelEntry[];
  defaultModel: string;
}

function cliConfigPath(adapter: string, suffix = ""): string {
  return `/api/v1/cli-config/${encodeURIComponent(adapter)}${suffix}`;
}

export async function getCliConfig(adapter: RuntimeAdapterId): Promise<CliConfigSnapshot> {
  const { snapshot } = await fetchJson<{ snapshot: CliConfigSnapshot }>(cliConfigPath(adapter));
  return snapshot;
}

export async function getCliConfigFile(
  adapter: RuntimeAdapterId,
  path: string
): Promise<CliConfigFileEntry> {
  const searchParams = new URLSearchParams({ path });
  const { file } = await fetchJson<{ file: CliConfigFileEntry }>(
    `${cliConfigPath(adapter, "/file")}?${searchParams.toString()}`
  );
  return file;
}

export async function writeCliConfigFile(
  adapter: RuntimeAdapterId,
  path: string,
  content: string
): Promise<CliConfigSnapshot> {
  const { snapshot } = await fetchJson<{ snapshot: CliConfigSnapshot }>(cliConfigPath(adapter, "/file"), {
    method: "PUT",
    body: JSON.stringify({ path, content }),
  });
  return snapshot;
}

export async function deleteCliProvider(
  adapter: RuntimeAdapterId,
  providerId: string
): Promise<CliConfigSnapshot> {
  const { snapshot } = await fetchJson<{ snapshot: CliConfigSnapshot }>(
    cliConfigPath(adapter, `/providers/${encodeURIComponent(providerId)}`),
    { method: "DELETE" }
  );
  return snapshot;
}

export async function setCliDefaultModel(
  adapter: RuntimeAdapterId,
  model: string,
  providerId?: string
): Promise<CliConfigSnapshot> {
  const { snapshot } = await fetchJson<{ snapshot: CliConfigSnapshot }>(
    cliConfigPath(adapter, "/default-model"),
    { method: "PUT", body: JSON.stringify(providerId ? { model, providerId } : { model }) }
  );
  return snapshot;
}


export interface CliConfigFieldSpec {
  key: string;
  path: string;
  label: string;
  type: "string" | "enum" | "secret" | "number" | "boolean";
  values?: string[];
  description?: string;
}

export interface CliConfigFieldsResult {
  fields: CliConfigFieldSpec[];
}

export async function getCliConfigFields(
  adapter: RuntimeAdapterId
): Promise<CliConfigFieldsResult> {
  return fetchJson(cliConfigPath(adapter, "/fields")) as Promise<CliConfigFieldsResult>;
}

export async function getCliConfigFieldValues(
  adapter: RuntimeAdapterId
): Promise<{ values: Record<string, unknown> }> {
  return fetchJson(cliConfigPath(adapter, "/field-values")) as Promise<{ values: Record<string, unknown> }>;
}

export async function updateCliConfigFields(
  adapter: RuntimeAdapterId,
  updates: Record<string, unknown>
): Promise<CliConfigSnapshot> {
  const { snapshot } = await fetchJson<{ snapshot: CliConfigSnapshot }>(cliConfigPath(adapter, "/fields"), {
    method: "PATCH",
    body: JSON.stringify({ updates }),
  });
  return snapshot;
}

// ---- CLI config apply (provider application to CLI global config) ----

export type ClaudeModelSlot = "opus" | "sonnet" | "haiku" | "fable" | "subagent";
export type CodexReasoningEffort = "minimal" | "low" | "medium" | "high";
export type KimiPermissionMode = "manual" | "yolo" | "auto";

export interface CliConfigApplyInput {
  providerProfileId: string;
  modelProfileId?: string;
  credentialId?: string;
  /** Claude only: per-role model mapping; values are model profile ids. */
  modelMapping?: Partial<Record<ClaudeModelSlot, string>>;
  /** Codex only: model_reasoning_effort. */
  reasoningEffort?: CodexReasoningEffort;
  /** Claude only: apply through the Gateway route (OpenAI-protocol providers). */
  routeThroughGateway?: boolean;
  /** Kimi only: default_permission_mode for new sessions. */
  permissionMode?: KimiPermissionMode;
}

export interface CliConfigApplyFilePreview {
  targetPath: string;
  fileType: string;
  operation: "create" | "update" | "none" | string;
  /** Observed content with credential values masked; null when the file does not exist. */
  current: string | null;
  /** Proposed content with credential values masked. */
  proposed: string;
  changedFields?: string[];
}

export interface CliConfigApplyPreview {
  adapter: string;
  providerProfileId?: string;
  modelProfileId?: string;
  credentialId?: string;
  files: CliConfigApplyFilePreview[];
  warnings?: string[];
}

export interface CliConfigApplyResult {
  adapter?: string;
  backupId: string;
  changed: boolean;
  files?: Array<{ targetPath: string; operation: string }>;
}

export interface CliConfigRollbackResult {
  adapter?: string;
  backupId?: string;
  restoredFiles?: string[];
}

export async function previewCliConfigApply(
  adapter: RuntimeAdapterId,
  input: CliConfigApplyInput
): Promise<CliConfigApplyPreview> {
  const { preview } = await fetchJson<{ preview: CliConfigApplyPreview }>(cliConfigPath(adapter, "/apply-provider/preview"), {
    method: "POST",
    body: JSON.stringify(input),
  });
  return preview;
}

export async function applyCliConfigToAdapter(
  adapter: RuntimeAdapterId,
  input: CliConfigApplyInput
): Promise<CliConfigApplyResult> {
  const { result } = await fetchJson<{ result: CliConfigApplyResult }>(cliConfigPath(adapter, "/apply-provider"), {
    method: "POST",
    body: JSON.stringify(input),
  });
  return result;
}

export async function rollbackCliConfigApply(
  adapter: RuntimeAdapterId,
  backupId?: string
): Promise<CliConfigRollbackResult> {
  const { result } = await fetchJson<{ result: CliConfigRollbackResult }>(cliConfigPath(adapter, "/rollback"), {
    method: "POST",
    body: JSON.stringify(backupId ? { backupId } : {}),
  });
  return result;
}

// ---- Claude Code protocol routing (Gateway local-proxy switch) ----

export interface ClaudeRouteAssignment {
  providerProfileId: string;
  providerName: string;
  credentialId: string;
  updatedAt: number;
}

/** One entry of the ordered Claude-route failover list (position 1 = primary). */
export interface ClaudeRouteAssignmentEntry {
  position: number;
  providerProfileId: string;
  providerName: string | null;
  providerStatus: string | null;
  credentialId: string;
  modelIds: string[];
  updatedAt: number;
}

export interface ClaudeRouteState {
  enabled: boolean;
  hasToken: boolean;
  /** Loopback URL Claude Code is pointed at when a provider is applied through the route. */
  gatewayUrl: string;
  /** Ordered failover candidates (position 1 = primary). */
  assignments: ClaudeRouteAssignmentEntry[];
  assignment: ClaudeRouteAssignment | null;
}

export async function getClaudeRoute(): Promise<ClaudeRouteState> {
  const { routing } = await fetchJson<{ routing: ClaudeRouteState }>("/api/v1/cli-config/routing/claude");
  return routing;
}

export async function setClaudeRoute(enabled: boolean): Promise<ClaudeRouteState> {
  const { routing } = await fetchJson<{ routing: ClaudeRouteState }>("/api/v1/cli-config/routing/claude", {
    method: "PUT",
    body: JSON.stringify({ enabled }),
  });
  return routing;
}

export async function setClaudeRouteAssignments(
  assignments: Array<{ providerProfileId: string; credentialId?: string }>,
): Promise<ClaudeRouteState> {
  const { routing } = await fetchJson<{ routing: ClaudeRouteState }>("/api/v1/cli-config/routing/claude/assignments", {
    method: "PUT",
    body: JSON.stringify({ assignments }),
  });
  return routing;
}

// --- MCP integration (external agents connecting to this Gateway) ---

export interface McpStatus {
  enabled: boolean;
  endpoint: string;
}

export type McpTokenScope = "read" | "operate" | "cli_dispatch" | "lifecycle";

export interface McpToken {
  id: string;
  name: string;
  scopes: McpTokenScope[];
  allowedRoot: string | null;
  projectIds: string[] | null;
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revoked: boolean;
}

export const mcpStatusKey = ["mcp-status"] as const;
export const mcpTokensKey = ["mcp-tokens"] as const;

export async function getMcpStatus(): Promise<McpStatus> {
  return fetchJson<McpStatus>("/api/v1/mcp");
}

export async function listMcpTokens(): Promise<{ tokens: McpToken[] }> {
  return fetchJson<{ tokens: McpToken[] }>("/api/v1/mcp/tokens");
}

export async function createMcpToken(input: {
  name: string;
  scopes: McpTokenScope[];
  allowedRoot?: string;
  projectIds?: string[];
  expiresInHours?: number | null;
}): Promise<{ token: McpToken; plaintext: string }> {
  return fetchJson<{ token: McpToken; plaintext: string }>("/api/v1/mcp/tokens", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function revokeMcpToken(id: string): Promise<{ revoked: boolean }> {
  return fetchJson<{ revoked: boolean }>(`/api/v1/mcp/tokens/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function updateMcpTokenProjects(input: {
  id: string; projectIds: string[]; expectedProjectIds: string[] | null;
}): Promise<{ token: McpToken }> {
  return fetchJson<{ token: McpToken }>(`/api/v1/mcp/tokens/${encodeURIComponent(input.id)}`, {
    method: 'PATCH', body: JSON.stringify({ projectIds: input.projectIds, expectedProjectIds: input.expectedProjectIds }),
  });
}

export async function getProjectWorkspaceTree(
  id: string,
  params: { path?: string; depth?: number; limit?: number } = {}
): Promise<WorkspaceTreeSnapshot> {
  const searchParams = new URLSearchParams();
  if (params.path) searchParams.set("path", params.path);
  if (params.depth !== undefined) searchParams.set("depth", String(params.depth));
  if (params.limit !== undefined) searchParams.set("limit", String(params.limit));
  const query = searchParams.toString();
  return fetchJson(projectWorkspacePath(id, `/tree${query ? `?${query}` : ""}`)) as Promise<WorkspaceTreeSnapshot>;
}

export async function getProjectWorkspaceFile(
  id: string,
  filePath: string
): Promise<WorkspaceFileSnapshot> {
  const searchParams = new URLSearchParams({ path: filePath });
  return fetchJson(projectWorkspacePath(id, `/file?${searchParams.toString()}`)) as Promise<WorkspaceFileSnapshot>;
}

export async function putProjectWorkspaceFile(
  id: string,
  filePath: string,
  content: string
): Promise<WorkspaceFileSnapshot> {
  return fetchJson(projectWorkspacePath(id, "/file"), {
    method: "PUT",
    body: JSON.stringify({ path: filePath, content })
  }) as Promise<WorkspaceFileSnapshot>;
}

export async function createProjectWorkspaceFile(
  id: string,
  filePath: string,
  content = ""
): Promise<WorkspaceFileSnapshot> {
  return fetchJson(projectWorkspacePath(id, "/file"), {
    method: "POST",
    body: JSON.stringify({ path: filePath, content })
  }) as Promise<WorkspaceFileSnapshot>;
}

export async function renameProjectWorkspaceEntry(
  id: string,
  fromPath: string,
  toPath: string
): Promise<{ fromPath: string; toPath: string }> {
  return fetchJson(projectWorkspacePath(id, "/rename"), {
    method: "POST",
    body: JSON.stringify({ fromPath, toPath })
  }) as Promise<{ fromPath: string; toPath: string }>;
}

// ---- Project graph (read-only CodeGraph index) ----

export interface GraphDistributionEntry {
  key: string;
  count: number;
}

export interface GraphSymbolRef {
  id: string;
  name: string;
  qualifiedName: string;
  kind: string;
  filePath: string;
  startLine: number;
  signature?: string | null;
}

export type GraphUnavailableReason =
  | "not_initialized"
  | "schema_unsupported"
  | "not_found"
  | "error";

export interface ProjectGraphOverview {
  available: true;
  indexState: string | null;
  indexedAt: number | null;
  files: { total: number; byLanguage: GraphDistributionEntry[] };
  nodes: { total: number; byKind: GraphDistributionEntry[] };
  edges: { total: number; byKind: GraphDistributionEntry[] };
}

export interface ProjectGraphSearchResult {
  available: true;
  symbols: GraphSymbolRef[];
}

export interface GraphNeighborRef extends GraphSymbolRef {
  edgeKind: string;
}

export interface ProjectGraphSymbolDetail {
  available: true;
  symbol: GraphSymbolRef;
  callers: GraphNeighborRef[];
  callees: GraphNeighborRef[];
}

export interface ProjectGraphImpact {
  available: true;
  rootId: string;
  depth: number;
  nodes: Array<GraphSymbolRef & { depth: number }>;
  edges: Array<{ source: string; target: string; kind: string }>;
  truncated: boolean;
}

export interface ProjectGraphFileGraph {
  available: true;
  nodes: Array<{ path: string; language?: string | null }>;
  edges: Array<{
    source: string;
    target: string;
    weight: number;
    kinds: Record<string, number>;
  }>;
  truncated: boolean;
}

export interface ProjectGraphAffected {
  available: true;
  seededFiles: number;
  seededSymbols: number;
  depth: number;
  nodes: Array<GraphSymbolRef & { depth: number }>;
  edges: Array<{ source: string; target: string; kind: string }>;
  truncated: boolean;
}

export type GraphUnavailable = {
  available: false;
  reason: GraphUnavailableReason;
};

function projectGraphPath(id: string, suffix: string): string {
  return `/api/v1/projects/${encodeURIComponent(id)}/graph${suffix}`;
}

export async function getProjectGraphOverview(
  id: string
): Promise<ProjectGraphOverview | GraphUnavailable> {
  return fetchJson(projectGraphPath(id, "/overview")) as Promise<
    ProjectGraphOverview | GraphUnavailable
  >;
}

export async function searchProjectGraphSymbols(
  id: string,
  params: { q: string; kind?: string; limit?: number }
): Promise<ProjectGraphSearchResult | GraphUnavailable> {
  const searchParams = new URLSearchParams({ q: params.q });
  if (params.kind) searchParams.set("kind", params.kind);
  if (params.limit !== undefined) searchParams.set("limit", String(params.limit));
  return fetchJson(projectGraphPath(id, `/search?${searchParams.toString()}`)) as Promise<
    ProjectGraphSearchResult | GraphUnavailable
  >;
}

export async function getProjectGraphSymbolDetail(
  id: string,
  symbolId: string
): Promise<ProjectGraphSymbolDetail | GraphUnavailable> {
  return fetchJson(
    projectGraphPath(id, `/symbols/${encodeURIComponent(symbolId)}`)
  ) as Promise<ProjectGraphSymbolDetail | GraphUnavailable>;
}

export async function getProjectGraphImpact(
  id: string,
  symbolId: string,
  depth?: number
): Promise<ProjectGraphImpact | GraphUnavailable> {
  const query = depth !== undefined ? `?depth=${depth}` : "";
  return fetchJson(
    projectGraphPath(id, `/symbols/${encodeURIComponent(symbolId)}/impact${query}`)
  ) as Promise<ProjectGraphImpact | GraphUnavailable>;
}

export async function getProjectGraphFileGraph(
  id: string,
  limit?: number
): Promise<ProjectGraphFileGraph | GraphUnavailable> {
  const query = limit !== undefined ? `?limit=${limit}` : "";
  return fetchJson(projectGraphPath(id, `/file-graph${query}`)) as Promise<
    ProjectGraphFileGraph | GraphUnavailable
  >;
}

export async function getProjectGraphAffected(
  id: string,
  paths: string[],
  depth?: number
): Promise<ProjectGraphAffected | GraphUnavailable> {
  return fetchJson(projectGraphPath(id, "/affected"), {
    method: "POST",
    body: JSON.stringify({
      paths,
      ...(depth !== undefined ? { depth } : {})
    })
  }) as Promise<ProjectGraphAffected | GraphUnavailable>;
}

export interface GitWorkingTreeEntry {
  path: string;
  status: string;
  staged: boolean;
}

export interface GitCommitEntry {
  hash: string;
  subject: string;
  author: string;
  relativeDate: string;
}

export interface ProjectGitChanges {
  isGitRepo: boolean;
  branch?: string;
  changed: GitWorkingTreeEntry[];
  commits: GitCommitEntry[];
}

export async function getProjectGitChanges(id: string): Promise<ProjectGitChanges> {
  const { git } = await fetchJson<{ git: ProjectGitChanges }>(
    `/api/v1/projects/${encodeURIComponent(id)}/git-changes`
  );
  return git;
}

export interface ProjectGitFileDiff {
  path: string;
  kind: "diff" | "untracked";
  diff?: string;
  content?: string;
  truncated: boolean;
}

export async function getProjectGitFileDiff(
  id: string,
  path: string,
  options: { untracked?: boolean } = {}
): Promise<ProjectGitFileDiff> {
  const searchParams = new URLSearchParams({ path });
  if (options.untracked) searchParams.set("untracked", "1");
  const { file } = await fetchJson<{ file: ProjectGitFileDiff }>(
    `/api/v1/projects/${encodeURIComponent(id)}/git-diff?${searchParams.toString()}`
  );
  return file;
}

export interface GitBranchEntry {
  name: string;
  isCurrent: boolean;
}

export interface ProjectGitWorkingTree {
  clean: boolean;
  changedCount: number;
  sample: string[];
}

export interface ProjectGitBranches {
  isGitRepo: boolean;
  current: string | null;
  branches: GitBranchEntry[];
  workingTree: ProjectGitWorkingTree;
}

export async function getProjectGitBranches(id: string): Promise<ProjectGitBranches> {
  const { git } = await fetchJson<{ git: ProjectGitBranches }>(
    `/api/v1/projects/${encodeURIComponent(id)}/git-branches`
  );
  return git;
}

export interface ProjectGitCheckoutResult {
  current: string;
  created: boolean;
}

export async function checkoutProjectGitBranch(
  id: string,
  input: { branch: string; create?: boolean }
): Promise<ProjectGitCheckoutResult> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(id)}/git-checkout`, {
    method: "POST",
    body: JSON.stringify({ branch: input.branch, ...(input.create ? { create: true } : {}) }),
  }) as Promise<ProjectGitCheckoutResult>;
}

export async function stageProjectGitFiles(
  id: string,
  input: { paths?: string[]; all?: boolean }
): Promise<{ git: ProjectGitChanges }> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(id)}/git-stage`, {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ git: ProjectGitChanges }>;
}

export async function unstageProjectGitFiles(
  id: string,
  input: { paths?: string[]; all?: boolean }
): Promise<{ git: ProjectGitChanges }> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(id)}/git-unstage`, {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ git: ProjectGitChanges }>;
}

export async function commitProjectGitChanges(
  id: string,
  message: string
): Promise<{ hash: string | null; branch: string | null; git: ProjectGitChanges }> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(id)}/git-commit`, {
    method: "POST",
    body: JSON.stringify({ message }),
  }) as Promise<{ hash: string | null; branch: string | null; git: ProjectGitChanges }>;
}

export async function discardProjectGitFile(
  id: string,
  filePath: string,
  options: { untracked?: boolean } = {}
): Promise<{ git: ProjectGitChanges }> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(id)}/git-discard`, {
    method: "POST",
    body: JSON.stringify({ path: filePath, untracked: Boolean(options.untracked) }),
  }) as Promise<{ git: ProjectGitChanges }>;
}

export interface ProjectWorkspaceConfig {
  version?: 1;
  sharedPaths?: string[];
  copyPaths?: string[];
  setupCommand?: string;
  settleCommand?: string;
  previewUrl?: string;
}

export interface ProjectWorkspaceInspection {
  isGitRepo: boolean;
  isSharedProject: boolean;
  worktreeSupported: boolean;
  unsupportedReason?: string;
  configPresent: boolean;
  config: ProjectWorkspaceConfig | null;
  configError?: string;
}

export async function getProjectWorkspaceConfig(id: string): Promise<ProjectWorkspaceInspection> {
  const { workspace } = await fetchJson<{ workspace: ProjectWorkspaceInspection }>(
    `/api/v1/projects/${encodeURIComponent(id)}/workspace-config`
  );
  return workspace;
}

export async function getSessionGitChanges(sessionId: string): Promise<ProjectGitChanges> {
  const { git } = await fetchJson<{ git: ProjectGitChanges }>(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/git/changes`
  );
  return git;
}

export async function getSessionGitFileDiff(
  sessionId: string,
  path: string,
  options: { untracked?: boolean } = {}
): Promise<ProjectGitFileDiff> {
  const searchParams = new URLSearchParams({ path });
  if (options.untracked) searchParams.set("untracked", "1");
  const { file } = await fetchJson<{ file: ProjectGitFileDiff }>(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/git/diff?${searchParams.toString()}`
  );
  return file;
}

export async function stageSessionGitFiles(
  sessionId: string,
  input: { paths?: string[]; all?: boolean }
): Promise<{ git: ProjectGitChanges }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/git/stage`, {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ git: ProjectGitChanges }>;
}

export async function unstageSessionGitFiles(
  sessionId: string,
  input: { paths?: string[]; all?: boolean }
): Promise<{ git: ProjectGitChanges }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/git/unstage`, {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ git: ProjectGitChanges }>;
}

export async function commitSessionGitChanges(
  sessionId: string,
  message: string
): Promise<{ hash: string | null; branch: string | null; git: ProjectGitChanges }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/git/commit`, {
    method: "POST",
    body: JSON.stringify({ message }),
  }) as Promise<{ hash: string | null; branch: string | null; git: ProjectGitChanges }>;
}

export async function discardSessionGitFile(
  sessionId: string,
  filePath: string,
  options: { untracked?: boolean } = {}
): Promise<{ git: ProjectGitChanges }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/git/discard`, {
    method: "POST",
    body: JSON.stringify({ path: filePath, untracked: Boolean(options.untracked) }),
  }) as Promise<{ git: ProjectGitChanges }>;
}

export interface SessionWorktreeMergeResult {
  commit: string;
  previous: string;
  changes: Array<{ status: "added" | "modified" | "deleted"; path: string }>;
  branch: string;
  targetBranch: string;
  committedPending: boolean;
}

export async function mergeSessionWorktree(
  sessionId: string,
  options?: { commitMessage?: string }
): Promise<{ sessionId: string; merge: SessionWorktreeMergeResult }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/worktree/merge`, {
    method: "POST",
    body: JSON.stringify(options?.commitMessage ? { commitMessage: options.commitMessage } : {}),
  }) as Promise<{ sessionId: string; merge: SessionWorktreeMergeResult }>;
}

export async function cleanupSessionWorktree(
  sessionId: string,
  options?: { force?: boolean }
): Promise<{ sessionId: string; removed: true; branch: string }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/worktree/cleanup`, {
    method: "POST",
    body: JSON.stringify(options?.force ? { force: true } : {}),
  }) as Promise<{ sessionId: string; removed: true; branch: string }>;
}

export interface SessionWorktreePushResult {
  branch: string;
  remote: string;
  commit: string;
  compareUrl?: string;
  committedPending: boolean;
}

export async function pushSessionWorktree(
  sessionId: string,
  options?: { remote?: string; commitPending?: boolean; commitMessage?: string }
): Promise<{ sessionId: string; push: SessionWorktreePushResult }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/worktree/push`, {
    method: "POST",
    body: JSON.stringify(options ?? {}),
  }) as Promise<{ sessionId: string; push: SessionWorktreePushResult }>;
}

export interface SessionCheckpoint {
  seq: number;
  ref: string;
  commit: string;
  tree: string;
  label: string;
  createdAt: number;
}

export async function listSessionCheckpoints(sessionId: string): Promise<SessionCheckpoint[]> {
  const { checkpoints } = await fetchJson<{ checkpoints: SessionCheckpoint[] }>(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/checkpoints`
  );
  return checkpoints;
}

export async function createSessionCheckpoint(
  sessionId: string,
  options?: { label?: string }
): Promise<{ sessionId: string; checkpoint: SessionCheckpoint; created: boolean }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/checkpoints`, {
    method: "POST",
    body: JSON.stringify(options?.label ? { label: options.label } : {}),
  }) as Promise<{ sessionId: string; checkpoint: SessionCheckpoint; created: boolean }>;
}

export async function restoreSessionCheckpoint(
  sessionId: string,
  seq: number
): Promise<{ sessionId: string; restored: SessionCheckpoint; backupCheckpoint: SessionCheckpoint }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/checkpoints/${seq}/restore`, {
    method: "POST",
  }) as Promise<{ sessionId: string; restored: SessionCheckpoint; backupCheckpoint: SessionCheckpoint }>;
}

export interface DiffReviewComment {
  id: string;
  path: string;
  line: number;
  side: "new" | "old";
  snippet?: string;
  body: string;
}

export async function sendSessionReviewFeedback(
  sessionId: string,
  input: {
    comments: Array<Omit<DiffReviewComment, "id">>;
    summary?: string;
  }
): Promise<{ sessionId: string; delivered: true; commentCount: number; markdown: string }> {
  return fetchJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/review-feedback`, {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ sessionId: string; delivered: true; commentCount: number; markdown: string }>;
}

export type AttentionCategory =
  | "copilot_approval"
  | "fleet_approval"
  | "session_permission"
  | "session_error"
  | "session_completed"
  | "worktree_changes"
  | "fleet_paused";

export type AttentionUrgency = "urgent" | "high" | "normal";

export interface AttentionInboxItem {
  itemKey: string;
  category: AttentionCategory;
  urgency: AttentionUrgency;
  priorityScore: number;
  title: string;
  subtitle: string;
  href: string;
  projectId?: string;
  projectName?: string;
  sessionId?: string;
  fleetId?: string;
  branch?: string;
  updatedAt: number;
  snoozedUntil?: number;
}

export interface AttentionInboxData {
  items: AttentionInboxItem[];
  counts: {
    total: number;
    urgent: number;
    high: number;
    normal: number;
    snoozed: number;
  };
  snapshotAt: number;
}

export async function getAttentionInbox(
  options: { includeSnoozed?: boolean } = {}
): Promise<AttentionInboxData> {
  const params = new URLSearchParams();
  if (options.includeSnoozed) params.set("includeSnoozed", "true");
  const suffix = params.size ? `?${params}` : "";
  return fetchJson(`/api/v1/attention/inbox${suffix}`) as Promise<AttentionInboxData>;
}

export async function snoozeAttentionItem(
  itemKey: string,
  durationMinutes = 30
): Promise<{ itemKey: string; state: "snoozed"; snoozeUntil: number }> {
  return fetchJson("/api/v1/attention/snooze", {
    method: "POST",
    body: JSON.stringify({ itemKey, durationMinutes }),
  }) as Promise<{ itemKey: string; state: "snoozed"; snoozeUntil: number }>;
}

export async function dismissAttentionItem(
  itemKey: string
): Promise<{ itemKey: string; state: "dismissed" }> {
  return fetchJson("/api/v1/attention/dismiss", {
    method: "POST",
    body: JSON.stringify({ itemKey }),
  }) as Promise<{ itemKey: string; state: "dismissed" }>;
}

export async function restoreAttentionItem(
  itemKey: string
): Promise<{ itemKey: string; restored: boolean }> {
  return fetchJson("/api/v1/attention/restore", {
    method: "POST",
    body: JSON.stringify({ itemKey }),
  }) as Promise<{ itemKey: string; restored: boolean }>;
}

export async function updateProjectAiConfigFile(
  id: string,
  relativePath: string,
  content: string,
  aiTool?: RuntimeAdapterId
): Promise<AiConfigSnapshot> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(id)}/ai-config/files`, {
    method: "PUT",
    body: JSON.stringify({ relativePath, content, ...(aiTool ? { aiTool } : {}) }),
  }) as Promise<AiConfigSnapshot>;
}


export async function getProjectManagerGoal(
  projectId: string
): Promise<{ goal: ProjectManagerGoal | null }> {
  return fetchJson(projectManagerPath(projectId, "/goal")) as Promise<{ goal: ProjectManagerGoal | null }>;
}

export async function updateProjectManagerGoal(
  projectId: string,
  input: ProjectManagerGoalInput
): Promise<{ goal: ProjectManagerGoal }> {
  return fetchJson(projectManagerPath(projectId, "/goal"), {
    method: "PUT",
    body: JSON.stringify(input),
  }) as Promise<{ goal: ProjectManagerGoal }>;
}

export function deleteProjectManagerGoal(projectId: string): Promise<{ deleted: boolean }> {
  return fetchJson(projectManagerPath(projectId, "/goal"), { method: "DELETE" }) as Promise<{ deleted: boolean }>;
}

export async function listProjectManagerWorkItems(
  projectId: string,
  params: { status?: ProjectManagerWorkItemStatus; limit?: number } = {}
): Promise<{ workItems: ProjectManagerWorkItem[] }> {
  const searchParams = new URLSearchParams();
  if (params.status) searchParams.set("status", params.status);
  if (params.limit !== undefined) searchParams.set("limit", String(params.limit));
  const query = searchParams.toString();
  return fetchJson(projectManagerPath(projectId, `/work-items${query ? `?${query}` : ""}`)) as Promise<{
    workItems: ProjectManagerWorkItem[];
  }>;
}

export async function createProjectManagerWorkItem(
  projectId: string,
  input: ProjectManagerWorkItemInput
): Promise<{ workItem: ProjectManagerWorkItem }> {
  return fetchJson(projectManagerPath(projectId, "/work-items"), {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ workItem: ProjectManagerWorkItem }>;
}

export async function getProjectManagerWorkItem(
  projectId: string,
  workItemId: string
): Promise<{ workItem: ProjectManagerWorkItem }> {
  return fetchJson(projectManagerPath(projectId, `/work-items/${encodeURIComponent(workItemId)}`)) as Promise<{
    workItem: ProjectManagerWorkItem;
  }>;
}

export async function updateProjectManagerWorkItem(
  projectId: string,
  workItemId: string,
  input: ProjectManagerWorkItemUpdateInput
): Promise<{ workItem: ProjectManagerWorkItem }> {
  return fetchJson(projectManagerPath(projectId, `/work-items/${encodeURIComponent(workItemId)}`), {
    method: "PATCH",
    body: JSON.stringify(input),
  }) as Promise<{ workItem: ProjectManagerWorkItem }>;
}

export async function updateProjectManagerWorkItemStatus(
  projectId: string,
  workItemId: string,
  input: ProjectManagerWorkItemStatusInput
): Promise<{ workItem: ProjectManagerWorkItem }> {
  return fetchJson(projectManagerPath(projectId, `/work-items/${encodeURIComponent(workItemId)}/status`), {
    method: "PATCH",
    body: JSON.stringify(input),
  }) as Promise<{ workItem: ProjectManagerWorkItem }>;
}

export async function batchUpdateProjectManagerWorkItemStatuses(
  projectId: string,
  input: ProjectManagerBatchStatusInput
): Promise<{ workItems: ProjectManagerWorkItem[] }> {
  return fetchJson(projectManagerPath(projectId, "/work-items/batch/status"), {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ workItems: ProjectManagerWorkItem[] }>;
}

export async function attachProjectManagerWorkItemEvidence(
  projectId: string,
  workItemId: string,
  input: ProjectManagerEvidenceInput
): Promise<{ workItem: ProjectManagerWorkItem }> {
  return fetchJson(projectManagerPath(projectId, `/work-items/${encodeURIComponent(workItemId)}/evidence`), {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ workItem: ProjectManagerWorkItem }>;
}

export async function deleteProjectManagerWorkItem(
  projectId: string,
  workItemId: string,
  input: ProjectManagerWorkItemDeleteInput
): Promise<{ workItem: ProjectManagerWorkItem }> {
  return fetchJson(projectManagerPath(projectId, `/work-items/${encodeURIComponent(workItemId)}`), {
    method: "DELETE",
    body: JSON.stringify(input),
  }) as Promise<{ workItem: ProjectManagerWorkItem }>;
}

export async function listProjectManagerTaskPackets(
  projectId: string,
  params: { limit?: number } = {}
): Promise<{ taskPackets: ProjectManagerTaskPacket[] }> {
  const searchParams = new URLSearchParams();
  if (params.limit !== undefined) searchParams.set("limit", String(params.limit));
  const query = searchParams.toString();
  return fetchJson(projectManagerPath(projectId, `/task-packets${query ? `?${query}` : ""}`)) as Promise<{
    taskPackets: ProjectManagerTaskPacket[];
  }>;
}

export async function getProjectManagerTaskPacket(
  projectId: string,
  workItemId: string
): Promise<{ taskPacket: ProjectManagerTaskPacket }> {
  return fetchJson(projectManagerPath(
    projectId,
    `/work-items/${encodeURIComponent(workItemId)}/task-packet`
  )) as Promise<{ taskPacket: ProjectManagerTaskPacket }>;
}

export async function listProjectManagerStarterPacks(
  projectId: string
): Promise<{ starterPacks: ProjectManagerStarterPack[] }> {
  return fetchJson(projectManagerPath(projectId, "/starter-packs")) as Promise<{
    starterPacks: ProjectManagerStarterPack[];
  }>;
}

export async function createProjectManagerStarterPackTaskPacket(
  projectId: string,
  packId: string
): Promise<{
  pack: ProjectManagerStarterPack;
  workItem: ProjectManagerWorkItem;
  taskPacket: ProjectManagerTaskPacket;
}> {
  return fetchJson(projectManagerPath(
    projectId,
    `/starter-packs/${encodeURIComponent(packId)}/task-packet`
  ), {
    method: "POST",
  }) as Promise<{
    pack: ProjectManagerStarterPack;
    workItem: ProjectManagerWorkItem;
    taskPacket: ProjectManagerTaskPacket;
  }>;
}

export async function linkProjectManagerTaskPacketSession(
  projectId: string,
  workItemId: string,
  input: { sessionId: string }
): Promise<{ taskPacket: ProjectManagerTaskPacket }> {
  return fetchJson(projectManagerPath(
    projectId,
    `/work-items/${encodeURIComponent(workItemId)}/task-packet/session-link`
  ), {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ taskPacket: ProjectManagerTaskPacket }>;
}

export async function startProjectManagerTaskPacket(
  projectId: string,
  workItemId: string,
  data: { aiTool?: RuntimeAdapterId } = {}
): Promise<{ taskPacket: ProjectManagerTaskPacket; session: Session }> {
  return fetchJson(projectManagerPath(
    projectId,
    `/work-items/${encodeURIComponent(workItemId)}/task-packet/start`
  ), {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ taskPacket: ProjectManagerTaskPacket; session: Session }>;
}

export async function executeProjectManagerTaskPacket(
  projectId: string,
  workItemId: string,
  data: { aiTool?: RuntimeAdapterId } = {}
): Promise<{
  receipt: {
    intentId: string;
    outcome: "confirmed" | "no_effect" | "unknown";
    result: {
      executionStatus?: string;
      taskPacket?: ProjectManagerTaskPacket;
      session?: Session;
      sessionId?: string;
      error?: string;
      nextAction?: string;
    } | null;
  };
}> {
  const { intent } = (await fetchJson("/api/v1/platform-actions/preview", {
    method: "POST",
    body: JSON.stringify({
      commandId: "pm.task.execute",
      input: {
        projectId,
        workItemId,
        ...(data.aiTool ? { aiTool: data.aiTool } : {}),
      },
      idempotencyKey: crypto.randomUUID(),
    }),
  })) as { intent: { id: string } };
  return fetchJson(`/api/v1/platform-actions/${encodeURIComponent(intent.id)}/execute`, {
    method: "POST",
    body: "{}",
  }) as Promise<{
    receipt: {
      intentId: string;
      outcome: "confirmed" | "no_effect" | "unknown";
      result: {
        executionStatus?: string;
        taskPacket?: ProjectManagerTaskPacket;
        session?: Session;
        sessionId?: string;
        error?: string;
        nextAction?: string;
      } | null;
    };
  }>;
}

export async function listProjectManagerLedger(
  projectId: string,
  params: { eventType?: ProjectManagerLedgerEventType; limit?: number } = {}
): Promise<{ events: ProjectManagerLedgerEvent[] }> {
  const searchParams = new URLSearchParams();
  if (params.eventType) searchParams.set("eventType", params.eventType);
  if (params.limit !== undefined) searchParams.set("limit", String(params.limit));
  const query = searchParams.toString();
  return fetchJson(projectManagerPath(projectId, `/ledger${query ? `?${query}` : ""}`)) as Promise<{
    events: ProjectManagerLedgerEvent[];
  }>;
}

export type ProjectManagerStageStatus = "active" | "completed" | "archived";

export interface ProjectManagerStage {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  position: number;
  status: ProjectManagerStageStatus;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectManagerStageInput {
  name: string;
  description?: string | null;
}

export interface ProjectManagerStageUpdateInput {
  name?: string;
  description?: string | null;
  status?: ProjectManagerStageStatus;
}

export interface ProjectManagerWorkItemLink {
  id: string;
  projectId: string;
  blockerWorkItemId: string;
  blockedWorkItemId: string;
  createdAt: number;
}

export async function listProjectManagerStages(
  projectId: string
): Promise<{ stages: ProjectManagerStage[] }> {
  return fetchJson(projectManagerPath(projectId, "/stages")) as Promise<{ stages: ProjectManagerStage[] }>;
}

export async function createProjectManagerStage(
  projectId: string,
  input: ProjectManagerStageInput
): Promise<{ stage: ProjectManagerStage }> {
  return fetchJson(projectManagerPath(projectId, "/stages"), {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<{ stage: ProjectManagerStage }>;
}

export async function seedProjectManagerStageTemplate(
  projectId: string
): Promise<{ stages: ProjectManagerStage[] }> {
  return fetchJson(projectManagerPath(projectId, "/stages/seed-template"), {
    method: "POST",
  }) as Promise<{ stages: ProjectManagerStage[] }>;
}

export async function reorderProjectManagerStages(
  projectId: string,
  stageIds: string[]
): Promise<{ stages: ProjectManagerStage[] }> {
  return fetchJson(projectManagerPath(projectId, "/stages/reorder"), {
    method: "POST",
    body: JSON.stringify({ stageIds }),
  }) as Promise<{ stages: ProjectManagerStage[] }>;
}

export async function updateProjectManagerStage(
  projectId: string,
  stageId: string,
  input: ProjectManagerStageUpdateInput
): Promise<{ stage: ProjectManagerStage }> {
  return fetchJson(projectManagerPath(projectId, `/stages/${encodeURIComponent(stageId)}`), {
    method: "PATCH",
    body: JSON.stringify(input),
  }) as Promise<{ stage: ProjectManagerStage }>;
}

export async function deleteProjectManagerStage(
  projectId: string,
  stageId: string
): Promise<{ stage: ProjectManagerStage }> {
  return fetchJson(projectManagerPath(projectId, `/stages/${encodeURIComponent(stageId)}`), {
    method: "DELETE",
  }) as Promise<{ stage: ProjectManagerStage }>;
}

export async function listProjectManagerWorkItemLinks(
  projectId: string
): Promise<{ links: ProjectManagerWorkItemLink[] }> {
  return fetchJson(projectManagerPath(projectId, "/work-item-links")) as Promise<{
    links: ProjectManagerWorkItemLink[];
  }>;
}

export async function addProjectManagerWorkItemDependency(
  projectId: string,
  workItemId: string,
  blockerWorkItemId: string,
  expectedRevision?: number
): Promise<{ link: ProjectManagerWorkItemLink }> {
  return fetchJson(projectManagerPath(
    projectId,
    `/work-items/${encodeURIComponent(workItemId)}/dependencies`
  ), {
    method: "POST",
    body: JSON.stringify({ blockerWorkItemId, expectedRevision }),
  }) as Promise<{ link: ProjectManagerWorkItemLink }>;
}

export async function removeProjectManagerWorkItemDependency(
  projectId: string,
  workItemId: string,
  blockerWorkItemId: string,
  expectedRevision?: number
): Promise<Record<string, never>> {
  return fetchJson(projectManagerPath(
    projectId,
    `/work-items/${encodeURIComponent(workItemId)}/dependencies/${encodeURIComponent(blockerWorkItemId)}`
  ), {
    method: "DELETE",
    body: JSON.stringify({expectedRevision}),
  }) as Promise<Record<string, never>>;
}

export async function deleteProject(id: string): Promise<unknown> {
  return fetchJson(`/api/v1/projects/${id}`, { method: "DELETE" });
}

export async function generateConfig(
  id: string,
  templateId = "builtin-claude-code",
  decisions?: Record<string, "skip" | "overwrite">
): Promise<unknown> {
  return fetchJson(`/api/v1/projects/${id}/generate-config`, {
    method: "POST",
    body: JSON.stringify({
      templateId,
      credentialMode: "host_environment",
      ...(decisions ? { decisions } : {})
    })
  });
}

// Sessions
export interface SessionWorkState {
  sessionId: string;
  state: "working" | "idle" | "unknown";
  updatedAt: number;
}

export function getSessionWorkStates(): Promise<{ states: SessionWorkState[]; snapshotAt: number }> {
  return fetchJson("/api/v1/sessions/work-state") as Promise<{ states: SessionWorkState[]; snapshotAt: number }>;
}

export function listSessions(): Promise<{ sessions: Session[] }>;
export function listSessions(params: { projectId?: string }): Promise<{ sessions: Session[] }>;
export async function listSessions(params: { projectId?: string } = {}): Promise<{ sessions: Session[] }> {
  const searchParams = new URLSearchParams();
  if (params.projectId) searchParams.set("projectId", params.projectId);
  const query = searchParams.toString();
  return fetchJson(`/api/v1/sessions${query ? `?${query}` : ""}`) as Promise<{ sessions: Session[] }>;
}

export async function getSessionBoard(): Promise<{ board: SessionBoard }> {
  return fetchJson("/api/v1/sessions/board") as Promise<{ board: SessionBoard }>;
}

export async function updateSessionLastPrompt(
  sessionId: string,
  prompt: string
): Promise<{ session: Session }> {
  return fetchJson(`/api/v1/sessions/${sessionId}/last-prompt`, {
    method: "PUT",
    body: JSON.stringify({ prompt }),
  }) as Promise<{ session: Session }>;
}

export type TerminalShell = "pwsh" | "powershell" | "cmd" | "bash" | "zsh" | "sh";

export interface TerminalShellAvailability {
  shell: TerminalShell;
  available: boolean;
  command: string;
}

/** Probe which shells are installed on this host (launch-dialog defaults). */
export async function listTerminalShells(): Promise<{ platform: string; shells: TerminalShellAvailability[] }> {
  return fetchJson("/api/v1/sessions/shells") as Promise<{ platform: string; shells: TerminalShellAvailability[] }>;
}

export async function createSession(data: {
  projectId: string;
  aiTool?: RuntimeAdapterId | "terminal";
  shell?: TerminalShell;
  workspaceMode?: "project" | "worktree";
  runSetup?: boolean;
}): Promise<{ session: Session; worktreeSetup?: { linkedPaths: string[]; copiedPaths: string[]; previewUrl: string | null; warnings: string[] } }> {
  return fetchJson("/api/v1/sessions", { method: "POST", body: JSON.stringify(data) }) as Promise<{
    session: Session;
    worktreeSetup?: { linkedPaths: string[]; copiedPaths: string[]; previewUrl: string | null; warnings: string[] };
  }>;
}

export async function getSession(id: string): Promise<{ session: Session }> {
  return fetchJson(`/api/v1/sessions/${id}`) as Promise<{ session: Session }>;
}

export async function startSession(id: string, options?: { resume?: boolean }): Promise<unknown> {
  return fetchJson(`/api/v1/sessions/${id}/start`, { method: "POST", body: options?.resume !== undefined ? JSON.stringify({ resume: options.resume }) : undefined });
}

export async function stopSession(id: string): Promise<{ session: { warning?: string; terminalStopped?: boolean; stopScope?: string; externalExecutionStopped?: null } }> {
  return fetchJson(`/api/v1/sessions/${id}/stop`, { method: "POST" });
}

export async function deleteSession(id: string, options?: { force?: boolean; onlyStopped?: boolean }): Promise<unknown> {
  const params = new URLSearchParams();
  if (options?.onlyStopped) params.set("onlyStopped", "true");
  if (options?.force) params.set("force", "true");
  const suffix = params.size ? `?${params}` : "";
  return fetchJson(`/api/v1/sessions/${id}${suffix}`, { method: "DELETE" });
}

export async function connectSession(id: string): Promise<{ session: Session }> {
  return fetchJson(`/api/v1/sessions/${id}/connect`, { method: "POST" }) as Promise<{ session: Session }>;
}

// Skills
export async function listSkills(): Promise<{ skills: Skill[]; discovery?: SkillDiscovery }> {
  return fetchJson("/api/v1/skills") as Promise<{ skills: Skill[]; discovery?: SkillDiscovery }>;
}

export async function syncLocalSkills(): Promise<{ skills: Skill[]; discovery: SkillDiscovery }> {
  return fetchJson("/api/v1/skills/local-sync", {
    method: "POST",
  }) as Promise<{ skills: Skill[]; discovery: SkillDiscovery }>;
}

export async function listSkillSources(): Promise<{ sources: SkillSource[] }> {
  return fetchJson("/api/v1/skills/sources") as Promise<{ sources: SkillSource[] }>;
}

export async function listSkillTemplates(): Promise<{ templates: SkillTemplate[] }> {
  return fetchJson("/api/v1/skills/templates") as Promise<{ templates: SkillTemplate[] }>;
}

export async function listCatalogSources(): Promise<{ sources: CatalogSource[] }> {
  return fetchJson("/api/v1/catalog/sources") as Promise<{ sources: CatalogSource[] }>;
}

export async function listCatalogItems(): Promise<{ items: CatalogItem[] }> {
  return fetchJson("/api/v1/catalog/items") as Promise<{ items: CatalogItem[] }>;
}

export async function refreshCatalog(data: {
  type: "skill" | "template";
  sourceId: string;
  label: string;
  url: string;
  timeoutMs?: number;
}): Promise<{ source: CatalogSource; items: CatalogItem[] }> {
  return fetchJson("/api/v1/catalog/refresh", {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ source: CatalogSource; items: CatalogItem[] }>;
}

export async function refreshMarketplace(
  data: MarketplaceRefreshInput
): Promise<MarketplaceRefreshResult> {
  return fetchJson("/api/v1/catalog/marketplace-refresh", {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<MarketplaceRefreshResult>;
}

export async function installCatalogTemplate(
  itemId: string
): Promise<{ template: Template; catalogItem: Pick<CatalogItem, "id" | "externalId" | "sourceId"> }> {
  return fetchJson(`/api/v1/catalog/items/${encodeURIComponent(itemId)}/install`, {
    method: "POST",
  }) as Promise<{ template: Template; catalogItem: Pick<CatalogItem, "id" | "externalId" | "sourceId"> }>;
}

export async function installCatalogSkill(
  itemId: string
): Promise<{ skill: Skill; catalogItem: Pick<CatalogItem, "id" | "externalId" | "sourceId"> }> {
  return fetchJson(`/api/v1/catalog/items/${encodeURIComponent(itemId)}/install`, {
    method: "POST",
  }) as Promise<{ skill: Skill; catalogItem: Pick<CatalogItem, "id" | "externalId" | "sourceId"> }>;
}

export async function createSkill(data: SkillInput): Promise<{ skill: Skill }> {
  return fetchJson("/api/v1/skills", {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ skill: Skill }>;
}

export async function installSkill(data: SkillInstallInput): Promise<{ skill: Skill; source: SkillSource }> {
  return fetchJson("/api/v1/skills/install", {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ skill: Skill; source: SkillSource }>;
}

export async function updateSkill(id: string, data: SkillUpdateInput): Promise<{ skill: Skill }> {
  return fetchJson(`/api/v1/skills/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  }) as Promise<{ skill: Skill }>;
}

export async function deleteSkill(id: string): Promise<unknown> {
  return fetchJson(`/api/v1/skills/${id}`, { method: "DELETE" });
}

export async function toggleSkill(id: string, enabled: boolean): Promise<{ skill: Skill }> {
  return fetchJson(`/api/v1/skills/${id}/toggle`, {
    method: "POST",
    body: JSON.stringify({ enabled }),
  }) as Promise<{ skill: Skill }>;
}

export async function previewGitHubSkillSource(
  data: GitHubSkillSourcePreviewInput
): Promise<GitHubSkillSourcePreview> {
  return fetchJson("/api/v1/skills/install/github/preview", {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<GitHubSkillSourcePreview>;
}

export async function checkSkillUpdate(id: string): Promise<SkillUpdateCheckResult> {
  return fetchJson(`/api/v1/skills/${encodeURIComponent(id)}/check-update`, {
    method: "POST",
  }) as Promise<SkillUpdateCheckResult>;
}

export async function checkAllSkillUpdates(): Promise<SkillUpdateCheckSummary> {
  return fetchJson("/api/v1/skills/check-updates", {
    method: "POST",
  }) as Promise<SkillUpdateCheckSummary>;
}

export async function listProjectSkills(projectId: string): Promise<{ skills: ProjectSkill[] }> {
  return fetchJson(`/api/v1/projects/${projectId}/skills`) as Promise<{ skills: ProjectSkill[] }>;
}

export async function setProjectSkill(
  projectId: string,
  skillId: string,
  enabled: boolean
): Promise<{ projectSkill: { projectId: string; skillId: string; isEnabled: boolean } }> {
  return fetchJson(`/api/v1/projects/${projectId}/skills/${skillId}`, {
    method: "POST",
    body: JSON.stringify({ enabled }),
  }) as Promise<{ projectSkill: { projectId: string; skillId: string; isEnabled: boolean } }>;
}


// Project import
export interface ScanResult {
  path: string;
  exists: boolean;
  isDirectory: boolean;
  instructionFiles?: string[];
  isGitRepo?: boolean;
  gitBranch?: string | null;
  gitChangedCount?: number;
  hasCodeGraph?: boolean;
}

export async function scanProject(path: string): Promise<ScanResult> {
  return fetchJson("/api/v1/projects/scan", {
    method: "POST",
    body: JSON.stringify({ path }),
  }) as Promise<ScanResult>;
}

export interface ImportProjectInput {
  path: string;
  name: string;
  templateId?: string;
}

export async function importProject(input: ImportProjectInput): Promise<{ project: Project }> {
  return fetchJson("/api/v1/projects/import", {
    method: "POST",
    body: JSON.stringify({
      path: input.path,
      name: input.name,
      templateId: input.templateId,
    }),
  }) as Promise<{ project: Project }>;
}

// Native directory picking (host-side dialog driven by the Gateway)
export interface DesktopCapabilities {
  platform: string;
  directoryPickerSupported: boolean;
}

export async function getDesktopCapabilities(): Promise<DesktopCapabilities> {
  return fetchJson("/api/v1/system/desktop") as Promise<DesktopCapabilities>;
}

export interface DirectoryPickerResult {
  supported: boolean;
  path?: string;
  cancelled?: boolean;
  reason?: string;
}

export async function selectNativeDirectory(): Promise<DirectoryPickerResult> {
  return fetchJson("/api/v1/system/select-directory", {
    method: "POST",
    // The host dialog allows 120 seconds; leave time for its error response.
    timeoutMs: 130_000,
  }) as Promise<DirectoryPickerResult>;
}

// Templates
export async function listTemplates(): Promise<{ templates: Template[] }> {
  return fetchJson("/api/v1/templates") as Promise<{ templates: Template[] }>;
}

export async function getTemplate(id: string): Promise<{ template: Template }> {
  return fetchJson(`/api/v1/templates/${id}`) as Promise<{ template: Template }>;
}

export async function createTemplate(data: TemplateInput): Promise<{ template: Template }> {
  return fetchJson("/api/v1/templates", {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ template: Template }>;
}

export async function cloneTemplate(id: string, name: string): Promise<{ template: Template }> {
  return fetchJson(`/api/v1/templates/${id}/clone`, {
    method: "POST",
    body: JSON.stringify({ name }),
  }) as Promise<{ template: Template }>;
}

export async function exportTemplate(id: string): Promise<{ templatePackage: TemplatePackage }> {
  return fetchJson(`/api/v1/templates/${id}/export`) as Promise<{ templatePackage: TemplatePackage }>;
}

export async function importTemplate(templatePackage: TemplatePackage): Promise<{ template: Template }> {
  return fetchJson("/api/v1/templates/import", {
    method: "POST",
    body: JSON.stringify({ templatePackage }),
  }) as Promise<{ template: Template }>;
}

export interface GitTemplateImportInput {
  url: string;
  branch?: string;
  name?: string;
  description?: string;
}

export interface GitTemplateImportResult {
  templateId: string;
  name: string;
  // `pi` was missing from this union even though the gateway can return it, so
  // consumers had to cast. Kept in sync with the other adapter unions.
  adapter: "claude" | "opencode" | "codex" | "kimi" | "pi" | "mcode" | "grok" | "agy" | null;
  fileCount: number;
  skippedFiles: string[];
}

export async function importTemplateFromGit(input: GitTemplateImportInput): Promise<GitTemplateImportResult> {
  return fetchJson("/api/v1/templates/import/git", {
    method: "POST",
    body: JSON.stringify(input),
  }) as Promise<GitTemplateImportResult>;
}

export async function listTemplateVersions(id: string): Promise<{ versions: TemplateVersion[] }> {
  return fetchJson(`/api/v1/templates/${id}/versions`) as Promise<{ versions: TemplateVersion[] }>;
}

export async function restoreTemplateVersion(id: string, versionId: number): Promise<{ template: Template }> {
  return fetchJson(`/api/v1/templates/${id}/versions/${versionId}/restore`, {
    method: "POST",
  }) as Promise<{ template: Template }>;
}

export async function updateTemplate(id: string, data: TemplateUpdateInput): Promise<{ template: Template }> {
  return fetchJson(`/api/v1/templates/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  }) as Promise<{ template: Template }>;
}

export async function updateTemplateFile(
  id: string,
  filePath: string,
  content: string
): Promise<{ file: TemplateFile }> {
  return fetchJson(`/api/v1/templates/${id}/files/${filePath}`, {
    method: "PUT",
    body: JSON.stringify({ content }),
  }) as Promise<{ file: TemplateFile }>;
}

export async function deleteTemplate(id: string): Promise<unknown> {
  return fetchJson(`/api/v1/templates/${id}`, { method: "DELETE" });
}

export async function listModelProviders(): Promise<{
  providers: ProviderProfile[];
  models: ModelProfile[];
  credentials: ProviderCredentialSummary[];
}> {
  return fetchJson("/api/v1/model-providers") as Promise<{
    providers: ProviderProfile[];
    models: ModelProfile[];
    credentials: ProviderCredentialSummary[];
  }>;
}

export async function createModelProvider(data: {
  name: string;
  providerKey: string;
  authType: ProviderAuthType;
  apiFormat: ProviderApiFormat;
  baseUrl?: string;
  anthropicBaseUrl?: string;
  openaiBaseUrl?: string;
  region?: string;
  productType?: ProviderProductType;
  supportedAdapters?: ProviderSupportedAdapter[];
  allowPlaintextHttp?: boolean;
  allowPrivateNetworks?: boolean;
}): Promise<{ provider: ProviderProfile }> {
  return fetchJson("/api/v1/model-providers", {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ provider: ProviderProfile }>;
}

export async function updateModelProvider(providerId: string, data: {
  name?: string;
  baseUrl?: string;
  anthropicBaseUrl?: string;
  openaiBaseUrl?: string;
  region?: string;
  productType?: ProviderProductType;
  authType?: ProviderAuthType;
  apiFormat?: ProviderApiFormat;
  supportedAdapters?: ProviderSupportedAdapter[];
  allowPlaintextHttp?: boolean;
  allowPrivateNetworks?: boolean;
}): Promise<{ provider: ProviderProfile }> {
  return fetchJson(`/api/v1/model-providers/${providerId}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  }) as Promise<{ provider: ProviderProfile }>;
}

export async function deleteModelProvider(providerId: string): Promise<unknown> {
  return fetchJson(`/api/v1/model-providers/${providerId}`, {
    method: "DELETE",
  });
}

export async function createProviderCredential(
  providerId: string,
  data: { label?: string; plaintextSecret: string }
): Promise<{ credential: ProviderCredentialSummary }> {
  return fetchJson(`/api/v1/model-providers/${providerId}/credentials`, {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ credential: ProviderCredentialSummary }>;
}

export async function rotateProviderCredential(
  providerId: string,
  credentialId: string,
  data: { label?: string; plaintextSecret: string }
): Promise<{ credential: ProviderCredentialSummary }> {
  return fetchJson(`/api/v1/model-providers/${providerId}/credentials/${credentialId}/rotate`, {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ credential: ProviderCredentialSummary }>;
}

/**
 * Reveals the stored provider secret for copying into other tools. The
 * Gateway verifies the caller's account password on top of the session and
 * answers 401 (like change-password) for a wrong password, so the path is
 * exempt from the stale-session redirect below.
 */
export async function revealProviderCredential(
  providerId: string,
  credentialId: string,
  password: string
): Promise<{ secret: string }> {
  return fetchJson(`/api/v1/model-providers/${providerId}/credentials/${credentialId}/reveal`, {
    method: "POST",
    body: JSON.stringify({ password }),
  }) as Promise<{ secret: string }>;
}

export async function deleteProviderCredential(providerId: string, credentialId: string): Promise<{ disposition: "deleted" | "revoked" }> {
  return fetchJson(`/api/v1/model-providers/${providerId}/credentials/${credentialId}`, {
    method: "DELETE",
  }) as Promise<{ disposition: "deleted" | "revoked" }>;
}

export async function createProviderModel(
  providerId: string,
  data: { name: string; modelId: string; capabilities?: string[]; contextWindow?: number | null; isDefault?: boolean; supportEfforts?: string[]; defaultEffort?: string | null }
): Promise<{ model: ModelProfile }> {
  return fetchJson(`/api/v1/model-providers/${providerId}/models`, {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ model: ModelProfile }>;
}

export async function updateProviderModel(
  providerId: string,
  modelId: string,
  data: { name?: string; modelId?: string; capabilities?: string[]; contextWindow?: number | null; isDefault?: boolean; supportEfforts?: string[]; defaultEffort?: string | null }
): Promise<{ model: ModelProfile }> {
  return fetchJson(`/api/v1/model-providers/${providerId}/models/${modelId}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  }) as Promise<{ model: ModelProfile }>;
}

export async function setDefaultProviderModel(providerId: string, modelId: string): Promise<{ model: ModelProfile }> {
  return fetchJson(`/api/v1/model-providers/${providerId}/models/${modelId}/set-default`, {
    method: "POST",
  }) as Promise<{ model: ModelProfile }>;
}

export async function deleteProviderModel(providerId: string, modelId: string): Promise<unknown> {
  return fetchJson(`/api/v1/model-providers/${providerId}/models/${modelId}`, {
    method: "DELETE",
  });
}

export async function syncProviderModels(
  providerId: string,
  data: { credentialId?: string; timeoutMs?: number } = {}
): Promise<ProviderModelSyncResult> {
  return fetchJson(`/api/v1/model-providers/${providerId}/models/sync`, {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<ProviderModelSyncResult>;
}

export async function checkProviderBalance(
  providerId: string,
  data: { credentialId?: string; timeoutMs?: number } = {}
): Promise<ProviderBalanceResult> {
  return fetchJson(`/api/v1/model-providers/${providerId}/balance`, {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<ProviderBalanceResult>;
}

export async function getAppliedProviderForAdapter(
  adapter: string
): Promise<{ appliedProvider: AppliedProviderInfo | null }> {
  return fetchJson(
    `/api/v1/model-providers/applied/${encodeURIComponent(adapter)}`
  ) as Promise<{ appliedProvider: AppliedProviderInfo | null }>;
}

export async function getAppliedProviders(): Promise<{ adapters: AdapterAppliedStatus[] }> {
  return fetchJson("/api/v1/model-providers/applied") as Promise<{ adapters: AdapterAppliedStatus[] }>;
}

export async function testModelProviderEndpoint(
  providerId: string,
  data: { timeoutMs?: number } = {}
): Promise<{ health: ModelProviderEndpointHealth }> {
  return fetchJson(`/api/v1/model-providers/${providerId}/test`, {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ health: ModelProviderEndpointHealth }>;
}

export async function getProviderBalance(providerId: string): Promise<ProviderBalanceResult> {
  return fetchJson(
    `/api/v1/model-providers/${providerId}/balance`
  ) as Promise<ProviderBalanceResult>;
}

export async function getCliAccounts(): Promise<{ accounts: CliAccountOverview[] }> {
  return fetchJson("/api/v1/cli-accounts") as Promise<{ accounts: CliAccountOverview[] }>;
}

export async function getCliAccount(adapter: CliAccountAdapter): Promise<{ overview: CliAccountOverview }> {
  return fetchJson(`/api/v1/cli-accounts/${adapter}`) as Promise<{ overview: CliAccountOverview }>;
}

export async function refreshCliAccountQuota(adapter: CliAccountAdapter): Promise<{ overview: CliAccountOverview }> {
  return fetchJson(`/api/v1/cli-accounts/${adapter}/quota/refresh`, {
    method: "POST",
  }) as Promise<{ overview: CliAccountOverview }>;
}

export async function listApiKeys(): Promise<{ apiKeys: ApiKeySummary[] }> {
  return fetchJson("/api/v1/api-keys") as Promise<{ apiKeys: ApiKeySummary[] }>;
}

export async function createApiKey(data: ApiKeyInput): Promise<{ apiKey: ApiKeySummary }> {
  return fetchJson("/api/v1/api-keys", {
    method: "POST",
    body: JSON.stringify(data),
  }) as Promise<{ apiKey: ApiKeySummary }>;
}

export async function rotateApiKey(id: string, plaintextKey: string): Promise<{ apiKey: ApiKeySummary }> {
  return fetchJson(`/api/v1/api-keys/${id}/rotate`, {
    method: "POST",
    body: JSON.stringify({ plaintextKey }),
  }) as Promise<{ apiKey: ApiKeySummary }>;
}

export async function deleteApiKey(id: string): Promise<unknown> {
  return fetchJson(`/api/v1/api-keys/${id}`, { method: "DELETE" });
}

// Legacy helpers (kept for compatibility)
export async function previewConfig(
  projectId: string,
  templateId = "builtin-claude-code"
): Promise<ConfigPreview> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(projectId)}/config/preview`, {
    method: "POST",
    body: JSON.stringify({
      templateId,
      credentialMode: "host_environment"
    })
  }) as Promise<ConfigPreview>;
}

export async function previewConfigSync(
  projectId: string,
  templateId?: string,
  credentialMode: CredentialMode = "host_environment"
): Promise<ConfigSyncPreview> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(projectId)}/config/sync/preview`, {
    method: "POST",
    body: JSON.stringify({
      credentialMode,
      ...(templateId ? { templateId } : {})
    })
  }) as Promise<ConfigSyncPreview>;
}

export async function getConfigCompliance(
  projectId: string,
  options: { templateId?: string; credentialMode?: CredentialMode } = {}
): Promise<ConfigComplianceReport> {
  const searchParams = new URLSearchParams();
  if (options.templateId) searchParams.set("templateId", options.templateId);
  if (options.credentialMode) searchParams.set("credentialMode", options.credentialMode);
  const query = searchParams.toString();
  return fetchJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/config/compliance${query ? `?${query}` : ""}`
  ) as Promise<ConfigComplianceReport>;
}

export async function writeConfig(
  projectId: string,
  templateId = "builtin-claude-code",
  decisions: Record<string, "skip" | "overwrite"> = { "CLAUDE.md": "overwrite" }
): Promise<ConfigWriteResult> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(projectId)}/config/write`, {
    method: "POST",
    body: JSON.stringify({
      templateId,
      credentialMode: "host_environment",
      decisions
    })
  }) as Promise<ConfigWriteResult>;
}

export async function applyConfigSync(
  projectId: string,
  decisions: Record<string, "skip" | "overwrite"> = {},
  templateId?: string,
  credentialMode: CredentialMode = "host_environment"
): Promise<ConfigSyncWriteResult> {
  return fetchJson(`/api/v1/projects/${encodeURIComponent(projectId)}/config/sync/apply`, {
    method: "POST",
    body: JSON.stringify({
      credentialMode,
      ...(templateId ? { templateId } : {}),
      ...(Object.keys(decisions).length > 0 ? { decisions } : {})
    })
  }) as Promise<ConfigSyncWriteResult>;
}

// Template usage and batch config sync (template-centric)
export type TemplateProjectConfigStatus = "compliant" | "stale" | "missing";

export interface TemplateUsageProject {
  id: string;
  name: string;
  path: string;
  aiTool: string | null;
  isImported: boolean;
  configStatus: TemplateProjectConfigStatus;
}

export interface TemplateUsage {
  templateId: string;
  usageCount: number;
  projects: TemplateUsageProject[];
}

export interface TemplateSyncProjectPreview {
  projectId: string;
  projectName: string;
  conflicts: ConfigConflict[];
  summary: ConfigSyncSummary;
}

export interface TemplateSyncPreview {
  templateId: string;
  projects: TemplateSyncProjectPreview[];
}

export interface TemplateSyncWriteOutcome {
  outcome: "applied" | "rolled_back" | "rollback_failed";
  writtenFiles: string[];
  skippedFiles: string[];
  failedFiles: string[];
  conflicts: ConfigConflict[];
  /** Directory holding per-file backups taken before writing. */
  backupPath?: string;
}

export interface TemplateSyncProjectResult {
  projectId: string;
  projectName: string;
  result?: TemplateSyncWriteOutcome;
  summary?: ConfigSyncSummary;
  error?: string;
}

export interface TemplateSyncApplyResult {
  templateId: string;
  projects: TemplateSyncProjectResult[];
}

export async function getTemplateUsage(
  templateId: string,
  options: { projectIds?: string[] } = {}
): Promise<TemplateUsage> {
  const searchParams = new URLSearchParams();
  if (options.projectIds && options.projectIds.length > 0) {
    searchParams.set("projectIds", options.projectIds.join(","));
  }
  const query = searchParams.toString();
  return fetchJson(
    `/api/v1/templates/${encodeURIComponent(templateId)}/usage${query ? `?${query}` : ""}`
  ) as Promise<TemplateUsage>;
}

export async function previewTemplateSync(
  templateId: string,
  options: { projectIds?: string[]; credentialMode?: CredentialMode } = {}
): Promise<TemplateSyncPreview> {
  return fetchJson(`/api/v1/templates/${encodeURIComponent(templateId)}/sync/preview`, {
    method: "POST",
    body: JSON.stringify({
      ...(options.projectIds ? { projectIds: options.projectIds } : {}),
      ...(options.credentialMode ? { credentialMode: options.credentialMode } : {})
    })
  }) as Promise<TemplateSyncPreview>;
}

export async function applyTemplateSync(
  templateId: string,
  options: {
    projectIds?: string[];
    decisions?: Record<string, Record<string, "skip" | "overwrite">>;
    credentialMode?: CredentialMode;
  } = {}
): Promise<TemplateSyncApplyResult> {
  return fetchJson(`/api/v1/templates/${encodeURIComponent(templateId)}/sync/apply`, {
    method: "POST",
    body: JSON.stringify({
      ...(options.projectIds ? { projectIds: options.projectIds } : {}),
      ...(options.decisions && Object.keys(options.decisions).length > 0 ? { decisions: options.decisions } : {}),
      ...(options.credentialMode ? { credentialMode: options.credentialMode } : {})
    })
  }) as Promise<TemplateSyncApplyResult>;
}

// ---- Runtime settings (DB-backed overrides on top of .env defaults) ----

export type RuntimeSettingKey =
  | "registration"
  | "mcp_enabled"
  | "session_prefix"
  | "pm_auto_dispatch"
  | "goal_check_sandbox"
  | "copilot_team"
  | "copilot_dispatch_review"
  | "fleet_deferred_approvals";

export type CopilotTeamAdapter = "claude" | "opencode" | "codex" | "kimi" | "pi" | "mcode" | "grok" | "agy";
export type CopilotTeamRole = "writer" | "reviewer";

export interface CopilotTeamMember {
  id: string;
  name: string;
  title: string;
  description: string;
  adapter: CopilotTeamAdapter;
  roles: CopilotTeamRole[];
  enabled: boolean;
}

export interface CopilotTeamRoster {
  maxParallelWriters: number;
  members: CopilotTeamMember[];
}

export interface RuntimeSettingView {
  key: RuntimeSettingKey;
  value: unknown;
  source: "env" | "settings";
  /** false → the change needs a Gateway restart to take effect. */
  hot: boolean;
}

export interface RuntimeSettingsState {
  settings: RuntimeSettingView[];
  /** true when FORGEBADGER_RUNTIME_SETTINGS_READONLY forbids writes. */
  readonly: boolean;
  /** Host support for switches the Gateway cannot honor everywhere. */
  capabilities?: {
    goalCheckSandbox?: { available: boolean; reason: string | null };
    /** false → that CLI can only be operated manually, not a dispatch target. */
    programmaticDispatch?: Partial<Record<CopilotTeamAdapter, boolean>>;
  };
}

export function runtimeSettingsValue<T>(state: RuntimeSettingsState, key: RuntimeSettingKey): T | undefined {
  const value = state.settings.find((view) => view.key === key)?.value;
  return value === undefined || value === null ? undefined : (value as T);
}

export function runtimeSettingsMeta(state: RuntimeSettingsState, key: RuntimeSettingKey): RuntimeSettingView | undefined {
  return state.settings.find((view) => view.key === key);
}

export async function getRuntimeSettings(): Promise<RuntimeSettingsState> {
  return fetchJson<RuntimeSettingsState>("/api/v1/runtime-settings");
}

export async function updateRuntimeSettings(
  patch: Partial<Record<RuntimeSettingKey, unknown>> & { copilot_team?: CopilotTeamRoster }
): Promise<RuntimeSettingsState> {
  return fetchJson<RuntimeSettingsState>("/api/v1/runtime-settings", {
    method: "PUT",
    body: JSON.stringify(patch)
  });
}

export interface SessionRaceContender {
  sessionId: string;
  sessionName: string;
  aiTool: RuntimeAdapterId;
  branch: string;
  workingDir: string;
  status: string;
  promptDispatch: "none" | "queued" | "sent" | "manual" | "failed";
  changedFilesCount: number;
  changedFiles: string[];
}

export interface SessionRace {
  raceId: string;
  projectId: string;
  projectName: string;
  baseCommit: string;
  prompt?: string;
  status: "active" | "adopted";
  winnerSessionId: string | null;
  createdAt: number;
  contenders: SessionRaceContender[];
}

export async function listSessionRaces(): Promise<SessionRace[]> {
  const data = await fetchJson<{ races: SessionRace[] }>("/api/v1/sessions/races");
  return data.races;
}

export async function startSessionRace(input: {
  projectId: string;
  aiTools: RuntimeAdapterId[];
  prompt?: string;
  runSetup?: boolean;
}): Promise<SessionRace> {
  const data = await fetchJson<{ race: SessionRace }>("/api/v1/sessions/race", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.race;
}

export async function getSessionRace(raceId: string): Promise<SessionRace> {
  const data = await fetchJson<{ race: SessionRace }>(`/api/v1/sessions/races/${encodeURIComponent(raceId)}`);
  return data.race;
}

export async function adoptSessionRaceWinner(
  raceId: string,
  input: { winnerSessionId: string; commitMessage?: string; cleanupLosers?: boolean },
): Promise<{
  race: SessionRace;
  cleanedUpSessionIds: string[];
}> {
  return fetchJson<{ race: SessionRace; cleanedUpSessionIds: string[] }>(
    `/api/v1/sessions/races/${encodeURIComponent(raceId)}/adopt`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}
