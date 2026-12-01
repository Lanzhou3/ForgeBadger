import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ProjectRepository } from "../../db/repositories/project-repository.js";
import type { Database } from "../../db/types.js";
import { runCommand, type CommandRunner } from "../../lib/dependency-check.js";
import { goalSandboxBase } from "../agent/goal-sandbox.js";
import type { ForgeBadgerEventBus } from "../event-bus.js";
import { provisionSessionWorktree, SessionWorktreeError } from "../session-worktrees.js";
import { BUILTIN_ACP_AGENTS, type AcpAgentDefinition, type AcpLaunchSpec } from "./acp-agents.js";
import {
  AcpSessionState,
  createSessionRecord,
  parseConfigOptions,
  parseModels,
  parseModes,
  type AcpSessionRecord,
} from "./acp-session-state.js";
import { AcpSessionStore } from "./acp-store.js";
import type {
  AcpAgentInfo,
  AcpErrorCode,
  AcpImageRef,
  AcpSessionDetail,
  AcpSessionStatus,
  AcpSessionSummary,
} from "./acp-types.js";
import { ACP_AUTH_REQUIRED_CODE, AcpJsonRpcClient, AcpRpcError } from "./protocol.js";

export type { AcpAgentInfo, AcpSessionDetail, AcpSessionSummary } from "./acp-types.js";

export class AcpRuntimeError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AcpRuntimeError";
  }
}

export type AcpSpawner = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => ChildProcessWithoutNullStreams;

const STRIPPED_GATEWAY_ENV_VARS = [
  "FORGEBADGER_MASTER_KEY",
  "FORGEBADGER_JWT_SECRET",
  "FORGEBADGER_SESSION_SERVER_TOKEN",
  "FORGEBADGER_SESSION_SERVER_IPC_PATH",
];

const INITIALIZE_TIMEOUT_MS = 60_000;
const SESSION_SETUP_TIMEOUT_MS = 120_000;
/** Coding turns can legitimately run for hours; the user cancels, not a timer. */
const TURN_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const CONTROL_TIMEOUT_MS = 15_000;
const SAVE_DEBOUNCE_MS = 400;
const EMIT_THROTTLE_MS = 80;
const ACTIVE_STATUSES: readonly AcpSessionStatus[] = ["initializing", "idle", "running", "awaiting_permission"];

function sanitizedHostEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(extra ?? {}) };
  for (const key of STRIPPED_GATEWAY_ENV_VARS) {
    delete env[key];
  }
  return env;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

interface Entry {
  state: AcpSessionState;
  client: AcpJsonRpcClient | null;
  /** requestId (ours) -> JSON-RPC id (agent's) for open permission requests. */
  pendingRpc: Map<string, string | number>;
  replaying: boolean;
  /** Bumped per launch/stop so callbacks from a dead process are ignored. */
  generation: number;
  saveTimer: ReturnType<typeof setTimeout> | null;
  emitTimer: ReturnType<typeof setTimeout> | null;
}

export interface AcpRuntimeManagerOptions {
  db: Database;
  eventBus?: ForgeBadgerEventBus | undefined;
  agents?: readonly AcpAgentDefinition[] | undefined;
  commandRunner?: CommandRunner | undefined;
  spawner?: AcpSpawner | undefined;
  /** Transcript directory; null keeps sessions in memory only. */
  storeDir?: string | null | undefined;
}

export class AcpRuntimeManager {
  private readonly db: Database;
  private readonly eventBus: ForgeBadgerEventBus | undefined;
  private readonly agents: readonly AcpAgentDefinition[];
  private readonly commandRunner: CommandRunner;
  private readonly spawner: AcpSpawner;
  private readonly storeDirOption: string | null | undefined;
  private store: AcpSessionStore | null | undefined;
  private readonly sessions = new Map<string, Entry>();
  private loaded = false;

  constructor(options: AcpRuntimeManagerOptions) {
    this.db = options.db;
    this.eventBus = options.eventBus;
    this.agents = options.agents ?? BUILTIN_ACP_AGENTS;
    this.commandRunner = options.commandRunner ?? runCommand;
    this.storeDirOption = options.storeDir;
    this.spawner =
      options.spawner ??
      ((command, args, opts) =>
        spawn(command, args, {
          cwd: opts.cwd,
          env: opts.env,
          stdio: ["pipe", "pipe", "pipe"],
          // npm-installed bridges are .cmd shims on Windows.
          shell: process.platform === "win32",
          windowsHide: true,
        }));
  }

  // ── storage ────────────────────────────────────────────────────────────

  private getStore(): AcpSessionStore | null {
    if (this.store !== undefined) return this.store;
    if (this.storeDirOption === null) {
      this.store = null;
    } else {
      const dir = this.storeDirOption ?? path.join(path.dirname(goalSandboxBase(this.db)), "acp-sessions");
      this.store = new AcpSessionStore(dir);
    }
    return this.store;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const store = this.getStore();
    if (!store) return;
    for (const record of store.loadAll()) {
      if (this.sessions.has(record.id)) continue;
      const state = new AcpSessionState(record);
      // The agent process died with the previous Gateway; keep the transcript.
      if (record.activeTurnId) state.endTurn(record.activeTurnId, "interrupted");
      state.expirePermissions("expired");
      record.queue = [];
      if (ACTIVE_STATUSES.includes(record.status)) {
        record.status = "stopped";
      }
      this.sessions.set(record.id, this.newEntry(state));
    }
  }

  private newEntry(state: AcpSessionState): Entry {
    return { state, client: null, pendingRpc: new Map(), replaying: false, generation: 0, saveTimer: null, emitTimer: null };
  }

  private changed(entry: Entry): void {
    if (!entry.saveTimer && this.getStore()) {
      entry.saveTimer = setTimeout(() => {
        entry.saveTimer = null;
        this.saveNow(entry);
      }, SAVE_DEBOUNCE_MS);
      entry.saveTimer.unref?.();
    }
    if (!entry.emitTimer) {
      entry.emitTimer = setTimeout(() => {
        entry.emitTimer = null;
        this.emitUpdated(entry);
      }, EMIT_THROTTLE_MS);
      entry.emitTimer.unref?.();
    }
  }

  private saveNow(entry: Entry): void {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!this.sessions.has(entry.state.record.id)) return;
    try {
      this.getStore()?.save(entry.state.record);
    } catch {
      // Persistence is best effort; the live session keeps working.
    }
  }

  private emitUpdated(entry: Entry): void {
    const r = entry.state.record;
    this.eventBus?.emitEvent({
      type: "acp_session_updated",
      userId: r.userId,
      sessionId: r.id,
      revision: r.revision,
      status: r.status,
      pendingPermissionCount: entry.state.pendingPermissionCount(),
    });
  }

  // ── agents ─────────────────────────────────────────────────────────────

  private async commandExists(command: string): Promise<boolean> {
    try {
      if (command.includes("/") || command.includes("\\")) {
        return fs.existsSync(command);
      }
      const probe = process.platform === "win32" ? "where" : "which";
      const res = await this.commandRunner(probe, [command], { timeoutMs: 2500 });
      return res.exitCode === 0;
    } catch {
      return false;
    }
  }

  private async resolveLaunch(agent: AcpAgentDefinition): Promise<AcpLaunchSpec | null> {
    for (const spec of agent.launch) {
      if (await this.commandExists(spec.command)) return spec;
    }
    return null;
  }

  private findAgent(agentId: string): AcpAgentDefinition | undefined {
    return this.agents.find((agent) => agent.id === agentId);
  }

  async listAgents(): Promise<AcpAgentInfo[]> {
    return Promise.all(
      this.agents.map(async (agent) => {
        const resolved = agent.support === "unsupported" ? null : await this.resolveLaunch(agent);
        const shown = resolved ?? agent.launch[0];
        return {
          id: agent.id,
          cliId: agent.cliId,
          label: agent.label,
          support: agent.support,
          available: Boolean(resolved),
          command: shown?.command ?? null,
          args: shown?.args ?? [],
          ...(agent.installHint ? { installHint: agent.installHint } : {}),
          ...(agent.unsupportedReason ? { unsupportedReason: agent.unsupportedReason } : {}),
        };
      }),
    );
  }

  // ── queries ────────────────────────────────────────────────────────────

  private canResume(entry: Entry): boolean {
    if (entry.client) return false;
    const agent = this.findAgent(entry.state.record.agentId);
    return Boolean(agent && agent.support !== "unsupported");
  }

  private summary(entry: Entry): AcpSessionSummary {
    return entry.state.toSummary(Boolean(entry.client), this.canResume(entry));
  }

  listSessions(userId: string): AcpSessionSummary[] {
    this.ensureLoaded();
    return Array.from(this.sessions.values())
      .filter((entry) => entry.state.record.userId === userId)
      .sort((a, b) => b.state.record.lastActivityAt - a.state.record.lastActivityAt)
      .map((entry) => this.summary(entry));
  }

  getSession(userId: string, sessionId: string, since?: number): AcpSessionDetail {
    const entry = this.requireOwned(userId, sessionId);
    return entry.state.toDetail(Boolean(entry.client), this.canResume(entry), since);
  }

  /** Working directory of an owned session (for git inspection). */
  getWorkingDir(userId: string, sessionId: string): string {
    return this.requireOwned(userId, sessionId).state.record.workingDir;
  }

  private requireOwned(userId: string, sessionId: string): Entry {
    this.ensureLoaded();
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.state.record.userId !== userId) {
      throw new AcpRuntimeError(404, "ACP_SESSION_NOT_FOUND", "Chat session not found");
    }
    return entry;
  }

  private requireLive(entry: Entry): AcpJsonRpcClient {
    if (!entry.client || !entry.state.record.remoteSessionId) {
      throw new AcpRuntimeError(409, "ACP_SESSION_INACTIVE", "This chat is not running");
    }
    return entry.client;
  }

  // ── lifecycle ──────────────────────────────────────────────────────────

  async createSession(
    userId: string,
    input: {
      projectId: string;
      agentId: string;
      workspaceMode?: "project" | "worktree" | undefined;
      prompt?: string | undefined;
    },
  ): Promise<AcpSessionDetail> {
    this.ensureLoaded();
    const agent = this.findAgent(input.agentId);
    if (!agent) {
      throw new AcpRuntimeError(400, "ACP_UNKNOWN_AGENT", `Unsupported ACP agent: ${input.agentId}`);
    }
    if (agent.support === "unsupported") {
      throw new AcpRuntimeError(400, "ACP_UNSUPPORTED", agent.unsupportedReason ?? `${agent.label} has no chat mode yet`);
    }
    const launch = await this.resolveLaunch(agent);
    if (!launch) {
      throw new AcpRuntimeError(
        409,
        "ACP_AGENT_NOT_INSTALLED",
        agent.installHint
          ? `Chat mode for ${agent.label} needs an add-on. Run: ${agent.installHint}`
          : `${agent.label} is not installed on this host`,
      );
    }

    const project = new ProjectRepository(this.db, userId).getById(input.projectId);
    if (!project) {
      throw new AcpRuntimeError(404, "PROJECT_NOT_FOUND", "Project not found");
    }

    const id = randomUUID();
    let workingDir: string;
    try {
      workingDir = fs.realpathSync(project.path);
    } catch {
      throw new AcpRuntimeError(409, "PROJECT_PATH_MISSING", "Project directory does not exist");
    }
    let workspaceKind: "project" | "worktree" = "project";
    let workspaceBranch: string | undefined;
    if (input.workspaceMode === "worktree") {
      try {
        const wt = await provisionSessionWorktree(this.db, userId, project, id, { runSetup: false });
        workingDir = wt.path;
        workspaceKind = "worktree";
        workspaceBranch = wt.branch;
      } catch (error) {
        if (error instanceof SessionWorktreeError) {
          throw new AcpRuntimeError(error.httpStatus, error.code, error.message);
        }
        throw error;
      }
    }

    const state = new AcpSessionState(
      createSessionRecord({
        id,
        userId,
        projectId: project.id,
        projectName: project.name,
        agentId: agent.id,
        agentLabel: agent.label,
        cliId: agent.cliId,
        workingDir,
        workspaceKind,
        ...(workspaceBranch ? { workspaceBranch } : {}),
      }),
    );
    const entry = this.newEntry(state);
    this.sessions.set(id, entry);
    const prompt = input.prompt?.trim();
    if (prompt) state.enqueue(prompt);
    this.saveNow(entry);
    this.changed(entry);
    // The handshake (and npx-style bridges) can take seconds: return now and
    // let the client watch "initializing" instead of blocking the request.
    void this.launch(entry, launch, "new");
    return state.toDetail(false, false);
  }

  async resumeSession(userId: string, sessionId: string): Promise<AcpSessionSummary> {
    const entry = this.requireOwned(userId, sessionId);
    if (entry.client) return this.summary(entry);
    const agent = this.findAgent(entry.state.record.agentId);
    if (!agent || agent.support === "unsupported") {
      throw new AcpRuntimeError(409, "ACP_UNSUPPORTED", "This CLI no longer offers a chat mode");
    }
    const launch = await this.resolveLaunch(agent);
    if (!launch) {
      throw new AcpRuntimeError(409, "ACP_AGENT_NOT_INSTALLED", `${agent.label} is not installed on this host`);
    }
    if (!fs.existsSync(entry.state.record.workingDir)) {
      throw new AcpRuntimeError(409, "ACP_WORKSPACE_MISSING", "The session workspace no longer exists");
    }
    void this.launch(entry, launch, "resume");
    return this.summary(entry);
  }

  private async launch(entry: Entry, spec: AcpLaunchSpec, mode: "new" | "resume"): Promise<void> {
    const generation = ++entry.generation;
    const state = entry.state;
    const record = state.record;
    state.setStatus("initializing");
    this.changed(entry);

    let client: AcpJsonRpcClient;
    try {
      const child = this.spawner(spec.command, spec.args, {
        cwd: record.workingDir,
        env: sanitizedHostEnv(spec.env),
      });
      client = new AcpJsonRpcClient(child, {
        onNotification: (method, params) => {
          if (generation !== entry.generation || method !== "session/update") return;
          if (state.applyUpdate(params, { replaying: entry.replaying })) this.changed(entry);
        },
        onRequest: (rpcId, method, params) => {
          if (generation !== entry.generation) return;
          this.handleAgentRequest(entry, client, rpcId, method, params);
        },
        onExit: (code, signal) => {
          if (generation !== entry.generation) return;
          this.handleExit(entry, code, signal, client.recentStderr);
        },
      });
    } catch (error) {
      this.fail(entry, "SPAWN_FAILED", errorMessage(error, `Failed to start ${spec.command}`));
      return;
    }
    entry.client = client;

    try {
      const init = await client.request<Record<string, unknown>>(
        "initialize",
        {
          protocolVersion: 1,
          clientInfo: { name: "forgebadger", title: "ForgeBadger", version: "0.1.0" },
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        },
        INITIALIZE_TIMEOUT_MS,
      );
      if (generation !== entry.generation) return;
      this.captureInitialize(state, init);

      if (mode === "resume" && record.remoteSessionId && record.capabilities.loadSession) {
        entry.replaying = true;
        try {
          const loaded = await client.request<Record<string, unknown>>(
            "session/load",
            { sessionId: record.remoteSessionId, cwd: record.workingDir, mcpServers: [] },
            SESSION_SETUP_TIMEOUT_MS,
          );
          this.captureSessionSetup(state, loaded);
        } finally {
          entry.replaying = false;
        }
        if (generation !== entry.generation) return;
        state.addNotice("info", "RESUMED", "Session resumed with its previous context.");
      } else {
        const created = await client.request<Record<string, unknown>>(
          "session/new",
          { cwd: record.workingDir, mcpServers: [] },
          SESSION_SETUP_TIMEOUT_MS,
        );
        if (generation !== entry.generation) return;
        const remoteId = created && typeof created.sessionId === "string" ? created.sessionId : "";
        if (!remoteId) throw new Error("The CLI did not return a session id");
        record.remoteSessionId = remoteId;
        this.captureSessionSetup(state, created);
        if (mode === "resume") {
          state.addNotice(
            "warning",
            "CONTEXT_RESET",
            "This agent cannot reload past conversations; it starts with a fresh context.",
          );
        }
      }
      state.setStatus("idle");
      this.changed(entry);
      this.drainQueue(entry);
    } catch (error) {
      if (generation !== entry.generation) return;
      const stderr = client.recentStderr.trim().split("\n").slice(-3).join("\n");
      const message = errorMessage(error, "Could not connect to the CLI");
      const code: AcpErrorCode =
        error instanceof AcpRpcError && error.code === ACP_AUTH_REQUIRED_CODE
          ? "AUTH_REQUIRED"
          : /ENOENT/.test(message)
            ? "SPAWN_FAILED"
            : "INITIALIZE_FAILED";
      entry.generation += 1;
      entry.client = null;
      this.fail(entry, code, stderr && !message.includes(stderr) ? `${message}\n${stderr}` : message);
      void client.close().catch(() => undefined);
    }
  }

  private captureInitialize(state: AcpSessionState, init: Record<string, unknown> | null | undefined): void {
    const record = state.record;
    const caps = (init?.agentCapabilities ?? {}) as Record<string, unknown>;
    const prompt = (caps.promptCapabilities ?? {}) as Record<string, unknown>;
    record.capabilities = {
      loadSession: caps.loadSession === true,
      image: prompt.image === true,
      embeddedContext: prompt.embeddedContext === true,
    };
    const info = (init?.agentInfo ?? null) as Record<string, unknown> | null;
    if (info && typeof info.name === "string") {
      record.agentInfo = {
        name: typeof info.title === "string" ? info.title : info.name,
        ...(typeof info.version === "string" ? { version: info.version } : {}),
      };
    }
    record.authMethods = Array.isArray(init?.authMethods)
      ? (init.authMethods as Array<Record<string, unknown>>)
          .filter((m) => m && typeof m.id === "string")
          .map((m) => ({
            id: m.id as string,
            name: typeof m.name === "string" ? m.name : (m.id as string),
            ...(typeof m.description === "string" ? { description: m.description } : {}),
          }))
      : [];
    state.touch();
  }

  private captureSessionSetup(state: AcpSessionState, result: Record<string, unknown> | null | undefined): void {
    if (!result) return;
    const record = state.record;
    const modes = parseModes(result.modes);
    if (modes) record.modes = modes;
    const models = parseModels(result.models);
    if (models) record.models = models;
    const config = parseConfigOptions(result.configOptions);
    if (config.length > 0) record.configOptions = config;
    state.touch();
  }

  private fail(entry: Entry, code: AcpErrorCode, message: string): void {
    const state = entry.state;
    if (state.record.activeTurnId) state.endTurn(state.record.activeTurnId, "error", message);
    entry.pendingRpc.clear();
    state.expirePermissions("expired");
    state.setStatus("error", { code, message });
    this.setWork(entry, "idle");
    this.notify(entry, "task_failed", "Chat session failed", message);
    this.changed(entry);
  }

  private handleExit(entry: Entry, code: number | null, signal: NodeJS.Signals | null, stderr: string): void {
    entry.client = null;
    entry.generation += 1;
    const state = entry.state;
    if (state.record.status === "stopped") return;
    const tail = stderr.trim().split("\n").slice(-3).join("\n");
    const cleanExit = code === 0 && !state.record.activeTurnId;
    if (cleanExit) {
      entry.pendingRpc.clear();
      state.expirePermissions("expired");
      state.setStatus("stopped");
      this.setWork(entry, "idle");
      this.changed(entry);
      return;
    }
    this.fail(
      entry,
      "PROCESS_EXITED",
      `Agent process exited (code=${code ?? "null"}, signal=${signal ?? "null"})${tail ? `: ${tail}` : ""}`,
    );
  }

  async stopSession(userId: string, sessionId: string): Promise<AcpSessionSummary> {
    const entry = this.requireOwned(userId, sessionId);
    await this.stopEntry(entry);
    return this.summary(entry);
  }

  private async stopEntry(entry: Entry): Promise<void> {
    const state = entry.state;
    const client = entry.client;
    entry.generation += 1;
    entry.client = null;
    if (state.record.activeTurnId) state.endTurn(state.record.activeTurnId, "cancelled");
    entry.pendingRpc.clear();
    state.expirePermissions("expired");
    state.record.queue = [];
    if (state.record.status !== "error" || client) state.setStatus("stopped");
    this.setWork(entry, "idle");
    this.saveNow(entry);
    this.changed(entry);
    await client?.close().catch(() => undefined);
  }

  async deleteSession(userId: string, sessionId: string): Promise<{ deleted: true }> {
    const entry = this.requireOwned(userId, sessionId);
    await this.stopEntry(entry);
    if (entry.emitTimer) clearTimeout(entry.emitTimer);
    this.sessions.delete(sessionId);
    this.getStore()?.remove(sessionId);
    return { deleted: true };
  }

  async close(): Promise<void> {
    const live = Array.from(this.sessions.values()).filter((entry) => entry.client);
    await Promise.allSettled(live.map((entry) => this.stopEntry(entry)));
    for (const entry of this.sessions.values()) {
      if (entry.saveTimer) this.saveNow(entry);
      if (entry.emitTimer) clearTimeout(entry.emitTimer);
      entry.emitTimer = null;
    }
  }

  // ── turns ──────────────────────────────────────────────────────────────

  sendPrompt(userId: string, sessionId: string, text: string, images: readonly AcpImageRef[] = []): AcpSessionSummary {
    const entry = this.requireOwned(userId, sessionId);
    const trimmed = text.trim();
    if (!trimmed && images.length === 0) {
      throw new AcpRuntimeError(400, "ACP_EMPTY_PROMPT", "Prompt text or an image is required");
    }
    const status = entry.state.record.status;
    if (!entry.client && status !== "initializing") {
      throw new AcpRuntimeError(409, "ACP_SESSION_INACTIVE", "This chat is stopped; resume it first");
    }
    if (status === "idle" && entry.client && entry.state.record.queue.length === 0) {
      this.runTurn(entry, trimmed, images);
    } else {
      entry.state.enqueue(trimmed, images);
      this.changed(entry);
    }
    return this.summary(entry);
  }

  removeQueuedPrompt(userId: string, sessionId: string, queueId: string): AcpSessionSummary {
    const entry = this.requireOwned(userId, sessionId);
    if (!entry.state.removeQueued(queueId)) {
      throw new AcpRuntimeError(404, "ACP_QUEUE_ITEM_NOT_FOUND", "Queued prompt not found");
    }
    this.changed(entry);
    return this.summary(entry);
  }

  private drainQueue(entry: Entry): void {
    if (entry.state.record.status !== "idle" || !entry.client) return;
    const next = entry.state.dequeue();
    if (next) this.runTurn(entry, next.text, next.images ?? []);
  }

  private runTurn(entry: Entry, text: string, images: readonly AcpImageRef[] = []): void {
    const client = entry.client;
    const state = entry.state;
    const remoteSessionId = state.record.remoteSessionId;
    if (!client || !remoteSessionId) return;
    const turnId = state.startTurn(text, images);
    state.setStatus("running");
    this.setWork(entry, "working");
    this.changed(entry);
    client
      .request<{ stopReason?: string } | null>(
        "session/prompt",
        {
          sessionId: remoteSessionId,
          prompt: [
            ...(text ? [{ type: "text", text }] : []),
            ...images.map((image) => ({ type: "image", mimeType: image.mimeType, data: image.data })),
          ],
        },
        TURN_TIMEOUT_MS,
      )
      .then(
        (result) => this.finishTurn(entry, client, turnId, result?.stopReason ?? "end_turn"),
        (error) => this.finishTurn(entry, client, turnId, "error", errorMessage(error, "The turn failed")),
      );
  }

  private finishTurn(entry: Entry, client: AcpJsonRpcClient, turnId: string, stopReason: string, error?: string): void {
    const state = entry.state;
    if (state.record.activeTurnId !== turnId) return;
    state.endTurn(turnId, stopReason, error);
    entry.pendingRpc.clear();
    if (entry.client !== client) {
      this.changed(entry);
      return;
    }
    state.setStatus("idle");
    this.setWork(entry, "idle");
    const label = state.record.title || state.record.agentLabel;
    if (stopReason === "error") {
      this.notify(entry, "task_failed", "Turn failed", error ?? label);
    } else if (stopReason !== "cancelled") {
      this.notify(entry, "task_completed", "Turn completed", label);
    }
    this.changed(entry);
    this.drainQueue(entry);
  }

  cancelTurn(userId: string, sessionId: string): AcpSessionSummary {
    const entry = this.requireOwned(userId, sessionId);
    const client = entry.client;
    const state = entry.state;
    state.record.queue = [];
    if (client && state.record.remoteSessionId && state.record.activeTurnId) {
      // ACP: answer open permission requests with "cancelled", then cancel.
      for (const rpcId of entry.pendingRpc.values()) {
        client.respond(rpcId, { outcome: { outcome: "cancelled" } });
      }
      entry.pendingRpc.clear();
      state.expirePermissions("cancelled");
      client.notify("session/cancel", { sessionId: state.record.remoteSessionId });
      if (state.record.status === "awaiting_permission") state.setStatus("running");
    }
    state.touch();
    this.changed(entry);
    return this.summary(entry);
  }

  // ── permissions ────────────────────────────────────────────────────────

  private handleAgentRequest(
    entry: Entry,
    client: AcpJsonRpcClient,
    rpcId: string | number,
    method: string,
    params: unknown,
  ): void {
    if (method !== "session/request_permission") {
      client.respondError(rpcId, -32601, `Unsupported client method: ${method}`);
      return;
    }
    const state = entry.state;
    const requestId = state.addPermission(params);
    entry.pendingRpc.set(requestId, rpcId);
    state.setStatus("awaiting_permission");
    this.changed(entry);
    const item = state.findPermission(requestId);
    this.notify(entry, "permission_prompt", "Approval needed", item?.title ?? state.record.agentLabel);
  }

  respondPermission(
    userId: string,
    sessionId: string,
    requestId: string,
    input: { optionId?: string | undefined; decision?: "allow" | "reject" | undefined },
  ): AcpSessionSummary {
    const entry = this.requireOwned(userId, sessionId);
    const state = entry.state;
    const item = state.findPermission(requestId);
    const rpcId = entry.pendingRpc.get(requestId);
    if (!item || item.state !== "pending" || rpcId === undefined || !entry.client) {
      throw new AcpRuntimeError(404, "ACP_PERMISSION_NOT_FOUND", "This approval request is no longer pending");
    }

    let option = input.optionId ? item.options.find((opt) => opt.optionId === input.optionId) : undefined;
    if (input.optionId && !option) {
      throw new AcpRuntimeError(400, "ACP_PERMISSION_OPTION_INVALID", "Unknown permission option");
    }
    const wantAllow = option ? option.kind.startsWith("allow") : input.decision !== "reject";
    if (!option) {
      const prefix = wantAllow ? "allow" : "reject";
      option =
        item.options.find((opt) => opt.kind === `${prefix}_once`) ??
        item.options.find((opt) => opt.kind.startsWith(prefix));
      if (!option && wantAllow) option = item.options[0];
    }

    entry.pendingRpc.delete(requestId);
    entry.client.respond(
      rpcId,
      option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } },
    );
    state.resolvePermission(requestId, wantAllow ? "approved" : "rejected", option?.optionId);
    if (state.pendingPermissionCount() === 0 && state.record.status === "awaiting_permission") {
      state.setStatus("running");
    }
    this.changed(entry);
    return this.summary(entry);
  }

  // ── session settings ───────────────────────────────────────────────────

  async setMode(userId: string, sessionId: string, modeId: string): Promise<AcpSessionSummary> {
    const entry = this.requireOwned(userId, sessionId);
    const modes = entry.state.record.modes;
    if (!modes?.available.some((mode) => mode.id === modeId)) {
      throw new AcpRuntimeError(400, "ACP_MODE_INVALID", "Unknown session mode");
    }
    await this.control(entry, "session/set_mode", { modeId });
    modes.currentId = modeId;
    entry.state.touch();
    this.changed(entry);
    return this.summary(entry);
  }

  async setModel(userId: string, sessionId: string, modelId: string): Promise<AcpSessionSummary> {
    const entry = this.requireOwned(userId, sessionId);
    const models = entry.state.record.models;
    if (!models?.available.some((model) => model.id === modelId)) {
      throw new AcpRuntimeError(400, "ACP_MODEL_INVALID", "Unknown model");
    }
    await this.control(entry, "session/set_model", { modelId });
    models.currentId = modelId;
    entry.state.touch();
    this.changed(entry);
    return this.summary(entry);
  }

  async setConfigOption(userId: string, sessionId: string, configId: string, value: string): Promise<AcpSessionSummary> {
    const entry = this.requireOwned(userId, sessionId);
    const option = entry.state.record.configOptions.find((item) => item.id === configId);
    if (!option || !option.options.some((item) => item.id === value)) {
      throw new AcpRuntimeError(400, "ACP_CONFIG_INVALID", "Unknown configuration option");
    }
    const result = await this.control(entry, "session/set_config_option", { configId, value });
    const next = parseConfigOptions((result as Record<string, unknown> | null)?.configOptions);
    if (next.length > 0) entry.state.record.configOptions = next;
    else option.currentValue = value;
    entry.state.touch();
    this.changed(entry);
    return this.summary(entry);
  }

  private async control(entry: Entry, method: string, params: Record<string, unknown>): Promise<unknown> {
    const client = this.requireLive(entry);
    try {
      return await client.request(method, { sessionId: entry.state.record.remoteSessionId, ...params }, CONTROL_TIMEOUT_MS);
    } catch (error) {
      throw new AcpRuntimeError(502, "ACP_CONTROL_FAILED", errorMessage(error, `${method} failed`));
    }
  }

  // ── integration ────────────────────────────────────────────────────────

  private setWork(entry: Entry, state: "working" | "idle"): void {
    const r = entry.state.record;
    this.eventBus?.setSessionWorkState({ userId: r.userId, sessionId: r.id, state });
  }

  private notify(
    entry: Entry,
    notificationType: "permission_prompt" | "task_completed" | "task_failed",
    title: string,
    message: string,
  ): void {
    const r = entry.state.record;
    this.eventBus?.emitEvent({
      type: "session_notification",
      userId: r.userId,
      sessionId: r.id,
      projectId: r.projectId,
      projectName: r.projectName,
      sessionName: r.title || `${r.projectName} · ${r.agentLabel}`,
      hookEventName: `acp_${notificationType}`,
      notificationType,
      title,
      message,
      adapter: r.cliId ?? r.agentId,
    });
  }
}

export type { AcpSessionRecord };
