import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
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
import { NotificationRepository } from "../src/db/repositories/notification-repository.js";
import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { SessionRepository } from "../src/db/repositories/session-repository.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { createAttentionRoutes } from "../src/routes/attention.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";

const execFileAsync = promisify(execFile);
const secret = "0123456789abcdef0123456789abcdef";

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

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

describe("attention inbox aggregation & triage (P0-3)", () => {
  const cleanupDirs: string[] = [];
  let db: Database.Database;
  let userId: string;
  let otherUserId: string;
  let token: string;
  let otherToken: string;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    const stateDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-attn-state-")));
    cleanupDirs.push(stateDir);
    db = createTestDb(stateDir);
    const users = new UserRepository(db);
    const owner = users.create("attn-owner@example.com", "hash");
    const other = users.create("attn-other@example.com", "hash");
    userId = owner.id;
    otherUserId = other.id;
    token = signJwt({ userId, email: owner.email }, secret);
    otherToken = signJwt({ userId: otherUserId, email: other.email }, secret);

    const app = express();
    app.locals.jwtSecret = secret;
    app.use(express.json());
    app.use("/api/v1/attention", createAttentionRoutes(db, new ForgeBadgerEventBus()));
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

  it("aggregates approvals, notifications, session faults, dirty worktrees, paused fleets, and enforces snooze/dismiss & tenant isolation", async () => {
    const repoDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-attn-repo-")));
    cleanupDirs.push(repoDir);
    await git(repoDir, "init", "-b", "main");
    fs.writeFileSync(path.join(repoDir, "app.ts"), "export const v = 1;\n");
    await git(repoDir, "add", "app.ts");
    await git(repoDir, "-c", "user.email=t@fb.local", "-c", "user.name=T", "commit", "-m", "init");
    // Dirty working tree inside the worktree directory.
    fs.writeFileSync(path.join(repoDir, "app.ts"), "export const v = 2;\n");

    const project = new ProjectRepository(db, userId).create({
      name: "attn-project",
      path: repoDir,
      aiTool: "claude",
    });

    const sessionsRepo = new SessionRepository(db, userId);
    const errorSession = sessionsRepo.create({
      projectId: project.id,
      name: "broken-claude",
      aiTool: "claude",
      workingDir: repoDir,
    });
    sessionsRepo.update(errorSession.id, { status: "error", errorMessage: "Exited unexpectedly" });

    const wtSession = sessionsRepo.create({
      projectId: project.id,
      name: "wt-codex",
      aiTool: "codex",
      workingDir: repoDir,
      workspaceKind: "worktree",
      workspaceBranch: `forgebadger/session-${randomUUID()}`,
      workspaceTargetBranch: "main",
    });

    new NotificationRepository(db, userId).create({
      type: "permission_prompt",
      category: "session_event",
      titleKey: "notifications.permissionRequired",
      message: "Claude needs permission to run bash",
      href: `/sessions/${wtSession.id}`,
      sessionId: wtSession.id,
    });

    // Copilot pending approval + Fleet deferred approval + Paused fleet.
    const nowSec = Math.floor(Date.now() / 1000);
    const convId = randomUUID();
    const fleetConvId = randomUUID();
    const runId = randomUUID();
    const fleetRunId = randomUUID();
    const fleetId = randomUUID();

    db.prepare(
      `INSERT INTO copilot_conversations (id, user_id, project_id, title, status, created_at, updated_at)
       VALUES (?, ?, ?, 'Fix auth bug', 'active', ?, ?)`,
    ).run(convId, userId, project.id, nowSec, nowSec);
    db.prepare(
      `INSERT INTO copilot_conversations (id, user_id, project_id, title, status, created_at, updated_at)
       VALUES (?, ?, ?, 'Fleet Flagship', 'active', ?, ?)`,
    ).run(fleetConvId, userId, project.id, nowSec, nowSec);
    db.prepare(
      `INSERT INTO fleets (id, user_id, project_id, conversation_id, title, status, paused_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Alpha Fleet', 'paused', 'no_progress', ?, ?)`,
    ).run(fleetId, userId, project.id, fleetConvId, Date.now(), Date.now());
    db.prepare(
      `INSERT INTO copilot_runs (id, conversation_id, user_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'awaiting_approval', ?, ?)`,
    ).run(runId, convId, userId, nowSec, nowSec);
    db.prepare(
      `INSERT INTO copilot_runs (id, conversation_id, user_id, status, goal_id, created_at, updated_at)
       VALUES (?, ?, ?, 'completed', ?, ?, ?)`,
    ).run(fleetRunId, fleetConvId, userId, fleetId, nowSec, nowSec);
    db.prepare(
      `INSERT INTO copilot_pending_actions (id, run_id, user_id, tool, input_json, input_digest, status, created_at, updated_at)
       VALUES ('act-1', ?, ?, 'project_write_file', '{}', 'd1', 'pending', ?, ?)`,
    ).run(runId, userId, nowSec, nowSec);
    db.prepare(
      `INSERT INTO copilot_pending_actions (id, run_id, user_id, tool, input_json, input_digest, status, created_at, updated_at)
       VALUES ('act-2', ?, ?, 'fleet_dispatch_task', '{}', 'd2', 'deferred', ?, ?)`,
    ).run(fleetRunId, userId, nowSec, nowSec);

    const inboxRes = await reqJson("GET", "/api/v1/attention/inbox");
    assert.equal(inboxRes.status, 200);
    const items = inboxRes.body.data.items as Array<any>;
    const keys = items.map((i) => i.itemKey);
    assert.equal(keys[0], "approval:act-1");
    assert.ok(keys.includes(`session_notif:${wtSession.id}:permission_prompt`));
    assert.ok(keys.includes("approval:act-2"));
    assert.ok(keys.includes(`session_status:${errorSession.id}`));
    assert.ok(keys.includes(`fleet_paused:${fleetId}`));
    assert.ok(keys.includes(`worktree_changes:${wtSession.id}`));
    assert.equal(inboxRes.body.data.counts.urgent, 3);

    // Tenant isolation: another user sees nothing.
    const otherInbox = await reqJson("GET", "/api/v1/attention/inbox", undefined, otherToken);
    assert.equal(otherInbox.status, 200);
    assert.equal(otherInbox.body.data.items.length, 0);

    // Snooze act-1.
    const snoozeRes = await reqJson("POST", "/api/v1/attention/snooze", {
      itemKey: "approval:act-1",
      durationMinutes: 30,
    });
    assert.equal(snoozeRes.status, 200);
    const afterSnooze = await reqJson("GET", "/api/v1/attention/inbox");
    assert.equal(afterSnooze.body.data.items.some((i: any) => i.itemKey === "approval:act-1"), false);
    assert.equal(afterSnooze.body.data.counts.snoozed, 1);

    const withSnoozed = await reqJson("GET", "/api/v1/attention/inbox?includeSnoozed=true");
    assert.equal(withSnoozed.body.data.items.some((i: any) => i.itemKey === "approval:act-1"), true);

    // Restore act-1, dismiss act-2.
    await reqJson("POST", "/api/v1/attention/restore", { itemKey: "approval:act-1" });
    await reqJson("POST", "/api/v1/attention/dismiss", { itemKey: "approval:act-2" });
    const finalInbox = await reqJson("GET", "/api/v1/attention/inbox");
    assert.equal(finalInbox.body.data.items.some((i: any) => i.itemKey === "approval:act-1"), true);
    assert.equal(finalInbox.body.data.items.some((i: any) => i.itemKey === "approval:act-2"), false);
  });
});
