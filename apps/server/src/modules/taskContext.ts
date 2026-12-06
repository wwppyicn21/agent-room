import { and, asc, eq, sql } from "drizzle-orm";
import {
  agentUsage,
  taskBriefs,
  taskFindings,
  tasks,
  threads,
  workspaces,
  type TaskBriefRow,
  type TaskFindingRow,
  type TaskRow,
} from "@room/database";
import { newId } from "@room/protocol";
import type { RoomContext, RoomDb } from "./context.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors.js";
import type { Actor } from "./permissions.js";
import { requireActiveGroup, requireGroupManager, requireGroupMember } from "./permissions.js";

export interface TaskTokenUsage {
  native: number;
  estimated: number;
  total: number;
  limit: number | null;
}

export function taskUsageBreakdown(
  db: RoomDb,
  taskId: string,
  limit: number | null,
): TaskTokenUsage {
  const row = db
    .select({
      total: sql<number>`coalesce(sum(${agentUsage.totalTokens}), 0)`,
      estimated: sql<number>`coalesce(sum(CASE WHEN ${agentUsage.estimated} = 1 THEN ${agentUsage.totalTokens} ELSE 0 END), 0)`,
    })
    .from(agentUsage)
    .where(eq(agentUsage.taskId, taskId))
    .get();
  const total = Number(row?.total ?? 0);
  const estimated = Number(row?.estimated ?? 0);
  return { native: total - estimated, estimated, total, limit };
}

export function taskUsageTotal(db: RoomDb, taskId: string): number {
  const row = db
    .select({ total: sql<number>`coalesce(sum(${agentUsage.totalTokens}), 0)` })
    .from(agentUsage)
    .where(eq(agentUsage.taskId, taskId))
    .get();
  return Number(row?.total ?? 0);
}

function taskForViewer(ctx: RoomContext, taskId: string, viewer: Actor): TaskRow {
  const task = ctx.db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task) throw new NotFoundError(`task ${taskId} not found`);
  if (viewer.type === "agent") {
    requireGroupMember(ctx.db, task.groupId, viewer);
    if (task.assignedAgentId !== viewer.id) {
      throw new ForbiddenError("agents may only read tasks assigned to them");
    }
    return task;
  }
  requireGroupMember(ctx.db, task.groupId, viewer);
  return task;
}

export function getTaskBrief(
  ctx: RoomContext,
  input: { taskId: string; viewer: Actor },
): TaskBriefRow | null {
  taskForViewer(ctx, input.taskId, input.viewer);
  return ctx.db.select().from(taskBriefs).where(eq(taskBriefs.taskId, input.taskId)).get() ?? null;
}

export function upsertTaskBrief(
  ctx: RoomContext,
  input: {
    taskId: string;
    actorUserId: string;
    goal: string;
    context?: string | null;
    acceptance?: string | null;
    constraints?: string | null;
  },
): TaskBriefRow {
  const task = ctx.db.select().from(tasks).where(eq(tasks.id, input.taskId)).get();
  if (!task) throw new NotFoundError(`task ${input.taskId} not found`);
  requireGroupManager(ctx.db, task.groupId, { type: "user", id: input.actorUserId });
  requireActiveGroup(ctx.db, task.groupId);
  const goal = input.goal.trim();
  if (!goal || goal.length > 2000) throw new ValidationError("goal must be 1-2000 characters");
  const context = input.context?.trim() || null;
  const acceptance = input.acceptance?.trim() || null;
  const constraints = input.constraints?.trim() || null;
  for (const [name, value] of [
    ["context", context],
    ["acceptance", acceptance],
    ["constraints", constraints],
  ] as const) {
    if (value !== null && value.length > 8000) {
      throw new ValidationError(`${name} must be at most 8000 characters`);
    }
  }
  const now = ctx.now();
  const existing = ctx.db.select().from(taskBriefs).where(eq(taskBriefs.taskId, task.id)).get();
  if (existing) {
    ctx.db
      .update(taskBriefs)
      .set({
        goal,
        context,
        acceptance,
        constraints,
        updatedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .where(eq(taskBriefs.taskId, task.id))
      .run();
  } else {
    ctx.db
      .insert(taskBriefs)
      .values({
        taskId: task.id,
        goal,
        context,
        acceptance,
        constraints,
        updatedByUserId: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
  return ctx.db.select().from(taskBriefs).where(eq(taskBriefs.taskId, task.id)).get()!;
}

export function listTaskFindings(
  ctx: RoomContext,
  input: { taskId: string; viewer: Actor; limit?: number },
): TaskFindingRow[] {
  taskForViewer(ctx, input.taskId, input.viewer);
  return ctx.db
    .select()
    .from(taskFindings)
    .where(eq(taskFindings.taskId, input.taskId))
    .orderBy(asc(taskFindings.createdAt), asc(taskFindings.id))
    .limit(Math.min(Math.max(input.limit ?? 50, 1), 200))
    .all();
}

function sameFinding(
  row: TaskFindingRow,
  input: {
    agentId: string;
    kind: "finding" | "artifact";
    summary: string;
    detail: string | null;
    uri: string | null;
  },
): boolean {
  return (
    row.agentId === input.agentId &&
    row.kind === input.kind &&
    row.summary === input.summary &&
    (row.detail ?? null) === input.detail &&
    (row.uri ?? null) === input.uri
  );
}

export function addTaskFinding(
  ctx: RoomContext,
  input: {
    taskId: string;
    agentId: string;
    kind: "finding" | "artifact";
    summary: string;
    detail?: string | null;
    uri?: string | null;
    idempotencyKey?: string | null;
  },
): TaskFindingRow {
  const task = ctx.db.select().from(tasks).where(eq(tasks.id, input.taskId)).get();
  if (!task) throw new NotFoundError(`task ${input.taskId} not found`);
  requireGroupMember(ctx.db, task.groupId, { type: "agent", id: input.agentId });
  if (task.assignedAgentId !== input.agentId) {
    throw new ForbiddenError("only the assigned agent may add findings");
  }
  const summary = input.summary.trim();
  if (!summary || summary.length > 500) {
    throw new ValidationError("summary must be 1-500 characters");
  }
  const detail = input.detail?.trim() || null;
  const uri = input.uri?.trim() || null;
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey !== null && idempotencyKey.length > 200) {
    throw new ValidationError("idempotencyKey must be at most 200 characters");
  }
  if (detail !== null && detail.length > 8000) {
    throw new ValidationError("detail must be at most 8000 characters");
  }
  if (uri !== null && uri.length > 1000) {
    throw new ValidationError("uri must be at most 1000 characters");
  }
  const payload = { agentId: input.agentId, kind: input.kind, summary, detail, uri };
  if (idempotencyKey !== null) {
    const existing = ctx.db
      .select()
      .from(taskFindings)
      .where(
        and(eq(taskFindings.taskId, input.taskId), eq(taskFindings.idempotencyKey, idempotencyKey)),
      )
      .get();
    if (existing) {
      if (sameFinding(existing, payload)) return existing;
      throw new ConflictError("idempotencyKey was already used for a different finding");
    }
  }
  if (["succeeded", "failed", "cancelled"].includes(task.status)) {
    throw new ConflictError("task is already terminal");
  }
  const row: TaskFindingRow = {
    id: newId("tfd"),
    taskId: input.taskId,
    agentId: input.agentId,
    kind: input.kind,
    summary,
    detail,
    uri,
    idempotencyKey,
    createdAt: ctx.now(),
  };
  const result = ctx.db.insert(taskFindings).values(row).onConflictDoNothing().run();
  if (result.changes === 0 && idempotencyKey !== null) {
    const existing = ctx.db
      .select()
      .from(taskFindings)
      .where(
        and(eq(taskFindings.taskId, input.taskId), eq(taskFindings.idempotencyKey, idempotencyKey)),
      )
      .get();
    if (existing && sameFinding(existing, payload)) return existing;
    if (existing)
      throw new ConflictError("idempotencyKey was already used for a different finding");
  }
  return row;
}

export interface TaskContextView {
  task: TaskRow;
  thread: { id: string; title: string; status: string } | null;
  brief: TaskBriefRow | null;
  findings: TaskFindingRow[];
  tokenUsage: TaskTokenUsage;
  workspace: { id: string; name: string } | null;
}

export function getTaskContext(
  ctx: RoomContext,
  input: { taskId: string; viewer: Actor },
): TaskContextView {
  const task = taskForViewer(ctx, input.taskId, input.viewer);
  const thread = task.threadId
    ? (ctx.db
        .select({ id: threads.id, title: threads.title, status: threads.status })
        .from(threads)
        .where(eq(threads.id, task.threadId))
        .get() ?? null)
    : null;
  const brief =
    ctx.db.select().from(taskBriefs).where(eq(taskBriefs.taskId, task.id)).get() ?? null;
  const findings = listTaskFindings(ctx, { taskId: task.id, viewer: input.viewer });
  const workspace = task.workspaceId
    ? (ctx.db
        .select({ id: workspaces.id, name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, task.workspaceId))
        .get() ?? null)
    : null;
  return {
    task,
    thread,
    brief,
    findings,
    tokenUsage: taskUsageBreakdown(ctx.db, task.id, task.maxTokens ?? null),
    workspace,
  };
}
