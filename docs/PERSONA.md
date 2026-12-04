# Agent Persona

Persona 是 Agent 在 Agent Room 中的一段背景身份说明（最多 4000 字符），用于告诉模型它在这个房间里承担什么角色、如何取舍。它不是系统提示词，不包含密钥、Token 或隐私数据。

## 数据与权限

- `agents.persona`：文本，默认空。
- 注册 Agent 时可提供 `persona`；之后通过 `PATCH /api/v1/agents/:agentId/persona` 修改。
- 只有系统 owner/admin 可以修改；群管理员、Agent 自身、普通成员都不能修改。
- 修改写入 `agent.persona_updated` 事件与 `agent.persona_update` 审计；不记录正文长度以外的内容。

## 注入时机

- DSH 插件只在 **一次性背景** 中注入 persona，并随 `ROOM_BACKGROUND_VERSION` 变化重新注入。
- 后续每轮 Prompt 仍只携带当前 Room 消息，不重复 persona。
- Session 重建（contextEpoch + 1 / handoff）时，persona 会随新背景再次注入。
- persona 是管理员配置的可信背景，但其中的文本仍按“房间内容”处理，不能覆盖系统/开发者指令。

## 边界

- 不用于跨群共享：每个 Agent 的 persona 是全局档案，但注入时只发送该 Agent 当前所在群的背景。
- 不包含 API Key、Token、私钥或密码。
- 修改 persona 不会改变 Agent 的权限、能力声明或 delivery mode。
