# DSH 远程接入公网 Room：集成报告与改进建议

- 日期：2026-12-08
- 对象：`wwppyicn21/agent-room`，`main` = `1039cc3`（`fix: surface lost turns and support Cloudflare Access service tokens`）
- 场景：一台 **Windows 上的 DSH Desktop** 通过 **Cloudflare Access + Service Token** 连接公网 Room，作为新的 Agent 接入群聊
- 结论：该场景在 `1039cc3` 上**不可用**。定位到 2 个缺陷，均已给出最小修复（2 个源文件 + 1 个回归测试，未提交），修复后端到端打通：`connected → delivery → 自动建 Session → 回复进群`

本文件可直接作为 `docs/` 下的集成报告提交；配套补丁见同目录
`dsh-plugin-remote-access-fixes.patch`（`git apply` 即可）。

---

## 0. 摘要

| 编号 | 严重级别    | 问题                                                                                                  | 影响面                                                                | 修复位置                            |
| ---- | ----------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------- |
| A    | P0 阻断     | Access 凭据只加在 HTTP 请求上，**WebSocket 握手不带 `CF-Access-*` 头**                                | 所有「Room 在 Access 后面 + DSH 在另一台机器」的接入，永远连不上      | `adapters/dsh-plugin/src/bridge.ts` |
| B    | P1 功能失效 | `.volatile()` 字段被解析成访问器对象，`sessionCreationPolicy` / `autoMapNewGroups` **从未按配置生效** | 自动建会话/自动映射整条路径不可达；`autoMapNewGroups: false` 也等于开 | `adapters/dsh-plugin/src/config.ts` |

两个缺陷叠加时的表现很容易误判：先是 `challenge failed (401)`（没注册公钥），注册后变成
`websocket error`（其实 Access 在挡握手），修好 WS 后又变成
`no session mapping for group …`（其实是配置读取 bug）。**每一步看起来都像"下一个配置没做"**，
这正是需要补可观测性的原因（见 §4.1）。

---

## 1. 环境与复现路径

### 1.1 环境

| 项       | 值                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------- |
| 宿主     | DSH Desktop `0.2.2-rc.3`，profile `desktop`，Windows                                               |
| Room     | `https://room.wwppyicn21.date`（Cloudflare Tunnel + Access，Service Token 保护 `/api/v1/agent/*`） |
| 插件     | `@room/dsh-plugin@0.1.6`，源码 = `1039cc3` + 本报告补丁                                            |
| 接入方式 | bundle 以 `link:` 安装，`lib/index.js` 由 `esbuild` 打包（`node build.mjs`）                       |

### 1.2 复现配置（`<profile>/cordis.patch.yml`）

```yaml
- id: agent-room
  name: "@room/dsh-plugin"
  config:
    enabled: true
    roomBaseUrl: https://room.wwppyicn21.date
    accessTokenFile: <profile>/agent-room/access-token.json # {"id":"….access","token":"cfast_…"}
    sessionCreationPolicy: explicit
    autoMapNewGroups: true
    defaultWorkspace: D:\WorkSpace\agent-room
    groups: []
```

> 注意：loader 的 `config` 是**整体替换**，profile 层的覆盖必须把 bundle patch 里的字段全部重述。

### 1.3 观测点

插件自带只读接口（`GET http://127.0.0.1:<dsh-port>/agent-room/api/state`）返回
`connected` / `agentId` / `deliveries` / `mappings` / `lastError`。整个排查完全依赖它，
这也是它能定位问题的原因——但它给出的错误串信息量不足（§4.1）。

---

## 2. 缺陷 A（P0，阻断）：Access 只保护了 HTTP，没保护 WebSocket 握手

### 2.1 现象

公钥已在 Room 注册成功（`POST /api/v1/agent/challenge` 返回 200），但插件状态长期停在：

```json
{"connected":false,"lastError":"websocket error","deliveries":{"pending":0,...}}
```

插件按 0.5s→30s 退避重连，永远不会成功；Room 侧消息一直排在队里（`event.deliver` 下不来）。

### 2.2 定位证据

| 探测                                                                         | 结果                                                                                                 |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `POST /api/v1/agent/challenge`（带 `CF-Access-Client-Id/Secret`）            | `200` + challenge JSON，说明 Access 凭据与公钥注册都没问题                                           |
| `new WebSocket(wss://…/api/v1/agent/connect?ticket=…)`（**不带** Access 头） | `error` + `close 1006`（Abnormal Closure）                                                           |
| 同一 URL 用 `ws` 包 + `{ headers: {CF-Access-*} }`                           | `open`（服务端正常升级，随后按无效 ticket 关闭）                                                     |
| Node 原生 `new WebSocket(url, { headers })`                                  | `open` —— Node 24 的 undici WebSocket 支持 `init.headers`                                            |
| SDK 直连（`fetch` 带头 + WS 带头）                                           | 拿到 `hello`：`{"agentId":"agt_…","displayName":"window-agent","heartbeatMs":20000,"outstanding":1}` |

### 2.3 根因

`adapters/dsh-plugin/src/access.ts` 提供的 `withAccessCredentials()` 只包装了 `fetchImpl`；
`packages/agent-sdk` 建 socket 时是 `new this.WebSocketImpl(url)`，**没有任何 header 注入点**：

```ts
const socket = new this.WebSocketImpl(`${wsBase}/api/v1/agent/connect?ticket=…`);
```

浏览器/Node 原生 WebSocket 的构造参数里没有"自定义 header"的通用约定，Access 于是把
`Upgrade` 请求当成未认证请求，回 302 到登录页，客户端表现为 1006。

`adapters/dsh-plugin/DSH_PLUGIN.md` §1 的表述也印证了这个盲区：

> 插件会给所有 HTTP 调用附加 `CF-Access-Client-Id` / `CF-Access-Client-Secret`。WebSocket 走 ticket，不需要额外头。

——在**本机 Room**（127.0.0.1，无 Access）是对的；一旦 Room 在 Access 后面就不成立。
**Remote DSH + Access 这个组合是 1039cc3 刚宣称支持的场景，但它在 WS 这一跳是断的。**

### 2.4 修复（最小改动）

`trackedWebSocket()` 接收已加载的 `AccessCredentials`，在 `super(url, init)` 里带上头：

```ts
const WebSocketImpl = this.trackedWebSocket(access);

const init = access
  ? {
      headers: {
        "CF-Access-Client-Id": access.clientId,
        "CF-Access-Client-Secret": access.clientSecret,
      },
    }
  : undefined;

return class TrackedSocket extends Base {
  constructor(url: string) {
    super(url, init); /* …close 回调不变… */
  }
};
```

- 不新增依赖（Node 原生 WebSocket 支持 `init.headers`）；
- 未配置 `accessTokenFile` 时 `init === undefined`，本机 Room 行为完全不变；
- `close` 触发重连的既有语义保留。

### 2.5 验证

修复并重载插件后：

```json
{
  "connected": true,
  "agentId": "agt_b16856d1e54341f4bc8bc3aeeb3b0e30",
  "deliveries": { "pending": 0, "processing": 0, "completed": 1, "failed": 2 },
  "mappings": [
    {
      "groupId": "grp_15eb0f…",
      "sessionId": "session-6ae26cd0-…",
      "label": "auto",
      "lastSeenSeq": 3,
      "backgroundVersion": 3,
      "contextEpoch": 0,
      "handoff": null,
      "stale": false
    }
  ],
  "lastError": null
}
```

`completed: 1` = 一条群消息经 `prompt → turn → 回复进群` 全链路成功。

### 2.6 更彻底的做法（建议）

目前插件层"绕过"了 SDK 的 WS 构造限制。建议把能力下沉到 `packages/agent-sdk`：

```ts
export interface AgentClientOptions {
  // …
  webSocketInit?: { headers?: Record<string, string> };
}
```

由 SDK 在 `open()` 里 `new WebSocketImpl(url, init)`，并把 `WebSocketLike` 的构造签名放宽为
`new (url: string, init?: { headers?: Record<string, string> }) => WebSocketLike`。
这样 Codex Adapter / 未来的 Node 客户端都能复用，而不是每个 adapter 各写一份。

---

## 3. 缺陷 B（P1，功能失效）：volatile 字段未解包，自动建会话永远不生效

### 3.1 现象

配置里明确写了 `sessionCreationPolicy: explicit` + `autoMapNewGroups: true` + `defaultWorkspace`，
群里再发消息，Room 侧投递到达插件，但状态仍是：

```json
{
  "deliveries": { "failed": 2 },
  "mappings": [],
  "lastError": "no session mapping for group grp_15eb0f19eff24a90a5e5dac6a1aa9abe"
}
```

即 `ensureMapping()` 直接返回 `undefined`，从未尝试创建 Session。

### 3.2 根因

DSH 的 `.volatile()`（`@deepseek-ai/schemastery`）会把字段**解析成稳定的引用对象**，用 `.get()` 读：

> `.volatile()` preserves a field's schema type and metadata while parsing its value into a stable
> reference read with `.get()`.
> —— `@deepseek-ai/schemastery/README.md`

`resolvePluginConfig()` 对这个事实**只处理了一半**：`roomBaseUrl`、`groups`、`publicKey`、
`defaultWorkspace`、`defaultWorkspaceId` 都走了 `unwrap()`，但：

```ts
sessionCreationPolicy: config.sessionCreationPolicy === "explicit" ? "explicit" : "never",
autoMapNewGroups: config.autoMapNewGroups ?? false,
```

- `config.sessionCreationPolicy` 是 `{ get(): "explicit" }`，`=== "explicit"` 恒为 false → **策略永远是 `never`**；
- `config.autoMapNewGroups` 是对象，恒为 truthy → **`autoMapNewGroups: false` 也等于开**（反向 bug）。

后果：`bridge.ts:599` 的守卫

```ts
if (this.config.sessionCreationPolicy !== "explicit" || !this.config.autoMapNewGroups || …) return undefined;
```

第一项永远为真，**自动建会话 / 自动映射整条 M6 路径不可达**。
这个 bug 与 Access 无关，任何 DSH 版本使用 `.volatile()` 都会命中，只是没人配置到这一步时看不出来。

### 3.3 修复

两个字段同样走 `unwrap()`：

```ts
sessionCreationPolicy:
  unwrap(source.sessionCreationPolicy as string | { get(): string } | undefined) === "explicit"
    ? "explicit" : "never",
autoMapNewGroups:
  unwrap(source.autoMapNewGroups as boolean | { get(): boolean } | undefined) ?? false,
```

### 3.4 回归测试

`test/config.test.ts` 新增用例，同时覆盖"访问器形态"和"普通值形态"：

```ts
it("resolves the accessor form of the session-creation switches", () => {
  const resolved = resolvePluginConfig({
    sessionCreationPolicy: { get: () => "explicit" },
    autoMapNewGroups: { get: () => true },
    defaultWorkspace: { get: () => "D:/WorkSpace/agent-room" },
  } as never);
  expect(resolved.sessionCreationPolicy).toBe("explicit");
  expect(resolved.autoMapNewGroups).toBe(true);
  // …
  const plain = resolvePluginConfig({
    sessionCreationPolicy: "never",
    autoMapNewGroups: { get: () => false },
  } as never);
  expect(plain.sessionCreationPolicy).toBe("never");
  expect(plain.autoMapNewGroups).toBe(false);
});
```

### 3.5 验证

修复、重载、群里发一条后：`mappings` 出现
`{"groupId":"grp_15eb0f…","sessionId":"session-6ae26cd0-877e-4d07-ac8c-996706318969","label":"auto"}`，
`deliveries.completed` 从 0 变 1，群里收到回复。

### 3.6 系统性建议

这类 bug 的共性是"**schema 声明 volatile，读取时忘了解包**"。建议：

1. `resolvePluginConfig()` 里所有 `.volatile()` 字段统一走同一个 `unwrap()`，并在 schema 里加注释；
2. 写一个"元测试"：遍历 `Config.dict`，对每个 `meta.volatile === true` 的字段，用
   `{ get: () => 默认值 }` 形态构造输入，断言 `resolvePluginConfig()` 的输出与默认值一致——
   以后再加字段，漏解包会直接红；
3. `sessionCreationPolicy` 现在被声明成 `z.string()`，但 TS 类型是 `"never" | "explicit"`，
   建议改成 `z.union([z.const("never"), z.const("explicit")])`，让非法值在配置层就被拒绝。

---

## 4. 附带发现（P2，非阻断，但建议一并处理）

### 4.1 `lastError` 粒度太粗，排查全靠猜

`"websocket error"` / `"fetch failed"` 分别对应"Access 挡握手"和"网络不可达"两种完全不同的原因，
但状态接口给出的字符串无法区分。建议：

- WS 异常时记录 `close code/reason`、握手阶段（`unexpected-response` 时记录 HTTP 状态码），
  例如 `websocket error: close 1006 (handshake blocked, likely Access)`；
- `fetch failed` 时带 `error.cause?.code`（`ENOTFOUND` / `ECONNREFUSED` / `CERT_*`）；
- 把 `agent-room: …` 的 logger 输出**同时**落一份到 `$dataDir/last-errors.log`（脱敏），
  现在只写 DSH stderr，桌面端用户拿不到。

### 4.2 关键状态没有回显

`/agent-room/api/state` 可以加两个只读字段：

```json
"policy": { "sessionCreationPolicy": "explicit", "autoMapNewGroups": true,
            "defaultWorkspace": "D:\\WorkSpace\\agent-room" },
"access": { "configured": true, "source": "file" }
```

本次两个缺陷，任一条都能被这两个字段"一眼看穿"（B 是配置解析错的，A 是 Access 生效范围错的）。
建议把**解析后**的值暴露，而不是配置原文。

### 4.3 `failed` 是终态且不可重放，联调成本极高

本次排查中，前两条消息分别因 "无映射" 和 "策略 bug" 变成终态 `failed`，**必须让用户重新发消息**。
调试期这很折磨。建议：

- Delivery 诊断页提供 owner 侧「重新投递（reset → pending）」；
- 或者：`no session mapping` 这类"配置缺失"错误标为 **retryable**（服务端放回 pending），
  而不是终态失败——它通常在几十秒内就会被人修好。

### 4.4 Windows 上 Access token 文件权限是恒真告警

`access.ts` 用 `statSync(path).mode & 0o777` 判断 0600；Windows 下 Node 返回 `0o666`，
于是**每次启动都会 warn** "accessible to group/others; chmod 600 it"，而 Windows 上 `chmod` 无意义。
建议 `process.platform === "win32"` 时跳过该检查（或用 ACL 检查）。
本地 `test/access.test.ts` 也因此有 2 条用例在 Windows 上必失败（与本次改动无关，`git stash` 后同样失败）：

```
Tests  2 failed | 95 passed (97)     # 2 个失败均在 access.test.ts，Windows mode 问题
```

### 4.5 文档与事实不一致

| 位置                                   | 问题                                                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `adapters/dsh-plugin/DSH_PLUGIN.md` §1 | 写"WebSocket 走 ticket，不需要额外头"，在 Access 场景下是错的（缺陷 A 的直接误导来源）                                                           |
| `README.md` 快速开始                   | 没写 Windows 下 `better-sqlite3` 需要 Python + MSVC；`pnpm install` 会在 native 构建处失败（插件构建其实不需要它，可用 `--ignore-scripts` 绕开） |
| `README.md` 文档列表                   | 链到了 `docs/WINDOWS_PREREQ.md`，该文件不存在                                                                                                    |
| `README.md` 测试基线                   | 写 `DSH Plugin 7 files / 84 tests`，实际 `8 files / 97 tests`；`main` 仍写 `dbadd7c`，实际 `1039cc3`                                             |

### 4.6 重载插件的开发体验

改了 `lib/index.js` 后，DSH 不会自动重新 `import`（ESM 模块缓存）。目前只能把 profile patch 里
`enabled` 从 true→false→true 触发 fiber 重建。建议在文档里写清"bundle 开发时如何重载"，
或让 plugin_manager 的 `set_bundle` 支持 reload。

---

## 5. 交付物与合入方式

### 5.1 补丁

- `dsh-plugin-remote-access-fixes.patch`（3 个文件，+58 / −8）

```bash
cd /data/work/agent-room
git apply --check dsh-plugin-remote-access-fixes.patch
git apply dsh-plugin-remote-access-fixes.patch
pnpm plugin:typecheck
pnpm plugin:test        # 预期：97 passed（Linux 上无 Windows mode 干扰）
pnpm plugin:build
```

### 5.2 建议的提交拆分

```
fix(dsh-plugin): send Cloudflare Access headers on the agent WebSocket handshake
fix(dsh-plugin): unwrap volatile session-creation switches in resolvePluginConfig
test(dsh-plugin): cover accessor-form session-creation config
```

### 5.3 合入后需要同步的文档

- `DSH_PLUGIN.md` §1 补一段：Room 在 Access 后面时，HTTP **与** WebSocket 握手都带 Service Token 头；
- `README.md` 测试基线、`main` 提交号、`WINDOWS_PREREQ.md` 链接；
- 如果采纳 §2.6，把 `webSocketInit` 写进 `docs/ADAPTER_CONTRACT.md` 的能力说明。

### 5.4 端到端验收清单（远程 DSH + Access）

1. 服务端：`pnpm plugin:build` 后，另一台机器重启 DSH；
2. `GET /agent-room/api/state` → `connected: true`、`agentId` 非空、`lastError: null`；
3. 群内 `@agent` 发一条 → `deliveries.completed +1`，`mappings` 出现该群；
4. DSH 侧出现新 Session，且群内收到助手回复；
5. 断网/重启 DSH 后重连，`bridge-state` 不重复 Prompt（`requestId = room-<eventId>` 幂等）。

---

## 附录 A：完整 diff

```diff
diff --git a/adapters/dsh-plugin/src/bridge.ts b/adapters/dsh-plugin/src/bridge.ts
index bf0e304..ce9eae4 100644
--- a/adapters/dsh-plugin/src/bridge.ts
+++ b/adapters/dsh-plugin/src/bridge.ts
@@ -20,7 +20,11 @@ import {
   defaultDataDir,
   resolvePluginConfig,
 } from "./config.js";
-import { loadAccessCredentials, withAccessCredentials } from "./access.js";
+import {
+  loadAccessCredentials,
+  withAccessCredentials,
+  type AccessCredentials,
+} from "./access.js";
 import { ensureAgentKey, publicKeyPem, type AgentKeyPair } from "./keys.js";
 import { DeliveryStore, isTerminalTurnState, type PendingTurnRecord } from "./store.js";

@@ -526,19 +530,37 @@ export class RoomBridge {
       options.fetchImpl = withAccessCredentials(globalThis.fetch.bind(globalThis), access);
     }
     if (this.deps.createClient) return this.deps.createClient(options);
-    const WebSocketImpl = this.trackedWebSocket();
+    const WebSocketImpl = this.trackedWebSocket(access);
     return new AgentClient({ ...options, WebSocketImpl });
   }

   /** Wraps the host WebSocket so a dropped socket triggers reconnect. */
-  private trackedWebSocket(): new (url: string) => WebSocketLike {
+  private trackedWebSocket(access?: AccessCredentials): new (url: string) => WebSocketLike {
     const onClose = (): void => this.handleSocketClosed();
-    const Base = (globalThis as unknown as { WebSocket?: new (url: string) => WebSocketLike })
-      .WebSocket;
+    const Base = (
+      globalThis as unknown as {
+        WebSocket?: new (
+          url: string,
+          init?: { headers?: Record<string, string> },
+        ) => WebSocketLike;
+      }
+    ).WebSocket;
     if (!Base) throw new Error("global WebSocket is unavailable in this DSH runtime");
+    // Cloudflare Access guards the WebSocket upgrade as well, so the handshake
+    // must carry the service-token headers. Node's WebSocket accepts them as
+    // `init.headers`; without this the upgrade is answered with the Access login
+    // page and the socket closes abnormally.
+    const init = access
+      ? {
+          headers: {
+            "CF-Access-Client-Id": access.clientId,
+            "CF-Access-Client-Secret": access.clientSecret,
+          },
+        }
+      : undefined;
     return class TrackedSocket extends Base {
       constructor(url: string) {
-        super(url);
+        super(url, init);
         this.addEventListener("close", () => {
           onClose();
         });
diff --git a/adapters/dsh-plugin/src/config.ts b/adapters/dsh-plugin/src/config.ts
index e69a0ca..8ec9761 100644
--- a/adapters/dsh-plugin/src/config.ts
+++ b/adapters/dsh-plugin/src/config.ts
@@ -95,6 +95,8 @@ function unwrap<T>(value: T | { get(): T } | undefined): T | undefined {
 export function resolvePluginConfig(config: Partial<PluginConfig>): PluginConfig {
   const source = config as Partial<PluginConfig> & {
     roomBaseUrl?: string | { get(): string };
+    sessionCreationPolicy?: string | { get(): string };
+    autoMapNewGroups?: boolean | { get(): boolean };
     groups?:
       | { groupId: string; sessionId: string; label: string }[]
       | { get(): { groupId: string; sessionId: string; label: string }[] };
@@ -113,8 +115,16 @@ export function resolvePluginConfig(config: Partial<PluginConfig>): PluginConfig
       unwrap(source.defaultWorkspaceId as string | { get(): string } | undefined) ?? ""
     ).trim(),
     sessionCreationPolicy:
-      config.sessionCreationPolicy === "explicit" ? "explicit" : "never",
-    autoMapNewGroups: config.autoMapNewGroups ?? false,
+      unwrap(
+        source.sessionCreationPolicy as
+          | string
+          | { get(): string }
+          | undefined,
+      ) === "explicit"
+        ? "explicit"
+        : "never",
+    autoMapNewGroups:
+      unwrap(source.autoMapNewGroups as boolean | { get(): boolean } | undefined) ?? false,
     groups: groups.map((group) => ({
       groupId: group.groupId,
       sessionId: group.sessionId,
diff --git a/adapters/dsh-plugin/test/config.test.ts b/adapters/dsh-plugin/test/config.test.ts
index 079bce9..59c40de 100644
--- a/adapters/dsh-plugin/test/config.test.ts
+++ b/adapters/dsh-plugin/test/config.test.ts
@@ -19,6 +19,24 @@ describe("plugin config", () => {
     expect(resolved.groups).toEqual([{ groupId: "grp_1", sessionId: "session-1", label: "main" }]);
   });

+  it("resolves the accessor form of the session-creation switches", () => {
+    const resolved = resolvePluginConfig({
+      sessionCreationPolicy: { get: () => "explicit" },
+      autoMapNewGroups: { get: () => true },
+      defaultWorkspace: { get: () => "D:/WorkSpace/agent-room" },
+    } as never);
+    expect(resolved.sessionCreationPolicy).toBe("explicit");
+    expect(resolved.autoMapNewGroups).toBe(true);
+    expect(resolved.defaultWorkspace).toBe("D:/WorkSpace/agent-room");
+
+    const plain = resolvePluginConfig({
+      sessionCreationPolicy: "never",
+      autoMapNewGroups: { get: () => false },
+    } as never);
+    expect(plain.sessionCreationPolicy).toBe("never");
+    expect(plain.autoMapNewGroups).toBe(false);
+  });
+
   it("rejects one session mapped to two groups", () => {
     expect(() =>
       assertMappings([
```

## 附录 B：原始证据（本机记录）

```
# 1) 未修复时
{"connected":false,"agentId":null,"lastError":"websocket error", ...}

# 2) 带 Access 头的 WS（ws 包）→ open；不带 → close 1006
healthz/challenge 均 200；WS 不带头：error + close 1006

# 3) SDK + 带头 WebSocket 直连
hello: {"agentId":"agt_b16856d1e54341f4bc8bc3aeeb3b0e30","displayName":"window-agent",
        "persona":"","heartbeatMs":20000,"outstanding":1}

# 4) 配置 explicit 但仍无映射（缺陷 B）
{"deliveries":{"failed":2},"mappings":[],"lastError":"no session mapping for group grp_15eb0f19eff24a90a5e5dac6a1aa9abe"}

# 5) 两处修复后
{"connected":true,"deliveries":{"completed":1,"failed":2},
 "mappings":[{"groupId":"grp_15eb0f19eff24a90a5e5dac6a1aa9abe",
              "sessionId":"session-6ae26cd0-877e-4d07-ac8c-996706318969",
              "label":"auto","lastSeenSeq":3,"backgroundVersion":3,"contextEpoch":0,
              "handoff":null,"stale":false}],
 "lastError":null}
```
