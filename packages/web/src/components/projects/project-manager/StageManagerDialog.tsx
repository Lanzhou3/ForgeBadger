"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus, Sparkles, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  createProjectManagerStage,
  deleteProjectManagerStage,
  reorderProjectManagerStages,
  seedProjectManagerStageTemplate,
  updateProjectManagerStage,
  type ProjectManagerStage,
  type ProjectManagerStageStatus,
  type ProjectManagerStageUpdateInput,
} from "@/lib/api";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { Translate } from "./types";
import { NativeSelect } from "./shared";
import { projectManagerMutationMessage } from "./utils";

const STAGE_STATUS_OPTIONS: Array<{ value: ProjectManagerStageStatus; labelKey: Parameters<Translate>[0] }> = [
  { value: "active", labelKey: "projects.projectManagerStageStatusActive" },
  { value: "completed", labelKey: "projects.projectManagerStageStatusCompleted" },
  { value: "archived", labelKey: "projects.projectManagerStageStatusArchived" },
];

function useInvalidateProjectManager(projectId: string) {
  const queryClient = useQueryClient();
  // Stage writes touch stages, ledger and (on delete) work-item stage ids and revisions.
  return () => queryClient.invalidateQueries({ queryKey: ["project-manager", projectId] });
}

/** Seeds the 5-stage SDLC template; the Gateway refuses once any stage exists. */
export function useSeedStageTemplate(projectId: string, t: Translate) {
  const invalidate = useInvalidateProjectManager(projectId);
  return useMutation({
    mutationFn: () => seedProjectManagerStageTemplate(projectId),
    onSuccess: () => invalidate(),
    onError: (error) => {
      toast.error(projectManagerMutationMessage(error, t("projects.projectManagerStageMutationError"), t));
    },
  });
}

interface StageManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  stages: ProjectManagerStage[];
  t: Translate;
}

export function StageManagerDialog({ open, onOpenChange, projectId, stages, t }: StageManagerDialogProps) {
  const invalidate = useInvalidateProjectManager(projectId);
  const [newName, setNewName] = useState("");
  const newNameRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletingStage, setDeletingStage] = useState<ProjectManagerStage | null>(null);

  useEffect(() => {
    if (!open) {
      setNewName("");
      setError(null);
    }
  }, [open]);

  const reportError = (mutationError: unknown) =>
    setError(projectManagerMutationMessage(mutationError, t("projects.projectManagerStageMutationError"), t));

  const seedMutation = useSeedStageTemplate(projectId, t);
  const createMutation = useMutation({
    mutationFn: (name: string) => createProjectManagerStage(projectId, { name }),
    onSuccess: async () => {
      setNewName("");
      setError(null);
      await invalidate();
    },
    onError: reportError,
  });
  const reorderMutation = useMutation({
    mutationFn: (stageIds: string[]) => reorderProjectManagerStages(projectId, stageIds),
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: async (mutationError) => {
      reportError(mutationError);
      await invalidate();
    },
  });
  const deleteMutation = useMutation({
    mutationFn: (stageId: string) => deleteProjectManagerStage(projectId, stageId),
    onSuccess: async () => {
      setDeletingStage(null);
      setError(null);
      await invalidate();
    },
    onError: (mutationError) => {
      setDeletingStage(null);
      reportError(mutationError);
    },
  });

  const listPending = reorderMutation.isPending || deleteMutation.isPending;

  function moveStage(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= stages.length) return;
    const ids = stages.map((stage) => stage.id);
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    reorderMutation.mutate(ids);
  }

  function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newName.trim();
    if (!name) {
      setError(t("projects.projectManagerStageNameRequired"));
      return;
    }
    createMutation.mutate(name);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="sm:max-w-xl"
          data-testid="project-manager-stage-manager"
          onOpenAutoFocus={(event) => {
            // Land on "new stage", never pre-selected inside an existing stage name.
            event.preventDefault();
            newNameRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("projects.projectManagerStageManage")}</DialogTitle>
            <DialogDescription className={stages.length > 0 ? "sr-only" : undefined}>
              {t("projects.projectManagerStageEmptyBody")}
            </DialogDescription>
          </DialogHeader>

          {stages.length === 0 ? (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={seedMutation.isPending}
              onClick={() => seedMutation.mutate()}
            >
              <Sparkles className="size-3.5 text-brand" />
              {t("projects.projectManagerStageSeedTemplate")}
            </Button>
          ) : (
            <ol className="max-h-[55vh] space-y-1.5 overflow-y-auto">
              {stages.map((stage, index) => (
                <StageRow
                  key={stage.id}
                  stage={stage}
                  index={index}
                  isFirst={index === 0}
                  isLast={index === stages.length - 1}
                  listPending={listPending}
                  projectId={projectId}
                  onMove={(direction) => moveStage(index, direction)}
                  onDelete={() => setDeletingStage(stage)}
                  onError={setError}
                  onSaved={() => setError(null)}
                  t={t}
                />
              ))}
            </ol>
          )}

          <form onSubmit={handleCreate} className="flex items-center gap-2 border-t border-border/70 pt-3">
            <Input
              ref={newNameRef}
              value={newName}
              maxLength={128}
              aria-label={t("projects.projectManagerStageName")}
              placeholder={t("projects.projectManagerStageName")}
              disabled={createMutation.isPending}
              onChange={(event) => setNewName(event.target.value)}
              className="h-9 flex-1 text-sm"
            />
            <Button type="submit" size="sm" variant="outline" disabled={createMutation.isPending}>
              <Plus className="size-3.5" />
              {t("projects.projectManagerStageCreate")}
            </Button>
          </form>

          {error && (
            <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deletingStage !== null}
        destructive
        pending={deleteMutation.isPending}
        title={t("projects.projectManagerStageDelete")}
        description={
          deletingStage ? `${t("projects.projectManagerStageDeleteConfirm")} (${deletingStage.name})` : ""
        }
        confirmLabel={t("common.delete")}
        onOpenChange={(next) => {
          if (!next) setDeletingStage(null);
        }}
        onConfirm={() => {
          if (deletingStage) deleteMutation.mutate(deletingStage.id);
        }}
      />
    </>
  );
}

interface StageRowProps {
  stage: ProjectManagerStage;
  index: number;
  isFirst: boolean;
  isLast: boolean;
  listPending: boolean;
  projectId: string;
  onMove: (direction: -1 | 1) => void;
  onDelete: () => void;
  onError: (message: string) => void;
  onSaved: () => void;
  t: Translate;
}

function StageRow({
  stage,
  index,
  isFirst,
  isLast,
  listPending,
  projectId,
  onMove,
  onDelete,
  onError,
  onSaved,
  t,
}: StageRowProps) {
  const invalidate = useInvalidateProjectManager(projectId);
  const [name, setName] = useState(stage.name);
  const [description, setDescription] = useState(stage.description ?? "");

  useEffect(() => setName(stage.name), [stage.name]);
  useEffect(() => setDescription(stage.description ?? ""), [stage.description]);

  const updateMutation = useMutation({
    mutationFn: (input: ProjectManagerStageUpdateInput) => updateProjectManagerStage(projectId, stage.id, input),
    onSuccess: async () => {
      onSaved();
      await invalidate();
    },
    onError: (error) => {
      setName(stage.name);
      setDescription(stage.description ?? "");
      onError(projectManagerMutationMessage(error, t("projects.projectManagerStageMutationError"), t));
    },
  });
  const pending = listPending || updateMutation.isPending;

  function commitName() {
    const next = name.trim();
    if (!next) {
      setName(stage.name);
      onError(t("projects.projectManagerStageNameRequired"));
      return;
    }
    if (next !== stage.name) updateMutation.mutate({ name: next });
  }

  function commitDescription() {
    const next = description.trim() || null;
    if (next !== (stage.description ?? null)) updateMutation.mutate({ description: next });
  }

  function blurOnEnter(event: KeyboardEvent<HTMLInputElement>, reset: () => void) {
    if (event.key === "Enter") event.currentTarget.blur();
    if (event.key === "Escape") {
      event.stopPropagation();
      reset();
    }
  }

  return (
    <li
      data-testid={`project-manager-stage-${stage.id}`}
      className={cn(
        "flex flex-wrap items-start gap-x-2 gap-y-1.5 rounded-md border border-border/70 bg-background/60 p-2 sm:flex-nowrap",
        stage.status === "archived" && "opacity-60",
      )}
    >
      <span className="w-5 shrink-0 pt-2 text-center font-mono text-[10px] text-muted-foreground tabular-nums">
        {index + 1}
      </span>
      <div className="min-w-0 flex-1 basis-[calc(100%-1.75rem)] space-y-1 sm:basis-0">
        <Input
          value={name}
          maxLength={128}
          aria-label={t("projects.projectManagerStageName")}
          disabled={pending}
          onChange={(event) => setName(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => blurOnEnter(event, () => setName(stage.name))}
          className="h-8 text-sm"
        />
        <Input
          value={description}
          maxLength={1000}
          aria-label={t("projects.projectManagerStageDescription")}
          placeholder={t("projects.projectManagerStageDescription")}
          disabled={pending}
          onChange={(event) => setDescription(event.target.value)}
          onBlur={commitDescription}
          onKeyDown={(event) => blurOnEnter(event, () => setDescription(stage.description ?? ""))}
          className="h-7 border-transparent bg-transparent text-xs text-muted-foreground shadow-none placeholder:text-muted-foreground/50 focus-visible:text-foreground md:text-xs dark:bg-transparent"
        />
      </div>
      <NativeSelect
        aria-label={t("projects.projectManagerStageStatus")}
        className="ml-7 w-24 shrink-0 sm:ml-0"
        value={stage.status}
        disabled={pending}
        onChange={(event) => updateMutation.mutate({ status: event.target.value as ProjectManagerStageStatus })}
      >
        {STAGE_STATUS_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {t(option.labelKey)}
          </option>
        ))}
      </NativeSelect>
      <div className="ml-auto flex shrink-0 items-center sm:ml-0">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8"
          aria-label={t("projects.projectManagerStageMoveUp")}
          disabled={pending || isFirst}
          onClick={() => onMove(-1)}
        >
          <ArrowUp className="size-3.5" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8"
          aria-label={t("projects.projectManagerStageMoveDown")}
          disabled={pending || isLast}
          onClick={() => onMove(1)}
        >
          <ArrowDown className="size-3.5" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 text-muted-foreground hover:text-destructive"
          aria-label={`${t("projects.projectManagerStageDelete")}: ${stage.name}`}
          disabled={pending}
          onClick={onDelete}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </li>
  );
}
