-- Copilot conversation inbox and self-set follow-ups (always-on primitives for
-- plain conversations; fleets keep their own fleet_events / fleet_timers).
-- Both tables are tenant scoped by user_id and cascade with the conversation.
--
-- copilot_events  wake-up reasons for one conversation, deduplicated per
--                 conversation. A worker admits one `reactive` run per batch:
--                 pending -> claimed (run_id) -> done | pending again
--                 (attempt_count+1) | failed (attempt cap).
-- copilot_timers  one-shot follow-ups a Copilot run sets for its own
--                 conversation; a due timer turns `fired` and enqueues a
--                 `timer_due` event in the same transaction.

CREATE TABLE copilot_events (
 id text PRIMARY KEY NOT NULL,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 conversation_id text NOT NULL,
 kind text NOT NULL,
 dedupe_key text NOT NULL,
 payload_json text NOT NULL DEFAULT '{}',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','done','failed')),
 run_id text,
 attempt_count integer NOT NULL DEFAULT 0,
 created_at integer NOT NULL,
 claimed_at integer,
 processed_at integer,
 FOREIGN KEY(user_id,conversation_id) REFERENCES copilot_conversations(user_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_copilot_events_dedupe ON copilot_events(user_id,conversation_id,dedupe_key);
--> statement-breakpoint
CREATE INDEX idx_copilot_events_status ON copilot_events(user_id,status,conversation_id,created_at);
--> statement-breakpoint
CREATE INDEX idx_copilot_events_run ON copilot_events(user_id,run_id) WHERE run_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE copilot_timers (
 id text PRIMARY KEY NOT NULL,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 conversation_id text NOT NULL,
 due_at integer NOT NULL,
 note text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','fired','cancelled')),
 created_by_run_id text,
 created_at integer NOT NULL,
 fired_at integer,
 FOREIGN KEY(user_id,conversation_id) REFERENCES copilot_conversations(user_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX idx_copilot_timers_due ON copilot_timers(status,due_at);
--> statement-breakpoint
CREATE INDEX idx_copilot_timers_conversation ON copilot_timers(user_id,conversation_id,status);
