import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { agentDeliveries, agentDecisions, events } from "@room/database";
import { newId } from "@room/protocol";
import {
  deleteAgentBinding,
  listGroupDecisions,
  recordAgentDecision,
  updateDeliveryEvidence,
  upsertAgentBinding,
} from "../src/modules/adapterContract.js";
import { registerAgent } from "../src/modules/agents.js";
import { ValidationError } from "../src/modules/errors.js";
import { enqueueDelivery } from "../src/modules/events.js";
import { addMember, createGroup } from "../src/modules/groups.js";
import { postMessage } from "../src/modules/messages.js";
import { createTestRoom, seedUser } from "./helpers.js";

function nativeAgent(room: ReturnType<typeof createTestRoom>, owner: string, name: string): string {
  return registerAgent(room.ctx, {
    displayName: name,
    runtime: "dsh",
    actorUserId: owner,
    adapterCapabilities: {
      attachExistingSession: true,
      sendMessage: true,
      streamEvents: true,
      readHistory: true,
      createSession: true,
      deliveryModes: ["native_push"],
    },
  }).id;
}

describe("adapter capability contract", () => {
  it("rejects a mode the capability document does not allow and accepts legacy documents", () => {
    const room = createTestRoom();
    const owner = seedUser(room.ctx, "owner");
    const group = createGroup(room.ctx, { name: "g", createdByUserId: owner }).id;
    const legacy = registerAgent(room.ctx, {
      displayName: "legacy",
      runtime: "test",
      actorUserId: owner,
    }).id;
    addMember(room.ctx, {
      groupId: group,
      actorUserId: owner,
      memberType: "agent",
      memberId: legacy,
    });
    expect(() =>
      upsertAgentBinding(room.ctx, {
        agentId: legacy,
        groupId: group,
        binding: { sessionRef: "s-1", deliveryMode: "native_push", independentSession: false },
      }),
    ).not.toThrow();

    const strict = registerAgent(room.ctx, {
      displayName: "strict",
      runtime: "test",
      actorUserId: owner,
      adapterCapabilities: {
        attachExistingSession: true,
        deliveryModes: ["nudge"],
      },
    }).id;
    addMember(room.ctx, {
      groupId: group,
      actorUserId: owner,
      memberType: "agent",
      memberId: strict,
    });
    expect(() =>
      upsertAgentBinding(room.ctx, {
        agentId: strict,
        groupId: group,
        binding: { sessionRef: "s-2", deliveryMode: "native_push", independentSession: false },
      }),
    ).toThrow(/does not allow/);
    room.close();
  });

  it("keeps one session out of two groups and requires independentSession for an independent mode", () => {
    const room = createTestRoom();
    const owner = seedUser(room.ctx, "owner");
    const a = createGroup(room.ctx, { name: "a", createdByUserId: owner }).id;
    const b = createGroup(room.ctx, { name: "b", createdByUserId: owner }).id;
    const agent = nativeAgent(room, owner, "dsh");
    addMember(room.ctx, { groupId: a, actorUserId: owner, memberType: "agent", memberId: agent });
    addMember(room.ctx, { groupId: b, actorUserId: owner, memberType: "agent", memberId: agent });
    upsertAgentBinding(room.ctx, {
      agentId: agent,
      groupId: a,
      binding: { sessionRef: "same", deliveryMode: "native_push", independentSession: false },
    });
    expect(() =>
      upsertAgentBinding(room.ctx, {
        agentId: agent,
        groupId: b,
        binding: { sessionRef: "same", deliveryMode: "native_push", independentSession: false },
      }),
    ).toThrow(/one native session/);
    expect(() =>
      upsertAgentBinding(room.ctx, {
        agentId: agent,
        groupId: b,
        binding: {
          sessionRef: "ind",
          deliveryMode: "independent_session",
          independentSession: false,
        },
      }),
    ).toThrow(/independentSession/);
    const binding = upsertAgentBinding(room.ctx, {
      agentId: agent,
      groupId: b,
      binding: { sessionRef: "ind", deliveryMode: "independent_session", independentSession: true },
    });
    expect(binding.independentSession).toBe(true);
    deleteAgentBinding(room.ctx, { agentId: agent, groupId: b });
    room.close();
  });

  it("keeps ACKs separate from transcript evidence", () => {
    const room = createTestRoom();
    const owner = seedUser(room.ctx, "owner");
    const group = createGroup(room.ctx, { name: "g", createdByUserId: owner }).id;
    const agent = nativeAgent(room, owner, "dsh");
    addMember(room.ctx, {
      groupId: group,
      actorUserId: owner,
      memberType: "agent",
      memberId: agent,
    });
    upsertAgentBinding(room.ctx, {
      agentId: agent,
      groupId: group,
      binding: { sessionRef: "s", deliveryMode: "native_push", independentSession: false },
    });
    const event = room.ctx.db
      .insert(events)
      .values({
        id: newId("evt"),
        type: "message.created",
        groupId: group,
        actorType: "user",
        actorId: owner,
        payload: "{}",
        createdAt: room.ctx.now(),
      })
      .returning()
      .get();
    const delivery = enqueueDelivery(room.ctx.db, {
      agentId: agent,
      eventId: event.id,
      createdAt: room.ctx.now(),
      deliveryMode: "native_push",
    });
    room.ctx.db
      .update(agentDeliveries)
      .set({ status: "acked", ackedAt: room.ctx.now() })
      .where(eq(agentDeliveries.id, delivery.id))
      .run();
    const accepted = updateDeliveryEvidence(room.ctx, {
      agentId: agent,
      deliveryId: delivery.id,
      body: { evidence: "accepted" },
    });
    expect(accepted.evidence).toBe("accepted");
    const confirmed = updateDeliveryEvidence(room.ctx, {
      agentId: agent,
      deliveryId: delivery.id,
      body: { evidence: "transcript_confirmed" },
    });
    expect(confirmed.evidence).toBe("transcript_confirmed");
    expect(() =>
      updateDeliveryEvidence(room.ctx, {
        agentId: agent,
        deliveryId: delivery.id,
        body: { evidence: "accepted" },
      }),
    ).toThrow(/terminal/);
    // A blocked turn admitted the prompt but answered nothing; `failed` is the
    // one evidence that may override the transcript claim, and it is final.
    const failed = updateDeliveryEvidence(room.ctx, {
      agentId: agent,
      deliveryId: delivery.id,
      body: { evidence: "failed", detail: "turn blocked: the session produced no reply" },
    });
    expect(failed.evidence).toBe("failed");
    expect(() =>
      updateDeliveryEvidence(room.ctx, {
        agentId: agent,
        deliveryId: delivery.id,
        body: { evidence: "transcript_confirmed" },
      }),
    ).toThrow(/cannot move delivery evidence/);
    room.close();
  });

  it("records skip and defer without creating a group message", () => {
    const room = createTestRoom();
    const owner = seedUser(room.ctx, "owner");
    const group = createGroup(room.ctx, { name: "g", createdByUserId: owner }).id;
    const agent = nativeAgent(room, owner, "dsh");
    addMember(room.ctx, {
      groupId: group,
      actorUserId: owner,
      memberType: "agent",
      memberId: agent,
    });
    const message = postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "hello",
    });
    const skip = recordAgentDecision(room.ctx, {
      agentId: agent,
      groupId: group,
      messageId: message.id,
      body: { decision: "skip", reasonCode: "not_relevant" },
    });
    expect(skip.decision).toBe("skip");
    expect(
      room.ctx.db.select().from(agentDecisions).where(eq(agentDecisions.id, skip.id)).get()
        ?.reasonCode,
    ).toBe("not_relevant");
    const before = room.ctx.db.select().from(events).all().length;
    const again = recordAgentDecision(room.ctx, {
      agentId: agent,
      groupId: group,
      messageId: message.id,
      body: { decision: "skip", reasonCode: "not_relevant" },
    });
    expect(again.id).toBe(skip.id);
    const after = room.ctx.db.select().from(events).all().length;
    expect(after).toBe(before);
    expect(() =>
      recordAgentDecision(room.ctx, {
        agentId: agent,
        groupId: group,
        messageId: message.id,
        body: { decision: "reply", reasonCode: "changed" },
      }),
    ).toThrow(/already exists/);
    expect(listGroupDecisions(room.ctx, { groupId: group, actorUserId: owner })).toHaveLength(1);
    room.close();
  });

  it("treats every decision field as part of the idempotency key", () => {
    const room = createTestRoom();
    const owner = seedUser(room.ctx, "owner");
    const group = createGroup(room.ctx, { name: "g", createdByUserId: owner }).id;
    const agent = nativeAgent(room, owner, "dsh");
    addMember(room.ctx, {
      groupId: group,
      actorUserId: owner,
      memberType: "agent",
      memberId: agent,
    });
    const message = postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "defer me",
    });
    const wakeAfter = new Date(room.ctx.now() + 60_000).toISOString();
    const body = {
      decision: "defer" as const,
      reasonCode: "busy",
      reason: "waiting on a dependency",
      wakeOn: "mention" as const,
      wakeAfter,
    };
    expect(() =>
      recordAgentDecision(room.ctx, {
        agentId: agent,
        groupId: group,
        messageId: message.id,
        body: { decision: "defer", reasonCode: "busy", wakeOn: "none" },
      }),
    ).toThrow(ValidationError);
    const first = recordAgentDecision(room.ctx, {
      agentId: agent,
      groupId: group,
      messageId: message.id,
      body,
    });
    expect(
      recordAgentDecision(room.ctx, {
        agentId: agent,
        groupId: group,
        messageId: message.id,
        body,
      }).id,
    ).toBe(first.id);
    for (const changed of [
      { ...body, reason: "different" },
      { ...body, wakeOn: "next_message" as const },
      { ...body, wakeAfter: new Date(room.ctx.now() + 120_000).toISOString() },
      { ...body, reasonCode: "other" },
    ]) {
      expect(() =>
        recordAgentDecision(room.ctx, {
          agentId: agent,
          groupId: group,
          messageId: message.id,
          body: changed,
        }),
      ).toThrow(/different payload/);
    }
    room.close();
  });
});
