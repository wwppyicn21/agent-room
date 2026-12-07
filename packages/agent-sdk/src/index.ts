import { randomBytes, sign as signBytes, type KeyObject } from "node:crypto";
import {
  AGENT_PROTOCOL_VERSION,
  buildAgentChallengeString,
  fingerprintOfPublicKeyDer,
  type AgentDeliveryContext,
} from "@room/protocol";

/** Minimal WebSocket surface the SDK needs; tests inject a fake implementation. */
export interface WebSocketLike {
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  send(data: string): void;
  close(): void;
}

export interface AgentEvent {
  eventId: string;
  eventType: string;
  timestamp: string;
  correlationId: string;
  causationId: string | null;
  groupId: string | null;
  threadId: string | null;
  taskId: string | null;
  payload: Record<string, unknown>;
  context?: AgentDeliveryContext;
  deliveryMode?: string | null;
  evidence?: string | null;
}

export interface AgentSessionInfo {
  agentId: string;
  displayName: string;
  runtime: string;
  token: string;
  expiresAt: string;
}

/**
 * What the Agent decided for a delivered group message (plan §5.5):
 * `reply` posts a public message, `skip` consumes the delivery without one.
 */
export type ParticipationResult =
  | { action: "reply"; text: string }
  | { action: "skip"; reason?: string; reasonCode?: string }
  | {
      action: "defer";
      reason?: string;
      reasonCode?: string;
      wakeOn?: "next_message" | "mention" | "none";
      wakeAfter?: string;
    };

export interface AgentClientOptions {
  baseUrl: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: new (url: string) => WebSocketLike;
  /**
   * Delivery handler. Delivery is at-least-once: the same `deliveryId` can be
   * redelivered after a missing ack or a reconnect, and `attempt` counts the
   * deliveries observed by this client. Applications must be idempotent per
   * `deliveryId` if they perform side effects.
   */
  onEvent?: (
    event: AgentEvent,
    context: { deliveryId: string; attempt: number },
  ) => void | ParticipationResult | Promise<void | ParticipationResult>;
  /**
   * Observe the structured decision for a delivery. Reply/skip/defer are
   * reported separately from the ACK so the Room server can record a decision
   * without inventing a public message.
   */
  onDecision?: (
    event: AgentEvent,
    decision: ParticipationResult,
    context: { deliveryId: string },
  ) => void | Promise<void>;
  /**
   * Acknowledge deliveries after the handler resolves (default true). Automatic
   * replies are acknowledged only after the server confirms `message.sent` for
   * the derived `clientMessageId`; terminal rejections end the delivery, while
   * retryable errors keep it unacked with a backoff.
   */
  autoAck?: boolean;
  /** How long to wait for `message.sent` before leaving a reply unacked (default 10s). */
  replyAckTimeoutMs?: number;
  /** Backoff before retrying a reply after a retryable error (default 5s). */
  replyRetryBackoffMs?: number;
  /**
   * Called after a (re)connect with the tasks this Agent still owns. Use it to
   * reload Thread context and resume work after a crash or a server restart.
   */
  onRecover?: (tasks: AgentTaskView[]) => void;
  /**
   * A server-issued control command. The SDK awaits the handler and only then
   * acknowledges the command; throwing leaves it unacknowledged so a reconnect
   * retries it. Use `commandId` to deduplicate side effects.
   */
  onTaskCancel?: (command: TaskCancelCommand) => void | Promise<void>;
}

/** A durable control instruction addressed to this Agent. */
export interface TaskCancelCommand {
  commandId: string;
  type: "task.cancel";
  taskId: string;
  runId: string | null;
  reason: string | null;
  createdAt: string;
}

/** A task owned by this Agent, as returned by the recovery endpoints. */
export interface AgentTaskView {
  task: Record<string, unknown>;
  run: Record<string, unknown> | null;
  thread: Record<string, unknown> | null;
  workspace: Record<string, unknown> | null;
}

export interface AgentTaskFinding {
  id: string;
  taskId: string;
  agentId: string;
  kind: "finding" | "artifact";
  summary: string;
  detail: string | null;
  uri: string | null;
  createdAt: number;
}

export interface AgentTaskContext {
  task: Record<string, unknown>;
  thread: Record<string, unknown> | null;
  brief: Record<string, unknown> | null;
  findings: AgentTaskFinding[];
  tokenUsage: { native: number; estimated: number; total: number; limit: number | null };
  workspace: Record<string, unknown> | null;
}

export interface AgentContextMessage {
  seq: number;
  id: string;
  sender: { id: string; type: "user" | "agent" | "system"; displayName: string };
  content: string;
  createdAt: string;
}

export interface AgentGroupContext {
  group: { id: string; title: string };
  thread: { id: string; title: string; status: string } | null;
  task: {
    id: string;
    title: string;
    status: string;
    assignedAgentId: string | null;
  } | null;
  messages: AgentContextMessage[];
  nextCursor: number | null;
  eventCursor: number;
  total?: number;
  oldestSeq?: number | null;
  truncated: boolean;
  contextMaxChars: number;
}

export interface AgentSkillSummary {
  id: string;
  groupId: string;
  metadataKnown?: boolean;
  name: string;
  description: string;
  tags: string[];
  version: number;
  bundleHash: string;
  sizeBytes: number;
  updatedAt: number;
}

export interface AgentSkillDetail {
  skill: AgentSkillSummary;
  instructions: string;
  files: { path: string; mimeType: string; sizeBytes: number }[];
  untrusted: true;
}

export type ProposalType = "offer_help" | "propose_task";

export interface ProposalView {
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
  estimatedComplexity: "small" | "medium" | "large" | null;
  status: "pending" | "accepted" | "rejected" | "withdrawn";
  taskId: string | null;
  threadId: string | null;
  reason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProposalCreateInput {
  type: ProposalType;
  sourceMessageId: string;
  title?: string;
  goal: string;
  suggestedAgents?: { agentId: string; reason?: string }[];
  acceptanceCriteria?: string[];
  expectedOutput?: string;
  estimatedComplexity?: "small" | "medium" | "large";
}

export function publicKeyFingerprint(publicKey: KeyObject): string {
  return fingerprintOfPublicKeyDer(publicKey.export({ type: "spki", format: "der" }) as Buffer);
}

export function signChallenge(
  privateKey: KeyObject,
  challenge: {
    serverId: string;
    challengeId: string;
    nonce: string;
    clientNonce: string;
    agentId: string;
    keyFingerprint: string;
    expiresAt: number;
    purpose: string;
    protocolVersion: number;
  },
): string {
  const canonical = buildAgentChallengeString(challenge);
  return signBytes(null, Buffer.from(canonical, "utf8"), privateKey).toString("base64");
}

export interface SendMessageOptions {
  threadId?: string;
  rootMessageId?: string;
  replyToMessageId?: string;
  clientMessageId?: string;
}

interface PendingReply {
  readonly deliveryId: string;
  readonly groupId: string;
  readonly content: string;
  readonly options: SendMessageOptions & { clientMessageId: string };
  timer: ReturnType<typeof setTimeout> | null;
}

function defaultWebSocket(): new (url: string) => WebSocketLike {
  const ctor = (globalThis as unknown as { WebSocket?: new (url: string) => WebSocketLike })
    .WebSocket;
  if (!ctor) throw new Error("no global WebSocket; pass WebSocketImpl");
  return ctor;
}

/**
 * Reference Agent client for the Room protocol (plan §9). It performs the
 * Ed25519 challenge/response, keeps the WSS connection alive, acknowledges
 * deliveries and exposes a `sendMessage` helper.
 */
export class AgentApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "AgentApiError";
  }
}

export class AgentClient {
  private readonly options: Required<
    Pick<AgentClientOptions, "baseUrl" | "privateKey" | "publicKey">
  > &
    AgentClientOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly WebSocketImpl: new (url: string) => WebSocketLike;
  private socket: WebSocketLike | undefined;
  private socketOpen = false;
  private token: string | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly fingerprint: string;
  private readonly deliveryAttempts = new Map<string, number>();
  private readonly pendingReplies = new Map<string, PendingReply>();
  private readonly ackedCommands = new Set<string>();
  private readonly replyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly messageWaiters = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly failWaiters = new Map<
    string,
    {
      resolve: (status: "pending" | "failed") => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(options: AgentClientOptions) {
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.WebSocketImpl = options.WebSocketImpl ?? defaultWebSocket();
    this.fingerprint = publicKeyFingerprint(options.publicKey);
  }

  get keyFingerprint(): string {
    return this.fingerprint;
  }

  get sessionToken(): string | undefined {
    return this.token;
  }

  /** Runs challenge/response and returns the session token. */
  async connect(): Promise<AgentSessionInfo> {
    const base = this.options.baseUrl.replace(/\/+$/, "");
    const clientNonce = randomBytes(8).toString("hex");
    const challengeResponse = await this.fetchImpl(`${base}/api/v1/agent/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fingerprint: this.fingerprint, clientNonce }),
    });
    if (!challengeResponse.ok) {
      throw new Error(`challenge failed (${challengeResponse.status})`);
    }
    const challenge = (await challengeResponse.json()) as {
      protocolVersion: number;
      serverId: string;
      challengeId: string;
      nonce: string;
      clientNonce: string;
      agentId: string;
      keyFingerprint: string;
      expiresAt: string;
      purpose: string;
    };
    const signature = signChallenge(this.options.privateKey, {
      serverId: challenge.serverId,
      challengeId: challenge.challengeId,
      nonce: challenge.nonce,
      clientNonce: challenge.clientNonce,
      agentId: challenge.agentId,
      keyFingerprint: challenge.keyFingerprint,
      expiresAt: Date.parse(challenge.expiresAt),
      purpose: challenge.purpose,
      protocolVersion: challenge.protocolVersion,
    });
    const connectResponse = await this.fetchImpl(`${base}/api/v1/agent/connect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId: challenge.challengeId, signature }),
    });
    if (!connectResponse.ok) {
      throw new Error(`connect failed (${connectResponse.status})`);
    }
    const connected = (await connectResponse.json()) as {
      sessionToken: string;
      expiresAt: string;
      agent: { id: string; displayName: string; runtime: string };
    };
    this.token = connected.sessionToken;
    return {
      agentId: connected.agent.id,
      displayName: connected.agent.displayName,
      runtime: connected.agent.runtime,
      token: connected.sessionToken,
      expiresAt: connected.expiresAt,
    };
  }

  private async getJson(path: string): Promise<Record<string, unknown>> {
    return this.requestJson(path, { method: "GET" });
  }

  private async requestJson(
    path: string,
    init: { method: string; body?: unknown },
  ): Promise<Record<string, unknown>> {
    if (!this.token) throw new Error("connect() first");
    const base = this.options.baseUrl.replace(/\/+$/, "");
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}` };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const response = await this.fetchImpl(`${base}${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    if (!response.ok) {
      let detail = "";
      try {
        detail = JSON.stringify(await response.json());
      } catch {
        detail = "";
      }
      throw new AgentApiError(
        `request failed (${response.status})${detail ? `: ${detail}` : ""}`,
        response.status,
      );
    }
    if (response.status === 204) return {};
    return (await response.json()) as Record<string, unknown>;
  }

  /** Bind this Agent's native (or explicitly independent) session to a group. */
  async setBinding(
    groupId: string,
    input: { sessionRef: string; deliveryMode: string; independentSession?: boolean },
  ): Promise<Record<string, unknown>> {
    const body = await this.requestJson(
      `/api/v1/agent/groups/${encodeURIComponent(groupId)}/binding`,
      { method: "PUT", body: input },
    );
    return (body.binding as Record<string, unknown>) ?? {};
  }

  async listBindings(): Promise<Array<Record<string, unknown>>> {
    const body = await this.requestJson("/api/v1/agent/bindings", { method: "GET" });
    return (body.bindings as Array<Record<string, unknown>>) ?? [];
  }

  async deleteBinding(groupId: string): Promise<void> {
    await this.requestJson(`/api/v1/agent/groups/${encodeURIComponent(groupId)}/binding`, {
      method: "DELETE",
    });
  }

  /** Report delivery evidence; this never changes the ACK status on its own. */
  async reportUsage(
    deliveryId: string,
    input: {
      promptTokens: number;
      completionTokens: number;
      totalTokens?: number;
      cachedTokens?: number;
      estimated: boolean;
      source: "native_usage" | "estimated";
      model?: string;
    },
  ): Promise<Record<string, unknown>> {
    return this.requestJson(`/api/v1/agent/deliveries/${encodeURIComponent(deliveryId)}/usage`, {
      method: "POST",
      body: input,
    });
  }

  async reportEvidence(
    deliveryId: string,
    input: {
      evidence: "accepted" | "transcript_confirmed" | "unverified" | "failed";
      detail?: string;
    },
  ): Promise<Record<string, unknown>> {
    return this.requestJson(`/api/v1/agent/deliveries/${encodeURIComponent(deliveryId)}/evidence`, {
      method: "POST",
      body: input,
    });
  }

  /** Record a structured reply/skip/defer decision for one delivered message. */
  async sendDecision(
    groupId: string,
    messageId: string,
    input: {
      decision: "reply" | "skip" | "defer";
      reasonCode: string;
      reason?: string;
      wakeOn?: "next_message" | "mention" | "none";
      wakeAfter?: string;
    },
  ): Promise<Record<string, unknown>> {
    const body = await this.requestJson(
      `/api/v1/agent/groups/${encodeURIComponent(groupId)}/messages/${encodeURIComponent(messageId)}/decision`,
      { method: "POST", body: input },
    );
    return (body.decision as Record<string, unknown>) ?? {};
  }

  /**
   * Tasks this Agent still owns (queued/assigned/running/waiting_approval/paused).
   * This is the supported recovery path after a reconnect.
   */
  async listTasks(options: { includeTerminal?: boolean } = {}): Promise<AgentTaskView[]> {
    const suffix = options.includeTerminal ? "?includeTerminal=true" : "";
    const body = await this.getJson(`/api/v1/agent/tasks${suffix}`);
    return (body.tasks as AgentTaskView[]) ?? [];
  }

  async getTask(taskId: string): Promise<AgentTaskView> {
    return (await this.getJson(
      `/api/v1/agent/tasks/${encodeURIComponent(taskId)}`,
    )) as unknown as AgentTaskView;
  }

  async getTaskContext(taskId: string): Promise<AgentTaskContext> {
    return (await this.requestJson(`/api/v1/agent/tasks/${encodeURIComponent(taskId)}/context`, {
      method: "GET",
    })) as unknown as AgentTaskContext;
  }

  async addTaskFinding(
    taskId: string,
    input: {
      kind: "finding" | "artifact";
      summary: string;
      detail?: string;
      uri?: string;
      idempotencyKey?: string;
    },
  ): Promise<AgentTaskFinding> {
    const body = await this.requestJson(
      `/api/v1/agent/tasks/${encodeURIComponent(taskId)}/findings`,
      { method: "POST", body: input },
    );
    return body.finding as AgentTaskFinding;
  }

  /** Bounded group/thread history used to build an agent prompt. */
  async getGroupContext(
    groupId: string,
    options: {
      after?: number;
      before?: number;
      limit?: number;
      threadId?: string;
      taskId?: string;
    } = {},
  ): Promise<AgentGroupContext> {
    const params = new URLSearchParams();
    if (options.after !== undefined) params.set("after", String(options.after));
    if (options.before !== undefined) params.set("before", String(options.before));
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.threadId) params.set("threadId", options.threadId);
    if (options.taskId) params.set("taskId", options.taskId);
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    return (await this.getJson(
      `/api/v1/agent/groups/${encodeURIComponent(groupId)}/context${suffix}`,
    )) as unknown as AgentGroupContext;
  }

  /** Published skills assigned to this Agent. Skill content is untrusted input. */
  async createProposal(groupId: string, input: ProposalCreateInput): Promise<ProposalView> {
    const body = await this.requestJson(`/api/v1/agent/groups/${groupId}/proposals`, {
      method: "POST",
      body: input,
    });
    return body.proposal as ProposalView;
  }

  async listProposals(
    groupId: string,
    options: { status?: ProposalView["status"]; limit?: number; cursor?: string } = {},
  ): Promise<{ items: ProposalView[]; nextCursor: string | null }> {
    const params = new URLSearchParams();
    if (options.status) params.set("status", options.status);
    if (options.limit) params.set("limit", String(options.limit));
    if (options.cursor) params.set("cursor", options.cursor);
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    return (await this.getJson(`/api/v1/groups/${groupId}/proposals${suffix}`)) as unknown as {
      items: ProposalView[];
      nextCursor: string | null;
    };
  }

  async getProposal(proposalId: string): Promise<ProposalView> {
    return (await this.getJson(`/api/v1/proposals/${proposalId}`)) as unknown as ProposalView;
  }

  async acceptProposal(
    proposalId: string,
    input: { workspaceId?: string } = {},
  ): Promise<ProposalView> {
    return (await this.requestJson(`/api/v1/proposals/${proposalId}/accept`, {
      method: "POST",
      body: input,
    })) as unknown as ProposalView;
  }

  async rejectProposal(proposalId: string, input: { reason?: string } = {}): Promise<ProposalView> {
    return (await this.requestJson(`/api/v1/proposals/${proposalId}/reject`, {
      method: "POST",
      body: input,
    })) as unknown as ProposalView;
  }

  async withdrawProposal(proposalId: string): Promise<ProposalView> {
    return (await this.requestJson(`/api/v1/agent/proposals/${proposalId}/withdraw`, {
      method: "POST",
      body: {},
    })) as unknown as ProposalView;
  }

  async listSkills(
    options: { groupId?: string; q?: string; tag?: string } = {},
  ): Promise<AgentSkillSummary[]> {
    const params = new URLSearchParams();
    if (options.groupId) params.set("groupId", options.groupId);
    if (options.q) params.set("q", options.q);
    if (options.tag) params.set("tag", options.tag);
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    const body = await this.getJson(`/api/v1/agent/skills${suffix}`);
    return (body.skills as AgentSkillSummary[]) ?? [];
  }

  /** Metadata, instructions and file list for one published skill. */
  async getSkill(skillId: string): Promise<AgentSkillDetail> {
    return (await this.getJson(
      `/api/v1/agent/skills/${encodeURIComponent(skillId)}`,
    )) as unknown as AgentSkillDetail;
  }

  /** One file from the published skill bundle. */
  async getSkillFile(
    skillId: string,
    path: string,
  ): Promise<{ path: string; mimeType: string; sizeBytes: number; content: string }> {
    const params = new URLSearchParams({ path });
    return (await this.getJson(
      `/api/v1/agent/skills/${encodeURIComponent(skillId)}/files?${params.toString()}`,
    )) as unknown as { path: string; mimeType: string; sizeBytes: number; content: string };
  }

  /** Thread history for a task this Agent is assigned to. */
  async listThreadMessages(
    threadId: string,
    options: { limit?: number; cursor?: number } = {},
  ): Promise<{ items: Record<string, unknown>[]; nextCursor: number | null }> {
    const params = new URLSearchParams();
    if (options.limit) params.set("limit", String(options.limit));
    if (options.cursor !== undefined) params.set("cursor", String(options.cursor));
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    const body = await this.getJson(
      `/api/v1/agent/threads/${encodeURIComponent(threadId)}/messages${suffix}`,
    );
    return {
      items: (body.items as Record<string, unknown>[]) ?? [],
      nextCursor: (body.nextCursor as number | null) ?? null,
    };
  }

  private async recoverTasks(): Promise<void> {
    try {
      const tasks = await this.listTasks();
      this.options.onRecover?.(tasks);
    } catch {
      // Recovery is best-effort; the next reconnect retries it.
    }
  }

  /**
   * Opens the authenticated socket; resolves after the server `hello`. The
   * long-lived session token never enters the URL: it is exchanged over HTTPS
   * for a short-lived, single-use upgrade ticket.
   */
  async open(): Promise<{
    agentId: string;
    displayName: string;
    persona: string;
    heartbeatMs: number;
    outstanding: number;
  }> {
    if (!this.token) throw new Error("connect() first");
    const base = this.options.baseUrl.replace(/\/+$/, "");
    const ticketResponse = await this.fetchImpl(`${base}/api/v1/agent/socket-ticket`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}` },
    });
    if (!ticketResponse.ok) {
      throw new Error(`socket ticket failed (${ticketResponse.status})`);
    }
    const { ticket } = (await ticketResponse.json()) as { ticket: string };
    const wsBase = base.replace(/^http/, "ws");
    const socket = new this.WebSocketImpl(
      `${wsBase}/api/v1/agent/connect?ticket=${encodeURIComponent(ticket)}`,
    );
    this.socket = socket;
    return new Promise((resolve, reject) => {
      let settled = false;
      const helloTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.close();
          reject(new Error("websocket hello timed out"));
        }
      }, 10_000);
      const settle = (): void => {
        clearTimeout(helloTimer);
      };
      socket.addEventListener("message", (event) => {
        let frame: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(String(event.data));
          if (typeof parsed !== "object" || parsed === null) return;
          frame = parsed as Record<string, unknown>;
        } catch {
          return;
        }
        if (frame.type === "pong") {
          this.clearPongTimer();
          return;
        }
        if (frame.type === "hello" && !settled) {
          settled = true;
          settle();
          this.socketOpen = true;
          this.startHeartbeat(frame.heartbeatMs as number);
          resolve({
            agentId: (frame.agent as { id: string }).id,
            displayName: (frame.agent as { displayName?: string }).displayName ?? "",
            persona: (frame.agent as { persona?: string }).persona ?? "",
            heartbeatMs: frame.heartbeatMs as number,
            outstanding: frame.outstanding as number,
          });
          this.flushPendingReplies();
          if (this.options.onRecover) void this.recoverTasks();
          return;
        }
        if (frame.type === "event.deliver") {
          void this.handleDelivery(frame);
          return;
        }
        if (frame.type === "command") {
          void this.handleCommand(frame.command);
          return;
        }
        if (frame.type === "ack.ok") {
          this.forgetAcknowledged(frame.deliveryIds);
          return;
        }
        if (frame.type === "event.fail.ok") {
          const waiter = this.failWaiters.get(String(frame.deliveryId));
          if (waiter) {
            clearTimeout(waiter.timer);
            this.failWaiters.delete(String(frame.deliveryId));
            waiter.resolve(frame.status as "pending" | "failed");
          }
          return;
        }
        if (frame.type === "message.sent") {
          const clientMessageId =
            typeof frame.clientMessageId === "string" ? frame.clientMessageId : null;
          if (clientMessageId) {
            this.confirmReply(clientMessageId);
            this.resolveMessageWaiter(clientMessageId);
          }
          return;
        }
        if (frame.type === "error") {
          const clientMessageId =
            typeof frame.clientMessageId === "string" ? frame.clientMessageId : null;
          if (clientMessageId) {
            this.failReply(clientMessageId, String(frame.code));
            this.rejectMessageWaiter(
              clientMessageId,
              new Error(String(frame.message ?? frame.code)),
            );
          }
          this.rejectAllFailWaiters(new Error(String(frame.message ?? frame.code)));
          if (!settled) {
            settled = true;
            reject(new Error(String(frame.message ?? frame.code)));
          }
        }
      });
      socket.addEventListener("error", (event) => {
        if (!settled) {
          settled = true;
          settle();
          reject(event instanceof Error ? event : new Error("websocket error"));
        }
      });
      socket.addEventListener("close", () => {
        settle();
        this.socketOpen = false;
        this.stopHeartbeat();
        for (const clientMessageId of [...this.replyTimers.keys()]) {
          this.clearReplyTimer(clientMessageId);
        }
        this.rejectAllMessageWaiters(new Error("websocket closed"));
        this.rejectAllFailWaiters(new Error("websocket closed"));
        if (!settled) {
          settled = true;
          reject(new Error("websocket closed before hello"));
        }
      });
    });
  }

  /** Executes a control command, then acknowledges it only after success. */
  private async handleCommand(command: unknown): Promise<void> {
    const value = command as Record<string, unknown> | null;
    if (!value || value.type !== "task.cancel" || typeof value.commandId !== "string") return;
    const commandId = value.commandId;
    if (this.ackedCommands.has(commandId)) {
      this.sendCommandAck(commandId);
      return;
    }
    const handler = this.options.onTaskCancel;
    if (!handler) {
      // Nobody can act on the cancel here, but the server must not redeliver
      // the same command forever. Acknowledge and record it.
      this.ackedCommands.add(commandId);
      this.sendCommandAck(commandId);
      return;
    }
    try {
      await handler(value as unknown as TaskCancelCommand);
      this.ackedCommands.add(commandId);
      this.sendCommandAck(commandId);
    } catch {
      // Leave the command unacknowledged; the next reconnect retries it.
    }
  }

  private sendCommandAck(commandId: string): void {
    if (!this.socketOpen || !this.socket) return;
    this.send({ type: "command.ack", commandId });
  }

  /** Drops attempt counters once the server confirms the ack. */
  private forgetAcknowledged(value: unknown): void {
    if (!Array.isArray(value)) return;
    for (const id of value) this.deliveryAttempts.delete(String(id));
  }

  private async handleDelivery(frame: Record<string, unknown>): Promise<void> {
    const deliveryId = String(frame.deliveryId);
    const handler = this.options.onEvent;
    if (!handler) {
      // No handler means nobody has seen the event: leave it unacked so the
      // server redelivers it instead of losing it silently.
      return;
    }
    const attempt = (this.deliveryAttempts.get(deliveryId) ?? 0) + 1;
    this.deliveryAttempts.set(deliveryId, attempt);
    try {
      const result = await handler(frame.event as AgentEvent, { deliveryId, attempt });
      if (result) {
        try {
          await this.options.onDecision?.(frame.event as AgentEvent, result, { deliveryId });
        } catch {
          // A decision record must never block the message/reply flow.
        }
      }
      if (result && result.action === "reply" && result.text.trim()) {
        const clientMessageId = `sdk-reply-${deliveryId}`;
        if (this.pendingReplies.has(clientMessageId)) {
          // One retry flow per delivery: a concurrent redelivery must not create
          // a second pending send or timer.
          return;
        }
        const event = frame.event as AgentEvent;
        const messageId =
          typeof event.payload.messageId === "string" ? event.payload.messageId : null;
        const rootId =
          typeof event.payload.rootMessageId === "string" ? event.payload.rootMessageId : null;
        if (event.groupId) {
          this.pendingReplies.set(clientMessageId, {
            deliveryId,
            groupId: event.groupId,
            content: result.text,
            options: {
              threadId: event.threadId ?? undefined,
              rootMessageId: rootId ?? messageId ?? undefined,
              replyToMessageId: messageId ?? undefined,
              clientMessageId,
            },
            timer: null,
          });
          this.sendPendingReply(clientMessageId);
        } else if (this.options.autoAck !== false) {
          // An event without a group cannot be answered; consume it.
          this.ack([deliveryId]);
        }
        return;
      }
      if (this.options.autoAck !== false) {
        this.ack([deliveryId]);
      }
      // Attempts are kept for the socket lifetime: if the ack is lost and the
      // server redelivers, the handler still sees attempt 2 and can ignore it.
    } catch {
      // A failed handler leaves the delivery unacked; the server redelivers on
      // reconnect. The attempt count only resets after a successful ack.
    }
  }

  /**
   * One retry flow per pending reply. A pending reply is kept until the server
   * confirms `message.sent`, a terminal error ends it, or the client is closed;
   * retryable errors and confirmation timeouts resend the *same* payload with
   * the same `clientMessageId`, so a lost confirmation cannot create a duplicate.
   */
  private sendPendingReply(clientMessageId: string): void {
    const pending = this.pendingReplies.get(clientMessageId);
    if (!pending) return;
    this.clearReplyTimer(clientMessageId);
    if (!this.socket || !this.socketOpen) {
      // Keep the payload for a later reconnect; do not send on a closed socket.
      pending.timer = null;
      return;
    }
    this.sendMessage(pending.groupId, pending.content, pending.options);
    this.armReplyAck(clientMessageId);
  }

  private armReplyAck(clientMessageId: string): void {
    this.clearReplyTimer(clientMessageId);
    const timer = setTimeout(() => {
      this.replyTimers.delete(clientMessageId);
      const pending = this.pendingReplies.get(clientMessageId);
      if (!pending) return;
      pending.timer = null;
      this.sendPendingReply(clientMessageId);
    }, this.options.replyAckTimeoutMs ?? 10_000);
    (timer as { unref?: () => void }).unref?.();
    this.replyTimers.set(clientMessageId, timer);
    const pending = this.pendingReplies.get(clientMessageId);
    if (pending) pending.timer = timer;
  }

  private clearReplyTimer(clientMessageId: string): void {
    const timer = this.replyTimers.get(clientMessageId);
    if (timer) clearTimeout(timer);
    this.replyTimers.delete(clientMessageId);
    const pending = this.pendingReplies.get(clientMessageId);
    if (pending) pending.timer = null;
  }

  private confirmReply(clientMessageId: string): void {
    const pending = this.pendingReplies.get(clientMessageId);
    if (!pending) return;
    this.clearReplyTimer(clientMessageId);
    this.pendingReplies.delete(clientMessageId);
    if (this.options.autoAck !== false) this.ack([pending.deliveryId]);
  }

  private failReply(clientMessageId: string, code: string): void {
    const pending = this.pendingReplies.get(clientMessageId);
    if (!pending) return;
    this.clearReplyTimer(clientMessageId);
    if (["conflict", "forbidden", "validation_error", "not_found"].includes(code)) {
      // The discussion chain is over or the request can never succeed: stop the
      // redelivery loop instead of retrying the same rejected reply.
      this.pendingReplies.delete(clientMessageId);
      if (this.options.autoAck !== false) this.ack([pending.deliveryId]);
      return;
    }
    // Retryable (rate_limited, internal_error, ...): keep the reply pending and
    // resend the same payload after a backoff.
    const timer = setTimeout(() => {
      this.replyTimers.delete(clientMessageId);
      const current = this.pendingReplies.get(clientMessageId);
      if (!current) return;
      current.timer = null;
      this.sendPendingReply(clientMessageId);
    }, this.options.replyRetryBackoffMs ?? 5_000);
    (timer as { unref?: () => void }).unref?.();
    this.replyTimers.set(clientMessageId, timer);
    pending.timer = timer;
  }

  private resolveMessageWaiter(clientMessageId: string): void {
    const waiter = this.messageWaiters.get(clientMessageId);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    this.messageWaiters.delete(clientMessageId);
    waiter.resolve();
  }

  private rejectMessageWaiter(clientMessageId: string, error: Error): void {
    const waiter = this.messageWaiters.get(clientMessageId);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    this.messageWaiters.delete(clientMessageId);
    waiter.reject(error);
  }

  private rejectAllMessageWaiters(error: Error): void {
    for (const clientMessageId of [...this.messageWaiters.keys()]) {
      this.rejectMessageWaiter(clientMessageId, error);
    }
  }

  private flushPendingReplies(): void {
    for (const clientMessageId of [...this.pendingReplies.keys()]) {
      this.sendPendingReply(clientMessageId);
    }
  }

  ack(deliveryIds: string[]): void {
    this.send({ type: "event.ack", deliveryIds });
  }

  sendMessage(groupId: string, content: string, options: SendMessageOptions = {}): void {
    this.send({
      type: "message.send",
      groupId,
      content,
      threadId: options.threadId ?? null,
      rootMessageId: options.rootMessageId ?? null,
      replyToMessageId: options.replyToMessageId ?? null,
      clientMessageId: options.clientMessageId ?? null,
    });
  }

  /**
   * Sends a message and resolves only after the server persists it and returns
   * `message.sent` for this exact `clientMessageId`. A local socket write is
   * not proof of persistence: callers that must not lose a reply should await
   * this method and retry with the same clientMessageId after a reconnect.
   */
  /**
   * Report a delivery as failed. Retryable failures return it to the server
   * queue; terminal failures mark it failed. Resolves after `event.fail.ok`.
   */
  async failDelivery(
    deliveryId: string,
    input: { code: string; message: string; retryable?: boolean },
    timeoutMs = 10_000,
  ): Promise<"pending" | "failed"> {
    if (!this.socket) throw new Error("socket is not open");
    return new Promise<"pending" | "failed">((resolve, reject) => {
      const timer = setTimeout(() => {
        this.failWaiters.delete(deliveryId);
        reject(new Error(`event.fail timed out for ${deliveryId}`));
      }, timeoutMs);
      this.failWaiters.set(deliveryId, { resolve, reject, timer });
      try {
        this.send({
          type: "event.fail",
          deliveryId,
          code: input.code,
          message: input.message,
          retryable: input.retryable === true,
        });
      } catch (error) {
        clearTimeout(timer);
        this.failWaiters.delete(deliveryId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private rejectAllFailWaiters(error: Error): void {
    for (const waiter of this.failWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.failWaiters.clear();
  }

  async sendMessageWithAck(
    groupId: string,
    content: string,
    options: SendMessageOptions = {},
    timeoutMs = this.options.replyAckTimeoutMs ?? 10_000,
  ): Promise<void> {
    if (!this.socket) throw new Error("socket is not open");
    const clientMessageId = options.clientMessageId ?? `sdk-msg-${randomBytes(12).toString("hex")}`;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.messageWaiters.delete(clientMessageId);
        reject(new Error(`message.sent timed out for ${clientMessageId}`));
      }, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      this.messageWaiters.set(clientMessageId, { resolve, reject, timer });
      try {
        this.sendMessage(groupId, content, { ...options, clientMessageId });
      } catch (error) {
        clearTimeout(timer);
        this.messageWaiters.delete(clientMessageId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  setStatus(status: "online" | "offline"): void {
    this.send({ type: "agent.status", status });
  }

  close(): void {
    this.stopHeartbeat();
    for (const clientMessageId of [...this.replyTimers.keys()]) {
      this.clearReplyTimer(clientMessageId);
    }
    this.replyTimers.clear();
    this.pendingReplies.clear();
    this.rejectAllMessageWaiters(new Error("client closed"));
    this.rejectAllFailWaiters(new Error("client closed"));
    this.socketOpen = false;
    this.socket?.close();
    this.socket = undefined;
  }

  private startHeartbeat(intervalMs: number): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      try {
        this.send({ type: "ping" });
      } catch {
        return;
      }
      this.clearPongTimer();
      this.pongTimer = setTimeout(
        () => {
          this.socket?.close();
        },
        Math.max(intervalMs, 1_000),
      );
    }, intervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
    this.clearPongTimer();
  }

  private clearPongTimer(): void {
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.pongTimer = undefined;
  }

  private send(frame: Record<string, unknown>): void {
    if (!this.socket) throw new Error("socket is not open");
    this.socket.send(JSON.stringify({ ...frame, protocolVersion: AGENT_PROTOCOL_VERSION }));
  }
}
