import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { authenticate, type AuthenticatedRequest } from "../auth/middleware.js";
import { AcpRuntimeError, type AcpRuntimeManager } from "../services/acp/acp-manager.js";
import { GOAL_MANAGED_PATHS } from "../services/execution/workspace.js";
import { getProjectGitChanges } from "../services/project-git.js";

const createSessionSchema = z
  .object({
    projectId: z.string().trim().min(1),
    agentId: z.string().trim().min(1).max(64),
    workspaceMode: z.enum(["project", "worktree"]).optional(),
    prompt: z.string().max(32_000).optional(),
  })
  .strict();

/** 2 MB of image bytes is ~2.8M base64 chars; the session route body limit allows four. */
const MAX_IMAGE_BASE64_CHARS = 2_900_000;

const promptSchema = z
  .object({
    text: z.string().trim().max(32_000).optional(),
    images: z
      .array(
        z
          .object({
            mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
            data: z
              .string()
              .min(1)
              .max(MAX_IMAGE_BASE64_CHARS)
              .regex(/^[A-Za-z0-9+/]+={0,2}$/, "image data must be base64"),
          })
          .strict(),
      )
      .max(4)
      .optional(),
  })
  .strict()
  .refine((value) => Boolean(value.text || value.images?.length), "text or images is required");

const permissionSchema = z
  .object({
    optionId: z.string().trim().min(1).max(200).optional(),
    decision: z.enum(["allow", "reject"]).optional(),
  })
  .strict()
  .refine((value) => value.optionId || value.decision, "optionId or decision is required");

const modeSchema = z.object({ modeId: z.string().trim().min(1).max(200) }).strict();
const modelSchema = z.object({ modelId: z.string().trim().min(1).max(200) }).strict();
const configSchema = z
  .object({ configId: z.string().trim().min(1).max(200), value: z.string().trim().min(1).max(200) })
  .strict();

function userIdOf(req: Request): string {
  return (req as unknown as AuthenticatedRequest).userId;
}

function param(req: Request, name: string): string {
  return String(req.params[name] ?? "");
}

type Handler = (req: Request) => Promise<unknown> | unknown;

/** Wraps a handler with the shared envelope and AcpRuntimeError mapping. */
function respond(handler: Handler, fallback: string, status = 200) {
  return async (req: Request, res: Response) => {
    try {
      const data = await handler(req);
      res.status(status).json({ code: 0, data, message: "" });
    } catch (error) {
      if (error instanceof AcpRuntimeError) {
        res.status(error.httpStatus).json({ code: 1, message: error.message, details: { code: error.code } });
        return;
      }
      if (error instanceof z.ZodError) {
        res.status(400).json({ code: 1, message: fallback, details: { code: "INVALID_INPUT" } });
        return;
      }
      res.status(500).json({ code: 1, message: error instanceof Error ? error.message : fallback });
    }
  };
}

export function createAcpRoutes(acpManager: AcpRuntimeManager): Router {
  const router = Router();
  router.use(authenticate);

  router.get("/agents", respond(async () => ({ agents: await acpManager.listAgents() }), "Failed to list chat-capable CLIs"));

  router.get("/sessions", respond((req) => ({ sessions: acpManager.listSessions(userIdOf(req)) }), "Failed to list chat sessions"));

  router.post(
    "/sessions",
    respond(async (req) => {
      const input = createSessionSchema.parse(req.body ?? {});
      return { session: await acpManager.createSession(userIdOf(req), input) };
    }, "Invalid chat session input", 201),
  );

  router.get(
    "/sessions/:id",
    respond((req) => {
      const sinceRaw = Number(req.query.since);
      const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : undefined;
      return { session: acpManager.getSession(userIdOf(req), param(req, "id"), since) };
    }, "Failed to load chat session"),
  );

  router.get(
    "/sessions/:id/git/changes",
    respond(async (req) => {
      const workingDir = acpManager.getWorkingDir(userIdOf(req), param(req, "id"));
      const summary = await getProjectGitChanges(workingDir);
      const managed = new Set<string>(GOAL_MANAGED_PATHS);
      return { git: { ...summary, changed: summary.changed.filter((item) => !managed.has(item.path)) } };
    }, "Failed to inspect chat workspace git changes"),
  );

  router.post(
    "/sessions/:id/prompt",
    respond((req) => {
      const { text, images } = promptSchema.parse(req.body ?? {});
      return { session: acpManager.sendPrompt(userIdOf(req), param(req, "id"), text ?? "", images ?? []) };
    }, "Invalid prompt input", 202),
  );

  router.delete(
    "/sessions/:id/queue/:queueId",
    respond((req) => ({
      session: acpManager.removeQueuedPrompt(userIdOf(req), param(req, "id"), param(req, "queueId")),
    }), "Failed to remove queued prompt"),
  );

  router.post(
    "/sessions/:id/permissions/:requestId",
    respond((req) => {
      const input = permissionSchema.parse(req.body ?? {});
      return {
        session: acpManager.respondPermission(userIdOf(req), param(req, "id"), param(req, "requestId"), input),
      };
    }, "Invalid permission decision"),
  );

  router.post(
    "/sessions/:id/cancel",
    respond((req) => ({ session: acpManager.cancelTurn(userIdOf(req), param(req, "id")) }), "Failed to cancel turn"),
  );

  router.post(
    "/sessions/:id/mode",
    respond(async (req) => {
      const { modeId } = modeSchema.parse(req.body ?? {});
      return { session: await acpManager.setMode(userIdOf(req), param(req, "id"), modeId) };
    }, "Invalid mode"),
  );

  router.post(
    "/sessions/:id/model",
    respond(async (req) => {
      const { modelId } = modelSchema.parse(req.body ?? {});
      return { session: await acpManager.setModel(userIdOf(req), param(req, "id"), modelId) };
    }, "Invalid model"),
  );

  router.post(
    "/sessions/:id/config",
    respond(async (req) => {
      const { configId, value } = configSchema.parse(req.body ?? {});
      return { session: await acpManager.setConfigOption(userIdOf(req), param(req, "id"), configId, value) };
    }, "Invalid configuration"),
  );

  router.post(
    "/sessions/:id/stop",
    respond(async (req) => ({ session: await acpManager.stopSession(userIdOf(req), param(req, "id")) }), "Failed to stop chat session"),
  );

  router.post(
    "/sessions/:id/resume",
    respond(async (req) => ({ session: await acpManager.resumeSession(userIdOf(req), param(req, "id")) }), "Failed to resume chat session"),
  );

  router.delete(
    "/sessions/:id",
    respond(async (req) => acpManager.deleteSession(userIdOf(req), param(req, "id")), "Failed to delete chat session"),
  );

  return router;
}
