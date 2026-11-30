import { homedir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { expandUserPath } from "../lib/user-path.js";

const strictEnvBoolean = z
  .union([z.boolean(), z.enum(["true", "false"])])
  .default(false)
  .transform((value) => value === true || value === "true");

// Shared with the runtime-settings service so the settings page validates
// against exactly the same shapes the process env accepts.
export const registrationModeSchema = z.enum(["open", "off", "invite"]);
export const sessionPrefixSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]+$/)
  .max(32);
const runtimeSettingsBoolean = z
  .union([z.boolean(), z.enum(["true", "false"])])
  .default(false)
  .transform((value) => value === true || value === "true");

const envSchema = z.object({
  FORGEBADGER_PORT: z.coerce.number().int().positive().default(18332),
  FORGEBADGER_HOST: z.string().default("127.0.0.1"),
  FORGEBADGER_STATE_DIR: z.string(),
  FORGEBADGER_DB_PATH: z.string(),
  FORGEBADGER_JWT_SECRET: z.string().min(32),
  FORGEBADGER_SESSION_PREFIX: sessionPrefixSchema.default("fb-"),
  FORGEBADGER_REGISTRATION: registrationModeSchema.default("open"),
  FORGEBADGER_PROJECT_MANAGER_AUTO_DISPATCH_ENABLED: strictEnvBoolean,
  FORGEBADGER_MCP_ENABLED: strictEnvBoolean,
  FORGEBADGER_COMPANION_ENABLED: strictEnvBoolean,
  /**
   * Set when a TLS-terminating reverse proxy on this host fronts the Gateway
   * (the LAN team-hub topology). Forwarding headers are then trusted from
   * loopback peers only, so `req.secure` and `req.ip` reflect the real client.
   * Leave off when the Gateway is reached directly.
   */
  FORGEBADGER_TRUST_PROXY: strictEnvBoolean,
  /**
   * Enables single-user loopback auto-bootstrap (`forgebadger start --local`).
   * Refuses non-loopback bind hosts and reverse-proxy mode so multi-tenant or
   * LAN deployments never accidentally expose passwordless local sign-in.
   */
  FORGEBADGER_LOCAL_SINGLE_USER: strictEnvBoolean,
  FORGEBADGER_WEB_HOST: z.string().optional(),
  FORGEBADGER_WEB_PORT: z.string().optional(),
  /**
   * Operator escape hatch: when true the runtime-settings API rejects writes
   * and the console renders the settings page read-only (.env stays the only
   * source of truth).
   */
  FORGEBADGER_RUNTIME_SETTINGS_READONLY: runtimeSettingsBoolean,
  FORGEBADGER_MASTER_KEY: z.string().refine((value) => isValidMasterKey(value), {
    message: "FORGEBADGER_MASTER_KEY must be 32 bytes or 64 hex characters"
  }),
  FORGEBADGER_SESSION_SERVER_IPC_PATH: z.string().optional()
}).superRefine((env, ctx) => {
  if (env.FORGEBADGER_LOCAL_SINGLE_USER) {
    const normalizedHost = env.FORGEBADGER_HOST.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
    if (!["127.0.0.1", "localhost", "::1"].includes(normalizedHost)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["FORGEBADGER_LOCAL_SINGLE_USER"],
        message: "FORGEBADGER_LOCAL_SINGLE_USER requires a loopback FORGEBADGER_HOST (127.0.0.1, localhost, or ::1)"
      });
    }
    const webHost = env.FORGEBADGER_WEB_HOST?.toLowerCase() ?? "127.0.0.1";
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(webHost)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["FORGEBADGER_WEB_HOST"],
        message: "Local single-user mode requires a loopback FORGEBADGER_WEB_HOST" });
    }
    const webPort = Number(env.FORGEBADGER_WEB_PORT ?? 18333);
    if (!Number.isInteger(webPort) || webPort < 1 || webPort > 65535) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["FORGEBADGER_WEB_PORT"],
        message: "Local single-user mode requires a valid FORGEBADGER_WEB_PORT" });
    }
    if (env.FORGEBADGER_TRUST_PROXY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["FORGEBADGER_LOCAL_SINGLE_USER"],
        message: "FORGEBADGER_LOCAL_SINGLE_USER cannot be enabled together with FORGEBADGER_TRUST_PROXY"
      });
    }
  }
  // A custom IPC endpoint must stay inside the state directory (which the
  // Session Server locks down to 0700) so the socket inherits the same
  // access control. POSIX-only: Windows uses named pipes without a path.
  const ipcPath = env.FORGEBADGER_SESSION_SERVER_IPC_PATH;
  if (!ipcPath || process.platform === "win32") return;
  const relative = path.relative(env.FORGEBADGER_STATE_DIR, ipcPath);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["FORGEBADGER_SESSION_SERVER_IPC_PATH"],
      message: "FORGEBADGER_SESSION_SERVER_IPC_PATH must resolve to a file inside FORGEBADGER_STATE_DIR"
    });
  }
});

export type GatewayEnv = z.infer<typeof envSchema>;

export function loadEnv(input: NodeJS.ProcessEnv = process.env): GatewayEnv {
  return envSchema.parse(normalizeEnvironment(input));
}

function normalizeEnvironment(input: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const normalized: NodeJS.ProcessEnv = { ...input };
  const stateDir = path.resolve(
    expandUserPath(input.FORGEBADGER_STATE_DIR ?? path.join(homedir(), ".forgebadger"))
  );
  normalized.FORGEBADGER_STATE_DIR = stateDir;
  normalized.FORGEBADGER_DB_PATH = path.resolve(
    expandUserPath(input.FORGEBADGER_DB_PATH ?? path.join(stateDir, "forgebadger.db"))
  );
  if (input.FORGEBADGER_SESSION_SERVER_IPC_PATH) {
    normalized.FORGEBADGER_SESSION_SERVER_IPC_PATH = path.resolve(
      expandUserPath(input.FORGEBADGER_SESSION_SERVER_IPC_PATH)
    );
  }
  return normalized;
}

function isValidMasterKey(value: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(value) || Buffer.byteLength(value, "utf8") === 32;
}
