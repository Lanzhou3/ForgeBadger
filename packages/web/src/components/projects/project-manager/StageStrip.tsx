"use client";

import { useMemo } from "react";
import { GitCommitHorizontal, Plus, Settings2, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { ProjectManagerStage, ProjectManagerWorkItem } from "@/lib/api";
import { cn } from "@/lib/utils";
import { BACKLOG_STAGE_FILTER, type Translate } from "./types";

interface StageStripProps {
  stages: ProjectManagerStage[];
  workItems: ProjectManagerWorkItem[];
  stageFilter: string | null;
  onStageFilterChange: (stageFilter: string | null) => void;
  canManage: boolean;
  onManage: () => void;
  onSeed: () => void;
  seedPending: boolean;
  t: Translate;
}

/** One-row delivery stage bar: filters the task list by stage and opens stage management. */
export function StageStrip({
  stages,
  workItems,
  stageFilter,
  onStageFilterChange,
  canManage,
  onManage,
  onSeed,
  seedPending,
  t,
}: StageStripProps) {
  const { counts, backlogCount } = useMemo(() => {
    const byStage = new Map<string, number>();
    let backlog = 0;
    for (const item of workItems) {
      if (item.stageId) byStage.set(item.stageId, (byStage.get(item.stageId) ?? 0) + 1);
      else backlog += 1;
    }
    return { counts: byStage, backlogCount: backlog };
  }, [workItems]);

  if (stages.length === 0 && !canManage) return null;

  return (
    <div
      data-testid="project-manager-stage-strip"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-card px-3 py-2"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <GitCommitHorizontal className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
        {stages.length === 0 ? (
          <>
            <span className="text-xs text-muted-foreground">{t("projects.projectManagerStageEmptyTitle")}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-xs"
              disabled={seedPending}
              onClick={onSeed}
            >
              <Sparkles className="size-3.5 text-brand" />
              {t("projects.projectManagerStageSeedTemplate")}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2.5 text-xs" onClick={onManage}>
              <Plus className="size-3.5" />
              {t("projects.projectManagerStageCreate")}
            </Button>
          </>
        ) : (
          <div role="group" aria-label={t("projects.projectManagerStageStripLabel")} className="flex flex-wrap items-center gap-1">
            <StageChip
              label={t("projects.filterAll")}
              count={workItems.length}
              selected={stageFilter === null}
              onClick={() => onStageFilterChange(null)}
            />
            {stages.map((stage) => (
              <StageChip
                key={stage.id}
                label={stage.name}
                count={counts.get(stage.id) ?? 0}
                selected={stageFilter === stage.id}
                muted={stage.status === "archived"}
                onClick={() => onStageFilterChange(stageFilter === stage.id ? null : stage.id)}
              />
            ))}
            {backlogCount > 0 && (
              <StageChip
                label={t("projects.projectManagerStageBacklog")}
                count={backlogCount}
                selected={stageFilter === BACKLOG_STAGE_FILTER}
                onClick={() =>
                  onStageFilterChange(stageFilter === BACKLOG_STAGE_FILTER ? null : BACKLOG_STAGE_FILTER)
                }
              />
            )}
          </div>
        )}
      </div>
      {canManage && stages.length > 0 && (
        <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2.5 text-xs" onClick={onManage}>
          <Settings2 className="size-3.5" />
          {t("projects.projectManagerStageManage")}
        </Button>
      )}
    </div>
  );
}

function StageChip({
  label,
  count,
  selected,
  muted = false,
  onClick,
}: {
  label: string;
  count: number;
  selected: boolean;
  muted?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        selected
          ? "border-brand/40 bg-brand/10 font-medium text-foreground"
          : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground",
        muted && !selected && "opacity-60",
      )}
    >
      <span className="max-w-[140px] truncate">{label}</span>
      <span className="font-mono text-[10px] tabular-nums">{count}</span>
    </button>
  );
}
