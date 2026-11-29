import type { Session, SessionWorkState } from "@/lib/api";
import type { AcpSessionSummary } from "@/lib/acp-api";

/**
 * Projects an ACP chat onto the board's Session shape so terminal sessions
 * and chats share one board, one filter bar and one status vocabulary.
 * A live agent process reads as "running", like a live PTY.
 */
export function acpSummaryToBoardSession(summary: AcpSessionSummary): Session {
  return {
    id: summary.id,
    runtime: "acp",
    status: summary.live || summary.status === "initializing" ? "running" : summary.status === "error" ? "error" : "stopped",
    name: summary.title || summary.agentLabel,
    projectId: summary.projectId,
    projectName: summary.projectName,
    aiTool: summary.cliId ?? summary.agentId,
    workspaceKind: summary.workspaceKind,
    workspaceBranch: summary.workspaceBranch ?? null,
    lastPrompt: summary.lastPrompt ?? null,
    lastActive: new Date(summary.lastActivityAt).toISOString(),
    createdAt: new Date(summary.createdAt).toISOString(),
    pendingApprovals: summary.pendingPermissionCount,
  };
}

export function acpBoardWorkState(summary: AcpSessionSummary): SessionWorkState {
  const working = summary.status === "running" || summary.status === "awaiting_permission" || summary.status === "initializing";
  return { sessionId: summary.id, state: working ? "working" : "idle", updatedAt: summary.updatedAt };
}
