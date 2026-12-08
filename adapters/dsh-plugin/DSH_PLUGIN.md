# DSH Plugin (M6)

Agent Room 的 DSH 原生 Plugin 位于 `adapters/dsh-plugin`。它作为 Cordis Host Plugin
运行在 DSH 进程内，通过 `@room/agent-sdk` 连接 Room Server，并把显式映射的 Room
Group 消息桥接到独立的 DSH Session。它不修改 DSH Core，也不启动独立 Adapter 进程。

## 1. 安装与配置

Plugin 以标准 DSH bundle 发布：`package.json` 的 `dsh.bundle.patch` 指向
`cordis.patch.yml`，入口为构建后的 `lib/index.js`。

```bash
# 在仓库根目录
pnpm --filter @room/dsh-plugin build

# 在 DSH Host 中安装 bundle（会修改当前 profile；需要操作者确认）
#   plugin_manager install_bundle  <package spec>
# 启用/禁用：
#   plugin_manager set_plugin  agent-room  true|false
# 卸载：
#   plugin_manager remove_bundle  @room/dsh-plugin
# 更新（重新安装同 package 的新版本）：
#   plugin_manager install_bundle  <new spec>
```

插件**不使用 DSH 配置文件保存运行设置**，DSH 侧只保留两个引导项：

- `enabled`：插件是否加载运行（DSH bundle 级开关）；
- `dataDir`：可选的引导目录，决定 `config.yml`、`token.json`、`deliveries.json`、
  `agent-key.pem` 放在哪里。默认固定为 **`$DSH_PROFILE_DIR/agent-room`**（DSH Desktop 的
  Windows 安装通常是 `dsh\data\dsh\agent-room\`）；Host 没有导出 `DSH_PROFILE_DIR`
  时从安装位置 `<profile>/node_modules/@room/dsh-plugin` 反推 profile，**没有第三个兜底**。
  目录不存在时启动即初始化：创建目录（0700）并生成 `config.yml`、`agent-key.pem`。
- **patch 里不需要任何运行配置**：bundle 默认 `enabled: true`，不写 `dataDir` 即使用
  上述 profile 目录；迁移过数据目录的安装要确认 `config.yml` 里的 `agentKeyPath`
  为空（或指向新目录），否则插件会继续读旧目录的私钥。

**运行设置由插件自己管理**：首次启动时在数据目录创建 `<dataDir>/config.yml`（0600），
之后由插件详情页的设置区经 Host 的 `POST /agent-room/api/config` 写入并立即生效；
不会写入 DSH profile patch，也不需要手工编辑 DSH 配置。手工编辑仍会被热加载（约 1 秒），
但设置页是受支持的方式。未知字段或类型错误会被拒绝并记录到 `/agent-room/api/state`
的 `configFileError`，此时继续使用上一次有效配置。

```yaml
# <dataDir>/config.yml（片段）
roomBaseUrl: http://127.0.0.1:8787   # 当前选中的地址
roomBaseUrls:                        # 设置页下拉选项（缺失时用内置默认）
  - https://room.wwppyicn21.date
  - http://127.0.0.1:8787
groups:
  - groupId: grp_xxx
    sessionId: session-xxx
    label: Alpha
sessionCreationPolicy: never   # never | explicit
autoMapNewGroups: false
defaultWorkspace: ""           # 兼容旧配置的绝对路径
defaultWorkspaceId: ws_xxx     # 推荐：DSH 工作区 id
maxReplyChars: 8000
turnTimeoutMs: 900000
replyPrefix: ""
deliveryRetentionDays: 30
```

### 1.1 Cloudflare Access：`token.json`

`roomBaseUrl` 指向 Access 后面的公网域名（例如 `https://room.example.com`）时，服务端
`/api/v1/agent/*` 以及 `/api/v1/agent/connect` 的 WebSocket Upgrade 都要求 Access
Service Token。Token **只**从 `<dataDir>/token.json` 读取，由设置页的
**Cloudflare Access** 卡片经 `POST /agent-room/api/token` 写入（也可按同样格式手工放入），
键固定为：

```json
{
  "CF-Access-Client-Id": "….access",
  "CF-Access-Client-Secret": "cfast_…"
}
```

文件权限应为 `0600`（Windows 无 POSIX mode，跳过该检查）。插件不读取任何内联 token
配置，也不会把 token 写进 `config.yml`。

- `roomBaseUrl` 是本机地址（`127.0.0.1` / `localhost` / `::1`）时不需要 `token.json`；
- 公网地址 + `token.json` 不存在、格式错误或缺少任一固定键时，插件**报告错误并停止公网连接**：
  不会发送任何 HTTP/WS 请求，`lastError` 与状态接口 `access.error` 会写明缺失路径与固定键名；
- 重新登录/补上文件后，插件在下次重连（≤30 秒）自动恢复，无需重启；
- 只要 `token.json` 内容合法（两个键都存在），设置页的 **Cloudflare Access** 卡片就自动收起并
  显示已配置提示（即使当前选中的是本机地址）；文件损坏时展开并显示具体原因。

`GET /agent-room/api/state` 同时返回 `configFile`、`configFileError` 与
`access { publicTarget, tokenFile, tokenFileExists, tokenFileValid, tokenFileError, configured, source, active, error }`；
其中 `configured` 只在“公网目标且 token 合法”时为真，`tokenFileValid` 只表示文件内容可解析。
`GET /agent-room/api/config` 返回设置页所需的全部选项（不含 token）。
设置页保存走 `POST /agent-room/api/config`（JSON `{config:{…}}`），token 走
`POST /agent-room/api/token`（`{clientId, clientSecret}`），两者都返回最新状态。

`config.yml` 字段（`dataDir`、`enabled` 除外）：

| 字段                 | 默认                    | 说明                                                                        |
| -------------------- | ----------------------- | --------------------------------------------------------------------------- |
| `roomBaseUrl`        | `http://127.0.0.1:8787` | 当前选中的 Room Server 地址                                                  |
| `roomBaseUrls`       | 公网 + 本地两个地址     | 设置页“Room 服务地址”下拉选项；最多 50 个，自动去重                          |
| `agentKeyPath`       | 空                      | Ed25519 PKCS#8 PEM 路径；空则使用数据目录                                   |
| `groups`             | `[]`                    | 显式 `{ groupId, sessionId, label }` 映射                                   |
| `sessionCreationPolicy` | `never`              | 默认只绑定已有 Session；`explicit` 才允许创建独立 Session                    |
| `autoMapNewGroups`   | `false`                 | 与 `explicit` 同时启用时为未映射 Group 创建独立 Session                      |
| `defaultWorkspace`   | 空                      | 兼容旧配置的绝对路径；`defaultWorkspaceId` 为空时回退                        |
| `defaultWorkspaceId` | 空                      | 自动映射时传给 `sessionController.create({ workspaceId })` 的工作区 id        |
| `maxReplyChars`      | `8000`                  | 单条 Room 回复上限                                                          |
| `turnTimeoutMs`      | `900000`                | 等待一轮结束的上限                                                          |
| `replyPrefix`        | 空                      | 回复前缀（迁移期可选）                                                      |
| `deliveryRetentionDays` | `30`                 | 终态记录保留天数                                                            |

映射规则：

- 默认只绑定已有原生 Session（`sessionCreationPolicy=never`），新建 Group 不会创建 Session；
- 只有用户显式设置 `sessionCreationPolicy=explicit`、`autoMapNewGroups=true` 且
  `defaultWorkspaceId` 或 `defaultWorkspace` 非空时，才允许自动创建独立 Session；自动映射会把
  `{ groupId, sessionId, label: "auto" }` 持久化到
  `deliveries.json` 的 `mappings`，重启后仍有效；
- 同一个 Session 不能绑定多个 Group；自动创建的独立 Session 明确标记为
  `deliveryMode=independent_session`，不能冒充原生 Session；
- 显式映射的 Session 不存在时插件只告警并把 Delivery 标记为 failed，**不创建或猜测**；
  自动映射创建失败时 Delivery 标记 failed，不会反复重试建会话；
- 映射目标必须是**未归档** Session：归档 Session 的 Agent 不执行 Prompt，`agent/pre-step`
  直接拒绝、`turn/end` 为 `blocked`；插件在 Prompt 前调用
  `sessionController.resolveAgent(sessionId)` 恢复冷 Session 的 Agent，失败则 failed；
- 管理员在插件详情页修改任意设置后约 1 秒内生效；`roomBaseUrl` 变化会自动断开并重连，
  保存 token 后也会立即用新凭据重连。

### 1.3 运行状态面板（插件详情页）

插件详情页的 **Agent Room** 设置区直接读写 Host 暴露的同源接口：

```text
GET  /agent-room/api/state    # 只读运行状态
GET  /agent-room/api/config   # 设置页数据（config.yml 内容 + 文件状态）
POST /agent-room/api/config   # 写入 config.yml 并立即生效 {"config": {…}}
POST /agent-room/api/token    # 写入 token.json {"clientId": …, "clientSecret": …}
```

返回 `connected`、`agentId`、公钥、Room 地址、Delivery 计数，以及每个映射的
`groupId`、`sessionId`、`lastSeenSeq`、`contextEpoch`、`handoff` 与 `stale`（handoff 待处理）。
它只返回非敏感状态，不包含私钥、Session 内容或 Room 消息正文；页面每 5 秒刷新一次。

同一个 Client half 还注册了侧边栏入口 **Agent Room**（`sidebar.panellist` + `main` slots），
打开后是独立页面：连接状态、Delivery 计数、映射表（Group / Session / Last seq / Epoch / State）。
页面同样每 5 秒从 `/agent-room/api/state` 刷新，不经过配置文档。

这个模式参考了 bothouse 的 DSH 插件：Host 用 `ctx.webServer.register({kind:'prefix'})`
提供同源 HTTP 接口，Client half 用 slots 注册 sidebar/main 页面并直接 `fetch`，不把运行时
状态塞进配置。Host 接口只注册在 DSH web 的同源路径下，对外暴露 DSH 时必须由反向代理/Access
先做认证。

## 2. 身份与私钥

- 首次启动时在 `agentKeyPath`（默认 `$DSH_PROFILE_DIR/agent-room/agent-key.pem`）
  生成 Ed25519 私钥，目录 `0700`、文件 `0600`；
- 已存在的 key 不会被覆盖，因此 Agent 身份稳定；
- 私钥不上传 Room、不写入配置、不写入日志、不进入 Git；
- 启动日志只输出公钥指纹；Room Server 侧通过管理员注册该公钥（M3）。

## 3. 数据流

```text
Room event.deliver (message.created)
  -> delivery 状态持久化 (pending/processing/completed/failed)
  -> group -> session 映射
  -> 首次绑定/重建：GET /context?before=<触发 seq>，一次性背景经 agent.inject() 写入 Session
  -> 漏消息：GET /context?after=<lastSeenSeq>&before=<触发 seq> 只补缺失片段
  -> 常规连续对话：0 次 /context，Prompt 只有发送者 + 当前消息
  -> sessionController.prompt({requestId: room-<eventId>, mode: queue})
  -> DSH turn
  -> assistant/message 的 text blocks
  -> turn/end completed
  -> sessionController 输出 -> AgentClient.sendMessage -> Room
```

- 只抽取 assistant 的 text blocks，不把 tool-call、reasoning 或调试内容发回 Room；
- 文本为 `[skip]` 或空时不发公开回复；
- Thread 消息回复到同一 Thread，并 `replyToMessageId` 指向来源消息；
- 回复使用 `clientMessageId = plugin-reply-<eventId>`，Room 侧幂等；
- `task.cancel` 控制指令会调用 `sessionController.cancel({sessionId})`，并清除待回复 turn；
- Prompt 分三层：**一次性背景**（群组/Agent 身份、Room 规则、最近历史，经 `Agent.inject()` 写入 Session，
不额外唤醒驱动器）、**缺失片段**（重连或快速连发时按 `after`/`before` 补取）、**当前消息**（一行
`发送者 (类型): 正文`，必要时带 thread/task 标记）。群组介绍与规则不再每轮重复。
- 常规连续对话不请求 `/context`：Session 历史已经包含背景与之前的 Prompt，每轮 Prompt 只含当前
  触发消息；该消息直接取自 `event.deliver`（`messageId`/`content`/`context.sender`），回复通过
  `replyToMessageId` 绑定原消息。
- 所有回填都以触发消息为上界（`before=<seq>`，exclusive）：即使群里快速连发，模型看到的回填也
  不会包含比触发消息更新的内容，避免“回复查询结果最后一条”而答错目标。
- 背景版本号（`ROOM_BACKGROUND_VERSION`）随映射持久化：进程重启后复用 Session 已有背景，不重复
  inject；新 Session / Session 重建时 `contextEpoch+1` 且背景版本清零，下一条投递重新注入。
- 超出 `contextMaxChars`（12k）时从最旧历史开始裁剪；历史会过滤本 Agent 自己发出的消息，因为绑定的
  DSH Session 已经包含这些回复，重复注入会让模型复读自己的上一轮输出。

## 4. Delivery 幂等、PendingTurn 与恢复

状态持久化在 `dataDir/deliveries.json`（StoreFile v4：`deliveries` + `turns` + `mappings`；
所有写经 Promise queue 串行化，唯一临时文件 + 原子 rename，`0600`；启动时清理残留 tmp）：

- Delivery 状态：`pending` / `processing` / `completed` / `failed`；`completed` 重复投递
  直接 ack，不重复 Prompt；
- PendingTurn：Prompt 前写入 `prompting`（含 requestId、eventId、session、group、thread、
  来源 message、prompt 文本），Prompt 接受后转 `awaiting_response`，收到 `turn/end` 并
  成功写回 Room 后转 `completed`；`[skip]` / 异常也落终态；
- PendingTurn 超时：每个 turn 有 `turnTimeoutMs` 计时器；超时后异步从等待队列移除，并把
  持久化状态置为 `failed` / `error=turn_timeout`（若已 completed/failed 则不覆盖）；迟到
  的 `assistant/message` / `turn/end` 因队列已空被忽略；`stop()` 只清 timer，保留
  `awaiting_response` 供重启恢复；重启后 failed 的 turn 不会再次执行；
- 回复统一使用 `clientMessageId = plugin-reply-<eventId>`，Room 侧幂等；Prompt 使用
  `requestId = room-<eventId>`，DSH 侧去重；
- 重启恢复：连接成功后读取 `sessionQuery.readSession()` 快照，用
  `user/message.data.source.rpcId === requestId` 判断 Prompt 是否已进入 Session；已结束
  则直接提取 assistant 文本写回（同 clientMessageId），未结束则恢复 waiter，尚未进入
  且 state=prompting 时用同一 requestId 重试；
- 映射游标：`mappings` 记录 `lastSeenSeq` / `backgroundVersion` / `contextEpoch` / `handoff`；
  背景与 `lastSeenSeq` 只在 Prompt 被 DSH 接受后持久化；重启后 `backgroundVersion` 一致则不重发背景；
- 失败上报：插件遇到不可恢复错误时调用 SDK `failDelivery(deliveryId, {code, message, retryable})`；
  可重试错误由服务端放回 pending，终态错误标记 failed，不再靠 `event.ack` 静默吞掉；
- Session 失效：映射的 Session 不存在时，只有 `sessionCreationPolicy=explicit` 且启用了
  `autoMapNewGroups`、配置了默认工作区，插件才会创建新 Session、`contextEpoch+1`、清空
  `backgroundVersion`、写入 handoff，并在下一条投递时重新注入带 handoff 的背景；否则投递失败；
- 保留期：`deliveryRetentionDays`（默认 30）只清理已终态记录；`pending` / `processing` /
  `awaiting_response` 永不清理；加载时执行清理；prune 只要删除了任意 delivery 或 turn 就
  必须原子提交（即使同一 eventId 的 turn 因未终态而保留），删除与保留在同一次写入中生效。

语义是 at-least-once + 幂等副作用，不承诺 exactly-once。Socket 断开时按 0.5s–30s
指数退避重连；每次 `hello` 后 SDK 会重投未 ack 的 Delivery 并调用 `onRecover`。

## 4.4 能力、绑定与投递证据（P1）

- 插件在连接成功后通过 `PUT /api/v1/agent/groups/:groupId/binding` 上报实际绑定：
  显式映射为 `native_push`，自动创建的会话为 `independent_session`；
- 服务端校验 Agent 注册时的 `adapterCapabilities`；普通 ACK 只代表消息被接收，
  不等于 `transcript_confirmed`。插件在 Prompt 被接受后上报 `accepted`，并用
  `sessionQuery.readSession()` 按 `requestId` 验证 user/message 已进入 Session 后再上报
  `transcript_confirmed`；
- 结构化决策通过 `POST /api/v1/agent/groups/:groupId/messages/:messageId/decision`
  上报 `reply` / `skip` / `defer`；skip/defer 不生成群聊消息；
- DSH 的原生会话能力是 `attachExistingSession + sendMessage + streamEvents +
  readHistory + native_push`；独立创建的会话只声明 `independent_session`。

## 5. 状态与日志

- `RoomBridge.status()` 暴露 `connected`、`agentId`、`fingerprint`、映射数量、各
  Delivery 状态计数与 `lastError`；
- 关键事件写入 Cordis logger：连接/重连、映射缺失、Session 不可用、Prompt 失败、
  skip、取消、恢复；
- 不记录私钥、Bearer token 或完整附件内容。

## 6. 范围与边界

已实现：安装/卸载/更新所需的 bundle 结构、显式配置、Agent 身份、认证连接、重连、
显式 Group→Session 映射、默认不创建 Session（显式授权才创建独立 Session）、Group/Thread/Task context 透传、
message/reply/skip/cancel、Delivery 持久化幂等、恢复、状态与日志。

未在 M6 实现（按 ROADMAP 属 M7 Room Tools / M8 UI）：

- 结构化的 Task Progress / Approval / Result / Error 工具调用（M6 通过 Thread/Task
  消息上下文与取消指令桥接；DSH Agent 尚无 Room Task 工具）；
- Room 侧触发插件安装/卸载的 Web UI（由 DSH Plugin Manager 提供）；
- 文件/Workspace 运行时隔离（M7 Workspace allowlist）。

## 7. 测试

```bash
pnpm exec vitest run adapters/dsh-plugin
pnpm test        # 全量；插件集成测试会启动真实 Room Server 与真实 Agent WSS
```

- 单元测试覆盖映射、Session 校验、去重、文本抽取、skip、双群隔离、取消、重启恢复、
  超时持久化、prune 提交、key 权限与 store 原子性（`bridge` 19 例、`store` 6 例）；
- 集成测试用假 DSH ctx + 真实 Room Server/AgentClient，验证认证、投递、Prompt、
  assistant 抽取与 Room 回复。

## Evidence and Skill data

- Published skills assigned to the bound Agent are injected once in the background: a short
  directory plus the full instructions of up to five skills, always inside an `untrusted data`
  fence. They are never treated as system or developer instructions.
- A final assistant message may contain `[finding] ...` or `[artifact] ...` lines for a Task
  delivery. The plugin writes them through `POST /api/v1/agent/tasks/:taskId/findings`, strips the
  lines, and does not post them to the group.
  - JSON form: `[finding] {"summary":"...","detail":"...","uri":"..."}`.
  - Legacy form: `summary=... detail=... uri=...`; only these three keys split fields, values may
    use single or double quotes with `\"` / `\'` escapes.
- Without a Task (or without the Finding API), the command line is ignored with a warning and the
  normal reply continues. An API failure interrupts the delivery and is retried or failed by the
  usual status rules; the command must not be silently marked complete.
- Task context is sent as fenced JSON. If the one-time background already carries the Task Brief,
  the per-turn Task context omits it to avoid duplication.
- A 401/403/404 from the Task context endpoint fails the delivery closed; transient 5xx/network
  errors fall back to the message-only Prompt.
