"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, FileDiff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useGoalsCopy } from "../copilot/goals-copy";
import type { CopilotGoalDiffFile } from "@/lib/copilot-api";
import { cn } from "@/lib/utils";

const DIFF_STATUS_META: Record<CopilotGoalDiffFile["status"], { key: "diffFileAdded" | "diffFileModified" | "diffFileDeleted"; className: string }> = {
  added: { key: "diffFileAdded", className: "bg-success/12 text-success" },
  modified: { key: "diffFileModified", className: "bg-warning/12 text-warning" },
  deleted: { key: "diffFileDeleted", className: "bg-destructive/12 text-destructive" },
};

export interface DiffQueryState {
  data?: { files: CopilotGoalDiffFile[]; truncated?: boolean };
  isPending: boolean;
  isError: boolean;
  refetch: () => void;
}

export function DiffReviewCard({ open, onToggle, query }: { open: boolean; onToggle: () => void; query: DiffQueryState }) {
  const copy = useGoalsCopy();
  const files = query.data?.files;
  return (
    <Card className="forgebadger-animate-in">
      <CardContent className="space-y-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex w-full items-center gap-1.5 rounded-md text-sm font-semibold hover:text-brand"
        >
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          <FileDiff className="size-4 shrink-0" />
          {copy.diff}
        </button>
        <div className="forgebadger-collapse-grid" data-open={open ? "true" : "false"}>
          <div className="overflow-hidden">
            {open ? (
              <div className="space-y-2 pt-1">
                {query.isError ? (
                  <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                    <p>{copy.diffLoadFailed}</p>
                    <Button size="sm" variant="outline" onClick={() => query.refetch()}>
                      {copy.diffRetry}
                    </Button>
                  </div>
                ) : query.isPending ? (
                  <p role="status" className="text-xs text-muted-foreground">{copy.loading}</p>
                ) : (
                  <>
                    {query.data?.truncated ? (
                      <p role="status" className="rounded-md border border-warning/35 bg-warning/10 px-3 py-1.5 text-xs text-warning">
                        {copy.diffTruncatedBanner}
                      </p>
                    ) : null}
                    {files && files.length > 0 ? (
                      files.map((file) => <DiffFileRow key={file.path} file={file} />)
                    ) : (
                      <p className="text-sm text-muted-foreground">{copy.diffEmpty}</p>
                    )}
                  </>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function DiffFileRow({ file }: { file: CopilotGoalDiffFile }) {
  const copy = useGoalsCopy();
  const [open, setOpen] = useState(false);
  const meta = DIFF_STATUS_META[file.status];
  return (
    <div className="rounded-md border border-border/70 bg-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full flex-wrap items-center gap-2 rounded-md px-3 py-2 text-left hover:bg-muted/40"
      >
        {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={file.path}>{file.path}</span>
        <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", meta.className)}>
          {copy[meta.key]}
        </span>
        {file.truncated ? (
          <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            {copy.diffTruncated}
          </span>
        ) : null}
      </button>
      <div className="forgebadger-collapse-grid" data-open={open ? "true" : "false"}>
        <div className="overflow-hidden">
          {open ? <DiffView diff={file.diff} /> : null}
        </div>
      </div>
    </div>
  );
}

function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="max-h-96 overflow-auto rounded-b-md border-t border-border/70 bg-muted/20 p-2 font-mono text-[11px] leading-relaxed">
      {diff.split("\n").map((line, index) => (
        <div
          key={index}
          className={
            line.startsWith("+") && !line.startsWith("+++")
              ? "whitespace-pre bg-success/10 px-1"
              : line.startsWith("-") && !line.startsWith("---")
                ? "whitespace-pre bg-destructive/10 px-1"
                : line.startsWith("@@")
                  ? "whitespace-pre bg-muted/40 px-1 text-muted-foreground"
                  : "whitespace-pre px-1"
          }
        >
          {line}
        </div>
      ))}
    </pre>
  );
}
