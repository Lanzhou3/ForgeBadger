import type { Database } from '../../db/types.js';
import { ProjectRepository } from '../../db/repositories/project-repository.js';
import { SessionRepository, type Session } from '../../db/repositories/session-repository.js';
import { isAdapterId } from '../adapter-discovery.js';
import type { CommandRunner } from '../../lib/dependency-check.js';
import type { ForgeBadgerEventBus } from '../event-bus.js';
import { normalizeAdapter } from '../session-launch-plan.js';
import type { InMemorySessionManager } from '../session-manager.js';
import { recordStartFailure, startSessionRuntime, type SessionRuntimeDeps } from '../session-runtime.js';
import { AgentError } from '../agent/types.js';
import { dispatchSessionInput } from '../agent/platform-access.js';
import { assertAdapterAutonomy } from '../agent/goal-grants.js';
import { copilotTeamRoster, writerMemberById, writerMemberFor, type TeamMember } from '../agent/team-roster.js';
import type { GoalTaskRow } from '../agent/goal-store.js';
import { assertDependenciesSatisfied, assertFleetTaskDispatchable, assertNoFileScopeOverlap, fleetDispatchNotes } from '../fleet/fleet-dispatch.js';
import { memberBrief } from '../fleet/fleet-brief.js';
import type { FleetTaskRow } from '../fleet/fleet-store.js';
import { invalidateFleetWorktrees } from './read-cache.js';
import { runningReviews } from './review.js';
import { loadScope, taskStore } from './store.js';
import { ensureGoalWorkspace, type GoalWorkspace } from './workspace.js';
import { ensureTaskWorkspace, sharedTreeWriters, taskWorkspaceState } from './task-worktree.js';
import { linkedWorkItem } from './board.js';
import { assertTaskDependenciesResolved } from '../project-manager/task-execution.js';

/**
 * Member dispatch as an operation (docs/2026-11-30-fleet-hardening-plan.md Phase 5b).
 *
 * The body used to live inside the `fleet_dispatch_task` tool, which resolves its
 * scope from a run row; a plan runner has no run, so dispatch had to become an
 * operation. Moved unchanged, gates included: a held/blocked/cancelled task and an
 * unfinished dependency refuse, a parallel dispatch may not overlap a running or
 * unintegrated file scope, and the member gets the platform brief plus its memo.
 *
 * Authority stays at the caller (the tool is operate-risk and needs approval); the
 * plan runner only dispatches nodes the owner wrote into an active plan.
 */

const PARALLEL_LIMIT_HINT = 'wait for a running member to finish, or ask the owner to raise the parallel writers limit in Copilot settings';

interface DispatchTarget { workspace: GoalWorkspace; label: GoalWorkspace['kind'] | 'task-worktree'; taskTree: boolean }

export interface DispatchMemberInput {
  db: Database;
  userId: string;
  /** Fleet id: a run's `goal_id` is always a scope id now. */
  scopeId: string;
  taskId: string;
  instructions: string;
  memberId?: string | undefined;
  aiTool?: string | undefined;
  parallel?: boolean | undefined;
  sessionManager?: InMemorySessionManager | undefined;
  masterKey?: string | undefined;
  eventBus?: ForgeBadgerEventBus | undefined;
  adapterCommandRunner?: CommandRunner | undefined;
  /** The dispatching run, for the journal; null for a plan run. */
  runId?: string | null | undefined;
}

export interface DispatchMemberResult {
  dispatched: true; sessionId: string; delivery: 'consumed';
  adapter: string; member?: { id: string; name: string };
  sessionCreated: boolean; workspace: string;
}

function resolveDispatchMember(memberId: string | undefined, requestedTool: string | undefined): { member: TeamMember | undefined; aiTool: string } {
  if (memberId !== undefined) {
    const member = writerMemberById(memberId);
    if (!member) throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Team member '${memberId}' is not an enabled writer`);
    if (requestedTool !== undefined && requestedTool !== member.adapter)
      throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Team member '${memberId}' uses '${member.adapter}', not '${requestedTool}'`);
    return { member, aiTool: member.adapter };
  }
  return { member: writerMemberFor(requestedTool!), aiTool: requestedTool! };
}

function rolePreamble(member: TeamMember | undefined): string {
  if (!member) return '';
  const intro = `You are ${member.name}${member.title ? `, ${member.title}` : ''}.`;
  return `\n\n[ForgeBadger] ${[intro, member.description].filter(Boolean).join(' ')}`;
}

function workspaceNote(workspace: GoalWorkspace, taskTree: boolean): string {
  if (taskTree)
    return `\n\n[ForgeBadger] You are in an isolated git worktree dedicated to this task, on branch ${workspace.branch}. Other team members work in parallel in their own worktrees: stay in this directory and do not touch, switch to or merge other branches; do not rebase or push. You do not need to commit; if you do, never commit ForgeBadger hook files (.claude/settings.local.json, .codex/hooks.json, .codex/hooks/, the opencode plugin) - leave them untracked. The lead verifies your work here and integrates it after the checks pass.`;
  return `\n\n[ForgeBadger] You are in an isolated git worktree of the project on branch ${workspace.branch}. Keep all changes in this directory; do not switch branches, rebase or push. The owner reviews and merges the result.`;
}

function runningDispatches(tasks: GoalTaskRow[], exceptTaskId: string): GoalTaskRow[] {
  return tasks.filter(entry => entry.dispatch_status === 'running' && entry.id !== exceptTaskId);
}

/**
 * Where the CLI works. A task that already has a worktree always dispatches there;
 * `parallel` forks one (needs a verify_command), otherwise the shared tree has one
 * writer at a time. The roster's maxParallelWriters caps every CLI turn of the fleet.
 */
async function resolveDispatchTarget(db: Database, userId: string, goal: ReturnType<typeof loadScope> & object, task: GoalTaskRow, goalWorkspace: GoalWorkspace, parallel: boolean): Promise<DispatchTarget> {
  const store = taskStore(db, userId, goal.id);
  const others = runningDispatches(store.listTasks(goal.id), task.id);
  const limit = copilotTeamRoster().maxParallelWriters;
  // Reviewer turns count too: one cap for every CLI turn the fleet is paying for.
  const busy = others.length + runningReviews(db, userId, goal.id).length;
  if (busy >= limit)
    throw new AgentError('COPILOT_GOAL_PARALLEL_LIMIT', `${busy} dispatches${busy > others.length ? ' and reviews' : ''} are already running (limit ${limit}); ${PARALLEL_LIMIT_HINT}`);
  // The branch counts too: a task whose directory was deleted still owns (and gets restored to) its worktree.
  if (await taskWorkspaceState(db, goal, task.id) !== 'none')
    return { workspace: await ensureTaskWorkspace(db, userId, goal, task.id), label: 'task-worktree', taskTree: true };
  const sharedWriter = sharedTreeWriters(db, goal).find(entry => entry.id !== task.id);
  if (!parallel) {
    if (sharedWriter)
      throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Task '${sharedWriter.id}' is still writing in the shared goal tree; wait for it or dispatch with parallel: true (needs a verify_command)`);
    return { workspace: goalWorkspace, label: goalWorkspace.kind, taskTree: false };
  }
  if (sharedWriter)
    throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Task '${sharedWriter.id}' is still writing in the shared goal tree; a parallel fork would capture its half-done edits - wait for it to finish`);
  if (!task.verify_command?.trim())
    throw new AgentError('COPILOT_GOAL_INPUT_INVALID', 'parallel dispatch needs a task with a verify_command: it is the only pass signal for work done in a separate worktree');
  if (task.dispatch_status === 'running')
    throw new AgentError('COPILOT_GOAL_INPUT_INVALID', 'This task is still running in the shared goal tree; wait for it to finish before dispatching it with parallel: true');
  const forked = await ensureTaskWorkspace(db, userId, goal, task.id);
  return { workspace: forked, label: 'task-worktree', taskTree: true };
}

/** The task's previous session, when it still runs in this workspace with this adapter. */
function reusableSession(repository: SessionRepository, sessionManager: InMemorySessionManager, sessionId: string | null, aiTool: string, workspace: GoalWorkspace): Session | undefined {
  if (!sessionId) return undefined;
  const session = repository.getById(sessionId);
  if (!session || session.status !== 'running' || session.aiTool !== aiTool || session.workingDir !== workspace.path) return undefined;
  return sessionManager.getSession(session.id)?.status === 'running' ? session : undefined;
}

export async function dispatchTaskToMember(input: DispatchMemberInput): Promise<DispatchMemberResult> {
  const { db, userId, scopeId, taskId, instructions } = input;
  const { member, aiTool } = resolveDispatchMember(input.memberId, input.aiTool);
  if (!isAdapterId(aiTool)) throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Unknown adapter '${aiTool}'`);
  assertAdapterAutonomy(aiTool);
  const store = taskStore(db, userId, scopeId);
  const goal = loadScope(db, userId, scopeId);
  if (!goal?.project_id)
    throw new AgentError('COPILOT_GOAL_PROJECT_REQUIRED', 'This goal has no project; delegation and dispatch are unavailable');
  const task = store.listTasks(scopeId).find(entry => entry.id === taskId);
  if (!task) throw new AgentError('COPILOT_NOT_FOUND', 'Task not found');
  // Scope rules: held/blocked/cancelled/out of attempts, an unfinished dependency, and a
  // parallel dispatch whose file scope overlaps a running or unintegrated one.
  const fleetTask = store.getTask(scopeId, taskId) as FleetTaskRow;
  assertFleetTaskDispatchable(fleetTask);
  assertDependenciesSatisfied(store, scopeId, fleetTask);
  if (input.parallel === true || (await taskWorkspaceState(db, goal, taskId) !== 'none'))
    await assertNoFileScopeOverlap(db, store, scopeId, fleetTask);
  // The board's dependency graph gates CLI work exactly like PM dispatch.
  const board = linkedWorkItem(db, userId, goal, task);
  if (board) {
    try { assertTaskDependenciesResolved(board.repo, board.item); }
    catch (error) { throw new AgentError('COPILOT_GOAL_TASK_BLOCKED', error instanceof Error ? error.message : 'Task dependencies are not done'); }
  }
  const sessionManager = input.sessionManager;
  if (!sessionManager) throw new AgentError('SESSION_RUNTIME_UNAVAILABLE', 'Session runtime unavailable');
  const project = new ProjectRepository(db, userId).getById(goal.project_id);
  if (!project) throw new AgentError('COPILOT_PROJECT_NOT_FOUND', 'Goal project no longer exists');
  const goalWorkspace = await ensureGoalWorkspace(db, userId, goal, project);
  const { workspace, label, taskTree } = await resolveDispatchTarget(db, userId, goal, task, goalWorkspace, input.parallel === true);
  const repository = new SessionRepository(db, userId);
  // Never an owner-interactive session: either this task's own session (still running
  // in the workspace) or a fresh dedicated one.
  let session = reusableSession(repository, sessionManager, task.dispatched_session_id, aiTool, workspace);
  const created = !session;
  if (!session) {
    const row = repository.create({
      projectId: project.id, name: member ? `${member.name}: ${taskId.slice(0, 24)}` : `Goal task: ${taskId.slice(0, 24)}`, aiTool,
      workingDir: workspace.path, credentialMode: 'host_environment'
    });
    const runtime: SessionRuntimeDeps = {
      db, userId, masterKey: input.masterKey as string, sessionManager,
      eventBus: input.eventBus as ForgeBadgerEventBus | undefined,
      adapterCommandRunner: input.adapterCommandRunner as CommandRunner | undefined
    };
    try { session = await startSessionRuntime(runtime, row.id); }
    catch (error) { recordStartFailure(runtime, row, error); throw error; }
  }
  const adapter = normalizeAdapter(session.aiTool);
  if (!adapter) throw new AgentError('COPILOT_GOAL_INPUT_INVALID', `Unsupported session adapter '${session.aiTool}'`);
  // Mark the turn running before submitting: a fast turn-end hook must find the dispatch to settle.
  store.setTaskDispatched(scopeId, taskId, session.id, member?.id ?? null);
  // This dispatch may have forked or restored a worktree: cached sweep readings are stale.
  invalidateFleetWorktrees(db, scopeId);
  const notes = fleetDispatchNotes(db, userId, scopeId, fleetTask, member?.id, goal);
  const extras = `${rolePreamble(member)}${notes}${workspaceNote(workspace, taskTree)}`;
  // The brief is built here, after every gate: a task without acceptance criteria must not
  // hide the more specific refusal (cancelled, held, dependency open...).
  const message = memberBrief(fleetTask).wrap(instructions, extras);
  let result: Awaited<ReturnType<typeof dispatchSessionInput>>;
  try { result = await dispatchSessionInput(sessionManager, session.id, adapter, message, {}); }
  catch (error) { store.settleDispatch(taskId, 'failed'); throw error; }
  store.appendJournal(scopeId, input.runId ?? null,
    `Dispatched task '${taskId}' to CLI session ${session.id} (adapter ${aiTool}${member ? `, member ${member.name} [${member.id}]` : ''}, ${created ? 'created' : 'reused'}, ${label === 'task-worktree' ? `task worktree on ${workspace.branch}` : `${label} workspace`}).`);
  return { ...result, adapter: aiTool, ...(member ? { member: { id: member.id, name: member.name } } : {}), sessionCreated: created, workspace: label };
}