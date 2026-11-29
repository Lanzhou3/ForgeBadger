import { ZodError, type ZodIssue } from 'zod';
import { AgentError } from './types.js';
import { redactAgentText } from './redaction.js';

/**
 * What the model reads when a tool call fails: a stable code, the cause and,
 * when the fix is known, what to do next. The orchestrator persists it as
 * `Tool error: <json>`; the prefix is what the Web UI keys its error state on.
 */
export interface ToolErrorDetail { code: string; message: string; hint?: string; retryable?: true; issues?: string[] }

const NOT_FOUND: { hint: string; retryable?: true } = { hint: 'Re-check the ID with the matching list or get tool; never guess IDs.' };
const HINTS: Record<string, { hint: string; retryable?: true }> = {
  INVALID_TOOL_INPUT: { hint: 'Fix the listed arguments to match the tool schema, then call again.' },
  NOT_FOUND,
  PATH_NOT_FOUND: { hint: 'The path does not exist; list its parent directory first.' },
  PATH_NOT_DIRECTORY: { hint: 'The path is a file: open it with the matching read tool, or pass its parent directory.' },
  PATH_ACCESS_DENIED: { hint: 'The path is not readable by the Gateway; choose another path.' },
  DEVELOPMENT_SOURCE_MISSING: { hint: 'That path is not on disk; check it with list_project_files.' },
  COPILOT_GIT_ROOT_UNSUPPORTED: { hint: 'The project is not a readable git repository; use the project file tools instead.' },
  COPILOT_RESTRICTED_TOOL: { hint: 'This run may only use its read-only tools; use those or report what is needed.' },
  COPILOT_TOOL_RESULT_UNAVAILABLE: { hint: 'This receipt cannot be read back in this run (expired, other conversation, external or skill tool, or source tool unavailable); run the original read again.' },
  MACHINE_SEARCH_BUSY: { hint: 'Another search is still running; retry shortly.', retryable: true },
  MACHINE_SEARCH_TIMEOUT: { hint: 'Narrow the pattern, path or glob and retry.', retryable: true }
};
const ERRNO_CODES: Record<string, string> = { ENOENT: 'PATH_NOT_FOUND', ENOTDIR: 'PATH_NOT_DIRECTORY', EISDIR: 'PATH_NOT_DIRECTORY', EACCES: 'PATH_ACCESS_DENIED', EPERM: 'PATH_ACCESS_DENIED' };
const CODED_MESSAGE = /^([A-Z][A-Z0-9_]{2,})(?::\s*([\s\S]+))?$/;
const MAX_ISSUES = 8;

/** How far a union branch got: the deepest issue path, then the fewest issues. */
const reach = (issues: readonly ZodIssue[]) => Math.max(0, ...issues.map(issue => issue.path.length)) * 100 - issues.length;

/** Zod issues as `path: message` lines (paths are absolute); a union reports the branch that came closest. */
function issueLines(issues: readonly ZodIssue[]): string[] {
  return issues.flatMap(issue => {
    if (issue.code === 'invalid_union' && issue.unionErrors.length) {
      const closest = [...issue.unionErrors].sort((a, b) => reach(b.issues) - reach(a.issues))[0]!;
      return issueLines(closest.issues);
    }
    return [`${issue.path.join('.') || '(input)'}: ${issue.message}`];
  });
}

function classify(error: unknown): { code: string; message: string; issues?: string[] } {
  if (error instanceof ZodError)
    return { code: 'INVALID_TOOL_INPUT', message: 'Invalid tool input', issues: issueLines(error.issues).slice(0, MAX_ISSUES) };
  const message = error instanceof Error ? error.message : 'Tool execution failed';
  if (error instanceof AgentError) return { code: error.code, message };
  const errno = (error as NodeJS.ErrnoException | undefined)?.code;
  if (typeof errno === 'string' && ERRNO_CODES[errno]) return { code: ERRNO_CODES[errno]!, message };
  const coded = CODED_MESSAGE.exec(message);
  if (coded) return { code: coded[1]!, message: coded[2]?.trim() || coded[1]! };
  return { code: /\bnot found\b/i.test(message) ? 'NOT_FOUND' : 'TOOL_FAILED', message };
}

export function toolErrorDetail(error: unknown): ToolErrorDetail {
  const { code, message, issues } = classify(error);
  const known = HINTS[code] ?? (code.endsWith('_NOT_FOUND') ? NOT_FOUND : undefined);
  return { code, message: redactAgentText(message).slice(0, 2000),
    ...(issues?.length ? { issues: issues.map(line => redactAgentText(line).slice(0, 300)) } : {}),
    ...(known ? { hint: known.hint } : {}), ...(known?.retryable ? { retryable: true as const } : {}) };
}

export function toolErrorContent(detail: ToolErrorDetail): string {
  return `Tool error: ${JSON.stringify(detail)}`;
}
