import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import express from "express";

import { signJwt } from "../src/auth/jwt.js";
import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { SessionRepository } from "../src/db/repositories/session-repository.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import type { CommandResult } from "../src/lib/dependency-check.js";
import { createProjectRoutes } from "../src/routes/projects.js";
import { createSessionRoutes } from "../src/routes/sessions.js";
import { RuntimeAuthorizationInvalidator } from "../src/services/runtime-authorization-invalidation.js";
import { InMemorySessionManager } from "../src/services/session-manager.js";
import type { TerminalBackendClient } from "../src/services/terminal-backend.js";

const execFileAsync = promisify(execFile);
const secret = "0123456789abcdef0123456789abcdef";
const masterKey = "abcdef0123456789abcdef0123456789".repeat(2);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

function createTestDb(stateDir: string): Database.Database {
  const dbPath = path.join(stateDir, "test.db");
  const db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
  const drizzleDb = drizzle(db);
  const migrationsFolder = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/db/migrations",
  );
  migrate(drizzleDb, { migrationsFolder });
  return db;
}

function fakeBackend(): TerminalBackendClient {
  const live = new Set<string>();
  return {
    async createSession(name) {
      live.add(name);
    },
    async killSession(name) {
      live.delete(name);
    },
    async capturePane() {
      return "";
    },
    async listSessions() {
      return Array.from(live);
    },
    async hasSession(name) {
      return live.has(name);
    },
    async showEnvironment() {
      return {};
    },
    async stageProgrammaticInput() {},
    async pressEnter() {},
  };
}

const okRunner = async (): Promise<CommandResult> => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
});

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

describe("session worktree isolation lifecycle (P0-1)", () => {
  const cleanupDirs: string[] = [];
  let db: Database.Database;
  let stateDir: string;
  let userId: string;
  let otherUserId: string;
  let token: string;
  let otherToken: string;
  let sessionManager: InMemorySessionManager;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    stateDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-swt-state-")));
    cleanupDirs.push(stateDir);
    db = createTestDb(stateDir);
    const users = new UserRepository(db);
    const owner = users.create("swt-owner@example.com", "hash");
    const other = users.create("swt-other@example.com", "hash");
    userId = owner.id;
    otherUserId = other.id;
    token = signJwt({ userId, email: owner.email }, secret);
    otherToken = signJwt({ userId: otherUserId, email: other.email }, secret);
    sessionManager = new InMemorySessionManager(fakeBackend());
    const invalidator = new RuntimeAuthorizationInvalidator();

    const app = express();
    app.locals.jwtSecret = secret;
    app.use(express.json());
    app.use(
      "/api/v1/projects",
      createProjectRoutes(db, masterKey, sessionManager, invalidator),
    );
    app.use(
      "/api/v1/sessions",
      createSessionRoutes(db, masterKey, sessionManager, invalidator, undefined, okRunner),
    );

    server = http.createServer(app);
    baseUrl = await listen(server);
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  async function requestJson(
    method: string,
    urlPath: string,
    body?: Record<string, unknown>,
    authToken = token,
  ): Promise<{ status: number; body: any }> {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${authToken}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  async function createGitProject(withWorkspaceConfig = true): Promise<{ id: string; root: string }> {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-swt-repo-")));
    cleanupDirs.push(root);
    await git(root, "init", "-b", "main");
    fs.writeFileSync(path.join(root, "app.ts"), "export const version = 1;\n");
    if (withWorkspaceConfig) {
      fs.mkdirSync(path.join(root, "node_modules/demo"), { recursive: true });
      fs.writeFileSync(path.join(root, "node_modules/demo/index.js"), "export default 42;\n");
      fs.writeFileSync(
        path.join(root, "forgebadger.json"),
        JSON.stringify({
          version: 1,
          sharedPaths: ["node_modules"],
          setupCommand: "node -e \"require('fs').writeFileSync('.setup-ran', 'ok')\"",
        }),
      );
      await git(root, "add", "app.ts", "forgebadger.json");
    } else {
      await git(root, "add", "app.ts");
    }
    await git(
      root,
      "-c",
      "user.email=test@forgebadger.local",
      "-c",
      "user.name=Test",
      "commit",
      "-m",
      "initial",
    );

    const project = new ProjectRepository(db, userId).create({
      name: "demo-repo",
      path: root,
      aiTool: "claude",
    });
    return { id: project.id, root };
  }

  it("inspects workspace config, launches isolated worktree session, commits, merges, and cleans up", async () => {
    const { id: projectId, root } = await createGitProject(true);

    const inspectRes = await requestJson("GET", `/api/v1/projects/${projectId}/workspace-config`);
    assert.equal(inspectRes.status, 200);
    assert.equal(inspectRes.body.data.workspace.worktreeSupported, true);
    assert.equal(inspectRes.body.data.workspace.configPresent, true);
    assert.deepEqual(inspectRes.body.data.workspace.config.sharedPaths, ["node_modules"]);

    const createRes = await requestJson("POST", "/api/v1/sessions", {
      projectId,
      aiTool: "terminal",
      shell: "sh",
      workspaceMode: "worktree",
      runSetup: true,
    });
    assert.equal(createRes.status, 201, JSON.stringify(createRes.body));
    const session = createRes.body.data.session;
    assert.equal(session.workspaceKind, "worktree");
    assert.equal(session.workspaceBranch, `forgebadger/session-${session.id}`);
    assert.equal(session.workspaceTargetBranch, "main");
    assert.notEqual(session.workingDir, root);
    assert.ok(session.workingDir.startsWith(path.join(stateDir, "session-worktrees")));
    assert.equal(fs.lstatSync(path.join(session.workingDir, "node_modules")).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(session.workingDir, ".setup-ran"), "utf8"), "ok");
    fs.unlinkSync(path.join(session.workingDir, ".setup-ran"));

    // Modify file only inside worktree; main project tree remains clean.
    fs.writeFileSync(path.join(session.workingDir, "app.ts"), "export const version = 2;\n");
    assert.equal(fs.readFileSync(path.join(root, "app.ts"), "utf8"), "export const version = 1;\n");

    const changesRes = await requestJson("GET", `/api/v1/sessions/${session.id}/git/changes`);
    assert.equal(changesRes.status, 200);
    assert.equal(changesRes.body.data.git.branch, `forgebadger/session-${session.id}`);
    assert.ok(changesRes.body.data.git.changed.some((entry: any) => entry.path === "app.ts"));

    // Cross-tenant access must be denied.
    const foreignRes = await requestJson("GET", `/api/v1/sessions/${session.id}/git/changes`, undefined, otherToken);
    assert.equal(foreignRes.status, 404);

    const diffRes = await requestJson(
      "GET",
      `/api/v1/sessions/${session.id}/git/diff?path=${encodeURIComponent("app.ts")}`,
    );
    assert.equal(diffRes.status, 200);
    assert.match(diffRes.body.data.file.diff, /\+export const version = 2;/);

    const stageRes = await requestJson("POST", `/api/v1/sessions/${session.id}/git/stage`, {
      paths: ["app.ts"],
    });
    assert.equal(stageRes.status, 200);

    const commitRes = await requestJson("POST", `/api/v1/sessions/${session.id}/git/commit`, {
      message: "feat: bump version in worktree",
    });
    assert.equal(commitRes.status, 200);
    assert.ok(commitRes.body.data.hash);

    // Cleanup while session is still running is refused with 409.
    const cleanupRunningRes = await requestJson("POST", `/api/v1/sessions/${session.id}/worktree/cleanup`, {});
    assert.equal(cleanupRunningRes.status, 409);
    assert.equal(cleanupRunningRes.body.details.code, "SESSION_STILL_RUNNING");

    // Merge worktree back into main project branch without committing node_modules symlink.
    const mergeRes = await requestJson("POST", `/api/v1/sessions/${session.id}/worktree/merge`, {});
    assert.equal(mergeRes.status, 200, JSON.stringify(mergeRes.body));
    assert.equal(mergeRes.body.data.merge.targetBranch, "main");
    assert.equal(fs.readFileSync(path.join(root, "app.ts"), "utf8"), "export const version = 2;\n");

    // Stop session then clean up worktree directory.
    await sessionManager.stopSession(session.id, session.runtimeSessionName ?? undefined, userId);
    new SessionRepository(db, userId).update(session.id, { status: "stopped" });

    const cleanupRes = await requestJson("POST", `/api/v1/sessions/${session.id}/worktree/cleanup`, {});
    assert.equal(cleanupRes.status, 200, JSON.stringify(cleanupRes.body));
    assert.equal(cleanupRes.body.data.removed, true);
    assert.equal(fs.existsSync(session.workingDir), false);
    // Branch is preserved for recovery.
    const branches = await git(root, "branch", "--list", `forgebadger/session-${session.id}`);
    assert.ok(branches.includes(`forgebadger/session-${session.id}`));
  });

  it("merges pending edits when a managed hook file sits in an ignored directory", async () => {
    // Regression: `git add -A -- . :(exclude).claude/settings.local.json` exits 1
    // ("paths are ignored") when .claude/ is gitignored, which failed every merge.
    const { id: projectId, root } = await createGitProject(false);
    fs.writeFileSync(path.join(root, ".gitignore"), ".claude\n");
    await git(root, "add", ".gitignore");
    await git(root, "-c", "user.email=test@forgebadger.local", "-c", "user.name=Test", "commit", "-m", "ignore .claude");

    const createRes = await requestJson("POST", "/api/v1/sessions", {
      projectId,
      aiTool: "terminal",
      shell: "sh",
      workspaceMode: "worktree",
    });
    assert.equal(createRes.status, 201, JSON.stringify(createRes.body));
    const session = createRes.body.data.session;
    fs.mkdirSync(path.join(session.workingDir, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(session.workingDir, ".claude/settings.local.json"), "{}\n");
    fs.writeFileSync(path.join(session.workingDir, "app.ts"), "export const version = 3;\n");

    const mergeRes = await requestJson("POST", `/api/v1/sessions/${session.id}/worktree/merge`, {});
    assert.equal(mergeRes.status, 200, JSON.stringify(mergeRes.body));
    assert.equal(mergeRes.body.data.merge.committedPending, true);
    assert.equal(fs.readFileSync(path.join(root, "app.ts"), "utf8"), "export const version = 3;\n");
    assert.equal(await git(root, "ls-files", ".claude"), "");
  });

  it("refuses worktree launch for non-git projects without creating a broken session row", async () => {
    const nonGitRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-swt-nongit-")));
    cleanupDirs.push(nonGitRoot);
    const project = new ProjectRepository(db, userId).create({
      name: "plain-dir",
      path: nonGitRoot,
      aiTool: "claude",
    });

    const inspectRes = await requestJson("GET", `/api/v1/projects/${project.id}/workspace-config`);
    assert.equal(inspectRes.status, 200);
    assert.equal(inspectRes.body.data.workspace.worktreeSupported, false);

    const createRes = await requestJson("POST", "/api/v1/sessions", {
      projectId: project.id,
      aiTool: "terminal",
      shell: "sh",
      workspaceMode: "worktree",
    });
    assert.equal(createRes.status, 409);
    assert.equal(createRes.body.details.code, "SESSION_WORKTREE_GIT_REQUIRED");
    assert.equal(new SessionRepository(db, userId).list().length, 0);
  });
});
