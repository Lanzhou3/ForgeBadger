import { describe, expect, it, vi } from "vitest";

import { buildHostCommands, filterHostCommands, matchHostCommand, type HostCommandSession } from "./acp-host-commands";

const labels = {
  stopTurn: "Stop this turn",
  stopSession: "Close this chat",
  resume: "Resume",
  newChat: "New chat",
  openTerminal: "Open terminal",
};

function actions() {
  return {
    stopTurn: vi.fn(),
    stopSession: vi.fn(),
    resume: vi.fn(),
    newChat: vi.fn(),
    openTerminal: vi.fn(),
  };
}

const session = (extra: Partial<HostCommandSession> = {}): HostCommandSession => ({
  live: true,
  canResume: false,
  cliId: "pi",
  status: "idle",
  ...extra,
});

describe("buildHostCommands", () => {
  it("offers quit/exit for a live chat but not resume", () => {
    const commands = buildHostCommands(session(), labels, actions());
    expect(commands.map((command) => command.name)).toEqual(["quit", "new", "terminal"]);
    expect(commands[0]?.aliases).toContain("exit");
  });

  it("swaps quit for resume once the chat is stopped", () => {
    const commands = buildHostCommands(session({ live: false, canResume: true, status: "stopped" }), labels, actions());
    expect(commands.map((command) => command.name)).toEqual(["resume", "new", "terminal"]);
  });

  it("offers stop only while a turn is running", () => {
    const idle = buildHostCommands(session(), labels, actions());
    expect(idle.some((command) => command.name === "stop")).toBe(false);
    const busy = buildHostCommands(session({ status: "running" }), labels, actions());
    expect(busy[0]?.name).toBe("stop");
    expect(busy[0]?.aliases).toContain("cancel");
  });

  it("hides the terminal action for agents without a CLI", () => {
    const commands = buildHostCommands(session({ cliId: null }), labels, actions());
    expect(commands.some((command) => command.name === "terminal")).toBe(false);
  });
});

describe("matchHostCommand", () => {
  const commands = buildHostCommands(session(), labels, actions());

  it("matches the canonical name and every alias", () => {
    expect(matchHostCommand(commands, "/quit")?.name).toBe("quit");
    expect(matchHostCommand(commands, "  /EXIT  ")?.name).toBe("quit");
    expect(matchHostCommand(commands, "/new-chat")?.name).toBe("new");
  });

  it("does not hijack a prompt that merely mentions a command", () => {
    expect(matchHostCommand(commands, "/quit now please")).toBeUndefined();
    expect(matchHostCommand(commands, "quit")).toBeUndefined();
    expect(matchHostCommand(commands, "/quitcode")).toBeUndefined();
    expect(matchHostCommand(commands, "")).toBeUndefined();
  });
});

describe("filterHostCommands", () => {
  const commands = buildHostCommands(session({ status: "running" }), labels, actions());

  it("matches names and aliases by prefix", () => {
    expect(filterHostCommands(commands, "").map((command) => command.name)).toEqual(["stop", "quit", "new", "terminal"]);
    expect(filterHostCommands(commands, "e").map((command) => command.name)).toEqual(["quit"]);
    // "s" reaches /stop by name and /terminal by its /shell alias.
    expect(filterHostCommands(commands, "s").map((command) => command.name)).toEqual(["stop", "terminal"]);
    expect(filterHostCommands(commands, "zzz")).toEqual([]);
  });
});