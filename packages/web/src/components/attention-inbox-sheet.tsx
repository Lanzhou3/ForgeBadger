"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowUpRight,
  BellRing,
  CheckCheck,
  Clock,
  EyeOff,
  GitBranch,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useAuth } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";
import {
  dismissAttentionItem,
  getAttentionInbox,
  restoreAttentionItem,
  snoozeAttentionItem,
  type AttentionInboxItem,
} from "@/lib/api";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface AttentionInboxSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function itemIcon(category: AttentionInboxItem["category"]) {
  switch (category) {
    case "copilot_approval":
    case "fleet_approval":
    case "session_permission":
      return ShieldAlert;
    case "session_error":
    case "fleet_paused":
      return AlertTriangle;
    case "worktree_changes":
      return GitBranch;
    default:
      return BellRing;
  }
}

export function AttentionInboxSheet({ open, onOpenChange }: AttentionInboxSheetProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { t } = useLanguage();
  const [includeSnoozed, setIncludeSnoozed] = useState(false);

  const inboxQuery = useQuery({
    queryKey: ["attention-inbox", user?.id, includeSnoozed],
    queryFn: () => getAttentionInbox({ includeSnoozed }),
    enabled: open && Boolean(user),
    refetchInterval: open ? 15_000 : false,
    retry: false,
  });

  function invalidateInbox() {
    void queryClient.invalidateQueries({ queryKey: ["attention-inbox"] });
  }

  const snoozeMutation = useMutation({
    mutationFn: (itemKey: string) => snoozeAttentionItem(itemKey, 30),
    onSuccess: invalidateInbox,
    onError: (err) => toast.error(err instanceof Error ? err.message : t("attention.loadFailed")),
  });

  const dismissMutation = useMutation({
    mutationFn: (itemKey: string) => dismissAttentionItem(itemKey),
    onSuccess: invalidateInbox,
    onError: (err) => toast.error(err instanceof Error ? err.message : t("attention.loadFailed")),
  });

  const restoreMutation = useMutation({
    mutationFn: (itemKey: string) => restoreAttentionItem(itemKey),
    onSuccess: invalidateInbox,
    onError: (err) => toast.error(err instanceof Error ? err.message : t("attention.loadFailed")),
  });

  const items = inboxQuery.data?.items ?? [];
  const counts = inboxQuery.data?.counts;
  const busy = snoozeMutation.isPending || dismissMutation.isPending || restoreMutation.isPending;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col sm:max-w-lg">
        <SheetHeader className="space-y-2 border-b border-border/70 pb-3">
          <div className="flex items-center justify-between gap-2 pr-6">
            <SheetTitle className="flex items-center gap-2 text-base">
              <BellRing className="size-4 text-primary" />
              <span>{t("attention.title")}</span>
              {counts && counts.total > 0 && (
                <Badge variant={counts.urgent > 0 ? "destructive" : "secondary"} className="tabular-nums">
                  {counts.total}
                </Badge>
              )}
            </SheetTitle>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7"
              aria-label={t("sessions.gitRefresh")}
              disabled={inboxQuery.isFetching}
              onClick={() => void inboxQuery.refetch()}
            >
              <RefreshCw className={cn("size-3.5", inboxQuery.isFetching && "animate-spin")} />
            </Button>
          </div>
          <SheetDescription>{t("attention.description")}</SheetDescription>
          {counts && counts.snoozed > 0 && (
            <div>
              <Button
                type="button"
                size="sm"
                variant={includeSnoozed ? "secondary" : "ghost"}
                className="h-7 px-2 text-xs"
                onClick={() => setIncludeSnoozed((prev) => !prev)}
              >
                <Clock className="size-3" />
                <span>{t("attention.showSnoozed").replace("{count}", String(counts.snoozed))}</span>
              </Button>
            </div>
          )}
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto py-3">
          {inboxQuery.isLoading ? (
            <p className="py-8 text-center text-xs text-muted-foreground">{t("common.loading")}</p>
          ) : inboxQuery.error ? (
            <p className="py-8 text-center text-xs text-destructive">{t("attention.loadFailed")}</p>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border/70 py-10 text-center text-xs text-muted-foreground">
              <CheckCheck className="size-6 text-success/80" />
              <span>{t("attention.empty")}</span>
            </div>
          ) : (
            items.map((item) => {
              const Icon = itemIcon(item.category);
              const isSnoozed = Boolean(item.snoozedUntil && item.snoozedUntil > Date.now());
              const urgencyLabel = isSnoozed
                ? t("attention.snoozedBadge")
                : item.urgency === "urgent"
                  ? t("attention.urgentBadge")
                  : item.urgency === "high"
                    ? t("attention.highBadge")
                    : t("attention.normalBadge");
              return (
                <div
                  key={item.itemKey}
                  className={cn(
                    "rounded-lg border p-3 transition-colors",
                    item.urgency === "urgent" && !isSnoozed
                      ? "border-destructive/40 bg-destructive/5"
                      : "border-border/70 bg-card/60",
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <Icon
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        item.urgency === "urgent"
                          ? "text-destructive"
                          : item.urgency === "high"
                            ? "text-amber-500"
                            : "text-muted-foreground",
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-1 text-left text-sm font-medium hover:text-primary"
                          onClick={() => {
                            onOpenChange(false);
                            router.push(item.href);
                          }}
                        >
                          <span className="truncate">{item.title}</span>
                          <ArrowUpRight className="size-3.5 shrink-0 opacity-60" />
                        </button>
                        <Badge
                          variant={item.urgency === "urgent" && !isSnoozed ? "destructive" : "outline"}
                          className="shrink-0 text-[10px]"
                        >
                          {urgencyLabel}
                        </Badge>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.subtitle}</p>
                      {(item.projectName || item.branch) && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                          {item.projectName && (
                            <span className="rounded bg-muted/60 px-1.5 py-0.5">{item.projectName}</span>
                          )}
                          {item.branch && (
                            <span className="rounded bg-muted/60 px-1.5 py-0.5 font-mono">{item.branch}</span>
                          )}
                        </div>
                      )}
                      <div className="mt-2 flex items-center gap-1.5">
                        {isSnoozed ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 gap-1 px-2 text-[11px]"
                            disabled={busy}
                            onClick={() => restoreMutation.mutate(item.itemKey)}
                          >
                            <RotateCcw className="size-3" />
                            <span>{t("attention.restore")}</span>
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                            disabled={busy}
                            onClick={() => snoozeMutation.mutate(item.itemKey)}
                          >
                            <Clock className="size-3" />
                            <span>{t("attention.snooze30m")}</span>
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-destructive"
                          disabled={busy}
                          onClick={() => dismissMutation.mutate(item.itemKey)}
                        >
                          <EyeOff className="size-3" />
                          <span>{t("attention.dismiss")}</span>
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
