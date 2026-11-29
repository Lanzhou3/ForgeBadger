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
import type { CommandResult } from "../src/lib/dependency-check.js";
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
  const db = new Database(path.join(stateDir, "test.db"));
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
  return {
    async createSession() {},
    async killSession() {},
    async capturePane() {
      return "";
    },
    async listSessions() {
      return [];
    },
    async hasSession() {
      return true;
    },
    async showEnvironment() {
      return {};
    },
    async stageProgrammaticInput() {},
    async pressEnter() {},
  };
}

const okRunner = async (): Promise<CommandResult> => ({ exitCode: 0, stdout: "", stderr: "" });

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

describe("session checkpoints (P0-2)", () => {
  const cleanupDirs: string[] = [];
  let db: Database.Database;
  let stateDir: string;
  let userId: string;
  let token: string;
  let otherToken: string;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    stateDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-ckpt-state-")));
    cleanupDirs.push(stateDir);
    db = createTestDb(stateDir);
    const users = new UserRepository(db);
    const owner = users.create("ckpt-owner@example.com", "hash");
    const other = users.create("ckpt-other@example.com", "hash");
    userId = owner.id;
    token = signJwt({ userId, email: owner.email }, secret);
    otherToken = signJwt({ userId: other.id, email: other.email }, secret);

    const app = express();
    app.locals.jwtSecret = secret;
    app.use(express.json());
    app.use(
      "/api/v1/sessions",
      createSessionRoutes(
        db,
        masterKey,
        new InMemorySessionManager(fakeBackend()),
        new RuntimeAuthorizationInvalidator(),
        undefined,
        okRunner,
      ),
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

  async function reqJson(
    method: string,
    urlPath: string,
    body?: Record<string, unknown>,
    auth = token,
  ): Promise<{ status: number; body: any }> {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${auth}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  it("creates, lists, and safely restores lightweight git checkpoints with backup and symlink preservation", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-ckpt-repo-")));
    cleanupDirs.push(root);
    await git(root, "init", "-b", "main");
    fs.writeFileSync(path.join(root, "index.ts"), "export const step = 0;\n");
    fs.mkdirSync(path.join(root, "node_modules/pkg"), { recursive: true });
    fs.writeFileSync(path.join(root, "node_modules/pkg/a.js"), "export default 1;\n");
    fs.writeFileSync(
      path.join(root, "forgebadger.json"),
      JSON.stringify({ version: 1, sharedPaths: ["node_modules"] }),
    );
    await git(root, "add", "index.ts", "forgebadger.json");
    await git(root, "-c", "user.email=t@fb.local", "-c", "user.name=T", "commit", "-m", "init");

    const project = new ProjectRepository(db, userId).create({
      name: "ckpt-proj",
      path: root,
      aiTool: "claude",
    });

    const createRes = await reqJson("POST", "/api/v1/sessions", {
      projectId: project.id,
      aiTool: "terminal",
      shell: "sh",
      workspaceMode: "worktree",
    });
    assert.equal(createRes.status, 201);
    const session = createRes.body.data.session;
    const workDir: string = session.workingDir;

    // Make step 1 edit + untracked file, then save checkpoint #1.
    fs.writeFileSync(path.join(workDir, "index.ts"), "export const step = 1;\n");
    fs.writeFileSync(path.join(workDir, "kept.txt"), "keep-me\n");
    const save1 = await reqJson("POST", `/api/v1/sessions/${session.id}/checkpoints`, {
      label: "Before refactor",
    });
    assert.equal(save1.status, 201);
    assert.equal(save1.body.data.checkpoint.seq, 1);
    assert.equal(save1.body.data.checkpoint.label, "Before refactor");

    // Further risky edits + extra untracked file in nested directory.
    fs.writeFileSync(path.join(workDir, "index.ts"), "export const step = 999;\n");
    fs.mkdirSync(path.join(workDir, "tmp_dir"), { recursive: true });
    fs.writeFileSync(path.join(workDir, "tmp_dir/extra.ts"), "broken\n");

    const listRes = await reqJson("GET", `/api/v1/sessions/${session.id}/checkpoints`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.checkpoints.length, 1);

    // Cross-tenant access must be blocked.
    const foreignRes = await reqJson("GET", `/api/v1/sessions/${session.id}/checkpoints`, undefined, otherToken);
    assert.equal(foreignRes.status, 404);

    // Restore checkpoint #1.
    const restoreRes = await reqJson("POST", `/api/v1/sessions/${session.id}/checkpoints/1/restore`, {});
    assert.equal(restoreRes.status, 200, JSON.stringify(restoreRes.body));
    assert.equal(restoreRes.body.data.restored.seq, 1);
    assert.equal(restoreRes.body.data.backupCheckpoint.seq, 2);
    assert.match(restoreRes.body.data.backupCheckpoint.label, /Auto-backup before restoring #1/);

    assert.equal(fs.readFileSync(path.join(workDir, "index.ts"), "utf8"), "export const step = 1;\n");
    assert.equal(fs.readFileSync(path.join(workDir, "kept.txt"), "utf8"), "keep-me\n");
    assert.equal(fs.existsSync(path.join(workDir, "tmp_dir/extra.ts")), false);
    assert.equal(fs.lstatSync(path.join(workDir, "node_modules")).isSymbolicLink(), true);
  });
});
