import { and, desc, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { agentDecisions, agents, groupMembers, messages, type GroupRow } from "@room/database";
import type { EventRow, MessageRow } from "@room/database";
import type { RoomContext, RoomDb } from "./context.js";
import { RateLimitError } from "./errors.js";
import { appendEvent } from "./events.js";
import { liveSessionAgentIds } from "./agentAuth.js";
import { rootUsageTotal } from "./usage.js";

/**
 * AI participation engine (plan §5.5, §9). It only decides *who may receive*
 * a message; the receiving Agent still chooses to reply or skip.
 */
export interface ParticipationDecision {
  agentIds: string[];
  /** Diagnostic reason, never exposed as a public chat message. */
  reason:
    | "delivered"
    | "thread_message"
    | "system_sender"
    | "mode_disabled"
    | "agent_messages_disallowed"
    | "hop_limit"
    | "reply_budget"
    | "token_budget"
    | "no_online_agents"
    | "no_mentions";
}

/** Top-level messages are their own root; replies point at the original root. */
export function rootMessageIdOf(message: Pick<MessageRow, "id" | "rootMessageId">): string {
  return message.rootMessageId ?? message.id;
}

export function countAgentRepliesForRoot(db: RoomDb, rootMessageId: string): number {
  const row = db
    .select({ value: sql<number>`count(*)` })
    .from(messages)
    .where(
      and(
        eq(messages.rootMessageId, rootMessageId),
        eq(messages.senderType, "agent"),
        isNull(messages.deletedAt),
      ),
    )
    .get();
  return Number(row?.value ?? 0);
}

/**
 * Group-scoped Agent reply rate (M4 review 3): `maxAgentMessagesPerMinute` is a
 * per-(agent, group) limit. User and system messages never count.
 */
export function countRecentAgentMessages(
  db: RoomDb,
  input: { groupId: string; agentId: string; since: number },
): number {
  const row = db
    .select({ value: sql<number>`count(*)` })
    .from(messages)
    .where(
      and(
        eq(messages.groupId, input.groupId),
        eq(messages.senderType, "agent"),
        eq(messages.senderId, input.agentId),
        sql`${messages.createdAt} > ${input.since}`,
        isNull(messages.deletedAt),
      ),
    )
    .get();
  return Number(row?.value ?? 0);
}

/** Per-(Agent, Group) reply rate (plan §9.2 table). */
export function assertAgentRateLimit(
  db: RoomDb,
  input: { groupId: string; agentId: string; limitPerMinute: number; now: number },
): void {
  const recent = countRecentAgentMessages(db, {
    groupId: input.groupId,
    agentId: input.agentId,
    since: input.now - 60_000,
  });
  if (recent >= input.limitPerMinute) {
    throw new RateLimitError(
      `agent ${input.agentId} exceeded ${input.limitPerMinute} messages per minute in group ${input.groupId}; wait before replying again`,
    );
  }
}

export function mentions(content: string, displayName: string): boolean {
  const escaped = displayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])@${escaped}(?![\\p{L}\\p{N}_])`, "iu").test(content);
}

export function decideParticipation(
  ctx: RoomContext,
  db: RoomDb,
  input: { group: GroupRow; message: MessageRow; presenceTtlMs: number },
): ParticipationDecision {
  const { group, message } = input;
  const none = (reason: ParticipationDecision["reason"]): ParticipationDecision => ({
    agentIds: [],
    reason,
  });

  if (message.threadId !== null) return none("thread_message");
  if (message.senderType === "system") return none("system_sender");
  if (group.participationMode === "disabled") return none("mode_disabled");
  if (message.senderType === "agent" && !group.allowAgentMessages) {
    return none("agent_messages_disallowed");
  }
  if (message.hop >= group.maxHops) return none("hop_limit");

  const rootId = rootMessageIdOf(message);
  if (group.maxTokensPerRoot != null && rootUsageTotal(db, rootId) >= group.maxTokensPerRoot) {
    return none("token_budget");
  }
  // The root budget counts agent replies, but once it is exhausted any further
  // fan-out under this root would be rejected later; stop it here instead.
  if (countAgentRepliesForRoot(db, rootId) >= group.maxRepliesPerRoot) {
    return none("reply_budget");
  }

  const online = liveSessionAgentIds(ctx, input.presenceTtlMs);
  const members = db
    .select({ id: agents.id, displayName: agents.displayName, status: agents.status })
    .from(groupMembers)
    .innerJoin(agents, eq(groupMembers.memberId, agents.id))
    .where(and(eq(groupMembers.groupId, group.id), eq(groupMembers.memberType, "agent")))
    .all();

  let candidates = members.filter(
    (agent) => agent.status !== "disabled" && online.has(agent.id) && agent.id !== message.senderId,
  );
  if (candidates.length === 0) return none("no_online_agents");

  // An explicit @agent mention narrows this message to the mentioned agents,
  // even in "all" mode: a message addressed to A must not trigger B.
  const mentioned = members.filter(
    (agent) => agent.status !== "disabled" && mentions(message.content, agent.displayName),
  );
  if (mentioned.length > 0) {
    const allowed = new Set(mentioned.map((agent) => agent.id));
    candidates = candidates.filter((agent) => allowed.has(agent.id));
    if (candidates.length === 0) return none("no_mentions");
  } else if (group.participationMode === "mention") {
    return none("no_mentions");
  }

  return { agentIds: candidates.map((agent) => agent.id), reason: "delivered" };
}

/**
 * Internal diagnostic for a stopped participation chain (plan §9.2). It is an
 * event, never a public message, and it creates no Agent delivery. Payloads
 * deliberately omit message content and any credentials.
 */
export function recordParticipationStop(
  db: RoomDb,
  input: {
    groupId: string;
    message: Pick<MessageRow, "id" | "rootMessageId" | "senderType" | "senderId">;
    reason: string;
    agentId?: string | null;
    createdAt: number;
  },
): EventRow {
  return appendEvent(db, {
    type: "participation.stopped",
    actor: { type: "system", id: "participation-engine" },
    groupId: input.groupId,
    payload: {
      reason: input.reason,
      rootMessageId: rootMessageIdOf(input.message),
      senderType: input.message.senderType,
      senderId: input.message.senderId,
      agentId: input.agentId ?? null,
    },
    createdAt: input.createdAt,
  });
}

/** Reason attached to a rejected Agent send, used for the diagnostic event. */
export function withParticipationReason<T extends Error>(error: T, reason: string): T {
  (error as T & { participationReason?: string }).participationReason = reason;
  return error;
}

export function participationReasonOf(error: unknown): string | null {
  if (error instanceof RateLimitError) return "rate_limit";
  const reason = (error as { participationReason?: unknown } | null)?.participationReason;
  return typeof reason === "string" ? reason : null;
}

/**
 * Deterministic prefilter for a deferred agent. A defer decision is scoped to
 * the Group; next_message/mention wake it immediately, defer_until bounds it.
 * Consuming a defer is recorded so it cannot retrigger forever.
 */
export function isAgentDeferred(
  db: RoomDb,
  input: {
    agentId: string;
    displayName: string;
    groupId: string;
    message: MessageRow;
    content: string;
    now: number;
  },
): boolean {
  const active = db
    .select()
    .from(agentDecisions)
    .where(
      and(
        eq(agentDecisions.agentId, input.agentId),
        eq(agentDecisions.groupId, input.groupId),
        eq(agentDecisions.decision, "defer"),
        isNull(agentDecisions.consumedAt),
        isNull(agentDecisions.expiredAt),
      ),
    )
    .orderBy(desc(agentDecisions.createdAt))
    .get();
  if (!active) return false;
  const wokenByMention = active.wakeOn === "mention" && mentions(input.content, input.displayName);
  const wokenByNext = active.wakeOn === "next_message";
  const wokenByDeadline = active.wakeAfter !== null && input.now >= active.wakeAfter;
  if (wokenByMention || wokenByNext || wokenByDeadline) {
    db.update(agentDecisions)
      .set({ consumedAt: input.now })
      .where(and(eq(agentDecisions.id, active.id), isNull(agentDecisions.consumedAt)))
      .run();
    return false;
  }
  return true;
}

/** Mark deadline-bounded defers that can no longer wake as expired. */
export function expireDeferredDecisions(db: RoomDb, now: number): number {
  return db
    .update(agentDecisions)
    .set({ expiredAt: now })
    .where(
      and(
        eq(agentDecisions.decision, "defer"),
        isNull(agentDecisions.consumedAt),
        isNull(agentDecisions.expiredAt),
        isNotNull(agentDecisions.wakeAfter),
        lte(agentDecisions.wakeAfter, now),
      ),
    )
    .run().changes;
}
