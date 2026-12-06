# 开发计划核对（2026-12-06）

> 本文件 §1–§5 为 `e7bc5f4` 时点快照；§6 记录 2026-12-06 整改结果。当前：Server 57/383、Plugin 81、E2E 15、CI `47645856511`。

基线：`main` / `e7bc5f4`，工作区干净，`origin/main` 同步。

## 1. 实测基线

| 项目                              | 结果                               |
| --------------------------------- | ---------------------------------- |
| Server                            | 57 files / 375 tests               |
| DSH Plugin                        | 7 files / 79 tests                 |
| Playwright E2E                    | 15 passed                          |
| lint / typecheck / format / build | 全过                               |
| CI                                | `47453991988` success（`e7bc5f4`） |

## 2. 增量计划 P0–P7

| 阶段                   | 结论                          | 已实现证据                                                                                                                                          | 未完成 / 差异                                                                                                                                                              |
| ---------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0 审计                | 完成                          | `docs/AGENTROOM_NEXT_AUDIT.md`；无业务代码改动                                                                                                      | —                                                                                                                                                                          |
| P1 Adapter Contract    | 核心完成，UI 展示缺失         | capabilities/binding/evidence/decision；DSH 插件上报 `native_push`、`transcript_confirmed`；SDK/服务端测试                                          | 没有 A/B/C/D 能力等级 UI；DSH 的 native transcript 仍以插件自检为主，无独立契约测试证明“写入原生历史”；Codex 未验证                                                        |
| P2 Skills Registry     | 后端与 SDK 完成，插件侧未完成 | 状态/版本/文件/发布/弃用；Agent Bearer List（含 q/tag）、Describe、File；内容 `untrusted`；Web 发布/分配                                            | 插件未向 Session 暴露版本化 Skill 短描述，也不能按需读取正文；无 MCP façade；Web 无文件/版本详情与预览                                                                     |
| P3 Persona Card        | 基础完成，版本化未完成        | `agents.persona`、管理员 API、SDK/hello、DSH 一次性背景 v2、Web 编辑                                                                                | 无 `persona-card.v1` JSON Schema；无版本历史/回滚；无默认模板；无“不同 Persona 影响行为”的集成测试                                                                         |
| P4 reply/skip/defer    | 完成                          | 决策表、defer wakeOn/deadline、prefilter、60s 清理、stats、插件上报、Web 卡片                                                                       | 无阻断项                                                                                                                                                                   |
| P5 Chat-first Proposal | 完成（自动接受策略未做）      | Proposal 模型/API/SDK/插件文本解析；接受复用 Task Engine；Findings/Brief 已有                                                                       | Group 自动接受策略未实现；建议参与者仅由 Agent 提交，未按 Persona/Skill/Capability 计算推荐                                                                                |
| P6 Context / Token     | 大部分完成                    | 原生 Session 增量背景；token native/estimated；Group Root + Task 预算；TaskBrief/Findings/Artifact；有效回复率/重复/寒暄/skip/defer/任务完成率/成本 | “统一 Group/Persona/Skill/Thread/Task 注入版本”未完成（Skill 未进入插件背景，TaskBrief 未进入 Prompt）；无质量回归测试证明“同一任务质量不下降”；无 Coordinator（符合约束） |
| P7 UI / 第二 Adapter   | 部分完成                      | Persona、Skill Center、Proposal 审核页、Token/Decision/Metrics 诊断；DSH 实机链路                                                                   | 无 Adapter capability/binding UI；无 Skill 文件/版本预览；Codex 仍为未验证骨架，不能标 A；DSH 的 A 级也未在 UI 显示                                                        |

## 3. M0–M9 里程碑现状

| 里程碑          | 实际状态                                         | 文档偏差                                                                             |
| --------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------ |
| M0–M5           | 完成                                             | M4 “skip 诊断未实现”已被 P4 决策统计解决                                             |
| M6 DSH Plugin   | 实现与实机协议验证完成；卸载/更新/升级验收未关闭 | PLAN 仍写 230 tests，实际 57/375（含后续增量能力）                                   |
| M7 Codex Plugin | 未达到里程碑                                     | `adapters/codex` 有骨架与 3 个状态测试，但无真实 App Server 集成，必须按“未验证”处理 |
| M8 Web Client   | 完成                                             | PLAN 执行表仍是 43 files/291 tests、E2E 9；README 已更新                             |
| M9 部署迁移     | 本地交付完成                                     | 目标机/Cloudflare/Tunnel/真实备份未验证                                              |

## 4. 主要风险

1. **能力声明高于证据**：P1 的 A/B/C/D 只存在于契约与文档，Web 没有展示；Codex 文档已明确未验证，但 README/PLAN 对 M7 的表述容易被误读。
2. **P2 的“Agent 真正可用 Skill”只完成 API**：DSH Session 的 Prompt 背景没有 Skill 目录/短描述，Agent 不会主动读取。
3. **P3 版本化是空档**：当前 persona 是覆盖写，没有历史、回滚、模板，不能宣称完整 P3。
4. **P6 的“统一注入”只完成 Persona**：Skill/TaskBrief 未进入同一背景版本，跨 Agent 交接依赖显式 API。
5. **P7 第二 Adapter 没有真实试点**：Codex 只能算实验骨架，不能作为 P7 验收通过项。

## 5. 建议顺序

1. **P1 收尾**：Adapter capability/binding 状态展示（A/B/C/D 与 evidence），把 DSH 实机证据写进 UI；Codex 明确标“实验/未验证”。
2. **P2 收尾**：DSH 背景注入已发布且已分配的 Skill 短描述 + `GET /agent/skills/:id` 按需正文；Web 增加版本/文件预览。
3. **P3 收尾**：persona 版本历史 + 回滚 + 5 个可编辑模板；补行为提示集成测试。
4. **P6 收尾**：统一 background version（group/persona/skill/task brief），补质量回归基线。
5. **P7**：Skill/Adapter 诊断 UI 完整化；Codex 仅在真实 App Server 契约测试通过后升级能力等级。

以上 1–4 不改变 SQLite、消息投递与 M1–M8 既有功能。

## 6. 2026-12-06 整改执行结果

| 项             | 原问题                          | 状态 | 证据                                                                 |
| -------------- | ------------------------------- | ---- | -------------------------------------------------------------------- |
| P1-UI          | 能力等级未展示                  | 完成 | Agent 列表/详情显示 A/B/C/D，标注声明级                              |
| P1-TaskContext | Task Context 未进执行链路       | 完成 | SDK `getTaskContext`/`addTaskFinding`；插件注入 Brief/Findings/Token |
| P1-权限        | Agent 移出群仍可读 Task Context | 修复 | 服务层 + HTTP Bearer 403 测试                                        |
| P2-注入        | Skill 未进插件背景              | 完成 | 背景注入已发布/已分配 Skill 短目录（≤20）                            |
| P2-文件        | Skill 文件 upsert 返回旧 ID     | 修复 | 返回数据库真实行回归测试                                             |
| P2-快照        | Skill 发布快照缺 name/tags      | 修复 | `skill_versions.name/tags` + 迁移回填；Agent 读取按版本              |
| P3             | 无 persona 版本/回滚/模板       | 完成 | `persona_versions`、回滚生成新版本、5 模板、Web UI                   |
| P6             | Skill/TaskBrief 未进入统一背景  | 完成 | 背景版本 3：Persona + Skill 目录 + TaskBrief                         |
| P7             | 无能力/Skill 预览               | 完成 | 能力徽标、Skill 预览/版本/文件；Codex 标 D                           |
| P1-Decision    | decision 幂等不完整             | 修复 | 全字段比较，差异 409；defer wakeOn=none 必须带 wakeAfter             |

验证：Server `57 files / 383+ tests`、Plugin `7 files / 81 tests`、E2E `15 passed`；lint/typecheck/format/build 通过。
