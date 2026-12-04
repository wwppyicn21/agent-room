import { agentDeliveries, agentUsage, events } from "@room/database";
import { describe, expect, it } from "vitest";
import { recordDeliveryUsage, groupUsageStats } from "../src/modules/usage.js";
import { postMessage } from "../src/modules/messages.js";
import { addMember, updateGroupAISettings } from "../src/modules/groups.js";
import { createTestRoom, markAgentOnline, seedAgent, seedGroup, seedUser } from "./helpers.js";

function setup() {
  const room = createTestRoom();
  const owner = seedUser(room.ctx, "owner", "owner");
  const group = seedGroup(room.ctx, owner);
  const agent = seedAgent(room.ctx, owner, "agent-a");
  addMember(room.ctx, { groupId: group, actorUserId: owner, memberType: "agent", memberId: agent });
  markAgentOnline(room.ctx, agent);
  return { room, owner, group, agent };
}

function firstDelivery(room: ReturnType<typeof setup>["room"]) {
  return room.ctx.db.select().from(agentDeliveries).all()[0]!;
}

describe("token usage", () => {
  it("records native usage once per delivery and aggregates it per group", () => {
    const { room, owner, group, agent } = setup();
    const message = postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "hello",
    });
    const delivery = firstDelivery(room);
    const usage = recordDeliveryUsage(room.ctx, {
      deliveryId: delivery.id,
      agentId: agent,
      body: {
        promptTokens: 120,
        completionTokens: 30,
        cachedTokens: 10,
        estimated: false,
        source: "native_usage",
        model: "test-model",
      },
    });
    expect(usage.totalTokens).toBe(150);
    expect(usage.rootMessageId).toBe(message.id);
    expect(
      recordDeliveryUsage(room.ctx, {
        deliveryId: delivery.id,
        agentId: agent,
        body: {
          promptTokens: 120,
          completionTokens: 30,
          cachedTokens: 10,
          estimated: false,
          source: "native_usage",
        },
      }).id,
    ).toBe(usage.id);

    const stats = groupUsageStats(room.ctx, { groupId: group, viewerUserId: owner });
    expect(stats.totals.totalTokens).toBe(150);
    expect(stats.totals.nativeTokens).toBe(150);
    expect(stats.totals.estimatedTokens).toBe(0);
    expect(stats.byAgent[0]?.agentId).toBe(agent);
    expect(stats.topRoots[0]?.totalTokens).toBe(150);
  });

  it("rejects usage for another agent's delivery", () => {
    const { room, owner, group } = setup();
    postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "hello",
    });
    const delivery = firstDelivery(room);
    expect(() =>
      recordDeliveryUsage(room.ctx, {
        deliveryId: delivery.id,
        agentId: "agt_other",
        body: {
          promptTokens: 1,
          completionTokens: 1,
          estimated: true,
          source: "estimated",
        },
      }),
    ).toThrow();
  });

  it("stops fan-out once the root token budget is exhausted", () => {
    const { room, owner, group, agent } = setup();
    updateGroupAISettings(room.ctx, {
      groupId: group,
      actorUserId: owner,
      settings: {
        participationMode: "all",
        allowAgentMessages: true,
        maxHops: 4,
        maxRepliesPerRoot: 20,
        maxAgentMessagesPerMinute: 10,
        maxTokensPerRoot: 50,
      },
    });
    const root = postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "root",
    });
    recordDeliveryUsage(room.ctx, {
      deliveryId: firstDelivery(room).id,
      agentId: agent,
      body: { promptTokens: 40, completionTokens: 20, estimated: true, source: "estimated" },
    });
    const before = room.ctx.db.select().from(events).all().length;
    postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "reply",
      replyToMessageId: root.id,
    });
    expect(room.ctx.db.select().from(events).all().length).toBe(before + 2);
    expect(room.ctx.db.select().from(agentDeliveries).all()).toHaveLength(1);
    expect(room.ctx.db.select().from(agentUsage).all()).toHaveLength(1);
  });

  it("labels estimated usage separately from provider usage", () => {
    const { room, owner, group, agent } = setup();
    postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "hello",
    });
    recordDeliveryUsage(room.ctx, {
      deliveryId: firstDelivery(room).id,
      agentId: agent,
      body: { promptTokens: 7, completionTokens: 3, estimated: true, source: "estimated" },
    });
    const stats = groupUsageStats(room.ctx, { groupId: group, viewerUserId: owner });
    expect(stats.totals.estimatedTokens).toBe(10);
    expect(stats.totals.nativeTokens).toBe(0);
  });
});
