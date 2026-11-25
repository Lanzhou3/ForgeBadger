import type { SelectHTMLAttributes } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Compact native select with the same control tokens and chevron as the
 * session launch dialog's shell picker. `className` sizes the wrapper.
 */
export function NativeSelect({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cn("relative min-w-0", className)}>
      <select
        {...props}
        className="h-8 w-full appearance-none truncate rounded-md border border-input bg-control pl-2.5 pr-7 text-xs text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-control dark:hover:bg-control-hover"
      >
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground opacity-70"
        aria-hidden="true"
      />
    </div>
  );
}

export function LedgerDatum({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-md border border-border/70 bg-background/40 px-2 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 break-all font-mono text-xs tabular-nums">{value}</div>
    </div>
  );
}

export function EmptyState({ title, body, icon: Icon }: { title: string; body: string; icon?: LucideIcon }) {
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      {Icon ? (
        <div className="flex size-10 items-center justify-center rounded-md bg-brand/10 text-brand">
          <Icon className="size-5" />
        </div>
      ) : null}
      <div>
        <div className="text-sm font-medium">{title}</div>
        <p className="mt-1 text-xs text-muted-foreground">{body}</p>
      </div>
    </div>
  );
}

export function SummaryMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 font-mono text-sm tabular-nums">{value}</div>
    </div>
  );
}
