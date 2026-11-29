"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import { AttentionInboxSheet } from "@/components/attention-inbox-sheet";
import { CommandPalette } from "@/components/command-palette";
import { CopilotRobotHost } from "@/components/copilot/copilot-robot-host";
import { SessionBookmark } from "@/components/session-bookmark";
import { useAuth } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";
import { getAttentionInbox } from "@/lib/api";
import {
  globalShortcutContextFromEvent,
  isAttentionInboxShortcut,
  isCommandPaletteShortcut,
  isCopilotToggleShortcut,
  isSidebarToggleShortcut,
  shouldHandleGlobalShortcut,
} from "@/lib/keyboard-shortcuts";
import { appShellContainerClassName, appShellMainClassName } from "@/lib/app-shell-layout";
import { Sidebar } from "./sidebar";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "forgebadger.sidebar-collapsed";

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user } = useAuth();
  const { t } = useLanguage();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [attentionInboxOpen, setAttentionInboxOpen] = useState(false);
  const isTerminalRoute = /^\/sessions\/[^/]+/u.test(pathname ?? "");

  const attentionQuery = useQuery({
    queryKey: ["attention-inbox", user?.id, false],
    queryFn: () => getAttentionInbox(),
    enabled: Boolean(user),
    refetchInterval: 20_000,
    staleTime: 10_000,
    retry: false,
  });

  useEffect(() => {
    try {
      setSidebarCollapsed(window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "1");
    } catch {
      // Ignore storage access failures in restricted environments.
    }
  }, []);

  const toggleSidebar = () => {
    setSidebarCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage access failures.
      }
      return next;
    });
  };

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const shortcutContext = globalShortcutContextFromEvent(event, { isTerminalRoute });
      if (!shouldHandleGlobalShortcut(shortcutContext)) {
        return;
      }

      if (isSidebarToggleShortcut(event)) {
        event.preventDefault();
        toggleSidebar();
        return;
      }
      if (isCopilotToggleShortcut(event)) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("forgebadger:toggle-copilot"));
        return;
      }
      if (isAttentionInboxShortcut(event)) {
        event.preventDefault();
        setAttentionInboxOpen((current) => !current);
        return;
      }
      if (isCommandPaletteShortcut(event)) {
        event.preventDefault();
        setCommandPaletteOpen((current) => !current);
      }
    }

    function onToggleAttention() {
      setAttentionInboxOpen((current) => !current);
    }
    function onOpenAttention() {
      setAttentionInboxOpen(true);
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("forgebadger:toggle-attention-inbox", onToggleAttention);
    window.addEventListener("forgebadger:open-attention-inbox", onOpenAttention);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("forgebadger:toggle-attention-inbox", onToggleAttention);
      window.removeEventListener("forgebadger:open-attention-inbox", onOpenAttention);
    };
  }, [isTerminalRoute]);

  return (
    <div className={appShellContainerClassName}>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:text-foreground focus:ring-2 focus:ring-ring"
      >
        {t("nav.skipToContent")}
      </a>
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={toggleSidebar}
        attentionSummary={
          attentionQuery.data
            ? { total: attentionQuery.data.counts.total, urgent: attentionQuery.data.counts.urgent }
            : undefined
        }
      />
      <main
        id="main-content"
        tabIndex={-1}
        className={appShellMainClassName(isTerminalRoute)}
      >
        {children}
      </main>
      <CommandPalette
        open={commandPaletteOpen}
        onOpenChange={setCommandPaletteOpen}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={toggleSidebar}
      />
      <AttentionInboxSheet
        open={attentionInboxOpen}
        onOpenChange={setAttentionInboxOpen}
      />
      <CopilotRobotHost />
      <SessionBookmark />
    </div>
  );
}
