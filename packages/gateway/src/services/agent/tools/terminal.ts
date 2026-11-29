/**
 * Terminal tool for the Copilot harness — the "terminal" seam.
 *
 * `terminal_run` executes a shell command and returns exit code + output.
 * By default it uses a short-lived session per command; with
 * `persistent: true` it opens (or reuses) the project's one persistent
 * Copilot shell, retaining cwd/env across commands.
 *
 * It is an `operate`-risk tool routed through the platform command catalog
 * (terminal.run, effect: external), so it inherits intent/receipt idempotency
 * and restricted-run gating automatically. While a command runs, the
 * workspace writer lease makes the browser terminal read-only; the owner can
 * take over at any time, which transfers control with userTookOver=true. A
 * persistent command may still be running.
 */
import { z } from "zod";
import type { AgentTool } from "../tool-registry.js";
import { SHELL_COMMAND_MAX_LENGTH, SHELL_COMMAND_MAX_TIMEOUT_MS } from "../../shell-command-execution.js";

const terminalRunInput = z.object({
  projectId: z.string().min(1).max(128),
  command: z.string().min(1).max(SHELL_COMMAND_MAX_LENGTH),
  timeoutMs: z.number().int().min(1).max(SHELL_COMMAND_MAX_TIMEOUT_MS).optional(),
  persistent: z.boolean().optional()
}).strict();

export function createTerminalTools(): AgentTool[] {
  return [
    {
      name: "terminal_run",
      description:
        "Run a shell command in the project's working directory. Returns { exitCode, output, timedOut, userTookOver, sessionId }. " +
        "persistent: true runs it in the project's one persistent shell (opened or reused), keeping cwd/env across calls — use it for multi-step work. " +
        "Avoid interactive commands. userTookOver=true means the owner took the terminal and the command may still be running: do not retry. " +
        "Output is redacted and capped.",
      risk: "operate",
      requiresApproval: true,
      inputSchema: terminalRunInput,
      async execute() {
        // The actual execution is delegated to the platform command catalog
        // (terminal.run) via executeAgentAction in the tool registry, which
        // applies idempotency / restricted-run gating.
        throw new Error("terminal_run must be dispatched through the platform command catalog");
      }
    }
  ];
}
