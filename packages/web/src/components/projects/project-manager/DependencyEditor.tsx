"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  addProjectManagerWorkItemDependency,
  removeProjectManagerWorkItemDependency,
  type ProjectManagerWorkItem,
  type ProjectManagerWorkItemLink,
} from "@/lib/api";
import { useTaskAuthority } from "./TaskAuthority";
import type { Translate } from "./types";
import { dependencyCandidates, projectManagerMutationMessage, statusLabel } from "./utils";
import { NativeSelect } from "./shared";

interface DependencyEditorProps {
  item: ProjectManagerWorkItem;
  links: ProjectManagerWorkItemLink[];
  workItems: ProjectManagerWorkItem[];
  projectId: string;
  onSelectWorkItem?: (workItemId: string) => void;
  t: Translate;
}

/**
 * Blocker links for one work item. Copilot normally maintains these; owners
 * with the manage capability keep a manual fallback to add or remove blockers.
 */
export function DependencyEditor({
  item,
  links,
  workItems,
  projectId,
  onSelectWorkItem,
  t,
}: DependencyEditorProps) {
  const { canManage } = useTaskAuthority();
  const queryClient = useQueryClient();
  const [selection, setSelection] = useState("");
  const [error, setError] = useState<string | null>(null);

  const itemById = useMemo(() => new Map(workItems.map((entry) => [entry.id, entry])), [workItems]);
  const blockers = links
    .filter((link) => link.blockedWorkItemId === item.id)
    .map((link) => itemById.get(link.blockerWorkItemId))
    .filter((entry): entry is ProjectManagerWorkItem => Boolean(entry));
  const blocking = links
    .filter((link) => link.blockerWorkItemId === item.id)
    .map((link) => itemById.get(link.blockedWorkItemId))
    .filter((entry): entry is ProjectManagerWorkItem => Boolean(entry));
  const candidates = canManage ? dependencyCandidates(item.id, workItems, links) : [];

  async function invalidate() {
    await queryClient.invalidateQueries({ queryKey: ["project-manager", projectId] });
  }
  const reportError = (mutationError: unknown) =>
    setError(projectManagerMutationMessage(mutationError, t("projects.projectManagerDependencyMutationError"), t));

  const addMutation = useMutation({
    mutationFn: (blockerWorkItemId: string) =>
      addProjectManagerWorkItemDependency(projectId, item.id, blockerWorkItemId, item.revision),
    onSuccess: async () => {
      setSelection("");
      setError(null);
      await invalidate();
    },
    onError: reportError,
  });
  const removeMutation = useMutation({
    mutationFn: (blockerWorkItemId: string) =>
      removeProjectManagerWorkItemDependency(projectId, item.id, blockerWorkItemId, item.revision),
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: reportError,
  });
  const pending = addMutation.isPending || removeMutation.isPending;

  if (!canManage && blockers.length === 0 && blocking.length === 0) return null;

  return (
    <div className="space-y-2 text-xs" data-testid="project-manager-dependencies">
      {blockers.length === 0 && blocking.length === 0 && (
        <p className="text-muted-foreground">{t("projects.projectManagerDependencyNone")}</p>
      )}
      {blockers.length > 0 && (
        <DependencyRow label={t("projects.projectManagerDependencyBlockedBy")}>
          {blockers.map((blocker) => (
            <span
              key={blocker.id}
              className="inline-flex items-center rounded-full border border-border/70 bg-background"
            >
              <DependencyChipButton item={blocker} onSelect={onSelectWorkItem} t={t} />
              {canManage && (
                <button
                  type="button"
                  aria-label={t("projects.projectManagerDependencyRemove").replace("{title}", blocker.title)}
                  disabled={pending}
                  onClick={() => removeMutation.mutate(blocker.id)}
                  className="mr-1 inline-flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                >
                  <X className="size-3" />
                </button>
              )}
            </span>
          ))}
        </DependencyRow>
      )}
      {blocking.length > 0 && (
        <DependencyRow label={t("projects.projectManagerDependencyBlocking")}>
          {blocking.map((target) => (
            <span key={target.id} className="inline-flex rounded-full border border-border/70 bg-background">
              <DependencyChipButton item={target} onSelect={onSelectWorkItem} t={t} />
            </span>
          ))}
        </DependencyRow>
      )}
      {canManage && candidates.length > 0 && (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (selection) addMutation.mutate(selection);
          }}
        >
          <NativeSelect
            aria-label={t("projects.projectManagerDependencyAdd")}
            className="flex-1"
            value={selection}
            disabled={pending}
            onChange={(event) => setSelection(event.target.value)}
          >
            <option value="">{t("projects.projectManagerDependencyAddPlaceholder")}</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.title}
              </option>
            ))}
          </NativeSelect>
          <Button type="submit" size="sm" variant="outline" className="h-8" disabled={pending || !selection}>
            <Plus className="size-3.5" />
            {t("projects.projectManagerDependencyAdd")}
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function DependencyRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-muted-foreground">{label}:</span>
      {children}
    </div>
  );
}

function DependencyChipButton({
  item,
  onSelect,
  t,
}: {
  item: ProjectManagerWorkItem;
  onSelect?: (workItemId: string) => void;
  t: Translate;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect?.(item.id)}
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 hover:text-brand"
    >
      <span className="max-w-[200px] truncate">{item.title}</span>
      <span className="text-[10px] text-muted-foreground">({statusLabel(item.status, t)})</span>
    </button>
  );
}
