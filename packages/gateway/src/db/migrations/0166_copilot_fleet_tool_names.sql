-- Copilot fleet tool names (2026-11-29): the goal_* execution tools are renamed
-- fleet_* now that Goals live only inside fleets. Persisted tool names follow,
-- so a pending or deferred approval, an in-flight run step, the transcript and
-- an owner's tool preference keep resolving to the same tool. The approval
-- guards for unsandboxed checks compare by name (fleet_run_checks), so a row
-- left on the old name would miss them. Digests cover only the input JSON.
-- goal_write_journal was removed (the platform writes the fleet journal); its
-- historical rows keep their name.
UPDATE `copilot_pending_actions` SET `tool` = CASE `tool`
  WHEN 'goal_add_tasks' THEN 'fleet_add_tasks'
  WHEN 'goal_update_task' THEN 'fleet_update_task'
  WHEN 'goal_file_read' THEN 'fleet_file_read'
  WHEN 'goal_file_write' THEN 'fleet_file_write'
  WHEN 'goal_file_edit' THEN 'fleet_file_edit'
  WHEN 'goal_run_checks' THEN 'fleet_run_checks'
  WHEN 'goal_delegate' THEN 'fleet_delegate'
  WHEN 'goal_dispatch_task' THEN 'fleet_dispatch_task'
  WHEN 'goal_integrate_task' THEN 'fleet_integrate_task'
  WHEN 'goal_review_task' THEN 'fleet_review_task'
  WHEN 'goal_get_review' THEN 'fleet_get_review'
  ELSE `tool` END
WHERE `tool` IN ('goal_add_tasks','goal_update_task','goal_file_read','goal_file_write','goal_file_edit','goal_run_checks','goal_delegate','goal_dispatch_task','goal_integrate_task','goal_review_task','goal_get_review');
--> statement-breakpoint
UPDATE `copilot_run_steps` SET `tool_name` = CASE `tool_name`
  WHEN 'goal_add_tasks' THEN 'fleet_add_tasks'
  WHEN 'goal_update_task' THEN 'fleet_update_task'
  WHEN 'goal_file_read' THEN 'fleet_file_read'
  WHEN 'goal_file_write' THEN 'fleet_file_write'
  WHEN 'goal_file_edit' THEN 'fleet_file_edit'
  WHEN 'goal_run_checks' THEN 'fleet_run_checks'
  WHEN 'goal_delegate' THEN 'fleet_delegate'
  WHEN 'goal_dispatch_task' THEN 'fleet_dispatch_task'
  WHEN 'goal_integrate_task' THEN 'fleet_integrate_task'
  WHEN 'goal_review_task' THEN 'fleet_review_task'
  WHEN 'goal_get_review' THEN 'fleet_get_review'
  ELSE `tool_name` END
WHERE `tool_name` IN ('goal_add_tasks','goal_update_task','goal_file_read','goal_file_write','goal_file_edit','goal_run_checks','goal_delegate','goal_dispatch_task','goal_integrate_task','goal_review_task','goal_get_review');
--> statement-breakpoint
UPDATE `copilot_messages` SET `tool_name` = CASE `tool_name`
  WHEN 'goal_add_tasks' THEN 'fleet_add_tasks'
  WHEN 'goal_update_task' THEN 'fleet_update_task'
  WHEN 'goal_file_read' THEN 'fleet_file_read'
  WHEN 'goal_file_write' THEN 'fleet_file_write'
  WHEN 'goal_file_edit' THEN 'fleet_file_edit'
  WHEN 'goal_run_checks' THEN 'fleet_run_checks'
  WHEN 'goal_delegate' THEN 'fleet_delegate'
  WHEN 'goal_dispatch_task' THEN 'fleet_dispatch_task'
  WHEN 'goal_integrate_task' THEN 'fleet_integrate_task'
  WHEN 'goal_review_task' THEN 'fleet_review_task'
  WHEN 'goal_get_review' THEN 'fleet_get_review'
  ELSE `tool_name` END
WHERE `tool_name` IN ('goal_add_tasks','goal_update_task','goal_file_read','goal_file_write','goal_file_edit','goal_run_checks','goal_delegate','goal_dispatch_task','goal_integrate_task','goal_review_task','goal_get_review');
--> statement-breakpoint
UPDATE `copilot_tool_preferences` SET `tool_name` = CASE `tool_name`
  WHEN 'goal_add_tasks' THEN 'fleet_add_tasks'
  WHEN 'goal_update_task' THEN 'fleet_update_task'
  WHEN 'goal_file_read' THEN 'fleet_file_read'
  WHEN 'goal_file_write' THEN 'fleet_file_write'
  WHEN 'goal_file_edit' THEN 'fleet_file_edit'
  WHEN 'goal_run_checks' THEN 'fleet_run_checks'
  WHEN 'goal_delegate' THEN 'fleet_delegate'
  WHEN 'goal_dispatch_task' THEN 'fleet_dispatch_task'
  WHEN 'goal_integrate_task' THEN 'fleet_integrate_task'
  WHEN 'goal_review_task' THEN 'fleet_review_task'
  WHEN 'goal_get_review' THEN 'fleet_get_review'
  ELSE `tool_name` END
WHERE `tool_name` IN ('goal_add_tasks','goal_update_task','goal_file_read','goal_file_write','goal_file_edit','goal_run_checks','goal_delegate','goal_dispatch_task','goal_integrate_task','goal_review_task','goal_get_review');
