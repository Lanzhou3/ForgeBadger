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

describe("session race / fan-out mode (P1-2)", () => {
  const cleanupDirs: string[] = [];
  let db: Database.Database;
  let stateDir: string;
  let repoDir: string;
  let prevStateDir: string | undefined;
  let userId: string;
  let ownerToken: string;
  let otherToken: string;
  let projectId: string;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-race-test-")));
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
    fs.writeFileSync(path.join(repoDir, "README.md"), "# race\n");
    await git(repoDir, "add", "README.md");
    await git(repoDir, "commit", "-m", "initial commit");

    db = createTestDb(stateDir);
    const users = new UserRepository(db);
    const owner = users.create("race-owner@example.com", "hash");
    const other = users.create("race-other@example.com", "hash");
    userId = owner.id;
    ownerToken = signJwt({ userId, email: owner.email }, secret);
    otherToken = signJwt({ userId: other.id, email: other.email }, secret);

    const project = new ProjectRepository(db, userId).create({
      name: "Race Project",
      path: repoDir,
      aiTool: "claude",
    });
    projectId = project.id;

    const sessionManager = new InMemorySessionManager(fakeBackend());
    const app = express();
    app.use(express.json());
    app.locals.jwtSecret = secret;
    app.locals.db = db;
    app.use(
      "/api/v1/sessions",
      createSessionRoutes(
        db,
        masterKey,
        sessionManager,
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
    try {
      db.close();
    } catch {
      // ignore
    }
    if (prevStateDir === undefined) delete process.env.FORGEBADGER_STATE_DIR;
    else process.env.FORGEBADGER_STATE_DIR = prevStateDir;
    while (cleanupDirs.length > 0) {
      fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("launches 2 isolated contenders from shared HEAD, compares diffs, and adopts winner while cleaning up losers", async () => {
    const startRes = await fetch(`${baseUrl}/api/v1/sessions/race`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        projectId,
        aiTools: ["claude", "codex"],
      }),
    });
    assert.equal(startRes.status, 201);
    const startJson = (await startRes.json()) as {
      data: {
        race: {
          raceId: string;
          baseCommit: string;
          status: string;
          contenders: Array<{
            sessionId: string;
            aiTool: string;
            branch: string;
            workingDir: string;
            status: string;
            changedFilesCount: number;
            changedFiles: string[];
          }>;
        };
      };
    };

    const race = startJson.data.race;
    assert.equal(race.status, "active");
    assert.equal(race.contenders.length, 2);
    const [c1, c2] = race.contenders;
    assert.ok(c1 && c2);
    assert.notEqual(c1.workingDir, c2.workingDir);
    assert.notEqual(c1.branch, c2.branch);
    assert.equal(c1.status, "running");
    assert.equal(c2.status, "running");

    // Simulate contender edits in separate worktrees
    fs.writeFileSync(path.join(c1.workingDir, "winner.txt"), "contender 1 wins\n");
    fs.writeFileSync(path.join(c2.workingDir, "loser.txt"), "contender 2 draft\n");

    const inspectRes = await fetch(`${baseUrl}/api/v1/sessions/races/${race.raceId}`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(inspectRes.status, 200);
    const inspectJson = (await inspectRes.json()) as { data: { race: typeof race } };
    assert.equal(inspectJson.data.race.contenders[0]?.changedFilesCount, 1);
    assert.deepEqual(inspectJson.data.race.contenders[0]?.changedFiles, ["winner.txt"]);
    assert.equal(inspectJson.data.race.contenders[1]?.changedFilesCount, 1);
    assert.deepEqual(inspectJson.data.race.contenders[1]?.changedFiles, ["loser.txt"]);

    // Cross-tenant access must return 404
    const otherRes = await fetch(`${baseUrl}/api/v1/sessions/races/${race.raceId}`, {
      headers: { authorization: `Bearer ${otherToken}` },
    });
    assert.equal(otherRes.status, 404);

    // Adopt contender 1 as winner
    const adoptRes = await fetch(`${baseUrl}/api/v1/sessions/races/${race.raceId}/adopt`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        winnerSessionId: c1.sessionId,
        commitMessage: "feat: adopt contender 1",
        cleanupLosers: true,
      }),
    });
    assert.equal(adoptRes.status, 200);
    const adoptJson = (await adoptRes.json()) as {
      data: {
        race: { status: string; winnerSessionId: string };
        cleanedUpSessionIds: string[];
      };
    };
    assert.equal(adoptJson.data.race.status, "adopted");
    assert.equal(adoptJson.data.race.winnerSessionId, c1.sessionId);
    assert.deepEqual(adoptJson.data.cleanedUpSessionIds, [c2.sessionId]);

    // Winner changes are merged onto main, and loser worktree directory was removed
    assert.equal(fs.readFileSync(path.join(repoDir, "winner.txt"), "utf8"), "contender 1 wins\n");
    assert.equal(fs.existsSync(c2.workingDir), false);
  });
});
