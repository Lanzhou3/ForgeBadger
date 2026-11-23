import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";

import {
  agyBrainRoot,
  agyDataRoot,
  agyHistoryPath,
  agySummariesDbPath,
  claudeProjectsRoot,
  decodeClaudeProjectDir,
  opencodeDbPath,
  piSessionsRoot
} from "../src/services/usage/usage-source.js";

describe("usage source paths", () => {
  it("decodes Claude project directories created on native Windows", () => {
    assert.equal(
      decodeClaudeProjectDir("C--Users-alice-Project-ForgeBadger", "win32"),
      "C:\\Users\\alice\\Project\\ForgeBadger"
    );
  });

  it("uses the native Windows home path for OpenCode data", () => {
    assert.equal(
      opencodeDbPath({ platform: "win32", homeDir: "C:\\Users\\alice", env: {} }),
      path.win32.join("C:\\Users\\alice", ".local", "share", "opencode", "opencode.db")
    );
  });

  it("expands home-relative CLI data overrides", () => {
    assert.equal(
      claudeProjectsRoot({
        platform: "linux",
        homeDir: "/home/alice",
        env: { CLAUDE_CONFIG_DIR: "~/.claude-alt" }
      }),
      "/home/alice/.claude-alt/projects"
    );
  });

  it("resolves PI session roots from the agent directory defaults and overrides", () => {
    assert.equal(
      piSessionsRoot({ platform: "linux", homeDir: "/home/alice", env: {} }),
      "/home/alice/.pi/agent/sessions"
    );
    assert.equal(
      piSessionsRoot({
        platform: "win32",
        homeDir: "C:\\Users\\alice",
        env: {}
      }),
      path.win32.join("C:\\Users\\alice", ".pi", "agent", "sessions")
    );
    assert.equal(
      piSessionsRoot({
        platform: "linux",
        homeDir: "/home/alice",
        env: { PI_CODING_AGENT_DIR: "~/.pi-alt" }
      }),
      "/home/alice/.pi-alt/sessions"
    );
    assert.equal(
      piSessionsRoot({
        platform: "linux",
        homeDir: "/home/alice",
        env: { PI_CODING_AGENT_SESSION_DIR: "/var/pi-sessions" }
      }),
      "/var/pi-sessions"
    );
  });

  it("resolves Antigravity CLI data roots and ANTIGRAVITY_CLI_HOME overrides", () => {
    assert.equal(
      agyDataRoot({ platform: "linux", homeDir: "/home/alice", env: {} }),
      "/home/alice/.gemini/antigravity-cli"
    );
    assert.equal(
      agyDataRoot({ platform: "win32", homeDir: "C:\\Users\\alice", env: {} }),
      path.win32.join("C:\\Users\\alice", ".gemini", "antigravity-cli")
    );
    assert.equal(
      agyDataRoot({
        platform: "linux",
        homeDir: "/home/alice",
        env: { ANTIGRAVITY_CLI_HOME: "~/.agy-alt" }
      }),
      "/home/alice/.agy-alt"
    );
    assert.equal(
      agyBrainRoot({ platform: "linux", homeDir: "/home/alice", env: { ANTIGRAVITY_CLI_HOME: "~/.agy-alt" } }),
      "/home/alice/.agy-alt/brain"
    );
    assert.equal(
      agySummariesDbPath({ platform: "linux", homeDir: "/home/alice", env: { ANTIGRAVITY_CLI_HOME: "~/.agy-alt" } }),
      "/home/alice/.agy-alt/conversation_summaries.db"
    );
    assert.equal(
      agyHistoryPath({ platform: "linux", homeDir: "/home/alice", env: { ANTIGRAVITY_CLI_HOME: "~/.agy-alt" } }),
      "/home/alice/.agy-alt/history.jsonl"
    );
  });
});
