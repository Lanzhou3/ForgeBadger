"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, FileDiff, FolderOpen, GitBranch, RefreshCw } from "lucide-react";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getAcpSessionGitChanges, type AcpSessionDetail } from "@/lib/acp-api";
import { cn } from "@/lib/utils";
import { useAcpCopy } from "./acp-copy";
import { AcpDiffView } from "./AcpDiffView";
import { collectTouchedFiles, relativePath } from "./acp-timeline-model";

const GIT_STATUS_TONE: Record<string, string> = {
  M: "text-warning",
  A: "text-success",
  "?": "text-success",
  D: "text-destructive",
  R: "text-brand",
};

export function AcpSidePanel({ detail }: { detail: AcpSessionDetail }) {
  const c = useAcpCopy();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const touched = useMemo(() => collectTouchedFiles(detail.timeline), [detail.timeline]);
  const git = useQuery({
    queryKey: ["acp-session-git", detail.id, detail.turnCount],
    queryFn: () => getAcpSessionGitChanges(detail.id),
    refetchInterval: detail.status === "running" ? 8_000 : false,
    retry: false,
  });

  const diffsFor = (path: string) =>
    detail.timeline.flatMap((item) =>
      item.kind === "tool" ? item.content.filter((content) => content.type === "diff" && content.path === path) : [],
    ) as Array<{ type: "diff"; path: string; oldText: string | null; newText: string; truncated?: boolean }>;

  return (
    <Tabs defaultValue="changes" className="flex h-full min-h-0 flex-col gap-0">
      <div className="shrink-0 border-b border-border/70 px-3 py-2">
        <TabsList className="h-8 w-full">
          <TabsTrigger value="changes" className="flex-1 text-xs">
            {c.tabChanges}
            {touched.length > 0 ? (
              <span className="forgebadger-tabular-nums ml-1 rounded-full bg-brand/12 px-1.5 text-[10px] text-brand">{touched.length}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="info" className="flex-1 text-xs">
            {c.tabInfo}
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="changes" className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3">
        {touched.length > 0 ? (
          <section>
            <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">{c.touchedFiles}</h3>
            <ul className="space-y-0.5">
              {touched.map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    onClick={() => setOpenPath(file.path)}
                    className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted/60"
                  >
                    <FileDiff className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground" title={file.path}>
                      {relativePath(file.path, detail.workingDir)}
                    </span>
                    <span className="forgebadger-tabular-nums shrink-0 font-mono text-[10.5px]">
                      <span className="text-success">+{file.added}</span> <span className="text-destructive">−{file.removed}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section>
          <div className="mb-1.5 flex items-center gap-2 px-1">
            <h3 className="text-[11px] font-medium text-muted-foreground">{c.workingTree}</h3>
            {git.data?.branch ? (
              <span className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-[10.5px] text-muted-foreground">
                <GitBranch className="size-3 shrink-0" aria-hidden="true" />
                {git.data.branch}
              </span>
            ) : null}
            <button
              type="button"
              aria-label="Refresh"
              onClick={() => void git.refetch()}
              className="ml-auto flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <RefreshCw className={cn("size-3", git.isFetching && "animate-spin")} />
            </button>
          </div>
          {!git.data ? (
            <div className="space-y-1.5 px-1">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-5 animate-pulse rounded bg-muted/60" />
              ))}
            </div>
          ) : !git.data.isGitRepo ? (
            <p className="px-1 text-xs text-muted-foreground">{c.notGit}</p>
          ) : git.data.changed.length === 0 ? (
            <p className="px-1 text-xs text-muted-foreground">{c.changesEmpty}</p>
          ) : (
            <ul className="space-y-0.5">
              {git.data.changed.slice(0, 200).map((entry) => {
                const code = entry.status.trim().charAt(0) || "M";
                return (
                  <li key={entry.path} className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-xs">
                    <span className={cn("w-3 shrink-0 text-center font-mono text-[10.5px] font-semibold", GIT_STATUS_TONE[code] ?? "text-muted-foreground")}>
                      {code === "?" ? "U" : code}
                    </span>
                    <span className="min-w-0 truncate font-mono text-[11.5px] text-foreground/90" title={entry.path}>
                      {entry.path}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </TabsContent>

      <TabsContent value="info" className="min-h-0 flex-1 overflow-y-auto p-3">
        <InfoList detail={detail} />
      </TabsContent>

      <Sheet open={openPath !== null} onOpenChange={(open) => !open && setOpenPath(null)}>
        <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-2xl">
          <SheetHeader className="border-b border-border/70 px-4 py-3">
            <SheetTitle className="truncate font-mono text-sm">{openPath ? relativePath(openPath, detail.workingDir) : ""}</SheetTitle>
            <SheetDescription className="text-xs">{c.touchedFiles}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {openPath
              ? diffsFor(openPath).map((diff, index) => (
                  <AcpDiffView
                    key={index}
                    path={diff.path}
                    oldText={diff.oldText}
                    newText={diff.newText}
                    {...(diff.truncated ? { truncated: true } : {})}
                    workingDir={detail.workingDir}
                    maxRows={400}
                  />
                ))
              : null}
          </div>
        </SheetContent>
      </Sheet>
    </Tabs>
  );
}

function InfoList({ detail }: { detail: AcpSessionDetail }) {
  const c = useAcpCopy();
  const [copied, setCopied] = useState(false);
  const usagePct =
    detail.usage?.used !== undefined && detail.usage.size ? Math.min(100, (detail.usage.used / detail.usage.size) * 100) : null;
  const caps = [
    detail.capabilities.loadSession ? c.capResume : null,
    detail.capabilities.image ? c.capImages : null,
    detail.capabilities.embeddedContext ? c.capContext : null,
  ].filter(Boolean) as string[];

  return (
    <dl className="space-y-4 text-xs">
      <Row label={c.infoAgent}>
        <span className="text-foreground">{detail.agentInfo?.name ?? detail.agentLabel}</span>
        {detail.agentInfo?.version ? <span className="ml-1.5 font-mono text-muted-foreground">v{detail.agentInfo.version}</span> : null}
        <p className="mt-0.5 text-[10.5px] text-muted-foreground">{c.protocolInfo}</p>
      </Row>
      <Row label={c.infoWorkspace}>
        <span className="inline-flex items-center gap-1.5 text-foreground">
          {detail.workspaceKind === "worktree" ? <GitBranch className="size-3.5" /> : <FolderOpen className="size-3.5" />}
          {detail.workspaceKind === "worktree" ? c.infoWorktree : c.infoProjectDir}
        </span>
        {detail.workspaceBranch ? <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">{detail.workspaceBranch}</p> : null}
      </Row>
      <Row label={c.infoDirectory}>
        <div className="flex items-start gap-1.5">
          <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-foreground/90">{detail.workingDir}</code>
          <button
            type="button"
            aria-label={c.menuCopyPath}
            onClick={() => {
              void navigator.clipboard?.writeText(detail.workingDir).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1400);
              });
            }}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          </button>
        </div>
      </Row>
      {caps.length > 0 ? (
        <Row label={c.infoCapabilities}>
          <div className="flex flex-wrap gap-1">
            {caps.map((cap) => (
              <span key={cap} className="rounded-full border border-border/70 bg-muted/30 px-2 py-0.5 text-[10.5px] text-muted-foreground">
                {cap}
              </span>
            ))}
          </div>
        </Row>
      ) : null}
      {usagePct !== null ? (
        <Row label={c.infoUsage}>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full", usagePct > 85 ? "bg-destructive" : usagePct > 65 ? "bg-warning" : "bg-brand")}
              style={{ width: `${usagePct}%` }}
            />
          </div>
          <p className="forgebadger-tabular-nums mt-1 text-[10.5px] text-muted-foreground">
            {Math.round(usagePct)}% · {detail.usage?.used?.toLocaleString()} / {detail.usage?.size?.toLocaleString()}
            {detail.usage?.costAmount !== undefined ? ` · ${detail.usage.costAmount.toFixed(2)} ${detail.usage.costCurrency ?? ""}` : ""}
          </p>
        </Row>
      ) : null}
      <Row label={c.infoTurns}>
        <span className="forgebadger-tabular-nums text-foreground">{detail.turnCount}</span>
      </Row>
    </dl>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="mb-1 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground/80">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
