import {ConfirmedSessionNotStartedError} from './session-server/confirmed-stop.js';
import {SessionRuntimeConfirmationRepository} from '../db/repositories/session-runtime-confirmation-repository.js';
import type {RuntimeGeneration} from './session-server/confirmed-stop.js';
import { assertVerificationProcessStopped } from './collaboration/legacy-verification-recovery.js';
import { randomUUID } from "node:crypto";
import { TaskDispatchEvidenceRepository } from '../db/repositories/task-dispatch-evidence-repository.js';
import { basename } from "node:path";
import { redactSensitiveContent } from "../lib/redaction.js";
import { isTerminalWheelInput } from '../lib/terminal-wheel-input.js';

import type { LaunchPlan } from "../adapters/claude.js";
import { isAdapterId, type AdapterId } from "./adapter-discovery.js";
import type { TerminalBackendClient } from "./terminal-backend.js";
import type { SessionInfo } from "./session-server/ipc-protocol.js";
import type { ForgeBadgerEventBus } from "./event-bus.js";
import { SessionOutputRing } from "./session-output-buffer.js";
import { SessionWriterLeases, type WriterLease } from "./session-writer-leases.js";
import type { Database } from "../db/types.js";
import {
  assertSafeProgrammaticMessage,
  composerContainsStagedTask,
  isProgrammaticComposerReady,
  isProgrammaticNativeApprovalRequired,
  PROGRAMMATIC_SUBMIT_NATIVE_APPROVAL_REQUIRED,
  PROGRAMMATIC_SUBMIT_ADAPTER_MISMATCH,
  PROGRAMMATIC_SUBMIT_INDETERMINATE,
  PROGRAMMATIC_SUBMIT_NOT_READY,
  ProgrammaticSubmitNoEffectError,
  PROGRAMMATIC_SUBMIT_STAGING_FAILED,
  programmaticDeliveryNeedle
} from "./programmatic-terminal-submit.js";

export type SessionStatus = "pending" | "running" | "detached" | "exited" | "lost" | "error";

export class SessionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionConflictError";
  }
}

import { assertManagedSessionAccess } from '../db/repositories/managed-project-access.js';

export interface GateASession {
  id: string;
  userId: string;
  attachToken: string;
  /** Session Server identifier, persisted as runtime_session_name. */
  runtimeSessionName: string;
  launchPlan: LaunchPlan;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface CreateSessionInput {
  userId: string;
  sessionId: string;
  launchPlan: LaunchPlan;
  attachToken?: string | undefined;
}

export interface AttachExistingSessionInput extends CreateSessionInput {
  /** Runtime session name; see GateASession.runtimeSessionName. */
  runtimeSessionName: string;
}

export interface RecoverSessionsInput {
  userId: string;
  cwd: string;
}

export interface StoredSession {
  id: string;
  userId: string;
  attachToken?: string;
  /** Runtime session name; see GateASession.runtimeSessionName. */
  runtimeSessionName: string;
  launchPlan: LaunchPlan;
  createdAt: string;
}

export interface SessionRecoveryStore {
  listSessions(): Promise<StoredSession[]>;
  upsertSession(session: StoredSession): Promise<void>;
  removeSession(id: string, userId: string): Promise<void>;
  /**
   * Mark a session as lost: the backing terminal daemon restarted and its
   * registry no longer contains the session. Unlike removeSession this keeps
   * the runtime session name (DB `runtime_session_name` column) so
   * a future revive flow can reference it.
   */
  markSessionLost?(id: string, userId: string): Promise<void>;
}

export interface RecoveryResult {
  recovered: GateASession[];
  killedOrphans: string[];
}

export interface SessionManagerOptions {
  db?: Database;
  /** Runtime session name prefix (FORGEBADGER_SESSION_PREFIX; default fb-). */
  sessionPrefix?: string;
  runtimeInputAuthorizer?: (session: Readonly<GateASession>) => void;
  programmaticSubmitSettleMs?: Partial<Record<AdapterId, number>>;
  programmaticReadyTimeoutMs?: number;
  /** How long the post-staging pane poll keeps looking for the staged input
   *  before declaring the delivery indeterminate (default 2500 ms). The pty
   *  echo of a bracketed paste — especially under Windows ConPTY — can lag
   *  the write by well over the settle window, and a single snapshot then
   *  misclassifies the staged paste as "not delivered" (Enter never sent). */
  programmaticStagedVerifyTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * One-shot probe consumed once per status-correction scan: returns true
   * when the terminal backend daemon was restarted since the last scan
   * (detected via the IPC hello pid/startedAt identity). Orphaned sessions
   * are then marked `lost` instead of `exited`.
   */
  detectBackendRestart?: () => boolean;
}

export interface ProgrammaticTaskInput {
  adapter: AdapterId;
  message: string;
  authorize?: (() => void) | undefined;
  beforeStage?: (() => void) | undefined;
}

export interface ProgrammaticTaskStageReceipt {
  adapter: AdapterId;
  needle: string;
  stagedPane: string;
}

const DEFAULT_PROGRAMMATIC_SETTLE_MS: Readonly<Record<AdapterId, number>> = Object.freeze({
  claude: 150,
  opencode: 150,
  codex: 350,
  kimi: 150,
  pi: 150,
  mcode: 150,
  grok: 150,
  agy: 150
});

/**
 * Upper bound on the number of sessions whose terminal output is buffered at
 * once. New sessions evict the oldest buffered session (Map insertion order)
 * once the limit is reached. Worst-case memory ≈ 200 × 1 MiB = 200 MiB (see
 * session-output-buffer.ts).
 */
export const MAX_BUFFERED_SESSIONS = 200;

class EmptyRecoveryStore implements SessionRecoveryStore {
  async listSessions(): Promise<StoredSession[]> {
    return [];
  }

  async upsertSession(): Promise<void> {}

  async removeSession(_id: string, _userId: string): Promise<void> {}
}

/** Handle for a workspace writer lease as seen by programmatic writers. */
export interface WriterLeaseHandle {
  userId: string;
  sessionId: string;
  workspace: string;
  token: string;
  fence: number;
  expiresAt: number;
}

export class InMemorySessionManager {
  private readonly stoppingSessions = new Set<string>();
  private readonly db: Database | undefined;
  private readonly writerLeases: SessionWriterLeases;
  private readonly writerGenerations = new Map<string, number>();
  private readonly sessions = new Map<string, GateASession>();
  private readonly sessionOutputs = new Map<string, SessionOutputRing>();
  private sessionPrefix: string;
  private readonly runtimeInputAuthorizer: ((session: Readonly<GateASession>) => void) | undefined;
  private readonly programmaticSubmitSettleMs: Readonly<Record<AdapterId, number>>;
  private readonly programmaticReadyTimeoutMs: number;
  private readonly programmaticStagedVerifyTimeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly detectBackendRestart: (() => boolean) | undefined;
  private readonly sessionLocks = new Map<string, Promise<unknown>>();
  private correctionInterval: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly backend: TerminalBackendClient,
    private readonly recoveryStore: SessionRecoveryStore = new EmptyRecoveryStore(),
    private readonly eventBus?: ForgeBadgerEventBus,
    options: SessionManagerOptions = {}
  ) {
    this.db = options.db;
    this.writerLeases = new SessionWriterLeases(options.db ? {db:options.db} : {});
    this.sessionPrefix = normalizeSessionPrefix(options.sessionPrefix);
    this.runtimeInputAuthorizer = options.runtimeInputAuthorizer;
    this.programmaticSubmitSettleMs = {
      ...DEFAULT_PROGRAMMATIC_SETTLE_MS,
      ...options.programmaticSubmitSettleMs
    };
    this.programmaticReadyTimeoutMs = Math.min(15_000, Math.max(0, options.programmaticReadyTimeoutMs ?? 10_000));
    this.programmaticStagedVerifyTimeoutMs = Math.min(15_000, Math.max(0, options.programmaticStagedVerifyTimeoutMs ?? 2_500));
    this.sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.detectBackendRestart = options.detectBackendRestart;
  }

  /**
   * Update the runtime session name prefix (runtime settings page).
   * Affects newly created sessions only; existing sessions keep the name
   * they were started with.
   */
  setSessionPrefix(prefix: string): void {
    this.sessionPrefix = normalizeSessionPrefix(prefix);
  }

  /**
   * Serialize per-session lifecycle operations (create/start/stop/delete) using
   * a promise chain. Concurrent calls for the same sessionId run in arrival
   * order; conflicting operations detect the conflict inside `fn` and throw.
   */
  async runExclusive<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => fn());
    // Keep a never-rejecting tail in the map so the chain continues across errors.
    const tail = run.then(
      () => undefined,
      () => undefined
    );
    this.sessionLocks.set(sessionId, tail);
    try {
      return await run;
    } finally {
      if (this.sessionLocks.get(sessionId) === tail) {
        this.sessionLocks.delete(sessionId);
      }
    }
  }

  async createSession(input: CreateSessionInput): Promise<GateASession> {
    const now = new Date().toISOString();
    const runtimeSessionName = buildRuntimeSessionName(input.userId, input.sessionId, this.sessionPrefix);
    const session: GateASession = {
      id: input.sessionId,
      userId: input.userId,
      attachToken: input.attachToken ?? randomUUID(),
      runtimeSessionName,
      launchPlan: input.launchPlan,
      status: "pending",
      createdAt: now,
      updatedAt: now
    };
    this.sessions.set(session.id, session);
    let generation:RuntimeGeneration|undefined;

    try {
      const managed=!!this.db?.prepare("SELECT 1 FROM sqlite_master WHERE name='delivery_runs'").get()&&!!this.db?.prepare('SELECT 1 FROM delivery_runs WHERE session_id=?').get(input.sessionId);
      const authority=await this.backend.confirmedStopAuthority?.();
      if(managed&&!authority)throw new Error('SESSION_SERVER_UPGRADE_REQUIRED');

      if(this.db){
       const previous=this.db.prepare('SELECT runtime_session_name FROM sessions WHERE user_id=? AND id=?').get(input.userId,input.sessionId) as {runtime_session_name:string|null}|undefined;
       const old=new SessionRuntimeConfirmationRepository(this.db,input.userId).get(input.sessionId);
       if((managed||old||authority)&&(old||previous?.runtime_session_name)&&!await this.isSessionExecutionStopped(input.userId,input.sessionId,previous?.runtime_session_name??undefined))throw new Error('SESSION_RUNTIME_STOP_UNCONFIRMED');
       this.sessions.set(session.id,session);
      }
      if(this.db) {
       assertManagedSessionAccess(this.db,input.userId,input.sessionId,input.launchPlan.cwd);
       if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='delivery_runs'").get()&&this.db.prepare('SELECT 1 FROM delivery_runs WHERE session_id=?').get(input.sessionId)) await assertVerificationProcessStopped({cwd:input.launchPlan.cwd});
       assertManagedSessionAccess(this.db,input.userId,input.sessionId,input.launchPlan.cwd);
      }
      if(this.db&&authority){generation={runtimeName:runtimeSessionName,launchNonce:randomUUID(),daemon:authority};new SessionRuntimeConfirmationRepository(this.db,input.userId).begin(input.sessionId,generation);}
      const env: Record<string, string> = {
        ...input.launchPlan.env,
        FORGEBADGER_SESSION_ID: session.id,
        FORGEBADGER_USER_ID: input.userId,
        FORGEBADGER_ATTACH_TOKEN: session.attachToken
      };
      // Codex disables colors even for NO_COLOR="". Omit the variable entirely;
      // the Session Server also excludes the host value via buildSanitizedEnv.
      delete env.NO_COLOR;
      await this.backend.createSession({
        name: runtimeSessionName,
        ...(generation?{launchNonce:generation.launchNonce,expectedDaemon:generation.daemon}:{}),
        cwd: input.launchPlan.cwd,
        command: input.launchPlan.command,
        args: input.launchPlan.args,
        env
      });
      try { if(this.db) assertManagedSessionAccess(this.db,input.userId,input.sessionId,input.launchPlan.cwd); }
      catch(error) { if(generation)await this.confirmSessionExecutionStopped(input.userId,input.sessionId,true);else await this.backend.killSession(runtimeSessionName);throw error; }
      await this.recoveryStore.upsertSession({
        id: session.id,
        userId: session.userId,
        attachToken: session.attachToken,
        runtimeSessionName: session.runtimeSessionName,
        launchPlan: session.launchPlan,
        createdAt: session.createdAt
      });
      return this.updateSession(session.id, { status: "running" });
    } catch (error) {
      if(generation&&this.db&&error instanceof ConfirmedSessionNotStartedError)new SessionRuntimeConfirmationRepository(this.db,input.userId).confirm(input.sessionId,generation.launchNonce,error.receipt);
      this.updateSession(session.id, {
        status: "error",
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  getSession(id: string): GateASession | undefined {
    return this.sessions.get(id);
  }

  /**
   * Append raw pty output to a session's ring buffer. No-op when the session
   * does not exist in memory (buffer only tracks live sessions, matching the
   * documented "attached-duration output" scope). Evicts the oldest buffered
   * session once MAX_BUFFERED_SESSIONS is reached.
   */
  appendSessionOutput(sessionId: string, data: string): void {
    if (!this.getSession(sessionId)) {
      return;
    }
    let ring = this.sessionOutputs.get(sessionId);
    if (!ring) {
      if (this.sessionOutputs.size >= MAX_BUFFERED_SESSIONS) {
        const oldest = this.sessionOutputs.keys().next().value;
        if (oldest !== undefined) {
          this.sessionOutputs.delete(oldest);
        }
      }
      ring = new SessionOutputRing();
      this.sessionOutputs.set(sessionId, ring);
    }
    ring.append(data);
  }

  getSessionOutput(sessionId: string): SessionOutputRing | undefined {
    return this.sessionOutputs.get(sessionId);
  }

  removeSessionOutput(sessionId: string): void {
    this.sessionOutputs.delete(sessionId);
  }

  async attachExistingSession(input: AttachExistingSessionInput): Promise<GateASession> {
    const liveBackendSessions = await this.backend.listSessions();
    if (!liveBackendSessions.includes(input.runtimeSessionName)) {
      throw new Error(`runtime session not found: ${input.runtimeSessionName}`);
    }

    // Verify the runtime session belongs to this ForgeBadger session before
    // adopting it, so snapshot/restore cannot attach to a session owned by
    // another session id or a stale attach token (hook auth break).
    if (this.backend.showEnvironment) {
      const env = await this.backend.showEnvironment(input.runtimeSessionName);
      const storedSessionId = env.FORGEBADGER_SESSION_ID;
      if (storedSessionId && storedSessionId !== input.sessionId) {
        throw new Error(`runtime session belongs to another ForgeBadger session: ${storedSessionId}`);
      }
      const storedToken = env.FORGEBADGER_ATTACH_TOKEN;
      const requestedToken = input.attachToken ?? "";
      if (storedToken && requestedToken && storedToken !== requestedToken) {
        throw new Error("runtime session attach token mismatch");
      }
    }

    const now = new Date().toISOString();
    const session: GateASession = {
      id: input.sessionId,
      userId: input.userId,
      attachToken: input.attachToken ?? randomUUID(),
      runtimeSessionName: input.runtimeSessionName,
      launchPlan: input.launchPlan,
      status: "running",
      createdAt: now,
      updatedAt: now
    };
    this.sessions.set(session.id, session);
    await this.recoveryStore.upsertSession({
      id: session.id,
      userId: session.userId,
      attachToken: session.attachToken,
      runtimeSessionName: session.runtimeSessionName,
      launchPlan: session.launchPlan,
      createdAt: session.createdAt
    });
    return session;
  }

  listSessions(): GateASession[] {
    return [...this.sessions.values()];
  }

  /**
   * Terminal backend health for launch gating (adapter discovery) and the
   * dependencies report. A backend without a health signal (tests, mocks) is
   * assumed available.
   */
  terminalBackendHealth(): { available: boolean; message?: string } {
    if (this.backend.isAvailable?.() === false) {
      return { available: false, message: "Session Server connection is unavailable" };
    }
    return { available: true };
  }

  async stopSession(id: string, runtimeSessionName?: string, userId?: string, writerLease?: WriterLeaseHandle): Promise<GateASession> {
    const session = this.sessions.get(id);
    if (writerLease) {
      this.assertWriterLeaseCurrent(writerLease);
      if (writerLease.sessionId !== id || writerLease.userId !== userId
        || session && session.runtimeSessionName !== runtimeSessionName) throw new Error('SESSION_WRITER_FENCE_STALE');
    }
    if (writerLease && this.db && userId) {
      const record = new SessionRuntimeConfirmationRepository(this.db, userId).get(id);
      if (record && record.runtimeName !== runtimeSessionName) throw new Error('SESSION_WRITER_FENCE_STALE');
    }
    if (writerLease) this.stoppingSessions.add(id);
    try {
    const owner=userId??session?.userId;
    if(this.db&&owner&&new SessionRuntimeConfirmationRepository(this.db,owner).get(id)){
      if(!await this.confirmSessionExecutionStopped(owner,id,true))throw new Error('SESSION_RUNTIME_STOP_UNCONFIRMED');
      return fallbackStoppedSession(id,runtimeSessionName??session?.runtimeSessionName??'',owner);
    }
    if (!session && !runtimeSessionName) {
      throw new Error(`Unknown session: ${id}`);
    }

    if (session) {
      this.invalidateWriter(session);
      let failure: unknown;
      try {
        await this.backend.killSession(session.runtimeSessionName);
        await this.recoveryStore.removeSession(id, session.userId);
      } catch (error) {
        failure = error;
      }
      // Always drop the in-memory entry (finally semantics) even if DB cleanup
      // failed, so a DB failure cannot leave a memory zombie.
      const stopped = this.updateSession(id, { status: "exited" });
      this.sessions.delete(id);
      if (failure) {
        console.error(`[session-manager] stopSession cleanup failed for ${id}`, failure);
        throw failure;
      }
      return stopped;
    }

    // A runtime the daemon no longer hosts (e.g. the daemon restarted and the
    // pending confirmation was revoked when the session was marked lost) has
    // nothing left to kill — skip instead of failing the delete with the
    // daemon's "Session not found".
    if (await this.backend.hasSession(runtimeSessionName as string)) {
      if (writerLease) this.assertWriterLeaseCurrent(writerLease);
      await this.backend.killSession(runtimeSessionName as string);
    }
    if (userId) {
      await this.recoveryStore.removeSession(id, userId);
    }
    return fallbackStoppedSession(id, runtimeSessionName as string, userId);
    } finally { if (writerLease) this.stoppingSessions.delete(id); }
  }

  /**
   * Operator-forced stop for a session whose leader process has exited but
   * whose confirmed-stop receipt cannot be obtained (a descendant still holds
   * the process group, or the daemon that would sign the receipt is gone).
   * Fails closed on purpose: a transiently unreachable backend or a runtime
   * that may still be alive rejects the force — never turn a probe failure
   * into a bypass.
   */
  async forceStopSession(id: string, runtimeSessionName: string | undefined, userId: string): Promise<GateASession> {
    const session = this.sessions.get(id);
    const recordedRuntimeName = this.db
      ? new SessionRuntimeConfirmationRepository(this.db, userId).get(id)?.runtimeName
      : undefined;
    const runtimeName = session?.runtimeSessionName ?? runtimeSessionName ?? recordedRuntimeName ?? '';
    if (!this.backend.listSessionInfos) {
      throw new Error('SESSION_FORCE_DELETE_NOT_ALLOWED');
    }
    let infos: SessionInfo[];
    try {
      infos = await this.backend.listSessionInfos();
    } catch (error) {
      console.error(`[session-manager] force stop gate probe failed for ${id}`, error);
      throw new Error('SESSION_FORCE_DELETE_NOT_ALLOWED');
    }
    const info = infos.find((entry) => entry.sessionId === runtimeName);
    if (info?.status === 'running') {
      throw new Error('SESSION_FORCE_DELETE_NOT_ALLOWED');
    }
    this.revokePendingRuntimeConfirmation(userId, id);
    if (info) {
      // The leader exited but descendants linger; the daemon refuses to
      // signal a group whose leader was reaped, so this kill may fail — the
      // orphaned processes are left to the operator.
      try {
        await this.backend.killSession(runtimeName);
      } catch (error) {
        console.error(`[session-manager] force stop kill failed for ${id}`, error);
      }
    }
    if (session) {
      this.invalidateWriter(session);
      const stopped = this.updateSession(id, { status: 'exited' });
      this.sessions.delete(id);
      await this.recoveryStore.removeSession(id, session.userId);
      return stopped;
    }
    await this.recoveryStore.removeSession(id, userId);
    return fallbackStoppedSession(id, runtimeName, userId);
  }

  /** Revokes a pending runtime confirmation; never blocks the caller. */
  private revokePendingRuntimeConfirmation(userId: string, sessionId: string): void {
    if (!this.db) return;
    try {
      new SessionRuntimeConfirmationRepository(this.db, userId).revoke(sessionId);
    } catch (error) {
      console.error(`[session-manager] runtime confirmation revoke failed for ${sessionId}`, error);
    }
  }

  /**
   * Read-only liveness probe: does this session currently have a live backing
   * terminal (pty)? A session whose DB/manager status still says `running` but
   * whose pty has vanished (the CLI exited with no attached terminal to observe
   * it, or the daemon restarted and rebuilt an empty registry) reports
   * `false` — a stale claim, not a real conflict. The start preflight uses this
   * to decide whether a `running` claim should actually block a restart; a
   * subsequent start heals the stale claim by overwriting the DB row and
   * in-memory entry in createSession.
   */
  supportsConfirmedSessionStop():boolean{return this.backend.supportsConfirmedSessionStop?.()===true;}
  async isSessionExecutionStopped(userId:string,sessionId:string,runtimeName?:string):Promise<boolean>{
    if(!this.db)return false;
    const record=new SessionRuntimeConfirmationRepository(this.db,userId).get(sessionId);
    if(!record)return !runtimeName&&!this.sessions.get(sessionId);
    return this.confirmSessionExecutionStopped(userId,sessionId,false);
  }
  async confirmSessionExecutionStopped(userId:string,sessionId:string,stop:boolean):Promise<boolean>{
    if(!this.db)return false;
    const repository=new SessionRuntimeConfirmationRepository(this.db,userId),record=repository.get(sessionId);
    if(!record)return false;
    // Revoked records were released by the lost-session reconciliation or an
    // operator force delete after the runtime was verified gone/leader-dead.
    if(record.status==='revoked')return true;
    if(record.status==='stopped'&&record.receipt)return true;
    const receipt=stop?await this.backend.confirmedStop?.(record):await this.backend.confirmedStopStatus?.(record);
    if(!receipt)return false;
    if(!repository.confirm(sessionId,record.launchNonce,receipt))return false;
    const live=this.sessions.get(sessionId);if(live)this.invalidateWriter(live);
    this.sessions.delete(sessionId);await this.recoveryStore.removeSession(sessionId,userId);return true;
  }
  /** Authoritative shutdown probe: never infer absence from cached session state.
   * IPC failures propagate so callers keep revocation/handoff pending. */
  async hasRuntimeTerminal(runtimeSessionName: string): Promise<boolean> {
    return this.backend.hasSession(runtimeSessionName);
  }

  async hasLiveTerminal(id: string, runtimeSessionName?: string): Promise<boolean> {
    const live = this.sessions.get(id);
    if (!live) {
      return runtimeSessionName ? this.backend.hasSession(runtimeSessionName) : false;
    }
    if (live.status !== "running" && live.status !== "detached") {
      return false;
    }
    return this.backend.hasSession(live.runtimeSessionName);
  }

  /**
   * Reconcile a single session's status against the live backend state. If
   * the backing runtime session is gone, mark it exited and sync the DB; if
   * it is still alive (a detached terminal), mark it detached. Emits at most
   * one session_status_changed via updateSession.
   *
   * When `opts.backendRestarted` is true (the terminal daemon restarted and
   * its registry was rebuilt empty), a previously live session that is now
   * missing is marked `lost` instead of `exited` — the CLI process was
   * killed with the daemon, it did not exit on its own (VS Code
   * reconnect/revive model: never silently show a dead session as running,
   * never report a daemon kill as a clean exit).
   */
  async reconcileSessionStatus(
    id: string,
    opts: { backendRestarted?: boolean } = {}
  ): Promise<GateASession | undefined> {
    const session = this.sessions.get(id);
    if (!session) {
      return undefined;
    }
    if (session.status === "exited" || session.status === "error" || session.status === "lost") {
      return session;
    }

    const alive = await this.backend.hasSession(session.runtimeSessionName);
    // hasSession may await long enough for a concurrent stopSession or another
    // reconcile to remove the session. Re-check synchronously before mutating
    // so a stale caller never throws "Unknown session" (an unhandled rejection
    // would otherwise crash the Gateway).
    const current = this.sessions.get(id);
    if (!current) {
      return undefined;
    }
    if (!alive) {
      const wasLive = current.status === "running" || current.status === "detached";
      if (opts.backendRestarted && wasLive) {
        const lost = this.updateSession(id, { status: "lost" });
        try {
          await this.recoveryStore.markSessionLost?.(id, current.userId);
        } catch (error) {
          console.error(`[session-manager] lost DB sync failed for ${id}`, error);
        }
        // The daemon instance that would sign the stop receipt is gone, so a
        // pending confirmation can never be confirmed; revoke it or the
        // session stays undeletable forever.
        this.revokePendingRuntimeConfirmation(current.userId, id);
        this.sessions.delete(id);
        return lost;
      }
      const exited = this.updateSession(id, { status: "exited" });
      try {
        await this.recoveryStore.removeSession(id, current.userId);
      } catch (error) {
        console.error(`[session-manager] reconcile DB sync failed for ${id}`, error);
      }
      // Drop the in-memory entry on death so subsequent operations see the
      // session as truly exited, matching stopSession semantics.
      this.sessions.delete(id);
      return exited;
    }

    if (current.status === "running") {
      return this.updateSession(id, { status: "detached" });
    }
    return current;
  }

  /**
   * Low-frequency correction scan (optional). Marks any in-memory session whose
   * backing runtime session has disappeared as exited (or `lost` when the
   * backend daemon restarted), and syncs the DB. Returns a teardown function to stop
   * the timer. The backend-restart probe is consumed once per scan so every
   * orphaned session of the same restart is marked consistently.
   */
  startStatusCorrectionScan(intervalMs = 30_000): () => void {
    if (this.correctionInterval) {
      clearInterval(this.correctionInterval);
    }
    const run = () => {
      const backendRestarted = this.detectBackendRestart?.() ?? false;
      for (const session of this.sessions.values()) {
        if (session.status === "running" || session.status === "detached") {
          void this.reconcileSessionStatus(session.id, { backendRestarted }).catch((error) => {
            console.error(`[session-manager] status correction failed for ${session.id}`, error);
          });
        }
      }
    };
    this.correctionInterval = setInterval(run, intervalMs);
    this.correctionInterval.unref?.();
    return () => {
      if (this.correctionInterval) {
        clearInterval(this.correctionInterval);
        this.correctionInterval = undefined;
      }
    };
  }

  /**
   * Rendered scrollback + current screen for the session (serialize capture
   * from the Session Server headless screen). Note: the WebSocket attach path
   * does not use this — the attach ack already carries the snapshot.
   */
  async captureHistory(id: string): Promise<string> {
    const session = this.requireSession(id);
    return this.backend.capturePane(session.runtimeSessionName);
  }

  /** Acquire a workspace writer lease (Copilot shell execution path). */
  acquireWriterLease(scope: { userId: string; sessionId: string; workspace: string }): WriterLeaseHandle {
    return this.writerLeases.acquire(scope) as unknown as WriterLeaseHandle;
  }

  /** Release a previously acquired workspace writer lease. */
  releaseWriterLease(lease: WriterLeaseHandle): void {
    this.writerLeases.release(lease as unknown as WriterLease);
  }

  /**
   * Extend a still-held writer lease by one TTL. Returns the renewed handle;
   * keep using the returned handle for assert/release afterwards.
   */
  renewWriterLease(lease: WriterLeaseHandle): WriterLeaseHandle {
    return this.writerLeases.renew(lease as unknown as WriterLease) as unknown as WriterLeaseHandle;
  }

  /**
   * Check that a workspace writer lease is still held. Throws
   * SESSION_WRITER_FENCE_STALE when the owner took over (or the lease
   * expired), which programmatic writers must treat as "the human wins".
   */
  assertWriterLeaseCurrent(lease: WriterLeaseHandle): void {
    this.writerLeases.assertCurrent(lease as unknown as WriterLease);
  }

  /** Stage programmatic (bracketed-paste) input for a session. */
  async stageProgrammaticInput(id: string, data: string): Promise<void> {
    const session = this.requireSession(id);
    if (!this.backend.stageProgrammaticInput) throw new Error("terminal backend programmatic input is not supported");
    await this.backend.stageProgrammaticInput(session.runtimeSessionName, data);
  }

  /** Stage one shell line without bracketed paste (bash 3/readline compatibility). */
  async stageShellCommand(id: string, data: string): Promise<void> {
    if (/[\r\n\x00-\x1f\x7f]/.test(data)) throw new Error("SHELL_INPUT_MUST_BE_SINGLE_LINE");
    const session = this.requireSession(id);
    if (!this.backend.sendInput) throw new Error("terminal backend shell input is not supported");
    await this.backend.sendInput(session.runtimeSessionName, data);
  }

  /** Press Enter on a session (submit staged input). */
  async pressEnter(id: string): Promise<void> {
    const session = this.requireSession(id);
    if (!this.backend.pressEnter) throw new Error("terminal backend press-enter is not supported");
    await this.backend.pressEnter(session.runtimeSessionName);
  }

  async resizeSession(id: string, cols: number, rows: number): Promise<void> {
    const session = this.requireSession(id);
    await this.backend.resizeWindow?.(session.runtimeSessionName, cols, rows);
  }

  async sendInput(id: string, data: string): Promise<void> {
    const session = this.requireSession(id);
    this.assertManualInputAllowed(session.userId, id);
    if (!this.backend.sendInput) {
      throw new Error("terminal backend input is not supported");
    }
    this.assertRuntimeInputAuthorized(session);
    this.noteManualInput(session.userId, id);
    await this.backend.sendInput(session.runtimeSessionName, data);
  }

  async submitProgrammaticTask(
    id: string,
    input: ProgrammaticTaskInput
  ): Promise<ProgrammaticTaskStageReceipt> {
    assertSafeProgrammaticMessage(input.message);
    const generation = this.writerGenerations.get(id) ?? 0;
    let effectsStarted = false;
    return this.runExclusive(id, async () => {
      const session = this.sessions.get(id);
      if (!session) {
        // The in-memory session is gone — most commonly because the Session
        // Server daemon restarted and the correction scan marked it `lost`, or
        // the session was never started in this process. Surface a semantic
        // error so Copilot can distinguish "session is gone, restart it" from
        // a generic runtime fault.
        throw new Error(PROGRAMMATIC_SUBMIT_NOT_READY);
      }
      if ((this.writerGenerations.get(id) ?? 0) !== generation) throw new Error("SESSION_WRITER_FENCE_STALE");
      const launchAdapter = adapterFromLaunchCommand(session.launchPlan.command);
      if (launchAdapter !== input.adapter) {
        throw new Error(PROGRAMMATIC_SUBMIT_ADAPTER_MISMATCH);
      }
      if (session.status !== "running" && session.status !== "detached") {
        throw new Error(PROGRAMMATIC_SUBMIT_NOT_READY);
      }
      if (!this.backend.inspectPane || !this.backend.stageProgrammaticInput || !this.backend.pressEnter) {
        throw new Error("terminal backend programmatic input is not supported");
      }

      const lease = this.writerLeases.acquire({ userId: session.userId, sessionId: id, workspace: session.launchPlan.cwd });
      try {
        const deadline = Date.now() + this.programmaticReadyTimeoutMs;
        const maxPolls = Math.ceil(this.programmaticReadyTimeoutMs / 250);
        // The last snapshot that proved an empty composer. Kept for the
        // staged-input verification: under the writer lease no other writer
        // can exist, so any non-empty composer after staging is our paste.
        let readyPane = "";
        for (let poll = 0; ; poll++) {
          input.authorize?.();
          this.assertRuntimeInputAuthorized(session);
          this.writerLeases.assertCurrent(lease);
          const before = await this.backend.inspectPane(session.runtimeSessionName);
          if (before.dead) throw new Error(PROGRAMMATIC_SUBMIT_NOT_READY);
          if (isProgrammaticNativeApprovalRequired(input.adapter, before.content))
            throw new Error(PROGRAMMATIC_SUBMIT_NATIVE_APPROVAL_REQUIRED);
          if (isProgrammaticComposerReady(input.adapter, before.content)) {
            readyPane = before.content;
            break;
          }
          if (poll >= maxPolls || Date.now() >= deadline) {
            // The composer never reached a recognized ready state. The ready
            // classifiers match adapter-specific UI text that can drift across
            // CLI versions; surface the adapter and a short pane tail so the
            // failure is diagnosable instead of a bare NOT_READY.
            const tail = before.content.slice(-200).replace(/\s+/g, " ").trim();
            throw new Error(`${PROGRAMMATIC_SUBMIT_NOT_READY}: ${input.adapter} composer did not become ready; pane tail: ${tail}`);
          }
          await this.sleep(250);
        }

        const needle = programmaticDeliveryNeedle(input.message);
        if (needle === "") {
          throw new Error(PROGRAMMATIC_SUBMIT_STAGING_FAILED);
        }
        // Pane inspection may await long enough for the binding to be revoked or
        // host privilege to change. This is the final synchronous gate before
        // the first terminal write, so pre-write rejection remains retry-safe.
        this.assertRuntimeInputAuthorized(session);
        this.writerLeases.assertCurrent(lease);
        input.authorize?.();
        input.beforeStage?.();
        input.authorize?.();
        // Once staging starts, the backend may already have received some or
        // all bytes. Any later failure is therefore indeterminate and must
        // never be exposed as a safe-to-retry pre-write rejection.
        try {
          effectsStarted = true;
          await this.backend.stageProgrammaticInput(session.runtimeSessionName, input.message);
          await this.sleep(this.programmaticSubmitSettleMs[input.adapter]);

          // The staged paste's echo can lag the pty write by well over the
          // settle window — Windows ConPTY output latency under load routinely
          // exceeds it, and inspectPane's whenIdle() only proves the screen
          // parsed the bytes it has already received, not that the pty has
          // delivered the echo. Poll for the staged content instead of
          // sampling once: a single stale snapshot misclassified the paste as
          // undelivered, so Enter was never pressed and the instruction was
          // left sitting in the CLI's input box.
          let staged: Awaited<ReturnType<NonNullable<typeof this.backend.inspectPane>>> | undefined;
          let stagedTail = "";
          const stagedDeadline = Date.now() + this.programmaticStagedVerifyTimeoutMs;
          for (;;) {
            const snapshot = await this.backend.inspectPane(session.runtimeSessionName);
            stagedTail = redactSensitiveContent(snapshot.content.slice(-200).replace(/\s+/g, " ").trim());
            if (!snapshot.dead
              && composerContainsStagedTask(input.adapter, snapshot.content, input.message, needle, readyPane)) {
              staged = snapshot;
              break;
            }
            if (Date.now() >= stagedDeadline) {
              throw new Error(
                `${PROGRAMMATIC_SUBMIT_INDETERMINATE}: staged input did not appear in the ${input.adapter} composer within ${this.programmaticStagedVerifyTimeoutMs} ms; pane tail: ${stagedTail}`
              );
            }
            await this.sleep(200);
          }

          this.assertRuntimeInputAuthorized(session);
          this.writerLeases.assertCurrent(lease);
          input.authorize?.();
          // The bracketed-paste end marker (\x1b[201~) and the Enter key (\r)
          // are two separate pty.write calls on the daemon side. node-pty's
          // write is async (queued onto the stdin pipe), and inspectPane's
          // whenIdle() only proves the *screen* has rendered the staged input —
          // it does not prove the pty's write buffer has fully flushed the
          // paste-end marker. If Enter arrives in the same pipe flush as the
          // trailing paste bytes, some CLI editors (notably Codex's Rust TUI)
          // may swallow the \r as part of the paste payload instead of
          // treating it as a submit keystroke. A short settle here lets the
          // paste-end marker drain through the pty before Enter is written.
          await this.sleep(this.programmaticSubmitSettleMs[input.adapter]);
          await this.backend.pressEnter(session.runtimeSessionName);
          return { adapter: input.adapter, needle, stagedPane: staged.content };
        } catch (error) {
          // Keep the surfaced contract exact (consumers match the bare code)
          // while chaining the detailed cause for diagnostics.
          throw new Error(PROGRAMMATIC_SUBMIT_INDETERMINATE, { cause: error });
        }
      } finally {
        this.writerLeases.release(lease);
      }
    }).catch((error: unknown) => {
      if (effectsStarted) throw new Error(PROGRAMMATIC_SUBMIT_INDETERMINATE, { cause: error });
      throw new ProgrammaticSubmitNoEffectError(error);
    });
  }

  async captureScreen(userId: string, id: string): Promise<{ output: string; live: boolean }> {
    const session = this.requireOwnedSession(userId, id);
    if (this.db) assertManagedSessionAccess(this.db, userId, id, session.launchPlan.cwd);
    if (this.backend.inspectPane) {
      const pane = await this.backend.inspectPane(session.runtimeSessionName);
      return { output: pane.content, live: !pane.dead };
    }
    return { output: await this.captureHistory(id), live: await this.hasLiveTerminal(id) };
  }

  assertManualInputAllowed(userId: string, id: string): void {
    if (this.stoppingSessions.has(id)) throw new Error('SESSION_STOP_IN_PROGRESS');
    const session = this.requireOwnedSession(userId, id);
    if(this.db) assertManagedSessionAccess(this.db,userId,id,session.launchPlan.cwd);
    this.writerLeases.assertManualInputAllowed({ userId, sessionId: id, workspace: session.launchPlan.cwd });
  }

  /** Viewer scroll keeps task evidence and writer ownership intact. */
  assertTerminalInputAllowed(userId: string, id: string, data: string): void {
    if (!isTerminalWheelInput(data)) {
      this.assertManualInputAllowed(userId, id);
      this.noteManualInput(userId, id);
      return;
    }
    if (this.stoppingSessions.has(id)) throw new Error('SESSION_STOP_IN_PROGRESS');
    const session = this.requireOwnedSession(userId, id);
    if (this.db) assertManagedSessionAccess(this.db, userId, id, session.launchPlan.cwd);
  }

  takeoverSession(userId: string, id: string): void {
    if (this.stoppingSessions.has(id)) throw new Error('SESSION_STOP_IN_PROGRESS');
    const session = this.requireOwnedSession(userId, id);
    this.writerLeases.takeover({ userId, sessionId: id, workspace: session.launchPlan.cwd });
    this.invalidateWriter(session);
    this.noteManualInput(userId, id);
  }

  /** Called immediately before actual manual input; hooks after it are no longer task-specific evidence. */
  noteManualInput(userId: string, id: string): void {
    this.requireOwnedSession(userId, id);
    if (this.db) new TaskDispatchEvidenceRepository(this.db, userId).markManualIntervention(id);
  }

  cancelProgrammaticInput(userId: string, id: string): void {
    if (this.stoppingSessions.has(id)) throw new Error('SESSION_STOP_IN_PROGRESS');
    this.invalidateWriter(this.requireOwnedSession(userId, id));
  }

  private invalidateWriter(session: GateASession): void {
    this.writerGenerations.set(session.id, (this.writerGenerations.get(session.id) ?? 0) + 1);
    this.writerLeases.revokeSession(session.userId, session.id);
  }

  private requireOwnedSession(userId: string, id: string): GateASession {
    const session = this.requireSession(id);
    if (session.userId !== userId) throw new Error("SESSION_NOT_FOUND");
    return session;
  }

  private assertRuntimeInputAuthorized(session: GateASession): void {
    this.runtimeInputAuthorizer?.(session);
  }

  async recoverForgeBadgerSessions(input: RecoverSessionsInput): Promise<RecoveryResult> {
    const names = await this.backend.listSessions();
    const indexed = await this.recoveryStore.listSessions();
    const indexedByRuntimeSessionName = new Map(indexed.map((session) => [session.runtimeSessionName, session]));
    const recovered: GateASession[] = [];
    const killedOrphans: string[] = [];
    // Inventory succeeded: absent durable runtime records cannot be recovered.
    // This also handles pre-Session-Server records without touching old host processes.
    const liveNames = new Set(names);
    for (const stored of indexed) {
      if (!liveNames.has(stored.runtimeSessionName)) {
        await this.recoveryStore.markSessionLost?.(stored.id, stored.userId);
        // The runtime is verifiably absent from the daemon; a pending
        // confirmation would block deletion forever if its daemon instance is
        // gone, so revoke it.
        this.revokePendingRuntimeConfirmation(stored.userId, stored.id);
      }
    }

    for (const runtimeSessionName of names) {
      if (!isForgeBadgerSessionName(runtimeSessionName, this.sessionPrefix)) {
        continue;
      }

      const indexedSession = indexedByRuntimeSessionName.get(runtimeSessionName);
      if (!indexedSession) {
        await this.backend.killSession(runtimeSessionName);
        killedOrphans.push(runtimeSessionName);
        continue;
      }

      if (this.sessions.has(indexedSession.id)) {
        continue;
      }

      const now = new Date().toISOString();
      const attachToken = indexedSession.attachToken ?? randomUUID();
      const session: GateASession = {
        id: indexedSession.id,
        userId: indexedSession.userId || input.userId,
        attachToken,
        runtimeSessionName,
        launchPlan: indexedSession.launchPlan || createFallbackLaunchPlan(input.cwd, indexedSession.id),
        status: "detached",
        createdAt: indexedSession.createdAt || now,
        updatedAt: now
      };
      this.sessions.set(session.id, session);
      if (!indexedSession.attachToken) {
        await this.recoveryStore.upsertSession({
          ...indexedSession,
          attachToken
        });
      }
      recovered.push(session);
    }

    return { recovered, killedOrphans };
  }

  private requireSession(id: string): GateASession {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error(`Unknown session: ${id}`);
    }
    return session;
  }

  private updateSession(
    id: string,
    patch: Partial<Pick<GateASession, "status" | "error">>
  ): GateASession {
    const session = this.requireSession(id);
    const oldStatus = session.status;
    const next = {
      ...session,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    this.sessions.set(id, next);
    if (patch.status && patch.status !== oldStatus && this.eventBus) {
      this.eventBus.emitEvent({
        type: "session_status_changed",
        userId: session.userId,
        sessionId: id,
        oldStatus,
        newStatus: patch.status
      });
    }
    return next;
  }
}

function adapterFromLaunchCommand(command: string): AdapterId | undefined {
  const executable = basename(command);
  return isAdapterId(executable) ? executable : undefined;
}

/**
 * Runtime session name: `fb-{user8}-{sessionId}` (prefix configurable via
 * FORGEBADGER_SESSION_PREFIX), persisted in runtime_session_name.
 */
export function buildRuntimeSessionName(userId: string, sessionId: string, sessionPrefix = "fb-"): string {
  return `${normalizeSessionPrefix(sessionPrefix)}${shortId(userId)}-${sanitizeId(sessionId)}`;
}

function shortId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 8);
}

function sanitizeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "");
}

function isForgeBadgerSessionName(sessionName: string, sessionPrefix: string): boolean {
  return sessionName.startsWith(sessionPrefix);
}

function normalizeSessionPrefix(value = "fb-"): string {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]/g, "");
  return sanitized || "fb-";
}

export function createFallbackLaunchPlan(
  cwd: string,
  sessionId: string,
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  } = {}
): LaunchPlan {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const command = platform === "win32"
    ? env.ComSpec?.trim() || env.COMSPEC?.trim() || "cmd.exe"
    : env.SHELL?.trim() || "sh";
  return {
    command,
    args: [],
    cwd,
    env: { FORGEBADGER_SESSION_ID: sessionId },
    secretEnvNames: [],
    credentialMode: "host_environment"
  };
}

function fallbackStoppedSession(id: string, runtimeSessionName: string, userId = ""): GateASession {
  const now = new Date().toISOString();
  return {
    id,
    userId,
    attachToken: "",
    runtimeSessionName,
    launchPlan: createFallbackLaunchPlan(process.cwd(), id),
    status: "exited",
    createdAt: now,
    updatedAt: now
  };
}
