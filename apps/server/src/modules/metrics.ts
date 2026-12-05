import { and, eq, gte, inArray, lte } from "drizzle-orm";
import {
  agentDecisions,
  agentDeliveries,
  agentUsage,
  approvals,
  events as eventsTable,
  groups,
  messages,
  tasks,
} from "@room/database";
import type { RoomContext } from "./context.js";
import { NotFoundError, ValidationError } from "./errors.js";
import { requireGroupManager } from "./permissions.js";

const PLEASANTRY = new Set([
  "ok",
  "okay",
  "thanks",
  "thank you",
  "got it",
  "收到",
  "好的",
  "好",
  "明白",
  "了解",
  "谢谢",
]);

function normalize(content: string): string {
  return content.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 200);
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

/** Derived quality/cost metrics for one Group over a time window. */
export function groupMetrics(
  ctx: RoomContext,
  input: { groupId: string; viewerUserId: string; since?: number; until?: number },
): GroupMetrics {
  requireGroupManager(ctx.db, input.groupId, { type: "user", id: input.viewerUserId });
  if (!ctx.db.select().from(groups).where(eq(groups.id, input.groupId)).get()) {
    throw new NotFoundError(`group ${input.groupId} not found`);
  }
  const until = input.until ?? ctx.now();
  const since = input.since ?? until - 30 * 24 * 60 * 60 * 1000;
  if (since > until) throw new ValidationError("since must not be greater than until");
  const messageRows = ctx.db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.groupId, input.groupId),
        gte(messages.createdAt, since),
        lte(messages.createdAt, until),
      ),
    )
    .all();
  const deliveryRows = ctx.db
    .select()
    .from(agentDeliveries)
    .where(and(gte(agentDeliveries.createdAt, since), lte(agentDeliveries.createdAt, until)))
    .all();
  // Deliveries are filtered through their event group; a dedicated group FK is
  // not present, so read the group's events and keep only matching delivery ids.
  const groupEventIds = new Set(
    ctx.db
      .select({ id: eventsTable.id })
      .from(eventsTable)
      .where(
        and(
          eq(eventsTable.groupId, input.groupId),
          gte(eventsTable.createdAt, since),
          lte(eventsTable.createdAt, until),
        ),
      )
      .all()
      .map((row) => row.id),
  );
  const groupDeliveries = deliveryRows.filter((row) => groupEventIds.has(row.eventId));
  const decisionRows = ctx.db
    .select()
    .from(agentDecisions)
    .where(
      and(
        eq(agentDecisions.groupId, input.groupId),
        gte(agentDecisions.createdAt, since),
        lte(agentDecisions.createdAt, until),
      ),
    )
    .all();
  const taskRows = ctx.db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.groupId, input.groupId),
        gte(tasks.createdAt, since),
        lte(tasks.createdAt, until),
      ),
    )
    .all();
  const taskIds = taskRows.map((row) => row.id);
  const approvalRows =
    taskIds.length === 0
      ? []
      : ctx.db
          .select()
          .from(approvals)
          .where(
            and(
              inArray(approvals.taskId, taskIds),
              gte(approvals.createdAt, since),
              lte(approvals.createdAt, until),
            ),
          )
          .all();
  const usageRows = ctx.db
    .select()
    .from(agentUsage)
    .where(
      and(
        eq(agentUsage.groupId, input.groupId),
        gte(agentUsage.createdAt, since),
        lte(agentUsage.createdAt, until),
      ),
    )
    .all();
  const visible = messageRows.filter((row) => row.deletedAt === null);
  const bySender = { user: 0, agent: 0, system: 0 };
  const seen = new Set<string>();
  let duplicates = 0;
  let pleasantries = 0;
  for (const row of visible) {
    bySender[row.senderType] += 1;
    if (row.senderType !== "agent") continue;
    const key = normalize(row.content);
    if (seen.has(key)) duplicates += 1;
    else seen.add(key);
    if (PLEASANTRY.has(key)) pleasantries += 1;
  }
  const decisions = { reply: 0, skip: 0, defer: 0 };
  for (const row of decisionRows) decisions[row.decision] += 1;
  const totalDecisions = decisions.reply + decisions.skip + decisions.defer;
  const taskCounts = { total: taskRows.length, succeeded: 0, failed: 0, cancelled: 0 };
  for (const row of taskRows) {
    if (row.status === "succeeded") taskCounts.succeeded += 1;
    else if (row.status === "failed") taskCounts.failed += 1;
    else if (row.status === "cancelled") taskCounts.cancelled += 1;
  }
  const approvalCounts = { approved: 0, rejected: 0 };
  for (const row of approvalRows) {
    if (row.status === "approved") approvalCounts.approved += 1;
    else if (row.status === "rejected") approvalCounts.rejected += 1;
  }
  const tokens = { total: 0, native: 0, estimated: 0 };
  for (const row of usageRows) {
    tokens.total += row.totalTokens;
    if (row.estimated) tokens.estimated += row.totalTokens;
    else tokens.native += row.totalTokens;
  }
  const replies = decisions.reply || bySender.agent;
  const taskFinished = taskCounts.succeeded + taskCounts.failed + taskCounts.cancelled;
  const approvalDecided = approvalCounts.approved + approvalCounts.rejected;
  return {
    since,
    until,
    messages: bySender,
    deliveries: {
      total: groupDeliveries.length,
      acked: groupDeliveries.filter((row) => row.status === "acked").length,
      failed: groupDeliveries.filter((row) => row.status === "failed").length,
    },
    decisions,
    tasks: taskCounts,
    approvals: approvalCounts,
    tokens,
    effectiveReplyRate: totalDecisions > 0 ? replies / totalDecisions : 0,
    duplicateRatio: bySender.agent > 0 ? duplicates / bySender.agent : 0,
    pleasantryRatio: bySender.agent > 0 ? pleasantries / bySender.agent : 0,
    skipRate: totalDecisions > 0 ? decisions.skip / totalDecisions : 0,
    deferRate: totalDecisions > 0 ? decisions.defer / totalDecisions : 0,
    taskCompletionRate: taskFinished > 0 ? taskCounts.succeeded / taskFinished : 0,
    approvalRejectionRate: approvalDecided > 0 ? approvalCounts.rejected / approvalDecided : 0,
  };
}
