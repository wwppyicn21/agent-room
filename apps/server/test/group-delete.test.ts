import { eq } from "drizzle-orm";
import { auditLogs, groupMembers, groups, messages } from "@room/database";
import { afterEach, describe, expect, it } from "vitest";
import { addMember, createGroup, deleteGroup } from "../src/modules/groups.js";
import { createThread } from "../src/modules/threads.js";
import { postMessage } from "../src/modules/messages.js";
import { RealtimeHub } from "../src/modules/realtime.js";
import { ForbiddenError, NotFoundError } from "../src/modules/errors.js";
import { createUser } from "../src/modules/users.js";
import { createTestRoom, seedGroup, seedUser, type TestRoom } from "./helpers.js";

const rooms: TestRoom[] = [];
function room(): TestRoom {
  const created = createTestRoom();
  rooms.push(created);
  return created;
}
afterEach(() => {
  for (const created of rooms.splice(0)) created.close();
});

describe("group deletion", () => {
  it("lets a group owner delete the group and its data", () => {
    const { ctx } = room();
    const owner = seedUser(ctx, "owner", "owner");
    const member = seedUser(ctx, "member", "member");
    const groupId = seedGroup(ctx, owner);
    addMember(ctx, { groupId, actorUserId: owner, memberType: "user", memberId: member });
    const message = postMessage(ctx, {
      groupId,
      actor: { type: "user", id: owner },
      content: "hello",
    });
    createThread(ctx, { groupId, sourceMessageId: message.id, title: "t", createdByUserId: owner });

    deleteGroup(ctx, { groupId, actorUserId: owner });

    expect(ctx.db.select().from(groups).where(eq(groups.id, groupId)).all()).toHaveLength(0);
    expect(ctx.db.select().from(messages).where(eq(messages.groupId, groupId)).all()).toHaveLength(
      0,
    );
    expect(
      ctx.db.select().from(groupMembers).where(eq(groupMembers.groupId, groupId)).all(),
    ).toHaveLength(0);
    const audit = ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "group.delete")).all();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.targetId).toBe(groupId);
  });

  it("rejects regular members", () => {
    const { ctx } = room();
    const owner = seedUser(ctx, "owner", "owner");
    const member = seedUser(ctx, "member", "member");
    const groupId = seedGroup(ctx, owner);
    addMember(ctx, { groupId, actorUserId: owner, memberType: "user", memberId: member });
    expect(() => deleteGroup(ctx, { groupId, actorUserId: member })).toThrow(ForbiddenError);
    expect(ctx.db.select().from(groups).where(eq(groups.id, groupId)).all()).toHaveLength(1);
  });

  it("rejects a read-only member even when they are a group manager role", () => {
    const { ctx } = room();
    const owner = seedUser(ctx, "owner", "owner");
    const reader = seedUser(ctx, "reader", "readonly");
    const groupId = seedGroup(ctx, owner);
    addMember(ctx, {
      groupId,
      actorUserId: owner,
      memberType: "user",
      memberId: reader,
      memberRole: "admin",
    });
    expect(() => deleteGroup(ctx, { groupId, actorUserId: reader })).toThrow(ForbiddenError);
    expect(ctx.db.select().from(groups).where(eq(groups.id, groupId)).all()).toHaveLength(1);
  });

  it("lets a system admin delete a group without being a member", () => {
    const { ctx } = room();
    const owner = seedUser(ctx, "owner", "owner");
    const admin = seedUser(ctx, "admin", "admin");
    const groupId = createGroup(ctx, { name: "other", createdByUserId: owner }).id;
    deleteGroup(ctx, { groupId, actorUserId: admin });
    expect(ctx.db.select().from(groups).where(eq(groups.id, groupId)).all()).toHaveLength(0);
  });

  it("notifies live subscribers when a group is deleted", () => {
    const hub = new RealtimeHub();
    const revoked: string[] = [];
    hub.register({} as never, {
      userId: "usr_1",
      revokeGroup: (id) => revoked.push(id),
      close: () => undefined,
    });
    expect(hub.closeGroup("grp_1")).toBe(1);
    expect(revoked).toEqual(["grp_1"]);
  });

  it("returns not found for an unknown group", () => {
    const { ctx } = room();
    const owner = createUser(ctx, { displayName: "owner", role: "owner" }).id;
    expect(() => deleteGroup(ctx, { groupId: "grp_missing", actorUserId: owner })).toThrow(
      NotFoundError,
    );
  });
});
