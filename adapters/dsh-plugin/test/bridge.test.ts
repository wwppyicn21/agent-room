import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type {
  AgentClientOptions,
  AgentEvent,
  AgentGroupContext,
  AgentSkillSummary,
  AgentTaskContext,
  AgentTaskView,
} from "@room/agent-sdk";
import {
  ROOM_BACKGROUND_VERSION,
  RoomBridge,
  parseFindingCommand,
  renderRoomBackground,
  type DshContextLike,
  type DshSessionEvent,
  type RoomClientLike,
} from "../src/bridge.js";
import { assertMappings } from "../src/config.js";
import { ensureAgentKey, loadAgentKey } from "../src/keys.js";
import { DeliveryStore } from "../src/store.js";

class FakeClient implements RoomClientLike {
  connected = false;
  openCalls = 0;
  failSend = false;
  failGroups = new Set<string>();
  manualAcks = false;
  readonly acks: { resolve: () => void; reject: (error: Error) => void }[] = [];
  connectDelayMs = 0;
  sent: { groupId: string; content: string; options?: Record<string, unknown> }[] = [];
  options: AgentClientOptions | undefined;
  context: AgentGroupContext | undefined;
  taskContext: AgentTaskContext | undefined;
  taskContextCalls: string[] = [];
  skills: AgentSkillSummary[] = [];
  skillCalls: { groupId?: string }[] = [];
  failTaskContext = false;
  decisions: {
    groupId: string;
    messageId: string;
    input: Record<string, unknown>;
  }[] = [];
  proposals: { groupId: string; input: Record<string, unknown> }[] = [];

  async createProposal(
    groupId: string,
    input: {
      type: "offer_help" | "propose_task";
      sourceMessageId: string;
      title?: string;
      goal: string;
    },
  ): Promise<unknown> {
    this.proposals.push({ groupId, input: input as unknown as Record<string, unknown> });
    return { proposal: { id: "prp_1" } };
  }
  contextCalls: { groupId: string; options?: Record<string, unknown> }[] = [];
  failCalls: {
    deliveryId: string;
    code: string;
    message: string;
    retryable: boolean;
  }[] = [];
  bindings: { groupId: string; input: Record<string, unknown> }[] = [];
  evidence: { deliveryId: string; evidence: string }[] = [];
  async connect(): Promise<void> {
    if (this.connectDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.connectDelayMs));
    }
    this.connected = true;
  }
  async open(): Promise<{ agentId: string }> {
    this.openCalls += 1;
    return { agentId: "agt_self" };
  }
  close(): void {
    this.connected = false;
  }
  sendMessage(groupId: string, content: string, options?: Record<string, unknown>): void {
    if (this.failSend || this.failGroups.has(groupId)) throw new Error("socket is not open");
    this.sent.push({ groupId, content, options });
  }
  async sendMessageWithAck(
    groupId: string,
    content: string,
    options?: Record<string, unknown>,
  ): Promise<void> {
    if (this.failSend || this.failGroups.has(groupId)) throw new Error("socket is not open");
    this.sent.push({ groupId, content, options });
    if (!this.manualAcks) return;
    await new Promise<void>((resolve, reject) => this.acks.push({ resolve, reject }));
  }
  confirmAck(): void {
    this.acks.shift()?.resolve();
  }
  async setBinding(groupId: string, input: Record<string, unknown>): Promise<unknown> {
    this.bindings.push({ groupId, input });
    const rejection = this.bindingRejections.get(groupId);
    if (rejection) throw Object.assign(new Error("group not found"), { status: rejection });
    return input;
  }
  bindingRejections = new Map<string, number>();
  usageCalls: { deliveryId: string; input: Record<string, unknown> }[] = [];
  async reportUsage(
    deliveryId: string,
    input: {
      promptTokens: number;
      completionTokens: number;
      estimated: boolean;
      source: string;
    },
  ): Promise<unknown> {
    this.usageCalls.push({ deliveryId, input: input as unknown as Record<string, unknown> });
    return input;
  }
  async reportEvidence(
    deliveryId: string,
    input: { evidence: string; detail?: string },
  ): Promise<unknown> {
    this.evidence.push({ deliveryId, evidence: input.evidence });
    return input;
  }
  async getGroupContext(
    groupId: string,
    options?: { after?: number; limit?: number; threadId?: string; taskId?: string },
  ): Promise<AgentGroupContext> {
    this.contextCalls.push({ groupId, options: options as Record<string, unknown> });
    if (!this.context) throw new Error("no context configured");
    return this.context;
  }
  async listSkills(options: { groupId?: string } = {}): Promise<AgentSkillSummary[]> {
    this.skillCalls.push(options);
    return this.skills;
  }
  async getTaskContext(taskId: string): Promise<AgentTaskContext> {
    this.taskContextCalls.push(taskId);
    if (this.failTaskContext) throw new Error("task context unavailable");
    if (!this.taskContext) throw new Error("no task context configured");
    return this.taskContext;
  }
  failAck(error = "ack failed"): void {
    this.acks.shift()?.reject(new Error(error));
  }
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
  ): Promise<unknown> {
    this.decisions.push({ groupId, messageId, input });
    return { decision: input };
  }

  async failDelivery(
    deliveryId: string,
    input: { code: string; message: string; retryable?: boolean },
  ): Promise<"pending" | "failed"> {
    this.failCalls.push({
      deliveryId,
      code: input.code,
      message: input.message,
      retryable: input.retryable === true,
    });
    return input.retryable ? "pending" : "failed";
  }
}

interface InjectedMessage {
  id: string;
  role: string;
  content: { type: string; text: string }[];
  source: { kind: string };
}

interface Harness {
  bridge: RoomBridge;
  client: FakeClient;
  prompts: { requestId: string; sessionId: string; content: { type: string; text: string }[] }[];
  injections: InjectedMessage[];
  cancels: { sessionId: string }[];
  deliver: (event: AgentEvent, deliveryId?: string) => Promise<void>;
  cancel: (command: {
    commandId: string;
    type: "task.cancel";
    taskId: string;
    runId: string | null;
    reason: string | null;
    createdAt: string;
  }) => Promise<void>;
  recover: (tasks: AgentTaskView[]) => void;
  emit: (sessionId: string, event: DshSessionEvent) => void;
  controller: {
    create: ReturnType<typeof vi.fn>;
    prompt: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    resolveAgent: ReturnType<typeof vi.fn>;
  };
  publishedPublicKeys: string[];
  temp: string;
}

function makeHarness(
  groups: { groupId: string; sessionId: string; label?: string }[],
  options: {
    readSession?: (id: string) => Promise<unknown>;
    temp?: string;
    resolveAgentError?: boolean;
    turnTimeoutMs?: number;
    connectDelayMs?: number;
    defaultWorkspace?: string;
    defaultWorkspaceId?: string;
    autoMapNewGroups?: boolean;
    sessionCreationPolicy?: "never" | "explicit";
    publicKey?: string;
    createSessionId?: string;
    archivedSessionIds?: string[];
    roomBaseUrl?: string;
    extraConfig?: Record<string, unknown>;
  } = {},
): Harness {
  const temp = options.temp ?? mkdtempSync(join(tmpdir(), "room-dsh-plugin-"));
  const prompts: Harness["prompts"] = [];
  const injections: Harness["injections"] = [];
  const cancels: Harness["cancels"] = [];
  const listeners: ((session: { id: string }, event: DshSessionEvent) => void)[] = [];
  const controller = {
    create: vi.fn(async () => ({ sessionId: options.createSessionId ?? "ses_auto" })),
    prompt: vi.fn(async (request: (typeof prompts)[number]) => {
      prompts.push(request);
      return { accepted: true as const };
    }),
    cancel: vi.fn((input: { sessionId: string }) => {
      cancels.push(input);
    }),
    resolveAgent: vi.fn(async () =>
      options.resolveAgentError
        ? { error: { code: "session/not-found", message: "no agent" } }
        : {
            agent: {
              id: "agent",
              inject: (message: InjectedMessage) => {
                injections.push(message);
              },
            },
          },
    ),
  };
  const readSession = options.readSession ?? (async () => ({ id: "ok" }));
  const publishedPublicKeys: string[] = [];
  const client = new FakeClient();
  client.connectDelayMs = options.connectDelayMs ?? 0;
  const ctx: DshContextLike = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    get: (service: string) => {
      if (service === "sessionController") return controller;
      if (service === "sessionQuery") return { readSession };
      if (service === "workspaceRegistry")
        return { archivedSessionIds: options.archivedSessionIds ?? [] };
      return undefined;
    },
    effect: () => {},
    on: (_name, listener) => {
      listeners.push(listener);
      return () => {};
    },
  };
  const bridge = new RoomBridge(
    {
      enabled: true,
      roomBaseUrl: options.roomBaseUrl ?? "http://127.0.0.1:1",
      agentKeyPath: join(temp, "agent-key.pem"),
      dataDir: temp,
      ...(options.extraConfig ?? {}),
      groups: groups.map((group) => ({ ...group, label: group.label ?? "" })),
      ...(options.turnTimeoutMs === undefined ? {} : { turnTimeoutMs: options.turnTimeoutMs }),
      ...(options.defaultWorkspace === undefined
        ? {}
        : { defaultWorkspace: options.defaultWorkspace }),
      ...(options.defaultWorkspaceId === undefined
        ? {}
        : { defaultWorkspaceId: options.defaultWorkspaceId }),
      ...(options.autoMapNewGroups === undefined
        ? {}
        : { autoMapNewGroups: options.autoMapNewGroups }),
      ...(options.sessionCreationPolicy === undefined
        ? {}
        : { sessionCreationPolicy: options.sessionCreationPolicy }),
      ...(options.publicKey === undefined ? {} : { publicKey: options.publicKey }),
    },
    {
      ctx,
      createClient: (clientOptions) => {
        client.options = clientOptions;
        return client;
      },
      readSession,
      publishPublicKey: (publicKey) => publishedPublicKeys.push(publicKey),
    },
  );
  const onEvent = () => {
    if (!client.options?.onEvent) throw new Error("onEvent was not wired");
    return client.options.onEvent;
  };
  return {
    bridge,
    client,
    prompts,
    injections,
    cancels,
    controller,
    publishedPublicKeys,
    temp,
    deliver: async (event, deliveryId = event.eventId) => {
      await onEvent()(event, { deliveryId, attempt: 1 });
    },
    cancel: async (command) => {
      if (!client.options?.onTaskCancel) throw new Error("onTaskCancel was not wired");
      await client.options.onTaskCancel(command);
    },
    recover: (tasks) => {
      if (!client.options?.onRecover) throw new Error("onRecover was not wired");
      client.options.onRecover(tasks);
    },
    emit: (sessionId, event) => {
      for (const listener of listeners) listener({ id: sessionId }, event);
    },
  };
}

function messageEvent(overrides: Partial<AgentEvent> = {}): AgentEvent {
  return {
    eventId: "evd_1",
    eventType: "message.created",
    timestamp: "2026-01-01T00:00:00.000Z",
    correlationId: "cor_1",
    causationId: null,
    groupId: "grp_a",
    threadId: null,
    taskId: null,
    payload: {
      messageId: "msg_1",
      senderType: "user",
      senderId: "usr_1",
      content: "hello room",
      replyToMessageId: null,
    },
    ...overrides,
  };
}

function senderContext(overrides: { messageSeq?: number | null } = {}) {
  return {
    group: { id: "grp_a", title: "Alpha room" },
    sender: { id: "usr_1", type: "user" as const, displayName: "Alice" },
    thread: null,
    task: null,
    messageSeq: overrides.messageSeq ?? null,
  };
}

function startTurn(harness: Harness, sessionId: string, eventId: string, turnNumber = 1): void {
  harness.emit(sessionId, { type: "turn/start", seq: turnNumber * 10, data: { turn: turnNumber } });
  harness.emit(sessionId, {
    type: "user/message",
    seq: turnNumber * 10 + 1,
    data: { source: { rpcId: `room-${eventId}` } },
  });
}

async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("DSH plugin bridge", () => {
  it("adds Cloudflare Access headers to the HTTP client when token.json exists", async () => {
    const temp = mkdtempSync(join(tmpdir(), "room-dsh-plugin-"));
    writeFileSync(
      join(temp, "token.json"),
      JSON.stringify({
        "CF-Access-Client-Id": "abc.access",
        "CF-Access-Client-Secret": "cfast_secret",
      }),
      { mode: 0o600 },
    );
    const calls: RequestInit[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      calls.push(init ?? {});
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    try {
      const harness = makeHarness([], { temp, roomBaseUrl: "https://room.example.com" });
      await harness.bridge.start();
      await waitFor(() => harness.client.connected);
      const fetchImpl = harness.client.options?.fetchImpl;
      expect(typeof fetchImpl).toBe("function");
      await fetchImpl!("https://room.example.com/api/v1/agent/groups");
      await harness.bridge.stop();
    } finally {
      globalThis.fetch = original;
    }
    const headers = calls[0]?.headers as Record<string, string>;
    expect(headers["CF-Access-Client-Id"]).toBe("abc.access");
    expect(headers["CF-Access-Client-Secret"]).toBe("cfast_secret");
  });

  it("sends Cloudflare Access headers on the WebSocket handshake", () => {
    const captured: unknown[] = [];
    const original = globalThis.WebSocket;
    class FakeSocket {
      constructor(_url: string, init?: unknown) {
        captured.push(init);
      }
      addEventListener(): void {}
      removeEventListener(): void {}
      close(): void {}
    }
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
    try {
      const harness = makeHarness([]);
      const bridge = harness.bridge as unknown as {
        trackedWebSocket(access?: { clientId: string; clientSecret: string }): new (
          url: string,
        ) => unknown;
      };
      const withAccess = bridge.trackedWebSocket({
        clientId: "abc.access",
        clientSecret: "cfast_secret",
      });
      new withAccess("wss://room.example.com/api/v1/agent/connect?ticket=t");
      const withoutAccess = bridge.trackedWebSocket();
      new withoutAccess("wss://room.example.com/api/v1/agent/connect?ticket=t");
    } finally {
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    }
    expect(captured[0]).toEqual({
      headers: {
        "CF-Access-Client-Id": "abc.access",
        "CF-Access-Client-Secret": "cfast_secret",
      },
    });
    expect(captured[1]).toBeUndefined();
  });

  it("reports the resolved policy and the Access credential state", async () => {
    const harness = makeHarness([], {
      sessionCreationPolicy: "explicit",
      autoMapNewGroups: true,
      defaultWorkspace: "/workspace",
    });
    const snapshot = harness.bridge.snapshot();
    expect(snapshot.policy).toEqual({
      sessionCreationPolicy: "explicit",
      autoMapNewGroups: true,
      defaultWorkspace: "/workspace",
      defaultWorkspaceId: "",
    });
    expect(snapshot.access).toMatchObject({
      publicTarget: false,
      tokenFile: join(harness.temp, "token.json"),
      tokenFileExists: false,
      tokenFileValid: false,
      tokenFileError: null,
      configured: false,
      source: "none",
      active: false,
      error: null,
    });

    const temp = mkdtempSync(join(tmpdir(), "room-dsh-plugin-"));
    writeFileSync(
      join(temp, "token.json"),
      JSON.stringify({
        "CF-Access-Client-Id": "abc.access",
        "CF-Access-Client-Secret": "cfast_secret",
      }),
      { mode: 0o600 },
    );
    const withAccess = makeHarness([], { temp, roomBaseUrl: "https://room.example.com" });
    await withAccess.bridge.start();
    await waitFor(() => withAccess.client.connected);
    expect(withAccess.bridge.snapshot().access).toMatchObject({
      publicTarget: true,
      tokenFileExists: true,
      tokenFileValid: true,
      tokenFileError: null,
      configured: true,
      source: "file",
      active: true,
      error: null,
    });
    await withAccess.bridge.stop();
  });

  it("marks an existing but malformed token.json as not configured", () => {
    const harness = makeHarness([], { roomBaseUrl: "https://room.example.com" });
    const tokenPath = join(harness.temp, "token.json");
    writeFileSync(tokenPath, JSON.stringify({ "CF-Access-Client-Id": "abc.access" }), {
      mode: 0o600,
    });
    const snapshot = harness.bridge.snapshot();
    expect(snapshot.access.publicTarget).toBe(true);
    expect(snapshot.access.tokenFileExists).toBe(true);
    expect(snapshot.access.tokenFileValid).toBe(false);
    expect(snapshot.access.configured).toBe(false);
    expect(snapshot.access.source).toBe("none");
    expect(snapshot.access.tokenFileError).toContain("CF-Access-Client-Secret");

    writeFileSync(tokenPath, "{not json", { mode: 0o600 });
    expect(harness.bridge.snapshot().access.tokenFileValid).toBe(false);
    expect(harness.bridge.snapshot().access.tokenFileError).toContain("JSON");
  });

  it("reports a valid token.json even when the current target is local", () => {
    const harness = makeHarness([], {});
    writeFileSync(
      join(harness.temp, "token.json"),
      JSON.stringify({
        "CF-Access-Client-Id": "abc.access",
        "CF-Access-Client-Secret": "cfast_secret",
      }),
      { mode: 0o600 },
    );
    const snapshot = harness.bridge.snapshot();
    expect(snapshot.access.publicTarget).toBe(false);
    expect(snapshot.access.tokenFileValid).toBe(true);
    expect(snapshot.access.tokenFileError).toBeNull();
    expect(snapshot.access.configured).toBe(false);
  });

  it("stops connecting to a public target until token.json exists", async () => {
    const harness = makeHarness([], { roomBaseUrl: "https://room.example.com" });
    await harness.bridge.start();
    await waitFor(() => harness.bridge.snapshot().access.error !== null);
    expect(harness.client.options).toBeUndefined();
    expect(harness.client.connected).toBe(false);
    const snapshot = harness.bridge.snapshot();
    expect(snapshot.lastError).toContain("token.json 不存在");
    expect(snapshot.access.error).toContain("token.json 不存在");
    expect(snapshot.access.source).toBe("none");

    writeFileSync(
      join(harness.temp, "token.json"),
      JSON.stringify({
        "CF-Access-Client-Id": "abc.access",
        "CF-Access-Client-Secret": "cfast_secret",
      }),
      { mode: 0o600 },
    );
    await waitFor(() => harness.client.connected, 15_000);
    expect(harness.bridge.snapshot().lastError).toBeNull();
    expect(harness.bridge.snapshot().access.error).toBeNull();
    expect(harness.bridge.snapshot().access.active).toBe(true);
    await harness.bridge.stop();
  });

  it("writes settings from the settings page into config.yml without restart", async () => {
    const harness = makeHarness([{ groupId: "grp_1", sessionId: "session-1", label: "one" }], {});
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    const next = harness.bridge.updateSettings({
      replyPrefix: "[ui] ",
      groups: [{ groupId: "grp_1", sessionId: "session-1", label: "Main" }],
    });
    expect(next.replyPrefix).toBe("[ui] ");
    expect(harness.bridge.readSettings().groups).toEqual([
      { groupId: "grp_1", sessionId: "session-1", label: "Main" },
    ]);
    const doc = parseYaml(readFileSync(join(harness.temp, "config.yml"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(doc.replyPrefix).toBe("[ui] ");
    expect(harness.bridge.snapshot().configFileError).toBeNull();
    await harness.bridge.stop();
  });

  it("rejects an invalid settings patch without touching config.yml", async () => {
    const harness = makeHarness([], {});
    await harness.bridge.start();
    const path = join(harness.temp, "config.yml");
    const before = readFileSync(path, "utf8");
    expect(() => harness.bridge.updateSettings({ maxReplyChars: 1.5 })).toThrow(/integer/);
    expect(() =>
      harness.bridge.updateSettings({
        groups: [
          { groupId: "grp_1", sessionId: "session-1", label: "" },
          { groupId: "grp_2", sessionId: "session-1", label: "" },
        ],
      }),
    ).toThrow(/session/);
    expect(readFileSync(path, "utf8")).toBe(before);
    await harness.bridge.stop();
  });

  it("persists the Access service token in token.json with fixed keys", async () => {
    const harness = makeHarness([], {});
    await harness.bridge.start();
    harness.bridge.saveAccessToken("id.access", "secret-value");
    const tokenPath = join(harness.temp, "token.json");
    const token = JSON.parse(readFileSync(tokenPath, "utf8")) as Record<string, string>;
    expect(token).toEqual({
      "CF-Access-Client-Id": "id.access",
      "CF-Access-Client-Secret": "secret-value",
    });
    if (process.platform !== "win32") {
      expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    }
    expect(harness.bridge.snapshot().access.tokenFileExists).toBe(true);
    expect(() => harness.bridge.saveAccessToken("id.access", " ")).toThrow(/required/);
    await harness.bridge.stop();
  });

  it("initializes a missing data directory instead of searching for one", async () => {
    const temp = mkdtempSync(join(tmpdir(), "room-dsh-init-"));
    const dataDir = join(temp, "agent-room");
    const harness = makeHarness([], { temp: dataDir, extraConfig: { agentKeyPath: "" } });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    expect(existsSync(dataDir)).toBe(true);
    expect(existsSync(join(dataDir, "config.yml"))).toBe(true);
    expect(existsSync(join(dataDir, "agent-key.pem"))).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(dataDir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dataDir, "agent-key.pem")).mode & 0o777).toBe(0o600);
    }
    await harness.bridge.stop();
  });

  it("creates config.yml in the data directory and applies edits without restart", async () => {
    const harness = makeHarness([], { sessionCreationPolicy: "never" });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    const path = join(harness.temp, "config.yml");
    expect(harness.bridge.snapshot().configFile).toBe(path);
    expect(harness.bridge.snapshot().configFileError).toBeNull();
    expect(harness.bridge.snapshot().policy.autoMapNewGroups).toBe(false);

    const doc = parseYaml(readFileSync(path, "utf8")) as Record<string, unknown>;
    doc.sessionCreationPolicy = "explicit";
    doc.autoMapNewGroups = true;
    writeFileSync(path, stringifyYaml(doc), "utf8");
    const later = new Date(Date.now() + 2_000);
    utimesSync(path, later, later);
    await waitFor(
      () =>
        harness.bridge.snapshot().policy.sessionCreationPolicy === "explicit" &&
        harness.bridge.snapshot().policy.autoMapNewGroups === true,
    );
    await harness.bridge.stop();
  });

  it("ignores legacy DSH patch keys when seeding config.yml", async () => {
    const temp = mkdtempSync(join(tmpdir(), "room-dsh-plugin-legacy-"));
    const harness = makeHarness([], {
      temp,
      extraConfig: { publicKey: "legacy-key", groups: [], unknownOption: 1 },
    });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    const doc = parseYaml(readFileSync(join(temp, "config.yml"), "utf8")) as Record<string, unknown>;
    expect(doc.publicKey).toBeUndefined();
    expect(doc.unknownOption).toBeUndefined();
    expect(doc.groups).toEqual([]);
    await harness.bridge.stop();
  });

  it("prompts the explicitly mapped session and records completed delivery", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a", label: "Alpha" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    await harness.deliver(messageEvent());

    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]).toMatchObject({
      requestId: "room-evd_1",
      sessionId: "ses_a",
      mode: "queue",
    });
    expect(harness.prompts[0]?.content[0]?.text).toBe("hello room");
    expect(harness.bridge.deliveryStore.state("evd_1")).toBe("completed");
    await harness.bridge.stop();
  });

  it("ignores its own reply echoed back under another agent identity", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a", label: "Alpha" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    startTurn(harness, "ses_a", "evd_1");
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "the answer" }] } },
    });
    harness.emit("ses_a", { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
    await waitFor(() => harness.client.sent.length === 1);
    const clientMessageId = harness.client.sent[0]?.options?.clientMessageId;
    expect(clientMessageId).toBe("plugin-reply-evd_1");

    await harness.deliver(
      messageEvent({
        eventId: "evd_echo",
        payload: {
          messageId: "msg_echo",
          senderType: "agent",
          senderId: "agt_other",
          clientMessageId,
          content: "the answer",
        },
      }),
    );
    expect(harness.prompts).toHaveLength(1);
    await harness.bridge.stop();
  });

  it("injects a one-time background and keeps later turns to the current message", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a", label: "Alpha" }]);
    harness.client.context = {
      group: { id: "grp_a", title: "Alpha room" },
      thread: null,
      task: null,
      messages: [
        { seq: 1, id: "msg_1", sender: { id: "usr_1", type: "user", displayName: "Alice" }, content: "hello", createdAt: "2026-01-01T00:00:00.000Z" },
        { seq: 2, id: "msg_2", sender: { id: "agt_self", type: "agent", displayName: "dsh-live" }, content: "my own earlier reply", createdAt: "2026-01-01T00:00:01.000Z" },
        { seq: 3, id: "msg_3", sender: { id: "usr_1", type: "user", displayName: "Alice" }, content: "hello room", createdAt: "2026-01-01T00:00:02.000Z" },
      ],
      nextCursor: 1,
      eventCursor: 3,
      total: 3,
      truncated: false,
      contextMaxChars: 12_000,
    };
    harness.client.skills = [
      {
        id: "skl_1",
        groupId: "grp_a",
        name: "Release checklist",
        description: "Ship safely",
        tags: ["release"],
        version: 2,
        bundleHash: "hash",
        sizeBytes: 10,
        updatedAt: 1,
      },
    ];
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(
      messageEvent({
        payload: {
          messageId: "msg_3",
          senderType: "user",
          senderId: "usr_1",
          content: "hello room",
          seq: 3,
        },
        context: senderContext({ messageSeq: 3 }),
      }),
    );
    // First delivery: one bounded /context read builds the injected background,
    // and the prompt itself only carries the current message.
    expect(harness.injections).toHaveLength(1);
    const background = harness.injections[0]?.content[0]?.text ?? "";
    expect(background).toContain('You are "this agent"');
    expect(background).toContain('"Alpha room"');
    expect(background).toContain("Alice (user): hello");
    expect(background).toContain("Release checklist v2: Ship safely");
    expect(harness.client.skillCalls[0]).toMatchObject({ groupId: "grp_a" });
    expect(background).not.toContain("my own earlier reply");
    expect(background).not.toContain("hello room");
    expect(harness.prompts[0]?.content[0]?.text).toBe("Alice (user): hello room");
    expect(harness.client.contextCalls[0]?.options).toMatchObject({ before: 3, limit: 30 });
    expect(harness.bridge.deliveryStore.getMappings()[0]).toMatchObject({
      lastSeenSeq: 3,
      backgroundVersion: ROOM_BACKGROUND_VERSION,
    });

    // Normal continuous chat: no /context call at all, one line per turn.
    await harness.deliver(
      messageEvent({
        eventId: "evd_2",
        payload: {
          messageId: "msg_4",
          senderType: "user",
          senderId: "usr_1",
          content: "这条测试通过了吗？",
          seq: 4,
        },
        context: senderContext({ messageSeq: 4 }),
      }),
    );
    expect(harness.client.contextCalls).toHaveLength(1);
    expect(harness.injections).toHaveLength(1);
    expect(harness.prompts[1]?.content[0]?.text).toBe("Alice (user): 这条测试通过了吗？");
    expect(harness.bridge.deliveryStore.getMappings()[0]?.lastSeenSeq).toBe(4);
    await harness.bridge.stop();
  });

  it("serializes a burst so the background is injected once and every turn keeps its trigger", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a", label: "Alpha" }]);
    harness.client.context = {
      group: { id: "grp_a", title: "Alpha room" },
      thread: null,
      task: null,
      messages: [],
      nextCursor: null,
      eventCursor: 10,
      truncated: false,
      contextMaxChars: 12_000,
    };
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    const burst = [
      harness.deliver(
        messageEvent({
          eventId: "evd_10",
          payload: {
            messageId: "msg_10",
            senderType: "user",
            senderId: "usr_1",
            content: "first burst",
            seq: 10,
          },
          context: senderContext({ messageSeq: 10 }),
        }),
      ),
      harness.deliver(
        messageEvent({
          eventId: "evd_11",
          payload: {
            messageId: "msg_11",
            senderType: "user",
            senderId: "usr_1",
            content: "second burst",
            seq: 11,
          },
          context: senderContext({ messageSeq: 11 }),
        }),
      ),
    ];
    await Promise.all(burst);
    // The first delivery builds and injects the background; the second already
    // sees the advanced cursor, so it neither re-injects nor backfills.
    expect(harness.injections).toHaveLength(1);
    expect(harness.injections[0]?.content[0]?.text).not.toContain("first burst");
    expect(harness.client.contextCalls).toHaveLength(1);
    expect(harness.prompts.map((prompt) => prompt.content[0]?.text)).toEqual([
      "Alice (user): first burst",
      "Alice (user): second burst",
    ]);
    expect(
      harness.bridge.deliveryStore.getTurn("evd_10")?.messageId,
    ).toBe("msg_10");
    expect(
      harness.bridge.deliveryStore.getTurn("evd_11")?.messageId,
    ).toBe("msg_11");
    expect(harness.bridge.deliveryStore.getMappings()[0]?.lastSeenSeq).toBe(11);
    await harness.bridge.stop();
  });

  it("reuses the injected background after a restart without reading context again", async () => {
    const groups = [{ groupId: "grp_a", sessionId: "ses_a", label: "Alpha" }];
    const harness = makeHarness(groups);
    harness.client.context = {
      group: { id: "grp_a", title: "Alpha room" },
      thread: null,
      task: null,
      messages: [],
      nextCursor: null,
      eventCursor: 1,
      truncated: false,
      contextMaxChars: 12_000,
    };
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(
      messageEvent({
        payload: {
          messageId: "msg_1",
          senderType: "user",
          senderId: "usr_1",
          content: "before restart",
          seq: 1,
        },
        context: senderContext({ messageSeq: 1 }),
      }),
    );
    expect(harness.injections).toHaveLength(1);
    await harness.bridge.stop();

    const second = makeHarness(groups, { temp: harness.temp });
    await second.bridge.start();
    await waitFor(() => second.client.connected);
    await second.deliver(
      messageEvent({
        eventId: "evd_2",
        payload: {
          messageId: "msg_2",
          senderType: "user",
          senderId: "usr_1",
          content: "after restart",
          seq: 2,
        },
        context: senderContext({ messageSeq: 2 }),
      }),
    );
    // The Session still carries background v1 in its history: no re-injection
    // and no /context request on the normal path, even after a process restart.
    expect(second.injections).toHaveLength(0);
    expect(second.client.contextCalls).toHaveLength(0);
    expect(second.prompts[0]?.content[0]?.text).toBe("Alice (user): after restart");
    expect(second.bridge.deliveryStore.getMappings()[0]).toMatchObject({
      lastSeenSeq: 2,
      backgroundVersion: ROOM_BACKGROUND_VERSION,
    });
    await second.bridge.stop();
  });

  it("backfills missed messages only up to the triggering message", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a", label: "Alpha" }]);
    harness.client.context = {
      group: { id: "grp_a", title: "Alpha room" },
      thread: null,
      task: null,
      messages: [
        { seq: 1, id: "msg_1", sender: { id: "usr_1", type: "user", displayName: "Alice" }, content: "first", createdAt: "2026-01-01T00:00:00.000Z" },
      ],
      nextCursor: 1,
      eventCursor: 1,
      truncated: false,
      contextMaxChars: 12_000,
    };
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    // The background is only built once; the restart-style replay below keeps
    // the Session initialized and exercises the gap path instead.
    await harness.deliver(
      messageEvent({
        payload: {
          messageId: "msg_1",
          senderType: "user",
          senderId: "usr_1",
          content: "first",
          seq: 1,
        },
        context: senderContext({ messageSeq: 1 }),
      }),
    );
    harness.client.context = {
      ...harness.client.context,
      // The server's page is already bounded by `before`; this mock returns a
      // newer message as well so the plugin-side filter is covered too.
      messages: [
        { seq: 2, id: "msg_2", sender: { id: "usr_1", type: "user", displayName: "Alice" }, content: "missed two", createdAt: "2026-01-01T00:00:02.000Z" },
        { seq: 3, id: "msg_3", sender: { id: "usr_1", type: "user", displayName: "Alice" }, content: "missed three", createdAt: "2026-01-01T00:00:03.000Z" },
        { seq: 5, id: "msg_5", sender: { id: "usr_1", type: "user", displayName: "Alice" }, content: "future message", createdAt: "2026-01-01T00:00:05.000Z" },
      ],
    };
    await harness.deliver(
      messageEvent({
        eventId: "evd_2",
        payload: {
          messageId: "msg_4",
          senderType: "user",
          senderId: "usr_1",
          content: "current",
          seq: 4,
        },
        context: senderContext({ messageSeq: 4 }),
      }),
    );
    expect(harness.client.contextCalls[1]?.options).toMatchObject({ after: 1, before: 4, limit: 50 });
    const text = harness.prompts[1]?.content[0]?.text ?? "";
    expect(text).toContain("missed since your last turn");
    expect(text).toContain("Alice (user): missed two");
    expect(text).toContain("Alice (user): missed three");
    expect(text).not.toContain("future message");
    expect(text.endsWith("Alice (user): current")).toBe(true);
    await harness.bridge.stop();
  });

  it("reports a missing mapping as a terminal delivery failure", async () => {
    const harness = makeHarness([], { autoMapNewGroups: false });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    expect(harness.client.failCalls[0]).toMatchObject({ retryable: false, code: "no_mapping" });
    expect(harness.bridge.deliveryStore.state("evd_1")).toBe("failed");
    await harness.bridge.stop();
  });

  it("replaces an unavailable session and records a handoff", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_old", label: "Alpha" }], {
      defaultWorkspace: "/tmp/workspace-a",
      autoMapNewGroups: true,
      createSessionId: "ses_new",
      readSession: async (id) => {
        if (id === "ses_old") throw new Error("session is gone");
        return { id };
      },
    });
    harness.client.context = {
      group: { id: "grp_a", title: "Alpha" },
      thread: null,
      task: null,
      messages: [
        { seq: 1, id: "msg_1", sender: { id: "usr_1", type: "user", displayName: "Alice" }, content: "hello room", createdAt: "2026-01-01T00:00:00.000Z" },
      ],
      nextCursor: null,
      eventCursor: 1,
      truncated: false,
      contextMaxChars: 12_000,
    };
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(
      messageEvent({
        payload: {
          messageId: "msg_1",
          senderType: "user",
          senderId: "usr_1",
          content: "hello room",
          seq: 1,
        },
        context: senderContext({ messageSeq: 1 }),
      }),
    );
    expect(harness.controller.create).toHaveBeenCalled();
    expect(harness.prompts[0]?.sessionId).toBe("ses_new");
    const background = harness.injections[0]?.content[0]?.text ?? "";
    expect(background).toContain("previous working session");
    expect(background).toContain("session is gone");
    expect(harness.prompts[0]?.content[0]?.text).toBe("Alice (user): hello room");
    const mapping = harness.bridge.deliveryStore.getMappings()[0];
    expect(mapping?.sessionId).toBe("ses_new");
    expect(mapping?.handoff).toBeNull();
    expect(mapping?.contextEpoch).toBe(1);
    expect(mapping?.lastSeenSeq).toBe(1);
    await harness.bridge.stop();
  });

  it("resumes the mapped session agent before prompting", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    await harness.deliver(messageEvent());

    expect(harness.controller.resolveAgent).toHaveBeenCalledWith("ses_a");
    expect(harness.controller.resolveAgent.mock.invocationCallOrder[0]).toBeLessThan(
      harness.controller.prompt.mock.invocationCallOrder[0]!,
    );
    expect(harness.prompts).toHaveLength(1);
    await harness.bridge.stop();
  });

  it("fails without prompting when the mapped session agent cannot resume", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], {
      resolveAgentError: true,
    });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    await harness.deliver(messageEvent());

    expect(harness.prompts).toHaveLength(0);
    expect(harness.bridge.deliveryStore.state("evd_1")).toBe("failed");
    expect(harness.bridge.status().lastError).toContain("agent is unavailable");
    await harness.bridge.stop();
  });

  it("persists a timed out turn as failed and ignores late events", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], { turnTimeoutMs: 40 });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    await harness.deliver(messageEvent());
    startTurn(harness, "ses_a", "evd_1", 1);
    expect(harness.prompts).toHaveLength(1);
    await waitFor(() => harness.bridge.deliveryStore.getTurn("evd_1")?.state === "failed");
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.error).toBe("turn_timeout");
    await harness.bridge.deliveryStore.flush();

    const reloaded = new DeliveryStore(join(harness.temp, "deliveries.json"));
    await reloaded.load();
    expect(reloaded.getTurn("evd_1")?.state).toBe("failed");

    harness.emit("ses_a", {
      type: "assistant/message",
      data: { message: { content: [{ type: "text", text: "late reply" }] } },
    });
    harness.emit("ses_a", { type: "turn/end", data: { reason: { kind: "completed" } } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.client.sent).toHaveLength(0);
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("failed");
    await harness.bridge.stop();
  });

  it("clears pending timers on stop without marking the turn failed", async () => {
    // Keep enough slack for a loaded CI/Windows machine to reach stop(), while
    // the post-stop wait still outlives the timeout if the timer leaked.
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], {
      turnTimeoutMs: 5_000,
    });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    await harness.bridge.stop();
    await new Promise((resolve) => setTimeout(resolve, 5_200));
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("awaiting_response");
  });

  it("fails without prompting when the group has no mapping", async () => {
    const harness = makeHarness([]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    await harness.deliver(messageEvent({ groupId: "grp_missing" }));

    expect(harness.prompts).toHaveLength(0);
    expect(harness.bridge.deliveryStore.state("evd_1")).toBe("failed");
    expect(harness.bridge.status().lastError).toContain("no session mapping");
    await harness.bridge.stop();
  });

  it("fails without prompting when the mapped session does not exist", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_missing" }], {
      readSession: async () => {
        throw new Error("session not found");
      },
    });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    await harness.deliver(messageEvent());

    expect(harness.prompts).toHaveLength(0);
    expect(harness.bridge.deliveryStore.state("evd_1")).toBe("failed");
    await harness.bridge.stop();
  });

  it("does not prompt a second time when a completed delivery is redelivered", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    await harness.deliver(messageEvent());
    expect(harness.prompts).toHaveLength(1);
    await harness.bridge.stop();
  });

  it("posts the extracted assistant text back to the same thread", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ threadId: "thr_1" }));
    expect(harness.prompts[0]?.content[0]?.text).toBe("hello room");

    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: {
        turn: 1,
        message: {
          content: [
            { type: "text", text: "public answer" },
            { type: "tool-call", id: "call" },
          ],
        },
      },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "completed" } },
    });

    await waitFor(() => harness.client.sent.length === 1);
    expect(harness.client.sent[0]).toMatchObject({
      groupId: "grp_a",
      content: "public answer",
      options: { threadId: "thr_1", replyToMessageId: "msg_1" },
    });
    await harness.bridge.stop();
  });

  it("does not reply for skip or a non-completed turn", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "[skip] no action" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "completed" } },
    });
    expect(harness.client.sent).toHaveLength(0);

    await harness.deliver(messageEvent({ eventId: "evd_2" }));
    startTurn(harness, "ses_a", "evd_2", 2);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 2, message: { content: [{ type: "text", text: "partial" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 2, reason: { kind: "error" } },
    });
    expect(harness.client.sent).toHaveLength(0);
    await harness.bridge.stop();
  });

  it("reports a blocked turn as failed instead of dropping the message silently", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    // DSH rejects the pre-step of an archived Session: turn/start is followed by
    // turn/end blocked without any step, so the Room message never runs.
    await harness.deliver(messageEvent(), "evd_blocked");
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "blocked" } },
    });

    await waitFor(() => harness.bridge.deliveryStore.state("evd_1") === "failed");
    expect(harness.client.evidence).toContainEqual({
      deliveryId: "evd_blocked",
      evidence: "failed",
    });
    expect(harness.bridge.status().lastError).toContain("turn blocked");
    expect(harness.client.sent).toHaveLength(0);
    await harness.bridge.stop();
  });

  it("refuses to prompt an archived session instead of losing the message", async () => {
    // DSH rejects the pre-step of an archived Session: the prompt is accepted
    // and the claimed message is discarded, so the Room must never see it sent.
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], {
      archivedSessionIds: ["ses_a"],
    });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent(), "evd_archived");

    await waitFor(() => harness.bridge.deliveryStore.state("evd_1") === "failed");
    expect(harness.prompts).toHaveLength(0);
    expect(harness.client.evidence).toContainEqual({
      deliveryId: "evd_archived",
      evidence: "failed",
    });
    expect(harness.client.failCalls).toContainEqual({
      deliveryId: "evd_1",
      code: "session_archived",
      message: expect.stringContaining("is archived in DSH"),
      retryable: false,
    });
    expect(harness.bridge.status().lastError).toContain("is archived in DSH");
    await harness.bridge.stop();
  });

  it("stops retrying a binding the Room rejected permanently", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    harness.client.bindingRejections.set("grp_a", 404);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    // The config refresh runs every second; a deleted group must not be retried
    // into a per-tick request storm.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(harness.client.bindings).toHaveLength(1);
    await harness.bridge.stop();
  });

  it("keeps two groups isolated on two sessions", async () => {
    const harness = makeHarness([
      { groupId: "grp_a", sessionId: "ses_a" },
      { groupId: "grp_b", sessionId: "ses_b" },
    ]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ groupId: "grp_a" }));
    await harness.deliver(messageEvent({ eventId: "evd_b", groupId: "grp_b" }));
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "from a" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "completed" } },
    });
    await waitFor(() => harness.client.sent.length === 1);
    expect(harness.client.sent).toEqual([
      expect.objectContaining({ groupId: "grp_a", content: "from a" }),
    ]);
    expect(harness.prompts.map((prompt) => prompt.sessionId)).toEqual(["ses_a", "ses_b"]);
    await harness.bridge.stop();
  });

  it("cancels the mapped session for a task.cancel command after recovery", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    harness.recover([
      { task: { id: "tsk_1", groupId: "grp_a" }, run: null, thread: null, workspace: null },
    ]);
    await harness.cancel({
      commandId: "cmd_1",
      type: "task.cancel",
      taskId: "tsk_1",
      runId: null,
      reason: "removed",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(harness.cancels).toEqual([{ sessionId: "ses_a" }]);
    await harness.bridge.stop();
  });

  it("persists completed state across a restart", async () => {
    const temp = mkdtempSync(join(tmpdir(), "room-dsh-plugin-"));
    const first = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], { temp });
    await first.bridge.start();
    await waitFor(() => first.client.connected);
    await first.deliver(messageEvent());
    await first.bridge.stop();

    const second = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], { temp });
    await second.bridge.start();
    await waitFor(() => second.client.connected);
    await second.deliver(messageEvent());
    expect(second.prompts).toHaveLength(0);
    await second.bridge.stop();
  });
});

describe("config, keys and delivery store", () => {
  it("rejects ambiguous group/session mappings", () => {
    expect(() =>
      assertMappings([
        { groupId: "g", sessionId: "s1", label: "" },
        { groupId: "g", sessionId: "s2", label: "" },
      ]),
    ).toThrow(/duplicate group/);
    expect(() =>
      assertMappings([
        { groupId: "g1", sessionId: "s", label: "" },
        { groupId: "g2", sessionId: "s", label: "" },
      ]),
    ).toThrow(/more than one group/);
  });

  it("creates and reloads an Ed25519 key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "room-dsh-key-"));
    const path = join(dir, "agent-key.pem");
    const first = await ensureAgentKey(path);
    expect(first.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const second = await loadAgentKey(path);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(readFileSync(path, "utf8")).toContain("BEGIN PRIVATE KEY");

    // Windows has no POSIX mode bits; key protection is ACL-based there.
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      chmodSync(path, 0o644);
      await expect(loadAgentKey(path)).rejects.toThrow(/chmod 600/);
    }
  });

  it("writes delivery state atomically and reloads it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "room-dsh-store-"));
    const path = join(dir, "deliveries.json");
    const store = new DeliveryStore(path);
    await store.load();
    await store.begin("evd_1");
    await store.markProcessing("evd_1");
    await store.markCompleted("evd_1");
    await store.markFailed("evd_2", "no mapping");

    const reloaded = new DeliveryStore(path);
    await reloaded.load();
    expect(reloaded.state("evd_1")).toBe("completed");
    expect(reloaded.get("evd_2")?.error).toBe("no mapping");
    expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(4);
    writeFileSync(path, "{bad json");
    const corrupt = new DeliveryStore(path);
    await expect(corrupt.load()).resolves.toBeUndefined();
    expect(corrupt.lastLoadWarning).toContain("moved to");
  });
});

describe("DSH plugin turn recovery", () => {
  const record = (overrides: Record<string, unknown> = {}) => ({
    eventId: "evd_recover",
    requestId: "room-evd_recover",
    sessionId: "ses_a",
    groupId: "grp_a",
    threadId: null as string | null,
    replyToMessageId: "msg_1",
    messageId: "msg_1",
    prompt: "[Agent Room message]\nhello room",
    text: "",
    state: "awaiting_response" as const,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  });

  async function seedTurn(harness: Harness, turn: Record<string, unknown>): Promise<void> {
    const store = new DeliveryStore(join(harness.temp, "deliveries.json"));
    await store.load();
    await store.recordTurn(turn as never);
  }

  it("posts the reply found in the session log after a restart", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], {
      readSession: async () => ({
        events: [
          { type: "turn/start", data: { turn: 3 } },
          { type: "user/message", data: { source: { rpcId: "room-evd_recover" } } },
          {
            type: "assistant/message",
            data: { turn: 3, message: { content: [{ type: "text", text: "recovered answer" }] } },
          },
          { type: "turn/end", data: { turn: 3, reason: { kind: "completed" } } },
        ],
      }),
    });
    await seedTurn(harness, record());
    await harness.bridge.start();
    await waitFor(() => harness.client.sent.length === 1);
    expect(harness.client.sent[0]?.content).toBe("recovered answer");
    expect(harness.client.sent[0]?.options?.clientMessageId).toBe("plugin-reply-evd_recover");
    expect(harness.bridge.deliveryStore.getTurn("evd_recover")?.state).toBe("completed");
    expect(harness.prompts).toHaveLength(0);
  });

  it("restores the waiter when the turn was still running", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], {
      readSession: async () => ({
        events: [
          { type: "turn/start", data: { turn: 4 } },
          { type: "user/message", data: { source: { rpcId: "room-evd_recover" } } },
        ],
      }),
    });
    await seedTurn(harness, record());
    await harness.bridge.start();
    await new Promise((resolve) => setTimeout(resolve, 120));
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { message: { content: [{ type: "text", text: "late answer" }] } },
    } as never);
    harness.emit("ses_a", { type: "turn/end", data: { reason: { kind: "completed" } } });
    await waitFor(() => harness.client.sent.length === 1);
    expect(harness.client.sent[0]?.content).toBe("late answer");
  });

  it("does not replay a turn that already completed", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await seedTurn(harness, record({ state: "completed", text: "done" }));
    await harness.bridge.start();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(harness.client.sent).toHaveLength(0);
    expect(harness.prompts).toHaveLength(0);
  });

  it("correlates a turn with the rpcId of its user message", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(
      messageEvent({
        eventId: "evd_1",
        payload: { ...messageEvent().payload, messageId: "msg_1" },
      }),
    );
    await harness.deliver(
      messageEvent({
        eventId: "evd_2",
        payload: { ...messageEvent().payload, messageId: "msg_2" },
      }),
    );

    harness.emit("ses_a", {
      type: "user/message",
      data: { turn: 2, source: { rpcId: "room-evd_2" } },
    });
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 2, message: { content: [{ type: "text", text: "second answer" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 2, reason: { kind: "completed" } },
    });

    await waitFor(() => harness.client.sent.length === 1);
    await waitFor(() => harness.bridge.deliveryStore.getTurn("evd_2")?.state === "completed");
    expect(harness.client.sent[0]).toMatchObject({
      content: "second answer",
      options: { replyToMessageId: "msg_2" },
    });
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("awaiting_response");
    await harness.bridge.stop();
  });

  it("persists task cancellation so a restart cannot resume the turn", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ taskId: "tsk_1" }));
    harness.recover([{ task: { id: "tsk_1", groupId: "grp_a" } } as unknown as AgentTaskView]);
    await harness.cancel({
      commandId: "cmd_1",
      type: "task.cancel",
      taskId: "tsk_1",
      runId: null,
      reason: "removed",
      createdAt: new Date().toISOString(),
    });
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("cancelled");

    const reopened = new DeliveryStore(join(harness.temp, "deliveries.json"));
    await reopened.load();
    expect(reopened.getTurn("evd_1")?.state).toBe("cancelled");
    expect(reopened.listTurns(["prompting", "awaiting_response"])).toHaveLength(0);
    await harness.bridge.stop();
  });

  it("retries a reply generated while the socket was down after reconnect", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    harness.client.failSend = true;
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "durable answer" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "completed" } },
    });
    await waitFor(() => harness.bridge.deliveryStore.getTurn("evd_1")?.state === "reply_pending");
    expect(harness.client.sent).toHaveLength(0);
    await harness.bridge.deliveryStore.flush();

    const second = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], { temp: harness.temp });
    await second.bridge.start();
    await waitFor(() => second.client.sent.length === 1);
    expect(second.client.sent[0]).toMatchObject({
      content: "durable answer",
      options: { clientMessageId: "plugin-reply-evd_1" },
    });
    await waitFor(() => second.bridge.deliveryStore.getTurn("evd_1")?.state === "completed");
    await harness.bridge.stop();
    await second.bridge.stop();
  });

  it("does not open a connection or schedule reconnect after stop during connect", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], {
      connectDelayMs: 60,
    });
    const starting = harness.bridge.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await harness.bridge.stop();
    await starting;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(harness.client.openCalls).toBe(0);
    expect(harness.client.connected).toBe(false);
    expect(harness.bridge.status().connected).toBe(false);
  });
});

describe("P0 turn isolation and reply ACK", () => {
  it("creates and persists a session for an unmapped group in the default workspace", async () => {
    const temp = mkdtempSync(join(tmpdir(), "room-dsh-plugin-"));
    const harness = makeHarness([], {
        temp,
        defaultWorkspace: "/tmp/workspace-a",
        sessionCreationPolicy: "explicit",
        autoMapNewGroups: true,
      });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    await harness.deliver(messageEvent({ groupId: "grp_new" }));

    expect(harness.controller.create).toHaveBeenCalledWith({ cwd: "/tmp/workspace-a" });
    expect(harness.prompts[0]?.sessionId).toBe("ses_auto");
    expect(harness.bridge.deliveryStore.getMappings()).toMatchObject([
      { groupId: "grp_new", sessionId: "ses_auto", label: "auto" },
    ]);
    await harness.bridge.stop();

    const restarted = makeHarness([], {
        temp,
        defaultWorkspace: "/tmp/workspace-a",
        sessionCreationPolicy: "explicit",
        autoMapNewGroups: true,
      });
    await restarted.bridge.start();
    await waitFor(() => restarted.client.connected);
    await restarted.deliver(messageEvent({ eventId: "evd_2", groupId: "grp_new" }));
    expect(restarted.controller.create).not.toHaveBeenCalled();
    expect(restarted.prompts[0]?.sessionId).toBe("ses_auto");
    await restarted.bridge.stop();
  });

  it("creates a session in the selected DSH workspace without an absolute path", async () => {
    const harness = makeHarness([], {
      defaultWorkspaceId: "61ec74e8-ad3d-40b4-85b4-4e88971ee985",
      sessionCreationPolicy: "explicit",
      autoMapNewGroups: true,
    });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    await harness.deliver(messageEvent({ groupId: "grp_workspace" }));

    expect(harness.controller.create).toHaveBeenCalledWith({
      workspaceId: "61ec74e8-ad3d-40b4-85b4-4e88971ee985",
    });
    expect(harness.prompts[0]?.sessionId).toBe("ses_auto");
    await harness.bridge.stop();
  });

  it("does not auto-create a session without a default workspace", async () => {
    const harness = makeHarness([], { autoMapNewGroups: true });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ groupId: "grp_unmapped" }));
    expect(harness.controller.create).not.toHaveBeenCalled();
    expect(harness.bridge.deliveryStore.state("evd_1")).toBe("failed");
    await harness.bridge.stop();
  });

  it("never creates a session when the policy is not explicitly enabled", async () => {
    const harness = makeHarness([], {
      defaultWorkspace: "/tmp/workspace-a",
      autoMapNewGroups: true,
    });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ groupId: "grp_policy" }));
    expect(harness.controller.create).not.toHaveBeenCalled();
    expect(harness.bridge.deliveryStore.state("evd_1")).toBe("failed");
    await harness.bridge.stop();
  });

  it("reports the bound mode and prompt acceptance evidence", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    expect(harness.client.bindings[0]).toMatchObject({
      groupId: "grp_a",
      input: { sessionRef: "ses_a", deliveryMode: "native_push", independentSession: false },
    });
    // The delivery id and the event id are different ids in production
    // (`evd_…` vs `evt_…`); evidence must be keyed by the delivery id.
    await harness.deliver(messageEvent({ groupId: "grp_a" }), "evd_delivery_1");
    expect(harness.client.evidence[0]).toMatchObject({
      deliveryId: "evd_delivery_1",
      evidence: "accepted",
    });
    expect(harness.client.evidence.map((item) => item.deliveryId)).not.toContain("evd_1");
    expect(harness.client.evidence.map((item) => item.evidence)).not.toContain(
      "transcript_confirmed",
    );
    await harness.bridge.stop();
  });

  it("ignores a human DSH conversation that is not a Room request", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    harness.emit("ses_a", {
      type: "user/message",
      data: { turn: 9, source: { rpcId: "human-turn-9" } },
    });
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 9, message: { content: [{ type: "text", text: "human answer" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 9, reason: { kind: "completed" } },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.client.sent).toHaveLength(0);
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("awaiting_response");
    await harness.bridge.stop();
  });

  it("lets turn B run after turn A timed out, and ignores A's late reply", async () => {
    // A must time out quickly, but B still needs a realistic window to be
    // delivered and correlated on a loaded machine, so both share 5s.
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], {
      turnTimeoutMs: 5_000,
    });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);

    await harness.deliver(messageEvent({ eventId: "evd_a" }));
    startTurn(harness, "ses_a", "evd_a", 1);
    await waitFor(() => harness.bridge.deliveryStore.getTurn("evd_a")?.state === "failed");

    await harness.deliver(messageEvent({ eventId: "evd_b" }));
    startTurn(harness, "ses_a", "evd_b", 2);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 2, message: { content: [{ type: "text", text: "answer b" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 2, reason: { kind: "completed" } },
    });
    await waitFor(() => harness.client.sent.length === 1);
    expect(harness.client.sent[0]?.content).toBe("answer b");

    // A's late assistant/turn-end belongs to a dead turn and must be ignored.
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "late a" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "completed" } },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.client.sent).toHaveLength(1);
    expect(harness.bridge.deliveryStore.getTurn("evd_a")?.state).toBe("failed");
    expect(harness.bridge.deliveryStore.getTurn("evd_b")?.state).toBe("completed");
    await harness.bridge.stop();
  });

  it("answers consecutive Room requests in their own turn", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ eventId: "evd_a" }));
    await harness.deliver(messageEvent({ eventId: "evd_b" }));
    startTurn(harness, "ses_a", "evd_a", 1);

    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "first" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "completed" } },
    });
    await waitFor(() => harness.client.sent.length === 1);
    expect(harness.client.sent[0]?.content).toBe("first");

    startTurn(harness, "ses_a", "evd_b", 2);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 2, message: { content: [{ type: "text", text: "second" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 2, reason: { kind: "completed" } },
    });
    await waitFor(() => harness.client.sent.length === 2);
    expect(harness.client.sent.map((item) => item.content)).toEqual(["first", "second"]);
    await harness.bridge.stop();
  });

  it("cancels only the requested task and leaves another task on the same session running", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ eventId: "evd_a", taskId: "tsk_a" }));
    await harness.deliver(messageEvent({ eventId: "evd_b", taskId: "tsk_b" }));
    startTurn(harness, "ses_a", "evd_a", 1);
    startTurn(harness, "ses_a", "evd_b", 2);

    await harness.cancel({
      commandId: "cmd_a",
      type: "task.cancel",
      taskId: "tsk_a",
      runId: null,
      reason: "cancelled",
      createdAt: new Date().toISOString(),
    });

    expect(harness.bridge.deliveryStore.getTurn("evd_a")?.state).toBe("cancelled");
    expect(harness.bridge.deliveryStore.getTurn("evd_b")?.state).toBe("awaiting_response");
    expect(harness.cancels).toHaveLength(0);

    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 2, message: { content: [{ type: "text", text: "b still runs" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 2, reason: { kind: "completed" } },
    });
    await waitFor(() => harness.client.sent.length === 1);
    expect(harness.client.sent[0]?.content).toBe("b still runs");
    await harness.bridge.stop();
  });

  it("cancels only the owning task when the server emits task.cancelled", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ eventId: "evd_a", taskId: "tsk_a" }));
    await harness.deliver(messageEvent({ eventId: "evd_b", taskId: "tsk_b" }));
    startTurn(harness, "ses_a", "evd_a", 1);
    startTurn(harness, "ses_a", "evd_b", 2);

    await harness.deliver({
      ...messageEvent({ eventId: "evd_cancel", taskId: "tsk_a" }),
      eventType: "task.cancelled",
    });

    expect(harness.bridge.deliveryStore.getTurn("evd_a")?.state).toBe("cancelled");
    expect(harness.bridge.deliveryStore.getTurn("evd_b")?.state).toBe("awaiting_response");
    await harness.bridge.stop();
  });

  it("does not acknowledge a cancel command before recovery has mapped the task", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    const command = {
      commandId: "cmd_late",
      type: "task.cancel" as const,
      taskId: "tsk_late",
      runId: null,
      reason: "cancelled",
      createdAt: new Date().toISOString(),
    };
    await expect(harness.cancel(command)).rejects.toThrow(/not recovered/);

    harness.recover([{ task: { id: "tsk_late", groupId: "grp_a" } } as unknown as AgentTaskView]);
    await expect(harness.cancel(command)).resolves.toBeUndefined();
    await harness.bridge.stop();
  });

  it("keeps reply_pending until the server ACK and completes only afterwards", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    harness.client.manualAcks = true;
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "acked answer" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "completed" } },
    });
    await waitFor(() => harness.client.sent.length === 1);
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("reply_pending");

    harness.client.confirmAck();
    await waitFor(() => harness.bridge.deliveryStore.getTurn("evd_1")?.state === "completed");
    expect(harness.client.sent[0]?.options?.clientMessageId).toBe("plugin-reply-evd_1");
    await harness.bridge.stop();
  });

  it("keeps reply_pending when the server rejects the reply ACK", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    harness.client.manualAcks = true;
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "retry me" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "completed" } },
    });
    await waitFor(() => harness.client.sent.length === 1);
    harness.client.failAck("server unavailable");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("reply_pending");
    await harness.bridge.stop();
  });

  it("does not lose a turn when DSH events arrive before prompt() resolves", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    let releasePrompt: (() => void) | undefined;
    harness.controller.prompt.mockImplementationOnce(async (request: unknown) => {
      harness.prompts.push(request as never);
      await new Promise<void>((resolve) => {
        releasePrompt = resolve;
      });
      return { accepted: true as const };
    });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    const delivery = harness.deliver(messageEvent());
    await waitFor(() => harness.prompts.length === 1);
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "early answer" }] } },
    });
    harness.emit("ses_a", {
      type: "turn/end",
      data: { turn: 1, reason: { kind: "completed" } },
    });
    releasePrompt?.();
    await delivery;
    await waitFor(() => harness.client.sent.length === 1);
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("completed");
    await harness.bridge.stop();
  });

  it("does not prompt again when a cancelled delivery is redelivered", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ taskId: "tsk_1" }));
    harness.recover([{ task: { id: "tsk_1", groupId: "grp_a" } } as unknown as AgentTaskView]);
    await harness.cancel({
      commandId: "cmd_1",
      type: "task.cancel",
      taskId: "tsk_1",
      runId: null,
      reason: "removed",
      createdAt: new Date().toISOString(),
    });
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("cancelled");
    const prompts = harness.prompts.length;
    await harness.deliver(messageEvent({ taskId: "tsk_1" }));
    expect(harness.prompts).toHaveLength(prompts);
    expect(harness.bridge.deliveryStore.getTurn("evd_1")?.state).toBe("cancelled");
    await harness.bridge.stop();
  });

  it("flushes pending store writes before stop resolves", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    const flush = vi.spyOn(harness.bridge.deliveryStore, "flush");
    await harness.bridge.stop();
    expect(flush).toHaveBeenCalled();
  });
});

describe("delivery state protection after a crash", () => {
  const baseTurn = {
    eventId: "evd_1",
    requestId: "room-evd_1",
    sessionId: "ses_a",
    groupId: "grp_a",
    threadId: null,
    replyToMessageId: "msg_1",
    messageId: "msg_1",
    taskId: null,
    turnNumber: null,
    prompt: "hello room",
    text: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  async function seed(temp: string, overrides: Record<string, unknown>): Promise<void> {
    const store = new DeliveryStore(join(temp, "deliveries.json"));
    await store.load();
    const now = new Date().toISOString();
    await store.recordTurn({ ...baseTurn, createdAt: now, updatedAt: now, ...overrides } as never);
    await store.flush();
  }

  async function storeOf(temp: string): Promise<DeliveryStore> {
    const store = new DeliveryStore(join(temp, "deliveries.json"));
    await store.load();
    return store;
  }

  it("refuses to re-prompt an ambiguous prompting turn without a session record", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], {
      readSession: async () => ({ events: [] }),
    });
    await seed(harness.temp, { state: "prompting" });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    // Recovery may retry the same requestId once; delivery must not add a second prompt.
    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.requestId).toBe("room-evd_1");
    await harness.bridge.stop();
  });

  it("re-attaches a prompting turn that is present in the session log", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }], {
      readSession: async () => ({
        events: [
          { type: "turn/start", data: { turn: 1 } },
          { type: "user/message", data: { source: { rpcId: "room-evd_1" } } },
        ],
      }),
    });
    await seed(harness.temp, { state: "prompting" });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    expect(harness.prompts).toHaveLength(0);
    expect((await storeOf(harness.temp)).getTurn("evd_1")?.state).toBe("awaiting_response");
    await harness.bridge.stop();
  });

  it("resends a durable reply_pending turn without prompting again", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await seed(harness.temp, { state: "reply_pending", text: "durable reply" });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    expect(harness.prompts).toHaveLength(0);
    expect(harness.client.sent).toHaveLength(1);
    expect(harness.client.sent[0]?.content).toContain("durable reply");
    expect((await storeOf(harness.temp)).getTurn("evd_1")?.state).toBe("completed");
    await harness.bridge.stop();
  });

  it("does not retry a failed turn", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await seed(harness.temp, { state: "failed", error: "previous failure" });
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    expect(harness.prompts).toHaveLength(0);
    await harness.bridge.stop();
  });
});

describe("pending reply isolation", () => {
  it("does not let one failing group block another group's pending reply", async () => {
    const harness = makeHarness([
      { groupId: "grp_a", sessionId: "ses_a" },
      { groupId: "grp_b", sessionId: "ses_b" },
    ]);
    const store = new DeliveryStore(join(harness.temp, "deliveries.json"));
    await store.load();
    const now = new Date().toISOString();
    for (const [index, groupId] of ["grp_a", "grp_b"].entries()) {
      await store.recordTurn({
        eventId: `evd_${index + 1}`,
        requestId: `room-evd_${index + 1}`,
        sessionId: index === 0 ? "ses_a" : "ses_b",
        groupId,
        threadId: null,
        replyToMessageId: "msg_1",
        messageId: "msg_1",
        taskId: null,
        turnNumber: null,
        prompt: "hello",
        text: `reply for ${groupId}`,
        state: "reply_pending",
        createdAt: now,
        updatedAt: now,
      });
    }
    await store.flush();
    harness.client.failGroups.add("grp_a");
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await waitFor(() => harness.client.sent.some((entry) => entry.groupId === "grp_b"));
    expect(harness.client.sent.filter((entry) => entry.groupId === "grp_a")).toHaveLength(0);
    await waitFor(() => harness.bridge.deliveryStore.getTurn("evd_2")?.state === "completed");
    await harness.bridge.deliveryStore.flush();
    const after = new DeliveryStore(join(harness.temp, "deliveries.json"));
    await after.load();
    expect(after.getTurn("evd_2")?.state).toBe("completed");
    expect(after.getTurn("evd_1")?.state).toBe("reply_pending");
    await harness.bridge.stop();
  });

  it("records explicit skip and defer decisions without posting a reply", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "[skip] not relevant" }] } },
    });
    harness.emit("ses_a", { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
    await waitFor(() => harness.client.decisions.length === 1);
    expect(harness.client.decisions[0]).toMatchObject({
      groupId: "grp_a",
      messageId: "msg_1",
      input: { decision: "skip", reasonCode: "agent_skip", reason: "not relevant" },
    });
    expect(harness.client.sent).toHaveLength(0);
    await harness.bridge.stop();
  });

  it("records a defer with its wake condition", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ eventId: "evd_2" }));
    startTurn(harness, "ses_a", "evd_2", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: {
        turn: 1,
        message: {
          content: [{ type: "text", text: "[defer] wakeOn=mention reason=busy with release" }],
        },
      },
    });
    harness.emit("ses_a", { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
    await waitFor(() => harness.client.decisions.length === 1);
    expect(harness.client.decisions[0]?.input).toMatchObject({
      decision: "defer",
      reasonCode: "agent_defer",
      wakeOn: "mention",
      reason: "busy with release",
    });
    await harness.bridge.stop();
  });

  it("records a structured proposal instead of a public reply", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: {
        turn: 1,
        message: { content: [{ type: "text", text: "[propose_task] write the release checklist" }] },
      },
    });
    harness.emit("ses_a", { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
    await waitFor(() => harness.client.proposals.length === 1);
    expect(harness.client.proposals[0]).toMatchObject({
      groupId: "grp_a",
      input: {
        type: "propose_task",
        sourceMessageId: "msg_1",
        goal: "write the release checklist",
      },
    });
    expect(harness.client.sent).toHaveLength(0);
    await harness.bridge.stop();
  });

  it("reports an estimated token usage for each completed turn", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent());
    startTurn(harness, "ses_a", "evd_1", 1);
    harness.emit("ses_a", {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "text", text: "hello there" }] } },
    });
    harness.emit("ses_a", { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
    await waitFor(() => harness.client.usageCalls.length === 1);
    expect(harness.client.usageCalls[0]).toMatchObject({
      deliveryId: "evd_1",
      input: { estimated: true, source: "estimated" },
    });
    expect(
      (harness.client.usageCalls[0]!.input as { promptTokens: number }).promptTokens,
    ).toBeGreaterThan(0);
    await harness.bridge.stop();
  });


  it("injects bounded task context for task deliveries", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    harness.client.taskContext = {
      task: { id: "tsk_1", title: "Ship release", status: "running" },
      thread: null,
      brief: { goal: "Ship it safely", acceptance: "Checklist exists" },
      findings: [
        {
          id: "tfd_1",
          taskId: "tsk_1",
          agentId: "agt_self",
          kind: "finding",
          summary: "rollback tested",
          detail: null,
          uri: "https://example.test/rollback",
          createdAt: 1,
        },
      ],
      tokenUsage: { native: 42, estimated: 0, total: 42, limit: null },
      workspace: { id: "wks_1", name: "release" },
    };
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ taskId: "tsk_1" }));
    const text = harness.prompts[0]?.content[0]?.text ?? "";
    expect(harness.client.taskContextCalls).toEqual(["tsk_1"]);
    expect(text).toContain("Task context");
    expect(text).not.toContain("Ship it safely");
    expect(text).toContain("rollback tested");
    expect(text).toContain("https://example.test/rollback");
    expect(text).toContain('"tokenUsage": {');
    expect(text).toContain('"total": 42');
    expect(harness.injections[0]?.content[0]?.text).toContain("Current task brief");
    expect(harness.injections[0]?.content[0]?.text).toContain("Ship it safely");
    await harness.bridge.stop();
  });

  it("keeps the delivery when task context is unavailable", async () => {
    const harness = makeHarness([{ groupId: "grp_a", sessionId: "ses_a" }]);
    harness.client.failTaskContext = true;
    await harness.bridge.start();
    await waitFor(() => harness.client.connected);
    await harness.deliver(messageEvent({ taskId: "tsk_1" }));
    expect(harness.prompts[0]?.content[0]?.text).toContain("hello room");
    await harness.bridge.stop();
  });
});


describe("room background budget", () => {
  it("keeps Room rules when skill instructions are oversized", () => {
    const text = renderRoomBackground({
      agentName: "agent",
      groupTitle: "group",
      messages: Array.from({ length: 40 }, (_, index) => ({
        seq: index + 1,
        id: `msg_${index}`,
        sender: { id: "user", type: "user" as const, displayName: "owner" },
        content: "history ".repeat(20),
        createdAt: "2026-12-06T00:00:00.000Z",
      })),
      skills: [{ id: "skl_1", groupId: "grp_1", name: "Runbook", description: "ops", tags: [], version: 1, bundleHash: "h", sizeBytes: 1, updatedAt: 1 }],
      skillContents: [{ name: "Runbook", version: 1, content: "skill ".repeat(5000) }],
      omitted: 0,
    });
    expect(text.length).toBeLessThanOrEqual(12000);
    expect(text).toContain("Room rules:");
    expect(text).toContain("Reply once to the message delivered to you");
  });
});


describe("finding command parser", () => {
  it("keeps key=value text inside a summary", () => {
    expect(
      parseFindingCommand("finding", "summary=检查 config=enabled 是否正确 detail=配置项说明"),
    ).toEqual({
      kind: "finding",
      summary: "检查 config=enabled 是否正确",
      detail: "配置项说明",
      uri: null,
    });
  });

  it("supports quoted values and JSON commands", () => {
    expect(parseFindingCommand("artifact", 'summary="release checklist" uri=https://example.test?a=1')).toEqual({
      kind: "artifact",
      summary: "release checklist",
      detail: null,
      uri: "https://example.test?a=1",
    });
    expect(
      parseFindingCommand("finding", '{"summary":"line one","detail":"config=enabled","uri":null}'),
    ).toEqual({ kind: "finding", summary: "line one", detail: "config=enabled", uri: null });
  });
});
