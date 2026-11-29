-- Session-level isolated Git worktree metadata (P0-1 Worktree-First sessions).
ALTER TABLE sessions ADD COLUMN workspace_kind text NOT NULL DEFAULT 'project' CHECK(workspace_kind IN ('project','worktree'));
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN workspace_branch text;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN workspace_base_commit text;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN workspace_target_branch text;
