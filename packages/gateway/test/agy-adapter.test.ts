import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import { describe, it } from "node:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { createAdapterLaunchPlan } from "../src/adapters/index.js";
import { CliConfigAppliedProviderRepository } from "../src/db/repositories/cli-config-applied-provider-repository.js";
import { ModelProviderRepository } from "../src/db/repositories/model-provider-repository.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import type { Database as GatewayDb } from "../src/db/types.js";
import { checkForgeBadgerDependencies, type CommandRunner } from "../src/lib/dependency-check.js";
import { listAdapterDefinitions } from "../src/services/adapter-discovery.js";
import {
  AdapterUpdateError,
  checkAdapterUpdate,
  installAdapter,
  updateAdapter
} from "../src/services/adapter-updates.js";
import { ensureAgyNotificationSettings } from "../src/services/agy-notification-settings.js";
import { applyCliConfigToAdapter, CliConfigApplyError } from "../src/services/cli-config-apply.js";
import { listCliConfigFields } from "../src/services/cli-config-fields.js";
import { cliConfigTargetPath, globalConfigRoot } from "../src/services/cli-config-target.js";
import {
  applyCliConfigFieldPatch,
  listCliConfigAdapters,
  readCliConfig,
  readCliConfigFieldValues,
  removeCliProvider,
  setCliDefaultModel,
  upsertCliProvider
} from "../src/services/cli-config.js";
import {
  candidateFilesForAdapter,
  readGlobalAiConfig,
  readProjectAiConfig
} from "../src/services/project-ai-config.js";
import { buildProjectConfigFiles } from "../src/services/project-config-files.js";
import { getProviderCapabilities } from "../src/services/provider-capabilities.js";
import { createLaunchPlan, prepareAdapterLaunchExtras } from "../src/services/session-launch-plan.js";
import { isNativeSessionResolvable } from "../src/services/session-native-id.js";

const masterKey = "abcdef0123456789abcdef0123456789";
const publicResolver = async () => [{ address: "93.184.216.34", family: 4 }];

async function useAgyHome(): Promise<{
  baseDir: string;
  cliHome: string;
  configDir: string;
  restore: () => void;
}> {
  const previous = process.env.ANTIGRAVITY_CLI_HOME;
  const baseDir = await mkdtemp(path.join(tmpdir(), "forgebadger-agy-"));
  const cliHome = path.join(baseDir, "antigravity-cli");
  const configDir = path.join(baseDir, "config");
  await mkdir(cliHome, { recursive: true });
  process.env.ANTIGRAVITY_CLI_HOME = cliHome;
  return {
    baseDir,
    cliHome,
    configDir,
    restore() {
      if (previous === undefined) delete process.env.ANTIGRAVITY_CLI_HOME;
      else process.env.ANTIGRAVITY_CLI_HOME = previous;
      void rm(baseDir, { recursive: true, force: true });
    }
  };
}

function createTestDb(): Database.Database {
  const db = new Database(":memory:");
  const migrationsFolder = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/db/migrations"
  );
  migrate(drizzle(db), { migrationsFolder });
  return db;
}

describe("Antigravity CLI (agy) adapter", () => {
  it("registers agy discovery definition and dependency check entry", async () => {
    const agy = listAdapterDefinitions().find((entry) => entry.id === "agy");
    assert.deepEqual(agy, {
      id: "agy",
      label: "Antigravity",
      command: "agy",
      versionArgs: ["--version"],
      supportLevel: "supported",
      launchEnabled: true,
      configDir: ".gemini/antigravity-cli",
      runtimeModes: ["terminal"]
    });

    const probed: Array<{ command: string; args: string[] }> = [];
    const results = await checkForgeBadgerDependencies(async (command, args) => {
      probed.push({ command, args });
      return { exitCode: command === "agy" ? 0 : 127, stdout: command === "agy" ? "agy 1.2.3\n" : "", stderr: "" };
    });
    const agyProbe = probed.find((entry) => entry.command === "agy");
    assert.deepEqual(agyProbe, { command: "agy", args: ["--version"] });
    const agyStatus = results.find((entry) => entry.name === "agy");
    assert.equal(agyStatus?.available, true);
    assert.equal(agyStatus?.required, false);
    assert.equal(agyStatus?.version, "agy 1.2.3");
  });

  it("builds fresh and --conversation resume launch plans and pins ANTIGRAVITY_CLI_HOME when set", async () => {
    const previous = process.env.ANTIGRAVITY_CLI_HOME;
    try {
      delete process.env.ANTIGRAVITY_CLI_HOME;
      const fresh = createLaunchPlan({
        adapter: "agy",
        projectRoot: path.join(path.sep, "work"),
        sessionId: "sess-agy-1"
      });
      assert.equal(fresh.command, "agy");
      assert.deepEqual(fresh.args, []);
      assert.equal(fresh.cwd, path.join(path.sep, "work"));
      assert.equal(fresh.credentialMode, "host_environment");
      assert.deepEqual(fresh.secretEnvNames, []);
      assert.equal("ANTIGRAVITY_CLI_HOME" in fresh.env, false);

      const customHome = path.join(tmpdir(), "custom-agy-home");
      process.env.ANTIGRAVITY_CLI_HOME = customHome;
      const pinned = createLaunchPlan({
        adapter: "agy",
        projectRoot: path.join(path.sep, "work"),
        sessionId: "sess-agy-2",
        resumeSessionId: "conv-abc-123"
      });
      assert.equal(pinned.command, "agy");
      assert.deepEqual(pinned.args, ["--conversation", "conv-abc-123"]);
      assert.equal(pinned.env.ANTIGRAVITY_CLI_HOME, path.resolve(customHome));

      const direct = createAdapterLaunchPlan({
        adapter: "agy",
        projectRoot: path.join(path.sep, "work"),
        credentialMode: "host_environment",
        resumeSessionId: "conv-xyz"
      });
      assert.equal(direct.command, "agy");
      assert.deepEqual(direct.args, ["--conversation", "conv-xyz"]);
    } finally {
      if (previous === undefined) delete process.env.ANTIGRAVITY_CLI_HOME;
      else process.env.ANTIGRAVITY_CLI_HOME = previous;
    }
  });

  it("installs hermetic global hooks, preserves user hook keys, and stays idempotent", async () => {
    const home = await useAgyHome();
    const db = createTestDb();
    const previousDisable = process.env.FORGEBADGER_DISABLE_CLI_HOOKS;
    try {
      process.env.FORGEBADGER_DISABLE_CLI_HOOKS = "agy";
      await prepareAdapterLaunchExtras(db as unknown as GatewayDb, "user-1", "agy", home.baseDir);
      assert.equal(existsSync(path.join(home.configDir, "hooks.json")), false);

      delete process.env.FORGEBADGER_DISABLE_CLI_HOOKS;
      await mkdir(home.configDir, { recursive: true });
      const hookPath = path.join(home.configDir, "hooks.json");
      await writeFile(hookPath, JSON.stringify({
        userCustomKey: {
          Stop: [{ type: "command", command: "echo keep-me" }]
        },
        forgebadger: {
          Stop: [{ type: "command", command: "node /stale/path.mjs" }]
        }
      }), "utf8");

      const first = await ensureAgyNotificationSettings();
      assert.equal(first.path, hookPath);
      assert.equal(first.changed, true);

      const second = await ensureAgyNotificationSettings();
      assert.equal(second.changed, false);

      const doc = JSON.parse(await readFile(hookPath, "utf8")) as {
        userCustomKey?: unknown;
        forgebadger?: Record<string, Array<{ type: string; command: string; timeout: number }>>;
      };
      assert.deepEqual(doc.userCustomKey, {
        Stop: [{ type: "command", command: "echo keep-me" }]
      });
      assert.ok(doc.forgebadger);
      const scriptPath = path.join(home.configDir, "forgebadger-agy-notify.mjs");
      for (const eventName of ["SessionStart", "PreInvocation", "Stop"] as const) {
        const handlers = doc.forgebadger[eventName];
        assert.equal(Array.isArray(handlers), true);
        assert.equal(handlers?.length, 1);
        assert.equal(handlers?.[0]?.type, "command");
        assert.equal(handlers?.[0]?.timeout, 5);
        assert.equal(handlers?.[0]?.command, `node '${scriptPath}'`);
      }

      // Invalid hooks.json is left untouched.
      await writeFile(hookPath, "{not-valid-json", "utf8");
      await ensureAgyNotificationSettings();
      assert.equal(await readFile(hookPath, "utf8"), "{not-valid-json");
    } finally {
      if (previousDisable === undefined) delete process.env.FORGEBADGER_DISABLE_CLI_HOOKS;
      else process.env.FORGEBADGER_DISABLE_CLI_HOOKS = previousDisable;
      db.close();
      home.restore();
    }
  });

  it("executes forgebadger-agy-notify.mjs with valid stdout JSON and maps Antigravity events", async () => {
    const home = await useAgyHome();
    const requests: Array<{
      url: string | undefined;
      sessionId: string | undefined;
      token: string | undefined;
      body: Record<string, unknown>;
    }> = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        requests.push({
          url: req.url,
          sessionId: headerValue(req, "x-forgebadger-session-id"),
          token: headerValue(req, "x-forgebadger-session-token"),
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: 0, data: { accepted: true }, message: "" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      await ensureAgyNotificationSettings();
      const script = path.join(home.configDir, "forgebadger-agy-notify.mjs");
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      const env = {
        FORGEBADGER_GATEWAY_URL: `http://127.0.0.1:${port}`,
        FORGEBADGER_SESSION_ID: "sess-agy",
        FORGEBADGER_ATTACH_TOKEN: "token-agy"
      };

      // Without FORGEBADGER_* env vars: no HTTP post, valid stdout JSON.
      const noopPre = await runNotifyWithStdout(script, {}, JSON.stringify({
        hookEventName: "PreInvocation",
        conversationId: "conv-1"
      }));
      assert.equal(noopPre, "{}\n");
      const noopStop = await runNotifyWithStdout(script, {}, JSON.stringify({
        hookEventName: "Stop",
        conversationId: "conv-1"
      }));
      assert.equal(noopStop, '{"decision":"stop"}\n');
      assert.equal(requests.length, 0);

      // SessionStart
      assert.equal(
        await runNotifyWithStdout(script, env, JSON.stringify({
          hookEventName: "SessionStart",
          conversationId: "conv-start"
        })),
        "{}\n"
      );

      // PreInvocation -> TurnStarted
      assert.equal(
        await runNotifyWithStdout(script, env, JSON.stringify({
          hookEventName: "PreInvocation",
          conversationId: "conv-start",
          lastUserInput: "hello"
        })),
        "{}\n"
      );

      // Stop -> Stop
      assert.equal(
        await runNotifyWithStdout(script, env, JSON.stringify({
          hookEventName: "Stop",
          conversationId: "conv-start",
          terminationReason: "COMPLETED"
        })),
        '{"decision":"stop"}\n'
      );

      // Stop with ERROR -> StopFailure
      assert.equal(
        await runNotifyWithStdout(script, env, JSON.stringify({
          hookEventName: "Stop",
          conversationId: "conv-start",
          terminationReason: "ERROR",
          error: "rate limited"
        })),
        '{"decision":"stop"}\n'
      );

      // Stop with USER_CANCELED -> Interrupt
      assert.equal(
        await runNotifyWithStdout(script, env, JSON.stringify({
          hookEventName: "Stop",
          conversationId: "conv-start",
          terminationReason: "USER_CANCELED"
        })),
        '{"decision":"stop"}\n'
      );

      assert.equal(requests.length, 5);
      for (const req of requests) {
        assert.equal(req.url, "/api/v1/session-hooks/cli-notification");
        assert.equal(req.sessionId, "sess-agy");
        assert.equal(req.token, "token-agy");
      }
      assert.deepEqual(requests[0]?.body, {
        adapter: "agy",
        session_id: "conv-start",
        hook_event_name: "SessionStart"
      });
      assert.deepEqual(requests[1]?.body, {
        adapter: "agy",
        session_id: "conv-start",
        hook_event_name: "TurnStarted"
      });
      assert.deepEqual(requests[2]?.body, {
        adapter: "agy",
        session_id: "conv-start",
        hook_event_name: "Stop"
      });
      assert.deepEqual(requests[3]?.body, {
        adapter: "agy",
        session_id: "conv-start",
        hook_event_name: "StopFailure",
        error: "rate limited",
        reason: "ERROR"
      });
      assert.deepEqual(requests[4]?.body, {
        adapter: "agy",
        session_id: "conv-start",
        hook_event_name: "Interrupt",
        reason: "USER_CANCELED"
      });
    } finally {
      home.restore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("checks native session resolvability under <ANTIGRAVITY_CLI_HOME>/brain/<id>", async () => {
    const home = await useAgyHome();
    try {
      const convId = "conv-valid-123";
      assert.equal(await isNativeSessionResolvable("agy", convId, home.baseDir), false);
      await mkdir(path.join(home.cliHome, "brain", convId), { recursive: true });
      assert.equal(await isNativeSessionResolvable("agy", convId, home.baseDir), true);
      await writeFile(path.join(home.cliHome, "brain", "plain-file"), "x", "utf8");
      assert.equal(await isNativeSessionResolvable("agy", "plain-file", home.baseDir), false);
      for (const bad of ["", ".", "..", "../escape", "a/b", "a\\b"]) {
        assert.equal(await isNativeSessionResolvable("agy", bad, home.baseDir), false);
      }
    } finally {
      home.restore();
    }
  });

  it("supports global settings.json fields & default model while rejecting providers and project scope", async () => {
    const home = await useAgyHome();
    const db = createTestDb();
    try {
      const listed = listCliConfigAdapters().find((entry) => entry.adapter === "agy");
      assert.equal(listed?.configFile, "settings.json");

      const capability = getProviderCapabilities().find((entry) => entry.adapter === "agy");
      assert.deepEqual(capability, {
        adapter: "agy",
        apiFormats: ["google"],
        authModes: ["native_cli_login"],
        scopes: ["global"],
        projectionScope: "user-global",
        modelSelection: "native-config",
        remoteModelList: false
      });

      assert.deepEqual(
        listCliConfigFields("agy").map((field) => field.key),
        ["model", "effort", "agentMode", "notifications"]
      );
      assert.throws(
        () => cliConfigTargetPath({ adapter: "agy", scope: "project", projectRoot: home.baseDir }),
        /global-only/
      );
      assert.equal(
        globalConfigRoot("agy", { env: {}, homeDir: home.baseDir }),
        path.join(home.baseDir, ".gemini", "antigravity-cli")
      );

      await applyCliConfigFieldPatch("agy", {
        model: "gemini-2.5-pro",
        effort: "high",
        agentMode: "accept-edits",
        notifications: true
      });
      const fieldValues = await readCliConfigFieldValues("agy");
      assert.deepEqual(fieldValues, {
        model: "gemini-2.5-pro",
        effort: "high",
        agentMode: "accept-edits",
        notifications: true
      });

      const snapshot = await readCliConfig("agy");
      assert.equal(snapshot.defaultModel, "gemini-2.5-pro");
      assert.deepEqual(snapshot.providers, []);
      assert.deepEqual(snapshot.models, []);

      const updated = await setCliDefaultModel("agy", "gemini-3-pro");
      assert.equal(updated.defaultModel, "gemini-3-pro");

      await assert.rejects(
        () => upsertCliProvider("agy", "custom", { baseUrl: "https://example.com" }),
        /native Google account models/
      );
      await assert.rejects(
        () => removeCliProvider("agy", "custom"),
        /native Google account models/
      );

      const user = new UserRepository(db as unknown as GatewayDb).create("agy-apply@example.com", "hash");
      const providerRepo = new ModelProviderRepository(db as unknown as GatewayDb, user.id, masterKey);
      const apiKeyProvider = providerRepo.createProviderProfile({
        name: "Third Party Relay",
        providerKey: "third-party-relay",
        baseUrl: "https://relay.example.com/v1",
        authType: "api_key",
        apiFormat: "openai-compatible",
        supportedAdapters: ["agy"]
      });
      await assert.rejects(
        () => applyCliConfigToAdapter({
          db: db as unknown as GatewayDb,
          userId: user.id,
          masterKey,
          adapter: "agy",
          providerProfileId: apiKeyProvider.id,
          resolveHost: publicResolver
        }),
        (err: unknown) => err instanceof CliConfigApplyError && err.code === "CLI_CONFIG_APPLY_ADAPTER_UNSUPPORTED"
      );

      const googleSub = providerRepo.createProviderProfile({
        name: "Google Antigravity 订阅登录",
        providerKey: "google-antigravity",
        baseUrl: "https://antigravity.google",
        productType: "subscription",
        authType: "oauth",
        apiFormat: "google",
        supportedAdapters: ["agy"]
      });
      // Applying without any model profiles preserves settings.json and records the applied provider.
      const appliedWithoutModel = await applyCliConfigToAdapter({
        db: db as unknown as GatewayDb,
        userId: user.id,
        masterKey,
        adapter: "agy",
        providerProfileId: googleSub.id,
        resolveHost: publicResolver
      });
      assert.equal(appliedWithoutModel.adapter, "agy");
      const appliedPointerNoModel = new CliConfigAppliedProviderRepository(db as unknown as GatewayDb, user.id).get("agy");
      assert.equal(appliedPointerNoModel?.providerProfileId, googleSub.id);
      assert.equal(appliedPointerNoModel?.modelProfileId, null);

      const model = providerRepo.createModelProfile({
        providerProfileId: googleSub.id,
        name: "Gemini 4 Neon (High)",
        modelId: "gemini-4-neon-high",
        isDefault: true
      });
      const appliedWithModel = await applyCliConfigToAdapter({
        db: db as unknown as GatewayDb,
        userId: user.id,
        masterKey,
        adapter: "agy",
        providerProfileId: googleSub.id,
        modelProfileId: model.id,
        resolveHost: publicResolver
      });
      assert.equal(appliedWithModel.changed, true);
      const savedSettings = JSON.parse(await readFile(path.join(home.cliHome, "settings.json"), "utf8")) as Record<string, unknown>;
      assert.equal(savedSettings.model, "gemini-4-neon-high");
      assert.equal(savedSettings.effort, "high");
      assert.equal(savedSettings.agentMode, "accept-edits");
      assert.equal(savedSettings.notifications, true);
      const appliedPointerWithModel = new CliConfigAppliedProviderRepository(db as unknown as GatewayDb, user.id).get("agy");
      assert.equal(appliedPointerWithModel?.providerProfileId, googleSub.id);
      assert.equal(appliedPointerWithModel?.modelProfileId, model.id);
    } finally {
      db.close();
      home.restore();
    }
  });

  it("builds project config files (.agents/skills, AGENTS.md, GEMINI.md) and reads project/global AI config", async () => {
    const home = await useAgyHome();
    try {
      const files = buildProjectConfigFiles({
        adapter: "agy",
        templateFiles: [
          { id: "agents", relativePath: "AGENTS.md", content: "shared", renderVariables: false },
          { id: "gemini", relativePath: "GEMINI.md", content: "gemini", renderVariables: false }
        ],
        skills: [{
          skillId: "sk-1",
          name: "Code Review",
          description: "Review",
          source: "local",
          content: "Check everything",
          version: "1",
          isEnabled: true,
          selectionState: "project_enabled"
        }]
      });
      assert.ok(files.some((file) => file.relativePath === "AGENTS.md" && file.content === "shared"));
      assert.ok(files.some((file) => file.relativePath === "GEMINI.md" && file.content === "gemini"));
      assert.ok(files.some((file) => file.relativePath === ".agents/skills/code-review/SKILL.md"));

      const adaptedClaude = buildProjectConfigFiles({
        adapter: "agy",
        templateFiles: [
          { id: "claude", relativePath: ".claude/CLAUDE.md", content: "Use Claude Code.", renderVariables: false }
        ]
      });
      assert.ok(adaptedClaude.some((file) => file.relativePath === "AGENTS.md" && file.content === "Use Antigravity."));

      assert.deepEqual(candidateFilesForAdapter("agy"), ["AGENTS.md", "GEMINI.md"]);

      const projectRoot = path.join(home.baseDir, "project");
      await mkdir(projectRoot, { recursive: true });
      await writeFile(path.join(projectRoot, "GEMINI.md"), "# Gemini instructions\n", "utf8");
      const projectSnapshot = await readProjectAiConfig(projectRoot, "agy");
      const geminiEntry = projectSnapshot.files.find((file) => file.relativePath === "GEMINI.md");
      assert.equal(geminiEntry?.exists, true);
      assert.equal(geminiEntry?.role, "instructions");

      await writeFile(path.join(home.cliHome, "settings.json"), JSON.stringify({ model: "gemini-2.5-pro" }), "utf8");
      const globalSnapshot = await readGlobalAiConfig("agy");
      assert.deepEqual(globalSnapshot.files.map((file) => file.relativePath), ["settings.json"]);
      assert.equal(globalSnapshot.files[0]?.exists, true);
    } finally {
      home.restore();
    }
  });

  it("checks the official release manifest for updates, updates via agy update, and rejects npm install", async () => {
    const fetcher: typeof fetch = async (url) => {
      assert.match(
        String(url),
        /^https:\/\/antigravity-cli-auto-updater-974169037036\.us-central1\.run\.app\/manifests\/(darwin|linux|windows)_(arm64|amd64)\.json$/
      );
      return new Response(JSON.stringify({
        version: "1.4.0",
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.4.0/darwin-arm/cli_mac_arm64.tar.gz",
        sha512: "deadbeef"
      }));
    };

    const missingStatus = await checkAdapterUpdate("agy", {
      runner: async () => ({ exitCode: 127, stdout: "", stderr: "not found" }),
      fetcher,
      resolveHost: publicResolver
    });
    assert.equal(missingStatus.state, "missing");
    assert.equal(
      missingStatus.installCommand,
      process.platform === "win32"
        ? "irm https://antigravity.google/cli/install.ps1 | iex"
        : "curl -fsSL https://antigravity.google/cli/install.sh | bash"
    );

    await assert.rejects(
      () => installAdapter("agy", {
        runner: async () => ({ exitCode: 127, stdout: "", stderr: "not found" })
      }),
      (err: unknown) => err instanceof AdapterUpdateError && err.statusCode === 409 && err.reason === "install_method"
    );

    let installed = "1.3.0";
    const updateCalls: Array<{ command: string; args: string[]; timeoutMs: number | undefined }> = [];
    const runner: CommandRunner = async (command, args, options) => {
      updateCalls.push({ command, args, timeoutMs: options?.timeoutMs });
      if (args[0] === "update") {
        installed = "1.4.0";
        return { exitCode: 0, stdout: "updated", stderr: "" };
      }
      return { exitCode: 0, stdout: `agy ${installed}`, stderr: "" };
    };

    const available = await checkAdapterUpdate("agy", { runner, fetcher, resolveHost: publicResolver });
    assert.equal(available.state, "update_available");
    assert.equal(available.installedVersion, "1.3.0");
    assert.equal(available.latestVersion, "1.4.0");
    assert.equal(available.latestSource, "official");
    assert.equal(available.command, "agy update");

    const result = await updateAdapter("agy", { runner, fetcher, resolveHost: publicResolver });
    assert.equal(result.previousVersion, "1.3.0");
    assert.equal(result.installedVersion, "1.4.0");
    assert.equal(result.latestVersion, "1.4.0");
    assert.equal(result.versionStillBehind, false);
    const updateCall = updateCalls.find((call) => call.args[0] === "update");
    assert.equal(updateCall?.command, "agy");
    assert.equal(updateCall?.timeoutMs, 300_000);
  });
});

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function runNotifyWithStdout(script: string, env: Record<string, string>, stdin: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`notify script exited ${code}: ${stderr}`));
    });
    child.stdin.end(stdin);
  });
}
