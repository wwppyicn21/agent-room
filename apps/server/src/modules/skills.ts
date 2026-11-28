import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { agents, agentSkills, groupMembers, skills, type SkillRow } from "@room/database";
import { newId } from "@room/protocol";
import { recordAudit } from "./audit.js";
import type { RoomContext, RoomDb } from "./context.js";
import { appendEvent } from "./events.js";
import { ConflictError, NotFoundError, ValidationError, isUniqueViolation } from "./errors.js";
import {
  requireActiveGroup,
  requireGroupManager,
  requireGroupMember,
  requireWriteUser,
  validateTitle,
} from "./permissions.js";

export interface SkillAgent {
  id: string;
  displayName: string;
}

export interface SkillView extends Omit<SkillRow, "tags"> {
  tags: string[];
  agents: SkillAgent[];
}

interface SkillInput {
  name: string;
  description?: string;
  content?: string;
  source?: string | null;
  tags?: string[];
}

function text(value: string | undefined, field: string, max: number): string {
  const trimmed = (value ?? "").trim();
  if (trimmed.length > max) throw new ValidationError(`${field} must be at most ${max} characters`);
  return trimmed;
}

function normalizeTags(tags: string[] | undefined): string {
  const cleaned = (tags ?? [])
    .map((tag) => tag.trim().replace(/^#/, "").toLowerCase())
    .filter(Boolean);
  if (cleaned.length > 10) throw new ValidationError("a skill can have at most 10 tags");
  for (const tag of cleaned) {
    if (!/^[\p{L}\p{N}_-]{1,40}$/u.test(tag)) {
      throw new ValidationError("tags may contain letters, numbers, dash and underscore only");
    }
  }
  return [...new Set(cleaned)].join(", ");
}

function splitTags(raw: string): string[] {
  return raw
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function validateInput(input: SkillInput, partial = false): void {
  if (!partial || input.name !== undefined) {
    validateTitle(input.name, "name", 100);
  }
  if (input.description !== undefined) text(input.description, "description", 2000);
  if (input.content !== undefined) text(input.content, "content", 20000);
  if (input.source !== undefined && input.source !== null) {
    text(input.source, "source", 500);
  }
  if (input.tags !== undefined) normalizeTags(input.tags);
}

function agentsFor(db: RoomDb, skillIds: string[]): Map<string, SkillAgent[]> {
  const result = new Map<string, SkillAgent[]>();
  if (skillIds.length === 0) return result;
  const rows = db
    .select({
      skillId: agentSkills.skillId,
      id: agents.id,
      displayName: agents.displayName,
    })
    .from(agentSkills)
    .innerJoin(agents, eq(agentSkills.agentId, agents.id))
    .where(inArray(agentSkills.skillId, skillIds))
    .orderBy(asc(agents.displayName))
    .all();
  for (const row of rows) {
    const list = result.get(row.skillId) ?? [];
    list.push({ id: row.id, displayName: row.displayName });
    result.set(row.skillId, list);
  }
  return result;
}

function decorate(row: SkillRow, agentList: SkillAgent[]): SkillView {
  return { ...row, tags: splitTags(row.tags), agents: agentList };
}

export function getSkillRow(ctx: RoomContext, skillId: string): SkillRow {
  const skill = ctx.db.select().from(skills).where(eq(skills.id, skillId)).get();
  if (!skill) throw new NotFoundError(`skill ${skillId} not found`);
  return skill;
}

export function listSkills(
  ctx: RoomContext,
  input: { groupId: string; viewerUserId: string },
): SkillView[] {
  requireGroupMember(ctx.db, input.groupId, { type: "user", id: input.viewerUserId });
  const rows = ctx.db
    .select()
    .from(skills)
    .where(eq(skills.groupId, input.groupId))
    .orderBy(desc(skills.createdAt), desc(skills.id))
    .all();
  const bySkill = agentsFor(
    ctx.db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => decorate(row, bySkill.get(row.id) ?? []));
}

export function getSkill(
  ctx: RoomContext,
  input: { skillId: string; viewerUserId: string },
): SkillView {
  const row = getSkillRow(ctx, input.skillId);
  requireGroupMember(ctx.db, row.groupId, { type: "user", id: input.viewerUserId });
  return decorate(row, agentsFor(ctx.db, [row.id]).get(row.id) ?? []);
}

export function createSkill(
  ctx: RoomContext,
  input: SkillInput & { groupId: string; actorUserId: string },
): SkillView {
  requireWriteUser(ctx.db, input.actorUserId);
  requireActiveGroup(ctx.db, input.groupId);
  requireGroupManager(ctx.db, input.groupId, { type: "user", id: input.actorUserId });
  validateInput(input);
  const now = ctx.now();
  const id = newId("skl");
  ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    try {
      db.insert(skills)
        .values({
          id,
          groupId: input.groupId,
          name: input.name.trim(),
          description: text(input.description, "description", 2000),
          content: text(input.content, "content", 20000),
          source: input.source ? text(input.source, "source", 500) : null,
          tags: normalizeTags(input.tags),
          createdByUserId: input.actorUserId,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError(`skill ${input.name} already exists in group ${input.groupId}`);
      }
      throw error;
    }
    appendEvent(db, {
      type: "skill.created",
      actor: { type: "user", id: input.actorUserId },
      groupId: input.groupId,
      payload: { skillId: id, name: input.name.trim() },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "skill.create",
      targetType: "skill",
      targetId: id,
      metadata: { groupId: input.groupId, name: input.name.trim() },
      createdAt: now,
    });
  });
  return getSkill(ctx, { skillId: id, viewerUserId: input.actorUserId });
}

export function updateSkill(
  ctx: RoomContext,
  input: Partial<SkillInput> & { skillId: string; actorUserId: string },
): SkillView {
  const row = getSkillRow(ctx, input.skillId);
  requireWriteUser(ctx.db, input.actorUserId);
  requireActiveGroup(ctx.db, row.groupId);
  requireGroupManager(ctx.db, row.groupId, { type: "user", id: input.actorUserId });
  validateInput({ ...input, name: input.name ?? row.name }, true);
  const now = ctx.now();
  ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    try {
      db.update(skills)
        .set({
          name: input.name !== undefined ? input.name.trim() : row.name,
          description:
            input.description !== undefined
              ? text(input.description, "description", 2000)
              : row.description,
          content:
            input.content !== undefined ? text(input.content, "content", 20000) : row.content,
          source:
            input.source !== undefined
              ? input.source
                ? text(input.source, "source", 500)
                : null
              : row.source,
          tags: input.tags !== undefined ? normalizeTags(input.tags) : row.tags,
          updatedAt: now,
        })
        .where(eq(skills.id, row.id))
        .run();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError(`skill ${input.name} already exists in group ${row.groupId}`);
      }
      throw error;
    }
    appendEvent(db, {
      type: "skill.updated",
      actor: { type: "user", id: input.actorUserId },
      groupId: row.groupId,
      payload: { skillId: row.id },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "skill.update",
      targetType: "skill",
      targetId: row.id,
      metadata: { groupId: row.groupId },
      createdAt: now,
    });
  });
  return getSkill(ctx, { skillId: row.id, viewerUserId: input.actorUserId });
}

export function deleteSkill(
  ctx: RoomContext,
  input: { skillId: string; actorUserId: string },
): void {
  const row = getSkillRow(ctx, input.skillId);
  requireWriteUser(ctx.db, input.actorUserId);
  requireActiveGroup(ctx.db, row.groupId);
  requireGroupManager(ctx.db, row.groupId, { type: "user", id: input.actorUserId });
  const now = ctx.now();
  ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.delete(agentSkills).where(eq(agentSkills.skillId, row.id)).run();
    db.delete(skills).where(eq(skills.id, row.id)).run();
    appendEvent(db, {
      type: "skill.deleted",
      actor: { type: "user", id: input.actorUserId },
      groupId: row.groupId,
      payload: { skillId: row.id, name: row.name },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "skill.delete",
      targetType: "skill",
      targetId: row.id,
      metadata: { groupId: row.groupId, name: row.name },
      createdAt: now,
    });
  });
}

export function assignSkill(
  ctx: RoomContext,
  input: { skillId: string; agentId: string; actorUserId: string },
): SkillView {
  const row = getSkillRow(ctx, input.skillId);
  requireWriteUser(ctx.db, input.actorUserId);
  requireActiveGroup(ctx.db, row.groupId);
  requireGroupManager(ctx.db, row.groupId, { type: "user", id: input.actorUserId });
  const membership = ctx.db
    .select()
    .from(groupMembers)
    .where(
      and(
        eq(groupMembers.groupId, row.groupId),
        eq(groupMembers.memberType, "agent"),
        eq(groupMembers.memberId, input.agentId),
      ),
    )
    .get();
  if (!membership) {
    throw new ValidationError(`agent ${input.agentId} is not a member of group ${row.groupId}`);
  }
  const now = ctx.now();
  ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.insert(agentSkills)
      .values({
        agentId: input.agentId,
        skillId: row.id,
        assignedByUserId: input.actorUserId,
        assignedAt: now,
      })
      .onConflictDoNothing()
      .run();
    appendEvent(db, {
      type: "skill.assigned",
      actor: { type: "user", id: input.actorUserId },
      groupId: row.groupId,
      payload: { skillId: row.id, agentId: input.agentId },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "skill.assign",
      targetType: "skill",
      targetId: row.id,
      metadata: { groupId: row.groupId, agentId: input.agentId },
      createdAt: now,
    });
  });
  return getSkill(ctx, { skillId: row.id, viewerUserId: input.actorUserId });
}

export function unassignSkill(
  ctx: RoomContext,
  input: { skillId: string; agentId: string; actorUserId: string },
): SkillView {
  const row = getSkillRow(ctx, input.skillId);
  requireWriteUser(ctx.db, input.actorUserId);
  requireActiveGroup(ctx.db, row.groupId);
  requireGroupManager(ctx.db, row.groupId, { type: "user", id: input.actorUserId });
  const now = ctx.now();
  ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    const result = db
      .delete(agentSkills)
      .where(and(eq(agentSkills.skillId, row.id), eq(agentSkills.agentId, input.agentId)))
      .run();
    if (result.changes > 0) {
      appendEvent(db, {
        type: "skill.unassigned",
        actor: { type: "user", id: input.actorUserId },
        groupId: row.groupId,
        payload: { skillId: row.id, agentId: input.agentId },
        createdAt: now,
      });
      recordAudit(db, {
        actorType: "user",
        actorId: input.actorUserId,
        action: "skill.unassign",
        targetType: "skill",
        targetId: row.id,
        metadata: { groupId: row.groupId, agentId: input.agentId },
        createdAt: now,
      });
    }
  });
  return getSkill(ctx, { skillId: row.id, viewerUserId: input.actorUserId });
}
