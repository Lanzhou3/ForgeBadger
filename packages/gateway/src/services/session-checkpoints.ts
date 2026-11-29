import fs from "node:fs";
import path from "node:path";

import { canUseProjectPath } from "../db/repositories/managed-project-access.js";
import type { Session } from "../db/repositories/session-repository.js";
import type { Database } from "../db/types.js";
import { GOAL_MANAGED_PATHS } from "./agent/goal-workspace.js";
import {
  createWorkspaceCheckpoint,
  listWorkspaceCheckpoints,
  restoreWorkspaceCheckpoint,
  type WorkspaceCheckpoint,
} from "./collaboration/git-workspaces.js";
import { CollaborationError } from "./collaboration/types.js";
import { governedProject } from "./project-manager/access.js";
import { readWorkspaceConfig } from "./workspace-config.js";

export class SessionCheckpointError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SessionCheckpointError";
  }
}

function excludePathsForProject(projectRoot: string): string[] {
  const inspection = readWorkspaceConfig(projectRoot);
  return [...GOAL_MANAGED_PATHS, ...(inspection.config?.sharedPaths ?? [])];
}

function assertCheckpointAccess(
  db: Database,
  userId: string,
  session: Pick<Session, "id" | "projectId" | "workingDir">,
  project: { path: string },
): string[] {
  if (governedProject(db, session.projectId) || !canUseProjectPath(db, userId, project.path)) {
    throw new SessionCheckpointError(
      409,
      "SESSION_CHECKPOINT_SHARED_PROJECT",
      "Checkpoints are limited to personal projects; shared projects use the delivery workflow",
    );
  }
  if (!fs.existsSync(session.workingDir)) {
    throw new SessionCheckpointError(
      409,
      "SESSION_WORKING_DIR_MISSING",
      "Session working directory is missing from disk",
    );
  }
  try {
    fs.lstatSync(path.join(fs.realpathSync(session.workingDir), ".git"));
  } catch {
    throw new SessionCheckpointError(
      409,
      "SESSION_CHECKPOINT_GIT_REQUIRED",
      "A Git repository with an initial commit is required for checkpoints",
    );
  }
  return excludePathsForProject(project.path);
}

function mapCheckpointError(error: unknown): never {
  if (error instanceof SessionCheckpointError) throw error;
  if (error instanceof CollaborationError) {
    throw new SessionCheckpointError(error.status, error.code, error.message);
  }
  throw error;
}

export async function listSessionCheckpoints(
  db: Database,
  userId: string,
  session: Pick<Session, "id" | "projectId" | "workingDir">,
  project: { path: string },
): Promise<WorkspaceCheckpoint[]> {
  assertCheckpointAccess(db, userId, session, project);
  try {
    return await listWorkspaceCheckpoints({
      path: session.workingDir,
      sessionId: session.id,
    });
  } catch (error) {
    mapCheckpointError(error);
  }
}

export async function createSessionCheckpoint(
  db: Database,
  userId: string,
  session: Pick<Session, "id" | "projectId" | "workingDir">,
  project: { path: string },
  options: { label?: string; deduplicate?: boolean } = {},
): Promise<{ checkpoint: WorkspaceCheckpoint; created: boolean }> {
  const excludePaths = assertCheckpointAccess(db, userId, session, project);
  try {
    return await createWorkspaceCheckpoint({
      path: session.workingDir,
      sessionId: session.id,
      ...(options.label ? { label: options.label } : {}),
      excludePaths,
      ...(options.deduplicate !== undefined ? { deduplicate: options.deduplicate } : {}),
    });
  } catch (error) {
    mapCheckpointError(error);
  }
}

export async function restoreSessionCheckpoint(
  db: Database,
  userId: string,
  session: Pick<Session, "id" | "projectId" | "workingDir">,
  project: { path: string },
  seq: number,
): Promise<{ restored: WorkspaceCheckpoint; backupCheckpoint: WorkspaceCheckpoint }> {
  const excludePaths = assertCheckpointAccess(db, userId, session, project);
  try {
    return await restoreWorkspaceCheckpoint({
      path: session.workingDir,
      sessionId: session.id,
      seq,
      excludePaths,
    });
  } catch (error) {
    mapCheckpointError(error);
  }
}
