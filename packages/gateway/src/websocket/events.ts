import type { RuntimeAuthorizationInvalidator } from "../services/runtime-authorization-invalidation.js";
import type { Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

import { resolveTokenUserId } from "../auth/resolve-token.js";
import type { Database } from "../db/types.js";
import type { ForgeBadgerEventBus, ForgeBadgerEvent } from "../services/event-bus.js";
import { extractWsAuthToken } from "./auth.js";
import { WebSocketConnectionLimits } from "./connection-limits.js";

const EVENTS_HEARTBEAT_INTERVAL_MS = 30_000;
const EVENTS_HEARTBEAT_TIMEOUT_MS = 90_000;
const DEFAULT_EVENTS_WS_MAX_CONNECTIONS = 300;
const DEFAULT_EVENTS_WS_MAX_CONNECTIONS_PER_USER = 10;
const EVENTS_WS_AUTH_PROTOCOLS = ["forgebadger-events"] as const;

export interface EventsWebSocketOptions {
  server: Server;
  eventBus: ForgeBadgerEventBus;
  jwtSecret: string;
  db: Database;
  runtimeAuthorizationInvalidator?: RuntimeAuthorizationInvalidator;
  maxConnections?: number;
  maxConnectionsPerUser?: number;
}

interface EventsClient {
  ws: WebSocket;
  userId: string;
  token: string;
  lastPongAt: number;
}

export function attachEventsWebSocket(options: EventsWebSocketOptions): void {
  const wss = new WebSocketServer({
    noServer: true
  });
  const limits = new WebSocketConnectionLimits<WebSocket>({
    maxGlobalConnections: options.maxConnections ?? DEFAULT_EVENTS_WS_MAX_CONNECTIONS,
    maxConnectionsPerUser:
      options.maxConnectionsPerUser ?? DEFAULT_EVENTS_WS_MAX_CONNECTIONS_PER_USER
  });
  const clients = new Map<WebSocket, EventsClient>();

  const authorized = (client: EventsClient):boolean => {
    try { return resolveTokenUserId(options.db,client.token,options.jwtSecret) === client.userId; } catch { return false; }
  };
  const unsubscribe = options.runtimeAuthorizationInvalidator?.subscribe(event => {
    if(event.scope !== "user") return;
    for(const client of clients.values()) if(client.userId===event.userId && !authorized(client)) client.ws.close(4401,"credentials revoked");
  });
  options.server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "", "http://localhost");
    if (url.pathname !== "/ws/events") {
      return;
    }

    const token = extractWsAuthToken(request.headers, EVENTS_WS_AUTH_PROTOCOLS);
    if (!token) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    let userId: string;
    try {
      const resolved = resolveTokenUserId(options.db, token, options.jwtSecret);
      if (!resolved) {
        throw new Error("unauthorized");
      }
      userId = resolved;
    } catch {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      const acquire = limits.tryAcquire(ws, userId);
      if (!acquire.accepted) {
        ws.close(1008, `WebSocket connection limit exceeded: ${acquire.reason}`);
        return;
      }

      const client: EventsClient = {
        ws,
        userId,
        token,
        lastPongAt: Date.now()
      };
      clients.set(ws, client);

      ws.on("close", () => {
        clients.delete(ws);
        limits.release(ws);
      });

      ws.on("error", () => {
        clients.delete(ws);
        limits.release(ws);
      });

      ws.on("pong", () => {
        client.lastPongAt = Date.now();
      });
    });
  });

  const heartbeatInterval = setInterval(() => {
    const now = Date.now();
    for (const [ws, client] of clients) {
      if (ws.readyState !== WebSocket.OPEN) {
        clients.delete(ws);
        continue;
      }
      if (now - client.lastPongAt > EVENTS_HEARTBEAT_TIMEOUT_MS) {
        ws.close(4001, "heartbeat timeout");
        clients.delete(ws);
        limits.release(ws);
        continue;
      }
      if(!authorized(client)) { ws.close(4401,"credentials revoked");continue; }
      ws.ping();
    }
  }, EVENTS_HEARTBEAT_INTERVAL_MS);
  heartbeatInterval.unref?.();

  // Clean up interval when server closes
  options.server.on("close", () => {
    clearInterval(heartbeatInterval);
    unsubscribe?.();
  });

  options.eventBus.on("event", (event: ForgeBadgerEvent) => {
    const payload = JSON.stringify({ type: event.type, payload: buildPayload(event) });
    for (const [ws, client] of clients) {
      if (ws.readyState === WebSocket.OPEN && client.userId === event.userId) {
        if(!authorized(client)) { ws.close(4401,"credentials revoked");continue; }
        ws.send(payload);
      }
    }
  });
}

function buildPayload(event: ForgeBadgerEvent): Record<string, unknown> {
  const notificationMeta = buildNotificationMeta(event);
  switch (event.type) {
    case "acp_session_updated":
      return {
        session_id: event.sessionId,
        revision: event.revision,
        status: event.status,
        pending_permission_count: event.pendingPermissionCount
      };
    case "session_work_state_changed":
      return { session_id: event.sessionId, state: event.state, updated_at: event.updatedAt };
    case "session_status_changed":
      return {
        session_id: event.sessionId,
        old_status: event.oldStatus,
        new_status: event.newStatus,
        ...notificationMeta
      };
    case "session_created":
      return {
        session_id: event.sessionId,
        project_id: event.projectId,
        name: event.name,
        ...notificationMeta
      };
    case "session_deleted":
      return {
        session_id: event.sessionId,
        ...notificationMeta
      };
    case "session_notification":
      return {
        session_id: event.sessionId,
        ...(event.projectId ? { project_id: event.projectId } : {}),
        ...(event.projectName ? { project_name: event.projectName } : {}),
        ...(event.sessionName ? { session_name: event.sessionName } : {}),
        hook_event_name: event.hookEventName,
        notification_type: event.notificationType,
        message: event.message,
        ...(event.adapter ? { adapter: event.adapter } : {}),
        ...(event.title ? { title: event.title } : {}),
        ...(event.toolName ? { tool_name: event.toolName } : {}),
        ...notificationMeta
      };
    case "app_action_notification":
      return {
        action: event.action,
        status: event.status,
        title_key: event.titleKey,
        message: event.message,
        ...(event.adapter ? { adapter: event.adapter } : {}),
        ...(event.providerId ? { provider_id: event.providerId } : {}),
        ...(event.providerName ? { provider_name: event.providerName } : {}),
        ...notificationMeta
      };
    case "activity_created":
      return {
        activity_id: event.activityId,
        ...(event.sessionId ? { session_id: event.sessionId } : {}),
        ...(event.projectId ? { project_id: event.projectId } : {}),
        activity_type: event.activityType,
        status: event.status,
        message: event.message,
        created_at: event.createdAt.toISOString()
      };
    case "terminal_command_progress":
      return {
        project_id: event.projectId,
        ...(event.sessionId ? { session_id: event.sessionId } : {}),
        ...(event.conversationId ? { conversation_id: event.conversationId } : {}),
        ...(event.runId ? { run_id: event.runId } : {}),
        ...(event.stepId ? { step_id: event.stepId } : {}),
        command: event.commandPreview,
        output_tail: event.outputTail,
        status: event.status,
        occurred_at: event.occurredAt.toISOString()
      };
    case "copilot_run_updated":
      return {
        run_id: event.runId,
        conversation_id: event.conversationId,
        status: event.status,
        ...(event.source !== undefined ? { source: event.source } : {}),
        ...(event.textDelta !== undefined ? { text_delta: event.textDelta } : {}),
        ...(event.textStepId !== undefined ? { text_step_id: event.textStepId, text_fence: event.textFence, text_sequence: event.textSequence } : {}),
        ...(event.thinkingDelta !== undefined ? { thinking_delta: event.thinkingDelta } : {}),
        ...(event.toolName ? { tool_name: event.toolName } : {}),
        ...(event.pendingActionId ? { pending_action_id: event.pendingActionId } : {}),
        ...(event.message !== undefined ? { message: event.message } : {}),
        ...(event.titleUpdated !== undefined ? { title_updated: event.titleUpdated } : {}),
        ...(event.revision !== undefined ? {revision:event.revision} : {})
      };
    case "error":
      return {
        message: event.message,
        recoverable: event.recoverable
      };
    default:
      return {};
  }
}

function buildNotificationMeta(event: ForgeBadgerEvent): Record<string, unknown> {
  if (event.type === "session_work_state_changed" || event.type === "acp_session_updated") return {};
  if (
    event.type === "activity_created"
    || event.type === "copilot_run_updated"
    || !event.notificationId
  ) {
    return {};
  }
  return {
    notification_id: event.notificationId,
    created_at: event.notificationCreatedAt?.toISOString(),
    read: false
  };
}
