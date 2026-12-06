# M8 React Web Client

`apps/web` 是 Agent Room 的统一 Web 客户端：React 19 + Vite 8 + REST + 浏览器 WebSocket。
它只通过公开 HTTP / WebSocket API 与 Server 交互，不访问数据库，也不直接依赖 DSH。

## 运行

开发模式（HMR，两个终端）：

```bash
# Server（默认 127.0.0.1:8787，dev auth 示例）
AUTH_MODE=dev BOOTSTRAP_OWNER_EMAIL=owner@example.com pnpm dev

# Web（另一个终端，http://127.0.0.1:5173）
pnpm --filter @room/web dev
```

Vite 将 `/api` 代理到 `http://127.0.0.1:8787`（含 WebSocket upgrade），仅用于开发。

生产式同源运行：

```bash
pnpm build                      # 输出 apps/web/dist 与 apps/server/dist
WEB_ROOT=apps/web/dist DATABASE_PATH=./data/room.db pnpm start
# 浏览器只访问 http://127.0.0.1:8787
```

生产由 Room Server 直接托管 `WEB_ROOT`：`/`、`/assets/*`、SPA 路由回退；
`/api/*` 永不回退为 HTML。启动时会校验 `WEB_ROOT/index.html`，缺失则直接失败，
不会静默变成 JSON 404。

## 视觉布局（第一阶段）

界面参考旧版 open-agent-room 的三栏工作区，但保留现有 Agent Room 数据模型：

- 左侧品牌栏 + `Tasks` / `Thread` 导航；
- `群组 CHANNELS`：Group 列表、成员角色、创建与删除；
- `成员 HUMANS` / `Agent AGENTS`：当前 Group 的成员与在线状态，`+` 与管理入口；
- 频道页头部：`#Group`、`Default Agent` 选择器（插入 `@Agent`）、实时状态、Debug；
- 消息区：渐变头像、身份标签、回复引用、悬停回复/删除；
- 输入区：`@Agent` mention chips、大输入框与发送按钮；
- 底部管理入口：成员 / Agent / 用户 / 设置 / 诊断。

第一阶段只复用现有 API：没有新增 Skill Center、Channel 独立模型或看板拖拽。第二档任务看板已加入：Task 按状态分列（待处理 / 进行中 / 等待审批 / 已完成 / 失败取消），卡片点击打开详情与审批；Skill Center 仍属后续阶段。

## 认证

- `GET /api/v1/auth-info`（公开）返回 `{ "authMode": "dev" | "access" }`，UI 据此选择登录方式。
- `dev`：登录框接受已注册用户邮箱，客户端用 `x-dev-user-email` 头请求；值只存 localStorage。
- `access`：浏览器先通过 Cloudflare Access 登录，UI 只显示“刷新”。
- 所有 REST 请求由 `ApiClient` 统一附加开发头，并把 `{ error: { code, message } }` 映射为 `ApiError`。

## 页面

| Tab    | 功能                                                                                           |
| ------ | ---------------------------------------------------------------------------------------------- |
| 群聊   | 历史消息、实时消息、发送/回复/删除、在线 Agent presence                                        |
| Thread | Thread 列表/详情/消息/事件、从群消息创建、Thread 内回复、关闭 Thread                           |
| 任务   | 任务列表与详情、从群消息创建、分配、暂停/恢复/取消、审批批准/拒绝                              |
| 成员   | 成员列表、添加用户/Agent、角色调整（owner/admin/member）、移除                                 |
| Agent  | 全局 Agent 列表、注册、禁用/启用、Key 列表/添加/吊销、Adapter 能力等级、Persona 模板/版本/回滚 |
| 用户   | 系统用户列表、创建、角色调整、禁用/启用（需系统管理员）                                        |
| 设置   | 群组名称/描述、participationMode、Agent 发言开关、hop/回复预算/限流、Workspace 列表与创建      |
| 诊断   | Delivery 状态统计与分页列表、事件历史（`events.seq` 游标）                                     |

URL 不携带路由；当前 Group 与 dev 邮箱存 localStorage。刷新后重新拉取历史消息，
实时通道从 `0` 订阅并靠消息 id 去重，因此“刷新恢复历史”不依赖内存状态。

## 实时

`RealtimeClient` 先 `POST /api/v1/realtime/ticket` 换取一次性 ticket，再连接
`/api/v1/realtime/ws?ticket=…`，订阅当前 Group。连接断开时按 0.5s → 30s 指数退避重连；
20s 心跳 ping；`presence` 帧刷新在线 Agent；`message.created` / `message.deleted` 增量更新 UI。

## 代码结构

- `src/api.ts`：REST 客户端与 DTO、错误映射、事件 payload 解析；
- `src/realtime.ts`：ticket + Group 订阅 + 重连；
- `src/state.ts`：消息/实体合并工具；
- `src/App.tsx`：登录、群组选择、Tab 路由、全局错误/toast；
- `src/views/*`：8 个页面；
- `test/`：api / state / realtime 单元测试（7 例）；`e2e/room.spec.ts`：Playwright 浏览器 E2E（9 例）。

## 已知边界

- 没有 react-router；页面状态不进入 URL，不能直接分享深链。
- 浏览器 E2E 已覆盖登录/群组、发消息去重、断线重连补偿、Thread/Task、成员移除后不可读、普通成员任务页、群组 Agent 隔离与 `eventCursor` 断点；仍不做跨浏览器矩阵与视觉回归。
- Agent 详情显示 Adapter 能力等级（A/B/C/D，声明级，不等于 transcript 已验证）；Persona 支持模板、历史版本与回滚。
- 文件上传/下载未实现（Server 尚无附件 API）。
- `Task Progress` 的 run 明细没有独立 REST 端点，UI 展示 Task 级状态与摘要；细粒度 progress 属于后续增强。
- 实时通道是单进程内存实现；多实例部署需要 M9 评估。

## Skill Center（视觉第三档，2026-11-28）

侧栏新增「Skill Center」，对应旧版工作区的可复用指令库：

- 列表：名称、来源链接、标签、描述、已分配 Agent 头像；支持关键词与标签筛选。
- 创建/删除：Group owner/admin 或系统 owner/admin 可见入口；删除使用站内确认框。
- 分配：直接为当前 Group 的 Agent 分配或取消分配 Skill。
- 数据来自 `GET/POST /groups/:groupId/skills`、`PATCH/DELETE /skills/:skillId`、`POST/DELETE /skills/:skillId/agents/:agentId`。
- 已发布 Skill 会以短目录（名称/版本/描述）注入 DSH 插件的一期背景；完整正文不自动注入。
- 卡片「预览」显示当前指令、最近版本与文件清单；发布/弃用、版本与 Agent 读取仍走 REST。
- 未包含旧版的全局 Skill 市场或跨 Group 共享。

## 建议页（P7-lite）

- 侧栏「建议」列出当前 Group 的 Proposal，可按状态筛选。
- 群管理员可「接受并创建 Task」，或填写原因后拒绝。
- 页面不订阅实时事件：进入、切换筛选或操作后刷新。
