import type { ProjectManagerWorkItemStatus } from "@/lib/api";
import type { TranslationKey } from "@/lib/i18n";

export type Translate = (key: TranslationKey) => string;

export type WorkItemStatusFilter = ProjectManagerWorkItemStatus | "active" | "all";

export const WORK_ITEM_LIMIT = 50;
export const LEDGER_PAGE_SIZE = 25;

export const WORK_ITEM_STATUSES: ProjectManagerWorkItemStatus[] = [
  "todo",
  "in_progress",
  "blocked",
  "ready_for_review",
  "done",
  "cancelled",
];

export const PROJECT_MANAGER_STATUS_TRANSITIONS: Record<
  ProjectManagerWorkItemStatus,
  ProjectManagerWorkItemStatus[]
> = {
  todo: ["in_progress", "blocked", "cancelled"],
  in_progress: ["blocked", "ready_for_review", "done", "cancelled"],
  blocked: ["todo", "in_progress", "cancelled"],
  ready_for_review: ["in_progress", "done", "cancelled"],
  done: [],
  cancelled: [],
};

export interface TraceMarker {
  labelKey: TranslationKey;
  value: string | number;
}

/** Stage filter value for items without a stage. */
export const BACKLOG_STAGE_FILTER = "__backlog__";

export type EvidenceReferenceType = "custom" | "file_path" | "terminal_snapshot" | "session";

export interface EvidenceDraft {
  referenceType: EvidenceReferenceType;
  kind: string;
  label: string;
  ref: string;
  path: string;
  sessionId: string;
}

export const EVIDENCE_REFERENCE_TYPE_OPTIONS: Array<{
  labelKey: TranslationKey;
  value: EvidenceReferenceType;
}> = [
  { value: "file_path", labelKey: "projects.projectManagerEvidenceTypeFilePath" },
  { value: "session", labelKey: "projects.projectManagerEvidenceTypeSession" },
  { value: "terminal_snapshot", labelKey: "projects.projectManagerEvidenceTypeTerminalSnapshot" },
  { value: "custom", labelKey: "projects.projectManagerEvidenceTypeCustom" },
];

/** Server-side field limits from the evidence ref schema (routes/project-manager.ts). */
export const EVIDENCE_FIELD_MAX_LENGTH = {
  kind: 64,
  label: 256,
  ref: 512,
  path: 512,
  sessionId: 128,
} as const;
