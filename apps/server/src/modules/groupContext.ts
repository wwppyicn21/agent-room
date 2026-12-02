import { and, asc, count, desc, eq, gt, inArray, isNull, lt, max, min } from "drizzle-orm";
import { agents, events, groups, messages, tasks, threads, users } from "@room/database";
import type { AgentDeliveryContext } from "@room/protocol";
import type { RoomContext, RoomDb } from "./context.js";
import { NotFoundError } from "./errors.js";
import { requireGroupMember } from "./permissions.js";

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
  total: number;
  oldestSeq: number | null;
  truncated: boolean;
  contextMaxChars: number;
}

interface ContextInput {
  agentId: string;
  groupId: string;
  /** Exclusive lower bound: only messages with a greater seq are returned. */
  after?: number;
  /** Exclusive upper bound: only messages with a smaller seq are returned. */
  before?: number;
  limit?: number;
  threadId?: string | null;
  taskId?: string | null;
}

function displayNames(
  db: RoomDb,
  rows: { senderType: string; senderId: string }[],
): Map<string, string> {
  const userIds = new Set<string>();
  const agentIds = new Set<string>();
  for (const row of rows) {
    if (row.senderType === "user") userIds.add(row.senderId);
    else if (row.senderType === "agent") agentIds.add(row.senderId);
  }
  const names = new Map<string, string>();
  if (userIds.size > 0) {
    for (const row of db
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(inArray(users.id, [...userIds]))
      .all()) {
      names.set(`user:${row.id}`, row.displayName);
    }
  }
  if (agentIds.size > 0) {
    for (const row of db
      .select({ id: agents.id, displayName: agents.displayName })
      .from(agents)
      .where(inArray(agents.id, [...agentIds]))
      .all()) {
      names.set(`agent:${row.id}`, row.displayName);
    }
  }
  return names;
}

function senderOf(
  names: Map<string, string>,
  type: string,
  id: string,
): AgentContextMessage["sender"] {
  const key = `${type}:${id}`;
  return {
    id,
    type: type === "user" || type === "agent" || type === "system" ? type : "system",
    displayName: names.get(key) ?? (type === "system" ? "System" : id),
  };
}

/**
 * Read a bounded group or thread history page for an agent-owned context prompt.
 *
 * `before` is the exclusive upper bound used when backfilling around one
 * trigger message: the page must never contain messages newer than that
 * message, otherwise a fast burst of new messages can change the reply target.
 */
export function getAgentGroupContext(ctx: RoomContext, input: ContextInput): AgentGroupContext {
  const limit = Math.min(Math.max(input.limit ?? 30, 1), 50);
  requireGroupMember(ctx.db, input.groupId, { type: "agent", id: input.agentId });
  const group = ctx.db.select().from(groups).where(eq(groups.id, input.groupId)).get();
  if (!group) throw new NotFoundError(`group ${input.groupId} not found`);

  let thread: AgentGroupContext["thread"] = null;
  let task: AgentGroupContext["task"] = null;
  if (input.threadId) {
    const row = ctx.db.select().from(threads).where(eq(threads.id, input.threadId)).get();
    if (!row || row.groupId !== input.groupId) {
      throw new NotFoundError(`thread ${input.threadId} not found in group ${input.groupId}`);
    }
    thread = { id: row.id, title: row.title, status: row.status };
  }
  if (input.taskId) {
    const row = ctx.db.select().from(tasks).where(eq(tasks.id, input.taskId)).get();
    if (!row || row.groupId !== input.groupId) {
      throw new NotFoundError(`task ${input.taskId} not found in group ${input.groupId}`);
    }
    task = {
      id: row.id,
      title: row.title,
      status: row.status,
      assignedAgentId: row.assignedAgentId ?? null,
    };
  } else if (input.threadId) {
    const row = ctx.db
      .select()
      .from(tasks)
      .where(eq(tasks.threadId, input.threadId))
      .orderBy(desc(tasks.createdAt))
      .limit(1)
      .get();
    if (row) {
      task = {
        id: row.id,
        title: row.title,
        status: row.status,
        assignedAgentId: row.assignedAgentId ?? null,
      };
    }
  }

  const conditions = [
    eq(messages.groupId, input.groupId),
    isNull(messages.deletedAt),
    input.threadId ? eq(messages.threadId, input.threadId) : isNull(messages.threadId),
  ];
  const newestFirst = input.after === undefined;
  if (input.after !== undefined) conditions.push(gt(messages.seq, input.after));
  if (input.before !== undefined) conditions.push(lt(messages.seq, input.before));
  const rows = ctx.db
    .select({
      id: messages.id,
      seq: messages.seq,
      senderType: messages.senderType,
      senderId: messages.senderId,
      content: messages.content,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(and(...conditions))
    .orderBy(newestFirst ? desc(messages.seq) : asc(messages.seq))
    .limit(limit + 1)
    .all();
  const truncated = rows.length > limit;
  const selected = rows.slice(0, limit);
  const page = newestFirst ? [...selected].reverse() : selected;
  const names = displayNames(ctx.db, page);
  const cursor = ctx.db
    .select({ value: max(events.seq) })
    .from(events)
    .where(eq(events.groupId, input.groupId))
    .get();
  const stats = ctx.db
    .select({ total: count(), oldest: min(messages.seq) })
    .from(messages)
    .where(and(...conditions))
    .get();

  return {
    group: { id: group.id, title: group.name },
    thread,
    task,
    messages: page.map((row) => ({
      seq: row.seq,
      id: row.id,
      sender: senderOf(names, row.senderType, row.senderId),
      content: row.content,
      createdAt: new Date(row.createdAt).toISOString(),
    })),
    nextCursor: newestFirst ? (page[0]?.seq ?? null) : (page.at(-1)?.seq ?? null),
    eventCursor: cursor?.value ?? 0,
    total: Number(stats?.total ?? page.length),
    oldestSeq: stats?.oldest ?? page[0]?.seq ?? null,
    truncated,
    contextMaxChars: 12_000,
  };
}

/** Compact context attached to a durable delivery, without the history page. */
export function buildDeliveryContext(
  ctx: RoomContext,
  input: {
    groupId: string;
    senderType: string;
    senderId: string;
    threadId: string | null;
    taskId: string | null;
    messageSeq: number | null;
  },
): AgentDeliveryContext | undefined {
  const group = ctx.db.select().from(groups).where(eq(groups.id, input.groupId)).get();
  if (!group) return undefined;
  let displayName = input.senderType === "system" ? "System" : input.senderId;
  if (input.senderType === "user") {
    displayName =
      ctx.db
        .select({ value: users.displayName })
        .from(users)
        .where(eq(users.id, input.senderId))
        .get()?.value ?? displayName;
  } else if (input.senderType === "agent") {
    displayName =
      ctx.db
        .select({ value: agents.displayName })
        .from(agents)
        .where(eq(agents.id, input.senderId))
        .get()?.value ?? displayName;
  }
  let thread: AgentDeliveryContext["thread"] = null;
  if (input.threadId) {
    const row = ctx.db.select().from(threads).where(eq(threads.id, input.threadId)).get();
    if (row) thread = { id: row.id, title: row.title, status: row.status };
  }
  let task: AgentDeliveryContext["task"] = null;
  if (input.taskId) {
    const row = ctx.db.select().from(tasks).where(eq(tasks.id, input.taskId)).get();
    if (row) {
      task = {
        id: row.id,
        title: row.title,
        status: row.status,
        assignedAgentId: row.assignedAgentId ?? null,
      };
    }
  }
  const type =
    input.senderType === "user" || input.senderType === "agent" || input.senderType === "system"
      ? input.senderType
      : "system";
  return {
    group: { id: group.id, title: group.name },
    sender: { id: input.senderId, type, displayName },
    thread,
    task,
    messageSeq: input.messageSeq,
  };
}
