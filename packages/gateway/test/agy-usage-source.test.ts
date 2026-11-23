import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, it } from "node:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { TokenUsageRepository } from "../src/db/repositories/token-usage-repository.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { AgySource } from "../src/services/usage/agy-source.js";
import { createUsageTokenSyncer } from "../src/services/usage/usage-token-syncer.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "fb-agy-usage-")));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function createGatewayTestDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  const migrationsFolder = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/db/migrations"
  );
  migrate(drizzle(db), { migrationsFolder });
  return db;
}

function writeSummariesDb(
  agyHome: string,
  rows: Array<{ conversationId: string; workspaceUris: string[]; parentConversationId?: string }>
): void {
  mkdirSync(agyHome, { recursive: true });
  const db = new Database(path.join(agyHome, "conversation_summaries.db"));
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      workspace_uris TEXT NOT NULL,
      parent_conversation_id TEXT NOT NULL DEFAULT ''
    );
  `);
  const insert = db.prepare(
    "INSERT INTO conversation_summaries (conversation_id, workspace_uris, parent_conversation_id) VALUES (?, ?, ?)"
  );
  for (const row of rows) {
    insert.run(
      row.conversationId,
      JSON.stringify(row.workspaceUris),
      row.parentConversationId ?? ""
    );
  }
  db.close();
}

function writeTranscript(agyHome: string, conversationId: string, lines: string[]): string {
  const logsDir = path.join(agyHome, "brain", conversationId, ".system_generated", "logs");
  mkdirSync(logsDir, { recursive: true });
  const transcriptPath = path.join(logsDir, "transcript.jsonl");
  writeFileSync(transcriptPath, lines.map((line) => `${line}\n`).join(""), "utf8");
  return transcriptPath;
}

describe("AgySource", () => {
  it("attributes SQLite file:// URIs and inherits parent workspaces with cycle protection", () => {
    const root = createTempDir();
    const agyHome = path.join(root, "agy-home");
    const workspace = path.join(root, "workspace-main");
    mkdirSync(workspace, { recursive: true });

    writeSummariesDb(agyHome, [
      { conversationId: "conv-parent", workspaceUris: [pathToFileURL(workspace).href] },
      { conversationId: "conv-child", workspaceUris: [], parentConversationId: "conv-parent" },
      { conversationId: "conv-cycle-a", workspaceUris: [], parentConversationId: "conv-cycle-b" },
      { conversationId: "conv-cycle-b", workspaceUris: [], parentConversationId: "conv-cycle-a" }
    ]);

    const parentTranscript = writeTranscript(agyHome, "conv-parent", [
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-21T03:29:10Z",
        model: "gemini-4-neon-high",
        input_tokens: 1200,
        cache_read_tokens: 400,
        output_tokens: 300
      })
    ]);
    writeTranscript(agyHome, "conv-child", [
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-11-21T03:30:00Z",
        model: "gemini-4-hydrogen-high",
        input_tokens: 500,
        output_tokens: 80,
        cache_write_tokens: 40,
        reasoning_tokens: 25
      })
    ]);
    writeTranscript(agyHome, "conv-cycle-a", [
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        input_tokens: 99,
        output_tokens: 11
      })
    ]);

    const result = new AgySource({ env: { ANTIGRAVITY_CLI_HOME: agyHome } }).scan(null);
    assert.equal(result.records.length, 2);

    const parentRecord = result.records.find((r) => r.requestId === "conv-parent:step:1");
    assert.ok(parentRecord);
    assert.equal(parentRecord.adapter, "agy");
    assert.equal(parentRecord.sessionId, "conv-parent");
    assert.equal(parentRecord.projectPath, workspace);
    assert.equal(parentRecord.modelId, "gemini-4-neon-high");
    assert.equal(parentRecord.inputTokens, 1200);
    assert.equal(parentRecord.cacheReadTokens, 400);
    assert.equal(parentRecord.outputTokens, 300);
    assert.equal(parentRecord.sourceFile, parentTranscript);
    assert.equal(parentRecord.occurredAt.toISOString(), "2026-11-21T03:29:10.000Z");

    const childRecord = result.records.find((r) => r.requestId === "conv-child:step:2");
    assert.ok(childRecord);
    assert.equal(childRecord.projectPath, workspace);
    assert.equal(childRecord.cacheWriteTokens, 40);
    assert.equal(childRecord.reasoningTokens, 25);
  });

  it("defers watermark when workspace is missing and resolves via history.jsonl fallback later", () => {
    const root = createTempDir();
    const agyHome = path.join(root, "agy-home");
    const workspace = path.join(root, "fallback-ws");
    mkdirSync(workspace, { recursive: true });

    writeTranscript(agyHome, "conv-delayed", [
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-21T04:00:00Z",
        model: "gemini-4-neon-high",
        input_tokens: 800,
        output_tokens: 120
      })
    ]);

    const source = new AgySource({ env: { ANTIGRAVITY_CLI_HOME: agyHome } });
    const first = source.scan(null);
    assert.equal(first.records.length, 0);
    assert.equal(first.nextWatermark, "{}");

    writeFileSync(
      path.join(agyHome, "history.jsonl"),
      `not-json\n${JSON.stringify({ conversationId: "conv-delayed", workspace })}\n`,
      "utf8"
    );

    const second = source.scan(first.nextWatermark);
    assert.equal(second.records.length, 1);
    assert.equal(second.records[0]!.projectPath, workspace);
    assert.equal(second.records[0]!.requestId, "conv-delayed:step:1");
  });

  it("filters non-DONE, non-model, and zero-token entries accurately", () => {
    const root = createTempDir();
    const agyHome = path.join(root, "agy-home");
    const workspace = path.join(root, "ws-filter");
    mkdirSync(workspace, { recursive: true });

    writeSummariesDb(agyHome, [
      { conversationId: "conv-filter", workspaceUris: [pathToFileURL(workspace).href] }
    ]);
    writeTranscript(agyHome, "conv-filter", [
      JSON.stringify({ step_index: 1, type: "USER_INPUT", input_tokens: 500 }),
      JSON.stringify({ step_index: 2, type: "TOOL_CALL", output_tokens: 100 }),
      JSON.stringify({ step_index: 3, type: "PLANNER_RESPONSE", status: "RUNNING", input_tokens: 500, output_tokens: 10 }),
      JSON.stringify({ step_index: 4, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 0, output_tokens: 0 }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-high",
        input_tokens: 300,
        cache_read_tokens: 50,
        output_tokens: 75
      })
    ]);

    const result = new AgySource({ env: { ANTIGRAVITY_CLI_HOME: agyHome } }).scan(null);
    assert.equal(result.records.length, 1);
    assert.ok(result.records[0]!.requestId.startsWith("conv-filter:offset:"));
    assert.equal(result.records[0]!.inputTokens, 300);
    assert.equal(result.records[0]!.cacheReadTokens, 50);
    assert.equal(result.records[0]!.outputTokens, 75);
  });

  it("handles incremental byte-offset scanning and torn trailing lines without duplicates", () => {
    const root = createTempDir();
    const agyHome = path.join(root, "agy-home");
    const workspace = path.join(root, "ws-inc");
    mkdirSync(workspace, { recursive: true });

    writeSummariesDb(agyHome, [
      { conversationId: "conv-inc", workspaceUris: [pathToFileURL(workspace).href] }
    ]);

    const line1 = JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-11-21T05:00:00Z",
      model: "gemini-4-neon-high",
      input_tokens: 100,
      output_tokens: 20
    });
    const line2Full = JSON.stringify({
      step_index: 2,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-11-21T05:01:00Z",
      model: "gemini-4-neon-high",
      input_tokens: 200,
      output_tokens: 40
    });
    const splitAt = Math.floor(line2Full.length / 2);
    const line2PartA = line2Full.slice(0, splitAt);
    const line2PartB = line2Full.slice(splitAt);

    const logsDir = path.join(agyHome, "brain", "conv-inc", ".system_generated", "logs");
    mkdirSync(logsDir, { recursive: true });
    const transcriptPath = path.join(logsDir, "transcript.jsonl");
    writeFileSync(transcriptPath, `${line1}\n${line2PartA}`, "utf8");

    const source = new AgySource({ env: { ANTIGRAVITY_CLI_HOME: agyHome } });
    const first = source.scan(null);
    assert.equal(first.records.length, 1);
    assert.equal(first.records[0]!.requestId, "conv-inc:step:1");

    const line3 = JSON.stringify({
      step_index: 3,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-11-21T05:02:00Z",
      model: "gemini-4-neon-high",
      input_tokens: 300,
      output_tokens: 60
    });
    appendFileSync(transcriptPath, `${line2PartB}\n${line3}\n`, "utf8");

    const second = source.scan(first.nextWatermark);
    assert.deepEqual(
      second.records.map((r) => r.requestId),
      ["conv-inc:step:2", "conv-inc:step:3"]
    );

    const third = source.scan(second.nextWatermark);
    assert.equal(third.records.length, 0);
  });

  it("syncs owned project records through UsageTokenSyncer and aggregates summary byAdapter", () => {
    const db = createGatewayTestDb();
    try {
      const root = createTempDir();
      const agyHome = path.join(root, "agy-home");
      const ownedProject = path.join(root, "owned-project");
      const otherProject = path.join(root, "unowned-project");
      mkdirSync(ownedProject, { recursive: true });
      mkdirSync(otherProject, { recursive: true });

      const user = new UserRepository(db).create("agy-usage@example.com", "hash");
      new ProjectRepository(db, user.id).create({
        name: "Owned",
        path: ownedProject,
        aiTool: "agy"
      });

      writeSummariesDb(agyHome, [
        { conversationId: "conv-owned", workspaceUris: [pathToFileURL(ownedProject).href] },
        { conversationId: "conv-other", workspaceUris: [pathToFileURL(otherProject).href] }
      ]);
      writeTranscript(agyHome, "conv-owned", [
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-11-21T06:00:00Z",
          model: "gemini-4-neon-high",
          input_tokens: 1500,
          cache_read_tokens: 500,
          output_tokens: 250
        })
      ]);
      writeTranscript(agyHome, "conv-other", [
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-11-21T06:01:00Z",
          model: "gemini-4-neon-high",
          input_tokens: 9999,
          output_tokens: 999
        })
      ]);

      const syncer = createUsageTokenSyncer(db);
      const source = new AgySource({ env: { ANTIGRAVITY_CLI_HOME: agyHome } });
      const firstSync = syncer.syncForUser(user.id, source);
      assert.equal(firstSync.adapter, "agy");
      assert.equal(firstSync.scanned, 2);
      assert.equal(firstSync.inserted, 1);
      assert.equal(firstSync.excluded, 1);

      const secondSync = syncer.syncForUser(user.id, source);
      assert.equal(secondSync.scanned, 0);
      assert.equal(secondSync.inserted, 0);

      const summary = new TokenUsageRepository(db, user.id).getSummary();
      assert.equal(summary.requestCount, 1);
      assert.equal(summary.totalInputTokens, 1500);
      assert.equal(summary.totalCacheReadTokens, 500);
      assert.equal(summary.totalOutputTokens, 250);
      assert.deepEqual(
        summary.byAdapter.map((b) => b.key),
        ["agy"]
      );
      assert.deepEqual(
        summary.byModel.map((b) => b.key),
        ["gemini-4-neon-high"]
      );
    } finally {
      db.close();
    }
  });
});
