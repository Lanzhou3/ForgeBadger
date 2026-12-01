import type { AcpSessionDetail } from "@/lib/acp-api";

/**
 * A session action the *client* owns, surfaced in the slash palette next to the
 * agent's own commands.
 *
 * ACP adapters deliberately do not publish `/quit`, `/exit` or `/resume`: in
 * ACP those are client responsibilities — closing the agent process and
 * loading a stored conversation (`session/load`) — not prompts, so there is no
 * agent-side command to advertise. Typing them at the agent would just send the
 * word "quit" to the model (verified against pi-acp, which falls through to
 * `session.prompt` for unknown commands). These entries therefore execute the
 * matching action locally and never reach the wire as text.
 */
export interface AcpHostCommand {
  /** Canonical trigger, without the slash. */
  name: string;
  /** Other spellings that mean the same thing. */
  aliases: readonly string[];
  description: string;
  run: () => void;
}

export interface AcpHostCommandLabels {
  stopTurn: string;
  stopSession: string;
  resume: string;
  newChat: string;
  openTerminal: string;
}

export interface AcpHostCommandActions {
  stopTurn: () => void;
  stopSession: () => void;
  resume: () => void;
  newChat: () => void;
  openTerminal: () => void;
}

export type HostCommandSession = Pick<AcpSessionDetail, "live" | "canResume" | "cliId" | "status">;

/** Only the actions that make sense in the session's current state. */
export function buildHostCommands(
  session: HostCommandSession,
  labels: AcpHostCommandLabels,
  actions: AcpHostCommandActions,
): AcpHostCommand[] {
  const commands: AcpHostCommand[] = [];
  const busy =
    session.status === "running" || session.status === "awaiting_permission" || session.status === "initializing";
  if (busy) {
    commands.push({ name: "stop", aliases: ["cancel"], description: labels.stopTurn, run: actions.stopTurn });
  }
  if (session.live) {
    // The terminal TUI's /quit: end the process, keep the transcript.
    commands.push({ name: "quit", aliases: ["exit"], description: labels.stopSession, run: actions.stopSession });
  }
  if (!session.live && session.canResume) {
    commands.push({ name: "resume", aliases: [], description: labels.resume, run: actions.resume });
  }
  commands.push({ name: "new", aliases: ["new-chat"], description: labels.newChat, run: actions.newChat });
  if (session.cliId) {
    commands.push({ name: "terminal", aliases: ["shell"], description: labels.openTerminal, run: actions.openTerminal });
  }
  return commands;
}

export function filterHostCommands(commands: readonly AcpHostCommand[], query: string): AcpHostCommand[] {
  const needle = query.toLowerCase();
  return commands.filter((command) => [command.name, ...command.aliases].some((name) => name.startsWith(needle)));
}

/**
 * An exact `/name` line (no arguments) matching a host action. Used so pressing
 * Enter on `/quit` runs the action instead of shipping the word to the model.
 */
export function matchHostCommand(commands: readonly AcpHostCommand[], text: string): AcpHostCommand | undefined {
  const token = /^\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(text.trim())?.[1]?.toLowerCase();
  if (!token) return undefined;
  return commands.find((command) => command.name === token || command.aliases.includes(token));
}