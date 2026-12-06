import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@room/config";
import {
  agentDeliveries,
  agentKeys,
  agentSessions,
  type DatabaseHandle,
  events,
  migrationsFolder,
  openDatabase,
  tasks,
} from "@room/database";
import { eq } from "drizzle-orm";
import { newId } from "@room/protocol";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { registerAgent } from "../src/modules/agents.js";
import { createRoomContext, type RoomContext } from "../src/modules/context.js";
import { addMember, createGroup, removeMember } from "../src/modules/groups.js";
import { createUser } from "../src/modules/users.js";
import { postMessage } from "../src/modules/messages.js";
import { createTaskFromMessage } from "../src/modules/tasks.js";
import { taskFindings } from "@room/database";

interface Harness {
  app: FastifyInstance;
  database: DatabaseHandle;
  ctx: RoomContext;
  directory: string;
  owner: string;
}

const open: Harness[] = [];

async function setup(): Promise<Harness> {
  const directory = mkdtempSync(join(tmpdir(), "room-http-"));
  const database = openDatabase({ path: join(directory, "room.db"), migrationsFolder });
  const ctx = createRoomContext(database);
  const owner = createUser(ctx, {
    displayName: "owner",
    role: "owner",
    email: "owner@example.com",
  }).id;
  const app = await buildApp({
    config: loadConfig({ LOG_LEVEL: "silent", AUTH_MODE: "dev" }),
    database,
  });
  const harness = { app, database, ctx, directory, owner };
  open.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of open.splice(0)) {
    await harness.app.close();
    harness.database.close();
    rmSync(harness.directory, { recursive: true, force: true });
  }
});

function agentToken(ctx: RoomContext, agentId: string): string {
  const token = `agt_${newId("tkt")}`;
  const keyId = newId("key");
  const now = ctx.now();
  ctx.db
    .insert(agentKeys)
    .values({
      id: keyId,
      agentId,
      publicKey: `pem-${keyId}`,
      fingerprint: `fp-${keyId}`,
      createdAt: now,
    })
    .run();
  ctx.db
    .insert(agentSessions)
    .values({
      id: newId("ses"),
      agentId,
      keyId,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      createdAt: now,
      expiresAt: now + 3_600_000,
      lastSeenAt: now,
    })
    .run();
  return token;
}

describe("M5 REST surface", () => {
  it("requires a user session and creates a group", async () => {
    const { app, owner } = await setup();
    const unauth = await app.inject({ method: "GET", url: "/api/v1/groups" });
    expect(unauth.statusCode).toBe(401);

    const created = await app.inject({
      method: "POST",
      url: "/api/v1/groups",
      headers: { "x-dev-user-id": owner },
      payload: { name: "m5-http" },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().group.name).toBe("m5-http");

    const listed = await app.inject({
      method: "GET",
      url: "/api/v1/groups",
      headers: { "x-dev-user-id": owner },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().groups).toHaveLength(1);
  });

  it("isolates thread messages from the group stream", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "g", createdByUserId: owner }).id;
    const headers = { "x-dev-user-id": owner };

    const source = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/messages`,
      headers,
      payload: { content: "source message" },
    });
    expect(source.statusCode).toBe(201);
    const messageId = source.json().message.id;

    const thread = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/threads`,
      headers,
      payload: { sourceMessageId: messageId, title: "thread" },
    });
    expect(thread.statusCode).toBe(201);
    const threadId = thread.json().thread.id;

    const inThread = await app.inject({
      method: "POST",
      url: `/api/v1/threads/${threadId}/messages`,
      headers,
      payload: { content: "inside thread" },
    });
    expect(inThread.statusCode).toBe(201);

    const groupStream = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/messages`,
      headers,
    });
    expect(groupStream.json().items.map((m: { content: string }) => m.content)).toEqual([
      "source message",
    ]);

    const threadStream = await app.inject({
      method: "GET",
      url: `/api/v1/threads/${threadId}/messages`,
      headers,
    });
    expect(threadStream.json().items.map((m: { content: string }) => m.content)).toEqual([
      "inside thread",
    ]);

    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/threads/${threadId}`,
      headers,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().messageCount).toBe(1);
    expect(detail.json().sourceMessage.id).toBe(messageId);

    const events = await app.inject({
      method: "GET",
      url: `/api/v1/threads/${threadId}/events`,
      headers,
    });
    expect(events.json().items.length).toBeGreaterThan(0);
  });

  it("drives the task lifecycle through REST with an agent bearer token", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "g", createdByUserId: owner }).id;
    const agentId = registerAgent(ctx, {
      displayName: "agent",
      runtime: "test",
      actorUserId: owner,
    }).id;
    addMember(ctx, {
      groupId,
      actorUserId: owner,
      memberType: "agent",
      memberId: agentId,
    });
    const token = agentToken(ctx, agentId);
    const headers = { "x-dev-user-id": owner };

    const source = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/messages`,
      headers,
      payload: { content: "do it" },
    });
    const messageId = source.json().message.id;

    const created = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/tasks`,
      headers,
      payload: { sourceMessageId: messageId, title: "task", assignedAgentId: agentId },
    });
    expect(created.statusCode).toBe(201);
    const taskId = created.json().task.id;
    expect(created.json().threadId).toMatch(/^thr_/);

    const started = await app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/start`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(started.statusCode).toBe(200);
    expect(started.json().task.status).toBe("running");

    const closeActive = await app.inject({
      method: "POST",
      url: `/api/v1/threads/${created.json().threadId}/close`,
      headers,
    });
    expect(closeActive.statusCode).toBe(409);

    const progress = await app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/progress`,
      headers: { authorization: `Bearer ${token}` },
      payload: { percent: 50, stage: "half" },
    });
    expect(progress.statusCode).toBe(200);

    const approval = await app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/approvals`,
      headers: { authorization: `Bearer ${token}` },
      payload: { title: "ship it?" },
    });
    expect(approval.statusCode).toBe(201);
    const approvalId = approval.json().approval.id;

    const approved = await app.inject({
      method: "POST",
      url: `/api/v1/approvals/${approvalId}/approve`,
      headers,
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().task.status).toBe("running");

    const completed = await app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/complete`,
      headers: { authorization: `Bearer ${token}` },
      payload: { outcome: "succeeded", summary: "done", result: "artifact" },
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json().task.status).toBe("succeeded");

    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/tasks/${taskId}`,
      headers,
    });
    expect(detail.json().task.result).toBe("artifact");
  });

  it("pages threads with an opaque cursor and rejects invalid cursors", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "g", createdByUserId: owner }).id;
    const headers = { "x-dev-user-id": owner };
    for (let index = 0; index < 3; index += 1) {
      const source = await app.inject({
        method: "POST",
        url: `/api/v1/groups/${groupId}/messages`,
        headers,
        payload: { content: `source ${index}` },
      });
      const thread = await app.inject({
        method: "POST",
        url: `/api/v1/groups/${groupId}/threads`,
        headers,
        payload: { sourceMessageId: source.json().message.id, title: `thread ${index}` },
      });
      expect(thread.statusCode).toBe(201);
    }
    const first = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/threads?limit=2`,
      headers,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().items).toHaveLength(2);
    expect(first.json().nextCursor).toBe(first.json().items[1].id);
    const second = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/threads?limit=2&cursor=${first.json().nextCursor}`,
      headers,
    });
    expect(second.json().items).toHaveLength(1);
    expect(second.json().nextCursor).toBeNull();
    const invalid = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/threads?cursor=thr_missing`,
      headers,
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("rejects approval decisions from ordinary members and bad transitions", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "g", createdByUserId: owner }).id;
    const member = createUser(ctx, {
      displayName: "member",
      role: "member",
      actorUserId: owner,
    }).id;
    addMember(ctx, { groupId, actorUserId: owner, memberType: "user", memberId: member });
    const agentId = registerAgent(ctx, {
      displayName: "agent",
      runtime: "test",
      actorUserId: owner,
    }).id;
    addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    const token = agentToken(ctx, agentId);
    const headers = { "x-dev-user-id": owner };

    const source = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/messages`,
      headers,
      payload: { content: "go" },
    });
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/tasks`,
      headers,
      payload: { sourceMessageId: source.json().message.id, title: "t", assignedAgentId: agentId },
    });
    const taskId = created.json().task.id;

    const illegalPause = await app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/pause`,
      headers,
    });
    expect(illegalPause.statusCode).toBe(409);

    await app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/start`,
      headers: { authorization: `Bearer ${token}` },
    });
    const approval = await app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/approvals`,
      headers: { authorization: `Bearer ${token}` },
      payload: { title: "ok?" },
    });
    const approvalId = approval.json().approval.id;

    const memberDecision = await app.inject({
      method: "POST",
      url: `/api/v1/approvals/${approvalId}/approve`,
      headers: { "x-dev-user-id": member },
    });
    expect(memberDecision.statusCode).toBe(403);
  });
});

describe("M5 review round 2 REST surface", () => {
  it("delivers Thread messages to the assigned Agent and exposes recovery endpoints", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "g", createdByUserId: owner }).id;
    const agentA = registerAgent(ctx, { displayName: "a", runtime: "test", actorUserId: owner }).id;
    const agentB = registerAgent(ctx, { displayName: "b", runtime: "test", actorUserId: owner }).id;
    for (const agentId of [agentA, agentB]) {
      addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    }
    const tokenA = agentToken(ctx, agentA);
    const tokenB = agentToken(ctx, agentB);
    const headers = { "x-dev-user-id": owner };

    const source = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/messages`,
      headers,
      payload: { content: "source" },
    });
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/tasks`,
      headers,
      payload: {
        sourceMessageId: source.json().message.id,
        title: "task",
        assignedAgentId: agentA,
      },
    });
    expect(created.statusCode).toBe(201);
    const { task, threadId } = created.json();
    const started = await app.inject({
      method: "POST",
      url: `/api/v1/tasks/${task.id}/start`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(started.statusCode).toBe(200);

    const inThread = await app.inject({
      method: "POST",
      url: `/api/v1/threads/${threadId}/messages`,
      headers,
      payload: { content: "status?" },
    });
    expect(inThread.statusCode).toBe(201);
    const event = ctx.db
      .select()
      .from(events)
      .where(eq(events.threadId, threadId))
      .all()
      .filter((row) => row.type === "message.created")
      .at(-1)!;
    const deliveries = ctx.db
      .select()
      .from(agentDeliveries)
      .where(eq(agentDeliveries.eventId, event.id))
      .all();
    expect(deliveries.map((delivery) => delivery.agentId)).toEqual([agentA]);

    const recovery = await app.inject({
      method: "GET",
      url: "/api/v1/agent/tasks",
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(recovery.statusCode).toBe(200);
    expect(recovery.json().tasks.map((view: { task: { id: string } }) => view.task.id)).toEqual([
      task.id,
    ]);
    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/agent/tasks/${task.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(detail.json().run.status).toBe("running");
    expect(detail.json().thread.id).toBe(threadId);

    const history = await app.inject({
      method: "GET",
      url: `/api/v1/agent/threads/${threadId}/messages`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(history.statusCode).toBe(200);
    expect(history.json().items.map((message: { content: string }) => message.content)).toContain(
      "status?",
    );

    const otherAgentHistory = await app.inject({
      method: "GET",
      url: `/api/v1/agent/threads/${threadId}/messages`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(otherAgentHistory.statusCode).toBe(403);
    const otherAgentTask = await app.inject({
      method: "GET",
      url: `/api/v1/agent/tasks/${task.id}`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(otherAgentTask.statusCode).toBe(404);
  });

  it("enforces workspace permissions and the group boundary through REST", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "g", createdByUserId: owner }).id;
    const member = createUser(ctx, {
      displayName: "member",
      role: "member",
      actorUserId: owner,
    }).id;
    addMember(ctx, { groupId, actorUserId: owner, memberType: "user", memberId: member });
    const headers = { "x-dev-user-id": owner };

    const created = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/workspaces`,
      headers,
      payload: { name: "repo" },
    });
    expect(created.statusCode).toBe(201);
    const workspaceId = created.json().workspace.id;
    const duplicate = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/workspaces`,
      headers,
      payload: { name: "repo" },
    });
    expect(duplicate.statusCode).toBe(409);
    const memberCreate = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/workspaces`,
      headers: { "x-dev-user-id": member },
      payload: { name: "member-repo" },
    });
    expect(memberCreate.statusCode).toBe(403);
    const listed = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/workspaces`,
      headers,
    });
    expect(listed.json().workspaces).toHaveLength(1);

    const otherGroup = createGroup(ctx, { name: "other", createdByUserId: owner }).id;
    const otherWorkspace = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${otherGroup}/workspaces`,
      headers,
      payload: { name: "other-repo" },
    });
    const source = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/messages`,
      headers,
      payload: { content: "source" },
    });
    const crossGroup = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/tasks`,
      headers,
      payload: {
        sourceMessageId: source.json().message.id,
        title: "cross",
        workspaceId: otherWorkspace.json().workspace.id,
      },
    });
    expect(crossGroup.statusCode).toBe(400);
    const own = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}`,
      headers,
    });
    expect(own.statusCode).toBe(200);
  });
});

describe("M5 review fix 3 REST revocation", () => {
  it("hides a removed Agent's Group resources while keeping its other Groups", async () => {
    const { app, ctx, owner } = await setup();
    const groupA = createGroup(ctx, { name: "a", createdByUserId: owner }).id;
    const groupB = createGroup(ctx, { name: "b", createdByUserId: owner }).id;
    const agent = registerAgent(ctx, {
      displayName: "agent",
      runtime: "test",
      actorUserId: owner,
    }).id;
    for (const groupId of [groupA, groupB]) {
      addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agent });
    }
    const token = agentToken(ctx, agent);
    const headers = { "x-dev-user-id": owner };

    async function createTask(groupId: string, title: string): Promise<string> {
      const source = await app.inject({
        method: "POST",
        url: `/api/v1/groups/${groupId}/messages`,
        headers,
        payload: { content: `${title} source` },
      });
      const created = await app.inject({
        method: "POST",
        url: `/api/v1/groups/${groupId}/tasks`,
        headers,
        payload: { sourceMessageId: source.json().message.id, title, assignedAgentId: agent },
      });
      expect(created.statusCode).toBe(201);
      const started = await app.inject({
        method: "POST",
        url: `/api/v1/tasks/${created.json().task.id}/start`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(started.statusCode).toBe(200);
      return created.json().task.id as string;
    }

    const taskA = await createTask(groupA, "task-a");
    const taskB = await createTask(groupB, "task-b");

    removeMember(ctx, {
      groupId: groupA,
      actorUserId: owner,
      memberType: "agent",
      memberId: agent,
    });

    const listA = await app.inject({
      method: "GET",
      url: "/api/v1/agent/tasks",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listA.statusCode).toBe(200);
    expect(listA.json().tasks.map((view: { task: { id: string } }) => view.task.id)).toEqual([
      taskB,
    ]);

    const detailA = await app.inject({
      method: "GET",
      url: `/api/v1/agent/tasks/${taskA}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(detailA.statusCode).toBe(404);
    const detailB = await app.inject({
      method: "GET",
      url: `/api/v1/agent/tasks/${taskB}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(detailB.statusCode).toBe(200);

    const taskARow = ctx.db.select().from(tasks).where(eq(tasks.id, taskA)).get()!;
    expect(taskARow.status).toBe("cancelled");
    const threadA = taskARow.threadId!;
    const threadB = (
      await app.inject({
        method: "GET",
        url: `/api/v1/agent/tasks/${taskB}`,
        headers: { authorization: `Bearer ${token}` },
      })
    ).json().thread.id as string;

    const historyA = await app.inject({
      method: "GET",
      url: `/api/v1/agent/threads/${threadA}/messages`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(historyA.statusCode).toBe(403);
    expect(historyA.json().items).toBeUndefined();
    const historyB = await app.inject({
      method: "GET",
      url: `/api/v1/agent/threads/${threadB}/messages`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(historyB.statusCode).toBe(200);

    const writeAttempts = await Promise.all([
      app.inject({
        method: "POST",
        url: `/api/v1/tasks/${taskA}/start`,
        headers: { authorization: `Bearer ${token}` },
      }),
      app.inject({
        method: "POST",
        url: `/api/v1/tasks/${taskA}/progress`,
        headers: { authorization: `Bearer ${token}` },
        payload: { percent: 10 },
      }),
      app.inject({
        method: "POST",
        url: `/api/v1/tasks/${taskA}/complete`,
        headers: { authorization: `Bearer ${token}` },
        payload: { outcome: "succeeded", summary: "done" },
      }),
      app.inject({
        method: "POST",
        url: `/api/v1/tasks/${taskA}/approvals`,
        headers: { authorization: `Bearer ${token}` },
        payload: { title: "approve" },
      }),
    ]);
    for (const response of writeAttempts) expect(response.statusCode).toBe(403);
  });

  it("rejects invalid pagination and status filters with 400", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "filters", createdByUserId: owner }).id;
    const headers = { "x-dev-user-id": owner };
    const badLimit = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/messages?limit=abc`,
      headers,
    });
    expect(badLimit.statusCode).toBe(400);
    const badTaskStatus = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/tasks?status=bogus`,
      headers,
    });
    expect(badTaskStatus.statusCode).toBe(400);
    const badThreadStatus = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/threads?status=bogus`,
      headers,
    });
    expect(badThreadStatus.statusCode).toBe(400);
  });

  it("scopes member candidates to group managers", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "candidates", createdByUserId: owner }).id;
    const member = createUser(ctx, {
      displayName: "plain member",
      role: "member",
      actorUserId: owner,
    }).id;
    const outsiderId = createUser(ctx, {
      displayName: "outsider",
      role: "member",
      actorUserId: owner,
    }).id;
    addMember(ctx, { groupId, actorUserId: owner, memberType: "user", memberId: member });
    const forbidden = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/member-candidates?memberType=user`,
      headers: { "x-dev-user-id": member },
    });
    expect(forbidden.statusCode).toBe(403);
    const ok = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/member-candidates?memberType=user`,
      headers: { "x-dev-user-id": owner },
    });
    expect(ok.statusCode).toBe(200);
    const names = ok
      .json()
      .candidates.map((candidate: { displayName: string }) => candidate.displayName);
    expect(names).toContain("outsider");
    expect(names).not.toContain("plain member");
    expect(outsiderId).toMatch(/^usr_/);
  });

  it("accepts a case-insensitive bearer scheme for agent tokens", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "bearer", createdByUserId: owner }).id;
    const agentId = registerAgent(ctx, {
      displayName: "agent",
      runtime: "test",
      actorUserId: owner,
    }).id;
    addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    const token = agentToken(ctx, agentId);
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/agent/groups",
      headers: { authorization: `bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
  });

  it("serves a bounded group context with sender names and cursors", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "context", createdByUserId: owner }).id;
    const agentId = registerAgent(ctx, {
      displayName: "context-agent",
      runtime: "test",
      actorUserId: owner,
    }).id;
    addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    for (const content of ["one", "two", "three"]) {
      await app.inject({
        method: "POST",
        url: `/api/v1/groups/${groupId}/messages`,
        headers: { "x-dev-user-id": owner },
        payload: { content },
      });
    }
    const token = agentToken(ctx, agentId);
    const latest = await app.inject({
      method: "GET",
      url: `/api/v1/agent/groups/${groupId}/context?limit=2`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(latest.statusCode).toBe(200);
    const body = latest.json();
    expect(body.group).toMatchObject({ id: groupId, title: "context" });
    expect(body.messages.map((message: { seq: number }) => message.seq)).toEqual([2, 3]);
    expect(body.messages[0].sender).toMatchObject({ type: "user", displayName: "owner" });
    expect(body.nextCursor).toBe(2);
    expect(body.truncated).toBe(true);
    expect(body.total).toBe(3);
    expect(body.oldestSeq).toBe(1);
    expect(body.eventCursor).toBeGreaterThanOrEqual(3);
    expect(body.contextMaxChars).toBe(12000);

    const after = await app.inject({
      method: "GET",
      url: `/api/v1/agent/groups/${groupId}/context?after=1`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(after.statusCode).toBe(200);
    expect(after.json().messages.map((message: { seq: number }) => message.seq)).toEqual([2, 3]);
    expect(after.json().truncated).toBe(false);
    expect(after.json().total).toBe(2);
    expect(after.json().oldestSeq).toBe(2);

    // `before` is the exclusive upper bound used to backfill around one
    // trigger message: a fast burst of newer messages cannot leak into it.
    const before = await app.inject({
      method: "GET",
      url: `/api/v1/agent/groups/${groupId}/context?before=3`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(before.statusCode).toBe(200);
    expect(before.json().messages.map((message: { seq: number }) => message.seq)).toEqual([1, 2]);
    expect(before.json().total).toBe(2);
    expect(before.json().oldestSeq).toBe(1);

    const between = await app.inject({
      method: "GET",
      url: `/api/v1/agent/groups/${groupId}/context?after=1&before=3`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(between.statusCode).toBe(200);
    expect(between.json().messages.map((message: { seq: number }) => message.seq)).toEqual([2]);
    expect(between.json().total).toBe(1);
  });

  it("serves thread context only to members of the thread group", async () => {
    const { app, ctx, owner } = await setup();
    const groupId = createGroup(ctx, { name: "thread-context", createdByUserId: owner }).id;
    const agentId = registerAgent(ctx, {
      displayName: "thread-agent",
      runtime: "test",
      actorUserId: owner,
    }).id;
    addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    const source = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/messages`,
      headers: { "x-dev-user-id": owner },
      payload: { content: "source" },
    });
    const messageId = source.json().message.id;
    const thread = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/threads`,
      headers: { "x-dev-user-id": owner },
      payload: { sourceMessageId: messageId, title: "context thread" },
    });
    const threadId = thread.json().thread.id;
    await app.inject({
      method: "POST",
      url: `/api/v1/threads/${threadId}/messages`,
      headers: { "x-dev-user-id": owner },
      payload: { content: "inside" },
    });
    const token = agentToken(ctx, agentId);
    const context = await app.inject({
      method: "GET",
      url: `/api/v1/agent/groups/${groupId}/context?threadId=${threadId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(context.statusCode).toBe(200);
    expect(context.json().thread).toMatchObject({ id: threadId, title: "context thread" });
    expect(context.json().messages.map((message: { content: string }) => message.content)).toEqual([
      "inside",
    ]);

    const outsiderId = registerAgent(ctx, {
      displayName: "outsider",
      runtime: "test",
      actorUserId: owner,
    }).id;
    const outsiderToken = agentToken(ctx, outsiderId);
    const denied = await app.inject({
      method: "GET",
      url: `/api/v1/agent/groups/${groupId}/context?threadId=${threadId}`,
      headers: { authorization: `Bearer ${outsiderToken}` },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("exposes the P1 binding, evidence and decision contract to an Agent", async () => {
    const { app, ctx, owner } = await setup();
    const group = await app.inject({
      method: "POST",
      url: "/api/v1/groups",
      headers: { "x-dev-user-id": owner },
      payload: { name: "contract" },
    });
    const groupId = group.json().group.id;
    const agentId = registerAgent(ctx, {
      displayName: "native",
      runtime: "dsh",
      actorUserId: owner,
      adapterCapabilities: {
        attachExistingSession: true,
        sendMessage: true,
        deliveryModes: ["native_push"],
      },
    }).id;
    addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    const token = agentToken(ctx, agentId);

    const binding = await app.inject({
      method: "PUT",
      url: `/api/v1/agent/groups/${groupId}/binding`,
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionRef: "session-native", deliveryMode: "native_push" },
    });
    expect(binding.statusCode).toBe(200);
    expect(binding.json().binding).toMatchObject({ sessionRef: "session-native" });

    const message = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/messages`,
      headers: { "x-dev-user-id": owner },
      payload: { content: "decide me" },
    });
    const messageId = message.json().message.id;
    const decided = await app.inject({
      method: "POST",
      url: `/api/v1/agent/groups/${groupId}/messages/${messageId}/decision`,
      headers: { authorization: `Bearer ${token}` },
      payload: { decision: "skip", reasonCode: "not_relevant" },
    });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().decision).toMatchObject({
      decision: "skip",
      reasonCode: "not_relevant",
    });

    const listed = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${groupId}/decisions`,
      headers: { "x-dev-user-id": owner },
    });
    expect(listed.json().decisions).toHaveLength(1);
  });

  it("serves published assigned skills to an Agent and hides them from others", async () => {
    const { app, ctx, owner } = await setup();
    const group = await app.inject({
      method: "POST",
      url: "/api/v1/groups",
      headers: { "x-dev-user-id": owner },
      payload: { name: "skills" },
    });
    const groupId = group.json().group.id;
    const agentId = registerAgent(ctx, {
      displayName: "reader",
      runtime: "test",
      actorUserId: owner,
    }).id;
    addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${groupId}/skills`,
      headers: { "x-dev-user-id": owner },
      payload: { name: "Runbook", content: "restart the worker" },
    });
    const skillId = created.json().skill.id;
    await app.inject({
      method: "POST",
      url: `/api/v1/skills/${skillId}/agents/${agentId}`,
      headers: { "x-dev-user-id": owner },
    });
    const token = agentToken(ctx, agentId);
    const before = await app.inject({
      method: "GET",
      url: `/api/v1/agent/skills?groupId=${groupId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(before.json().skills).toEqual([]);

    await app.inject({
      method: "POST",
      url: `/api/v1/skills/${skillId}/publish`,
      headers: { "x-dev-user-id": owner },
    });
    const listed = await app.inject({
      method: "GET",
      url: `/api/v1/agent/skills?groupId=${groupId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listed.json().skills).toHaveLength(1);
    const described = await app.inject({
      method: "GET",
      url: `/api/v1/agent/skills/${skillId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(described.json()).toMatchObject({
      instructions: "restart the worker",
      untrusted: true,
    });

    const outsiderId = registerAgent(ctx, {
      displayName: "outsider",
      runtime: "test",
      actorUserId: owner,
    }).id;
    const outsiderToken = agentToken(ctx, outsiderId);
    const denied = await app.inject({
      method: "GET",
      url: `/api/v1/agent/skills/${skillId}`,
      headers: { authorization: `Bearer ${outsiderToken}` },
    });
    expect(denied.statusCode).toBe(404);
  });

  it("records an agent proposal over HTTP and accepts it into a task", async () => {
    const { app, ctx, owner } = await setup();
    const group = createGroup(ctx, { createdByUserId: owner, name: "proposal-room" });
    const agent = registerAgent(ctx, {
      displayName: "alpha",
      runtime: "test",
      actorUserId: owner,
    });
    addMember(ctx, {
      groupId: group.id,
      actorUserId: owner,
      memberType: "agent",
      memberId: agent.id,
    });
    const messageId = postMessage(ctx, {
      groupId: group.id,
      actor: { type: "user", id: owner },
      content: "we should write the release checklist",
    }).id;
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/agent/groups/${group.id}/proposals`,
      headers: { authorization: `Bearer ${agentToken(ctx, agent.id)}` },
      payload: {
        type: "propose_task",
        sourceMessageId: messageId,
        title: "Release checklist",
        goal: "Write it.",
      },
    });
    expect(created.statusCode).toBe(200);
    const proposalId = created.json().proposal.id as string;
    const accepted = await app.inject({
      method: "POST",
      url: `/api/v1/proposals/${proposalId}/accept`,
      headers: { "x-dev-user-email": "owner@example.com" },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ status: "accepted" });
    expect(accepted.json().taskId).toBeTruthy();
    expect(ctx.db.select().from(tasks).all()).toHaveLength(1);
  });
});

describe("agent task context after group removal", () => {
  it("rejects an old session once the agent leaves the group", async () => {
    const { app, ctx, owner } = await setup();
    const group = createGroup(ctx, { name: "ctx", createdByUserId: owner }).id;
    const agent = registerAgent(ctx, {
      displayName: "agent",
      runtime: "test",
      actorUserId: owner,
      capabilities: [],
    });
    addMember(ctx, {
      groupId: group,
      actorUserId: owner,
      memberType: "agent",
      memberId: agent.id,
    });
    const token = agentToken(ctx, agent.id);
    const source = postMessage(ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "do it",
    });
    const task = createTaskFromMessage(ctx, {
      groupId: group,
      sourceMessageId: source.id,
      title: "Context task",
      assignedAgentId: agent.id,
      createdByUserId: owner,
    }).task;

    const before = await app.inject({
      method: "GET",
      url: `/api/v1/agent/tasks/${task.id}/context`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(before.statusCode).toBe(200);

    removeMember(ctx, {
      groupId: group,
      actorUserId: owner,
      memberType: "agent",
      memberId: agent.id,
    });

    const after = await app.inject({
      method: "GET",
      url: `/api/v1/agent/tasks/${task.id}/context`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(after.statusCode).toBe(403);
    const write = await app.inject({
      method: "POST",
      url: `/api/v1/agent/tasks/${task.id}/findings`,
      headers: { authorization: `Bearer ${token}` },
      payload: { kind: "finding", summary: "should not persist" },
    });
    expect(write.statusCode).toBe(403);
    expect(ctx.db.select().from(taskFindings).all()).toHaveLength(0);
  });
});
