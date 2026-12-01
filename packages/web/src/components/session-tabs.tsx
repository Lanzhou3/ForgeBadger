"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeftRight, ChevronRight, Columns2, MoreHorizontal, Plus, ShieldAlert, Unlink2, X } from "lucide-react";
import {
  DndContext, PointerSensor, closestCenter, useSensor, useSensors,
  type DragEndEvent, type Modifier,
} from "@dnd-kit/core";
import {
  SortableContext, horizontalListSortingStrategy, useSortable,
} from "@dnd-kit/sortable";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CliBrandIcon } from "@/components/cli-brand-icon";
import { SessionLaunchDialog } from "@/components/sessions/session-launch-dialog";
import { useLanguage } from "@/hooks/use-language";
import { useSessionWorkStates } from "@/hooks/use-session-work-states";
import { getSession, type SessionWorkState } from "@/lib/api";
import { acpSessionQueryKey, getAcpSession } from "@/lib/acp-api";
import { useAcpSessionList } from "@/components/acp/use-acp-session";
import { getCliBrand } from "@/lib/cli-brand";
import { FORGEBADGER_GATEWAY_EVENT } from "@/lib/gateway-events";
import type { GatewayEvent } from "@/lib/notifications";
import { getSessionWriter } from "@/lib/platform-actions-api";
import { formatRelativeTime } from "@/lib/session-status";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  getLatestRunningTab,
  groupSessionTabs,
  readCollapsedSessionTabGroups,
  reorderSessionTab,
  notifySessionTabsChanged,
  readSessionTabs,
  removeSessionTab,
  sessionTabGroupColor,
  sessionTabGroupKey,
  sessionTabHref,
  sessionTabSupportsSplit,
  sessionToTab,
  setSessionTabGroupCollapsed,
  splitSessionTabsByVisibility,
  upsertSessionTab,
  type SessionTab,
} from "@/lib/session-tabs";
import {
  dissolveSplitGroup,
  findSplitGroupForSession,
  isCrossProjectSplitGroup,
  notifySessionSplitsChanged,
  readSplitGroups,
  removeSessionFromSplit,
  SESSION_SPLITS_EVENT,
  splitGroupProjects,
  swapSplitGroupPanes,
  type SplitGroup,
  writeSplitGroups,
} from "@/lib/session-splits";

export { notifySessionTabsChanged };

const horizontalDrag: Modifier = ({ transform }) => ({ ...transform, y: 0 });
const TAB_DRAG_MODIFIERS = [horizontalDrag];

/**
 * Warm the session page's queries on tab hover so a click navigates to an
 * already-populated screen instead of a cold fetch. Query keys mirror
 * sessions/[id]/page.tsx and use-terminal-writer.ts; the page's own fetches
 * then resolve from the cache.
 */
function prefetchSessionData(queryClient: QueryClient, tab: SessionTab) {
  if (tab.runtime === "acp") {
    void queryClient.prefetchQuery({
      queryKey: acpSessionQueryKey(tab.id),
      queryFn: () => getAcpSession(tab.id),
      retry: false,
    });
    return;
  }
  void queryClient.prefetchQuery({
    queryKey: ["session", tab.id],
    queryFn: () => getSession(tab.id),
    retry: false,
  });
  void queryClient.prefetchQuery({
    queryKey: ["session-writer", tab.id],
    queryFn: () => getSessionWriter(tab.id),
    retry: false,
  });
}

interface Props {
  activeSessionId: string;
  /** Session IDs currently shown in secondary split panes inside the terminal page. */
  splitSessionIds?: ReadonlySet<string>;
  /** Currently viewed split group ID, if any. */
  activeSplitGroupId?: string | null;
  /** Focused pane session ID inside the active split group. */
  focusedSessionId?: string;
  /** Pin or unpin another session tab directly into the split workspace. */
  onToggleSplitTab?: (sessionId: string) => void;
  /** Focus a pane inside an already-active split group without remounting. */
  onSelectSplitPane?: (groupId: string, sessionId: string) => void;
  /** Swap panes in a 2-pane split group. */
  onSwapSplitGroup?: (groupId: string) => void;
  /** Dissolve a split group cleanly back into original project groups. */
  onDissolveSplitGroup?: (groupId: string) => void;
  /** Drag-to-split viewport telemetry callbacks. */
  onTabDragMove?: (tabId: string, point: { x: number; y: number }) => void;
  onTabDragEnd?: (tabId: string, point: { x: number; y: number } | null) => boolean;
  /** Action cluster rendered at the trailing edge of the tab strip. */
  trailing?: ReactNode;
}

export function SessionTabs({
  activeSessionId,
  splitSessionIds,
  activeSplitGroupId,
  focusedSessionId,
  onToggleSplitTab,
  onSelectSplitPane,
  onSwapSplitGroup,
  onDissolveSplitGroup,
  onTabDragMove,
  onTabDragEnd,
  trailing,
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const { t } = useLanguage();
  const terminalWorkStates = useSessionWorkStates();
  const [tabs, setTabs] = useState<SessionTab[]>([]);
  const [splitGroups, setSplitGroups] = useState<SplitGroup[]>([]);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(new Set());
  // Client-only clock so the relative-time suffix that tells same-named
  // sessions apart never renders during SSR.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const previousActiveId = useRef(activeSessionId);
  const suppressTabClick = useRef(false);
  const dragClickTimer = useRef(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const lastDragPointRef = useRef<{ x: number; y: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [edgeFade, setEdgeFade] = useState({ left: false, right: false });
  // ACP chats in the strip need their own status source: the work-state
  // snapshot endpoint only knows terminal sessions, and chat permissions have
  // no tab-level signal otherwise. One list query serves every chat tab.
  const hasAcpTabs = tabs.some((tab) => tab.runtime === "acp");
  const acpList = useAcpSessionList(hasAcpTabs);
  const acpById = useMemo(
    () => new Map((acpList.data ?? []).map((summary) => [summary.id, summary] as const)),
    [acpList.data],
  );
  const workStates = useMemo(() => {
    if (acpById.size === 0) return terminalWorkStates;
    const merged = new Map(terminalWorkStates);
    for (const [id, summary] of acpById) {
      const working =
        summary.status === "running" || summary.status === "awaiting_permission" || summary.status === "initializing";
      merged.set(id, { sessionId: id, state: working ? "working" : "idle", updatedAt: summary.updatedAt });
    }
    return merged;
  }, [terminalWorkStates, acpById]);
  const acpStatusFor = (tab: SessionTab): string | undefined => {
    const summary = acpById.get(tab.id);
    if (!summary) return undefined;
    return summary.live || summary.status === "initializing" ? "running" : summary.status;
  };
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  );

  const refreshTabs = useCallback(() => {
    setTabs(readSessionTabs());
    setSplitGroups(readSplitGroups());
    setCollapsedGroups(readCollapsedSessionTabGroups());
  }, []);

  useEffect(() => {
    refreshTabs();
    window.addEventListener("storage", refreshTabs);
    window.addEventListener("forgebadger-session-tabs-changed", refreshTabs);
    window.addEventListener(SESSION_SPLITS_EVENT, refreshTabs);
    return () => {
      window.removeEventListener("storage", refreshTabs);
      window.removeEventListener("forgebadger-session-tabs-changed", refreshTabs);
      window.removeEventListener(SESSION_SPLITS_EVENT, refreshTabs);
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, [refreshTabs]);

  const setGroupCollapsed = useCallback((groupId: string, collapsed: boolean) => {
    setCollapsedGroups(setSessionTabGroupCollapsed(groupId, collapsed));
    notifySessionTabsChanged();
  }, []);

  // dnd-kit stops the drop click at document capture, so a Link's React
  // handler cannot prevent its native navigation. Cancel that default first.
  useEffect(() => {
    const preventDropClick = (event: MouseEvent) => {
      if (!suppressTabClick.current || !(event.target instanceof Element)) return;
      if (!scrollRef.current?.contains(event.target) || !event.target.closest("[data-session-tab-id]")) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("click", preventDropClick, true);
    return () => {
      window.removeEventListener("click", preventDropClick, true);
      window.clearTimeout(dragClickTimer.current);
    };
  }, []);

  const resetDragClickGuard = useCallback(() => {
    window.clearTimeout(dragClickTimer.current);
    dragClickTimer.current = window.setTimeout(() => { suppressTabClick.current = false; }, 0);
  }, []);

  // Navigation reveals the new active session; a deliberate collapse of the
  // current group stays collapsed through metadata updates and page reloads.
  useEffect(() => {
    if (previousActiveId.current === activeSessionId) return;
    const tab = readSessionTabs().find(entry => entry.id === activeSessionId);
    if (!tab) return;
    previousActiveId.current = activeSessionId;
    setGroupCollapsed(sessionTabGroupKey(tab), false);
  }, [activeSessionId, tabs, setGroupCollapsed]);

  const moveTab = useCallback((sourceId: string, targetId: string) => {
    setTabs(reorderSessionTab(sourceId, targetId));
    notifySessionTabsChanged();
  }, []);

  const reorderTab = useCallback(({ active, over }: DragEndEvent) => {
    resetDragClickGuard();
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    const droppedPoint = lastDragPointRef.current;
    lastDragPointRef.current = null;
    if (onTabDragEnd?.(String(active.id), droppedPoint)) {
      return;
    }
    if (!over || active.id === over.id) return;
    moveTab(String(active.id), String(over.id));
  }, [moveTab, onTabDragEnd, resetDragClickGuard]);

  // Keep the active tab visible when the strip overflows.
  useEffect(() => {
    const container = scrollRef.current;
    const activeTab = container?.querySelector('[aria-current="page"]')
      ?? container?.querySelector('[data-active-group="true"]');
    activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeSessionId, tabs, collapsedGroups]);

  // Fade scrolled edges of the tab strip when more tabs lie beyond either side.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const update = () => {
      setEdgeFade({
        left: element.scrollLeft > 1,
        right: element.scrollWidth - element.scrollLeft - element.clientWidth > 1,
      });
    };
    // No visible scrollbar by design; translate vertical wheel gestures into
    // horizontal scrolling so mouse users can still traverse the strip.
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      element.scrollLeft += event.deltaY;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    element.addEventListener("scroll", update, { passive: true });
    element.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", update);
      element.removeEventListener("wheel", onWheel);
    };
  }, [tabs, collapsedGroups]);

  const closeTab = useCallback((sessionId: string) => {
    const nextTabs = removeSessionTab(sessionId);
    setTabs(nextTabs);
    const nextSplits = removeSessionFromSplit(readSplitGroups(), sessionId);
    setSplitGroups(writeSplitGroups(nextSplits));
    notifySessionSplitsChanged();
    if (sessionId !== activeSessionId) {
      return;
    }

    // Never land on a dead tab: an exited session leaves a stale localStorage
    // tab whose page would show the not-found card (e.g. Copilot-command
    // sessions are auto-deleted server-side once their command finishes).
    // Prefer the most recently used running session; fall back to the session
    // list when nothing is running anymore.
    const nextActive = getLatestRunningTab(nextTabs);
    router.push(nextActive ? sessionTabHref(nextActive) : "/sessions");
  }, [activeSessionId, router]);

  const handleDissolveSplit = useCallback((groupId: string) => {
    if (onDissolveSplitGroup) {
      onDissolveSplitGroup(groupId);
      return;
    }
    setSplitGroups(writeSplitGroups(dissolveSplitGroup(readSplitGroups(), groupId)));
    notifySessionSplitsChanged();
  }, [onDissolveSplitGroup]);

  const handleSwapSplit = useCallback((groupId: string) => {
    if (onSwapSplitGroup) {
      onSwapSplitGroup(groupId);
      return;
    }
    setSplitGroups(writeSplitGroups(swapSplitGroupPanes(readSplitGroups(), groupId, 0, 1)));
    notifySessionSplitsChanged();
  }, [onSwapSplitGroup]);

  // When the CLI process exits on its own (e.g. the user runs /exit), the
  // gateway flips the session to "exited"; close its tab instead of leaving a
  // dead terminal behind. Other statuses only refresh the tab's status dot —
  // "lost" in particular must stay visible as a failure state.
  useEffect(() => {
    const onGatewayEvent = (event: Event) => {
      const detail = event instanceof CustomEvent ? (event.detail as GatewayEvent) : undefined;
      if (detail?.type !== "session_status_changed") return;
      const sessionId = detail.payload?.session_id;
      const newStatus = detail.payload?.new_status;
      if (typeof sessionId !== "string" || typeof newStatus !== "string") return;
      const tab = readSessionTabs().find((entry) => entry.id === sessionId);
      if (!tab) return;
      if (newStatus === "exited") {
        toast.info(`${tab.label} · ${t("sessions.sessionExitedTabClosed")}`);
        closeTab(tab.id);
        return;
      }
      if (tab.status !== newStatus) {
        upsertSessionTab({ ...tab, status: newStatus, updatedAt: Date.now() });
        notifySessionTabsChanged();
      }
    };
    window.addEventListener(FORGEBADGER_GATEWAY_EVENT, onGatewayEvent);
    return () => window.removeEventListener(FORGEBADGER_GATEWAY_EVENT, onGatewayEvent);
  }, [closeTab, t]);

  const { visibleIds, hiddenTabs } = splitSessionTabsByVisibility(tabs, activeSessionId, undefined, collapsedGroups);
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]));
  const crossProjectGroups = splitGroups.filter((group) => isCrossProjectSplitGroup(group, tabs));
  const crossProjectMemberIds = new Set(
    crossProjectGroups.flatMap((group) => group.sessionIds.filter(Boolean)),
  );
  const regularProjectGroups = groupSessionTabs(
    tabs.filter((tab) => !crossProjectMemberIds.has(tab.id)),
  );

  const startDragTracking = (draggedId: string) => {
    dragCleanupRef.current?.();
    lastDragPointRef.current = null;
    if (!onTabDragMove && !onTabDragEnd) return;
    const onPointerMove = (ev: PointerEvent) => {
      const point = { x: ev.clientX, y: ev.clientY };
      lastDragPointRef.current = point;
      onTabDragMove?.(draggedId, point);
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    dragCleanupRef.current = () => {
      window.removeEventListener("pointermove", onPointerMove);
    };
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={TAB_DRAG_MODIFIERS}
      onDragStart={({ active }) => {
        window.clearTimeout(dragClickTimer.current);
        suppressTabClick.current = true;
        startDragTracking(String(active.id));
      }}
      onDragCancel={() => {
        dragCleanupRef.current?.();
        dragCleanupRef.current = null;
        lastDragPointRef.current = null;
        onTabDragEnd?.("", null);
        resetDragClickGuard();
      }}
      onDragEnd={reorderTab}
      accessibility={{ screenReaderInstructions: { draggable: t("sessions.tabDragInstructions") } }}
    >
      <div className="flex h-10 min-w-0 shrink-0 items-center gap-1 border-b border-border bg-sidebar/90 pl-16 pr-1.5 md:pl-2.5" data-testid="session-tabs">
        {/* Only the tab labels scroll; the + and action cluster stay pinned right. */}
        <div
          ref={scrollRef}
          style={
            edgeFade.left || edgeFade.right
              ? {
                  maskImage: `linear-gradient(to right, ${edgeFade.left ? "transparent, black 28px" : "black"}, ${edgeFade.right ? "black calc(100% - 36px), transparent" : "black"})`,
                  WebkitMaskImage: `linear-gradient(to right, ${edgeFade.left ? "transparent, black 28px" : "black"}, ${edgeFade.right ? "black calc(100% - 36px), transparent" : "black"})`,
                }
              : undefined
          }
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {crossProjectGroups.map((group) => {
            const memberTabs = group.sessionIds
              .map((sid) => tabById.get(sid))
              .filter((tab): tab is SessionTab => Boolean(tab));
            if (memberTabs.length === 0) return null;
            const projectsMeta = splitGroupProjects(group, tabs, t("sessions.unknownProject"));
            const groupActive =
              activeSplitGroupId === group.id ||
              memberTabs.some((tab) => tab.id === activeSessionId);
            const title = projectsMeta.map((p) => p.name).join(" + ") || t("sessions.splitGroupBadge");
            const canSwap = memberTabs.length === 2;
            return (
              <div
                key={group.id}
                role="group"
                aria-label={`${t("sessions.splitGroupBadge")} · ${title}`}
                data-split-group-id={group.id}
                data-cross-project-split="true"
                className={cn(
                  "flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 transition-colors",
                  groupActive
                    ? "border-brand/55 bg-brand/10"
                    : "border-border/75 bg-card/65 hover:border-border",
                )}
              >
                <span className="flex shrink-0 items-center gap-1 pr-0.5 text-[11px] font-medium text-foreground">
                  <Columns2 className="size-3 text-brand" aria-hidden="true" />
                  <span className="flex items-center -space-x-0.5">
                    {projectsMeta.slice(0, 3).map((proj) => (
                      <span
                        key={proj.key}
                        className="size-2 rounded-full ring-1 ring-background"
                        style={{ backgroundColor: proj.color }}
                      />
                    ))}
                  </span>
                  <span className="max-w-36 truncate">{title}</span>
                </span>
                {memberTabs.map((tab) => {
                  const isFocused = groupActive && (focusedSessionId ?? activeSessionId) === tab.id;
                  const projName = tab.projectName ?? t("sessions.unknownProject");
                  return (
                    <SessionTabItem
                      key={tab.id}
                      tab={tab}
                      projectColorDot={sessionTabGroupColor(projName)}
                      workState={workStates.get(tab.id)?.state}
                      active={isFocused}
                      inSplit={groupActive && !isFocused}
                      now={now}
                      pinSplitLabel={t("sessions.unpinFromSplit")}
                      closeLabel={t("sessions.closeTab")}
                      reorderLabel={t("sessions.reorderTab").replace("{session}", tab.label)}
                      onNavigate={
                        group.id === activeSplitGroupId && onSelectSplitPane
                          ? () => onSelectSplitPane(group.id, tab.id)
                          : undefined
                      }
                      onClose={() => closeTab(tab.id)}
                      onReorder={moveTab}
                    />
                  );
                })}
                {canSwap ? (
                  <button
                    type="button"
                    title={t("sessions.splitSwap")}
                    aria-label={t("sessions.splitSwap")}
                    onClick={() => handleSwapSplit(group.id)}
                    className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <ArrowLeftRight className="size-3" />
                  </button>
                ) : null}
                <button
                  type="button"
                  title={t("sessions.splitSeparate")}
                  aria-label={`${t("sessions.splitSeparate")} ${title}`}
                  onClick={() => handleDissolveSplit(group.id)}
                  className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <Unlink2 className="size-3" />
                </button>
              </div>
            );
          })}
          {crossProjectGroups.length > 0 && regularProjectGroups.length > 0 && (
            <span aria-hidden="true" className="mx-1 h-5 border-l border-border/80" />
          )}
          {regularProjectGroups.map((group, groupIndex) => {
            const visibleGroupTabs = group.tabs.filter(
              (tab) => visibleIds.has(tab.id) || splitSessionIds?.has(tab.id),
            );
            const collapsed = collapsedGroups.has(group.id);
            const groupColor = sessionTabGroupColor(group.projectName ?? "");
            const groupProjectId = group.tabs.find((tab) => tab.projectId)?.projectId;
            const projectName = group.projectName ?? t("sessions.unknownProject");
            const toggleLabel = t(collapsed ? "sessions.expandTabGroup" : "sessions.collapseTabGroup")
              .replace("{project}", projectName);
            const groupElementId = `session-tab-group-${encodeURIComponent(group.id)}`;

            // Partition visible tabs inside this project group into same-project split capsules + standalone tabs.
            const renderedUnits: Array<
              | { kind: "split"; group: SplitGroup; tabs: SessionTab[] }
              | { kind: "single"; tab: SessionTab }
            > = [];
            const seenSplitInGroup = new Set<string>();
            for (const tab of visibleGroupTabs) {
              const memberSplit = findSplitGroupForSession(splitGroups, tab.id);
              if (memberSplit && !crossProjectGroups.some((cg) => cg.id === memberSplit.id)) {
                if (seenSplitInGroup.has(memberSplit.id)) continue;
                seenSplitInGroup.add(memberSplit.id);
                const capsuleTabs = memberSplit.sessionIds
                  .map((sid) => visibleGroupTabs.find((candidate) => candidate.id === sid) ?? tabById.get(sid))
                  .filter((candidate): candidate is SessionTab => Boolean(candidate));
                renderedUnits.push({ kind: "split", group: memberSplit, tabs: capsuleTabs });
              } else {
                renderedUnits.push({ kind: "single", tab });
              }
            }

            return (
              <div key={group.id} role="group" aria-label={projectName} className="flex shrink-0 items-center gap-1">
                {groupIndex > 0 && (
                  <span aria-hidden="true" className="mx-0.5 h-4 border-l border-border/60" />
                )}
                <button
                  type="button"
                  className="inline-flex h-7 max-w-44 shrink-0 items-center gap-1.5 rounded-md border border-border/60 bg-card/55 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 data-[active-group=true]:border-border data-[active-group=true]:bg-card/85 data-[active-group=true]:text-foreground"
                  title={toggleLabel}
                  aria-label={toggleLabel}
                  aria-expanded={!collapsed}
                  aria-controls={groupElementId}
                  data-active-group={group.tabs.some(tab => tab.id === activeSessionId) ? "true" : undefined}
                  onClick={() => setGroupCollapsed(group.id, !collapsed)}
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: groupColor }}
                  />
                  <span className="truncate">{projectName}</span>
                  <span className="forgebadger-tabular-nums shrink-0 text-[10px] opacity-65">
                    {group.tabs.length}
                  </span>
                  <ChevronRight className={cn("size-3 shrink-0 opacity-60 transition-transform duration-150", !collapsed && "rotate-90")} aria-hidden="true" />
                </button>
                <SortableContext items={visibleGroupTabs.map(tab => tab.id)} strategy={horizontalListSortingStrategy}>
                  <div id={groupElementId} className="flex items-center gap-1">
                    {renderedUnits.map((unit) => {
                      if (unit.kind === "split") {
                        const splitActive =
                          activeSplitGroupId === unit.group.id ||
                          unit.tabs.some((tab) => tab.id === activeSessionId);
                        return (
                          <div
                            key={unit.group.id}
                            data-split-group-id={unit.group.id}
                            className={cn(
                              "flex items-center gap-0.5 rounded-md border px-0.5 py-0.5",
                              splitActive
                                ? "border-brand/50 bg-brand/8"
                                : "border-border/70 bg-muted/25",
                            )}
                          >
                            {unit.tabs.map((tab) => {
                              const isFocused = splitActive
                                ? (focusedSessionId ?? activeSessionId) === tab.id
                                : tab.id === activeSessionId;
                              return (
                                <SessionTabItem
                                  key={tab.id}
                                  tab={tab}
                                  workState={workStates.get(tab.id)?.state}
                                  runtimeStatus={acpStatusFor(tab)}
                                  pendingApprovals={acpById.get(tab.id)?.pendingPermissionCount}
                                  active={isFocused}
                                  inSplit={splitActive && !isFocused}
                                  now={now}
                                  pinSplitLabel={t("sessions.unpinFromSplit")}
                                  closeLabel={t("sessions.closeTab")}
                                  reorderLabel={t("sessions.reorderTab").replace("{session}", tab.label)}
                                  onNavigate={
                                    unit.group.id === activeSplitGroupId && onSelectSplitPane
                                      ? () => onSelectSplitPane(unit.group.id, tab.id)
                                      : undefined
                                  }
                                  onToggleSplit={
                                    onToggleSplitTab && !isFocused && sessionTabSupportsSplit(tab)
                                      ? () => onToggleSplitTab(tab.id)
                                      : undefined
                                  }
                                  onClose={() => closeTab(tab.id)}
                                  onReorder={moveTab}
                                />
                              );
                            })}
                            <button
                              type="button"
                              title={t("sessions.splitSeparate")}
                              aria-label={t("sessions.splitSeparate")}
                              onClick={() => handleDissolveSplit(unit.group.id)}
                              className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            >
                              <Unlink2 className="size-3" />
                            </button>
                          </div>
                        );
                      }

                      const tab = unit.tab;
                      const active = tab.id === activeSessionId || pathname === sessionTabHref(tab);
                      const inSplit = !active && Boolean(splitSessionIds?.has(tab.id));
                      return (
                        <SessionTabItem
                          key={tab.id}
                          tab={tab}
                          workState={workStates.get(tab.id)?.state}
                          runtimeStatus={acpStatusFor(tab)}
                          pendingApprovals={acpById.get(tab.id)?.pendingPermissionCount}
                          active={active}
                          inSplit={inSplit}
                          now={now}
                          pinSplitLabel={t(inSplit ? "sessions.unpinFromSplit" : "sessions.pinToSplit")}
                          closeLabel={t("sessions.closeTab")}
                          reorderLabel={t("sessions.reorderTab").replace("{session}", tab.label)}
                          onToggleSplit={
                            onToggleSplitTab && !active && sessionTabSupportsSplit(tab)
                              ? () => onToggleSplitTab(tab.id)
                              : undefined
                          }
                          onClose={() => closeTab(tab.id)}
                          onReorder={moveTab}
                        />
                      );
                    })}
                  </div>
                </SortableContext>
                {group.projectName && groupProjectId && (
                  <NewCliSessionButton
                    projectId={groupProjectId}
                    projectName={group.projectName}
                  />
                )}
              </div>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-1 pl-1">
          {hiddenTabs.length > 0 && (
            <OverflowTabsMenu
              workStates={workStates}
              hiddenTabs={hiddenTabs}
              overflowLabel={t("sessions.overflowTabs")}
              onNavigate={(id) => {
                // Restore the tab immediately on click so the strip reflects the
                // switch before the navigation resolves (mirrors the board's
                // openSession), then navigate.
                const tab = tabs.find((entry) => entry.id === id);
                if (tab) {
                  setGroupCollapsed(sessionTabGroupKey(tab), false);
                  upsertSessionTab(tab);
                  notifySessionTabsChanged();
                }
                const target = tabs.find((entry) => entry.id === id);
                router.push(id ? (target ? sessionTabHref(target) : `/sessions/${id}`) : "/sessions");
              }}
            />
          )}
          <Button
            asChild
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            title={t("sessions.openSessionList")}
            aria-label={t("sessions.openSessionList")}
          >
            <Link href="/sessions">
              <Plus className="size-3.5" />
            </Link>
          </Button>
          {trailing}
        </div>
      </div>
    </DndContext>
  );
}

function SessionTabItem({
  tab,
  projectColorDot,
  workState,
  runtimeStatus,
  pendingApprovals,
  active,
  inSplit = false,
  now,
  pinSplitLabel,
  closeLabel,
  reorderLabel,
  onNavigate,
  onToggleSplit,
  onClose,
  onReorder,
}: {
  tab: SessionTab;
  projectColorDot?: string;
  workState?: SessionWorkState["state"];
  /** Live status for tabs whose owner keeps it elsewhere (ACP chats). */
  runtimeStatus?: string | undefined;
  /** Permission prompts waiting on the user, shown as a warning badge. */
  pendingApprovals?: number | undefined;
  active: boolean;
  inSplit?: boolean;
  now: number | null;
  pinSplitLabel: string;
  closeLabel: string;
  reorderLabel: string;
  onNavigate?: (() => void) | undefined;
  onToggleSplit?: (() => void) | undefined;
  onClose: () => void;
  onReorder: (sourceId: string, targetId: string) => void;
}) {
  const brand = getCliBrand(tab.aiTool);
  const { language } = useLanguage();
  const text = tab.lastPrompt ?? tab.label;
  // Same-named sessions (default name = project name) are told apart by the
  // tab's last update time when no prompt has been recorded yet.
  const relativeSuffix =
    !tab.lastPrompt && now !== null ? ` · ${formatRelativeTime(tab.updatedAt, now, language)}` : "";
  const queryClient = useQueryClient();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
    data: { groupId: sessionTabGroupKey(tab) },
  });

  return (
    <div
      ref={setNodeRef}
      data-session-tab-id={tab.id}
      onPointerDown={(event) => {
        if (event.target instanceof Element && event.target.closest("button")) return;
        listeners?.onPointerDown?.(event);
      }}
      className={cn(
        "relative select-none cursor-grab active:cursor-grabbing",
        isDragging && "z-10 opacity-80",
        active
          ? "group flex h-7 max-w-60 shrink-0 items-center gap-2 rounded-md border border-border bg-card px-2.5 text-left text-xs text-foreground shadow-xs transition-colors duration-150 after:pointer-events-none after:absolute after:inset-x-2 after:bottom-0 after:border-b-2 after:border-[var(--tab-brand-color)]"
          : inSplit
            ? "group flex h-7 max-w-60 shrink-0 items-center gap-2 rounded-md border border-brand/45 bg-brand/8 px-2.5 text-left text-xs text-foreground transition-colors duration-150 hover:bg-brand/12"
            : "group flex h-7 max-w-60 shrink-0 items-center gap-2 rounded-md border border-transparent bg-transparent px-2.5 text-left text-xs text-muted-foreground transition-colors duration-150 hover:border-border/60 hover:bg-card/50 hover:text-foreground"
      )}
      style={{
        "--tab-brand-color": brand.color,
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        transition: transition ?? undefined,
      } as CSSProperties}
      title={`${text}${tab.projectName ? ` · ${tab.projectName}` : ""} · ${brand.label}`}
    >
      <button
        ref={setActivatorNodeRef}
        type="button"
        className="sr-only"
        {...attributes}
        {...listeners}
        aria-label={reorderLabel}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          event.stopPropagation();
          const group = groupSessionTabs(readSessionTabs()).find(group => group.id === sessionTabGroupKey(tab));
          const index = group?.tabs.findIndex(entry => entry.id === tab.id) ?? -1;
          if (index < 0) return;
          const target = group?.tabs[index + (event.key === "ArrowLeft" ? -1 : 1)];
          if (target) onReorder(tab.id, target.id);
        }}
      />
      <span className="flex shrink-0 items-center gap-1.5">
        {projectColorDot ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: projectColorDot }}
          />
        ) : null}
        <SessionWorkDot tab={runtimeStatus ? { ...tab, status: runtimeStatus } : tab} state={workState} />
        {/* Official CLI logo; fall back to the text short label for unknown CLIs.
            mcode renders its full app-icon tile (blue tile + white card + thin
            frame), so it gets one size step up here to match the visual weight
            of the filled single-color marks at this small slot. */}
        {brand.id !== "unknown" ? (
          <CliBrandIcon
            aiTool={tab.aiTool}
            className={brand.id === "mcode" ? "size-3.5" : "size-3"}
          />
        ) : (
          <span
            className="text-[10px] font-semibold uppercase tracking-wider"
            style={{ color: brand.color }}
          >
            {brand.shortLabel}
          </span>
        )}
      </span>
      <Link
        href={sessionTabHref(tab)}
        draggable={false}
        aria-current={active ? "page" : undefined}
        className="min-w-0 flex-1 truncate"
        onClick={(event) => {
          if (onNavigate) {
            event.preventDefault();
            onNavigate();
          }
        }}
        onMouseEnter={() => prefetchSessionData(queryClient, tab)}
      >
        {text}
        {relativeSuffix ? <span className="text-muted-foreground">{relativeSuffix}</span> : null}
      </Link>
      <AcpPendingBadge count={pendingApprovals ?? 0} />
      {onToggleSplit ? (
        <button
          type="button"
          title={pinSplitLabel}
          aria-label={`${pinSplitLabel} ${tab.label}`}
          aria-pressed={inSplit}
          className={cn(
            "shrink-0 rounded p-0.5 transition-opacity duration-150 focus-visible:opacity-100",
            inSplit
              ? "text-brand opacity-100 hover:bg-brand/15"
              : "text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover:opacity-100",
          )}
          onClick={(event) => {
            event.stopPropagation();
            onToggleSplit();
          }}
        >
          <Columns2 className="size-3" />
        </button>
      ) : null}
      <button
        type="button"
        aria-label={`${closeLabel} ${tab.label}`}
        className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity duration-150 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

/**
 * Collapsed view for tabs beyond the inline strip: a "…" button whose menu
 * lists the hidden sessions so a pathological number of running tabs can't
 * turn the strip into an endless horizontal scroll.
 */
function OverflowTabsMenu({
  hiddenTabs,
  workStates,
  overflowLabel,
  onNavigate,
}: {
  hiddenTabs: SessionTab[];
  workStates: ReadonlyMap<string, SessionWorkState>;
  overflowLabel: string;
  onNavigate: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 self-center text-muted-foreground"
          title={overflowLabel}
          aria-label={`${overflowLabel} (${hiddenTabs.length})`}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>{overflowLabel}</DropdownMenuLabel>
        {hiddenTabs.map((tab) => {
          const brand = getCliBrand(tab.aiTool);
          return (
            <DropdownMenuItem
              key={tab.id}
              onSelect={() => onNavigate(tab.id)}
              onMouseEnter={() => prefetchSessionData(queryClient, tab)}
            >
              <span className="flex min-w-0 items-center gap-2">
                <SessionWorkDot tab={tab} state={workStates.get(tab.id)?.state} />
                {brand.id !== "unknown" ? (
                  <CliBrandIcon aiTool={tab.aiTool} className="size-3.5 shrink-0" />
                ) : null}
                <span className="min-w-0 flex-1 truncate">
                  {tab.lastPrompt ?? tab.label}
                </span>
                {tab.projectName ? (
                  <span className="shrink-0 truncate text-[10px] text-muted-foreground">
                    {tab.projectName}
                  </span>
                ) : null}
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SessionWorkDot({ tab, state }: { tab: SessionTab; state?: SessionWorkState["state"] }) {
  const { t } = useLanguage();
  const working = tab.status === "running" && state === "working";
  const label = t(tab.status !== "running" ? "sessions.workInactive"
    : working ? "sessions.workWorking" : state === "idle" ? "sessions.workIdle" : "sessions.workUnknown");
  return <span
    data-session-work-id={tab.id}
    data-work-state={tab.status === "running" ? state ?? "unknown" : "idle"}
    role="img" aria-label={label} title={label}
    className={cn("size-1.5 shrink-0 rounded-full", working ? "motion-safe:animate-pulse" : "opacity-50")}
    style={{ backgroundColor: getCliBrand(tab.aiTool).color }}
  />;
}

/**
 * "Waiting for you" on a chat tab: a permission prompt blocks the turn until
 * the user answers, so the strip is the place it must be visible from another
 * page.
 */
function AcpPendingBadge({ count }: { count: number }) {
  const { t } = useLanguage();
  if (count <= 0) return null;
  const label = t("sessions.acpAwaitingApproval").replace("{count}", String(count));
  return (
    <span
      title={label}
      aria-label={label}
      className="forgebadger-tabular-nums inline-flex shrink-0 items-center gap-0.5 rounded-full bg-warning/15 px-1.5 text-[10px] font-medium text-warning"
    >
      <ShieldAlert className="size-2.5" aria-hidden="true" />
      {count}
    </span>
  );
}

/**
 * "+" appended after a project's last tab: opens the CLI picker and creates a
 * new session for that project with the chosen CLI.
 */
function NewCliSessionButton({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const router = useRouter();
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);

  const label = `${t("projects.newSession")} · ${projectName}`;

  return (
    <>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
          title={label}
          aria-label={label}
          onClick={() => setOpen(true)}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </Button>
      <SessionLaunchDialog
        projectId={projectId}
        projectName={projectName}
        open={open}
        onOpenChange={setOpen}
        onCreated={(session) => {
          const created = sessionToTab(session);
          upsertSessionTab(created);
          notifySessionTabsChanged();
          router.push(sessionTabHref(created));
        }}
      />
    </>
  );
}
