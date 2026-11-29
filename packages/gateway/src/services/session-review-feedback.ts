import { z } from "zod";

export const reviewFeedbackCommentSchema = z
  .object({
    path: z.string().trim().min(1).max(512),
    line: z.number().int().min(1).max(1_000_000),
    side: z.enum(["new", "old"]).default("new"),
    snippet: z.string().max(300).optional(),
    body: z.string().trim().min(1).max(2000),
  })
  .strict();

export const reviewFeedbackInputSchema = z
  .object({
    comments: z.array(reviewFeedbackCommentSchema).min(1).max(50),
    summary: z.string().trim().max(2000).optional(),
  })
  .strict();

export type ReviewFeedbackComment = z.infer<typeof reviewFeedbackCommentSchema>;
export type ReviewFeedbackInput = z.infer<typeof reviewFeedbackInputSchema>;

const MAX_REVIEW_MARKDOWN_CHARS = 12_000;

/**
 * Strip ASCII control characters banned by `assertSafeProgrammaticMessage`
 * while preserving `\n` and `\t` for readable multi-line review prompts.
 */
function sanitizeInlineText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000d-\u001f\u007f-\u009f]/gu, "");
}

export function formatReviewFeedbackMarkdown(input: ReviewFeedbackInput): string {
  const lines: string[] = ["Please address the following code review comments on the current diff:"];
  const summary = input.summary ? sanitizeInlineText(input.summary).trim() : "";
  if (summary) {
    lines.push("", summary);
  }

  const byFile = new Map<string, ReviewFeedbackComment[]>();
  for (const comment of input.comments) {
    const file = sanitizeInlineText(comment.path);
    const list = byFile.get(file) ?? [];
    list.push(comment);
    byFile.set(file, list);
  }

  for (const [file, comments] of byFile) {
    lines.push("", `### ${file}`);
    const sorted = [...comments].sort((a, b) => a.line - b.line);
    for (const item of sorted) {
      const body = sanitizeInlineText(item.body).trim();
      lines.push(`- Line ${item.line} (${item.side}): ${body}`);
      if (item.snippet?.trim()) {
        const snippet = sanitizeInlineText(item.snippet).trim().replace(/\n+/g, " ");
        lines.push(`  Context: \`${snippet.slice(0, 200)}\``);
      }
    }
  }

  const joined = lines.join("\n");
  if (joined.length <= MAX_REVIEW_MARKDOWN_CHARS) {
    return joined;
  }
  return `${joined.slice(0, MAX_REVIEW_MARKDOWN_CHARS - 20)}\n\n[Review truncated]`;
}
