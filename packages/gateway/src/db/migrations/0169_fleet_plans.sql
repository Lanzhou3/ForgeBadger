-- Fleet plan: the execution recipe as a durable artifact
-- (docs/2026-11-30-fleet-hardening-plan.md Phase 5).
--
-- Until now the flagship re-decided the fan-out on every run: which open task to
-- start, with which member, in which order. That makes a fleet impossible to
-- compare or re-run, and it spends the most expensive model on the most mechanical
-- decision. The plan captures that decision once, as an editable document the owner
-- can read and change; the runner walks it from board state alone.
--
-- nodes_json: [{ taskId, memberId?, parallel? }] in plan order.
-- status: draft (authored, not running) | active (the worker's plan runner may dispatch) | paused.  -- One plan per fleet; version bumps on every write.

CREATE TABLE fleet_plans (
 id text PRIMARY KEY NOT NULL,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 fleet_id text NOT NULL,
 version integer NOT NULL DEFAULT 1,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','paused')),
 nodes_json text NOT NULL DEFAULT '[]',
 created_at integer NOT NULL,
 updated_at integer NOT NULL,
 UNIQUE(user_id,fleet_id),
 FOREIGN KEY(user_id,fleet_id) REFERENCES fleets(user_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX idx_fleet_plans_active ON fleet_plans(user_id,status) WHERE status = 'active';