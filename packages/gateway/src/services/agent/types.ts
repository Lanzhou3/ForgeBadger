/**
 * Core types for the Copilot agent harness.
 *
 * The harness is a self-hosted, conversation-centred runtime whose "tool
 * surface" is the ForgeBadger platform (projects, sessions, Project Manager,
 * memory, ...). The ForgeBadger-owned conversation log is
 * the single source of truth for model-visible history, and every platform
 * capability is exposed to the model as a registered tool.
 */

export type AgentRole = "user" | "assistant" | "tool";

export type AgentMessageKind =
  | "text"
  | "tool_call"
  | "tool_result"
  | "pending_action"
  | "error";

export type AgentToolRisk = "read" | "operate";

export type AgentRunStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "cancelled"
  | "failed"
  | "stopped"
  | "indeterminate";

/** A single message appended to the conversation log. */
export interface AgentMessage {
  id: string;
  conversationId: string;
  userId: string;
  role: AgentRole;
  kind: AgentMessageKind;
  content: string;
  toolName?: string;
  toolInputJson?: string;
  /** Provider-assigned tool call id; pairs tool_call with tool_result in the UI. */
  toolCallId?: string;
  /** Durable execution identity, when this row belongs to a runtime step. */
  runId?: string;
  stepId?: string;
  /**
   * Set (API projection only, never stored) on a user-role row written by a
   * non-owner run: the system wake-up of a reactive run or an automation prompt.
   */
  runSource?: "reactive" | "scheduled";
  sequence: number;
  createdAt: Date;
}

/** A tool call the model requested. */
export interface AgentToolCall {
  id: string;
  name: string;
  input: unknown;
}

/** Result of executing one tool call. */
export interface AgentToolResult {
  toolCallId: string;
  name: string;
  ok: boolean;
  output: unknown;
  error?: string;
  requiresApproval: boolean;
}

/** A run (one user turn and its tool steps). */
export interface AgentRun {
  phase?: string;
  phaseStartedAt?: Date;
  id: string;
  conversationId: string;
  userId: string;
  status: AgentRunStatus;
  revision?: number;
  stopReason?: string;
  provider?: string;
  model?: string;
  steps: number;
  error?: string;
  startedAt?: Date;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** A pending (approval-gated) operate action. */
export interface AgentPendingAction {
  id: string;
  runId: string;
  userId: string;
  tool: string;
  stepId?: string;
  toolCallId?: string;
  inputJson: string;
  inputDigest: string;
  /** `deferred*`: fleet deferred approvals (services/fleet/fleet-approvals.ts); classic readers only act on `pending`. */
  status: "pending" | "approved" | "rejected" | "expired"
    | "deferred" | "deferred_approved" | "deferred_rejected" | "deferred_consumed" | "deferred_expired";
  createdAt: Date;
  decidedAt?: Date;
  updatedAt: Date;
}

/** A scoped memory entry (global | project | session). */
export interface AgentMemoryEntry {
  id: string;
  userId: string;
  scope: "global" | "project" | "session";
  projectId?: string | null;
  conversationId?: string | null;
  /** `instruction`: owner-authored standing instruction, global only, loaded into every run. */
  kind: "fact" | "preference" | "decision" | "project_note" | "instruction";
  text: string;
  metadataJson: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Errors surfaced to callers; carries a stable machine code. */
export class AgentError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AgentError";
    this.code = code;
  }
}
