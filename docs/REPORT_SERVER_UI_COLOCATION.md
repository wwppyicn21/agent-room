# Server 与 Web UI 合并部署评估报告

日期：2026-11-29  
结论：**同意“并到一起”，但建议合并的是部署形态（一个进程、一个端口、一个源站），不是把 React 代码塞进 Server 包。**  
现状是：这项能力其实已经实现并通过测试，只是还没有成为默认运行方式，文档也仍在教用户开两个终端。

## 1. 结论摘要

| 合并维度                | 建议     | 说明                                                            |
| ----------------------- | -------- | --------------------------------------------------------------- |
| 一个进程 / 一个端口     | **做**   | Room Server 直接托管 `apps/web/dist`，浏览器只访问 `:8787`      |
| 一个源站 / 一个域名     | **做**   | Cloudflare Tunnel 只指向 `127.0.0.1:8787`，不再单独暴露前端端口 |
| 一个构建产物 / 一次发布 | **做**   | `pnpm build` 同时产出 server 与 web，release 目录整体切换       |
| 一个代码包              | **不做** | 保留 `apps/server` 与 `apps/web` 两个包，职责和构建链不同       |
| 开发时只跑一个进程      | **可选** | 生产式本地预览可以；日常开发仍建议保留 Vite HMR                 |

一句话：**部署合并，源码分离；生产同源，开发分离。**

## 2. 现状核查：能力已经存在

不是从零开始，当前代码已经具备同源托管能力：

- `apps/server/src/staticWeb.ts:33-68`：静态文件解析、MIME、`/assets/*` 长缓存、SPA 回退、路径穿越防护。
- `apps/server/src/app.ts:98-118`：`setNotFoundHandler` 在配置了 `webRoot` 时返回静态文件；`/api/*` 与 `/ws` 永不被 SPA 回退成 HTML。
- `packages/config/src/index.ts:52-55, 124`：`WEB_ROOT` 环境变量，生产配置的唯一来源。
- `apps/server/test/static-web.test.ts`：5 个用例覆盖 `/`、带 hash 资源、SPA 回退、API 不回退、路径穿越、未配置 `WEB_ROOT` 时保持 JSON 404。
- `config/agentroom.env.example` 与 `docs/DEPLOYMENT.md` 已经写了 `WEB_ROOT=/opt/agentroom/current/apps/web/dist`，拓扑图也是“单实例 Node.js + 静态 Web + SQLite”。
- `apps/server/src/modules/realtime.ts:49-51`：WebSocket 的 Origin 检查对同源永远放行，因此同源部署不需要再维护 5173 的 allowlist。

我做了一次独立冒烟测试（临时端口 8788，`WEB_ROOT=apps/web/dist`）：

```text
GET /                     200 text/html; charset=utf-8   no-cache
GET /groups/anything      200 text/html; charset=utf-8   no-cache   （SPA 回退）
GET /api/v1/auth-info     200 application/json           （API 不被回退）
GET /assets/index-*.js    200 text/javascript            immutable, max-age=31536000
```

所以“能不能并”不是问题；问题是**要不要把它定为默认形态，并补齐发布/验收细节**。

## 3. 为什么应该在部署层合并

1. **认证与 Cookie 更简单**
   同源后 Access JWT、浏览器会话凭据都不需要跨端口/跨域处理；开发态 Vite 的 `/api` 代理只是开发便利，不是生产架构。

2. **WebSocket 不再依赖 Origin 白名单**
   当前 `isRealtimeOriginAllowed` 对同源直接放行；分端口时反而要维护 `REALTIME_ALLOWED_ORIGINS`，生产更容易配错。

3. **运维面更小**
   一个 systemd 单元、一个端口、一个 Cloudflare Tunnel ingress、一份日志、一次重启。对 Mini PC 单实例场景，收益明显。

4. **发布原子性更好**
   现在 release 切换只检查 `apps/server/dist/main.js`；如果把 web 也纳入同一 release 并校验 `apps/web/dist/index.html`，回滚时前后端天然同版本，不会出现“新前端配旧 API”。

5. **符合既定计划**
   `docs/PLAN.md:233` 明确写了“Web 与 Server 可分开构建，但生产环境可以由同一个 Node.js Server 提供静态前端文件和 API”；`docs/DEPLOYMENT.md` 的目标拓扑也是单进程。当前的做法只是把这个既定设计落地，不是架构转向。

## 4. 哪些“合并”不要做

- **不要把 React/Vite 构建链搬进 `apps/server`。** Server 是 Fastify + SQLite + 业务 API；Web 是 React 19 + Vite 8。合并包会引入前端依赖、构建插件和 HMR 逻辑，破坏当前清晰的依赖方向。
- **不要取消 `apps/web` 的独立构建。** 静态产物需要 hash 文件名、tree-shaking、代码分割；这些由 Vite 负责，Server 只负责按路径发文件。
- **不要为了“一个进程”牺牲开发 HMR。** 日常开发继续用 5173 + `/api` 代理；同源 8787 用于生产式验收和 E2E 冒烟。
- **不要引入 Nginx/Caddy 反向代理来“合并”。** AGENTS.md 明确不引入 Nginx；当前自定义静态层已经够用。

## 5. 推荐落地项

### P0：把同源变成默认可用的生产路径（约 2–4 小时）

1. **统一启动方式**
   README 的快速开始增加“生产式本地运行”：

   ```bash
   pnpm build
   WEB_ROOT=apps/web/dist DATABASE_PATH=./data/room.db pnpm start
   # 浏览器打开 http://127.0.0.1:8787
   ```

   保留“两终端开发”作为 HMR 模式，不再把它写成唯一方式。

2. **启动时校验 `WEB_ROOT`**
   当前 `WEB_ROOT` 指向不存在的目录时，所有页面静默变成 JSON 404。建议在 `buildApp` 或 `loadConfig` 后检查 `index.html` 是否存在，不存在就启动失败并打印明确错误（生产 fail-fast，测试可注入临时目录）。

3. **release 切换校验 web 产物**
   `deployment/scripts/switch-release.sh` 目前只检查 `apps/server/dist/main.js`。增加 `apps/web/dist/index.html` 检查（当部署使用 `WEB_ROOT` 时），避免切到“只有 API 没有 UI”的 release。

4. **文档收敛**
   `docs/WEB_CLIENT.md:22` 还写着“同源托管属于 M9”，与 `docs/DEPLOYMENT.md` 已落地的描述冲突；统一为“生产同源、开发分离”，并补一条 `WEB_ROOT` 说明到 README 环境变量列表。

### P1：把同源纳入 CI / E2E（约 0.5–1 天）

1. **增加一个单源 E2E 冒烟**
   现有 Playwright 走 Vite 5173，验证的是代理链路；再加一个最小场景：启动配置了 `WEB_ROOT` 的 Server，访问 `/`、刷新一个前端路由、调用 `/api/v1/auth-info`，确认 SPA 与 API 共存。这样静态托管回归不会只靠 5 个 inject 单测。

2. **healthcheck 增加页面探针**
   `deployment/scripts/healthcheck.sh` 目前只查 `/healthz`、`/readyz`。可增加可选的 `BASE_URL/` 检查（HTTP 200 且 `content-type: text/html`），在 UI 资产缺失时更早报警。

3. **开发便利脚本（可选）**
   增加 `dev:all`（`pnpm --parallel --filter @room/server --filter @room/web dev`）减少两个终端的操作成本；但它仍是两个进程，不改变“生产同源”的结论。

### P2：后续优化（非必须）

- 静态资源压缩：生产有 Cloudflare 压缩时可跳过；纯本机可加 `@fastify/compress`。
- 安全头：当前只设 `x-content-type-options: nosniff`；可补 CSP（注意 React 内联样式/脚本）。
- 若未来 UI 访问量变大，可把 `apps/web/dist` 放到 Cloudflare Pages/CDN，Server 仍保留同源回退；这是部署演进，不需要改代码结构。

## 6. 风险与边界

- **单进程故障域**：UI 与 API 同生共死。对单用户/小团队 Mini PC 可接受；若要求 UI 独立可用，再拆 CDN。
- **缓存**：`index.html` 是 `no-cache`，`/assets/*` 是 immutable；发布必须换 hash 文件名，Vite 已保证。不要手工覆盖 `assets` 下的旧文件。
- **Cloudflare 下的 Host**：同源判断依赖 `Host` 头；Tunnel 正常会保留 `chat.<domain>`。若反代改写 Host，需要显式配置 `REALTIME_ALLOWED_ORIGINS`，并在部署文档中注明。
- **Windows 本地路径**：`WEB_ROOT` 用绝对路径最稳（如 `H:\dsh\workspace\agent-room\apps\web\dist`）；相对路径按进程 cwd 解析。
- **认证边界不变**：同源不是授权；所有 API 仍在应用层做认证/授权，静态文件本身不含敏感数据。
- **开发/生产差异**：Vite 代理只在开发存在；生产同源路径必须在 E2E 或手工验收中覆盖，不能只测 5173。

## 7. 验收清单

- [ ] `pnpm build` 后 `WEB_ROOT=apps/web/dist pnpm start`，`http://127.0.0.1:8787/` 返回 HTML。
- [ ] 直接刷新 `/groups/<id>` 返回 HTML，不出现 JSON 404。
- [ ] `/api/v1/*` 始终返回 JSON，不被 SPA 回退。
- [ ] `/assets/*` 返回 immutable 缓存头；`index.html` 为 `no-cache`。
- [ ] WebSocket 从 8787 同源连接成功（无需 5173 allowlist）。
- [ ] release 切换脚本在缺少 `apps/web/dist` 时拒绝切换。
- [ ] `healthcheck.sh` 能发现“API 正常但 UI 产物缺失”。
- [ ] README / WEB_CLIENT / DEPLOYMENT 三处描述一致。

## 8. 工作量与建议

- **P0：2–4 小时**，不需要改业务代码，主要是启动校验、release 脚本和文档。
- **P1：0.5–1 天**，主要是单源 E2E 与 healthcheck。
- **不建议**做源码级合并；那会把一个清晰的“API + 静态前端”部署问题，变成前端构建链和 Server 运行时的耦合问题。

**最终建议：采用“一个进程、一个源站、两个包、两次构建”的形态。** 这也正是当前代码已经铺好的方向；把它设为默认生产路径，并把 Vite 5173 明确降级为开发工具即可。

## 9. 实施状态（2026-11-29）

P0 已落地：

- `apps/server/src/staticWeb.ts` 新增 `assertWebRoot`；`buildApp` 在配置 `WEB_ROOT` 时校验
  `index.html`，缺失直接抛错退出；`static-web.test.ts` 增加到 6 例。
- `deployment/scripts/switch-release.sh` 同时要求 server 与 Web 构建产物；
  `deployment-scripts.test.ts` 增加“缺 Web 构建拒绝切换”用例（Linux CI 执行）。
- README、`docs/WEB_CLIENT.md`、`docs/DEPLOYMENT.md` 统一为“开发 HMR 双终端 / 生产同源单进程”。
- 验证：静态测试 6/6、Server typecheck/build、ESLint、Prettier 通过；坏 `WEB_ROOT` 实测启动即失败，
  正 `WEB_ROOT` 下 `/`、SPA 路由、`/api` 均正常。
