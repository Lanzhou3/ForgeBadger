import { createHmac } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { ProviderAdapter } from "../db/repositories/model-provider-repository.js";
import { expandUserPath } from "../lib/user-path.js";

export type CliConfigScope = "global" | "project";

const mainFiles: Record<ProviderAdapter, string> = {
  claude: "settings.json",
  opencode: "opencode.json",
  codex: "config.toml",
  kimi: "config.toml",
  // PI's provider registry (providers.<id> with baseUrl/api/apiKey/models).
  // auth.json is deliberately NOT a managed target: it is owned by pi's own
  // /login (OAuth refresh included) and ForgeBadger must never clobber it.
  pi: "models.json",
  // MiniMax Code keeps third-party providers in `custom_provider` inside a
  // single YAML file. The auth tree under the same root is owned by the CLI's
  // own OAuth flow and is never a managed target.
  mcode: "config.yaml",
  // Grok Build user config. Project `.grok/config.toml` cannot hold models
  // (only MCP, plugins, and permission), so apply always targets this file.
  grok: "config.toml",
  agy: "settings.json"
};

export function cliConfigMainFile(adapter: ProviderAdapter): string {
  return mainFiles[adapter];
}

export function cliConfigTargetPath(input: {
  adapter: ProviderAdapter;
  scope: CliConfigScope;
  projectRoot?: string | null;
}): string {
  if (input.scope === "project") {
    if (!input.projectRoot) throw new Error("Project root is required");
    const root = path.resolve(input.projectRoot);
    if (input.adapter === "claude") return path.join(root, ".claude", "settings.local.json");
    if (input.adapter === "kimi") {
      throw new Error("Kimi Code providers and models are global-only; project .kimi-code/local.toml only stores workspace settings");
    }
    if (input.adapter === "pi") {
      // PI has no project-level provider config; its global config lives in
      // $PI_CODING_AGENT_DIR (default ~/.pi/agent). Refuse instead of
      // writing a misleading <project>/models.json.
      throw new Error("PI config is global-only ($PI_CODING_AGENT_DIR); project scope is not supported");
    }
    if (input.adapter === "mcode") {
      // MiniMax Code has no project-level config.yaml: providers and models
      // are global. Its project surface is .mcode/commands and .mcode/agents,
      // which carry no provider selection.
      throw new Error("MiniMax Code config is global-only; project scope is not supported");
    }
    if (input.adapter === "grok") {
      // Project `.grok/config.toml` only contributes MCP servers, plugins, and
      // permission rules. Model tables belong in the user config.
      throw new Error("Grok config is global-only ($GROK_HOME/config.toml); project scope is not supported");
    }
    if (input.adapter === "agy") {
      throw new Error("Antigravity CLI settings are global-only (~/.gemini/antigravity-cli/settings.json); project scope is not supported");
    }
    return path.join(root, mainFiles[input.adapter]);
  }
  return path.join(globalConfigRoot(input.adapter), mainFiles[input.adapter]);
}

export function globalConfigRoot(
  adapter: ProviderAdapter,
  options: { env?: NodeJS.ProcessEnv; homeDir?: string } = {}
): string {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();
  if (adapter === "claude") return resolveUserRoot(env.CLAUDE_CONFIG_DIR, path.join(homeDir, ".claude"), homeDir);
  if (adapter === "codex") return resolveUserRoot(env.CODEX_HOME, path.join(homeDir, ".codex"), homeDir);
  if (adapter === "kimi") return resolveUserRoot(env.KIMI_CODE_HOME, path.join(homeDir, ".kimi-code"), homeDir);
  if (adapter === "pi") return resolveUserRoot(env.PI_CODING_AGENT_DIR, path.join(homeDir, ".pi", "agent"), homeDir);
  if (adapter === "grok") {
    // Grok Build reads $GROK_HOME, then ~/.grok. There is no second fallback.
    return resolveUserRoot(env.GROK_HOME, path.join(homeDir, ".grok"), homeDir);
  }
  if (adapter === "agy") {
    return resolveUserRoot(env.ANTIGRAVITY_CLI_HOME, path.join(homeDir, ".gemini", "antigravity-cli"), homeDir);
  }
  if (adapter === "mcode") {
    // MiniMax Code's data directory. Verified against @minimax-ai/code
    // 0.4.12: it reads MINIMAX_DATA_DIR, then MAVIS_DATA_DIR, then the default.
    // There is no MCODE_HOME — MCODE_INSTALL_DIR only relocates the install
    // tree (~/.minimax-code), which holds the PATH launcher, not user data.
    // A selected profile would use ~/.minimax-<name>, which this does not
    // resolve; that limitation is documented rather than guessed at.
    return resolveUserRoot(
      env.MINIMAX_DATA_DIR || env.MAVIS_DATA_DIR,
      path.join(homeDir, ".minimax"),
      homeDir
    );
  }
  const xdgRoot = resolveUserRoot(env.XDG_CONFIG_HOME, path.join(homeDir, ".config"), homeDir);
  return resolveUserRoot(env.OPENCODE_CONFIG_DIR, path.join(xdgRoot, "opencode"), homeDir);
}

function resolveUserRoot(value: string | undefined, fallback: string, homeDir: string): string {
  return path.resolve(expandUserPath(value?.trim() || fallback, homeDir));
}

/** Canonicalizes the nearest existing ancestor without creating or opening the target file. */
export function canonicalizeConfigTarget(targetPath: string): string {
  const normalized = path.resolve(targetPath);
  let cursor = normalized;
  const suffix: string[] = [];
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) throw new Error("CLI_CONFIG_TARGET_UNAVAILABLE");
    suffix.unshift(path.basename(cursor));
    cursor = parent;
  }
  return path.join(realpathSync.native(cursor), ...suffix);
}

/** Keyed (HMAC) locator hash used for cross-process target locks. */
export function hashTargetLocator(masterKey: string, targetPath: string): string {
  return createHmac("sha256", masterKey).update(targetPath.normalize("NFC")).digest("hex");
}
