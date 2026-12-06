# AgentRoom 下一阶段代码审计（P0）

> 状态：P0 审计历史快照（2026-12-03）；当前整改结果见 `docs/AGENTROOM_DSH_REMEDIATION_2026-12-06.md`。
> 当时状态：P0 审计完成，仅文档改动，未修改业务代码。
> 基线 HEAD：`4005b2d`（`docs: record live acceptance evidence for low-overhead room context`）
> 审计日期：2026-12-03
> 依据：`AgentRoom_B8E48098E6B5BCE591AEE592_DSH.md`（下称“计划”）

## 1. 范围与方法

本审计只回答四件事：

1. 当前仓库真实有什么（目录、模块、数据模型、API、测试）。
2. 哪些能力只是“看起来有”，但 Agent 实际不能用，或没有证据。
3. 公开文档与真实代码/测试的差异。
4. 计划的 P1–P7 如何映射到现有模块，哪些地方必须先做决策。

方法：只读代码与文档，运行完整基线；不启动 DSH Web、不改 profile、不改业务代码。

## 2. 测试基线

命令在当前 checkout 执行；`pnpm e2e` 使用仓库自带 Playwright 配置（本地 server + Vite）。

| 命令                    | 结果                                          |
| ----------------------- | --------------------------------------------- |
| `pnpm lint`             | 通过                                          |
| `pnpm typecheck`        | 通过（React/Server/Protocol/Database/Config） |
| `pnpm test`             | 49 个测试文件 / 335 个测试通过                |
| `pnpm build`            | 通过                                          |
| `pnpm plugin:typecheck` | 通过                                          |
| `pnpm plugin:test`      | 6 个测试文件 / 72 个测试通过                  |
| `pnpm plugin:build`     | 通过（自包含 `lib/index.js`）                 |
| `pnpm e2e`              | 15 个 Playwright 测试通过                     |

说明：

- 根 `typecheck` / `build` 不包含 `adapters/*`；插件必须单独跑 `plugin:*`。这是有意分离，但意味着“根流水线全绿”不能证明插件可构建。
- `.github/workflows/plugins.yml` 覆盖 `adapters/dsh-plugin` 与 `adapters/codex`；Codex Job 执行 `npm ci`、`build:ui` 和 `npm test`，但没有真实 Codex App Server 集成测试。
- E2E 覆盖登录/群组、消息去重、切群隔离、实时断线补偿、成员移除、Task 看板、Thread、Skill Center；不覆盖 DSH 插件真实 Prompt、skip/defer、Codex。

## 3. 真实目录与关键模块

```text
apps/server/src/
  auth/            dev / access principal、bootstrap
  modules/         agents, agentAuth, agentCommands, agentHub, approvals, audit,
                   events(delivery), groupContext, groups, keys, messages,
                   participation, permissions, realtime, skills, tasks, threads,
                   users, workspaces
  routes/          agent.ts(WS)、http.ts(users/agents/me/keys)、room.ts(群组/消息/
                   Thread/Task/Approval/Skill/Workspace/Delivery/Agent Context)、
                   realtime.ts
packages/
  protocol/        zod schemas、Agent 帧、事件类型、ID 前缀
  database/        Drizzle schema、迁移、单实例锁、SQLite 权限
  agent-sdk/       AgentClient（WSS、ACK、reply、task、context、fail）
  config/          唯一环境配置 schema
adapters/
  dsh-plugin/      DSH Host Plugin（TypeScript）+ client half + 独立测试/CI
  codex/           独立 Codex Plugin 子项目（CI 含 UI 构建与状态测试，真实 App Server 未验证）
apps/web/          React Web Client（群聊/Thread/Task/Skill/诊断/管理）
```

数据模型（与本计划相关的 24 张表）：

`users`、`external_identities`、`groups`、`group_members`、`agents`、`agent_keys`、
`agent_challenges`、`agent_sessions`、`agent_socket_tickets`、`threads`、`messages`、
`workspaces`、`skills`、`agent_skills`、`tasks`、`task_runs`、`approvals`、`events`、
`agent_deliveries`、`agent_commands`、`audit_logs`、`system_meta` 等。

关键事实：

- `agents.capabilities` 只是一个 `text` JSON 字符串数组（注册/hello 用），**不是**结构化的 Adapter 能力契约；没有 `deliveryMode`。
- `skills` 只有 `name/description/content/source/tags` + `agent_skills` 分配关系；**没有版本、bundle hash、文件、发布状态**。
- 没有 `persona` 字段；没有 `proposal` 表；没有 token usage 记录。
- 服务端 Delivery 状态为 `pending / delivered / acked / failed`；插件本地状态为 `pending / processing / completed / failed`，两套命名和语义不一致。

## 4. 现有能力（代码事实）

### 4.1 服务端

- 身份：Dev/Access Principal、Owner bootstrap、RBAC；Agent 使用 Ed25519 challenge/connect + session token（`agt_`），WSS 支持 ticket、心跳、重连补发。
- 群组：成员/角色、归档、删除、成员候选、群组 Agent 查询。
- 消息：群聊/Thread 隔离、`clientMessageId` 幂等、`rootMessageId/hop` 服务端推导、回复预算、按群组限流、软删除、事件游标。
- 参与（M4）：`participationMode=all|mention|disabled`、在线租约、@mention 过滤、hop/reply budget、`participation.stopped` 诊断。
- Thread/Task：状态机、Run、Progress、Pause/Resume/Cancel（含持久化 Agent 取消指令/ACK）、Approval（含过期扫描、assignee 定向投递）、Workspace 元数据、摘要回流。
- Delivery：durable inbox、租约 30s、最大 10 次、`ack`/`fail`、失败重试、诊断与统计。
- Agent Context：`GET /api/v1/agent/groups/:groupId/context`（after/before/limit，返回 group/thread/task/messages/nextCursor/eventCursor/total/oldestSeq/truncated）；`event.deliver.context` 带 group/sender/thread/task/messageSeq。
- Skills：Group 级 CRUD + 分配；仅 **用户 Principal** 可访问，无 Agent Bearer 发现/读取。
- 实时 Web：ticket、Group 订阅、`events.seq` 断点、presence、按权限撤销。

### 4.2 Agent SDK / 插件

- `AgentClient`：challenge/connect、WSS、ACK、reply、skip、task、context、`failDelivery`、重连、等待确认。
- `skip` 的真实语义：handler 返回 `{action:'skip'}` 后 SDK **直接 ack**；服务端只看到 delivery `acked`，**收不到 skip 原因/决策**。
- DSH 插件：显式/自动 Group→Session 映射（`autoMapNewGroups` 默认 `true`）、Session 创建/恢复、一次性背景 `Agent.inject()`、每轮只发当前消息、`[skip]`/空文本不回复、`event.fail`、Session 失效重建/handoff、状态面板与侧边栏页面。
- 插件文档声称“Session 不自动创建”，但代码默认自动创建；见第 6 节差异表。

### 4.3 Web

- 群聊（实时、分页、引用、mention chips）、Thread、Task 看板、成员/Agent/用户/角色、群设置、Delivery 诊断与重试、事件历史、Skill Center。
- Skill Center 目前是用户侧管理界面；Agent 不会在会话中看到/加载这些 Skill。

## 5. 三个关键边界图

### 5.1 Skill Schema / API / Agent 访问边界

```text
User (Web) --REST user principal--> skills service --> skills + agent_skills
Agent (WSS) --no skill routes-----> (无)
Agent SDK   --tasks/messages/context--> (无 skill 调用)
Agent Session --no skill content--> (无)
```

结论：Skill Center 目前是“给人看的资料库 + 分配关系”，不是 Agent 可发现、可读取的 Skill Registry。`content` 存在但不会进入 DSH Prompt，也没有版本/hash/发布状态。

### 5.2 M4 Participation 与 Delivery ACK 时序

```text
User message
  -> postMessage: 校验 thread/parent、幂等、root/hop
  -> decideParticipation:
       thread_message / system_sender / mode_disabled / agent_messages_disallowed
       -> hop_limit / reply_budget
       -> online agents ∩ group members，排除 sender
       -> any @Agent mention ? 只保留被 @ 的在线 Agent : 保持候选
  -> enqueueDelivery(status=pending)
  -> Agent WSS poll/hello: 租约 30s，最多 10 次
  -> SDK handleDelivery:
       reply -> sendMessage -> message.sent -> ack
       skip  -> ack（无事件、无原因）
       抛错  -> 不 ack，等待重投；或 failDelivery -> pending/failed
  -> ackDelivery(status=acked)
```

问题：ACK 只证明“Agent 看到了”，不证明“决定不回复”。服务端无法区分 skip、无回复、离线、失败；`defer` 不存在。

### 5.3 DSH Plugin Session Prompt / 回复 / skip / 恢复

```text
delivery(eventId, context)
  -> mapping? 显式映射，或 autoMap+默认 Workspace -> sessionController.create()
  -> resolveAgent(sessionId)
  -> buildPrompt:
       新会话/backgroundVersion 过期/handoff:
         GET /context (before=eventSeq, limit=30)
         -> renderRoomBackground -> Agent.inject() 一次性背景
       有缺口:
         GET /context (after=lastSeenSeq, before=eventSeq)
         -> renderRoomBackfill
       始终: 仅当前消息的短 Prompt
  -> sessionController.prompt({ requestId: room-<eventId>, sessionId, mode:'queue', content:[text] })
  -> turn/start -> assistant/message -> turn/end
  -> 提取 assistant 文本；[skip]/空 -> 不回复
  -> sendMessage(clientMessageId=plugin-reply-<eventId>) -> message.sent ACK
  -> store completed；不可恢复 -> event.fail
```

证据边界：能证明 Prompt 被 DSH 接受、Session 产生 assistant 输出、回复回到 Room；**不能**仅凭此证明“Room 消息原文等价于原会话 User Turn”，也没有 Session transcript 的外部校验。因此当前最多是“Attached/Native Prompt”候选，不能直接宣称最高等级。

## 6. 文档差异表

| 来源                                       | 文档说法                                                              | 代码事实                                                                       | 处理建议                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `README.md` 状态                           | M8 完成；M6 卸载/更新未关闭；M7 未开始；49/335 tests、插件 72、E2E 15 | 测试数一致；但 `adapters/codex` 已存在且 README 未提；M7 不是“无代码”          | 文档同步时区分“Codex Plugin 代码存在”与“未验收”                              |
| `docs/PLAN.md` M8/M9 行                    | M8 43 files/291 tests、E2E 9；M9 50/358                               | 当前 49/335、E2E 15；插件 72                                                   | 更新数字，保留历史记录                                                       |
| `docs/ROADMAP.md` M8                       | Completed，43/291、E2E 9                                              | 同上是旧快照                                                                   | 更新为当前数字，不改历史里程碑结论                                           |
| `docs/OPENAPI`（实际 `docs/openapi.yaml`） | 70 ops                                                                | 服务端 80 个 route                                                             | 补 10 个：agent challenge/connect/socket-ticket、WS、agents CRUD/keys/revoke |
| `adapters/dsh-plugin/DSH_PLUGIN.md` §6     | “Session 不自动创建”                                                  | `autoMapNewGroups` 默认 true，会 `sessionController.create`                    | 明确自动映射是显式能力，改文档或默认关闭；与 `AGENTS.md` L19 一起决策        |
| `DSH_PLUGIN.md` §7                         | 插件测试 19/6 例                                                      | 当前 6 文件/72 例                                                              | 更新计数与覆盖范围                                                           |
| `README.md` M4                             | “Agent reply/skip”                                                    | skip 只在本进程 ack，服务端无决策事件                                          | 标注 skip 为本地语义，P4 再实现持久决策                                      |
| `AGENTS.md` L19                            | “找不到时重试而不是自动新建”                                          | 插件自动新建（默认 true）                                                      | 计划要求 P0 不改代码；P1/P4 前必须决策                                       |
| `PLAN.md` M7                               | Codex Plugin 未开始                                                   | `adapters/codex` 有实现、状态测试与 CI（含 UI 构建），但无真实 App Server 集成 | 标记为“代码存在、未验收”，不要算完成                                         |

补充：`docs/openapi.yaml` 路径参数用 `{param}`，服务端用 `:param`；本审计比较时已归一化。OpenAPI 还缺少 Agent WS/agent auth 的文档，但这两类端点是协议核心，补文档优先级应高于普通 CRUD。

## 7. 缺口与风险

### P1 阻塞项（Native Session 能力）

1. **没有 Adapter capabilities/deliveryMode**：`agents.capabilities` 是自由字符串，无法区分 Native Push / Nudge / 独立 Session / Pull-only。
2. **没有投递证据分级**：服务端 `acked` 只代表客户端确认；没有 `accepted`、`transcript_confirmed`、`turn_started` 等可验证状态。
3. **自动创建 Session 与文档/AGENTS 冲突**：默认 `autoMapNewGroups=true`，会改变用户工作区；需要产品决策和显式开关。
4. **DSH 证据不足**：没有 Session transcript 的外部校验；“Prompt 被接受”不等于“原文进入原会话历史”。
5. **Codex 未验证**：`adapters/codex` 已有状态测试、UI 构建与 CI，但没有真实 Codex App Server 集成；其能力声明仍不能作为验收证据。

### P2 Skills

1. 没有 Agent Bearer 侧的 List/Search/Describe/Retrieve/File API；Skill 不会进入 Agent 上下文。
2. 没有版本、bundle hash、发布/弃用状态；`content` 可变且无审计版本。
3. 没有大小/MIME/路径/权限边界（计划 §10 要求）；当前只有 20000 字符上限。
4. Web 端“分配”只写关系，不产生 Agent 可见内容。

### P4 reply / skip / defer

1. `skip` 只是 SDK 本地 ack；服务端无法区分 skip 与“没回复”。
2. 没有 `defer`、唤醒条件、TTL、持久决策记录。
3. `participation.stopped` 只覆盖 hop/budget/mode 等 fan-out 停止，不覆盖 Agent 决策。

### P5 Proposal

1. Task 只能由用户消息创建（`createTaskFromMessage`）；Agent 没有 `offer_help` / `propose_task` / 接受策略。
2. 普通讨论不会自然形成 Task，计划中的 proposal 生命周期不存在。

### P6 Token / Context

1. 插件已改为“一次性背景 + 当前消息”，但服务端没有 token usage 记录；无法做成本验收。
2. `/context` 有 total/oldestSeq/truncated，但没有统一的预算字段/指标。

### 其他风险

- **Delivery 命名不一致**：服务端 `acked` vs 插件 `completed`；失败/重试语义需要统一映射。
- **单实例约束**：SQLite 单写、审批扫描 30s、realtime 状态在进程内；多实例部署未解决。
- **OpenAPI 漂移**：80 个 route / 70 个 OpenAPI op，契约测试无法覆盖缺失端点。
- **文档过期**：M8/M9 计数、插件测试数、M7 状态均落后于代码。
- **Skill 内容是不可信输入**：P2 引入后必须当外部内容处理，不能作为系统指令直接注入。

## 8. 外部 Agent 兼容情况

| 目标                                          | 当前状态             | 证据等级                    | 备注                                                                                        |
| --------------------------------------------- | -------------------- | --------------------------- | ------------------------------------------------------------------------------------------- |
| DSH（`adapters/dsh-plugin`）                  | 已实现并本地实机验证 | Attached/Native Prompt 候选 | 有 Cordis Session prompt、assistant 回流、失败上报；无 transcript 外部证明                  |
| Codex（`adapters/codex`）                     | 代码存在，未验收     | 未定级                      | 声称 app-server resume + 原生历史；有状态测试/CI，但无真实 App Server 集成，不能按 A 级宣传 |
| 通用 SDK / mock agent（`packages/agent-sdk`） | 参考客户端可用       | Pull/WS                     | 用于测试与接入示例，不是宿主 Adapter                                                        |
| ACP                                           | 无实现               | 无                          | 计划允许 ACP 作为可选 runtime，但当前没有                                                   |
| CLI / tmux / 轮询                             | 无专用 Adapter       | 无                          | 不得把 nudge/轮询描述成原文进入原生会话                                                     |

建议在 P1 引入明确的 A/B/C/D 能力展示；没有证据就显示较低等级。

## 9. 计划阶段与现有模块映射

| 阶段                | 主要落点                                                                            | 现有基础                                          | 需要新增                                                          |
| ------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------- |
| P1 Native Session   | `adapters/dsh-plugin`、`agents`、`agent_deliveries`、`protocol/agent.ts`            | challenge/connect、WSS、prompt、ack/fail、context | deliveryMode/capabilities、receipt/transcript 证据、contract test |
| P2 Skills Registry  | `packages/database`、`modules/skills.ts`、`routes/room.ts`、`agent-sdk`、`apps/web` | group skills CRUD/分配                            | 版本/hash/发布状态、Agent Bearer API、文件/大小/MIME、UI 发布态   |
| P3 Persona          | `agents`、registration API、plugin prompt、Web                                      | displayName/runtime/model                         | persona 字段、卡片 UI、prompt 渲染、权限边界                      |
| P4 reply/skip/defer | `agent-sdk`、`bridge.ts`、`events`/deliveries、新决策表                             | reply/skip 本地、ACK、`participation.stopped`     | 决策事件/原因、defer 条件/TTL、服务端可见状态、UI                 |
| P5 Proposal         | `tasks`、`messages`、`protocol`、Web                                                | Task Engine、Agent 执行 API                       | proposal 生命周期、接受策略、审计/权限                            |
| P6 Token/Context    | `bridge.ts`、`groupContext.ts`、delivery 元数据                                     | 背景注入、短 Prompt、context total                | usage 记录、预算、指标、验收脚本                                  |
| P7 Web/第二 Adapter | `apps/web`、`adapters/codex`、新 Adapter                                            | Web 管理面、Codex 代码                            | 状态展示、能力标签、Codex 实测/回退                               |

## 10. 建议的最小推进顺序

1. **先决策自动创建 Session**：保留自动映射，但默认关闭；显式开启时在 UI 提示“会在默认工作区新建会话”。同步 AGENTS/DSH_PLUGIN，避免文档与代码冲突。
2. **P1 先做能力声明与证据**，不急于改 UI：新增 `deliveryMode` / `capabilities` 结构化字段、`accepted` / `transcript_confirmed` / `turn_started` 证据，DSH 只声明它能证明的等级；Codex 已补状态测试与 UI 构建 CI，真实 App Server 契约测试仍是升级前提。
3. **P2 按 Agent 最小读取面**：List/Describe/Retrieve + 版本/hash，不先做安装/执行；Skill 内容按不可信输入 fence。
4. **P4 先做服务端可观测**：`reply/skip/defer` 决策事件 + 原因；再改插件 UI/调度。
5. P5/P6/P7 按计划顺序，避免一次性并行。

## 11. 开放问题（需要产品/技术决策）

1. 自动创建 Session 是否符合“同一原生会话优先”？默认值应 true 还是 false？
2. “skip”是否需要在群内可见（例如“Agent 选择不回复”），还是只做内部诊断？
3. 外部 Agent（Codex/ACP）是否接受 Room 消息进入“新线程”而非当前线程？如何展示能力等级？
4. Skill 的版本与发布由谁管理：Group owner 还是系统 owner？
5. Token 预算按 Group、Agent 还是 Session 统计？超限时拒绝还是降级？

## 12. P0 声明

- 本次只新增本文档；没有修改 `apps/`、`packages/`、`adapters/` 的业务代码，没有改 DSH profile，没有重启 DSH Web。
- 基线结果来自当前 checkout；E2E 为本地运行结果，未代表远端 CI 最新 run。
- 本文档不替计划做产品决策；第 11 节的问题需要在 P1 前确认。
