import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SHELL_COMMAND_DEFAULT_TIMEOUT_MS, SHELL_COMMAND_MAX_LENGTH, SHELL_COMMAND_MAX_TIMEOUT_MS } from '../shell-command-execution.js';
import { safeResolve } from '../../lib/safe-resolve.js';
import { AgentError } from './types.js';
import { PROTECTED_CLI_CONFIG_DIRECTORIES, PROTECTED_CLI_CONFIG_FILES, type CheckSandboxPlan } from './command-sandbox.js';
import type { Database } from '../../db/types.js';

/**
 * Fleet workspace file and command helpers. Fleet runs edit and verify files
 * inside the fleet's git worktree (goal-workspace.ts), never the real
 * project. Paths are always workspace-relative and guarded by safeResolve
 * plus per-component symlink checks, mirroring the development workspace guards.
 */

const MAX_FILE_BYTES = 512 * 1024;
const MAX_READ_BYTES = 512 * 1024;
const MAX_DIFF_LINES = 2000;

const sandboxBases = new WeakMap<Database, string>();

/**
 * State root next to which the fleet worktrees live. Production uses
 * `<FORGEBADGER_STATE_DIR>/goal-sandboxes`; file-backed test databases fall
 * back to a sibling of the database file, in-memory ones to a per-database
 * private temp directory (cached, 0700).
 */
export function goalSandboxBase(db: Database): string {
  const existing = sandboxBases.get(db);
  if (existing) return existing;
  const fromEnv = process.env.FORGEBADGER_STATE_DIR;
  const raw = fromEnv
    ? path.join(fromEnv, 'goal-sandboxes')
    : db.name && db.name !== ':memory:'
      ? path.join(path.dirname(path.resolve(db.name)), 'goal-sandboxes')
      : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'forgebadger-goal-sandboxes-')), 'sandboxes');
  fs.mkdirSync(raw, { recursive: true, mode: 0o700 });
  const base = fs.realpathSync(raw);
  fs.chmodSync(base, 0o700);
  sandboxBases.set(db, base);
  return base;
}

/** sandbox-relative path resolution with traversal, absolute and symlink-escape rejection. */
export function sandboxPath(root: string, relative: string): string {
  if (typeof relative !== 'string' || !relative.trim()) throw new AgentError('COPILOT_GOAL_PATH_INVALID', 'A non-empty sandbox-relative path is required');
  const resolved = safeResolve(root, relative);
  let current = fs.realpathSync(root);
  for (const part of relative.split(/[\\/]+/u)) {
    if (!part || part === '.') continue;
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new AgentError('COPILOT_GOAL_PATH_INVALID', `Symbolic links are not allowed inside the goal sandbox: ${relative}`);
    } catch (error) {
      if (error instanceof AgentError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return resolved;
}

/**
 * Paths goal file tools must never touch. Git metadata (`.git` is a gitdir
 * pointer inside a worktree) and CLI configuration that a dispatched CLI
 * would execute from (hooks, MCP servers, plugins) are owner territory.
 */
const PROTECTED_CLI_CONFIG = new Set<string>(PROTECTED_CLI_CONFIG_FILES);
const PROTECTED_CLI_DIRECTORIES = PROTECTED_CLI_CONFIG_DIRECTORIES.map(directory => `${directory}/`);

function assertGoalToolPath(relative: string, write: boolean): void {
  const normalized = relative.replace(/\\/gu, '/').split('/').filter(part => part && part !== '.').join('/');
  if (normalized.split('/').some(part => part.toLowerCase() === '.git'))
    throw new AgentError('COPILOT_GOAL_PATH_INVALID', `Git metadata is not accessible to goal file tools: ${relative}`);
  const lower = normalized.toLowerCase();
  if (write && (PROTECTED_CLI_CONFIG.has(lower) || PROTECTED_CLI_DIRECTORIES.some(prefix => lower.startsWith(prefix))))
    throw new AgentError('COPILOT_GOAL_PATH_INVALID', `CLI configuration cannot be written by goal file tools: ${relative}`);
}

export function readSandboxFile(sandboxDir: string, relative: string, offset = 0, limit?: number): { path: string; content: string; totalLines: number; truncated: boolean } {
  assertGoalToolPath(relative, false);
  const target = sandboxPath(sandboxDir, relative);
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new AgentError('COPILOT_GOAL_PATH_INVALID', 'Not a regular file');
    if (stat.size > MAX_READ_BYTES) throw new AgentError('COPILOT_GOAL_FILE_TOO_LARGE', `Sandbox files are limited to ${MAX_READ_BYTES} bytes`);
    const buffer = Buffer.allocUnsafe(stat.size);
    let read = 0;
    while (read < buffer.length) { const count = fs.readSync(fd, buffer, read, buffer.length - read, null); if (!count) break; read += count; }
    if (buffer.subarray(0, read).includes(0)) throw new AgentError('COPILOT_GOAL_PATH_INVALID', 'Binary files cannot be read as text');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, read));
    const lines = text.split('\n');
    const start = Math.max(0, offset);
    const end = limit === undefined ? lines.length : Math.min(lines.length, start + Math.max(1, limit));
    return { path: relative, content: lines.slice(start, end).join('\n'), totalLines: lines.length, truncated: end < lines.length };
  } finally { fs.closeSync(fd); }
}

export function writeSandboxFile(sandboxDir: string, relative: string, content: string): { path: string; bytes: number } {
  if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new AgentError('COPILOT_GOAL_FILE_TOO_LARGE', `Sandbox file writes are limited to ${MAX_FILE_BYTES} bytes`);
  assertGoalToolPath(relative, true);
  const target = sandboxPath(sandboxDir, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target) && !fs.lstatSync(target).isFile()) throw new AgentError('COPILOT_GOAL_PATH_INVALID', 'Target exists and is not a regular file');
  fs.writeFileSync(target, content);
  return { path: relative, bytes: Buffer.byteLength(content) };
}

export function editSandboxFile(sandboxDir: string, relative: string, oldString: string, newString: string): { path: string; replacements: number } {
  if (!oldString) throw new AgentError('COPILOT_GOAL_INPUT_INVALID', 'old_string must be non-empty');
  if (Buffer.byteLength(oldString) > MAX_FILE_BYTES || Buffer.byteLength(newString) > MAX_FILE_BYTES)
    throw new AgentError('COPILOT_GOAL_FILE_TOO_LARGE', `Edit strings are limited to ${MAX_FILE_BYTES} bytes`);
  assertGoalToolPath(relative, true);
  if (oldString === newString) return { path: relative, replacements: 0 };
  const { content } = readSandboxFile(sandboxDir, relative);
  const occurrences = content.split(oldString).length - 1;
  if (occurrences === 0) throw new AgentError('COPILOT_GOAL_EDIT_NO_MATCH', `old_string was not found in ${relative}`);
  if (occurrences > 1) throw new AgentError('COPILOT_GOAL_EDIT_AMBIGUOUS', `old_string matches ${occurrences} locations in ${relative}; provide more context`);
  return { ...writeSandboxFile(sandboxDir, relative, content.replace(oldString, newString)), replacements: 1 };
}

// ---------------------------------------------------------------------------
// Diff generation (minimal unified LCS diff, line based)
// ---------------------------------------------------------------------------

export function isBinary(buffer: Buffer): boolean { return buffer.subarray(0, 8192).includes(0); }

export function unifiedDiff(before: string, after: string, filePath: string): { diff: string; truncated: boolean } {
  const a = before === '' ? [] : before.replace(/\n$/u, '').split('\n');
  const b = after === '' ? [] : after.replace(/\n$/u, '').split('\n');
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
    return { diff: `--- a/${filePath}\n+++ b/${filePath}\n@@ file exceeds ${MAX_DIFF_LINES} diff lines @@\n`, truncated: true };
  }
  const width = b.length;
  const table: number[] = new Array((a.length + 1) * (b.length + 1)).fill(0);
  const index = (i: number, j: number) => i * (width + 1) + j;
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      table[index(i, j)] = a[i] === b[j] ? table[index(i + 1, j + 1)]! + 1 : Math.max(table[index(i + 1, j)]!, table[index(i, j + 1)]!);
  const hunks: string[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; }
    else if (table[index(i + 1, j)]! >= table[index(i, j + 1)]!) { hunks.push(`-${a[i]}`); i += 1; }
    else { hunks.push(`+${b[j]}`); j += 1; }
  }
  while (i < a.length) { hunks.push(`-${a[i]}`); i += 1; }
  while (j < b.length) { hunks.push(`+${b[j]}`); j += 1; }
  const header = `--- ${a.length ? `a/${filePath}` : '/dev/null'}\n+++ ${b.length ? `b/${filePath}` : '/dev/null'}\n@@ -${a.length ? 1 : 0},${a.length} +${b.length ? 1 : 0},${b.length} @@\n`;
  return { diff: header + hunks.join('\n') + '\n', truncated: false };
}

export interface GoalFileChange { path: string; status: 'added' | 'modified' | 'deleted'; diff: string; truncated: boolean }
export interface GoalMergeResult { merged: string[]; deleted: string[]; kept: string[] }

// ---------------------------------------------------------------------------
// Sandbox command execution (host shell, sandbox cwd, host environment)
// ---------------------------------------------------------------------------

export interface SandboxCommandResult { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; durationMs: number; truncated: boolean }

const COMMAND_OUTPUT_CAP = 48 * 1024;

/**
 * Minimal command environment. The model controls the command line, so the
 * child must never see gateway secrets: start from a small name allowlist and
 * drop anything FORGEBADGER_* or KEY/SECRET/TOKEN/PASSWORD-named regardless.
 */
const COMMAND_ENV_ALLOWLIST = new Set(['PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'USER', 'LOGNAME', 'TMPDIR', 'SHELL',
  'SystemRoot', 'COMSPEC', 'TEMP', 'TMP', 'ProgramData']);
const COMMAND_ENV_DENIED = /FORGEBADGER_|KEY|SECRET|TOKEN|PASSWORD/iu;

export function sandboxCommandEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (!COMMAND_ENV_ALLOWLIST.has(name)) continue;
    if (COMMAND_ENV_DENIED.test(name)) continue;
    env[name] = value;
  }
  return env;
}

/**
 * Run a shell command with the sandbox as cwd. Reuses the shell-command
 * length/timeout ceilings (default 5 min, max 10 min) and the 48 KiB output
 * truncation convention. Without an isolation plan the command runs on the
 * host with a minimal, secret-free environment; with one (see
 * command-sandbox.ts) it runs inside the macOS sandbox.
 */
export function runSandboxCommand(cwd: string, command: string, timeoutMs?: number, signal?: AbortSignal, isolation?: CheckSandboxPlan): Promise<SandboxCommandResult> {
  const trimmed = command.trim();
  if (!trimmed) return Promise.reject(new AgentError('COPILOT_GOAL_INPUT_INVALID', 'command must be non-empty'));
  if (trimmed.length > SHELL_COMMAND_MAX_LENGTH) return Promise.reject(new AgentError('COPILOT_GOAL_INPUT_INVALID', `command exceeds ${SHELL_COMMAND_MAX_LENGTH} characters`));
  const limit = timeoutMs === undefined ? SHELL_COMMAND_DEFAULT_TIMEOUT_MS : Math.min(SHELL_COMMAND_MAX_TIMEOUT_MS, Math.max(1, Math.trunc(timeoutMs)));
  const started = Date.now();
  return new Promise(resolve => {
    // An isolation plan already wraps the command in `sandbox-exec ... /bin/sh -c`; it execs in place,
    // so the child stays the leader of its own process group either way.
    const child = isolation
      ? spawn(isolation.file, isolation.args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: isolation.env })
      : spawn(trimmed, { cwd, shell: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: sandboxCommandEnv() });
    let stdout = ''; let stderr = ''; let truncated = false;
    const cap = (value: string) => {
      if (Buffer.byteLength(value) <= COMMAND_OUTPUT_CAP) return value;
      truncated = true;
      return value.slice(-COMMAND_OUTPUT_CAP);
    };
    child.stdout.on('data', chunk => { stdout = cap(stdout + (chunk as Buffer).toString()); });
    child.stderr.on('data', chunk => { stderr = cap(stderr + (chunk as Buffer).toString()); });
    let settled = false;
    const finish = (result: Omit<SandboxCommandResult, 'durationMs' | 'truncated'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ ...result, truncated, durationMs: Date.now() - started });
    };
    const kill = () => { try { if (process.platform !== 'win32') process.kill(-child.pid!, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* already gone */ } };
    const timer = setTimeout(() => { kill(); finish({ exitCode: null, stdout, stderr, timedOut: true }); }, limit);
    timer.unref?.();
    const onAbort = () => { kill(); finish({ exitCode: null, stdout, stderr, timedOut: false }); };
    signal?.addEventListener('abort', onAbort, { once: true });
    // Isolated runs reap background children once the command itself exits. This must hang off
    // 'exit': 'close' waits for the pipes, which a lingering child keeps open.
    // One signal is not enough: a member that is mid-fork when it lands leaves a child behind, so repeat
    // until the group is empty (ESRCH).
    if (isolation) child.on('exit', code => {
      // A child that left the group (setsid) still holds the pipes, so 'close' would wait for it:
      // after a short drain, report the command's own exit status.
      setTimeout(() => {
        if (settled) return;
        child.stdout.destroy(); child.stderr.destroy();
        finish({ exitCode: code, stdout, stderr, timedOut: false });
      }, 1_000).unref?.();
      const pid = child.pid!;
      const reap = (attempt: number) => {
        try { process.kill(-pid, 'SIGKILL'); } catch { return; }
        if (attempt < 20) setTimeout(reap, Math.min(25 * 2 ** attempt, 1_000), attempt + 1).unref?.();
      };
      reap(0);
    });
    child.on('error', () => finish({ exitCode: null, stdout, stderr, timedOut: false }));
    child.on('close', code => finish({ exitCode: code, stdout, stderr, timedOut: false }));
  });
}
