import type { FleetRow } from '../fleet/fleet-store.js';

/**
 * A run scope in neutral form (docs/2026-11-30-fleet-hardening-plan.md Phase 2).
 *
 * `copilot_runs.goal_id` / `TurnInput.goalId` holds a fleet id. The goal_* names
 * predate the merge of goals into fleets, and the execution kernel used to read
 * a scope through `GoalRow` — a projection that had to invent `auto_continue`,
 * `blocked_reason` and friends for a record that has none of them.
 *
 * `Scope` is exactly what the kernel needs from the record that owns a task
 * board, so nothing has to pretend to be a goal row. `status` stays a plain
 * string on purpose: a shared status enum is what made "add a fleet state"
 * require touching goal code.
 */
export type ScopeKind = 'fleet';
export type ScopeWorkspaceKind = 'worktree';

export interface Scope {
  id: string;
  user_id: string;
  project_id: string;
  conversation_id: string;
  title: string;
  /** The owner's standing text for this scope (a fleet's instructions). */
  spec: string;
  status: string;
  workspace_kind: ScopeWorkspaceKind | null;
  workspace_path: string | null;
  workspace_branch: string | null;
  workspace_base_commit: string | null;
  workspace_target_branch: string | null;
}

/** The fleet record projected onto what the kernel reads. */
export function scopeOfFleet(fleet: FleetRow): Scope {
  return {
    id: fleet.id,
    user_id: fleet.user_id,
    project_id: fleet.project_id,
    conversation_id: fleet.conversation_id,
    title: fleet.title,
    spec: fleet.instructions,
    status: fleet.status,
    workspace_kind: fleet.workspace_kind,
    workspace_path: fleet.workspace_path,
    workspace_branch: fleet.workspace_branch,
    workspace_base_commit: fleet.workspace_base_commit,
    workspace_target_branch: fleet.workspace_target_branch
  };
}