"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import {
  attachProjectManagerWorkItemEvidence,
  listSessions,
  type ProjectManagerWorkItem,
} from "@/lib/api";
import { cn } from "@/lib/utils";
import { NativeSelect } from "./shared";
import { useTaskAuthority } from "./TaskAuthority";
import {
  EVIDENCE_FIELD_MAX_LENGTH,
  EVIDENCE_REFERENCE_TYPE_OPTIONS,
  type EvidenceDraft,
  type EvidenceReferenceType,
  type Translate,
} from "./types";
import { buildEvidenceRef, createEvidenceDraft, projectManagerMutationMessage } from "./utils";

interface EvidenceAttachFormProps {
  item: ProjectManagerWorkItem;
  projectId: string;
  t: Translate;
}

/** Manual fallback for attaching one pointer-style evidence reference to a work item. */
export function EvidenceAttachForm({ item, projectId, t }: EvidenceAttachFormProps) {
  const { canEdit, legacySessions, actorId } = useTaskAuthority();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<EvidenceDraft>(() => createEvidenceDraft());
  const [error, setError] = useState<string | null>(null);

  const needsSession = draft.referenceType === "session" || draft.referenceType === "terminal_snapshot";
  const sessionsQuery = useQuery({
    queryKey: ["sessions", { projectId }, actorId],
    queryFn: () => listSessions({ projectId }),
    enabled: open && legacySessions && needsSession,
    retry: false,
  });
  const sessions = sessionsQuery.data?.sessions ?? [];

  const attachMutation = useMutation({
    mutationFn: (input: Parameters<typeof attachProjectManagerWorkItemEvidence>[2]) =>
      attachProjectManagerWorkItemEvidence(projectId, item.id, input),
    onSuccess: async () => {
      close();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["project-manager", projectId, "work-items"] }),
        queryClient.invalidateQueries({ queryKey: ["project-manager", projectId, "ledger"] }),
      ]);
    },
    onError: (mutationError) =>
      setError(projectManagerMutationMessage(mutationError, t("projects.projectManagerEvidenceAttachError"), t)),
  });

  if (!canEdit) return null;

  function close() {
    setOpen(false);
    setDraft(createEvidenceDraft());
    setError(null);
  }

  function update(patch: Partial<EvidenceDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = buildEvidenceRef(draft);
    if (!result.ok) {
      setError(t(result.errorKey));
      return;
    }
    setError(null);
    attachMutation.mutate({
      evidenceRefs: [result.ref],
      ...(typeof item.revision === "number" ? { expectedRevision: item.revision } : {}),
    });
  }

  if (!open) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-7 px-2 text-xs text-muted-foreground"
        onClick={() => setOpen(true)}
      >
        <Plus className="size-3.5" />
        {t("projects.projectManagerAttachEvidence")}
      </Button>
    );
  }

  const pending = attachMutation.isPending;
  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-3"
      data-testid="project-manager-evidence-form"
    >
      <div className="flex items-center gap-2">
        <NativeSelect
          aria-label={t("projects.projectManagerEvidenceReferenceType")}
          className="flex-1"
          value={draft.referenceType}
          disabled={pending}
          onChange={(event) => {
            setError(null);
            setDraft(createEvidenceDraft(event.target.value as EvidenceReferenceType));
          }}
        >
          {EVIDENCE_REFERENCE_TYPE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.labelKey)}
            </option>
          ))}
        </NativeSelect>
        <InfoTip label={t("projects.projectManagerEvidenceReferenceHint")}>
          {t("projects.projectManagerEvidenceReferenceHint")}
        </InfoTip>
      </div>

      {draft.referenceType === "custom" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <EvidenceInput
            label={t("projects.projectManagerRefKind")}
            value={draft.kind}
            maxLength={EVIDENCE_FIELD_MAX_LENGTH.kind}
            disabled={pending}
            onChange={(kind) => update({ kind })}
          />
          <EvidenceInput
            label={t("projects.projectManagerRefId")}
            value={draft.ref}
            maxLength={EVIDENCE_FIELD_MAX_LENGTH.ref}
            disabled={pending}
            onChange={(ref) => update({ ref })}
          />
        </div>
      )}
      {(draft.referenceType === "file_path" || draft.referenceType === "custom") && (
        <EvidenceInput
          label={t("common.path")}
          value={draft.path}
          maxLength={EVIDENCE_FIELD_MAX_LENGTH.path}
          disabled={pending}
          mono
          onChange={(path) => update({ path })}
        />
      )}
      {needsSession &&
        (legacySessions && sessions.length > 0 ? (
          <NativeSelect
            aria-label={t("projects.projectManagerEvidencePickSession")}
            className="w-full"
            value={draft.sessionId}
            disabled={pending}
            onChange={(event) => update({ sessionId: event.target.value })}
          >
            <option value="">{t("projects.projectManagerEvidencePickSession")}</option>
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {[session.name || session.id, session.aiTool, session.status].filter(Boolean).join(" · ")}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <EvidenceInput
            label={t("projects.projectManagerEvidenceSessionId")}
            value={draft.sessionId}
            maxLength={EVIDENCE_FIELD_MAX_LENGTH.sessionId}
            disabled={pending}
            mono
            onChange={(sessionId) => update({ sessionId })}
          />
        ))}
      <EvidenceInput
        label={t("projects.projectManagerRefLabel")}
        value={draft.label}
        maxLength={EVIDENCE_FIELD_MAX_LENGTH.label}
        disabled={pending}
        onChange={(label) => update({ label })}
      />

      {error && (
        <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" size="sm" variant="brand" disabled={pending}>
          {t("projects.projectManagerAttachEvidence")}
        </Button>
      </div>
    </form>
  );
}

function EvidenceInput({
  label,
  value,
  maxLength,
  disabled,
  mono = false,
  onChange,
}: {
  label: string;
  value: string;
  maxLength: number;
  disabled: boolean;
  mono?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Input
      aria-label={label}
      placeholder={label}
      value={value}
      maxLength={maxLength}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      className={cn("h-8 text-xs md:text-xs", mono && "font-mono")}
    />
  );
}
