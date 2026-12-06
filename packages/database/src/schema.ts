import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/**
 * M1 key/value table kept for smoke tests and runtime metadata.
 */
export const systemMeta = sqliteTable("system_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// ---------------------------------------------------------------------------
// Identity: users, external identities, roles
// ---------------------------------------------------------------------------

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    displayName: text("display_name").notNull(),
    email: text("email"),
    role: text("role", { enum: ["owner", "admin", "member", "readonly"] })
      .notNull()
      .default("member"),
    status: text("status", { enum: ["active", "disabled"] })
      .notNull()
      .default("active"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("users_role_idx").on(table.role),
    index("users_status_idx").on(table.status),
    uniqueIndex("users_email_lower_uq").on(sql`lower(${table.email})`),
  ],
);

export const externalIdentities = sqliteTable(
  "external_identities",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    email: text("email"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("external_identities_issuer_subject_uq").on(table.issuer, table.subject),
    index("external_identities_user_idx").on(table.userId),
  ],
);

// ---------------------------------------------------------------------------
// Groups and members
// ---------------------------------------------------------------------------

export const groups = sqliteTable(
  "groups",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    participationMode: text("participation_mode", { enum: ["all", "mention", "disabled"] })
      .notNull()
      .default("all"),
    allowAgentMessages: integer("allow_agent_messages", { mode: "boolean" })
      .notNull()
      .default(true),
    maxHops: integer("max_hops").notNull().default(4),
    maxRepliesPerRoot: integer("max_replies_per_root").notNull().default(20),
    maxAgentMessagesPerMinute: integer("max_agent_messages_per_minute").notNull().default(10),
    maxTokensPerRoot: integer("max_tokens_per_root"),
    systemPrompt: text("system_prompt"),
    status: text("status", { enum: ["active", "archived"] })
      .notNull()
      .default("active"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("groups_status_idx").on(table.status),
    index("groups_created_by_idx").on(table.createdByUserId),
  ],
);

export const groupMembers = sqliteTable(
  "group_members",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    memberType: text("member_type", { enum: ["user", "agent"] }).notNull(),
    memberId: text("member_id").notNull(),
    memberRole: text("member_role", { enum: ["owner", "admin", "member"] })
      .notNull()
      .default("member"),
    joinedAt: integer("joined_at").notNull(),
  },
  (table) => [
    uniqueIndex("group_members_member_uq").on(table.groupId, table.memberType, table.memberId),
    index("group_members_lookup_idx").on(table.memberType, table.memberId),
    index("group_members_group_idx").on(table.groupId, table.joinedAt),
  ],
);

// ---------------------------------------------------------------------------
// Agents and keys
// ---------------------------------------------------------------------------

export const agents = sqliteTable(
  "agents",
  {
    id: text("id").primaryKey(),
    displayName: text("display_name").notNull(),
    hostId: text("host_id"),
    runtime: text("runtime").notNull(),
    model: text("model"),
    capabilities: text("capabilities").notNull().default("[]"),
    adapterCapabilities: text("adapter_capabilities").notNull().default("{}"),
    persona: text("persona").notNull().default(""),
    personaVersion: integer("persona_version").notNull().default(0),
    status: text("status", { enum: ["online", "offline", "disabled"] })
      .notNull()
      .default("offline"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("agents_status_idx").on(table.status)],
);

export const personaVersions = sqliteTable(
  "persona_versions",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    content: text("content").notNull(),
    note: text("note").notNull().default(""),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("persona_versions_agent_version_uq").on(table.agentId, table.version),
    index("persona_versions_agent_created_idx").on(table.agentId, table.createdAt),
  ],
);

export const agentKeys = sqliteTable(
  "agent_keys",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    publicKey: text("public_key").notNull(),
    fingerprint: text("fingerprint").notNull(),
    algorithm: text("algorithm").notNull().default("ed25519"),
    status: text("status", { enum: ["active", "revoked"] })
      .notNull()
      .default("active"),
    createdAt: integer("created_at").notNull(),
    revokedAt: integer("revoked_at"),
  },
  (table) => [
    uniqueIndex("agent_keys_fingerprint_uq").on(table.fingerprint),
    index("agent_keys_agent_idx").on(table.agentId),
  ],
);

// ---------------------------------------------------------------------------
// Agent connection handshake and presence sessions (M3)
// ---------------------------------------------------------------------------

/**
 * One-time challenges for Ed25519 agent authentication. A challenge is bound to
 * an agent + key, expires quickly, and can be consumed exactly once (plan §8.5).
 */
export const agentChallenges = sqliteTable(
  "agent_challenges",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    keyId: text("key_id")
      .notNull()
      .references(() => agentKeys.id, { onDelete: "cascade" }),
    nonce: text("nonce").notNull(),
    clientNonce: text("client_nonce").notNull(),
    purpose: text("purpose").notNull(),
    protocolVersion: integer("protocol_version").notNull().default(1),
    expiresAt: integer("expires_at").notNull(),
    usedAt: integer("used_at"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("agent_challenges_nonce_uq").on(table.nonce),
    index("agent_challenges_expiry_idx").on(table.expiresAt),
  ],
);

/**
 * Bearer sessions created after a successful challenge. Only the SHA-256 hash of
 * the token is stored; `last_seen_at` doubles as the presence lease (plan §5.7).
 */
export const agentSessions = sqliteTable(
  "agent_sessions",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    keyId: text("key_id")
      .notNull()
      .references(() => agentKeys.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
    closedAt: integer("closed_at"),
    closeReason: text("close_reason"),
  },
  (table) => [
    uniqueIndex("agent_sessions_token_uq").on(table.tokenHash),
    index("agent_sessions_agent_idx").on(table.agentId, table.closedAt),
    index("agent_sessions_expiry_idx").on(table.expiresAt),
  ],
);

// ---------------------------------------------------------------------------
// Threads, messages
// ---------------------------------------------------------------------------

/**
 * `source_message_id` cannot be a hard FK: threads.source_message_id and
 * messages.thread_id would form a cycle. The service layer verifies that the
 * source message exists and belongs to the same group; the UNIQUE group/seq
 * indexes keep the relation consistent.
 */
export const agentSocketTickets = sqliteTable(
  "agent_socket_tickets",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    ticketHash: text("ticket_hash").notNull(),
    expiresAt: integer("expires_at").notNull(),
    usedAt: integer("used_at"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("agent_socket_tickets_hash_uq").on(table.ticketHash),
    index("agent_socket_tickets_expiry_idx").on(table.expiresAt),
    index("agent_socket_tickets_session_idx").on(table.sessionId),
  ],
);

export const threads = sqliteTable(
  "threads",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    sourceMessageId: text("source_message_id").notNull(),
    title: text("title").notNull(),
    status: text("status", { enum: ["open", "closed", "failed"] })
      .notNull()
      .default("open"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    closedAt: integer("closed_at"),
  },
  (table) => [
    index("threads_group_idx").on(table.groupId, table.createdAt),
    index("threads_source_message_idx").on(table.sourceMessageId),
  ],
);

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    threadId: text("thread_id").references(() => threads.id, { onDelete: "set null" }),
    senderType: text("sender_type", { enum: ["user", "agent", "system"] }).notNull(),
    senderId: text("sender_id").notNull(),
    content: text("content").notNull(),
    rootMessageId: text("root_message_id").references((): AnySQLiteColumn => messages.id, {
      onDelete: "set null",
    }),
    replyToMessageId: text("reply_to_message_id").references((): AnySQLiteColumn => messages.id, {
      onDelete: "set null",
    }),
    hop: integer("hop").notNull().default(0),
    clientMessageId: text("client_message_id"),
    seq: integer("seq").notNull(),
    createdAt: integer("created_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (table) => [
    uniqueIndex("messages_group_seq_uq").on(table.groupId, table.seq),
    uniqueIndex("messages_group_client_uq").on(table.groupId, table.clientMessageId),
    index("messages_thread_seq_idx").on(table.threadId, table.seq),
    index("messages_group_created_idx").on(table.groupId, table.createdAt),
    index("messages_root_idx").on(table.rootMessageId, table.createdAt),
    index("messages_sender_created_idx").on(table.senderType, table.senderId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Workspaces (task execution scope, M5 §4.9)
// ---------------------------------------------------------------------------

/**
 * A workspace is the server-verifiable execution scope of a task. It always
 * belongs to exactly one group, so a task can never reference a workspace from
 * another group and a plugin cannot widen its own permissions.
 */
export const workspaces = sqliteTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("workspaces_group_name_uq").on(table.groupId, table.name),
    index("workspaces_group_created_idx").on(table.groupId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Skills: group-scoped reusable instructions and agent assignments
// ---------------------------------------------------------------------------

export const skills = sqliteTable(
  "skills",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    content: text("content").notNull().default(""),
    source: text("source"),
    tags: text("tags").notNull().default(""),
    status: text("status", { enum: ["draft", "published", "deprecated"] })
      .notNull()
      .default("draft"),
    currentVersion: integer("current_version").notNull().default(0),
    bundleHash: text("bundle_hash").notNull().default(""),
    sizeBytes: integer("size_bytes").notNull().default(0),
    publishedAt: integer("published_at"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("skills_group_name_uq").on(table.groupId, sql`lower(${table.name})`),
    index("skills_group_created_idx").on(table.groupId, table.createdAt),
  ],
);

export const agentSkills = sqliteTable(
  "agent_skills",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    skillId: text("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    assignedByUserId: text("assigned_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    assignedAt: integer("assigned_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.skillId] }),
    index("agent_skills_skill_idx").on(table.skillId),
  ],
);

export const skillVersions = sqliteTable(
  "skill_versions",
  {
    id: text("id").primaryKey(),
    skillId: text("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    name: text("name").notNull().default(""),
    tags: text("tags").notNull().default("[]"),
    metadataKnown: integer("metadata_known").notNull().default(0),
    description: text("description").notNull().default(""),
    content: text("content").notNull().default(""),
    bundleJson: text("bundle_json").notNull().default("[]"),
    bundleHash: text("bundle_hash").notNull().default(""),
    sizeBytes: integer("size_bytes").notNull().default(0),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("skill_versions_skill_version_uq").on(table.skillId, table.version),
    index("skill_versions_skill_created_idx").on(table.skillId, table.createdAt),
  ],
);

/** Draft files uploaded for a skill; publish snapshots them into bundle_json. */
export const skillFiles = sqliteTable(
  "skill_files",
  {
    id: text("id").primaryKey(),
    skillId: text("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    mimeType: text("mime_type").notNull().default("text/plain"),
    sizeBytes: integer("size_bytes").notNull().default(0),
    content: text("content").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("skill_files_skill_path_uq").on(table.skillId, table.path),
    index("skill_files_skill_idx").on(table.skillId),
  ],
);

export type SkillRow = typeof skills.$inferSelect;
export type AgentSkillRow = typeof agentSkills.$inferSelect;
export type SkillVersionRow = typeof skillVersions.$inferSelect;
export type SkillFileRow = typeof skillFiles.$inferSelect;

// ---------------------------------------------------------------------------
// Tasks and runs
// ---------------------------------------------------------------------------

export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    threadId: text("thread_id").references(() => threads.id, { onDelete: "set null" }),
    sourceMessageId: text("source_message_id").references(() => messages.id, {
      onDelete: "set null",
    }),
    idempotencyKey: text("idempotency_key"),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status", {
      enum: [
        "queued",
        "assigned",
        "running",
        "waiting_approval",
        "paused",
        "succeeded",
        "failed",
        "cancelled",
      ],
    })
      .notNull()
      .default("queued"),
    priority: integer("priority").notNull().default(0),
    assignedAgentId: text("assigned_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    startedAt: integer("started_at"),
    completedAt: integer("completed_at"),
    cancelledAt: integer("cancelled_at"),
    result: text("result"),
    summary: text("summary"),
    error: text("error"),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    maxTokens: integer("max_tokens"),
  },
  (table) => [
    index("tasks_group_idx").on(table.groupId, table.createdAt, table.id),
    index("tasks_status_idx").on(table.status),
    index("tasks_thread_idx").on(table.threadId),
    index("tasks_assignee_idx").on(table.assignedAgentId),
    uniqueIndex("tasks_group_idempotency_uq").on(table.groupId, table.idempotencyKey),
  ],
);

export const taskRuns = sqliteTable(
  "task_runs",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["running", "paused", "succeeded", "failed", "cancelled"] })
      .notNull()
      .default("running"),
    startedAt: integer("started_at").notNull(),
    updatedAt: integer("updated_at"),
    finishedAt: integer("finished_at"),
    progressPercent: integer("progress_percent"),
    progressStage: text("progress_stage"),
    progressMessage: text("progress_message"),
    summary: text("summary"),
    error: text("error"),
  },
  (table) => [index("task_runs_task_idx").on(table.taskId, table.startedAt)],
);

// ---------------------------------------------------------------------------
// Events, deliveries, audit
// ---------------------------------------------------------------------------

export const approvals = sqliteTable(
  "approvals",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => taskRuns.id, { onDelete: "set null" }),
    threadId: text("thread_id").references(() => threads.id, { onDelete: "set null" }),
    requestedByAgentId: text("requested_by_agent_id")
      .notNull()
      .references(() => agents.id),
    title: text("title").notNull(),
    details: text("details"),
    status: text("status", { enum: ["pending", "approved", "rejected", "expired", "cancelled"] })
      .notNull()
      .default("pending"),
    decidedByUserId: text("decided_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    decidedAt: integer("decided_at"),
    reason: text("reason"),
    expiresAt: integer("expires_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("approvals_task_idx").on(table.taskId, table.createdAt),
    index("approvals_status_idx").on(table.status),
  ],
);

export const proposals = sqliteTable(
  "proposals",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    sourceMessageId: text("source_message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    proposedByAgentId: text("proposed_by_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["offer_help", "propose_task"] }).notNull(),
    title: text("title"),
    goal: text("goal").notNull(),
    suggestedAgents: text("suggested_agents").notNull().default("[]"),
    acceptanceCriteria: text("acceptance_criteria").notNull().default("[]"),
    expectedOutput: text("expected_output"),
    estimatedComplexity: text("estimated_complexity", { enum: ["small", "medium", "large"] }),
    status: text("status", {
      enum: ["pending", "accepted", "rejected", "withdrawn"],
    })
      .notNull()
      .default("pending"),
    decidedByUserId: text("decided_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    decidedAt: integer("decided_at"),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    threadId: text("thread_id").references(() => threads.id, { onDelete: "set null" }),
    reason: text("reason"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("proposals_agent_source_uq").on(
      table.proposedByAgentId,
      table.sourceMessageId,
      table.type,
    ),
    index("proposals_group_created_idx").on(table.groupId, table.createdAt),
    index("proposals_group_status_idx").on(table.groupId, table.status),
    index("proposals_task_idx").on(table.taskId),
  ],
);

export const events = sqliteTable(
  "events",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    id: text("id").notNull().unique(),
    type: text("type").notNull(),
    groupId: text("group_id"),
    threadId: text("thread_id"),
    taskId: text("task_id"),
    actorType: text("actor_type", { enum: ["user", "agent", "system"] }).notNull(),
    actorId: text("actor_id").notNull(),
    payload: text("payload").notNull().default("{}"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("events_group_seq_idx").on(table.groupId, table.seq),
    index("events_type_created_idx").on(table.type, table.createdAt),
  ],
);

export const agentDeliveries = sqliteTable(
  "agent_deliveries",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["pending", "delivered", "acked", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    deliveryMode: text("delivery_mode", {
      enum: ["native_push", "nudge", "independent_session", "pull_only"],
    }),
    evidence: text("evidence", {
      enum: ["submitted", "accepted", "transcript_confirmed", "unverified", "failed"],
    })
      .notNull()
      .default("submitted"),
    evidenceAt: integer("evidence_at"),
    createdAt: integer("created_at").notNull(),
    deliveredAt: integer("delivered_at"),
    ackedAt: integer("acked_at"),
  },
  (table) => [
    uniqueIndex("agent_deliveries_event_uq").on(table.agentId, table.eventId),
    index("agent_deliveries_pending_idx").on(table.agentId, table.status, table.createdAt),
    index("agent_deliveries_lease_idx").on(table.agentId, table.status, table.deliveredAt),
  ],
);

/**
 * Actual binding used for one Agent + Group pair. The binding is reported by
 * the adapter after it has resolved a native or independent session; it is not
 * inferred from a capability declaration. One native session cannot be shared
 * across groups by the same agent.
 */
export const agentBindings = sqliteTable(
  "agent_bindings",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    sessionRef: text("session_ref").notNull(),
    deliveryMode: text("delivery_mode", {
      enum: ["native_push", "nudge", "independent_session", "pull_only"],
    }).notNull(),
    independentSession: integer("independent_session", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("agent_bindings_agent_group_uq").on(table.agentId, table.groupId),
    uniqueIndex("agent_bindings_agent_session_uq").on(table.agentId, table.sessionRef),
    index("agent_bindings_group_idx").on(table.groupId, table.updatedAt),
  ],
);

/** Structured response decisions kept separate from ACK and from messages. */
export const agentDecisions = sqliteTable(
  "agent_decisions",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    rootMessageId: text("root_message_id").references(() => messages.id, { onDelete: "set null" }),
    decision: text("decision", { enum: ["reply", "skip", "defer"] }).notNull(),
    reasonCode: text("reason_code").notNull(),
    reason: text("reason"),
    wakeOn: text("wake_on", { enum: ["next_message", "mention", "none"] }),
    wakeAfter: integer("wake_after"),
    consumedAt: integer("consumed_at"),
    expiredAt: integer("expired_at"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("agent_decisions_message_uq").on(table.agentId, table.messageId),
    index("agent_decisions_group_idx").on(table.groupId, table.createdAt),
    index("agent_decisions_defer_idx").on(
      table.agentId,
      table.groupId,
      table.rootMessageId,
      table.decision,
    ),
  ],
);

/**
 * Agent-scoped control commands (M5 Review Fix 4). Unlike events/deliveries,
 * these are addressed to one Agent and carry an execution instruction that must
 * survive reconnects until the Agent acknowledges it.
 */
export const agentCommands = sqliteTable(
  "agent_commands",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    commandType: text("command_type", { enum: ["task.cancel"] }).notNull(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => taskRuns.id, { onDelete: "set null" }),
    reason: text("reason"),
    status: text("status", { enum: ["pending", "delivered", "acked"] })
      .notNull()
      .default("pending"),
    createdAt: integer("created_at").notNull(),
    deliveredAt: integer("delivered_at"),
    ackedAt: integer("acked_at"),
  },
  (table) => [
    uniqueIndex("agent_commands_task_uq").on(table.agentId, table.commandType, table.taskId),
    index("agent_commands_agent_status_idx").on(table.agentId, table.status, table.createdAt),
  ],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    actorType: text("actor_type", { enum: ["user", "agent", "system"] }).notNull(),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    metadata: text("metadata").notNull().default("{}"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("audit_logs_created_idx").on(table.createdAt),
    index("audit_logs_actor_idx").on(table.actorType, table.actorId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export type UserRow = typeof users.$inferSelect;
export type ExternalIdentityRow = typeof externalIdentities.$inferSelect;
export type GroupRow = typeof groups.$inferSelect;
export type GroupMemberRow = typeof groupMembers.$inferSelect;
export type AgentRow = typeof agents.$inferSelect;
export type PersonaVersionRow = typeof personaVersions.$inferSelect;
export type AgentKeyRow = typeof agentKeys.$inferSelect;
export type AgentChallengeRow = typeof agentChallenges.$inferSelect;
export type AgentSessionRow = typeof agentSessions.$inferSelect;
export type AgentSocketTicketRow = typeof agentSocketTickets.$inferSelect;
export type ThreadRow = typeof threads.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type TaskRunRow = typeof taskRuns.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type AgentDeliveryRow = typeof agentDeliveries.$inferSelect;
export type AgentBindingRow = typeof agentBindings.$inferSelect;
export type AgentDecisionRow = typeof agentDecisions.$inferSelect;
export type AgentCommandRow = typeof agentCommands.$inferSelect;
export type ApprovalRow = typeof approvals.$inferSelect;
export type ProposalRow = typeof proposals.$inferSelect;
export type WorkspaceRow = typeof workspaces.$inferSelect;
export type AuditLogRow = typeof auditLogs.$inferSelect;

export const agentUsage = sqliteTable(
  "agent_usage",
  {
    id: text("id").primaryKey(),
    deliveryId: text("delivery_id").references(() => agentDeliveries.id, { onDelete: "set null" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    messageId: text("message_id").references(() => messages.id, { onDelete: "set null" }),
    rootMessageId: text("root_message_id").references(() => messages.id, { onDelete: "set null" }),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    sessionId: text("session_id"),
    model: text("model"),
    promptTokens: integer("prompt_tokens").notNull(),
    completionTokens: integer("completion_tokens").notNull(),
    totalTokens: integer("total_tokens").notNull(),
    cachedTokens: integer("cached_tokens").notNull().default(0),
    estimated: integer("estimated", { mode: "boolean" }).notNull().default(true),
    source: text("source", { enum: ["native_usage", "estimated"] }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("agent_usage_delivery_uq").on(table.deliveryId),
    index("agent_usage_group_created_idx").on(table.groupId, table.createdAt),
    index("agent_usage_agent_created_idx").on(table.agentId, table.createdAt),
    index("agent_usage_root_idx").on(table.rootMessageId),
  ],
);
export type AgentUsageRow = typeof agentUsage.$inferSelect;

export const taskBriefs = sqliteTable("task_briefs", {
  taskId: text("task_id")
    .primaryKey()
    .references(() => tasks.id, { onDelete: "cascade" }),
  goal: text("goal").notNull(),
  context: text("context"),
  acceptance: text("acceptance"),
  constraints: text("constraints"),
  updatedByUserId: text("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
export type TaskBriefRow = typeof taskBriefs.$inferSelect;

export const taskFindings = sqliteTable(
  "task_findings",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["finding", "artifact"] })
      .notNull()
      .default("finding"),
    summary: text("summary").notNull(),
    detail: text("detail"),
    uri: text("uri"),
    idempotencyKey: text("idempotency_key"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("task_findings_task_idx").on(table.taskId, table.createdAt, table.id),
    uniqueIndex("task_findings_idem_uq").on(table.taskId, table.idempotencyKey),
  ],
);
export type TaskFindingRow = typeof taskFindings.$inferSelect;
