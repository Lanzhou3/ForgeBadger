"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowDown,
  ChevronRight,
  Copy,
  KeyRound,
  Loader2,
  MoreHorizontal,
  PanelRight,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  TerminalSquare,
  Trash2,
} from "lucide-react";

import { SessionTabs } from "@/components/session-tabs";
import { CliBrandIcon } from "@/components/cli-brand-icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SessionInspectorPanel } from "@/components/sessions/session-inspector-panel";
import { SessionQuotaStrip, supportsProviderQuota } from "@/components/sessions/provider-quota-panel";
import { createSession, type RuntimeAdapterId } from "@/lib/api";
import type { AcpImageRef, AcpSessionDetail, AcpSessionStatus } from "@/lib/acp-api";
import { createAcpSession } from "@/lib/acp-api";
import { notifySessionTabsChanged, sessionToTab, upsertSessionTab } from "@/lib/session-tabs";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useAcpCopy, type AcpCopy } from "./acp-copy";
import { acpSummaryToBoardSession } from "./acp-board";
import { buildHostCommands } from "./acp-host-commands";
import { AcpChangesPanel } from "./AcpChangesPanel";
import { AcpComposer } from "./AcpComposer";
import { AcpMessageImages } from "./AcpMessageImages";
import { collectTouchedFiles } from "./acp-timeline-model";
import { AcpTimeline, type PermissionDecision } from "./AcpTimeline";
import { useAcpSession } from "./use-acp-session";

const PANEL_PREF_KEY = "forgebadger.acp.sidePanel";
/** Matches the shared SessionInspectorPanel's aside/sheet breakpoint. */
const DESKTOP_QUERY = "(min-width: 1024px)";

export function acpStatusMeta(status: AcpSessionStatus, c: AcpCopy) {
  switch (status) {
    case "initializing":
      return { label: c.statusInitializing, dot: "bg-brand forgebadger-pulse-dot", pill: "border-brand/30 bg-brand/[0.07] text-brand" };
    case "running":
      return { label: c.statusRunning, dot: "bg-brand forgebadger-pulse-dot", pill: "border-brand/30 bg-brand/[0.07] text-brand" };
    case "awaiting_permission":
      return { label: c.statusAwaiting, dot: "bg-warning forgebadger-pulse-dot", pill: "border-warning/40 bg-warning/[0.08] text-warning" };
    case "error":
      return { label: c.statusError, dot: "bg-destructive", pill: "border-destructive/35 bg-destructive/[0.06] text-destructive" };
    case "stopped":
      return { label: c.statusStopped, dot: "bg-muted-foreground/50", pill: "border-border bg-muted/40 text-muted-foreground" };
    default:
      return { label: c.statusIdle, dot: "bg-success", pill: "border-border/70 bg-muted/30 text-muted-foreground" };
  }
}

export function AcpConversation({ sessionId }: { sessionId: string }) {
  const c = useAcpCopy();
  const router = useRouter();
  const { query, send, cancel, respond, removeQueued, setMode, setModel, setConfig, stop, resume, remove } =
    useAcpSession(sessionId);
  const detail = query.data;

  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<AcpImageRef[]>([]);
  const [optimistic, setOptimistic] = useState<{ text: string; images: AcpImageRef[]; turnCount: number } | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [composerHeight, setComposerHeight] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerObserver = useRef<ResizeObserver | null>(null);

  // The composer grows with pasted images, queued chips and the status
  // banner; the "jump to latest" pill sits just above whatever it is now.
  // A callback ref (not an effect) because the composer only mounts after the
  // session detail has loaded.
  const measureComposer = useCallback((element: HTMLDivElement | null) => {
    composerObserver.current?.disconnect();
    composerObserver.current = null;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setComposerHeight(entry.contentRect.height);
    });
    observer.observe(element);
    composerObserver.current = observer;
  }, []);
  useEffect(() => () => composerObserver.current?.disconnect(), []);

  // Same default as the terminal inspector: expanded on desktop unless the
  // user collapsed it before; below that breakpoint the shared panel renders as
  // a sheet, so it starts closed and the toggle opens it.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      setPanelOpen(true);
      return;
    }
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(PANEL_PREF_KEY);
    } catch {
      // Storage access is optional.
    }
    setPanelOpen(window.matchMedia(DESKTOP_QUERY).matches && stored !== "0");
  }, []);
  const setPanel = (open: boolean) => {
    setPanelOpen(open);
    try {
      window.localStorage.setItem(PANEL_PREF_KEY, open ? "1" : "0");
    } catch {
      // Persisting the pane preference is optional.
    }
  };
  const togglePanel = () => setPanel(!panelOpen);

  const active = detail?.status === "running" || detail?.status === "awaiting_permission";
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  useEffect(() => {
    if (!detail) return;
    document.title = `${detail.title || detail.agentLabel} · ${detail.projectName}`;
  }, [detail?.title, detail?.agentLabel, detail?.projectName, detail]);

  // Optimistic bubble until the server records the turn (or queues it).
  useEffect(() => {
    if (optimistic && detail && (detail.turnCount > optimistic.turnCount || detail.queue.length > 0)) setOptimistic(null);
  }, [detail, optimistic]);

  // Stick to the bottom while the user is there; never yank them back up.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  };
  const scrollToBottom = useCallback((smooth: boolean) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);
  useLayoutEffect(() => {
    if (atBottom) scrollToBottom(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.revision, optimistic]);
  useEffect(() => {
    scrollToBottom(false);
    textareaRef.current?.focus();
  }, [sessionId, scrollToBottom]);

  const onSend = (text: string) => {
    if (!detail) return;
    const attached = images;
    if (detail.status === "idle" && detail.queue.length === 0) {
      setOptimistic({ text, images: attached, turnCount: detail.turnCount });
    }
    setDraft("");
    setImages([]);
    setAtBottom(true);
    send.mutate(
      { text, images: attached },
      {
        onError: () => {
          setOptimistic(null);
          setDraft(text);
          setImages(attached);
        },
      },
    );
  };

  const onRespond = useCallback((decision: PermissionDecision) => respond.mutate(decision), [respond]);

  // Landing here from a deep link, a notification or the board must leave a tab
  // behind: the strip is how the user gets back to their other sessions. Writes
  // are gated on the fields the strip renders so polling does not churn storage.
  const syncedTabKey = useRef<string | null>(null);
  useEffect(() => {
    if (!detail) return;
    const tab = sessionToTab(acpSummaryToBoardSession(detail));
    const key = `${tab.id}|${tab.label}|${tab.status ?? ""}`;
    if (syncedTabKey.current === key) return;
    syncedTabKey.current = key;
    upsertSessionTab(tab);
    notifySessionTabsChanged();
  }, [detail]);

  const openTerminal = async () => {
    if (!detail?.cliId) return;
    try {
      const { session } = await createSession({ projectId: detail.projectId, aiTool: detail.cliId as RuntimeAdapterId });
      router.push(`/sessions/${session.id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : c.actionFailed);
    }
  };

  const openNewChat = async () => {
    if (!detail) return;
    try {
      const created = await createAcpSession({ projectId: detail.projectId, agentId: detail.agentId });
      router.push(`/sessions/acp/${created.id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : c.createFailed);
    }
  };

  // ACP leaves session lifecycle to the client, so the slash palette needs its
  // own entries for the actions the adapters never advertise as commands.
  const hostCommands = useMemo(
    () =>
      buildHostCommands(
        {
          live: detail?.live ?? false,
          canResume: detail?.canResume ?? false,
          cliId: detail?.cliId ?? null,
          status: detail?.status ?? "idle",
        },
        {
          stopTurn: c.cmdStopTurn,
          stopSession: c.cmdStopSession,
          resume: c.cmdResume,
          newChat: c.cmdNewChat,
          openTerminal: c.cmdOpenTerminal,
        },
        {
          stopTurn: () => cancel.mutate(),
          stopSession: () => stop.mutate(),
          resume: () => resume.mutate(),
          newChat: () => void openNewChat(),
          openTerminal: () => void openTerminal(),
        },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [detail, c, cancel, stop, resume, router],
  );

  if (query.isLoading) return <ConversationSkeleton />;
  if (!detail) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <AlertCircle className="size-6 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">{query.error instanceof Error ? query.error.message : c.actionFailed}</p>
        <Button asChild size="sm" variant="outline">
          <Link href="/sessions">{c.back}</Link>
        </Button>
      </div>
    );
  }

  const meta = acpStatusMeta(detail.status, c);
  const hasTurns = detail.timeline.some((item) => item.kind === "user") || optimistic !== null;
  const touchedFiles = collectTouchedFiles(detail.timeline).length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Same chrome row as a terminal session: the shared tab strip carries the
          title, navigation and status, so chats and terminals are one list. */}
      <SessionTabs
        activeSessionId={detail.id}
        trailing={
          <>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-medium",
                meta.pill,
              )}
            >
              <span className={cn("size-1.5 rounded-full", meta.dot)} />
              {meta.label}
            </span>
            <Button
              size="icon-sm"
              variant={panelOpen ? "secondary" : "ghost"}
              aria-label={c.togglePanel}
              aria-pressed={panelOpen}
              title={c.togglePanel}
              onClick={togglePanel}
              className="shrink-0"
            >
              <PanelRight className="size-4" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label="More" className="shrink-0">
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-48">
                <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(detail.workingDir)}>
                  <Copy className="size-3.5" />
                  {c.menuCopyPath}
                </DropdownMenuItem>
                {detail.cliId ? (
                  <DropdownMenuItem onSelect={() => void openTerminal()}>
                    <TerminalSquare className="size-3.5" />
                    {c.openTerminal}
                  </DropdownMenuItem>
                ) : null}
                {detail.live ? (
                  <DropdownMenuItem disabled={stop.isPending} onSelect={() => stop.mutate()}>
                    <Square className="size-3.5" />
                    {c.menuStop}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setConfirmDelete(true)}>
                  <Trash2 className="size-3.5" />
                  {c.menuDelete}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      <div className="flex min-h-0 flex-1">
        {/* Conversation column */}
        <div className="relative flex min-w-0 flex-1 flex-col">
          <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-3xl px-4 pt-6 pb-8 md:px-6">
              {!hasTurns ? (
                <EmptyState
                  detail={detail}
                  onPick={(text) => {
                    setDraft(text);
                    textareaRef.current?.focus();
                  }}
                />
              ) : (
                <>
                  <AcpTimeline detail={detail} now={now} onRespond={onRespond} respondPending={respond.isPending} />
                  {optimistic ? (
                    <div className="mt-7 flex justify-end">
                      <div className="flex max-w-[85%] flex-col items-end gap-1.5 opacity-70">
                        {optimistic.images.length > 0 ? <AcpMessageImages images={optimistic.images} /> : null}
                        {optimistic.text ? (
                          <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-brand/15 bg-brand/[0.07] px-3.5 py-2 text-sm leading-relaxed text-foreground">
                            {optimistic.text}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </div>

          {!atBottom && hasTurns ? (
            <button
              type="button"
              onClick={() => {
                setAtBottom(true);
                scrollToBottom(true);
              }}
              className="forgebadger-panel-pop absolute left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card/95 px-3 py-1 text-[11px] text-muted-foreground shadow-raised backdrop-blur hover:text-foreground"
              style={{ bottom: `${composerHeight + 12}px` }}
            >
              <ArrowDown className="size-3" />
              {c.jumpLatest}
            </button>
          ) : null}

          <div ref={measureComposer} className="shrink-0 px-4 pb-4 md:px-6">
            <div className="mx-auto w-full max-w-3xl space-y-2">
              <StatusBanner
                detail={detail}
                onResume={() => resume.mutate()}
                resuming={resume.isPending}
                onOpenTerminal={() => void openTerminal()}
              />
              <AcpComposer
                detail={detail}
                draft={draft}
                images={images}
                onDraftChange={setDraft}
                onImagesChange={setImages}
                textareaRef={textareaRef}
                onSend={onSend}
                onCancel={() => cancel.mutate()}
                onRemoveQueued={(id) => removeQueued.mutate(id)}
                onSetMode={(id) => setMode.mutate(id)}
                onSetModel={(id) => setModel.mutate(id)}
                onSetConfig={(configId, value) => setConfig.mutate({ configId, value })}
                hostCommands={hostCommands}
                sending={send.isPending}
                cancelling={cancel.isPending}
              />
            </div>
          </div>
        </div>

        {/* Inspector: the same shell the terminal session uses (resizable,
            width persisted, sheet below lg). */}
        <SessionInspectorPanel
          open={panelOpen}
          onOpenChange={setPanel}
          quotaStrip={
            supportsProviderQuota(detail.cliId) ? <SessionQuotaStrip aiTool={detail.cliId} /> : undefined
          }
          gitContent={<AcpChangesPanel detail={detail} />}
          gitCount={touchedFiles}
          taskContent={null}
          taskAvailable={false}
        />
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{c.deleteTitle}</DialogTitle>
            <DialogDescription>{c.deleteBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirmDelete(false)}>
              {c.cancel}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(undefined, {
                  onSuccess: () => {
                    setConfirmDelete(false);
                    router.push("/sessions");
                  },
                })
              }
            >
              {c.delete}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EmptyState({ detail, onPick }: { detail: AcpSessionDetail; onPick: (text: string) => void }) {
  const c = useAcpCopy();
  const connecting = detail.status === "initializing";
  const ready = detail.status === "idle" || connecting;
  const suggestions = [c.suggestion1, c.suggestion2, c.suggestion3];
  return (
    <div className="flex min-h-[52vh] flex-col items-center justify-center text-center">
      <div className="relative mb-5">
        <span
          className={cn(
            "flex size-14 items-center justify-center rounded-2xl border border-border/70 bg-card shadow-card",
            !ready && "opacity-60 grayscale",
          )}
        >
          <CliBrandIcon aiTool={detail.cliId ?? detail.agentId} className="size-7" />
        </span>
        {connecting ? (
          <span className="absolute -right-1.5 -bottom-1.5 flex size-6 items-center justify-center rounded-full border border-border bg-background shadow-xs">
            <Loader2 className="size-3.5 animate-spin text-brand" />
          </span>
        ) : null}
      </div>
      <h2 className="text-lg font-semibold tracking-tight text-foreground">
        {connecting
          ? c.fmt("connectingTitle", { agent: detail.agentLabel })
          : ready
            ? c.fmt("emptyTitle", { agent: detail.agentLabel })
            : detail.agentLabel}
      </h2>
      {ready ? (
        <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted-foreground">{connecting ? c.connectingHint : c.emptyHint}</p>
      ) : null}
      {ready ? (
        <div className="mt-6 flex w-full max-w-md flex-col gap-2">
          {suggestions.map((text, index) => (
            <button
              key={text}
              type="button"
              onClick={() => onPick(text)}
              style={{ animationDelay: `${120 + index * 60}ms` }}
              className="forgebadger-animate-in forgebadger-motion-surface group flex items-center gap-2.5 rounded-xl border border-border/70 bg-card/70 px-3.5 py-2.5 text-left text-sm text-foreground/90 hover:border-brand/40 hover:bg-card hover:shadow-card motion-safe:hover:-translate-y-px"
            >
              <Sparkles className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
              <span className="min-w-0 flex-1">{text}</span>
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function StatusBanner({
  detail,
  onResume,
  resuming,
  onOpenTerminal,
}: {
  detail: AcpSessionDetail;
  onResume: () => void;
  resuming: boolean;
  onOpenTerminal: () => void;
}) {
  const c = useAcpCopy();
  if (detail.status === "error") {
    const agent = detail.agentLabel;
    const title =
      detail.errorCode === "AUTH_REQUIRED"
        ? c.fmt("errAuthTitle", { agent })
        : detail.errorCode === "SPAWN_FAILED"
          ? c.fmt("errSpawnTitle", { agent })
          : detail.errorCode === "PROCESS_EXITED"
            ? c.fmt("errExitTitle", { agent })
            : c.fmt("errInitTitle", { agent });
    const auth = detail.errorCode === "AUTH_REQUIRED";
    return (
      <div className="forgebadger-panel-pop rounded-xl border border-destructive/30 bg-destructive/[0.04] px-3.5 py-3">
        <div className="flex items-start gap-2.5">
          {auth ? (
            <KeyRound className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
          ) : (
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">{title}</p>
            {auth ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {c.errAuthHint}
                {detail.authMethods.length > 0 ? ` (${detail.authMethods.map((m) => m.description ?? m.name).join(" / ")})` : ""}
              </p>
            ) : null}
            {detail.errorMessage ? (
              <details className="mt-1 text-xs">
                <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{c.errDetails}</summary>
                <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-destructive/90">
                  {detail.errorMessage}
                </pre>
              </details>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row">
            {auth && detail.cliId ? (
              <Button size="sm" variant="outline" onClick={onOpenTerminal}>
                <TerminalSquare className="size-3.5" />
                {c.openTerminal}
              </Button>
            ) : null}
            {detail.canResume ? (
              <Button size="sm" variant="brand" disabled={resuming} onClick={onResume}>
                {resuming ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
                {c.reconnect}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }
  if (detail.status === "stopped") {
    return (
      <div className="forgebadger-panel-pop flex items-center gap-3 rounded-xl border border-border/70 bg-muted/30 px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">{c.stoppedTitle}</p>
          <p className="text-xs text-muted-foreground">
            {c.fmt(detail.capabilities.loadSession ? "stoppedHintResume" : "stoppedHintFresh", { agent: detail.agentLabel })}
          </p>
        </div>
        {detail.canResume ? (
          <Button size="sm" variant="brand" disabled={resuming} onClick={onResume} className="shrink-0">
            {resuming ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
            {c.resume}
          </Button>
        ) : null}
      </div>
    );
  }
  return null;
}

function ConversationSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <div className="h-12 shrink-0 border-b border-border/70" />
      <div className="mx-auto w-full max-w-3xl flex-1 space-y-6 px-6 pt-8">
        <div className="ml-auto h-10 w-2/3 animate-pulse rounded-2xl bg-muted/60" />
        <div className="h-24 w-full animate-pulse rounded-xl bg-muted/40" />
        <div className="h-4 w-1/2 animate-pulse rounded bg-muted/40" />
      </div>
    </div>
  );
}
