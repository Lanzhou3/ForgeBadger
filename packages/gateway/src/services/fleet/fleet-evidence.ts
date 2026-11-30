import { createHash } from 'node:crypto';
import type { FleetTaskRow } from './fleet-store.js';

/**
 * Verification receipt identity (docs/2026-11-30-fleet-hardening-plan.md Phase 1).
 *
 * A green check only proves something about the artifact it ran against. The
 * receipt therefore carries the *semantic contract* it was produced for
 * (`task_digest`) and the tree it ran in (`verified_commit`), and `passes`
 * requires the digest to still match. Acceptance criteria are the one contract
 * field a lead or owner can change after creation, so without this an old green
 * would survive a redefinition of "done".
 *
 * External evidence for keeping the two together: ClawShiftBench (2611.35510)
 * shows checked outcomes change when the execution contract changes, and
 * RegHarness (2611.33739) treats step-level governance as verifier + audit over
 * the same committed artifact.
 */

export interface TaskContractFields {
  description: string;
  details: string | null;
  verify_command: string | null;
  file_scope_json: string | null;
  acceptance_json: string | null;
}

/** sha256 over the fields that decide whether work is done. Order is part of the format. */
export function fleetTaskDigest(task: TaskContractFields): string {
  return createHash('sha256').update(JSON.stringify({
    description: task.description,
    details: task.details,
    verifyCommand: task.verify_command,
    fileScope: task.file_scope_json,
    acceptance: task.acceptance_json
  })).digest('hex');
}

/** True when the stored receipt was produced against exactly this contract. */
export function receiptCoversContract(task: Pick<FleetTaskRow, 'verified_at' | 'task_digest'> & TaskContractFields): boolean {
  return task.verified_at !== null && task.task_digest !== null && task.task_digest === fleetTaskDigest(task);
}