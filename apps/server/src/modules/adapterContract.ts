import { and, asc, eq, isNull, ne } from "drizzle-orm";
import {
  agentBindings,
  agentDecisions,
  agentDeliveries,
  messages,
  type AgentBindingRow,
  type AgentDecisionRow,
} from "@room/database";
import {
  EMPTY_ADAPTER_CAPABILITIES,
  adapterCapabilitiesSchema,
  adapterDeliveryModeSchema,
  type AdapterCapabilities,
  type AdapterDeliveryMode,
  type AgentBindingBody,
  type AgentDecisionBody,
  type DeliveryEvidenceBody,
  newId,
} from "@room/protocol";
import type { RoomContext, RoomDb } from "./context.js";
import { appendEvent } from "./events.js";
import { ConflictError, NotFoundError, ValidationError } from "./errors.js";
import { requireAgent, requireGroupManager, requireGroupMember } from "./permissions.js";

export function parseAdapterCapabilities(value: string | null | undefined): AdapterCapabilities {
  if (!value) return EMPTY_ADAPTER_CAPABILITIES;
  try {
    const parsed = adapterCapabilitiesSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : EMPTY_ADAPTER_CAPABILITIES;
  } catch {
    return EMPTY_ADAPTER_CAPABILITIES;
  }
}

/** An empty document predates P1; keep it usable but never treat it as verified. */
function isLegacyCapabilities(value: AdapterCapabilities): boolean {
  return (
    !value.attachExistingSession &&
    !value.createSession &&
    !value.sendMessage &&
    !value.streamEvents &&
    !value.readHistory &&
    !value.interrupt &&
    !value.resumeSession &&
    value.deliveryModes.length === 0
  );
}

export function getAgentBinding(
  db: RoomDb,
  agentId: string,
  groupId: string,
): AgentBindingRow | undefined {
  return db
    .select()
    .from(agentBindings)
    .where(and(eq(agentBindings.agentId, agentId), eq(agentBindings.groupId, groupId)))
    .get();
}

export function listAgentBindings(ctx: RoomContext, agentId: string): AgentBindingRow[] {
  requireAgent(ctx.db, agentId);
  return ctx.db
    .select()
    .from(agentBindings)
    .where(eq(agentBindings.agentId, agentId))
    .orderBy(asc(agentBindings.groupId))
    .all();
}

/**
 * Record the binding an adapter actually resolved. The adapter cannot upgrade a
 * declared mode by reporting it: native/nudge modes require the capability
 * document, and an independent session can never be reported as native.
 */
export function upsertAgentBinding(
  ctx: RoomContext,
  input: { agentId: string; groupId: string; binding: AgentBindingBody },
): AgentBindingRow {
  const agent = requireAgent(ctx.db, input.agentId);
  requireGroupMember(ctx.db, input.groupId, { type: "agent", id: input.agentId });
  const mode = adapterDeliveryModeSchema.parse(input.binding.deliveryMode);
  const sessionRef = input.binding.sessionRef.trim();
  if (input.binding.independentSession && mode !== "independent_session") {
    throw new ValidationError("independentSession requires deliveryMode independent_session");
  }
  if (mode === "independent_session" && !input.binding.independentSession) {
    throw new ValidationError("deliveryMode independent_session requires independentSession=true");
  }
  const capabilities = parseAdapterCapabilities(agent.adapterCapabilities);
  const legacy = isLegacyCapabilities(capabilities);
  if (!legacy) {
    if (mode === "native_push" || mode === "nudge") {
      const supported =
        capabilities.attachExistingSession && capabilities.deliveryModes.includes(mode);
      if (!supported) {
        throw new ValidationError(`agent capability document does not allow ${mode}`);
      }
    }
    if (mode === "independent_session" && !capabilities.createSession) {
      throw new ValidationError("agent capability document does not allow creating a session");
    }
  }

  const sameSession = ctx.db
    .select()
    .from(agentBindings)
    .where(and(eq(agentBindings.agentId, input.agentId), eq(agentBindings.sessionRef, sessionRef)))
    .get();
  if (sameSession && sameSession.groupId !== input.groupId) {
    throw new ConflictError("one native session cannot be bound to multiple groups");
  }

  const now = ctx.now();
  const existing = getAgentBinding(ctx.db, input.agentId, input.groupId);
  const id = existing?.id ?? newId("bnd");
  ctx.db
    .insert(agentBindings)
    .values({
      id,
      agentId: input.agentId,
      groupId: input.groupId,
      sessionRef,
      deliveryMode: mode,
      independentSession: input.binding.independentSession,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [agentBindings.agentId, agentBindings.groupId],
      set: {
        sessionRef,
        deliveryMode: mode,
        independentSession: input.binding.independentSession,
        updatedAt: now,
      },
    })
    .run();
  const binding = getAgentBinding(ctx.db, input.agentId, input.groupId)!;
  appendEvent(ctx.db, {
    type: "agent.binding_updated",
    actor: { type: "agent", id: input.agentId },
    groupId: input.groupId,
    payload: {
      agentId: input.agentId,
      sessionRef,
      deliveryMode: mode,
      independentSession: input.binding.independentSession,
    },
    createdAt: now,
  });
  return binding;
}

export function deleteAgentBinding(
  ctx: RoomContext,
  input: { agentId: string; groupId: string },
): void {
  requireAgent(ctx.db, input.agentId);
  requireGroupMember(ctx.db, input.groupId, { type: "agent", id: input.agentId });
  ctx.db
    .delete(agentBindings)
    .where(and(eq(agentBindings.agentId, input.agentId), eq(agentBindings.groupId, input.groupId)))
    .run();
}

const EVIDENCE_ORDER: Record<string, number> = {
  submitted: 0,
  accepted: 1,
  transcript_confirmed: 2,
  unverified: 1,
  failed: 3,
};

export interface DeliveryEvidenceView {
  deliveryId: string;
  evidence: string;
  deliveryMode: AdapterDeliveryMode | null;
  evidenceAt: string | null;
}

/** Update per-delivery evidence without conflating it with the ACK status. */
export function updateDeliveryEvidence(
  ctx: RoomContext,
  input: { agentId: string; deliveryId: string; body: DeliveryEvidenceBody },
): DeliveryEvidenceView {
  const delivery = ctx.db
    .select()
    .from(agentDeliveries)
    .where(eq(agentDeliveries.id, input.deliveryId))
    .get();
  if (!delivery || delivery.agentId !== input.agentId) {
    throw new NotFoundError(`delivery ${input.deliveryId} not found`);
  }
  const next = input.body.evidence;
  if (next === "transcript_confirmed") {
    if (delivery.deliveryMode !== "native_push") {
      throw new ConflictError("transcript_confirmed requires a native_push binding");
    }
  }
  if (
    delivery.evidence === "transcript_confirmed" &&
    next !== "transcript_confirmed" &&
    // `failed` outranks every other evidence: a turn that ends without a reply
    // (blocked, error) must be able to override an earlier transcript claim.
    next !== "failed"
  ) {
    throw new ConflictError("transcript_confirmed is terminal");
  }
  if (EVIDENCE_ORDER[next] < EVIDENCE_ORDER[delivery.evidence]) {
    throw new ConflictError(`cannot move delivery evidence from ${delivery.evidence} to ${next}`);
  }
  const now = ctx.now();
  ctx.db
    .update(agentDeliveries)
    .set({ evidence: next, evidenceAt: now, lastError: input.body.detail ?? delivery.lastError })
    .where(eq(agentDeliveries.id, delivery.id))
    .run();
  return {
    deliveryId: delivery.id,
    evidence: next,
    deliveryMode: delivery.deliveryMode,
    evidenceAt: new Date(now).toISOString(),
  };
}

export function recordAgentDecision(
  ctx: RoomContext,
  input: { agentId: string; groupId: string; messageId: string; body: AgentDecisionBody },
): AgentDecisionRow {
  requireAgent(ctx.db, input.agentId);
  requireGroupMember(ctx.db, input.groupId, { type: "agent", id: input.agentId });
  const message = ctx.db
    .select()
    .from(messages)
    .where(and(eq(messages.id, input.messageId), eq(messages.groupId, input.groupId)))
    .get();
  if (!message || message.deletedAt !== null) {
    throw new NotFoundError(`message ${input.messageId} not found in group ${input.groupId}`);
  }
  const wakeAfter = input.body.wakeAfter ? Date.parse(input.body.wakeAfter) : null;
  if (input.body.decision === "defer") {
    if (!input.body.wakeOn && wakeAfter === null) {
      throw new ValidationError("defer requires wakeOn or wakeAfter");
    }
    if ((input.body.wakeOn === undefined || input.body.wakeOn === "none") && wakeAfter === null) {
      throw new ValidationError("defer with wakeOn=none requires wakeAfter");
    }
    if (wakeAfter !== null && wakeAfter <= ctx.now()) {
      throw new ValidationError("defer wakeAfter must be in the future");
    }
  } else if (input.body.wakeOn || wakeAfter !== null) {
    throw new ValidationError("wakeOn/wakeAfter are only valid for defer");
  }
  const existing = ctx.db
    .select()
    .from(agentDecisions)
    .where(
      and(eq(agentDecisions.agentId, input.agentId), eq(agentDecisions.messageId, input.messageId)),
    )
    .get();
  if (existing) {
    const reason = input.body.reason?.trim() || null;
    if (
      existing.decision === input.body.decision &&
      existing.reasonCode === input.body.reasonCode &&
      existing.reason === reason &&
      existing.wakeOn === (input.body.wakeOn ?? null) &&
      existing.wakeAfter === wakeAfter
    ) {
      return existing;
    }
    throw new ConflictError("a decision already exists for this message with a different payload");
  }
  const now = ctx.now();
  const id = newId("dec");
  ctx.db
    .insert(agentDecisions)
    .values({
      id,
      agentId: input.agentId,
      groupId: input.groupId,
      messageId: input.messageId,
      rootMessageId: message.rootMessageId ?? message.id,
      decision: input.body.decision,
      reasonCode: input.body.reasonCode,
      reason: input.body.reason?.trim() || null,
      wakeOn: input.body.wakeOn ?? null,
      wakeAfter,
      createdAt: now,
    })
    .run();
  // A newer decision supersedes any older unconsumed defer for this Agent and
  // Group, otherwise an expired/consumed newer defer could resurface an old one.
  ctx.db
    .update(agentDecisions)
    .set({ expiredAt: now })
    .where(
      and(
        eq(agentDecisions.agentId, input.agentId),
        eq(agentDecisions.groupId, input.groupId),
        eq(agentDecisions.decision, "defer"),
        isNull(agentDecisions.consumedAt),
        isNull(agentDecisions.expiredAt),
        ne(agentDecisions.id, id),
      ),
    )
    .run();
  appendEvent(ctx.db, {
    type: "message.decision",
    actor: { type: "agent", id: input.agentId },
    groupId: input.groupId,
    payload: {
      messageId: input.messageId,
      agentId: input.agentId,
      decision: input.body.decision,
      reasonCode: input.body.reasonCode,
      wakeOn: input.body.wakeOn ?? null,
      wakeAfter: wakeAfter === null ? null : new Date(wakeAfter).toISOString(),
    },
    createdAt: now,
  });
  return ctx.db.select().from(agentDecisions).where(eq(agentDecisions.id, id)).get()!;
}

export function listGroupDecisions(
  ctx: RoomContext,
  input: { groupId: string; actorUserId: string; limit?: number },
): AgentDecisionRow[] {
  requireGroupManager(ctx.db, input.groupId, { type: "user", id: input.actorUserId });
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 200);
  return ctx.db
    .select()
    .from(agentDecisions)
    .where(eq(agentDecisions.groupId, input.groupId))
    .orderBy(asc(agentDecisions.createdAt))
    .limit(limit)
    .all();
}

export function listAgentDecisions(
  ctx: RoomContext,
  input: { agentId: string; groupId: string; limit?: number },
): AgentDecisionRow[] {
  requireAgent(ctx.db, input.agentId);
  requireGroupMember(ctx.db, input.groupId, { type: "agent", id: input.agentId });
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 200);
  return ctx.db
    .select()
    .from(agentDecisions)
    .where(
      and(eq(agentDecisions.agentId, input.agentId), eq(agentDecisions.groupId, input.groupId)),
    )
    .orderBy(asc(agentDecisions.createdAt))
    .limit(limit)
    .all();
}

export interface DecisionStats {
  total: number;
  byDecision: { reply: number; skip: number; defer: number };
  byReasonCode: { reasonCode: string; count: number }[];
  activeDefer: number;
  expired: number;
}

/** Aggregate decision counts for Web diagnostics; skip is never a public message. */
export function decisionStats(
  ctx: RoomContext,
  input: { groupId: string; actorUserId: string },
): DecisionStats {
  requireGroupManager(ctx.db, input.groupId, { type: "user", id: input.actorUserId });
  const rows = ctx.db
    .select()
    .from(agentDecisions)
    .where(eq(agentDecisions.groupId, input.groupId))
    .all();
  const byDecision = { reply: 0, skip: 0, defer: 0 };
  const reasons = new Map<string, number>();
  let activeDefer = 0;
  let expired = 0;
  for (const row of rows) {
    byDecision[row.decision] += 1;
    reasons.set(row.reasonCode, (reasons.get(row.reasonCode) ?? 0) + 1);
    if (row.expiredAt !== null) expired += 1;
    if (row.decision === "defer" && row.consumedAt === null && row.expiredAt === null) {
      activeDefer += 1;
    }
  }
  return {
    total: rows.length,
    byDecision,
    byReasonCode: [...reasons.entries()]
      .map(([reasonCode, count]) => ({ reasonCode, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20),
    activeDefer,
    expired,
  };
}
