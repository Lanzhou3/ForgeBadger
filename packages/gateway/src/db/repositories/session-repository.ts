import { assertRuntimeDeletionConfirmed } from './session-runtime-confirmation-repository.js';
import { assertNewProjectResource, assertProjectPathAccess, canUseProjectPath, hasDeliveryHistory } from './managed-project-access.js';
import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { drizzle } from "drizzle-orm/better-sqlite3";
import type { Database } from "../types.js";

import { sessions, projects } from "../schema.js";

export interface CreateSessionInput {
  id?: string;
  projectId: string;
  name: string;
  aiTool: string;
  modelId?: string;
  workingDir: string;
  workspaceKind?: "project" | "worktree";
  workspaceBranch?: string | null;
  workspaceBaseCommit?: string | null;
  workspaceTargetBranch?: string | null;
  attachToken?: string;
  runtimeSessionName?: string;
  credentialMode?: SessionCredentialMode;
  apiKeyId?: string;
}

export type SessionCredentialMode = "host_environment" | "stored_encrypted_key";

export interface Session {
  id: string;
  userId: string;
  projectId: string;
  name: string;
  aiTool: string;
  modelId: string | null;
  status: string;
  attachToken: string;
  runtimeSessionName: string | null;
  /** Native CLI session id used to resume the conversation on relaunch. */
  nativeSessionId: string | null;
  workingDir: string;
  workspaceKind: "project" | "worktree";
  workspaceBranch: string | null;
  workspaceBaseCommit: string | null;
  workspaceTargetBranch: string | null;
  credentialMode: SessionCredentialMode;
  apiKeyId: string | null;
  lastPrompt: string | null;
  lastActive: Date | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** Denormalized display name of the owning project (create and read results). */
  projectName?: string | null;
}

const sessionColumns = {
  id: sessions.id,
  userId: sessions.userId,
  projectId: sessions.projectId,
  name: sessions.name,
  aiTool: sessions.aiTool,
  modelId: sessions.modelId,
  status: sessions.status,
  attachToken: sessions.attachToken,
  runtimeSessionName: sessions.runtimeSessionName,
  nativeSessionId: sessions.nativeSessionId,
  workingDir: sessions.workingDir,
  workspaceKind: sessions.workspaceKind,
  workspaceBranch: sessions.workspaceBranch,
  workspaceBaseCommit: sessions.workspaceBaseCommit,
  workspaceTargetBranch: sessions.workspaceTargetBranch,
  credentialMode: sessions.credentialMode,
  lastPrompt: sessions.lastPrompt,
  apiKeyId: sessions.apiKeyId,
  lastActive: sessions.lastActive,
  errorMessage: sessions.errorMessage,
  createdAt: sessions.createdAt,
  updatedAt: sessions.updatedAt
};

export class SessionRepository {
  private drizzle;

  constructor(private readonly db: Database, private userId: string) {
    this.drizzle = drizzle(db);
  }

  create(input: CreateSessionInput, managedRunId?:string): Session {
    assertNewProjectResource(this.db,this.userId,input.workingDir,managedRunId);
    const result = this.drizzle
      .insert(sessions)
      .values({
        ...(input.id ? { id: input.id } : {}),
        userId: this.userId,
        projectId: input.projectId,
        name: input.name,
        aiTool: input.aiTool,
        modelId: input.modelId ?? null,
        attachToken: input.attachToken ?? "",
        workingDir: input.workingDir,
        workspaceKind: input.workspaceKind ?? "project",
        workspaceBranch: input.workspaceBranch ?? null,
        workspaceBaseCommit: input.workspaceBaseCommit ?? null,
        workspaceTargetBranch: input.workspaceTargetBranch ?? null,
        runtimeSessionName: input.runtimeSessionName ?? null,
        credentialMode: input.credentialMode ?? "host_environment",
        apiKeyId: input.apiKeyId ?? null
      })
      .returning(sessionColumns)
      .get();
    // The provisioning guard above authorizes insertion. Public reads deliberately
    // hide provisioning workspaces, so enrich the inserted row without re-reading it.
    const project = this.drizzle.select({ name: projects.name }).from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.userId, this.userId)))
      .get();
    return { ...result, projectName: project?.name ?? null } as Session;
  }

  list(): Session[] {
    return this.drizzle
      .select({ session: sessionColumns, projectName: projects.name })
      .from(sessions)
      .leftJoin(projects, eq(sessions.projectId, projects.id))
      .where(eq(sessions.userId, this.userId))
      .orderBy(asc(sessions.createdAt), sql`sessions.rowid`, asc(sessions.id))
      .all()
      .map((row) => ({ ...row.session, projectName: row.projectName }) as Session)
      .filter(session => canUseProjectPath(this.db,this.userId,session.workingDir));
  }

  listByProject(projectId: string): Session[] {
    return this.drizzle
      .select({ session: sessionColumns, projectName: projects.name })
      .from(sessions)
      .leftJoin(projects, eq(sessions.projectId, projects.id))
      .where(and(eq(sessions.userId, this.userId), eq(sessions.projectId, projectId)))
      .orderBy(asc(sessions.createdAt), sql`sessions.rowid`, asc(sessions.id))
      .all()
      .map((row) => ({ ...row.session, projectName: row.projectName }) as Session)
      .filter(session => canUseProjectPath(this.db,this.userId,session.workingDir));
  }

  listByIds(projectId: string, ids: string[]): Session[] {
    if (ids.length === 0) return [];
    return this.drizzle
      .select({ session: sessionColumns, projectName: projects.name })
      .from(sessions)
      .leftJoin(projects, eq(sessions.projectId, projects.id))
      .where(and(
        eq(sessions.userId, this.userId),
        eq(sessions.projectId, projectId),
        inArray(sessions.id, ids)
      ))
      .orderBy(asc(sessions.createdAt), sql`sessions.rowid`, asc(sessions.id))
      .all()
      .map((row) => ({ ...row.session, projectName: row.projectName }) as Session)
      .filter(session => canUseProjectPath(this.db,this.userId,session.workingDir));
  }

  getById(id: string): Session | undefined {
    const row = this.drizzle
      .select({ session: sessionColumns, projectName: projects.name })
      .from(sessions)
      .leftJoin(projects, eq(sessions.projectId, projects.id))
      .where(and(eq(sessions.id, id), eq(sessions.userId, this.userId)))
      .get();
    return row && canUseProjectPath(this.db,this.userId,row.session.workingDir) ? ({ ...row.session, projectName: row.projectName } as Session) : undefined;
  }

  updateStatus(id: string, status: string): Session | undefined {
    return this.drizzle
      .update(sessions)
      .set({ status })
      .where(and(eq(sessions.id, id), eq(sessions.userId, this.userId)))
      .returning(sessionColumns)
      .get() as Session | undefined;
  }

  update(id: string, input: Partial<{
    modelId: string | null;
    name: string;
    status: string;
    attachToken: string;
    runtimeSessionName: string | null;
    nativeSessionId: string | null;
    credentialMode: SessionCredentialMode;
    apiKeyId: string | null;
    lastPrompt: string | null;
    lastActive: Date | null;
    errorMessage: string | null;
  }>): Session | undefined {
    const updateData: Record<string, unknown> = {};
    if (input.modelId !== undefined) updateData.modelId = input.modelId;
    if (input.name !== undefined) updateData.name = input.name;
    if (input.status !== undefined) updateData.status = input.status;
    if (input.attachToken !== undefined) updateData.attachToken = input.attachToken;
    if (input.runtimeSessionName !== undefined) updateData.runtimeSessionName = input.runtimeSessionName;
    if (input.nativeSessionId !== undefined) updateData.nativeSessionId = input.nativeSessionId;
    if (input.credentialMode !== undefined) updateData.credentialMode = input.credentialMode;
    if (input.apiKeyId !== undefined) updateData.apiKeyId = input.apiKeyId;
    if (input.lastPrompt !== undefined) updateData.lastPrompt = input.lastPrompt;
    if (input.lastActive !== undefined) updateData.lastActive = input.lastActive;
    if (input.errorMessage !== undefined) updateData.errorMessage = input.errorMessage;

    this.drizzle
      .update(sessions)
      .set(updateData)
      .where(and(eq(sessions.id, id), eq(sessions.userId, this.userId)))
      .run();
    // create/update only return the bare session row (no project JOIN),
    // but every read path (list/getById) enriches it with `projectName` for
    // tab grouping. Re-fetch through getById so callers (POST /sessions,
    // session.start) return the same shape the board does — otherwise the
    // web client's sessionToTab loses the project group and the new tab lands
    // in an anonymous bucket instead of under its project.
    return this.getById(id);
  }

  delete(id: string): void {
    assertRuntimeDeletionConfirmed(this.db,this.userId,"session",id);
    if (hasDeliveryHistory(this.db,"session",id)) throw new Error("DELIVERY_HISTORY_REQUIRES_ARCHIVE");
    this.drizzle
      .delete(sessions)
      .where(and(eq(sessions.id, id), eq(sessions.userId, this.userId)))
      .run();
  }

  upsert(record: Session): Session {
    const existing = this.drizzle
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, record.id), eq(sessions.userId, this.userId)))
      .get();

    if (existing) {
      return this.drizzle
        .update(sessions)
        .set({
          projectId: record.projectId,
          name: record.name,
          aiTool: record.aiTool,
          modelId: record.modelId ?? null,
          status: record.status,
          attachToken: record.attachToken,
          runtimeSessionName: record.runtimeSessionName ?? null,
          workingDir: record.workingDir,
          workspaceKind: record.workspaceKind ?? "project",
          workspaceBranch: record.workspaceBranch ?? null,
          workspaceBaseCommit: record.workspaceBaseCommit ?? null,
          workspaceTargetBranch: record.workspaceTargetBranch ?? null,
          credentialMode: record.credentialMode,
          apiKeyId: record.apiKeyId ?? null,
          lastPrompt: record.lastPrompt ?? null,
          lastActive: record.lastActive ?? null,
          errorMessage: record.errorMessage ?? null,
          updatedAt: record.updatedAt
        })
        .where(and(eq(sessions.id, record.id), eq(sessions.userId, this.userId)))
        .returning(sessionColumns)
        .get() as Session;
    }

    return this.drizzle
      .insert(sessions)
      .values({
        id: record.id,
        userId: this.userId,
        projectId: record.projectId,
        name: record.name,
        aiTool: record.aiTool,
        modelId: record.modelId ?? null,
        status: record.status,
        attachToken: record.attachToken,
        runtimeSessionName: record.runtimeSessionName ?? null,
        workingDir: record.workingDir,
        workspaceKind: record.workspaceKind ?? "project",
        workspaceBranch: record.workspaceBranch ?? null,
        workspaceBaseCommit: record.workspaceBaseCommit ?? null,
        workspaceTargetBranch: record.workspaceTargetBranch ?? null,
        credentialMode: record.credentialMode,
        apiKeyId: record.apiKeyId ?? null,
        lastPrompt: record.lastPrompt ?? null,
        lastActive: record.lastActive ?? null,
        errorMessage: record.errorMessage ?? null,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt
      })
      .returning(sessionColumns)
      .get() as Session;
  }
}
