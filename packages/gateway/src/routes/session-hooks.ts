import { adapterIds } from "../lib/adapter-ids.js";
import { Router } from "express";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { z } from "zod";

import { projects, sessions } from "../db/schema.js";
import type { Database } from "../db/types.js";
import type { Session } from "../db/repositories/session-repository.js";
import { SessionRepository } from "../db/repositories/session-repository.js";
import { nativePromptIdentity, notificationPromptSummary, SessionNotificationPromptRepository } from '../db/repositories/session-notification-prompt-repository.js';
import type { ForgeBadgerEventBus } from "../services/event-bus.js";
import { recordActivity } from "../services/activity-events.js";
import { defaultNotificationDeduper, type NotificationDeduper } from "../services/notification-dedupe.js";
import { shouldNotifyCliHook } from '../services/cli-notification-policy.js';
import { redactAgentText } from '../services/agent/redaction.js';
import { observeCliHook } from '../services/notifications/observe-cli-hook.js';
import { createSessionCheckpoint } from '../services/session-checkpoints.js';

const cliHookEventSchema = z.object({
  hook_event_name: z.string().optional(),
  notification_type: z.string().optional(),
  message: z.string().optional(),
  /** Kimi Notification events carry the text as `body` (plus `title`). */
  body: z.string().optional(),
  title: z.string().optional(),
  tool_name: z.string().optional(),
  adapter: z.enum(adapterIds).optional(),
  reason: z.string().optional(),
  error: z.string().optional(),
  prompt: z.string().optional(),
  agent_id: z.unknown().optional(),
  session_id: z.unknown().optional(),
  turn_id: z.unknown().optional()
}).passthrough();

const wrappedCliNotificationSchema = z.object({
  sessionId: z.string().min(1),
  event: cliHookEventSchema
});

interface ParsedCliHook {
  sessionId: string;
  event: z.infer<typeof cliHookEventSchema>;
}

export interface SessionNotificationHookResult {
  status: number;
  body: {
    code: 0 | 1;
    data?: { accepted: true };
    message: string;
  };
}

export function createSessionHookRoutes(
  db: Database,
  eventBus: ForgeBadgerEventBus
): Router {
  const router = Router();

  const registerCliNotificationRoute = (route: string, paramKey: string | undefined) => {
    router.post(route, (req, res) => {
      const sessionIdFromPath = paramKey ? pathSessionId(req, paramKey) : undefined;
      traceSessionNotificationHook("received", {
        route,
        sessionIdFromPath,
        sessionIdHeaderPresent: Boolean(sessionHookHeader(req, "session-id")),
        sessionTokenPresent: Boolean(sessionHookHeader(req, "session-token")),
        bodyKeys: getBodyKeys(req.body)
      });
      const result = handleSessionNotificationHook(
        db,
        eventBus,
        req.body ?? {},
        sessionHookHeader(req, "session-token"),
        // The x-forgebadger-session-id header reflects the worker's live
        // environment and is authoritative; the path is a legacy fallback so a
        // stale session-specific URL cannot outvote the correct session identity.
        sessionHookHeader(req, "session-id") || sessionIdFromPath
      );
      traceSessionNotificationHook("result", {
        route,
        status: result.status,
        code: result.body.code,
        accepted: result.body.data?.accepted ?? false,
        message: result.body.message
      });
      res.status(result.status).json(result.body);
    });
  };

  registerCliNotificationRoute("/cli-notification/:sessionId", "sessionId");
  registerCliNotificationRoute("/cli-notification", undefined);
  // Deprecated aliases for hook URLs written by Gateway versions before the
  // Claude-specific route name was retired. Hook config is re-ensured at each
  // session launch, so in-flight sessions keep reporting until they relaunch.
  registerCliNotificationRoute("/claude-notification/:sessionId", "sessionId");
  registerCliNotificationRoute("/claude-notification", undefined);

  return router;
}

function pathSessionId(req: { params: unknown }, key: string): string | undefined {
  const value = (req.params as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function sessionHookHeader(req: { header(name: string): string | undefined }, suffix: string): string | undefined {
  return req.header(`x-forgebadger-${suffix}`);
}

export function handleSessionNotificationHook(
  db: Database,
  eventBus: ForgeBadgerEventBus,
  body: unknown,
  sessionToken: string | undefined,
  sessionIdHeader?: string | undefined,
  deduper: NotificationDeduper = defaultNotificationDeduper
): SessionNotificationHookResult {
  const dbClient = drizzle(db);
  const parsed = parseCliHookBody(body, sessionIdHeader);
  if (!parsed) {
    traceSessionNotificationHook("reject", {
      reason: "invalid_input",
      sessionIdHeaderPresent: Boolean(sessionIdHeader?.trim()),
      bodyKeys: getBodyKeys(body)
    });
    return { status: 400, body: { code: 1, message: "Invalid input" } };
  }

  if (!sessionToken) {
    traceSessionNotificationHook("reject", {
      reason: "missing_session_token",
      sessionId: parsed.sessionId,
      hookEventName: redactAgentText(parsed.event.hook_event_name ?? "Notification")
    });
    return { status: 401, body: { code: 1, message: "Missing session token" } };
  }

  const row = dbClient
    .select({ session: sessions, projectName: projects.name, projectPath: projects.path })
    .from(sessions)
    .leftJoin(projects, eq(sessions.projectId, projects.id))
    .where(eq(sessions.id, parsed.sessionId))
    .get() as { session: Session; projectName: string | null; projectPath: string | null } | undefined;
  const session = row?.session;

  if (!session || !session.attachToken || session.attachToken !== sessionToken) {
    traceSessionNotificationHook("reject", {
      reason: "invalid_session_token",
      sessionId: parsed.sessionId,
      hookEventName: redactAgentText(parsed.event.hook_event_name ?? "Notification")
    });
    return { status: 401, body: { code: 1, message: "Invalid session token" } };
  }

  const native = nativePromptIdentity(parsed.event.session_id, parsed.event.turn_id);
  const isSubagent = parsed.event.agent_id !== undefined && parsed.event.agent_id !== null && parsed.event.agent_id !== '';
  // The CLI's native conversation id is the resume handle for a future
  // relaunch. Subagent events carry the child's own id and must not
  // overwrite the parent session's handle. Latest-wins: a /fork or --fork
  // inside the CLI keeps the row on the conversation that is actually live.
  if (native && !isSubagent && session.nativeSessionId !== native.sessionId) {
    new SessionRepository(db, session.userId).update(session.id, { nativeSessionId: native.sessionId });
  }
  const adapter = parsed.event.adapter ?? session.aiTool;
  let cliSummary;
  try { cliSummary = observeCliHook(db, session, parsed.event, adapter); }
  catch { /* Optional summary failures must not fail CLI hooks. */ }
  if (parsed.event.hook_event_name === 'UserPromptSubmit') {
    // Metadata and work indicator only: no notification, model wake-up,
    // transcript read or CLI input.
    // Child-agent prompts must not overwrite the human's latest request.
    if (!isSubagent && parsed.event.prompt?.trim()) {
      const lastPrompt = notificationPromptSummary(parsed.event.prompt);
      db.transaction(() => {
        new SessionRepository(db, session.userId).update(session.id, { lastPrompt });
        if (native) new SessionNotificationPromptRepository(db, session.userId).save(session.id, native, parsed.event.prompt!);
      }).immediate();
    }
    if (!isSubagent) eventBus.setSessionWorkState({
      userId: session.userId, sessionId: session.id, state: 'working',
      nativeSessionId: native?.sessionId, nativeTurnId: native?.turnId,
    });
    return { status: 200, body: { code: 0, data: { accepted: true }, message: '' } };
  }

  if (!isSubagent && ['TaskStarted', 'TurnStarted', 'Interrupt', 'SessionEnd'].includes(parsed.event.hook_event_name ?? '')) {
    eventBus.setSessionWorkState({
      userId: session.userId, sessionId: session.id,
      state: ['TaskStarted', 'TurnStarted'].includes(parsed.event.hook_event_name ?? '') ? 'working' : 'idle',
      nativeSessionId: native?.sessionId, nativeTurnId: native?.turnId,
    });
  }

  const hookEventName = redactAgentText(parsed.event.hook_event_name ?? "Notification");
  if (!shouldNotifyCliHook(parsed.event.adapter ?? session.aiTool, parsed.event)) {
    return { status: 200, body: { code: 0, data: { accepted: true }, message: '' } };
  }
  const notificationType = redactAgentText(normalizeNotificationType(
    hookEventName,
    parsed.event.notification_type,
    parsed.event.message
  ));
  const dedupeKey = native ? JSON.stringify([session.id, native.sessionId, native.turnId ?? '', isSubagent]) : session.id;
  if (deduper.shouldDrop(dedupeKey, notificationType, "hook", Date.now())) {
    if (!isSubagent && ['task_completed', 'task_failed'].includes(notificationType)) {
      eventBus.setSessionWorkState({ userId: session.userId, sessionId: session.id, state: 'idle',
        nativeSessionId: native?.sessionId, nativeTurnId: native?.turnId });
    }
    traceSessionNotificationHook("deduped", { sessionId: session.id, notificationType });
    return { status: 200, body: { code: 0, data: { accepted: true }, message: "" } };
  }
  const originalToolName = parsed.event.tool_name ?? inferPermissionToolName(parsed.event.message);
  const toolName = originalToolName ? redactAgentText(originalToolName) : undefined;
  const message = redactAgentText(notificationMessage(parsed.event, hookEventName, notificationType, adapter, toolName));
  const activityType = notificationType;

  eventBus.emitEvent({
    type: "session_notification",
    userId: session.userId,
    sessionId: session.id,
    projectId: session.projectId,
    ...(row?.projectName ? { projectName: redactAgentText(row.projectName) } : {}),
    sessionName: redactAgentText(session.name),
    ...(native ? { nativeSessionId: native.sessionId, ...(native.turnId ? { nativeTurnId: native.turnId } : {}) } : {}),
    ...(isSubagent ? { nativeSubagent: true } : {}),
    hookEventName,
    notificationType,
    message,
    adapter,
    ...(cliSummary ? { cliSummary } : {}),
    ...(parsed.event.title ? { title: redactAgentText(parsed.event.title) } : {}),
    ...(toolName ? { toolName } : {})
  });
  recordActivity({
    db,
    eventBus,
    userId: session.userId,
    sessionId: session.id,
    projectId: session.projectId,
    type: activityType,
    status: activityStatus(notificationType),
    message,
    metadata: {
      hookEventName,
      notificationType,
      adapter,
      ...(toolName ? { toolName } : {})
    }
  });
  deduper.record(dedupeKey, notificationType, "hook", Date.now());
  // Terminal-native echoes have no native identity; keep their coarse bucket.
  if (dedupeKey !== session.id) deduper.record(session.id, notificationType, 'hook', Date.now());

  if (!isSubagent && notificationType === "task_completed" && session.workspaceKind === "worktree" && row?.projectPath) {
    void createSessionCheckpoint(db, session.userId, session, { path: row.projectPath }, {
      label: "Auto checkpoint (turn completed)",
      deduplicate: true,
    }).catch(() => undefined);
  }

  return { status: 200, body: { code: 0, data: { accepted: true }, message: "" } };
}

function parseCliHookBody(
  body: unknown,
  sessionIdHeader?: string | undefined
): ParsedCliHook | undefined {
  const wrapped = wrappedCliNotificationSchema.safeParse(body);
  if (wrapped.success) {
    return wrapped.data;
  }

  const sessionId = sessionIdHeader?.trim();
  if (!sessionId) {
    return undefined;
  }

  const raw = cliHookEventSchema.safeParse(body);
  if (!raw.success) {
    return undefined;
  }
  return { sessionId, event: raw.data };
}

function normalizeNotificationType(
  hookEventName: string,
  notificationType?: string,
  message?: string
): string {
  if (notificationType && notificationType.trim()) {
    const explicit = notificationType.trim();
    if (explicit === "task.completed" || explicit === "session.idle") {
      return "task_completed";
    }
    return explicit;
  }
  if (hookEventName === "PermissionDenied") {
    return "permission_denied";
  }
  if (hookEventName === "PermissionRequest") {
    return "permission_prompt";
  }
  if (hookEventName === "Stop") {
    return "task_completed";
  }
  if (hookEventName === "Interrupt") {
    return "task_interrupted";
  }
  if (hookEventName === "StopFailure") {
    return "task_failed";
  }
  if (hookEventName === "SessionEnd") {
    return "session_ended";
  }
  if (hookEventName === "Notification" && isPermissionPromptMessage(message)) {
    return "permission_prompt";
  }
  return hookEventName;
}

function notificationMessage(
  event: z.infer<typeof cliHookEventSchema>,
  hookEventName: string,
  notificationType: string,
  fallbackAdapter: string,
  toolName?: string | undefined
): string {
  const explicitMessage = event.message?.trim() || event.body?.trim();
  if (explicitMessage) {
    return explicitMessage;
  }
  const adapter = typeof event.adapter === "string" ? event.adapter : fallbackAdapter;
  const label = adapterLabel(adapter);
  if (hookEventName === "PermissionRequest" && toolName) {
    return `${label} needs permission to use ${toolName}`;
  }
  if (hookEventName === "PermissionDenied" && toolName) {
    return `${label} permission was denied for ${toolName}`;
  }
  if (notificationType === "task_completed") {
    // Do not persist the assistant's final response from Stop payloads. The
    // notification only needs lifecycle context, not transcript content.
    return `${label} task completed`;
  }
  if (hookEventName === "Interrupt") {
    return event.reason?.trim() || `${label} task was interrupted`;
  }
  if (hookEventName === "StopFailure") {
    return event.error?.trim() || event.reason?.trim() || `${label} task failed`;
  }
  if (hookEventName === "SessionEnd") {
    return `${label} session ended`;
  }
  return `${label} notification`;
}

function adapterLabel(adapter: string): string {
  if (adapter === "opencode") return "OpenCode";
  if (adapter === "codex") return "Codex";
  if (adapter === "kimi") return "Kimi Code";
  if (adapter === "pi") return "PI";
  if (adapter === "mcode") return "MiniMax Code";
  if (adapter === "grok") return "Grok";
  if (adapter === "agy") return "Antigravity";
  return "Claude Code";
}

function activityStatus(notificationType: string): "info" | "warning" | "error" {
  if (notificationType === "task_failed") return "error";
  if (
    notificationType === "permission_prompt" ||
    notificationType === "permission_denied" ||
    notificationType === "task_interrupted"
  ) {
    return "warning";
  }
  return "info";
}

function isPermissionPromptMessage(message?: string): boolean {
  return /permission\s+to\s+use/i.test(message ?? "");
}

function inferPermissionToolName(message?: string): string | undefined {
  const match = message?.match(/permission\s+to\s+use\s+([A-Za-z0-9_.:-]+)/i);
  return match?.[1];
}

function getBodyKeys(body: unknown): string[] {
  if (!isRecord(body)) {
    return [];
  }
  return Object.keys(body).slice(0, 20);
}

function traceSessionNotificationHook(stage: string, details: Record<string, unknown>): void {
  if (process.env.FORGEBADGER_DEBUG_SESSION_HOOKS?.trim() !== "1") {
    return;
  }

  process.stderr.write(
    `${JSON.stringify({
      level: "info",
      action: "session_hooks.session_notification",
      stage,
      timestamp: new Date().toISOString(),
      ...details
    })}\n`
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
