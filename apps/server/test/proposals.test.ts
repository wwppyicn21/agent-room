import { afterEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { proposals, tasks, threads } from "@room/database";
import { addMember } from "../src/modules/groups.js";
import { postMessage } from "../src/modules/messages.js";
import {
  acceptProposal,
  createProposal,
  getProposal,
  listGroupProposals,
  rejectProposal,
  withdrawProposal,
} from "../src/modules/proposals.js";
import { createThread } from "../src/modules/threads.js";
import { ConflictError, ForbiddenError, ValidationError } from "../src/modules/errors.js";
import { createTestRoom, seedAgent, seedGroup, seedUser } from "./helpers.js";

describe("chat-first proposals", () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => {
    cleanup?.();
    cleanup = null;
  });

  function setup() {
    const room = createTestRoom();
    cleanup = room.close;
    const owner = seedUser(room.ctx, "owner", "owner");
    const groupId = seedGroup(room.ctx, owner, "proposals");
    const alpha = seedAgent(room.ctx, owner, "alpha");
    const beta = seedAgent(room.ctx, owner, "beta");
    addMember(room.ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: alpha });
    addMember(room.ctx, { groupId, actorUserId: owner, memberType: "agent", memberId: beta });
    const ctx = room.ctx;
    const source = postMessage(ctx, {
      groupId,
      actor: { type: "user", id: owner },
      content: "We should document the release process.",
    });
    return { ctx, owner, groupId, alpha, beta, source };
  }

  it("records an agent proposal without creating a task", () => {
    const { ctx, owner, groupId, alpha, source } = setup();
    const proposal = createProposal(ctx, {
      agentId: alpha,
      groupId,
      body: {
        type: "propose_task",
        sourceMessageId: source.id,
        title: "Document the release process",
        goal: "Write a concise release checklist.",
        suggestedAgents: [{ agentId: alpha, reason: "owns releases" }],
        acceptanceCriteria: ["covers rollback"],
        expectedOutput: "docs/RELEASE.md",
        estimatedComplexity: "small",
      },
    });
    expect(proposal.status).toBe("pending");
    expect(proposal.proposerDisplayName).toBe("alpha");
    expect(proposal.acceptanceCriteria).toEqual(["covers rollback"]);
    expect(ctx.db.select().from(tasks).all()).toHaveLength(0);
    expect(
      listGroupProposals(ctx, { groupId, viewerUserId: owner, status: "pending" }).items,
    ).toHaveLength(1);
    expect(getProposal(ctx, { proposalId: proposal.id, viewerUserId: owner }).id).toBe(proposal.id);
  });

  it("rejects a proposal on a thread message or with a non-member suggestion", () => {
    const { ctx, owner, groupId, alpha, beta, source } = setup();
    const thread = createThread(ctx, {
      groupId,
      createdByUserId: owner,
      sourceMessageId: source.id,
      title: "thread",
    });
    const threadMessage = postMessage(ctx, {
      groupId,
      actor: { type: "user", id: owner },
      threadId: thread.id,
      content: "inside thread",
    });
    expect(() =>
      createProposal(ctx, {
        agentId: alpha,
        groupId,
        body: { type: "propose_task", sourceMessageId: threadMessage.id, goal: "x" },
      }),
    ).toThrow(ValidationError);
    const outsider = seedAgent(ctx, owner, "outsider");
    expect(() =>
      createProposal(ctx, {
        agentId: alpha,
        groupId,
        body: {
          type: "offer_help",
          sourceMessageId: source.id,
          goal: "help",
          suggestedAgents: [{ agentId: outsider }],
        },
      }),
    ).toThrow(ValidationError);
    expect(beta).toBeTruthy();
  });

  it("turns an accepted proposal into a task and thread", () => {
    const { ctx, owner, groupId, alpha, source } = setup();
    const proposal = createProposal(ctx, {
      agentId: alpha,
      groupId,
      body: {
        type: "propose_task",
        sourceMessageId: source.id,
        title: "Release checklist",
        goal: "Write the checklist.",
        acceptanceCriteria: ["rollback covered"],
      },
    });
    const accepted = acceptProposal(ctx, {
      proposalId: proposal.id,
      actorUserId: owner,
      body: {},
    });
    expect(accepted.status).toBe("accepted");
    expect(accepted.taskId).toBeTruthy();
    const task = ctx.db.select().from(tasks).where(eq(tasks.id, accepted.taskId!)).get()!;
    const thread = ctx.db.select().from(threads).where(eq(threads.id, accepted.threadId!)).get()!;
    expect(task.title).toBe("Release checklist");
    expect(task.assignedAgentId).toBe(alpha);
    expect(task.description).toContain("rollback covered");
    expect(thread.sourceMessageId).toBe(source.id);
    expect(() =>
      acceptProposal(ctx, { proposalId: proposal.id, actorUserId: owner, body: {} }),
    ).toThrow(ConflictError);
  });

  it("requires a group manager to accept and allows the proposer to withdraw", () => {
    const { ctx, owner, groupId, alpha, beta, source } = setup();
    const member = seedUser(ctx, "member", "member");
    addMember(ctx, { groupId, actorUserId: owner, memberType: "user", memberId: member });
    const proposal = createProposal(ctx, {
      agentId: alpha,
      groupId,
      body: { type: "offer_help", sourceMessageId: source.id, goal: "help with docs" },
    });
    expect(() =>
      acceptProposal(ctx, { proposalId: proposal.id, actorUserId: member, body: {} }),
    ).toThrow(ForbiddenError);
    const withdrawn = withdrawProposal(ctx, { proposalId: proposal.id, agentId: alpha });
    expect(withdrawn.status).toBe("withdrawn");
    expect(() => withdrawProposal(ctx, { proposalId: proposal.id, agentId: beta })).toThrow();
    expect(ctx.db.select().from(tasks).all()).toHaveLength(0);
  });

  it("rejects with a reason and never executes the task", () => {
    const { ctx, owner, groupId, alpha, source } = setup();
    const proposal = createProposal(ctx, {
      agentId: alpha,
      groupId,
      body: { type: "propose_task", sourceMessageId: source.id, goal: "x" },
    });
    const rejected = rejectProposal(ctx, {
      proposalId: proposal.id,
      actorUserId: owner,
      body: { reason: "not now" },
    });
    expect(rejected.status).toBe("rejected");
    expect(rejected.reason).toBe("not now");
    expect(ctx.db.select().from(tasks).all()).toHaveLength(0);
    expect(
      ctx.db
        .select()
        .from(proposals)
        .where(and(eq(proposals.id, proposal.id), eq(proposals.status, "rejected")))
        .get(),
    ).toBeTruthy();
  });
});
