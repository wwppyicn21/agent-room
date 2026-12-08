# @room/dsh-plugin

Agent Room 的 DSH 原生 Host Plugin，把显式映射的 Room Group 桥接到独立 DSH Session。

- 入口：`lib/index.js`（`src/index.ts` 经 esbuild 自包含打包）
- Bundle：`package.json` 的 `dsh.bundle.patch` → `cordis.patch.yml`
- 配置：插件自己的 `<dataDir>/config.yml`，由设置页经 `/agent-room/api/config` 读写；DSH `Config` 只保留 `enabled`/`dataDir`
- 身份：本地 Ed25519 key（0600），不写入配置/日志/Git
- Delivery：`deliveries.json` 持久化 pending/processing/completed/failed

完整说明见 [DSH_PLUGIN.md](DSH_PLUGIN.md)；通用插件契约见
[插件开发指南](../PLUGIN_DEVELOPMENT.md)。

## 构建

```bash
pnpm --filter @room/dsh-plugin build
```

## 配置

DSH 配置只引导两项：`enabled`、`dataDir`。运行设置保存在插件数据目录
（默认 `$DSH_PROFILE_DIR/agent-room`，DSH Desktop 通常是 `dsh\data\dsh\agent-room\`）
的 `config.yml`，由设置页写入并热加载：

```yaml
roomBaseUrl: http://127.0.0.1:8787   # 当前选中的 Room 地址
roomBaseUrls:                        # 设置页“Room 服务地址”下拉选项
  - https://room.wwppyicn21.date
  - http://127.0.0.1:8787
groups: []                       # {groupId, sessionId, label}
sessionCreationPolicy: never     # never | explicit
autoMapNewGroups: false
defaultWorkspace: ""
defaultWorkspaceId: ""
maxReplyChars: 8000
turnTimeoutMs: 900000
replyPrefix: ""
deliveryRetentionDays: 30
```

`roomBaseUrls` 缺失时使用内置默认（上面的公网 + 本地两个地址）；保存设置时会把当前列表写回
`config.yml`。公网目标（非 `127.0.0.1`）需要同目录的 `token.json`：`CF-Access-Client-Id` /
`CF-Access-Client-Secret`，由设置页 **Cloudflare Access** 卡片写入；缺失或格式错误时插件报错并停止公网连接。
检测到合法 token 后设置页会自动收起 Access 卡片并显示已配置提示，仍可手动展开替换。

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
- **Room 服务地址**：下拉选项来自 `config.yml` 的 `roomBaseUrls`（默认公网 + 本地），保存后写入
  `roomBaseUrl` 并热重连；地址列表的增删 UI 尚未实现，目前可手工编辑 `config.yml`。
- **Cloudflare Access**：填写 service token 后写入 `token.json`（0600），保存即重连；
  `token.json` 合法时卡片自动收起并显示“已配置”提示。
- **Advanced**：回复上限、turn 超时、保留天数、agent key 路径。
- 所有设置经 `POST /agent-room/api/config` 写入 `config.yml` 并立即应用；插件不写 DSH profile patch。
