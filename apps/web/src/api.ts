export type RbacRole = "owner" | "admin" | "member" | "readonly";
export type TaskStatus =
  | "queued"
  | "assigned"
  | "running"
  | "waiting_approval"
  | "paused"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface AuthInfo {
  authMode: "dev" | "access";
}

export interface User {
  id: string;
  displayName: string;
  email: string | null;
  role: RbacRole;
  status: "active" | "disabled";
  createdAt?: number;
  updatedAt?: number;
}

export interface Group {
  id: string;
  name: string;
  description: string | null;
  status: "active" | "archived";
  memberRole?: "owner" | "admin" | "member" | "readonly";
  participationMode: "all" | "mention" | "disabled";
  allowAgentMessages: boolean;
  maxHops: number;
  maxRepliesPerRoot: number;
  maxAgentMessagesPerMinute: number;
  createdAt: number;
  updatedAt: number;
}

export interface Member {
  groupId: string;
  memberType: "user" | "agent";
  memberId: string;
  memberRole: "owner" | "admin" | "member";
  joinedAt: number;
  displayName: string;
  status: string;
  online?: boolean;
}

export interface MemberCandidate {
  memberType: "user" | "agent";
  memberId: string;
  displayName: string;
  status: string;
}

export interface Message {
  id: string;
  groupId: string;
  threadId: string | null;
  senderType: "user" | "agent" | "system";
  senderId: string;
  content: string;
  rootMessageId: string | null;
  replyToMessageId: string | null;
  hop: number;
  seq: number;
  createdAt: number;
}

export interface Thread {
  id: string;
  groupId: string;
  sourceMessageId: string;
  title: string;
  status: "open" | "closed" | "failed";
  createdByUserId: string;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
}

export interface Task {
  id: string;
  groupId: string;
  threadId: string | null;
  sourceMessageId: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: string;
  assignedAgentId: string | null;
  createdByUserId: string;
  idempotencyKey: string | null;
  workspaceId: string | null;
  result: string | null;
  summary: string | null;
  error: string | null;
  startedAt: number | null;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface TaskBrief {
  goal: string;
  context: string;
  acceptance: string;
  constraints: string;
  updatedAt: number;
}

export interface TaskFinding {
  id: string;
  taskId: string;
  agentId: string;
  kind: "finding" | "artifact" | string;
  summary: string;
  detail: string | null;
  uri: string | null;
  createdAt: number;
}

export interface TaskContext {
  task: Task;
  brief: TaskBrief | null;
  findings: TaskFinding[];
  tokenUsage: { native: number; estimated: number; total: number; limit: number | null };
}

export interface ThreadDetail {
  thread: Thread;
  sourceMessage: Message | null;
  messageCount: number;
  lastMessageAt: number | null;
  task: Task | null;
}

export interface Approval {
  id: string;
  taskId: string;
  runId: string | null;
  threadId: string | null;
  requestedByAgentId: string;
  title: string;
  details: string | null;
  status: "pending" | "approved" | "rejected" | "expired" | "cancelled";
  decidedByUserId: string | null;
  decidedAt: number | null;
  reason: string | null;
  expiresAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface EventRow {
  seq: number;
  id: string;
  type: string;
  groupId: string | null;
  threadId: string | null;
  taskId: string | null;
  actorType: "user" | "agent" | "system";
  actorId: string;
  payload: unknown;
  createdAt: number;
}

export interface TaskRun {
  id: string;
  taskId: string;
  agentId: string;
  status: "running" | "succeeded" | "failed" | "cancelled" | "paused";
  attempt: number;
  startedAt: number;
  finishedAt: number | null;
  summary: string | null;
  error: string | null;
  progressPercent: number | null;
  progressStage: string | null;
  progressMessage: string | null;
  updatedAt: number;
}

export interface Delivery {
  id: string;
  agentId: string;
  eventId: string;
  status: "pending" | "delivered" | "acked" | "failed";
  attempts: number;
  createdAt: number;
  deliveredAt: number | null;
  ackedAt: number | null;
  lastError: string | null;
}

export interface DeliveryItem {
  delivery: Delivery;
  agentDisplayName: string;
  eventType: string;
}

export interface DecisionStats {
  total: number;
  byDecision: { reply: number; skip: number; defer: number };
  byReasonCode: { reasonCode: string; count: number }[];
  activeDefer: number;
  expired: number;
}

export interface TokenUsageStats {
  since: number;
  until: number;
  totals: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedTokens: number;
    estimatedTokens: number;
    nativeTokens: number;
    records: number;
  };
  byAgent: {
    agentId: string;
    displayName: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimatedTokens: number;
    records: number;
  }[];
  byDay: { day: string; totalTokens: number; estimatedTokens: number; records: number }[];
  topRoots: { rootMessageId: string; totalTokens: number }[];
  budget: { maxTokensPerRoot: number | null };
}

export type ProposalType = "offer_help" | "propose_task";
export interface Proposal {
  id: string;
  groupId: string;
  sourceMessageId: string;
  proposedByAgentId: string;
  proposerDisplayName: string;
  type: ProposalType;
  title: string | null;
  goal: string;
  suggestedAgents: { agentId: string; reason?: string }[];
  acceptanceCriteria: string[];
  expectedOutput: string | null;
  estimatedComplexity: string | null;
  status: "pending" | "accepted" | "rejected" | "withdrawn";
  decidedByUserId: string | null;
  decidedAt: number | null;
  taskId: string | null;
  threadId: string | null;
  reason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface GroupMetrics {
  since: number;
  until: number;
  messages: { user: number; agent: number; system: number };
  deliveries: { total: number; acked: number; failed: number };
  decisions: { reply: number; skip: number; defer: number };
  tasks: { total: number; succeeded: number; failed: number; cancelled: number };
  approvals: { approved: number; rejected: number };
  tokens: { total: number; native: number; estimated: number };
  effectiveReplyRate: number;
  duplicateRatio: number;
  pleasantryRatio: number;
  skipRate: number;
  deferRate: number;
  taskCompletionRate: number;
  approvalRejectionRate: number;
}

export interface DeliveryStats {
  statuses: Record<string, number>;
  oldestPendingAt: number | null;
}

export interface Workspace {
  id: string;
  groupId: string;
  name: string;
  createdByUserId: string;
  createdAt: number;
}

export interface SkillVersion {
  metadataKnown: boolean;
  id: string;
  skillId: string;
  version: number;
  name: string;
  description: string;
  tags: string[];
  content: string;
  bundleHash: string;
  sizeBytes: number;
  publishedByUserId: string;
  createdAt: number;
}

export interface SkillFile {
  id: string;
  skillId: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  content: string;
  updatedAt: number;
}

export interface Skill {
  id: string;
  groupId: string;
  name: string;
  description: string;
  content: string;
  source: string | null;
  tags: string[];
  status: "draft" | "published" | "deprecated";
  currentVersion: number;
  bundleHash: string;
  sizeBytes: number;
  publishedAt: number | null;
  createdByUserId: string;
  createdAt: number;
  updatedAt: number;
  agents: { id: string; displayName: string }[];
}

export interface GroupAgent {
  id: string;
  displayName: string;
  status: Agent["status"];
}

export interface Agent {
  id: string;
  displayName: string;
  runtime: string;
  model: string | null;
  capabilities: string;
  adapterCapabilities?: string;
  persona: string;
  status: string;
  hostId: string | null;
  createdAt: number;
  updatedAt: number;
  online?: boolean;
}

export interface PersonaVersion {
  id: string;
  agentId: string;
  version: number;
  content: string;
  note: string;
  createdByUserId: string;
  createdAt: number;
}

export interface PersonaTemplate {
  id: string;
  name: string;
  description: string;
  persona: string;
}

export interface AgentKey {
  id: string;
  agentId: string;
  fingerprint: string;
  publicKey: string;
  status: "active" | "revoked";
  createdAt: number;
  revokedAt: number | null;
}

export interface Page<T> {
  items: T[];
  nextCursor: T extends { seq: number } ? number | null : string | null;
}

export interface MeResponse {
  user: { id: string; displayName: string; email: string | null; role: RbacRole };
  server: { serverId: string };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  baseUrl?: string;
  devEmail?: string | null;
  fetchImpl?: FetchLike;
}

export class ApiClient {
  private devEmail: string | null;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? "";
    this.devEmail = options.devEmail ?? null;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  setDevEmail(email: string | null): void {
    this.devEmail = email;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    if (this.devEmail) headers.set("x-dev-user-email", this.devEmail);
    const response = await this.fetchImpl(this.baseUrl + path, { ...init, headers });
    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      const error = (parsed as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new ApiError(
        response.status,
        error?.code ?? "http_error",
        error?.message ?? `request failed with status ${response.status}`,
      );
    }
    return parsed as T;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>(path);
  }

  post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: "PATCH", body: JSON.stringify(body) });
  }

  put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: "PUT", body: JSON.stringify(body) });
  }

  delete<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: "DELETE",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  authInfo(): Promise<AuthInfo> {
    return this.get<AuthInfo>("/api/v1/auth-info");
  }

  me(): Promise<MeResponse> {
    return this.get<MeResponse>("/api/v1/me");
  }

  listGroups(): Promise<{ groups: Group[] }> {
    return this.get("/api/v1/groups");
  }

  createGroup(body: { name: string; description?: string }): Promise<{ group: Group }> {
    return this.post("/api/v1/groups", body);
  }

  deleteGroup(groupId: string): Promise<void> {
    return this.delete(`/api/v1/groups/${groupId}`);
  }

  setGroupStatus(groupId: string, status: "active" | "archived"): Promise<{ group: Group }> {
    return this.patch(`/api/v1/groups/${groupId}`, { status });
  }

  getGroup(groupId: string): Promise<{ group: Group }> {
    return this.get(`/api/v1/groups/${groupId}`);
  }

  updateGroup(
    groupId: string,
    body: {
      name?: string;
      description?: string | null;
      status?: Group["status"];
      settings?: {
        participationMode: Group["participationMode"];
        allowAgentMessages: boolean;
        maxHops: number;
        maxRepliesPerRoot: number;
        maxAgentMessagesPerMinute: number;
      };
    },
  ): Promise<{ group: Group }> {
    return this.patch(`/api/v1/groups/${groupId}`, body);
  }

  listMemberCandidates(
    groupId: string,
    kind: "user" | "agent",
    q?: string,
  ): Promise<{ candidates: MemberCandidate[] }> {
    const params = new URLSearchParams({ memberType: kind });
    if (q) params.set("q", q);
    return this.request(
      `/api/v1/groups/${encodeURIComponent(groupId)}/member-candidates?${params}`,
    );
  }

  listMembers(groupId: string): Promise<{ members: Member[] }> {
    return this.get(`/api/v1/groups/${groupId}/members`);
  }

  addMember(
    groupId: string,
    body: { memberType: "user" | "agent"; memberId: string; memberRole?: string },
  ): Promise<{ member: Member }> {
    return this.post(`/api/v1/groups/${groupId}/members`, body);
  }

  updateMemberRole(
    groupId: string,
    memberType: "user" | "agent",
    memberId: string,
    memberRole: string,
  ): Promise<{ member: Member }> {
    return this.patch(`/api/v1/groups/${groupId}/members/${memberType}/${memberId}`, {
      memberRole,
    });
  }

  removeMember(groupId: string, memberType: "user" | "agent", memberId: string): Promise<void> {
    return this.delete(`/api/v1/groups/${groupId}/members/${memberType}/${memberId}`);
  }

  listGroupAgents(groupId: string): Promise<{ agents: GroupAgent[] }> {
    return this.get(`/api/v1/groups/${groupId}/agents`);
  }

  listMessages(
    groupId: string,
    options: { limit?: number; cursor?: number; before?: number } = {},
  ): Promise<{ items: Message[]; nextCursor: number | null; eventCursor: number }> {
    return this.get(`/api/v1/groups/${groupId}/messages${queryString(options)}`);
  }

  postMessage(
    groupId: string,
    body: {
      content: string;
      threadId?: string;
      replyToMessageId?: string;
      clientMessageId?: string;
    },
  ): Promise<{ message: Message }> {
    return this.post(`/api/v1/groups/${groupId}/messages`, body);
  }

  deleteMessage(messageId: string): Promise<void> {
    return this.delete(`/api/v1/messages/${messageId}`);
  }

  listThreads(
    groupId: string,
    options: { status?: string; limit?: number; cursor?: string } = {},
  ): Promise<{ items: Thread[]; nextCursor: string | null }> {
    return this.get(`/api/v1/groups/${groupId}/threads${queryString(options)}`);
  }

  createThread(
    groupId: string,
    body: { sourceMessageId: string; title: string },
  ): Promise<{ thread: Thread }> {
    return this.post(`/api/v1/groups/${groupId}/threads`, body);
  }

  getThread(threadId: string): Promise<ThreadDetail> {
    return this.get(`/api/v1/threads/${threadId}`);
  }

  listThreadMessages(
    threadId: string,
    options: { limit?: number; cursor?: number; before?: number } = {},
  ): Promise<{ items: Message[]; nextCursor: number | null }> {
    return this.get(`/api/v1/threads/${threadId}/messages${queryString(options)}`);
  }

  postThreadMessage(
    threadId: string,
    body: { content: string; replyToMessageId?: string },
  ): Promise<{ message: Message }> {
    return this.post(`/api/v1/threads/${threadId}/messages`, body);
  }

  listThreadEvents(
    threadId: string,
    options: { limit?: number; cursor?: string } = {},
  ): Promise<{ items: EventRow[]; nextCursor: string | null }> {
    return this.get(`/api/v1/threads/${threadId}/events${queryString(options)}`);
  }

  closeThread(threadId: string): Promise<{ thread: Thread }> {
    return this.post(`/api/v1/threads/${threadId}/close`);
  }

  listTasks(
    groupId: string,
    options: { status?: string; limit?: number; cursor?: string } = {},
  ): Promise<{ items: Task[]; nextCursor: string | null }> {
    return this.get(`/api/v1/groups/${groupId}/tasks${queryString(options)}`);
  }

  createTask(
    groupId: string,
    body: {
      sourceMessageId: string;
      title: string;
      description?: string;
      assignedAgentId?: string;
      workspaceId?: string;
      idempotencyKey?: string;
    },
  ): Promise<{ task: Task; threadId: string }> {
    return this.post(`/api/v1/groups/${groupId}/tasks`, body);
  }

  getTask(taskId: string): Promise<{ task: Task }> {
    return this.get(`/api/v1/tasks/${taskId}`);
  }

  getTaskBrief(taskId: string): Promise<{ brief: TaskBrief | null }> {
    return this.get(`/api/v1/tasks/${taskId}/brief`);
  }

  upsertTaskBrief(
    taskId: string,
    body: { goal: string; context: string; acceptance: string; constraints: string },
  ): Promise<{ brief: TaskBrief }> {
    return this.put(`/api/v1/tasks/${taskId}/brief`, body);
  }

  listTaskFindings(taskId: string): Promise<{ findings: TaskFinding[] }> {
    return this.get(`/api/v1/tasks/${taskId}/findings`);
  }

  getTaskContext(taskId: string): Promise<{ context: TaskContext }> {
    return this.get(`/api/v1/tasks/${taskId}/context`);
  }

  assignTask(taskId: string, agentId: string): Promise<{ task: Task }> {
    return this.post(`/api/v1/tasks/${taskId}/assign`, { agentId });
  }

  pauseTask(taskId: string): Promise<{ task: Task; run: TaskRun }> {
    return this.post(`/api/v1/tasks/${taskId}/pause`);
  }

  resumeTask(taskId: string): Promise<{ task: Task; run: TaskRun }> {
    return this.post(`/api/v1/tasks/${taskId}/resume`);
  }

  cancelTask(taskId: string, reason?: string): Promise<{ task: Task }> {
    return this.post(`/api/v1/tasks/${taskId}/cancel`, { reason });
  }

  listApprovals(taskId: string): Promise<{ approvals: Approval[] }> {
    return this.get(`/api/v1/tasks/${taskId}/approvals`);
  }

  approve(approvalId: string): Promise<{ approval: Approval; task: Task }> {
    return this.post(`/api/v1/approvals/${approvalId}/approve`);
  }

  reject(approvalId: string, reason: string): Promise<{ approval: Approval; task: Task }> {
    return this.post(`/api/v1/approvals/${approvalId}/reject`, { reason });
  }

  listEvents(
    groupId: string,
    options: { limit?: number; cursor?: string } = {},
  ): Promise<{ items: EventRow[]; nextCursor: string | null }> {
    return this.get(`/api/v1/groups/${groupId}/events${queryString(options)}`);
  }

  listDeliveries(
    groupId: string,
    options: { status?: string; agentId?: string; limit?: number; cursor?: string } = {},
  ): Promise<{ items: DeliveryItem[]; nextCursor: string | null }> {
    return this.get(`/api/v1/groups/${groupId}/deliveries${queryString(options)}`);
  }

  retryDelivery(groupId: string, deliveryId: string): Promise<{ delivery: Delivery }> {
    return this.post(`/api/v1/groups/${groupId}/deliveries/${deliveryId}/retry`, undefined);
  }

  decisionStats(groupId: string): Promise<DecisionStats> {
    return this.get(`/api/v1/groups/${groupId}/decisions/stats`);
  }

  listProposals(
    groupId: string,
    status?: string,
  ): Promise<{ items: Proposal[]; nextCursor: string | null }> {
    const query = status ? `?status=${status}` : "";
    return this.request(`/api/v1/groups/${groupId}/proposals${query}`);
  }

  acceptProposal(proposalId: string): Promise<Proposal> {
    return this.request(`/api/v1/proposals/${proposalId}/accept`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  rejectProposal(proposalId: string, reason: string): Promise<Proposal> {
    return this.request(`/api/v1/proposals/${proposalId}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  }

  metrics(groupId: string): Promise<GroupMetrics> {
    return this.request(`/api/v1/groups/${groupId}/metrics`);
  }

  tokenUsage(groupId: string): Promise<TokenUsageStats> {
    return this.get(`/api/v1/groups/${groupId}/token-usage`);
  }

  deliveryStats(groupId: string): Promise<DeliveryStats> {
    return this.get(`/api/v1/groups/${groupId}/deliveries/stats`);
  }

  listWorkspaces(groupId: string): Promise<{ workspaces: Workspace[] }> {
    return this.get(`/api/v1/groups/${groupId}/workspaces`);
  }

  createWorkspace(groupId: string, name: string): Promise<{ workspace: Workspace }> {
    return this.post(`/api/v1/groups/${groupId}/workspaces`, { name });
  }

  listSkills(groupId: string): Promise<{ skills: Skill[] }> {
    return this.get(`/api/v1/groups/${groupId}/skills`);
  }

  createSkill(
    groupId: string,
    body: {
      name: string;
      description?: string;
      content?: string;
      source?: string | null;
      tags?: string[];
    },
  ): Promise<{ skill: Skill }> {
    return this.post(`/api/v1/groups/${groupId}/skills`, body);
  }

  updateSkill(
    skillId: string,
    body: Partial<{
      name: string;
      description: string;
      content: string;
      source: string | null;
      tags: string[];
    }>,
  ): Promise<{ skill: Skill }> {
    return this.patch(`/api/v1/skills/${skillId}`, body);
  }

  deleteSkill(skillId: string): Promise<void> {
    return this.delete(`/api/v1/skills/${skillId}`);
  }

  publishSkill(skillId: string): Promise<{ skill: Skill; version: { version: number } }> {
    return this.post(`/api/v1/skills/${skillId}/publish`, {});
  }

  listSkillVersions(skillId: string): Promise<{ versions: SkillVersion[] }> {
    return this.get(`/api/v1/skills/${skillId}/versions`);
  }

  listSkillFiles(skillId: string): Promise<{ files: SkillFile[] }> {
    return this.get(`/api/v1/skills/${skillId}/files`);
  }

  deprecateSkill(skillId: string): Promise<{ skill: Skill }> {
    return this.post(`/api/v1/skills/${skillId}/deprecate`, {});
  }

  assignSkill(skillId: string, agentId: string): Promise<{ skill: Skill }> {
    return this.post(`/api/v1/skills/${skillId}/agents/${agentId}`, {});
  }

  unassignSkill(skillId: string, agentId: string): Promise<{ skill: Skill }> {
    return this.delete(`/api/v1/skills/${skillId}/agents/${agentId}`);
  }

  listAgents(): Promise<{ agents: Agent[] }> {
    return this.get("/api/v1/agents");
  }

  registerAgent(body: {
    displayName: string;
    runtime: string;
    model?: string;
    capabilities?: string[];
    publicKey: string;
  }): Promise<{ agent: Agent; key: AgentKey }> {
    return this.post("/api/v1/agents", body);
  }

  disableAgent(agentId: string, reason?: string): Promise<{ agent: Agent }> {
    return this.post(`/api/v1/agents/${agentId}/disable`, { reason });
  }

  enableAgent(agentId: string): Promise<{ agent: Agent }> {
    return this.post(`/api/v1/agents/${agentId}/enable`);
  }

  updateAgentPersona(agentId: string, persona: string): Promise<{ agent: Agent }> {
    return this.patch(`/api/v1/agents/${agentId}/persona`, { persona });
  }

  listPersonaVersions(agentId: string): Promise<{ versions: PersonaVersion[] }> {
    return this.get(`/api/v1/agents/${agentId}/persona/versions`);
  }

  rollbackPersona(agentId: string, version: number): Promise<{ agent: Agent }> {
    return this.post(`/api/v1/agents/${agentId}/persona/rollback`, { version });
  }

  listPersonaTemplates(): Promise<{ templates: PersonaTemplate[] }> {
    return this.get("/api/v1/persona-templates");
  }

  listAgentKeys(agentId: string): Promise<{ keys: AgentKey[] }> {
    return this.get(`/api/v1/agents/${agentId}/keys`);
  }

  addAgentKey(agentId: string, publicKey: string): Promise<{ key: AgentKey }> {
    return this.post(`/api/v1/agents/${agentId}/keys`, { publicKey });
  }

  revokeAgentKey(agentId: string, keyId: string): Promise<{ key: AgentKey }> {
    return this.post(`/api/v1/agents/${agentId}/keys/${keyId}/revoke`);
  }

  listUsers(): Promise<{ users: User[] }> {
    return this.get("/api/v1/users");
  }

  createUser(body: {
    displayName: string;
    email?: string;
    role?: RbacRole;
  }): Promise<{ user: User }> {
    return this.post("/api/v1/users", body);
  }

  setUserRole(userId: string, role: RbacRole): Promise<{ user: User }> {
    return this.patch(`/api/v1/users/${userId}`, { role });
  }

  disableUser(userId: string): Promise<{ user: User }> {
    return this.post(`/api/v1/users/${userId}/disable`);
  }

  enableUser(userId: string): Promise<{ user: User }> {
    return this.post(`/api/v1/users/${userId}/enable`);
  }

  async realtimeTicket(): Promise<{ ticket: string; expiresAt: number }> {
    return this.post("/api/v1/realtime/ticket");
  }
}

function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : "";
}

export function parseEventPayload(event: EventRow): Record<string, unknown> {
  try {
    const parsed =
      typeof event.payload === "string" ? (JSON.parse(event.payload) as unknown) : event.payload;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function messageFromEvent(event: EventRow, groupId: string): Message | null {
  if (event.type !== "message.created") return null;
  const payload = parseEventPayload(event);
  const content = payload.content;
  const messageId = payload.messageId;
  if (typeof content !== "string" || typeof messageId !== "string") return null;
  return {
    id: messageId,
    groupId,
    threadId: typeof payload.threadId === "string" ? payload.threadId : event.threadId,
    senderType:
      payload.senderType === "agent" || payload.senderType === "system"
        ? payload.senderType
        : "user",
    senderId: typeof payload.senderId === "string" ? payload.senderId : event.actorId,
    content,
    rootMessageId: typeof payload.rootMessageId === "string" ? payload.rootMessageId : null,
    replyToMessageId:
      typeof payload.replyToMessageId === "string" ? payload.replyToMessageId : null,
    hop: typeof payload.hop === "number" ? payload.hop : 0,
    seq: typeof payload.seq === "number" ? payload.seq : event.seq,
    createdAt: event.createdAt,
  };
}
