-- Goals were merged into fleets (2026-11-27): the long-running Copilot mode is
-- a project fleet only. Goal data is dropped, not migrated (owner decision).
--
-- Active runs that still belong to a goal (and their delegate sub-runs, which
-- carry the goal id on the run row) are stopped first, and their open
-- approvals expire, so no conversation stays blocked on a run that can no
-- longer resolve its scope. copilot_runs.goal_id stays: it now holds fleet ids.
UPDATE `copilot_pending_actions` SET `status` = 'expired', `updated_at` = CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE `status` = 'pending' AND `run_id` IN (
  SELECT r.`id` FROM `copilot_runs` r JOIN `copilot_goals` g ON g.`user_id` = r.`user_id` AND g.`id` = r.`goal_id`
  WHERE r.`status` IN ('pending','running','awaiting_approval'));
--> statement-breakpoint
UPDATE `copilot_runs` SET `status` = 'stopped', `stop_reason` = 'goal_removed', `execution_phase` = 'finished',
  `lease_owner` = NULL, `lease_expires_at` = NULL, `fence` = `fence` + 1, `revision` = `revision` + 1,
  `completed_at` = CAST(strftime('%s','now') AS INTEGER) * 1000, `updated_at` = CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE `status` IN ('pending','running','awaiting_approval') AND EXISTS (
  SELECT 1 FROM `copilot_goals` g WHERE g.`user_id` = `copilot_runs`.`user_id` AND g.`id` = `copilot_runs`.`goal_id`);
--> statement-breakpoint
DROP TABLE IF EXISTS `copilot_goal_journal`;
--> statement-breakpoint
DROP TABLE IF EXISTS `copilot_goal_tasks`;
--> statement-breakpoint
DROP TABLE IF EXISTS `copilot_goals`;
