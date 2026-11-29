import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

import { safeResolve } from "../lib/safe-resolve.js";
import { sandboxCommandEnv } from "./agent/goal-sandbox.js";
import { FORGEBADGER_OPENCODE_PLUGIN_RELATIVE } from "./opencode-notification-settings.js";

export const WORKSPACE_CONFIG_FILENAME = "forgebadger.json";
const MAX_CONFIG_BYTES = 64 * 1024;
const SETUP_COMMAND_TIMEOUT_MS = 120_000;
const SETUP_COMMAND_MAX_BUFFER = 1024 * 1024;

const PROTECTED_HOOK_PATHS = new Set([
  ".claude/settings.local.json",
  ".codex/hooks.json",
  ".codex/hooks/forgebadger-notify.mjs",
  FORGEBADGER_OPENCODE_PLUGIN_RELATIVE.toLowerCase(),
]);

function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/gu, "/").replace(/\/+$/u, "");
}

export function assertSafeWorkspaceRelativePath(raw: string): string {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) {
    throw new Error(`Invalid workspace relative path: ${String(raw)}`);
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[a-zA-Z]:/u.test(trimmed)) {
    throw new Error(`Workspace path must be relative: ${raw}`);
  }
  const normalized = normalizeRelPath(trimmed);
  const parts = normalized.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`Workspace path cannot contain empty or traversal segments: ${raw}`);
  }
  if (parts.some((part) => part.toLowerCase() === ".git")) {
    throw new Error(`Workspace path cannot target .git metadata: ${raw}`);
  }
  const lower = normalized.toLowerCase();
  if (PROTECTED_HOOK_PATHS.has(lower) || lower === WORKSPACE_CONFIG_FILENAME) {
    throw new Error(`Workspace path targets protected ForgeBadger file: ${raw}`);
  }
  return normalized;
}

const safeRelativePathSchema = z
  .string()
  .min(1)
  .max(240)
  .transform((value, ctx) => {
    try {
      return assertSafeWorkspaceRelativePath(value);
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: error instanceof Error ? error.message : "Invalid relative path",
      });
      return z.NEVER;
    }
  });

const previewUrlSchema = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => {
    try {
      const url = new URL(value);
      if (url.protocol !== "http:" && url.protocol !== "https:") return false;
      const host = url.hostname.toLowerCase();
      return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    } catch {
      return false;
    }
  }, "previewUrl must be a loopback http(s) URL (localhost / 127.0.0.1 / ::1)");

export const workspaceConfigSchema = z
  .object({
    version: z.literal(1).optional(),
    sharedPaths: z.array(safeRelativePathSchema).max(32).optional(),
    copyPaths: z.array(safeRelativePathSchema).max(32).optional(),
    setupCommand: z.string().trim().min(1).max(1000).optional(),
    settleCommand: z.string().trim().min(1).max(1000).optional(),
    previewUrl: previewUrlSchema.optional(),
    poolSize: z.number().int().min(0).max(3).optional(),
  })
  .strict();

export type WorkspaceConfig = z.infer<typeof workspaceConfigSchema>;

export interface WorkspaceConfigInspection {
  present: boolean;
  config: WorkspaceConfig | null;
  error?: string;
}

export function readWorkspaceConfig(projectRoot: string): WorkspaceConfigInspection {
  const candidatePath = path.join(path.resolve(projectRoot), WORKSPACE_CONFIG_FILENAME);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(candidatePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { present: false, config: null };
    }
    return {
      present: true,
      config: null,
      error: error instanceof Error ? error.message : "Failed to inspect forgebadger.json",
    };
  }

  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { present: true, config: null, error: "forgebadger.json must be a regular non-symlink file" };
  }

  let configPath: string;
  try {
    configPath = safeResolve(projectRoot, WORKSPACE_CONFIG_FILENAME);
  } catch (error) {
    return {
      present: true,
      config: null,
      error: error instanceof Error ? error.message : "Invalid project root",
    };
  }
  if (stat.size > MAX_CONFIG_BYTES) {
    return { present: true, config: null, error: `forgebadger.json exceeds ${MAX_CONFIG_BYTES} bytes` };
  }

  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    const validated = workspaceConfigSchema.safeParse(parsed);
    if (!validated.success) {
      return {
        present: true,
        config: null,
        error: validated.error.issues.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`).join("; "),
      };
    }
    return { present: true, config: validated.data };
  } catch (error) {
    return {
      present: true,
      config: null,
      error: error instanceof Error ? error.message : "Invalid forgebadger.json",
    };
  }
}

function isWithinCanonicalRoot(canonicalRoot: string, candidateRealPath: string): boolean {
  const rel = path.relative(canonicalRoot, candidateRealPath);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

export interface MaterializedWorkspacePathsResult {
  linked: string[];
  copied: string[];
  warnings: string[];
}

export function materializeWorkspacePaths(
  sourceRoot: string,
  worktreePath: string,
  config: WorkspaceConfig,
): MaterializedWorkspacePathsResult {
  const canonicalSource = fs.realpathSync(sourceRoot);
  const canonicalWorktree = fs.realpathSync(worktreePath);
  const linked: string[] = [];
  const copied: string[] = [];
  const warnings: string[] = [];

  for (const rel of config.sharedPaths ?? []) {
    try {
      const normalized = assertSafeWorkspaceRelativePath(rel);
      const src = safeResolve(canonicalSource, normalized);
      const dst = safeResolve(canonicalWorktree, normalized);
      if (!fs.existsSync(src)) continue;
      try {
        fs.lstatSync(dst);
        // Never overwrite tracked or already-existing paths inside the worktree.
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const realSrc = fs.realpathSync(src);
      if (!isWithinCanonicalRoot(canonicalSource, realSrc)) {
        warnings.push(`Skipped sharedPath outside project root: ${normalized}`);
        continue;
      }
      const srcStat = fs.statSync(realSrc);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const symlinkType = process.platform === "win32" && srcStat.isDirectory() ? "junction" : srcStat.isDirectory() ? "dir" : "file";
      fs.symlinkSync(realSrc, dst, symlinkType);
      linked.push(normalized);
    } catch (error) {
      warnings.push(`Failed to link sharedPath ${rel}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  for (const rel of config.copyPaths ?? []) {
    try {
      const normalized = assertSafeWorkspaceRelativePath(rel);
      const src = safeResolve(canonicalSource, normalized);
      const dst = safeResolve(canonicalWorktree, normalized);
      let srcLstat: fs.Stats;
      try {
        srcLstat = fs.lstatSync(src);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (srcLstat.isSymbolicLink()) {
        warnings.push(`Skipped symlink copyPath: ${normalized}`);
        continue;
      }
      const realSrc = fs.realpathSync(src);
      if (!isWithinCanonicalRoot(canonicalSource, realSrc)) {
        warnings.push(`Skipped copyPath outside project root: ${normalized}`);
        continue;
      }
      try {
        fs.lstatSync(dst);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(src, dst, { recursive: true, dereference: false, errorOnExist: true });
      copied.push(normalized);
    } catch (error) {
      warnings.push(`Failed to copy copyPath ${rel}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { linked, copied, warnings };
}

export interface WorkspaceSetupCommandResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
}

export function runWorkspaceSetupCommand(
  worktreePath: string,
  command: string,
): Promise<WorkspaceSetupCommandResult> {
  const canonicalWorktree = fs.realpathSync(worktreePath);
  const file = process.platform === "win32" ? (process.env.COMSPEC || "cmd.exe") : "/bin/sh";
  const args = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-lc", command];
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        cwd: canonicalWorktree,
        env: sandboxCommandEnv(),
        timeout: SETUP_COMMAND_TIMEOUT_MS,
        maxBuffer: SETUP_COMMAND_MAX_BUFFER,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        const combined = [stdout, stderr].filter(Boolean).join("\n").trim().slice(0, 8000);
        if (!error) {
          resolve({ ok: true, exitCode: 0, output: combined });
          return;
        }
        const execError = error as Error & { code?: number | string | null };
        const exitCode = typeof execError.code === "number" ? execError.code : null;
        resolve({
          ok: false,
          exitCode,
          output: combined || error.message,
        });
      },
    );
  });
}
