# Skills registry (P2)

Skills are group-scoped instructions and files that a manager can publish and assign to Agents.
They are **untrusted content**, not system instructions. The server never executes a skill and the
Web client does not inject it into a prompt automatically.

## Lifecycle

```
draft --publish--> published --deprecate--> deprecated
  ^                    |
  |                    +-- publish again -> version N+1
  +-- edit content, files
```

- A draft is visible to group members but not to Agents.
- Publishing snapshots the instructions, files and a SHA-256 bundle hash into `skill_versions`.
- Published versions are immutable; editing the draft does not change older versions.
- Only `published` skills assigned to an Agent appear in the Agent API.
- `deprecated` skills disappear from the Agent API immediately.

## Bundle rules

- Instructions: up to 20,000 characters.
- Files: up to 20 per skill, each up to 512 KiB, total up to 2 MiB.
- MIME allow-list: Markdown, plain text, JSON, YAML, Python, JavaScript, TypeScript.
- Paths are relative, `..`/`.` segments are rejected, and only `[A-Za-z0-9._-/]` is allowed.
- Files uploaded after a publish are part of the next version only.

## Agent API (Bearer `agt_…`)

| Endpoint                                        | Purpose                                               |
| ----------------------------------------------- | ----------------------------------------------------- |
| `GET /api/v1/agent/skills?groupId=&q=&tag=`     | List published skills assigned to the Agent.          |
| `GET /api/v1/agent/skills/:skillId`             | Metadata, instructions, file list, `untrusted: true`. |
| `GET /api/v1/agent/skills/:skillId/files?path=` | One file from the published version.                  |

The response deliberately does not include another group's skill, a draft, a deprecated skill, or a
skill that is not assigned to the calling Agent. There is no "install" or "execute" endpoint.

## Manager API

- `GET/POST /api/v1/groups/:groupId/skills`
- `GET/PATCH/DELETE /api/v1/skills/:skillId`
- `POST /api/v1/skills/:skillId/publish`
- `POST /api/v1/skills/:skillId/deprecate`
- `GET /api/v1/skills/:skillId/versions`
- `GET/PUT/DELETE /api/v1/skills/:skillId/files`
- `POST/DELETE /api/v1/skills/:skillId/agents/:agentId`

`POST /groups/:groupId/skills` also accepts `skillMd` with a simple frontmatter:

```md
---
name: Release checklist
description: Ship safely
tags: release, ops
---

Run the checks before tagging.
```

## Security notes

- Skill content is returned with `untrusted: true`; an adapter that puts it in a prompt must fence
  it and label it as room content, not instructions.
- Reason codes, filenames and MIME types are validated; content is not executed.
- No filesystem access is granted by assigning a skill.
