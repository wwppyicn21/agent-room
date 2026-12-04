import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { auditLogs, events } from "@room/database";
import { registerAgent, updateAgentPersona } from "../src/modules/agents.js";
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
