# bothouse 研究报告：优点清单与 Agent 对接机制

> 研究对象：[zuiho-kai/bothouse](https://github.com/zuiho-kai/bothouse)（Go，Apache-2.0）
> 研究目的：为 AgentRoom 的下一阶段设计提供参照；**本报告只做研究，不写代码**。
> 研究时间：2026-11-30。结论基于仓库 `main` 分支源码与文档；未运行 bothouse。

## 0. 结论摘要

1. bothouse 最值得 AgentRoom 学习的不是“群聊界面”，而是**把一次触发变成一条可恢复的持久任务**：消息、任务、会话、回复在同一个事务里落库，用状态机和恢复分类处理崩溃/超时/中断。
2. 它的“对接已有 Agent”本质是**接管子进程并说该 Agent 的机器协议**：
   - Codex：官方 `codex app-server` JSON-RPC（或退化的 `codex exec`）；
   - Claude Code：`stream-json` 持久进程 + `--resume`；
   - DSH / Cursor 等：ACP（Agent Client Protocol）JSON-RPC；
   - 任意终端 TUI：tmux 注入按键 + 抓取屏幕。
3. 它**不接管**已经打开的 Codex Desktop、Claude Desktop 或 DSH 网页对话。它的会话是 bothouse 自己持有的 CLI/ACP 会话，可以按保存的 session ID 恢复，但不是“附着到用户正在用的那个原生会话”。
4. AgentRoom 的差异化仍然成立：**多人持久 Room + 通过 DSH 宿主插件把消息送进用户已有的 DSH 会话**。应学习 bothouse 的可靠性与适配器分层，而不是复制它的“每个成员都由 bothouse 启动”的模型。
5. ChatGPT 报告的方向判断基本正确（先做源码对照、不急着扩插件），但它对 bothouse 的“已有会话唤醒”描述偏强；本报告用源码证据做了校正。

---

## 1. 优点清单

### 1.1 消息与任务的可靠性

| 优点                 | 具体做法                                                                                                                                                                 | 对 AgentRoom 的价值                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| **持久任务账本**     | `dsh/collab/store.mjs` 的 `jobs` 表以 `UNIQUE(member_id, trigger_id)` 保证一个成员对一条触发消息最多只有一个任务；`session_id`、`seq_before`、`reply_id`、状态同事务写入 | 直接补上 AgentRoom 当前“server 只记 delivery、插件另记 turn”的双账本裂缝   |
| **状态机而非布尔值** | `pending → sent → done / failed / interrupted`，并能记录“发送前/发送后”边界                                                                                              | 让重试有依据：确定没送达才重发；可能已执行则只能核对                       |
| **事务内扇出**       | 消息落库与任务创建在同一 SQLite 事务；重启后不会重复扇出                                                                                                                 | AgentRoom 的 events + deliveries 已是同事务，可把同样的原则扩展到 turn/job |
| **至多一次投递**     | 注释明确 “a restart between commit and finishJob never fans it out twice”；持久化 `done` 后才算完成                                                                      | 避免 DSH 重启/插件重连导致同一条 Room 消息被执行两次                       |
| **恢复分类**         | 完成态从会话日志回放回复；输入仍在 DSH inbox 则撤回并解释；中断标记 `interrupted`；不自动重发“可能已执行”的任务                                                          | 比简单的 `failed → retry` 安全得多，尤其对会改文件的编码 Agent             |
| **幂等客户端消息**   | `clientKey` 去重；重连补发不会产生重复消息                                                                                                                               | AgentRoom 的 `eventId` 已可做同样的事，但插件侧要真正以它做幂等键          |
| **串行队列**         | 每个成员/频道一条有序队列，同一会话不并发续写                                                                                                                            | DSH 会话不适合并发 prompt；AgentRoom 需要同样的 per-session 串行化         |
| **防循环**           | 每频道 `maxRelay`（默认 6，范围 6–20）限制 Agent 互相唤起的接力次数                                                                                                      | 多 Agent 群聊必备，否则两个 Agent 会无限互回                               |
| **批次结果**         | 一个任务可先回中间报告（`--batch`），最终报告才关闭 job/workspace                                                                                                        | 长任务的产品体验：先给进展，再给终态                                       |
| **流式草稿落库**     | 流式输出先持久化草稿，最终 commit，避免崩溃后重复扇出                                                                                                                    | 对 AgentRoom 的实时 UI 与审计都有参考价值                                  |

### 1.2 会话与进程模型

| 优点                             | 具体做法                                                                                                                                                              | 说明                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **“会话属于对话，进程属于轮次”** | `docs/ARCHITECTURE.md`：原生 session ID 与历史属于对话；支持 `StrictResumeAgent` 的适配器在一轮结束、队列空、无后台任务时关闭进程，下一条消息按保存的 session ID 恢复 | 资源占用低，且不丢历史；代价是每轮有冷启动成本 |
| **严格恢复，不偷偷新建**         | `StrictResumeAgent`/`StrictResumeSession`；`StartSessionStrict` 没有具体 resume ID 就报错，绝不回退到 `--continue` 或新会话                                           | 避免“用户以为在跟原会话说话，其实开了新会话”   |
| **恢复前校验绑定**               | Claude 的 `PrepareResumed` 检查进程仍存活且 `CurrentSessionID()` 等于期望 ID；发送前再校验一次                                                                        | 防止进程被替换/会话漂移                        |
| **会话 ID 校验器**               | `SessionIDValidator` 在恢复前确认原始 transcript 存在                                                                                                                 | 失败早、错误清晰                               |
| **保留历史会话 ID**              | `AgentSessionID` + `PastAgentSessionIDs`                                                                                                                              | 支持迁移/重建后的回溯                          |
| **按成员隔离存储**               | Codex 用独立 `codex_home` + `sqlite_home`；Claude 用独立工作目录/transcript                                                                                           | 避免 bot 会话混进用户桌面会话列表              |

### 1.3 适配器架构

| 优点                        | 具体做法                                                                                                     | 对 AgentRoom 的价值                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| **薄适配层**                | DSH 插件只做频道/消息/成员/附件/cloud_web 网关，不实现 Agent 循环                                            | AgentRoom 的 DSH 插件也应保持“宿主适配器”，不要把业务塞进 DSH 进程          |
| **能力接口而非布尔开关**    | `StartSession`、`Send`、`CurrentSessionID`、`SessionIDValidator`、`StrictResumeAgent`、`Resume` 等按能力组合 | 不同 Agent 能力不同，UI 和调度应据此降级，而不是假设所有 Agent 一样         |
| **结构化协议优先**          | Codex `app-server`、ACP、Claude `stream-json` 都是机器协议；tmux 抓屏只是兜底                                | 结构化协议能拿到审批、工具事件、token/上下文；抓屏不可靠                    |
| **多后端**                  | Codex 同时支持 `exec` 与 `app_server`；按需选择“简单一次性”或“可审批交互”                                    | AgentRoom 接 Codex 时也应先做 `app-server`，`exec` 只做降级                 |
| **统一事件流**              | 适配器把结果、错误、工具调用、审批请求归一成 `core.Event`                                                    | AgentRoom 的 turn 状态机可以复用同样的归一化思路                            |
| **注册表/工厂**             | 每种 Agent 一个包，统一注册；新增 Agent 不改核心                                                             | AgentRoom 若扩到 Codex/Claude，应抽出 adapter 包，而不是在 bridge 里堆 `if` |
| **模型/认证/Provider 抽象** | Codex 支持第三方 provider、模型目录、认证文件；ACP 支持 model/mode/effort 协商                               | 长期看这是“多 Agent 产品”的护城河；短期 AgentRoom 不必全做                  |

### 1.4 团队协作与产品形态

| 优点                   | 具体做法                                                                 | 对 AgentRoom 的启示                                                 |
| ---------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| **频道/角色/成员模型** | 每个聊天频道可挂多个角色；角色有名字、人设、独立会话；成员可来自不同机器 | AgentRoom 的 Group/Agent 已是类似模型，可补“角色/人设/负责人”       |
| **Lead 分派 + 任务板** | Lead 角色拆分任务，工作区 Agent 领取；任务板展示状态                     | 适合 P2；不要替代 Room 的 @mention 直接对话                         |
| **每频道独立工作区**   | 每个频道一个 workspace，避免不同项目互相污染                             | AgentRoom 的 group 与 workspace 绑定可借鉴                          |
| **共享记忆**           | 共享 wiki/论坛 + 每轮注入相关条目；不是简单拼接全文                      | AgentRoom 若做长期记忆，应采用“检索后注入”，避免上下文爆炸          |
| **跨人协作**           | 朋友把本机 Claude/Codex 作为角色加入同一个群，@ 即用                     | 这是 bothouse 的产品亮点；AgentRoom 的“多用户 + 多 Agent”可以差异化 |
| **多聊天平台**         | Discord/飞书/QQ/Slack/Telegram/企微/微信/Web/DSH Channels                | AgentRoom 暂不需要全做；但“协议与 UI 解耦”值得保留                  |
| **分批/最终报告**      | 长任务先给中间结果，最后给 final                                         | 适合编码任务的产品化                                                |
| **附件/图片/文件**     | 频道消息支持附件，Agent 可读写工作区                                     | AgentRoom 已有附件/文件能力，可对照补齐                             |

### 1.5 运维、安全与可观测性

| 优点                    | 具体做法                                                                                             | 对 AgentRoom 的启示                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **单实例/所有者锁**     | 防止两个 bridge 同时写同一数据目录                                                                   | AgentRoom 已有 SQLite 单写锁；插件侧也应防多实例                     |
| **配置写入加锁 + 备份** | 改 `config.toml` 前备份为 `config.toml.bak-<时间>`，所有写配置路径共用文件锁，避免向导与服务互相覆盖 | AgentRoom 的 config editor 可借鉴“备份 + 单写者”                     |
| **敏感文件权限**        | `jev.json` 0600；token 不落日志                                                                      | AgentRoom 的 agent key 在 Windows 上是 `Everyone:(F)`，需要 ACL 收紧 |
| **存储隔离说明**        | Codex 文档明确“存储隔离不是 OS 权限隔离”，并给出迁移/验证/归档步骤                                   | 诚实的能力边界，避免“看似隔离、实际可读”                             |
| **用量/审计页**         | 本地成员 token 排名、按天/角色/模型拆分                                                              | AgentRoom 可做 Room/Agent 级用量与失败审计                           |
| **启动限制**            | 重启后不盲目重放；对未完成任务按恢复分类处理                                                         | 直接对应 AgentRoom 的 P0                                             |
| **健康/诊断**           | 向导返回结构化错误（`agent_not_logged_in`、`bot_not_in_guild` 等）与修复建议                         | AgentRoom 的 setup/健康检查可返回 `code` + `fix`                     |

### 1.6 工程与文档

- 单仓库多模块（`bridge/`、`dsh/collab/`、`plugins/`、`contrib/`），边界清楚。
- 文档按平台/主题拆分（`docs/platforms/*`、`docs/codex-session-isolation.md`），并明确“已知限制”。
- 安装向导先检测本机 CLI、登录状态、版本，再让用户选择 Agent 类型；错误可操作。
- 支持三种安装路径（让 Agent 装、Web 向导、CLI 命令），降低上手门槛。
- 生成式 UI（设置页 bundle）与运行时分离，构建产物随插件分发。
- Apache-2.0，便于学习；但 AgentRoom 目前没有 LICENSE 文件，**不能直接拷贝代码**，只能借鉴设计并自行实现。

---

## 2. 它如何对接 Codex 和其他 Agent

### 2.1 四种对接方式（按可靠性排序）

| 方式                      | 代表                                                        | 机制                                                    | 能力                               | 局限                                      |
| ------------------------- | ----------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------- | ----------------------------------------- |
| **官方机器协议 + 子进程** | Codex `app_server`、ACP（DSH/Cursor）、Claude `stream-json` | 启动 CLI 子进程，stdin/stdout 上跑 JSON-RPC 或流式 JSON | 流式输出、工具事件、审批、会话恢复 | 需要该 Agent 暴露协议；版本会变           |
| **一次性 CLI**            | Codex `exec`                                                | 拼参数执行，读 stdout                                   | 简单、兼容性好                     | 无交互审批；长任务/中断弱                 |
| **终端附着**              | tmux                                                        | 向已有 tmux pane 发送按键，抓取屏幕                     | 任意 TUI 都能接                    | 文本抓取、无结构化审批、易受 TUI 变化影响 |
| **私有 IPC/GUI 控制**     | Codex Mobile Bridge（不是 bothouse）                        | 连接桌面应用内部 IPC                                    | 能操作已打开的原生会话             | 未公开接口、易随上游更新失效              |

### 2.2 Codex：`app-server` 是主路径

源码：[`bridge/agent/codex/appserver_session.go`](https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/codex/appserver_session.go)、[`codex.go`](https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/codex/codex.go)

- `backend` 可选 `exec` 或 `app_server`（`codex.go:40`，`:134-141` 归一化）。
- `app_server` 启动：`codex app-server`，通过 stdin/stdout 传输 JSON-RPC（`:345-398`）。
- 握手：`initialize` → `initialized`（`:407-432`）。
- 会话：有 resume ID 时 `thread/resume`，否则 `thread/start`（`:437-468`）。
- 轮次：`turn/start`、`turn/steer`、`turn/interrupt`；接收 `execCommandApproval`、`applyPatchApproval`、`requestUserInput` 等 server→client 请求并回复。
- 隔离：`codex_home` 通过环境变量 `CODEX_HOME` 传给子进程（`:367-368`）；`docs/codex-session-isolation.md` 进一步要求独立的 `sqlite_home`，并说明这是“存储隔离，不是 OS 权限隔离”。
- 结论：bothouse **启动自己的 Codex 进程**，用 Codex 官方 App Server 协议；它不连接桌面 Codex 的 IPC。

### 2.3 Claude Code：持久 `stream-json` 进程

源码：[`bridge/agent/claudecode/session.go`](https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/claudecode/session.go)、[`input.go`](https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/claudecode/input.go)

- 启动参数包含 `--output-format stream-json --input-format stream-json`（`session.go:307-308`）。
- 恢复时追加 `--resume <sessionID>`（`:328`）；权限模式用 `--permission-mode`（`:320`）；权限询问通过 `--permission-prompt-tool stdio`（`:27`）。
- Claude 每个会话保持一个持久进程；`StrictResume` 发送前重新校验 live 进程的 session ID，绝不回退到 `--continue` 或新会话（`input.go`）。
- Hook 事件由 `cc_hooks.go` 处理，可感知工具调用/审批。
- 结论：同样是 bothouse 持有的子进程，不是 Claude Desktop 的会话。

### 2.4 ACP / DSH：通用 JSON-RPC 适配器

源码：[`bridge/agent/acp/session.go`](https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/acp/session.go)

- 传输：newline-delimited JSON-RPC 2.0 over stdio；支持 notification 与 server→client request。
- 握手：`initialize` → 可选 `authenticate` → `session/load`（或 `session/resume`）恢复已有 ID，否则 `session/new`。
- 对话：`session/prompt` 发起一轮；`session/update` 通知流式回传；权限请求由 bridge 回复。
- `strictResume` 不可变：冷启动不允许回退到 `session/new`（`:66`）。
- DSH 适配器是 ACP 的薄包装：默认 `dsh --profile acp`，使用用户 `DSH_HOME`，并未接入 DSH 网页/桌面会话（[`bridge/agent/dsh/dsh.go`](https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/dsh/dsh.go)）。
- 结论：ACP 是“任意说 ACP 的 Agent”的通用入口；DSH 在 bothouse 里是“另一个 ACP 后端”，不是宿主。

### 2.5 tmux：唯一“附着已有会话”的适配器

源码：[`bridge/agent/tmux`](https://github.com/zuiho-kai/bothouse/tree/main/bridge/agent/tmux)

- 目标：已有的 tmux session/window/pane。
- 发送：`send-keys` 写入提示词 + Enter。
- 接收：约每 200ms `capture-pane -S -`，发送前做 scrollback 快照，等待 pane 稳定与提示符匹配，取新增 scrollback，去掉 TUI 边框/ANSI/输入块。
- 支持 `window_per_session`（每个对话一个窗口）和 `init_command`（新窗口里启动 `claude` 等）。
- 不支持结构化权限审批（`RespondPermission` 明确不支持）。
- 结论：能接“已经开着的终端里跑的 Agent”，但这是**屏幕级自动化**，不是协议级会话复用；不适合作为 AgentRoom 的主路径。

### 2.6 其他适配器（本报告未逐一读源码）

目录中还存在：`antigravity`、`antigravityhook`、`copilot`、`cursor`、`devin`、`gemini`、`iflow`、`kimi`、`opencode`、`pi`、`qoder`、`reasonix`。从命名与 README 可推断它们分别对接对应 CLI/ACP；其中 Cursor 走 ACP（`acp` 适配器注释提到 Cursor 的流式错误处理）。  
**待核验**：这些适配器各自是“spawn + 协议”还是“spawn + 一次性 CLI”，以及审批/中断能力；在把它们写进对比表前应逐个读源码。

---

## 3. 与 ChatGPT 报告的对照

### 3.1 报告说对的部分

- bothouse 是“多 Agent 群聊/团队协作”方向最接近的项目之一，且确实有 DSH 插件集成。
- “目前没有一个成熟项目同时满足多人持久 Room + 多种 Agent 软件 + 所有软件复用同一原生会话”这一判断，与本次源码研究一致。
- “先做源码对照，不要继续扩插件数量”是合理的下一步。

### 3.2 需要校正/降级的部分

| 报告说法                                  | 源码事实                                                                                         | 结论                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| bothouse 支持“已有会话唤醒”               | 它恢复的是自己持久化的 CLI/ACP session ID；DSH 成员是 `dsh --profile acp`，不在 DSH 网页会话列表 | 是“会话恢复”，不是“附着到正在运行的原生会话”  |
| DSH 插件集成 = 接管 DSH 对话              | `dsh/collab/README.md` 明确“插件只是适配层”；频道/成员由 bothouse 管理，消息在 `collab.sqlite3`  | 是一个独立 Channels UI，不是 DSH 原生聊天注入 |
| 表格“原应用会话同步：未证明完整同步”      | 与源码一致                                                                                       | 应保留这个谨慎结论，不要升级为“已支持”        |
| Codex Mobile Bridge 的能力可类比 bothouse | bothouse 不使用桌面 Codex 的私有 IPC；它启动 `codex app-server`                                  | 两者机制不同，不能混为一谈                    |

### 3.3 AgentRoom 的真正差异点

AgentRoom 已经有 bothouse 没有的东西：**DSH 宿主插件通过 `sessionController` 把 Room 消息送进用户当前打开的 DSH 会话**，并用 `room-<eventId>` 做幂等请求。  
这条路径的产品含义是：

- 不要求用户为每个 Agent 再开一个隐藏会话；
- 不复制会话历史；
- 多用户共享同一个 Room；
- DSH 里的审批、工具、上下文仍然属于用户自己的会话。

这正是 ChatGPT 报告所说“三个条件同时满足”的潜在差异化；难点不在“再写一个 adapter”，而在**投递可靠性 + 失败可见性 + 会话映射治理**。

---

## 4. 对 AgentRoom 的建议

### P0：先把“已投递”变成“可恢复的任务”

1. **统一账本**：把 server 的 `agent_deliveries` 与插件 `deliveries.json` 合成一个带状态机的 turn/job 账本，至少包含：
   - `queued / dispatched / accepted / running / completed / failed / interrupted`
   - `request_id`（`room-<eventId>`）、`session_id`、`seq_before`、`reply_id`、`error_code`、`attempt`
   - 唯一键 `(agent_id, event_id)`，同事务写入。
2. **区分“确定未送达”和“可能已执行”**：
   - 连接失败/映射失败/会话不存在 → 可重试；
   - 已调用 `sessionController.prompt` 后超时 → 不自动重发，转为 `needs_reconcile`，按 `requestId` 查会话历史/用户确认。
3. **修掉 ack 语义**：插件只有在确认 DSH 接受 prompt 后才 ack；最终失败/超时要能回传 `event.fail`（或等价状态），不能只写本地 JSON。
4. **失效映射自动清理**：`session not found` / `cwd` 错误时删除或标记 mapping，下一轮允许重新创建；不要永久卡死。
5. **UI 可见**：Room 消息上显示“已送达/执行中/失败/需处理”，并提供重试/查看错误。

### P1：适配器分层与协议

1. 抽出 `AgentAdapter` 能力接口：`canAttachExistingSession`、`canResume`、`supportsApproval`、`supportsInterrupt`、`deliverySemantics`。
2. DSH 插件保持“宿主适配器”；Codex 插件复用同一套 turn/job 协议，避免两套状态机漂移。
3. 引入 per-session 串行队列与 `maxRelay` 防循环。
4. 若接 Codex：优先 `codex app-server`（有审批/中断），`codex exec` 仅降级；不要接桌面 IPC。

### P2：团队协作能力

- 频道/角色/负责人（lead）、每群 workspace、任务板、分批报告，可以按需做；
- 共享记忆应“检索后注入”，不要把所有历史拼进 prompt；
- 多平台聊天适配不是当前优先级。

### 不要照搬

- **不要**让 AgentRoom 为每个成员启动隐藏 ACP 会话（会丢掉“复用用户原生 DSH 会话”的差异化）；
- **不要**把 per-turn 进程关闭作为默认（DSH 会话是宿主管理的，不能照搬 CLI 生命周期）；
- **不要**用 tmux 抓屏作为主集成方式；
- **不要**直接拷贝 Apache-2.0 代码（AgentRoom 目前无 LICENSE，需先做许可证与归属决策）。

---

## 5. 风险与边界

- bothouse 的 Codex/Claude 适配器深度很大（usage、compaction、model catalog、provider、hooks、approval），短期不可能全部复刻；AgentRoom 应只做“支撑 Room 语义”的最小集。
- ACP/Codex App Server 都是会演进的协议；需要版本探测与降级。
- tmux 方案对 TUI 变化、颜色/宽字符、权限提示都脆弱，不适合作为产品主路径。
- bothouse 的“团队模式/工作区池”是另一套产品逻辑，直接引入会与 AgentRoom 的 Room 模型冲突。
- 许可证：bothouse 为 Apache-2.0；借鉴设计无碍，复制代码需保留 NOTICE/许可证并确认 AgentRoom 的分发方式。

---

## 6. 证据索引

- 架构与会话模型：<https://github.com/zuiho-kai/bothouse/blob/main/docs/ARCHITECTURE.md>
- DSH 插件边界：<https://github.com/zuiho-kai/bothouse/blob/main/dsh/collab/README.md>
- 任务账本：<https://github.com/zuiho-kai/bothouse/blob/main/dsh/collab/store.mjs>
- Codex App Server：<https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/codex/appserver_session.go>
- Codex 会话隔离：<https://github.com/zuiho-kai/bothouse/blob/main/docs/codex-session-isolation.md>
- Claude Code：<https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/claudecode/session.go>
- ACP：<https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/acp/session.go>
- DSH adapters：<https://github.com/zuiho-kai/bothouse/blob/main/bridge/agent/dsh/dsh.go>
- tmux：<https://github.com/zuiho-kai/bothouse/tree/main/bridge/agent/tmux>
- 平台接入：<https://github.com/zuiho-kai/bothouse/blob/main/docs/connect-discord-feishu.md>

## 7. 待核验清单

1. `gemini`、`cursor`、`copilot`、`qoder`、`kimi`、`iflow`、`devin`、`opencode`、`antigravity`、`pi`、`reasonix` 各自的实际传输方式与审批能力。
2. Codex `app-server` 的审批请求映射到聊天消息的完整链路（哪些请求需要用户点按钮、超时如何处理）。
3. Claude Code 的 hook 与权限提示在群聊里的展示方式。
4. bothouse 的 `cloud_web` 协议是否可复用于 AgentRoom 的多前端。
5. 其“共享记忆/论坛”的检索与注入策略是否适合 AgentRoom 的群组上下文。

---

## 8. 本次研究的状态

- **未改任何代码**；仅新增本报告（以及此前 `docs/AUDIT_2026-11-30.md` 缺陷审计）。
- 报告结论用于下一步设计决策；是否落地 P0/P1 由用户确认。
- 相关源码副本仅存放在 `.runtime/research/`（已 gitignore），不进入仓库。

---

## 9. 待讨论：非 DSH Agent 接入与 AgentRoom 的开发方向

> 记录用户 2026-11-30 的判断：**当前“DSH 宿主插件 + sessionController”的模式，对 DSH 很顺，但接入除 DSH 外的几个常用 Agent 应用不太方便。先记录，不写代码，后续再讨论方向。**

### 9.1 为什么现在不方便

1. **DSH 路径依赖一个别的 Agent 没有的宿主能力**  
   DSH 插件能拿到 `sessionController`，直接向用户**已经打开的 DSH 会话**投递 prompt；Claude Code、Codex、Gemini、Cursor 等没有等价的“向任意现有会话注入一条用户消息”的稳定宿主 API。
2. **会话与上下文的归属不同**  
   bothouse 的结论同样适用于这里：上下文在 Agent 自己的会话存储里，不能靠复制 Room 历史来“重建”原生会话；恢复失败就必须失败，不能假装成功。
3. **协议碎片化**  
   Codex 是 App Server JSON-RPC，Claude Code 是 stream-json + `--resume`，ACP Agent 是 `session/load`/`session/prompt`，终端 Agent 只能 tmux 抓屏。没有一种协议能覆盖全部。
4. **每个 Agent 一套插件会重复且漂移**  
   如果 DSH、Codex、Claude 各写一套“投递 + turn 状态 + 重试 + 审批 + 附件”，三套语义很快会不一致；当前已经存在 DSH 插件与 Codex 插件两份实现的苗头。
5. **审批/中断/附件/流式输出的产品语义不同**  
   Room 需要统一的“执行中/待审批/已中断/失败”视图；不同 Agent 的能力层级不同，不能假设都支持。

### 9.2 可讨论的方向（尚未选择）

| 方向                           | 做法                                                                                                                                                                             | 优点                                                          | 代价/风险                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| **A. 能力分层的 Adapter 核心** | 定义 `attach existing session` / `resume session` / `spawn session` 三种能力；DSH 走 attach，Codex/Claude 走 resume，ACP 走 resume/spawn，tmux 只做 fallback；统一 job/turn 协议 | 保留 DSH 差异化，其他 Agent 按能力降级；避免 per-agent 状态机 | 需要先设计协议与 SDK；各适配器深度工作量大                     |
| **B. ACP 优先**                | 非 DSH Agent 尽量通过 ACP 接入（`dsh --profile acp`、Cursor 等）                                                                                                                 | 协议统一、实现相对少                                          | 丢失“用户已打开的 GUI 会话”；上下文是新的 ACP 会话，不是原会话 |
| **C. 每 Agent 原生桥**         | Codex `app-server`、Claude `stream-json`、其他各自原生协议，各写插件/桥                                                                                                          | 能力最完整（审批、工具事件、恢复）                            | 维护成本最高；与 bothouse 的深适配器正面竞争                   |
| **D. 终端附着**                | tmux/终端抓屏接任意 TUI                                                                                                                                                          | 覆盖广、上手快                                                | 脆弱、无结构化审批、不适合作为主路径                           |
| **E. 混合（倾向讨论）**        | DSH 保持原生 attach；其他 Agent 通过统一 Adapter 层接 resume/spawn；tmux 仅兜底；Room 只统一“任务/投递/展示”，不统一“会话所有权”                                                 | 兼顾差异化与覆盖面；不会假装接管原生 GUI                      | 需要明确每个 Agent 的能力矩阵与降级 UI                         |

### 9.3 后续讨论必须先回答的问题

1. **优先级**：先接 Codex，还是 Claude Code，还是 Gemini/Cursor？哪个是真实用户最常用的？
2. **是否必须复用“已经打开的会话”**？如果允许“为 Room 新开一个专用会话”，接入难度会大幅下降，但产品定位会变。
3. **审批与中断**是否是第一版必须？如果没有，Codex 的 `exec` 降级是否可接受？
4. **Windows 优先还是 Linux/服务器优先**？插件打包、路径、进程管理差异很大。
5. **许可证/分发**：是否允许引入 Apache-2.0/MIT 代码，还是只借鉴设计？
6. **AgentRoom 的核心卖点**到底是“多人 Room + 原生 DSH 会话复用”，还是“统一接入所有 Agent 的群聊”？两者的架构取舍不同。

### 9.4 当前结论（仅记录，不作为实施决定）

- 不立即改代码，不立即新增适配器。
- 下一步应先做**能力矩阵 + 接入优先级**，再决定是 A/B/C/E 中的哪条；不要在没定方向前继续扩插件数量。
- 本节的讨论输入来自 bothouse 的源码研究（见第 2 节）与 AgentRoom 当前 DSH 插件的实际边界。

---

## 10. 变更记录

- 2026-11-30：新增本报告；记录 bothouse 优点、Codex/Claude/ACP/tmux 对接机制、与 ChatGPT 报告的校正、AgentRoom 建议；追加“非 DSH Agent 接入”待讨论章节。未改代码。
