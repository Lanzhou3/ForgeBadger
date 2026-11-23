import { lookup } from "node:dns/promises";
import { accessSync, constants, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { checkAdapterCommand, runCommand, type CommandRunner } from "../lib/dependency-check.js";
import { adapterIds } from "../lib/adapter-ids.js";
import { getAdapterDefinition, type AdapterId } from "./adapter-discovery.js";
import { assertResolvedPublicHttpsEndpoint, type OutboundHostResolver } from "./network-policy.js";

export type AdapterUpdateState = "missing" | "check_failed" | "up_to_date" | "update_available";

export interface AdapterUpdateStatus {
  id: AdapterId;
  state: AdapterUpdateState;
  installedVersion?: string;
  latestVersion?: string;
  latestSource?: "npm" | "homebrew" | "official";
  command: string;
  installCommand: string;
  installRequiresNode?: string;
  error?: string;
}

export interface AdapterUpdateResult {
  id: AdapterId;
  previousVersion: string;
  installedVersion: string;
  latestVersion: string;
  command: string;
  versionStillBehind: boolean;
}

export interface AdapterInstallResult {
  id: AdapterId;
  command: string;
  installedVersion?: string;
  commandAvailable: boolean;
}

export interface AdapterUpdateDependencies {
  runner?: CommandRunner;
  fetcher?: typeof fetch;
  resolveHost?: OutboundHostResolver;
  resolveExecutable?: (command: string) => string | undefined;
  nodeVersion?: string;
}

export type AdapterUpdateFailureReason = "timeout" | "network" | "permission" | "install_method" | "cleanup_uncertain";

export class AdapterUpdateError extends Error {
  constructor(message: string, readonly statusCode: number, readonly reason?: AdapterUpdateFailureReason) {
    super(message);
  }
}

interface AdapterUpdateConfig {
  npmPackage?: string;
  updateCommand?: "npm";
  args: string[];
  installArgs: string[];
  installCommand?: string;
  minNode?: string;
  /**
   * Human-readable engines range. The check itself only enforces `minNode`, so
   * this is what the user is shown when the host Node cannot run the CLI.
   */
  nodeRange?: string;
}

const MCODE_NPM_INSTALL_ARGS = [
  "install", "-g", "@minimax-ai/code@latest",
  "--registry=https://registry.npmjs.org/",
  "--ignore-scripts=false",
  "--include=optional",
  "--allow-scripts=@minimax-ai/code,better-sqlite3"
];

const OPENCODE_NPM_INSTALL_ARGS = [
  "install", "-g", "@opencode/cli",
  "--ignore-scripts=false",
  "--include=optional",
  "--allow-scripts=@opencode/cli"
];

const GROK_NPM_INSTALL_ARGS = [
  "install", "-g", "@xai-official/grok",
  "--ignore-scripts=false",
  "--include=optional",
  "--allow-scripts=@xai-official/grok"
];

const updateConfig: Record<AdapterId, AdapterUpdateConfig> = {
  claude: { npmPackage: "@anthropic-ai/claude-code", args: ["update"], installArgs: ["install", "-g", "@anthropic-ai/claude-code"] },
  // OpenCode 2 publishes `@opencode/cli`, whose platform binary arrives through
  // a required postinstall script. npm 12 blocks unapproved scripts by default,
  // so the install opts back in and keeps the optional platform packages. The
  // self-updater re-runs npm without that opt-in, replacing the real binary
  // with the tarball's "postinstall was not run" stub; update through the same
  // documented npm command as the install instead.
  opencode: {
    npmPackage: "@opencode/cli",
    updateCommand: "npm",
    args: OPENCODE_NPM_INSTALL_ARGS,
    installArgs: OPENCODE_NPM_INSTALL_ARGS
  },
  codex: { npmPackage: "@openai/codex", args: ["update"], installArgs: ["install", "-g", "@openai/codex"] },
  kimi: { npmPackage: "@moonshot-ai/kimi-code", args: ["upgrade", "--yes"], installArgs: ["install", "-g", "@moonshot-ai/kimi-code"], minNode: "22.19.0" },
  pi: { npmPackage: "@earendil-works/pi-coding-agent", args: ["update", "--self"], installArgs: ["install", "-g", "--ignore-scripts", "@earendil-works/pi-coding-agent"], minNode: "22.19.0" },
  // `mcode update` requires a TTY confirmation and otherwise only prints
  // instructions (verified in official npm 0.7.4). Use the documented npm
  // install command for non-interactive updates as well. better-sqlite3 is an
  // optional native dependency, so the install
  // must opt into optional packages AND approve exactly those two lifecycle
  // scripts — npm 12 blocks unapproved scripts by default and the CLI then
  // fails at startup with a missing-better_sqlite3.node binding. The explicit
  // registry also matters for mirrors.
  mcode: {
    npmPackage: "@minimax-ai/code",
    updateCommand: "npm",
    args: MCODE_NPM_INSTALL_ARGS,
    installArgs: MCODE_NPM_INSTALL_ARGS,
    minNode: "22.19.0",
    nodeRange: ">=22.19.0 <23 || >=24.2.0 <27"
  },
  // Grok Build publishes `@xai-official/grok`, whose postinstall copies the
  // real binary from the matching platform package into ~/.grok/bin/.
  // `grok update` is the in-place updater of the official installer; like
  // OpenCode's self-updater its npm handling is unverified for npm installs,
  // so update through the documented npm command with the script opt-in.
  grok: {
    npmPackage: "@xai-official/grok",
    updateCommand: "npm",
    args: GROK_NPM_INSTALL_ARGS,
    installArgs: GROK_NPM_INSTALL_ARGS
  },
  // Antigravity CLI is a standalone native binary distributed via its official
  // installer script and updated in-place via `agy update`.
  agy: {
    args: ["update"],
    installArgs: [],
    installCommand: process.platform === "win32"
      ? "irm https://antigravity.google/cli/install.ps1 | iex"
      : "curl -fsSL https://antigravity.google/cli/install.sh | bash"
  }
};

const ADAPTER_IDS: AdapterId[] = [...adapterIds];
const VERSION_PATTERN = /(?:^|[^\d])v?(\d+)\.(\d+)\.(\d+)(?:-([\da-z.-]+))?/i;
// The binaries are host-wide, so serialize each CLI across users and routes.
// Different CLI packages can be installed or updated independently.
const cliOperationsInProgress = new Set<AdapterId>();

export async function checkAdapterUpdates(
  dependencies: AdapterUpdateDependencies = {}
): Promise<AdapterUpdateStatus[]> {
  return Promise.all(ADAPTER_IDS.map((id) => checkAdapterUpdate(id, dependencies)));
}

export async function checkAdapterUpdate(
  id: AdapterId,
  dependencies: AdapterUpdateDependencies = {}
): Promise<AdapterUpdateStatus> {
  const definition = getAdapterDefinition(id);
  const command = formatCommand(id);
  const installCommand = formatInstallCommand(id);
  const local = await checkAdapterCommand(definition.command, definition.versionArgs, dependencies.runner, safeCommandOptions());
  if (!local.available) {
    const installRequiresNode = await requiredNodeVersion(id, dependencies);
    return {
      id,
      state: local.checkFailed ? "check_failed" : "missing",
      command,
      installCommand,
      ...(installRequiresNode ? { installRequiresNode } : {}),
      error: local.checkFailed ? "Installed version check failed" : "CLI command not found"
    };
  }

  const installedVersion = parseVersion(local.version);
  if (!installedVersion) {
    return { id, state: "check_failed", command, installCommand, error: "Installed version could not be read" };
  }

  try {
    const latestSource = id === "kimi" || id === "agy"
      ? "official"
      : isHomebrewOpenCode(id, dependencies)
        ? "homebrew"
        : "npm";
    const latestVersion = latestSource === "homebrew"
      ? await fetchHomebrewOpenCodeVersion(dependencies)
      : id === "kimi"
        ? await fetchKimiVersion(installedVersion, dependencies)
        : id === "agy"
          ? await fetchAgyVersion(dependencies)
          : await fetchLatestVersion(id, dependencies);
    return {
      id,
      state: compareVersions(installedVersion, latestVersion) < 0 ? "update_available" : "up_to_date",
      installedVersion,
      latestVersion,
      latestSource,
      command: formatUpdateCommand(id, latestSource, latestVersion),
      installCommand
    };
  } catch {
    return { id, state: "check_failed", installedVersion, command, installCommand, error: "Latest version check failed" };
  }
}

export async function updateAdapter(
  id: AdapterId,
  dependencies: AdapterUpdateDependencies = {}
): Promise<AdapterUpdateResult> {
  if (cliOperationsInProgress.has(id)) throw new AdapterUpdateError("This CLI already has an install or update in progress", 409);
  cliOperationsInProgress.add(id);
  let cleanupUncertain = false;
  try {
    const before = await checkAdapterUpdate(id, dependencies);
    if (before.state !== "update_available" || !before.installedVersion || !before.latestVersion) {
      throw new AdapterUpdateError(
        before.state === "up_to_date" ? "CLI is already up to date" : "CLI update availability could not be verified",
        before.state === "up_to_date" ? 409 : 503
      );
    }
    const definition = getAdapterDefinition(id);
    const command = updateCommand(id, before.latestSource);
    if (command === "npm") await assertNpmInstallationAvailable(id, dependencies);
    const result = await (dependencies.runner ?? runCommand)(command, updateArgs(id, before.latestSource, before.latestVersion), {
      // The standalone Codex installer allows 300s per download and may retry
      // via GitHub. A 180s outer deadline killed healthy large downloads.
      // OpenCode's npm install pulls a ~250MB platform binary through its
      // postinstall's nested npm and only links the bin shim afterwards; the
      // 300s deadline killed cold downloads mid-reify, wiping a working shim.
      timeoutMs: id === "codex" || id === "opencode" ? 900_000 : id === "agy" || command === "npm" ? 300_000 : 180_000,
      maxOutputBytes: 16 * 1024,
      killGraceMs: 5000,
      killProcessTree: true,
      ...safeCommandOptions()
    });
    if (result.processTreeCleanupUncertain) {
      cleanupUncertain = true;
      throw new AdapterUpdateError("CLI update timed out and cleanup could not be verified; restart Gateway before retrying", 503, "cleanup_uncertain");
    }
    if (result.exitCode !== 0) {
      throw commandFailure("update", result);
    }
    const after = await checkAdapterCommand(definition.command, definition.versionArgs, dependencies.runner, safeCommandOptions());
    const installedVersion = parseVersion(after.version);
    if (!after.available || !installedVersion) {
      throw new AdapterUpdateError("CLI version could not be verified after update", 502);
    }
    if (id === "opencode" && before.latestSource === "homebrew" && compareVersions(installedVersion, before.latestVersion) < 0) {
      throw new AdapterUpdateError("OpenCode Homebrew upgrade did not reach the target version", 502);
    }
    return {
      id,
      previousVersion: before.installedVersion,
      installedVersion,
      latestVersion: before.latestVersion,
      command: before.command,
      versionStillBehind: compareVersions(installedVersion, before.latestVersion) < 0
    };
  } finally {
    if (!cleanupUncertain) cliOperationsInProgress.delete(id);
  }
}

export async function installAdapter(
  id: AdapterId,
  dependencies: AdapterUpdateDependencies = {}
): Promise<AdapterInstallResult> {
  if (cliOperationsInProgress.has(id)) throw new AdapterUpdateError("This CLI already has an install or update in progress", 409);
  cliOperationsInProgress.add(id);
  let cleanupUncertain = false;
  try {
    const definition = getAdapterDefinition(id);
    const before = await checkAdapterCommand(definition.command, definition.versionArgs, dependencies.runner, safeCommandOptions());
    if (before.available) throw new AdapterUpdateError("CLI is already installed", 409);
    if (before.checkFailed) throw new AdapterUpdateError("CLI installation state could not be verified", 503);
    if (!updateConfig[id].npmPackage) {
      throw new AdapterUpdateError(
        "Antigravity CLI must be installed using its official installer script",
        409,
        "install_method"
      );
    }
    await assertNpmInstallationAvailable(id, dependencies);
    const result = await (dependencies.runner ?? runCommand)("npm", updateConfig[id].installArgs, {
      // A first-time OpenCode install is always a cold ~250MB download through
      // the postinstall's nested npm; 300s left a stub binary and no shim.
      timeoutMs: id === "opencode" ? 900_000 : 300_000,
      maxOutputBytes: 16 * 1024,
      killGraceMs: 5000,
      killProcessTree: true,
      ...safeCommandOptions()
    });
    if (result.processTreeCleanupUncertain) {
      cleanupUncertain = true;
      throw new AdapterUpdateError("CLI install timed out and cleanup could not be verified; restart Gateway before retrying", 503, "cleanup_uncertain");
    }
    if (result.exitCode !== 0) throw commandFailure("install", result);
    const after = await checkAdapterCommand(definition.command, definition.versionArgs, dependencies.runner, safeCommandOptions());
    const installedVersion = parseVersion(after.version);
    return {
      id,
      command: formatInstallCommand(id),
      commandAvailable: after.available,
      ...(after.available && installedVersion ? { installedVersion } : {})
    };
  } finally {
    if (!cleanupUncertain) cliOperationsInProgress.delete(id);
  }
}

function commandFailure(action: "install" | "update", result: { exitCode: number; stdout: string; stderr: string }): AdapterUpdateError {
  if (result.exitCode === 124) return new AdapterUpdateError(`CLI ${action} timed out`, 502, "timeout");
  // Only return fixed classifications. Subprocess output can contain secrets,
  // proxy credentials or local paths and must never enter operation records.
  const output = `${result.stderr}\n${result.stdout}`;
  if (/EACCES|EPERM|permission denied|access is denied/i.test(output)) {
    return new AdapterUpdateError(`CLI ${action} permission denied`, 502, "permission");
  }
  if (/could not detect.*installation method|update.*not available.*debug builds/i.test(output)) {
    return new AdapterUpdateError("CLI installation method does not support self-update", 502, "install_method");
  }
  if (/curl: \(\d+\)|ENOTFOUND|ECONNRESET|ETIMEDOUT|fetch failed|failed to (fetch|download)|could not resolve host/i.test(output)) {
    return new AdapterUpdateError(`CLI ${action} download failed`, 502, "network");
  }
  return new AdapterUpdateError(`Official CLI ${action} command failed`, 502);
}

function formatCommand(id: AdapterId): string {
  return [updateCommand(id, undefined), ...updateConfig[id].args].join(" ");
}

function updateCommand(id: AdapterId, latestSource: AdapterUpdateStatus["latestSource"]): string {
  // A Homebrew OpenCode install must stay on its self-updater; every other
  // installation is updated through npm so the platform-binary postinstall
  // script is approved.
  if (id === "opencode" && latestSource === "homebrew") return getAdapterDefinition(id).command;
  return updateConfig[id].updateCommand ?? getAdapterDefinition(id).command;
}

function updateArgs(id: AdapterId, latestSource: AdapterUpdateStatus["latestSource"], latestVersion: string): string[] {
  return id === "opencode" && latestSource === "homebrew"
    ? ["upgrade", latestVersion, "--method", "brew"]
    : updateConfig[id].args;
}

function formatUpdateCommand(id: AdapterId, latestSource: AdapterUpdateStatus["latestSource"], latestVersion: string): string {
  return [updateCommand(id, latestSource), ...updateArgs(id, latestSource, latestVersion)].join(" ");
}

function formatInstallCommand(id: AdapterId): string {
  const config = updateConfig[id];
  if (!config.npmPackage) {
    if (id === "agy") {
      return process.platform === "win32"
        ? "irm https://antigravity.google/cli/install.ps1 | iex"
        : "curl -fsSL https://antigravity.google/cli/install.sh | bash";
    }
    return config.installCommand ?? "";
  }
  return ["npm", ...config.installArgs].join(" ");
}

async function assertNpmInstallationAvailable(id: AdapterId, dependencies: AdapterUpdateDependencies): Promise<void> {
  if (await requiredNodeVersion(id, dependencies)) {
    const range = updateConfig[id].nodeRange;
    throw new AdapterUpdateError(
      `CLI npm installation requires Node.js ${range ?? `${updateConfig[id].minNode} or later`}`, 409
    );
  }
  const npm = await checkAdapterCommand("npm", ["--version"], dependencies.runner, {
    timeoutMs: 10_000, ...safeCommandOptions()
  });
  if (!npm.available) throw new AdapterUpdateError("npm is not available on the Gateway host", 503);
}

async function requiredNodeVersion(
  id: AdapterId,
  dependencies: AdapterUpdateDependencies
): Promise<string | undefined> {
  const required = updateConfig[id].minNode;
  if (!required) return undefined;
  const actual = dependencies.nodeVersion ?? (await checkAdapterCommand(
    "node", ["--version"], dependencies.runner, { timeoutMs: 10_000, ...safeCommandOptions() }
  )).version;
  const parsed = parseVersion(actual);
  return parsed && compareVersions(parsed, required) >= 0 ? undefined : required;
}

const UPDATE_ENV_KEYS = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
  "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "PNPM_HOME",
  "NPM_CONFIG_PREFIX", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "CODEX_HOME", "KIMI_CODE_HOME", "PI_CODING_AGENT_DIR", "ANTIGRAVITY_CLI_HOME", "DISABLE_UPDATES",
  "KIMI_CODE_NO_AUTO_UPDATE", "KIMI_CODE_UPDATE_CHANNEL", "KIMI_CODE_OAUTH_HOST", "KIMI_OAUTH_HOST"
]);

function updateEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(source).filter(([key, value]) => value !== undefined && UPDATE_ENV_KEYS.has(key.toUpperCase()))
  );
}

function safeCommandOptions(): { cwd: string; env: NodeJS.ProcessEnv } {
  return { cwd: homedir(), env: updateEnvironment(process.env) };
}

function isHomebrewOpenCode(id: AdapterId, dependencies: AdapterUpdateDependencies): boolean {
  if (id !== "opencode" || process.platform === "win32") return false;
  const resolver = dependencies.resolveExecutable ?? (dependencies.runner ? () => undefined : resolveExecutableOnPath);
  const executable = resolver("opencode");
  return executable !== undefined && /(?:^|[\\/])Cellar[\\/]opencode[\\/]/.test(executable);
}

function resolveExecutableOnPath(command: string): string | undefined {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, command);
    try {
      accessSync(candidate, constants.X_OK);
      return realpathSync(candidate);
    } catch {
      // Continue through PATH until the same executable spawn would use is found.
    }
  }
  return undefined;
}

async function fetchHomebrewOpenCodeVersion(dependencies: AdapterUpdateDependencies): Promise<string> {
  const options = safeCommandOptions();
  const result = await (dependencies.runner ?? runCommand)("brew", ["info", "--json=v2", "opencode"], {
    timeoutMs: 10_000,
    maxOutputBytes: 64 * 1024,
    ...options,
    env: { ...options.env, HOMEBREW_NO_AUTO_UPDATE: "1" }
  });
  if (result.exitCode !== 0) throw new Error("Homebrew formula check failed");
  const data = JSON.parse(result.stdout) as { formulae?: Array<{ name?: unknown; full_name?: unknown }> };
  const formula = data.formulae?.find((item) => item.name === "opencode")?.full_name;
  let version: unknown;
  if (formula === "anomalyco/tap/opencode") {
    const body = await fetchPublicText(
      "https://raw.githubusercontent.com/anomalyco/homebrew-tap/master/opencode.rb", dependencies, 32 * 1024
    );
    version = /^\s*version\s+"([^"]+)"\s*$/m.exec(body)?.[1];
  } else if (formula === "homebrew/core/opencode" || formula === "opencode") {
    const body = await fetchPublicText("https://formulae.brew.sh/api/formula/opencode.json", dependencies);
    version = (JSON.parse(body) as { versions?: { stable?: unknown } }).versions?.stable;
  } else {
    throw new Error("Unsupported Homebrew OpenCode formula");
  }
  const parsed = parseVersion(version);
  if (!parsed || parsed !== version) throw new Error("Homebrew formula version is invalid");
  return parsed;
}

async function fetchLatestVersion(id: AdapterId, dependencies: AdapterUpdateDependencies): Promise<string> {
  const npmPackage = updateConfig[id].npmPackage;
  if (!npmPackage) {
    throw new Error(`No npm package configured for ${id}`);
  }
  const packageName = npmPackage.replace("/", "%2F");
  const url = `https://registry.npmjs.org/${packageName}/latest`;
  const body = await fetchPublicText(url, dependencies);
  const version = (JSON.parse(body) as { version?: unknown }).version;
  const parsed = parseVersion(version);
  if (!parsed || parsed !== version) throw new Error("Registry returned an invalid version");
  return parsed;
}

const AGY_RELEASE_BASE_URL = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app";

function agyManifestPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  const normalizedArch = arch === "arm64" ? "arm64" : "amd64";
  if (platform === "darwin") return `darwin_${normalizedArch}`;
  if (platform === "win32") return "windows_amd64";
  return `linux_${normalizedArch}`;
}

async function fetchAgyVersion(dependencies: AdapterUpdateDependencies): Promise<string> {
  // Query the official Antigravity CLI release manifest used by `install.sh`
  // and `agy update` (~300 bytes JSON) rather than the multi-product
  // changelog.md (which exceeds 600 KB and can lag behind patch releases).
  const url = `${AGY_RELEASE_BASE_URL}/manifests/${agyManifestPlatform()}.json`;
  const body = await fetchPublicText(url, dependencies);
  const version = (JSON.parse(body) as { version?: unknown }).version;
  const parsed = parseVersion(version);
  if (!parsed || parsed !== version) {
    throw new Error("Antigravity CLI release manifest returned an invalid version");
  }
  return parsed;
}

async function fetchKimiVersion(installedVersion: string, dependencies: AdapterUpdateDependencies): Promise<string> {
  // Kimi's self-updater uses this CDN for native AND package-manager installs.
  // npm can publish ahead of the stable feed, so it is not an update target.
  const home = process.env.KIMI_CODE_HOME || join(homedir(), ".kimi-code");
  let region = "mainland-cn";
  try { region = readFileSync(join(home, "region"), "utf8").trim(); } catch { /* Default matches Kimi. */ }
  const oauthHost = process.env.KIMI_CODE_OAUTH_HOST || process.env.KIMI_OAUTH_HOST;
  if (oauthHost) region = /^https:\/\/auth\.kimi\.ai\/?$/i.test(oauthHost) ? "global" : "mainland-cn";
  // code.kimi.* redirects to these canonical CDN hosts. Pin them directly so
  // version requests keep the shared redirect:error and public-host guards.
  const base = region === "global" ? "https://cdn.kimi.ai/kimi-code" : "https://cdn.kimi.com/kimi-code";
  const requested = process.env.KIMI_CODE_UPDATE_CHANNEL?.trim().toLowerCase();
  const channel = requested === "stable" || requested === "canary" ? requested
    : installedVersion.includes("-canary") ? "canary" : "stable";
  const parse = (value: unknown): string => {
    const version = parseVersion(value);
    if (!version || version !== value) throw new Error("Kimi CDN returned an invalid version");
    return version;
  };
  try {
    const path = channel === "canary" ? "/channels/canary.json" : "/latest.json";
    const body = await fetchPublicText(`${base}${path}`, dependencies);
    return parse((JSON.parse(body) as { version?: unknown }).version);
  } catch (error) {
    if (channel === "canary") throw error;
    // Match the stable updater's legacy plain-text fallback.
    return parse((await fetchPublicText(`${base}/latest`, dependencies)).trim());
  }
}

async function fetchPublicText(url: string, dependencies: AdapterUpdateDependencies, maxBytes = 128 * 1024): Promise<string> {
  await assertResolvedPublicHttpsEndpoint(url, dependencies.resolveHost ?? lookup);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await (dependencies.fetcher ?? fetch)(url, {
      signal: controller.signal,
      redirect: "error",
      headers: { accept: "application/json" }
    });
    if (!response.ok) throw new Error("Registry request failed");
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          controller.abort();
          void reader.cancel().catch(() => undefined);
          throw new Error("Version source response too large");
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, totalBytes).toString("utf8");
  } finally {
    clearTimeout(timer);
  }
}

function parseVersion(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = VERSION_PATTERN.exec(value);
  if (!match) return undefined;
  return `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ""}`;
}

function compareVersions(left: string, right: string): number {
  const [leftCore = "", leftPre] = left.split("-");
  const [rightCore = "", rightPre] = right.split("-");
  const leftParts = leftCore.split(".").map(Number);
  const rightParts = rightCore.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  if (!leftPre && rightPre) return 1;
  if (leftPre && !rightPre) return -1;
  return leftPre === rightPre ? 0 : (leftPre ?? "").localeCompare(rightPre ?? "");
}
