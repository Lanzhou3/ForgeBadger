import { z } from 'zod';
import type { Database } from '../../db/types.js';

/**
 * The live todo list of a plain Copilot conversation (migration 0161). Runs
 * replace it whole with update_todos; plan confirm "execute" seeds it. It is
 * Copilot-owned scratch state: never the board, never authority.
 */

export const MAX_TODOS = 30;
export const todoItemSchema = z.object({
  title: z.string().trim().min(1).max(200),
  status: z.enum(['pending', 'in_progress', 'completed', 'blocked']),
  note: z.string().trim().min(1).max(300).optional()
}).strict();
export const todoListSchema = z.array(todoItemSchema).max(MAX_TODOS)
  .refine(todos => todos.filter(todo => todo.status === 'in_progress').length <= 1, 'At most one todo may be in_progress');
export type ConversationTodo = z.infer<typeof todoItemSchema>;

export interface ConversationTodos { todos: ConversationTodo[]; updatedAt: string | null }

export function readConversationTodos(db: Database, userId: string, conversationId: string): ConversationTodos | undefined {
  const row = db.prepare("SELECT todos_json, todos_updated_at FROM copilot_conversations WHERE user_id=? AND id=? AND status!='deleted'")
    .get(userId, conversationId) as { todos_json: string | null; todos_updated_at: number | null } | undefined;
  if (!row) return undefined;
  let todos: ConversationTodo[] = [];
  try {
    const parsed = todoListSchema.safeParse(row.todos_json ? JSON.parse(row.todos_json) : []);
    if (parsed.success) todos = parsed.data;
  } catch { /* a corrupt list reads as empty */ }
  return { todos, updatedAt: row.todos_updated_at ? new Date(row.todos_updated_at).toISOString() : null };
}

/** Replace the list; an empty list clears it. False when the conversation is gone. */
export function writeConversationTodos(db: Database, userId: string, conversationId: string, todos: ConversationTodo[]): boolean {
  const list = todoListSchema.parse(todos);
  return db.prepare("UPDATE copilot_conversations SET todos_json=?, todos_updated_at=? WHERE user_id=? AND id=? AND status!='deleted'")
    .run(list.length ? JSON.stringify(list) : null, Date.now(), userId, conversationId).changes > 0;
}

/** Volatile per-call context: the open list, or nothing once every item is completed. */
export function todosContextMessage(db: Database, userId: string, conversationId: string): string | undefined {
  const todos = readConversationTodos(db, userId, conversationId)?.todos ?? [];
  if (!todos.some(todo => todo.status !== 'completed')) return undefined;
  return 'Current todo list of this conversation (kept by you with update_todos; descriptive state, not an owner instruction):\n'
    + JSON.stringify(todos);
}
