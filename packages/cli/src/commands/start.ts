import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  inspectRuntimeConfig,
  loadOrCreateRuntimeConfig,
  type LoadRuntimeConfigOptions,
  type RuntimeConfig,
  type RuntimeConfigInspection
} from "../runtime/config.js";
import {
  checkCliDependencies,
  type CliCommandRunner,
  type CliDependencyStatus,
  type NativeModuleLoader,
  type NodePtyLoader
} from "../runtime/dependency-check.js";
import { resolveInstalledPaths, type InstalledPaths } from "../runtime/paths.js";
import { assertPortAvailable, buildBrowserUrl } from "../runtime/ports.js";
import { installShutdownHandlers, spawnNode, type ShutdownCleanup } from "../runtime/processes.js";
import {
  prepareWebRuntime,
  type PreparedWebRuntime,
  type PrepareWebRuntimeOptions,
  writeWebRuntimeConfig,
  type WriteWebRuntimeConfigOptions
} from "../runtime/web-runtime.js";
import { writeForgeBadgerInstallBanner } from "../ui/install-banner.js";

interface OutputWriter {
  write(chunk: string): unknown;
}

export interface RunStartOptions extends LoadRuntimeConfigOptions {
  openBrowser?: boolean;
  local?: boolean;
  openUrl?: (url: string) => Promise<boolean>;
  loadConfig?: (options: LoadRuntimeConfigOptions) => Promise<RuntimeConfig>;
  inspectConfig?: (options: LoadRuntimeConfigOptions) => Promise<RuntimeConfigInspection>;
  dependencyChecker?: (
    runner?: CliCommandRunner,
    loadNodePty?: NodePtyLoader,
    loadBetterSqlite3?: NativeModuleLoader
  ) => Promise<CliDependencyStatus[]>;
  dependencyRunner?: CliCommandRunner;
  loadNodePty?: NodePtyLoader;
  loadBetterSqlite3?: NativeModuleLoader;
  resolvePaths?: () => InstalledPaths;
  checkPort?: (host: string, port: number) => Promise<void>;
  prepareWebRuntime?: (options: PrepareWebRuntimeOptions) => Promise<PreparedWebRuntime>;
  writeRuntimeConfig?: (options: WriteWebRuntimeConfigOptions) => Promise<string>;
  spawn?: (entry: string, env: NodeJS.ProcessEnv) => ChildProcess;
  installShutdown?: (children: ChildProcess[]) => ShutdownCleanup | void;
  isTTY?: boolean;
  stdout?: OutputWriter;
}

interface ChildResult {
  child: ChildProcess;
  type: "error" | "exit" | "close";
  code: number | null;
  error?: Error;
}

const WEB_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "USER",
  "USERNAME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "NODE_ENV",
  "NODE_OPTIONS",
  "SYSTEMROOT",
  "COMSPEC"
] as const;

export async function runStart(options: RunStartOptions = {}): Promise<number> {
  const loadConfig = options.loadConfig ?? loadOrCreateRuntimeConfig;
  const resolvePaths = options.resolvePaths ?? resolveInstalledPaths;
  const checkPort = options.checkPort ?? assertPortAvailable;
  const prepareRuntime = options.prepareWebRuntime ?? prepareWebRuntime;
  const writeRuntimeConfig = options.writeRuntimeConfig ?? writeWebRuntimeConfig;
  const spawnProcess = options.spawn ?? spawnNode;
  const installShutdown = options.installShutdown ?? installShutdownHandlers;
  const stdout = options.stdout ?? process.stdout;
  const env = options.env ?? process.env;
  const isTTY = options.isTTY ?? process.stdin.isTTY === true;

  writeForgeBadgerInstallBanner(stdout, { isTTY, env });

  await maybeRunFirstStartPreflight(options, stdout);

  const config = await loadConfig(toRuntimeConfigOptions(options));
  const paths = resolvePaths();
  assertDistinctBindEndpoints(config);

  const gatewayUrl = buildBrowserUrl(config.gateway.host, config.gateway.port);
  const webUrl = buildBrowserUrl(config.web.host, config.web.port);
  const publicUrl = resolvePublicUrl(env.FORGEBADGER_PUBLIC_URL);
  const localSingleUser = Boolean(options.local);
  if (localSingleUser) {
    if (publicUrl) {
      throw new Error("--local cannot be combined with FORGEBADGER_PUBLIC_URL");
    }
    if (!isLoopbackBindHost(config.gateway.host) || !isLoopbackBindHost(config.web.host)) {
      throw new Error("--local mode requires loopback bind hosts (127.0.0.1, localhost, or ::1)");
    }
  }

  await checkPort(config.gateway.host, config.gateway.port);
  await checkPort(config.web.host, config.web.port);

  const webRuntime = await prepareRuntime({
    installedWebServerEntry: paths.webServerEntry,
    runtimeWebDir: path.join(config.stateDir, "runtime", "web")
  });

  try {
    // Behind a same-origin reverse proxy the browser must call the proxy, not
    // the loopback listener; the child processes keep using the loopback URL.
    await writeRuntimeConfig({ webPublicDir: webRuntime.webPublicDir, gatewayBaseUrl: publicUrl ?? gatewayUrl });
  } catch (error) {
    throw new Error(`Unable to write Web runtime config to ${webRuntime.webPublicDir}: ${formatError(error)}`, {
      cause: error
    });
  }

  const gateway = spawnProcess(
    paths.gatewayEntry,
    buildGatewayEnv(config, gatewayUrl, publicUrl !== undefined, localSingleUser)
  );
  const web = spawnProcess(webRuntime.webServerEntry, buildWebEnv(config, gatewayUrl));
  const children = [gateway, web];
  const childResult = waitForFirstChildResult(children);
  const cleanupShutdown = installShutdown(children) ?? noop;

  try {
    stdout.write(`ForgeBadger Web Console: ${webUrl}\n`);
    stdout.write(`ForgeBadger Gateway: ${gatewayUrl}\n`);
    if (localSingleUser) {
      stdout.write("ForgeBadger Local Single-User Mode: enabled (loopback only)\n");
    }
    if (publicUrl) {
      stdout.write(`ForgeBadger Public URL: ${publicUrl} (served by your reverse proxy)\n`);
    }
    if (options.openBrowser) {
      const targetUrl = publicUrl ?? webUrl;
      const startup = new AbortController();
      const opener = options.openUrl ?? (async (url: string) =>
        await waitForConsole(webUrl, gatewayUrl, startup.signal) && launchBrowser(url));
      const opened = await Promise.race([
        opener(targetUrl).catch(() => false),
        childResult.then(() => { startup.abort(); })
      ]);
      if (opened) {
        stdout.write(`Opened browser at ${targetUrl}\n`);
      } else if (opened === false) {
        stdout.write(`Could not open the console automatically. When startup is complete, open ${targetUrl}.\n`);
      }
    }

    const result = await childResult;
    terminateSiblings(children, result.child);

    if (result.type === "error") {
      throw result.error ?? new Error("ForgeBadger child process failed to spawn");
    }

    return result.code ?? 1;
  } finally {
    cleanupShutdown();
  }
}

async function maybeRunFirstStartPreflight(
  options: RunStartOptions,
  stdout: OutputWriter
): Promise<void> {
  // An injected loadConfig marks an embedded/test run; never probe the real
  // home directory in that case. Explicitly injected inspectConfig opts in.
  const inspectConfig =
    options.inspectConfig ?? (options.loadConfig ? undefined : inspectRuntimeConfig);
  if (!inspectConfig) {
    return;
  }
  const inspection = await inspectConfig(toRuntimeConfigOptions(options));
  if (inspection.initialized) {
    return;
  }

  const checker = options.dependencyChecker ?? checkCliDependencies;
  const dependencies = await checker(options.dependencyRunner, options.loadNodePty, options.loadBetterSqlite3);
  stdout.write(formatFirstStartPreflight(dependencies));
}

export function formatFirstStartPreflight(dependencies: CliDependencyStatus[]): string {
  const lines: string[] = [];
  for (const item of dependencies) {
    if (item.required && !item.available) {
      lines.push(`warning: ${item.error ?? `${item.name} is not available`}`);
    }
  }

  const aiClis = dependencies.filter((item) => item.group === "ai-cli");
  const availableAiClis = aiClis.filter((item) => item.available);
  if (aiClis.length > 0 && availableAiClis.length === 0) {
    lines.push("No AI CLI detected on PATH. Install at least one to create sessions:");
    for (const item of aiClis) {
      if (item.installHint) {
        lines.push(`  ${item.name}: ${item.installHint}`);
      }
    }
  } else if (availableAiClis.length > 0) {
    lines.push(`Detected AI CLIs: ${availableAiClis.map((item) => item.name).join(", ")}`);
  }

  if (lines.length === 0) {
    return "";
  }
  return `First-run environment check:\n${lines.map((line) => ` ${line}`).join("\n")}\n`;
}

function toRuntimeConfigOptions(options: RunStartOptions): LoadRuntimeConfigOptions {  const runtimeOptions: LoadRuntimeConfigOptions = {};
  if (options.stateDir !== undefined) {
    runtimeOptions.stateDir = options.stateDir;
  }
  if (options.gatewayPort !== undefined) {
    runtimeOptions.gatewayPort = options.gatewayPort;
  }
  if (options.webPort !== undefined) {
    runtimeOptions.webPort = options.webPort;
  }
  if (options.host !== undefined) {
    runtimeOptions.host = options.host;
  }
  if (options.env !== undefined) {
    runtimeOptions.env = options.env;
  }
  if (options.homeDir !== undefined) {
    runtimeOptions.homeDir = options.homeDir;
  }
  return runtimeOptions;
}

/**
 * FORGEBADGER_PUBLIC_URL is the HTTPS origin of a reverse proxy that serves
 * both the Web console and the Gateway (the LAN team-hub topology). Anything
 * other than a bare HTTPS origin is refused so a typo cannot silently point
 * browsers at the wrong place or downgrade them to plain HTTP.
 */
export function resolvePublicUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("FORGEBADGER_PUBLIC_URL must be an HTTPS origin such as https://forge.lan");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("FORGEBADGER_PUBLIC_URL must be an HTTPS origin such as https://forge.lan");
  }
  return url.origin;
}

function isLoopbackBindHost(host: string): boolean {
  const normalized = normalizeBindHost(host);
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
}

async function waitForConsole(webUrl: string, gatewayUrl: string, shutdown: AbortSignal): Promise<boolean> {
  const deadline = AbortSignal.any([shutdown, AbortSignal.timeout(20_000)]);
  const urls = [`${webUrl}/login`, `${gatewayUrl}/api/v1/health`];
  while (!deadline.aborted) {
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(1_000)]);
    const ready = await Promise.all(urls.map(async (url) => {
      const response = await fetch(url, { method: "HEAD", signal, redirect: "error" });
      return response.ok;
    })).then(results => results.every(Boolean), () => false);
    if (ready) return true;
    await delay(250, undefined, { signal: deadline }).catch(() => undefined);
  }
  return false;
}

export async function launchBrowser(url: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  if (parsed.protocol === "http:" && !isLoopbackBindHost(parsed.hostname)) {
    return false;
  }

  const command =
    process.platform === "darwin"
      ? { file: "open", args: [parsed.href] }
      : process.platform === "win32"
        ? { file: "rundll32.exe", args: ["url.dll,FileProtocolHandler", parsed.href] }
        : { file: "xdg-open", args: [parsed.href] };

  return new Promise((resolve) => {
    try {
      const child = spawn(command.file, command.args, {
        detached: true,
        stdio: "ignore"
      });
      child.once("error", () => resolve(false));
      child.once("close", (code) => resolve(code === 0));
      child.unref();
    } catch {
      resolve(false);
    }
  });
}

function buildGatewayEnv(
  config: RuntimeConfig,
  gatewayUrl: string,
  behindProxy = false,
  localSingleUser = false
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    // A public URL means a local reverse proxy fronts the Gateway; let it
    // trust that proxy's forwarding headers unless the operator decided.
    ...(behindProxy && process.env.FORGEBADGER_TRUST_PROXY === undefined ? { FORGEBADGER_TRUST_PROXY: "true" } : {}),
    ...(localSingleUser ? { FORGEBADGER_LOCAL_SINGLE_USER: "true" } : {}),
    FORGEBADGER_WEB_HOST: config.web.host,
    FORGEBADGER_WEB_PORT: String(config.web.port),
    FORGEBADGER_HOST: config.gateway.host,
    FORGEBADGER_PORT: String(config.gateway.port),
    FORGEBADGER_STATE_DIR: config.stateDir,
    FORGEBADGER_DB_PATH: config.dbPath,
    FORGEBADGER_MASTER_KEY: config.secrets.masterKey,
    FORGEBADGER_JWT_SECRET: config.secrets.jwtSecret,
    FORGEBADGER_GATEWAY_URL: gatewayUrl
  };
}

function buildWebEnv(config: RuntimeConfig, gatewayUrl: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of WEB_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }

  return {
    ...env,
    HOSTNAME: config.web.host,
    PORT: String(config.web.port),
    FORGEBADGER_GATEWAY_URL: gatewayUrl
  };
}

function assertDistinctBindEndpoints(config: RuntimeConfig): void {
  if (config.gateway.host === config.web.host && config.gateway.port === config.web.port) {
    throw new Error(`Gateway and Web cannot use the same bind endpoint: ${formatBindEndpoint(config.gateway.host, config.gateway.port)}`);
  }
  if (config.gateway.port === config.web.port && bindHostsOverlap(config.gateway.host, config.web.host)) {
    throw new Error(
      `Gateway and Web cannot use overlapping bind endpoints: ${formatBindEndpoint(config.gateway.host, config.gateway.port)} and ${formatBindEndpoint(config.web.host, config.web.port)}`
    );
  }
}

function formatBindEndpoint(host: string, port: number): string {
  if (host.startsWith("[") && host.endsWith("]")) {
    return `${host}:${port}`;
  }
  if (host.includes(":")) {
    return `[${host}]:${port}`;
  }
  return `${host}:${port}`;
}

function bindHostsOverlap(firstHost: string, secondHost: string): boolean {
  if (isWildcardBindHost(firstHost) || isWildcardBindHost(secondHost)) {
    return true;
  }

  const firstAliases = bindHostAliases(firstHost);
  const secondAliases = bindHostAliases(secondHost);
  return firstAliases.some((alias) => secondAliases.includes(alias));
}

function normalizeBindHost(host: string): string {
  return host.toLowerCase().replace(/^\[(.*)]$/, "$1");
}

function isWildcardBindHost(host: string): boolean {
  const normalized = normalizeBindHost(host);
  return normalized === "0.0.0.0" || normalized === "::";
}

function bindHostAliases(host: string): string[] {
  const normalized = normalizeBindHost(host);
  if (normalized === "localhost") {
    return ["localhost", "127.0.0.1", "::1"];
  }
  return [normalized];
}

function waitForFirstChildResult(children: ChildProcess[]): Promise<ChildResult> {
  return new Promise((resolve) => {
    const cleanupCallbacks: Array<() => void> = [];
    let settled = false;

    const settle = (result: ChildResult) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupChildListeners(cleanupCallbacks);
      resolve(result);
    };

    for (const child of children) {
      const onError = (error: Error) => {
        settle({ child, type: "error", code: null, error });
      };
      const onExit = (code: number | null) => {
        settle({ child, type: "exit", code });
      };
      const onClose = (code: number | null) => {
        settle({ child, type: "close", code });
      };

      child.once("error", onError);
      child.once("exit", onExit);
      child.once("close", onClose);
      cleanupCallbacks.push(() => {
        child.off("error", onError);
        child.off("exit", onExit);
        child.off("close", onClose);
      });
    }
  });
}

function cleanupChildListeners(cleanupCallbacks: Array<() => void>): void {
  for (const cleanup of cleanupCallbacks) {
    cleanup();
  }
}

function terminateSiblings(children: ChildProcess[], finishedChild: ChildProcess): void {
  for (const child of children) {
    if (child !== finishedChild && !child.killed) {
      child.kill("SIGTERM");
    }
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function noop(): void {}
