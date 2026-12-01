// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AcpImageRef, AcpSessionDetail } from "@/lib/acp-api";
import type { AcpHostCommand } from "./acp-host-commands";
import { AcpComposer } from "./AcpComposer";

const toastError = vi.fn();
vi.mock("@/lib/toast", () => ({ toast: { error: (message: string) => toastError(message), success: vi.fn() } }));
vi.mock("@/hooks/use-language", () => ({
  useLanguage: () => ({ language: "en", t: (key: string) => key }),
}));

function detail(extra: Partial<AcpSessionDetail> = {}): AcpSessionDetail {
  return {
    id: "s1", projectId: "p", projectName: "P", agentId: "pi", agentLabel: "PI", cliId: "pi", title: "",
    status: "idle", workingDir: "/w", workspaceKind: "project", live: true, canResume: false,
    pendingPermissionCount: 0, queuedCount: 0, turnCount: 0, createdAt: 1, updatedAt: 1, lastActivityAt: 1,
    revision: 1, remoteSessionId: "r", capabilities: { loadSession: true, image: true, embeddedContext: false },
    authMethods: [], modes: null, models: null, configOptions: [], commands: [], plan: null, usage: null,
    queue: [], activeTurnId: null, turnStartedAt: null, timeline: [], timelineComplete: true, ...extra,
  };
}

function renderComposer(overrides: { detail?: AcpSessionDetail; draft?: string; images?: AcpImageRef[]; hostCommands?: AcpHostCommand[] } = {}) {
  const onSend = vi.fn();
  const onImagesChange = vi.fn();
  const props = {
    detail: overrides.detail ?? detail(),
    draft: overrides.draft ?? "",
    images: overrides.images ?? [],
    hostCommands: overrides.hostCommands ?? [],
    onDraftChange: vi.fn(),
    onImagesChange,
    textareaRef: createRef<HTMLTextAreaElement>(),
    onSend,
    onCancel: vi.fn(),
    onRemoveQueued: vi.fn(),
    onSetMode: vi.fn(),
    onSetModel: vi.fn(),
    onSetConfig: vi.fn(),
    sending: false,
    cancelling: false,
  };
  const view = render(<AcpComposer {...props} />);
  return { ...view, onSend, onImagesChange, props };
}

const thinkingConfig = {
  id: "thought_level",
  name: "Thinking",
  category: "thought_level",
  currentValue: "medium",
  options: ["off", "medium", "high"].map((id) => ({ id, name: `Thinking: ${id}` })),
};

describe("AcpComposer", () => {
  afterEach(() => {
    cleanup();
    toastError.mockClear();
  });

  it("renders one thinking picker for agents that publish thinking twice", () => {
    renderComposer({
      detail: detail({
        modes: {
          currentId: "medium",
          available: ["off", "medium", "high"].map((id) => ({ id, name: `Thinking: ${id}` })),
        },
        configOptions: [thinkingConfig],
      }),
    });
    expect(screen.getByTitle("Mode")).toBeTruthy();
    expect(screen.queryByTitle("Thinking")).toBeNull();
  });

  it("lists every published command in the palette", () => {
    const commands = Array.from({ length: 33 }, (_, index) => ({
      name: `cmd-${index}`,
      description: `Command ${index}`,
    }));
    renderComposer({ detail: detail({ commands }), draft: "/" });
    expect(screen.getAllByRole("option")).toHaveLength(33);
    expect(screen.getByText("/cmd-32")).toBeTruthy();
  });

  it("attaches a pasted image", async () => {
    const { onImagesChange } = renderComposer();
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" });
    fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files: [file] } });
    await waitFor(() => expect(onImagesChange).toHaveBeenCalledWith([{ mimeType: "image/png", data: "iVBORw==" }]));
  });

  it("says so instead of silently dropping an image the agent cannot take", () => {
    const { onImagesChange } = renderComposer({
      detail: detail({ capabilities: { loadSession: true, image: false, embeddedContext: false } }),
    });
    const file = new File([new Uint8Array([1])], "shot.png", { type: "image/png" });
    fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files: [file] } });
    expect(onImagesChange).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith("PI can't take images");
  });

  it("sends an image-only message and shows the attachment with a remove button", () => {
    const image = { mimeType: "image/png", data: "iVBORw==" };
    const { onSend, props } = renderComposer({ images: [image] });
    expect(screen.getByLabelText("Attached images")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Remove image"));
    expect(props.onImagesChange).toHaveBeenCalledWith([]);
    fireEvent.click(screen.getByLabelText("Send"));
    expect(onSend).toHaveBeenCalledWith("");
  });

  it("lists session actions the agent never publishes, with their aliases", () => {
    const run = vi.fn();
    renderComposer({
      draft: "/",
      hostCommands: [
        { name: "quit", aliases: ["exit"], description: "Close this chat", run },
        { name: "new", aliases: [], description: "New chat", run },
      ],
      detail: detail({ commands: [{ name: "compact", description: "Compact" }] }),
    });
    expect(screen.getByText("Session actions")).toBeTruthy();
    expect(screen.getByText("/quit")).toBeTruthy();
    expect(screen.getByText("/exit")).toBeTruthy();
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("runs a host action instead of sending the command to the agent", () => {
    const run = vi.fn();
    const { onSend } = renderComposer({
      draft: "/quit",
      hostCommands: [{ name: "quit", aliases: ["exit"], description: "Close this chat", run }],
    });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("treats the send button the same way for a bare session action", () => {
    const run = vi.fn();
    const { onSend } = renderComposer({
      draft: "/exit",
      hostCommands: [{ name: "quit", aliases: ["exit"], description: "Close this chat", run }],
    });
    fireEvent.click(screen.getByLabelText("Send"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });
});
