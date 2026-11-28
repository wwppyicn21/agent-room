import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { agentSkills, auditLogs, events } from "@room/database";
import {
  assignSkill,
  createSkill,
  deleteSkill,
  getSkill,
  listSkills,
  unassignSkill,
  updateSkill,
} from "../src/modules/index.js";
import { addMember } from "../src/modules/groups.js";
import { ConflictError, ForbiddenError, ValidationError } from "../src/modules/errors.js";
import { createTestRoom, seedAgent, seedGroup, seedUser } from "./helpers.js";

describe("skills", () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => {
    cleanup?.();
    cleanup = null;
  });

  function setup() {
    const room = createTestRoom();
    cleanup = room.close;
    const owner = seedUser(room.ctx, "owner", "owner");
    const groupId = seedGroup(room.ctx, owner, "skills");
    return { ctx: room.ctx, owner, groupId };
  }

  it("creates, lists and reads a skill with tags", () => {
    const { ctx, owner, groupId } = setup();
    const created = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "Architecture patterns",
      description: "Reusable architecture notes",
      content: "Prefer explicit boundaries.",
      source: "https://example.com/arch",
      tags: ["#Arch", "patterns"],
    });

    expect(created.tags).toEqual(["arch", "patterns"]);
    expect(listSkills(ctx, { groupId, viewerUserId: owner })).toHaveLength(1);
    expect(getSkill(ctx, { skillId: created.id, viewerUserId: owner }).name).toBe(
      "Architecture patterns",
    );
    expect(ctx.db.select().from(events).where(eq(events.type, "skill.created")).all()).toHaveLength(
      1,
    );
    expect(
      ctx.db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.action, "skill.create"), eq(auditLogs.targetId, created.id)))
        .all(),
    ).toHaveLength(1);
  });

  it("lets only group managers create, update and delete skills", () => {
    const { ctx, owner, groupId } = setup();
    const member = seedUser(ctx, "member", "member");
    addMember(ctx, { groupId, actorUserId: owner, memberType: "user", memberId: member });

    const created = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "Ops runbook",
    });
    expect(() => createSkill(ctx, { groupId, actorUserId: member, name: "Nope" })).toThrow(
      ForbiddenError,
    );
    expect(() =>
      updateSkill(ctx, { skillId: created.id, actorUserId: member, name: "Nope" }),
    ).toThrow(ForbiddenError);
    expect(() => deleteSkill(ctx, { skillId: created.id, actorUserId: member })).toThrow(
      ForbiddenError,
    );

    const updated = updateSkill(ctx, {
      skillId: created.id,
      actorUserId: owner,
      description: "Updated",
      tags: ["ops"],
    });
    expect(updated.description).toBe("Updated");
    deleteSkill(ctx, { skillId: created.id, actorUserId: owner });
    expect(listSkills(ctx, { groupId, viewerUserId: owner })).toHaveLength(0);
  });

  it("keeps names unique per group but allows the same name elsewhere", () => {
    const { ctx, owner, groupId } = setup();
    const otherGroup = seedGroup(ctx, owner, "other");
    createSkill(ctx, { groupId, actorUserId: owner, name: "Shared" });
    expect(() => createSkill(ctx, { groupId, actorUserId: owner, name: "shared" })).toThrow(
      ConflictError,
    );
    expect(
      createSkill(ctx, { groupId: otherGroup, actorUserId: owner, name: "shared" }).groupId,
    ).toBe(otherGroup);
  });

  it("assigns skills to group agents only and removes assignments", () => {
    const { ctx, owner, groupId } = setup();
    const agent = seedAgent(ctx, owner, "Helper");
    const outsider = seedAgent(ctx, owner, "Outsider");
    addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agent });
    const skill = createSkill(ctx, { groupId, actorUserId: owner, name: "Review guide" });

    expect(() =>
      assignSkill(ctx, { skillId: skill.id, agentId: outsider, actorUserId: owner }),
    ).toThrow(ValidationError);

    const assigned = assignSkill(ctx, { skillId: skill.id, agentId: agent, actorUserId: owner });
    expect(assigned.agents.map((item) => item.id)).toEqual([agent]);
    assignSkill(ctx, { skillId: skill.id, agentId: agent, actorUserId: owner });
    expect(
      ctx.db.select().from(agentSkills).where(eq(agentSkills.skillId, skill.id)).all(),
    ).toHaveLength(1);

    const removed = unassignSkill(ctx, {
      skillId: skill.id,
      agentId: agent,
      actorUserId: owner,
    });
    expect(removed.agents).toHaveLength(0);
  });

  it("enforces the group boundary for reads", () => {
    const { ctx, owner, groupId } = setup();
    const otherGroup = seedGroup(ctx, owner, "other");
    const outsider = seedUser(ctx, "outsider", "member");
    addMember(ctx, {
      groupId: otherGroup,
      actorUserId: owner,
      memberType: "user",
      memberId: outsider,
    });
    const skill = createSkill(ctx, { groupId, actorUserId: owner, name: "Private" });
    expect(() => getSkill(ctx, { skillId: skill.id, viewerUserId: outsider })).toThrow(
      ForbiddenError,
    );
  });

  it("deletes assignments with the skill", () => {
    const { ctx, owner, groupId } = setup();
    const agent = seedAgent(ctx, owner, "Helper");
    addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agent });
    const skill = createSkill(ctx, { groupId, actorUserId: owner, name: "Temp" });
    assignSkill(ctx, { skillId: skill.id, agentId: agent, actorUserId: owner });
    deleteSkill(ctx, { skillId: skill.id, actorUserId: owner });
    expect(
      ctx.db.select().from(agentSkills).where(eq(agentSkills.skillId, skill.id)).all(),
    ).toHaveLength(0);
  });
});
