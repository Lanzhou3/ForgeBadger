import fs from "node:fs";
import path from "node:path";

import { canUseProjectPath } from "../db/repositories/managed-project-access.js";
import type { Project } from "../db/repositories/project-repository.js";
import type { Session } from "../db/repositories/session-repository.js";
import type { Database } from "../db/types.js";
import { safeResolve } from "../lib/safe-resolve.js";
import { goalSandboxBase } from "./agent/goal-sandbox.js";
import { GOAL_MANAGED_PATHS } from "./agent/goal-workspace.js";
import {
  commitSessionWorktree,
  integrateSessionWorktree,
  provisionWorktree,
  pushSessionWorktreeBranch,
  removeSessionWorktree,
  type GoalWorktreeChange,
} from "./collaboration/git-workspaces.js";
import { CollaborationError } from "./collaboration/types.js";
import { governedProject } from "./project-manager/access.js";
import {
  materializeWorkspacePaths,
  readWorkspaceConfig,
  runWorkspaceSetupCommand,
  type WorkspaceConfigInspection,
} from "./workspace-config.js";
import { claimWarmWorktree } from "./worktree-pool.js";

const SESSION_WORKTREE_BRANCH_PREFIX = "forgebadger/session-" as const;
const worktreeBases = new WeakMap<Database, string>();

export class SessionWorktreeError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SessionWorktreeError";
  }
}

export function sessionWorktreeBase(db: Database): string {
  const existing = worktreeBases.get(db);
  if (existing) return existing;
  const raw = path.join(path.dirname(goalSandboxBase(db)), "session-worktrees");
  fs.mkdirSync(raw, { recursive: true, mode: 0o700 });
  const base = fs.realpathSync(raw);
  fs.chmodSync(base, 0o700);
  worktreeBases.set(db, base);
  return base;
}

export function isGitProjectRoot(projectRoot: string): boolean {
  try {
    const resolved = fs.realpathSync(projectRoot);
    fs.lstatSync(path.join(resolved, ".git"));
    return true;
  } catch {
    return false;
  }
}

export interface ProjectWorkspaceInspection {
  isGitRepo: boolean;
  isSharedProject: boolean;
  worktreeSupported: boolean;
  unsupportedReason?: string;
  configPresent: boolean;
  config: WorkspaceConfigInspection["config"];
  configError?: string;
}

export function inspectProjectWorkspace(
  db: Database,
  userId: string,
  project: Pick<Project, "id" | "path">,
): ProjectWorkspaceInspection {
  const isSharedProject = governedProject(db, project.id) || !canUseProjectPath(db, userId, project.path);
  const isGitRepo = isGitProjectRoot(project.path);
  const worktreeSupported = isGitRepo && !isSharedProject;
  const unsupportedReason = isSharedProject
    ? "Shared/team projects use the collaboration delivery workflow instead of local session worktrees"
    : !isGitRepo
      ? "Initialize a Git repository with at least one commit to use isolated worktrees"
      : undefined;
  const inspection = readWorkspaceConfig(project.path);
  return {
    isGitRepo,
    isSharedProject,
    worktreeSupported,
    ...(unsupportedReason ? { unsupportedReason } : {}),
    configPresent: inspection.present,
    config: inspection.config,
    ...(inspection.error ? { configError: inspection.error } : {}),
  };
}

export interface ProvisionedSessionWorktree {
  path: string;
  branch: string;
  baseCommit: string;
  targetBranch: string;
  linkedPaths: string[];
  copiedPaths: string[];
  previewUrl?: string;
  warnings: string[];
}

export async function provisionSessionWorktree(
  db: Database,
  userId: string,
  project: Pick<Project, "id" | "path">,
  sessionId: string,
  options: { runSetup?: boolean; baseCommit?: string; usePool?: boolean } = {},
): Promise<ProvisionedSessionWorktree> {
  if (governedProject(db, project.id) || !canUseProjectPath(db, userId, project.path)) {
    throw new SessionWorktreeError(
      409,
      "SESSION_WORKTREE_SHARED_PROJECT",
      "Isolated session worktrees are limited to personal projects; shared projects use the delivery workflow",
    );
  }
  const source = fs.realpathSync(project.path);
  if (!isGitProjectRoot(source)) {
    throw new SessionWorktreeError(
      409,
      "SESSION_WORKTREE_GIT_REQUIRED",
      "A Git repository with an initial commit is required to create a session worktree",
    );
  }

  const inspection = readWorkspaceConfig(source);
  if (options.usePool !== false) {
    try {
      const claimed = await claimWarmWorktree(db, userId, project, sessionId, {
        ...(options.baseCommit ? { baseCommit: options.baseCommit } : {}),
        branchPrefix: SESSION_WORKTREE_BRANCH_PREFIX,
      });
      if (claimed) {
        if (options.runSetup && inspection.config?.setupCommand) {
          const setupResult = await runWorkspaceSetupCommand(claimed.path, inspection.config.setupCommand);
          if (!setupResult.ok) {
            claimed.warnings.push(
              `setupCommand exited with ${setupResult.exitCode ?? "error"}: ${setupResult.output.slice(0, 400)}`,
            );
          }
        }
        return claimed;
      }
    } catch {
      // Fall back cleanly to standard worktree provisioning if pool claim fails.
    }
  }

  const workspacesRoot = sessionWorktreeBase(db);
  let created: Awaited<ReturnType<typeof provisionWorktree>>;
  try {
    created = await provisionWorktree({
      sourcePath: source,
      workspacesRoot,
      runId: sessionId,
      branchPrefix: SESSION_WORKTREE_BRANCH_PREFIX,
      ...(options.baseCommit ? { baseCommit: options.baseCommit } : {}),
    });
  } catch (error) {
    if (error instanceof CollaborationError) {
      throw new SessionWorktreeError(
        error.status,
        error.code,
        error.code === "COLLABORATION_GIT_FAILED"
          ? "Could not create session Git worktree (ensure the repository has a commit on a checked-out branch)"
          : error.message,
      );
    }
    throw error;
  }

  const warnings: string[] = [];
  if (inspection.error) {
    warnings.push(`forgebadger.json: ${inspection.error}`);
  }

  let linkedPaths: string[] = [];
  let copiedPaths: string[] = [];
  if (inspection.config) {
    const materialized = materializeWorkspacePaths(source, created.path, inspection.config);
    linkedPaths = materialized.linked;
    copiedPaths = materialized.copied;
    warnings.push(...materialized.warnings);

    if (options.runSetup && inspection.config.setupCommand) {
      const setupResult = await runWorkspaceSetupCommand(created.path, inspection.config.setupCommand);
      if (!setupResult.ok) {
        warnings.push(
          `setupCommand exited with ${setupResult.exitCode ?? "error"}: ${setupResult.output.slice(0, 400)}`,
        );
      }
    }
  }

  return {
    path: created.path,
    branch: created.branch,
    baseCommit: created.baseCommit,
    targetBranch: created.targetBranch,
    linkedPaths,
    copiedPaths,
    ...(inspection.config?.previewUrl ? { previewUrl: inspection.config.previewUrl } : {}),
    warnings,
  };
}

function excludedSessionPaths(projectRoot: string): string[] {
  const inspection = readWorkspaceConfig(projectRoot);
  return [...GOAL_MANAGED_PATHS, ...(inspection.config?.sharedPaths ?? [])];
}

function assertWorktreeSession(session: Session): {
  branch: string;
  targetBranch: string;
} {
  if (session.workspaceKind !== "worktree" || !session.workspaceBranch || !session.workspaceTargetBranch) {
    throw new SessionWorktreeError(
      409,
      "SESSION_NOT_WORKTREE",
      "Session does not own an isolated Git worktree",
    );
  }
  return {
    branch: session.workspaceBranch,
    targetBranch: session.workspaceTargetBranch,
  };
}

export interface SessionWorktreeMergeResult {
  commit: string;
  previous: string;
  changes: GoalWorktreeChange[];
  branch: string;
  targetBranch: string;
  committedPending: boolean;
}

export async function mergeSessionWorktree(
  session: Session,
  project: Pick<Project, "path">,
  options: { commitMessage?: string } = {},
): Promise<SessionWorktreeMergeResult> {
  const { branch, targetBranch } = assertWorktreeSession(session);
  if (!fs.existsSync(session.workingDir)) {
    throw new SessionWorktreeError(
      409,
      "SESSION_WORKTREE_MISSING",
      "Session worktree directory is missing from disk",
    );
  }

  const sourcePath = fs.realpathSync(project.path);
  const excludePaths = excludedSessionPaths(sourcePath);
  const commitMessage =
    options.commitMessage?.trim() || `forgebadger: merge session ${session.id.slice(0, 8)}`;

  try {
    const pendingCommit = await commitSessionWorktree({
      path: session.workingDir,
      branch,
      message: commitMessage,
      excludePaths,
    });
    const merged = await integrateSessionWorktree({
      sourcePath,
      path: session.workingDir,
      branch,
      targetBranch,
      excludePaths,
    });
    return {
      ...merged,
      branch,
      targetBranch,
      committedPending: Boolean(pendingCommit),
    };
  } catch (error) {
    if (error instanceof CollaborationError) {
      throw new SessionWorktreeError(error.status, error.code, error.message);
    }
    throw error;
  }
}

export async function cleanupSessionWorktree(
  session: Session,
  project: Pick<Project, "path">,
  options: { force?: boolean } = {},
): Promise<{ removed: true; branch: string }> {
  const { branch } = assertWorktreeSession(session);
  const sourcePath = fs.realpathSync(project.path);
  const inspection = readWorkspaceConfig(sourcePath);
  const sharedPaths = inspection.config?.sharedPaths ?? [];
  const excludePaths = [...GOAL_MANAGED_PATHS, ...sharedPaths];

  // Unlink materialized sharedPaths symlinks inside the worktree before removal so
  // symlinked directories never confuse git status or worktree teardown.
  if (fs.existsSync(session.workingDir)) {
    for (const rel of sharedPaths) {
      try {
        const candidate = safeResolve(session.workingDir, rel);
        if (fs.lstatSync(candidate).isSymbolicLink()) {
          fs.unlinkSync(candidate);
        }
      } catch {
        // Ignore missing/unremovable entries; git worktree remove handles cleanup.
      }
    }
  }

  try {
    await removeSessionWorktree({
      sourcePath,
      path: session.workingDir,
      branch,
      excludePaths,
      ...(options.force ? { force: true } : {}),
    });
    return { removed: true, branch };
  } catch (error) {
    if (error instanceof CollaborationError) {
      throw new SessionWorktreeError(error.status, error.code, error.message);
    }
    throw error;
  }
}

export interface SessionWorktreePushResult {
  branch: string;
  remote: string;
  commit: string;
  compareUrl?: string;
  committedPending: boolean;
}

export async function pushSessionWorktree(
  session: Session,
  project: Pick<Project, "path">,
  options: { remote?: string; commitPending?: boolean; commitMessage?: string } = {},
): Promise<SessionWorktreePushResult> {
  const { branch, targetBranch } = assertWorktreeSession(session);
  if (!fs.existsSync(session.workingDir)) {
    throw new SessionWorktreeError(
      409,
      "SESSION_WORKTREE_MISSING",
      "Session worktree directory is missing from disk",
    );
  }
  const sourcePath = fs.realpathSync(project.path);
  const excludePaths = excludedSessionPaths(sourcePath);

  try {
    let committedPending = false;
    if (options.commitPending !== false) {
      const msg =
        options.commitMessage?.trim() || `forgebadger: checkpoint session ${session.id.slice(0, 8)}`;
      const committed = await commitSessionWorktree({
        path: session.workingDir,
        branch,
        message: msg,
        excludePaths,
      });
      committedPending = Boolean(committed);
    }
    const pushed = await pushSessionWorktreeBranch({
      path: session.workingDir,
      branch,
      targetBranch,
      ...(options.remote ? { remote: options.remote } : {}),
    });
    return { ...pushed, committedPending };
  } catch (error) {
    if (error instanceof CollaborationError) {
      throw new SessionWorktreeError(error.status, error.code, error.message);
    }
    throw error;
  }
}
