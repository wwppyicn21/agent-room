import { agentUsage } from "@room/database";
import { newId } from "@room/protocol";
import { describe, expect, it } from "vitest";
import { addMember, updateGroupAISettings } from "../src/modules/groups.js";
import { postMessage } from "../src/modules/messages.js";
import { groupMetrics } from "../src/modules/metrics.js";
import { recordAgentDecision } from "../src/modules/adapterContract.js";
import { createTestRoom, seedAgent, seedGroup, seedUser } from "./helpers.js";

function setup() {
  const room = createTestRoom();
  const owner = seedUser(room.ctx, "owner", "owner");
  const member = seedUser(room.ctx, "member", "member");
  const group = seedGroup(room.ctx, owner);
  addMember(room.ctx, { groupId: group, actorUserId: owner, memberType: "user", memberId: member });
  const agent = seedAgent(room.ctx, owner, "alpha");
  addMember(room.ctx, { groupId: group, actorUserId: owner, memberType: "agent", memberId: agent });
  updateGroupAISettings(room.ctx, {
    groupId: group,
    actorUserId: owner,
    settings: {
      participationMode: "all",
      allowAgentMessages: true,
      maxHops: 4,
      maxRepliesPerRoot: 10,
      maxAgentMessagesPerMinute: 60,
      maxTokensPerRoot: 1000000,
    },
  });
  return { room, owner, member, group, agent };
}

describe("group metrics", () => {
  it("returns zeros for an empty group", () => {
    const { room, owner, group } = setup();
    const result = groupMetrics(room.ctx, { groupId: group, viewerUserId: owner });
    expect(result.messages.agent).toBe(0);
    expect(result.effectiveReplyRate).toBe(0);
    expect(result.tokens.total).toBe(0);
  });

  it("computes reply, duplicate, skip and token metrics", () => {
    const { room, owner, group, agent } = setup();
    const first = postMessage(room.ctx, {
      groupId: group,
      actor: { type: "user", id: owner },
      content: "hello",
    });
    postMessage(room.ctx, { groupId: group, actor: { type: "user", id: owner }, content: "again" });
    postMessage(room.ctx, {
      groupId: group,
      actor: { type: "agent", id: agent },
      content: "on it",
      replyToMessageId: first.id,
    });
    postMessage(room.ctx, {
      groupId: group,
      actor: { type: "agent", id: agent },
      content: "on it",
      replyToMessageId: first.id,
    });
    recordAgentDecision(room.ctx, {
      groupId: group,
      messageId: first.id,
      agentId: agent,
      body: { decision: "skip", reasonCode: "not_relevant" },
    });
    room.ctx.db
      .insert(agentUsage)
      .values({
        id: newId("usg"),
        deliveryId: null,
        agentId: agent,
        groupId: group,
        messageId: first.id,
        rootMessageId: first.id,
        taskId: null,
        sessionId: null,
        model: "test",
        promptTokens: 60,
        completionTokens: 40,
        totalTokens: 100,
        cachedTokens: 0,
        estimated: false,
        source: "native_usage",
        createdAt: room.ctx.now(),
      })
      .run();
    const result = groupMetrics(room.ctx, { groupId: group, viewerUserId: owner });
    expect(result.messages).toMatchObject({ agent: 2, user: 2 });
    expect(result.decisions.skip).toBe(1);
    expect(result.duplicateRatio).toBe(0.5);
    expect(result.tokens.total).toBe(100);
    expect(result.tokens.native).toBe(100);
  });

  it("rejects members who cannot manage the group", () => {
    const { room, member, group } = setup();
    expect(() => groupMetrics(room.ctx, { groupId: group, viewerUserId: member })).toThrow();
  });
});
