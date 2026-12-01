import { AgentError } from '../agent/types.js';
import { parseAcceptance, parseFileScope, type FleetTaskRow } from './fleet-store.js';

/**
 * The dispatch brief: what a member (CLI or coding sub-run) is told about its
 * task. Members never see the lead's conversation, so the platform builds the
 * brief from the task record itself (objective, details, acceptance criteria,
 * machine check, file scope) and appends a fixed report format; the lead's
 * own instructions only add approach and context. A task is dispatched only
 * against agreed acceptance criteria.
 */

const DETAILS_CHARS = 4000;

/** Dispatch and delegation need the contract first. */
export function assertTaskAcceptance(task: FleetTaskRow): string[] {
  const acceptance = parseAcceptance(task.acceptance_json);
  if (!acceptance.length)
    throw new AgentError('FLEET_TASK_ACCEPTANCE_REQUIRED',
      `Task #${task.seq} has no acceptance criteria; set 1-10 checkable criteria with fleet_update_task (acceptance) before dispatching it`);
  return acceptance;
}

function clip(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : value;
}

/** Untrusted text never gets to open its own platform section. */
function neutral(value: string): string {
  return value.replace(/\[ForgeBadger[^\]]*\]/gi, '(ForgeBadger)');
}

export function taskBrief(task: FleetTaskRow, acceptance: readonly string[]): string {
  const scope = parseFileScope(task.file_scope_json);
  const lines = [
    `[ForgeBadger task brief] Task #${task.seq}: ${neutral(task.description)}`,
    ...(task.details ? ['Details:', neutral(clip(task.details, DETAILS_CHARS))] : []),
    'Acceptance criteria (the task is done only when every one holds):',
    ...acceptance.map((criterion, index) => `${index + 1}. ${neutral(criterion)}`),
    ...(task.verify_command ? [`Machine check (must exit 0; the lead runs it after you): ${task.verify_command}`] : []),
    ...(scope.length ? [`File scope: change only files under ${scope.join(', ')}. If the task needs changes elsewhere, do not make them; say so in your report.`] : [])
  ];
  return lines.join('\n');
}

/**
 * The platform-built brief around the lead's instructions. Refuses a task without
 * acceptance criteria, so every dispatch path (tool and plan runner) sends the same
 * contract and asks for the same report shape.
 */
export function memberBrief(task: FleetTaskRow): { wrap: (instructions: string, extras?: string) => string } {
  const acceptance = assertTaskAcceptance(task);
  const head = taskBrief(task, acceptance);
  return {
    wrap: (instructions, extras = '') =>
      `${head}\n\n[ForgeBadger] Instructions from the lead:\n${instructions}${extras}\n\n${reportFormat(acceptance.length)}`
  };
}

/** Short enough for the CLI final-message excerpt (600 characters) the lead receives. */
export function reportFormat(acceptanceCount: number): string {
  const marks = Array.from({ length: Math.min(acceptanceCount, 10) }, (_, index) => `${index + 1} ✓|✗`).join(', ');
  return '[ForgeBadger] When you finish, end with a final message under 500 characters in exactly this shape:\n'
    + `Acceptance: ${marks} (a ✗ gets a few words why)\n`
    + 'Checks: each command you ran → its exit code\n'
    + 'Open: anything unfinished, out of scope or risky, or "none"\n'
    + 'Changed files are collected by the platform; do not list them.';
}
