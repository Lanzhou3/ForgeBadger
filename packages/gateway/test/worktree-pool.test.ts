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
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { createProjectRoutes } from "../src/routes/projects.js";
import { RuntimeAuthorizationInvalidator } from "../src/services/runtime-authorization-invalidation.js";
import { provisionSessionWorktree } from "../src/services/session-worktrees.js";
import {
  awaitProjectPoolIdle,
  drainProjectWorktreePool,
  inspectProjectWorktreePool,
  warmProjectPool,
} from "../src/services/worktree-pool.js";

const execFileAsync = promisify(execFile);
const secret = "0123456789abcdef0123456789abcdef";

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

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

describe("pre-warmed worktree pool (P1-4)", () => {
  const cleanupDirs: string[] = [];
  let db: Database.Database;
  let stateDir: string;
  let repoDir: string;
  let prevStateDir: string | undefined;
  let userId: string;
  let otherUserId: string;
  let projectId: string;

  beforeEach(async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-wt-pool-")));
    cleanupDirs.push(tmp);
    stateDir = path.join(tmp, "state");
    repoDir = path.join(tmp, "repo");
    fs.mkdirSync(stateDir, { recursive: true });
    fs.mkdirSync(repoDir, { recursive: true });

    prevStateDir = process.env.FORGEBADGER_STATE_DIR;
    process.env.FORGEBADGER_STATE_DIR = stateDir;

    await git(repoDir, "init", "-b", "main");
    await git(repoDir, "config", "user.name", "ForgeBadger Test");
    await git(repoDir, "config", "user.email", "test@forgebadger.local");
    fs.mkdirSync(path.join(repoDir, "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "node_modules/marker.txt"), "deps");
    fs.writeFileSync(path.join(repoDir, ".env.local"), "PORT=3000\n");
    fs.writeFileSync(path.join(repoDir, "README.md"), "# initial\n");
    fs.writeFileSync(
      path.join(repoDir, "forgebadger.json"),
      JSON.stringify({
        version: 1,
        sharedPaths: ["node_modules"],
        copyPaths: [".env.local"],
      }),
    );
    await git(repoDir, "add", "README.md", "forgebadger.json");
    await git(repoDir, "commit", "-m", "initial commit");

    db = createTestDb(stateDir);
    const users = new UserRepository(db);
    const owner = users.create("owner@example.com", "hash");
    const other = users.create("other@example.com", "hash");
    userId = owner.id;
    otherUserId = other.id;

    const project = new ProjectRepository(db, userId).create({
      name: "Pool Demo",
      path: repoDir,
      aiTool: "claude",
    });
    projectId = project.id;
  });

  afterEach(async () => {
    await awaitProjectPoolIdle();
    try {
      db.close();
    } catch {
      // ignore
    }
    if (prevStateDir === undefined) delete process.env.FORGEBADGER_STATE_DIR;
    else process.env.FORGEBADGER_STATE_DIR = prevStateDir;
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("warms slots, claims on provision, invalidates stale HEAD, and drains cleanly", async () => {
    const project = new ProjectRepository(db, userId).getById(projectId)!;
    const headBefore = await git(repoDir, "rev-parse", "HEAD");

    const warmed = await warmProjectPool(db, userId, project, 2);
    assert.equal(warmed.readyCount, 2);
    assert.equal(warmed.staleCount, 0);
    assert.equal(warmed.currentHead, headBefore);

    // Provision claims one pre-warmed slot (with sharedPaths symlink + copyPaths intact)
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const provisioned = await provisionSessionWorktree(db, userId, project, sessionId);
    assert.equal(provisioned.branch, `forgebadger/session-${sessionId}`);
    assert.equal(provisioned.baseCommit, headBefore);
    assert.equal(provisioned.targetBranch, "main");
    assert.deepEqual(provisioned.linkedPaths, ["node_modules"]);
    assert.deepEqual(provisioned.copiedPaths, [".env.local"]);
    assert.equal(fs.lstatSync(path.join(provisioned.path, "node_modules")).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(provisioned.path, ".env.local"), "utf8"), "PORT=3000\n");

    // Advance HEAD on main so remaining pooled slot becomes stale
    fs.writeFileSync(path.join(repoDir, "README.md"), "# updated\n");
    await git(repoDir, "add", "README.md");
    await git(repoDir, "commit", "-m", "second commit");
    const headAfter = await git(repoDir, "rev-parse", "HEAD");
    assert.notEqual(headAfter, headBefore);

    const inspected = await inspectProjectWorktreePool(db, userId, project);
    assert.equal(inspected.currentHead, headAfter);
    assert.equal(inspected.staleCount, 1);
    assert.equal(inspected.readyCount, 0);

    // Re-warming prunes stale slots and leaves targetSize fresh slots at headAfter
    const rewarmed = await warmProjectPool(db, userId, project, 2);
    assert.equal(rewarmed.readyCount, 2);
    assert.equal(rewarmed.staleCount, 0);
    assert.ok(rewarmed.slots.every((s) => s.baseCommit === headAfter && s.status === "ready"));

    const drained = await drainProjectWorktreePool(db, userId, project);
    assert.equal(drained.removedCount, 2);
    const afterDrain = await inspectProjectWorktreePool(db, userId, project);
    assert.equal(afterDrain.readyCount, 0);
    assert.equal(afterDrain.staleCount, 0);

    // Verify background auto-refill triggers when forgebadger.json declares poolSize: 1
    fs.writeFileSync(
      path.join(repoDir, "forgebadger.json"),
      JSON.stringify({ version: 1, sharedPaths: ["node_modules"], copyPaths: [".env.local"], poolSize: 1 }),
    );
    await warmProjectPool(db, userId, project);
    const sessionId2 = "22222222-2222-4222-8222-222222222222";
    await provisionSessionWorktree(db, userId, project, sessionId2);
    await new Promise((r) => setTimeout(r, 30));
    await awaitProjectPoolIdle(project.id);
    const autoRefilled = await inspectProjectWorktreePool(db, userId, project);
    assert.equal(autoRefilled.readyCount, 1);
  });

  it("exposes GET/POST/DELETE worktree-pool HTTP endpoints and enforces tenant isolation", async () => {
    const nonGitDir = path.join(path.dirname(repoDir), "plain");
    fs.mkdirSync(nonGitDir, { recursive: true });
    const nonGitProject = new ProjectRepository(db, userId).create({
      name: "Plain Dir",
      path: nonGitDir,
      aiTool: "claude",
    });

    const app = express();
    app.use(express.json());
    app.locals.jwtSecret = secret;
    app.locals.db = db;
    app.use(
      "/api/v1/projects",
      createProjectRoutes(db, new RuntimeAuthorizationInvalidator()),
    );
    const server = http.createServer(app);
    const baseUrl = await listen(server);
    const ownerToken = signJwt({ userId, email: "owner@example.com" }, secret);
    const otherToken = signJwt({ userId: otherUserId, email: "other@example.com" }, secret);

    try {
      const warmRes = await fetch(`${baseUrl}/api/v1/projects/${projectId}/worktree-pool/warm`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ size: 1 }),
      });
      assert.equal(warmRes.status, 200);
      const warmJson = (await warmRes.json()) as { data: { pool: { readyCount: number } } };
      assert.equal(warmJson.data.pool.readyCount, 1);

      const getRes = await fetch(`${baseUrl}/api/v1/projects/${projectId}/worktree-pool`, {
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(getRes.status, 200);
      const getJson = (await getRes.json()) as { data: { pool: { readyCount: number } } };
      assert.equal(getJson.data.pool.readyCount, 1);

      const tenantRes = await fetch(`${baseUrl}/api/v1/projects/${projectId}/worktree-pool`, {
        headers: { authorization: `Bearer ${otherToken}` },
      });
      assert.equal(tenantRes.status, 404);

      const nonGitRes = await fetch(`${baseUrl}/api/v1/projects/${nonGitProject.id}/worktree-pool/warm`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ size: 1 }),
      });
      assert.equal(nonGitRes.status, 409);

      const delRes = await fetch(`${baseUrl}/api/v1/projects/${projectId}/worktree-pool`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(delRes.status, 200);
      const delJson = (await delRes.json()) as { data: { removedCount: number } };
      assert.equal(delJson.data.removedCount, 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
