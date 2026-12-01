import { z } from 'zod';
import type { Database } from '../../../db/types.js';
import type { CommandRunner } from '../../../lib/dependency-check.js';
import type { ForgeBadgerEventBus } from '../../event-bus.js';
import type { InMemorySessionManager } from '../../session-manager.js';

import { AgentError } from '../types.js';
import { dispatchTaskToMember } from '../../execution/dispatch.js';
import { taskStore, loadScope, type TaskStore } from '../../execution/store.js';
import type { FleetStore } from '../../fleet/fleet-store.js';
import { assertScopeTaskOpen } from '../../fleet/fleet-dispatch.js';
import { memberBrief } from '../../fleet/fleet-brief.js';
import { goalIdForRun } from './fleet-task-tool.js';
import type { AgentTool, AgentToolContext } from '../tool-registry.js';

/**
 * Fleet delegation tools.
 *
 * - `fleet_delegate` spawns a write-capable coding sub-run inside the fleet
 *   workspace; its report comes back as the tool result.
 * - `fleet_dispatch_task` hands a task to a member CLI. The work lives in
 *   `execution/dispatch.ts` so the plan runner can dispatch without a model turn;
 *   this file keeps the model-facing parts: the schema, the approval surface and
 *   the platform brief built from the task contract.
 */

const delegateInput = z.object({
  taskId: z.string().trim().min(1).max(128),
  instructions: z.string().trim().min(1).max(8000)
}).strict();

const dispatchInput = z.object({
  taskId: z.string().trim().min(1).max(128),
  aiTool: z.string().trim().min(1).max(64).optional(),
  memberId: z.string().trim().min(1).max(64).optional(),
  instructions: z.string().trim().min(1).max(4000),
  /** Work in a dedicated git worktree of this task (needs a verify_command); other members may then work at the same time. */
  parallel: z.boolean().optional()
}).strict().refine(value => value.aiTool !== undefined || value.memberId !== undefined, { message: 'memberId or aiTool is required' });

function goalContextFor(context: AgentToolContext): { goalId: string; store: FleetStore; projectId: string } {
  const db = context.db as Database;
  const goalId = goalIdForRun(context);
  const store = taskStore(db, context.userId, goalId);
  const goal = loadScope(db, context.userId, goalId);
  if (!goal?.project_id)
    throw new AgentError('COPILOT_GOAL_PROJECT_REQUIRED', 'This goal has no project; delegation and dispatch are unavailable');
  return { goalId, store, projectId: goal.project_id };
}

function taskOf(store: TaskStore, goalId: string, taskId: string) {
  const task = store.listTasks(goalId).find(entry => entry.id === taskId);
  if (!task) throw new AgentError('COPILOT_NOT_FOUND', 'Task not found');
  return task;
}

export interface CodingDelegateResult { runId: string; status: string; report: string }

export function createFleetDispatchTools(): AgentTool[] {
  return [
    {
      name: 'fleet_delegate',
      description: 'Delegate one task (it needs acceptance criteria) to a coding sub-run that edits the fleet workspace with fleet_file_*/fleet_run_checks and read-only platform reads (24 steps), using the same task brief as a CLI dispatch. Its report returns as the result; a failed delegate does not block the fleet. 把单个任务委派给 coding 子 run。',
      risk: 'read',
      requiresApproval: false,
      inputSchema: delegateInput,
      async execute(input, context) {
        const { goalId, store, projectId } = goalContextFor(context);
        const { taskId, instructions } = delegateInput.parse(input);
        taskOf(store, goalId, taskId);
        assertScopeTaskOpen(store, goalId, taskId);
        const fleetTask = store.getTask(goalId, taskId);
        const brief = fleetTask ? memberBrief(fleetTask) : undefined;
        const runCodingDelegate = context.runCodingDelegate as
          | ((delegate: { goalId: string; projectId: string; taskId: string; instructions: string }) => Promise<CodingDelegateResult>)
          | undefined;
        if (typeof runCodingDelegate !== 'function')
          throw new AgentError('COPILOT_GOAL_CONTEXT_REQUIRED', 'fleet_delegate is only available inside an orchestrated goal run');
        return runCodingDelegate({ goalId, projectId, taskId, instructions: brief ? brief.wrap(instructions) : instructions });
      }
    },
    {
      name: 'fleet_dispatch_task',
      stateMoving: true,
      description: 'Dispatch one task to a member CLI in the fleet workspace (reuses the task\'s running session or starts one) and submit your instructions with delivery confirmation; the fleet waits for the member\'s turn to end. The task needs acceptance criteria: the platform sends the member a brief (description, details, acceptance, verifyCommand, fileScope) and a report format, so instructions add only approach and context. Needs an enabled writer member (give memberId, or aiTool for the first writer on that CLI) and the pm_dispatch grant or owner approval. parallel: true (needs a verifyCommand) gives the task its own worktree so members write concurrently: verify with fleet_run_checks {taskId}, then fleet_integrate_task. Dispatch is not completion. 把任务派发给成员 CLI 执行。',
      risk: 'operate',
      requiresApproval: true,
      inputSchema: dispatchInput,
      async execute(input, context) {
        const db = context.db as Database;
        const { goalId } = goalContextFor(context);
        const parsed = dispatchInput.parse(input);
        return dispatchTaskToMember({
          db, userId: context.userId, scopeId: goalId, taskId: parsed.taskId, instructions: parsed.instructions,
          ...(parsed.memberId !== undefined ? { memberId: parsed.memberId } : {}),
          ...(parsed.aiTool !== undefined ? { aiTool: parsed.aiTool } : {}),
          ...(parsed.parallel !== undefined ? { parallel: parsed.parallel } : {}),
          sessionManager: context.sessionManager as InMemorySessionManager | undefined,
          masterKey: context.masterKey as string | undefined,
          ...(context.eventBus ? { eventBus: context.eventBus as ForgeBadgerEventBus } : {}),
          ...(context.adapterCommandRunner ? { adapterCommandRunner: context.adapterCommandRunner as CommandRunner } : {}),
          runId: typeof context.runId === 'string' ? context.runId : null
        });
      }
    }
  ];
}
