import { z } from 'zod';
import type { Database } from '../../../db/types.js';
import { readSandboxFile, writeSandboxFile, editSandboxFile } from '../goal-sandbox.js';
import { runScopeCheck, scopeSandboxFor } from '../../execution/verify.js';
import { goalIdForRun } from './fleet-task-tool.js';
import type { AgentTool } from '../tool-registry.js';

/**
 * Fleet sandbox tools: file read/write/edit and command checks inside the fleet
 * workspace. The file helpers touch only the sandbox; the check body is the
 * execution operation (`execution/verify.ts`) so the plan runner can run the same
 * verification without a model turn. Approval stays here, at the tool boundary.
 */

const fileReadInput = z.object({
  path: z.string().trim().min(1).max(1024),
  /** Read from this task's own worktree (parallel dispatch) instead of the shared tree. */
  taskId: z.string().trim().min(1).max(128).optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(5000).optional()
}).strict();

const fileWriteInput = z.object({
  path: z.string().trim().min(1).max(1024),
  content: z.string().max(512 * 1024)
}).strict();

const fileEditInput = z.object({
  path: z.string().trim().min(1).max(1024),
  old_string: z.string().min(1).max(512 * 1024),
  new_string: z.string().max(512 * 1024)
}).strict();

const runChecksInput = z.object({
  command: z.string().trim().min(1).max(4000),
  timeoutMs: z.number().int().min(1).max(600_000).optional(),
  taskId: z.string().trim().min(1).max(128).optional(),
  /** Host run instead of the OS sandbox; only meaningful (and owner-approved per call) when isolation is enabled. */
  unsandboxed: z.boolean().optional()
}).strict();

export function createFleetSandboxTools(): AgentTool[] {
  return [
    {
      name: 'fleet_file_read',
      description: 'Read a text file in the fleet workspace by workspace-relative path; with taskId, from that task\'s own worktree. 读取舰队工作区文件。',
      risk: 'read',
      requiresApproval: false,
      inputSchema: fileReadInput,
      async execute(input, context) {
        const { path, offset, limit, taskId } = fileReadInput.parse(input);
        const { sandboxDir } = await scopeSandboxFor(context.db as Database, context.userId, goalIdForRun(context), taskId, true);
        return readSandboxFile(sandboxDir, path, offset ?? 0, limit);
      }
    },
    {
      name: 'fleet_file_write',
      description: 'Write a whole text file in the fleet workspace (parent directories created). The project is untouched until the owner merges. 全量写舰队工作区文件。',
      risk: 'read',
      requiresApproval: false,
      inputSchema: fileWriteInput,
      async execute(input, context) {
        const { sandboxDir } = await scopeSandboxFor(context.db as Database, context.userId, goalIdForRun(context));
        const { path, content } = fileWriteInput.parse(input);
        return writeSandboxFile(sandboxDir, path, content);
      }
    },
    {
      name: 'fleet_file_edit',
      description: 'Exact-string replacement in a fleet workspace file (old_string must match exactly once). 精确替换舰队工作区文件内容。',
      risk: 'read',
      requiresApproval: false,
      inputSchema: fileEditInput,
      async execute(input, context) {
        const { sandboxDir } = await scopeSandboxFor(context.db as Database, context.userId, goalIdForRun(context));
        const { path, old_string, new_string } = fileEditInput.parse(input);
        return editSandboxFile(sandboxDir, path, old_string, new_string);
      }
    },
    {
      name: 'fleet_run_checks',
      stateMoving: true,
      description: 'Run a shell command in the fleet workspace (with taskId: that task\'s own worktree when it has one) and return exit code, stdout/stderr, timeout status and the tree it ran in. Exit 0 with taskId refreshes that task\'s verify record. Needs the sandbox_checks grant or owner approval. When the result carries isolation, it ran without network, with read-only Git metadata and no access outside the workspace; unsandboxed: true runs it on the host and always needs owner approval of that exact call. 在舰队工作区执行校验命令。',
      // Arbitrary shell (OS isolation is opt-in and macOS-only): operate-class, never auto-run as a read.
      risk: 'operate',
      requiresApproval: true,
      inputSchema: runChecksInput,
      async execute(input, context) {
        const { command, timeoutMs, taskId, unsandboxed } = runChecksInput.parse(input);
        const checked = await runScopeCheck({
          db: context.db as Database, userId: context.userId, scopeId: goalIdForRun(context), command,
          ...(taskId !== undefined ? { taskId } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(unsandboxed !== undefined ? { unsandboxed } : {}),
          guard: {
            ...(typeof context.signal === 'object' ? { signal: context.signal as AbortSignal } : {}),
            ...(typeof context.executionMode === 'string' ? { executionMode: context.executionMode } : {}),
            ...(typeof context.externalActionId === 'string' ? { externalActionId: context.externalActionId } : {}),
            runId: typeof context.runId === 'string' ? context.runId : null
          }
        });
        return {
          ...checked.result,
          workspace: checked.workspace,
          ...(checked.isolation ? { isolation: checked.isolation } : {}),
          ...(checked.sandboxHint ? { sandboxHint: checked.sandboxHint } : {}),
          ...(checked.verified ? { verified: checked.verified } : {}),
          ...(checked.modifiedVerifyFiles ? { modifiedVerifyFiles: checked.modifiedVerifyFiles } : {}),
          ...(checked.verifySurfaceWarning ? { verifySurfaceWarning: checked.verifySurfaceWarning } : {})
        };
      }
    }
  ];
}
