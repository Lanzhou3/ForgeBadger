import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { projectManagerWorkItems } from "../src/db/schema.js";

function createTestDb(): Database {
  const db = new Database(":memory:");
  db.pragma("journal_mode = WAL");
  const drizzleDb = drizzle(db);
  const migrationsFolder = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/db/migrations"
  );
  migrate(drizzleDb, { migrationsFolder });
  return db;
}

function runMigrationTwice(db: Database): void {
  const drizzleDb = drizzle(db);
  const migrationsFolder = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/db/migrations"
  );
  migrate(drizzleDb, { migrationsFolder });
}

describe("db schema", () => {
  let db: Database;

  beforeEach(() => {
    db = createTestDb();
  });

  it("creates all expected tables after migration", () => {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle_%' ORDER BY name"
      )
      .all() as Array<{ name: string }>;
    const names = tables.map((t) => t.name);
    assert.deepEqual(names, [
      "api_keys",
      "attention_triage",
      "audit_logs",
      "auth_invites",
      "auth_sessions",
      "catalog_items",
      "catalog_sources",
      "channel_deliveries",
        "channel_identities",
      "channel_message_events",
      "channel_messages",
      "channel_pairings",
      "channel_route_sessions",
      "channel_routes",
      "claude_route_assignments",
      "cli_config_applied_providers",
      "cli_observation_runtimes",
      "cli_observations",
      "cli_skill_revisions",
      "collaboration_events",
      "collaboration_members",
      "collaboration_projects",
      "collaboration_tasks",
      "companion_commands",
      "companion_devices",
      "companion_host",
      "companion_outbox",
      "companion_pairings",
      "copilot_automation_runs",
      "copilot_automation_suggestions",
      "copilot_automations",
      "copilot_connections",
      "copilot_conversations",
      "copilot_development_events",
      "copilot_development_tasks",
      "copilot_events",
      "copilot_followups",
      "copilot_handoffs",
      "copilot_machine_roots",
      "copilot_memory",
      "copilot_memory_fts",
      "copilot_memory_fts_config",
      "copilot_memory_fts_content",
      "copilot_memory_fts_data",
      "copilot_memory_fts_docsize",
      "copilot_memory_fts_idx",
      "copilot_memory_search_index",
      "copilot_messages",
      "copilot_operation_log",
      "copilot_pending_actions",
      "copilot_plan_confirmations",
      "copilot_project_memory",
      "copilot_research_jobs",
      "copilot_run_steps",
      "copilot_run_trace",
      "copilot_runs",
      "copilot_skill_heads",
      "copilot_skill_revisions",
      "copilot_timers",
      "copilot_tool_artifacts",
      "copilot_tool_preferences",
      "delivery_operations",
      "delivery_pull_requests",
      "delivery_reviews",
      "delivery_runs",
      "delivery_verifications",
      "feishu_card_actions",
      "feishu_channel_accounts",
      "feishu_channel_inbox",
      "feishu_channel_logical_claims",
      "feishu_channel_outbox",
      "feishu_conversation_bindings",
      "feishu_notification_deliveries",
      "feishu_notification_groups",
      "feishu_notification_settings",
      "feishu_typing_reactions",
      "fleet_events",
      "fleet_journal",
      "fleet_notes",
      "fleet_plans",
      "fleet_tasks",
      "fleet_timers",
      "fleets",
      "hub_link_tasks",
      "hub_links",
      "hub_node_tokens",
      "hub_project_sync",
      "hub_projects",
      "hub_remote_credentials",
      "hub_submission_checks",
      "hub_task_confirmations",
      "hub_task_modules",
      "hub_task_submissions",
      "integration_feishu_configs",
      "integration_feishu_user_mappings",
      "integration_feishu_webhook_rate_windows",
      "integration_feishu_webhook_replay_entries",
      "integration_telegram_configs",
      "mcp_access_tokens",
      "model_cost_rates",
      "model_profiles",
      "model_provider_bindings",
      "model_provider_profiles",
      "notifications",
      "platform_action_intents",
      "platform_action_receipts",
      "portfolio_acceptance_decisions",
      "portfolio_action_intents",
      "portfolio_channel_actions",
      "portfolio_channel_allowed_conversations",
      "portfolio_channel_bindings",
      "portfolio_commands",
      "portfolio_completion_candidates",
      "portfolio_delivery_records",
      "portfolio_evidence",
      "portfolio_execution_authorizations",
      "portfolio_facts",
      "portfolio_feishu_command_intents",
      "portfolio_feishu_ingress_events",
      "portfolio_heartbeat_settings",
      "portfolio_intake_decisions",
      "portfolio_observation_probes",
      "portfolio_observation_profiles",
      "portfolio_operation_records",
      "portfolio_project_dossiers",
      "portfolio_projects",
      "portfolio_provider_accounts",
      "portfolio_reconciliation_runs",
      "portfolio_requests",
      "portfolio_risk_signals",
      "portfolio_session_assignments",
      "portfolio_task_attempts",
      "portfolio_task_packets",
      "portfolio_work_items",
      "portfolio_worker_signals",
      "portfolio_workflow_wakeups",
      "project_manager_acceptance_results",
      "project_manager_commands",
      "project_manager_goals",
      "project_manager_ledger_events",
      "project_manager_management",
      "project_manager_session_assignments",
      "project_manager_stages",
      "project_manager_task_attempts",
      "project_manager_wakeups",
      "project_manager_work_item_links",
      "project_manager_work_items",
      "project_skills",
      "project_task_artifact_links",
      "projects",
      "provider_credentials",
      "runtime_settings",
      "session_activities",
      "session_notification_prompts",
      "session_runtime_confirmations",
      "session_snapshots",
      "session_writer_leases",
      "sessions",
      "skills",
      "team_events",
      "team_invitations",
      "team_members",
      "team_offboarding_plans",
      "team_projects",
      "teams",
      "telegram_channel_accounts",
      "telegram_notification_deliveries",
      "telegram_notification_settings",
      "telegram_polling_cursors",
      "template_files",
      "template_git_sources",
      "templates",
      "token_usage_records",
      "usage_sync_cursors",
      "user_auth_epochs",
      "user_authority_epochs",
      "user_settings",
      "users"
    ]);
  });

  it("rejects duplicate emails due to unique constraint", () => {
    db.prepare(
      "INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)"
    ).run("u1", "alice", "alice@example.com", "hash", "user", "active");

    assert.throws(
      () => {
        db.prepare(
          "INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)"
        ).run("u2", "bob", "alice@example.com", "hash", "user", "active");
      },
      /UNIQUE constraint failed/
    );
  });

  it("rejects duplicate usernames due to unique constraint", () => {
    db.prepare(
      "INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)"
    ).run("u1", "alice", "alice@example.com", "hash", "user", "active");

    assert.throws(
      () => {
        db.prepare(
          "INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)"
        ).run("u2", "alice", "bob@example.com", "hash", "user", "active");
      },
      /UNIQUE constraint failed/
    );
  });

  it("treats a missing and empty provider base URL as the same identity", () => {
    db.prepare(
      "INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)"
    ).run("provider-user", "provider-user", "provider@example.com", "hash", "user", "active");
    const insert = db.prepare(`
      INSERT INTO model_provider_profiles (
        id, user_id, provider_key, name, base_url, auth_type, api_format,
        supported_adapters, default_headers, status
      ) VALUES (?, ?, ?, ?, ?, 'api_key', 'openai-compatible', '[]', '{}', 'active')
    `);
    insert.run("provider-1", "provider-user", "openai", "OpenAI", null);

    assert.throws(
      () => insert.run("provider-2", "provider-user", "openai", "OpenAI duplicate", ""),
      /UNIQUE constraint failed/u
    );
  });

  it("cascades user deletion to projects", () => {
    db.prepare(
      "INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)"
    ).run("u1", "alice", "alice@example.com", "hash", "user", "active");

    db.prepare(
      "INSERT INTO projects (id, user_id, name, path, ai_tool, status) VALUES (?, ?, ?, ?, ?, ?)"
    ).run("p1", "u1", "proj", "/tmp/proj", "claude", "active");

    const before = db.prepare("SELECT * FROM projects WHERE user_id = ?").all("u1") as unknown[];
    assert.equal(before.length, 1);

    db.prepare("DELETE FROM users WHERE id = ?").run("u1");

    const after = db.prepare("SELECT * FROM projects WHERE user_id = ?").all("u1") as unknown[];
    assert.equal(after.length, 0);
  });

  it("is idempotent when running migrations twice", () => {
    assert.doesNotThrow(() => runMigrationTwice(db));
  });

  it("uses the tenant time index for token usage range queries", () => {
    const plan = db
      .prepare(`
        EXPLAIN QUERY PLAN
        SELECT adapter, project_path, model_id, input_tokens, output_tokens
        FROM token_usage_records
        WHERE user_id = ? AND occurred_at >= ? AND occurred_at < ?
      `)
      .all("user-1", 0, 4_102_444_800) as Array<{ detail: string }>;

    assert.equal(
      plan.some((row) => row.detail.includes("idx_token_usage_user_occurred") && row.detail.includes("occurred_at>?")),
      true,
      `expected token usage time range index, got: ${plan.map((row) => row.detail).join(" | ")}`
    );
  });

  it("uses ordered indexes for project-manager work item lists", () => {
    const allPlan = db.prepare(`
      EXPLAIN QUERY PLAN
      SELECT * FROM project_manager_work_items
      WHERE user_id = ? AND project_id = ?
      ORDER BY updated_at DESC, title ASC
      LIMIT 100
    `).all("user-1", "project-1") as Array<{ detail: string }>;
    const statusPlan = db.prepare(`
      EXPLAIN QUERY PLAN
      SELECT * FROM project_manager_work_items
      WHERE user_id = ? AND project_id = ? AND status = ?
      ORDER BY updated_at DESC, title ASC
      LIMIT 100
    `).all("user-1", "project-1", "todo") as Array<{ detail: string }>;

    assert.equal(allPlan.some((row) => row.detail.includes("idx_project_manager_work_items_updated")), true);
    assert.equal(statusPlan.some((row) => row.detail.includes("idx_project_manager_work_items_status_updated")), true);
    assert.equal([...allPlan, ...statusPlan].some((row) => row.detail.includes("TEMP B-TREE")), false);
  });

  it("declares only the composite tenant project foreign key for project-manager work items", () => {
    const projectForeignKeys = getTableConfig(projectManagerWorkItems).foreignKeys
      .map((foreignKey) => foreignKey.reference())
      .filter((reference) => reference.columns.some((column) => column.name === "project_id"));

    assert.deepEqual(
      projectForeignKeys.map((reference) => ({
        columns: reference.columns.map((column) => column.name),
        foreignColumns: reference.foreignColumns.map((column) => column.name)
      })),
      [{
        columns: ["user_id", "project_id"],
        foreignColumns: ["user_id", "id"]
      }]
    );
  });

  it("uses tenant-ordered indexes for audit log lists", () => {
    const listPlan = db.prepare(`
      EXPLAIN QUERY PLAN
      SELECT * FROM audit_logs
      WHERE user_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 50
    `).all("user-1") as Array<{ detail: string }>;
    const resourcePlan = db.prepare(`
      EXPLAIN QUERY PLAN
      SELECT * FROM audit_logs
      WHERE user_id = ? AND resource_type = ? AND resource_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 50
    `).all("user-1", "template_version", "template-1") as Array<{ detail: string }>;

    assert.equal(listPlan.some((row) => row.detail.includes("idx_audit_logs_user_created")), true);
    assert.equal(resourcePlan.some((row) => row.detail.includes("idx_audit_logs_user_resource_created")), true);
    assert.equal([...listPlan, ...resourcePlan].some((row) => row.detail.includes("TEMP B-TREE")), false);
  });

  it("uses lifecycle indexes for auth session listing and cleanup", () => {
    const listPlan = db.prepare(`
      EXPLAIN QUERY PLAN
      SELECT * FROM auth_sessions
      WHERE user_id = ?
      ORDER BY last_seen_at DESC
    `).all("user-1") as Array<{ detail: string }>;
    const cleanupPlan = db.prepare(`
      EXPLAIN QUERY PLAN
      DELETE FROM auth_sessions
      WHERE expires_at < ?
    `).all(0) as Array<{ detail: string }>;

    assert.equal(listPlan.some((row) => row.detail.includes("idx_auth_sessions_user_last_seen")), true);
    assert.equal(cleanupPlan.some((row) => row.detail.includes("idx_auth_sessions_expires")), true);
    assert.equal(listPlan.some((row) => row.detail.includes("TEMP B-TREE")), false);
  });

  it("uses a tenant status index for dashboard session counts", () => {
    const plan = db.prepare(`
      EXPLAIN QUERY PLAN
      SELECT COUNT(*) FROM sessions
      WHERE user_id = ? AND status = 'running'
    `).all("user-1") as Array<{ detail: string }>;

    assert.equal(
      plan.some((row) => row.detail.includes("idx_sessions_user_status") && row.detail.includes("status=?")),
      true,
      `expected tenant session status index, got: ${plan.map((row) => row.detail).join(" | ")}`
    );
  });

  it("creates project-manager ledger tables with tenant and project indexes", () => {
    const expectedTables = [
      "project_manager_goals",
      "project_manager_work_items",
      "project_manager_stages",
      "project_manager_work_item_links",
      "project_manager_ledger_events"
    ];

    for (const tableName of expectedTables) {
      const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
      const names = columns.map((column) => column.name);
      assert.equal(names.includes("user_id"), true, `${tableName} must include user_id`);
      assert.equal(names.includes("project_id"), true, `${tableName} must include project_id`);
    }

    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_project_manager_%' ORDER BY name")
      .all() as Array<{ name: string }>;

    assert.deepEqual(indexes.map((index) => index.name), [
      "idx_project_manager_acceptance_attempt",
      "idx_project_manager_commands_attempt_created",
      "idx_project_manager_commands_idempotency",
      "idx_project_manager_goals_user_project",
      "idx_project_manager_ledger_events_created",
      "idx_project_manager_ledger_events_type",
      "idx_project_manager_ledger_events_user_project",
      "idx_project_manager_session_assignments_attempt",
      "idx_project_manager_session_assignments_project_active",
      "idx_project_manager_session_assignments_session_active",
      "idx_project_manager_stages_user_project",
      "idx_project_manager_task_attempts_user_active",
      "idx_project_manager_task_attempts_work_item_number",
      "idx_project_manager_wakeups_attempt_due",
      "idx_project_manager_wakeups_pending",
      "idx_project_manager_work_item_links_blocked",
      "idx_project_manager_work_item_links_pair",
      "idx_project_manager_work_items_stage",
      "idx_project_manager_work_items_status_updated",
      "idx_project_manager_work_items_updated",
      "idx_project_manager_work_items_user_project_id"
    ]);
  });

  it("rejects a project-manager work item owned by a different project tenant", () => {
    db.pragma("foreign_keys = ON");
    const insertUser = db.prepare(
      "INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, 'user', 'active')"
    );
    insertUser.run("tenant-a", "tenant-a", "tenant-a@example.com", "hash");
    insertUser.run("tenant-b", "tenant-b", "tenant-b@example.com", "hash");
    db.prepare(
      "INSERT INTO projects (id, user_id, name, path, ai_tool, status) VALUES (?, ?, ?, ?, 'claude', 'active')"
    ).run("project-b", "tenant-b", "Tenant B", "/tmp/tenant-b");

    assert.throws(
      () => db.prepare(`
        INSERT INTO project_manager_work_items (
          id, user_id, project_id, title, status, priority,
          acceptance_criteria_json, evidence_refs_json, details_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'todo', 0, '[]', '[]', '{}', 1, 1)
      `).run("cross-tenant-item", "tenant-a", "project-b", "Must fail"),
      /FOREIGN KEY constraint failed/u
    );
  });

  it("rejects cross-tenant parents for session history and token usage", () => {
    db.pragma("foreign_keys = ON");
    const insertUser = db.prepare(
      "INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, 'user', 'active')"
    );
    insertUser.run("history-a", "history-a", "history-a@example.com", "hash");
    insertUser.run("history-b", "history-b", "history-b@example.com", "hash");
    db.prepare(
      "INSERT INTO projects (id, user_id, name, path, ai_tool, status) VALUES (?, ?, ?, ?, 'claude', 'active')"
    ).run("history-project-b", "history-b", "History B", "/tmp/history-b");
    db.prepare(`
      INSERT INTO sessions (
        id, user_id, project_id, name, ai_tool, status, attach_token,
        working_dir, credential_mode, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'claude', 'idle', '', ?, 'host_environment', 1, 1)
    `).run("history-session-b", "history-b", "history-project-b", "History B", "/tmp/history-b");

    assert.throws(
      () => db.prepare(`
        INSERT INTO session_activities (
          id, user_id, session_id, project_id, type, status, message, created_at
        ) VALUES (?, ?, ?, ?, 'session_started', 'info', 'must fail', 1)
      `).run("cross-activity", "history-a", "history-session-b", "history-project-b"),
      /tenant mismatch/u
    );
    assert.throws(
      () => db.prepare(`
        INSERT INTO session_snapshots (
          id, user_id, session_id, project_id, created_at
        ) VALUES (?, ?, ?, ?, 1)
      `).run("cross-snapshot", "history-a", "history-session-b", "history-project-b"),
      /tenant mismatch/u
    );
    assert.throws(
      () => db.prepare(`
        INSERT INTO token_usage_records (
          id, user_id, adapter, project_id, request_id, occurred_at, source_file
        ) VALUES (?, ?, 'claude', ?, 'cross-request', 1, 'source')
      `).run("cross-usage", "history-a", "history-project-b"),
      /tenant mismatch/u
    );

    db.prepare(`
      INSERT INTO session_activities (
        id, user_id, session_id, project_id, type, status, message, created_at
      ) VALUES ('owned-activity', 'history-b', 'history-session-b', 'history-project-b',
        'session_started', 'info', 'owned', 1)
    `).run();
    db.prepare(`
      INSERT INTO session_snapshots (
        id, user_id, session_id, project_id, created_at
      ) VALUES ('owned-snapshot', 'history-b', 'history-session-b', 'history-project-b', 1)
    `).run();
    db.prepare(`
      INSERT INTO token_usage_records (
        id, user_id, adapter, project_id, request_id, occurred_at, source_file
      ) VALUES ('owned-usage', 'history-b', 'claude', 'history-project-b', 'owned-request', 1, 'source')
    `).run();

    assert.throws(
      () => db.prepare("UPDATE session_activities SET user_id = 'history-a' WHERE id = 'owned-activity'").run(),
      /tenant mismatch/u
    );
    assert.throws(
      () => db.prepare("UPDATE session_snapshots SET user_id = 'history-a' WHERE id = 'owned-snapshot'").run(),
      /tenant mismatch/u
    );
    assert.throws(
      () => db.prepare("UPDATE token_usage_records SET user_id = 'history-a' WHERE id = 'owned-usage'").run(),
      /tenant mismatch/u
    );

    db.prepare("DELETE FROM projects WHERE id = 'history-project-b'").run();
    const activity = db.prepare(
      "SELECT session_id AS sessionId, project_id AS projectId FROM session_activities WHERE id = 'owned-activity'"
    ).get() as { sessionId: string | null; projectId: string | null };
    const snapshot = db.prepare(
      "SELECT session_id AS sessionId, project_id AS projectId FROM session_snapshots WHERE id = 'owned-snapshot'"
    ).get() as { sessionId: string | null; projectId: string | null };
    const usage = db.prepare(
      "SELECT project_id AS projectId FROM token_usage_records WHERE id = 'owned-usage'"
    ).get() as { projectId: string | null };
    assert.deepEqual(activity, { sessionId: null, projectId: null });
    assert.deepEqual(snapshot, { sessionId: null, projectId: null });
    assert.deepEqual(usage, { projectId: null });
  });

  it("creates tenant-scoped execution ledger tables and enforces active/idempotent slots", () => {
    const executionTables = [
      "project_manager_task_attempts",
      "project_manager_session_assignments",
      "project_manager_commands",
      "project_manager_acceptance_results",
      "project_manager_wakeups"
    ];
    for (const tableName of executionTables) {
      const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
      assert.equal(columns.some((column) => column.name === "user_id"), true, `${tableName} must include user_id`);
      assert.equal(columns.some((column) => column.name === "project_id"), true, `${tableName} must include project_id`);
    }

    db.prepare(
      "INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)"
    ).run("pm-user", "pm-user", "pm-user@example.com", "hash", "user", "active");
    db.prepare(
      "INSERT INTO projects (id, user_id, name, path, ai_tool, status) VALUES (?, ?, ?, ?, ?, ?)"
    ).run("pm-project", "pm-user", "PM", "/tmp/pm", "claude", "active");
    db.prepare(`
      INSERT INTO project_manager_work_items (
        id, user_id, project_id, title, status, priority,
        acceptance_criteria_json, evidence_refs_json, details_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("pm-work-1", "pm-user", "pm-project", "First", "todo", 0, "[]", "[]", "{}", 1, 1);
    db.prepare(`
      INSERT INTO project_manager_work_items (
        id, user_id, project_id, title, status, priority,
        acceptance_criteria_json, evidence_refs_json, details_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("pm-work-2", "pm-user", "pm-project", "Second", "todo", 0, "[]", "[]", "{}", 1, 1);

    const insertAttempt = db.prepare(`
      INSERT INTO project_manager_task_attempts (
        id, user_id, project_id, work_item_id, attempt_number,
        desired_state, observed_state, input_version, input_digest, active_slot,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'running', 'dispatching', 1, ?, 'running', 1, 1)
    `);
    insertAttempt.run("attempt-1", "pm-user", "pm-project", "pm-work-1", 1, "digest-1");
    assert.throws(
      () => insertAttempt.run("attempt-2", "pm-user", "pm-project", "pm-work-2", 1, "digest-2"),
      /UNIQUE constraint failed/
    );

    db.prepare(`
      INSERT INTO project_manager_commands (
        id, user_id, project_id, work_item_id, attempt_id, command_type,
        idempotency_key, payload_digest, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("command-1", "pm-user", "pm-project", "pm-work-1", "attempt-1", "dispatch_task", "dispatch:1", "digest-1", "pending", 1, 1);
    assert.throws(
      () => db.prepare(`
        INSERT INTO project_manager_commands (
          id, user_id, project_id, work_item_id, attempt_id, command_type,
          idempotency_key, payload_digest, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run("command-2", "pm-user", "pm-project", "pm-work-1", "attempt-1", "dispatch_task", "dispatch:1", "digest-1", "pending", 1, 1),
      /UNIQUE constraint failed/
    );

    db.prepare(`
      INSERT INTO project_manager_wakeups (
        id, user_id, project_id, work_item_id, attempt_id, reason_class,
        status, active_slot, not_before, attempt_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'pending', 1, 0, 1, 1)
    `).run("wakeup-1", "pm-user", "pm-project", "pm-work-1", "attempt-1", "dispatch");
    assert.throws(
      () => db.prepare(`
        INSERT INTO project_manager_wakeups (
          id, user_id, project_id, work_item_id, attempt_id, reason_class,
          status, active_slot, not_before, attempt_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'pending', 1, 0, 1, 1)
      `).run("wakeup-2", "pm-user", "pm-project", "pm-work-1", "attempt-1", "dispatch"),
      /UNIQUE constraint failed/
    );
  });

  it("scopes fleet tables to the tenant, one fleet per project, cascading with the fleet", () => {
    db.pragma("foreign_keys = ON");
    for (const tableName of ["fleets", "fleet_tasks", "fleet_events", "fleet_timers", "fleet_notes", "fleet_journal"]) {
      const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
      assert.equal(columns.some((column) => column.name === "user_id"), true, `${tableName} must include user_id`);
    }
    const insertUser = db.prepare("INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, 'user', 'active')");
    insertUser.run("fleet-a", "fleet-a", "fleet-a@example.com", "hash");
    insertUser.run("fleet-b", "fleet-b", "fleet-b@example.com", "hash");
    db.prepare("INSERT INTO projects (id, user_id, name, path, ai_tool, status) VALUES ('fleet-project', 'fleet-a', 'F', '/tmp/fleet', 'claude', 'active')").run();
    db.prepare("INSERT INTO copilot_conversations (id, user_id, created_at, updated_at) VALUES ('fleet-conv', 'fleet-a', 1, 1)").run();
    const insertFleet = db.prepare("INSERT INTO fleets (id, user_id, project_id, conversation_id, title, created_at, updated_at) VALUES (?, ?, 'fleet-project', 'fleet-conv', 'Fleet', 1, 1)");
    insertFleet.run("fleet-1", "fleet-a");
    assert.throws(() => insertFleet.run("fleet-2", "fleet-a"), /UNIQUE constraint failed/);
    assert.throws(() => insertFleet.run("fleet-3", "fleet-b"), /FOREIGN KEY constraint failed/, "another tenant cannot attach a fleet to this project");
    const insertTask = db.prepare("INSERT INTO fleet_tasks (id, user_id, fleet_id, seq, description, created_at, updated_at) VALUES (?, ?, 'fleet-1', ?, 'd', 1, 1)");
    insertTask.run("fleet-task-1", "fleet-a", 1);
    assert.throws(() => insertTask.run("fleet-task-2", "fleet-b", 2), /FOREIGN KEY constraint failed/);
    assert.throws(() => db.prepare("UPDATE fleet_tasks SET status='done' WHERE id='fleet-task-1'").run(), /CHECK constraint failed/);
    db.prepare("INSERT INTO fleet_events (id, user_id, fleet_id, kind, dedupe_key, created_at) VALUES ('e1', 'fleet-a', 'fleet-1', 'task_added', 'k', 1)").run();
    assert.throws(() => db.prepare("INSERT INTO fleet_events (id, user_id, fleet_id, kind, dedupe_key, created_at) VALUES ('e2', 'fleet-a', 'fleet-1', 'task_added', 'k', 1)").run(), /UNIQUE constraint failed/);
    assert.equal((db.prepare("SELECT idle_lead_runs FROM fleets WHERE id='fleet-1'").get() as { idle_lead_runs: number }).idle_lead_runs, 0);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_fleet_events_run'").get(), "claimed events are found by run id");
    db.prepare("DELETE FROM fleets WHERE id='fleet-1'").run();
    for (const tableName of ["fleet_tasks", "fleet_events"])
      assert.equal((db.prepare(`SELECT count(*) AS count FROM ${tableName}`).get() as { count: number }).count, 0, `${tableName} cascades`);
  });

  it("scopes the conversation inbox and follow-up timers to the tenant and cascades with the conversation", () => {
    db.pragma("foreign_keys = ON");
    const insertUser = db.prepare("INSERT INTO users (id, username, email, password_hash, role, status) VALUES (?, ?, ?, ?, 'user', 'active')");
    insertUser.run("inbox-a", "inbox-a", "inbox-a@example.com", "hash");
    insertUser.run("inbox-b", "inbox-b", "inbox-b@example.com", "hash");
    db.prepare("INSERT INTO copilot_conversations (id, user_id, created_at, updated_at) VALUES ('inbox-conv', 'inbox-a', 1, 1)").run();
    const insertEvent = db.prepare("INSERT INTO copilot_events (id, user_id, conversation_id, kind, dedupe_key, created_at) VALUES (?, ?, 'inbox-conv', 'timer_due', ?, 1)");
    insertEvent.run("ce1", "inbox-a", "k");
    assert.throws(() => insertEvent.run("ce2", "inbox-a", "k"), /UNIQUE constraint failed/);
    assert.throws(() => insertEvent.run("ce3", "inbox-b", "k2"), /FOREIGN KEY constraint failed/, "another tenant cannot write into this conversation");
    assert.throws(() => db.prepare("UPDATE copilot_events SET status='lost' WHERE id='ce1'").run(), /CHECK constraint failed/);
    const insertTimer = db.prepare("INSERT INTO copilot_timers (id, user_id, conversation_id, due_at, note, created_at) VALUES (?, ?, 'inbox-conv', 1, 'n', 1)");
    insertTimer.run("ct1", "inbox-a");
    assert.throws(() => insertTimer.run("ct2", "inbox-b"), /FOREIGN KEY constraint failed/);
    db.prepare("DELETE FROM copilot_conversations WHERE id='inbox-conv'").run();
    for (const tableName of ["copilot_events", "copilot_timers"])
      assert.equal((db.prepare(`SELECT count(*) AS count FROM ${tableName}`).get() as { count: number }).count, 0, `${tableName} cascades`);
  });
});

describe("0150 retired Copilot cleanup", () => {
  it("drops retired tables and columns from a populated database without touching live rows", async () => {
    const { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const nodePath = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const Sqlite = (await import("better-sqlite3")).default;
    const { drizzle: orm } = await import("drizzle-orm/better-sqlite3");
    const { migrate: run } = await import("drizzle-orm/better-sqlite3/migrator");
    const source = fileURLToPath(new URL("../src/db/migrations", import.meta.url));
    const dir = mkdtempSync(nodePath.join(tmpdir(), "fb-0150-"));
    const before = nodePath.join(dir, "before");
    cpSync(source, before, { recursive: true });
    rmSync(nodePath.join(before, "0150_copilot_retired_cleanup.sql"));
    const journalPath = nodePath.join(before, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    // Stop the "before" database just short of 0150. Later migrations must be
    // left out too: the migrator skips anything older than the newest applied
    // entry, so applying them first would hide 0150 from the second run.
    journal.entries = journal.entries.filter(entry => entry.tag < "0150_copilot_retired_cleanup");
    writeFileSync(journalPath, JSON.stringify(journal));
    const db = new Sqlite(nodePath.join(dir, "fixture.db"));
    try {
      db.pragma("foreign_keys=ON");
      run(orm(db), { migrationsFolder: before });
      const now = Date.now();
      db.prepare("INSERT INTO users(id,username,email,password_hash) VALUES('u1','cleanup','cleanup@test.dev','hash')").run();
      db.prepare("INSERT INTO copilot_conversations(id,user_id,status,dsh_session_id,created_at,updated_at) VALUES('c1','u1','active','legacy-dsh',?,?)").run(now, now);
      db.prepare("INSERT INTO copilot_runs(id,user_id,conversation_id,status,token_budget,max_duration_ms,repair_revoked_at,created_at,updated_at) VALUES('r1','u1','c1','completed',123,456,789,?,?)").run(now, now);
      db.prepare("INSERT INTO copilot_goals(id,user_id,conversation_id,title,spec,status,token_budget,max_duration_ms,max_runs,grants_json,created_at,updated_at) VALUES('g1','u1','c1','Goal','Spec','active',1,2,3,'[]',?,?)").run(now, now);
      db.prepare("INSERT INTO copilot_model_calls(id,user_id,run_id,kind,charged_tokens,created_at) VALUES('m1','u1','r1','model',10,?)").run(now);
      db.prepare("INSERT INTO copilot_dsh_config(user_id,updated_at) VALUES('u1',?)").run(now);

      run(orm(db), { migrationsFolder: source });

      const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name));
      for (const table of ["copilot_model_calls", "copilot_token_rates", "copilot_repair_jobs", "copilot_dsh_config", "feishu_copilot_channels", "copilot_automation_run_projects"])
        assert.equal(tables.has(table), false, `${table} dropped`);
      const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name);
      for (const column of ["token_budget", "max_duration_ms", "repair_revoked_at"]) assert.equal(columns("copilot_runs").includes(column), false);
      assert.equal(columns("copilot_conversations").includes("dsh_session_id"), false);
      assert.deepEqual(db.prepare("SELECT id,status,conversation_id FROM copilot_runs").all(), [{ id: "r1", status: "completed", conversation_id: "c1" }]);
      assert.equal(tables.has("copilot_goals"), false, "goal tables are dropped by 0160");
      assert.deepEqual(db.prepare("SELECT id,status FROM copilot_conversations").all(), [{ id: "c1", status: "active" }]);
      assert.deepEqual(db.pragma("foreign_key_check"), []);
      assert.equal((db.pragma("integrity_check") as Array<{ integrity_check: string }>)[0]!.integrity_check, "ok");
      // Re-running is a no-op.
      run(orm(db), { migrationsFolder: source });
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("0160 drop copilot goals", () => {
  it("stops active goal runs, expires their approvals, drops the goal tables and leaves other runs untouched", async () => {
    const { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const nodePath = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const Sqlite = (await import("better-sqlite3")).default;
    const { drizzle: orm } = await import("drizzle-orm/better-sqlite3");
    const { migrate: run } = await import("drizzle-orm/better-sqlite3/migrator");
    const source = fileURLToPath(new URL("../src/db/migrations", import.meta.url));
    const dir = mkdtempSync(nodePath.join(tmpdir(), "fb-0160-"));
    const before = nodePath.join(dir, "before");
    cpSync(source, before, { recursive: true });
    rmSync(nodePath.join(before, "0160_drop_copilot_goals.sql"));
    const journalPath = nodePath.join(before, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    journal.entries = journal.entries.filter(entry => entry.tag < "0160_drop_copilot_goals");
    writeFileSync(journalPath, JSON.stringify(journal));
    const db = new Sqlite(nodePath.join(dir, "fixture.db"));
    try {
      db.pragma("foreign_keys=ON");
      run(orm(db), { migrationsFolder: before });
      const now = Date.now();
      for (const id of ["u1", "u2"]) db.prepare("INSERT INTO users(id,username,email,password_hash) VALUES(?,?,?,'hash')").run(id, id, `${id}@test.dev`);
      db.prepare("INSERT INTO copilot_conversations(id,user_id,status,created_at,updated_at) VALUES('c1','u1','active',?,?)").run(now, now);
      db.prepare("INSERT INTO copilot_goals(id,user_id,conversation_id,title,spec,status,grants_json,created_at,updated_at) VALUES('g1','u1','c1','Goal','Spec','active','[]',?,?)").run(now, now);
      const insertRun = db.prepare(`INSERT INTO copilot_runs(id,user_id,conversation_id,status,goal_id,lease_owner,lease_expires_at,created_at,updated_at)
        VALUES(?,?, 'c1', ?, ?, ?, ?, ?, ?)`);
      insertRun.run("r-goal-running", "u1", "running", "g1", "owner", now + 1000, now, now);
      insertRun.run("r-goal-waiting", "u1", "awaiting_approval", "g1", null, null, now, now);
      insertRun.run("r-goal-done", "u1", "completed", "g1", null, null, now, now);
      insertRun.run("r-fleet", "u1", "running", "fleet-id-not-a-goal", "owner", now + 1000, now, now);
      insertRun.run("r-plain", "u1", "running", null, "owner", now + 1000, now, now);
      const insertAction = db.prepare("INSERT INTO copilot_pending_actions(id,run_id,user_id,tool,input_json,input_digest,status,created_at,updated_at) VALUES(?,?,'u1','fleet_file_write','{}','d',?,?,?)");
      insertAction.run("a-goal", "r-goal-waiting", "pending", now, now);
      insertAction.run("a-fleet", "r-fleet", "pending", now, now);

      run(orm(db), { migrationsFolder: source });

      const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name));
      for (const table of ["copilot_goals", "copilot_goal_tasks", "copilot_goal_journal"]) assert.equal(tables.has(table), false, `${table} dropped`);
      const runs = new Map((db.prepare("SELECT id,status,stop_reason,lease_owner,goal_id FROM copilot_runs").all() as Array<{ id: string; status: string; stop_reason: string | null; lease_owner: string | null; goal_id: string | null }>)
        .map(row => [row.id, row]));
      for (const id of ["r-goal-running", "r-goal-waiting"]) {
        assert.deepEqual([runs.get(id)!.status, runs.get(id)!.stop_reason, runs.get(id)!.lease_owner], ["stopped", "goal_removed", null], id);
      }
      assert.deepEqual([runs.get("r-goal-done")!.status, runs.get("r-goal-done")!.stop_reason], ["completed", null], "settled goal runs keep their outcome");
      assert.equal(runs.get("r-goal-running")!.goal_id, "g1", "goal_id stays on the row");
      assert.deepEqual([runs.get("r-fleet")!.status, runs.get("r-fleet")!.lease_owner], ["running", "owner"], "fleet-scoped runs are untouched");
      assert.deepEqual([runs.get("r-plain")!.status, runs.get("r-plain")!.lease_owner], ["running", "owner"]);
      const actions = new Map((db.prepare("SELECT id,status FROM copilot_pending_actions").all() as Array<{ id: string; status: string }>).map(row => [row.id, row.status]));
      assert.equal(actions.get("a-goal"), "expired");
      assert.equal(actions.get("a-fleet"), "pending");
      assert.deepEqual(db.pragma("foreign_key_check"), []);
      run(orm(db), { migrationsFolder: source });
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });

});

describe("0166 copilot fleet tool names", () => {
  it("renames persisted goal_* fleet tool names to fleet_* and leaves other names alone", async () => {
    const { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const nodePath = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const Sqlite = (await import("better-sqlite3")).default;
    const { drizzle: orm } = await import("drizzle-orm/better-sqlite3");
    const { migrate: run } = await import("drizzle-orm/better-sqlite3/migrator");
    const source = fileURLToPath(new URL("../src/db/migrations", import.meta.url));
    const dir = mkdtempSync(nodePath.join(tmpdir(), "fb-0166-"));
    const before = nodePath.join(dir, "before");
    cpSync(source, before, { recursive: true });
    rmSync(nodePath.join(before, "0166_copilot_fleet_tool_names.sql"));
    const journalPath = nodePath.join(before, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    journal.entries = journal.entries.filter(entry => entry.tag < "0166_copilot_fleet_tool_names");
    writeFileSync(journalPath, JSON.stringify(journal));
    const db = new Sqlite(nodePath.join(dir, "fixture.db"));
    try {
      db.pragma("foreign_keys=ON");
      run(orm(db), { migrationsFolder: before });
      const now = Date.now();
      db.prepare("INSERT INTO users(id,username,email,password_hash) VALUES('u1','u1','u1@test.dev','hash')").run();
      db.prepare("INSERT INTO copilot_conversations(id,user_id,status,created_at,updated_at) VALUES('c1','u1','active',?,?)").run(now, now);
      db.prepare("INSERT INTO copilot_runs(id,user_id,conversation_id,status,created_at,updated_at) VALUES('r1','u1','c1','awaiting_approval',?,?)").run(now, now);
      db.prepare("INSERT INTO copilot_pending_actions(id,run_id,user_id,tool,input_json,input_digest,status,created_at,updated_at) VALUES('a1','r1','u1','goal_run_checks','{}','d','pending',?,?)").run(now, now);
      const insertStep = db.prepare("INSERT INTO copilot_run_steps(id,user_id,run_id,ordinal,kind,status,tool_name) VALUES(?, 'u1', 'r1', ?, 'tool', 'completed', ?)");
      insertStep.run("s1", 1, "goal_dispatch_task");
      insertStep.run("s2", 2, "goal_write_journal");
      insertStep.run("s3", 3, "terminal_run");
      db.prepare("INSERT INTO copilot_messages(id,conversation_id,user_id,role,kind,content,tool_name,sequence,created_at) VALUES('m1','c1','u1','assistant','tool_call','','goal_file_edit',1,?)").run(now);
      db.prepare("INSERT INTO copilot_tool_preferences(user_id,tool_name,enabled,updated_at) VALUES('u1','goal_review_task',0,?)").run(now);

      run(orm(db), { migrationsFolder: source });

      assert.equal((db.prepare("SELECT tool FROM copilot_pending_actions WHERE id='a1'").get() as { tool: string }).tool, "fleet_run_checks");
      const steps = db.prepare("SELECT id,tool_name FROM copilot_run_steps ORDER BY ordinal").all() as Array<{ id: string; tool_name: string }>;
      assert.deepEqual(steps.map(step => step.tool_name), ["fleet_dispatch_task", "goal_write_journal", "terminal_run"], "removed and unrelated names are untouched");
      assert.equal((db.prepare("SELECT tool_name FROM copilot_messages WHERE id='m1'").get() as { tool_name: string }).tool_name, "fleet_file_edit");
      assert.deepEqual(db.prepare("SELECT tool_name,enabled FROM copilot_tool_preferences").all(), [{ tool_name: "fleet_review_task", enabled: 0 }]);
      assert.deepEqual(db.pragma("foreign_key_check"), []);
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});
