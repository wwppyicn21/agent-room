import { eq } from "drizzle-orm";
import { agentDeliveries, agentUsage, tasks } from "@room/database";
import { newId } from "@room/protocol";
import { describe, expect, it } from "vitest";
import { addMember, createTaskFromMessage, removeMember } from "../src/modules/index.js";
import { postMessage } from "../src/modules/messages.js";
import {
  addTaskFinding,
  getTaskBrief,
  getTaskContext,
  listTaskFindings,
  taskUsageTotal,
  upsertTaskBrief,
} from "../src/modules/taskContext.js";
import { ConflictError, ForbiddenError } from "../src/modules/errors.js";
import { taskFindings } from "@room/database";
import { markAgentOnline, seedAgent, seedGroup, seedUser, createTestRoom } from "./helpers.js";

function setup() {
  const room = createTestRoom();
  const owner = seedUser(room.ctx, "owner", "owner");
  const group = seedGroup(room.ctx, owner);
  const alpha = seedAgent(room.ctx, owner, "alpha");
  const beta = seedAgent(room.ctx, owner, "beta");
  addMember(room.ctx, { groupId: group, actorUserId: owner, memberType: "agent", memberId: alpha });
  addMember(room.ctx, { groupId: group, actorUserId: owner, memberType: "agent", memberId: beta });
  markAgentOnline(room.ctx, alpha);
  const source = postMessage(room.ctx, {
    groupId: group,
    actor: { type: "user", id: owner },
    content: "build it",
  });
  const created = createTaskFromMessage(room.ctx, {
    groupId: group,
    sourceMessageId: source.id,
    title: "Build",
    assignedAgentId: alpha,
    createdByUserId: owner,
  });
  return { room, owner, group, alpha, beta, source, task: created.task };
}

describe("task brief, findings and budget", () => {
  it("lets a manager write a brief and the assigned agent read the context", () => {
    const { room, owner, group, alpha, task } = setup();
    const brief = upsertTaskBrief(room.ctx, {
      taskId: task.id,
      actorUserId: owner,
      goal: "Ship the release",
      acceptance: "Checklist exists",
      constraints: "No downtime",
    });
    expect(brief.goal).toBe("Ship the release");
    const context = getTaskContext(room.ctx, {
      taskId: task.id,
      viewer: { type: "agent", id: alpha },
    });
    expect(context.brief?.acceptance).toBe("Checklist exists");
    expect(context.thread?.id).toBe(task.threadId);
    expect(context.task.maxTokens).toBeNull();
    expect(
      getTaskBrief(room.ctx, { taskId: task.id, viewer: { type: "user", id: owner } }),
    ).toBeTruthy();
    expect(group).toBeTruthy();
  });

  it("rejects task context for an unassigned agent", () => {
    const { room, beta, task } = setup();
    expect(() =>
      getTaskContext(room.ctx, { taskId: task.id, viewer: { type: "agent", id: beta } }),
    ).toThrow();
  });

  it("revokes task context access after the agent leaves the group", () => {
    const { room, owner, group, alpha, task } = setup();
    upsertTaskBrief(room.ctx, {
      taskId: task.id,
      actorUserId: owner,
      goal: "Ship the release",
    });
    addTaskFinding(room.ctx, {
      taskId: task.id,
      agentId: alpha,
      kind: "finding",
      summary: "initial finding",
    });
    const before = room.ctx.db.select().from(taskFindings).all().length;
    removeMember(room.ctx, {
      groupId: group,
      actorUserId: owner,
      memberType: "agent",
      memberId: alpha,
    });
    const viewer = { type: "agent" as const, id: alpha };
    expect(() => getTaskContext(room.ctx, { taskId: task.id, viewer })).toThrow(ForbiddenError);
    expect(() => getTaskBrief(room.ctx, { taskId: task.id, viewer })).toThrow(ForbiddenError);
    expect(() => listTaskFindings(room.ctx, { taskId: task.id, viewer })).toThrow(ForbiddenError);
    expect(() =>
      addTaskFinding(room.ctx, {
        taskId: task.id,
        agentId: alpha,
        kind: "finding",
        summary: "after removal",
      }),
    ).toThrow(ForbiddenError);
    expect(room.ctx.db.select().from(taskFindings).all()).toHaveLength(before);
    const stored = room.ctx.db.select().from(tasks).where(eq(tasks.id, task.id)).get();
    expect(stored?.assignedAgentId).toBe(alpha);
  });

  it("records findings and artifacts from the assignee only", () => {
    const { room, alpha, beta, task } = setup();
    const finding = addTaskFinding(room.ctx, {
      taskId: task.id,
      agentId: alpha,
      kind: "finding",
      summary: "Found the flaky test",
      detail: "It times out under load.",
    });
    expect(finding.summary).toContain("flaky");
    expect(() =>
      addTaskFinding(room.ctx, {
        taskId: task.id,
        agentId: beta,
        kind: "finding",
        summary: "nope",
      }),
    ).toThrow();
    const context = getTaskContext(room.ctx, {
      taskId: task.id,
      viewer: { type: "agent", id: alpha },
    });
    expect(context.findings).toHaveLength(1);
  });

  it("returns the same finding for a repeated idempotency key", () => {
    const { room, alpha, task } = setup();
    const first = addTaskFinding(room.ctx, {
      taskId: task.id,
      agentId: alpha,
      kind: "finding",
      summary: "Checklist exists",
      idempotencyKey: "evt_1:1",
    });
    const second = addTaskFinding(room.ctx, {
      taskId: task.id,
      agentId: alpha,
      kind: "finding",
      summary: "Checklist exists",
      idempotencyKey: "evt_1:1",
    });
    expect(second.id).toBe(first.id);
    expect(room.ctx.db.select().from(taskFindings).all()).toHaveLength(1);

    room.ctx.db.update(tasks).set({ status: "succeeded" }).where(eq(tasks.id, task.id)).run();
    const replay = addTaskFinding(room.ctx, {
      taskId: task.id,
      agentId: alpha,
      kind: "finding",
      summary: "Checklist exists",
      idempotencyKey: "evt_1:1",
    });
    expect(replay.id).toBe(first.id);
    expect(() =>
      addTaskFinding(room.ctx, {
        taskId: task.id,
        agentId: alpha,
        kind: "finding",
        summary: "different payload",
        idempotencyKey: "evt_1:1",
      }),
    ).toThrow(ConflictError);
  });

  it("delivers thread messages while the task cap is null or usage is below it", () => {
    const { room, owner, group, task } = setup();
    const source = postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "more",
    });
    room.ctx.db
      .insert(agentUsage)
      .values({
        id: newId("usg"),
        deliveryId: null,
        agentId: task.assignedAgentId!,
        groupId: group,
        messageId: source.id,
        rootMessageId: source.id,
        taskId: task.id,
        sessionId: null,
        model: null,
        promptTokens: 3,
        completionTokens: 2,
        totalTokens: 5,
        cachedTokens: 0,
        estimated: true,
        source: "estimated",
        createdAt: room.ctx.now(),
      })
      .run();
    const before = room.ctx.db.select().from(agentDeliveries).all().length;
    postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "thread update with null cap",
      threadId: task.threadId!,
    });
    expect(room.ctx.db.select().from(agentDeliveries).all().length).toBe(before + 1);
    room.ctx.db.update(tasks).set({ maxTokens: 20 }).where(eq(tasks.id, task.id)).run();
    postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "thread update below cap",
      threadId: task.threadId!,
    });
    expect(room.ctx.db.select().from(agentDeliveries).all().length).toBe(before + 2);
  });

  it("counts usage against the task budget", () => {
    const { room, owner, group, alpha, task } = setup();
    room.ctx.db.update(tasks).set({ maxTokens: 10 }).where(eq(tasks.id, task.id)).run();
    const source = postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "more",
    });
    room.ctx.db
      .insert(agentUsage)
      .values({
        id: newId("usg"),
        deliveryId: null,
        agentId: alpha,
        groupId: group,
        messageId: source.id,
        rootMessageId: source.id,
        taskId: task.id,
        sessionId: null,
        model: null,
        promptTokens: 8,
        completionTokens: 4,
        totalTokens: 12,
        cachedTokens: 0,
        estimated: true,
        source: "estimated",
        createdAt: room.ctx.now(),
      })
      .run();
    expect(taskUsageTotal(room.ctx.db, task.id)).toBe(12);
    const context = getTaskContext(room.ctx, {
      taskId: task.id,
      viewer: { type: "agent", id: alpha },
    });
    expect(context.tokenUsage).toEqual({ native: 0, estimated: 12, total: 12, limit: 10 });
    const before = room.ctx.db.select().from(agentDeliveries).all().length;
    postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "thread update",
      threadId: task.threadId!,
    });
    const after = room.ctx.db.select().from(agentDeliveries).all().length;
    expect(after).toBe(before);
  });
});
