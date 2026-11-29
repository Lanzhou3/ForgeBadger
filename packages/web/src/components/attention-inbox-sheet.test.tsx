// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LanguageProvider } from "@/hooks/use-language";
import { AttentionInboxSheet } from "./attention-inbox-sheet";

const {
  pushMock,
  getAttentionInboxMock,
  snoozeAttentionItemMock,
  dismissAttentionItemMock,
  restoreAttentionItemMock,
} = vi.hoisted(() => ({
  pushMock: vi.fn(),
  getAttentionInboxMock: vi.fn(),
  snoozeAttentionItemMock: vi.fn(),
  dismissAttentionItemMock: vi.fn(),
  restoreAttentionItemMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "u1", email: "dev@example.com" } }),
}));

vi.mock("@/lib/api", () => ({
  getAttentionInbox: getAttentionInboxMock,
  snoozeAttentionItem: snoozeAttentionItemMock,
  dismissAttentionItem: dismissAttentionItemMock,
  restoreAttentionItem: restoreAttentionItemMock,
}));

function renderSheet() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LanguageProvider>
        <AttentionInboxSheet open onOpenChange={vi.fn()} />
      </LanguageProvider>
    </QueryClientProvider>,
  );
}

describe("AttentionInboxSheet", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem("forgebadger-language", "en");
    getAttentionInboxMock.mockResolvedValue({
      items: [
        {
          itemKey: "approval:a1",
          category: "copilot_approval",
          urgency: "urgent",
          priorityScore: 100,
          title: "Copilot approval: project_write_file",
          subtitle: "Update config.ts",
          href: "/copilot?conversation=c1",
          projectName: "demo",
          updatedAt: Date.now(),
        },
      ],
      counts: { total: 1, urgent: 1, high: 0, normal: 0, snoozed: 1 },
      snapshotAt: Date.now(),
    });
    snoozeAttentionItemMock.mockResolvedValue({ itemKey: "approval:a1", state: "snoozed", snoozeUntil: Date.now() + 60_000 });
    dismissAttentionItemMock.mockResolvedValue({ itemKey: "approval:a1", state: "dismissed" });
    restoreAttentionItemMock.mockResolvedValue({ itemKey: "approval:a1", restored: true });
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("renders attention items, supports snooze/dismiss, and navigates on click", async () => {
    renderSheet();
    const itemBtn = await screen.findByRole("button", { name: /Copilot approval: project_write_file/ });
    expect(screen.getByText("Urgent")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Snooze 30m" }));
    await waitFor(() => expect(snoozeAttentionItemMock).toHaveBeenCalledWith("approval:a1", 30));

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(dismissAttentionItemMock).toHaveBeenCalledWith("approval:a1"));

    fireEvent.click(itemBtn);
    expect(pushMock).toHaveBeenCalledWith("/copilot?conversation=c1");
  });

  it("shows snoozed items when toggled and restores them", async () => {
    getAttentionInboxMock.mockResolvedValueOnce({
      items: [],
      counts: { total: 0, urgent: 0, high: 0, normal: 0, snoozed: 1 },
      snapshotAt: Date.now(),
    }).mockResolvedValueOnce({
      items: [
        {
          itemKey: "approval:a1",
          category: "copilot_approval",
          urgency: "urgent",
          priorityScore: 100,
          title: "Snoozed approval",
          subtitle: "Waiting",
          href: "/copilot",
          updatedAt: Date.now(),
          snoozedUntil: Date.now() + 60_000,
        },
      ],
      counts: { total: 0, urgent: 0, high: 0, normal: 0, snoozed: 1 },
      snapshotAt: Date.now(),
    });

    renderSheet();
    const showSnoozed = await screen.findByRole("button", { name: "Show snoozed (1)" });
    fireEvent.click(showSnoozed);

    const restoreBtn = await screen.findByRole("button", { name: "Restore" });
    fireEvent.click(restoreBtn);
    await waitFor(() => expect(restoreAttentionItemMock).toHaveBeenCalledWith("approval:a1"));
  });
});
