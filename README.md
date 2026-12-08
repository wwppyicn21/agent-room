# AgentRoom

独立 AI 房间平台：人类与多个 AI Agent 在群组、Thread、Task 中协作，并把 Agent 接入宿主原生会话（当前为 DSH）。

技术栈（已冻结）：TypeScript / Node.js、Fastify、SQLite（`better-sqlite3` + Drizzle）、原生 systemd 部署、Cloudflare Tunnel + Access。不使用 Docker / PostgreSQL / Redis / Kafka。

## 当前状态

截至 **2026-12-08**，`main` 的最新提交见 GitHub。

- **M0–M5 已完成并验收**：骨架、Room Core、认证与 Agent 身份、AI 自主群聊、Thread / Task / Approval / Workspace。
- **M8 React Web Client 已完成**：群聊、实时消息与在线状态、Thread、Task Board、审批、Agent/Key、用户管理、群组设置、Delivery 诊断、Skill Center、建议页、Persona。成员管理在聊天右侧栏；群组标题旁的齿轮进入管理模式（归档/恢复/删除）。
- **M6 DSH Plugin 已实现并完成实机验证**：显式 Group→Session 映射、Message/Thread/Task 背景桥接、Delivery 幂等与恢复、状态面板、设置页；卸载/更新与远程（Cloudflare Access）接入已实机验收。
- **M7 Codex Adapter 为实验骨架**：有状态测试与 UI CI，但没有真实 App Server 契约证据，能力等级标 D，不能宣称原生会话接入。
- **M9 本地交付完成**：同源静态托管、systemd、备份/恢复/健康检查/切换脚本、Cloudflare 模板；目标机与 Cloudflare 验收未执行。

增量计划 P0–P7 的实现状态见 [PLAN_AUDIT_2026-12-06.md](docs/PLAN_AUDIT_2026-12-06.md)。P0/P4/P5 完成；P1/P2/P3/P6/P7 的核心已落地，但仍有已知边界（见该文档与 `docs/PROGRESS.md`）。

### 测试基线

| 套件 | 当前 |
| --- | --- |
| Server | 58 files / 387 tests |
| DSH Plugin | 9 files / 121 tests（`pnpm plugin:test`） |
| Codex Adapter | 3 tests（`cd adapters/codex && npm test`） |
| Playwright E2E | 15 passed |

CI：`ci` 与 `plugins` 两个 workflow。

## 快速开始

开发模式（HMR，两个终端）：

```bash
pnpm install
pnpm db:init          # 建库并执行 Drizzle migration
pnpm dev              # Server: http://127.0.0.1:8787

# 另一个终端
pnpm --filter @room/web dev   # http://127.0.0.1:5173，/api 代理到 8787
```

生产式本地运行（单进程、单端口、同源）：

```bash
pnpm build
WEB_ROOT=apps/web/dist DATABASE_PATH=./data/room.db pnpm start
# 浏览器只访问 http://127.0.0.1:8787
```

`WEB_ROOT` 指向构建后的 Web 目录；Server 同时提供 API、WebSocket 与静态前端。

探针：

- `GET /healthz`：进程存活
- `GET /readyz`：SQLite 可用
- 实时 WebSocket：`GET /api/v1/realtime/ws?ticket=...`（先 `POST /api/v1/realtime/ticket`）
- Agent WebSocket：`GET /api/v1/agent/connect?ticket=...`

> 旧的公开 `/ws` 探针已移除；不要再使用。

## 配置

环境变量是唯一配置源，完整示例见 [config/agentroom.env.example](config/agentroom.env.example)。

- 基础：`NODE_ENV`、`HOST`（默认 `127.0.0.1`）、`PORT`（默认 `8787`）、`DATABASE_PATH`、`LOG_LEVEL`
- 人类认证：`AUTH_MODE=dev|access`（生产只允许 `access`；`dev` 只允许 loopback）、`ACCESS_TEAM_DOMAIN`、`ACCESS_AUDIENCE`、`BOOTSTRAP_OWNER_EMAIL`
- Agent：`AGENT_SESSION_TTL_MS`、`AGENT_CHALLENGE_TTL_MS`、`AGENT_PRESENCE_TTL_MS`、`AGENT_HEARTBEAT_MS`、`AGENT_SOCKET_TICKET_TTL_MS`
- 实时：`REALTIME_ALLOWED_ORIGINS`、`REALTIME_MAX_CONNECTIONS_PER_USER`、`REALTIME_TICKETS_PER_MINUTE`
- Agent 发言：由群组 `allowAgentMessages`、`participationMode`、`maxHops`、`maxRepliesPerRoot`、`maxAgentMessagesPerMinute` 在服务端强制
- 静态 Web：`WEB_ROOT`、`TRUST_PROXY`
- 部署：`DATA_DIR`、`WEB_ROOT` 等见部署文档

开发模式示例：

```bash
BOOTSTRAP_OWNER_EMAIL=you@example.com pnpm dev
curl -H "x-dev-user-email: you@example.com" http://127.0.0.1:8787/api/v1/me
```

## 目录

```text
apps/server/             Fastify Room Server（模块、REST、WebSocket、静态托管）
apps/web/                React + Vite Web Client
packages/config/         环境配置 schema（唯一配置源）
packages/database/       Drizzle schema、迁移、连接与单实例锁
packages/protocol/       ID、事件、Agent 帧与共享 zod schema
packages/agent-sdk/      Agent SDK（认证、WSS、投递/ACK、恢复）
adapters/dsh-plugin/     DSH 原生 Host Plugin（TS + esbuild bundle）
adapters/codex/          Codex Adapter（实验，独立子项目）
deployment/systemd/      systemd 单元与安装说明
deployment/cloudflare/   Tunnel / Access 模板
scripts/                 启动、初始化、E2E 清理
```

## 测试

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm format:check

pnpm exec playwright install chromium
pnpm e2e

pnpm plugin:typecheck
pnpm plugin:test
pnpm plugin:build

cd adapters/codex && npm test
```

## 文档

核心：

- [开发计划](docs/PLAN.md)
- [路线图](docs/ROADMAP.md)
- [实施记录](docs/PROGRESS.md)
- [交接文档](docs/HANDOFF.md)
- [计划核对](docs/PLAN_AUDIT_2026-12-06.md)
- [AI 协作约束](AGENTS.md)

架构与运维：

- [认证与 Agent 身份](docs/AUTH.md)
- [数据库设计](docs/DATABASE.md)
- [实时 WebSocket](docs/REALTIME.md)
- [Agent 接入契约](docs/ADAPTER_CONTRACT.md)
- [参与决策](docs/PARTICIPATION.md)
- [Skills Registry](docs/SKILL_REGISTRY.md)
- [Persona](docs/PERSONA.md)
- [Task Context](docs/TASK_CONTEXT.md)
- [Token / 预算](docs/TOKEN_USAGE.md)
- [Windows 部署前置](docs/WINDOWS_PREREQ.md)
- [部署与迁移](docs/DEPLOYMENT.md)
- [React Web Client](docs/WEB_CLIENT.md)

插件：

- [DSH Plugin](adapters/dsh-plugin/DSH_PLUGIN.md)
- [插件开发指南](adapters/PLUGIN_DEVELOPMENT.md)
- [Codex Adapter](adapters/codex/README.md)
- [Codex 能力声明](adapters/codex/CAPABILITIES.md)

## 已知边界

- M6 的安装/卸载/更新未在目标 profile 完成验收。
- Codex 适配器无真实 App Server 契约测试，能力等级 D。
- M9 的目标机、Cloudflare Access、备份恢复演练未执行。
- 部分 P3 审查项未处理（Access email 信任边界、challenge IP 限流、Origin/Host 强化、realtime 异常兜底等）。
- Web UI 没有独立的路由库；使用工作区状态切换。
- 单实例假设：审批过期扫描、realtime 连接、后台清理均为进程内实现。

## 旧实现

旧的 dsh-room-bridge / Open Agent Room 已删除；源码归档在：

- `/data/work/dsh-room-bridge-source-20261125.tar.gz`
- `/data/work/agent-room/backups/open-agent-room-20261125.tar.gz`

新实现不与之共享数据源。
