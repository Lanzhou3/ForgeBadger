import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { z } from 'zod';

import { UserRepository } from '../src/db/repositories/user-repository.js';
import { CopilotConversationLog } from '../src/services/agent/conversation-log.js';
import { createCopilotOrchestrator } from '../src/services/agent/orchestrator.js';
import { createAgentToolRegistry, executeAgentTool, type AgentTool } from '../src/services/agent/tool-registry.js';
import { toolErrorDetail } from '../src/services/agent/tool-errors.js';
import { AgentError } from '../src/services/agent/types.js';
import { ForgeBadgerEventBus } from '../src/services/event-bus.js';

const probeInput = z.object({ taskId: z.string().min(1), status: z.enum(['open', 'done']).optional() }).strict()
  .refine(value => value.status !== undefined, { message: 'status is required' });

function probeTool(execute: AgentTool['execute'], inputSchema: z.ZodType<unknown> = probeInput): AgentTool {
  return { name: 'probe_tool', description: 'Probe.', risk: 'read', requiresApproval: false, inputSchema, execute };
}

describe('toolErrorDetail', () => {
  it('reports field-level issues and picks the closest union branch', () => {
    const schema = z.object({ entries: z.array(z.union([z.string().min(1), z.object({ description: z.string(), size: z.number() }).strict()])) }).strict();
    const parsed = schema.safeParse({ entries: [{ description: 'x', size: 'big' }], extra: 1 });
    assert.equal(parsed.success, false);
    const detail = toolErrorDetail(!parsed.success && parsed.error);
    assert.equal(detail.code, 'INVALID_TOOL_INPUT');
    assert.ok(detail.issues?.some(line => line.startsWith('entries.0.size:')), JSON.stringify(detail.issues));
    assert.ok(detail.issues?.some(line => line.startsWith('(input):') && /extra/.test(line)), JSON.stringify(detail.issues));
    assert.match(detail.hint ?? '', /Fix the listed arguments/);
  });

  it('keeps AgentError codes, parses coded messages and maps errno and not-found errors', () => {
    assert.deepEqual(toolErrorDetail(new AgentError('COPILOT_NOT_FOUND', 'Task not found')),
      { code: 'COPILOT_NOT_FOUND', message: 'Task not found', hint: 'Re-check the ID with the matching list or get tool; never guess IDs.' });
    const busy = toolErrorDetail(new Error('MACHINE_SEARCH_BUSY: retry after another search finishes'));
    assert.equal(busy.code, 'MACHINE_SEARCH_BUSY');
    assert.equal(busy.message, 'retry after another search finishes');
    assert.equal(busy.retryable, true);
    assert.equal(toolErrorDetail(new Error('COPILOT_GIT_ROOT_UNSUPPORTED')).message, 'COPILOT_GIT_ROOT_UNSUPPORTED');
    const notDir = Object.assign(new Error("ENOTDIR: not a directory, scandir '/p/README.md'"), { code: 'ENOTDIR' });
    assert.equal(toolErrorDetail(notDir).code, 'PATH_NOT_DIRECTORY');
    assert.equal(toolErrorDetail(new Error('Work item not found')).code, 'NOT_FOUND');
    assert.deepEqual(toolErrorDetail(new Error('Connection reset')), { code: 'TOOL_FAILED', message: 'Connection reset' });
  });
});

describe('executeAgentTool failures and oversized output', () => {
  const context = { userId: 'u', db: {} as never, masterKey: 'k' };

  it('adds errorDetail and keeps the plain error string for MCP callers', async () => {
    const result = await executeAgentTool(probeTool(async () => { throw new AgentError('COPILOT_GOAL_TASK_SCOPE', 'Only task 7'); }), { taskId: 't', status: 'open' }, context);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'Only task 7');
    assert.deepEqual(result.errorDetail, { code: 'COPILOT_GOAL_TASK_SCOPE', message: 'Only task 7' });
  });

  it('tells the model which arguments narrow a truncated result', async () => {
    const schema = z.object({ path: z.string(), offset: z.number().optional(), limit: z.number().optional() }).strict();
    const result = await executeAgentTool(probeTool(async () => ({ text: 'x'.repeat(60 * 1024) }), schema), { path: 'a' }, context);
    const output = result.output as { truncated: boolean; hint: string };
    assert.equal(output.truncated, true);
    assert.match(output.hint, /exceeded 48 KiB/);
    assert.match(output.hint, /offset \/ limit \/ path/);
  });
});

describe('orchestrator tool error receipts', () => {
  async function runWith(tool: AgentTool, args: unknown): Promise<string> {
    const db = new Database(':memory:');
    migrate(drizzle(db), { migrationsFolder: fileURLToPath(new URL('../src/db/migrations', import.meta.url)) });
    try {
      const user = new UserRepository(db).create(`tool-errors-${Math.random()}@test.dev`, 'hash');
      const log = new CopilotConversationLog(db, user.id);
      const conversation = log.createConversation();
      let calls = 0;
      const orchestrator = createCopilotOrchestrator({ db, masterKey: 'a'.repeat(32), eventBus: new ForgeBadgerEventBus(),
        toolRegistry: createAgentToolRegistry([tool]),
        llm: { async stream(request) {
            if (calls++ === 0) request.onEvent({ type: 'tool_call', toolCall: { id: 'call-1', name: tool.name, arguments: JSON.stringify(args) } });
            return { message: calls === 1 ? '' : 'done' };
          }, async summarize() { return ''; }, async generateTitle() { return ''; } } });
      await orchestrator.runTurn({ userId: user.id, conversationId: conversation.id, userText: 'probe' });
      const result = log.listMessages(conversation.id).find(row => row.kind === 'tool_result');
      assert.ok(result, 'the call produced a receipt');
      return result.content;
    } finally { db.close(); }
  }

  it('returns field-level issues for invalid arguments instead of a security denial', async () => {
    let executed = false;
    const content = await runWith(probeTool(async () => { executed = true; return {}; }), { taskId: '', colour: 'red' });
    assert.equal(executed, false);
    assert.match(content, /^Tool error: /);
    const detail = JSON.parse(content.slice('Tool error: '.length)) as { code: string; issues: string[] };
    assert.equal(detail.code, 'INVALID_TOOL_INPUT');
    assert.ok(detail.issues.some(line => line.startsWith('taskId:')), JSON.stringify(detail.issues));
    assert.ok(detail.issues.some(line => /colour/.test(line)), JSON.stringify(detail.issues));
  });

  it('persists a failing tool as a coded error with its hint', async () => {
    const content = await runWith(probeTool(async () => { throw new AgentError('COPILOT_NOT_FOUND', 'Task not found'); }), { taskId: 't', status: 'done' });
    assert.match(content, /^Tool error: /);
    const detail = JSON.parse(content.slice('Tool error: '.length)) as { code: string; hint: string };
    assert.equal(detail.code, 'COPILOT_NOT_FOUND');
    assert.match(detail.hint, /never guess IDs/);
  });
});
