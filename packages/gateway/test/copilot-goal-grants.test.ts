import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { z } from "zod";

import { InMemorySessionManager } from "../src/services/session-manager.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { CopilotConversationLog } from "../src/services/agent/conversation-log.js";
import { FleetStore } from "../src/services/fleet/fleet-store.js";
import { addGitProject, createTestFleet } from "./helpers/fleet-fixture.js";
import { goalGrantForTool, GOAL_GRANT_TOOLS } from "../src/services/agent/goal-grants.js";
import { createCopilotOrchestrator } from "../src/services/agent/orchestrator.js";
import type { AgentLlmClient, AgentLlmStreamEvent } from "../src/services/agent/orchestrator-types.js";
import { createAgentToolRegistry } from "../src/services/agent/tool-registry.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";

const jwtSecret = "0123456789abcdef0123456789abcdef";
const masterKey = "abcdef0123456789abcdef0123456789";
process.env.FORGEBADGER_JWT_SECRET = jwtSecret;
process.env.FORGEBADGER_MASTER_KEY = masterKey;

function createTestDb(): Database.Database {
  const db = new Database(":memory:");
  const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/db/migrations");
  migrate(drizzle(db), { migrationsFolder });
  return db;
}

/** LLM that requests the operate tool exactly once, then answers with text. */
function toolCallingLlm(toolName: string, argumentsJson: string): AgentLlmClient {
  let calls = 0;
  return {
    async stream(request) {
      calls += 1;
      const emit = request.onEvent as (event: AgentLlmStreamEvent) => void;
      if (calls === 1) {
        emit({ type: "tool_call", toolCall: { id: "op-1", name: toolName, arguments: argumentsJson } });
        return { message: "" };
      }
      return { message: "done" };
    },
    async summarize() { return ""; },
    async generateTitle() { return ""; }
  };
}

interface GrantFixture {
  db: Database.Database;
  userId: string;
  conversationId: string;
  orchestrator: ReturnType<typeof createCopilotOrchestrator>;
  log: CopilotConversationLog;
  fleetId: string;
  fleetConversationId: string;
  store: FleetStore;
  admitRun(fleetId: string): Promise<string>;
}

function grantFixture(grants?: string[]): GrantFixture {
  const db = createTestDb();
  const user = new UserRepository(db).create("goal-grants@example.com", "hash");
  const log = new CopilotConversationLog(db, user.id);
  const conversation = log.createConversation();
  // fleet_run_checks is an operate-class goal tool visible to fleet runs; the fixture tool replaces its execution so only the gate is under test.
  const registry = createAgentToolRegistry([{
    name: "fleet_run_checks",
    description: "operate fixture",
    risk: "operate",
    requiresApproval: true,
    inputSchema: z.object({ command: z.string().min(1).max(128) }).strict(),
    async execute() { return { exitCode: 0 }; }
  }]);
  const orchestrator = createCopilotOrchestrator({
    db, masterKey, toolRegistry: registry, llm: toolCallingLlm("fleet_run_checks", JSON.stringify({ command: "true" })), eventBus: new ForgeBadgerEventBus(),
    sessionManager: new InMemorySessionManager({
      async createSession() {}, async killSession() {}, async capturePane() { return ""; }, async listSessions() { return []; }
    } as never)
  });
  const { projectId } = addGitProject(db, user.id, { "README.md": "# Grants\n" }, "grants-fleet");
  const { store, fleet } = createTestFleet(db, user.id, projectId, grants ?? []);
  return {
    db, userId: user.id, conversationId: conversation.id, orchestrator, log, fleetId: fleet.id, fleetConversationId: fleet.conversation_id, store,
    async admitRun(runFleetId: string) {
      return orchestrator.enqueue({
        userId: user.id, conversationId: fleet.conversation_id, userText: "please start a session",
        source: "user", clientRequestId: randomUUID(),
        goalId: runFleetId
      });
    }
  };
}

async function driveRun(fixture: GrantFixture, runId: string): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
  await fixture.orchestrator.executeRun(fixture.userId, runId);
}

describe("fleet authorization grants in the approval gate", () => {
  const dbs: Database.Database[] = [];
  function tracked(fixture: GrantFixture) { dbs.push(fixture.db); return fixture; }

  after(() => { for (const db of dbs) if (db.open) db.close(); });

  it("auto-approves a covered operate tool inside a granted fleet run and journals it", async () => {
    const fixture = tracked(grantFixture(["sandbox_checks"]));
    assert.equal(goalGrantForTool(fixture.db, fixture.userId, fixture.fleetId, "fleet_run_checks"), "sandbox_checks");
    assert.equal(goalGrantForTool(fixture.db, fixture.userId, fixture.fleetId, "fleet_dispatch_task"), null, "a grant covers only its own tool set");
    const runId = await fixture.admitRun(fixture.fleetId);
    await driveRun(fixture, runId);
    // The gate auto-approved: the run completed with a tool receipt and no pending action exists.
    assert.equal(fixture.log.getRun(runId)?.status, "completed");
    assert.equal(fixture.log.listPendingActions(runId).length, 0);
    const journal = fixture.store.recentJournal(fixture.fleetId);
    assert.ok(journal.some(entry => entry.note.includes("自动执行 fleet_run_checks") && entry.note.includes("sandbox_checks")));
    const toolResult = fixture.log.listMessages(fixture.fleetConversationId).find(message => message.kind === "tool_result");
    assert.ok(toolResult);
  });

  it("does not cover tools outside the granted set", async () => {
    const fixture = tracked(grantFixture(["pm_dispatch"]));
    assert.equal(goalGrantForTool(fixture.db, fixture.userId, fixture.fleetId, "fleet_run_checks"), null);
    const runId = await fixture.admitRun(fixture.fleetId);
    await driveRun(fixture, runId);
    assert.equal(fixture.log.getRun(runId)?.status, "awaiting_approval");
  });

  it("keeps per-call approval for fleet runs without the grant", async () => {
    const fixture = tracked(grantFixture());
    const runId = await fixture.admitRun(fixture.fleetId);
    await driveRun(fixture, runId);
    assert.equal(fixture.log.getRun(runId)?.status, "awaiting_approval");
    assert.equal(fixture.log.listPendingActions(runId).length, 1);
    // Owner approval resumes and the tool executes (existing flow unchanged).
    const action = fixture.log.listPendingActions(runId)[0]!;
    await fixture.orchestrator.resumeAfterApproval({ userId: fixture.userId, runId, actionId: action.id, approved: true });
    assert.equal(fixture.log.getRun(runId)?.status, "completed");
    assert.equal(fixture.store.recentJournal(fixture.fleetId).some(entry => entry.note.includes("自动执行")), false);
  });

  it("stops covering tools once the fleet is paused (P1-3)", async () => {
    const fixture = tracked(grantFixture(["sandbox_checks"]));
    fixture.store.setStatus(fixture.fleetId, "paused", "owner");
    assert.equal(goalGrantForTool(fixture.db, fixture.userId, fixture.fleetId, "fleet_run_checks"), null);
    // An in-flight run of the paused fleet stops immediately and never reaches the operate tool.
    const runId = await fixture.admitRun(fixture.fleetId);
    await driveRun(fixture, runId);
    const run = fixture.log.getRun(runId)!;
    assert.equal(run.status, "stopped");
    assert.equal((run as { stopReason?: string }).stopReason, "goal_paused");
    assert.equal(fixture.log.listPendingActions(runId).length, 0);
  });

  it("maps every grant to an auditable tool set", () => {
    assert.deepEqual(Object.keys(GOAL_GRANT_TOOLS).sort(), ["operate_sessions", "pm_dispatch", "sandbox_checks", "terminal_run"]);
    assert.ok(GOAL_GRANT_TOOLS.pm_dispatch!.includes("fleet_dispatch_task"));
    assert.deepEqual(GOAL_GRANT_TOOLS.sandbox_checks, ["fleet_run_checks"]);
  });
});
