import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  agents,
  agentSkills,
  groupMembers,
  skillFiles,
  skills,
  skillVersions,
  type SkillVersionRow,
  type SkillRow,
} from "@room/database";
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

export interface SkillFileView {
  id: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  updatedAt: number;
}

export interface SkillVersionView {
  metadataKnown: boolean;
  version: number;
  description: string;
  content: string;
  files: { path: string; mimeType: string; sizeBytes: number }[];
  bundleHash: string;
  sizeBytes: number;
  createdAt: number;
}

export interface AgentSkillView {
  id: string;
  groupId: string;
  metadataKnown: boolean;
  name: string;
  description: string;
  tags: string[];
  version: number;
  bundleHash: string;
  sizeBytes: number;
  updatedAt: number;
}

interface SkillInput {
  name: string;
  description?: string;
  content?: string;
  source?: string | null;
  tags?: string[];
  skillMd?: string;
}

const MAX_FILES = 20;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIME = new Set([
  "text/markdown",
  "text/plain",
  "text/x-markdown",
  "application/json",
  "text/x-python",
  "text/javascript",
  "text/typescript",
  "text/yaml",
]);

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

export interface ParsedSkillMd {
  name: string;
  description: string;
  tags: string[];
  content: string;
}

/** Parse a simple SKILL.md frontmatter block; unknown keys are rejected. */
export function parseSkillMd(markdown: string): ParsedSkillMd {
  const textValue = markdown.replace(/\r\n/g, "\n");
  if (!textValue.startsWith("---\n")) {
    throw new ValidationError("SKILL.md must start with a frontmatter block");
  }
  const end = textValue.indexOf("\n---\n", 4);
  if (end === -1) throw new ValidationError("SKILL.md frontmatter is not closed");
  const frontmatter = textValue.slice(4, end).split("\n");
  const fields = new Map<string, string>();
  for (const line of frontmatter) {
    if (!line.trim()) continue;
    const match = /^([a-zA-Z][a-zA-Z0-9_]*):\s*(.*)$/.exec(line);
    if (!match) throw new ValidationError(`unsupported SKILL.md frontmatter line: ${line}`);
    const [, key, value] = match;
    if (!["name", "description", "tags"].includes(key)) {
      throw new ValidationError(`unsupported SKILL.md frontmatter key: ${key}`);
    }
    fields.set(key, value.replace(/^["']|["']$/g, ""));
  }
  const name = fields.get("name")?.trim();
  if (!name) throw new ValidationError("SKILL.md frontmatter requires name");
  const tags = (fields.get("tags") ?? "")
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  validateTitle(name, "name", 100);
  const description = fields.get("description") ?? "";
  text(description, "description", 2000);
  normalizeTags(tags);
  return { name, description, tags, content: textValue.slice(end + 5).trim() };
}

export function assertSkillFile(path: string, mimeType: string, content: string): void {
  const trimmed = path.trim();
  if (
    !/^[a-zA-Z0-9._-]+(\/[a-zA-Z0-9._-]+)*$/.test(trimmed) ||
    trimmed.split("/").some((part) => part === ".." || part === ".") ||
    trimmed.length > 200
  ) {
    throw new ValidationError("file path must be a relative path without traversal");
  }
  if (!ALLOWED_MIME.has(mimeType)) {
    throw new ValidationError(`unsupported file MIME type: ${mimeType}`);
  }
  const size = Buffer.byteLength(content, "utf8");
  if (size > MAX_FILE_BYTES) {
    throw new ValidationError(`file must be at most ${MAX_FILE_BYTES} bytes`);
  }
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
  if (input.skillMd) Object.assign(input, parseSkillMd(input.skillMd));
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
  if (input.skillMd) Object.assign(input, parseSkillMd(input.skillMd));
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

function bundleFiles(db: RoomDb, skillId: string) {
  return db
    .select()
    .from(skillFiles)
    .where(eq(skillFiles.skillId, skillId))
    .orderBy(asc(skillFiles.path))
    .all();
}

function bundleHash(content: string, files: { path: string; content: string }[]): string {
  return createHash("sha256").update(JSON.stringify({ content, files })).digest("hex");
}

function versionFiles(row: { bundleJson: string }): {
  path: string;
  mimeType: string;
  sizeBytes: number;
  content: string;
}[] {
  try {
    const parsed = JSON.parse(row.bundleJson) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (
        !item ||
        typeof item !== "object" ||
        typeof (item as { path?: unknown }).path !== "string" ||
        typeof (item as { content?: unknown }).content !== "string"
      ) {
        return [];
      }
      const file = item as { path: string; mimeType?: string; sizeBytes?: number; content: string };
      return [
        {
          path: file.path,
          mimeType: file.mimeType ?? "text/plain",
          sizeBytes: file.sizeBytes ?? Buffer.byteLength(file.content, "utf8"),
          content: file.content,
        },
      ];
    });
  } catch {
    return [];
  }
}

function toAgentSkill(
  row: SkillRow,
  version: {
    metadataKnown: boolean;
    name: string;
    tags: string;
    description: string;
    bundleHash: string;
    sizeBytes: number;
    createdAt: number;
  },
): AgentSkillView {
  return {
    id: row.id,
    groupId: row.groupId,
    metadataKnown: version.metadataKnown,
    name: version.metadataKnown ? version.name || row.name : "",
    description: version.description,
    tags: version.metadataKnown ? splitTags(version.tags || row.tags) : [],
    version: row.currentVersion,
    bundleHash: version.bundleHash,
    sizeBytes: version.sizeBytes,
    updatedAt: version.createdAt,
  };
}

function requireAgentMembership(db: RoomDb, groupId: string, agentId: string): void {
  const membership = db
    .select()
    .from(groupMembers)
    .where(
      and(
        eq(groupMembers.groupId, groupId),
        eq(groupMembers.memberType, "agent"),
        eq(groupMembers.memberId, agentId),
      ),
    )
    .get();
  if (!membership) throw new NotFoundError(`agent ${agentId} is not a member of group ${groupId}`);
}

function requireAssigned(db: RoomDb, agentId: string, skillId: string) {
  const assignment = db
    .select()
    .from(agentSkills)
    .where(and(eq(agentSkills.agentId, agentId), eq(agentSkills.skillId, skillId)))
    .get();
  if (!assignment) throw new NotFoundError(`skill ${skillId} is not assigned to agent ${agentId}`);
}

export function publishSkill(
  ctx: RoomContext,
  input: { skillId: string; actorUserId: string },
): { skill: SkillView; version: SkillVersionView } {
  const row = getSkillRow(ctx, input.skillId);
  requireWriteUser(ctx.db, input.actorUserId);
  requireActiveGroup(ctx.db, row.groupId);
  requireGroupManager(ctx.db, row.groupId, { type: "user", id: input.actorUserId });
  const files = bundleFiles(ctx.db, row.id);
  if (!row.content.trim() && files.length === 0) {
    throw new ValidationError("a skill needs instructions or at least one file before publishing");
  }
  const totalBytes =
    Buffer.byteLength(row.content, "utf8") + files.reduce((sum, file) => sum + file.sizeBytes, 0);
  if (totalBytes > MAX_BUNDLE_BYTES) {
    throw new ValidationError(`skill bundle must be at most ${MAX_BUNDLE_BYTES} bytes`);
  }
  const bundle = files.map((file) => ({
    path: file.path,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    content: file.content,
  }));
  const hash = bundleHash(row.content, bundle);
  const version = row.currentVersion + 1;
  const now = ctx.now();
  ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.insert(skillVersions)
      .values({
        id: newId("skv"),
        skillId: row.id,
        version,
        name: row.name,
        tags: row.tags,
        metadataKnown: 1,
        description: row.description,
        content: row.content,
        bundleJson: JSON.stringify(bundle),
        bundleHash: hash,
        sizeBytes: totalBytes,
        createdByUserId: input.actorUserId,
        createdAt: now,
      })
      .run();
    db.update(skills)
      .set({
        status: "published",
        currentVersion: version,
        bundleHash: hash,
        sizeBytes: totalBytes,
        publishedAt: now,
        updatedAt: now,
      })
      .where(eq(skills.id, row.id))
      .run();
    appendEvent(db, {
      type: "skill.published",
      actor: { type: "user", id: input.actorUserId },
      groupId: row.groupId,
      payload: { skillId: row.id, version, bundleHash: hash, sizeBytes: totalBytes },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "skill.publish",
      targetType: "skill",
      targetId: row.id,
      metadata: { groupId: row.groupId, version, bundleHash: hash },
      createdAt: now,
    });
  });
  return {
    skill: getSkill(ctx, { skillId: row.id, viewerUserId: input.actorUserId }),
    version: {
      version,
      description: row.description,
      content: row.content,
      files: bundle.map(({ path, mimeType, sizeBytes }) => ({ path, mimeType, sizeBytes })),
      bundleHash: hash,
      sizeBytes: totalBytes,
      metadataKnown: true,
      createdAt: now,
    },
  };
}

export function deprecateSkill(
  ctx: RoomContext,
  input: { skillId: string; actorUserId: string },
): SkillView {
  const row = getSkillRow(ctx, input.skillId);
  requireWriteUser(ctx.db, input.actorUserId);
  requireGroupManager(ctx.db, row.groupId, { type: "user", id: input.actorUserId });
  const now = ctx.now();
  ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.update(skills)
      .set({ status: "deprecated", updatedAt: now })
      .where(eq(skills.id, row.id))
      .run();
    appendEvent(db, {
      type: "skill.deprecated",
      actor: { type: "user", id: input.actorUserId },
      groupId: row.groupId,
      payload: { skillId: row.id },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "skill.deprecate",
      targetType: "skill",
      targetId: row.id,
      metadata: { groupId: row.groupId },
      createdAt: now,
    });
  });
  return getSkill(ctx, { skillId: row.id, viewerUserId: input.actorUserId });
}

export function listSkillVersions(
  ctx: RoomContext,
  input: { skillId: string; viewerUserId: string },
): (Omit<SkillVersionRow, "bundleJson" | "metadataKnown"> & { metadataKnown: boolean })[] {
  const row = getSkillRow(ctx, input.skillId);
  requireGroupMember(ctx.db, row.groupId, { type: "user", id: input.viewerUserId });
  return ctx.db
    .select({
      id: skillVersions.id,
      skillId: skillVersions.skillId,
      version: skillVersions.version,
      name: skillVersions.name,
      tags: skillVersions.tags,
      metadataKnown: skillVersions.metadataKnown,
      description: skillVersions.description,
      content: skillVersions.content,
      bundleHash: skillVersions.bundleHash,
      sizeBytes: skillVersions.sizeBytes,
      createdByUserId: skillVersions.createdByUserId,
      createdAt: skillVersions.createdAt,
    })
    .from(skillVersions)
    .where(eq(skillVersions.skillId, row.id))
    .orderBy(desc(skillVersions.version))
    .all()
    .map((version) => ({ ...version, metadataKnown: version.metadataKnown === 1 }));
}

export function addSkillFile(
  ctx: RoomContext,
  input: {
    skillId: string;
    actorUserId: string;
    path: string;
    mimeType: string;
    content: string;
  },
): SkillFileView {
  const row = getSkillRow(ctx, input.skillId);
  requireWriteUser(ctx.db, input.actorUserId);
  requireActiveGroup(ctx.db, row.groupId);
  requireGroupManager(ctx.db, row.groupId, { type: "user", id: input.actorUserId });
  assertSkillFile(input.path, input.mimeType, input.content);
  const existing = ctx.db.select().from(skillFiles).where(eq(skillFiles.skillId, row.id)).all();
  if (existing.length >= MAX_FILES && !existing.some((file) => file.path === input.path)) {
    throw new ValidationError(`a skill can have at most ${MAX_FILES} files`);
  }
  const total =
    existing
      .filter((file) => file.path !== input.path)
      .reduce((sum, file) => sum + file.sizeBytes, 0) + Buffer.byteLength(input.content, "utf8");
  if (total > MAX_BUNDLE_BYTES) {
    throw new ValidationError(`skill files must total at most ${MAX_BUNDLE_BYTES} bytes`);
  }
  const now = ctx.now();
  const fileId = newId("skf");
  const saved = ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.insert(skillFiles)
      .values({
        id: fileId,
        skillId: row.id,
        path: input.path,
        mimeType: input.mimeType,
        sizeBytes: Buffer.byteLength(input.content, "utf8"),
        content: input.content,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [skillFiles.skillId, skillFiles.path],
        set: {
          mimeType: input.mimeType,
          sizeBytes: Buffer.byteLength(input.content, "utf8"),
          content: input.content,
          updatedAt: now,
        },
      })
      .run();
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "skill.file_put",
      targetType: "skill",
      targetId: row.id,
      metadata: { groupId: row.groupId, path: input.path, sizeBytes: input.content.length },
      createdAt: now,
    });
    return db
      .select()
      .from(skillFiles)
      .where(and(eq(skillFiles.skillId, row.id), eq(skillFiles.path, input.path)))
      .get()!;
  });
  return {
    id: saved.id,
    path: saved.path,
    mimeType: saved.mimeType,
    sizeBytes: saved.sizeBytes,
    updatedAt: saved.updatedAt,
  };
}

export function listSkillFiles(
  ctx: RoomContext,
  input: { skillId: string; viewerUserId: string },
): SkillFileView[] {
  const row = getSkillRow(ctx, input.skillId);
  requireGroupMember(ctx.db, row.groupId, { type: "user", id: input.viewerUserId });
  return ctx.db
    .select({
      id: skillFiles.id,
      path: skillFiles.path,
      mimeType: skillFiles.mimeType,
      sizeBytes: skillFiles.sizeBytes,
      updatedAt: skillFiles.updatedAt,
    })
    .from(skillFiles)
    .where(eq(skillFiles.skillId, row.id))
    .orderBy(asc(skillFiles.path))
    .all();
}

export function removeSkillFile(
  ctx: RoomContext,
  input: { skillId: string; actorUserId: string; path: string },
): void {
  const row = getSkillRow(ctx, input.skillId);
  requireWriteUser(ctx.db, input.actorUserId);
  requireGroupManager(ctx.db, row.groupId, { type: "user", id: input.actorUserId });
  const now = ctx.now();
  ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.delete(skillFiles)
      .where(and(eq(skillFiles.skillId, row.id), eq(skillFiles.path, input.path)))
      .run();
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "skill.file_delete",
      targetType: "skill",
      targetId: row.id,
      metadata: { groupId: row.groupId, path: input.path },
      createdAt: now,
    });
  });
}

export function listAgentSkills(
  ctx: RoomContext,
  input: { agentId: string; groupId?: string; q?: string; tag?: string },
): AgentSkillView[] {
  const conditions = [eq(agentSkills.agentId, input.agentId), eq(skills.status, "published")];
  if (input.groupId) conditions.push(eq(skills.groupId, input.groupId));
  const rows = ctx.db
    .select()
    .from(agentSkills)
    .innerJoin(skills, eq(agentSkills.skillId, skills.id))
    .where(and(...conditions))
    .orderBy(desc(skills.updatedAt), desc(skills.id))
    .all()
    .map((row) => row.skills)
    .filter((row) => {
      try {
        requireAgentMembership(ctx.db, row.groupId, input.agentId);
        return true;
      } catch {
        return false;
      }
    });
  const q = input.q?.trim().toLowerCase();
  const tag = input.tag?.trim().toLowerCase();
  const views: AgentSkillView[] = [];
  for (const row of rows) {
    const version = ctx.db
      .select()
      .from(skillVersions)
      .where(and(eq(skillVersions.skillId, row.id), eq(skillVersions.version, row.currentVersion)))
      .get();
    if (!version) continue;
    const view = toAgentSkill(row, { ...version, metadataKnown: version.metadataKnown === 1 });
    if (
      q &&
      ![view.name, view.description, view.tags.join(" ")].some((value) =>
        value.toLowerCase().includes(q),
      )
    ) {
      continue;
    }
    if (tag && !view.tags.includes(tag)) continue;
    views.push(view);
  }
  return views.sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
}

export function getAgentSkill(
  ctx: RoomContext,
  input: { agentId: string; skillId: string },
): {
  skill: AgentSkillView;
  instructions: string;
  files: { path: string; mimeType: string; sizeBytes: number }[];
  untrusted: true;
} {
  const row = getSkillRow(ctx, input.skillId);
  requireAgentMembership(ctx.db, row.groupId, input.agentId);
  requireAssigned(ctx.db, input.agentId, row.id);
  if (row.status !== "published" || row.currentVersion <= 0) {
    throw new NotFoundError(`skill ${row.id} is not published`);
  }
  const version = ctx.db
    .select()
    .from(skillVersions)
    .where(and(eq(skillVersions.skillId, row.id), eq(skillVersions.version, row.currentVersion)))
    .get();
  if (!version) throw new NotFoundError(`skill ${row.id} has no published version`);
  const files = versionFiles(version).map(({ path, mimeType, sizeBytes }) => ({
    path,
    mimeType,
    sizeBytes,
  }));
  return {
    skill: toAgentSkill(row, { ...version, metadataKnown: version.metadataKnown === 1 }),
    instructions: version.content,
    files,
    untrusted: true,
  };
}

export function getAgentSkillFile(
  ctx: RoomContext,
  input: { agentId: string; skillId: string; path: string },
): { path: string; mimeType: string; sizeBytes: number; content: string; untrusted: true } {
  const row = getSkillRow(ctx, input.skillId);
  requireAgentMembership(ctx.db, row.groupId, input.agentId);
  requireAssigned(ctx.db, input.agentId, row.id);
  if (row.status !== "published" || row.currentVersion <= 0) {
    throw new NotFoundError(`skill ${row.id} is not published`);
  }
  const version = ctx.db
    .select()
    .from(skillVersions)
    .where(and(eq(skillVersions.skillId, row.id), eq(skillVersions.version, row.currentVersion)))
    .get();
  if (!version) throw new NotFoundError(`skill ${row.id} has no published version`);
  const file = versionFiles(version).find((entry) => entry.path === input.path);
  if (!file) throw new NotFoundError(`file ${input.path} not found in skill ${row.id}`);
  return { ...file, untrusted: true };
}
