-- Copilot project memory and run handoffs (2026-11-28).
--
-- copilot_project_memory: one Copilot-owned memory document per project,
-- stored as revisions (the highest revision is current). Copilot writes it
-- with update_project_memory, the owner edits or restores it from the Web.
-- copilot_handoffs: the structured end-of-run handoff (done / evidence /
-- next / blockers), one per run, read back by later runs on the project.
--
-- The fleet memo (fleet_notes scope 'fleet') is merged into the project
-- memory: each one becomes revision 1 of its project's document, then the
-- fleet-scope notes are deleted. Task and member notes are unchanged.
CREATE TABLE copilot_project_memory (
 id text PRIMARY KEY NOT NULL,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 project_id text NOT NULL,
 revision integer NOT NULL,
 content text NOT NULL,
 author text NOT NULL CHECK(author IN ('copilot','owner')),
 reason text,
 run_id text,
 created_at integer NOT NULL,
 FOREIGN KEY(user_id,project_id) REFERENCES projects(user_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_copilot_project_memory_revision ON copilot_project_memory(user_id,project_id,revision);
--> statement-breakpoint
CREATE TABLE copilot_handoffs (
 id text PRIMARY KEY NOT NULL,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 project_id text NOT NULL,
 conversation_id text NOT NULL,
 run_id text NOT NULL,
 done text NOT NULL,
 evidence_json text NOT NULL DEFAULT '[]',
 next_json text NOT NULL DEFAULT '[]',
 blockers_json text NOT NULL DEFAULT '[]',
 created_at integer NOT NULL,
 FOREIGN KEY(user_id,project_id) REFERENCES projects(user_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_copilot_handoffs_run ON copilot_handoffs(user_id,run_id);
--> statement-breakpoint
CREATE INDEX idx_copilot_handoffs_project ON copilot_handoffs(user_id,project_id,created_at);
--> statement-breakpoint
INSERT INTO copilot_project_memory(id,user_id,project_id,revision,content,author,reason,run_id,created_at)
SELECT lower(hex(randomblob(16))), n.user_id, f.project_id, 1, n.body, 'copilot', 'Merged from the fleet memo', NULL, n.updated_at
FROM fleet_notes n JOIN fleets f ON f.user_id = n.user_id AND f.id = n.fleet_id
WHERE n.scope = 'fleet';
--> statement-breakpoint
DELETE FROM fleet_notes WHERE scope = 'fleet';
