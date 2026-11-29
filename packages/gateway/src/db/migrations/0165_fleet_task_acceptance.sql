-- Fleet task acceptance criteria: the contract a task is dispatched against.
-- JSON array of 1-10 short criteria; NULL means none yet. goal_dispatch_task and
-- goal_delegate refuse a task without them; the brief and the reviewer read them.
ALTER TABLE fleet_tasks ADD COLUMN acceptance_json text;
