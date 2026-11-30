import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCliArgs } from "../src/index.js";

describe("parseCliArgs", () => {
  it("defaults to start when no command is provided", () => {
    assert.deepEqual(parseCliArgs([]), {
      command: "start",
      gatewayPort: undefined,
      webPort: undefined,
      host: undefined,
      openBrowser: false,
      local: false
    });
  });

  it("parses start ports and host", () => {
    assert.deepEqual(parseCliArgs(["start", "--gateway-port", "18332", "--web-port", "18333", "--host", "127.0.0.1"]), {
      command: "start",
      gatewayPort: 18332,
      webPort: 18333,
      host: "127.0.0.1",
      openBrowser: false,
      local: false
    });
  });

  it("parses open browser flag", () => {
    assert.deepEqual(parseCliArgs(["start", "--open"]), {
      command: "start",
      gatewayPort: undefined,
      webPort: undefined,
      host: undefined,
      openBrowser: true,
      local: false
    });
  });

  it("parses --local with and without start subcommand", () => {
    assert.deepEqual(parseCliArgs(["start", "--local", "--open"]), {
      command: "start",
      gatewayPort: undefined,
      webPort: undefined,
      host: undefined,
      openBrowser: true,
      local: true
    });
    assert.deepEqual(parseCliArgs(["--local"]), {
      command: "start",
      gatewayPort: undefined,
      webPort: undefined,
      host: undefined,
      openBrowser: false,
      local: true
    });
  });

  it("defaults to start when open flag is provided without a command", () => {
    assert.deepEqual(parseCliArgs(["--open"]), {
      command: "start",
      gatewayPort: undefined,
      webPort: undefined,
      host: undefined,
      openBrowser: true,
      local: false
    });
  });

  it("defaults to start when start options are provided without a command", () => {
    assert.deepEqual(parseCliArgs(["--gateway-port", "3001"]), {
      command: "start",
      gatewayPort: 3001,
      webPort: undefined,
      host: undefined,
      openBrowser: false,
      local: false
    });

    assert.deepEqual(parseCliArgs(["--web-port", "3002"]), {
      command: "start",
      gatewayPort: undefined,
      webPort: 3002,
      host: undefined,
      openBrowser: false,
      local: false
    });

    assert.deepEqual(parseCliArgs(["--host", "127.0.0.1"]), {
      command: "start",
      gatewayPort: undefined,
      webPort: undefined,
      host: "127.0.0.1",
      openBrowser: false,
      local: false
    });
  });

  it("rejects unknown commands", () => {
    assert.throws(() => parseCliArgs(["launch"]), /Unknown command: launch/);
  });

  it("rejects invalid ports", () => {
    assert.throws(() => parseCliArgs(["start", "--gateway-port", "70000"]), /Invalid --gateway-port: 70000/);
  });

  it("rejects missing flag values", () => {
    assert.throws(() => parseCliArgs(["start", "--host"]), /Missing value for --host/);
    assert.throws(() => parseCliArgs(["start", "--host", "--open"]), /Missing value for --host/);
  });

  it("parses doctor command", () => {
    assert.deepEqual(parseCliArgs(["doctor"]), {
      command: "doctor"
    });
  });

  it("parses config command arguments", () => {
    assert.deepEqual(parseCliArgs(["config", "show"]), {
      command: "config",
      args: ["show"]
    });
  });

  it("parses help aliases", () => {
    assert.deepEqual(parseCliArgs(["help"]), {
      command: "help"
    });
    assert.deepEqual(parseCliArgs(["--help"]), {
      command: "help"
    });
    assert.deepEqual(parseCliArgs(["-h"]), {
      command: "help"
    });
  });

  it("parses uninstall command", () => {
    assert.deepEqual(parseCliArgs(["uninstall"]), {
      command: "uninstall",
      yes: false,
      force: false,
      backup: undefined
    });
    assert.deepEqual(parseCliArgs(["uninstall", "--yes", "--force", "--backup", "/tmp/backup"]), {
      command: "uninstall",
      yes: true,
      force: true,
      backup: "/tmp/backup"
    });
  });

  it("rejects invalid uninstall arguments", () => {
    assert.throws(() => parseCliArgs(["uninstall", "--backup"]), /Missing value for --backup/);
    assert.throws(() => parseCliArgs(["uninstall", "--backup", "--yes"]), /Missing value for --backup/);
    assert.throws(() => parseCliArgs(["uninstall", "--backup", "/a", "--backup", "/b"]), /duplicate uninstall option/);
    assert.throws(() => parseCliArgs(["uninstall", "--wipe"]), /Unexpected argument: --wipe/);
  });

  it("parses version aliases", () => {
    assert.deepEqual(parseCliArgs(["version"]), { command: "version" });
    assert.deepEqual(parseCliArgs(["--version"]), { command: "version" });
    assert.deepEqual(parseCliArgs(["-v"]), { command: "version" });
  });

  it("preserves init arguments for the existing init flow", () => {
    assert.deepEqual(parseCliArgs(["init", "--path", "/tmp/project", "--dry-run"]), {
      command: "init",
      args: ["init", "--path", "/tmp/project", "--dry-run"]
    });
  });

  it("parses operational subcommands for session, worktree, checkpoint, attention, and fleet", () => {
    assert.deepEqual(parseCliArgs(["session", "list", "--json"]), {
      command: "ops",
      group: "session",
      args: ["list", "--json"]
    });
    assert.deepEqual(parseCliArgs(["worktree", "merge", "s1"]), {
      command: "ops",
      group: "worktree",
      args: ["merge", "s1"]
    });
    assert.deepEqual(parseCliArgs(["checkpoint", "restore", "s1", "2"]), {
      command: "ops",
      group: "checkpoint",
      args: ["restore", "s1", "2"]
    });
    assert.deepEqual(parseCliArgs(["attention", "--all"]), {
      command: "ops",
      group: "attention",
      args: ["--all"]
    });
    assert.deepEqual(parseCliArgs(["fleet", "list"]), {
      command: "ops",
      group: "fleet",
      args: ["list"]
    });
  });
});
