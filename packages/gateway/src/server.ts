import { createNativeFeishuRuntime, type NativeFeishuIO } from './services/channels/native-feishu-runtime.js';
import { createNativeTelegramRuntime, type NativeTelegramIO, type NativeTelegramRuntime } from './services/channels/native-telegram-runtime.js';
import express from "express";
import { createServer as createHttpServer, type Server } from "node:http";

import { InMemoryApiKeyStore } from "./secrets/api-key-store.js";
import { InMemorySessionManager } from "./services/session-manager.js";
import { ForgeBadgerEventBus } from "./services/event-bus.js";
import { attachNotificationPersistence } from "./services/notification-events.js";
import { attachTerminalWebSocket } from "./websocket/terminal.js";
import { attachEventsWebSocket } from "./websocket/events.js";
import type { Database } from "./db/types.js";
import type { CommandRunner } from "./lib/dependency-check.js";
import type { FeishuChannelRuntime } from "./services/integrations/feishu-channel-runtime.js";
import type { RegistrationMode } from "./routes/auth.js";
import type { LocalAccountRecovery } from "./services/local-account-recovery.js";
import { buildAgentStack, type AgentStackDeps } from "./services/agent/agent-stack.js";
import { createPlatformTools } from "./services/agent/tools/index.js";
import { startAutomationScheduler, type AutomationScheduler } from "./services/automation/scheduler.js";
import { startCopilotRuntime } from "./services/agent/runtime.js";
import { attachDispatchSupervisor, type DispatchSupervisor } from "./services/agent/dispatch-supervisor.js";
import { RuntimeAuthorizationInvalidator } from "./services/runtime-authorization-invalidation.js";
import { CompanionHostRuntime } from "./services/companion/host-runtime.js";
import {
  createRuntimeSettingsStore,
  type RuntimeSettingsEffective,
  type RuntimeSettingsStore
} from "./services/runtime-settings.js";
import { setCopilotTeamRoster } from "./services/agent/team-roster.js";
import { setDispatchReviewEnabled } from "./services/agent/conversation-inbox.js";
import { setFleetDeferredApprovals } from "./services/fleet/fleet-approvals.js";
import { goalCheckSandboxStartupWarning, setGoalCheckSandboxMode } from "./services/agent/command-sandbox.js";
import type { GatewayEnv } from "./config/env.js";

import { localConsoleOrigin } from "./lib/request-origin.js";
import { isAllowedMcpOrigin } from "./routes/mcp.js";
import { mountRoutes } from "./routes/index.js";
import { errorHandler } from "./middleware/error-handler.js";

export interface ServerDeps {
  db: Database;
  jwtSecret: string;
  masterKey: string;
  sessionManager: InMemorySessionManager;
  apiKeyStore: InMemoryApiKeyStore;
  eventBus: ForgeBadgerEventBus;
  appVersion: string;
  adapterCommandRunner?: CommandRunner | undefined;
  feishuChannelRuntime?: FeishuChannelRuntime | undefined;
  nativeFeishuIO?: NativeFeishuIO;
  telegramChannelRuntime?: NativeTelegramRuntime | undefined;
  nativeTelegramIO?: NativeTelegramIO;
  registrationMode?: RegistrationMode | (() => RegistrationMode) | undefined;
  accountRecovery?: LocalAccountRecovery | undefined;
  copilotAgent?: AgentStackDeps | undefined;
  runtimeAuthorizationInvalidator: RuntimeAuthorizationInvalidator;
  /** Mounts the external MCP endpoint (/mcp) and its token management routes. */
  mcpEnabled?: boolean | undefined;
  /** Enables Companion host configuration, pairing, and future remote admission. */
  companionEnabled?: boolean | undefined;
  /** DB-backed runtime settings (absent in minimal test apps → API 503). */
  runtimeSettings?: RuntimeSettingsStore | undefined;
  /** Trust forwarding headers from a reverse proxy on this host (FORGEBADGER_TRUST_PROXY). */
  trustProxy?: boolean | undefined;
  /** Enables loopback-only single-user bootstrap (FORGEBADGER_LOCAL_SINGLE_USER). */
  localSingleUser?: boolean | undefined;
  localWebOrigin?: string | undefined;
  /** Optional injected ACP runtime manager (for tests). */
  acpManager?: import("./services/acp/acp-manager.js").AcpRuntimeManager | undefined;
}

export interface GatewayApp {
  app: express.Express;
  server: Server;
  sessionManager: InMemorySessionManager;
  apiKeyStore: InMemoryApiKeyStore;
  eventBus: ForgeBadgerEventBus;
  recoveryReady: Promise<void>;
  close(): Promise<void>;
}

export interface GatewayAppOptions {
  jwtSecret: string;
  masterKey: string;
  db: Database;
  sessionManager: InMemorySessionManager;
  apiKeyStore: InMemoryApiKeyStore;
  eventBus?: ForgeBadgerEventBus;
  appVersion?: string;
  adapterCommandRunner?: CommandRunner | undefined;
  feishuChannelRuntime?: FeishuChannelRuntime | undefined;
  nativeFeishuIO?: NativeFeishuIO;
  telegramChannelRuntime?: NativeTelegramRuntime | undefined;
  nativeTelegramIO?: NativeTelegramIO;
  registrationMode?: RegistrationMode | undefined;
  accountRecovery?: LocalAccountRecovery | undefined;
  localSingleUser?: boolean | undefined;
  runtimeAuthorizationInvalidator?: RuntimeAuthorizationInvalidator | undefined;
  /** Session Server IPC endpoint for WebSocket terminal I/O (required: it is the single terminal backend). */
  sessionServerIpcPath: string;
  /**
   * Explicit Session Server handshake token for the terminal I/O stream.
   * Production leaves this unset — SessionServerPty reads the state-dir token
   * file (which survives daemon token rotation). Tests inject it directly.
   */
  sessionServerToken?: string | undefined;
  sessionServerTokenPath?: string | undefined;
  /** Test-only model transport seam for the native Copilot runtime. */
  llmFetch?: typeof fetch | undefined;
  /** Mounts the external MCP endpoint (/mcp) and its token management routes. */
  mcpEnabled?: boolean | undefined;
  /** Enables Companion host configuration, pairing, and future remote admission. */
  companionEnabled?: boolean | undefined;
  /** Optional test seam for the outbound Companion Relay host runtime. */
  companionHostRuntime?: Pick<CompanionHostRuntime, 'start' | 'stop'> | undefined;
  /** Enables the dispatch supervisor: hook-driven PM work-item auto-advance for programmatically dispatched tasks. */
  pmAutoDispatchEnabled?: boolean | undefined;
  /**
   * Full process env; when provided the Gateway builds the DB-backed runtime
   * settings store (settings page overrides on top of these defaults) and
   * hot-applies session prefix / registration mode / dispatch supervisor
   * changes.
   */
  env?: GatewayEnv | undefined;
}

export function createServer(deps: ServerDeps): express.Express {
  const app = express();
  // Only a proxy on this host is trusted to describe the original client;
  // forwarding headers from any other peer are ignored by Express.
  if (deps.trustProxy) app.set("trust proxy", "loopback");
  app.locals.jwtSecret = deps.jwtSecret;
  app.locals.db = deps.db;

  app.use((request, response, next) => {
    const origin = request.headers.origin;
    const mcpRequest = deps.mcpEnabled && /^\/mcp(?:\/|$)/i.test(request.path);
    if (origin && (mcpRequest ? isAllowedMcpOrigin(origin) : isAllowedLocalWebOrigin(origin))) {
      response.setHeader("access-control-allow-origin", origin);
      response.setHeader("vary", "Origin");
    }
    response.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    response.setHeader("access-control-allow-headers", mcpRequest
      ? "authorization,content-type,mcp-protocol-version,mcp-method,mcp-name"
      : "authorization,content-type,idempotency-key");
    if (request.method === "OPTIONS" && (!mcpRequest || isAllowedMcpOrigin(origin))) {
      response.status(204).end();
      return;
    }
    next();
  });

  // The Claude route data plane carries Anthropic payloads with inlined image
  // blocks (multi-MB); keep the management API at the default body limit.
  // Workspace file edits can carry up to 1 MB of content (plus JSON overhead).
  app.use("/v1", express.json({ limit: "64mb" }));
  // ACP prompts carry pasted images as inline base64 (up to 4 × 2 MB).
  app.use("/api/v1/acp/sessions", express.json({ limit: "16mb" }));
  app.use("/api/v1/projects/*/workspace/file", express.json({ limit: "2mb" }));
  app.use("/api/v1/copilot/skills", express.json({ limit: "8mb" }));
  app.use(express.json());

  mountRoutes(app, deps);
  app.use(errorHandler);

  return app;
}

export function createGatewayApp(options: GatewayAppOptions): GatewayApp {
  const jwtSecret = options.jwtSecret;
  const sessionManager = options.sessionManager;
  const apiKeyStore = options.apiKeyStore;
  const eventBus = options.eventBus ?? new ForgeBadgerEventBus();
  const runtimeAuthorizationInvalidator = options.runtimeAuthorizationInvalidator
    ?? new RuntimeAuthorizationInvalidator();

  // DB-backed runtime settings (settings page). The apply hook pushes hot
  // changes into the live process: session name prefix, registration mode
  // (read per request via the getter below) and the dispatch supervisor.
  // mcp_enabled is restart-only (route mounting).
  let dispatchSupervisor: DispatchSupervisor | undefined;
  const runtimeSettings: RuntimeSettingsStore | undefined = options.env
    ? createRuntimeSettingsStore(options.db, {
        env: options.env,
        apply: (effective: RuntimeSettingsEffective) => {
          options.sessionManager.setSessionPrefix(effective.sessionPrefix);
          setGoalCheckSandboxMode(effective.goalCheckSandbox ? "on" : "off");
          setCopilotTeamRoster(effective.copilotTeam);
          setDispatchReviewEnabled(effective.copilotDispatchReview);
          setFleetDeferredApprovals(effective.fleetDeferredApprovals);
          const sandboxWarning = goalCheckSandboxStartupWarning();
          if (sandboxWarning) console.warn(`[gateway] ${sandboxWarning}`);
          // The supervisor only advances already-dispatched work items from
          // CLI completion evidence; it never launches or retries a CLI, so
          // it follows the behavior preference alone.
          const wantSupervisor = effective.pmAutoDispatch;
          if (wantSupervisor && !dispatchSupervisor) {
            dispatchSupervisor = attachDispatchSupervisor({ db: options.db, eventBus });
          } else if (!wantSupervisor && dispatchSupervisor) {
            dispatchSupervisor.stop();
            dispatchSupervisor = undefined;
          }
        }
      })
    : undefined;
  const copilotAgent: AgentStackDeps = {
    db: options.db,
    masterKey: options.masterKey,
    eventBus,
    sessionManager,
    ...(options.adapterCommandRunner ? { adapterCommandRunner: options.adapterCommandRunner } : {}),
    ...(options.llmFetch ? { llmFetch: options.llmFetch } : {})
  };

  const copilotRuntime = startCopilotRuntime(copilotAgent);
  const recoveryReady = copilotRuntime.ready;
  // Operator check that a restart picked up source changes to the Copilot
  // tool registry: the harness loads its registry once at construction, so a
  // stale process silently serves the old surface (discover_tools then cannot
  // return tools that only exist in source). See RUNBOOK §5.
  console.log("[gateway] registered tools:", createPlatformTools().length);
  const feishuChannelRuntime = options.feishuChannelRuntime ?? createNativeFeishuRuntime(options.db,options.masterKey,options.nativeFeishuIO,
    (userId,input)=>buildAgentStack(copilotAgent,userId).orchestrator.recordApprovalDecision({userId,...input,decisionOrigin:'channel'}));
  const telegramChannelRuntime = options.telegramChannelRuntime ?? createNativeTelegramRuntime(options.db,options.masterKey,options.nativeTelegramIO);
  const companionHostRuntime = options.companionHostRuntime
    ?? new CompanionHostRuntime(options.db, options.masterKey, options.companionEnabled === true, {}, copilotAgent);

  const localSingleUser = options.localSingleUser ?? options.env?.FORGEBADGER_LOCAL_SINGLE_USER === true;
  const app = createServer({
    db: options.db,
    jwtSecret,
    masterKey: options.masterKey,
    sessionManager,
    apiKeyStore,
    eventBus,
    appVersion: options.appVersion ?? "0.0.0",
    adapterCommandRunner: options.adapterCommandRunner,
    feishuChannelRuntime,
    telegramChannelRuntime,
    registrationMode: runtimeSettings
      ? () => runtimeSettings.effective().registration
      : options.registrationMode,
    accountRecovery: options.accountRecovery,
    copilotAgent,
    runtimeAuthorizationInvalidator,
    mcpEnabled: runtimeSettings?.effective().mcpEnabled ?? options.mcpEnabled,
    companionEnabled: options.companionEnabled,
    runtimeSettings,
    trustProxy: options.env?.FORGEBADGER_TRUST_PROXY === true,
    localSingleUser,
    localWebOrigin: localSingleUser
      ? localConsoleOrigin(options.env?.FORGEBADGER_WEB_HOST, Number(options.env?.FORGEBADGER_WEB_PORT ?? 18333))
      : undefined
  });

  const server = createHttpServer(app);
  let closed = false;
  attachNotificationPersistence({ db: options.db, eventBus });
  // The automation scheduler runs only when the native Copilot harness is
  // mounted (same gate as the /api/v1/copilot routes).
  const automationScheduler: AutomationScheduler | undefined = copilotAgent
    ? startAutomationScheduler(copilotAgent)
    : undefined;
  // The dispatch supervisor advances PM work items on CLI completion
  // evidence; it requires the auto-dispatch behavior opt-in. The runtime
  // settings applier may already have attached (or detached) it, so only fill
  // in the env-driven default when nothing is attached yet.
  if (!dispatchSupervisor) {
    dispatchSupervisor = options.pmAutoDispatchEnabled
      ? attachDispatchSupervisor({ db: options.db, eventBus })
      : undefined;
  }

  // The Session Server is the single terminal backend; the terminal
  // WebSocket handler relays browser I/O to it over IPC.
  attachTerminalWebSocket({
    server,
    sessionManager,
    jwtSecret,
    db: options.db,
    runtimeAuthorizationInvalidator,
    sessionServerIpcPath: options.sessionServerIpcPath,
    ...(options.sessionServerTokenPath ? { sessionServerTokenPath: options.sessionServerTokenPath } : {}),
    ...(options.sessionServerToken !== undefined
      ? { sessionServerToken: options.sessionServerToken }
      : {})
  });

  attachEventsWebSocket({ server, eventBus, jwtSecret, db: options.db, runtimeAuthorizationInvalidator });
  // Opening the provider connection is intentionally last.
  void feishuChannelRuntime.start().catch(() => {
    console.error("[feishu-runtime] startup failed", { code: "FEISHU_RUNTIME_START_FAILED" });
  });
  void telegramChannelRuntime.start().catch(() => {
    console.error("[telegram-runtime] startup failed", { code: "TELEGRAM_RUNTIME_START_FAILED" });
  });
  void companionHostRuntime.start().catch(() => {
    console.error("[companion-runtime] startup failed", { code: "COMPANION_RELAY_UNAVAILABLE" });
  });

  return {
    app,
    server,
    sessionManager,
    apiKeyStore,
    eventBus,
    recoveryReady,
    async close() {
      if (closed) {
        return;
      }
      closed = true;

      const failures: unknown[] = [];
      const httpCloseResult = beginServerClose(server).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error })
      );
      await runShutdownStage(failures, () => typeof app.locals.stopDelivery === "function" ? app.locals.stopDelivery() : undefined);
      await runShutdownStage(failures, () => typeof app.locals.stopAcp === "function" ? app.locals.stopAcp() : undefined);
      await runShutdownStage(failures, () => feishuChannelRuntime.stop());
      await runShutdownStage(failures, () => telegramChannelRuntime.stop());
      await runShutdownStage(failures, () => companionHostRuntime.stop());
      automationScheduler?.stop();
      dispatchSupervisor?.stop();
      await runShutdownStage(failures, () => copilotRuntime.stop());
      const httpResult = await httpCloseResult;
      if (!httpResult.ok) {
        failures.push(httpResult.error);
      }
      await runShutdownStage(failures, () => options.db.close());

      if (failures.length > 0) {
        throw new AggregateError(failures, "GATEWAY_SHUTDOWN_FAILED");
      }
    }
  };
}

async function runShutdownStage(
  failures: unknown[],
  stage: () => unknown | Promise<unknown>
): Promise<void> {
  try {
    await stage();
  } catch (error) {
    failures.push(error);
  }
}

function beginServerClose(server: Server, timeoutMs = 5_000): Promise<void> {
  if (!server.listening) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      finish();
    }, Math.max(1, timeoutMs));
    server.close((error) => {
      if (error) {
        finish(error);
        return;
      }
      finish();
    });
  });
}

export function isAllowedLocalWebOrigin(origin: string | undefined): origin is string {
  if (!origin) {
    return false;
  }

  try {
    const url = new URL(origin);
    return (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}
