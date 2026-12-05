import { and, asc, desc, eq, gt, inArray, isNull, lt, max, sql } from "drizzle-orm";
import {
  agents,
  events,
  messages,
  type MessageRow,
  tasks,
  type TaskRow,
  type ThreadRow,
  threads,
} from "@room/database";
import { AGENT_PRESENCE_TTL_MS, newId } from "@room/protocol";
import { messageContentSchema } from "@room/protocol";
import type { RoomContext, RoomDb } from "./context.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  isUniqueViolation,
} from "./errors.js";
import { recordAudit } from "./audit.js";
import { appendEvent, enqueueDelivery } from "./events.js";
import { getAgentBinding } from "./adapterContract.js";
import { taskUsageTotal } from "./taskContext.js";
import {
  assertAgentRateLimit,
  countAgentRepliesForRoot,
  decideParticipation,
  isAgentDeferred,
  rootMessageIdOf,
} from "./participation.js";
import {
  participationReasonOf,
  recordParticipationStop,
  withParticipationReason,
} from "./participation.js";
import {
  type Actor,
  isGroupMember,
  requireActiveGroup,
  requireGroupManager,
  requireGroupMember,
  requireWritableActor,
} from "./permissions.js";

export interface PostMessageInput {
  groupId: string;
  actor: Actor;
  content: string;
  threadId?: string | null;
  rootMessageId?: string | null;
  replyToMessageId?: string | null;
  clientMessageId?: string | null;
  /** Presence lease used to pick online Agents (default 60s, plan §9.1). */
  presenceTtlMs?: number;
}

export function postMessage(ctx: RoomContext, input: PostMessageInput): MessageRow {
  try {
    return postMessageInTransaction(ctx, input);
  } catch (error) {
    recordRejectedAgentMessage(ctx, input, error);
    throw error;
  }
}

function recordRejectedAgentMessage(
  ctx: RoomContext,
  input: PostMessageInput,
  error: unknown,
): void {
  if (input.actor.type !== "agent") return;
  const reason = participationReasonOf(error);
  if (!reason) return;
  try {
    appendEvent(ctx.db, {
      type: "participation.stopped",
      actor: { type: "system", id: "participation-engine" },
      groupId: input.groupId,
      payload: {
        reason,
        rootMessageId: input.rootMessageId ?? input.replyToMessageId ?? null,
        senderType: "agent",
        senderId: input.actor.id,
        agentId: input.actor.id,
      },
      createdAt: ctx.now(),
    });
  } catch {
    // Diagnostics must never mask the original rejection.
  }
}

function assertIdempotentReplay(
  existing: MessageRow,
  input: PostMessageInput,
  content: string,
): void {
  const sameSender =
    existing.senderType === input.actor.type && existing.senderId === input.actor.id;
  const sameThread = (existing.threadId ?? null) === (input.threadId ?? null);
  // A retry must resolve to the same attachment point. `rootMessageId` is only
  // the legacy fallback parent for Agents that do not send `replyToMessageId`.
  const effectiveParent =
    input.replyToMessageId ?? (input.actor.type === "agent" ? (input.rootMessageId ?? null) : null);
  const sameParent = (existing.replyToMessageId ?? null) === effectiveParent;
  if (!sameSender || !sameThread || !sameParent || existing.content !== content) {
    throw new ConflictError(
      `clientMessageId ${existing.clientMessageId} was already used by a different message`,
    );
  }
}

function postMessageInTransaction(ctx: RoomContext, input: PostMessageInput): MessageRow {
  return ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    const group = requireActiveGroup(db, input.groupId);
    requireWritableActor(db, input.actor);
    requireGroupMember(db, input.groupId, input.actor);
    const content = messageContentSchema.parse(input.content);
    const isAgent = input.actor.type === "agent";

    // Idempotency is about the exact same request, not just the same id. The
    // lookup happens before thread/reply validation so a retry of an already
    // accepted message still returns the original row after its thread closed.
    const clientMessageId = input.clientMessageId?.trim() || null;
    if (clientMessageId) {
      const existing = db
        .select()
        .from(messages)
        .where(
          and(eq(messages.groupId, input.groupId), eq(messages.clientMessageId, clientMessageId)),
        )
        .get();
      if (existing) {
        assertIdempotentReplay(existing, input, content);
        return existing;
      }
    }

    let thread: ThreadRow | null = null;
    if (input.threadId) {
      thread = db.select().from(threads).where(eq(threads.id, input.threadId)).get() ?? null;
      if (!thread) throw new NotFoundError(`thread ${input.threadId} not found`);
      if (thread.groupId !== input.groupId) {
        throw new ValidationError("thread belongs to a different group");
      }
      if (thread.status !== "open") {
        throw new ConflictError(`thread ${thread.id} is closed and cannot receive messages`);
      }
    }
    // Root and hop are derived by the server (M4 review 3). `replyToMessageId`
    // is the only client-controlled attachment point; `rootMessageId` is only
    // honoured as a legacy parent for agents that do not send replyTo, and a
    // client-provided root/hop never decides the chain.
    const parentId = input.replyToMessageId ?? (isAgent ? input.rootMessageId : null);
    let parent: MessageRow | null = null;
    if (parentId) {
      parent = db.select().from(messages).where(eq(messages.id, parentId)).get() ?? null;
      if (!parent) throw new NotFoundError(`replyToMessageId ${parentId} not found`);
      if (parent.groupId !== input.groupId) {
        throw new ValidationError("reply target belongs to a different group");
      }
      if (thread) {
        // Thread replies may target a message of the same thread or the thread's
        // source group message; anything else breaks thread isolation.
        if (parent.threadId !== thread.id && parent.id !== thread.sourceMessageId) {
          throw new ValidationError("reply target is outside this thread");
        }
      } else if (parent.threadId !== null) {
        throw new ValidationError("thread messages cannot be replied to from the group stream");
      }
    }

    // User replies inherit the parent's Agent depth; only Agent replies increase
    // it, and a top-level message starts a new root at hop 0.
    const hop = parent ? parent.hop + (isAgent ? 1 : 0) : 0;
    const effectiveRoot = parent ? rootMessageIdOf(parent) : null;

    if (isAgent && !thread) {
      // Group discussion rules (allowAgentMessages, hop/budget/rate) do not
      // apply inside a task Thread: the assigned Agent is replying to its task
      // owner, not broadcasting into the group.
      if (!group.allowAgentMessages) {
        throw withParticipationReason(
          new ForbiddenError(`group ${input.groupId} does not allow agent messages`),
          "agent_messages_disallowed",
        );
      }
      if (!parent) {
        throw new ValidationError("agent messages must reply to a group message");
      }
      if (hop > group.maxHops) {
        throw withParticipationReason(
          new ConflictError(
            `hop ${hop} exceeds the group limit of ${group.maxHops}; the discussion chain stopped`,
          ),
          "hop_limit",
        );
      }
      if (countAgentRepliesForRoot(db, effectiveRoot!) >= group.maxRepliesPerRoot) {
        throw withParticipationReason(
          new ConflictError(
            `root ${effectiveRoot} already has ${group.maxRepliesPerRoot} agent replies`,
          ),
          "reply_budget",
        );
      }
      assertAgentRateLimit(db, {
        groupId: input.groupId,
        agentId: input.actor.id,
        limitPerMinute: group.maxAgentMessagesPerMinute,
        now: ctx.now(),
      });
    }

    const maxSeq = db
      .select({ value: sql<number>`coalesce(max(${messages.seq}), 0)` })
      .from(messages)
      .where(eq(messages.groupId, input.groupId))
      .get();
    const seq = Number(maxSeq?.value ?? 0) + 1;
    const id = newId("msg");
    const rootId = effectiveRoot ?? id;
    const now = ctx.now();
    try {
      db.insert(messages)
        .values({
          id,
          groupId: input.groupId,
          threadId: input.threadId ?? null,
          senderType: input.actor.type,
          senderId: input.actor.id,
          content,
          rootMessageId: rootId,
          replyToMessageId: parent?.id ?? null,
          hop,
          clientMessageId,
          seq,
          createdAt: now,
        })
        .run();
    } catch (error) {
      if (isUniqueViolation(error) && clientMessageId) {
        const existing = db
          .select()
          .from(messages)
          .where(
            and(eq(messages.groupId, input.groupId), eq(messages.clientMessageId, clientMessageId)),
          )
          .get();
        if (existing) {
          assertIdempotentReplay(existing, input, content);
          return existing;
        }
      }
      throw error;
    }

    // Thread messages are not broadcast to the group. They target the Agent
    // currently assigned to the Thread's task; plain Threads (no active task)
    // have no Agent subscriber.
    let threadTask: TaskRow | null = null;
    if (thread) {
      const candidates = db
        .select()
        .from(tasks)
        .where(eq(tasks.threadId, thread.id))
        .orderBy(desc(tasks.createdAt))
        .all();
      threadTask =
        candidates.find(
          (task) =>
            task.assignedAgentId !== null &&
            !["succeeded", "failed", "cancelled"].includes(task.status),
        ) ?? null;
    }

    const event = appendEvent(db, {
      type: "message.created",
      actor: input.actor,
      groupId: input.groupId,
      threadId: input.threadId ?? null,
      taskId: threadTask?.id ?? null,
      payload: {
        messageId: id,
        senderType: input.actor.type,
        senderId: input.actor.id,
        content,
        clientMessageId,
        rootMessageId: rootId,
        replyToMessageId: parent?.id ?? null,
        threadId: thread?.id ?? null,
        taskId: threadTask?.id ?? null,
        hop,
        seq,
      },
      createdAt: now,
    });
    const saved = db.select().from(messages).where(eq(messages.id, id)).get()!;
    const decision = decideParticipation(ctx, db, {
      group,
      message: saved,
      presenceTtlMs: input.presenceTtlMs ?? AGENT_PRESENCE_TTL_MS,
    });
    if (
      decision.reason === "hop_limit" ||
      decision.reason === "reply_budget" ||
      decision.reason === "mode_disabled" ||
      decision.reason === "token_budget"
    ) {
      recordParticipationStop(db, {
        groupId: input.groupId,
        message: saved,
        reason: decision.reason,
        agentId: input.actor.type === "agent" ? input.actor.id : null,
        createdAt: now,
      });
    }
    let recipients = decision.agentIds;
    if (saved.threadId === null && recipients.length > 0) {
      const displayNames = new Map(
        db
          .select({ id: agents.id, displayName: agents.displayName })
          .from(agents)
          .where(inArray(agents.id, recipients))
          .all()
          .map((row) => [row.id, row.displayName]),
      );
      recipients = recipients.filter(
        (agentId) =>
          !isAgentDeferred(db, {
            agentId,
            displayName: displayNames.get(agentId) ?? agentId,
            groupId: input.groupId,
            message: saved,
            content,
            now,
          }),
      );
    }
    for (const agentId of recipients) {
      enqueueDelivery(db, {
        agentId,
        eventId: event.id,
        createdAt: now,
        deliveryMode: getAgentBinding(db, agentId, input.groupId)?.deliveryMode ?? null,
      });
    }
    if (threadTask?.assignedAgentId && threadTask.assignedAgentId !== input.actor.id) {
      const assignee = db
        .select()
        .from(agents)
        .where(eq(agents.id, threadTask.assignedAgentId))
        .get();
      if (
        assignee &&
        assignee.status !== "disabled" &&
        isGroupMember(db, threadTask.groupId, "agent", assignee.id) &&
        (threadTask.maxTokens === null || taskUsageTotal(db, threadTask.id) < threadTask.maxTokens)
      ) {
        enqueueDelivery(db, {
          agentId: assignee.id,
          eventId: event.id,
          createdAt: now,
          deliveryMode: getAgentBinding(db, assignee.id, threadTask.groupId)?.deliveryMode ?? null,
        });
      }
    }
    return saved;
  });
}

export interface ListMessagesInput {
  groupId: string;
  viewer: Actor;
  limit?: number;
  /** Legacy forward cursor (ascending). */
  cursor?: number;
  /** Load the page immediately before this seq (newest-first paging). */
  before?: number;
}

export function listMessages(
  ctx: RoomContext,
  input: ListMessagesInput,
): { items: MessageRow[]; nextCursor: number | null; eventCursor: number } {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  requireGroupMember(ctx.db, input.groupId, input.viewer);
  const newestFirst = input.before !== undefined || input.cursor === undefined;
  const { items, nextCursor, eventCursor } = ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    const conditions = [
      eq(messages.groupId, input.groupId),
      isNull(messages.threadId),
      isNull(messages.deletedAt),
    ];
    if (input.before !== undefined) {
      conditions.push(lt(messages.seq, input.before));
    } else {
      conditions.push(gt(messages.seq, input.cursor ?? 0));
    }
    const rows = db
      .select()
      .from(messages)
      .where(and(...conditions))
      .orderBy(newestFirst ? desc(messages.seq) : asc(messages.seq))
      .limit(limit)
      .all();
    const page = newestFirst ? [...rows].reverse() : rows;
    const cursorRow = db
      .select({ value: max(events.seq) })
      .from(events)
      .where(eq(events.groupId, input.groupId))
      .get();
    return {
      items: page,
      // Newest-first pages return the oldest seq of this page; legacy ascending
      // pages return the newest one.
      nextCursor:
        rows.length === limit
          ? newestFirst
            ? (page[0]?.seq ?? null)
            : (page.at(-1)?.seq ?? null)
          : null,
      eventCursor: cursorRow?.value ?? 0,
    };
  });
  return { items, nextCursor, eventCursor };
}

export interface ListThreadMessagesInput {
  threadId: string;
  viewer: Actor;
  limit?: number;
  cursor?: number;
  before?: number;
}

export function listThreadMessages(
  ctx: RoomContext,
  input: ListThreadMessagesInput,
): { items: MessageRow[]; nextCursor: number | null } {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const thread = ctx.db.select().from(threads).where(eq(threads.id, input.threadId)).get();
  if (!thread) throw new NotFoundError(`thread ${input.threadId} not found`);
  requireGroupMember(ctx.db, thread.groupId, input.viewer);
  const conditions = [eq(messages.threadId, input.threadId), isNull(messages.deletedAt)];
  if (input.before !== undefined) conditions.push(lt(messages.seq, input.before));
  else conditions.push(gt(messages.seq, input.cursor ?? 0));
  const newestFirst = input.before !== undefined || input.cursor === undefined;
  const rows = ctx.db
    .select()
    .from(messages)
    .where(and(...conditions))
    .orderBy(newestFirst ? desc(messages.seq) : asc(messages.seq))
    .limit(limit)
    .all();
  const items = newestFirst ? [...rows].reverse() : rows;
  return {
    items,
    nextCursor:
      rows.length === limit
        ? newestFirst
          ? (items[0]?.seq ?? null)
          : (items.at(-1)?.seq ?? null)
        : null,
  };
}

/**
 * Thread history for the Agent assigned to the Thread's task. The assignment is
 * the authorization boundary: an Agent can reload its own task context after a
 * reconnect even without going through the user-facing REST API.
 */
export function listThreadMessagesForAgent(
  ctx: RoomContext,
  input: {
    agentId: string;
    threadId: string;
    limit?: number;
    cursor?: number;
    before?: number;
  },
): { items: MessageRow[]; nextCursor: number | null } {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const thread = ctx.db.select().from(threads).where(eq(threads.id, input.threadId)).get();
  if (!thread) throw new NotFoundError(`thread ${input.threadId} not found`);
  if (!isGroupMember(ctx.db, thread.groupId, "agent", input.agentId)) {
    throw new ForbiddenError(`agent ${input.agentId} is not a member of group ${thread.groupId}`);
  }
  const assignment = ctx.db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.threadId, thread.id), eq(tasks.assignedAgentId, input.agentId)))
    .get();
  if (!assignment) {
    throw new ForbiddenError(`agent ${input.agentId} is not assigned to thread ${thread.id}`);
  }
  const conditions = [eq(messages.threadId, thread.id), isNull(messages.deletedAt)];
  if (input.before !== undefined) conditions.push(lt(messages.seq, input.before));
  else conditions.push(gt(messages.seq, input.cursor ?? 0));
  const newestFirst = input.before !== undefined || input.cursor === undefined;
  const rows = ctx.db
    .select()
    .from(messages)
    .where(and(...conditions))
    .orderBy(newestFirst ? desc(messages.seq) : asc(messages.seq))
    .limit(limit)
    .all();
  const items = newestFirst ? [...rows].reverse() : rows;
  return {
    items,
    nextCursor:
      rows.length === limit
        ? newestFirst
          ? (items[0]?.seq ?? null)
          : (items.at(-1)?.seq ?? null)
        : null,
  };
}

export function getMessage(
  ctx: RoomContext,
  input: { messageId: string; viewer: Actor },
): MessageRow {
  const message = ctx.db.select().from(messages).where(eq(messages.id, input.messageId)).get();
  if (!message) throw new NotFoundError(`message ${input.messageId} not found`);
  requireGroupMember(ctx.db, message.groupId, input.viewer);
  return message;
}

/** Soft-deletes a message. Senders delete their own; group managers delete any. */
export function deleteMessage(
  ctx: RoomContext,
  input: { messageId: string; actor: Actor; reason?: string | null },
): MessageRow {
  const message = ctx.db.select().from(messages).where(eq(messages.id, input.messageId)).get();
  if (!message) throw new NotFoundError(`message ${input.messageId} not found`);
  requireGroupMember(ctx.db, message.groupId, input.actor);
  // Deleting a message is a write: readonly users cannot erase history even
  // when they authored the message.
  requireWritableActor(ctx.db, input.actor);
  requireActiveGroup(ctx.db, message.groupId);
  const isSender = message.senderType === input.actor.type && message.senderId === input.actor.id;
  if (!isSender) {
    if (input.actor.type === "agent") {
      throw new ForbiddenError("agents can only delete their own messages");
    }
    requireGroupManager(ctx.db, message.groupId, input.actor);
  }
  if (message.deletedAt !== null) return message;
  const now = ctx.now();
  return ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.update(messages).set({ deletedAt: now }).where(eq(messages.id, message.id)).run();
    appendEvent(db, {
      type: "message.deleted",
      actor: input.actor,
      groupId: message.groupId,
      threadId: message.threadId,
      payload: {
        messageId: message.id,
        threadId: message.threadId,
        senderType: message.senderType,
        senderId: message.senderId,
        reason: input.reason ?? null,
      },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: input.actor.type,
      actorId: input.actor.id,
      action: "message.delete",
      targetType: "message",
      targetId: message.id,
      metadata: {
        groupId: message.groupId,
        threadId: message.threadId,
        senderType: message.senderType,
        senderId: message.senderId,
      },
      createdAt: now,
    });
    return db.select().from(messages).where(eq(messages.id, message.id)).get()!;
  });
}

export function getGroupMessageRow(
  ctx: RoomContext,
  groupId: string,
  messageId: string,
): MessageRow {
  const message = ctx.db.select().from(messages).where(eq(messages.id, messageId)).get();
  if (!message) throw new NotFoundError(`message ${messageId} not found`);
  if (message.groupId !== groupId)
    throw new ValidationError("message belongs to a different group");
  if (message.threadId !== null)
    throw new ValidationError("source message must belong to the group stream");
  if (message.deletedAt !== null) throw new ValidationError("source message is deleted");
  return message;
}
