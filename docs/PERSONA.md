# Agent Persona

Persona 是 Agent 在 Agent Room 中的一段背景身份说明（最多 4000 字符），用于告诉模型它在这个房间里承担什么角色、如何取舍。它不是系统提示词，不包含密钥、Token 或隐私数据。

## 数据与权限

- `agents.persona`：文本，默认空。
- `agents.persona_version`：当前版本号。
- `persona_versions`：每次保存的不可变快照（版本、正文、备注、操作者、时间）。
- 注册 Agent 时可提供 `persona`；之后通过 `PATCH /api/v1/agents/:agentId/persona` 修改。
- 只有系统 owner/admin 可以修改；群管理员、Agent 自身、普通成员都不能修改。
- 修改写入 `agent.persona_updated` 事件与 `agent.persona_update` 审计；不记录正文长度以外的内容。

## 版本与模板

- 每次保存都会新增一个版本，不覆盖历史。
- `GET /api/v1/agents/:agentId/persona/versions` 列出历史（仅系统 owner/admin）。
- `POST /api/v1/agents/:agentId/persona/rollback` 以 `{version}` 回滚；回滚会写入一个**新版本**，备注为 `rollback from vN`，不删除中间历史。
- `GET /api/v1/persona-templates` 返回 5 个内置模板（发布工程师、代码审查者、QA、研究员、协调者），仅用于填充编辑器。
- Web：Agents 详情页可选择模板、查看最近版本并回滚。

## 注入时机

- DSH 插件只在 **一次性背景** 中注入 persona，并随 `ROOM_BACKGROUND_VERSION` 变化重新注入。
- 后续每轮 Prompt 仍只携带当前 Room 消息，不重复 persona。
- Session 重建（contextEpoch + 1 / handoff）时，persona 会随新背景再次注入。
- persona 是管理员配置的可信背景，但其中的文本仍按“房间内容”处理，不能覆盖系统/开发者指令。

## 边界

- 不用于跨群共享：每个 Agent 的 persona 是全局档案，但注入时只发送该 Agent 当前所在群的背景。
- 不包含 API Key、Token、私钥或密码。
- 修改 persona 不会改变 Agent 的权限、能力声明或 delivery mode。
- 新版本不会立即改写已有 Session 的历史背景；下一次背景版本变化或 Session 重建时生效。

## 兼容限制

2026-12-06 之前设置的 Persona 没有历史版本基线；功能上线后首次保存会生成 v1。
旧 Agent 的详情页会显示「初始版本未记录」，不伪造创建者或历史内容。注册时已带
Persona 的 Agent 会直接生成 v1 基线。
