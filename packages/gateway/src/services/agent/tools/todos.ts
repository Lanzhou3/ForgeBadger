import { z } from 'zod';
import type { Database } from '../../../db/types.js';
import { MAX_TODOS, todoListSchema, writeConversationTodos } from '../conversation-todos.js';
import type { TurnInput } from '../run-ledger.js';
import { AgentError } from '../types.js';
import type { AgentTool, AgentToolContext } from '../tool-registry.js';

const updateInput = z.object({ todos: todoListSchema }).strict();

/** The conversation of a top-level run of a plain conversation; fleet runs, sub-runs and Plan Mode are refused. */
function todoConversation(context: AgentToolContext): string {
  const db = context.db as Database;
  const unavailable = () => new AgentError('COPILOT_TODOS_UNAVAILABLE', 'The todo list is only available in a plain Copilot conversation outside Plan Mode');
  if (typeof context.runId !== 'string' || context.executionMode || context.mode === 'plan') throw unavailable();
  const run = db.prepare('SELECT conversation_id, input_json FROM copilot_runs WHERE user_id=? AND id=?')
    .get(context.userId, context.runId) as { conversation_id: string; input_json: string } | undefined;
  if (!run) throw unavailable();
  let input: Partial<TurnInput> = {};
  try { input = JSON.parse(run.input_json) as Partial<TurnInput>; } catch { throw unavailable(); }
  if (input.goalId || input.executionMode || input.parentRunId) throw unavailable();
  return run.conversation_id;
}

export function createTodoTools(): AgentTool[] {
  return [{
    name: 'update_todos',
    description: `Replace this conversation's todo list (shown to the owner above the chat input). Use it for work with 3 or more steps: `
      + `keep one item in_progress, mark an item completed only after a tool result proves it, mark it blocked with a note when stuck. `
      + `Send the whole list each time (max ${MAX_TODOS}); an empty list clears it. 更新本对话的待办清单。`,
    risk: 'read',
    requiresApproval: false,
    inputSchema: updateInput,
    async execute(input, context) {
      const conversationId = todoConversation(context);
      const { todos } = updateInput.parse(input);
      if (!writeConversationTodos(context.db as Database, context.userId, conversationId, todos))
        throw new AgentError('COPILOT_NOT_FOUND', 'Conversation not found');
      const done = todos.filter(todo => todo.status === 'completed').length;
      return { todos, progress: `${done}/${todos.length}` };
    }
  }];
}
