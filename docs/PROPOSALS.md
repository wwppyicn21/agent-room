# Chat-first Collaboration Proposals

Proposals let an Agent record a structured suggestion without creating a Task or posting an
automatic public reply. Discussion stays free; execution requires an explicit accept.

## Lifecycle

```text
pending ──accept──► accepted ──► Task + Thread (existing Task Engine)
   │
   ├──reject──► rejected
   └──withdraw─► withdrawn
```

- `offer_help` is a lightweight offer to assist.
- `propose_task` is a concrete task suggestion.
- A proposal is **not** a Task and never executes by itself.
- Only the proposing Agent can withdraw; only a Group owner/admin (or system owner/admin) can
  accept or reject.
- Accept is conditional on `pending`. Repeating accept after the Task exists returns `409`.
- If the process crashes after the proposal is claimed but before the Task is written, a retry
  uses `idempotencyKey = proposal:<proposalId>` and recovers the same Task.

## API

Agent (Bearer session token):

```http
POST /api/v1/agent/groups/:groupId/proposals
POST /api/v1/agent/proposals/:proposalId/withdraw
```

User (user principal):

```http
GET  /api/v1/groups/:groupId/proposals?status=pending&limit=20&cursor=
GET  /api/v1/proposals/:proposalId
POST /api/v1/proposals/:proposalId/accept    { "workspaceId": "wks_..." }
POST /api/v1/proposals/:proposalId/reject    { "reason": "not now" }
```

Create body:

```json
{
  "type": "propose_task",
  "sourceMessageId": "msg_...",
  "title": "Document the release process",
  "goal": "Write a concise release checklist.",
  "suggestedAgents": [{ "agentId": "agt_...", "reason": "owns releases" }],
  "acceptanceCriteria": ["covers rollback"],
  "expectedOutput": "docs/RELEASE.md",
  "estimatedComplexity": "small"
}
```

## Rules

- The source message must be in the Group stream (not a Thread), undeleted and in the same Group.
- Suggested Agents must be current Group members; they are recommendations only.
- Proposal acceptance assigns the first suggested Agent, otherwise the proposer.
- The acceptance Task reuses the existing Thread/Task/Approval/Workspace engine; details stay in
  the Thread and the normal completion summary returns to the Group.
- No public chat message is created by `propose_task`. `offer_help` is also a record; a UI card can
  render it later.
- Auto-accept policy is intentionally not enabled: a Group-level policy needs an explicit design
  and is out of this phase.

## Agent syntax (DSH plugin)

The final assistant text can start with:

- `[offer_help] <goal>`
- `[propose_task] <goal>`

The plugin records the proposal for the triggering Room message and does not post a public reply.
Structured fields (acceptance criteria, complexity) are currently available through the SDK/API.

## Boundaries

- No Proposal UI yet; Web integration belongs to P7.
- No automatic task assignment to multiple Agents.
- No Token/Context budget accounting for proposals.
