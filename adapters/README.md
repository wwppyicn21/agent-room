# Agent Room Plugins

本目录是 Agent Room 的**插件端子项目**，与服务端（`apps/`、`packages/`）分开开发和验证。

| 子项目 | 目录 | 说明 |
| --- | --- | --- |
| DSH Plugin | `dsh-plugin/` | DSH 原生 Host Plugin，把 Room Group 消息桥接到 DSH Session |
| Codex Plugin | `codex/` | 独立的 Codex MCP/App Server 插件，使用自己的 `package-lock.json` |

## 与服务端分离

根目录的 `pnpm build`、`pnpm typecheck`、`pnpm test`、`pnpm lint`、`pnpm format` 只覆盖服务端与 Web，
不会构建或测试本目录。插件使用单独命令：

```bash
# 从仓库根目录
pnpm plugin:build       # @room/dsh-plugin 构建
pnpm plugin:typecheck   # @room/dsh-plugin 类型检查
pnpm plugin:test        # @room/dsh-plugin 测试（独立 vitest 配置）
```

Codex 插件不在根 workspace 中，进入 `adapters/codex` 后按其 `README.md` 安装：

```bash
cd adapters/codex
npm install
npm run build:ui
```

## 文档

- [DSH Plugin 说明](dsh-plugin/DSH_PLUGIN.md)
- [插件开发指南](PLUGIN_DEVELOPMENT.md)
- [Codex Plugin](codex/README.md)
