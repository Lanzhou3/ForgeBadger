import { adapterIds } from "../lib/adapter-ids.js";
import { hasDeliveryHistory } from '../db/repositories/managed-project-access.js';
import { PlatformActions } from "../services/platform-commands/actions.js";
import { createPlatformCommands } from "../services/platform-commands/catalog.js";
import { Router, type Request, type Response } from "express";
import { CliObservationRepository } from '../db/repositories/cli-observation-repository.js';
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { z } from "zod";

import { authenticate, type AuthenticatedRequest } from "../auth/middleware.js";
import { createClaudeLaunchPlan, type LaunchPlan } from "../adapters/claude.js";
import { getAdapterLaunchStatus } from "../services/adapter-discovery.js";
import type { CommandRunner } from "../lib/dependency-check.js";
import { validateProjectRoot } from "../lib/safe-resolve.js";
import { AuditLogRepository } from "../db/repositories/audit-log-repository.js";
import { ProjectRepository } from "../db/repositories/project-repository.js";
import { SessionRepository, type Session } from "../db/repositories/session-repository.js";
import type { Database } from "../db/types.js";
import type { InMemorySessionManager } from "../services/session-manager.js";
import {
  createFallbackLaunchPlan,
  SessionConflictError
} from "../services/session-manager.js";
import type { ForgeBadgerEventBus } from "../services/event-bus.js";
import type { RuntimeAuthorizationInvalidator } from "../services/runtime-authorization-invalidation.js";
import { recordActivity } from "../services/activity-events.js";
import { buildSessionBoard } from "../services/session-board.js";
import {
  commitProjectGitChanges,
  discardProjectGitFile,
  getProjectGitChangesCached,
  getProjectGitFileDiff,
  ProjectGitError,
  stageProjectGitFiles,
  unstageProjectGitFiles
} from "../services/project-git.js";
import {
  cleanupSessionWorktree,
  mergeSessionWorktree,
  provisionSessionWorktree,
  pushSessionWorktree,
  SessionWorktreeError,
  type ProvisionedSessionWorktree
} from "../services/session-worktrees.js";
import {
  createSessionCheckpoint,
  listSessionCheckpoints,
  restoreSessionCheckpoint,
  SessionCheckpointError
} from "../services/session-checkpoints.js";
import {
  formatReviewFeedbackMarkdown,
  reviewFeedbackInputSchema
} from "../services/session-review-feedback.js";
import { SessionRaceError, SessionRaceManager } from "../services/session-race.js";
import {
  PROGRAMMATIC_SUBMIT_ADAPTERS,
  PROGRAMMATIC_SUBMIT_INDETERMINATE,
  PROGRAMMATIC_SUBMIT_NATIVE_APPROVAL_REQUIRED,
  PROGRAMMATIC_SUBMIT_NOT_READY
} from "../services/programmatic-terminal-submit.js";
import { readWorkspaceConfig } from "../services/workspace-config.js";
import {
  createLaunchPlan,
  createTerminalLaunchPlan,
  checkTerminalShell,
  resolveAvailableTerminalShell,
  normalizeAdapter,
  normalizeSessionKind,
  prepareAdapterLaunchExtras,
  TERMINAL_SHELLS,
  type TerminalShell
} from "../services/session-launch-plan.js";
export {
  createLaunchPlan,
  normalizeAdapter,
  prepareAdapterLaunchExtras
};
export type { LaunchPlanInput } from "../services/session-launch-plan.js";

const terminalShellSchema = z.enum(TERMINAL_SHELLS).optional();

const createSessionSchema = z.object({
  projectId: z.string().min(1),
  aiTool: z.enum([...adapterIds, "terminal"]).optional(),
  shell: terminalShellSchema,
  workspaceMode: z.enum(["project", "worktree"]).optional().default("project"),
  runSetup: z.boolean().optional().default(false)
}).strict();

const sessionGitDiffQuerySchema = z.object({
  path: z.string().min(1).max(512),
  untracked: z.enum(["0", "1"]).optional()
}).strict();

const sessionGitStageSchema = z.object({
  paths: z.array(z.string().min(1).max(512)).max(200).optional(),
  all: z.boolean().optional()
}).strict().refine((value) => value.all === true || (value.paths && value.paths.length > 0), {
  message: "Either all=true or non-empty paths is required"
});

const sessionGitCommitSchema = z.object({
  message: z.string().trim().min(1).max(4000)
}).strict();

const sessionGitDiscardSchema = z.object({
  path: z.string().min(1).max(512),
  untracked: z.boolean().optional().default(false)
}).strict();

const sessionWorktreeMergeSchema = z.object({
  commitMessage: z.string().trim().min(1).max(4000).optional()
}).strict();

const sessionWorktreeCleanupSchema = z.object({
  force: z.boolean().optional().default(false)
}).strict();

const sessionWorktreePushSchema = z.object({
  remote: z.string().trim().min(1).max(64).optional(),
  commitPending: z.boolean().optional().default(true),
  commitMessage: z.string().trim().min(1).max(4000).optional()
}).strict();

const sessionCheckpointCreateSchema = z.object({
  label: z.string().trim().min(1).max(160).optional()
}).strict();

const startSessionRaceSchema = z.object({
  projectId: z.string().min(1),
  aiTools: z.array(z.enum(adapterIds)).min(2).max(4),
  prompt: z.string().trim().max(8000).optional(),
  runSetup: z.boolean().optional().default(false)
}).strict();

const adoptSessionRaceSchema = z.object({
  winnerSessionId: z.string().min(1),
  commitMessage: z.string().trim().min(1).max(200).optional(),
  cleanupLosers: z.boolean().optional().default(true)
}).strict();

function sessionGitErrorStatus(code: ProjectGitError["code"]): number {
  switch (code) {
    case "GIT_BRANCH_NOT_FOUND":
      return 404;
    case "GIT_WORKING_TREE_DIRTY":
    case "GIT_BRANCH_EXISTS":
    case "GIT_NOTHING_STAGED":
      return 409;
    default:
      return 400;
  }
}

const listSessionsQuerySchema = z.object({
  projectId: z.string().min(1).optional()
});

const sessionOutputQuerySchema = z.object({
  maxLines: z.coerce.number().int().min(1).max(10000).default(2000)
});

const updateLastPromptSchema = z.object({
  prompt: z.string()
}).strict();

const LAST_PROMPT_MAX_LENGTH = 500;

export function createSessionRoutes(
  db: Database,
  masterKey: string,
  sessionManager: InMemorySessionManager,
  runtimeAuthorizationInvalidator: RuntimeAuthorizationInvalidator,
  eventBus?: ForgeBadgerEventBus,
  adapterCommandRunner?: CommandRunner
): Router {
  const router = Router();
  router.use(authenticate);
  const raceManager = new SessionRaceManager({
    db,
    sessionManager,
    eventBus,
    adapterCommandRunner
  });

  // Snapshot repairs missed events after navigation or event-stream reconnect.
  // This is observational runtime state; no prompts or terminal history are stored.
  router.get("/work-state", (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const snapshotAt = Date.now();
    const states = new SessionRepository(db, userId).list().map(session => {
      const tracked = eventBus?.getSessionWorkState(userId, session.id);
      return session.status === "running"
        ? tracked ?? { sessionId: session.id, state: "unknown" as const, updatedAt: snapshotAt }
        : { sessionId: session.id, state: "idle" as const, updatedAt: snapshotAt };
    });
    res.json({ code: 0, data: { states, snapshotAt }, message: "" });
  });

  router.get("/", (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const parseResult = listSessionsQuerySchema.safeParse(req.query ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid session query" });
      return;
    }
    const repo = new SessionRepository(db, userId);
    const sessions = (parseResult.data.projectId
      ? repo.listByProject(parseResult.data.projectId)
      : repo.list()
    ).map((session) => toSessionPayload(session));
    res.json({
      code: 0,
      data: { sessions },
      message: ""
    });
  });

  router.get("/board", (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const board = buildSessionBoard(db, userId);
    res.json({
      code: 0,
      data: { board: { ...board, sessions: board.sessions.map((session) => toSessionPayload(session)) } },
      message: ""
    });
  });

  router.post("/", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const parseResult = createSessionSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }

    const { projectId, aiTool, shell, workspaceMode, runSetup } = parseResult.data;
    const projectRepo = new ProjectRepository(db, userId);
    const project = projectRepo.getById(projectId);
    if (!project) {
      res.status(404).json({ code: 1, message: "Project not found" });
      return;
    }

    const resolvedKind = aiTool ?? project.aiTool;
    if (!resolvedKind) {
      res.status(400).json({
        code: 1,
        message: "Runtime CLI selection is required for CLI-agnostic projects"
      });
      return;
    }
    const kind = normalizeSessionKind(resolvedKind);
    if (!kind) {
      res.status(400).json({ code: 1, message: "Unsupported project adapter" });
      return;
    }
    const isTerminal = kind === "terminal";

    let chosenShell = shell;
    if (isTerminal) {
      try {
        chosenShell = shell ?? await resolveAvailableTerminalShell(undefined, undefined, adapterCommandRunner);
      } catch (error) {
        res.status(409).json({ code: 1, message: error instanceof Error ? error.message : "No supported shell is installed" });
        return;
      }
      const shellStatus = await checkTerminalShell(chosenShell, undefined, undefined, adapterCommandRunner);
      if (!shellStatus.available) {
        res.status(409).json({
          code: 1,
          message: `${chosenShell} is not available for launch`,
          details: { shell: chosenShell, command: shellStatus.command, error: shellStatus.error }
        });
        return;
      }
    } else {
      const adapter = kind;
      const launchStatus = await getAdapterLaunchStatus(adapter, adapterCommandRunner, sessionManager.terminalBackendHealth());
      if (!launchStatus.launchEnabled) {
        res.status(409).json({
          code: 1,
          message: `${launchStatus.label} is not available for launch`,
          details: {
            adapter: launchStatus.id,
            command: launchStatus.command,
            status: launchStatus.status,
            error: launchStatus.error
          }
        });
        return;
      }
    }

    const sessionId = randomUUID();
    let provisionedWorktree: ProvisionedSessionWorktree | undefined;
    if (workspaceMode === "worktree") {
      try {
        provisionedWorktree = await provisionSessionWorktree(db, userId, project, sessionId, { runSetup });
      } catch (error) {
        if (error instanceof SessionWorktreeError) {
          res.status(error.httpStatus).json({
            code: 1,
            message: error.message,
            details: { code: error.code }
          });
          return;
        }
        res.status(409).json({
          code: 1,
          message: error instanceof Error ? error.message : "Failed to provision session worktree"
        });
        return;
      }
    }

    const effectiveWorkingDir = provisionedWorktree ? provisionedWorktree.path : project.path;
    const sessionRepo = new SessionRepository(db, userId);
    let dbSession: Session;
    try {
      dbSession = sessionRepo.create({
        id: sessionId,
        projectId: project.id,
        name: project.name,
        aiTool: kind,
        workingDir: effectiveWorkingDir,
        workspaceKind: provisionedWorktree ? "worktree" : "project",
        workspaceBranch: provisionedWorktree?.branch ?? null,
        workspaceBaseCommit: provisionedWorktree?.baseCommit ?? null,
        workspaceTargetBranch: provisionedWorktree?.targetBranch ?? null,
        credentialMode: "host_environment"
      });
    } catch (error) {
      if (provisionedWorktree) {
        await cleanupSessionWorktree(
          {
            id: sessionId,
            userId,
            projectId: project.id,
            name: project.name,
            aiTool: kind,
            modelId: null,
            status: "idle",
            attachToken: "",
            runtimeSessionName: null,
            nativeSessionId: null,
            workingDir: provisionedWorktree.path,
            workspaceKind: "worktree",
            workspaceBranch: provisionedWorktree.branch,
            workspaceBaseCommit: provisionedWorktree.baseCommit,
            workspaceTargetBranch: provisionedWorktree.targetBranch,
            credentialMode: "host_environment",
            apiKeyId: null,
            lastPrompt: null,
            lastActive: null,
            errorMessage: null,
            createdAt: new Date(),
            updatedAt: new Date()
          },
          project,
          { force: true }
        ).catch(() => undefined);
      }
      res.status(409).json({
        code: 1,
        message: error instanceof Error ? error.message : "Failed to create session record"
      });
      return;
    }
    recordSessionActivity(db, eventBus, userId, dbSession, "session_created", "info", `Session ${dbSession.name} created`);

    eventBus?.emitEvent({
      type: "session_created",
      userId,
      sessionId: dbSession.id,
      projectId: project.id,
      name: dbSession.name
    });

    try {
      let launchPlan: LaunchPlan;
      if (isTerminal) {
        launchPlan = createTerminalLaunchPlan({
          projectRoot: effectiveWorkingDir,
          sessionId: dbSession.id,
          ...(chosenShell ? { shell: chosenShell } : {})
        });
      } else {
        const adapter = kind;
        const pluginDirs = await prepareAdapterLaunchExtras(db, userId, adapter, effectiveWorkingDir);
        launchPlan = createLaunchPlan({
          adapter,
          projectRoot: effectiveWorkingDir,
          sessionId: dbSession.id,
          ...(pluginDirs.length > 0 ? { pluginDirs } : {})
        });
      }
      const attachToken = randomUUID();
      sessionRepo.update(dbSession.id, { attachToken });

      const session = await sessionManager.createSession({
        userId,
        sessionId: dbSession.id,
        launchPlan,
        attachToken
      });

      const oldStatus = dbSession.status;
      const updated = sessionRepo.update(dbSession.id, {
        status: "running",
        attachToken: session.attachToken,
        runtimeSessionName: session.runtimeSessionName,
        lastActive: new Date()
      });
      recordSessionActivity(db, eventBus, userId, updated ?? dbSession, "session_started", "success", `Session ${dbSession.name} started`);

      eventBus?.emitEvent({
        type: "session_status_changed",
        userId,
        sessionId: dbSession.id,
        oldStatus,
        newStatus: "running"
      });

      res.status(201).json({
        code: 0,
        data: {
          session: toSessionPayload(updated ?? dbSession),
          ...(provisionedWorktree
            ? {
                worktreeSetup: {
                  linkedPaths: provisionedWorktree.linkedPaths,
                  copiedPaths: provisionedWorktree.copiedPaths,
                  previewUrl: provisionedWorktree.previewUrl ?? null,
                  warnings: provisionedWorktree.warnings
                }
              }
            : {})
        },
        message: ""
      });
    } catch (error) {
      const oldStatus = dbSession.status;
      sessionRepo.update(dbSession.id, {
        status: "error",
        attachToken: "",
        errorMessage: error instanceof Error ? error.message : String(error)
      });
      recordSessionActivity(
        db,
        eventBus,
        userId,
        dbSession,
        "session_error",
        "error",
        error instanceof Error ? error.message : "Failed to create session"
      );
      eventBus?.emitEvent({
        type: "session_status_changed",
        userId,
        sessionId: dbSession.id,
        oldStatus,
        newStatus: "error"
      });
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Failed to create session"
      });
    }
  });

  // Shell availability probe for the launch dialog (auto-select an installed
  // default shell, grey out the rest). Must be registered before "/:id".
  router.get("/shells", async (_req, res) => {
    const shells = await Promise.all(
      TERMINAL_SHELLS.map(async (shell) => {
        const status = await checkTerminalShell(shell, undefined, undefined, adapterCommandRunner);
        return {
          shell,
          available: status.available,
          command: status.command
        };
      })
    );
    res.json({ code: 0, data: { platform: process.platform, shells }, message: "" });
  });

  // Race mode routes (must be registered before "/:id").
  router.get("/races", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const races = await raceManager.listRaces(userId);
    res.json({ code: 0, data: { races }, message: "" });
  });

  router.post("/race", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const parsed = startSessionRaceSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ code: 1, message: "Invalid race launch payload" });
      return;
    }
    try {
      const race = await raceManager.startRace(userId, parsed.data);
      res.status(201).json({ code: 0, data: { race }, message: "" });
    } catch (error) {
      if (error instanceof SessionRaceError) {
        res.status(error.httpStatus).json({
          code: 1,
          message: error.message,
          details: { code: error.code, ...(error.details ?? {}) }
        });
        return;
      }
      res.status(409).json({
        code: 1,
        message: error instanceof Error ? error.message : "Failed to start race"
      });
    }
  });

  router.get("/races/:raceId", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    try {
      const race = await raceManager.getRace(userId, req.params.raceId);
      res.json({ code: 0, data: { race }, message: "" });
    } catch (error) {
      if (error instanceof SessionRaceError) {
        res.status(error.httpStatus).json({ code: 1, message: error.message, details: { code: error.code } });
        return;
      }
      res.status(500).json({ code: 1, message: "Failed to inspect race" });
    }
  });

  router.post("/races/:raceId/adopt", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const parsed = adoptSessionRaceSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ code: 1, message: "Invalid race adoption payload" });
      return;
    }
    try {
      const result = await raceManager.adoptWinner(userId, req.params.raceId, parsed.data);
      res.json({ code: 0, data: result, message: "" });
    } catch (error) {
      if (error instanceof SessionRaceError) {
        res.status(error.httpStatus).json({ code: 1, message: error.message, details: { code: error.code } });
        return;
      }
      res.status(409).json({
        code: 1,
        message: error instanceof Error ? error.message : "Failed to adopt race winner"
      });
    }
  });

  router.get("/:id/summary", (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) { res.status(404).json({ code: 1, message: 'Session not found' }); return; }
    const records = new CliObservationRepository(db, userId);
    res.json({ code: 0, data: {
      summary: records.current(session.id, session.attachToken) ?? null,
      latestResult: records.latestResult(session.id) ?? null,
      workState: eventBus?.getSessionWorkState(userId, session.id)?.state ?? 'unknown',
    }, message: '' });
  });

  router.get("/:id", (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const repo = new SessionRepository(db, userId);
    const session = repo.getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    res.json({
      code: 0,
      data: { session: toSessionPayload(session) },
      message: ""
    });
  });

  router.put("/:id/last-prompt", (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const parseResult = updateLastPromptSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid last prompt payload" });
      return;
    }
    const prompt = parseResult.data.prompt.trim();
    if (prompt.length === 0) {
      res.status(400).json({ code: 1, message: "Prompt must not be empty" });
      return;
    }

    const repo = new SessionRepository(db, userId);
    const session = repo.getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    const lastPrompt = prompt.slice(0, LAST_PROMPT_MAX_LENGTH);
    const updated = repo.update(req.params.id, { lastPrompt }) ?? { ...session, lastPrompt };
    res.json({
      code: 0,
      data: { session: toSessionPayload(updated) },
      message: ""
    });
  });

  /**
   * Read-only tail of the session's buffered terminal output (raw pty stream
   * including ANSI escapes). The buffer is in-memory only and accumulates while
   * a browser terminal is attached; it is cleared on Gateway restart and is
   * NOT populated for detached/never-attached sessions (returns empty output).
   */
  router.get("/:id/output", (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const parseResult = sessionOutputQuerySchema.safeParse(req.query ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid maxLines" });
      return;
    }
    const repo = new SessionRepository(db, userId);
    const session = repo.getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    const ring = sessionManager.getSessionOutput(req.params.id);
    if (!ring) {
      res.json({
        code: 0,
        data: { output: "", truncated: false, lineCount: 0 },
        message: ""
      });
      return;
    }
    res.json({
      code: 0,
      data: ring.getTail(parseResult.data.maxLines),
      message: ""
    });
  });

  router.post("/:id/connect", (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const repo = new SessionRepository(db, userId);
    const session = repo.getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    if (session.status !== "running") {
      res.status(409).json({ code: 1, message: "Session is not connectable" });
      return;
    }

    const liveSession = sessionManager.getSession(session.id);
    // Prefer the live in-memory attach token (plaintext). The DB column now
    // holds the token encrypted at rest, so never surface it directly.
    const attachToken = liveSession?.attachToken ?? "";
    const runtimeSessionName = liveSession?.runtimeSessionName ?? session.runtimeSessionName ?? undefined;
    if (!attachToken || !runtimeSessionName) {
      res.status(409).json({ code: 1, message: "Session is not connectable" });
      return;
    }
    recordSessionActivity(db, eventBus, userId, session, "session_connected", "info", `Session ${session.name} connected`);

    res.json({
      code: 0,
      data: {
        session: toSessionPayload(
          session.runtimeSessionName === runtimeSessionName ? session : { ...session, runtimeSessionName: runtimeSessionName },
          attachToken
        )
      },
      message: ""
    });
  });

  router.get("/:id/writer", (req, res) => {
    const userId=(req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db,userId).getById(req.params.id);
    if(!session) return res.status(404).json({code:1,message:"Session not found"});
    let mode: "manual" | "automated" = "manual";
    if(sessionManager.getSession(req.params.id)) {
      try { sessionManager.assertManualInputAllowed(userId,req.params.id); }
      catch(error) { if(error instanceof Error&&error.message==="SESSION_WRITER_BUSY")mode="automated";else return res.status(409).json({code:1,message:error instanceof Error?error.message:"Writer unavailable"}); }
    }
    return res.json({ code: 0, data: { sessionId: req.params.id, mode }, message: "" });
  });

  for (const action of ["start", "stop", "takeover"] as const) {
    router.post(`/:id/${action}`, async (req, res) => {
      const userId = (req as unknown as AuthenticatedRequest).userId;
      if (!new SessionRepository(db, userId).getById(req.params.id)) {
        res.status(404).json({ code: 1, message: "Session not found" });
        return;
      }
      try {
        const actions = new PlatformActions({ db, userId, masterKey, sessionManager, eventBus, adapterCommandRunner }, createPlatformCommands());
        // session.start accepts an optional { resume: false } body that forces a
        // fresh conversation; every other action takes the bare session id.
        const commandInput = action === "start" && req.body && typeof req.body.resume === "boolean"
          ? { sessionId: req.params.id, resume: req.body.resume as boolean }
          : { sessionId: req.params.id };
        const result = await actions.executeOwner(`session.${action}`, commandInput, randomUUID());
        res.json({code:0,data:action === "takeover" ? result : {session:result},message:""});
      } catch(error) {
        const detail = error as Error & {httpStatus?:number;details?:unknown};
        const status = error instanceof SessionConflictError ? 409 : detail.httpStatus ?? 400;
        res.status(status).json({code:1,message:error instanceof Error ? error.message : "Session operation failed",
          ...(detail.details ? {details:detail.details} : {})});
      }
    });
  }

  const handleSessionGitMutation = <TInput>(
    schema: z.ZodType<TInput>,
    fallbackMessage: string,
    execute: (session: Session, input: TInput, userId: string) => Promise<Record<string, unknown>>
  ) => async (req: Request, res: Response) => {
    const parseResult = schema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id ?? "");
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    if (!existsSync(session.workingDir)) {
      res.status(409).json({
        code: 1,
        message: "Session working directory is missing from disk",
        details: { code: "SESSION_WORKTREE_MISSING" }
      });
      return;
    }
    try {
      const data = await execute(session, parseResult.data, userId);
      res.json({ code: 0, data: { sessionId: session.id, ...data }, message: "" });
    } catch (error) {
      if (error instanceof ProjectGitError) {
        res.status(sessionGitErrorStatus(error.code)).json({
          code: 1,
          message: error.message,
          ...(error.details ? { details: error.details } : {})
        });
        return;
      }
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : fallbackMessage
      });
    }
  };

  router.get("/:id/git/changes", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    if (!existsSync(session.workingDir)) {
      res.status(409).json({
        code: 1,
        message: "Session working directory is missing from disk",
        details: { code: "SESSION_WORKTREE_MISSING" }
      });
      return;
    }
    try {
      const git = await getProjectGitChangesCached(session.workingDir);
      const project = new ProjectRepository(db, userId).getById(session.projectId);
      const previewUrl = project ? readWorkspaceConfig(project.path).config?.previewUrl ?? null : null;
      res.json({
        code: 0,
        data: {
          sessionId: session.id,
          git,
          workspaceKind: session.workspaceKind,
          workspaceBranch: session.workspaceBranch,
          workspaceTargetBranch: session.workspaceTargetBranch,
          previewUrl
        },
        message: ""
      });
    } catch (error) {
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Git changes read failed"
      });
    }
  });

  router.get("/:id/git/diff", async (req, res) => {
    const parseResult = sessionGitDiffQuerySchema.safeParse(req.query ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    if (!existsSync(session.workingDir)) {
      res.status(409).json({
        code: 1,
        message: "Session working directory is missing from disk",
        details: { code: "SESSION_WORKTREE_MISSING" }
      });
      return;
    }
    try {
      const file = await getProjectGitFileDiff(session.workingDir, parseResult.data.path, {
        untracked: parseResult.data.untracked === "1"
      });
      res.json({
        code: 0,
        data: { sessionId: session.id, file },
        message: ""
      });
    } catch (error) {
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Git diff read failed"
      });
    }
  });

  router.post("/:id/git/stage", handleSessionGitMutation(
    sessionGitStageSchema,
    "Git stage failed",
    async (session, input) => ({ git: await stageProjectGitFiles(session.workingDir, input) })
  ));

  router.post("/:id/git/unstage", handleSessionGitMutation(
    sessionGitStageSchema,
    "Git unstage failed",
    async (session, input) => ({ git: await unstageProjectGitFiles(session.workingDir, input) })
  ));

  router.post("/:id/git/commit", handleSessionGitMutation(
    sessionGitCommitSchema,
    "Git commit failed",
    async (session, input, userId) => {
      const result = await commitProjectGitChanges(session.workingDir, input.message);
      new AuditLogRepository(db, userId).create({
        action: "session.git.commit",
        resourceType: "session",
        resourceId: session.id,
        details: { hash: result.hash, branch: result.branch }
      });
      return result;
    }
  ));

  router.post("/:id/git/discard", handleSessionGitMutation(
    sessionGitDiscardSchema,
    "Git discard failed",
    async (session, input, userId) => {
      const git = await discardProjectGitFile(session.workingDir, input.path, { untracked: input.untracked });
      new AuditLogRepository(db, userId).create({
        action: "session.git.discard",
        resourceType: "session",
        resourceId: session.id,
        details: { path: input.path, untracked: input.untracked }
      });
      return { git };
    }
  ));

  router.post("/:id/worktree/merge", async (req, res) => {
    const parseResult = sessionWorktreeMergeSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    const project = new ProjectRepository(db, userId).getById(session.projectId);
    if (!project) {
      res.status(404).json({ code: 1, message: "Project not found" });
      return;
    }
    if (sessionManager.getSession(session.id)) {
      try {
        sessionManager.assertManualInputAllowed(userId, session.id);
      } catch (error) {
        if (error instanceof Error && error.message === "SESSION_WRITER_BUSY") {
          res.status(409).json({
            code: 1,
            message: "Session has an active automated writer; wait until it settles before merging",
            details: { code: "SESSION_WRITER_BUSY" }
          });
          return;
        }
      }
    }
    try {
      const merge = await mergeSessionWorktree(session, project, {
        ...(parseResult.data.commitMessage ? { commitMessage: parseResult.data.commitMessage } : {})
      });
      new AuditLogRepository(db, userId).create({
        action: "session.worktree.merge",
        resourceType: "session",
        resourceId: session.id,
        details: { branch: merge.branch, targetBranch: merge.targetBranch, commit: merge.commit }
      });
      res.json({ code: 0, data: { sessionId: session.id, merge }, message: "" });
    } catch (error) {
      if (error instanceof SessionWorktreeError) {
        res.status(error.httpStatus).json({
          code: 1,
          message: error.message,
          details: { code: error.code }
        });
        return;
      }
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Worktree merge failed"
      });
    }
  });

  router.post("/:id/worktree/cleanup", async (req, res) => {
    const parseResult = sessionWorktreeCleanupSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    const project = new ProjectRepository(db, userId).getById(session.projectId);
    if (!project) {
      res.status(404).json({ code: 1, message: "Project not found" });
      return;
    }
    const live = sessionManager.getSession(session.id);
    if ((live && (live.status === "running" || live.status === "detached")) || ["running", "detached"].includes(session.status)) {
      res.status(409).json({
        code: 1,
        message: "Stop the session before cleaning up its worktree",
        details: { code: "SESSION_STILL_RUNNING" }
      });
      return;
    }
    try {
      const cleanup = await cleanupSessionWorktree(session, project, { force: parseResult.data.force });
      new AuditLogRepository(db, userId).create({
        action: "session.worktree.cleanup",
        resourceType: "session",
        resourceId: session.id,
        details: { branch: cleanup.branch, force: parseResult.data.force }
      });
      res.json({ code: 0, data: { sessionId: session.id, ...cleanup }, message: "" });
    } catch (error) {
      if (error instanceof SessionWorktreeError) {
        res.status(error.httpStatus).json({
          code: 1,
          message: error.message,
          details: { code: error.code }
        });
        return;
      }
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Worktree cleanup failed"
      });
    }
  });

  router.post("/:id/worktree/push", async (req, res) => {
    const parseResult = sessionWorktreePushSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    const project = new ProjectRepository(db, userId).getById(session.projectId);
    if (!project) {
      res.status(404).json({ code: 1, message: "Project not found" });
      return;
    }
    try {
      const push = await pushSessionWorktree(session, project, {
        ...(parseResult.data.remote ? { remote: parseResult.data.remote } : {}),
        commitPending: parseResult.data.commitPending,
        ...(parseResult.data.commitMessage ? { commitMessage: parseResult.data.commitMessage } : {})
      });
      new AuditLogRepository(db, userId).create({
        action: "session.worktree.push",
        resourceType: "session",
        resourceId: session.id,
        details: { branch: push.branch, remote: push.remote, commit: push.commit }
      });
      res.json({ code: 0, data: { sessionId: session.id, push }, message: "" });
    } catch (error) {
      if (error instanceof SessionWorktreeError) {
        res.status(error.httpStatus).json({
          code: 1,
          message: error.message,
          details: { code: error.code }
        });
        return;
      }
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Worktree push failed"
      });
    }
  });

  router.get("/:id/checkpoints", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    const project = new ProjectRepository(db, userId).getById(session.projectId);
    if (!project) {
      res.status(404).json({ code: 1, message: "Project not found" });
      return;
    }
    try {
      const checkpoints = await listSessionCheckpoints(db, userId, session, project);
      res.json({ code: 0, data: { sessionId: session.id, checkpoints }, message: "" });
    } catch (error) {
      if (error instanceof SessionCheckpointError) {
        res.status(error.httpStatus).json({
          code: 1,
          message: error.message,
          details: { code: error.code }
        });
        return;
      }
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Failed to list checkpoints"
      });
    }
  });

  router.post("/:id/checkpoints", async (req, res) => {
    const parseResult = sessionCheckpointCreateSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    const project = new ProjectRepository(db, userId).getById(session.projectId);
    if (!project) {
      res.status(404).json({ code: 1, message: "Project not found" });
      return;
    }
    try {
      const result = await createSessionCheckpoint(db, userId, session, project, {
        ...(parseResult.data.label ? { label: parseResult.data.label } : {})
      });
      res.status(201).json({ code: 0, data: { sessionId: session.id, ...result }, message: "" });
    } catch (error) {
      if (error instanceof SessionCheckpointError) {
        res.status(error.httpStatus).json({
          code: 1,
          message: error.message,
          details: { code: error.code }
        });
        return;
      }
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Failed to create checkpoint"
      });
    }
  });

  router.post("/:id/checkpoints/:seq/restore", async (req, res) => {
    const seq = Number.parseInt(req.params.seq ?? "", 10);
    if (!Number.isInteger(seq) || seq < 1) {
      res.status(400).json({ code: 1, message: "Invalid checkpoint sequence number" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    const project = new ProjectRepository(db, userId).getById(session.projectId);
    if (!project) {
      res.status(404).json({ code: 1, message: "Project not found" });
      return;
    }
    if (sessionManager.getSession(session.id)) {
      try {
        sessionManager.assertManualInputAllowed(userId, session.id);
      } catch (error) {
        if (error instanceof Error && error.message === "SESSION_WRITER_BUSY") {
          res.status(409).json({
            code: 1,
            message: "Session has an active automated writer; wait until it settles before restoring a checkpoint",
            details: { code: "SESSION_WRITER_BUSY" }
          });
          return;
        }
      }
    }
    try {
      const result = await restoreSessionCheckpoint(db, userId, session, project, seq);
      new AuditLogRepository(db, userId).create({
        action: "session.checkpoint.restore",
        resourceType: "session",
        resourceId: session.id,
        details: { seq, ref: result.restored.ref, backupSeq: result.backupCheckpoint.seq }
      });
      res.json({ code: 0, data: { sessionId: session.id, ...result }, message: "" });
    } catch (error) {
      if (error instanceof SessionCheckpointError) {
        res.status(error.httpStatus).json({
          code: 1,
          message: error.message,
          details: { code: error.code }
        });
        return;
      }
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Failed to restore checkpoint"
      });
    }
  });

  router.post("/:id/review-feedback", async (req, res) => {
    const parseResult = reviewFeedbackInputSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid review feedback payload" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const session = new SessionRepository(db, userId).getById(req.params.id);
    if (!session) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    const markdown = formatReviewFeedbackMarkdown(parseResult.data);
    const adapter = normalizeAdapter(session.aiTool);
    if (!adapter || !(PROGRAMMATIC_SUBMIT_ADAPTERS as readonly string[]).includes(adapter)) {
      res.status(409).json({
        code: 1,
        message: `Session adapter '${session.aiTool}' does not support programmatic submission; copy the review Markdown instead`,
        details: { code: "PROGRAMMATIC_SUBMIT_UNSUPPORTED", markdown }
      });
      return;
    }

    try {
      await sessionManager.submitProgrammaticTask(session.id, {
        adapter,
        message: markdown
      });
      new AuditLogRepository(db, userId).create({
        action: "session.review_feedback.send",
        resourceType: "session",
        resourceId: session.id,
        details: { commentCount: parseResult.data.comments.length, adapter }
      });
      recordSessionActivity(
        db,
        eventBus,
        userId,
        session,
        "session_review_feedback",
        "info",
        `Sent ${parseResult.data.comments.length} diff review comment(s) to session`
      );
      res.json({
        code: 0,
        data: {
          sessionId: session.id,
          delivered: true,
          commentCount: parseResult.data.comments.length,
          markdown
        },
        message: ""
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to send review feedback";
      const code = msg.includes(PROGRAMMATIC_SUBMIT_NATIVE_APPROVAL_REQUIRED)
        ? PROGRAMMATIC_SUBMIT_NATIVE_APPROVAL_REQUIRED
        : msg.includes(PROGRAMMATIC_SUBMIT_INDETERMINATE)
          ? PROGRAMMATIC_SUBMIT_INDETERMINATE
          : msg.includes(PROGRAMMATIC_SUBMIT_NOT_READY)
            ? PROGRAMMATIC_SUBMIT_NOT_READY
            : "PROGRAMMATIC_SUBMIT_FAILED";
      res.status(409).json({
        code: 1,
        message: msg,
        details: { code, markdown }
      });
    }
  });

  router.delete("/:id", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const sessionRepo = new SessionRepository(db, userId);
    const dbSession = sessionRepo.getById(req.params.id);
    if (!dbSession) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }

    if (hasDeliveryHistory(db,"session",dbSession.id)) {
      res.status(409).json({code:1,message:"Session has delivery history; close its task workspace",details:{code:"DELIVERY_HISTORY_REQUIRES_ARCHIVE"}}); return;
    }
    const cleanupWorktreeRequested = req.query.cleanupWorktree === "true";
    const projectForCleanup = cleanupWorktreeRequested && dbSession.workspaceKind === "worktree"
      ? new ProjectRepository(db, userId).getById(dbSession.projectId)
      : undefined;
    // force=true is the operator escape hatch for a session whose CLI leader
    // has exited but whose confirmed-stop receipt cannot be obtained (a
    // lingering process group, or the signing daemon is gone). The force gate
    // fails closed while the runtime may still be alive.
    const force = req.query.force === "true";
    const onlyStopped = req.query.onlyStopped === "true";
    let usedForce = false;
    try {
      await sessionManager.runExclusive(req.params.id, async () => {
        if (onlyStopped) {
          const current = sessionRepo.getById(req.params.id);
          const live = sessionManager.getSession(req.params.id);
          if (!current || !["idle", "stopped", "exited", "completed", "lost"].includes(current.status) ||
              (live && (live.status === "running" || live.status === "detached"))) {
            throw new Error("SESSION_NOT_STOPPED");
          }
          if (!await sessionManager.isSessionExecutionStopped(userId, current.id, current.runtimeSessionName ?? undefined)) {
            if (!force) throw new Error("SESSION_RUNTIME_STOP_UNCONFIRMED");
            await sessionManager.forceStopSession(current.id, current.runtimeSessionName ?? undefined, userId);
            usedForce = true;
          }
        } else if (force) {
          await sessionManager.forceStopSession(req.params.id, dbSession.runtimeSessionName ?? undefined, userId);
          usedForce = true;
        } else {
          // Stop any still-live runtime session regardless of DB status, so a
          // delete does not leave an orphan when the DB says idle/stopped but the
          // backend session is actually alive.
          const live = sessionManager.getSession(req.params.id);
          const runtimeSessionName = live?.runtimeSessionName ?? dbSession.runtimeSessionName ?? undefined;
          if (live || runtimeSessionName) {
            await sessionManager.stopSession(req.params.id, runtimeSessionName, userId);
          }
        }
        // Keep the row and its durable stop proof on every uncertain outcome.
        db.transaction(() => {
          recordSessionActivity(db, undefined, userId, dbSession,
            usedForce ? "session_force_deleted" : "session_deleted", "warning",
            `Session ${dbSession.name} deleted`, usedForce ? { force: true } : undefined);
          sessionRepo.delete(req.params.id);
        })();
        sessionManager.removeSessionOutput(req.params.id);
      });
    } catch (error) {
      if (onlyStopped && error instanceof Error && error.message === "SESSION_NOT_STOPPED") {
        res.status(409).json({ code: 1, message: "Session is no longer stopped", details: { code: "SESSION_NOT_STOPPED" } });
        return;
      }
      if (force && error instanceof Error && error.message === "SESSION_FORCE_DELETE_NOT_ALLOWED") {
        res.status(409).json({ code: 1, message: "Session runtime is still running or cannot be verified; force delete requires the runtime leader to have exited", details: { code: "SESSION_FORCE_DELETE_NOT_ALLOWED" } });
        return;
      }
      res.status(409).json({ code: 1, message: "Session stop has not been confirmed; retry after the runtime is available", details: { code: "SESSION_RUNTIME_STOP_UNCONFIRMED" } });
      return;
    }

    runtimeAuthorizationInvalidator.invalidate({
      scope: "session",
      userId,
      sessionId: req.params.id
    });
    eventBus?.emitEvent({
      type: "session_deleted",
      userId,
      sessionId: req.params.id
    });

    let worktreeRemoved: boolean | undefined;
    let worktreeCleanupError: string | undefined;
    if (cleanupWorktreeRequested && dbSession.workspaceKind === "worktree" && projectForCleanup) {
      try {
        await cleanupSessionWorktree(dbSession, projectForCleanup, { force });
        worktreeRemoved = true;
      } catch (cleanupErr) {
        worktreeRemoved = false;
        worktreeCleanupError = cleanupErr instanceof Error ? cleanupErr.message : "Worktree cleanup failed";
      }
    }

    res.json({
      code: 0,
      data: {
        ...(worktreeRemoved !== undefined ? { worktreeRemoved } : {}),
        ...(worktreeCleanupError ? { worktreeCleanupError } : {})
      },
      message: ""
    });
  });

  return router;
}

function recordSessionActivity(
  db: Database,
  eventBus: ForgeBadgerEventBus | undefined,
  userId: string,
  session: Session,
  type: string,
  status: "info" | "success" | "warning" | "error",
  message: string,
  metadata?: unknown
): void {
  recordActivity({
    db,
    eventBus,
    userId,
    sessionId: session.id,
    projectId: session.projectId,
    type,
    status,
    message,
    metadata
  });
}

type SessionPayload = Omit<Session,
  | "attachToken"
  | "modelId"
  | "apiKeyId"
  | "credentialMode"
> & {
  attachToken?: string;
};

function toSessionPayload(session: Session, attachToken?: string): SessionPayload {
  const {
    attachToken: _attachToken,
    modelId: _modelId,
    apiKeyId: _apiKeyId,
    credentialMode: _credentialMode,
    ...safe
  } = session;
  return {
    ...safe,
    ...(attachToken ? { attachToken } : {})
  };
}

export function createGateASessionRoutes(sessionManager: InMemorySessionManager): Router {
  const router = Router();
  router.use(authenticate);

  router.post("/", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const { cwd, command } = req.body ?? {};
    const sessionId = randomUUID();
    const resolvedCwd =
      typeof cwd === "string" ? validateProjectRoot(cwd) : process.cwd();

    const launchPlan =
      command === "claude"
        ? createClaudeLaunchPlan({
            projectRoot: resolvedCwd,
            credentialMode: "host_environment",
            env: { FORGEBADGER_SESSION_ID: sessionId }
          })
        : createFallbackLaunchPlan(resolvedCwd, sessionId);

    try {
      const session = await sessionManager.createSession({
        userId,
        sessionId,
        launchPlan
      });
      res.status(201).json({
        code: 0,
        data: { session },
        message: ""
      });
    } catch (error) {
      res.status(400).json({
        code: 1,
        message: error instanceof Error ? error.message : "Failed to create session"
      });
    }
  });

  return router;
}
