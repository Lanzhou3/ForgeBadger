import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

import { decryptSecret, encryptSecret, type EncryptedSecret } from "../crypto/secret-box.js";
import type { Database } from "../db/types.js";
import { CliConfigAppliedProviderRepository } from "../db/repositories/cli-config-applied-provider-repository.js";
import { ClaudeRouteRepository } from "../db/repositories/claude-route-repository.js";
import {
  ModelProviderRepository,
  type ModelProfile,
  type ProviderApiFormat,
  type ProviderCredentialSummary,
  type ProviderProfile
} from "../db/repositories/model-provider-repository.js";
import type { AdapterId } from "./adapter-discovery.js";
import { expandUserPath } from "../lib/user-path.js";
import {
  atomicWriteConfig,
  fsyncFile,
  readObservedConfig,
  restoreObservedConfig,
  safeUnlink
} from "./cli-config-fs.js";
import { cliConfigTargetPath, globalConfigRoot } from "./cli-config-target.js";
import { loadYamlConfig, serializeYamlPreservingComments as replayYamlOntoOriginal } from "./cli-config-yaml.js";
import { probeCodexPlannedConfig, type CodexConfigProbeFn, type CodexConfigProbeOutcome } from "./codex-config-probe.js";
import { gatewayLoopbackUrl } from "./claude-route/gateway-url.js";
import { projectedKimiCapabilities } from "./model-capability-projection.js";
import {
  assertResolvedPublicHttpsEndpoint,
  type OutboundHostResolver
} from "./network-policy.js";

const backupMaxAgeMs = 7 * 24 * 60 * 60 * 1000;
const inProcessLocks = new Map<string, Promise<void>>();

/** Kimi For Coding exposes a 256k context window. */
const kimiCodingContextTokens = "262144";

/**
 * MiniMax's Anthropic-compatible endpoints guarantee at least a 512k context
 * window (M3 advertises 1M; 512k = 524288 tokens is the safe floor across plans).
 */
const minimaxAnthropicContextTokens = 524288;

/**
 * Kimi CLI hard-errors ("must define a positive max_context_size") on custom
 * models without one. Synced /models payloads carry no context info, so fall
 * back to 256k — correct for Kimi models and a workable default for
 * Claude-compatible relays; users can override via the model profile's
 * context window.
 */
const kimiDefaultMaxContextSize = 262144;
/** PI models.json context window fallback when the model profile has none. */
const piDefaultContextWindow = 262144;

export class CliConfigApplyError extends Error {
  constructor(readonly code: string, message = code) {
    super(message);
  }
}

/** Claude alias slots that can be mapped to distinct models. */
export type ClaudeModelSlot = "opus" | "sonnet" | "haiku" | "fable" | "subagent";

export type CodexReasoningEffort = "minimal" | "low" | "medium" | "high";
export type KimiPermissionMode = "manual" | "yolo" | "auto";

export interface CliConfigApplyInput {
  db: Database;
  userId: string;
  masterKey: string;
  adapter: AdapterId;
  providerProfileId: string;
  modelProfileId?: string | undefined;
  credentialId?: string | undefined;
  /** Claude only: per-role model mapping; values are model profile ids. */
  modelMapping?: Partial<Record<ClaudeModelSlot, string>> | undefined;
  /** Codex only: model_reasoning_effort written into config.toml. */
  reasoningEffort?: CodexReasoningEffort | undefined;
  /**
   * Claude only: point Claude Code at the Gateway route endpoint instead of
   * the provider. Required for OpenAI-protocol providers; optional for
   * Anthropic-protocol relays, where it adds the Gateway's retry/rectify
   * layer and keeps the provider key out of the CLI config.
   */
  routeThroughGateway?: boolean | undefined;
  /** Kimi only: default_permission_mode for new sessions. */
  permissionMode?: KimiPermissionMode | undefined;
  /**
   * Codex only: wire protocol the provider uses. Defaults to the profile's
   * apiFormat (openai-responses→"responses", everything else→"chat"). Set
   * explicitly only to override that resolution.
   */
  codexWireApi?: CodexWireApi | undefined;
  resolveHost?: OutboundHostResolver | undefined;
  /**
   * Test seam: replaces the Codex config validation probe (which spawns the
   * installed `codex` binary). Tests that don't exercise the probe inject a
   * fixed outcome so behavior stays hermetic on machines with any Codex
   * version installed.
   */
  codexConfigProbe?: CodexConfigProbeFn | undefined;
}

export interface CliConfigApplyFilePreview {
  targetPath: string;
  fileType: "json" | "toml" | "yaml";
  operation: "create" | "update" | "delete" | "none";
  /** Observed content with credential values masked; null when the file does not exist. */
  current: string | null;
  /** Proposed content with credential values masked; empty when the file will be deleted. */
  proposed: string;
  changedFields: string[];
}

export interface CliConfigApplyPreview {
  adapter: AdapterId;
  providerProfileId: string;
  modelProfileId: string;
  credentialId: string;
  files: CliConfigApplyFilePreview[];
  warnings: string[];
}

export interface CliConfigApplyResult {
  adapter: AdapterId;
  backupId: string;
  changed: boolean;
  files: Array<{ targetPath: string; operation: "create" | "update" | "delete" | "none" }>;
}

export interface CliConfigRollbackResult {
  adapter: AdapterId;
  backupId: string;
  restoredFiles: string[];
}

interface ApplyContext {
  adapter: AdapterId;
  provider: ProviderProfile;
  model: ModelProfile | null;
  /** All active model profiles of the provider (OpenCode writes them all). */
  activeModels: ModelProfile[];
  /** Claude role slots resolved to model profiles; unset slots fall back to the primary model. */
  slotModels: Partial<Record<ClaudeModelSlot, ModelProfile>>;
  reasoningEffort: CodexReasoningEffort | undefined;
  permissionMode: KimiPermissionMode | undefined;
  credential: ProviderCredentialSummary | null;
  providerKey: string;
  /** The provider's own endpoint (SSRF-validated); used for context-window special cases. */
  providerEndpoint: string | null;
  /** Effective ANTHROPIC_BASE_URL: the provider endpoint, or the Gateway loopback URL when routed. */
  baseUrl: string | null;
  /**
   * Claude protocol routing state: "direct" = the provider endpoint is
   * written into the CLI config as-is; "routed" = applied through the
   * Gateway endpoint (any provider, when routeThroughGateway is set);
   * "route_required" = OpenAI-protocol provider without routeThroughGateway
   * (apply must fail; preview only).
   */
  routeMode: "direct" | "routed" | "route_required";
  /** Loopback route token written as ANTHROPIC_AUTH_TOKEN when routed. */
  routeToken: string | null;
  /** What the previous apply to this adapter injected as the context window, if known. */
  previousContextWindow: number | null;
  /** Codex wire API resolved from the profile's apiFormat (explicit apply input wins). */
  codexWireApi: CodexWireApi;
  /**
   * Catalog key the previous Grok apply wrote under `[model.*]`. Null when
   * this apply is not for Grok or the previous provider can no longer be
   * resolved. Only that key is removed when the selection changes.
   */
  previousGrokCatalogKey: string | null;
}

/**
 * Codex wire API: "chat" = /chat/completions (OpenAI-compatible), "responses" = /responses.
 * Third-party chat-completions relays (Qwen, Moonshot AI, Ollama, etc.) only support
 * chat completions. The value is derived from the profile's apiFormat (explicit
 * apply input wins); ForgeBadger previously hardcoded "responses" which broke
 * every third-party provider.
 */
export type CodexWireApi = "chat" | "responses";

interface ApplyTarget {
  targetPath: string;
  fileType: "json" | "toml" | "yaml";
  role: "config" | "auth" | "settings";
}

interface ApplyDocumentPlan {
  target: ApplyTarget;
  /** null means the file should be deleted (e.g. an emptied Codex auth.json). */
  serialized: string | null;
}

/** Dry-run: resolves the selection, SSRF-checks the endpoint, and diffs without touching disk. */
export async function previewCliConfigApply(input: CliConfigApplyInput): Promise<CliConfigApplyPreview> {
  const context = await resolveApplyContext(input);
  const warnings: string[] = [];
  const planned = planApplyDocuments(context, null);
  const files = planned.map((plan) => {
    const observed = readObservedConfig(plan.target.targetPath);
    const current = observed.existed
      ? maskSecrets(plan.target.fileType, serializeDocument(plan.target.fileType, parseDocument(plan.target.fileType, observed.content, plan.target.targetPath)))
      : null;
    const proposed = plan.serialized === null ? "" : maskSecrets(plan.target.fileType, plan.serialized);
    return {
      targetPath: plan.target.targetPath,
      fileType: plan.target.fileType,
      operation: planOperation(observed, plan.serialized),
      current,
      proposed,
      changedFields: diffDocuments(plan.target.fileType, observed.content, plan.serialized ?? "")
    };
  });
  if (files.some((file) => file.fileType === "toml" && file.operation !== "none")) {
    warnings.push("Applying this change may normalize TOML comments and formatting in the config file.");
  }
  const codexProbe = await probeCodexWireApi(context, planned, input);
  if (codexProbe) {
    // Machine-readable marker; the web dialog renders a localized banner and
    // filters this code out of the generic warning list.
    warnings.push("CODEX_WIRE_API_UNSUPPORTED");
    warnings.push(codexWireApiUnsupportedMessage(codexProbe));
  }
  if (context.routeMode === "route_required") {
    // Machine-readable marker; the web dialog renders a localized banner and
    // filters this code out of the generic warning list.
    warnings.push("OPENAI_PROTOCOL_REQUIRES_ROUTE");
  }
  if (context.adapter === "pi" && piAuthHasProvider(context.providerKey)) {
    // PI's credential resolution order is auth.json > environment >
    // models.json apiKey, so the key this apply writes into models.json is
    // shadowed by the user's existing `pi /login` credential for the same
    // provider. Machine-readable marker; the web dialog renders a localized
    // banner. auth.json itself is never read into previews or written.
    warnings.push("PI_CREDENTIAL_SHADOWED_BY_AUTH");
  }
  return {
    adapter: context.adapter,
    providerProfileId: context.provider.id,
    modelProfileId: context.model?.id ?? "",
    credentialId: context.credential?.id ?? "",
    files,
    warnings
  };
}

/**
 * Applies the selected provider/model/credential to the adapter's global CLI
 * config with plaintext credentials: encrypted backup
 * first, then atomic 0600 writes (or deletes for emptied auth files) with
 * read-back verification. A failure on a later file (Codex auth.json) rolls
 * back the files already written.
 */
export async function applyCliConfigToAdapter(input: CliConfigApplyInput): Promise<CliConfigApplyResult> {
  const context = await resolveApplyContext(input);
  if (context.routeMode === "route_required") {
    throw new CliConfigApplyError(
      "CLI_CONFIG_APPLY_ROUTE_REQUIRED",
      "OpenAI-protocol providers cannot be applied to Claude Code directly; enable the Gateway Claude route and apply with routeThroughGateway"
    );
  }
  // Routed applies write the loopback route token, never the provider key.
  // Antigravity CLI uses native Google OAuth login and writes no secrets.
  const secret = context.adapter === "agy"
    ? null
    : context.routeToken
      ?? new ModelProviderRepository(input.db, input.userId, input.masterKey)
        .decryptCredential(context.credential!.id);
  const primaryTarget = cliConfigTargetPath({ adapter: context.adapter, scope: "global" });
  return withInProcessLock(primaryTarget, async () => {
    // Plan every file up front, then write and verify one at a time so a
    // failure on a later file (e.g. Codex auth.json) still has in-memory
    // observed state to roll back.
    const planned = planApplyDocuments(context, secret).map((plan) => {
      const observed = readObservedConfig(plan.target.targetPath);
      return { ...plan, observed, operation: planOperation(observed, plan.serialized) };
    });
    const codexProbe = await probeCodexWireApi(context, planned, input);
    if (codexProbe) {
      // Writing this config would make the installed Codex hard-fail at
      // startup (every new session exits before the TUI renders). Refuse
      // instead of persisting a crash-on-boot config.
      throw new CliConfigApplyError(
        "CLI_CONFIG_APPLY_CODEX_WIRE_API_UNSUPPORTED",
        codexWireApiUnsupportedMessage(codexProbe)
      );
    }
    const backupFiles = planned.map(({ target, observed }) => ({
      targetPath: target.targetPath,
      existed: observed.existed,
      content: observed.content
    }));
    const changed = planned.some(({ operation }) => operation !== "none");
    const backupId = writeApplyBackup(context.adapter, backupFiles, input.masterKey);
    const written: Array<{ targetPath: string; existed: boolean; content: string }> = [];
    try {
      for (const { target, observed, serialized, operation } of planned) {
        if (operation === "none") continue;
        if (operation === "delete") {
          safeUnlink(target.targetPath);
          if (readObservedConfig(target.targetPath).existed) {
            throw new CliConfigApplyError("CLI_CONFIG_APPLY_VERIFY_FAILED", "CLI config delete verification failed");
          }
        } else if (serialized !== null) {
          atomicWriteConfig(target.targetPath, serialized);
          const reread = readObservedConfig(target.targetPath);
          if (reread.content !== serialized) {
            throw new CliConfigApplyError("CLI_CONFIG_APPLY_VERIFY_FAILED", "CLI config read-back verification failed");
          }
        }
        written.push({ targetPath: target.targetPath, existed: observed.existed, content: observed.content });
      }
    } catch (error) {
      for (const entry of written.reverse()) {
        try {
          restoreObservedConfig(entry.targetPath, { existed: entry.existed, content: entry.content });
        } catch { /* best-effort rollback; the encrypted backup remains */ }
      }
      if (error instanceof CliConfigApplyError) throw error;
      throw new CliConfigApplyError(
        "CLI_CONFIG_APPLY_FAILED",
        error instanceof Error ? error.message : "CLI config apply failed"
      );
    }
    // The CLI config files are the source of truth for the CLI itself; this
    // pointer only records the apply so read-only surfaces (session sidebar
    // quota) can resolve the current provider without parsing CLI configs.
    new CliConfigAppliedProviderRepository(input.db, input.userId)
      .upsert(context.adapter, context.provider.id, context.model?.id ?? null);
    // Keep the route assignment in sync with what Claude Code now points at.
    if (context.adapter === "claude") {
      const routeRepository = new ClaudeRouteRepository(input.db, input.userId, input.masterKey);
      if (context.routeMode === "routed" && context.credential) {
        routeRepository.upsertAssignment(context.provider.id, context.credential.id);
      } else {
        // A direct (Anthropic-protocol) apply supersedes any routed target.
        routeRepository.clearAssignment();
      }
    }
    return {
      adapter: context.adapter,
      backupId,
      changed,
      files: planned.map(({ target, operation }) => ({ targetPath: target.targetPath, operation }))
    };
  });
}

/** Restores the named (or most recent) encrypted backup for the adapter. */
export function rollbackCliConfigApply(input: {
  masterKey: string;
  adapter: AdapterId;
  backupId?: string | undefined;
}): CliConfigRollbackResult {
  const dir = backupDir(input.adapter);
  const backupId = input.backupId ?? latestBackupId(dir);
  if (!backupId) throw new CliConfigApplyError("CLI_CONFIG_BACKUP_NOT_FOUND", "No CLI config backup is available");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.json\.enc$/u.test(backupId) || backupId.includes("..")) {
    throw new CliConfigApplyError("CLI_CONFIG_BACKUP_NOT_FOUND", "Invalid CLI config backup id");
  }
  const backupPath = path.join(dir, backupId);
  let encrypted: EncryptedSecret;
  try {
    encrypted = JSON.parse(readObservedConfig(backupPath).content) as EncryptedSecret;
  } catch {
    throw new CliConfigApplyError("CLI_CONFIG_BACKUP_NOT_FOUND", "CLI config backup is unavailable");
  }
  let backup: { adapter: string; files: Array<{ targetPath: string; existed: boolean; content: string }> };
  try {
    backup = JSON.parse(decryptSecret(encrypted, { key: input.masterKey })) as typeof backup;
  } catch {
    throw new CliConfigApplyError("CLI_CONFIG_BACKUP_INVALID", "CLI config backup cannot be decrypted");
  }
  if (backup.adapter !== input.adapter || !Array.isArray(backup.files)) {
    throw new CliConfigApplyError("CLI_CONFIG_BACKUP_INVALID", "CLI config backup does not match the adapter");
  }
  const primaryTarget = cliConfigTargetPath({ adapter: input.adapter, scope: "global" });
  const allowedTargets = new Set(applyTargets(input.adapter).map((target) => target.targetPath));
  const restoredFiles: string[] = [];
  const restored: Array<{ targetPath: string; existed: boolean; content: string }> = [];
  try {
    for (const file of backup.files) {
      const targetPath = path.resolve(file.targetPath);
      if (!allowedTargets.has(targetPath) && targetPath !== primaryTarget) {
        throw new CliConfigApplyError("CLI_CONFIG_BACKUP_INVALID", "CLI config backup targets an unexpected path");
      }
      const before = readObservedConfig(targetPath);
      restoreObservedConfig(targetPath, { existed: file.existed, content: file.content });
      restored.push({ targetPath, existed: before.existed, content: before.content });
      restoredFiles.push(targetPath);
    }
  } catch (error) {
    for (const entry of restored.reverse()) {
      try {
        restoreObservedConfig(entry.targetPath, { existed: entry.existed, content: entry.content });
      } catch { /* best-effort */ }
    }
    if (error instanceof CliConfigApplyError) throw error;
    throw new CliConfigApplyError(
      "CLI_CONFIG_ROLLBACK_FAILED",
      error instanceof Error ? error.message : "CLI config rollback failed"
    );
  }
  return { adapter: input.adapter, backupId, restoredFiles };
}

/** Removes encrypted CLI config backups older than the retention window. */
export function cleanupExpiredCliConfigBackups(now = Date.now()): number {
  const root = path.join(stateDir(), "backups", "cli-config");
  let removed = 0;
  let adapterDirs: string[];
  try {
    adapterDirs = readdirSync(root);
  } catch {
    return 0;
  }
  for (const adapterDir of adapterDirs) {
    const dir = path.join(root, adapterDir);
    let entries: string[];
    try {
      if (!statSync(dir).isDirectory()) continue;
      entries = readdirSync(dir);
    } catch { continue; }
    for (const name of entries) {
      const file = path.join(dir, name);
      try {
        if (now - statSync(file).mtimeMs <= backupMaxAgeMs) continue;
        safeUnlink(file);
        removed += 1;
      } catch { /* a concurrent cleanup won */ }
    }
  }
  return removed;
}

async function resolveApplyContext(input: CliConfigApplyInput): Promise<ApplyContext> {
  const repository = new ModelProviderRepository(input.db, input.userId, input.masterKey);
  const provider = repository.getProviderProfile(input.providerProfileId);
  if (!provider || provider.status !== "active") {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_PROVIDER_NOT_FOUND", "Provider profile not found");
  }
  const isAgyNativeLogin = input.adapter === "agy";
  if (isAgyNativeLogin && (provider.apiFormat !== "google" || provider.authType !== "oauth")) {
    throw new CliConfigApplyError(
      "CLI_CONFIG_APPLY_ADAPTER_UNSUPPORTED",
      "Antigravity CLI only supports Google subscription (OAuth) login providers"
    );
  }
  if (!provider.supportedAdapters.includes(input.adapter)) {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_ADAPTER_UNSUPPORTED", "Provider does not support the selected adapter");
  }
  const models = repository.listModelProfiles(provider.id)
    .filter((model) => model.status === "active");
  const model = input.modelProfileId
    ? models.find((entry) => entry.id === input.modelProfileId) ?? null
    : models.find((entry) => entry.isDefault) ?? models[0] ?? null;
  if ((!model && !isAgyNativeLogin) || (input.modelProfileId && !model)) {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_MODEL_NOT_FOUND", "Model profile not found for the provider");
  }
  if (input.modelMapping && Object.keys(input.modelMapping).length > 0 && input.adapter !== "claude") {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_FIELD_UNSUPPORTED", "modelMapping is only supported for the Claude adapter");
  }
  if (input.reasoningEffort && input.adapter !== "codex") {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_FIELD_UNSUPPORTED", "reasoningEffort is only supported for the Codex adapter");
  }
  if (input.routeThroughGateway === true && input.adapter !== "claude") {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_FIELD_UNSUPPORTED", "routeThroughGateway is only supported for the Claude adapter");
  }
  if (input.permissionMode && input.adapter !== "kimi") {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_FIELD_UNSUPPORTED", "permissionMode is only supported for the Kimi adapter");
  }
  const slotModels: Partial<Record<ClaudeModelSlot, ModelProfile>> = {};
  if (input.modelMapping) {
    for (const slot of ["opus", "sonnet", "haiku", "fable", "subagent"] as const) {
      const profileId = input.modelMapping[slot];
      if (!profileId) continue;
      const slotModel = models.find((entry) => entry.id === profileId);
      if (!slotModel) {
        throw new CliConfigApplyError("CLI_CONFIG_APPLY_MODEL_NOT_FOUND", `Model profile not found for the ${slot} slot`);
      }
      slotModels[slot] = slotModel;
    }
  }
  const credential = isAgyNativeLogin
    ? null
    : input.credentialId
      ? repository.listCredentials(provider.id)
        .find((entry) => entry.status === "active" && entry.id === input.credentialId) ?? null
      : repository.getOldestActiveCredential(provider.id) ?? null;
  if (!credential && !isAgyNativeLogin) {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_CREDENTIAL_NOT_FOUND", "An active provider credential is required");
  }
  // The provider endpoint is validated up front even when routed, so an
  // unsafe target fails at apply time instead of on the first routed request
  // (the forwarder re-checks per request regardless).
  const providerEndpoint = endpointForAdapter(provider, input.adapter);
  if (!isAgyNativeLogin || providerEndpoint) {
    try {
      await assertResolvedPublicHttpsEndpoint(providerEndpoint, input.resolveHost, { allowPlaintextHttp: provider.allowPlaintextHttp, allowPrivateNetworks: provider.allowPrivateNetworks });
    } catch (error) {
      throw new CliConfigApplyError(
        "CLI_CONFIG_APPLY_ENDPOINT_UNSAFE",
        error instanceof Error ? error.message : "Provider endpoint is not a public HTTPS endpoint"
      );
    }
  }
  // Claude Code routing resolution:
  // - OpenAI-protocol providers can only reach Claude Code through the
  //   Gateway route, so the route is mandatory (route_required).
  // - Anthropic-protocol relays default to a direct apply, but an explicit
  //   routeThroughGateway routes them through the Gateway data plane instead:
  //   the request gets the retry/rectify layer, and the provider key stays
  //   in the vault instead of the CLI config. The explicit flag wins over
  //   the provider's endpoint shape (including a legacy explicit
  //   anthropicBaseUrl, which still resolves the upstream the Gateway calls).
  let routeMode: ApplyContext["routeMode"] = "direct";
  let routeToken: string | null = null;
  if (input.adapter === "claude") {
    const openaiOnly = !provider.anthropicBaseUrl && provider.apiFormat !== "anthropic";
    if (openaiOnly) routeMode = "route_required";
    if (input.routeThroughGateway === true) {
      const settings = new ClaudeRouteRepository(input.db, input.userId, input.masterKey).getSettings();
      if (!settings.enabled || !settings.token) {
        throw new CliConfigApplyError(
          "CLI_CONFIG_APPLY_ROUTE_DISABLED",
          "The Gateway Claude route is not enabled for this user"
        );
      }
      routeMode = "routed";
      routeToken = settings.token;
    }
  }
  const baseUrl = routeMode === "direct" ? providerEndpoint : gatewayLoopbackUrl();
  // The previous apply's injected context window, so switching providers can
  // strip exactly the managed value (and nothing the user set by hand).
  const previousPointer = new CliConfigAppliedProviderRepository(input.db, input.userId).get(input.adapter);
  const previousProvider = previousPointer
    ? repository.getProviderProfile(previousPointer.providerProfileId)
    : undefined;
  const previousModel = previousPointer?.modelProfileId
    ? repository.getModelProfile(previousPointer.modelProfileId)
    : undefined;
  const previousContextWindow = previousProvider
    ? claudeContextWindowTarget(endpointForAdapter(previousProvider, input.adapter), previousModel ?? null)
    : null;
  return {
    adapter: input.adapter,
    provider,
    model,
    activeModels: models,
    slotModels,
    reasoningEffort: input.reasoningEffort,
    permissionMode: input.permissionMode,
    credential,
    providerKey: normalizeProviderKey(provider.providerKey),
    providerEndpoint,
    baseUrl,
    routeMode,
    routeToken,
    previousContextWindow,
    codexWireApi: resolveCodexWireApi(input, provider),
    previousGrokCatalogKey: input.adapter === "grok" && previousProvider
      ? grokCatalogKey(normalizeProviderKey(previousProvider.providerKey))
      : null
  };
}

/** Resolves the Codex wire API: explicit input wins, else the profile's apiFormat decides. */
function resolveCodexWireApi(input: CliConfigApplyInput, provider: ProviderProfile): CodexWireApi {
  if (input.codexWireApi) return input.codexWireApi;
  // Only endpoints explicitly marked openai-responses speak the /responses
  // API. Everything else (Qwen, Moonshot AI, Ollama, generic chat-completions
  // relays) is chat only.
  return provider.apiFormat === "openai-responses" ? "responses" : "chat";
}

/**
 * Validates a planned Codex config against the installed Codex binary before
 * it is written. Only chat-wire plans are at risk (the "responses" value is
 * accepted by every known Codex version), so responses plans skip the probe.
 * Returns the unsupported outcome when the installed Codex provably rejects
 * the plan; null means "write it" (skipped or supported). Probe infrastructure
 * failures never block the apply.
 */
async function probeCodexWireApi(
  context: ApplyContext,
  planned: Array<{ target: ApplyTarget; serialized: string | null }>,
  input: Pick<CliConfigApplyInput, "codexConfigProbe">
): Promise<CodexConfigProbeOutcome | null> {
  if (context.adapter !== "codex" || context.codexWireApi !== "chat") return null;
  const config = planned.find((plan) => plan.target.role === "config");
  if (!config || config.serialized === null) return null;
  const probe: CodexConfigProbeFn = input.codexConfigProbe
    ?? ((toml) => probeCodexPlannedConfig({ plannedConfigToml: toml }));
  try {
    const outcome = await probe(config.serialized);
    return outcome.status === "unsupported" ? outcome : null;
  } catch {
    return null;
  }
}

function codexWireApiUnsupportedMessage(outcome: CodexConfigProbeOutcome): string {
  const version = outcome.codexVersion ? ` (installed: ${outcome.codexVersion})` : "";
  const detail = outcome.detail ? ` Codex reported: ${outcome.detail}` : "";
  return (
    `Codex${version} no longer supports wire_api = "chat"; writing this config would make ` +
    `every new Codex session exit immediately. Use a provider endpoint that implements the ` +
    `OpenAI /responses API, or install a Codex version that still supports chat completions.` +
    detail
  );
}

function planApplyDocuments(context: ApplyContext, plaintextSecret: string | null): ApplyDocumentPlan[] {
  const targets = applyTargets(context.adapter);
  return targets.map((target) => {
    const observed = readObservedConfig(target.targetPath);
    const doc = parseDocument(target.fileType, observed.content, target.targetPath);
    buildApplyDocument(context, target, doc, plaintextSecret);
    // An auth file whose last managed field was removed is deleted outright:
    // Codex reports an error for an empty auth.json but shows the login screen
    // when the file is missing.
    const serialized = target.role === "auth" && Object.keys(doc).length === 0
      ? null
      : serializeDocument(target.fileType, doc, observed.content);
    return { target, serialized };
  });
}

function planOperation(
  observed: { existed: boolean; content: string },
  serialized: string | null
): "create" | "update" | "delete" | "none" {
  if (serialized === null) return observed.existed ? "delete" : "none";
  if (!observed.existed) return "create";
  return observed.content === serialized ? "none" : "update";
}

function applyTargets(adapter: AdapterId): ApplyTarget[] {
  const main = cliConfigTargetPath({ adapter, scope: "global" });
  if (adapter === "codex") {
    return [
      { targetPath: main, fileType: "toml", role: "config" },
      { targetPath: path.join(globalConfigRoot("codex"), "auth.json"), fileType: "json", role: "auth" }
    ];
  }
  if (adapter === "mcode") {
    // Single YAML file. The auth tree under the same data directory is owned by
    // the CLI's own OAuth flow (`mcode login`) and is never written here.
    return [{ targetPath: main, fileType: "yaml", role: "config" }];
  }
  if (adapter === "pi") {
    // PI reads file-based providers from models.json; the startup model
    // selection lives in settings.json (managed keys only, every other user
    // setting is preserved). auth.json is self-managed by `pi /login` and is
    // never written by ForgeBadger.
    return [
      { targetPath: main, fileType: "json", role: "config" },
      { targetPath: path.join(globalConfigRoot("pi"), "settings.json"), fileType: "json", role: "settings" }
    ];
  }
  if (adapter === "grok") {
    // Single user-level TOML file. auth.json is owned by `grok login`.
    return [{ targetPath: main, fileType: "toml", role: "config" }];
  }
  if (adapter === "agy") {
    return [{ targetPath: main, fileType: "json", role: "config" }];
  }
  return [{
    targetPath: main,
    fileType: adapter === "claude" || adapter === "opencode" ? "json" : "toml",
    role: "config"
  }];
}

function buildApplyDocument(
  context: ApplyContext,
  target: ApplyTarget,
  doc: Record<string, unknown>,
  plaintextSecret: string | null
): void {
  if (context.adapter === "agy") {
    // Native Google subscription login: OAuth tokens stay in Antigravity CLI,
    // never in settings.json. Pin the default model when selected while
    // preserving every other user setting.
    if (context.model) {
      doc.model = context.model.modelId;
    }
    return;
  }
  const selectedModel = context.model;
  if (!selectedModel) {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_MODEL_NOT_FOUND", "Model profile not found for the provider");
  }
  const resolvedContext = { ...context, model: selectedModel };
  const secret = plaintextSecret ?? "__FORGEBADGER_APPLY_PREVIEW__";
  if (resolvedContext.adapter === "claude") {
    const env = record(doc.env);
    if (resolvedContext.baseUrl) env.ANTHROPIC_BASE_URL = resolvedContext.baseUrl;
    else delete env.ANTHROPIC_BASE_URL;
    // Routed applies carry the loopback route token; the provider key stays
    // in the Gateway vault and is injected per request by the forwarder.
    env.ANTHROPIC_AUTH_TOKEN = resolvedContext.routeToken ?? secret;
    // A stale ANTHROPIC_API_KEY left by a previous apply (or by hand) must not
    // shadow the freshly written token.
    delete env.ANTHROPIC_API_KEY;
    // Role mapping (official alias pinning): unset slots fall back to the
    // primary model — fill only, never overwriting explicit user values.
    const primary = resolvedContext.model;
    const opus = context.slotModels.opus ?? primary;
    const sonnet = context.slotModels.sonnet ?? primary;
    const haiku = context.slotModels.haiku ?? primary;
    env.ANTHROPIC_MODEL = primary.modelId;
    env.ANTHROPIC_DEFAULT_OPUS_MODEL = opus.modelId;
    env.ANTHROPIC_DEFAULT_SONNET_MODEL = sonnet.modelId;
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL = haiku.modelId;
    // ANTHROPIC_SMALL_FAST_MODEL is deprecated upstream in favor of
    // ANTHROPIC_DEFAULT_HAIKU_MODEL; remove it instead of writing it.
    delete env.ANTHROPIC_SMALL_FAST_MODEL;
    // Display names shown in the /model picker (official *_MODEL_NAME keys).
    env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME = opus.name;
    env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME = sonnet.name;
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME = haiku.name;
    // Optional slots are managed keys: written when selected, removed otherwise.
    writeOptionalClaudeSlot(env, "FABLE", context.slotModels.fable);
    if (context.slotModels.subagent) env.CLAUDE_CODE_SUBAGENT_MODEL = context.slotModels.subagent.modelId;
    else delete env.CLAUDE_CODE_SUBAGENT_MODEL;
    const timeout = claudeTimeout(context.provider.providerKey);
    if (timeout) env.API_TIMEOUT_MS = timeout;
    else delete env.API_TIMEOUT_MS;
    applyClaudeContextWindow(env, primary, context.previousContextWindow);
    doc.env = env;
    return;
  }
  if (context.adapter === "codex") {
    if (target.role === "auth") {
      // Codex 0.149+ layout: third-party credentials live in
      // model_providers.<id>.experimental_bearer_token, not in auth.json.
      // Remove the legacy OPENAI_API_KEY slot but preserve other auth material
      // (e.g. ChatGPT login tokens); the planner deletes an emptied file.
      delete doc.OPENAI_API_KEY;
      return;
    }
    if (!context.baseUrl) {
      throw new CliConfigApplyError("CLI_CONFIG_APPLY_ENDPOINT_UNSAFE", "Codex providers require a base URL");
    }
    doc.model = selectedModel.modelId;
    doc.model_provider = context.providerKey;
    // Third-party models may not recognize Codex's reasoning effort values
    // (e.g. Qwen only accepts "xhigh"/"medium"/"low"). Only write the field
    // for models Codex natively supports reasoning on; otherwise remove it
    // so the provider uses its own default.
    if (context.reasoningEffort && codexNativeReasoningModel(selectedModel.modelId)) {
      doc.model_reasoning_effort = context.reasoningEffort;
    } else {
      delete doc.model_reasoning_effort;
    }
    const providers = record(doc.model_providers);
    providers[context.providerKey] = {
      name: context.provider.name,
      base_url: context.baseUrl,
      wire_api: context.codexWireApi,
      experimental_bearer_token: secret
    };
    doc.model_providers = providers;
    return;
  }
  if (context.adapter === "opencode") {
    const providers = record(doc.provider);
    const options: Record<string, unknown> = { apiKey: secret };
    if (context.baseUrl) options.baseURL = context.baseUrl;
    const existing = record(providers[context.providerKey]);
    // Additive semantics: upsert the provider entry with every
    // active model of the provider, merging into models already present from
    // earlier applies. The top-level "model" key is user-owned and is never
    // touched — model selection happens inside OpenCode.
    const models = record(existing.models);
    for (const activeModel of context.activeModels) {
      const current = record(models[activeModel.modelId]);
      const next: Record<string, unknown> = { ...current, name: activeModel.name };
      // OpenCode validates limit strictly: output is required next to context,
      // and a context-only limit makes the whole config invalid (the CLI exits
      // on startup). We only know the context window, so never write limit —
      // and drop the context-only shape left behind by earlier applies while
      // keeping user-owned fields such as attachment.
      const limit = record(next.limit);
      if (typeof limit.context === "number" && typeof limit.output !== "number") delete next.limit;
      models[activeModel.modelId] = next;
    }
    providers[context.providerKey] = {
      npm: context.provider.opencodeNpm ?? openCodePackage(context.provider.apiFormat),
      name: context.provider.name,
      options,
      models
    };
    doc.provider = providers;
    return;
  }
  if (context.adapter === "pi") {
    if (target.role === "settings") {
      // Managed startup selection only: PI pairs a bare model id with the
      // provider key (settings.md: defaultProvider + defaultModel). Every
      // other user setting (theme, keybindings, ...) survives the
      // parse/mutate/serialize cycle untouched.
      doc.defaultProvider = context.providerKey;
      doc.defaultModel = selectedModel.modelId;
      return;
    }
    if (!context.baseUrl) {
      throw new CliConfigApplyError("CLI_CONFIG_APPLY_ENDPOINT_UNSAFE", "PI providers require a base URL");
    }
    const providers = record(doc.providers);
    const existing = record(providers[context.providerKey]);
    const existingModels = Array.isArray(existing.models) ? existing.models : [];
    // Whole-provider upsert (D4): baseUrl/api/apiKey/models are managed.
    // Per-model `reasoning` is capability-driven: the profile's "reasoning"
    // capability enables PI's extended thinking — without the flag the TUI
    // hides every thinking control and the model never thinks. Startup level
    // then falls back to pi's built-in "medium", so thinking is on by default
    // and adjustable via /thinking. A hand-set `reasoning: true` on an
    // existing entry is preserved even when the profile lacks the capability.
    // Per-model `input` is capability-driven the same way: the profile's
    // "vision" capability writes `input: ["text", "image"]` — PI gates every
    // image block (clipboard paste, the read tool, provider encoders) on
    // model.input.includes("image"), so without the entry the model is
    // text-only even when the relay accepts vision requests. A hand-set
    // image input survives even when the profile lacks the capability
    // (monotonic, like reasoning). When the entry is (re)written the array is
    // normalized to exactly ["text", "image"]; PI's input vocabulary is just
    // these two values, so no user-set modality is ever lost.
    // `thinkingLevelMap` is mostly user-managed, except that reasoning
    // models on openai-completions relays gain an additive `xhigh: "xhigh"`
    // entry (PI's TUI hides xhigh/max unless the map explicitly defines
    // them; generic openai-completions relays receive
    // `reasoning_effort: <mapped value>` verbatim). Existing map entries —
    // and any other per-model user tuning (maxTokens, ...) — are preserved
    // additively.
    const api = piApiName(context.provider.apiFormat);
    const models = context.activeModels.map((activeModel) => {
      const current = record(existingModels.find((entry) => record(entry).id === activeModel.modelId));
      const next: Record<string, unknown> = { ...current, id: activeModel.modelId, name: activeModel.name };
      next.reasoning = activeModel.capabilities.includes("reasoning") || current.reasoning === true;
      const currentInput = Array.isArray(current.input)
        ? current.input.filter((value): value is string => typeof value === "string")
        : [];
      if (activeModel.capabilities.includes("vision") || currentInput.includes("image")) {
        next.input = ["text", "image"];
      }
      if (next.reasoning === true && api === "openai-completions") {
        const currentMap = record(current.thinkingLevelMap);
        if (currentMap.xhigh === undefined) {
          next.thinkingLevelMap = { ...currentMap, xhigh: "xhigh" };
        }
      }
      next.contextWindow = activeModel.contextWindow && activeModel.contextWindow > 0
        ? activeModel.contextWindow
        : typeof current.contextWindow === "number" && current.contextWindow > 0
          ? current.contextWindow
          : piDefaultContextWindow;
      return next;
    });
    providers[context.providerKey] = {
      ...existing,
      baseUrl: context.baseUrl,
      api,
      apiKey: secret,
      models
    };
    doc.providers = providers;
    return;
  }
  if (context.adapter === "mcode") {
    if (!context.baseUrl) {
      throw new CliConfigApplyError("CLI_CONFIG_APPLY_ENDPOINT_UNSAFE", "MiniMax Code providers require a base URL");
    }
    // MiniMax Code keeps third-party endpoints under `custom_provider`;
    // `provider` is its bundled inference registry and `minimax_api` /
    // `minimax_oauth` are reserved for the official service. Both are left
    // untouched. Writing to the wrong key is not an error upstream — the entry
    // is silently skipped, so the config would look applied while the CLI kept
    // talking to the previous provider.
    const all = record(doc.custom_provider);
    const existing = record(all[context.providerKey]);
    const options: Record<string, unknown> = { ...record(existing.options) };
    options.apiKey = secret;
    options.baseURL = context.baseUrl;
    options.authMode = "api-key";
    const models = record(existing.models);
    for (const activeModel of context.activeModels) {
      const current = record(models[activeModel.modelId]);
      // `limit` is only written by the CLI when --context-limit/--output-limit
      // are passed, and an absent limit silently falls back to 200000/16384.
      // ForgeBadger knows the real window, so always write it.
      models[activeModel.modelId] = {
        ...current,
        name: activeModel.name,
        limit: {
          context: activeModel.contextWindow && activeModel.contextWindow > 0
            ? activeModel.contextWindow
            : mcodeDefaultContextWindow,
          output: mcodeDefaultOutputTokens
        },
        reasoning: activeModel.capabilities.includes("reasoning")
      };
    }
    all[context.providerKey] = {
      ...existing,
      name: context.provider.name,
      kind: "custom",
      enabled: true,
      api: mcodeApiName(context.provider.apiFormat),
      options,
      models
    };
    doc.custom_provider = all;
    // Custom providers are referenced with an explicit `custom_provider:`
    // prefix; the bare `<provider>/<model>` form only resolves inside the
    // bundled registry.
    doc.defaultModel = `custom_provider:${context.providerKey}/${selectedModel.modelId}`;
    return;
  }
  if (context.adapter === "grok") {
    applyGrokModel(doc, resolvedContext, secret);
    return;
  }
  const providers = record(doc.providers);
  const existingProvider = record(providers[context.providerKey]);
  const definition: Record<string, unknown> = {
    ...existingProvider,
    type: kimiProviderType(context.provider.apiFormat, context.baseUrl),
    api_key: secret
  };
  // A managed plaintext credential replaces alternative auth declarations;
  // user-owned custom_headers and other provider options remain intact.
  delete definition.api_key_env;
  delete definition.oauth;
  if (context.baseUrl) definition.base_url = context.baseUrl;
  else delete definition.base_url;
  providers[context.providerKey] = definition;
  // Merge-style upsert (matching the opencode/PI branches): every active
  // model of the provider becomes an alias the Kimi Code /model picker can
  // switch to. Managed keys are provider/model/display_name/max_context_size,
  // the capability projection, and the per-model thinking effort fields; any
  // other hand-written key on the alias entry survives the ...current spread.
  const models = record(doc.models);
  for (const activeModel of context.activeModels) {
    const alias = `${context.providerKey}/${activeModel.modelId}`;
    const current = record(models[alias]);
    const next: Record<string, unknown> = {
      ...current,
      provider: context.providerKey,
      model: activeModel.modelId,
      display_name: activeModel.name
    };
    // Profile value wins; then the entry's own positive value (Kimi
    // hard-errors on a custom model without one); then the 256k floor.
    next.max_context_size = activeModel.contextWindow && activeModel.contextWindow > 0
      ? activeModel.contextWindow
      : typeof current.max_context_size === "number" && current.max_context_size > 0
        ? current.max_context_size
        : kimiDefaultMaxContextSize;
    // capabilities = existing ∪ projection: hand-written tags are never
    // removed, and an empty projection leaves the entry untouched.
    const projected = projectedKimiCapabilities(activeModel.capabilities);
    if (projected.length > 0) {
      const base = Array.isArray(current.capabilities)
        ? current.capabilities.filter((value): value is string => typeof value === "string")
        : [];
      next.capabilities = [...base, ...projected.filter((value) => !base.includes(value))];
    }
    // support_efforts / default_effort are managed keys: written when the
    // profile declares them, removed otherwise so a re-apply never pins a
    // stale effort.
    if (activeModel.supportEfforts.length > 0) next.support_efforts = activeModel.supportEfforts;
    else delete next.support_efforts;
    if (activeModel.defaultEffort) next.default_effort = activeModel.defaultEffort;
    else delete next.default_effort;
    models[alias] = next;
  }
  doc.providers = providers;
  doc.models = models;
  doc.default_model = `${context.providerKey}/${selectedModel.modelId}`;
  if (context.permissionMode) doc.default_permission_mode = context.permissionMode;
}

/**
 * Writes or removes an optional Claude alias slot (model id + display name).
 * These are managed keys: an unset slot must not leave stale values behind
 * from a previous apply.
 */
function writeOptionalClaudeSlot(
  env: Record<string, unknown>,
  role: "FABLE",
  model: ModelProfile | undefined
): void {
  const modelKey = `ANTHROPIC_DEFAULT_${role}_MODEL`;
  const nameKey = `ANTHROPIC_DEFAULT_${role}_MODEL_NAME`;
  if (model) {
    env[modelKey] = model.modelId;
    env[nameKey] = model.name;
    return;
  }
  delete env[modelKey];
  delete env[nameKey];
}

/**
 * Context-window handling for Claude Code applies. Only an explicit context
 * window on the model profile is injected, and only as
 * CLAUDE_CODE_MAX_CONTEXT_TOKENS (never CLAUDE_CODE_AUTO_COMPACT_WINDOW —
 * Claude Code already triggers auto-compaction at a percentage of the window,
 * so capping it would waste usable context). Fill-only: an explicit user
 * value is never overwritten. Values injected by earlier versions (the 256k
 * Kimi default, the 512k MiniMax floor, or the pointer-recorded value) are
 * stripped so upgrading uninstalls ForgeBadger-managed leftovers.
 */
function applyClaudeContextWindow(
  env: Record<string, unknown>,
  model: ModelProfile,
  previousContextWindow: number | null
): void {
  // Claude Code knows the window of catalog-prefixed ids; only third-party
  // ids need the correction.
  const target = model.modelId.toLowerCase().startsWith("claude-")
    ? null
    : model.contextWindow && model.contextWindow > 0
      ? model.contextWindow
      : null;
  const managed = new Set<string>([kimiCodingContextTokens, String(minimaxAnthropicContextTokens)]);
  if (previousContextWindow !== null) managed.add(String(previousContextWindow));
  // Remove legacy managed values before filling the new MAX. AUTO has no
  // replacement, even when the old and new model windows are identical.
  for (const key of ["CLAUDE_CODE_MAX_CONTEXT_TOKENS", "CLAUDE_CODE_AUTO_COMPACT_WINDOW"] as const) {
    const value = env[key];
    if (typeof value === "string" && managed.has(value)) delete env[key];
  }
  if (target !== null) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS ??= String(target);
}

/**
 * Codex only sends `model_reasoning_effort` to models it natively recognizes
 * as reasoning-capable (gpt-5, o3, o4-mini, codex-*). Third-party models may
 * have their own effort vocabularies (e.g. Qwen uses "xhigh"/"medium"/"low")
 * and will reject unsupported values with a 400 error.
 */
function codexNativeReasoningModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return lower.startsWith("gpt-5")
    || lower.startsWith("o3")
    || lower.startsWith("o4-mini")
    || lower.startsWith("codex-");
}

/** The value a legacy apply injected for this provider/model, so it can be stripped on switch. */
function claudeContextWindowTarget(baseUrl: string | null, model: ModelProfile | null): number | null {
  // Claude Code ignores the overrides for catalog-prefixed ids.
  if (model && model.modelId.toLowerCase().startsWith("claude-")) return null;
  if (model?.contextWindow && model.contextWindow > 0) return model.contextWindow;
  if (isKimiCodingEndpoint(baseUrl)) return Number(kimiCodingContextTokens);
  if (isMiniMaxAnthropicEndpoint(baseUrl)) return minimaxAnthropicContextTokens;
  return null;
}

function isKimiCodingEndpoint(baseUrl: string | null): boolean {
  if (!baseUrl) return false;
  try {
    const url = new URL(baseUrl);
    return url.hostname.toLowerCase() === "api.kimi.com" && url.pathname.startsWith("/coding");
  } catch {
    return false;
  }
}

function isMiniMaxAnthropicEndpoint(baseUrl: string | null): boolean {
  if (!baseUrl) return false;
  try {
    const url = new URL(baseUrl);
    const host = url.hostname.toLowerCase();
    return (host === "api.minimaxi.com" || host === "api.minimax.io")
      && url.pathname.startsWith("/anthropic");
  } catch {
    return false;
  }
}

function parseDocument(fileType: "json" | "toml" | "yaml", content: string, targetPath: string): Record<string, unknown> {
  if (!content.trim()) return {};
  try {
    if (fileType === "yaml") {
      // Comment-preserving handle; the plain root is what callers mutate.
      return loadYamlConfig(content).root;
    }
    const value = fileType === "json" ? JSON.parse(content) as unknown : parseToml(content);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid root");
    return value as Record<string, unknown>;
  } catch {
    throw new CliConfigApplyError("CLI_CONFIG_INVALID", `Existing CLI config is not valid ${fileType.toUpperCase()}: ${targetPath}`);
  }
}

function serializeDocument(
  fileType: "json" | "toml" | "yaml",
  doc: Record<string, unknown>,
  originalContent?: string
): string {
  if (fileType === "yaml") {
    return serializeYamlPreservingComments(originalContent ?? "", doc);
  }
  return fileType === "json"
    ? `${JSON.stringify(doc, null, 2)}\n`
    : `${stringifyToml(doc as never).trimEnd()}\n`;
}

/**
 * MiniMax Code preserves comments and unknown top-level keys in its
 * config.yaml, so a full re-serialize would drop whatever it deliberately
 * kept. See cli-config-yaml for the replay strategy.
 */
function serializeYamlPreservingComments(originalContent: string, doc: Record<string, unknown>): string {
  return replayYamlOntoOriginal(originalContent, doc);
}

/** Masks credential values so previews never surface plaintext secrets. */
export function maskSecrets(fileType: "json" | "toml" | "yaml", content: string): string {
  const doc = parseDocument(fileType, content, "");
  maskSecretsDeep(doc);
  return serializeDocument(fileType, doc, content);
}

function maskSecretsDeep(value: Record<string, unknown>): void {
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.replace(/[^a-z0-9]/giu, "").toLowerCase();
    // Cover provider custom_headers as well as api_key / auth_token and other
    // credential-shaped fields before any current or proposed file is previewed.
    if ((normalized === "apikey" || normalized.endsWith("apikey") || normalized.endsWith("token")
      || normalized === "authorization" || normalized === "proxyauthorization" || normalized === "cookie")
      && typeof child === "string" && child.length > 0) {
      value[key] = "[redacted]";
      continue;
    }
    if (child && typeof child === "object" && !Array.isArray(child)) {
      maskSecretsDeep(child as Record<string, unknown>);
    }
  }
}

function diffDocuments(fileType: "json" | "toml" | "yaml", currentContent: string, proposedContent: string): string[] {
  const current = flattenDocument(parseDocument(fileType, currentContent, ""));
  const proposed = flattenDocument(parseDocument(fileType, proposedContent, ""));
  const changed = new Set<string>();
  for (const key of Object.keys(proposed)) {
    if (!(key in current) || current[key] !== proposed[key]) changed.add(key);
  }
  for (const key of Object.keys(current)) {
    if (!(key in proposed)) changed.add(key);
  }
  return [...changed].sort();
}

function flattenDocument(doc: Record<string, unknown>, prefix = ""): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(doc)) {
    const pathKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(flat, flattenDocument(value as Record<string, unknown>, pathKey));
    } else {
      flat[pathKey] = JSON.stringify(value) ?? "undefined";
    }
  }
  return flat;
}

function writeApplyBackup(
  adapter: AdapterId,
  files: Array<{ targetPath: string; existed: boolean; content: string }>,
  masterKey: string
): string {
  const dir = backupDir(adapter);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const backupId = `${new Date().toISOString().replace(/[:.]/gu, "-")}.json.enc`;
  const payload = JSON.stringify({ adapter, createdAt: new Date().toISOString(), files });
  const encrypted = encryptSecret(payload, { key: masterKey });
  const backupPath = path.join(dir, backupId);
  writeFileSync(backupPath, JSON.stringify(encrypted), { mode: 0o600, flag: "w" });
  chmodSync(backupPath, 0o600);
  fsyncFile(backupPath);
  return backupId;
}

function backupDir(adapter: AdapterId): string {
  return path.join(stateDir(), "backups", "cli-config", adapter);
}

function latestBackupId(dir: string): string | undefined {
  let entries: string[];
  try {
    entries = readdirSync(dir).filter((name) => name.endsWith(".json.enc"));
  } catch {
    return undefined;
  }
  return entries.sort().at(-1);
}

function stateDir(): string {
  if (process.env.NODE_TEST_CONTEXT) return path.join(tmpdir(), `forgebadger-test-${process.pid}`);
  return path.resolve(expandUserPath(
    process.env.FORGEBADGER_STATE_DIR ?? path.join(homedir(), ".forgebadger")
  ));
}

async function withInProcessLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = inProcessLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const chain = previous.then(() => current);
  inProcessLocks.set(key, chain);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (inProcessLocks.get(key) === chain) inProcessLocks.delete(key);
  }
}

/**
 * MiniMax Code API format names (verified against @minimax-ai/code 0.4.12:
 * the provider registry `api` field, and the URL/header construction it drives).
 * `google` has no counterpart and is rejected by the capability matrix, so it
 * falls back to the Anthropic Messages shape rather than writing a value the
 * CLI cannot use.
 */
function mcodeApiName(apiFormat: ProviderApiFormat): "anthropic-messages" | "openai-responses" | "openai-completions" {
  if (apiFormat === "openai-responses") return "openai-responses";
  if (apiFormat === "openai-compatible") return "openai-completions";
  return "anthropic-messages";
}

/** MiniMax Code's own fallback for a custom model with no declared limit. */
const mcodeDefaultContextWindow = 200_000;
const mcodeDefaultOutputTokens = 16_384;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function normalizeProviderKey(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "") || "provider";
}

/**
 * Grok `[model.<key>]` catalog key. Normalized provider keys are usually
 * already bare TOML keys; a key that starts with a digit is prefixed so
 * smol-toml does not have to quote it.
 */
function grokCatalogKey(providerKey: string): string {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/u.test(providerKey) ? providerKey : `fb-${providerKey}`;
}

function grokApiBackend(apiFormat: ProviderApiFormat): "chat_completions" | "responses" | "messages" {
  if (apiFormat === "openai-responses") return "responses";
  if (apiFormat === "anthropic") return "messages";
  if (apiFormat === "openai-compatible") return "chat_completions";
  throw new CliConfigApplyError(
    "CLI_CONFIG_APPLY_FIELD_UNSUPPORTED",
    "Grok config.toml has no API backend for the google protocol; supported backends are chat_completions, responses, and messages"
  );
}

/**
 * Writes one managed `[model.<key>]` block and points `[models].default` at
 * it. Every other table (`[ui]`, user `[model.*]`, `[mcp_servers]`) is left
 * in place. Switching providers deletes only the previous managed key.
 */
function applyGrokModel(
  doc: Record<string, unknown>,
  context: ApplyContext & { model: ModelProfile },
  secret: string
): void {
  if (!context.baseUrl) {
    throw new CliConfigApplyError("CLI_CONFIG_APPLY_ENDPOINT_UNSAFE", "Grok providers require a base URL");
  }
  const backend = grokApiBackend(context.provider.apiFormat);
  const key = grokCatalogKey(context.providerKey);
  const models = record(doc.model);
  if (context.previousGrokCatalogKey && context.previousGrokCatalogKey !== key) {
    delete models[context.previousGrokCatalogKey];
  }
  const existing = record(models[key]);
  const next: Record<string, unknown> = {
    ...existing,
    model: context.model.modelId,
    base_url: context.baseUrl,
    name: context.model.name,
    api_backend: backend
  };
  if (context.model.contextWindow && context.model.contextWindow > 0) {
    next.context_window = context.model.contextWindow;
  }
  if (backend === "messages") {
    delete next.api_key;
    const headers = record(existing.extra_headers);
    headers["x-api-key"] = secret;
    headers["anthropic-version"] = "2023-06-01";
    next.extra_headers = headers;
  } else {
    next.api_key = secret;
    const headers = record(existing.extra_headers);
    delete headers["x-api-key"];
    delete headers["anthropic-version"];
    if (Object.keys(headers).length === 0) delete next.extra_headers;
    else next.extra_headers = headers;
  }
  models[key] = next;
  doc.model = models;
  const defaults = record(doc.models);
  defaults.default = key;
  doc.models = defaults;
}

export function endpointForAdapter(provider: ProviderProfile, adapter: AdapterId): string | null {
  if (adapter === "claude") {
    return provider.anthropicBaseUrl
      ?? (provider.apiFormat === "anthropic" ? provider.baseUrl : provider.openaiBaseUrl ?? provider.baseUrl);
  }
  if ((adapter === "opencode" || adapter === "kimi" || adapter === "pi" || adapter === "mcode" || adapter === "grok")
    && provider.apiFormat === "anthropic") {
    return provider.anthropicBaseUrl ?? provider.baseUrl;
  }
  return provider.openaiBaseUrl ?? provider.baseUrl;
}

/** Kimi Code provider types from the 2.4.x configuration schema. */
function kimiProviderType(apiFormat: ProviderProfile["apiFormat"], baseUrl: string | null): string {
  if (apiFormat === "anthropic") return "anthropic";
  if (apiFormat === "openai-responses") return "openai_responses";
  if (apiFormat === "google") return "google-genai";
  if (isMoonshotEndpoint(baseUrl)) return "kimi";
  return "openai";
}

function isMoonshotEndpoint(baseUrl: string | null): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "api.moonshot.ai" || host === "api.moonshot.cn" || host === "api.kimi.com";
  } catch {
    return false;
  }
}

/**
 * OpenCode provider package selection. `@ai-sdk/openai` routes OpenCode to
 * the OpenAI Responses API (/responses, `input`-shaped bodies) while
 * `@ai-sdk/openai-compatible` uses Chat Completions (/chat/completions).
 * Strict third-party gateways reject the Responses API's shorthand history
 * items (role/content messages, function_call, function_call_output), so
 * only endpoints explicitly marked openai-responses may take the native
 * package — everything OpenAI-flavored defaults to chat completions.
 */
function openCodePackage(apiFormat: ProviderProfile["apiFormat"]): string {
  if (apiFormat === "openai-responses") return "@ai-sdk/openai";
  if (apiFormat === "anthropic") return "@ai-sdk/anthropic";
  if (apiFormat === "google") return "@ai-sdk/google";
  return "@ai-sdk/openai-compatible";
}

/**
 * PI models.json `api` values for file-based providers (models.md):
 * anthropic→anthropic-messages, google→google-generative-ai,
 * openai-responses→the /responses API, chat completions→openai-completions.
 */
function piApiName(apiFormat: ProviderApiFormat): string {
  if (apiFormat === "anthropic") return "anthropic-messages";
  if (apiFormat === "google") return "google-generative-ai";
  if (apiFormat === "openai-responses") return "openai-responses";
  return "openai-completions";
}

/**
 * Read-only probe of PI's self-managed auth.json (`pi /login` credentials):
 * true when the provider key already has a credential there, in which case
 * it shadows the models.json apiKey this apply writes (resolution order:
 * auth.json > env > models.json). Never writes, never returns content.
 */
function piAuthHasProvider(providerKey: string): boolean {
  let raw: string;
  try {
    raw = readFileSync(path.join(globalConfigRoot("pi"), "auth.json"), "utf8");
  } catch {
    return false;
  }
  try {
    const doc: unknown = JSON.parse(raw);
    return doc !== null && typeof doc === "object" && !Array.isArray(doc)
      && Object.hasOwn(doc, providerKey);
  } catch {
    return false;
  }
}

function claudeTimeout(providerKey: string): string | undefined {
  const normalized = normalizeProviderKey(providerKey);
  if (normalized === "anthropic") return undefined;
  return normalized === "zai" ? "3000000" : "600000";
}
