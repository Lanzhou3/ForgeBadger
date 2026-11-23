import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

import type { AdapterId } from "./adapter-discovery.js";
import { atomicWriteConfig } from "./cli-config-fs.js";
import { globalConfigRoot } from "./cli-config-target.js";
import { maskSecrets } from "./cli-config-apply.js";
import { loadYamlConfig, serializeYamlPreservingComments } from "./cli-config-yaml.js";
import {
  findCliConfigField,
  listCliConfigFields,
  validateCliConfigFieldValue
} from "./cli-config-fields.js";

export interface CliConfigFileEntry {
  relativePath: string;
  fileType: string;
  exists: boolean;
  sizeBytes: number;
  /** File content with credential values masked; omitted when unreadable or too large. */
  content?: string;
}

export interface CliProviderEntry {
  id: string;
  name: string;
  protocol: string;
  baseUrl: string;
  hasApiKey: boolean;
  envKey?: string | undefined;
  isActive: boolean;
}

export interface CliModelEntry {
  alias: string;
  provider: string;
  modelId: string;
}

export interface CliConfigSnapshot {
  adapter: AdapterId;
  configRoot: string;
  configFile: string;
  files: CliConfigFileEntry[];
  providers: CliProviderEntry[];
  models: CliModelEntry[];
  defaultModel: string;
}

export interface CliProviderInput {
  name?: string | undefined;
  protocol?: string | undefined;
  baseUrl?: string | undefined;
  envKey?: string | undefined;
}

const maxConfigFileBytes = 128 * 1024;
const maxConfigWriteBytes = 128 * 1024;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
const aliasPattern = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$/u;

interface CliConfigMeta {
  mainFile: string;
  editableFiles: string[];
  fileType: "json" | "toml" | "yaml";
  configRoot: () => string;
}

const cliConfigMeta: Record<AdapterId, CliConfigMeta> = {
  claude: {
    mainFile: "settings.json",
    editableFiles: ["settings.json"],
    fileType: "json",
    configRoot: () => globalConfigRoot("claude")
  },
  opencode: {
    mainFile: "opencode.json",
    editableFiles: ["opencode.json", "opencode.jsonc", "AGENTS.md"],
    fileType: "json",
    configRoot: () => globalConfigRoot("opencode")
  },
  codex: {
    mainFile: "config.toml",
    editableFiles: ["config.toml", "AGENTS.md"],
    fileType: "toml",
    configRoot: () => globalConfigRoot("codex")
  },
  kimi: {
    mainFile: "config.toml",
    editableFiles: ["config.toml", "mcp.json", "AGENTS.md"],
    fileType: "toml",
    configRoot: () => globalConfigRoot("kimi")
  },
  pi: {
    mainFile: "models.json",
    // auth.json is read-only from this surface (owned by pi /login, OAuth
    // tokens inside); settings.json carries the startup model defaults.
    editableFiles: ["models.json", "settings.json"],
    fileType: "json",
    configRoot: () => globalConfigRoot("pi")
  },
  mcode: {
    mainFile: "config.yaml",
    // Only config.yaml is managed. `auth.json` / `auth-state.json` /
    // `auth.lock` belong to the CLI's own OAuth flow, and `agents/.builtin`,
    // `sessions/`, `plugins/` are its runtime state.
    editableFiles: ["config.yaml"],
    fileType: "yaml",
    configRoot: () => globalConfigRoot("mcode")
  },
  grok: {
    mainFile: "config.toml",
    // auth.json and mcp_credentials.json belong to `grok login`. sessions/,
    // plugins/, and skills/ are runtime state and are not edited here.
    editableFiles: ["config.toml"],
    fileType: "toml",
    configRoot: () => globalConfigRoot("grok")
  },
  agy: {
    mainFile: "settings.json",
    editableFiles: ["settings.json"],
    fileType: "json",
    configRoot: () => globalConfigRoot("agy")
  }
};

export function listCliConfigAdapters(): Array<{ adapter: AdapterId; configFile: string }> {
  return (Object.keys(cliConfigMeta) as AdapterId[]).map((adapter) => ({
    adapter,
    configFile: cliConfigMeta[adapter].mainFile
  }));
}

export async function readCliConfig(adapter: AdapterId): Promise<CliConfigSnapshot> {
  const meta = cliConfigMeta[adapter];
  const root = meta.configRoot();
  const files = await Promise.all(
    meta.editableFiles.map((relativePath) => readConfigFile(root, relativePath))
  );
  const parsed = await parseMainConfig(adapter);

  return {
    adapter,
    configRoot: root,
    configFile: meta.mainFile,
    files,
    providers: parsed.providers,
    models: parsed.models,
    defaultModel: parsed.defaultModel
  };
}

export async function readCliConfigFile(
  adapter: AdapterId,
  relativePath: string
): Promise<CliConfigFileEntry> {
  assertEditableFile(adapter, relativePath);
  const entry = await readConfigFile(cliConfigMeta[adapter].configRoot(), relativePath);
  // Single-file reads include the content (secrets masked); snapshot listings
  // omit it to keep list payloads small and avoid accidental secret exposure.
  if (!entry.exists || entry.content !== undefined || entry.sizeBytes === 0) {
    return entry;
  }
  const raw = await readFileIfExists(cliConfigMeta[adapter].configRoot(), relativePath);
  if (raw === undefined) return entry;
  let content = raw;
  const fileType = entry.fileType;
  if (fileType === "json" || fileType === "toml") {
    try {
      content = maskSecrets(fileType, raw);
    } catch {
      // Malformed config: withhold content rather than leak a secret in an
      // unparseable payload.
      return entry;
    }
  }
  return { ...entry, content };
}

export async function writeCliConfigFile(
  adapter: AdapterId,
  relativePath: string,
  content: string
): Promise<CliConfigSnapshot> {
  assertEditableFile(adapter, relativePath);
  assertWriteSize(content);
  const root = cliConfigMeta[adapter].configRoot();
  await writeConfigFile(root, relativePath, content);
  return readCliConfig(adapter);
}

export async function upsertCliProvider(
  adapter: AdapterId,
  providerId: string,
  input: CliProviderInput
): Promise<CliConfigSnapshot> {
  assertValidId(providerId, "provider id");
  switch (adapter) {
    case "claude":
      return mutateClaudeConfig((doc) => {
        if (providerId !== "anthropic") {
          throw new Error("Claude Code settings support a single Anthropic endpoint");
        }
        const env = ensureRecord(doc, "env");
        if (input.baseUrl !== undefined) env.ANTHROPIC_BASE_URL = input.baseUrl;
      });
    case "opencode":
      return mutateOpenCodeConfig((doc) => {
        const providers = ensureRecord(doc, "provider");
        const existing = asRecord(providers[providerId]);
        const existingOptions = asRecord(existing?.options);
        const options: Record<string, unknown> = { ...existingOptions };
        if (input.baseUrl !== undefined) options.baseURL = input.baseUrl;
        providers[providerId] = {
          ...existing,
          npm: input.protocol ?? existing?.npm ?? "@ai-sdk/openai-compatible",
          name: input.name ?? existing?.name ?? providerId,
          options
        };
      });
    case "codex":
      return mutateCodexConfig((doc) => {
        const providers = ensureRecord(doc, "model_providers");
        const existing = asRecord(providers[providerId]);
        providers[providerId] = {
          ...existing,
          name: input.name ?? existing?.name ?? providerId,
          base_url: input.baseUrl ?? existing?.base_url ?? "",
          env_key: input.envKey ?? existing?.env_key ?? "",
          wire_api: input.protocol ?? existing?.wire_api ?? "chat"
        };
      });
    case "kimi":
      return mutateKimiConfig((doc) => {
        const providers = ensureRecord(doc, "providers");
        const existing = asRecord(providers[providerId]);
        const next: Record<string, unknown> = {
          ...existing,
          type: input.protocol ?? existing?.type ?? "kimi"
        };
        if (input.baseUrl !== undefined) next.base_url = input.baseUrl;
        providers[providerId] = next;
      });
    case "pi":
      return mutateMainConfig("pi", (doc) => {
        const providers = ensureRecord(doc, "providers");
        const existing = asRecord(providers[providerId]);
        const next: Record<string, unknown> = { ...existing };
        if (input.name !== undefined) next.name = input.name;
        if (input.baseUrl !== undefined) next.baseUrl = input.baseUrl;
        if (input.protocol !== undefined) {
          const api = piApiNameForProtocol(input.protocol);
          if (api === undefined) {
            throw new Error(
              `PI models.json has no file-based API for the '${input.protocol}' protocol; PI supports Anthropic Messages, OpenAI Responses, OpenAI Chat Completions, and Gemini providers`
            );
          }
          next.api = api;
        }
        providers[providerId] = next;
      });
    case "mcode":
      return mutateMcodeConfig((doc) => {
        const providers = ensureRecord(doc, "custom_provider");
        const existing = asRecord(providers[providerId]);
        const options: Record<string, unknown> = { ...asRecord(existing?.options) };
        if (input.baseUrl !== undefined) options.baseURL = input.baseUrl;
        if (input.envKey !== undefined) options.apiKey = input.envKey;
        options.authMode = "api-key";
        const models = { ...asRecord(existing?.models) };
        providers[providerId] = {
          ...existing,
          name: input.name ?? providerId,
          kind: "custom",
          enabled: true,
          api: mcodeApiNameForProtocol(input.protocol),
          options,
          models
        };
      });
    case "grok":
      return mutateMainConfig("grok", (doc) => {
        const models = ensureRecord(doc, "model");
        const existing = asRecord(models[providerId]);
        const next: Record<string, unknown> = { ...existing };
        if (input.name !== undefined) next.name = input.name;
        if (input.baseUrl !== undefined) next.base_url = input.baseUrl;
        if (input.protocol !== undefined) {
          next.api_backend = grokApiBackendForProtocol(input.protocol);
        }
        models[providerId] = next;
      });
    case "agy":
      throw new Error("Antigravity CLI uses native Google account models and does not manage third-party providers in settings.json");
  }
}

export async function removeCliProvider(adapter: AdapterId, providerId: string): Promise<CliConfigSnapshot> {
  assertValidId(providerId, "provider id");
  switch (adapter) {
    case "claude":
      return mutateClaudeConfig((doc) => {
        const env = asRecord(doc.env);
        if (!env) return;
        delete env.ANTHROPIC_BASE_URL;
        delete env.ANTHROPIC_AUTH_TOKEN;
      });
    case "opencode":
      return mutateOpenCodeConfig((doc) => {
        const providers = asRecord(doc.provider);
        if (!providers) return;
        delete providers[providerId];
        if (typeof doc.model === "string" && doc.model.startsWith(`${providerId}/`)) {
          delete doc.model;
        }
      });
    case "codex":
      return mutateCodexConfig((doc) => {
        const providers = asRecord(doc.model_providers);
        if (!providers) return;
        delete providers[providerId];
        if (doc.model_provider === providerId) {
          delete doc.model_provider;
        }
      });
    case "kimi":
      return mutateKimiConfig((doc) => {
        const providers = asRecord(doc.providers);
        if (!providers) return;
        delete providers[providerId];
        const models = asRecord(doc.models);
        const removedAliases: string[] = [];
        if (models) {
          for (const [alias, entry] of Object.entries(models)) {
            if (asRecord(entry)?.provider === providerId) {
              delete models[alias];
              removedAliases.push(alias);
            }
          }
        }
        if (typeof doc.default_model === "string" && removedAliases.includes(doc.default_model)) {
          delete doc.default_model;
        }
      });
    case "pi":
      return removePiProvider(providerId);
    case "mcode":
      return mutateMcodeConfig((doc) => {
        const providers = asRecord(doc.custom_provider);
        if (!providers) return;
        delete providers[providerId];
        if (typeof doc.defaultModel === "string"
          && doc.defaultModel.startsWith(`custom_provider:${providerId}/`)) {
          delete doc.defaultModel;
        }
      });
    case "grok":
      return mutateMainConfig("grok", (doc) => {
        const models = asRecord(doc.model);
        if (models) delete models[providerId];
        const defaults = asRecord(doc.models);
        if (defaults?.default === providerId) delete defaults.default;
      });
    case "agy":
      throw new Error("Antigravity CLI uses native Google account models and does not manage third-party providers in settings.json");
  }
}

export async function upsertCliModel(
  adapter: AdapterId,
  alias: string,
  input: { provider: string; modelId: string }
): Promise<CliConfigSnapshot> {
  assertValidAlias(alias);
  assertValidId(input.provider, "provider id");
  if (!input.modelId.trim()) {
    throw new Error("modelId is required");
  }
  if (adapter === "pi") {
    // PI has no separate model registry: model entries live inside the
    // provider's `models` array in models.json. The API key (if any) is
    // written by the apply-provider engine, never by this manual surface.
    return mutateMainConfig("pi", (doc) => {
      const providers = asRecord(doc.providers);
      const existingProvider = providers ? asRecord(providers[input.provider]) : undefined;
      if (!existingProvider) {
        throw new Error(`Unknown PI provider '${input.provider}' in models.json; upsert the provider first`);
      }
      const models = Array.isArray(existingProvider.models) ? existingProvider.models : [];
      const index = models.findIndex((item) => asRecord(item)?.id === input.modelId);
      const existing = index >= 0 ? asRecord(models[index]) : undefined;
      const entry: Record<string, unknown> = {
        ...existing,
        id: input.modelId,
        name: stringValue(existing?.name) || input.modelId,
        contextWindow: typeof existing?.contextWindow === "number" ? existing.contextWindow : 262144
      };
      if (index >= 0) models[index] = entry;
      else models.push(entry);
      existingProvider.models = models;
    });
  }
  if (adapter !== "kimi") {
    throw new Error(
      `Model entries are only supported for the Kimi Code config; PI models are managed per provider in models.json — use ${adapter}'s default-model control instead`
    );
  }
  return mutateKimiConfig((doc) => {
    const models = ensureRecord(doc, "models");
    const existing = asRecord(models[alias]);
    models[alias] = {
      // Kimi CLI hard-errors on custom models without a positive
      // max_context_size; keep any value already present and fall back to
      // 256k, matching the apply-provider default.
      max_context_size: 262144,
      ...existing,
      provider: input.provider,
      model: input.modelId
    };
  });
}

export async function removeCliModel(adapter: AdapterId, alias: string): Promise<CliConfigSnapshot> {
  assertValidAlias(alias);
  if (adapter === "pi") {
    const separator = alias.indexOf("/");
    if (separator <= 0) {
      throw new Error("PI model aliases use the '<provider>/<modelId>' form");
    }
    const providerId = alias.slice(0, separator);
    const modelId = alias.slice(separator + 1);
    return mutateMainConfig("pi", (doc) => {
      const providers = asRecord(doc.providers);
      const existingProvider = providers ? asRecord(providers[providerId]) : undefined;
      const models = existingProvider && Array.isArray(existingProvider.models)
        ? existingProvider.models
        : [];
      if (existingProvider) {
        existingProvider.models = models.filter((item) => asRecord(item)?.id !== modelId);
      }
    });
  }
  if (adapter !== "kimi") {
    throw new Error(
      `Model entries are only supported for the Kimi Code config; PI models are managed per provider in models.json — use ${adapter}'s default-model control instead`
    );
  }
  return mutateKimiConfig((doc) => {
    const models = asRecord(doc.models);
    if (!models) return;
    delete models[alias];
    if (doc.default_model === alias) {
      delete doc.default_model;
    }
  });
}

export async function setCliDefaultModel(
  adapter: AdapterId,
  model: string,
  providerId?: string
): Promise<CliConfigSnapshot> {
  if (!model.trim()) {
    throw new Error("model is required");
  }
  switch (adapter) {
    case "claude":
      return mutateClaudeConfig((doc) => {
        ensureRecord(doc, "env").ANTHROPIC_MODEL = model;
      });
    case "opencode":
      return mutateOpenCodeConfig((doc) => {
        doc.model = model;
      });
    case "codex":
      return mutateCodexConfig((doc) => {
        doc.model = model;
        if (providerId) {
          assertValidId(providerId, "provider id");
          doc.model_provider = providerId;
        }
      });
    case "kimi":
      return mutateKimiConfig((doc) => {
        doc.default_model = model;
      });
    case "pi":
      return mutatePiSettings((doc) => {
        // PI settings.json pairs a bare model id with the provider key
        // (defaultProvider + defaultModel, settings.md). Accept a
        // "provider/model" alias or a bare id; an explicit providerId wins
        // over alias inference (a bare id that itself contains "/" is only
        // split when no providerId was given).
        let provider = providerId;
        let bareModel = model;
        if (provider) {
          assertValidId(provider, "provider id");
          if (model.startsWith(`${provider}/`)) bareModel = model.slice(provider.length + 1);
        } else {
          const slash = model.indexOf("/");
          if (slash > 0) {
            provider = model.slice(0, slash);
            bareModel = model.slice(slash + 1);
          }
        }
        if (provider) {
          assertValidId(provider, "provider id");
          doc.defaultProvider = provider;
        }
        doc.defaultModel = bareModel;
      });
    case "mcode":
      return mutateMcodeConfig((doc) => {
        // A custom provider must be addressed as
        // `custom_provider:<key>/<modelId>`; the bare form only resolves inside
        // the bundled registry. Accept an alias that already carries the
        // prefix, or build it from providerId + model.
        const next = model.startsWith("custom_provider:")
          ? model
          : providerId
            ? `custom_provider:${providerId}/${model}`
            : model;
        if (providerId) {
          assertValidId(providerId, "provider id");
        }
        doc.defaultModel = next;
      });
    case "grok":
      return mutateMainConfig("grok", (doc) => {
        ensureRecord(doc, "models").default = model;
      });
    case "agy":
      return mutateMainConfig("agy", (doc) => {
        doc.model = model;
      });
  }
}

export async function readCliConfigFieldValues(adapter: AdapterId): Promise<Record<string, unknown>> {
  const meta = cliConfigMeta[adapter];
  const content = await readFileIfExists(meta.configRoot(), meta.mainFile);
  const doc = content !== undefined && content.trim() ? parseConfigDoc(meta.fileType, content) : {};
  const values: Record<string, unknown> = {};
  for (const field of listCliConfigFields(adapter)) {
    const raw = getFieldAtPath(doc, field.path);
    if (field.type === "secret") {
      values[field.key] = typeof raw === "string" && raw.length > 0;
      continue;
    }
    if (raw !== undefined) values[field.key] = raw;
  }
  return values;
}

export async function applyCliConfigFieldPatch(
  adapter: AdapterId,
  updates: Record<string, unknown>
): Promise<CliConfigSnapshot> {
  const entries = validateFieldUpdates(adapter, updates);
  // An empty patch must not rewrite (and reformat) the file: TOML round-trips
  // drop comments, so a no-op write would still destroy hand-written content.
  if (entries.length === 0) return readCliConfig(adapter);
  return mutateMainConfig(adapter, (doc) => {
    for (const [key, value] of entries) {
      const field = findCliConfigField(adapter, key);
      if (!field) continue;
      if (value === null) deleteFieldAtPath(doc, field.path);
      else setFieldAtPath(doc, field.path, value);
    }
  });
}

function validateFieldUpdates(adapter: AdapterId, updates: Record<string, unknown>): Array<[string, unknown]> {
  const entries = Object.entries(updates);
  for (const [key, value] of entries) {
    const field = findCliConfigField(adapter, key);
    if (!field) {
      const legal = listCliConfigFields(adapter).map((item) => item.key).join(", ");
      throw new Error(`Unknown ${adapter} config field: ${key}. Supported fields: ${legal}`);
    }
    const error = validateCliConfigFieldValue(field, value);
    if (error) throw new Error(error);
  }
  return entries;
}

function fieldPathSegments(fieldPath: string): string[] {
  return fieldPath.split(".");
}

function getFieldAtPath(doc: ConfigDoc, fieldPath: string): unknown {
  const segments = fieldPathSegments(fieldPath);
  const leaf = segments[segments.length - 1];
  if (leaf === undefined) return undefined;
  let current: Record<string, unknown> | undefined = doc;
  for (const segment of segments.slice(0, -1)) {
    if (!current) break;
    current = asRecord(current[segment]);
  }
  return current?.[leaf];
}

function setFieldAtPath(doc: ConfigDoc, fieldPath: string, value: unknown): void {
  const segments = fieldPathSegments(fieldPath);
  const leaf = segments[segments.length - 1];
  if (leaf === undefined) return;
  let current = doc;
  for (const segment of segments.slice(0, -1)) {
    current = ensureRecord(current, segment);
  }
  current[leaf] = value;
}

function deleteFieldAtPath(doc: ConfigDoc, fieldPath: string): void {
  const segments = fieldPathSegments(fieldPath);
  const leaf = segments[segments.length - 1];
  if (leaf === undefined) return;
  let current: Record<string, unknown> | undefined = doc;
  for (const segment of segments.slice(0, -1)) {
    if (!current) break;
    current = asRecord(current[segment]);
  }
  delete current?.[leaf];
}

type ConfigDoc = Record<string, unknown>;

async function parseMainConfig(adapter: AdapterId): Promise<{
  providers: CliProviderEntry[];
  models: CliModelEntry[];
  defaultModel: string;
}> {
  const meta = cliConfigMeta[adapter];
  const root = meta.configRoot();
  // PI's snapshot spans two files (models.json registry + settings.json
  // defaults), so it short-circuits before the single-main-file path.
  if (adapter === "pi") return describePi(root);
  const content = await readFileIfExists(root, meta.mainFile);
  if (content === undefined || !content.trim()) {
    return { providers: [], models: [], defaultModel: "" };
  }
  const doc = parseConfigDoc(meta.fileType, content);
  if (adapter === "claude") return describeClaude(doc);
  if (adapter === "opencode") return describeOpenCode(doc);
  if (adapter === "codex") return describeCodex(doc);
  if (adapter === "mcode") return describeMcode(doc);
  if (adapter === "grok") return describeGrok(doc);
  if (adapter === "agy") return describeAgy(doc);
  return describeKimi(doc);
}

function describeAgy(doc: ConfigDoc) {
  return { providers: [], models: [], defaultModel: stringValue(doc.model) };
}

/**
 * MiniMax Code snapshot. Third-party providers live under
 * `custom_provider`; the `provider` key is the CLI's bundled inference
 * registry and is intentionally not surfaced as a switchable provider.
 * Custom models are referenced as `custom_provider:<key>/<modelId>`.
 */
function describeMcode(doc: ConfigDoc) {
  const defaultModel = stringValue(doc.defaultModel);
  const providers: CliProviderEntry[] = [];
  const models: CliModelEntry[] = [];
  for (const [key, value] of Object.entries(asRecord(doc.custom_provider) ?? {})) {
    const entry = asRecord(value) ?? {};
    if (entry.enabled === false) continue;
    const options = asRecord(entry.options) ?? {};
    const baseUrl = stringValue(options.baseURL);
    const hasApiKey = Boolean(stringValue(options.apiKey));
    if (!baseUrl || !hasApiKey) continue;
    providers.push({
      id: key,
      name: stringValue(entry.name) || key,
      protocol: stringValue(entry.api) || "anthropic-messages",
      baseUrl,
      hasApiKey,
      isActive: defaultModel.startsWith(`custom_provider:${key}/`)
    });
    for (const modelId of Object.keys(asRecord(entry.models) ?? {})) {
      models.push({
        alias: `custom_provider:${key}/${modelId}`,
        provider: key,
        modelId
      });
    }
  }
  return { providers, models, defaultModel };
}

function describeClaude(doc: ConfigDoc) {
  const env = asRecord(doc.env) ?? {};
  const baseUrl = stringValue(env.ANTHROPIC_BASE_URL);
  const hasApiKey = Boolean(stringValue(env.ANTHROPIC_AUTH_TOKEN));
  const defaultModel = stringValue(env.ANTHROPIC_MODEL);
  const providers: CliProviderEntry[] = baseUrl || hasApiKey
    ? [{ id: "anthropic", name: "Anthropic", protocol: "anthropic", baseUrl, hasApiKey, isActive: true }]
    : [];
  return { providers, models: [], defaultModel };
}

function describeOpenCode(doc: ConfigDoc) {
  const activeModel = stringValue(doc.model);
  const providers = Object.entries(asRecord(doc.provider) ?? {}).map(([id, value]) => {
    const entry = asRecord(value) ?? {};
    const options = asRecord(entry.options) ?? {};
    return {
      id,
      name: stringValue(entry.name) || id,
      protocol: stringValue(entry.npm),
      baseUrl: stringValue(options.baseURL),
      hasApiKey: Boolean(stringValue(options.apiKey)),
      isActive: activeModel.startsWith(`${id}/`)
    };
  });
  const models: CliModelEntry[] = [];
  for (const [id, value] of Object.entries(asRecord(doc.provider) ?? {})) {
    for (const modelId of Object.keys(asRecord(asRecord(value)?.models) ?? {})) {
      models.push({ alias: `${id}/${modelId}`, provider: id, modelId });
    }
  }
  return { providers, models, defaultModel: activeModel };
}

function describeCodex(doc: ConfigDoc) {
  const activeProvider = stringValue(doc.model_provider);
  const providers = Object.entries(asRecord(doc.model_providers) ?? {}).map(([id, value]) => {
    const entry = asRecord(value) ?? {};
    return {
      id,
      name: stringValue(entry.name) || id,
      protocol: stringValue(entry.wire_api),
      baseUrl: stringValue(entry.base_url),
      hasApiKey: false,
      envKey: stringValue(entry.env_key),
      isActive: id === activeProvider
    };
  });
  return { providers, models: [], defaultModel: stringValue(doc.model) };
}

function describeGrok(doc: ConfigDoc) {
  const defaults = asRecord(doc.models) ?? {};
  const defaultModel = stringValue(defaults.default);
  const providers: CliProviderEntry[] = [];
  const models: CliModelEntry[] = [];
  for (const [key, value] of Object.entries(asRecord(doc.model) ?? {})) {
    const entry = asRecord(value) ?? {};
    const headers = asRecord(entry.extra_headers) ?? {};
    const hasApiKey = Boolean(stringValue(entry.api_key) || stringValue(headers["x-api-key"]));
    providers.push({
      id: key,
      name: stringValue(entry.name) || key,
      protocol: stringValue(entry.api_backend) || "chat_completions",
      baseUrl: stringValue(entry.base_url),
      hasApiKey,
      isActive: key === defaultModel
    });
    const modelId = stringValue(entry.model);
    if (modelId) models.push({ alias: key, provider: key, modelId });
  }
  return { providers, models, defaultModel };
}

function describeKimi(doc: ConfigDoc) {
  const defaultModel = stringValue(doc.default_model);
  const models = Object.entries(asRecord(doc.models) ?? {}).map(([alias, value]) => {
    const entry = asRecord(value) ?? {};
    return { alias, provider: stringValue(entry.provider), modelId: stringValue(entry.model) };
  });
  const activeProvider = models.find((model) => model.alias === defaultModel)?.provider ?? "";
  const providers = Object.entries(asRecord(doc.providers) ?? {}).map(([id, value]) => {
    const entry = asRecord(value) ?? {};
    return {
      id,
      name: id,
      protocol: stringValue(entry.type),
      baseUrl: stringValue(entry.base_url),
      hasApiKey: kimiProviderHasCredential(entry),
      isActive: id === activeProvider
    };
  });
  return { providers, models, defaultModel };
}

function kimiProviderHasCredential(entry: ConfigDoc): boolean {
  if (stringValue(entry.api_key) || stringValue(entry.api_key_env) || asRecord(entry.oauth)) return true;
  const env = asRecord(entry.env) ?? {};
  return ["KIMI_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_API_KEY"]
    .some((key) => Boolean(stringValue(env[key])));
}

/**
 * PI snapshot: providers/models come from models.json (`providers.<id>` with
 * a `models` array), the startup default from settings.json
 * (`defaultModel` is a bare model id; `defaultProvider` names the provider).
 */
async function describePi(root: string): Promise<{
  providers: CliProviderEntry[];
  models: CliModelEntry[];
  defaultModel: string;
}> {
  const [modelsRaw, settingsRaw] = await Promise.all([
    readFileIfExists(root, "models.json"),
    readFileIfExists(root, "settings.json")
  ]);
  const modelsDoc = modelsRaw !== undefined && modelsRaw.trim()
    ? parseConfigDoc("json", modelsRaw)
    : {};
  const settingsDoc = settingsRaw !== undefined && settingsRaw.trim()
    ? parseConfigDoc("json", settingsRaw)
    : {};
  const defaultModel = stringValue(settingsDoc.defaultModel);
  const defaultProvider = stringValue(settingsDoc.defaultProvider);
  const providers: CliProviderEntry[] = [];
  const models: CliModelEntry[] = [];
  for (const [id, value] of Object.entries(asRecord(modelsDoc.providers) ?? {})) {
    const entry = asRecord(value) ?? {};
    providers.push({
      id,
      name: stringValue(entry.name) || id,
      protocol: stringValue(entry.api),
      baseUrl: stringValue(entry.baseUrl),
      hasApiKey: Boolean(stringValue(entry.apiKey)),
      isActive: id === defaultProvider
    });
    const modelList = Array.isArray(entry.models) ? entry.models : [];
    for (const item of modelList) {
      const modelEntry = asRecord(item);
      if (!modelEntry) continue;
      const modelId = stringValue(modelEntry.id);
      if (!modelId) continue;
      models.push({ alias: `${id}/${modelId}`, provider: id, modelId });
    }
  }
  return { providers, models, defaultModel };
}

/** PI `models.json` `api` values accepted for file-based providers (models.md). */
function piApiNameForProtocol(protocol: string | undefined): string | undefined {
  switch (protocol) {
    case "anthropic":
      return "anthropic-messages";
    case "openai-responses":
      return "openai-responses";
    case "openai":
    case "openai-compatible":
      return "openai-completions";
    case "google":
      return "google-generative-ai";
    default:
      return undefined;
  }
}

async function mutateClaudeConfig(mutate: (doc: ConfigDoc) => void): Promise<CliConfigSnapshot> {
  return mutateMainConfig("claude", mutate);
}

async function mutateOpenCodeConfig(mutate: (doc: ConfigDoc) => void): Promise<CliConfigSnapshot> {
  return mutateMainConfig("opencode", mutate);
}

async function mutateCodexConfig(mutate: (doc: ConfigDoc) => void): Promise<CliConfigSnapshot> {
  return mutateMainConfig("codex", mutate);
}

async function mutateKimiConfig(mutate: (doc: ConfigDoc) => void): Promise<CliConfigSnapshot> {
  return mutateMainConfig("kimi", mutate);
}

async function mutatePiSettings(mutate: (doc: ConfigDoc) => void): Promise<CliConfigSnapshot> {
  const root = cliConfigMeta.pi.configRoot();
  const content = await readFileIfExists(root, "settings.json");
  const doc = content !== undefined && content.trim() ? parseConfigDoc("json", content) : {};
  mutate(doc);
  await writeConfigFile(root, "settings.json", `${JSON.stringify(doc, null, 2)}\n`);
  return readCliConfig("pi");
}

/**
 * Removes a provider from PI's models.json and clears settings.json startup
 * defaults that pointed at it (defaultProvider by id; defaultModel when the
 * removed provider owned the bare model id). models.json is rewritten only
 * when the provider entry actually existed.
 */
async function removePiProvider(providerId: string): Promise<CliConfigSnapshot> {
  const root = cliConfigMeta.pi.configRoot();
  const modelsRaw = await readFileIfExists(root, "models.json");
  const modelsDoc = modelsRaw !== undefined && modelsRaw.trim()
    ? parseConfigDoc("json", modelsRaw)
    : {};
  const providers = asRecord(modelsDoc.providers);
  const removedEntry = providers ? asRecord(providers[providerId]) : undefined;
  let removed = false;
  if (providers && Object.hasOwn(providers, providerId)) {
    delete providers[providerId];
    removed = true;
  }
  let removedModelIds: string[] = [];
  if (removedEntry) {
    removedModelIds = (Array.isArray(removedEntry.models) ? removedEntry.models : [])
      .map((item) => stringValue(asRecord(item)?.id))
      .filter((id) => id !== "");
  }
  if (removed) {
    await writeConfigFile(root, "models.json", `${JSON.stringify(modelsDoc, null, 2)}\n`);
  }
  const settingsRaw = await readFileIfExists(root, "settings.json");
  if (settingsRaw !== undefined && settingsRaw.trim()) {
    const settingsDoc = parseConfigDoc("json", settingsRaw);
    let settingsChanged = false;
    if (settingsDoc.defaultProvider === providerId) {
      delete settingsDoc.defaultProvider;
      settingsChanged = true;
    }
    const defaultModel = stringValue(settingsDoc.defaultModel);
    if (defaultModel !== "" && removedModelIds.some((id) => defaultModel === id || defaultModel === `${providerId}/${id}`)) {
      delete settingsDoc.defaultModel;
      settingsChanged = true;
    }
    if (settingsChanged) {
      await writeConfigFile(root, "settings.json", `${JSON.stringify(settingsDoc, null, 2)}\n`);
    }
  }
  return readCliConfig("pi");
}

async function mutateMainConfig(adapter: AdapterId, mutate: (doc: ConfigDoc) => void): Promise<CliConfigSnapshot> {
  const meta = cliConfigMeta[adapter];
  const root = meta.configRoot();
  const content = await readFileIfExists(root, meta.mainFile);
  const doc = content !== undefined && content.trim() ? parseConfigDoc(meta.fileType, content) : {};
  mutate(doc);
  const serialized = meta.fileType === "json"
    ? `${JSON.stringify(doc, null, 2)}\n`
    : meta.fileType === "yaml"
      // Replay onto the original document so comments and unknown keys survive.
      ? serializeYamlPreservingComments(content ?? "", doc)
      : stringifyToml(doc);
  await writeConfigFile(root, meta.mainFile, serialized);
  return readCliConfig(adapter);
}

/**
 * MiniMax Code's config.yaml is a single global file, so this is
 * `mutateMainConfig` with a YAML round-trip that keeps the comments and unknown
 * top-level keys the CLI itself preserves.
 */
async function mutateMcodeConfig(mutate: (doc: ConfigDoc) => void): Promise<CliConfigSnapshot> {
  return mutateMainConfig("mcode", mutate);
}

/**
 * MiniMax Code API format names, verified against @minimax-ai/code 0.4.12.
 * Unknown protocols fall back to the Anthropic Messages shape, which is what
 * the CLI itself defaults to when `api` is absent.
 */
function grokApiBackendForProtocol(protocol: string | undefined): "chat_completions" | "responses" | "messages" {
  if (protocol?.includes("google")) {
    throw new Error("Grok config.toml has no API backend for the google protocol");
  }
  if (protocol?.includes("responses")) return "responses";
  if (protocol?.includes("anthropic") || protocol?.includes("messages")) return "messages";
  return "chat_completions";
}

function mcodeApiNameForProtocol(
  protocol: string | undefined
): "anthropic-messages" | "openai-responses" | "openai-completions" {
  if (protocol?.includes("openai-responses")) return "openai-responses";
  if (protocol?.includes("openai")) return "openai-completions";
  return "anthropic-messages";
}

function parseConfigDoc(fileType: "json" | "toml" | "yaml", content: string): ConfigDoc {
  try {
    if (fileType === "yaml") return loadYamlConfig(content).root;
    const parsed = fileType === "json" ? JSON.parse(content) : parseToml(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Config root must be an object");
    }
    return parsed as ConfigDoc;
  } catch (error) {
    const label = fileType === "json" ? "JSON" : fileType === "toml" ? "TOML" : "YAML";
    throw new Error(`Global config file is not valid ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function readConfigFile(
  root: string,
  relativePath: string
): Promise<CliConfigFileEntry> {
  const base = {
    relativePath,
    fileType: fileTypeFor(relativePath)
  };
  const absolutePath = path.join(root, relativePath);
  const fileStat = await statFile(absolutePath);
  if (!fileStat) {
    return { ...base, exists: false, sizeBytes: 0 };
  }
  if (fileStat.size > maxConfigFileBytes) {
    return { ...base, exists: true, sizeBytes: fileStat.size };
  }
  return {
    ...base,
    exists: true,
    sizeBytes: fileStat.size
  };
}

async function readFileIfExists(root: string, relativePath: string): Promise<string | undefined> {
  const absolutePath = path.join(root, relativePath);
  if (!(await statFile(absolutePath))) return undefined;
  return readFile(absolutePath, "utf8");
}

async function writeConfigFile(root: string, relativePath: string, content: string): Promise<void> {
  atomicWriteConfig(path.join(root, relativePath), content);
}

async function statFile(absolutePath: string): Promise<{ size: number } | undefined> {
  try {
    const fileStat = await stat(absolutePath);
    return fileStat.isFile() ? { size: fileStat.size } : undefined;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

function assertEditableFile(adapter: AdapterId, relativePath: string): void {
  if (relativePath.includes("/") || relativePath.includes("\\") || relativePath.includes("..")) {
    throw new Error("Unsupported config file path");
  }
  if (!cliConfigMeta[adapter].editableFiles.includes(relativePath)) {
    throw new Error(`Unsupported ${adapter} config file: ${relativePath}`);
  }
}

function assertWriteSize(content: string): void {
  if (Buffer.byteLength(content, "utf8") > maxConfigWriteBytes) {
    throw new Error(`Config file exceeds maximum size: ${maxConfigWriteBytes} bytes`);
  }
}

function assertValidId(value: string, label: string): void {
  if (!idPattern.test(value)) {
    throw new Error(`Invalid ${label}: use letters, digits, dash, or underscore`);
  }
}

function assertValidAlias(value: string): void {
  if (!aliasPattern.test(value)) {
    throw new Error("Invalid model alias: use letters, digits, dash, underscore, dot, or slash");
  }
}

function ensureRecord(doc: ConfigDoc, key: string): Record<string, unknown> {
  const existing = asRecord(doc[key]);
  if (existing) return existing;
  const created: Record<string, unknown> = {};
  doc[key] = created;
  return created;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function fileTypeFor(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".md") return "markdown";
  if (extension === ".json" || extension === ".jsonc") return "json";
  if (extension === ".toml") return "toml";
  return "text";
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}
