import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { homedir } from "node:os";

import { checkAdapterUpdate, checkAdapterUpdates, installAdapter, updateAdapter } from "../src/services/adapter-updates.js";
import type { AdapterId } from "../src/services/adapter-discovery.js";
import type { CommandRunner } from "../src/lib/dependency-check.js";
import { AdapterOperationManager } from "../src/services/adapter-operations.js";

const publicResolver = async () => [{ address: "8.8.8.8", family: 4 }];
const versionFetcher: typeof fetch = async () => new Response(JSON.stringify({ version: "2.0.0" }));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("adapter updates", () => {
  it("checks Kimi against its updater CDN instead of a newer npm publication", async () => {
    const urls: string[] = [];
    const status = await checkAdapterUpdate("kimi", {
      runner: async () => ({ exitCode: 0, stdout: "2.5.3", stderr: "" }),
      resolveHost: publicResolver,
      fetcher: async (url) => {
        urls.push(String(url));
        return new Response(JSON.stringify({ version: String(url).includes("registry.npmjs.org") ? "2.6.2" : "2.5.3" }));
      }
    });
    assert.equal(status.state, "up_to_date");
    assert.equal(status.latestSource, "official");
    assert.equal(status.latestVersion, "2.5.3");
    assert.equal(urls.length, 1);
    assert.match(urls[0]!, /^https:\/\/cdn\.kimi\.(com|ai)\/kimi-code\/latest\.json$/);
  });

  it("allows the standalone Codex updater enough time to download its large package", async () => {
    let installed = "0.167.0";
    const runner: CommandRunner = async (_command, args, options) => {
      if (args[0] === "update") {
        assert.equal(options?.timeoutMs, 900_000);
        assert.equal(options?.killProcessTree, true);
        installed = "0.169.0";
      }
      return { exitCode: 0, stdout: installed, stderr: "" };
    };
    const result = await updateAdapter("codex", {
      runner, resolveHost: publicResolver,
      fetcher: async () => new Response(JSON.stringify({ version: "0.169.0" }))
    });
    assert.equal(result.versionStillBehind, false);
  });

  it("gives OpenCode's npm update enough time to fetch its platform binary", async () => {
    let installed = "2.3.0";
    const runner: CommandRunner = async (_command, args, options) => {
      if (args[0] === "install") {
        assert.equal(options?.timeoutMs, 900_000);
        assert.equal(options?.killProcessTree, true);
        installed = "2.4.0";
      }
      return { exitCode: 0, stdout: installed, stderr: "" };
    };
    const result = await updateAdapter("opencode", {
      runner, resolveHost: publicResolver,
      fetcher: async () => new Response(JSON.stringify({ version: "2.4.0" }))
    });
    assert.equal(result.versionStillBehind, false);
  });

  it("gives OpenCode's first-time install the same extended deadline", async () => {
    let installed = false;
    const runner: CommandRunner = async (command, args, options) => {
      if (args[0] === "install") {
        assert.equal(options?.timeoutMs, 900_000);
        installed = true;
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (command === "npm") return { exitCode: 0, stdout: "11.19.1", stderr: "" };
      return installed
        ? { exitCode: 0, stdout: "2.4.0", stderr: "" }
        : { exitCode: 127, stdout: "", stderr: "opencode not found" };
    };
    const result = await installAdapter("opencode", { runner, resolveHost: publicResolver });
    assert.equal(result.commandAvailable, true);
    assert.equal(result.installedVersion, "2.4.0");
  });

  it("uses Kimi's legacy stable feed if the manifest is unavailable", async () => {
    const urls: string[] = [];
    const result = await checkAdapterUpdate("kimi", {
      runner: async () => ({ exitCode: 0, stdout: "2.5.3", stderr: "" }),
      resolveHost: publicResolver,
      fetcher: async (url) => {
        urls.push(String(url));
        return String(url).endsWith("/latest.json") ? new Response("unavailable", { status: 503 }) : new Response("2.5.4\n");
      }
    });
    assert.equal(result.state, "update_available");
    assert.equal(result.latestVersion, "2.5.4");
    assert.ok(urls[1]?.endsWith("/latest"));
  });

  it("does not fall back to npm when both official Kimi feeds fail", async () => {
    const result = await checkAdapterUpdate("kimi", {
      runner: async () => ({ exitCode: 0, stdout: "2.5.3", stderr: "" }),
      resolveHost: publicResolver,
      fetcher: async (url) => {
        assert.ok(!String(url).includes("registry.npmjs.org"));
        return new Response("unavailable", { status: 503 });
      }
    });
    assert.equal(result.state, "check_failed");
  });

  it("keeps Kimi's canary check and updater on the same channel", async () => {
    const previous = process.env.KIMI_CODE_UPDATE_CHANNEL;
    process.env.KIMI_CODE_UPDATE_CHANNEL = "canary";
    try {
      let installed = "2.5.3";
      const runner: CommandRunner = async (_command, args, options) => {
        assert.equal(options?.env?.KIMI_CODE_UPDATE_CHANNEL, "canary");
        if (args[0] === "upgrade") installed = "2.6.2-canary.1";
        return { exitCode: 0, stdout: installed, stderr: "" };
      };
      const fetcher: typeof fetch = async (url) => {
        assert.ok(String(url).endsWith("/channels/canary.json"));
        return new Response(JSON.stringify({ version: "2.6.2-canary.1" }));
      };
      assert.equal((await updateAdapter("kimi", { runner, fetcher, resolveHost: publicResolver })).versionStillBehind, false);
      let requests = 0;
      const failed = await checkAdapterUpdate("kimi", { runner, resolveHost: publicResolver,
        fetcher: async () => { requests += 1; return new Response("error", { status: 503 }); } });
      assert.equal(failed.state, "check_failed");
      assert.equal(requests, 1);
    } finally {
      if (previous === undefined) delete process.env.KIMI_CODE_UPDATE_CHANNEL;
      else process.env.KIMI_CODE_UPDATE_CHANNEL = previous;
    }
  });

  for (const [stderr, reason] of [
    ["curl: (28) failed to download private-token", "network"],
    ["EACCES private-path private-token", "permission"],
    ["Could not detect the Codex installation method. private-token", "install_method"]
  ] as const) {
    it(`preserves only the safe ${reason} classification in a background operation`, async () => {
      const runner: CommandRunner = async (_command, args) => args[0] === "--version"
        ? { exitCode: 0, stdout: "1.0.0", stderr: "" }
        : { exitCode: 1, stdout: "private-token", stderr };
      let settled!: () => void;
      const done = new Promise<void>((resolve) => { settled = resolve; });
      const manager = new AdapterOperationManager({ runner, fetcher: versionFetcher, resolveHost: publicResolver }, settled);
      const operation = manager.start("codex", "update");
      await done;
      const result = manager.get(operation.id);
      assert.equal(result?.state, "failed");
      assert.equal(result?.errorCode, reason);
      assert.ok(!JSON.stringify(result).includes("private-token"));
    });
  }

  it("reports timeout separately from permissions without exposing subprocess output", async () => {
    const runner: CommandRunner = async (_command, args) => args[0] === "--version"
      ? { exitCode: 0, stdout: "1.0.0", stderr: "" }
      : { exitCode: 124, stdout: "private output", stderr: "private token" };
    await assert.rejects(updateAdapter("codex", { runner, fetcher: versionFetcher, resolveHost: publicResolver }), {
      statusCode: 502, reason: "timeout", message: "CLI update timed out"
    });
  });

  it("checks every local version against the official npm packages", async () => {
    const urls: string[] = [];
    const fetcher: typeof fetch = async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ version: "2.0.0" }));
    };
    const runner: CommandRunner = async (command) => ({
      exitCode: command === "kimi" ? 127 : 0,
      stdout: `${command} 1.0.0`,
      stderr: command === "kimi" ? "not found" : ""
    });

    const results = await checkAdapterUpdates({ runner, fetcher, resolveHost: publicResolver });

    assert.deepEqual(results.map((result) => result.id), ["claude", "opencode", "codex", "kimi", "pi", "mcode", "grok", "agy"]);
    assert.deepEqual(results.map((result) => result.state), [
      "update_available", "update_available", "update_available", "missing", "update_available", "update_available", "update_available", "update_available"
    ]);
    assert.equal(urls.length, 7);
    assert.ok(urls.includes("https://registry.npmjs.org/@earendil-works%2Fpi-coding-agent/latest"));
    assert.ok(urls.includes("https://registry.npmjs.org/@xai-official%2Fgrok/latest"));
    assert.ok(urls.includes("https://registry.npmjs.org/@minimax-ai%2Fcode/latest"));
    assert.ok(urls.some((url) => /^https:\/\/antigravity-cli-auto-updater-974169037036\.us-central1\.run\.app\/manifests\/(darwin|linux|windows)_(arm64|amd64)\.json$/.test(url)));
    assert.equal(results.find((result) => result.id === "pi")?.command, "pi update --self");
  });

  it("does not offer an update when the registry fails or the installed version is newer", async () => {
    const runner: CommandRunner = async () => ({ exitCode: 0, stdout: "codex-cli 3.0.0", stderr: "" });
    const current = await checkAdapterUpdate("codex", { runner, fetcher: versionFetcher, resolveHost: publicResolver });
    assert.equal(current.state, "up_to_date");

    const failed = await checkAdapterUpdate("codex", {
      runner,
      fetcher: async () => new Response("oops", { status: 503 }),
      resolveHost: publicResolver
    });
    assert.equal(failed.state, "check_failed");
    await assert.rejects(
      updateAdapter("codex", { runner, fetcher: versionFetcher, resolveHost: publicResolver }),
      { statusCode: 409 }
    );
  });

  it("stops reading an oversized registry response at the byte limit", async () => {
    let pulls = 0;
    let cancelled = false;
    const fetcher: typeof fetch = async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 2) throw new Error("Response body was read beyond the limit");
        controller.enqueue(new Uint8Array(65 * 1024));
      },
      cancel() { cancelled = true; }
    }, { highWaterMark: 0 }));
    const runner: CommandRunner = async () => ({ exitCode: 0, stdout: "codex 1.0.0", stderr: "" });

    const status = await checkAdapterUpdate("codex", { runner, fetcher, resolveHost: publicResolver });

    assert.equal(status.state, "check_failed");
    assert.equal(pulls, 2);
    assert.equal(cancelled, true);
  });

  it("compares a Homebrew OpenCode install with its formula instead of npm", async () => {
    const commands: string[] = [];
    const runner: CommandRunner = async (command, args, options) => {
      commands.push(`${command} ${args.join(" ")}`);
      if (command === "opencode") return { exitCode: 0, stdout: "1.18.31", stderr: "" };
      assert.equal(command, "brew");
      assert.equal(options?.env?.HOMEBREW_NO_AUTO_UPDATE, "1");
      assert.equal(options?.env?.FORGEBADGER_MASTER_KEY, undefined);
      return {
        exitCode: 0,
        stdout: JSON.stringify({ formulae: [{ name: "opencode", full_name: "anomalyco/tap/opencode",
          versions: { stable: "1.18.31" } }] }),
        stderr: ""
      };
    };
    const dependencies = {
      runner,
      resolveExecutable: () => "/opt/homebrew/Cellar/opencode/1.18.31/bin/opencode",
      resolveHost: publicResolver,
      fetcher: async (url: string | URL | Request) => {
        assert.equal(String(url), "https://raw.githubusercontent.com/anomalyco/homebrew-tap/master/opencode.rb");
        return new Response('class Opencode < Formula\n  version "1.18.31"\nend');
      }
    };

    const status = await checkAdapterUpdate("opencode", dependencies);
    assert.equal(status.state, "up_to_date");
    assert.equal(status.latestSource, "homebrew");
    assert.equal(status.latestVersion, "1.18.31");
    await assert.rejects(updateAdapter("opencode", dependencies), { statusCode: 409 });
    assert.deepEqual(commands, [
      "opencode --version", "brew info --json=v2 opencode",
      "opencode --version", "brew info --json=v2 opencode"
    ]);
  });

  it("offers a Homebrew OpenCode update when the formula is newer", async () => {
    let installedVersion = "1.18.31";
    const runner: CommandRunner = async (command, args) => {
      if (command === "brew") {
        return { exitCode: 0, stdout: JSON.stringify({ formulae: [
          { name: "opencode", full_name: "anomalyco/tap/opencode", versions: { stable: "1.18.31" } }
        ] }), stderr: "" };
      }
      if (args[0] === "upgrade") {
        assert.deepEqual(args, ["upgrade", "1.18.32", "--method", "brew"]);
        installedVersion = "1.18.32";
      }
      return { exitCode: 0, stdout: installedVersion, stderr: "" };
    };
    const dependencies = {
      runner,
      resolveExecutable: () => "/opt/homebrew/Cellar/opencode/1.18.31/bin/opencode",
      resolveHost: publicResolver,
      fetcher: async () => new Response('class Opencode < Formula\n  version "1.18.32"\nend')
    };

    const status = await checkAdapterUpdate("opencode", dependencies);
    assert.equal(status.state, "update_available");
    assert.equal(status.latestSource, "homebrew");
    assert.equal(status.command, "opencode upgrade 1.18.32 --method brew");
    const result = await updateAdapter("opencode", dependencies);
    assert.equal(result.installedVersion, "1.18.32");
    assert.equal(result.versionStillBehind, false);
  });

  it("rejects an invalid Homebrew formula version before building update arguments", async () => {
    let upgrades = 0;
    const runner: CommandRunner = async (command, args) => {
      if (command === "brew") {
        return { exitCode: 0, stdout: JSON.stringify({ formulae: [
          { name: "opencode", full_name: "anomalyco/tap/opencode" }
        ] }), stderr: "" };
      }
      if (args[0] === "upgrade") upgrades += 1;
      return { exitCode: 0, stdout: "1.18.31", stderr: "" };
    };
    const dependencies = {
      runner,
      resolveExecutable: () => "/opt/homebrew/Cellar/opencode/1.18.31/bin/opencode",
      resolveHost: publicResolver,
      fetcher: async () => new Response('version "1.18.32;unexpected"')
    };

    assert.equal((await checkAdapterUpdate("opencode", dependencies)).state, "check_failed");
    await assert.rejects(updateAdapter("opencode", dependencies), { statusCode: 503 });
    assert.equal(upgrades, 0);
  });

  it("rejects a Homebrew OpenCode command that exits successfully without upgrading", async () => {
    const runner: CommandRunner = async (command) => command === "brew"
      ? { exitCode: 0, stdout: JSON.stringify({ formulae: [
        { name: "opencode", full_name: "anomalyco/tap/opencode" }
      ] }), stderr: "" }
      : { exitCode: 0, stdout: "1.18.31", stderr: "" };
    const dependencies = {
      runner,
      resolveExecutable: () => "/opt/homebrew/Cellar/opencode/1.18.31/bin/opencode",
      resolveHost: publicResolver,
      fetcher: async () => new Response('version "1.18.32"')
    };

    await assert.rejects(updateAdapter("opencode", dependencies), {
      message: "OpenCode Homebrew upgrade did not reach the target version", statusCode: 502
    });
  });

  it("runs only the official fixed command and verifies the version afterwards", async () => {
    const expected: Record<AdapterId, string[]> = {
      claude: ["update"],
      opencode: [
        "install", "-g", "@opencode/cli",
        "--ignore-scripts=false",
        "--include=optional",
        "--allow-scripts=@opencode/cli"
      ],
      codex: ["update"],
      kimi: ["upgrade", "--yes"],
      pi: ["update", "--self"],
      mcode: [
        "install", "-g", "@minimax-ai/code@latest",
        "--registry=https://registry.npmjs.org/",
        "--ignore-scripts=false", "--include=optional",
        "--allow-scripts=@minimax-ai/code,better-sqlite3"
      ],
      grok: [
        "install", "-g", "@xai-official/grok",
        "--ignore-scripts=false",
        "--include=optional",
        "--allow-scripts=@xai-official/grok"
      ],
      agy: ["update"]
    };
    for (const id of Object.keys(expected) as AdapterId[]) {
      let installed = "1.0.0";
      const commands: Array<[string, string[]]> = [];
      const runner: CommandRunner = async (command, args) => {
        commands.push([command, args]);
        if (args[0] !== "--version") installed = "2.0.0";
        return { exitCode: 0, stdout: `${command} ${installed}`, stderr: "" };
      };

      const result = await updateAdapter(id, { runner, fetcher: versionFetcher, resolveHost: publicResolver, nodeVersion: "22.19.0" });

      const updateViaNpm = id === "mcode" || id === "opencode" || id === "grok";
      assert.deepEqual(commands.filter(([, args]) => args[0] !== "--version"), [
        [updateViaNpm ? "npm" : id, expected[id]]
      ]);
      assert.equal(result.command, [updateViaNpm ? "npm" : id, ...expected[id]].join(" "));
      assert.equal(result.previousVersion, "1.0.0");
      assert.equal(result.installedVersion, "2.0.0");
      assert.equal(result.versionStillBehind, false);
    }
  });

  it("reports when a successful update leaves the old command on PATH", async () => {
    const runner: CommandRunner = async (command) => ({ exitCode: 0, stdout: `${command} 1.0.0`, stderr: "" });
    const result = await updateAdapter("claude", { runner, fetcher: versionFetcher, resolveHost: publicResolver });
    assert.equal(result.versionStillBehind, true);
  });

  it("checks Node and npm before a non-interactive MiniMax update without invoking its TTY-only updater", async () => {
    const commands: string[] = [];
    const runner: CommandRunner = async (command, args) => {
      commands.push(`${command} ${args.join(" ")}`);
      return { exitCode: command === "npm" ? 127 : 0, stdout: "1.0.0", stderr: "" };
    };
    const dependencies = { runner, fetcher: versionFetcher, resolveHost: publicResolver };
    await assert.rejects(updateAdapter("mcode", { ...dependencies, nodeVersion: "22.18.0" }), { statusCode: 409 });
    assert.deepEqual(commands, ["mcode --version"]);
    commands.length = 0;
    await assert.rejects(updateAdapter("mcode", { ...dependencies, nodeVersion: "22.19.0" }), { statusCode: 503 });
    assert.deepEqual(commands, ["mcode --version", "npm --version"]);
  });

  it("rejects failed official commands without exposing their output", async () => {
    const runner: CommandRunner = async (_command, args) => args[0] === "--version"
      ? { exitCode: 0, stdout: "1.0.0", stderr: "" }
      : { exitCode: 1, stdout: "secret", stderr: "secret" };
    await assert.rejects(
      updateAdapter("codex", { runner, fetcher: versionFetcher, resolveHost: publicResolver }),
      { message: "Official CLI update command failed", statusCode: 502 }
    );
  });

  it("does not pass Gateway secrets to the official update subprocess", async () => {
    const previous = process.env.FORGEBADGER_MASTER_KEY;
    process.env.FORGEBADGER_MASTER_KEY = "private-test-value";
    try {
      const runner: CommandRunner = async (_command, args, options) => {
        assert.equal(options?.cwd, homedir());
        assert.equal(options?.env?.FORGEBADGER_MASTER_KEY, undefined);
        assert.equal(options?.env?.PATH, process.env.PATH);
        return { exitCode: 0, stdout: args[0] === "--version" ? "1.0.0" : "updated", stderr: "" };
      };
      await updateAdapter("codex", { runner, fetcher: versionFetcher, resolveHost: publicResolver });
    } finally {
      if (previous === undefined) delete process.env.FORGEBADGER_MASTER_KEY;
      else process.env.FORGEBADGER_MASTER_KEY = previous;
    }
  });

  it("offers and runs fixed official npm install commands for every missing CLI", async () => {
    const expected: Record<Exclude<AdapterId, "agy">, string[]> = {
      claude: ["install", "-g", "@anthropic-ai/claude-code"],
      opencode: [
        "install", "-g", "@opencode/cli",
        "--ignore-scripts=false",
        "--include=optional",
        "--allow-scripts=@opencode/cli"
      ],
      codex: ["install", "-g", "@openai/codex"],
      kimi: ["install", "-g", "@moonshot-ai/kimi-code"],
      pi: ["install", "-g", "--ignore-scripts", "@earendil-works/pi-coding-agent"],
      mcode: [
        "install", "-g", "@minimax-ai/code@latest",
        "--registry=https://registry.npmjs.org/",
        "--ignore-scripts=false", "--include=optional",
        "--allow-scripts=@minimax-ai/code,better-sqlite3"
      ],
      grok: [
        "install", "-g", "@xai-official/grok",
        "--ignore-scripts=false",
        "--include=optional",
        "--allow-scripts=@xai-official/grok"
      ]
    };
    for (const id of Object.keys(expected) as Exclude<AdapterId, "agy">[]) {
      let installed = false;
      const commands: Array<[string, string[]]> = [];
      const runner: CommandRunner = async (command, args, options) => {
        commands.push([command, args]);
        assert.equal(options?.cwd, homedir());
        assert.equal(options?.env?.FORGEBADGER_MASTER_KEY, undefined);
        if (command === "npm" && args[0] === "install") {
          assert.equal(options?.killProcessTree, true);
          installed = true;
          return { exitCode: 0, stdout: "installed", stderr: "" };
        }
        if (command === "npm") return { exitCode: 0, stdout: "10.0.0", stderr: "" };
        return { exitCode: installed ? 0 : 127, stdout: installed ? `${command} 1.2.3` : "", stderr: "" };
      };
      const status = await checkAdapterUpdate(id, { runner, nodeVersion: "22.19.0" });
      assert.equal(status.state, "missing");
      assert.equal(status.installCommand, `npm ${expected[id].join(" ")}`);

      const result = await installAdapter(id, { runner, nodeVersion: "22.19.0" });
      assert.deepEqual(commands[3], ["npm", expected[id]]);
      assert.equal(result.commandAvailable, true);
      assert.equal(result.installedVersion, "1.2.3");
    }
  });

  it("guards Node requirements, npm availability, and already installed CLIs", async () => {
    const missing: CommandRunner = async (command) => ({
      exitCode: 127, stdout: "", stderr: command === "npm" ? "npm missing" : "CLI missing"
    });
    const oldNode = await checkAdapterUpdate("kimi", { runner: missing, nodeVersion: "22.18.0" });
    assert.equal(oldNode.installRequiresNode, "22.19.0");
    await assert.rejects(installAdapter("kimi", { runner: missing, nodeVersion: "22.18.0" }), { statusCode: 409 });
    await assert.rejects(installAdapter("codex", { runner: missing }), { statusCode: 503 });

    const installed: CommandRunner = async () => ({ exitCode: 0, stdout: "codex 1.0.0", stderr: "" });
    await assert.rejects(installAdapter("codex", { runner: installed }), { statusCode: 409 });

    const failedProbe: CommandRunner = async () => ({ exitCode: 124, stdout: "", stderr: "timeout" });
    await assert.rejects(installAdapter("codex", { runner: failedProbe }), { statusCode: 503 });
  });

  it("checks the Node command on Gateway PATH for npm-installed CLIs", async () => {
    const commands: string[] = [];
    const runner: CommandRunner = async (command) => {
      commands.push(command);
      if (command === "node") return { exitCode: 0, stdout: "v20.12.0", stderr: "" };
      return { exitCode: 127, stdout: "", stderr: "missing" };
    };
    const status = await checkAdapterUpdate("pi", { runner });
    assert.equal(status.installRequiresNode, "22.19.0");
    await assert.rejects(installAdapter("pi", { runner }), { statusCode: 409 });
    assert.deepEqual(commands, ["pi", "node", "pi", "node"]);
  });

  it("reports a successful install whose command is still absent from Gateway PATH", async () => {
    const runner: CommandRunner = async (command, args) => command === "npm"
      ? { exitCode: 0, stdout: args[0] === "--version" ? "10.0.0" : "installed", stderr: "" }
      : { exitCode: 127, stdout: "", stderr: "missing" };
    const result = await installAdapter("codex", { runner });
    assert.equal(result.commandAvailable, false);
    assert.equal(result.installedVersion, undefined);
  });

  for (const firstAction of ["install", "update"] as const) {
    for (const secondAction of ["install", "update"] as const) {
      it(`allows concurrent ${firstAction}/${secondAction} for different CLIs while locking the same CLI`, async () => {
        const operations = { install: installAdapter, update: updateAdapter };
        const installed = { claude: firstAction === "update", codex: secondAction === "update" };
        const versions = { claude: "1.0.0", codex: "1.0.0" };
        const enteredFirst = deferred();
        const enteredSecond = deferred();
        const release = deferred();
        const runner: CommandRunner = async (command, args) => {
          if (command === "npm" && args[0] === "--version") {
            return { exitCode: 0, stdout: "12.0.0", stderr: "" };
          }
          const id = command === "npm"
            ? (args.includes("@openai/codex") ? "codex" : "claude")
            : command as "claude" | "codex";
          if (args[0] === "--version") {
            return { exitCode: installed[id] ? 0 : 127, stdout: installed[id] ? versions[id] : "", stderr: "" };
          }
          (id === "claude" ? enteredFirst : enteredSecond).resolve();
          await release.promise;
          installed[id] = true;
          versions[id] = "2.0.0";
          return { exitCode: 0, stdout: "completed", stderr: "" };
        };
        const dependencies = { runner, fetcher: versionFetcher, resolveHost: publicResolver };
        const first = operations[firstAction]("claude", dependencies);
        let second: Promise<{ id: AdapterId }> | undefined;
        try {
          await enteredFirst.promise;
          await assert.rejects(installAdapter("claude", dependencies), { statusCode: 409 });
          await assert.rejects(updateAdapter("claude", dependencies), { statusCode: 409 });
          second = operations[secondAction]("codex", dependencies);
          await Promise.race([enteredSecond.promise, second]);
          await assert.rejects(updateAdapter("codex", dependencies), { statusCode: 409 });
        } finally {
          release.resolve();
          await Promise.allSettled([first, second]);
        }
        assert.equal((await first).id, "claude");
        assert.equal((await second)?.id, "codex");
      });
    }
  }

  it("releases the CLI lock after a failed install or update so it can be retried", async () => {
    const installed = { value: false };
    const failing: CommandRunner = async (command, args) => {
      if (args[0] !== "--version") return { exitCode: 1, stdout: "", stderr: "failed" };
      return { exitCode: command === "npm" || installed.value ? 0 : 127, stdout: "1.0.0", stderr: "" };
    };
    const dependencies = { runner: failing, fetcher: versionFetcher, resolveHost: publicResolver };
    await assert.rejects(installAdapter("claude", dependencies), { statusCode: 502 });
    installed.value = true;
    await assert.rejects(updateAdapter("claude", dependencies), { statusCode: 502 });
    const runner: CommandRunner = async () => ({ exitCode: 0, stdout: "1.0.0", stderr: "" });
    assert.equal((await updateAdapter("claude", { ...dependencies, runner })).id, "claude");
  });

  it("blocks only the affected CLI when timed-out tree cleanup is uncertain", async () => {
    let commandsRun = 0;
    const runner: CommandRunner = async (_command, args) => {
      if (args[0] === "--version") return { exitCode: 0, stdout: "1.0.0", stderr: "" };
      commandsRun += 1;
      return { exitCode: 124, stdout: "", stderr: "cleanup uncertain", processTreeCleanupUncertain: true };
    };
    const dependencies = { runner, fetcher: versionFetcher, resolveHost: publicResolver };
    await assert.rejects(updateAdapter("codex", dependencies), { statusCode: 503 });
    await assert.rejects(updateAdapter("codex", dependencies), { statusCode: 409 });
    await assert.rejects(installAdapter("codex", dependencies), { statusCode: 409 });
    const healthy: CommandRunner = async () => ({ exitCode: 0, stdout: "1.0.0", stderr: "" });
    assert.equal((await updateAdapter("claude", { ...dependencies, runner: healthy })).id, "claude");
    assert.equal(commandsRun, 1);
  });
});
