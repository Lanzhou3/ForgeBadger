"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, MessageSquarePlus, RotateCcw, Send, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useLanguage } from "@/hooks/use-language";
import {
  getProjectGitFileDiff,
  getSessionGitFileDiff,
  type DiffReviewComment,
  type ProjectGitFileDiff,
} from "@/lib/api";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

export interface GitDiffTarget {
  path: string;
  untracked: boolean;
  staged?: boolean;
}

interface Props {
  projectId: string;
  sessionId?: string;
  workspaceKind?: "project" | "worktree";
  target: GitDiffTarget | null;
  onClose: () => void;
  onOpenInFiles?: (path: string) => void;
  onToggleStage?: (target: GitDiffTarget) => void;
  onDiscard?: (target: GitDiffTarget) => void;
  actionBusy?: boolean;
  comments?: DiffReviewComment[];
  onAddComment?: (comment: Omit<DiffReviewComment, "id">) => void;
  onRemoveComment?: (id: string) => void;
  onSendReview?: () => void;
  onCopyReview?: () => void;
  sendingReview?: boolean;
  canSendToSession?: boolean;
  totalCommentCount?: number;
}

export function GitDiffSheet({
  projectId,
  sessionId,
  workspaceKind,
  target,
  onClose,
  onOpenInFiles,
  onToggleStage,
  onDiscard,
  actionBusy = false,
  comments = [],
  onAddComment,
  onRemoveComment,
  onSendReview,
  onCopyReview,
  sendingReview = false,
  canSendToSession = false,
  totalCommentCount = 0,
}: Props) {
  const { t } = useLanguage();
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedDiff, setCopiedDiff] = useState(false);
  const useSessionScope = Boolean(sessionId && workspaceKind === "worktree");

  const { data, error, isLoading } = useQuery({
    queryKey: useSessionScope
      ? ["session-git-diff", sessionId, target?.path, target?.untracked]
      : ["project-git-diff", projectId, target?.path, target?.untracked],
    queryFn: () =>
      useSessionScope && sessionId
        ? getSessionGitFileDiff(sessionId, target?.path ?? "", { untracked: target?.untracked })
        : getProjectGitFileDiff(projectId, target?.path ?? "", { untracked: target?.untracked }),
    enabled: Boolean(target),
    retry: false,
  });

  async function handleCopyPath() {
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target.path);
      setCopiedPath(true);
      toast.success(t("projects.pathCopied"));
      setTimeout(() => setCopiedPath(false), 1600);
    } catch {
      // Clipboard unavailable.
    }
  }

  async function handleCopyDiff() {
    if (!data) return;
    const text = data.kind === "untracked" ? (data.content ?? "") : (data.diff ?? "");
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedDiff(true);
      toast.success(t("projects.gitDiffCopied"));
      setTimeout(() => setCopiedDiff(false), 1600);
    } catch {
      // Clipboard unavailable.
    }
  }

  return (
    <Sheet
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent side="right" className="flex w-full flex-col sm:max-w-3xl">
        <SheetHeader className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <SheetTitle className="truncate font-mono text-sm">{target?.path}</SheetTitle>
            {target && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  onClick={() => void handleCopyPath()}
                >
                  {copiedPath ? <Check className="size-3" /> : <Copy className="size-3" />}
                  {t("projects.copyPath")}
                </Button>
                {data && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => void handleCopyDiff()}
                  >
                    {copiedDiff ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {t("projects.gitCopyDiff")}
                  </Button>
                )}
                {onOpenInFiles && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      const filePath = target.path;
                      onClose();
                      onOpenInFiles(filePath);
                    }}
                  >
                    <ExternalLink className="size-3" />
                    {t("projects.overviewOpenInFiles")}
                  </Button>
                )}
                {onToggleStage && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-7 px-2 text-xs"
                    disabled={actionBusy}
                    onClick={() => onToggleStage(target)}
                  >
                    {target.staged ? t("projects.gitUnstageFile") : t("projects.gitStageFile")}
                  </Button>
                )}
                {onDiscard && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                    disabled={actionBusy}
                    onClick={() => onDiscard(target)}
                  >
                    <RotateCcw className="size-3" />
                    {t("projects.gitDiscardFile")}
                  </Button>
                )}
              </div>
            )}
          </div>
          <SheetDescription>
            {target?.untracked ? t("sessions.gitDiffUntracked") : t("sessions.gitDiffTitle")}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-terminal">
          {isLoading ? (
            <p className="p-3 text-xs text-muted-foreground">{t("sessions.gitDiffLoading")}</p>
          ) : error ? (
            <p className="p-3 text-xs text-destructive">{t("sessions.gitLoadFailed")}</p>
          ) : data ? (
            <DiffContent
              file={data}
              emptyLabel={t("sessions.gitDiffEmpty")}
              comments={comments.filter((c) => c.path === data.path)}
              onAddComment={onAddComment}
              onRemoveComment={onRemoveComment}
            />
          ) : null}
        </div>
        {totalCommentCount > 0 && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
            <span className="text-xs font-medium text-foreground">
              {t("sessions.reviewPendingCount").replace("{count}", String(totalCommentCount))}
            </span>
            <div className="flex items-center gap-1.5">
              {onCopyReview && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2.5 text-xs"
                  onClick={onCopyReview}
                >
                  <Copy className="size-3" />
                  {t("sessions.reviewCopyMarkdown")}
                </Button>
              )}
              {canSendToSession && onSendReview && (
                <Button
                  type="button"
                  size="sm"
                  variant="brand"
                  className="h-7 gap-1 px-2.5 text-xs"
                  disabled={sendingReview}
                  onClick={onSendReview}
                >
                  <Send className="size-3" />
                  {t("sessions.reviewSendToSession").replace("{count}", String(totalCommentCount))}
                </Button>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

interface ParsedDiffRow {
  kind: "meta" | "hunk" | "add" | "del" | "context";
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function parseUnifiedDiff(diffText: string): ParsedDiffRow[] {
  const rawLines = diffText.split("\n");
  let oldNum = 1;
  let newNum = 1;
  let insideHunk = false;
  return rawLines.map((line): ParsedDiffRow => {
    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      oldNum = Number(hunkMatch[1]);
      newNum = Number(hunkMatch[2]);
      insideHunk = true;
      return { kind: "hunk", text: line, oldLine: null, newLine: null };
    }
    if (
      line.startsWith("diff --git") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("\\ No newline")
    ) {
      return { kind: "meta", text: line, oldLine: null, newLine: null };
    }
    if (line.startsWith("+")) {
      const n = insideHunk ? newNum : null;
      newNum += 1;
      return { kind: "add", text: line, oldLine: null, newLine: n };
    }
    if (line.startsWith("-")) {
      const o = insideHunk ? oldNum : null;
      oldNum += 1;
      return { kind: "del", text: line, oldLine: o, newLine: null };
    }
    const o = insideHunk ? oldNum : null;
    const n = insideHunk ? newNum : null;
    if (insideHunk) {
      oldNum += 1;
      newNum += 1;
    }
    return { kind: "context", text: line, oldLine: o, newLine: n };
  });
}

interface ActiveDraftTarget {
  line: number;
  side: "new" | "old";
  snippet: string;
}

function InlineLineComments({
  line,
  side,
  comments,
  isDrafting,
  draftText,
  onDraftChange,
  onSubmitDraft,
  onCancelDraft,
  onRemoveComment,
}: {
  line: number;
  side: "new" | "old";
  comments: DiffReviewComment[];
  isDrafting: boolean;
  draftText: string;
  onDraftChange: (value: string) => void;
  onSubmitDraft: () => void;
  onCancelDraft: () => void;
  onRemoveComment?: (id: string) => void;
}) {
  const { t } = useLanguage();
  const matching = comments.filter((c) => c.line === line && c.side === side);
  if (matching.length === 0 && !isDrafting) return null;
  return (
    <div className="space-y-1.5 border-y border-border/60 bg-card/90 px-3 py-2 font-sans">
      {matching.map((item) => (
        <div
          key={item.id}
          className="flex items-start justify-between gap-2 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5 text-xs"
        >
          <div className="min-w-0 flex-1">
            <span className="mr-1.5 font-mono text-[10px] text-muted-foreground">
              L{item.line} ({item.side})
            </span>
            <span className="whitespace-pre-wrap break-words text-foreground">{item.body}</span>
          </div>
          {onRemoveComment && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-5 shrink-0 text-muted-foreground hover:text-destructive"
              aria-label={t("common.delete")}
              onClick={() => onRemoveComment(item.id)}
            >
              <Trash2 className="size-3" />
            </Button>
          )}
        </div>
      ))}
      {isDrafting && (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmitDraft();
          }}
        >
          <Input
            autoFocus
            value={draftText}
            onChange={(event) => onDraftChange(event.target.value)}
            placeholder={t("sessions.reviewCommentPlaceholder")}
            className="h-7 flex-1 text-xs md:text-xs"
          />
          <Button type="submit" size="sm" className="h-7 px-2.5 text-xs" disabled={!draftText.trim()}>
            {t("sessions.reviewSaveComment")}
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7 shrink-0"
            aria-label={t("common.cancel")}
            onClick={onCancelDraft}
          >
            <X className="size-3.5" />
          </Button>
        </form>
      )}
    </div>
  );
}

function DiffContent({
  file,
  emptyLabel,
  comments = [],
  onAddComment,
  onRemoveComment,
}: {
  file: ProjectGitFileDiff;
  emptyLabel: string;
  comments?: DiffReviewComment[];
  onAddComment?: (comment: Omit<DiffReviewComment, "id">) => void;
  onRemoveComment?: (id: string) => void;
}) {
  const { t } = useLanguage();
  const [draftTarget, setDraftTarget] = useState<ActiveDraftTarget | null>(null);
  const [draftText, setDraftText] = useState("");

  function submitDraft() {
    if (!draftTarget || !draftText.trim() || !onAddComment) return;
    onAddComment({
      path: file.path,
      line: draftTarget.line,
      side: draftTarget.side,
      snippet: draftTarget.snippet,
      body: draftText.trim(),
    });
    setDraftTarget(null);
    setDraftText("");
  }

  if (file.kind === "untracked") {
    const lines = (file.content ?? "").split("\n");
    return (
      <div className="py-1.5 font-mono text-xs leading-5">
        {lines.map((line, index) => {
          const lineNumber = index + 1;
          const isDrafting = draftTarget?.line === lineNumber && draftTarget.side === "new";
          return (
            <div key={index}>
              <div className="group grid grid-cols-[3rem_minmax(0,1fr)_auto] bg-success/8 hover:bg-success/14">
                <span
                  aria-hidden="true"
                  className="forgebadger-tabular-nums border-r border-border/50 px-2 text-right text-[11px] text-muted-foreground/55 select-none"
                >
                  {lineNumber}
                </span>
                <span className="whitespace-pre-wrap break-all px-2.5 text-success">{line || " "}</span>
                {onAddComment && (
                  <button
                    type="button"
                    aria-label={`${t("sessions.reviewAddComment")} new L${lineNumber}`}
                    className="mr-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 hover:bg-muted hover:text-foreground"
                    onClick={() => {
                      setDraftTarget({ line: lineNumber, side: "new", snippet: line.slice(0, 200) });
                      setDraftText("");
                    }}
                  >
                    <MessageSquarePlus className="size-3" />
                  </button>
                )}
              </div>
              <InlineLineComments
                line={lineNumber}
                side="new"
                comments={comments}
                isDrafting={isDrafting}
                draftText={draftText}
                onDraftChange={setDraftText}
                onSubmitDraft={submitDraft}
                onCancelDraft={() => setDraftTarget(null)}
                onRemoveComment={onRemoveComment}
              />
            </div>
          );
        })}
      </div>
    );
  }
  const raw = file.diff ?? "";
  if (raw.split("\n").every((line) => line.trim().length === 0)) {
    return <p className="p-3 text-xs text-muted-foreground">{emptyLabel}</p>;
  }
  const rows = parseUnifiedDiff(raw);
  return (
    <div className="py-1 font-mono text-xs leading-5">
      {rows.map((row, index) => {
        if (row.kind === "hunk") {
          return (
            <div
              key={index}
              className="my-0.5 border-y border-hue-sky/20 bg-hue-sky/10 px-3 py-0.5 text-[11px] text-hue-sky"
            >
              {row.text}
            </div>
          );
        }
        if (row.kind === "meta") {
          return (
            <div key={index} className="px-3 py-0.5 text-[11px] text-muted-foreground/75">
              {row.text}
            </div>
          );
        }
        const targetSide: "new" | "old" = row.kind === "del" ? "old" : "new";
        const targetLine = targetSide === "old" ? row.oldLine : row.newLine;
        const isDrafting =
          targetLine !== null &&
          draftTarget?.line === targetLine &&
          draftTarget.side === targetSide;
        return (
          <div key={index}>
            <div
              className={cn(
                "group grid grid-cols-[2.75rem_2.75rem_minmax(0,1fr)_auto]",
                row.kind === "add"
                  ? "bg-success/10 hover:bg-success/16"
                  : row.kind === "del"
                    ? "bg-destructive/10 hover:bg-destructive/16"
                    : "hover:bg-muted/30"
              )}
            >
              <span
                aria-hidden="true"
                className="forgebadger-tabular-nums px-1.5 text-right text-[10px] text-muted-foreground/50 select-none"
              >
                {row.oldLine ?? ""}
              </span>
              <span
                aria-hidden="true"
                className="forgebadger-tabular-nums border-r border-border/50 px-1.5 text-right text-[10px] text-muted-foreground/50 select-none"
              >
                {row.newLine ?? ""}
              </span>
              <span
                className={cn(
                  "whitespace-pre-wrap break-all px-2.5",
                  row.kind === "add"
                    ? "text-success"
                    : row.kind === "del"
                      ? "text-destructive"
                      : "text-foreground/85"
                )}
              >
                {row.text || " "}
              </span>
              {onAddComment && targetLine !== null ? (
                <button
                  type="button"
                  aria-label={`${t("sessions.reviewAddComment")} ${targetSide} L${targetLine}`}
                  className="mr-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 hover:bg-muted hover:text-foreground"
                  onClick={() => {
                    setDraftTarget({
                      line: targetLine,
                      side: targetSide,
                      snippet: row.text.replace(/^[+-]/, "").slice(0, 200),
                    });
                    setDraftText("");
                  }}
                >
                  <MessageSquarePlus className="size-3" />
                </button>
              ) : null}
            </div>
            {targetLine !== null && (
              <InlineLineComments
                line={targetLine}
                side={targetSide}
                comments={comments}
                isDrafting={isDrafting}
                draftText={draftText}
                onDraftChange={setDraftText}
                onSubmitDraft={submitDraft}
                onCancelDraft={() => setDraftTarget(null)}
                onRemoveComment={onRemoveComment}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
