import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { FleetStore, type FleetRow } from "../../src/services/fleet/fleet-store.js";

/** Shared fleet fixtures for the goal_* execution-machinery tests (a fleet is the only execution scope). */

export function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8",
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Owner", GIT_AUTHOR_EMAIL: "owner@example.com",
      GIT_COMMITTER_NAME: "Owner", GIT_COMMITTER_EMAIL: "owner@example.com" }
  }).trim();
}

export function migratedDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  migrate(drizzle(db), { migrationsFolder: path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/db/migrations") });
  return db;
}

/** A personal git project (initial commit on main) registered for the user. */
export function addGitProject(db: Database.Database, userId: string, files: Record<string, string> = { "README.md": "# Demo\nline2\nline3\n", "src/app.txt": "original app\n" }, name = "demo"): { projectId: string; projectDir: string } {
  const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-fleet-fixture-project-")));
  for (const [relative, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(projectDir, relative)), { recursive: true });
    fs.writeFileSync(path.join(projectDir, relative), content);
  }
  gitIn(projectDir, "init", "-q", "-b", "main"); gitIn(projectDir, "add", "-A"); gitIn(projectDir, "commit", "-q", "-m", "initial");
  const projectId = randomUUID();
  db.prepare("INSERT INTO projects(id,user_id,name,path,ai_tool,status) VALUES(?,?,?,?,?,?)").run(projectId, userId, name, projectDir, "claude", "active");
  return { projectId, projectDir };
}

export function createTestFleet(db: Database.Database, userId: string, projectId: string, grants: string[] = []): { store: FleetStore; fleet: FleetRow } {
  const store = new FleetStore(db, userId);
  return { store, fleet: store.createFleet({ projectId, grants }) };
}

/** A run row scoped to the fleet (copilot_runs.goal_id holds the fleet id). */
export function insertScopedRun(db: Database.Database, userId: string, conversationId: string, scopeId: string | null, status = "running"): string {
  const runId = randomUUID();
  db.prepare(`INSERT INTO copilot_runs(id,user_id,conversation_id,status,goal_id,runtime_version,input_json,created_at,updated_at)
    VALUES(?,?,?,?,?,1,'{}',?,?)`).run(runId, userId, conversationId, status, scopeId, Date.now(), Date.now());
  return runId;
}
