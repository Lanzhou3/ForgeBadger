-- Per-user attention inbox triage state (P0-3 Snooze/Dismiss).
CREATE TABLE attention_triage (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_key text NOT NULL,
  state text NOT NULL CHECK(state IN ('snoozed','dismissed')),
  snooze_until integer,
  updated_at integer NOT NULL,
  PRIMARY KEY(user_id, item_key)
);
--> statement-breakpoint
CREATE INDEX idx_attention_triage_user_state ON attention_triage(user_id, state, snooze_until);
