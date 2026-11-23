import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const cliObservationRuntimes = sqliteTable('cli_observation_runtimes', {
  currentNativeSessionId:text('current_native_session_id'),currentTurnId:text('current_turn_id'),
  userId: text('user_id').notNull(), sessionId: text('session_id').notNull(), epoch: text('epoch').notNull(), tokenFingerprint: text('token_fingerprint').notNull(),
}, t => ({ pk: primaryKey({ columns: [t.userId, t.sessionId] }),
  owner: foreignKey({ columns: [t.userId, t.sessionId], foreignColumns: [sessions.userId, sessions.id] }).onDelete('cascade') }));
export const cliObservations = sqliteTable('cli_observations', {
  userId: text('user_id').notNull(), sessionId: text('session_id').notNull(), runtimeEpoch: text('runtime_epoch').notNull(),
  nativeSessionId: text('native_session_id').notNull(), turnId: text('turn_id').notNull(), summaryJson: text('summary_json').notNull(), observedAt: integer('observed_at').notNull(),
}, t => ({ pk: primaryKey({ columns: [t.userId, t.sessionId, t.runtimeEpoch, t.nativeSessionId, t.turnId] }),
  latest: index('cli_observation_latest').on(t.userId, t.sessionId, t.observedAt),
  owner: foreignKey({ columns: [t.userId, t.sessionId], foreignColumns: [sessions.userId, sessions.id] }).onDelete('cascade') }));
export const sessionNotificationPrompts = sqliteTable('session_notification_prompts', {
  userId: text('user_id').notNull(), sessionId: text('session_id').notNull(),
  nativeSessionId: text('native_session_id').notNull(), nativeTurnId: text('native_turn_id').notNull().default(''),
  prompt: text('prompt').notNull(), createdAt: integer('created_at').notNull(),
}, t => ({
  pk: primaryKey({ columns: [t.userId, t.sessionId, t.nativeSessionId, t.nativeTurnId] }),
  owner: foreignKey({ columns: [t.userId, t.sessionId], foreignColumns: [sessions.userId, sessions.id] }).onDelete('cascade'),
}));

export const feishuNotificationSettings = sqliteTable('feishu_notification_settings', {
  // Historical SQL default is retained; the repository always writes summary.
  contentLevel:text('content_level').notNull().default('status'),
  targetId:text('target_id'),
  userId:text('user_id').primaryKey().notNull().references(()=>users.id,{onDelete:'cascade'}),
  enabled:integer('enabled',{mode:'boolean'}).notNull().default(false),identityId:text('identity_id'),
  typesJson:text('types_json').notNull().default('["attention","failure","completion"]'),webBaseUrl:text('web_base_url').notNull().default(''),
  revision:integer('revision').notNull().default(1),updatedAt:integer('updated_at').notNull()
});
export const feishuNotificationDeliveries = sqliteTable('feishu_notification_deliveries', {
  targetId:text('target_id'),targetRevision:integer('target_revision').notNull().default(0),
  id:text('id').primaryKey().notNull(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),
  notificationId:text('notification_id'),testKey:text('test_key'),eventType:text('event_type').notNull(),
  subscriptionRevision:integer('subscription_revision').notNull(),identityRevision:integer('identity_revision').notNull(),
  status:text('status').notNull().default('pending'),errorCode:text('error_code'),providerMessageId:text('provider_message_id'),
  claimToken:text('claim_token'),leaseUntil:integer('lease_until'),attemptCount:integer('attempt_count').notNull().default(0),
  nextAttemptAt:integer('next_attempt_at').notNull().default(0),expiresAt:integer('expires_at').notNull(),createdAt:integer('created_at').notNull()
},table=>({
  due:index('idx_feishu_notification_due').on(table.userId,table.status,table.nextAttemptAt),
  notification:uniqueIndex('feishu_notification_notification_unique').on(table.userId,table.notificationId),
  test:uniqueIndex('feishu_notification_test_unique').on(table.userId,table.testKey),
  statusValid:check('feishu_notification_status',sql`${table.status} IN ('pending','sending','delivered','failed','unknown','cancelled')`),
  sourceValid:check('feishu_notification_source',sql`(${table.notificationId} IS NOT NULL AND ${table.testKey} IS NULL) OR (${table.notificationId} IS NULL AND ${table.testKey} IS NOT NULL)`)
}));

export const feishuNotificationGroups = sqliteTable('feishu_notification_groups', {
  id:text('id').primaryKey().notNull(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),
  accountId:text('account_id').notNull(),accountRevision:integer('account_revision').notNull(),
  chatId:text('chat_id').notNull(),name:text('name').notNull(),available:integer('available',{mode:'boolean'}).notNull().default(true),
  revision:integer('revision').notNull().default(1),checkedAt:integer('checked_at').notNull(),
},table=>({chat:uniqueIndex('feishu_notification_group_unique').on(table.userId,table.accountId,table.accountRevision,table.chatId)}));

export const telegramNotificationSettings = sqliteTable('telegram_notification_settings', {
  userId:text('user_id').primaryKey().notNull().references(()=>users.id,{onDelete:'cascade'}),
  enabled:integer('enabled',{mode:'boolean'}).notNull().default(false),targetId:text('target_id'),
  typesJson:text('types_json').notNull().default('["attention","failure","completion"]'),webBaseUrl:text('web_base_url').notNull().default(''),
  revision:integer('revision').notNull().default(1),updatedAt:integer('updated_at').notNull()
});
export const telegramNotificationDeliveries = sqliteTable('telegram_notification_deliveries', {
  id:text('id').primaryKey().notNull(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),
  notificationId:text('notification_id'),testKey:text('test_key'),eventType:text('event_type').notNull(),
  subscriptionRevision:integer('subscription_revision').notNull(),identityRevision:integer('identity_revision').notNull(),
  targetId:text('target_id'),targetRevision:integer('target_revision').notNull().default(0),
  status:text('status').notNull().default('pending'),errorCode:text('error_code'),providerMessageId:text('provider_message_id'),
  claimToken:text('claim_token'),leaseUntil:integer('lease_until'),attemptCount:integer('attempt_count').notNull().default(0),
  nextAttemptAt:integer('next_attempt_at').notNull().default(0),expiresAt:integer('expires_at').notNull(),createdAt:integer('created_at').notNull()
},table=>({
  due:index('idx_telegram_notification_due').on(table.userId,table.status,table.nextAttemptAt),
  notification:uniqueIndex('telegram_notification_notification_unique').on(table.userId,table.notificationId),
  test:uniqueIndex('telegram_notification_test_unique').on(table.userId,table.testKey),
  statusValid:check('telegram_notification_status',sql`${table.status} IN ('pending','sending','delivered','failed','unknown','cancelled')`),
  sourceValid:check('telegram_notification_source',sql`(${table.notificationId} IS NOT NULL AND ${table.testKey} IS NULL) OR (${table.notificationId} IS NULL AND ${table.testKey} IS NOT NULL)`)
}));

export const users = sqliteTable("users", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  username: text("username").notNull().unique(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  displayName: text("display_name"),
  role: text("role").notNull().default("user"),
  status: text("status").notNull().default("active"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
});

export const apiKeys = sqliteTable("api_keys", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  keyEncrypted: text("key_encrypted").notNull(),
  label: text("label"),
  status: text("status").notNull().default("active"),
  lastUsedAt: integer("last_used_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({
  idx_api_keys_user_provider: index("idx_api_keys_user_provider").on(table.userId, table.provider)
}));

export const modelProviderProfiles = sqliteTable("model_provider_profiles", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  providerKey: text("provider_key").notNull(),
  name: text("name").notNull(),
  baseUrl: text("base_url"),
  anthropicBaseUrl: text("anthropic_base_url"),
  openaiBaseUrl: text("openai_base_url"),
  region: text("region"),
  productType: text("product_type"),
  authType: text("auth_type").notNull().default("api_key"),
  apiFormat: text("api_format").notNull().default("openai-compatible"),
  supportedAdapters: text("supported_adapters").notNull().default("[]"),
  defaultHeaders: text("default_headers").notNull().default("{}"),
  opencodeNpm: text("opencode_npm"),
  allowPlaintextHttp: integer("allow_plaintext_http", { mode: "boolean" }).notNull().default(false),
  allowPrivateNetworks: integer("allow_private_networks", { mode: "boolean" }).notNull().default(false),
  status: text("status").notNull().default("active"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({
  idx_model_provider_profiles_user_key_url: uniqueIndex("idx_model_provider_profiles_user_key_url").on(
    table.userId,
    table.providerKey,
    sql`ifnull(${table.baseUrl}, '')`
  ),
  idx_model_provider_profiles_id_user: uniqueIndex("idx_model_provider_profiles_id_user").on(table.id, table.userId)
}));

export const modelProfiles = sqliteTable("model_profiles", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  providerProfileId: text("provider_profile_id")
    .notNull()
    .references(() => modelProviderProfiles.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  modelId: text("model_id").notNull(),
  capabilities: text("capabilities").notNull().default("[]"),
  contextWindow: integer("context_window"),
  supportEfforts: text("support_efforts").notNull().default("[]"),
  defaultEffort: text("default_effort"),
  status: text("status").notNull().default("active"),
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({
  idx_model_profiles_user_provider_model: uniqueIndex("idx_model_profiles_user_provider_model").on(table.userId, table.providerProfileId, table.modelId),
  idx_model_profiles_id_user_provider: uniqueIndex("idx_model_profiles_id_user_provider").on(table.id, table.userId, table.providerProfileId)
}));

export const providerCredentials = sqliteTable("provider_credentials", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  providerProfileId: text("provider_profile_id")
    .notNull()
    .references(() => modelProviderProfiles.id, { onDelete: "cascade" }),
  label: text("label"),
  secretEncrypted: text("secret_encrypted").notNull(),
  generation: integer("generation").notNull().default(1),
  status: text("status").notNull().default("active"),
  lastUsedAt: integer("last_used_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({
  idx_provider_credentials_user_provider: index("idx_provider_credentials_user_provider").on(table.userId, table.providerProfileId),
  idx_provider_credentials_id_user_provider: uniqueIndex("idx_provider_credentials_id_user_provider").on(table.id, table.userId, table.providerProfileId),
  generationCheck: check("provider_credentials_generation_check", sql`${table.generation} >= 1`),
  statusCheck: check("provider_credentials_status_check", sql`${table.status} IN ('active', 'revoked')`)
}));

export const cliConfigAppliedProviders = sqliteTable("cli_config_applied_providers", {
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  adapter: text("adapter").notNull(),
  providerProfileId: text("provider_profile_id")
    .notNull()
    .references(() => modelProviderProfiles.id, { onDelete: "cascade" }),
  modelProfileId: text("model_profile_id"),
  appliedAt: integer("applied_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.adapter] })
}));

export const templates = sqliteTable("templates", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  version: text("version").notNull().default("1.0.0"),
  adapter: text("adapter"),
  isBuiltin: integer("is_builtin", { mode: "boolean" }).notNull().default(false),
  visibility: text("visibility").notNull().default("private"),
  usageCount: integer("usage_count").notNull().default(0),
  status: text("status").notNull().default("active"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({ idx_templates_user: index("idx_templates_user").on(table.userId) }));

export const templateFiles = sqliteTable(
  "template_files",
  {
    id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
    templateId: text("template_id")
      .notNull()
      .references(() => templates.id, { onDelete: "cascade" }),
    filePath: text("file_path").notNull(),
    content: text("content").notNull(),
    fileType: text("file_type").notNull()
  },
  (table) => ({
    idx_template_files_template_path: uniqueIndex("idx_template_files_template_path").on(table.templateId, table.filePath),
    idx_template_files_template: index("idx_template_files_template").on(table.templateId)
  })
);

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  path: text("path").notNull(),
  description: text("description"),
  techStack: text("tech_stack"),
  aiTool: text("ai_tool").notNull(),
  status: text("status").notNull().default("active"),
  isImported: integer("is_imported", { mode: "boolean" }).notNull().default(false),
  templateId: text("template_id").references(() => templates.id),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({ idx_projects_user_path: uniqueIndex("idx_projects_user_path").on(table.userId, table.path), idx_projects_user_id: uniqueIndex("idx_projects_user_id").on(table.userId, table.id) }));

export const projectManagerGoals = sqliteTable(
  "project_manager_goals",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    summary: text("summary").notNull(),
    constraintsJson: text("constraints_json").notNull().default("[]"),
    acceptanceCriteriaJson: text("acceptance_criteria_json").notNull().default("[]"),
    detailsJson: text("details_json").notNull().default("{}"),
    status: text("status").notNull().default("active"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_project_manager_goals_user_project: uniqueIndex("idx_project_manager_goals_user_project").on(
      table.userId,
      table.projectId
    ),
    projectOwnerFk: foreignKey({
      columns: [table.userId, table.projectId],
      foreignColumns: [projects.userId, projects.id]
    }).onDelete("cascade")
  })
);

export const projectManagerWorkItems = sqliteTable(
  "project_manager_work_items",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status").notNull().default("todo"),
    priority: integer("priority").notNull().default(0),
    acceptanceCriteriaJson: text("acceptance_criteria_json").notNull().default("[]"),
    evidenceRefsJson: text("evidence_refs_json").notNull().default("[]"),
    detailsJson: text("details_json").notNull().default("{}"),
    stageId: text("stage_id"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_project_manager_work_items_updated: index("idx_project_manager_work_items_updated").on(
      table.userId,
      table.projectId,
      sql`${table.updatedAt} DESC`,
      sql`${table.title} ASC`
    ),
    idx_project_manager_work_items_status_updated: index("idx_project_manager_work_items_status_updated").on(
      table.userId,
      table.projectId,
      table.status,
      sql`${table.updatedAt} DESC`,
      sql`${table.title} ASC`
    ),
    idx_project_manager_work_items_stage: index("idx_project_manager_work_items_stage").on(
      table.userId,
      table.projectId,
      table.stageId
    ),
    idx_project_manager_work_items_user_project_id: uniqueIndex("idx_project_manager_work_items_user_project_id").on(
      table.userId,
      table.projectId,
      table.id
    ),
    projectOwnerFk: foreignKey({
      columns: [table.userId, table.projectId],
      foreignColumns: [projects.userId, projects.id]
    }).onDelete("cascade")
  })
);

export const projectManagerStages = sqliteTable(
  "project_manager_stages",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    position: integer("position").notNull().default(0),
    status: text("status").notNull().default("active"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_project_manager_stages_user_project: index("idx_project_manager_stages_user_project").on(
      table.userId,
      table.projectId,
      table.position
    )
  })
);

export const projectManagerWorkItemLinks = sqliteTable(
  "project_manager_work_item_links",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    blockerWorkItemId: text("blocker_work_item_id")
      .notNull()
      .references(() => projectManagerWorkItems.id, { onDelete: "cascade" }),
    blockedWorkItemId: text("blocked_work_item_id")
      .notNull()
      .references(() => projectManagerWorkItems.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date())
  },
  (table) => ({
    idx_project_manager_work_item_links_pair: uniqueIndex("idx_project_manager_work_item_links_pair").on(
      table.projectId,
      table.blockerWorkItemId,
      table.blockedWorkItemId
    ),
    idx_project_manager_work_item_links_blocked: index("idx_project_manager_work_item_links_blocked").on(
      table.userId,
      table.projectId,
      table.blockedWorkItemId
    )
  })
);

export const projectManagerLedgerEvents = sqliteTable(
  "project_manager_ledger_events",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workItemId: text("work_item_id").references(() => projectManagerWorkItems.id, { onDelete: "set null" }),
    eventType: text("event_type").notNull(),
    status: text("status"),
    evidenceRefsJson: text("evidence_refs_json").notNull().default("[]"),
    detailsJson: text("details_json").notNull().default("{}"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date())
  },
  (table) => ({
    idx_project_manager_ledger_events_user_project: index("idx_project_manager_ledger_events_user_project").on(
      table.userId,
      table.projectId
    ),
    idx_project_manager_ledger_events_type: index("idx_project_manager_ledger_events_type").on(
      table.userId,
      table.projectId,
      table.eventType
    ),
    idx_project_manager_ledger_events_created: index("idx_project_manager_ledger_events_created").on(
      table.userId,
      table.projectId,
      table.createdAt
    )
  })
);

export const skills = sqliteTable("skills", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  runtimeTarget: text("runtime_target", { enum: ["cli", "copilot"] }).notNull().default("cli"),
  resourceManifest: text("resource_manifest"),
  remoteProvenance: text("remote_provenance"),
  source: text("source").notNull().default("local"),
  content: text("content").notNull(),
  version: text("version").notNull().default("1.0.0"),
  visibility: text("visibility").notNull().default("private"),
  isEnabled: integer("is_enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({ idx_skills_user_target_name: uniqueIndex("idx_skills_user_target_name").on(table.userId, table.runtimeTarget, table.name), idx_skills_id_user: uniqueIndex("idx_skills_id_user").on(table.id, table.userId) }));

// CLI package snapshots remain separate from Copilot's revision/authority model.
export const cliSkillRevisions = sqliteTable("cli_skill_revisions", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").notNull().references(() => users.id, {onDelete:"cascade"}),
  skillId: text("skill_id").notNull(),
  action: text("action").notNull(),
  snapshotJson: text("snapshot_json").notNull(),
  packageHash: text("package_hash").notNull(),
  createdAt: integer("created_at").notNull().$defaultFn(() => Date.now())
}, table => ({
  owner: index("idx_cli_skill_revisions_owner").on(table.userId,table.skillId,table.createdAt),
  skillOwner: foreignKey({columns:[table.skillId,table.userId],foreignColumns:[skills.id,skills.userId]}).onDelete("cascade"),
  validAction: check("cli_skill_revision_action", sql`${table.action} IN ('install','update','rollback','legacy')`)
}));

export const projectSkills = sqliteTable(
  "project_skills",
  {
    // Tenant owner. A project belongs to exactly one user, so the row carries
    // that user and the project FK is composite to enforce it at the DB layer.
    // skill_id stays a simple FK so a user may attach shared/admin skills that
    // belong to other users (the project's own skills are always same-user).
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    skillId: text("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    isEnabled: integer("is_enabled", { mode: "boolean" }).notNull().default(true)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.projectId, table.skillId] }),
    projectParent: foreignKey({
      columns: [table.userId, table.projectId],
      foreignColumns: [projects.userId, projects.id]
    }).onDelete("cascade")
  })
);

export const catalogSources = sqliteTable(
  "catalog_sources",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull(),
    type: text("type").notNull(),
    label: text("label").notNull(),
    url: text("url").notNull(),
    status: text("status").notNull().default("active"),
    lastRefreshedAt: integer("last_refreshed_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_catalog_sources_user_source: uniqueIndex("idx_catalog_sources_user_source").on(table.userId, table.type, table.sourceId)
  })
);

export const catalogItems = sqliteTable(
  "catalog_items",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull(),
    itemType: text("item_type").notNull(),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    version: text("version"),
    metadata: text("metadata"),
    fetchedAt: integer("fetched_at", { mode: "timestamp" }).$defaultFn(() => new Date())
  },
  (table) => ({
    idx_catalog_items_user_source: index("idx_catalog_items_user_source").on(table.userId, table.sourceId),
    idx_catalog_items_unique: uniqueIndex("idx_catalog_items_unique").on(table.userId, table.itemType, table.sourceId, table.externalId)
  })
);

export const templateGitSources = sqliteTable(
  "template_git_sources",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull(),
    label: text("label"),
    url: text("url").notNull(),
    branch: text("branch"),
    status: text("status").notNull().default("idle"),
    error: text("error"),
    lastPulledAt: integer("last_pulled_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_template_git_sources_user_source: uniqueIndex("idx_template_git_sources_user_source").on(table.userId, table.sourceId),
    idx_template_git_sources_user: index("idx_template_git_sources_user").on(table.userId)
  })
);

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    category: text("category").notNull().default("session_event"),
    titleKey: text("title_key").notNull(),
    message: text("message").notNull(),
    href: text("href").notNull(),
    sessionId: text("session_id"),
    payload: text("payload"),
    isRead: integer("is_read", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_notifications_user_created: index("idx_notifications_user_created").on(table.userId, table.createdAt),
    idx_notifications_user_read: index("idx_notifications_user_read").on(table.userId, table.isRead),
    idx_notifications_session: index("idx_notifications_session").on(table.sessionId)
  })
);

export const modelProviderBindings = sqliteTable(
  "model_provider_bindings",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    adapter: text("adapter").notNull(),
    scope: text("scope").notNull(),
    scopeKey: text("scope_key").notNull(),
    projectId: text("project_id"),
    providerProfileId: text("provider_profile_id").notNull(),
    modelProfileId: text("model_profile_id").notNull(),
    providerCredentialId: text("provider_credential_id"),
    authMode: text("auth_mode").notNull(),
    targetLocatorHash: text("target_locator_hash").notNull(),
    targetRealpathHash: text("target_realpath_hash"),
    desiredRevision: integer("desired_revision").notNull().default(1),
    appliedRevision: integer("applied_revision"),
    observedFingerprint: text("observed_fingerprint"),
    backupRevision: integer("backup_revision"),
    status: text("status").notNull().default("active"),
    revokedAt: integer("revoked_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idxBindingIdUser: uniqueIndex("idx_model_provider_bindings_id_user").on(table.id, table.userId),
    idxBindingProvider: index("idx_model_provider_bindings_user_provider").on(table.userId, table.providerProfileId),
    idxBindingActiveScope: uniqueIndex("idx_model_provider_bindings_active_scope")
      .on(table.userId, table.adapter, table.scope, table.scopeKey)
      .where(sql`${table.status} = 'active'`),
    idxBindingActiveLocator: uniqueIndex("idx_model_provider_bindings_active_locator")
      .on(table.targetLocatorHash)
      .where(sql`${table.status} = 'active'`),
    idxBindingActiveRealpath: uniqueIndex("idx_model_provider_bindings_active_realpath")
      .on(table.targetRealpathHash)
      .where(sql`${table.status} = 'active' AND ${table.targetRealpathHash} IS NOT NULL`),
    adapterCheck: check("model_provider_bindings_adapter_check", sql`${table.adapter} IN ('claude','opencode','codex','kimi','pi','mcode','grok','agy')`),
    authModeCheck: check("model_provider_bindings_auth_mode_check", sql`${table.authMode} IN ('managed_credential','native_cli_login','host_environment','none')`),
    statusCheck: check("model_provider_bindings_status_check", sql`${table.status} IN ('active','revoked')`),
    revisionCheck: check("model_provider_bindings_revision_check", sql`${table.desiredRevision} >= 1`),
    scopeCheck: check("model_provider_bindings_scope_check", sql`
      (${table.scope} = 'global' AND ${table.scopeKey} = 'global' AND ${table.projectId} IS NULL)
      OR (${table.scope} = 'project' AND ${table.projectId} IS NOT NULL AND ${table.scopeKey} = ${table.projectId})
    `),
    projectOwnerFk: foreignKey({
      columns: [table.projectId, table.userId],
      foreignColumns: [projects.id, projects.userId]
    }).onDelete("restrict"),
    providerOwnerFk: foreignKey({
      columns: [table.providerProfileId, table.userId],
      foreignColumns: [modelProviderProfiles.id, modelProviderProfiles.userId]
    }).onDelete("restrict"),
    modelOwnerFk: foreignKey({
      columns: [table.modelProfileId, table.userId, table.providerProfileId],
      foreignColumns: [modelProfiles.id, modelProfiles.userId, modelProfiles.providerProfileId]
    }).onDelete("restrict"),
    credentialOwnerFk: foreignKey({
      columns: [table.providerCredentialId, table.userId, table.providerProfileId],
      foreignColumns: [providerCredentials.id, providerCredentials.userId, providerCredentials.providerProfileId]
    }).onDelete("restrict")
  })
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    aiTool: text("ai_tool").notNull(),
    modelId: text("model_id").references(() => modelProfiles.id),
    status: text("status").notNull().default("idle"),
    attachToken: text("attach_token").notNull().default(""),
    runtimeSessionName: text("runtime_session_name"),
    /** Native CLI session id (claude/opencode/kimi/pi/codex) for resume on relaunch. */
    nativeSessionId: text("native_session_id"),
    workingDir: text("working_dir").notNull(),
    credentialMode: text("credential_mode").notNull().default("host_environment"),
    lastPrompt: text("last_prompt"),
    apiKeyId: text("api_key_id").references(() => apiKeys.id),
    bindingId: text("binding_id"),
    providerProfileId: text("provider_profile_id"),
    modelProfileId: text("model_profile_id"),
    providerCredentialId: text("provider_credential_id"),
    credentialGeneration: integer("credential_generation"),
    launchAuthMode: text("launch_auth_mode"),
    launchProviderId: text("launch_provider_id"),
    launchModelId: text("launch_model_id"),
    launchBaseUrl: text("launch_base_url"),
    launchEnvName: text("launch_env_name"),
    launchWireApi: text("launch_wire_api"),
    launchDesiredFingerprint: text("launch_desired_fingerprint"),
    lastActive: integer("last_active", { mode: "timestamp" }),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idxSessionsTenantIdentity: uniqueIndex("idx_sessions_tenant_identity").on(table.userId,table.id),
    idx_sessions_user_project: index("idx_sessions_user_project").on(table.userId, table.projectId),
    idx_sessions_user_project_id: uniqueIndex("idx_sessions_user_project_id").on(table.userId, table.projectId, table.id),
    idx_sessions_user_status: index("idx_sessions_user_status").on(table.userId, table.status),
    idxSessionsBinding: index("idx_sessions_binding").on(table.userId, table.bindingId),
    snapshotComplete: check("sessions_launch_snapshot_complete", sql`
      (${table.bindingId} IS NULL AND ${table.providerProfileId} IS NULL AND ${table.modelProfileId} IS NULL
        AND ${table.providerCredentialId} IS NULL AND ${table.credentialGeneration} IS NULL
        AND ${table.launchAuthMode} IS NULL AND ${table.launchProviderId} IS NULL
        AND ${table.launchModelId} IS NULL AND ${table.launchBaseUrl} IS NULL AND ${table.launchEnvName} IS NULL
        AND ${table.launchWireApi} IS NULL AND ${table.launchDesiredFingerprint} IS NULL)
      OR (${table.bindingId} IS NOT NULL AND ${table.providerProfileId} IS NOT NULL AND ${table.modelProfileId} IS NOT NULL
        AND ${table.launchAuthMode} IS NOT NULL AND ${table.launchProviderId} IS NOT NULL AND ${table.launchModelId} IS NOT NULL
        AND ${table.launchDesiredFingerprint} IS NOT NULL
        AND ((${table.launchAuthMode} = 'managed_credential' AND ${table.providerCredentialId} IS NOT NULL
          AND ${table.credentialGeneration} IS NOT NULL AND ${table.launchEnvName} IS NOT NULL)
          OR (${table.launchAuthMode} <> 'managed_credential' AND ${table.providerCredentialId} IS NULL
            AND ${table.credentialGeneration} IS NULL)))
    `),
    credentialGenerationCheck: check("sessions_credential_generation_check", sql`
      ${table.credentialGeneration} IS NULL OR ${table.credentialGeneration} >= 1
    `),
    projectOwnerFk: foreignKey({
      columns: [table.projectId, table.userId],
      foreignColumns: [projects.id, projects.userId]
    }).onDelete("cascade"),
    bindingOwnerFk: foreignKey({
      columns: [table.bindingId, table.userId],
      foreignColumns: [modelProviderBindings.id, modelProviderBindings.userId]
    }).onDelete("restrict"),
    providerOwnerFk: foreignKey({
      columns: [table.providerProfileId, table.userId],
      foreignColumns: [modelProviderProfiles.id, modelProviderProfiles.userId]
    }).onDelete("restrict"),
    modelOwnerFk: foreignKey({
      columns: [table.modelProfileId, table.userId, table.providerProfileId],
      foreignColumns: [modelProfiles.id, modelProfiles.userId, modelProfiles.providerProfileId]
    }).onDelete("restrict"),
    credentialOwnerFk: foreignKey({
      columns: [table.providerCredentialId, table.userId, table.providerProfileId],
      foreignColumns: [providerCredentials.id, providerCredentials.userId, providerCredentials.providerProfileId]
    }).onDelete("restrict")
  })
);

// Project Manager execution state is persisted separately from chat runs and human-readable ledger events.
export const projectManagerTaskAttempts = sqliteTable(
  "project_manager_task_attempts",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workItemId: text("work_item_id")
      .notNull()
      .references(() => projectManagerWorkItems.id, { onDelete: "cascade" }),
    attemptNumber: integer("attempt_number").notNull(),
    desiredState: text("desired_state").notNull().default("prepared"),
    observedState: text("observed_state").notNull().default("prepared"),
    inputVersion: integer("input_version").notNull().default(1),
    inputDigest: text("input_digest").notNull(),
    // Non-terminal attempts set a stable slot; terminal transitions clear it so history can accumulate.
    activeSlot: text("active_slot"),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    reconcileCount: integer("reconcile_count").notNull().default(0),
    decisionCount: integer("decision_count").notNull().default(0),
    followUpCount: integer("follow_up_count").notNull().default(0),
    retryCount: integer("retry_count").notNull().default(0),
    deadlineAt: integer("deadline_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp" })
  },
  (table) => ({
    idx_project_manager_task_attempts_work_item_number: uniqueIndex(
      "idx_project_manager_task_attempts_work_item_number"
    ).on(table.userId, table.workItemId, table.attemptNumber),
    idx_project_manager_task_attempts_user_active: uniqueIndex(
      "idx_project_manager_task_attempts_user_active"
    ).on(table.userId, table.activeSlot)
  })
);

export const projectManagerSessionAssignments = sqliteTable(
  "project_manager_session_assignments",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workItemId: text("work_item_id")
      .notNull()
      .references(() => projectManagerWorkItems.id, { onDelete: "cascade" }),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => projectManagerTaskAttempts.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    adapter: text("adapter").notNull(),
    capabilitiesJson: text("capabilities_json").notNull().default("{}"),
    leaseToken: text("lease_token").notNull(),
    leaseExpiresAt: integer("lease_expires_at", { mode: "timestamp" }).notNull(),
    // Active slots enforce one project assignment and one owner per session without partial indexes.
    activeSlot: text("active_slot"),
    releasedReason: text("released_reason"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
    releasedAt: integer("released_at", { mode: "timestamp" })
  },
  (table) => ({
    idx_project_manager_session_assignments_attempt: index(
      "idx_project_manager_session_assignments_attempt"
    ).on(table.userId, table.attemptId),
    idx_project_manager_session_assignments_project_active: uniqueIndex(
      "idx_project_manager_session_assignments_project_active"
    ).on(table.userId, table.projectId, table.activeSlot),
    idx_project_manager_session_assignments_session_active: uniqueIndex(
      "idx_project_manager_session_assignments_session_active"
    ).on(table.userId, table.sessionId, table.activeSlot)
  })
);

export const projectManagerCommands = sqliteTable(
  "project_manager_commands",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workItemId: text("work_item_id")
      .notNull()
      .references(() => projectManagerWorkItems.id, { onDelete: "cascade" }),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => projectManagerTaskAttempts.id, { onDelete: "cascade" }),
    assignmentId: text("assignment_id").references(() => projectManagerSessionAssignments.id, { onDelete: "set null" }),
    // Retains historical command ids without keeping a retired runtime table reference.
    approvalId: text("approval_id"),
    commandType: text("command_type").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    payloadDigest: text("payload_digest").notNull(),
    status: text("status").notNull().default("pending"),
    resultJson: text("result_json"),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp" })
  },
  (table) => ({
    idx_project_manager_commands_idempotency: uniqueIndex(
      "idx_project_manager_commands_idempotency"
    ).on(table.userId, table.attemptId, table.idempotencyKey),
    idx_project_manager_commands_attempt_created: index(
      "idx_project_manager_commands_attempt_created"
    ).on(table.userId, table.attemptId, table.createdAt)
  })
);

export const projectManagerAcceptanceResults = sqliteTable(
  "project_manager_acceptance_results",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workItemId: text("work_item_id")
      .notNull()
      .references(() => projectManagerWorkItems.id, { onDelete: "cascade" }),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => projectManagerTaskAttempts.id, { onDelete: "cascade" }),
    verdict: text("verdict").notNull(),
    criteriaJson: text("criteria_json").notNull().default("[]"),
    verificationJson: text("verification_json").notNull().default("[]"),
    evidenceRefsJson: text("evidence_refs_json").notNull().default("[]"),
    policyJson: text("policy_json").notNull().default("{}"),
    summary: text("summary"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_project_manager_acceptance_attempt: index("idx_project_manager_acceptance_attempt").on(
      table.userId,
      table.attemptId,
      table.createdAt
    )
  })
);

export const projectManagerWakeups = sqliteTable(
  "project_manager_wakeups",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workItemId: text("work_item_id")
      .notNull()
      .references(() => projectManagerWorkItems.id, { onDelete: "cascade" }),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => projectManagerTaskAttempts.id, { onDelete: "cascade" }),
    reasonClass: text("reason_class").notNull(),
    status: text("status").notNull().default("pending"),
    // Pending/claimed rows retain a slot; completion clears it so the same reason can wake again later.
    activeSlot: text("active_slot"),
    notBefore: integer("not_before", { mode: "timestamp" }).notNull(),
    claimToken: text("claim_token"),
    claimExpiresAt: integer("claim_expires_at", { mode: "timestamp" }),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp" })
  },
  (table) => ({
    idx_project_manager_wakeups_pending: uniqueIndex("idx_project_manager_wakeups_pending").on(
      table.userId,
      table.attemptId,
      table.reasonClass,
      table.activeSlot
    ),
    idx_project_manager_wakeups_attempt_due: index("idx_project_manager_wakeups_attempt_due").on(
      table.userId,
      table.attemptId,
      table.status,
      table.notBefore
    )
  })
);

export const sessionActivities = sqliteTable(
  "session_activities",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => sessions.id, { onDelete: "set null" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    type: text("type").notNull(),
    status: text("status").notNull().default("info"),
    message: text("message").notNull(),
    metadata: text("metadata"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date())
  },
  (table) => ({
    idx_session_activities_user_created: index("idx_session_activities_user_created").on(table.userId, table.createdAt),
    idx_session_activities_session: index("idx_session_activities_session").on(table.userId, table.sessionId),
    idx_session_activities_project: index("idx_session_activities_project").on(table.userId, table.projectId)
  })
);

// Migration 0061 enforces tenant ownership for nullable session/project
// references with triggers so parent deletion can retain historical rows.

// Retired: the session snapshot History module was removed (2026-11-15). The
// table stays declared only for migration continuity; nothing reads or writes it.
export const sessionSnapshots = sqliteTable(
  "session_snapshots",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => sessions.id, { onDelete: "set null" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    runtimeSessionName: text("runtime_session_name"),
    modelId: text("model_id"),
    configVersion: text("config_version"),
    metadata: text("metadata"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date())
  },
  (table) => ({
    idx_session_snapshots_user_created: index("idx_session_snapshots_user_created").on(table.userId, table.createdAt),
    idx_session_snapshots_session: index("idx_session_snapshots_session").on(table.userId, table.sessionId),
    idx_session_snapshots_project: index("idx_session_snapshots_project").on(table.userId, table.projectId)
  })
);

export const modelCostRates = sqliteTable(
  "model_cost_rates",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    modelId: text("model_id")
      .notNull()
      .references(() => modelProfiles.id, { onDelete: "cascade" }),
    hourlyRateUsd: real("hourly_rate_usd").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_model_cost_rates_user_model: uniqueIndex("idx_model_cost_rates_user_model").on(table.userId, table.modelId)
  })
);

export const userSettings = sqliteTable("user_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  theme: text("theme").notNull().default("light"),
  language: text("language").notNull().default("zh-CN"),
  modelId: text("model_id").references(() => modelProfiles.id),
  // Claude Code protocol routing (Gateway loopback Anthropic-compatible proxy).
  claudeRouteEnabled: integer("claude_route_enabled", { mode: "boolean" }).notNull().default(false),
  // EncryptedSecret JSON (master key) of the loopback route token; null until
  // routing is first enabled.
  claudeRouteToken: text("claude_route_token"),
  // Copilot agent thinking strength preference (off|low|medium|high); null
  // means "off". modelId above is the user's preferred Copilot model.
  copilotThinkingEffort: text("copilot_thinking_effort"),
  // Per-role Copilot models (migration 0156); null falls back to modelId. No FK:
  // a deleted/inactive profile is ignored at resolution time.
  copilotPlanModelId: text("copilot_plan_model_id"),
  copilotSubagentModelId: text("copilot_subagent_model_id"),
  // JSON array of canonical adapter ids in the user's preferred display order
  // (settings drag-sort); null means "no preference, use discovery order".
  adapterOrder: text("adapter_order"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
});

// Ordered Claude-route candidate list: position 1 is the primary target,
// later positions are failover candidates (migration 0143).
export const claudeRouteAssignments = sqliteTable("claude_route_assignments", {
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  providerProfileId: text("provider_profile_id").notNull().references(() => modelProviderProfiles.id, { onDelete: "cascade" }),
  credentialId: text("credential_id").notNull().references(() => providerCredentials.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(1),
  updatedAt: integer("updated_at").notNull()
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.providerProfileId] }),
  idx_claude_route_assignments_user_position: uniqueIndex("idx_claude_route_assignments_user_position").on(table.userId, table.position)
}));

export const integrationFeishuConfigs = sqliteTable(
  "integration_feishu_configs",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    emergencyDisabled: integer("emergency_disabled", { mode: "boolean" }).notNull().default(false),
    identityMode: text("identity_mode").notNull().default("unknown"),
    allowedChatIds: text("allowed_chat_ids").notNull().default("[]"),
    commandPrefix: text("command_prefix").notNull().default("/forgebadger"),
    appId: text("app_id"),
    appSecretEncrypted: text("app_secret_encrypted"),
    publicWebhookId: text("public_webhook_id"),
    publicWebhookEnabled: integer("public_webhook_enabled", { mode: "boolean" }).notNull().default(false),
    verificationTokenEncrypted: text("verification_token_encrypted"),
    eventEncryptKeyEncrypted: text("event_encrypt_key_encrypted"),
    webhookConfiguredAt: integer("webhook_configured_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_integration_feishu_configs_user: uniqueIndex("idx_integration_feishu_configs_user").on(table.userId),
    idx_integration_feishu_configs_public_webhook: uniqueIndex("idx_integration_feishu_configs_public_webhook").on(table.publicWebhookId)
  })
);

export const integrationFeishuUserMappings = sqliteTable(
  "integration_feishu_user_mappings",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    feishuUserId: text("feishu_user_id").notNull(),
    forgebadgerUserId: text("forgebadger_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    displayName: text("display_name"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_integration_feishu_user_mappings_feishu_user: uniqueIndex("idx_integration_feishu_user_mappings_feishu_user").on(
      table.userId,
      table.feishuUserId
    ),
    idx_integration_feishu_user_mappings_forgebadger_user: index("idx_integration_feishu_user_mappings_forgebadger_user").on(
      table.userId,
      table.forgebadgerUserId
    )
  })
);

export const integrationFeishuWebhookReplayEntries = sqliteTable(
  "integration_feishu_webhook_replay_entries",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    publicWebhookId: text("public_webhook_id").notNull(),
    replayKey: text("replay_key").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date())
  },
  (table) => ({
    idx_integration_feishu_webhook_replay_unique: uniqueIndex("idx_integration_feishu_webhook_replay_unique").on(
      table.userId,
      table.publicWebhookId,
      table.replayKey
    ),
    idx_integration_feishu_webhook_replay_expiry: index("idx_integration_feishu_webhook_replay_expiry").on(table.expiresAt)
  })
);

export const integrationFeishuWebhookRateWindows = sqliteTable(
  "integration_feishu_webhook_rate_windows",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    publicWebhookId: text("public_webhook_id").notNull(),
    scope: text("scope").notNull(),
    scopeId: text("scope_id").notNull(),
    windowStartedAt: integer("window_started_at", { mode: "timestamp" }).notNull(),
    count: integer("count").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_integration_feishu_webhook_rate_unique: uniqueIndex("idx_integration_feishu_webhook_rate_unique").on(
      table.userId,
      table.publicWebhookId,
      table.scope,
      table.scopeId
    )
  })
);

export const feishuChannelAccounts = sqliteTable(
  "feishu_channel_accounts",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    appId: text("app_id").notNull(),
    appSecretEncrypted: text("app_secret_encrypted").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    connectionState: text("connection_state").notNull().default("disabled"),
    lastConnectedAt: integer("last_connected_at", { mode: "timestamp" }),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    configRevision: integer("config_revision").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idxFeishuChannelAccountsUser: uniqueIndex("idx_feishu_channel_accounts_user").on(table.userId),
    idxFeishuChannelAccountsApp: uniqueIndex("idx_feishu_channel_accounts_app").on(table.userId, table.appId)
  })
);

export const telegramChannelAccounts = sqliteTable(
  "telegram_channel_accounts",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    botTokenEncrypted: text("bot_token_encrypted").notNull(),
    botUsername: text("bot_username"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    connectionState: text("connection_state").notNull().default("disabled"),
    lastConnectedAt: integer("last_connected_at", { mode: "timestamp" }),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    configRevision: integer("config_revision").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idxTelegramChannelAccountsUser: uniqueIndex("idx_telegram_channel_accounts_user").on(table.userId)
  })
);

export const integrationTelegramConfigs = sqliteTable(
  "integration_telegram_configs",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    emergencyDisabled: integer("emergency_disabled", { mode: "boolean" }).notNull().default(false),
    allowedChatIds: text("allowed_chat_ids").notNull().default("[]"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_integration_telegram_configs_user: uniqueIndex("idx_integration_telegram_configs_user").on(table.userId)
  })
);

export const feishuChannelInbox = sqliteTable(
  "feishu_channel_inbox",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => feishuChannelAccounts.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    messageId: text("message_id"),
    eventType: text("event_type").notNull(),
    laneKey: text("lane_key").notNull(),
    chatId: text("chat_id").notNull(),
    threadId: text("thread_id"),
    senderOpenId: text("sender_open_id"),
    contentEncrypted: text("content_encrypted").notNull(),
    status: text("status").notNull().default("pending"),
    notBefore: integer("not_before", { mode: "timestamp" }).notNull(),
    claimToken: text("claim_token"),
    claimExpiresAt: integer("claim_expires_at", { mode: "timestamp" }),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastErrorCode: text("last_error_code"),
    retentionUntil: integer("retention_until", { mode: "timestamp" }).notNull(),
    conversationId: text("conversation_id"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp" })
  },
  (table) => ({
    idxFeishuInboxEvent: uniqueIndex("idx_feishu_channel_inbox_event").on(table.userId, table.accountId, table.eventId),
    idxFeishuInboxDue: index("idx_feishu_channel_inbox_due").on(table.userId, table.status, table.notBefore),
    idxFeishuInboxLane: index("idx_feishu_channel_inbox_lane").on(table.userId, table.accountId, table.laneKey, table.createdAt)
  })
);

export const feishuChannelLogicalClaims = sqliteTable(
  "feishu_channel_logical_claims",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => feishuChannelAccounts.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull(),
    inboxId: text("inbox_id").notNull().references(() => feishuChannelInbox.id, { onDelete: "cascade" }),
    adoptedAt: integer("adopted_at", { mode: "timestamp" }).notNull()
  },
  (table) => ({
    idxFeishuLogicalMessage: uniqueIndex("idx_feishu_channel_logical_message").on(table.userId, table.accountId, table.messageId)
  })
);

export const feishuChannelOutbox = sqliteTable(
  "feishu_channel_outbox",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => feishuChannelAccounts.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    chatId: text("chat_id").notNull(),
    threadId: text("thread_id"),
    payloadEncrypted: text("payload_encrypted").notNull(),
    status: text("status").notNull().default("pending"),
    nextPartIndex: integer("next_part_index").notNull().default(0),
    providerMessageIds: text("provider_message_ids").notNull().default("[]"),
    notBefore: integer("not_before", { mode: "timestamp" }).notNull(),
    claimToken: text("claim_token"),
    claimExpiresAt: integer("claim_expires_at", { mode: "timestamp" }),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastErrorCode: text("last_error_code"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp" })
  },
  (table) => ({
    idxFeishuOutboxKey: uniqueIndex("idx_feishu_channel_outbox_key").on(table.userId, table.accountId, table.idempotencyKey),
    idxFeishuOutboxDue: index("idx_feishu_channel_outbox_due").on(table.userId, table.status, table.notBefore)
  })
);

export const feishuCardActions = sqliteTable(
  "feishu_card_actions",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => feishuChannelAccounts.id, { onDelete: "cascade" }),
    chatId: text("chat_id").notNull(),
    threadId: text("thread_id"),
    operatorOpenId: text("operator_open_id").notNull(),
    actionType: text("action_type").notNull(),
    resourceId: text("resource_id").notNull(),
    payloadDigest: text("payload_digest").notNull(),
    resourceRevision: integer("resource_revision").notNull(),
    permissionSnapshot: text("permission_snapshot").notNull(),
    nonce: text("nonce").notNull(),
    cardMessageId: text("card_message_id"),
    status: text("status").notNull().default("pending"),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    claimedAt: integer("claimed_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idxFeishuCardNonce: uniqueIndex("idx_feishu_card_nonce").on(table.userId, table.nonce),
    idxFeishuCardMessage: index("idx_feishu_card_message").on(table.userId, table.accountId, table.cardMessageId),
    idxFeishuCardExpiry: index("idx_feishu_card_expiry").on(table.userId, table.status, table.expiresAt)
  })
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id"),
    details: text("details"),
    ipAddress: text("ip_address"),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date())
  },
  (table) => ({
    idx_audit_logs_user_created: index("idx_audit_logs_user_created").on(table.userId, table.createdAt, table.id),
    idx_audit_logs_user_resource_created: index("idx_audit_logs_user_resource_created").on(
      table.userId,
      table.resourceType,
      table.resourceId,
      table.createdAt,
      table.id
    )
  })
);

export const tokenUsageRecords = sqliteTable(
  "token_usage_records",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    adapter: text("adapter").notNull(),
    sessionId: text("session_id"),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    projectPath: text("project_path").notNull().default(""),
    modelId: text("model_id"),
    requestId: text("request_id").notNull(),
    occurredAt: integer("occurred_at", { mode: "timestamp" }).notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    sourceFile: text("source_file").notNull(),
    watermark: text("watermark").notNull().default(""),
    createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date())
  },
  (table) => ({
    idx_token_usage_user_adapter_request: uniqueIndex("idx_token_usage_user_adapter_request").on(
      table.userId,
      table.adapter,
      table.requestId
    ),
    idx_token_usage_user_occurred: index("idx_token_usage_user_occurred").on(
      table.userId,
      table.occurredAt
    ),
    idx_token_usage_user_project_occurred: index("idx_token_usage_user_project_occurred").on(
      table.userId,
      table.projectPath,
      table.occurredAt
    )
  })
);

export const usageSyncCursors = sqliteTable(
  "usage_sync_cursors",
  {
    id: text("id").primaryKey().$defaultFn(() => randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    adapter: text("adapter").notNull(),
    watermark: text("watermark").notNull().default(""),
    updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
  },
  (table) => ({
    idx_usage_sync_cursors_user_adapter: uniqueIndex("idx_usage_sync_cursors_user_adapter").on(table.userId, table.adapter)
  })
);

// Portfolio Operations is an isolated canonical workflow domain. These Drizzle
// declarations mirror migration 0032 and remain isolated from retired persistence.
export const portfolioProjects = sqliteTable("portfolio_projects", {
  projectId: text("project_id").primaryKey(), userId: text("user_id").notNull(), ownerUserId: text("owner_user_id").notNull(),
  enrollmentStatus: text("enrollment_status").notNull().default("pending_evidence"), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ userProject: uniqueIndex("idx_portfolio_projects_user_project").on(table.userId, table.projectId), status: index("idx_portfolio_projects_user_status").on(table.userId, table.enrollmentStatus), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [projects.userId, projects.id] }).onDelete("cascade") }));

export const portfolioOperationRecords = sqliteTable("portfolio_operation_records", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), operation: text("operation").notNull(), idempotencyKey: text("idempotency_key").notNull(), payloadDigest: text("payload_digest").notNull(), resultJson: text("result_json").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => ({ uniqueOperation: uniqueIndex("idx_portfolio_operations_user_operation_key").on(table.userId, table.operation, table.idempotencyKey) }));

export const portfolioProjectDossiers = sqliteTable("portfolio_project_dossiers", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), objective: text("objective").notNull(), intendedOutcome: text("intended_outcome").notNull(), scopeJson: text("scope_json").notNull(), observedStateJson: text("observed_state_json").notNull(), projectionVersion: integer("projection_version").notNull().default(1), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ project: uniqueIndex("idx_portfolio_dossiers_user_project").on(table.userId, table.projectId), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade") }));

export const portfolioRequests = sqliteTable("portfolio_requests", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id"), requesterId: text("requester_id"), source: text("source").notNull(), sourceEventId: text("source_event_id"), requestText: text("request_text").notNull(), sourceMetadataJson: text("source_metadata_json").notNull(), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), correlationId: text("correlation_id").notNull(), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), receivedAt: integer("received_at", { mode: "timestamp" }).notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ idempotency: uniqueIndex("idx_portfolio_requests_user_idempotency").on(table.userId, table.idempotencyKey), sourceEvent: uniqueIndex("idx_portfolio_requests_source_event").on(table.userId, table.source, table.sourceEventId).where(sql`${table.sourceEventId} IS NOT NULL`), scope: index("idx_portfolio_requests_user_project_created").on(table.userId, table.projectId, table.createdAt), userProjectRequest: uniqueIndex("idx_portfolio_requests_user_project_id").on(table.userId, table.projectId, table.id), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade") }));

export const portfolioIntakeDecisions = sqliteTable("portfolio_intake_decisions", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), requestId: text("request_id").notNull(), selectedProjectId: text("selected_project_id"), candidateProjectIdsJson: text("candidate_project_ids_json").notNull(), scopeAssessment: text("scope_assessment").notNull(), producer: text("producer").notNull(), evidenceIdsJson: text("evidence_ids_json").notNull(), state: text("state").notNull().default("awaiting_owner"), projectionVersion: integer("projection_version").notNull().default(1), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ idempotency: uniqueIndex("idx_portfolio_intake_user_idempotency").on(table.userId, table.idempotencyKey), requestParent: foreignKey({ columns: [table.userId, table.requestId], foreignColumns: [portfolioRequests.userId, portfolioRequests.id] }).onDelete("cascade"), projectParent: foreignKey({ columns: [table.userId, table.selectedProjectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade") }));

export const portfolioWorkItems = sqliteTable("portfolio_work_items", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), requestId: text("request_id").notNull(), ownerUserId: text("owner_user_id").notNull(), title: text("title").notNull(), description: text("description"), acceptanceCriteriaJson: text("acceptance_criteria_json").notNull(), verificationRequirementsJson: text("verification_requirements_json").notNull(), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ idempotency: uniqueIndex("idx_portfolio_work_items_user_idempotency").on(table.userId, table.idempotencyKey), scope: index("idx_portfolio_work_items_user_project_state").on(table.userId, table.projectId, table.state), scopeIdentity: uniqueIndex("idx_portfolio_work_items_user_project_id").on(table.userId, table.projectId, table.id), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), requestParent: foreignKey({ columns: [table.userId, table.projectId, table.requestId], foreignColumns: [portfolioRequests.userId, portfolioRequests.projectId, portfolioRequests.id] }).onDelete("cascade") }));

export const portfolioTaskPackets = sqliteTable("portfolio_task_packets", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), workItemId: text("work_item_id").notNull(), packetVersion: integer("packet_version").notNull(), packetDigest: text("packet_digest").notNull(), skillVersion: text("skill_version").notNull(), sourceWorkItemVersion: integer("source_work_item_version").notNull(), dossierVersion: integer("dossier_version").notNull(), canonicalPacketJson: text("canonical_packet_json").notNull(), manifestVersion: text("manifest_version").notNull(), manifestDigest: text("manifest_digest").notNull(), createdBy: text("created_by").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => ({ userPacket: uniqueIndex("idx_portfolio_packets_user_id").on(table.userId, table.id), scopeIdentity: uniqueIndex("idx_portfolio_packets_user_project_work_item_id").on(table.userId, table.projectId, table.workItemId, table.id), version: uniqueIndex("idx_portfolio_packets_work_item_version").on(table.userId, table.workItemId, table.packetVersion), digest: uniqueIndex("idx_portfolio_packets_work_item_digest").on(table.userId, table.workItemId, table.packetDigest), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade") }));

export const portfolioTaskAttempts = sqliteTable("portfolio_task_attempts", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), workItemId: text("work_item_id").notNull(), requestId: text("request_id"), packetId: text("packet_id"), attemptNumber: integer("attempt_number").notNull(), sourceWorkItemVersion: integer("source_work_item_version").notNull(), packetVersion: integer("packet_version").notNull(), packetDigest: text("packet_digest").notNull(), adapter: text("adapter").notNull(), createdBy: text("created_by").notNull(), trackingEnabled: integer("tracking_enabled", { mode: "boolean" }).notNull().default(false), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(), completedAt: integer("completed_at", { mode: "timestamp" })
}, (table) => ({ number: uniqueIndex("idx_portfolio_attempts_work_item_number").on(table.userId, table.workItemId, table.attemptNumber), idempotency: uniqueIndex("idx_portfolio_attempts_user_idempotency").on(table.userId, table.idempotencyKey), scopeIdentity: uniqueIndex("idx_portfolio_attempts_user_project_work_item_id").on(table.userId, table.projectId, table.workItemId, table.id), projectIdentity: uniqueIndex("idx_portfolio_attempts_user_project_id").on(table.userId, table.projectId, table.id), packetParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.packetId], foreignColumns: [portfolioTaskPackets.userId, portfolioTaskPackets.projectId, portfolioTaskPackets.workItemId, portfolioTaskPackets.id] }).onDelete("cascade"), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), requestParent: foreignKey({ columns: [table.userId, table.projectId, table.requestId], foreignColumns: [portfolioRequests.userId, portfolioRequests.projectId, portfolioRequests.id] }).onDelete("cascade") }));

export const portfolioSessionAssignments = sqliteTable("portfolio_session_assignments", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), workItemId: text("work_item_id").notNull(), attemptId: text("attempt_id").notNull(), sessionId: text("session_id").notNull(), adapter: text("adapter").notNull(), leaseTokenDigest: text("lease_token_digest").notNull(), leaseGeneration: integer("lease_generation").notNull(), leaseExpiresAt: integer("lease_expires_at", { mode: "timestamp" }).notNull(), activeAttemptSlot: text("active_attempt_slot"), activeSessionSlot: text("active_session_slot"), releasedReason: text("released_reason"), projectionVersion: integer("projection_version").notNull().default(1), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(), releasedAt: integer("released_at", { mode: "timestamp" })
}, (table) => ({ attempt: uniqueIndex("idx_portfolio_assignment_attempt_active").on(table.userId, table.attemptId, table.activeAttemptSlot), session: uniqueIndex("idx_portfolio_assignment_session_active").on(table.userId, table.sessionId, table.activeSessionSlot), scopeIdentity: uniqueIndex("idx_portfolio_assignments_user_project_work_item_attempt_id").on(table.userId, table.projectId, table.workItemId, table.attemptId, table.id), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade"), sessionParent: foreignKey({ columns: [table.userId, table.projectId, table.sessionId], foreignColumns: [sessions.userId, sessions.projectId, sessions.id] }).onDelete("cascade") }));

export const portfolioActionIntents = sqliteTable("portfolio_action_intents", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), workItemId: text("work_item_id"), attemptId: text("attempt_id"), sessionId: text("session_id"), actionClass: text("action_class").notNull(), resourceScopeJson: text("resource_scope_json").notNull(), payloadDigest: text("payload_digest").notNull(), assignmentLeaseTokenDigest: text("assignment_lease_token_digest"), policyRule: text("policy_rule"), issuedAt: integer("issued_at", { mode: "timestamp" }).notNull(), expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => ({ scopeIdentity: uniqueIndex("idx_portfolio_action_intents_user_project_work_item_attempt_id").on(table.userId, table.projectId, table.workItemId, table.attemptId, table.id), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade"), sessionParent: foreignKey({ columns: [table.userId, table.projectId, table.sessionId], foreignColumns: [sessions.userId, sessions.projectId, sessions.id] }).onDelete("cascade") }));

export const portfolioExecutionAuthorizations = sqliteTable("portfolio_execution_authorizations", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), workItemId: text("work_item_id"), attemptId: text("attempt_id"), actionIntentId: text("action_intent_id").notNull(), authorizationTier: text("authorization_tier").notNull(), actionDigest: text("action_digest").notNull(), policyRule: text("policy_rule"), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(), consumedAt: integer("consumed_at", { mode: "timestamp" }), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ idempotency: uniqueIndex("idx_portfolio_authorization_user_idempotency").on(table.userId, table.idempotencyKey), scopeIdentity: uniqueIndex("idx_portfolio_authorizations_user_project_work_item_attempt_id").on(table.userId, table.projectId, table.workItemId, table.attemptId, table.id), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade"), actionIntentParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId, table.actionIntentId], foreignColumns: [portfolioActionIntents.userId, portfolioActionIntents.projectId, portfolioActionIntents.workItemId, portfolioActionIntents.attemptId, portfolioActionIntents.id] }).onDelete("cascade") }));

export const portfolioCommands = sqliteTable("portfolio_commands", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), workItemId: text("work_item_id").notNull(), attemptId: text("attempt_id").notNull(), assignmentId: text("assignment_id"), authorizationId: text("authorization_id"), actionIntentId: text("action_intent_id").notNull(), commandType: text("command_type").notNull(), payloadDigest: text("payload_digest").notNull(), state: text("state").notNull(), dispatchReceiptDigest: text("dispatch_receipt_digest"), observedAt: integer("observed_at", { mode: "timestamp" }), projectionVersion: integer("projection_version").notNull().default(1), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(), completedAt: integer("completed_at", { mode: "timestamp" })
}, (table) => ({ idempotency: uniqueIndex("idx_portfolio_commands_user_idempotency").on(table.userId, table.idempotencyKey), scopeIdentity: uniqueIndex("idx_portfolio_commands_user_project_work_item_attempt_id").on(table.userId, table.projectId, table.workItemId, table.attemptId, table.id), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade"), assignmentParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId, table.assignmentId], foreignColumns: [portfolioSessionAssignments.userId, portfolioSessionAssignments.projectId, portfolioSessionAssignments.workItemId, portfolioSessionAssignments.attemptId, portfolioSessionAssignments.id] }).onDelete("cascade"), authorizationParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId, table.authorizationId], foreignColumns: [portfolioExecutionAuthorizations.userId, portfolioExecutionAuthorizations.projectId, portfolioExecutionAuthorizations.workItemId, portfolioExecutionAuthorizations.attemptId, portfolioExecutionAuthorizations.id] }).onDelete("cascade"), actionIntentParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId, table.actionIntentId], foreignColumns: [portfolioActionIntents.userId, portfolioActionIntents.projectId, portfolioActionIntents.workItemId, portfolioActionIntents.attemptId, portfolioActionIntents.id] }).onDelete("cascade") }));
export const portfolioWorkerSignals = sqliteTable("portfolio_worker_signals", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), workItemId: text("work_item_id").notNull(), attemptId: text("attempt_id").notNull(), sessionId: text("session_id").notNull(), assignmentId: text("assignment_id").notNull(), commandId: text("command_id").notNull(), adapter: text("adapter").notNull(), signalType: text("signal_type").notNull(), leaseGeneration: integer("lease_generation").notNull(), packetDigest: text("packet_digest").notNull(), capabilityDigest: text("capability_digest").notNull(), state: text("state").notNull(), expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(), launchIssuedAt: integer("launch_issued_at", { mode: "timestamp" }), acknowledgedAt: integer("acknowledged_at", { mode: "timestamp" }), consumedAt: integer("consumed_at", { mode: "timestamp" }), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ commandType: uniqueIndex("idx_portfolio_worker_signal_command_type").on(table.userId, table.commandId, table.signalType), binding: index("idx_portfolio_worker_signal_binding").on(table.userId, table.attemptId, table.assignmentId, table.state, table.expiresAt), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade"), sessionParent: foreignKey({ columns: [table.userId, table.projectId, table.sessionId], foreignColumns: [sessions.userId, sessions.projectId, sessions.id] }).onDelete("cascade"), assignmentParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId, table.assignmentId], foreignColumns: [portfolioSessionAssignments.userId, portfolioSessionAssignments.projectId, portfolioSessionAssignments.workItemId, portfolioSessionAssignments.attemptId, portfolioSessionAssignments.id] }).onDelete("cascade"), commandParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId, table.commandId], foreignColumns: [portfolioCommands.userId, portfolioCommands.projectId, portfolioCommands.workItemId, portfolioCommands.attemptId, portfolioCommands.id] }).onDelete("cascade") }));

export const portfolioObservationProfiles = sqliteTable("portfolio_observation_profiles", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), status: text("status").notNull(), approvedRootPath: text("approved_root_path"), approvedRootDevice: integer("approved_root_device"), approvedRootInode: integer("approved_root_inode"), projectionVersion: integer("projection_version").notNull().default(1), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade") }));
export const portfolioObservationProbes = sqliteTable("portfolio_observation_probes", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), profileId: text("profile_id").notNull(), sourceCategory: text("source_category").notNull(), operation: text("operation").notNull(), rootRef: text("root_ref"), argumentsJson: text("arguments_json").notNull(), timeoutMs: integer("timeout_ms").notNull(), maxOutputBytes: integer("max_output_bytes").notNull(), redactionPolicy: text("redaction_policy").notNull(), freshnessMs: integer("freshness_ms").notNull(), enabled: integer("enabled", { mode: "boolean" }).notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ profileParent: foreignKey({ columns: [table.userId, table.profileId], foreignColumns: [portfolioObservationProfiles.userId, portfolioObservationProfiles.id] }).onDelete("cascade") }));
export const portfolioEvidence = sqliteTable("portfolio_evidence", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), requestId: text("request_id"), workItemId: text("work_item_id"), attemptId: text("attempt_id"), producer: text("producer").notNull(), sourceCategory: text("source_category").notNull(), observedAt: integer("observed_at", { mode: "timestamp" }).notNull(), collectedAt: integer("collected_at", { mode: "timestamp" }).notNull(), digest: text("digest").notNull(), redactedSummary: text("redacted_summary").notNull(), confidence: text("confidence").notNull(), freshness: text("freshness").notNull(), isBlocker: integer("is_blocker", { mode: "boolean" }).notNull(), verificationKey: text("verification_key"), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => ({
  idempotency: uniqueIndex("idx_portfolio_evidence_user_idempotency").on(table.userId, table.idempotencyKey),
  projectIdentity: uniqueIndex("idx_portfolio_evidence_user_project_id").on(table.userId, table.projectId, table.id),
  projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"),
  // Migration 0032 triggers bind a routed request's project to this project.
  requestParent: foreignKey({ columns: [table.userId, table.requestId], foreignColumns: [portfolioRequests.userId, portfolioRequests.id] }).onDelete("cascade"),
  workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"),
  attemptProjectParent: foreignKey({ columns: [table.userId, table.projectId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.id] }).onDelete("cascade"),
  attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade")
}));
export const portfolioCompletionCandidates = sqliteTable("portfolio_completion_candidates", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), requestId: text("request_id").notNull(), workItemId: text("work_item_id").notNull(), attemptId: text("attempt_id").notNull(), summary: text("summary").notNull(), evidenceIdsJson: text("evidence_ids_json").notNull(), state: text("state").notNull(), verifiedAt: integer("verified_at", { mode: "timestamp" }), projectionVersion: integer("projection_version").notNull().default(1), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ scopeIdentity: uniqueIndex("idx_portfolio_candidates_user_project_work_item_id").on(table.userId, table.projectId, table.workItemId, table.id), attemptIdentity: uniqueIndex("idx_portfolio_candidates_user_project_work_item_attempt_id").on(table.userId, table.projectId, table.workItemId, table.attemptId, table.id), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), requestParent: foreignKey({ columns: [table.userId, table.projectId, table.requestId], foreignColumns: [portfolioRequests.userId, portfolioRequests.projectId, portfolioRequests.id] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), attemptProjectParent: foreignKey({ columns: [table.userId, table.projectId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.id] }).onDelete("cascade"), attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade") }));
export const portfolioAcceptanceDecisions = sqliteTable("portfolio_acceptance_decisions", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), requestId: text("request_id").notNull(), workItemId: text("work_item_id").notNull(), attemptId: text("attempt_id").notNull(), candidateId: text("candidate_id").notNull(), decision: text("decision").notNull(), policyRule: text("policy_rule"), evidenceIdsJson: text("evidence_ids_json").notNull(), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), requestParent: foreignKey({ columns: [table.userId, table.projectId, table.requestId], foreignColumns: [portfolioRequests.userId, portfolioRequests.projectId, portfolioRequests.id] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), attemptProjectParent: foreignKey({ columns: [table.userId, table.projectId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.id] }).onDelete("cascade"), attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade"), candidateParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.candidateId], foreignColumns: [portfolioCompletionCandidates.userId, portfolioCompletionCandidates.projectId, portfolioCompletionCandidates.workItemId, portfolioCompletionCandidates.id] }).onDelete("cascade"), candidateAttemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId, table.candidateId], foreignColumns: [portfolioCompletionCandidates.userId, portfolioCompletionCandidates.projectId, portfolioCompletionCandidates.workItemId, portfolioCompletionCandidates.attemptId, portfolioCompletionCandidates.id] }).onDelete("cascade") }));
export const portfolioRiskSignals = sqliteTable("portfolio_risk_signals", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), workItemId: text("work_item_id"), attemptId: text("attempt_id"), evidenceId: text("evidence_id"), severity: text("severity").notNull(), rationale: text("rationale").notNull(), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => ({ projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), attemptProjectParent: foreignKey({ columns: [table.userId, table.projectId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.id] }).onDelete("cascade"), attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade"), evidenceParent: foreignKey({ columns: [table.userId, table.projectId, table.evidenceId], foreignColumns: [portfolioEvidence.userId, portfolioEvidence.projectId, portfolioEvidence.id] }).onDelete("cascade") }));
export const portfolioWorkflowWakeups = sqliteTable("portfolio_workflow_wakeups", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id").notNull(), workItemId: text("work_item_id").notNull(), attemptId: text("attempt_id").notNull(), reasonClass: text("reason_class").notNull(), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), dueAt: integer("due_at", { mode: "timestamp" }).notNull(), coalescingKey: text("coalescing_key").notNull(), activeSlot: text("active_slot"), claimToken: text("claim_token"), claimExpiresAt: integer("claim_expires_at", { mode: "timestamp" }), attemptCount: integer("attempt_count").notNull(), maxAttempts: integer("max_attempts").notNull(), lastErrorCode: text("last_error_code"), idempotencyKey: text("idempotency_key").notNull(), inputDigest: text("input_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(), completedAt: integer("completed_at", { mode: "timestamp" })
}, (table) => ({ userIdentity: uniqueIndex("idx_portfolio_wakeups_user_id").on(table.userId, table.id), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade"), workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"), attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade") }));
export const portfolioHeartbeatSettings = sqliteTable("portfolio_heartbeat_settings", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }), enabled: integer("enabled", { mode: "boolean" }).notNull().default(false), cadenceMinutes: integer("cadence_minutes"), projectionVersion: integer("projection_version").notNull().default(1), lastReconciledAt: integer("last_reconciled_at", { mode: "timestamp" }), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});
// Reconciliation claims are the sole Phase 5 scheduler authority. Wakeup
// claim_token fields remain legacy storage and are intentionally not projected.
export const portfolioReconciliationRuns = sqliteTable("portfolio_reconciliation_runs", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), source: text("source").notNull(), sourceRecordId: text("source_record_id").notNull(), idempotencySlot: text("idempotency_slot").notNull(), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), claimTokenDigest: text("claim_token_digest"), claimLeaseExpiresAt: integer("claim_lease_expires_at", { mode: "timestamp" }), attemptCount: integer("attempt_count").notNull().default(0), retryBudget: integer("retry_budget").notNull(), resultDigest: text("result_digest"), errorCode: text("error_code"), errorDigest: text("error_digest"), wakeupId: text("wakeup_id"), heartbeatUserId: text("heartbeat_user_id"), scheduledAt: integer("scheduled_at", { mode: "timestamp" }).notNull(), claimedAt: integer("claimed_at", { mode: "timestamp" }), completedAt: integer("completed_at", { mode: "timestamp" }), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({
  sourceSlot: uniqueIndex("idx_portfolio_reconciliation_source_slot").on(table.userId, table.source, table.sourceRecordId, table.idempotencySlot),
  leaseRecovery: index("idx_portfolio_reconciliation_user_state_lease").on(table.userId, table.state, table.claimLeaseExpiresAt),
  userParent: foreignKey({ columns: [table.userId], foreignColumns: [users.id] }).onDelete("cascade"),
  wakeupParent: foreignKey({ columns: [table.userId, table.wakeupId], foreignColumns: [portfolioWorkflowWakeups.userId, portfolioWorkflowWakeups.id] }).onDelete("cascade"),
  heartbeatParent: foreignKey({ columns: [table.heartbeatUserId], foreignColumns: [portfolioHeartbeatSettings.userId] }).onDelete("cascade"),
  sourceCheck: check("portfolio_reconciliation_source_shape", sql`(
    (${table.source} = 'wakeup' AND ${table.wakeupId} IS NOT NULL AND ${table.sourceRecordId} = ${table.wakeupId} AND ${table.heartbeatUserId} IS NULL)
    OR (${table.source} = 'heartbeat' AND ${table.heartbeatUserId} = ${table.userId} AND ${table.sourceRecordId} = ${table.heartbeatUserId} AND ${table.wakeupId} IS NULL)
  )`),
  stateCheck: check("portfolio_reconciliation_state", sql`${table.state} IN ('scheduled', 'claimed', 'completed', 'retry_scheduled', 'exhausted', 'cancelled', 'unknown')`),
  sourceCheckValue: check("portfolio_reconciliation_source", sql`${table.source} IN ('wakeup', 'heartbeat')`)
}));
export const portfolioProviderAccounts = sqliteTable("portfolio_provider_accounts", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), provider: text("provider").notNull(), providerAccountId: text("provider_account_id").notNull(), lifecycleState: text("lifecycle_state").notNull().default("verified"), handlerKind: text("handler_kind").notNull().default("portfolio"), auditSafeMetadataJson: text("audit_safe_metadata_json").notNull().default("{}"), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ globalAccount: uniqueIndex("idx_portfolio_provider_account_global").on(table.provider, table.providerAccountId), userAccount: uniqueIndex("idx_portfolio_provider_account_user_id").on(table.userId, table.id), handler: index("idx_portfolio_provider_account_handler").on(table.provider, table.handlerKind, table.lifecycleState) }));
export const portfolioChannelBindings = sqliteTable("portfolio_channel_bindings", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), provider: text("provider").notNull(), providerAccountId: text("provider_account_id"), externalIdentity: text("external_identity").notNull(), conversationId: text("conversation_id").notNull(), projectId: text("project_id"), isOwner: integer("is_owner", { mode: "boolean" }).notNull(), status: text("status").notNull(), projectionVersion: integer("projection_version").notNull().default(1), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ userIdentity: uniqueIndex("idx_portfolio_channel_bindings_user_id").on(table.userId, table.id), activeIdentity: uniqueIndex("idx_portfolio_channel_binding_active_identity").on(table.providerAccountId, table.externalIdentity, table.conversationId).where(sql`${table.status} = 'active'`), lookup: index("idx_portfolio_channel_binding_account_lookup").on(table.userId, table.providerAccountId, table.externalIdentity, table.conversationId, table.status), accountParent: foreignKey({ columns: [table.userId, table.providerAccountId], foreignColumns: [portfolioProviderAccounts.userId, portfolioProviderAccounts.id] }).onDelete("cascade"), projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("cascade") }));
export const portfolioChannelAllowedConversations = sqliteTable("portfolio_channel_allowed_conversations", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), providerAccountId: text("provider_account_id").notNull(), bindingId: text("binding_id").notNull(), conversationId: text("conversation_id").notNull(), status: text("status").notNull().default("active"), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ active: uniqueIndex("idx_portfolio_channel_allowed_active").on(table.providerAccountId, table.bindingId, table.conversationId).where(sql`${table.status} = 'active'`), accountParent: foreignKey({ columns: [table.userId, table.providerAccountId], foreignColumns: [portfolioProviderAccounts.userId, portfolioProviderAccounts.id] }).onDelete("cascade"), bindingParent: foreignKey({ columns: [table.userId, table.bindingId], foreignColumns: [portfolioChannelBindings.userId, portfolioChannelBindings.id] }).onDelete("cascade") }));
export const portfolioFeishuIngressEvents = sqliteTable("portfolio_feishu_ingress_events", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), providerAccountId: text("provider_account_id").notNull(), providerEventId: text("provider_event_id").notNull(), transport: text("transport").notNull(), handlerKind: text("handler_kind").notNull(), eventDigest: text("event_digest").notNull(), state: text("state").notNull(), rejectionCode: text("rejection_code"), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ event: uniqueIndex("idx_portfolio_feishu_ingress_event").on(table.providerAccountId, table.providerEventId), accountParent: foreignKey({ columns: [table.userId, table.providerAccountId], foreignColumns: [portfolioProviderAccounts.userId, portfolioProviderAccounts.id] }).onDelete("cascade") }));
export const portfolioChannelActions = sqliteTable("portfolio_channel_actions", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), bindingId: text("binding_id").notNull(), recordType: text("record_type").notNull(), recordId: text("record_id").notNull(), actionType: text("action_type").notNull(), payloadDigest: text("payload_digest").notNull(), recordVersion: integer("record_version"), ownerUserId: text("owner_user_id"), signatureDigest: text("signature_digest"), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(), consumedAt: integer("consumed_at", { mode: "timestamp" }), idempotencyKey: text("idempotency_key").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => ({ idempotency: uniqueIndex("idx_portfolio_channel_action_idempotency").on(table.userId, table.bindingId, table.idempotencyKey), signature: uniqueIndex("idx_portfolio_channel_action_signature").on(table.signatureDigest).where(sql`${table.signatureDigest} IS NOT NULL`), bindingParent: foreignKey({ columns: [table.userId, table.bindingId], foreignColumns: [portfolioChannelBindings.userId, portfolioChannelBindings.id] }).onDelete("cascade") }));
export const portfolioDeliveryRecords = sqliteTable("portfolio_delivery_records", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), bindingId: text("binding_id").notNull(), factId: text("fact_id"), eventType: text("event_type").notNull(), eventVersion: integer("event_version").notNull(), summaryJson: text("summary_json").notNull(), state: text("state").notNull(), projectionVersion: integer("projection_version").notNull().default(1), attemptCount: integer("attempt_count").notNull(), nextAttemptAt: integer("next_attempt_at", { mode: "timestamp" }).notNull(), claimToken: text("claim_token"), claimExpiresAt: integer("claim_expires_at", { mode: "timestamp" }), providerResultJson: text("provider_result_json"), canonicalRecordType: text("canonical_record_type"), canonicalRecordId: text("canonical_record_id"), canonicalRecordVersion: integer("canonical_record_version"), providerResultDigest: text("provider_result_digest"), providerErrorCode: text("provider_error_code"), idempotencyKey: text("idempotency_key").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull(), updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(), completedAt: integer("completed_at", { mode: "timestamp" })
}, (table) => ({ canonicalTarget: uniqueIndex("idx_portfolio_delivery_canonical_target").on(table.userId, table.bindingId, table.canonicalRecordType, table.canonicalRecordId, table.canonicalRecordVersion).where(sql`${table.canonicalRecordType} IS NOT NULL`), due: index("idx_portfolio_delivery_due").on(table.userId, table.state, table.nextAttemptAt), bindingParent: foreignKey({ columns: [table.userId, table.bindingId], foreignColumns: [portfolioChannelBindings.userId, portfolioChannelBindings.id] }).onDelete("cascade") }));
export const portfolioFeishuCommandIntents = sqliteTable("portfolio_feishu_command_intents", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), channelActionId: text("channel_action_id").notNull(), bindingId: text("binding_id").notNull(), canonicalRecordType: text("canonical_record_type").notNull(), canonicalRecordId: text("canonical_record_id").notNull(), canonicalRecordVersion: integer("canonical_record_version").notNull(), factId: text("fact_id"), commandType: text("command_type").notNull(), state: text("state").notNull().default("pending"), createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => ({ action: uniqueIndex("idx_portfolio_feishu_command_action").on(table.channelActionId), bindingParent: foreignKey({ columns: [table.userId, table.bindingId], foreignColumns: [portfolioChannelBindings.userId, portfolioChannelBindings.id] }).onDelete("cascade"), actionParent: foreignKey({ columns: [table.channelActionId], foreignColumns: [portfolioChannelActions.id] }).onDelete("cascade") }));
export const portfolioFacts = sqliteTable("portfolio_facts", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), projectId: text("project_id"), requestId: text("request_id"), workItemId: text("work_item_id"), attemptId: text("attempt_id"), recordType: text("record_type").notNull(), recordId: text("record_id").notNull(), factType: text("fact_type").notNull(), correlationId: text("correlation_id"), idempotencyKey: text("idempotency_key"), payloadJson: text("payload_json").notNull(), payloadDigest: text("payload_digest").notNull(), createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => ({
  // Facts are an immutable ledger; a project with recorded facts cannot be deleted.
  projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [portfolioProjects.userId, portfolioProjects.projectId] }).onDelete("restrict"),
  // Unprojected request facts retain user/request validation; project-bound facts add the exact scope FK.
  requestParent: foreignKey({ columns: [table.userId, table.requestId], foreignColumns: [portfolioRequests.userId, portfolioRequests.id] }).onDelete("cascade"),
  scopedRequestParent: foreignKey({ columns: [table.userId, table.projectId, table.requestId], foreignColumns: [portfolioRequests.userId, portfolioRequests.projectId, portfolioRequests.id] }).onDelete("cascade"),
  workItemParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId], foreignColumns: [portfolioWorkItems.userId, portfolioWorkItems.projectId, portfolioWorkItems.id] }).onDelete("cascade"),
  attemptProjectParent: foreignKey({ columns: [table.userId, table.projectId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.id] }).onDelete("cascade"),
  attemptParent: foreignKey({ columns: [table.userId, table.projectId, table.workItemId, table.attemptId], foreignColumns: [portfolioTaskAttempts.userId, portfolioTaskAttempts.projectId, portfolioTaskAttempts.workItemId, portfolioTaskAttempts.id] }).onDelete("cascade")
}));

// ---------------------------------------------------------------------------
// Historical Copilot/DSH table declarations retained for migration continuity
// and the separately authorized backup/restore procedure only. No live route,
// repository, scheduler, event, or runtime may import these declarations.
// ---------------------------------------------------------------------------

export const copilotConversations = sqliteTable("copilot_conversations", {
  channelOwned: integer('channel_owned').notNull().default(0),
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id"),
  title: text("title"),
  status: text("status").notNull().default("active"),
  // Copilot interaction mode (migration 0156): plan = read-only planning, execute = default.
  mode: text("mode", { enum: ["plan", "execute"] }).notNull().default("execute"),
  // Rolling context-compression summary (see migration 0042): accumulated digest
  // of messages up to summaryCoveredSequence, used to keep long chats in context.
  summary: text("summary"),
  summaryCoveredSequence: integer("summary_covered_sequence"),
  lastSummaryAt: integer("last_summary_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({
  userLookup: index("idx_copilot_conversations_user_updated").on(table.userId, table.updatedAt),
  tenant: uniqueIndex("idx_copilot_conversation_tenant").on(table.userId,table.id),
  projectLookup: index("idx_copilot_conversation_project").on(table.userId,table.projectId),
  modeCheck: check("copilot_conversations_mode_check", sql`${table.mode} IN ('plan', 'execute')`)
}));

export const copilotMessages = sqliteTable("copilot_messages", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  conversationId: text("conversation_id").notNull().references(() => copilotConversations.id, { onDelete: "cascade" }),
  runId: text("run_id"),
  stepId: text("step_id"),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // user | assistant | tool
  kind: text("kind").notNull(), // text | tool_call | tool_result | pending_action | error
  content: text("content").notNull(),
  toolName: text("tool_name"),
  toolInputJson: text("tool_input_json"),
  /** Provider-assigned tool call id; pairs tool_call with tool_result in the UI. */
  toolCallId: text("tool_call_id"),
  sequence: integer("sequence").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date())
}, (table) => ({ conversationLookup: index("idx_copilot_messages_conversation_seq").on(table.conversationId, table.sequence), userLookup: index("idx_copilot_messages_user_created").on(table.userId, table.createdAt), toolCallLookup: index("idx_copilot_messages_tool_call_id").on(table.toolCallId) }));

export const copilotRuns = sqliteTable("copilot_runs", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  conversationId: text("conversation_id").notNull().references(() => copilotConversations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("pending"), // pending | running | awaiting_approval | completed | cancelled | failed
  executionPhase: text('execution_phase').notNull().default('queued'),
  phaseStartedAt: integer('phase_started_at'),
  approvalWaitMs: integer('approval_wait_ms').notNull().default(0),
  approvalWaitStartedAt: integer('approval_wait_started_at'),
  runtimeVersion: integer("runtime_version").notNull().default(0),
  source: text("source").notNull().default("user"),
  clientRequestId: text('client_request_id'),
  requestDigest: text('request_digest'),
  inputJson: text("input_json").notNull().default("{}"),
  maxSteps: integer("max_steps").notNull().default(16),
  stopReason: text("stop_reason"),
  revision: integer("revision").notNull().default(0),
  leaseOwner: text("lease_owner"),
  leaseExpiresAt: integer("lease_expires_at"),
  fence: integer("fence").notNull().default(0),
  provider: text("provider"),
  model: text("model"),
  steps: integer("steps").notNull().default(0),
  error: text("error"),
  goalId: text("goal_id"),
  startedAt: integer("started_at", { mode: "timestamp" }),
  completedAt: integer("completed_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({ requestIdentity: uniqueIndex("idx_copilot_request_identity").on(table.userId,table.conversationId,table.clientRequestId).where(sql`${table.clientRequestId} IS NOT NULL`), tenantIdentity: uniqueIndex("idx_copilot_run_tenant").on(table.userId,table.id), activeConversation: uniqueIndex("idx_copilot_active_conversation").on(table.userId,table.conversationId).where(sql`${table.runtimeVersion} = 1 AND ${table.status} IN ('pending','running','awaiting_approval')`), conversationLookup: index("idx_copilot_runs_conversation_created").on(table.conversationId, table.createdAt), userLookup: index("idx_copilot_runs_user_created").on(table.userId, table.createdAt), goalLookup: index("idx_copilot_runs_goal").on(table.goalId) }));

// ---------------------------------------------------------------------------
// Copilot Goal mode (live): goal-driven multi-run execution. The goal store
// service owns these tables through parameterized raw SQL; the declarations
// exist for migration generation, exactly like the historical Copilot tables.
// ---------------------------------------------------------------------------

export const copilotGoals = sqliteTable("copilot_goals", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  conversationId: text("conversation_id").notNull().references(() => copilotConversations.id, { onDelete: "cascade" }),
  projectId: text("project_id"),
  title: text("title").notNull(),
  spec: text("spec").notNull(),
  status: text("status").notNull().default("active"), // active | paused | completed | blocked | cancelled
  blockedReason: text("blocked_reason"),
  pendingQuestion: text("pending_question"),
  grantsJson: text("grants_json").notNull().default("[]"),
  workspaceKind: text("workspace_kind"), // copy | worktree
  workspacePath: text("workspace_path"),
  workspaceBranch: text("workspace_branch"),
  workspaceBaseCommit: text("workspace_base_commit"),
  workspaceTargetBranch: text("workspace_target_branch"),
  // 0 = single-run plan execution goal: pauses after each settled run instead of auto-continuing (migration 0156).
  autoContinue: integer("auto_continue").notNull().default(1),
  singleRunRequestId: text("single_run_request_id"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
  completedAt: integer("completed_at", { mode: "timestamp" })
}, (table) => ({
  tenant: uniqueIndex("idx_copilot_goal_tenant").on(table.userId, table.id),
  conversationLookup: index("idx_copilot_goals_conversation").on(table.userId, table.conversationId),
  autoContinueCheck: check("copilot_goals_auto_continue_check", sql`${table.autoContinue} IN (0, 1)`)
}));

export const copilotGoalTasks = sqliteTable("copilot_goal_tasks", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  goalId: text("goal_id").notNull(),
  seq: integer("seq").notNull(),
  description: text("description").notNull(),
  status: text("status").notNull().default("pending"), // pending | in_progress | passes | failed | cancelled
  evidence: text("evidence"),
  verifyCommand: text("verify_command"),
  verifiedAt: integer("verified_at"),
  verifyExitCode: integer("verify_exit_code"),
  dispatchedSessionId: text("dispatched_session_id"),
  dispatchStatus: text("dispatch_status"), // running | completed | failed | ended
  dispatchUpdatedAt: integer("dispatch_updated_at"),
  workItemId: text("work_item_id"), // linked project board work item
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({ goalSeq: uniqueIndex("idx_copilot_goal_tasks_goal_seq").on(table.goalId, table.seq), workItem: uniqueIndex("idx_copilot_goal_tasks_work_item").on(table.userId, table.goalId, table.workItemId).where(sql`${table.workItemId} IS NOT NULL`), goalParent: foreignKey({ columns: [table.userId, table.goalId], foreignColumns: [copilotGoals.userId, copilotGoals.id] }).onDelete("cascade") }));

export const copilotGoalJournal = sqliteTable("copilot_goal_journal", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  goalId: text("goal_id").notNull(),
  runId: text("run_id"),
  note: text("note").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date())
}, (table) => ({ goalCreated: index("idx_copilot_goal_journal_goal_created").on(table.goalId, table.createdAt), goalParent: foreignKey({ columns: [table.userId, table.goalId], foreignColumns: [copilotGoals.userId, copilotGoals.id] }).onDelete("cascade") }));

// ---------------------------------------------------------------------------
// Fleet (migration 0154): a standing per-project agent team. FleetStore owns
// these tables through parameterized raw SQL; timestamps are epoch ms.
// ---------------------------------------------------------------------------

export const fleets = sqliteTable("fleets", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  title: text("title").notNull(),
  instructions: text("instructions").notNull().default(""),
  status: text("status").notNull().default("active"), // active | paused
  pausedReason: text("paused_reason"),
  idleLeadRuns: integer("idle_lead_runs").notNull().default(0),
  grantsJson: text("grants_json").notNull().default("[]"),
  workspaceKind: text("workspace_kind"), // copy | worktree
  workspacePath: text("workspace_path"),
  workspaceBranch: text("workspace_branch"),
  workspaceBaseCommit: text("workspace_base_commit"),
  workspaceTargetBranch: text("workspace_target_branch"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull()
}, (table) => ({
  tenant: uniqueIndex("idx_fleets_tenant").on(table.userId, table.id),
  project: uniqueIndex("idx_fleets_project").on(table.userId, table.projectId),
  conversation: index("idx_fleets_conversation").on(table.userId, table.conversationId),
  projectParent: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [projects.userId, projects.id] }).onDelete("cascade"),
  conversationParent: foreignKey({ columns: [table.userId, table.conversationId], foreignColumns: [copilotConversations.userId, copilotConversations.id] }).onDelete("cascade"),
  statusCheck: check("fleets_status_check", sql`${table.status} IN ('active','paused')`),
  workspaceKindCheck: check("fleets_workspace_kind_check", sql`${table.workspaceKind} IS NULL OR ${table.workspaceKind} IN ('copy','worktree')`)
}));

export const fleetTasks = sqliteTable("fleet_tasks", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  fleetId: text("fleet_id").notNull(),
  seq: integer("seq").notNull(),
  description: text("description").notNull(),
  details: text("details"),
  status: text("status").notNull().default("pending"), // pending | in_progress | passes | failed | cancelled
  evidence: text("evidence"),
  verifyCommand: text("verify_command"),
  verifiedAt: integer("verified_at"),
  verifyExitCode: integer("verify_exit_code"),
  dispatchedSessionId: text("dispatched_session_id"),
  dispatchStatus: text("dispatch_status"), // running | completed | failed | ended
  dispatchUpdatedAt: integer("dispatch_updated_at"),
  memberId: text("member_id"),
  fileScopeJson: text("file_scope_json"),
  holdQuestion: text("hold_question"),
  holdAskedAt: integer("hold_asked_at"),
  workItemId: text("work_item_id"),
  createdBy: text("created_by").notNull().default("lead"), // owner | lead
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull()
}, (table) => ({
  seq: uniqueIndex("idx_fleet_tasks_seq").on(table.userId, table.fleetId, table.seq),
  workItem: uniqueIndex("idx_fleet_tasks_work_item").on(table.userId, table.fleetId, table.workItemId).where(sql`${table.workItemId} IS NOT NULL`),
  session: index("idx_fleet_tasks_session").on(table.userId, table.dispatchedSessionId).where(sql`${table.dispatchedSessionId} IS NOT NULL`),
  fleetParent: foreignKey({ columns: [table.userId, table.fleetId], foreignColumns: [fleets.userId, fleets.id] }).onDelete("cascade"),
  statusCheck: check("fleet_tasks_status_check", sql`${table.status} IN ('pending','in_progress','passes','failed','cancelled')`),
  dispatchCheck: check("fleet_tasks_dispatch_status_check", sql`${table.dispatchStatus} IS NULL OR ${table.dispatchStatus} IN ('running','completed','failed','ended')`),
  createdByCheck: check("fleet_tasks_created_by_check", sql`${table.createdBy} IN ('owner','lead')`)
}));

export const fleetEvents = sqliteTable("fleet_events", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  fleetId: text("fleet_id").notNull(),
  kind: text("kind").notNull(),
  taskId: text("task_id"),
  dedupeKey: text("dedupe_key").notNull(),
  payloadJson: text("payload_json").notNull().default("{}"),
  status: text("status").notNull().default("pending"), // pending | claimed | done | failed
  runId: text("run_id"),
  attemptCount: integer("attempt_count").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  claimedAt: integer("claimed_at"),
  processedAt: integer("processed_at")
}, (table) => ({
  dedupe: uniqueIndex("idx_fleet_events_dedupe").on(table.fleetId, table.dedupeKey),
  byStatus: index("idx_fleet_events_status").on(table.userId, table.fleetId, table.status, table.createdAt),
  byRun: index("idx_fleet_events_run").on(table.userId, table.runId).where(sql`${table.runId} IS NOT NULL`),
  fleetParent: foreignKey({ columns: [table.userId, table.fleetId], foreignColumns: [fleets.userId, fleets.id] }).onDelete("cascade"),
  statusCheck: check("fleet_events_status_check", sql`${table.status} IN ('pending','claimed','done','failed')`)
}));

export const fleetTimers = sqliteTable("fleet_timers", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  fleetId: text("fleet_id").notNull(),
  taskId: text("task_id"),
  dueAt: integer("due_at").notNull(),
  note: text("note").notNull(),
  status: text("status").notNull().default("pending"), // pending | fired | cancelled
  createdAt: integer("created_at").notNull(),
  firedAt: integer("fired_at")
}, (table) => ({
  due: index("idx_fleet_timers_due").on(table.status, table.dueAt),
  byFleet: index("idx_fleet_timers_fleet").on(table.userId, table.fleetId, table.status),
  fleetParent: foreignKey({ columns: [table.userId, table.fleetId], foreignColumns: [fleets.userId, fleets.id] }).onDelete("cascade"),
  statusCheck: check("fleet_timers_status_check", sql`${table.status} IN ('pending','fired','cancelled')`)
}));

export const fleetNotes = sqliteTable("fleet_notes", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  fleetId: text("fleet_id").notNull(),
  scope: text("scope").notNull(), // fleet | task | member
  refId: text("ref_id").notNull().default(""),
  body: text("body").notNull(),
  updatedAt: integer("updated_at").notNull()
}, (table) => ({
  ref: uniqueIndex("idx_fleet_notes_ref").on(table.fleetId, table.scope, table.refId),
  fleetParent: foreignKey({ columns: [table.userId, table.fleetId], foreignColumns: [fleets.userId, fleets.id] }).onDelete("cascade"),
  scopeCheck: check("fleet_notes_scope_check", sql`${table.scope} IN ('fleet','task','member')`)
}));

export const fleetJournal = sqliteTable("fleet_journal", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  fleetId: text("fleet_id").notNull(),
  runId: text("run_id"),
  taskId: text("task_id"),
  note: text("note").notNull(),
  createdAt: integer("created_at").notNull()
}, (table) => ({
  created: index("idx_fleet_journal_created").on(table.userId, table.fleetId, table.createdAt),
  fleetParent: foreignKey({ columns: [table.userId, table.fleetId], foreignColumns: [fleets.userId, fleets.id] }).onDelete("cascade")
}));

export const copilotPendingActions = sqliteTable("copilot_pending_actions", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  runId: text("run_id").notNull().references(() => copilotRuns.id, { onDelete: "cascade" }),
  stepId: text("step_id"),
  toolCallId: text("tool_call_id"),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tool: text("tool").notNull(),
  inputJson: text("input_json").notNull(),
  inputDigest: text("input_digest").notNull(),
  status: text("status").notNull().default("pending"), // pending | approved | rejected | expired
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  decidedAt: integer("decided_at", { mode: "timestamp" }),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({ stepIdentity: uniqueIndex("idx_copilot_action_step").on(table.userId,table.stepId), runLookup: index("idx_copilot_pending_actions_run").on(table.runId, table.status), userLookup: index("idx_copilot_pending_actions_user_status").on(table.userId, table.status) }));

export const copilotMemory = sqliteTable("copilot_memory", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  conversationId: text("conversation_id"),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  scope: text("scope").notNull(), // global | project | session
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  kind: text("kind").notNull(), // fact | preference | decision | project_note
  text: text("text").notNull(),
  metadataJson: text("metadata_json").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({ tenantId: uniqueIndex("idx_copilot_memory_tenant_id").on(table.userId, table.id), userScope: index("idx_copilot_memory_user_scope").on(table.userId, table.scope, table.createdAt), userProject: index("idx_copilot_memory_user_project").on(table.userId, table.projectId, table.createdAt) }));

export const copilotOperationLog = sqliteTable("copilot_operation_log", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  operation: text("operation").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  payloadDigest: text("payload_digest").notNull(),
  resultJson: text("result_json"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date())
}, (table) => ({ idempotency: uniqueIndex("idx_copilot_operation_user_op_key").on(table.userId, table.operation, table.idempotencyKey) }));

// Scheduled Copilot automations: natural-language prompts that run on a
// schedule (cron / interval / once) and deliver their result to the owner's
// conversation + notifications. Runs are claimed via a lease (claim_token /
// claim_expires_at) so overlapping ticks never double-execute a slot.
export const copilotAutomations = sqliteTable("copilot_automations", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  status: text("status").notNull().default("draft"), // draft | enabled | paused
  scopeType: text("scope_type").notNull(),           // global | project
  scopePolicy: text("scope_policy").notNull(),       // JSON: { projectIds?: string[] }
  prompt: text("prompt").notNull(),
  scheduleKind: text("schedule_kind").notNull(),     // cron | interval | once
  scheduleExpression: text("schedule_expression").notNull(), // cron expr / minutes / ISO ts
  timezone: text("timezone").notNull().default("UTC"),
  deliveryPlan: text("delivery_plan").notNull(),     // JSON: { notify: boolean, conversation: boolean }
  authoritySnapshot: text("authority_snapshot").notNull(), // JSON: { readOnly: true, tools: string[] }
  revision: integer("revision").notNull().default(1),
  nextRunAt: integer("next_run_at", { mode: "timestamp" }),
  lastRunAt: integer("last_run_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({
  userStatus: index("idx_copilot_automations_user_status").on(table.userId, table.status, table.nextRunAt)
}));

export const copilotAutomationRuns = sqliteTable("copilot_automation_runs", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  automationId: text("automation_id").notNull().references(() => copilotAutomations.id, { onDelete: "cascade" }),
  executionId: text("execution_id"),
  scheduledSlot: text("scheduled_slot").notNull(),
  triggerKind: text("trigger_kind").notNull(), // schedule | manual
  status: text("status").notNull().default("pending"), // pending | claimed | running | completed | failed | cancelled
  notBefore: integer("not_before", { mode: "timestamp" }).notNull(),
  claimToken: text("claim_token"),
  claimExpiresAt: integer("claim_expires_at", { mode: "timestamp" }),
  attemptCount: integer("attempt_count").notNull().default(0),
  scopeSnapshot: text("scope_snapshot"),
  generatedContentEncrypted: text("generated_content_encrypted"),
  lastErrorCode: text("last_error_code"),
  lastErrorMessage: text("last_error_message"),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date()),
  completedAt: integer("completed_at", { mode: "timestamp" })
}, (table) => ({
  slotUnique: uniqueIndex("idx_copilot_automation_run_slot").on(table.userId, table.automationId, table.scheduledSlot),
  executionUnique: uniqueIndex("idx_copilot_automation_execution").on(table.userId, table.executionId),
  due: index("idx_copilot_automation_run_due").on(table.userId, table.status, table.notBefore)
}));

export const copilotAutomationSuggestions = sqliteTable("copilot_automation_suggestions", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  source: text("source").notNull(), // catalog
  dedupKey: text("dedup_key").notNull(),
  status: text("status").notNull().default("pending"), // pending | accepted | dismissed
  jobSpec: text("job_spec").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({
  dedup: uniqueIndex("idx_copilot_automation_suggestion_dedup").on(table.userId, table.dedupKey)
}));

// Per-user Copilot tool switches (live; accessed through CopilotToolPreferenceRepository raw SQL).
export const copilotToolPreferences = sqliteTable("copilot_tool_preferences", {
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  toolName: text("tool_name").notNull(),
  enabled: integer("enabled").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()).$onUpdateFn(() => new Date())
}, (table) => ({
  pk_copilot_tool_preferences: primaryKey({ columns: [table.userId, table.toolName] }),
  idx_copilot_tool_preferences_user: index("idx_copilot_tool_preferences_user").on(table.userId)
}));

// Auth sessions replace the long-lived bearer JWT for console sign-in. The
// token itself is opaque (random 256-bit, base64url); only its SHA-256 is
// stored. Expiry slides with activity (expiresAt) and is hard-capped by
// absoluteExpiresAt so a stolen token dies even under continuous use.
export const authSessions = sqliteTable("auth_sessions", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  absoluteExpiresAt: integer("absolute_expires_at", { mode: "timestamp" }).notNull(),
  userAgent: text("user_agent")
}, (table) => ({
  idx_auth_sessions_user_last_seen: index("idx_auth_sessions_user_last_seen").on(table.userId, table.lastSeenAt),
  idx_auth_sessions_expires: index("idx_auth_sessions_expires").on(table.expiresAt)
}));

// External MCP tokens. CLI-dispatch tokens have a required expiry and root;
// legacy read/operate tokens remain revocable without scheduled expiry.
export const mcpAccessTokens = sqliteTable("mcp_access_tokens", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  scopes: text("scopes").notNull().default('["read"]'),
  allowedRoot: text("allowed_root"),
  allowedProjects: text("allowed_projects"),
  expiresAt: integer("expires_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  lastUsedAt: integer("last_used_at", { mode: "timestamp" }),
  revokedAt: integer("revoked_at", { mode: "timestamp" })
}, (table) => ({
  idx_mcp_access_tokens_user: index("idx_mcp_access_tokens_user").on(table.userId, table.createdAt)
}));

// One-time invite codes for the invite-only registration mode. Codes are
// short-lived plain values an admin hands to a teammate; redemption is
// recorded by usedByUserId/usedAt.
export const authInvites = sqliteTable("auth_invites", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  code: text("code").notNull().unique(),
  createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  usedByUserId: text("used_by_user_id").references(() => users.id, { onDelete: "set null" }),
  usedAt: integer("used_at", { mode: "timestamp" })
}, (table) => ({
  idx_auth_invites_created_by: index("idx_auth_invites_created_by").on(table.createdByUserId)
}));

export const copilotRunSteps = sqliteTable("copilot_run_steps", {
 id: text("id").primaryKey(), userId: text("user_id").notNull().references(() => users.id, {onDelete:"cascade"}),
 runId: text("run_id").notNull(), ordinal: integer("ordinal").notNull(), kind: text("kind").notNull(),
 status: text("status").notNull().default("pending"), toolCallId: text("tool_call_id"), toolName: text("tool_name"),
 inputJson: text("input_json"), inputDigest: text("input_digest"), resultJson: text("result_json"), effect: text("effect").notNull().default("read"),
 attempt: integer("attempt").notNull().default(0), fence: integer("fence").notNull().default(0),
 startedAt: integer("started_at"), completedAt: integer("completed_at")
}, table => ({
 owner: foreignKey({columns:[table.userId,table.runId],foreignColumns:[copilotRuns.userId,copilotRuns.id]}).onDelete("cascade"),
 identity: uniqueIndex("idx_copilot_step_identity").on(table.userId,table.runId,table.id),
 ordinal: uniqueIndex("idx_copilot_step_ordinal").on(table.userId,table.runId,table.ordinal),
 call: uniqueIndex("idx_copilot_step_call").on(table.userId,table.runId,table.toolCallId)
}));

export const copilotPlanConfirmations = sqliteTable("copilot_plan_confirmations", {
  stepId: text("step_id").primaryKey(),
  userId: text("user_id").notNull(),
  runId: text("run_id").notNull(),
  receiptJson: text("receipt_json").notNull(),
}, table => ({
  step: foreignKey({
    columns: [table.userId, table.runId, table.stepId],
    foreignColumns: [copilotRunSteps.userId, copilotRunSteps.runId, copilotRunSteps.id],
  }).onDelete("cascade"),
}));

export const platformActionIntents = sqliteTable('platform_action_intents', {
 id:text('id').primaryKey(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),actorUserId:text('actor_user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),
 authority:text('authority').notNull(),commandId:text('command_id').notNull(),inputJson:text('input_json').notNull(),digest:text('digest').notNull(),
 resourcesJson:text('resources_json').notNull(),policyVersion:integer('policy_version').notNull(),expiresAt:integer('expires_at').notNull(),idempotencyKey:text('idempotency_key').notNull(),status:text('status').notNull(),createdAt:integer('created_at').notNull(),executionOwner:text('execution_owner'),executionLeaseExpiresAt:integer('execution_lease_expires_at'),
 channelConversationId:text('channel_conversation_id'),
 originKind:text('origin_kind').notNull().default('legacy'),originRunId:text('origin_run_id'),originStepId:text('origin_step_id')
},t=>({lease:index('idx_platform_action_execution_lease').on(t.userId,t.status,t.executionLeaseExpiresAt),tenant:uniqueIndex('idx_platform_action_tenant').on(t.userId,t.id),idempotency:uniqueIndex('idx_platform_action_idempotency').on(t.userId,t.idempotencyKey)}));
export const platformActionReceipts = sqliteTable('platform_action_receipts', {
 intentId:text('intent_id').primaryKey(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),outcome:text('outcome').notNull(),resultJson:text('result_json').notNull(),createdAt:integer('created_at').notNull()
},t=>({intent:foreignKey({columns:[t.userId,t.intentId],foreignColumns:[platformActionIntents.userId,platformActionIntents.id]}).onDelete('cascade')}));
export const projectManagerManagement=sqliteTable('project_manager_management',{
 projectId:text('project_id').primaryKey(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),ownerLabel:text('owner_label').notNull().default(''),nextAction:text('next_action').notNull().default(''),freshnessHours:integer('freshness_hours').notNull().default(72),revision:integer('revision').notNull().default(1),updatedAt:integer('updated_at').notNull()
},t=>({project:foreignKey({columns:[t.userId,t.projectId],foreignColumns:[projects.userId,projects.id]}).onDelete('cascade')}));

export const sessionWriterLeases=sqliteTable('session_writer_leases',{
 workspace:text('workspace').primaryKey().notNull(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),projectId:text('project_id').notNull(),sessionId:text('session_id').notNull(),token:text('token'),fence:integer('fence').notNull().default(0),expiresAt:integer('expires_at').notNull().default(0)
},t=>({session:foreignKey({columns:[t.userId,t.projectId,t.sessionId],foreignColumns:[sessions.userId,sessions.projectId,sessions.id]}).onDelete('cascade'),userSession:index('idx_session_writer_lease_user_session').on(t.userId,t.sessionId)}));

export const channelPairings = sqliteTable('channel_pairings', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  channel: text('channel').notNull(), accountId: text('account_id').notNull(), accountRevision: integer('account_revision').notNull(),
  tokenHash: text('token_hash').notNull().unique(), status: text('status').notNull().default('pending'), revision: integer('revision').notNull().default(1),
  externalUserId: text('external_user_id'), chatId: text('chat_id'), expiresAt: integer('expires_at').notNull(), createdAt: integer('created_at').notNull()
}, t => ({ owner: index('idx_channel_pairing_owner').on(t.userId, t.accountId, t.createdAt) }));
export const channelIdentities = sqliteTable('channel_identities', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  channel: text('channel').notNull(), accountId: text('account_id').notNull(), accountRevision: integer('account_revision').notNull(),
  externalUserId: text('external_user_id').notNull(), chatId: text('chat_id').notNull(),
  status: text('status').notNull().default('active'), revision: integer('revision').notNull().default(1), createdAt: integer('created_at').notNull()
}, t => ({ tenant: uniqueIndex('idx_channel_identity_tenant').on(t.userId, t.id),
  peer: uniqueIndex('idx_channel_identity_peer').on(t.userId, t.channel, t.accountId, t.accountRevision, t.externalUserId, t.chatId).where(sql`${t.status} = 'active'`) }));
export const channelRoutes = sqliteTable('channel_routes', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  identityId: text('identity_id').notNull(),
  conversationId: text('conversation_id').notNull(), status: text('status').notNull().default('active'),
  revision: integer('revision').notNull().default(1), createdAt: integer('created_at').notNull()
}, t => ({
  identity: foreignKey({ columns: [t.userId, t.identityId], foreignColumns: [channelIdentities.userId, channelIdentities.id] }).onDelete('cascade'),
  conversation: foreignKey({ columns: [t.userId, t.conversationId], foreignColumns: [copilotConversations.userId, copilotConversations.id] }).onDelete('cascade'),
  tenant: uniqueIndex('idx_channel_route_tenant').on(t.userId,t.id),
  active: uniqueIndex('idx_channel_route_active').on(t.userId, t.identityId).where(sql`${t.status} = 'active'`),
  history: uniqueIndex('idx_channel_route_conversation').on(t.userId, t.conversationId)
}));

export const channelMessages = sqliteTable('channel_messages', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  routeId: text('route_id').notNull(), accountId: text('account_id').notNull(), eventId: text('event_id').notNull(), messageId: text('message_id').notNull(), chatId: text('chat_id'),
  payloadEncrypted: text('payload_encrypted').notNull(), payloadDigest: text('payload_digest').notNull(),
  status: text('status').notNull().default('pending'), runId: text('run_id'), createdAt: integer('created_at').notNull(),
  conversationId: text('conversation_id').references(() => copilotConversations.id)
}, t => ({
  route: foreignKey({ columns: [t.userId,t.routeId], foreignColumns: [channelRoutes.userId,channelRoutes.id] }),
  run: foreignKey({ columns: [t.userId,t.runId], foreignColumns: [copilotRuns.userId,copilotRuns.id] }),
  tenant: uniqueIndex('idx_channel_message_tenant').on(t.userId,t.id),
  event: uniqueIndex('idx_channel_message_event').on(t.userId,t.accountId,t.eventId),
  message: uniqueIndex('idx_channel_message_provider').on(t.userId,t.accountId,t.chatId,t.messageId),
  runKey: uniqueIndex('idx_channel_message_run').on(t.userId,t.runId),
  pending: index('idx_channel_message_pending').on(t.userId,t.status,t.createdAt),
  conversation: index('idx_channel_message_conversation').on(t.userId,t.conversationId,t.status)
}));

export const channelMessageEvents=sqliteTable('channel_message_events',{
  userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),accountId:text('account_id').notNull(),
  eventId:text('event_id').notNull(),inboxId:text('inbox_id').notNull()
},t=>({key:primaryKey({columns:[t.userId,t.accountId,t.eventId]}),inbox:foreignKey({columns:[t.userId,t.inboxId],foreignColumns:[channelMessages.userId,channelMessages.id]}).onDelete('cascade')}));

export const channelDeliveries = sqliteTable('channel_deliveries', {
  id: text('id').primaryKey(), userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  inboxId: text('inbox_id').notNull(), phase: text('phase').notNull(), payloadEncrypted: text('payload_encrypted').notNull(),
  status: text('status').notNull().default('pending'), claimToken: text('claim_token'), leaseUntil: integer('lease_until'),
  nextAttemptAt: integer('next_attempt_at').notNull().default(0), attemptCount: integer('attempt_count').notNull().default(0), nextPart: integer('next_part').notNull().default(0),
  providerMessageId: text('provider_message_id'), createdAt: integer('created_at').notNull()
}, t => ({
  inbox: foreignKey({ columns: [t.userId,t.inboxId], foreignColumns: [channelMessages.userId,channelMessages.id] }),
  phase: uniqueIndex('idx_channel_delivery_phase').on(t.userId,t.inboxId,t.phase),
  pending: index('idx_channel_delivery_pending').on(t.userId,t.status,t.createdAt)
}));

// Immutable Copilot Skill package history; CLI skills never enter these tables.
export const copilotSkillRevisions = sqliteTable("copilot_skill_revisions", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  skillId: text("skill_id").notNull(),
  parentRevisionId: text("parent_revision_id"),
  action: text("action").notNull(),
  snapshotJson: text("snapshot_json").notNull(),
  packageDigest: text("package_digest").notNull(),
  createdAt: integer("created_at").notNull()
}, table => ({
  owner: index("idx_copilot_skill_revisions_owner").on(table.userId, table.skillId, table.createdAt),
  identity: uniqueIndex("idx_copilot_skill_revisions_identity").on(table.id, table.userId, table.skillId),
  skillOwner: foreignKey({columns:[table.skillId,table.userId],foreignColumns:[skills.id,skills.userId]}).onDelete("cascade"),
  parentOwner: foreignKey({columns:[table.parentRevisionId,table.userId,table.skillId],foreignColumns:[table.id,table.userId,table.skillId]}),
  validAction: check("copilot_skill_revision_action",sql`${table.action} IN ('import','update','rollback','legacy','builtin-update')`)
}));
export const copilotSkillHeads = sqliteTable("copilot_skill_heads", {
  skillId: text("skill_id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  originKind: text("origin_kind").notNull(),
  currentRevisionId: text("current_revision_id").notNull()
}, table => ({
  owner: index("idx_copilot_skill_heads_owner").on(table.userId),
  skillOwner: foreignKey({columns:[table.skillId,table.userId],foreignColumns:[skills.id,skills.userId]}).onDelete("cascade"),
  revisionOwner: foreignKey({columns:[table.currentRevisionId,table.userId,table.skillId],foreignColumns:[copilotSkillRevisions.id,copilotSkillRevisions.userId,copilotSkillRevisions.skillId]}),
  validOrigin: check("copilot_skill_head_origin",sql`${table.originKind} IN ('builtin','external','legacy')`)
}));

export const copilotConnections = sqliteTable('copilot_connections', {
 id: text('id').primaryKey(),
 userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
 name: text('name').notNull(), endpoint: text('endpoint').notNull(), credentialEncrypted: text('credential_encrypted'),
 enabled: integer('enabled').notNull().default(0), revision: integer('revision').notNull().default(1),
 toolsJson: text('tools_json').notNull().default('[]'), enabledToolsJson: text('enabled_tools_json').notNull().default('[]'),
 lastDiscoveredAt: integer('last_discovered_at'), createdAt: integer('created_at').notNull(), updatedAt: integer('updated_at').notNull()
}, table => ({ idxCopilotConnectionsUser: index('idx_copilot_connections_user').on(table.userId) }));

export const copilotDevelopmentTasks = sqliteTable('copilot_development_tasks', {
 id:text('id').primaryKey(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),projectId:text('project_id').notNull(),
 goal:text('goal').notNull(),status:text('status').notNull(),planJson:text('plan_json').notNull(),recipeDigest:text('recipe_digest').notNull(),sourceDigest:text('source_digest').notNull(),outputDigest:text('output_digest').notNull(),
 intentId:text('intent_id').notNull(),originRunId:text('origin_run_id'),originStepId:text('origin_step_id'),projectRoot:text('project_root').notNull(),workspacePath:text('workspace_path'),evidenceJson:text('evidence_json'),artifactDigest:text('artifact_digest'),error:text('error'),
 owner:text('owner'),leaseExpiresAt:integer('lease_expires_at'),executionIdentityJson:text('execution_identity_json'),reconciliationJson:text('reconciliation_json'),cancelRequested:integer('cancel_requested').notNull().default(0),revision:integer('revision').notNull().default(1),createdAt:integer('created_at').notNull(),updatedAt:integer('updated_at').notNull()
},t=>({projectIdentity:uniqueIndex('idx_copilot_development_project_identity').on(t.userId,t.projectId,t.id),tenant:uniqueIndex('idx_development_tenant').on(t.userId,t.id),intent:uniqueIndex('idx_development_intent').on(t.userId,t.intentId),active:uniqueIndex('idx_copilot_development_active_project').on(t.userId,t.projectId).where(sql`${t.status} IN ('queued','running','indeterminate')`),hostSlot:uniqueIndex('idx_copilot_development_host_slot').on(sql`(1)`).where(sql`${t.status} IN ('running','indeterminate')`),queue:index('idx_copilot_development_queue').on(t.userId,t.status,t.createdAt),project:foreignKey({columns:[t.userId,t.projectId],foreignColumns:[projects.userId,projects.id]}).onDelete('cascade'),action:foreignKey({columns:[t.userId,t.intentId],foreignColumns:[platformActionIntents.userId,platformActionIntents.id]}),state:check('development_state',sql`${t.status} IN ('queued','running','checks_passed','checks_failed','failed','cancelled','indeterminate','accepted')`)}));
export const copilotDevelopmentEvents=sqliteTable('copilot_development_events',{
 id:text('id').primaryKey(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),taskId:text('task_id').notNull(),revision:integer('revision').notNull(),status:text('status').notNull(),createdAt:integer('created_at').notNull(),deliveredAt:integer('delivered_at')
},t=>({task:foreignKey({columns:[t.userId,t.taskId],foreignColumns:[copilotDevelopmentTasks.userId,copilotDevelopmentTasks.id]}).onDelete('cascade'),revision:uniqueIndex('idx_development_event_revision').on(t.userId,t.taskId,t.revision)}));
export const collaborationProjects = sqliteTable("collaboration_projects", {
 projectId: text("project_id").primaryKey().notNull(),
 userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
 protectedRoot: text("protected_root").notNull(),
 revision: integer("revision").notNull().default(0),
 executionEnabled: integer("execution_enabled").notNull().default(0),
 verificationJson: text("verification_json"),
 verificationRevision: integer("verification_revision").notNull().default(0)
}, t => ({
 constraint0: check("collaboration_projects_execution_enabled_check", sql`execution_enabled IN (0,1)`),
 constraint1: foreignKey({columns:[t.userId,t.projectId],foreignColumns:[projects.userId,projects.id]}).onDelete("cascade")
}));

export const collaborationMembers = sqliteTable("collaboration_members", {
 projectId: text("project_id").notNull(),
 userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
 memberId: text("member_id").notNull().references(() => users.id, { onDelete: "restrict" }),
 role: text("role").notNull(),
 state: text("state").notNull().default("active"),
 revision: integer("revision").notNull().default(1)
}, t => ({
 constraint0: check("collaboration_members_role_check", sql`role IN ('developer','reviewer','viewer')`),
 constraint1: check("collaboration_members_state_check", sql`state IN ('active','revoking','revoked')`),
 constraint2: primaryKey({columns:[t.projectId,t.memberId]}),
 constraint3: foreignKey({columns:[t.userId,t.projectId],foreignColumns:[projects.userId,projects.id]}).onDelete("cascade"),
 constraint4: index("idx_collaboration_members_actor").on(t.memberId,t.state)
}));

export const collaborationTasks = sqliteTable("collaboration_tasks", {
 workItemId: text("work_item_id").primaryKey().notNull(),
 userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
 projectId: text("project_id").notNull(),
 revision: integer("revision").notNull().default(1),
 semanticRevision: integer("semantic_revision").notNull().default(1),
 assigneeId: text("assignee_id").references(() => users.id, { onDelete: "restrict" }),
 reviewerId: text("reviewer_id").references(() => users.id, { onDelete: "restrict" })
}, t => ({
 constraint0: foreignKey({columns:[t.userId,t.projectId,t.workItemId],foreignColumns:[projectManagerWorkItems.userId,projectManagerWorkItems.projectId,projectManagerWorkItems.id]}).onDelete("cascade")
}));

export const collaborationEvents = sqliteTable("collaboration_events", {
 id: text("id").primaryKey().notNull(),
 userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
 projectId: text("project_id").notNull(),
 taskId: text("task_id"),
 actorId: text("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
 kind: text("kind").notNull(),
 bodyJson: text("body_json").notNull(),
 createdAt: integer("created_at").notNull()
}, t => ({
 constraint0: foreignKey({columns:[t.userId,t.projectId],foreignColumns:[projects.userId,projects.id]}).onDelete("cascade"),
 constraint1: index("idx_collaboration_events_project").on(t.userId,t.projectId,t.createdAt)
}));

export const deliveryRuns = sqliteTable("delivery_runs", {
 id: text("id").primaryKey().notNull(),
 userId: text("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
 projectId: text("project_id").notNull(),
 workItemId: text("work_item_id").notNull(),
 actorId: text("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
 idempotencyKey: text("idempotency_key").notNull(),
 inputDigest: text("input_digest").notNull(),
 adapter: text("adapter").notNull(),
 membershipRevision: integer("membership_revision").notNull(),
 authorityEpoch:text("authority_epoch").notNull().default(""),
 state: text("state").notNull(),
 workspaceProjectId: text("workspace_project_id"),
 sessionId: text("session_id").references(() => sessions.id, { onDelete: "restrict" }),
 workspacePath: text("workspace_path").notNull(),
 branch: text("branch").notNull(),
 baseCommit: text("base_commit").notNull().default(""),
 targetBranch: text("target_branch").notNull().default(""),
 previewUrl: text("preview_url"),
 prUrl: text("pr_url"),
 errorCode: text("error_code"),
 createdAt: integer("created_at").notNull(),
 updatedAt: integer("updated_at").notNull()
}, t => ({
 constraint0: check("delivery_runs_state_check", sql`state IN ('provisioning','ready','failed','revoking','closed','integrated')`),
 constraint1: foreignKey({columns:[t.userId,t.projectId,t.workItemId],foreignColumns:[projectManagerWorkItems.userId,projectManagerWorkItems.projectId,projectManagerWorkItems.id]}).onDelete("restrict"),
 constraint2: foreignKey({columns:[t.actorId,t.workspaceProjectId],foreignColumns:[projects.userId,projects.id]}).onDelete("restrict"),
 constraint3: uniqueIndex("delivery_runs_actor_id_idempotency_key_unique").on(t.actorId,t.idempotencyKey),
 constraint4: uniqueIndex("delivery_runs_workspace_path_unique").on(t.workspacePath),
 constraint5: uniqueIndex("delivery_runs_workspace_project_id_unique").on(t.workspaceProjectId),
 constraint6: uniqueIndex("delivery_runs_session_id_unique").on(t.sessionId),
 constraint7: uniqueIndex("idx_delivery_runs_identity").on(t.userId,t.projectId,t.id),
 constraint8: uniqueIndex("idx_delivery_runs_active_actor_task").on(t.workItemId,t.actorId).where(sql`state IN ('provisioning','ready','revoking')`)
}));

export const deliveryVerifications = sqliteTable("delivery_verifications", {
 id: text("id").primaryKey().notNull(),
 userId: text("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
 projectId: text("project_id").notNull(),
 runId: text("run_id").notNull(),
 actorId: text("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
 commitSha: text("commit_sha").notNull(),
 taskDigest: text("task_digest").notNull(),
 taskRevision: integer("task_revision").notNull(),
 policyRevision: integer("policy_revision").notNull(),
 commandJson: text("command_json").notNull(),
 status: text("status").notNull(),
 exitCode: integer("exit_code"),
 summary: text("summary").notNull().default(""),
 createdAt: integer("created_at").notNull(),
 finishedAt: integer("finished_at")
}, t => ({
 constraint0: check("delivery_verifications_status_check", sql`status IN ('running','passed','failed','unknown')`),
 constraint1: foreignKey({columns:[t.userId,t.projectId,t.runId],foreignColumns:[deliveryRuns.userId,deliveryRuns.projectId,deliveryRuns.id]}).onDelete("restrict"),
 constraint2: uniqueIndex("idx_delivery_verifications_identity").on(t.userId,t.projectId,t.runId,t.id),
 constraint3: uniqueIndex("idx_delivery_verifications_running").on(t.runId).where(sql`status='running'`)
}));

export const deliveryReviews = sqliteTable("delivery_reviews", {
 id: text("id").primaryKey().notNull(),
 userId: text("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
 projectId: text("project_id").notNull(),
 runId: text("run_id").notNull(),
 authorityEpoch:text("authority_epoch").notNull().default(""),
 actorId: text("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
 verificationId: text("verification_id").notNull(),
 commitSha: text("commit_sha").notNull(),
 taskDigest: text("task_digest").notNull(),
 taskRevision: integer("task_revision").notNull(),
 policyRevision: integer("policy_revision").notNull(),
 decision: text("decision").notNull(),
 note: text("note").notNull(),
 createdAt: integer("created_at").notNull()
}, t => ({
 constraint0: check("delivery_reviews_decision_check", sql`decision IN ('accepted','changes_requested')`),
 constraint1: foreignKey({columns:[t.userId,t.projectId,t.runId,t.verificationId],foreignColumns:[deliveryVerifications.userId,deliveryVerifications.projectId,deliveryVerifications.runId,deliveryVerifications.id]}).onDelete("restrict")
}));

export const deliveryOperations = sqliteTable("delivery_operations", {
 runId: text("run_id").primaryKey().notNull(),
 userId: text("user_id").notNull(),
 projectId: text("project_id").notNull(),
 kind: text("kind").notNull(),
 phase: text("phase").notNull().default("active"),
 expectedCommit: text("expected_commit"),
 createdAt: integer("created_at").notNull()
}, t => ({
 constraint0: check("delivery_operations_kind_check", sql`kind IN ('verify','review','integrate','pull_request')`),
 constraint1: check("delivery_operations_phase_check", sql`phase IN ('active','applying','interrupted')`),
 constraint2: foreignKey({columns:[t.userId,t.projectId,t.runId],foreignColumns:[deliveryRuns.userId,deliveryRuns.projectId,deliveryRuns.id]}).onDelete("restrict")
}));

export const userAuthEpochs = sqliteTable('user_auth_epochs', {
 userId:text('user_id').primaryKey().notNull().references(()=>users.id,{onDelete:'cascade'}),
 epoch:integer('epoch').notNull().default(1)
}, t=>({positiveEpoch:check('user_auth_epochs_positive',sql`${t.epoch} >= 1`)}));

export const userAuthorityEpochs=sqliteTable('user_authority_epochs',{
 userId:text('user_id').primaryKey().notNull().references(()=>users.id,{onDelete:'cascade'}),epoch:integer('epoch').notNull().default(1)
});
export const teams=sqliteTable('teams',{
 id:text('id').primaryKey().notNull(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'restrict'}),ownerId:text('owner_id').notNull().references(()=>users.id,{onDelete:'restrict'}),
 name:text('name').notNull(),state:text('state').notNull().default('active'),revision:integer('revision').notNull().default(1),createdAt:integer('created_at').notNull(),updatedAt:integer('updated_at').notNull()
},t=>({tenant:uniqueIndex('idx_teams_tenant').on(t.userId,t.id)}));
export const teamMembers=sqliteTable('team_members',{
 userId:text('user_id').notNull(),teamId:text('team_id').notNull(),memberId:text('member_id').notNull().references(()=>users.id,{onDelete:'restrict'}),role:text('role').notNull(),state:text('state').notNull().default('active'),revision:integer('revision').notNull().default(1)
},t=>({pk:primaryKey({columns:[t.teamId,t.memberId]}),tenant:foreignKey({columns:[t.userId,t.teamId],foreignColumns:[teams.userId,teams.id]}).onDelete('restrict'),actor:index('idx_team_members_actor').on(t.memberId,t.state)}));
export const teamProjects=sqliteTable('team_projects',{
 userId:text('user_id').notNull(),teamId:text('team_id').notNull(),projectUserId:text('project_user_id').notNull(),projectId:text('project_id').primaryKey().notNull(),logicalOwnerId:text('logical_owner_id').notNull().references(()=>users.id,{onDelete:'restrict'}),revision:integer('revision').notNull().default(1)
},t=>({tenant:foreignKey({columns:[t.userId,t.teamId],foreignColumns:[teams.userId,teams.id]}).onDelete('restrict'),project:foreignKey({columns:[t.projectUserId,t.projectId],foreignColumns:[projects.userId,projects.id]}).onDelete('restrict'),team:index('idx_team_projects_team').on(t.teamId)}));
export const teamInvitations=sqliteTable('team_invitations',{
 id:text('id').primaryKey().notNull(),userId:text('user_id').notNull(),teamId:text('team_id').notNull(),tokenHash:text('token_hash').notNull().unique(),email:text('email').notNull(),role:text('role').notNull(),issuerId:text('issuer_id').notNull().references(()=>users.id,{onDelete:'restrict'}),issuerRevision:integer('issuer_revision').notNull(),state:text('state').notNull().default('pending'),expiresAt:integer('expires_at').notNull(),createdAt:integer('created_at').notNull(),usedAt:integer('used_at'),usedBy:text('used_by').references(()=>users.id,{onDelete:'restrict'})
},t=>({tenant:foreignKey({columns:[t.userId,t.teamId],foreignColumns:[teams.userId,teams.id]}).onDelete('restrict'),team:index('idx_team_invitations_team').on(t.teamId,t.createdAt)}));
export const teamOffboardingPlans=sqliteTable('team_offboarding_plans',{
 id:text('id').primaryKey().notNull(),userId:text('user_id').notNull(),teamId:text('team_id').notNull(),actorId:text('actor_id').notNull().references(()=>users.id,{onDelete:'restrict'}),memberId:text('member_id').notNull().references(()=>users.id,{onDelete:'restrict'}),revision:integer("revision").notNull().default(1), confirmationHash:text('confirmation_hash').notNull(),planDigest:text('plan_digest').notNull(),handoffsJson:text('handoffs_json').notNull(),state:text('state').notNull().default('planned'),expiresAt:integer('expires_at').notNull(),createdAt:integer('created_at').notNull(),pendingStops:integer('pending_stops').notNull().default(0),error:text('error')
},t=>({tenant:foreignKey({columns:[t.userId,t.teamId],foreignColumns:[teams.userId,teams.id]}).onDelete('restrict'),active:uniqueIndex('idx_team_offboarding_active').on(t.teamId,t.memberId).where(sql`${t.state}='stopping'`)}));
export const teamEvents=sqliteTable('team_events',{
 id:text('id').primaryKey().notNull(),userId:text('user_id').notNull(),teamId:text('team_id').notNull(),actorId:text('actor_id').notNull().references(()=>users.id,{onDelete:'restrict'}),kind:text('kind').notNull(),bodyJson:text('body_json').notNull(),createdAt:integer('created_at').notNull()
},t=>({tenant:foreignKey({columns:[t.userId,t.teamId],foreignColumns:[teams.userId,teams.id]}).onDelete('restrict')}));

export const deliveryPullRequests=sqliteTable('delivery_pull_requests',{
 id:text('id').primaryKey().notNull(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'restrict'}),projectId:text('project_id').notNull(),runId:text('run_id').notNull(),
 actorId:text('actor_id').notNull().references(()=>users.id,{onDelete:'restrict'}),requestDigest:text('request_digest').notNull(),repository:text('repository').notNull(),headBranch:text('head_branch').notNull(),baseBranch:text('base_branch').notNull(),commitSha:text('commit_sha').notNull(),
 state:text('state').notNull(),url:text('url'),number:integer('number'),draft:integer('draft'),createdAt:integer('created_at').notNull(),updatedAt:integer('updated_at').notNull()
},t=>({tenant:foreignKey({columns:[t.userId,t.projectId,t.runId],foreignColumns:[deliveryRuns.userId,deliveryRuns.projectId,deliveryRuns.id]}).onDelete('restrict'),identity:uniqueIndex('delivery_pull_requests_actor_id_run_id_request_digest_unique').on(t.actorId,t.runId,t.requestDigest),run:index('idx_delivery_pull_requests_run').on(t.userId,t.projectId,t.runId,t.createdAt),state:check('delivery_pull_requests_state_check',sql`state IN ('checking','creating','created','unknown')`)}));

export const sessionRuntimeConfirmations=sqliteTable('session_runtime_confirmations',{
 userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),sessionId:text('session_id').notNull(),runtimeName:text('runtime_name').notNull(),launchNonce:text('launch_nonce').notNull().unique(),daemonPid:integer('daemon_pid').notNull(),daemonStartedAt:text('daemon_started_at').notNull(),status:text('status').notNull(),receiptJson:text('receipt_json'),updatedAt:integer('updated_at').notNull()
},t=>({pk:primaryKey({columns:[t.userId,t.sessionId]}),tenant:foreignKey({columns:[t.userId,t.sessionId],foreignColumns:[sessions.userId,sessions.id]}).onDelete('cascade'),status:check('session_runtime_confirmations_status_check',sql`status IN ('pending','stopped','revoked')`),pid:check('session_runtime_confirmations_pid_check',sql`daemon_pid > 0`),receipt:check('session_runtime_confirmations_receipt_check',sql`(status='pending' AND receipt_json IS NULL) OR (status='stopped' AND receipt_json IS NOT NULL) OR (status='revoked' AND receipt_json IS NULL)`)}));


export const projectTaskArtifactLinks=sqliteTable('project_task_artifact_links',{
 id:text('id').primaryKey().notNull(),userId:text('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),projectId:text('project_id').notNull(),workItemId:text('work_item_id').notNull(),developmentTaskId:text('development_task_id').notNull(),
 artifactDigest:text('artifact_digest').notNull(),taskDigest:text('task_digest').notNull(),artifactStatus:text('artifact_status').notNull(),filesCount:integer('files_count').notNull(),checksCount:integer('checks_count').notNull(),passedChecks:integer('passed_checks').notNull(),linkedBy:text('linked_by').notNull().references(()=>users.id),linkedAt:integer('linked_at').notNull()
},t=>({
 task:foreignKey({columns:[t.userId,t.projectId,t.workItemId],foreignColumns:[projectManagerWorkItems.userId,projectManagerWorkItems.projectId,projectManagerWorkItems.id]}).onDelete('cascade'),
 artifact:foreignKey({columns:[t.userId,t.projectId,t.developmentTaskId],foreignColumns:[copilotDevelopmentTasks.userId,copilotDevelopmentTasks.projectId,copilotDevelopmentTasks.id]}),
 identity:uniqueIndex('idx_task_artifact_identity').on(t.userId,t.projectId,t.workItemId,t.developmentTaskId,t.artifactDigest),
 status:check('task_artifact_status',sql`${t.artifactStatus} IN ('checks_passed','checks_failed','accepted')`),files:check('task_artifact_files',sql`${t.filesCount}>=0`),checks:check('task_artifact_checks',sql`${t.checksCount}>=0`),passed:check('task_artifact_passed',sql`${t.passedChecks}>=0 AND ${t.passedChecks}<=${t.checksCount}`)
}));

export const runtimeSettings=sqliteTable('runtime_settings',{
 key:text('key').primaryKey().notNull(),value:text('value').notNull(),updatedAt:integer('updated_at').notNull(),
 /** Snapshot of the admin user id that last wrote the setting (no FK: admin deletion must not block). */
 updatedBy:text('updated_by')
});

export const copilotRunTrace = sqliteTable('copilot_run_trace', {
  id: text('id').primaryKey(), userId: text('user_id').notNull(), runId: text('run_id').notNull(),
  seq: integer('seq').notNull(), fence: integer('fence').notNull(),
  stepId: text('step_id'), event: text('event').notNull(), detailJson: text('detail_json'),
  createdAt: integer('created_at').notNull(),
}, table => ({ run: index('idx_copilot_run_trace_run').on(table.userId, table.runId, table.createdAt),
  sequence: uniqueIndex('idx_copilot_run_trace_seq').on(table.runId, table.seq),
  tenant: foreignKey({ columns: [table.userId, table.runId], foreignColumns: [copilotRuns.userId, copilotRuns.id] }).onDelete('cascade') }));

export const copilotFollowups = sqliteTable('copilot_followups', {
  id: text('id').primaryKey(), userId: text('user_id').notNull(), conversationId: text('conversation_id').notNull(),
  requestKey: text('request_key').notNull(), requestDigest: text('request_digest').notNull(), inputJson: text('input_json').notNull(),
  status: text('status').notNull().default('queued'), runId: text('run_id'), error: text('error'), createdAt: integer('created_at').notNull(),
}, table => ({ identity: uniqueIndex('idx_copilot_followup_identity').on(table.userId, table.conversationId, table.requestKey),
  pending: index('idx_copilot_followup_pending').on(table.userId, table.status, table.createdAt),
  conversation: foreignKey({ columns: [table.userId, table.conversationId], foreignColumns: [copilotConversations.userId, copilotConversations.id] }).onDelete('cascade'),
  run: foreignKey({ columns: [table.userId, table.runId], foreignColumns: [copilotRuns.userId, copilotRuns.id] }).onDelete('cascade') }));

// Conversation inbox + self-set follow-ups (migration 0159): wake-up reasons
// for plain Copilot conversations (fleets keep fleet_events / fleet_timers).
// Owned by services/agent/conversation-inbox.ts and conversation-timers.ts
// through parameterized raw SQL.
export const copilotEvents = sqliteTable('copilot_events', {
  id: text('id').primaryKey().notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  conversationId: text('conversation_id').notNull(),
  kind: text('kind').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  payloadJson: text('payload_json').notNull().default('{}'),
  status: text('status').notNull().default('pending'), // pending | claimed | done | failed
  runId: text('run_id'),
  attemptCount: integer('attempt_count').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  claimedAt: integer('claimed_at'),
  processedAt: integer('processed_at')
}, (table) => ({
  dedupe: uniqueIndex('idx_copilot_events_dedupe').on(table.userId, table.conversationId, table.dedupeKey),
  byStatus: index('idx_copilot_events_status').on(table.userId, table.status, table.conversationId, table.createdAt),
  byRun: index('idx_copilot_events_run').on(table.userId, table.runId).where(sql`${table.runId} IS NOT NULL`),
  conversation: foreignKey({ columns: [table.userId, table.conversationId], foreignColumns: [copilotConversations.userId, copilotConversations.id] }).onDelete('cascade'),
  statusCheck: check('copilot_events_status_check', sql`${table.status} IN ('pending','claimed','done','failed')`)
}));

export const copilotTimers = sqliteTable('copilot_timers', {
  id: text('id').primaryKey().notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  conversationId: text('conversation_id').notNull(),
  dueAt: integer('due_at').notNull(),
  note: text('note').notNull(),
  status: text('status').notNull().default('pending'), // pending | fired | cancelled
  createdByRunId: text('created_by_run_id'),
  createdAt: integer('created_at').notNull(),
  firedAt: integer('fired_at')
}, (table) => ({
  due: index('idx_copilot_timers_due').on(table.status, table.dueAt),
  byConversation: index('idx_copilot_timers_conversation').on(table.userId, table.conversationId, table.status),
  conversation: foreignKey({ columns: [table.userId, table.conversationId], foreignColumns: [copilotConversations.userId, copilotConversations.id] }).onDelete('cascade'),
  statusCheck: check('copilot_timers_status_check', sql`${table.status} IN ('pending','fired','cancelled')`)
}));

export const copilotResearchJobs = sqliteTable('copilot_research_jobs', {
  id: text('id').primaryKey(), userId: text('user_id').notNull(), originRunId: text('origin_run_id').notNull(),
  sourceKey: text('source_key').notNull(), conversationId: text('conversation_id').notNull(), childRunId: text('child_run_id').notNull(),
  reportMessageId: text('report_message_id'), createdAt: integer('created_at').notNull(),
}, table => ({ source: uniqueIndex('idx_copilot_research_source').on(table.userId, table.sourceKey),
  originIndex: index('idx_copilot_research_origin').on(table.userId, table.originRunId),
  childIndex: uniqueIndex('idx_copilot_research_child').on(table.userId, table.childRunId),
  origin: foreignKey({ columns: [table.userId, table.originRunId], foreignColumns: [copilotRuns.userId, copilotRuns.id] }).onDelete('cascade'),
  child: foreignKey({ columns: [table.userId, table.childRunId], foreignColumns: [copilotRuns.userId, copilotRuns.id] }).onDelete('cascade'),
  conversation: foreignKey({ columns: [table.userId, table.conversationId], foreignColumns: [copilotConversations.userId, copilotConversations.id] }).onDelete('cascade') }));

export const copilotToolArtifacts = sqliteTable('copilot_tool_artifacts', {
 stepId: text('step_id').primaryKey(), userId: text('user_id').notNull(), runId: text('run_id').notNull(), conversationId: text('conversation_id').notNull(),
 payloadJson: text('payload_json').notNull(), contentBytes: integer('content_bytes').notNull(), contentSha256: text('content_sha256').notNull(),
 createdAt: integer('created_at').notNull(), expiresAt: integer('expires_at').notNull(),
}, t => ({
 bytes: check('copilot_tool_artifact_bytes', sql`${t.contentBytes} >= 0 AND ${t.contentBytes} <= 2097152`),
 step: foreignKey({ columns:[t.userId,t.runId,t.stepId], foreignColumns:[copilotRunSteps.userId,copilotRunSteps.runId,copilotRunSteps.id] }).onDelete('cascade'),
 conversation: foreignKey({ columns:[t.userId,t.conversationId], foreignColumns:[copilotConversations.userId,copilotConversations.id] }).onDelete('cascade'),
 run: index('idx_copilot_artifact_run').on(t.userId,t.runId), expiry: index('idx_copilot_artifact_expiry').on(t.userId,t.expiresAt),
}));

export const copilotMemorySearchIndex = sqliteTable('copilot_memory_search_index', {
  userId: text('user_id').notNull(), memoryId: text('memory_id').notNull(), version: text('version').notNull(),
}, table => ({
  pk: primaryKey({columns: [table.userId, table.memoryId]}),
  memory: foreignKey({columns: [table.userId, table.memoryId], foreignColumns: [copilotMemory.userId, copilotMemory.id]}).onDelete('cascade'),
}));

export const channelRouteSessions = sqliteTable('channel_route_sessions', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  routeId: text('route_id').notNull(), chatType: text('chat_type').notNull(), chatId: text('chat_id').notNull(),
  threadId: text('thread_id').notNull().default(''), conversationId: text('conversation_id').notNull(),
  modelProfileId: text('model_profile_id')
}, t => ({
  key: primaryKey({ columns: [t.userId,t.routeId,t.chatType,t.chatId,t.threadId] }),
  route: foreignKey({ columns: [t.userId,t.routeId], foreignColumns: [channelRoutes.userId,channelRoutes.id] }).onDelete('cascade'),
  conversation: foreignKey({ columns: [t.userId,t.conversationId], foreignColumns: [copilotConversations.userId,copilotConversations.id] }).onDelete('cascade'),
  history: uniqueIndex('idx_channel_session_conversation').on(t.userId,t.conversationId)
}));
export const telegramPollingCursors = sqliteTable('telegram_polling_cursors', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull(), accountRevision: integer('account_revision').notNull(), nextOffset: integer('next_offset').notNull()
}, t => ({ key: primaryKey({ columns: [t.userId,t.accountId,t.accountRevision] }) }));

// Separate from route/inbox lifecycle so revocation cannot discard cleanup receipts.
export const feishuTypingReactions = sqliteTable('feishu_typing_reactions', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  inboxId: text('inbox_id').notNull(), accountId: text('account_id').notNull(), appId: text('app_id').notNull(),
  messageId: text('message_id').notNull(), state: text('state').notNull().default('pending'), reactionId: text('reaction_id'),
  claimToken: text('claim_token'), leaseUntil: integer('lease_until'), attemptCount: integer('attempt_count').notNull().default(0),
  nextAttemptAt: integer('next_attempt_at').notNull().default(0), reconcileUntil: integer('reconcile_until').notNull().default(0),
  createdAt: integer('created_at').notNull()
}, t => ({
  key: primaryKey({ columns: [t.userId, t.inboxId] }),
  due: index('idx_feishu_typing_due').on(t.userId, t.state, t.nextAttemptAt),
  validState: check('feishu_typing_state', sql`${t.state} IN ('pending','adding','active','uncertain','done')`)
}));

export const companionHost = sqliteTable('companion_host', {
  id: text('id').primaryKey(),
  hostId: text('host_id').notNull().unique(),
  relayUrl: text('relay_url').notNull(),
  signingPublicKey: text('signing_public_key').notNull(),
  encryptionPublicKey: text('encryption_public_key').notNull(),
  signingPrivateKeyEncrypted: text('signing_private_key_encrypted').notNull(),
  encryptionPrivateKeyEncrypted: text('encryption_private_key_encrypted').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  revision: integer('revision').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
});

export const companionPairings = sqliteTable('companion_pairings', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  hostId: text('host_id').notNull().references(() => companionHost.hostId, { onDelete: 'cascade' }),
  hostRevision: integer('host_revision').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  status: text('status').notNull().default('pending'),
  revision: integer('revision').notNull().default(1),
  projectIdsJson: text('project_ids_json').notNull(),
  capabilitiesJson: text('capabilities_json').notNull(),
  deviceName: text('device_name'),
  deviceSigningPublicKey: text('device_signing_public_key'),
  deviceEncryptionPublicKey: text('device_encryption_public_key'),
  claimNonce: text('claim_nonce'),
  sas: text('sas'),
  deviceId: text('device_id'),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull()
}, table => ({
  owner: index('idx_companion_pairing_owner').on(table.userId, table.createdAt),
  tenant: uniqueIndex('idx_companion_pairing_tenant').on(table.userId, table.id),
  validState: check('companion_pairing_state', sql`${table.status} IN ('pending','claimed','confirmed','cancelled')`)
}));

export const companionDevices = sqliteTable('companion_devices', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  hostId: text('host_id').notNull().references(() => companionHost.hostId, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  signingPublicKey: text('signing_public_key').notNull(),
  encryptionPublicKey: text('encryption_public_key').notNull(),
  keyFingerprint: text('key_fingerprint').notNull(),
  projectIdsJson: text('project_ids_json').notNull(),
  capabilitiesJson: text('capabilities_json').notNull(),
  authorityRevision: integer('authority_revision').notNull().default(1),
  status: text('status').notNull().default('active'),
  pairedAt: integer('paired_at').notNull(),
  lastSeenAt: integer('last_seen_at'),
  revokedAt: integer('revoked_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, table => ({
  tenant: uniqueIndex('idx_companion_device_tenant').on(table.userId, table.id),
  activeKey: uniqueIndex('idx_companion_device_active_key').on(table.signingPublicKey).where(sql`${table.status} = 'active'`),
  owner: index('idx_companion_device_owner').on(table.userId, table.createdAt),
  validState: check('companion_device_state', sql`${table.status} IN ('active','revoked')`)
}));

export const companionOutbox = sqliteTable('companion_outbox', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  deviceId: text('device_id').notNull(),
  sequence: integer('sequence').notNull(),
  eventType: text('event_type').notNull(),
  payloadJson: text('payload_json').notNull(),
  createdAt: integer('created_at').notNull()
}, table => ({
  identity: uniqueIndex('idx_companion_outbox_identity').on(table.deviceId, table.sequence),
  deviceSequence: index('idx_companion_outbox_device_sequence').on(table.userId, table.deviceId, table.sequence),
  created: index('idx_companion_outbox_created').on(table.createdAt),
  device: foreignKey({
    columns: [table.userId, table.deviceId],
    foreignColumns: [companionDevices.userId, companionDevices.id]
  }).onDelete('cascade')
}));

export const companionCommands = sqliteTable('companion_commands', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  deviceId: text('device_id').notNull(),
  commandType: text('command_type').notNull(),
  payloadEncrypted: text('payload_encrypted').notNull(),
  payloadDigest: text('payload_digest').notNull(),
  status: text('status').notNull().default('accepted'),
  effectStatus: text('effect_status').notNull().default('none'),
  authorityRevision: integer('authority_revision').notNull(),
  resultReference: text('result_reference'),
  errorCode: text('error_code'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, table => ({
  identity: uniqueIndex('idx_companion_commands_identity').on(table.deviceId, table.id),
  deviceUpdated: index('idx_companion_commands_device_updated').on(table.userId, table.deviceId, table.updatedAt),
  recovery: index('idx_companion_commands_recovery').on(table.status, table.updatedAt),
  device: foreignKey({
    columns: [table.userId, table.deviceId],
    foreignColumns: [companionDevices.userId, companionDevices.id]
  }).onDelete('cascade'),
  validState: check('companion_command_state', sql`${table.status} IN ('accepted','running','succeeded','rejected','failed','unknown')`),
  validEffect: check('companion_command_effect', sql`${table.effectStatus} IN ('none','confirmed','unknown')`)
}));

// Team hub coordination (migration 0151). Raw SQL in services/hub owns the
// queries; these declarations keep the Drizzle schema in step with the DB.
export const hubNodeTokens = sqliteTable("hub_node_tokens", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  lastUsedAt: integer("last_used_at"),
  revokedAt: integer("revoked_at")
}, (table) => ({
  user: index("idx_hub_node_tokens_user").on(table.userId, table.createdAt)
}));

export const hubProjects = sqliteTable("hub_projects", {
  projectId: text("project_id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider"),
  remoteUrl: text("remote_url"),
  defaultBranch: text("default_branch"),
  confirmationPolicy: text("confirmation_policy").notNull().default("human_only"),
  revision: integer("revision").notNull().default(1),
  updatedBy: text("updated_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  updatedAt: integer("updated_at").notNull()
}, (table) => ({
  tenant: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [projects.userId, projects.id] }).onDelete("cascade"),
  provider: check("hub_projects_provider_check", sql`${table.provider} IN ('github','gitee')`)
}));

export const hubTaskSubmissions = sqliteTable("hub_task_submissions", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull(),
  workItemId: text("work_item_id").notNull(),
  actorId: text("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  branch: text("branch").notNull(),
  commitSha: text("commit_sha").notNull(),
  prUrl: text("pr_url"),
  checksStatus: text("checks_status").notNull(),
  checksSummary: text("checks_summary").notNull().default(""),
  taskSemanticRevision: integer("task_semantic_revision").notNull(),
  createdAt: integer("created_at").notNull()
}, (table) => ({
  task: foreignKey({
    columns: [table.userId, table.projectId, table.workItemId],
    foreignColumns: [projectManagerWorkItems.userId, projectManagerWorkItems.projectId, projectManagerWorkItems.id]
  }).onDelete("restrict"),
  byTask: index("idx_hub_task_submissions_task").on(table.userId, table.projectId, table.workItemId, table.createdAt),
  checks: check("hub_task_submissions_checks_check", sql`${table.checksStatus} IN ('passed','failed','not_run')`)
}));

export const hubTaskConfirmations = sqliteTable("hub_task_confirmations", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull(),
  workItemId: text("work_item_id").notNull(),
  submissionId: text("submission_id").notNull().references(() => hubTaskSubmissions.id, { onDelete: "cascade" }),
  actorId: text("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorKind: text("actor_kind").notNull(),
  effect: text("effect").notNull(),
  decision: text("decision").notNull(),
  note: text("note").notNull(),
  commitSha: text("commit_sha").notNull(),
  taskSemanticRevision: integer("task_semantic_revision").notNull(),
  createdAt: integer("created_at").notNull()
}, (table) => ({
  bySubmission: index("idx_hub_task_confirmations_submission").on(table.submissionId, table.createdAt),
  binding: uniqueIndex("idx_hub_task_confirmations_binding").on(table.submissionId).where(sql`${table.effect}='binding'`),
  actorKind: check("hub_task_confirmations_actor_kind_check", sql`${table.actorKind} IN ('human','copilot','system')`),
  effectCheck: check("hub_task_confirmations_effect_check", sql`${table.effect} IN ('binding','advisory')`),
  decisionCheck: check("hub_task_confirmations_decision_check", sql`${table.decision} IN ('accepted','changes_requested')`)
}));

// Node side of the team hub (migration 0152).
export const hubLinks = sqliteTable("hub_links", {
  id: text("id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  hubUrl: text("hub_url").notNull(),
  hubProjectId: text("hub_project_id").notNull(),
  hubProjectName: text("hub_project_name").notNull().default(""),
  hubActorId: text("hub_actor_id").notNull(),
  tokenEncrypted: text("token_encrypted").notNull(),
  localProjectId: text("local_project_id").notNull(),
  lastSyncedAt: integer("last_synced_at"),
  lastError: text("last_error"),
  createdAt: integer("created_at").notNull()
}, (table) => ({
  project: foreignKey({ columns: [table.userId, table.localProjectId], foreignColumns: [projects.userId, projects.id] }).onDelete("cascade"),
  localProject: uniqueIndex("idx_hub_links_local_project").on(table.userId, table.localProjectId)
}));

export const hubLinkTasks = sqliteTable("hub_link_tasks", {
  linkId: text("link_id").notNull().references(() => hubLinks.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  hubTaskId: text("hub_task_id").notNull(),
  snapshotJson: text("snapshot_json").notNull(),
  localWorkItemId: text("local_work_item_id").references(() => projectManagerWorkItems.id, { onDelete: "set null" }),
  syncedAt: integer("synced_at").notNull()
}, (table) => ({
  pk: primaryKey({ columns: [table.linkId, table.hubTaskId] })
}));

// Team hub insights (migration 0153): derived, refreshed-in-place state.
export const hubTaskModules = sqliteTable("hub_task_modules", {
  workItemId: text("work_item_id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull(),
  pattern: text("pattern").notNull(),
  updatedBy: text("updated_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  updatedAt: integer("updated_at").notNull()
}, (table) => ({
  task: foreignKey({
    columns: [table.userId, table.projectId, table.workItemId],
    foreignColumns: [projectManagerWorkItems.userId, projectManagerWorkItems.projectId, projectManagerWorkItems.id]
  }).onDelete("cascade")
}));

export const hubSubmissionChecks = sqliteTable("hub_submission_checks", {
  submissionId: text("submission_id").notNull().references(() => hubTaskSubmissions.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull(),
  kind: text("kind").notNull(),
  status: text("status").notNull(),
  detailsJson: text("details_json").notNull().default("{}"),
  checkedAt: integer("checked_at").notNull()
}, (table) => ({
  pk: primaryKey({ columns: [table.submissionId, table.kind] }),
  byProject: index("idx_hub_submission_checks_project").on(table.userId, table.projectId),
  kindCheck: check("hub_submission_checks_kind_check", sql`${table.kind} IN ('base_conflict','peer_conflict','scope','pull_request','ci')`),
  statusCheck: check("hub_submission_checks_status_check", sql`${table.status} IN ('ok','attention','unknown')`)
}));

export const hubRemoteCredentials = sqliteTable("hub_remote_credentials", {
  projectId: text("project_id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenEncrypted: text("token_encrypted").notNull(),
  updatedBy: text("updated_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  updatedAt: integer("updated_at").notNull()
}, (table) => ({
  tenant: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [projects.userId, projects.id] }).onDelete("cascade")
}));

export const hubProjectSync = sqliteTable("hub_project_sync", {
  projectId: text("project_id").primaryKey().notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  mirrorFetchedAt: integer("mirror_fetched_at"),
  mirrorError: text("mirror_error"),
  remotePolledAt: integer("remote_polled_at"),
  remoteError: text("remote_error")
}, (table) => ({
  tenant: foreignKey({ columns: [table.userId, table.projectId], foreignColumns: [projects.userId, projects.id] }).onDelete("cascade")
}));
