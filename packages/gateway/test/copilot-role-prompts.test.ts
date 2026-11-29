import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import { UserRepository } from "../src/db/repositories/user-repository.js";
import { ProjectRepository } from "../src/db/repositories/project-repository.js";
import { CopilotRunLedger } from "../src/services/agent/run-ledger.js";
import { createCopilotOrchestrator } from "../src/services/agent/orchestrator.js";
import type { AgentLlmClient, AgentLlmRequest } from "../src/services/agent/orchestrator-types.js";
import { createAgentToolRegistry } from "../src/services/agent/tool-registry.js";
import { copilotRoleFor, systemPromptFor } from "../src/services/agent/role-prompts.js";
import { ForgeBadgerEventBus } from "../src/services/event-bus.js";
import { addGitProject, createTestFleet, migratedDb } from "./helpers/fleet-fixture.js";

const stateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-role-prompts-")));
process.env.FORGEBADGER_STATE_DIR = stateRoot;
after(() => fs.rmSync(stateRoot, { recursive: true, force: true }));

function recordingLlm(requests: AgentLlmRequest[]): AgentLlmClient {
  return {
    async stream(request) {
      requests.push(request);
      request.onEvent({ type: "text_delta", text: "done" });
      return { message: "done", finishReason: "stop" };
    },
    async summarize() { return ""; },
    async generateTitle() { return ""; }
  };
}

function setup() {
  const db = migratedDb();
  const user = new UserRepository(db).create(`role-${Math.random()}@example.test`, "hash");
  const requests: AgentLlmRequest[] = [];
  const orchestrator = createCopilotOrchestrator({ db, masterKey: "a".repeat(32), eventBus: new ForgeBadgerEventBus(),
    llm: recordingLlm(requests), toolRegistry: createAgentToolRegistry([]) });
  return { db, userId: user.id, ledger: new CopilotRunLedger(db, user.id), orchestrator, requests };
}

function projectWith(db: ReturnType<typeof migratedDb>, userId: string, files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(stateRoot, "project-"));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return new ProjectRepository(db, userId).create({ name: path.basename(dir), path: dir, aiTool: "" });
}

const repositoryInstructions = (request: AgentLlmRequest) =>
  request.messages.find(message => message.content.startsWith("Repository instructions"))?.content;

describe("copilot role prompts", () => {
  it("derives the role from run facts: sub-runs, then the fleet scope, then the mode", () => {
    assert.equal(copilotRoleFor({ executionMode: "research", fleet: true, mode: "plan" }), "researcher");
    assert.equal(copilotRoleFor({ executionMode: "coding" }), "coder");
    assert.equal(copilotRoleFor({ fleet: true, mode: "plan" }), "fleet_lead");
    assert.equal(copilotRoleFor({ mode: "plan" }), "planner");
    assert.equal(copilotRoleFor({ mode: "execute" }), "assistant");
    assert.equal(copilotRoleFor({}), "assistant");
  });

  it("shares one base and states each role's own doctrine, without retired goal mode", () => {
    const roles = ["assistant", "planner", "fleet_lead", "researcher", "coder"] as const;
    const prompts = roles.map(systemPromptFor);
    for (const prompt of prompts) {
      assert.match(prompt, /Evidence before claims/);
      assert.doesNotMatch(prompt, /target goal|goal mode|goal_ask_user/i);
    }
    assert.equal(new Set(prompts).size, roles.length);
    assert.match(systemPromptFor("assistant"), /propose_mode_switch with target fleet/);
    assert.match(systemPromptFor("planner"), /submit_plan/);
    assert.match(systemPromptFor("fleet_lead"), /Never mark a task passes on a member's word/);
    assert.match(systemPromptFor("researcher"), /submit_research_report/);
    assert.match(systemPromptFor("coder"), /fleet_file_edit/);
  });

  it("sends the assistant prompt in Execute Mode and the planner prompt in Plan Mode", async () => {
    const { db, ledger, orchestrator, requests, userId } = setup();
    try {
      const conversation = ledger.log.createConversation("roles");
      await orchestrator.runTurn({ userId, conversationId: conversation.id, userText: "hello", mode: "execute" });
      await orchestrator.runTurn({ userId, conversationId: conversation.id, userText: "plan it", mode: "plan" });
      assert.equal(requests[0]!.system, systemPromptFor("assistant"));
      assert.equal(requests[1]!.system, systemPromptFor("planner"));
      assert.ok(!requests[1]!.messages.some(message => message.content.includes("Active mode: PLAN MODE")), "plan rules live only in the system prompt");
    } finally { db.close(); }
  });

  it("sends the fleet lead prompt to a run scoped to a fleet", async () => {
    const { db, orchestrator, requests, userId } = setup();
    try {
      const { projectId } = addGitProject(db, userId);
      const { fleet } = createTestFleet(db, userId, projectId);
      await orchestrator.runTurn({ userId, conversationId: fleet.conversation_id, userText: "[event] task added", goalId: fleet.id,
        projectId, source: "user", goalContinuation: true });
      assert.equal(requests.at(-1)!.system, systemPromptFor("fleet_lead"));
    } finally { db.close(); }
  });

  it("reads AGENTS.md, falls back to CLAUDE.md, and sends neither when the project has none", async () => {
    const { db, ledger, orchestrator, requests, userId } = setup();
    try {
      const cases = [
        { files: { "AGENTS.md": "agents rules", "CLAUDE.md": "claude rules" }, expected: { path: "AGENTS.md", content: "agents rules" } },
        { files: { "CLAUDE.md": "claude rules" }, expected: { path: "CLAUDE.md", content: "claude rules" } },
        { files: { "README.md": "readme" }, expected: undefined }
      ];
      for (const entry of cases) {
        const project = projectWith(db, userId, entry.files);
        const conversation = ledger.log.createConversation("instructions");
        await orchestrator.runTurn({ userId, conversationId: conversation.id, userText: "inspect", projectId: project.id });
        const sent = repositoryInstructions(requests.at(-1)!);
        if (!entry.expected) { assert.equal(sent, undefined); continue; }
        const payload = JSON.parse(sent!.slice(sent!.indexOf("\n") + 1)) as { path: string; content: string };
        assert.deepEqual({ path: payload.path, content: payload.content }, entry.expected);
      }
    } finally { db.close(); }
  });
});
