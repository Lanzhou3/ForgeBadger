"use client";

import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Ban,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDot,
  Copy,
  FilePen,
  Globe,
  Info,
  Loader2,
  MoveRight,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Shuffle,
  Square,
  SquareTerminal,
  Trash2,
  TriangleAlert,
  Wrench,
  XCircle,
} from "lucide-react";

import { CliBrandIcon } from "@/components/cli-brand-icon";
import { CopilotMarkdown, StreamingCopilotMarkdown } from "@/components/copilot/copilot-markdown";
import type {
  AcpAgentItem,
  AcpNoticeItem,
  AcpPermissionItem,
  AcpPermissionOption,
  AcpPlanItem,
  AcpSessionDetail,
  AcpThoughtItem,
  AcpToolItem,
  AcpTurnEndItem,
  AcpUserItem,
} from "@/lib/acp-api";
import { cn } from "@/lib/utils";
import { useAcpCopy, type AcpCopy } from "./acp-copy";
import { AcpDiffView } from "./AcpDiffView";
import { AcpMessageImages } from "./AcpMessageImages";
import {
  diffStats,
  formatDuration,
  groupTimeline,
  shortPath,
  summarizeSteps,
  type AcpTurnBlock,
  type AgentStep,
} from "./acp-timeline-model";

export type PermissionDecision = { requestId: string; optionId?: string; decision?: "allow" | "reject" };

interface TimelineProps {
  detail: AcpSessionDetail;
  now: number;
  onRespond: (decision: PermissionDecision) => void;
  respondPending: boolean;
}

export function AcpTimeline({ detail, now, onRespond, respondPending }: TimelineProps) {
  const blocks = useMemo(() => groupTimeline(detail.timeline), [detail.timeline]);
  const firstPendingId = useMemo(
    () => detail.timeline.find((item) => item.kind === "permission" && item.state === "pending")?.id ?? null,
    [detail.timeline],
  );
  return (
    <div className="space-y-7">
      {blocks.map((block) =>
        block.type === "notice" ? (
          <NoticePill key={block.key} notice={block.notice} />
        ) : (
          <TurnView
            key={block.key}
            block={block}
            detail={detail}
            live={block.key === detail.activeTurnId}
            now={now}
            firstPendingId={firstPendingId}
            onRespond={onRespond}
            respondPending={respondPending}
          />
        ),
      )}
    </div>
  );
}

function TurnView({
  block,
  detail,
  live,
  now,
  firstPendingId,
  onRespond,
  respondPending,
}: {
  block: AcpTurnBlock;
  detail: AcpSessionDetail;
  live: boolean;
  now: number;
  firstPendingId: string | null;
  onRespond: (decision: PermissionDecision) => void;
  respondPending: boolean;
}) {
  const c = useAcpCopy();
  const segments = useMemo(() => segmentSteps(block.steps), [block.steps]);
  const lastStep = block.steps[block.steps.length - 1];
  const streamingText = live && lastStep?.kind === "agent";
  const showAgent = block.steps.length > 0 || live || block.end;

  return (
    <section className="forgebadger-animate-in space-y-3" aria-live={live ? "polite" : undefined}>
      {block.user ? <UserBubble item={block.user} /> : null}
      {showAgent ? (
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 text-xs">
            <span className="flex size-6 items-center justify-center rounded-md border border-border/70 bg-card shadow-xs">
              <CliBrandIcon aiTool={detail.cliId ?? detail.agentId} className="size-3.5" />
            </span>
            <span className="font-medium text-foreground">{detail.agentLabel}</span>
            {live && detail.turnStartedAt ? (
              <span className="forgebadger-tabular-nums text-muted-foreground">
                · {c.fmt("workingFor", { duration: formatDuration(now - detail.turnStartedAt) })}
              </span>
            ) : null}
          </div>
          <div className="space-y-2.5 pl-8">
            {segments.map((segment, index) => {
              const isLast = index === segments.length - 1;
              if (segment.type === "activity") {
                return (
                  <ActivityGroup
                    key={segment.key}
                    steps={segment.steps}
                    live={live && isLast}
                    workingDir={detail.workingDir}
                  />
                );
              }
              const step = segment.step;
              if (step.kind === "agent") {
                return <AgentText key={step.id} item={step} streaming={streamingText && isLast} />;
              }
              if (step.kind === "plan") return <PlanCard key={step.id} item={step} />;
              if (step.kind === "permission") {
                const tool = step.toolCallId
                  ? (block.steps.find((s) => s.kind === "tool" && s.id === step.toolCallId) as AcpToolItem | undefined)
                  : undefined;
                return step.state === "pending" ? (
                  <PermissionCard
                    key={step.id}
                    item={step}
                    tool={tool}
                    agentLabel={detail.agentLabel}
                    workingDir={detail.workingDir}
                    focused={step.id === firstPendingId}
                    busy={respondPending}
                    onRespond={onRespond}
                  />
                ) : (
                  <ResolvedPermission key={step.id} item={step} />
                );
              }
              if (step.kind === "notice") return <NoticePill key={step.id} notice={step} />;
              return null;
            })}
            {live && !streamingText && detail.status !== "awaiting_permission" ? <WorkingIndicator /> : null}
            {block.end ? <TurnFooter end={block.end} steps={block.steps} /> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}

type Segment =
  | { type: "activity"; key: string; steps: Array<AcpToolItem | AcpThoughtItem> }
  | { type: "single"; key: string; step: AgentStep };

/** Consecutive tool calls and thoughts share one compact activity card. */
function segmentSteps(steps: readonly AgentStep[]): Segment[] {
  const out: Segment[] = [];
  for (const step of steps) {
    if (step.kind === "tool" || step.kind === "thought") {
      const last = out[out.length - 1];
      if (last?.type === "activity") last.steps.push(step);
      else out.push({ type: "activity", key: step.id, steps: [step] });
    } else {
      out.push({ type: "single", key: step.id, step });
    }
  }
  return out;
}

const COLLAPSE_AFTER = 6;

function ActivityGroup({
  steps,
  live,
  workingDir,
}: {
  steps: Array<AcpToolItem | AcpThoughtItem>;
  live: boolean;
  workingDir: string;
}) {
  const c = useAcpCopy();
  const [expanded, setExpanded] = useState(false);
  const collapsible = !live && steps.length > COLLAPSE_AFTER;
  const hidden = collapsible && !expanded ? steps.length - 3 : 0;
  const visible = hidden > 0 ? steps.slice(-3) : steps;
  return (
    <div className="overflow-hidden rounded-xl border border-border/70 bg-card/70 shadow-xs">
      {hidden > 0 ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="flex w-full items-center gap-2 border-b border-border/60 px-3 py-1.5 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
        >
          <ChevronRight className="size-3" aria-hidden="true" />
          {c.fmt("showMore", { count: steps.length })}
        </button>
      ) : null}
      <ul className="divide-y divide-border/50">
        {visible.map((step, index) => (
          <li key={step.id}>
            {step.kind === "tool" ? (
              <ToolRow item={step} workingDir={workingDir} />
            ) : (
              <ThoughtRow item={step} live={live && index === visible.length - 1} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function toolKindIcon(kind: string) {
  switch (kind) {
    case "read":
      return BookOpen;
    case "edit":
      return FilePen;
    case "delete":
      return Trash2;
    case "move":
      return MoveRight;
    case "search":
      return Search;
    case "execute":
      return SquareTerminal;
    case "think":
      return Brain;
    case "fetch":
      return Globe;
    case "switch_mode":
      return Shuffle;
    default:
      return Wrench;
  }
}

export function toolKindLabel(kind: string, c: AcpCopy): string {
  const map: Record<string, string> = {
    read: c.kindRead,
    edit: c.kindEdit,
    delete: c.kindDelete,
    move: c.kindMove,
    search: c.kindSearch,
    execute: c.kindExecute,
    think: c.kindThink,
    fetch: c.kindFetch,
    switch_mode: c.kindSwitchMode,
  };
  return map[kind] ?? c.kindOther;
}

function ToolStatusIcon({ status }: { status: string }) {
  if (status === "completed") return <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />;
  if (status === "failed") return <XCircle className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />;
  if (status === "cancelled") return <Ban className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
  if (status === "in_progress") return <Loader2 className="size-3.5 shrink-0 animate-spin text-brand" aria-hidden="true" />;
  return <Circle className="size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />;
}

const ToolRow = memo(function ToolRow({ item, workingDir }: { item: AcpToolItem; workingDir: string }) {
  const c = useAcpCopy();
  const [open, setOpen] = useState(false);
  const Icon = toolKindIcon(item.toolKind);
  const location = item.locations[0];
  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const content of item.content) {
      if (content.type !== "diff") continue;
      const s = diffStats(content.oldText, content.newText);
      added += s.added;
      removed += s.removed;
    }
    return { added, removed, any: item.content.some((content) => content.type === "diff") };
  }, [item.content]);
  const expandable = item.content.length > 0 || Boolean(item.rawInput) || Boolean(item.rawOutput);

  return (
    <div className={cn(item.status === "failed" && "bg-destructive/[0.04]")}>
      <button
        type="button"
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
        onClick={() => setOpen((v) => !v)}
        className="group flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-xs transition-colors enabled:hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
      >
        <ToolStatusIcon status={item.status} />
        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="sr-only">{toolKindLabel(item.toolKind, c)}</span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-foreground/90",
            item.toolKind === "execute" && "font-mono text-[11.5px]",
            item.status === "in_progress" && "forgebadger-acp-shimmer",
          )}
          title={item.title}
        >
          {item.title}
        </span>
        {location ? (
          <span
            className="hidden max-w-[180px] shrink-0 truncate rounded border border-border/60 bg-muted/40 px-1.5 py-px font-mono text-[10.5px] text-muted-foreground sm:inline"
            title={location.path}
          >
            {shortPath(location.path, workingDir)}
            {location.line ? `:${location.line}` : ""}
          </span>
        ) : null}
        {stats.any ? (
          <span className="forgebadger-tabular-nums shrink-0 font-mono text-[10.5px]">
            <span className="text-success">+{stats.added}</span> <span className="text-destructive">−{stats.removed}</span>
          </span>
        ) : null}
        {expandable ? (
          <ChevronRight
            className={cn("size-3.5 shrink-0 text-muted-foreground/70 transition-transform", open && "rotate-90")}
            aria-hidden="true"
          />
        ) : null}
      </button>
      <div className="forgebadger-collapse-grid" data-open={open}>
        <div>{open ? <ToolBody item={item} workingDir={workingDir} /> : null}</div>
      </div>
    </div>
  );
});

function ToolBody({ item, workingDir }: { item: AcpToolItem; workingDir: string }) {
  const c = useAcpCopy();
  const hasText = item.content.some((content) => content.type === "text");
  return (
    <div className="space-y-2 border-t border-border/50 bg-muted/15 px-3 py-2.5">
      {item.content.map((content, index) => {
        if (content.type === "diff") {
          return (
            <AcpDiffView
              key={index}
              path={content.path}
              oldText={content.oldText}
              newText={content.newText}
              {...(content.truncated ? { truncated: true } : {})}
              workingDir={workingDir}
            />
          );
        }
        if (content.type === "text") {
          return (
            <pre
              key={index}
              className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-background/70 px-3 py-2 font-mono text-[11px] leading-relaxed text-foreground/85"
            >
              {content.text}
            </pre>
          );
        }
        if (content.type === "terminal") {
          return (
            <p key={index} className="text-[11px] text-muted-foreground">
              {c.toolTerminal}
            </p>
          );
        }
        return (
          <a
            key={index}
            href={content.uri}
            target="_blank"
            rel="noreferrer"
            className="block truncate font-mono text-[11px] text-brand hover:underline"
          >
            {content.name ?? content.uri}
          </a>
        );
      })}
      {item.rawInput ? <RawBlock label={c.toolInput} text={item.rawInput} /> : null}
      {item.rawOutput && !hasText ? <RawBlock label={c.toolOutput} text={item.rawOutput} /> : null}
    </div>
  );
}

function RawBlock({ label, text }: { label: string; text: string }) {
  return (
    <details className="group/raw text-[11px]">
      <summary className="cursor-pointer select-none text-muted-foreground hover:text-foreground">{label}</summary>
      <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-background/70 px-3 py-2 font-mono text-[11px] text-foreground/80">
        {text}
      </pre>
    </details>
  );
}

const ThoughtRow = memo(function ThoughtRow({ item, live }: { item: AcpThoughtItem; live: boolean }) {
  const c = useAcpCopy();
  const [open, setOpen] = useState(false);
  const firstLine = item.text.trim().split("\n")[0]?.slice(0, 120) ?? "";
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
      >
        <Brain className="size-3.5 shrink-0" aria-hidden="true" />
        {live ? (
          <span className="forgebadger-acp-shimmer font-medium">{c.thinking}…</span>
        ) : (
          <>
            <span className="shrink-0 font-medium">{c.thought}</span>
            <span className="min-w-0 flex-1 truncate italic text-muted-foreground/80">{firstLine}</span>
          </>
        )}
        <ChevronRight
          className={cn("ml-auto size-3.5 shrink-0 text-muted-foreground/70 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
      </button>
      <div className="forgebadger-collapse-grid" data-open={open}>
        <div>
          {open ? (
            <p className="whitespace-pre-wrap border-t border-border/50 bg-muted/15 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
              {item.text}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
});

const AgentText = memo(function AgentText({ item, streaming }: { item: AcpAgentItem; streaming: boolean }) {
  return (
    <div className={cn("text-sm leading-relaxed text-foreground", streaming && "forgebadger-acp-caret")}>
      {streaming ? <StreamingCopilotMarkdown text={item.text} /> : <CopilotMarkdown content={item.text} />}
    </div>
  );
});

function UserBubble({ item }: { item: AcpUserItem }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group flex justify-end">
      <div className="flex max-w-[85%] flex-col items-end gap-1">
        {item.images?.length ? <AcpMessageImages images={item.images} /> : null}
        {item.text ? (
          <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-brand/15 bg-brand/[0.07] px-3.5 py-2 text-sm leading-relaxed text-foreground">
            {item.text}
          </div>
        ) : null}
        <button
          type="button"
          aria-label="Copy"
          onClick={() => {
            void navigator.clipboard?.writeText(item.text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            });
          }}
          className="flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
        </button>
      </div>
    </div>
  );
}

function PlanCard({ item }: { item: AcpPlanItem }) {
  const c = useAcpCopy();
  const done = item.entries.filter((entry) => entry.status === "completed").length;
  const total = item.entries.length;
  return (
    <div className="rounded-xl border border-border/70 bg-card/70 px-3.5 py-3 shadow-xs">
      <div className="mb-2 flex items-center gap-2 text-xs font-medium text-foreground">
        <span>{c.plan}</span>
        <span className="forgebadger-tabular-nums text-muted-foreground">
          {done}/{total}
        </span>
        <div className="ml-1 h-1 flex-1 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-brand transition-[width] duration-500 ease-out"
            style={{ width: `${total ? (done / total) * 100 : 0}%` }}
          />
        </div>
      </div>
      <ol className="space-y-1">
        {item.entries.map((entry, index) => (
          <li key={index} className="flex items-start gap-2 text-xs">
            {entry.status === "completed" ? (
              <CheckCircle2 className="mt-px size-3.5 shrink-0 text-success" aria-hidden="true" />
            ) : entry.status === "in_progress" ? (
              <CircleDot className="forgebadger-pulse-dot mt-px size-3.5 shrink-0 text-brand" aria-hidden="true" />
            ) : (
              <Circle className="mt-px size-3.5 shrink-0 text-muted-foreground/50" aria-hidden="true" />
            )}
            <span
              className={cn(
                "leading-snug",
                entry.status === "completed" ? "text-muted-foreground line-through decoration-muted-foreground/40" : "text-foreground/90",
                entry.status === "in_progress" && "font-medium text-foreground",
              )}
            >
              {entry.content}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function permissionOptionLabel(option: AcpPermissionOption, c: AcpCopy): string {
  switch (option.kind) {
    case "allow_once":
      return c.optAllowOnce;
    case "allow_always":
      return c.optAllowAlways;
    case "reject_once":
      return c.optRejectOnce;
    case "reject_always":
      return c.optRejectAlways;
    default:
      return option.name;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function PermissionCard({
  item,
  tool,
  agentLabel,
  workingDir,
  focused,
  busy,
  onRespond,
}: {
  item: AcpPermissionItem;
  tool: AcpToolItem | undefined;
  agentLabel: string;
  workingDir: string;
  focused: boolean;
  busy: boolean;
  onRespond: (decision: PermissionDecision) => void;
}) {
  const c = useAcpCopy();
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const options = item.options.length > 0 ? item.options : [];
  const Icon = toolKindIcon(tool?.toolKind ?? "other");

  useEffect(() => {
    if (!focused) return;
    // Take focus only when nothing editable has it, so typing is never hijacked.
    if (!isEditableTarget(document.activeElement)) primaryRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (busy || isEditableTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") {
        event.preventDefault();
        const reject = options.find((option) => option.kind === "reject_once") ?? options.find((option) => option.kind.startsWith("reject"));
        onRespond(reject ? { requestId: item.id, optionId: reject.optionId } : { requestId: item.id, decision: "reject" });
        return;
      }
      const n = Number(event.key);
      if (Number.isInteger(n) && n >= 1 && n <= options.length) {
        event.preventDefault();
        onRespond({ requestId: item.id, optionId: options[n - 1]!.optionId });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused, busy, options, item.id, onRespond]);

  const diff = tool?.content.find((content) => content.type === "diff");
  const text = tool?.content.find((content) => content.type === "text");
  const primaryIndex = Math.max(0, options.findIndex((option) => option.kind === "allow_once"));

  return (
    <div
      role="alertdialog"
      aria-label={c.fmt("permissionTitle", { agent: agentLabel })}
      className="forgebadger-panel-pop overflow-hidden rounded-xl border border-warning/45 bg-card shadow-raised ring-4 ring-warning/10"
    >
      <div className="flex items-center gap-2 border-b border-warning/25 bg-warning/[0.07] px-3.5 py-2">
        <ShieldAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
        <span className="text-xs font-semibold text-foreground">{c.fmt("permissionTitle", { agent: agentLabel })}</span>
        <span className="ml-auto hidden text-[10.5px] text-muted-foreground sm:inline">{c.permissionHint}</span>
      </div>
      <div className="space-y-2.5 px-3.5 py-3">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className={cn("min-w-0 break-words font-medium text-foreground", tool?.toolKind === "execute" && "font-mono text-[13px]")}>
            {item.title}
          </span>
        </div>
        {diff && diff.type === "diff" ? (
          <AcpDiffView path={diff.path} oldText={diff.oldText} newText={diff.newText} workingDir={workingDir} maxRows={24} />
        ) : text && text.type === "text" ? (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-muted/30 px-3 py-2 font-mono text-[11px] text-foreground/85">
            {text.text}
          </pre>
        ) : tool?.rawInput ? (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-muted/30 px-3 py-2 font-mono text-[11px] text-foreground/85">
            {tool.rawInput}
          </pre>
        ) : null}
        <div className="flex flex-wrap gap-2 pt-0.5">
          {options.map((option, index) => {
            const allow = option.kind.startsWith("allow");
            const primary = index === primaryIndex && allow;
            return (
              <button
                key={option.optionId}
                ref={primary ? primaryRef : undefined}
                type="button"
                disabled={busy}
                onClick={() => onRespond({ requestId: item.id, optionId: option.optionId })}
                className={cn(
                  "forgebadger-motion-surface inline-flex h-8 items-center gap-2 rounded-lg px-3 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 disabled:opacity-50 motion-safe:active:scale-[0.97]",
                  primary
                    ? "bg-brand text-brand-foreground shadow-xs hover:bg-brand/90"
                    : allow
                      ? "border border-border bg-background text-foreground hover:bg-muted"
                      : "text-destructive hover:bg-destructive/10",
                )}
              >
                <kbd
                  className={cn(
                    "rounded border px-1 font-mono text-[10px] leading-4",
                    primary ? "border-brand-foreground/30 text-brand-foreground/85" : "border-border text-muted-foreground",
                  )}
                >
                  {index + 1}
                </kbd>
                {permissionOptionLabel(option, c)}
              </button>
            );
          })}
          {options.length === 0 ? (
            <>
              <button
                ref={primaryRef}
                type="button"
                disabled={busy}
                onClick={() => onRespond({ requestId: item.id, decision: "allow" })}
                className="inline-flex h-8 items-center rounded-lg bg-brand px-3 text-xs font-medium text-brand-foreground hover:bg-brand/90 disabled:opacity-50"
              >
                {c.optAllowOnce}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onRespond({ requestId: item.id, decision: "reject" })}
                className="inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
              >
                {c.optRejectOnce}
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ResolvedPermission({ item }: { item: AcpPermissionItem }) {
  const c = useAcpCopy();
  const chosen = item.options.find((option) => option.optionId === item.chosenOptionId);
  const label =
    item.state === "approved" ? c.permApproved : item.state === "rejected" ? c.permRejected : item.state === "cancelled" ? c.permCancelled : c.permExpired;
  const Icon = item.state === "approved" ? ShieldCheck : ShieldX;
  return (
    <div className="flex min-w-0 items-center gap-2 px-1 text-[11.5px] text-muted-foreground">
      <Icon className={cn("size-3.5 shrink-0", item.state === "approved" ? "text-success" : "text-muted-foreground")} aria-hidden="true" />
      <span className="shrink-0 font-medium">{label}</span>
      {chosen && item.state === "approved" ? <span className="shrink-0">· {permissionOptionLabel(chosen, c)}</span> : null}
      <span className="min-w-0 truncate">· {item.title}</span>
    </div>
  );
}

function WorkingIndicator() {
  const c = useAcpCopy();
  return (
    <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
      <span className="flex gap-0.5" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="forgebadger-pulse-dot size-1.5 rounded-full bg-brand"
            style={{ animationDelay: `${i * 0.18}s` }}
          />
        ))}
      </span>
      <span className="forgebadger-acp-shimmer">{c.statusRunning}</span>
    </div>
  );
}

function TurnFooter({ end, steps }: { end: AcpTurnEndItem; steps: AgentStep[] }) {
  const c = useAcpCopy();
  const summary = useMemo(() => summarizeSteps(steps), [steps]);
  let icon: ReactNode;
  let label: string;
  let tone = "text-muted-foreground";
  switch (end.stopReason) {
    case "end_turn":
      icon = <Check className="size-3.5 text-success" aria-hidden="true" />;
      label = c.turnDone;
      break;
    case "cancelled":
      icon = <Square className="size-3 fill-current" aria-hidden="true" />;
      label = c.turnCancelled;
      break;
    case "max_tokens":
      icon = <TriangleAlert className="size-3.5 text-warning" aria-hidden="true" />;
      label = c.turnMaxTokens;
      break;
    case "max_turn_requests":
      icon = <TriangleAlert className="size-3.5 text-warning" aria-hidden="true" />;
      label = c.turnMaxRequests;
      break;
    case "refusal":
      icon = <Ban className="size-3.5 text-warning" aria-hidden="true" />;
      label = c.turnRefusal;
      break;
    case "interrupted":
      icon = <AlertCircle className="size-3.5 text-warning" aria-hidden="true" />;
      label = c.turnInterrupted;
      break;
    default:
      icon = <AlertCircle className="size-3.5 text-destructive" aria-hidden="true" />;
      label = c.turnError;
      tone = "text-destructive";
  }
  return (
    <div className="space-y-1">
      <div className={cn("forgebadger-tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-0.5 px-1 text-[11px]", tone)}>
        {icon}
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">· {formatDuration(end.durationMs)}</span>
        {summary.tools > 0 ? <span className="text-muted-foreground">· {c.fmt("actionsCount", { count: summary.tools })}</span> : null}
        {summary.files.length > 0 ? (
          <span className="text-muted-foreground">
            · {c.fmt("filesCount", { count: summary.files.length })}{" "}
            <span className="font-mono text-success">+{summary.added}</span>{" "}
            <span className="font-mono text-destructive">−{summary.removed}</span>
          </span>
        ) : null}
      </div>
      {end.errorMessage ? (
        <p className="whitespace-pre-wrap break-words rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 font-mono text-[11px] text-destructive">
          {end.errorMessage}
        </p>
      ) : null}
    </div>
  );
}

function NoticePill({ notice }: { notice: AcpNoticeItem }) {
  const c = useAcpCopy();
  const text = notice.code === "RESUMED" ? c.noticeResumed : notice.code === "CONTEXT_RESET" ? c.noticeContextReset : notice.text;
  const Icon = notice.level === "error" ? AlertCircle : notice.level === "warning" ? TriangleAlert : Info;
  return (
    <div className="flex justify-center">
      <span
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px]",
          notice.level === "warning"
            ? "border-warning/35 bg-warning/[0.06] text-warning"
            : notice.level === "error"
              ? "border-destructive/35 bg-destructive/5 text-destructive"
              : "border-border/70 bg-muted/30 text-muted-foreground",
        )}
      >
        <Icon className="size-3" aria-hidden="true" />
        {text}
      </span>
    </div>
  );
}
