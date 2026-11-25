"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";

import { CliBrandChip } from "@/components/cli-brand-chip";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  createProjectManagerStarterPackTaskPacket,
  listProjectManagerStarterPacks,
} from "@/lib/api";
import { toast } from "@/lib/toast";
import type { Translate } from "./types";
import { projectManagerMutationMessage } from "./utils";

interface StarterPackDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  actorId?: string;
  onCreated: (workItemId: string) => void;
  t: Translate;
}

/** Personal-project only: the Gateway refuses starter packs on shared projects. */
export function StarterPackDialog({ open, onOpenChange, projectId, actorId, onCreated, t }: StarterPackDialogProps) {
  const queryClient = useQueryClient();
  const packsQuery = useQuery({
    queryKey: ["project-manager", projectId, "starter-packs", actorId],
    queryFn: () => listProjectManagerStarterPacks(projectId),
    enabled: open,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const packs = packsQuery.data?.starterPacks ?? [];

  const createMutation = useMutation({
    mutationFn: (packId: string) => createProjectManagerStarterPackTaskPacket(projectId, packId),
    onSuccess: async ({ workItem }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["project-manager", projectId, "work-items"] }),
        queryClient.invalidateQueries({ queryKey: ["project-manager", projectId, "task-packets"] }),
      ]);
      onOpenChange(false);
      onCreated(workItem.id);
    },
    onError: (error) => {
      toast.error(projectManagerMutationMessage(error, t("projects.projectManagerStarterPackCreateError"), t));
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl" data-testid="project-manager-starter-packs">
        <DialogHeader>
          <DialogTitle>{t("projects.projectManagerStarterPacks")}</DialogTitle>
          <DialogDescription>{t("projects.projectManagerStarterPacksDescription")}</DialogDescription>
        </DialogHeader>

        {packsQuery.isLoading ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
        ) : packsQuery.isError ? (
          <p className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {projectManagerMutationMessage(packsQuery.error, t("projects.projectManagerStarterPackLoadError"), t)}
          </p>
        ) : packs.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t("projects.projectManagerStarterPackEmpty")}
          </p>
        ) : (
          <ul className="max-h-[60vh] divide-y divide-border/70 overflow-y-auto rounded-md border border-border/70">
            {packs.map((pack) => (
              <li
                key={pack.id}
                data-testid={`project-manager-starter-pack-${pack.id}`}
                className="flex items-start gap-3 px-3 py-2.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{pack.name}</span>
                    <span title={t("projects.projectManagerStarterPackRecommendedCli")}>
                      <CliBrandChip aiTool={pack.recommendedAdapter} />
                    </span>
                  </div>
                  <p className="text-xs leading-5 text-muted-foreground">{pack.description}</p>
                  {pack.acceptanceChecklist.length > 0 && (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                        {t("projects.projectManagerAcceptanceCriteria")} ({pack.acceptanceChecklist.length})
                      </summary>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5">
                        {pack.acceptanceChecklist.map((entry) => (
                          <li key={entry}>{entry}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 shrink-0 px-2.5 text-xs"
                  aria-label={`${t("projects.projectManagerStarterPackCreate")}: ${pack.name}`}
                  disabled={createMutation.isPending}
                  onClick={() => createMutation.mutate(pack.id)}
                >
                  <Plus className="size-3.5" />
                  {t("projects.projectManagerStarterPackCreate")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
