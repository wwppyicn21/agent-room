# AgentRoom 交接文档

最后更新：2026-12-07  
当前 `main`：`dbadd7c fix: address the fifth review across delivery, turn attribution and hardening`  
适用对象：接手 AgentRoom 服务端、Web 与 DSH 插件的下一位开发者/AI。

> 当前会话历史已经非常长。这份文档只保留继续工作必需的事实；细节以仓库中的代码、迁移和文档为准，不要依赖聊天记录。

---

## 1. 一分钟摘要

AgentRoom 是一个独立的“人类 + 多个 AI Agent”协作房间：

- Server：Fastify + SQLite，负责 Group / Thread / Task / Approval / Skill / Persona / Delivery / Realtime。
- Web：React + Vite，同源静态托管。
- Agent 接入：Ed25519 challenge-response + WebSocket，当前有 DSH Plugin 与实验性 Codex Adapter。
- 部署：systemd + Cloudflare Tunnel/Access 模板；单实例运行。

**已完成并验收**：M0–M5、M6（2026-12-08 实机完成安装/卸载/更新验收，证据见 `docs/PROGRESS.md`）、M8。  
**已实现但未完成最终验收**：M9（目标机/Cloudflare 未执行）。  
**实验状态**：M7 Codex Adapter，能力等级 D，不能宣称原生会话接入。

最新第五轮审查的 P1 与全部 P2 已修复并推送；剩余 P3 为排期项。

---

## 2. 当前运行环境（开发机）

| 项               | 值                                                                 |
| ---------------- | ------------------------------------------------------------------ |
| 仓库             | `/data/work/agent-room`                                            |
| DSH 版本         | `0.2.2-rc.5`                                                       |
| DSH 安装         | `/opt/dsh/node_modules/@deepseek-ai/dsh`                           |
| DSH profile      | `/data/dsh/profiles/web`                                           |
| DSH Web          | `http://127.0.0.1:3080`（需认证）                                  |
| DSH 代理         | `http://127.0.0.1:3081`（注入 cookie，Playwright 用）              |
| Room live server | `http://127.0.0.1:8787`                                            |
| live DB          | `/data/work/agent-room/data/room.db`（持久化，daily backup 见下）  |
| live Web root    | `/data/work/agent-room/apps/web/dist`                              |
| 认证             | `AUTH_MODE=dev`，`BOOTSTRAP_OWNER_EMAIL=owner@example.com`         |
| 测试 Agent       | `agt_f2af2373fd404a7e941138d48c40ae1a`（`dsh-live`）               |
| 插件数据         | `/data/dsh/agent-room/`（`agent-key.pem` 0600、`deliveries.json`） |
| 插件状态         | `@room/dsh-plugin` 已安装、enabled、online                         |
| 插件设置入口     | DSH 侧边栏 **Plugins → Agent Room → 详情页**                       |

live DB 每日 04:20 备份到 `backups/room/`（保留 14 天，`agent-room-backup.timer`）。

live server 已由 systemd 托管（`agent-room.service`，`EnvironmentFile=/etc/agent-room.env`，开机自启、崩溃自动重启），
不再依赖某个 Agent 会话的作业进程。日常用 `systemctl {status,restart} agent-room`；前台命令仅用于临时调试：

live server 启动命令（开发/验收用）：

```bash
cd /data/work/agent-room
AUTH_MODE=dev \
HOST=127.0.0.1 PORT=8787 \
DATABASE_PATH=/data/work/agent-room/data/room.db \
BOOTSTRAP_OWNER_EMAIL=owner@example.com \
WEB_ROOT=/data/work/agent-room/apps/web/dist \
node apps/server/dist/main.js
```

注意：

- `pnpm e2e` 会先停掉占用 8787 的进程，跑完不会自动恢复；跑完需要重新启动 live server。
- 8787 的数据库和 `/tmp` 内容是一次性测试数据，不要当生产数据。

---

## 3. 仓库地图

```text
apps/server/            Fastify API、WebSocket、静态托管、后台定时器
  src/modules/          users, groups, agents, agentAuth, agentCommands,
                        agentHub, messages, participation, threads, tasks,
                        approvals, proposals, skills, workspaces, events,
                        realtime, groupContext, taskContext, taskBackground,
                        adapterContract, usage, metrics, audit, keys, errors
  src/routes/           http, room, agent, realtime
  test/                 58 个测试文件

apps/web/               React 19 + Vite 8
  src/api.ts            ApiClient（全部 REST）
  src/realtime.ts       群组实时订阅
  src/views/            Chat/Threads/Tasks/Members/Agents/Users/Settings/
                        Diagnostics/Skills/Proposals
  test/                 API/状态/实时单元测试
  e2e/                  Playwright 15 条

packages/config/        环境变量 schema（唯一配置源）
packages/database/      Drizzle schema、迁移、单实例锁、启动前 repair
packages/protocol/      ID、事件、Agent 帧、共享 zod schema
packages/agent-sdk/     Agent 认证、WSS、投递/ACK、恢复、决策、usage
adapters/dsh-plugin/    DSH Host + Client Plugin（独立子项目）
adapters/codex/         Codex Adapter（实验，独立 npm 子项目）
deployment/             systemd、backup/restore/healthcheck/switch-release
scripts/                E2E 数据库清理等
```

### 数据模型要点

- 群组成员是多态表：`group_members(member_type user|agent, member_id)`，没有单列外键。
- Agent 身份：`agents` + `agent_keys`（Ed25519）；`agent_sessions` 存 session token 的 sha256。
- 投递：`events` 是事实流，`agent_deliveries` 是 durable inbox；状态 `pending → delivered → acked`，失败为 `failed`，支持租约重投与 retry。
- 任务：`tasks` 状态由服务端状态机校验；`task_runs` 记录执行；审批 `approvals`；结果/摘要回流父群。
- 能力契约：`agents.adapter_capabilities`、`agent_bindings`、`agent_decisions`；Delivery 证据独立于 ACK。
- Skill：`skills`（草稿/发布/弃用）、`skill_versions`（不可变快照）、`skill_files`、`agent_skills`。
- Persona：`agents.persona` + `persona_versions`。
- Context：`task_briefs`、`task_findings`；`agent_usage` 记录 token。

不要在没读 schema 的情况下手写复杂 SQL；优先复用模块函数。

---

## 4. 不可破坏的约束

来自 `AGENTS.md` 与审查结论：

1. 单进程写 SQLite；不要引入 PostgreSQL/Redis/Kafka/Docker/微服务。
2. 端口只从配置读，默认 `127.0.0.1:8787`。
3. 用户 API 必须在应用层认证授权；不能只靠 Cloudflare Access。
4. Agent 只能通过 Cordis 注入的 Session 服务访问 DSH 会话；不做文件级 hack、不修改 DSH Core。
5. 显式 `sessionId` 优先；标题查找必须精确，多候选拒绝；不得冒充原生会话。
6. Room Delivery 幂等 ID 使用 `room-<messageId>`；不能把 ACK 当 Reply，也不能把 ACK 当 `transcript_confirmed`。
7. 不提交私钥/Token/密码/Cloudflare 凭据；私钥目录 0700、文件 0600。
8. 不在没有授权时 commit/push；每轮先测试，再宣称完成。
9. 不删除历史迁移或伪造历史数据；迁移只向前修。
10. 未经同意不重启 DSH Web；插件重载用 `plugin_manager` 的 enable/disable。

---

## 5. 最近几轮审查改了什么（必须知道的点）

### 第五轮（当前基线 `dbadd7c`）

- **DSH turn 归属**：真实 DSH 的 `user/message` 没有 `data.turn`。bridge 现在按 `turn/start` 记录最近 turn，按 `rpcId` 关联；恢复时按 `seq` 向前找 `turn/start`。不会再丢 turn 或把人工回复回帖到 Room。
- **WS 安全**：全局 `maxPayload` 256 KiB；未认证 legacy `/ws` 已删除（不要恢复）。
- **Store**：JSON 损坏时隔离为 `.corrupt-<ts>` 并继续启动；显式 config 映射优先于 store 旧映射。
- **公钥**：插件不再改 profile patch；公钥走 `/agent-room/api/state`，详情页展示。
- **Codex**：in-flight delivery 不被重连重投误杀；Windows 私钥 ACL 收紧。
- **SDK**：畸形帧容错、无 `onTaskCancel` 也 ack、hello/pong 超时。
- **P3**：`rejectProposal` 事务 + active 校验；静态文件 realpath 防 symlink 逃逸。

### 第四轮（`6b5cff1`）

- 迁移 `0019`/`0021`/`0022` 的顺序与 snapshot 修正：`0022` 在任何 DDL 前执行；启动前 repair 修正时间戳/哈希。
- Finding 命令幂等键 + 终态检查 + 冲突 409；无 Task 的 Finding 命令告警后忽略。

### 第三轮（`2a8b27d`）

- Skill 版本 `metadata_known`：历史版本不得用当前名称/标签填充。
- TaskContext tokenUsage 统一为对象；Finding 幂等；背景预算；0021 snapshot。

更早的 P0–P7 增量见 `docs/PROGRESS.md` 与 `docs/PLAN_AUDIT_2026-12-06.md`。

---

## 6. 常用命令

```bash
pnpm install
pnpm db:init
pnpm dev
pnpm build
pnpm start

pnpm lint
pnpm typecheck
pnpm test
pnpm format:check

pnpm e2e:install
pnpm e2e            # 会停 8787，跑完重启 live server

pnpm plugin:typecheck
pnpm plugin:test
pnpm plugin:build

cd adapters/codex && npm test
```

### 插件构建与部署

```bash
pnpm plugin:build
cp --remove-destination adapters/dsh-plugin/lib/index.js \
  /data/dsh/profiles/web/node_modules/@room/dsh-plugin/lib/index.js
cp --remove-destination adapters/dsh-plugin/client.js \
  /data/dsh/profiles/web/node_modules/@room/dsh-plugin/client.js
```

然后在 DSH 的插件详情页关闭再打开一次，或：

```text
plugin_manager set_plugin include:agent-room false
plugin_manager set_plugin include:agent-room true
```

> profile 中的文件与源目录可能是硬链接。使用 `cp --remove-destination`，不要用 `cat >` 覆盖同 inode 文件。

### 插件配置

运行设置保存在插件自己的数据目录：`/data/dsh/profiles/web/agent-room/config.yml`。
首次启动由插件创建，**之后由插件详情页的设置区经 `POST /agent-room/api/config` 写入**
（不写 DSH patch、不需要手工编辑；手工编辑仍会被热加载）。同一目录下：

- `token.json`：Cloudflare Access 服务令牌，键固定 `CF-Access-Client-Id` /
  `CF-Access-Client-Secret`；公网 `roomBaseUrl` 缺少该文件时插件报告错误并停止连接，
  本机地址不需要；
- `agent-key.pem`、`deliveries.json`、`last-errors.log`。

DSH 的 `cordis.patch.yml` **不再包含 `- id: agent-room` 段**（bundle 默认启用）；
插件不读取也不写入 profile patch。数据目录固定 `$DSH_PROFILE_DIR/agent-room`，
本机为 `/data/dsh/profiles/web/agent-room/`；Host 未导出 `DSH_PROFILE_DIR` 时插件从
安装位置反推 profile，没有其它兜底。目录不存在时插件启动即创建（0700）并初始化
`config.yml`/`agent-key.pem`。迁移目录后必须把 `config.yml` 的 `agentKeyPath` 留空，
否则会继续使用旧目录的私钥。
设置页的 Access 卡片通过 `POST /agent-room/api/token` 写入 `token.json`（固定键
`CF-Access-Client-Id` / `CF-Access-Client-Secret`），保存后立即重连。

当前实测：`roomBaseUrl: http://127.0.0.1:8787`、`autoMapNewGroups: true`、
`defaultWorkspaceId: 14a4531e-...`、`groups` 以运行时 store 的自动映射为主。

插件默认 `sessionCreationPolicy=never`；只有显式配置/授权才会创建 Session。UI 中“自动创建”开关只控制 autoMap，仍受 policy 约束。

---

## 7. 测试与 CI

| 套件           | 数量                 |
| -------------- | -------------------- |
| Server         | 58 files / 385 tests |
| DSH Plugin     | 9 files / 117 tests  |
| Codex Adapter  | 3 tests              |
| Playwright E2E | 15 passed            |

CI：

- `.github/workflows/ci.yml`：install → lint → typecheck → test → build → native SQLite → Playwright。
- `.github/workflows/plugins.yml`：dsh-plugin typecheck/test/build + codex adapter test。

最近成功运行：`ci 47801240784`、`plugins 47801240821`（均对应 `dbadd7c`）。

---

## 8. 已知问题与建议优先级

### 必须先知道

1. **M9 目标机/Cloudflare 未执行**（M6 已于 2026-12-08 实机验收）。
2. **Codex 未验证**：没有真实 App Server 契约测试，只能标 D；不要升级能力等级或宣称 native_push。
3. **Profile 中的旧 `publicKey` 仍存在**：插件不再写，但不会自动删除。
4. **单实例假设**：审批过期扫描、realtime 连接、后台清理都在进程内。
5. **Web 无路由器**：视图靠状态切换，刷新会回到默认视图。
6. **映射到已归档 DSH Session 的群会明确失败**：Delivery 记为 `acked` + `evidence=failed`，`lastError` 说明原因；需要在 DSH 里 unarchive 该 Session 或把群重绑到活跃 Session。未归档前的消息不会进入 Session。

### 剩余 P3（第五轮报告未处理项）

- Access email 信任边界（`Cf-Access-Authenticated-User-Email`）。
- Challenge IP 限流。
- Origin/Host 强化、static 资源范围外的 symlink/编码边界。
- realtime 发送异常兜底（部分已修，需复核）。
- enable/disable 对称性。
- 任务终态与 archived 的交互、cancel 守卫、expireApproval 僵尸、rejectProposal active 校验（部分已修）。
- 群删除孤儿、重复 thread、binding 事务/事件。
- `intParam` 边界、用户消息 root 丢弃的展示。
- 部分查询 N+1、ticket 浪费、lower() ASCII 限制。
- SDK 构建产物/发布流程尚未定义。
- React 缺少独立 E2E 之外的可访问性检查。

建议顺序：先做 M9 目标机演练；再按上表逐项清理 P3；Codex 仅在拿到真实契约测试后推进。

---

## 9. 交接检查清单

接手后先确认：

- [ ] `git status` 干净，`git log -1` 为预期基线。
- [ ] `curl http://127.0.0.1:8787/healthz` 与 `/readyz` 正常。
- [ ] `curl -H 'x-dev-user-email: owner@example.com' http://127.0.0.1:8787/api/v1/me` 正常。
- [ ] DSH 插件详情页显示 Running，Agent `dsh-live` online。
- [ ] `pnpm test` / `pnpm plugin:test` 数量与上表一致。
- [ ] 不把 `/tmp` 数据库当生产数据。
- [ ] 改代码前先读对应模块与最近审查文档。

关键文档：

- `AGENTS.md`
- `docs/PLAN.md` / `docs/ROADMAP.md` / `docs/PROGRESS.md`
- `docs/PLAN_AUDIT_2026-12-06.md`
- `docs/AUTH.md` / `docs/DATABASE.md` / `docs/REALTIME.md`
- `docs/ADAPTER_CONTRACT.md` / `docs/PARTICIPATION.md`
- `docs/SKILL_REGISTRY.md` / `docs/PERSONA.md` / `docs/TASK_CONTEXT.md` / `docs/TOKEN_USAGE.md`
- `adapters/dsh-plugin/DSH_PLUGIN.md`
- `adapters/PLUGIN_DEVELOPMENT.md`
- `adapters/codex/CAPABILITIES.md`

---

## 10. 备忘

- 旧实现已归档：`/data/work/dsh-room-bridge-source-20261125.tar.gz`、`/data/work/agent-room/backups/open-agent-room-20261125.tar.gz`；不要复活。
- 迁移不要删改历史；需要修复就新增迁移，并在启动前 repair 中兼容。
- 任何“已完成”的结论都必须有命令输出或实机证据；文档里不要写未验证的能力。
- 如果 DSH Web 认证失败，使用 `http://127.0.0.1:3081`（代理注入 cookie）而不是 3080。
