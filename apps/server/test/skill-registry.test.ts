import { eq } from "drizzle-orm";
import { skillVersions } from "@room/database";
import { describe, expect, it } from "vitest";
import {
  addSkillFile,
  assignSkill,
  createSkill,
  deprecateSkill,
  getAgentSkill,
  getAgentSkillFile,
  listAgentSkills,
  listSkillFiles,
  listSkillVersions,
  publishSkill,
  updateSkill,
} from "../src/modules/index.js";
import { addMember, removeMember } from "../src/modules/groups.js";
import { NotFoundError, ValidationError } from "../src/modules/errors.js";
import { createTestRoom, seedAgent, seedGroup, seedUser } from "./helpers.js";

describe("skill registry (P2)", () => {
  function setup() {
    const room = createTestRoom();
    const owner = seedUser(room.ctx, "owner", "owner");
    const groupId = seedGroup(room.ctx, owner, "registry");
    const agentId = seedAgent(room.ctx, owner, "reader");
    addMember(room.ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    return { ctx: room.ctx, owner, groupId, agentId, close: room.close };
  }

  it("parses a SKILL.md frontmatter into a draft skill", () => {
    const { ctx, owner, groupId, close } = setup();
    const skill = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "",
      skillMd:
        "---\nname: Release checklist\ndescription: Ship safely\ntags: release, ops\n---\nRun the checks before tagging.",
    });
    expect(skill).toMatchObject({
      name: "Release checklist",
      description: "Ship safely",
      tags: ["release", "ops"],
      status: "draft",
      currentVersion: 0,
    });
    expect(skill.content).toContain("Run the checks");
    expect(() =>
      createSkill(ctx, { groupId, actorUserId: owner, name: "", skillMd: "no frontmatter" }),
    ).toThrow(ValidationError);
    close();
  });

  it("publishes immutable versions with a bundle hash", () => {
    const { ctx, owner, groupId, close } = setup();
    const skill = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "Patterns",
      content: "version one",
    });
    const first = publishSkill(ctx, { skillId: skill.id, actorUserId: owner });
    expect(first.skill).toMatchObject({ status: "published", currentVersion: 1 });
    expect(first.version.bundleHash).toMatch(/^[0-9a-f]{64}$/);

    updateSkill(ctx, { skillId: skill.id, actorUserId: owner, content: "version two" });
    const second = publishSkill(ctx, { skillId: skill.id, actorUserId: owner });
    expect(second.version.version).toBe(2);
    expect(second.version.bundleHash).not.toBe(first.version.bundleHash);

    const versions = listSkillVersions(ctx, { skillId: skill.id, viewerUserId: owner });
    expect(versions.map((version) => version.version)).toEqual([2, 1]);
    expect(versions[1]?.content).toBe("version one");
    close();
  });

  it("only exposes published and assigned skills to an Agent", () => {
    const { ctx, owner, groupId, agentId, close } = setup();
    const skill = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "Runbook",
      content: "restart the worker",
    });
    assignSkill(ctx, { skillId: skill.id, agentId, actorUserId: owner });
    expect(listAgentSkills(ctx, { agentId })).toEqual([]);

    publishSkill(ctx, { skillId: skill.id, actorUserId: owner });
    const listed = listAgentSkills(ctx, { agentId, groupId, q: "runbook" });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ version: 1, name: "Runbook" });

    const described = getAgentSkill(ctx, { agentId, skillId: skill.id });
    expect(described.untrusted).toBe(true);
    expect(described.instructions).toBe("restart the worker");
    expect(described.skill.bundleHash).toMatch(/^[0-9a-f]{64}$/);

    deprecateSkill(ctx, { skillId: skill.id, actorUserId: owner });
    expect(listAgentSkills(ctx, { agentId })).toEqual([]);
    expect(() => getAgentSkill(ctx, { agentId, skillId: skill.id })).toThrow(NotFoundError);
    close();
  });

  it("serves Agent metadata and content from one published version", () => {
    const { ctx, owner, groupId, agentId, close } = setup();
    const skill = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "V1",
      description: "draft one",
      content: "instructions v1",
      tags: ["alpha"],
    });
    assignSkill(ctx, { skillId: skill.id, agentId, actorUserId: owner });
    publishSkill(ctx, { skillId: skill.id, actorUserId: owner });
    const v1 = getAgentSkill(ctx, { agentId, skillId: skill.id });
    expect(v1.skill).toMatchObject({
      name: "V1",
      description: "draft one",
      tags: ["alpha"],
      version: 1,
    });
    expect(v1.instructions).toBe("instructions v1");

    updateSkill(ctx, {
      skillId: skill.id,
      actorUserId: owner,
      name: "V2 draft",
      description: "draft two",
      content: "instructions v2",
      tags: ["beta"],
    });
    addSkillFile(ctx, {
      skillId: skill.id,
      actorUserId: owner,
      path: "docs/new.md",
      mimeType: "text/markdown",
      content: "new file",
    });
    const stillV1 = getAgentSkill(ctx, { agentId, skillId: skill.id });
    expect(stillV1.skill).toMatchObject({
      name: "V1",
      description: "draft one",
      tags: ["alpha"],
      version: 1,
    });
    expect(stillV1.instructions).toBe("instructions v1");

    ctx.db
      .update(skillVersions)
      .set({ metadataKnown: 0, name: "", tags: "[]" })
      .where(eq(skillVersions.id, (ctx.db.select().from(skillVersions).get() as { id: string }).id))
      .run();
    const legacy = getAgentSkill(ctx, { agentId, skillId: skill.id });
    expect(legacy.skill.metadataKnown).toBe(false);
    expect(legacy.skill.name).toBe("");
    expect(legacy.skill.tags).toEqual([]);
    ctx.db
      .update(skillVersions)
      .set({ metadataKnown: 1, name: "V1", tags: JSON.stringify(["alpha"]) })
      .where(eq(skillVersions.id, (ctx.db.select().from(skillVersions).get() as { id: string }).id))
      .run();
    expect(stillV1.files).toEqual([]);
    expect(listAgentSkills(ctx, { agentId, q: "V2 draft" })).toEqual([]);

    publishSkill(ctx, { skillId: skill.id, actorUserId: owner });
    const v2 = getAgentSkill(ctx, { agentId, skillId: skill.id });
    expect(v2.skill).toMatchObject({
      name: "V2 draft",
      description: "draft two",
      tags: ["beta"],
      version: 2,
    });
    expect(v2.instructions).toBe("instructions v2");
    expect(v2.files).toEqual([{ path: "docs/new.md", mimeType: "text/markdown", sizeBytes: 8 }]);
    const versions = listSkillVersions(ctx, { skillId: skill.id, viewerUserId: owner });
    const first = versions.find((entry) => entry.version === 1);
    expect(first).toMatchObject({
      name: "V1",
      description: "draft one",
      content: "instructions v1",
    });
    close();
  });

  it("returns the stored file id when the same path is overwritten", () => {
    const { ctx, owner, groupId, close } = setup();
    const skill = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "Files",
      content: "bundle",
    });
    const first = addSkillFile(ctx, {
      skillId: skill.id,
      actorUserId: owner,
      path: "docs/a.md",
      mimeType: "text/markdown",
      content: "one",
    });
    const second = addSkillFile(ctx, {
      skillId: skill.id,
      actorUserId: owner,
      path: "docs/a.md",
      mimeType: "text/markdown",
      content: "two",
    });
    expect(second.id).toBe(first.id);
    expect(listSkillFiles(ctx, { skillId: skill.id, viewerUserId: owner })).toEqual([
      {
        id: first.id,
        path: "docs/a.md",
        mimeType: "text/markdown",
        sizeBytes: 3,
        updatedAt: expect.any(Number),
      },
    ]);
    const other = addSkillFile(ctx, {
      skillId: skill.id,
      actorUserId: owner,
      path: "docs/b.md",
      mimeType: "text/markdown",
      content: "three",
    });
    expect(other.id).not.toBe(first.id);
    close();
  });

  it("keeps files out of the Agent view until the next publish and rejects traversal", () => {
    const { ctx, owner, groupId, agentId, close } = setup();
    const skill = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "Bundle",
      content: "read the files",
    });
    assignSkill(ctx, { skillId: skill.id, agentId, actorUserId: owner });
    addSkillFile(ctx, {
      skillId: skill.id,
      actorUserId: owner,
      path: "docs/notes.md",
      mimeType: "text/markdown",
      content: "hello",
    });
    publishSkill(ctx, { skillId: skill.id, actorUserId: owner });
    expect(getAgentSkill(ctx, { agentId, skillId: skill.id }).files).toEqual([
      { path: "docs/notes.md", mimeType: "text/markdown", sizeBytes: 5 },
    ]);
    expect(
      getAgentSkillFile(ctx, { agentId, skillId: skill.id, path: "docs/notes.md" }),
    ).toMatchObject({ content: "hello", untrusted: true });

    addSkillFile(ctx, {
      skillId: skill.id,
      actorUserId: owner,
      path: "docs/later.md",
      mimeType: "text/markdown",
      content: "later",
    });
    expect(getAgentSkill(ctx, { agentId, skillId: skill.id }).files).toHaveLength(1);
    expect(() =>
      addSkillFile(ctx, {
        skillId: skill.id,
        actorUserId: owner,
        path: "../escape.md",
        mimeType: "text/markdown",
        content: "nope",
      }),
    ).toThrow(ValidationError);
    expect(() =>
      addSkillFile(ctx, {
        skillId: skill.id,
        actorUserId: owner,
        path: "image.png",
        mimeType: "image/png",
        content: "nope",
      }),
    ).toThrow(ValidationError);
    close();
  });

  it("requires an assignment and a published version", () => {
    const { ctx, owner, groupId, close } = setup();
    const agentId = seedAgent(ctx, owner, "out");
    addMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    const skill = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "Private",
      content: "secret",
    });
    expect(() => getAgentSkill(ctx, { agentId, skillId: skill.id })).toThrow(NotFoundError);
    assignSkill(ctx, { skillId: skill.id, agentId, actorUserId: owner });
    expect(() => getAgentSkill(ctx, { agentId, skillId: skill.id })).toThrow(NotFoundError);
    publishSkill(ctx, { skillId: skill.id, actorUserId: owner });
    expect(getAgentSkill(ctx, { agentId, skillId: skill.id }).skill.name).toBe("Private");
    close();
  });

  it("revokes skill access when the Agent is removed from the group", () => {
    const { ctx, owner, groupId, agentId, close } = setup();
    const skill = createSkill(ctx, {
      groupId,
      actorUserId: owner,
      name: "Removed",
      content: "secret",
    });
    assignSkill(ctx, { skillId: skill.id, agentId, actorUserId: owner });
    publishSkill(ctx, { skillId: skill.id, actorUserId: owner });
    removeMember(ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: agentId });
    expect(listAgentSkills(ctx, { agentId })).toEqual([]);
    expect(() => getAgentSkill(ctx, { agentId, skillId: skill.id })).toThrow(NotFoundError);
    close();
  });
});
