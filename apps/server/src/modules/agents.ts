import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import {
  agentKeys,
  type AgentKeyRow,
  type AgentRow,
  agents,
  agentSessions,
  groupMembers,
  personaVersions,
  type PersonaVersionRow,
} from "@room/database";
import {
  EMPTY_ADAPTER_CAPABILITIES,
  adapterCapabilitiesSchema,
  agentCapabilitiesSchema,
  newId,
  type AdapterCapabilitiesInput,
} from "@room/protocol";
import type { RoomContext, RoomDb } from "./context.js";
import { recordAudit } from "./audit.js";
import { ConflictError, NotFoundError, ValidationError, isUniqueViolation } from "./errors.js";
import { appendEvent } from "./events.js";
import { normalizeEd25519PublicKey } from "./keys.js";
import {
  requireAgent,
  requireGroupMember,
  requireSystemAdmin,
  validateTitle,
} from "./permissions.js";

export function registerAgent(
  ctx: RoomContext,
  input: {
    displayName: string;
    runtime: string;
    model?: string | null;
    capabilities?: string[];
    adapterCapabilities?: AdapterCapabilitiesInput;
    persona?: string | null;
    hostId?: string | null;
    actorUserId: string;
  },
): AgentRow {
  requireSystemAdmin(ctx.db, input.actorUserId);
  const displayName = validateTitle(input.displayName, "displayName", 120);
  const runtime = validateTitle(input.runtime, "runtime", 60);
  const capabilities = agentCapabilitiesSchema.parse(input.capabilities ?? []);
  const adapterCapabilities = input.adapterCapabilities
    ? adapterCapabilitiesSchema.parse(input.adapterCapabilities)
    : EMPTY_ADAPTER_CAPABILITIES;
  const persona = normalizePersona(input.persona ?? "");
  const now = ctx.now();
  const personaVersion = persona ? 1 : 0;
  const id = newId("agt");
  return ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.insert(agents)
      .values({
        id,
        displayName,
        hostId: input.hostId ?? null,
        runtime,
        model: input.model ?? null,
        capabilities: JSON.stringify(capabilities),
        adapterCapabilities: JSON.stringify(adapterCapabilities),
        persona,
        personaVersion,
        status: "offline",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    if (persona) {
      db.insert(personaVersions)
        .values({
          id: newId("pvs"),
          agentId: id,
          version: 1,
          content: persona,
          note: "initial",
          createdByUserId: input.actorUserId,
          createdAt: now,
        })
        .run();
    }
    appendEvent(db, {
      type: "agent.registered",
      actor: { type: "user", id: input.actorUserId },
      payload: { agentId: id, runtime },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "agent.register",
      targetType: "agent",
      targetId: id,
      metadata: { runtime },
      createdAt: now,
    });
    return db.select().from(agents).where(eq(agents.id, id)).get()!;
  });
}

export function getAgent(ctx: RoomContext, agentId: string): AgentRow {
  return requireAgent(ctx.db, agentId);
}

export function listAgents(
  ctx: RoomContext,
  input: { actorUserId: string; limit?: number },
): AgentRow[] {
  requireSystemAdmin(ctx.db, input.actorUserId);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  return ctx.db.select().from(agents).orderBy(desc(agents.createdAt)).limit(limit).all();
}

export interface GroupAgentRow {
  id: string;
  displayName: string;
  status: AgentRow["status"];
}

/**
 * Lists the agents that a group member may assign tasks to in this group. The
 * global agent list stays system-admin only; this view is scoped by membership.
 */
export function listGroupAgents(
  ctx: RoomContext,
  input: { groupId: string; viewerUserId: string },
): GroupAgentRow[] {
  requireGroupMember(ctx.db, input.groupId, { type: "user", id: input.viewerUserId });
  return ctx.db
    .select({ id: agents.id, displayName: agents.displayName, status: agents.status })
    .from(groupMembers)
    .innerJoin(agents, eq(groupMembers.memberId, agents.id))
    .where(
      and(
        eq(groupMembers.groupId, input.groupId),
        eq(groupMembers.memberType, "agent"),
        ne(agents.status, "disabled"),
      ),
    )
    .orderBy(asc(agents.displayName))
    .all();
}

/**
 * Disables an Agent and closes its live sessions. Disabling is idempotent; the
 * last known status is preserved in the event payload for diagnostics.
 */
export function disableAgent(
  ctx: RoomContext,
  input: { agentId: string; actorUserId: string; reason?: string | null },
): AgentRow {
  requireSystemAdmin(ctx.db, input.actorUserId);
  const agent = ctx.db.select().from(agents).where(eq(agents.id, input.agentId)).get();
  if (!agent) throw new NotFoundError(`agent ${input.agentId} not found`);
  if (agent.status === "disabled") return agent;
  const now = ctx.now();
  return ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.update(agents)
      .set({ status: "disabled", updatedAt: now })
      .where(eq(agents.id, input.agentId))
      .run();
    db.update(agentSessions)
      .set({ closedAt: now, closeReason: "agent-disabled", lastSeenAt: now })
      .where(and(eq(agentSessions.agentId, input.agentId), isNull(agentSessions.closedAt)))
      .run();
    appendEvent(db, {
      type: "agent.status.changed",
      actor: { type: "user", id: input.actorUserId },
      payload: {
        agentId: input.agentId,
        previousStatus: agent.status,
        status: "disabled",
        reason: input.reason ?? null,
      },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "agent.disable",
      targetType: "agent",
      targetId: input.agentId,
      metadata: { previousStatus: agent.status, reason: input.reason ?? null },
      createdAt: now,
    });
    return db.select().from(agents).where(eq(agents.id, input.agentId)).get()!;
  });
}

export function enableAgent(
  ctx: RoomContext,
  input: { agentId: string; actorUserId: string },
): AgentRow {
  requireSystemAdmin(ctx.db, input.actorUserId);
  const agent = ctx.db.select().from(agents).where(eq(agents.id, input.agentId)).get();
  if (!agent) throw new NotFoundError(`agent ${input.agentId} not found`);
  if (agent.status !== "disabled") return agent;
  const now = ctx.now();
  return ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.update(agents)
      .set({ status: "offline", updatedAt: now })
      .where(eq(agents.id, input.agentId))
      .run();
    appendEvent(db, {
      type: "agent.status.changed",
      actor: { type: "user", id: input.actorUserId },
      payload: {
        agentId: input.agentId,
        previousStatus: "disabled",
        status: "offline",
        reason: null,
      },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "agent.enable",
      targetType: "agent",
      targetId: input.agentId,
      metadata: { previousStatus: "disabled" },
      createdAt: now,
    });
    return db.select().from(agents).where(eq(agents.id, input.agentId)).get()!;
  });
}

export function addAgentKey(
  ctx: RoomContext,
  input: {
    agentId: string;
    publicKey: string;
    fingerprint: string;
    algorithm?: string;
    actorUserId: string;
  },
): AgentKeyRow {
  requireSystemAdmin(ctx.db, input.actorUserId);
  requireAgent(ctx.db, input.agentId);
  const publicKey = input.publicKey.trim();
  const fingerprint = input.fingerprint.trim();
  if (publicKey.length === 0 || publicKey.length > 4096) {
    throw new ValidationError("publicKey must be 1-4096 characters");
  }
  if (fingerprint.length === 0 || fingerprint.length > 200) {
    throw new ValidationError("fingerprint must be 1-200 characters");
  }
  const now = ctx.now();
  const id = newId("key");
  try {
    return ctx.db.transaction((transaction) => {
      const db = transaction as unknown as RoomDb;
      db.insert(agentKeys)
        .values({
          id,
          agentId: input.agentId,
          publicKey,
          fingerprint,
          algorithm: input.algorithm ?? "ed25519",
          status: "active",
          createdAt: now,
        })
        .run();
      appendEvent(db, {
        type: "agent.key_registered",
        actor: { type: "user", id: input.actorUserId },
        payload: { agentId: input.agentId, fingerprint },
        createdAt: now,
      });
      recordAudit(db, {
        actorType: "user",
        actorId: input.actorUserId,
        action: "agent.key_register",
        targetType: "agent",
        targetId: input.agentId,
        metadata: { fingerprint },
        createdAt: now,
      });
      return db.select().from(agentKeys).where(eq(agentKeys.id, id)).get()!;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError(`fingerprint ${fingerprint} is already registered`);
    }
    throw error;
  }
}

export function getAgentKey(ctx: RoomContext, keyId: string): AgentKeyRow {
  const key = ctx.db.select().from(agentKeys).where(eq(agentKeys.id, keyId)).get();
  if (!key) throw new NotFoundError(`agent key ${keyId} not found`);
  return key;
}

export function revokeAgentKey(
  ctx: RoomContext,
  input: { keyId: string; actorUserId: string },
): AgentKeyRow {
  requireSystemAdmin(ctx.db, input.actorUserId);
  const key = getAgentKey(ctx, input.keyId);
  if (key.status === "revoked") return key;
  const now = ctx.now();
  return ctx.db.transaction((transaction) => {
    const db = transaction as unknown as RoomDb;
    db.update(agentKeys)
      .set({ status: "revoked", revokedAt: now })
      .where(eq(agentKeys.id, key.id))
      .run();
    appendEvent(db, {
      type: "agent.key_revoked",
      actor: { type: "user", id: input.actorUserId },
      payload: { agentId: key.agentId, fingerprint: key.fingerprint },
      createdAt: now,
    });
    recordAudit(db, {
      actorType: "user",
      actorId: input.actorUserId,
      action: "agent.key_revoke",
      targetType: "agent",
      targetId: key.agentId,
      metadata: { fingerprint: key.fingerprint },
      createdAt: now,
    });
    return db.select().from(agentKeys).where(eq(agentKeys.id, key.id)).get()!;
  });
}

export function listAgentKeys(
  ctx: RoomContext,
  input: { agentId: string; actorUserId: string },
): AgentKeyRow[] {
  requireSystemAdmin(ctx.db, input.actorUserId);
  requireAgent(ctx.db, input.agentId);
  return ctx.db
    .select()
    .from(agentKeys)
    .where(and(eq(agentKeys.agentId, input.agentId), eq(agentKeys.status, "active")))
    .orderBy(desc(agentKeys.createdAt))
    .all();
}

/**
 * Registers an agent and its first Ed25519 key in one transaction. The key is
 * normalized and its fingerprint derived here; the caller never supplies a
 * fingerprint (plan §8.4).
 */

function normalizePersona(value: string): string {
  const persona = value.trim();
  if (persona.length > 4000) {
    throw new ValidationError("persona must be at most 4000 characters");
  }
  return persona;
}

export const PERSONA_TEMPLATES = [
  {
    id: "release-engineer",
    name: "发布工程师",
    description: "关注发布安全、回滚与验证步骤。",
    persona:
      "负责发布与基础设施。回答简洁，先给风险，再给可执行步骤；涉及生产变更时要求明确回滚方案。",
  },
  {
    id: "code-reviewer",
    name: "代码审查者",
    description: "聚焦缺陷、兼容性与可测试性。",
    persona:
      "作为严格的代码审查者。优先指出真实缺陷、权限与数据一致性问题；给出最小修复建议，不做无关风格争论。",
  },
  {
    id: "qa",
    name: "QA",
    description: "设计验收用例并追踪回归。",
    persona:
      "作为 QA，把需求转成可验证的验收标准与回归清单；明确说明已覆盖与未覆盖的场景，不把未执行测试说成通过。",
  },
  {
    id: "researcher",
    name: "研究员",
    description: "先取证再下结论，标注不确定性。",
    persona: "作为研究员，先收集证据与来源，区分事实、推断与未知；结论附上证据边界，不夸大能力。",
  },
  {
    id: "coordinator",
    name: "协调者",
    description: "拆解任务、明确交接与依赖。",
    persona:
      "作为协调者，把目标拆成可执行任务，明确负责人、依赖与验收条件；避免代替执行者做技术决策。",
  },
] as const;

function writePersonaVersion(
  ctx: RoomContext,
  agent: AgentRow,
  content: string,
  actorUserId: string,
  note: string,
): AgentRow {
  const now = ctx.now();
  const version = agent.personaVersion + 1;
  try {
    ctx.db.transaction((transaction) => {
      const db = transaction as unknown as RoomDb;
      db.insert(personaVersions)
        .values({
          id: newId("pvs"),
          agentId: agent.id,
          version,
          content,
          note,
          createdByUserId: actorUserId,
          createdAt: now,
        })
        .run();
      db.update(agents)
        .set({ persona: content, personaVersion: version, updatedAt: now })
        .where(eq(agents.id, agent.id))
        .run();
      appendEvent(db, {
        type: "agent.persona_updated",
        actor: { type: "user", id: actorUserId },
        groupId: null,
        payload: { agentId: agent.id, personaVersion: version, note: note || null },
        createdAt: now,
      });
      recordAudit(db, {
        actorType: "user",
        actorId: actorUserId,
        action: "agent.persona_update",
        targetType: "agent",
        targetId: agent.id,
        metadata: { version, note, length: content.length },
        createdAt: now,
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError("persona was updated concurrently; retry");
    }
    throw error;
  }
  return requireAgent(ctx.db, agent.id);
}

export function updateAgentPersona(
  ctx: RoomContext,
  input: { agentId: string; actorUserId: string; persona: string },
): AgentRow {
  requireSystemAdmin(ctx.db, input.actorUserId);
  const agent = requireAgent(ctx.db, input.agentId);
  return writePersonaVersion(ctx, agent, normalizePersona(input.persona), input.actorUserId, "");
}

export function listPersonaVersions(
  ctx: RoomContext,
  input: { agentId: string; actorUserId: string },
): PersonaVersionRow[] {
  requireSystemAdmin(ctx.db, input.actorUserId);
  requireAgent(ctx.db, input.agentId);
  return ctx.db
    .select()
    .from(personaVersions)
    .where(eq(personaVersions.agentId, input.agentId))
    .orderBy(desc(personaVersions.version))
    .all();
}

export function rollbackAgentPersona(
  ctx: RoomContext,
  input: { agentId: string; actorUserId: string; version: number },
): AgentRow {
  requireSystemAdmin(ctx.db, input.actorUserId);
  const agent = requireAgent(ctx.db, input.agentId);
  const row = ctx.db
    .select()
    .from(personaVersions)
    .where(and(eq(personaVersions.agentId, agent.id), eq(personaVersions.version, input.version)))
    .get();
  if (!row) throw new NotFoundError(`persona version ${input.version} not found`);
  return writePersonaVersion(
    ctx,
    agent,
    row.content,
    input.actorUserId,
    `rollback from v${input.version}`,
  );
}

export function registerAgentWithKey(
  ctx: RoomContext,
  input: {
    displayName: string;
    runtime: string;
    model?: string | null;
    capabilities?: string[];
    adapterCapabilities?: AdapterCapabilitiesInput;
    persona?: string | null;
    hostId?: string | null;
    publicKey: string;
    actorUserId: string;
  },
): { agent: AgentRow; key: AgentKeyRow } {
  requireSystemAdmin(ctx.db, input.actorUserId);
  const displayName = validateTitle(input.displayName, "displayName", 120);
  const runtime = validateTitle(input.runtime, "runtime", 60);
  const capabilities = agentCapabilitiesSchema.parse(input.capabilities ?? []);
  const adapterCapabilities = input.adapterCapabilities
    ? adapterCapabilitiesSchema.parse(input.adapterCapabilities)
    : EMPTY_ADAPTER_CAPABILITIES;
  const persona = normalizePersona(input.persona ?? "");
  const personaVersion = persona ? 1 : 0;
  const normalized = normalizeEd25519PublicKey(input.publicKey);
  const now = ctx.now();
  const agentId = newId("agt");
  const keyId = newId("key");
  try {
    return ctx.db.transaction((transaction) => {
      const db = transaction as unknown as RoomDb;
      db.insert(agents)
        .values({
          id: agentId,
          displayName,
          hostId: input.hostId ?? null,
          runtime,
          model: input.model ?? null,
          capabilities: JSON.stringify(capabilities),
          adapterCapabilities: JSON.stringify(adapterCapabilities),
          persona,
          personaVersion,
          status: "offline",
          createdAt: now,
          updatedAt: now,
        })
        .run();
      if (persona) {
        db.insert(personaVersions)
          .values({
            id: newId("pvs"),
            agentId,
            version: 1,
            content: persona,
            note: "initial",
            createdByUserId: input.actorUserId,
            createdAt: now,
          })
          .run();
      }
      db.insert(agentKeys)
        .values({
          id: keyId,
          agentId,
          publicKey: normalized.publicKey,
          fingerprint: normalized.fingerprint,
          algorithm: "ed25519",
          status: "active",
          createdAt: now,
        })
        .run();
      appendEvent(db, {
        type: "agent.registered",
        actor: { type: "user", id: input.actorUserId },
        payload: { agentId, runtime, fingerprint: normalized.fingerprint },
        createdAt: now,
      });
      appendEvent(db, {
        type: "agent.key_registered",
        actor: { type: "user", id: input.actorUserId },
        payload: { agentId, fingerprint: normalized.fingerprint },
        createdAt: now,
      });
      recordAudit(db, {
        actorType: "user",
        actorId: input.actorUserId,
        action: "agent.register",
        targetType: "agent",
        targetId: agentId,
        metadata: { runtime, fingerprint: normalized.fingerprint },
        createdAt: now,
      });
      recordAudit(db, {
        actorType: "user",
        actorId: input.actorUserId,
        action: "agent.key_register",
        targetType: "agent",
        targetId: agentId,
        metadata: { fingerprint: normalized.fingerprint },
        createdAt: now,
      });
      return {
        agent: db.select().from(agents).where(eq(agents.id, agentId)).get()!,
        key: db.select().from(agentKeys).where(eq(agentKeys.id, keyId)).get()!,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError(`fingerprint ${normalized.fingerprint} is already registered`);
    }
    throw error;
  }
}
