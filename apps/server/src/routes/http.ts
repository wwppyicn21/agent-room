import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { adapterCapabilitiesSchema, rbacRoleSchema } from "@room/protocol";
import type { AgentHub } from "../modules/agentHub.js";
import {
  addAgentKey,
  disableAgent,
  enableAgent,
  getAgent,
  getAgentKey,
  listAgentKeys,
  listAgents,
  registerAgentWithKey,
  revokeAgentKey,
  PERSONA_TEMPLATES,
  listPersonaVersions,
  rollbackAgentPersona,
  updateAgentPersona,
} from "../modules/agents.js";
import {
  closeAgentSessionsForKey,
  getServerId,
  liveSessionAgentIds,
} from "../modules/agentAuth.js";
import type { RoomContext } from "../modules/context.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../modules/errors.js";
import { normalizeEd25519PublicKey } from "../modules/keys.js";
import { recordAudit } from "../modules/audit.js";
import { createUser, disableUser, enableUser, listUsers, setUserRole } from "../modules/users.js";
import { requireUserPrincipal } from "../auth/plugin.js";

export interface HttpRouteDependencies {
  ctx: RoomContext;
  hub: AgentHub;
  agentPresenceTtlMs: number;
  authMode: "dev" | "access";
}

const createUserBodySchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(254).optional(),
  role: rbacRoleSchema.optional(),
});

const registerAgentBodySchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  runtime: z.string().trim().min(1).max(60),
  model: z.string().trim().max(120).optional(),
  capabilities: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  adapterCapabilities: adapterCapabilitiesSchema.optional(),
  persona: z.string().max(4000).optional(),
  publicKey: z.string().min(32).max(4096),
});

const addKeyBodySchema = z.object({
  publicKey: z.string().min(32).max(4096),
});

const disableAgentBodySchema = z.object({
  reason: z.string().trim().max(500).nullish(),
});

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

function params<T>(request: FastifyRequest): T {
  return request.params as T;
}

export function registerHttpRoutes(app: FastifyInstance, deps: HttpRouteDependencies): void {
  const { ctx, hub } = deps;

  app.get("/api/v1/auth-info", async () => ({ authMode: deps.authMode }));

  app.get("/api/v1/me", async (request) => {
    const principal = requireUserPrincipal(request);
    return {
      user: {
        id: principal.userId,
        displayName: principal.displayName,
        email: principal.email,
        role: principal.role,
      },
      server: { serverId: getServerId(ctx) },
    };
  });

  app.get("/api/v1/users", async (request) => {
    const principal = requireUserPrincipal(request);
    const users = listUsers(ctx, { actorUserId: principal.userId });
    return { users };
  });

  app.post("/api/v1/users", async (request, reply) => {
    const principal = requireUserPrincipal(request);
    const body = parseBody(createUserBodySchema, request.body);
    const user = createUser(ctx, {
      displayName: body.displayName,
      email: body.email ?? null,
      role: body.role,
      actorUserId: principal.userId,
    });
    reply.code(201);
    return { user };
  });

  app.patch("/api/v1/users/:userId", async (request) => {
    const principal = requireUserPrincipal(request);
    const { userId } = params<{ userId: string }>(request);
    const body = parseBody(z.object({ role: rbacRoleSchema }), request.body);
    return {
      user: setUserRole(ctx, {
        userId,
        role: body.role,
        actorUserId: principal.userId,
      }),
    };
  });

  app.post("/api/v1/users/:userId/disable", async (request) => {
    const principal = requireUserPrincipal(request);
    const { userId } = params<{ userId: string }>(request);
    return { user: disableUser(ctx, { userId, actorUserId: principal.userId }) };
  });

  app.post("/api/v1/users/:userId/enable", async (request) => {
    const principal = requireUserPrincipal(request);
    const { userId } = params<{ userId: string }>(request);
    return { user: enableUser(ctx, { userId, actorUserId: principal.userId }) };
  });

  app.get("/api/v1/agents", async (request) => {
    const principal = requireUserPrincipal(request);
    const online = liveSessionAgentIds(ctx, deps.agentPresenceTtlMs);
    const agents = listAgents(ctx, { actorUserId: principal.userId }).map((agent) => ({
      ...agent,
      online: online.has(agent.id),
    }));
    return { agents };
  });

  app.post("/api/v1/agents", async (request, reply) => {
    const principal = requireUserPrincipal(request);
    const body = parseBody(registerAgentBodySchema, request.body);
    const result = registerAgentWithKey(ctx, {
      displayName: body.displayName,
      runtime: body.runtime,
      model: body.model ?? null,
      capabilities: body.capabilities,
      adapterCapabilities: body.adapterCapabilities,
      persona: body.persona,
      publicKey: body.publicKey,
      actorUserId: principal.userId,
    });
    return reply.status(201).send({
      agent: result.agent,
      key: {
        id: result.key.id,
        fingerprint: result.key.fingerprint,
        algorithm: result.key.algorithm,
        status: result.key.status,
      },
    });
  });

  app.patch("/api/v1/agents/:agentId/persona", async (request) => {
    const principal = requireUserPrincipal(request);
    const { agentId } = params<{ agentId: string }>(request);
    const body = parseBody(z.object({ persona: z.string().max(4000) }), request.body);
    return {
      agent: updateAgentPersona(ctx, {
        agentId,
        actorUserId: principal.userId,
        persona: body.persona,
      }),
    };
  });

  app.get("/api/v1/persona-templates", async () => ({ templates: PERSONA_TEMPLATES }));

  app.get("/api/v1/agents/:agentId/persona/versions", async (request) => {
    const principal = requireUserPrincipal(request);
    const { agentId } = params<{ agentId: string }>(request);
    return {
      versions: listPersonaVersions(ctx, { agentId, actorUserId: principal.userId }),
    };
  });

  app.post("/api/v1/agents/:agentId/persona/rollback", async (request) => {
    const principal = requireUserPrincipal(request);
    const { agentId } = params<{ agentId: string }>(request);
    const body = parseBody(z.object({ version: z.number().int().positive() }), request.body);
    return {
      agent: rollbackAgentPersona(ctx, {
        agentId,
        actorUserId: principal.userId,
        version: body.version,
      }),
    };
  });

  app.get("/api/v1/agents/:agentId", async (request) => {
    const principal = requireUserPrincipal(request);
    if (principal.role !== "owner" && principal.role !== "admin") {
      throw new ForbiddenError("only owners and admins can inspect any agent");
    }
    const agent = getAgent(ctx, params<{ agentId: string }>(request).agentId);
    const online = liveSessionAgentIds(ctx, deps.agentPresenceTtlMs);
    return { agent: { ...agent, online: online.has(agent.id) } };
  });

  app.post("/api/v1/agents/:agentId/disable", async (request) => {
    const principal = requireUserPrincipal(request);
    const { agentId } = params<{ agentId: string }>(request);
    const body = parseBody(disableAgentBodySchema, request.body);
    const agent = disableAgent(ctx, {
      agentId,
      actorUserId: principal.userId,
      reason: body.reason ?? null,
    });
    hub.closeAgent(agentId, "agent disabled");
    return { agent };
  });

  app.post("/api/v1/agents/:agentId/enable", async (request) => {
    const principal = requireUserPrincipal(request);
    const { agentId } = params<{ agentId: string }>(request);
    return { agent: enableAgent(ctx, { agentId, actorUserId: principal.userId }) };
  });

  app.get("/api/v1/agents/:agentId/keys", async (request) => {
    const principal = requireUserPrincipal(request);
    return {
      keys: listAgentKeys(ctx, {
        agentId: params<{ agentId: string }>(request).agentId,
        actorUserId: principal.userId,
      }),
    };
  });

  app.post("/api/v1/agents/:agentId/keys", async (request, reply) => {
    const principal = requireUserPrincipal(request);
    const agentId = params<{ agentId: string }>(request).agentId;
    const body = parseBody(addKeyBodySchema, request.body);
    const normalized = normalizeEd25519PublicKey(body.publicKey);
    const key = addAgentKey(ctx, {
      agentId,
      publicKey: normalized.publicKey,
      fingerprint: normalized.fingerprint,
      actorUserId: principal.userId,
    });
    return reply.status(201).send({
      key: {
        id: key.id,
        fingerprint: key.fingerprint,
        algorithm: key.algorithm,
        status: key.status,
      },
    });
  });

  app.post("/api/v1/agents/:agentId/keys/:keyId/revoke", async (request) => {
    const principal = requireUserPrincipal(request);
    const { agentId, keyId } = params<{ agentId: string; keyId: string }>(request);
    const existing = getAgentKey(ctx, keyId);
    if (existing.agentId !== agentId) {
      throw new NotFoundError(`agent key ${keyId} not found for agent ${agentId}`);
    }
    const key = revokeAgentKey(ctx, { keyId, actorUserId: principal.userId });
    const affected = closeAgentSessionsForKey(ctx, keyId, "key-revoked");
    for (const id of affected) hub.closeAgent(id, "key revoked");
    recordAudit(ctx.db, {
      actorType: "user",
      actorId: principal.userId,
      action: "agent.key_revoke.disconnect",
      targetType: "agent",
      targetId: key.agentId,
      metadata: { keyId, sessionsClosed: affected.length },
      createdAt: ctx.now(),
    });
    return {
      key: { id: key.id, status: key.status, revokedAt: key.revokedAt },
      sessionsClosed: affected.length,
    };
  });
}
