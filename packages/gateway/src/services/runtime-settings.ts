import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";

import {
  registrationModeSchema,
  sessionPrefixSchema,
  type GatewayEnv
} from "../config/env.js";
import { runtimeSettings } from "../db/schema.js";
import type { Database } from "../db/types.js";
import { AuditLogRepository } from "../db/repositories/audit-log-repository.js";
import { z } from "zod";
import { copilotTeamSchema, defaultCopilotTeam, type CopilotTeamRoster } from "./agent/team-roster.js";

export type RuntimeSettingKey =
  | "registration"
  | "mcp_enabled"
  | "session_prefix"
  | "pm_auto_dispatch"
  | "goal_check_sandbox"
  | "copilot_team"
  | "copilot_dispatch_review"
  | "fleet_deferred_approvals";

export const RUNTIME_SETTING_KEYS: readonly RuntimeSettingKey[] = [
  "registration",
  "mcp_enabled",
  "session_prefix",
  "pm_auto_dispatch",
  "goal_check_sandbox",
  "copilot_team",
  "copilot_dispatch_review",
  "fleet_deferred_approvals"
];

/** Per-key metadata surfaced to the settings page. */
export const RUNTIME_SETTING_META: Readonly<Record<RuntimeSettingKey, { hot: boolean }>> = {
  // mcp_enabled gates route mounting at startup; every other key is applied
  // to the live process as soon as the write succeeds.
  registration: { hot: true },
  mcp_enabled: { hot: false },
  session_prefix: { hot: true },
  pm_auto_dispatch: { hot: true },
  goal_check_sandbox: { hot: true },
  copilot_team: { hot: true },
  copilot_dispatch_review: { hot: true },
  fleet_deferred_approvals: { hot: true }
};

export interface RuntimeSettingsEffective {
  registration: "open" | "off" | "invite";
  mcpEnabled: boolean;
  sessionPrefix: string;
  pmAutoDispatch: boolean;
  /**
   * macOS seatbelt isolation for Copilot goal checks. Settings-page only:
   * there is no environment variable, the default is off.
   */
  goalCheckSandbox: boolean;
  /** Copilot team roster (CLI members the Copilot may dispatch to). Settings-page only. */
  copilotTeam: CopilotTeamRoster;
  /**
   * Wake the Copilot (a read-only reactive run) when a CLI task dispatched
   * from a conversation settles. Settings-page only, default off.
   */
  copilotDispatchReview: boolean;
  /** Fleet lead runs defer uncovered approvals instead of parking the fleet (default off). */
  fleetDeferredApprovals: boolean;
  /** true when FORGEBADGER_RUNTIME_SETTINGS_READONLY forbids API writes. */
  readonly: boolean;
}

export interface RuntimeSettingView {
  key: RuntimeSettingKey;
  value: unknown;
  source: "env" | "settings";
  hot: boolean;
}

export interface RuntimeSettingsStore {
  /** Effective values (DB override on top of env defaults). */
  effective(): RuntimeSettingsEffective;
  /** Per-key views for the settings page (value + provenance + hot/restart). */
  views(): RuntimeSettingView[];
  /**
   * Validate and persist a partial update, apply hot changes through the
   * injected applier, record an audit entry, and return the refreshed views.
   * Throws a RuntimeSettingsError on invalid input or readonly mode.
   */
  update(
    userId: string,
    patch: Partial<Record<RuntimeSettingKey, unknown>>,
    ipAddress?: string
  ): RuntimeSettingView[];
}

export class RuntimeSettingsError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "RuntimeSettingsError";
  }
}

const booleanInput = z.union([z.boolean(), z.enum(["true", "false"])]);
const toBoolean = (value: boolean | "true" | "false"): boolean => value === true || value === "true";

const patchSchema = z
  .object({
    registration: registrationModeSchema.optional(),
    mcp_enabled: booleanInput.optional(),
    session_prefix: sessionPrefixSchema.optional(),
    pm_auto_dispatch: booleanInput.optional(),
    goal_check_sandbox: booleanInput.optional(),
    copilot_team: copilotTeamSchema.optional(),
    copilot_dispatch_review: booleanInput.optional(),
    fleet_deferred_approvals: booleanInput.optional()
  })
  .strict();

export function envToEffective(env: GatewayEnv): RuntimeSettingsEffective {
  return {
    registration: env.FORGEBADGER_REGISTRATION,
    mcpEnabled: env.FORGEBADGER_MCP_ENABLED,
    sessionPrefix: env.FORGEBADGER_SESSION_PREFIX,
    pmAutoDispatch: env.FORGEBADGER_PROJECT_MANAGER_AUTO_DISPATCH_ENABLED,
    goalCheckSandbox: false,
    copilotTeam: defaultCopilotTeam(),
    copilotDispatchReview: false,
    fleetDeferredApprovals: false,
    readonly: env.FORGEBADGER_RUNTIME_SETTINGS_READONLY
  };
}

export interface RuntimeSettingsStoreOptions {
  env: GatewayEnv;
  /**
   * Called with the refreshed effective values after each successful write
   * (and once at wiring time). The applier pushes hot changes into the live
   * process (session prefix, dispatch supervisor, ...).
   */
  apply?: (effective: RuntimeSettingsEffective) => void;
}

export function createRuntimeSettingsStore(db: Database, options: RuntimeSettingsStoreOptions): RuntimeSettingsStore {
  const { env, apply } = options;
  const dbClient = drizzle(db);

  function safeJsonParse(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }

  function readOverrides(): Map<string, unknown> {
    const rows = dbClient.select().from(runtimeSettings).all();
    const overrides = new Map<string, unknown>();
    for (const row of rows) {
      // A corrupt override falls back to env instead of breaking reads.
      overrides.set(row.key, safeJsonParse(row.value));
    }
    return overrides;
  }

  function effective(): RuntimeSettingsEffective {
    const merged = envToEffective(env);
    const overrides = readOverrides();
    if (overrides.has("registration")) {
      const value = registrationModeSchema.safeParse(overrides.get("registration"));
      if (value.success) merged.registration = value.data;
    }
    if (overrides.has("mcp_enabled")) {
      const value = z.boolean().safeParse(overrides.get("mcp_enabled"));
      if (value.success) merged.mcpEnabled = value.data;
    }
    if (overrides.has("session_prefix")) {
      const value = sessionPrefixSchema.safeParse(overrides.get("session_prefix"));
      if (value.success) merged.sessionPrefix = value.data;
    }
    if (overrides.has("pm_auto_dispatch")) {
      const value = z.boolean().safeParse(overrides.get("pm_auto_dispatch"));
      if (value.success) merged.pmAutoDispatch = value.data;
    }
    if (overrides.has("goal_check_sandbox")) {
      const value = z.boolean().safeParse(overrides.get("goal_check_sandbox"));
      if (value.success) merged.goalCheckSandbox = value.data;
    }
    if (overrides.has("copilot_team")) {
      const value = copilotTeamSchema.safeParse(overrides.get("copilot_team"));
      if (value.success) merged.copilotTeam = value.data as CopilotTeamRoster;
    }
    if (overrides.has("copilot_dispatch_review")) {
      const value = z.boolean().safeParse(overrides.get("copilot_dispatch_review"));
      if (value.success) merged.copilotDispatchReview = value.data;
    }
    if (overrides.has("fleet_deferred_approvals")) {
      const value = z.boolean().safeParse(overrides.get("fleet_deferred_approvals"));
      if (value.success) merged.fleetDeferredApprovals = value.data;
    }
    return merged;
  }

  function envValueOf(current: RuntimeSettingsEffective, key: RuntimeSettingKey): unknown {
    switch (key) {
      case "registration":
        return current.registration;
      case "mcp_enabled":
        return current.mcpEnabled;
      case "session_prefix":
        return current.sessionPrefix;
      case "pm_auto_dispatch":
        return current.pmAutoDispatch;
      case "goal_check_sandbox":
        return current.goalCheckSandbox;
      case "copilot_team":
        return current.copilotTeam;
      case "copilot_dispatch_review":
        return current.copilotDispatchReview;
      case "fleet_deferred_approvals":
        return current.fleetDeferredApprovals;
    }
  }

  function views(): RuntimeSettingView[] {
    const current = effective();
    const overrides = readOverrides();
    const values: Record<RuntimeSettingKey, unknown> = {
      registration: current.registration,
      mcp_enabled: current.mcpEnabled,
      session_prefix: current.sessionPrefix,
      pm_auto_dispatch: current.pmAutoDispatch,
      goal_check_sandbox: current.goalCheckSandbox,
      copilot_team: current.copilotTeam,
      copilot_dispatch_review: current.copilotDispatchReview,
      fleet_deferred_approvals: current.fleetDeferredApprovals
    };
    return RUNTIME_SETTING_KEYS.map((key) => ({
      key,
      value: values[key],
      source: overrides.has(key) ? "settings" : "env",
      hot: RUNTIME_SETTING_META[key].hot
    }));
  }

  function update(
    userId: string,
    patch: Partial<Record<RuntimeSettingKey, unknown>>,
    ipAddress?: string
  ): RuntimeSettingView[] {
    const parsed = patchSchema.safeParse(patch ?? {});
    if (!parsed.success || Object.keys(parsed.data).length === 0) {
      throw new RuntimeSettingsError(400, "Invalid runtime settings input");
    }
    const data = parsed.data;

    const before = effective();
    if (before.readonly) {
      throw new RuntimeSettingsError(
        403,
        "Runtime settings are read-only (FORGEBADGER_RUNTIME_SETTINGS_READONLY); update .env and restart the Gateway"
      );
    }

    const normalized: Partial<Record<RuntimeSettingKey, unknown>> = {
      registration: data.registration,
      mcp_enabled: data.mcp_enabled === undefined ? undefined : toBoolean(data.mcp_enabled),
      session_prefix: data.session_prefix,
      pm_auto_dispatch: data.pm_auto_dispatch === undefined ? undefined : toBoolean(data.pm_auto_dispatch),
      goal_check_sandbox: data.goal_check_sandbox === undefined ? undefined : toBoolean(data.goal_check_sandbox),
      copilot_team: data.copilot_team,
      copilot_dispatch_review: data.copilot_dispatch_review === undefined ? undefined : toBoolean(data.copilot_dispatch_review),
      fleet_deferred_approvals: data.fleet_deferred_approvals === undefined ? undefined : toBoolean(data.fleet_deferred_approvals)
    };

    const now = Date.now();
    const changes: Record<string, { before: unknown; beforeSource: "env" | "settings"; after: unknown }> = {};
    db.transaction(() => {
      for (const key of RUNTIME_SETTING_KEYS) {
        if (normalized[key] === undefined) continue;
        const row = dbClient.select().from(runtimeSettings).where(eq(runtimeSettings.key, key)).get();
        changes[key] = {
          before: row ? safeJsonParse(row.value) : envValueOf(before, key),
          beforeSource: row ? "settings" : "env",
          after: normalized[key]
        };
        dbClient.insert(runtimeSettings)
          .values({ key, value: JSON.stringify(normalized[key]), updatedAt: now, updatedBy: userId })
          .onConflictDoUpdate({
            target: runtimeSettings.key,
            set: { value: JSON.stringify(normalized[key]), updatedAt: now, updatedBy: userId }
          })
          .run();
      }
    })();

    const after = effective();
    try {
      apply?.(after);
    } catch (error) {
      console.error("[runtime-settings] apply failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      throw new RuntimeSettingsError(500, "Failed to apply runtime settings");
    }

    try {
      new AuditLogRepository(db, userId).create({
        action: "runtime_settings.update",
        resourceType: "runtime_settings",
        resourceId: Object.keys(changes).join(","),
        details: { changes },
        ipAddress: ipAddress ?? null
      });
    } catch (error) {
      console.error("[runtime-settings] audit write failed", {
        error: error instanceof Error ? error.message : String(error)
      });
    }

    return views();
  }

  // Apply once at wiring so a pre-existing DB override is live even when it
  // diverges from the env the process started with.
  apply?.(effective());

  return { effective, views, update };
}
