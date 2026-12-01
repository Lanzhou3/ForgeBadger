"use client";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { AcpUsage } from "@/lib/acp-api";
import { cn } from "@/lib/utils";
import { useAcpCopy } from "./acp-copy";

/**
 * Context consumption for the current conversation, shown in the composer
 * footer where the user decides what to send next. It replaces the old
 * "details" inspector tab: the agent name, workspace, directory and
 * capabilities all have a home elsewhere, while this number changes every
 * turn. Agents that never report `usage_update` (e.g. kimi) simply get no
 * chip instead of a permanently empty panel.
 */
export function AcpContextUsage({ usage, turns }: { usage: AcpUsage | null; turns: number }) {
  const c = useAcpCopy();
  const used = usage?.used;
  const size = usage?.size;
  if (used === undefined || !size || size <= 0) return null;

  const percent = Math.min(100, (used / size) * 100);
  const tone = percent > 85 ? "destructive" : percent > 65 ? "warning" : "brand";
  const cost =
    usage?.costAmount !== undefined
      ? `${usage.costAmount.toFixed(2)} ${usage.costCurrency ?? ""}`.trim()
      : null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={c.fmt("usageChipLabel", {
            percent: Math.round(percent),
            used: used.toLocaleString(),
            size: size.toLocaleString(),
          })}
          title={c.usageLabel}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <span className="relative flex h-1 w-7 shrink-0 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <span
              className={cn(
                "absolute inset-y-0 left-0 rounded-full",
                tone === "destructive" ? "bg-destructive" : tone === "warning" ? "bg-warning" : "bg-brand",
              )}
              style={{ width: `${percent}%` }}
            />
          </span>
          <span
            className={cn(
              "forgebadger-tabular-nums",
              tone === "destructive" ? "text-destructive" : tone === "warning" ? "text-warning" : undefined,
            )}
          >
            {Math.round(percent)}%
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-60 gap-2.5 p-3">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">{c.usageLabel}</span>
          <span className="forgebadger-tabular-nums text-sm font-semibold text-foreground">{Math.round(percent)}%</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full",
              tone === "destructive" ? "bg-destructive" : tone === "warning" ? "bg-warning" : "bg-brand",
            )}
            style={{ width: `${percent}%` }}
          />
        </div>
        <p className="forgebadger-tabular-nums text-[11px] text-muted-foreground">
          {used.toLocaleString()} / {size.toLocaleString()}
        </p>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
          {cost ? (
            <>
              <dt className="text-muted-foreground">{c.usageCost}</dt>
              <dd className="forgebadger-tabular-nums text-right text-foreground">{cost}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">{c.usageTurns}</dt>
          <dd className="forgebadger-tabular-nums text-right text-foreground">{turns}</dd>
        </dl>
      </PopoverContent>
    </Popover>
  );
}
