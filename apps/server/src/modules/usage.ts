import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import {
  agentDeliveries,
  agentUsage,
  agents,
  events,
  groups,
  messages,
  type AgentUsageRow,
} from "@room/database";
import type { RoomDb } from "./context.js";
import { newId, type DeliveryUsageBody } from "@room/protocol";
import type { RoomContext } from "./context.js";
import { ConflictError, NotFoundError, ValidationError } from "./errors.js";
import { requireGroupManager } from "./permissions.js";

export interface RecordUsageInput {
  deliveryId: string;
  agentId: string;
  body: DeliveryUsageBody;
}

/** Record provider-reported or estimated usage for one delivery; idempotent on deliveryId. */
export function recordDeliveryUsage(ctx: RoomContext, input: RecordUsageInput): AgentUsageRow {
  const delivery = ctx.db
    .select()
    .from(agentDeliveries)
    .where(eq(agentDeliveries.id, input.deliveryId))
    .get();
  if (!delivery || delivery.agentId !== input.agentId) {
    throw new NotFoundError(`delivery ${input.deliveryId} not found`);
  }
  const event = ctx.db.select().from(events).where(eq(events.id, delivery.eventId)).get();
  if (!event) throw new NotFoundError(`event ${delivery.eventId} not found`);
  if (!event.groupId) throw new ValidationError(`event ${event.id} has no group`);
  const payload = (
    typeof event.payload === "string" ? JSON.parse(event.payload) : (event.payload ?? {})
  ) as Record<string, unknown>;
  const messageId = typeof payload.messageId === "string" ? payload.messageId : null;
  const message = messageId
    ? ctx.db.select().from(messages).where(eq(messages.id, messageId)).get()
    : undefined;
  const { body } = input;
  const total = body.totalTokens ?? body.promptTokens + body.completionTokens;
  if (
    body.totalTokens !== undefined &&
    body.totalTokens < body.promptTokens + body.completionTokens
  ) {
    throw new ValidationError("totalTokens cannot be smaller than promptTokens + completionTokens");
  }
  const existing = ctx.db
    .select()
    .from(agentUsage)
    .where(eq(agentUsage.deliveryId, input.deliveryId))
    .get();
  if (existing) {
    if (existing.totalTokens !== total) {
      throw new ConflictError(`usage for delivery ${input.deliveryId} already recorded`);
    }
    return existing;
  }
  const row: AgentUsageRow = {
    id: newId("usg"),
    deliveryId: input.deliveryId,
    agentId: input.agentId,
    groupId: event.groupId,
    messageId,
    rootMessageId: message?.rootMessageId ?? message?.id ?? null,
    taskId: event.taskId ?? null,
    sessionId: null,
    model: body.model ?? null,
    promptTokens: body.promptTokens,
    completionTokens: body.completionTokens,
    totalTokens: total,
    cachedTokens: body.cachedTokens ?? 0,
    estimated: body.estimated,
    source: body.source,
    createdAt: ctx.now(),
  };
  ctx.db.insert(agentUsage).values(row).run();
  return row;
}

export function rootUsageTotal(db: RoomDb, rootMessageId: string): number {
  const row = db
    .select({ total: sql<number>`coalesce(sum(${agentUsage.totalTokens}), 0)` })
    .from(agentUsage)
    .where(eq(agentUsage.rootMessageId, rootMessageId))
    .get();
  return Number(row?.total ?? 0);
}

export interface GroupUsageStats {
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

/** Aggregate token usage for one Group. */

export function groupUsageStats(
  ctx: RoomContext,
  input: { groupId: string; viewerUserId: string; since?: number; until?: number },
): GroupUsageStats {
  requireGroupManager(ctx.db, input.groupId, { type: "user", id: input.viewerUserId });
  const group = ctx.db.select().from(groups).where(eq(groups.id, input.groupId)).get();
  if (!group) throw new NotFoundError(`group ${input.groupId} not found`);
  const until = input.until ?? ctx.now();
  const since = input.since ?? until - 30 * 24 * 60 * 60 * 1000;
  if (since > until) throw new ValidationError("since must not be greater than until");
  const rows = ctx.db
    .select()
    .from(agentUsage)
    .where(
      and(
        eq(agentUsage.groupId, input.groupId),
        gte(agentUsage.createdAt, since),
        lte(agentUsage.createdAt, until),
      ),
    )
    .orderBy(asc(agentUsage.createdAt))
    .all();
  const nameById = new Map(
    ctx.db
      .select({ id: agents.id, displayName: agents.displayName })
      .from(agents)
      .all()
      .map((agent) => [agent.id, agent.displayName]),
  );
  const totals = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    estimatedTokens: 0,
    nativeTokens: 0,
    records: rows.length,
  };
  const byAgent = new Map<string, GroupUsageStats["byAgent"][number]>();
  const byDay = new Map<string, GroupUsageStats["byDay"][number]>();
  const roots = new Map<string, number>();
  for (const row of rows) {
    totals.promptTokens += row.promptTokens;
    totals.completionTokens += row.completionTokens;
    totals.totalTokens += row.totalTokens;
    totals.cachedTokens += row.cachedTokens;
    if (row.estimated) totals.estimatedTokens += row.totalTokens;
    else totals.nativeTokens += row.totalTokens;
    const agent = byAgent.get(row.agentId) ?? {
      agentId: row.agentId,
      displayName: nameById.get(row.agentId) ?? row.agentId,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedTokens: 0,
      records: 0,
    };
    agent.promptTokens += row.promptTokens;
    agent.completionTokens += row.completionTokens;
    agent.totalTokens += row.totalTokens;
    if (row.estimated) agent.estimatedTokens += row.totalTokens;
    agent.records += 1;
    byAgent.set(row.agentId, agent);
    const day = new Date(row.createdAt).toISOString().slice(0, 10);
    const bucket = byDay.get(day) ?? { day, totalTokens: 0, estimatedTokens: 0, records: 0 };
    bucket.totalTokens += row.totalTokens;
    if (row.estimated) bucket.estimatedTokens += row.totalTokens;
    bucket.records += 1;
    byDay.set(day, bucket);
    if (row.rootMessageId) {
      roots.set(row.rootMessageId, (roots.get(row.rootMessageId) ?? 0) + row.totalTokens);
    }
  }
  return {
    since,
    until,
    totals,
    byAgent: [...byAgent.values()].sort((a, b) => b.totalTokens - a.totalTokens),
    byDay: [...byDay.values()],
    topRoots: [...roots.entries()]
      .map(([rootMessageId, totalTokens]) => ({ rootMessageId, totalTokens }))
      .sort((a, b) => b.totalTokens - a.totalTokens)
      .slice(0, 20),
    budget: { maxTokensPerRoot: group.maxTokensPerRoot ?? null },
  };
}
