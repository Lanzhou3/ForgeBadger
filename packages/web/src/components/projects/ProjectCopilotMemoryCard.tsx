"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Brain, History, Pencil } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InfoTip } from "@/components/ui/info-tip";
import { Textarea } from "@/components/ui/textarea";
import { useLanguage } from "@/hooks/use-language";
import { GatewayApiError } from "@/lib/api";
import {
  getProjectMemory,
  listProjectMemoryRevisions,
  saveProjectMemory,
  type CopilotProjectMemory,
} from "@/lib/copilot-api";
import { formatRelativeTime } from "@/lib/session-status";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface Props {
  projectId: string;
}

const memoryKey = (projectId: string) => ["copilot", "project-memory", projectId] as const;

function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * The Copilot project memory document: Copilot keeps it with
 * update_project_memory and reads it on every run of the project. The owner
 * edits it in place and can restore any kept revision; each save is a new
 * revision, so nothing is lost.
 */
export function ProjectCopilotMemoryCard({ projectId }: Props) {
  const { t, language } = useLanguage();
  const queryClient = useQueryClient();
  const now = useNow();
  const [draft, setDraft] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const query = useQuery({ queryKey: memoryKey(projectId), queryFn: () => getProjectMemory(projectId) });
  const memory = query.data?.memory ?? null;
  const maxChars = query.data?.maxChars ?? 8000;

  const save = useMutation({
    mutationFn: (body: { content: string; restoredFrom?: number }) =>
      saveProjectMemory(projectId, { ...body, baseRevision: memory?.revision ?? 0 }),
    onSuccess: (result) => {
      queryClient.setQueryData(memoryKey(projectId), { memory: result.memory, maxChars });
      void queryClient.invalidateQueries({ queryKey: [...memoryKey(projectId), "revisions"] });
      setDraft(null);
      setHistoryOpen(false);
    },
    onError: (error) => {
      if (error instanceof GatewayApiError && error.status === 409) {
        toast.error(t("projects.copilotMemory.conflict"));
        void queryClient.invalidateQueries({ queryKey: memoryKey(projectId) });
        return;
      }
      toast.error(t("copilot.actionFailed"));
    },
  });

  const editing = draft !== null;
  const length = Array.from((draft ?? "").trim()).length;
  const tooLong = length > maxChars;
  const author = (item: CopilotProjectMemory) =>
    item.author === "owner" ? t("projects.copilotMemory.byOwner") : t("projects.copilotMemory.byCopilot");
  // The Gateway writes fixed English reasons for system writes; Copilot's own reasons are shown as written.
  const reason = (item: CopilotProjectMemory): string | null => {
    if (!item.reason || item.reason === "Edited by the owner") return null;
    if (item.reason === "Merged from the fleet memo") return t("projects.copilotMemory.mergedFromFleet");
    const restored = /^Restored revision (\d+)$/u.exec(item.reason);
    return restored ? t("projects.copilotMemory.restoredFrom").replace("{n}", restored[1]!) : item.reason;
  };
  const when = (item: CopilotProjectMemory) => (now === null ? "" : formatRelativeTime(Date.parse(item.createdAt), now, language));

  return (
    <section data-testid="project-copilot-memory" className="space-y-3 rounded-lg border bg-card p-4 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Brain className="size-4 shrink-0 text-brand" aria-hidden="true" />
          <h2 className="truncate text-sm font-semibold">{t("projects.copilotMemory.title")}</h2>
          <InfoTip label={t("projects.copilotMemory.info")}>{t("projects.copilotMemory.info")}</InfoTip>
        </div>
        {!editing && (
          <div className="flex shrink-0 items-center gap-0.5">
            {memory && (
              <Button
                type="button" variant="ghost" size="icon" className="size-7"
                aria-label={t("projects.copilotMemory.history")} title={t("projects.copilotMemory.history")}
                onClick={() => setHistoryOpen(true)}
              >
                <History className="size-3.5" />
              </Button>
            )}
            <Button
              type="button" variant="ghost" size="icon" className="size-7"
              aria-label={t("common.edit")} title={t("common.edit")}
              disabled={query.isPending || query.isError}
              onClick={() => setDraft(memory?.content ?? "")}
            >
              <Pencil className="size-3.5" />
            </Button>
          </div>
        )}
      </div>

      {query.isPending ? (
        <div className="h-16 animate-pulse rounded-md border border-border/50 bg-muted/40" aria-busy="true" aria-label={t("common.loading")} />
      ) : query.isError ? (
        <p role="alert" className="text-xs text-destructive">{t("copilot.loadError")}</p>
      ) : editing ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!tooLong && !save.isPending) save.mutate({ content: draft });
          }}
        >
          <Textarea
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label={t("projects.copilotMemory.title")}
            aria-invalid={tooLong || undefined}
            className="min-h-48 font-mono text-xs leading-relaxed"
          />
          <div className="flex items-center justify-between gap-2">
            <span className={cn("text-[11px] tabular-nums", tooLong ? "text-destructive" : "text-muted-foreground")}>
              {`${length}/${maxChars}`}
            </span>
            <div className="flex gap-1.5">
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>{t("common.cancel")}</Button>
              <Button type="submit" size="sm" disabled={tooLong || save.isPending}>{t("common.save")}</Button>
            </div>
          </div>
        </form>
      ) : memory?.content ? (
        <div className="space-y-1.5">
          <p className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs leading-relaxed">
            {memory.content}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {[t("projects.copilotMemory.revision").replace("{n}", String(memory.revision)), author(memory), when(memory)].filter(Boolean).join(" · ")}
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("projects.copilotMemory.empty")}</p>
      )}

      {memory && (
        <MemoryHistoryDialog
          projectId={projectId}
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          currentRevision={memory.revision}
          restoring={save.isPending}
          onRestore={(item) => save.mutate({ content: item.content, restoredFrom: item.revision })}
          describe={(item) => [author(item), when(item)].filter(Boolean).join(" · ")}
          reason={reason}
        />
      )}
    </section>
  );
}

interface HistoryProps {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentRevision: number;
  restoring: boolean;
  onRestore: (item: CopilotProjectMemory) => void;
  describe: (item: CopilotProjectMemory) => string;
  reason: (item: CopilotProjectMemory) => string | null;
}

function MemoryHistoryDialog({ projectId, open, onOpenChange, currentRevision, restoring, onRestore, describe, reason }: HistoryProps) {
  const { t } = useLanguage();
  const [selected, setSelected] = useState<number | null>(null);
  const revisions = useQuery({
    queryKey: [...memoryKey(projectId), "revisions"],
    queryFn: () => listProjectMemoryRevisions(projectId),
    enabled: open,
  });
  const items = revisions.data?.revisions ?? [];
  const shown = items.find((item) => item.revision === (selected ?? currentRevision)) ?? items[0];

  return (
    <Dialog open={open} onOpenChange={(next) => { onOpenChange(next); if (!next) setSelected(null); }}>
      <DialogContent className="max-w-3xl gap-3" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t("projects.copilotMemory.history")}</DialogTitle>
        </DialogHeader>
        {revisions.isPending ? (
          <div className="h-40 animate-pulse rounded-md border border-border/50 bg-muted/40" aria-busy="true" aria-label={t("common.loading")} />
        ) : revisions.isError ? (
          <p role="alert" className="text-xs text-destructive">{t("copilot.loadError")}</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-[200px_1fr]">
            <ul className="max-h-40 space-y-1 overflow-y-auto sm:max-h-96" aria-label={t("projects.copilotMemory.history")}>
              {items.map((item) => {
                const active = item.revision === shown?.revision;
                return (
                  <li key={item.revision}>
                    <button
                      type="button"
                      aria-current={active || undefined}
                      onClick={() => setSelected(item.revision)}
                      className={cn(
                        "w-full rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors",
                        active ? "border-brand/50 bg-brand/10" : "border-border/70 hover:bg-muted/50",
                      )}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-medium tabular-nums">{t("projects.copilotMemory.revision").replace("{n}", String(item.revision))}</span>
                        {item.revision === currentRevision && (
                          <Badge variant="secondary" className="rounded-full px-1.5 text-[10px]">{t("projects.copilotMemory.current")}</Badge>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{describe(item)}</span>
                      {reason(item) && <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{reason(item)}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
            {shown && (
              <div className="flex min-w-0 flex-col gap-2">
                <p className="max-h-96 min-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted/20 px-3 py-2 font-mono text-xs leading-relaxed">
                  {shown.content}
                </p>
                {shown.revision !== currentRevision && (
                  <div className="flex justify-end">
                    <Button type="button" size="sm" disabled={restoring} onClick={() => onRestore(shown)}>
                      {t("projects.copilotMemory.restore")}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
