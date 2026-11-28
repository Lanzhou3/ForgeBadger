import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { createGatewayApp } from "../src/server.js";
import { InMemorySessionManager } from "../src/services/session-manager.js";
import { InMemoryApiKeyStore } from "../src/secrets/api-key-store.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { ModelProviderRepository } from "../src/db/repositories/model-provider-repository.js";
import { CopilotPreferencesRepository } from "../src/db/repositories/copilot-preferences-repository.js";
import { CopilotConversationLog } from "../src/services/agent/conversation-log.js";
import { CopilotFollowups } from "../src/services/agent/followups.js";
import { createCopilotOrchestrator } from "../src/services/agent/orchestrator.js";
import type { AgentLlmClient } from "../src/services/agent/orchestrator-types.js";
import { parseSlashInput, resolveLocalCommandReply, suggestCommands, listSlashCommands, helpText } from "../src/services/agent/slash-commands.js";
import { createAgentToolRegistry } from "../src/services/agent/tool-registry.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";

const masterKey = "abcdef0123456789abcdef0123456789";
const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fb-slash-state-"));
process.env.FORGEBADGER_STATE_DIR = stateRoot;

function createTestDb(): Database.Database {
  const db = new Database(":memory:");
  const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/db/migrations");
  migrate(drizzle(db), { migrationsFolder });
  return db;
}

function textLlm(reply: string): AgentLlmClient {
  return {
    async stream() { return { message: reply }; },
    async summarize() { return ""; },
    async generateTitle() { return ""; }
  };
}

interface CommandFixture {
  db: Database.Database;
  userId: string;
  conversationId: string;
  log: CopilotConversationLog;
  run(userText: string): Promise<string>;
}

function createFixture(): CommandFixture {
  const db = createTestDb();
  const user = new UserRepository(db).create("slash@example.com", "hash");
  const log = new CopilotConversationLog(db, user.id);
  const conversation = log.createConversation();
  const orchestrator = createCopilotOrchestrator({
    db, masterKey,
    toolRegistry: createAgentToolRegistry([]),
    llm: textLlm("model reply"),
    eventBus: new ForgeBadgerEventBus()
  });
  return {
    db, userId: user.id, conversationId: conversation.id,
    log,
    async run(userText: string) {
      const runId = await orchestrator.runTurn({ userId: user.id, conversationId: conversation.id, userText });
      const messages = log.listMessages(conversation.id).filter(message => message.runId === runId && message.role === "assistant");
      return messages.at(-1)?.content ?? "";
    }
  };
}

describe("slash command registry parsing and matching", () => {
  it("parses line-start /name case-insensitively and keeps the rest as args", () => {
    assert.deepEqual(parseSlashInput("/MODEL do the thing"), { name: "model", args: "do the thing" });
    assert.deepEqual(parseSlashInput("  /status \t"), { name: "status", args: "" });
    assert.deepEqual(parseSlashInput("/"), { name: "", args: "" });
    assert.equal(parseSlashInput("look /status"), undefined);
    assert.equal(parseSlashInput("status"), undefined);
  });

  it("suggests close commands by edit distance or subsequence", () => {
    assert.deepEqual(suggestCommands("skillz"), ["/skills"]);
    assert.ok(suggestCommands("statu").includes("/status"));
    assert.deepEqual(suggestCommands(""), []);
    assert.deepEqual(suggestCommands("zzzz"), []);
  });

  it("unknown commands reply with suggestions instead of hitting the model", () => {
    const reply = resolveLocalCommandReply("/statuz do x", () => []);
    assert.match(reply ?? "", /未知命令/);
    assert.match(reply ?? "", /\/status/);
    assert.match(reply ?? "", /\/help/);
  });

  it("help text groups every command by category", () => {
    const text = helpText();
    for (const category of ["session", "model", "info"]) assert.match(text, new RegExp(`\\[${category}\\]`));
    assert.doesNotMatch(text, /\[goal\]/);
    for (const command of listSlashCommands()) assert.ok(text.includes(command.usage), `${command.usage} missing from /help`);
  });
});

describe("slash commands end to end", () => {
  const dbs: Database.Database[] = [];
  function tracked(): CommandFixture { const fixture = createFixture(); dbs.push(fixture.db); return fixture; }

  after(() => { for (const db of dbs) if (db.open) db.close(); fs.rmSync(stateRoot, { recursive: true, force: true }); });

  it("/status reports run and model without goals or retired metering", async () => {
    const fixture = tracked();
    const reply = await fixture.run("/status");
    assert.match(reply, /活跃 run/);
    assert.match(reply, /当前模型/);
    assert.doesNotMatch(reply, /token 用量/);
    assert.doesNotMatch(reply, /Goal/);
  });

  it("/stop cancels queued follow-ups", async () => {
    const fixture = tracked();
    new CopilotFollowups(fixture.db, fixture.userId).enqueue({ userId: fixture.userId, conversationId: fixture.conversationId, userText: "queued work", clientRequestId: "fq-1" });
    const reply = await fixture.run("/stop");
    assert.match(reply, /已取消 1 条排队 follow-up/);
    assert.equal(new CopilotFollowups(fixture.db, fixture.userId).list(fixture.conversationId)[0]!.status, "cancelled");
  });

  it("retired /goal, /goals, /diff, /merge and /answer return unknown-command replies and create nothing", async () => {
    const fixture = tracked();
    for (const command of ["/goal ship it", "/goals", "/diff", "/merge", "/answer yes"]) {
      const reply = await fixture.run(command);
      assert.match(reply, new RegExp(`未知命令：${command.split(" ")[0]!.replace("/", "\\/")}`), command);
    }
    assert.equal(fixture.db.prepare("SELECT count(*) AS n FROM fleets").pluck().get(), 0);
  });

  it("retired /usage returns an unknown-command reply", async () => {
    const fixture = tracked();
    const reply = await fixture.run("/usage");
    assert.match(reply, /未知命令：\/usage/);
    assert.doesNotMatch(reply, /token 消耗/);
  });

  it("/model reports, lists and switches the persisted preference", async () => {
    const fixture = tracked();
    assert.match(await fixture.run("/model"), /当前模型/);
    assert.match(await fixture.run("/model list"), /尚未配置/);
    const repo = new ModelProviderRepository(fixture.db, fixture.userId, masterKey);
    const provider = repo.createProviderProfile({ name: "fixture", providerKey: "fixture", baseUrl: "https://8.8.8.8", apiFormat: "openai-compatible", authType: "api_key", supportedAdapters: ["opencode"] });
    repo.createCredential({ providerProfileId: provider.id, label: "t", plaintextSecret: "x" });
    const model = repo.createModelProfile({ providerProfileId: provider.id, name: "Fixture Model", modelId: "fixture-model", capabilities: ["chat"], isDefault: true });
    const reply = await fixture.run(`/model ${model.id}`);
    assert.match(reply, /已切换模型到 Fixture Model/);
    assert.equal(new CopilotPreferencesRepository(fixture.db, fixture.userId, masterKey).get().modelId, model.id);
    assert.match(await fixture.run("/model list"), /Fixture Model/);
    assert.match(await fixture.run("/model nope"), /没有找到模型/);
  });

  it("a throwing command handler answers with a failure reply instead of killing the run (P2-12)", async () => {
    const broken = createTestDb();
    const user = new UserRepository(broken).create("slash-broken@example.com", "hash");
    const conversation = new CopilotConversationLog(broken, user.id).createConversation();
    broken.close(); // every store query in the handler now fails
    const reply = await resolveLocalCommandReply("/status", () => [], {
      db: broken, masterKey: "k", userId: user.id, conversationId: conversation.id, runId: "run-1",
      args: "", listPlaybooks: () => []
    });
    assert.match(reply ?? "", /命令执行失败/);
  });

  it("/playbook loads content on hit and lists candidates on miss", async () => {
    const fixture = tracked();
    const miss = await fixture.run("/playbook does-not-exist");
    assert.match(miss, /没有找到 playbook/);
    const hit = await fixture.run("/playbook Session-Dispatch");
    assert.match(hit, /Playbook「session-dispatch」全文/);
  });
});

describe("GET /api/v1/copilot/commands", () => {
  let server: ReturnType<typeof createGatewayApp>["server"];
  let runtime: ReturnType<typeof createGatewayApp>;
  let baseUrl: string;

  before(async () => {
    const db = createTestDb();
    const app = runtime = createGatewayApp({
      sessionServerIpcPath: "/tmp/forgebadger-test-slash-commands.sock",
      jwtSecret: "0123456789abcdef0123456789abcdef",
      masterKey,
      db,
      llmFetch: (async () => { throw new Error("llm disabled"); }) as unknown as typeof fetch,
      sessionManager: new InMemorySessionManager({
        async createSession() {}, async killSession() {}, async capturePane() { return ""; }, async listSessions() { return []; }
      } as never),
      apiKeyStore: new InMemoryApiKeyStore({ masterKey })
    });
    await new Promise<void>((resolve) => {
      server = app.server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address !== "string") baseUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await runtime.close();
  });

  it("returns the registry as an authenticated envelope", async () => {
    const register = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "slash-commands@test.com", password: "password123" })
    });
    const token = ((await register.json()) as { data: { token: string } }).data.token;
    const unauthenticated = await fetch(`${baseUrl}/api/v1/copilot/commands`);
    assert.equal(unauthenticated.status, 401);
    const res = await fetch(`${baseUrl}/api/v1/copilot/commands`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { code: number; data: { commands: Array<{ name: string; usage: string; description: string; category: string }> } };
    assert.equal(body.code, 0);
    const names = body.data.commands.map(command => command.name);
    assert.ok(!names.includes("usage"), "retired metering must not be advertised");
    for (const retired of ["goal", "goals", "diff", "merge", "answer"])
      assert.ok(!names.includes(retired), `${retired} must not be advertised`);
    for (const expected of ["help", "model", "status", "stop", "new", "playbook", "playbooks", "skills"])
      assert.ok(names.includes(expected), `${expected} missing from /commands`);
    for (const command of body.data.commands) {
      assert.ok(["session", "model", "info"].includes(command.category), `bad category ${command.category}`);
      assert.ok(command.usage.startsWith(`/${command.name}`), `usage mismatch for ${command.name}`);
      assert.ok(command.description.length > 0);
    }
  });
});
