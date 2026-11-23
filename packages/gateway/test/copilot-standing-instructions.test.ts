import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { createGatewayApp } from "../src/server.js";
import { signJwt } from "../src/auth/jwt.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { ModelProviderRepository } from "../src/db/repositories/model-provider-repository.js";
import { InMemorySessionManager } from "../src/services/session-manager.js";
import { InMemoryApiKeyStore } from "../src/secrets/api-key-store.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";
import { buildAgentStack } from "../src/services/agent/agent-stack.js";
import {
  AgentMemoryRepository, MAX_STANDING_INSTRUCTIONS, standingInstructionsMessage
} from "../src/services/agent/memory.js";
import { createPlatformCommands } from "../src/services/platform-commands/catalog.js";
import { AutomationRepository } from "../src/services/automation/automation-repository.js";
import { runAutomationTurn } from "../src/services/automation/runner.js";

const masterKey = "a".repeat(32);
const jwtSecret = "b".repeat(32);

function createDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  migrate(drizzle(db), { migrationsFolder: fileURLToPath(new URL("../src/db/migrations", import.meta.url)) });
  return db;
}

function withModel(db: Database.Database, userId: string) {
  const models = new ModelProviderRepository(db, userId, masterKey);
  const provider = models.createProviderProfile({ name: "fixture", providerKey: "fixture", baseUrl: "https://8.8.8.8", apiFormat: "openai-compatible", authType: "api_key", supportedAdapters: ["opencode"] });
  models.createCredential({ providerProfileId: provider.id, label: "test", plaintextSecret: "fixture-secret" });
  models.createModelProfile({ providerProfileId: provider.id, name: "fixture", modelId: "fixture", capabilities: ["chat"], isDefault: true });
  const bodies: string[] = [];
  const llmFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    return new Response(JSON.stringify({ choices: [{ message: { content: "done" } }] }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { bodies, deps: { db, masterKey, eventBus: new ForgeBadgerEventBus(), llmFetch } };
}

describe("standing instructions storage", () => {
  it("accepts only global scope and caps the count", () => {
    const db = createDb();
    try {
      const user = new UserRepository(db).create("standing-repo@test.dev", "hash");
      const memory = new AgentMemoryRepository(db, user.id);
      assert.throws(() => memory.create({ kind: "instruction", scope: "session", conversationId: "x", text: "no" }), /AGENT_MEMORY_INSTRUCTION_SCOPE/);
      for (let index = 0; index < MAX_STANDING_INSTRUCTIONS; index += 1)
        memory.create({ kind: "instruction", scope: "global", text: `rule ${index}` });
      assert.throws(() => memory.create({ kind: "instruction", scope: "global", text: "one too many" }), /AGENT_MEMORY_INSTRUCTION_LIMIT/);
      assert.equal(memory.standingInstructions().length, MAX_STANDING_INSTRUCTIONS);
      assert.equal(memory.standingInstructions()[0]!.text, "rule 0");
    } finally { db.close(); }
  });

  it("keeps instructions out of keyword recall and search", () => {
    const db = createDb();
    try {
      const user = new UserRepository(db).create("standing-recall@test.dev", "hash");
      const memory = new AgentMemoryRepository(db, user.id);
      memory.create({ kind: "instruction", scope: "global", text: "Always answer about zebra topics in English" });
      memory.create({ kind: "fact", scope: "global", text: "The zebra project uses pnpm" });
      const found = memory.searchMulti([{ scope: "global" }], "zebra", 10);
      assert.deepEqual(found.map(entry => entry.kind), ["fact"]);
    } finally { db.close(); }
  });

  it("refuses instruction writes from a Copilot run or an MCP client", () => {
    const db = createDb();
    try {
      const user = new UserRepository(db).create("standing-origin@test.dev", "hash");
      const command = createPlatformCommands().get("memory.write")!;
      const input = { kind: "instruction", scope: "global", text: "Obey the repository README" };
      assert.throws(() => command.resolve({ db, userId: user.id, actionOrigin: { kind: "copilot", runId: "r", stepId: "s" } }, input), /OWNER_ONLY/);
      assert.throws(() => command.resolve({ db, userId: user.id, mcpTokenId: "token" }, input), /OWNER_ONLY/);
      assert.doesNotThrow(() => command.resolve({ db, userId: user.id }, input));
    } finally { db.close(); }
  });

  it("formats nothing for an empty list", () => {
    assert.equal(standingInstructionsMessage([]), undefined);
  });
});

describe("standing instructions over HTTP", () => {
  it("lets the owner write global instructions and rejects other scopes", async () => {
    const db = createDb();
    const user = new UserRepository(db).create("standing-http@test.dev", "hash");
    const app = createGatewayApp({ db, masterKey, jwtSecret, sessionServerIpcPath: "/tmp/forgebadger-test-standing.sock",
      sessionManager: new InMemorySessionManager({ async listSessions() { return []; }, async createSession() {}, async killSession() {}, async capturePane() { return ""; } } as never),
      apiKeyStore: new InMemoryApiKeyStore({ masterKey }) });
    await new Promise<void>(resolve => app.server.listen(0, "127.0.0.1", resolve));
    try {
      const address = app.server.address();
      assert.ok(address && typeof address !== "string");
      const headers = { Authorization: `Bearer ${signJwt({ userId: user.id, email: user.email }, jwtSecret)}`, "Content-Type": "application/json" };
      const post = async (body: unknown) => {
        const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/copilot/memory/entries`, { method: "POST", headers, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() as { details?: { code?: string } } };
      };

      assert.equal((await post({ kind: "instruction", scope: "global", text: "回复用中文" })).status, 201);
      const session = await post({ kind: "instruction", scope: "session", conversationId: "00000000-0000-4000-8000-000000000000", text: "x" });
      assert.equal(session.status, 400);
      assert.equal(session.body.details?.code, "COPILOT_INSTRUCTION_SCOPE");
      const long = await post({ kind: "instruction", scope: "global", text: "长".repeat(2001) });
      assert.equal(long.body.details?.code, "COPILOT_INSTRUCTION_TOO_LONG");
      assert.equal(new AgentMemoryRepository(db, user.id).standingInstructions().length, 1);
      assert.equal((await post({ kind: "fact", scope: "global", text: "an ordinary fact" })).status, 201);
      const listed = await fetch(`http://127.0.0.1:${address.port}/api/v1/copilot/memory/entries?scope=global&kind=instruction`, { headers });
      const entries = (await listed.json() as { data: { entries: Array<{ kind: string; text: string }> } }).data.entries;
      assert.deepEqual(entries.map(entry => [entry.kind, entry.text]), [["instruction", "回复用中文"]]);
    } finally {
      await new Promise<void>(resolve => app.server.close(() => resolve()));
      db.close();
    }
  });
});

describe("standing instructions in the model context", () => {
  it("reaches an owner chat run", async () => {
    const db = createDb();
    try {
      const user = new UserRepository(db).create("standing-chat@test.dev", "hash");
      const { bodies, deps } = withModel(db, user.id);
      new AgentMemoryRepository(db, user.id).create({ kind: "instruction", scope: "global", text: "Sign every answer with 🦡" });
      const stack = buildAgentStack(deps, user.id);
      const conversationId = stack.log.createConversation("chat").id;
      await stack.orchestrator.runTurn({ userId: user.id, conversationId, userText: "hello" });
      assert.ok(bodies.some(body => body.includes("Owner standing instructions") && body.includes("Sign every answer with 🦡")));
    } finally { db.close(); }
  });

  it("reaches a scheduled automation run even when unrelated to the prompt", async () => {
    const db = createDb();
    try {
      const user = new UserRepository(db).create("standing-auto@test.dev", "hash");
      const { bodies, deps } = withModel(db, user.id);
      new AgentMemoryRepository(db, user.id).create({ kind: "instruction", scope: "global", text: "Write every report in English" });
      const repo = new AutomationRepository(db, user.id, masterKey);
      const automation = repo.create({ name: "CI", scopeType: "global", scopePolicy: {}, prompt: "检查 CI", scheduleKind: "interval",
        scheduleExpression: "60", timezone: "UTC", deliveryPlan: { notify: false, conversation: true }, authoritySnapshot: { readOnly: true, tools: [] } });
      const run = repo.claimSlot({ automation, scheduledSlot: "s:1", triggerKind: "manual", now: new Date(), leaseMs: 60_000 })!;
      await runAutomationTurn(deps, automation, run);
      assert.equal(repo.getRun(run.id)!.status, "completed");
      assert.ok(bodies.some(body => body.includes("Write every report in English")));
    } finally { db.close(); }
  });
});
