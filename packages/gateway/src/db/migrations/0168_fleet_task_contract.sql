-- Fleet task contract, DAG, attempt budget and the real `blocked` status
-- (docs/2026-11-30-fleet-hardening-plan.md Phase 4).
--
-- SQLite cannot ALTER a CHECK constraint, and `status` carries one from 0154. So
-- this migration rebuilds the table once and adds every column this phase needs
-- together, instead of two rebuilds later.
--
-- New:
--   depends_on_json  task ids of the same fleet that must pass (or be cancelled) first
--   attempts         CLI dispatches used so far (incremented on dispatch)
--   max_attempts     per-task budget, 1-10, default 3
--   report_json      structured member report of the last settled turn (untrusted data)
--   blocked_reason   why the platform put the task in `blocked`: 'dependency' | 'attempts'
--
-- `blocked` is platform-owned: the lead cannot set it, and the sweep clears it back
-- to `pending` when the reason disappears. No table holds a foreign key to
-- fleet_tasks (fleet_events/fleet_timers/fleet_journal keep plain task ids), so the
-- rebuild cannot orphan rows; the three existing indexes are recreated exactly and
-- a partial index on `blocked` rows is added for the sweep.

CREATE TABLE fleet_tasks_rebuild (
 id text PRIMARY KEY NOT NULL,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 fleet_id text NOT NULL,
 seq integer NOT NULL,
 description text NOT NULL,
 details text,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','in_progress','passes','failed','cancelled','blocked')),
 evidence text,
 verify_command text,
 verified_at integer,
 verify_exit_code integer,
 dispatched_session_id text,
 dispatch_status text CHECK(dispatch_status IS NULL OR dispatch_status IN ('running','completed','failed','ended')),
 dispatch_updated_at integer,
 member_id text,
 file_scope_json text,
 hold_question text,
 hold_asked_at integer,
 work_item_id text,
 created_by text NOT NULL DEFAULT 'lead' CHECK(created_by IN ('owner','lead')),
 created_at integer NOT NULL,
 updated_at integer NOT NULL,
 acceptance_json text,
 task_digest text,
 verified_commit text,
 depends_on_json text NOT NULL DEFAULT '[]',
 attempts integer NOT NULL DEFAULT 0,
 max_attempts integer NOT NULL DEFAULT 3,
 report_json text,
 blocked_reason text CHECK(blocked_reason IS NULL OR blocked_reason IN ('dependency','attempts')),
 FOREIGN KEY(user_id,fleet_id) REFERENCES fleets(user_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO fleet_tasks_rebuild (
 id,user_id,fleet_id,seq,description,details,status,evidence,verify_command,verified_at,verify_exit_code,dispatched_session_id,
 dispatch_status,dispatch_updated_at,member_id,file_scope_json,hold_question,hold_asked_at,work_item_id,created_by,created_at,updated_at,
 acceptance_json,task_digest,verified_commit,depends_on_json,attempts,max_attempts,report_json,blocked_reason)
SELECT
 id,user_id,fleet_id,seq,description,details,status,evidence,verify_command,verified_at,verify_exit_code,dispatched_session_id,
 dispatch_status,dispatch_updated_at,member_id,file_scope_json,hold_question,hold_asked_at,work_item_id,created_by,created_at,updated_at,
 acceptance_json,task_digest,verified_commit,'[]',0,3,NULL,NULL
FROM fleet_tasks;
--> statement-breakpoint
DROP TABLE fleet_tasks;
--> statement-breakpoint
ALTER TABLE fleet_tasks_rebuild RENAME TO fleet_tasks;
--> statement-breakpoint
CREATE UNIQUE INDEX idx_fleet_tasks_seq ON fleet_tasks(user_id,fleet_id,seq);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_fleet_tasks_work_item ON fleet_tasks(user_id,fleet_id,work_item_id) WHERE work_item_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX idx_fleet_tasks_session ON fleet_tasks(user_id,dispatched_session_id) WHERE dispatched_session_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX idx_fleet_tasks_blocked ON fleet_tasks(user_id,fleet_id,status) WHERE status = 'blocked';