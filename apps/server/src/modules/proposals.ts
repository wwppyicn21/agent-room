import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { agents, groupMembers, messages, proposals, type ProposalRow } from "@room/database";
import type { RoomContext, RoomDb } from "./context.js";
import { newId } from "@room/protocol";
import {
  type ProposalComplexity,
  type ProposalCreateBody,
  proposalCreateBodySchema,
  proposalDecisionBodySchema,
  type ProposalDecisionBody,
  type ProposalType,
} from "@room/protocol";
import { appendEvent } from "./events.js";
import { recordAudit } from "./audit.js";
import {
  requireActiveGroup,
  requireGroupManager,
  requireGroupMember,
  requireWriteUser,
} from "./permissions.js";
import { ConflictError, NotFoundError, ValidationError } from "./errors.js";
import { createTaskFromMessage } from "./tasks.js";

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
  estimatedComplexity: ProposalComplexity | null;
  status: "pending" | "accepted" | "rejected" | "withdrawn";
  decidedByUserId: string | null;
  decidedAt: number | null;
  taskId: string | null;
  threadId: string | null;
  reason: string | null;
  createdAt: number;
  updatedAt: number;
}

function parseArray<T>(value: string): T[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function view(db: RoomDb, row: ProposalRow): ProposalView {
  const proposer =
    db
      .select({ displayName: agents.displayName })
      .from(agents)
      .where(eq(agents.id, row.proposedByAgentId))
      .get()?.displayName ?? row.proposedByAgentId;
  return {
    ...row,
    proposerDisplayName: proposer,
    suggestedAgents: parseArray(row.suggestedAgents),
    acceptanceCriteria: parseArray(row.acceptanceCriteria),
  } as ProposalView;
}

export function createProposal(
  ctx: RoomContext,
  input: { agentId: string; groupId: string; body: ProposalCreateBody },
): ProposalView {
  const body = proposalCreateBodySchema.parse(input.body);
  const db = ctx.db;
  requireActiveGroup(db, input.groupId);
  requireGroupMember(db, input.groupId, { type: "agent", id: input.agentId });
  const source = db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.id, body.sourceMessageId),
        eq(messages.groupId, input.groupId),
        isNull(messages.threadId),
        isNull(messages.deletedAt),
      ),
    )
    .get();
  if (!source) throw new ValidationError("source message must belong to the group stream");
  const suggestedAgents = body.suggestedAgents ?? [];
  for (const suggestion of suggestedAgents) {
    const member = db
      .select()
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, input.groupId),
          eq(groupMembers.memberType, "agent"),
          eq(groupMembers.memberId, suggestion.agentId),
        ),
      )
      .get();
    if (!member)
      throw new ValidationError(`agent ${suggestion.agentId} is not in group ${input.groupId}`);
  }
  const now = ctx.now();
  const id = newId("prp");
  try {
    db.transaction((tx) => {
      tx.insert(proposals)
        .values({
          id,
          groupId: input.groupId,
          sourceMessageId: body.sourceMessageId,
          proposedByAgentId: input.agentId,
          type: body.type,
          title: body.title ?? null,
          goal: body.goal,
          suggestedAgents: JSON.stringify(suggestedAgents),
          acceptanceCriteria: JSON.stringify(body.acceptanceCriteria ?? []),
          expectedOutput: body.expectedOutput ?? null,
          estimatedComplexity: body.estimatedComplexity ?? null,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        })
        .run();
      appendEvent(tx, {
        type: "proposal.created",
        actor: { type: "agent", id: input.agentId },
        groupId: input.groupId,
        payload: {
          proposalId: id,
          proposalType: body.type,
          sourceMessageId: body.sourceMessageId,
          goal: body.goal,
        },
        createdAt: now,
      });
      recordAudit(tx, {
        actorType: "agent",
        actorId: input.agentId,
        action: "proposal.create",
        targetType: "proposal",
        targetId: id,
        metadata: { groupId: input.groupId, type: body.type },
        createdAt: now,
      });
    });
  } catch (error) {
    if (String(error).includes("UNIQUE")) {
      throw new ConflictError("this agent already proposed on that message");
    }
    throw error;
  }
  return view(db, db.select().from(proposals).where(eq(proposals.id, id)).get()!);
}

export function listGroupProposals(
  ctx: RoomContext,
  input: {
    groupId: string;
    viewerUserId: string;
    status?: ProposalRow["status"];
    limit?: number;
    cursor?: string | null;
  },
): { items: ProposalView[]; nextCursor: string | null } {
  const db = ctx.db;
  requireGroupMember(db, input.groupId, { type: "user", id: input.viewerUserId });
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const conditions = [eq(proposals.groupId, input.groupId)];
  if (input.status) conditions.push(eq(proposals.status, input.status));
  if (input.cursor) {
    const anchor = db.select().from(proposals).where(eq(proposals.id, input.cursor)).get();
    if (!anchor || anchor.groupId !== input.groupId)
      throw new ValidationError("invalid proposal cursor");
    conditions.push(
      or(
        lt(proposals.createdAt, anchor.createdAt),
        and(eq(proposals.createdAt, anchor.createdAt), lt(proposals.id, anchor.id)),
      )!,
    );
  }
  const rows = db
    .select()
    .from(proposals)
    .where(and(...conditions))
    .orderBy(desc(proposals.createdAt), desc(proposals.id))
    .limit(limit)
    .all();
  const items = rows.map((row) => view(db, row));
  return { items, nextCursor: items.length === limit ? items.at(-1)!.id : null };
}

export function getProposal(
  ctx: RoomContext,
  input: { proposalId: string; viewerUserId: string },
): ProposalView {
  const row = ctx.db.select().from(proposals).where(eq(proposals.id, input.proposalId)).get();
  if (!row) throw new NotFoundError("proposal not found");
  requireGroupMember(ctx.db, row.groupId, { type: "user", id: input.viewerUserId });
  return view(ctx.db, row);
}

function requireProposal(db: RoomDb, proposalId: string): ProposalRow {
  const row = db.select().from(proposals).where(eq(proposals.id, proposalId)).get();
  if (!row) throw new NotFoundError("proposal not found");
  return row;
}

export function acceptProposal(
  ctx: RoomContext,
  input: { proposalId: string; actorUserId: string; body: ProposalDecisionBody },
): ProposalView {
  const body = proposalDecisionBodySchema.parse(input.body);
  const db = ctx.db;
  const row = requireProposal(db, input.proposalId);
  requireActiveGroup(db, row.groupId);
  requireWriteUser(db, input.actorUserId);
  requireGroupManager(db, row.groupId, { type: "user", id: input.actorUserId });
  if (row.status === "pending" || (row.status === "accepted" && !row.taskId)) {
    const claim = db
      .update(proposals)
      .set({
        status: "accepted",
        decidedByUserId: input.actorUserId,
        decidedAt: ctx.now(),
        updatedAt: ctx.now(),
      })
      .where(and(eq(proposals.id, row.id), eq(proposals.status, "pending")))
      .run();
    if (claim.changes !== 1 && !(row.status === "accepted" && !row.taskId)) {
      throw new ConflictError("proposal is no longer pending");
    }
    try {
      const suggested = parseArray<{ agentId: string }>(row.suggestedAgents);
      const description = [
        row.goal,
        suggested.length ? `建议参与者：${suggested.map((item) => item.agentId).join(", ")}` : "",
        parseArray<string>(row.acceptanceCriteria).length
          ? `验收标准：\n- ${parseArray<string>(row.acceptanceCriteria).join("\n- ")}`
          : "",
        row.expectedOutput ? `预期产出：${row.expectedOutput}` : "",
        `来源消息：${row.sourceMessageId}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      const result = createTaskFromMessage(ctx, {
        groupId: row.groupId,
        sourceMessageId: row.sourceMessageId,
        title: row.title ?? row.goal.slice(0, 80),
        description,
        assignedAgentId: suggested[0]?.agentId ?? row.proposedByAgentId,
        workspaceId: body.workspaceId ?? null,
        createdByUserId: input.actorUserId,
        idempotencyKey: `proposal:${row.id}`,
      });
      db.update(proposals)
        .set({ taskId: result.task.id, threadId: result.threadId, updatedAt: ctx.now() })
        .where(eq(proposals.id, row.id))
        .run();
      appendEvent(db, {
        type: "proposal.accepted",
        actor: { type: "user", id: input.actorUserId },
        groupId: row.groupId,
        threadId: result.threadId,
        taskId: result.task.id,
        payload: { proposalId: row.id, taskId: result.task.id, threadId: result.threadId },
        createdAt: ctx.now(),
      });
      recordAudit(db, {
        actorType: "user",
        actorId: input.actorUserId,
        action: "proposal.accept",
        targetType: "proposal",
        targetId: row.id,
        metadata: { taskId: result.task.id, threadId: result.threadId },
        createdAt: ctx.now(),
      });
    } catch (error) {
      db.update(proposals)
        .set({
          status: "pending",
          decidedByUserId: null,
          decidedAt: null,
          updatedAt: ctx.now(),
        })
        .where(and(eq(proposals.id, row.id), eq(proposals.status, "accepted")))
        .run();
      throw error;
    }
  } else {
    throw new ConflictError(`proposal is ${row.status}`);
  }
  return view(db, db.select().from(proposals).where(eq(proposals.id, row.id)).get()!);
}

export function rejectProposal(
  ctx: RoomContext,
  input: { proposalId: string; actorUserId: string; body: ProposalDecisionBody },
): ProposalView {
  const body = proposalDecisionBodySchema.parse(input.body);
  const db = ctx.db;
  const row = requireProposal(db, input.proposalId);
  requireWriteUser(db, input.actorUserId);
  requireGroupManager(db, row.groupId, { type: "user", id: input.actorUserId });
  requireActiveGroup(db, row.groupId);
  return db.transaction((transaction) => {
    const tx = transaction as unknown as RoomDb;
    const now = ctx.now();
    const result = tx
      .update(proposals)
      .set({
        status: "rejected",
        decidedByUserId: input.actorUserId,
        decidedAt: now,
        reason: body.reason ?? null,
        updatedAt: now,
      })
      .where(and(eq(proposals.id, row.id), eq(proposals.status, "pending")))
      .run();
    if (result.changes !== 1) throw new ConflictError("proposal is no longer pending");
    appendEvent(tx, {
      type: "proposal.rejected",
      actor: { type: "user", id: input.actorUserId },
      groupId: row.groupId,
      payload: { proposalId: row.id, reason: body.reason ?? null },
      createdAt: now,
    });
    recordAudit(tx, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "proposal.reject",
      targetType: "proposal",
      targetId: row.id,
      metadata: { reason: body.reason ?? null },
      createdAt: now,
    });
    return view(tx, tx.select().from(proposals).where(eq(proposals.id, row.id)).get()!);
  });
}

export function withdrawProposal(
  ctx: RoomContext,
  input: { proposalId: string; agentId: string },
): ProposalView {
  const db = ctx.db;
  const row = requireProposal(db, input.proposalId);
  if (row.proposedByAgentId !== input.agentId) throw new NotFoundError("proposal not found");
  requireGroupMember(db, row.groupId, { type: "agent", id: input.agentId });
  const result = db
    .update(proposals)
    .set({ status: "withdrawn", updatedAt: ctx.now() })
    .where(and(eq(proposals.id, row.id), eq(proposals.status, "pending")))
    .run();
  if (result.changes !== 1) throw new ConflictError("proposal is no longer pending");
  appendEvent(db, {
    type: "proposal.withdrawn",
    actor: { type: "agent", id: input.agentId },
    groupId: row.groupId,
    payload: { proposalId: row.id },
    createdAt: ctx.now(),
  });
  recordAudit(db, {
    actorType: "agent",
    actorId: input.agentId,
    action: "proposal.withdraw",
    targetType: "proposal",
    targetId: row.id,
    metadata: {},
    createdAt: ctx.now(),
  });
  return view(db, db.select().from(proposals).where(eq(proposals.id, row.id)).get()!);
}
