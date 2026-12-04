import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { agentDecisions, agentDeliveries, events, messages } from "@room/database";
import { decisionStats, recordAgentDecision } from "../src/modules/adapterContract.js";
import { postMessage } from "../src/modules/messages.js";
import { expireDeferredDecisions } from "../src/modules/participation.js";
import { ValidationError } from "../src/modules/errors.js";
import { createTestRoom, markAgentOnline, seedAgent, seedGroup, seedUser } from "./helpers.js";
import { addMember } from "../src/modules/groups.js";

describe("participation decisions", () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => {
    cleanup?.();
    cleanup = null;
  });

  function setup() {
    const room = createTestRoom();
    cleanup = room.close;
    const owner = seedUser(room.ctx, "owner", "owner");
    const groupId = seedGroup(room.ctx, owner, "decisions");
    const alpha = seedAgent(room.ctx, owner, "alpha");
    const beta = seedAgent(room.ctx, owner, "beta");
    addMember(room.ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: alpha });
    addMember(room.ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: beta });
    markAgentOnline(room.ctx, alpha);
    markAgentOnline(room.ctx, beta);
    return { ctx: room.ctx, owner, groupId, alpha, beta };
  }

  function post(
    ctx: ReturnType<typeof createTestRoom>["ctx"],
    groupId: string,
    owner: string,
    content: string,
  ) {
    return postMessage(ctx, {
      groupId,
      actor: { type: "user", id: owner },
      content,
    });
  }

  function deliveriesFor(ctx: ReturnType<typeof createTestRoom>["ctx"], agentId: string) {
    return ctx.db.select().from(agentDeliveries).where(eq(agentDeliveries.agentId, agentId)).all();
  }

  it("defers until a mention and consumes the decision when woken", () => {
    const { ctx, owner, groupId, alpha, beta } = setup();
    const first = post(ctx, groupId, owner, "hello");
    recordAgentDecision(ctx, {
      agentId: alpha,
      groupId,
      messageId: first.id,
      body: { decision: "defer", reasonCode: "busy", wakeOn: "mention" },
    });
    post(ctx, groupId, owner, "no mention here");
    expect(deliveriesFor(ctx, alpha)).toHaveLength(1);
    expect(deliveriesFor(ctx, beta)).toHaveLength(2);
    post(ctx, groupId, owner, "@alpha are you there?");
    expect(deliveriesFor(ctx, alpha)).toHaveLength(2);
    const decision = ctx.db.select().from(agentDecisions).all()[0];
    expect(decision.consumedAt).not.toBeNull();
  });

  it("wakes on the next message", () => {
    const { ctx, owner, groupId, alpha } = setup();
    const first = post(ctx, groupId, owner, "hello");
    recordAgentDecision(ctx, {
      agentId: alpha,
      groupId,
      messageId: first.id,
      body: { decision: "defer", reasonCode: "later", wakeOn: "next_message" },
    });
    post(ctx, groupId, owner, "next");
    expect(deliveriesFor(ctx, alpha)).toHaveLength(2);
  });

  it("requires a wake condition and a future deadline", () => {
    const { ctx, owner, groupId, alpha } = setup();
    const first = post(ctx, groupId, owner, "hello");
    expect(() =>
      recordAgentDecision(ctx, {
        agentId: alpha,
        groupId,
        messageId: first.id,
        body: { decision: "defer", reasonCode: "later" },
      }),
    ).toThrow(ValidationError);
    expect(() =>
      recordAgentDecision(ctx, {
        agentId: alpha,
        groupId,
        messageId: first.id,
        body: {
          decision: "defer",
          reasonCode: "later",
          wakeAfter: new Date(ctx.now() - 1000).toISOString(),
        },
      }),
    ).toThrow(ValidationError);
  });

  it("skips without changing delivery status or creating a public message", () => {
    const { ctx, owner, groupId, alpha } = setup();
    const first = post(ctx, groupId, owner, "hello");
    const before = deliveriesFor(ctx, alpha)[0];
    recordAgentDecision(ctx, {
      agentId: alpha,
      groupId,
      messageId: first.id,
      body: { decision: "skip", reasonCode: "not_relevant" },
    });
    expect(deliveriesFor(ctx, alpha)[0].status).toBe(before.status);
    expect(ctx.db.select().from(messages).where(eq(messages.senderId, alpha)).all()).toHaveLength(
      0,
    );
    expect(
      ctx.db.select().from(events).where(eq(events.type, "message.created")).all(),
    ).toHaveLength(1);
  });

  it("reports decision statistics and expires old defers", () => {
    const { ctx, owner, groupId, alpha } = setup();
    const first = post(ctx, groupId, owner, "hello");
    recordAgentDecision(ctx, {
      agentId: alpha,
      groupId,
      messageId: first.id,
      body: { decision: "skip", reasonCode: "spam" },
    });
    recordAgentDecision(ctx, {
      agentId: alpha,
      groupId,
      messageId: post(ctx, groupId, owner, "second").id,
      body: {
        decision: "defer",
        reasonCode: "deadline",
        wakeAfter: new Date(ctx.now() + 1000).toISOString(),
      },
    });
    expect(decisionStats(ctx, { groupId, actorUserId: owner }).byDecision).toEqual({
      reply: 0,
      skip: 1,
      defer: 1,
    });
    expect(decisionStats(ctx, { groupId, actorUserId: owner }).activeDefer).toBe(1);
    ctx.db
      .update(agentDecisions)
      .set({ wakeAfter: ctx.now() - 1 })
      .run();
    expect(expireDeferredDecisions(ctx.db, ctx.now())).toBe(1);
    expect(decisionStats(ctx, { groupId, actorUserId: owner }).expired).toBe(1);
  });

  it("wakes a defer when its deadline passes and consumes it once", () => {
    const { ctx, owner, groupId, alpha } = setup();
    const first = post(ctx, groupId, owner, "hello");
    recordAgentDecision(ctx, {
      agentId: alpha,
      groupId,
      messageId: first.id,
      body: {
        decision: "defer",
        reasonCode: "deadline",
        wakeOn: "none",
        wakeAfter: new Date(ctx.now() + 1000).toISOString(),
      },
    });
    ctx.db
      .update(agentDecisions)
      .set({ wakeAfter: ctx.now() - 1 })
      .run();
    post(ctx, groupId, owner, "after deadline");
    expect(deliveriesFor(ctx, alpha)).toHaveLength(2);
    expect(ctx.db.select().from(agentDecisions).all()[0].consumedAt).not.toBeNull();
  });

  it("supersedes an older active defer when a new decision is recorded", () => {
    const { ctx, owner, groupId, alpha } = setup();
    const first = post(ctx, groupId, owner, "one");
    const second = post(ctx, groupId, owner, "two");
    recordAgentDecision(ctx, {
      agentId: alpha,
      groupId,
      messageId: first.id,
      body: { decision: "defer", reasonCode: "first", wakeOn: "mention" },
    });
    recordAgentDecision(ctx, {
      agentId: alpha,
      groupId,
      messageId: second.id,
      body: { decision: "defer", reasonCode: "second", wakeOn: "next_message" },
    });
    expect(decisionStats(ctx, { groupId, actorUserId: owner }).activeDefer).toBe(1);
    expect(decisionStats(ctx, { groupId, actorUserId: owner }).expired).toBe(1);
    post(ctx, groupId, owner, "wake");
    expect(decisionStats(ctx, { groupId, actorUserId: owner }).activeDefer).toBe(0);
  });
});
