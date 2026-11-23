/**
 * Global Antigravity CLI notification hook.
 *
 * Antigravity CLI reads global lifecycle hooks from `~/.gemini/config/hooks.json`
 * (resolved relative to `globalConfigRoot("agy")` as
 * `path.join(path.dirname(globalConfigRoot("agy")), "config")` so tests overriding
 * `ANTIGRAVITY_CLI_HOME` or `homeDir` stay hermetic without touching real `$HOME`).
 *
 * The hook file never contains a session id or attach token. The generated
 * script reads FORGEBADGER_SESSION_ID, FORGEBADGER_ATTACH_TOKEN, and
 * FORGEBADGER_GATEWAY_URL from the process environment and skips posting when
 * any of them is missing, while ALWAYS writing valid JSON to stdout as
 * required by Antigravity's hook runner.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { globalConfigRoot } from "./cli-config-target.js";

const SCRIPT_NAME = "forgebadger-agy-notify.mjs";
const HOOK_FILE = "hooks.json";

export interface AgyNotificationSettingsOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Ensures the global Antigravity lifecycle hook script and `hooks.json` entry
 * exist and stay idempotent without disturbing user-defined top-level hook keys.
 */
export async function ensureAgyNotificationSettings(
  options: AgyNotificationSettingsOptions = {}
): Promise<{ path: string; changed: boolean }> {
  const configDir = path.join(path.dirname(globalConfigRoot("agy", options)), "config");
  const scriptPath = path.join(configDir, SCRIPT_NAME);
  const hookPath = path.join(configDir, HOOK_FILE);
  try {
    const scriptChanged = await writeIfChanged(scriptPath, forwardingScript());
    const existing = await readHookDocument(hookPath);
    if (existing === undefined) {
      console.warn(`[agy-notification-settings] existing hook file is invalid, leaving untouched: ${hookPath}`);
      return { path: hookPath, changed: scriptChanged };
    }
    const command = `node ${shellQuote(scriptPath)}`;
    const merged = mergeAgyHooks(existing, command);
    const next = `${JSON.stringify(merged, null, 2)}\n`;
    const hookChanged = await writeIfChanged(hookPath, next);
    return { path: hookPath, changed: scriptChanged || hookChanged };
  } catch (error) {
    console.warn(`[agy-notification-settings] failed to configure hooks at ${configDir}:`, error);
    return { path: hookPath, changed: false };
  }
}

function mergeAgyHooks(doc: Record<string, unknown>, command: string): Record<string, unknown> {
  const handler = { type: "command", command, timeout: 5 };
  return {
    ...doc,
    forgebadger: {
      SessionStart: [{ ...handler }],
      PreInvocation: [{ ...handler }],
      Stop: [{ ...handler }]
    }
  };
}

function forwardingScript(): string {
  return `// ForgeBadger managed lifecycle hook — do not edit by hand
const chunks = [];
let settled = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => { void finish(); });
const timer = setTimeout(() => { void finish(); }, 1000);

function mapPayload(payload) {
  const hookEventName = typeof payload.hookEventName === "string" ? payload.hookEventName : "";
  const conversationId = typeof payload.conversationId === "string" && payload.conversationId.trim()
    ? payload.conversationId
    : undefined;
  const base = {
    adapter: "agy",
    ...(conversationId ? { session_id: conversationId } : {})
  };
  if (hookEventName === "SessionStart") {
    return { ...base, hook_event_name: "SessionStart" };
  }
  if (hookEventName === "PreInvocation") {
    return { ...base, hook_event_name: "TurnStarted" };
  }
  if (hookEventName === "Stop") {
    const terminationReason = typeof payload.terminationReason === "string" ? payload.terminationReason : "";
    const errorText = typeof payload.error === "string"
      ? payload.error.trim()
      : (payload.error && typeof payload.error === "object" && typeof payload.error.message === "string"
        ? payload.error.message.trim()
        : "");
    if (terminationReason === "ERROR" || errorText) {
      return {
        ...base,
        hook_event_name: "StopFailure",
        ...(errorText ? { error: errorText } : {}),
        ...(terminationReason ? { reason: terminationReason } : {})
      };
    }
    if (terminationReason === "USER_CANCELED") {
      return {
        ...base,
        hook_event_name: "Interrupt",
        reason: terminationReason
      };
    }
    return { ...base, hook_event_name: "Stop" };
  }
  return null;
}

async function finish() {
  if (settled) return;
  settled = true;
  clearTimeout(timer);

  let payload = {};
  let parsedOk = true;
  const raw = chunks.join("");
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        payload = parsed;
      } else {
        parsedOk = false;
      }
    } catch {
      parsedOk = false;
    }
  }

  const stdoutJson = payload.hookEventName === "Stop" ? '{"decision":"stop"}\\n' : "{}\\n";

  try {
    if (!parsedOk) return;
    const gatewayUrl = process.env.FORGEBADGER_GATEWAY_URL || "";
    const sessionId = process.env.FORGEBADGER_SESSION_ID || "";
    const attachToken = process.env.FORGEBADGER_ATTACH_TOKEN || "";
    if (!gatewayUrl || !sessionId || !attachToken) return;

    const event = mapPayload(payload);
    if (!event) return;

    const response = await fetch(
      gatewayUrl.replace(/\\/+$/u, "") + "/api/v1/session-hooks/cli-notification",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forgebadger-session-id": sessionId,
          "x-forgebadger-session-token": attachToken
        },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(4500)
      }
    );
    if (!response.ok) {
      console.warn("[ForgeBadger notifications] Delivery failed (HTTP " + response.status + ").");
    }
  } catch {
    console.warn("[ForgeBadger notifications] Delivery failed: could not reach Gateway.");
  } finally {
    process.stdout.write(stdoutJson);
  }
}
`;
}

async function readHookDocument(pathname: string): Promise<Record<string, unknown> | undefined> {
  let content: string;
  try {
    content = await readFile(pathname, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return {};
    throw error;
  }
  if (!content.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(content);
    if (!isRecord(parsed)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

async function writeIfChanged(pathname: string, content: string): Promise<boolean> {
  let existing = "";
  try {
    existing = await readFile(pathname, "utf8");
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  }
  if (existing === content) return false;
  await mkdir(path.dirname(pathname), { recursive: true });
  await writeFile(pathname, content, "utf8");
  return true;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
