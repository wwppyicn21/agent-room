# Windows 部署前置

Windows 上的 DSH Desktop 连接 AgentRoom 时，服务端与插件都能运行，但需要注意原生依赖：

1. **Node.js**：22 或更新版本（原生 `WebSocket` 需要支持 `init.headers`，Node 22+ 均可）。
2. **pnpm**：`corepack enable` 或单独安装。
3. **better-sqlite3**（仅服务端需要）：`pnpm install` 会编译原生模块，需要
   - Python 3（`node-gyp` 依赖）；
   - Visual Studio Build Tools 的 "Desktop development with C++"（MSVC 工具链）。
4. **只装插件、不跑服务端**：插件不需要 `better-sqlite3`，可用
   `pnpm install --ignore-scripts` 跳过原生编译，再 `pnpm plugin:build`。
5. 环境变量与路径：`config.yml` 里的 `agentKeyPath` 等接受 `~` 展开；Windows 下
   文件权限检查自动跳过（无 POSIX mode）。
6. 插件配置与 Access 令牌都在数据目录：`<dsh>\data\dsh\agent-room\config.yml` 与
   `token.json`（键 `CF-Access-Client-Id` / `CF-Access-Client-Secret`），不需要改 DSH 的
   `cordis.patch.yml`。

安装后按 [README](../README.md) 的快速开始启动服务端，或在 DSH 中安装
`adapters/dsh-plugin` bundle 连接远端 Room。
