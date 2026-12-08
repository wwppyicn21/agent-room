# @room/dsh-plugin

Agent Room 的 DSH 原生 Host Plugin，把显式映射的 Room Group 桥接到独立 DSH Session。

- 入口：`lib/index.js`（`src/index.ts` 经 esbuild 自包含打包）
- Bundle：`package.json` 的 `dsh.bundle.patch` → `cordis.patch.yml`
- 配置：DSH Settings（`Config`，schemastery）
- 身份：本地 Ed25519 key（0600），不写入配置/日志/Git
- Delivery：`deliveries.json` 持久化 pending/processing/completed/failed

完整说明见 [DSH_PLUGIN.md](DSH_PLUGIN.md)；通用插件契约见
[插件开发指南](../PLUGIN_DEVELOPMENT.md)。

## 构建

```bash
pnpm --filter @room/dsh-plugin build
```

## 配置示例

```yaml
enabled: true
roomBaseUrl: http://127.0.0.1:8787
groups:
  - groupId: grp_...
    sessionId: ses_...
    label: main
  - groupId: grp_...
    sessionId: ses_...
    label: ops
```

显式映射要求 Session 已存在；两个 Group 不得共享同一个 Session。启用自动映射后，未映射
Group 的首条消息会在默认工作区创建 Session 并写回映射。

## 设置页

安装 bundle 并在 DSH 中启用后，打开侧边栏 **Plugins → Agent Room**，配置表单位于该插件详情页底部。

- **Identity**：公钥从运行时只读接口 `GET /agent-room/api/state` 读取，页面只读展示并支持 Copy；
  插件不再改写 profile patch（旧配置里的 `publicKey` 只是历史遗留值，不会被更新）。
  私钥不写入配置、日志或 Git。
- **Default workspace / Auto-map new groups**：默认工作区从 DSH 已注册的工作区下拉选择，保存的是
  `workspaceId` 而不是绝对路径；开启自动映射后，未映射 Group 的首条消息会调用
  `sessionController.create({ workspaceId })`，把 `groupId → sessionId` 写入 `deliveries.json`
  （label `auto`），再投递 Prompt。旧的 `defaultWorkspace` 绝对路径仅作为兼容回退。
- **Groups**：显式 Group→Session 映射（增删行、校验 groupId/sessionId 唯一）。
- `roomBaseUrl`、`groups`、`defaultWorkspaceId`、`defaultWorkspace`、`autoMapNewGroups` 是 volatile：
  保存后插件不重启，`RoomBridge` 每秒读取新配置并应用；Room URL 变化时自动重连。
  其余字段通过 profile patch 配置，修改后重启插件生效。
