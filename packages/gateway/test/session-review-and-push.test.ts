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
import { deriveGithubCompareUrl } from "../src/services/collaboration/git-workspaces.js";
import { RuntimeAuthorizationInvalidator } from "../src/services/runtime-authorization-invalidation.js";
import { InMemorySessionManager } from "../src/services/session-manager.js";
import { formatReviewFeedbackMarkdown } from "../src/services/session-review-feedback.js";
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

const okRunner = async (): Promise<CommandResult> => ({ exitCode: 0, stdout: "", stderr: "" });

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

describe("session review feedback & worktree push (P0-2)", () => {
  const cleanupDirs: string[] = [];
  let db: Database.Database;
  let stateDir: string;
  let userId: string;
  let token: string;
  let otherToken: string;
  let submittedMessages: string[];
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    stateDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-rev-state-")));
    cleanupDirs.push(stateDir);
    db = createTestDb(stateDir);
    const users = new UserRepository(db);
    const owner = users.create("rev-owner@example.com", "hash");
    const other = users.create("rev-other@example.com", "hash");
    userId = owner.id;
    token = signJwt({ userId, email: owner.email }, secret);
    otherToken = signJwt({ userId: other.id, email: other.email }, secret);
    submittedMessages = [];

    const backend: TerminalBackendClient = {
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
    const sessionManager = new InMemorySessionManager(backend);
    sessionManager.submitProgrammaticTask = async (_id, input) => {
      submittedMessages.push(input.message);
      return { delivery: "submitted", adapter: input.adapter };
    };

    const app = express();
    app.locals.jwtSecret = secret;
    app.use(express.json());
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

  it("formats review feedback Markdown cleanly and strips unsafe control chars", () => {
    const md = formatReviewFeedbackMarkdown({
      summary: "Focus on edge cases",
      comments: [
        { path: "src/b.ts", line: 12, side: "new", body: "Handle null\r\nnow\x07", snippet: "const x = a;" },
        { path: "src/a.ts", line: 4, side: "old", body: "Keep fallback" },
      ],
    });
    assert.match(md, /### src\/b\.ts/);
    assert.match(md, /- Line 12 \(new\): Handle null\nnow/);
    assert.equal(md.includes("\r"), false);
    assert.equal(md.includes("\x07"), false);
    assert.match(md, /### src\/a\.ts/);
  });

  it("delivers review feedback to supported CLI sessions and returns markdown fallback for terminal sessions", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-rev-repo-")));
    cleanupDirs.push(root);
    const project = new ProjectRepository(db, userId).create({
      name: "rev-proj",
      path: root,
      aiTool: "claude",
    });

    const claudeRes = await reqJson("POST", "/api/v1/sessions", {
      projectId: project.id,
      aiTool: "claude",
    });
    assert.equal(claudeRes.status, 201);
    const claudeId = claudeRes.body.data.session.id;

    const sendRes = await reqJson("POST", `/api/v1/sessions/${claudeId}/review-feedback`, {
      comments: [{ path: "src/app.ts", line: 10, side: "new", body: "Rename variable" }],
    });
    assert.equal(sendRes.status, 200);
    assert.equal(sendRes.body.data.delivered, true);
    assert.equal(submittedMessages.length, 1);
    assert.match(submittedMessages[0]!, /Rename variable/);

    // Cross-tenant access denied.
    const foreign = await reqJson(
      "POST",
      `/api/v1/sessions/${claudeId}/review-feedback`,
      { comments: [{ path: "src/app.ts", line: 1, side: "new", body: "Nope" }] },
      otherToken,
    );
    assert.equal(foreign.status, 404);

    // Plain terminal session returns 409 with markdown fallback.
    const termRes = await reqJson("POST", "/api/v1/sessions", {
      projectId: project.id,
      aiTool: "terminal",
      shell: "sh",
    });
    const termId = termRes.body.data.session.id;
    const unsupported = await reqJson("POST", `/api/v1/sessions/${termId}/review-feedback`, {
      comments: [{ path: "src/app.ts", line: 3, side: "new", body: "Check this" }],
    });
    assert.equal(unsupported.status, 409);
    assert.equal(unsupported.body.details.code, "PROGRAMMATIC_SUBMIT_UNSUPPORTED");
    assert.match(unsupported.body.details.markdown, /Check this/);
  });

  it("derives GitHub compare URLs and pushes worktree branch to configured remote", async () => {
    assert.equal(
      deriveGithubCompareUrl("git@github.com:Lanzhou3/ForgeBadger.git", "main", "forgebadger/session-1"),
      "https://github.com/Lanzhou3/ForgeBadger/compare/main...forgebadger%2Fsession-1?expand=1",
    );
    assert.equal(
      deriveGithubCompareUrl("https://github.com/Lanzhou3/ForgeBadger", "dev", "forgebadger/session-2"),
      "https://github.com/Lanzhou3/ForgeBadger/compare/dev...forgebadger%2Fsession-2?expand=1",
    );

    const bareRemote = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-push-remote-")));
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-push-repo-")));
    cleanupDirs.push(bareRemote, root);
    await git(bareRemote, "init", "--bare", "-b", "main");
    await git(root, "init", "-b", "main");
    fs.writeFileSync(path.join(root, "readme.md"), "hello\n");
    await git(root, "add", "readme.md");
    await git(root, "-c", "user.email=t@fb.local", "-c", "user.name=T", "commit", "-m", "init");
    await git(root, "remote", "add", "origin", bareRemote);
    await git(root, "push", "-u", "origin", "main");

    const project = new ProjectRepository(db, userId).create({
      name: "push-proj",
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
    fs.writeFileSync(path.join(session.workingDir, "readme.md"), "updated\n");

    const pushRes = await reqJson("POST", `/api/v1/sessions/${session.id}/worktree/push`, {
      commitMessage: "feat: update readme in worktree",
    });
    assert.equal(pushRes.status, 200, JSON.stringify(pushRes.body));
    assert.equal(pushRes.body.data.push.branch, `forgebadger/session-${session.id}`);
    assert.equal(pushRes.body.data.push.remote, "origin");
    assert.equal(pushRes.body.data.push.committedPending, true);

    const remoteBranches = await git(bareRemote, "branch", "--list", `forgebadger/session-${session.id}`);
    assert.ok(remoteBranches.includes(`forgebadger/session-${session.id}`));
  });
});
