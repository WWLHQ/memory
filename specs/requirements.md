---
title: 需求规格
status: draft
owner: PM
---

# 需求规格（多 Agent 记忆助手）

> 本文件为单一事实来源（SSOT）的 REQ 框架。每条 REQ 的字段级细节在 `specs/需求规格书_*.md` 中，详情请点对应文件。
> 结构化首版：由 13 份导入规格提炼为 12 条 REQ；`需求规格书_审查结果.md` 作为评审产物，不单列 REQ。

## REQ-001 产品定位与核心价值
明确"多 Agent 记忆助手"的产品定位、目标用户与核心价值。
详情：[需求规格书.md](需求规格书.md)（一、产品概述）。

## REQ-002 全局租户上下文与多租户隔离
全端统一租户上下文，数据按组织/租户隔离。
详情：[需求规格书_UI页面设计.md](需求规格书_UI页面设计.md)（0.1）、[需求规格书_新增章节_十八_ID字段整理.md](需求规格书_新增章节_十八_ID字段整理.md)（A.组织类）。

## REQ-003 Agent 接入配置页（字段级）
每家 Agent 一份接入卡片，字段级交互规格（卡片头、接入方式、密钥等）。
详情：[需求规格书_Agent接入页字段级交互规格.md](需求规格书_Agent接入页字段级交互规格.md)。

## REQ-004 Agent 界面内联记忆标识
四类内联记忆标识的字段级规范与展示原则。
详情：[需求规格书_Agent界面内联记忆标识.md](需求规格书_Agent界面内联记忆标识.md)。

## REQ-005 UI 信息架构与首页/登录
信息架构（IA）、全局租户上下文、首页 P0 落地（直接进入）。
详情：[需求规格书_UI页面设计.md](需求规格书_UI页面设计.md)（0、0.2）。

## REQ-006 其余页面字段级交互
写入页、查重反馈、冲突裁决等其余页面的字段级交互规格。
详情：[需求规格书_其余页面字段级交互规格.md](需求规格书_其余页面字段级交互规格.md)。

## REQ-007 内核 API 契约（memagent-core）
端壳注入、核心 API 调用面、日志数据模型等契约。
详情：[需求规格书_内核API契约.md](需求规格书_内核API契约.md)。

## REQ-008 全端同账号云同步机制
同步身份与数据归属、主源/镜像拓扑、版本向量 + 幂等 + 对账协议。
详情：[需求规格书_同步机制详细设计.md](需求规格书_同步机制详细设计.md)。

## REQ-009 大模型配置与自我净化生长页
P13 大模型配置（向量/LLM 模型）、P14 自我净化与生长页字段级规格。
详情：[需求规格书_大模型与净化生长页字段级交互规格.md](需求规格书_大模型与净化生长页字段级交互规格.md)。

## REQ-010 记忆助手遗忘机制与用户体验
用户可见的遗忘操作、与现有章节关系、体验设计。
详情：[需求规格书_新增章节_十七_遗忘机制与用户体验设计.md](需求规格书_新增章节_十七_遗忘机制与用户体验设计.md)。

## REQ-011 日志记录页（P15）
日志数据模型、页面定位/入口、字段级交互。
详情：[需求规格书_日志记录页字段级交互规格.md](需求规格书_日志记录页字段级交互规格.md)。

## REQ-012 检索页
查询栏状态机、scene 联动、字段级交互。
详情：[需求规格书_检索页字段级交互规格.md](需求规格书_检索页字段级交互规格.md)。

## REQ-013 召回质量增强（借鉴 dsh-hindsight 客户端整形层）
借鉴外部 dsh-hindsight-local 插件的「客户端整形」能力，在**不引入外部模型/密钥/出网、不破坏召回模式单一真源（`core/memagent/recallModes.ts`）、不破坏回显铁律（原样输出 `display.markdown`）**的前提下，补强纯逻辑层面的召回质量。覆盖 5 项能力（C1–C5），来源与论证见 [`specs/reports/dsh-hindsight-local-对比与借鉴-2026-11-14.md`](reports/dsh-hindsight-local-对比与借鉴-2026-11-14.md) §4（P0 可直接吸收）。
- **C1 时间表达式解析与时间窗加权**：新增 `src/shared/timeWindow.ts`（纯函数 + 单测），解析「昨天下午 / 3 天前 / 7am」等相对时间 → 本地时区时间戳 + `query_timestamp`；在 `agent.ts` 打分处作为**修正项**叠加（命中时间窗的记忆加权），**不新增第 6 个召回模式**；零命中时仍注入当前本地时间以诚实回答。
- **C2 确定性幂等写入**：`document_id=<session>:tN` + 内容 sha1 去重 + **失败绝不推进游标** + 429 指数退避抖动；补强 `pendingWrites.ts` / `sessionCollector.ts`，给 `WriteResult` 加 `cursor` / `content_hash`，实现断点续传，且不破坏现有「pending ≠ 成功」语义。
- **C3 标识符逐字保真与精确词加权**：路径/符号/ID 等标识符权重 3，CJK 二元组/英文词权重 1；在 `vector.ts` `tokenCoverage` 或 `forgetting.ts` 打分处叠加（本就词袋检索，成本极低）。
- **C4 注入内容 source 标记与采集侧过滤**：若启用自动注入，`recallPrelude.ts` 注入头带 source 标记；`sessionCollector.ts` 采集时三处过滤（跳过 `plugin:` / `source.kind`、剥离 `<memory-context>`）；当前不自动注入，先买保险。
- **C5 异步真实状态驱动 UI**：监控/审计页按 operation id 轮询真实状态、409「排队中」不算失败、定期对账，复用现有 `audit.jsonl` 事实源。**数据源为多来源只读审计**（`sync_*` / `schedule_run` / `memory_op` / `graft` / `gc` / `auto_bind`），按 `request_id` 取最新一条派生状态；**只读派生、不新增任何审计写入**；完成记录类审计只会判出「已完成/失败」，不从审计里凭空造「排队中」；无相关审计时整块不渲染（诚实空态）。
详情：任务拆分见 [`specs/tasks/RECALL-SHAPING.md`](../tasks/RECALL-SHAPING.md)；论证见 [`specs/reports/dsh-hindsight-local-对比与借鉴-2026-11-14.md`](../reports/dsh-hindsight-local-对比与借鉴-2026-11-14.md)。

## REQ-014 召回质量增强（P1 · 客户端整形改造项）
承接 REQ-013（P0 5 项）后，继续借鉴 dsh-hindsight-local 插件的客户端整形层，把其 P1 三项改造（原文回拼+新旧覆盖 / 保真声明强化 / 侧栏真实状态卡）折入本仓库，**遵守全部铁律红线**（不破坏召回模式单一真源、不破坏回显铁律、纯本地零出网、L0 密文不进检索/注入/摘录）。用户 2026-11-14 决策：T3（`source_excerpt` 原文摘录）做；T5（prelude 中性提示扩展）不做（不偏离 `recallPrelude.ts:4`）。覆盖 3 项能力（C6–C8）。
- **C6 召回结果「以最新为准」明示（回拼原文 + 新旧覆盖）**：用**影子向量探测**旧事（`hardFilter` 已全覆盖排除 `merged_into`/`deleted`，影子不会出现在命中里，故按影子 `sim ≥ 0.85` 反查其 `merged_into` 目标）把合并后的最新版补进 hits（零新字段，复用既有墓碑；至多 2 条，无影子命中时行为不变）；并加可选 `source_excerpt`（脱敏 ≤200 字，**L0 密文不进**），写入侧填充、召回拼装时摘要+原文片段双保真；命中卡对 superseded 项加中性标注「以最新版为准」，只加标注不改写正文。
- **C7 保真/免责声明强化（仅明细页 footer）**：把本机明细页 footer（`recallInsight.ts:868-874`）强化为完整保真声明（数字同源 / 以最新为准 / 不含令牌 / 不编造）。**明确不做** system prelude 中性提示扩展（不偏离 `recallPrelude.ts:4`「绝不注入话术」），聊天回显不加任何免责话术。
- **C8 侧栏真实状态卡（事件驱动 + 轻量轮询）**：复用既有 `hostCall` 通道拉取**真实可读**的 `collector:status` / `l0:pendingWrites` / `refine:state`，侧栏组件轻量轮询（`SHELL_STATUS_POLL_MS = 12_000`，落在 10–15s）展示「采集进行中 / 写入兜底 N 条待解冻 / 精炼队列 M 条」；读不到即不展示，不拿 0 或「空闲」冒充读数。同步面**如实声明不接入**：`sync:*` 全为主动触发或需会话的通道，没有被动状态通道，不伪造「同步中」。**不做** 25s 长轮询、**不做** 一键部署向导（Electron 自带服务，与 `AGENTS.md §0.1` 纯净度、打包纪律冲突）。
详情：任务拆分见 [`specs/tasks/RECALL-SHAPING-P1.md`](../tasks/RECALL-SHAPING-P1.md)；论证见 [`specs/reports/dsh-hindsight-local-对比与借鉴-2026-11-14.md`](../reports/dsh-hindsight-local-对比与借鉴-2026-11-14.md)。

## REQ-015 跨 Agent 会话共享与交接
在同一用户、同一台机器、同一 `project_id` 下，让 Agent A 的**记忆 + 会话上下文**在 Agent B 一次工具调用中直接接手，用户不需要重新介绍项目背景。复用现有 `Memory` / L0 / MCP / `project_id` 共享域，不新建第二个记忆库；新增“会话一等公民 + 交接层”。
- **会话实体**：新增 `sessions` / `session_turns`，稳定 `session_id`（优先源内原生 ID，否则 `source_agent + relative_path + workspace_root + first_user_turn_sha256`），保存标题、来源 Agent、起止时间、轮次数、摘要、可见性；不把完整原文灌进 `memories` 表。
- **采集**：在现有 `sessionCollector.ts` 上增加 `turns` 输出；`roles` 写记忆仍默认 `['user']`，`sessionRoles` 写会话默认 `['user','assistant']`；首批补 Qoder CN `.qoder-cn/projects` 与 Codex `.codex/sessions`，修正 DSH 会话 ID；不假设所有 Agent 都有稳定会话文件。
- **交接包**：新增 `handoff_context`，返回项目背景卡 + 已定决策 + 待办 + 关键文件 + 脱敏 `[S1]` 证据 + 告警；默认 2,500 tokens、上限 6,000。新增 `list_sessions` / `get_session` / `share_session`，工具总数 16 → 20；`recall_memory` 原语义不变。
- **隐私**：默认只共享摘要 + 最多 20 条脱敏片段；原文仅所有者本机 UI 解锁；MCP 永不返回 L0 原文；`private` / `project` / `team` 三档可见性；`share_session` 仅所有者或管理员。
- **触发**：MCP `handoff_context` 为主路径；WorkBuddy 钩子作为增强；其它宿主用“复制开场提示词”兜底；不做把 A 的会话文件写进 B 的原生会话克隆。
- **Phase 3 UI（2026-12-06 已实施）**：`sessions.html` 会话交接页（筛选/摘要/交接包预览与 token 估算/复制交接包与开场提示词/共享/重新总结/脱敏轮次）+ `session:coverage/handoff/share/summarize` IPC；Agent 接入页显示真实采集覆盖（来源 Agent/会话数/轮次数/最近采集），`project_share` 决定新采集会话默认可见性（全部开启=`project`，任一关闭=`private`，已有会话不追溯）；记忆页可选“来源会话”chip 跳到交接页。
- **自动触发边界**：仅 WorkBuddy 等已确认 hooks 协议的宿主注入 `session_handoff.mjs`（新会话首轮、失败 fail-open）；DSH 插件未确认 turn-start API，只提供 MCP + 复制提示词，不冒充自动注入。
- **实施**：Phase 0 源探测 → Phase 1 会话存储与采集 → Phase 2 摘要/交接/MCP → Phase 3 UI/钩子 → Phase 4 团队/跨设备（可选）。每步按 A 影响面回归 / B 效果验证 / C 变异验证三道闸门收尾。

> 状态：**Phase 1/2/3 已实施（2026-12-06）**。`sessions` / `session_turns`、采集器 `turns`、Qoder CN / Codex 源与 `session:list/get/status` IPC 已落地；Phase 2 的摘要（无 LLM 回退 `heuristic`）、项目背景卡、交接包与 4 个 MCP 工具（`list_sessions` / `get_session` / `handoff_context` / `share_session`）已接入 HTTP 8204 / TCP 8202，并完成权限、审计与预算裁剪；Phase 3 的会话交接页、IPC、接入覆盖、`project_share` 生效、记忆页来源会话 chip 与 WorkBuddy 首轮交接钩子已落地。P1/P2 又补了源健康度、保留期、`forget_session` 墓碑遗忘与 AES-256-GCM 跨设备 `.memsession.json` 导出/导入，并收紧 `handoff_context` 的 team/私有会话边界。Phase 4 中“团队摘要投影到记忆并复用同步”仍未实施，不得把未做的团队同步读成已交付。详细设计、影响面、原子任务与三道闸门见 [`specs/方案-跨Agent会话共享与交接-2026-12-06.md`](方案-跨Agent会话共享与交接-2026-12-06.md)；需求正文见 [`specs/需求规格书.md`](需求规格书.md) §19.27。
