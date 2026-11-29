"use client";

import { useId, useState } from "react";
import { AlertTriangle, Check, ChevronRight, Circle, LoaderCircle } from "lucide-react";

import { useLanguage } from "@/hooks/use-language";
import type { CopilotTodo, CopilotTodoStatus } from "@/lib/copilot-api";
import { cn } from "@/lib/utils";

interface Props {
  items: CopilotTodo[];
  /** A run is in flight: the in-progress item spins and a finished list stays visible. */
  running: boolean;
}

const STATUS_LABEL = {
  completed: "copilot.todos.completed",
  in_progress: "copilot.todos.inProgress",
  pending: "copilot.todos.pending",
  blocked: "copilot.todos.blocked",
} as const satisfies Record<CopilotTodoStatus, string>;

/** `inline` sits on a text line (the expanded list); otherwise the row centers it. */
function TodoIcon({ status, running, inline = false }: { status: CopilotTodoStatus; running: boolean; inline?: boolean }) {
  const className = cn("size-3.5 shrink-0", inline && "mt-[3px]");
  if (status === "completed") return <Check aria-hidden="true" className={cn(className, "text-success")} />;
  if (status === "blocked") return <AlertTriangle aria-hidden="true" className={cn(className, "text-warning")} />;
  if (status === "in_progress") {
    return running
      ? <LoaderCircle aria-hidden="true" className={cn(className, "text-brand motion-safe:animate-spin")} />
      : <Circle aria-hidden="true" className={cn(className, "fill-brand text-brand")} />;
  }
  return <Circle aria-hidden="true" className={cn(className, "text-muted-foreground/60")} />;
}

/**
 * The conversation's todo list, pinned directly above the composer. Collapsed
 * it is one line (progress and the current item); expanded it lists every
 * item. It leaves once every item is completed and no run is in flight.
 */
export function CopilotTodoPanel({ items, running }: Props) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const done = items.filter(item => item.status === "completed").length;
  if (!items.length || (done === items.length && !running)) return null;

  const current = items.find(item => item.status === "in_progress")
    ?? items.find(item => item.status === "blocked")
    ?? items.find(item => item.status === "pending")
    ?? items[items.length - 1]!;

  return (
    <div data-testid="copilot-todo-panel" className="mb-1.5 overflow-hidden rounded-md border border-border/70 bg-muted/30 text-xs">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(value => !value)}
        className="flex w-full items-center gap-1.5 px-2 py-1 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")}
        />
        <span className="sr-only">{t("copilot.todos.list")}</span>
        <span className="shrink-0 font-medium tabular-nums text-foreground">{done}/{items.length}</span>
        <TodoIcon status={current.status} running={running} />
        <span className="sr-only">{t(STATUS_LABEL[current.status])}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{current.title}</span>
      </button>
      {open ? (
        <ul id={listId} aria-label={t("copilot.todos.list")} className="max-h-56 overflow-y-auto border-t border-border/70 px-2 py-1">
          {items.map((item, index) => (
            <li key={`${index}-${item.title}`} className="flex items-start gap-1.5 py-0.5">
              <TodoIcon status={item.status} running={running} inline />
              <span className="sr-only">{t(STATUS_LABEL[item.status])}</span>
              <div className="min-w-0 flex-1">
                <p
                  className={cn(
                    "leading-relaxed [overflow-wrap:anywhere]",
                    item.status === "completed" ? "text-muted-foreground line-through decoration-muted-foreground/50" : "text-foreground",
                  )}
                >
                  {item.title}
                </p>
                {item.note ? <p className="text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{item.note}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
