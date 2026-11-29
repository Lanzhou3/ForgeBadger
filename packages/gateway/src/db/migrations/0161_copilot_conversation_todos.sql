-- Conversation-level Copilot todo list (update_todos): the live checklist a
-- plain conversation's runs keep and the chat shows above the composer.
-- JSON array of {title,status,note?}; NULL means no list.
ALTER TABLE copilot_conversations ADD COLUMN todos_json text;
--> statement-breakpoint
ALTER TABLE copilot_conversations ADD COLUMN todos_updated_at integer;
