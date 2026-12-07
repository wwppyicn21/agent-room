import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import {
  agentDeliveries,
  type AgentDeliveryRow,
  agents,
  type EventRow,
  events,
  groupMembers,
  threads,
} from "@room/database";
import { newId, type AdapterDeliveryMode } from "@room/protocol";
import { type EventType, eventPayloadSchema } from "@room/protocol";
import type { RoomContext, RoomDb } from "./context.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors.js";
import {
  isGroupMember,
  requireAgent,
  requireGroupManager,
  requireGroupMember,
} from "./permissions.js";
import type { Actor } from "./permissions.js";
import { recordAudit } from "./audit.js";

export type SystemActor = { readonly type: "system"; readonly id: string };
export type EventActor = Actor | SystemActor;

export interface AppendEventInput {
  type: EventType;
  actor: EventActor;
  groupId?: string | null;
  threadId?: string | null;
  taskId?: string | null;
  payload?: Record<string, unknown>;
  createdAt: number;
  id?: string;
}

/**
 * Append an event inside the caller's transaction. The `events` row, the
 * business change and the delivery rows commit or roll back together (plan
 * §6.3, transactional outbox).
 */
export function appendEvent(db: RoomDb, input: AppendEventInput): EventRow {
  const payload = eventPayloadSchema.parse(input.payload ?? {});
  const id = input.id ?? newId("evt");
  const actorType = input.actor.type;
  const actorId = input.actor.id;
  db.insert(events)
    .values({
      id,
      type: input.type,
      groupId: input.groupId ?? null,
      threadId: input.threadId ?? null,
      taskId: input.taskId ?? null,
      actorType,
      actorId,
      payload: JSON.stringify(payload),
      createdAt: input.createdAt,
    })
    .run();
  return db.select().from(events).where(eq(events.id, id)).get()!;
}

export function enqueueDelivery(
  db: RoomDb,
  input: {
    agentId: string;
    eventId: string;
    createdAt: number;
    deliveryMode?: AdapterDeliveryMode | null;
  },
): AgentDeliveryRow {
  const id = newId("evd");
  db.insert(agentDeliveries)
    .values({
      id,
      agentId: input.agentId,
      eventId: input.eventId,
      status: "pending",
      attempts: 0,
      deliveryMode: input.deliveryMode ?? null,
      createdAt: input.createdAt,
    })
    .onConflictDoNothing()
    .run();
  return db
    .select()
    .from(agentDeliveries)
    .where(
      and(eq(agentDeliveries.agentId, input.agentId), eq(agentDeliveries.eventId, input.eventId)),
    )
    .get()!;
}

/** Fan a committed event out to every agent member of the group, except the sender. */
export function enqueueGroupAgentDeliveries(
  db: RoomDb,
  input: { groupId: string; eventId: string; createdAt: number; excludeAgentId?: string | null },
): number {
  const members = db
    .select({ memberId: groupMembers.memberId })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, input.groupId), eq(groupMembers.memberType, "agent")))
    .all();
  let count = 0;
  for (const member of members) {
    if (input.excludeAgentId && member.memberId === input.excludeAgentId) continue;
    enqueueDelivery(db, {
      agentId: member.memberId,
      eventId: input.eventId,
      createdAt: input.createdAt,
    });
    count += 1;
  }
  return count;
}

export function listPendingDeliveries(
  ctx: RoomContext,
  input: { agentId: string; limit?: number },
): AgentDeliveryRow[] {
  requireAgent(ctx.db, input.agentId);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  return ctx.db
    .select()
    .from(agentDeliveries)
    .where(and(eq(agentDeliveries.agentId, input.agentId), eq(agentDeliveries.status, "pending")))
    .orderBy(asc(agentDeliveries.createdAt), asc(agentDeliveries.id))
    .limit(limit)
    .all();
}

/**
 * Pending plus delivered-but-not-yet-acked rows. A delivered row whose agent
 * disconnected before acking stays recoverable instead of silently dropping.
 */
/** Server-managed delivery lease; a delivered-but-unacked event is retried after it. */
export const DELIVERY_LEASE_MS = 30_000;
/** Hard cap so a permanently stuck Agent cannot occupy the delivery window forever. */
export const MAX_DELIVERY_ATTEMPTS = 10;

export const DELIVERY_REVOKED_ERROR = "group membership revoked";

function revokeDelivery(db: RoomDb, deliveryId: string): void {
  db.update(agentDeliveries)
    .set({ status: "failed", lastError: DELIVERY_REVOKED_ERROR })
    .where(
      and(
        eq(agentDeliveries.id, deliveryId),
        inArray(agentDeliveries.status, ["pending", "delivered"]),
      ),
    )
    .run();
}

/**
 * Revokes every pending/delivered-but-unacked delivery for one Agent in one
 * Group. Membership removal calls this inside its transaction; the delivery
 * loop still re-checks authorization before every send as a second boundary.
 */
export function revokeGroupAgentDeliveries(
  db: RoomDb,
  input: { agentId: string; groupId: string },
): number {
  const rows = db
    .select({ id: agentDeliveries.id })
    .from(agentDeliveries)
    .innerJoin(events, eq(events.id, agentDeliveries.eventId))
    .where(
      and(
        eq(agentDeliveries.agentId, input.agentId),
        eq(events.groupId, input.groupId),
        inArray(agentDeliveries.status, ["pending", "delivered"]),
      ),
    )
    .all();
  if (rows.length === 0) return 0;
  db.update(agentDeliveries)
    .set({ status: "failed", lastError: DELIVERY_REVOKED_ERROR })
    .where(
      inArray(
        agentDeliveries.id,
        rows.map((row) => row.id),
      ),
    )
    .run();
  return rows.length;
}

function deliveryGroupId(ctx: RoomContext, eventId: string): string | null {
  const event = ctx.db
    .select({ groupId: events.groupId })
    .from(events)
    .where(eq(events.id, eventId))
    .get();
  return event?.groupId ?? null;
}

function assertDeliveryGroupAccess(
  ctx: RoomContext,
  delivery: AgentDeliveryRow,
  agentId: string,
): void {
  const groupId = deliveryGroupId(ctx, delivery.eventId);
  if (groupId && !isGroupMember(ctx.db, groupId, "agent", agentId)) {
    revokeDelivery(ctx.db, delivery.id);
    throw new ForbiddenError(
      `delivery ${delivery.id} is no longer authorized: ${DELIVERY_REVOKED_ERROR}`,
    );
  }
}

export function listOutstandingDeliveries(
  ctx: RoomContext,
  input: {
    agentId: string;
    limit?: number;
    leaseMs?: number;
    now?: number;
    /** Re-send every delivered-but-unacked row (used on reconnect). */
    includeUnacked?: boolean;
  },
): AgentDeliveryRow[] {
  requireAgent(ctx.db, input.agentId);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const now = input.now ?? ctx.now();
  const leaseCutoff = now - (input.leaseMs ?? DELIVERY_LEASE_MS);
  const rows = ctx.db
    .select({ delivery: agentDeliveries, groupId: events.groupId, memberId: groupMembers.memberId })
    .from(agentDeliveries)
    .leftJoin(events, eq(agentDeliveries.eventId, events.id))
    .leftJoin(
      groupMembers,
      and(
        eq(groupMembers.groupId, events.groupId),
        eq(groupMembers.memberType, "agent"),
        eq(groupMembers.memberId, input.agentId),
      ),
    )
    .where(
      and(
        eq(agentDeliveries.agentId, input.agentId),
        or(
          eq(agentDeliveries.status, "pending"),
          input.includeUnacked
            ? eq(agentDeliveries.status, "delivered")
            : and(
                eq(agentDeliveries.status, "delivered"),
                or(
                  isNull(agentDeliveries.deliveredAt),
                  lte(agentDeliveries.deliveredAt, leaseCutoff),
                ),
              ),
        ),
      ),
    )
    .orderBy(asc(agentDeliveries.createdAt), asc(agentDeliveries.id))
    .limit(limit)
    .all();
  const authorized: AgentDeliveryRow[] = [];
  for (const row of rows) {
    if (row.groupId && !row.memberId) {
      revokeDelivery(ctx.db, row.delivery.id);
      continue;
    }
    authorized.push(row.delivery);
    if (authorized.length >= limit) break;
  }
  return authorized;
}

function getDeliveryForAgent(
  ctx: RoomContext,
  deliveryId: string,
  agentId: string,
): AgentDeliveryRow {
  requireAgent(ctx.db, agentId);
  const delivery = ctx.db
    .select()
    .from(agentDeliveries)
    .where(and(eq(agentDeliveries.id, deliveryId), eq(agentDeliveries.agentId, agentId)))
    .get();
  if (!delivery) throw new NotFoundError(`delivery ${deliveryId} not found`);
  return delivery;
}

/** pending -> delivered. Every attempt increments `attempts`. */
export interface GroupDeliveryItem {
  delivery: AgentDeliveryRow;
  agentDisplayName: string;
  eventType: string;
}

export interface ListGroupDeliveriesInput {
  groupId: string;
  viewer: Actor;
  status?: AgentDeliveryRow["status"];
  agentId?: string;
  limit?: number;
  cursor?: string;
}

/** Manager-only delivery diagnostics for one Group (M8 Delivery Diagnostics). */
export function listGroupDeliveries(
  ctx: RoomContext,
  input: ListGroupDeliveriesInput,
): { items: GroupDeliveryItem[]; nextCursor: string | null } {
  requireGroupManager(ctx.db, input.groupId, input.viewer);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const conditions = [eq(events.groupId, input.groupId)];
  if (input.status) conditions.push(eq(agentDeliveries.status, input.status));
  if (input.agentId) conditions.push(eq(agentDeliveries.agentId, input.agentId));
  if (input.cursor) {
    const cursor = ctx.db
      .select({ delivery: agentDeliveries })
      .from(agentDeliveries)
      .innerJoin(events, eq(events.id, agentDeliveries.eventId))
      .where(and(eq(agentDeliveries.id, input.cursor), eq(events.groupId, input.groupId)))
      .get();
    if (!cursor) {
      throw new ValidationError(`delivery cursor ${input.cursor} does not belong to this group`);
    }
    conditions.push(
      or(
        lt(agentDeliveries.createdAt, cursor.delivery.createdAt),
        and(
          eq(agentDeliveries.createdAt, cursor.delivery.createdAt),
          lt(agentDeliveries.id, cursor.delivery.id),
        ),
      )!,
    );
  }
  const rows = ctx.db
    .select({
      delivery: agentDeliveries,
      agentDisplayName: agents.displayName,
      eventType: events.type,
    })
    .from(agentDeliveries)
    .innerJoin(events, eq(events.id, agentDeliveries.eventId))
    .innerJoin(agents, eq(agents.id, agentDeliveries.agentId))
    .where(and(...conditions))
    .orderBy(desc(agentDeliveries.createdAt), desc(agentDeliveries.id))
    .limit(limit)
    .all();
  const last = rows.at(-1);
  return {
    items: rows,
    nextCursor: rows.length === limit && last ? last.delivery.id : null,
  };
}

export function groupDeliveryStats(
  ctx: RoomContext,
  input: { groupId: string; viewer: Actor },
): {
  statuses: Record<AgentDeliveryRow["status"], number>;
  oldestPendingAt: number | null;
} {
  requireGroupManager(ctx.db, input.groupId, input.viewer);
  const counts = ctx.db
    .select({ status: agentDeliveries.status, count: sql<number>`count(*)` })
    .from(agentDeliveries)
    .innerJoin(events, eq(events.id, agentDeliveries.eventId))
    .where(eq(events.groupId, input.groupId))
    .groupBy(agentDeliveries.status)
    .all();
  const statuses: Record<AgentDeliveryRow["status"], number> = {
    pending: 0,
    delivered: 0,
    acked: 0,
    failed: 0,
  };
  for (const row of counts) statuses[row.status] = Number(row.count);
  const oldest = ctx.db
    .select({ createdAt: agentDeliveries.createdAt })
    .from(agentDeliveries)
    .innerJoin(events, eq(events.id, agentDeliveries.eventId))
    .where(and(eq(events.groupId, input.groupId), eq(agentDeliveries.status, "pending")))
    .orderBy(asc(agentDeliveries.createdAt))
    .limit(1)
    .get();
  return { statuses, oldestPendingAt: oldest?.createdAt ?? null };
}

export function markDeliveryDelivered(
  ctx: RoomContext,
  input: { deliveryId: string; agentId: string; now?: number },
): AgentDeliveryRow {
  const delivery = getDeliveryForAgent(ctx, input.deliveryId, input.agentId);
  assertDeliveryGroupAccess(ctx, delivery, input.agentId);
  if (delivery.status !== "pending") {
    throw new ConflictError(
      `delivery ${delivery.id} is ${delivery.status}; only pending deliveries can be delivered`,
    );
  }
  const now = input.now ?? ctx.now();
  ctx.db
    .update(agentDeliveries)
    .set({
      status: "delivered",
      attempts: delivery.attempts + 1,
      deliveredAt: now,
      lastError: null,
    })
    .where(eq(agentDeliveries.id, delivery.id))
    .run();
  return { ...delivery, status: "delivered", attempts: delivery.attempts + 1, deliveredAt: now };
}

/** delivered -> acked. Acking an already acked delivery is idempotent. */
/** Re-send a delivered but still unacked event after its lease expired. */
export function redeliverDelivery(
  ctx: RoomContext,
  input: { deliveryId: string; agentId: string; now?: number },
): AgentDeliveryRow {
  const delivery = getDeliveryForAgent(ctx, input.deliveryId, input.agentId);
  assertDeliveryGroupAccess(ctx, delivery, input.agentId);
  if (delivery.status !== "delivered") {
    throw new ConflictError(
      `delivery ${delivery.id} is ${delivery.status}; only leased deliveries can be retried`,
    );
  }
  const now = input.now ?? ctx.now();
  ctx.db
    .update(agentDeliveries)
    .set({ attempts: delivery.attempts + 1, deliveredAt: now, lastError: null })
    .where(eq(agentDeliveries.id, delivery.id))
    .run();
  return { ...delivery, attempts: delivery.attempts + 1, deliveredAt: now, lastError: null };
}

export function ackDelivery(
  ctx: RoomContext,
  input: { deliveryId: string; agentId: string; now?: number },
): AgentDeliveryRow {
  const delivery = getDeliveryForAgent(ctx, input.deliveryId, input.agentId);
  if (delivery.status === "acked") return delivery;
  if (delivery.status !== "delivered") {
    throw new ConflictError(
      `delivery ${delivery.id} is ${delivery.status}; only delivered deliveries can be acked`,
    );
  }
  const now = input.now ?? ctx.now();
  ctx.db
    .update(agentDeliveries)
    .set({ status: "acked", ackedAt: now })
    .where(eq(agentDeliveries.id, delivery.id))
    .run();
  return { ...delivery, status: "acked", ackedAt: now };
}

/** pending|delivered -> failed. Failing an already failed delivery is idempotent. */
export function failDelivery(
  ctx: RoomContext,
  input: { deliveryId: string; agentId: string; error?: string | null; now?: number },
): AgentDeliveryRow {
  const delivery = getDeliveryForAgent(ctx, input.deliveryId, input.agentId);
  if (delivery.status === "failed") return delivery;
  if (delivery.status === "acked") {
    throw new ConflictError(`delivery ${delivery.id} is acked and cannot fail`);
  }
  ctx.db
    .update(agentDeliveries)
    .set({ status: "failed", lastError: input.error ?? "delivery failed" })
    .where(eq(agentDeliveries.id, delivery.id))
    .run();
  return { ...delivery, status: "failed", lastError: input.error ?? "delivery failed" };
}

/** delivered -> pending, for retrying a delivery whose ack never arrived. */
export function requeueDelivery(
  ctx: RoomContext,
  input: { deliveryId: string; agentId: string },
): AgentDeliveryRow {
  const delivery = getDeliveryForAgent(ctx, input.deliveryId, input.agentId);
  if (delivery.status === "pending") return delivery;
  if (delivery.status !== "delivered") {
    throw new ConflictError(
      `delivery ${delivery.id} is ${delivery.status}; only delivered deliveries can be requeued`,
    );
  }
  ctx.db
    .update(agentDeliveries)
    .set({ status: "pending", deliveredAt: null })
    .where(eq(agentDeliveries.id, delivery.id))
    .run();
  return { ...delivery, status: "pending", deliveredAt: null };
}

export interface ListThreadEventsInput {
  threadId: string;
  viewer: Actor;
  limit?: number;
  cursor?: string | null;
}

export function listThreadEvents(
  ctx: RoomContext,
  input: ListThreadEventsInput,
): { items: EventRow[]; nextCursor: string | null } {
  const thread = ctx.db.select().from(threads).where(eq(threads.id, input.threadId)).get();
  if (!thread) throw new NotFoundError(`thread ${input.threadId} not found`);
  requireGroupMember(ctx.db, thread.groupId, input.viewer);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const conditions = [eq(events.threadId, thread.id), eq(events.groupId, thread.groupId)];
  if (input.cursor) {
    const cursor = ctx.db.select().from(events).where(eq(events.id, input.cursor)).get();
    if (!cursor || cursor.threadId !== thread.id) {
      throw new ValidationError("cursor does not belong to this thread");
    }
    conditions.push(
      or(
        gt(events.createdAt, cursor.createdAt),
        and(eq(events.createdAt, cursor.createdAt), gt(events.id, cursor.id)),
      )!,
    );
  }
  const items = ctx.db
    .select()
    .from(events)
    .where(and(...conditions))
    .orderBy(asc(events.createdAt), asc(events.id))
    .limit(limit)
    .all();
  const last = items.at(-1);
  return { items, nextCursor: items.length === limit && last ? last.id : null };
}

export interface ListGroupEventsInput {
  groupId: string;
  viewer: Actor;
  limit?: number;
  cursor?: string | null;
}

export function listGroupEvents(
  ctx: RoomContext,
  input: ListGroupEventsInput,
): { items: EventRow[]; nextCursor: string | null } {
  requireGroupMember(ctx.db, input.groupId, input.viewer);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const conditions = [eq(events.groupId, input.groupId)];
  if (input.cursor) {
    const cursor = ctx.db.select().from(events).where(eq(events.id, input.cursor)).get();
    if (!cursor || cursor.groupId !== input.groupId) {
      throw new ValidationError("cursor does not belong to this group");
    }
    conditions.push(
      or(
        gt(events.createdAt, cursor.createdAt),
        and(eq(events.createdAt, cursor.createdAt), gt(events.id, cursor.id)),
      )!,
    );
  }
  const items = ctx.db
    .select()
    .from(events)
    .where(and(...conditions))
    .orderBy(asc(events.createdAt), asc(events.id))
    .limit(limit)
    .all();
  const last = items.at(-1);
  return { items, nextCursor: items.length === limit && last ? last.id : null };
}

/** failed -> pending, for an administrator retrying a delivery after the cause is fixed. */
export function retryDelivery(
  ctx: RoomContext,
  input: { groupId: string; deliveryId: string; actorUserId: string; now?: number },
): AgentDeliveryRow {
  const row = ctx.db
    .select({ delivery: agentDeliveries, groupId: events.groupId })
    .from(agentDeliveries)
    .innerJoin(events, eq(events.id, agentDeliveries.eventId))
    .where(eq(agentDeliveries.id, input.deliveryId))
    .get();
  if (!row) throw new NotFoundError(`delivery ${input.deliveryId} was not found`);
  if (row.groupId !== input.groupId) {
    throw new NotFoundError(`delivery ${input.deliveryId} was not found in group ${input.groupId}`);
  }
  requireGroupManager(ctx.db, input.groupId, { type: "user", id: input.actorUserId });
  if (row.delivery.status !== "failed") {
    throw new ConflictError(
      `delivery ${row.delivery.id} is ${row.delivery.status}; only failed deliveries can be retried`,
    );
  }
  const now = input.now ?? ctx.now();
  ctx.db
    .update(agentDeliveries)
    .set({
      status: "pending",
      attempts: 0,
      deliveredAt: null,
      ackedAt: null,
      lastError: null,
    })
    .where(eq(agentDeliveries.id, row.delivery.id))
    .run();
  recordAudit(ctx.db, {
    actorType: "user",
    actorId: input.actorUserId,
    action: "delivery.retry",
    targetType: "agent_delivery",
    targetId: row.delivery.id,
    metadata: { groupId: input.groupId, agentId: row.delivery.agentId },
    createdAt: now,
  });
  return {
    ...row.delivery,
    status: "pending",
    attempts: 0,
    deliveredAt: null,
    ackedAt: null,
    lastError: null,
  };
}
