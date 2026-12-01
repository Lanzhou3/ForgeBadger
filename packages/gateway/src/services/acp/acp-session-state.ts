import { randomUUID } from "node:crypto";

import type {
  AcpCommand,
  AcpConfigOption,
  AcpErrorCode,
  AcpImageRef,
  AcpPermissionItem,
  AcpPermissionOption,
  AcpPermissionState,
  AcpPlanEntry,
  AcpQueuedPrompt,
  AcpSelectOption,
  AcpSessionDetail,
  AcpSessionStatus,
  AcpSessionSummary,
  AcpTimelineItem,
  AcpToolContent,
  AcpToolLocation,
  AcpUsage,
} from "./acp-types.js";

const MAX_TIMELINE_ITEMS = 1500;
const MAX_TOOL_TEXT = 16_000;
const MAX_DIFF_TEXT = 200_000;
const MAX_RAW_INPUT = 4_000;
const MAX_RAW_OUTPUT = 8_000;
const MAX_TITLE = 80;

/** Everything about an ACP session that survives a Gateway restart. */
export interface AcpSessionRecord {
  version: 1;
  id: string;
  userId: string;
  projectId: string;
  projectName: string;
  agentId: string;
  agentLabel: string;
  cliId: string | null;
  title: string;
  titleFromAgent: boolean;
  workingDir: string;
  workspaceKind: "project" | "worktree";
  workspaceBranch?: string | undefined;
  remoteSessionId: string | null;
  status: AcpSessionStatus;
  errorCode?: AcpErrorCode | undefined;
  errorMessage?: string | undefined;
  agentInfo?: { name: string; version?: string | undefined } | undefined;
  capabilities: { loadSession: boolean; image: boolean; embeddedContext: boolean };
  authMethods: Array<{ id: string; name: string; description?: string | undefined }>;
  modes: { currentId: string; available: AcpSelectOption[] } | null;
  models: { currentId: string; available: AcpSelectOption[] } | null;
  configOptions: AcpConfigOption[];
  commands: AcpCommand[];
  plan: AcpPlanEntry[] | null;
  usage: AcpUsage | null;
  queue: AcpQueuedPrompt[];
  activeTurnId: string | null;
  turnStartedAt: number | null;
  turnCount: number;
  lastPrompt?: string | undefined;
  timeline: AcpTimelineItem[];
  revision: number;
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number;
}

type Obj = Record<string, unknown>;

function asObj(value: unknown): Obj | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : null;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function clip(text: string, max: number): { text: string; truncated: boolean } {
  return text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: false };
}

function stringifyRaw(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      return undefined;
    }
  }
  if (!text || text === "{}" || text === "[]") return undefined;
  return clip(text, max).text;
}

/** Flattens an ACP content block into display text. */
export function contentBlockText(block: unknown): string {
  const obj = asObj(block);
  if (!obj) return "";
  switch (obj.type) {
    case "text":
      return str(obj.text) ?? "";
    case "resource_link": {
      const uri = str(obj.uri) ?? "";
      const label = str(obj.title) ?? str(obj.name) ?? uri;
      return uri ? `[${label}](${uri})` : label;
    }
    case "resource": {
      const resource = asObj(obj.resource);
      return str(resource?.text) ?? (str(resource?.uri) ? `[${str(resource?.uri)}]` : "");
    }
    case "image":
      return "[image]";
    case "audio":
      return "[audio]";
    default:
      return str(obj.text) ?? "";
  }
}

function parseToolContent(raw: unknown): AcpToolContent[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpToolContent[] = [];
  for (const entry of raw) {
    const obj = asObj(entry);
    if (!obj) continue;
    if (obj.type === "diff" && typeof obj.path === "string") {
      const newClip = clip(str(obj.newText) ?? "", MAX_DIFF_TEXT);
      const oldRaw = str(obj.oldText);
      const oldClip = oldRaw === undefined ? null : clip(oldRaw, MAX_DIFF_TEXT);
      out.push({
        type: "diff",
        path: obj.path,
        oldText: oldClip ? oldClip.text : null,
        newText: newClip.text,
        ...(newClip.truncated || oldClip?.truncated ? { truncated: true } : {}),
      });
      continue;
    }
    if (obj.type === "terminal" && typeof obj.terminalId === "string") {
      out.push({ type: "terminal", terminalId: obj.terminalId });
      continue;
    }
    const block = obj.type === "content" ? asObj(obj.content) : obj;
    if (!block) continue;
    if (block.type === "resource_link" && typeof block.uri === "string") {
      out.push({ type: "resource", uri: block.uri, ...(str(block.name) ? { name: str(block.name) } : {}) });
      continue;
    }
    const text = contentBlockText(block);
    if (!text) continue;
    const clipped = clip(text, MAX_TOOL_TEXT);
    out.push({ type: "text", text: clipped.text, ...(clipped.truncated ? { truncated: true } : {}) });
  }
  return out;
}

function parseLocations(raw: unknown): AcpToolLocation[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(asObj)
    .filter((item): item is Obj => Boolean(item && typeof item.path === "string"))
    .slice(0, 50)
    .map((item) => ({
      path: item.path as string,
      ...(typeof item.line === "number" ? { line: item.line } : {}),
    }));
}

function parsePlan(raw: unknown): AcpPlanEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(asObj)
    .filter((item): item is Obj => Boolean(item && typeof item.content === "string"))
    .slice(0, 100)
    .map((item) => ({
      content: item.content as string,
      ...(str(item.priority) ? { priority: str(item.priority) } : {}),
      status: str(item.status) ?? "pending",
    }));
}

export function parseModes(raw: unknown): AcpSessionRecord["modes"] {
  const obj = asObj(raw);
  if (!obj || !Array.isArray(obj.availableModes)) return null;
  const available = obj.availableModes
    .map(asObj)
    .filter((item): item is Obj => Boolean(item && typeof item.id === "string"))
    .map((item) => ({
      id: item.id as string,
      name: str(item.name) ?? (item.id as string),
      ...(str(item.description) ? { description: str(item.description) } : {}),
    }));
  if (available.length === 0) return null;
  return { currentId: str(obj.currentModeId) ?? available[0]!.id, available };
}

export function parseModels(raw: unknown): AcpSessionRecord["models"] {
  const obj = asObj(raw);
  if (!obj || !Array.isArray(obj.availableModels)) return null;
  const available = obj.availableModels
    .map(asObj)
    .filter((item): item is Obj => Boolean(item && (typeof item.modelId === "string" || typeof item.id === "string")))
    .map((item) => {
      const id = (str(item.modelId) ?? str(item.id))!;
      return {
        id,
        name: str(item.name) ?? id,
        ...(str(item.description) ? { description: str(item.description) } : {}),
      };
    });
  if (available.length === 0) return null;
  return { currentId: str(obj.currentModelId) ?? available[0]!.id, available };
}

function flattenSelectOptions(raw: unknown): AcpSelectOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpSelectOption[] = [];
  for (const entry of raw) {
    const obj = asObj(entry);
    if (!obj) continue;
    if (Array.isArray(obj.options)) {
      out.push(...flattenSelectOptions(obj.options));
      continue;
    }
    const value = str(obj.value) ?? str(obj.id);
    if (!value) continue;
    out.push({
      id: value,
      name: str(obj.name) ?? value,
      ...(str(obj.description) ? { description: str(obj.description) } : {}),
    });
  }
  return out;
}

export function parseConfigOptions(raw: unknown): AcpConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpConfigOption[] = [];
  for (const entry of raw) {
    const obj = asObj(entry);
    if (!obj || typeof obj.id !== "string") continue;
    if (obj.type !== undefined && obj.type !== "select") continue;
    const options = flattenSelectOptions(obj.options);
    if (options.length === 0) continue;
    out.push({
      id: obj.id,
      name: str(obj.name) ?? obj.id,
      ...(str(obj.category) ? { category: str(obj.category) } : {}),
      currentValue: str(obj.currentValue) ?? options[0]!.id,
      options,
    });
  }
  return out;
}

function parseCommands(raw: unknown): AcpCommand[] {
  if (!Array.isArray(raw)) return [];
  // OpenCode publishes ~200 commands (skills + plugins + builtins); the cap is
  // only a guard against a pathological list, not a UI page size.
  return raw
    .map(asObj)
    .filter((item): item is Obj => Boolean(item && typeof item.name === "string"))
    .slice(0, 1000)
    .map((item) => {
      const input = asObj(item.input);
      return {
        name: (item.name as string).replace(/^\//, ""),
        description: str(item.description) ?? "",
        ...(str(input?.hint) ? { hint: str(input?.hint) } : {}),
      };
    });
}

function parsePermissionOptions(raw: unknown): AcpPermissionOption[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(asObj)
    .filter((item): item is Obj => Boolean(item && typeof item.optionId === "string"))
    .map((item) => ({
      optionId: item.optionId as string,
      name: str(item.name) ?? (item.optionId as string),
      kind: str(item.kind) ?? "",
    }));
}

export function deriveTitle(text: string): string {
  const firstLine = text.trim().split("\n").find((line) => line.trim())?.trim() ?? "";
  return firstLine.length > MAX_TITLE ? `${firstLine.slice(0, MAX_TITLE - 1)}…` : firstLine;
}

export interface NewRecordInput {
  id: string;
  userId: string;
  projectId: string;
  projectName: string;
  agentId: string;
  agentLabel: string;
  cliId: string | null;
  workingDir: string;
  workspaceKind: "project" | "worktree";
  workspaceBranch?: string | undefined;
}

export function createSessionRecord(input: NewRecordInput, now = Date.now()): AcpSessionRecord {
  return {
    version: 1,
    ...input,
    title: "",
    titleFromAgent: false,
    remoteSessionId: null,
    status: "initializing",
    capabilities: { loadSession: false, image: false, embeddedContext: false },
    authMethods: [],
    modes: null,
    models: null,
    configOptions: [],
    commands: [],
    plan: null,
    usage: null,
    queue: [],
    activeTurnId: null,
    turnStartedAt: null,
    turnCount: 0,
    timeline: [],
    revision: 1,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
  };
}

/**
 * Pure state for one ACP session: folds `session/update` notifications and
 * local actions into an ordered, revisioned timeline. Every mutation bumps
 * `revision` and stamps the touched item, so clients can fetch deltas.
 */
export class AcpSessionState {
  constructor(readonly record: AcpSessionRecord) {}

  private bump(activity = true): number {
    const now = Date.now();
    this.record.revision += 1;
    this.record.updatedAt = now;
    if (activity) this.record.lastActivityAt = now;
    return this.record.revision;
  }

  /** Marks a field-level (non-timeline) change. */
  touch(activity = false): void {
    this.bump(activity);
  }

  setStatus(status: AcpSessionStatus, error?: { code: AcpErrorCode; message: string }): void {
    this.record.status = status;
    if (error) {
      this.record.errorCode = error.code;
      this.record.errorMessage = error.message;
    } else if (status !== "error") {
      delete this.record.errorCode;
      delete this.record.errorMessage;
    }
    this.bump(false);
  }

  private push(item: AcpTimelineItem): AcpTimelineItem {
    this.record.timeline.push(item);
    if (this.record.timeline.length > MAX_TIMELINE_ITEMS) {
      this.record.timeline.splice(0, this.record.timeline.length - MAX_TIMELINE_ITEMS);
    }
    return item;
  }

  private last(): AcpTimelineItem | undefined {
    return this.record.timeline[this.record.timeline.length - 1];
  }

  startTurn(text: string, images: readonly AcpImageRef[] = []): string {
    const turnId = randomUUID();
    const rev = this.bump();
    this.record.activeTurnId = turnId;
    this.record.turnStartedAt = Date.now();
    this.record.turnCount += 1;
    this.record.lastPrompt = deriveTitle(text);
    if (!this.record.title && text) this.record.title = deriveTitle(text);
    this.push({
      kind: "user",
      id: randomUUID(),
      rev,
      turnId,
      createdAt: Date.now(),
      text,
      ...(images.length > 0 ? { images: images.map((image) => ({ ...image })) } : {}),
    });
    return turnId;
  }

  endTurn(turnId: string, stopReason: string, errorMessage?: string): void {
    if (this.record.activeTurnId !== turnId) return;
    const rev = this.bump();
    const startedAt = this.record.turnStartedAt ?? Date.now();
    this.expirePermissions("cancelled", rev);
    for (const item of this.record.timeline) {
      if (item.kind === "tool" && item.turnId === turnId && (item.status === "pending" || item.status === "in_progress")) {
        item.status = stopReason === "end_turn" ? "completed" : "cancelled";
        item.rev = rev;
      }
    }
    this.push({
      kind: "turn_end",
      id: randomUUID(),
      rev,
      turnId,
      createdAt: Date.now(),
      stopReason,
      durationMs: Math.max(0, Date.now() - startedAt),
      ...(errorMessage ? { errorMessage } : {}),
    });
    this.record.activeTurnId = null;
    this.record.turnStartedAt = null;
  }

  addNotice(level: "info" | "warning" | "error", code: string, text: string): void {
    const rev = this.bump();
    this.push({ kind: "notice", id: randomUUID(), rev, turnId: this.record.activeTurnId, createdAt: Date.now(), level, code, text });
  }

  addPermission(params: unknown): string {
    const payload = asObj(params) ?? {};
    const toolCall = asObj(payload.toolCall) ?? {};
    const toolCallId = str(toolCall.toolCallId);
    // Requests usually reference a tool call we already render; fold its
    // latest fields in so the card can show the command or diff.
    if (toolCallId) {
      this.applyToolCall({ ...toolCall, toolCallId }, false);
    }
    const existingTool = toolCallId ? this.findTool(toolCallId) : undefined;
    const title = str(toolCall.title) ?? existingTool?.title ?? str(payload.title) ?? "Permission requested";
    const rev = this.bump();
    const requestId = randomUUID();
    this.push({
      kind: "permission",
      id: requestId,
      rev,
      turnId: this.record.activeTurnId,
      createdAt: Date.now(),
      title,
      ...(toolCallId ? { toolCallId } : {}),
      options: parsePermissionOptions(payload.options),
      state: "pending",
    });
    return requestId;
  }

  findPermission(requestId: string): AcpPermissionItem | undefined {
    const item = this.record.timeline.find((entry) => entry.id === requestId && entry.kind === "permission");
    return item && item.kind === "permission" ? item : undefined;
  }

  resolvePermission(requestId: string, state: AcpPermissionState, optionId?: string): void {
    const item = this.findPermission(requestId);
    if (!item || item.state !== "pending") return;
    const rev = this.bump();
    item.state = state;
    item.rev = rev;
    item.resolvedAt = Date.now();
    if (optionId) item.chosenOptionId = optionId;
  }

  /** Closes every pending permission (turn cancelled or process gone). */
  expirePermissions(state: "cancelled" | "expired", rev = this.bump(false)): string[] {
    const closed: string[] = [];
    for (const item of this.record.timeline) {
      if (item.kind === "permission" && item.state === "pending") {
        item.state = state;
        item.rev = rev;
        item.resolvedAt = Date.now();
        closed.push(item.id);
      }
    }
    return closed;
  }

  pendingPermissionCount(): number {
    let count = 0;
    for (const item of this.record.timeline) {
      if (item.kind === "permission" && item.state === "pending") count += 1;
    }
    return count;
  }

  private findTool(toolCallId: string) {
    for (let i = this.record.timeline.length - 1; i >= 0; i -= 1) {
      const item = this.record.timeline[i]!;
      if (item.kind === "tool" && item.id === toolCallId) return item;
    }
    return undefined;
  }

  private appendText(kind: "agent" | "thought", text: string): void {
    const rev = this.bump();
    const last = this.last();
    if (last && last.kind === kind && last.turnId === this.record.activeTurnId) {
      last.text += text;
      last.rev = rev;
      return;
    }
    this.push({ kind, id: randomUUID(), rev, turnId: this.record.activeTurnId, createdAt: Date.now(), text });
  }

  private applyToolCall(update: Obj, isUpdate: boolean): void {
    const toolCallId = str(update.toolCallId) ?? randomUUID();
    const existing = this.findTool(toolCallId);
    const rev = this.bump();
    const now = Date.now();
    if (existing) {
      if (str(update.title)) existing.title = update.title as string;
      if (str(update.kind)) existing.toolKind = update.kind as string;
      if (str(update.status)) existing.status = update.status as string;
      if (Array.isArray(update.content)) existing.content = parseToolContent(update.content);
      if (Array.isArray(update.locations)) existing.locations = parseLocations(update.locations);
      const rawInput = stringifyRaw(update.rawInput, MAX_RAW_INPUT);
      if (rawInput) existing.rawInput = rawInput;
      const rawOutput = stringifyRaw(update.rawOutput, MAX_RAW_OUTPUT);
      if (rawOutput) existing.rawOutput = rawOutput;
      existing.updatedAt = now;
      existing.rev = rev;
      return;
    }
    const rawInput = stringifyRaw(update.rawInput, MAX_RAW_INPUT);
    const rawOutput = stringifyRaw(update.rawOutput, MAX_RAW_OUTPUT);
    this.push({
      kind: "tool",
      id: toolCallId,
      rev,
      turnId: this.record.activeTurnId,
      createdAt: now,
      updatedAt: now,
      title: str(update.title) ?? "Tool",
      toolKind: str(update.kind) ?? "other",
      status: str(update.status) ?? (isUpdate ? "in_progress" : "pending"),
      content: parseToolContent(update.content),
      locations: parseLocations(update.locations),
      ...(rawInput ? { rawInput } : {}),
      ...(rawOutput ? { rawOutput } : {}),
    });
  }

  private applyPlan(entries: AcpPlanEntry[]): void {
    const rev = this.bump();
    this.record.plan = entries;
    const turnId = this.record.activeTurnId;
    for (let i = this.record.timeline.length - 1; i >= 0; i -= 1) {
      const item = this.record.timeline[i]!;
      if (item.turnId !== turnId) break;
      if (item.kind === "plan") {
        item.entries = entries;
        item.rev = rev;
        return;
      }
    }
    this.push({ kind: "plan", id: randomUUID(), rev, turnId, createdAt: Date.now(), entries });
  }

  /**
   * Applies one `session/update` payload. `replaying` is set while
   * `session/load` streams history we already hold: only session-level
   * metadata (commands, mode, config) is taken from it then.
   */
  applyUpdate(params: unknown, options: { replaying?: boolean } = {}): boolean {
    const payload = asObj(params);
    if (!payload) return false;
    const remote = str(payload.sessionId);
    if (remote && this.record.remoteSessionId && remote !== this.record.remoteSessionId) return false;
    const update = asObj(payload.update) ?? payload;
    const type = str(update.sessionUpdate) ?? str(update.type) ?? "";

    switch (type) {
      case "available_commands_update":
        this.record.commands = parseCommands(update.availableCommands);
        this.touch();
        return true;
      case "current_mode_update":
        if (this.record.modes && str(update.currentModeId)) {
          this.record.modes.currentId = update.currentModeId as string;
          this.touch();
          return true;
        }
        return false;
      case "config_option_update":
      case "config_options_update":
        if (Array.isArray(update.configOptions)) {
          this.record.configOptions = parseConfigOptions(update.configOptions);
          this.touch();
          return true;
        }
        return false;
      case "session_info_update":
        if (str(update.title)) {
          this.record.title = deriveTitle(update.title as string);
          this.record.titleFromAgent = true;
          this.touch();
          return true;
        }
        return false;
      case "usage_update": {
        const cost = asObj(update.cost);
        this.record.usage = {
          ...(typeof update.used === "number" ? { used: update.used } : {}),
          ...(typeof update.size === "number" ? { size: update.size } : {}),
          ...(typeof cost?.amount === "number" ? { costAmount: cost.amount } : {}),
          ...(str(cost?.currency) ? { costCurrency: str(cost?.currency) } : {}),
        };
        this.touch();
        return true;
      }
      default:
        break;
    }

    if (options.replaying) return false;

    switch (type) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const text = contentBlockText(update.content) || (str(update.text) ?? "");
        if (!text) return false;
        this.appendText(type === "agent_message_chunk" ? "agent" : "thought", text);
        return true;
      }
      case "tool_call":
      case "tool_call_update":
        this.applyToolCall(update, type === "tool_call_update");
        return true;
      case "plan":
        this.applyPlan(parsePlan(update.entries));
        return true;
      default:
        return false;
    }
  }

  enqueue(text: string, images: readonly AcpImageRef[] = []): AcpQueuedPrompt {
    const item = {
      id: randomUUID(),
      text,
      createdAt: Date.now(),
      ...(images.length > 0 ? { images: images.map((image) => ({ ...image })) } : {}),
    };
    this.record.queue.push(item);
    this.touch(true);
    return item;
  }

  dequeue(): AcpQueuedPrompt | undefined {
    const next = this.record.queue.shift();
    if (next) this.touch();
    return next;
  }

  removeQueued(queueId: string): boolean {
    const before = this.record.queue.length;
    this.record.queue = this.record.queue.filter((item) => item.id !== queueId);
    if (this.record.queue.length === before) return false;
    this.touch();
    return true;
  }

  toSummary(live: boolean, canResume: boolean): AcpSessionSummary {
    const r = this.record;
    return {
      id: r.id,
      projectId: r.projectId,
      projectName: r.projectName,
      agentId: r.agentId,
      agentLabel: r.agentLabel,
      cliId: r.cliId,
      title: r.title,
      status: r.status,
      ...(r.errorCode ? { errorCode: r.errorCode } : {}),
      ...(r.errorMessage ? { errorMessage: r.errorMessage } : {}),
      workingDir: r.workingDir,
      workspaceKind: r.workspaceKind,
      ...(r.workspaceBranch ? { workspaceBranch: r.workspaceBranch } : {}),
      live,
      canResume,
      pendingPermissionCount: this.pendingPermissionCount(),
      queuedCount: r.queue.length,
      turnCount: r.turnCount,
      ...(r.lastPrompt ? { lastPrompt: r.lastPrompt } : {}),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      lastActivityAt: r.lastActivityAt,
    };
  }

  toDetail(live: boolean, canResume: boolean, since?: number): AcpSessionDetail {
    const r = this.record;
    const delta = typeof since === "number" && since > 0 && since <= r.revision;
    const timeline = delta ? r.timeline.filter((item) => item.rev > since) : r.timeline;
    return structuredClone({
      ...this.toSummary(live, canResume),
      revision: r.revision,
      remoteSessionId: r.remoteSessionId,
      ...(r.agentInfo ? { agentInfo: r.agentInfo } : {}),
      capabilities: r.capabilities,
      authMethods: r.authMethods,
      modes: r.modes,
      models: r.models,
      configOptions: r.configOptions,
      commands: r.commands,
      plan: r.plan,
      usage: r.usage,
      queue: r.queue,
      activeTurnId: r.activeTurnId,
      turnStartedAt: r.turnStartedAt,
      timeline,
      timelineComplete: !delta,
    });
  }
}
