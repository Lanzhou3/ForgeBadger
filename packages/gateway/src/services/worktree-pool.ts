import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { canUseProjectPath } from "../db/repositories/managed-project-access.js";
import type { Project } from "../db/repositories/project-repository.js";
import type { Database } from "../db/types.js";
import { safeResolve } from "../lib/safe-resolve.js";
import {
  adoptDetachedWorktree,
  provisionDetachedWorktree,
  readGitHeadCommit,
  removeDetachedWorktree,
} from "./collaboration/git-workspaces.js";
import { CollaborationError } from "./collaboration/types.js";
import { governedProject } from "./project-manager/access.js";
import {
  isGitProjectRoot,
  sessionWorktreeBase,
  SessionWorktreeError,
  type ProvisionedSessionWorktree,
} from "./session-worktrees.js";
import { materializeWorkspacePaths, readWorkspaceConfig } from "./workspace-config.js";

const MAX_POOL_SIZE = 3;
const POOL_ROOT_DIR = "_pool";

interface WarmSlotMetadata {
  slotId: string;
  projectId: string;
  baseCommit: string;
  targetBranch: string;
  createdAt: number;
  linkedPaths: string[];
  copiedPaths: string[];
}

export interface WorktreePoolSlotView {
  slotId: string;
  baseCommit: string;
  targetBranch: string;
  createdAt: number;
  status: "ready" | "stale";
}

export interface ProjectWorktreePoolInspection {
  projectId: string;
  targetSize: number;
  currentHead: string;
  readyCount: number;
  staleCount: number;
  slots: WorktreePoolSlotView[];
}

const activePoolOps = new Map<string, Promise<unknown>>();

function serializeProjectPoolOp<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const prev = activePoolOps.get(projectId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const tracked = next.then(
    () => undefined,
    () => undefined,
  ).finally(() => {
    if (activePoolOps.get(projectId) === tracked) {
      activePoolOps.delete(projectId);
    }
  });
  activePoolOps.set(projectId, tracked);
  return next;
}

export async function awaitProjectPoolIdle(projectId?: string): Promise<void> {
  if (projectId) {
    await activePoolOps.get(projectId);
    return;
  }
  while (activePoolOps.size > 0) {
    await Promise.allSettled(Array.from(activePoolOps.values()));
  }
}

function assertPersonalGitProject(
  db: Database,
  userId: string,
  project: Pick<Project, "id" | "path">,
): string {
  if (governedProject(db, project.id) || !canUseProjectPath(db, userId, project.path)) {
    throw new SessionWorktreeError(
      409,
      "SESSION_WORKTREE_SHARED_PROJECT",
      "Pre-warmed worktree pools are limited to personal projects; shared projects use the delivery workflow",
    );
  }
  const source = fs.realpathSync(project.path);
  if (!isGitProjectRoot(source)) {
    throw new SessionWorktreeError(
      409,
      "SESSION_WORKTREE_GIT_REQUIRED",
      "A Git repository with an initial commit is required to warm a worktree pool",
    );
  }
  return source;
}

function projectPoolDir(db: Database, projectId: string): string {
  const base = sessionWorktreeBase(db);
  const poolBase = path.join(base, POOL_ROOT_DIR);
  fs.mkdirSync(poolBase, { recursive: true, mode: 0o700 });
  const dir = safeResolve(poolBase, projectId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return fs.realpathSync(dir);
}

function slotMetaPath(poolDir: string, slotId: string): string {
  return safeResolve(poolDir, `${slotId}.meta.json`);
}

function slotWorktreePath(poolDir: string, slotId: string): string {
  return safeResolve(poolDir, slotId);
}

function readSlotMeta(filePath: string): WarmSlotMetadata | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<WarmSlotMetadata>;
    if (
      typeof parsed.slotId === "string" &&
      typeof parsed.projectId === "string" &&
      typeof parsed.baseCommit === "string" &&
      typeof parsed.targetBranch === "string" &&
      typeof parsed.createdAt === "number"
    ) {
      return {
        slotId: parsed.slotId,
        projectId: parsed.projectId,
        baseCommit: parsed.baseCommit,
        targetBranch: parsed.targetBranch,
        createdAt: parsed.createdAt,
        linkedPaths: Array.isArray(parsed.linkedPaths) ? parsed.linkedPaths.filter((p): p is string => typeof p === "string") : [],
        copiedPaths: Array.isArray(parsed.copiedPaths) ? parsed.copiedPaths.filter((p): p is string => typeof p === "string") : [],
      };
    }
    return null;
  } catch {
    return null;
  }
}

function scanPoolSlots(poolDir: string): WarmSlotMetadata[] {
  if (!fs.existsSync(poolDir)) return [];
  const entries = fs.readdirSync(poolDir);
  const slots: WarmSlotMetadata[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".meta.json")) continue;
    const meta = readSlotMeta(path.join(poolDir, entry));
    if (meta) slots.push(meta);
  }
  return slots.sort((a, b) => a.createdAt - b.createdAt);
}

function removeSlotFilesUnchecked(poolDir: string, slotId: string): void {
  try {
    fs.unlinkSync(slotMetaPath(poolDir, slotId));
  } catch {
    // ignore missing meta
  }
}

async function cleanupOrphanPoolSlot(
  sourcePath: string,
  poolDir: string,
  slotId: string,
  sharedPaths: readonly string[],
): Promise<void> {
  const wtPath = slotWorktreePath(poolDir, slotId);
  if (fs.existsSync(wtPath)) {
    for (const rel of sharedPaths) {
      try {
        const candidate = safeResolve(wtPath, rel);
        if (fs.lstatSync(candidate).isSymbolicLink()) {
          fs.unlinkSync(candidate);
        }
      } catch {
        // ignore missing symlink
      }
    }
    await removeDetachedWorktree({ sourcePath, worktreePath: wtPath });
  }
  removeSlotFilesUnchecked(poolDir, slotId);
}

function clampPoolSize(raw: number | undefined, configPoolSize: number | undefined): number {
  const chosen = raw ?? configPoolSize ?? 1;
  return Math.max(0, Math.min(MAX_POOL_SIZE, Math.floor(chosen)));
}

export async function inspectProjectWorktreePool(
  db: Database,
  userId: string,
  project: Pick<Project, "id" | "path">,
): Promise<ProjectWorktreePoolInspection> {
  const sourcePath = assertPersonalGitProject(db, userId, project);
  const configInspection = readWorkspaceConfig(sourcePath);
  const targetSize = configInspection.config?.poolSize ?? 0;

  let headInfo: { commit: string; branch: string };
  try {
    headInfo = await readGitHeadCommit(sourcePath);
  } catch (error) {
    if (error instanceof CollaborationError) {
      throw new SessionWorktreeError(error.status, error.code, error.message);
    }
    throw error;
  }

  const poolDir = projectPoolDir(db, project.id);
  const metas = scanPoolSlots(poolDir);
  const slots: WorktreePoolSlotView[] = [];
  for (const meta of metas) {
    const exists = fs.existsSync(slotWorktreePath(poolDir, meta.slotId));
    const status = exists && meta.baseCommit === headInfo.commit ? "ready" : "stale";
    slots.push({
      slotId: meta.slotId,
      baseCommit: meta.baseCommit,
      targetBranch: meta.targetBranch,
      createdAt: meta.createdAt,
      status,
    });
  }

  return {
    projectId: project.id,
    targetSize,
    currentHead: headInfo.commit,
    readyCount: slots.filter((slot) => slot.status === "ready").length,
    staleCount: slots.filter((slot) => slot.status === "stale").length,
    slots,
  };
}

export async function warmProjectPool(
  db: Database,
  userId: string,
  project: Pick<Project, "id" | "path">,
  requestedSize?: number,
): Promise<ProjectWorktreePoolInspection> {
  return serializeProjectPoolOp(project.id, async () => {
    const sourcePath = assertPersonalGitProject(db, userId, project);
    const configInspection = readWorkspaceConfig(sourcePath);
    const sharedPaths = configInspection.config?.sharedPaths ?? [];
    const targetSize = clampPoolSize(requestedSize, configInspection.config?.poolSize);
    const poolDir = projectPoolDir(db, project.id);

    let headInfo: { commit: string; branch: string };
    try {
      headInfo = await readGitHeadCommit(sourcePath);
    } catch (error) {
      if (error instanceof CollaborationError) {
        throw new SessionWorktreeError(error.status, error.code, error.message);
      }
      throw error;
    }

    // Prune stale or broken slots, and trim excess ready slots if targetSize shrunk.
    const existing = scanPoolSlots(poolDir);
    let readyKept = 0;
    for (const slot of existing) {
      const wtExists = fs.existsSync(slotWorktreePath(poolDir, slot.slotId));
      const isFresh = wtExists && slot.baseCommit === headInfo.commit;
      if (isFresh && readyKept < targetSize) {
        readyKept += 1;
        continue;
      }
      await cleanupOrphanPoolSlot(sourcePath, poolDir, slot.slotId, sharedPaths);
    }

    // Fill remaining slots up to targetSize.
    while (readyKept < targetSize) {
      const slotId = randomUUID();
      const wtPath = slotWorktreePath(poolDir, slotId);
      try {
        const created = await provisionDetachedWorktree({
          sourcePath,
          targetPath: wtPath,
          baseCommit: headInfo.commit,
        });
        let linkedPaths: string[] = [];
        let copiedPaths: string[] = [];
        if (configInspection.config) {
          const materialized = materializeWorkspacePaths(sourcePath, created.path, configInspection.config);
          linkedPaths = materialized.linked;
          copiedPaths = materialized.copied;
        }
        const meta: WarmSlotMetadata = {
          slotId,
          projectId: project.id,
          baseCommit: created.baseCommit,
          targetBranch: created.targetBranch,
          createdAt: Date.now(),
          linkedPaths,
          copiedPaths,
        };
        fs.writeFileSync(slotMetaPath(poolDir, slotId), JSON.stringify(meta, null, 2), { mode: 0o600 });
        readyKept += 1;
      } catch (error) {
        await cleanupOrphanPoolSlot(sourcePath, poolDir, slotId, sharedPaths).catch(() => undefined);
        if (error instanceof CollaborationError) {
          throw new SessionWorktreeError(error.status, error.code, error.message);
        }
        throw error;
      }
    }

    const updated = scanPoolSlots(poolDir);
    const slots: WorktreePoolSlotView[] = updated.map((slot) => ({
      slotId: slot.slotId,
      baseCommit: slot.baseCommit,
      targetBranch: slot.targetBranch,
      createdAt: slot.createdAt,
      status: fs.existsSync(slotWorktreePath(poolDir, slot.slotId)) && slot.baseCommit === headInfo.commit
        ? "ready"
        : "stale",
    }));

    return {
      projectId: project.id,
      targetSize,
      currentHead: headInfo.commit,
      readyCount: slots.filter((slot) => slot.status === "ready").length,
      staleCount: slots.filter((slot) => slot.status === "stale").length,
      slots,
    };
  });
}

export async function claimWarmWorktree(
  db: Database,
  userId: string,
  project: Pick<Project, "id" | "path">,
  sessionId: string,
  options: { baseCommit?: string; branchPrefix?: string } = {},
): Promise<ProvisionedSessionWorktree | null> {
  return serializeProjectPoolOp(project.id, async () => {
    const sourcePath = assertPersonalGitProject(db, userId, project);
    const poolDir = projectPoolDir(db, project.id);
    const configInspection = readWorkspaceConfig(sourcePath);

    let expectedCommit = options.baseCommit;
    if (!expectedCommit) {
      const headInfo = await readGitHeadCommit(sourcePath);
      expectedCommit = headInfo.commit;
    }

    const slots = scanPoolSlots(poolDir);
    const matching = slots.find(
      (slot) => slot.baseCommit === expectedCommit && fs.existsSync(slotWorktreePath(poolDir, slot.slotId)),
    );
    if (!matching) {
      return null;
    }

    // Consume metadata immediately so another caller cannot double-claim.
    removeSlotFilesUnchecked(poolDir, matching.slotId);
    const warmPath = slotWorktreePath(poolDir, matching.slotId);
    const finalPath = safeResolve(sessionWorktreeBase(db), sessionId);
    const branch = `${options.branchPrefix ?? "forgebadger/session-"}${sessionId}`;

    const adopted = await adoptDetachedWorktree({
      sourcePath,
      warmPath,
      finalPath,
      branch,
    });

    const configuredPoolSize = configInspection.config?.poolSize ?? 0;
    if (configuredPoolSize > 0) {
      setTimeout(() => {
        if (!db.open || !fs.existsSync(sourcePath)) return;
        void warmProjectPool(db, userId, project, configuredPoolSize).catch(() => undefined);
      }, 0).unref?.();
    }

    return {
      path: adopted.path,
      branch: adopted.branch,
      baseCommit: adopted.baseCommit,
      targetBranch: adopted.targetBranch,
      linkedPaths: matching.linkedPaths,
      copiedPaths: matching.copiedPaths,
      ...(configInspection.config?.previewUrl ? { previewUrl: configInspection.config.previewUrl } : {}),
      warnings: configInspection.error ? [`forgebadger.json: ${configInspection.error}`] : [],
    };
  });
}

export async function drainProjectWorktreePool(
  db: Database,
  userId: string,
  project: Pick<Project, "id" | "path">,
): Promise<{ removedCount: number }> {
  return serializeProjectPoolOp(project.id, async () => {
    const sourcePath = assertPersonalGitProject(db, userId, project);
    const configInspection = readWorkspaceConfig(sourcePath);
    const sharedPaths = configInspection.config?.sharedPaths ?? [];
    const poolDir = projectPoolDir(db, project.id);
    const slots = scanPoolSlots(poolDir);
    let removedCount = 0;
    for (const slot of slots) {
      await cleanupOrphanPoolSlot(sourcePath, poolDir, slot.slotId, sharedPaths);
      removedCount += 1;
    }
    // Clean up any leftover non-meta subdirectories if present.
    for (const entry of fs.readdirSync(poolDir)) {
      const candidate = safeResolve(poolDir, entry);
      if (fs.lstatSync(candidate).isDirectory()) {
        await removeDetachedWorktree({ sourcePath, worktreePath: candidate }).catch(() => undefined);
        removedCount += 1;
      }
    }
    return { removedCount };
  });
}
