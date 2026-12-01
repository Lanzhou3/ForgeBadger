import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { memberFinalMessage, parseMemberReport, summarizeReport } from '../src/services/fleet/fleet-report.js';
import type { CliSummary } from '../src/services/notifications/cli-observation.js';

/**
 * Structured member report (docs/2026-11-30-fleet-hardening-plan.md Phase 4).
 *
 * The brief asks for three lines; this parser lifts them out of the adapter's
 * (already redacted, bounded) final message. It is untrusted data: the tests pin
 * that it never invents facts, never throws on garbage, and stays null when the
 * member did not follow the shape.
 */

const summary = (text: string): CliSummary => ({
  version: 1, runtimeEpoch: 'e', identityQuality: 'exact_turn', state: 'stopped', observedAt: 1,
  result: { text }
} as CliSummary);

describe('member report', () => {
  it('reads the three sections the brief asks for', () => {
    const report = parseMemberReport([
      'Implemented the parser.',
      'Acceptance: 1 ✓, 2 ✗ flaky in CI, 3 ✓',
      'Checks: pnpm test → 0, pnpm lint -> 1',
      'Open: migrations need a review'
    ].join('\n'));
    assert.ok(report);
    assert.deepEqual(report!.acceptance.map(entry => [entry.index, entry.met, entry.note]),
      [[1, true, null], [2, false, 'flaky in CI'], [3, true, null]]);
    assert.deepEqual(report!.checks, [
      { command: 'pnpm test', exitCode: 0 },
      { command: 'pnpm lint', exitCode: 1 }
    ]);
    assert.equal(report!.open, 'migrations need a review');
  });

  it('treats "none" as no open items and tolerates a missing section', () => {
    const report = parseMemberReport('Acceptance: 1 ✓\nChecks: true → 0\nOpen: none');
    assert.deepEqual([report!.acceptance.length, report!.checks.length, report!.open], [1, 1, null]);
    const partial = parseMemberReport('Acceptance: 1 ✗ the API does not exist yet');
    assert.deepEqual([partial!.acceptance[0]!.met, partial!.acceptance[0]!.note, partial!.checks, partial!.open],
      [false, 'the API does not exist yet', [], null]);
  });

  it('returns null rather than an empty report when the shape is absent', () => {
    assert.equal(parseMemberReport(null), null);
    assert.equal(parseMemberReport(''), null);
    assert.equal(parseMemberReport('I fixed the bug and everything works.'), null);
    // A checks block with no usable line is still nothing to report.
    assert.equal(parseMemberReport('Checks:\n- \n  \nOpen: -'), null);
  });

  it('does not invent exit codes and bounds what it keeps', () => {
    const report = parseMemberReport('Acceptance: 1 ✓ 2 ✗ because reasons\nChecks: pnpm build\nOpen: ' + 'x'.repeat(900));
    assert.deepEqual(report!.checks, [{ command: 'pnpm build', exitCode: null }], 'no code means unknown, not zero');
    assert.equal(Array.from(report!.open!).length, 500, 'open is clipped');
    // Duplicate indices collapse to the first claim and are ordered.
    const dupes = parseMemberReport('Acceptance: 2 ✓, 1 ✗ no');
    assert.deepEqual(dupes!.acceptance.map(entry => entry.index), [1, 2]);
  });

  it('summarises for the model without passing anything', () => {
    const report = parseMemberReport('Acceptance: 1 ✓, 2 ✗\nChecks: a → 0, b → 2\nOpen: something');
    assert.deepEqual(summarizeReport(report), { acceptance: '1/2', failedChecks: 1, open: true });
    assert.equal(summarizeReport(null), null);
  });

  it('prefers the error text of a failed turn and falls back to the result', () => {
    const failed: CliSummary = { ...summary('from result'), error: { text: 'from error' } } as CliSummary;
    assert.equal(memberFinalMessage(failed, 'task_failed'), 'from error');
    assert.equal(memberFinalMessage(failed, 'task_completed'), 'from result');
    assert.equal(memberFinalMessage(undefined, 'task_completed'), null);
  });
});