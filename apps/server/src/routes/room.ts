import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { proposalCreateBodySchema, proposalDecisionBodySchema } from "@room/protocol";
import type { RoomContext } from "../modules/context.js";
import {
  addMember,
  createGroup,
  deleteGroup,
  findAgent,
  findUser,
  getGroup,
  listGroupMembers,
  listMemberCandidates,
  listGroupsForAgent,
  listGroupsForUser,
  removeMember,
  setGroupStatus,
  updateGroup,
  updateMemberRole,
} from "../modules/groups.js";
import {
  deleteMessage,
  getMessage,
  listMessages,
  listThreadMessages,
  listThreadMessagesForAgent,
  postMessage,
} from "../modules/messages.js";
import { listGroupAgents } from "../modules/agents.js";
import { getAgentGroupContext } from "../modules/groupContext.js";
import { closeThread, createThread, getThreadDetail, listThreads } from "../modules/threads.js";
import {
  assignTask,
  cancelTask,
  completeTask,
  createTaskFromMessage,
  getAgentTask,
  getTask,
  listAgentTasks,
  listTasks,
  pauseTask,
  reportTaskProgress,
  resumeTask,
  startTask,
} from "../modules/tasks.js";
import {
  addTaskFinding,
  getTaskBrief,
  getTaskContext,
  listTaskFindings,
  upsertTaskBrief,
} from "../modules/taskContext.js";
import {
  acceptProposal,
  createProposal,
  getProposal,
  listGroupProposals,
  rejectProposal,
  withdrawProposal,
} from "../modules/proposals.js";
import {
  addSkillFile,
  assignSkill,
  createSkill,
  deleteSkill,
  deprecateSkill,
  getAgentSkill,
  getAgentSkillFile,
  getSkill,
  listAgentSkills,
  listSkillFiles,
  listSkills,
  listSkillVersions,
  publishSkill,
  removeSkillFile,
  unassignSkill,
  updateSkill,
} from "../modules/skills.js";
import { createWorkspace, getWorkspace, listWorkspaces } from "../modules/workspaces.js";
import {
  approveApproval,
  getApproval,
  listTaskApprovals,
  rejectApproval,
  requestApproval,
} from "../modules/approvals.js";
import {
  groupDeliveryStats,
  listGroupDeliveries,
  listGroupEvents,
  listThreadEvents,
  retryDelivery,
} from "../modules/events.js";
import { liveSessionAgentIds, requireAgentSession } from "../modules/agentAuth.js";
import { UnauthorizedError, ValidationError } from "../modules/errors.js";
import { requireGroupMember } from "../modules/permissions.js";
import {
  deleteAgentBinding,
  listAgentBindings,
  listAgentDecisions,
  listGroupDecisions,
  decisionStats,
  recordAgentDecision,
  updateDeliveryEvidence,
  upsertAgentBinding,
} from "../modules/adapterContract.js";
import { groupUsageStats, recordDeliveryUsage } from "../modules/usage.js";
import { groupMetrics } from "../modules/metrics.js";
import {
  agentBindingBodySchema,
  agentDecisionBodySchema,
  deliveryEvidenceBodySchema,
  deliveryUsageBodySchema,
  groupAISettingsSchema,
} from "@room/protocol";
import { requireUserPrincipal } from "../auth/plugin.js";

export interface RoomRouteDependencies {
  ctx: RoomContext;
  agentPresenceTtlMs: number;
}

function actorOf(request: FastifyRequest): { type: "user"; id: string } {
  const principal = requireUserPrincipal(request);
  return { type: "user", id: principal.userId };
}

function agentOf(ctx: RoomContext, request: FastifyRequest): string {
  const header = request.headers.authorization;
  const token = header && /^Bearer\s/i.test(header) ? header.replace(/^Bearer\s+/i, "").trim() : "";
  if (!token || !token.startsWith("agt_")) {
    throw new UnauthorizedError("agent bearer token required");
  }
  return requireAgentSession(ctx, token).agent.id;
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    throw new ValidationError(
      result.error.issues
        .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
        .join("; "),
    );
  }
  return result.data;
}

function query<T>(request: FastifyRequest): T {
  return (request.query ?? {}) as T;
}

function params<T>(request: FastifyRequest): T {
  return request.params as T;
}

function assertMemberType(value: string): asserts value is "user" | "agent" {
  if (value !== "user" && value !== "agent") {
    throw new ValidationError("memberType must be user or agent");
  }
}

function limitOf(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  if (!/^\d+$/.test(value)) {
    throw new ValidationError("limit must be a positive integer");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ValidationError("limit must be a positive integer");
  }
  return parsed;
}

function enumParam<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  name: string,
): T | undefined {
  if (value === undefined || value === "") return undefined;
  if (!allowed.includes(value as T)) {
    throw new ValidationError(`${name} must be one of ${allowed.join(", ")}`);
  }
  return value as T;
}

/** Strict non-negative integer query parameter; empty means absent. */
function intParam(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value === "") return undefined;
  if (!/^\d+$/.test(value)) {
    throw new ValidationError(`${name} must be a non-negative integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new ValidationError(`${name} must be a non-negative integer`);
  }
  return parsed;
}

const createGroupBody = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullish(),
});

const updateGroupBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(2000).nullish(),
  settings: groupAISettingsSchema.optional(),
  status: z.enum(["active", "archived"]).optional(),
});

const addMemberBody = z.object({
  memberType: z.enum(["user", "agent"]),
  memberId: z.string().trim().min(1).max(80),
  memberRole: z.enum(["owner", "admin", "member"]).optional(),
});

const updateMemberRoleBody = z.object({
  memberRole: z.enum(["owner", "admin", "member"]),
});

const postMessageBody = z.object({
  content: z.string().min(1).max(20000),
  threadId: z.string().trim().min(1).nullish(),
  replyToMessageId: z.string().trim().min(1).nullish(),
  rootMessageId: z.string().trim().min(1).nullish(),
  clientMessageId: z.string().trim().min(1).max(120).nullish(),
});

const createThreadBody = z.object({
  sourceMessageId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200),
});

const createTaskBody = z.object({
  sourceMessageId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).nullish(),
  assignedAgentId: z.string().trim().min(1).nullish(),
  workspaceId: z.string().trim().min(1).nullish(),
  maxTokens: z.number().int().min(1).max(100_000_000).nullish(),
  idempotencyKey: z.string().trim().min(1).max(120).nullish(),
});

const taskBriefBody = z.object({
  goal: z.string().trim().min(1).max(2000),
  context: z.string().trim().max(8000).nullish(),
  acceptance: z.string().trim().max(8000).nullish(),
  constraints: z.string().trim().max(8000).nullish(),
});
const taskFindingBody = z.object({
  kind: z.enum(["finding", "artifact"]).default("finding"),
  summary: z.string().trim().min(1).max(500),
  detail: z.string().trim().max(8000).nullish(),
  uri: z.string().trim().max(1000).nullish(),
  idempotencyKey: z.string().trim().min(1).max(200).nullish(),
});
const createWorkspaceBody = z.object({ name: z.string().trim().min(1).max(100) });
const skillTags = z.array(z.string().trim().min(1).max(40)).max(10);
const createSkillBody = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    skillMd: z.string().max(100000).optional(),
    description: z.string().trim().max(2000).optional(),
    content: z.string().max(20000).optional(),
    source: z.string().trim().max(500).nullish(),
    tags: skillTags.optional(),
  })
  .refine((body) => Boolean(body.name || body.skillMd), {
    message: "name or skillMd is required",
  });
const updateSkillBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  skillMd: z.string().max(100000).optional(),
  description: z.string().trim().max(2000).optional(),
  content: z.string().max(20000).optional(),
  source: z.string().trim().max(500).nullish(),
  tags: skillTags.optional(),
});
const skillFileBody = z.object({
  path: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(1).max(100),
  content: z.string().max(600000),
});

const assignTaskBody = z.object({ agentId: z.string().trim().min(1) });
const progressBody = z.object({
  percent: z.number().int().min(0).max(100).optional(),
  stage: z.string().trim().max(200).optional(),
  message: z.string().trim().max(2000).optional(),
});
const completeBody = z.object({
  outcome: z.enum(["succeeded", "failed"]),
  summary: z.string().trim().min(1).max(10000),
  result: z.string().max(20000).nullish(),
  error: z.string().max(4000).nullish(),
});
const cancelBody = z.object({ reason: z.string().trim().max(2000).nullish() });
const approvalBody = z.object({
  title: z.string().trim().min(1).max(200),
  details: z.string().trim().max(4000).nullish(),
  expiresAt: z.number().int().positive().nullish(),
});
const rejectBody = z.object({ reason: z.string().trim().min(1).max(2000) });

export function registerRoomRoutes(app: FastifyInstance, deps: RoomRouteDependencies): void {
  const { ctx } = deps;

  app.get("/api/v1/groups", async (request) => {
    const actor = actorOf(request);
    return { groups: listGroupsForUser(ctx, { userId: actor.id }) };
  });

  app.post("/api/v1/groups", async (request, reply) => {
    const actor = actorOf(request);
    const body = parseBody(createGroupBody, request.body);
    const group = createGroup(ctx, {
      name: body.name,
      description: body.description ?? null,
      createdByUserId: actor.id,
    });
    reply.code(201);
    return { group };
  });

  app.get("/api/v1/groups/:groupId", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    requireGroupMember(ctx.db, groupId, actor);
    return { group: getGroup(ctx, groupId) };
  });

  app.patch("/api/v1/groups/:groupId", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const body = parseBody(updateGroupBody, request.body);
    if (body.status !== undefined) {
      return {
        group: setGroupStatus(ctx, {
          groupId,
          actorUserId: actor.id,
          status: body.status,
        }),
      };
    }
    return {
      group: updateGroup(ctx, {
        groupId,
        actorUserId: actor.id,
        name: body.name,
        description: body.description,
        settings: body.settings,
      }),
    };
  });

  app.delete("/api/v1/groups/:groupId", async (request, reply) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    deleteGroup(ctx, { groupId, actorUserId: actor.id });
    reply.code(204);
  });

  app.get("/api/v1/groups/:groupId/members", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const online = liveSessionAgentIds(ctx, deps.agentPresenceTtlMs);
    const members = listGroupMembers(ctx, { groupId, viewerUserId: actor.id }).map((member) => {
      const profile =
        member.memberType === "user"
          ? findUser(ctx, member.memberId)
          : findAgent(ctx, member.memberId);
      return {
        groupId: member.groupId,
        memberType: member.memberType,
        memberId: member.memberId,
        memberRole: member.memberRole,
        joinedAt: member.joinedAt,
        displayName: profile?.displayName ?? member.memberId,
        status: profile?.status ?? "unknown",
        online: member.memberType === "agent" ? online.has(member.memberId) : undefined,
      };
    });
    return { members };
  });

  app.get("/api/v1/groups/:groupId/member-candidates", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const queryParams = query<{ memberType?: string; q?: string; limit?: string }>(request);
    const memberType = z.enum(["user", "agent"]).safeParse(queryParams.memberType);
    if (!memberType.success) {
      throw new ValidationError("memberType must be user or agent");
    }
    const candidates = listMemberCandidates(ctx, {
      groupId,
      viewerUserId: actor.id,
      memberType: memberType.data,
      query: queryParams.q,
      limit: limitOf(queryParams.limit, 50),
    });
    return { candidates };
  });

  app.post("/api/v1/groups/:groupId/members", async (request, reply) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const body = parseBody(addMemberBody, request.body);
    const member = addMember(ctx, {
      groupId,
      actorUserId: actor.id,
      memberType: body.memberType,
      memberId: body.memberId,
      memberRole: body.memberRole,
    });
    reply.code(201);
    return { member };
  });

  app.patch("/api/v1/groups/:groupId/members/:memberType/:memberId", async (request) => {
    const actor = actorOf(request);
    const { groupId, memberType, memberId } = params<{
      groupId: string;
      memberType: string;
      memberId: string;
    }>(request);
    assertMemberType(memberType);
    const body = parseBody(updateMemberRoleBody, request.body);
    return {
      member: updateMemberRole(ctx, {
        groupId,
        actorUserId: actor.id,
        memberType,
        memberId,
        memberRole: body.memberRole,
      }),
    };
  });

  app.delete("/api/v1/groups/:groupId/members/:memberType/:memberId", async (request, reply) => {
    const actor = actorOf(request);
    const { groupId, memberType, memberId } = params<{
      groupId: string;
      memberType: string;
      memberId: string;
    }>(request);
    assertMemberType(memberType);
    removeMember(ctx, { groupId, actorUserId: actor.id, memberType, memberId });
    reply.code(204);
  });

  app.get("/api/v1/groups/:groupId/agents", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    return { agents: listGroupAgents(ctx, { groupId, viewerUserId: actor.id }) };
  });

  app.get("/api/v1/groups/:groupId/messages", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const { limit, cursor, before } = query<{
      limit?: string;
      cursor?: string;
      before?: string;
    }>(request);
    return listMessages(ctx, {
      groupId,
      viewer: actor,
      limit: limitOf(limit, 50),
      cursor: intParam(cursor, "cursor"),
      before: intParam(before, "before"),
    });
  });

  app.post("/api/v1/groups/:groupId/messages", async (request, reply) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const body = parseBody(postMessageBody, request.body);
    const message = postMessage(ctx, {
      groupId,
      actor,
      content: body.content,
      threadId: body.threadId ?? null,
      replyToMessageId: body.replyToMessageId ?? null,
      clientMessageId: body.clientMessageId ?? null,
    });
    reply.code(201);
    return { message };
  });

  app.delete("/api/v1/messages/:messageId", async (request, reply) => {
    const actor = actorOf(request);
    const { messageId } = params<{ messageId: string }>(request);
    deleteMessage(ctx, { messageId, actor });
    reply.code(204);
  });

  app.get("/api/v1/messages/:messageId", async (request) => {
    const actor = actorOf(request);
    const { messageId } = params<{ messageId: string }>(request);
    return { message: getMessage(ctx, { messageId, viewer: actor }) };
  });

  app.get("/api/v1/groups/:groupId/threads", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const { status, limit, cursor } = query<{
      status?: "open" | "closed" | "failed";
      limit?: string;
      cursor?: string;
    }>(request);
    return listThreads(ctx, {
      groupId,
      viewer: actor,
      status: enumParam(status, ["open", "closed", "failed"] as const, "status"),
      limit: limitOf(limit, 50),
      cursor: cursor || undefined,
    });
  });

  app.post("/api/v1/groups/:groupId/threads", async (request, reply) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const body = parseBody(createThreadBody, request.body);
    const thread = createThread(ctx, {
      groupId,
      sourceMessageId: body.sourceMessageId,
      title: body.title,
      createdByUserId: actor.id,
    });
    reply.code(201);
    return { thread };
  });

  app.get("/api/v1/threads/:threadId", async (request) => {
    const actor = actorOf(request);
    const { threadId } = params<{ threadId: string }>(request);
    return getThreadDetail(ctx, { threadId, viewer: actor });
  });

  app.post("/api/v1/threads/:threadId/close", async (request) => {
    const actor = actorOf(request);
    const { threadId } = params<{ threadId: string }>(request);
    return { thread: closeThread(ctx, { threadId, actorUserId: actor.id }) };
  });

  app.get("/api/v1/threads/:threadId/messages", async (request) => {
    const actor = actorOf(request);
    const { threadId } = params<{ threadId: string }>(request);
    const { limit, cursor, before } = query<{
      limit?: string;
      cursor?: string;
      before?: string;
    }>(request);
    return listThreadMessages(ctx, {
      threadId,
      viewer: actor,
      limit: limitOf(limit, 50),
      cursor: intParam(cursor, "cursor"),
      before: intParam(before, "before"),
    });
  });

  app.post("/api/v1/threads/:threadId/messages", async (request, reply) => {
    const actor = actorOf(request);
    const { threadId } = params<{ threadId: string }>(request);
    const body = parseBody(postMessageBody, request.body);
    const detail = getThreadDetail(ctx, { threadId, viewer: actor });
    const message = postMessage(ctx, {
      groupId: detail.thread.groupId,
      actor,
      content: body.content,
      threadId,
      replyToMessageId: body.replyToMessageId ?? null,
      clientMessageId: body.clientMessageId ?? null,
    });
    reply.code(201);
    return { message };
  });

  app.get("/api/v1/threads/:threadId/events", async (request) => {
    const actor = actorOf(request);
    const { threadId } = params<{ threadId: string }>(request);
    const { limit, cursor } = query<{ limit?: string; cursor?: string }>(request);
    return listThreadEvents(ctx, {
      threadId,
      viewer: actor,
      limit: limitOf(limit, 50),
      cursor,
    });
  });

  app.get("/api/v1/groups/:groupId/tasks", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const { status, limit, cursor } = query<{
      status?: string;
      limit?: string;
      cursor?: string;
    }>(request);
    return listTasks(ctx, {
      groupId,
      viewerUserId: actor.id,
      status: enumParam(
        status,
        [
          "queued",
          "assigned",
          "running",
          "waiting_approval",
          "paused",
          "succeeded",
          "failed",
          "cancelled",
        ] as const,
        "status",
      ),
      limit: limitOf(limit, 50),
      cursor,
    });
  });

  app.post("/api/v1/groups/:groupId/tasks", async (request, reply) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const body = parseBody(createTaskBody, request.body);
    const created = createTaskFromMessage(ctx, {
      groupId,
      sourceMessageId: body.sourceMessageId,
      title: body.title,
      description: body.description ?? null,
      assignedAgentId: body.assignedAgentId ?? null,
      workspaceId: body.workspaceId ?? null,
      maxTokens: body.maxTokens ?? null,
      createdByUserId: actor.id,
      idempotencyKey: body.idempotencyKey ?? null,
    });
    reply.code(201);
    return created;
  });

  app.get("/api/v1/groups/:groupId/workspaces", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    return { workspaces: listWorkspaces(ctx, { groupId, viewerUserId: actor.id }) };
  });

  app.post("/api/v1/groups/:groupId/workspaces", async (request, reply) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const body = parseBody(createWorkspaceBody, request.body);
    const workspace = createWorkspace(ctx, {
      groupId,
      actorUserId: actor.id,
      name: body.name,
    });
    reply.code(201);
    return { workspace };
  });

  app.get("/api/v1/workspaces/:workspaceId", async (request) => {
    const actor = actorOf(request);
    const { workspaceId } = params<{ workspaceId: string }>(request);
    return { workspace: getWorkspace(ctx, { workspaceId, viewerUserId: actor.id }) };
  });

  app.get("/api/v1/groups/:groupId/skills", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    return { skills: listSkills(ctx, { groupId, viewerUserId: actor.id }) };
  });

  app.post("/api/v1/groups/:groupId/skills", async (request, reply) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const body = parseBody(createSkillBody, request.body);
    const skill = createSkill(ctx, {
      groupId,
      actorUserId: actor.id,
      name: body.name ?? "",
      skillMd: body.skillMd,
      description: body.description,
      content: body.content,
      source: body.source,
      tags: body.tags,
    });
    reply.code(201);
    return { skill };
  });

  app.get("/api/v1/skills/:skillId", async (request) => {
    const actor = actorOf(request);
    const { skillId } = params<{ skillId: string }>(request);
    return { skill: getSkill(ctx, { skillId, viewerUserId: actor.id }) };
  });

  app.patch("/api/v1/skills/:skillId", async (request) => {
    const actor = actorOf(request);
    const { skillId } = params<{ skillId: string }>(request);
    const body = parseBody(updateSkillBody, request.body);
    return {
      skill: updateSkill(ctx, {
        skillId,
        actorUserId: actor.id,
        ...body,
      }),
    };
  });

  app.delete("/api/v1/skills/:skillId", async (request, reply) => {
    const actor = actorOf(request);
    const { skillId } = params<{ skillId: string }>(request);
    deleteSkill(ctx, { skillId, actorUserId: actor.id });
    reply.code(204);
    return null;
  });

  app.post("/api/v1/skills/:skillId/agents/:agentId", async (request) => {
    const actor = actorOf(request);
    const { skillId, agentId } = params<{ skillId: string; agentId: string }>(request);
    return { skill: assignSkill(ctx, { skillId, agentId, actorUserId: actor.id }) };
  });

  app.delete("/api/v1/skills/:skillId/agents/:agentId", async (request) => {
    const actor = actorOf(request);
    const { skillId, agentId } = params<{ skillId: string; agentId: string }>(request);
    return { skill: unassignSkill(ctx, { skillId, agentId, actorUserId: actor.id }) };
  });

  app.post("/api/v1/skills/:skillId/publish", async (request) => {
    const actor = actorOf(request);
    const { skillId } = params<{ skillId: string }>(request);
    return publishSkill(ctx, { skillId, actorUserId: actor.id });
  });

  app.post("/api/v1/skills/:skillId/deprecate", async (request) => {
    const actor = actorOf(request);
    const { skillId } = params<{ skillId: string }>(request);
    return { skill: deprecateSkill(ctx, { skillId, actorUserId: actor.id }) };
  });

  app.get("/api/v1/skills/:skillId/versions", async (request) => {
    const actor = actorOf(request);
    const { skillId } = params<{ skillId: string }>(request);
    return { versions: listSkillVersions(ctx, { skillId, viewerUserId: actor.id }) };
  });

  app.get("/api/v1/skills/:skillId/files", async (request) => {
    const actor = actorOf(request);
    const { skillId } = params<{ skillId: string }>(request);
    return { files: listSkillFiles(ctx, { skillId, viewerUserId: actor.id }) };
  });

  app.put("/api/v1/skills/:skillId/files", async (request, reply) => {
    const actor = actorOf(request);
    const { skillId } = params<{ skillId: string }>(request);
    const body = parseBody(skillFileBody, request.body);
    const file = addSkillFile(ctx, {
      skillId,
      actorUserId: actor.id,
      path: body.path,
      mimeType: body.mimeType,
      content: body.content,
    });
    reply.code(201);
    return { file };
  });

  app.delete("/api/v1/skills/:skillId/files", async (request, reply) => {
    const actor = actorOf(request);
    const { skillId } = params<{ skillId: string }>(request);
    const body = parseBody(z.object({ path: z.string().trim().min(1).max(200) }), request.body);
    removeSkillFile(ctx, { skillId, actorUserId: actor.id, path: body.path });
    reply.code(204);
    return null;
  });

  app.get("/api/v1/agent/skills", async (request) => {
    const agent = agentOf(ctx, request);
    const query = request.query as { groupId?: string; q?: string; tag?: string };
    return {
      skills: listAgentSkills(ctx, {
        agentId: agent,
        groupId: query.groupId,
        q: query.q,
        tag: query.tag,
      }),
    };
  });

  app.get("/api/v1/agent/skills/:skillId", async (request) => {
    const agent = agentOf(ctx, request);
    const { skillId } = params<{ skillId: string }>(request);
    return getAgentSkill(ctx, { agentId: agent, skillId });
  });

  app.get("/api/v1/agent/skills/:skillId/files", async (request) => {
    const agent = agentOf(ctx, request);
    const { skillId } = params<{ skillId: string }>(request);
    const path = (request.query as { path?: string }).path;
    if (!path) throw new ValidationError("path query parameter is required");
    return getAgentSkillFile(ctx, { agentId: agent, skillId, path });
  });

  app.get("/api/v1/groups/:groupId/deliveries/stats", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    return groupDeliveryStats(ctx, { groupId, viewer: actor });
  });

  app.get("/api/v1/groups/:groupId/deliveries", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const { limit, cursor, status, agentId } = query<{
      limit?: string;
      cursor?: string;
      status?: string;
      agentId?: string;
    }>(request);
    const deliveryStatus = z.enum(["pending", "delivered", "acked", "failed"]).safeParse(status);
    if (status !== undefined && status !== "" && !deliveryStatus.success) {
      throw new ValidationError("status must be pending, delivered, acked or failed");
    }
    return listGroupDeliveries(ctx, {
      groupId,
      viewer: actor,
      limit: limitOf(limit, 50),
      cursor,
      status: deliveryStatus.success ? deliveryStatus.data : undefined,
      agentId,
    });
  });

  app.post("/api/v1/groups/:groupId/deliveries/:deliveryId/retry", async (request) => {
    const actor = actorOf(request);
    const { groupId, deliveryId } = params<{ groupId: string; deliveryId: string }>(request);
    return {
      delivery: retryDelivery(ctx, { groupId, deliveryId, actorUserId: actor.id }),
    };
  });

  app.get("/api/v1/agent/groups", async (request) => {
    const agentId = agentOf(ctx, request);
    const { limit } = query<{ limit?: string }>(request);
    return { groups: listGroupsForAgent(ctx, { agentId, limit: limitOf(limit, 50) }) };
  });

  app.get("/api/v1/agent/groups/:groupId/context", async (request) => {
    const agentId = agentOf(ctx, request);
    const { groupId } = params<{ groupId: string }>(request);
    const { after, before, limit, threadId, taskId } = query<{
      after?: string;
      before?: string;
      limit?: string;
      threadId?: string;
      taskId?: string;
    }>(request);
    return getAgentGroupContext(ctx, {
      agentId,
      groupId,
      after: intParam(after, "after"),
      before: intParam(before, "before"),
      limit: limitOf(limit, 30),
      threadId: threadId ?? null,
      taskId: taskId ?? null,
    });
  });

  app.get("/api/v1/agent/bindings", async (request) => {
    const agentId = agentOf(ctx, request);
    return { bindings: listAgentBindings(ctx, agentId) };
  });

  app.put("/api/v1/agent/groups/:groupId/binding", async (request) => {
    const agentId = agentOf(ctx, request);
    const { groupId } = params<{ groupId: string }>(request);
    const binding = upsertAgentBinding(ctx, {
      agentId,
      groupId,
      binding: parseBody(agentBindingBodySchema, request.body),
    });
    return { binding };
  });

  app.delete("/api/v1/agent/groups/:groupId/binding", async (request, reply) => {
    const agentId = agentOf(ctx, request);
    const { groupId } = params<{ groupId: string }>(request);
    deleteAgentBinding(ctx, { agentId, groupId });
    return reply.status(204).send();
  });

  app.post("/api/v1/agent/deliveries/:deliveryId/usage", async (request) => {
    const agentId = agentOf(ctx, request);
    const { deliveryId } = params<{ deliveryId: string }>(request);
    return {
      usage: recordDeliveryUsage(ctx, {
        deliveryId,
        agentId,
        body: parseBody(deliveryUsageBodySchema, request.body),
      }),
    };
  });

  app.post("/api/v1/agent/deliveries/:deliveryId/evidence", async (request) => {
    const agentId = agentOf(ctx, request);
    const { deliveryId } = params<{ deliveryId: string }>(request);
    return updateDeliveryEvidence(ctx, {
      agentId,
      deliveryId,
      body: parseBody(deliveryEvidenceBodySchema, request.body),
    });
  });

  app.post("/api/v1/agent/groups/:groupId/messages/:messageId/decision", async (request) => {
    const agentId = agentOf(ctx, request);
    const { groupId, messageId } = params<{ groupId: string; messageId: string }>(request);
    const decision = recordAgentDecision(ctx, {
      agentId,
      groupId,
      messageId,
      body: parseBody(agentDecisionBodySchema, request.body),
    });
    return {
      decision: {
        id: decision.id,
        agentId: decision.agentId,
        messageId: decision.messageId,
        decision: decision.decision,
        reasonCode: decision.reasonCode,
        reason: decision.reason,
        wakeAfter: decision.wakeAfter === null ? null : new Date(decision.wakeAfter).toISOString(),
        createdAt: new Date(decision.createdAt).toISOString(),
      },
    };
  });

  app.get("/api/v1/agent/groups/:groupId/decisions", async (request) => {
    const agentId = agentOf(ctx, request);
    const { groupId } = params<{ groupId: string }>(request);
    const { limit } = query<{ limit?: string }>(request);
    return {
      decisions: listAgentDecisions(ctx, {
        agentId,
        groupId,
        limit: limitOf(limit, 100),
      }),
    };
  });

  app.get("/api/v1/groups/:groupId/token-usage", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const { since, until } = query<{ since?: string; until?: string }>(request);
    return groupUsageStats(ctx, {
      groupId,
      viewerUserId: actor.id,
      since: since === undefined ? undefined : Number(since),
      until: until === undefined ? undefined : Number(until),
    });
  });

  app.get("/api/v1/groups/:groupId/metrics", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const { since, until } = query<{ since?: string; until?: string }>(request);
    return groupMetrics(ctx, {
      groupId,
      viewerUserId: actor.id,
      since: since === undefined ? undefined : Number(since),
      until: until === undefined ? undefined : Number(until),
    });
  });

  app.get("/api/v1/groups/:groupId/decisions/stats", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    return decisionStats(ctx, { groupId, actorUserId: actor.id });
  });

  app.get("/api/v1/groups/:groupId/decisions", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const { limit } = query<{ limit?: string }>(request);
    return {
      decisions: listGroupDecisions(ctx, {
        groupId,
        actorUserId: actor.id,
        limit: limitOf(limit, 100),
      }),
    };
  });

  app.get("/api/v1/agent/groups/:groupId/messages", async (request) => {
    const agentId = agentOf(ctx, request);
    const { groupId } = params<{ groupId: string }>(request);
    const { limit, cursor, before } = query<{
      limit?: string;
      cursor?: string;
      before?: string;
    }>(request);
    return listMessages(ctx, {
      groupId,
      viewer: { type: "agent", id: agentId },
      limit: limitOf(limit, 50),
      cursor: intParam(cursor, "cursor"),
      before: intParam(before, "before"),
    });
  });

  app.post("/api/v1/agent/groups/:groupId/messages", async (request, reply) => {
    const agentId = agentOf(ctx, request);
    const { groupId } = params<{ groupId: string }>(request);
    const body = parseBody(postMessageBody, request.body);
    const message = postMessage(ctx, {
      groupId,
      actor: { type: "agent", id: agentId },
      content: body.content,
      threadId: body.threadId ?? null,
      rootMessageId: body.rootMessageId ?? null,
      replyToMessageId: body.replyToMessageId ?? null,
      clientMessageId: body.clientMessageId ?? null,
    });
    reply.code(201);
    return { message };
  });

  app.get("/api/v1/agent/groups/:groupId/events", async (request) => {
    const agentId = agentOf(ctx, request);
    const { groupId } = params<{ groupId: string }>(request);
    const { limit, cursor } = query<{ limit?: string; cursor?: string }>(request);
    return listGroupEvents(ctx, {
      groupId,
      viewer: { type: "agent", id: agentId },
      limit: limitOf(limit, 50),
      cursor,
    });
  });

  app.get("/api/v1/agent/tasks", async (request) => {
    const agentId = agentOf(ctx, request);
    const { includeTerminal } = query<{ includeTerminal?: string }>(request);
    return {
      tasks: listAgentTasks(ctx, {
        agentId,
        includeTerminal: includeTerminal === "true",
      }),
    };
  });

  app.get("/api/v1/agent/tasks/:taskId", async (request) => {
    const agentId = agentOf(ctx, request);
    const { taskId } = params<{ taskId: string }>(request);
    return getAgentTask(ctx, { agentId, taskId });
  });

  app.get("/api/v1/agent/threads/:threadId/messages", async (request) => {
    const agentId = agentOf(ctx, request);
    const { threadId } = params<{ threadId: string }>(request);
    const { limit, cursor, before } = query<{
      limit?: string;
      cursor?: string;
      before?: string;
    }>(request);
    return listThreadMessagesForAgent(ctx, {
      agentId,
      threadId,
      limit: limitOf(limit, 50),
      cursor: intParam(cursor, "cursor"),
      before: intParam(before, "before"),
    });
  });

  app.get("/api/v1/tasks/:taskId", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    return { task: getTask(ctx, { taskId, viewerUserId: actor.id }) };
  });

  app.get("/api/v1/tasks/:taskId/context", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    return getTaskContext(ctx, { taskId, viewer: { type: "user", id: actor.id } });
  });

  app.get("/api/v1/tasks/:taskId/brief", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    return { brief: getTaskBrief(ctx, { taskId, viewer: { type: "user", id: actor.id } }) };
  });

  app.put("/api/v1/tasks/:taskId/brief", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    const body = parseBody(taskBriefBody, request.body);
    return {
      brief: upsertTaskBrief(ctx, {
        taskId,
        actorUserId: actor.id,
        goal: body.goal,
        context: body.context ?? null,
        acceptance: body.acceptance ?? null,
        constraints: body.constraints ?? null,
      }),
    };
  });

  app.get("/api/v1/tasks/:taskId/findings", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    return {
      findings: listTaskFindings(ctx, {
        taskId,
        viewer: { type: "user", id: actor.id },
      }),
    };
  });

  app.get("/api/v1/agent/tasks/:taskId/context", async (request) => {
    const agentId = agentOf(ctx, request);
    const { taskId } = params<{ taskId: string }>(request);
    return getTaskContext(ctx, { taskId, viewer: { type: "agent", id: agentId } });
  });

  app.post("/api/v1/agent/tasks/:taskId/findings", async (request) => {
    const agentId = agentOf(ctx, request);
    const { taskId } = params<{ taskId: string }>(request);
    const body = parseBody(taskFindingBody, request.body);
    return {
      finding: addTaskFinding(ctx, {
        taskId,
        agentId,
        kind: body.kind,
        summary: body.summary,
        detail: body.detail ?? null,
        uri: body.uri ?? null,
        idempotencyKey: body.idempotencyKey ?? null,
      }),
    };
  });

  app.post("/api/v1/tasks/:taskId/assign", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    const body = parseBody(assignTaskBody, request.body);
    return { task: assignTask(ctx, { taskId, agentId: body.agentId, actorUserId: actor.id }) };
  });

  app.post("/api/v1/tasks/:taskId/start", async (request) => {
    const agentId = agentOf(ctx, request);
    const { taskId } = params<{ taskId: string }>(request);
    return startTask(ctx, { taskId, agentId });
  });

  app.post("/api/v1/tasks/:taskId/progress", async (request) => {
    const agentId = agentOf(ctx, request);
    const { taskId } = params<{ taskId: string }>(request);
    const body = parseBody(progressBody, request.body);
    return reportTaskProgress(ctx, {
      taskId,
      agentId,
      percent: body.percent,
      stage: body.stage,
      message: body.message,
    });
  });

  app.post("/api/v1/tasks/:taskId/complete", async (request) => {
    const agentId = agentOf(ctx, request);
    const { taskId } = params<{ taskId: string }>(request);
    const body = parseBody(completeBody, request.body);
    return completeTask(ctx, {
      taskId,
      agentId,
      outcome: body.outcome,
      summary: body.summary,
      result: body.result ?? null,
      error: body.error ?? null,
    });
  });

  app.post("/api/v1/tasks/:taskId/pause", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    return pauseTask(ctx, { taskId, actorUserId: actor.id });
  });

  app.post("/api/v1/tasks/:taskId/resume", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    return resumeTask(ctx, { taskId, actorUserId: actor.id });
  });

  app.post("/api/v1/tasks/:taskId/cancel", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    const body = parseBody(cancelBody, request.body);
    return { task: cancelTask(ctx, { taskId, actorUserId: actor.id, reason: body.reason }) };
  });

  app.get("/api/v1/tasks/:taskId/approvals", async (request) => {
    const actor = actorOf(request);
    const { taskId } = params<{ taskId: string }>(request);
    return { approvals: listTaskApprovals(ctx, { taskId, viewerUserId: actor.id }) };
  });

  app.post("/api/v1/tasks/:taskId/approvals", async (request, reply) => {
    const agentId = agentOf(ctx, request);
    const { taskId } = params<{ taskId: string }>(request);
    const body = parseBody(approvalBody, request.body);
    const approval = requestApproval(ctx, {
      taskId,
      agentId,
      title: body.title,
      details: body.details ?? null,
      expiresAt: body.expiresAt ?? null,
    });
    reply.code(201);
    return { approval };
  });

  app.get("/api/v1/approvals/:approvalId", async (request) => {
    const actor = actorOf(request);
    const { approvalId } = params<{ approvalId: string }>(request);
    return getApproval(ctx, { approvalId, viewerUserId: actor.id });
  });

  app.post("/api/v1/approvals/:approvalId/approve", async (request) => {
    const actor = actorOf(request);
    const { approvalId } = params<{ approvalId: string }>(request);
    return approveApproval(ctx, { approvalId, actorUserId: actor.id });
  });

  app.post("/api/v1/approvals/:approvalId/reject", async (request) => {
    const actor = actorOf(request);
    const { approvalId } = params<{ approvalId: string }>(request);
    const body = parseBody(rejectBody, request.body);
    return rejectApproval(ctx, {
      approvalId,
      actorUserId: actor.id,
      reason: body.reason,
    });
  });

  app.post("/api/v1/agent/groups/:groupId/proposals", async (request) => {
    const agentId = agentOf(ctx, request);
    const { groupId } = params<{ groupId: string }>(request);
    return {
      proposal: createProposal(ctx, {
        agentId,
        groupId,
        body: parseBody(proposalCreateBodySchema, request.body),
      }),
    };
  });

  app.get("/api/v1/groups/:groupId/proposals", async (request) => {
    const actor = actorOf(request);
    const { groupId } = params<{ groupId: string }>(request);
    const queryValue = query<{ status?: string; limit?: string; cursor?: string }>(request);
    const status = queryValue.status
      ? z.enum(["pending", "accepted", "rejected", "withdrawn"]).parse(queryValue.status)
      : undefined;
    return listGroupProposals(ctx, {
      groupId,
      viewerUserId: actor.id,
      ...(status ? { status } : {}),
      limit: limitOf(queryValue.limit, 20),
      cursor: queryValue.cursor ?? null,
    });
  });

  app.get("/api/v1/proposals/:proposalId", async (request) => {
    const actor = actorOf(request);
    const { proposalId } = params<{ proposalId: string }>(request);
    return getProposal(ctx, { proposalId, viewerUserId: actor.id });
  });

  app.post("/api/v1/proposals/:proposalId/accept", async (request) => {
    const actor = actorOf(request);
    const { proposalId } = params<{ proposalId: string }>(request);
    return acceptProposal(ctx, {
      proposalId,
      actorUserId: actor.id,
      body: parseBody(proposalDecisionBodySchema, request.body),
    });
  });

  app.post("/api/v1/proposals/:proposalId/reject", async (request) => {
    const actor = actorOf(request);
    const { proposalId } = params<{ proposalId: string }>(request);
    return rejectProposal(ctx, {
      proposalId,
      actorUserId: actor.id,
      body: parseBody(proposalDecisionBodySchema, request.body),
    });
  });

  app.post("/api/v1/agent/proposals/:proposalId/withdraw", async (request) => {
    const agentId = agentOf(ctx, request);
    const { proposalId } = params<{ proposalId: string }>(request);
    return withdrawProposal(ctx, { proposalId, agentId });
  });

  app.get("/api/v1/events", async (request) => {
    const actor = actorOf(request);
    const { groupId, limit, cursor } = query<{
      groupId?: string;
      limit?: string;
      cursor?: string;
    }>(request);
    if (!groupId) throw new ValidationError("groupId is required");
    return listGroupEvents(ctx, {
      groupId,
      viewer: actor,
      limit: limitOf(limit, 50),
      cursor,
    });
  });
}
