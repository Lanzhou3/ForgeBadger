"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScrollText, Trash2 } from "lucide-react";

import { SettingsCardHeader } from "@/components/settings/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useLanguage } from "@/hooks/use-language";
import { deleteMemoryEntry, listMemoryEntries, writeMemoryEntry } from "@/lib/copilot-api";
import { CopilotEmptyState } from "./copilot-empty-state";

export const instructionsQueryKey = ["copilot", "memory", "instructions"] as const;
/** Mirrors the Gateway limits (MAX_STANDING_INSTRUCTIONS / MAX_STANDING_INSTRUCTION_CHARS). */
export const MAX_INSTRUCTIONS = 20;
export const MAX_INSTRUCTION_CHARS = 2000;

/**
 * Owner-written standing instructions: global memory entries of kind
 * `instruction` that the Gateway loads into every Copilot run (chat,
 * automation, goal, fleet). Only this owner surface can write them.
 */
export function CopilotInstructionsPanel() {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");

  const instructions = useQuery({
    queryKey: instructionsQueryKey,
    queryFn: () => listMemoryEntries({ scope: "global", kind: "instruction", limit: MAX_INSTRUCTIONS }),
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: instructionsQueryKey });

  const addMutation = useMutation({
    mutationFn: (text: string) => writeMemoryEntry({ kind: "instruction", scope: "global", text }),
    onSuccess: () => {
      setDraft("");
      refresh();
    },
  });
  const deleteMutation = useMutation({ mutationFn: (id: string) => deleteMemoryEntry(id), onSuccess: refresh });

  // The list API returns newest first; the model sees them oldest first.
  const entries = [...(instructions.data?.entries ?? [])].reverse();
  const atLimit = entries.length >= MAX_INSTRUCTIONS;
  const text = draft.trim();
  const tooLong = Array.from(text).length > MAX_INSTRUCTION_CHARS;
  const canAdd = !!text && !tooLong && !atLimit && !addMutation.isPending;

  return (
    <Card className="forgebadger-animate-in" style={{ animationDelay: "200ms" }}>
      <SettingsCardHeader
        icon={<ScrollText className="size-4" />}
        title={t("copilot.instructionsTitle")}
        description={t("copilot.instructionsDescription")}
        action={<Badge variant="secondary" className="shrink-0 tabular-nums">{`${entries.length}/${MAX_INSTRUCTIONS}`}</Badge>}
      />
      <CardContent className="space-y-3">
        {instructions.isPending ? (
          <div className="h-14 animate-pulse rounded-md border border-border/50 bg-muted/40" aria-busy="true" aria-label={t("common.loading")} />
        ) : instructions.isError ? (
          <div role="alert">
            <CopilotEmptyState icon={ScrollText} title={t("copilot.loadError")} />
          </div>
        ) : entries.length === 0 ? (
          <CopilotEmptyState icon={ScrollText} title={t("copilot.instructionsEmpty")} />
        ) : (
          <ol className="space-y-1.5">
            {entries.map((entry, index) => (
              <li key={entry.id} className="flex items-start justify-between gap-3 rounded-md border border-border/70 bg-card px-3 py-2">
                <p className="min-w-0 break-words text-xs leading-relaxed whitespace-pre-wrap">
                  <span className="mr-1.5 text-muted-foreground tabular-nums">{index + 1}.</span>
                  {entry.text}
                </p>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0 text-destructive"
                  aria-label={t("common.delete")}
                  title={t("common.delete")}
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate(entry.id)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            ))}
          </ol>
        )}
        {atLimit ? (
          <p className="text-xs text-muted-foreground">{t("copilot.instructionsLimit").replace("{count}", String(MAX_INSTRUCTIONS))}</p>
        ) : (
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (canAdd) addMutation.mutate(text);
            }}
          >
            <Textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t("copilot.instructionsPlaceholder")}
              aria-label={t("copilot.instructionsTitle")}
              aria-invalid={tooLong || undefined}
              className="min-h-16 text-xs"
            />
            <div className="flex items-center justify-between gap-3">
              <span className={tooLong ? "text-xs text-destructive tabular-nums" : "text-xs text-muted-foreground tabular-nums"}>
                {`${Array.from(text).length}/${MAX_INSTRUCTION_CHARS}`}
              </span>
              <Button type="submit" size="sm" disabled={!canAdd}>{t("copilot.instructionsAdd")}</Button>
            </div>
          </form>
        )}
        {(addMutation.isError || deleteMutation.isError) && (
          <p role="alert" className="text-xs text-destructive">{t("copilot.actionFailed")}</p>
        )}
      </CardContent>
    </Card>
  );
}
