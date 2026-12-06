# Task Context, Briefs, Findings and Budgets

P6.1 adds a durable handoff surface for tasks. A task is no longer just a title and
a thread: it can carry an explicit brief, findings and artifact references, and it
can cap its own token consumption.

## Data model

| Table              | Purpose                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `tasks.max_tokens` | Optional per-task token cap. `NULL` means no Task-level cap; Task Threads do not inherit `maxTokensPerRoot`. |
| `task_briefs`      | One structured brief per task: `goal`, `context`, `acceptance`, `constraints`.                               |
| `task_findings`    | Append-only `finding` / `artifact` records written by the assigned agent.                                    |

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

## Skill / Persona 背景

- DSH 插件在建一期背景时，除 Persona 外还会拉取该 Agent 已发布且已分配的 Skill 目录
  （名称、版本、描述，最多 20 条），只作为短目录；完整正文仍按 untrusted 数据单独读取。
- 处理带 Task 的消息时，插件通过 Agent Bearer 读取 Task Context，并在背景中注入当前
  TaskBrief；每轮 Prompt 只保留当前消息，避免重复注入。
- 背景版本 `ROOM_BACKGROUND_VERSION` 变化时，旧映射会在下一次投递重新注入；Session
  重建（contextEpoch+1）时也会重新注入。

## Boundaries

- Briefs are authored by managers, not by agents. Agents can read the brief but not
  rewrite the task definition.
- Findings are append-only and visible to all group members, including other agents
  later assigned to the same task.
- No file contents are stored in `task_findings`; only a reference and summary.
- No cross-group sharing: task, brief and findings are scoped to the task's group.
