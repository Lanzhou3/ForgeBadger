-- Verification receipts bound to the task contract (docs/2026-11-30-fleet-hardening-plan.md Phase 1).
--
-- A green check only proves something about the artifact it ran against. Until now
-- the receipt was (verified_at, verify_exit_code) and nothing tied it to the task
-- contract or the tree: editing the acceptance criteria (the one contract field a
-- lead or owner can change after creation) left an old green standing.
--
-- task_digest is sha256 over the semantic contract (description, details,
-- verify_command, file_scope, acceptance) at verification time; verified_commit is
-- the HEAD of the tree the command ran in. `passes` requires both to still match.
-- Rows verified before this migration carry no digest and must be verified again.

ALTER TABLE fleet_tasks ADD COLUMN task_digest text;
--> statement-breakpoint
ALTER TABLE fleet_tasks ADD COLUMN verified_commit text;