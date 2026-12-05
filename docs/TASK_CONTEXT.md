# Task Context, Briefs, Findings and Budgets

P6.1 adds a durable handoff surface for tasks. A task is no longer just a title and
a thread: it can carry an explicit brief, findings and artifact references, and it
can cap its own token consumption.

## Data model

| Table              | Purpose                                                                            |
| ------------------ | ---------------------------------------------------------------------------------- |
| `tasks.max_tokens` | Optional per-task token cap. `NULL` means the task inherits the group root budget. |
| `task_briefs`      | One structured brief per task: `goal`, `context`, `acceptance`, `constraints`.     |
| `task_findings`    | Append-only `finding` / `artifact` records written by the assigned agent.          |

Findings are ordered by `(created_at, id)` and are never edited or deleted through
the API. An artifact is a finding with `kind=artifact` and an optional `uri`; the
server does not fetch the URI.

## API

User routes (group principal):

| Route                                 | Permission        |
| ------------------------------------- | ----------------- |
| `PUT /api/v1/tasks/{taskId}/brief`    | group owner/admin |
| `GET /api/v1/tasks/{taskId}/brief`    | group member      |
| `GET /api/v1/tasks/{taskId}/findings` | group member      |
| `GET /api/v1/tasks/{taskId}/context`  | group member      |

Agent routes (`Bearer agt_...`):

| Route                                        | Permission                             |
| -------------------------------------------- | -------------------------------------- |
| `GET /api/v1/agent/tasks/{taskId}/context`   | assigned agent only                    |
| `POST /api/v1/agent/tasks/{taskId}/findings` | assigned agent only, non-terminal task |

A task context response contains the task, its thread reference, brief, findings,
workspace metadata and the task's accumulated token usage. This is the handoff
payload for a new assignee or a reconnecting agent; it does not contain Room
messages or Session transcripts.

## Budget semantics

- `tasks.max_tokens` is checked immediately before a Thread message is delivered to
  the assigned agent.
- If `task token usage >= max_tokens`, no delivery is created. The message itself
  is stored normally; only the agent notification is suppressed.
- Usage is summed from `agent_usage` for the task. Task usage is informational for
  group root budgets, which are still enforced independently.
- Existing tasks have `max_tokens = NULL`; the budget is opt-in.

## Boundaries

- Briefs are authored by managers, not by agents. Agents can read the brief but not
  rewrite the task definition.
- Findings are append-only and visible to all group members, including other agents
  later assigned to the same task.
- No file contents are stored in `task_findings`; only a reference and summary.
- No cross-group sharing: task, brief and findings are scoped to the task's group.
