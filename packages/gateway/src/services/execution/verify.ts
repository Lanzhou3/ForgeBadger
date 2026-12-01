import { execFileSync } from 'node:child_process';
import type { Database } from '../../db/types.js';
import { ProjectRepository } from '../../db/repositories/project-repository.js';
import { AgentError } from '../agent/types.js';
import { SANDBOX_FAILURE_HINT, goalCheckSandboxMode, prepareCheckSandbox, type GoalCheckIsolation } from '../agent/command-sandbox.js';
import { runSandboxCommand, sandboxCommandEnv } from '../agent/goal-sandbox.js';
import { ensureGoalWorkspace } from './workspace.js';
import { ensureTaskWorkspace, existingTaskWorkspace, listTaskWorkspaceChanges, taskWorkspaceIdentity, taskWorkspaceState } from './task-worktree.js';
import { loadScope, taskStore } from './store.js';
import { findModifiedVerifySurfacePaths } from '../fleet/fleet-dispatch.js';

/**
 * Verification as an operation (docs/2026-11-30-fleet-hardening-plan.md Phase 5b).
 *
 * The body used to live inside the `fleet_run_checks` tool, which meant a runner
 * could not verify anything without a model turn. Moved here unchanged: pick the
 * tree (a task's own worktree when it has one), run the command under the
 * configured isolation, and — only when the command is the task's own declared
 * `verify_command` — refresh the receipt bound to the contract digest and the tree
 * HEAD.
 *
 * Authority stays at the caller: the tool needs owner approval, the plan runner
 * only ever runs a verify_command the owner wrote into the task contract.
 */

const MAX_OUTPUT_CHARS = 2000;

export interface ScopeSandboxTarget {
  scopeId: string;
  sandboxDir: string;
  projectRoot: string;
  /** Which tree `sandboxDir` is. */
  tree: 'goal' | 'task-worktree';
}

/**
 * The scope workspace, or — with a taskId whose task owns a worktree — that task's
 * worktree. `requireTask` refuses instead of falling back to the scope tree.
 */
export async function scopeSandboxFor(db: Database, userId: string, scopeId: string, taskId?: string, requireTask = false): Promise<ScopeSandboxTarget> {
  const goal = loadScope(db, userId, scopeId);
  if (!goal?.project_id)
    throw new AgentError('COPILOT_GOAL_PROJECT_REQUIRED', 'This goal has no project; sandbox file tools are unavailable');
  const project = new ProjectRepository(db, userId).getById(goal.project_id);
  if (!project) throw new AgentError('COPILOT_PROJECT_NOT_FOUND', 'Goal project no longer exists');
  const workspace = await ensureGoalWorkspace(db, userId, goal, project);
  if (taskId) {
    const fresh = loadScope(db, userId, scopeId) ?? goal;
    // A task whose directory was deleted but whose branch lives on is restored, never silently run against the scope tree.
    if (await taskWorkspaceState(db, fresh, taskId) === 'lost') await ensureTaskWorkspace(db, userId, fresh, taskId);
    const task = existingTaskWorkspace(db, fresh, taskId);
    if (task) return { scopeId, sandboxDir: task.path, projectRoot: project.path, tree: 'task-worktree' };
    if (requireTask) throw new AgentError('COPILOT_GOAL_INPUT_INVALID', 'This task has no task worktree; omit taskId to read the goal tree');
  }
  return { scopeId, sandboxDir: workspace.path, projectRoot: project.path, tree: 'goal' };
}

export function verifySummary(
  command: string,
  result: { stdout: string; stderr: string; durationMs: number },
  isolation?: GoalCheckIsolation,
  treeIdentity?: string,
  modifiedVerifyFiles?: readonly string[]
): string {
  const tail = (result.stdout || result.stderr).trim().slice(-MAX_OUTPUT_CHARS);
  // The isolation marker exists only when isolation is enabled, so records written with it off keep their shape.
  const marker = isolation ? `, ${isolation === 'seatbelt' ? 'sandboxed' : 'unsandboxed'}` : '';
  const verifySurfaceNote = modifiedVerifyFiles?.length ? `\nverify-surface-modified: ${modifiedVerifyFiles.slice(0, 10).join(', ')}` : '';
  // The task tree fingerprint at verification time; fleet_integrate_task refuses a tree that changed since.
  return `verify: ${command} (exit 0, ${result.durationMs}ms${marker})\n${tail}${treeIdentity ? `\nverified-tree: ${treeIdentity}` : ''}${verifySurfaceNote}`;
}

export function gitHeadShort(directory: string): string | undefined {
  try {
    const out = execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'rev-parse', '--short', 'HEAD'], {
      cwd: directory, timeout: 3000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return out || undefined;
  } catch { return undefined; }
}

export interface CheckGuard {
  signal?: AbortSignal | undefined;
  /** A coding sub-run may not run unsandboxed checks; the parent run must approve them. */
  executionMode?: string | undefined;
  externalActionId?: string | undefined;
  /** For the journal line of a shared-tree integration check. */
  runId?: string | null | undefined;
}

async function runCheck(target: ScopeSandboxTarget, input: { command: string; timeoutMs?: number | undefined; unsandboxed?: boolean | undefined }, guard: CheckGuard) {
  if (goalCheckSandboxMode() === 'off')
    return { result: await runSandboxCommand(target.sandboxDir, input.command, input.timeoutMs, guard.signal), isolation: undefined };
  if (input.unsandboxed) {
    if (guard.executionMode === 'coding' || !guard.externalActionId)
      throw new AgentError('COPILOT_GOAL_UNSANDBOXED_APPROVAL', 'unsandboxed checks need the owner to approve this exact call from the parent goal run');
    return { result: await runSandboxCommand(target.sandboxDir, input.command, input.timeoutMs, guard.signal), isolation: 'none' as const };
  }
  const plan = prepareCheckSandbox({ workspace: target.sandboxDir, projectRoot: target.projectRoot, command: input.command.trim(), env: sandboxCommandEnv() });
  try {
    return { result: await runSandboxCommand(target.sandboxDir, input.command, input.timeoutMs, guard.signal, plan), isolation: 'seatbelt' as const };
  } finally { plan.cleanup(); }
}

export interface ScopeCheckInput {
  db: Database; userId: string; scopeId: string;
  command: string;
  /** Verify this task; without one the command just runs in the scope tree. */
  taskId?: string | undefined;
  timeoutMs?: number | undefined;
  unsandboxed?: boolean | undefined;
  guard?: CheckGuard | undefined;
}

export interface ScopeCheckResult {
  result: Awaited<ReturnType<typeof runSandboxCommand>>;
  workspace: ScopeSandboxTarget['tree'];
  isolation?: GoalCheckIsolation | undefined;
  sandboxHint?: string | undefined;
  verified?: { taskId: string; verifiedAt: number | null } | undefined;
  modifiedVerifyFiles?: string[] | undefined;
  verifySurfaceWarning?: string | undefined;
}

/**
 * Run a check and, when it is the task's own declared verify_command, record the
 * receipt. A green command that is not that command is refused: an unrelated
 * success must not satisfy the gate.
 */
export async function runScopeCheck(input: ScopeCheckInput): Promise<ScopeCheckResult> {
  const { db, userId, scopeId } = input;
  const target = await scopeSandboxFor(db, userId, scopeId, input.taskId);
  const { result, isolation } = await runCheck(target, input, input.guard ?? {});
  const store = taskStore(db, userId, scopeId);
  let verified: ScopeCheckResult['verified'];
  let modifiedVerifyFiles: string[] = [];
  if (input.taskId && result.exitCode === 0) {
    const task = store.listTasks(scopeId).find(entry => entry.id === input.taskId);
    if (!task) throw new AgentError('COPILOT_NOT_FOUND', 'Task not found');
    if (!task.verify_command)
      throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Task '${task.description}' has no verify_command; run it without taskId`);
    if (task.verify_command.trim() !== input.command.trim())
      throw new AgentError('COPILOT_GOAL_VERIFY_MISMATCH',
        `Command does not match the task verify_command (${task.verify_command}); refusing to record verification`);
    const goal = loadScope(db, userId, scopeId);
    const identity = target.tree === 'task-worktree' && goal
      ? await taskWorkspaceIdentity(db, goal, input.taskId).catch(() => undefined) : undefined;
    if (target.tree === 'task-worktree' && goal) {
      const changes = await listTaskWorkspaceChanges(db, goal, input.taskId).catch(() => []);
      modifiedVerifyFiles = findModifiedVerifySurfacePaths(changes);
    }
    // The receipt names the tree it ran in; a later commit in that tree invalidates it.
    const head = gitHeadShort(target.sandboxDir);
    const refreshed = store.markTaskVerified(scopeId, input.taskId, 0, verifySummary(input.command, result, isolation, identity, modifiedVerifyFiles),
      { ...(head ? { commit: head } : {}) });
    verified = { taskId: refreshed.id, verifiedAt: refreshed.verified_at };
  } else if (!input.taskId && target.tree === 'goal') {
    const head = gitHeadShort(target.sandboxDir);
    store.appendJournal(scopeId, input.guard?.runId ?? null,
      `Fleet integration check ${result.exitCode === 0 ? 'passed' : `failed (exit ${result.exitCode})`}${head ? ` at ${head}` : ''}: ${input.command.trim().slice(0, 200)}`);
  }
  return {
    result, workspace: target.tree,
    ...(isolation ? { isolation } : {}),
    ...(isolation === 'seatbelt' && result.exitCode !== 0 ? { sandboxHint: SANDBOX_FAILURE_HINT } : {}),
    ...(verified ? { verified } : {}),
    ...(modifiedVerifyFiles.length ? {
      modifiedVerifyFiles: modifiedVerifyFiles.slice(0, 20),
      verifySurfaceWarning: 'Existing test or verify files were modified/deleted; cross-CLI review (or owner hold if no reviewer is configured) is required before integration.'
    } : {})
  };
}