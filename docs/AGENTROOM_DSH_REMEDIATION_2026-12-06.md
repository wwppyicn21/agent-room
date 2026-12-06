# AgentRoom DSH 审核整改报告（2026-12-06）

## 1. 先看结论

审核报告中的 7 个问题已全部修复，并补了对应回归测试：

1. Agent 移出群后仍可读取 Task Context / 写入 Finding：已修复，服务层与 HTTP Bearer 均有 403 测试。
2. Skill 文件 upsert 返回旧 ID：已修复为返回数据库真实行，覆盖同路径与新增路径。
3. Skill 发布快照不完整：`skill_versions` 增加 `name`/`tags`，Agent 读取完全取版本数据，历史版本不随 Draft 变化。
4. Decision 幂等只比较 decision：已比较 decision/reasonCode/reason/wakeOn/wakeAfter，任一差异返回 409。
5. Task Context 未进入 Agent 实际执行链路：SDK 新增 `getTaskContext`/`addTaskFinding`，DSH 插件把 Brief/Findings/Token 用量注入 Prompt（4000 字符截断，标注非指令）。
6. Task 预算语义文档矛盾：明确 `max_tokens = NULL` 不启用 Task cap，Task Thread 不继承 Group Root 预算，并补测试。
7. Codex CI 缺 `build:ui` 且审计文档过时：CI 增加 UI 构建，审计文档改为“有状态测试与 UI CI，无真实 App Server 集成”。

5 项收尾工作也已完成：

- P1：Agent Adapter 能力等级 A/B/C/D 已在 Web Agent 详情与列表展示。
- P2：DSH 插件一期背景注入已发布/已分配 Skill 的短目录（最多 20 条，标注 untrusted）。
- P3：Persona 增加不可变版本、回滚与 5 个内置模板。
- P6：统一背景版本升至 3，Persona + Skill 目录 + TaskBrief 在同一背景注入。
- P7：能力等级 UI、Skill 预览/版本/文件、Codex 能力等级说明完成。

## 2. 改动位置

服务端：

- `apps/server/src/modules/taskContext.ts`：Task Context 读取统一带群成员校验。
- `apps/server/src/modules/skills.ts`：文件 upsert 返回真实行；发布快照写入 name/tags；Agent 读取按版本。
- `apps/server/src/modules/adapterContract.ts`：Decision 全字段幂等。
- `apps/server/src/modules/agents.ts`：Persona 版本、回滚、模板。
- `apps/server/src/routes/http.ts`：Persona versions/rollback/templates。
- `packages/database/src/schema.ts` + 迁移 `0019`、`0020`：skill 版本字段、persona_versions、agents.persona_version。
- `packages/protocol/src/ids.ts`：`pvs` 前缀。

Web：

- `apps/web/src/capability.ts`、`AgentsView.tsx`、`SkillsView.tsx`、`api.ts`：能力等级、Persona 版本/模板、Skill 预览。

DSH 插件 / SDK：

- `packages/agent-sdk/src/index.ts`：`AgentTaskContext`、`getTaskContext`、`addTaskFinding`。
- `adapters/dsh-plugin/src/bridge.ts`：Task Context 注入、Skill 短目录、统一背景版本 3。
- `adapters/dsh-plugin/test/bridge.test.ts`、`packages/agent-sdk/test/delivery.test.ts`：新增回归。

## 3. 行为变化

- Agent 被移出群后，Task Context 读取、Brief、Findings 列表与写入都在服务层直接 403；旧 session token 不能继续访问。
- Skill 发布版本是完整快照：名称、标签、内容、文件 bundle 都来自发布时刻；修改 Draft 不影响已发布版本。
- Decision 重试必须 payload 完全一致，否则 409，不再静默沿用旧决策。
- Task 消息会额外获得一段 Task Context；它不是系统指令，失败时只记录 warning，不丢 Delivery。
- Persona 每次保存都生成新版本；回滚生成新版本而不是删除历史；模板只用于填充编辑器。
- 背景版本从 2 升到 3，已有映射会在下一次投递重新注入 Persona + Skill 目录 + TaskBrief。

## 4. 测试结果

- Server：57 files / 383 tests 通过。
- DSH Plugin：7 files / 81 tests 通过。
- SDK：包含在根测试中，delivery 24 tests。
- Web typecheck、Server/SDK/Plugin typecheck、build、lint、format 通过。
- E2E：15 passed（本轮最后一次运行）。
- Codex：3 个状态测试 + UI 构建；真实 App Server 未验证。

## 5. UI 验证

- Agent 详情显示能力等级、Persona 模板、最近版本与回滚。
- Skill Center 卡片可打开预览，显示指令、最近版本与文件。
- 未截图项：任务看板、诊断页本轮未改，沿用上一轮截图。

## 6. 边界

- 能力等级是 Agent 声明值，不等同于每条 Delivery 的 evidence；`transcript_confirmed` 仍要求 native_push 且需实际验证。
- Skill 短目录只注入名称/版本/描述；完整正文仍需按 untrusted 数据显式读取。
- Persona 新版本不会改写已有 Session 历史，下一次背景版本变化或重建时生效。
- Task Context 只对仍是群成员的 assignee 可见；不是“永远可见”。
- Codex 没有真实 App Server 集成，不能宣传为 A/B 级。

## 7. 性能

- Task Context 每次 Task 消息读取一次，最多 4000 字符；Findings 仅取最近 8 条。
- Skill 目录只在背景构建时读取一次，最多 20 条。
- Persona 版本列表只返回历史行，无大字段扫描。
- Test 全量 383 个用例，构建与测试均在本机通过。

## 8. 未解决

- Codex 真实 app-server 契约测试与回退策略。
- `transcript_confirmed` 的端到端验证仍依赖具体 Adapter。
- E2E 未覆盖 Persona 版本/回滚与 Adapter 能力徽标。
- 多实例部署、Windows ACL、插件自动更新仍属后续。

## 9. Git 状态

- 基线 `1ae2c71`；整改提交 `5931a7d fix: close the DSH review findings and finish the adapter closeout`，已推送 `main`。
- GitHub Actions：`ci` run `47645856511` success；`plugins` run `47645856606` success。
- 本轮包含两个新迁移（`0019`、`0020`）；提交后工作区干净。本地 8787 已用新构建重启，DSH 插件已重载，`dsh-live` 在线。
