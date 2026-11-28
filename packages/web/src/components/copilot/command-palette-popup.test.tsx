// @vitest-environment jsdom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import * as api from "@/lib/copilot-api";
import { CommandPalettePopup, useCommandPalette } from "./command-palette-popup";

vi.mock("@/lib/copilot-api", async (original) => ({
  ...await original<typeof import("@/lib/copilot-api")>(),
  listCopilotCommands: vi.fn(),
}));

let client: QueryClient;
let applied: string[];

const COMMANDS: api.CopilotCommandInfo[] = [
  { name: "help", usage: "/help", description: "Show help", category: "info" },
  { name: "model", usage: "/model [名称]", description: "Show model", category: "model" },
  { name: "status", usage: "/status", description: "Show status", category: "session" },
  { name: "stop", usage: "/stop", description: "Stop run", category: "session" },
];

/** Minimal real wiring: a controlled textarea plus the popup above it. */
function Harness() {
  const [input, setInput] = useState("");
  const palette = useCommandPalette(input, (text) => {
    applied.push(text);
    setInput(text);
  });
  return (
    <div className="relative">
      <CommandPalettePopup view={palette.view} onHoverItem={palette.hoverItem} onPickItem={palette.pickItem} />
      <textarea
        aria-label="composer"
        value={input}
        onChange={(event) => setInput(event.target.value)}
        onKeyDown={(event) => {
          palette.handleTextareaKeyDown(event);
        }}
      />
    </div>
  );
}

function type(text: string) {
  const composer = screen.getByLabelText("composer");
  fireEvent.change(composer, { target: { value: text } });
}

function pressKey(key: string) {
  fireEvent.keyDown(screen.getByLabelText("composer"), { key });
}

beforeEach(() => {
  cleanup();
  vi.resetAllMocks();
  applied = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(api.listCopilotCommands).mockResolvedValue({ commands: COMMANDS });
});

afterEach(() => {
  client.clear();
});

function mount() {
  return render(
    <LanguageProvider>
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>
    </LanguageProvider>,
  );
}

it("opens the palette on '/' and lists all commands grouped by category", async () => {
  mount();
  type("/");
  const palette = await screen.findByTestId("command-palette");
  expect(palette.textContent).toContain("help");
  expect(palette.textContent).toContain("status");
  expect(palette.textContent).toContain("查看或切换当前模型");
  expect(palette.textContent).not.toContain("goal");
  // Category headers in fixed order: 对话 before 模型 before 信息.
  const sessionHeader = (await screen.findAllByText("对话")).find((el) => el.tagName === "P")!;
  const modelHeader = (await screen.findAllByText("模型")).find((el) => el.tagName === "P")!;
  expect(sessionHeader.compareDocumentPosition(modelHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("fuzzy-filters '/st' down to status/stop and ranks exact/prefix hits first", async () => {
  mount();
  type("/st");
  const palette = await screen.findByTestId("command-palette");
  expect(palette.textContent).toContain("status");
  expect(palette.textContent).toContain("stop");
  expect(palette.textContent).not.toContain("help");

  type("/stop");
  const names = Array.from(palette.querySelectorAll("button")).map((button) => button.textContent);
  expect(names[0]).toContain("/stop");
});

it("moves the highlight with arrows and applies '/status ' on Enter", async () => {
  mount();
  type("/st");
  await screen.findByTestId("command-palette");
  pressKey("ArrowDown");
  const active = screen.getAllByRole("option").find((option) => option.getAttribute("aria-selected") === "true")!;
  expect(active.textContent).toContain("/status");
  pressKey("Enter");
  expect(applied).toEqual(["/status "]);
  // Palette collapses into the usage-hint phase for the applied command.
  expect((await screen.findByTestId("command-usage-hint")).textContent).toContain("/status");
});

it("applies the highlighted command on Tab as well", async () => {
  mount();
  type("/mo");
  await screen.findByTestId("command-palette");
  pressKey("Tab");
  expect(applied).toEqual(["/model "]);
});

it("closes on Escape and reopens when the input changes again", async () => {
  mount();
  type("/m");
  await screen.findByTestId("command-palette");
  pressKey("Escape");
  expect(screen.queryByTestId("command-palette")).toBeNull();
  type("/mo");
  expect(await screen.findByTestId("command-palette")).toBeTruthy();
});

it("hides the palette after a space and shows a one-line usage hint instead", async () => {
  mount();
  type("/model ");
  expect(screen.queryByTestId("command-palette")).toBeNull();
  const hint = await screen.findByTestId("command-usage-hint");
  expect(hint.textContent).toContain("/model [名称]");
  expect(hint.textContent).toContain("查看或切换当前模型");
});

it("shows the no-match empty state for unknown commands", async () => {
  mount();
  type("/xyz");
  const palette = await screen.findByTestId("command-palette");
  expect(palette.textContent).toContain("无匹配命令");
  expect(palette.querySelectorAll("button").length).toBe(0);
});

it("falls back to the server description when no localized copy exists", async () => {
  vi.mocked(api.listCopilotCommands).mockResolvedValue({
    commands: [{ name: "brandnew", usage: "/brandnew", description: "Server-provided English text", category: "info" }],
  });
  mount();
  type("/b");
  const palette = await screen.findByTestId("command-palette");
  expect(palette.textContent).toContain("Server-provided English text");
});
