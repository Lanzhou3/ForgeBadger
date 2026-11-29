"use client";

import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight, Check, Columns2, Square, ClipboardList, Copy, Download, ExternalLink, FileText, History, Maximize2, Minimize2,
  PanelRightClose, PanelRightOpen, Unlink2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { notifySessionTabsChanged, SessionTabs } from "@/components/session-tabs";
import { TerminalView } from "@/components/terminal-view";
import {
  connectSession,
  GatewayApiError,
  getSession,
  listProjectManagerTaskPackets,
  listSessions,
  startSession,
  stopSession,
  type ProjectManagerTaskPacket,
  type ProjectManagerTaskPacketQueueStatus,
  type Session,
} from "@/lib/api";
import { getToken } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { getLatestRunningTab, readSessionTabs, removeSessionTab, sessionToTab, upsertSessionTab, type SessionTab } from "@/lib/session-tabs";
import {
  createOrAddToSplit,
  dissolveSplitGroup,
  findSplitGroupForSession,
  notifySessionSplitsChanged,
  readSplitGroups,
  removeSessionFromSplit,
  removeSlotFromSplitGroup,
  replaceSplitGroupSlot,
  SESSION_SPLITS_EVENT,
  setSplitGroupFocus,
  setSplitGroupLayout,
  setSplitGroupRatios,
  swapSplitGroupPanes,
  toggleSplitGroupZoom,
  writeSplitGroups,
  type SplitDropZone,
  type SplitGroup,
  type SplitLayout,
} from "@/lib/session-splits";
import { normalizeSessionStatus } from "@/lib/session-status";
import { useLanguage } from "@/hooks/use-language";
import {
  findSessionTaskPacket,
  sessionTaskPacketProjectManagerHref,
} from "@/components/sessions/session-task-packet";
import { GitChangesPanel } from "@/components/sessions/git-changes-panel";
import { SessionInspectorPanel } from "@/components/sessions/session-inspector-panel";
import { SessionSplitPane } from "@/components/sessions/SessionSplitPane";
import { SessionSummaryPanel } from '@/components/sessions/SessionSummaryPanel';
import { SessionQuotaPill, SessionQuotaStrip, supportsProviderQuota } from "@/components/sessions/provider-quota-panel";
import { SessionNotificationBell } from "@/components/sessions/session-notification-bell";
import {
  auditSessionHandoffExportInput,
  buildSessionHandoffMarkdown,
  sessionHandoffMarkdownFilename,
  type SessionHandoffAuditIssue,
} from "@/components/sessions/session-handoff-export";
import { useSessionProblemCopy } from "@/components/sessions/session-problem-copy";
import {
  shouldAutoConnectSession,
  shouldShowSessionPreparing,
} from "@/lib/session-connect-state";
import { cn } from "@/lib/utils";

export default function TerminalPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { t } = useLanguage();
  const problemCopy = useSessionProblemCopy();
  const id = params.id as string;
  const [focusMode, setFocusMode] = useState(false);
  const [outputHistoryOpen, setOutputHistoryOpen] = useState(false);
  // Independent of focus mode: the inspector pane can be collapsed on its own
  // so the terminal gains the width without hiding the app navigation.
  // Starts closed so a compact viewport never auto-opens the overlay sheet; the
  // mount effect opens it on desktop unless the user collapsed it previously.
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [isDesktopInspector, setIsDesktopInspector] = useState(false);
  const [gitChangeCount, setGitChangeCount] = useState<number | null>(null);
  const [stopConfirmOpen, setStopConfirmOpen] = useState(false);
  const [openTabs, setOpenTabs] = useState<SessionTab[]>([]);
  const [splitGroups, setSplitGroups] = useState<SplitGroup[]>([]);
  const [dropZoneHover, setDropZoneHover] = useState<{ tabId: string; zone: SplitDropZone } | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const syncState = () => {
      setOpenTabs(readSessionTabs());
      setSplitGroups(readSplitGroups());
    };
    syncState();
    window.addEventListener("storage", syncState);
    window.addEventListener("forgebadger-session-tabs-changed", syncState);
    window.addEventListener(SESSION_SPLITS_EVENT, syncState);
    return () => {
      window.removeEventListener("storage", syncState);
      window.removeEventListener("forgebadger-session-tabs-changed", syncState);
      window.removeEventListener(SESSION_SPLITS_EVENT, syncState);
    };
  }, []);

  const updateSplits = (updater: (current: SplitGroup[]) => SplitGroup[]) => {
    const next = writeSplitGroups(updater(readSplitGroups()));
    setSplitGroups(next);
    notifySessionSplitsChanged();
  };

  const activeSplitGroup = useMemo(
    () => findSplitGroupForSession(splitGroups, id) ?? null,
    [splitGroups, id],
  );

  const focusedSessionId = activeSplitGroup
    ? activeSplitGroup.focusedSessionId || id
    : id;

  const zoomedSessionId = activeSplitGroup?.zoomedSessionId ?? null;

  // Refit every xterm instance when split layout, ratios, or zoom state changes.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new Event("resize"));
    }, 50);
    return () => window.clearTimeout(timer);
  }, [
    activeSplitGroup?.id,
    activeSplitGroup?.layout,
    activeSplitGroup?.sessionIds.join(","),
    activeSplitGroup?.ratios.join(","),
    zoomedSessionId,
  ]);

  // Keyboard ergonomics inside active split group:
  // Shift+Escape toggles pane zoom; Alt+[ / Alt+] cycles focus between panes.
  useEffect(() => {
    if (!activeSplitGroup) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey && event.key === "Escape") {
        event.preventDefault();
        updateSplits((groups) =>
          toggleSplitGroupZoom(groups, activeSplitGroup.id, focusedSessionId),
        );
        return;
      }
      if (event.altKey && (event.key === "[" || event.key === "]")) {
        const candidates = activeSplitGroup.sessionIds.filter(Boolean);
        if (candidates.length < 2) return;
        event.preventDefault();
        const curIdx = candidates.indexOf(focusedSessionId);
        const delta = event.key === "]" ? 1 : -1;
        const nextIdx = ((curIdx < 0 ? 0 : curIdx) + delta + candidates.length) % candidates.length;
        updateSplits((groups) =>
          setSplitGroupFocus(groups, activeSplitGroup.id, candidates[nextIdx]!),
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSplitGroup, focusedSessionId]);

  const splitSessionIds = useMemo(
    () => new Set(activeSplitGroup?.sessionIds.filter(Boolean) ?? []),
    [activeSplitGroup],
  );

  const allSessionsQuery = useQuery({
    queryKey: ["sessions", "split-picker"],
    queryFn: () => listSessions(),
    enabled: Boolean(activeSplitGroup),
    staleTime: 10_000,
  });

  const focusedSessionQuery = useQuery({
    queryKey: ["session", focusedSessionId],
    queryFn: () => getSession(focusedSessionId),
    enabled: Boolean(focusedSessionId && focusedSessionId !== id),
    retry: false,
  });

  const ensureSessionInTabs = (targetId: string) => {
    if (!targetId) return;
    const existing = openTabs.some((tab) => tab.id === targetId);
    if (existing) return;
    const match = allSessionsQuery.data?.sessions.find((item) => item.id === targetId);
    if (match) {
      upsertSessionTab(sessionToTab(match));
      notifySessionTabsChanged();
    }
  };

  const applySplitLayout = (nextLayout: "single" | SplitLayout) => {
    if (nextLayout === "single") {
      if (activeSplitGroup) {
        updateSplits((groups) => dissolveSplitGroup(groups, activeSplitGroup.id));
      }
      return;
    }

    if (activeSplitGroup) {
      updateSplits((groups) => {
        let next = setSplitGroupLayout(groups, activeSplitGroup.id, nextLayout);
        if (nextLayout === "grid") {
          const updated = findSplitGroupForSession(next, id);
          if (updated) {
            const used = new Set(updated.sessionIds.filter(Boolean));
            const candidates = [
              ...openTabs.filter((tab) => tab.status === "running"),
              ...openTabs.filter((tab) => tab.status !== "running"),
            ];
            updated.sessionIds.forEach((slotId, slotIdx) => {
              if (slotId) return;
              const pick = candidates.find((c) => !used.has(c.id));
              if (pick) {
                used.add(pick.id);
                next = replaceSplitGroupSlot(next, updated.id, slotIdx, pick.id);
              }
            });
          }
        }
        return next;
      });
      return;
    }

    // Create a brand-new SplitGroup anchored on current route `id`.
    const candidates = [
      ...openTabs.filter((tab) => tab.id !== id && tab.status === "running"),
      ...openTabs.filter((tab) => tab.id !== id && tab.status !== "running"),
    ];
    let nextGroups = createOrAddToSplit(
      readSplitGroups(),
      id,
      candidates[0]?.id ?? "",
      { layout: nextLayout },
    );
    if (nextLayout === "grid") {
      for (const extra of candidates.slice(1, 3)) {
        nextGroups = createOrAddToSplit(nextGroups, id, extra.id);
      }
    }
    const created = writeSplitGroups(nextGroups);
    setSplitGroups(created);
    notifySessionSplitsChanged();
  };

  const toggleSplitTab = (targetId: string) => {
    if (targetId === id) return;
    if (activeSplitGroup && activeSplitGroup.sessionIds.includes(targetId)) {
      updateSplits((groups) => removeSessionFromSplit(groups, targetId));
      return;
    }
    updateSplits((groups) => createOrAddToSplit(groups, id, targetId));
  };

  const detectDropZone = (point: { x: number; y: number }): SplitDropZone | null => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    if (
      point.x < rect.left ||
      point.x > rect.right ||
      point.y < rect.top ||
      point.y > rect.bottom
    ) {
      return null;
    }
    const relX = (point.x - rect.left) / rect.width;
    const relY = (point.y - rect.top) / rect.height;
    if (relY > 0.72) return "bottom";
    if (relX < 0.35) return "left";
    if (relX > 0.65) return "right";
    return "right";
  };

  const startResizeDrag = (axis: "horizontal" | "vertical" | "grid-col" | "grid-row") => {
    if (!activeSplitGroup || !viewportRef.current) return;
    const groupId = activeSplitGroup.id;
    const onPointerMove = (ev: PointerEvent) => {
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const pctX = Math.min(80, Math.max(20, Math.round(((ev.clientX - rect.left) / rect.width) * 100)));
      const pctY = Math.min(80, Math.max(20, Math.round(((ev.clientY - rect.top) / rect.height) * 100)));
      const current = findSplitGroupForSession(readSplitGroups(), id);
      if (!current || current.id !== groupId) return;
      if (axis === "horizontal") {
        updateSplits((groups) => setSplitGroupRatios(groups, groupId, [pctX]));
      } else if (axis === "vertical") {
        updateSplits((groups) => setSplitGroupRatios(groups, groupId, [pctY]));
      } else if (axis === "grid-col") {
        updateSplits((groups) =>
          setSplitGroupRatios(groups, groupId, [pctX, current.ratios[1] ?? 50]),
        );
      } else {
        updateSplits((groups) =>
          setSplitGroupRatios(groups, groupId, [current.ratios[0] ?? 50, pctY]),
        );
      }
    };
    const stop = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stop, { once: true });
  };

  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      // No media query support (e.g. a test/jsdom runtime): keep the explicit
      // default rather than guessing a viewport.
      return;
    }
    const mql = window.matchMedia("(min-width: 1024px)");
    setIsDesktopInspector(mql.matches);

    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem("forgebadger.session-inspector-open");
    } catch {
      // Storage access is optional.
    }
    if (mql.matches && stored !== "0") {
      setInspectorOpen(true);
    }

    const handleChange = (event: MediaQueryListEvent) => {
      setIsDesktopInspector(event.matches);
    };
    mql.addEventListener?.("change", handleChange);
    return () => mql.removeEventListener?.("change", handleChange);
  }, []);

  const toggleInspector = () => {
    setInspectorOpen((current) => {
      const next = !current;
      try {
        window.localStorage.setItem("forgebadger.session-inspector-open", next ? "1" : "0");
      } catch {
        // Persisting the pane preference is optional.
      }
      return next;
    });
  };

  const authToken = getToken() ?? "";
  const attachTokenOverride = searchParams.get("attachToken");

  const sessionQuery = useQuery({
    queryKey: ["session", id],
    queryFn: () => getSession(id),
    enabled: !!id,
    retry: false,
  });

  // A genuinely deleted session (404) can never be reopened. Its tab is a dead
  // end: drop it and move to the most recently used running session (or the
  // session list) so the user lands on a usable session instead of a dead-end
  // not-found card. The effect watches the specific error object, so it runs
  // only when a real 404 appears — not on transient network failures.
  useEffect(() => {
    const error = sessionQuery.error;
    if (!error || !(error instanceof GatewayApiError) || error.status !== 404) {
      return;
    }
    const nextActive = getLatestRunningTab(removeSessionTab(id));
    notifySessionTabsChanged();
    router.replace(nextActive ? `/sessions/${nextActive.id}` : "/sessions");
  }, [id, router, sessionQuery.error]);

  const connectMutation = useMutation({
    mutationFn: () => connectSession(id),
    onSuccess: ({ session }) => {
      queryClient.setQueryData(["session", id], { session });
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });

  // Tab switching does not remount this page — the same instance re-renders
  // with a new `id`. Clear any connect request still in flight for the previous
  // tab so a stale pending/error never bleeds into the new tab, then let the
  // auto-connect effect below decide (with a fresh idle state) whether this tab
  // should connect. Keyed on `id` only: `useMutation` returns a new object every
  // render, so `connectMutation` must NOT be a dependency (reset() is a no-op
  // unless there is in-flight/stale state to clear).
  useEffect(() => {
    connectMutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Guard connect results by id: the mutation above is reset on tab change,
  // but for one render before that reset commits its state, `connectMutation.data`
  // can still hold the previous tab's session/attachToken. Never apply those to
  // the new tab.
  const connectedSession =
    connectMutation.data && connectMutation.data.session.id === id ? connectMutation.data.session : undefined;
  const session = connectedSession ?? sessionQuery.data?.session;
  const attachToken =
    attachTokenOverride ?? connectedSession?.attachToken ?? sessionQuery.data?.session?.attachToken ?? "";

  useEffect(() => {
    setGitChangeCount(null);
  }, [session?.projectId]);

  const { data: taskPacketData, error: taskPacketError, isFetching: isTaskPacketFetching } = useQuery({
    queryKey: ["project-manager", session?.projectId, "task-packets", { limit: 50, sessionId: id }],
    queryFn: () => listProjectManagerTaskPackets(session?.projectId ?? "", { limit: 50 }),
    enabled: Boolean(session?.projectId),
    retry: false,
  });

  const startMutation = useMutation({
    mutationFn: () => startSession(id),
    onSuccess: async () => {
      // Task Packets intentionally create idle sessions. Starting the CLI must
      // remain an explicit operator action before terminal connection.
      await queryClient.invalidateQueries({ queryKey: ["session", id] });
      connectMutation.reset();
      connectMutation.mutate();
    },
    onError: (error) => {
      toast.error(
        error instanceof Error && error.message
          ? `${t("sessions.startFailed")}: ${error.message}`
          : t("sessions.startFailed")
      );
    },
  });

  const stopMutation = useMutation({
    mutationFn: () => stopSession(id),
    onSuccess: (result) => {
      if (result?.session?.warning) toast.warning(t("copilot.stopExternalWarning"));
      queryClient.invalidateQueries({ queryKey: ["session", id] });
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
    onError: (error) => {
      toast.error(
        error instanceof Error && error.message
          ? `${t("sessions.stopFailed")}: ${error.message}`
          : t("sessions.stopFailed")
      );
    },
  });

  const connectSessionMutation = connectMutation.mutate;
  const isConnecting = connectMutation.isPending;
  const sessionTaskPacket = findSessionTaskPacket(taskPacketData?.taskPackets ?? [], id);

  useEffect(() => {
    // Only auto-connect a running session. `connect` 409s for anything else, so
    // a stopped/exited session must resolve through the GET query instead —
    // firing connect here would just surface a 409 error in the error branch.
    if (session?.status !== "running") {
      return;
    }
    if (
      !shouldAutoConnectSession({
        sessionId: id,
        hasAuthToken: authToken.length > 0,
        hasAttachTokenOverride: attachTokenOverride !== null,
        isConnecting,
        hasConnectedSession: Boolean(connectedSession),
        hasConnectError: connectMutation.isError,
      })
    ) {
      return;
    }
    connectSessionMutation();
  }, [
    attachTokenOverride,
    authToken,
    connectMutation.isError,
    connectSessionMutation,
    connectedSession,
    id,
    isConnecting,
    session?.status,
  ]);

  useEffect(() => {
    if (!session) {
      return;
    }
    upsertSessionTab(sessionToTab(session));
    notifySessionTabsChanged();
  }, [session]);

  // Rendering is driven by what we actually have to show, not by the connect
  // round-trip in flight. The terminal stays mounted across tab switches, so
  // switching never unmounts xterm into a "preparing" fallback.
  const hasAttachToken = attachToken.length > 0;
  const sessionRunning = session?.status === "running";
  const connectFailed = connectMutation.isError;
  const connectError =
    connectMutation.error instanceof Error ? connectMutation.error.message : "";

  // The tab strip stays mounted for EVERY state of this page. Replacing the
  // whole page for an exited/lost/unreadable session unmounted SessionTabs,
  // which also disabled the close-on-exit listener living inside it and
  // stranded the user on a dead panel with no way to reach other sessions.
  // Only the terminal area below swaps between the live terminal, an
  // exit/problem card, and the preparing state.
  let view: "terminal" | "preparing" | "problem" = "terminal";
  let problem: ProblemView | null = null;

  const startAction = (
    <Button
      size="sm"
      onClick={() => startMutation.mutate()}
      disabled={startMutation.isPending}
    >
      {t("common.start")}
    </Button>
  );

  // 1. No login token: nothing authenticated can be shown. (The dashboard
  //    layout normally redirects to /login before we get here.)
  if (!authToken) {
    view = "problem";
    problem = { title: t("sessions.cannotOpen"), message: t("sessions.returnToList") };
  } else if (session && session.status === "lost" && !hasAttachToken) {
    // 2a. A lost session's runtime is gone (daemon death / OS restart) and can
    //     never be reattached: explain what happened and how to get a working
    //     terminal again, instead of showing the same panel as a deliberate stop.
    view = "problem";
    problem = {
      title: t("sessions.lostTitle"),
      message: t("sessions.lostDescription"),
      tone: "warning",
      action: startAction,
    };
  } else if (session && !sessionRunning && !hasAttachToken) {
    // 2. Session is known but not connectable and we hold no attach token: a
    //    stopped/exited session. Offer an explicit Start instead of a terminal
    //    that can never attach. A deliberate stop is an expected state, not an
    //    error: neutral tone, and the guidance points at this panel's own Start
    //    button instead of sending the user away to "use Connect".
    view = "problem";
    problem = {
      title: problemCopy.stoppedTitle,
      message: problemCopy.stoppedMessage,
      tone: "muted",
      action: startAction,
    };
  } else if (!session) {
    // 3. Session unknown: distinguish "resolved but gone" (404/deleted) from
    //    "a connect attempt failed" from "still fetching".
    if (sessionQuery.isError) {
      view = "problem";
      problem = { title: t("sessions.cannotOpen"), message: t("sessions.notFound") };
    } else if (connectFailed) {
      view = "problem";
      problem = {
        title: t("sessions.cannotOpen"),
        message: connectError,
        hint: t("sessions.returnToList"),
      };
    } else if (
      shouldShowSessionPreparing({
        hasAuthToken: true,
        hasAttachTokenOverride: attachTokenOverride !== null,
        connectStatus: connectMutation.status,
        hasConnectError: connectMutation.isError,
        hasSession: false,
      })
    ) {
      view = "preparing";
    }
  } else if (connectFailed && !hasAttachToken) {
    // 4. A connectable session that has no token yet and whose connect attempt
    //    failed (e.g. the live PTY was lost after a gateway restart): surface
    //    the error instead of a terminal spinning on "connecting" forever.
    view = "problem";
    problem = {
      title: t("sessions.cannotOpen"),
      message: connectError,
      hint: t("sessions.returnToList"),
    };
  }

  // Focus mode gives the terminal the full window width. It only applies while
  // the terminal is actually shown; an exited/lost session drops back to a
  // problem card and must not keep the sidebar hidden with the toggle gone.
  // The flag itself is also cleared so restarting the session never revives a
  // stale focus state the user had no visible toggle for.
  const focusModeActive = focusMode && view === "terminal";
  useEffect(() => {
    if (view !== "terminal") {
      setFocusMode(false);
      return;
    }
    if (!focusModeActive) {
      return;
    }
    document.body.setAttribute("data-session-focus-mode", "");
    return () => document.body.removeAttribute("data-session-focus-mode");
  }, [focusModeActive, view]);

  const inspectorSession =
    focusedSessionId !== id && focusedSessionQuery.data?.session
      ? focusedSessionQuery.data.session
      : session;

  const inspectorTaskPacketQuery = useQuery({
    queryKey: [
      "project-manager",
      inspectorSession?.projectId,
      "task-packets",
      { limit: 50, sessionId: inspectorSession?.id ?? id },
    ],
    queryFn: () => listProjectManagerTaskPackets(inspectorSession?.projectId ?? "", { limit: 50 }),
    enabled: Boolean(inspectorSession?.projectId && inspectorSession.id !== id),
    retry: false,
  });
  const activeInspectorTaskPacket =
    inspectorSession?.id === id
      ? sessionTaskPacket
      : findSessionTaskPacket(inspectorTaskPacketQuery.data?.taskPackets ?? [], inspectorSession?.id ?? id);

  useEffect(() => {
    setGitChangeCount(null);
  }, [inspectorSession?.id, inspectorSession?.projectId]);

  const stopConfirmTitle = `${t("common.stop")} · ${session?.name ?? id}`;

  const inspectorContent = (
    <SessionInspectorPanel
      open={inspectorOpen}
      onOpenChange={(next) => {
        setInspectorOpen(next);
        try {
          window.localStorage.setItem("forgebadger.session-inspector-open", next ? "1" : "0");
        } catch {
          // Persisting the pane preference is optional.
        }
      }}
      quotaStrip={
        supportsProviderQuota(inspectorSession?.aiTool) ? (
          <SessionQuotaStrip aiTool={inspectorSession?.aiTool} />
        ) : undefined
      }
      gitContent={
        inspectorSession?.projectId ? (
          <GitChangesPanel
            key={inspectorSession.id}
            projectId={inspectorSession.projectId}
            sessionId={inspectorSession.id}
            sessionAiTool={inspectorSession.aiTool}
            workspaceKind={inspectorSession.workspaceKind}
            workspaceBranch={inspectorSession.workspaceBranch}
            workspaceTargetBranch={inspectorSession.workspaceTargetBranch}
            sessionStopped={normalizeSessionStatus(inspectorSession.status) !== "running"}
            embedded
            onChangedCount={setGitChangeCount}
          />
        ) : (
          <p className="text-xs text-muted-foreground">{t("sessions.gitNotRepo")}</p>
        )
      }
      gitCount={gitChangeCount}
      taskContent={
        <SessionTaskPacketPanel
          error={inspectorSession?.id === id ? taskPacketError : inspectorTaskPacketQuery.error}
          isFetching={inspectorSession?.id === id ? isTaskPacketFetching : inspectorTaskPacketQuery.isFetching}
          embedded
          session={inspectorSession}
          taskPacket={activeInspectorTaskPacket}
        />
      }
      taskAvailable={
        Boolean(activeInspectorTaskPacket) ||
        (inspectorSession?.id === id ? isTaskPacketFetching : inspectorTaskPacketQuery.isFetching) ||
        Boolean(inspectorSession?.id === id ? taskPacketError : inspectorTaskPacketQuery.error)
      }
    />
  );

  // 5. The chrome row (tabs + status + bell) is always rendered. The terminal
  //    toolbar actions only make sense against a live terminal, so they are
  //    gated on the terminal view.
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {/* Single chrome row: session tabs on the left, session actions on the right */}
      <SessionTabs
        activeSessionId={id}
        splitSessionIds={splitSessionIds}
        activeSplitGroupId={activeSplitGroup?.id ?? null}
        focusedSessionId={focusedSessionId}
        onToggleSplitTab={toggleSplitTab}
        onSelectSplitPane={(groupId, targetSessionId) => {
          updateSplits((groups) => setSplitGroupFocus(groups, groupId, targetSessionId));
        }}
        onSwapSplitGroup={(groupId) => {
          updateSplits((groups) => swapSplitGroupPanes(groups, groupId, 0, 1));
        }}
        onDissolveSplitGroup={(groupId) => {
          updateSplits((groups) => dissolveSplitGroup(groups, groupId));
        }}
        onTabDragMove={(draggedTabId, point) => {
          if (!draggedTabId || draggedTabId === focusedSessionId) {
            setDropZoneHover(null);
            return;
          }
          const zone = detectDropZone(point);
          setDropZoneHover(zone ? { tabId: draggedTabId, zone } : null);
        }}
        onTabDragEnd={(draggedTabId, point) => {
          setDropZoneHover(null);
          if (!draggedTabId || !point || draggedTabId === focusedSessionId) {
            return false;
          }
          const zone = detectDropZone(point);
          if (!zone) return false;
          updateSplits((groups) =>
            createOrAddToSplit(groups, focusedSessionId, draggedTabId, { position: zone }),
          );
          return true;
        }}
        trailing={
          <>
            <SessionStatusBadge status={session?.status} />
            {session?.workspaceKind === "worktree" && session.workspaceBranch && (
              <span
                className="hidden items-center gap-1 rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-primary sm:inline-flex"
                title={session.workspaceBranch}
              >
                {t("sessions.worktreeBadge")}
              </span>
            )}
            <SessionNotificationBell />
            {view === "terminal" && (
              <>
                {(!inspectorOpen || !isDesktopInspector || focusMode) && supportsProviderQuota(session?.aiTool) && (
                  <SessionQuotaPill aiTool={session?.aiTool} />
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant={activeSplitGroup ? "secondary" : "ghost"}
                      size="icon"
                      className="relative size-8 text-muted-foreground hover:text-foreground"
                      title={t("sessions.splitView")}
                      aria-label={t("sessions.splitView")}
                    >
                      <Columns2 className="size-4" aria-hidden="true" />
                      {activeSplitGroup && (
                        <span className="forgebadger-tabular-nums absolute -top-0.5 -right-0.5 flex size-3.5 items-center justify-center rounded-full bg-brand text-[9px] font-bold text-primary-foreground">
                          {activeSplitGroup.sessionIds.length}
                        </span>
                      )}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => applySplitLayout("single")}>
                      <span className="flex w-full items-center justify-between gap-4">
                        <span>{t("sessions.splitSingle")}</span>
                        {!activeSplitGroup ? <Check className="size-3.5 text-brand" /> : null}
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => applySplitLayout("horizontal")}>
                      <span className="flex w-full items-center justify-between gap-4">
                        <span>{t("sessions.splitLayout2x1")}</span>
                        {activeSplitGroup?.layout === "horizontal" ? (
                          <Check className="size-3.5 text-brand" />
                        ) : null}
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => applySplitLayout("vertical")}>
                      <span className="flex w-full items-center justify-between gap-4">
                        <span>{t("sessions.splitLayout1x2")}</span>
                        {activeSplitGroup?.layout === "vertical" ? (
                          <Check className="size-3.5 text-brand" />
                        ) : null}
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => applySplitLayout("grid")}>
                      <span className="flex w-full items-center justify-between gap-4">
                        <span>{t("sessions.splitLayout2x2")}</span>
                        {activeSplitGroup?.layout === "grid" ? (
                          <Check className="size-3.5 text-brand" />
                        ) : null}
                      </span>
                    </DropdownMenuItem>
                    {activeSplitGroup ? (
                      <>
                        <DropdownMenuSeparator />
                        {activeSplitGroup.sessionIds.length === 2 ? (
                          <DropdownMenuItem
                            onClick={() =>
                              updateSplits((groups) =>
                                swapSplitGroupPanes(groups, activeSplitGroup.id, 0, 1),
                              )
                            }
                          >
                            <ArrowLeftRight className="mr-2 size-3.5" />
                            {t("sessions.splitSwap")}
                          </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuItem
                          onClick={() =>
                            updateSplits((groups) => dissolveSplitGroup(groups, activeSplitGroup.id))
                          }
                        >
                          <Unlink2 className="mr-2 size-3.5" />
                          {t("sessions.splitSeparate")}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "relative size-8 text-muted-foreground hover:text-foreground",
                    focusMode && "hidden"
                  )}
                  onClick={toggleInspector}
                  title={inspectorOpen ? t("sessions.hideInspector") : t("sessions.showInspector")}
                  aria-label={inspectorOpen ? t("sessions.hideInspector") : t("sessions.showInspector")}
                  aria-pressed={inspectorOpen}
                >
                  {inspectorOpen ? (
                    <PanelRightClose className="size-4" aria-hidden="true" />
                  ) : (
                    <>
                      <PanelRightOpen className="size-4" aria-hidden="true" />
                      {gitChangeCount !== null && gitChangeCount > 0 && (
                        <span
                          data-testid="inspector-git-badge"
                          aria-hidden="true"
                          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-primary ring-2 ring-background"
                        />
                      )}
                    </>
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 text-muted-foreground hover:text-foreground"
                  title={t("terminal.historyOutput")}
                  aria-label={t("terminal.historyOutput")}
                  onClick={() => setOutputHistoryOpen(true)}
                >
                  <History className="size-4" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 text-muted-foreground hover:text-foreground"
                  onClick={() => setFocusMode((current) => !current)}
                  title={focusMode ? t("sessions.exitFocusMode") : t("sessions.focusMode")}
                  aria-label={focusMode ? t("sessions.exitFocusMode") : t("sessions.focusMode")}
                >
                  {focusMode ? <Minimize2 className="size-4" aria-hidden="true" /> : <Maximize2 className="size-4" aria-hidden="true" />}
                </Button>
                <div className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setStopConfirmOpen(true)}
                  disabled={stopMutation.isPending}
                  title={stopMutation.isPending ? t("sessions.stopping") : t("common.stop")}
                  aria-label={stopMutation.isPending ? t("sessions.stopping") : t("common.stop")}
                >
                  <Square className="size-4" aria-hidden="true" />
                </Button>
              </>
            )}
          </>
        }
      />

      <StopSessionDialog
        open={stopConfirmOpen}
        title={stopConfirmTitle}
        pending={stopMutation.isPending}
        onOpenChange={setStopConfirmOpen}
        onConfirm={() => {
          stopMutation.mutate(undefined, { onSettled: () => setStopConfirmOpen(false) });
        }}
      />

      {session && session.aiTool !== "terminal" && (view !== "terminal" || !focusMode) && (
        <SessionSummaryPanel sessionId={id} />
      )}
      {view === "terminal" ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div
            ref={viewportRef}
            className={cn(
              "relative min-h-0 min-w-0 flex-1 overflow-hidden",
              !activeSplitGroup || zoomedSessionId
                ? "flex flex-col"
                : activeSplitGroup.layout === "horizontal"
                  ? "flex flex-row gap-0 p-2"
                  : activeSplitGroup.layout === "vertical"
                    ? "flex flex-col gap-0 p-2"
                    : "grid gap-2 p-2",
            )}
            style={
              activeSplitGroup && !zoomedSessionId && activeSplitGroup.layout === "grid"
                ? {
                    gridTemplateColumns: `minmax(0, ${activeSplitGroup.ratios[0] ?? 50}fr) minmax(0, ${100 - (activeSplitGroup.ratios[0] ?? 50)}fr)`,
                    gridTemplateRows: `minmax(0, ${activeSplitGroup.ratios[1] ?? 50}fr) minmax(0, ${100 - (activeSplitGroup.ratios[1] ?? 50)}fr)`,
                  }
                : undefined
            }
          >
            {(() => {
              const primarySlotIdx = activeSplitGroup ? activeSplitGroup.sessionIds.indexOf(id) : 0;
              const isPrimaryZoomed = Boolean(zoomedSessionId === id);
              const isPrimaryHiddenByZoom = Boolean(zoomedSessionId && zoomedSessionId !== id);
              const splitRatio0 = activeSplitGroup?.ratios[0] ?? 50;
              const isHorizontal = activeSplitGroup?.layout === "horizontal";
              const isVertical = activeSplitGroup?.layout === "vertical";
              const isGrid = activeSplitGroup?.layout === "grid";

              const primaryTerminalNode = (
                <div className="h-full w-full min-h-0 min-w-0 overflow-hidden">
                  <TerminalView
                    sessionId={id}
                    authToken={authToken}
                    attachToken={attachToken}
                    aiTool={session?.aiTool}
                    historyOpen={outputHistoryOpen}
                    onHistoryClose={() => setOutputHistoryOpen(false)}
                    credentialsPending={!hasAttachToken}
                  />
                </div>
              );

              return (
                <>
                  {/* Slot 0 in React tree stays anchored on route session `id` so WebSocket never reconnects across split/swap/zoom */}
                  <div
                    className={cn(
                      "min-h-0 min-w-0 flex flex-col overflow-hidden",
                      isPrimaryHiddenByZoom && "hidden",
                      (!activeSplitGroup || isPrimaryZoomed) && "flex-1",
                    )}
                    style={
                      !activeSplitGroup || zoomedSessionId
                        ? undefined
                        : isHorizontal
                          ? {
                              order: primarySlotIdx * 2 + 1,
                              flex: "0 0 auto",
                              width: `calc(${primarySlotIdx === 0 ? splitRatio0 : 100 - splitRatio0}% - 4px)`,
                            }
                          : isVertical
                            ? {
                                order: primarySlotIdx * 2 + 1,
                                flex: "0 0 auto",
                                height: `calc(${primarySlotIdx === 0 ? splitRatio0 : 100 - splitRatio0}% - 4px)`,
                              }
                            : isGrid
                              ? {
                                  gridColumn: (Math.max(0, primarySlotIdx) % 2) + 1,
                                  gridRow: Math.floor(Math.max(0, primarySlotIdx) / 2) + 1,
                                }
                              : undefined
                    }
                  >
                    {activeSplitGroup ? (
                      <SessionSplitPane
                        paneIndex={Math.max(0, primarySlotIdx)}
                        sessionId={id}
                        authToken={authToken}
                        focused={focusedSessionId === id}
                        zoomed={isPrimaryZoomed}
                        canSwap={activeSplitGroup.sessionIds.length === 2}
                        isPrimaryRoutePane
                        primaryTerminalNode={primaryTerminalNode}
                        usedSessionIds={splitSessionIds}
                        availableTabs={openTabs}
                        allSessions={allSessionsQuery.data?.sessions ?? []}
                        onFocusPane={() =>
                          updateSplits((groups) => setSplitGroupFocus(groups, activeSplitGroup.id, id))
                        }
                        onSelectSession={() => undefined}
                        onSwapPane={() =>
                          updateSplits((groups) => swapSplitGroupPanes(groups, activeSplitGroup.id, 0, 1))
                        }
                        onToggleZoom={() =>
                          updateSplits((groups) => toggleSplitGroupZoom(groups, activeSplitGroup.id, id))
                        }
                        onClosePane={() =>
                          updateSplits((groups) =>
                            removeSlotFromSplitGroup(groups, activeSplitGroup.id, primarySlotIdx),
                          )
                        }
                      />
                    ) : (
                      primaryTerminalNode
                    )}
                  </div>

                  {activeSplitGroup &&
                    !zoomedSessionId &&
                    (activeSplitGroup.layout === "horizontal" || activeSplitGroup.layout === "vertical") && (
                      <div
                        role="separator"
                        aria-orientation={isHorizontal ? "vertical" : "horizontal"}
                        title={t("sessions.splitResetRatio")}
                        onPointerDown={(event) => {
                          event.preventDefault();
                          startResizeDrag(isHorizontal ? "horizontal" : "vertical");
                        }}
                        onDoubleClick={() =>
                          updateSplits((groups) => setSplitGroupRatios(groups, activeSplitGroup.id, [50]))
                        }
                        style={{ order: 2 }}
                        className={cn(
                          "group flex shrink-0 items-center justify-center transition-colors",
                          isHorizontal
                            ? "w-2 cursor-col-resize"
                            : "h-2 cursor-row-resize",
                        )}
                      >
                        <span
                          className={cn(
                            "rounded-full bg-border/80 transition-colors group-hover:bg-brand",
                            isHorizontal ? "h-12 w-0.5" : "h-0.5 w-12",
                          )}
                        />
                      </div>
                    )}

                  {activeSplitGroup &&
                    activeSplitGroup.sessionIds.map((paneSessionId, slotIdx) => {
                      if (paneSessionId === id) return null;
                      const isPaneZoomed = Boolean(paneSessionId && zoomedSessionId === paneSessionId);
                      const isHiddenByZoom = Boolean(zoomedSessionId && zoomedSessionId !== paneSessionId);
                      return (
                        <div
                          key={paneSessionId || `split-empty-${slotIdx}`}
                          className={cn(
                            "min-h-0 min-w-0 flex flex-col overflow-hidden",
                            isHiddenByZoom && "hidden",
                            isPaneZoomed && "flex-1",
                          )}
                          style={
                            zoomedSessionId
                              ? undefined
                              : isHorizontal
                                ? {
                                    order: slotIdx * 2 + 1,
                                    flex: "0 0 auto",
                                    width: `calc(${slotIdx === 0 ? splitRatio0 : 100 - splitRatio0}% - 4px)`,
                                  }
                                : isVertical
                                  ? {
                                      order: slotIdx * 2 + 1,
                                      flex: "0 0 auto",
                                      height: `calc(${slotIdx === 0 ? splitRatio0 : 100 - splitRatio0}% - 4px)`,
                                    }
                                  : isGrid
                                    ? {
                                        gridColumn: (slotIdx % 2) + 1,
                                        gridRow: Math.floor(slotIdx / 2) + 1,
                                      }
                                    : undefined
                          }
                        >
                          <SessionSplitPane
                            paneIndex={slotIdx}
                            sessionId={paneSessionId}
                            authToken={authToken}
                            focused={Boolean(paneSessionId) && focusedSessionId === paneSessionId}
                            zoomed={isPaneZoomed}
                            canSwap={activeSplitGroup.sessionIds.length === 2}
                            usedSessionIds={splitSessionIds}
                            availableTabs={openTabs}
                            allSessions={allSessionsQuery.data?.sessions ?? []}
                            onFocusPane={() => {
                              if (paneSessionId) {
                                updateSplits((groups) =>
                                  setSplitGroupFocus(groups, activeSplitGroup.id, paneSessionId),
                                );
                              }
                            }}
                            onSelectSession={(nextId) => {
                              if (nextId) ensureSessionInTabs(nextId);
                              updateSplits((groups) =>
                                replaceSplitGroupSlot(groups, activeSplitGroup.id, slotIdx, nextId),
                              );
                            }}
                            onPromoteToPrimary={(targetId) => {
                              router.push(`/sessions/${targetId}`);
                            }}
                            onSwapPane={() =>
                              updateSplits((groups) => swapSplitGroupPanes(groups, activeSplitGroup.id, 0, 1))
                            }
                            onToggleZoom={() => {
                              if (paneSessionId) {
                                updateSplits((groups) =>
                                  toggleSplitGroupZoom(groups, activeSplitGroup.id, paneSessionId),
                                );
                              }
                            }}
                            onStartSession={(targetId) => {
                              void startSession(targetId, { resume: true }).then(() => {
                                void queryClient.invalidateQueries({ queryKey: ["sessions"] });
                              });
                            }}
                            onClosePane={() =>
                              updateSplits((groups) =>
                                removeSlotFromSplitGroup(groups, activeSplitGroup.id, slotIdx),
                              )
                            }
                          />
                        </div>
                      );
                    })}

                  {activeSplitGroup && !zoomedSessionId && activeSplitGroup.layout === "grid" && (
                    <>
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        title={t("sessions.splitResetRatio")}
                        onPointerDown={(event) => {
                          event.preventDefault();
                          startResizeDrag("grid-col");
                        }}
                        onDoubleClick={() =>
                          updateSplits((groups) =>
                            setSplitGroupRatios(groups, activeSplitGroup.id, [50, activeSplitGroup.ratios[1] ?? 50]),
                          )
                        }
                        style={{ left: `calc(${activeSplitGroup.ratios[0] ?? 50}% - 4px)` }}
                        className="absolute inset-y-2 z-20 w-2 cursor-col-resize opacity-0 transition-opacity hover:bg-brand/35 hover:opacity-100"
                      />
                      <div
                        role="separator"
                        aria-orientation="horizontal"
                        title={t("sessions.splitResetRatio")}
                        onPointerDown={(event) => {
                          event.preventDefault();
                          startResizeDrag("grid-row");
                        }}
                        onDoubleClick={() =>
                          updateSplits((groups) =>
                            setSplitGroupRatios(groups, activeSplitGroup.id, [activeSplitGroup.ratios[0] ?? 50, 50]),
                          )
                        }
                        style={{ top: `calc(${activeSplitGroup.ratios[1] ?? 50}% - 4px)` }}
                        className="absolute inset-x-2 z-20 h-2 cursor-row-resize opacity-0 transition-opacity hover:bg-brand/35 hover:opacity-100"
                      />
                    </>
                  )}
                </>
              );
            })()}

            {dropZoneHover ? (
              <div
                aria-hidden="true"
                className={cn(
                  "pointer-events-none absolute z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-brand bg-brand/12 text-xs font-semibold text-brand backdrop-blur-[1px] transition-all",
                  dropZoneHover.zone === "left"
                    ? "inset-y-2 left-2 right-1/2"
                    : dropZoneHover.zone === "right"
                      ? "inset-y-2 right-2 left-1/2"
                      : "inset-x-2 bottom-2 top-1/2",
                )}
              >
                {t(
                  dropZoneHover.zone === "left"
                    ? "sessions.splitDropLeft"
                    : dropZoneHover.zone === "right"
                      ? "sessions.splitDropRight"
                      : "sessions.splitDropBottom",
                )}
              </div>
            ) : null}
          </div>
          {!focusMode ? inspectorContent : null}
        </div>
      ) : view === "preparing" ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          {t("sessions.preparing")}
        </div>
      ) : (
        <SessionProblemBody
          title={problem?.title ?? t("sessions.cannotOpen")}
          message={problem?.message ?? ""}
          {...(problem?.hint ? { hint: problem.hint } : {})}
          {...(problem?.tone ? { tone: problem.tone } : {})}
          {...(problem?.action ? { action: problem.action } : {})}
        />
      )}
    </div>
  );
}

interface ProblemView {
  title: string;
  message: string;
  hint?: string;
  tone?: "destructive" | "warning" | "muted";
  action?: React.ReactNode;
}

/**
 * Stop confirmation. Stopping kills the running CLI process, so a single
 * mis-click next to the view controls must not do it silently; the dialog
 * names the session and explains that unsaved terminal state is lost.
 */
function StopSessionDialog({
  open,
  title,
  pending,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  title: string;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useLanguage();
  return (
    <ConfirmDialog
      open={open}
      title={title}
      description={t("sessions.stopConfirmDescription")}
      confirmLabel={pending ? t("sessions.stopping") : t("common.stop")}
      destructive
      pending={pending}
      onOpenChange={onOpenChange}
      onConfirm={onConfirm}
    />
  );
}

/**
 * Terminal-less state card rendered inside the always-mounted page layout.
 * The session tab strip above it stays visible, so an exited/lost/unreadable
 * session never strands the user: other tabs remain one click away and the
 * card's own action (Start for stopped/lost) or the back link leads onward.
 *
 * Tones: "muted" for expected states (stopped), "warning" for recoverable
 * failures (lost), "destructive" for hard failures (not found, connect
 * failed). The "return to the list and use Connect" hint is opt-in via `hint`
 * — it is only accurate for connect failures, never for deleted sessions
 * (which no longer exist) or the stopped card (which carries its own Start
 * button).
 */
function SessionProblemBody({
  title,
  message,
  hint,
  action,
  tone = "destructive",
}: {
  title: string;
  message: string;
  hint?: string;
  action?: React.ReactNode;
  /** "destructive" for hard failures; "warning" for recoverable states like lost;
   * "muted" for expected, non-error states like a deliberate stop. */
  tone?: "destructive" | "warning" | "muted";
}) {
  const { t } = useLanguage();
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div
        className={cn(
          "max-w-md rounded-xl border p-6 text-center shadow-card",
          tone === "warning"
            ? "border-warning/40 bg-warning/8"
            : tone === "muted"
              ? "border-border/70 bg-card"
              : "border-destructive/40 bg-destructive/8"
        )}
      >
        <h2
          className={cn(
            "text-base font-semibold tracking-tight",
            tone === "warning"
              ? "text-warning"
              : tone === "muted"
                ? "text-foreground"
                : "text-destructive"
          )}
        >
          {title}
        </h2>
        {message ? (
          <p className="mt-2 text-sm text-muted-foreground">
            {message} {hint ?? ""}
          </p>
        ) : null}
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {action}
          <Button asChild variant="outline" size="sm">
            <Link href="/sessions">{t("sessions.backToSessions")}</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

function SessionTaskPacketPanel({
  error,
  isFetching,
  session,
  taskPacket,
  embedded = false,
}: {
  error: unknown;
  isFetching: boolean;
  session?: Session;
  taskPacket: ProjectManagerTaskPacket | null;
  /** Borderless variant for the tabbed inspector pane. */
  embedded?: boolean;
}) {
  const { t } = useLanguage();
  const sectionClass = embedded ? "space-y-2" : "rounded-lg border border-border p-3";

  if (error) {
    return (
      <section className={embedded ? "rounded-lg border border-destructive/40 bg-destructive/8 p-3" : "rounded-lg border border-destructive/50 bg-destructive/10 p-3"}>
        <div className="flex items-center gap-2 text-sm font-medium text-destructive">
          <ClipboardList className="size-4" />
          {t("sessions.taskPacketHandoff")}
        </div>
        <p className="mt-2 text-xs text-destructive">
          {t("sessions.taskPacketLoadFailed")}
        </p>
      </section>
    );
  }

  if (!taskPacket) {
    if (!isFetching) return null;
    return (
      <section className={sectionClass}>
        <div className="flex items-center gap-2 text-sm font-medium">
          <ClipboardList className="size-4 text-muted-foreground" />
          {t("sessions.taskPacketHandoff")}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {t("sessions.taskPacketLoading")}
        </p>
      </section>
    );
  }

  return (
    <section className={sectionClass} data-testid="session-task-packet-handoff">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <ClipboardList className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{t("sessions.taskPacketHandoff")}</span>
        </div>
        <Badge variant={taskPacketQueueBadgeVariant(taskPacket.queueStatus)}>
          {taskPacketQueueLabel(taskPacket.queueStatus, t)}
        </Badge>
      </div>
      <p className="mt-2 text-xs leading-5 text-muted-foreground">
        {t("sessions.taskPacketHandoffDescription")}
      </p>
      <div className="mt-3">
        <SessionTaskPacketDatum label={t("sessions.taskPacketWorkItem")} value={taskPacket.title} />
      </div>
      {taskPacket.prompt.trim() ? (
        <details className="mt-3">
          <summary className="cursor-pointer select-none text-xs text-muted-foreground">
            {t("sessions.taskPacketPrompt")}
          </summary>
          <pre className="mt-1 max-h-44 overflow-auto whitespace-pre-wrap rounded-md border border-border/70 bg-muted/20 p-2 text-xs leading-5">
            {taskPacket.prompt}
          </pre>
        </details>
      ) : null}
      {taskPacket.acceptanceCriteria.length > 0 ? (
        <SessionTaskPacketList
          title={t("sessions.taskPacketAcceptanceCriteria")}
          values={taskPacket.acceptanceCriteria}
        />
      ) : null}
      {taskPacket.expectedVerification.length > 0 ? (
        <SessionTaskPacketList
          title={t("sessions.taskPacketExpectedVerification")}
          values={taskPacket.expectedVerification}
        />
      ) : null}
      {taskPacket.evidenceRequirements.length > 0 ? (
        <SessionTaskPacketList
          title={t("sessions.taskPacketEvidenceRequirements")}
          values={taskPacket.evidenceRequirements}
        />
      ) : null}
      <Button asChild variant="outline" size="sm" className="mt-3 w-full justify-start">
        <Link href={sessionTaskPacketProjectManagerHref(taskPacket)}>
          <ExternalLink className="mr-2 size-3" />
          {t("sessions.taskPacketOpenWorkItem")}
        </Link>
      </Button>
      {session && (
        <SessionHandoffDialog session={session} taskPacket={taskPacket} />
      )}
    </section>
  );
}

function SessionHandoffDialog({
  session,
  taskPacket,
}: {
  session: Session;
  taskPacket: ProjectManagerTaskPacket;
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  // Notes live in the panel-scoped dialog component so they survive closing
  // and reopening the dialog; they are still not persisted server-side.
  const [operatorNotes, setOperatorNotes] = useState("");
  const [verificationNotes, setVerificationNotes] = useState("");
  const [openReviewItems, setOpenReviewItems] = useState("");
  const [exportActionError, setExportActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [generatedAt, setGeneratedAt] = useState(() => new Date().toISOString());
  const exportInput = useMemo(() => ({
    generatedAt,
    openReviewItems,
    operatorNotes,
    session,
    taskPacket,
    verificationNotes,
  }), [generatedAt, openReviewItems, operatorNotes, session, taskPacket, verificationNotes]);
  const auditIssues = useMemo(
    () => auditSessionHandoffExportInput(exportInput),
    [exportInput]
  );
  const markdown = useMemo(
    () => auditIssues.length === 0 ? buildSessionHandoffMarkdown(exportInput) : "",
    [auditIssues.length, exportInput]
  );

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      setExportActionError(null);
    } catch {
      setCopied(false);
      setExportActionError(t("sessions.handoffCopyFailed"));
    }
  };

  const downloadMarkdown = () => {
    const blob = new Blob([`${markdown}\n`], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = sessionHandoffMarkdownFilename(exportInput);
    anchor.click();
    URL.revokeObjectURL(url);
    setExportActionError(null);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setGeneratedAt(new Date().toISOString());
        }
        setOpen(nextOpen);
      }}
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full justify-start"
        onClick={() => setOpen(true)}
      >
        <FileText className="mr-2 size-3" />
        {t("sessions.handoffGenerate")}
      </Button>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="session-handoff-export">
        <DialogHeader>
          <DialogTitle>{t("sessions.handoffExport")}</DialogTitle>
          <DialogDescription>{t("sessions.handoffExportDescription")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <SessionHandoffTextField
            label={t("sessions.handoffOperatorNotes")}
            value={operatorNotes}
            onChange={setOperatorNotes}
          />
          <SessionHandoffTextField
            label={t("sessions.handoffVerificationNotes")}
            value={verificationNotes}
            onChange={setVerificationNotes}
          />
          <SessionHandoffTextField
            label={t("sessions.handoffOpenReviewItems")}
            value={openReviewItems}
            onChange={setOpenReviewItems}
          />
        </div>
        {auditIssues.length > 0 ? (
          <div className="rounded-md border border-destructive/50 bg-destructive/10 p-2">
            <div className="text-xs font-medium text-destructive">{t("sessions.handoffAuditBlocked")}</div>
            <ul className="mt-2 space-y-1">
              {auditIssues.map((issue) => (
                <li key={issue} className="text-xs text-destructive">
                  {t(handoffAuditIssueKey(issue))}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="rounded-md border border-border/70 bg-muted/10 p-2">
            <div className="text-xs font-medium">{t("sessions.handoffMarkdownReady")}</div>
            <Textarea
              className="mt-2 max-h-72 min-h-40 font-mono text-xs"
              readOnly
              value={markdown}
            />
          </div>
        )}
        <DialogFooter>
          {exportActionError && <span className="mr-auto text-xs text-destructive">{exportActionError}</span>}
          <Button type="button" variant="outline" size="sm" onClick={() => void copyMarkdown()} disabled={auditIssues.length > 0}>
            <Copy className="mr-2 size-3" />
            {copied ? t("sessions.handoffCopied") : t("sessions.handoffCopy")}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={downloadMarkdown} disabled={auditIssues.length > 0}>
            <Download className="mr-2 size-3" />
            {t("sessions.handoffDownload")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SessionHandoffTextField({
  label,
  onChange,
  value,
}: {
  label: string;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <Textarea
        className="min-h-20 text-xs"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function SessionTaskPacketDatum({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border/70 bg-muted/10 px-2 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 break-words font-mono text-xs">{value}</div>
    </div>
  );
}

function SessionTaskPacketList({ title, values }: { title: string; values: string[] }) {
  return (
    <div className="mt-3">
      <div className="text-xs text-muted-foreground">{title}</div>
      <ul className="mt-1 space-y-1">
        {values.map((value) => (
          <li key={value} className="break-words rounded-md border border-border/70 bg-muted/10 px-2 py-1 text-xs">
            {value}
          </li>
        ))}
      </ul>
    </div>
  );
}

function taskPacketQueueBadgeVariant(status: ProjectManagerTaskPacketQueueStatus) {
  if (status === "completed") return "default";
  if (status === "blocked") return "destructive";
  if (status === "running" || status === "waiting_for_review") return "secondary";
  return "outline";
}

function taskPacketQueueLabel(status: ProjectManagerTaskPacketQueueStatus, t: ReturnType<typeof useLanguage>["t"]) {
  const labels: Record<ProjectManagerTaskPacketQueueStatus, Parameters<typeof t>[0]> = {
    planned: "sessions.taskPacketQueuePlanned",
    running: "sessions.taskPacketQueueRunning",
    waiting_for_review: "sessions.taskPacketQueueWaitingForReview",
    blocked: "sessions.taskPacketQueueBlocked",
    completed: "sessions.taskPacketQueueCompleted",
    cancelled: "sessions.taskPacketQueueCancelled",
  };
  return t(labels[status]);
}

function handoffAuditIssueKey(issue: SessionHandoffAuditIssue): Parameters<ReturnType<typeof useLanguage>["t"]>[0] {
  const labels: Record<SessionHandoffAuditIssue, Parameters<ReturnType<typeof useLanguage>["t"]>[0]> = {
    operator_notes_required: "sessions.handoffAuditOperatorNotesRequired",
    verification_notes_required: "sessions.handoffAuditVerificationNotesRequired",
    secret_like_value: "sessions.handoffAuditSecretLikeValue",
    placeholder_text: "sessions.handoffAuditPlaceholderText",
    raw_terminal_dump: "sessions.handoffAuditRawTerminalDump",
  };
  return labels[issue];
}

function SessionStatusBadge({ status }: { status?: string }) {
  const { t } = useLanguage();
  const normalizedStatus = normalizeSessionStatus(status);
  if (normalizedStatus === "running") {
    return (
      <Badge variant="outline" className="gap-1.5 border-success/40 bg-success/10 text-success">
        <span className="size-1.5 rounded-full bg-success forgebadger-pulse-dot" />
        {t("sessions.running")}
      </Badge>
    );
  }
  if (normalizedStatus === "error") {
    return <Badge variant="destructive">{t("sessions.error")}</Badge>;
  }
  if (normalizedStatus === "lost") {
    return (
      <Badge variant="outline" className="gap-1.5 border-warning/40 bg-warning/10 text-warning">
        {t("sessions.lost")}
      </Badge>
    );
  }
  return <Badge variant="secondary">{t("sessions.stopped")}</Badge>;
}
