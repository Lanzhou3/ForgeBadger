"use client";

import { useMemo, useState } from "react";
import { FilePlus2, FileText } from "lucide-react";

import { cn } from "@/lib/utils";
import { useAcpCopy } from "./acp-copy";
import { collapseContext, diffLines, relativePath, type DiffRow } from "./acp-timeline-model";

interface Props {
  path: string;
  oldText: string | null;
  newText: string;
  truncated?: boolean;
  workingDir?: string;
  /** Rows shown before "show all"; the full diff stays one click away. */
  maxRows?: number;
  className?: string;
}

/** Unified diff with line numbers, collapsed context and +/− stats. */
export function AcpDiffView({ path, oldText, newText, truncated, workingDir, maxRows = 80, className }: Props) {
  const c = useAcpCopy();
  const [showAll, setShowAll] = useState(false);
  const { rows, added, removed } = useMemo(() => {
    const lines = diffLines(oldText, newText);
    return {
      rows: collapseContext(lines),
      added: lines.filter((line) => line.type === "add").length,
      removed: lines.filter((line) => line.type === "del").length,
    };
  }, [oldText, newText]);
  const visible: DiffRow[] = showAll ? rows : rows.slice(0, maxRows);
  const isNew = oldText === null || oldText === "";

  return (
    <div className={cn("overflow-hidden rounded-lg border border-border/70 bg-background/60", className)}>
      <div className="flex items-center gap-2 border-b border-border/60 bg-muted/30 px-3 py-1.5 text-[11px]">
        {isNew ? (
          <FilePlus2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />
        ) : (
          <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-foreground" title={path}>
          {relativePath(path, workingDir)}
        </span>
        {isNew ? <span className="text-success">{c.newFile}</span> : null}
        <span className="forgebadger-tabular-nums font-mono text-success">+{added}</span>
        <span className="forgebadger-tabular-nums font-mono text-destructive">−{removed}</span>
      </div>
      <div className="max-h-[420px] overflow-auto">
        <table className="min-w-full border-collapse font-mono text-[11.5px] leading-[1.55]">
          <tbody>
            {visible.map((row, index) =>
              row.type === "gap" ? (
                <tr key={`gap-${index}`} className="bg-muted/25 text-muted-foreground/80">
                  <td colSpan={3} className="px-3 py-0.5 text-[10.5px]">
                    ⋯ {row.hidden}
                  </td>
                </tr>
              ) : (
                <tr
                  key={index}
                  className={cn(
                    row.type === "add" && "bg-success/10",
                    row.type === "del" && "bg-destructive/10",
                  )}
                >
                  <td className="w-9 select-none border-r border-border/40 px-1.5 text-right align-top text-muted-foreground/60">
                    {row.oldNo ?? ""}
                  </td>
                  <td className="w-9 select-none border-r border-border/40 px-1.5 text-right align-top text-muted-foreground/60">
                    {row.newNo ?? ""}
                  </td>
                  <td className="whitespace-pre px-2 pr-4 align-top text-foreground/90">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mr-1.5 inline-block w-2 select-none",
                        row.type === "add" ? "text-success" : row.type === "del" ? "text-destructive" : "text-transparent",
                      )}
                    >
                      {row.type === "add" ? "+" : row.type === "del" ? "−" : " "}
                    </span>
                    {row.text || " "}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      {rows.length > maxRows || truncated ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-1 text-[11px] text-muted-foreground">
          <span>{truncated ? c.diffTruncated : null}</span>
          {rows.length > maxRows ? (
            <button type="button" className="text-brand hover:underline" onClick={() => setShowAll((v) => !v)}>
              {showAll ? c.showLess : c.fmt("showMore", { count: rows.length })}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
