import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { runSandboxCommand, sandboxCommandEnv, readSandboxFile, writeSandboxFile } from "../src/services/agent/goal-sandbox.js";
import { ensureGoalWorkspace, goalWorktreeBase } from "../src/services/execution/workspace.js";
import { createFleetSandboxTools } from "../src/services/agent/tools/fleet-sandbox-tool.js";
import type { AgentToolContext } from "../src/services/agent/tool-registry.js";
import { AgentError } from "../src/services/agent/types.js";
import { addGitProject, createTestFleet, insertScopedRun, migratedDb } from "./helpers/fleet-fixture.js";
import { scopeOfFleet } from "../src/services/execution/scope.js";

const stateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-goal-sandbox-state-")));
process.env.FORGEBADGER_STATE_DIR = stateRoot;

interface SandboxFixture {
  db: Database.Database;
  userId: string;
  projectDir: string;
  goalId: string;
  runId: string;
  sandboxDir: string;
  tool(name: string): { execute(input: unknown, context: AgentToolContext): Promise<unknown> };
  context: AgentToolContext;
  /** Provision the fleet worktree now (the tools do it lazily). */
  provision(): Promise<string>;
}

function createFixture(): SandboxFixture {
  const db = migratedDb();
  const user = new UserRepository(db).create(`goal-sandbox-${randomUUID()}@example.com`, "hash");
  const { projectId, projectDir } = addGitProject(db, user.id);
  const { store, fleet } = createTestFleet(db, user.id, projectId);
  const runId = insertScopedRun(db, user.id, fleet.conversation_id, fleet.id);
  const tools = new Map(createFleetSandboxTools().map(tool => [tool.name, tool]));
  const context = { db, userId: user.id, masterKey: "k", runId } as AgentToolContext;
  return {
    db, userId: user.id, projectDir, goalId: fleet.id, runId, sandboxDir: path.join(goalWorktreeBase(db), fleet.id),
    tool: name => tools.get(name)!, context,
    async provision() { return (await ensureGoalWorkspace(db, user.id, scopeOfFleet(store.getFleet(fleet.id)!), { id: projectId, path: projectDir })).path; }
  };
}

describe("fleet workspace file tools", () => {
  const fixtures: Database.Database[] = [];
  function tracked(): SandboxFixture { const fixture = createFixture(); fixtures.push(fixture.db); return fixture; }

  after(() => { for (const db of fixtures) if (db.open) db.close(); fs.rmSync(stateRoot, { recursive: true, force: true }); });

  it("writes, reads and edits sandbox files without touching the real project", async () => {
    const fixture = tracked();
    const write = fixture.tool("fleet_file_write");
    const read = fixture.tool("fleet_file_read");
    const edit = fixture.tool("fleet_file_edit");
    await write.execute({ path: "docs/guide.md", content: "# Guide\nstep one\n" }, fixture.context);
    assert.equal(fs.readFileSync(path.join(fixture.sandboxDir, "docs", "guide.md"), "utf8"), "# Guide\nstep one\n");
    assert.equal(fs.existsSync(path.join(fixture.projectDir, "docs", "guide.md")), false);
    const readBack = await read.execute({ path: "docs/guide.md" }, fixture.context) as { content: string; totalLines: number; truncated: boolean };
    assert.equal(readBack.content, "# Guide\nstep one\n");
    assert.equal(readBack.totalLines, 3);
    const edited = await edit.execute({ path: "docs/guide.md", old_string: "step one", new_string: "step two" }, fixture.context) as { replacements: number };
    assert.equal(edited.replacements, 1);
    assert.equal(fs.readFileSync(path.join(fixture.sandboxDir, "docs", "guide.md"), "utf8"), "# Guide\nstep two\n");
  });

  it("rejects edit when old_string is missing or ambiguous", async () => {
    const fixture = tracked();
    const write = fixture.tool("fleet_file_write");
    const edit = fixture.tool("fleet_file_edit");
    await write.execute({ path: "a.txt", content: "one two one\n" }, fixture.context);
    await assert.rejects(edit.execute({ path: "a.txt", old_string: "three", new_string: "x" }, fixture.context),
      (error: unknown) => error instanceof AgentError && error.code === "COPILOT_GOAL_EDIT_NO_MATCH");
    await assert.rejects(edit.execute({ path: "a.txt", old_string: "one", new_string: "x" }, fixture.context),
      (error: unknown) => error instanceof AgentError && error.code === "COPILOT_GOAL_EDIT_AMBIGUOUS");
  });

  it("rejects traversal, absolute paths and symlink escapes", async () => {
    const fixture = tracked();
    await fixture.provision();
    const outside = path.join(stateRoot, "outside-secret.txt");
    fs.writeFileSync(outside, "secret");
    fs.symlinkSync(outside, path.join(fixture.sandboxDir, "escape-link"));
    assert.throws(() => writeSandboxFile(fixture.sandboxDir, "../outside-write.txt", "nope"), /escapes approved project root/);
    assert.throws(() => writeSandboxFile(fixture.sandboxDir, "/etc/goal-abs", "nope"), /absolute paths are not allowed/);
    // Symlink escapes fail closed; safeResolve may reject the resolved realpath
    // before the per-component symlink guard runs - any refusal is correct.
    assert.throws(() => readSandboxFile(fixture.sandboxDir, "escape-link"));
    assert.throws(() => writeSandboxFile(fixture.sandboxDir, "escape-link", "overwrite"));
    assert.throws(() => writeSandboxFile(fixture.sandboxDir, "escape-link/nested.txt", "x"));
    assert.equal(fs.readFileSync(outside, "utf8"), "secret");
    // The same guards hold through the tools (they resolve the fleet worktree themselves).
    await assert.rejects(fixture.tool("fleet_file_write").execute({ path: "../tool-escape.txt", content: "x" }, fixture.context));
    await assert.rejects(fixture.tool("fleet_file_read").execute({ path: "escape-link" }, fixture.context));
  });

  it("keeps file tools away from git metadata and CLI configuration", async () => {
    const fixture = tracked();
    await fixture.provision();
    for (const target of [".git", ".git/config", ".claude/settings.local.json", ".codex/hooks.json", ".mcp.json"])
      await assert.rejects(fixture.tool("fleet_file_write").execute({ path: target, content: "{}" }, fixture.context),
        (error: unknown) => error instanceof AgentError && error.code === "COPILOT_GOAL_PATH_INVALID", target);
  });

  it("runs commands with a minimal secret-free environment (P0)", async () => {
    const fixture = tracked();
    await fixture.provision();
    process.env.FORGEBADGER_MASTER_KEY_SENTINEL = "super-secret-value";
    process.env.RANDOM_API_TOKEN = "token-value";
    try {
      const direct = sandboxCommandEnv();
      assert.equal(direct.FORGEBADGER_MASTER_KEY_SENTINEL, undefined);
      assert.equal(direct.RANDOM_API_TOKEN, undefined);
      assert.equal(direct.PATH !== undefined, true);
      assert.equal(direct.HOME !== undefined, true);
      const result = await runSandboxCommand(fixture.sandboxDir, "printenv");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout.includes("super-secret-value"), false);
      assert.equal(result.stdout.includes("token-value"), false);
      assert.equal(/FORGEBADGER_/u.test(result.stdout), false);
      assert.equal(result.stdout.includes("PATH="), true);
    } finally {
      delete process.env.FORGEBADGER_MASTER_KEY_SENTINEL;
      delete process.env.RANDOM_API_TOKEN;
    }
  });

  it("refuses file tools outside a fleet run context", async () => {
    const fixture = tracked();
    // A run id that belongs to no fleet run resolves to no fleet context.
    const read = fixture.tool("fleet_file_read");
    await assert.rejects(read.execute({ path: "README.md" }, { ...fixture.context, runId: randomUUID() }),
      (error: unknown) => error instanceof AgentError && error.code === "COPILOT_GOAL_CONTEXT_REQUIRED");
  });
});
