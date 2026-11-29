"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeftRight, ArrowUpRight, GitBranch, Maximize2, Minimize2, Play, X } from "lucide-react";

import { CliBrandIcon } from "@/components/cli-brand-icon";
import { TerminalView } from "@/components/terminal-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/hooks/use-language";
import { connectSession, type Session } from "@/lib/api";
import { sessionTabGroupColor, type SessionTab } from "@/lib/session-tabs";
import { cn } from "@/lib/utils";

interface SessionOptionEntry {
  id: string;
  label: string;
  projectName: string;
  aiTool: string;
  status: string;
  workspaceBranch?: string | null;
}

interface SessionSplitPaneProps {
  paneIndex: number;
  sessionId: string;
  authToken: string;
  focused: boolean;
  zoomed: boolean;
  canSwap: boolean;
  isPrimaryRoutePane?: boolean;
  primaryTerminalNode?: ReactNode;
  usedSessionIds: ReadonlySet<string>;
  availableTabs: readonly SessionTab[];
  allSessions: readonly Session[];
  onFocusPane: () => void;
  onSelectSession: (sessionId: string) => void;
  onPromoteToPrimary?: (sessionId: string) => void;
  onSwapPane?: () => void;
  onToggleZoom: () => void;
  onStartSession?: (sessionId: string) => void;
  onClosePane: () => void;
}

export function SessionSplitPane({
  paneIndex,
  sessionId,
  authToken,
  focused,
  zoomed,
  canSwap,
  isPrimaryRoutePane = false,
  primaryTerminalNode,
  usedSessionIds,
  availableTabs,
  allSessions,
  onFocusPane,
  onSelectSession,
  onPromoteToPrimary,
  onSwapPane,
  onToggleZoom,
  onStartSession,
  onClosePane,
}: SessionSplitPaneProps) {
  const { t } = useLanguage();
  const [tokensBySession, setTokensBySession] = useState<
    Record<string, { attachToken?: string; loading: boolean; error?: string }>
  >({});
  const tokensRef = useRef(tokensBySession);
  tokensRef.current = tokensBySession;

  const optionsByProject = useMemo(() => {
    const merged = new Map<string, SessionOptionEntry>();

    for (const session of allSessions) {
      merged.set(session.id, {
        id: session.id,
        label: session.name || session.runtimeSessionName || session.id.slice(0, 8),
        projectName: session.projectName ?? t("sessions.unknownProject"),
        aiTool: session.aiTool ?? "terminal",
        status: session.status,
        workspaceBranch: session.workspaceBranch,
      });
    }

    for (const tab of availableTabs) {
      const existing = merged.get(tab.id);
      merged.set(tab.id, {
        id: tab.id,
        label: existing?.label ?? tab.label,
        projectName: existing?.projectName ?? tab.projectName ?? t("sessions.unknownProject"),
        aiTool: existing?.aiTool ?? tab.aiTool ?? "terminal",
        status: existing?.status ?? tab.status ?? "running",
        workspaceBranch: existing?.workspaceBranch ?? null,
      });
    }

    const grouped = new Map<string, SessionOptionEntry[]>();
    for (const entry of merged.values()) {
      const list = grouped.get(entry.projectName) ?? [];
      list.push(entry);
      grouped.set(entry.projectName, list);
    }

    return Array.from(grouped.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [allSessions, availableTabs, t]);

  const activeEntry = useMemo(() => {
    if (!sessionId) return undefined;
    for (const [, list] of optionsByProject) {
      const hit = list.find((item) => item.id === sessionId);
      if (hit) return hit;
    }
    return undefined;
  }, [optionsByProject, sessionId]);

  const tokenState = sessionId ? tokensBySession[sessionId] : undefined;
  const activeStatus = activeEntry?.status;

  useEffect(() => {
    if (isPrimaryRoutePane) return;
    if (!sessionId || activeStatus !== "running") return;
    const existing = tokensRef.current[sessionId];
    if (existing && (existing.attachToken || existing.loading || existing.error)) {
      return;
    }

    let cancelled = false;
    setTokensBySession((prev) => ({ ...prev, [sessionId]: { loading: true } }));

    void connectSession(sessionId)
      .then(({ session }) => {
        if (cancelled) return;
        setTokensBySession((prev) => ({
          ...prev,
          [sessionId]: {
            loading: false,
            ...(session.attachToken ? { attachToken: session.attachToken } : {}),
          },
        }));
      })
      .catch((error) => {
        if (cancelled) return;
        setTokensBySession((prev) => ({
          ...prev,
          [sessionId]: {
            loading: false,
            error: error instanceof Error ? error.message : "Failed to connect terminal",
          },
        }));
      });

    return () => {
      cancelled = true;
    };
  }, [isPrimaryRoutePane, sessionId, activeStatus]);

  const quickPickTabs = useMemo(
    () => availableTabs.filter((tab) => !usedSessionIds.has(tab.id) || tab.id === sessionId),
    [availableTabs, usedSessionIds, sessionId],
  );

  const projectDotColor = activeEntry ? sessionTabGroupColor(activeEntry.projectName) : undefined;

  return (
    <div
      data-testid={`split-pane-${paneIndex}`}
      data-focused={focused ? "true" : "false"}
      onMouseDown={onFocusPane}
      className={cn(
        "flex h-full min-h-[200px] min-w-0 flex-col overflow-hidden rounded-lg border transition-[border-color,box-shadow,opacity]",
        focused
          ? "border-brand/65 bg-card ring-1 ring-brand/25 shadow-xs"
          : "border-border/70 bg-card/70 opacity-90 hover:opacity-100",
      )}
    >
      <div
        className={cn(
          "flex h-8 shrink-0 items-center justify-between gap-2 border-b px-2.5",
          focused ? "border-brand/25 bg-brand/6" : "border-border/60 bg-muted/30",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {projectDotColor ? (
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: projectDotColor }}
            />
          ) : null}
          {isPrimaryRoutePane && activeEntry ? (
            <div className="flex min-w-0 items-center gap-1.5 truncate text-xs font-medium text-foreground">
              <span className="truncate text-muted-foreground">{activeEntry.projectName}</span>
              <span className="text-muted-foreground/60">/</span>
              <span className="truncate">{activeEntry.label}</span>
            </div>
          ) : (
            <select
              aria-label={`${t("sessions.splitSelectSession")} #${paneIndex + 1}`}
              value={sessionId}
              onChange={(event) => onSelectSession(event.target.value)}
              className="h-6 min-w-0 flex-1 truncate rounded border border-border/70 bg-background px-1.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="">{t("sessions.splitSelectSession")}</option>
              {optionsByProject.map(([projectName, items]) => (
                <optgroup key={projectName} label={projectName}>
                  {items.map((item) => {
                    const usedElsewhere = usedSessionIds.has(item.id) && item.id !== sessionId;
                    return (
                      <option key={item.id} value={item.id} disabled={usedElsewhere}>
                        {item.label} · {item.aiTool} ({item.status})
                      </option>
                    );
                  })}
                </optgroup>
              ))}
            </select>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {activeEntry?.workspaceBranch ? (
            <Badge
              variant="outline"
              className="mr-1 hidden max-w-[130px] truncate px-1.5 py-0 font-mono text-[10px] sm:inline-flex"
              title={activeEntry.workspaceBranch}
            >
              <GitBranch className="mr-1 size-2.5" aria-hidden="true" />
              {activeEntry.workspaceBranch}
            </Badge>
          ) : null}
          {canSwap && onSwapPane ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-6 text-muted-foreground hover:text-foreground"
              title={t("sessions.splitSwap")}
              aria-label={t("sessions.splitSwap")}
              onClick={(event) => {
                event.stopPropagation();
                onSwapPane();
              }}
            >
              <ArrowLeftRight className="size-3.5" />
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-6 text-muted-foreground hover:text-foreground"
            title={t(zoomed ? "sessions.splitUnzoomPane" : "sessions.splitZoomPane")}
            aria-label={t(zoomed ? "sessions.splitUnzoomPane" : "sessions.splitZoomPane")}
            aria-pressed={zoomed}
            onClick={(event) => {
              event.stopPropagation();
              onToggleZoom();
            }}
          >
            {zoomed ? <Minimize2 className="size-3.5 text-brand" /> : <Maximize2 className="size-3.5" />}
          </Button>
          {!isPrimaryRoutePane && activeEntry && onPromoteToPrimary ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-6 text-muted-foreground hover:text-foreground"
              title={t("sessions.splitFocusPane")}
              aria-label={t("sessions.splitFocusPane")}
              onClick={(event) => {
                event.stopPropagation();
                onPromoteToPrimary(activeEntry.id);
              }}
            >
              <ArrowUpRight className="size-3.5" />
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-6 text-muted-foreground hover:text-foreground"
            title={t("sessions.closeSplitPane")}
            aria-label={t("sessions.closeSplitPane")}
            onClick={(event) => {
              event.stopPropagation();
              onClosePane();
            }}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 bg-background">
        {isPrimaryRoutePane ? (
          primaryTerminalNode
        ) : !activeEntry ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
            <p className="text-xs font-medium text-muted-foreground">
              {t("sessions.splitAddFromTabs")}
            </p>
            {quickPickTabs.length > 0 ? (
              <div className="flex max-w-md flex-wrap justify-center gap-1.5">
                {quickPickTabs.slice(0, 8).map((tab) => {
                  const projectLabel = tab.projectName ?? t("sessions.unknownProject");
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => onSelectSession(tab.id)}
                      className="inline-flex max-w-[200px] items-center gap-1.5 rounded-md border border-border/70 bg-card px-2 py-1 text-xs text-foreground transition-colors hover:border-brand/50 hover:bg-brand/8"
                    >
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: sessionTabGroupColor(projectLabel) }}
                      />
                      <CliBrandIcon aiTool={tab.aiTool} className="size-3 shrink-0" />
                      <span className="truncate font-medium">{projectLabel}</span>
                      <span className="truncate text-muted-foreground">· {tab.label}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : activeEntry.status !== "running" ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
            <div className="text-xs font-medium text-foreground">
              {activeEntry.projectName} · {activeEntry.label}
            </div>
            <div className="text-xs text-muted-foreground">
              {activeEntry.aiTool} · {activeEntry.status}
            </div>
            {onStartSession ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onStartSession(activeEntry.id)}
              >
                <Play className="size-3.5" />
                {t("sessions.splitStartSession")}
              </Button>
            ) : null}
          </div>
        ) : tokenState?.error ? (
          <div className="flex h-full items-center justify-center p-4 text-xs text-destructive">
            {tokenState.error}
          </div>
        ) : (
          <TerminalView
            key={activeEntry.id}
            sessionId={activeEntry.id}
            authToken={authToken}
            attachToken={tokenState?.attachToken ?? ""}
            aiTool={activeEntry.aiTool}
            credentialsPending={!tokenState?.attachToken}
          />
        )}
      </div>
    </div>
  );
}
