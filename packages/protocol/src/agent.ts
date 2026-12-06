import { z } from "zod";

/**
 * Version of the Agent <-> Room protocol. Every cross-process message carries it
 * (plan §7.1); bump it only for breaking changes and document the migration.
 */
export const AGENT_PROTOCOL_VERSION = 1;

/** Purpose string bound into every signed challenge (plan §8.5). */
export const AGENT_AUTH_PURPOSE = "agent-connect";

export const AGENT_CHALLENGE_TTL_MS = 60_000;
export const AGENT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const AGENT_PRESENCE_TTL_MS = 60_000;
export const AGENT_HEARTBEAT_MS = 20_000;

/**
 * Canonical byte string signed by an Agent to prove possession of its private
 * key. It lives in the protocol package so the Server, the Agent SDK and the
 * mock agent cannot drift apart.
 */
export interface AgentChallengeFields {
  serverId: string;
  challengeId: string;
  nonce: string;
  clientNonce: string;
  agentId: string;
  keyFingerprint: string;
  expiresAt: number;
  purpose: string;
  protocolVersion: number;
}

export function buildAgentChallengeString(fields: AgentChallengeFields): string {
  return [
    "agentroom-agent-connect-v1",
    `serverId=${fields.serverId}`,
    `challengeId=${fields.challengeId}`,
    `nonce=${fields.nonce}`,
    `clientNonce=${fields.clientNonce}`,
    `agentId=${fields.agentId}`,
    `keyFingerprint=${fields.keyFingerprint}`,
    `expiresAt=${fields.expiresAt}`,
    `purpose=${fields.purpose}`,
    `protocolVersion=${fields.protocolVersion}`,
  ].join("\n");
}

/**
 * P1 adapter contract. A capability document describes what an adapter can do
 * in theory; the actual Session binding and per-delivery evidence are tracked
 * separately so an ACK can never be mistaken for a native transcript write.
 */
export const ADAPTER_DELIVERY_MODES = [
  "native_push",
  "nudge",
  "independent_session",
  "pull_only",
] as const;
export const adapterDeliveryModeSchema = z.enum(ADAPTER_DELIVERY_MODES);
export type AdapterDeliveryMode = z.infer<typeof adapterDeliveryModeSchema>;

export const DELIVERY_EVIDENCE_STATES = [
  "submitted",
  "accepted",
  "transcript_confirmed",
  "unverified",
  "failed",
] as const;
export const deliveryEvidenceSchema = z.enum(DELIVERY_EVIDENCE_STATES);
export type DeliveryEvidence = z.infer<typeof deliveryEvidenceSchema>;

export const RESPONSE_DECISIONS = ["reply", "skip", "defer"] as const;
export const responseDecisionSchema = z.enum(RESPONSE_DECISIONS);
export type ResponseDecision = z.infer<typeof responseDecisionSchema>;

export const adapterCapabilitiesSchema = z
  .object({
    attachExistingSession: z.boolean().default(false),
    createSession: z.boolean().default(false),
    sendMessage: z.boolean().default(false),
    streamEvents: z.boolean().default(false),
    readHistory: z.boolean().default(false),
    interrupt: z.boolean().default(false),
    resumeSession: z.boolean().default(false),
    deliveryModes: z.array(adapterDeliveryModeSchema).default([]),
  })
  .strict();
export type AdapterCapabilities = z.infer<typeof adapterCapabilitiesSchema>;
export type AdapterCapabilitiesInput = z.input<typeof adapterCapabilitiesSchema>;

export const EMPTY_ADAPTER_CAPABILITIES: AdapterCapabilities = {
  attachExistingSession: false,
  createSession: false,
  sendMessage: false,
  streamEvents: false,
  readHistory: false,
  interrupt: false,
  resumeSession: false,
  deliveryModes: [],
};

export const agentBindingBodySchema = z.object({
  /** Stable reference to the host-native session; never a token or private key. */
  sessionRef: z.string().trim().min(1).max(200),
  deliveryMode: adapterDeliveryModeSchema,
  /** True when the adapter created this session itself (never a native session). */
  independentSession: z.boolean().default(false),
});
export type AgentBindingBody = z.infer<typeof agentBindingBodySchema>;

export const deliveryEvidenceBodySchema = z.object({
  evidence: z.enum(["accepted", "transcript_confirmed", "unverified", "failed"]),
  detail: z.string().trim().max(500).optional(),
});
export type DeliveryEvidenceBody = z.infer<typeof deliveryEvidenceBodySchema>;

export const deferWakeOnSchema = z.enum(["next_message", "mention", "none"]);
export type DeferWakeOn = z.infer<typeof deferWakeOnSchema>;

export const agentDecisionBodySchema = z
  .object({
    decision: responseDecisionSchema,
    reasonCode: z.string().trim().min(1).max(80),
    reason: z.string().trim().max(500).optional(),
    /** Only for defer: wake on the next message, a mention, or the deadline below. */
    wakeOn: deferWakeOnSchema.optional(),
    /** Only for defer: ISO deadline; one of wakeOn/deferUntil is required. */
    wakeAfter: z.string().datetime().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.decision === "defer" && !value.wakeOn && !value.wakeAfter) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "defer requires wakeOn or wakeAfter",
      });
    }
    if (
      value.decision === "defer" &&
      (value.wakeOn === undefined || value.wakeOn === "none") &&
      !value.wakeAfter
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "defer with wakeOn=none requires wakeAfter",
      });
    }
    if (value.decision !== "defer" && (value.wakeOn || value.wakeAfter)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "wakeOn/wakeAfter are only valid for defer",
      });
    }
  });
export type AgentDecisionBody = z.infer<typeof agentDecisionBodySchema>;

export const agentChallengeRequestSchema = z.object({
  /** Fingerprint of the registered Ed25519 public key (SPKI DER, SHA-256 hex). */
  fingerprint: z.string().trim().min(16).max(128),
  /** Optional hint; identity is still derived from the key, never from this. */
  agentId: z.string().trim().max(64).optional(),
  clientNonce: z.string().trim().max(128).optional(),
});
export type AgentChallengeRequest = z.infer<typeof agentChallengeRequestSchema>;

export const agentChallengeResponseSchema = z.object({
  protocolVersion: z.number().int(),
  serverId: z.string(),
  challengeId: z.string(),
  nonce: z.string(),
  clientNonce: z.string(),
  agentId: z.string(),
  keyFingerprint: z.string(),
  expiresAt: z.string(),
  purpose: z.string(),
});
export type AgentChallengeResponse = z.infer<typeof agentChallengeResponseSchema>;

export const agentConnectRequestSchema = z.object({
  challengeId: z.string().trim().min(1).max(64),
  /** Base64 signature over buildAgentChallengeString(...). */
  signature: z.string().trim().min(16).max(2048),
  clientNonce: z.string().trim().max(128).optional(),
});
export type AgentConnectRequest = z.infer<typeof agentConnectRequestSchema>;

export const agentConnectResponseSchema = z.object({
  protocolVersion: z.number().int(),
  sessionToken: z.string(),
  expiresAt: z.string(),
  agent: z.object({
    id: z.string(),
    displayName: z.string(),
    runtime: z.string(),
    capabilities: z.array(z.string()),
    adapterCapabilities: adapterCapabilitiesSchema.optional(),
  }),
});
export type AgentConnectResponse = z.infer<typeof agentConnectResponseSchema>;

export const agentDeliveryContextSchema = z.object({
  group: z.object({ id: z.string(), title: z.string() }),
  sender: z.object({
    id: z.string(),
    type: z.enum(["user", "agent", "system"]),
    displayName: z.string(),
  }),
  thread: z.object({ id: z.string(), title: z.string(), status: z.string() }).nullable().optional(),
  task: z
    .object({
      id: z.string(),
      title: z.string(),
      status: z.string(),
      assignedAgentId: z.string().nullable(),
    })
    .nullable()
    .optional(),
  messageSeq: z.number().int().nonnegative().nullable(),
});
export type AgentDeliveryContext = z.infer<typeof agentDeliveryContextSchema>;

export const proposalTypeSchema = z.enum(["offer_help", "propose_task"]);
export type ProposalType = z.infer<typeof proposalTypeSchema>;

export const proposalComplexitySchema = z.enum(["small", "medium", "large"]);
export type ProposalComplexity = z.infer<typeof proposalComplexitySchema>;

export const proposalSuggestedAgentSchema = z.object({
  agentId: z.string().trim().min(1).max(64),
  reason: z.string().trim().max(500).optional(),
});

export const proposalCreateBodySchema = z
  .object({
    type: proposalTypeSchema,
    sourceMessageId: z.string().trim().min(1).max(64),
    title: z.string().trim().min(1).max(200).optional(),
    goal: z.string().trim().min(1).max(2_000),
    suggestedAgents: z.array(proposalSuggestedAgentSchema).max(20).optional(),
    acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
    expectedOutput: z.string().trim().max(2_000).optional(),
    estimatedComplexity: proposalComplexitySchema.optional(),
  })
  .strict();
export type ProposalCreateBody = z.infer<typeof proposalCreateBodySchema>;

export const proposalDecisionBodySchema = z
  .object({
    reason: z.string().trim().max(1_000).optional(),
    workspaceId: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type ProposalDecisionBody = z.infer<typeof proposalDecisionBodySchema>;

export const agentServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    protocolVersion: z.number().int(),
    serverId: z.string(),
    heartbeatMs: z.number().int().positive(),
    sessionExpiresAt: z.string(),
    agent: z.object({
      id: z.string(),
      displayName: z.string(),
      runtime: z.string(),
      capabilities: z.array(z.string()),
      adapterCapabilities: adapterCapabilitiesSchema.optional(),
      persona: z.string().max(4000).optional(),
    }),
    outstanding: z.number().int().nonnegative(),
    outstandingCommands: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("event.deliver"),
    protocolVersion: z.number().int(),
    deliveryId: z.string(),
    event: z.object({
      eventId: z.string(),
      eventType: z.string(),
      timestamp: z.string(),
      correlationId: z.string(),
      causationId: z.string().nullable(),
      groupId: z.string().nullable(),
      threadId: z.string().nullable(),
      taskId: z.string().nullable(),
      payload: z.record(z.string(), z.unknown()),
      context: agentDeliveryContextSchema.optional(),
      deliveryMode: adapterDeliveryModeSchema.nullable().optional(),
      evidence: deliveryEvidenceSchema.optional(),
    }),
  }),
  z.object({
    type: z.literal("command"),
    protocolVersion: z.number().int(),
    command: z.object({
      commandId: z.string(),
      type: z.literal("task.cancel"),
      taskId: z.string(),
      runId: z.string().nullable(),
      reason: z.string().nullable(),
      createdAt: z.string(),
    }),
  }),
  z.object({
    type: z.literal("command.ack.ok"),
    commandId: z.string(),
  }),
  z.object({
    type: z.literal("ack.ok"),
    deliveryIds: z.array(z.string()),
  }),
  z.object({
    type: z.literal("pong"),
    time: z.string(),
    serverId: z.string(),
  }),
  z.object({
    type: z.literal("message.sent"),
    messageId: z.string(),
    seq: z.number().int(),
    clientMessageId: z.string().nullable(),
  }),
  z.object({
    type: z.literal("event.fail.ok"),
    deliveryId: z.string(),
    status: z.enum(["pending", "failed"]),
  }),
  z.object({
    type: z.literal("error"),
    code: z.string(),
    message: z.string(),
    clientMessageId: z.string().nullable().optional(),
  }),
]);
export type AgentServerMessage = z.infer<typeof agentServerMessageSchema>;

export const agentClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("event.ack"),
    deliveryIds: z.array(z.string()).min(1).max(200),
  }),
  z.object({
    type: z.literal("event.fail"),
    deliveryId: z.string(),
    code: z.string().trim().min(1).max(100),
    message: z.string().max(2_000),
    retryable: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("command.ack"),
    commandId: z.string().trim().min(1).max(64),
  }),
  z.object({
    type: z.literal("ping"),
  }),
  z.object({
    type: z.literal("message.send"),
    groupId: z.string(),
    content: z.string().trim().min(1).max(20_000),
    threadId: z.string().nullable().optional(),
    rootMessageId: z.string().nullable().optional(),
    replyToMessageId: z.string().nullable().optional(),
    clientMessageId: z.string().trim().max(200).nullable().optional(),
  }),
  z.object({
    type: z.literal("agent.status"),
    status: z.enum(["online", "offline"]),
  }),
]);
export type AgentClientMessage = z.infer<typeof agentClientMessageSchema>;

/** Token accounting reported by an adapter for one delivery. */
export const deliveryUsageBodySchema = z.object({
  promptTokens: z.number().int().nonnegative().max(100_000_000),
  completionTokens: z.number().int().nonnegative().max(100_000_000),
  totalTokens: z.number().int().nonnegative().max(200_000_000).optional(),
  cachedTokens: z.number().int().nonnegative().max(100_000_000).optional(),
  estimated: z.boolean(),
  source: z.enum(["native_usage", "estimated"]),
  model: z.string().trim().min(1).max(100).optional(),
});
export type DeliveryUsageBody = z.infer<typeof deliveryUsageBodySchema>;
