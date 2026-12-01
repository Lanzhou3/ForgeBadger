import { cliText, type CliSummary } from '../notifications/cli-observation.js';

/**
 * Structured member report (docs/2026-11-30-fleet-hardening-plan.md Phase 4).
 *
 * The dispatch brief asks the member to end with three short lines
 * (`Acceptance: 1 ✓|✗, …`, `Checks: …`, `Open: …`). Until now that text was only
 * copied into the journal, so the flagship had to re-read prose to see which
 * acceptance criteria the member claimed. This module lifts it into a small
 * object stored on the task (`fleet_tasks.report_json`).
 *
 * It stays untrusted member data: nothing here can pass a task, and a report that
 * fails to parse is not an error (the column stays null and the journal says so).
 * The excerpt the adapter hands over is already redacted and bounded by
 * cli-observation.ts, so this parser never sees raw terminal output.
 */

const MAX_ENTRIES = 10;
const MAX_NOTE = 200;
const MAX_COMMAND = 300;
const MAX_OPEN = 500;
const ITEM = /^(\d{1,2})\s*(✓|✔|✗|✘)\s*(.*)$/u;
const EXIT_CODE = /(?:\bexit\s*(-?\d+)\)?|(?:→|->)\s*(-?\d+))/i;

export interface FleetMemberReportAcceptance {
  index: number;
  met: boolean;
  note: string | null;
}

export interface FleetMemberReportCheck {
  command: string;
  exitCode: number | null;
}

export interface FleetMemberReport {
  acceptance: FleetMemberReportAcceptance[];
  checks: FleetMemberReportCheck[];
  open: string | null;
}

/** The adapter's final message: result text for a finished turn, error text for a failed one. */
export function memberFinalMessage(summary: CliSummary | undefined, notificationType: string): string | null {
  const failed = notificationType === 'task_failed';
  const excerpt = (failed ? summary?.error : summary?.result) ?? summary?.result ?? summary?.error;
  const text = excerpt ? cliText(excerpt.text, 4000) : '';
  return text ? text : null;
}

function clip(value: string, max: number): string {
  return Array.from(value.trim()).slice(0, max).join('');
}

/** Everything after `label:` on its own line, up to the next known label or the end. */
function section(text: string, label: string, next: readonly string[]): string | null {
  const pattern = new RegExp(`(?:^|\\n)\\s*${label}\\s*[:：]\\s*([\\s\\S]*?)(?=\\n\\s*(?:${next.join('|')})\\s*[:：]|$)`, 'i');
  const match = pattern.exec(text);
  return match?.[1]?.trim() ?? null;
}

function parseAcceptance(text: string): FleetMemberReportAcceptance[] {
  const line = section(text, 'Acceptance', ['Checks', 'Open']);
  if (!line) return [];
  const entries: FleetMemberReportAcceptance[] = [];
  // Items are comma separated; a note keeps the rest of its own item only, so one
  // criterion can never swallow the next one.
  for (const raw of line.split(/[,;\n]+/)) {
    const match = ITEM.exec(raw.trim());
    if (!match) continue;
    const index = Number(match[1]);
    if (!Number.isInteger(index) || index < 1 || entries.some(entry => entry.index === index)) continue;
    const note = (match[3] ?? '').replace(/^[\s:—-]+/, '').trim();
    entries.push({ index, met: match[2] === '✓' || match[2] === '✔', note: note ? clip(note, MAX_NOTE) : null });
    if (entries.length >= MAX_ENTRIES) break;
  }
  return entries.sort((left, right) => left.index - right.index);
}

function parseChecks(text: string): FleetMemberReportCheck[] {
  const block = section(text, 'Checks', ['Open', 'Acceptance']);
  if (!block) return [];
  const checks: FleetMemberReportCheck[] = [];
  for (const rawLine of block.split(/[\n,]+/)) {
    const line = rawLine.trim().replace(/^[-*\d.)\s]+/, '');
    if (!line) continue;
    const codeMatch = EXIT_CODE.exec(line);
    const command = clip(line.replace(EXIT_CODE, '').replace(/[\s,;:—>-]+$/, ''), MAX_COMMAND);
    if (!command) continue;
    const code = codeMatch ? Number(codeMatch[1] ?? codeMatch[2]) : null;
    checks.push({ command, exitCode: Number.isFinite(code as number) ? (code as number) : null });
    if (checks.length >= MAX_ENTRIES) break;
  }
  return checks;
}

function parseOpen(text: string): string | null {
  const block = section(text, 'Open', ['Acceptance', 'Checks']);
  if (!block) return null;
  const first = block.split(/\n/)[0]?.trim() ?? '';
  if (!first || /^(none|nothing|n\/a|-)$/i.test(first)) return null;
  return clip(first, MAX_OPEN);
}

/**
 * Parse the brief's report shape out of a final message. Returns null when no
 * part of it is recognisable, so callers can store "no report" instead of an
 * empty object that would look like a report of nothing.
 */
export function parseMemberReport(text: string | null): FleetMemberReport | null {
  if (!text) return null;
  const acceptance = parseAcceptance(text);
  const checks = parseChecks(text);
  const open = parseOpen(text);
  if (!acceptance.length && !checks.length && !open) return null;
  return { acceptance, checks, open };
}

/** Compact projection for model context and diagnostics. */
export function summarizeReport(report: FleetMemberReport | null): { acceptance: string; failedChecks: number; open: boolean } | null {
  if (!report) return null;
  const total = report.acceptance.length;
  const met = report.acceptance.filter(entry => entry.met).length;
  return {
    acceptance: total ? `${met}/${total}` : 'none',
    failedChecks: report.checks.filter(check => check.exitCode !== null && check.exitCode !== 0).length,
    open: report.open !== null
  };
}