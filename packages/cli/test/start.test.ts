import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import { formatFirstStartPreflight, launchBrowser, runStart } from "../src/commands/start.js";
import { runCli } from "../src/index.js";
import type { RuntimeConfig } from "../src/runtime/config.js";
import { resolveInstalledPaths } from "../src/runtime/paths.js";
import { assertPortAvailable } from "../src/runtime/ports.js";
import { prepareWebRuntime } from "../src/runtime/web-runtime.js";

describe("resolveInstalledPaths", () => {
  it("resolves shipped artifacts relative to the compiled CLI dist directory", () => {
    // Arrange
    const metaUrl = pathToFileURL(path.join("/tmp", "forgebadger", "packages", "cli", "dist", "runtime", "paths.js")).href;

    // Act
    const paths = resolveInstalledPaths(metaUrl);

    // Assert
    assert.equal(paths.packageRoot, path.join("/tmp", "forgebadger", "packages", "cli", "dist"));
    assert.equal(paths.gatewayEntry, path.join(paths.packageRoot, "gateway", "src", "index.js"));
    assert.equal(paths.gatewayInitEntry, path.join(paths.packageRoot, "gateway", "src", "cli", "init.js"));
    assert.equal(paths.webServerEntry, path.join(paths.packageRoot, "web", "standalone", "packages", "web", "server.js"));
    assert.equal(paths.webPublicDir, path.join(paths.packageRoot, "web", "standalone", "packages", "web", "public"));
  });

  it("maps source runtime module paths to the CLI dist artifact root", () => {
    // Arrange
    const metaUrl = pathToFileURL(path.join("/tmp", "forgebadger", "packages", "cli", "src", "runtime", "paths.ts")).href;

    // Act
    const paths = resolveInstalledPaths(metaUrl);

    // Assert
    assert.equal(paths.packageRoot, path.join("/tmp", "forgebadger", "packages", "cli", "dist"));
    assert.equal(paths.gatewayEntry, path.join(paths.packageRoot, "gateway", "src", "index.js"));
  });
});

describe("assertPortAvailable", () => {
  it("resolves when a host port is free", async () => {
    // Arrange
    const server = await listenOnAvailablePort("127.0.0.1");
    const port = server.address().port;
    await closeServer(server);

    // Act / Assert
    await assert.doesNotReject(() => assertPortAvailable("127.0.0.1", port));
  });

  it("rejects with host and port details when a port is already bound", async () => {
    // Arrange
    const server = await listenOnAvailablePort("127.0.0.1");
    const port = server.address().port;

    try {
      // Act / Assert
      await assert.rejects(() => assertPortAvailable("127.0.0.1", port), new RegExp(`127\\.0\\.0\\.1:${port}`));
    } finally {
      await closeServer(server);
    }
  });
});

describe("launchBrowser", () => {
  it("reports a missing or unsuccessful desktop opener and accepts a successful one", {
    skip: process.platform === "win32"
  }, async () => {
    const bin = await mkdtemp(path.join(tmpdir(), "fb-browser-opener-"));
    const opener = path.join(bin, process.platform === "darwin" ? "open" : "xdg-open");
    const previousPath = process.env.PATH;
    try {
      process.env.PATH = bin;
      const url = "http://127.0.0.1:18333";
      assert.equal(await launchBrowser(url), false);
      await writeFile(opener, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
      assert.equal(await launchBrowser(url), false);
      await writeFile(opener, "#!/bin/sh\nexit 0\n");
      assert.equal(await launchBrowser(url), true);
    } finally {
      restoreEnv("PATH", previousPath);
      await rm(bin, { recursive: true, force: true });
    }
  });
});

describe("runStart", () => {
  it("writes web runtime config, spawns gateway and web, installs shutdown handlers, and returns first exit code", async () => {
    // Arrange
    const stdout = createMemoryWriter();
    const config = createRuntimeConfig("/tmp/forgebadger-state");
    const paths = {
      packageRoot: "/tmp/forgebadger-package",
      gatewayEntry: "/tmp/forgebadger-package/gateway/src/index.js",
      gatewayInitEntry: "/tmp/forgebadger-package/gateway/src/cli/init.js",
      webServerEntry: "/tmp/forgebadger-package/web/standalone/packages/web/server.js",
      webPublicDir: "/tmp/forgebadger-package/web/standalone/packages/web/public"
    };
    const loadCalls: unknown[] = [];
    const portChecks: Array<{ host: string; port: number }> = [];
    const prepareCalls: Array<{ installedWebServerEntry: string; runtimeWebDir: string }> = [];
    const runtimeWrites: Array<{ webPublicDir: string; gatewayBaseUrl: string }> = [];
    const spawns: Array<{ entry: string; env: NodeJS.ProcessEnv }> = [];
    const spawnedChildren: FakeChild[] = [];
    let shutdownChildren: FakeChild[] = [];
    const openedUrls: string[] = [];
    const parentEnvName = "FORGEBADGER_START_TEST_PARENT";
    const originalParentEnv = process.env[parentEnvName];
    const originalMasterKey = process.env.FORGEBADGER_MASTER_KEY;
    const originalJwtSecret = process.env.FORGEBADGER_JWT_SECRET;
    process.env[parentEnvName] = "from-parent-env";
    delete process.env.FORGEBADGER_MASTER_KEY;
    delete process.env.FORGEBADGER_JWT_SECRET;

    try {
      const codePromise = runStart({
        gatewayPort: 49931,
        webPort: 49932,
        host: "127.0.0.1",
        openBrowser: true,
        openUrl: async (url) => {
          openedUrls.push(url);
          return true;
        },
        loadConfig: async (options) => {
          loadCalls.push(options);
          return config;
        },
        resolvePaths: () => paths,
        checkPort: async (host, port) => {
          portChecks.push({ host, port });
        },
        prepareWebRuntime: async (options) => {
          prepareCalls.push(options);
          return createPreparedWebPaths(options.runtimeWebDir);
        },
        writeRuntimeConfig: async (options) => {
          runtimeWrites.push(options);
          return path.join(options.webPublicDir, "forgebadger-runtime.js");
        },
        spawn: (entry, env) => {
          const child = new FakeChild();
          spawns.push({ entry, env });
          spawnedChildren.push(child);
          return child;
        },
        installShutdown: (children) => {
          shutdownChildren = [...children];
          setImmediate(() => children[1]?.emit("exit", 12, null));
        },
        stdout
      });

      // Act
      const code = await codePromise;

      // Assert
      assert.equal(code, 12);
      assert.deepEqual(loadCalls, [{ gatewayPort: 49931, webPort: 49932, host: "127.0.0.1" }]);
      assert.deepEqual(portChecks, [
        { host: "127.0.0.1", port: 18332 },
        { host: "127.0.0.1", port: 18333 }
      ]);
      assert.deepEqual(prepareCalls, [
        {
          installedWebServerEntry: paths.webServerEntry,
          runtimeWebDir: path.join(config.stateDir, "runtime", "web")
        }
      ]);
      assert.deepEqual(runtimeWrites, [
        {
          webPublicDir: path.join(config.stateDir, "runtime", "web", "packages", "web", "public"),
          gatewayBaseUrl: "http://127.0.0.1:18332"
        }
      ]);
      assert.equal(spawns[0]?.entry, paths.gatewayEntry);
      assert.equal(spawns[0]?.env[parentEnvName], "from-parent-env");
      assert.equal(spawns[0]?.env.FORGEBADGER_HOST, "127.0.0.1");
      assert.equal(spawns[0]?.env.FORGEBADGER_PORT, "18332");
      assert.equal(spawns[0]?.env.FORGEBADGER_STATE_DIR, "/tmp/forgebadger-state");
      assert.equal(spawns[0]?.env.FORGEBADGER_DB_PATH, "/tmp/forgebadger-state/forgebadger.db");
      assert.equal(spawns[0]?.env.FORGEBADGER_MASTER_KEY, config.secrets.masterKey);
      assert.equal(spawns[0]?.env.FORGEBADGER_JWT_SECRET, config.secrets.jwtSecret);
      assert.equal(spawns[0]?.env.FORGEBADGER_GATEWAY_URL, "http://127.0.0.1:18332");
      assert.equal(spawns[1]?.entry, path.join(config.stateDir, "runtime", "web", "packages", "web", "server.js"));
      assert.equal(spawns[1]?.env[parentEnvName], undefined);
      assert.equal(spawns[1]?.env.HOSTNAME, "127.0.0.1");
      assert.equal(spawns[1]?.env.PORT, "18333");
      assert.equal(spawns[1]?.env.FORGEBADGER_GATEWAY_URL, "http://127.0.0.1:18332");
      assert.equal(spawns[1]?.env.FORGEBADGER_MASTER_KEY, undefined);
      assert.equal(spawns[1]?.env.FORGEBADGER_JWT_SECRET, undefined);
      assert.deepEqual(shutdownChildren, spawnedChildren);
      assert.equal(shutdownChildren.length, 2);
      assert.match(stdout.text, /ForgeBadger Web Console: http:\/\/127\.0\.0\.1:18333\n/);
      assert.match(stdout.text, /ForgeBadger Gateway: http:\/\/127\.0\.0\.1:18332\n/);
      assert.deepEqual(openedUrls, ["http://127.0.0.1:18333"]);
      assert.match(stdout.text, /Opened browser at http:\/\/127\.0\.0\.1:18333\n/);
    } finally {
      if (originalParentEnv === undefined) {
        delete process.env[parentEnvName];
      } else {
        process.env[parentEnvName] = originalParentEnv;
      }
      if (originalMasterKey === undefined) {
        delete process.env.FORGEBADGER_MASTER_KEY;
      } else {
        process.env.FORGEBADGER_MASTER_KEY = originalMasterKey;
      }
      if (originalJwtSecret === undefined) {
        delete process.env.FORGEBADGER_JWT_SECRET;
      } else {
        process.env.FORGEBADGER_JWT_SECRET = originalJwtSecret;
      }
    }
  });

  it("passes only allowlisted parent environment variables to the web child", async () => {
    // Arrange
    const originalEnv = captureEnv([
      "PATH",
      "FORGEBADGER_MASTER_KEY",
      "FORGEBADGER_JWT_SECRET",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "DATABASE_URL",
      "FORGEBADGER_EXTRA_SECRET"
    ]);
    const spawns: Array<{ entry: string; env: NodeJS.ProcessEnv }> = [];
    process.env.PATH = "/tmp/forgebadger-bin";
    process.env.FORGEBADGER_MASTER_KEY = "parent-master-key";
    process.env.FORGEBADGER_JWT_SECRET = "parent-jwt-secret";
    process.env.ANTHROPIC_API_KEY = "parent-anthropic";
    process.env.OPENAI_API_KEY = "parent-openai";
    process.env.DATABASE_URL = "postgres://example";
    process.env.FORGEBADGER_EXTRA_SECRET = "parent-forgebadger-extra";

    try {
      const codePromise = runStart({
        loadConfig: async () => createRuntimeConfig("/tmp/forgebadger-state"),
        resolvePaths: () => createInstalledPaths(),
        checkPort: async () => undefined,
        prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
        writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
        spawn: (entry, env) => {
          const child = new FakeChild();
          spawns.push({ entry, env });
          return child;
        },
        installShutdown: (children) => {
          setImmediate(() => children[1]?.emit("exit", 0, null));
        },
        stdout: createMemoryWriter()
      });

      await codePromise;

      // Assert
      assert.equal(spawns[0]?.env.FORGEBADGER_MASTER_KEY, "a".repeat(64));
      assert.equal(spawns[0]?.env.FORGEBADGER_JWT_SECRET, "abcdefghijklmnopqrstuvwxyz123456");
      assert.equal(spawns[1]?.env.PATH, "/tmp/forgebadger-bin");
      assert.equal(Object.hasOwn(spawns[1]?.env ?? {}, "FORGEBADGER_MASTER_KEY"), false);
      assert.equal(Object.hasOwn(spawns[1]?.env ?? {}, "FORGEBADGER_JWT_SECRET"), false);
      assert.equal(Object.hasOwn(spawns[1]?.env ?? {}, "ANTHROPIC_API_KEY"), false);
      assert.equal(Object.hasOwn(spawns[1]?.env ?? {}, "OPENAI_API_KEY"), false);
      assert.equal(Object.hasOwn(spawns[1]?.env ?? {}, "DATABASE_URL"), false);
      assert.equal(Object.hasOwn(spawns[1]?.env ?? {}, "FORGEBADGER_EXTRA_SECRET"), false);
    } finally {
      restoreEnvSnapshot(originalEnv);
    }
  });

  it("uses localhost browser URLs for wildcard bind hosts while preserving bind env", async () => {
    // Arrange
    const stdout = createMemoryWriter();
    const spawns: Array<{ entry: string; env: NodeJS.ProcessEnv }> = [];

    const codePromise = runStart({
      loadConfig: async () =>
        createRuntimeConfig("/tmp/forgebadger-state", {
          gateway: { host: "0.0.0.0", port: 18332 },
          web: { host: "0.0.0.0", port: 18333 }
        }),
      resolvePaths: () => createInstalledPaths(),
      checkPort: async () => undefined,
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
      spawn: (entry, env) => {
        const child = new FakeChild();
        spawns.push({ entry, env });
        return child;
      },
      installShutdown: (children) => {
        setImmediate(() => children[1]?.emit("exit", 0, null));
      },
      stdout
    });

    await codePromise;

    // Assert
    assert.equal(spawns[0]?.env.FORGEBADGER_HOST, "0.0.0.0");
    assert.equal(spawns[0]?.env.FORGEBADGER_GATEWAY_URL, "http://127.0.0.1:18332");
    assert.equal(spawns[1]?.env.HOSTNAME, "0.0.0.0");
    assert.equal(spawns[1]?.env.FORGEBADGER_GATEWAY_URL, "http://127.0.0.1:18332");
    assert.match(stdout.text, /ForgeBadger Web Console: http:\/\/127\.0\.0\.1:18333\n/);
    assert.match(stdout.text, /ForgeBadger Gateway: http:\/\/127\.0\.0\.1:18332\n/);
  });

  it("points browsers at FORGEBADGER_PUBLIC_URL while child processes keep the loopback Gateway URL", async () => {
    // Arrange
    const stdout = createMemoryWriter();
    const spawns: Array<{ entry: string; env: NodeJS.ProcessEnv }> = [];
    const runtimeWrites: string[] = [];

    // Act
    await runStart({
      loadConfig: async () => createRuntimeConfig("/tmp/forgebadger-state"),
      resolvePaths: () => createInstalledPaths(),
      checkPort: async () => undefined,
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => {
        runtimeWrites.push(options.gatewayBaseUrl);
        return path.join(options.webPublicDir, "forgebadger-runtime.js");
      },
      spawn: (entry, env) => {
        const child = new FakeChild();
        spawns.push({ entry, env });
        return child;
      },
      installShutdown: (children) => {
        setImmediate(() => children[1]?.emit("exit", 0, null));
      },
      env: { FORGEBADGER_PUBLIC_URL: " https://forge.lan/ " },
      stdout
    });

    // Assert
    assert.deepEqual(runtimeWrites, ["https://forge.lan"]);
    assert.equal(spawns[0]?.env.FORGEBADGER_GATEWAY_URL, "http://127.0.0.1:18332");
    assert.equal(spawns[0]?.env.FORGEBADGER_TRUST_PROXY, "true");
    assert.equal(spawns[1]?.env.FORGEBADGER_GATEWAY_URL, "http://127.0.0.1:18332");
    assert.match(stdout.text, /ForgeBadger Public URL: https:\/\/forge\.lan /);
  });

  it("refuses a public URL that is not a bare HTTPS origin and leaves proxy trust off by default", async () => {
    const { resolvePublicUrl } = await import("../src/commands/start.js");
    assert.equal(resolvePublicUrl(undefined), undefined);
    assert.equal(resolvePublicUrl("  "), undefined);
    assert.equal(resolvePublicUrl("https://192.168.1.20:8443"), "https://192.168.1.20:8443");
    for (const bad of ["http://forge.lan", "forge.lan", "https://user:pw@forge.lan", "https://forge.lan/app", "https://forge.lan/?x=1"]) {
      assert.throws(() => resolvePublicUrl(bad), /FORGEBADGER_PUBLIC_URL/, bad);
    }

    const spawns: Array<{ env: NodeJS.ProcessEnv }> = [];
    await runStart({
      loadConfig: async () => createRuntimeConfig("/tmp/forgebadger-state"),
      resolvePaths: () => createInstalledPaths(),
      checkPort: async () => undefined,
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
      spawn: (_entry, env) => {
        spawns.push({ env });
        return new FakeChild();
      },
      installShutdown: (children) => {
        setImmediate(() => children[1]?.emit("exit", 0, null));
      },
      env: {},
      stdout: createMemoryWriter()
    });
    assert.equal(spawns[0]?.env.FORGEBADGER_TRUST_PROXY, process.env.FORGEBADGER_TRUST_PROXY);
  });

  it("formats IPv6 browser URLs with brackets", async () => {
    // Arrange
    const stdout = createMemoryWriter();
    const spawns: Array<{ entry: string; env: NodeJS.ProcessEnv }> = [];

    const codePromise = runStart({
      loadConfig: async () =>
        createRuntimeConfig("/tmp/forgebadger-state", {
          gateway: { host: "::1", port: 18332 },
          web: { host: "::1", port: 18333 }
        }),
      resolvePaths: () => createInstalledPaths(),
      checkPort: async () => undefined,
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
      spawn: (entry, env) => {
        const child = new FakeChild();
        spawns.push({ entry, env });
        return child;
      },
      installShutdown: (children) => {
        setImmediate(() => children[1]?.emit("exit", 0, null));
      },
      stdout
    });

    await codePromise;

    // Assert
    assert.equal(spawns[0]?.env.FORGEBADGER_HOST, "::1");
    assert.equal(spawns[0]?.env.FORGEBADGER_GATEWAY_URL, "http://[::1]:18332");
    assert.equal(spawns[1]?.env.HOSTNAME, "::1");
    assert.equal(spawns[1]?.env.FORGEBADGER_GATEWAY_URL, "http://[::1]:18332");
    assert.match(stdout.text, /ForgeBadger Web Console: http:\/\/\[::1\]:18333\n/);
    assert.match(stdout.text, /ForgeBadger Gateway: http:\/\/\[::1\]:18332\n/);
  });

  it("rejects matching gateway and web bind endpoints before checking ports", async () => {
    // Arrange
    const portChecks: Array<{ host: string; port: number }> = [];

    // Act / Assert
    await assert.rejects(
      () =>
        runStart({
          loadConfig: async () =>
            createRuntimeConfig("/tmp/forgebadger-state", {
              gateway: { host: "127.0.0.1", port: 18332 },
              web: { host: "127.0.0.1", port: 18332 }
            }),
          resolvePaths: () => createInstalledPaths(),
          checkPort: async (host, port) => {
            portChecks.push({ host, port });
          },
          prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
          writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
          spawn: () => new FakeChild(),
          installShutdown: (children) => {
            setImmediate(() => children[1]?.emit("exit", 0, null));
          },
          stdout: createMemoryWriter()
        }),
      /Gateway and Web cannot use the same bind endpoint: 127\.0\.0\.1:18332/
    );
    assert.deepEqual(portChecks, []);
  });

  it("rejects wildcard and loopback bind endpoint overlap before checking ports", async () => {
    // Arrange
    const portChecks: Array<{ host: string; port: number }> = [];

    // Act / Assert
    await assert.rejects(
      () =>
        runStart({
          loadConfig: async () =>
            createRuntimeConfig("/tmp/forgebadger-state", {
              gateway: { host: "0.0.0.0", port: 18332 },
              web: { host: "127.0.0.1", port: 18332 }
            }),
          resolvePaths: () => createInstalledPaths(),
          checkPort: async (host, port) => {
            portChecks.push({ host, port });
          },
          prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
          writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
          spawn: () => new FakeChild(),
          installShutdown: (children) => {
            setImmediate(() => children[1]?.emit("exit", 0, null));
          },
          stdout: createMemoryWriter()
        }),
      /Gateway and Web cannot use overlapping bind endpoints: 0\.0\.0\.0:18332 and 127\.0\.0\.1:18332/
    );
    assert.deepEqual(portChecks, []);
  });

  it("rejects localhost and IPv4 loopback bind endpoint overlap before checking ports", async () => {
    // Arrange
    const portChecks: Array<{ host: string; port: number }> = [];

    // Act / Assert
    await assert.rejects(
      () =>
        runStart({
          loadConfig: async () =>
            createRuntimeConfig("/tmp/forgebadger-state", {
              gateway: { host: "localhost", port: 18332 },
              web: { host: "127.0.0.1", port: 18332 }
            }),
          resolvePaths: () => createInstalledPaths(),
          checkPort: async (host, port) => {
            portChecks.push({ host, port });
          },
          prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
          writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
          spawn: () => new FakeChild(),
          installShutdown: (children) => {
            setImmediate(() => children[1]?.emit("exit", 0, null));
          },
          stdout: createMemoryWriter()
        }),
      /Gateway and Web cannot use overlapping bind endpoints: localhost:18332 and 127\.0\.0\.1:18332/
    );
    assert.deepEqual(portChecks, []);
  });

  it("rejects localhost and IPv6 loopback bind endpoint overlap before checking ports", async () => {
    // Arrange
    const portChecks: Array<{ host: string; port: number }> = [];

    // Act / Assert
    await assert.rejects(
      () =>
        runStart({
          loadConfig: async () =>
            createRuntimeConfig("/tmp/forgebadger-state", {
              gateway: { host: "localhost", port: 18332 },
              web: { host: "::1", port: 18332 }
            }),
          resolvePaths: () => createInstalledPaths(),
          checkPort: async (host, port) => {
            portChecks.push({ host, port });
          },
          prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
          writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
          spawn: () => new FakeChild(),
          installShutdown: (children) => {
            setImmediate(() => children[1]?.emit("exit", 0, null));
          },
          stdout: createMemoryWriter()
        }),
      /Gateway and Web cannot use overlapping bind endpoints: localhost:18332 and \[::1\]:18332/
    );
    assert.deepEqual(portChecks, []);
  });

  it("kills the sibling child, cleans listeners, and rejects when a child emits an error", async () => {
    // Arrange
    const originalSigintCount = process.listenerCount("SIGINT");
    const originalSigtermCount = process.listenerCount("SIGTERM");
    const children: FakeChild[] = [];
    const spawnError = new Error("gateway spawn failed");

    const codePromise = runStart({
      loadConfig: async () => createRuntimeConfig("/tmp/forgebadger-state"),
      resolvePaths: () => createInstalledPaths(),
      checkPort: async () => undefined,
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
      spawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      stdout: createMemoryWriter()
    });

    await waitForChildren(children, 2);

    // Act
    assert.doesNotThrow(() => children[0]?.emit("error", spawnError));

    // Assert
    await assert.rejects(() => withTimeout(codePromise), /gateway spawn failed/);
    assert.deepEqual(children[1]?.killSignals, ["SIGTERM"]);
    assert.equal(process.listenerCount("SIGINT"), originalSigintCount);
    assert.equal(process.listenerCount("SIGTERM"), originalSigtermCount);
    assert.equal(children[0]?.listenerCount("error"), 0);
    assert.equal(children[1]?.listenerCount("exit"), 0);
    assert.equal(children[1]?.listenerCount("close"), 0);
  });

  it("kills the sibling child, cleans listeners, and returns the first child exit code", async () => {
    // Arrange
    const originalSigintCount = process.listenerCount("SIGINT");
    const originalSigtermCount = process.listenerCount("SIGTERM");
    const children: FakeChild[] = [];

    const codePromise = runStart({
      loadConfig: async () => createRuntimeConfig("/tmp/forgebadger-state"),
      resolvePaths: () => createInstalledPaths(),
      checkPort: async () => undefined,
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
      spawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      stdout: createMemoryWriter()
    });

    await waitForChildren(children, 2);

    // Act
    children[1]?.emit("close", 7, null);
    const code = await withTimeout(codePromise);

    // Assert
    assert.equal(code, 7);
    assert.deepEqual(children[0]?.killSignals, ["SIGTERM"]);
    assert.equal(process.listenerCount("SIGINT"), originalSigintCount);
    assert.equal(process.listenerCount("SIGTERM"), originalSigtermCount);
    assert.equal(children[0]?.listenerCount("error"), 0);
    assert.equal(children[0]?.listenerCount("exit"), 0);
    assert.equal(children[1]?.listenerCount("close"), 0);
  });

  it("kills the sibling child, cleans listeners, and returns zero when a child exits normally", async () => {
    // Arrange
    const originalSigintCount = process.listenerCount("SIGINT");
    const originalSigtermCount = process.listenerCount("SIGTERM");
    const children: FakeChild[] = [];

    const codePromise = runStart({
      loadConfig: async () => createRuntimeConfig("/tmp/forgebadger-state"),
      resolvePaths: () => createInstalledPaths(),
      checkPort: async () => undefined,
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
      spawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      stdout: createMemoryWriter()
    });

    await waitForChildren(children, 2);

    // Act
    children[0]?.emit("exit", 0, null);
    const code = await withTimeout(codePromise);

    // Assert
    assert.equal(code, 0);
    assert.deepEqual(children[1]?.killSignals, ["SIGTERM"]);
    assert.equal(process.listenerCount("SIGINT"), originalSigintCount);
    assert.equal(process.listenerCount("SIGTERM"), originalSigtermCount);
    assert.equal(children[0]?.listenerCount("error"), 0);
    assert.equal(children[1]?.listenerCount("exit"), 0);
    assert.equal(children[1]?.listenerCount("close"), 0);
  });

  it("runs a non-blocking first-start preflight when the runtime config is not initialized", async () => {
    // Arrange
    const stdout = createMemoryWriter();
    let checked = false;

    // Act
    const codePromise = runStart({
      inspectConfig: async () => ({
        stateDir: "/tmp/forgebadger-state",
        initialized: false,
        gateway: { host: "127.0.0.1", port: 18332 },
        web: { host: "127.0.0.1", port: 18333 }
      }),
      dependencyChecker: async () => {
        checked = true;
        return [
          { name: "node-pty", available: true, required: true, group: "runtime" },
          {
            name: "claude",
            available: false,
            required: false,
            group: "ai-cli",
            error: "not found",
            installHint: "npm install -g @anthropic-ai/claude-code"
          }
        ];
      },
      loadConfig: async () => createRuntimeConfig("/tmp/forgebadger-state"),
      resolvePaths: () => createInstalledPaths(),
      checkPort: async () => undefined,
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
      spawn: () => new FakeChild(),
      installShutdown: (children) => {
        setImmediate(() => children[1]?.emit("exit", 0, null));
      },
      stdout
    });
    const code = await codePromise;

    // Assert
    assert.equal(code, 0);
    assert.equal(checked, true);
    assert.match(stdout.text, /First-run environment check:\n/);
    assert.match(stdout.text, / No AI CLI detected on PATH\. Install at least one to create sessions:\n/);
    assert.match(stdout.text, / {3}claude: npm install -g @anthropic-ai\/claude-code\n/);
  });

  it("skips the first-start preflight when the runtime config already exists", async () => {
    // Arrange
    const stdout = createMemoryWriter();

    // Act
    const codePromise = runStart({
      inspectConfig: async () => ({
        stateDir: "/tmp/forgebadger-state",
        initialized: true,
        gateway: { host: "127.0.0.1", port: 18332 },
        web: { host: "127.0.0.1", port: 18333 }
      }),
      dependencyChecker: async () => {
        throw new Error("dependencyChecker must not run for initialized state");
      },
      loadConfig: async () => createRuntimeConfig("/tmp/forgebadger-state"),
      resolvePaths: () => createInstalledPaths(),
      checkPort: async () => undefined,
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
      spawn: () => new FakeChild(),
      installShutdown: (children) => {
        setImmediate(() => children[1]?.emit("exit", 0, null));
      },
      stdout
    });
    const code = await codePromise;

    // Assert
    assert.equal(code, 0);
    assert.doesNotMatch(stdout.text, /First-run environment check/);
  });

  it("wraps web runtime config write failures with a diagnostic path", async () => {
    // Arrange
    const paths = createInstalledPaths();
    const writeError = new Error("EACCES: permission denied");
    const spawns: Array<{ entry: string; env: NodeJS.ProcessEnv }> = [];
    const runtimePublicDir = path.join("/tmp", "forgebadger-state", "runtime", "web", "packages", "web", "public");

    // Act / Assert
    await assert.rejects(
      () =>
        runStart({
          loadConfig: async () => createRuntimeConfig("/tmp/forgebadger-state"),
          resolvePaths: () => paths,
          checkPort: async () => undefined,
          prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
          writeRuntimeConfig: async () => {
            throw writeError;
          },
          spawn: (entry, env) => {
            spawns.push({ entry, env });
            return new FakeChild();
          },
          stdout: createMemoryWriter()
        }),
      new RegExp(`Unable to write Web runtime config to ${escapeRegExp(runtimePublicDir)}.*EACCES`)
    );
    assert.deepEqual(spawns, []);
  });
});

describe("formatFirstStartPreflight", () => {
  it("warns when node-pty is unavailable and lists detected AI CLIs", () => {
    // Arrange
    const dependencies = [
      { name: "node-pty", available: false, required: true, group: "runtime" as const, error: "node-pty failed to load (native binding missing)" },
      { name: "claude", available: true, required: false, group: "ai-cli" as const },
      { name: "codex", available: false, required: false, group: "ai-cli" as const, installHint: "npm install -g @openai/codex" }
    ];

    // Act
    const output = formatFirstStartPreflight(dependencies);

    // Assert
    assert.match(output, /^First-run environment check:\n/);
    assert.match(output, / warning: node-pty failed to load \(native binding missing\)\n/);
    assert.match(output, / Detected AI CLIs: claude\n/);
    assert.doesNotMatch(output, /No AI CLI detected/);
  });

  it("lists install hints when no AI CLI is available", () => {
    // Arrange
    const dependencies = [
      { name: "node-pty", available: true, required: true, group: "runtime" as const },
      { name: "claude", available: false, required: false, group: "ai-cli" as const, installHint: "npm install -g @anthropic-ai/claude-code" },
      { name: "kimi", available: false, required: false, group: "ai-cli" as const, installHint: "npm install -g @moonshot-ai/kimi-code" }
    ];

    // Act
    const output = formatFirstStartPreflight(dependencies);

    // Assert
    assert.match(output, / No AI CLI detected on PATH\. Install at least one to create sessions:\n/);
    assert.match(output, / {3}claude: npm install -g @anthropic-ai\/claude-code\n/);
    assert.match(output, / {3}kimi: npm install -g @moonshot-ai\/kimi-code\n/);
    assert.doesNotMatch(output, /warning:/);
  });

  it("returns an empty string when there is nothing to report", () => {
    assert.equal(formatFirstStartPreflight([]), "");
  });
});

describe("prepareWebRuntime", () => {
  it("copies the installed Web standalone artifact into a writable runtime directory", async () => {
    // Arrange
    const root = await mkdtemp(path.join(tmpdir(), "forgebadger-web-prepare-"));
    const installedRoot = path.join(root, "installed", "standalone");
    const installedServer = path.join(installedRoot, "packages", "web", "server.js");
    const installedPublicFile = path.join(installedRoot, "packages", "web", "public", "asset.txt");
    const runtimeWebDir = path.join(root, "state", "runtime", "web");
    await mkdir(path.dirname(installedServer), { recursive: true });
    await mkdir(path.dirname(installedPublicFile), { recursive: true });
    await writeFile(installedServer, "server");
    await writeFile(installedPublicFile, "asset");

    // Act
    const prepared = await prepareWebRuntime({
      installedWebServerEntry: installedServer,
      runtimeWebDir
    });

    // Assert
    assert.equal(prepared.webServerEntry, path.join(runtimeWebDir, "packages", "web", "server.js"));
    assert.equal(prepared.webPublicDir, path.join(runtimeWebDir, "packages", "web", "public"));
    assert.equal(await readFile(prepared.webServerEntry, "utf8"), "server");
    assert.equal(await readFile(path.join(prepared.webPublicDir, "asset.txt"), "utf8"), "asset");
  });

  it("enables FORGEBADGER_LOCAL_SINGLE_USER when --local is passed on loopback and rejects non-loopback or public URL", async () => {
    const stdout = createMemoryWriter();
    const config = createRuntimeConfig("/tmp/forgebadger-local-state");
    const spawns: Array<{ entry: string; env: NodeJS.ProcessEnv }> = [];
    const code = await runStart({
      local: true,
      loadConfig: async () => config,
      resolvePaths: () => ({
        packageRoot: "/tmp/forgebadger-package",
        gatewayEntry: "/tmp/forgebadger-package/gateway/src/index.js",
        gatewayInitEntry: "/tmp/forgebadger-package/gateway/src/cli/init.js",
        webServerEntry: "/tmp/forgebadger-package/web/standalone/packages/web/server.js",
        webPublicDir: "/tmp/forgebadger-package/web/standalone/packages/web/public"
      }),
      checkPort: async () => {},
      prepareWebRuntime: async (options) => createPreparedWebPaths(options.runtimeWebDir),
      writeRuntimeConfig: async (options) => path.join(options.webPublicDir, "forgebadger-runtime.js"),
      spawn: (entry, env) => {
        spawns.push({ entry, env });
        return new FakeChild() as unknown as import("node:child_process").ChildProcess;
      },
      installShutdown: (children) => {
        setImmediate(() => children[0]?.emit("exit", 0, null));
      },
      stdout
    });
    assert.equal(code, 0);
    assert.equal(spawns[0]?.env.FORGEBADGER_LOCAL_SINGLE_USER, "true");
    assert.equal(spawns[0]?.env.FORGEBADGER_WEB_HOST, config.web.host);
    assert.equal(spawns[0]?.env.FORGEBADGER_WEB_PORT, String(config.web.port));
    assert.match(stdout.text, /ForgeBadger Local Single-User Mode: enabled \(loopback only\)/);

    const nonLoopbackConfig = {
      ...config,
      gateway: { host: "0.0.0.0", port: 18332 }
    };
    await assert.rejects(
      () =>
        runStart({
          local: true,
          loadConfig: async () => nonLoopbackConfig,
          resolvePaths: () => ({
            packageRoot: "/tmp/forgebadger-package",
            gatewayEntry: "/tmp/forgebadger-package/gateway/src/index.js",
            gatewayInitEntry: "/tmp/forgebadger-package/gateway/src/cli/init.js",
            webServerEntry: "/tmp/forgebadger-package/web/standalone/packages/web/server.js",
            webPublicDir: "/tmp/forgebadger-package/web/standalone/packages/web/public"
          }),
          stdout: createMemoryWriter()
        }),
      /loopback bind hosts/i
    );

    await assert.rejects(
      () =>
        runStart({
          local: true,
          env: { FORGEBADGER_PUBLIC_URL: "https://forge.example.com" },
          loadConfig: async () => config,
          resolvePaths: () => ({
            packageRoot: "/tmp/forgebadger-package",
            gatewayEntry: "/tmp/forgebadger-package/gateway/src/index.js",
            gatewayInitEntry: "/tmp/forgebadger-package/gateway/src/cli/init.js",
            webServerEntry: "/tmp/forgebadger-package/web/standalone/packages/web/server.js",
            webPublicDir: "/tmp/forgebadger-package/web/standalone/packages/web/public"
          }),
          stdout: createMemoryWriter()
        }),
      /--local cannot be combined with FORGEBADGER_PUBLIC_URL/
    );
  });
});

describe("runCli", () => {
  it("dispatches start through an injectable runner", async () => {
    // Arrange
    const seen: unknown[] = [];

    // Act
    const code = await runCli(["start", "--gateway-port", "49931"], {
      startRunner: async (command) => {
        seen.push(command);
        return 9;
      }
    });

    // Assert
    assert.equal(code, 9);
    assert.deepEqual(seen, [
      {
        command: "start",
        gatewayPort: 49931,
        webPort: undefined,
        host: undefined,
        openBrowser: false,
        local: false
      }
    ]);
  });
});

class FakeChild extends EventEmitter {
  killed = false;
  readonly killSignals: string[] = [];

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.killed = true;
    this.killSignals.push(signal);
    return true;
  }
}

interface BoundServer extends net.Server {
  address(): net.AddressInfo;
}

async function listenOnAvailablePort(host: string): Promise<BoundServer> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  return server as BoundServer;
}

async function closeServer(server: net.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function createRuntimeConfig(
  stateDir: string,
  overrides: Partial<Pick<RuntimeConfig, "gateway" | "web">> = {}
): RuntimeConfig {
  return {
    version: 1,
    stateDir,
    dbPath: `${stateDir}/forgebadger.db`,
    gateway: overrides.gateway ?? { host: "127.0.0.1", port: 18332 },
    web: overrides.web ?? { host: "127.0.0.1", port: 18333 },
    secrets: {
      masterKey: "a".repeat(64),
      jwtSecret: "abcdefghijklmnopqrstuvwxyz123456"
    }
  };
}

function createInstalledPaths() {
  return {
    packageRoot: "/tmp/forgebadger-package",
    gatewayEntry: "/tmp/forgebadger-package/gateway/src/index.js",
    gatewayInitEntry: "/tmp/forgebadger-package/gateway/src/cli/init.js",
    webServerEntry: "/tmp/forgebadger-package/web/standalone/packages/web/server.js",
    webPublicDir: "/tmp/forgebadger-package/web/standalone/packages/web/public"
  };
}

function createPreparedWebPaths(runtimeWebDir: string) {
  return {
    webRootDir: runtimeWebDir,
    webServerEntry: path.join(runtimeWebDir, "packages", "web", "server.js"),
    webPublicDir: path.join(runtimeWebDir, "packages", "web", "public")
  };
}

function createMemoryWriter() {
  return {
    text: "",
    write(chunk: string) {
      this.text += chunk;
    }
  };
}

function captureEnv(names: string[]): Record<string, string | undefined> {
  return Object.fromEntries(names.map((name) => [name, process.env[name]]));
}

function restoreEnvSnapshot(snapshot: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(snapshot)) {
    restoreEnv(name, value);
  }
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function waitForChildren(children: FakeChild[], count: number): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    if (children.length >= count) {
      return;
    }
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  throw new Error(`Timed out waiting for ${count} children`);
}

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error("Timed out waiting for runStart"));
        }, 50);
      })
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}
