import { randomUUID } from "node:crypto";
import fs from "node:fs";

import { AuditLogRepository } from "../db/repositories/audit-log-repository.js";
import { ProjectRepository } from "../db/repositories/project-repository.js";
import { SessionRepository, type Session } from "../db/repositories/session-repository.js";
import type { Database } from "../db/types.js";
import type { CommandRunner } from "../lib/dependency-check.js";
import type { AdapterId } from "./adapter-discovery.js";
import { recordActivity } from "./activity-events.js";
import { getAdapterLaunchStatus } from "./adapter-discovery.js";
import { readGitHeadCommit } from "./collaboration/git-workspaces.js";
import type { ForgeBadgerEventBus } from "./event-bus.js";
import { getProjectGitChanges } from "./project-git.js";
import { GOAL_MANAGED_PATHS } from "./agent/goal-workspace.js";
import { PROGRAMMATIC_SUBMIT_ADAPTERS } from "./programmatic-terminal-submit.js";
import { createLaunchPlan, normalizeAdapter, prepareAdapterLaunchExtras } from "./session-launch-plan.js";
import type { InMemorySessionManager } from "./session-manager.js";
import {
  cleanupSessionWorktree,
  inspectProjectWorkspace,
  mergeSessionWorktree,
  provisionSessionWorktree,
  SessionWorktreeError,
  type SessionWorktreeMergeResult,
} from "./session-worktrees.js";

export type RacePromptDispatchStatus = "none" | "queued" | "sent" | "manual" | "failed";

export interface SessionRaceContender {
  sessionId: string;
  sessionName: string;
  aiTool: AdapterId;
  branch: string;
  workingDir: string;
  status: string;
  promptDispatch: RacePromptDispatchStatus;
  changedFilesCount: number;
  changedFiles: string[];
}

export interface SessionRaceView {
  raceId: string;
  projectId: string;
  projectName: string;
  baseCommit: string;
  prompt?: string;
  status: "active" | "adopted";
  winnerSessionId: string | null;
  createdAt: number;
  contenders: SessionRaceContender[];
}

interface StoredRaceContender {
  sessionId: string;
  aiTool: AdapterId;
  branch: string;
  workingDir: string;
  promptDispatch: RacePromptDispatchStatus;
}

interface StoredRace {
  raceId: string;
  userId: string;
  projectId: string;
  projectName: string;
  baseCommit: string;
  prompt?: string;
  status: "active" | "adopted";
  winnerSessionId: string | null;
  createdAt: number;
  contenders: StoredRaceContender[];
}

export class SessionRaceError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "SessionRaceError";
  }
}

export interface SessionRaceManagerOptions {
  db: Database;
  sessionManager: InMemorySessionManager;
  eventBus?: ForgeBadgerEventBus | undefined;
  adapterCommandRunner?: CommandRunner | undefined;
}

export class SessionRaceManager {
  private readonly db: Database;
  private readonly sessionManager: InMemorySessionManager;
  private readonly eventBus: ForgeBadgerEventBus | undefined;
  private readonly adapterCommandRunner: CommandRunner | undefined;
  private readonly races = new Map<string, StoredRace>();

  constructor(options: SessionRaceManagerOptions) {
    this.db = options.db;
    this.sessionManager = options.sessionManager;
    this.eventBus = options.eventBus;
    this.adapterCommandRunner = options.adapterCommandRunner;
  }

  async startRace(
    userId: string,
    input: {
      projectId: string;
      aiTools: string[];
      prompt?: string | undefined;
      runSetup?: boolean | undefined;
    },
  ): Promise<SessionRaceView> {
    if (input.aiTools.length < 2 || input.aiTools.length > 4) {
      throw new SessionRaceError(400, "RACE_INVALID_CONTENDER_COUNT", "Race mode requires between 2 and 4 CLI contenders");
    }

    const adapters: AdapterId[] = [];
    for (const rawTool of input.aiTools) {
      const adapter = normalizeAdapter(rawTool);
      if (!adapter) {
        throw new SessionRaceError(400, "RACE_UNSUPPORTED_ADAPTER", `Unsupported CLI adapter: ${rawTool}`);
      }
      adapters.push(adapter);
    }

    const project = new ProjectRepository(this.db, userId).getById(input.projectId);
    if (!project) {
      throw new SessionRaceError(404, "PROJECT_NOT_FOUND", "Project not found");
    }

    const inspection = inspectProjectWorkspace(this.db, userId, project);
    if (!inspection.worktreeSupported) {
      throw new SessionRaceError(
        409,
        "RACE_WORKTREE_UNSUPPORTED",
        inspection.unsupportedReason ?? "Race mode requires a personal Git repository",
      );
    }

    for (const adapter of new Set(adapters)) {
      const status = await getAdapterLaunchStatus(
        adapter,
        this.adapterCommandRunner,
        this.sessionManager.terminalBackendHealth(),
      );
      if (!status.launchEnabled) {
        throw new SessionRaceError(
          409,
          "RACE_ADAPTER_UNAVAILABLE",
          `${status.label} is not available for launch`,
          { adapter: status.id, error: status.error },
        );
      }
    }

    const sourcePath = fs.realpathSync(project.path);
    const { commit: baseCommit } = await readGitHeadCommit(sourcePath);

    const sessionRepo = new SessionRepository(this.db, userId);
    const createdRecords: Array<{ session: Session; contender: StoredRaceContender }> = [];

    try {
      for (let idx = 0; idx < adapters.length; idx += 1) {
        const adapter = adapters[idx]!;
        const sessionId = randomUUID();
        const wt = await provisionSessionWorktree(this.db, userId, project, sessionId, {
          ...(input.runSetup !== undefined ? { runSetup: input.runSetup } : {}),
          baseCommit,
        });
        const displayName = `${project.name} · Race #${idx + 1} (${adapter})`;
        const dbSession = sessionRepo.create({
          id: sessionId,
          projectId: project.id,
          name: displayName,
          aiTool: adapter,
          workingDir: wt.path,
          workspaceKind: "worktree",
          workspaceBranch: wt.branch,
          workspaceBaseCommit: wt.baseCommit,
          workspaceTargetBranch: wt.targetBranch,
          credentialMode: "host_environment",
        });

        const pluginDirs = await prepareAdapterLaunchExtras(this.db, userId, adapter, wt.path);
        const launchPlan = createLaunchPlan({
          adapter,
          projectRoot: wt.path,
          sessionId: dbSession.id,
          ...(pluginDirs.length > 0 ? { pluginDirs } : {}),
        });
        const attachToken = randomUUID();
        sessionRepo.update(dbSession.id, { attachToken });

        const runtime = await this.sessionManager.createSession({
          userId,
          sessionId: dbSession.id,
          launchPlan,
          attachToken,
        });

        const updated = sessionRepo.update(dbSession.id, {
          status: "running",
          attachToken: runtime.attachToken,
          runtimeSessionName: runtime.runtimeSessionName,
          lastActive: new Date(),
        }) ?? dbSession;

        const trimmedPrompt = input.prompt?.trim();
        let promptDispatch: RacePromptDispatchStatus = "none";
        if (trimmedPrompt) {
          promptDispatch = (PROGRAMMATIC_SUBMIT_ADAPTERS as readonly string[]).includes(adapter)
            ? "queued"
            : "manual";
        }

        createdRecords.push({
          session: updated,
          contender: {
            sessionId: updated.id,
            aiTool: adapter,
            branch: wt.branch,
            workingDir: wt.path,
            promptDispatch,
          },
        });
      }
    } catch (error) {
      for (const item of createdRecords) {
        await this.sessionManager.stopSession(item.session.id).catch(() => undefined);
        await cleanupSessionWorktree(item.session, project, { force: true }).catch(() => undefined);
        sessionRepo.delete(item.session.id);
      }
      if (error instanceof SessionWorktreeError) {
        throw new SessionRaceError(error.httpStatus, error.code, error.message);
      }
      throw error;
    }

    const raceId = randomUUID();
    const trimmedPrompt = input.prompt?.trim();
    const race: StoredRace = {
      raceId,
      userId,
      projectId: project.id,
      projectName: project.name,
      baseCommit,
      ...(trimmedPrompt ? { prompt: trimmedPrompt } : {}),
      status: "active",
      winnerSessionId: null,
      createdAt: Date.now(),
      contenders: createdRecords.map((item) => item.contender),
    };
    this.races.set(raceId, race);

    for (const item of createdRecords) {
      recordActivity({
        db: this.db,
        eventBus: this.eventBus,
        userId,
        sessionId: item.session.id,
        projectId: project.id,
        type: "session_created",
        status: "info",
        message: `Race contender ${item.session.name} created`,
      });
      this.eventBus?.emitEvent({
        type: "session_created",
        userId,
        sessionId: item.session.id,
        projectId: project.id,
        name: item.session.name,
      });
      this.eventBus?.emitEvent({
        type: "session_status_changed",
        userId,
        sessionId: item.session.id,
        oldStatus: "idle",
        newStatus: "running",
      });

      if (trimmedPrompt && item.contender.promptDispatch === "queued") {
        void this.sessionManager
          .submitProgrammaticTask(item.session.id, {
            adapter: item.contender.aiTool,
            message: trimmedPrompt,
          })
          .then(
            () => {
              item.contender.promptDispatch = "sent";
            },
            () => {
              item.contender.promptDispatch = "failed";
            },
          );
      }
    }

    return this.buildRaceView(userId, race);
  }

  async listRaces(userId: string): Promise<SessionRaceView[]> {
    const owned = Array.from(this.races.values())
      .filter((race) => race.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt);
    return Promise.all(owned.map((race) => this.buildRaceView(userId, race)));
  }

  async getRace(userId: string, raceId: string): Promise<SessionRaceView> {
    const race = this.requireRace(userId, raceId);
    return this.buildRaceView(userId, race);
  }

  async adoptWinner(
    userId: string,
    raceId: string,
    input: {
      winnerSessionId: string;
      commitMessage?: string | undefined;
      cleanupLosers?: boolean | undefined;
    },
  ): Promise<{
    race: SessionRaceView;
    merge: SessionWorktreeMergeResult;
    cleanedUpSessionIds: string[];
  }> {
    const race = this.requireRace(userId, raceId);
    const contender = race.contenders.find((item) => item.sessionId === input.winnerSessionId);
    if (!contender) {
      throw new SessionRaceError(404, "RACE_CONTENDER_NOT_FOUND", "Winner session is not part of this race");
    }

    const project = new ProjectRepository(this.db, userId).getById(race.projectId);
    if (!project) {
      throw new SessionRaceError(404, "PROJECT_NOT_FOUND", "Project not found");
    }

    const sessionRepo = new SessionRepository(this.db, userId);
    const winnerSession = sessionRepo.getById(contender.sessionId);
    if (!winnerSession) {
      throw new SessionRaceError(404, "SESSION_NOT_FOUND", "Winner session no longer exists");
    }

    let merge: SessionWorktreeMergeResult;
    try {
      merge = await mergeSessionWorktree(winnerSession, project, {
        ...(input.commitMessage ? { commitMessage: input.commitMessage } : {}),
      });
    } catch (error) {
      if (error instanceof SessionWorktreeError) {
        throw new SessionRaceError(error.httpStatus, error.code, error.message);
      }
      throw error;
    }

    const cleanedUpSessionIds: string[] = [];
    if (input.cleanupLosers !== false) {
      for (const other of race.contenders) {
        if (other.sessionId === contender.sessionId) continue;
        const loserSession = sessionRepo.getById(other.sessionId);
        if (!loserSession) continue;
        await this.sessionManager.stopSession(loserSession.id).catch(() => undefined);
        await cleanupSessionWorktree(loserSession, project, { force: true }).catch(() => undefined);
        sessionRepo.update(loserSession.id, { status: "stopped" });
        cleanedUpSessionIds.push(loserSession.id);
      }
    }

    race.status = "adopted";
    race.winnerSessionId = contender.sessionId;

    new AuditLogRepository(this.db, userId).create({
      action: "session.race.adopt",
      resourceType: "session",
      resourceId: contender.sessionId,
      details: {
        raceId: race.raceId,
        winnerSessionId: contender.sessionId,
        cleanedUpSessionIds,
        commit: merge.commit,
      },
    });

    const view = await this.buildRaceView(userId, race);
    return { race: view, merge, cleanedUpSessionIds };
  }

  private requireRace(userId: string, raceId: string): StoredRace {
    const race = this.races.get(raceId);
    if (!race || race.userId !== userId) {
      throw new SessionRaceError(404, "RACE_NOT_FOUND", "Session race not found");
    }
    return race;
  }

  private async buildRaceView(userId: string, race: StoredRace): Promise<SessionRaceView> {
    const sessionRepo = new SessionRepository(this.db, userId);
    const contenders = await Promise.all(
      race.contenders.map(async (contender): Promise<SessionRaceContender> => {
        const session = sessionRepo.getById(contender.sessionId);
        const workingDir = session?.workingDir ?? contender.workingDir;
        let changedFiles: string[] = [];
        if (fs.existsSync(workingDir)) {
          try {
            const gitSummary = await getProjectGitChanges(workingDir);
            const managed = new Set(GOAL_MANAGED_PATHS);
            changedFiles = gitSummary.changed
              .filter((item) => !managed.has(item.path))
              .slice(0, 20)
              .map((item) => item.path);
          } catch {
            changedFiles = [];
          }
        }
        return {
          sessionId: contender.sessionId,
          sessionName: session?.name ?? `${race.projectName} (${contender.aiTool})`,
          aiTool: contender.aiTool,
          branch: session?.workspaceBranch ?? contender.branch,
          workingDir,
          status: session?.status ?? "stopped",
          promptDispatch: contender.promptDispatch,
          changedFilesCount: changedFiles.length,
          changedFiles,
        };
      }),
    );

    return {
      raceId: race.raceId,
      projectId: race.projectId,
      projectName: race.projectName,
      baseCommit: race.baseCommit,
      ...(race.prompt ? { prompt: race.prompt } : {}),
      status: race.status,
      winnerSessionId: race.winnerSessionId,
      createdAt: race.createdAt,
      contenders,
    };
  }
}
