import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { auditLogs, events } from "@room/database";
import {
  PERSONA_TEMPLATES,
  registerAgent,
  rollbackAgentPersona,
  updateAgentPersona,
  listPersonaVersions,
} from "../src/modules/agents.js";
import { getAgent } from "../src/modules/agents.js";
import { ForbiddenError, ValidationError } from "../src/modules/errors.js";
import { createTestRoom, seedUser } from "./helpers.js";

describe("agent persona", () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => {
    cleanup?.();
    cleanup = null;
  });

  it("stores a trimmed persona on registration", () => {
    const room = createTestRoom();
    cleanup = room.close;
    const admin = seedUser(room.ctx, "admin", "admin");
    const agent = registerAgent(room.ctx, {
      displayName: "Ops",
      runtime: "dsh",
      persona: "  Keeps deploys boring.  ",
      actorUserId: admin,
    });
    expect(agent.persona).toBe("Keeps deploys boring.");
    expect(agent.personaVersion).toBe(1);
    const versions = listPersonaVersions(room.ctx, { agentId: agent.id, actorUserId: admin });
    expect(versions).toHaveLength(1);
    expect(versions[0]?.content).toBe("Keeps deploys boring.");
  });

  it("lets only system owners and admins change a persona", () => {
    const room = createTestRoom();
    cleanup = room.close;
    const admin = seedUser(room.ctx, "admin", "admin");
    const member = seedUser(room.ctx, "member", "member");
    const agent = registerAgent(room.ctx, {
      displayName: "Ops",
      runtime: "dsh",
      actorUserId: admin,
    });
    expect(() =>
      updateAgentPersona(room.ctx, { agentId: agent.id, actorUserId: member, persona: "x" }),
    ).toThrow(ForbiddenError);

    const updated = updateAgentPersona(room.ctx, {
      agentId: agent.id,
      actorUserId: admin,
      persona: "Reviews risk first.",
    });
    expect(updated.persona).toBe("Reviews risk first.");
    expect(getAgent(room.ctx, agent.id).persona).toBe("Reviews risk first.");
    expect(
      room.ctx.db.select().from(events).where(eq(events.type, "agent.persona_updated")).all(),
    ).toHaveLength(1);
    expect(
      room.ctx.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "agent.persona_update"))
        .all(),
    ).toHaveLength(1);
  });

  it("tracks versions, rolls back and exposes templates", () => {
    const room = createTestRoom();
    cleanup = room.close;
    const admin = seedUser(room.ctx, "admin", "admin");
    const agent = registerAgent(room.ctx, {
      displayName: "Ops",
      runtime: "dsh",
      actorUserId: admin,
    });
    updateAgentPersona(room.ctx, {
      agentId: agent.id,
      actorUserId: admin,
      persona: "first",
    });
    updateAgentPersona(room.ctx, {
      agentId: agent.id,
      actorUserId: admin,
      persona: "second",
    });
    const versions = listPersonaVersions(room.ctx, { agentId: agent.id, actorUserId: admin });
    expect(versions.map((version) => version.version)).toEqual([2, 1]);
    expect(versions[0]?.content).toBe("second");
    const rolled = rollbackAgentPersona(room.ctx, {
      agentId: agent.id,
      actorUserId: admin,
      version: 1,
    });
    expect(rolled.persona).toBe("first");
    expect(rolled.personaVersion).toBe(3);
    const after = listPersonaVersions(room.ctx, { agentId: agent.id, actorUserId: admin });
    expect(after).toHaveLength(3);
    expect(after[0]).toMatchObject({ version: 3, content: "first", note: "rollback from v1" });
    expect(PERSONA_TEMPLATES).toHaveLength(5);
    expect(() =>
      rollbackAgentPersona(room.ctx, {
        agentId: agent.id,
        actorUserId: seedUser(room.ctx, "member", "member"),
        version: 1,
      }),
    ).toThrow(ForbiddenError);
  });

  it("rejects an oversized persona", () => {
    const room = createTestRoom();
    cleanup = room.close;
    const admin = seedUser(room.ctx, "admin", "admin");
    const agent = registerAgent(room.ctx, {
      displayName: "Ops",
      runtime: "dsh",
      actorUserId: admin,
    });
    expect(() =>
      updateAgentPersona(room.ctx, {
        agentId: agent.id,
        actorUserId: admin,
        persona: "x".repeat(4001),
      }),
    ).toThrow(ValidationError);
  });
});
