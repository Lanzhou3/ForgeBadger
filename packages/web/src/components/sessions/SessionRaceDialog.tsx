"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ExternalLink, Flag, GitBranch, Play } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useLanguage } from "@/hooks/use-language";
import {
  adoptSessionRaceWinner,
  discoverAdapters,
  listSessionRaces,
  startSessionRace,
  type RuntimeAdapterId,
  type SessionRace,
} from "@/lib/api";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface RaceProjectOption {
  id: string;
  name: string;
}

interface SessionRaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: readonly RaceProjectOption[];
  onRaceChanged?: () => void;
}

export function SessionRaceDialog({
  open,
  onOpenChange,
  projects,
  onRaceChanged,
}: SessionRaceDialogProps) {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projects[0]?.id ?? "");
  const [selectedAdapters, setSelectedAdapters] = useState<RuntimeAdapterId[]>([]);
  const [prompt, setPrompt] = useState("");

  useEffect(() => {
    if (!open) return;
    if (projects.length > 0 && !projects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(projects[0]!.id);
    }
  }, [open, projects, selectedProjectId]);

  const discoveryQuery = useQuery({
    queryKey: ["adapter-discovery"],
    queryFn: discoverAdapters,
    enabled: open,
  });

  const availableAdapters = useMemo(
    () => (discoveryQuery.data?.adapters ?? []).filter((a) => a.launchEnabled),
    [discoveryQuery.data?.adapters],
  );

  useEffect(() => {
    if (!open || selectedAdapters.length >= 2 || availableAdapters.length < 2) return;
    setSelectedAdapters(availableAdapters.slice(0, 2).map((a) => a.id));
  }, [open, availableAdapters, selectedAdapters.length]);

  const racesQuery = useQuery({
    queryKey: ["session-races"],
    queryFn: listSessionRaces,
    enabled: open,
    refetchInterval: open ? 4000 : false,
  });

  const toggleAdapter = (id: RuntimeAdapterId) => {
    setSelectedAdapters((current) => {
      if (current.includes(id)) {
        return current.filter((item) => item !== id);
      }
      if (current.length >= 4) {
        return current;
      }
      return [...current, id];
    });
  };

  const launchMutation = useMutation({
    mutationFn: () =>
      startSessionRace({
        projectId: selectedProjectId,
        aiTools: selectedAdapters,
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      }),
    onSuccess: () => {
      setPrompt("");
      queryClient.invalidateQueries({ queryKey: ["session-races"] });
      onRaceChanged?.();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to start race");
    },
  });

  const adoptMutation = useMutation({
    mutationFn: ({ raceId, winnerSessionId }: { raceId: string; winnerSessionId: string }) =>
      adoptSessionRaceWinner(raceId, { winnerSessionId, cleanupLosers: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["session-races"] });
      onRaceChanged?.();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to adopt winner");
    },
  });

  const races: SessionRace[] = racesQuery.data ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Flag className="size-4 text-primary" />
            {t("sessions.raceTitle")}
          </DialogTitle>
          <DialogDescription>{t("sessions.raceDescription")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-3 rounded-lg border border-border bg-card/60 p-3">
            <div className="space-y-1.5">
              <Label htmlFor="race-project-select">{t("sessions.raceProject")}</Label>
              <select
                id="race-project-select"
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label>{t("sessions.raceContenders")}</Label>
              <div className="flex flex-wrap gap-2">
                {availableAdapters.map((adapter) => {
                  const active = selectedAdapters.includes(adapter.id);
                  return (
                    <Button
                      key={adapter.id}
                      type="button"
                      size="sm"
                      variant={active ? "brand" : "outline"}
                      onClick={() => toggleAdapter(adapter.id)}
                    >
                      {active ? <Check className="size-3.5" /> : null}
                      {adapter.label}
                    </Button>
                  );
                })}
              </div>
              {selectedAdapters.length < 2 ? (
                <p className="text-xs text-muted-foreground">{t("sessions.raceNeedTwo")}</p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="race-prompt-input">{t("sessions.racePromptLabel")}</Label>
              <Textarea
                id="race-prompt-input"
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={t("sessions.racePromptPlaceholder")}
              />
            </div>

            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="brand"
                disabled={!selectedProjectId || selectedAdapters.length < 2 || launchMutation.isPending}
                onClick={() => launchMutation.mutate()}
              >
                <Play className="size-3.5" />
                {launchMutation.isPending ? t("sessions.raceLaunching") : t("sessions.raceLaunch")}
              </Button>
            </div>
          </div>

          {races.length > 0 ? (
            <div className="space-y-3">
              {races.map((race) => (
                <div key={race.raceId} className="space-y-2.5 rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <span>{race.projectName}</span>
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {race.baseCommit.slice(0, 7)}
                      </Badge>
                    </div>
                    <Badge variant={race.status === "adopted" ? "secondary" : "default"}>
                      {race.status === "adopted" ? t("sessions.raceAdopted") : "active"}
                    </Badge>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    {race.contenders.map((contender) => {
                      const isWinner = race.winnerSessionId === contender.sessionId;
                      return (
                        <div
                          key={contender.sessionId}
                          className={cn(
                            "flex flex-col justify-between gap-2 rounded-md border p-2.5",
                            isWinner ? "border-primary bg-primary/5" : "border-border/80 bg-background/60",
                          )}
                        >
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold uppercase tracking-wide">
                                {contender.aiTool}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <Badge variant="outline" className="text-[10px]">
                                  {contender.status}
                                </Badge>
                                <Link
                                  href={`/sessions/${contender.sessionId}`}
                                  className="text-muted-foreground hover:text-foreground"
                                  title={t("sessions.splitOpenTerminal")}
                                >
                                  <ExternalLink className="size-3.5" />
                                </Link>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                              <GitBranch className="size-3 shrink-0" />
                              <span className="truncate">{contender.branch}</span>
                            </div>
                            <div className="text-xs text-foreground">
                              {t("sessions.raceChangedFiles").replace(
                                "{count}",
                                String(contender.changedFilesCount),
                              )}
                            </div>
                            {contender.changedFiles.length > 0 ? (
                              <ul className="space-y-0.5 font-mono text-[11px] text-muted-foreground">
                                {contender.changedFiles.slice(0, 4).map((filePath) => (
                                  <li key={filePath} className="truncate">
                                    {filePath}
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                          </div>

                          {race.status === "active" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={adoptMutation.isPending}
                              onClick={() =>
                                adoptMutation.mutate({
                                  raceId: race.raceId,
                                  winnerSessionId: contender.sessionId,
                                })
                              }
                            >
                              <Check className="size-3.5" />
                              {adoptMutation.isPending
                                ? t("sessions.raceAdopting")
                                : t("sessions.raceAdoptWinner")}
                            </Button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
