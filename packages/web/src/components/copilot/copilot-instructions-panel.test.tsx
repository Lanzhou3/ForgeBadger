// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import { CopilotInstructionsPanel, MAX_INSTRUCTION_CHARS, MAX_INSTRUCTIONS } from "./copilot-instructions-panel";
import * as copilotApi from "@/lib/copilot-api";
import type { CopilotMemoryEntry } from "@/lib/copilot-api";

vi.mock("@/lib/copilot-api", async (original) => ({
  ...(await original<typeof import("@/lib/copilot-api")>()),
  listMemoryEntries: vi.fn(),
  writeMemoryEntry: vi.fn(),
  deleteMemoryEntry: vi.fn(),
}));

function entry(id: string, text: string): CopilotMemoryEntry {
  return { id, userId: "u1", scope: "global", kind: "instruction", text, metadataJson: "{}", createdAt: "", updatedAt: "" };
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <LanguageProvider>
      <QueryClientProvider client={client}>
        <CopilotInstructionsPanel />
      </QueryClientProvider>
    </LanguageProvider>,
  );
}

describe("CopilotInstructionsPanel", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("lists instructions oldest first and requests only the instruction kind", async () => {
    vi.mocked(copilotApi.listMemoryEntries).mockResolvedValue({ entries: [entry("i2", "第二条"), entry("i1", "第一条")] });
    mount();
    const items = await screen.findAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["1.第一条", "2.第二条"]);
    expect(copilotApi.listMemoryEntries).toHaveBeenCalledWith({ scope: "global", kind: "instruction", limit: MAX_INSTRUCTIONS });
  });

  it("adds a trimmed global instruction and clears the draft", async () => {
    vi.mocked(copilotApi.listMemoryEntries).mockResolvedValue({ entries: [] });
    vi.mocked(copilotApi.writeMemoryEntry).mockResolvedValue({ entry: entry("i1", "先给结论") });
    mount();
    expect(await screen.findByText("还没有常驻指令。")).toBeTruthy();
    const box = screen.getByRole("textbox", { name: "常驻指令" });
    fireEvent.change(box, { target: { value: "  先给结论  " } });
    fireEvent.click(screen.getByRole("button", { name: "添加指令" }));
    await waitFor(() => expect(copilotApi.writeMemoryEntry).toHaveBeenCalledWith({ kind: "instruction", scope: "global", text: "先给结论" }));
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(""));
  });

  it("blocks over-long drafts and hides the form at the limit", async () => {
    vi.mocked(copilotApi.listMemoryEntries).mockResolvedValue({ entries: [] });
    const view = mount();
    const box = await screen.findByRole("textbox", { name: "常驻指令" });
    fireEvent.change(box, { target: { value: "长".repeat(MAX_INSTRUCTION_CHARS + 1) } });
    expect((screen.getByRole("button", { name: "添加指令" }) as HTMLButtonElement).disabled).toBe(true);
    view.unmount();

    vi.mocked(copilotApi.listMemoryEntries).mockResolvedValue({
      entries: Array.from({ length: MAX_INSTRUCTIONS }, (_, index) => entry(`i${index}`, `rule ${index}`)),
    });
    mount();
    expect(await screen.findByText(`已达上限（${MAX_INSTRUCTIONS} 条），请先删除一条。`)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "常驻指令" })).toBeNull();
  });

  it("deletes an instruction", async () => {
    vi.mocked(copilotApi.listMemoryEntries).mockResolvedValue({ entries: [entry("i1", "第一条")] });
    vi.mocked(copilotApi.deleteMemoryEntry).mockResolvedValue({ deleted: true });
    mount();
    await screen.findByText("第一条");
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(copilotApi.deleteMemoryEntry).toHaveBeenCalledWith("i1"));
  });
});
