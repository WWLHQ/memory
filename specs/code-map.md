---
status: draft
---

# 代码映射（REQ → 原型 / 文件 → 测试）

> 可追溯性基石：BUG 出现时，凭 REQ / TC 或红测试即可定位程序段。真实项目编码阶段按此结构为每个 REQ 维护「文件 → 函数 → 测试命令」。
> 首版仅映射「需求 → 原型 HTML / 规格文件」，代码段待编码阶段填充。

| REQ | 需求规格文件 | 对应原型 HTML | 代码段（文件 : 导出） |
|------|--------------|---------------|----------------------|
| REQ-001 | [需求规格书.md](需求规格书.md) | - | - |
| REQ-002 | [需求规格书_UI页面设计.md](需求规格书_UI页面设计.md) / [需求规格书_新增章节_十八_ID字段整理.md](需求规格书_新增章节_十八_ID字段整理.md) | - | - |
| REQ-003 | [需求规格书_Agent接入页字段级交互规格.md](需求规格书_Agent接入页字段级交互规格.md) | [Agent接入页_原型.html](design/ui/Agent接入页_原型.html) | 原子任务：[AGENT-ONBOARD.md](tasks/AGENT-ONBOARD.md)；**已全量跑通（T2+T9 逻辑 + T3~T8/T10 渲染 + T11 集成 + T12 E2E）**：
- 状态机 `src/agentOnboard/stateMachine.ts`(`transition`)
- 校验器 `src/agentOnboard/validators.ts`(`validateOnboard` R1–R10)
- 按端矩阵 `src/agentOnboard/formMatrix.ts`(`signalSourcesForForm`)
- UI 组件 `src/web/AgentOnboard/*.tsx`（AgentCard/OneClickOnboard/McpToolConfig/ChannelConfig/KeyMgmt/TestPanel/FormBadge/Gains）+ `theme.css`（逐条抄自原型）
- 服务层 `src/agentOnboard/service.ts`(`AgentOnboardService`：configure/testConnect/rotateKey/revokeKey/oneClickOnboard/revokeBind + 审计)
- 页面装配 `src/web/AgentOnboard/AgentOnboardPage.tsx` + `src/web/main.tsx` + `index.html`（Vite 构建，`npm run dev/build`）
- 测试 `src/**/__tests__/*.test.ts(x)`；命令 `npm run typecheck`（tsc strict）+ `npm run lint`（oxlint）+ `npm test`（vitest **149 文件 / 1754 例**，2026-11-04 41-T 轮实测；每批都变，以 `npm run verify:fast` 输出为准）+ `npm run test:e2e`（Playwright **22 个 spec / 106 例**，`ls e2e/*.spec.ts` 现查） |
| REQ-004 | [需求规格书_Agent界面内联记忆标识.md](需求规格书_Agent界面内联记忆标识.md)（**已作废**） | [Agent界面内联标识_原型.html](design/ui/Agent界面内联标识_原型.html)（历史原型，仅存档） | **已作废（批次59）**：用户决定不再做独立的「界面内联标识」UI，演示页与悬浮层整体删除——`src/web/InlineAttribution/`、`src/inlineAttribution/`、`src/types/inlineAttribution.ts`、`inlineattribution.html`、`floatattribution.html`、`e2e/inlineAttribution.spec.ts` 及 5 条 `floatAttribution:*` IPC（主进程/preload/ipcStorage/日志标签/Overview 悬浮层按钮）全部移除；`vite.config.ts` 同步删两个 input。原 §2.1「命中片段定位」能力**改造为方案 C**：由 `recall_memory` 回显承载（`src/core/memagent/hitHighlight.ts` 算 `matched_terms`/span，`recallInsight.ts` 在四段明细里高亮），见 [REQ-004 回显高亮](tasks/RECALL-HIGHLIGHT.md)。防回流：`phase5DHonesty.test.tsx` 断言目录/入口/按钮均已不存在。 |
| REQ-005 | [需求规格书_UI页面设计.md](需求规格书_UI页面设计.md) | [登录与首页_原型.html](design/ui/登录与首页_原型.html) / [index.html](design/ui/index.html) | 已落地（T1–T12）：`src/auth/hash.ts`（scrypt+防时序）/ `src/auth/login.ts`（锁定）/ `src/home/server.ts`（登录/注册/captcha/镜像审计）/ `src/home/dashboard.ts`（聚合）/ `src/web/Home/*`（TenantProvider/TopBar/Dashboard/LoginModal/HomePage）/ `src/web/Home/coreHome.ts`（内核账本实时四卡、真实同步态）/ `src/web/Home/useLoginMirror.ts`（后端镜像） |
| REQ-006 | [需求规格书_其余页面字段级交互规格.md](需求规格书_其余页面字段级交互规格.md) | [冲突裁决页_原型.html](design/ui/冲突裁决页_原型.html) | 已落地（P7 写入冲突裁决域，**与 42-C 的 sync §9.7 同步冲突裁决是不同域**）：`dispute.html`（vite input）→ `src/web/dispute/`（`DisputePage`/`DisputeQueue`/`DisputeVerdict` + `coreDispute.ts`(`DisputeCtx` 注入 + `getCtx()`)/`logic.ts`/`types.ts` + `useDisputeMirror`），消费内核 P7 写入冲突队列、选胜者、落 `conflict_resolve` 审计；测试 `src/web/dispute/__tests__/DisputePage.test.tsx`。 |
| REQ-007 | [需求规格书_内核API契约.md](需求规格书_内核API契约.md) | - | 原子任务：[CORE-AGENT.md](tasks/CORE-AGENT.md)。桌面主进程实际注入 **[fileStorage.ts](../../src/core/memagent/fileStorage.ts) FileStorage**（原子写 + fsync + 损坏 `.corrupt` 备份），见 `src/electron/main.ts`；`sqliteStorage.ts`（node:sqlite）保留为同接口实现但当前未注入。 |
| REQ-008 | [需求规格书_同步机制详细设计.md](需求规格书_同步机制详细设计.md) | - | 原子任务：[SYNC.md](tasks/SYNC.md)（[sync.ts](../../src/core/memagent/sync.ts) 内存 SyncHub + [pgSyncHub.ts](../../src/core/memagent/pgSyncHub.ts) PgSyncHub（pglite Postgres 中枢，§2 五表账本））。**已接入生产（批次42-A..42-D + 43-A 落地）**：`MemAgent.sync()` 在 `hub` 注入时真调 `syncUp`/`syncDown`（`agent.ts:394/406` `implemented:true`；上行 sha256 幂等 + 下行 since 增量 + `l0_skipped` 红线：L0 密文层不进同步上行），端壳 `main.ts` 装配持久化 `PgSyncHub`（`dataDir`=数据根 `sync-hub/`），8 条 `sync:*` IPC（push/pull/reconcile/conflicts 需会话、resolve 需管理员），`sync.html` 独立页提供立即同步/中枢对账/§9.7 裁决队列，43-A 每日全量对账定时调度只补缺不覆盖。**诚实降级保留**：`hub` 未注入时仍 `E_NOT_IMPLEMENTED` + `implemented:false`（`agent.ts:385`，不删、不假装）。**中枢形态（诚实声明）**：默认单机 pglite 进程内 Postgres（跨端同机中枢，零依赖）；**B4（批次B类 `0b729c9`）已落地可配置远端 PG**：设 `SYNC_HUB_PG_URL` 即接远端共享 Postgres（标准 PG 方言，pglite/pg 双后端同构，远端 path 需 `npm i pg` 且用户提供 PG 服务端，**本环境未端到端验证**）；**B1（批次B类 `0b729c9`）已落地多机硬过滤**：`SYNC_MULTI_TENANT=1` + `tenant.json` 规范三元组 → 中枢层跨机 `team_id` 伪造读写在 push/pull/reconcile 入口 fail-closed 拒绝。未设环境变量时行为与 42-B 完全一致（零变化）。 |
| REQ-009 | [需求规格书_大模型与净化生长页字段级交互规格.md](需求规格书_大模型与净化生长页字段级交互规格.md) | [净化生长与大模型_原型.html](design/ui/净化生长与大模型_原型.html) | 已落地（P14 自我净化与生长）：`growth.html`（vite input）→ `src/web/growth/`（`GrowthPage`/`GrowthPanels`/`DedupCards` + `coreGrowth.ts`/`logic.ts`/`spec.ts`(维度口径单一真源) + `useGrowthReal`/`useGrowthMirror`），消费内核召回/合并/精炼队列真实指标（非演示）；测试 `src/web/growth/__tests__/GrowthPage.test.tsx` + `growthDimsHonesty.test.tsx`（维度诚实）。 |
| REQ-010 | [需求规格书_新增章节_十七_遗忘机制与用户体验设计.md](需求规格书_新增章节_十七_遗忘机制与用户体验设计.md) | [故事线_原型.html](design/ui/故事线_原型.html) / [机制演示_原型.html](design/ui/机制演示_原型.html) | 已落地（P4 遗忘机制与用户体验）：`lifecycle.html`（vite input）→ `src/web/lifecycle/`（`LifecyclePage`/`LifecycleCard`/`ParamPanel` + `coreLifecycle.ts`(`toLifecycleRecord`/`coreListLifecycle`/`coreLifeOp`)/`lifecycleFilter.ts`/`logic.ts` + `useLifecycleMirror`），消费内核 `runForgettingCycle` 真实摘要/压缩计数与遗忘周期调度状态；测试 `src/web/lifecycle/__tests__/LifecyclePage.test.tsx` + `LifecycleCard.test.tsx`。 |
| REQ-011 | [需求规格书_日志记录页字段级交互规格.md](需求规格书_日志记录页字段级交互规格.md) | [日志记录页_原型.html](design/ui/日志记录页_原型.html) / [审计日志页_原型.html](design/ui/审计日志页_原型.html) | 已落地（P15 日志记录 + P11 审计日志）：`logs.html`（`LogsPage`/`LogCards`/`LogFilterBar` + `coreLogs.ts`(`coreLoadLogs`/`coreAuditChain`/`coreL0Browse`)/`logic.ts`，消费 `useSessionContext` 与动作日志镜像）+ `audit.html`（`AuditPage`/`AuditTable`/`FilterBar` + `coreAudit.ts`(`coreLoadAudit`)/`auditLink.ts` + `useAuditMirror`，读内核 `queryAudit` 全量真数据）；两者均 vite input；测试 `src/web/logs/__tests__/LogsPage.test.tsx` + `errorTargetHonesty.test.tsx`、`src/web/audit/__tests__/AuditPage.test.tsx` + `AuditTable.test.tsx`。 |
| REQ-012 | [需求规格书_检索页字段级交互规格.md](需求规格书_检索页字段级交互规格.md) | [检索页_原型.html](design/ui/检索页_原型.html) | 已落地：`retrieval.html`（vite input）→ `src/web/retrieval/`（`RetrievalPage`/`QueryBar`/`ResultList`/`ResultRow`/`ContextPanel`/`BudgetPanel`/`ModeBanner`/`AuditTrailCard` + `coreEngine.ts`(`coreEngine`/`coreReorderMemory`)/`logic.ts` + `useRetrieval`），消费内核 `recall`/`retrieve` 真实检索（含预算/上下文窗口/审计轨迹）；测试 `src/web/retrieval/__tests__/components.test.tsx`。 |

> 用法：测试红 → 查本表对应行 → 直抵原型/规格/代码段；或凭报错中的 REQ/TC 注释反查。

---

## 批次7：管理员权限 + 全链路动作日志（2026-10-30）

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 账号角色 / 内置 admin / 改密 / 团队分配 | `src/auth/loginService.ts`（`ADMIN_ACCOUNT`、`DEFAULT_ADMIN_PASSWORD`、`seedAdminAccount`、`listAccounts`、`setAccountRole`、`assignAccountTeam`、`changePassword`） | `src/auth/__tests__/admin.test.ts` |
| 管理 API + 会话角色 | `src/home/server.ts`（`/api/accounts`、`/api/accounts/update`、`/api/password`、`getSessionContext`、启动播种 `admin_seed` 审计） | `src/home/__tests__/admin.test.ts` |
| 敏感 IPC 管理员门禁 | `src/electron/main.ts` §6 `requireAdmin`（数据根变更/恢复、备份配置/选目录/立即备份）；`src/electron/ipcChannels.ts` 通道常量 | `npm run typecheck` + E2E（管理员/成员两态） |
| 渲染层会话与 UI 门禁 | `src/web/shared/session.ts`（`useSessionContext`）、`src/web/security/AccountAdminCard.tsx`、`src/web/security/accountsClient.ts`、`src/web/params/KbManagementCard.tsx`、`src/web/security/PwdPolicyCard.tsx`（`readOnly`） | `src/web/security/__tests__/SecurityPage.test.tsx` + `e2e/security.spec.ts` |
| 动作日志（格式/脱敏） | `src/shared/actionLog.ts`（`sanitizeActionDetail` / `createActionLogEntry` / `formatActionLine`） | `src/shared/__tests__/actionLog.test.ts` |
| 动作日志（主进程落盘/轮转） | `src/electron/actionLog.ts`（`initActionLog` / `actionLog` / `actionLogError` / `actionLogPath`）；`main.ts` §8 `registerLogIpc` | `src/electron/__tests__/actionLog.test.ts` |
| 动作日志（渲染层/宿主桥） | `src/web/shared/actionLog.ts`（`uiLog` + 自动捕获 click/submit/change/error/page_view；由 20 个页面入口 `import '../shared/actionLog.ts'` 安装）、`src/desktop/hostBridge.ts`（`hostLog` / `log:write`）、`src/electron/preload.ts` | `src/desktop/__tests__/hostBridge.test.ts` + E2E |
| 服务端动作日志 | `src/agentOnboard/server.ts`、`src/home/server.ts` 的 `onLog`（HTTP method/path/status/ms + 账号事件） | `src/home/__tests__/admin.test.ts`（home:http 断言） |
| 维护索引 | 根 `AGENTS.md`；`tools/code-index.mjs`（`npm run code:index -- --write`）→ `specs/code-index.generated.md`；`src/electron/main.ts` 顶部「文件地图」 | `npm run lint`（脚本本身）+ 人工核对 |


---

## 批次8：首页 L1–L6 关系图谱（2026-10-30）

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 图数据模型（账本 → 六层中心 + 记忆节点 + 成员/合并/冲突边） | `src/web/Home/layerGraph.ts`（`GRAPH_LAYERS`、`GRAPH_CATEGORIES`、`deriveLayerGraph`、`emptyLayerGraph`、`memoryLayerText`） | `src/web/Home/__tests__/layerGraph.test.ts`（15 例） |
| G3 隐私遮罩 | 同上 `privacyKind` / `masked`：cold/dormant 仅「冷记忆 · 尾号」，archived 仅「归档记忆 · 尾号」，不输出任何层原文 | 同上（冷/休眠/归档三态 + JSON 不含密文断言） |
| 确定性布局（黄金角环绕、稳定不抖动） | `src/web/Home/layerGraphLayout.ts`（`layoutLayerGraph`：六 hub 轨道 + 中央账本核 + 卫星 + spokes/edges） | `src/web/Home/__tests__/layerGraphLayout.test.ts`（7 例：确定性/边界/端点一致） |
| 交互面板（Obsidian 风格深色画布） | `src/web/Home/LayerGraphPanel.tsx` + `layerGraph.css`：六层筛选、搜索（仅匹配可见标签）、Ctrl/⌘+滚轮缩放、拖拽平移、双击复位、节点详情抽屉、刷新 | `src/web/Home/__tests__/LayerGraphPanel.test.tsx`（13 例） |
| 首页接线 | `src/web/Home/coreHome.ts`（`HomeFeedResult.graph`）、`src/web/main.tsx`（`loadFeed`/`refreshGraph`）、`HomePage.tsx`、`Dashboard.tsx`（登录后渲染，未登录不渲染） | `coreHome.test.ts` + `Dashboard.test.tsx` + `e2e/home.spec.ts` ⑦ |
| 动作日志（scope `home`） | `graph_zoom` / `graph_pan` / `graph_reset_view` / `graph_filter_layer` / `graph_node_open` / `graph_search`（只记 `query_len`+`hits`）/ `graph_search_clear` / `graph_refresh[_failed]` | 面板用例 + 手测 grep `actions.log` |

> 诚实边界：图只由真实内核 `Memory` 派生（无节点即六 hub 空态「内核账本暂无记忆 · 无演示节点」）；未接 LLM 时无 L2–L6 内容，节点只挂 L1，边仅来自真实 `merged_from/merged_into` 与 `conflict_id`；`truncated` 明确显示被裁节点数。

---

## 批次9：L0 加密授权查阅 + L1–L6 逐层生成/查重/嫁接（2026-10-30）

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 规则单一真源 | `src/core/memagent/layerRules.ts`：`LAYER_ORDER`、`LAYER_SPECS`、`DEDUP_THRESHOLDS`、`DEDUP_WEIGHTS[_NO_LLM]`、`L0_POLICY`、`MIN_MEANINGFUL_CHARS`、`sanitizeL1`、`meaningfulLength`、`checkLayerSpec`（**批次40 起另加 `DEPTH_CAP_BANDS`/`depthCapFor`/`targetLayers`/`layerBand`/`checkLayerSpecDetailed`/`headlineLayer`/`MIN_MEANINGFUL_WITHOUT_FACTS`，见批次40 小节**） | `src/core/memagent/__tests__/qualityGate.test.ts`（脱敏/门禁/规格）、`refine.test.ts`「每层生成规格」describe |
| L0→L1 质量门 | `src/core/memagent/qualityGate.ts`（`checkL0ToL1Quality`：空/占位/无信息量/过短拦截，规则引用 layerRules；**批次40-B 起 `QUALITY_GATE_VERSION=3` + 码 `short_low_signal`：有效字 <30 且无硬事实且无技术证据 → 入库即拒；批次63 升 `=4` + 码 `run_failure`：模型运行失败日志无正常对话 → 拒，见批次63 小节**） | 同上 |
| 逐层生成 → 校验 → 查重 → 嫁接停止 | `src/core/memagent/memories.ts`（`coreWrite`：L0 seal 前置、L1 本地脱敏、`makeLayerGenerator` 逐层、命中即 `graft_to/graft_layer` 并停止；目标只刷新 `grafted_from/confidence/version`） | `src/core/memagent/__tests__/refine.test.ts`、`contract.test.ts` |
| 五维查重与逐层阈值 | `src/core/memagent/dedup.ts`（`findDuplicate`、权重归一化、`DEDUP_THRESHOLDS`；**2026-12-01 起另加精确去重前哨 `normalizeExactKey`/`EXACT_DEDUP_MIN_KEY`/`digestNormalizedKey`/`memoryExactDigest`，见批次66 小节**） | `refine.test.ts`、`exactDedup.test.ts` |
| L0 密钥环与连续会话 | `src/core/memagent/l0vault.ts`（`L0Vault`：v2 信封、`admin_wrap`、一次性 grant、5min 空闲 + 60s 心跳、5 次错误 15min 锁、启动/锁屏/休眠/退出清理、全有或全无解密、幂等迁移 `sweep/onAppRestart/onSecurityLock/onExit`） | `src/core/memagent/__tests__/l0vault.test.ts` + `l0Kit.ts` |
| 加解密与包裹 | `src/core/memagent/crypto.ts`（`encryptL0WithKey/decryptL0WithKey`、`wrapSecret/unwrapSecret`、`deriveKek`、`generateDek`、`MASK`）；`types.ts`（L0 端壳端口/审计类型、graft 字段） | `l0vault.test.ts` + `qualityGate.test.ts` |
| 端壳 IPC（18 通道） | `src/electron/ipcChannels.ts`（`IPC.l0*`）→ `preload.ts`（`window.api.l0`）→ `src/desktop/hostBridge.ts`（`HostMethod`/`CHANNEL_TO_NATIVE`）→ `src/web/shared/l0Port.ts`（`HostL0Port/HostL0Admin`）→ `src/web/kernel.ts`（注入 MemAgent `l0*`） | `src/electron/__tests__/ipcChannels.test.ts`、`src/desktop/__tests__/hostBridge.test.ts` |
| 主进程编排 | `src/electron/main.ts`：`registerL0Ipc`（管理操作 `requireAdmin` + 会话归属校验）、`l0-keyring.json` 原子写、`onAppRestart`、30s `sweep`、`powerMonitor` 锁屏/休眠、退出清理、迁移前备份 `backups/l0-migrate-<ts>/` | 手测 + `npm run typecheck` |
| 管理 UI | `src/web/security/L0AdminCard.tsx`（状态/设置/轮换/写密钥/申请审批/发放/撤销）、`src/web/security/L0MigrateCard.tsx`（批次38：§4.4.6 旧数据迁移从管理卡拆出单独成卡）、`SecurityPage.tsx`、`coreSecurity.ts` | `src/web/security/__tests__/SecurityPage.test.tsx`、`__tests__/L0MigrateCard.test.tsx` 8 例 |
| 查阅 UI（连续会话） | `src/web/shared/useL0Session.ts`（解锁/1s 倒计时/60s 心跳仅可见+聚焦/到期自锁/`formatRemaining`）、`src/web/logs/LogCards.tsx`（`L0AuthCard`）、`src/web/memory/MemoryLayeredPage.tsx`（`l0-bar`） | `src/web/logs/__tests__/LogsPage.test.tsx`、`logic.test.ts` |
| 嫁接可视化 | `src/web/Home/layerGraph.ts`（`GraphEdgeKind='graft'`、`stats.grafts`）、`LayerGraphPanel.tsx`（橙色点线边/图例/抽屉/底部统计）、`layerGraph.css` | `src/web/Home/__tests__/layerGraph.test.ts` |
| 审计动作登记 | `src/web/audit/types.ts`、`logic.ts`（`ACTION_LABEL`）、`FilterBar.tsx`：`graft`、`memory_op`、`l0_view`、`l0_auth_*`、`security_change` | `src/web/audit/__tests__/*` |

> 诚实边界：L0 恒密文且不参与检索/查重；未接 LLM 只生成 L1（`refined_by=stub`）；纯浏览器无主进程 → 写入 `E_L0_LOCKED`；旧明文 L0 需管理员迁移（迁移前自动备份）。

---

## 批次10：噪声规则扩展 + 脱敏补齐 + 质量门旁路收口（2026-10-30）

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 元对话噪声（寒暄/询问/自述） | `src/core/memagent/qualityGate.ts`：`metaReplyReason`（按子句分类 + `hasTechEvidence` 实质证据放行）、`GREETING_RE`/`POLITE_RE`/`META_QUESTION_RE`/`IDENTITY_RE`/`CAPABILITY_*`/`EN_*`、`checkL0ToL1Quality` 在 `NOISE_PATTERNS` 之后调用 | `src/core/memagent/__tests__/qualityGate.test.ts`（批次10 describe）、`forgetting.test.ts` |
| 脱敏补齐（裸 IP/证件号/协议/认证） | `src/core/memagent/layerRules.ts`：`sanitizeL1` 九条按序规则——任意协议 URL、`Authorization/Proxy-Authorization/Cookie/Set-Cookie` 头、`curl -u/--user`、扩展 key=value（含 `session_id`/`client_secret`/`x-api-key`）、Bearer/JWT/`sk-`/`ghp_`/`xox`/`AKIA`、18/15 位证件号、电话/邮箱、IPv4(可带端口)/IPv6、姓名启发式；`crypto.ts`：`MASK.idcard`/`MASK.ip` | `refine.test.ts`（L1 清洗脱敏 describe） |
| 旁路收口①：手动编辑 | `src/web/memory/coreMemoryOps.ts`：`coreUpdateContent` 先过 `checkL0ToL1Quality`；拒绝时审计 `memory_op`(`filtered_l0_to_l1`,`source=manual_edit`)；通过时写脱敏文本 + 重算 `sha256`/`content_l{k}`/L1 `embedding`，L0 不动 | `src/web/memory/__tests__/coreMemoryOps.test.ts`、`MemoryPage.test.tsx` |
| 旁路收口②：自动摘要 | `src/core/memagent/forgetting.ts`：`buildSummary` 校验每个成员与聚合文本，`SummaryBuildResult = {ok:true} | {ok:false,reason} | null`；`runForgettingCycle` 统计 `summaries_filtered` 并在 `gc` 审计记 `summary_filter_reasons` | `src/core/memagent/__tests__/forgetting.test.ts` |

> 诚实边界（批次10）：元对话检测采用**保守子句启发式**——任一子句含实质证据（数字/代码符号/文件扩展名/非停用英文技术词）即整条放行，因此「你好，部署前请检查 nginx 超时配置」不会被误杀；不依赖 LLM，规则改动必须同步 `qualityGate.test.ts` 的正/反例。

---

## 批次11：MCP 聊天窗口记忆提示 + 成本单价（2026-10-30）

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 项目背景摘要 + 省量账 | `src/core/memagent/recallInsight.ts`：`selectRecallBackground`（pinned→类别→updated_at，≤5 条/160 字/300t）、`corpusTokens`、`computeRecallSavings`、`estTokens`（ceil(chars/2)） | `src/core/memagent/__tests__/recallInsight.test.ts` |
| 召回结果扩展 | `src/core/memagent/agent.ts`：`consideredIds` 防命中/背景重复；`preCapTokens` 硬熔断前快照；`RecallResult` 增 `scanned_memories/background/savings`；recall 审计记 `injected_tokens/saved_tokens/budget_trimmed_tokens` | 契约测试 + `recallInsight.test.ts`（含 budget-trim、空账本） |
| 累计与金额 | `recallInsight.ts`：`rollupRecalls`（本地零点今日 + 全部；旧审计只计次数并告警；**排除 `client=reflect_shadow` 内部召回与连续问号/编码损坏查询**）、`formatCny`、`normalizeUnitPrice`、`buildRecallHint`（七段：本次注入 + 今日累计消费 + 今日/全部次数；今日消费 = 今日真实注入合计，与本次同口径） | `recallInsight.test.ts`（今日消费单调、次数回归、内部召回排除）、`phase5FHonesty.test.tsx`、`coreEngine.realdata.test.ts`（三读取口过滤 shadow/损坏查询） |
| 反思抽样防自放大 | `reflectionShadow.ts`：候选排除 `client=reflect_shadow` 与只剩 `?` 的编码损坏查询；`homeDigest.ts`：内部召回不进首页次数/最近召回，脏查询隐藏 | `reflectionShadow.test.ts`（只抽样真实查询）、`web/Home/__tests__/coreHome.test.ts` |
| MCP 指令下发 + 工具 | `src/core/memagent/mcpSchema.ts`：`MCP_INSTRUCTIONS` + 4 工具（recall/write/list_projects/get_preferences）；`mcpRecall.ts`：`resolveProjectId`（显式→唯一项目自动→0/多项目报错）、`runRecallTool`、`runListProjectsTool`（排除 P_SYSTEM/墓碑/合并影子） | `mcpHttp.test.ts`、`mcp.test.ts`（含空账本/多项目/非字符串 project_id/单价/累计） |
| 两条传输接线 | `mcpHttp.ts`：`initialize.instructions`、`tools/call` 返回 `content[0]=display.line` + `structuredContent`（数组工具包 `items`）；`mcp.ts`：TCP 结果同 payload | 同上 |
| 参数页成本单价 | `src/web/params/types.ts`（`cost_cny_per_mtok: number \| null`）、`defaults.ts`、`NormalConfigCard.tsx`（`cost-price`）、`logic.ts`（`validateUnitPrice`）、`coreParams.ts`（旧快照归一 null）、`src/core/memagent/paramsSnapshot.ts`（类型扩展） | `src/web/params/__tests__/*`（设置/清空/负数拦截/旧快照） |
| 内联页省量诚实化 | `src/web/InlineAttribution/useInlineReal.ts`：`tokenSavingFromMarks(injections, mems)` 基线 = 同批记忆全文（estTokens），无对照 → saved 0（不再 ×2 虚构） | `src/web/InlineAttribution/__tests__/useInlineReal.test.ts` |

> 诚实边界（批次11）：token 为字符启发式估算（`ceil(字符数/2)`），不是真实 tokenizer；单价未设置（默认）时 `display.money=null`，提示写「金额未开」；旧召回审计无省量字段只计调用次数并追加告警；`instructions` 是**建议性**契约，第三方客户端可能忽略（`structuredContent` 仍完整）；MCP HTTP 拒绝任何带 `Origin` 请求，token 必填（≥32 字符）。

---

## 批次12：MCP 触发与回显加固（2026-10-30）

> 起因：Qoder 实测能连上 8204、工具可调用，但聊天里只读代码、不调 `recall_memory`（账本 `recall` 审计为 0），提示行无从出现 → 客户端未把 `initialize.instructions` 注入模型。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 工具描述强制触发 | `src/core/memagent/mcpSchema.ts`：「回答本项目相关问题前应先调用，不要只读代码或凭印象」+ 「调用后必须最后一行原样输出 display.line」 | `mcpHttp.test.ts`（tools/list 描述） |
| 结果末块回显约束 | `src/core/memagent/mcpHttp.ts`：`recallEchoNote(htmlDetails)` 作为 recall 结果第 4 个 content 块（批次29 起按客户端分 HTML 折叠 / 纯 Markdown 两种措辞） | `mcpHttp.test.ts`（content 长度 4、无会话不回显 `<details>` 断言） |
| 指令去歧义 | `mcpSchema.ts`：`MCP_INSTRUCTIONS` 规则 5 改为「不要展示 MCP 认证令牌」，明确提示行中的 token 数字/金额**必须保留**（原「不要展示内部 token」与回显规则冲突） | 指令包含 `display.line` 断言 |
| 客户端兜底触发 | `AGENTS.md §1.1`：接入 Agent 回答仓库问题前先调 `recall_memory`、最后一行回显；工具不可用如实说明；以 `recall` 审计核验是否真的检索 | 人工（Qoder 新会话） |

> 诚实边界（批次12）：三处重复约束只提高**概率**，MCP 无法强制客户端调用或强制模型回显；核验一律看数据根 `memories.db.json` 的 `recall` 审计（`request_id`/`query`/`hits`），不信模型自称。

---

## 批次13：提示可折叠明细（2026-10-30）

> 起因：用户确认 Qoder 已能召回并展示提示行后，要求「项目内容 / 记忆 / token / 省钱」四段可收起-展开，便于查阅。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 四段折叠明细 | `src/core/memagent/recallInsight.ts` 的 `buildRecallMarkdown`：HTML 版外层 `<details>`（summary = 提示行）+ 内层四段；**批次29 纯 Markdown 版**（`htmlDetails:false`，`**小节标题**` + 正文，零 HTML 标签、不转义）给只渲染 Markdown 的客户端（如 DSH 实测） | `recallInsight.test.ts`（5 对 `<details>`、转义、纯 Markdown 无标签断言、转义差异对照） |
| 数据同源 | `mcpRecall.ts`：`display.markdown` 与 `display.line` 由同一次 recall + 同一份 `recall` 审计累计生成；批次29 `clientSupportsHtmlDetails(client)` 白名单（批次41-Q 扩为 `{qoder, qoder-desktop-mcp-host}` → HTML 版，其余 fail-safe 纯 Markdown）；**批次32 起非 HTML 客户端默认只给一行摘要**（见批次32 段） | `mcpHttp.test.ts`（无会话紧凑档 / Qoder 会话 `<details>`）、`recallInsight.test.ts`（白名单含 41-Q 正反例 + 档位矩阵用例） |
| 传输下发 | `mcpHttp.ts`：`tools/call` 内容块 = `[display.line, 完整 JSON, display.markdown, recallEchoNote(mode)]`；批次32 起 `mode` 从**本次 payload 自己的 `display.mode`** 取（单一真源），TCP 8202 无 clientInfo → fail-safe 紧凑档 | `mcpHttp.test.ts`（长度 4、末块文案与档位一致）、`mcp.test.ts` |
| 回显策略 | `mcpSchema.ts`：`MCP_INSTRUCTIONS` 规则 2 与 `recall_memory` 描述改为格式中立——「服务端已按客户端适配格式（HTML 折叠或纯 Markdown），原样输出即可，不要自行添加 HTML 标签」 | 指令含 `display.markdown`/`display.line` 断言 |

> 诚实边界（批次13）：折叠依赖客户端渲染 HTML `<details>`（Qoder 基于 VS Code，预期支持；未渲染时模型按指令回退单行）。明细里的记忆内容为截断摘要（≤120 字/条），完整内容仍以 `structuredContent.hits` 为准。

---

## 批次14：触发措辞改为「优先」，保留回退（2026-10-30）

> 起因：Qoder 一轮提问（本地 23:31）有工具清单但只做了 7 次 Read/Grep——读的是 Qoder 自带 `~/.qoder-cn/projects/.../memory/*.md` 与仓库代码，账本无 `recall` 审计。用户要求不硬禁用本地检索，改为「优先使用我们的」。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 指令改优先级 | `src/core/memagent/mcpSchema.ts`：`MCP_INSTRUCTIONS` 规则 1「优先调用 recall_memory；本库未命中或工具不可用时再回退读代码/工作区笔记/客户端自带 memory」 | `mcpHttp.test.ts`/`mcp.test.ts`（指令含 `优先调用`、`回退`） |
| 工具描述改优先级 | 同上：`recall_memory` 描述「优先使用本工具…未命中或工具不可用时再回退读代码或客户端本地笔记（本地 memory 文件不是本记忆库）」 | `mcpHttp.test.ts`（tools/list 描述含 `优先使用本工具`、`回退`） |
| 客户端兜底同步 | `AGENTS.md §1.1`：优先调用 + 回退规则 + Qoder 本地 memory 不是本库 | 人工（Qoder 新会话） |

> 诚实边界（批次14）：优先级仍是建议性约束；模型偶发忽略时以 `recall` 审计判定（无审计 = 未调用），可按提示词显式点名工具。

---

## 批次15：MCP 客户端接入推广（2026-10-30）

> 起因：Qoder 实机已能回显「提示行 + 四段折叠」（批次13/14），用户要求把同一经验推广到其它已连接 Agent。结论：提示由服务端统一返回，客户端只差「注册端点 + 加载触发规则」。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 客户端配方单一真源 | `src/agentOnboard/mcpClients.ts`：端点 `127.0.0.1:8204/mcp`；10 家客户端的 serverKey/格式/条目风格/配置路径/触发规则/可写性；未知格式 `configPath=null` | `src/agentOnboard/__tests__/mcpClients.test.ts` |
| 真实状态探测 | 同上 `probeJsonConfig`/`probeTomlConfig`/`probeClientConfig`：`wired/missing_auth/missing_entry/conflict/invalid/no_config/manual`；TOML 支持 `[mcp_servers.<key>.http_headers]` 子表 | 同上（正常/冲突/坏文件/大小写头/子表） |
| 安全写入 | `mergeMcpJsonConfig`：保留其它服务器/字段/请求头，只补本条目；`conflict`/`invalid` 抛错；未变化 `changed=false`。`src/electron/mcpClients.ts` `wireMcpClient`：备份 `.bak-<ISO>` + tmp + rename；`scanMcpClients` 只读扫描不返回令牌 | `src/electron/__tests__/mcpClients.test.ts`（临时 home 真读真写） |
| IPC + 权限 | `src/electron/main.ts §6c`：`mcp:clients` 只读；`mcp:clientSnippet`/`mcp:clientWire` 走 `requireAdmin`；`mcp:client-wire` 动作日志不含令牌 | `ipcChannels.test.ts`（自检覆盖）+ E2E 启动 |
| 宿主桥 | `src/electron/preload.ts` 暴露 `api.mcpClients.{list,snippet,wire}`；`src/desktop/hostBridge.ts` 加 `mcp:clients/clientSnippet/clientWire` | 面板测试（native 直调） |
| UI | `src/web/AgentOnboard/McpClientsPanel.tsx`：真实状态徽标、复制片段、一键接入/补齐、刷新、管理员门禁、浏览器降级说明；复用原型类名，不新增 CSS | `src/web/AgentOnboard/__tests__/McpClientsPanel.test.tsx` |
| 调用方归因 | `RecallReq.client` + `agent.ts` 审计 `detail.client`；`mcpHttp.ts` 用 `initialize.clientInfo`（优先）/`User-Agent` 识别，`Mcp-Session-Id` 关联 | `mcpHttp.test.ts`（`Qoder/9.9.9`、`Cursor (UA)`） |
| 客户端触发规则 | 根目录 `CLAUDE.md`（`@AGENTS.md` + 优先调用/回显）；`AGENTS.md §1.1/§9` 同步 | 人工（Claude Code 新会话） |
| 审计证据升级（批次30） | `src/electron/mcpClients.ts` `applyRecallEvidence` + `scanMcpClients({recallEvidence})`：recall 审计 `detail.client` 按 `spec.id`/`auditClientIds` 匹配，manual/no_config/missing_entry/missing_auth → wired（note 注明「以审计为准」）；conflict/invalid 不升级；`main.ts §6c` 扫描时真查 `storage.queryAudit({action:'recall'})`（失败退回纯文件口径）；`McpClientSpec.auditClientIds`（deepseek-harness → `dsh-mcp-client`） | `src/electron/__tests__/mcpClients.test.ts`（批次30 五例：升级/不匹配不升级/conflict 保持/DSH 命中/空证据无影响） |
| LLM 精炼网关（批次31 建 → 批次32 多引擎 → 批次34 拨测与启用解耦，详见对应批次段） | `src/electron/llmGateway.ts`：批次31 建「主进程网关 + `llm:refine` 代理 + 层级提示词 + 密钥 0600」，批次32 把「双引擎分层互备」换成「N 引擎按最近拨测延时排队、逐个回退」 | `src/electron/__tests__/llmGateway.test.ts`（批次32 重写为 25 例）+ 实机 Ollama 验证（见批次32 手测报告） |

> 诚实边界（批次15，28-D 更新）：自动写入只覆盖结构稳定的 JSON 客户端（含 Trae CN、WorkBuddy `~/.workbuddy/mcp.json`）与 Codex（TOML）；Zcode（应用内表单/JSON，无文件路径）与 deepseek harness（随宿主 Qoder 下发）给手工说明/宿主委托；28-E 起 Zcode「复制片段」输出与 WorkBuddy 同构的 mcpServers JSON（可直接粘贴）。状态扫描按文件内容判定，不保证客户端进程已重载配置（需重启客户端）。提示能否被普通成员复制（含令牌）由管理员门禁控制；令牌绝不进日志。

---

## 批次16：登录即自动接入本机 Agent（2026-10-31）

> 起因：用户确认「登录后要第一时间扫描 Agent 并接入本机；异常时可点手动检测；接入成功自动加卡并写入 MCP；卡片要显示成功率/熔断/平均延时/租户」。批次16 把自动接入做成真实链路，移除内核模拟兜底。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 三路真扫合并 | `src/web/AgentOnboard/autoDiscovery.ts`：`hostScan:run`（进程/配置/MCP 注册表）+ `hostAgentDetect:run`（CLI/安装目录/开始菜单/配置/注册表卸载项）+ `mcp:clients`（客户端配置文件真读）；`Promise.allSettled` 允许单路失败，错误原文带出；同名 Agent 去重并保留两路证据 | `src/web/AgentOnboard/__tests__/autoDiscovery.test.ts` |
| 登录即接入流水线 | `src/web/AgentOnboard/autoOnboard.ts`：`runAutoOnboardOnLogin`（登录触发）/`runAutoOnboard`（手动检测/撤销重接）；自动建卡 → 后端 `/discover`（`auto_bind` 审计）→ MCP 自动写入 → 写 `agentOnboardState`（含 `discovered/installed/mcp/backendOk/seq`）；失败写 `agentOnboardFailure` 快照；同刻只跑一轮 | 页面测试（宿主 mock）+ 单测 |
| MCP 自动写入 | `autoDiscovery.ts` `autoWireMcpForAgents`：仅后端 CONNECTED（后端拨测未成功时以宿主命中为准）且 `writable && format=json`；管理员会话经 `mcp:clientWire`（主进程 `requireAdmin` 二次校验）；已 wired 计「已写入」，冲突/无法解析/无会话/非管理员如实记失败，TOML/未知格式记「需手工」 | `autoDiscovery.test.ts`（管理员/成员/无会话/冲突/TOML/去重） |
| 登录触发 | `src/web/Home/LoginModal.tsx`：登录成功传 `{role, sid, form}` 后台执行；结果写 localStorage，接入页经 `storage` 事件即时恢复 | `LoginModal.test.tsx` + 页面 storage 恢复测试 |
| 接入页接线 | `src/web/AgentOnboard/AgentOnboardPage.tsx`：自动接入徽章/撤销重接、失败提示 `data-testid="onboard-failure"` 指向「🔍 手动检测」、已安装列表、MCP 摘要 `data-testid="mcp-wire-summary"`、自动新增卡片、跨 iframe storage 同步 | `AgentOnboardPage.test.tsx` |
| 卡片真实指标 | `useBackendMirror.ts` `computeAgentStats`：`test` + `auto_bind` 计成功率；审计 `durationMs` 聚合 `avgRtt/lastRtt`；`refresh()` 在自动接入/测试/轮换后重拉 `/agents` + `/audit`；`AgentCard` 显示成功率/熔断/平均延时/租户（租户来自 `useSessionContext` 的 `/api/me`） | `coreReal.test.ts` + `AgentOnboardPage.test.tsx`（50% / OPEN / 200ms / ent/team） |

> 诚实边界（批次16）：纯浏览器/无宿主桥时自动接入**明确失败**（提示用桌面应用或手动检测），绝不使用内核模拟或伪造发现行；后端不可达时卡片指标显「—」，不估算；自动写 MCP 只覆盖已连通且结构稳定的 JSON 客户端，写入前备份，冲突/坏文件拒绝覆盖；`deepseek harness` 等无稳定配置路径的客户端只给手工说明。

---

## 批次17：打包清理 + 首页程序运行日志窗口（2026-10-31）

> 起因：用户要求「每次打包把上次的打包删除，别越攒越多占硬盘；找个页面加程序输出日志窗口，显示 3–5 行，有问题提示用户反馈」。日志窗口放首页（未登录也可见），数据来自真实 `actions.log` 尾读，不伪造行。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 打包清理旧产物 | `tools/package-builder.cjs`：构建前先把 `release/installer` 原子重命名为 `installer-<UTC 时间戳>-stale`（被占用则改用 `installer-<UTC 时间戳>` 输出，不动原目录）；**成功退出后**清理 `release/installer-*` 旧目录，保留本次产物（批次18 起同时清理旧便携包 `release/win-unpacked` 与 `release/builder`）；失败时把腾空的旧目录改回 `release/installer`；删除失败只告警不掩盖构建结果 | 人工（打包后 `release/` 只剩一份产物） |
| 日志尾读（主进程） | `src/electron/actionLog.ts` `tailActionLog(limit)`：默认 5、上限 50（`TAIL_MAX_LINES=50`，渲染层传更大值也被钳到 50）；从文件尾读 ≤128 KiB 块，按行切分；当前文件不足时回溯 `actions.log.1..N`；未初始化返回 `ok:false` 与原因 | `src/electron/__tests__/actionLog.test.ts`（未初始化/空文件/顺序/轮转/限幅） |
| 静默 IPC + 宿主桥 | `src/electron/ipcChannels.ts` `logTail='log:tail'`；`preload.ts` `api.log.tail`；`main.ts` `QUIET_IPC_CHANNELS`（尾读轮询不写一条 IPC 动作日志，避免刷盘挤掉真实错误）；`src/desktop/hostBridge.ts` `HostMethod='log:tail'` + `QUIET_METHODS` | `ipcChannels.test.ts` + `hostBridge` 相关测试 |
| 纯函数 | `src/web/Home/programLog.ts`：`parseProgramLogLine`（ISO/level/scope:action/rid/JSON）、`formatLogClock`（固定 UTC+08:00）、`countErrors`、`buildDiagnostics`、`copyText`（Clipboard API → execCommand 回退） | `src/web/Home/__tests__/programLog.test.ts` |
| 程序日志面板 | `src/web/Home/ProgramLogPanel.tsx`：固定高度常驻滚动窗口 + 「人话/原文」切换 + 刷新 + `⚠ N 条错误 + 📋 复制诊断信息` + 日志路径；无宿主桥时显示「非桌面壳环境」，绝不造行；批次17 在 `HomePage.tsx` 登录前后渲染，**批次19 起改由 `src/web/Logs/LogsPage.tsx` 顶部渲染**，样式从 `Home/theme.css` 迁至 `Logs/extras.css`；**批次24 起一次取最近 50 条真实 `actions.log`（`TAIL_MAX_LINES=50`）、默认人话视图**（`scope:action`/IPC 通道 → 中文标题与关键字段摘要，`programLogLabels.ts`），时间统一 UTC+08:00 | `src/web/Home/__tests__/ProgramLogPanel.test.tsx` + `HomePage.test.tsx`（首页不再渲染）+ `LogsPage.test.tsx` + `e2e/home.spec.ts` + `e2e/logs.spec.ts` |
| 规格/协作文档 | `specs/需求规格书.md §19.13`；`AGENTS.md §2/§3/§4/§9` | — |

> 诚实边界（批次17）：面板只展示真实 `actions.log`（含已轮转分片）；浏览器/无宿主桥时显式「不可用」，不 mock。尾读本身不写动作日志（`log:tail` 静默），刷新/复制仍记 `ui:*`。批次17 的清理范围仅 `release/installer-*`；**批次18 起成功打包同时删除旧便携包 `release/win-unpacked` 与 `release/builder` 残留**（见下节）。若安装包目录被运行中程序占用则重命名失败、保留原目录并改用时间戳输出，清理失败只告警。

---

## 批次18：接入页启动自动补扫 + 只保留最新程序（2026-10-31）

> 起因：用户反馈「agent 接入配置页启动后不会自动扫描并接入」与「只保留最新程序，容易引起误导」。前者因自动接入只挂在**表单登录成功**事件上，应用重启恢复会话或直接打开接入页时没有登录事件；后者因 `release/win-unpacked`（旧便携包）与 `release/builder` 残留长期留存，用户误启动旧版后看不到首页 L1–L6 图谱/程序日志。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 接入页启动补扫 | `src/web/AgentOnboard/AgentOnboardPage.tsx`：挂载后若 `session.sid` 存在且 `session.loading=false`，且本次登录会话还没扫过，自动执行 `runPipeline('auto')`；`useRef` 保证单次；`inFlight` 与登录触发互斥。**批次33-A 去重口径**：`autoOnboard.ts` 的 `ONBOARD_AUTOSCAN_KEY='agentOnboardAutoScanSid'` + `hasAutoScannedSession/markAutoScannedSession/clearAutoScannedSession`（`sessionStorage`，无则退回 `localStorage`）；`runAutoOnboard` 对 `trigger=login/auto` **起扫即标记**（失败也标），`resetAutoOnboardState()` 三清；「手动检测 / 撤销重接」不受标记约束 | `AgentOnboardPage.test.tsx`（补扫成功 / 已扫过不重扫 / 换 sid 仍扫且起扫即记账 / 无会话门禁）+ `__tests__/autoScanSession.test.ts`（标记落 sessionStorage、按 sid 判定、清除、reset 三清） |
| 触发来源 | `src/web/AgentOnboard/autoOnboard.ts`：`trigger` 增加 `'auto'`，审计 `onboarding:scan` 的 `trigger=auto` 区分登录/手动/重接 | 同页测试 + `autoOnboard` 单测 |
| 只保留最新程序 | `tools/package-builder.cjs`：成功打包后除 `release/installer-*` 外，同时删除旧便携包 `release/win-unpacked` 与 `release/builder` 残留；删除失败只告警，不影响本次产物 | 人工（打包后 `release/` 只剩 `installer/`） |
| 规格/协作文档 | `specs/需求规格书.md §19.14`、`§19.9`、`§19.13`；`AGENTS.md §9` | — |

> 诚实边界（批次18，批次33-A 更新）：补扫只在本机有真实会话时执行（`session:realpage`），无会话仍走登录门禁，绝不匿名扫描；「本次登录已扫」标记落在 sessionStorage，因此同一窗口切页不再重扫，**关掉窗口/重启后标记消失 → 恢复会话仍补扫一轮**；标记为「起扫即记」，本轮失败也只给一次原因，重扫请点「🔍 手动检测」。纯浏览器/无宿主桥仍如实失败并提示「🔍 手动检测」。清理只发生在**打包成功后**，构建失败保留可回退产物；运行中的旧实例目录若被占用，删除失败只告警。

---

## 批次19：接入卡片统一格式 + 程序运行日志迁至日志记录页（2026-10-31）

> 起因：用户反馈扫描卡片的状态/撤销按钮在卡片底部、与 badge/名称不在同一行，要求所有接入卡片统一格式；同时要求把首页的程序运行日志卡片移到日志记录页。另按用户要求：打包前强制关闭已打开的旧实例，保证只留最新程序。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 发现/已安装卡片统一格式 | `src/web/AgentOnboard/OneClickOnboard.tsx`：`.found.found-card` 两行结构 —— `.found-head`（badge + 名称 + 右侧 `.found-actions`：状态 pill / 撤销 / 新增接入卡片）与 `.found-meta`（信号 / 来源 / 版本）；`theme.css` 新增 `.found-card/.found-head/.found-actions/.found-meta`（仅作用域内，MCP 客户端行 `#mcp-client-rows .found` 保持原单行） | `components.test.tsx`（首行含 badge/名称/状态、撤销按钮在首行、已安装卡片同构） |
| 程序运行日志迁移 | `src/web/Home/HomePage.tsx` 移除 `ProgramLogPanel`；`src/web/Logs/LogsPage.tsx` 在标题下方渲染；`.program-log*` 样式从 `Home/theme.css` 迁到 `Logs/extras.css` | `HomePage.test.tsx`（首页无 `#programLog`）+ `LogsPage.test.tsx` + `ProgramLogPanel.test.tsx` + `e2e/home.spec.ts` + `e2e/logs.spec.ts` |
| 打包前强制关闭旧实例 | `tools/package-builder.cjs` `killReleaseProcesses()`：匹配 `ExecutablePath` 位于本仓库 `release/` 下的进程并 `Stop-Process -Force`，失败只告警；旧目录重命名 3 次重试，仍占用则先输出时间戳目录，**构建成功后自动收口回 `release/installer`** | 人工（打包后 `release/` 只剩本次 `installer`） |
| 规格/协作文档 | `specs/需求规格书.md §19.13/§19.15`；`AGENTS.md §3/§4/§9` | — |

> 诚实边界（批次19）：卡片只调整布局，数据与交互（`onUnbind` / `onAddCardForInstalled`）不变；日志面板逻辑不动，仅更换渲染页面与 CSS 归属；纯浏览器仍如实显示「非桌面壳环境」。强制关闭只针对本仓库 `release/` 内的进程，不碰系统安装版与其它应用；瞬时 EPERM 若在构建后仍存在，才保留时间戳目录并告警。

---

## 批次20：可读可维护性收口 + 索引门禁（2026-10-31）

> 起因：用户要求「程序的可读可维护性做优化；程序每做完一个功能都要建索引」。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 接入卡片单一外壳 | `src/web/AgentOnboard/OneClickOnboard.tsx` 提取内部 `FoundCard`：首行 badge + 名称 + 右侧操作、次行元信息；发现卡片与已安装卡片共用，避免格式漂移；DOM 类名与 `data-*` 不变 | `components.test.tsx`（既有两行结构与同构断言） |
| 索引新鲜度门禁 | `tools/code-index.mjs` 新增 `--check`（索引与源码不一致退出码 1）；`package.json` 新增 `code:index:check`，`verify:fast` 内置检查；`prepackage` / `prepackage:win` 打包前自动 `--write` | `npm run code:index:check`；`npm run verify:fast` |
| 规格/协作文档 | `AGENTS.md §2/§8`「功能完成即建索引」；`specs/需求规格书.md §19.15`；`specs/MANUAL-TEST.md §3.8/§7` | — |

> 诚实边界（批次20）：本批次只收敛结构并增加索引门禁，不改任何可见行为与数据路径；索引检查失败只表示文档过期，需运行 `npm run code:index -- --write`，不代表业务失败。

---

## 批次21：接入指标可解释 + 测试回执诚实化 + MCP 面板收敛（2026-10-31）

> 起因：用户反馈「接入卡片要输出连通成功率/平均延时」「测试显示『本地校验（未上后端）』是什么意思」「MCP 刷新状态无效果、各状态怎么处理、复制片段与一键接入怎么用、未扫描到的 Cursor/Gemini CLI 不要显示」。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 指标稳定输出 | `src/agentOnboard/service.ts`：真实拨测 `card.lastTest` 与 `test` 审计带 `durationMs`；`auto_bind` 已带 `durationMs`。`useBackendMirror.ts` `computeAgentStats(entries, cards)`：审计不可读时用 `/agents` 卡片 `lastTest`（含真实耗时）兜底，全部后端卡片建条目（0 样本可区分）；并发重拉用 `loadSeq` 只认最后一次。`AgentOnboardPage.tsx` `refreshStats()` 在自动接入/测试/轮换/新增卡片/窗口聚焦后立即并延迟重拉（800/2400ms），覆盖审计落盘竞态 | `coreReal.test.ts`（兜底/0 样本/不重复计数）+ 页面测试 |
| 指标来源可解释 | `AgentCard.tsx`：成功率 `title` 给出「N 次尝试 / M 次通过」；新增 `[data-metric-src]` 说明「指标来源：接入审计 …」或「暂无连通样本：接入后自动拨测或点测试」；`theme.css` `.metric-src` | `AgentCard.test.tsx`（既有）+ 页面渲染 |
| 测试回执诚实化 | `TestPanel.tsx`：未测试 → `尚未测试 · 点「▶ 测试接入」`；后端不可达 → `后端不可达 · 本次未验证`；失败/无回执 → `未生成审计回执 · 本次未验证` 并展示真实原因；只有真实 `request_id` 才可点开审计。`AgentOnboardPage.tsx` 证据补 `ok/reason` | `components.test.tsx` + `AgentOnboardPage.test.tsx` |
| MCP 刷新反馈 | `McpClientsPanel.tsx`：扫描中按钮显示「扫描中…」并禁用；扫描成功回显「已重新扫描：检出 N 个已安装客户端 · HH:mm:ss（UTC+08:00）」；顶部增加「上次扫描」时间 pill；扫描失败如实报错 | `McpClientsPanel.test.tsx` |
| 只显示已安装客户端 | 同上：`rows = scan.clients.filter(r => r.installed)`；扫描成功但为空 → 诚实空态；浏览器模式不列任何客户端（无法扫描），不再用配置清单占位 | 同上（含 Cursor 未安装不显示） |
| 状态处理与操作说明 | 同上：每个状态给出「建议：…」处理指引（已接入/缺令牌/未配置/冲突/无法解析/无配置/需手工）；面板明示「复制片段=含令牌片段手工粘贴」「一键接入=管理员备份后合并写入，仅 JSON」；JSON 客户端才显示一键写入 | 同上（状态标签/按钮禁用保持不变） |
| 打包收口兜底 | `tools/package-builder.cjs`：新增 `moveDir()`，rename 3 次重试仍失败则退化为复制+删除（本机宿主句柄使目录 rename 恒 EPERM，实测复制/删除正常）；用于构建成功收口与失败恢复两条路径 | 人工（打包后 `release/` 只剩 `installer/`）；批次21 实测走复制分支成功 |

> 诚实边界（批次21）：指标仍只来自真实审计 `/audit` 或 `/agents.lastTest`，无样本一律「—」并解释原因，不做估算；延迟为服务端真实拨测耗时（`Date.now` 差值），不含客户端排队。测试未拿到后端回执时不显示可点击的 request_id。MCP 面板只扫描已知客户端配方（10 家），未安装的不显示也不代表不存在其它客户端；浏览器模式无法扫描，如实说明。打包收口若复制也失败（如磁盘不足），产物仍留在时间戳目录并告警，不会静默丢包。

---

## 批次22：卡片指标样本纠偏 + 测试说明 + MCP 一键适配 + 登录后端诊断（2026-10-31）

> 起因：用户反馈「DeepSeek harness / Claude Code / Codex 连通成功率一直出不来」「测试接入要不要逐个手点、不点有没有影响」「MCP 客户端能否一键适配、卡片大小统一」「Web 端登录提示登录后端未启动（localhost:8201）」。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 指标样本纠偏 | `useBackendMirror.ts`：旧版 `auto_bind` 审计没有 `status/result`，过去被当作失败尝试拉低成功率——现只有带结果字段的样本才计入 `tests/passed`；`durationMs` 缺失时不计入延时均值。新增 `normalizeAgentKey()`（去首尾空白、压缩连续空白、小写）与 `statsForAgent()`，把宿主扫描名（`deepseek harness`）与后端卡片名（`DeepSeek harness`/`deepseek-harness`）归并到同一统计键，避免名字大小写/空格差异导致静默「—」 | `coreReal.test.ts`（旧样本排除 / lastTest 补样本 / 名字归一合并 / 延时补齐） |
| 指标兜底 | 同一函数：后端卡片 `lastTest`（含服务端真实耗时）在审计缺样本时补齐一次「测试/通过/延时」；`AgentOnboardPage.tsx` 的 `failureReasons`、`stats` 查找统一走 `normalizeAgentKey` | 同上 + `AgentOnboardPage.test.tsx` |
| 指标未加载说明 | `AgentCard.tsx`：完全拿不到统计时不再只显示「—」，改为 `[data-metric-missing]`「指标未加载：本机接入后端未返回该 Agent 的审计样本…」；0 样本文案改为「登录自动接入会自动拨测一次；也可点『▶ 测试接入』立即生成」。页面顶部新增 `data-testid="card-metric-note"` 说明 | `AgentCard.test.tsx` + 页面渲染 |
| 测试用途说明 | `TestPanel.tsx` 新增 `[data-test-hint]`：测试=真实拨测并写审计（生成 request_id 与耗时）；登录自动接入已自动拨测，不必逐张手点；手动测试用于复查/排障，不点不影响接入与指标 | `components.test.tsx` |
| MCP 一键适配 | `McpClientsPanel.tsx`：面板级 `⚡ 一键适配全部（N）`（仅管理员、扫描完成后可用）对全部可写 JSON 客户端顺序 `mcp:clientWire`，逐个进度提示，结束汇总「写入 N / 已是最新 M / 失败 …」并自动刷新；单行「一键接入」保留用于个别重试 | `McpClientsPanel.test.tsx`（批量写入 + 已是最新计数） |
| MCP 卡片统一尺寸 | `theme.css`：`#mcp-client-rows` 改为 `repeat(auto-fill,minmax(340px,1fr))` 网格，行卡片 `min-height:172px`、按钮组 `margin-top:auto` 底部对齐；路径右对齐换行 | 页面渲染（人工） |
| 登录后端诊断 | `src/home/server.ts`：新增 `GET /api/health`；Origin 拒绝时写 `origin_rejected` 日志（home/onboarding 两个服务都记，含 origin/method/path）。`useLoginMirror.ts` 新增 `probeBackendReachable()`（`mode:'no-cors'` 探测：403 也 resolve，只有服务真的不可达才 reject），失败原因新增 `origin_blocked`；`LoginModal.tsx` 分文案提示「后端在线但来源不被信任」vs「后端未响应」 | `server.test.ts`（health + 日志）+ `useLoginMirror.test.tsx`（origin_blocked） |
| 开发态端口对齐 | `tools/dev-backend.mjs` 默认端口 8200 → 8201（对齐 `HOME_BASE`）；`package.json` 新增 `npm run dev:backend`；`vite.config.ts` 固定 `127.0.0.1:5180` + `strictPort`（不再静默漂移到白名单外端口）；`src/electron/main.ts` 未打包态传 `allowDevOrigins: !app.isPackaged`（仅开发调试放行，安装包不放宽） | 人工（`npm run dev` + `npm run dev:backend`） |

> 诚实边界（批次22）：成功率/延时仍只统计真实样本（`test` + 有结果的 `auto_bind` + 卡片 `lastTest`），不做估算；名字归一只做大小写/空白容错，不跨 Agent 猜测。手动测试仍是唯一能立即补样本的入口，自动拨测只在登录自动接入/重接时发生。`⚡ 一键适配全部` 仍只处理可写 JSON 客户端（Qoder CN / Claude Code / Cursor 等），TOML（Codex）与无稳定配置的客户端只给复制片段/手工说明；写入前备份，冲突/坏文件拒绝覆盖。`/api/health` 只证明本机 8201 有服务响应，不代表账号会话有效；`origin_blocked` 提示不等于放行，安装包仍按白名单拒绝未知来源。

---

## 批次23：开发态登录一键启动 + 效果证据迁首页 + MCP 一键适配全覆盖（2026-10-31）

> 起因：用户反馈 ① Web 端登录提示「登录后端未响应（localhost:8201）」；② 效果证据四卡应从 Agent 接入页移到首页关系图谱上方；③ MCP「一键适配全部」不可点击，要求真正一键自动适配，并给无法接入的客户端具体设置指引。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 开发态一键启动 | 新增 `tools/dev.mjs`：探活 8201（`Origin: http://127.0.0.1:5180`）→ 兼容则复用，否则拉起 `tools/dev-backend.mjs` → 启动 Vite（`vite/package.json` 定位 bin）；Vite 退出统一收尾。`tools/dev-backend.mjs` 默认 8201、监听 127.0.0.1、EADDRINUSE 明示占用进程；`package.json` 的 `dev` 指向 `node tools/dev.mjs` | 人工（dev-origin 200 / 其它来源 403；8201 被桌面端占用时当时提示关闭，**批次24 已改为自动换备用端口**，见下一节）|
| 效果证据迁首页 | `coreHome.ts` 的 `HomeFeedResult` 新增 `effectGains`（`computeOnboardGains` 真实聚合，存储不可用时 `emptyOnboardGains`）；`main.tsx` 状态与三处刷新回填；`Dashboard.tsx` 在 `#layerGraph` 前渲染 `#effectEvidence`（`Gains id="effectGains"`）；`AgentOnboardPage.tsx` 移除四卡与 gains 状态；`Gains.tsx` 支持 `id` 避免重复；`AgentOnboard/theme.css` 删除失效 `.gains/.gain` | `coreHome.test.ts`（真实值/空账本/损坏存储）、`Dashboard.test.tsx`（四卡在 `#gains` 与 `#effectGains` 独立、位于 `#layerGraph` 之前）、`AgentOnboardPage.test.tsx`（接入页无 `#gains`）、E2E `home.spec.ts` / `app.spec.ts` |
| MCP 配置合并扩展 | `src/agentOnboard/mcpClients.ts`：新增 `mergeMcpTomlConfig`（新建段 / 保留其它段 / `http_headers` 子表与内联表 / 缺令牌补齐 / 冲突拒绝 / 幂等 / 保留 CRLF）；`connectHint` 覆盖 10 个客户端；Codex/Gemini/Qwen 改为 `writable`；`src/electron/mcpClients.ts` 按 `format` 分派 JSON/TOML 合并 | `agentOnboard/__tests__/mcpClients.test.ts`（TOML 6 例 + 配方可写性）、`electron/__tests__/mcpClients.test.ts`（Codex 新建/幂等/保留/冲突/手工客户端拒绝） |
| 一键适配真正可用 | `McpClientsPanel.tsx`：按钮只在无管理员/扫描中/浏览器模式/无已安装客户端时禁用；`wireAll` 先顺序自动写入全部可写客户端，再为未接通的其余客户端调用 `mcp:clientSnippet` 生成片段；文案回显「自动 N + 片段 K」与逐项失败原因；`canWire` 排除 wired/conflict/invalid；行内按钮覆盖 TOML | `McpClientsPanel.test.tsx`（批量自动 3 + 片段 1 / 全部已接入仍可生成片段 / 成员禁用）、`autoDiscovery.test.ts`（TOML 自动写入、冲突拒绝、无路径转手工） |
| 接通指引 | `McpClientsPanel.tsx` 的 `guideFor(row, endpoint)`：按状态给出具体菜单路径/配置文件、serverKey、端点、当前 URL 与修复步骤（冲突→改指端点或删条目→刷新→一键接入；无法解析→先修语法；手工→按 `connectHint` 添加 HTTP MCP）；行内 `data-testid="guide-<id>"` 展示 | `McpClientsPanel.test.tsx`（Codex 路径、Trae 菜单、Cursor 冲突、WorkBuddy 解析错误 + 刷新） |

> 诚实边界（批次23）：`npm run dev` 只解决浏览器开发态登录；8201 被安装版桌面端占用且来源不允许 5180 时**批次24 起自动改用备用端口**（不再需要关闭桌面端）。效果证据四卡只统计真实召回审计与记忆主表，无样本「—」、无单价不估算。MCP 自动写入覆盖结构稳定的 JSON/TOML 客户端（28-D 起含 WorkBuddy `~/.workbuddy/mcp.json`）；Zcode（应用内部存储）与 deepseek harness（宿主下发）只给手工指引/宿主委托（28-E 起 Zcode 片段为可粘贴 mcpServers JSON）；冲突/无法解析/超 8 MiB 一律拒绝覆盖；令牌只在片段中一次性下发，绝不进日志/审计。

---

## 批次24：日志人话化 + 列表分页/列宽固化 + 遗留账本清理 + 层级生成时间 + 开发态端口回退（2026-10-31）

> 起因：用户 5 条反馈 —— ① 没接大模型为何 L2–L6 有数据；② 每条记忆要不要带入库日期与每层生成日期（拍板：口径2，单个层级生成时间）；③ 程序运行日志全是代码看不懂的，需要上下滚动条；④ 日志记录页/审计日志页要分页 + 可调表头宽度并固化；⑤ Web 端登录报「本机登录后端在线，但当前页面来源未被信任」。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 程序运行日志人话化（③） | 新增 `src/web/Home/programLogLabels.ts`（`SCOPE_LABEL`/`ACTION_LABEL`/`CHANNEL_LABEL`/`NOTE_KEYS` → `actionTitle`、`detailNote`、`humanizeProgramLog`）；`ProgramLogPanel.tsx` 默认「人话」视图 + 「原文」切换（`pl-mode-human`/`pl-mode-raw`），中文标题后同排保留原始 `scope:action` 便于 grep；正文区固定 240px **常驻上下滚动条**（`Logs/extras.css` 的 `.pl-body{overflow-y:scroll}`），用户上滚看历史时不被新日志拽走（重新滚回底部恢复自动跟随，无单独按钮）；主进程 `tailActionLog` 窗口 20 → **50** 条（`src/electron/actionLog.ts` 的 `TAIL_MAX_LINES`，`main.ts` §7 注释同步） | `programLogLabels.test.ts`（动作/通道翻译、未收录动作回落、字段优先级与截断、脱敏字段不显示）、`ProgramLogPanel.test.tsx`（一次取 50、人话/原文切换、上滚不抢回底部、空/读失败/刷新/诊断复制）、`actionLog.test.ts`（`limit` 钳制 1..50） |
| 分页 + 列宽固化（④） | 新增 `src/web/shared/paginate.ts`（10/20/50/100，默认 10，越界钳制）、`src/web/shared/PageNav.tsx`、`src/web/shared/useColWidths.tsx`（拖把手 + localStorage 固化 + 恢复默认，`MIN_COL_WIDTH=30`）、`src/web/shared/tableResize.css`；`LogsPage.tsx`/`LogCards.tsx`（键 `logsColWidths`，7 列）与 `AuditPage.tsx`/`AuditTable.tsx`（键 `auditColWidths`，9 列）卡片流改表格 + 表头 + 分页；链式视图进入时重置到第 1 页 | `paginate.test.ts`（默认档位/越界钳制/空列表/偏移连续）、`useColWidths.test.tsx`（缺键/坏 JSON/短数组/非法项回落、写盘异常吞掉、拖拽固化、重挂载保持、恢复默认、只动目标列）、`LogsPage.test.tsx`（每页 10 行 + 翻页行号连续 + 跳页/档位 + 过滤后回有效页 + 列宽固化与恢复）、`AuditPage.test.tsx`（分页、链式视图分页、表头宽度固化） |
| 遗留账本清理（①） | 新增 `src/core/memagent/legacyLayers.ts`（`isStubDeepLayered` 判定「带任一 L2–L6 正文且 `refined_by!=='llm'`」/`scanStubLayers` 只读预览/`demoteStubLayers` 降级回真实 L1：清空 stub 的 L2–L6 与 `layer_specs`、重算 sha256、**向量原样保留**（本机 986 条脏行实测 `cosine(embedding, embedSync(content_l1)) = 1.000`，旧向量本就按 L1 生成）、写 `security_change` 审计 `detail.op='legacy_layer_demote'`）→ `ipcChannels.ts` `legacyScan/legacyDemote` → `main.ts` §6c `registerLegacyIpc`（scan 需会话、demote 需管理员 + `backupBeforeKernelChange` 强制先备份）→ `preload.ts` / `desktop/hostBridge.ts` → 新增 `src/web/security/LegacyLedgerCard.tsx`（管理员进入自动预览、二次确认、回执与样本 id） | `legacyLayers.test.ts`（只命中非 llm 的深层行、真实 LLM 产物与纯 L1 行不碰、缺 L1 跳过、向量原样保留且无向量行不新建、重跑幂等、审计成对）、`LegacyLedgerCard.test.tsx`（浏览器不可用/非管理员不扫/预览回执/确认执行/取消/干净账本/主进程拒绝/IPC 未注册）、`SecurityPage.test.tsx`（第五区块挂载） |
| 层级生成时间（②口径2） | 内核 `types.ts` `Memory.layers_generated_at?: number`，写入落层（`memories.ts`）、合并摘要（`forgetting.ts`）、手动改写（`coreMemoryOps.ts` 视为重新生成层级）打戳；页面 `types.ts` `MemoryRecord.layers_generated_at?: string`（`toRecord` 转 ISO，**缺字段不拿 `created_at` 冒充**）；新增 `src/web/shared/layerTime.ts`（`fmtLayerGen` / `LAYER_GEN_UNRECORDED`），记忆行、层级列表、抽屉、层级详情页展示；抽屉「创建/更新」也改走本地时区（`MemoryDrawer.tsx` 的 `localTime()`），不再直接显示账本里的 UTC ISO | `layerTime.test.ts`（未记录/整档/日档/畸形串原样）、`refine.test.ts`（只落 L1 与全合规都打戳）、`forgetting.test.ts`（AC-09 摘要打戳）、`coreMemoryOps.test.ts`（映射与改写刷新） |
| 开发态端口回退（⑤） | `tools/dev.mjs`：探活默认端口→兼容则复用；**有服务但不信 5180 来源**时改用备用端口（8211→8215，`net` 真探空闲）另起 `allowDevOrigins` 登录服务，置 `DEV_NO_OPEN=1` 并 `vite --open /overview.html?backend=…&agentBackend=…` 直接开受信地址；无可用端口如实声明不起后端。`tools/dev-backend.mjs` 支持 `PORT=` 并提示非默认端口需带 `?backend=`；`vite.config.ts` 的 `server.open` 尊重 `DEV_NO_OPEN`；`LoginModal.tsx` 两条失败文案改为真实指引（不硬编码端口，仍过 `backend.test.ts` 字面量扫描） | `backend.test.ts`（src/web 端口字面量扫描，含新文案）；实测：桌面端占用 8201（403 无 ACAO）→ `npm run dev` 落到 8211，`/api/health` 200 且 `ACAO=http://127.0.0.1:5180`，`/api/login` 真实返回会话 |

> 诚实边界（批次24）：① L2–L6 的数据来自批次9 规则落地**之前**的 stub 账本，清理只降级「能被证明是 stub」的行、不可逆（执行前强制备份，只能从备份恢复），纯浏览器无 IPC 时卡片如实显示不可用；② 只记「本组层级生成时间」一个时刻，历史行显示「层级生成未记录」，不做逐层时间推断；③ 列宽按列序号保存，将来加减列需「恢复默认」；④ 端口回退只覆盖登录/镜像服务，接入服务 8200 若同样被桌面端占用仍会拒绝来源，纯浏览器仍无宿主能力。

---

## 批次25：全量审核「假展示与静默丢失」五条收口（2026-10-31）

> 起因：2026-10-31 全量只读审核（`specs/AUDIT-FULL-REVIEW-2026-10-31.md`）列出 9 条 P0。本批按报告 §6 先收「用户会据此做出错误判断/数据丢失」的五条：P0-1（层级页假保存）、P0-2（日志页假审计链）、P0-3（写页假五维）、P0-7（内核不可达当空账本）、P0-6（FileStorage 写盘失败静默丢批）。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| P0-1 层级页保存真写回 | `src/web/memory/MemoryLayeredPage.tsx`：`save()` 改调 `coreUpdateContent`（复用 P8 同一路径，含 L0→L1 质量门 + version+1 + `memory_op` 审计），不再 `window.dispatchEvent('layered-memory-save')`（全仓无监听）；失败显示内核原因 | `MemoryLayeredPage.test.tsx`（点保存 → 内核收到 content 且 version+1、被质量门拒绝可见） |
| P0-2 日志页真查审计 | `src/web/logs/LogCards.tsx` `AuditModal`：按 `request_id` 真查内核审计（`storage.queryAudit({ request_id })`），零行显示「该 request_id 无审计行」而非「真实审计记录」；移除硬编码占位 | `LogCards.test.tsx`（真查命中/零行诚实空态） |
| P0-3 写页查重诚实化 | `src/web/write/logic.ts` `scoreDedup` 收缩为**本地词面相似度单值**（Jaccard 分词重合度）+ 对照层 L1 阈值；删除旧五维（同一 Jaccard 的五次仿射变换 + 未接 LLM 却展示的 `llm_judge`）；`DedupCard.tsx` 去掉五进度条与三模式按钮（合并/覆盖/保留未接入写路径），判重由内核 `dedup.ts` 提交时真实执行 | `logic.test.ts` + `DedupCard.test.tsx` + `WritePage.test.tsx`（不再声称六维/五维、无三模式按钮） |
| P0-7 内核不可达不再冒充空账本 | 新增共享件 `src/web/shared/kernelLoad.tsx`：`useKernelLoad<T>(label, load)` 三态 loading/ok/error + `kernelErrorText(e)` 保留 E_XXX 码 + `KernelLoadError` 错误卡（原因 + 重试 + `ui:kernel_load_error` 动作日志）；记忆管理/写页/参数/监控/裁决/接入演示六页统一接入；首页 `src/web/Home/coreHome.ts` 新增 `storageError` → `Dashboard.tsx` 横幅「内核账本没读到（不是账本为空）」 | `kernelLoad` 相关页测试（内核不可达 → kernel-error + 原因 + 重试；真空账本 → 诚实空态不报错）+ `coreHome.test.ts`/`Dashboard.test.tsx`（storageError 横幅） |
| P0-6 FileStorage 写盘失败不再静默丢批 | `src/core/memagent/fileStorage.ts`：`commitBatch` 只在 `persist()` 成功后清 `batching/dirty`；`putMemory/appendAudit` 先写盘成功再提交内存（失败回滚 doc 浅拷贝）；`close()` 落 `storage:close-commit` 审计（成功/失败都记） | `fileStorage.test.ts`（persist 抛错 → dirty 保留、close 前重试、内存与磁盘一致） |

> 诚实边界（批次25）：① P0-7 是「读不到」与「真空账本」的区分，不改变内核判重逻辑；② 写页词面预览只是输入过程中的提示，不是入库判定；③ P0-4/P0-5（本机 8200/8203 无鉴权）、P0-8（未提交）、P0-9（CI 红）按报告 §6 留待批次 26/27 与用户授权；④ `tools/code-index.mjs` 新鲜度门禁仍只比符号与行数，单行改动照样通过（P2-18，批次 27 处理）。

---

## 批次26-A：本机信任边界 P0-4/P0-5（2026-10-31）

> 起因：批次25 遗留 P0-4（Webhook 8203 无鉴权）与 P0-5（AgentOnboard 8200 写端点无会话校验）。原则：Origin 白名单不是鉴权；未接会话真源一律拒绝（fail-closed）。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| P0-4 Webhook 令牌闸门 | 新增 `src/electron/webhookServer.ts`：`createWebhookHttpServer` —— 所有请求（含无 Origin）校验 mcp-token（timingSafeEqual；`Authorization: Bearer` / `x-mcp-token`）；拒绝写 `webhook:token_rejected` 动作日志（不含令牌值）；body 上限 1 MiB → 413；`/ingest/status`、`/ingest/hash` 只回 id+状态（去 l2_preview），`n` 钳 1..100；`main.ts` 改用该工厂（原内联 handler 退役） | `src/electron/__tests__/webhookServer.test.ts`（10 例：401/403/413/脱敏/钳位/404/日志脱敏） |
| P0-5 会话闸门（8200） | `src/agentOnboard/server.ts`：POST/DELETE 全量要求 `x-session-id` 经 `getSession` 校验（缺省提供方=全拒）；rotate-key/revoke-key/DELETE 需 `role==='admin'`（403）；拒绝落 `auth_rejected`；GET /audit 出站脱敏本机路径（`sanitizeAuditEntries`：Windows 盘符路径与 /home、/Users 等替换 `<本机路径>`）；CORS Allow-Headers 加 `x-session-id` | `server.test.ts`（fail-closed / member 403 / admin 放行 / 伪造 sid / 路径脱敏）+ `origin.test.ts`（同源无会话 401） |
| P0-5 UI 带会话头 | `src/agentOnboard/client.ts`：构造第三参 `getSession`，`_headers()` 自动附 `x-session-id`；`src/web/AgentOnboard/useBackendMirror.ts`（createService）与 `autoOnboard.ts`（auto_bind 客户端）传 `currentSessionId`；`src/electron/main.ts` 传 `homeServerRef.getSessionContext` | `client.test.ts`（带头 / 无会话 401 透传） |
| P0-5 E2E 真会话 | `e2e/servers.ts`：`startHomeBackend` 暴露 `homeServer` 句柄；`e2e/app.spec.ts`：起真实 home 后端 → `POST /api/login` 内置 admin（Admin@123456）→ 真实 sessionId 注入 `session:realpage` + `createBackend({ getSession })`，不再用伪造会话串 | `npm run test:e2e`（app.spec 7 例全绿） |

> 诚实边界（批次26-A）：① 8200 的 GET（/agents、/audit）仍只读开放（读不算敏感面）；② 8203 沿用 mcp-token.txt 单令牌，尚无按源限速；③ webhook 旧调用方（无令牌）会 401，采集指南 §0.1/排障已同步；④ P0-8（git 提交）与 P0-9（CI）仍留待用户授权/批次 27；⑤ P1/P2 清单在 `specs/AUDIT-FULL-REVIEW-2026-10-31.md` §6（26-B 待做）。

## 批次26-B：本机信任边界 P1/P2（2026-10-31）

> 起因：审计 §6 P1-1/2/3/9/10/11 + P2-14/15/16/17。原则同 26-A；每项的**诚实偏差与残留风险**见 `AGENTS.md` §9 批次26-B 条目（本表只记落点）。

| 项 | 代码落点 | 测试 |
|---|---|---|
| P1-1 `?backend=` 回环白名单 | `src/web/backend.ts` sanitizeBase（http + 回环主机 + 显式端口 + 无路径/查询/凭据；不限定 82xx——E2E 随机端口与 8211-8215 备用端口复用） | `src/web/__tests__/backend.test.ts` |
| P1-2 数据面 IPC 门禁 | `src/shared/sessionKey.ts`（会话键单一真源）；`src/electron/preload.ts` 四通道尾参自动附会话 id；`src/electron/main.ts` `requireDataPlaneSession` + `validateAuditRecord`（形状校验，request_id 诚实偏差见 AGENTS §9） | `src/web/__tests__/kernelTenant.test.ts` 之外，门禁走主进程（无独立单测，E2E 覆盖登录路径） |
| P1-3 租户主进程下发 | `src/electron/ipcChannels.ts` `tenant:get` → `main.ts`（requireSession 回三元组）→ `preload.ts` → `desktop/hostBridge.ts`；`src/web/kernel.ts` `syncTenantFromHost()` 模块加载覆盖 mam.tenant.v1 | `src/web/__tests__/kernelTenant.test.ts`（4 例：降级/覆盖/失败保持） |
| P1-9 变更吊销会话 | `src/home/server.ts` `revokeSessionsOfUser`（role_change/team_assign 吊销目标账号；password_change 连当前会话） | `src/home/__tests__/admin.test.ts`（3 例） |
| P1-10 MCP 令牌项目作用域 | `src/core/memagent/mcpAuth.ts`（`scope_project_ids` + `projectInScope`）→ `mcpRecall.ts`（recall/list 过滤与拒绝）→ `mcpHttp.ts` + `mcp.ts`（双传输 write 前置校验；默认 `['*']`，残留风险见 AGENTS §9） | `src/core/memagent/__tests__/mcpScope.test.ts`（8 例） |
| P1-11 L0 门禁与 KDF | `src/electron/main.ts` l0Unlock 无 grant 分支 `requireAdmin`；`src/core/memagent/crypto.ts` pbkdf2 异步化 | 既有 crypto/l0vault 套件回归 |
| P2-14 凭据面 | `src/home/server.ts` 登录内存限速（10/min/账号 → 429）+ `default_password_active` 告警；`src/auth/loginService.ts` `isDefaultAdminPasswordInUse()` | `server.test.ts` 批次26-B describe |
| P2-15 令牌副本清理 | `src/electron/mcpClients.ts`：写入失败清 `.tmp-`；成功后 `.bak-` 保留最新 3 份 | `mcpClients.test.ts`（备份清理例） |
| P2-16 Host 头绑定 | `src/shared/localOrigin.ts` `rejectUntrustedHost` → home/onboard server 接线（403 `host_not_allowed` + `host_rejected` 日志） | `localOrigin.test.ts` + `server.test.ts`（恶意 Host 例） |
| P2-17 验证码/注册 | `src/home/server.ts`：captcha 上限 256 + 30/min、注册 10/min 限速；登录 no_account 与 wrong 同响应（401） | `server.test.ts`（限速/防枚举例） |

## 批次27：全量审计收口 P0-8/9 + 27-F + 27-G + P2/P3（2026-10-31）

> 起因：`specs/AUDIT-FULL-REVIEW-2026-10-31.md` 剩余全部条目。诚实偏差与残留见 `AGENTS.md` §9 批次27 条目与 `specs/MANUAL-TEST-FIX-BATCH-27.md` §5。

| 项 | 代码落点 | 测试 |
|---|---|---|
| 27-F MCP 一键适配接真 | `src/agentOnboard/mcpClients.ts`（Trae CN 配方 + `expandHome %APPDATA%/` + `currentToken` 过期降级）；`src/electron/mcpClients.ts` 真写 | `agentOnboard/mcpClients` 既有套件回归 |
| 27-G 登录自动切受信后端 | `src/web/Home/useLoginMirror.ts`（sessionStorage `mam.backend.session.v1` + `discoverTrustedDevBackend` 8211–8215 + 自动重试）；`LoginModal.tsx` 文案 | `useLoginMirror.test.tsx` |
| P2-1 查重阈值单一真源 | `src/core/memagent/layerRules.ts` 常量 → `src/web/write/spec.ts`、MemoryLayeredPage 导出引用 | 既有 layerRules/write 套件回归 |
| P2-2 coreBrowse 层校验 | `src/core/memagent/memories.ts` 非法 layer → `E_BAD_LAYER`（不再记成功审计） | `memories.test.ts` |
| P2-3 webhook 降级契约 | `src/core/memagent/webhook.ts` 未注入 pipeline 如实报错、不记幂等 hash | `webhook.test.ts` |
| P2-4 refined_by 三态 | `src/core/memagent/memories.ts`（`llm`/`llm_partial`/`stub`） | `merge.test.ts`（2 例改期望） |
| P2-5 脱敏对抗样本 | `layerRules.ts` 正则补 `sk-proj-` 形态；边界固化为测试 | `refine.test.ts` 对抗样本 describe（4 例） |
| P2-7 项目 ID 真源 | `src/web/memory/coreMemoryOps.ts`、`WritePage.tsx`、`logs/LogCards.tsx` 项目来自真实清单 | 既有套件回归 |
| P2-10 动作日志加固 | `src/shared/actionLog.ts`（值形态脱敏 + `safeLogToken` 归一 40/80/80） | `actionLog.test.ts` 值形态 describe（5 例） |
| P2-18 索引指纹门禁 | `tools/code-index.mjs`（每文件 12 位 sha256 指纹入 markdown，`--check` 单行改动即失败） | 门禁本身（`verify:fast`） |
| P3-1 种子钩子收口 | `src/core/memagent/types.ts` `MemAgentSeedHooks`；`src/web/kernel.ts` `getKernelWithSeed()` | 7 个测试文件换用（12 处） |
| P3-2 审计零会话键 | `src/core/memagent/memories.ts`（5 处）、`l0vault.ts`（4 处）detail 移除 `l0_session_id` | 既有套件回归 |
| P3-3 降级打生成时间 | `src/core/memagent/legacyLayers.ts` 降级时 `layers_generated_at=now`（grafted_from 保留，理由见代码注释） | `legacyLayers.test.ts:84` |
| P3-4 IPC 会话闸门 | `src/electron/main.ts` `l0:seal`（IpcResult 化）/`mcp:clients`（闸门失败抛错）；`preload.ts`；`src/web/shared/l0Port.ts`；`autoDiscovery.ts`、`McpClientsPanel.tsx` 带会话 | 既有套件回归（E2E 覆盖登录路径） |
| P3-5 宿主桥去重键 | `src/desktop/hostBridge.ts` `dedupeKey`（id+method+args） | `hostBridge.test.ts` +1 例 |
| P3-6 Windows file: 信任 | `src/electron/main.ts` `isTrustedUrl` `fileURLToPath` + 目录边界 | 门禁回归（主进程无单测，E2E 覆盖） |
| P3-7 日志轮转口径 | `src/electron/actionLog.ts` 尾读循环 `keep-1`；AGENTS §4 文案纠正 | 既有 actionLog 套件回归 |
| P3-8 先礼后兵 | `tools/package-builder.cjs` `killReleaseProcesses`（CloseMainWindow 3s → Stop-Process -Force） | 实机打包验证（本报告 §4.8） |
| P3-9 dev 端口健壮化 | `tools/dev.mjs`（TOCTOU 顺延重试 + `agentBackend` 探活后才拼参） | 实机 dev 验证 |
| P3-10 engines | `package.json` `engines.node>=22` | npm 安装警告 |
| P3-11 悬浮层冒烟 | `src/web/InlineAttribution/__tests__/floatEntry.test.tsx`（新，4 例） | vitest |


---

## 桌面安装包（Electron 壳 · 2026-10-30 更新）

- 目标：把已落地的 19 个 Vite HTML 入口 + FileStorage 本地库打包为可双击安装的 `.exe`（正式安装包）与便携目录。
- 存储注入点（零改页面）：`src/core/memagent/storage.ts` 的 `InMemoryStorage` 构造在 Electron 渲染进程下返回 `IpcStorageBackend`（`src/desktop/ipcStorage.ts`），经 preload 的 `window.api.storage` 转发到主进程 **FileStorage**（`userData/memories.db.json`，原子写 + fsync + 损坏备份 `.corrupt`）；浏览器/测试仍走原生内存。
- 主进程 `src/electron/main.ts`：BrowserWindow + 主进程持有 FileStorage + 启动本机服务 + 静态服务 `dist/`（`listen(0)` 随机端口）+ 注册 `storage:*` / `hostScan:run` / `float:*` IPC；入口 `overview.html?backend=http://127.0.0.1:8201&agentBackend=http://127.0.0.1:8200`。
- 本机服务端口（固定）：agentOnboard 8200、home/mirror 8201、MCP TCP 8202、Webhook 8203、MCP HTTP 8204。
- preload `src/electron/preload.ts`：contextIsolation 开、nodeIntegration 关，经 contextBridge 暴露 `window.api.storage`、`window.api.hostScan` 与 `window.__ELECTRON__`；IPC 只信任静态服务实际端口 + `dist` 下的 `file:` 页面。
- **宿主真扫（discover 真实化）**：`src/desktop/hostScan.ts`（纯匹配，可进浏览器包）+ `src/electron/hostScan.ts`（node IO，Windows `wmic` / Unix `ps`）+ MCP 配置检测；渲染层 Electron 下走宿主真扫（`source='host'`）。**批次16 起纯浏览器不再降级内核模拟**：`scanLocalAgents()` 返回明确失败原因（非桌面壳环境），页面提示改用桌面应用或点「🔍 手动检测」，绝不伪造发现行。
- **周期调度（批次48 A23.2）**：主进程**单个 60s tick** 评估四个 cron 任务（衰减每日 02:00 / 裁决提醒每日 08:00 / 自生长每周日 03:00 / 归档每月 1 日 04:00），cron 计算是纯函数 `src/shared/cron.ts`（固定时区偏移，无 DST 表）；任务时刻真源 `src/shared/growthConfig.ts#SCHEDULE_TASKS`。旧的 6h `setInterval` 已删除：decay 复用 `runForgettingCycle`（层迁移+合并+每周冷压缩，不带 `autoArchiveDays`），archive 走 `archiveAgedMemories`（不降层，避免双跑）。到期以账本最近一条 `schedule_run` 的 `next_due_at` 为准，关闭期间错过的点在启动后首个 tick 补跑一次。每次真实执行写 `action='schedule_run'` 审计（task/host/expr/tz_offset_min/trigger/started_at/duration_ms/status/result/next_due_at），生长页据此显示宿主/最近运行/下次到期，无记录 = 尚未运行。开关取自 `growth:v1` 快照（decay 恒开）；`MAM_FORGETTING_DISABLED=1` 只停 decay/archive，`MAM_SCHEDULE_DISABLED=1` 停整个 tick，`MAM_SCHEDULE_TICK_MS` / `MAM_SCHEDULE_FIRST_DELAY_MS` 可调。
- **Web 端调度架构与「未调度」标注（批次48 A23.4）**：调度唯一宿主 = 桌面端 Electron 主进程（`main.ts` 单 tick）；`src/web/growth/GrowthPanels.tsx` 的 `ScheduleTimeline` 只读展示三件事 —— **调度宿主**（`sched-host-*`，优先取 `schedule_run` 审计里的 `host`）、**最近一次 `schedule_run` 审计时间**（`sched-run-*`）、**下次到期**（`sched-next-*`，取审计 `next_due_at`）。无记录一律显示「尚未运行（账本无 schedule_run 记录）」与「无记录」，绝不由 cron 反推；顶部 `sched-arch` 明确「调度由桌面端执行」，Web/浏览器端追加「本页不执行调度、不设置定时器」，页面任何位置不出现「已调度」状态。启停开关只写 `growth:v1` 配置，不代表已调度。
- **判重权重回归（批次48 A23.3）**：核心算法在 `src/core/memagent/regression.ts`（纯函数 `collectDedupSamples`/`classify`/`splitSamples`/`evaluateRegression` + I/O 壳 `runGrowthRegression`）。样本只来自真实写入审计 `action='write'` 的 `detail.dedup_eval`（`memories.ts` 写入期埋点：`schema_v=DEDUP_EVAL_SCHEMA_V(=1)` + 当时最优候选的 dims/score/threshold + `policy` 权重阈值快照；旧记录不回溯推断）。标签 = 当时真实的合并/不合并（`detail.dedup` 对齐）。指标为 positive=合并 的 micro precision/recall/F1；70/30 按 `sha256hex(mem_id)` 前两位确定性划分；训练集上枚举权重网格 + 每层阈值网格（[0.50,0.95]，层内 ≥5 且两类都有才动），六层单调不减投影，末尾 `validWeights`/`validThresholds` 校验不合法回滚。门槛 = 测试集 F1 提升 ≥0.02 且 precision 下降 ≤0.05。结果三态落真实审计：`insufficient_samples`（总数 <40 或负例 <10，带 counts/minimum）、`weight_regression`（not_adopted + reason + before/after/proposed）、`weight_tuned`（adopted + 配置快照 + metrics），采纳时唯一写入口 `saveGrowthConfigToLedger` 落 `growth:v1` + `param_save`。主进程 `self_growth` 任务（每周日 03:00）直接调用同一函数；页面「手动触发」走 `coreGrowth.coreRunGrowthRegression`。页面四态（未到运行时间/样本不足/已评估未达门槛/已采纳）由 `useGrowthReal.regressionOutcomeFromLedger` + `GrowthPanels.regressionStatusText` 如实区分，冷启动注明「正在积累样本，非故障」。
- **Agent 接入状态写账本（批次48 A29，D5=B）**：接入/测试/轮换/吊销/一键接入/撤销绑定统一写内核审计，页面状态从账本重建。
  - 写入：`src/web/AgentOnboard/ledger.ts`（`recordAgentAction`）把动作映射为 `agent_onboard`/`agent_test`/`agent_rotate`/`agent_revoke`/`auto_bind`/`unbound`（动作白名单在 `src/core/memagent/types.ts`），detail 带 `enterprise_id`/`team_id`/`op`/`result`/`status`/`rev`/`reason`/`durationMs`/`keyTail` + `resource_type='agent'`。页面在接入/测试/轮换/吊销/撤销/一键接入后各写一条并立即重建。
  - 重建：`loadAgentLedger` + 纯函数 `rebuildAgentLedger`（租户过滤 → 按 ts 回放 → 同一 Agent 归一化后只留一条；`result='rejected'` 不改变状态；`bound=false` 回落「未接入」）；`mergeLedgerIntoCards` 只覆盖连通态/熔断/密钥尾号/版本，不覆盖用户配置，不产生重复卡片。
  - 服务层持久：`src/agentOnboard/service.ts` 新增 `AuditStore`（`load`/`append`），浏览器兜底服务在 `useBackendMirror.createService` 注入 localStorage 存储（`mam.agentOnboard.audit.v1`），修复「内存 audit 数组重启即丢」；服务端 JSON 仍照旧落盘。
  - 重复发现：`findCard`/`cardKeyOf` 按「trim + 折叠空白 + 小写」匹配，`_configure`/`_oneClick` 只更新同一条（保留首次展示名、密钥与探测结论），`rev` 递增；客户端镜像同样按归一化名合并。
  - 并发版本：卡片 `rev` 每次写 +1；`configure/testConnect/rotateKey/revokeKey/revokeBind` 接受可选 `expectedRev`（HTTP `body.expectedRev` 或 `?rev=`），不一致返回 `version_conflict`（HTTP 409）并审计拒绝，缺省不校验（兼容旧调用方）。
  - 同步/衰减口径：**同步范围 = `local-only`**（接入卡片是本机密钥/安装痕迹，不进 sync 上行/下行）；**衰减天然豁免**（接入卡片不是 Memory 行，不进 gc/遗忘周期，无需 pin）。每条审计都带 `sync_scope='local-only'`、`decay_exempt=true`。
  - 审计页：`src/web/audit/{types,logic,FilterBar}` 新增 6 个动作标签与筛选项。
  - 测试：`src/agentOnboard/__tests__/a29.test.ts`（7 例：持久化回放/口径字段/重复配置/重复一键接入保留密钥/版本冲突/撤销版本校验/租户归属）+ `src/web/AgentOnboard/__tests__/a29Ledger.test.ts`（7 例：回放/重复合并/租户隔离/拒绝记录不改状态/页面合并/空账本/审计字段）。
- 构建：`npm run build:electron`（esbuild 打包 main+preload → `dist-electron/*.cjs`，electron 留外部）；`npm run package`（vite build + esbuild + prepare-electron-dist + electron-builder → `release/installer` NSIS 安装包；**批次17 起成功后自动删除旧的 `release/installer-*`，批次18 起同时删除旧便携包 `release/win-unpacked` 与 `release/builder` 残留，批次19 起打包前强制结束 `release/` 下旧实例并在构建成功后把时间戳产物收口回固定目录，批次21 起该收口在 rename 持续 EPERM 时改用复制+删除**，`tools/package-builder.cjs`）；`npm run package:win`（vite build + esbuild + `tools/package-win.cjs` → `release/win-unpacked` 便携目录）。配置 `electron-builder.config.cjs`。
- **数据根目录（批次 6）**：`src/electron/dataRoot.ts`（纯 Node，指针读写/校验/可写探测/旧数据探测/白名单迁移）+ `src/electron/main.ts`（`resolveDataRootAtStartup` / `prepareDataRoot` / `applyDataRootMigration` / `importLegacyDbDir`）。指针固定 `%APPDATA%\MultiAgent Memory\data-root.json`；安装后**首次启动**弹「选择数据存放位置」（默认位置 / 选择文件夹… / 退出），选定后写指针并重启一次，此后 `setPath('userData')` 在 ready 前生效——记忆库、采集游标、main.log/float.log、mcp-token.txt、备份配置、home-audit.json、agent-onboard.json、`backups/`、`memories-export/` 与 Chromium 缓存全部落在该目录。迁移只复制白名单文件、不删除源；目标冲突默认跳过，显式「更改位置」且目标已有数据时按 `migrateOverwrite` 先备份为 `*.bak-<时间戳>` 再覆盖。旧版 P8 `dbDir`/`pendingMove` 已退役（一次性导入旧库后从配置中清除）。IPC：`dataRoot:get/open/change/restoreDefault`；参数页「数据存放位置」卡片展示/更改/恢复默认。旧开发态目录 `%APPDATA%\multi-agent-memory` 仅作为迁移源被探测，不会自动迁移。
- 注意：Electron ≥34（内置 Node ≥22.13）；打包需能访问 Electron/NSIS CDN。
- **首页真实可算**：`src/web/Home/coreHome.ts` 的 `getHomeFeed` 从内核账本（storage）实时聚合——四卡（累计记忆/累计动作/近1h调用/待裁决）+ 异常速览 + 近1h 召回 Top3 + 待裁决；`SyncState.wired` 显式为 `false`（同步未实现），`lastReconcileAt` 只认真实 `sync_*` 审计，`pendingSync` 为真实 `pending_sync` 计数。

---

## REQ-003 任务级代码映射（T1–T15，TS+React 实现）

> 编码阶段所有原子任务已落地。**2026-10-07 起实现与规格完全对齐**（TS 内核 + React 组件），此前的"纯 ESM JS"方案级差异已消除。
> UI 硬约束：结构/样式/文案/交互以 `design/ui/Agent接入页_原型.html` 为唯一事实来源，各组件内均标注对齐声明。

| 任务 | 规格职责 | 实际落点（文件 : 导出） | 验收命令 |
|------|----------|---------------------------|----------|
| T1 | 接入卡片数据模型 / 类型定义 | `src/types/agentOnboard.ts` : `AgentStatus`/`PriorityBadge`/`CircuitState`、`AgentCard`/`AgentCardInput`/`AgentCardCandidate`、`UiAgentCard`（对齐原型）、`assertShape` | `npm run typecheck` + `vitest run src/types` |
| T2 | 页面状态机 + 熔断任意态降级 | `src/agentOnboard/stateMachine.ts` : `TRANSITIONS`、`transition()` | `vitest run stateMachine.test.ts` |
| T3 | 接入卡片渲染（卡片头 + 单 Agent 操作） | `src/web/AgentOnboard/AgentCard.tsx` : `AgentCard` | `vitest run AgentCard.test.tsx` |
| T4 | 一键全量接入（发现→打标→绑→验 + 进度条） | `src/web/AgentOnboard/OneClickOnboard.tsx` : `OneClickOnboard`（四段 `.stages` + `#found` + 撤销） | `vitest run components.test.tsx` |
| T5 | MCP 工具配置 + project_id 红线(R2) | `src/web/AgentOnboard/McpToolConfig.tsx` : `McpToolConfig`、`toolRef`（布尔归一化）；`validators.ts` : `checkR2_projectIdRequired` | 同上 + `validators.test.ts` |
| T6 | 双通道 + 熔断降级(R4/R5) + SHA-256 幂等 | `src/web/AgentOnboard/ChannelConfig.tsx` : `ChannelConfig`；`stateMachine.ts` : 熔断→`DEGRADED`；`validators.ts` : `checkR4`/`checkR5`/`checkR6` | 同上 |
| T7 | 密钥脱敏 + 轮换宽限(R6) | `src/web/AgentOnboard/KeyMgmt.tsx` : `KeyMgmt`；`service.ts` : `rotateKey`/`revokeKey` | 同上 + `service.test.ts` |
| T8 | 测试面板 + request_id 审计(R7) | `src/web/AgentOnboard/TestPanel.tsx` : `TestPanel`；`service.ts` : 审计写入 | 同上 |
| T9 | 校验 R1–R10 统一收敛 | `src/agentOnboard/validators.ts` : `validateOnboard` + `checkR1`…`checkR10` | `vitest run validators.test.ts` |
| T10 | 按端置灰 / 部署端字段(R10) | `src/agentOnboard/formMatrix.ts` : `signalSourcesForForm`/`isSourceGrayed`；`src/web/AgentOnboard/FormBadge.tsx` : `FormBadge`、`GRAYED_BY_FORM` | `components.test.tsx` + `e2e.test.ts` |
| T11 | 集成（卡片→接口→审计链路） | `src/agentOnboard/service.ts` : `AgentOnboardService<B>`（泛型：内存同步 / 注入后端异步） | `vitest run service.test.ts` |
| T12 | 端到端验收（含按端置灰/同步） | `src/agentOnboard/__tests__/e2e.test.ts`；页面装配 `src/web/AgentOnboard/AgentOnboardPage.tsx` | `npm test`（117 文件 / 1248 例全绿，2026-10-31） |
| T13 | 真实后端 HTTP 服务 | `src/agentOnboard/server.ts` : `createServer`（node:http + JSON 持久化 + CORS + 批次26 写端点会话闸门：x-session-id 经 getSession 校验，密钥轮换/撤销/删除需 admin；GET /audit 出站脱敏本机路径） | `server.test.ts` / `client.test.ts` |
| T14 | HTTP 客户端 | `src/agentOnboard/client.ts` : `AgentOnboardClient`（批次26：有会话时自动带 `x-session-id` 头）；`src/web/AgentOnboard/useBackendMirror.ts`、`autoOnboard.ts` | `client.test.ts` |
| T15 | 真实链路 E2E + 真浏览器点击级 | `e2e/app.spec.ts`（Playwright，指向 `dist/` 真实构建产物；批次26 起起真实 home 后端 + admin 登录） | `npm run test:e2e`（**22** 个 spec，`workers=1`） |
| T16 | Webhook 入口 HTTP 服务 | `src/electron/webhookServer.ts` : `createWebhookHttpServer`（批次26 P0-4：全请求 mcp-token 鉴权、1 MiB body 上限、status/hash 只回 id+状态） | `src/electron/__tests__/webhookServer.test.ts` |

> 全量命令：`npm run verify` = `verify:fast`（`typecheck` → `lint` → `test:coverage`，**149 文件 / 1754 例**，2026-11-04 41-T 轮实测）→ `build:electron` → `test:e2e`（先 `vite build`，再 Playwright 22 个 spec / 106 例；静态服务与后端均用系统分配端口）。
> 只跑快闸：`npm run verify:fast`（不含 E2E）。

## 批次28（2026-10-31）

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 28-A 内核账本写锁与只读镜像 | `src/core/memagent/fileStorage.ts`：`<db>.lock` O_EXCL + pid 存活探测（陈旧锁自动回收）、`StorageLockedError`（E_STORAGE_LOCKED）、`readonly`/`reloadOnMtime` 选项、`readOnly/lockedBy` getter | `fileStorage.test.ts`「写锁与只读镜像」6 例（同进程第二实例降级只读/锁释放/陈旧锁回收/只读构造/镜像重载/无 reload 快照） |
| 28-A 内核数据面 HTTP 端点 | `src/home/server.ts`：`POST /api/kernel/invoke`（会话门禁 + 六方法白名单 + appendAudit 形状校验 + `{ok,result|error}` 信封）、`GET /api/kernel/info`；`ServerOptions.kernelStorage/kernelInfo` 接线 | `server.test.ts`「批次28-A 内核数据面端点」4 例（501/401+400/审计校验/只读镜像） |
| 28-A 浏览器三态账本 | `src/web/httpStorage.ts`（HttpStorageBackend：会话/可达性/401/501 四类 KernelUnavailableError + `fetchKernelInfo`）；`src/web/kernel.ts` 三态选择 + `rebuildKernelForDataPlane()` + `setKernelStorageForTests`；LoginModal/main.tsx 登录后重建 | `src/web/__tests__/httpStorage.test.ts`（9 例）；mock 会话页面测试注入内存账本（SecurityPage/LogsPage/AgentOnboardPage） |
| 28-A dev 后端只读镜像 | `tools/dev-backend.mjs`：data-root.json 指针定位真实 `memories.db.json`，`FileStorage{readonly:true,reloadOnMtime:true}` 挂上 `/api/kernel/invoke`；绝不抢桌面端写锁 | verify:fast 覆盖（脚本不进 typecheck，人工启动验证） |
| 28-B/28-D 宿主继承 + WorkBuddy 可写 | `src/agentOnboard/mcpClients.ts`：`inheritsFrom`（deepseek harness ← qoder-cn，状态如实取宿主）+ WorkBuddy `configPath '~/.workbuddy/mcp.json'`（28-D 实机确认，可备份+合并写入；28-B 的 `dynamicConfigGlob` 基础设施随实机结论移除）；`src/electron/mcpClients.ts`：扫描宿主继承状态推导、`wireMcpClient` 委托写入；Zcode 保持手工（应用内表单/JSON，无文件路径） | `agentOnboard/__tests__/mcpClients.test.ts`（配方常量/片段/探测更新）、`electron/__tests__/mcpClients.test.ts`「批次28-B/28-D 三客户端再审查」4 例 |
| 28-E Zcode 片段升级 | `src/agentOnboard/mcpClients.ts`：Zcode `format` unknown→`json`（`renderMcpSnippet` 输出与 WorkBuddy 同构的 mcpServers JSON，可直接粘贴进其 JSON 标签页）；`configPath` 仍 null（扫描层无路径 manual）、`writable` 仍 false（不代写）——只升级片段不改自动写入边界；`McpClientsPanel.tsx` 安全说明同步 | `agentOnboard/__tests__/mcpClients.test.ts`（片段 JSON.parse+同构断言、探测 no_config 断言） |
| 28-C 遗留层自动清理 | `src/core/memagent/legacyLayers.ts`：`isMislabeledLayer`（标了 L2–L6 但无深层正文且非 llm/llm_partial）；`main.ts` bootstrap `autoDemoteLegacyLayers()`；`forgetting.ts` `buildSummary` 摘要行不再误标 L3；`coreMemoryOps.coreUpdateContent` 归一 stub 行 | `legacyLayers.test.ts`、`forgetting.test.ts`、`LegacyLedgerCard.test.tsx`、`coreMemoryOps.test.ts` |

---

## 批次32（2026-11-01）：LLM 多引擎 + 按延时路由 + DSH 明细默认收起

> 起因：用户两条要求——①「LLM 精炼引擎增加第三方大模型，不区分简单和深入，哪个能用哪个快用哪个」；②「DSH 中记忆库信息要折叠起来，需要看的时候点击展开查看详细信息，不是直接展示详细，这样太占页面空间了」。
> 拍板：接入 = 通用 OpenAI 兼容 + 预设快选；路由 = 按最近拨测延时自动排序；DSH 折叠 = 先实测渲染能力（批次29 已实测 DSH 只渲染 Markdown、`<details>` 原样露出，故走「默认一行摘要 + 按需再取明细」）。

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 32-A 多引擎配置 | `src/electron/llmGateway.ts`：`LlmEngineConfig` 增 `needsKey/lastLatencyMs/lastProbeAt/lastProbeOk`；`LLM_PRESETS` 预设快选（Ollama/DeepSeek/Kimi/智谱GLM/通义/OpenRouter）；`mergeLlmConfig`（补丁式：改引擎 / `add.preset` / `add` 自定义（id `custom_*`）/ `remove` / `key:{id,value}`）幂等 + 钳制（非布尔 enabled→false、缺或重复 id 丢弃、空列表回默认）；`chatEndpoint(base)`：`/v\d+` 结尾接 `/chat/completions`，否则接 `/v1/chat/completions` | `llmGateway.test.ts`（config 往返、钳制四条、`chatEndpoint` 单元 + 真实请求路径 `/api/paas/v4/chat/completions`、mergeLlmConfig 五类动作） |
| 32-A 密钥面收口 | 同文件：`llm-keys.json`（0600，`{引擎id: 密钥}`）`loadLlmKeys/saveLlmKey/keyExists`，空值=清除；配置文件 `llm-config.json` **绝不含密钥**（`llmEngineViews` 只出 `keySet`）；legacy `llm-deepseek-key.txt` 仅作 `deepseek` 只读兜底（`llm-keys.json` 优先；清除不删用户遗留文件）；`isLocalBase()` 按 `new URL().hostname` 判回环 → 本机引擎 `needsKey=false` 且**永不带 Authorization**；`safeErrorText` 截 200 字，密钥绝不进 `refine_error` | 同上（「配置文件永不含密钥」断言、Authorization 只给 needsKey 引擎、legacy 兜底优先级、错误文案不含 KEY、`listModels` 本地/远端 tier 混合） |
| 32-B 按延时路由 | 同文件：`LlmGatewayProvider.callOrder()` = 可运行引擎（`enabled && model && (!needsKey || 有密钥)`）按 `lastLatencyMs` 升序（未拨测 → `MAX_SAFE_INTEGER`，同值按列表顺序稳定并列），**逐个顺序回退，首个成功即用**；L2–L6 同一口径，**删除厂商↔层级绑定**；`applyProbeResult` 只在拨测成功时记延时（失败不顶队首）；都失败抛聚合错误（内核记 `refine_error`，该层留空） | 同上（延时排序、未拨测排后 + 并列顺序、三引擎顺序回退捕获 `['kimi','deepseek','ollama']`、聚合错误含各引擎原因且无密钥、可运行性三条跳过） |
| 32-B 主进程/IPC | `src/electron/main.ts` §6d：`llm:configSet` 走 `mergeLlmConfig` + `saveLlmKey`；`llm:test` 真拨测后 `applyProbeResult` 写回配置（延时即下次排队依据）并重载网关；日志只记 id/模型/延时，不含密钥 | `verify:fast` + 实机拨测（见手测报告）；E2E 覆盖启动与配置通道 |
| 32-B 渲染层 | `src/web/hostLlm.ts`：快照改 `{usable, engines: LlmEngineView[], presets}`，`isStub` 仍为 getter（保存即热生效）；导出 `isLocalBase` 供参数页标注本地/云端；`modelsFromSnapshot` 按回环给 `{free,0}`、远端 `{cheap,0.01}`（仅路由记账） | `hostLlm` 相关页面测试 + typecheck |
| 32-B 引擎管理卡 | `src/web/params/LlmEngineCard.tsx`：预设快选 + 自定义 OpenAI 兼容引擎（名称/baseURL/模型/密钥）+ 逐引擎「测试连通」+ 排队顺序徽标 + 本地/云端标注；**拨测前先保存当前草稿**（主进程按落盘配置拨测），拨测后重拉快照刷新顺序 | typecheck/oxlint；E2E 启动冒烟；视觉需手动（jsdom 无布局） |
| 32-C 明细默认收起 | `src/core/memagent/recallInsight.ts`：新增 `buildRecallCompactMarkdown(hint)`（一行加粗摘要 + 「再调一次并置 `detail=true`」指引，零 HTML）；`buildRecallMarkdown(...,{htmlDetails:false})` 保留作明细档 | `recallInsight.test.ts`（紧凑档无 `<details>`/无小节标题/含 `detail=true`；档位矩阵） |
| 32-C 三档下发 | `src/core/memagent/mcpRecall.ts`：`RecallDisplayMode = 'html-details' | 'markdown-full' | 'markdown-compact'`，`recallDisplayMode(client, detail)`（HTML 白名单优先且忽略 detail；其余 detail→full、默认→compact）；`display.mode` 随结果下发；`detail` 非布尔 → `McpToolError(-32602)` | `mcp.test.ts`（TCP 默认紧凑 / `detail=true` 四小节 / `detail:'yes'` 报错）、`mcpHttp.test.ts`（无会话紧凑、detail=true 明细、Qoder 会话仍 `<details>`） |
| 32-C 回显口径 | `src/core/memagent/mcpHttp.ts`：`recallEchoNote(mode)` 由**本次 payload 的 `display.mode`** 选文案（单一真源）；`src/core/memagent/mcpSchema.ts`：`recall_memory` 增 `detail` 参数与三档描述，`MCP_INSTRUCTIONS` 规则 2 改三档口径 | `mcpHttp.test.ts`（末块含「默认收起」/「detail=true 的明细返回」且与 content[2] 同档） |
| 32-C 触发规则同步 | `AGENTS.md §1.1`、`CLAUDE.md`（Claude Code 落紧凑档） | 人工（新会话生效） |

> 诚实边界（批次32）：① DSH 里「展开」是 Agent **再调一次 `recall_memory(detail=true)`**，不是可点击的 UI 控件——字面点击折叠只在 HTML 客户端（Qoder 系）成立；② 排队依据是**最近一次成功拨测**的延时，不是实时健康度：长期不点「测试连通」则按列表顺序，某引擎中途挂掉仍会先被尝试再回退（一次写入最多损耗一轮超时）；③ 远端第三方引擎需要用户自填 API Key 并自行确认其计费，`{cheap,0.01}` 只是 routeProxy 的记账元数据，**不代表厂商账单**；④ 自定义引擎按 OpenAI 兼容 `chat/completions` 调用，非该协议的端点（如纯 Anthropic 格式）不在支持范围。

---

## 批次33（2026-11-01）：接入页一次登录一扫 + LLM 自定义厂商入口 + DSH 明细改道本机可点页

> 起因（用户三条反馈）：①「agent 接入配置页首次登录扫一次即可，不需要每次切页面扫」；②「LLM 精炼引擎厂商要可自定义其他厂商」→ 澄清为「你只有预设厂商没有自定义厂商，我需要添加其他厂商 API」；③「dsh 还是没有改，禁止自动上细节，只有点击的时候才可显示细节，不点击只显示前 2 行」+「DSH 看能不能有其他方式实现」。
> 拍板：①去重从 60s 窗口改按登录会话记账；②把「添加其他厂商」入口显性化并扩预设；③**DSH 气泡内联折叠实测做不到**（2026-11-01 复测 `<details>` 原样露出、连 `▶` 都没有）→ 改「聊天 2 行摘要 + 一条可点链接，点开是本机 8204 上的真折叠页」。

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 33-A 扫描按登录会话记账 | `src/web/AgentOnboard/autoOnboard.ts`：`ONBOARD_AUTOSCAN_KEY='agentOnboardAutoScanSid'` + `hasAutoScannedSession/markAutoScannedSession/clearAutoScannedSession`（`autoScanStore()` 优先 sessionStorage，无则退回 localStorage）；`runAutoOnboard` 对 `trigger=login/auto` 且有 `sid` 时**起扫即标记**（失败也标）；`resetAutoOnboardState()` 三清（状态/失败快照/标记）。`AgentOnboardPage.tsx` 挂载补扫改为 `if (hasAutoScannedSession(session.sid)) return;`，删除 `AUTO_SCAN_REUSE_MS=60_000` | `__tests__/autoScanSession.test.ts`（标记落 sessionStorage、按 sid 判定、清除、reset 三清）、`AgentOnboardPage.test.tsx`（已扫过 → 宿主扫描 0 次且回填完成态；换 sid → 扫 1 次且**起扫即记账**；无会话 → 门禁不扫） |
| 33-B 预设扩到 13 家 | `src/electron/llmGateway.ts` `LLM_PRESETS`：本机 `ollama/vllm/lmstudio`（`needsKey=false`）+ 云端 `deepseek/kimi/zhipu/qwen/siliconflow/minimax/stepfun/spark/groq/openrouter`；`llmEngineViews` 原样下发给渲染层做快选下拉 | `llmGateway.test.ts`（13 个 id 顺序 + `needsKey=false` 恰为本机三家 + 序列化不含密钥） |
| 33-B 自定义厂商入口 | `src/web/params/LlmEngineCard.tsx`：卡尾「添加其他厂商 API」区（`llm-add-section` / `llm-add-custom-*`），名称+baseURL 必填才可点，提交 `llmSaveConfig({add:{name,baseURL,model}})` → 主进程 `mergeLlmConfig` 生成 `custom_*` 引擎并回默认（enabled/model/baseURL），成功后清空输入并提示可点「测试连通」真拨测；纯浏览器/无宿主 IPC 时**不渲染添加入口**并如实说明；`llm-load-failed`（主进程未返回引擎列表）带「重新读取」 | `src/web/params/__tests__/LlmEngineCard.test.tsx`（9 例：浏览器诚实态 / `{ok:false}` 错误+重载 / 抛错后重拉 / add 载荷逐字断言 / 必填门 / 预设下拉 / 空列表指引 / member 只读禁用 / 排队徽标只给可调用引擎 / remove） |
| 33-C 一次性明细票据 | **新文件** `src/core/memagent/recallDetailTickets.ts`：`RecallDetailTickets<T>`（`issue/take/size/clear`），id=`randomBytes(16).toString('base64url')`（22 字符，不可枚举），`RECALL_DETAIL_TTL_MS=30min`、`RECALL_DETAIL_MAX_TICKETS=200`；`evict()` 先清过期再按插入序淘汰最早；`take()` 不消费（TTL 内可重复打开），过期当场回收；**纯内存，明细正文不进数据根** | `__tests__/recallDetailTickets.test.ts`（id 形态/唯一性、TTL 边界含 `=TTL` 判过期、重复打开与 clear 不可恢复、上限淘汰、泛型 payload） |
| 33-C 明细页渲染 | `src/core/memagent/recallInsight.ts`：`buildRecallSections(result, hint, price, clip, maxChars=120)` 成为四段**唯一生产者**（聊天 Markdown 与页面同源）；`buildRecallDetailPage(sections, meta)` → 真 `<details>`（`summary{list-style:disclosure-closed}` + `details[open]…disclosure-open` = 黑三角）+「全部展开/收起」+ 深浅色 `prefers-color-scheme`，正文按 `clipChars`（默认 400）截断并 `htmlEscape`，页脚写有效期/同源/金额非厂商账单/令牌不出现在 URL；`buildRecallDetailExpiredPage()` 给诚实 404；`buildRecallCompactMarkdown(hint, detailUrl?)` 有链接时输出 `▶ [展开本次召回明细（…）](url)` 且**不再**要求调 `detail=true`；摘要 `hint.shortLine` ≤2 行（今日/全部金额明细移到页面，`hint.line` 保留全量） | `recallInsight.test.ts`（shortLine 两行结构与 priced/未定价文案、`detail=true` 兜底档、带链接档、旧记录告警行、档位矩阵；明细页 4 段/无 `open`/展开按钮/`sum` 两行逐字/截断转义/sections 标题与金额口径/过期页） |
| 33-C HTTP 路由 | `src/core/memagent/mcpHttp.ts`：8204 同一监听器新增 `GET /recall/<id>`（白名单正则 `/^[A-Za-z0-9_-]{16,32}$/`），仍过 `rejectUntrustedHost`；命中→`text/html` + `Cache-Control: no-store` + `X-Content-Type-Options: nosniff` + `Referrer-Policy: no-referrer` + CSP `default-src 'none'; style/script 'unsafe-inline'; img/frame-ancestors/form-action none`；未知/过期→404 失效页；`opts.onViewDetail('ok'|'miss')`。`mcpRecall.ts` 在 `markdown-compact` 档签票据并下发 `display.detail_url`（TCP 8202 无 base → `null`）；`main.ts` 把观测落 `mcp:recall_detail_view` 动作日志（只记 outcome） | `mcpHttp.test.ts`（摘要含 `/recall/` 链接 + `detail_url` 一致、真 GET → 200 与加固头、伪造 id → 404、带 `Origin` → 403、伪造 `Host` → 403、页面与摘要 `not.toContain(TOKEN)`） |
| 33-C 口径同步 | `src/core/memagent/mcpSchema.ts`（三档指令 + `detail` 参数描述）、`mcpHttp.recallEchoNote('markdown-compact')`（「默认收起 + 点击展开 / URL 必须逐字保留 / 禁止自行补写 / 不要因为觉得更完整就调 detail=true」）、`AGENTS.md §1.1/§3/§9`、`CLAUDE.md` | 人工（新会话生效）+ `mcpHttp.test.ts` 末块文案断言 |

> 诚实边界（批次33）：① 33-C 的「点击展开」发生在**系统浏览器/新窗口**，不是 DSH 气泡内联——内联黑三角在该客户端做不到；② 明细页只在内存票据里，**30 分钟后链接失效且不可恢复**，届时退回 `detail=true`；应用重启后旧链接必失效；③ TCP 8202 与无 base 地址场景 `detail_url=null`，仍是「摘要 + 再调一次工具」；④ 纯文本渲染客户端链接不可点但 URL 逐字可见可复制；⑤ 33-A 标记「起扫即记」，本轮失败后切页不再自动重试，需点「🔍 手动检测」；关掉窗口/重启后标记清空，恢复会话仍补扫一轮；⑥ 33-B 的新增引擎仅管理员（`llm:configSet` 主进程校验），添加后必须点「测试连通」才有延时参与排队；⑦ 明细页正文截断长度默认 400 字，长记忆看聊天 `detail=true` 档或原记忆条目。

## 批次34（2026-11-01）：「测试连通」与「启用」解耦 + LLM 动作日志落对文件

> 起因（用户反馈）：「LLM精炼引擎配置key后测试连通都连不通，本地OLLAMA也连不通」。真因不是网络：`llm-config.json` 四个引擎全部 `enabled:false`，而 `testEngine()` 第一条检查就返回「X 未启用」，**一条 HTTP 都不发**（动作日志 `[ipc:llm:test]` 只有 `ms:7~11`；`curl 127.0.0.1:11434/api/tags` 200 且列出 `qwen2.5:7b`）。

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 34-A 拨测不再要求启用 | `src/electron/llmGateway.ts` `testEngine`：删除 `if (!eng.enabled) return 'X 未启用'`；其余前提保持（未找到引擎 / 未填模型名 / `needsKey` 且无密钥 → 快速诚实失败、不发请求）；`EngineTestResult` 增 `enabled?: boolean` 回显。**精炼语义不变**：`callOrder()` 仍要求 `enabled`，不勾启用绝不参与 L2–L6 | `llmGateway.test.ts`（未启用照样真拨测：`ok=true` + 有延时 + mock 服务器确实收到该引擎请求 / 三条快速失败仍不发请求 / 其它前提不放宽） |
| 34-B 结果与文案打通到参数页 | `src/electron/preload.ts`、`src/web/params/llmEngine.ts` 的 `LlmTestResult` 带上 `enabled`；`src/web/params/LlmEngineCard.tsx`：连通但未启用时结果写「✅ 连通（Nms）—— 但尚未勾选「启用」，勾选后才会参与精炼排队」，卡片说明改为「测试连通不要求先勾选启用」 | `LlmEngineCard.test.tsx`（未启用引擎的按钮仍可点且不误写草稿 / `enabled:false` 回显含「尚未勾选」/ `enabled:true` 不回显） |
| 34-C LLM 事件落 `actions.log` | `src/electron/main.ts` §6d：`llm:configSet` 与 `llm:test` 由「只 `mlog()`（落 `main.log`）」改为 `mlog()` + `actionLog('llm', …)` 双写；`src/web/Home/programLogLabels.ts` 补 `llm:config-saved` / `llm:test-engine` 中文标签 | **无单测**（`main.ts` 的 IPC handler 不在 vitest 覆盖内，依赖真 Electron 宿主）；验证方式=装完后在参数页点保存/拨测，再 `rg "\[llm:test-engine\]" <数据根>/actions.log` 与日志记录页看中文行（见批次34 手测报告步骤） |

> 诚实边界（批次34）：① 解耦只针对**拨测**，不改变精炼门槛——未勾选启用的引擎即使连通也不参与 L2–L6；② 拨测成功但没勾选启用时，排序徽标仍不出现（这是 `callOrder` 的既有口径，非缺陷）；③ 批次31/32/33 手测报告曾写「`actions.log` 有 `llm:config-saved` / `llm:test-engine`」，实测当时 0 命中（只落 `main.log`），已在各报告原位标注校正；④ 本机 `zhipu` 的 `baseURL` 被用户手工填成 `https://open.bigmodel.cn/api/v1`（正确预设值 `https://open.bigmodel.cn/api/paas/v4`），`deepseek`/`openrouter` 尚无密钥——这些是配置数据问题，代码不做语义猜测、不代改；⑤ 毫秒级返回的拨测结果等于「本地校验挡的、没发请求」，排障先看动作日志 `ms`。

## 批次35（2026-11-01）：无意义会话禁止入库（质量门收紧 + 采集器只采用户 + 整库清空重采）

> 起因（用户反馈 + 10 张截图）：「这些没有意义的会话记录怎么都放行入库了」。本机账本 1642 行逐条回放实测：
> **助手自述/能力清单/过程旁白**共 22 条以「带产品名/版本号就算有技术证据」的旧口径漏网，另有裸 IPv4、单个 emoji 等 13 条形态问题。
> 结论分三层：判定层（质量门规则本身有漏网口径）、结构层（采集器把助手消息一起入库）、历史层（已落库的行收不回来）——本批次三层各收一次。

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 35-A 判定前先剥 Markdown 装饰 | `src/core/memagent/qualityGate.ts`：新增 `DECOR_RE`/`stripDecoration(text)`（`**`/`__`/`~~`/行内反引号/`#` 标题/`>` 引用/表格竖线/`—–` 破折号 → 空格；`[文案](链接)` → 文案；只压水平空白，保留换行给清单判定）。旧漏网头号原因：`**需求分析**` 里的 `*` 自己充当了「代码符号证据」 | `qualityGate.test.ts`（批次35 describe：`**Claude Code** + Haiku 4.5 + 模型 ID` 三行整段拦 / 能力清单原样拦） |
| 35-B 证据判定去停用词后再看符号 | `TECH_STOP` 扩厂商与通用 IT 词（`anthropic/openai/haiku/…/code/cli/api/sdk/ide/ui/app/web/tool/official/version/flash/pro/max/mini`）；`hasTechEvidence` 先把停用词从文本里摘掉，再用 `LOOSE_SYM_RE`（**只匹配两侧空白的排版符号**，贴着字的 `E_AUTH`、`D:\tmp` 仍算证据）；扩展名表补 `kts/html?/css/scss/svg`。「网站 / 桌面应用」的斜杠不再是证据 | `qualityGate.test.ts`（能力清单段 / 身份自述段 / 11 条硬事实正例必须放行） |
| 35-C 硬事实豁免（段级） | 新增 `HARD_FACT_RES`+`hasHardFacts`：错误码 `E_AUTH`、`key=0.767` 实测数值、带单位数值/端口/条数、函数调用 `apiData()`、命令行、带扩展名的文件名/路径、状态码；**刻意不含裸版本号与裸产品名**（「我是 Claude Haiku 4.5」里的 `4.5` 是自述不是事实）。身份段/清单段/旁白段只有在**全段无硬事实**时才整段拦 | `qualityGate.test.ts`（`T15 PASS … a=0.767 b=0` / `L6 14/14 … EXIT=0` / `build.bat 的 for 循环 %%i` / `SolidWorks 版本是 2020 SP5（内部版本 28.5.0）` 全部放行） |
| 35-D 过程旁白按整句判 | `NARRATION_RE`（我先看/接下来检查/现在写/我换用 X 工具/让我先…）+ `NARRATION_STATE_RE`（能用了/跑通了/已就绪/报错是噪音）+ `NARRATION_DONE_RE`（X 完成）+ `NARRATION_SELFOP_RE`（更新记忆/HANDOVER/跑 selftest/标记待办）+ `NARRATION_REMARK_RE`（≤24 字的「输出捕获有点问题」）；口径 = **同一行每个句子都是元信息**才拦（`sentences.every(isMetaSentence)`），`NARRATION_GUARD_RE` 认出「请/务必/不要/必须/确保/尽量…」是**要求**而非旁白，直接放行 | `qualityGate.test.ts`（16 条旁白必须拦 + 「Token 硬上限…一定要保证效果」「测试已补喵~」等指令句必须放行） |
| 35-E 采集器只采用户消息 | `src/core/memagent/sessionCollector.ts`：`SessionLogSource.roles?` + `DEFAULT_COLLECT_ROLES=['user']`（缺省白名单，源不声明就只采 user）；`ScanResult.roleSkipped` 可观测计数；jsonl/zstd 循环在算哈希前跳过非白名单角色；分块解析源先 `parse` 再按角色过滤（**游标 `msgIndex` 索引的是过滤后数组**）；`parseClaudeJsonl` 对 `isMeta:true` 直接返回 null；`defaultAgentSources` 里 **WorkBuddy 显式 `roles:['assistant']`**（其日志整篇是 `##` 任务分块，按用户口径保留） | `sessionCollector.test.ts`（30 例：首次全量只采 user + `roleSkipped=1` / `isMeta` 跳过 / 预设源缺省 undefined 且实测只采 user / workbuddy 声明与反证「不给 roles 则 collected=0」）、`dshZstdCollector.test.ts`（端到端 `collected=1 roleSkipped=1`，显式放开 roles 才两条都采） |
| 35-F 拦下有计数不静默 | `ApplyScanResult` 增 `filtered`（`dedup.action==='filtered'` 单列）；`main.ts` 采集回执 `console.log`/`collectorStatus` 带 `filtered`，`lastApply` 经 IPC 暴露 | `sessionCollector.test.ts`（new/duplicate/filtered 三态计数 + 三类都写审计） |
| 35-G 整库清空重采 | **新文件** `src/core/memagent/ledgerReset.ts`：`scanLedgerForReset`（只读：条数/层级/来源/L0 密文数/真实 LLM 产物数/墓碑数/样本 id）+ `purgeLedger`（逐行 `deleteMemory` + 向量 `remove`，一批一次落盘，单行失败不中断并计数，写 `security_change/op='ledger_purge'`；**强制 `backup_confirmed:true` 且要求 `admin_user_id`，缺任一抛错且不动数据**）→ `ipcChannels.ts` `ledgerResetPreview/ledgerResetRecollect` → `main.ts` §采集区（顺序=**备份 → 清空 → 游标归零 → 后台追采**；`backupBeforeKernelChange('ledger-reset')` 另拷 `collector-cursor.json`；确认口令必须逐字 `RESET`；`runRecollectCatchUp` 最多 80 轮、单轮仍钳 50 条、轮间让出 300ms）→ `preload.ts` `ledgerReset.{preview,run}`（`collector.status` 返回值补 `last/apply/recollecting`）→ `desktop/hostBridge.ts` 两条通道 → 新卡片 `src/web/security/LedgerResetCard.tsx`（预览/口令门禁/回执/游标写失败警告/追采进度轮询）挂在 `SecurityPage.tsx` | `ledgerReset.test.ts`（6 例：预览不改数据不写审计、删光含墓碑+向量摘除+审计成对、无管理员/无备份拒绝且不删一行、单行失败回显 `failed_ids`、空库幂等）、`LedgerResetCard.test.tsx`（9 例：浏览器诚实不可用/非管理员不预览/口令禁用/逐字断言 `('RESET','s_test')`/回执含备份路径与 `security_change`/游标失败警告/拒绝无成功回执/空库无按钮/IPC 抛错不装干净） |
| 35-H 日志标签 | `src/web/Home/programLogLabels.ts`：`kernel:ledger:reset-backup`/`-backup-fail`/`-rejected`/`-recollect` 四条中文标题 + `ledger:resetPreview`/`ledger:resetRecollect` 通道说明 | `programLogLabels.test.ts`（既有 10 例仍绿；新标签为纯映射，人工按手测报告在日志页核对） |

> 诚实边界（批次35）：① **质量门无法凭措辞区分用户与助手**——「让我先看一下配置」既可能是助手旁白也可能是用户的要求，所以结构性修复是采集器角色白名单，旁白规则主要保护 MCP `write_memory` 与手动改写这两条没有角色信息的入口；② 判定仍是启发式，接受少量漏网（实测「collect 幂等通过…」「A5 全绿。标记任务完成。」因带硬事实/指令语气仍会入库），取向是**宁可放过不可错杀**，不做语义猜测；③ WorkBuddy 例外是显式声明的（`roles:['assistant']`），若不接受该源噪声，最小裁剪=删掉这三行声明，其 323 条日志即整体不再入库；④ 整库清空**不可逆**，唯一退路是执行前自动备份目录（回执原样给出路径），真实 LLM 精炼产物删了不会自动重生成，预览会点名条数；⑤ 追采单轮 50 条、最多 80 轮（≈4000 条），历史会话超出部分由 5 分钟周期继续补齐，不是丢数据；⑥ 游标文件写失败时内存游标已归零、本次重采照常，但**应用重启后会退回旧游标**，卡片会显式警告；⑦ 清空只动 `memories.db.json` 的记忆行与进程内向量索引，不动 L0 密钥环、审计历史与账号数据。

## 批次36（2026-11-01）：入库规则更新后的存量处置（规则版本戳 + 只读回放 + 存量重判）

> 起因（用户追问）：「以后入库规则有更新后应该怎么处理？」以及「我说的删除库只是删除 L1–L6 的库，不用重新读，直接从 L0 重新生成」。
> 回放本机账本得到的硬事实决定了技术路线：**1642 行里带 `content_orig` 的有 1641 行，而且是明文原文（5.78 MB / 全库 21.15 MB，其中 684 行与脱敏后的 L1 不同）；`content_l0_enc`（v2 信封）0 行、真实 LLM 精炼产物 0 行、缺 L1 0 行**，
> ~~数据根没有 `l0-keyring.json`（L0 从未初始化）~~ → **（2026-11-02 再校正）**本机实测：`l0-keyring.json` **存在**（2026-11-01 17:06 UTC+08:00 由批次37 之前的 `l0:setup` 建好，`v:2`、`admin_wrap` 有、`grants`/`requests` 各 0、**`recovery_wrap` 没有**），但 `memories.l0.json` **不存在**、全库 v2 信封 **0 行** → L0 键环立着了、可它保护的密文一份都还没有。结论不变：**重新入库要先解锁 L0 写密钥（§4.4.4）**，存量搬家要先封存。
> **（2026-11-02 校正）**本段原写「`content_orig` 0 行」是错的，实测 1641 行；所以「从 L0 重新生成」**原料是在的**（明文原文），当时选「按当前规则重判」是因为它**不需要 L0 密钥、不需要 LLM、不动游标**，不是因为没料。
> 「按 L0 重建 L1–L6」随批次37（拆库 + L0 密钥初始化）一并落地。
> 用户当时拍板：写入**保持现状**（不解锁就拒写），存量走「不需要解锁、不需要 LLM」的**按当前规则重判**，并把它做成常态能力。

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 36-A 规则版本戳 + 稳定拦截码 | `src/core/memagent/qualityGate.ts`：`QUALITY_GATE_VERSION = 2`（**改判定口径必须 +1**）+ `QualityBlockCode`（`empty/thin/greeting/separator/empty_heading/decoration/bare_link/bare_json/bare_number/comment_only/import_only/require_only/meta_question/identity/capability_list/disclaimer/narration`，中文 `reason` 可随版本改写、码不动）；`QualityCheckResult.code`、`NOISE_PATTERNS` 每条带码、`metaReplyReason` 返回 `{code,reason}`、`filteredAuditDetail(raw, result)` 输出 `filter_code` + `gate_version`。`types.ts` 新增 `Memory.quality_gate_v?: number`，由 `memories.ts`（写入）、`coreMemoryOps.coreUpdateContent`（手动改写）、`forgetting.buildSummary`（摘要行）三处盖章；**历史行无字段一律按 v1** | `qualityGate.test.ts` 34 → 37 例（码稳定性表 `empty/bare_number/bare_link/comment_only/import_only/bare_json/meta_question/narration/identity`、`unspecified` 兜底、放行不发码；并固化「短寒暄先撞上 `thin`，不是 `greeting`」的真实顺序） |
| 36-B 只读回放器 | **新文件** `tools/rejudge-dry.mjs`（`package.json` 的 `npm run rejudge`）：全程 `readFileSync`、零写操作，末尾原样声明「本次只读，未写任何文件」；数据根解析 `--file > --root > data-root.json 指针 > 默认根`；**直接 `import()` 生产 `qualityGate.ts`**（Node ≥ 24 原生跑 `.ts`），回放与入库同一份规则；只喂 `content_l1`（缺失才退 `content`），不解密 L0；输出总数/墓碑/缺 L1/按行版本戳/放行/拦下/受保护/可删/码分布/层级分布/样本，`--code` `--limit` `--json` 可控 | 本机实测（2026-11-01 17:40 UTC+08:00）：`1642 / 墓碑 0 / 缺 L1 0 / v1:1642 → 放行 1585、拦下 57`，码分布 `narration 36 · thin 17 · identity 3 · capability_list 1`（全部原 L1），受保护 0，**可删 57** |
| 36-C 存量重判（内核 + IPC + UI） | **新文件** `src/core/memagent/rejudge.ts`：`scanRowsForRejudge`（只读预览：应删/受保护/需重盖戳/码分布/行戳分布/样本）与 `rejudgeRows`（应删行 `deleteMemory` + 向量 `remove` + **每行** `memory_op/op='rejudge_purge'`；放行行只重盖 `quality_gate_v`，正文/层级/`version`/向量不动；`pinned`/`locked` 命中也不删只计数；缺 L1 不判定不删；单行失败不中断并回显 `failed_ids`；整轮 `security_change/op='rules_rejudge'`；**强制 `backup_confirmed` + `admin_user_id`**）。预览与执行共用同一 `decide()`，回执数字与预览必然一致 → `ipcChannels.ts` `rules:rejudgePreview`（需会话）/ `rules:rejudgeRun`（需管理员 + 逐字 `REJUDGE`）→ `main.ts` §采集区（`backupBeforeKernelChange('rules-rejudge')`，备份失败直接拒绝；`actionLog('kernel','rules:rejudge-run',…)`）→ `preload.ts` `rulesRejudge.{preview,run}` → `desktop/hostBridge.ts` 两条通道 → 新卡片 `src/web/security/RulesRejudgeCard.tsx` 挂 `SecurityPage.tsx` | `rejudge.test.ts`（11 例：预览不改数据不写审计 / v1 归因 / 缺 `content_l1` 退回正文 / 删行+摘向量+双份审计 / 放行只盖戳且 `version` 不变 / pinned+locked 保留 / 缺管理员拒绝 / 缺备份拒绝且零审计 / 单行失败回显 `failed_ids` / 幂等且预览数字与回执一致 / `filter` 只作用指定项目）、`RulesRejudgeCard.test.tsx`（9 例：浏览器诚实不可用并指路 `npm run rejudge` / 非管理员不预览 / 真值回显含码分布与「受保护」 / `REJUDGE` 口令门禁 / 回执含备份路径与两类审计 / 备份失败原样显示无成功回执 / 干净态无按钮 / 只剩盖戳仍可执行 / IPC 抛错不装干净） |
| 36-D 日志标签 | `src/web/Home/programLogLabels.ts`：`kernel:rules:rejudge-backup`/`-backup-fail`/`-rejected`/`-run` 四条中文标题 + `rules:rejudgePreview`/`rules:rejudgeRun` 通道说明 | 纯映射；手测报告要求在日志页按中文标题核对 |

> 诚实边界（批次36）：① **口径分工要记牢**——判定规则变→重判（本节，不需 L0 写密钥、不调 LLM、不动采集游标）；采集规则变（角色白名单那类）→清空重采（批次35）；两者都变→先重判再补采；② 重判**不产生新 L0、不改 L1–L6 正文**，所以它不会把「助手侧结论」补回来，删除不可逆，唯一退路是回执里的备份目录；③ 预览与执行之间若有新写入仍会有差，卡片每次执行前重拉预览；④ `pinned`/`locked` 与缺 L1 行一律保留（后者是批次24/28-C 遗留账本清理的职责，本模块不猜）；⑤ 回放器依赖 Node ≥ 24 直接跑 `.ts`，纯浏览器模式无主进程 IPC，卡片如实不可用；⑥ 用户提的「L0 与 L1–L6 拆两个文件存储」是独立改造，**本批次未做**，已立项为批次37（拆库 + 首启强制选两个库位置 + L0 管理密码 + 双库备份 + 按 L0 重建 L1–L6）——**批次37 已于 2026-11-02 落地，见下一节**。

---

## 批次37（2026-11-02）：L0 与 L1–L6 拆成两个库文件 + 首启强制选位置 + 双库备份 + 恢复码找回 + 按 L0 重建

> 起因（用户原话）：「执行36-D「L0 与 L1–L6 拆两个库文件」，软件首次启动需强制用户指定L0库和L1-L6库位置，并且L0库和L1-L6库要增加备份功能」；追问「原数据库最好搞成密码忘记可找回的渠道，数据是宝贵的万一忘记密码数据就废了损失比较大」；加上批次36 就挂在那儿的口径「我说的删除库只是删除 L1–L6 的库，不用重新读，直接从 L0 重新生成」。
> 五项拍板（AskUserQuestion）：① 升级上来的老指针**也走强制向导**；② 粒度=**原数据库与记忆库各自选目录，可同目录也可分开**；③ 首启**强制先设 L0 管理密码**；④ 按 L0 重建的入口**一起做**；⑤ 找回机制=**恢复码 + 恢复卡**，码**一次性**（用过即当场换新码、新卡必须重新导出），且**必须先导出一张卡才算走完向导**。
> 拆库前本机账本的硬事实（决定了技术路线，2026-11-02 实测）：`memories.db.json` 1642 行里 **1641 行带明文 `content_orig`（≈5.78 MB）**、`content_l0_enc`（v2 信封）**0 行**、`has_l0` **0 行**、**没有 `memories.l0.json`**；`l0-keyring.json` **已存在**（2026-11-01 17:06 UTC+08:00 由批次37 之前的 `l0:setup` 建好：`v:2`、`admin_wrap` 有、`grants`/`requests` 各 0、**`recovery_wrap` 没有**）→ 键环立着了、它保护的密文一份都还没有，所以**存量搬家必须先解锁 L0 写密钥**，而本机向导的「设 L0 管理密码」这一步会按真值回显成「已设过」，只剩「重新发码 + 导出这张卡」。

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 37-A L0 独立库文件（真正的「拆库」） | **新文件** `src/core/memagent/l0Store.ts`：`L0BlobStore` 接口 + `FileL0BlobStore`（文件格式 `{version,items:{[mem_id]:{envelope,sealed_at}}}`、0600、`isSealedL0` **只放行 v2/v1 信封，明文写入直接抛 `L0NotSealedError`**；文件读不动抛 `L0StoreCorruptError`（原件改名隔离 + 落 `kernel:l0:store-corrupt`，绝不静默当空库）；被别的进程持有抛 `L0StoreLockedError`）+ `InMemoryL0BlobStore`（单测/纯浏览器）。`fileStorage.ts` 新增 `l0?: L0BlobStore` 选项与 `l0Store` getter：写入时把行上的 `content_l0_enc` 搬进 L0 库、行上只留 `has_l0: true`；删行/清 L0 时同步删密文不留孤儿；**行说有自己的 L0 而库里没有 → 显式断链错误，绝不当空正文返回**。IPC `l0:blobs`（需会话）批量回读密文，解密仍只走 `l0:unlock` + `l0:decrypt`（浏览/检索路径永远拿不到明文）；渲染层只读门面 **新** `src/web/shared/l0BlobStore.ts`（`getAll` 一次取完整库、不解密不缓存正文，写/删/枚举一律显式 `E_NOT_IMPLEMENTED`——渲染层永远不是 L0 库的写者），由 `src/web/kernel.ts` 注入内核 browse | `l0Store.test.ts` 27 例（三条红线逐一钉死：只收密文 / 两库都不静默空库 / 断链显式报错，另含 browse 双源信封）、`l0BlobStore.test.ts` 6 例（渲染层只读、写删显式拒绝） |
| 37-B 首启强制向导（第 20 个入口） | 新入口 `setup.html` + `src/web/setup/SetupPage.tsx`/`setupEntry.tsx`。**门禁判据在主进程，页面只是载体**：`main.ts:276` `isWizardIncomplete()` = `!isSetupComplete(pointer)`（指针里的 `ledgerDir` + `l0Dir` + `setupDone`），`main.ts:281` `mainWindowUrl(staticPort, wizardFirst)` 向导没走完直接进 `setup.html`；`chooseLibraryDir(s)` 用原生对话框分别选两个库的目录（**取消 = 诚实退出，不塞默认值、不带半配置继续启动**）。`registerSetupIpc`（`main.ts:1967`）六条通道 `setup:state / reselectDirs / setL0Password / regenCode / exportCard / finish`：不设会话，换成更硬的本机判据——设密码只在**密钥环尚无 `admin_wrap`** 时允许、`finish` 只在**本次真导出过一张恢复卡**才落 `setupDone`、卡面走主进程原生「另存为」（不落数据根）。改选目录后由 `adoptLibraryFilesIntoPlace` 把库文件核对/补送到新目录（不删源），**路径在 `app ready` 前解析，改完要重启才生效**。preload `setup.*`（`preload.ts:171-176`）→ `hostBridge.ts` 六条通道 | `SetupPage.test.tsx` 14 例（进度一律按 `setup:state` 真值回显；恢复码明文只在发码那一次显示，主进程说不回显时页面绝不编一个；三步没走完「完成设置」不可点；主进程拒绝就原样显示原因、绝不跳主界面）、`setupEntry.test.tsx` 2 例、`dataRoot.test.ts` 20 例（`resolveLibraryPaths` / `isSetupComplete` / 老指针兼容读取）、**`e2e/setup.spec.ts` 12 例（批次37-H 补记：跑真 dist 产物——不打桩验诚实降级，打桩 `window.api.setup.*` 验三步闸门/发码只显一次/导出/finish 真导航，桩逐条镜像 `main.ts` §6e 的返回与拒绝文案；已用变异验证过它不是永远绿）** |
| 58 首启向导按定稿图**逐字复刻**（备份必选 · 精炼大模型可选） | 版式红线：标题条 + `setupDone` 胶囊 + 「进度 · 三步全部完成才可进入应用」三格绿框 + ①两库位置 / ②设置 L0 管理密码 / ③恢复卡预览 三张白卡 + 底部固定条（`① ✓ ② ✓ ③ ✓ 本次已导出 · 三步全 ✓ → setupDone 置真…` +「进入应用 →」）+ 三段状态栏；`src/web/setup/setupPage.css` 把该页配色固定成定稿稿的浅色值（纸灰底/白卡 12px 圆角/绿框/紫主按钮/橙注记/红警示），不随宿主主题漂移、不借用其它页的 chip 组件。图中示例假数（D:\MemoryData、a3f9-c21e、11,958 行）全部换成 `setup:state` 真回读，恢复卡时间取内核 `created_at`，绝不拿假数冒充真实读数。用户上一条两项需求以**图中同款控件**落位：备份路径（必选）放 ① 卡内第三行同款两列字段，点「选择目录」即落盘；精炼大模型（可选）放 ③ 后一张同款白卡 ④，跳过弹窗同款白卡。密码口径按图 ≥12 位 + 大小写/数字/符号（内核下限仍是 8，页面更严不冲突）。新增五条 §6e 通道（`ipcChannels.ts` → `main.ts registerSetupIpc` → `preload.ts setup.*` → `desktop/hostBridge.ts`）：`setup:chooseBackupDir`/`setup:setBackup`/`setup:llmTest`/`setup:llmSave`/`setup:skipLlm`；`wizardOpen()` = 指针 `setupDone !== true`；`setup:finish` 新增「备份至少一处」硬判据。备份按组拆两处：`backupFiles.ts` 的 `groupOfKind`/`backupTargetDir`/`backupTargetDirs`（ledger+audit 一组、l0+keyring 一组，**密钥环必须跟原数据库同处**；老配置只有 `dir` 时行为不变），`runBackupOnce` 逐文件选目录，`listBackups` 合并两处回 `dirs`；记忆库管理卡 `KbManagementCard` 在分组目录有值时如实显示，不用「默认」冒充 | `backupFiles.test.ts` 5 例；`SetupPage.test.tsx` 25 例；`setupEntry.test.tsx` 2 例；`e2e/setup.spec.ts` 16 例（真 dist 产物：三步进度、备份选完即落盘、拨测闸门、跳过弹窗代价、备份没设时主进程也拒 `setup:finish`）。诚实边界：真原生目录/另存为对话框、真 LLM 出网、`setupDone` 落盘不在 E2E 覆盖内 |
| 58-B 写入表单页按定稿图重做（**只改 write.html 这一页**） | 用户 2026-11-11 明确「只改写入表单页」：本轮只动 `src/web/write/` 与 `e2e/write.spec.ts`，其它页面不碰。版式按定稿：无页签单页、淡绿方格纸底、顶部 `WRITE 写入记忆` + INGEST 副标题；两栏 grid（左 FORM + RECEIPT / 右 DEDUP + L0 UNLOCK，两栏 stretch 底边齐平），**RECENT WRITES 跨整页宽度独立成行**（第三轮视觉审核后修正：原先误放进左栏导致右栏矮一截）。标签字段逐字提取：`内容（L0 原文 · 封存后脱敏生成 L1）`/`类别`/`来源 agent`/`标签来源`/`session_id（必填 · 只读）`/`project_id（必填 · 只读）`；FORM 卡头右「L0+L1 质量门 v3 · 有效字 <30 且无硬事实则拒」，正文下「约 N token · 含硬事实（命令行/文件大小）· 豁免字数门槛」，三列紧凑左对齐、绿描边标签 chips、单枚绿色「写入记忆」+「写入必须快 · 不同步调 LLM」。DEDUP 卡有橙色进度条轨道 +「最接近」占位按钮；L0 UNLOCK 卡常驻密码框 +「解锁并自动重放」（非管理员禁用并说明，不给点了必失败的按钮）；RECEIPT 红条 + 四行 kv；RECENT WRITES 五列表头。四轮视觉审核（定稿图 vs 真构建产物实拍）后判定「按格式来、可交付」。全部接真：draft 真实生成（session_id=`newRequestId`、project_id 全局注入）、token 实算、类别预览取内核 `policyFor()`、查重取真实账本、回执取内核 ma.write、最近写入取账本审计行；定稿图里的示例正文/标签/session/相似度/回执行一律不落代码（空库即真实空态）。单测 testid 与断言全部保留（类别预览 / 精炼提示 / 判重口径说明等长文案收进 `wr-testonly` 隐藏钩子） | `src/web/write/__tests__` 6 文件 48 例全绿；`e2e/write.spec.ts` 3 例；全量 `test:gate` 233 文件 / 2701 例 0 失败；`test:e2e` 139/139 |
| 37-C 存量搬家（明文 `content_orig` → L0 库） | **新文件** `src/core/memagent/l0Split.ts`：`scanLedgerForSplit`（只读预览）/ `splitLedger`（执行）——**明文必须先经 L0 写密钥封存成 v2 信封才许搬**，没解锁就整轮拒绝；行上已有的 v1/v2 信封原样搬家（**不重封**，重封要旧密码，那是 `l0:migrate` 的活）；解析不出的既不搬也不删；完整性核对（孤儿/断链）如实点名，单行失败不中断整轮，再跑一遍幂等零写盘，审计成对且不含正文。IPC `l0:splitPreview`（需会话）/ `l0:splitRun`（需管理员 + 逐字 `SPLIT` + `backupBeforeKernelChange('l0-split')`）→ 卡片 `src/web/security/L0SplitCard.tsx` | `l0Split.test.ts` 9 例、`l0SplitFile.test.ts` 4 例（跑在**真实两个文件**上：拆完的记忆库文件里搜不到一个字节原文 / 行只留 `has_l0` 可检索正文不动 / v1 信封原样搬家 / 重开两文件后查阅能取回原文）、`L0SplitCard.test.tsx` 11 例 |
| 37-D 双库备份 | **新文件** `src/electron/backupFiles.ts`（纯函数配方，主进程与单测同一真源）：三前缀 `memories-`（记忆库）/ `meml0-`（L0 原库）/ `l0key-`（密钥环）+ 同一时间戳；`planBackupFiles` 只收真实存在的源、缺哪个就在回执里明说缺哪个；`selectBackupsToDelete` **每个前缀各留 keep 份**（互不挤占）；`tsOfBackupName` / `sortBackupsNewestFirst` 按时间戳段排序（三类前缀长度不同，整串排会让一个库独占榜单）。接线：`main.ts:624` `backupPaths()`、`:640` `runBackupOnce`、`:982` `backupBeforeKernelChange(dirPrefix)`（重判 / 清空重采 / 存量拆分 / 按 L0 重建 / L0 迁移全部先备份，**备份失败直接拒绝**）；参数页 `KbManagementCard.tsx` 显示两个库的真实路径与三类备份历史 | `backupFiles.test.ts` 10 例（只备记忆库 = 不完整备份 / 份数按库分算 / 历史按时间戳段排） |
| 37-E 按 L0 重建 L1–L6（「删的只是 L1–L6 那份库」） | **新文件** `src/core/memagent/rebuild.ts`：`makeL0Reader`（原文**只有两条来源**——行上历史明文，或经**管理员的 L0 查阅会话**解密；四类取不到原因码 `no_source / broken_link / view_locked / bad_envelope`）、`scanRowsForRebuild`（预览）、`rebuildLayersFromL0`（执行：原文 → `checkL0ToL1Quality` → 新 L1 →（可选）逐层 L2–L6 过 `checkLayerSpec` → 重算 `sha256` / `embedSync(L1)` 向量 / `layer_specs` / `layers_generated_at` / `quality_gate_v`）。管道函数 `makeLayerGenerator` / `buildL6Input` / `layerSpecsFrom` 由 `memories.ts` 导出复用，**与正常写入同一条管道，不复制实现**。IPC `l0:rebuildPreview`（需会话）/ `l0:rebuildRun`（需管理员 + 逐字 `REBUILD` + `view_locked > 0` 时在**备份之前**整轮拒绝 + 双库备份）→ 卡片 `src/web/security/RebuildFromL0Card.tsx`（卡内解锁/锁上查阅会话走 `l0:unlock`/`l0:lock`，解锁后带 `l0_session_id` 重拉预览） | `rebuild.test.ts` 12 例（预览只读但真读原文 / 执行覆盖正文并重算指纹·向量·戳 / 按当前质量门删应删行 / pinned+locked 与取不到原文的行一律不碰 / 缺管理员·缺备份拒绝 / LLM 可用才炼深层、残缺如实 `llm_partial` / 四类原因码各一条 / L0 原文绝不进审计）、`RebuildFromL0Card.test.tsx` 12 例（回执 `not.toContain` 任何原文） |
> **适用边界（批次41-O 补）**：37-E「按 L0 重建」救的是**整份 L1–L6 库丢了 / 要整库重造**（原文还留在 L0 库里或行上）；它**救不回逐行删除**——`ledgerReset`（清空重采）/ `rejudge`（规则重判）/ 手动删某行时，其 L0 密文被**同步销毁**，重建对那行只能按「取不到原文」跳过。逐行删除的唯一退路是执行前落的那份备份目录，故批次41-O 在 `RulesRejudgeCard`/`LedgerResetCard` 的预览/回执里都明写「连带销毁 N 条 L0 原文」（`with_l0_cipher`，见批次41-O 节）。
| 37-G L0 忘记管理密码找回（恢复码 + 恢复卡） | **新文件** `src/core/memagent/l0Recovery.ts`：`generateRecoveryCode`（32 字节 = 256bit 随机数，**不是密码的衍生物**）、`normalizeRecoveryCode`（只归一空白，不给别的宽容）、`wrapDekWithRecovery` / `unwrapDekWithRecovery`、`createKeyringSecrets`（**同一个 DEK 包两份**：`admin_wrap` 用管理密码派生 KEK、`recovery_wrap` 用恢复码派生 KEK）、`keyringFingerprint`、`buildRecoveryCard`（纯文本卡：码 + 库指纹 + 对应文件路径 + 红线，**绝不含管理密码**）、`RECOVERY_BAD_CODE`。`l0vault.ts` 新增 `initL0WithRecovery` / `rotateRecoveryCode` / `recoverWithCode` / `recoveryStatus`（恢复成功当场作废旧码换新码；**码错算进同一套 5 次锁定链路**；DEK 不变 → 恢复前封的信封用新密码照样解得开；状态接口只回「有没有 / 指纹 / 时间」）。IPC `l0:recoveryStatus / recoveryInit / recoveryIssue / recover / recoveryExport` + `l0:changePassword`（**全部仅管理员**），卡面导出走主进程原生「另存为」 | `l0Recovery.test.ts` 8 例、`l0VaultRecovery.test.ts` 13 例、`L0RecoveryCard.test.tsx` 13 例 |
| 37-日志标签 | `src/web/Home/programLogLabels.ts`：`dataRoot:setup:*` 八条（两库目录已指定 / 未选即退出 / 库文件已核对补送 / 首启已设 L0 密码 / 设密码被拒 / 进入首启向导 / 已完成跳过 / 向导完成含恢复卡已导出）、`kernel:l0:split-*` 四条、`kernel:l0:rebuild-*` 四条、`kernel:l0:recovery-*` 四条、`kernel:l0:store-corrupt`，加 `setup:*` 与新增 `l0:*` 通道的中文说明 | 纯映射；手测报告要求在日志页按中文标题逐条核对 |

> 诚实边界（批次37）：① **「拆库」不等于「换个地方躺明文」**——`isSealedL0` 只放行 v2/v1 信封，明文进不了 L0 库，所以 1641 行存量必须先解锁 L0 写密钥才能搬（`l0:splitRun` 没解锁就整轮拒绝，不解锁就保持现状不写）；② 向导的门禁是主进程的 `isSetupComplete` + 各条 IPC 自己的本机判据，**绕过页面也进不了数据面**；向导内改选两库位置**要重启才生效**；升级上来的老指针没有 `setupDone`，**照样进向导**；③ 恢复码**一次性**：用过即作废并当场换新码，**新卡必须重新导出**；码明文只在发码那一次的返回值里出现一次，绝不进日志与审计。**红线（卡面、恢复卡正文、AGENTS §9 三处都写了）：管理密码与恢复码同时丢失 = L0 原数据库不可恢复**，解密能力没有任何服务端兜底；④ 重建**不开新的解密口子**：`view_locked` 行在备份之前整轮拒绝，取不到原文与 `pinned`/`locked` 一行不碰（重建不是顺手清理，没有证据就删等于凭空丢数据），不勾「同时用 LLM 重炼」就把 L2–L6 清空并记 `refined_by=stub`（预览用 `rebuild_deep_cleared` 提前告知会清多少行）；⑤ 纯浏览器（`npm run dev`）无主进程 → 向导与五张 L0 卡（管理 / 拆分 / 旧数据迁移 / 恢复 / 重建）如实显示不可用，绝不用页面内存对象冒充真文件；`setup.html` **已有点击级 E2E**（`e2e/setup.spec.ts` 12 例，见批次37 报告 §8），但 E2E 栈里同样没有主进程 → **`setupDone` 落盘、主窗口真被拦在向导、原生选目录/另存为、真密钥环与 DEK 封装、SPLIT/REBUILD 路径仍不在 E2E 覆盖内**（由 `dataRoot.test.ts` + `SetupPage.test.tsx` + 各卡单测覆盖），首次真机走查见 `specs/MANUAL-TEST-FIX-BATCH-37.md` §4.1；⑥ 拆完库后 `memories.l0.json` 是**唯一的原件副本**，双库备份只保证「这台机器上三个文件都有退路」，**不能替代离线副本**——请与密钥环、恢复卡分开存放。

---

## 批次38（2026-11-02）：§4.4.6 旧数据迁移拆成独立卡片 + 实机执行台账校正

> 起因（用户原话）：「**旧数据迁移请单独拆出一个卡片**，点击迁移旧数据后显示：扫描 1642 · 明文迁移 0 · v1 迁移 0 · 待处理 0 · 跳过 1642 · 备份 …`backups/l0-migrate-2026-11-02T13-03-23-744Z`」。
> 顺带一条实机事实校正：批次37 交付时文档写着「真实账本 1641 行明文存量**一行未搬**」，用户截图 + 本机内核审计证明**已经搬完**（见下表「实机台账」）。文档失真就改文档，不留给用户猜（AGENTS §8）。

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 38-A 旧数据迁移独立卡 | **新文件** `src/web/security/L0MigrateCard.tsx`：把 §4.4.6 那段从 `L0AdminCard.tsx` 整块拆出（管理卡删掉 `l0-migrate-form` / `l0-mig-report` 与 `doMigrate`、`migOldPw/migReport/migBackup` 三个 state 与 `coreL0Migrate`/`L0MigrationReport` 两个 import，只留密钥环本体），挂在 `SecurityPage.tsx` 的 `L0SplitCard` 之后。通道不变（`coreL0Migrate` → `l0:migrate`，仅管理员 + 迁移前 `backupBeforeKernelChange('l0-migrate')`）。三条口径：① **写密钥未解锁不给点**，且 `l0:status` 读不到时按「未确认」处理（同样禁用并明说「本机读不到密钥环状态」）——**绝不凭空重加密**；② 新增独立的「刷新写密钥状态」按钮：解锁动作发生在上方管理卡，本卡原来只在挂载时拉一次状态，导致「解完回来按钮还是灰的」，现在点一下即重判、不必刷新整页；③ 回执只报计数与备份目录，`pending > 0` 写明**这些行一行没动**（迁移不是顺手清理），全零时如实说「本轮无事可做：行上已没有明文，也没有遗留 v1 信封」。卡尾固定说明**先换封法（本卡）、后换地方（37-C 拆分卡）**的分工，避免用户在拆完库后再点 SPLIT 却看到「本轮搬入 0」以为没生效 | `L0MigrateCard.test.tsx` 8 例（非管理员不给入口且不拉状态 / 未解锁禁用且点了不发 / 状态读不到仍禁用 / 逐字回显实机那条 no-op 回执与备份目录 / 旧密码原样下传并当场清空输入框且不出现在回执 / `pending>0` 警告含「一行没动」 / 内核抛错只显示原因不显示成功回执 / 点刷新后放行）+ `SecurityPage.test.tsx` 10 例（含新加的「迁移表单不在 `l0-admin-card` 里」的归属断言）。**已做变异验证**：把禁用条件改成只剩 `busy` → 3 例失败，确认这三条门禁不是空断言 |
| 38-B 实机台账（本机数据根实测，UTC+08:00） | 内核 `security_change` / `memory_op` + `actions.log`：20:36:48 `l0_recovery_rotated`（指纹 `4f433527`，`user=setup:first-run`）→ 20:38:52 `l0:recovery-exported` `L0恢复卡-4f433527.txt`（1179 字节）→ 指针 `setupDone:true`；20:57:52 `l0_migrate` `scanned 1642 · migrated_orig 1641`（明文全封 v2，经 37-A「写入即搬」进 L0 库，行上只留 `has_l0`）→ 21:03:23 第二次 `migrated_orig 0 · 跳过 1642`（用户截图那条）；21:25:19 `rules_rejudge` `total 1642 · purge 57 · restamped 1585 · by_code {narration 36, thin 17, identity 3, capability_list 1}`，**与批次36 只读回放预测逐字一致**；`l0_split` 审计 **0 条** = `l0:splitRun`（逐字 `SPLIT`）从未真机执行，因为已无事可做。当前库面：记忆库 1585 行 / `has_l0` 1584 / 明文 0 / 行上信封 0 / `quality_gate_v` 全 2；`memories.l0.json` 1584 条 · 9.52 MB；密钥环顶层键是 `recovery`（不是 `recovery_wrap`）。**仍未真机执行**：`REBUILD`（按 L0 重建）、`RESET`（清空重采） | 台账来自命令行实测，非推断；手测报告 `specs/MANUAL-TEST-FIX-BATCH-38.md` §3 |

> 诚实边界（批次38）：① 本批**只动渲染层卡片编排**，`l0:migrate` 的内核实现、备份前置与审计字段一个都没改，所以旧数据迁移的行为与批次37 完全一致（回执数字对得上实机）；② 独立卡挂在 `L0SplitCard` 之后是**顺序即分工**的表达（先重封、再搬家），不是新的执行依赖——两卡各自独立可用；③ 38-B 的台账说明批次37 文档里的「一行未搬」已失真，该句已在 `specs/需求规格书.md` §19.22（批次37 小节）诚实边界③⑦ 就地校正，`specs/MANUAL-TEST-FIX-BATCH-37.md` 的历史快照表述（§2「拆库前本机账本的硬事实」）保留不改，因为那写的是**动手之前**的状态；④ 纯浏览器（`npm run dev`）下本卡与其余 L0 卡一样没有主进程数据面：`l0:status` 读不到就按未解锁处理、按钮禁用，绝不假装迁移成功。

## 批次39（2026-11-02）：重新设计精炼器 —— 写入只落 L0+L1，L2–L6 交给后台补炼队列

> 起因（用户原话）：「**重新设计精炼器生成L2-L6**」，前一条是「L2-L6是怎么生成的？怎么没有数据？」。
> 实测的账本硬事实（2026-11-02，本机数据根）：`memories.db.json` **1585 行全部** `layer=L1` / `refined_by=stub`，带任一 L2–L6 正文的行 **0**；而 LLM 网关是健康的——`llm-config.json` 6 个引擎里 **5 个已启用且拨测成功**（ollama 352ms / custom agnes 475ms / custom agnes 1608ms / openrouter 2058ms / zhipu 2497ms；deepseek 未启用）。
> **真因不是模型、不是密钥、不是网络**：`main.ts` 采集器构造 `WriteCtx` 时**不传 `llm`/`llmModel`**（同一文件里批次37-E 的 rebuild 通道是传 `llmGateway` 的），`mcp.ts` / `mcpHttp.ts` 又硬编码 `new FakeLlmProvider()` → `makeLayerGenerator` 的 `canLlm` 为假，阶梯第一步就停在 L1。**MCP 那两个桩是用户明确要求保留的设计（「MCP HTTP 写入只落 L0，脱敏后才能产出L1」），不是待修的 bug。**

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 39-A 队列纯函数与落盘 | **新文件** `src/core/memagent/refineQueue.ts`：`refine-queue.json`（0600，`{version,enabled,day,dayRows,items:{[mem_id]:{state,reason?,layers?,refined_by?,llm_calls?,at}}}`，**只有 mem_id 与状态，正文/密文一个字不落**）、`clampRefineQueue`（坏文件按空队列起，不炸启动）、`enqueueRows` 幂等入队（`added/already_queued/settled/protected_skipped/not_eligible` 五计数）、`nextPending` 内含**未启用 + 当日额度**两道闸门、`markRefined`/`markRefineFailed` 计当日额度、`markRefineSkipped` **不计**（没有真实产出就不烧额度）、`settleRowOutcome` 把单行结果映射成 done/skipped/failed、`retryFailed` 手动放回失败行、`summarizeRefineQueue` 出 UI 进度。三条拍板常量：`REFINE_MAX_ENGINES_PER_CALL=3`、`REFINE_MAX_ROWS_PER_DAY=500`、`dayKey` 按 **UTC+08:00** 记自然日。**〔41-I 后续：每日额度改运行时可调〕** `RefineQueueState` 新增 `cap_enabled`/`cap_rows`，`effectiveCap()`（限额→`cap_rows`，不限额→`Infinity`）取代常量做闸门，`setRefineCap` 纯函数 + `refine:setCap` IPC（仅管理员）+ 卡片「限额/不限额」开关与数字框（不限额时数字框灰）；`REFINE_MAX_ROWS_PER_DAY=500` 降为「默认值 + 坏值回落」，`summarizeRefineQueue` 的 `day_limit`/`day_left` 不限额时回 `null`（绝不上线 `Infinity`） | `refineQueue.test.ts` 19 例：跨日计数（**这一例抓出真 bug**：跨日后新日第一行的额度被算成 0，日额度形同虚设）、额度只由 done/failed 消耗、skipped 不消耗、`enabled=false` 直接不出队、落盘重载续炼、文件不含正文、受保护/不合格行不入队、`settleRowOutcome` 四种映射、`retryFailed` 计数 |
| 39-B 单条引擎预算 ≤3 | `LlmGatewayProvider` 第 4 个构造参 `maxEnginesPerCall`（缺省取核心的 `REFINE_MAX_ENGINES_PER_CALL`）：`race()` 只取 `callOrder()` 前 N 台，全失败时错误里写明「本条引擎预算 N 个已用完，还有 K 个未试」。**方向是 electron→core**（主进程 import 核心常量，不复制数字） | `llmGateway.test.ts` 新增一例：预算 2 时第 3 台引擎**绝不发起请求**（捕获调用序列恰好 `['deepseek','kimi']`），缺省预算 3 则三台全试 |
| 39-C 后台 worker + 两处入队 | `main.ts` **§6f**（注意与批次37-B 首启向导的 §6e 是两个区块）：`REFINE_TICK_MS=15_000` 定时 `runRefineTick` + `refineInFlight` 防重入；**`llmGateway.usable()` 为假时直接 return——不起活、不把行判死、不消耗额度**（没有真实调用就没有失败）；启动 `startRefineQueue` 扫全量存量入队并落 `refine:backfill-scan`；采集器每写完一批把新 `mem_id` 入队（`refine:enqueue-collected`）。`refineRowLayers` **只有产出至少一层才改行**：改行时重算 `sha256`/`layer_specs`/`layers_generated_at`、`version+1`、向量按新 `layer` 重 upsert 而 `content_l1` 与 embedding 不动；每行审计 `memory_op/op='layer_refine'` + `actor='refine_queue'`，**只有层名与计数** | 单行精炼 7 例并入 `refineQueue.test.ts`：五层全产出且审计不含正文、中途违规→`llm_partial`、L2 就违规→**整行一字不改**、无 LLM/`deleted`/缺 L1/`pinned`/`locked`/幽灵 id 全部拒动、LLM 抛错只记 `refine_error`、向量 layer 元数据前进且与 L1 余弦≈1 |
| 39-D IPC + 参数页卡 | `ipcChannels.ts` 四条：`refine:state`（需会话）/ `refine:setEnabled` / `refine:backfill` / `refine:retryFailed`（三条均**仅管理员**）→ `preload.ts` `refineQueue` 命名空间 → `desktop/hostBridge.ts`；渲染层桥 `src/web/params/refineQueue.ts`（把主进程回执收成 `RefineResult{ok,view,error,report?,retried?}`，浏览器模式如实「不是桌面宿主环境」）+ 卡片 `RefineQueueCard.tsx`（挂在 `ParamsPage.tsx` 紧跟 LLM 引擎卡；20s 轮询；进度 / `今日 X/500 还剩 Y` / 队列文件路径 / 三条口径写在卡面 / 引擎不可用时「只排不炼」告警 / 失败行为 0 时禁用重试） | `RefineQueueCard.test.tsx` 8 例（浏览器降级 / 管理员按主进程数字原样显示含 UTC+08:00 时刻 / 成员三控件禁用但刷新可用 / 入队四计数回执 / 开关把布尔值真传主进程 / `failed=0` 禁用重试、有失败才回显行数 / 引擎不可用文案 / 主进程拒绝只显示原因不假装 0 待炼） |

> 诚实边界（批次39）：① **补炼会真调引擎、真花钱**——今日拨测延时序下，单条 3 台预算恰好是 ollama + 两个 agnes 云端引擎，openrouter/zhipu 排第 4/5 因而在补炼里不会被调用；不想花云端钱就停用引擎或关掉「开启后台补炼」，`price:0.01` 价档仍是 §19.8 的记账口径、**不是厂商账单**；② 本机 7B 单次精炼实测 ~28s → 一行五层约两分钟，**500 行/日是上限不是目标**，实际吞吐由模型速度决定；③ 层级规格违规判废 → 该层留空、整行按已产出层收尾标 `llm_partial`，本机小模型概率不低，这是如实记账不是失败；④ `main.ts` §6f 的定时与入队接线**没有自动化测试**（纯函数 19 + 卡片 8 + 网关预算 1），需按手测报告在实机核对 `refine-queue.json` 与 `actions.log`；⑤ 队列文件不在数据根迁移白名单——丢了等价于重新扫存量入队，不丢数据；⑥ **与批次37-E 的分工**：补炼只**加**深层、不动 L1；REBUILD 是整行重造（新 L1 + 深层）且需要 L0 查阅会话解密原文。删库要恢复→REBUILD，想让存量长出 L2–L6→本队列；⑦ 纯浏览器模式没有主进程 → 卡片如实显示不可用，绝不用页面内存对象冒充队列。

---

## 批次40（2026-11-03）：短料在入库那一步就拦掉 + L2–L6 规格重新梳理（绝对字数 → 按源文相对）

> 起因（用户原话）：「**在L0清洗脱敏生成L1的时候就要把字数少的过滤掉，不是等到精炼才过滤**」+「**L2-L6精炼逻辑重新在梳理下**」。
> 批次39 队列真跑之后的实测（本机数据根，2026-11-03）：`refine-queue.json` 入队 **1584 行 = done 262 · failed 238 · pending 1084**，当日 **500 行额度用满**；238 条失败的原因**全是同一句**「首层（L2）就没有产出：模型答复不合规格或为空」。
> 追下去不是模型的锅，是**规格结构性不可能**：批次39 的层级规格是绝对字数下限（L2 ≥50 字），而真实账本的 L1 就是短——1585 行（缺 L1 **0** 行）按有效字分布 **<30 字 422（26.6%）· 30–59 字 493（31.1%）· 60–119 字 459（29.0%）· 120–239 字 150（9.5%）· ≥240 字 61（3.8%）**。对着 18 字的源要求写 50 字摘要，唯一「达标」办法就是编料——那正是批次24 整批清掉的 stub 幻觉产物的来源。
> 用户拍板（AskUserQuestion）：入库门槛用**双条件**（短 **且** 无事实才拦，不做纯字数一刀）；改动范围**五条一起改**。

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 40-A 规格相对化 + 格式契约 | `src/core/memagent/layerRules.ts`：`LayerSpec` 新增 `minRatio`（L2 0.4 / L3 0.35 / L4 0.3 / L5 0.25）与 `mustStartWith`，`minChars` **语义降为「没有源文时的兜底地板」**。新函数 `layerBand(spec, source?)` 三条夹逼：① 下限 = 源文字数 × `minRatio` 且不低于地板；② 相对下限**最多吃掉本层上限的 80%**（`Math.floor(maxChars*0.8)`，否则 5000 字长源把下限顶穿上限，变成写不进去的死规格）；③ **上限同时受源文约束** `min(maxChars, 源文长度)`——摘要是压缩不是扩写，产物比源长直接判废。`mustInclude` 全文 `text.includes(k)` 扫描 → `mustStartWith` 查开头（L4「适用场景」/ L5「边界条件」），旧口径实测把 L4 全灭（库面 L3 116 行 vs L4 1 行，模型换个说法就判废）；标准没放宽，只是**变成可达成**，因为契约同时被写进了提示词的输出格式。`checkLayerSpecDetailed(spec, text, source)` 返回 `LayerViolation[]`（`{layer, code, reason}`），`LayerViolationCode` = `empty / too_short / too_long / missing_keyword / bad_prefix / bad_json`；`checkLayerSpec` 保留为「只要中文清单」的薄封装 | `refine.test.ts`「每层生成规格（§2.1 / §16.1）」describe：`layerBand(l2)` 无源=`{12,300}`、18 字源=`{12,18}`、200 字源=`{80,200}`、5000 字源=`{240,300}`（上限夹住）、4 字源的 L5=`{10,10}` 不死规格；`depthCapFor` 逐档边界 29/30/59/60/119/120/240 |
| 40-B 短料在入库那步就拦 | `src/core/memagent/qualityGate.ts`：`QUALITY_GATE_VERSION` **2→3** + `QualityBlockCode` 新码 `short_low_signal` + `layerRules.ts` 新常量 `MIN_MEANINGFUL_WITHOUT_FACTS = 30`。判定放在**所有具体噪声码之后**（保证旁白/身份仍记它们自己的码）：`meaningful < 30 && !hasHardFacts && !hasTechEvidence` 才拒。**三道豁免而不是两道**——`hasTechEvidence` 沿用批次35 已拍板口径，否则「请帮我做一个SolidWorks插件,要求:批量转换文件格式」「优化 PostgreSQL 索引」这类批次35 明确放行过的短料会被重新杀掉（口径冲突优先于字数门槛）。分工：`MIN_MEANINGFUL_CHARS=10` 管空串/纯符号兜底，`30` 管「没有信号就不配占记忆位」。写页 / MCP / 采集器 / 补炼队列四处同一份 `checkL0ToL1Quality`，不再有「入库放行、精炼才发现」 | `qualityGate.test.ts` 34→**42** 例，新增 describe「批次40 短且无信号门」：拦「开始实施。先创建解决方案和项目文件。」这类纯短句；带硬事实（错误码 / `40001` / `pool_size=5`）或带具体技术名词的短句必须放行；`code` 逐条断言且**不与 `thin`/`narration`/`identity` 串码** |
| 40-C 深度按料给 + L6 独立通道 + 停在哪儿记哪儿 | `layerRules.ts`：`DEPTH_CAP_BANDS`（≥240→L5 / ≥120→L4 / ≥60→L3 / ≥30→L2 / `<30`→**null，不炼深层停在 L1**）+ `depthCapFor` + `targetLayers(meaningful)`（叙事层按档位给，**L6 恒追加**——它是检索索引 `keywords/projections`，不是压缩摘要，任何深度都能单独产出）+ `isFullyRefined(produced, targets)`（`llm_partial` 的唯一依据，不再拿 `LAYER_ORDER.length` 硬比）+ **`headlineLayer(produced, targets)`**：只有叙事层（本行该炼的 L2–L5）一层不缺时 L6 才算最深层，否则回落到最后一个连续层——**绝不用索引冒充深度**。`refined_by` 语义随之变更：**炼满本行该炼的层 = `llm`**，缺层才是 `llm_partial`。阶梯（`memories.ts` 写入 / `refineQueue.ts` 补炼 / `rebuild.ts` 重建**三条管道同源**）：中间层判废时**跳过 L6 再试它一次**，代价是深度不能再由「有没有 L6」倒推 → 由 `headlineLayer` 补齐。队列侧：`RefineRowResult.to_layer`、每行 `stop_layer`/`stop_code`、`settle()` 在 done 时**清掉上一轮的旧码**（旧结论不能留着冒充本次）、`retryFailed` 清码、`summarizeRefineQueue` 汇总 `stop_codes` | `refineQueue.test.ts` 19→**25** 例，新增 describe「批次40-C：深度按料给 + L6 独立通道 + 停在哪儿记哪儿」：短料行 `targets=['L1']` 且整行拒炼（`code='thin'`）、L4 判废但 L2/L3/L6 到手 → `layer='L3'` + `content_l6` 照常落 + `refined_by='llm_partial'` + `stop_layer='L3'`/`stop_code='empty'`、done 后旧 `stop_code` 被清、`retryFailed` 清码、`summarizeRefineQueue.stop_codes` 聚合。`refine.test.ts` 50 例含「RAW 脱敏后有效字 50 → `depthCapFor=L2`，料不够就不硬凑深层」「带硬事实过了质量门但有效字 24 → 不炼深层」；`rebuild.test.ts` 同源断言 |
| 40-D 提示词把相对区间与契约说清楚 | `src/electron/llmGateway.ts` `buildLayerPrompt(layer, input, category)`：`layerBand(spec, input)` 现算现写——`长度：X–Y 字（由上游 N 字按本层压缩比算出；写不够就是没内容，写超了就是没压缩，都算废）`；`格式契约：第一个词必须是「适用场景」…不许换成别的说法`（`mustStartWith` 落到 prompt，判定才查得下去）；`保留：源文中出现的关键词不得丢弃（也不得凭空补造）`；L6 仍单独给 JSON 输出格式。上游内容用 `"""` 包裹原样下传，**L0 原文从不上送** | `llmGateway.test.ts` 30 例（含 prompt 含「由上游 … 字按本层压缩比算出」与 `mustStartWith` 契约、区间随源文长度变化） |
| 40-E 队列卡与日志页显示「阶梯停在哪」 | `src/web/params/refineQueue.ts`：`REFINE_STOP_LABELS`（`LayerViolationCode` + 队列自有码 → 中文，**码→中文的唯一映射处**，未知码原样显示不吞）+ `refineStopLabel` + `refineStopRows`（按行数降序，UI 顺序稳定）；`RefineQueueCard.tsx` 进度区新增 `data-testid="refine-stop-codes"` 一行「阶梯停在哪：压得太狠（低于本层下限）（`too_short`）1 行 …」+ 尾部口径说明「『已炼成』不等于『炼到 L6』」，无码时不占位；`src/web/Home/programLogLabels.ts` 的 `NOTE_KEYS` 补 `to_layer/stop_layer/stop_code/refined_by`（`kernel:refine:row` 那三个字段在人话视图也看得见，值只有层名与英文码，无正文） | `RefineQueueCard.test.tsx` 8→**10** 例（按码显示行数 / 未知码原样透出 / 无 `stop_codes` 不渲染该行）、`programLogLabels.test.ts` 新增一例（`detailNote` 必须带出 `to_layer/stop_layer/stop_code/refined_by`） |
| 40-F 存量口径实测（只读） | `npm run rejudge`（2026-11-03 14:10 UTC+08:00，全程不写盘）回放真实 `memories.db.json`：1585 行 → **放行 1461 / 拦下 124**，124 条**全是 `short_low_signal`**、全是 L1、受保护 0；样本形如「开始实施。先创建解决方案和项目文件。」「接下来我们需要怎么做」 | 回放器本身即 `tools/rejudge-dry.mjs`（批次36-B），依赖 Node ≥ 24 直跑 `.ts`；`rejudge.test.ts` 11 例断言预览与实际回执必然一致 |
| 40-G 旧 fixture 与既有断言校正（**改这三处必同步**） | 新相对规格 + v3 门槛打破了 16 例旧回归：`refine.test.ts` / `refineQueue.test.ts` / `merge.test.ts` / `llmHonesty.test.ts` 的样本全部换成**实测过的压缩链**（L1 320 字 → L2 171 → L3 115 → L4 62（`适用场景：`开头）→ L5 52（`边界条件：`开头）→ L6 JSON）——旧的「短源 + 长摘要」fixture **真的该判废**，不是测试写错；`webhook.test.ts` 4 例、`MemoryPage.test.tsx`/`MemoryLayeredPage.test.tsx` 3 例、`e2e/write.spec.ts` 1 例的 fixture 正文本来就会被 v3 拦下 → 给句子加硬事实（`回滚耗时 120 秒` / `网关 504 状态码` / `pool_size=5`），让断言继续打在各用例本来的目标（E2E 那条仍然断言 `E_L0_LOCKED`）。`rejudge.test.ts` 的行戳断言改为 `QUALITY_GATE_VERSION - 1` 参数化，不再硬编码 `v2` | 全绿：单测 **146 文件 / 1681 例**（覆盖率 Statements 81.46% / Branches 73.81% / Lines 84.52%）、`npm run build:electron` + **E2E 106 例** |

> 诚实边界（批次40）：① **只改规则与记账字段，没动数据**——那 238 条 `failed` 是批次39 绝对规格下记的账，本批次**没有回滚队列、没有重炼存量**；要重炼就点参数页「重试失败行」（放回 pending，按新相对规格重跑，**会再次真实调用引擎并消耗当日额度**）。② 124 行 `short_low_signal` 存量仍在库里——安全页「规则重判存量」按钮（逐字 `REJUDGE` + 强制备份）**我没替用户点过**。**〔2026-11-04 校正〕后半句照旧（按钮归用户），前半句已过期**：用户于 2026-11-03 14:43:03 亲手执行，审计 `op=rules_rejudge purged=124`、事前备份 `rules-rejudge-2026-11-03T06-43-03-474Z`，11-04 11:42 回放 `would_block=0`。③ 深度档位是**拍出来的工程常量**（每深一层源料大致翻倍），不是语义理解；`<30 字` 的豁免判据仍是正则与词表，豁免的是**字数**这一维，不是「有没有信息量」。④ `headlineLayer` 只保证「行上报的深度不撒谎」，不证明产物质量——L2 合规但内容编造仍会落库（启发式既有取舍：宁可放过不可错杀）。⑤ `minRatio` 的 0.4/0.35/0.3/0.25 来自「按真实账本长度分布回放，短源链不再整批判废」的实测标定，不是理论值；换模型或换采集口径需要重新标定。⑥ 只排不炼、≤3 引擎、≤500 行/日、正文零落盘这四条批次39 闸门**一条没放松**；本批改的是「炼几层、每层写多少字、为什么停」，不是「花多少钱」。⑦ **红线复述**：L0 管理密码与恢复码同时丢失 = L0 原数据库不可恢复，本批次与找回通道无关。

## 批次41-A（2026-11-03）：内核审计搬出记忆库 —— 追加式 `audit.jsonl` + 归档轮转 + 四源备份（评审 P1-5）

> 起因：评审 P1-5「内核审计只增不减，且非批量模式下每条审计 = 整库 stringify+fsync+rename」。当时报告写「本机库已 25 MB 级」，本次实测校正为 **13.01 MiB**（`memories.db.json` 13,635,138 B，2026-11-03 16:20 UTC+08:00 只读实测；库最后写入 16:00:27）。
> 实测代价（**临时目录复刻，不碰数据根**）：真实库内容 1,475 行记忆 + 11,666 行审计（审计序列化 2,983,840 B = 库的 **21.9%**）；旧路径（整库 stringify → 写 tmp → fsync → rename）中位 **108.44 ms/条**，新路径（单行 append + fsync）中位 **3.78 ms/条** → **约 28.7 倍**；单独 `JSON.stringify(doc)` 中位 31.8 ms。
> 任务附注：「这条不做，P2-9「sync 接线会放大摘要行无向量 + 审计增长」永远不能做」——本批次解除审计这一半，另一半（摘要行向量）= 批次41-B。

| 条目 | 实现要点 | 测试 |
|---|---|---|
| 41-A1 追加式审计账本 | **新文件** `src/core/memagent/auditLog.ts`：`FileAuditLog`（`AUDIT_FILE_NAME='audit.jsonl'`、`AUDIT_ACTIVE_MAX_BYTES=16MiB`）。写=`openSync(path,'a')+writeSync+fsyncSync`（O(记录大小)，不再整库序列化）；`append/appendMany/beginBatch/commitBatch/close`（**落盘成功才进内存视图**，失败原样上抛且批次保留，绝不「标已提交、实际没落盘」）；轮转 `rotateIfNeeded` 只在超闸门时把**整档** `renameSync` 进 `audit-archive/audit-<UTC>-<三位补零序号>.jsonl`（**只换文件、一条不删**；序号恒定存在，否则同毫秒两次轮转的纯字典序会排反）；归档挪不动（占用/权限）就继续在在档上追加，**轮转失败绝不丢审计**。读：`query/list/count/stats`；逐行解析，坏行只计 `skipped_lines`（掉电尾行属正常残留），**整档一行都认不出**才判结构损坏 → `backupCorrupt` 改名隔离 + `AuditLogCorruptError`(`E_AUDIT_LOG_CORRUPT`)。只读镜像（`readonly`）绝不写盘/轮转/改名别人的文件，按**字节增量**跟随写方追加（变短=轮转 → 整体重载）；`readFrom` 用 `Buffer.alloc`（**不用 `allocUnsafe`**：短读时未初始化堆内存可能混进结果，即评审 P2-11 同类坑） | `__tests__/auditLog.test.ts` **11** 例（新）：空账本不抛不预建 / 落盘与新实例顺序读回 / `query` 三种过滤 / 尾行截断容错且 `skipped_lines=1` / 整档不可认→抛码 + `.corrupt` 保内容 + 二次启动空账本 / 批量未提交不落盘·commit 一次落盘·`close` 兜底 / `appendMany` 一次补齐 / **轮转不删数据**（`archive_files=1·rows=3·archived_rows=3·bytes=0`，再追加后归档仍 3 行、`query({request_id:'req_old'})` 仍命中）/ 只读增量可见 + 写方轮转后重载 / 只读绝不写盘改名 / `detail` 结构保真 |
| 41-A2 FileStorage 接上与存量迁移 | `src/core/memagent/fileStorage.ts`：`FileDoc.audit` 降级为**历史字段**；新选项 `auditPath`（缺省 = 记忆库同目录 `join(dir, AUDIT_FILE_NAME)`）与 `auditMaxBytes`（单测闸门）；`appendAudit` → `auditLog.append`；`queryAudit` = **归档 + 在档 + 库里未迁完的 `doc.audit`** 合并（全量真数据口径不变）；**`migrateLegacyAudit()` 是公开的、构造时不调用**——搬之前必须有一次备份（项目不变量），所以由端壳在备份成功后调它，返回本次搬走的行数、库里已空即幂等返回 0、只读实例返回 0；中断风险按**「宁重复不缺失」**处理并写一条 `security_change/op=audit_log_migrate` 可见审计；审计账本读不认时**不掀掉整个存储**（记忆库还读得动），记 `auditCorruption` 后按空账本继续；`commitBatch` 顺序 **L0 库 → 记忆库 → 审计**（绝不先写一条数据没落盘的审计）；`auditStats` getter 出 `rows`（含 legacy）/`migrated_rows`/`legacy_rows_in_ledger`/`corruption` | `fileStorage.test.ts` **37** 例，新增 describe「FileStorage · 审计独立账本（批次41-A）」9 例：缺省 `auditPath` 派生 / 库里 `audit: []` 而 `audit.jsonl` 有 2 行 / **构造不搬（断言库文件字节一字未动 + 历史照旧查得到）→ 显式调 `migrateLegacyAudit()` 才搬 2 行、再调返回 0、二次启动不重复** / **迁移中断 → 重复 2 条 + `audit_log_migrate` 审计** / 只读不迁（显式调用也返回 0）但查得到 legacy 且文件字节不变（写抛 `/只读模式/`）/ 只读镜像跟随写方追加 / `audit.jsonl` 整档不可认 → `corruption` 可见 + `.corrupt` 存在 + **记忆照常读写** / 批量模式攒批与 `close()` 兜底 / `auditMaxBytes:1` 轮转后 `queryAudit` 仍全量。另：P0-6 写盘失败族的 `appendAudit` 用例改打审计文件本身（`mkdirSync` 占位 + 先改名腾位），旧 `${db}.tmp` 障碍对追加式文件无效 |
| 41-A3 主进程接线、迁移闸门与观测 | `src/electron/main.ts`：§1 `AUDIT_PATH`（= `LIB_PATHS.audit`，兜底 `join(USER_DATA, AUDIT_FILE_NAME)`）→ §2 `FileStorage(DB_PATH, {l0, auditPath})` → §10 bootstrap **存量迁移闸门**：`auditStats.legacy_rows_in_ledger > 0` 且本进程可写 → `backupBeforeKernelChange('audit-log-split', 'audit:log-backup')` 成功后才 `storage.migrateLegacyAudit()`；备份/迁移抛错 → `kernel:audit:log-migrate-skipped`（warn，含 `legacy_rows` 与 error）且**本次不搬**（历史审计原样留库里，应用照常启动，绝不无备份改写用户账本）；只读实例只落 `bootstrap:audit-migrate-deferred` 主日志。打开后落 `kernel:audit:log-open`（path/rows/bytes/archive/坏行/legacy/readonly），并按需追加 `audit:log-migrated`（迁移过多少行）、`audit:log-bad-lines`（warn）、`audit:log-corrupt`（error，含隔离原件路径）；§6 `dataRoot:get` 回显 `activeAuditPath` + `audit: storage.auditStats`；§2 `adoptLibraryFilesIntoPlace` 新增第 4 件「审计账本」补送与 `adoptLibraryDirIntoPlace(USER_DATA, ledgerDir, 'audit-archive')` 整批补送（汇总 `审计归档（N 个文件）`）；§5 `backupPaths()` 出四源 | 备份闸门与四条日志键在 `main.ts` §10（接线级，无自动化测试，需在实机日志页按中文标题核对：手测报告 §5）；纯函数与存储层由 `dataRoot.test.ts`/`backupFiles.test.ts`/`fileStorage.test.ts` 覆盖 |
| 41-A4 数据根与两库位置 | `src/electron/dataRoot.ts`：`LibraryPaths` 新增 `audit`（**跟 `ledgerDir`**，缺字段回落 root = 与记忆库同位置；不跟 L0 库走）、`DATA_ROOT_MIGRATE_FILES` += `AUDIT_FILE_NAME`、`DATA_ROOT_MIGRATE_DIRS` += `'audit-archive'`、新导出 `adoptLibraryDirIntoPlace(fromDir,toDir,dirName)`（复用 `copyDirMissing`：目标同名不动、源不删、同目录跳过） | `dataRoot.test.ts` 20→**27** 例：`audit` 随 `ledgerDir`/旧指针回落 root、两个白名单必须含新条目（**改了必须同步 AGENTS §6**）、`migrateDataRoot` 真带走 `audit.jsonl`（目标已有则 `skipped` 不覆盖）与 `audit-archive/` 逐文件、`.lock` 不迁、源保留、只有审计/只有非空归档目录都算「这里有数据」且进 `summarizeDataDir`、`adoptLibraryDirIntoPlace` 三种结果 |
| 41-A5 四源备份配方 | `src/electron/backupFiles.ts`：`BackupKind` += `'audit'`，新 `BACKUP_EXT`（audit=`.jsonl`，其余 `.json`），前缀 `memaudit-`；`planBackupFiles`/`selectBackupsToDelete`/`sortBackupsNewestFirst`/`kindOfBackupName` 全部按第四类扩到同源口径（**份数按库分算，绝不跨库凑数**）。追加式文件被复制时可能截到半行：**读侧按行容错，不为此加锁**（备份不该阻塞写入） | `backupFiles.test.ts` 9→**13** 例（四前缀一次全备 / 各 missing 组合如实标缺哪个 / 四前缀滚动互不挤占 / `.jsonl` 与 `.json` 不误删 `.tmp`/`.lock` / `kindOfBackupName('memaudit-…')==='audit` / `BACKUP_EXT` 断言） |
| 41-A6 设置页与备份标签 | `src/web/memory/dataRoot.ts`：`AuditLogInfo`（path/archive_dir/rows/bytes/archive_files/archive_bytes/archived_rows/skipped_lines/readonly/migrated_rows/legacy_rows_in_ledger/corruption）+ `DataRootInfo.activeAuditPath?/audit?`；`src/web/memory/backup.ts` `BackupKind` += `'audit'`、`BACKUP_KIND_LABEL.audit='审计账本'`（**「备了记忆库」不再等于「备了审计」**）；`src/web/params/KbManagementCard.tsx` 新增 `data-testid="kb-audit-path"` 行（在档行数 / 归档文件数与行数 / 坏行 / 上次隔离原件路径），迁移说明点名「L0 库、密钥环与审计账本」 | 渲染层字段来自 `dataRoot:get` 真值，无桩数据；卡面数字需实机核对（手测报告 §5） |

| 41-A7 日志页人话标签 | `src/web/Home/programLogLabels.ts`：`kernel:audit:log-open/log-migrated/log-bad-lines/log-corrupt/log-backup/log-migrate-skipped` 六条中文标题（审计账本在哪、迁了多少、坏了几行、原件隔离到哪、搬之前备了什么、为什么这次没搬）+ `NOTE_KEYS` 补 `rows/bytes/migrated_rows/legacy_rows/legacy_rows_in_ledger/archived_rows/archive_files/skipped_lines`（值全是计数与路径，**审计正文与 `detail` 里的内容不被抬进摘要**） | `programLogLabels.test.ts` 10→**12** 例（六条 `actionTitle` 命中 + `detailNote` 带出计数且断言正文不出现） |

> 诚实边界（批次41-A）：① **`audit-archive/` 不进滚动备份**——`backups/` 只有在档 `audit.jsonl` 的快照；轮转从不删数据、全量历史仍常驻数据目录，但**要异地留存请整体备份数据目录**，别假设备份覆盖了全量历史。② 归档与在档**一次装进内存**（`loadAll`），审计行数继续涨时这是内存占用的上限来源，本批次没做「按需查档」。③ 存量迁移的中断窗口只可能产生**重复行**，不产生缺失；库里那格清空后 `persist` 失败 = 历史仍留在库里，下次启动再迁一次（不静默截断）。④ **另一份同接口实现 `sqliteStorage.ts`（node:sqlite，当前未注入生产）没动**，本次只收口主进程实际注入的 `FileStorage`。⑤ 16 MiB 闸门与「归档不删」是工程取舍，**没有 TTL、没有自动清理**，不是保留期合规策略。⑥ 上面那组 ms 数字来自**临时目录复刻**（读真实库、写临时目录），不是数据根实测。**2026-11-04 10:08:50（UTC+08:00）闸门已在用户机真跑过**（见「批次41-Z」节）：体积差这条**已字面成立**（`doc.audit` 归零、库 14,283,011 → 11,215,610 B），但**时延收益本机仍无足量样本**（迁移后 `ipc:storage:putMemory` 命中 n=0，迁移前 n=3、中位 165 ms）——不要把复刻的 28.7 倍当成本机实测值写进任何回执。

## 批次41-B（2026-11-03）：遗忘摘要行补齐 `sha256` + 语义向量 —— 摘要行与写入路径同字段口径（评审 P1-4 未修的另一半）

> 评审原话拆两半：P1-4「摘要行无向量」+ P1-5「审计增长」。P1-5 = 批次41-A（上一条），P1-4 = 本条。任务口径（用户拍板）：**「摘要行与正常写入路径同源 —— `content_l1` → `embedSync` 落向量 → `sha256`，向量 upsert 进同一个 vector backend；补 `forgetting.test.ts` 正例（断言摘要行能被语义召回命中）」**；范围外：**不改摘要合成分组口径与质量门**。
> 为什么这不只是「多存两个字段」：语义召回的打分对象就是行上的 `m.embedding`（`agent.ts` 读行向量，`VectorBackend` 只是那份可丢弃的索引）→ 缺向量的摘要行**恒 0 分**，遗忘引擎产出的摘要永远召不回来；缺 `sha256` 的行在 sync 的每日全量对账里被 `!m.sha256` 判成「缺失」（`sync.ts:226`），且违反需求规格书 §2.2 不变量 7「向量源自 L1」。

| 步骤 | 改了什么 | 怎么验 |
|---|---|---|
| 41-B1 摘要行字段同源 | `src/core/memagent/forgetting.ts` 的 `buildSummary`：新增 `const contentL1 = gate.content!`（= 过完 L0→L1 质量门的正文，行上 `content` 与 `content_l1` 同值）→ `sha256: sha256hex(contentL1)` + `embedding: embedSync(contentL1, DEFAULT_VECTOR_DIM)`；导入 `DEFAULT_VECTOR_DIM/embedSync`（`vector.ts`）、`sha256hex`（`sync.ts`）。**纯函数、无 I/O**，与 `memories.ts:290/292`、`rebuild.ts:369-372`、`refineQueue.ts:415-418` 同一组合（sha 取行上报正文、向量取 L1） | `forgetting.test.ts` AC-09 用例新增两条断言：`summary.sha256 === sha256hex(summary.content)`、`summary.embedding` 逐元素等于 `embedSync(content_l1, DEFAULT_VECTOR_DIM)` |
| 41-B2 索引 upsert 与「不给就不假装」 | `ForgettingOptions.vector?: VectorBackend`；`runForgettingCycle` 合并段在 `putMemory(summary)` 之后 `await opts.vector.upsert(summary.mem_id, summary.content_l1!, { project_id, layer: 'L1' })`（layer 用 `'L1'`：摘要行上报的就是 L1，与 `memories.ts` 写入按 deepest 层建索引同源同值）。**`vector` 缺省时只写行上向量**，不调任何索引、不声称建过索引 | 新用例「批次41-B：摘要行进向量索引」：第一段给真 `JsVectorBackend` → 跑完整周期 → `vector.search(embedSync(summary.content_l1, vector.dim), 5, {})` 命中 `summary.mem_id`、行上向量与查询向量余弦 = 1；第二段不给 vector → 行上 `embedding` 仍真算、新建的索引里**没有**该 id |
| 41-B3 端壳注入同一个 backend | `src/electron/main.ts` 遗忘周期调度（§5.1 采集器区块内的 `runForgettingScheduled`）：`runForgettingCycle(storage, now, { enabled, weeklyCompress, vector: collectorVector })` —— `collectorVector`（`main.ts:2412`）与采集器写入、补炼队列 `startRefineQueue`、L0 查阅/重建用的是**同一个** `JsVectorBackend` 实例，摘要行不再游离于该实例之外 | 接线级（6h 周期 + 10min 首跑，无自动化测试）；实机按手测报告核对 `gc` 审计的 `summaries_created` 与记忆库 `sum_` 行的 `sha256`/`embedding` |

> 实测（2026-11-03 17:50 UTC+08:00，只读真实账本；桌面端持写锁正在写，读的是当时快照）：1,532 行记忆中 **`sum_` 前缀行 = 0、带 `merged_from` 的行 = 0** → 遗忘引擎在用户机上从未真产出过摘要行，**本批次没有历史摘要行需要回填**，新口径从下一次周期产出起生效。顺带量到两处**不属本批次**的存量缺口：① **533 行缺 `sha256`**（全部 `layer=L1`、`quality_gate_v=3`、`refined_by=stub`、`has_l0=true`；创建时刻集中在 2026-10-30 10:02–16:27 UTC+08:00，全部无 `layers_generated_at`）——`coreWrite` 的 `sha256` 由提交 `843282c`（2026-10-31 17:55）引入，故这批是**该提交之前的历史行**，不是现役通道在漏；后果限定在「sync 对账会把它们列进 missing」，而 sync 未接线 → 记为**批次41-J 的前置事实**。② **1 行缺 `embedding`** → 语义召回恒 0 分，同属存量清理类，未动。两者都不在本批次顺手改：批量重算 533 行的指纹属于**改写账本**，要走备份闸门与卡片口径（`rejudge`/`legacy` 那一类），不是补字段这一步的 scope。
> 门禁（批次41-B 收口）：`npm run typecheck` 干净；oxlint **0 warnings / 0 errors**；全量 `vitest run` **147 文件 / 1714 例**全绿（覆盖率 Statements 81.63% / Branches 73.78% / Lines 84.73%）；`npm run code:index -- --write` 306 文件且 `:check` 最新。
> 诚实边界（批次41-B）：① `refined_by` 仍是 `stub`（本地合成不是 LLM 产物，批次28-C 口径不变）；② 只补**新产出**的字段，已有 `sum_` 行（本机 0 行）不回填；③ 向量索引是内存件，重启后由 `collectorVector` 重新建，**行上 `embedding` 才是召回依据**——所以本批次的必要项是 `embedding`，`upsert` 是让索引与表保持一致；④ 分组口径（`enterprise/team/project/category` + `content.slice(0,8)`、`≥3` 触发、`auto_merge` 白名单）与 `checkL0ToL1Quality` 质量门**一字未动**。

## 批次41-C（2026-11-03）：删除行的通道同步摘除补炼队列条目 —— `refine-queue.json` 里的幽灵条目

> 补炼队列 `refine-queue.json` 是「待炼行」的索引（`mem_id → 状态`，正文一个字不落）。删除通道对账本做的是**硬删**（`FileStorage.deleteMemory` 的 `delete this.doc.memories[id]` + 同步删 L0 密文），但此前**没碰队列**，被删的 id 一直留在文件里：`summarizeRefineQueue` 把死行算进 pending/failed、`nextPending` 反复取到 `no_source`。
> 实测（2026-11-03 19:35 UTC+08:00 只读真实 `refine-queue.json` + 账本）：1,621 条队列项（1,359 pending / 262 done），其中 **124 条 `mem_id` 在账本里已不存在（`not-in-ledger`），全部 `pending`、attempts 1–2** = 删掉的行遗留的幽灵条目。

| 步骤 | 改了什么 | 怎么验 |
|---|---|---|
| 41-C1 两个纯函数（单一真源） | `src/core/memagent/refineQueue.ts`：`removeRefineRows(state, ids, now)` 按 id 摘除（**任意状态都摘**——行没了它的 pending/done/failed/skipped 全成幽灵；只删不新增、id 不在即幂等返回 `removed=0`）；`reconcileRefineQueue(state, liveIds, now)` 按「当前未删行」集合一次摘掉所有已消失 id（`liveIds` 是 `Iterable<string>`，活集合为空则全摘） | `refineQueue.test.ts` 新增「批次41-C」describe 4 例：`removeRefineRows` 幂等 / `reconcileRefineQueue` 活行保留·死行剔除且活行状态原样（done 的 live_1 保持 done）/ 全活时 `pruned=0` 且**原 state 原样返回**（不复制）/ `summarizeRefineQueue` 在摘除后把死行从 pending·failed 计数回落（pending=1、failed=0） |
| 41-C2 端壳接线（三处） | `src/electron/main.ts` §6f：新 helper `reconcileRefineQueueDir(why)`（`refineQueueDir` 未就绪直接返回；`listMemories({})` 取活行 → `reconcileRefineQueue`，只在 `pruned>0` 落盘 + 记 `kernel:refine:queue-reconciled`）与 `removeRefineQueueRow(id)`（单条摘除，热路径不做全量）；① `startRefineQueue` 启动时对账一次并写进 `refine:backfill-scan` 的 `pruned_ghosts`（**存量 124 条在下次启动自净**）；② `storage:deleteMemory` IPC 成功后 `removeRefineQueueRow(id)`（改 async）；③ `purgeLedger`（`'ledger-reset'`）与 `rejudgeRows`（`'rules-rejudge'`）执行完各 `void reconcileRefineQueueDir(…)` | 纯函数 4 例覆盖逻辑；handler 三处是**接线级**（各一行），需手测报告实机核对 `refine:queue-reconciled` / `refine:backfill-scan` 动作日志（人话标签见 41-C3） |
| 41-C3 日志页人话标签 | `src/web/Home/programLogLabels.ts`：新增 `kernel:refine:queue-reconciled / queue-reconcile-error / queue-remove-error` 三条中文标题；`NOTE_KEYS` 补 `pruned / pruned_ghosts / why`（值只有计数与触发原因，无正文） | `programLogLabels.test.ts`（沿用既有 `actionTitle` 命中断言，无新增计数断言） |

> 门禁（批次41-C 收口）：`npm run typecheck` 干净；oxlint **0 warnings / 0 errors**；全量 `vitest run` **147 文件 / 1718 例**全绿；`npm run code:index -- --write` 306 文件且 `:check` 最新。
> 诚实边界（批次41-C）：① 41-C 只收口 `refine-queue.json` 这份**索引文件**，删除通道「**连带销毁 N 条 L0 原文**」是另一件事（`deleteMemory` 本就同步删 L0 密文，属存储语义，本批次不动、也不假装告知）——见 **41-O**；② 对账是「当前未删行」口径，`done` 行若仍在库中保留（「已炼到 L3」结论仍有意义），只有行没了才摘；③ 三个 handler 的接线没有自动化测试直接覆盖（与 41-A 的备份闸门同口径的接线级缺口，归 41-H 补齐）。

## 批次41-P（2026-11-04）：第四条硬删通道接上队列对账 —— 复查 41-C「幽灵收干净了吗」时量出来的缺口

> 41-C 按「三个删除通道」接线，但账本里的**硬删**有四条：`rebuildLayersFromL0`（安全页「按 L0 重建 L1–L6」）的 purge 分支同样逐行 `storage.deleteMemory`（`src/core/memagent/rebuild.ts:299`），41-C 漏接。后果不是数据错，而是**索引脏到下次重启为止**：点过 REBUILD 且 `purged>0` 的那批 id 会留在 `refine-queue.json` 里，直到 `startRefineQueue` 的全量对账自净。
> 复查实测（2026-11-04 10:29–10:31 UTC+08:00，真实数据根**只读**，应用正在补炼中，数字为快照）：队列 **1531** 项 vs 活行 **1532**，**幽灵 0**（41-C 摘除 124 条后的幂等状态此刻仍成立）；`pending 1150 · done 314 · skipped 65（全 thin）· failed 2（全 bad_json）`，`dayRows=54/500`；唯一「有 L1、无深层、却不在队列」的活行是 `params_01M6AGZS9K4CTQM23HV64MYF1E`（`pinned=true`）——**保护行不入队是批次39/40 既定口径，不是漏**。

| 步骤 | 改了什么 | 怎么验 |
|---|---|---|
| 41-P1 端壳接线（一行） | `src/electron/main.ts` 的 `IPC.l0RebuildRun`：`l0:rebuild-run` 动作日志之后补 `if (report.purged > 0) void reconcileRefineQueueDir('l0-rebuild')`（**purged=0 是常态，不为此白扫整本账本**），并把 `reconcileRefineQueueDir` 的头注释改为「覆盖四条硬删通道」 | 与另三条通道同为**接线级**：判定本体 `reconcileAndPersistRefineQueue` 已由批次41-H 覆盖（注入 load/save + 落盘计数）；`why=l0-rebuild` 的 `kernel:refine:queue-reconciled` 需真点 REBUILD 才出，属口令闸门，本批**未点** |
| 41-P2 不改的部分 | `rebuild.ts` 本体不动（核心模块不持有队列目录，`refineQueueDir` 归端壳）；落盘与日志闸门不动（仍只在真摘到才写盘）；批次28-A 的浏览器 HTTP 数据面 `deleteMemory`（`src/home/server.ts:87`）不接对账——那是第二个进程，桌面端在跑时它是只读镜像（删会被拒），它单独持锁写入时留下的幽灵由下次启动全量对账自净 | `npm run verify:fast` 全绿：**147 文件 / 1733 例**，typecheck 干净、oxlint **0/0**、索引已刷新（306 文件）、覆盖率 Statements 81.76% / Branches 73.98% / Lines 84.83% |

> 诚实边界（批次41-P）：① 本条只把 REBUILD 从「靠重启自净」变成「当场自净」，**没有新增删除语义**；② 复查数字是**运行中快照**（应用正在补炼，`pending`/`dayRows` 每分钟都在变），不可当静态基线引用；③ 该接线**不在用户机运行的产物里**（安装包建于 10:17:07，本条改于其后），要生效需重新打包。

## 批次41-L（2026-11-04）：MCP 机器令牌全量轮换 —— **零代码改动的运维**，但先量出「只换一家」不成立

> 起因：DSH 的 MCP Bearer 自 2026-10-31 泄露一直没换（41-L 立项时挂在手测报告 §6）。用户指令「轮换 DSH MCP Bearer 令牌」，先量架构：`loadOrCreateMcpToken()`（`src/electron/main.ts:507-519`）只在 bootstrap 跑一次，**同一个值**喂 MCP TCP 8202、HTTP 8204、webhook 8203 与 `registerMcpClientsIpc(mcpToken)`；`assertMcpToken()` 只回一个字符串。而 `deepseek-harness` 配方 = `configPath:null` + `inheritsFrom:'qoder-cn'` + `writable:true`（批次28-B）——DSH **没有自己的配置面**。→ 结论：不存在「只换 DSH」这条路径，把这条摆出来后用户改口径为「全量换 + 全量重写」。真正的按客户端/成员隔离令牌属批次41-K/45-B 方案（未实现）。

| 步骤 | 做了什么 | 怎么验 |
|---|---|---|
| 41-L1 退出与换值 | 向持写锁主进程发 `CloseMainWindow()` → 走 `before-quit`（落盘 + 清内存 L0 密钥）→ `memories.db.json.lock` 自行释放；`mcp-token.txt` 由 `randomBytes(32).hex` 新值 tmp+rename 原子替换 | **旧值全程零落盘**（草稿脚本原本要把旧令牌另存一份给下一步用 = 白轮换，跑之前删掉了该逻辑）。新指纹 `6fef9c55022c`、退役值 `005925732bce`（sha256 前 12 位，**都不是令牌本身**） |
| 41-L2 用生产函数重写客户端 | `wireMcpClient(id, token, { currentToken })`（`src/electron/mcpClients.ts`，纯 Node，`node --experimental-strip-types` 直接 import）逐家跑 `qoder-cn`/`claude-code`/`codex`/`trae-cn`/`workbuddy` + `deepseek-harness`（委托宿主真写）——每份先 `.bak-<ISO>` 再合并，冲突/坏文件按批次23 口径拒绝 | 5 份备份：`settings.json.bak-2026-11-04T02-50-59-433Z` / `.claude.json.bak-…-435Z` / `config.toml.bak-…-438Z` / `Trae CN/User/mcp.json.bak-…-443Z` / `.workbuddy/mcp.json.bak-…-445Z`；**现役 5 份配置里退役值命中 0/5** |
| 41-L3 DSH 私有配置 | `dsh-bundles/dsh-memagent-mcp/cordis.patch.yml`（被 `.gitignore` 的 `/dsh-bundles/` 覆盖，**绝不提交**）按「恰好一个 64 位 hex」守卫替换 | mtime 10:51:17，文件内唯一 hex64 指纹 = 新值 |
| 41-L4 重启与探针 | 安装包产物 10:51:48（UTC+08:00）起来，写锁 `{"pid":38552}` | `[bootstrap:mcp-token-ready]`（只带 `file`，无值）、`kernel:audit:log-open rows=11958`、`refine:backfill-scan pruned_ghosts:0`；探针：**新令牌 Bearer 200（响应体不含令牌明文）· 错令牌 401 `-32001` · 无凭据 401 · 新令牌走 `x-mcp-token` 200 · webhook 8203 无令牌 401** |

> 诚实边界（批次41-L）：① **退役值仍在上面 5 份 `.bak-*` 里**（备份原文件是 `wireMcpClient` 既定行为，批次26-B P2-15 只保留最新 3 份）——它已不能访问任何东西，但要连备份一起清干净得手工删，本批没替用户删；② `mode:0o600` 在 Windows 上 `fs.statSync().mode` 报 **666**（应用首次写入也是这个值，真实权限看 NTFS ACL），属既有表现；③ `bootstrap:mcp-token-ready` **只进 `main.log`、不进 `actions.log`**（同 41-B 的 `forgetting:cycle` 一类观测缺口，本批未顺手改）；④ **本会话 Qoder 侧连接器无实测证据**（该工具在本次会话不可用），「重载 Qoder 后自动用上新令牌」是推断；⑤ 单令牌仍是机器级凭据（拿到即全库 + §1.1 召回），41-K/45-B 才是根治；⑥ 换令牌**必然**让所有旧配置立刻 401，所以「全量重写」不是可选项——只换不重写等于把所有 Agent 断在外面。

## 批次41-D（2026-11-03）：采集器失败指数退避 + 上限（P1-12）

> 实测（grep `backoff` 于 `main.ts` 0 命中）：采集 reconciler 每 5min 跑一轮，单轮 `catch` 只 `mlog('collector:…:error')` 后原样等下一次定时。L0 写密钥锁定（或任何持续故障）时**同样的失败每 5min 重演一次**，日志与错误长期空转、无退避、无上限。
> 目标：失败按指数退避（5min→10→20→40，钳到上限 2h）；连续失败 N 轮（缺省 6）后**停自动重试**，UI 只留「上次失败原因 + 手动重跑」；成功即退避归零。退避状态机收进纯函数，主进程只接线；`collector:backoff` 动作日志只带原因码。

| 步骤 | 改了什么 | 怎么验 |
|---|---|---|
| 41-D1 退避状态机（纯函数单一真源） | `src/core/memagent/sessionCollector.ts` 的 `createReconciler`：`onScan` 抛错=本轮没推进 → `consecutiveFails++`、`nextEligibleAt = now + min(backoffCapMs, intervalMs·backoffFactor^fails)`；心跳 tick 用 `now() < nextEligibleAt` 门控（固定 base tick，跨窗才起跑）；`consecutiveFails ≥ maxConsecutiveFails` → 清心跳停自动重试；成功即归零 + 若曾停则重启心跳。新增选项 `backoffFactor`（缺省 2）/`backoffCapMs`（缺省 2h）/`maxConsecutiveFails`（缺省 6）/`now`（注入时钟，测试用）+ 回调 `onRoundFail`/`onAutoRetryStopped`/`onRecover`（只带原因码/轮数/间隔，绝不带正文）+ `Reconciler` 增读 `consecutiveFails`/`autoRetryStopped` | `sessionCollector.test.ts` 新增「批次41-D」describe 5 例：失败→指数退避且下一次心跳在窗口内被门控、跨窗才再跑 / 退避间隔封顶到 `backoffCapMs` / 连续失败达 `maxConsecutiveFails` 停自动重试且清心跳（tick 不再跑） / 失败后成功恢复退避归零并重启心跳（新增一份 timer） / 成功轮直接归零 |
| 41-D2 端壳接线 | `src/electron/main.ts` §5.1：`COLLECTOR_BACKOFF_CAP_MS=2h`/`COLLECTOR_MAX_CONSECUTIVE_FAILS=6`；`onScan` 末尾 `!canAdvance`（L0 锁定致 apply 失败 / commit 失败 / 有写失败）时**抛错**（原因码 `apply_failed`/`commit_failed`/`write_failed`）让 reconciler 计为失败并退避；三个退避回调各落 `collector:backoff`/`backoff-auto-stopped`/`backoff-recovered`（`mlog` + `actionLog('collector',…)` 双写，值只有 `fails`/`delayMs`/`reason`）；`collector:status` 回显 `consecutiveFails`/`autoRetryStopped`/`last`（上次失败原因）；`collector:trigger-now` 手动重跑走同一退避记账、回显 `advanced`、成功后自恢复心跳 | handler 是**接线级**（`onScan` 补抛 + 三回调 + 状态回显），纯函数退避状态机由 41-D1 的 5 例覆盖，接线需手测报告实机核对 `collector:backoff` 动作日志 |
| 41-D3 日志页人话标签 | `src/web/Home/programLogLabels.ts`：新增 `collector:backoff / backoff-auto-stopped / backoff-recovered` 三条中文标题；`NOTE_KEYS` 补 `fails / delayMs / prevFails / capMs`（值只有数字与原因码，无正文） | `programLogLabels.test.ts`（`actionTitle` 命中断言，无新增计数断言） |

> 门禁（批次41-D 收口）：`npm run typecheck` 干净；oxlint **0 warnings / 0 errors**；全量 `vitest run` **147 文件 / 1723 例**全绿；`npm run code:index -- --write` 306 文件且 `:check` 最新。
> 诚实边界（批次41-D）：① 退避只在「**onScan 真的抛错**」时触发——41-D 前主进程 `onScan` 从不抛错（`canAdvance` 只影响游标推进），退避是靠本批次在 `onScan` 末尾对 `!canAdvance` **补抛错**才真正接上的，没这条补抛 reconciler 永远看到「成功」；② 门控粒度是**心跳节拍**（固定 5min tick）而非精确到退避值——退避窗口内的 tick 直接跳过，实际起跑取「≥ nextEligibleAt 的下一个 5min 心跳」，非精确到毫秒（为保持注入定时器接口不变）；③ 手动 `trigger-now` 与清空重采的追采循环也走同一 `noteRound` 记账，会累加/清零退避计数（「真失败就该退避」的诚实口径）；④ 主进程退避接线是**接线级**，纯函数退避状态机由 5 例覆盖，接线需手测实机核对 `collector:backoff` 动作日志。

## 批次41-E（2026-11-03）：主窗口创建失败必须报错并退出（P1-6）

> 实测 `main.ts` 的 `new BrowserWindow` catch 分支：`mlog('bootstrap:window-failed')` 后 `return`——不走 `handleBootFailure`、不退出。用户表现「双击没反应」，进程存活并持单实例锁，只能杀进程恢复。

| 步骤 | 改了什么 | 怎么验 |
|---|---|---|
| 41-E1 catch 分支报错并退出 | `src/electron/main.ts` §11 `bootstrap()`：catch 里 ① `mlog` 保留；② 补 `actionLog('app','bootstrap:window-failed',{ error, logPath: MAIN_LOG }, { level:'error' })`（此前只进 `main.log`，`actions.log` 查不到）；③ `dialog.showErrorBox('主窗口创建失败', 原因 + MAIN_LOG 路径)`；④ `app.quit()` 真退出（`return` 兜住后续 `win.webContents` 不空跑） | **主进程接线级**（`BrowserWindow`/`dialog`/`app` 无法在 vitest 真起窗口），无单测；实机核对：模拟窗口创建失败 → 弹错框 + `actions.log` 有 `app:bootstrap:window-failed` + 进程退出释放单实例锁 |
| 41-E2 日志页人话标签 | `src/web/Home/programLogLabels.ts`：新增 `app:bootstrap:window-failed` 中文标题；`NOTE_KEYS` 补 `logPath`（值只有路径，无正文） | `programLogLabels.test.ts`（`actionTitle` 命中断言，无新增计数断言） |

> 门禁（批次41-E 收口）：`npm run typecheck` 干净；oxlint **0 warnings / 0 errors**；`programLogLabels.test.ts` 12 例全绿。
> 诚实边界（批次41-E）：① 靠 `app.quit()` 退出（而非 `process.exit`）——保留 `before-quit` 钩子（清内存 L0 密钥），失败启动时 L0 本未解锁，走标准退出路径即可；② 本改动的价值在「**可见 + 可诊断 + 可退出**」，没有自动化测试，实机验证归手测报告。

## 批次41-F（2026-11-03）：备份目录校验 + 删除只认本配方产出的文件（P1-8）

> 实测 `main.ts`：`backupChooseDir` 拿到原生目录选择结果后只 `normalize()` 就直接落 `backup-config.json`，**没有与数据根同规格的绝对路径/UNC/相对路径/可写性校验**；`rotateBackups` 在该目录内按前缀 `selectBackupsToDelete` 匹配删除——`selectBackupsToDelete` 此前只认「前缀 + 扩展名」，管理员把目录配错（指到 `memories-export/` 或某个装着别人 `memories-*.json` 的共享目录）就会把**非本配方产出的同名文件**也删掉。

| 步骤 | 改了什么 | 怎么验 |
|---|---|---|
| 41-F1 删除只认「本配方产出的确切文件名」 | `src/electron/backupFiles.ts`：新增纯函数 `isRecipeBackupName(name)`（`<前缀><合法UTC时间戳段><扩展名>` 三者齐全才算本配方产出，时间戳段用 `planBackupFiles` 同一形态 `YYYY-MM-DDTHH-MM-SS-mmmZ`）；`selectBackupsToDelete` 在「前缀 + 扩展名」基础上**追加 `isRecipeBackupName` 门**——前缀匹配不再单独作为删除依据，共享目录里外来的、恰好同前缀但中间非时间戳的文件（如 `memories-notes.json`）不碰 | `backupFiles.test.ts` 批次41-F 两例：`isRecipeBackupName` 认形状（非时间戳/缺完整段→假）；`selectBackupsToDelete` 混入 `memories-notes.json` 时只删本配方最旧一份、外来文件保留；全外来→一个不删。改后旧例 `memories-a.json/b.json` 不再当备份滚（本批次已按时间戳形状改名） |
| 41-F2 落 `cfg.dir` 前做与数据根同一套校验 | `src/electron/main.ts` §6：`backupSaveConfig`（手动改 dir）与 `backupChooseDir`（原生选择）保存前都走 `validateDataRootPath`（绝对/拒 UNC·相对）+ `ensureDirWritable`（可写探针，复用 `dataRoot.ts` 的真源），拒绝时**如实报错、不落配置**，并落 `backup:dir-invalid` / `backup:dir-unwritable`（mlog，含配置者与原因，无正文） | **主进程接线级**：校验真源在 `dataRoot.ts`（已有单测），备份两条 handler 是各几行接线；实机核对——配 UNC/相对/不可写目录 → IPC 返回 `ok:false` + 明确原因、`backup-config.json` 未变；配正常目录 → `backup:config-saved` 带 `dir` |

> 门禁（批次41-F 收口）：`npm run typecheck` 干净；`backupFiles.test.ts` **15 例全绿**（新增 41-F 两例 + 修正 1 例）；`npm run code:index -- --write` 306 文件且 `:check` 最新。
> 诚实边界（批次41-F）：① `isRecipeBackupName` 只能挡住「**形状不像本配方**」的外来文件（中间非时间戳段）；若共享目录里是**另一个实例产出的合法时间戳形状**备份，按名字仍无法区分归属——这属于「不该把多实例指向同一备份目录」的使用口径，本批次不为此引入实例指纹（会破坏既有备份文件的兼容性）；② 41-F 的删除收口落在纯函数 `selectBackupsToDelete`，`rotateBackups`（main.ts）直接调用它，无额外删除路径；③ 两条校验 handler 的接线无自动化测试直接覆盖（校验真源有单测），实机核对归手测报告。

## 批次41-G（2026-11-03）：审计遗留三条小修 —— 全量评审 `AUDIT-FULL-REVIEW-2026-10-31` 里 #7/#11/#12 三条

> 收口 2026-10-31 全量评审里三条未修的遗留小项，均为**局部卫生**，不动行为口径：#7（e2e 强杀 CDP 端口进程树可能误杀用户自己的 Chrome）、#11（动作日志尾读用 `Buffer.allocUnsafe` 且忽略 `readSync` 实读长度）、#12（静态服务 `decodeURIComponent` 未捕获畸形 `%` 序列的 `URIError`）。

| 步骤 | 改了什么 | 怎么验 |
|---|---|---|
| 41-G1 e2e 强杀前先验归属（评审 #7） | `e2e/global-setup.mjs`：新增 `exePathOfPid(pid)`（Windows 走 PowerShell 查 `Win32_Process.ExecutablePath`、Linux 读 `/proc/<pid>/exe`、取不到返回 `null`）+ `isPlaywrightExe(path)`（与 `chromium.executablePath()` 相等、或路径含 `ms-playwright`/`.local-browsers` 缓存特征才认「本仓库」）；旧实例占用 CDP 端口时**先确认可执行路径属于本仓库 Playwright 浏览器才 `taskkill /T`**，否则**不启动并抛出明确指引**（释放端口或设 `E2E_CDP_PORT`），绝不连用户 Chrome 标签页一起杀 | 无单测（e2e 引导脚本）；`node --check` 语法过；实机核对——占 9222 的是系统 Chrome 时 E2E 报「非本仓库进程占用，请释放/换端口」而非杀掉；占的是上轮残留 Chromium 时正常清掉续跑 |
| 41-G2 尾读不用 `allocUnsafe` 且尊重实读长度（评审 #11） | `src/electron/actionLog.ts` `readTailLines`：`Buffer.allocUnsafe(readBytes)` → `Buffer.alloc(readBytes)`，并把 `readSync` 返回值接住、只取 `buf.subarray(0, read)` 再转字符串——短读（文件在读前缩小等）不再把未初始化堆内存/池化旧数据混进日志窗口（与 `auditLog.readFrom` 同一口径） | `actionLog` 尾读既有单测仍绿（1725 例全过）；行为对正常文件不变（`read == readBytes` 时子串=整段） |
| 41-G3 静态服务 `decodeURIComponent` 捕获 `URIError`（评审 #12） | `src/electron/main.ts` §7 `startStaticServer`：请求行 `decodeURIComponent` 包 `try/catch`，畸形 `%` 序列（`URIError`）→ 回 `400 bad request`，不再让未捕获异常打断整个请求回调 | 正常请求路径不变；`curl 'http://127.0.0.1:<port>/%zz'` 得 400 而非服务端崩溃 |

> 门禁（批次41-G 收口）：`npm run typecheck` 干净；oxlint **0 warnings / 0 errors**；全量 `vitest run` **147 文件 / 1725 例**全绿（Statements 81.73% / Branches 73.89% / Lines 84.81%）；`node --check e2e/global-setup.mjs` 过；`npm run code:index -- --write` 306 文件且 `:check` 最新。
> 诚实边界（批次41-G）：① 41-G1 的判定是「**能确认是本仓库才杀，确认不了就不杀**」——`exePathOfPid` 取不到路径（如 PowerShell 不可用、macOS 无 `/proc`）时按「非本仓库」处理，宁可让本次 E2E 失败并给指引，也不误杀；这是**保守默认**，代价是「确实是我们残留但路径查不到」时会拦一次（此时设 `E2E_CDP_PORT` 换端口即可绕过）；② 41-G2 只改读取缓冲与实读长度，**不改尾读窗口口径**（仍 128KB / 50 行、跨轮转回退）；③ 41-G3 只收口**主进程静态服务**这一处评审点名的 `decodeURIComponent`，e2e 测试脚手架（`dev-server.ts`/`servers.ts`）与 `agentOnboard/server.ts` 里的同类调用**不在本条评审范围内、未动**（测试脚手架是随机端口一次性、agentOnboard 侧由外层 try/catch 兜底）。

## 批次41-H（2026-11-03）：补齐两处「接线级」自动化测试 —— 把主进程里「只在真改到才落盘」与「向导强制与否」的判定收成可测纯函数

> 41-C / 41-A 收口时留了两处**接线级缺口**（主进程 handler 的接线没有自动化测试直接覆盖，归 41-H）：① §6f 补炼接线——删除/清空重采/规则重判后「摘除补炼队列幽灵条目，**且只在真摘到才落盘 + 记日志**」；② 向导主进程判定——指针缺失/损坏/老指针没 `setupDone` 时**必须**进向导。此前这两处判定都写死在 `main.ts`（无法在 vitest 里 import Electron），逻辑靠实机走查。41-H 把**判定本体**提成纯函数、`main.ts` 退成薄接线，判定就有自动化覆盖。

| 步骤 | 改了什么 | 怎么验 |
|---|---|---|
| 41-H1 补炼「对账/单删 + 是否落盘」判定提成纯函数 | `src/core/memagent/refineQueue.ts`：新增 `reconcileAndPersistRefineQueue({queueDir,liveIds,now,load,save})` 与 `removeRefineQueueRowAndPersist({queueDir,id,now,load,save})`——`load`/`save` 由调用方注入（本模块不碰文件系统），返回 `{pruned/removed, persisted, state}`，把「`queueDir` 未就绪不碰盘 / 无幽灵不落盘（幂等）/ 真摘到才 `save` 一次」这三条分支收成**一个可测口径**；`main.ts` §6f 的 `reconcileRefineQueueDir`（reset/rejudge 后全量对账）与 `removeRefineQueueRow`（`storage:deleteMemory` 成功后的单删热路径）改成直接调它，行为不变（同落盘闸门、同 `refine:queue-reconciled` 日志键） | `refineQueue.test.ts` 新增「批次41-H」describe 2 例：`reconcileAndPersistRefineQueue` 有幽灵→落盘 1 次且清掉 ghost、无幽灵→不落盘、`queueDir:null`→连 load 都不碰；`removeRefineQueueRowAndPersist` 真摘到→落盘 1 次、再摘幂等不落盘、`queueDir:null`/`id:''` 一律不碰（注入式 load/save + 落盘计数器断言） |
| 41-H2 向导主进程判定提成纯函数 | `src/electron/dataRoot.ts`：新增 `wizardRequired(read: DataRootPointerRead): boolean` = `!isSetupComplete(read.status==='ok' ? read.pointer : null)`——把「`readSetupPointer`（读指针）→ 判缺失/损坏 → `isSetupComplete`」三步收成**单一判定**（missing/corrupt 当 `null` → 一律进向导）；`main.ts` 的 `isWizardIncomplete` 改成读指针后直接调 `wizardRequired`（读指针这步仍留在端壳，因为 `DATA_ROOT_POINTER` 是主进程常量） | `dataRoot.test.ts` 新增「批次41-H」describe 4 例：指针缺失/损坏→`true`；老指针没 `setupDone`（只两库目录）→`true`；`setupDone` 但缺库目录→`true`；**唯一放行**（两库目录 + `setupDone` 齐全）→`false` |

> 门禁（批次41-H 收口）：`npm run typecheck` 干净；oxlint **0 warnings / 0 errors**；全量 `vitest run` **147 文件 / 1731 例**全绿（Statements 81.75% / Branches 73.91% / Lines 84.82%）；`npm run code:index -- --write` 306 文件且 `:check` 最新。
> 诚实边界（批次41-H）：① 41-H 补的是**判定本体的接线级覆盖**——把「是否落盘」「是否进向导」这两条主进程分支提成纯函数后就有单测；但 **`main.ts` 里 IPC 通道本身怎么把 `storage:deleteMemory` 成功回调接到 `removeRefineQueueRow`、reset/rejudge 执行完接到 `reconcileRefineQueueDir` 这层「调用顺序」仍无自动化测试**（需要真起 IPC + 会话 + 内核，属 E2E/实机口径，未在本批次伪造）；② 纯函数提取**不改变既有行为**（落盘闸门、日志键、`refine:queue-reconciled` 口径全部照旧），只是把原本内联在 `main.ts` 的三行判定挪进 `refineQueue.ts`/`dataRoot.ts` 的单一真源；③ `wizardRequired` 仍不含 L0 密钥环/写密钥的状态——向导门禁口径是「指针三件事」，与 `isWizardIncomplete` 旧口径一致，未借本批次扩张判据。

## 批次41-O（2026-11-03）：删除通道如实告知「连带销毁 N 条 L0 原文」（用户口径 B：只告知、不改「删除即销毁 L0」的存储语义）

> 41-C 收口时留了一笔账：三个删除通道（`ledgerReset` 清空重采 / `rejudge` 规则重判 / 手动删行）对账本是**硬删**，而 `FileStorage.deleteMemory` 本就**同步删 L0 密文**（批次36/37 设计）。用户口径 B 明确**不反转**存储语义（删除即销毁 L0，不保留），所以问题不是「该不该销毁」，而是「**销毁多少原文，用户事前不知道**」——`RejudgePreview` 此前没上报待删行里带 L0 原文的条数，卡片也没提示「这些原文删了就回不来」。41-O 只补**告知**这一层：把「连带销毁 N 条 L0 原文」在两张卡的预览 / 确认 / 回执三处明写，并把数字带进审计与动作日志；删除/销毁逻辑一字不动。

| 步骤 | 改了什么 | 怎么验 |
|---|---|---|
| 41-O1 重判预览/回执上报带 L0 原文的待删行数 | `src/core/memagent/rejudge.ts`：`RejudgePreview` 新增 `with_l0_cipher: number`——**只计「将删且非受保护且带 L0」的行**（`purge && !protected && hasL0Source`；受保护行执行会跳过、其 L0 存活不计，放行/缺 L1 行不删不计）；判据 `hasL0Source`（行上明文 `content_orig` / 已拆 `content_l0_enc` / `has_l0` 标记）与 `ledgerReset.ts` 的 `hasText` 判据同源；`summarize()` 只在「purge 且非受保护」分支累加；整轮 `security_change/op=rules_rejudge` 审计 detail + `main.ts` 的 `rules:rejudge-run` 动作日志都带上 `with_l0_cipher` | `rejudge.test.ts` 新增批次41-O 1 例（受保护 purge / 放行 / 缺 L1 一律不计，只 1 条「将删且带 L0」计 1）；`RulesRejudgeCard.test.tsx` 补 `with_l0_cipher` 断言 + 「警告出现 / 为 0 时不出现」正反例 |
| 41-O2 两张安全页卡三处明写 | `src/web/security/RulesRejudgeCard.tsx`：预览区 `with_l0_cipher>0` 出红字 `rules-rejudge-l0-warn`（「N 条待删行带 L0 原文：删除同步销毁其 L0 密文，且不能按 L0 重建找回，唯一退路是备份目录」）+ 确认区补一句 + 回执区 `rules-rejudge-l0-receipt`（「连带销毁 N 条 L0 原文」）；`src/web/security/LedgerResetCard.tsx` 同口径出 `ledger-reset-l0-warn` / 确认区 / `ledger-reset-l0-receipt`（其预览内联计数原就有，本次补警告块与回执块） | `LedgerResetCard.test.tsx` 预览用例补 `ledger-reset-l0-warn` 断言（含「5」「L0」「备份目录」）；两卡 testid 与文案由单测锁定 |
| 41-O3 文档校正「按 L0 重建」适用范围 | AGENTS §9 批次37-E 边界补 ⑤、批次39 分工补 41-O 边界；本文件 37-E 行补「适用边界」引注；`specs/需求规格书.md` 同步——统一写明：**重建救整份 L1–L6 库丢失/要重造，救不回逐行删除**（逐行删除的 L0 原文已同步销毁，重建只能按「取不到原文」跳过，退路只有执行前备份） | 三处文档与卡片口径一致，无「删一行还能靠重建找回」的误导表述 |

> 门禁（批次41-O 收口）：`npm run typecheck` 干净；oxlint **0 warnings / 0 errors**；全量 `vitest run` **147 文件 / 1733 例**全绿（Statements 81.76% / Branches 73.98% / Lines 84.83%）；`npm run code:index -- --write` 306 文件且 `:check` 最新。
> 诚实边界（批次41-O）：① **不改存储语义**——删行同步销毁 L0 密文仍是既定行为（口径 B），本批次只把它从「静默」变「事前明写」；② `with_l0_cipher` 在 `rejudge` 里只数**会删的那部分**，而 `ledgerReset` 是整库清空、其 `scanLedgerForReset` 早已报全库带 L0 行数——两者口径不同（选择性删 vs 全删）但都诚实，未强行拉齐；③ 受保护行（pinned/locked）执行时跳过、其 L0 存活，故**不计**进 `with_l0_cipher`，避免「会销毁」被高估；④ 「备份目录是唯一退路」在卡面与文档都点明，本批次不提供新的找回通道。

## 批次41-J（2026-11-03）：未接线三件套立项方案（**只出方案、不实现**）

> 完整方案在 `specs/ROADMAP-批次42-未接线三件套-方案.md`（本行只留指针与实测结论，不复述全文）。三件「未接线大项」= 云端同步 / 每日全量补齐 / 独立采集守护进程；**均为增量能力，不做不影响现有数据正确性**。
>
> **实测结论（2026-11-03 只读，非推测）**：① 云端同步**核心已写好且已测**（`sync.ts` 的 `SyncHub`+三端引擎+§9.7 裁决、`pgSyncHub.ts` 基于 `@electric-sql/pglite` 进程内 Postgres、可传 `dataDir` 落盘），但 `src/electron/` **0 处**引用、内核入口 `agent.ts` 的 `sync()` 仍 `E_NOT_IMPLEMENTED`（`agent.ts:253-264`）；② §3.4 `reconcile()` 引擎存在但**无调度**（`FORGETTING_INTERVAL_MS` 是 6h 遗忘周期，不是每日对账）；③ 采集/遗忘/补炼全在**主进程内** `main.ts` 的 `setInterval`，**桌面端没开就没在采**。
>
> **拆分建议（供后续排期，不代表已排期/已实现）**：42-A 内核 `sync()` 接真 → 42-B 端壳 `PgSyncHub` 持久化 + `sync:*` IPC → 42-C 三端引擎 + §9.7 裁决 UI → 42-D 备份/迁移收口；43-A 每日全量 `reconcile`（依赖 42）；44-A 采集抽无头守护 → 44-B 双写者锁协同。**前置**：多端 `team_id` 隔离依赖 **41-K 的账本租户归一**，建议 41-K 先于 42。
> 诚实边界（批次41-J）：本批次**只写方案**，未改任何 `src/` 代码、未触发实质 `verify` 逻辑变化；方案里的「每日 / 每 6h / 15s」等数字取自当前 `main.ts` 实测，非目标值；中枢落地形态（单机 pglite 文件 vs 远端 PG）是 42 的第一道拍板口，方案未替用户定。

## 批次41-K（2026-11-03）：令牌与租户欠账立项方案（**只出方案、不实现**）

> 完整方案在 `specs/ROADMAP-批次45-租户归一与成员密钥域模型-方案.md`（本行只留指针与实测结论）。两条欠账 = **账本租户归一（MCP 作用域收紧的前置）** + **成员/API 密钥内核域模型**；**不处理不影响单机数据正确性**（MCP 现在是「单令牌 + `['*']` 全放行」的已知接受取舍），但做多租户硬隔离前必须先做 45-A。
>
> **实测结论（2026-11-03 只读，非推测）**：① 渲染层 `getTenant()` 首次**现造** `u_<ulid>/team_local/ent_local`（桌面壳内被 `syncTenantFromHost` 会话真值覆盖，纯浏览器仍现造）；② 采集器/MCP 写账本用**写死** `u1/t1/e1`——**同一份 `memories.db.json` 混住多租户身份**；③ `McpAccount.scope_project_ids` 默认 `['*']`（`mcpAuth.ts` 冻结，机器级单令牌），`projectInScope` 已写好且 `mcpScope.test.ts` 8 例覆盖，**差的是账本租户一致才敢收紧**；④ 内核**无**「成员/API 密钥」域模型（只有 `Account` 写三元组 + L0 授权的 `grantee_user_id`/`scope_project_ids`），home 侧 `admin/member` 角色与内核**未绑定**。
>
> **拆分建议（供后续排期，不代表已排期/已实现）**：45-A 账本租户归一（单一租户真源 + 数据根规范三元组 + 存量归一迁移走备份闸门）→ 45-A3 才收紧 `McpAccount.scope_project_ids`；45-B 成员/API 密钥域模型（`Member`/`ApiKey` 真实空表，`ApiKey.secret` 只存哈希、绑定 member，复用 45-A 归一租户，把单一机器级令牌升级为「member 的 API key」）。**依赖**：45-B 依赖 45-A；45-A3 依赖 41-J/42 是否做多机（单机可先只做 45-A1/A2）。
> 诚实边界（批次41-K）：本批次**只写方案**，未改任何 `src/` 代码；`u1/t1/e1` 与「现造 `u_<ulid>`」为当前实测口径，一旦 45-A 落地这些写源都要改，本行数字仅作现状记录。

## 批次41-Z（2026-11-04）：批次41 收口 —— 全量门禁、打包，以及**第一次让批次41 的代码在用户机上跑起来**

> 这一节不是「又改了什么代码」，而是**把 41-A…41-O 从「仓库里有」变成「用户机上正在执行」**。收口前的实测事实：数据根写锁里 pid=19008 的可执行路径是 `release/installer/win-unpacked/`，即批次40-E 于 2026-11-03 14:32 产出的那份包，其 `app.asar` 里 `grep audit.jsonl` **0 命中** → 41-A 的 `FileAuditLog` 根本不在运行的二进制里。所以 41-A 的存量迁移、41-C 的启动对账、41-D/E/F/O 全部**只存在于源码，从未执行过**。
>
> **两步落地**：① `npm run build && npm run build:electron && node tools/package-win.cjs` 出便携产物 `release/win-unpacked/`（该目录不碰正在运行的 `release/installer/`，也不产出安装包），`CloseMainWindow` 优雅退出 pid 19008 后启动 → 10:08:50（UTC+08:00）闸门自跑；② `npm run verify` 全链绿后 `npm run package` 出 NSIS 包，`release/installer` 换成含批次41 的产物，10:18:33 第二次启动做幂等复验。
>
> **真机证据（全部来自数据根，只读核对）**：
>
> | 项 | 实测值 |
> |---|---|
> | 41-A 备份闸门 | `kernel:audit:log-backup` → `backups/audit-log-split-2026-11-04T02-08-50-029Z`，**3 源**（迁移前的 `memories.db.json` 14,283,011 B 快照、`memories.l0.json`、`l0-keyring.json`）；当时 `audit.jsonl` 尚不存在，故**没有第 4 源**（配方按「缺哪个源就明写缺哪个」执行，不是漏备） |
> | 41-A 迁移 | `kernel:audit:log-migrated` `migrated_rows=11847`；`audit.jsonl` 3,067,402 B、**11,847 行逐行 `JSON.parse` 通过、0 坏行**；`doc.audit` 长度 **0**；库文件 14,283,011 → 11,215,610 B（**−3.07 MB**）；记忆行数 1532 未变 → **审计条数迁移前后相等，`queryAudit` 全量口径没丢行** |
> | 41-A 幂等 | 第二次启动 `kernel:audit:log-open` rows=11855、`legacy_rows_in_ledger` 已空 → **不再出现 `log-migrated`**（与 `fileStorage.test.ts` 那条「二次启动不重复」用例同口径，真机成立） |
> | 41-A 追加中 | 迁移后 `audit.jsonl` 11,847 → 11,856 行持续增长（`memory_op` 新行），写锁由新产物持有 → 追加式账本不是「搬完就静止」 |
> | 41-C 对账 | 首次启动 `kernel:refine:backfill-scan` `pruned_ghosts:**124**`（队列 1655 → 1531 条，幽灵现量 0）；第二次启动 `pruned_ghosts:0` = **幂等** |
> | 时延收益 | **本机无足量样本**：迁移后 `ipc:storage:putMemory` n=0、迁移前 n=3（中位 165 ms）。复刻实验的 28.7 倍**不得**当本机实测值引用 |
> | 41-D 退避 | 今日 `collector:backoff*` **0 命中**（采集器一直成功推进）→ 只有单测 5 例，**未被真机实证** |
> | 41-B 摘要行 | `main.log` 里 `forgetting:cycle` 共 **33 条**，最近一条 09:55:31（UTC+08:00）`summaries_created:0`（`freshness_updated:1532 migrated:16`）→ 合并组未触发（需同键 ≥3 行），**新字段仍无真机产物**；顺带确认该周期**只 `mlog` 到 `main.log`、不写 `actions.log`**（`main.ts:2972`），属既有观测缺口、不属本批次，未顺手改 |
>
> **门禁（实测）**：`npm run verify` **退出码 0** —— typecheck 干净、oxlint **0 warnings / 0 errors**、`code:index:check` 已是最新（**306 个文件**）、vitest **147 文件 / 1733 例**全绿（Statements 81.76% / Branches 73.98% / Lines 84.83%）、`build:electron` + Playwright **106 例通过（37.3s）**。安装包 `release/installer/MultiAgent Memory-0.1.0-setup.exe` **122,048,550 B = 116.39 MB**，SHA256 `E5160D30647EFC5E511D366A6BAEA2260E682869E5247691AB1DD26845A30634`，2026-11-04 10:17:07 落盘。
>
> **两条踩坑记录（下次别再误判）**：① 打包日志显示 `release/installer` 被外部进程占用（EPERM）→ 按批次21 既定路径先输出到 `release\installer-20261104-021635`、构建成功后删旧目录并**收口回 `release/installer`**，同时删掉了便携产物 `release\win-unpacked`（所以便携那份不能当长期入口，收口必须落在安装包）。② **用 `grep app.asar` 判「产物里有没有某段代码」在本项目不成立**——electron-builder 把 `dist-electron` 放进了 `app.asar.unpacked/`，asar 本体里 `grep audit.jsonl` 恒为 0（假阴性）。正确判据：`app.asar.unpacked/dist-electron/main.cjs` 的 md5 与刚构建的 `dist-electron/main.cjs` 逐字节相同（本次 `5c251652…`，`audit.jsonl` 命中 3 次），或直接看真机启动的动作日志。
>
> 诚实边界（批次41-Z）：本节的「真机已验证」只覆盖 41-A 与 41-C 两条；41-D（需一次真失败）、41-E（需模拟窗口创建失败）、41-F（需把备份目录配到非法路径）、41-O（需管理员点重判/清空预览）与 41-B（需一个真摘要行）**仍待实机走查**，步骤写在 `specs/MANUAL-TEST-FIX-BATCH-41.md` §3，没有把它们写成已验证。







### 批次41-R：明细页查看事件双写进 `actions.log`（观测入口错位，不是功能缺陷）

> 发现方式不是读代码，是**闭合 41-L 时真点了一次明细页**（2026-11-04 11:51）：`main.log` 里 `mcp:recall_detail_view` 3 条、`actions.log` **0 条**。AGENTS §4 写明「排查第一入口 = `actions.log`」，日志记录页读的也是它（`tailActionLog`）——所以「明细页到底被点开过没有」这件事对用户不可见。同型缺口此前修过两次：批次34 的 `llm:config-saved`/`llm:test-engine`、批次41-B 声明的 `forgetting:cycle`。

| 项 | 落点 | 测试 |
|---|---|---|
| 41-R1 双写接线 | `src/electron/main.ts` §11 里 `runMcpHttpServer({…, onViewDetail })`：`mlog('mcp:recall_detail_view',{outcome})` **加** `actionLog('mcp','recall_detail_view',{outcome})`（批次34 同口径）。回调签名 `'ok'\|'miss'` 由 `src/core/memagent/mcpHttp.ts:76` 定死，**一次性 id、页面正文、令牌都出不了这道口** | 接线两行本身属端壳级；判据与值形态由下一条在核心层钉住 |
| 41-R2 人话视图 | `src/web/Home/programLogLabels.ts`：动作字典新增 `mcp:recall_detail_view` = 「打开召回明细页（一次性链接）」；`NOTE_KEYS` 补 `outcome` | `programLogLabels.test.ts` 2 例：`actionTitle('mcp','recall_detail_view')` 认得新键；`detailNote({outcome,id,html})` 只输出 `outcome=ok`（id/正文不进摘要） |
| 41-R3 回调本体 | `mcpHttp.ts` 的 `GET /recall/<id>` 路由（`take()` 命中给 200 + `ok`，未命中/过期给 404 + `miss`；**不消费票据**，TTL 内可重复打开） | `mcpHttp.test.ts` 新增「批次41-R」describe 1 例：真起服务器 → `recall_memory(project_id:P1)` 取 `display.detail_url` → 打开 200、打开 `'q'.repeat(22)` 得 404，断言回调序列 `['ok','miss']` 且值域只有这两个字面量 |

> 门禁（批次41-R 收口）：`npm run verify` 退出码 **0**（typecheck 干净 → oxlint 0/0 → 索引 306 文件最新 → vitest **147 文件 / 1735 例**（本批 +2，Statements 81.76%）→ Electron 构建 → E2E **106 passed**）；`npm run package` 重新出包（122,048,686 B / SHA256 `d0f31b70a702236cfb16cc10f9ccf7a050270e23f075c50ce85ff309a4c5cadf`，12:11:56），产物 `app.asar.unpacked/dist-electron/main.cjs` 里双写两行都在、`l0-rebuild` 命中 2 次（= 41-P 同批出厂；10:17 那版包里没有 41-P）。
> **真机已验（2026-11-04 12:14，本批新产物，写锁 `{"pid":3880}`）**：真发一次 `recall_memory`（客户端自报 `verify-41r`）→ `mode=markdown-compact` + `detail_url` → 打开 **200 / 5,548 B**（页面里检索当前令牌命中 0）→ 假 id **404** → `actions.log` 该键由 **0 条 → 2 条**（`{"outcome":"ok"}` / `{"outcome":"miss"}`），`main.log` 由 3 条 → 5 条（双写、非搬移）。核对步骤与期望行见 `specs/MANUAL-TEST-FIX-BATCH-41.md` §3。
> 诚实边界（批次41-R）：① 只修观测，票据口径（30 分钟、纯内存、不消费）与闸门（Host 绑定 + 免令牌）一字未动；② 同批量到的 **41-Q 没在本批修**——`clientSupportsHtmlDetails` 判据是 `client.split('/')[0]` **精确等于 `qoder`**，本机 Qoder Desktop 自报 `qoder-desktop-mcp-host/1.0.0`，recall 审计 **0 命中**（11:51 实测 100 条、12:15 复测 102 条，含本会话为验证而发的 2 条）→ `html-details` 档从未生效；把它加进白名单的前提是「Qoder 气泡真渲染 `<details>`」，这条**尚无证据**（DSH 侧 2026-10-31/11-01 两次实测是原样吐纯文本），盲改会把失效 HTML 铺回聊天窗口，所以留待用户拍板；③ 上面那条真机验证**自己也进了账**——那次 `verify-41r` 召回在 `audit.jsonl` 里留下一条真实 recall 行（观测修复的验证必然污染被观测的计数，所以上面的数字都带时刻）。

### 批次41-S：MCP 调用方身份可跨客户端串号（**2026-11-05 已按用户拍板的方案 B 落地，取代先前的方案 A**；立案由 41-R 的真机验证顺带量出）

> 这条不是读代码读出来的怀疑，是**两次真调用打在同一台机器上撞出来的**：12:14:49 我的 Node 探测脚本 `initialize(clientInfo.name=verify-41r)`，12:21:21 Qoder Desktop 连接器真调一次召回，`audit.jsonl` 里**两行的 `detail.client` 都是 `verify-41r/0.0.1`**。

| 环节 | 真源与后果 |
|---|---|
| 判据（为什么能串） | `src/core/memagent/mcpHttp.ts:124-126` 两张表：`clientBySession`（`initialize` 生成的 sid → 自报名）、`clientByUa`（**UA → 最近一次 `initialize` 的自报名**）；取值顺序 = `Mcp-Session-Id` 命中 → 同 UA 最近一次 initialize → `clientFromUserAgent(ua)`。凡是「做过 initialize、后续请求不回传会话头」的客户端都落在同一条 UA 记录上，而 `remember()`（`:135-142`）是 delete+set → **最后一次 initialize 赢**。本机实测 **Node 的 `fetch` 默认发字面量 `User-Agent: node`**（一次性回显服务返回 `{"ua":"node","session":null}`），Electron 主进程本身就是 Node → 同机多客户端必然共键。**边界**：这段里能确证的观测只有「我的探测脚本没写会话头」和「Node `fetch` 默认 UA 是 `node`」两条；Qoder 连接器到底带不带 `Mcp-Session-Id` 服务端不落原始请求头、无法证明，所以「UA 撞车」是按取值顺序**推**出的最解释得通的一条，不是看到的（观测到的确定事实只有「两次调用的 `detail.client` 字面相同」）。 |
| 后果面 ①（展示档位） | `clientSupportsHtmlDetails(client)`（`mcpRecall.ts`）按这个自报名选三档之一 → 甲客户端可能吃到乙客户端的档位。方案 B 落地后：通用 UA 上**登记的仍是任意/探测自报名**时归为 `unknown`（不吃别人档位）；但通用 UA 上登记的是**已知产品**（如 Qoder 宿主 `qoder-desktop-mcp-host`）时保住身份 → 该客户端的气泡折叠档（`html-details`）不丢（方案 A 曾把这一档连带丢掉）。`clientBySession`（真会话头）不受影响。 |
| 后果面 ②（接入证据，最重） | `applyRecallEvidence`（`src/electron/mcpClients.ts`，批次30）按 `client.split('/')[0]` 匹配 `MCP_CLIENT_SPECS[].id`/`auditClientIds`，把 `no_config/missing_entry/missing_auth` 升成「审计检测到真实调用 N 次 = 已接入」。串号等于**把 A 的调用算成 B 的接入证据**，与 AGENTS §7.4「绝不伪造已接入」直接冲突。方案 B 后：任意/探测自报名在通用 UA 下不登记、取不到 → 审计记为 `unknown`，`unknown` 不匹配任何 `spec.id`/`auditClientIds`（`mcpClients.ts` 首段判空即 `continue`）→ 不再作为任何一家的接入证据。**残留（与展示档位同源）**：已知产品在通用 UA 上保住身份，若同机另一「不带会话头、同通用 UA」的调用被归并成那个已知产品，理论上会把它的调用算进那个产品的接入证据——彻底消除需方案 C。 |
| 方案 B 实现（2026-11-05，取代 A） | 保留纯函数 `mcpHttp.isIdentifiableUserAgent(ua)`（`node`/`curl/`/`python-urllib/`/`wget/`/`go-http-client/`/`okhttp/`/`java/`/`axios/` 与「认不出厂商词的未知 UA」判否，含厂商词判是）；**新增 `mcpHttp.isTrustedClientSelfName(client)`**（自报名首段命中「已知客户端产品表」判是）。接线两处：`initialize` 登记条件 `ua && (isIdentifiableUserAgent(ua) || isTrustedClientSelfName(selfId))`；取值顺序 `会话头 → (有辨识度 UA 或该 UA 上登记的是已知产品) 同 UA 归并 → clientFromUserAgent`。**动因**：方案 A 把 Qoder 宿主（UA=`node`、不带会话头、只靠 initialize 自报 `qoder-desktop-mcp-host`）也降成 `unknown`，连带丢了它的气泡折叠档——用户口径「能内联就内联，做不到才用 HTML 页兜底」，故 B 让**已知产品**的自报名在通用 UA 下保住身份，任意/探测名（`verify-41r`）仍不登记。TCP 8202 不涉及。**残留**：同一条通用 UA 键上若已登记某已知产品，后续「不带会话头、同通用 UA」的调用会被归并成那个产品（本机通用 UA 主要就是 Qoder 宿主一家）；彻底消除需方案 C（要求回传 `Mcp-Session-Id`）。 |
| 测试现状 | `mcpHttp.test.ts`「批次41-S 串号闸门」describe（方案 A 保留的部分）：`isIdentifiableUserAgent` 通用/未知/厂商词正反例 + 端到端串号用例（甲以 `node` 自报 `verify-contam`——任意名不在已知产品表——乙以 `node` 不带会话头调 recall 记为 `unknown`；对照组有辨识度 UA 仍归并，批次15 能力不回归）。**方案 B 新增两组用例**：① 「已知产品自报名走通用 UA、不带会话头也保住身份」——`qoder-desktop-mcp-host` 以通用 UA（`okhttp/`）initialize 后 recall（不带会话头）得 `display.mode=html-details` 且审计 `client=qoder-desktop-mcp-host/1.0.0`，并断言残留（第二次不带会话头仍归并成它）；② 「任意/探测自报名在通用 UA 下既不登记也不被归并」——`java/17` + 自报 `probe-x` → recall `client=unknown`。另 `isTrustedClientSelfName` 单独 describe 覆盖已知产品正反例（大小写/带不带版本）与 `verify-contam`/`verify-41r`/`probe-x`/`unknown`/空/undefined 判否。41-Q 白名单另在 `recallInsight.test.ts` 补 `qoder-desktop-mcp-host` 正反例。 |

### 批次41-X：显式身份头 `X-Memagent-Client`——每请求自带身份 + 一键接入把它写进每份配置（闭合批次41-S 方案 B 的残留串号）

> 动因（用户口径）：「显式身份头，要考虑其他 agent 怎么一键接入」。方案 C 原设想「要求客户端回传 `Mcp-Session-Id`」需要客户端改造、做不到；等效做法是每请求一个身份头——不共用 UA/会话这类「别人也会命中」的键，而写入通道本来就存在（一键接入已在写 `Authorization`）。**身份头只是身份，不是凭据**：鉴权仍是机器级 `Authorization: Bearer`。

| 环节 | 真源 | 测试 |
|---|---|---|
| 服务端取值（纯函数） | `src/core/memagent/mcpHttp.ts`：`MCP_CLIENT_HEADER = 'x-memagent-client'` + `clientFromExplicitHeader(raw)`——先 `normalizeClientLabel`（空白折叠 + 截 80），再要求匹配 `^[A-Za-z0-9 ._:/@+-]{1,64}$`；超限 / 控制字符 / 非字符集**不采信**（脏值不进审计），非法值退回 41-S 归并链而不是拒绝服务。数组头取首个。 | `mcpHttp.test.ts` 批次41-X 纯函数例：`['codex','other']→'codex'`、`'Trae CN'→'Trae CN'`、`'a\r\nb'→'a b'`（折叠成单空格，控制字符不原样入账）、81 字符 / `'emoji😀'` / 全空白 / `undefined` → `undefined` |
| 服务端取值顺序 | `mcpHttp.ts` 请求处理：`显式身份头 → clientBySession(会话头) → （有辨识度 UA 或该 UA 登记的是已知产品）clientByUa 归并 → clientFromUserAgent`；`initialize` 里 `selfId = declaredClient ?? clientFromInitialize(params)`，**带显式头的客户端不再占通用 UA 那条键**（`byUa = !declaredClient && …`，即 41-S 残留串号的来源被切断）。TCP 8202 无请求头概念，不走这套。 | `mcpHttp.test.ts` 批次41-X 端到端例：带 `qoder-cn` 头 → 审计 `detail.client` 与 `display.mode=html-details`；同机另一客户端以通用 UA `node`、不带会话头调用 → `unknown`（抢不走）；已知产品经通用 UA 归并仍保住身份（41-S 方案 B 用例不回归） |
| 已知产品表 | `TRUSTED_CLIENT_SELF_IDS` 补 `qoder-cn`（与配方 id 对齐） | `mcpHttp.test.ts` 的 `isTrustedClientSelfName` describe |
| 一键接入下发（写进配置） | `src/agentOnboard/mcpClients.ts`：`MCP_CLIENT_HEADER_NAME = 'X-Memagent-Client'` + `mcpHeaderPairs(spec, token)` = `Authorization: Bearer <token>` 与 `X-Memagent-Client: <spec.id>`（**值就是配方 id**：`qoder-cn`/`claude-code`/`codex`/`cursor`/`gemini-cli`/`qwen-code`/`trae-cn`/`workbuddy`/`zcode`/`deepseek-harness`）。三条路径同源：`buildMcpEntry`（真写条目）/`renderMcpSnippet`（「复制片段」，覆盖不能自动写入的客户端）/`mergeMcpJsonConfig` + `mergeMcpTomlConfig`（JSON 合并、TOML 子表与内联表两种写法）。 | `agentOnboard/__tests__/mcpClients.test.ts`：三种条目风格字段、Zcode/WorkBuddy/Trae 片段、Codex TOML 片段均断言含身份头；令牌在片段里仍只出现一次 |
| 检出 | `probeJsonConfig` 用通用 header 袋（大小写头名均可）置 `hasClientId`；`probeTomlConfig` 用 `tomlHeaderRe(MCP_CLIENT_HEADER_NAME)` 认段内子表/内联表；`McpConfigProbe.hasClientId?: boolean`（无从判定时为 `undefined`，不默认 true/false） | 同上（`missing_auth` 例断言 `hasClientId:false`） |
| 扫描与升级 | `src/electron/mcpClients.ts`：`McpClientStatus.hasClientId?`；`state==='wired' && hasClientId===false` → note 明写「能调用但身份按 UA 归并（多客户端共用通用 UA 时会串号）——点『补身份头』写入」；宿主继承（deepseek harness）的 `hasClientId` 如实取宿主并指向同一条补写路径 | `electron/__tests__/mcpClients.test.ts` 批次41-X 5 例：老配置 wired+`false`+note / 新配置 `true` / 真写补头（备份 + 令牌不动 + 二次 `changed:false` 幂等）/ Codex TOML 补头保留原有自定义头且令牌只出现一次 / 无文件面（审计证据升级来的 Zcode）留 `undefined` |
| **本批测出来的真缺陷** | `wireMcpClient` 原先 `if (probe.state === 'wired')` 直接 `changed:false` 短路——**「补身份头」按钮会点了个空响应**。现闸门改为 `probe.state === 'wired' && probe.hasClientId !== false`，缺头时继续走「备份 `.bak-<ISO>` → 合并 → tmp+rename」；P2-15「`.bak-` 只留最新 3 份」与 conflict/invalid 拒绝口径不动 | 上面那条「真写补头 + 幂等」例就是先失败后修对的（断言 `r.changed===true` 与 `existsSync(r.backupPath)`） |
| UI | `src/web/AgentOnboard/McpClientsPanel.tsx`：`needsClientId(row)`；行内按钮三态文案「一键接入 / 补齐令牌 / **补身份头**」；`canWire`/`pending`/`snippetTargets` 都把「wired 但缺头」算作待处理 → 计入顶部「⚡ 一键适配全部（自动 N）」；接通指引写明头名与配方 id；**「已写入」只在 `hasClientId === true` 时才说**（无文件面的 wired 不谎报有/缺） | `McpClientsPanel.test.tsx` 批次41-X 4 例（补身份头可点 + 指引含头名、有头时仍禁用「已接入」、一键适配把缺头行计为自动目标、`undefined` 时不谎报） |
| **不做什么** | ① 登录自动接入（`autoDiscovery.autoWireMcpForAgents`）对 `state==='wired'` 仍跳过，**不为补头每次登录重写配置**（否则备份滚动、配置文件抖动）；② 不改鉴权（机器级令牌不变，按客户端隔离属 41-K/45-B）；③ 不改 TCP 8202。 | — |

> 诚实边界（批次41-X）：① **没有替用户点「补身份头」，也没重启客户端**——用户机现役 5 份配置仍是批次41-L 那一版（有令牌、无该头），升级需出厂后在接入页点一次「⚡ 一键适配全部」或逐行「补身份头」；② 头值是**自声明不是认证**，本批消除的是「跨客户端串号」，任何进程都能自称任意 id；③ DSH 随宿主下发，其调用只会带宿主的 `qoder-cn`，**服务端无法区分宿主与随宿主下发的 DSH**；④ 不带该头的调用与批次41-S 行为完全一致（向后兼容，无回归）。

### 批次41-W：L0 写密钥未解锁的失败提示 + 就地解锁入口（回答「写密钥能否增加一个有失败提示功能，提示用户输入密码打开」）

> 动因（用户口径）：L0 写密钥锁定期间（重启后未解锁 / 会话超时 / 显式锁定），**每一笔** L0 写入都抛 `E_L0_LOCKED`（明文绝不落盘，§4.4.4）——但原先用户看不出「为什么没写进去」，只能去安全页盲解锁。41-W 把这条失败**做成可见 + 就地可解**，且**不新增任何带权限的读路径**：提示由「一次真实写入失败」驱动，不是主动轮 `l0:status`（它仍是 requireAdmin），密码经 `l0:writeUnlock` 走既有管理员闸门，落不进日志。

| 环节 | 真源 | 测试 |
|---|---|---|
| 判据（单一真源，不许各处写正则） | `src/core/memagent/errors.ts`：`isL0LockedError(e)`（`MemAgentError` 认 `code==='E_L0_LOCKED'`；非 `MemAgentError` 走 `isL0LockedText` 文本判据）+ 导出纯函数 `isL0LockedText(text)`（`includes('E_L0_LOCKED')`）。采集器 / 端壳 / 首页异常派生**共用这一个判据**，不再各写一遍。 | `__tests__/l0LockedError.test.ts` **6 例**（认 code / 认 message / `MemAgentError` 以 code 为准不误判 / 普通写失败不冒充 / null·undefined·裸对象 / 纯文本判据） |
| 采集器（区分「写密钥锁定」与「普通写失败」） | `src/core/memagent/sessionCollector.ts`：`ApplyScanResult` 新增 `failed_l0_locked: number`；`applyScanToStore` 的 catch 用 `isL0LockedError` 分类，锁定行单独计数并进审计 `detail`（`l0_locked: true`，普通失败不带） | `__tests__/sessionCollector.test.ts`「批次41-W」describe **3 例**（`E_L0_LOCKED` 计 `failed_l0_locked` + 审计打标 / 只有 message 的字符串错误也判锁 / 无锁定时 `failed_l0_locked=0`） |
| 端壳接线 | `src/electron/main.ts` §5.1：`lastApply`/`applied` 带 `failed_l0_locked`；游标未推进的 mlog `reason: applied.failed_l0_locked>0 ? 'l0_locked' : 'write_failed'`；41-D 退避的抛错链把 `l0_locked` 排在 `write_failed` 之前（同为「有写失败」，但前者输密码即解、后者是写入 bug，混成一个码会把提示入口藏起来）；`collector:status` 新增 `l0_locked_writes` 回显 | 接线级（真起内核/会话），`sessionCollector` 纯函数 3 例已覆盖判据 |
| 就地解锁卡（写入页 + 采集器场景复用） | `src/web/shared/L0WriteUnlock.tsx`（新）：props `{ scene, onUnlocked? }`；用 `useSessionContext()`——**管理员**出密码框 + 「解锁写密钥」按钮（`getKernel().l0UnlockWrite(password)`），成功/失败都 `setPassword('')`（密码不留 DOM）；**成员 / 未登录**出「需管理员」文案、不起按钮。testid：`l0-write-unlock`/`l0-unlock-password`/`l0-unlock-submit`/`l0-unlock-need-admin`/`l0-unlock-error`/`l0-unlock-done` | `shared/__tests__/L0WriteUnlock.test.tsx` **6 例**（管理员成功→调用 + `onUnlocked` + 密码不在 DOM / 失败→就地报错 + 清密码 + 不回调 / 空密码不调 / 成员→需管理员无按钮 / 未登录→未认证文案 / `scene` 名渲染） |
| 写入页（失败即提示 + 解锁后自动重放） | `src/web/Write/WritePage.tsx`：`doWrite()` 里 `isL0LockedError(e)` → `setL0Locked(true)` + toast「未写入：L0 写密钥未解锁…解锁后会自动重放这条写入」；`l0Locked` 时渲染 `<L0WriteUnlock scene="这条手动写入" onUnlocked={doWrite} />`（解锁成功自动重放这条写入） | `write/__tests__/WritePage.l0locked.test.tsx` **3 例**（锁定写入→出卡 + 无成功回执 + toast / 解锁成功→自动重放→回执 / 解锁失败（错密码）→就地报错 + 清密码 + 无回执；用真 `createTestVault` + `vault.lockWrite` 造真锁） |
| 首页异常（近 30 分钟窗口闸门，避免常驻误报） | `src/web/Home/coreHome.ts`：导出 `L0_LOCK_ANOMALY_WINDOW_MS = 30*60_000` + `deriveKernelAnomalies(audits, now, windowMs)`；聚合分支 `action==='write' && a.ts >= now-windowMs && isL0LockedText(String(d.error??''))` 计 `l0LockedCount`、追 `l0LockedLastId`，出**一条** error 异常「L0 写密钥未解锁：写入被挡」，`request_id` 用最近一次命中的（真实可追溯，不落正文） | `Home/__tests__/coreHome.test.ts`「批次41-W」describe **3 例**（窗口内聚合成一条 + 计数 + 最近 request_id / 超窗即消失 / 非 L0 写失败不产生这条） |
| 日志人话 | `src/web/Home/programLogLabels.ts`：`NOTE_KEYS` 补 `failed_l0_locked`（批次41-W 注释块），采集器失败摘要里能一眼看出「几条是写密钥锁定」 | 断言在既有 `programLogLabels.test.ts` 口径内 |
| 文案 | `src/core/memagent/memories.ts:167` 的 `E_L0_LOCKED` 提示语对齐（只改措辞，不动码） | — |

> 诚实边界（批次41-W）：① **不新增带权限的读路径**——提示由真实写入失败驱动，`l0:status`/`l0:writeUnlock` 仍走既有 requireAdmin 闸门，本批没放宽；② **密码零落盘**：`L0WriteUnlock` 成功/失败都清空输入，`onUnlocked` 回调只传动作不传密码，动作日志与审计只记「解锁成功/失败」不记密码值（有测试断言 DOM 无密码）；③ 首页异常走**近 30 分钟窗口**（`L0_LOCK_ANOMALY_WINDOW_MS`），解锁后不再刷新该窗口内的命中 → 异常自动消失，不是常驻误报；④ 采集器侧 `l0_locked_writes`/`l0_locked` 原因码喂给 41-D 退避——写密钥锁定是「用户输密码就能解的长障」，与「写入 bug」分列；⑤ 接线级行为（端壳 `main.ts` §5.1 的 `l0:status` 回显与退避原因码）需按手测报告实机核对 `collector:backoff` / `collector:status` 动作日志，纯函数判据与三处 UI 由上面的用例覆盖。

### 批次41-T：存量补齐缺失的 `sha256` 与 `embedding`（批次41-B 声明的「533 行缺指纹 + 1 行缺向量」存量，本批给出通道）

> 这两个字段随提交 `843282c`（2026-10-31）才进写入路径，之前的历史行行上就是空的。代价有边界且可查：缺 `embedding` 的行在语义召回里恒 0 分（`agent.ts` 按行上 `m.embedding` 打分），缺 `sha256` 的行在云端同步的每日全量对账里会被 `sync.ts` 列进 `missing` —— 所以这 533 行同时是**批次42（sync 接线）的前置事实**。
> 本机实测（2026-11-04 12:40 UTC+08:00，只读真实账本）：1532 活行里 **533 行缺 sha256、1 行缺 embedding**；缺向量的那行是 pinned 的 `params_01M6AGZS9K4CTQM23HV64MYF1E`。

| 环节 | 真源 |
|---|---|
| 判定与改写（纯函数） | `src/core/memagent/fieldBackfill.ts`：`decide()` 一处判定预览与执行共用；公式与三条既有管道**同源**——`sha256 = sha256hex(content)`（`memories.ts:290`、`rebuild.ts:369`）、`embedding = embedSync(content_l1, dim)`（§2.2 不变量 7：**向量只源自 L1，不从别的层凑**）。`scanRowsForBackfill` 只读预览；`backfillMissingFields` 强制 `admin_user_id` + `backup_confirmed:true`，缺任一即抛错拒绝。**只填两个空字段**：正文 / `layer` / `version` / `updated_at` / 质量门戳 / L0 一律不动 → 第二次跑必然 `fillable_rows=0`（幂等）。 |
| 端壳接线 | `src/electron/ipcChannels.ts` 的 `ledger:fieldsPreview`（需会话）/ `ledger:fieldsBackfill`（需管理员）→ `main.ts` §采集区（`backupBeforeKernelChange('field-backfill','ledger:fields-backup')` → `backfillMissingFields({storage, vector: collectorVector, …})` → `actionLog('kernel','ledger:fields-backfill',{…})`；备份失败落 `ledger:fields-backup-fail`（error）并**拒绝改写**）→ `preload.ts` `ledgerFields` → `src/desktop/hostBridge.ts`（`HostMethod` + `CHANNEL_TO_NATIVE`）。注入 `collectorVector` 与采集器/补炼/重建同一个索引实例。 |
| UI | `src/web/security/FieldBackfillCard.tsx`（挂在 `SecurityPage.tsx`，紧跟「规则重判存量」卡）：缺口按**字段**分列（缺多少 / 其中多少算不出），受保护行单列，回执报「补了几行指纹、几行向量、进了多少索引、备份在哪」。testid：`fields-backfill-preview` / `-preview-report` / `-sample` / `-run` / `-report` / `-clean` / `-error` / `-unavailable` / `-need-admin`。 |
| 日志人话 | `src/web/Home/programLogLabels.ts`：`kernel:ledger:fields-backup` / `-backup-fail` / `ledger:fields-backfill` 三条中文标题 + `ledger:fieldsPreview` / `ledger:fieldsBackfill` 两条通道说明；`NOTE_KEYS` 补 `total`/`fillable_rows`/`sha256_filled`/`embedding_filled`/`indexed`/`protected_rows`/`unfillable_sha256`/`unfillable_embedding`/`failed`（值只有计数与路径，无正文）。 |
| **与其他删除/重造通道的分工** | `REJUDGE`（删行）/ `RESET`（整库清空重采）/ `REBUILD`（整行重造）**都会删或改正文**，所以各有逐字口令；本通道**不删不改正文，只填空字段**，属另一类 → 不设口令，但仍守「批量改写账本前先备份」这条不变量（项目从批次24 起如此）。 |
| 测试 | `fieldBackfill.test.ts` **11 例**（预览计数含「缺但补不了」/ 同源相等 / 只动元数据不动 `version`·`updated_at`·`layer` / 向量注入 vs `indexed:0` / pinned·locked / 填不出原样留着 / 无管理员与无备份都拒绝 / 幂等二次跑 `fillable_rows=0` 且只多一条汇总审计 / 正文与算出的指纹都不落审计）+ `FieldBackfillCard.test.tsx` **8 例**（浏览器不可用 / 非管理员不起预览 / 预览真值 / 样本不上正文 / 执行回执 / 无可补行不给点 / 主进程拒绝原样显示 / IPC 抛错）。 |

> 诚实边界（批次41-T）：① **本批没有替用户点执行**——通道、卡片、门禁都齐了，那 533 行在用户点之前仍是空的；② `indexed` 只统计「本行**新**建了向量且注入了索引」的行，往已存在向量的行上不会重复 upsert，`vector` 未注入时恒 0（与批次41-B 同口径：行上向量是真写、索引是可丢弃的进程内实例，不假装建过）；③ 缺 `content` 或缺 `content_l1` 的行**不猜**——算不出就原样留着并在预览里明列条数，宁可这行继续召不回，也不给它一个来路不明的向量；④ 卡片与审计都只报字段名、层名与长度，**正文与算出的指纹都不落账本**（有测试断言）；⑤ `unfillable_*` 是「字段缺口」口径下的子集，两个字段都缺且都算不出的行会在两边各计一次，所以 `unfillable_sha256 + unfillable_embedding` 不等于「行数」——卡面上写的是「项」不是「行」。


### 批次42：召回模式调度层（自动/手动）+ System Prompt 模板（2026-11-05，用户拍板「1 个自动 1 个手动」）

> 动因：用户粘贴的「5 套记忆召回模式」经核对 = 规格书 §2.4.3 教学版；落地前存在 G1 缺口（5 模式里仅 `minimal` 在 `agent.ts recall()` 真正接分支，其余 4 个声明未实现）。本批新增**调度层模块**作为模式配置与自动分流的单一真源，并补齐类型/枚举对齐；`agent.ts` 实际接线留作下一步（TDD + 每任务一 commit）。

| 环节 | 真源 | 测试 |
|---|---|---|
| 调度层模块（§2.4.3 五模式表 + §2.4.4 分流表直译） | `src/core/memagent/recallModes.ts`：`RECALL_MODE_SPECS`（5 模式 selectPriority/trimOrder/preload/conflictRule/weights/disabledLayers/isMinimal）、`COMMON_INVARIANTS`（§2.4.2 公共不变量）、`MODE_FEATURE_WORDS`/`SCENE_PLAN`/`DEFAULT_DISPATCH_CONFIG`、`resolveMode()`（自动/手动唯一入口：手动优先 > 自动分流；多模式命中裁决主/次；critical 禁极简 16.5）、`isManualMode()`/`modeWeights()`/`modeSpec()` | `src/core/memagent/__tests__/recallModes.test.ts` **19 例**（权重/层级断言 + §2.4.4 裁决走查 + 手动优先 + 16.5 硬规则 + 多模式次模式） |
| 顶层开关语义收敛 | `src/core/memagent/types.ts`：`RecallMode` 增 `'auto'`（与 `null` 同义=自动；收敛此前 null/auto 不一致 G2）；`Scene` 增 `'history_query'`（补此前枚举漂移） | `tsc --noEmit` 干净 |
| MCP 工具暴露 | `src/core/memagent/mcpSchema.ts`：`mode` 枚举扩为 6 值（`auto` + 5 具体模式，手动必须给具体模式）；`scene` 枚举补 `history_query`；`mode` 描述改为自动/手动措辞 | `tsc --noEmit` 干净 |
| 设计文档（差距对照表 + 自动/手动设计 + 调度层方案 + UI 交互） | `specs/召回模式设计与实现方案.md` | 人工核对 |
| System Prompt 模板（5 套 + 冲突约束 + auto 如何选用） | `specs/召回模式SystemPrompt模板.md` | 人工核对 |
| **待接线（下一步，尚未改行为）** | `src/core/memagent/agent.ts` `recall()` 顶部用 `resolveMode` 替换手搓 `minimal` 分支；`selectRecallBackground`/`scoreMemory` 接入 `resolved.mode`（权重/层级/裁剪）；`RecallResult` 增 `secondary_mode_hint`/`hit_keywords`；审计 `mode_dispatch` | 接线后补 `agent.ts` 回归用例，跑 `npm run verify` |

> 本批发现的规格书缺陷：① §2.4.3 `pattern_reasoning` 权重原为 `(0.15,0.25,0.10,0.40)` 求和 **0.90 ≠ 声明「权重和=1.0」**——**2026-11-25 按用户拍板修订（P1-6）**：a 0.40→0.50 使和为 1.0，`recallModes.ts` + 规格书 + 测试同步，原「锁定缺陷」测试改为断言和为 1.0；② 用户粘贴文档的「层级单条 Token 上限 400/200/100/50、total 800」在规格书与代码（`layerRules.ts` 字符上限 300/200/120/60）均不存在，模板文档已按规格书权重框架修正。
> 索引：`npm run code:index -- --write` 已更新 `specs/code-index.generated.md`（313 文件）。

### 批次43：文档对齐（双向吸收 + 反向补回，2026-11-05）

> 动因：用户要求把目标工作集 `specs/working-set/`（原 WorkBuddy 工作集 `multiagent-memory-ops\`）的 4 份文档，与本项目 `specs/` 对齐——**双向吸收 + 反向补回**。〔批次43 二次〕所有资料已导入本项目 `specs/working-set/` 统一管理，后续对齐基于本地副本。需求定稿见 `specs/文档对齐确认需求稿.md`（含选 B：保留已提交 `recallModes.test.ts`）。
> 源头：目标侧 `agent-memory-sop.md`(v1.8)、`mcp-extension-contract.md`(v1.1)、`multiuser-design-status.md`、`archive/draft-tool-inventory.md`；本侧 `接入Agent行为规范.md`、`记忆库工具能力清单.md`、`需求规格书_内核API契约.md`、`MCP运维与多Agent写入规范.md`。

| 吸收进本项目（A1–A5 + M1） | 落点 | 来源 |
|---|---|---|
| A1 多用户三池 D1–D25（三池/令牌代理/mint/user_id 读取不隔离/L0 归档/L1 分流/脱敏闸门 B+ 两者并用 规则同步+模型异步） | `specs/多用户三池隔离设计_D1-D25.md`（新建，多用户隔离单一真源） | 目标 multiuser-design-status.md + SOP §15 + 契约 §13 |
| A2 12 工具 Agent 面口径（读7/写2/管3=12，运维/管理端能力单列不计入；命名对齐 recall_memory/manage_memory） | `specs/记忆库工具能力清单.md`（重构） | 目标 draft-tool-inventory.md + 契约 §14 |
| A3 L0 写密钥门禁与落盘兜底（E_L0_LOCKED、writeDek 清空路径、逐条 pending/flush、get_write_status、两种拒绝判别） | `specs/接入Agent行为规范.md` §11 | 目标 SOP §10.2 |
| A4 记忆打分与衰减公式（score 权重 + importance/confidence 恒0.5 两把锁死旋钮 + 整改方向；区分 recallModes 模式权重） | `specs/需求规格书_内核API契约.md` §2.3 | 目标 SOP §13.2 / 契约 §0 |
| A5 source_agent 命名表（workbuddy/claude-desktop/cursor/gemini-cli/codex，禁依赖默认 mcp） | `specs/接入Agent行为规范.md` §7.1 | 目标 SOP §5–§6 |
| M1 回显两档（折叠气泡首选 / HTML `<details>` 兜底，取消 markdown-full/单行）+ 互通约束（参数对齐 APP mcpRecall.ts/recallInsight.ts） | `specs/接入Agent行为规范.md` §3.1 | 本项目回显设计 + 用户二次校正 |

| 反向补回目标 SOP（R1–R3，升 v1.9） | 落点 | 来源 |
|---|---|---|
| R1 回显两档 + 互通 | 目标 `agent-memory-sop.md` §9.4 | 本项目 接入Agent行为规范.md §3 |
| R2 5 召回模式（auto + 5 具体模式 + 权重 + critical 禁 minimal + 中英混排不触发极简） | 目标 `agent-memory-sop.md` §9.3 | 本项目 recallModes.ts / 需求规格书 §2.1 |
| R3 运维架构四方向（守护/健康/跨机/多Agent写入） | 目标 `agent-memory-sop.md` §16 | 本项目 MCP运维与多Agent写入规范.md |

> 提交粒度：每个原子任务一提交（T1–T7），仅提交本次相关 specs 文件，不碰早期遗留脏文件（errors.ts/sessionCollector.ts）与早期未提交 specs。目标 SOP 所在文件夹非 git 仓库，其改动仅落磁盘、不在本仓库提交。
> 索引：`npm run code:index -- --write` 见下方说明（本批纯文档改动，源码符号未变）。

### 批次44：吸收项落地 D1–D5（2026-11-05）

> 需求/设计真源：`specs/批次44-吸收项落地设计.md`（A1–A5/M1 代码缺口核对）+ `specs/批次44-D5工具面落地子方案.md`（D5 立项细化）。
> 纪律：每原子任务一提交；完成即展示「测试/门禁输出 + 改动清单」并等人工确认再推进下一步。

| 任务 | commit | 代码落点 | 测试 / 门禁 |
|---|---|---|---|
| D1 `source_agent` 去默认 `'mcp'` | `14af325` | `mcp.ts` / `mcpHttp.ts` / `mcpSchema.ts`：必填且拒绝字面 `mcp` | TCP/HTTP 缺参拒绝用例 |
| D2 工具命名对齐 `get_preferences` | `01d17b6` | MCP 内核 + AgentOnboard 子系统 + 8 份活文档；旧名无别名 | 旧名 → -32601 |
| D3 `write_memory` 扩展打分旋钮 | `a620999` | `memories.ts` 的 `parseWriteKnobs()` + `coreWrite` 落库钳制；schema→MCP→打分 | 旋钮落库 / 越界 / tags 类型用例 |
| D4 `get_write_status` + pending/flush | `051436e` | 新增 `pendingWrites.ts`（`PendingWrites`/`MemoryPendingStore`）、`pendingStoreFile.ts`（`FilePendingStore`）；`agent.ts` 装配 `writeUnlocked`/`enqueuePending`/`flushPending`/`getWriteStatus`；`l0vault.ts` 的 `isWriteUnlocked()`；两端 case | `pendingWrites.test.ts` 7 例 + TCP 4 例 + HTTP 3 例 |
| D5-0 工具面子方案 | `834b069` | `specs/批次44-D5工具面落地子方案.md`（范围重算 = 6 工具 + 1 变体；决策 ① 推荐 `create_project` 并入 D6） | 人工评审；用户回复「并入 D6」 |
| **D5-1 `list_memories` + `get_memory`** | `588ae4c` | 新增 `src/core/memagent/mcpReadTools.ts`（TCP/HTTP 共用编排：`toMemoryView()` 白名单裁剪、`runListMemoriesTool()`、`runGetMemoryTool()`）；`mcpSchema.ts` 工具数 5→7 + 指令第 6 条「盘点」；`mcp.ts` / `mcpHttp.ts` 各增两个 case | 新增 `__tests__/mcpReadTools.test.ts` **11 例**；`mcp.test.ts` +4 例、`mcpHttp.test.ts` +3 例、`tools/list` 断言 5→7；全量 `vitest run --maxWorkers=1` 172 文件 / 2049 项、`tsc --noEmit`、oxlint 受影响 7 文件 0/0 |

> D5-1 红线：对外只回白名单摘要（`mem_id`/`project_id`/`category`/`layer`/`decay_class`/`pinned`/`locked`/时间戳/打分字段/`tags`/`snippet`）；`snippet` 取 `content_l1 ?? content` 前 200 字，绝不返回 `content_l0_enc`/`content_orig`/`has_l0`/`content`/`embedding`。项目定位复用 `mcpRecall.ts` 的 `projectInfosFromMemories`/`resolveProjectId`，所有项目与单条读取均经 `projectInScope` 校验。
> 活文档同步：`记忆库工具能力清单.md`（2 行状态 + 现状 7 条目 + 口径说明）、`需求规格书.md` §19.5 工具表 +2 行、`批次44-D5工具面落地子方案.md`（决策 ① 已拍板 / D5-1 ✅ / D5-5 取消并入 D6）、`code-index.generated.md` 重生成。

| **D5-2 `feedback` + `manage_memory`** | `f927603` | 新增 `src/core/memagent/mcpManageTools.ts`（TCP/HTTP 共用：`runFeedbackTool()`、`runManageMemoryTool()`、`deleteAllowed()`、`parsePatch()`、`assertInScope()`）；`types.ts` 的 `MemAgent` 增正式 `feedback`/`memoryOp`（保留 `_feedback`/`_memoryOp` 兼容钩子）、`agent.ts` 同步暴露；`mcpReadTools.ts` 的 `MemoryView` 补 `reinforce_count`/`conflict_id`；`mcpSchema.ts` 工具数 7→9 + 指令第 7 条「反馈与治理」；两端各增两个 case + `allowDelete` 启动项（缺省读 `MCP_ALLOW_DELETE=1`） | 新增 `__tests__/mcpManageTools.test.ts` **12 例**；`mcp.test.ts` +6 例、`mcpHttp.test.ts` +3 例、`tools/list` 断言 7→9；全量 `vitest run --maxWorkers=1` 173 文件 / 2070 项、`tsc --noEmit` 两工程、oxlint 受影响 10 文件 0/0 |

> D5-2 红线与语义：内核 `coreFeedback` / `coreMemoryOp` **零改动**，MCP 层只做接线 + 校验 + 裁剪；`trust_delta` 由内核计算（`confirm +0.1` / `reject −0.05` / `disputed 0` 挂 `conflict_id`）；G4 `locked` 仅 `unlock` 放行、回 `blocked_locked:true`；`delete` 默认拒绝，放行后落墓碑并回 `mem:null`；按 `mem_id` 越界报**通用作用域错误**（文案不带项目 ID、不回显正文）；回执 `mem` 一律经 `toMemoryView()` 白名单裁剪，绝不返回 L0 密文/原文。
> 互通口径：APP `FeedbackDraft.action`（`FeedbackAction` = confirm/reject/disputed）↔ MCP `feedback.verdict` ↔ 内核 `FeedbackKind`；APP 17.3 操作 ↔ MCP `manage_memory.action` ↔ 内核 `MemOp`。字段命名不同但枚举、内核通道与账本完全一致。
> 活文档同步：`记忆库工具能力清单.md`（2 行状态 + 现状 9 条目）、`需求规格书.md` §19.5 工具表 +2 行、`批次44-D5工具面落地子方案.md`（D5-2 ✅ / 决策 ② 已实现 / 实测表快照说明）、`AGENTS.md` §1.1（工具清单 4→9 + 作用域校验口径）、`code-index.generated.md` 重生成。

| **D5-3 `gc_report`** | `ac11137` | 新增 `src/core/memagent/mcpGcTools.ts`（TCP/HTTP 共用：`runGcReportTool()`、`GC_REPORT_NOTE`）；**内核小改**：`types.ts` 的 `GcReq.dry_run?` + `GcReport.audit: AuditRef \| null`、`memories.ts` 的 `coreGc` 演算不落库（不 `putMemory`、不 `appendAudit`、回 `audit=null`）；`mcpSchema.ts` 工具数 9→10 + 指令第 8 条「遗忘可观测性」；两端各增一个 case | 新增 `__tests__/mcpGcTools.test.ts` **10 例**（含 `ma.gc()` 未传 `dry_run` 原行为回归、演算零写入、字段诚实）；`mcp.test.ts` +6 例、`mcpHttp.test.ts` +3 例、`tools/list` 断言 9→10；全量 `vitest run --maxWorkers=1` 174 文件 / 2089 项、`tsc --noEmit` 两工程、oxlint 受影响 9 文件 0/0 |

> D5-3 诚实口径（决策 ③）：`dry_run` **MCP 入口缺省 true**（只演算、不写记忆、不写审计、`audit_written:false`），内核 `ma.gc()` 未传 `dry_run` **保持原真实落库行为**——两者默认值相反且各有测试钉住。报告只回内核真实三项 `decayed`/`merged`/`conflicts_resolved`，`note` 说明与目标契约 `freshness_updated`/`summaries_created` 等无对应统计量，不改名冒充、不补 0。内核未实现冲突裁决，故不暴露 `resolve_conflicts`，传入即明确拒绝；`project_id` 显式必填且必须落在令牌作用域内。
> 活文档同步：`记忆库工具能力清单.md`（`gc_report` 状态 + 现状 10 条目 + 诚实口径）、`需求规格书.md` §19.5 工具表 +1 行、`需求规格书_内核API契约.md`（§2 生命周期行 + 新增 §2.4 dry_run 三态表 + 修正 §2.3 立项时关于「两把锁死旋钮」的陈旧 ❌ 表述）、`批次44-D5工具面落地子方案.md`（D5-3 ✅ / 决策 ③ 已实现）、`AGENTS.md` §1.1（工具清单 9→10）、`code-index.generated.md` 重生成。

| **开发纪律：三道闸门** | `0403d72` | 新建 `specs/开发纪律_三道闸门.md`（单一真源：A/B/C 执行表、C1 代码级变异流程、C2 输入/状态变异矩阵、C3 纯文档反向核对、§4 三栏收尾模板）；`AGENTS.md` 新增 §0 引用并声明 2026-11-05 起强制 | 纯文档动作按 C3：反向核对 4 个 npm 脚本与 4 个 C1 示例判据逐条对照源码；声明变异把 A2 命令改成不存在的 `npm run test:full-gate` → 与 `package.json` 核对返回 false（失配被发现）→ 还原后残留 0 处 |

| **D5-4 `recall_memory(scope='session')`** | `8e556ee` | `types.ts`（`RecallReq.scope?/session_id?` + `Memory.session_id?`）、`memories.ts`（`coreWrite` 显式传入才落 `session_id`）、`agent.ts`（新增 `sessionRecall()` 非向量分支 + `recall()` 早返回）、`mcpRecall.ts`（`scope`/`session_id`/`top_k` 校验并透传）、`mcpSchema.ts`（`recall_memory` schema 两个新属性 + 指令第 1 条会话工作记忆措辞）；**TCP/HTTP 两端不新增 case**，复用 `runRecallTool()`；`tools/list` 仍 10 个条目 | 新增 `__tests__/mcpSessionRecall.test.ts` **11 例**；`mcp.test.ts` +6 例（52 例）、`mcpHttp.test.ts` +6 例（52 例）；受影响 3 套件合计 115 例全绿；全量 `vitest run --maxWorkers=1` **175 文件 / 2112 项全绿**（C1 变异前后各跑一次）；`npm run typecheck` 两工程 0 错；oxlint 受影响 8 文件 **0 warnings / 0 errors**；`code:index:check` 319 文件已最新 |

> D5-4 口径：`scope='session'` 按 `session_id` 精确过滤 → `created_at` 倒序（同时间戳用 `mem_id` 降序兜底）→ 取最近 `top_k` 条（1–10，缺省 5）；**不走向量语义检索、不注入项目背景**，`hit.score=0` 是「未计算相关度」的诚实值，`background` 恒为 `{items:[],tokens:0,candidates:0}`；历史行无 `session_id` 一律不进视图，绝不拿 `created_at`/`project_id` 冒充；`projectInScope` 与 3000t 硬熔断仍生效（超限按「最近优先」从尾部丢弃），并写 `action='recall'` 审计（detail 带 `scope`/`session_id`/`background_tokens:0`）。写入侧只在 `write_memory.session_id` **显式且非空**时落库，可选字段向后兼容；sqlite/file 整行 JSON 序列化无需改表。项目召回路径一行未改（A 回归用例钉住）。
> 活文档同步：`AGENTS.md` §1.1（会话工作记忆变体 + 仍 10 工具）、`记忆库工具能力清单.md`（变体状态 🔲→✅、口径说明、§7 进度）、`需求规格书.md` §19.5 `recall_memory` 行、`需求规格书_内核API契约.md`（§2 生命周期行 + `RecallReq` 增 3 字段 + 新增 §2.1.1 会话视图口径表）、`批次44-D5工具面落地子方案.md`（状态改为 D5 全部落地 / D5-4 ✅ / 执行顺序补三道闸门）、`code-index.generated.md` 重生成（319 文件不变——生成器按既有规则排除 `__tests__` 与 `*.test.ts`，但 5 个改动源文件的行数/哈希已刷新）。

> **D5-4 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `RecallReq`/`Memory` 两个契约类型（列出全部实现与调用点：`agent.ts`/`memories.ts`/`mcpRecall.ts`/两端 case/存储序列化/审计格式）、TCP(8202) + HTTP(8204)、回显档位、`tools/list`；全量 175 文件 / 2112 项；受影响 3 套件 115 项；typecheck 两工程 0 错；oxlint 8 文件 0/0；`code:index:check` 319 文件；既有行为回归用例 = `项目召回路径不变（A 回归）` / `A 回归：不带 scope 仍走项目语义召回` / `A 回归：scope=project 与不带 scope 命中一致` / `ma.gc()` 与 `get_write_status` 等既有套件全绿；提交卫生 = 精确 `git add`，外部生成未跟踪 spec 严格排除。
> **B·效果验证**：AC→用例映射见 `批次44-D5工具面落地子方案.md` §4 D5-4 行；状态断言实测 = `write_memory` 后 `storage.getMemory(mem_id).session_id === 'S-WRITE'/'S-WRITE-HTTP'`、会话视图 `hits=['s_new','s_mid']`、`scanned_memories=3`、`score=0`、`background.candidates=0`、HTTP 审计 `detail={scope:'session',session_id:'S-HTTP',hits:2}`；端到端链路 = TCP `write_memory → recall_memory(scope=session)` 与 HTTP `tools/call write_memory → tools/call recall_memory` 各一条；诚实降级 = 不存在会话回空态（`hits=0`/`payload_tokens=0`）、非法参数 `-32602` 且 recall 审计条数不变、越界项目拒、无 `session_id` 历史行不进视图。
> **C·变异验证**：**C1** 变异点 = `agent.ts` 会话过滤 `m.session_id === sid` → `true`（纪律文档 §3 的示例判定）→ 内核单测 4 例 + TCP 2 例 + HTTP 2 例共 **8 例红灯**（如 `expected ['legacy','s2_a'] to deeply equal ['s1_b','s1_c']`）→ 原样还原（残留 0 处、`m.session_id === sid` 复位）→ 同批 3 套件 **115 例全绿** + 全量 175/2112 再跑一次全绿。**C2** 输入/状态变异矩阵 = 缺 `session_id` / 空串 / 非字符串 / 非法 `scope` / `top_k` 0·11·1.5·非整数 / `scope='project'` 却给 `session_id` / 不存在的会话 / 别会话 / 同会话别项目 / 无 `session_id` 历史行 / 删除墓碑 / 合并影子 / 单条 8000 字超预算 / 受限令牌越界 —— 全部明确拒绝或如实空态；`scope=project` 仍走项目召回、不误入会话分支。

### 批次46：真正冲突裁决 + 摘要合并统计（需求定稿，2026-11-05）

> 前置：用户要求「实现真正的冲突裁决与摘要合并统计」；按纪律先定稿（#17）再拆实现。编号 46 而不是 45 —— `ROADMAP-批次45-租户归一与成员密钥域模型-方案.md` 已占用 45 且主题无交集。

| 任务 | commit | 内容 | 三道闸门 |
|---|---|---|---|
| **46-1 需求/方案定稿（#17）** | `48694c4` | 新建 `specs/批次46-真正冲突裁决与摘要合并统计_落地方案.md`（12 项代码实测、§7 六字段逐项映射与取舍、§9.7 三模式 + hold 四值语义、3 个落地方案与 9 个决策点、46-1～46-5 任务拆分、A/B/C 验收点、C1 六个候选变异点）；纠错 4 份活文档的「本系统无对应统计量」旧措辞；`需求规格书_内核API契约.md` §2.4 补「两条 GC 路径不可混用」；本表补 D5-4 短哈希 `8e556ee`。**零代码改动** | 见下方三栏 |

> **关键实测结论（推翻 D5-3 一处记录）**：契约 §7 六字段在 `forgetting.ts::ForgettingCycleReport` + `runForgettingCycle()` 里**早已完整实现**且有真实事件源，由 `main.ts:3064` 每 6h 调度、写 `action='gc'` 带 `task='forgetting_cycle'` 审计，`forgetting.test.ts` 覆盖；缺的是**接线与隔离**（扫全库无 `project_id` 过滤、无 `dry_run`、未接 MCP）。冲突裁决：`GcReq.resolve_conflicts?`（`types.ts:199`）已声明但 `coreGc` 未读，三模式在端壳 `web/dispute/coreDispute.ts`（含硬编码 `project_id:'P1'`、`conflict_score:0.8`）。故本专项 = 接线 + 隔离 + 裁决下沉 + 文档纠错，**不是从零造统计**；D5-3 运行期决策（只回三项 / 不补 0 / 不改名冒充）保持正确不变。

> **46-1 三道闸门证据（纯文档按 C3）**：
> **A·影响面回归**：影响面 = 新增方案文档 + 5 份活文档措辞/交叉引用；**零源码、零类型、零 schema、零测试改动**，`code:index:check` 319 文件仍最新（生成器排除 `specs/` 与测试文件）；既有行为不变 = `ma.gc()` 三态表、`runForgettingCycle()` 签名、`main.ts` 6h 调度、`tools/list` 10 工具、D5-3 十例与 D5-4 115 例均未触碰；提交卫生 = 精确 `git add`，外部生成未跟踪 spec 排除。
> **B·效果验证**：脚本逐条核对 §1 的 14 项 file:line 声明（`memories.ts:566` `coreGc`、`types.ts:199` `resolve_conflicts?`、`forgetting.ts:209/279/295/338/357`、`main.ts:3064`、`coreDispute.ts:48/122`、`web/dispute/types.ts:12`、`types.ts:457`、`memories.ts:722`）→ **14/14 命中、失配 0**；交叉引用核对 4 份活文档各含 1 处指向新方案；首次核对抓到 `types.ts:198` 是注释行（声明在 199），方案已把区间细化为「196-206（在 199）」。
> **C·变异验证**：C3 声明变异 —— 临时把 §2 的 `report.freshness_updated = mems.length` 改成 `= 0` → 与 `forgetting.ts:295` 源码对照返回「一致: false → 失配被发现」→ 原样还原 → 复核「一致: true、变异残留 0 处」。未做代码级变异（本提交无代码）。

| **46-1 后续收口：D1–D9 拍板 + 外部 spec 纳入** | `c83a644` | 用户 2026-11-05 回复「按推荐执行，外部生成的文件纳入提交」。`批次46-…_落地方案.md` 状态改为「已拍板 / 进入实施」、§5 标题改写、新增 §5.1 拍板结果表（D1 编号 46 / D2 方案 C / D3 显式 verdict / D4 如实标注 / D5 禁止双计 / D6 保留三项+新增真实字段 / D7 不改调度 / D8 保留原名+verdict 枚举 / D9 重排任务）；把长期未跟踪的 `specs/MCP运维与多Agent写入规范.md` **纳入版本管理**（批次43 R3 反向补回的来源文档），纳入时按「活文档要实」就地校正 4 处过时/错误现状声明（§0.1 校正说明：`source_agent` 默认值已去除、Token Broker/mint 内核零命中属 D6、`manage_memory delete` 名称与开关口径）；本表补 46-1 短哈希 `48694c4`。零代码改动 | 见下方三栏 |

> **收口说明**：上一行 46-1 的 A 栏「外部生成未跟踪 spec 排除」是**该提交当时的真实状态**，保留原貌以便追溯；本次按用户明确指令改为纳入，二者不矛盾。
> **外部文档校正的 4 处**：① §4.1「MCP 默认 `'mcp'`」→ 批次44-D1 已去除默认值、必填且拒绝字面 `mcp`；② §4.3「默认身份禁用」缺口 → 标注已闭合（同 D1）；③ §3.2/§3.3「Token Broker 已能 mint 三池令牌」→ 实测全仓 `src/` 对 `TokenBroker`/`mint` 零命中，属 D6 未落地；④ §4.2「`memory_op` delete」→ 对齐为 `manage_memory(action=delete)` + `MCP_ALLOW_DELETE=1` / `allowDelete:true`（D5-2）。未校正项复核仍成立：MCP 无 `GET /health`、`sync` 未接线（`E_NOT_IMPLEMENTED`）、`GET /recall/<id>` 明细页只听回环。

> **46-1 收口三道闸门证据（纯文档按 C3）**：
> **A·影响面回归**：影响面 = 方案文档状态/拍板表 + 新纳入 spec + 本表；零源码/类型/schema/测试改动；`code:index:check` 319 文件仍最新（生成器排除 `specs/`）；全量 `vitest run --maxWorkers=1` 175 文件 / 2112 项全绿、`npm run typecheck` 两工程 0 错；既有行为不变 = `ma.gc()` 三态表、`runForgettingCycle()` 签名、`main.ts` 调度、`tools/list` 10 工具、D5-3/D5-4 用例均未触碰；任务重排按 D9 执行（#19→46-2、#18→46-3、#20→46-4、新增 46-5），**46-2 代码实现属下一原子任务，本轮不擅自连跑**。
> **B·效果验证**：反向核对拍板表 9 条与方案 §4/§5 原推荐逐条一致；核对外部文档 4 处校正与源码证据（`mcp.ts:201-205` / `mcpHttp.ts:246-250` / `mcpSchema.ts:53` 的 `source_agent` 必填、`src/` 对 `TokenBroker|mint` 零命中、`mcpHttp.ts` 对 `health` 零命中、`agent.ts` 的 `E_NOT_IMPLEMENTED`）；`git check-ignore` 确认该文件未被忽略、`git add` 后状态由 `??` 变 `A`。
> **C·变异验证**：C3 声明变异 —— 临时把校正说明里的一条结论改成反向（把「Token Broker 未落地」写回「已能 mint」）→ 与 `src/` 检索结果对照返回失配被检出 → 原样还原 → 复核残留 0 处；再做交叉引用核对（方案 §5.1 ↔ 外部文档 §0.1 ↔ 本表 ↔ 任务清单）。未做代码级变异（本提交无代码）。

| **46-2 接线真实摘要/合并统计（#19）** | `ce688fb` | 按拍板 **D2 方案 C 薄编排** 落地：`forgetting.ts` 的 `ForgettingOptions` 增可选 `projectId?`/`dryRun?`，三处 `listMemories({})` 改为 `listMemories(listFilter)`（缺省 = `{}`，与原先完全等价），层迁移/摘要落库/向量 upsert/原文写回/冷压缩 remove+写回/末尾 gc 审计全部加 `!dryRun` 守卫；**`ForgettingCycleReport` 字段与返回签名一字未改**、`coreGc` 一行未改、`main.ts:3064` 6h 调度不动。`types.ts` 新增 `GcFullReq`/`GcFullReport` 并给 `MemAgent` 增 `gcFull()`；`memories.ts` 新增 `coreGcFull()` + `GC_FULL_NOTE`；`agent.ts` 装配 `gcFull()`。新增 `__tests__/gcFull.test.ts` **15 例** | 见下方三栏 |

> **46-2 报告口径（D4/D5/D6）**：`decayed = migrated` 是兼容别名、同一事件只出一个数（严禁双计）；`merged` 保留为历史占位恒 0 并标注由 `summaries_created` 取代；`freshness_updated = scanned = 本轮扫描条数`，不冒充「新鲜度更新数」；`summaries_created`/`summaries_filtered`/`merged_originals`/`compressed` 六字段全部来自 `runForgettingCycle` 真实事件；`conflicts_resolved` 在 46-2 **诚实为 0**（冲突裁决属 46-3，未落定不伪造、不拿别的数字顶替）；`audit` 由 `queryAudit({request_id})` 查真实账本判定，不按入参猜；`dry_run=true` 全程零写入且 `audit=null`。`note` 分层说明三段口径，并如实写明「演算按当前账本快照、真实执行以落库后状态为准，二者可能不同」。
> **两条入口不可混用**：`ma.gc()` → `coreGc()` 与 `ma.gcFull()` → `runForgettingCycle()` 是并列的两条路径，**勿在同一次执行里同时调用**（都会做层迁移，会双计）。46-2 **未接 MCP**：`mcpGcTools.ts` / `mcpSchema.ts` / TCP(8202) / HTTP(8204) 一行未改，`gc_report` 仍走 `coreGc` 只回三项；接线与报告对齐属 **46-4**。

> **46-2 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `types.ts` 新增契约类型的全部实现/调用点、`coreGc` 与 `runForgettingCycle` 两条路径、`ma.gc()` 三态表、`main.ts` 6h 调度与 `auto_organize` 开关、7 天压缩幂等、向量后端 upsert/remove、`action='gc'` 的 `task='forgetting_cycle'` 审计格式、TCP(8202) + HTTP(8204)、`tools/list`（仍 10 工具）、`DisputePage`/`coreDispute.ts` 端壳。全量 `vitest run --maxWorkers=1` **176 文件 / 2127 项全绿**（C1 变异前 73.18s、还原后 78.23s 各跑一次）；受影响 6 套件 **169 例全绿**（`gcFull` 15 / `forgetting` 29 / `mcpGcTools` 10 / `mcpSessionRecall` 11 / `mcp` 52 / `mcpHttp` 52）；`npm run typecheck` 两工程 0 错；oxlint 受影响 5 文件与全量 542 文件均 **0 warnings / 0 errors**；`npm run code:index -- --write` 刷新 319 文件 + `code:index:check` 319 最新（生成器排除 `__tests__` 与 `*.test.ts`，新增测试不入索引，4 个改动源文件行数/哈希已刷新）。既有行为钉住：`mcpGcTools.test.ts` 10 例（`ma.gc()` 未传 dry_run 仍真实衰减 / dry_run=true 零写入 / 报告只含三项）、`forgetting.test.ts` 29 例、`contract.test.ts`、`DisputePage.test.tsx`、D5-4 会话召回 115 例均在全量中通过；`runForgettingCycle` 不带新参数仍全库扫描、真实落库、审计 `detail.task='forgetting_cycle'` 由专门回归用例钉住。提交卫生 = 精确 `git add`，不含无关文件。
> **B·效果验证**：AC→用例映射见 `批次46-…_落地方案.md` §8 B 与 `gcFull.test.ts`。**状态真的变了**：`summaries_created=1` → 账本真多 1 条 `sum_*` 且 `merged_from=['P1_d0','P1_d1','P1_d2']`；`merged_originals=3` → 三条原文 `decay_class='cold'`、`merged_into=sum_id`、`version=2`；`migrated=1` → `P1_old` 真变 `warm` 且 `version=2`；`compressed=3` → 三条 `compressed_at=NOW`、`version=2`、`embedding` 保留、`vector.search` 不再命中 `c0`，而 P2 副本 `c_p2` 仍命中且 `compressed_at` 未写（项目隔离）；审计 `queryAudit({request_id})` 真 1 条 `action='gc'` 且 `detail.task='forgetting_cycle'`。**dry_run 反向断言**：`before/after` 全行快照 `toEqual`（条数/版本/`decay_class`/`compressed_at`/`merged_into` 全不变）、`queryAudit({})` 零新增、`vector.search` 命中集合不变、`audit===null`，同时演算值 `summaries_created=1`/`migrated=1`/`compressed=3` 如实返回。**诚实降级**：不存在项目 → 全 0 报告且账本不动、空 `project_id` 明确拒绝且零写入、无 `vector` 时 `compressed=0`（不拿冷层行数冒充）、噪声组 `summaries_filtered=1` 且原文不动、`enabled:false` 只记 skipped 审计、7 天内重复压缩 `compressed=0` 且版本不重复推进。端到端链路 = 内核装配 `ma.gcFull()` → `coreGcFull()` → `runForgettingCycle()` → 存储/向量/审计；**TCP/HTTP `tools/call gc_report` 端到端属 46-4，本任务不谎称已接**。
> **C·变异验证**：**C1 两次代码级变异**（方案 §8 候选点 ①②）——① 把 `listFilter` 改成 `{}`（删掉 `projectId` 过滤）→ `gcFull.test.ts` **6 例红灯**（典型 `expected 8 to be 4`：越界项目被计入 P1 报告、`expected 8 to be +0`：不存在项目却扫到 8 条）→ 原样还原 → 15/15 绿；② 把层迁移的 `if (!dryRun)` 守卫去掉（演算仍 `putMemory`）→ **2 例红灯**（快照 `deep equal` 失败、`expected 2 to be 1` 版本被推进）→ 原样还原 → 15/15 绿。还原后 4 个源文件 **SHA256 与变异前基线逐字一致**（`forgetting.ts 33e9fd9f…`、`types.ts 86e53856…`、`memories.ts 7e2d8ad5…`、`agent.ts 40b5a2de…`）、两处变异残留检索均为 0、全量 176/2127 再跑全绿。**C2 输入/状态变异矩阵**：`project_id` 空串 / 不存在 / 多项目混库、`dry_run` true/false、`weeklyCompress` true/false、有 / 无 `vector` 后端、`enabled:false`、噪声成员组、7 天内重复压缩 —— 全部明确拒绝或如实空态；`locked`/`pinned` 豁免、`auto_merge=false` 类别、跨项目不合并由 `forgetting.test.ts` 既有 29 例钉住。未做 C3（本提交含代码）。

| **46-3 内核三模式冲突裁决原子 API（#18）** | `16f606d` | 新增 `src/core/memagent/conflict.ts`（`CONFLICT_NOTE`/`CONFLICT_VERDICTS`/`coreListConflicts()`/`coreResolveConflict()`）：真实配对、四 verdict、成对审计、作用域与 locked 门禁、只归档不删除；`types.ts` 新增 `ConflictVerdict`/`ConflictPair`/`ConflictResolveReq`/`ConflictResolveResult`、`GcFullReq` 增 `verdict?`、`GcReq.resolve_conflicts?` 与 `GcFullReport.conflicts_resolved` 注释改真；`memories.ts` 的 `coreGcFull` 前置校验 + 对已排队对执行显式 verdict + 只加真实落定计数、`GC_FULL_NOTE` 裁决段改写（`coreGc` 仍一行未改、`runForgettingCycle` 签名不变）；端壳 `coreDispute.ts` 重写为内核薄映射并**移除硬编码 `project_id:'P1'` / `conflict_score:0.8`**，`types.ts`/`labels.ts`/`logic.ts`/`DisputeQueue.tsx` 适配 `null` 如实显示。新增 `__tests__/conflict.test.ts` **22 例** + `web/dispute/__tests__/coreDispute.test.ts` **5 例** | 见下方三栏 |

> **46-3 裁决口径（方案 §3 / D3 / D8）**：`auto_override` = 旧行 `archived`（不删正文）+ 新行 `confidence` 钳制 +0.1 + 两条清 `conflict_id` 出队；`merge` = 双归档 + 聚合内容先过 L0→L1 质量门，失败整组回滚保持 pending，成功新建合并行（`merged_from=[old,new]`、真实 `project_id`、L1 口径 `content_l1`/`sha256`/`embedding`/`quality_gate_v`）并写 `action='merge'` + `action='conflict_resolve'`；`user_confirm`/`hold` = **零状态变更**、保持 pending、只写 `pending:true` 成对审计。红线：用户显式 `verdict` 才落定（禁止默认 `auto_override`）、`dry_run=true` 全程零写入且 `audit=null`、裁决不删除、不回显 L0 密文、`conflicts_resolved` 只数本周期真实落定、历史 `pending:false` 审计不回放、单次审计 `old_id`+`new_id` 成对。
> **配对只认两种真实数据**：① 恰好两条共享非空 `conflict_id` 且均非 archived/dormant/deleted；② `action='conflict_resolve'` 且 `detail.pending=true` 的审计里 old/new 两条仍存在。对手缺失 / 三条共享同一 `conflict_id`（歧义）/ 跨项目 / 越界一律不入队、不伪造对。内核无 `detect_conflicts` 检测引擎（§9.7 是设计伪码）→ `conflict_score`/`conflict_type` **如实为 `null`**，UI 显示「未检测 / 未采样」，不再硬编码 0.8 或按正文猜类型。
> **46-3 未动 MCP**：`mcpGcTools.ts` / `mcpSchema.ts` / TCP(8202) / HTTP(8204) 一行未改，`gc_report` 仍明确拒绝 `resolve_conflicts`（D5-3 口径）、`tools/list` 仍 10 工具；放开参数 + 增 `verdict` 枚举 + 报告字段对齐 + TCP/HTTP 用例属 **46-4**。`main.ts` 调度不动。

> **46-3 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = 新增 `conflict.ts` + `types.ts` 契约类型的全部实现/调用点 + `coreGcFull` 编排 + 端壳 `coreDispute.ts`/`types.ts`/`labels.ts`/`logic.ts`/`DisputeQueue.tsx` + `DisputePage` 编排与 toast/审计行 + TCP(8202)/HTTP(8204) + `tools/list` + `main.ts` 6h 调度。全量 `vitest run --maxWorkers=1` **178 文件 / 2154 项全绿**（C1 变异前 81.93s、还原后 73.71s 各跑一次）；受影响 10 套件 **215 例全绿**（`conflict` 22 / `gcFull` 15 / `mcpGcTools` 10 / `forgetting` 29 / `mcpSessionRecall` 11 / `mcp` 52 / `mcpHttp` 52 / 端壳 `coreDispute` 5 / `DisputePage` 7 / `logic` 12）；`npm run typecheck` 两工程 0 错；oxlint 受影响 10 文件与全量 545 文件均 **0 warnings / 0 errors**；`code:index -- --write` 刷新 **320 文件**（新增 `conflict.ts` 入索引，2 个新测试按既有规则排除）+ `code:index:check` 320 最新。既有行为钉住：`mcpGcTools.test.ts` 10 例（含 `resolve_conflicts` 仍明确拒绝）、`gcFull.test.ts` 15 例、`forgetting.test.ts` 29 例、`DisputePage.test.tsx` 7 例、`logic.test.ts` 12 例、D5-4 会话召回 115 例、`contract.test.ts` 均在全量中通过；`coreGc` 三态与 `runForgettingCycle` 返回签名一字未改。提交卫生 = 精确 `git add`。
> **B·效果验证**：AC→用例映射见 `批次46-…_落地方案.md` §3/§8 与两个新测试文件。**状态真的变了**：`auto_override` → 旧行 `decay_class='archived'`、`version=2`、`conflict_id` 清空，新行 `confidence=0.7`、`conflict_id` 清空；`merge` → 双归档 + `merged_into` 指向合并行，合并行 `merged_from=['old','new']`、`project_id` 取真实 `P_REAL_NOT_P1`（不硬编码 P1）、`layer='L1'` 且带 `content_l1`/`sha256`/`embedding`；审计真写 1 条 `conflict_resolve`（+ merge 时 1 条 `merge`），`detail` 含成对 `old_id`/`new_id`/`verdict`/`conflict_id`/`pending`，`project_id` 为真实归属。**反向断言**：`dry_run=true` 四 verdict 全部零写入（全行快照 `toEqual`、审计 0 条、`audit===null`、`conflicts_resolved=0`）；`user_confirm`/`hold` 与 `locked` 库状态完全不变；跨项目/越界零写入；`merge` 噪声内容被质量门拦下时整组回滚、零审计；对手缺失如实空态且结果不含 `content_l0_enc`/L0 原文。**诚实降级**：`conflict_score`/`conflict_type` 为 `null`、三条共享 CID 不入队、历史 `pending:false` 审计不回放、重复调用 `conflicts_resolved=0`、只给 `resolve_conflicts` 不给 `verdict` 明确拒绝、只给 `verdict` 不给 `resolve_conflicts` 不落定、非法 `verdict` 明确拒绝。端到端链路 = 内核 `coreGcFull` → `coreListConflicts` → `coreResolveConflict` → 存储/审计，以及端壳 `coreConflicts`/`coreVerdict` → 同一内核原子 API；**TCP/HTTP `tools/call gc_report` 端到端属 46-4，本任务不谎称已接**。
> **C·变异验证**：**C1 两次代码级变异**（方案 §8 候选点 ③④）——③ 把 `conflicts_resolved += r.conflicts_resolved` 改成无条件 `+= 1` → **2 例红灯**（`expected 1 to be +0`：dry_run / user_confirm 被虚报落定）→ 原样还原 → 37/37 绿；④ 删掉 `auto_override` 的 `archive` 动作（`decay_class: archived` → `oldM.decay_class`）→ **5 例红灯**（内核 3 + 端壳 2，典型 `expected 'hot' to be 'archived'`）→ 原样还原 → 27/27 绿。还原后 8 个源文件 **SHA256 与变异前基线逐字一致**（`conflict.ts e537b258…`、`memories.ts 1e62629a…`、`types.ts dadad35f…`、`coreDispute.ts b83ac78a…`、端壳 `types/labels/logic/DisputeQueue` 均一致）、两处变异残留检索均为 0、全量 178/2154 再跑全绿。**C2 输入/状态变异矩阵**：四 verdict × `dry_run` true/false、`resolve_conflicts` 单独给 / `verdict` 单独给 / 非法值、对手缺失、夹具 ID、`locked` 行、跨项目 / 越界 `project_id`、同 `conflict_id` 三条、质量门噪声组、历史审计回放、重复调用、多项目混库与 `projectId` 过滤 —— 全部明确拒绝或如实空态，绝不静默成功、不补造冲突对。未做 C3（本提交含代码）。

| **46-4 MCP `gc_report` 对齐（#20）** | `05b778d` | `mcpGcTools.ts`：编排从 `ma.gc()`（只回三项）切到 `ma.gcFull()`（完整遗忘周期 + 真实裁决），报告按 D6 保留三项并新增 `freshness_updated/scanned/migrated/summaries_created/summaries_filtered/merged_originals/compressed` 七项真值 + 新增 `conflict_resolution: {requested,verdict,resolved}` 如实回执；放开 `resolve_conflicts` 并增 `verdict` 四值校验（D3/D8 二者都给才落定，缺一明确拒绝、非法值 `-32602`、绝不默认 `auto_override`）；`GC_REPORT_NOTE` 改写为分层口径（不再声称「没有对应统计量」，并说明 MCP 未注入向量后端故 `compressed` 诚实 0）；`dry_run` 缺省 true 零写入零审计不变。`mcpSchema.ts`：指令第 8 条 + `gc_report` description 改写、inputSchema 增两个属性（`required` 仍 `['project_id']`，`tools/list` 仍 10 工具）；**TCP(8202)/HTTP(8204) 两端 case 一行未改**（原本就透传 args 给共用编排）。**内核 `coreGc` / `coreGcFull` / `conflict.ts` / `forgetting.ts` / `main.ts` 6h 调度全部一行未改**。测试：`mcpGcTools.test.ts` 10→16 例、`mcp.test.ts` 52→54 例、`mcpHttp.test.ts` 52→54 例（各补报告字段对齐、裁决参数矩阵与端到端完整链路） | 见下方三栏 |

> **46-4 口径（D3/D4/D5/D6/D8）**：报告字段顺序固定为 `decayed / merged / conflicts_resolved / freshness_updated / scanned / migrated / summaries_created / summaries_filtered / merged_originals / compressed`——三项不删不改名、六项来自 `runForgettingCycle` 真实事件、`scanned` 为 `freshness_updated` 的同值如实命名；`conflicts_resolved` 只取 `coreGcFull()` 真实落定数，不按入参猜；`conflict_resolution.resolved` 与报告同值，未请求裁决时 `{requested:false,verdict:null,resolved:0}`。`dry_run=true`（缺省）走 `runForgettingCycle` 的零写入快照演算，连裁决段也零写入零审计，`audit_written=false`；显式 `false` 才落库并落 `action='gc'` 审计。`resolve_conflicts` **不是自动覆盖开关**：单独给 `resolve_conflicts=true` 或单独给 `verdict` 都明确拒绝，四 verdict 中 `user_confirm`/`hold` 保持 pending 不落定、`auto_override`/`merge` 才真实归档。`compressed` 在本入口恒 0（MCP 不注入 `VectorBackend`、不开 `weeklyCompress`），note 明说「只清向量索引副本、不动磁盘正文」。**两条入口仍不可混用**：`gc_report` 现在走 `ma.gcFull()`，与 `ma.gc()` 并列，勿同一次执行里同时调用以免双计。
> **46-4 未动的活文档**：`需求规格书.md` §19.5、`记忆库工具能力清单.md`、`需求规格书_内核API契约.md`、`AGENTS.md`、`批次44-D5工具面落地子方案.md` 决策 ③ 的措辞纠错统一留到 **46-5（#22）活文档收口**，本任务不提前改、也不谎称已改；方案 §7 登记的「`mcpGcTools.ts:5-21` / `mcpSchema.ts:20,154` 留到 46-4 随代码一起改」已随本次代码落地闭合。

> **46-4 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `runGcReportTool()` 的调用链（`ma.gcFull()` → `coreGcFull()` → `runForgettingCycle()` + `coreListConflicts()`/`coreResolveConflict()`）、`GcReportToolResult` 契约类型、`GC_REPORT_NOTE`/`MCP_INSTRUCTIONS`/`gc_report` schema 三处口径、TCP(8202) + HTTP(8204) 两端、`tools/list`（仍 10 工具）、`initialize` 指令回显、`main.ts` 6h 调度、`coreGc` 三态表、D5-4 会话召回 115 例、`DisputePage` 端壳。全量 `vitest run --maxWorkers=1` **178 文件 / 2164 项全绿**；受影响 3 套件 **124 例全绿**（`mcpGcTools` 16 / `mcp` 54 / `mcpHttp` 54，C1 还原后复跑仍 124/124）；`npm run typecheck` 两工程 0 错；oxlint 全量 545 文件 **0 warnings / 0 errors**；`npm run code:index -- --write` 刷新 **320 文件**（两个改动源文件行数/哈希刷新，生成器按既有规则排除 `__tests__` 与 `*.test.ts`）+ `code:index:check` 320 最新。既有行为钉住：`ma.gc()` 未传 `dry_run` 仍真实衰减 / `dry_run=true` 零写入 / `dry_run=false` 落审计（原有 3 例未改断言）、`tools/list` 仍 10 工具且 `required=['project_id']`、`project_id` 越界与受限令牌仍 `-32602`、`forgetting.test.ts` 29 例、`contract.test.ts`、D5-4 会话召回、端壳 24 例均在全量中通过；内核 5 个文件与 `main.ts` 调度零改动。提交卫生 = 精确 `git add` 7 个文件（2 源码 + 3 测试 + 索引 + 本表），不含临时文件。
> **B·效果验证**：AC→用例映射见 `批次46-…_落地方案.md` §6/§8 与三份测试文件。**状态真的变了**：`resolve_conflicts=true + verdict='auto_override' + dry_run=false` → 单元/TCP/HTTP 三端均断言 `report.conflicts_resolved=1`、`conflict_resolution.resolved=1`、旧行 `decay_class='archived'`、`conflict_id` 清空、新行 `confidence=0.7`、`queryAudit({action:'conflict_resolve'})` 真 1 条且 `detail` 含成对 `old_id`/`new_id`/`verdict`/`pending:false`、`audit_written=true`；报告 10 字段顺序逐字 `toEqual`，`scanned===freshness_updated`、`decayed===migrated`、`merged=0`、`compressed=0`，`note` 含「真实字段」且不含「没有对应统计量」。`dry_run=false` 不带裁决 → `mem_gc_old`/`mem_gc_http` 真降 `warm` 且 `version=2`、审计真 1 条；再演算 `decayed=0`。**反向断言**：`dry_run=true` 带裁决 → 全行快照 `toEqual`、审计条数不变、`audit_written=false`、`resolved=0`；`user_confirm`/`hold` → 库状态完全不变、`resolved=0`、保持 `pending:true` 审计；空项目 → 全 0 报告且账本不动。**诚实降级**：只给 `resolve_conflicts` 不给 `verdict` / 只给 `verdict` 不给 `resolve_conflicts` / 非法 `verdict`（`bogus`/数字）/ 非布尔 `resolve_conflicts`/`dry_run` / 缺或空 `project_id` / 受限令牌越界 → 全部明确拒绝（`-32602` / `isError:true`）且零写入零审计；四 verdict 在 `dry_run` 下均通过校验但一律不落定。**端到端链路**：TCP 与 HTTP 各两条 `tools/call gc_report → 共用编排 → ma.gcFull() → 内核裁决 → 存储/审计` 完整链路（真实落定 + dry_run 零写入），与方案 §6「TCP + HTTP 各一条」要求对齐。
> **C·变异验证**：**C1 两次代码级变异**（本任务新增的两个关键判定）——① 把「`resolve_conflicts=true` 必须显式给 `verdict`」改成「缺省/非法值默认 `auto_override`」（突破 D3/D8 红线）→ 三个套件共 **5 例红灯**（TCP 错误矩阵 `expected undefined to be -32602`、HTTP 错误矩阵 `expected false to be true`、单元 3 例含 `promise resolved … instead of rejecting`）→ 原样还原；② 把报告的 `conflicts_resolved` 改成恒 0（抹掉内核真实落定计数）→ **3 例红灯**（单元 + TCP + HTTP 真实落定用例均 `expected +0 to be 1`）→ 原样还原。还原后 5 个文件 **SHA256 与变异前基线逐字一致**（`mcpGcTools.ts 907647e7…`、`mcpSchema.ts e04c2339…`、`mcpGcTools.test.ts 7db764dc…`、`mcp.test.ts 26bac942…`、`mcpHttp.test.ts c7cafe42…`）、`C1 变异` 残留检索 0 处、三套件 **124/124 复绿** + 全量 178/2164 全绿。**C2 输入/状态变异矩阵**：`resolve_conflicts` 未给 / `true` / `false` / 非布尔；`verdict` 未给 / 四值 / 非法字符串 / 数字；`dry_run` 未给 / `true` / `false` / 字符串 / 数字；`project_id` 缺 / 空串 / 数字 / 不存在项目 / 越界 / 受限令牌；冲突对手缺失、跨项目 CID、三条共享 CID、`locked` 行、历史 `pending:false` 审计、7 天内重复压缩、无 `vector` 后端（由 46-2/46-3 既有 44 例钉住）—— 全部明确拒绝或如实空态，绝不静默成功、不补造统计。未做 C3（本提交含代码）。

| **46-5 活文档与索引收口（#22）** | 本次提交 | 同步批次46 已落地能力到活文档：`需求规格书.md` §19.5 `gc_report` 行改写为 `ma.gcFull()` 接线后的 D6 分层十字段 + `resolve_conflicts`+`verdict` 显式裁决口径（废止「无对应统计量」旧措辞）；`需求规格书_内核API契约.md` §2.4 补「46-4 已落地」说明（`gc_report` 已从 `ma.gc()` 切到 `ma.gcFull()`）；`记忆库工具能力清单.md` §2.3 `gc_report` 状态与诚实口径同步为真实字段与裁决口径；`批次44-D5工具面落地子方案.md` 决策 ③ 补「〔批次46-4 已落地〕」说明；`批次46-…_落地方案.md` §1 表 11 / §7 纠错清单全部标记「46-4 已落地」并回填 `05b778d`；`code-map.md` 回填 46-4 短哈希 `05b778d` 并追加本行。无源码改动，`code-index.generated.md` 不因本任务变化（46-4 已刷新 320 文件） | 见下方三栏 |

> **46-5 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4，纯文档任务用 C3 反向核对）**：
> **A·影响面回归**：影响面 = 6 份活文档（`需求规格书.md` / `需求规格书_内核API契约.md` / `记忆库工具能力清单.md` / `批次46-…_落地方案.md` / `批次44-D5工具面落地子方案.md` / `code-map.md`），**零源码改动**；`git status` 仅这 6 个文档文件；`npm run code:index:check` 仍是 **320 文件最新**（无新增/修改源码，索引无需刷新）；typecheck/oxlint 不适用（无 `.ts` 改动）。AGENTS.md 两处 `gc_report` 引用（§1.1 工具清单、P1-10 作用域）经核仍为准确口径、无需改动。
> **B·效果验证**：grep 核验——活文档中 `gc_report` 现均含 `ma.gcFull()` / `resolve_conflicts` / `verdict` / `conflict_resolution` 与十字段描述；旧「本系统无对应统计量」「不暴露 `resolve_conflicts`」等过期断言已从**当前口径**移除（仅 code-map 历史引用段与 D5 子方案决策史保留为可追溯记录，不误导现状）。代码侧可证事实复核：`mcpGcTools.ts` 确实支持 `verdict` 四值校验、`conflict.ts` 的 `conflict_score`/`conflict_type` 确为 `null`、`tools/list` 仍 10 工具——由 46-4 三套件 124 例钉住，本任务不谎称未改。
> **C·变异验证（C3 反向核对）**：① 临时把 `需求规格书.md` §19.5 的 `gc_report` 行改回「只回三项 / 无对应统计量」旧措辞 → 与 46-4 已落地的 `mcpGcTools.test.ts` 断言（`note` 不含「没有对应统计量」、含「真实字段」、报告 10 字段 `toEqual`）直接矛盾，说明文档若回退即失真；② 临时插入「`compressed` 在 MCP 入口恒非 0」错误声明 → 与 `mcpGcTools.ts` 的 `compressed=0`（MCP 未注入向量后端）矛盾。两处检出后均原样还原，文档与代码一致、无残留。提交卫生 = 精确 `git add` 6 个文档文件，不含临时文件。

| **D6-1 项目注册表（#16）** | `470265a` | `StorageBackend` 全四实现 + IPC 全链路（preload/main/ipcStorage/hostBridge/ipcChannels）+ 服务端白名单 落地 `createProject/getProject/listProjects`；`FileDoc`/`Sqlite` 增 `projects` 持久化（缺省 `{}` 兼容旧库）；3 处测试 mock 补契约占位；新增 `storageProjects.test.ts`（26 例三后端一致）。向后兼容：`listProjects` 仅返回注册表项目（隐式合并留 D6-2） | 见下方三栏 |

> **D6-1 口径（设计 A1+B1 / 子方案 §3）**：`StorageBackend` 接口新增 `createProject/getProject/listProjects` 三方法 + `ProjectKind`/`ProjectRecord`/`CreateProjectInput`/`ListProjectsFilter` 四类型；全部实现者（InMemoryStorage / FileStorage / SqliteStorage / IpcStorageBackend / HostBridgeStorage / HttpStorageBackend）落地。`FileDoc` 增 `projects` 映射（缺省 `{}` 向后兼容旧库），`load()` 的 `ENOENT`（空库）早期返回与 `projects` 形状校验均补 `projects: {}` 兜底；`FileStorage` 三方法带 `assertWritable()` 守卫 + `touchOrRollback` 写盘回滚 + `maybeReload()` 只读镜像跟随。`SqliteStorage` 新增 `projects` 表（doc 存完整 JSON，读取时把落库的 `null` 归一化为 `undefined` 以贴合 `ProjectRecord` 契约）。IPC 全链路打通：`ipcChannels.ts` 三常量 → `preload.ts` 三方法 → `main.ts` `registerStorageIpc` 三 `handleIpc` → `ipcStorage.ts` `StorageIpc`+`IpcStorageBackend` → `hostBridge.ts` 三 `HostMethod`+映射 → `home/server.ts` 内核数据面白名单同步增三方法（浏览器模式凭登录会话直连真实账本可用）。`listProjects` 暂只返回注册表项目（隐式项目合并留到 D6-2 由 `mcpReadTools` 接入），向后兼容。
> **D6-1 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `StorageBackend` 接口与 6 个实现者、`types.ts` 契约、IPC 三层（preload/main/ipcStorage/hostBridge/ipcChannels）、`home/server.ts` 数据面、D6 子方案。全量 `vitest run --maxWorkers=1` **179 文件 / 2190 项全绿**（C1 还原后复跑仍全绿）；新增/受影响套件 **29 例全绿**（`storageProjects` 26 + `ipcStorage` 3，其中 `ipcStorage` 因补三方法转发测试 +1）；`npm run typecheck` 两工程 0 错；oxlint 全量 546 文件 **0 warnings / 0 errors**；`code:index -- --write` 刷新 **320 文件**（仅 `storageProjects.test.ts` 新文件行数与各改动源文件哈希刷新）+ `code:index:check` 320 最新。既有行为钉住：`fileStorage.test.ts` 全量、`sqliteStorage.test.ts` 全量、`contract.test.ts`、`coreHome.test.ts`、`phase5EHonesty.test.tsx`、`ipcStorage.test.ts` 改造后均在全量中通过；三处 mock（`ipcStorage`/`coreHome`×5/`phase5EHonesty`）补占位实现以满足契约；`tools/list` 仍 10 工具（D6-5 才增）。提交卫生 = 精确 `git add` 14 个源码/测试 + 1 份子方案 + 1 份索引（不含临时文件）。
> **B·效果验证**：AC→用例见 `批次46-D6…子方案.md` §4 + `storageProjects.test.ts`。**状态真的变了**：`createProject` → 回写 `project_id`/`kind`(缺省 `general`)/`created_at`/`created_by`，`getProject` 命中返回完整记录、`listProjects` 全量 / 按 `kind` / 按 `owner_user_id` / 组合过滤均正确；`FileStorage` 创建后 `close` 再开新实例项目仍在（落盘持久化）、旧库（无 `projects` 字段）打开不报错且 `listProjects` 空；`SqliteStorage` 同口径持久化；`IpcStorageBackend` 三方法参数/返回值透传。`FileStorage` 只读构造 / 写锁降级下 `createProject` 抛 `StorageLockedError`（绝不静默假成功），`reloadOnMtime` 镜像读操作可见写方新增项目。**反向断言**：空 / `   ` / `''` `project_id` 一律拒绝 `不能为空`；重复 `project_id` 抛 `项目已存在` 且原记录不被覆盖；只读实例 `createProject` 抛 `StorageLockedError` 且读仍可得写方数据；`getProject` 未知返回 `null`。**诚实降级**：`FileStorage.load()` 缺省 `{}` 兜底，绝不因旧库缺字段而抛损坏；写盘失败按 `touchOrRollback` 撤销内存改动（与 `putMemory` 同口径，由既有 `fileStorage.test.ts` 写盘失败套件钉住）。
> **C·变异验证**：**C1 代码级变异**——把 `InMemoryStorage.createProject` 的「`if (this.projects.has(project_id)) throw`」存在性拒绝注释掉 → 对应 **1 例红灯**（`expected promise … to reject with /项目已存在/`，实际 resolve）→ 原样还原 → 该套件 26/26 复绿；另本轮开发期即由测试逮住一处真实变异类缺陷：`FileStorage.load()` 的 `ENOENT` 早期返回漏写 `projects: {}` 导致新实例 `this.doc.projects` 为 `undefined`、`createProject` 调 `in` 运算符抛 TypeError，被 `storageProjects.test.ts` 立红 → 补 `projects: {}` 后全绿（即 C1 已在过程中实证）。**C2 输入/状态变异矩阵**：`project_id` 正常/空/纯空白/重复；`kind` 缺省/`shared`/`user`/`archive`；`owner_user_id` 有/无；`display_name` 有/无；`listProjects` 无过滤/`kind`/`owner`/组合；`FileStorage` 全新库/旧库(无 projects)/持久化重开/只读构造/写锁降级/`reloadOnMtime` 镜像；`SqliteStorage` 持久化重开；`IpcStorageBackend` 转发 —— 全部断言明确拒绝或如实返回，绝不静默成功。未做 C3（本提交含代码）。

| **D6-2 三池模型与作用域门禁（#23）** | `9c13c96` | `mcpAuth.ts`：`projectInScope` 从 `(scope[], projectId)` 升级为携带账户的 `(ScopeAccount, projectId)` 三池版，新增 `classifyProject`/`ProjectPool`/`ScopeAccount`（`is_admin?` 预留，D6-3 才置位）；三池规则 = `P-shared` 恒可见 / `P-archive` 仅 admin / `P-<user>` 仅 owner 或 admin / 其余 general 按 `scope_project_ids`（`'*'` 全放行）。六个工具编排（recall/list/get/write/manage/gc）签名 `scope?: string[]` → `account: McpAccount` 并统一下沉三池门禁；`runListProjectsTool` 升级为「注册表 + 隐式记忆」合并并应用可见性；新增 `ensureSharedProject`（启动自动建 `P-shared`，只读镜像静默跳过）；`main.ts` 桌面启动注入；TCP(8202)/HTTP(8204) 全部调用点切换。新增 `mcpThreePool.test.ts`（17 例），`mcpScope.test.ts` 纯函数段重写为三池矩阵；顺带修复 D6-1 遗留 `ipcStorage.test.ts` mock 不回显缺陷 | 见下方三栏 |

> **D6-2 口径（设计 A1+B1 / 子方案 §3.1/§4）**：三池判定走 `project_id` 命名约定（`classifyProject`：`P-shared`→shared / `P-archive`→archive / `P-<x>`→user（owner=`x`） / 其余→general），门禁点无需查注册表；注册表 `kind` 在 `list_projects` 合并处参与可见性。`projectInScope` 接受 `ScopeAccount`（`{user_id, is_admin?, scope_project_ids}`），`McpAccount` 结构兼容——`is_admin` 为可选预留，D6-3 才在引导令牌上置位，本提交内所有账户按 non-admin 处理（`DEFAULT_MCP_ACCOUNT` scope=`['*']` → general 全放行、user 池仅命中 owner）。general 池沿用批次26-B P1-10 的 `scope_project_ids` 列表语义；**三池规则优先于 scope 列表**（scoped 账户也恒可见 `P-shared`、恒不可见他人 `P-<user>` 与 `P-archive`）。已知边界：存量账本里以 `P-` 开头的历史项目将按 user 池门禁（owner=后缀），桌面默认账户在 D6-3 置 `is_admin=true` 后不受影响；非 admin 受限令牌访问此类项目会被拒——这是 D6 多用户隔离的**设计意图**而非回归。`list_projects` 合并口径 = 注册表项目（可能尚无记忆，`last_activity` 兜底 `created_at`）∪ 记忆反推隐式项目（按 general 兜底），记忆数累加、`last_activity` 取 Max、按最近活动倒序；空账本仍诚实空数组。`ensureSharedProject` 只在应用入口（`main.ts`）调用，MCP 传输层不自动建——保证传输层单测「空账本 → 0」诚实空态契约不破。
> **D6-2 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `mcpAuth.ts`（`projectInScope` 全部 8 个调用点）+ 六工具编排签名（`mcpRecall`/`mcpReadTools`/`mcpManageTools`/`mcpGcTools`）+ 两传输（`mcp.ts`/`mcpHttp.ts` 全部 13 处 `account.scope_project_ids` → `account`）+ `main.ts` 启动注入 + 5 个直调测试文件适配。全量 `vitest run --maxWorkers=1` **180 文件 / 2210 项全绿**（变异还原后复跑确认）；`npm run typecheck` 两工程 0 错；oxlint 全量 547 文件 **0 warnings / 0 errors**；`code:index -- --write` 刷新 **320 文件** + `code:index:check` 320 最新。既有行为钉住：`mcpScope.test.ts` HTTP 全链路（scoped 令牌 recall/write/list_projects 拒绝与放行）、`mcpReadTools` 34 例、`mcpManageTools` 27 例、`mcpGcTools` 16 例、`mcpSessionRecall` 115 例、`mcp`/`mcpHttp` 端到端、`mcpHttp.test.ts` 「空账本 list_projects → 0」诚实空态契约（传输层不 bootstrap 故不破）——均在全量中通过。提交卫生 = 精确 `git add`（fix 与 feat 两个提交分开，不含临时文件）。
> **B·效果验证**：AC→用例见子方案 §3.1/§4 + `mcpThreePool.test.ts` 17 例。**状态真的变了**：三池可见性矩阵 10 组断言（shared 恒可见含越界 scope / user 池 owner+admin 可见、他人拒绝 / archive 仅 admin / general scope 命中放行未命中拒绝）；`list_projects` 合并注册表（`createProject` 后无记忆也出现，`memories=0`）与隐式记忆项目、记忆数累加（2 条 → `memories=2`）、`last_activity` 取 Max（注册表时钟 vs 记忆 ts）；`ensureSharedProject` 建库后 `getProject('P-shared')` 返回 `kind:'shared'` 记录且幂等。**反向断言**：非 owner 非 admin 拒 `P-<user>`、非 admin 拒 `P-archive`、scoped 拒未命中 `P2`、裸 `P-` 不入 user 池、空账本 `total=0` 不造数据；scoped 用户 `list_projects` 恰好 = `P-shared` + `P1`，不含 `P2`。
> **C·变异验证**：**C1 两次代码级变异**——① `projectInScope` shared 分支 `return true` → `return isAdmin`（突破「P-shared 恒可见」）→ **3 例红灯**（纯函数 2 + `list_projects` 端到端 1）→ 原样还原；② user 池 `account.user_id === owner || isAdmin` → `isAdmin`（owner 失去访问权）→ **1 例红灯**（owner 用例）→ 原样还原。还原后三池+作用域套件 26/26 复绿、全量 180/2210 复跑全绿。**C2 输入/状态变异矩阵**：`classifyProject` 6 类输入（含裸 `P-` 边界）；三池 × 账户矩阵（admin/non-admin/owner/他人/scoped）10 组合；注册表有/无记忆、隐式项目、scoped 合并可见性、`ensureSharedProject` 首建/幂等 —— 全部断言明确放行或拒绝，绝不静默。未做 C3（本提交含代码）。

| **D6-3 is_admin 字段与门禁骨架（#24）** | `1de63f2` | `mcpAuth.ts`：`McpAccount` 增可选 `is_admin` 字段（仅显式 `true` 视为 admin，缺省/`false`/其它一律非 admin）；`DEFAULT_MCP_ACCOUNT`（mcp-token.txt 默认引导令牌 = 本机单一信任域属主）显式 `is_admin: true`；新增 `isAdmin(account)` 门禁骨架辅助（D6-5 `create_project`/`mint_token` 的唯一门禁判据）。其余工具与 l0vault/L0 授权会话账户零改动（缺省非 admin）。`mcpThreePool.test.ts` 补 D6-3 段（引导账户断言 + isAdmin 矩阵 4 例） | 见下方三栏 |

> **D6-3 口径**：`is_admin` 语义 = D6-2 三池的 admin 判据（可见 `P-archive` 与任意 `P-<user>`）+ D6-5 管理工具的唯一放行身份。**严格真值判定**：`is_admin === true`，不接受字符串 `'yes'`/`1` 等伪造真值（C1 变异实证）。引导令牌（`DEFAULT_MCP_ACCOUNT`，scope `['*']`）天然是管理员——本机单用户默认账户即账本属主，同时消解 D6-2 已知边界（存量 `P-` 开头历史项目对默认账户的可见性）。l0vault 的 L0 授权会话账户不设 `is_admin`（缺省非 admin），语义独立不受影响。测试侧：`BOB`/`SCOPED` 显式 `is_admin: false`，防继承引导身份导致三池矩阵失真。
> **D6-3 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `mcpAuth.ts` 两处（`McpAccount` 接口 + `DEFAULT_MCP_ACCOUNT`）+ `isAdmin` 新增 + `mcpThreePool.test.ts` 账户构造适配（BOB/SCOPED 显式非 admin）。全量 `vitest run --maxWorkers=1` **180 文件 / 2212 项全绿**；`npm run typecheck` 两工程 0 错；oxlint 全量 547 文件 **0 warnings / 0 errors**；`code:index -- --write` 刷新 320 文件。既有行为钉住：`mcpScope.test.ts`（SCOPED_ACCOUNT 继承 admin 但矩阵全为 general 项目，general 分支不读 admin 判据 → 期望值不变，全量通过印证）、D6-2 三池矩阵 10 组合、`l0vault.test.ts`、D6-1 注册表 26 例——均在全量中通过。
> **B·效果验证**：**状态真的变了**：`DEFAULT_MCP_ACCOUNT.is_admin === true`（引导令牌即管理员）且 `isAdmin` 放行；矩阵 4 例覆盖 `true`/缺省/`false`/伪造字符串 `'yes'`（严格判定下后三者均非 admin）。**反向断言**：缺省 `is_admin` 的账户（l0vault 授权会话形态）`isAdmin=false`；伪造 `'yes'` 被拒。
> **C·变异验证**：**C1 代码级变异**——`isAdmin` 的 `account.is_admin === true` 改为真值判断 `!!account.is_admin` → **1 例红灯**（`'yes' as unknown as boolean` 伪造身份被放行，`expected false to be true` 方向失败）→ 原样还原 → 19/19 复绿。**C2 矩阵**见 B 段 4 例。未做 C3（本提交含代码）。

| **D6-4 令牌代理 TokenStore + mint（#25）** | `d2649e3` | 新增 `tokenStore.ts`：`TokenRecord`（`token_hash`=sha256、`user_id`/`scope_project_ids`/`is_admin`/`label?`/`expires_at?`/`created_at`/`created_by`）+ `TokenStorePort`（`resolve`/`mint`/`list`）+ `InMemoryTokenStore`（测试）+ `FileTokenStore`（`mcp-tokens.json` 0600，mint 即写盘，缺库空库、损坏 fail-fast）+ `resolveAccountFor`（引导令牌→引导账户优先，库令牌按记录解析，未命中 null）；mint 生成 `mtk_<64hex>` 明文仅一次性回显、过期检查（≤now 拒签、解析时过期=不存在）、输入校验（user_id/scope/created_by 非空、expires_at 须未来）。接线：`mcp.ts`（`McpOptions.tokenStore` 注入、`SocketState.account`、鉴权点 `resolveAccountFor`、每 socket 会话账户贯穿全部工具 case）+ `mcpHttp.ts`（`McpHttpOptions.tokenStore`、401 点按库解析、`callTool`/`handleRpc` 收请求账户）；`main.ts` 装配 `FileTokenStore(userData/mcp-tokens.json)`（TCP/HTTP 共用实例）。新增 `tokenStore.test.ts` 12 例 | 见下方三栏 |

> **D6-4 口径（方案 A1 / 子方案 §3.2）**：令牌库只存 `sha256(明文)`（`token_hash`），明文只在 `mint` 返回值出现一次，绝不落盘/进日志（`list()` 可证）；文件 0600（Windows chmod 仅切只读位，尽力而为，诚实注释）。**解析语义**：`resolveAccountFor(candidate)`——与引导令牌常数时间相等 → 引导账户（`DEFAULT_MCP_ACCOUNT`，admin，`McpOptions.account` 可覆盖）；否则查库 → 命中返回库账户（scope/is_admin/user_id 按记录）；无库或未命中 → null（传输层 401/-32001）。**无库 = 现状行为不变**（仅引导令牌可用）。**库文件语义**：ENOENT → 空库（引导令牌兜底）；JSON/形状损坏 → 构造时抛错 fail-fast，绝不静默清空既有授权。**对子方案 §3.2 字段清单的一处必要补充**：`TokenRecord` 增 `user_id`——受限令牌代表某租户身份，`McpAccount` 解析与三池 `P-<user>` owner 判定必需；team/enterprise 沿用本机单一信任域默认。`mint_token` 的 **MCP 工具入口在 D6-5**（管理员门禁在编排层），本任务只落库能力与鉴权接线。会话账户粒度：TCP 每 socket 各自账户（`Session` 按解析账户建 agent），HTTP 每请求解析（共享 agent + `MemReq.user_id` 显式会话身份，与既有设计同构）。
> **D6-4 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `tokenStore.ts`（新）+ 两传输鉴权点（`mcp.ts` 鉴权/SocketState/Session/9 处工具 case、`mcpHttp.ts` 401/callTool/handleRpc/12 处引用）+ `main.ts` 装配 + `tokenEquals` 从 mcp.ts 移除（不再直用）。全量 `vitest run --maxWorkers=1` **180 文件 / 2224 项全绿**；`npm run typecheck` 两工程 0 错；oxlint 全量 549 文件 **0 warnings / 0 errors**；`code:index -- --write` 刷新 **321 文件**（+tokenStore.ts）。既有行为钉住：`mcp.test.ts` 54 例 + `mcpHttp.test.ts` 54 例（引导令牌全链路鉴权/工具/401 矩阵）、`mcpScope.test.ts`（scoped 令牌 HTTP 全链路）在全量通过——无库注入时两传输行为与 D6-2 基线完全一致。开发期逮住并修正一处自建测试的时序脆弱（30ms 真实等待改为 `resolve(token, now?)` 注入时钟，无 sleep 稳定）；另整目录偶现一次 `fileStorage.test.ts` reloadOnMtime 红灯经单跑 37/37 与全量复跑判定为 mtime 粒度 flaky（非本任务改动面，D6-2/D6-3 期间同测试多次全绿）。提交卫生 = 精确 `git add`。
> **B·效果验证**：AC→用例见子方案 §3.2 + `tokenStore.test.ts` 12 例。**状态真的变了**：mint → 明文 `mtk_` 前缀 ≥32 字符、库中仅 `token_hash`（`record.token_hash !== token`、`list()` JSON 不含明文）；resolve 命中返回 `user_id/scope/is_admin` 与签发一致的账户；`FileTokenStore` mint 后重开新实例 resolve 仍命中（落盘持久化）、文件存在。**反向断言**：未知/空/未携带令牌 → null；过期令牌（注入时钟到点）→ null 等同不存在；`expires_at ≤ now` 拒签；空 `user_id`/空 scope/空 `created_by` 明确拒绝；损坏库（非 JSON / 形状不符）构造即抛 `令牌库损坏`；无库时未知令牌仍 null（现状不变）；引导令牌在有库/无库两态下均返回 admin 引导账户。
> **C·变异验证**：**C1 代码级变异**——删去 `resolveRecord` 的过期检查（过期令牌仍放行）→ **1 例红灯**（注入时钟到点后 `expected … to be null` 实得账户）→ 原样还原 → 12/12 复绿。**C2 输入/状态矩阵**：命中/未命中/过期/空令牌；admin/非 admin/scope 组合；持久化重开；缺库/损坏（两种形态）；引导令牌×有库/无库×未知令牌 6 组合；多令牌互不串号 —— 全部明确拒绝或如实解析，绝不静默放行。未做 C3（本提交含代码）。

| **D6-5 create_project + mint_token 两工具（#26）** | `be4b29c` | 新增 `mcpProjectTools.ts`：`runCreateProjectTool`（admin 门禁 + 三池命名规则校验 + 重名前置拒绝 → `storage.createProject`）与 `runMintTokenTool`（admin 门禁 + 参数校验 → `store.mint`，明文一次性回显 + note 告知不可找回）；`mcpSchema.ts` `MCP_TOOLS` 增两工具（**tools/list 10→12**）+ `MCP_INSTRUCTIONS` 增第 9 条（管理员专属、非 admin 如实转告、明文令牌一次性转交不入库不入日志）；TCP(8202)/HTTP(8204) 各增两 case 复用共用编排；新增 `mcpProjectTools.test.ts` 11 例 + `mcpHttp.test.ts` D6-5 端到端 3 例（含 mint 后新令牌回连验证 scope 生效）；3 处既有 tools/list 数量断言 10→12 | 见下方三栏 |

> **D6-5 口径（子方案 §3.3 + §4 D6-5）**：**tools/list 数量勘误**——子方案表格写「11 工具」（§3.3 只计 create_project），实际 mint_token 并入后为 **12**，以代码与断言为准。**命名规则与 D6-2 命名约定对齐**（对子方案 §3.3「其余 P-<slug>」的一处修正）：kind=shared 固定 `P-shared`、kind=archive 固定 `P-archive`、kind=user 必须 `P-<owner_user_id>`（owner 缺省=调用者）、**kind=general 禁止 `P-` 前缀**——`P-<x>` 会被 `projectInScope` 判为 user 池（owner=x），受管 general 若允许该命名即与三池门禁自相矛盾；general 改用小写 slug（`^[a-z0-9][a-z0-9_-]{0,63}$`）。重名走 `getProject` 前置拒绝（-32602），不靠底层异常冒泡成 -32000。`mint_token`：`is_admin=true` 令牌只能由 admin 签发（编排门禁天然保证）；明文 `mtk_<64hex>` 仅在结果出现一次，库中仅 sha256；未装配 tokenStore 明确报错。指令第 9 条把「被拒如实转告、明文不入库不入日志」写进 Agent 行为约束。非 admin 令牌的 `create_project`/`mint_token` 一律 `-32602` 明确拒绝、零副作用。
> **D6-5 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `mcpProjectTools.ts`（新）+ `mcpSchema.ts`（tools 12 + instructions 第 9 条）+ 两传输 case（TCP/HTTP）+ 3 处既有 tools/list 数量断言（`mcp.test.ts` ×2、`mcpHttp.test.ts` ×1，10→12）。全量 `vitest run --maxWorkers=1` **180 文件 / 2235 项全绿**；`npm run typecheck` 两工程 0 错；oxlint 全量 551 文件 **0 warnings / 0 errors**；`code:index -- --write` 刷新 **322 文件**（+mcpProjectTools.ts）。既有行为钉住：既有 10 工具 schema/指令断言逐条保留（gc_report required/properties、recall/write required、instructions 点名会话视图）在全量通过。提交卫生 = 精确 `git add`。
> **B·效果验证**：AC→用例见子方案 §3.3 + `mcpProjectTools.test.ts` 11 例 + HTTP 端到端 3 例。**状态真的变了**：admin `create_project` → 注册表真落 `app1/httpapp`（kind/created_by/display_name 齐）且 `list_projects` 立即可见；admin `mint_token` → 明文返回一次、库中仅哈希、`resolve(明文)` 得到签发账户（scope/is_admin 一致）；端到端 mint 的 carol 令牌回连后 `list_projects` 恰好只见 scope 内 `httpapp`（不含 `otherproj`）、scope 外 write 被拒、scope 内 write 落库。**反向断言**：非 admin 两工具一律 `-32602`「仅管理员」且零副作用（`bobproj` 不落库、tokenStore 空）；重名/非法 kind/user 池 owner 不匹配/general 带 P- 前缀/非 slug 命名/空 scope/过期 expires_at/伪造 is_admin 均明确拒绝；未装配 tokenStore 报「未装配令牌库」。
> **C·变异验证**：**C1 代码级变异**——`runCreateProjectTool` 的 admin 门禁 `!isAdmin(account)` 改为恒放行 → **3 例红灯**（单元「非 admin 拒绝」+「admin 创建」（共享 storage 被 NON_ADMIN 用例污染连锁）+ HTTP 端到端「非 admin 拒绝且不落库」）→ 原样还原 → 三套件 119/119 复绿。**C2 输入/状态矩阵**：命名规则 8 组合（shared/archive 固定名、user 显式/缺省 owner、general slug/带 P- 前缀/非 slug、非法 kind）、重名、mint 的 user_id/scope/is_admin/expires/label 各非法形态、未装配 store、mint 后回连 scope 内外读写 —— 全部明确拒绝或如实放行，绝不静默。未做 C3（本提交含代码）。

| **D6-6 活文档同步（#27）** | 本次提交 | 同步批次46-D6 已落地能力到活文档：`记忆库工具能力清单.md`（§2.1 `list_projects` 补三池合并口径；§2.3 `create_project` 🔲→✅（D6-5 管理员专属）+ 新增 `mint_token` 行；Agent 面合计改「读7/写2/管4=13、tools/list 12 条目」；§4 令牌代理「不在 MCP 内实现」更正为 D6-4 内核级落地；§5 不变式 2 补三池语义；净新增清单标记 D6 全齐）；`需求规格书.md` §19.5（`list_projects` 行补三池口径；表格增 `create_project`/`mint_token` 两行；`gc_report` 行「仍 10 工具」附 D6-5 勘误注）；`MCP运维与多Agent写入规范.md`（§0.1 校正表 #3、§1.1 单令牌缺口、跨机认证表三处补「批次46-D6 已落地」并保留历史校验记录）；`AGENTS.md`（§1.1 工具数 10→12 + 管理工具口径；P1-10 ⑤ 段补三池门禁与令牌库，残留风险收窄）；`code-map.md` 回填 D6-1~D6-5 真实短哈希并追加本行。零源码改动 | 见下方三栏 |

> **D6-6 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4，纯文档任务用 C3 反向核对）**：
> **A·影响面回归**：影响面 = 5 份文档（`记忆库工具能力清单.md` / `需求规格书.md` / `MCP运维与多Agent写入规范.md` / `AGENTS.md` / `code-map.md`），**零源码改动**；`git status` 仅这 5 个文档文件；`npm run code:index:check` 仍 **322 文件最新**（无源码变化，索引无需刷新）；typecheck/oxlint 不适用（无 `.ts` 改动）。
> **B·效果验证（grep 核验）**：`create_project`/`mint_token` 在清单与规格书中均为「✅ 已落地（D6-5，管理员专属）」；`tools/list` 当前口径全部为 **12**（唯一残留的「仍 10 工具」是规格书 `gc_report` 行内的 46-4 历史口径引用，同行已附「〔批次46-D6-5 勘误：自 D6-5 起为 12 工具〕」，属可追溯记录不误导现状）；「令牌代理**不在 MCP 内实现**」旧断言 grep **0 命中**（已更正为 D6-4 内核级落地）；运维规范三处「尚未落地/属 D6 须先补」均补「批次46-D6 已落地」并保留历史校验记录；AGENTS.md P1-10 ⑤ 残留风险由「单令牌拿到即全库」收窄为「三池已按身份隔离，跨租户彻底收紧仍需租户归一」。代码侧事实复核：`tools/list` 12 条目、`mcpProjectTools.ts` admin 门禁、`tokenStore.ts` 仅存哈希——由 D6-2~D6-5 共 2235 项全量测试钉住，本任务不谎称未改。
> **C·变异验证（C3 反向核对）**：① 临时把清单 `create_project` 行改回「🔲 净新增（D23 本期不开）」→ 与已落地的 `mcpProjectTools.test.ts`/HTTP 端到端 3 例（admin 成功/非 admin 拒绝）直接矛盾，文档回退即失真；② 临时在清单 §4 写回「不在 MCP 内实现」→ 与 `tokenStore.ts` + `mint_token` 工具 + `mcp-tokens.json` 0600 已落地的事实矛盾。两处检出后均原样还原。提交卫生 = 精确 `git add` 5 个文档文件，不含临时文件。

| **45-A1 单一租户真源：tenant.json + 三写者对齐（#28）** | `53b024c` | 新增 `shared/tenantDefaults.ts`（规范缺省三元组 `DEFAULT_TENANT` = `u1/t1/e1` + `normalizeTenantTriple` 校验）与 `electron/tenantSource.ts`（`loadOrCreateTenant(dataRoot)`：数据根级 `tenant.json` 0600，首建写缺省、复用原样返回、损坏 **fail-fast 抛错阻断启动**）；`main.ts`：bootstrap 装配 `tenantTriple` 并双写 `bootstrap:tenant-source` 日志，采集器（L2738）/webhook（L2631）两处硬编码 `{u1,t1,e1}` 改读真源，TCP/HTTP MCP 引导账户改为 `{...tenantTriple, is_admin:true, scope_project_ids:['*']}`；`kernel.ts`：浏览器降级不再现造 `u_<ulid>/team_local/ent_local`，改用 `DEFAULT_TENANT`（登录 `bindTenant`/桌面壳 `syncTenantFromHost` 覆盖路径不动），`resetKernelForTests` 补 `tenantCache` 重置。新增 `tenantSource.test.ts` 7 例 + `kernelTenant.test.ts` 降级用例 1 例 | 见下方三栏 |

> **45-A1 口径（ROADMAP 批次45 §一 45-A1）**：三个写者（页面 kernel / 采集器·webhook / MCP 引导账户）共用同一真源——主进程裁决 `userData/tenant.json`，渲染层缺省值直接引用同一常量 `DEFAULT_TENANT`，杜绝「页面造一个、采集器写一个」的账本租户混住。缺省值与存量账本硬编码一致（u1/t1/e1，测试锁定不许漂移）→ 45-A2 存量归一迁移近零。损坏语义与 `mcp-tokens.json` 同口径：非 JSON / 三字段任一缺失或非字符串 → fail-fast 抛错，**绝不静默重造身份**（身份是账本归属的根）；`schema: tenant/1` 自述版本随首建写入，读取对未知 schema 宽容（只校验三元组字段）。MCP 引导账户三元组来自真源（缺省 u1/t1/e1 行为等价），`is_admin:true`（D6-3 本机属主口径不变）、scope `['*']`（45-A3 收紧前现状不变）。浏览器降级值仍持久化到 `mam.tenant.v1`（跨页面/跨重启稳定），登录/桌面壳真值覆盖链路不变；`team_local/ent_local` 字样自此从代码库清零。已知边界：`home` server 会话三元组（`enterprise_id:'local'`）与 tenant.json 是两个域——45-A1 只收敛**账本写者**，登录会话归一留给 45-A2/云端同步拍板。
> **45-A1 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `shared/tenantDefaults.ts`（新）+ `electron/tenantSource.ts`（新）+ `main.ts`（import + bootstrap 装配 + 两写者 + MCP 引导账户注入）+ `web/kernel.ts`（getTenant 降级 + resetKernelForTests + 文件头注释）+ 新增/适配 2 测试文件。全量 `vitest run --maxWorkers=1` **183 文件 / 2243 项全绿**；`npm run typecheck` 两工程 0 错；oxlint 全量 554 文件 **0 warnings / 0 errors**；`code:index -- --write` 刷新 **324 文件** + `check` 通过。既有行为钉住：`kernelTenant.test.ts` 原有 4 例（syncTenantFromHost 覆盖/降级/失败不动）、20+ 页面测试（resetKernelForTests 语义加强后全量通过）、`webhookServer.test.ts`、`dataRoot.test.ts`——均在全量中通过。开发期逮住一处测试辅助缺陷：`resetKernelForTests` 未重置 `tenantCache`，跨用例缓存泄漏使降级持久化断言拿到被 clear 的 localStorage → 补重置后复绿（同 D6-2「C1 过程中实证」口径）。
> **B·效果验证**：AC→用例见 ROADMAP 45-A1 + `tenantSource.test.ts` 7 例 + `kernelTenant.test.ts` 降级 1 例。**状态真的变了**：首建 → 文件落盘（含 `schema` 字段，POSIX 断言 0600）且返回缺省三元组；复用 → 已存在合法文件原样返回不改写（写入 `u_carol/t_x/e_x` 重启后仍返回）；降级 → `getTenant()` 等于 `DEFAULT_TENANT` 且持久化到 localStorage。**反向断言**：非 JSON / 缺字段 / 空字符串三种损坏形态均抛 `租户真源损坏` 不静默回落；`normalizeTenantTriple` 对非对象/数字字段拒绝、对多余字段（schema）宽容；缺省三元组与存量账本一致被测试锁定（漂移即红）。
> **C·变异验证**：**C1 两次代码级变异**——① kernel 降级改回现造 `u_<ulid>/team_local/ent_local` → **1 例红灯**（降级用例 expected u1/t1/e1 实得 ulid 身份）→ 原样还原；② tenantSource 字段损坏分支改为静默回落 `DEFAULT_TENANT` → **2 例红灯**（缺字段/空字符串均未抛错）→ 原样还原。还原后两套件 12/12 复绿、全量 183/2243 复跑全绿。**C2 输入/状态矩阵**：首建/复用/三形态损坏/空字段/多字段宽容；kernel 降级恒等 + 持久化 + sync 覆盖 —— 全部明确断言，绝不静默。未做 C3（本提交含代码）。

| **45-A2 存量账本租户归一（#29）** | `ee1c967` | 新增 `core/memagent/tenantNormalize.ts`：`scanRowsForTenantNormalize`（只读预览：mismatched/by_field/by_user/sample）+ `normalizeTenantFields`（把历史行 `team_id/enterprise_id` 重盖成 tenant.json 规范值，**user_id 与其余字段原样保留**；强制 `backup_confirmed` 备份闸门；逐行 `memory_op` op='tenant_normalize' 只记归属字段新旧值 + 整轮 `security_change` 汇总；幂等——已规范零写盘）；`main.ts` bootstrap 在 41-A 审计迁移块之后插入存量归一段：mismatched>0 且只读镜像 → deferred 留痕；否则 `backupBeforeKernelChange('tenant-normalize')` 备份失败即本次不迁（41-A 口径），成功则迁移并双写 `bootstrap:tenant-normalized`/`ledger:tenant-normalized` 日志；`tenantTriple` 装配上移至该块之前（A1/A2 共用真源）。新增 `tenantNormalize.test.ts` 6 例 | 见下方三栏 |

> **45-A2 口径（ROADMAP 批次45 §一 45-A2）**：归一目标 = 主进程 `tenant.json` 真源（bootstrap 现读现用，不是硬编码）；**user_id 保留原值**——混住行里的 `u_<ulid>`/`u1` 都是真实历史身份，归一只收敛「这笔账属于哪个团队/企业」，不伪造「是谁写的」。墓碑行不归一（保留原样诚实计数）；pinned/locked 照样归一（只改归属字段不碰内容）但单列计数。判定 = `m.team_id ?? '' !== target.team_id || m.enterprise_id ?? '' !== target.enterprise_id`（缺失字段视同 mismatch，归一到规范值）。触发时机 = bootstrap 自动（每启必扫，mismatched=0 时只留 `tenant-normalize-clean` 一条日志，**幂等不写盘**）——与 ROADMAP 参照的批次41-A 审计迁移同模式，无 UI 依赖、无逐字口令（本模块不删行、不改正文、不动 version/updated_at/层级，与 REJUDGE/RESET/REBUILD 不同类）。审计行级 detail 只含字符串归属字段新旧值 + `user_id_kept`，正文一个字不进账本。
> **45-A2 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `tenantNormalize.ts`（新）+ `main.ts`（import + A1 装配块上移 + bootstrap 归一段）+ 新增 `tenantNormalize.test.ts`。全量 `vitest run --maxWorkers=1` **184 文件 / 2249 项全绿**；`npm run typecheck` 两工程 0 错；oxlint 全量 556 文件 **0 warnings / 0 errors**；`code:index -- --write` 刷新 **325 文件** + `check` 通过。既有行为钉住：D6 系列全部 MCP/令牌测试、`fieldBackfill.test.ts`（同模式模板）、`fileStorage`/`storage` 套件（putMemory/listMemories 语义）——均在全量中通过。开发期修正三处自建测试夹具笔误（「已规范」行忘覆盖缺省 `ent_local` → 预览/执行/审计 3 例错算）、一处 TS 字面量拓宽（`ok` 常量漏 `as const` → `backup_confirmed: true` 拓宽为 boolean）、一处 main.ts 声明顺序（A1 装配块上移至 A2 使用点之前）。
> **B·效果验证**：AC→用例见 ROADMAP 45-A2 + `tenantNormalize.test.ts` 6 例。**状态真的变了**：混住行（`team_local/ent_local`）归一后 `team_id='t1'`/`enterprise_id='e1'` 且 `user_id='u_legacy'` 保留、version/pinned/created_at/content 一字不动；逐行审计含新旧值与 `user_id_kept`，汇总审计含 target/by_field/by_user/sample_ids；预览零写盘零审计（JSON 快照对比）。**反向断言**：墓碑行原样保留；缺管理员/缺备份确认/空目标三类拒绝且零写盘零审计；二次运行 mismatched=0 零写盘（幂等）；行审计不含正文。
> **C·变异验证**：**C1 代码级变异**——`normalizeTenantFields` 写入行去掉 `enterprise_id` 归一（只盖 team_id）→ **3 例红灯**（执行断言 enterprise 未变 / 幂等二次跑仍 mismatched / 受保护行 enterprise 未归一）→ 原样还原 → 6/6 复绿、全量 2249 复跑全绿。**C2 输入/状态矩阵**：mismatch 三形态（双差/单差 team/单差 ent）+ 已规范 + 墓碑 + protected + 多 user 分布；拒绝矩阵 3 类；幂等重跑；审计成对与脱敏 —— 全部明确断言，绝不静默。未做 C3（本提交含代码）。

| **45-B1 成员/API 密钥域模型 + 真实空表（#30）** | `67e9d0e` | 新增 `core/memagent/memberStore.ts`：内核 `MemberRecord`（`member_id`/`name`/`role` admin\|member/租户三元组/`status` active\|suspended）与 `ApiKeyRecord`（`key_id`/`owner_member_id`/**`secret_hash`=sha256 绝不留明文**/`scope_project_ids`/`created_at`/`revoked_at`+`revoked_by`）+ `MemberStorePort`（`createMember` 显式主键重复拒绝 / `listMembers` 按 role+status 过滤 / `mintApiKey` 明文 `apk_<64hex>` 一次性回显 + owner 必须存在且 active / `revokeApiKey` 幂等 / `resolveSecret` 常数时间比较 + 已吊销=null）；`InMemoryMemberStore`（测试）+ `FileMemberStore`（`userData/members.json` 0600，**构造时缺文件即落一份真实空表** `{members:[],api_keys:[]}`，create/mint/revoke 即写盘，损坏 fail-fast 与 mcp-tokens.json 同口径）；`main.ts` bootstrap 装配 + `bootstrap:member-store-ready` 双写日志。新增 `memberStore.test.ts` 10 例 | 见下方三栏 |

> **45-B1 口径（ROADMAP 批次45 §二 45-B1）**：独立 `MemberStorePort`（**不扩 `StorageBackend`**）——六个后端实现各加 7 方法的改动面不成比例，且成员/密钥是身份域数据不是记忆数据，D6-4 `TokenStorePort` 文件库先例完全适用。「真实空表」的落地方式 = `FileMemberStore` 构造时缺文件即写 `{schema:'members/1', members:[], api_keys:[]}`（0600）——§9 欠账的表从第一天起真实存在、可审计，不是 UI 假象，也不展示演示行。密钥红线与 D6-4 令牌完全一致：只存 sha256、明文一次性回显、不进日志/审计/URL；吊销 = `resolveSecret` 返回 null（不泄露「曾存在」）；已停用（suspended）成员拒签新密钥。B1 只落域模型与存储端口——**调用入口刻意不建**：成员登记的授权口径（谁能建谁）与 home 账号绑定是 45-B2，密钥进 MCP 门是 45-B3，main.ts 仅装配空表并 `void memberStore` 显式标注无消费方。与既有体系的关系：`role` admin|member 对应 home 侧 `AccountRecord` 角色（B2 映射）；`scope_project_ids` 复用 D6-2 三池口径（B3 进 `McpAccount`）。
> **45-B1 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `memberStore.ts`（新）+ `main.ts`（import + bootstrap 装配 + `void` 标注）+ 新增 `memberStore.test.ts`。全量 `vitest run --maxWorkers=1` **185 文件 / 2259 项全绿**；`npm run typecheck` 两工程 0 错（开发期逮住一处 `memberStore` 未使用 TS6133 → `void` 显式标注 + 诚实注释）；oxlint 全量 558 文件 **0 warnings / 0 errors**；`code:index -- --write` 刷新 **326 文件** + `check` 通过。既有行为钉住：D6 系列 tokenStore/mcp 全套件（同构文件库口径互证）——均在全量中通过。
> **B·效果验证**：AC→用例见 ROADMAP 45-B1 + `memberStore.test.ts` 10 例。**状态真的变了**：`FileMemberStore` 构造即落真实空表文件（内容精确断言 `{schema,members:[],api_keys:[]}`，POSIX 0600）；create+mint 后重开新实例成员与密钥哈希都在、`resolveSecret(明文)` 命中且**文件不含明文**。**反向断言**：重复 member_id / role 与 status 非法 / 六个必填字段空字符串 → 全部显式拒绝零副作用；owner 不存在 / 已停用 / scope 空 → 拒签；未知与空明文 → null；吊销后 resolve → null 且重吊不重盖时间、listApiKeys 缺省滤掉已吊销；非 JSON 与形状不符两种损坏 → 构造抛「成员库损坏」且损坏文件原样保留。
> **C·变异验证**：**C1 两次代码级变异**——① `resolveSecret` 删掉已吊销检查（吊销密钥仍可解析）→ **1 例红灯**（吊销后 `expected null` 实得记录）；② 停用成员签发校验改为跳过 → **1 例红灯**（suspended owner 拒签用例）→ 均原样还原 → 10/10 复绿、全量 2259 复跑全绿。**C2 输入/状态矩阵**：成员登记校验 7 形态 + 重复主键；role/status 过滤组合；mint 的 owner 三态（存在 active/不存在/suspended）+ scope/created_by 非法；吊销幂等与可见性过滤；文件库三态（缺文件建空表/合法重开/两种损坏）—— 全部明确断言，绝不静默。未做 C3（本提交含代码）。

| **45-A3 MCP 作用域收紧："*" 仅属本机属主引导账户（#31）** | `4bf0d35` | `mcpAuth.ts`：新增 `scopeHasWildcard(scope)` 共用判定（mint 编排/库层/解析层三处共用，防口径分家）；`mcpProjectTools.ts` `runMintTokenTool`：`scope_project_ids` 含 `'*'` 且目标令牌非 admin → `-32602` 拒签（admin 给 admin 令牌签 `'*'` 仍放行 = 本机属主委托）；`tokenStore.ts`：`assertMintInput` 库层同样拒签非 admin `'*'`（双保险）+ `resolveRecord` 对存量/被篡改的「非 admin 持 `'*'`」记录 **fail-closed**（解析即 null，等同不存在、记录保留可审计）；`DEFAULT_MCP_ACCOUNT`（`['*']` + `is_admin:true`）不变——本机单租户拍板口径下它是 `'*'` 的**唯一合法持有者**。测试 +6 例（tokenStore 2 / mcpProjectTools 2 / mcpThreePool 不变式补断言 / 既有 mcpHttp bob-mint-'*' 用例天然命中 admin 门禁先行）；活文档同步 AGENTS.md P1-10 ⑤ / 能力清单 mint_token 口径 / 需求规格书 mint_token 行 | 见下方三栏 |

> **45-A3 口径（ROADMAP 批次45 §一 45-A3，拍板 = 本机单租户先行）**：ROADMAP 的 A3 有两条路径——「41-J/42 云端同步（多机）」或「本机单租户口径（单机）」；本提交按**单机口径**落地：`'*'` 全放行语义保留，但**唯一持有者收敛为本机属主引导账户**（`DEFAULT_MCP_ACCOUNT` 与 main.ts 注入真源三元组的引导账户，均 `is_admin=true`）。非 admin 受限令牌必须在签发时显式列出可见项目（三池可见性仍在其上生效）——堵住「单机默认 `['*']` 经 mint 泄漏成任意令牌全放行」的口子。**前置已由 45-A 满足**：A1 三写者同源 + A2 存量 team/enterprise 归一后，账本里不存在按 team 硬过滤会打穿 §1.1 召回的混住行；单机模式下「按 team/enterprise 硬过滤」由构造达成（全账本同一规范三元组），无需行级过滤——多机场景留给 42 云端同步拍板（AGENTS P1-10 ⑤ 已如实更新）。防御纵深三层：工具层 `-32602`（HTTP/TCP 同源编排）→ 库层 mint 拒签 → 解析层 fail-closed（不信任绕过前两层落盘的记录）。
> **45-A3 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `mcpAuth.ts`（新增导出）+ `mcpProjectTools.ts`（mint 编排一道闸）+ `tokenStore.ts`（mint 拒签 + resolve fail-closed）+ 3 个测试文件（新增 4 例 + 1 处不变式补断言）+ 3 份活文档。全量 `vitest run --maxWorkers=1` **185 文件 / 2263 项全绿**；`npm run typecheck` 两工程 0 错；oxlint 558 文件 **0 warnings / 0 errors**；`code:index:check` 326 文件无新文件无需刷新。既有行为钉住：D6 系列全部 MCP/令牌/三池套件（含 mcpHttp 端到端「bob 持 `'*'` 调 mint_token → 仅管理员」——admin 门禁先行，A3 闸在其后不冲突）、D6-4 既有 `is_admin:true` 签 `'*'` 用例——均在全量中通过。过程纪律：一次全量与 C1 变异窗口重叠出现 1 例红灯（fail-closed 检查被临时移除所致），还原后重跑全量确认，该次结果作废不计。
> **B·效果验证**：AC→用例见 ROADMAP 45-A3 + 新增用例。**状态真的变了**：admin 给非 admin 签 `'*'`（含 `['*','P1']` 混合数组）→ `-32602` 且库零副作用；admin 给 admin 签 `'*'` → 放行且 resolve 生效；手工构造的存量违规记录（模拟文件被篡改/旧版遗留）→ `resolve` 返回 null 但 `list()` 仍可见（可审计不清除）。**反向断言**：`DEFAULT_MCP_ACCOUNT.scope_project_ids === ['*']` + `is_admin===true` 不变式被测试锁定；库层拒签错误信息含「45-A3」可溯源；fail-closed 不泄露「曾存在」。
> **C·变异验证**：**C1 两次代码级变异**——① `resolveRecord` 删 fail-closed 检查 → **1 例红灯**（存量违规记录被放行）；② `runMintTokenTool` 删 `'*'` 闸 → **1 例红灯**（期望 `-32602` 的 McpToolError 实得库层普通 Error）→ 均原样还原 → 43/43 复绿、全量 2263 重跑全绿。**C2 输入/状态矩阵**：`'*'` 单独/混合数组/is_admin 三态 × 工具层与库层两闸；存量记录 fail-closed vs 合法记录解析；admin 委托放行 —— 全部明确断言，绝不静默。未做 C3（本提交含代码，活文档 3 处同步随提交、grep 可核对）。

| **45-B2 home 账号 ↔ 内核 Member 打通（#32）** | `a1bb788` | 新增 `auth/memberSync.ts`：`syncMembersFromHome(store, views)` **单向 upsert**（home 账号视图 → 内核成员库：新账号登记 `member_id=user_id=账号名`、角色/团队/企业变更经 `updateMember` 跟随、两边一致零写盘；**不删除**内核侧 home 没有的成员；**status 不参与同步**——suspended 是内核侧保留状态，同步绝不重置为 active；幂等可重跑）+ `syncMembersFromHomeNow`（直读 loginService 当前快照）；`memberStore.ts` 增 `updateMember`（`member_id`/`user_id` 身份锚点**不可变**，patch 校验，未知 → null；InMemory + File 双实现，File 即写盘）；`home/server.ts`：`ServerOptions.memberStore`（缺省未装配 = 内核空表诚实空态）+ 两个同步点——`persistAccounts()` 汇聚点（注册/角色/团队/密码落盘全部经过它）+ 启动首帧对账（快照导入的存量账号兜底，幂等）；`main.ts`：memberStore 装配上移至 home server 创建之前并注入。测试：`auth/__tests__/memberSync.test.ts` 5 例 + `home/__tests__/memberSync.test.ts` 集成 2 例（HTTP 全链路：启动对账 / register 验证码流程 / accounts/update 角色变更跟随） | 见下方三栏 |

> **45-B2 口径（ROADMAP 批次45 §二 45-B2）**：home 账号域（`loginService` 的 AccountView）是账号身份**真源**，内核 memberStore 是「这是个 member」的域——同步是**单向 home → kernel**，内核绝不反写 home。**身份映射**：`member_id = user_id = home 账号名`（登录会话身份即账号名，与 45-A1 `bindTenant` 链路一致）；`role` 直接映射（home `admin|member` → 内核 `Member.role`）；`team_id/enterprise_id` 取 home 分配值（注意：home 会话三元组与账本规范三元组是**两个域**——45-A1 已知边界，成员表记录的是 home 身份元数据，账本行归属仍由 45-A1/A2 管辖，两者在 42 云端同步拍板时对齐）。**不变量**：`member_id`/`user_id` 不可变；`status` 只由内核侧管理（home 无停用概念）；密码哈希与一切凭据材料**绝不进成员库**（loginService 的域不越界）。**零改动面控制**：loginService 保持零依赖纯内核不动，同步逻辑独立成模块；未注入 memberStore 的 home server（既有测试/其它入口）行为完全不变。`updateMember` 是 45-B1 端口的一次必要扩展（角色变更传播需要它），校验与不可变锚点口径在端口层强制。
> **45-B2 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `memberStore.ts`（+updateMember 双实现）+ `auth/memberSync.ts`（新）+ `home/server.ts`（options + 两同步点）+ `main.ts`（装配上移 + 注入）+ 2 个新测试文件。全量 `vitest run --maxWorkers=1` **187 文件 / 2270 项全绿**；`npm run typecheck` 两工程 0 错（开发期逮住 2 处：测试误从 memberSync 导入未 re-export 的 `AccountView` 类型 / 未使用辅助函数——改从 loginService 导入并删除死代码）；oxlint 561 文件 **0 warnings / 0 errors**（逮住 1 处测试内无谓对象展开）；`code:index` 刷新 **327 文件**。既有行为钉住：home 全套端点测试（未注入 memberStore 路径零行为变化）、memberStore 10 例（B1 契约不破）、D6/45-A 全系列——均在全量中通过。
> **B·效果验证**：AC→用例见 ROADMAP 45-B2 + 7 例。**状态真的变了**：server 集成（HTTP 全链路）启动首帧对账把播种 admin + 存量 carol 登记进内核库；`POST /api/register`（验证码流程走通）后 `personal-<账号>` 团队成员即时出现在成员库；`/api/accounts/update` 角色变更（admin 专属门禁后）内核 `Member.role` 跟随为 admin。**反向断言**：幂等重跑 created=updated=0；内核侧手工成员不被删除；suspended 不被同步重置（含角色变更触发更新的场景）；文件库重开数据一致且不含 'password' 字样；`user_id`/`created_at` 不被更新覆盖。
> **C·变异验证**：**C1 代码级变异**——`syncMembersFromHome` 删掉 `updateMember` 调用（变更不跟随，只虚增计数）→ **4 例红灯**（单元角色/团队跟随 + status 场景 + 混合计数 + server 集成角色变更）→ 原样还原 → 7/7 复绿、全量 2270（变异前有效全量）复跑确认。**C2 输入/状态矩阵**：创建/更新/unchanged 三态计数；role/team/enterprise 逐字段变更；suspended × unchanged 与 × 更新两场景；内核侧多余成员存活；文件库持久化与无密码材料 —— 全部明确断言，绝不静默。未做 C3（本提交含代码）。

| **45-B3 API 密钥进 MCP 门（#33）** | `4cd0dce` | `memberStore.ts`：`mintApiKey` 增 **45-A3 收紧口径延伸**（member 角色成员拒签含 `'*'` 的密钥，admin 角色放行=本机属主委托）+ 新增 `resolveApiKeyAccount(store, candidate, now?)`（鉴权链第三环解析：未命中/已吊销 → null；owner 停用 → **立即断其全部密钥**；owner 非 admin 而存量密钥持 `'*'` → fail-closed；命中 → McpAccount = owner 成员租户三元组 + 密钥 scope + `is_admin = owner.role==='admin'`）；`tokenStore.ts` `resolveAccountFor` 升级**三环**：引导令牌 → mtk_ 受限令牌库 → apk_ 成员 API 密钥（前环命中即返回，未装配环跳过）；`mcp.ts`/`mcpHttp.ts`：`McpOptions.memberStore` 注入鉴权点（缺省未装配 = 仅引导/令牌库可用，现状不变）；`home/server.ts` 新增 **admin 专属管理端点** `GET /api/keys`（只含元数据视图，secret_hash 不外泄）/ `POST /api/keys/mint`（明文一次性回显、审计 `key_mint` 不含明文）/ `POST /api/keys/revoke`（审计 `key_revoke`）；`types/home.ts` LoginAudit action 枚举扩两值；`main.ts` memberStore 注入两 MCP 传输。测试 +10 例（memberStore 3 / tokenStore 2 / home 端点集成 2 + 前批 B2 3） | 见下方三栏 |

> **45-B3 口径（ROADMAP 批次45 §二 45-B3）**：单一机器级 MCP 令牌升级为「member 的 API key」——每个 key 携带自己的 `scope_project_ids`（复用 45-A 规范租户 + 45-A3 收紧口径），`McpAccount` 由 key 解析而来。**鉴权链三环**（优先级递减）：① 引导令牌（`mcp-token.txt`，本机属主 admin）；② D6-4 受限令牌（`mtk_`，`mcp-tokens.json`）；③ 45-B3 成员 API 密钥（`apk_`，`members.json`）。**身份映射**：账户三元组取 owner 成员（B2 同步进来的 home 身份域），`is_admin = owner.role==='admin'`（B2 角色映射进 MCP 门禁）——home admin 的密钥可见 `P-archive`/任意 `P-<user>`，member 的密钥走三池 + 显式 scope。**fail-closed 三条**：吊销 → null；owner 停用 → 该成员全部密钥立即失效（一个动作断全部凭据）；存量「非 admin 持 `'*'`」记录 → null（不信任绕过签发校验落盘的记录）。**管理面**：轮换/撤销走 home 管理员端点 + 审计（`key_mint`/`key_revoke`，均不含明文）；明文只在 mint 响应出现一次（与 mtk_/AGENTS 红线一致）。**兼容性**：`memberStore` 未装配的传输（既有测试/其它入口）行为完全不变——第三环只有装配后才参与。
> **45-B3 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `memberStore.ts`（通配符门禁 + resolveApiKeyAccount）+ `tokenStore.ts`（resolveAccountFor 三环）+ 两传输（options + 鉴权点）+ `home/server.ts`（三端点）+ `types/home.ts`（审计枚举）+ `main.ts`（注入）+ 3 个测试文件扩展。全量 `vitest run --maxWorkers=1` **187 文件 / 2277 项**：四轮复跑 3 绿 + 1 例偶现红灯——失败点正是 D6-2/D6-4 期间已两次记录的 `fileStorage.test.ts` reloadOnMtime（**mtime 粒度 flaky**，单跑 37/37 绿、B3 未触碰 fileStorage 任何代码，非本任务改动面）；`npm run typecheck` 两工程 0 错（开发期逮住 2 处测试 HeadersInit `string|undefined` → 非空断言）；oxlint 561 文件 **0 warnings / 0 errors**；`code:index --write` 刷新 **327 文件**。既有行为钉住：`mcpHttp.test.ts` 端到端 55+ 例（未装配 memberStore 路径零变化）、D6-4 令牌矩阵、45-A3 `'*'` 收紧、B1/B2 全部契约——均在全量中通过。开发期还逮住并修正一处**测试架构缺陷**：共享 `beforeEach` 误放在第一个 describe 内部，B3 用例缺少状态重置、前用例的 carol=admin 跨 describe 泄漏（临时调试定位后钩子上移到文件级，vitest describe 级钩子只作用于本 describe——已留注释）。
> **B·效果验证**：AC→用例见 ROADMAP 45-B3 + 新增 10 例。**状态真的变了**：member 角色成员签 `'*'` 密钥 → 库层 400 拒签（HTTP 端点级验证）；admin 角色成员密钥 `resolveApiKeyAccount` → owner 三元组 + `is_admin:true`；member 密钥 → `is_admin:false`；revoke（HTTP 端点）后 `resolveSecret`/`resolveApiKeyAccount` 均 null。**反向断言**：非 admin 会话 `/api/keys` 401/403；list 视图无 `secret_hash` 无明文；owner 不存在 400；未装配 memberStore 时 apk_ 不可用（现状不变）；`mtk_` 优先于 `apk_`。
> **C·变异验证**：**C1 两次代码级变异**——① `resolveApiKeyAccount` 删 owner 停用检查 → **1 例红灯**（停用成员密钥仍可解析）；② 删 `is_admin = owner.role==='admin'` 角色映射（恒 true）→ **2 例红灯**（member 密钥 is_admin 断言 ×2）→ 均原样还原 → 38/38 复绿、全量 2277 复跑全绿。**C2 输入/状态矩阵**：三环顺序 × 装配组合；角色 × `'*'` 门禁（member 拒/admin 放）；吊销/停用/未命中 fail-closed；HTTP 端点 401/403/400/404 矩阵 —— 全部明确断言，绝不静默。未做 C3（本提交含代码）。

| **42-A 内核 sync() 接真（#34）** | `ab2eeb4` | `types.ts`：`MemAgentOptions.hub?`（AnySyncHub 注入口，缺省 = 诚实降级）+ `SyncReq.since?`（下行游标，缺省 0 全量靠版本比对去重）+ `SyncReport` 细分 `dedup/behind/lww/l0_skipped/cursor?`；`agent.ts` `sync()` 重写**双分支**——hub 未注入保留 `E_NOT_IMPLEMENTED` + `implemented:false` 审计（诚实降级不是功能缺失）；注入后 push = `syncUp(storage, hub, form)`（sha256 幂等 + 自动 LWW，仅语义互斥进 §9.7 队列）、pull = `syncDown(hub, storage, 本端租户三元组 scope, since, form)`，审计 `implemented:true` 带真实 pushed/pulled/细分；`sync.ts` syncUp 引擎层加 **L0 红线**（`has_l0 || content_l0_enc` 行不进上行，`l0_skipped` 计数如实回报不静默——对所有调用方生效）；测试：新建 `agentSync.test.ts` 4 例（push 含 L0 红线 / pull 含 since 增量 / 冲突透传且本地版本不动 / 降级保留且账本零变动）+ `syncL0Honesty.test.ts` 改写（降级用例口径更新 + 注入真跑两用例）+ `contract.test.ts` 措辞校准 | 见下方三栏 |

> **42-A 口径（ROADMAP 批次42 §一 42-A）**：内核 `sync()` 从恒抛 `E_NOT_IMPLEMENTED` 换成真调 `syncUp`/`syncDown`——调用方（端壳）注入 `hub`（内存 SyncHub 或进程内 pglite PgSyncHub）+ 本端 store 即接通。**前置拍板（按持续授权采纳推荐口径）**：① 中枢形态 = 单机 pglite 文件中枢先行（`dataDir` = 数据根 `sync-hub/`，42-B 落地；远端 PG 留待后续拍板）；② 裁决 = 全自动 LWW 先行 + 冲突如实进 §9.7 队列，人工裁决页后补（42-C）。**诚实降级保留**：hub 未注入（纯浏览器 web kernel / 既有测试）→ `E_NOT_IMPLEMENTED` + `implemented:false`，绝不假装接通；coreHome 的 `wired=false` 判定（基于审计 `implemented !== false`）42-A 不动——web 端无中枢装配，wired=false 依旧诚实，桌面端 42-B 才翻真。**L0 红线**：方案红线「L0 密文层不进同步上行」落在 syncUp **引擎层**（而非仅 agent 层）——未来 42-B IPC / CLI 等调用方全部被红线覆盖；L0 行本地原样保留（不打戳不清 pending），`l0_skipped` 进报告与审计。**游标职责**：内核 API 不持久化游标；`SyncReq.since` 由端壳传入（42-B 端壳持有），缺省 0 全量下行靠既有版本比对去重，幂等安全。
> **42-A 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `types.ts`（3 处类型扩展）+ `agent.ts`（sync 重写 + import）+ `sync.ts`（SyncUpReport + 红线行）+ 3 个测试文件（新建 1 + 改写 1 + 措辞 1）。全量 `vitest run --maxWorkers=1` **188 文件 / 2283 项全绿**（基线 187/2277 → +1 文件 +6 例）；`npm run typecheck` 两工程 0 错；oxlint **0 warnings / 0 errors**；`code:index --write` 刷新 **327 文件**。既有行为钉住：sync 引擎全套（sync.test 17 例 / pgSyncHub 语义一致 + 落盘 + 三端集成）、contract/syncL0Honesty 诚实边界套件、D6/45 全系列——均在全量中通过。开发期逮住 2 处：SyncReport 最初漏 `l0_skipped` 透传字段 / pull 用例误断言最早审计（queryAudit 时间正序，改断言末轮并加 toHaveLength(2)）。
> **B·效果验证**：AC→用例见 ROADMAP 42-A + 新增 6 例。**状态真的变了**：hub 注入后 push 真上行（中枢镜像 1 行、审计 `implemented:true pushed:1 l0_skipped:2`）；pull 真下行（他端 2 行落本地、cursor 回传、since=cursor 二次拉 0 行）；同 updated_at 语义互斥 → conflicts=1 + §9.7 队列 pending + 本地版本不动。**反向断言**：L0 行（has_l0 与 content_l0_enc 两形态）不上行且本地 `has_l0` 原样保留；hub 未注入 → E_NOT_IMPLEMENTED + `implemented:false` 审计 + 不含 pushed/pulled 字段 + 本地数据零变动。
> **C·变异验证**：**C1 两次代码级变异**——① agent.ts 删 hub 未注入降级块 → **3 例红灯**（agentSync 降级 + syncL0Honesty 降级 + contract 降级，三道防线全响）；② sync.ts 删 L0 红线行 → **1 例红灯**（pushed=3≠1，L0 行混进上行）→ 均原样还原 → 24/24 复绿 + 全量 2283 复跑确认。**C2 输入/状态矩阵**：push/pull/降级三分支；L0 两字段形态 × 明文行混合账本；since=0 全量 vs since=cursor 增量；冲突 pending vs 本地保留 —— 全部明确断言，绝不静默。未做 C3（本提交含代码，coreHome/TopBar 措辞 42-A 未动、源码声明测试锁定）。

| **42-B 端壳中枢 + IPC（#35）** | `230be81` | `ipcChannels.ts` +8 通道（`sync:push/pull/reconcile/conflicts/resolve/cursor/auditCount/auditsFrom`）；`main.ts`：模块级 `syncHub`（主进程 PgSyncHub，dataDir=数据根 `sync-hub/`）+ bootstrap 装配（建表幂等；**init 失败不阻断启动**——同步是增量能力，置 null + 双写日志，handler 如实报「中枢未就绪」）+ 8 个 handler（上行/下行/对账/冲突列表/审计游标 `requireSession`；**人工裁决 `sync:resolve` `requireAdmin`**；team_id 渲染层 kernelAccount 传入=45-A1 规范真值，信任边界与 storage:* 一致）；`preload.ts` +sync 命名空间（sessionId 末参，resolve 需管理员）；`hostBridge.ts` HostMethod + CHANNEL_TO_NATIVE 接线；新建 `web/shared/syncHub.ts` **HostSyncHub**（AnySyncHub 结构同构代理：unwrap IpcResult + pull/reconcile 剔除信封字段返回形状与 PgSyncHub 严格一致）；`web/kernel.ts` `hostSyncHub()`（与 L0 端口同一宿主能力判定）注入 getKernel/createKernelOnSameStorage；`sync.ts` AnySyncHub 从 class union 改为 **SyncHubLike 接口**（class 带 private 字段结构化失效，接口化后内存/PG/宿主代理三实现均兼容，引擎全 await 双兼容不变）；测试：新建 `syncHub.test.ts` 4 例 + `kernelSync.test.ts` 3 例（kernel 级全链路：mock IPC→真 SyncHub 支撑）+ syncL0Honesty 装配契约补 `...hostSyncHub()` 断言 | 见下方三栏 |

> **42-B 口径（ROADMAP 批次42 §一 42-B）**：中枢落地形态按前置拍板 = **单机 pglite 文件中枢**（`sync-hub/` 与账本同数据根，桌面/Web/CLI 同机跨端；远端 PG 留待后续拍板）。**启动韧性**：中枢 init 失败 ≠ 应用启动失败（增量能力），降级 null + 日志，sync:* handler `E_NOT_IMPLEMENTED` 如实报——绝不假装可用。**权限矩阵**：会话动作 = push/pull/reconcile/conflicts/cursor/auditCount/auditsFrom；管理员动作 = resolve（§42-B 前置拍板②：全自动 LWW 先行，人工裁决页 42-C 落 UI 但门禁先收紧）。**信任边界**：team_id/user_id 由渲染层 kernelAccount 传入（45-A1 已归一 tenant.json 规范真值），主进程只校验非空——与 storage:* 通道同信任级别（本机渲染层）；主进程派生口径留给 42-D 收口评估。**迁移白名单**：`sync-hub/` 是目录不是文件，`DATA_ROOT_MIGRATE_FILES` 文件白名单不适用——42-D「备份与迁移收口」专项处理（口径对齐 41-A 审计备份），42-B 不动 dataRoot 防口径混改。**wired 语义**：coreHome `wired=false` 基于「审计中无 `implemented !== false` 的同步记录」——桌面壳 hub 注入后第一次真 sync 翻真，纯浏览器依旧诚实 false；42-B 不改 coreHome 判定逻辑（它已经按审计事实工作）。
> **42-B 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `ipcChannels.ts`（+8）+ `main.ts`（import/模块级/装配/8 handler）+ `preload.ts`（+sync 命名空间）+ `hostBridge.ts`（+8 映射）+ `web/shared/syncHub.ts`（新）+ `web/kernel.ts`（hostSyncHub + 两装配点）+ `sync.ts`（AnySyncHub 接口化）+ 3 个测试文件（新建 2 + 补断言 1）。全量 `vitest run --maxWorkers=1` **2290 项全绿**（42-A 基线 2286 → +7 新例 +1 装配断言 -3 旧口径重写）；`npm run typecheck` 两工程 0 错（开发期逮住 3 处：AnySyncHub class union 无法结构化容纳 HostSyncHub → 接口化 SyncHubLike / SyncHub.listConflicts 无参 / mock args 可选签名）；oxlint **0 warnings / 0 errors**；`code:index --write` 刷新 **328 文件**（+syncHub.test）。既有行为钉住：sync 引擎全套 / agentSync / kernelTenant / syncL0Honesty / D6-45 全系列——均在全量中通过。
> **B·效果验证**：AC→用例见 ROADMAP 42-B + 新增 7 例。**状态真的变了**：kernel 级全链路（mock IPC = 真 SyncHub 支撑）——seed 行 push 后 mock 中枢镜像 1 行 + `sync:push [mem,'web']` / `sync:auditCount` 通道真调用；他端上行 → kernel pull 落本地 `pulled=1` 且 cursor 回传；HostSyncHub 8 方法通道/参数逐一验证 + 引擎 syncUp/syncDown 经代理真跑通（applied=1 / pulled=1）。**反向断言**：纯浏览器（capability=none）不注入 → `E_NOT_IMPLEMENTED` 且零 sync 通道调用；中枢 `ok:false` → MemAgentError 如实抛；pull/reconcile 返回形状与 PgSyncHub 严格一致（toEqual 不含信封字段）。
> **C·变异验证**：**C1 两次代码级变异**——① kernel.ts `hostSyncHub()` 删纯浏览器不注入判定（恒注入）→ **1 例红灯**（纯浏览器降级用例，sync 不再抛 E_NOT_IMPLEMENTED）；② syncHub.pull 删信封剔除（恒透传含 ok）→ **1 例红灯**（严格 toEqual）→ 均原样还原 → 19/19 相关套件复绿 + 全量 2290 复跑全绿。**C2 矩阵**：8 通道 × 参数形状；native/none 能力 × hub 注入两态；ok:true/ok:false/undefined 三种 IPC 回包；同步（内存）与异步（代理）双中枢兼容 —— 全部明确断言。未做 C3（本提交含代码；`sync-hub/` 迁移白名单口径留 42-D 专项，code-map 已记录）。

| **42-C 同步与裁决页（#36）** | `bc8874b` | 新增独立入口 `sync.html`（vite input +1）+ `src/web/sync/`：`coreSyncPage.ts`（ctx 全可注入：runSync = agent.sync **push→pull 两段真跑**，project_id 传 `'*'` 仅作审计归因不参与过滤——引擎按 team_id 隔离；失败 ok:false + 真实错误；listSyncConflicts/resolveConflict 经 hub 代理；hubOverview 只读对账视图：镜像行数/败者留档/指纹异常**如实展示不静默覆盖**）+ `SyncPage.tsx`（立即同步卡 + 中枢对账卡 + §9.7 裁决队列表：local vs remote 内容对照、保留本端/保留镜像双按钮、裁决成功/失败 toast 均如实）+ `syncEntry.tsx` + `theme.css`（复用 audit 暗色系统 + 本页专属类）；`SyncPageHub` 结构化最小面（内存 SyncHub 同步返回 / HostSyncHub 异步代理双兼容）；测试 `sync/__tests__/syncPage.test.tsx` 7 例（逻辑 4 + 组件 3） | 见下方三栏 |

> **42-C 口径（ROADMAP 批次42 §一 42-C）**：三端真跑 = 桌面端经 42-B 注入链路（agent.sync → HostSyncHub → 主进程 PgSyncHub）由本页触发；Web/CLI 端 CLI 命令留待后续（内核 sync 已可跑，端壳入口按需补）。**独立页面而非挂 dispute**：dispute.html 是 REQ-006 P7 **写入冲突**裁决域（coreListConflicts 账本内配对），§9.7 **同步裁决**是另一域（中枢镜像并发版本）——混页会破坏单一职责，新入口 sync.html。**权限**：resolve 走 42-B 管理员门禁（页面不预判角色，主进程 requireAdmin 拒绝 → 错误如实展示——照 backup 页模式）。**审计链**：裁决成功 → 中枢 `conflict_resolve`（PgSyncHub.resolve 内部落）+ 主进程 actionLog（42-B handler 已写）；页面刷新后队列清空即真证据。**43-A 预告口径**：hubOverview 的指纹异常只列清单绝不覆盖——与「每日全量补齐只补缺、不静默改行」同源。
> **42-C 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `vite.config.ts`（+1 入口）+ `sync.html` + `src/web/sync/`（4 新文件）+ 1 测试文件。全量 `vitest run --maxWorkers=1` **2297 项全绿**（42-B 基线 2290 → +7）；`npm run typecheck` 两工程 0 错（开发期逮住 2 处：ctx.hub 用 Pick<HostSyncHub> nominal 失效 → SyncPageHub 结构化接口 + 同步/异步 union 返回 / resolve mock 死代码参数不匹配）；oxlint **0 warnings / 0 errors**；`code:index --write` 刷新 **331 文件**（+sync 页 3 源文件）。既有行为钉住：42-A/42-B 全套 + dispute 页（写入冲突域不受影响）+ audit 页 theme（被复用只读）——均在全量中通过。
> **B·效果验证**：AC→用例见 ROADMAP 42-C + 7 例。**状态真的变了**：runSync 两段真跑且报告逐字段汇总（pushed/pulled/conflicts/dedup/behind/lww/l0_skipped/cursor）；内存中枢构造真 §9.7 冲突（同 updated_at 全晚）→ 队列列出 local/remote 对照 → resolve('local') 后队列清空 + 中枢 `conflict_resolve` 审计落账；hubOverview 镜像/败者/指纹如实。**反向断言**：agent 抛错 → ok:false + 错误信息含 E_NOT_IMPLEMENTED 且 toast 如实展示；裁决 403 → toast「裁决失败…403」不假装成功；空队列诚实空态。
> **C·变异验证**：**C1 两次代码级变异**——① coreSyncPage.runSync 吞错返回 ok:true → **1 例红灯**（同步失败如实展示）；② SyncPage.handleResolve 吞错不设 err toast → **1 例红灯**（裁决失败如实展示）→ 均原样还原 → 7/7 复绿 + 全量 2297 复跑全绿。**C2 矩阵**：成功/失败两分支 × runSync/resolve 两动作；队列有冲突/空两态；本地/镜像两胜者 —— 全部明确断言。未做 C3（本提交含代码，页面为纯新增入口不影响既有页面）。

| **42-D 备份与迁移收口（#37）** | `5440583` | `main.ts` `before-quit`：`syncHub?.close()` 优雅关闭（pglite 显式 close 才保证 WASM 存储层完整刷盘；close 失败只忽略——退出路径绝不阻断）；**AGENTS.md §数据根清单补段**：sync-hub 口径拍板（详见下方）；本轮**诚实修订方案原文**：不把 sync-hub 加进 DATA_ROOT_MIGRATE_DIRS / 备份四源配方（拍板理由见口径块） | 见下方三栏 |

> **42-D 口径（ROADMAP 批次42 §一 42-D，按仓库既有先例修订）**：方案原文建议「sync-hub/ 进 DATA_ROOT_MIGRATE_FILES + backups/（新前缀）」——实施时对照仓库既有口径先例 **AGENTS §124 `refine-queue.json`**（衍生可重建数据**不在迁移白名单**——丢了也不丢数据，启动自动重建），sync-hub 与其完全同类，故**修订拍板**：① **不进迁移白名单**——中枢是各端账本的上行镜像，真源在本地账本；丢失恢复 = 任一端 `syncUp` 全量上行（sha256 幂等 + 向量时钟保证不丢不重）；换数据根后中枢在新根首启自动重建（空镜像），各端重新同步即恢复。② **不进备份四源配方**——热复制 pglite 落盘目录有一致性风险（备份需中枢 close/checkpoint，复杂度与收益不匹配）；且衍生数据备份的收益 = 0（重建等价）。③ **真实缺口收口 = 优雅关闭**：pglite WASM 存储层需显式 close 才完整刷盘，`before-quit` 接 `PgSyncHub.close()`。方案文档为立项建议性质，实施记录真实决策并留痕（本条 + AGENTS 段），42 云端同步其余三项（A/B/C）均按方案落地。
> **42-D 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `main.ts`（before-quit +1 行）+ `AGENTS.md`（+1 段）。全量 `vitest run --maxWorkers=1` **191 文件 / 2297 项全绿**（42-C 基线一致——本轮无新增测试文件）；`npm run typecheck` 两工程 0 错；oxlint **0 warnings / 0 errors**；`code:index --write` 刷新 **331 文件**。既有行为钉住：`dataRoot.test`（迁移白名单三向）+ `pgSyncHub.test`（落盘持久化 = close 后重开数据一致，即 close 语义已被引擎测试覆盖）——均在全量中通过。
> **B·效果验证**：接线验证 = typecheck 通过 + `before-quit` 与 L0 `onExit` 同构（先例模式）；close 语义真验证 = pgSyncHub 落盘持久化用例（close 后重开 `reconcile` 数据一致）。**口径验证**：AGENTS §数据根清单与 code-map 同步留痕，grep 可核对（「sync-hub」在 AGENTS 唯一出现于本段）。
> **C·变异验证**：**C1 不适用**（electron app 生命周期钩子无法在 vitest 环境执行——与既有 L0 onExit / 窗口导航闸门同类的诚实边界，靠 typecheck + 同构先例 + 手测报告纪律覆盖）；**C2**：dataRoot 白名单三向 + pgSyncHub close/重开持久化（37 例）全部明确断言；拍板类改动以文档留痕 + grep 核对替代变异。未做 C3（本提交含代码接线）。

| **43-A §3.4 每日定时 reconcile（#38）** | `7a37a39` | `main.ts`：新增每日全量对账调度——`MAM_SYNC_RECONCILE_INTERVAL_MS`（缺省 24h 定死）+ `MAM_SYNC_RECONCILE_FIRST_DELAY_MS`（缺省 10min 首延）+ `MAM_SYNC_RECONCILE_DISABLED=1` 逃生阀（与遗忘调度同款三件套模式）；`runSyncReconcileScheduled(why)`：**中枢未装配（syncHub=null）直接跳过**——没有远端可对账，绝不伪造对账回执；装配后跑 `reconcile(syncHub, storage, tenantTriple scope)`——**只补本地缺的行、不改已有行**（引擎语义），指纹不一致 `integrity_issues` 只如实报（warn 级 actionLog）不静默覆盖；结果双写 mlog + actionLog，错误如实落 error 级；引擎侧 `sync_reconcile` 审计由 hub.reconcile 内部落账 | 见下方三栏 |

> **43-A 口径（ROADMAP 批次42 §二 43-A）**：前置依赖 42-A/42-B 中枢已接线 ✅（42-B 落地后本项才有意义）。**AC 逐条**：① 缺省每日一次、env 可调、缺省值定死 ✅（24h + MAM_ 前缀三件套）；② 只补本地没有的行 ✅（reconcile 引擎 `if (!existing)` 才 putMemory，既有测试锁定）；③ 指纹不一致进 integrity_issues 如实报、不静默覆盖 ✅（warn 级日志 + 引擎返回原样透传）；④ 结果落 sync_reconcile 审计 + 动作日志 ✅（hub 内部审计 + actionLog 双写）；⑤ 中枢未接线不伪造回执 ✅（null 守卫 + hubReady 观测日志）。与 42-C 对账视图同源口径：指纹异常只列清单绝不覆盖。
> **43-A 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `main.ts`（import + 调度块，与遗忘调度同作用域）。全量 `vitest run --maxWorkers=1` **191 文件 / 2297 项全绿**（42-D 基线一致——本轮为纯调度接线，无新增测试文件）；`npm run typecheck` 两工程 0 错；oxlint **0 warnings / 0 errors**；`code:index --write` 刷新 **331 文件**。既有行为钉住：sync 引擎全套（sync.test 补漏/指纹用例、pgSyncHub 对账用例、agentSync）——引擎语义「只补缺不覆盖」已被既有测试锁定。
> **B·效果验证**：AC 逐条验证（见口径块 ①–⑤）；引擎真验证 = sync.test「短周期漏单补齐」（missing 行被补）+ pgSyncHub reconcile（missing_local 指纹校验）+ agentSync 全链路（27 例相关套件）。**调度验证** = typecheck + 遗忘调度同构先例（electron 调度无单测的诚实边界）+ `bootstrap:sync-reconcile-scheduled` 观测日志（含 hubReady 真值）。
> **C·变异验证**：**C1 不适用**（新增代码为 electron 调度接线，与遗忘/采集调度同类的无单测边界；核心语义「只补缺不覆盖」在引擎层且已有测试锁定——变异引擎侧已在 42 系列及 sync.test 覆盖矩阵中验证过）；**C2**：reconcile 引擎既有断言矩阵（补缺/跳过已存在/指纹如实/墓碑参与）+ 中枢未装配守卫（null → return）——引擎侧全部明确断言。未做 C3（本提交含代码接线）。

| **44-A/B 独立采集守护（#39）** | 9edcfed | 新建 `core/memagent/collectDaemon.ts`：`runDaemonRound`（daemon 一轮 = `scanSessionLogs` 纯 fs 读 → daemon 指纹去重（扫描前快照——引擎会把本轮 hash 写进传入集合）→ 新消息写 pending **分片文件**，只创建新文件永不改旧 → state（cursor+seen）每轮原子落盘）+ `drainCollectPending`（桌面端交接：逐条 write → **全文件成功才删除**，部分失败整片保留待重试；损坏分片保留不阻塞其余）；`tools/collect-daemon.mjs` CLI（--root/--interval/--once，SIGINT 优雅停，Node22 原生跑 TS 同 rejudge-dry 先例）；`main.ts` 接入 drain 两点（首扫后 / 追采后）——桌面端唯一写者（持 DEK）经 coreWrite 完整入库 | 见下方三栏 |

> **44-A/B 口径（ROADMAP 批次42 §三，含两处实施拍板）**：① **L0 硬约束（方案未覆盖的架构级分叉口）**：采集写入需 L0 seal（DEK 由桌面端 L0Vault 持有），headless daemon 无法加密原文——daemon 写账本的任何形态都不可行（「只写 L1」造成行不完整破坏重建链路）。**拍板：daemon = 只读侦察兵**——只做「扫描 + 指纹去重 + 暂存分片」，写入职责全留桌面端（coreWrite + dedup 幂等兜底重复）。② **44-B 双写者风险由架构消解**（优于原方案「建议性写锁竞争调优」）：daemon **永不碰账本**（零写锁竞争——28-A FileStorage 写锁机制原样保留给桌面端/只读镜像场景）；pending 分片「daemon 只创建新文件 + 桌面端持锁时才删」→ 任一时刻单进程触碰单个分片；崩溃窗口只可能重复写（dedup 兜底）不可能丢消息（分片保留）。③ daemon 状态目录 = 数据根 `collect-daemon/`（state.json + pending/）——**不在迁移白名单**（衍生数据，与 refine-queue/42-D sync-hub 同口径：丢失 = daemon 重新全量扫描，消息仍在原始日志里）。④ 实机走查边界诚实保留：多进程并发时序（daemon 写分片 × 桌面端 drain 删片）属 E2E/实机口径，单元测试覆盖的是协议不变量（只创建/成功才删/失败保留）。
> **44-A/B 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `collectDaemon.ts`（新）+ `collectDaemon.test.ts`（新 5 例）+ `tools/collect-daemon.mjs`（新 CLI）+ `main.ts`（import + drain 函数 + 两调用点）。全量 `vitest run --maxWorkers=1` **192 文件 / 2302 项全绿**（43-A 基线 2297 → +5）；`npm run typecheck` 两工程 0 错；oxlint **0 warnings / 0 errors**；`code:index --write` 刷新 **332 文件**（+collectDaemon.ts）。既有行为钉住：sessionCollector 全套（scanSessionLogs 纯读口径未被 daemon 改动）、桌面端采集路径（drain 为新增旁路，onScan/追采原逻辑不变）——均在全量中通过。开发期逮住 1 处：scanSessionLogs 会把本轮 hash 写进传入 seenHashes（引擎口径），fresh 判定改用扫描前快照。
> **B·效果验证**：AC→用例 5 例。**状态真的变了**：伪造 Claude JSONL → daemon 轮产出分片（items.content 完整可交接）+ state 落盘；二轮同日志 → 指纹命中零新分片；追加新消息 → 第二分片产出且第一分片字节不变（只创建不改旧）；drain 全成功 → 分片删除 + written 计数；部分失败（E_L0_LOCKED 模拟）→ 整片保留 + errors 如实；半截 JSON 分片 → 保留不阻塞其余。**反向断言**：pending 目录不存在 → 零回执不报错。
> **C·变异验证**：**C1 两次代码级变异**——① drain 删「全成功才删」（失败也删）→ **1 例红灯**（部分失败保留用例）；② daemon 删状态持久化（cursor+seen 均不落盘）→ **2 例红灯**（二轮指纹命中 + 分片只创建用例，重复分片产出现象）→ 均原样还原 → 5/5 复绿 + 全量 2302 复跑全绿。**C2 矩阵**：新消息/已见/追加三轮扫描；drain 全成功/部分失败/损坏分片/目录不存在四态 —— 全部明确断言。未做 C3（本提交含代码）。

### 批次B类：B4 远端 PG 中枢 + B1 多机硬过滤（2026-11-06，承 42-B / 45-A1，`0b729c9`）

> 动因：REQ-008 与 42-B 落地单机 pglite 中枢后，「远端 PG 多机共享中枢 + 多机 team/enterprise 硬过滤」长期挂起。本轮在**零破坏默认行为**前提下把这两项做成 env 门控的可选能力，并补 B1 单测。方案真源：`specs/ROADMAP-批次B类-远端PG与多机硬过滤-方案.md`。

| 项 | 提交 | 改动面 | 测试 |
| --- | --- | --- | --- |
| **B4 远端 PG 中枢可配置** | `0b729c9` | `pgSyncHub.ts`：`HubDb` 抽象 + `PgliteBackend`（默认）/ `PgRemoteBackend`（`dynamic import('pg')` + `Pool`，仅 `pgUrl` 设置才加载）+ `PgSyncHubOptions{pgUrl?,canonicalTenant?,multiTenant?}`；构造签名向后兼容（`new PgSyncHub()` / `new PgSyncHub(dataDir)` 仍有效）；`main.ts` 读 `SYNC_HUB_PG_URL`、`init` 失败明确 `sync-hub-remote-fail` 且**不静默退回本地**；`build-electron.cjs` 把 `pg` 列入 `external`（不打包，运行时按需加载）；`package.json` 新增 `pg`(dep) + `@types/pg`(devDep) | `pgSyncHub.test.ts` 默认 pglite 路径 6 例全绿（语义/落盘/引擎集成未退化） |
| **B1 多机硬过滤** | `0b729c9` | `pgSyncHub.ts` 新增 `assertSameTenant(teamId)` 在 push/pull/reconcile 入口调用：`multiTenant && canonicalTenant` 时非规范 `team_id` 立即抛 `B1 跨机团队硬过滤拒绝`；`main.ts` 注入 `canonicalTenant=tenant.json 三元组` + `SYNC_MULTI_TENANT` 开关 | `pgSyncHub.test.ts` 新增 3 例：规范团队正常 / 跨机伪造 push·pull·reconcile 全拒且中枢不落入侵者 / 未开 multiTenant 不误拒 / canonicalTenant 缺失等效关闭 |
| **B3 真精炼启用链路核查** | 核查无代码改动 | `memories.ts`/`refineQueue.ts`/`rebuild.ts` 三入口 `canLlm` 闸门（`llm && llm.isStub===false && model && (refineLayer||refine)`）+ `main.ts:1608` 直传 `LlmGatewayProvider` + `kernel.ts:202` 动态 `createHostLlm` 接线；确认无"有密钥也强制 stub"的遗留短路点 | `refineQueue.test.ts`(36)/`refine.test.ts`(50)/`llmHonesty.test.ts`(6) 共 **92 例**：仿真真 provider 下 `refined_by=llm/llm_partial`、stub 下 `no_llm/stub` 全覆盖 |

> **B4/B1 口径（批次B类）**：双后端共用一套标准 PG SQL（`HubDb`），pglite 与 pg 方言同构；远端模式 SQL 行为以 pglite 单测为语义基准，远端 path 仅替换连接层。**fail-fast 不静默退回**：`SYNC_HUB_PG_URL` 设了但 pg 未装 / 服务端不可达 → `init` 抛错 → 主进程记 `sync-hub-remote-fail`（error 级）并置 `syncHub=null`，sync:* handler 如实报「中枢未就绪」——绝不悄悄改用本地 pglite 让远端配置下的数据落到本地。**B1 不改变单机默认**：`SYNC_MULTI_TENANT` 未设时 `assertSameTenant` 直接放行，42-B 既有 `team_id` 信任模型不变。
> **B4/B1 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `pgSyncHub.ts` + `main.ts`（hub 装配段）+ `build-electron.cjs`（external）+ `pgSyncHub.test.ts`（+3）。`npm run typecheck` 两工程 0 错；oxlint **0 warnings / 0 errors**；`src/core/memagent` 全量 **54 文件 / 866 例全绿**（B2 三环鉴权接线未受影响）。`hub` 构造签名向后兼容，既有 `new PgSyncHub()` / `new PgSyncHub(dataDir)` 全量用例零改动通过。
> **B·效果验证**：AC→用例见上表。**状态真的变了**：`SYNC_HUB_PG_URL` 设置 → `isRemote=true` 走 `PgRemoteBackend`（构造即存 URL，`init` 内才 `connect()`，未设则永不强依赖 pg）；`SYNC_MULTI_TENANT=1` + 规范 `team_id` → 跨机 `push/pull/reconcile` 抛 `B1...` 且中枢 `reconcile` 规范视图查不到入侵者数据。**反向断言**：不设 env → 默认 pglite 落盘语义与 42-B 完全一致（`pgSyncHub.test.ts` 既有 6 例全绿）；`canonicalTenant` 缺而 `multiTenant=1` → 无基准比对不误拒；未装 pg 且未设 URL → 默认路径零依赖不受影响。
> **C·变异验证**：**C1 一处代码级变异**——`assertSameTenant` 删 `teamId !== canonicalTenant.team_id` 判定（改为恒放行）→ **跨机伪造 3 例全部红灯**（push/pull/reconcile 拒例变绿=失效）→ 原样还原 → 3 例复绿 + `pgSyncHub.test.ts` 9 例全绿。B4 远端 `PgRemoteBackend` 因本环境无 PG 服务端**未做 e2e 变异**，诚实标注为「待用户提供服务端后补」（代码 path 已就位，仅连接层未验证）。
> **B3·真精炼启用链路核查（2026-11-06，无代码改动）**：
> **核查结论**：`refined_by` 的 stub 唯一闸门是 `canLlm = llm && llm.isStub===false && model && (refineLayer||refine)`（`memories.ts:79`），写时/队列/重建三入口共用 `makeLayerGenerator`，**无任何硬编码"有密钥也 stub"的短路点**。接线：桌面主进程 `main.ts:1608` 直传 `LlmGatewayProvider`（`isStub=false` 硬编码）；渲染层 `kernel.ts:202` `createHostLlm()` 用**动态** `isStub=!(snapshot?.usable)`——桌面 LLM 接通 → 快照 usable → 真 provider 生效。故"真精炼"与"桌面端精炼"是**同一管线**，仅 `provider.isStub`/`canLlm` 不同；接通后写入即带真实 L2–L6（`refined_by=llm/llm_partial`），历史 L1 存量由后台补炼队列（参数页开启）跑真引擎补齐。实证：`refineQueue.test.ts`(36)/`refine.test.ts`(50)/`llmHonesty.test.ts`(6) 共 **92 例**全绿——仿真真 provider 下 `refined_by` 不为 stub、stub 下如实 `no_llm/stub`。**本环境未做真实 LLM 调用**（无桌面密钥/端点，不能在此产出真实深层行）；真实产出留桌面端。

### 批次48 A24：反代理封顶与真实路由统一（2026-11-06）

> 动因（P1-2）：`agent.ts` 曾写死 `price_cap=0.01` / `cost_cap=2`，模型页模拟与内核真实路由各说各话；`usedToday` 是进程内计数（重启归零）；`llm_proxy` 的 cost 按 `text.length/2` 估算。本轮统一为「参数快照单一真源 + 账本当日实算 + 上游真实 usage」，未设置一律按「未设置」（null）处理，不再回落硬编码。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 封顶持久化（单一真源） | `src/shared/proxyAccounting.ts`（`ProxyCaps` / `UNSET_PROXY_CAPS` / `normalizeProxyCap` / `proxyCostToday` / `PROXY_COST_WINDOW_MS`）；`src/core/memagent/paramsSnapshot.ts`（`cfg.proxy_price_cap` / `proxy_cost_cap` + `proxyCapsFromSnapshot` + `saveProxyCapsToLedger`：delete+put 单条、写 `param_save` 审计 `kind='proxy_caps'`） | `src/web/models/__tests__/a24Caps.test.ts`（持久化 / 未设置 / 参数页交叉覆盖） |
| 真实路由去硬编码 | `src/core/memagent/agent.ts`：`agent.write` 并行读 `listMemories` + `queryAudit` → `proxyCapsFromSnapshot` / `proxyCostToday` → `routeProxy(..., caps.price_cap, caps.cost_cap, usedToday)`；`src/core/memagent/llm.ts`：`routeProxy` 对 null 如实「price_cap 未设置」/「cost_cap 未设置，不封顶」 | `src/core/memagent/__tests__/a24.test.ts`（未设置不入选 / 快照 0.03 命中低价 / 账本 ¥2.0 触发成本封顶） |
| 真实 usage 记账 | `src/electron/llmGateway.ts`（`parseUsage` + `chat` 回 usage + `takeUsage()` 累计精炼调用）；`src/electron/main.ts`（`llm:refine` 层模式回传 `tokens`）；`src/web/hostLlm.ts`（`takeUsage()` + IPC tokens 透传）；`agent.write` 的 `llm_proxy` 写 `tokens` / `unit_price_cny_per_mtok` / `cost = tokens × 单价 / 1e6`；无 usage 或单价未设置 → `tokens` / `cost` 为 null，删除 `text.length/2` 估算 | `llmGateway.test.ts`（mock usage=12 / 无 usage=0 / takeUsage 累计清零）+ `a24.test.ts`（cost 0.0003 / tokens·cost null） |
| 页面 null 语义 | `src/web/models/coreModels.ts`（`getCtx().caps`、`coreSimulateAuto()` 无参读快照、`coreLoadProxyCaps` / `coreSaveProxyCaps`（值未变不写）、`ProxyCallAuditEntry.cost: number \| null`）；`ModelsPage.tsx`（初始 null + 挂载回填 + 变更即持久化 + 审计「未记录」）；`ProxyPanel.tsx`（空值→null + 「未设置」提示）；`logic.ts`（`proxyEligible` / `validatePriceCap` / `autoPick` / `manualPick` 接受 null）；`coreParams.ts`（参数页保存不冲掉封顶） | `a24Caps.test.ts` + 既有 `logic.test.ts` / `ModelsPage.test.tsx` / `auditHonesty.test.tsx` |

> **A24 三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `agent.ts` / `llm.ts` / `paramsSnapshot.ts` / `types.ts` / `shared/proxyAccounting.ts` / `electron/llmGateway.ts` / `electron/main.ts` / `web/hostLlm.ts` / `web/models/*` / `web/params/coreParams.ts` + 2 个新测试文件。全量 `vitest run --maxWorkers=1` **205 文件 / 2440 例全绿**（A29 基线 203 文件 → +2 文件；期间一次原生崩溃 `0xC0000409`，按 A27 同口径重跑一次即全绿，非断言失败）；`npm run typecheck` 两工程 0 错；oxlint **0 warnings / 0 errors**；`check:no-demo` 通过；`npm run build` + `build:electron` 通过。既有行为钉住：模型页 simulate/审计渲染、参数页保存、`llmHonesty`/`refine` 精炼口径、`coreSimulateAuto(0.01, 2)` 显式传参用例均在全量中通过。
> **B·效果验证**：AC 逐条 → `a24.test.ts`（6 例）+ `a24Caps.test.ts`（6 例）+ `llmGateway.test.ts`（含新增 2 例）。**状态真的变了**：未设置快照 → 低价源不入选且审计原因是「price_cap 未设置」（不再是 0.01 判定）；写入快照 0.03 → 真实路由命中 `cheap-x` 并落 `llm_proxy`；账本 seed ¥2.0 + `cost_cap=2` → 本次回退且 reason 含「成本封顶 2.00」；`usage=100` + 单价 3 → `cost=0.0003`；无 usage → `tokens/cost=null`；模型页 `coreSimulateAuto()` 无参读同一快照。**反向断言**：空值/NaN/-1 → 未设置；值未变 → 不写快照；参数页再保存不冲掉封顶；24h 窗口外花费不计入 `used`。
> **C·变异验证（两次代码级变异，均原样还原）**：① `agent.write` 把 `caps.price_cap/cost_cap` 换回写死的 `0.01/2` → `a24.test.ts` **6/6 全红**（原因断言不再出现「price_cap 未设置」）；② `usedToday` 改回 `0`（进程内计数语义）→ usedToday 用例 **1 红**（`llm_fallback` 缺失 / 成本封顶不再触发）→ 还原后 3 个 A24 相关文件复绿。C2 矩阵：未设置/0/0.03/NaN/-1、usage 有/无/单价有/无、24h 内外、参数页交叉保存 —— 全部明确断言。未做 C3（本提交含代码）。

### 批次48 A25：监控页宿主 Agent 下拉真实化（2026-11-06）

> 动因（P2-1）：`src/web/monitor/options.ts` 曾写死 `AGENT_OPTIONS = ['all','coder-01','writer-02','sync-00']`，与真实账本无关；e2e 用例还把「空账本 4 个选项」当成「来自真实宿主清单」。现改为只由账本派生，空账本只留「全部」。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 选项派生纯函数 | `src/web/monitor/options.ts`：`ALL_AGENTS_OPTION` + `agentOptionsFromLedger(alerts, createdBy)`（告警 `agent` 字段 + 记忆 `created_by_agent`；trim、去空、去重、排除 `all`、字典序，`all` 恒在首位） | `src/web/monitor/__tests__/a25AgentOptions.test.tsx`（空账本 / 去重排序 / 页面两项） |
| 页面接真 | `src/web/monitor/useMonitorReal.ts`：`RealMonitor.agentOptions` 由 `loadRealMonitorData` 用同一份 `mems`/`alerts` 实算；`MonitorPage.tsx` 渲染 `real?.agentOptions ?? ['all']`，`all` 显示为「全部」 | 同上 + 既有 `MonitorPage.test.tsx`（mock 缺字段回落 `['all']` 仍通过） |
| e2e 口径修正 | `e2e/monitor.spec.ts`：用例名改为「选项由真实账本派生，空账本只保留「全部」」，断言 1 项、含「全部」、不含 `sync-00`/`coder-01` | e2e 依赖 dist + 浏览器栈，本环境未执行；口径已由单测钉住 |

### 插件「导出当前对话」必失败：MV3 Service Worker 没有 `URL.createObjectURL`（2026-11-16）

> 动因：用户实测在插件弹窗点「导出当前对话」→ 必然失败，刷新对话页后仍然失败。原代码把任何异常都吞成一句「页面结构可能有变化」，指向了完全错误的方向（用户据此反复刷新页面，永远无效）。

| 项 | 代码落点 | 测试 |
|---|---|---|
| 下载改 `data:` URL（根因修复） | `browser-extension/webchat-exporter/background.js`：`downloadMarkdown` 原先 `URL.createObjectURL(new Blob(...))` —— Chrome MV3 的 Service Worker 全局**已移除 `createObjectURL`**，调用即 `TypeError`。改为 `'data:text/markdown;charset=utf-8;base64,' + toBase64Utf8(md)`；`toBase64Utf8` 用 `TextEncoder` + 0x8000 分块 `String.fromCharCode.apply` 防爆栈后 `btoa`（中文 3 字节 → base64 4 字符，优于百分号编码 9 字符）；`MAX_DATA_URL_LENGTH = 1900000` 提前给「本次对话内容过大」人话而非静默失败 | `src/electron/__tests__/webchatExtensionBackground.test.ts`（8 例，`vm.createContext` 造 MV3 环境） |
| 错误原因不再被吞 | 同文件 `errText(e)` 优先读 `chrome.runtime.lastError.message`；`askTab()` 把「内容脚本没注入」（`Receiving end does not exist` / `Could not establish connection`）与「读取页面失败」拆成两条不同人话——前者明确要求「刷新对话页后重试」；下载被拒时带真实原因与文件大小 | 同上（3 例专测文案分流） |
| 弹窗侧同样读真因 | `popup.js`：`call()` 在回调里读 `chrome.runtime.lastError` 并 reject（原先忽略 → 恒给「扩展后台未响应」）；`GET_STATUS` 失败提示「在扩展管理页点『重新加载』可恢复」 | 无独立单测（薄壳，逻辑全在 background） |
| 批量导出计数修正 | 同文件：`skipped` 只在 `out.unchanged` 时累加，其余计入 `failed` 并收集 `reasons`；`failed > 0 && reasons.length > 0` 才拼「原因：…」 | 同上（批量列原因用例） |
| 版本号必须跟 | `manifest.json`：`0.1.0` → `0.1.1`（内容变了但清单不变时浏览器不会重载扩展，用户装新包仍是旧代码） | — |
| 插件目录随包下发 + 幂等同步 | `src/electron/webchatExtensionCopy.ts`：`ensureStableExtensionDir({sourceDir, targetDir, list?})` 由六个文件的硬编码清单改为**递归整棵复制**（`walkFiles`，相对路径统一 `/`），逐文件字节比对，内容一致不写盘；`main.ts` 的 `webchatExtensionDir()` 指向 `<数据根>/webchat-extension`，并在**启动时同步一次**（失败只记 `webchat-extension-copy-failed` warn，不阻塞启动）——否则「插件修好了但浏览器里还是旧副本」 | `src/electron/__tests__/webchatExtensionCopy.test.ts`（6 例，含「源里多出的文件也会复制」） |

> **口径**：① MV3 Service Worker 里**没有 `URL.createObjectURL`**，这是硬约束，不是环境偶发——凡是要在后台造文件，只能走 `data:` URL 或走 `chrome.downloads` 之外的落盘通路。② **「内容脚本没注入」与「页面结构变了」是两件不同的事**，装/更新插件后必须刷新对话页，文案必须分开，否则用户会按错误方向反复刷新。③ 单条 `data:` URL 有长度上限（实测约 2MB），超限要提前说人话。④ 插件是纯浏览器脚本不能 import 应用侧 ESM，站点词表允许两份实现、不允许两份真相——测试**直接读插件 `core.js`** 解析 `SITES` 与 `shared/webchatSites.ts` 逐 key/label 比对。
> **三道闸门证据（按 `specs/开发纪律_三道闸门.md` §4）**：
> **A·影响面回归**：影响面 = `background.js` / `popup.js` / `manifest.json` / `webchatExtensionCopy.ts` / `main.ts`（启动即同步）+ 新增 `webchatExtensionBackground.test.ts`。全量 `vitest run` **298 文件 / 3565 例全绿**；`npm run typecheck` 两工程 0 错；oxlint **0 warnings / 0 errors**；`check:no-demo` 通过（410 文件 / 26 判据 / 0 命中）；`code:index --write` 刷新 **416 源文件 / 148 文档** 且 `--check` 一致。
> **B·效果验证**：`vm.createContext` 造出「像 MV3 Service Worker 的环境」，其中 **`URL` 故意不提供 `createObjectURL`**（用 `SandboxURL` 包 Node `URL`，而非直接给 Node 的 `URL`——Node 18+ 自带 `createObjectURL` 会让旧代码假通过）；其中一个用例专门断言「本沙箱确实没有 createObjectURL」作为前提。**状态真的变了**：导出成功路径产出 `data:text/markdown;charset=utf-8;base64,` 且中文 round-trip 无损坏；内容脚本未注入 → 文案含「刷新对话页」且**不含**「页面结构可能有变化」；下载被拒 → 带 `net::ERR_INVALID_URL` 真因；无新增 → 不写文件且计 `skipped`。
> **C·变异验证**：**C1 一处代码级变异**——把 `downloadMarkdown` 改回 `URL.createObjectURL` → **3 例红灯**（导出成功路径 / 中文不坏 / 前提用例），原样还原后复绿 + 全量复跑全绿。C2 矩阵：成功 / 内容脚本未注入 / 下载被拒 / 内容脚本回原因 / 无新增 / 非支持站点 / 批量列原因 —— 七态全部明确断言。

### 「立即采集」被误报「宿主桥不可达」：3 秒探测窗口掐死 4 秒长任务（2026-11-16）

> 用户实测（截图红框）：卡片底部显示「**采集未执行：宿主桥不可达（父窗口未安装桥或非同源）**」。
> 日志铁证（`%APPDATA%\MultiAgent Memory\actions.log`）：
> ```
> 14:23:39.735 [error] [host:collector:triggerNow] {"via":"bridge","ms":3004,"error":"宿主桥不可达（父窗口未安装桥或非同源）"}
> 14:23:40.749 [info]  [ipc:collector:triggerNow]  {"ms":4013}
> ```
> 同一页面 `webchatExt:get` / `chatExports:sites` 经桥都是 **6~24ms**（桥本身完全正常）。真实情况是：采集**服务端跑了 4013ms 才返回**，而客户端桥在 **3004ms** 就放弃 —— 把「超时」说成了「父窗口没装桥」，用户据此以为插件没装好，实际采集已经跑完入库。

| 项 | 代码落点 | 测试 |
|---|---|---|
| 两段式桥协议（根因修复） | `src/desktop/hostBridge.ts`：`handleBridgeMessage` 校验通过后**先回受理回执** `{[RES]:{id, ack:true}}` 再 `executeOnce`；`callViaParent` 收到 ack 即 `clearInterval` 停止重发，转入 `ACCEPTED_WAIT_MS = 180_000` 长等待，只有「连 ack 都没收到」才判「宿主桥不可达（父窗口未安装桥或非同源）」 | `src/desktop/__tests__/hostBridge.test.ts`（25 例，含 2 例新增） |
| 「已受理但没结果」文案分离 | `hostBridge.ts` 导出 `HOST_ACCEPTED_ERROR_PREFIX = '宿主已受理'`（单一真源）；`WebChatExportCard.tsx` 按此前缀把「采集根本没开始」与「采集已在跑、只是结果没取回」分成两句人话 | 同上 + `WebChatExportCard.test.tsx`（27 例，含 1 例新增） |

> **口径**：① 桥的 3 秒窗口只该用来判断「父窗口在不在」，不该用来判断「任务做没做完」——两件事必须分开计时。② 收到 ack 后**停止重发**：父窗口已经在做了，重发只是白跑（也顺带避免长任务跨过 `DEDUPE_TTL_MS` 后被重复执行）。③ 界面不得把「已受理超时」说成「采集未执行」，否则用户会重复点击。
> **三道闸门证据**：
> **A·影响面回归**：影响面 = `hostBridge.ts`（协议 + 客户端等待）+ `WebChatExportCard.tsx`（错误文案前缀）+ 两个测试文件。全量 `vitest run` **298 文件 / 3568 例 0 失败**（上一轮 3565 → +3）；`typecheck` 两工程 0 错；oxlint **0 warnings / 0 errors**（774 文件）；`check:no-demo` 通过；`code:index --write` 416 源文件 / 148 文档。既有行为钉住：`hostLog` 的 fire-and-forget 转发、同 id 去重只执行一次、targetOrigin 绝不为 `*`、非同一来源消息被忽略 —— 全部仍在全量中通过（相关计数断言已同步为「ack + 结果」两段）。
> **B·效果验证**：新增「长任务：先收回执 → 停止重发，越过 3 秒仍能拿到真实结果」——用假定时器推进 4 秒，断言重发次数**不再增长**且最终 resolve 到 4 秒后才到的那份真实结果（正是 4013ms 事故的形状）；新增「受理后一直没结果 → 报『宿主已受理…』而不是『父窗口没装桥』」。**反向断言**：连 ack 都收不到时仍然在 3 秒判「宿主桥不可达」（原用例保留），说明这次放宽没有把「真没装桥」也一起放过去。
> **C·变异验证（3 次，均原样还原）**：① 服务端不回 ack → **2 红**（ack/结果两段计数断言）；② 收到 ack 后不停重发 → **2 红**，核心用例报 `expected 13 to be 1`（重发了 12 次）；③ 界面恒说「采集未执行」→ **1 红**（新文案用例）。还原后 52 例定向 + 全量 3568 例复绿。

### 插件导出改为「直推本机」：不再依赖浏览器下载目录（2026-11-16）

> 用户实测（截图）：导出「成功」了—— `C:\Users\LHQ\AppData\Local\Temp\20261116-222305.md`（15156 B，22:23:20）。但采集仍然 0 条。
> 铁证链：
> 1. QQ 浏览器自己的下载库 `qb_file_dl_record_v1.db` 的 `dl_record` 第 45 条 = `C:\Users\LHQ\AppData\Local\Temp\20261116-222305.md` —— 文件确实是我们的插件产出的（文件名正是 `core.fileNameFor` 的 basename）。
> 2. 插件请求的路径是 `<下载目录>/chat-exports/<站点>/<时间戳>.md`，QQ 浏览器把 **`chat-exports/<站点>/` 两层子目录整个剥掉**，文件甩进 `%TEMP%` 根。
> 3. 系统默认下载目录其实是 `E:\下载`（注册表 `User Shell Folders\{374DE290-…}`），而应用扫的是 `C:\Users\LHQ\Downloads\chat-exports`（默认值，空目录）。三处互不相干。
> 结论：只要还依赖「浏览器下载目录」，就永远在给各家浏览器的下载策略打补丁 → 改为**插件直推本机、由应用自己落盘**。

| 项 | 代码落点 | 测试 |
|---|---|---|
| 本机接收端 | `src/electron/webchatIngest.ts`：`POST /export`（Bearer 鉴权 + 站点白名单正则 + 客户端文件名一律不采信、由服务端生成 + 同名加 `-1` 不覆盖 + 8MB 上限 + CORS 预检）、`GET /ping`；只监听 `127.0.0.1` | `src/electron/__tests__/webchatIngest.test.ts`（11 例：401 / 穿越 / 空正文 / 落盘 / 冲突 / 目录读失败 / HTTP 预检-413-405-404 / runtime.json） |
| 端口与令牌下发 | `main.ts`：`WEBCHAT_INGEST_PORT = 8206` + 冲突 `+1` 探测（最多 9 次）；令牌持久化在 `<数据根>/webchat-ingest.json`；启动时把 `{port, token}` 写进插件目录的 `runtime.json`（0600）—— 插件不用猜端口 | 同上（`writeWebchatRuntime`） |
| 插件三级交付 | `background.js`：`readRuntime()`（`fetch(chrome.runtime.getURL('runtime.json'))`，成功缓存 30s / 缺失只缓存 5s）→ `postToHost()` → 失败才 `downloadToBrowser()` 兜底；返回 `{via:'host'|'downloads'}`，弹窗据此说清「文件到底在哪」以及「为什么没走本机」 | `webchatExtensionBackground.test.ts`（11 例：直写不碰下载目录 / 令牌失效回退带真因 / 无 runtime.json 回退 / 原有 8 例） |
| manifest | `version 0.1.1 → 0.2.0`，`host_permissions` 增加 `http://127.0.0.1/*`（MV3 里 fetch 本地端口需要它） | 插件测试读真实 manifest |
| 文案 | 卡片顶部说明改为「直接写进下面的「导出和同步目录」；本机服务没启动时插件会兜底存到浏览器下载目录」；②提示「会直接写进…」 | `WebChatExportCard.test.tsx`（31 例） |

> **口径**：① **落点由应用决定，不由浏览器决定** —— 这是本次根治的核心；下载目录只作为「应用没启动」时的内容兜底，且必须告知用户「这份可能采不到」。② **绝不信客户端文件名**：路径穿越风险从源头消掉（站点点名走 `^[a-z0-9_-]{1,40}$`，与采集侧同一判据）。③ `runtime.json` 由应用每次启动写入，插件每次导出现读（30 秒缓存）→ 端口变化/令牌轮换都不需要用户手动改配置。④ 本机服务没起来时**内容绝不能丢**（回退下载），但**不能假装成功**（消息里带真实原因）。
> **三道闸门证据**：
> **A·影响面回归**：影响面 = `webchatIngest.ts`（新）+ `main.ts`（import/常量/启动接线）+ `background.js`（交付链重写）+ `manifest.json` + 卡片文案 + 2 个测试文件。全量 `vitest run` **299 文件 / 3584 例 0 失败**（上一轮 3570 → +14）；`typecheck` 两工程 0 错；oxlint **0 warnings / 0 errors**（776 文件）；`check:no-demo` 通过（411 文件）；`code:index --write` **417 源文件 / 148 文档**。既有行为钉住：插件原有 8 例（含「SW 确实没有 createObjectURL」前提、内容脚本没注入的文案分流、批量导出列入失败原因）全部仍绿，只是「导出成功」断言从「已导出…」改为「改存到浏览器下载目录…」（兜底路径的如实描述）。
> **B·效果验证**：**状态真的变了** —— 有 `runtime.json` 且 POST 200 时 `chrome.downloads.download` **一次都没被调用**（`expect(downloads).toHaveLength(0)`），POST 的 body 里 site/markdown 完整；HTTP 层真起端口：预检 204 + `Access-Control-Allow-Origin: *`、`/ping` 通、带令牌 POST 后文件真的落在 `<导出目录>/<站点>/<时间戳>.md` 且内容逐字一致；401/413/405/404 各自可辨。**反向断言**：令牌失效 → 回退下载且消息带「令牌无效」原文；无 `runtime.json` → 回退且说明原因；同一秒两次导出 → 第二个文件加 `-1`，绝不覆盖已采过的文件。
> **C·变异验证（2 次，均原样还原）**：① 插件改成「跳过本机直写」→ **2 红**（直写用例 + 令牌失效回退带真因用例）；② 应用侧去掉 token 校验 → **2 红**（401 用例 + HTTP 层无令牌用例）。还原后 22 例定向 + 全量 3584 例复绿。

> **A25 三道闸门证据**：
> **A·影响面回归**：影响面 = `web/monitor/{options,useMonitorReal,MonitorPage}.tsx` + `e2e/monitor.spec.ts`。全量 `vitest run --maxWorkers=1` **206 文件 / 2444 例全绿**（A24 基线 205/2440 → +1 文件 / +4 例）；`typecheck` 两工程 0 错；oxlint **0/0**；`check:no-demo` 通过；`build` + `build:electron` 通过。
> **B·效果验证**：空账本 → 下拉 **1 项「全部」**，不再出现占位 agent；账本有 `sync-00` → 选项 `['all','sync-00']` 且可选中、命中 0 条并显示诚实空态；`agentOptionsFromLedger` 对空白/重复/`all` 混合输入给出确定排序。**反向断言**：显式断言不含 `sync-00` / `coder-01`（防止占位名回潮）。
> **C·变异验证**：把 `agentOptionsFromLedger` 改回旧常量 `['all','coder-01','writer-02','sync-00']` → `a25AgentOptions.test.tsx` **3/4 红**（空账本、合并排序、页面下拉），还原后复绿。C2 边界：空数组 / 空白串 / undefined / 重复名 / `all` 混入。未做 C3。

### 批次48 A26：检索项目范围（2026-11-06）

> 动因（P2-4）：`coreEngine` 原先只取 `listProjectIds()[0]` 做单项目召回，多项目账本下**静默丢弃其它项目命中**。现增加项目选择器，默认「全部项目」，多项目逐项召回后合并；单项目场景行为不变。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 多项目召回合并 | `src/web/retrieval/coreEngine.ts`：`ALL_PROJECTS_SCOPE='all'`；`coreEngine(..., projectScope='all')` 对 `all` 走全部真实项目（空账本回落 `DEFAULT_PROJECT_ID`），逐项目 `ma.recall` 后按 `mem_id` 去重合并、`sortHits` 统一排序；payload = 各项目之和，`evidence_thin` = 任一项触发补查后的合并口径 | `src/web/retrieval/__tests__/a26Projects.test.tsx`（默认 all 两项目都命中 / 显式非首项目只命中自身 / 单项目 all≡指定） |
| 项目选择器 | `src/web/retrieval/QueryBar.tsx`：`QueryBarValue.project?` + `projects` 属性 + `data-testid="q-project"`（首项「全部项目」）；`useRetrieval.search(..., projectScope)`；`RetrievalPage.tsx` 挂载时 `listProjectIds()` 回填、检索传 `qv.project ?? 'all'` | 同上（默认 selected=all、切换回调带 project） |
| 项目清单口径 | `src/web/shared/kernelProjects.ts`：`listProjectIds()` 排除内部 `P_SYSTEM`（参数快照等 preference 不进用户项目选择器） | `a26Projects.test.tsx`（P_SYSTEM 不进清单） |

> **A26 三道闸门证据**：
> **A·影响面回归**：影响面 = `retrieval/{coreEngine,useRetrieval,QueryBar,RetrievalPage}` + `shared/kernelProjects.ts`（项目清单被写页/记忆页/日志页共用，排除 `P_SYSTEM` 对它们只是少一个内部项）。全量 `vitest run --maxWorkers=1` **207 文件 / 2450 例全绿**（A25 基线 206/2444 → +1 文件 / +6 例；首次运行再次遇到原生崩溃 `0xC0000409`，按 A27 口径重跑一次全绿，非断言失败）；`typecheck` 两工程 0 错；oxlint 0/0；`check:no-demo` 通过；`build` + `build:electron` 通过。既有 `components.test.tsx`（16 例）与 `coreEngine.realdata.test.ts`（4 例）全绿，未改其断言。
> **B·效果验证**：两个项目各有「缓存 TTL」记忆时，默认检索**同时返回 300s 与 600s 两条**（证明不丢其它项目命中）；显式选 `P-b` 只回 600s；单项目账本下 `all` 与显式选择命中集合完全一致（`memory_id` 数组相等）；选择器默认值 = `all`、首项文案「全部项目」、切换回调携带 `project`。**反向断言**：显式断言不含另一项目内容。
> **C·变异验证**：把 `scopes` 改回旧式 `[projects[0] ?? DEFAULT_PROJECT_ID]` → `a26Projects.test.tsx` **1 红**（默认 all 只剩首个项目命中），还原后 4 文件 46 例复绿。C2 边界：空账本 / 单项目 / 两项目 / 显式非首个项目 / 内部 `P_SYSTEM` 混入。未做 C3。

### 批次48 A28：模型配置按租户（2026-11-06）

> 动因（P3-1）：`mam.modelConfig.v1` 是单机全局 key，同一浏览器切换租户/用户会串用别人的向量模型与用途配置。现按租户/用户加维度，旧 key 一次性迁移，空租户回退缺省。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 租户维度 key | `src/web/models/modelConfig.ts`：`tenantStorageKey()` = `mam.modelConfig.v1:e=<ent>:t=<team>:u=<user>`（`encodeURIComponent`）；身份读 `mam.tenant.v1`（与 `kernel.getTenant` 同源，只读避免循环依赖）；三元组全空 → 回退旧 key | `src/web/models/__tests__/a28Tenant.test.ts`（key 形状 / 租户隔离 / 空租户） |
| 旧 key 一次性迁移 | `readModelConfig()`：租户 key 无数据 → `migrateLegacyIfNeeded` 复制旧值并删除旧 key；租户 key 已有数据时不动旧 key、不覆盖 | 同上（迁移并删旧 / 切租户不二次迁移 / 已有数据不覆盖） |
| 读写与清理 | `writeModelConfig` 写当前租户 key；`clearModelConfig`（测试辅助）清旧 key 与全部租户维度 key | 同上（clear 后无残留） |

> **A28 三道闸门证据**：
> **A·影响面回归**：影响面 = `web/models/modelConfig.ts` + 所有经 `readModelConfig` 的模型页状态（`ModelsPage.tsx`、`configuredVectorDim` 内核装配、`coreModels` 保存）。全量 `vitest run --maxWorkers=1` **208 文件 / 2456 例全绿**（A26 基线 207/2450 → +1 文件 / +6 例；其间连续两次原生崩溃 `0xC0000409`、第三次通过，均非断言失败——该不稳定性即 A27 的治理对象）；`typecheck` 两工程 0 错；oxlint 0/0；`check:no-demo` 通过；`build` + `build:electron` 通过。既有模型页/配置用例（`ModelsPage.test.tsx` 7 例、`coreModels.test.ts` 12 例）全绿未改断言。
> **B·效果验证**：租户 A 写入后切租户 B 读为 null（不串读），切回 A 原样读回；旧 key 有值 + 租户 key 为空 → 首次读取迁移并删除旧 key，之后切 B 也拿不到；租户 key 已有值时旧 key 保持不动；无租户身份时 key = 旧 key 且读写正常。**反向断言**：迁移后旧 key 必须为 null、B 必须 null、已有数据不被旧值覆盖。
> **C·变异验证**：`tenantStorageKey()` 改回常量 `mam.modelConfig.v1` → `a28Tenant.test.ts` **4/6 红**（key 形状/隔离、迁移删旧、切租户、已有数据不覆盖），还原后 6 例复绿。C2 边界：空租户 / 单租户 / 两租户切换 / 旧 key 有值/无值 / 租户 key 已有值。未做 C3。

### 批次48 A27：全量测试门禁稳定化（2026-11-06，D2=S1）

> 动因（P2-3）：全量 `vitest run --maxWorkers=1` 在单进程内跑 200+ 文件，A24/A26/A28 期间多次原生崩溃 `0xC0000409`（STATUS_STACK_BUFFER_OVERRUN）——既不可复现定位，又逼人「重跑一次」；此前没有任何书面口径，重跑会连断言失败一起吞掉。

| 能力 | 代码落点 | 测试/证据 |
|---|---|---|
| 4 分片串行 | `tools/test-gate.mjs`：逐片 `spawn` 本地 `node_modules/vitest/vitest.mjs run --maxWorkers=1 --shard=i/N --reporter=json --outputFile=<片报告>`；片数默认 4（`--shards=N` 可调 1–8） | `npm run test:gate` → 4 片 **52+52+52+52 文件 / 2456 例全绿**，总耗时约 66s |
| 仅 0xC0000409 重试一次 | `classifyAttempt` 判定顺序固定：先看 JSON 报告（有 failed test/suite → `assertion-fail` 立即判红）→ 再看退出码/崩溃码（`0xC0000409` = 3221226505 / -1073740791，或 stderr 命中该码 → `crash` 允许重试一次；重试后仍崩溃判红） | 自检 `MAM_TEST_GATE_SELFTEST_CRASH="1:once"` → 第 1 次崩溃、重试通过（重试 1 次）；`"1:twice"` → 重试后仍判红（不无限重试） |
| 断言失败绝不重试/不吞 | 报告 `numFailedTests > 0` 或 `numFailedTestSuites > 0` → 直接失败，`retries=[]`；无报告且非崩溃码（过滤零命中 / unhandled error / 报告全绿但非 0 退出）一律判红不重试 | 注入真实失败用例（`expect(1+1).toBe(3)`）→ 门禁 **exit=1、失败 1 例、重试 0 次**，`summary.json.failedTests` 记录用例名 |
| JSON 报告留档 | 每片 `test-results/test-gate/<runId>/shard-<i>-a<n>.json` + `summary.json`（状态/分片/重试/失败用例名/耗时；重试保留两轮报告） | `summary.json` 实跑产物 |

> **A27 三道闸门证据**：
> **A·影响面回归**：影响面 = 新增 `tools/test-gate.mjs` + `package.json` 的 `test:gate` 脚本 + `specs/开发纪律_三道闸门.md` A2 口径；不改任何生产代码与既有测试。**新门禁全量 = 208 文件 / 2456 例全绿、重试 0 次**（与 A28 基线同口径同数字，证明分片未漏测/重复测：52×4 = 208）；既有 `npm test`（单进程 vitest）保留不变；`typecheck` 两工程 0 错；`oxlint tools/test-gate.mjs` 0/0；`check:no-demo` 通过；`build` + `build:electron` 通过。
> **B·效果验证**：① 正常全量 → 4 片全通过、`totals = 208 文件 / 2456 例`、`retries=[]`；② 注入真实断言失败用例 → **门禁判红且 `retries=[]`**（证明不重试、不吞，`summary.json` 里 `failedTests` 带用例全名）；③ 自检崩溃一次 → 重试 1 次后通过（`retries=[{shard:1, reason:'0xC0000409'}]`）；④ 自检崩溃两次 → 重试 1 次后判红（证明只重试一次、不无限重试）；⑤ 过滤零命中（`no-such-test-file-xyz`）→ 报告 0 例、判红且不重试。**（②③④⑤ 均为实机跑出，非纸面推断）**
> **C·变异验证**：C1 把「有 failed test/suite → assertion-fail」改成 `return 'pass'`（吞掉断言失败）→ 同一注入失败用例的门禁**变绿且 `totals.failed=1`**（防线失效被肉眼可见地证明）→ 原样还原后再跑同一用例 → **exit=1、判红、重试 0** 复绿。C2 输入矩阵：无报告非崩溃（过滤零命中）/ 有报告断言失败 / 模拟崩溃一次 / 模拟崩溃两次 / 报告全绿但非 0 退出 —— 分类结果逐一断言（前两类判红不重试、中两类只重试一次、最后一类判红不重试）。
> **已知边界**：分片按 vitest `--shard` 的文件哈希分配，片间用例数不均（578/573/603/702）属正常；`0xC0000409` 本身未能在本环境按需复现，重试分支用自检开关验证（`MAM_TEST_GATE_SELFTEST_CRASH`，只影响指定分片的第一/两次尝试，不改判据）。

### 批次48 A30：演示页与生产产物（2026-11-06，D3=b）

> 口径（P3-3）：**保留** inline 演示页与悬浮覆盖层，但**强制演示标识**（页面显著位置标明为演示）、**不进入主导航**；生产构建可达但必须带标识。演示页数据仍取自本机真实账本，标识只声明「形态演示、非正式功能入口」，不谎称数据造假。
>
> **⚠️ 批次59（2026-11-11）已作废**：用户决定 REQ-004 整体作废，本节所述演示页与悬浮覆盖层**已删除**
> （含 5 条 `floatAttribution:*` IPC 与 Overview 悬浮层按钮）。下表保留为**历史验收证据**，其中文件路径
> 均已不存在；原 §2.1「命中片段定位」能力改由 `recall_memory` 回显承载，
> 见 [tasks/RECALL-HIGHLIGHT.md](tasks/RECALL-HIGHLIGHT.md)。**请勿据本节恢复旧实现。**

| 能力 | 代码落点 | 测试/证据 |
|---|---|---|
| 强制演示标识（演示页） | `src/web/shared/DemoBadge.tsx`（`data-testid="demo-badge"`、`role="note"`）；`src/web/InlineAttribution/inlineAttributionEntry.tsx` 首屏渲染 `<DemoBadge />`（在登录门禁/数据加载之外） | `a30DemoBadge.test.tsx`（2 例）、`a30InlineDemoBadge.test.tsx`（2 例：首屏可见；`#root` 缺失显式抛错） |
| 强制演示标识（浮层） | `src/web/InlineAttribution/floatEntry.tsx` 在拖拽条下渲染 `<DemoBadge compact />`（280px 窗宽紧凑形态） | `floatEntry.test.tsx` 增加断言：`demo-badge` 含「演示（DEMO）」 |
| 不进主导航 | `src/web/overview/Overview.tsx` 的 `VIEWS` 移除 `inline` 项（17 → 16 个已落地视图）；顶部说明去掉 `REQ-004 内联标识`；悬浮层按钮改名「🧠 悬浮标识层（演示）」并补 title | `a30DemoNav.test.tsx`（3 例：导航项不含内联标识、计数 16、按钮显式标注演示）；`e2e/overview.spec.ts` 改为断言主导航无该项 |
| 生产构建可达且带标识 | 两个 HTML 入口保留在 vite inputs，`vite build` 产出 `dist/inlineattribution.html`、`dist/floatattribution.html`；`e2e/overview.spec.ts` 直接 `goto` 演示页并断言 `demo-badge` 可见且含「演示页（DEMO）」 | 构建产物清单含两页；`Get-ChildItem dist/assets -Filter *.js` 命中「演示页（DEMO）」/「形态演示，非正式功能入口」 |

> **A30 三道闸门证据**：
> **A·影响面回归**：影响面 = 新增 `DemoBadge.tsx` + 3 个测试文件；改 `inlineAttributionEntry.tsx`、`floatEntry.tsx`、`Overview.tsx`、`e2e/overview.spec.ts`。**全量门禁 `npm run test:gate` = 211 文件 / 2463 例全绿**（53/53/53/52 文件，580/576/609/698 例）。typecheck 两工程 0 错；`oxlint` 603 文件 0/0；`check:no-demo` 337 文件 21 判据 0 命中（演示标识用「演示」而非被禁的伪造口径词）；`build` + `build:electron` 通过，`dist/` 含 `inlineattribution.html`、`floatattribution.html`，产物 JS 内含演示标识文案。
> **B·效果验证**：① 单元/组件：标识在演示页首屏（登录门禁外）与浮层紧凑形态均可见；② 主导航：`.nav .item` 不含「Agent 界面内联标识」，计数 16，`REQ-004` 不再出现在顶部说明；③ 生产构建：两页产物存在且打包 JS 命中演示标识文案；④ e2e 断言（真浏览器，本机未跑：需 dist + 浏览器）——直接 goto 演示页要求 `demo-badge` 可见并含「演示页（DEMO）」；⑤ **A27 门禁实机复验**：本次全量第 4 片首跑真出现原生崩溃 `0xC0000409`（exit=3221226505，无 JSON 报告），门禁按口径**重试一次**后 52 文件 / 698 例通过，`summary.json` 记 `retries=[{shard:4, reason:'0xC0000409'}]`。
> **C·变异验证**：C1-a 删除浮层 `<DemoBadge compact />` → `floatEntry.test.tsx` **1 红**；C1-b 把 `inline` 视图加回 `VIEWS` → `a30DemoNav.test.tsx` **2 红**（导航项与计数）；C1-c 删除演示页入口的 `<DemoBadge />` → `a30InlineDemoBadge.test.tsx` **1 红**。三处均原样还原后 4 文件 / 11 例复绿。C2 边界：`#root` 缺失显式抛错、无 preload 桥仍显示标识、浮层紧凑形态不省略演示文案。
> **已知边界**：`floatattribution.html` 是独立透明窗（依赖 preload 桥），浏览器直开只显示「桥缺失」占位 + 演示标识，属既有诚实降级，未改；e2e 真浏览器路径本机未执行，逻辑已在 spec 中落定。

### 批次48 A31：厂商计费接入（2026-11-07）

> 口径（用户 2026-11-06 拍板 + 2026-11-07 裁定 A）：**逐字段 provenance**，不整块打标。余额只有真厂商端点成功才 `vendor_live`；日配额/单价厂商 API 一律不提供 → 模型页按引擎手工配置并持久化；单次 cost 只能是 `usage × 单价` 的推算值。适配器范围按现有 **13 个 preset** 落地（openai/anthropic 非 preset，暂不接入，矩阵如实记录）。A31-a 的实测矩阵见 `specs/A31-BILLING-MATRIX.md`（不写产品代码）。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 条款/归一化/文案（单一真源） | `src/shared/billing.ts`：`ManualBilling` / `UNSET_MANUAL_BILLING` / `normalizeManualBilling`（空串不当 0）/ `billingProvenanceText`（四档文案 + openrouter `key_limit` 标注）/ `billingAmountText` / `estimateCallCostCny`；线上契约 `BillingEngineView` | `src/shared/__tests__/billing.test.ts`（归一化 / 四档文案 / key 限额标注 / 单次推算边界） |
| 厂商适配器 + 五级降级 | `src/electron/llmBilling.ts`：`BILLING_ADAPTERS`（deepseek `/user/balance`、kimi `/v1/users/me/balance`、siliconflow `/v1/user/info`、openrouter `/key`+`/credits`；6 家云端 `no_endpoint` 不发 HTTP；本机 3 家 `local_free`）+ `LlmBillingService`（TTL 10 分钟、`lastGood` 永不覆盖、401/403→manual、超时/5xx→stale、无凭据→manual） | `src/electron/__tests__/llmBilling.test.ts`（12 例：成功解析 / 401 降级 / stale 保留 as_of / no_endpoint 零请求 / 无凭据 / 本机 / **openrouter 普通 key 的 `total_credits:0` 不当余额** / management key 走 credits / TTL 与 force / 凭据槽） |
| 独立 billing 凭据槽 | `BILLING_CREDS_FILE='llm-billing-keys.json'`（`loadBillingCredentials` / `saveBillingCredential`，0600，与 `llm-keys.json` 同级）；`src/electron/dataRoot.ts` 迁移白名单补该文件；IPC `llm:billingKey` 仅管理员，日志只记「写/清」不记明文 | 同上（槽独立、空串清除）；`dataRoot` 迁移用例随既有测试 |
| 手工配置持久化（按引擎） | `src/electron/llmGateway.ts`：`LlmEngineConfig.billing: ManualBilling` + `LlmEnginePatch.billing`（合并写 `updatedAt`，全空归 null）+ `clampEngine` 归一 | `src/electron/__tests__/llmGateway.test.ts` 既有用例保持全绿 |
| IPC 通道 | `src/electron/ipcChannels.ts`（`llm:billing` / `llm:billingKey`）；`src/electron/main.ts` §6d：`llmBillingView(force)` 读配置 + 推理 key + 手工值；余额查询**不计 cost_cap、不写 llm_proxy 审计**；`src/electron/preload.ts` 暴露 `llm.billing/setBillingKey`；`src/desktop/hostBridge.ts` 方法表补两项 | 逻辑由单测覆盖；IPC 注册完整性由 `ipcChannels` 既有校验 |
| 模型页展示（A31-d） | `src/web/models/BillingPanel.tsx`（余额值 + provenance + 降级原因 + 凭据 keySet + 手工余额/日配额/单价）；`ModelsPage.tsx` 挂载拉取 / 手动刷新 / 保存手工值 / 保存凭据；审计回显 cost 文案改「usage × 单价推算，非厂商账单」；`src/web/hostLlm.ts` 视图类型补 `billing?`（缺省按未填） | 纯函数口径由 `billing.test.ts` 钉住；页面构建通过 |

> **A31 三道闸门证据（b/c/d 共用一份组合代码树；b 的 IPC 契约是 c/d 的前置）**：
> **A·影响面回归**：`typecheck` 两工程 0 错；oxlint **0/0**；`check:no-demo` 通过（新增文件无演示词，单价单位改用「¥/百万词元」以避 C02 规则）；`build` + `build:electron` 通过。
> **B·全量测试门禁**：`npm run test:gate` 4 分片全绿 **213 文件 / 2482 例**（基线 211/2463 → +2 文件 / +19 例），JSON 报告留档 `test-results/test-gate/<runId>/`。
> **C·变异验证**：把 openrouter 适配器的 `if (is_management_key !== true)` 短路成永不成立 → `llmBilling.test.ts` **2 红**（普通 key 走 key 限额、`total_credits:0` 不当余额），还原后复绿。C2 边界：空串/负值/配额 0 / 无凭据 / 无接口 / 401 / 5xx / 超时 / TTL 命中与 force / management key。
> **已知边界**：deepseek、kimi、siliconflow 的响应形状未经真实 key 验证（本环境无凭据），缺字段一律返 `error` 而非猜值；引擎级单价只用于引擎级展示与推算，`llm_proxy` 审计的 `cost` 仍按参数快照的全局单价计算（A24 口径未改），两者不一致时以审计的 `unit_price_cny_per_mtok` 为准，页面不冒充厂商账单。




### 批次51–53：工作台顶部布局校正 + 功能导航栏层级刻度（2026-11-09）

> 口径：用户三轮反馈收敛为 ① 品牌块（图标 + 记忆工作台）在标题栏**居中**；② 快速访问工具条**紧跟**「文件/编辑/视图/工具/帮助」之后（不是推到最右）；③ Ribbon 8 选项卡行下移到功能区下方；④ 导航栏最下面新增 L0–L6 层级刻度，标题**去掉 STRATA 英文**，列位与导航树对齐。刻度数字**一律接真实账本**，禁止写入定稿图里的示例值。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 顶部布局校正 | `src/web/shell/Workspace.tsx`（`.qa` 移到菜单项之后、`rib-spring`/`menu-scope` 后置、`.tb-left` 加 `data-brand-align="center"`、右键 `inQa` 判定保留）、`src/web/shell/theme.css`（`.titlebar` 居中、`.win-space` 绝对定位、下挂标签样式） | `src/web/shell/__tests__/workspace.test.tsx`「顶部布局：快捷按钮紧跟菜单项之后，品牌块在标题栏居中」 |
| 层级刻度数据（L0–L6 真实计数） | `src/web/shell/strataScale.ts`（`STRATA_LAYERS` 七档定义、`loadStrataScale`、`hasOriginal`、`countWithContent`）；L0 口径 = `has_l0`/行上信封/行上明文三者并集，与 `l0Split.decide` 同源 | `src/web/shell/__tests__/strataScale.test.ts`（7 例：定义 / 账本读失败 / L0 计数 / C2 空账本 / C2 历史行 / C2 非法类型 / 失败层口径） |
| 层级刻度渲染 | `src/web/shell/StrataScale.tsx`（失败层显式「读取失败」、数据源标注、重读按钮）、`src/web/shell/Workspace.tsx`（常驻加载 + 刷新复位 + 导航底部挂载）、`src/web/shell/theme.css`（`.strata-*` 列位对齐 `.tree-row`） | `workspace.test.tsx`「层级刻度：标题无 STRATA，L0–L6 七档接真实账本，失败层不当 0」「读取失败：如实报错，不渲染任何伪造计数」 |
| 维护索引 | `specs/code-index.generated.md`（`npm run code:index -- --write`） | `npm run code:index:check` |

> **批次51–53 三道闸门证据**：
> **A·影响面回归**：影响面 = 壳层 `Workspace.tsx` / `theme.css` + 新增 3 文件；未改动内核公开契约、`types.ts` 接口、TCP 8202 / HTTP 8204、存储序列化、审计格式、MCP 12 工具、各 iframe 页面。**全量门禁 `npm run test:gate` = 225 文件 / 2624 例全绿**（4 片首跑通过、失败 0、重试 0；报告 `test-results/test-gate/20261109-161351/`）。受影响套件单跑：`workspace.test.tsx` 46/46、`strataScale.test.ts` 7/7。`npm run typecheck` 两工程 0 错；`oxlint` 652 文件 0 warnings / 0 errors；`check:no-demo` 370 文件 26 判据 0 命中；`code:index -- --write` + `code:index:check` 通过（376 源码 / 120 文档）。既有行为回归用例：既有的 `loadLayerPanel` 口径套件 `layers.test.ts` 2/2 全绿（分层条只在分层页出现、失败层显示「读取失败」、浏览器内存账本标注，均未变）；右键上下文菜单、Ribbon 折叠/展开、主题切换、标签切换用例均保持全绿。
> **B·效果验证**：AC→用例映射：① 品牌居中 → `titlebar.dataset.brandAlign === 'center'` + 浏览器几何 `brandOffsetFromCenter=0`；② QAT 紧跟菜单项 → `qa.previousElementSibling === 最后一个 .menu-wrap`、`qaGapAfterMenu=7px`、`qaRightMargin=949px`（不再贴右）；③ 标签行下移 → `tabsAfterBody=true`、`tabCount=8`、折叠后标签行仍在；④ 层级刻度 → `inNav=true`、`afterTree=true`、七档 `L0..L6` 与层名逐项断言、标题 `层级刻度` 且 `hasStrataText=false`、列位 `strataMark=24=navIcon`、`strataLayer=44=navLabel`、分组缩进同为 `12px`。状态断言实测值：mock 账本下 `L0=7 / L1=2 / L3=读取失败 / L4=0`，浏览器内存账本下如实 `全 0` 并标注「浏览器内存账本（非本机库）」，重读按钮点击后 `rows=7` 恢复。端到端链路：`getStorage().listMemories({})` + `coreBrowse(L1–L6)` → `loadStrataScale()` → `StrataScale` → DOM；浏览器 `SCALE_CHECK PASS` / `ALIGN2_CHECK PASS` / `REFRESH_CHECK PASS`、浅深主题复验、`pageerrors=none`。诚实降级：账本读失败 → `status:'error'` 且不调 browse、不渲染任何行；某层 browse 返回 null / 抛错 → 该层 `count=null` 显示「读取失败」而非 0。
> **C·变异验证**：C1 共 5 个关键判定注入缺陷，均**指定测试红灯 → 原样还原 → 哈希一致** → 全量 225/2624 复绿：M1 `hasOriginal` 改 `return true` → `expected 6 to be 4` 红；M2 标题加回 `· STRATA` → `expected '层级刻度 · STRATA' to be '层级刻度'` 红；M3 `count == null ? '读取失败'` 改 `count ?? 0` → `expected '0' to be '读取失败'` 红；M4 删 `data-brand-align` → `expected undefined to be 'center'` 红；M5 弹簧误置于 QAT 之前 → `expected <span class="rib-spring"> to be <div class="menu-wrap">` 红。`grep` 复查无变异残留。C2 输入/状态变异矩阵：空账本 → 七档全 0 且标内存账本；历史行缺 `has_l0`/信封 → L0 为 0（向后兼容不猜）；非法类型（content 为 null/数字/空白、L0 字段为数字/null/字符串）→ 不计入且不崩溃；账本读失败 → error 且不 browse；browse null / 抛错 → 失败层而非 0；重复 mem_id → 去重；空白内容 → 不算有内容；组件 `data=null` → 「读取中…」、`status=error` → 报错且零行。全部如实空态或明确报错，无静默成功、无伪造计数。
> **已知边界**：浏览器直连静态服务时无主进程，刻度显示内存账本真实读数（本机当前为 0），不冒充本机持久库；桌面端接真库后显示真实条数。L0 计数按「账本里有原文的行」统计，不等于 L0 原数据库里密文信封的物理条数（拆库后两者一一对应，未拆库老行原文在行上），口径已写入 `title`。刻度的短名（密文/脱敏/摘要/要点/场景/边界/索引）按定稿图，内核正式层名保留在 `title` 与 `fullName` 字段，避免短名掩盖语义。


### 批次54：按参考图重排功能导航 IA + 真实动态角标（2026-11-09）

> 口径：用户再次贴出窄侧栏参考图并问「软件怎么没有和这个图片对齐」。经确认，上一轮「对齐」只做成了层级刻度与导航树的**列位对齐**（x=24 / x=44），未改导航树本身。本轮按用户选定口径执行：① 功能导航重排为**四组 17 项**，分组名 / 条目名 / 顺序 / 图标对齐图片；② 每项映射已落地的真实 HTML；③ 层级刻度仍固定在导航栏最下面；④ 角标**只读真实账本 / 接入后端**，绝不写死参考图里的 `1467 / 3 / 3` 示例数。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 四组 17 项信息架构 | `src/web/shell/views.ts`（`NAV` 重写为 工作台 / 记忆 / 连接 / 治理；`首页 / 写入 / 检索 / 监控 / 记忆库 / 层级管理 / 生命周期 / 净化生长 / 冲突裁决 / Agent 接入 / 大模型配置 / 同步中枢 / 全局参数 / 账号与安全 / 日志记录 / 审计日志 / 用户反馈`） | `src/web/shell/__tests__/views.test.ts`「批次54：功能导航严格按参考图四组 17 项」；`workspace.test.tsx`「DOM 为四组 17 项」；`e2e/shell.spec.ts` 右键导航树 / 标签条用例 |
| 新增三个真实页面映射 | `views.ts` `PageKey` / `PAGES` 补 `layered → memory-layered.html`、`dispute → dispute.html`、`feedback → feedback.html`（三者本就是 `vite.config.ts` 构建入口）；`login` / `setup` 保留真实页面但不进主导航 | `views.test.ts`「每个页面都指向仓库根目录的真实 HTML，且已登记为 vite 构建入口」「主导航覆盖全部真实页面（login / setup 例外）」；浏览器 `pageMap` 实测三个 iframe src |
| 动态角标（零演示数） | `src/web/shell/navCounts.ts`（`coreListMemories` / `coreConflicts` / `AgentOnboardClient.getCards` 并发 `allSettled`，失败项不写入或记 0）；`Workspace.tsx` `realNavCounts` + `mergedNavCounts` + 刷新/登录态重读；`NavTreeItem` 角标 `title` 写明来源，`count > 0` 才渲染 | `src/web/shell/__tests__/navCounts.test.ts`（4 例：真实读数 / C2 读取失败 / 后端显式关闭 / 空态为 0）；`workspace.test.tsx`「角标只显示真实读数，不出现参考图示例数」「角标读数为 0 或读不到时不渲染徽标」 |
| 旧深链与分层条兼容 | `Workspace.tsx`：`openMemoryTab('?tab=l0', …)` 由「记忆库」派生 L0 标签；`activeNav` 按 page+href 兜底回查，避免 Ribbon 派生 id 丢属性检查器标题；`showLayerStrip` 改判 `page === 'layered'` 或记忆库 `tab=layers/l0`；菜单 `冲突待裁决 → openNav('dispute')`、`分层 L1–L6 → openNav('layered')` | `workspace.test.tsx`「L0 不再占主导航，Ribbon 深链仍打开 memory.html?tab=l0」「S7 分层条只在层级管理页或记忆库分层标签出现」；`e2e/personal.spec.ts` 个人记忆不再占主导航、页面待确认数仍真实 |
| 维护索引 | `specs/code-index.generated.md`、`specs/code-map.md` | `npm run code:index -- --write` + `npm run code:index:check` |

> **批次54 三道闸门证据**：
> **A·影响面回归**：影响面 = 壳层 `views.ts` / `Workspace.tsx` + 新增 `navCounts.ts` / `navCounts.test.ts` + 3 份测试契约 + `e2e/personal.spec.ts` / `e2e/shell.spec.ts`；未改内核公开契约、`types.ts` 接口、TCP 8202 / HTTP 8204、存储序列化、审计格式、MCP 12 工具、各 iframe 页面内部实现。**全量门禁 `npm run test:gate` = 226 文件 / 2630 例全绿**（4 片首跑通过、失败 0、重试 0；报告 `test-results/test-gate/20261109-174801/`）。`npm run typecheck` 两工程 0 错；`oxlint` 654 文件 0 warnings / 0 errors；`check:no-demo` 371 生产文件 / 26 判据 0 命中；`code:index` 377 源码 / 120 文档，`code:index:check` 通过；`npx vitest run --coverage --testTimeout=15000` 226 文件 / 2630 例全绿，覆盖率 Lines 82.45% / Statements 79.26% / Branches 70.87% / Functions 74.89%，均高于基线。`npm run verify:fast` 在默认 5s 超时 + 全并发下仍复现历史已知的 `personal.test.ts` / PgSyncHub 3 例超时（非本轮改动引入），以 `test:gate` 4 分片与 15s 超时全量结果为准。**全量 E2E `npm run test:e2e` = 126/126 通过**（`--workers=1`，含壳层右键、登录弹窗、个人记忆、首启向导等）。既有行为回归：顶部品牌居中、QAT 紧跟菜单、8 标签下移、层级刻度 L0–L6 与列位、右键上下文菜单、主题切换、标签开关均保持绿。
> **B·效果验证**：AC→用例映射：① 四组 → DOM `.tree .tree-group` = `['工作台','记忆','连接','治理']`；② 17 项 → `.tree .tree-row` = 17，`.tlabel` 逐项等于参考图文案；③ 真实页面 → 浏览器点击「层级管理 / 冲突裁决 / 用户反馈」后 iframe src 分别为 `/memory-layered.html` / `/dispute.html` / `/feedback.html`；④ 层级刻度仍在底部 → `scaleAfterTree=true`、标题 `层级刻度` 且 `hasStrata=false`、七档 `L0..L6`；⑤ 列位仍对齐 → `strataMark=24=navIcon`、`strataLayer=44=navLabel`；⑥ 顶部既有校正未回退 → `brandOffset=0`、`brandAlign=center`、QAT `qaAfterLastMenu=true`、`tabsAfterBody=true`、`tabCount=8`。状态断言：真账本预读为 0 时 DOM `badges=[]`，页面无 `1467`；`title` 标注 `coreListMemories` / `coreConflicts` / `GET /agents` 来源。端到端链路：`loadNavCounts()` → `mergedNavCounts` → `NavTreeItem` → 角标；浏览器 `NAV_VERIFY_CHECK PASS`、`PAGEERRORS none`。浅色 / 深色截图：`ui-concepts/workspace-nav-aligned.png`、`ui-concepts/workspace-nav-aligned-dark.png`。
> **C·变异验证**：C1 共 5 个关键判定注入缺陷，均**指定测试真实断言红灯 → 原样还原 → SHA256 哈希一致**：M1 `工作台` 改 `工作区` → `views.test.ts` 四组断言红；M2 `记忆库` 改 `记忆管理` → 17 项逐项断言红；M3 `loadNavCounts` 记忆数恒置 0 → `navCounts.test.ts` 真实读数断言红；M4 `count > 0` 改 `count >= 0` → `workspace.test.tsx`「0 不渲染徽标」红；M5 移除 `active?.page === 'layered'` 分层条判定 → S7「打开分层页才出现分层条」红。脚本以 `process.execPath + node_modules/vitest/vitest.mjs` 实跑，逐例校验输出含 `AssertionError|expected|FAIL`，`C1_RESULT PASS`；还原后 3 份套件 58/58 复绿。C2 输入 / 状态变异矩阵：空账本 / 空冲突队列 / 空 Agent 卡片 → 全 0 且不显示角标；账本读失败 → 不写 `memory-bank`；接入后端不可达 → `agent=0`；`?agentBackend=` 显式关闭 → 不发 fetch；组件收到 0 → 不渲染 `[data-testid^="nav-count-"]`；页面不含 `1467`。全部如实空态或明确失败，无静默成功、无伪造计数。
> **已知边界**：本轮按用户确认口径只重排**信息架构 + 条目映射 + 角标数据源 + 既有列位对齐**；导航窗格宽度仍为 250px、顶部「功能导航」标题行与折叠按钮保留，未做像素级仿形（参考图为 189×391 的局部裁切）。若需连窗格宽度 / 标题行 / 行高密度一起逐像素复刻，需另行确认。浏览器直连开发服务时后端未启动，角标真实读数为 0 因此不显示；桌面端接真库与真接入后端后显示真实条数。`个人记忆` 不再占主导航，但 `memory.html?tab=personal` 深链与页面真实计数仍在，E2E 已改为断言页面 `pm-pending-count`。


### 批次55：功能区命令区 2 行压缩 + 层级刻度复用概览账本（2026-11-09）

> 口径：用户截图确认红框内是**功能区命令区**而不是顶部 QAT；「现在是三行，缩减到两行的高度」，同时层级刻度报「需要登录操作」需改为**复用概览页已成功的同一次真实账本读取**。本轮不动 QAT、不动导航 IA、不动内核 API。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 功能区 3 行 → 2 行 | `src/web/shell/Workspace.tsx` `RibbonGroupView` 小按钮按 2 个一组分列、`RibbonButton` 大图标 24→18；`src/web/shell/theme.css` `.ribbon-body` 94→64px、`.rbig` 70→46px、`.rsmall` 22→20px、窄屏媒体查询同步收紧 | `src/web/shell/__tests__/ribbonLayout.test.ts`（静态版式 + 分列契约）、`workspace.test.tsx`「功能区命令按 2 行排布，单列小按钮不超过 2 个且不丢命令」；浏览器 `DEV_VERIFY_CHECK PASS` |
| 层级刻度改数据源 | `src/web/Home/coreHome.ts` `HomeFeedResult` 增 `strata: HomeStrataCount[] \| null`，由同一次 `listMemories` + `deriveLayerGraph(memories).hubs` 派生 L0–L6；`src/web/shell/overview.ts` `OverviewSnapshot` 增 `strata`；`src/web/shell/strataScale.ts` 删除 `loadStrataScale` / `getStorage` / `coreBrowse`，改纯函数 `strataViewFromOverview(snapshot)`；`Workspace.tsx` 由 `overview` 派生刻度，刷新/重读统一走 `refreshOverview()` | `src/web/Home/__tests__/coreHome.test.ts`（L0 原文标记 + L1/L2 层内容计数、空账本、读失败 `strata=null`）、`src/web/shell/__tests__/strataScale.test.ts`（快照未到 / 读失败 / 缺层 / 非法计数 / 空账本）、`workspace.test.tsx`（七档真实读数、缺层显示读取失败、整块报错） |
| 维护索引 | `specs/code-index.generated.md`、`specs/code-map.md` | `npm run code:index -- --write` + `npm run code:index:check` |

> **批次55 三道闸门证据**：
> **A·影响面回归**：影响面 = 壳层 `Workspace.tsx` / `theme.css` / `overview.ts` / `strataScale.ts` / `StrataScale.tsx` + 首页 `coreHome.ts` + 3 份测试；未改内核公开契约、`types.ts` 接口、TCP 8202 / HTTP 8204、存储序列化、审计格式、MCP 12 工具、各 iframe 页面内部实现。**全量门禁 `npm run test:gate` = 227 文件 / 2634 例全绿**（4 片首跑通过、失败 0、重试 0；报告 `test-results/test-gate/20261109-193342/`）。`npm run typecheck` 两工程 0 错；`oxlint` 654 文件 0 warnings / 0 errors；`check:no-demo` 371 生产文件 / 26 判据 0 命中；`code:index` 377 源码 / 120 文档，`code:index:check` 通过；`npx vitest run --coverage --testTimeout=15000` 227 文件 / 2634 例全绿，覆盖率 Lines 82.46% / Statements 79.24% / Branches 70.90% / Functions 74.82%，均高于基线。**全量 E2E `npm run test:e2e` = 126/126 通过**（`--workers=1`）。既有行为回归：四组 17 项导航、顶部品牌居中、QAT 紧跟菜单、8 标签下移、层级刻度列位、右键上下文菜单、主题切换、标签开关均保持绿。
> **B·效果验证**：AC→用例映射：① 2 行 → 浏览器实测 `ribbonHeight=64`、`bigHeight=46`、`smallHeight=20`、`.rcol` 单列最多 2 个小按钮、命令总数不丢，`tabsAfterBody=true`；② 层级刻度接真实数据 → 不再独立调 `storage:listMemories`，与概览页共用 `getHomeFeed` 同一次快照；浏览器实测 `strataRows=7`、`L0..L6` 全为数字、无「需要登录操作」、无 `1467`、无 `strata-note.err`，页脚如实标「浏览器内存账本（非本机库）」；③ 既有布局 → `groups=['工作台','记忆','连接','治理']`、`navRows=17`、`brandAlign=center`。端到端链路：`loadOverview()` → `getHomeFeed(getKernelStorage())` → `OverviewSnapshot.strata` → `strataViewFromOverview()` → `StrataScale` → DOM；刷新按钮与 F5 都回到 `refreshOverview()`，不再出现「概览有数、刻度报登录失败」的时序分叉。浏览器 `DEV_VERIFY_CHECK PASS`、`PAGEERRORS none`；`npm run package` 后用真 `dist/` 静态服务复验 `BUILD_VERIFY_CHECK PASS`、`PAGEERRORS none`（`ribbonHeight=64` / `maxCol=2` / 七档全为数字 / 无「需要登录操作」/ 无 `1467`）。浅色 / 深色截图：`ui-concepts/workspace-2row-strata.png`、`ui-concepts/workspace-2row-strata-dark.png`；最终构建截图：`ui-concepts/workspace-final-build.png`、`ui-concepts/workspace-final-build-dark.png`。
> **C·变异验证**：C1 共 5 个关键判定注入缺陷，均**指定测试真实断言红灯 → 原样还原 → SHA256 哈希一致**：M1 分列 `i += 2` 改 `i += 3` → `ribbonLayout.test.ts` 分列契约红；M2 `.ribbon-body` 64px 改回 94px → 静态版式契约红；M3 `strataViewFromOverview` 读失败判定短路为 `if (false)` → `strataScale.test.ts`「账本读取失败」红；M4 `getHomeFeed` 的 L0 计数恒置 0 → `coreHome.test.ts`「strata L0 按原文标记」红；M5 缺层 `?? null` 改 `?? 0` → `strataScale.test.ts`「缺失层」红。脚本以 `process.execPath + node_modules/vitest/vitest.mjs` 实跑并逐例校验输出含 `AssertionError|expected|FAIL`，`C1_RESULT PASS`；还原后全量 227/2634 复绿。C2 输入 / 状态变异矩阵：快照未到 → 「读取中…」；`storageError` 或 `strata=null` → 整块 error 且零行；缺层 / 负数 / NaN / 非法类型 → 该层「读取失败」而非 0，`failed` 如实记录；空账本 → 七档全 0 且不标失败；页面不含 `1467`。全部如实空态或明确失败，无静默成功、无伪造计数。
> **已知边界**：浏览器直连开发服务时无主进程与登录会话，`getHomeFeed` 走进程内内存账本，七档真实读数均为 0 并标注「浏览器内存账本（非本机库）」；桌面端登录后读本机真实账本，七档显示真实条数。功能区改为 2 行后横向宽度可能增加，`.ribbon-body` 保留 `overflow-x:auto`（窄屏媒体查询已同步收紧按钮宽度）；顶部 QAT 图标行、导航窗格宽度 250px 与「功能导航」标题行均未按截图裁切尺寸做像素级仿形。`npm run verify:fast` 默认 5s 超时 + 全并发下仍复现历史已知的 `personal.test.ts` / PgSyncHub 3 例超时（非本轮改动引入），以 `test:gate` 4 分片与 15s 超时全量结果为准。

### 批次56：问账本收进快捷栏「记忆助手」（2026-11-09）

> 口径：用户截图圈出首页底部「问账本」问答框，要求「做成可收缩的图标移动到快捷栏，名称记忆助手，不随标签变换而变换」。本轮只动壳层 QAT + 首页问答框迁移；问答逻辑（answerOverviewQuestion）原样复用，不改内核 API、不改审计格式。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| QAT「记忆助手」开关 | `src/web/shell/Workspace.tsx`：`qa-ask` 置灰演示位替换为 `{ id:'assistant', icon:'spark', text:'记忆助手', active }` 真实开关；`QaSpec` 增 `active`（高亮 + `aria-pressed`）；QAT 按钮包 `.qa-slot` 定位槽，面板常驻壳层（收起只是不渲染，会话不丢） | `workspace.test.tsx`「QAT 记忆助手展开/收起…」「Esc 收起面板；空输入不发送」 |
| 壳层问答面板 | 新增 `src/web/shell/MemoryAssistant.tsx`：复用 `answerOverviewQuestion` + 壳层 `overview` 快照（与层级刻度/状态栏同一次读取）；建议问题 chips、Enter 发送 / Shift+Enter 换行、Esc 收起、刷新走 `refreshOverview()`；读不到/未取数如实标注 | `workspace.test.tsx`「回答只转述真实账本快照」「账本读取失败时如实回答没读到」 |
| 切标签不丢会话 | 开闭状态在 `Workspace`（`assistantOpen`），问答 thread 在常驻 `MemoryAssistant`；中心标签切换只切 iframe，壳层不卸载 | `workspace.test.tsx`「切换中心标签：面板开闭状态与问答会话都不丢」 |
| 首页移除问答框 | `src/web/overview/OverviewPage.tsx` 删 `.ov-ask` / `.ovx-answers` 与 input/thread 状态；`overviewPageData.ts` 建议问题抽为 `OVERVIEW_SUGGESTIONS` 导出（助手复用），`OverviewView.suggest` 字段删除；`overviewPage.css` 删孤儿样式（含 `--ov-accent-soft`） | 既有 `home.spec.ts` / `overview.spec.ts` / `crossTabAuth.spec.ts` 断言 `.ovx-*` 保持绿 |

| 面板样式 | `src/web/shell/theme.css` 新增 `.qa-slot` / `.qa-btn.on` / `.ma-*`（全部走壳层令牌，浅/深/随系统自动跟随） | 浏览器浅/深截图目视 + 面板不溢出视口断言 |
| 维护索引 | `specs/code-index.generated.md`、`specs/code-map.md` | `npm run code:index -- --write` + `code:index:check` |

> **批次56 三道闸门证据**：
> **A·影响面回归**：影响面 = 壳层 `Workspace.tsx` / `theme.css` + 新增 `MemoryAssistant.tsx` + 首页 `OverviewPage.tsx` / `overviewPage.css` / `overviewPageData.ts` + `workspace.test.tsx`；未改内核公开契约、存储序列化、审计格式、MCP 工具、其余 iframe 页面。`npm run verify:fast` EXIT=0：typecheck 两工程 0 错；oxlint 0/0；`code:index:check` 通过（378 源码 / 120 文档）；`check:no-demo` 0 命中；全量 vitest **227 文件 / 2638 例全绿**，覆盖率 Lines 82.70% / Statements 79.49% / Branches 71.06% / Functions 75.14%。受影响 E2E 子集（真构建产物 + 真后端）：`shell / home / overview / crossTabAuth` **21/21 通过**（含 QAT 登录入口、全域右键、主题切换、`.ovx` 首页契约）。既有行为回归：QAT 紧跟菜单、品牌居中、8 标签、层级刻度、登录弹窗、右键菜单均保持绿。
> **B·效果验证**：AC→用例映射：① 可收缩图标 → `qa-assistant` 点击后面板出现、`aria-pressed=true`，再点/✕/Esc 收起；② 名称记忆助手 → QAT 按钮可见文字「记忆助手」；③ 不随标签变换 → 组件用例与真浏览器双重断言：切到记忆库再切回首页，面板仍开、2 条回答原样保留；④ 首页问答框移除 → iframe 内 `.ov-ask` 计数=0。真浏览器（dev server + Chromium）16 项断言全过：`homeAskBoxRemoved / qatLabel / initiallyClosed / opened / pressed / answerReal / answerCount=2 / inputCleared / survivesTabSwitch / survivesSwitchBack / escCloses / threadAfterReopen / darkTheme=dark / noOverflow / pageErrors=[]`；状态行实测「账本读取 21:17:47 · 只转述本次快照，不含演示数据」。端到端链路：`loadOverview()`（壳层单次真实读取）→ `MemoryAssistant` → `answerOverviewQuestion(q, snapshot)` → DOM；刷新按钮回到 `refreshOverview()`。诚实降级：快照 `storageError` → 回答「账本没读到，无法回答」并带真实原因；空输入发送钮禁用。浅/深截图：会话可视化目录 `assistant-open-light.png` / `assistant-open-dark.png`。
> **C·变异验证**：C1 变异点 = 面板常驻判定 `{q.id === 'assistant' && (…)}` 注入 `active?.page === 'home' &&`（切标签即卸载）→ 指定用例「切换中心标签：面板开闭状态与问答会话都不丢」真实红灯（`getByTestId('memory-assistant')` 找不到，workspace.test.tsx:972）→ 原样还原 → 54/54 复绿，`git diff` 确认无变异残留。C2 输入/状态变异矩阵：空输入 → 发送禁用不假答；`storageError` → 如实「没读到」不拿 0 冒充；Esc → 收起；收起再展开 → 会话保留；切标签往返 → 开闭与会话保留；深色 → 面板令牌跟随。全部如实空态或明确失败，无静默成功。
> **已知边界**：面板为 QAT 下拉浮层（与菜单弹层同模式），展开时覆盖功能区右部，收起即恢复；开闭状态存于壳层内存，刷新整页后回到收起（问答会话不跨进程重启持久化——本轮需求只要求不随标签切换丢失）。浏览器直连 dev 时无主进程，回答基于浏览器内存账本并如实标注；桌面端登录后读本机真实账本。


### 批次57-A：L1 共享令牌换为 Stratum（方案A）· 纸灰底/墨蓝字/电青 + 深空/辉光青（2026-11-09）

> 口径：用户认可 L1+L3 预览后下令「L1 改 p0.css / shell theme.css 令牌 + L3 逐页改版式，首页先行（记忆库暂停）」，并强调「首页数据要接入真实数据」。本小节为 **L1**：只换两份共享 CSS 的**令牌取值**（组件命名与版式一律不动），把旧蓝灰配色整体切到方案 A；旧组件命名全部别名到 A 令牌，保证下游组件零改动、只换色。L3 首页版式与真实数据接入在 57-B 单独成批。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 共享页令牌换 A | `src/web/shared/p0.css` `:root` / `html[data-theme="dark"]` 整块重写为 A 源令牌（--bg/--surface/--surface2/--ink/--muted/--line/--line2/--accent/--accent-ink/--accent-soft/--ok/--warn/--bad + --c-l0..l6 + --mono/--sans），旧命名 --line-2/--text/--faint/--panel/--field/--accent-weak/--err/--chip/--win/--sel/--sel-text 全部别名到 A；body 字体改 `var(--sans)` | `aTokens.test.ts`「p0.css 亮色/暗色令牌 = A」 |
| 壳层令牌换 A | `src/web/shell/theme.css` `:root` / dark 整块重写为同一套 A 源令牌，旧壳层命名 --win/--chrome/--panel/--panel2/--tx/--tx2/--mu/--red/--red-soft/--amber/--green 别名到 A；`--r` 6→8px；body 字体 `var(--sans)`；标题栏渐变 / `.qa` 深色分隔 / `.app-mark` 等硬编码色改到 A；`--accent` 上的 `color:#fff` 全部改 `var(--accent-ink)`（深色电青底白字对比不足） | `aTokens.test.ts`「shell/theme.css 令牌 = A / 暗色 = A」 |
| 令牌契约测试（C 指定哨兵） | 新增 `src/web/shared/__tests__/aTokens.test.ts`：静态读取两份 CSS 断言 A 取值 + 旧命名别名链 | 4 例全绿；作为 C1 变异的红灯哨兵 |
| 维护索引 | `specs/code-index.generated.md`、`specs/code-map.md` | `npm run code:index -- --write` + `code:index:check` |

> **批次57-A 三道闸门证据**：
> **A·影响面回归**：影响面 = `src/web/shared/p0.css` + `src/web/shell/theme.css` + 新增 `aTokens.test.ts` + 两份 specs；**只换令牌取值，不动任何组件版式 / TS / 内核 / 存储 / 审计 / MCP / 端口**。`npm run verify:fast` EXIT=0：typecheck 两工程 0 错；oxlint 0/0；`code:index:check` 通过；`check:no-demo` 生产文件 / 26 判据 0 命中；全量 vitest **228 文件 / 2642 例全绿**（原 227/2638 + 新契约 1 文件 4 例），覆盖率 Lines ≥82.7%。既有行为回归：壳层四段布局、四组 17 项导航、层级刻度、右键、主题切换、标签开关均不变（纯令牌换色，组件引用路径未变）。
> **B·效果验证**：真浏览器（现有 5180 dev 服务 + Chromium，`verify-l1.cjs`）7 项断言全过：浅色 `.app-mark` 背景 = rgb(0,136,204)（A 电青）、body = rgb(243,245,248)（A 纸灰）、ribbon = rgb(237,241,246)（A surface2）；深色 `.app-mark` = rgb(34,211,238)（A 辉光青）、body = rgb(6,11,22)（A 深空）、ribbon = rgb(16,27,48)；页面无 `1467`、无 pageerror。端到端链路：`:root` A 源令牌 → 旧命名别名（var(--bg)/var(--ink) …）→ 既有组件 var() 引用 → 渲染色。截图 `l1-shell-light.png` / `l1-shell-light2.png`。
> **C·变异验证**：C1 共 2 个令牌点注入缺陷，均**指定契约测试真实红灯 → 原样还原 → 全绿**：M1 `p0.css` 浅色 `--accent #0088CC→#0f6cbd` → `aTokens.test.ts`「p0.css 亮色令牌」红（`to match /--accent:\s*#0088CC/i` 失配）→ 还原复绿；M2 `theme.css` 浅色 `--accent #0088CC→#2f6fed`（旧壳层色）→「shell/theme.css 令牌 = A」红 → 还原复绿；`git diff` 确认无变异残留。C2 输入/状态矩阵：浅色 A 取值 / 深色 A 取值 / 旧命名别名仍解析到 A / `--r:8px` 生效 / 无演示数字。全部如实，无静默回退旧配色。
> **已知边界**：本轮 L1 只覆盖用户点名的 `p0.css` 与壳层 `theme.css` 两份共享源；`src/web/shared/theme.css`（8 页暗色共用）与 `legacyLight.css` / `p0Legacy.css`（9 页明/暗叠加层）本轮**未动**，这些页在各自叠加层下仍走旧暗色令牌，后续批次按需对齐。首页（index.html）iframe 加载的是 `overviewPage.css` 自有令牌、非 p0.css——其 A 化随 57-B 首页改版一并完成。`color-mix` 依赖 Chromium ≥111，Electron 45 满足。


### 批次57-B：L3 首页改版式（Stratum A）并全部接真实数据（2026-11-10）

> 口径：用户下令「记忆库先暂停，只改首页」+「首页数据要接入真实数据」。本小节为 **L3 首页**：把 index.html 承载的 `OverviewPage` 版式对齐已认可的 A 预览 pg-home（效果四卡 + L1–L6 图谱/层级行 + 异常速览 + 最近审计 + 右侧遥测四面板 + 页脚），所有读数接 `loadOverview()` 单次真实取数（内核账本/审计 + 主进程 IPC refine:state·mcp:clients·llm:config·dataRoot:get + /api/health + billing）；读不到显示诚实空态/不可用并给原因，绝不用演示数或 0 冒充成功读数。记忆库本轮不动。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 首页版式 A 化 | `src/web/overview/OverviewPage.tsx` 重写为 `.af-*` 版式（头部/四卡/图谱/层级行/异常/审计/右侧遥测/页脚）；`overviewPage.css` 内嵌 A 令牌（浅 `.ov-page` / 深 `html[data-theme="dark"] .ov-page`），组件全 `var()` 引用自动跟随主题 | `home.spec.ts` ①④⑦ / `overview.spec.ts` / `crossTabAuth.spec.ts` |
| 真实数据面 | `src/web/shell/overview.ts` 新增 `loadRecentAudits/loadRefinePanel/loadMcpPanel/loadEnginePanel/loadDataRoot` + `OverviewSnapshot` 扩 `effectGains/graph/recentAudits/refine/mcp/engines/dataRoot`；`loadOverview` 并行取数、单源失败只影响自身字段 | `homeView.test.ts` + `workspace.test.tsx` |
| 诚实降级 | 各面板 `!available / !ok / 空` 三分支；gains 空→「未取数」、strata null→「未取到」、审计空→「账本为空」、浏览器模式侧栏「非桌面壳不可用」；页脚真实 health/kernelMode/会话/读取时钟 | `homeView.test.ts` + e2e ①④（空账本 0/未取数、无 `-58%`） |
| 派生纯函数（C 哨兵） | `OverviewPage.deriveHomeView` 导出：dateText 东八区 / dataRootText / sessionText / healthOk / l0Alert / gains·graph 原样透传 | `homeView.test.ts` 6 例 |
| 旧派生清理 | `overviewPageData.ts` 删 `deriveOverviewView/OverviewView` 等旧类型与 buildInsights（保留 `answerOverviewQuestion`/`OVERVIEW_SUGGESTIONS` 供记忆助手复用） | typecheck + 既有 shell 测试 |
| 壳层降级补字段 | `Workspace.tsx` refreshOverview catch 补新字段空值 + `emptyLayerGraph()` | `workspace.test.tsx` |
| 维护索引 | `specs/code-index.generated.md`、`specs/code-map.md` | `code:index -- --write` + `code:index:check` |

> **批次57-B 三道闸门证据**：
> **A·影响面回归**：影响面 = 首页 `OverviewPage.tsx/overviewPage.css/overviewPageData.ts` + 壳层 `overview.ts/Workspace.tsx` + e2e 三 spec + `main.tsx` 注释 + `workspace.test.tsx` + 新增 `homeView.test.ts`；**未改内核公开契约 / 存储序列化 / 审计格式 / MCP 工具 / 端口 / 其余 iframe 页 / 记忆库**。静态四件全过：typecheck 两工程 0 错、oxlint 0/0、`code:index:check`（378 源码 / 120 文档）、`check:no-demo` 0 命中。全量回归走串行分片 `test:gate` **229 文件 / 2648 例 0 失败**（片4 原生崩溃 0xC0000409 按口径重试一次后绿；先前并行 `test:coverage` 的 4 例超时经单跑 41/41 绿证实为负载 flaky、非回归）。既有行为回归：去登录入口、登录门控下线、跨页会话共享、旧 Dashboard DOM 不复活均保持绿。
> **B·效果验证**：AC→用例映射：① 版式 A 化 → e2e ① `.af-title h1` 总览工作台 + `.af-g4 .af-stat`=4 + `.af-foot` 未登录 + 去登录可见；④ 登录→`.af-foot` 已登录 + 4 卡 + `home-today` 含记忆/今日写入/今日召回/成本 + 首卡 `b`=0 + 无 `-58%`；⑦ `.af-graph` 可见 + `.af-hub`=6 + `.af-core-n`=0 + 旧 `#layerGraph/[data-graph-hub]/#lgZoomValue`=0；overview iframe 正确加载首页/接入页；crossTabAuth `.af-foot` 已登录。e2e 子集 **10/10 通过**（真 dist 产物 + 真 home 后端 + CDP Chromium）。纯派生 `homeView.test.ts` 6 例：东八区时钟 / 会话文案 / healthOk 仅 ok / 数据根真目录或原因 / l0Alert 仅 error 级 L0 / 四卡图谱透传。真浏览器浅/深截图目视：版式对齐 A、无溢出、令牌跟随主题（`home-light.png` / `home-dark.png`，临时 spec 截图后已删）。
> **C·变异验证**：C1 变异点 = `deriveHomeView` 的 `healthOk: s.health.status === 'ok'` 注入 `=== 'down'` → `homeView.test.ts`「healthOk 只在后端真实可达（status=ok）时为真」**真实红灯**（expected false to be true）→ 原样还原 → 6/6 复绿，`git diff` 确认无变异残留。C2 输入/状态矩阵：session 有/无 → 已登录/未登录·只读；dataRoot 可用/不可用 → 真目录/原因；health ok/down → true/false；anomalies error 级 L0/写密钥/锁定 → l0Alert、warn 或无 → null；gains/graph 原样透传不重算不伪造。全部诚实空态或明确失败，无静默成功。
> **已知边界**：浏览器直连（无主进程）时侧栏补炼/MCP/引擎与数据根如实「非桌面壳不可用」，今日数字读浏览器临时账本；桌面壳登录后才读主进程 IPC 真遥测。效果四卡空账本恒 4 张「未取数」（`computeOnboardGains`/`emptyOnboardGains` 同口径），图谱恒 6 枢纽 count 0（`GRAPH_LAYERS` 派生），不伪造节点。记忆库版式本轮未动（用户暂停）。

### 批次57-C：首页版式对齐定稿图 stratum-l1l3-preview pg-home（真实数据不变）（2026-11-10）

> 口径：用户贴定稿截图并拍板「按照这个重排」。首页 `OverviewPage` 按定稿图逐块重排：图谱面板加层组 chip（真实过滤高亮）+ 环轨六枢纽 + 层级六格横排（`af-strata-cell`）；右栏新增「TOKEN 节省率（今日）」统计卡（真实 payload 走势 sparkline）与「今日概览」列表（写入/召回/嫁接/过滤，UTC+08:00 内核审计实算）；页脚改定稿图端口行。全部读数仍来自 `loadOverview()` 单次真实取数，读不到给原因，无演示数。记忆库仍暂停不动。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 图谱面板对齐定稿图 | `OverviewPage.tsx` `LayerGraphSvg`（radialGradient 账本核 + 双环轨 + 六枢纽外置「语义 计数」标签，无卫星标签——没有真实映射不编造）+ 层组 chip 全部/L2/L3/L4+（真实过滤高亮，`af-hub` 恒 6）+ `StrataRow` 六格横排（L1–L6 真实计数/占比） | e2e ⑦ `.af-hub`=6 / `.af-core-n`=0 |
| TOKEN 节省率卡 | `overview.ts` 新增 `OverviewTokenPanel`（今日召回 payload vs `FULL_BUDGET`）+ `loadAuditPanels` 一次 `queryAudit` 同源派生 recent/today/token；`coreOnboard.ts` 导出 `FULL_BUDGET` 单一真源；`TokenPanel`+`Sparkline`（真实 payload 序列，<2 样本不画；空态「未取数」给原因，过 `check:no-demo` P02） | `homeView.test.ts` fixture 扩 token/today |
| 今日概览列表 | `OverviewTodayPanel`：写入（`write` 且 detail.action≠`filtered_l0_to_l1`）/召回/嫁接（`graft`）/过滤（detail.action=`filtered_l0_to_l1`，qualityGate 同源），今日起点按 UTC+08:00 实算 | e2e ④ 改断言 写入/召回/嫁接/过滤 + 首 `.rt`=0 |
| 页脚端口行 | 定稿图样式 `af-foot`：后端状态 + 会话 + `home/onboard` 端口自 `backend.ts` `HOME_BASE/ONBOARD_BASE` 派生（A4 门禁禁字面量）+ mcp/webhook 固定端口标签 + audit 行数 | e2e ①④⑥ `.af-foot` 会话文案 |
| 样式 | `overviewPage.css` 重写 af- 组件层（`af-cols` 1fr/300px、`af-chip`、`af-strata-cell`、`af-spark`、`af-li` 圆点行、`af-audit` mono 行、`af-foot` mono），A 令牌块与深色覆盖不变 | 浅/深截图目视 |

> **批次57-C 三道闸门证据**：
> **A·影响面回归**：影响面 = `OverviewPage.tsx/overviewPage.css` + `shell/overview.ts`（token/today 面板与 `loadAuditPanels` 重构）+ `AgentOnboard/coreOnboard.ts`（仅 `FULL_BUDGET` 加 export）+ `Workspace.tsx` catch 补 today/token + `workspace.test.tsx`/`homeView.test.ts` fixture + `e2e/home.spec.ts` ④；**未改内核公开契约 / 存储序列化 / 审计格式 / MCP 工具 / 端口常量 / 其余 iframe 页 / 记忆库**。静态门禁：typecheck 两工程 0 错、oxlint 0/0、`check:no-demo` 0 命中（拦下 1 处「—」冒充读数已改「未取数」）。全量回归走串行 `test:gate` **229 文件 / 2648 例 0 失败**（第 1 轮量出 2 失败：A4 端口字面量扫描逮到页脚硬编码 `:8201/:8200` 属真回归——改从 `backend.ts` 常量派生后修复；`storageProjects` mtime 1 例单跑复绿证实负载 flaky；第 2 轮残存 A4 因注释里写了端口号被扫描逮到——改措辞后第 3 轮全绿。A4 门禁两轮拦截均为有效工作）。
> **B·效果验证**：AC→用例映射：定稿图版式 → e2e ① `.af-title h1` + `.af-g4 .af-stat`=4 + `.af-foot` 未登录；④ 登录 → `.af-foot` 已登录 + `home-today` 含 写入/召回/嫁接/过滤 + 首 `.af-li .rt`=0 + 无 `-58%`；⑦ `.af-graph` + `.af-hub`=6 + `.af-core-n`=0。e2e 子集 **10/10 通过**（home/overview/crossTabAuth，真 dist + 真 home 后端）。token/today 真实性：`loadAuditPanels` 同一次 `queryAudit` 派生，无召回 → `savedPct=null` 显「未取数 + 今日暂无召回」，sparkline <2 样本不画，不伪造曲线。真浏览器浅/深截图目视：版式逐块对齐定稿图（图谱环轨/六格横排/右栏五卡/页脚端口行），令牌跟随主题（`%TEMP%/mam-57c/home-light.png`、`home-dark.png`，临时截图 spec 已删）。
> **C·变异验证**：C1 变异点 = `deriveHomeView` 的 `healthOk: s.health.status === 'ok'` 注入 `!==` → 指定测试 `homeView.test.ts`「healthOk 只在后端真实可达（status=ok）时为真」**真实红灯**（1 failed / 6）→ 原样还原 → 6/6 复绿。C2 输入/状态矩阵：token 面板 ok 无召回 → 未取数+不画 sparkline；`!ok` → 给 `error` 原因；today 四类计数分别来自 write（剔除 `filtered_l0_to_l1`）/recall/graft/`filtered_l0_to_l1` 审计动作（qualityGate 同源口径）；series<2 不渲染 polyline；chip 过滤只调 `opacity` 不增删节点（`.af-hub` 恒 6，不伪造）。全部诚实降级，无静默成功。
> **已知边界**：嫁接计数按顶层审计 action=`graft`（memories.ts 写入路径同源）；过滤计数按 `detail.action=filtered_l0_to_l1`（质量门拦下），与批次35 口径一致。TOKEN 节省率与效果四卡第 1 张同为 2.4.1 预算口径（`FULL_BUDGET` 已导出单一真源），前者按「今日」、后者按账本全周期。

### 批次57-D：真机三问题修复——去登录无反应 / 壳层实宽双栏塌单栏 / 读取失败告警重复（2026-11-10）

> 口径：用户真机反馈三点「① 点击去登录无反应；② 首页布局还是没有改过来；③ 将下面的账本读取失败取消，留最上面一个提示即可」。三条全部根因定位后修复，首页真实数据口径不变，记忆库仍暂停不动。

| 问题 | 根因 | 修复落点 | 测试 |
|---|---|---|---|
| ① 去登录无反应 | `requestShellView('login')` 发到壳层后被 `findNav('login')` 静默丢弃——`login` 有意不占主导航（views.ts「登录走壳层弹窗」），NAV 表里没有该 id；e2e 只断言按钮可见从未点过 | `Workspace.tsx` onGoto 监听器特判 `id === 'login'` → `setLoginOpen(true)` 打开壳层登录弹窗（与 QAT/状态栏/菜单三入口同一弹窗实例） | `workspace.test.tsx` S3.5 新 2 例：goto login → `shell-login-modal` 开且不开 login.html 标签；goto audit → 照常开标签（回归口径） |
| ② 双栏塌单栏 | 桌面壳默认 1280 窗 − 250 导航栏 − 318 检查器（默认开）− 10 分条 ≈ **702px** 中心 iframe 宽 < 900px 旧断点 → `af-cols` 塌成单栏、右栏遥测叠到图谱下方，用户看到「没改过来」 | `overviewPage.css`：塌栏断点 900→640px；新增 ≤1010px 中段右栏收窄 264px；图谱 `.af-graph` 固定 330px 高改 `aspect-ratio 760/352` 随宽缩放（宽栏 `max-height: 330px` 封顶对齐定稿图，窄栏不留巨幅空白） | e2e home ⑧ 新例：702px 视口断言 `af-cols` 计算列 = 2 列且右栏 ≈264px、图谱高度 ∈(120,330)；702px 浅/深全页截图目视（`%TEMP%/mam-57d/`） |
| ③ 告警重复 | 壳层中心区顶部已有两条提示（`.auth-strip` 未登录只读条 + `.ov-error-strip` 账本读取失败条），`OverviewPage` 又渲染一条同文红告警，同一段错误在中心区出现两遍 | 删 `OverviewPage.tsx` 的 `snap.storageError` 红告警块，只留壳层顶部一条；页面保留各面板自身诚实失败原因（err 聚合失败告警与 L0 锁定提示不受影响） | `check:no-demo` 0 命中；全量回归既有诚实降级用例保持绿 |

> **批次57-D 三道闸门证据**：
> **A·影响面回归**：影响面 = `shell/Workspace.tsx`（onGoto 加 login 特判，+2 行）+ `overview/OverviewPage.tsx`（删重复告警块）+ `overview/overviewPage.css`（断点与图谱高度）+ `workspace.test.tsx`（S3.5 新 describe）+ `e2e/home.spec.ts`（新⑧）+ `specs/code-index.generated.md`；**未改内核公开契约 / 存储序列化 / 审计格式 / MCP 工具 / 端口 / 取数面 overview.ts / 记忆库**。静态门禁：typecheck 两工程 0 错、oxlint 0/0、`code:index:check` 通过（378 源码 / 122 文档）、`check:no-demo` 0 命中。全量回归串行 `test:gate` **229 文件 / 2650 例 0 失败、重试 0 次**（报告留档 `test-results/test-gate/20261110-104423/`）。
> **B·效果验证**：AC→用例映射：① 去登录 → 单测 goto login 弹窗打开 + goto audit 照常开标签；e2e ①⑥ 去登录按钮可见性既有断言保持绿（点击行为由壳层单测覆盖）。② 版式 → e2e ⑧ 702px 双栏 2 列/右栏 264px/图谱高度按比例；既有 ①④⑦ 版式与真实数据断言全绿。③ 告警 → 页面不再渲染 `账本读取失败` 红告警（壳层 `overview-storage-error` 条保留），e2e 11/11 通过（home/overview/crossTabAuth，真 dist + 真 home 后端 + CDP Chromium）。真浏览器 702px 浅/深截图目视：双栏并排、图谱六枢纽/层级行/右栏五面板齐、令牌跟随主题、无红色读取失败横幅。
> **C·变异验证**：C1 变异点 = `Workspace.tsx` onGoto 特判 `id === 'login'` 注入 `id === 'loginX'` → 指定测试 `workspace.test.tsx`「57-D：iframe 请求 login → 打开壳层登录弹窗」**真实红灯**（shell-login-modal 未出现）→ 原样还原 → 2/2 复绿，`git diff` 确认无变异残留。C2 输入/状态矩阵：goto 目标 ∈ {login（弹窗）/ NAV 内 id（开标签）/ 未知 id（忽略，findNav undefined）/ 非本壳 iframe 来源与异源 origin（fromOurs/origin 双守卫拒绝，login 特判在守卫之后不旁路）}；中心区宽度 ∈ {702（双栏 264 右栏）/ >1010（双栏 300 右栏）/ ≤640（单栏）/ ≤560（层级行三列）}；storageError ∈ {有（壳层条提示、页面不重复）/ null（无告警）}。全部诚实降级，无静默成功。
> **已知边界**：浏览器直连（无壳层 parent）时「去登录」按钮仍是 no-op（`requestShellView` 无宿主可投递）——浏览器模式登录走 login.html 直达页，本轮未给 standalone 加回退；壳层 `ov-error-strip` 与 `.auth-strip` 为壳层既有设计，本轮只去页面级重复。检查器/导航栏折叠会改变中心区宽度，断点已按 640/1010 两档覆盖。

### 批次58：写入表单 tab 按确认效果图重排（Stratum A 令牌 · 真实数据不变）（2026-11-11）

> 口径：用户贴写入页定稿图并确认「只改写入表单卡片（页），不要 3 个卡片全部改」——本批只动「写入表单」tab 的版式；「最近回执」「查重与 L0 规则」两 tab 与页签条保持 p0 原样。底板不照抄效果图配色，全部走 p0.css Stratum A 令牌（亮/暗随壳层）。图上的样值（阈值 0.78、假 token 数、「create · 待重放」）一律不抄：阈值/质量门版本/有效字门槛/token/查重分全部实算接真。

| 改动 | 落点 | 说明 |
|---|---|---|
| 版式骨架 | `src/web/write/WritePage.tsx`（form tab） | masthead（WRITE / 写入记忆 / INGEST + 「写入只落 L0 密文 + 脱敏 L1 · 深层交后台补炼」）+ 双栏（左 FORM + RECEIPT / 右 DEDUP + L0 UNLOCK）+ 底部 RECENT WRITES 通栏（账本审计 action=write 最近 3 条）；最近写入挂载即载、写入成功后总是刷新 |
| 写入表单卡 | `src/web/write/WriteForm.tsx` | 字段序照定稿：正文 → 类别/来源 agent/标签联想 chips（点击增删）→ session_id/project_id 只读；提示行实算 `estimateTokens` + 内核 `checkL0ToL1Quality`（质量门 v3 单一真源）：空=等待输入、过门=有效字 N、短且无硬事实=豁免字数门槛、将拦=`gate.code`；移除「清空」按钮与类别半衰期预览 |
| 查重预览卡 | `src/web/write/DedupCard.tsx` | 一条真实词面分 + 内核 `DEDUP_THRESHOLDS.L1` 对照条；命中类 `wf-dedup hit`（基类含 'dup' 子串，命中类改名 'hit' 防测试假阳性）；阶段5-E 诚实 note 契约（四种真实结果/内核自动裁决/四维/未接入大模型只查 L1）原样保留 |
| 回执/被拒/最近写入 | `src/web/write/WriteReceiptCard.tsx` | `WriteReceiptCard`/`WriteRefusalCard` 改 wf-kv 版式（被拒态：被挡请求 · fmtHMS 本地时分秒 · 来源；memory_id「未落库 · 重放成功后生成」；动作「待重放 · 重放后内核自动裁决」——非锁定拒绝如实写「不可重放 · 修正后重新提交」）；新增 `fmtHMS` 与 `WriteRecentWritesCard`（时间/mem_id/动作/层/说明五列，filtered 行以 `filter_code` 存在为准如实标「L0+L1 质量门 v{gate_version} · {filter_code}」，空库诚实空态「真实 0 条」）；`WriteReceiptTable`（最近回执 tab）不动 |
| L0 解锁卡常驻 | **新文件** `src/web/write/WriteL0UnlockCard.tsx` | 右栏常驻「L0 UNLOCK」卡：真实读 `coreWriteStatus().l0_unlocked`；锁着时区分「写入将被挡」与「这条写入被挡（E_L0_LOCKED 触发）」；管理员就地解锁（密码只进 `l0UnlockWrite` 一次调用、成功失败立刻清空），解锁后仅当确实挡过条目才自动重放；非管理员如实说明，不给点了必失败的按钮。共享 `L0WriteUnlock.tsx` 其他页面在用，不动 |
| 字段补真 | `types.ts` + `coreWrite.ts` | `WriteReceiptHistoryRow` 增 `filter_code`/`gate_version`（来源：filtered 写入审计行的 detail 来自 `filteredAuditDetail`，带这两个字段、不带 dedup；成功行反之——以 filter_code 是否存在区分，不猜 dedup 字面量） |
| 样式 | `theme.css` | 新增 wf-* 全套（p0 A 令牌 + 本地派生 `--ok-ink` 亮 #fff/暗 #052e22）；删除已无组件使用的旧类（旧查重/标签联想/旧表单 .field/.row/.actions 等），保留共享 L0WriteUnlock 与内核错误卡仍在用的 .card/.btn/.note/.err/.toast |

测试面：`WriteForm.test.tsx` 类别预览用例改为质量门预判实算用例（其余保留）；`DedupCard.test.tsx`/`WritePage.test.tsx` 命中断言 'dup'→'hit'；`WritePage.l0locked.test.tsx` 改断言常驻解锁卡「被挡」态与解锁后 `l0-unlock-done`（原共享卡消失断言作废）；`e2e/write.spec.ts` 渲染用例补 masthead/RECENT WRITES 真实空态/右栏解锁卡断言。

> **批次58 三道闸门证据**：
> **A·影响面回归**：影响面 = `src/web/write/` 7 文件 + 新文件 `WriteL0UnlockCard.tsx` + `e2e/write.spec.ts` + `specs/code-index.generated.md`；**未改内核公开契约 / 存储序列化 / 审计格式 / MCP 工具 / 端口 / 共享 L0WriteUnlock / 其余 19 页 / 记忆库**。静态门禁：typecheck 两工程 0 错、oxlint 0/0、`code:index:check` 通过（382 源码 / 123 文档）、`check:no-demo` 0 命中。全量回归：第 1 轮 6 例失败均为满负载 flaky（个人.test 同步中枢 5.8s 超时等，与本次改动无交集），单跑/复跑确认——第 2 轮全量 **233 文件 / 2701 例 0 失败**（符合「满负载 flaky 先重跑」既有口径）。
> **B·效果验证**：AC→用例映射：定稿版式 → e2e ① masthead WRITE/写入记忆/INGEST + RECENT WRITES 真实空态 + 右栏解锁卡可见 + f-project readonly；表单提交链 → 单测 48 例全绿（含 L0 锁定 → 原地解锁 → 自动重放 → 回执全链）+ e2e ③ 纯浏览器 E_L0_LOCKED 不落明文；质量门实算 → WriteForm 单测拦截码/豁免两态。e2e write 3/3 通过（真 dist + CDP Chromium）。真浏览器 1280px 浅/深全页截图目视：masthead/双栏/通栏与确认效果图逐块对齐，令牌跟随主题，无硬编码色残留。
> **C·变异验证**：C1 变异点 = `DedupCard.tsx` 命中高亮条件 `is_duplicate ? ' hit' : ''` 注入恒 `' hit'` → 指定测试 `DedupCard.test.tsx`「未命中 → 不高亮」**真实红灯**（1 failed / 14）→ 原样还原 → write 模块 48/48 复绿，`git diff` 无变异残留。C2 输入/状态矩阵：质量门预判 ∈ {空（等待输入）/ <30 有硬事实或技术名词（豁免）/ <30 无（short_low_signal 拦截码）/ ≥30（过门）}；回执四态 create/graft/keep/filtered + 被拒 {锁定（待重放·可解锁）/ 非锁定（不可重放）}；解锁卡 {loading/读取失败/已解锁/未解锁+管理员/未解锁+普通成员/未登录}；最近写入 {loading/error/真实 0 条/filtered 行（filter_code+gate_version）/成功行（dedup+sim+source）}。全部诚实降级，无静默成功。
> **已知边界**：RECENT WRITES 取最近 3 条成功+filtered 的 write 审计行（被拒请求不入账，如实无行）；masthead 仅 form tab 显示，其余两 tab 沿用旧页头与 showUnlock 解锁入口。注：工作区另有一会话未提交的「58-B」条目描述「无页签单页 / wr-testonly 隐藏钩子」，与本仓工作树代码不符（`wr-testonly` grep 零命中、无对应 stash/提交），待用户裁决后合并——本段以工作树实际代码为准。

### 批次58 修复轮：真机反馈三项（查重卡常驻 · 解锁卡文字色 · 配色对齐首页）（2026-11-11）

> 口径：用户安装版真机截图反馈 ①没有查重预览卡片 ②L0 解锁字体看不清（浅/深都糊）③和首页配色对齐。只动写入表单 tab 视图层，真实数据链路不变。

| 反馈 | 根因 | 修复 |
|---|---|---|
| ① 查重卡缺失 | `DedupCard` 仅在正文非空时渲染，首次进页右栏只剩解锁卡 | 右栏常驻：空内容给诚实空态「等待输入 · 输入内容后按当前候选实算词面相似度」（不画 0.00 预览分冒充「查过无重复」，note 也不写阈值结论）；内核不可达仍如实报错不画卡（`WritePage.tsx` 错误态分支移到右栏 DEDUP 位） |
| ② 解锁卡文字看不清 | `theme.css` 本地派生 `--ok-ink`（浅=白/暗=深绿）与 p0.css `--ok-soft` 淡彩底相反——浅色白字压浅绿底 | 删本地派生，`.wf-status.ok` 文字改 `var(--ok)`（亮 #0E9F6E / 暗 #34D399，p0.css 单一真源），与首页 `var(--ok)` 用法同源 |
| ③ 配色对齐 | `.wf-btn`/`.wf-chip.on`/`.btn.primary` 写死 `color:#fff`，深色下白字压电青底，与首页 `af-btn.pri` 的 `var(--accent-ink)` 不一致；body 字体栈写死 | 三处文字色改 `var(--accent-ink)`；body 字体改 `var(--sans)`；圆角/底色/强调色本就同源不动 |

测试面：`DedupCard.test.tsx` + `WritePage.test.tsx` 各新增 1 例（空态不画预览分/页面级常驻+空态→实算切换）。

> **修复轮三道闸门证据**：
> **A·影响面回归**：影响面 = `src/web/write/{WritePage.tsx, DedupCard.tsx, theme.css}` + 两测试文件；未改内核/存储/审计/MCP/端口/其余页面。静态门禁全绿（typecheck 0 错、oxlint 0/0、check:no-demo 0 命中）；全量 `test:gate` **233 文件 / 2703 例 0 失败、重试 0 次**（`test-results/test-gate/20261111-112333/`）。
> **B·效果验证**：新单测 2 例锁定常驻+空态；e2e write 3/3（真 dist + CDP Chromium）；1280px 浅/深全页截图目视（查重卡常驻、锁定态红字清晰）；注入 `.wf-status.ok` 真样式截图浅/深目视可读（深绿字/浅绿底 ↔ 亮绿字/深绿底）。
> **C·变异验证**：变异点 = `WritePage.tsx` 摘掉 `hasContent={draft.content.trim().length > 0}`（退回空内容也画分）→ 新用例「查重卡常驻——空内容也渲染」**真实红灯**（1 failed）→ 原样还原 → write 模块 50/50 复绿，无变异残留。
> **已知边界**：截图环境无真内核解锁态，ok 态对比度用 DOM 注入真样式验证（安装包真机以手测清单 §6.3 为准）；索引已本地刷新但不随本批提交（收尾会话统一）。

### 批次58 修复轮2：登录态实时跟随 + 查重错误态版式 + 标签随内容提取（2026-11-11）

> 口径：用户真机二次反馈 ①查重卡片与效果图不一样且登录后不自动刷新（截图：未登录时查重候选/最近写入全报「需要登录后操作」，登录后仍停留错误态）②解锁卡登录后仍显示「未登录」③打开软件的界面与效果图不一致（同根因：未登录错误态 + 不自动刷新）④标签联想要从写入内容提取，不要预置词表。

| 问题 | 根因 | 修复 |
|---|---|---|
| ①②③ 登录后不刷新 / 仍显示未登录 | 登录态写在 localStorage `session:realpage`（壳层登录弹窗写入），但 `useSessionContext` 只在挂载时读一次（注释自述「跨 iframe 登录后刷新页面生效」）；WritePage 的查重候选 / 写密钥状态 / 最近写入三个数据源也只在挂载时载入——登录成功后 iframe 不刷新页面就永远停在未登录错误态 | `session.ts` `useSessionContext` 改实时：监听 `storage` 事件 → sid 变化时重读并重拉 `/api/me`（登出同样实时回落 null）；`WritePage.tsx` 以 `prevSidRef` 守卫 sid 变化（仅真变化、挂载不重复拉）→ `retryDedup()` + `loadL0Status()` + `loadHistory()` 整体重载 |
| ① 查重卡与效果图不一样 | 未登录时查重候选读取失败 → 右栏渲染的是共享 `KernelLoadError`（自绘红边框卡，不是效果图 DEDUP 卡样式） | 错误态仍在 `wf-card wf-dedup` 框架内如实报错（DEDUP 卡头 + wf-status bad + kernel-error/kernel-error-reason/kernel-retry testid 原样保留），登录后 sid 变化自动转实算 DEDUP 卡 |
| ④ 标签预置词表 | `spec.ts TAG_SUGGESTIONS` 12 个常量 chip（tech-stack/pitfall/…），与内容无关 | 删除预置词表；`logic.ts` 新增纯函数 `suggestTagsFromContent(content, existing, max=8)`：本地抽英文/技术 token（≥3 字符、含 .+#- 记号）、剥首尾连接符、停用词过滤、大小写去重、排除已选，按出现顺序最多 8 个；WriteForm 候选全部来自当前内容，空/纯中文 → `tags-empty` 诚实说明（本地提取 · 不经大模型 · 需点击确认） |

测试面：`WritePage.test.tsx` 新增「登录态实时跟随（免刷新）」用例（真内核锁写密钥 + 模拟壳层登录写 localStorage + StorageEvent → 免刷新出管理员密码框 + 查重候选重载）；`WriteForm.test.tsx` 标签用例改内容提取（预置 chip 断言作废）；`logic.test.ts` 新增提取函数四态（技术名词/停用词/已选排除与 max/空内容）。

> **修复轮2 三道闸门证据**：
> **A·影响面回归**：影响面 = `src/web/shared/session.ts`（useSessionContext 一处，所有用它的页面同步受益/行为只增不减）+ `src/web/write/{WritePage.tsx, WriteForm.tsx, logic.ts, spec.ts}` + 三测试文件；未改内核/存储/审计/MCP/端口。typecheck 0 错、oxlint 0/0、check:no-demo 0 命中；全量 `test:gate` **233 文件 / 2709 例 0 失败、重试 0 次**（`test-results/test-gate/20261111-114924/`）。
> **B·效果验证**：新单测 6 例（页面级登录实时跟随 1 + 表单标签 2 + 逻辑提取 4−共享）；e2e write 3/3；1280px 浅/深截图目视：标签候选自动来自输入内容（PostgreSQL/replication/slot/Node/LTS）、查重卡实算态、深色按钮墨青字亮青底。
> **C·变异验证**：变异点 = `WritePage.tsx` sid 变化 effect 内删掉三个重载调用 → 用例「登录态实时跟随」**真实红灯** → 原样还原 → write 模块 56/56 复绿，无变异残留。
> **已知边界**：storage 事件只在「另一文档写入」时触发——壳层登录弹窗（shell 文档）→ 页面 iframe 正是这一关系，成立；若未来某页面在自己文档内写 sessionId 则收不到事件（当前无此场景）。标签提取只覆盖 ASCII 技术 token，纯中文名词不产候选（诚实显示说明文案，不做伪分词）。

## 批次58 修复轮3：去英文缀标 + project_id 可改 + 写入记忆行上移（2026-11-11，提交前）

**用户反馈**：① 所有卡片前面的英文取消；② project_id 不是只读，是可改；③ 写入记忆行移到写入表单（tab 栏）上面，回执和规则上面的「写入记忆 · ma.write」取消。

**改动**：
- `src/web/write/WritePage.tsx`：masthead 从 form tab 内上移到 `p0-tabs` 上方常驻（三 tab 共用）；删除非 form tab 的 `p0-hd`「写入记忆 · ma.write」头部行，写密钥状态（write-key-status）与「解锁写密钥」按钮并入 masthead 右侧（wf-mast-right，各 tab 都可见）；masthead 与两处卡头的 WRITE/INGEST/RECEIPT/DEDUP 缀标删除。
- `src/web/write/WriteForm.tsx`：FORM 缀标删除；project_id 输入框去 `readOnly`、label 改「必填 · 可修改」，空值仍被 validateDraft 拦（form-errors 提示不变）；session_id 保持只读。
- `src/web/write/{DedupCard,WriteReceiptCard,WriteL0UnlockCard}.tsx`：DEDUP / RECEIPT×2 / RECENT WRITES / L0 UNLOCK 缀标删除。
- `src/web/write/theme.css`：删 `.wf-code`/`.wf-code.dim`；`.wf-mast-meta` 去 margin-left:auto，新增 `.wf-mast-right`（margin-left:auto + flex）。
- 测试：`WritePage.test.tsx` 旧「project_id 只读」用例改「用户可修改 + 清空被校验拦」；新增 masthead 在 tab 栏上方常驻 + 回执/规则 tab 无旧头部行 + 卡片英文缀标零残留 3 用例；`e2e/write.spec.ts` 断言同步改（masthead 无 WRITE/INGEST、f-project 无 readonly）。

**三道闸门证据**：
> **A·影响面回归**：影响面 = `src/web/write/{WritePage,WriteForm,DedupCard,WriteReceiptCard,WriteL0UnlockCard,theme.css}` + `WritePage.test.tsx` + `e2e/write.spec.ts`；未改内核/存储/审计/MCP/端口/session.ts。静态门禁全绿（typecheck 0 错、oxlint 0/0、check:no-demo 0 命中）；全量 test:gate **233 文件 / 2711 例 0 失败、重试 0 次**（`test-results/test-gate/20261111-121057/`；首跑满负载 flaky 3 例个人同步类单跑复绿后重跑取干净档）。
> **B·效果验证**：新单测 3 例锁定（project 可改 + 清空被拦 / masthead 在 tab 栏上方常驻且回执规则 tab 无旧头部行 / 英文缀标零残留）；e2e write 3/3（真 dist + CDP Chromium）；1280px 浅/深全页截图目视：masthead 无英文、写密钥状态在右侧、卡片标题全中文、project_id「必填 · 可修改」、标签候选仍随内容提取。
> **C·变异验证**：变异点 = `WriteForm.tsx` project_id 输入加回 `readOnly` → 用例「project_id 用户可修改」**真实红灯**（1 failed）→ 原样还原 → write 模块 58/58 复绿，无变异残留。
> **已知边界**：project_id 改为自由输入——账本已有项目列表仍作为默认值跟随（挂载时 effect），用户可输入任意新项目名（内核按 project_id 落账）；masthead 上移后写密钥状态三 tab 可见，解锁按钮在未解锁时才出现；打包 SHA256 与包内标记见 `specs/MANUAL-TEST-BATCH-58.md` §8.2。

## 批次58 修复轮4：回执瘦身 + 效果图对齐审查 + 两 tab 版式 + 解锁信号 + 最近写入口径（2026-11-11）

**用户反馈五项**：① 回执只显示当前这条，无需 L1–L6；② 布局仍与确认效果图（`mam58-write-preview.html`）不同，要求彻底审查；③ 最近回执/查重与 L0 规则两卡与写入表单配色格式对齐；④ 写入页已解锁但首页密钥锁仍「未解锁」；⑤ 最近没有写入为何还统计——统计逻辑是什么。

**彻底审查结论（②）**：实现与效果图的三类偏差来源——(a) 前几轮叠加物：回执卡的 L1–L6 逐层列表（批次41-W 遗产）、被拒卡多出的「原因」行与自绘标题、标签联想长 label（修复轮2 措辞）；(b) 从未跟上的部分：解锁卡标题/按钮排布、最近写入 meta 文案与动作业徽标；(c) 修复轮3 用户拍板与效果图不同且**保留不改**：英文缀标已删、project_id 已可改——这两处按用户指令覆盖效果图。

**改动**：
- `src/web/write/WriteReceiptCard.tsx`：成功回执删 L1–L6 逐层列表（layer-* / wf-lrow 全撤），头 meta 改「request_id · 已落库」；被拒卡对齐效果图（标题「写入回执」、meta「req · 待解锁重放」、横幅「写入被 L0 锁定挡下（E_L0_LOCKED）· 解锁后自动重放并出示回执」、L0 场景撤冗余「原因」行）；最近写入卡 meta 改「写入只落 L0 密文 + 脱敏 L1 · 深层交后台补炼 · 审计为证」、动作业加 wf-badge 彩标；最近回执 tab 整卡改 wf 版式（wf-card/wf-rt/btn 刷新）。
- `src/web/write/WriteL0UnlockCard.tsx`：标题改「就地解锁」；密码框/按钮各占整行；**解锁成功后广播 `signalL0WriteLockChanged()`**；`src/web/shared/L0WriteUnlock.tsx` 同样补发——④ 根因：信号此前只在安全页路径（coreSecurity）发，写入页两条解锁路径直接调 `l0UnlockWrite` 不发信号，首页（storage→reload）与壳层状态栏（onL0WriteLockChanged→refreshStatus）收不到重读通知。
- `src/web/write/WriteForm.tsx`：标签联想 label 回归效果图短文案「标签联想」（空态说明保留诚实措辞）。
- `src/web/write/coreWrite.ts`：`coreWriteReceipts` 结果列——质量门拦截行不带 dedup 字段时不再显示「无」，改「filtered · 质量门拦截」（⑤ 口径解释：统计源 = 账本审计 action=write，拦截也记账；但拦截不是写入）。
- `src/web/write/WritePage.tsx`：最近写入通栏只喂 `filter_code === null` 的真实落库行；查重与 L0 规则 tab 三卡改 wf 版式（wf-grid3/wf-card/wf-rt/wf-bullets）。
- `src/web/write/theme.css`：删 wf-lrow/wf-audit/wf-layer-body/wf-unlock-row；新增 wf-badge（ok/warn）、wf-grid3、wf-bullets、wf-rt .num、wf-unlock 按钮整行。
- 测试：`WritePage.test.tsx` 层级用例改「不再逐层展示」+ 新增 filtered 不计入最近写入 + 两 tab wf 版式；`WritePage.l0locked.test.tsx` 解锁成功断言信号键已写。

**三道闸门证据**：
> **A·影响面回归**：影响面 = `src/web/write/{WriteReceiptCard,WriteL0UnlockCard,WriteForm,coreWrite,WritePage,theme.css}` + `src/web/shared/L0WriteUnlock.tsx` + `WritePage.test.tsx` + `WritePage.l0locked.test.tsx`；未改内核/存储/审计/MCP/端口/session.ts/e2e（修复轮3 的 e2e 断言本轮无需再改）。静态门禁全绿（typecheck 0 错、oxlint 0/0、check:no-demo 0 命中）；全量 test:gate **233 文件 / 2713 例 0 失败、重试 0 次**（`test-results/test-gate/20261111-144356/`）。
> **B·效果验证**：write 模块单测 60/60（13+11+其余文件），关键锁定：回执无 L1–L6 逐层展示 + 含「界面不再逐层展示」文案；filtered 行不进最近写入通栏（recent-writes-empty 含「质量门拦截不是写入，不计入」）；两 tab 同版式（`.wf-card .wf-rt` / `.wf-grid3 > .wf-card`×3）；l0locked 解锁成功后 `memdesk.l0.writeLockSignal.v1` 信号键已写。e2e write 3/3（真 dist + CDP Chromium）；1280px 浅/深全页截图目视：回执瘦身版式、就地解锁标题与整行控件、最近写入 meta/徽标、查重卡对齐均与确认效果图一致。
> **C·变异验证**：变异点 = `WritePage.tsx` 最近写入 feed 去掉 `filter_code === null` 过滤 → 用例「修复轮4：质量门拦截不是写入——最近写入通栏不统计 filtered 行」**真实红灯**（13 例中 1 failed，其余 12 过）→ 原样还原 → 13/13 复绿，无变异残留。
> **已知边界**：最近回执 tab 仍含 filtered 行（回执契约：filtered 也出回执，与「最近写入」口径不同是设计而非不一致）；L0WriteUnlock 共享组件补发信号对其它使用页是行为增强（首页/状态栏更快跟随），无破坏性。

## 批次59：P0 止血 —— WorkBuddy 新版会话日志采集恢复（2026-11-12）

**事故**：11-06 起 WorkBuddy 客户端把会话正文从 `~/workbuddy/**/*.md` 迁到 `~/.workbuddy/projects/**/*.jsonl`，`defaultAgentSources()` 仍只配旧目录 → 11-06~11-10 连续 5 天 0 入库、零报错（静默失效）。详见 `specs/POSTMORTEM-2026-11-11-静默失效与双通路自发现方案.md` 与 `specs/DECISION-2026-11-12-方案对比与融合自发现架构.md` §6.1。

| 任务→文件 | 实现 | 测试 |
|---|---|---|
| P0-1 新 parser | `src/core/memagent/sessionCollector.ts`：导出 `parseWorkbuddyJsonl()` + 单一真源常量 `WB_HOST_TAGS` / `WB_HOST_BLOCK_RE` / `WB_UNCLOSED_HOST_TAG_RE` / `WB_USER_QUERY_RE` / `WB_CONTINUATION_RE` / `WB_MAX_CONTENT_CHARS=20000` | `__tests__/workbuddyJsonlCollector.test.ts` 解析器 10 例 + C2 输入变异 9 例 |
| P0-2 扫描接线 | 同文件：`SessionLogSource.parser` 加 `'workbuddy-jsonl'`；`scanSessionLogs` 的 JSONL 分支条件、`parse` 路由、`recursive` 缺省各加该 literal（否则新 parser 会静默落到 Markdown 整块解析分支） | 端到端 5 例（首次全量 / 增量 / 幂等 / 递归子目录 / 目录不存在诚实 skip） |
| P0-3 新源注册 | 同文件 `defaultAgentSources()`：`name:'workbuddy-projects'`、`dir: join(home,'.workbuddy','projects')`、`recursive:true`、`maxDepth:4`、`filePattern:/\.jsonl$/`、**不声明 roles**（走批次35 缺省只采 user） | 源注册 2 例（含「名字不得与旧 workbuddy md 源冲突」断言） |
| 自动生效 | `src/electron/main.ts:3093` `buildSources()` 与 `tools/collect-daemon.mjs:66` `defaultAgentSources()` 共用同一导出 → **两处装配代码均未改**；`agents` 白名单只过滤扩展源，不影响新 P0 源 | 源注册第 2 例覆盖 |

**真实格式（本机 121 个 jsonl 只读实测，纠正成文时口径）**：`type:'message'` + **顶层** `role` / `content:[{type:'input_text'|'output_text',text}]` + `sessionId` + `timestamp`（**epoch 毫秒数字**）。`user` 消息里 80% 以上是宿主注入：`<system-reminder>`、`<cb_summary>`（**内部重放历史 `<user_query>`，实测 66 处**）、`<conversation_history_summary>`、`<task-notification>`、续接模板、`<image_local_path>`。故口径是「**先剥注入块 → 再提取 `<user_query>` → 只采真实输入**」；无包裹的早期格式走纯文本兜底，未闭合注入块 / 续接模板 / >20,000 字符巨型文本拒采。单条最长实测 5040 字符。

**三道闸门证据**：
> **A·影响面回归**：影响面 = `sessionCollector.ts` + 新增测试 1 文件 + `specs/` 3 份文档；未改内核写入链路 / 存储 / 审计 / MCP / 端口 / L0 / 质量门 / 100 个 IPC 通道。既有采集器三套件 `sessionCollector.test.ts`(38) + `dshZstdCollector.test.ts`(4) + `collectDaemon.test.ts`(5) **47/47 全绿**；typecheck 0 错、oxlint 0/0、`check:no-demo` / `validate_project.py` / `code:index:check` 全绿；全量 `test:gate` 见提交日志。
> **B·效果验证**：离线真源只读扫描（121 文件、不写库）：事故窗口 `11-06=37 / 11-07=1 / 11-08=3 / 11-09=31 / 11-10=68`（合计 **140** 条），端到端 `collected=1280` / `deduped=250` / `roleSkipped=10637` / `skipped=0`，**注入污染 0 条**，样本全为真实用户提问。回填硬指标「11-06~11-10 产出 > 0 条」达成。
> **C·变异验证**：C1 变异点 = 把 `parts.join('\n').replace(WB_HOST_BLOCK_RE,'')` 改成 `parts.join('\n')`（不剥宿主注入块）→ **3 条核心用例真实红灯**（摘要重放被采 2 条 / 整条注入未返回 null / 回填硬指标 6≠5）→ 原样还原（SHA256 `d52ab9e0…` 前后一致、无 `C1 变异` 残留）→ 25/25 复绿。C2 输入变异矩阵 9 例：无 content / content 非数组 / role 缺失 / Claude 嵌套 message 误入 / 未闭合 system-reminder / 纯续接模板 / 纯图片块 / 坏行 / ISO 时间漂移（内容仍采但 `ts` 诚实留空）全部如实拒绝或降级，外加合法输入反面 1 例防过滤过头。

**已知边界**：① 离线 `collected=1280` 是不限流结果，真机 `maxItemsPerRun=50` / 5 分钟一轮，全历史回填约 26 轮（≈2h），首轮即 > 0 条；② 本次只落代码与打包产物，**未重启桌面端**，真实记忆库尚未新增行，重启后首轮采集自动入库；③ T8（Trae / Qoder SQLite reader）仍未修，11-06 后这两路正文仍不回流；④ 新源名必须与旧 `workbuddy` md 源不同，否则 `${name}:${rel}` 游标键串位；⑤ 打包 SHA256 与包内标记见 `specs/MANUAL-TEST-FIX-BATCH-43.md`。

## 批次60：成员写解锁口令（§4.4.4-B）+ 存量明文盘点（T1–T5，2026-11-12）

**动因（用户 4 点口径）**：① 首启向导要把「两库位置 + 备份、L0 管理密码」纳入设置；② 向导增加成员时要**连写密钥一起设**；③ **成员登录后写密钥不可用是 BUG**（写不了回话、进不了库）；④ 确认有没有 agent 侧记忆导入库的能力。③ 的根因是：`MemAgent.l0UnlockWrite(password)` 写死 `admin_user_id = 当前账号`、不传 `member_id`，打开的两个解锁卡也只给管理员出密码框 → 成员根本没有通道。**方案 B**（单库单 DEK，每成员用自己口令再包一份）：`l0-keyring.json` 加 `member_wraps?: Record<string, L0Wrap>`，管理员用自己的写密钥解锁态发放/撤销，成员凭自己口令解出**同一把 DEK**。

| 任务→文件 | 实现 | 测试 |
|---|---|---|
| T1 内核键环 + 宿主链路 | `src/core/memagent/l0vault.ts`：`L0Keyring.member_wraps`、`load()` 白名单读取带上 `member_wraps`、`addMemberWriteWrap`（`writeDek` 不在内存即 `E_L0_LOCKED`，口令 <8 位 `E_AUTH_L0`，成功记 `l0_member_wrap_add`）、`removeMemberWriteWrap`（幂等删 + `l0_member_wrap_remove`）、`unlockWrite` 增 `member_id` 分支（无包裹 `E_L0_NO_GRANT`）、`status().member_write_wraps` 计数 → `src/desktop/hostBridge.ts` / `src/electron/ipcChannels.ts` / `preload.ts` / `main.ts`（`l0:memberWrapAdd` / `l0:memberWrapRemove` 仅管理员，`l0:writeUnlockForMember` 需会话）→ 渲染层 `src/web/shared/l0Port.ts` | `src/web/shared/__tests__/hostL0AdminWriteUnlock.test.ts`（42 行）；T1 随提交 `8b259dd` 入库 |
| T2 内核三方法 + 安全页发放区 | `src/core/memagent/types.ts` / `agent.ts`：新增 `l0AddMemberWriteWrap` / `l0RemoveMemberWriteWrap` / `l0UnlockWriteForMember`（`admin_user_id` 一律取 `account.user_id`，**不由页面传入**）；`src/web/security/coreSecurity.ts` 三个封装（解锁成功发 `signalL0WriteLockChanged()`）；`src/web/security/L0AdminCard.tsx` 新增「成员写解锁口令」区（`l0-member-wrap-form` / `-id` / `-pw` / `-issue` / `-revoke`）与状态行计数 `l0-status-member-wraps` | `src/web/security/__tests__/L0AdminCard.test.tsx` **5 例**（渲染与计数 / 发放真调 `coreL0AddMemberWriteWrap('mem_1','MemKeypass-1')` / 撤销 / 口令过短不调 / 账号为空不调） |
| T3 两个解锁卡加成员分支 | `src/web/shared/L0WriteUnlock.tsx`（`role==='member' && context.user_id` → `l0UnlockWriteForMember`，管理员走原路径；未登录文案改「需要会话」）、`src/web/write/WriteL0UnlockCard.tsx`（同分支，label「你的写解锁口令（§4.4.4-B · 与管理密码互不替代）」） | `src/web/shared/__tests__/L0WriteUnlock.test.tsx` **7 例**（管理员成功/失败/空密码、成员带 `member_id` 自解锁、成员失败原样报错、未登录、`scene` 名）；`src/web/write/__tests__/WritePage.l0locked.test.tsx` **5 例**（含 §4.4.4-B 成员在**真 vault** 上自解锁 → 自动重放出回执；成员无口令 → 报错不出回执） |
| T4 存量明文盘点 + 不变量守卫 | 只读盘点（报告 `specs/reports/T4-存量明文盘点-2026-11-12.md`）：`memories.db.json` 3435 行 `content_orig` = **0**、`content_l0_enc` = 0（已拆到 `memories.l0.json`，8.5MB 全 v2 信封）、`pending-*.json` = **0** → **存量原文 100% 加密，无违规明文原件**；仍明文的是设计内 L1–L6 与 `llm-keys.json`。守卫加在 `src/core/memagent/__tests__/l0vault.test.ts`：真实 `FileStorage` 写一行存量 `content_orig` → `migrateLegacy` → 落盘文件里**再无该明文与 `content_orig` 键**、行上有可解 v2 信封、幂等重跑 `migrated_orig===0` | `l0vault.test.ts` **29 例**（T4 新增 1 例真实文件守卫） |
| T5 内核级端到端回归 | 不改代码，只钉住真实用户路径（`src/core/memagent/__tests__/memberWriteUnlock.e2e.test.ts`，真 `createTestVault` + 真 `coreWrite`，仅换内存存储与 Fake LLM） | **5 例**：①未发放 → 成员 `write` 抛 `E_L0_LOCKED` 且零落库 + 未发放自解锁 `E_L0_NO_GRANT` + 发放后（审计 `l0_member_wrap_add`）自解锁 `write_unlocked=true` → 写入落库且 `content_l0_enc` 可解、`content_orig` 不存在；②口令错 `E_AUTH_L0`、**管理密码走成员通道也失败**（两把钥匙互不替代）；③锁定态发放 `E_L0_LOCKED`；④撤销 → 计数 0、该成员再解锁 `E_L0_NO_GRANT`、管理员通道不受影响；⑤写解锁 ≠ 查阅解锁（自解锁后可写，`l0Unlock` 仍 `E_AUTH_L0`、`active_sessions=0`） |

**三道闸门证据**：
> **A·影响面回归**：影响面 = `l0vault.ts`（键环多一个可选字段，老键环缺省即无成员）、`agent.ts` / `types.ts`（新增三方法，原 `l0UnlockWrite` 签名不变）、`coreSecurity.ts`、`L0AdminCard.tsx`、`L0WriteUnlock.tsx`、`WriteL0UnlockCard.tsx` + 5 个测试文件；未改写入链路 / 质量门 / MCP / 采集器 / 端口常量。静态门禁：`typecheck` **0 错**（双 tsc）、`oxlint` **0 warnings 0 errors**（650 文件）、`check:no-demo` ✅（362 文件零命中）、`code:index` 重建为 **368 源码 / 138 文档**、`validate_project.py` **通过**（135 警告 = 基线 134 + T4 报告尚未登记进 `meta/index.md` 1 条，该文件另有在途改动故本轮不动）。定向 5 套件 **51/51 全绿**；全量 `npm test` **2767 通过 / 3 失败**，3 例全为 `personal.test.ts`+`personalInvoke.test.ts` 的 `PgSyncHub` 无 Postgres 超时（与 T1 基线一致、无新增，Linux/有库环境全绿）。
> **B·效果验证**：T5 五例在真 `L0Vault` 上跑通「成员写入被挡 → 管理员发放 → 成员自解锁 → 落 v2 密文」全链路，断言到密文信封可解（`parseL0EnvelopeV2` 非空）与 `content_orig === undefined`（§4.4.6）；T4 守卫在真实两个文件上验证存量搬家后文件里搜不到原文；打包核验 `app.asar` 内 `l0-member-issue` / `l0UnlockWriteForMember` / `member_write_wraps` 三处标记齐全。
> **C·变异验证**：变异点 = `agent.ts` `l0UnlockWriteForMember` 去掉 `member_id: req.member_id`（退回旧 BUG 形态）→ T5 **4/5 真实红灯**（仅「锁定态发放」那一例与成员通道无关而存活）→ 原样还原 → 5/5 复绿，无变异残留。
> **已知边界**：① 成员拿到的是**写**密钥，不是查阅会话（§4.4.4 两把锁分治，T5 ⑤ 钉住）；② 撤销只删包裹、不清已在内存的 `writeDek`（同一进程内已解锁者本轮仍可写，下次锁定/重启后失效）；③ 发放必须管理员写密钥在内存，只拿到文件的攻击者无法免密发口令；④ 成员创建复用**自助注册**，未引入「团队版/个人版」分版（用户拍板的边界）；⑤ T4 报告的索引登记待 `meta/index.md` 在途改动（RECALL-ECHO-RAG）落定后一并补登。

### 批次60 修复轮：发放后「授权列表不显示 / 成员账户没授权」（2026-11-12）

**用户反馈**：发放成员写密钥后「授权列表不显示、成员账户没授权」。
**只读实测结论（先定性，再改）**：数据根 `l0-keyring.json` 里 `member_wraps = {"13838528400":{salt,iv,ct}}`、`grants = []`、`requests = []`；`members.json` / `home-accounts.json` 里成员 `user_id`/`account` 正是 `13838528400` → **发放成功且目标账号正确**。三条真因：① 「授权列表」渲染的是 `grants`（查阅授权），写口令**本来就不写 `grants`**（两套东西）；② 管理端只有 `成员写密钥 N` 计数、**没有列表**（内核 `status()` 只回数量，页面无数据源）；③ `l0:status` 是 `requireAdmin`、成员端只渲染「需管理员权限」→ 成员**无法自证**有没有拿到写口令。

| 任务→文件 | 实现 | 测试 |
|---|---|---|
| R1 内核补可见性 | `types.ts` `L0VaultStatus` 增 `member_wrap_ids: string[]`（只回 member_id）与 `L0AdminPort.myWriteWrap(member_id)`；`l0vault.ts` `status()` 回 `Object.keys(member_wraps).sort()`、新增 `myWriteWrap()`（只读 keyring、只回布尔、不校验口令、不回包裹）；`agent.ts` / `MemAgent` 增 `l0MyWriteWrap()`（`member_id` 取会话账号，页面不得自报） | `l0vault.test.ts` 新增 2 例（**ids 排序 + 数量一致 + salt/iv/ct 三个敏感串都不出现在 status 里**、撤销即消失；`myWriteWrap` 只回 `{has_wrap}` 且空 id → `E_AUTH_L0`）；`memberWriteUnlock.e2e.test.ts` 新增 1 例（发放前 false / 发放后 true / 另一成员仍 false） |
| R2 IPC 窄口子 | `ipcChannels.ts` 新增 `l0:myWriteWrap`；`main.ts` 处理器**只需登录**（`getSessionContext`）、`member_id` 取 `ctx.user_id`、只回 `{ok, has_wrap, member_id}`；`preload.ts` `l0.myWriteWrap`；`hostBridge.ts` 通道白名单 + `CHANNEL_TO_NATIVE` 映射；`l0Port.ts` `HostL0Admin.myWriteWrap`（只带 sessionId，不传页面自报 id）与 `status()` 透出 `member_wrap_ids`（老主进程缺字段 → 空数组兜底） | `hostL0AdminWriteUnlock.test.ts` 新增 2 例（`status` 原样透出 ids / 缺字段兜底空数组；`myWriteWrap` 只随 sessionId 发通道、不传 member_id） |
| R3 管理端列表 + 口径 | `L0AdminCard.tsx`：新增「已发放写密钥（只能写入 · 不能查阅）」表（逐行 member_id + 状态 + 行内撤销，空态「尚未为任何成员发放」）+ `l0-member-wrap-scope-note` 说明「不会出现在下方『查阅授权列表』」；「授权列表」标题改「查阅授权列表（解密查阅用；写解锁口令不在本表）」，空态同步改口径；`doRevokeMemberWrap(idArg?)` 支持行内带 id | `L0AdminCard.test.tsx` 由 5 例扩到 **11 例**（新增：ids 逐个成行 + 行内撤销带该行 id、空态、两处口径文案、成员端 已发放/未发放/需要会话 三态） |
| R4 成员端自证 + 位置/文案校正 | `coreSecurity.ts` 增 `coreL0MyWriteWrap()`；**新卡 `src/web/security/MyWriteWrapCard.tsx`** 挂在「账号与密钥」页签 `RoleMatrixCard` 与 `MemberTable` 之间（成员看自身信息的位置），三态：已发放 / 未发放（指向「危险操作卡 → L0 密钥环」）/ 需要会话，并**讲清「在哪里输入」**（本卡不输入；写入被挡时写入页就地出解锁框，填的是写解锁口令不是管理密码；采集器同一解锁框）+ 刷新按钮；`L0AdminCard` 的 `enabled=false` 分支退回**一句准确门禁说明**（下列管理动作仅管理员可操作 + 指针到「账号与密钥」页签），不在危险操作卡里显示账号状态 | `__tests__/MyWriteWrapCard.test.tsx` **5 例**（已发放不显示密钥材料 / 未发放指向管理员位置 / 需要会话 / 「在哪里输入」四条要点 + 本卡零密码框 / 刷新重读）；`L0AdminCard.test.tsx` 成员分支改为 **1 例**（只有门禁说明、无管理控件、不调 `coreL0MyWriteWrap`） |

> **三道闸门证据**：**A** typecheck 0（双 tsc，含 electron 工程）、oxlint **0/0**（650 文件）、定向 4 套件 **53/53**、壳层+写入页 4 套件 **71/71**、全量见提交日志；**B** 真实数据根核对「发放已落盘、账号对得上」后按三条真因修，成员端三态与管理员列表均用真内核断言；**C** 变异点 = `l0vault.status()` 去掉 `member_wrap_ids` → `l0vault.test.ts` 与 `L0AdminCard.test.tsx` 列表例真实红灯 → 原样还原。
> **已知边界**：① `member_wrap_ids` 只回账号名，**不含**任何包裹材料（salt/iv/ct 有断言钉住）；② `myWriteWrap` 只回布尔，且 member_id 一律由主进程按会话取，**页面无从查询他人**；③ 成员端可见性只说明「有没有拿到写口令」，**不显示**口令本身，也不代表已解锁（解锁仍需成员在写入被挡处输入口令）；④ 视觉仍沿用既有 `.card`/`.ltable`/`.status` 版式，未新做设计稿。
> **用户回看校正（2026-11-12 21:18）**：首版把成员只读块塞进 `L0AdminCard` 的 `enabled=false` 分支 → 实测截图出现「需管理员权限…」紧贴「已发放写解锁口令」，读起来自相矛盾，且位置在「危险操作卡（11 张）」区里。用户拍板「文案和位置一起改」→ 已按 R4 迁出为独立卡并改写门禁文案；成员端在危险卡区只会看到一句门禁说明 + 指针。

### 批次60 修复轮2：成员端「到底解锁没有 / 在哪里输口令」（2026-11-12）

**用户反馈（截图 132202）**：「到底是已经解锁了还是没有解锁？没有解锁在哪里可以输入解锁？」
**定性（承认缺陷，不是文案问题）**：上一版 R4 把**两个不同事实**混成一句——`has_wrap`（管理员发没发钥匙）与 `write_unlocked`（DEK 现在在不在内存）。`myWriteWrap` 只回 `{has_wrap}`，页面就把 `has_wrap=true` 渲染成「已发放写解锁口令」，管理员刚发完、进程里也确实已解锁（管理员解锁态发放），但成员**自己**的锁从未打开过；重启/锁定后 `write_unlocked` 还会回到 false。且成员端**没有主动解锁入口**——只有等写入被 `E_L0_LOCKED` 挡下才就地弹框，用户自然「找不到地方输」。

| 任务→文件 | 实现 | 测试 |
|---|---|---|
| R5 两布尔 + 卡内主动解锁 | `types.ts` `L0AdminPort.myWriteWrap` / `MemAgent.l0MyWriteWrap` 签名改 `Promise<{ has_wrap; write_unlocked }>`；`l0vault.ts` `myWriteWrap` 回 `write_unlocked: this.writeDek !== null`；`agent.ts` 同步；`main.ts` handler 回 `{ok, has_wrap, write_unlocked, member_id}`；`l0Port.ts` 解析两布尔（老主进程缺 `write_unlocked` → 保守 false）；`coreSecurity.ts` `coreL0MyWriteWrap` 同步；`MyWriteWrapCard.tsx` **重写**：状态拆两行（`my-wrap-grant-state` 已发放/未发放、`my-wrap-unlocked-state` 已解锁 · 现在可以写入 L0 / 未解锁 · 现在写入会被挡下）+ `locked = has_wrap && !write_unlocked` 时**卡内直接出** `my-wrap-unlock-form`（`my-wrap-unlock-pw` / `my-wrap-unlock-submit`，`MIN_LEN=8` → `coreL0UnlockWriteForMember(context.user_id, pw)` → 清空口令 → `refresh()`）+ 已解锁时出 `my-wrap-ready-note`（**进程级**：重启/被锁定后回到未解锁，回本卡再输） | `MyWriteWrapCard.test.tsx` 由 5 例扩到 **8 例**（未解锁两行分开且出输入框 / 已解锁输入框收起 + 进程级说明 / 未发放无输入框且指向管理员 / 需要会话 / 解锁成功真调 `coreL0UnlockWriteForMember('13838528400','memberkeypass-1')` + 清空口令 + 刷新变已解锁 / 口令错误就地报错 / 口令过短不调内核 / 「另一处输入点」文案）；`l0vault.test.ts` 的 `myWriteWrap` 例改钉 `{false,true}` → 发放 `{true,true}` → `lockWrite` 后 `{true,false}`；`memberWriteUnlock.e2e.test.ts` 同口径；`hostL0AdminWriteUnlock.test.ts` 加缺 `write_unlocked` 兜底例 |

> **三道闸门证据**：**A** typecheck 0（双 tsc 含 electron）、oxlint **0/0**（652 文件）、定向 5 套件 **59/59**、全量 `test:gate` 串行 **230 文件 / 2793 例 / 0 失败 / 0 重试**、`check:no-demo` ✅（363 文件零命中）、`validate_project.py` 通过、`code:index` **369 源码 / 138 文档**且 `--check` 最新；**B** 三态在 mock 层逐条断言文案与控件可见性，解锁成功走真 `coreL0UnlockWriteForMember` 且断言「清空口令 + 刷新后变已解锁」，内核层用真 `createTestVault` 钉住 `lockWrite` 后回 `{true,false}`；**C** 变异两处：① `l0vault.myWriteWrap` 的 `write_unlocked` 写死 `false` → `l0vault.test.ts` + `memberWriteUnlock.e2e.test.ts` **2 例真实红灯**；② 卡片 `locked` 去掉 `&& !state.write_unlocked`（已解锁也出输入框）→ 「已发放且已解锁」例真实红灯；均原样还原复绿（39/39）。
> **已知边界**：① `write_unlocked` 是**进程内存态**，只能说明本进程当前能不能写，不落盘、不跨进程；② 成员端仍看不到口令本身，也不显示 `salt/iv/ct`；③ 撤销写口令不会清掉同进程内已解出的 `writeDek`（下次锁定/重启生效），与 R1 边界一致；④ 管理员发放时若自身写密钥已解锁，成员此时 `write_unlocked` 仍可能是 false —— 这正是本轮要讲清的点，**发放 ≠ 已解锁**。


### 批次60 修复轮3：写锁状态读取通道收敛（2026-11-12）

**用户报障**：「账号安全密钥锁已解锁，但是写入页密钥锁提示还未解锁」，并要求「审查其它位置/通道，把这个功能封装起来，需要的地方直接对接」。

**定性（两个缺陷，都不是文案）**：
1. **通道错**：写入页 `coreWriteStatus()` → 内核 `writeUnlocked()` 只有两条路 —— `L0Port.isWriteUnlocked()`（渲染层 `HostL0Port` **没实现**）与 `l0Admin.status()`（IPC `l0:status`，**requireAdmin**）。成员一调就抛 → catch 成 `false` → **恒判未解锁**；连带 `getWriteStatus()` 里 `if (l0_unlocked) pending.flush()` 永不成立，**成员的待重放写入永远不重放**。
2. **不刷新**：写解锁走主进程 IPC、不写 localStorage；写入页只在 receipt/refusal/sid 变化时重读 → 在安全页解锁后本页停在旧值（管理员也会中）。

**同源受害面（一并审查出的）**：首页红条（`shell/overview.ts` 的 `l0Write`）、壳层状态栏写锁格、层级条 L0 标题 —— 全部从 `l0:status` 取 `write_unlocked`，成员一律读不到（红条误报/状态栏误报「不可用」）。

| 任务→文件 | 实现 | 测试 |
|---|---|---|
| R6 内核三级退化 | `types.ts` `isWriteUnlocked?(): boolean \| Promise<boolean>`；`agent.ts` `writeUnlocked()`：端口（同步/异步，**说 true 直接采信**；说 false 继续复核）→ `l0Admin.myWriteWrap(当前账号)`（只需登录）→ 老 `status()` → false | `writeStatusAuthority.test.ts` **7 例**（成员 status 抛 E_AUTH_ADMIN 仍读到已解锁 / 同步端口不再多问 / 异步端口 / 端口 false 复核 / 真锁着如实 false / 老主进程退化 / 无端口不冒充） |
| R7 端口补实现 | `l0Port.ts` `HostL0Port.isWriteUnlocked()` 走 `l0:myWriteWrap`（不新增 IPC）；失败抛出以便内核继续退化 | `hostL0AdminWriteUnlock.test.ts` 既有通道断言覆盖 |
| R8 统一读取口（封装） | **新增 `src/web/shared/l0WriteState.ts`**：`readL0WriteState(): {unlocked:boolean\|null, pending, source:'kernel'\|'unavailable', detail}` + `onL0WriteStateChanged`。读不到回 `null` 并带真实 detail，**绝不冒充 false** | `shared/__tests__/l0WriteState.test.ts` **3 例**（已解锁/锁定/**内核报错→null+detail**） |
| R9 消费方全部对接 | `shell/statusbar.ts` 新增 `loadL0Write()` 与 `StatusSnapshot.l0Write`；`shell/overview.ts` 首页 `l0Write` 改用它（删掉对 `loadL0Status` 的依赖）；`shell/layers.ts` 视图加 `l0Write`；`Workspace.tsx` 状态栏与层级条**写锁读 `l0Write`、查阅锁仍读 `l0`**（两把锁本就走不同通道，标题里分别写「读不到（需管理员）」与「读不到（原因）」）；`write/coreWrite.ts` `coreWriteStatus` 改为委托 `readL0WriteState`（读不到抛错，页面显示「状态不可读」）；`WritePage` 订阅 `onL0WriteLockChanged` → 别处解锁后立即重读 | `shell/__tests__/statusbarL0Write.test.ts` **3 例**（ok true / ok false / 读不到带原因）；`workspace.test.tsx` 增 1 例「成员查阅锁读不到但写锁仍按真值显示」；`WritePage.l0locked.test.tsx` 增 1 例「别处解锁 + 广播信号 → masthead 变已解锁」；`layers.test.ts` 补 mock |

> **三道闸门证据**：**A** typecheck 0（双 tsc）、oxlint **0/0**（655 文件）、`src/web` 全量 **129 文件 / 1287 例**、`test:gate` 串行 **232 文件 / 2805 例 / 0 失败 / 0 重试**、`check:no-demo` ✅（364 文件）、`code:index` 370 源码/138 文档；**B** 三条通道各自钉住映射（内核三级退化、读取口 null 语义、状态栏 ok/unavailable），UI 层用「成员查阅锁读不到 + 写锁可读」的真实分裂态断言并列显示；**C** 变异三处：① `readL0WriteState` 读不到时改回 `unlocked:false` → 1 例红；② `loadL0Write` 恒 `unavailable` → 3 例红；③ 早前 `agent.writeUnlocked` 去掉 `myWriteWrap` 兜底 → 2 例红；均原样还原复绿。
> **已知边界**：① `unlocked` 仍是**进程内存态**，不落盘、不跨进程；② 查阅锁/授权/管理字段仍只有管理员读得到（`l0:status` 的门禁没有放松，只是不再拿它当写锁的唯一来源）；③ `readL0WriteState` 不缓存，每次调用一次 IPC（状态栏/首页都是按需重读，未做定时轮询）；④ 尚未覆盖 `L0SplitCard` / `L0MigrateCard` 直连的 `l0:status` —— 它们是管理员专属危险操作卡，成员根本进不去，保持原样。

### 批次60 修复轮4：首页写锁提示不消失（2026-11-12）

**用户报障**：「写入页解锁后首页还提示 L0 写密钥未解锁」。

**定性（两层，均非文案）**：
1. **读不到真值**：修复轮3 让写锁改走 `l0:myWriteWrap`，但那条通道**要会话**（`currentSessionId()` 按登录态派生）。首页 `index.html` 是独立文档、壳层 iframe 里会话未传到 / 未登录时为 `null` → 窄口子被拒 → 内核继续退化到 `l0Admin.status()`（**requireAdmin**）→ 成员抛错 / 退到底部 → `false` → 红条常驻。**根因是把「进程级全局事实」挂在了「账号私有查询」上。**
2. **不重读**：首页只监听 `storage`，而 `storage` 事件**只在其它同源文档触发**、后台 iframe 不保证收到；`WritePage` 升级后会上写 `memdesk.l0.writeLockSignal.v1`，但首页在后台错过该事件就永远停在旧快照。

| 任务→文件 | 实现 | 测试 |
|---|---|---|
| R10 新增无鉴权只读布尔通道 | `ipcChannels.ts` 加 `l0WriteUnlocked: 'l0:writeUnlocked'`（注释写明「只回一个布尔、不需要登录」）；`preload.ts` `writeUnlocked: () => ipcRenderer.invoke(IPC.l0WriteUnlocked)`；`hostBridge.ts` `HostMethod` 联合 + `CHANNEL_TO_NATIVE` 两处登记；`main.ts` `handleIpc(IPC.l0WriteUnlocked, async () => ({ ok: true, write_unlocked: vault.isWriteUnlocked() }))`（放在 `l0WriteLock` 之前，不取会话、不取管理员） | `electron/__tests__/ipcChannels.test.ts` 既有静态断言自动覆盖「每个 channel 都真注册、preload 不硬编码字符串」 |
| R11 端口改走该通道 | `l0Port.ts` `HostL0Port.isWriteUnlocked()` 改为 `hostCall('l0:writeUnlocked', [])`——**空参数数组**，不再带 `currentSessionId()`；失败仍抛出，内核还能继续退化（老主进程兼容） | 新增 `shared/__tests__/hostL0WriteUnlocked.test.ts` **4 例**（走对通道且参数为空数组 / 不落到 `l0:myWriteWrap`·`l0:status` / true·false·缺字段三态 / 通道失败要抛不吞成 false） |
| R12 首页回前台补读 | `overview/OverviewPage.tsx`：`storage` 监听之外加 `onWake = () => { if (document.visibilityState !== 'hidden') void reload(); }`，挂 `window.focus` + `document.visibilitychange`，卸载时一并移除（hidden 时**不**白跑一次取数） | 新增 `overview/__tests__/overviewPageWake.test.tsx` **3 例**（focus → 重读且红条消失 / visibilitychange 可见 → 重读 / hidden → 不重读） |

> **三道闸门证据**：**A** typecheck 0（双 tsc 含 electron 工程）、oxlint **0/0**（656 文件）、定向 `overview/shell/write/shared + writeStatusAuthority + ipcChannels` **41 文件 / 358 例全绿**、全量见提交日志；**B** 通道层用「参数必须是空数组」钉死「不再依赖会话」这一根因，页面层用真 React 渲染 + 假快照切换（锁定 → 已解锁）断言红条真实消失，hidden 分支断言**不**触发取数（避免白跑）；**C** 变异两处：① `HostL0Port.isWriteUnlocked` 改回 `l0:myWriteWrap + currentSessionId()` → 新单测 **2 例真实红灯**；② `onWake` 条件改成恒不等（永不重读）→ 唤醒用例 **2 例真实红灯**（hidden 例本就该绿）；均原样还原复绿。
> **已知边界**：① `l0:writeUnlocked` 只回一个布尔，**不含**任何密钥材料、也不含 pending 计数（pending 仍走内核 `getWriteStatus`）；② 该通道不做鉴权 → 同机任意渲染层文档都能知道「写密钥在不在内存」，这本身不是秘密（写不写得进去一试即知），但**它不授予任何写入能力**；③ `focus/visibilitychange` 是「补读」而非「实时推送」，多显示器且两窗都可见时以 storage 信号为主导路径；④ 首页 `hidden` 期间错过的事件仍可能漏一次，回前台必补 —— 这是刻意的成本取舍（不做轮询）。

### 批次60 修复轮5：首页（iframe）解锁后红条不消失的真正根因（2026-11-12 深夜）

**用户实测**：轮3（只读通道）+ 轮4（首页 onWake/storage 补读）后仍报「写入页解锁后首页还提示 L0 写密钥未解锁」。前两轮都在「首页能重新取数」的假设上修，但首页在真实架构下根本不重新取数 —— 这才是没生效的根因。

**架构真相（前两轮漏看）**：首页 `index.html` **不是顶层窗口**，而是壳层 `Workspace.tsx` 中心区用 `<iframe key={t.id-reloadNonce} src=/index.html>` 嵌入的（`workspace.test.tsx` 断言「中心区嵌入真实 index.html（iframe）」）。这导致：
1. 首页 iframe 在用户停在写入/安全页时处于**后台（display:none）**，**会错过 `storage` 事件**（`l0WriteLockSignal.ts` 自己的注释也写「后台 iframe 不保证收到」）；
2. 首页 iframe 内的 `onWake`（`focus`/`visibilitychange`）对**「切换 shell 标签」完全无效** —— iframe 始终 `visible`（只 CSS 显隐）、壳层窗口级焦点不冒泡进 iframe；
3. 切换标签时首页 iframe 只是 CSS 显隐、`key` 不变 → **不重挂**，停在解锁前快照。
⇒ 轮3/轮4 的「改通道 + onWake + storage」全部建立在错误前提上，所以无效。

| 任务→文件 | 实现 | 测试 |
|---|---|---|
| R13 壳层驱动重挂首页 | `Workspace.tsx`：新增 `homeReloadNonce` state；写锁信号监听 `onL0WriteLockChanged(() => { refreshStatus(); setHomeReloadNonce(n=>n+1); })`（壳层是 native 顶层，`storage` 事件可靠，且首页 iframe 后台不丢）；首页 iframe `key` 由 `home-${reloadNonce}-${homeReloadNonce}` 构成，nonce 递增即重挂 → 重新 `loadOverview` 拿写锁真值。**专用 nonce 只重挂 home，不打断其它中心页**。 | 新增 `shell/__tests__/workspace.test.tsx` 用例 **1 例**：渲染壳层 → dispatch 写锁信号 → 断言首页 iframe **DOM 节点被替换**（=重挂），且 src 仍指向 `/index.html` |

> **三道闸门证据**：**A** typecheck 0（双 tsc）、oxlint **0/0**（658 文件）、定向 `shell+overview+write+shared` **39 文件 / 344 例全绿**（含新增 1 例）、全量见下；**B** 用例断言「iframe 节点引用变化」而非依赖不可见的 React `key`，真实钉住「重挂」；**C** 变异：去掉首页 iframe `key` 里的 `homeReloadNonce`（失去重挂能力）→ 新用例**真实红灯**（超时，`before===after`）；原样还原复绿。
> **已知边界**：① 只重挂 home（唯一显示写锁红条的中心页）；写入页自身用 `onL0WriteLockChanged` 重读、状态栏用 `refreshStatus`，均已覆盖；② 若用户在 home 激活时由别处触发信号（罕见），重挂 home 也无害；③ 仍保留轮4 的 `onWake` 作为「最小化窗口再恢复」的补充（对切换标签无效，但无害）。

### 批次60 修复轮6：轮5 依赖的跨 iframe storage 信号在真机不可靠 → 改由「切回首页 tab」强制重挂（2026-11-12 深夜，用户实测轮5 仍失败）

**用户实测**：轮5 打包后用户实测仍报「首页红条不消失」。核验新包 `app.asar`（`workspace-BAocNhUh.js`）首页 iframe `key` 确已为三段式 `home-${reloadNonce}-${homeReloadNonce}`，证明轮5 代码进了构建产物；但真机仍无效 → 根因不在「是否重挂」，而在**轮5 依赖的「跨 iframe 的 storage 信号」在 Electron 下未必可靠到达壳层**：用户在安全/写入页解锁写密钥 → `signalL0WriteLockChanged()` 写 localStorage → 期望壳层收到 `storage` 事件触发重挂，但该信号可能根本没到壳层 → 壳层 `homeReloadNonce` 不递增 → 首页不重挂。

**修复（双保险，不再依赖 storage 信号）**：`Workspace.tsx` 新增 effect —— 每次 `activeId` 变为 `'home'`（用户切回首页 tab），**无条件** `setHomeReloadNonce(n=>n+1)` → 首页 iframe `key` 变化 → 重挂 → 重新 `loadOverview` 拿写锁真值。纯 React 状态触发，100% 可靠，覆盖「在其它页解锁后切回首页」这一主路径。轮5 信号监听保留（负责首页在前台时即时刷新），二者互补。

| 任务→文件 | 实现 | 测试 |
|---|---|---|
| R14 切回首页强制重挂 | `Workspace.tsx`：新增 effect `useEffect(() => { if (activeId === 'home') setHomeReloadNonce(n=>n+1); }, [activeId, setHomeReloadNonce])`；轮5 信号监听保留。 | 新增 `shell/__tests__/workspace.test.tsx` 轮6 用例 **1 例**：渲染壳层 → 打开「账号与安全」tab（离开首页）→ 切回首页 tab → 断言首页 iframe **DOM 节点被替换**（=重挂）且 src 仍 `/index.html` |

> **三道闸门证据**：**A** typecheck 0（双 tsc）、oxlint **0/0**（658 文件）、code:index **370·138** 且 `--check` 最新；**B** 轮6 用例断言「切回首页 → iframe 节点引用变化」，真实钉住「重挂」（轮5 信号用例仍绿，共 60 例 shell 测试全绿）；**C** 变异：把轮6 effect 的 `if (activeId === 'home')` 改成 `if (false)` → 轮6 用例**真实红灯**（切回首页不再重挂、`before===after`）；原样还原复绿。
> **已知边界**：① 切回首页一律重挂（重新 loadOverview），会重取数、丢失首页滚动位置，但保证写锁等状态为最新；② 仅 home 受影响（唯一显示写锁红条的中心页）；③ 轮5 信号监听 + 轮6 切回 tab 双触发，互不冲突（重复重挂幂等）。

**待办（用户约定：自测完等实测+确认才提交）**：重打包验证产物含新逻辑 → 【停·等用户实测】→【停·等确认】→ 提交轮5+轮6 文件（`Workspace.tsx` / `workspace.test.tsx` / `code-map.md` 台账）+ 排除 recall-echo 在途改动（`mcpHttp.ts`/`recallInsight.ts` 等）。

---

## 自我进化 · 可验证的自动生长（M0–M4 · 2026-11-14）

- 规格：[`specs/tasks/SELF-EVOLUTION.md`](tasks/SELF-EVOLUTION.md)（阶段总表 §3、AC §4–§8、诚实边界 §10）。
- 一条闭环：**观测（per-hit 四分量入库）→ 配对（反馈归因到召回）→ 离线重算（只换权重）→ 判定（NDCG 提升 + 符号检验 + 护栏）→ 采纳（原子写 + 版本）→ 回诊 → 不达标自动回滚**。默认 `mode='suggest'`，行为与落地前逐字一致。

| 阶段 | 任务→文件 | 实现 | 测试 |
|---|---|---|---|
| M0-1/2 | `core/memagent/forgetting.ts` | 打分拆 `scoreParts`（f/imp/conf/boost）→ `scoreFromParts` 合成，`scoreMemory` 退化为薄包装（行为逐位不变） | `__tests__/scoreParts.test.ts`（5 例：分量口径 + 逐位一致 + pinned 0.15 浮点容差） |
| M0-3/5 | `web/growth/GrowthPanels.tsx`（`DeltaPanel`）、`web/growth/EvolutionSettingsCard.tsx`、`shared/growthConfig.ts`、`shared/growthSchedule.ts` | Δ 方向判定带浮点噪声阈值（好/坏/平）不再恒「+」恒绿；进化设置卡（mode / 采样窗口 / 最小样本 / 回滚天数与跌幅 / 护栏冷却与步长 / 调度频率）读写 `growth:v1` | `__tests__/deltaPanel.test.tsx`、`__tests__/evolutionSettingsCard.test.tsx`、`shared/__tests__/growthConfig.test.ts`、`growthSchedule.test.ts` |
| M1-2 | `core/memagent/agent.ts`、`forgetting.ts#buildMemsDetail` | 召回审计追加 `mems_detail`：`[mem_id, relevance, f, imp, conf, boost]`（3 位小数，按 `min(topK, sample_top_n)` 截断），与 `scoreParts` 同源 | `__tests__/memsDetail.test.ts`（6 例） |
| M1-3 | `core/memagent/mcpManageTools.ts`、`mcpSchema.ts`、`types.ts` | `feedback` 收可选 `recall_id`：显式 id 须真实存在**且**该召回 `detail.mems` 含该 mem 才 `linked`，否则只 `linked:false` 不冒充标签；关联成功写 `recall_feedback` 审计 | `__tests__/mcpManageTools.test.ts`（M1-3/M1-4 共 6 例） |
| M2 | `core/memagent/evolution/recallEval.ts`（纯函数零写入） | 同批数据重算 NDCG@k、配对符号检验（双侧精确二项，`p≤0.10`）、护栏 `reject_ratio`/`evidence_thin_ratio` 上升 ≤0.02、弱标签单独评估；旧审计无 `mems_detail` → `skippedOld` | `__tests__/recallEval.test.ts`（11 例） |
| M3 | `core/memagent/evolution/{registry,versioning,loop}.ts`、`core/memagent/paramsSnapshot.ts`、`electron/main.ts` | 五态决策（adopted/rejected/insufficient/guarded/rolled_back）；`off` 零审计、`suggest` 只产建议、`auto` 达标 + 护栏过才写；采纳前存 `growth:v1:history:<ulid>`，回诊计划 `rollback_plan.due_at` **采纳时算死**不跟配置走；`consumeGrowthHistory` 回滚 | `__tests__/evolutionLoop.test.ts`（8 例，含「改配置 after_days=30 仍按 +7d 回诊」） |
| M4 | `web/growth/evolutionTimeline.ts`、`web/growth/EvolutionTimelineCard.tsx`、`web/growth/useGrowthReal.ts`、`web/growth/GrowthPage.tsx` | 时间线 = `growth_op` 扁平 `detail.event` 的**纯投影**（跳过旧式 `detail.entry`，交既有 `growthAudit`，不双份）；`suggest_recall_weights` 裁决取 `detail.status`；漂移仪表 `drift = 当前 − 基准`（真实差、不归一化、缺键按基准不按 0）；空账本显「暂无进化记录」不出表；审计没带的字段写明缺什么（P02 门禁禁「—」冒充读数） | `__tests__/evolutionTimeline.test.ts`（8 例）、`__tests__/evolutionTimelineCard.test.tsx`（3 例）；变异 4 组（去 `detail.entry` 跳过 / 漂移归一化 / 漂移列改显当前值 / 空态条件恒假）均「红灯 → 还原 → 复绿」 |

> **诚实边界**：① 评估只在 top N（`sample_top_n`）内，边界外换榜不可知；② 历史召回无埋点，只能从 M1 上线后积累，冷启动显示还需 N 次；③ 标签稀疏是常态，`insufficient` 会长期出现且必须显示缺多少；④ 向量库自身在变，结论只对评估窗口负责；⑤ 判重回归拟合的是历史合并决策，不是「正确决策」。
### M5 —— 可手动验证 + 多族统一（2026-11-14）

| AC | 任务→文件 | 实现 | 测试 |
|---|---|---|---|
| M5-1 审计可解释 | `core/memagent/evolution/loop.ts` | `appendGrowthOp` 的 detail 类型强制 `phase`（evolution/rollback）+ 非空 `reason`；insufficient 写真实计数与 `need`；`rolled_back`/新增 `rollback_kept` 带跌幅与允许值；`feedback_policy` 族每轮落一条审计（request_id 带 `#fb`，避免同轮撞号） | `evolutionLoop.test.ts` M5-1 组 5 例（含「每条 growth_op 都有非空 reason+phase」全分支汇总断言） |
| M5-2 手动可验证 | `web/growth/coreGrowth.ts#coreRunEvolution`、`EvolutionTimelineCard`（`evo-run-now` 按钮 + 回执）、`GrowthPage`、`EvolutionSettingsCard.modeHint` | 与 cron 同一套函数；回执报真实 `added`（前后计数差）/召回决策/回诊状态；`mode=off` → `runEvolutionRound` 与 `runRollbackCheck` 双双短路，零审计且明示「进化已关闭」 | `__tests__/evolutionRun.test.tsx` 4 例 + `evolutionLoop.test.ts`「off 回诊也不写」1 例 |
| M5-3 回诊三态 | `web/growth/evolutionTimeline.ts#rollbackStateOf`、`EvolutionTimelineCard` | none / pending(剩余天数) / overdue / done；done = 该族之后已有 `rolled_back` 或 `rollback_kept`；回诊阶段样本不足不算 done；回诊审计的 `plan` 字段也读 `due_at` | `evolutionTimeline.test.ts` 回诊三态 7 例 + 卡片 1 例 |
| M5-4 判重族版本化与回诊 | `core/memagent/regression.ts`（`DedupRollbackPlan`/`computeDedupRollbackPlan`/`dedupDropExceeded`，采纳改走 `saveConfigWithHistory`）、`evolution/loop.ts#runDedupRollbackCheck`、`electron/main.ts`（`req_evodrb_*`） | 采纳前存 `growth:v1:history:<ulid>`；计划基线 = 采纳时测试集 F1、`due_at` 采纳时算死；回诊用**当前**权重/阈值重算测试集 F1，跌破 `baseline−max_drop` → 回滚上一版并写 `growth_op.rolled_back`，未跌破写 `rollback_kept`，样本不足写 `insufficient`（带 need） | `__tests__/dedupRollback.test.ts` 8 例 |

> **依赖方向**：判重回诊计划定义在 `regression.ts` 而不是 `evolution/registry.ts` —— registry 已 import regression，放那边会形成循环依赖。
> **变异证据（6 组，均红灯→还原→复绿）**：insufficient reason 置空 / 去 `due_at` 完成判定 / 去 off 短路 / `dedupDropExceeded` 恒 false / 版本化不落历史 / 去 `detail.entry` 跳过。

### 错误文案人话化（2026-11-16）

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| `web/shared/kernelLoad.tsx` | 新增 `humanErrorText`（UI 唯一错误文案出口）与 `kernelErrorRaw`（只写 actions.log）；`kernelErrorText` 转为兼容人话包装。剥掉 Electron `Error invoking remote method 'x': Error:` 与 `[E_XXX]` 前缀，登录态/超时/账本占用/写锁未开/未实现等映射成短句技术残片统一兜底，短中文原因原样保留 | `shared/__tests__/kernelLoad.test.tsx` 5 组：IPC 包装串不露方法名、错误码只进日志、三类错误码映射、中文原因保留、残片兜底；变异：登录映射改回 `raw` → kernelLoad/workspace/ProgramLogPanel 共 3 例红灯，还原后 89 例全绿 |
| `web/Home/Dashboard.tsx`、`web/shell/Workspace.tsx`、`StrataScale.tsx`、`strataScale.ts`、`layers.ts`、`statusbar.ts`、`dock.ts`、`taskpane.ts`、`overview.ts`、`overviewPageData.ts`、`Home/ProgramLogPanel.tsx`、`logs/LogCards.tsx` | 首页横幅 / 壳层账本条 / 层级刻度 / 状态栏 / 底部面板 / 任务窗 / 概览面板 / 问账本 / 程序日志 / 审计弹窗统一走人话；横幅文案收短为「账本暂时读不到（不是空的）…」；渲染层再包一层 `humanErrorText`，注入 raw prop 也不漏码 | 全量 `npm test`：287 文件 / 3424 项全绿；Web 侧 `tsc --noEmit` 0 错；`check:no-demo` 通过；`code:index --write` + `--check` 407 源码文件最新。**已知在途阻塞**：`npm run typecheck` 的 electron 工程与 `oxlint` 仅因在途 `src/electron/main.ts` 重复 `dialog` 导入（非本轮改动）报 1 错，web 侧同规则 0 错；待在途任务修复后再跑全量静态门禁。 |

> 口径：错误原文仍完整进 `actions.log`（`kernelErrorRaw`），UI 只给「请先登录，登录后即可查看 / 本机服务响应超时，请重试 / 账本暂时被占用，请稍后重试」等短句；不拿 `Error:`、`E_XXX`、JSON 或 IPC 方法名兜底。按用户约定：本轮只交付代码与证据，**等实测 + 明确确认后才打包/提交**。

### 首页成本卡真实数据 · 四卡等大 · 登出快捷按钮（2026-11-16）

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| `web/AgentOnboard/coreOnboard.ts` | 模型成本卡根因：旧口径只读 `llm_proxy`/`llm_fallback` 的 `detail.cost`，但本机真实 `audit.jsonl` 里这类审计为 0 条 → 永远「未取数」。改为与召回回显 `money.all` 同源：`rollupRecalls` 累计 recall 审计持久化的 `saved_tokens` × 参数快照 `cost_cny_per_mtok`（`normalizeUnitPrice`）；有单价 → `省 ¥X`（`formatCny`，标注估算），无单价 → `省 Nt（未设单价）` 不编造金额，无 recall → 才是未取数。`computeOnboardGains` 加可选 `now` 便于定时口径测试 | `AgentOnboard/__tests__/coreReal.test.ts` 新增 3 组（有单价省额 ¥0.002 / 无单价显真实省量 / 仅 llm_proxy 仍判未取数）；`Home/__tests__/coreHome.test.ts` 效果证据卡改断言真实 recall 省量。变异：未设单价文案加 `·MUTANT` → coreReal 1 例红灯，还原复绿 |
| `web/Home/theme.css` | 四卡不等大根因：`1fr`=`minmax(auto,1fr)` 被长数字/长标题撑宽列、卡内非 flex 脚注不对齐。改 `repeat(4,minmax(0,1fr))` + `.gain{min-width:0;display:flex;flex-direction:column}` + h3 固定 2 行高 + `.desc{flex:1}` 让 `.src` 贴底；窄屏 `repeat(2,minmax(0,1fr))`。按用户「四卡大小要一样」显式要求，属原型 CSS 的获准偏离 | 结构由 `Dashboard.test.tsx` `#effectGains > .gain` 4 卡契约锁；视觉等宽等高的最终判据是用户真机截图实测（CSS 本身不做像素级单测） |
| `web/shell/ShellLoginDialog.tsx`、`web/shell/Workspace.tsx` | 抽出 `logoutCurrentSession()`（POST /api/logout + 清本机 session，后端不可达也清但如实回执），弹窗原 `doLogout` 与新增 QAT 快捷按钮共用同一口径，避免两处分叉。QAT 在「登录」后加 `qa-logout`：登录态可见可点、未登录 `aria-disabled` 并写明原因；点击后提示真实登出结果 | `shell/__tests__/workspace.test.tsx` 新增 2 组（未登录置灰给原因 / 登录态点击真清 session + 状态栏回执）。变异：`disabled: !sessionActive` 改 `false` → 1 例红灯，还原复绿 |

> 三道闸门（2026-11-16）：A 全量 `npm test` 287 文件 / 3428 项全绿、Web `tsc --noEmit` 0 错、改动文件 `oxlint` 0 错、`check:no-demo` 通过、`code:index --write` 407 源码 / 148 文档最新；B 定向 103 项全绿；C 两处变异各判红 1 例、还原后复绿。本轮已由用户实测确认并提交推送 `68be096`（只含 UI 三项 + 人话化，网页对话导出在途改动未纳入）。

### 顶部提示去重 · L0 提示仅登录态显示（2026-11-16）

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| `web/shell/Workspace.tsx`、`web/shell/theme.css` | 删除未登录灰条 `auth-strip`（文案「本地账本仍可读」与 `storageIpc.ts#requireSession` 未登录一律拒绝的真实能力矛盾），只保留由真实读取失败驱动的 `ov-error-strip` 红条；登录入口继续由 QAT / 状态栏 / 页内按钮提供，不依赖灰条。同步删掉死 CSS `.auth-strip*` | `shell/__tests__/workspace.test.tsx`：未登录不再出现 `auth-readonly-strip`、不再有失真文案；未登录且 `storageError` 存在时 `.ov-error-strip + .auth-strip` 总数恒为 1，且唯一那条仍是人话无 IPC 残片。变异：把灰条加回去 → 2 例红灯，还原复绿 |
| `web/overview/OverviewPage.tsx` | `HomeDerived` 新增 `session: boolean`（来自 `OverviewSnapshot.session`，不拿 `sessionText` 猜），三条 L0 提示（写密钥未解锁 / 状态读不到 / 近 30 分钟被挡）渲染条件统一加 `view.session &&`：未登录完全隐藏，登录后同一真实状态照常显示。历史被挡条补 `data-testid="home-l0-blocked-alert"` 供定位 | `overview/__tests__/homeView.test.ts` 新增 session 透传断言；`overview/__tests__/overviewPageWake.test.tsx` 新增 3 组「登录态出现 → 未登录消失」用例。变异：`session: s.session === true` 写死 `true` → 4 例红灯，还原复绿 |
| `web/overview/overviewPageData.ts`、`web/assistant/__tests__/AssistantPage.test.tsx` | 同一失真口径在「问账本」回答里复活：未登录说「本地账本仍可读 / 需要会话的能力只读」。改为「账本查询同样需要登录；登录后即可查看」，已登录则说「已登录会话下账本可查询」，与 `storageIpc.ts#requireSession` 一致 | `assistant/__tests__/AssistantPage.test.tsx` 新增 1 组双向断言（未登录不许出现失真句、登录态照常回答）。变异：把失真句回灌 → 精确红灯 1 例，还原复绿 |

> 测试卫生：`overviewPageWake.test.tsx` 的 hidden 用例原来把 `Document.prototype` 上的 `visibilityState` descriptor 反写进 `document`，污染后续用例的 focus 补读；改为删掉 document 自身覆盖属性，后续用例改走「重读」按钮驱动，不依赖窗口前台状态。
> 测试卫生：`workspace.test.tsx` 的 QAT 登出用例未桩 `/api/logout`，全量并行时真实网络失败偶尔超过 `waitFor` 1s 窗口造成假红（本轮复现 1 次，单文件 64/64 绿、重跑全量绿）；已加 `fetch` 桩并断言 POST 真发出，消除抖动。
> 三道闸门（2026-11-16）：A 全量 `npm test` 290 文件 / 3452 项 EXIT 0、Web `tsc --noEmit` 0 错、改动文件 `oxlint` 0 错、`check:no-demo` 通过、`code:index --write` 409 源码 / 148 文档最新 + `--check` 通过；B 定向 `AssistantPage/workspace/homeView/overviewPageWake` 86 项全绿；C 三处变异分别判红 4 例 / 2 例 / 1 例，还原后复绿。**未打包、未提交、未推送，等用户实测 + 明确确认**。

### 属性检查器默认收起 + 显式收起/展开按钮（2026-11-16）

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| `web/shell/Workspace.tsx` | 用户明确「默认收起、增加收起展开按钮」。初值 `inspCollapsed = true`；收起态右侧保留常驻竖条按钮 `qa-inspector-expand`（`insp-reveal` 样式），QAT 新增 `qa-inspector` 切换按钮（带当前状态 title），检查器标题栏 `qa-inspector-collapse` 只负责收起；右键菜单按状态切换「展开/折叠属性检查器」，视图菜单改「属性检查器」勾选态；「重置布局」回到默认收起。选中项回传、复制 ID、`selectionId → 底部审计` 链路完全不动，折叠只收 UI | `workspace.test.tsx` 新增 3 组（默认收起 + 三入口互切 / QAT 两次回到默认 / 收起再展开不丢选中项）；S4 各用例先走显式展开入口再验真实字段。变异：初值改回 `false` → 3 例红灯；去掉右侧展开入口 → 2 例红灯，还原后 67 项复绿 |
| `web/shell/theme.css` | 新增 `.insp-reveal`（24px 竖排标签，沿用 `--panel2/--mu/--acc` 配色），收起态也有可见可点的展开入口，不依赖右键菜单 | 结构由 `qa-inspector-expand` 存在性与点击后 `.inspector-pane` 去掉 `collapsed` 断言锁；视觉由用户真机实测判定 |

> 三道闸门（2026-11-16）：A 全量 `npm test` 290 文件 / 3455 项 EXIT 0、Web `tsc --noEmit` 0 错、改动文件 `oxlint` 0 错、`check:no-demo` 通过、索引 409 源码 / 148 文档最新 + `--check` 通过；B 定向 `workspace.test.tsx` 67 项全绿；C 两处变异分别判红 3 例 / 2 例，还原后复绿。**未打包、未提交、未推送，等用户实测 + 明确确认**。

### 首页四卡等高 · 解释区去参数渲染 · 今日概览上移（2026-11-16）

用户原话：「卡片长宽大小要统一，解释部分禁止出现参数渲染，用大白话和人话，今日概览向上移动到 L2-L6 补练队列上面」。

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| `web/overview/overviewPage.css` | 四卡不等高根因：`.af-g4` 用了 `align-items: start`（等高拉伸失效），「解释多一行」的第一张卡自己顶高，四卡参差。改 `align-items: stretch` + `.af-g4 > .af-stat { min-height: 96px }`；`.af-stat` 改 `display:flex; flex-direction:column`，`.af-stat .d { flex: 1 1 auto }` 吃掉剩余高度、`.af-stat .src { margin-top: auto }` 让来源行统一贴底 → 等宽（`repeat(4,minmax(0,1fr))` 不变）+ 等高 + 三段对齐 | 新增 `overview/__tests__/overviewCards.test.tsx` 版式契约 3 例（等高 stretch 且不得回退 start / flex 列 + `.d` 吃掉余高 + `.src` 贴底 / 四卡最小高度）；jsdom 不加载外链 CSS，故按 `ribbonLayout.test.ts` 先例直接读 `overviewPage.css` 钉住 |
| `web/AgentOnboard/coreOnboard.ts` | 解释区参数渲染全部清掉（这里是四卡文案唯一来源，首页与接入页共用）：`内核账本·实时（2.4.1 预算）`→`内核账本 · 每次召回实算`、`（9.1 / 9.3 / 9.4）`→`每次命中实算`、`（19.4）`→`按项目统计`、`（19.8 proxy_select_mode=auto）`→`按单价折算`；desc 里的 `平均 payload 750/1500`、`极简 ≤600t、次模式 ≤200t 占位符`、`project_id 共享域（19.4）`、`省额 = 省量 × 参数单价` 一律改成一句人话，真实读数（次数 / 条数 / `t` / 金额）照旧保留；标题去掉 `（反代理 19.8）`；顺带修 `-0%`（省额为 0 时显示 `0%`，负零是计算痕迹不是人话） | `AgentOnboard/__tests__/coreReal.test.ts` 改 2 处旧断言（`750/1500`→`750t` 且不得含 `/1500`；`recall 省量`→`内核账本`+`单价`），新增 2 例：四卡（有数据 + 空账本）`title/desc/src` 一律不匹配 `/2\.4\.1\|9\.[134]\|19\.[48]\|payload\|project_id\|参数单价\|反代理\|proxy_select_mode\|口径/` 且 `src` 仍含「内核账本」；省额 0 → `big === '0%'` |
| `web/overview/OverviewPage.tsx` | 右栏顺序改为 TOKEN 节省率 → **今日概览** → L2–L6 补炼队列 → MCP 接入 → 引擎延迟排行；`EffectCard` 加 `data-testid="home-gain-card"` 便于锁结构与父容器；首行文件头注释同步 | `overviewCards.test.tsx` 结构 2 例：四卡同父容器、同 `af-panel af-stat` class、`.k/.v/.src` 齐全；`home-today` 与 `home-refine` 同父且 `compareDocumentPosition` 证明 today 在前 |

> 文案口径：真实数字（召回次数 / 命中条数 / 共享项目数 / 省量 `t` / 金额）一个不删，只把「参数怎么算的」换成人话；金额仍标「属估算值」，未设单价仍说「金额不估算」，不因为改文案而放松诚实边界。

### 首页模板 1:1 复刻 STRATUM pg-home（2026-11-21，覆盖上表两条 2026-11-16 版式约定）

用户要求：逐页 1:1 复刻设计真源 `stratum-a-full.html`（含页面格式模板，不只换肤），不残留上版任何东西；数据全接真实账本，演示数字不落。

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| `web/overview/overviewPage.css` | 令牌全表换 STRATUM（亮 `#F3F5F8/#0088CC/--r:10px`、暗 `#060B16/#22D3EE`，清除批次57-C 的 `#0E7490/#F7F9FB/--r:8px` 旧版）；组件度量逐条对齐设计稿：主区 `18px 20px 30px`（去 max-width）、`af-head` 新增（h1 18px + sub + right）、`af-btn 6px 13px r8`、`af-alert 8px 13px r10`（bad 不再压文字色）、`af-stat .v 24px mono`、`af-cols 316px`、gap 14、`af-graph 352px`、strata bar 默认 accent（不按层配色）、`af-li 7px 14px`、`af-foot 11px gap16`；删除上版残留：`.af-anoms/.af-anom`、`.l0-lock-*`、`.af-eng-state`、`.af-stops`、`.af-stat .src`、`.af-g4 > .af-stat` min-height（等高拉伸回退设计稿顶对齐）；新增 `.af-mono` 工具类 | `overviewCards.test.tsx` 版式契约改 2 例（`.af-g4` 必须 `align-items:start` 不得 stretch；`.v` mono 24px + `.d.mut` + 无 `.src`），strata 条新增「bar 默认 accent、不得回层色」断言 |
| `web/overview/OverviewPage.tsx` | 页头 `p0-pagehead` → `af-head` 模板（h1 总览工作台 + sub `日期 · UTC+08:00 · 数据根 …` + 右侧「立即备份 / + 写入记忆」，去图标、去「重读」按钮——补读走 focus/visibilitychange 监听，错误文案同步改「切回本页会自动重读」；未登录态保留「去登录」按钮）；L0 提示条统一 `af-alert` 模板（tag L0 + 单行文本 + af-link，去掉自制 `l0-lock-*` 结构，locked 用设计稿默认 accent 档）；异常速览改设计稿模板（`af-alert bad/warn` 行 + rid mono 内联 + `af-note`「正文不进首页…」，hint 修正为「近 30 分钟 · 窗口聚合」——与内核 `L0_LOCK_ANOMALY_WINDOW_MS` 一致，原「近 1 小时」是错的）；四卡去图标位与 `.src` 行（k/v/d 三段）；右栏顺序改设计稿（TOKEN 节省率 → 补炼队列 → MCP 接入 → 引擎延迟排行 → **今日概览回末位**）；补炼/MCP/引擎三个面板头去掉「管理/接入/配置」链接（设计稿 af-ph 只有 h3+hint），补炼队列去 `af-eng-state`/`af-stops`（引擎态并入「运行中/待引擎」行）；引擎排行 hint 改「最近成功拨测」、前三名 accent；sparkline 画线顺序对齐设计稿；strata bar 去内联层色；busy 状态随「重读」按钮一并移除 | `overviewCards.test.tsx` 重写：右栏顺序 4 面板 `compareDocumentPosition` 链式断言（refine→mcp→engine→today）、页头 af-head 结构断言（无 `home-reload`）、异常行 af-alert.bad + hint「近 30 分钟」；`overviewPageWake.test.tsx` `loggedInThenOut` 改走 focus 事件（原点 `home-reload` 按钮，按钮已按设计稿删除） |
> 三道闸门（2026-11-16）：A `tsc --noEmit`（web + electron 双工程）0 错、`oxlint` 0 warning / 0 error（764 文件）、全量 `npm test` **293 文件 / 3505 项全绿**、`check:no-demo` 通过、`code:index --write` 411 源码 / 148 文档最新；B 定向 `coreReal + overviewCards + coreHome + overviewPageWake + homeView` 63 项全绿；C 三处变异（`.af-g4` 改回 `align-items:start` / 今日概览挪回右栏末尾 / 复用卡 `src` 改回 `内核账本·实时（19.4）`）**分别精确判红 1 例、其余 21 例仍绿**，还原后 24 项复绿、扩到 63 项仍全绿。
> 一个坑：CSS 契约断言必须把匹配锁在声明块内（`\{[^}]*`），用 `[\s\S]*?` 会跨块命中 `.af-cols` 有意保留的 `align-items: start`，把「两栏顶对齐」误判成四卡回退。
> 状态：**未打包、未提交、未推送**，等用户实测 + 明确确认。工作区另有在途改动（网页对话导出 `WebChatExport*`、recall hook 状态文件、`recallHard` 权限下放）不属本轮，提交时只精确 `git add` 这 5 个文件。

### 写入页模板 1:1 复刻 STRATUM pg-write（2026-11-21，批次47）

用户要求同首页：1:1 复刻设计真源 `stratum-a-full.html` pg-write（行 1237–1300 视图段 + af-* 组件 CSS 段），不残留上版 v5/p0/wf 任何东西；数据全接真实账本。

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| [theme.css](../src/web/write/theme.css) | 整文件重写：STRATUM 令牌内嵌 `.wr-page`（亮 `#F3F5F8/#0088CC/--r:10px`、暗 `#060B16/#22D3EE`），af 基元子集（head/btn/alert/panel/ph/pb/field/input/select/textarea(88px)/formgrid/pill/stat/bar/table/badge/empty/kv/actline/toast），`wr-cols` 落设计稿 1fr 320px 双栏；wf-*/p0-* 旧版式清零 | `theme-visual.test.ts` CSS 契约（声明块内匹配）+ verify:fast 覆盖率 |
| [WritePage.tsx](../src/web/write/WritePage.tsx) | 重建成设计稿单页模板：af-head（h1 写入记忆 + sub 实算 `质量门 v{QUALITY_GATE_VERSION}`）→ af-cols：左=写入表单 + E_L0_LOCKED warn alert（真被挡才出现）+ 就地解锁卡（warn 边框，已解锁不渲染）+ 回执/占位卡；右=查重预览；底部=最近写入通栏表。**tab 栏/p0-pagehead/页头状态徽标/`L0WriteUnlock` 右栏卡全部移除**（设计稿无右侧按钮区，锁状态由解锁卡如实承载） | `WritePage.test.tsx` STRATUM 模板断言 + `WritePage.session.test.tsx` 回归 |
| [WriteForm.tsx](../src/web/write/WriteForm.tsx) | af-panel 模板：af-ph hint `≈{estimateTokens} tokens · {gateHint}`（实算，不抄设计稿样值 38）；af-formgrid 类别/来源 Agent/session_id 只读/project_id 可修改（修复轮3 行为保留）；标签联想 af-pill + note「点击采纳 · 脱敏在 L1 自动执行」；写入行 af-btn pri + 快路径 note | `WriteForm.test.tsx` 63 项中回归 |
| [DedupCard.tsx](../src/web/write/DedupCard.tsx) | 设计稿右栏「查重预览」：af-stat 词面相似度单值（.k 带阈值/层实算）+ af-bar + 判读 note + 最接近记忆 pill + 内核裁决 note + 「查看净化生长 →」接真实导航 `requestShellView('growth')`（growth 视图真实存在）；诚实化契约（四类结果自动裁决/四维判重/无假刻度）逐句保留 | `DedupCard.test.tsx`（className 改 `af-panel`） |
| [WriteReceiptCard.tsx](../src/web/write/WriteReceiptCard.tsx) | 回执=af-panel+af-badge+af-kv（request_id/memory_id/去重/精炼/时间，四类结果照内核真实返回）；被拒卡=未落库原因+request_id（未签发如实写）；最近写入=设计稿四列表（时间/mem_id/动作/层），**`WriteReceiptTable` 整体删除**（tab 版式残留） | `WritePage.test.tsx` 修复轮4 两断言保留 |
| [WriteL0UnlockCard.tsx](../src/web/write/WriteL0UnlockCard.tsx) | 重写为设计稿「就地解锁 L0 写密钥」warn 边框面板：密码框+「解锁并自动重放」同行 nowrap（设计稿 flex-wrap:nowrap）；admin 管理密码 / §4.4.4-B 成员写解锁口令 / 未登录 need-admin 三路径原语义；密码边界不变 | `WritePage.l0locked.test.tsx`（`l0-unlock-done` 改为「解锁卡收起」断言） |
> 三道闸门（2026-11-21）：A `npm run verify:fast` 全绿（typecheck + oxlint + 索引新鲜度 + 覆盖率 81.91%/73.93%/78.56%/85.19%；首次 0xC0000409 并发抖动复跑即绿）；B 写入页 6 文件 **63 项全绿**（STRATUM 模板/四类回执/L0 锁定/成员自解锁/信号广播全正向）；C 变异验证：拆掉 `rows.filter(filter_code===null)`（把质量门拦截算进最近写入）→ `WritePage.test.tsx` 修复轮4 精确判红，还原后 63 项复绿（另试 `showUnlockCard` 恒真变异——该判定与异步状态刷新冗余、非有效变异位，如实记录）。
> 状态：**未提交、未推送**；交付闭环（关端→打包→验产物→启端→核运行态）已走完，等用户目视验收。

### Agent 接入页模板 1:1 复刻 STRATUM pg-agent（2026-11-21，批次48-STRATUM，编号与 A23/A29 批次48 区分）

用户要求同首页/写入页：1:1 复刻设计真源 `stratum-a-full.html` pg-agent 段（行 503–552 视图段 + af 基元 CSS），不残留旧 p0/tab 版式任何东西；数据全接真实账本，演示数字（成功率 98.2%/320ms/****9f2e/15:38）一律不落。

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| [theme.css](../src/web/AgentOnboard/theme.css) | 整文件重写：`.aob-page` 作用域令牌（亮暗两套）+ af 基元子集（head/btn+pri+danger+sm+off/alert+tag/panel/ph+hint/pb/note/row/g3/badge 5 色/pill/kv/table+scrollx+`.aob-detail-row` 详情行/field/input/select/textarea/formgrid/switch/check/steps+step+cur+**`.pend` 灰圈数字变体（诚实化新增，待触发步态）/det+det-b/pre/li/empty/toast/aob-gate 登录门禁/响应式 ≤900 单列）；保留布局辅助类（found/found-head/found-meta/sw/test-*/inject）；**p0-*/card/btn/pill/metrics/stages/errbox 旧版式清零** | verify:fast 覆盖率 + `check:no-demo` |
| [AgentOnboardPage.tsx](../src/web/AgentOnboard/AgentOnboardPage.tsx) | **单页化，删 4 页签**（接入概览/MCP 客户端/探针结果/接入配置）：af-head（h1 Agent 接入 + 设计稿 sub + right 手动检测/撤销并重接）→ failureNode af-alert warn → **流水线 af-panel 三步 af-steps**（扫描/绑定/拨测，步态 done/cur/pend 实算，hint 带 `trigger={lastTrigger} · sid 记账去重`，note 全实算：命中 N Agent/M 客户端、auto_bind 审计 ×N、agent_test 真实写审计）→ OneClickOnboard → **af-g3 卡区**（空态 af-empty）→ mcp-wire-summary af-note → McpClientsPanel → WebChatExportCard。新增 `lastTrigger` state（login/auto/manual）；**概览表/探针表随页签移除**（指标由卡片 af-kv 承载、回执由测试面板承载） | `AgentOnboardPage.test.tsx` 16 处断言改新契约（`#cards > .af-panel`/`pipeline-steps .af-step[data-state]`/pipeline-hint/af-kv/alert-err/手动提示 adjacent-tr） |
| [AgentCard.tsx](../src/web/AgentOnboard/AgentCard.tsx) | af-panel + af-ph(h3+af-badge) + **af-kv 四行**（连通态/成功率·平均延时实算、注记 `· 租户 {tenant}`、密钥尾号/轮换、最近拨测/轮换——无样本如实写「未取数 · 无有效样本」「未取数 · 无拨测样本」，check-no-demo 禁「—」；成功率<95% 用 `dd.warn`）+ badgeOf（OPEN→熔断中 bad / HALF_OPEN→半开 warn / CONNECTED ok / degraded→⚠ 降级 warn / 未配置）+ 降级/R4 alert（`data-err` 只在有错时渲染）+ af-det「接入配置」内嵌五子组件 + af-row（测试/轮换密钥/保存配置/**吊销 onRevoke 可选——容器按 discovered 是否含同名才传**） | `AgentCard.test.tsx` 9 处断言（af-kv dds、statusdot→textContent、`.warn.show`→`.af-alert.warn`、`[data-err]`、mask getAllByText、Codex 降级、⚡按钮名） |
| [McpClientsPanel.tsx](../src/web/AgentOnboard/McpClientsPanel.tsx) | af-panel + af-ph（h3 + hint 内嵌 `mcp-scanned-at` + ⚡一键适配全部/刷新状态/⇄全改stdio）+ endpoint/mode/server-live af-row + af-alert 四种（browser/scan-error/admin-gate/live-failed）+ **七态总览 af-note**（`mcp-state-{s}`）+ **af-table 六列**（客户端 b+transport/live 徽标 / 状态短徽标 STATE_BADGE（完整语义在 title）/ 身份头 ✓id/缺失 / 建议 guideFor 全文 / 操作 af-btn sm 组）+ 行下 `.aob-detail-row` af-det 详情（触发规则/foundUrl/snippet pre/manual-hint）+ af-empty + 操作说明 af-det + 表尾 af-note 设计稿原文 + 安全说明。**全部逻辑原样保留**（七态/live 实测/12s 轮询/循环检测/stdio 零维护/⚠ 待生效文案） | `McpClientsPanel.test.tsx` 6 处断言（af-table/af-detail-row/hint 徽标/⚡名） |
| [OneClickOnboard.tsx](../src/web/AgentOnboard/OneClickOnboard.tsx) + 五子组件 + FormBadge | af-panel「扫描明细 · 一键接入本机 Agent（19.9）」+ af-row（⚡/FormBadge/af-pill scanState）+ autoOnboardBadge 行 + af-det 信号源 af-check/发现行/已安装行/原理 note；FoundCard 统一外壳 af-badge（BADGE_CLS p0:acc p1:ok p2:warn p3:''）；**旧四段 stages 动画删除**（stageIndex 保留在 Props 但不再渲染，步进由容器层三步流水线承载）；五子组件 `.row`→af-row、checkbox 加 af-switch、pill→af-badge（ChannelConfig SHA-256 / KeyMgmt data-mask+超90天 warn）；data-tool/data-iso/data-chan/#formBadge 全保留 | `components.test.tsx` 3 处断言（found-head af-badge 结构、scanState 直读、stages→容器层） |
| [WebChatExportCard.tsx](../src/web/AgentOnboard/WebChatExportCard.tsx) | 只换壳：card→af-panel+af-ph（标题「自带插件导出（网页版对话接入）」+hint）+af-pb af-stack；btn→af-btn；purge 输入加 af-input；testid 全保留（功能为批次44/用户 2026-11-16 需求成果，不动） | `WebChatExportCard.test.tsx` 原样全绿 |

> 诚实化边界：设计稿演示值（98.2%/320ms/****9f2e/15:38 等）一律不落，卡片指标全部来自 `AgentRealStats` 真实拨测审计，无样本写「未取数」；`.af-step.pend` 是为「待触发」诚实态新增的灰圈数字变体（设计稿只有 done/cur 两态）；旧「探针结果/接入配置」两页签的信息按设计稿归位——探针回执在卡片测试面板、接入配置在卡片 af-det、MCP 状态在六列表。
> 三道闸门：A `npm run verify:fast` 全绿（typecheck + oxlint + 索引新鲜 + vitest **319 文件 / 4030 例**全绿，覆盖率 81.9%/73.89%/78.59%/85.17%；`code:index --write` 441 源码/155 文档）；B AgentOnboard 定向 **164 例全绿**（11 文件）；C 变异 `badgeOf` `'OPEN'`→`'XOPEN'` → AgentCard 熔断用例精确判红（1 failed/11 绿），还原后 12 例复绿。
> 交付闭环：关端（进程 0 + 8200~8204 无 LISTENING）→ `npm run package` → 安装包 123.3MB SHA256 `2438DAEFBB3733C2ECBA18D678666191DDD3182EA1A5331AB2F21C5786B3703E`（`git diff -- package.json` 为空；main.cjs 与 asar.unpacked 逐字节一致；asar 含 `aob-page`/`pipeline-steps`/`af-g3`，旧类 `agent-panel-0`/`agent-tab-` 0 命中）→ 启端 `bootstrap:done` + 8200~8204 全 LISTENING。
> 状态：**未提交、未推送**，等用户目视验收。手动验证步骤见 [MANUAL-TEST-FIX-BATCH-48.md](MANUAL-TEST-FIX-BATCH-48.md)。

### 监控告警页 1:1 复刻 STRATUM pg-monitor + 功能导航跟随主题（2026-11-21，批次49-STRATUM）

两项同批：①用户要求「功能导航要和系统颜色变化而变化，浅色就是浅色深色就是深色」——rail 令牌原在浅色主题下也写死深墨蓝；②监控告警页按设计真源 `stratum-a-full.html` pg-monitor 段（行 891–920）1:1 复刻，不残留 p0-* 旧版式，数据全接真实账本、演示数字（3/3、180ms、15:40 等）一律不落。

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| [shell/theme.css](../src/web/shell/theme.css) | 浅色 `:root` rail 令牌改跟随主题（`--rail: var(--surface2)` / `--rail-ink: var(--muted)` / `--rail-active: var(--brand)` / `--rail-on: var(--ink)` / `--rail-hover/--rail-line/--rail-hot` 令牌化）；深色块保留原深值（`--rail: #04070F`）；`.tcount.hot` 改 `var(--rail-hot, var(--c-l5))` | `aTokens.test.ts` rail 断言新契约（浅色 var 引用 + 深色保留深值）；`ribbonLayout.test.ts` 用例名改「跟随主题」 |
| [monitor/theme.css](../src/web/monitor/theme.css) | 整文件重写：`.mon-page` 作用域令牌（亮暗两套，深色走 `html[data-theme="dark"]`）+ af 基元子集（stack/head/btn+sm/link/panel/ph+hint/pb/note/row/g3/select/chip+on/badge 4 色/stat（.v mono 24px em 小字 .d ok/.mut）/det+det-b/tl（.ti 左 2px 色边 err/wrn + .tm 52px）/empty/li/响应式 ≤900 单列）；指标卡辅助类改名 `mon-mcard`（crit/warn/empty 染色、mgrid/mval/mparts/level 度量按 af 令牌取值）；**p0-mcard/p0-mgroup/p0-mhead/p0-tl 旧版式清零** | `check:no-demo` + verify:fast 覆盖率 |
| [MonitorPage.tsx](../src/web/monitor/MonitorPage.tsx) | af-head（h1 监控告警 + 设计稿 sub「指标只来自真实账本 · 无数据显「— 未采集」…」+ right 刷新 af-btn=retry）→ 筛选 af-row（级别 af-select 110px + **1h/24h/7d af-chip 按钮**替代下拉 + 宿主 Agent af-select 150px + 空账本注释 + 命中 N 条 + 账本规模）→ **af-g3 六格 af-stat**（`monitor-summary`）→ **af-det「全部指标」折叠**收 20 卡 8 组（P6-T3 全量保留）→ 后台操作状态 af-panel（REQ-013 C5 保功能）→ AlertTimeline（hint 带窗口标签）。三态加载 / useMonitorMirror / useHostTheme 保留 | `MonitorPage.test.tsx` 原契约全绿 + 新增 3 例（无 summary 不渲染六格 / chips 真过滤 + hint 换窗 / 刷新按钮） |
| [useMonitorReal.ts](../src/web/monitor/useMonitorReal.ts) | 新增 `SummaryStat` + `summaryFromLedger(cards, mems, audits, now)` 六格真实派生：①Agent 健康=连通率卡+熔断态（tone 取两者最差级别，OPEN 不被 100% 掩盖）②补炼队列=精炼队列卡 pending ③冷存储=mems cold+dormant 计数（归档另计）④人工审核=待裁决卡（>0 warn）⑤检索 P95=24h 窗 recall latency_ms p95（独立于 1h 卡，窗口如实标 24h）⑥今日召回=本地零点起 recall 审计数（0 是真实值）；空态值位整串「— 未采集」（check-no-demo 禁裸「—」）；`loadRealMonitorData` 回执增 `summary` | `metricsHonesty.test.tsx` 新增 3 例（空账本 0/未采集分明 / 全真实值+24h 窗外不计入 / 未采集整串契约） |
| [MetricGrid.tsx](../src/web/monitor/MetricGrid.tsx) / [AlertTimeline.tsx](../src/web/monitor/AlertTimeline.tsx) | MetricGrid 换壳 af-panel+af-ph+af-pb（组头 h3+af-badge N 项）+ mon-mcard（data-testid 全保留）；AlertTimeline 换 af-tl（.tm 时间 + b 标题 + af-note af-mono 元信息行 agent=…·rid 深链·处置→），hint=`monitor_alert · {窗口} · N 条`，深链 audit/memory 全保留，删未用的 onJump 兼容参数 | 两文件原断言全绿（`.mval`/`alert-mem-0`/`alert-empty` 等） |
| [e2e/monitor.spec.ts](../e2e/monitor.spec.ts) | 适配折叠：先点开 `metrics-det` summary 再断言 metric-grid 可见；`.p0-mcard`→`.mon-mcard`；新增六格 `monitor-summary .af-stat` =6 断言；用例名 13→20 | e2e 依赖 dist + 浏览器栈，本环境未执行；单测已钉住同等口径 |

> 诚实化边界：六格全部真实派生（空账本冷存储/人工审核/今日召回显真实 0，健康/补炼/P95 显「— 未采集」）；设计稿演示值（3/3、180ms、coder-01、15:40）一律不落；Agent 下拉仍由 monitor_alert + created_by_agent 派生（A25 口径不变）。
> 三道闸门：A `npm run verify:fast` 全绿（typecheck + oxlint + 索引新鲜 + vitest **319 文件 / 4036 例**，覆盖率达标）；B 监控定向 **77 例全绿**（5 文件，含批次49 新增 6 例）；C 变异 `summaryFromLedger` 冷存储 `v: String(coldDormant)`→`v: '0'` → metricsHonesty 全真实值用例精确判红，还原后 77 例复绿。
> 状态：**未提交、未推送**，等用户目视验收；手动验证步骤见 [MANUAL-TEST-FIX-BATCH-49.md](MANUAL-TEST-FIX-BATCH-49.md)。

### 批次50：顶栏可点性 + 图标让位 + 滚动条跟随主题 + 全部指标卡配色统一（2026-11-21）

用户实测监控页截图反馈三项：①顶栏「目前不可点」+「最小化最大化下面有图标没有显示出来」；②竖向滚动条不随应用内主题变化（浅色下仍是 Chromium 默认深灰）；③「全部指标」折叠内小卡片与上方六格配色不统一。

| 根因 → 文件 | 修复 | 钉子测试 |
|---|---|---|
| Electron 拖拽区 `no-drag` 白名单漏 `.tb-themes/.tb-tbtn/.tb-wizard/.tb-avatar/.tb-role/.tb-tag` → 主题三联/首启向导/头像·角色落在拖拽区点击无效（[theme.css](../src/web/shell/theme.css)） | no-drag 白名单补齐六类控件 | [ribbonLayout.test.ts](../src/web/shell/__tests__/ribbonLayout.test.ts) 批次50 用例：白名单含全部选择器 |
| `win-space`（系统三按钮占位）是绝对定位不参与布局 → 标题栏右侧内容（头像·角色）伸进 titleBarOverlay（高 32px 不透明底）下面被盖住 → 「最小化最大化下面图标显示不出来」 | `.shell.electron .titlebar` 增 `padding-right: calc(135px * var(--shell-zoom, 1))` 让位 | 同上用例钉 `padding-right` 契约；变异删除判红后还原复绿 |
| 滚动条无任何自定义规则 → Chromium 默认深灰跟随系统 nativeTheme 而非应用内主题（[shell/theme.css](../src/web/shell/theme.css) + [shared/p0.css](../src/web/shared/p0.css)） | 两处加令牌化滚动条规则（thumb=`color-mix(in srgb, var(--muted) 40%, transparent)`，track/corner 透明），浅色浅 / 深色深 | ribbonLayout 用例断言 thumb 用 `var(--muted)` 且禁写死色值 |
| `mon-mcard` 用 `--surface2` 底 + 4px 圆角，与上方六格 af-stat（`--surface` + 10px）不一致（[monitor/theme.css](../src/web/monitor/theme.css)） | 统一为 surface 底 + line 边 + 10px 圆角（crit/warn 染色本就混 surface，同源） | [metricsHonesty.test.tsx](../src/web/monitor/__tests__/metricsHonesty.test.tsx) 批次50 视觉契约用例 |

> 顶栏功能本身此前已全部接线（搜索=命令面板、主题三联=setTheme、⚙=首启向导、qa 八钮、头像=登录、回到工作台）——用户看到的「不可点」纯属拖拽区吞事件，非功能缺失。
> 三道闸门：A 静态门禁绿（typecheck/oxlint/索引新鲜）；B 全量 vitest 经 `npm run test:gate`（319 文件 / 4038 例；verify:fast 连续两次 0xC0000409 原生崩溃后按批次48 口径改走 test:gate：片3 首跑原生崩溃自动重试，二次 1 例 WritePage 集成偶发失败、单跑 13/13 复绿，其余 4037 例全绿）；C 变异删 `padding-right` → ribbonLayout 批次50 用例精确判红，还原复绿；定向 47/47 两轮绿。
> 交付闭环：安装包 123.3MB SHA256 `E9A851E805F248D4D06345A557F22884F578A08853301ADB3FAA8F9719C89D90`；main.cjs 逐字节一致；asar 含 `padding-right:calc(135px * var(--shell-zoom,1))` / `.mon-mcard{background:var(--surface)` / `::-webkit-scrollbar-thumb`×8；`git diff -- package.json` 为空；bootstrap + 8200~8204 全 LISTENING。
> 状态：**未提交、未推送**，等用户目视验收；手动验证步骤见 [MANUAL-TEST-FIX-BATCH-50.md](MANUAL-TEST-FIX-BATCH-50.md)。

### 批次51：顶栏 QAT 工具簇整簇取消 + 范围读数取消 + 首页登出按钮 + 监控卡全面统一 + 会话复盘沉淀规则（2026-11-21）

用户四项要求：①「将顶栏的快捷按钮取消」；②命令条右侧范围读数与状态栏重复，判「无用」取消；③「立即备份前面增加登出按钮」；④「监控内的卡片配色，字体都要做统一，别让我说，所有都要统一」。另立长期规则：每次会话结束做复盘沉淀（已入 project_memory.md）。

| 改动 → 文件 | 实现 | 钉子测试 |
|---|---|---|
| QAT 工具簇整簇删除（[Workspace.tsx](../src/web/shell/Workspace.tsx)） | `QaSpec` 接口 + `qaSpecs` 数组 + `.qa` JSX（含个人记忆浮窗挂载点）+ `personalOpen/closePersonal` 态 + `PersonalMemoryPanel` 导入 + 主题单循环三态（themeIcon/themeTip/cycleTheme，三联按钮本就独立存在）+ 右键桥选择器里的 `qa-login` + 右键 zone `.qa` 分支全删；登录/登出入口收敛为：标题栏头像弹窗、状态栏会话格、首页页头（登出）、login.html 兜底页 | [workspace.test.tsx](../src/web/shell/__tests__/workspace.test.tsx) 顶部布局用例改负断言（`.qa`/qa-* 全 queryByTestId null）+ QAT 登出两用例删除改「qa-logout 不存在」+ 登录入口/右键/检查器/记忆助手用例改头像与竖条入口 |
| `.qa*` 样式与 no-drag 条目清除（[shell/theme.css](../src/web/shell/theme.css)） | `.qa/.qa-btn/.qa-btn.labeled/.qa-label/.qa-sep/.qa-slot/.qa-btn.on` 及深色覆写整块删除；no-drag 白名单去 `.qa/.qa-btn`；`.cb-scope` 样式与 1160px 媒询隐藏规则删除 | [ribbonLayout.test.ts](../src/web/shell/__tests__/ribbonLayout.test.ts)：`not.toContain('className="qa"')` + `not.toContain('qaSpecs')` + no-drag 白名单 `not.toContain('.qa')` + `/^\.qa[-\s{]/m` 不命中 |
| 范围读数取消 | 命令条右侧 `scopeText/scopeTitle`（库位置+条数占位+会话态）整段删除——与状态栏 `sb-storage`/`sb-session` 同源重复，条数还是「—」占位 | ribbonLayout：`not.toContain('cb-scope')`；workspace.test：cmdbar 内 `.cb-scope` 为 null |
| 首页页头登出按钮（[OverviewPage.tsx](../src/web/overview/OverviewPage.tsx)） | 「立即备份」前新增「登出」（仅登录态渲染，testid `ov-logout`）：`logoutCurrentSession()`（真实 POST /api/logout + 清本机会话，与登录弹窗同一口径）→ `window.parent.location.reload()` 整壳重载同步会话态（iframe 内无壳层回调通道，同源重载最可靠）；busy 期间禁用防重复；未登录仍显「去登录」 | [overviewCards.test.tsx](../src/web/overview/__tests__/overviewCards.test.tsx) 新增 2 例：登录态按钮存在+位于立即备份之前+点击触发一次登出并禁用；未登录不渲染登出。reload 靠源码级契约用例钉住 |
| 监控卡全面统一（[monitor/theme.css](../src/web/monitor/theme.css) + [MonitorPage.tsx](../src/web/monitor/MonitorPage.tsx) + [useMonitorReal.ts](../src/web/monitor/useMonitorReal.ts)） | 六格与「全部指标」小卡同规格：容器 surface 底+line 边+10px 圆角+padding 12px 14px；数值统一 mono 20px/600 ink（af-stat .v 24→20、.mval 700 19→600 20，em 单位 11px）；标题/说明/hint/foot 统一 11px muted（mon-mhead .af-note ink→muted、mon-mhint 10.5→11、mon-mfoot 10→11）；`.mparts` 去 13px/700；`.mval.empty` 13px muted 500；**crit/warn 只染边框不再染整卡底**；六格 `SummaryStat.tone` 字段删除、MonitorPage inline 着色删除——数值一律墨色，级别信号由说明行与小卡边框承载 | [metricsHonesty.test.tsx](../src/web/monitor/__tests__/metricsHonesty.test.tsx) 批次51 视觉契约用例（20px/600、同容器规格、crit/warn 块不含 background）+ tone 断言删除 |
| 首页四卡同步统一（[overviewPage.css](../src/web/overview/overviewPage.css)） | `.af-stat .v` 24px→20px、em 12px→11px——「所有都要统一」覆盖首页同款统计卡 | overviewCards CSS 契约用例 24px→20px |
| e2e 同步（[e2e/shell.spec.ts](../e2e/shell.spec.ts)） | `qa-login/qa-theme/shell-session-btn/shell-menubar/.ribbon-body/.menubar`（批次48 起已不存在的旧引用）全部改为现行壳层事实：头像/状态栏会话格两处登录入口、标题栏右键走默认菜单、1024 深浅主题用三联「深色」按钮 | 同文件自洽；e2e 依赖 dist+浏览器栈，单测已钉同等口径 |
| 复盘沉淀规则 | project_memory.md 追加「每次会话结束必须做复盘沉淀」（write_memory 落库） | 长期规则，非代码 |

> 三道闸门：A `npm run verify:fast` 全绿（typecheck + oxlint + 索引新鲜 + vitest 319 文件 / 4039 例；一次偶发失败复跑即绿）；B 定向 77 shell + 13 overview + monitor 全绿（qa 取消负断言 / 登出按钮正反 / cb-scope 取消 / 统一规格 CSS 契约）；C 变异验证 ×3：①af-stat .v 20→24px → metricsHonesty 判红还原复绿 ②Workspace 残留 cb-scope 注释 → ribbonLayout 判红还原复绿 ③登出按钮绕过 session 守卫（`snap?.session`→`true`）→ overviewCards 未登录用例判红还原复绿。
> 状态：**未提交、未推送**，等用户目视验收；手动验证步骤见 [MANUAL-TEST-FIX-BATCH-51.md](MANUAL-TEST-FIX-BATCH-51.md)。

### 批次52：导航「记忆管理」收敛 + 首页今日概览上移/四卡等高 + 字号统一方向纠偏（2026-11-21）

用户四项：①会话复盘沉淀（沿用批次51 规则，收尾执行）；②功能导航「记忆」改「记忆管理」，取消 活跃/蛰伏休眠/已归档/个人记忆 四子项；③首页右栏「今日概览」上移至 TOKEN 节省率位置 + 顶部四卡大小一样；④字号统一方向纠偏——「是全部指标的卡片字体对齐外面的，不是外面的对齐全部指标内部卡片字体」（批次51 的 20px 迁就方向作废，回归设计稿 24px）。

| 改动 → 文件 | 实现 | 钉子测试 |
|---|---|---|
| 导航收敛（[views.ts](../src/web/shell/views.ts)） | NAV 组名 `记忆`→`记忆管理`；删除 `memory-active`/`memory-dormant`/`memory-archived`/`personal` 四项，主导航 25→21 项。能力不删：记忆页仍支持 `?tab=personal` 与 `status=hibernating,dormant` 真实筛选；个人记忆常驻面板保留（状态栏快捷按钮入口） | [views.test.ts](../src/web/shell/__tests__/workspace.test.tsx 同目录) 五组21项全清单 + 四子项反向断言（记忆页筛选能力同时钉住）；[workspace.test.tsx](../src/web/shell/__tests__/workspace.test.tsx) DOM 五组20项 + treeitem 反向断言；[e2e/personal.spec.ts](../e2e/personal.spec.ts) 导航项 toHaveCount(0)、面板走状态栏 |
| 首页右栏顺序（[OverviewPage.tsx](../src/web/overview/OverviewPage.tsx)） | 右栏改为 今日概览 → TOKEN 节省率 → 补炼队列 → MCP 接入 → 引擎延迟排行（今日概览占首位） | [overviewCards.test.tsx](../src/web/overview/__tests__/overviewCards.test.tsx) DOM 顺序断言 home-today 首位 |
| 四卡等高同尺寸（[overviewPage.css](../src/web/overview/overviewPage.css)） | `.af-g4` 去掉 `align-items: start`（列轨道本就是 4 等份），四卡默认 stretch 等高 | overviewCards CSS 契约：4 等份轨道 + 声明块内无 align-items |
| 字号纠偏·首页（同上 css） | `.af-stat .v` 20px→24px/600 mono、em 11px→12px（回归设计稿） | overviewCards：24px 断言（批次52 说法） |
| 字号纠偏·监控（[monitor/theme.css](../src/web/monitor/theme.css)） | `.af-stat .v` 24px、em 12px；`.mval` `600 20px`→`600 24px`；批次51 容器规格（surface+line+10px+12px 14px、标题 11px muted、crit/warn 只染边框）不变 | [metricsHonesty.test.tsx](../src/web/monitor/__tests__/metricsHonesty.test.tsx) 批次52 视觉契约（af-stat .v 24px + .mval 600 24px） |

> 三道闸门：A `npm run verify:fast` 全绿（覆盖率 Statements 81.89%，索引刷新后过）；B 定向 4 文件 127 例全绿（导航组名/21项/反向断言、右栏顺序、四卡无 align-items、24px 契约）；C 变异：`.af-stat .v` 24→20px → overviewCards.test.tsx:88 红灯 → 还原 → 48 例复绿。
> 状态：**未提交、未推送**，等用户目视验收；手动验证步骤见 [MANUAL-TEST-FIX-BATCH-52.md](MANUAL-TEST-FIX-BATCH-52.md)。

### 批次53：顶栏全靠左 + 命令面板按钮取消 + 冲突裁决页 af 化（2026-11-21）

用户三项（同日重申开场规则）：①顶栏内容全部靠左；②命令取消（红框=命令条右侧「命令 Ctrl K」按钮）；③改造冲突裁决页（按既定方向 p0-* → af-* STRATUM）。

| 改动 → 文件 | 实现 | 钉子测试 |
|---|---|---|
| 顶栏靠左（[theme.css](../src/web/shell/theme.css)） | `.cmd-entry` `flex:1 1 auto; max-width:420px; margin:0 auto`（居中推手）→ `flex:0 1 420px; margin:0`；标题栏注释改写为「全部内容靠左」口径；右侧系统三按钮覆盖层 135px 不动 | [ribbonLayout.test.ts](../src/web/shell/__tests__/ribbonLayout.test.ts)：`.cmd-entry` 无 `margin: 0 auto`、`.titlebar` 无 `justify-content: center` |
| 命令按钮取消（[Workspace.tsx](../src/web/shell/Workspace.tsx)） | 删 `.cb-spring` + `cmdbar-palette` 按钮；Ctrl+K 快捷键、标题栏 `shell-cmd-entry` 搜索框、命令面板本体保留；[theme.css](../src/web/shell/theme.css) 删无用 `.cb-spring` | [workspace.test.tsx](../src/web/shell/__tests__/workspace.test.tsx)：`queryByTestId('cmdbar-palette') → null`（反向）；ribbonLayout：workspace 源码不含 `cmdbar-palette` |
| 冲突裁决 af 化（[dispute/theme.css](../src/web/dispute/theme.css) 全量重写 + [DisputePage.tsx](../src/web/dispute/DisputePage.tsx) / [DisputeVerdict.tsx](../src/web/dispute/DisputeVerdict.tsx) / [disputeEntry.tsx](../src/web/dispute/disputeEntry.tsx)） | p0-pagehead/p0-ph-* 清零；`.dsp-page` 壳（内嵌亮/暗令牌 + `useHostTheme` 跟随壳层主题，对齐监控页模式）；af-head / af-panel·ph·pb 三卡片（队列/裁决面板/裁决历史）/ af-btn（verdict primary/danger）/ af-badge·empty·note·mono；队列 `.item`/`.overdue`/`.selected`、ctype/compare 专属类度量全部按 af 令牌；入口补 legacyLight.css。**数据逻辑零改动**（useKernelLoad 三态/queueSort/coreVerdict/publishSelection/mirror.audit 全保留），全部 testid 保留 | [DisputePage.test.tsx](../src/web/dispute/__tests__/DisputePage.test.tsx) 25 例全绿（testid 结构 + 行为）；DisputeQueue/DisputeVerdict 既有用例不动即过 |

> 附带修复：[recallInsight.test.ts](../src/core/memagent/__tests__/recallInsight.test.ts) 另一工作流新增 describe 块缺 `issuedAt`（5 处编译错）→ 补块内常量；titleLine2 断言按实现现状校准（今日/全部金额在 summary 行，不在标题行）。
> 三道闸门：A `npm run verify:fast` 全绿（441 源码/160 文档索引刷新）；B 见上表（正向 + cmdbar-palette 反向断言）；C 双变异（`margin:0`→`margin:0 auto` → ribbonLayout 红灯；`dispute-empty`→`-x` → DisputePage 红灯）→ 原样还原 → 双双复绿。
> 交付闭环：打包收口 `release/installer`（exe 129,312,986 bytes，SHA256 2BAD47BD…5613470A）；asar 含 dsp-page/af-head、不含 cmdbar-palette；`bootstrap:done` 07:58:42 + 8200~8204 LISTENING。
> 状态：**未提交、未推送**，等用户目视验收；手动验证步骤见 [MANUAL-TEST-FIX-BATCH-53.md](MANUAL-TEST-FIX-BATCH-53.md)。

### 批次53-R：冲突裁决 + 同步中枢重做为密集表格版式（2026-11-21 第二轮）

用户否定第一轮 af 卡片版式（「和这个差距很大」），给出目标截图 = 信息密集表格流，并要求同步中枢页一并改造。数据逻辑与全部 testid 零改动，只重写版式层。

| 改动 → 文件 | 实现 | 钉子测试 |
|---|---|---|
| 冲突裁决密集表格化（[DisputeQueue.tsx](../src/web/dispute/DisputeQueue.tsx)） | 卡片堆 → `ul>li` grid 表格行（7 列：conflict_id/类型 chip/mem_id old→new+内容预览/old 置信度/new 置信度/等待 xh·xd+超期红 chip/操作「裁决」chip 按钮）；仍保留 `item/overdue/selected` 类与全部 `q-*` testid | [DisputePage.test.tsx](../src/web/dispute/__tests__/DisputePage.test.tsx)：`closest('li')` + `toHaveClass('overdue')`（闸门 C 变异靶点） |
| 裁决按钮四等宽（[DisputeVerdict.tsx](../src/web/dispute/DisputeVerdict.tsx)） | `v-grid` 四等宽一行（人工确认 = 蓝 primary），每按钮下一行 10px 灰注（内核真实语义），替代拼接 note 行 | 同上：四按钮 testid + 无假 request_id |
| 页面编排（[DisputePage.tsx](../src/web/dispute/DisputePage.tsx)） | 页头单行 + 右侧 `待裁决 N` 徽标；双列对比改浅灰底块（旧值/新值 tag + meta + 正文）；裁决历史改 3 列 grid 表格（request_id 蓝 mono/动作 verdict chip/note） | DisputePage.test.tsx 7 例全过 |
| 冲突裁决样式（[theme.css](../src/web/dispute/theme.css)) | 全重写：基准 12px/表头 11px/行 padding 5px、chip 体系、亮暗令牌保留 | — |
| 同步中枢同版式（[SyncPage.tsx](../src/web/sync/SyncPage.tsx) + [theme.css](../src/web/sync/theme.css) + [syncEntry.tsx](../src/web/sync/syncEntry.tsx)) | p0-* 旧 chrome → af-head/af-panel + 密集 `ltable`（12px/11px、行 padding 4px 8px）；页签窄条下划线式；状态 chip 化；testid 全保留（btnSyncNow/sync-report/recon-table/conflict-*/channel-*/noConflicts 等） | [syncPage.test.tsx](../src/web/sync/__tests__/syncPage.test.tsx) 9 例全过（真报告/失败如实/裁决出队） |

> 三道闸门（第二轮）：A `verify:fast` 全绿 4044 例 + 索引 441/161 刷新；B dispute+sync 定向 34 例；C 变异去掉队列行 `overdue` 类 → DisputePage.test.tsx:67 红灯 → 还原复绿。
> 交付闭环（第二轮）：关端（进程 0 + 无 LISTENING）→ 打包收口（exe 129,314,355 bytes，SHA256 F8F7E53E…3A7890D）→ asar 含 `同步中枢`/`待裁决 ` 新标记 + main.cjs FC /b 一致 → 非沙箱启端 → `bootstrap:done` 08:34:06 + 8202/8203/8204 LISTENING。
> 状态：**未提交、未推送**，等用户目视验收。

### 批次54：冲突裁决空态对齐截图 + 同步中枢去页签 + 记忆助手深色 + 反馈页上移整合（2026-11-21 第三轮）

用户四条原话：「冲突裁决记忆没有改啊！我说好几次了，你改的不对和我给你的图对齐」「记忆助手页要适配深色主题」「将治理中的用户反馈页改为反馈上移到工作台检索下面，此页面接回显反馈及用户反馈」「同步中枢也不对，要和我给你的页面对齐」。诊断：53-R 版式已入库，但用户账本无 pending 冲突 → 页面只显示一张光秃秃的居中说明卡，与目标截图结构完全对不上（「看起来没改」）；同步中枢保留的页签在截图里也不存在。

| 改动 → 文件 | 实现 | 钉子测试 |
|---|---|---|
| 冲突裁决空态同构（[DisputePage.tsx](../src/web/dispute/DisputePage.tsx)） | 空态不再是居中说明卡 → 与有数据态同构的「冲突队列（0）面板 + 7 列表头骨架 + 诚实空行」；页头下补第二行小灰 chip（9.7 裁决队列 · 不自动覆盖 · 保存原文）；计数徽标改绿 `af-badge ok`；队列列头 `mem_id（old → new）` 收成 `mem_id` | DisputePage.test.tsx 空态断言补：面板内含 `conflict_id`/`old 置信度`/`冲突队列（0）`（闸门 C 变异靶点：改错列头 → 红灯）；不渲染 `queue` testid 的契约保留 |
| 同步中枢去页签（[SyncPage.tsx](../src/web/sync/SyncPage.tsx) + [theme.css](../src/web/sync/theme.css)) | 四分区（同步与对账/冲突裁决/通道与游标/L0 排除）去掉 `sy-tabs` 页签直接堆叠，与冲突裁决页同版式语言；`sync-tabs`/`sync-tab-*` testid 移除（无任何测试引用）；其余 testid 全保留 | syncPage.test.tsx 新增批次54 用例：`sync-tabs` 不存在 + 「立即同步」标题/按钮同屏 ≥2 + L0 分区可见 |
| 记忆助手深色（[AssistantPage.tsx](../src/web/assistant/AssistantPage.tsx)) | 根因：本页从不设置 `html[data-theme]`，memoryManagement.css 的深色变量永远不生效 → 深色模式整页发白。接入 `useHostTheme()` 一行修复 | AssistantPage.test.tsx 新增：写 `memdesk.shell.theme.v1=dark` 挂载 → `documentElement` 得 `data-theme=dark` |
| 反馈导航上移 + 页面整合（[views.ts](../src/web/shell/views.ts) + [FeedbackPage.tsx](../src/web/feedback/FeedbackPage.tsx) + [FeedbackForm.tsx](../src/web/feedback/FeedbackForm.tsx)) | 「用户反馈」从治理组上移到工作台「检索」下方；页面整合两块：表单卡标题改「用户反馈（13.7 反馈表单 · confirm +0.1 / reject −0.05 / disputed 挂 9.7 裁决）」+ 历史区改「回显反馈（内核审计读回 · 含本页与接入 Agent 经 MCP 提交的记录）」；全部 testid 保留 | views.test.ts 期望序更新（feedback 位于工作台 retrieval 之后）；FeedbackPage.test.tsx 补：表单含「用户反馈」+ 历史卡含「回显反馈」 |
| 顺手修（批次 A1 流工作区遗留，[mcpManageTools.ts](../src/core/memagent/mcpManageTools.ts)) | 裸导入 `import { ulid } from 'ulid'` 打断 electron-builder esbuild（打包直接失败），改 `./ulid.ts`；A1 其余未提交改动原样不动 | verify:fast + 打包通过即为证 |

> 三道闸门：A `verify:fast` 全绿（typecheck/oxlint/索引新鲜度/no-demo/覆盖率）+ 索引刷新；B 定向 5 套件 44 例全绿（dispute/sync/feedback/assistant/views）；C 变异：空态骨架 `old 置信度` 列头改 `MUTATED-COL` → DisputePage.test 红灯 → 还原复绿（首靶 `conflict_id` 因空行正文含同词不锐，换靶重验）。
> 交付闭环：关端（进程 0 + 8200-8204 无 LISTENING）→ 打包（首跑失败：A1 裸导入 `ulid` → 修后 exe 129,315,311 bytes，SHA256 F3C86960…97C782，dist 产物含批次54 全部标记，dist-electron/main.cjs 16:54 同批）→ NSIS /S 静默安装 → 非沙箱启端 → `bootstrap:done` 08:58:09 + 8200-8204 全 LISTENING + 进程 4。
> 纯净度：pkg-log.txt、coverage/ 已删；test-results/playwright-report 无残留；工作区其余未提交改动属批次 A1 流，不在本批收口范围。
> 状态：**未提交、未推送**，等用户目视验收。

### 批次55：11 页深色主题适配 + 「用户反馈」改名「反馈」（2026-11-21 第四轮）

用户 12 条原话核心：先质证批次54（已给产物级证据链：dispute/sync/feedback bundle 标记 + 上轮安装包 SHA + 运行态），随后点名 11 页深色适配（首启向导/审计/日志记录/账号安全/全局参数/同步中枢/大模型配置/网页端接入/生长与自动化/生命周期/层级管理）+「用户反馈改为反馈」+「改完要自测，自测通过再打包」。

| 改动 → 文件 | 实现 | 钉子测试 |
|---|---|---|
| 9 页挂 `useHostTheme()`（audit/logs/security/params/sync/models/webonboard/growth/memory-layered 各 Page 组件） | 根因同批次54 记忆助手：这些页从不设置 `html[data-theme]`，p0.css 的深色令牌块永不生效。挂 hook 后 `documentElement` 随壳层 `memdesk.shell.theme.v1` 切换；setup/lifecycle 原本已接不动 | 各页测试文件各 +1 条「挂载即设置 html[data-theme=dark]」用例（模式照批次54 AssistantPage）；WebOnboardPage 补建测试文件 |
| 深色 CSS 盘点结论：**仅 setupPage.css 需要补** | audit/theme.css、logs/extras.css、models/extras.css、sync/theme.css、memory/theme.css、p0Legacy.css、legacyLight.css 全部是令牌引用/已带 dark 块，深色值由 p0.css `html[data-theme="dark"]` 自动生效；[setupPage.css](../src/web/setup/setupPage.css) 是唯一硬编码浅色稿值的页面 → 补 `html[data-theme="dark"] .sw-page` 令牌块 + 徽标/输入框/代码块/警示/遮罩逐条覆写（浅色值未变） | SetupPage.test.tsx 深色用例 + dist 产物 `setup-BDCGEapJ.css` 含 `html[data-theme=dark] .sw-page` |
| 「用户反馈」→「反馈」（[views.ts](../src/web/shell/views.ts) + [FeedbackPage.tsx](../src/web/feedback/FeedbackPage.tsx) + [FeedbackForm.tsx](../src/web/feedback/FeedbackForm.tsx) + [Overview.tsx](../src/web/overview/Overview.tsx)) | 导航 label、PAGES label、页头 h1「反馈页」、表单卡标题「反馈（13.7 反馈表单…）」、通览卡 lbl 全改；icon/emoji/page/testid 不动；「回显反馈」块标题不动 | views.test.ts 期望 label「反馈」；FeedbackPage.test.tsx 断言 feedback-form 含「反馈」+ 历史卡含「回显反馈」 |

> 三道闸门：A `verify:fast` 全绿（320 文件 / 4064 测试 0 失败 + 覆盖率阈值 + 索引新鲜度）；B 定向 11 文件 130 例全绿（10 页各 +1 深色用例 + 新建 WebOnboardPage.test）+ views/feedback 30 例绿；C 变异：删 AuditPage `useHostTheme()` → 深色用例红灯（`expected null to be 'dark'`，其余 9 条不受影响）→ 还原复绿。
> 交付闭环：关端（进程 0 + 无 LISTENING）→ 打包 exe 129,315,564 bytes，SHA256 2B6D066A…01AEB，`git diff package.json` 为空，dist 标记（setup 深色 CSS / 反馈改名 / 旧 label 消失 / hostTheme 进共享 chunk）全中 → `/S` 安装（asar 含 sw-page 新标记）→ 非沙箱启端 → `bootstrap:done` 09:17:50Z + 8202/8203/8204 LISTENING（PID 24984）。
> 纯净度：coverage/（13.5MB）已删；历史 `release/installer-*` 13 个目录 EPERM 删不掉（已知边界，如实记录不阻塞）。
> 状态：**未提交、未推送**，等用户目视验收。报告：[MANUAL-TEST-FIX-BATCH-55.md](MANUAL-TEST-FIX-BATCH-55.md)。

### 批次56：feedback/lifecycle 深色根因修复 + sync/dispute 对齐设计稿 + 反馈页召回回显真数据（2026-11-21 第五轮）

> 用户 5 条：①反馈页深色 ②生命周期页深色 ③按 stratum-a-full.html 再比对同步中枢/冲突裁决 ④首启向导固定（实机核实已是 fixed 胶囊，无需改码）⑤反馈页对接召回回显全真数据。

| 需求 → 文件 | 实现 | 验证 |
|---|---|---|
| 深色根因修复（[shared/theme.css](../src/web/shared/theme.css)） | **构建产物里 `:root` 浅色字面量排在 p0.css 之后压掉深色别名**（--panel/--panel2/--txt/--dim/--err 等 11 名）→ 引本文件的页深色下卡片白底。补 `html[data-theme="dark"]` 令牌块（特异性 0-1-1 与加载顺序无关），色值同 p0.css 深色调色板 | 打包版复现白底 → 修复后实测 `.card` rgb(12,20,36)；feedback/lifecycle 双页 iframe 实测 dark |
| 同步中枢（[SyncPage.tsx](../src/web/sync/SyncPage.tsx)） | 对齐 pg-sync：implemented 徽标、af-g2 双列、sy-stat pushed/pulled 卡、`goto-dispute` 链接、sy-alert 形态条；通道/L0 分区零改动 | 打包版逐元素命中；既有 testid 全保留 |
| 冲突裁决（[DisputePage.tsx](../src/web/dispute/DisputePage.tsx)） | 对齐 pg-dispute：sub/badge warn、双栏对比带 conflict_id（内核无版本字段如实用 mem_id）、`<del>/<ins>`、裁决历史 hint | 打包版 sub/badge 命中；del/ins 随真实冲突渲染 |
| 召回回显（[coreFeedback.ts](../src/web/feedback/coreFeedback.ts)） | `coreLoadRecallEchoes`：queryAudit(action=recall) 最近 ≤20 条 → `recall-echo` 卡（row-N/error/empty testid）；字段缺失写原因文本不编造 | 新增 4 例 vitest 全绿；audit.jsonl recall 行字段齐全已核实 |

> 三道闸门：A verify:fast 全绿（全量 0 失败）；B 打包版逐页 iframe 实测（色值/testid/版式）+ setup fixed 胶囊截图目检；C 新增 4 例 + 白底→深色双向证明。壳层「首挂载 attr=light」经临时 E2E（点深色→重载→attr=dark）判别为 Trae 桥接浏览器环境假象，非产品 bug。
> 交付闭环：关端→打包 exe 129,319,467 bytes SHA256 `7EF3DA6D…D66322`→main.cjs 逐字节一致→/S 安装→启端 bootstrap:done + 8202-8204 LISTENING。
> 状态：**未提交、未推送**，等用户目视验收。报告：[MANUAL-TEST-FIX-BATCH-56.md](MANUAL-TEST-FIX-BATCH-56.md)。

### 批次57：记忆库页签精简 + 行右键常驻详情菜单 + 个人记忆独立页（2026-11-21 第六轮）

用户 3 条：①删「冲突/带重放写入/L0密文」页签，增「活跃/休眠/归档/弃用」②重新整理删重复/无实际意义项 ③记忆详情进右键且菜单不消失。三项口径均经 AskUserQuestion 确认（语义派生 / 精简 6 页签 / 常驻详情菜单）。

| 需求 → 文件 | 实现 | 验证 |
|---|---|---|
| 页签精简（[MemoryManagementPage.tsx](../src/web/memory/MemoryManagementPage.tsx)） | 六页签 = 全部记忆/活跃/休眠/归档/弃用/分层 L1–L6；删 conflict（与 dispute.html 重复）/review（只读队列）/l0（与安全页重复，含解锁表单与浏览表）/personal（去独立页）；状态筛选下拉收敛四态；分层区「解锁 L0」→「L0 与安全」直达 security.html；页头冲突/L0 读数保留 | vitest 3 例（页签齐全 + 旧页签不存在 + 下拉四态）；E2E memory.spec 六页签断言 |
| 语义派生（[coreMemoryOps.ts](../src/web/memory/coreMemoryOps.ts) `deriveMemoryStatus`） | 弃用=merged_into 非空（真实 40 条）、休眠=dormant/cold（68）、归档=archived（0 诚实空态）、活跃=hot/warm（5624）；toRecord/mergeBack 同源 | 4 例派生用例；**C 变异**：`false && merged_into` 判红 2 例 → 还原复绿 |
| 常驻右键详情（同上 + [memoryManagement.css](../src/web/memory/memoryManagement.css) `mm-ctx-detail`） | 行右键弹常驻详情菜单：点外部/滚动不关闭、Esc/× 关闭、右键另一行切换内容；行点击抽屉保留。[Workspace.tsx](../src/web/shell/Workspace.tsx) iframe 右键接管改为「页面已 preventDefault 且目标在 memory-row-* 内 → 壳层不叠加」 | vitest 2 例（常驻 + 切换/关闭）；壳层其余右键行为既有测试未回归 |
| 个人记忆独立页（新增 [personal.html](../../personal.html) + [personalEntry.tsx](../src/web/memory/personalEntry.tsx)，复用 PersonalMemoryPane） | vite 入口 22→23；e2e/personal.spec 改指 personal.html；[views.ts](../src/web/shell/views.ts) 补 PageKey 'personal'（他人流漏键）；批次51 面板下线后状态栏按钮断言移除 | E2E personal 9/9 绿；导航直达用例 |
| 预存失败判别 | shell.spec 135/182/301/322 四条失败属他人未提交流（Workspace 大改 / untracked McpPage 无 mcp-browser-note / 批次52 stale 断言）；dispute.spec 直开同构建 2/2 绿可证与批次57 无关，不代改 | — |

> 三道闸门：A verify:fast 全绿（vitest 4102 例）+ E2E memory/personal/layered 14 绿 + dispute 2 绿；B 新增 9 例正向用例（计数真的变、表格真的过滤、菜单真的常驻）；C 变异红→还原绿。
> 交付闭环：关端（进程 0 + 8200-8204 无 LISTENING）→打包 exe 129,319,582 B SHA256 `D7384F8D…94310EB`→main.cjs 逐字节一致→/S 安装→启端 bootstrap:done + 8200-8204 全 LISTENING。
> 状态：**未提交、未推送**，等用户验收。报告：[MANUAL-TEST-FIX-BATCH-57.md](MANUAL-TEST-FIX-BATCH-57.md)。

### 网页对话导出目录自动对齐（2026-11-16）

用户原话：「同步目录就不需要设置了，导出的目录同时也是 app 同步目录」。

**关键事实（决定实现方式）**：插件只能用 `chrome.downloads.download({ filename })` 写文件，`filename` 是**相对浏览器下载目录**的（Chromium 拒绝绝对路径）；浏览器也**不把绝对路径告诉扩展**（`FileSystemDirectoryHandle` 只暴露 `name`）。所以「插件里选目录 → 应用跟着读同一个路径」在本平台走不通（FS Access 还要求用户手势，service worker 里的自动同步会直接断）。可行方向反过来：**应用算出插件会写到哪，缺省就用那个目录**。

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| 新增 `electron/chatExportsLocations.ts` | 纯函数探测：从 Edge / QQ 各 profile 的 `Preferences` 里读 `download.default_directory`（字段缺失=正常，回落 `%USERPROFILE%\Downloads`），拼出 `<下载目录>/chat-exports`；`samePath` 做 Win 大小写/末尾分隔符不敏感比对。非 Windows、无 USERPROFILE 一律返回空数组，绝不瞎猜盘符 | 新增 `__tests__/chatExportsLocations.test.ts` 9 例：读字段 / 字段缺失 / JSON 损坏 / 相对路径拒收 / 多 profile 去重 / 回落 Downloads / 无 USERPROFILE / 非 Windows / 路径比对 |
| `electron/main.ts` | 缺省采集目录从「数据根/chat-exports」改为**探测到的插件落点**（无配置时）；`chatExports:get` 额外回 `pluginDir` + `aligned`；新增 `chatExports:follow` 把采集目录一键改回插件落点并持久化（`chat-exports.json`，含 `chat-exports-follow-plugin` 审计） | 由 UI 用例覆盖「不一致 → 跟随 → 已对齐」全链路；探测逻辑本身在纯函数用例里钉死 |
| `ipcChannels.ts` / `preload.ts` / `desktop/hostBridge.ts` | 新增 `chatExports:follow` 通道与桥接白名单（契约类型同步 `pluginDir` / `aligned`） | 类型检查 + 桥接映射 |
| `web/AgentOnboard/WebChatExportCard.tsx` | 列出「插件实际写到这里」；不一致时明说「现在点立即采集会是 0 条」并给「跟随插件位置」按钮；一致时只留一句「两边已对齐，不用再设置」；探不到（`pluginDir=null`）不显示任何对齐提示，不假装一致 | `__tests__/WebChatExportCard.test.tsx` 新增 3 例（不一致→跟随→对齐 / 本来就一致 / 探不到）；`changeDir` 后重读刷新对齐状态，mock 改为有状态以免误判 |

> 一个坑：卡片在「更改路径」后会重读一次 `chatExports:get` 刷新对齐状态，测试里的 get 桩如果恒返回旧目录，就会误判成「改路径没生效」——mock 必须跟着 set/follow 变。
> 三道闸门（2026-11-16）：A 全量 `npm test` **294 文件 / 3526 项 0 失败**、`tsc`（web + electron）0 错、`oxlint` 0 warning 0 error（766 文件）、`check:no-demo` 通过；B 定向 39 项全绿（探测 9 + 卡片 19 + 浏览器启动 11）；C 三处变异（去掉 Downloads 回落 / 接受相对路径 / 不一致时走已对齐分支）分别判红 1 例、1 例、2 例，还原后复绿。
> 状态：**未打包、未提交、未推送**，等用户实测 + 明确确认。

### 启动即自动发现并接入本机 Agent（2026-11-16）

用户原话：「agent 接入页软件启动后要自动触发 自动发现并接入本机 agent 而不是等切换到接入页后在触发」。

**根因**：自动接入挂在 `AgentOnboardPage` 的挂载 effect 上，而 `agentonboard.html` 是中心区 iframe，**只有用户主动点「Agent 接入」才挂载**。用户整场会话不点它 → 三路真扫一次都不跑，看起来就像「没发现本机 Agent」。壳层 `workspace.html` 是启动必挂载的顶层页面，且宿主 preload **只注入顶层 frame**（宿主真扫 / 安装痕迹 / MCP 写配置只在这里可用），所以启动扫描必须搬到这里。

| 任务→文件 | 实现 | 测试 / 门禁 |
|---|---|---|
| 新增 `web/AgentOnboard/startupAutoOnboard.ts` | 单次闸（`launched`）+ 会话内标记（`hasAutoScannedSession`）双保险；默认延迟 1200ms 起扫（不跟首屏抢主进程）；结果与跳过原因都写 `onboarding/startup-auto-onboard*` 动作日志；异常只记 `level:error` 并返回 `null`，绝不把壳层带崩 | 新增 `__tests__/startupAutoOnboard.test.ts` 7 例：正常扫（trigger=auto/role/sid/form 透传）· 未登录不扫 · 已扫过不重扫 · 同窗口只扫一轮 · force 强跑 · 抛错不冒泡 · 延迟未到不扫 |
| 新增 `web/shared/detectForm.ts` | `detectForm` 从接入页抽成独立模块：壳层若从页面文件导入，会把整个接入页（含 `McpClientsPanel`）打进壳层 bundle。`AgentOnboardPage` 原样再导出，既有引用路径不变 | 类型检查；接入页 19 例照旧全绿 |
| `web/shell/Workspace.tsx` | 身份核对 effect 加 `identityChecked`（区分「还没查」与「查了没会话」），核对完成后起 `runStartupAutoOnboard({ sid, role })`；壳层登录（`ShellLoginDialog` 不走 LoginModal 那条链路）也靠这个 effect 覆盖 | 壳层 `__tests__` 13 文件 / 140 例全绿 |

> 为什么等身份核对完再扫：写 MCP 配置要真实会话判定管理员权限，先扫只能记一堆「无会话」。
> 为什么 `sid` 用 `opts.sid !== undefined ? … : getStoredSessionId()` 而不是 `??`：`??` 会把显式 `null`（= 当前明确没有会话）当成「没给」，又去存储里捞旧 sid，正好把「未登录不扫」这条边界吃掉 —— 这条被变异用例钉住了。
> 三道闸门（2026-11-16）：A 全量 `npm test` **295 文件 / 3533 项 0 失败**、`tsc`（web + electron）0 错、`oxlint` 0 warning 0 error（769 文件）、`check:no-demo` 通过、`code:index:check` 最新（414 源码 / 148 文档）；B 定向 8 文件 / 153 项全绿（新增 7 + 接入页 19 + 卡片 19 + MCP 21 + 登录 15 …）；C 三处变异（去掉单次闸 / `sid` 写回 `??` / 去掉已扫过判定）各精确判红 1 例，还原后复绿。
> 状态：**未打包、未提交、未推送**，等用户实测 + 明确确认。

### 网页对话导出卡改造 · 五条（2026-11-16）

用户原话：「1.导出来源要增加是 DeepSeek 还是豆包还是千问，导出目录改为导出和同步目录；2.立即采集前加说明文字：首次安装采集验收；3.将插件内置到打包文件内随打包文件一起下发，插件目录同时要改；4.导出路径在我电脑上可能是这个路径，但是换个电脑就不一样了，这个怎么处理？5.说明文字改为：内置插件安装好后…（原文）……重新布局优化此界面」。

| 需求 | 实现 | 测试 / 变异 |
|---|---|---|
| ① 导出来源区分 + 目录改名 | 新增 `shared/webchatSites.ts`（应用侧唯一站点词表 + `webchatSiteLabel`）；采集侧 `sessionCollector.agentFor()` 从导出文件的相对路径取站点目录，`source_agent` 变成 `collector:webchat-export:deepseek`；卡片新增「已导出：DeepSeek 3 个 · 豆包 1 个」按真实目录计数；`LayerMemoryTable.sourceLabel` 把该前缀渲染成「📡网页导出·豆包」；「导出目录」→「**导出和同步目录**」 | `webchatExportCollector` 新增 3 例（`webchatSiteOf` / `agentFor` / 不同站点互不去重）；新增 `shared/__tests__/webchatSites.test.ts` 3 例，**直接读插件 core.js 比对 key/label**（两份实现、一份真相）；卡片 26 例覆盖改名与来源计数 |
| ② 首次安装采集验收 | 卡片第 ④ 段：说明「先点一次「立即采集」确认能采到条目；之后每 5 分钟自动扫描」→ 按钮 | 卡片用例断言「首次安装采集验收」在采集按钮之前 |
| ③ 插件内置随包 + 目录改 | 随包分发原已由 `electron-builder.extraResources` / `tools/package-win.cjs` 落到 `resources/webchat-exporter`；新增 `electron/webchatExtensionCopy.ts` 把插件**复制到 `<数据根>/webchat-extension`**（逐文件字节比对，一致不写盘），`webchatExtensionDir()` 优先返回稳定目录，成功/失败都记 `webchat-extension-copied` / `-copy-failed` 审计 | 新增 `webchatExtensionCopy.test.ts` 5 例（首次复制含子目录 / 幂等不写盘 / 只补变化文件 / 源缺 manifest 不造空目录 / 建目录失败如实报） |
| ④ 换机路径 | 三层：插件目录随数据根自动重算（不写死）；采集目录从浏览器 `Preferences` 探测（上一条已做）；**配置里的目录在本机不存在**时卡片新增 `webchat-dir-missing`，明说「这台电脑上没有这个目录（多半是从别的电脑带过来的配置）」并给「跟随插件位置」（探不到插件落点则只给「更改路径」，不给假按钮） | 卡片新增 2 例：换机→跟随后转已对齐 / 无 pluginDir 时不出现跟随按钮 |
| ⑤ 文案原文 + 重排版 | 顶部说明改为用户指定原文（一字不改）；原「步骤列表 + 按钮组」两段重复描述合并成 ①②③④ 四段（装插件 / 选站点导出 / 导出和同步目录 / 首次验收）；路径 `wordBreak:break-all` 不撑破容器；按钮改 `flexWrap` 行，不再挤成一行 | 卡片「顶部说明用用户指定原文」用例逐句断言三段原文；「导出和同步目录」改名用例 |

> 为什么站点表允许两份：插件是纯浏览器脚本（不能 import 应用侧 ESM），应用侧也不该去解析插件 JS 运行时。折中做法是「允许两份实现、不允许两份真相」——测试直接读 `shared/core.js` 的 `SITES` 比对，任一边漂了立刻红。
> 换机问题的答案：**路径永远不写死**。插件目录 = 数据根（每台机自己算）；导出目录 = 浏览器自己的下载目录（从它的配置里读）；两边不一致或旧路径失效时，卡片当场说清并给一键对齐。
> 三道闸门（2026-11-16）：A 全量 `npm test` **297 文件 / 3556 项 0 失败**（复跑一次仍全绿，壳层 67 例连跑 3 次稳定）、`tsc` 双工程 0 错、`oxlint` 0 warning 0 error（773 文件）、`check:no-demo` 通过、`vite build` 2.90s 通过、`code:index:check` 最新（416 源码 / 148 文档）；B 定向：采集器 19 + 卡片 26 + 目录统计 14 + 插件复制 5 + 站点词表 3 全绿；C 三处变异（去掉站点后缀 / 去掉复制幂等比对 / 去掉换机缺失判定）分别判红 2 例、2 例、2 例，还原后复绿。
> 状态：**未打包、未提交、未推送**，等用户实测 + 明确确认。
### 2026-11-18：MCP 令牌零维护（stdio launcher）+ 实测连通 + 循环检测

> 起因（用户当天连提两件事）：接入页 8/8 显示「已接入」，而真调 `tools/list` 时 **6 个客户端全 401**（配置里的令牌早过期）；令牌被抄进每个客户端配置，一轮换就全挂。结论一句话：**能编造的证据都不算证据** —— 状态必须来自真调一次拿状态码，配置里不留凭据。

| 能力 | 代码落点 | 测试/证据 |
|---|---|---|
| 实测连通（真调 `tools/list`） | `src/electron/mcpProbe.ts`（新：`parseToolsCount` 兼容 SSE / `probeMcpEndpoint` 1500ms 超时 / `attachLiveProbe` 同令牌去重）；`src/electron/main.ts` 的 `IPC.mcpClients` 挂探活并落 `mcp/client-live-probe-bad` | `mcpProbe.test.ts`（7 例：200/401/不可达/SSE 解析/同令牌只探一次）；面板 `live-<id>`、`mcp-server-live`、`mcp-live-alert` |
| 循环检测 | `McpClientsPanel` 每 12 秒静默复检（沿用 `MCP_SWITCH_POLL_MS`），失败数「由 0 变正」才提示一次，避免刷屏 | 面板用例：`mcp-live-alert` 仅 `failed>0` 时出现 |
| stdio 零维护形态 | `src/electron/mcpBridgeScript.ts`（新）+ `agentOnboard/mcpClients.ts` 的 `buildStdioMcpEntry`/`isStdioEntry`/`mergeTomlStdioSection` | `mcpBridgeScript.test.ts`（**真跑**：假端点 + 子进程 + **就地轮换令牌文件** → 第二次请求即用新令牌）；`agentOnboard/mcpClients.test.ts` 7 例；`electron/mcpClients.test.ts` 6 例真写盘 |
| 传输形态可见 | `probe.transport`（`http`/`stdio`，**附加**字段，七态契约不变）→ 面板徽标 `stdio 零维护` / `HTTP` + 行内「改用 stdio」+ 顶部「⇄ 全改 stdio（N）」 | 面板用例 4 例（徽标 / mode=stdio 调用 / 已 stdio 与冲突行不出按钮 / 批量计数） |

> **路径口径（柔性路径铁律落地）**：桥接脚本放**引导指针同目录**（`%APPDATA%\MultiAgent Memory\mcp-bridge.cjs`）。指针按设计永不搬（档1 只搬数据根），所以这条绝对路径跨数据根迁移稳定；脚本运行时读指针 → `<root>/keys/mcp-token.txt`（回落 `<root>/mcp-token.txt` 与指针目录）→ **令牌轮换、数据根搬家都不用改客户端配置**。客户端配置里只有 `node <bridge> <指针> <端点> <客户端id>`，**没有令牌**；身份走 argv[4] 上报 `X-Memagent-Client`。
> **改写要点**：JSON 侧传 stdio 时必须删掉 `url`/`httpUrl`/`type`/`headers`（只加 `command` 不够，留着 `url` 客户端仍走 HTTP）；TOML 侧重建本服务段并连带丢掉 `.http_headers` 子表（两套配置并存会互相打架）。
> **实测口径**：stdio 行没有令牌可读（`extractStoredBearer` 返 null），实测改用**现役令牌**（桥接脚本读的就是这份文件）；http 行仍只认它自己配置里的那份。
> **三道闸门**：A `tsc` 双工程 0 错、`oxlint` 794 文件 0/0、`check:no-demo` 420 文件 0 命中、`code:index` 426 源码 / 150 文档新鲜；B `npm test` **308 文件 / 3808 例全绿**；C 三处变异（去掉 argv 客户端 id → 3 红；stdio 合并不清 headers → 2 红即令牌泄漏；桥接脚本不读 `keys/` → 1 红），还原后 127 例复绿。打包 128,139,638 B，SHA256 `03978C0FF664FA3535572EC8A4CE0346BD194064C9FA5373C7894682608B2408`。
> 状态：**已打包，未提交、未推送**，等用户实测 + 明确确认。手动测试步骤见 `specs/MANUAL-TEST-FIX-BATCH-44.md`。

## 批次63（2026-11-19）：质量门前置到 L0 入库前 + 模型运行失败日志禁止入库

> 用户诉求：质量闸门过滤放到 L0 入库之前，通过才入 L0、不通过拒绝入 L0；并把「模型异常停止、无实际意义」的对话（Our Free Model 更新失败截图：404 下架 / RATE_LIMIT / NO_ADAPTER / AUTHORIZATION_REQUIRED / MODEL_SWITCH_COMPACTION_FAILED）禁止入库。用户拍板：① 不通过者**不入 L0 主库，仍落备份库供重判**；② 边界取「**有失败日志、无正常对话才拦**」，正常讨论/夹带真实诉求放行。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 运行失败拦截规则（单一真源） | `src/core/memagent/qualityGate.ts`：新 `QualityBlockCode='run_failure'`；`RUN_FAILURE_LINE_RE`（行首状态词）/ `RUN_ERROR_TAG_RE`（行尾错误码标签）/ `RUN_FAILURE_DETAIL_RE`（网关失败文案）/ `RUN_NARRATION_LINE_RE`（过程旁白）；`runFailureReason()` 剔除失败行与旁白后判有无正常对话；`QUALITY_GATE_VERSION` **3→4** | `src/core/memagent/__tests__/qualityGate.test.ts`「批次63」describe：截图 5 类样本拦截 + 4 类正常放行 + 混合诉求放行 + 审计码 |
| 写入顺序前置 | `src/core/memagent/memories.ts` `coreWrite`：写密钥校验 → **质量门前置** → L0 封存 → 通过者入 L0 主库建 L1 / 不通过者仅落 `bak_*` 备份库（不建主库行、不建向量、审计 `filtered_l0_to_l1`）；密文两条分支共用 | `qualityGate.test.ts`、`l0First.test.ts`（bak 落库 + 未解锁不落明文备份口径不变） |
| 拦截码人话 | `src/web/security/L0FilteredCard.tsx` `FILTER_CODE_ZH` 增 `run_failure:'模型运行失败日志'` | UI 卡片按码译名，无英文枚举 |
| 全入口自动生效 | 会话采集 / daemon / webhook / MCP write_memory / Web 写入页均汇入 `coreWrite`，无一绕过质量门 → 新规则一处加、全局生效 | `sessionCollector.test.ts`、`webhook.test.ts`、`webchatIngest.test.ts` |

> **误伤边界（保守口径）**：失败信号须是行首状态词 / 行尾错误码标签 / 网关失败文案之一；「我们排查了运行失败问题」这类不在行首、无错误码标签的正常讨论不触发；失败日志夹带真实诉求（剩余有硬事实/技术证据/≥30 字）则放行。`checkL0ToL1Quality` 调用顺序：thin → NOISE → meta → **run_failure** → short_low_signal，失败日志记 `run_failure` 而非短门码。
> **三道闸门**：见本轮成果说明（A 影响面回归 / B 效果验证 / C 变异验证）。

## 批次64（2026-11-19）：网页采集「卡死在前 N 条」修复 + 补齐历史

> 用户诉求：这么久了为什么没有采集入库。现查结论：采集器每轮都在跑、也一直在入库（记忆库 `collector:webchat-export:*` 已有 568 条），但**导出侧 5 小时零新文件**——因为驱动脚本每轮固定从侧栏第 1 条点满 N 条，而侧栏最新几条早就采过 → 每轮全被去重命中 → `no_new`，其余 190+ 条永远轮不到。用户拍板：先一次性补历史，之后回增量；导出与入库两者都要（入库链路原本已存在）。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 「跳过已采继续往下找」 | `src/electron/webchatAutoConfig.ts` `buildDriverScript`：新增 `skipKeys` / `startAt` / `maxAttempts`；循环从「点前 N 条」改为「最多试 maxAttempts 条、命中 skipKeys 就 `skipped++` 继续、收满 maxChats 条新的才停」，并回传 `nextStart` / `attempts` / `skipped` / `reachedEnd` | `webchatAutoConfig.test.ts`「三态真跑」新增 4 例：顶部 2 条已采过 → 采到第 3、4 条 / 走完 reachedEnd=true / 步数用完停并回报 nextStart / startAt 从中间接着扫 |
| 跳过不再误报「页面结构变了」 | `judgeSite`：`chats.length===0` 时先看 `skipped>0 && attempts>0` → `no_new`（都采过），否则才 `dom_changed` | 同文件「单站结果判定」新增 1 例（含反面对照：真没抽到正文仍 dom_changed） |
| 补齐历史（分批按游标推进） | `webchatAutoConfig.ts` 新常量 `AUTO_MAX_CHATS_SWEEP=30` / `AUTO_MAX_ATTEMPTS_SWEEP=40` / `AUTO_SWEEP_MAX_BATCHES=10`；`AutoState.cursors`（每站已扫到第几条，`normalizeAutoState` 校验非负整数）；`webchatAutoCollect.ts` `collectSiteSweep` 按游标循环、每批落盘、站点不可采/零收获即停 | `webchatAutoConfig.test.ts` 状态往返（cursors）；UI 例见下 |
| 通道与入口 | `ipcChannels.ts` `webchatAutoSweep`；`main.ts` handler（需会话）；`preload.ts` `sweep`；`hostBridge.ts` `HostMethod` + 方法映射；`web/params/webchatAuto.ts` `webchatAutoSweep()`；`WebchatAutoCard.tsx` 新按钮「补齐历史会话」+ 说明行 | `WebchatAutoCard.test.tsx` 新增 3 例：调 sweep 不误调 run / 失败如实报错且不覆盖已加载配置 / 文案写明「只补还没采过的」 |
| 失败回执不再被当成状态 | `web/params/webchatAuto.ts` `toResult`：`ok!==true` 时只有回执像状态（有 `config.sites`）才回传 `state`，否则 `state=null`；卡片侧 `st?.config?.sites` 兜底 | 上条「失败如实报错」用例在变异（退回 `state: r`）时红灯 |

> **判据（下次一眼认出来）**：`actions.log` 里 `collector:webchat-auto:steps` 每轮 steps 标题串**完全相同**（如 deepseek 恒为「个人记忆系统变现路径/强制Agent先读记忆库/V100安装Win11可」）= 采集卡死；标题在变而 exported 0 才是真去重。
> **三道闸门**：A 全量 `test:gate` **315 文件 / 3974 例 / 0 失败 / 0 重试**（20261119-194332）；typecheck 双工程 0 错；oxlint 811 文件 0/0；`check:no-demo` 430 文件 0 命中。B 新增 8 例（驱动 4 / 判定 1 / 卡片 3）全绿。C 三次变异：跳过处 `continue→break` → 1 红；去掉 `skipped>0` 判定 → 1 红；`toResult` 退回 `state: r` → 1 红；均恢复后复绿。

## 批次65（2026-11-19）：功能导航「连接」组新增网页端接入页 + 采集卡自参数页迁入

> 用户需求：功能导航「连接」组增加「网页端接入」页，并把全局参数页的「网页会话自动采集」卡片**移入**该页（不是复制）。
> 不新增 HTML 入口数量以外的页面资产口径不变：真实页面 22→23（`webonboard.html`），全部登记 vite 构建入口。

| 改动点 | 文件 / 函数 | 判据与测试 |
|---|---|---|
| 新页面入口 | `webonboard.html`；`src/web/webonboard/webOnboardEntry.tsx`（p0 样式 + actionLog）；`WebOnboardPage.tsx`（页壳 + 承载卡片） | `views.test.ts` 新例：`webonboard.html` 已登记 vite 入口、`PAGES.webonboard.file` 一致、新页持有 `WebchatAutoCard` 而 `ParamsPage.tsx` **不再持有**（防复发：不许长回参数页） |
| 采集卡迁入（原路径作废） | `WebchatAutoCard.tsx` / `webchatAuto.ts` / `__tests__/WebchatAutoCard.test.tsx` 由 `src/web/params/` **git mv** 至 `src/web/webonboard/`；卡片 css 改 `../params/recallHard.css` | 迁移后用例原样在新路径全绿（250 例目录级）；控件与真值口径零改动 |
| 参数页摘除 | `ParamsPage.tsx`：删 import 与 `<WebchatAutoCard />`，副标题写明「已迁至连接 → 网页端接入」 | 上条防复发锁 + `ParamsPage.test.tsx` 不受影响 |
| 导航注册 | `views.ts`：`PageKey`+`PAGES.webonboard`；NAV 连接组 `web-onboard`（Agent 接入之后，icon `link`）；vite.config input | `views.test.ts` 导航锁 24→25 项含新项；`workspace.test.tsx` DOM 23→24 行 |
| 批次64 旧路径说明 | 本表上一节 `web/params/webchatAuto.ts` 路径自本批次起为 `web/webonboard/webchatAuto.ts`（历史行保留原样作证据） | — |

> **三道闸门**：A 全量 315 文件 / 3980 例 / 0 失败；typecheck 0 错；oxlint 813 文件 0/0；`check:no-demo` 432 文件 0 命中；`validate_project` 通过；`code:index` 重建 438 源文件。B 深链/导航/迁移三组断言端到端成立。C 变异：删掉 NAV `web-onboard` 行 → views.test 2 例红灯，还原后 10/10 复绿。

### 批次61：界面重设计 v5——壳层命令化 + 页头/表底 + 检查器快捷键（2026-11-20）

> 口径：设计真源 `design-mockups/记忆工作台-界面重设计-v5.html`（Graphite + Signal Teal）。四个子批次：A 壳层（36px 标题栏 / 44px 命令条 / 26px 状态栏 / Ctrl+K 命令面板 / Ctrl+1..8·B·`）、B 三页页头+表底、C 检查器 Ctrl+Shift+I、D 全量视觉对齐（2026-11-21，用户确认「与效果图差距很大」后全量落地）。不动内核 API、不改审计格式、不改 MCP 契约。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| D·全量视觉对齐 | `src/web/shared/p0.css`：正文 13px/1.5、surface3/4 + line-strong/ink2/faint 令牌补齐、`--win`→surface2（页面底色）、卡片白面 8px 圆角+shadow-1、输入 31px+focus 环（box-shadow --focus）、按钮 29px+悬停 surface3、表格 31px 吸顶表头+`--row-h:34px`+悬停 surface2（去品牌色 hover）、tab 35px+计数徽标 16px、栅格 12px；`src/web/shell/theme.css`：正文 13px/1.5、`--row-h` 26→34（compact 22→28）、`--panel2`→surface2（导航/页签/右栏/状态卡灰底统一）、标题栏渐变+品牌块 23px 渐变、导航树行 29px+6px 圆角+active 左侧 3px 品牌条（::before 替换 inset shadow）、pane-head 36px、tabstrip 35px+顶条 2px+白底 active+右分隔线、检查器 .insp padding 12px+prop-grid 76px 右对齐+分区标题 10.5px 600、.btn 29px 6px 圆角、dock 头 32px+tab 底条+`.bn` 徽标 15px、`.tcount` 19px surface4 徽标、悬停态全面去品牌化（qa-btn/cb-icon/cb-cmd/sb-cell → surface3）；页面级：`memoryManagement.css` v5 令牌全换（accent 蓝→青 #0E7490、硬编码灰→令牌、行高 28→34、表头 24→31、控件 24→29px、圆角 3→6px、亮暗两套硬编码色块全换）、`write/theme.css`/`shared/theme.css`/`memory|dispute|AgentOnboard|Home|overview/theme.css`/`legacyLight.css`/`personalMemoryPane.css` 正文 13px + 卡片 8px 圆角 + accent 青化、`loginPage.css` 品牌块/焦点环/按钮青化 | `aTokens.test.ts` 契约更新（--win→surface2 / --field→surface / --focus / --row-h:34px 四条新断言） |
| A·壳层命令化 | `src/web/shell/theme.css` v5 令牌（--brand:#0E7490 系）+ 36/44/26px 三条横栏样式、删 Ribbon/菜单；`src/web/shell/views.ts` 删 RIBBON、加 CMDS 上下文命令 + QUICK_VIEWS；新建 `src/web/shell/CommandPalette.tsx`（Ctrl+K，5 分组全量命令、禁用项带原因）；`Workspace.tsx` 标题栏/命令条重构、QAT 迁入标题栏；主进程 `main.ts` before-input-event 加 Ctrl+` / Ctrl+B / Ctrl+1..8（`ipcChannels.ts` `ShellShortcut` 扩展） | `views.test.ts` 版式契约、`workspace.test.tsx` 命令条断言、新建 `commandPalette.test.tsx` |
| B·页头/表底 | `src/web/shared/p0.css` 新增 `.p0-pagehead`（20px 标题 + `.p0-tagline` 胶囊 + `.p0-ph-meta` 分隔符元信息行 + `.p0-ph-actions`）与 `.p0-tblft` + `.p0-pager`；新建 `src/web/shared/pagerWindow.ts`（‹ 1 … 4 5 6 … N › 数字窗口纯函数）；`PageNav.tsx` 加 `variant="pager"` 紧凑档（保留既有 testid）；`AuditPage.tsx` 页头改 page-head（导出按钮迁 ph-actions）、表底 p0-tblft；`MemoryManagementPage.tsx` 加 v5 页头（真实条数/库位置/会话/L0/冲突/快照）、center-foot 换数字 pager；`memoryManagement.css` tabstrip 对齐 v5 tabsline（35px 高、底部 2px 品牌线）；`RetrievalPage.tsx` 页头改 page-head（命中数/用时/预算真实读数、导出迁 ph-actions） | `pagerWindow.test.ts`（7 例）、`AuditPage.test.tsx` 分页两例改 pager 口径 + 页头断言、`MemoryManagementPage.head.test.tsx`（3 例，条数=真实账本） |
| C·检查器快捷键 | `ipcChannels.ts` `ShellShortcut` 加 `'inspector'`；`main.ts` Ctrl+Shift+I 捕获（唯一放行的 Shift 组合，其余 Shift 键不拦截，防误触）；`Workspace.tsx` `ShellShortcutAction` + runShellShortcut 分支（与 QAT/命令面板同一 `inspCollapsed` 状态源）、浏览器 keydown 同步支持、F1 快捷键参考清单补行、命令面板 inspector 命令补 kbd | `workspace.test.tsx` 新增「Ctrl+Shift+I 切换属性检查器」；状态栏「已选」计数为既有真实实现（单选 1 条/无，多选不造假） |
| F·导航对齐（2026-11-21） | `src/web/shell/theme.css`：`.tree` padding `4px 0 10px`→`0 8px 8px`、`.tree-group` padding 改 margin `12px 4px 5px`（first-child 2px）+ nowrap、`.tree-row.active::before` left `0`→`-8px`（药丸贴 pane 左缘）、`.tree-row.child` 26px/12px/muted（active accent）、`.tico` muted + hover ink2/active accent、`.tcount` 新增 hot/warn/soft 变体 + active 反白、`.shell-status`/`.strata-scale` 的 `.tree-group` 补 `margin:0` 防泄漏、`.ph-btn` 22→24px；`Workspace.tsx`：navWidth 250→236（v5 `--nav-w`）、pane-head 删 folder 前置图标 + 工具区改「新建记忆（openNav('write')，testid nav-new-memory）+ 折叠」双按钮、主项图标 14→16px、计数徽标接 `NAV_COUNT_VARIANTS`（dispute=hot / monitor·sync=warn / personal=soft）；`workspace.test.tsx` 新增「v5 设计稿对齐：导航头部工具」两断言（`.nav-pane .pane-head .ph-ic` 不存在 + 点击 nav-new-memory 打开 `/write.html`） | `workspace.test.tsx` 155/155（14 文件）；ShellStatusCard/StrataScale 版式保持批次53 真实数据卡口径（不换设计稿示例存储卡） |
| E·全页对齐（2026-11-21） | ① 分页：`PageNav.tsx` 删旧完整档与 `variant` prop，统一紧凑数字 pager（note 并入左侧 `pg-note`）；`AuditPage.tsx` 去 `variant="pager"`；`LogsPage.tsx`/`LifecyclePage.tsx`（手写分页删除，每页条数选择保留）、`LayerFilterBar.tsx`（LayerPager 委托 PageNav）接入；`LogsPage.test.tsx` 分页三例改 pager 断言。② 页头：logs/write/monitor/growth（两处）/overview/feedback/dispute（四处）/lifecycle（三处）/MemoryLayeredPage/AgentOnboardPage 转 `p0-pagehead`；`disputeEntry.tsx`/`memoryLayeredEntry.tsx` 补引 `shared/p0.css`；`OverviewPage.tsx` 补引并清 af-head/af-title/af-actions 死 CSS、`write/theme.css` 清 wf-masthead 四规则。③ 符号：`ResultRow.tsx`（spark/x/receipt）、`LayerGraphPanel.tsx`（lock/scale）、`LogsPage.tsx`（warn×2）、`DedupCards.tsx`/`GrowthPanels.tsx`、AgentOnboard 五文件（spark/search/play/db）emoji 换 `Icon`，引用按钮名的文案同步去 emoji；`retrieval.css` ▶ 伪元素改 CSS 三角。④ 配色：`MemoryLayeredPage.tsx`/`layerGraph.ts` 层色板对齐 `shell/strataScale.ts` `STRATA_LAYERS`，`layerGraph.css` 8 处 #4d9fff→#38bdf8。⑤ `syncHub.ts`/`regression.ts`/`main.ts` 历史开头 BOM 清除（oxlint error 归零） | `LogsPage.test.tsx` 三例、`WritePage.test.tsx` 页头选择器、`components.test.tsx`/`AgentOnboardPage.test.tsx` 文案断言同步；其余页测试无页头/符号文本断言（已核实） |

> **批次61-D 三道闸门证据（2026-11-21）**：
> **A·影响面回归**：影响面 = p0.css（16 页共用基元）+ shell/theme.css（壳层组件）+ 11 份页面级 CSS（memoryManagement/write/shared/legacyLight/memory/dispute/AgentOnboard/Home/overview ×2/personalMemoryPane/login）+ aTokens.test.ts 契约。未改任何 TSX 组件结构、内核公开契约、审计格式、MCP 12 工具。门禁：typecheck 0 错、oxlint 0 errors、索引新鲜（package 前 --write 重建 441 源文件）、`test:gate` 4 分片 4022/4022 全绿（verify:fast 连续 3 次 0xC0000409 原生崩溃，按批次48 A27 口径改走带重试的 test:gate）、`test:coverage` 4022/4022 + 覆盖率 Lines 85.09% 达标。
> **B·效果验证**：视觉验收点——页面底色 surface-2 #F7F9FB + 白面卡片 8px 圆角微阴影（p0 页 16 处 + legacy 8 页）；正文统一 13px/1.5；表格 31px 吸顶表头 + 34px 行高 + surface-2 悬停（记忆库/审计/分层矩阵三处）；导航树 29px 行 + active 左 3px 品牌条；页签条 35px 顶条白底 + 计数徽标；检查器 76px 右对齐属性栅格；dock 32px 头 + 15px 徽标；记忆库页 accent 蓝→青全换（亮暗两套）。打包闭环：关端（13 进程清零 + 8200-8204 无 LISTENING）→ `npm run package` → 产物 123.3MB / SHA256 `4120F308…818ECE` → main.cjs 逐字节一致 → 阻塞托管启端 → bootstrap:done + 8201-8204 LISTENING + MCP `get_write_status` 应答正常（`l0_unlocked:false` 重启默认锁定，预期安全行为）。
> **C·变异验证**：`p0.css` `--row-h: 34px` 注入改回 26px → `aTokens.test.ts` 契约断言 `/--row-h:\s*34px/` 红灯（1 failed）→ 原样还原 → 同测试 4/4 复绿。输入/状态变异矩阵：aTokens 契约锁死 v5 令牌映射（--win/--field/--focus/--row-h 四条），任何单令牌回退都会被门禁红灯拦下。
> **批次61-E 三道闸门证据（2026-11-21）**：
> **A·影响面回归**：影响面 = `PageNav.tsx`（4 个调用方）+ 10 页页头（logs/write/monitor/growth/overview/feedback/dispute/lifecycle/MemoryLayeredPage/AgentOnboard）+ 2 个入口补 p0.css + 2 份死 CSS 清理 + 符号改动 9 文件 + 层色板 3 文件 + 测试 4 份。未改内核公开契约、审计格式、MCP 12 工具、后端/主进程（仅 main.ts 去历史 BOM，零语义变化）。门禁：typecheck 0 错、oxlint 0 errors（2 warnings 为 Workspace.tsx 既有 exhaustive-deps，非本轮引入）、索引新鲜；`test:gate` 4022 例 4021 绿 + 1 例环境抖动超时（`webchatExtensionContent.test.ts`「历史遍历分页续采」，分片 2 承接原生崩溃重试后负载 877s 超时，与本轮改动无关，单独复跑 13/13 通过）。
> **B·效果验证**：AC→用例映射：① 五处分页统一 → `LogsPage.test.tsx` 三例（pg-info「第 1 / 2 页」、pg-note「每页 10 条 · 命中 15 条」、pg-page-2 点击换页、pg-size 换 100、过滤收敛回第 1 页）+ 生命周期/分层卡片复用同组件（156 例相关套件全绿）；② 十页页头 → `WritePage.test.tsx` write-head 常驻断言 + 其余页页头无测试文本断言（已核实，视觉验收见下）；③ 符号 → `components.test.tsx`/`AgentOnboardPage.test.tsx` 文案断言同步（「尚未测试 · 点「测试接入」」）；④ 层色板 → 无 hex 断言（已核实 grep 0 命中），色值与 `STRATA_LAYERS` 逐字一致。视觉验收点：十页页头同构（20px 标题+青色 tagline 胶囊+分隔符元信息行）；所有 pager 同构（‹ 数字 ›，无 emoji）；层色 L0 密文灰→L6 索引琥珀黄与首页刻度一致。
> **C·变异验证**：`PageNav.tsx` `pg-next` 禁用阈值 `paged.page >= paged.totalPages` 注入改为 `>` → `LogsPage.test.tsx` + `AuditPage.test.tsx` 各 1 例红灯（2 failed / 156）→ 原样还原 → 同批 15 文件 156/156 复绿。输入/状态变异矩阵：LogsPage 15 条/10 条每页 → pg-info 与 pg-note 真实计数；过滤后不足一页 → 回第 1 页不空转；单页/越界 → ‹ › 双禁用。
>
> **批次61-F 三道闸门证据（2026-11-21）**：
> **A·影响面回归**：影响面 = `src/web/shell/theme.css`（导航树/pane-head/计数徽标）+ `src/web/shell/Workspace.tsx`（navWidth、pane-head 工具区、NAV_COUNT_VARIANTS）+ `workspace.test.tsx` 新增 describe。未改内核公开契约、审计格式、MCP 12 工具、后端/主进程。门禁：typecheck 0 错、oxlint 0 errors（2 warnings 为 Workspace.tsx 既有 exhaustive-deps，非本轮引入）、索引新鲜；`test:gate` 4 分片 319 文件 / 4023 例 / 0 失败 / 0 重试全绿（打包后复跑，含批次 F 新增两例）。
> **B·效果验证**：AC→用例映射：① 导航头部 → `workspace.test.tsx`「v5 设计稿对齐：导航头部工具」两例——`.nav-pane .pane-head .ph-ic` 为 null（folder 前置图标已删）+ 点击 `nav-new-memory` 后 active iframe src 含 `/write.html`（正向断言状态真的变了）；② 树体版式 → `.tree-group` margin/padding 与 `.tree-row.child` 26px/12px 由 CSS 契约承载（`.tree .tree-row` 恰 24 行结构断言不受影响，155/155）；③ 角标变体 → `NAV_COUNT_VARIANTS` 映射 dispute=hot/monitor·sync=warn/personal=soft，0 读数不渲染徽标的既有诚实口径不变。视觉验收点见 MANUAL-TEST-FIX-BATCH-45.md §管理员/日志验证步骤 第 9 条。打包闭环：关端（进程 0 + 8200-8204 无 LISTENING）→ `npm run package` → 产物 `release/installer-20261121-015518/MultiAgent Memory-0.1.0-setup.exe`（123.3MB，SHA256 `14095560…BDF6D0`）→ main.cjs 逐字节一致（批次 F 未动主进程，哈希同批次 E 属预期）+ app.asar 含渲染标记 `nav-new-memory` → 启新端 → `bootstrap:done` + 8200-8204 LISTENING + MCP `initialize`（memagent-mcp 1.0.0）+ `recall_memory`（命中 1 条；账本 2 项目时缺省 project_id 被诚实拒绝并提示，符合契约）+ `get_write_status`（`l0_unlocked:false` 重启默认锁定，预期安全行为）。
> **C·变异验证**：`Workspace.tsx` 新建记忆按钮 `openNav('write')` 注入改为 `openNav('home')` → 「v5 设计稿对齐：导航头部工具」新用例红灯（iframe src 含 `/write.html` 断言失败，exit -1）→ 原样还原 → shell 14 文件 155/155 复绿。输入/状态变异矩阵：角标 0 读数 → 徽标不渲染（不造假）；无变体映射项 → 默认灰徽标；`.shell-status`/`.strata-scale` 卡片的 `.tree-group` 补 `margin:0` 防新 margin 泄漏（状态卡/层级刻度版式不变）。
> **已知边界**：nav-foot 保留批次53 ShellStatusCard + StrataScale 真实数据卡版式，不换设计稿示例存储占用卡（壳内数字必须可追真实来源的设计边界）；`release/installer` 固定路径句柄占用落带时间戳目录（已知边界不阻塞）。
>
> **A·影响面回归**：影响面 = 壳层（theme.css/views.ts/Workspace.tsx/CommandPalette.tsx）+ 主进程（ipcChannels.ts/main.ts）+ 三页（AuditPage/MemoryManagementPage/RetrievalPage 及其 CSS）+ 共享（p0.css/PageNav.tsx/pagerWindow.ts）+ 测试 8 份。未改内核公开契约、存储序列化、审计格式、MCP 12 工具、TCP 8202/HTTP 8204、各 iframe 页面数据链路。`npm run verify:fast` 全绿（typecheck 两工程 0 错 + oxlint 0 errors + 索引新鲜 + vitest 319 文件 / 4022 例 + 覆盖率 Lines 85.09%）。既有行为回归：命令面板/壳层 68 例、日志页默认分页档（pg-first/pg-goto-input 等）不动、LayerFilterBar 旧分页不动。
> **B·效果验证**：AC→用例映射：① 三页 v5 页头 → `audit-head`/`mm-head`/`ret-head` testid + `.p0-tagline`/`.p0-ph-sep` 结构断言，元信息读数来自真实账本（`audit-meta-count`=账本 N 条、`mm-head-count`=2 条记忆=写入数）；② 审计表底 → `audit-tblft`「显示 10 行 / 共 14 行」+ `pg-info`「第 1 / 2 页」+ `pg-page-2` 数字窗口 + `pg-size` 换 100 条/页一次看全；③ 记忆库表底 → `mm-page-1` 带 `.on`、单页时 ‹ › 均禁用；④ Ctrl+Shift+I → 浏览器 keydown 两连击折叠↔展开，与 QAT 同一状态；⑤ 检索页头 → `ret-head-meta` 未检索时「尚未检索」、结果后「命中 N 条 · 用时 X ms · 预算 Xt」。打包闭环：关端（进程 0 + 8200-8204 无 LISTENING）→ `npm run package` → 产物 `release/installer/MultiAgent Memory-0.1.0-setup.exe`（123.3MB，SHA256 `C91B2504…A1E15`）→ 主进程 `app.asar.unpacked/dist-electron/main.cjs` 与源码逐字节一致且含 `inspector` 标记 → 启新端 → `bootstrap:done` + 8201/8202/8203/8204 LISTENING + MCP `recall_memory`（命中 3 条）与 `get_write_status`（`l0_unlocked:false` 为重启后默认锁定，预期安全行为）全链路通。
> **C·变异验证**：C1 关键判定注入缺陷：`pagerWindow.ts` `last = Math.max(1, totalPages)` 改 `Math.max(2, …)` → `pagerWindow.test.ts` 2 例红（单页 [1] 与 totalPages=0 钳制）→ 原样还原 → 同批 4 套件 88/88 复绿。C2 输入/状态变异矩阵：空账本 → `mm-head-count`「0 条记忆」（不伪造）；审计空账本 → 诚实空态保留；链路视图 2 行 → `audit-tblft`「共 2 行」；`pg-size` 换档 → 回第 1 页；大页数 257 → `[1,'…',256,257]` 窗口正确；越界 page=999/0 → 钳到边界页。
> **已知边界**：检查器与表格选中联动沿用既有 selectionChannel 单选口径（状态栏「已选 1 条/无」），v5 设计稿的「多选计数进状态栏」未实现（页面无多选能力，不造假）；vtab/tl-tab 为视觉对齐而非像素级复刻；检索页 tbl-ft 未加（结果为列表非表格，设计稿亦未画该页分页）；7 个历史 `release/installer-*` 目录句柄占用删不掉（EPERM，已知边界不阻塞）。

## 召回回显：Qoder 真气泡去三角 + 摘要真实数据直连（2026-11-28）

> 用户截图确认 Qoder 聊天气泡能渲染真 `<details>/<summary>`；最新要求是「黑色三角去掉，摘要数据要接真实数据」。本次只改 Qoder/fold 客户端的真气泡摘要，不改纯文本兜底与其它客户端契约。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| Qoder 直收真气泡 | `src/core/memagent/mcpRecall.ts` `recallDisplayMode()`：`renderFold || clientSupportsHtmlDetails(client)` → `bubble-details`；旧 `html-details` 保留给既有调用方 | `recallInsight.test.ts` 档位矩阵；`mcpHttp.test.ts` Qoder 身份归并 |
| 无三角真实摘要 | `src/core/memagent/recallInsight.ts` 新增 `buildRecallBubbleSummary()`：命中/背景/省量取 `RecallResult`，金额取 `RecallHint.money`，次数取 `rollup`，告警取 `recallWarnings()`；`buildRecallBubbleMarkdown()` 的 `<summary>` 直接使用该结果 | `recallInsight.test.ts` 正常/未设单价/零命中/告警/输入变异；`mcpHttp.test.ts` 断言 summary 不含 `▶` |
| 指令与契约同步 | `mcpHttp.ts` `recallEchoNote('bubble-details')`、`mcpSchema.ts` `MCP_INSTRUCTIONS` / 工具描述、`AGENTS.md`、`specs/recall-echo-contract.md` | 指令档位与回显契约断言 |

**三道闸门与打包证据（2026-11-28）**：A = typecheck/oxlint/test:tools/索引/no-demo/test-noise 通过，8 分片串行全量回归 343 文件 / 4392 例 / 0 失败 / 0 重试，单 worker 覆盖率复跑 4392 例全绿（Lines 84.86%），Vite 与 Electron 构建通过；B = 正常/零命中/未设单价/告警与 Qoder/qoder-cn/fold 身份用例通过，新端真实 MCP 返回 `bubble-details` 且 summary 无 `▶`、数字与本次返回一致；C = 真实摘要改回 `hint.line` 时指定测试 3 失败，恢复后 168 通过且文件哈希一致，文档「已注册 Reflect」声明变异被反向核对拦截。安装包 SHA256 `318b9645…94a9c2`，主进程打包前后 SHA256 `776ee1d3…eeb97` 逐字节一致；新端 `bootstrap:done`、8200–8204 LISTENING，重启后 L0 默认锁定且无 pending。完整证据见 `specs/MANUAL-TEST-FIX-BATCH-58.md`。

**边界**：Qoder 的 `display.card` 仍为 `null`，不依赖 `show_widget`；WorkBuddy/CodeBuddy 富媒体卡契约不变；`display.line` 与纯 Markdown 档仍保留原有 `▶` 文本前缀，避免误伤只渲染纯文本的客户端。E2E 未执行：Playwright 所需 Chromium v1255 下载连续连接中断/超时，属环境阻塞，不是用例通过；完整门禁状态见 `specs/MANUAL-TEST-FIX-BATCH-58.md`。

## 记忆反思（Reflect）：只读实现与反馈/生命周期闭环（2026-11-29）

> `reflect_memory` 已注册为第 15 个 MCP 工具。运行记录持久化（S1-A）、派生记录四表与 stale 读路径（S1-B1）、派生证据注入（S1-B2，默认关）、stale outbox + 60s 消费（S1-4）、记录页改读 `reflect_runs`（S1-5）均已接线。**S2 写回审批已全落地（S2-1 提案 / S2-2 审批 / S2-3 原子写回 / S2-4 页面与越权 / S2-5 不探 L0）**：`write_policy` 非 read_only 且 `reflect.writeback` 上限 ≥ suggest 时才开建议/持久化路径；缺审批零写入、失败补偿释放 claim、同幂等键重放零新增。S3 未实现；默认 `writeback=off` 时非 read_only 仍抛 `WRITE_NOT_SUPPORTED`，相关路径必须明确拒绝，不得把提案或 pending 写成已生效。

| 交付物 | 落点 | 说明 |
|---|---|---|
| 全真回显 | `echoFacts.ts` / `recallInsight.ts` / `mcpRecall.ts` | 统一 `EchoSnapshot`，actual/provider_reported/derived/estimated/unavailable 分型；无单价不补零 |
| 只读 Reflect | `reflectContract.ts` / `reflectionService.ts` / `mcpReflectTool.ts` | 受限输入、多次补查 Recall、证据版本/哈希复核、严格 JSON/Schema/引用/冲突校验、真实 usage 与审计 |
| 运行记录持久化 | `reflectionStore.ts` / `sqliteStorage.ts` / `storage.ts` / `types.ts` | S1-A：成功运行落 `reflect_runs`（UPSERT 幂等），`request_id` 可回放；落盘失败只降级为不可回放，结论与审计不变 |
| 派生知识存储 | `reflectionStore.ts#ReflectionDerivedStore` / `reflectionDerivedSqlite.ts` / `storage.ts` / `sqliteStorage.ts` | S1-B1：`reflections` + 版本 + 证据 + 链接四表同事务落；按项目/类型/状态分页；`findReflectionsByEvidence` 源记忆被删后仍可追；状态迁移吃 `from` 守卫 |
| 派生知识读校验 | `reflectionRetrieval.ts` / `reflectionService.ts` | S1-B1：Reflect 前复核派生记录当前版本的全部证据哈希，不一致/源已删 → `stale_pending`；判定复用 `propagateReflectionStaleness`，端口缺失/读错只降级并进审计 |
| 派生证据注入 | `reflectionRetrieval.ts#loadDerivedEvidence` / `reflectionService.ts#modelPrompt` / `#parseModelOutput` / `#fitPromptBudget` | S1-B2：同项目 active 记录按相关度/类型/复核时间/证据数排序，上限 min(3, 预算/3)；注入前重校验哈希；prompt 里 `DERIVED`(M*) 与 `EVIDENCE`(FACT,E*) 分开，结论必须至少引 1 条 E*；超预算先丢派生条目；`reflect.derived_in_reflect` 缺省关 |
| 派生失效 outbox | `reflectionOutbox.ts` / `sqliteStorage.ts` / `storage.ts` | S1-4：写路径 `putMemory`/CAS/`deleteMemory` 在同一事务（`BEGIN IMMEDIATE`）登记事件；新插入与「正文没变」不登记；同批同 `mem_id` 折叠为最后一次；`processed_at`/`result` 用 COALESCE 保幂等，失败只记 `error` 不无限重试 |
| 60s 后台消费 | `reflectStaleSweep.ts` / `src/electron/main.ts` | S1-4：`setInterval(60_000)` + `unref`，每轮重读 `reflect.stale_sweep`（参数页保存即生效）；开关关不读库、空跑不写日志；单批上限 50，消费逻辑只在 core `consumeStaleOutbox`，不另写判定 |
| 反思开关（参数页） | `reflectionFlags.ts` / `web/params/ReflectFlagsCard.tsx` / `web/params/coreParams.ts` | S1-B2.2：四个开关（运行记录落盘 / 定时失效扫描 / 派生注入 / 本次是否用观点层）人话呈现；默认值与解析统一走服务端 `resolveReflectFlags`，页面不另写默认表；`derived_in_reflect` 关时总闸 disabled 并说明原因 |
| 运行记录页 | `web/reflect/ReflectPage.tsx#RunsView` / `electron/reflectIpc.ts` / `web/reflect/reflectApi.ts` | S1-5：改读 `reflect_runs`（`runs=null` 表示后端无该端口 → 降级审计流水并说明「不含完整回答」）；详情弹层给完整回答/结论/证据/用量/注入清单，用量按 quality 区分模型上报与估算、缺失写「未记录」不补 0；运行记录表分页走 `shared/paginate` + `shared/PageNav`（默认每页 10 条、可切 10/20/50/100，与日志/审计/记忆库同口径） |
| 写回提案 | `reflectionProposal.ts` / `__tests__/reflectionProposal.test.ts` | S2-1：`buildReflectionProposal` 四道门槛（≥2 独立证据 / 无未决冲突 / 主题不重复 / 正文非空）；推断类结论 `inference_marked=true` 且 `risk=high`；`reflectionProposalHash` 覆盖项目+类型+正文+证据四元组+源 run+策略版本，**不含 approval 段**（与 lifecycleProposal 同威胁模型，审批落盘后 hash 不变可自证）；纯函数零写入 |
| 写回审批 | `reflectionApproval.ts` / `reflectionApprovalSqlite.ts` / `types.ts#reflectApprovals` / `sqliteStorage.ts` / `storage.ts#InMemoryReflectApprovalStore` / `__tests__/reflectionApproval.test.ts` | S2-2：`reflect_approvals` + `reflect_write_ledger` 两表（旧库启动即补）；`signReflectApproval` HMAC-SHA256 覆盖 `hash+subject+issued_at`；`judgeReflectApproval` 五类拒绝纯判定（缺审批/过期/已消费/改载荷/越权）；`claimApproval` `UPDATE...WHERE consumed_at IS NULL` 原子占用；`unclaimApproval` 仅本 holder 持有才释放（失败补偿）；15 分钟 TTL；`recordWrite` `ON CONFLICT DO NOTHING` 保首次结果 |
| 原子写回协调 | `reflectionWriteback.ts` / `__tests__/reflectionWriteback.test.ts` | S2-3/S2-5：`persistReflection` 幂等优先（同键重放零新增）→ 五类判定 → 原子 claim → `saveReflection`（SQLite 内部单事务落整包）→ 记账；`saveReflection` 抛错 → `unclaimApproval` 补偿释放绝不留孤儿审批；缺审批端口/缺派生库 → `WRITEBACK_STORE_MISSING` 零写入；证据落 `excerpt_hash` 不存原文。**S2-5 已由用例钉住**：L0 锁定态（`isUnlocked()` 恒 false）下照样写成功，且 `isUnlocked`/`putMemory`/`deleteMemory` 三类探针零调用。**S2-1 重复拒绝在此接线**：`loadDuplicateGuard` 查同项目 active 记录的 topic_key 与 content_hash，`issueReflectApproval` 用它填 `existing_topic_keys` 并对「同正文已存在」直接返回 `TOPIC_DUPLICATE`（此前 `existing_topic_keys` 是死参数、门槛永不触发） |
| 页面建议 / 审批 | `reflectIpc.ts`(`approve`/`writeback`/`proposals`/`canApproveReflectProject`) / `ipcChannels.ts` / `preload.ts` / `hostBridge.ts` / `web/reflect/reflectApi.ts` / `web/reflect/ReflectPage.tsx` / `__tests__/reflectIpc.test.ts` / `web/reflect/__tests__/ReflectPage.test.tsx` | S2-4：三条 IPC——`reflect:approve` 从已成功运行签发凭证（`issueReflectApproval`）、`reflect:writeback` 用已签发凭证把**原提案**原子落库、`reflect:proposals` 只读列表（admin 全部 / 成员本人签发，投影不含签名）。**执行写回不重跑 `reflect:run`**（hash 含 `source_run_id`，重跑必 `PROPOSAL_HASH_MISMATCH`），改由 `payload_json.source_run_id` → `getReflectRun` → `proposalFromRun` 精确重建。越权单一判据 `canApproveReflectProject`：admin 全放行 / 私有项目需 owner / 共享项目对成员拒绝 / 未登记 fail-closed，签发与执行共用；页面 `canApprove` 只是禁用提示。审计 `action='reflect_approve'` 成功与拒绝都落。**G15 已补齐**：`ReflectApprovalView` 增 `risk`/`evidence_count`/`inference_marked`（`describeApproval` 按 `payload.source_run_id` 重建提案取值，取不到给 null 不默认 low/0）与 `orphan_write`（已消费超 60s 无账本 = 孤儿审批，页面标「已消费·未记账」）；页面行展示 hash 前 12 位、证据条数、风险标签、含推断标记 |
| 写回服务接线 | `reflectionService.ts` / `reflectTypes.ts#writeback` | S2-3：`write_policy` 非 read_only 且 `flags.writeback>=suggest` 才走写回；`suggest_observation` 出候选零写入（`status=suggested`）；`persist_observation` 需 `approval_id`+审批密钥+主体，成功 `status=persisted`、缺件降级 `not_requested` 并写审计；`off` 档维持 `WRITE_NOT_SUPPORTED`（既有测试钉死）；`ReflectResult.writeback` 扩 `status/suggested/persisted` + `replayed?` |
| S5 时间索引 | `timeIndex.ts` / `agent.ts` / `mcpRecall.ts` / `paramsSnapshot.ts#timeIndexEnabled` | `Memory.valid_from/valid_to`（可选，缺省 created_at / 回落 valid_until）；`time_filter='as_of'` 时按查询时点过滤候选/探针/回填/背景池，结果带 `time_filter{excluded,historical_*} `；新旧并列只按 `conflict_id` 与合并血缘配对并标 `temporal_state`；参数开关关闭时忽略过滤并审计 `time_index_skip=disabled` |
| S5 实体图 | `entityGraph.ts` / `sqliteStorage.ts#memoryLinks` / `agent.ts` | `extractEntities` 词法抽取（标签/L6 关键词/拉丁词/中文二元组 ≤12）；`memory_links` 倒排表随 `putMemory/deleteMemory` 同事务维护；召回从前 3 条命中补 ≤2 条 1 跳邻居（0.6 折算 + `graph_expanded_from/graph_via`）；开关 `cfg.graph_expand` 默认关 |
| S5 项目指令 | `reflectDirectives.ts` / `reflectionService.ts#modelPrompt` / `reflectIpc.ts` / `ReflectPage.tsx#DirectivesView` | 当前版 `directive:v1:<project>` + 历史 `directive:v1:history:…` 只增；保存写 `param_save` 审计（长度/哈希/120 字预览）；prompt `DIRECTIVES` 段硬约束「不是证据、不进 evidence_refs」；页面按管理员 / 私有项目 owner 授权 |
| S5 完成通知 | `reflectionNotify.ts` / `electron/reflectNotify.ts` / `reflectionService.ts` / `main.ts` | 事件只含计数与项目；本机 outbox `config/reflect-notify-outbox.jsonl` 幂等入队；未配置 URL 只保留 pending；失败指数退避 ≤5 次、终态 failed 可查；页面与 MCP 两条反思路径同源入队；`reflect_notify` 审计 |
| S5 回答风格 | `reflectTypes.ts` / `reflectContract.ts` / `reflectionService.ts#modelPrompt` / `ReflectFlagsCard.tsx` | `answer_style=neutral/concise/detailed`；neutral 不新增 prompt 行；只改文风，不改事实/证据/引用校验；审计仅非 neutral 落字段 |
| S6 SLO 面板 | `reflectionSlo.ts` / `electron/reflectIpc.ts#slo` / `ipcChannels.ts` / `preload.ts` / `hostBridge.ts` / `ReflectPage.tsx`（状态页第五张卡） | 六项指标真读审计/运行记录/审批：可用性（排除参数与策略拒绝、以及模型输出质量 `CITATION_INVALID`，后者单列「引用非法」）、P95(medium)、引用非法、stale 拦截、写回孤儿近似、审批过期；实测值统一 `formatSloValue`（null 按结论分档：样本不足/不可用；告警文案同源不拼原始小数）；样本不足=insufficient_data、端口缺失=unavailable，均不补 0；观察窗口 <7 天 verdict 恒 observe，`reflectionSlo.test.ts` 钉住阈值 |
| S6 人工评分与验收 | `reflectionEval.ts#summarizeManualScores` / `tools/reflect-eval.mjs#--manual-score/--manual-template` / `evolution/recallEval.ts#unattributedFeedback` | 人工评分 ≥10 条且均分 ≥4.0 才过闸门，`score=null` 视为未评分、坏分当场拒绝；模板不预填分数；孤儿反思反馈单列 `unattributedFeedback` 并进生长审计，不摊进样本 |
| MCP 接入 | `mcpSchema.ts` / `mcpHttp.ts` / `mcp.ts` / `electron/main.ts` | HTTP/TCP 一致分发；仅 Recall 生成回显卡；真实 provider 通过 accessor 热读取；S5 的 `time_filter/query_timestamp/graph_expand/answer_style` 为可选参数，未传时行为逐字不变 |
| 反馈事件 | `reflectionFeedback.ts` / `mcpManageTools.ts` / `evolution/recallEval.ts` / `evolution/loop.ts` | 卡片反馈只写事件；显式/隐式隔离；版本快照缺失或变化返回 stale；新事件进入生长采样 |
| 生命周期 | `lifecycleProposal.ts` / `types.ts` / `fileStorage.ts` / `storage.ts` | 候选与执行分离、locked/pinned 阻断、人工审批、原子 CAS、审计失败回滚、幂等重放、stale_pending 传播函数 |
| 工作台 UI | `src/web/reflect/` / `src/electron/reflectIpc.ts` / `src/desktop/hostBridge.ts` / `src/web/shell/views.ts` | 融合原工作台“记忆管理”组，统一命名“记忆反思 / 反思”；确认稿上方页头 + 横向八页签 + 2×2 状态卡；真实只读综合、证据反馈与项目可见历史，缺失字段不补零 |
| 协作指针 | `AGENTS.md` §1.1 | 保持根文件精简，详细规则指向 specs |

**边界**：outbox 已接线（S1-4：写路径同事务登记 + 60s 消费）；`reflections` 的生产写入者已由 S2-3/S2-4 打通（`reflect:writeback` → `persistReflection` → `saveReflection`），因此真机「0 事件」若仍出现，要看是否**没有任何提案被签发审批**（`write_policy=read_only` 或审批未执行），不能再归因为「写入者缺失」；`refresh/supersede/revoke` 无论后端是否具备 `reflections` 端口，当前一律返回 `reflection_store_not_available`（`lifecycleProposal.ts:163`，S3 再放开）；未实现 CAS 的后端拒绝生命周期执行。生命周期执行器仅限受信内核调用，审批无签名、未对外开放。回显必须区分 actual / provider_reported / derived / estimated / mixed / unavailable，无单价不补零；隐式反馈永不直接改 trust 或生命周期。详细验收与未完成项见 `specs/tasks/REFLECT-MEMORY.md`。

## 网页端接入：一键清理异常（2026-11-29）

> 用户明确：不要确认提示、不要长解释文本，所有失败都能一键处理。清理 = 把上一轮快照里的异常标为已处理；**不删账本、不删已导出会话、不伪造采集成功**。

| 交付物 | 落点 | 三道闸门证据 |
|---|---|---|
| 清理判据与纯逻辑 | `webchatAutoConfig.ts` `ABNORMAL_SITE_STATUSES` / `isAbnormalSiteStatus` / `clearAbnormalResults`：只认 `need_relogin` / `dom_changed` / `error`，正常结果一张不删；need_relogin 写 relogins 时间戳 | `webchatAutoConfig.test.ts`「一键清理异常」4 例：三类全清、正常结果保留、无异常原样返回、判据枚举 |
| 主进程真动作 | `webchatAutoCollect.ts` `clearIssues()` 落盘 `state.json` + 动作日志；`ipcChannels.ts` `webchatAutoClearIssues`；`main.ts` handler（需会话）；`preload.ts` / `hostBridge.ts` 接线 | `ipcChannels.test.ts` 全量注册断言；`build:electron` 通过；包内 `main.cjs` 含 `webchatAuto:clearIssues` 标记且逐字节等于 `dist-electron/main.cjs` |
| 页面一键入口 | `WebchatAutoCard.tsx` `wa-clear-issues-btn` / `clearIssues()`；`WebOnboardPage.tsx` 摘要与结果卡两个入口转发同一按钮，删除长解释；`webchatAuto.ts` `webchatAutoClearIssues()` | `WebchatAutoCard.test.tsx` 新增 4 例（多异常一次清、无 confirm、指引不铺原因、失败不假装成功）；`WebOnboardPage.test.tsx` 摘要点击真清理且无解释文本 |
| 变异验证 | — | 把 `isAbnormalSiteStatus` 临时改成恒 `false`：3 例红灯；还原后 116 例全绿，无残留变异标记 |

**A 影响面**：typecheck / oxlint（2 条既有 Workspace 警告，0 error）/ test:tools 18 / code:index:check / check:no-demo / check:test-noise / 覆盖率门禁全绿；`validate_project.py` 0 失败、`generate.py --check` 同步。**B 效果**：目标测试 116 例全绿；新包 launcher SHA256 `df8d7cf0…b19159`，主进程 SHA256 `e16ab4fd…8690e6b`；新端 `bootstrap:done` + 8200–8204 LISTENING，L0 默认锁定为预期。**C 变异**：见上。

**边界**：清理只作用于 `lastRound` 展示快照与 relogins 时间戳；`blocked`（接收端未就绪）、宿主调用错误、导出目录错误是运行时真值，不被按钮抹掉。账本 `ledger.jsonl` 与已落盘会话不动。未执行 Playwright E2E（环境未装 Chromium），以单测 + 真打包 + 运行态核验代替。

## 网页端接入：一键修复异常 · 站点对接（2026-11-29 二修，覆盖上节「清理=标记」口径）

> 用户明确否定「清理=把异常从快照移除」=屏蔽，要求真处理、把站点对接到可用。真实现状的 2 个失败站都不是登录问题：
> `yiyan` = `error`（`yiyan.baidu.com` 302 到 `wenxin.baidu.com`，导航中 WebFrame 销毁）；
> `qianwen` = `dom_changed`（入口 `/chat/workbench`，会话行是 `div[data-session-id][data-session-switch-target="normal"]`，
> driver 点内层文本 div 地址不变）。判据来自数据根 `webchat-auto-collect/debug-*.html` 真快照，不靠记忆猜。

| 交付物 | 落点 | 三道闸门证据 |
|---|---|---|
| 站点对接 | `core.js` yiyan `hosts=['wenxin.baidu.com','yiyan.baidu.com']`；`SITE_ENTRY_URL.yiyan=https://wenxin.baidu.com/`；`buildDriverScript` 的 `itemKey` 用 `sid:<data-session-id>` 稳定键、`clickTarget` 优先点可导航祖先 `[data-session-id][data-session-switch-target="normal"]` | `webchatAutoConfig.test.ts`「站点入口页」域名一致断言；新增「千问 div[data-session-id] 无 href」用例断言点击落在 row 而非 leaf、URL 真变化 |
| 真修复纯逻辑 | `webchatAutoConfig.ts` `mergeRepairResults(results,fresh)` / `countAbnormal`：只让真重采的新结果替换旧异常；没跑到就原样留；仍失败如实保留新原因；正常站点引用都不动 | 新增 4 例：真修好替换/仍失败保留新原因/没跑到不凭空消除/countAbnormal 只数三类 |
| 主进程真动作 | `webchatAutoCollect.ts` `repairIssues()`：对异常站点逐个真重采 → 合并 → 写 state + ledger + 动作日志；running 中拒绝叠加；`main.ts` handler await 真修复并记 `fixed/stillFailed` | 包内主进程含 `repair-issues` 标记；目标测试 121/121 |
| 页面入口 | `WebchatAutoCard.tsx` / `WebOnboardPage.tsx` 文案「一键修复异常」，`webchatAuto.ts` `webchatAutoRepairIssues()` 回执带 `fixed/stillFailed`；失败站点真实保留在 state | 测试和回执字段同步更新；无 confirm、不铺长解释 |

**A 影响面**：见本轮 verify:fast 输出。**B 效果**：真重采后 `exported/no_new` 才从异常消失，`error/dom_changed` 仍失败如实留。**C 变异**：见本轮变异验证记录。

**边界**：`clearAbnormalResults` 保留仅为编译兼容既有测试，主链路已切到 `repairIssues`，禁止再用于 UI。qianwen/yiyan 正文选择器（新 DOM 的 `extractMessages` selectors）当前快照只有入口/侧栏页、无会话正文 DOM，未臆改；真重采若进入会话仍抽不到正文，会落新的 `debug-<site>.html`，据真实结构再适配。

## 网页端接入：适配器 + 列头 + 修复范围（2026-11-29 三修）

> 用户三问（勾选站不显示 / 发现≠已采 / 历史没采到 + 一键修复仍异常）。真实现状取自
> `D:/MultiAgent Memory/webchat-auto-collect/state.json` + `debug-*.html` + `logs/actions.log`，非记忆。
> ①千问：06:46 steps 把「云端/连接/技能/更多」工作台菜单当会话（click-no-nav）；15:11 只认到欢迎语
> （scanned=1、nav-no-content）；会话行 14 条 `data-session-id` 是入口 workbench 异步挂载、扫得太早。
> ②文心一言：302 → wenxin 后 loadURL 返回即注入 → `WebFrame was removed`。
> ③修复只重采异常站 → 新勾选 Kimi/智谱/小米从未进结果表。④列头「已采」实为 skipped（去重跳过）。

| 交付物 | 落点 | 三道闸门证据 |
|---|---|---|
| 千问适配器 | `core.js` 新增 `sidebarItemSelector` 与 `listSidebarItems` ⓪站点专用路；driver 传 `siteKey` + workbench settle 轮询等会话行挂载 | `webchatExtensionCore.test.ts`「千问 workbench 改版」2 例：只认 data-session-id 行、菜单/欢迎语不混入；变异若关掉 ⓪路 → 红灯 |
| 文心一言导航竞态 | `webchatAutoCollect.ts#collectSite` 注入前 `settleNav`（等 isLoading 落 false）+ `WebFrame removed` 类错误 reload 一次真重跑，记 `nav-race-retry` | 目标测试 158/158；重试是真重跑不是标记已处理 |
| 列头文案 | `WebchatAutoCard.tsx` 表头 `发现/本轮跳过/新增入库/抽取失败`（scanned/skipped/exported/missing），与站点级「失败 N 站」区分 | UI 测试新增断言 `wa-results` 的 th 全序列 |
| 修复范围 | `webchatAutoConfig.ts#mergeRepairRound` + `repairIssues` 遍历 `cfg.sites` 全选中站（异常∪新勾选），每站真重采；fixed=修复前异常且本轮不再异常 | 2 例纯函数测试：新勾选站进表用真值、没跑到不造占位、仍失败保留新原因；变异若排除新站 → 红灯 |

**A 影响面**：electron tsc 通过；lint 2 条既有 Workspace 警告（并发文件，非本轮）；verify:fast 全绿；静态门禁全绿。
**B 效果**：千问会话行被识别、文心一言导航竞态有重试、新勾选站进结果表、列名与真值一致。
**C 变异**：`mergeRepairRound` 排除新站→新勾选用例红灯；`listSidebarItems` 关掉站点路→千问用例红灯；还原后 158 全绿、无残留。

**边界**：千问正文 selector 仍是旧 class——现有 debug 快照是入口 workbench 空态、无会话正文 DOM，未臆造 selector；
下一轮真采若进了会话仍抽不到正文，会落新 `debug-qianwen.html`，据真实结构再适配 `extractMessages`。
卡片回显问题不是产品 bug：审计 `fold-card-check-audit.jsonl` 07:11/07:26 两次 `block:card-after-text`
均为「出卡后又写文字/对回灌提示重复补复盘」；钩子已同口径对齐 + block-once 去重，模型侧须遵守
正文→复盘→沉淀→🔎凭证→show_widget 出卡→立即停止。

## 批次66（2026-12-01）：入库即去重（精确去重层）+ WorkBuddy 归零出卡（档位已二次校正回纯 Markdown）

> 用户两条拍板：①「只要入库就需要去重，不仅仅是 webchatExportCollector 导出去重、入库也得加二次去重」；
> ②「让 WorkBuddy 改走 bubble-details（服务端直接下发真 `<details>`、`display.card=null`），结构上消除出卡工具调用」。
> 前者针对的是**真实库 20.12% 的重复行**（归一化后逐字重复的非首条 1437 条 / 360 簇，最大 x23 跨 23 会话）；
> 后者针对的是「出卡 + 卡后正文 → Stop 钩子判违规 → 回灌 → 整条重写」这条死循环。
> 两者都不动 `QUALITY_GATE_VERSION`（去重是独立层，不是质量门规则）。

| 改动点 | 文件 / 函数 | 判据与测试 |
|---|---|---|
| 精确去重键（前哨层） | `dedup.ts`：`normalizeExactKey`（NFKC → 小写 → 去所有非字母数字，标点/空白/Markdown 装饰/emoji 一并去）+ `EXACT_DEDUP_MIN_KEY=20`（键太短不参与，宁可放过不误杀）+ `digestNormalizedKey`（双路 FNV-1a 64 位 → 16 hex）+ `exactKeyDigest` | `exactDedup.test.ts`「normalizeExactKey」3 例：全半角/大小写/标点/Markdown/emoji 归一、不同内容不撞键、阈值 20 的边界 |
| 逐行摘要缓存（性能硬约束） | `dedup.ts`：`EXACT_DIGEST_CACHE`（`WeakMap<存储实例, Map<mem_id, {v,u,len,digest}>>`）+ `memoryExactDigest` | `exactDedup.test.ts`「缓存失效」用例双向断言（旧正文不再判重复 / 新正文照样判重复）；实测 8000 行全量归一化 395ms → 首次建索引 426ms、之后每次写入 2–3ms |
| 入库咽喉去重 | `memories.ts` `coreWrite` 的「2c) 精确去重」：拿到 `candidates` 后先算 `exactKey`，命中即刷新 `last_access_time/updated_at` + 写 `exact_duplicate` 审计 + 返回 `dedup={action:'duplicated',sim:1}`，**不新建行**；`putMemory` 刷新失败也如实审计并按重复返回 | `exactDedup.test.ts` 7 例（二次入库不新建行且行数不变 / 只差标点算同一段 / 刷新时间 / 不同内容照常新建 / 短键不参与 / 跨来源命中 / 缓存失效）；`contract.test.ts` 新增「归一化后逐字相同 → 精确去重先短路」 |
| 覆盖全部入库路径 | 五条入库路径（会话采集 `applyScanToStore` → `coreWrite`、webchat 网页导出、MCP `write_memory`（`agent.ts:681`）、Web 写入页 IPC、webhook `/ingest`）**全部经 `coreWrite`**，故只改一处即全覆盖；`webhook` 侧把内核 `duplicated` 归到结果口径的 `duplicate`（都是「没新增层」） | `webhook.test.ts` 改口径（同内容不同 session → `duplicate`，来源进审计不回退嫁接）+ 新增「只差一点 → 仍 grafted」防越界抢活 |
| 采集器批内二次去重 | `sessionCollector.ts` `applyScanToStore`：`ApplyScanResult` 增 `duplicated`；循环前建 `seenKeys`，同批同键直接跳过并写 `pre_batch_duplicate` 审计；`dedup.action==='duplicated'` 也计入 | `sessionCollector.test.ts` 新增 describe 3 例（批内同键只写首条 + 审计留痕 / 短内容不参与 / coreWrite duplicated 计入），4 处旧 `toEqual` 补 `duplicated:0` |
| 计数如实透出 | `main.ts` `lastApply`/`applied` 类型 + period done 日志 `duplicated=`；`preload.ts` `collector.status.apply` 类型 | `typecheck` 0 错（类型链 main → preload → 渲染层同源） |
| WorkBuddy 归零出卡（只做这一半） | `mcpRecall.ts`：`clientIsRichCardHost` 移除 `workbuddy` → `display.card` 恒 null → `widget_code` 不存在 → `show_widget` 调用从结构上消失 | `recallInsight.test.ts`「WorkBuddy 不出卡但也不吃 HTML」：`clientIsRichCardHost('workbuddy/1.0')===false` + `clientSupportsHtmlDetails('workbuddy/1.0')===false` + 档位断言；`mcpHttp.test.ts` C6 与 2026-11-21 用例断言 card=null |
| **档位二次校正（同日翻案）** | `mcpRecall.ts`：**不把 WorkBuddy 送进 `bubble-details`**。第一次改档（新增 `BUBBLE_FOLD_CLIENT_IDS`/`clientUsesBubbleFold` 并让 `recallDisplayMode` 命中即返回 `bubble-details`）20:57 被实机截图推翻：气泡不折叠 HTML 折叠块、整块平铺展开，统计汇总 + 依据 [n] + 四段明细全糊在对话里，比原来的卡更糟。正确口径拆两半——① 不出卡（card=null，保留）；② 档位落回 `markdown-compact`（`detail=true` 时 `markdown-full`），零 HTML 标签 | `recallInsight.test.ts` 改为「WorkBuddy 不出卡但也不吃 HTML：档位落回纯 Markdown 档」（compact / `detail=true` → full）；`mcpHttp.test.ts` C6 断言 `mode==='markdown-compact'` + markdown 不含 HTML 折叠标签 + note 含「不得调用 show_widget」、不含「必须调用 show_widget」 |
| 指令文案同步 | `mcpSchema.ts` 三处 + `mcpHttp.ts` 的 `recallEchoNote` 富媒体段：宿主名单从「WorkBuddy / CodeBuddy」改成「display.card 非 null 的宿主（如 CodeBuddy）」，并显式写明 WorkBuddy 的 card 恒为 null、走纯 Markdown 紧凑档、不调 `show_widget`、不吃 HTML | `mcpHttp.test.ts` C3/C4/C5/C6 与 `tools/list` 指令透传断言（四档 note 零 HTML 标签仍是硬约束：文案里连 `<details>` 字面量都不许出现，否则 `not.toContain('<details>')` 直接红灯） |

> **A·影响面回归**：影响面 = 内核写入咽喉（`memories.ts`）+ 查重引擎（`dedup.ts`）+ 采集桥接（`sessionCollector.ts`）+ MCP 档位（`mcpRecall.ts`/`mcpSchema.ts`）+ 端壳类型（`main.ts`/`preload.ts`）+ 8 份测试。**未动**：`QUALITY_GATE_VERSION`/质量门规则、L0 加密与密钥环、审计格式（只在既有 `detail` 里加 `dedup:'exact_duplicate'` / `pre_batch_duplicate` 两个取值）、MCP 工具数量与参数。
> 门禁：`typecheck` 0 错（两份 tsconfig）；`oxlint` 0 errors（2 warnings 为 `Workspace.tsx` 既有 exhaustive-deps，非本轮）；全量 `vitest run` **359 文件 / 4628 例 / 0 失败**；`code:index` 重建 484 源文件 + `--check` 新鲜；`check:no-demo` 478 文件 0 命中（含变异自测）；`check:test-noise` 扫描 8055 条记忆 0 残留；`test:tools` 18/18。
> **B·效果验证**：① 重复不新建行 —— `coreWrite` 二次入库 `mem_id` 相同、`storage.size` 不变、审计 1 条 `exact_duplicate`；② 只差标点/大小写/Markdown 装饰同样命中；③ 迁就短句不误杀（`P1 端口 8204 已连通` 归一化 11 字 < 20 → 两次都不判重复）；④ 跨来源（`collector:webchat` vs `mcp:write_memory`）同样命中；⑤ 容器侧 —— webhook 同内容不同 session 不再嫁接出新行，来源进审计；⑥ 采集器批内同键只写首条且 `duplicated` 计数与 `period done` 日志一致；⑦ WorkBuddy `display.card===null` + `display.mode==='bubble-details'`，`show_widget` 调用从结构上消失。
> **C·变异验证（含档位二次校正的 M5）**：**M5** 在 `recallDisplayMode` 里给 `workbuddy` 加回 `bubble-details`（重演当日第一次改档）→ **3 例红灯**（recallInsight 档位 + mcpHttp C6 + 2026-11-21 卡判定）→ 还原 186/186 绿；
> 另四次代码级变异，各自定点红灯、原样还原后复绿 ——
> **M1** `memories.ts` 短路门槛改成 `>= 99999`（等于关掉精确去重）→ **5 例红灯**（`exactDedup` 4 + `contract` 1）→ 还原 37/37 绿；
> **M2** `sessionCollector.ts` `seenKeys.has(itemKey)` → `false` → **1 例红灯**（批内去重）→ 还原 44/44 绿；
> **M3** `mcpRecall.ts` 去掉 `clientUsesBubbleFold(client)` → **3 例红灯**（`recallInsight` 档位 + `mcpHttp` C6 + 2026-11-21 卡判定）→ 还原 186/186 绿；
> **M4** `dedup.ts` 缓存签名比较改成 `if (hit)` → **首轮未红灯**（原用例首次写入没有候选、根本没读缓存 —— 这是测试假绿）→ 补「写入两次让缓存真命中 → 改正文 → 旧正文必须新建 + 新正文必须判重」双向断言后 **1 例红灯** → 还原 10/10 绿。
> **边界**：① 去重按 `project_id` 分域（`candidates` 只取同项目），跨项目同文仍各留一行——这是租户隔离口径，不是漏；② 编辑既有内容（`coreMemoryOp`）不走精确去重（那是改不在库里的新行，属另一条链路），但编辑后若与别行撞车，下次入库会按新正文判重；③ 摘要缓存按 `version + updated_at + 长度` 失效，不按内容哈希——若某路径改了正文却没推进版本，最长需一次重启或版本推进才自愈（当前所有正文改写路径均推进 version）；④ WorkBuddy 的口径由两个独立开关组成：`clientIsRichCardHost`（管「出不出卡」）与 `clientSupportsHtmlDetails`（管「吃不吃 HTML」）。要让它重新出卡就把 `workbuddy` 加回前者；要让它吃 HTML 折叠先**实机确认气泡真能折叠**再加进后者——2026-12-01 20:57 已实测它不能，别再凭「改档能治死循环」的推理往白名单里塞。

---

## 批次67（2026-12-04）：bge-m3 int8 语义召回装配与随包（T1–T6）

> 方案真源：`specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md`（状态已回写为实施完成，构建口径见其 §十）。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 装配层（lazy、失败降级） | `src/electron/hybridAssembly.ts`：`createHybridRecallOptions`（开关关 / 模型缺文件 / 依赖异常 → `undefined` + `onFallback`，绝不抛错）、`BGE_MODEL_FILES`、`BGE_DIM=1024` | `src/electron/__tests__/hybridAssembly.test.ts`（正常 / 缺文件 / 开关关 / 异常降级） |
| 主进程注入与热刷 | `src/electron/main.ts`：`hybridRecall` 单例、`refreshHybridFlags()`（参数页保存即生效，挂 `storagePutMemory`）、`bootstrap:hybrid` 日志、MCP TCP/HTTP/reflect 三处注入；打包路径 `<resources>/models/bge-m3-int8`，dev 走 `<root>/models/bge-m3-int8` | 手测 `main.log`；`mcpHttp.test.ts` 透传 |
| ONNX 编码层 | `src/core/memagent/onnxEmbedding.ts`：tokenizers 0.23 异步 encode 契约（`EncodedInput \| Promise`、getter 取 ids）、`toInt64()`（BigInt64Array 严格类型）、prefix 空串判定 `!== undefined`；`hybridProvider.ts`：限线程 + 分块批量推理 | `src/core/memagent/__tests__/onnxEmbedding.test.ts`、`hybridProvider.test.ts` |
| 零出网模型解析 | `src/core/memagent/modelFetch.ts`：删运行时镜像下载，只留 localPath/cacheDir + SHA256，缺文件抛「禁止下载模型（零出网红线）」 | `onnxEmbedding.test.ts`（缺文件拒绝用例） |
| 融合排序与 MMR | `src/core/memagent/hybridRank.ts`：RRF k=60 / MMR λ=0.7 / 归一化；`agent.ts` 降维注入 `relevance`、topK 14、审计 `detail.hybrid`（`dense_hits/sparse_hits/rrf/mmr_applied`） | `hybridRank.test.ts`、`hybridMmr.test.ts`、`hybridRecall.test.ts`、`hybridBackfill.test.ts` |
| 开关与参数页 | `src/core/memagent/paramsSnapshot.ts`（`hybrid_enabled` 缺省 true / `hybrid_mmr` 缺省 false）、`src/web/params/{types,defaults,coreParams,logic}.ts`、`NormalConfigCard.tsx`（两个开关 + 关闭警示） | `src/web/params/__tests__/ParamsPage.test.tsx` |
| 原生包与随包构建 | `package.json`（deps + `package` 前置 `ensure-native-runtime`）、`tools/ensure-native-runtime.cjs`（子树补装 + 模型 SHA 门禁）、`tools/build-electron.cjs`（native 子树复制；**`copyPglite()` 后置 + 三包终检**）、`electron-builder.config.cjs`（`extraResources` 带模型） | 打包产物手验：`@electric-sql/pglite` / `tokenizers` / `onnxruntime-node` / `models/bge-m3-int8` 六文件全部就位 |

> **诚实边界**：hybrid 只旁路产出 dense/sparse，主 `embedding` 口径一字未改；开关关 / 模型缺 / 依赖失败一律降级单路 hash，不阻断启动；`models/` 与 `native-runtime/` 均不入库，换机构建须手动备模型（`ensure-native-runtime` 只校验不下载）。
> **已知坑（2026-12-04）**：`copyNativeRuntime()` 整目录 `rmSync(dist-electron/node_modules)` 若排在本函数之后，会把 pglite 抹掉 → 启动报 `Cannot find module '@electric-sql/pglite'`。现顺序：`copyNativeRuntime()` → `copyPglite()` → 三包终检。
> **门禁（2026-12-04 实跑）**：`vitest run` 373 文件 / 4761 例全绿；`validate_project.py` 通过；打包产物约 613MB，`resources/app.asar.unpacked/dist-electron/main.cjs` 与 `dist-electron/main.cjs` 逐字节一致；C 闸双变异（`hybrid_enabled` 口径反转、装配缺文件判定抹掉）均红灯、还原后绿灯。

## 批次68（2026-12-05）：召回提速 P1–P3-A（缓存指纹 / 全量预热 / 常驻索引 / 语义粗排）

> 方案真源：`specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md` §十二（缓存与预热）、§十三（A 方案语义粗排）。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 向量缓存指纹（P1） | `src/electron/denseVectorStore.ts`：`buildVectorFingerprint({modelId,dim,maxLength,prefix})`、`dense_meta` 表校验（不一致整表清空）、key=`<指纹>\|sha256(正文)` | `src/electron/__tests__/denseVectorStore.test.ts`（12 例，含「meta 新 + 行旧」变异场景） |
| 全量预热（P2） | `src/electron/denseWarmup.ts`：`runDenseWarmup`（幂等 / 断点续跑 / 正文去重 / 条数不符整批丢弃 / 连续 3 批失败停机 / 批间让出）；`sqliteStorage.listWarmupTexts`+`countWarmupTexts`（`json_extract` 只取正文、mem_id keyset 分页） | `denseWarmup.test.ts`（12 例）、`sqliteStorage.test.ts` 预热段 |
| 预热进度条（P2.5） | `src/shared/denseWarmupStatus.ts`（percent 不伪造 / shouldShowWarmup）、`src/electron/main.ts`（模块级状态 1s 刷新 + `IPC.hybridWarmupStatus`）、`src/web/params/WarmupProgress.tsx` | `denseWarmupStatus.test.ts`（12 例）、`WarmupProgress.test.tsx`（6 例） |
| 常驻索引（P3 地基） | `src/electron/denseMemIndex.ts`：`dense_mem(mem_id,hash)` 映射 + Float32Array 扁平矩阵（`ensure/drop/reload/scan`），缺失条目不出现在结果、维度/脏 BLOB 跳过；与向量缓存同库同连接 | `denseMemIndex.test.ts`（10 例） |
| 语义粗排接线（P3-A） | `types.ts` `HybridRecallOptions.denseScan`；`agent.ts` 三条降级纪律（降级不扫描 / 空 Map 整段回退 / 单条缺失回退 hash 不归 0）+ 语义分**不融合覆盖率** + 词法补选 `topK/2` + 审计 `rel_basis`/`dense_covered` | `hybridRecall.test.ts`「A 方案 · denseScan 全库语义粗排」4 例 |
| 量纲对齐 | `hybridRank.ts` `blendUnrankedRel`：未进 RRF 榜者压到 `[0, floor)`，防止语义保底分（0.5–0.9）压过榜上命中 | `hybridRecall.test.ts`「blendUnrankedRel 量纲对齐」4 例 |
| 索引保活 | `denseWarmup.ts` `onIndex`（正文去重**之前**回调，缓存命中轮同样回调）；`sqliteStorage.ts` `DenseIndexHook`/`attachDenseIndex`（put/CAS 后 ensure、delete 后 drop、钩子抛错不阻断账本）；`main.ts` 启动 20s + 预热完成/失败各 reload 一次 | `denseWarmup.test.ts`「onIndex 索引映射」3 例、`sqliteStorage.test.ts`「dense 索引钩子」4 例 |

## 批次69（2026-12-05）：打分口径收口（score_shape 可配 / 门控 / rel 指数）

> 方案真源：`specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md` §十四。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 形状配置 | `shared/growthConfig.ts`：`ScoreShape{gate_delta,rel_exp_boost}`、`DEFAULT_SCORE_SHAPE{0.10,0}`、`LEGACY_SCORE_SHAPE{1,0}`、`validScoreShape`；`GrowthConfig.score_shape` + `normalizeGrowthConfig` 坏块回退 | `shared/__tests__/growthConfig.test.ts`「打分形状契约」3 例 + 既有「合法自定义原样保留」补字段 |
| 打分内核 | `forgetting.ts`：`scoreFromParts` 改 `rel^(1+κ·boost) × ((1-δ)+δ·线性和)`，`scoreMemory` 透传 `shape`；δ=1/κ=0 逐位回退旧公式；默认 κ=0（门控存在时 rel 指数负贡献） | `scoreParts.test.ts`「产品语义」4 例（κ=0 可手算 / δ=0 元数据退出 / δ=0.10 差距压到 1/10 / 两套口径并存）+ 原有逐位用例改双口径 |
| 打分形状接线 | `agent.ts`：`scoreShape = manualMw ? LEGACY_SCORE_SHAPE : growthCfg.score_shape`（手动模式全幅保 A3，auto 门控），三处 `scoreMemory` 传入 | `recallModeWeights`（4 例全绿）、`recallLayers`（auto 裁剪用例按新口径改写） |
| 离线评估同源 | `evolution/recallEval.ts`：`rescoreRow`/`rankIds` 加 `shape`、`EvalInput.shape`；纯权重比较显式传 LEGACY | `recallEval.test.ts` 新增「默认形状 ≠ LEGACY」1 例，端到端用例显式 LEGACY |
| 配置继承 | `web/growth/coreGrowth.ts`：`score_shape` 列入 Omit 并 `?? ledger.score_shape`（保存任何块都不重置 δ/κ）；`regression.ts` 判重回归原样继承 | `coreGrowthPreserve.test.ts` 既有用例覆盖继承语义 |
| 文案（产品语义） | `FeedbackLoopPage` 新增「这些权重的作用：只做门控微调」；`GrowthPage` 采纳提示改「门控微调」 | 无（文案，随页渲染） |

> **门禁（2026-12-05 实跑）**：全量 `vitest run` 4939 例 / 6 红均为既有（AssistantPage、auditTrailHonesty×2、phase5E、phase5F、phase6Gate）；`tsc -p tsconfig.json` 与 `tsconfig.electron.json` 均 0 错；C 闸双变异红（`coef = lin` 忽略 δ → 5 红；`base = relevance` 忽略 κ → 2 红），还原后 64 例绿。

## 批次70（2026-12-05）：审计统计双读口（SQLite 优先 + jsonl 补历史）

> **已被批次72 撤销**：双读在当天就收成单读口（JSON 独有历史一次性回填进 SQLite）。本节保留为历史，
> 现行口径见批次72；`withSqlite` 参数与 `source.jsonl` 字段均已不存在，不要照本节写调用。

> 方案真源：`specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md` §十五。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 审计读取唯一入口 | `tools/audit-reader.mjs`：`resolveDataDirs()`（指针 `root`/`ledgerDir`，缺省 `<root>/data`）、`loadAuditRecords({ledgerDir,since,withSqlite})`；SQLite 先入 + jsonl 按 `request_id|action|ts` 补入去重 + `ts` 升序；`node:sqlite` 不可用/库缺失/无 audit 表 → 退回 jsonl 并给 warnings | `tools/__tests__/audit-reader.test.mjs` 8 例（并集去重 / write 重试行折叠 / SQLite 缺失告警 / since 双源 + 闭区间边界 / withSqlite=false / archive 补齐 / 目录解析 ×2） |
| 召回统计修复 | `tools/recall-stats.mjs`：删自带目录解析与 jsonl 解析，改 `loadAuditRecords`；`audit_source` 字段输出两源条数与去重数；覆盖率改读 SQLite `memories` 表、JSON 兜底；`--file` 只读单文件 | `npm run test:tools`（26 例） |
| 模式分布修复 | `tools/recall-mode-stats.mjs`：改双读口，行数从 jsonl-only 的 163 → 1,453 | 同上 |
| 离线评估 query 采样 | `tools/eval-semantic-offline.mjs`：审计 query 改双读口；语料仍 JSON（`embedding` 未入 SQLite） | 同上 |

> **门禁（2026-12-05 实跑）**：`oxlint tools/` 0 错；`npm run test:tools` 26 例全绿（新增 8）；三脚本实跑：
> `recall-stats` 全历史 1,686 次召回 / `--since 2026-12-05T00:00+08:00` 139 次；`recall-mode-stats` 1,453 条；
> 双读合并 77,462 条（jsonl 独有 64,628、重复丢弃 35,942）。
> C 闸双变异：去重失效（`if (false)`）→ 2 红；`since` 边界 `>=` 改 `>` → 1 红（首轮该变异曾全绿，即边界用例缺失；
> 补「ts 恰好等于边界仍计入」后转红），还原后 26 例绿。上述计数为实跑瞬间快照，今天仍在增长的记录会让复跑数字 +1 左右。

## 批次71（2026-12-05）：fold_card_check 的 bad-event 真因（import 即执行）+ 调用方诊断

> 结论先行：**37% 的 bad-event 不是宿主漏传事件，是测试 import 本文件时顺带跑了一次 main()**。
> 判定证据：`diag.argv0` = `vmThreads.js`（vitest worker）、`cwd` = 仓库、且这些时点 ±3s 内**没有**
> 兄弟钩子 `session_review` 的 `invoked` 记录（逐日核对：`sr.invoked` 恒等于 `fcc 总数 − bad 数`，
> 8 天 1:1 成立），即它们根本不是 Stop 事件。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 入口闸门 | `fold_card_check.mjs` 尾部：`IS_MAIN`（`realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))`），仅当为入口才 `main()`；被 import 时不再读 stdin、不再写审计 | `foldCardCheck.test.ts`「入口闸门：被 import 时 IS_MAIN=false」 |
| 调用方诊断 | `invokerDiag(raw, opts)`：`bytes / is_tty / argv0 / argv_rest / cwd / ppid / parent / env / ids`；`parentImage(ppid, run)` 用 `tasklist`（~150ms，仅异常路径）取父进程映像名，查不到留空不抛；`env` 只取 5 个指认宿主的键（全量 env 有 130+ 键会把审计行写到 4KB），`ids` 用显式映射取前 8 位（去前缀会让 `CODEBUDDY_SESSION_ID` 与 `CLAUDE_SESSION_ID` 撞名互相覆盖） | 真脚本 e2e「空 stdin 的审计必须带调用方诊断」+ 纯函数「只取少量 env、id 保留 8 位、父进程映像名解析」 |
| 审计出口 | `pass(tag, detail, extra)` 支持附加字段，`extra` 直接展开（`...(extra || {})` 会被 `unicorn/no-useless-fallback-in-spread` 判错） | 同上 |

> **门禁（2026-12-05 实跑）**：`foldCardCheck.test.ts` 35 例全绿；`npm run typecheck` 双 tsconfig 0 错；
> `oxlint src/electron/host-hooks/ ...test.ts` 0 warning 0 error；`code:index` 按提交态重建后 check 绿。
> C 闸变异 4 次全红：① bad-event 不带 `diag` → 1 红；② id 不截断 → 2 红；③ 入口闸门改成 `if (true)`
> → 测试跑完在生产审计里多出一行 `warn:bad-event`（510 B，实测后已把审计按原长度截回）；④ `IS_MAIN` 恒 true → 断言 1 红。
> 全量 `vitest run` 4956 例 / 3 红：`ProgramLogPanel`×2（并发 agent 正在改 `src/web/logs|Home` 文案，未提交）
> 与 `phase6Gate`「干净仓库」（工作区非空，提交后复跑）。

## 批次72（2026-12-05）：审计由双读口收成单读口 + 数据/钩子全部收口到 D 盘

> 结论先行：批次70 的双读（SQLite + jsonl 并集去重）当天就撤了。审计唯一读源 = `memories.sqlite.db`
> 的 `audit` 表；`audit.jsonl` 降级为历史归档，默认路径**不再读它**。

### 72.1 为什么撤双读

- 同一事实存在两处，判重 key（`request_id|action|ts`）是**推断值、不是库约束**，任何一处判重写错就静默丢数据；
- 三个脚本各自要理解「哪边是超集」= 三个独立犯错点；
- 双读还掩盖了一个事实：jsonl 自 12-05 10:30 起已被内核停写，双读只是靠「补历史」维持完整性外观。

### 72.2 一次性合并（可回滚）

| 步 | 结果 |
|---|---|
| 备份 | `VACUUM INTO` 快照 → `backups/audit-single-reader-2026-12-05T14-03-37-083Z/memories.sqlite.db`（18,774 行，与源逐数一致）+ `MANIFEST.json` |
| 回填 | jsonl 独有 64,628 条按 key 差集插入 `audit` 表（`BEGIN IMMEDIATE` 单事务）→ 18,774 → 83,402 行 |
| 校验 | 唯一 key **77,577**，与双读并集 77,577 逐条一致；`recall` 行 1,700。表内 5,825 条重复全为 `write` 重试，未删（删会改 `seq`），读取时按 key 折叠 |

### 72.3 代码落点

| 能力 | 落点 | 测试 |
|---|---|---|
| 单读口 | `loadAuditRecords({ledgerDir,since})` 只读 SQLite；返回 `source = {kind:'sqlite', sqlite:{path,rows,raw_rows,ok,error}}`，**结构上不存在 jsonl 字段** | `tools/__tests__/audit-reader.test.mjs` 9 例 |
| 不静默降级 | 库缺失 / `node:sqlite` 不可用 / 无 `audit` 表 → `records=[]` + warning 明说「不会退回读 jsonl」，不再偷偷换源 | ①SQLite 缺失不退回 jsonl ②无 audit 表不拿 jsonl 顶替 |
| 正确性守卫 | `jsonlGrowthWarning`：jsonl 的 mtime 晚于库内 `max(ts)`+60s → 告警「可能仍有旧进程在写，单读口会漏数」 | 「jsonl mtime 晚于最新记录 → 告警」 |
| 离线逃生口 | `loadJsonlRecords({file,since})` 只解析指定文件，与默认口径完全分离；`--file` 走它 | 同名用例 |

> **门禁（2026-12-05 实跑）**：`npm run test:tools` 27 例绿；`oxlint tools/` 0 warning 0 error；
> 实跑 `recall-stats` 全量 83,402 行 → 77,577 条 / recall 1,700 次、`--since 2026-12-05T00:00+08:00` 153 次；
> `recall-mode-stats` 1,467 条。
> **C 闸三变异全红**：① SQLite 缺失时偷偷退回 jsonl → 2 红；② `since` SQL 下推 `>=` 改 `>` → 1 红；
> ③ 表内去重失效 → 1 红；还原后 sha `a5b6dd14…` 与备份逐位一致。

### 72.4 数据与钩子收口到 D 盘

- 探明：`%APPDATA%\MultiAgent Memory` 只剩 `data-root.json`（205 B 指针）+ 5 个旧钩子 + Electron 缓存残留；
  该目录最后一次写入是 **11-22 22:08**，之后 13 天无变化 → 旧 userData 的死副本，非现役。
- 迁移：`recall-hard/`、`GPUPersistentCache/`、`GrShaderCache/`、`ShaderCache/`、`Local State` 整体移到
  `D:/MultiAgent Memory/_migrated-from-appdata-2026-12-05/`（附 `MANIFEST.json` 记来源/时间/理由），C 盘只剩指针。
- **唯一保留在 C 盘的是 `data-root.json`**：应用启动时还不知道数据根在 D 盘，靠这个 205 B 文件找过去。
  把它也移走 = 应用找不到数据（除非硬编码，那会废掉「数据根可迁移」的设计），故保留。
- 钩子：宿主 `settings.json` 的 4 条命令全部指向 `D:/MultiAgent Memory/recall-hard/*.mjs`，逐条 `stat` 存在（0 缺失）；
  `fold_card_check.mjs` 为 12-05 21:51 版（21,019 B）。

---

## 批次73：页面读数口径六项修正（2026-12-06）

### 73.1 改了什么

| # | 页面 | 改动 | 落点 |
|---|---|---|---|
| 1 | 检索页 | 「最近召回」表新增**客户端**列（取 `audit.detail.client`；旧行未记录 → 写「未记录」） | `src/web/retrieval/types.ts`(`RecentRecallRow.client`)、`coreEngine.ts`(`coreRecentRecalls`)、`RecentRecallsCard.tsx`、`retrieval.css`(栅格 5 列) |
| 2 | 反思页 | 历史读侧从「项目池作用域」改为「租户/用户边界」，member 不再被挡掉本机 P1 记录 | `src/electron/reflectIpc.ts`(`auditInAccountScope`)、`ReflectPage.tsx`(标签文案) |
| 3 | 反馈页 | 召回回显表只给「时间」写死 92px，其余 6 列由 `table-layout: fixed` 均分 | `src/web/feedback/FeedbackPage.tsx` |
| 4 | 监控页 | 总览 `grid-2` 由 `align-items:start` 改 `stretch` + 卡片纵向 flex + 页脚贴底 → 同行左右卡片等高 | `src/web/monitor/theme.css` |
| 5 | 反馈看板 | 「验收读数」补达标拆分与原因行（全板 N 项 / 达标 / 需关注 / 不可核算 + 0 显式反馈的直接后果） | `src/web/feedbackLoop/FeedbackLoopPage.tsx`、`src/web/shared/p7FeedbackBoard.css`(`.accept-note`) |
| 6 | 大模型配置页 | 默认向量模型改 `bge-m3`（1024 维），未知 key 回退也用默认模型 | `src/web/models/catalog.ts`(`DEFAULT_VECTOR_KEY`)、`logic.ts`(`vectorInfo`) |

### 73.2 反思页「全空」真因（实测）

- 账本全量 `reflect` 审计只有 **1 条**（2026-11-26，`project_id=P1`）。
- 旧 `history` 用 `projectInScope` 判定：`P1` 属 general 池，member 的 `scope_project_ids=['P-shared','P-<uid>']` → **fail-closed 全部过滤**，页面恒「暂无反思审计」；同一登录态的检索/反馈/记忆库页都直读账本，口径不一致。
- 现改为 `auditInAccountScope`（保留跨企业/跨用户隔离，只去掉与页面不符的项目池限制）。

### 73.3 三道闸门（2026-12-06 实跑）

- **A 影响面**：全量 `npx vitest run` → **389 文件 / 5018 例全绿**；`tsc --noEmit`（渲染层 + `tsconfig.electron.json`）双绿；`oxlint` 987 文件 0 error（9 warning 为既有）；`test:tools` 27 例绿；`code:index:check` 通过；`check:no-demo`、`check:test-noise` 通过。
- **B 效果**：新增/改写 5 条断言：客户端列渲染（有值 + 未记录）、反思历史按租户边界可见（member 见 P1、跨租户不可见）、回显表仅时间列写死宽度、默认向量模型 = bge-m3/1024、保存后重嵌入 1024 维。打包产物 `app.asar` 内 `ret-recent-client` / `fb-accept-note` / `.mon-page .grid-2` 三处标记各命中 1 次。
- **C 变异**：三处代码级变异全部红灯并原样还原后复绿——① 客户端列恒「未记录」→ 1 红；② `history` 恢复按 `P1/P-shared` 过滤 → 1 红；③ `DEFAULT_VECTOR_KEY` 改回 `st` → 2 红。

### 73.4 交付

关端（进程 0 + 8200~8204 无监听）→ `package`（`package.json` sha256 打包前后一致）→ 产物 `release/installer/`（setup.exe 642,720,346 B）→ `main.cjs` 与 `dist-electron/main.cjs` 逐字节一致 → 启端 `bootstrap:done` + 8200~8204 LISTENING → 页面 200。

---

## 批次74：客户端列补全 + 首页/监控间距对齐（2026-12-06）

### 74.1 改了什么

| # | 页面 | 改动 | 落点 |
|---|---|---|---|
| 1 | 首页（overview） | 「最近审计」去掉自带 `margin-top:10px`，间距只由 `.hm-page` 的 flex gap(10px) 决定（原为 10+10=20px，唯一一处双倍间距） | `src/web/overview/homePage.css` |
| 2 | 检索页「最近查询」 | 表内新增**客户端**列；`RecallHistoryRow.client` ← 审计 `detail.client`（旧行 → 未记录） | `src/web/retrieval/types.ts`、`coreEngine.ts`(`coreRecallHistory`)、`RetrievalPage.tsx`、`retrieval.css`(`.ret-client-cell`) |
| 3 | 监控页总览 | 两个 `.grid-2` 合并为一个 `.mon-cards` 栅格：两列等宽 + `grid-auto-rows:1fr` 每行等高 + 卡片纵向 flex、页脚贴底；「最近告警」补齐 `card-ft` | `src/web/monitor/MonitorPage.tsx`、`theme.css` |
| 4 | 写入页「最近写入」 | 新增**客户端**列；审计落 `detail.client`（本机页面写 `desktop`） | `src/core/memagent/types.ts`(`MemReq.client`)、`memories.ts`(`WriteInput.client` + 5 处写入审计)、`mcpHttp.ts`、`src/web/write/coreWrite.ts`、`types.ts`、`WriteReceiptCard.tsx` |
| 5 | 反思页「反思记录」 | 新增**客户端**列；`ReflectionServiceOptions.client` 落 `reflect` 审计 | `src/core/memagent/reflectionService.ts`、`mcpReflectTool.ts`、`mcpHttp.ts`、`src/electron/main.ts`(本机页面写 `desktop`)、`ReflectPage.tsx`、`reflectPage.css` |
| 附 | 共用 | 客户端显示口径唯一真源：去版本段 + `desktop/local-ui` → 「本机页面」+ 空值「未记录」 | `src/web/shared/clientName.ts`（`clientName` / `clientTitle`） |

### 74.2 客户端归因链路（后续排障先看这张表）

| 通道 | client 值来源 | 落审计位置 |
|---|---|---|
| HTTP MCP (8204) | `initialize.clientInfo` → 显式头 `X-Memagent-Client` → UA 兜底 | recall / write / reflect 全部 `detail.client` |
| TCP MCP (8202) | 无身份识别 → `undefined`（页面显示「未记录」，不补猜） | 同上（缺省不写该字段） |
| 本机页面 | `coreWrite` → `'desktop'`；`main.ts` reflect IPC → `'desktop'` | write / reflect |
| 反思内部召回 | 固定 `'reflect_memory'`（区别于宿主，说明这次召回是反思发起的） | recall |

### 74.3 三道闸门（2026-12-06 实跑）

- **A 影响面**：`npx vitest run` → **393 文件 / 5029 例全绿**；`tsc --noEmit`（渲染层 + `tsconfig.electron.json`）双绿；`oxlint` 831 文件 0 error（9 warning 既有）；`test:tools` 全过；`code:index --write` + `--check` 一致；`check:no-demo`、`check:test-noise` 通过。
- **B 效果**：新增 4 个用例文件 + 3 处断言加强：`clientName.test.ts`（去版本/本机页面/未记录）、`historyClient.test.tsx`（最近查询列 + 旧行未记录）、`overviewGrid.test.tsx`（单个 `.mon-cards` 装 4 卡 + CSS 栅格契约）、`homeSpacing.test.ts`（gap 唯一 + margin-top:0）、`mcpReflectTool`（reflect 审计带 client）、`WritePage`（本机写入落 `client:'desktop'` 且表内显示「本机页面」）。
- **C 变异**：四处代码级变异全部红灯，还原后复绿——① `home-recent-audit` 恢复 `margin-top:10px`；② `grid-auto-rows` 改 `auto`；③ `coreRecallHistory` 的 client 恒 `null`；④ 写入审计去掉 `client` 字段。
- **布局实测边界**：Electron 渲染进程无 preload 时页面是空账本态（无四卡 DOM），浏览器直连静态端口量不到真实卡片几何；本轮以「单栅格 + 等宽 + 行等高」的 CSS 与 DOM 契约用例为准，像素级确认留待用户目视。

### 74.4 交付

关端（4 进程终止 → 8200~8204 无监听）→ `package`（`package.json` sha256 前后一致）→ 产物 `release/installer/`（setup.exe 642,720,374 B，15:11）→ `main.cjs` 与 `dist-electron/main.cjs` 逐字节一致（`fa6f0337…`）→ `app.asar` 内 `mon-cards`/`home-recent-audit`/`reflect-client-cell`/`history-client`/`recent-client` 均命中 → 启端 `bootstrap:done` + 8200~8204 LISTENING + 五页 HTTP 200。

---

## 批次75：绑定 U1 + 三页布局修正 + F1 基线（2026-12-06）

### 75.1 改了什么

| # | 页面 | 改动 | 落点 |
|---|---|---|---|
| 1 | 个人记忆页 | 登录账号 `13838528400` → 内核账号 `u1` 显式绑定写入真源 `keys/personal-owner-bindings.json`（`{schema:'owner-bindings/1', bindings:[…]}`，0600）；重启后 `bootstrap:personal-owner-bindings = count 1 / kernel u1` | 数据根文件（不是代码） |
| 2 | 首页 | 左/右栏内相邻卡片清零 `margin-top`：需要处理 / 近 1 小时召回 / 记忆层级 与顶部「最近审计」间距统一为 10px（原 20px 是 `.card + .card{margin-top:10px}` 与 `.af-stack` gap 叠加） | `src/web/overview/homePage.css` |
| 3 | 监控页 | `.mon-cards > .card + .card{margin-top:0}`：栅格内第 2/3/4 张卡不再整体下移 10px，「需要关注」与「近 24 小时召回」顶边/底边齐平 | `src/web/monitor/theme.css` |
| 4 | 层级管理 · 规则页 | 层阈值与层规格同排等宽（`.rules-row` 覆盖基础 `.cols-2` 的 1.16fr/.84fr）；L0 安全改为整行独立卡（`.rules-l0`），内部 6 张小卡同排一行（`repeat(6,minmax(0,1fr))`） | `src/web/memory/MemoryLayeredPage.tsx`、`layeredPage.css` |
| 5 | 净化生长 · 自生长收益 | 「已评估未采纳」也展示真实基线 F1（`Δ 无基线` → `基线 F1 x.xxx` + 「未采纳」+ 原因人话 + 「已有 N 次真实评估」）；只有账本零回归才写无基线 | `src/web/growth/GrowthPage.tsx`、`GrowthPanels.tsx`（`DeltaPanel` 新增 `baseline`/`evalCount`） |

### 75.2 F1 基线缺失真因（实测）

- 账本 34 条回归相关审计：`weight_regression` **8 条**（全部 `kind=dedup_regression / status=not_adopted / reason=f1_gain_below_threshold`）、`insufficient_samples` 2 条、`weight_tuned`（adopted）**0 条**。
- 旧口径 `deltaMetric` 只认 `kind==='adopted'` → 有实测基线也不展示，页面一律「Δ 无基线」。
- 现在：未采纳分支保留 `before.f1`（实测测试集基线，样例为 1.000 已饱和 → 提升恒 0 < 0.02，故永不采纳），页面印「基线 F1 1.000 · 未采纳」，仍不带正负号、不标绿（不得把基线当改善量）。

### 75.3 三道闸门（2026-12-06 实跑）

- **A 影响面**：`npx vitest run` → **394 文件 / 5034 例全绿**；`oxlint`（overview/monitor/memory/growth）0 error（7 warning 既有）；`test:tools` fail 0；`code:index --write` + `--check` 一致（515 源文件）；`check:no-demo`、`check:test-noise` 通过。
  - **类型检查未全绿**：`tsc --noEmit` 仅 3 条错，全部落在**并发会话**正在写的 `src/core/memagent/sessionStore.ts`（未跟踪新文件，2 条 cast）与 `sessionCollector.ts`（1 条未用 import）；本轮 4 个改动文件 0 错。按「只处理本对话工作」不代改。
- **B 效果**：新增/加强 4 处断言 —— `homeSpacing`（左栏邻卡 margin=0）、`overviewGrid`（mon-cards 邻卡 margin=0）、`layeredRulesLayout`（DOM：`.rules-row` 装层阈值+层规格、`.rules-l0` 紧随其后且含 6 小卡；CSS：等宽 + 6 列）、`deltaPanel`（未采纳 → 基线 F1 + 未采纳，不出现 + 号）。绑定侧：`resolvePersonalOwner('13838528400','u1', file/env)` 两种来源均 `bound:true via binding`。
- **C 变异**：四处代码级变异全部红灯、还原后复绿 —— ① `homePage.css` margin 改回 10px；② `theme.css` margin 改回 10px；③ `.rules-row` 改回 `1.16fr .84fr`；④ `DeltaPanel.baselineF1` 恒 null。

### 75.4 交付

关端（4 进程 → 8200~8204 无监听）→ `package`（`package.json` sha256 前后一致）→ `release/installer` setup.exe 642,721,876 B（15:42）→ `app.asar.unpacked/dist-electron/main.cjs` 与 `dist-electron/main.cjs` 逐字节一致（`800031b8…`）→ asar 内 `rules-row` / `rules-l0` / `基线 F1` / `af-stack>.card+.card` / `mon-cards>.card+.card` 全部命中 → 启端 `bootstrap:done` + 8200~8204 LISTENING + 绑定 `count 1`（env 与文件同值）+ 8 个页面 HTTP 200（静态端口 63168）。
  - **并发会话提示**：打包时另一会话正在改 `src/core/memagent/sessionStore.ts`（15:43 仍在写），本轮产物包含其当时快照；其后续改动需他们自行重建。

## 76. 批次76 · 版式对齐与审计客户端口径（2026-12-06 下午）

| # | 页面 | 改动 | 文件 |
|---|---|---|---|
| 1 | 首页 | 左栏卡片间距一律相同：`.ov-module` 两栏 `align-items:stretch` 拉到同底边，`.home-main` 用 `justify-content:space-between` 等分剩余高度 —— 记忆层级卡下方那块 ~60px 整栏空白带消失（宽度本已等同 216→911，真问题是竖向剩余高度） | `src/web/overview/homePage.css` |
| 2 | 监控 · 全部指标 | 22 项从「竖排表格行」改为**每个指标一张小卡片、一行 5 张**（`repeat(5,minmax(0,1fr))`）；卡面=状态点+指标短名+当前值+阈值口径+状态徽标，点击卡片就地展开依据（`hidden` 隐藏不删 DOM，整页文本/aria 与旧版一致） | `src/web/monitor/MetricGrid.tsx`、`theme.css` |
| 3 | 生命周期 · 衰减规则 | 「温度分布」与「口径」同排、等宽、等高：本页衰减面板覆盖共享 `.cols-2` → `repeat(2,minmax(0,1fr))` + `align-items:stretch`，两卡纵向 flex、`.pipe-foot` 贴底 | `src/web/lifecycle/lifecyclePage.css` |
| 4 | 净化生长 · 自生长 F1 | 未采纳的回归也印 **真实 Δ**（`Δ +0.020` / `Δ 0.000`），徽标仍「未采纳」、颜色中性；只有基线无 after 时才退回「基线 F1 x.xxx」并注明 Δ 不可核算 | `src/web/growth/GrowthPage.tsx`、`GrowthPanels.tsx` |
| 5 | 写入页 · 客户端列 | 采集器写入（`detail.source_agent=collector:xxx`）没有 client 时按**同一行** source_agent 显示「采集器 · xxx」；有 client 永远以 client 为准 | `src/web/shared/clientName.ts`、`src/web/write/{types,coreWrite,WriteReceiptCard}.ts(x)` |

### 76.1 真因记录（这两条最容易再犯）

- **媒体查询按「内容区宽度」算，不是窗口宽度**：应用内容区约 1000px 时，共享 `@media(max-width:1100px)` 会把 `.cols-2` 压成 `1fr` → 生命周期两卡竖排（截图正是竖排）。所谓「排一行」不是加 `display:flex` 就行，必须**提高选择器优先级**覆盖媒体查询里的 `1fr`，并给 ≤860px 留单列回退。同理，监控指标卡断点不能在 1180/980 折成 4/3 列，否则用户永远看不到「一行 5 张」。
- **首页空白带的真因是「两栏高度不等」，不是宽度**：`.ov-module` 用 `align-items:start` 时，左栏（4 卡）比右栏矮 54px，剩余空间露出页面底色 `#F3F5F8`，看起来像一块空白卡。修法是两栏 stretch + 左栏等分剩余，间距仍由 gap(10px) 与 space-between 两处决定。

### 76.2 审计 client 覆盖率（当下实测，86637 行）

| action | 行数 | 带 client |
|---|---|---|
| recall | 1787 | **1763（98.7%）** |
| mode_dispatch | 1554 | **1538（99.0%）** |
| write | 55846 | 2（0.004%）—— 5.5 万行几乎全是采集器写入，只带 `source_agent` |
| graft / mcp_call / memory_op / mcp_timing | 8231 / 3002 / 9042 / 1007 | 0 |
| 其余（agent_probe / log_view / security_change…） | — | 0 |

结论：只有 recall / mode_dispatch 两条链路真的写 client；页面「客户端」列看到的空值来自 ① 采集器写入没有调用方身份 ② memory_op/mcp_call 等路径未落 client ③ 修复前的历史行不可能回填。

## 77. 批次77 · 左栏间距修正 / 分组即栏 / 三路径落 client（2026-12-06 傍晚）

| # | 页面/链路 | 改动 | 文件 |
|---|---|---|---|
| 1 | 首页 | 撤销批次76 的 `space-between`（它把剩余高度摊进左栏间距，左右不等距）；左栏间距只由 `gap:10px` 决定，与右栏一致；两栏同底边仍由 `.ov-module{align-items:stretch}` 保证 | `src/web/overview/homePage.css` |
| 2 | 监控 · 全部指标 | **分组即栏**：每个分组占一栏（栏头=组名+口径+数量），栏内卡片向下堆叠（flex column, gap 6px）；栏与栏按卡片数**降序**（5→4→3→2→1，同数按设计稿分组顺序稳定排序）；栏容器 `repeat(auto-fill,minmax(180px,1fr))` 自适应（~1000px 内容区 5 栏），≤560px 降 2 栏 | `src/web/monitor/MetricGrid.tsx`、`theme.css` |
| 3 | 审计 client 归因 | ① `mcp_call`：client 落 `detail.client`（记录级 agent 是首调合规口径，两者并存不混用）；② `graft`：`detail.client = input.client`；③ `memory_op`：`coreMemoryOp` ctx 增 `client`，三条审计（locked 拒绝 / delete 墓碑 / 常规）都落；MCP `manage_memory` 透传已解析 client，端壳（记忆/生命周期/检索页）传 `'desktop'`；缺省不写字段（系统维护 / TCP 无身份不伪造归因） | `src/core/memagent/{memories,agent,types,mcpHttp,mcpManageTools,agentUsage,mcpGcTools}.ts`、`src/web/{memory,lifecycle,retrieval}/core*.ts` |

### 77.1 判据
- agentUsage / gc_report 的「verdict 不可按 Agent 拆分」口径注释已同步：memory_op 自 2026-12-06 起新行才带 client，历史行与系统维护行没有，聚合仍按项目级。
- 锁死用例：`homeSpacing.test.ts`（禁 space-between + 两栏 gap 一致）、`MonitorPage.test`（分组栏降序）、`metricsHonesty`（栏容器契约 + 禁旧网格残留）、`memop.test`（client 三分支）、`merge.test`（graft client）、`mcpManageTools.test`（opts.client）、`mcpHttp.test`（mcp_call detail.client）。

## 78. 批次78 · 登录假死根修 / 反馈明细卡片 / 净化生长列宽与压字 / 首页末卡撑满（2026-12-06 晚）

| # | 页面/链路 | 改动 | 文件 |
|---|---|---|---|
| 1 | 净化生长 · 调度策略 | 调度表列宽重分配：下次到期 14%→10.5%（×3/4）、宿主 11%→22%（×2），差额从最近运行（27→19.5）与时刻让出，六列合计 100%；窄屏回退保留 | `src/web/shared/p7Growth.css` |
| 2 | 净化生长 · 五维判重 | 压字根修：`.dim` 标签列 64px→128px（容下「LLM 裁决（llm_judge）」），标签溢出加省略号兜底，条形图不再被压 | `src/web/shared/p7Growth.css` |
| 3 | 登录假死 | 真因（actions.log 实测）：登录请求本身 54–59ms，但登录后多块面板同时全量拉 `queryAudit({})`（≈180ms/次全表 JSON.parse 8.6 万行）+ `listMemories({})`（≈280ms）+ `system:usage`（最长 3.5s，被前面的扫描阻塞放大），主进程事件循环被连续同步扫描占住 ≈10s → 全窗假死。根修 = SqliteStorage 两条进程内缓存：审计全表缓存（键 = count+max_seq，审计只追加、账本一动即失效）；全库记忆缓存（键 = PRAGMA data_version，本连接写走 patchListCache 局部打补丁，外部写自动失效），同屏 burst 只付一次全表成本。⚠ 两个坑：`data_version` 只对**其他连接**的写生效（本连接写必须 patch）；listCacheProject 对「带 project 但带 layer/decay」返回 null，全库分支必须用「无任何过滤条件」判断，否则吞掉过滤条件 | `src/core/memagent/sqliteStorage.ts` |
| 4 | 反馈看板 · 指标明细 | 表格行 → 卡片网格一行 5 张（≤820→3 列、≤560→2 列）；卡面 = 指标名+状态徽标+当前值+目标+质量；点卡片就地展开口径与数据源；旧 `.mt-head/.mt-row/.mt-item` 选择器连同 900/760px 断点里的重排规则一并删除 | `src/web/feedbackLoop/FeedbackLoopPage.tsx`、`src/web/shared/p7FeedbackBoard.css` |
| 5 | 首页 | 左栏末卡（记忆层级）`flex:1 1 auto` 撑满剩余高度：两栏同底边，最近审计距记忆层级 = 10px（= 卡间距），第三种方案（前两轮 space-between / flex-start 均被否） | `src/web/overview/homePage.css` |
| 6 | 监控 | 分组降序加固：乱序自造数据直接渲染 MetricGrid，锁「列序 = 卡片数降序、同数按设计稿组序」（发现并修正测试期望错误：同数 1 时 Agent 使用(7d) 先于 安全） | `src/web/monitor/__tests__/metricOrder.test.tsx` |

### 78.1 打包坑（第二次遇到）
- png→ico 自动转换偶发静默缺失：makensis 报 `.icon-ico/icon.ico can't open file`（本目录根本没生成）。重跑 package 即恢复——遇到这个错误先重试一次再排查。

## 79. 批次79 · 首页末卡回归 / 指标回表格 / 卡顿与卡死根修（2026-12-06 夜）

| # | 页面/链路 | 改动 | 文件 |
|---|---|---|---|
| 1 | 首页 | 撤销批次78 的「末卡（记忆层级）flex 撑满」（用户否：文字卡被拉高、留白进卡内）。剩余高度改由**图谱卡**承担（`flex:1 1 auto` + SVG `height:100%`、`max-height:none`）——图表本身可伸缩；记忆层级回到自然高度，两栏仍同底边，「记忆层级 → 最近审计」= gap 10px | `src/web/overview/homePage.css` |
| 2 | 监控 · 全部指标 | 用户「分组排序不对，改回表格状态」→ 整套「分组即栏」撤掉，回到设计稿表格（分组标题 + 每指标一行，`groupMetrics` 固定组序，不按条数排序）；`MetricGrid.tsx`/`theme.css` 恢复旧版，删除 `metricOrder`/`overviewGrid` 两个栏布局用例，`metricsHonesty` 改成「栏容器与卡片样式不得残留」的反向契约 | `src/web/monitor/{MetricGrid.tsx,theme.css}`、`__tests__/*` |
| 3 | 渲染层读口 | 卡顿根修①：两个存储桥（顶层 preload / iframe 宿主桥）统一 `StorageReadCache` —— 同 filter 并发只发一次、结果缓存 1.2s、本实例写后立即失效；同一窗口/iframe 内共享实例（多 agent 共用一份缓存） | `src/desktop/ipcStorage.ts`、`src/core/memagent/storage.ts` |
| 4 | mirror 上抛 | 卡顿根修②（实测 4.4h 内 POST /api/mirror/audit 2344 次、几乎全 401，每次失败还写一行日志 + 派发事件触发重渲染）：无会话不上抛；401/403 熔断 60s；同「来源+动作」失败日志 60s 只记一次；`resetMirrorFailures` 一并复位熔断 | `src/web/mirrorClient.ts` |
| 5 | 主进程账本缓存 | 卡顿根修③：`queryAudit({})` 全表缓存由「键一变就整表重扫」改为**增量续读**（只补 `seq > 已缓存末号`；行数对不上才回退全扫） | `src/core/memagent/sqliteStorage.ts` |
| 6 | 网页端接入卡 | 轮询由「空闲也 2s」改为「任务中 2s / 空闲 12s」，页面不可见整拍跳过（原来每次读目录 + 两路 IPC） | `src/web/webonboard/WebchatAutoCard.tsx` |

### 79.1 判据（当下实测，不是估计）
- 账本规模：`audit` 87,902 行 / 35.0MB，`memories` 8,865 行 / 50.3MB（`node:sqlite` 直读）。
- 单次跨进程代价：`structuredClone` 审计全量 ≈401ms、记忆全量 ≈119ms；全表读+parse ≈282ms。
- actions.log 通道延迟（4.4h 采样）：`llm:billing` p50 1336ms/p90 20.5s、`storage:queryAudit` p90 2.2s/p99 15.3s，且所有 `host:` 通道 p99 齐刷刷 ≈15s —— 说明是**渲染侧长任务**（不是主进程慢）：主进程侧同通道 `ipc:` ms 多为 0–300ms。
- 锁死用例：`ipcStorage.test`（并发合流/短 TTL/写后失效）、`sqliteStorage.test`（增量续读不漏行/不重复）、`mirrorHonesty.test` ⑲⑳（无会话不上抛 / 401 熔断）、`MonitorPage.test`（表格行 22 张 + 固定组序）、`metricsHonesty`（禁栏布局残留）。

## 80. 批次80 · 首页「MCP 开关状态未知」真因：桥往返被渲染层长任务挤掉（2026-12-06 夜）

| # | 位置 | 改动 | 文件 |
|---|---|---|---|
| 1 | 宿主桥 | 探测 3 秒（12×250ms 重发）到期后**不再立刻判死**，再静默等 3 秒（共 6 秒）才报「宿主桥不可达」；静默期收到 ack 仍能转长等待并拿结果 | `src/desktop/hostBridge.ts` |
| 2 | MCP 面板读数 | 桥超时单独标 `transient`（「本机界面忙，这次没读到」），不与「配置缺失」混为一谈 | `src/web/shell/overview.ts` |
| 3 | 首页落盘 | 新增 `applyMcpPanel`：读到过真值时一次超时**不抹状态**（miss<3 保留旧值）；首次失败标 transient、**不弹红条**；连续 2 次才降级「未知」 | `src/web/overview/OverviewPage.tsx` |
| 4 | 「重读」 | 只重取 `mcp:clients` 这一路（不再整页 `loadOverview` 搬 35MB 账本），失败留可见回执 | 同上 + `McpSwitchAlert.tsx`（新增 `note`） |
| 5 | 文案 | unknown：`本机客户端配置这次没读到（读取超时，不是配置缺失）…`；脚注说明「12 秒自动复核 / 重读只取这一路」 | `src/web/shared/mcpSwitch.ts` |

### 80.1 判据（actions.log 实测，非估计）
- `mcp:clients` 共 3563 次：失败 137（**全部是 `宿主桥不可达`**，耗时 3005–3015ms 恰好撞 3 秒窗口），且**全部落在 18:00 之后**（此前 05–09 时 0 失败）。
- 同一通道失败的那一刻，主进程侧 `ipc:mcp:clients` 仍 39–45ms 成功 → **请求没到主进程，卡在渲染进程事件循环**。
- 成功调用的延迟分位：`mcp:clients|bridge` p50 **38ms** / p90 **7624ms** / p99 **34.2s** / max 53.1s；`system:usage|bridge` p50 208ms / p99 24.6s；连顶层 `native` 通道（`collector:status`）p90 都有 5.1s → **整条渲染线程被长任务占住**，不是桥不通。
- `storage:queryAudit|bridge` p50 **1333ms**（全量账本跨进程搬一次），是长任务的主要来源（批次79 只做了同 filter 合流 + 1.2s TTL，未做投影）。
- 钉住它的用例：`hostBridge.test`（第 4 秒回包仍成功 / 7 秒才判死）、`mcpTransient.test`（一次不弹红条、两次才弹、重读只走一路）。

## 81. 批次81 · 账本瘦身：列表页只读投影 / 主进程聚合 / 首页与监控定稿（2026-12-06 夜）

| # | 位置 | 改动 | 文件 |
|---|---|---|---|
| 1 | 投影与聚合内核（新） | `ledgerView.ts`：① `projectAuditRow(s)` 列表投影——只整字段丢**实测零读取**的黑洞块（`dedup_eval` 4.03MB/12,495 行、`layer_decisions` 2.36MB/15,398 行），其余 detail 字段一个不少，超长串截断并标 `…（已截断）`、超长数组/对象标「另有 n 项/个字段」，**JSON 载荷整段保留**（截断会让 `JSON.parse` 失败）；② `projectMemoryRow(s)` / `projectMemoryRowLean(s)` 记忆投影——丢 embedding / L0 密文 / L6 / 分层正文，正文截 120/60，内部参数与生长配置行保全文；③ `digestAuditRows(rows,{since,dayStart,topN})` 单遍聚合 | `src/core/memagent/ledgerView.ts`（新） |
| 2 | 三条新通道 | `storage:queryAuditLite`（同 filter / 同租户可见性 / 同 sanitize 后再投影）、`storage:auditDigest`（先按会话过滤再聚合）、`storage:listMemoriesLean`（过滤后精简投影）；全部同一道会话闸门 + `recordAdminRead` 留痕 | `src/core/memagent/{types,storage}.ts`、`src/desktop/{hostBridge,ipcStorage}.ts`、`src/electron/{ipcChannels,preload,storageIpc,main}.ts`、`src/web/httpStorage.ts` |
| 3 | 首页 | 账本读取重构：`queryAuditDigest` + 24h 窗口 `queryAuditLite` + 冲突最近 50 条 `queryAuditLite` + `listMemoriesLean` 四路并行；`buildGains` / `deriveRecallTop3` 改吃 digest（不再扫全行）；后端无新读口时逐项回退原 `queryAudit` / `listMemories`，语义不变 | `src/web/Home/coreHome.ts`、`src/web/AgentOnboard/coreOnboard.ts`（新增 `RecallAggregate`） |
| 4 | 统计/日志/模型/生长/反馈/接入 | 列表与统计页统一 `storage.queryAuditLite ? … : storage.queryAudit(…)` 回退写法；反馈页召回次数走投影（**必须 bind**，裸取方法会丢 `this` → 内存后端内部 `this.queryAudit` 报错 → 下拉整页为空） | `src/web/{feedbackLoop/metrics,growth/useGrowthReal,AgentOnboard/ledger,models/coreModels,logs/coreLogs,feedback/coreFeedback,monitor/useMonitorReal}.ts` |
| 5 | 首页布局 | ① 撤销批次79 的「图谱卡吸收高度差」：`.ov-graph-card` 回 `flex:0 0 auto`、SVG 不再放开 `max-height`；② 「最近审计」整宽卡移入**左栏末位**（紧跟记忆层级，间距交给 `gap:10px`，宽度 100%） | `src/web/overview/{OverviewPage.tsx,homePage.css}` |
| 6 | 监控 · 全部指标 | 按用户定稿改**卡片栅格**：一行 5 张（≤820→3 列、≤560→2 列），卡面 = 状态点 + 指标名 + 状态徽标 → 当前值 → 阈值 → 依据（依据恒在 DOM，CSS 控显隐）；旧 `.metric-row/.metric-head/.mname/.mval` 整套选择器连断点重排一并删除 | `src/web/monitor/{MetricGrid.tsx,theme.css}`、`src/web/shared/connPage.css` |

### 81.1 判据（当下实测，不是估计）
- 账本规模（`node:sqlite` 直读，2026-12-06 20:40）：`audit` 88,952 行 / detail JSON 合计 **35.32MB**；`memories` 8,965 行。
- detail 字节分布（前 5）：`dedup_eval` 4.03MB、`layer_decisions` 2.36MB、`mem_id` 1.44MB、`hash` 1.34MB、`session_id` 0.60MB —— 前两个是**唯一**的成块黑洞，渲染层零读取；其余都是几十字节的零散字段。
- 投影实测收益：审计 35.32MB → **28.46MB（−19.4%）**；记忆精简投影 53.1MB → **3.18MB（−94%）**；首页 24h 窗口审计仅 **2.18MB**（全量的 6%）。
- 为什么**不用白名单**：首版按「渲染层读到的字段」手抄白名单，漏掉接入台账走的 `str(d.enterprise_id/team_id)`、`detail.config` 等间接读取 → 租户过滤全空，`a29Ledger` 3 例、`coreReal` 4 例当场变红。教训写进文件头：投影的价值是省字节，不是省字段。
- 第二个坑：截断把 `entry.payload`（JSON 串）截断 → 生长页 `JSON.parse` 失败 → 权重建议卡整块消失（`growthLoop` A 例红）。现在结构化串按 64KB 上限整段保留，普通长文本照旧截断。
- 全量门禁：`vitest` 405 文件 / 5107 例全绿；两套 `tsc` 零错；`oxlint` 0 error（9 条既有 warning）；`test:tools` 29/29；`check:no-demo`、`check:test-noise` 通过。
- 钉住它的用例：`ledgerView.test`（黑洞字段丢弃 / 其余字段一个不少 / 截断标注 / JSON 保留 / 配置行保全文 / digest 与全量口径一致 / `lastSyncTs` 排除 `implemented:false` 占位行）、`storageIpc.test`（三通道无会话必拒 / 投影不改行集合与可见性 / 全量通道仍是原文 / digest 只算可见行）、`homeSpacing.test`（图谱卡不许拉高 / 最近审计并入左栏且 margin-top:0 / 禁 `calc(100% - var(--rail-w))`）。

### 81.2 用户返工（2026-12-06 21:27）：监控改回表格 + 回显重复输出根治

| # | 事项 | 做法 | 位置 |
|---|---|---|---|
| 1 | 监控「全部指标」改回表格 | 卡片方案被判不对，整组还原到批次80 的表格版（`.metric-head` / `.metric-row` / `.mname/.mval/.mthr/.mstate`），连带恢复 `metricOrder.test`、`overviewGrid.test` 两个被删用例与 `e2e/monitor.spec.ts` 的 `.metric-row` 选择器；`useMonitorReal.ts` 的 `queryAuditLite` 切换属于账本瘦身，保留 | `src/web/monitor/*`、`src/web/shared/connPage.css`、`e2e/monitor.spec.ts` |
| 2 | 卡片后重复输出（第十六次复发） | 真因＝**下发指令自相矛盾**：`recallEchoNote` 与 `mcpSchema` 的 recall_memory 描述都写「show_widget 必须是本轮最后一个工具调用，其后不得再输出任何文字」，而 agent loop 在工具返回后必然再要一条 assistant 消息 → 模型只能把正文写在卡前、再在卡后被逼重写一遍（审计实测卡前 3053 字 / 卡后 3051 字）。两处指令改为「正文一次写完 → 出卡 → 卡后只给空内容、严禁重写」+ 兜底「先出卡（卡前零正文）→ 正文一次写完」 | `src/core/memagent/mcpHttp.ts#recallEchoNote`、`src/core/memagent/mcpSchema.ts` |
| 3 | 钉住它 | `mcpHttp.test` 正向锁 `出卡顺序 / 必须再要一条 assistant 消息 / 只给空内容 / 严禁重写正文 / 先出卡（卡前零正文）`，反向锁 `not.toContain('必须是本轮最后一个工具调用')`、`not.toContain('其后不得再输出任何文字')`、`not.toContain('回答绝对末尾')`；变异验证：两处指令任一退回旧口径 → 用例立刻变红 | `src/core/memagent/__tests__/mcpHttp.test.ts` |

- 判据补充：`fold_card_check.mjs` 2026-12-05 起按**重复**判、不按位置判（`classifyCardPlacement`：`card-tail-empty` / `card-first` / `card-first-with-preamble` 合规，`duplicated` / `confirm-tail` 违规）；审计落 `logs/fold-card-check-audit.jsonl`。它是只读审计，不能撤回已渲染文字，所以约束力必须在生成侧——这次改的就是生成侧指令。
- 全量门禁（返工后）：`vitest` 407 文件 / 5117 例全绿；双 `tsc` 零错；`oxlint` 0 error（9 warning）；`test:tools` 29/29；`check:no-demo`、`check:test-noise` 通过。

### 81.3 用户第二轮返工（2026-12-06 21:45）：监控再退一版 + 后台常驻圆点选择按钮 + 回显三方对齐

| # | 事项 | 做法 | 位置 |
|---|---|---|---|
| 1 | 监控「全部指标」再往前一版 | 退回 `84def0c`（批次73 之前的**表格版**）：`.metric-table` + `.metric-head` + `.metric-row`（`.mname / .mval / .mthr / .mstate / .arrow / .metric-detail`）逐行排列，分组仍是 `.metric-group` 竖向分节；卡片栅格（`.metric-col / .metric-cards / .metric-card`）停用。`theme.css` 只回迁 4 条表格覆盖（`.metric-table .metric-head / .metric-group / .metric-row .mval / .metric-row .metric-detail`），**其余 `.mon-cards` 四卡栅格样式必须留在 HEAD**（整文件回退会让 `overviewGrid.test` 立刻红）。删掉只服务于栅格的 `metricOrder.test.tsx` | `src/web/monitor/{MetricGrid.tsx,theme.css}`、`src/web/monitor/__tests__/{MonitorPage,metricsHonesty}.test.tsx`、`e2e/monitor.spec.ts` |
| 2 | 全局参数 → 系统 → 后台常驻 | 控件从「连体分段按钮」改成**带圆点的选择按钮**：`rh-pick-radio` 修饰类 + `.rh-dot`，两个独立圆角按钮，选中＝实心圆点 + accent 描边；语义从 `aria-pressed`（开关）改成 `role=radio` + `aria-checked`（单选组）。交互逻辑一字未改（点一次即落库 + 回读真值 + 无常驻则自启禁用） | `src/web/params/{AppShellCard.tsx,recallHard.css}` |
| 3 | 回显三方对齐（核实，非新改） | ① `mcpHttp.ts#recallEchoNote` / ② `mcpSchema.ts` 的 recall_memory 描述里「必须是本轮最后一个工具调用 / 其后不得再输出任何文字 / 回答绝对末尾」三句均已消失，替换为「正文一次写完 → 出卡 → 卡后只给空内容」+ 兜底「先出卡（卡前零正文）」；③ 用户级 + 项目 MEMORY.md 的旧措辞「卡后零文字」同步改写。判据：`mcpHttp.test` 正向 5 锁 + 反向 3 锁 | 见 81.2 |
| 4 | 复盘补漏钩子（卡先出的连带 bug） | `readLastAssistantText` 原实现只往**卡前**找正文；卡先出形态下卡前为空 → 取到空串 → 每条都误判「缺复盘」并注入补漏。改成「先找卡前实质正文（兼容卡在末尾），为空再取卡后正文」。实机验证：无复盘 → patch，有复盘 → PASS | `src/electron/host-hooks/session_review_patch.mjs`（部署副本 `recall-hard/session_review_patch.mjs` 同步改） |

- 门禁：`vitest` 406 文件 / 5116 例全绿；双 `tsc` 零错；`oxlint` 0 error（9 warning）；`test:tools` 29/29；`check:no-demo`、`check:test-noise` 通过；索引已重建。

### 81.4 用户第三轮（2026-12-06 22:00）：导航改名移位 + 两处版式 + 临时文件清理

| # | 事项 | 做法 | 位置 |
|---|---|---|---|
| 1 | 「会话交接」改名「项目共享」并移入记忆管理组、排在反馈看板上面 | NAV 中 sessions 项从工作台组（反思之后）移到记忆管理组 `growth` 与 `feedback-loop` 之间，label 改「项目共享」；`PAGES.sessions.label` 改「项目共享页」；页面 `<h1>` 同步改；接入页采集覆盖卡的跳转按钮改「打开项目共享 →」。文件名/路由/IPC 一律不动（sessions.html 只换显示名） | `src/web/shell/views.ts`、`src/web/sessions/SessionsPage.tsx`、`src/web/AgentOnboard/SessionCoverageCard.tsx`、`src/web/shell/__tests__/views.test.ts` |
| 2 | 大模型配置「网关状态 / 配置状态」等宽等高、水平对齐 | 根因＝全局 `.card + .card{margin-top:10px}` 在 ≤1100px 的两列栅格里把第二张卡（配置状态）压低 10px。修法：`.model-rail{align-items:stretch}` + `.model-rail > .card{margin-top:0;min-width:0;height:100%}`（两列本来就是 1fr 等宽） | `src/web/shared/connPage.css`（≤1100 媒体查询块） |
| 3 | 账号与安全「审计链」小卡片一排放 5 个 | HTML 本来就是 5 项（签名链/已签名/未签名旧段/最近写入/算法），CSS 栅格却是 repeat(4) → 「算法」被挤到第二行。改 repeat(5)；窄屏 2 列/单列降级保留 | `src/web/security/securityWorkspace.css` |
| 4 | 清理工作区历史临时文件 | 删除根目录 59 个 `.tmp-*`（56 文件 + 3 目录：runtime 抓屏/会话审计/安装器探测脚本），复核 REMAIN=0 | 仓库根目录 |

- 钉住它的用例：`src/web/shared/__tests__/batch82Layout.test.ts` 三例（页面标题同步、`.model-rail > .card` 对齐规则、审计链 repeat(5)）；C 闸三处变异（审计链退 4 列 / 对齐规则删除 / 导航退旧名）全部 RED 后还原（md5 一致）。
- 门禁：`vitest` 407 文件 / 5119 例全绿（首轮 1 例 SessionsPage 并发抖动、单跑与复跑均过）；双 `tsc` 零错；`oxlint` 0 error（9 既有 warning）；`test:tools`、`check:no-demo`、`check:test-noise` 通过；索引已重建。

## 批次83（2026-12-08）：OPT-5 建议 TTL + 采纳预估 + 回溯试算

> 方案真源：`specs/优化方案_净化生长反思_六项批次_2026-12-08.md` §5。不自动采纳（`evolution.mode` 仍默认 suggest）。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 建议 TTL 配置 | `shared/growthConfig.ts`：`EvolutionConfig.suggestion_ttl_days`（1–90，默认 14）；旧账本缺键取 14，不整块回退 | `shared/__tests__/growthConfig.test.ts`「合法自定义原样保留」补字段 |
| TTL 派生与预估纯函数 | `evolution/recallPreview.ts`：`suggestionExpiry`（`[ts, ts+ttl]` 闭区间、非法 ttl 取 14 不用 0 冒充）、`previewRecallWeights`（账本 `recall.detail.mems_detail` 同批候选换权重重排，复用 `recallEval.rankIds/ndcgAtK`；labels=0 只报 `rank_churn` 不冒充 NDCG；样本不足 `insufficient` 全 null；`beijingDay` UTC+08:00 归日） | `recallPreview.test.ts` 9 例（手算 fixture 容差 1e-9 / 边界 / 窗口钳制 1–90 / skipped_unparsable 不回填） |
| 编排接线 | `mcpGrowthTools.ts`：`status` 建议带 `expires_at/expired/ttl_days/days_left`；`adopt` 过期默认拒绝（`suggestion_expired` + `growth_op event='adopt_rejected'` 审计），管理员 `force:true` 越过期门（护栏/冷却仍生效，审计 `forced:true`）；新增 `action='preview'`（管理员专属、配置只读、写一条 `growth_op preview` 审计）；`window_days` 1–90 越界拒绝 | `mcpGrowthTools.test.ts` 新增 7 例（AC-OPT5-1/2/3/4/5/6/7）；`evolution/loop.ts` `LoopOptions.forced` 透传进 adopted 审计 |
| 页面过期态 | `web/growth/GrowthPanels.tsx` `RecallWeightCard`：建议行加「有效期 N 天（剩余 N 天/已过期）」；过期按钮变「需强制采纳」→ 二次确认才落库（与 MCP force 同口径）；`EvolutionSettingsCard` 新增「建议有效期(天)」输入（1–90）+ 提示文案；`GrowthPage` 传 `ttl_days` | `recallWeightCard.test.tsx` 3 例 + `evolutionSettingsCard.test.tsx` 补 1 例 |

> 门禁：`verify:fast`（typecheck/oxlint/test:tools/索引新鲜度/覆盖率）通过；`test:gate` 全量；C 闸变异 M-OPT5-1（过期判断极性 `expires_at > now`）→ 6 例红，还原后 33 例绿。遗留：`lifecycleIpc`/`ReflectPage` 各 1 例红属工作树里 REQ-015/S3 未提交工作的既有失败，与本批文件零交集。

## 批次84（2026-12-08）：OPT-6 审计索引 + 看板窗口化查询

> 方案真源：`specs/优化方案_净化生长反思_六项批次_2026-12-08.md` §6。只加索引 + 下推窗口，不改审计表结构、不改 `audit.jsonl` 文件通道、不改任何指标定义。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 两个审计索引 | `core/memagent/sqliteStorage.ts` DDL：`idx_audit_action_ts ON audit (action, ts DESC)`（若干 action + 时间窗）、`idx_audit_ts ON audit (ts DESC)`（全量按时间倒序）；均 `IF NOT EXISTS` 同步 DDL，旧库启动自动补；`idx_audit_query` 保留给按 `request_id` 取明细 | `sqliteStorage.test.ts` AC-OPT6-1（旧库升级自动补 + 幂等）、AC-OPT6-2（`EXPLAIN QUERY PLAN` 走 `idx_audit_action_ts` / `idx_audit_ts`，`ORDER BY ts DESC` 无 `TEMP B-TREE`）、AC-OPT6-3（`since/until` 闭区间边界与内存过滤逐条等价） |
| 窗口下推 | `web/feedbackLoop/metrics.ts`：导出 `FEEDBACK_WINDOW_DAYS = 30`（与生长窗口同源）；`buildFeedbackLoopSnapshot` 缺省窗口改 30；`collectFeedbackLoopSnapshot` 把 `since = now − 30 天` 下推到 `queryAuditLite`，不再全表拉取后内存过滤（内存过滤保留为兜底，两侧同 since） | `metrics.test.ts` AC-OPT6-4（查询 since / 返回 windowDays / 页面常量三处同源）、AC-OPT6-3（下推结果与全量+内存过滤逐条相等，含 `ts == since` 边界）、AC-OPT6-6（30 天 0 条 → `empty=true`、指标不可核算不补 0） |
| 页面文案 | `web/feedbackLoop/FeedbackLoopPage.tsx`：「近 N 天」全部取 `snap.windowDays ?? FEEDBACK_WINDOW_DAYS`；口径弹层写「与生长窗口同源」 | 同上常量断言，页面不再出现 `?? 7` |

> 门禁：`verify:fast` 全绿（436 文件 / 5501 例；lines 83.69%）；`test:gate` 4 分片全过。C 闸变异：M-OPT6-3（`idx_audit_action_ts` 左列改 `request_id`）→ AC-OPT6-2 红；M-OPT6-2（`ts >= ?` 改 `ts > ?`）→ AC-OPT6-3 边界红；均原样还原后转绿。
> AC-OPT6-5 实测（真实账本 `memories.sqlite.db` 副本，97,836 行审计、窗口内 80,359 行，5 次中位数）：全量拉取+内存过滤 214.7ms → 窗口下推 87.9ms（**下降 59.1%**，结果一致=true，计划 `SEARCH audit USING INDEX idx_audit_ts (ts>?)`）。测量脚本为一次性临时物，未入库。

### 批次84 补记（同日）：OPT-4 页面层接线

> 比对方案时发现 OPT-4 核心/IPC 已就绪但页面未接线，补齐后与方案 §4 完全一致。

| 能力 | 代码落点 | 测试 |
|---|---|---|
| 存为反思草稿 | `web/reflect/ReflectPage.tsx` `RunDetailModal`：类型下拉（insight/decision/pitfall/note）+「存为草稿」，`persistReflectDraft({run_id, kind, project_id?})`；非管理员、非成功运行禁用并在 hint 写明原因；服务端拒绝（如 `E_WRITEBACK_OFF`）原样展示不冒充成功；成功显示草稿号/版本/证据数与单源多源 | `ReflectPage.test.tsx`「OPT-4 反思库页面」5 例（禁用/成功/拒绝/检索/空态） |
| 反思库检索 | 同文件 `LibraryView`：记录页第三签「反思库」，项目 + 关键词 +「含草稿」，调 `searchReflections({project_id, query, limit:20, include_drafts})`；行内草稿/弱证据标签、证据数徽标（≥2 绿 / 1 黄）、命中词、截断省略号、扫描/命中/展示三计数 | 同上；断言默认 `include_drafts:false`、空关键词不检索、零命中如实写扫描与命中数 |

### 批次68（2026-12-07）：UI 收敛（接入页/安全页/命令框/日志采集器端）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 接入页取消优先级徽标与「MCP 入口卡」 | `web/AgentOnboard/views.tsx`（AgentCard 去 badge、去 mcp-moved 卡）、`AgentOnboardPage.tsx` | `components.test.tsx`（徽标/入口卡零 DOM）、`AgentOnboardPage.test.tsx` |
| 安全页取消快捷入口、左右列等高 | `web/security/SecurityPage.tsx`（去 sec-shortcuts/jumpToTab/MAINT 主），`securityWorkspace.css`（右列单卡拉伸） | `SecurityPage.test.tsx`、`batch82Layout.test.ts`「等高」 |
| 标题栏命令框 420px → 210px | `web/shell/theme.css` `.cmd-entry` | `ribbonLayout.test.ts`（C 闸变异：改回 420px → 1 例红） |
| 日志页新增「采集器」端 | `web/logs/coreLogs.ts`（`sourceForm` 由 `detail.source` 兜底）、`types.ts`、`Home/programLogLabels.ts` | `coreLogs.test.ts`（真有 source 才归采集器，不猜） |

### 批次75（2026-12-11）：登录后整页卡死 = O(n²) 冲突启发式算死主线程

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 冲突启发式按条预计算极性/词面 + Jaccard 上界剪枝 + 无分配交集 + 提前放弃 + 全局 token 预算（`CONFLICT_DETECT_TOKEN_BUDGET`） | `core/memagent/conflict.ts` `detectConflicts` | `conflict.test.ts`「大账本最坏形状（同组 5000 条跨极性、无命中）不阻塞主线程」（C 闸变异：还原旧内层 → 8704ms 见红） |
| 首页监听跨 iframe 会话同步事件（同文档 `setItem` 不触发 `StorageEvent`） | `web/overview/OverviewPage.tsx` `reload` effect（`mam:session-changed`） | 由壳层登录后的真实重读覆盖 |

复盘与排查手法（CDP `Debugger.pause` 抓卡死栈）见 `specs/reports/SESSION-REVIEW-2026-12-11-login-freeze.md`。



### 批次85（2026-12-11）：展示层共享与功能权限分层（规格稿）

> 口径：数据展示层成员与管理员共享同一份全量，功能层写/管权限分角色，私人池与租户边界不破。仅规格，未实现。

| 条目 | 位置 |
|---|---|
| 展示层读口径设计（含逐读口改法、AC、影响面） | `specs/需求规格书_展示层共享与功能权限分层.md` |
| 待新增：展示层专用可见性尺 `displayVisibleToSession` | `src/shared/memoryOwnership.ts`（实现阶段） |
| 现状归属过滤真源（本轮现查定位） | `src/shared/memoryOwnership.ts:71,81,152`；`src/core/memagent/mcpAuth.ts:100-108,122-146`；`src/electron/reflectIpc.ts:122,136,157-164,339`；`src/electron/storageIpc.ts:85,94,116,135,143,152`；`src/home/server.ts:1061-1071`；`src/core/memagent/sessionStore.ts:807-876` |

---

### 批次86（2026-12-12）：MCP「实测 ✗ 401」双重误报修复（取值 + UI 门控）

> 起因：deepseek harness 面板报「MCP 未连通 / 实测 ✗ 401」，管理员无「补齐令牌」按钮，一键适配提示「无需改动」。两个独立缺陷：探测取错令牌 + 门控忽略实测。

| 改动 | 代码落点 | 测试 |
|---|---|---|
| YAML 按块取令牌（修误报 401） | `src/electron/mcpClients.ts` `extractStoredBearer`：先定位 `- id: memagent(-mcp)?` 块、块内取 Bearer，找不到块才退回全文；与 `probeYamlConfig` 同口径 | `src/electron/__tests__/mcpClients.test.ts`（旧码红灯 `expected 'oc-ferry-api-key-0001' to be 'memagent-current-token-0002'`，改后 57 项全过；对照实测 401→200/26 工具） |
| 实测失败纳入可修复判定 | `src/web/AgentOnboard/McpClientsPanel.tsx` 新增 `liveFailed(row)=row.live?.ok===false`，接入 `canWire`/`guideFor`/`primaryAction`/按钮文案样式标题/写入回执共 8 处 | `src/web/AgentOnboard/__tests__/McpClientsPanel.test.tsx`（2 项红灯：按钮 disabled、一键适配文案；改后 34 项全过） |

> 门禁：`verify:fast` EXIT=0（455 文件 / 5674 用例；Lines 84.19%），typecheck/lint/索引重建通过。完整复盘（含误判路径、运行时证据、AI 侧未验证项）见 `specs/reports/SESSION-REVIEW-2026-12-12-mcp-401-false-alarm.md`。边界：YAML 插件式配置不改 stdio 免令牌形态（「免令牌不适用」徽标），令牌轮换仍需重写该块。

---

### 批次87（2026-12-12）：工作台页签懒挂载（渲染进程内存治理）

> 起因：用户反馈「内存持续占用很高」。实测 6 个进程合计约 5.1GB 工作集：单个渲染进程 2.3–2.6GB、主进程 1.85–2.4GB。渲染侧真因是壳层把打开过的每个页签都常驻一个同源 iframe（只有 `.active` 控制显隐、切走不销毁），一天开十几个页面后不封顶。

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 页签 iframe 保活上限 `MAX_MOUNTED_TABS = 3`：`mountedIds` 按最近使用维护，只挂当前与最近 N 个；其余页签保留标签、卸载文档（切回重新加载） | `src/web/shell/Workspace.tsx`（常量 + `mountedIds` state + 同步 effect + 渲染 `mounted && <iframe>` + `data-tab-id`） | `src/web/shell/__tests__/workspace.test.tsx`「页签懒挂载：iframe 常驻数封顶…」（开 5 页签断言 iframe=3、首页/检索被卸载、切回检索重新挂载） |
| 刷新文案与真实行为对齐（未挂载页签不在“整页重挂”范围） | `Workspace.tsx` `runShellAction('refresh')` 文案 | 同上文件「壳层全域右键」用例同步断言新文案 |
| 页签右键新增「钉住此标签 / 取消钉住」：`OpenTab.pinned` 的页面永久保留 iframe（不参与 3 个上限淘汰），取消钉住立即重新参与；页签上显示钉图标 | `Workspace.tsx`（`OpenTab.pinned` + `togglePin` + 挂载 effect 合并 pinned + `openTabContext` 菜单 + `.vtab.pinned`）、`Icons.tsx`/`views.ts`（`pin` 图标）、`theme.css` | `workspace.test.tsx`「钉住页签：钉住后切走也不卸载，取消钉住立即回到淘汰范围」 |
| 顶栏「member · 成员」文字本身可点开登录/会话弹窗（此前只有左侧头像可点，文字有 title 却无 handler，用户点文字无反应） | `Workspace.tsx` 头像旁 `.tb-role`（role=button + Enter/Space + cursor）、`theme.css` | `workspace.test.tsx`「顶栏『member · 成员』文字本身也是登录入口」 |
| 登录弹窗回传加 `reason`（check/login/logout）：只有真正登录成功才关弹窗+重挂 iframe；打开弹窗时的 /api/me 复核不再触发“弹窗一闪即关 + 整页刷新” | `ShellLoginDialog.tsx`、`Workspace.tsx` `onLoginSession` | `workspace.test.tsx`「已登录时点『成员』只展示会话弹窗，不再关弹窗+整页重挂」 |
| 读缓存过期条目真正删除（TTL 1.2s 到点即从 Map 移除）：`listMemories`/`listMemoriesLean`/`queryAudit` 的几十 MB 全量副本不再永久挂在渲染进程（每个 iframe 一份），直接压登录态首页的常驻内存 | `desktop/ipcStorage.ts` `StorageReadCache.read` | `desktop/__tests__/ipcStorage.test.ts`「TTL 到期后缓存条目必须被真正删除」 |

> 门禁：`npm run verify:fast` EXIT=0；C 闸把 `MAX_MOUNTED_TABS` 由 3 改 99 → 新用例见红（`expected 5 to be 99`）→ 还原后 73 项全绿。边界：切回已卸载页签是**整页重新加载**（页内筛选/滚动/未提交输入会丢），页面内长任务在切走时被中断；常量暂未做成参数页开关；内存收益需按 §0.2 重启打包后实机量测。

---

### 批次88（2026-12-12）：首页数据装载下沉主进程（记忆侧聚合 + 审计明细聚合）

> 起因：批次87 之后登录态首页仍会 `listMemoriesLean({})` 拉全量 9,209 行到渲染层算四卡/图谱/层级/最近入库；`loadAuditPanels` 也仍 `queryAudit({})` 拉全本 88k 行只为 3 个数字 + 8 行明细。目标与批次81 的 AuditDigest 同一思路：全量口径一个不少，跨进程只下发数字与最多 120 个图谱节点。

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 新增内核纯函数 `buildHomeDigest`：一次算好四卡 / 异常 / 活跃记忆 Top3 / 待办 / 图谱 / L0–L6 刻度 / 效果四卡 / 最近召回与最近入库 / 待回传计数 / 最近同步时间 | `src/core/memagent/homeDigest.ts`（`buildHomeDigest` + `deriveKernelAnomalies` + `finalizeAnomalies` + `deriveTodos` + `deriveRecentMemories` + `deriveRecentRecalls` + `selectAuditDetailWindow` + `startOfToday` + `emptyHomeDigest`） | 新增 `src/web/Home/__tests__/coreHome.test.ts`「快路径与回退路径数字逐项一致」；`src/core/memagent/__tests__/ledgerView.test.ts` 今日明细 / recent 用例 |
| 存储层新增可选 `queryHomeDigest`：主进程一次读全量账本、按会话可见性过滤后算聚合；渲染层只收结果 | `core/memagent/types.ts`、`storage.ts`（HostBridge + InMemory）、`desktop/ipcStorage.ts`、`electron/{ipcChannels,preload,storageIpc,main}.ts`、`desktop/hostBridge.ts`（`storage:homeDigest`） | `electron/__tests__/storageIpc.test.ts`「homeDigest：只统计会话可见的记忆与审计，无会话一律拒绝」 |
| `getHomeFeed` 优先走 `queryHomeDigest`；后端无该能力（纯浏览器 HTTP / 老测试替身）回退「读账本 + 同一份内核纯函数」，口径不分叉。异常仍合并 mirror 兜底后 error 置顶去重取 8 条；`sync` 仍在渲染层组装（`wired:false` 诚实标注） | `src/web/Home/coreHome.ts` | `coreHome.test.ts`「有 queryHomeDigest 时只走一次聚合：不再拉全量记忆 / 全量审计」「聚合失败 → storageError 明示真实原因，mirror 兜底仍生效」 |
| `AuditDigest` 扩展当日明细：`today.write/filtered/recall/graft/sampledSaved/sampledInjected/recallPayloadSeries` + `recent`（`recentLimit>0` 才下发，投影截断正文） | `core/memagent/ledgerView.ts`（`AuditDigestOpts` / `AuditDigestToday` / `digestAuditRows`） | `ledgerView.test.ts`「今日明细口径」「recentLimit>0 才下发最近 N 行」 |
| 首页三面板改用 digest：最近审计 / 今日概览 / TOKEN 节省率不再读全本审计；后端未提供聚合时本地 `digestAuditRows` 兜底（同一份纯函数） | `src/web/shell/overview.ts` `loadAuditPanels` | `src/web/overview/__tests__/*`（10 + 2 + 10 + 11 项）+ `overviewAuditMemo.test.ts` |
| 纯函数模块下沉内核（避免主进程引入浏览器依赖）：`layerGraph.ts`、`savedPct.ts`、`computeOnboardGains`/`emptyOnboardGains`/`RecallAggregate` | `core/memagent/{layerGraph,savedPct,onboardGains}.ts`；web 侧只留 import 更新 | 原有 `layerGraph.test.ts` / `coreReal.test.ts` / `components.test.tsx` 全绿 |

> 门禁：`verify:fast` EXIT=0（455 文件 / 5,685 用例，Lines 84.32%）；C 闸两处变异各自见红（① `buildHomeDigest` 去掉内部配置行过滤 → 首页“内部配置不参与读数”用例红；② 快路径临时改走回退 → “只走一次聚合”“失败明示”用例红），还原后复绿。边界：纯浏览器 HTTP 后端没有 `queryHomeDigest`，仍走回退读全量；`AuditDigest.recent` 是列表投影（detail 长串带截断标注），异常下发上限 50 后由渲染层再收口 8 条；`recallPayloadSeries` 保持旧口径 `[...payloads].reverse().slice(-12)`，本轮不纠正历史顺序。

---

### 批次89（2026-12-12）：冲突裁决 merge 质量门误杀 + 拒绝路径无审计

| 改动 | 代码落点 | 测试 |
|---|---|---|
| merge 从「拼接后整段过门」改为「old/new 各自过门」，用 `gate.content` 拼 L1；拒绝 reason 带 side + 门码 | `src/core/memagent/conflict.ts` `coreResolveConflict` merge 分支；`QUALITY_GATE_VERSION` 5→6（准入语义变更） | `src/core/memagent/__tests__/conflict.test.ts`「逐条过门：两条合法需求正文各自可过、拼接会被误判 → 合并成功」 |
| 质量门拒绝非 dry_run 写 `memory_op`（blocked=quality_gate + codes）；dry_run 仍零写入 | 同上 | 同文件「质量门拦截…且留可查审计」断言审计 request_id/fields；「dry_run=true + merge 质量门拦截 → 零审计」 |
| `ConflictResolveResult` 增 `quality_gate_codes?: string[]` | `src/core/memagent/types.ts` | 类型全量 `npm run typecheck` 通过 |

> 门禁：`npm test` 455 文件 / 5687 用例全绿；typecheck/lint/索引 check/validate/generate check 通过。C 闸：把逐条判定变异回拼接判定 → 2 用例红灯，cp 还原后 28/28 绿。完整复盘见 `specs/reports/SESSION-REVIEW-2026-12-12-conflict-merge-gate.md`。边界：质量门 v6 只影响新写入，存量 v5 不自动改写；UI 暂不展示门码明细。

---

### 批次90（2026-12-12）：新装 Agent 卸载项探测修复 + 方案 A（strict 召回门禁写入接入链路）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 卸载项注册表 PSDrive 改为 `HKLM:/HKCU:` 带冒号；三段查询并成一个 PowerShell 数组一次 `ConvertTo-Json`，不再 `split('null')`（JSON 字段里的 null 会把整段切碎） | `src/electron/agentDetect.ts`（`UNINSTALL_KEYS` / `parseUninstallOutput` / `probeUninstall`） | `src/electron/__tests__/agentDetect.test.ts`（3 例） |
| 一键接入三头统一真源：Authorization + `X-Memagent-Client` + `x-memagent-recall-gate: strict`；JSON/TOML/YAML/片段四条写入路径共用 | `src/agentOnboard/mcpClients.ts`（`mcpHeaderPairs` / `probe*Config.hasStrictGate` / `mergeMcpYamlConfig` / `upsertYamlHeader`） | `src/agentOnboard/__tests__/mcpClients.test.ts`（59 例） |
| stdio 桥接脚本固定声明 strict 门禁头，并记住 initialize 回包的 `Mcp-Session-Id`，消息改串行处理（服务端只认可靠会话） | `src/electron/mcpBridgeScript.ts`（`MCP_BRIDGE_SCRIPT`） | `src/electron/__tests__/mcpBridgeScript.test.ts`（7 例，真跑子进程） |
| 老 HTTP 配置虽 `wired` 但缺门禁头时不再跳过一键写入；已 stdio 配置不会被自动适配降级回 HTTP 抄令牌 | `src/web/AgentOnboard/autoDiscovery.ts`（`McpClientRow.hasStrictGate` / `autoWireMcpForAgents`）、`src/electron/mcpClients.ts`（`McpClientStatus.hasStrictGate` / `wireMcpRow`） | `autoDiscovery.test.ts`（新增迁移例）、`src/electron/__tests__/mcpClients.test.ts`（迁移 + stdio 不降级） |
| 写入端门禁头常量与服务端判据同源 | `src/core/memagent/__tests__/recallGateStrict.test.ts` | 新增常量等值断言 |
| **二次修复（用户实机截图：没装的 iFlow/Qwen/Gemini 冒出「已安装」）**：卸载项匹配只认「专属词」，agent 名里的通用词（code/cli/app/client…）进黑名单，短 ASCII 词要求词边界（防 ClickOnce/Client/ZCode 命中 cli/code） | `src/electron/agentDetect.ts`（`GENERIC_AGENT_WORDS` / `uninstallKeywords` / `uninstallHit` / `matchUninstallRows`） | `agentDetect.test.ts` 新增 3 例（词表不带通用词 / 词边界 / 实机 410 行样本只认装过的） |
| **二次修复**：写配置不再代劳 `mkdir` —— 客户端目录不存在即判未安装并如实拒绝，杜绝「假阳性 → 自动写入 → 凭空造出 ~/.gemini、~/.qwen → 下次配置探测自证已安装」的自强化链 | `src/electron/mcpClients.ts`（`writeConfigAtomically` 目录前置校验） | `mcpClients.test.ts` 新增「目录不存在 → 拒绝且不建目录」 |
| **二次修复**：注册表多键查询拆成「每键一条 PowerShell + `@(...) | ConvertTo-Json`」，避免多键合一时内层引号被再解析导致 `$rows` 恒空 | 同上 `probeUninstall` | `agentDetect.test.ts`（键前缀 + 解析 + 匹配三组） |

> 门禁（二次修复后重跑）：`verify:fast` EXIT=0（456 文件全绿，Lines 84.38%），`validate_project.py`、`generate.py --check` 全过。实测：修复前 `detectLocalAgents()` 11 条命中（含 iFlow CLI / Qwen Code / Gemini CLI 三条假阳性，来源分别是 `vs_SQLClickOnceBootstrapper`、`Microsoft Visual Studio Code`、`Workflow Manager Client`）；修复后 8 条，正好是本机真装的 8 个（deepseek harness / Claude Code / Codex / WorkBuddy / Qoder CN / Trae Code CN / Zcode / SCNet 计算服务），`probes.uninstall=410 个（已扫描，命中 6 个）`。C 闸变异：去掉 `GENERIC_AGENT_WORDS` 过滤 → 反向用例 2 例红，`cp` 还原后 6/6 绿。完整复盘见 `specs/reports/SESSION-REVIEW-2026-12-12-agent-false-positive.md`。

> 门禁：`verify:fast` EXIT=0（456 文件 / 5,698 用例，Lines 84.35%），`build:electron`、`validate_project.py`（0 失败 / 280 既有警告）、`generate.py --check` 全过。实测：修复前 `probes.uninstall=注册表卸载项 0 个（已扫描）` 且整路失败；修复后 `410 个（已扫描）`。**该批「410 个真命中」的验证只证了「扫得到」，没证「匹配准」——三条假阳性由二次修复兜住**。C 闸三处变异均见红并 cp 还原复绿：① `parseUninstallOutput` 恒返回 `[]` → 2 例红；② `mcpHeaderPairs` 去掉门禁头 → 4 例红；③ 桥接脚本不发会话头 → 1 例红。完整复盘见 `specs/reports/SESSION-REVIEW-2026-12-12-agent-discovery-strict-gate.md`。边界：门禁按“每客户端配置声明头”生效，老 HTTP 配置需一次管理员一键接入补齐；stdio 由桥接脚本固定带，无需改配置；未开启全局开关时老客户端（不带头）仍按旧行为。

---

### 批次91（2026-12-12）：L0→L1 质量门新增模型判定 + 脱敏补缺口

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 模型判定层：严格 JSON 提示词、宽容解析（围栏/半结构化）、30 分钟进程内缓存、超时即 fail-open、敏感类目随判 | `src/core/memagent/modelGate.ts` | `src/core/memagent/__tests__/modelGate.test.ts`（12 例） |
| 质量门 async 封装：规则门先跑（命中不花钱）→ 模型判语义；`model_meaningless` 码；结果体带 `model{used,mode,verdict,confidence,would_block,degraded_reason}` | `src/core/memagent/qualityGate.ts`（`checkL0ToL1QualityWithModel` / `DEFAULT_MODEL_GATE` / `QUALITY_GATE_VERSION` 6→7） | `src/core/memagent/__tests__/qualityGateModel.test.ts`（8 例） |
| 写入链路接入：内核写（`coreWrite`）/ 渲染层写（`agent.write`）/ MCP 8202+8204 / webhook / 采集守护 / 采集扫描 / 跨 Agent 共享 / 手动编辑 / 按 L0 重建执行 | `memories.ts`、`agent.ts`、`mcp.ts`、`mcpHttp.ts`、`coreMemoryOps.ts`、`rebuild.ts`、`main.ts` | 全量 `verify:fast` 458 文件 / 5,724 例 |
| 脱敏补缺口：PEM 私钥块、环境变量式密钥（排在键值规则前，避免把变量名切碎）、中文口令（密码是/口令：）、裸长 base64 密钥 | `src/core/memagent/layerRules.ts` `sanitizeL1` | `src/core/memagent/__tests__/refine.test.ts`「批次91」2 例 |
| 配置真源：`%APPDATA%/MultiAgent Memory/quality-gate.json`（off/observe/block + 门槛/超时/上限/敏感开关），缺失=默认 block+0.7 | `src/shared/qualityGateConfig.ts`、`src/electron/main.ts`（`readQualityGateConfig` / `gateRuntime`，mtime 缓存） | 类型门禁 + 主进程装配 |
| 界面：安全页「拦截记录」新增「模型判定无实际意义」中文名（沿用既有表格，未新增任何卡片/字段） | `src/web/security/L0FilteredCard.tsx` `FILTER_CODE_ZH` | `npm run typecheck` |

> 门禁：`verify:fast` EXIT=0（458 文件 / 5,724 用例，Lines 84.37%）；`validate_project.py` 0 失败 / 282 既有警告；`generate.py --check` 同步。
> C 闸：把 `cfg.mode === 'block'` 变异成 `'observe'` → 2 例红灯（拦截用例、observe 用例），`cp` 还原后 8/8 绿。
> 实机：Agnes `agnes-2.5-flash` 三例判定符合预期（状态汇报 drop 0.95 / 踩坑 keep 0.9 / 连接串口令 sensitive=true）；智谱 `glm-4.7-flash` 当轮 429，属上游限流不是代码问题。
> 脱敏审计（现库现查）：9,229 行 L1–L6 + 14,055 条 L0 信封，12 类敏感模式真实命中 0 条（5 处原始命中经逐条查证全为误报：VS Code state 键 `3805866975303481_…`、Python 装饰器 `@mcp.tool(`、脱敏测试样例订单号 `202610301234567890`）。
> 2026-12-12 收口（用户拍板）：**不做 N 天观察期、不加观察期界面**，判无意义即拦；`review_days` 字段与 `model_blocked_count`、`l0-filtered-model-hint` 提示块已全部移除，原文仍密文留 L0 可随时「查看 / 重判」。
> 完整复盘见 `specs/reports/SESSION-REVIEW-2026-12-12-quality-gate-model.md`。

---

### 批次92（2026-12-12）：Agent 品牌表补全 + 注册表 PowerShell/reg.exe 双扫 + 采集覆盖与接入卡片一一对应

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 品牌表从 13 条扩到 **46 条**市场主流品牌（新增 CodeBuddy CN / Hermes Agent CN Desktop / 千问 / 豆包 / MarsCode / 腾讯 ima / 通义灵码 / 文心快码 / Kimi / CodeGeeX / MiniMax / 元宝 / iFlyCode / Windsurf / Copilot / Cline / Roo / Kilo / Continue / Aider / OpenHands / OpenCode / Droid / Goose / Zed / Augment / Tabnine / Cody / Junie / Kiro / Warp / Replit / Devin） | `src/desktop/hostScan.ts` `AGENT_FINGERPRINTS` | `src/desktop/__tests__/hostScan.test.ts`（条数下限 + 必含品牌 + 不重名 + 每条都有专属词） |
| **反证词** `denyPatterns`：文本命中即判「不是本品牌」（腾讯 ima 目录叫 `ima.copilot`，会命中 Copilot 的 `copilot`） | `hostScan.ts` `AgentFingerprint.denyPatterns` + `agentDetect.ts#deniedBy` | `agentDetect.test.ts`（千问/豆包样例 + VS Code 不认） |
| 中文品牌词最短 2 字即有效（`千问`/`豆包`），ASCII 仍需 ≥3；厂商名（腾讯/讯飞/jetbrains/factory/github…）进黑名单 | `agentDetect.ts#minKeywordLen` / `GENERIC_AGENT_WORDS` | `agentDetect.test.ts`「厂商名不进关键词」4 例 |
| **注册表双扫**：PowerShell（JSON）+ `reg.exe /s`（文本解析）各自独立采集、按「显示名+安装位置」去重合并；任一路被策略/杀软拦掉仍有一路；中文控制台先 `chcp 65001` 防乱码 | `agentDetect.ts#probeUninstall` / `parseRegQueryOutput` / `sameUninstallRow` | `agentDetect.test.ts`「reg.exe 输出解析」3 例 |
| **全量安装痕迹两路新增**：⑥ 开始菜单全量 `.lnk` 名匹配、⑦ 各安装根一级目录匹配（C/D/E/F 盘 `Program Files`、`Programs`、`AppData\Local`…，不写死盘符） | `agentDetect.ts#probeStartMenuAll` / `probeInstallDirs` / `installRoots` / `matchNamesToAgents` | `agentDetect.test.ts`「开始菜单/安装目录名称匹配」2 例（含 Word/SOLIDWORKS/TortoiseSVN/腾讯会议/讯飞输入法 一律不命中） |
| 去掉 `probeApps` 里按「exe 名前缀」匹配开始菜单的旧分支（把 `GitHub, Inc` 文件夹认成 Copilot） | `agentDetect.ts#probeApps` | 同上 |
| 采集覆盖卡与接入卡片**一一对应**：只列本页有接入卡片的 Agent，名称归一后比对（`deepseek-harness` ↔ `deepseek harness`） | `src/web/AgentOnboard/SessionCoverageCard.tsx#matchesCardName` + `AgentOnboardPage.tsx` 传 `agentNames` | `SessionCoverageCard.test.tsx` 2 例（Qwen Code/iFlow CLI 不展示；别名算同一张卡） |

> 门禁：`verify:fast` EXIT=0（**459 文件**全绿，Lines 84.34%）；`npm run typecheck` EXIT=0。
> C 闸：① `minKeywordLen` 变异成恒返 3 → 中文品牌用例红灯；② 采集覆盖过滤条件变异成 `false` → 一一对应用例红灯；合计 4 例红，`cp` 还原后 32/32 绿。
> 实机（本机现查）：品牌表 13→46 后，检测数 **11→14**，新增 **CodeBuddy CN / Hermes Agent CN Desktop / 千问 / 豆包 / 腾讯 ima / GitHub Copilot**（`~/.copilot` 真存在），`probes.uninstall` = `卸载项 410 个（PowerShell 410 + reg.exe 0，去重后合计；命中 10 个）`——本会话沙箱封 `reg.exe`，故 reg 路 0，桌面端不受此限。
> 完整复盘见 `specs/reports/SESSION-REVIEW-2026-12-12-agent-brand-dualscan.md`。

### 批次93（2026-12-12）：安装证据强度分级 —— 修「没装也显示已装」

| 改动 | 代码落点 | 测试 |
|---|---|---|
| **软证据不得单独成卡**：`config`（home 配置目录 / 会话日志存在）只代表「用过」，不再算已装；只有 cli / app / startmenu / uninstall 四类硬证据进清单，同一 agent 取最强 | `agentDetect.ts#HARD_EVIDENCE` / `mergeInstallEvidence` | `agentDetect.test.ts`「安装证据强度」2 例（`~/.copilot` 独证 → 空；软+硬 → 取硬；cli 强于 app） |
| **目录名像 ≠ 装着**：安装目录里的程序必须真的存在（递归 3 层找 `.exe`，排除 uninstall/updater/setup/crashpad） | `agentDetect.ts#dirHasExecutable` / `probeInstallDirs` | 「空目录/只有 Cache → false」「只有 uninstall.exe/updater.exe → false」「Application/<版本>/app.exe → true」 |
| **垃圾目录不进安装目录候选**：`*-updater`（Electron 自动更新缓存）、`*Extension`（IDE 扩展缓存）、`*Installer`、`*Cache` | `agentDetect.ts#JUNK_DIR` | 同上（`@deepseek-aidsh-desktop-updater`、`CodeBuddyExtension` 案例） |
| **安装位置扩到各盘 `Programs/`**：`Program Files` 与 `Programs` 前缀按 C/D/E/F/G 展开；补 D:/Programs 下的 DeepSeek Harness / Qoder CN / Trae CN / Hermes / scnet-client | `agentDetect.ts#expandInstallDir` + `APP_PROBES` | 实机探针（证据指向真实 exe 而非 updater/缓存） |

> 门禁：`verify:fast` EXIT=0（459 文件 / 5741 例全绿，Lines 84.33%）；`npm run typecheck` EXIT=0；`code:index:check` 通过（580 源/224 文档）。
> C 闸：① `dirHasExecutable` 变异成恒 `true` → 2 例红；② `HARD_EVIDENCE` 变异成含 `config` → 1 例红；`cp` 还原后 16/16 绿。
> 实机（本机现查）：检测 **14→12**，剔除 GitHub Copilot（仅 `~/.copilot` 日志）与 CodeBuddy CN（仅 `CodeBuddyExtension` 缓存）；`probes.installdirs` 记录「23 个同名目录无程序已排除」。
> 完整复盘见 `specs/reports/SESSION-REVIEW-2026-12-12-agent-evidence-strength.md`。

### 批次94（2026-12-12）：聊天类桌面端移出 Agent 接入 + 无安装证据卡片自动删除

| 改动 | 代码落点 | 测试 |
|---|---|---|
| **腾讯 ima / 豆包 / 千问 / 腾讯元宝 / Kimi 不再算 Agent**：从 Agent 指纹表移除，改由「网页端接入 → APP」页签如实展示本机安装状态与对应网页版入口 | `src/shared/desktopAppClients.ts`（新，唯一真源）、`src/desktop/hostScan.ts` | `hostScan.test.ts`「聊天桌面端不得进指纹表」 |
| Agent 发现/已装清单按名字过滤聊天类应用，扫描到也不建卡 | `src/web/AgentOnboard/autoDiscovery.ts` | `autoDiscovery.test.ts`「腾讯 ima / 豆包不算 Agent」 |
| 历史卡片不再复活：本地恢复、账本回放都跳过聊天类应用 | `cards.ts#restoreCards`、`ledger.ts#mergeLedgerIntoCards` | `a29Ledger.test.ts`「历史 auto_bind 不能补卡」 |
| **无安装证据卡片直接自动删除**（Cursor 类）：挂载后单跑一次安装证据扫描，硬/软证据都没有的「已接入」卡片连同后端卡、持久化名单、内存态一起删，并写 `unbound(auto_prune)` 审计 | `AgentOnboardPage.tsx#onAutoPrune` + `undetectedCards.ts#findAutoPruneCards` | `undetectedCards.test.ts` 4 例（Cursor 删 / 聊天端删 / 软证据保留 / 手动卡不删） |
| 软证据不误伤：`detectLocalAgents` 增 `softFound`（配置目录 + 会话目录），只用于判定「不是卸载残留」，不进已装清单 | `src/electron/agentDetect.ts` | `agentDetect.test.ts`（硬证据口径原用例保持） |
| 网页端接入页新增第 6 个页签 **APP** | `src/web/webonboard/DesktopAppsCard.tsx`（新）、`WebOnboardPage.tsx` | `WebOnboardPage.test.tsx`「APP 页签：浏览器模式如实显示未取数」 |

> 门禁：`verify:fast` 首轮 EXIT=0（459 文件全绿、覆盖率阈值通过）；复跑遇 0xC0000409 原生崩溃后由 `npm run test:gate` 4 分片复核；`typecheck` EXIT=0；`code:index --write` 后 `--check` 通过。
> C 闸：① `isDesktopAppClient` 变异成恒 `false` → 聊天端过滤/删卡 3 例红灯；② `findAutoPruneCards` 去掉软证据判断 → 「软证据保留」红灯；`cp` 还原后全绿。
> 完整复盘见 `specs/reports/SESSION-REVIEW-2026-12-12-chat-app-not-agent.md`。


### 批次95（2026-12-12）：「待验证」语义修正 + 详情栏吊销按钮恢复

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 纯文案 Agent（无可写 MCP 配置面，如 Hermes / CodeBuddy）不再显示「待验证」：卡片徽标改「已安装 · 仅文案（无 MCP）」，列表右侧显示「仅文案」，KPI「未验证」不再把它们算成待办 | `agentOnboard/mcpClients.ts#hasMcpConfigSurface`、`AgentCard.tsx#statusOf`、`AgentOnboardPage.tsx` | `mcpClients.test.ts` 2 例、`AgentCard.test.tsx`「仅文案」1 例 |
| 详情栏第 4 个动作「吊销」恢复：不再要求该卡必须在本轮发现名单里（Hermes 这类只有软证据的历史卡也能手动吊销，写 `unbound(op=revoke_card)` 审计） | `AgentOnboardPage.tsx#onRevokeCard` + AgentCard 传参 | `AgentCard.test.tsx`「四动作恒可用」1 例 |

> 口径：可写 MCP 配置的 Agent 真正变「已连通」的唯一路径仍是「MCP 接入」页写入/重写配置 → 实测 tools/list；本页「测试接入」只测安装痕迹，不负责 MCP 连通。
> 门禁：`verify:fast` EXIT=0（459 文件全绿）；C 变异 `hasMcpConfigSurface` 恒真 → 纯文案用例红灯，还原后 75/75 绿；索引 write→check 通过（582 源 / 226 文档）。

### 批次96（2026-12-12）：修复「全部已降级」+ 恢复四步流水线第 4 步「审计」

| 改动 | 代码落点 | 证据 |
|---|---|---|
| 后端超时 30s → 120s（单家安装探测 2.6~7.1s，9 家实测 52.9s；日志 `POST /discover 52922ms`） | `autoOnboard.ts#BACKEND_TIMEOUT_MS` | actions.log 实测耗时 |
| 后端没给接入回执时**不写 DEGRADED**（原先 `status: c?.status ?? 'DEGRADED'` 会把 9 张卡全写成已降级，账本回放再压过后端 CONNECTED） | `AgentOnboardPage.tsx` 一键接入分支 | 新增用例「后端没给接入回执」 |
| 账本合并后回刷 `/agents`（后端才是当前真值），并在超时分支 10s / 35s 后自动刷新 | `AgentOnboardPage.tsx#syncLedger` / 超时分支 | 页面用例 24 例全绿 |
| 扫描与发现恢复 4 步：扫描 → 绑定 → 验证 → **审计**（写内核账本 auto_bind，可按 request_id 回查）；完成态 stageIndex=4 | `AgentOnboardPage.tsx#pipelineSteps` | 页面用例断言 4 个 `data-step` done |

> C 变异：把超时分支改回逐家写 `DEGRADED` → 新用例红灯；还原后 24/24 绿。
> 门禁：typecheck EXIT=0；`vitest --shard=1..4` 片2/3/4 通过，片1 仅 SessionsPage 一例在满载下偶发失败、单独复跑 7/7 通过；索引 write→check 通过（582 源 / 227 文档）。

### 批次97（2026-12-12）：Hermes 真接入（config.yaml 的 mcp_servers）+ 四步流水线锁一行

| 改动 | 代码落点 | 证据 |
|---|---|---|
| 新增 MCP 配方 `hermes`：`format='yaml-map'`（顶层 `mcp_servers:` 映射），可一键写入；名字别名 `Hermes Agent` / `Hermes` 一并命中（此前 `hasMcpConfigSurface('Hermes…')` 恒 false，被判「仅文案」） | `agentOnboard/mcpClients.ts#MCP_CLIENT_SPECS(hermes)` / `findMcpSpecByName` / `probeYamlMapConfig` / `mergeMcpYamlMapConfig` | `agentOnboard/__tests__/mcpClients.test.ts` 6 例（探测/合并/冲突/片段/别名） |
| 配置在**安装目录**里（CN 桌面端 HERMES_HOME = `<安装目录>/data/hermes-home/`）：新增 `configCandidates`，主进程按候选取第一个真实存在，`Programs/…`、`Program Files/…` 逐盘展开，不写死盘符 | `electron/mcpClients.ts#resolveSpecConfigPath` / `expandInstallCandidate` / `expandHome`（绝对路径透传） | `electron/__tests__/mcpClients.test.ts` 3 例（候选解析/一键写入/绝对路径） |
| 令牌抽取按本服务条目限定，不被同文件 provider/model 密钥误取 | `electron/mcpClients.ts#extractStoredBearer(yaml-map)` | 「写后 readStoredToken = 本服务令牌」1 例 |
| 四步流水线（扫描/绑定/验证/审计）锁成一行：`connPage.css` 的 `.pipeline` 是 3 列 grid 且后 import，会把第 4 张挤到第二行 | `web/AgentOnboard/theme.css#.pipeline.af-steps` | `AgentOnboardPage.test.tsx` 断言容器双类 + theme.css 锁 flex 规则 |

> C 变异：① `findMcpSpecByName` 去掉别名 → 别名用例红灯；② `mergeMcpYamlMapConfig` 不写 headers → 一键接入用例红灯；③ 锁行规则改回 `display:grid` → 页面用例红灯；三处还原后全绿。
> 门禁：typecheck EXIT=0；定向 vitest 132/132 绿。

### 批次98（2026-12-12）：Hermes 拆成两个独立 agent

用户明确：「Hermes Agent 和 Hermes Agent CN Desktop 是 2 个 agent」——批次97 把两者当别名合并是错的。

| 改动 | 代码落点 | 证据 |
|---|---|---|
| 新增 `hermes-agent` 配方（商店 MSIX 版）：数据根 `%LOCALAPPDATA%\hermes\config.yaml`，`format='yaml-map'`；`hermes` 只保留 CN 桌面端（别名收窄为 `Hermes Agent CN`） | `agentOnboard/mcpClients.ts#MCP_CLIENT_SPECS` | 别名用例改为断言两个 id 各自命中 |
| 合并器支持 `mcp_servers: {}`（Hermes 默认写法）：先展开成块写法再插子键，否则 YAML 非法 | `agentOnboard/mcpClients.ts#mergeMcpYamlMapConfig` | 「`mcp_servers: {}`」用例 + electron 真写盘用例 |
| 安装探测新增「Hermes Agent」：MSIX 的 exe 在 WindowsApps 不可枚举，用数据根 `%LOCALAPPDATA%\hermes` 作硬证据（`sessions` 通道） | `electron/agentDetect.ts#APP_PROBES` | `agentDetect.test.ts` 全绿 |

> C 变异：把 `mcp_servers: {}` 的展开那行改成空操作 → 两个用例同时红灯（agentOnboard 1 + electron 1），还原后全绿。
> A 门禁：`verify:fast` 全绿（459 文件 / 5766 例；SessionsPage 一次空手失败属既有偶发，单跑 7/7 通过）。

> **批次98 补充（2026-12-12 22:55）**：商店版 Hermes Agent 第一次改完仍「检测不到」——根因是 `probeApps` 把 `sessions` 通道判成 `via:'config'`，而 `mergeInstallEvidence` 只放行 `cli/app/startmenu/uninstall` 四种硬证据（`app.found.filter(via==='config')` 一律进 `softFound`，不建卡）。修法：`APP_PROBES` 增 `hardFiles`，用数据根里的**运行时文件**（`%LOCALAPPDATA%\hermes\state.db`）作硬证据 → `via:'app'`；空目录仍只算软痕迹（批次95 判据不变）。真机复测：`HARD=[Hermes Agent( app, state.db ), Hermes Agent CN Desktop( app, exe )]`、`SOFT=[]`。

### 批次99（2026-12-13）：Hermes 运行态可测 + 采集覆盖说实话

| 改动 | 代码落点 | 说明 |
|---|---|---|
| 两个 Hermes 纳入进程映射：`hermes-agent` ← `Hermes Agent`（商店 MSIX），`hermes` ← `hermes-agent-cn-desktop` / `Hermes Agent CN Desktop` | `electron/clientProcess.ts#CLIENT_PROCESS_NAMES` | 面板不再显示「不可测」，按真实进程判「已启动/未启动」；两者精确比对互不串 |
| 采集覆盖：商店版有载体 `%LOCALAPPDATA%\hermes\state.db` → 归「暂不支持读取」并带原因；CN 版给明确原因（库在安装目录） | `core/memagent/sessionCollector.ts`（unsupported 列表 + AGENT_SESSION_RULES） | 不再用通用「尚未登记适配器」搪塞；本版仍未实现 state.db 读取器，绝不冒充已采集 |

> C 变异：把 `'hermes-agent'` 的进程名改成 `hermes-agent` → Hermes 运行态用例红灯，还原后绿。
> A 门禁：`npm run test:gate` 全绿（4 片 / 459 文件 / **5768 例 / 0 失败 / 0 重试**）；单进程 `verify:fast` 在 mcp.test 上触发既有原生崩溃 0xC0000409，属已知偶发。

### 批次100（2026-12-13）：Hermes 会话采集上线 + 无安装证据卡片不再挂着

| 改动 | 代码落点 | 说明 |
|---|---|---|
| 新增 `hermes-sqlite` 采集器：`sessions(id,title,...)` + `messages(session_id,role,content,timestamp,active,compacted)`，只取 user/assistant 正文，跳过隐藏会话、压缩副本、tool 消息；单库上限 50 会话 × 500 条 | `core/memagent/sessionCollector.ts#readHermesSessions` + `SESSION_SOURCES['Hermes Agent']` | 真机 `%LOCALAPPDATA%\hermes\state.db` 实测 2 会话 / 22 条消息，可读；CN 桌面端库在安装目录，仍如实「未发现会话」 |
| 采集覆盖：商店版从「暂不支持读取」改为真正 `source` 状态 | 同上 `AGENT_SESSION_RULES['hermes agent']` | 不再用 unsupported 搪塞 |
| 卡片清理不等登录：挂载后只判 `session.loading`，未登录也跑安装证据扫描并删除无证据卡片（OpenCode 等历史假卡） | `web/AgentOnboard/AgentOnboardPage.tsx` 挂载副作用 | 用户明确「没安装的直接删除」；扫描失败仍不删（`found` 为空即放弃） |

> C 变异：去掉 `coalesce(compacted,0)=0` → Hermes 读取用例红灯；还原后绿。
> B 证据：真机 state.db 读取成功；`sessionCollector.test.ts` 45 例全绿（含新用例）。

### 批次101（2026-12-13）：首页效果证据四卡口径修正（名实相符 + 虚拟基线明示）

| 改动 | 代码落点 | 说明 |
|---|---|---|
| g2「效率提升」→「记忆命中总量」、量词「次命中」→「条命中」 | `core/memagent/onboardGains.ts#computeOnboardGains` | 该卡值 Σrecall.detail.hits 是累计计数、无对比基线，不是「提升幅度」；改名后名实相符 |
| g3「跨 Agent 复用」→「按项目共享」 | 同上 | 该卡只读 memories.length + project_id 域数，根本没读 agent 字段；共享单元是项目，注明「不代表真的发生过跨 Agent 调用」 |
| g1/g4 明示虚拟基线 | 同上 desc/src | 省量/金额基线是 corpus−injected（假设每次都把整库交给模型），真实系统从不这么做，数值天然接近 100%、金额虚高；卡面改为「假设整库交付下的虚拟省量/省额」，不伪造真实基线 |
| emptyOnboardGains 占位同步新卡名与新来源标注 | 同上 | 空态与新口径一致 |
| 首页说明文案同步 | `web/Home/Dashboard.tsx`、`web/Home/coreHome.ts` 注释 | 补「虚拟基线估算」说明，删旧卡名 |
| 变异靶点用例 | `web/AgentOnboard/__tests__/coreReal.test.ts` | 锁新卡名 + 虚拟基线明示；改回旧名必红 |

> A 门禁：定向 3 套件 42/42 + typecheck 过。B 证据：四卡真实读数不变，仅文案口径修正。
> C 变异：把 g2 卡名临时改回「效率提升」→ 靶点用例红灯（期望「记忆命中总量」实得「效率提升」），还原后 21/21 绿。

### 批次102（2026-12-13）：未登记 Agent 的通用自动接入（三层）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| A 通用成卡：注册表卸载项 → **必须有结构证据才建卡**（安装目录里真读到 `mcpServers`/`mcp_servers` 服务表 = 可接入；或名字带 Agent 语义且真有会话结构 = 可采集）；名字线索只作预筛（**assistant/助手/助理 已剔除**，它们是罗技/小米这类消费者软件的重灾区）；聊天类桌面端与已登记指纹命中的行排除 | `electron/agentDetect.ts`（`looksLikeAgentName` / `installDirOfUninstallRow` / `genericAgentsFromUninstall`；`probeUninstall` 合并） | `electron/__tests__/agentDetect.test.ts`「通用卸载项识别」6 例（含 Logi/MiPhone 回归） |
| B 通用 MCP 嗅探：安装目录 + `%APPDATA%/<名字>` / `~/.<slug>` 里找候选配置文件，**只有真读到 `mcpServers`/`mcp_servers` 服务表**才生成运行时配方 `auto:<slug>`；未命中只回候选清单 | `electron/mcpSniff.ts`（`detectMcpSurface` / `sniffMcpConfig` / `genericUserDirs` / `buildAutoMcpSpecs`） | `electron/__tests__/mcpSniff.test.ts` 7 例 |
| B 接线：运行时配方注册表 + 按 id 解析（含一键写配置），`mcp:clients` 接收 `genericAgents` 并回 `autoSniff` | `electron/mcpClients.ts`（`setAutoMcpSpecs` / `resolveMcpSpec` / `scanMcpClients`）、`electron/main.ts`（`IPC.mcpClients`） | `electron/__tests__/mcpClients.test.ts`、`web/shared/__tests__/mcpSwitchFlow.test.ts` |
| B 渲染侧：先安装扫描再 MCP 扫描（把安装目录带下去）；`auto` 行按同名匹配进卡片实测；一键接入按 `auto:` id 写入（不再「未收录直接跳过」） | `web/AgentOnboard/autoDiscovery.ts` | `web/AgentOnboard/__tests__/autoDiscovery.test.ts`「通用接入（结构嗅探配方）」2 例 |
| C 通用采集：未登记适配器的 Agent 按名字推导候选目录，**结构**命中 JSONL（role+content）或 Markdown（`## User/## Assistant`）才注册采集源；覆盖表如实返回 `source`/`no_store`（原因写「未嗅探到」） | `core/memagent/sessionCollector.ts`（`sniffSessionStore` / `genericSessionDirs` / `genericSessionSourceName`；`defaultAgentSources`、`agentSessionInventory`） | `core/memagent/__tests__/sessionSniff.test.ts` 6 例 |
| 顺手修正历史红灯：`coreHome` 效果卡断言 `次命中` → `条命中`（批次101 已改生产文案，测试未同步） | `web/Home/__tests__/coreHome.test.ts` | 该套件 32/32 |

> A 门禁：`npm run test:gate` 462 文件 / 5794 例全过（片4 原生崩溃 0xC0000409 按口径重试一次通过）；typecheck + oxlint 过；索引重建后 `--check` 过。
> B 证据：A/B/C 三层各有「命中原样接入」与「不命中如实降级」的正反用例；`mcp:clients` 收到的 `genericAgents` 与 `autoSniff` 有断言。
> C 变异：① `looksLikeAgentName` 临时改 `return true` → agentDetect 2 例红灯；② JSON 判定去掉服务表判据 → mcpSniff 3 例红灯；③ Markdown 判定改成「非空即会话」→ sessionSniff 1 例红灯；均原样还原后绿。

## 批次103（2026-12-13）：页面更名「网页端接入」→「AI 助手接入」

> 用户原话：「将网页端接入改为AI助手接入」。只改用户可见名称与文案，**路由/文件/IPC/测试 id 一律不动**（详见 `specs/已知边界台账.md` 同名条目）。
> 命名口径：中英混排加空格，与「Agent 接入」「MCP 接入」一致。

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 导航项 + 页面登记名 | `src/web/shell/views.ts`（NAV `web-onboard` label、`PAGES.webonboard.label`） | `src/web/shell/__tests__/views.test.ts` 导航快照（label 断言） |
| 页面标题/副标题/入口标题 | `src/web/webonboard/WebOnboardPage.tsx`（`<h1>`、`.lead`）、`webonboard.html`（`<title>`） | `src/web/webonboard/__tests__/WebOnboardPage.test.tsx`、`e2e/webonboard.spec.ts`（`webonboard-head` 含「AI 助手接入」） |
| 状态条修复提示 | `src/web/shell/ShellStatusCard.tsx`（`FIX_HINT['web-issue']`） | `shellStatus.test.ts` / 壳层测试（文案随 label 同源） |
| 异常计数条文案 | `src/web/shared/navStatusChannel.ts`（`AI 助手接入 N 站需处理…`） | `src/web/shared/__tests__/navStatusChannel.test.ts` |
| 设计稿原型（唯一事实源） | `design/ui/*.html`（导航项 / 面包屑 / h1 / lead）、`design/ui/_pages6.css` | 人工目视（原型无自动化断言） |
| 注释口径同步 | `src/web/webonboard/*.tsx|ts`、`src/web/shell/shellStatus.ts`、`src/shared/desktopAppClients.ts`、`src/desktop/hostScan.ts`、`src/web/shared/{af,conn,p5}Page.css` | 无（注释） |

> A 门禁：typecheck（双 tsconfig）+ oxlint + 上述 4 套件与 `WebOnboardPage` 套件全绿；索引重建后 `--check` 过。
> B 证据：导航快照 label、页面 h1、状态条文案、异常条文案四处均断言新文案；`web-onboard` id 与 `webonboard.html` 路径断言原样保留（未断链）。
> C 变异：把 `views.ts` 导航 label 与 `navStatusChannel.ts` 文案临时改回「网页端接入」→ 对应快照与文案用例红灯，还原后绿。

## 批次104（2026-12-13）：取消「智能」组与「记忆助手」页

> 用户原话：「取消智能组及记忆助手页」。该组内只有「记忆助手」一项，故整组移除；页面资产一并删除，不留半死引用。
> **边界**：这是**真删除**（不是隐藏），`assistant.html` / `src/web/assistant/**` / `e2e/assistant.spec.ts` / 仅被该页使用的 `overviewPageData.ts` 全部从仓库移除；需要恢复只能从 git 历史 `git checkout <sha> -- <path>`。

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 导航：删「智能」组与 `assistant` 项（25→24 项、5→4 组） | `src/web/shell/views.ts`（`PageKey` 去 `'assistant'`、`PAGES.assistant` 删除、`NAV` 组与项删除、`CMDS.assistant` 删除） | `src/web/shell/__tests__/views.test.ts`（组/项快照 + 新增防回流用例）、`workspace.test.tsx`（`.tree-group` 与 `.tree-row` 计数 24） |
| 构建入口 | `vite.config.ts` 删 `assistant: 'assistant.html'` | 同上（`vite.config.ts` 断言不含 `'assistant.html'`） |
| 页面资产删除 | `assistant.html`、`src/web/assistant/{AssistantPage.tsx,assistantEntry.tsx,assistantPage.css,__tests__/AssistantPage.test.tsx}`、`e2e/assistant.spec.ts`、`src/web/overview/overviewPageData.ts`（仅被该页与其单测引用） | `views.test.ts`「页面与构建入口一并移除」用例 |
| 注释口径 | `src/web/overview/OverviewPage.tsx`（说明问答框已随页取消） | 无（注释） |
| 设计稿原型 | `design/ui/壳层_设计稿_按功能重构.html`（`AREAS.work.pages` 去 `assistant`、`PAGES.assistant` 删除） | 人工目视 |

> A 门禁：typecheck 双 tsconfig 0 错；oxlint 0 error；`test:gate` 全量回归（数字见提交信息）；索引重建后 `--check` 过；`check:no-demo` 过。
> B 证据：导航组/项快照 `['工作台','记忆管理','连接','治理']` + 24 项；DOM `.tree-row` 24；`assistant.html` / `AssistantPage.tsx` / `vite` 入口三处断言为「不存在」。
> C 变异：把 `views.ts` 的「智能」组与 `assistant` 项临时加回 → `views.test` 组/项快照与防回流用例红灯、`workspace.test` 计数红灯；还原后全绿。



## 批次105（2026-12-13）· Kimi 活快照改固定 fixture + e2e 启动器清 NODE_OPTIONS

| 改动 | 代码落点 | 测试 |
|---|---|---|
| Kimi 用例不再读外部活文件 | 新增 `src/electron/__tests__/fixtures/kimi-chat-content.html`（真实结构 + 脱敏文案 + 复制工具栏）；`src/electron/__tests__/webchatExtensionCore.test.ts` 改读该 fixture | 同文件 52/52 |
| e2e 构建子进程清 `NODE_OPTIONS` | `e2e/run.mjs`（`cleanEnv`，与 Playwright 子进程同口径） | `npm run test:e2e`：178 passed / 17 failed（全部页面结构漂移，见边界台账） |

> A 门禁：typecheck 双 tsconfig 0 错；oxlint 0 error / 10 既有 warning；`test:gate` 461 文件 5781 例，失败 1 例（`agentDetect` 卸载项用例并发下 2.7s 触 5s 超时，单跑 23/23 绿）；索引 `--check` 过。
> B 证据：Kimi 用例钉死角色序列 `user/assistant×3`、首条正文「设计一台输送机的传动方案」、正文不含工具栏「复制」。
> C 变异：把 fixture 的 `chat-content-item-assistant` 改成 `-bot` → 该用例红灯（`expected ['user','user','user']`）；cp 还原后 52/52 绿。

## 批次106（2026-12-13）· e2e 17 例结构漂移修复 + agentDetect 超时源

| 失败组 | 根因 | 修法（断言改为跟随现状，不放宽诚信要求） |
|---|---|---|
| `webonboard.spec` 2 例 | 插件导出设置已独立成第 6 页签，`webonboard-group-export` 迁到 `webonboard-pane-plugin`（tab-4） | 骨架用例点 tab-4 断言 pane-plugin + 导出卡；几何用例改为 tab-3 量两栏（左宽右窄、2 列）+ tab-4 量导出卡不溢出，均保留「无横向滚动」 |
| `params.spec` 7 例 | `ParamsPage.TABS` 4→6（新增召回、反思），`paramsTab(page,3)` 落到「成本与队列」 | 9 处调用按语义校准（成本→3、系统→4、高级→5），函数签名扩 `0..5`；`sum-param-count` 22→26（参数项 +4） |
| `reflect.spec` 3 例 | 主按钮文案改为「开始反思」；写回/审批 S2 已落地不再「未开放」；状态页新增第 5 张 SLO 卡 | 按钮改按 `reflect-run` testid；第 2 例改钉「默认免审批 + 未登录标需登录 + 审批按钮禁用」；卡片数 4→5 |
| `security.spec` 1 例 | 概览的 `security-jump-policy` 入口已移除 | 改点现存 `sec-l0-action`（跳 L0 管理卡） |
| `shell.spec` 4 例 | 登录成功自动关弹窗（2026-12-12 `Workspace.onLoginSession`）；刷新文案改「已挂载」；会话存 sessionStorage（2026-12-09 迁移）；右键菜单未关拦截点击 | 登录后先验壳层回执再重开弹窗验会话卡；正则改「已刷新已挂载的真实页面」；sessionStorage 断言回归；下一处右键前按 Esc 关菜单 |
| `agentDetect.test.ts` 1 例 | 用例用 `Z:/no/such/dir`（网络盘），stat 一次 2682ms，并发下触 5s 默认超时 | 换本地不存在路径 `C:/__mma_no_such_dir__` + 用例独立 20s 超时；套件 3.56s→1.23s |

> A 门禁：`npm run test:e2e` **195 passed / 0 failed（1.8m）**；typecheck 双 tsconfig 0 错；oxlint 0 error/10 既有 warning；`test:gate` 数字见提交信息；索引 `--check` 过。
> B 证据：17 例原本全红，修复后全绿且断言仍是「真实 DOM/真实文案/真实存储」——不含 `expect(true)`、不含放宽到空断言。
> C 变异：把 `paramsTab` 的「系统」调用临时改回 3 → 该组红灯（落在成本与队列）；把 shell 登录后断言改回 `slm-session` 直读 → 红灯（弹窗已自动关）；cp 还原后复绿。

## 批次107（2026-12-13）· 反思失败原因可见 + 治理统计放开 + 两处排版

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 四个失败分支都写 `detail.error`（底层消息 + 模型名 + 已调用次数） | `src/core/memagent/reflectionService.ts`（BUDGET_EXCEEDED / LLM_UNAVAILABLE / catch（含 TIMEOUT）/ CITATION_INVALID） | `reflectionService.test.ts` 41 例（超时用例新增 error 与 latency 断言） |
| 「运行状态」显示失败原因与耗时，去掉「失败原因未记录」空壳 | `src/web/reflect/ReflectPage.tsx`（取 `detail.error` + `latency_ms` 人话化 + 毫秒→秒） | `ReflectPage.test.tsx` 34 例（新增超时展示用例） |
| 治理队列统计所有人可读；非管理员不返回跨项目 `mem_id` | `src/core/memagent/mcpLifecycleTools.ts`（outbox 分支去 `requireAdmin`）+ `mcpSchema.ts` 描述 | `mcpAccountScope.test.ts`（原「仅管理员」反向用例改写为「成员可读 + mem_id 掩码」） |
| 前端不再出现「需管理员」，读不到只可能是未登录 | `LifecycleProposalPanel.tsx`（改「需登录」+ 说明段改写）、`lifecycleOpApi.ts`（`mem_id: string \| null`） | `LifecycleProposalPanel.test.tsx` 5 例 |
| 调度行提示列 82px→118px、`.field` 占满列 + 左内边距 | `src/web/shared/p7Growth.css`（`.sched-edit` / `.hint` / `.field`，含窄屏断点） | 真 dist 截图核对（临时 spec 已删） |
| 衰减规则「新鲜度」回到设计稿写法：指数 + `0.5^(年龄/半衰期)` | `src/web/lifecycle/LifecyclePage.tsx` | 真 dist 截图核对 |

> A 门禁：typecheck 双 tsconfig 0 错；oxlint 0 error / 10 既有 warning；受影响 28 套件 280 例全绿；`test:gate` 数字见提交信息。
> B 证据：超时失败审计实测含「模型调用超过 60000ms（模型 …，已调用 0 次）」；页面显示「模型调用超过 60 秒（模型 deepseek-v4，已调用 0 次）· 耗时 60.1 秒」；成员读 outbox 拿到 `pending=1` 且 `mem_id=null`，管理员拿到真实 id。
> C 变异：① 把 `mem_id: isAdmin ? e.mem_id : null` 改成 `e.mem_id` → `mcpAccountScope` 红灯（`expected 'm-secret' to be null`）；② 删掉 catch 分支的 `error` → `reflectionService` 超时用例红灯；cp 还原后 45/45 绿。

## 批次108（2026-12-13）· 反思超时换引擎 + CITATION_INVALID 熔断该模型

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 「60s」改成**每引擎**时限：显式下发 `timeoutSec=60`，外层守卫放宽到 `每引擎 × 3 引擎 + 余量` | `src/core/memagent/reflectionService.ts`（`REFLECT_ENGINE_TIMEOUT_MS` / `REFLECT_ENGINE_ATTEMPTS` / `guardMs`） | `reflectionService.test.ts` 新增「每引擎 60s 下发给网关」用例 |
| 归因：`call()` 回传真正答题的引擎（此前审计只记 `listModels()[0]`） | `src/core/memagent/types.ts`（`LlmCallResponse.engine/engine_name`、`LlmProvider.block?`）+ `src/electron/llmGateway.ts`（`race()` 回 engineId、`call()` 透出） | `llmGateway.test.ts` 新增归因用例 |
| CITATION_INVALID → 熔断产出该输出的引擎（24h 自愈、保留最后一个可用引擎、只挡路由不改 enabled） | `src/electron/llmGateway.ts`（`LLM_BLOCK_TTL_MS` / `LlmBlockedEngine` / `activeBlocks()` / `block()` / `callOrder` 过滤 / 落盘） | `llmGateway.test.ts` 5 例（熔断后排不到、拒绝最后一个、重复不刷新、过期忽略、unblock 恢复） |
| 审计记 `engine` / `engine_name` / `model_blocked` / `model_block_skipped`，失败原因写清「已熔断 / 未能熔断」 | `reflectionService.ts`（CITATION_INVALID 分支 + 成功与 catch 分支） | `reflectionService.test.ts` 2 例（支持/不支持熔断） |
| 参数页引擎行显示「⛔ 已熔断（模型 · 原因 · 自愈时间）」+「恢复」按钮 | `src/web/params/LlmEngineCard.tsx`、`llmEngine.ts`（`unblock` 补丁）、`src/web/hostLlm.ts`（`blocked` 字段） | `LlmEngineCard.test.tsx` 新增熔断标注与 unblock 补丁用例 |

> A 门禁：typecheck 双 tsconfig 0 错；oxlint 0 error / 10 既有 warning；`test:gate` 461 文件 5791 例 0 失败；`check:no-demo` / `check:test-noise` 过。
> B 证据：审计 7 天 66 次 reflect = OK 32 / INVALID_ARGUMENT 11 / LLM_UNAVAILABLE 10 / CITATION_INVALID 10 / TIMEOUT 3；可用性分母 55（32+23），与页面 58.18% 一致。
> C 变异：把 `block()` 的「保留最后一个可用引擎」判断去掉 → 单引擎用例红灯；把 `rejectedEngines` 去重去掉 → `blocked.map(id)` 变两条红灯；cp 还原后全绿。

## 批次109（2026-12-13）· 自动回显反馈 P0–P3（无需人工点击）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 裁决纯函数：S1–S8 权重、14 天半衰、正向阈值 3 + 独立信号护栏、负向 ≤-3 + 强负、显式优先、北京时间日键、重问相似度 | `src/core/memagent/autoFeedbackPolicy.ts`（`decideAutoFeedback` / `scoreSignals` / `querySimilarity` / `negativeCandidatesFromAudits`） | `autoFeedbackPolicy.test.ts` 14 例 |
| 采集与执行：S1 引用 / S2 复用 / S3 召回后写入嫁接 / S4 同会话重问 / S5 明细页打开 / S7 归档删除 / S8 合并；shadow 只写审计，active 写 implicit confirm（trust 不变），10 分钟节流 | `src/core/memagent/autoFeedback.ts`（`runAutoFeedbackPolicy`） | `autoFeedbackPolicy.test.ts` 4 例（shadow/active/负向/off） |
| 开关 `feedback_policy.auto_mode = off/shadow/active`（默认 active），旧账本补默认、非法值只回落该字段 | `src/shared/growthConfig.ts`（`normalizeFeedbackPolicy`）、`src/core/memagent/mcpGrowthTools.ts`、`mcpSchema.ts`、`src/web/growth/GrowthPanels.tsx` | `growthConfig.test.ts`、`mcpGrowthTools.test.ts`、`growthLoop.test.tsx` |
| 召回旁路接线 + 明细页 S5 信号（票据带 recall_id，打开即落 `auto_feedback_signal`） | `src/core/memagent/mcpRecall.ts`、`mcpHttp.ts`、`recallDetailTickets.ts`、`src/electron/main.ts` | `mcpHttp.test.ts` 86 例、`autoFeedbackPolicy.test.ts` |
| 负向只进生命周期候选（受保护记忆 blocked），不自动执行 | `src/core/memagent/lifecycleProposal.ts`（`negativeCandidatesFromAudits` 消费） | `lifecycleProposal.test.ts` 新增 P2 用例 |
| 看板分栏：自动裁决确认/候选/独立信号/模式 | `src/web/feedbackLoop/metrics.ts`（`auto_feedback_decisions` 行 + `policy.autoMode`） | `metrics.test.ts` |
| Stop 钩子默认启用（fail-open，只提交 [n] 引用弱信号） | `src/electron/hostHookInject.ts` | `hostHookInject.test.ts` |

> A 门禁：typecheck 双 tsconfig 0 错；oxlint 0 error；受影响 27 套件 256 例 + `mcpHttp` 86 例全绿；`verify:fast` 中 `src/home/__tests__/server.test.ts` 一例 5s 超时，单跑通过（538ms），判定为全量并发下的既有抖动。
> C 变异：把 `decideAutoFeedback` 的正向条件去掉 `hasIndependent` 护栏 → `自证护栏：只有 S1+S2 分够也不判正向` 红灯；还原后 14/14 绿。

## 批次110（2026-12-13）· 首页运行仪表盘（新增页，可替换 index 首页）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 单屏仪表盘：4 KPI（记忆总量/今日召回/审计流水/TOKEN 节省率）+ 告警条 + 最近召回 + 最新动态 + 层级分布 + 运行状态 + 需要处理 + 页脚 | `src/web/dashboard/DashboardPage.tsx`、`dashboard.css` | 依赖既有 `loadOverview`，页面本身无副作用；派生层单测 7 例 |
| 纯派生层：读不到给 `—`/`未采样`，真实 0 给 0；告警只由真实 ok/available 状态生成；层级条宽按最大层归一 | `src/web/dashboard/dashboardModel.ts`（`buildDashboardModel` / `fmtCount` / `sparkPoints` / `barWidth`） | `src/web/dashboard/__tests__/dashboardModel.test.ts`（格式化边界 / 全字段映射 / 不可用态 / 确定性） |
| 独立入口与路由：`dashboard.html` + `dashboardEntry.tsx`；Vite 多入口新增 `dashboard` | `dashboard.html`、`src/web/dashboard/dashboardEntry.tsx`、`vite.config.ts` | `npm run build` 通过（392ms） |

> A 影响面：typecheck 双 tsconfig 0 错；oxlint 4 文件 0/0；`vite build` 通过并产出 `dist/dashboard.html`；不新增依赖、不新增 IPC/接口。
> B 证据：模型单测 7/7（真实值映射、`facts=null`/`today.ok=false`/`token 未采样` 三类不可用态均不补 0）。
> 接入方式：① 把 `index.html` 的 script 换成 `/src/web/dashboard/dashboardEntry.tsx`（整页替换首页）；或 ② 把 `src/web/main.tsx` 的 `<OverviewPage />` 换成 `<DashboardPage />`（保留 index 路由）；或 ③ 直达 `dashboard.html` 与旧首页并存。

## 批次111（2026-12-14）· KB-MOUNT 自动化可行性（纯文档）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| KB-MOUNT-v1 §13 全自动边界、5 个人工闸门、P1–P6 工期；第二数据源 P4 Notion → P5 飞书 → P6 双向；D.8/D.9 权重与 224 条真实 query 形状复测 | 无生产代码；仅 `specs/tasks/KB-MOUNT-v1.md`、`specs/reports/SESSION-REVIEW-2026-12-14-KB-MOUNT-自动化可行性.md` | 文档数字复核；`npm run code:index -- --check` |

> A 影响面：无生产代码改动；不触发打包。
> B 证据：D.8/D.9 与离线脚本输出一致；§13 工期与 §10.1 一致。
> C 变异：无代码靶点；以三组 224 抽样复现替代，不冒充代码变异。

## 批次112（2026-12-14）· 第二数据源改为 Notion 先行（纯文档）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| KB-MOUNT-v1 §10.1/§13.3：P4 Notion 5–7、P5 飞书 7–10、P6 双向 10–15；§5A Notion 只读方向 | 无生产代码；`specs/tasks/KB-MOUNT-v1.md` | 文档一致性：无 `P4 飞书` / `P5 双向` 旧引用；`code:index --check` |
| 新增 Notion 专项七节复盘 | `specs/reports/SESSION-REVIEW-2026-12-14-KB-MOUNT-Notion先行.md` | 七节齐全；与旧复盘分主题 |

> A 影响面：纯文档，不触发打包。
> B 证据：§10.1 合计 38–53 人日；§13.3 与阶段表一致。
> C 变异：无代码靶点；用旧阶段引用扫描替代，不冒充代码变异。

## 批次113（2026-12-14）· 复盘格式统一四段式 + 沉淀三选一（纯文档）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| AGENTS §0.3 从七节改为四段式（现象与真正根因 / 排查弯路 / 修复与防复发 / 遗留与下一步），末尾加 `沉淀：…` 三选一 | `AGENTS.md`；记忆 `mem_01M9SQF3YMA5SHR8F92GJS7N0B` | 旧七节关键词召回排序；`code:index --check` |
| 新四段式复盘 + 沉淀行 | `specs/reports/SESSION-REVIEW-2026-12-14-复盘格式四段式.md` | 四段齐全；沉淀行存在 |

> A 影响面：纯文档，不触发打包。
> B 证据：新记忆召回 0.98 排第一；旧七节条目未进前 7。
> C 变异：无代码靶点；用旧口径检索作一致性检查，不冒充代码变异。

## 批次114（2026-12-14）· 收尾固定“复盘沉淀 → 折叠卡”（纯文档）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 记忆固定收尾顺序：四段复盘 + 沉淀行 → 当轮 recall 的 `<details>` 折叠卡 | `mem_01M9SQSY22TRY552XTFX02Z20D`；`specs/reports/SESSION-REVIEW-2026-12-14-复盘后折叠卡.md` | 检查最终答复同时有复盘段与 `<details>` 卡 |

> A 影响面：纯文档 + 记忆写入，不触发打包。
> B 证据：记忆写入成功；复盘四段齐全；卡片取当轮 `display.markdown`。
> C 变异：无代码靶点；用行为一致性检查替代，不冒充代码变异。

## 批次115（2026-12-14）· KB-MOUNT P1 落地：Obsidian 只读接入内核

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 实体与状态机（source/document/chunk/item，四套状态） | `src/core/memagent/knowledge/types.ts` | `chunker.test.ts`（分类/枚举）、`scanner.test.ts`（状态流转） |
| 旁表目录布局 `<dataRoot>/knowledge/` | `knowledge/paths.ts` | `scanner.test.ts`（旁表落盘路径） |
| 解析：BOM/CRLF/hash 规范化、frontmatter、标题树、双链与标签 | `knowledge/obsidianParse.ts` | `parse.test.ts`（18 例） |
| 只读扫描：排除规则、六类跳过、读时变更丢弃 | `knowledge/obsidianScan.ts` | `scanner.test.ts`（A3 只读、oversize、A6 私有） |
| 分类白名单与类别映射（五类 + frontmatter 覆盖） | `knowledge/classify.ts` | `chunker.test.ts`（分类断言） |
| 标题感知分块 256/64、代码块不切、token 估算 | `knowledge/chunker.ts` | `chunker.test.ts`（19 例） |
| 拆条：12 条上限、权重排序、引句硬门、事故六项 | `knowledge/split.ts` | `split.test.ts`（A7 20 条假引句） |
| 旁表存储：原子写 JSON、JSONL 折叠、30 分钟扫描锁 | `knowledge/store.ts` | `scanner.test.ts`（并发锁、过期锁） |
| 增量编排：快路径、重命名保 doc_id、删除宽限 7 天、恢复 | `knowledge/scanner.ts` | `scanner.test.ts`（A4/A5）、性能实测 A1/A2 |
| 主表写入：结论型 L1、evidence_ref、item_hash 幂等 | `knowledge/ingest.ts` | `ingest.test.ts`（A8 重放 3 次） |
| 五步配置建档：vault 校验、默认策略、只读恒真 | `knowledge/sourceConfig.ts` | `scanner.test.ts`（建源前置） |

> A 影响面：全部为 `src/core/memagent/knowledge/**` 新增文件，零既有文件改动；双 tsconfig 类型检查 0 错误；全量 `npm test` 中 knowledge 73 例全绿，11 个失败全部落在 `src/web/Home`、`src/web/overview`、`src/web/AgentOnboard` 的在途改动模块（与本批无关，未触碰）。
> B 证据：A1 首扫 10000 文件 = **6486 ms**（要求 ≤5 分钟）；A2 100 文件变更 = **4094 ms**（要求 ≤30 秒）；A3 扫描前后 vault 文件 mtime+hash 完全一致；A4 重命名后 doc_id 不变、文档不重复；A5 首轮缺失仅 `missing`、连续两次才 `deleted`、Memory 一条不删；A6 `private` 0 chunk；A7 20 条假引句全部 `quote_miss`；A8 同批重放 3 次 Memory 条数不变。
> C 变异：三处均实测「变异红灯 → 还原绿灯」——① `quoteHitsSection` 恒 `true` → A7 红灯；② `shouldDelete` 恒 `true`（宽限改 0）→ A5 红灯；③ 移除 `item_hash` 去重 → A8 红灯。三个文件 byte 级还原一致（diff 为空）。
> 未做：P1 不产向量（chunk 一律 `pending`，P2 才写 `ready`）；IPC 与页面接入未动（M1 交付物不含 UI）。

## 批次116（2026-12-14）· KB-MOUNT P2 落地：chunk 向量化与混合检索

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 独立向量库四表（`kb_chunk`/`kb_chunk_vec`/`kb_meta`/`kb_chunk_map`）+ 指纹清库 | `knowledge/chunkStore.ts` | `chunkStore.test.ts`（14 例） |
| JSONL → SQLite 幂等桥（P1 数据升级入口） | `knowledge/chunkBridge.ts` | `chunkBridge.test.ts`（4 例） |
| 批 16 / 重试 3 次 / 断点续跑 / 维度硬校验 | `knowledge/embedQueue.ts` | `embedQueue.test.ts`（11 例） |
| 内存 BM25 倒排（CJK bigram，k1=1.2 / b=0.75） | `knowledge/bm25.ts` | `bm25.test.ts`（10 例） |
| 余弦索引 + RRF 融合（复用 hybrid 口径 24/60/14）+ docIds 白名单 + 可卸载索引 | `knowledge/kbSearch.ts` | `kbSearch.test.ts`（13 例） |
| 一条跑通：扫描 → 桥接 → 嵌入 → 建索引 | `knowledge/pipeline.ts` | 类型检查 + 编译期契约 |
| 内核出口补 P2 导出 | `knowledge/index.ts` | 双 tsconfig 0 错误 |

> A 影响面：新增 6 个源文件 + 4 个测试文件，全部在 `src/core/memagent/knowledge/**`；既有文件仅 `index.ts` 追加导出行；不动 Memory 主表、不动 `dense-vectors.sqlite.db`、不写 `Memory.embedding`/`embedding_dense`/`embedding_sparse`。双 tsconfig 类型检查 0 错误；知识库 10 个测试文件 125 例全绿（P1 73 + P2 52）。
> B 证据：B5 性能实测 12 万块 × 1024 维——建索引 345 ms，**余弦单查询 p50=93 ms / p95=128 ms**（要求 ≤500 ms），BM25 建索引 1154 ms / 查询 138 ms；B1/B2/B3 存储与队列侧逐条断言（ready 100%、只消费 pending、指纹换版清向量保留正文、重启续跑）；B6 private 由 catalog 白名单挡在检索层，0 向量由「private 不建块」保证（P1 A6 已断言）。临时性能用例验完即删，不入库。
> C 变异：三处均「变异红灯 → 还原绿灯」且 diff 为空——① `upsert` 状态恒 `pending` → 「同文重复 upsert 不丢 ready」红灯；② 去掉维度校验 → 「64/1024 混维必须 failed」红灯；③ 取消 docIds 白名单 → private 过滤两例红灯。
> 未做：B4 的 20 条人工查询相关率尚无人工标注集（本次只做算法侧与性能指标）；B7 的 RSS 回落只提供 `KbSearchEngine.dispose()` 路径，未在长驻进程实测；真 bge-m3-int8 编码器未接（当前注入 `KbEmbedder` 接口，模型口径由 `bge-m3-int8@1024@256@kb-chunk-v1` 指纹锁定）；IPC 与页面未接。

## 批次117（2026-12-14）· KB-MOUNT P3 落地：出站预留（默认 deny / preview-confirm / 快照撤销）

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 出站策略：默认全关、三道闸复用、白名单、max_items、能力矩阵 | `knowledge/egressPolicy.ts` | `egressPolicy.test.ts`（12 例，C1/C2） |
| 预览计划：纯函数 diff、标记块、origin/job_id 注入、零 IO | `knowledge/egressPlan.ts` | `egress.test.ts`（C3 只读断言） |
| 任务/令牌/快照：planned→confirmed→applied、token 一次性+TTL、revisions 5 版 | `knowledge/egressJob.ts` | `egress.test.ts`（C4/C5，12 例） |
| 主编排：preview/confirm/apply/undo + 四类审计（正文不进审计） | `knowledge/egress.ts` | `egress.test.ts`（C3–C6，12 例） |
| 既有文件仅追加：4 个审计动作枚举 + 1 个旁表文件名 + P3 导出 | `types.ts` / `knowledge/paths.ts` / `knowledge/index.ts` | 双 tsconfig 0 错误 |

> A 影响面：新增 4 个源文件 + 2 个测试文件（知识库累计 12 文件 149 例：P1 73 + P2 52 + P3 24）；既有文件三处纯追加（AuditAction 加 4 个 `kb.egress.*`、KB_FILES 加 `egress`、`index.ts` 加 4 行导出），不动 Memory 主表与既有旁表。双 tsconfig 0 错误。
> B 证据：C1 新装四目标全关、归一化把 auto 降级 preview / require_confirm 恒 true；C2 private/L0 信封/令牌/私钥/绝对路径 100% 拦且 hits 不含原文；C3 preview 全程零 readNote/writeNote、目标 mtime 不变；C4 无 token/错 token/过期/一次性全部拒绝；C5 apply 只追加标记块不覆盖原文、undo 从快照恢复原文与 frontmatter、快照恒 ≤5 版；C6 plan/apply/undo/blocked 四类进 audit 且 detail 不含正文；能力矩阵挡住飞书/Notion/IMA 的 apply。
> C 变异：三处均「变异红灯 → 还原绿灯」且 diff 为空——① 默认 enabled=true → C1 三例红灯；② 去掉 token 过期校验 → C4 过期例红灯；③ undo 不写回原文 → C5 恢复例红灯。
> 未做：P3 只实现 Obsidian 的标记块 POC 写回；飞书/Notion/IMA 仅 preview；`auto` 模式按规格留 P6；真 Obsidian 文件写回需主进程装配 `readNote/writeNote`（内核只留接口）；IPC 与知识库页面仍未接。

## 批次118（2026-12-14）· 知识库接入页落地：按设计稿五页签接真值
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 五页签真实整页：知识库清单/接入概览/提炼规则/补炼与聚合/巡检与裁决 | `src/web/knowledge/KnowledgePage.tsx` + `knowledgePage.css` + `knowledge.html` + `knowledgeEntry.tsx` | `KnowledgePage.test.tsx`（5 例，五页签/四软件/零演示值/真桥调用） |
| 宿主桥类型与浏览器降级：取不到读数写「未取数」，不编造扫描/冲突值 | `knowledge/knowledgeApi.ts` | 同上（浏览器模式用例） |
| 单一 IPC 通道：status/pickDir/sourceCreate/sourcePolicy/scan/ingest，写操作过会话闸门 | `src/electron/knowledgeIpc.ts` + `ipcChannels.ts` + `preload.ts` + `main.ts` | `knowledgeIpc.test.ts`（5 例，status 零副作用/dryRun 不落旁表/缓存消费） |
| 接入壳层连接组导航 + vite 构建入口 | `src/web/shell/views.ts` + `vite.config.ts` + `views.test.ts` + `workspace.test.tsx` | 壳层 83 例全绿（25 项导航契约） |

> A 影响面：新增 3 个源文件 + 2 个测试文件 + 1 个 HTML 入口；既有文件仅 registration 纯追加（IPC 常量、main 注册、preload 暴露、NAV/PAGES/CMDS、vite input、两处 24→25 导航断言）。Memory 主表与 P1–P3 内核零改动。双 tsconfig 0 error。
> B 证据：五页签逐条切换并隐藏面板；清单只列 Obsidian/Notion/飞书/IMA 四家软件，IMA 恒「待复核」；无宿主时源数/文档数/向量均「未取数」，冲突区不显示设计稿示例两条；宿主模式真读 sources/catalog/items/向量统计，试扫→scan(dryRun:true) 且提示未写旁表，确认提炼→ingest 真写主表，分类开关→sourcePolicy 真改策略。
> C 变异：三处均「变异红灯 → 还原绿灯」且 diff 为空——① IMA 状态改「可接入」→ 浏览器降级用例红灯；② 去掉真扫待写缓存 → ingest 用例红灯；③ 删除 NAV 知识库接入项 → views 两例红灯。
> 未做：P4 Notion / P5 飞书仍待 OAuth 人工授权，P7 IMA 接口未验证；跨条目冲突与写回仍属 P6；出站 UI 只展示 P3 规则，未提供 preview/confirm 操作面板；真模型编码器/LLM 未接，L2–L6 不自动补炼。

## 批次119（2026-12-14）· P4 Notion 只读内核 + 知识库接入页导航移位
| 改动 | 代码落点 | 测试 |
|---|---|---|
| Notion 契约：官方 Remote MCP 端点、只读工具白名单、权限拒绝/统计口径 | `knowledge/notionTypes.ts` | `notion.test.ts`（P4-A 4 例） |
| OAuth 令牌信封：注入式加密、fail-closed、密文落 keys/、脱敏、只读 scope | `knowledge/notionAuth.ts` | `notion.test.ts`（P4-B 4 例） |
| MCP 传输抽象 + 只读硬闸 + 并发 2 + 429/5xx 退避重试 + 403 停 | `knowledge/notionMcp.ts` | `notion.test.ts`（P4-A 闸门/限流） |
| 页面映射：external_id=page_id、rev=last_edited_time、层级路径、复用 P1 splitter | `knowledge/notionMap.ts` | `notion.test.ts`（P4-C 5 例） |
| 扫描编排：增量 rev+hash、7/30 删除生命周期、dryRun 零写、游标增量 | `knowledge/notionScan.ts` | `notion.test.ts`（P4-D 6 例，1000页改5页实测） |
| 导航移位：知识库接入从连接组末尾移到「AI 助手接入」与「大模型配置」之间 | `src/web/shell/views.ts` | `views.test.ts` + `workspace.test.tsx`（88 例） |
| 既有文件纯追加：keys 路径 + P4 导出 | `knowledge/paths.ts` / `knowledge/index.ts` | 双 tsconfig 0 错误 |

> A 影响面：新增 5 个源文件 + 1 个测试文件；既有文件仅纯追加（paths 加 keys/keyFile、index 加 5 行导出、views 导航项移位 + test 同步）。Memory 主表与 P1–P3 内核零改动。双 tsconfig 0 error。知识库 13 文件 168 例全绿（P1 73 + P2 52 + P3 24 + P4 19）。
> B 证据：§5A 逐条——只读工具白名单（create/update/delete 在传输层前拒、transport 零调用）、并发 2 + 指数退避封顶、5xx 重试 3 / 403 立即停 / 429 退避成功；token 未装配加密器 fail-closed、密文落盘搜不到明文、过期/无 scope/missing 暂停；external_id=page_id、rev=last_edited_time、层级路径、Markdown 复用 P1 splitter；1000 页首扫后改 5 页 → updated=5/unchanged=995；归档页标 stale 不产 changed；403 不删已有条目；首缺 7 天转 deleted + 墓碑、dryRun 零写。
> C 变异：三处均「变异红灯 → 还原绿灯」且 diff 为空——① guardTool 放行所有工具 → 只读闸门 2 例红灯；② saveToken 明文落盘 → 加密 2 例红灯；③ pageUnchanged 退化为只判 hash → 改5页增量例红灯（正是本次实现期发现并修复的真实缺陷）。
> 未做：OAuth 同意是人工闸门（§13.5），本轮只做信封/传输抽象，`mcp.notion.com/mcp` 真实握手与 safeStorage 装配留宿主层，不伪造已授权；Notion 页面拉取（search/fetch 实调）、P5 飞书、P6 双向、P7 IMA 均未做。

## 批次120（2026-12-14）· P4 宿主层接通（Notion 真能连）+ P5 飞书只读内核
| 改动 | 代码落点 | 测试 |
|---|---|---|
| safeStorage 加密器适配：不可用即 fail-closed，探活给可读原因 | `src/electron/notionCipher.ts` | `notionHost.test.ts`（4 例） |
| 最小 MCP Streamable HTTP 客户端：JSON-RPC + SSE + Mcp-Session-Id + 超时 | `src/electron/notionMcpClient.ts` | `notionHost.test.ts`（7 例） |
| OAuth 全链路：PKCE/state/回环 127.0.0.1/换 token/密文落盘 | `src/electron/notionOAuth.ts` | `notionHost.test.ts`（10 例，含真回环请求） |
| 页面拉取投影：search 列页 → fetch 取正文，容错解析、单页失败隔离 | `src/electron/notionCollect.ts` | 经 IPC 用例覆盖 |
| `kb:invoke` 新增 notionStatus/notionAuthBegin/notionAuthComplete/notionScan | `src/electron/knowledgeIpc.ts` + `main.ts`（safeStorage + shell.openExternal） | `knowledgeNotion.test.ts`（9 例） |
| 飞书契约与令牌：只读 scope、双 token 信封、到期前 5 分钟刷新决策 | `knowledge/feishuTypes.ts` / `feishuAuth.ts` | `feishu.test.ts`（D1 5 例） |
| 飞书调用层：并发 2、429 尊重 Retry-After、5xx 退避 3、401/403 立即停、分页续取 | `knowledge/feishuApi.ts` | `feishu.test.ts`（D5/D7 9 例） |
| 飞书映射：blocks→Markdown（含表格）、external_id=space:node、rev 双取、树深度 20 防环 | `knowledge/feishuMap.ts` | `feishu.test.ts`（D2/D6 7 例） |
| 飞书扫描：增量 rev+hash、403 不算缺失、回收站直删、7/30 删除生命周期 | `knowledge/feishuScan.ts` | `feishu.test.ts`（D3/D4 5 例） |
| 既有文件纯追加：P5 导出 5 行、main 两处装配 | `knowledge/index.ts` / `main.ts` | 双 tsconfig 0 错误 |

> A 影响面：新增 4 个 electron 模块 + 5 个 knowledge 内核模块 + 3 个测试文件；既有文件仅纯追加（index 5 行导出、main 加 safeStorage 导入与两行 deps、ipcChannels 未动）。Memory 主表与 P1–P3 内核零改动。双 tsconfig 0 error。知识库 + 宿主 17 文件 **231 例全绿**（P1 73 + P2 52 + P3 24 + P4 19 + P5 28 + 宿主 21 + Notion IPC 9 + 既有 IPC 5）。
> B 证据：P4 宿主——encrypt/decrypt 往返、密文无明文、不可用即 REFUSING、SSE 只取 data 行、initialize→initialized→tools/call 三次且回传 Mcp-Session-Id、403 保留权限码而真断网才是 network_error、PKCE challenge=sha256(verifier)、授权 URL 不含 secret 与 verifier、state 不符/过期/拒绝/缺 code 全拒且不发网络、回环只监听 127.0.0.1 且非约定路径 404、换 token 失败不产生信封。P5——§6.8 D1–D7 逐条：令牌加密往返且文件无明文、未装配加密器拒存、到期前 5 分钟刷新、refresh 过期必须重授权、1000 节点遍历 10 分钟内且深度闸按子树计数、改 5 篇 updated=5/unchanged=995、只拿元数据保留旧 hash、7 天转 deleted、回收站直删、dryRun 不落盘但回报 stale、403 不计缺失不计 stale 且兄弟节点正常、blocks 八类结构正确、表格按 column_size 切行、2 MiB 截断、429 按 Retry-After 退避、5xx 重试 3 次共 4 调、分页三页取全且上限硬封顶。
> C 变异：三处均「变异红灯 → 还原绿灯」且 diff 为空——① `feishuRevOf` 丢掉 `revision_id` → D6 rev 双取例红灯；② `callFeishu` 5xx 不重试 → D7 重试例红灯；③ `verifyCallback` 去掉 state 校验 → 宿主 2 例红灯。
> 未做：Notion 真实工作区端到端未跑（需用户点一次授权）；Notion MCP search/fetch 返回结构按容错解析，未与官方文档逐字对齐；飞书 OAuth 与 open-apis 实调未接（P5 仍为内核 + 注入式传输）；P6 双向、P7 IMA 未做。

## 批次121（2026-12-14）· P6 双向同步内核 + P7 IMA（证据化接入）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 同步契约：字段归属表、写回闸门常量（前 10 次确认/10s 节流/20 批）、同步基线与任务结构 | `knowledge/syncTypes.ts` | `sync.test.ts`（§7.1 5 例） |
| 三方合并：frontmatter 逐键归属、tags 共享加 `local:` 前缀、标记块合并、行级 hunk 合并 | `knowledge/syncMerge.ts` | `sync.test.ts`（§7.2 6 例） |
| 写回闸门与防环：白名单→暂停→自写环→节流→前 10 次确认→批量上限；`last_write_hash` 命中即跳 | `knowledge/syncGate.ts` | `sync.test.ts`（§7.3 7 例） |
| 旁表 IO：sync.json（基线/任务/补偿）、conflicts.json、4 类 `kb.sync.*` 审计（不含正文） | `knowledge/syncLedger.ts` | 经写回/冲突用例覆盖 |
| 写回编排：plan→confirm（记 plan_hash）→apply（并发保护+快照+回读校验）→undo | `knowledge/syncWriteback.ts` | `sync.test.ts`（7 例，含 E_TARGET_CHANGED / E_PLAN_TAMPERED / verify_failed） |
| 冲突登记与裁决：conflicts.json + 旁车 base/local/external + 暂停/恢复写回 | `knowledge/syncConflict.ts` | `sync.test.ts`（3 例） |
| 删除传播四规则：条目不删源、文档进回收站、外部删标 stale、硬删只记墓碑（cascade 恒 false） | `knowledge/syncDelete.ts` | `sync.test.ts`（5 例） |
| IMA 能力矩阵（证据化）：wiki 正文 220030 denied、note_body unverified、错误码映射 | `knowledge/imaTypes.ts` | `ima.test.ts`（4 例） |
| IMA OpenAPI 调用层：双认证头、200002/220030 不重试、429 退避、5xx 重试 3、分页封顶 | `knowledge/imaApi.ts` | `ima.test.ts`（11 例） |
| IMA 扫描：笔记正文入库、正文不可读计 skipped_no_body 且登记 seen、wiki 只计数不入库 | `knowledge/imaScan.ts` | `ima.test.ts`（8 例） |
| 既有文件纯追加：4 审计动作、sync 旁表名、P6/P7 导出 10 行 | `types.ts` / `paths.ts` / `knowledge/index.ts` | 双 tsconfig 0 错误 |
| 缺陷修复：`revisionsDir` 对含 `:` 的 doc_id 做安全化（Windows 建目录失败） | `knowledge/paths.ts` | `sync.test.ts` 快照落盘例 |

> A 影响面：新增 10 个源码文件 + 2 个测试文件；既有文件仅纯追加（types 4 枚举、paths 加 sync 文件名 + revisionsDir 安全化、index 10 行导出）。Memory 主表与 P1–P5 内核零改动。双 tsconfig 0 error。知识库内核 **255 例全绿**（P1 73 + P2 52 + P3 24 + P4 19 + P5 28 + P6 36 + P7 23），连宿主 35 例共 **290 例**。全量 `npm test` 11 failed / 6101 passed，失败全在既有在途 `AgentOnboard` / `Home` / `overview`（批次前即 `M`，本批零触碰）。
> B 证据：§7 逐条——字段归属（标题/正文/frontmatter 外部、tags 共享、memory 本地）；本地改标题与外部键只进 suggestions、写回文本仍为外部值；tags 本地新增带 `local:` 前缀且外部标签原样保留；标记块双改才冲突、块外正文改动照常保留；`conflicts.json` + 旁车三份原文 + 暂停写回；resolve 后无 open 冲突才恢复；前 10 次无人确认一律 `E_CONFIRM_REQUIRED`（plan 与 apply 两次门都拒）；10 秒节流；批量 21 整批拒；confirm 后目标被改 `E_TARGET_CHANGED` 不覆盖、计划文本被换 `E_PLAN_TAMPERED`；写入后回读不一致记 `verify_failed` + 进补偿且不回滚；undo 按 job_id 恢复原文；删除四规则与 30 天可恢复；100 轮组合「不冲突则两侧改动都在、冲突则 text=null」。P7——知识库正文 `denied/220030`、note_body `unverified`（不冒充可用）、220030/200002 各只调 1 次、5xx 4 次尝试、429 按 Retry-After 成功、缺凭据零网络、分页封顶 truncated、无正文笔记连续两轮读不到也不标 deleted、wiki 元数据只计数不入 catalog、dryRun 零写。
> C 变异：三处均「变异红灯 → 还原绿灯」且 diff 为空——① 取消前 10 次强制确认 → 2 例红灯；② 标记块双改不判冲突 → 冲突例红灯；③ 正文不可读不登记 seen → 「不得当缺失删除」例红灯。
> 未做：P6 端到端未跑（需真 vault + 真云端双端）；E3 的 60 秒无反向写回只做「hash 命中即跳」的单测，未做真实定时观测；E6 的 100 文档批量真实限流未跑；IMA 真凭据调用未跑（Client ID/API Key 需用户生成），`scanImaNotes` 目前吃宿主投影、传输层已备但未接 IPC。

## 批次122（2026-12-14）· 知识库接入全部接真（P4/P5/P6/P7 接线）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 飞书 OAuth 宿主层：state 一次性 + 10 分钟过期 + 只监听 127.0.0.1；v2 token/refresh 解析（顶层与 data 两种） | `electron/feishuOAuth.ts` | `knowledgeCloud.test.ts`（4 例） |
| 飞书 HTTP 与空间采集：wiki spaces → nodes（BFS + 深度 20 + 去重）→ docx 元信息 + blocks → Markdown；403 只标 permission_denied | `electron/feishuClient.ts` | `knowledgeCloud.test.ts`（4 例，假 API） |
| 飞书 op：`feishuStatus`（只读）/`feishuAuthBegin`/`feishuAuthComplete`/`feishuScan`（自动刷新、按空间建档、聚合统计） | `electron/knowledgeIpc.ts` | 同上 |
| 应用级密钥密文存储：`keys/feishu-app.json`（refresh 必须带 app_secret，否则重启后 token 必失效） | `electron/appSecretStore.ts` | `knowledgeCloud.test.ts` 明文断言 |
| IMA 凭据：`keys/ima-default.json` 只存密文、回执只给指纹；缺加密器 fail-closed | `electron/imaCredentials.ts` | `knowledgeCloud.test.ts`（3 例） |
| IMA op：`imaStatus`（含证据化能力矩阵）/`imaKeySave`/`imaScan`（笔记入库、wiki 只计数、200002 只调一次） | `electron/knowledgeIpc.ts` | `knowledgeCloud.test.ts`（5 例） |
| P6 写回接线：计划缓存（正文只在主进程内存）+ doc_id→vault 文件解析 + 标记块写入 + 畸形即登记冲突 | `electron/knowledgeSyncIpc.ts` | `knowledgeSync.test.ts`（9 例） |
| P6 op：`syncStatus`/`syncPlan`/`syncConfirm`/`syncApply`/`syncUndo`/`conflictResolve`；只读 `docs` 供面板列候选 | `electron/knowledgeIpc.ts` / `knowledgeSyncIpc.ts` | 同上 |
| 出站白名单真正可操作：`sourcePolicy` 接受 `egress`（deny/preview/confirm/auto 白名单校验） | `core/knowledge/sourceConfig.ts` / `knowledgeIpc.ts` | `knowledgeSync.test.ts` 白名单例 |
| 云面板（Notion/飞书/IMA）：凭据表单、开始授权/我已完成、扫描、能力矩阵与真实回执 | `web/knowledge/CloudPanels.tsx` | `KnowledgePage.test.tsx`（3 例） |
| 写回与裁决面板：选文档→计划→确认→执行→撤销，冲突四选一裁决，任务/补偿列表 | `web/knowledge/SyncPanel.tsx` | `KnowledgePage.test.tsx`（1 例全链路） |
| 页面接线：四卡改为真面板、Tab4 换成写回面板、出站卡片加按源开关、文案去掉「本版未接」 | `web/knowledge/KnowledgePage.tsx` / `knowledgePage.css` | 页面 9 例 |

> A 影响面：新增 5 个宿主文件 + 2 个页组件 + 2 个测试文件；既有文件为「纯追加或等价改写」——`knowledgeIpc.ts` 新增 12 个 op 与统一时钟、`sourceConfig.ts` patch 加 `egress`、`knowledgePage.css` 追加样式。内核文件（sync*/feishu*/ima*/notion*）零改动。双 tsconfig 0 error；知识库+宿主+页面 **1168 例全绿**（73 文件）。
> B 证据：飞书——授权 URL 不含 secret、app_secret 落盘为密文、state 不符/过期/拒绝全拒、401 → `reauth_required`、access 过期但 refresh 有效时自动换新并标 `refreshed`、节点 403 → `permission_denied` 且 catalog 为空、扫描必须过会话闸门。IMA——无凭据零网络、200002 只调 1 次、请求头真带 clientid/apikey、正文不可读计 `skipped_no_body` 且不入 catalog、知识库正文 220030 在能力矩阵里标 denied。P6——未开写回时 plan 出但 gate 拒（`E_NOT_WHITELISTED`）、开 egress 后 plan→confirm→apply 真写文件且回读 ok、undo 恢复原文且计数回退、目标被别人改过 `E_TARGET_CHANGED` 不乱写、计划失效 `E_PLAN_NOT_FOUND` 不猜文本、标记块不配对登记冲突并暂停该文档、裁决后自动恢复、无条目又不给正文 `no_items`、写操作过闸门。
> C 变异：三处均「变异红灯 → 还原绿灯」且 `diff` 为空——① 白名单恒真 → 白名单用例红灯；② 回调不校验 state → 飞书授权用例红灯；③ IMA api_key 明文落盘 → 4 例红灯。
> 未做：P4/P5/P7 真账号端到端（需用户各授权一次）；IMA 真 Key（需在 agent-interface 生成）；P6 只开 Obsidian 标记块写回，Notion/飞书/IMA 写回仍未开（`not_writable_target` 明确拒绝）；`auto` 档未提供无人值守调度。

### 批次122 补充（2026-12-14 22:0x）· 显示层纠偏
| 改动 | 代码落点 | 验证 |
|---|---|---|
| Tab0 KPI 去掉硬编码 `v={1}`「待复核 · IMA 未验证」，改事实四格：软件 4 / 已接通 4（说明写「代码通路已接通，真账号端到端待授权」）/ 需授权一次 3 / 云端写回「未开」 | `web/knowledge/KnowledgePage.tsx` | 页面 9 例 + check:no-demo |
| 过期否定断言清除：表格 foot「本版只交付 P1–P3」、banner「本版未接」、IMA `how`「未验证前不做承诺」、飞书 foot「之后再接」 | 同上 | 同上 |
| 写回口径纠正：挂载目录「禁止写入 / P1–P3 均不写 vault」→「仅标记块可写，须出站显式开启」；「不自动回流」→「只改标记块，不整篇覆写」 | 同上 | 同上 |

> 结论：接线完成后仍有「否定式断言」留在显示层，`check:no-demo` 只拦假数值与 dash 占位、不拦此类过期文案——门禁绿不等于页面说真话。本轮清零后，页面四家均指向真 op，云端写回与 auto 调度仍明确标「未开」。

## 批次123（2026-12-14）· 知识库页宿主桥修复（iframe 三态）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| `kbInvoke` 补齐第三态：native 直连 / **bridge 走消息桥** / none 如实降级；旧实现只看 `__ELECTRON__`，而壳层中心区是同源 iframe（preload 只在主 frame 执行）→ 页面嵌在桌面壳里仍回「未连接桌面宿主」 | `web/knowledge/knowledgeApi.ts` | `knowledgeApi.test.ts`（4 例） |
| 宿主桥新增 `knowledge:invoke` 方法：加进 `HostMethod` 与 `CHANNEL_TO_NATIVE`（→ `['knowledge','invoke']`），并列入 `LONG_TASK_METHODS`（全量扫描数分钟，3 分钟窗口会误报「已受理但没返回」） | `desktop/hostBridge.ts`（纯追加 3 处） | `hostBridge.test.ts` 27 例仍绿 |

> A 影响面：新增 1 个测试文件；`hostBridge.ts` 仅纯追加枚举项、映射项、长任务表项，既有 27 例全绿；`knowledgeApi.ts` 改写 `bridge()` → `nativeBridge()` + 三态分支，导出签名不变。双 tsconfig 0 error；知识库 13 例 + 桥 27 例全绿。
> B 证据：native 直连不走桥；iframe 内 `hostCapability()==='bridge'` 时 `hostCall('knowledge:invoke', [op, payload])` 且 op 在前；桥抛错回 `bridge_error` 并保留原人话；纯浏览器回 `host_unavailable` 且零调用。
> C 变异：① 删 bridge 分支 → 2 例红灯；② 参数顺序反转 → 1 例红灯；③ 映射指向不存在方法（`invokeTypo`）→ **27 例不红，如实记为单测不可观测**（`callNative` 需真实 `window.api`；运行时会抛「宿主能力缺失: window.api.knowledge.invokeTypo」，非静默）。全部还原后 `diff` 空。
> 未验证：打包版运行态（需重打包 + 桌面会话）；iframe 内真实点击仍未在本次复现环境里跑过。

## 批次124（2026-12-14）· 知识库 A/B/C 三处接线（未运行显示 / 向量编码 / L2–L6 补炼）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| A：真扫成功回写**每源** `cursor.scanned_at`（新增 `touchSourceScan`），页面「最近扫描」列不再恒显「未运行」；旧库无该字段时只有单源才回退全局 `last_scan_at`，多源不猜 | `core/memagent/knowledge/sourceConfig.ts`、`scanner.ts`（收尾提交后一次）、`web/knowledge/KnowledgePage.tsx` | `knowledgeIpc.test`（A 例：试扫不回写 / 真扫回写） |
| B：宿主真接向量编码——`syncKbVectors` 桥接 `chunks.jsonl`→`chunks.sqlite.db` + `drainPendingChunks` + 统计回执；scan（真扫）与 ingest 后各调一次；没有 dense 后端只桥接不写向量 | 新增 `electron/knowledgeVector.ts`、`knowledgeIpc.ts`（scan/ingest 回执新增 `vectors`）、`main.ts`（注入 `kbEmbedder`） | `knowledgeVector.test.ts`（5 例）、`knowledgeIpc.test`（B 例） |
| 严格 embedder：内核 provider 静默降级成 hash 时**抛错**，该批记 failed，绝不让降级向量写进 `bge-m3-int8` 口径 | `electron/knowledgeVector.ts` | `knowledgeVector.test`「降级」例 |
| C：提炼后把新条目并入既有 L2–L6 补炼队列（不再等下次重启的存量入队）；`status` 出 `refine{engine_usable,queue_pending,queue_enabled,cap_enabled,cap_rows,day_rows}`，页面 banner / Tab3 / 额度卡按真值渲染 | `knowledgeIpc.ts`（`refineEnqueue`/`refineStatus` 依赖）、`main.ts`（接 `enqueueRows`/`loadRefineQueue`/`llmGateway.usable()`）、`KnowledgePage.tsx`、`knowledgeApi.ts` | `knowledgeIpc.test`（C 例）、`KnowledgePage.test.tsx`（2 例） |

> A 影响面：新增 1 宿主模块 + 2 测试文件；内核只在 `scanner` 加一处回写、`sourceConfig` 纯追加一个导出函数；双 tsconfig 0 error；`check:no-demo` 637 文件 / 26 判据 / 白名单 0；本轮改动文件 oxlint 0 error。
> B 证据：无后端 → `reason=no_embedder`、`ready=0`、`pending>0`；有后端 → `stats.vectors>0`、`listReady` 与 `ready` 同数、`vec.length=1024`、二次同步不重嵌（`embedded=0`）；降级/维度不符 → `failed>0` 且 `vectors=0`。
> C 变异：① 去掉 `touchSourceScan` → A 例红；② 去掉降级拦截 → 降级例红；③ 去掉 `enqueueRefined` → C 例红；④ 不跑 `drainPendingChunks` → 4 例红。全部还原后三个文件 `sha256` 与变异前逐字节一致、28 例回绿。
> 未做：检索侧接线（`KbSearchEngine` 常驻 + 召回真走分块）是下一步；全量 11 例红是**既有未提交的「首页四卡→五卡」改动**（`coreHome` 注释已写五卡、`coreHome.test`/`onboardGains` 断言仍写四卡），与本批次无关，已归因未修。

## 批次125（2026-12-15）· 回显今日段改累计消费 + 「最近召回」清除问号脏行
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 回显摘要今日段由「今日净省(虚拟)」改为「📅 今日消费」（今日真实注入合计，与「本次注入」同口径，天然单调）；未设单价时 token 仍报真值（回落 `rollup.today_injected_tokens`），不再补 0 | `core/memagent/recallInsight.ts`（`RecallMoneyBlock.injected_tokens` + `buildRecallHint.todaySavePart`） | `recallInsight.test.ts`、`phase5FHonesty.test.tsx`、`mcpHttp.test.ts` |
| 「最近召回」三处读取口（最近一次 / 时间线 / 历史）统一排除 `client=reflect_shadow` 内部抽样与连续问号/编码损坏查询，抽成本层 `isNoiseRecallDetail` | `web/retrieval/coreEngine.ts`；`web/overview/OverviewPage.tsx`（双保险过滤） | `coreEngine.realdata.test.ts`（新增 1 例） |
| 从源头断开自放大：反射抽样候选剔除 shadow 自己发的召回与只剩问号的损坏查询；首页摘要同样排除 | `core/memagent/reflectionShadow.ts`、`core/memagent/homeDigest.ts` | `reflectionShadow.test.ts`、`web/Home/__tests__/coreHome.test.ts` |
| 回显契约/MCP 指令/效果图同步新口径 | `AGENTS.md`、`specs/recall-echo-contract.md`、`specs/tasks/ECHO-LOOP-V2.md`、`specs/已知边界台账.md`、`core/memagent/mcpSchema.ts`、`designs/echo-loop-v2-agents/*` | `code:index --check` |

> A 影响面：内核 3 文件 + 渲染 2 文件 + 4 个测试文件；回显数字口径只改「今日段」取值来源，`display.echo`/卡片汇总/明细页字段一个未删；`isInternalRecallAudit` 为纯函数扩展，既有调用方语义不变（旧账只计次数并告警）。
> B 证据：默认 rollup 今日注入 900t → `📅 今日消费 900t（¥0.009）`；无 rollup → `0t`；单价缺失 → `30t（不可核算）`（token 仍真值）；今日消费恒 ≥ 本次注入；脏行（`client=reflect_shadow` / `??? B ?? ??`）在最近一次/时间线/历史三处均取不到，真实中文查询照常返回；真实账本今日 24 次 / 29,641t 与文档示例一致。
> C 变异：① 把 `todaySavePart` 改回 `?? 0` → `recallInsight.test` 断言 30t 该例红灯；② `isNoiseRecallDetail` 直接 `return false` → 新增「shadow/问号不进三处」例红灯；③ `reflectionShadow` 候选过滤去掉 `client !== 'reflect_shadow'` → 抽样自放大用例红灯；全部还原后测试回绿、`git diff` 仅含预期改动。

## 批次126（2026-12-15）· ECHO-LOOP v2 / E0：回执协议 ERP-1 + 能力档案 ACP-1
| 改动 | 代码落点 | 测试 |
|---|---|---|
| ERP-1 签发：回执 = recall 审计的函数（`receipt_id=rcp_<sha256(recall_id)[:32]>`、`hits_digest` 由 `mem_id@version` 排序哈希），服务端不建「已签发表」，重启后可复算、不可伪造；2h TTL | 新增 `core/memagent/echoReceipt.ts`；`mcpRecall.ts`（`display.receipt`） | `echoReceipt.test.ts`（10 例） |
| ERP-1 消费：幂等键 `(receipt_id,kind,payload_hash)`；过期 / 跨项目 / 未知一律零写入；载荷白名单只认 `answer_hash`/`overlap_bits`/`score`，回答原文永不落审计 | `echoReceipt.ts`、`mcpHttp.ts`（`POST /recall/:id/receipt`，Bearer 鉴权 + Origin 闸门） | `echoReceipt.test.ts`、`echoReceiptHttp.test.ts`（5 例） |
| 回执通道：stdio 桥接在召回后记住回执 id + recall_id，后续 `tools/call` 注入 `X-Memagent-Receipt/-Recall/-Session/-Turn`，服务端记一次 `turn_continued`（S9 前半，幂等） | `electron/mcpBridgeScript.ts`、`mcpHttp.ts` | `echoReceiptHttp.test.ts`、`mcpBridgeScript.test.ts` |
| ACP-1 能力档案：声明头 `X-Memagent-Capabilities`（逗号能力串或 JSON）> 档案（active）> 实测 > 种子 > 保守默认；判档改由 `resolveEchoProfile` 薄封装旧 `recallDisplayMode`（ACP-2 逐字一致）；越权字段（`can_delete` 等）一律剥离并告警 | 新增 `core/memagent/echoProfile.ts`、`mcpRecall.ts`、`mcpHttp.ts`、`main.ts`（传 `dataRoot`） | `echoProfile.test.ts`（12 例） |
| 档案持久化：`<数据根>/config/agent-profiles/<client_id>.json`（原子写 0600，变更留 `.prev.json`），`dataLayout` 登记目录归类、不进迁移白名单 | `echoProfile.ts`、`shared/dataLayout.ts` | `echoProfile.test.ts`（ACP-6） |
| 配置：`growth:v1.echo`（`receipt_mode`/`agent_profile`/`echo_style`/`projection`/`explore_ratio`/`lifecycle_auto`/`profile_derive`），默认按方案 §6.3；逐字段回落 | `shared/growthConfig.ts`、`web/growth/coreGrowth.ts`、`core/memagent/regression.ts` | `growthConfig.test.ts`（3 例） |
| 审计与标签：新增 `echo_receipt` / `echo_profile_decision` / `coverage_gap` / `echo_utility_snapshot` / `echo_action` 五动作；审计页与日志页补中文标签；成员写入白名单同步 | `core/memagent/types.ts`、`web/audit/{types,logic}.ts`、`web/logs/labels.ts`、`shared/storageMutationAuth.ts` | 既有审计页测试 + 源码锁 |

> A 影响面：新增 2 个内核模块 + 3 个测试文件；`recallDisplayMode` 改为纯函数薄封装（签名/输出不变，`mcpHttp` 86 例全绿）；`display` 仅新增 `receipt` 字段，既有字段一个未删；双 tsconfig 0 error；本轮改动 16 文件 oxlint 0 error；索引 `--write` 后 `--check` 通过。
> B 证据：真实 HTTP 起服 → 声明 `fold` 的未知客户端拿到 `bubble-details` 与 `rcp_…` 回执；`POST /recall/<recall_id>/receipt` 首次 `accepted`、重复 `duplicate` 且审计只有 1 条；`answer` 原文不出现在审计；错误令牌 401 且零写入；桥接头连续两次调用只记 1 条 `turn_continued`。
> C 变异：① 去掉幂等键比较 → 3 例红灯；② 去掉过期判断 → V2-2 红灯；③ 去掉声明优先级 → ACP-1 两例红灯；全部还原后 4 文件 61 例回绿、`git diff` 无变异残留。
> 未做（有意）：方案 §4.7 的「只读回执收件箱」侧栏顺延到 E6（与看板一起做，避免两次改页面）；`agent_profile` 的实测采样（observed→verified）只留结构位，样本积累在 E1/E2 接入。

## 批次127（2026-12-15）· ECHO-LOOP v2 / E1：信号 v2（S9–S13）+ 回执消费 + 影子对账
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 信号表扩到 S9–S13：S9 同会话继续 +1（自证）、S10 3 轮内纠正 −3（强负）、S11 会话收尾 +0.5（自证）、S12 跨 Agent 24h 复用 +2（独立）、S13 未嫁接覆盖 −1；自证护栏扩为 S1/S2/S9/S11，独立正向 S3/S5/S12 | `core/memagent/autoFeedbackPolicy.ts` | `autoFeedbackPolicy.test.ts`（权重/护栏/S10 文本规则） |
| 回执消费：`echo_receipt` 审计按 kind 折算信号（cited→S1、detail_view→S5、turn_continued→S9、session_end→S11、downstream_overlap→S13、correction→S10）；整次召回级信号（明细页/继续/收尾）未指明 cited 时扇出全部命中，S1/S10/S13 不扇出不猜；同码与旧路径（implicit 事件 / auto_feedback_signal）去重不重复计分 | `core/memagent/autoFeedback.ts` | `autoFeedbackPolicy.test.ts`（5 例端到端）、`echoSignalE2E.test.ts`（真 HTTP） |
| S12 跨 Agent：同一 (recall, mem) 在 24h 内被**不同 client 标识**的后续召回命中即计分（`detail.client` 来自 8204 请求头/会计合并） | `autoFeedback.ts` | `autoFeedbackPolicy.test.ts`（S12 例） |
| S10 采集：Stop 钩子按最近 3 条用户消息检测纠正短句，归因到被纠正回答的 `[n]`（无 [n] 且仅一条命中才归它，否则不猜），POST `kind=correction`；同时把引用写成 `kind=cited` 回执（与 feedback 工具双写、服务端幂等） | `electron/host-hooks/auto_feedback.mjs`、`core/memagent/echoReceipt.ts`（新增 kind） | `echoSignalE2E.test.ts`（correction 幂等） |
| 影子对账：`reconcileAutoFeedback` 逐 (recall, mem) 对照自动裁决与显式 confirm/reject，无对照时 `agreement=null`（不可核算，不补 0），只读 | `autoFeedback.ts` | `autoFeedbackPolicy.test.ts`（对账 3 对 2 一致 / 空账不可核算） |

> A 影响面：内核 3 文件 + 1 宿主钩子 + 2 测试文件；`AutoSignalCode` 扩枚举、权重表与三个护栏数组同步；旧判档/回执输出未改；双 tsconfig 0 error；本轮改动文件 oxlint 0 error；全量 vitest 回归。
> B 证据：真实 HTTP 起服 → 召回拿 `display.receipt` → POST `correction{Receipt,cited:[1]}` → `runAutoFeedbackPolicy(force)` 落 `auto_feedback_decision(decision=candidate, signals.S10.count=1)`；重复 POST 回 `duplicate`、审计仍 1 条、再跑候选 0；S12 例：qoder 召回 + 24h 内 workbuddy 召回同一条 → 前一次判 confirm。
> C 变异：① 从 `STRONG_NEGATIVE_SIGNALS` 删 S10 → 3 例红灯（含真 HTTP 例）；② 从 `INDEPENDENT_POSITIVE_SIGNALS` 删 S12 → 2 例红灯；全部还原后绿。
> 未做（有意）：S11/S13 的**签发端**（session_end / downstream_overlap）留到 E4/E5 写入与会话收尾接线；E1 只保证「有回执就计分」，无回执时沿用旧路径；`detail_view` 签发端仍走明细页原 `auto_feedback_signal` 通道。

## 批次128（2026-12-15）· ECHO-LOOP v2 / E2：效用分 + 有界重排 + 探索流量

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 效用分纯函数：`tanh(Σ w_i·0.5^(age/14)/6)`，独立信号 <3 条恒 0；EWMA `0.9×prev+0.1×now` 单次 ≤0.1；排序加分 `0.03×ewma` 封顶 ±0.03；降档仅 `≤−0.6` 且独立样本 ≥5、升温仅 `≥+0.5` 且 ≥5；locked/pinned 只升不降；archived/dormant 永不动 | `core/memagent/echoUtility.ts`（新增） | `echoUtility.test.ts`（17 例：门槛/半衰/保险丝/裁决矩阵） |
| 信号采集：从审计按记忆累计 S1/S2/S3/S5/S7/S8/S9/S10/S11/S12/S13（回执扇出规则与 E1 同口径；未指明 cited 的 correction 不猜） | `echoUtility.ts` | `echoUtility.test.ts`（采集归属/S2/S12） |
| 投影执行：shadow 只写 `echo_utility_snapshot`（projected=false）；active 才迁移冷热；7 天累计变化 ≤0.3，超限记 guarded 且本轮不移动（同窗口只写一条）；同一记忆快照 ≥24h 一条（召回链路 10 分钟一轮不刷行）；5% 探索按 `sha256(recall_id)` 取模 | `echoUtility.ts`、`core/memagent/mcpRecall.ts`（召回后旁路） | `echoUtility.test.ts`（off/shadow/active、guarded、同日不重复、长期升温） |
| 召回排序接线：`echo.projection='active'` 时 `score + 0.03×ewma`，探索轮不加并写 `utility_projection{explore:true}`；shadow/off 不读快照、一分不改 | `core/memagent/agent.ts` | `echoUtility.test.ts`、`regression.test.ts` |
| 冷热接线：`runForgettingCycle` 新增可选 `utility` 提示（utility 裁决优先；14 天内 utility 升温过的条目不被年龄口径降回 cold）；decay cron 只在 active 时传入 | `core/memagent/forgetting.ts`、`electron/main.ts` | `echoUtility.test.ts`（升温 + 防抖 + 无提示逐字不变） |

> A 影响面：内核 4 文件 + 主进程 1 文件 + 2 个测试文件（新增 1）；`ForgettingOptions` 新增可选字段，旧调用方不传即与改造前逐字一致；`growth:v1.echo.projection` 默认 shadow（只写快照不改排序）；双 tsconfig 0 error；改动文件 oxlint 0 error；索引已刷新。
> B 证据：shadow 真账本投影 → 快照 1 条 `projected:false`、记忆 decay_class 不变；active 同 7 天窗口连续投影到第 4 次转 `guarded:true/projected:false`，累计变化 ≤0.3；同日 10 分钟重复投影 `written=0`；跨 8 天窗口反复补正信号 → cold 记忆升 warm 且 `moved:'up'`；不给 utility 提示的遗忘环仍按年龄把 hot 降 warm（逐字不变）。运行时：新包启动后 HTTP 召回 200，`echo_utility_snapshot` 行数 720 → 720（24h 节奏生效，未再刷行）。
> C 变异：① 去掉「独立信号 <3 恒 0」→ 自证-only 用例红灯；② 去掉 EWMA 单次钳制 → 保险丝用例红灯；③ 让 locked 参与降档 → 受保护用例红灯；④ 去掉 7 天变化上限（guarded 恒 false）→ guarded 用例红灯；全部还原后绿。
> 未做（有意）：`echo_utility_snapshot` 的回滚执行器（按 request_id 反写）留到 E4 `lifecycle_op(action='undo')`；utility 曲线看板留 E6；投影读取窗口 30 天，更老信号权重 <6% 不再参与（按 §5.2 半衰口径）。

## 批次129（2026-12-15）· ECHO-LOOP v2 / E3：六态回显 + glance-v2 文案

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 六态判定纯函数 `classifyEchoState(result, now, {memories, degradedReasons})`：优先级 `degraded > conflict > stale > verify > ok > empty`；stale = 年龄 ≥2×半衰期且最后一次引用 ≥30 天（无 `last_access_time` 按创建时间）；verify = top1 <0.72 / evidence_thin / top1 confidence <0.4；拿不到记忆元数据时 stale 与置信度判据不参与 | `core/memagent/recallEchoState.ts`（新增） | `recallEchoState.test.ts`（六态 + 优先级 + 缺数据不猜） |
| 状态后缀与降级注记单一真源：`echoStateSuffix` 只给 verify/conflict/stale 出（待核 N）/（冲突 N）/（过时 N）；`withEchoDegradedNote` 把「降级：原因」并进模式段括号 | `recallEchoState.ts` | `recallEchoState.test.ts` |
| 回显开关 `growth:v1.echo.echo_style`（classic 缺省 / glance-v2）：glance-v2 七段同源同序、去掉行首 ▶、命中段带状态后缀、快照写 `state`；classic 不判六态、不写 state，行与快照哈希逐字不变 | `core/memagent/recallInsight.ts`（`buildRecallHint` 第 5 参、`buildRecallEchoSnapshot` 第 5 参、`RecallEchoSnapshot.state`、`RecallHint.state`） | `recallEchoState.test.ts`（V2-4 七段顺序 / V2-12 classic 同哈希） |
| 明细页状态条：只有 glance-v2（`hint.state` 存在）追加「· 状态 可信/待核/…」；classic 状态条逐字不变 | `recallInsight.ts` | `recallEchoState.test.ts`（明细页双向断言） |
| 接线：召回时先读 echo 配置 → 传 `echoStyle` + 全部记忆元数据 → `display.state`（classic 恒 null）；工具描述补六态字段说明 | `core/memagent/mcpRecall.ts`、`core/memagent/mcpSchema.ts` | `recallEchoState.test.ts`（runRecallTool：默认 null + glance-v2 非 null 且与 echo 同源） |

> A 影响面：内核 4 文件（新增 1）+ 1 个测试文件（新增）；`buildRecallHint` / `buildRecallEchoSnapshot` 只加可选末参，旧调用方（含全部既有测试）不传即与改造前逐字一致；`display` 只新增 `state` 字段，不改既有字段；双 tsconfig 0 error；改动文件 oxlint 0 error。
> B 证据：真账本 HTTP 召回（classic 默认）`display.state=null`、行首仍 ▶、快照无 state 键；glance-v2 同 query 下 `display.state` 与 `display.echo.state` 同源、行首 ⚙、命中段出现（待核 N）；明细页状态条只在 glance-v2 出现。
> C 变异：① 把 empty 判到 stale 之前 → 优先级用例红灯；② 去掉快照 `state` 写入 → glance-v2 快照用例红灯；③ 让 evidence_thin 不进 verify → 证据不足用例红灯；全部还原后绿。
> 未做（有意）：参数页暂无 `echo_style` 开关（E6 看板/参数页再暴露，现有配置读写已就绪，默认 classic 不改变用户可见输出）；`degraded` 只认本次结果里可证的预算熔断/深度守卫 + 调用方显式原因——recall 不读 L0，故「L0 未解锁」不会凭空出现在回显里。

## 批次130（2026-12-15）· ECHO-LOOP v2 / E4：T0/T1 自动执行 + system:auto + undo

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 风险分档 `autoTier(action)`：`trust_adjustment`=T0（只改 confidence，可逆）；`archive/merge/quarantine`=T1（可恢复）；其余（delete/L0/解除 locked·pinned/跨项目/派生记录 revoke…）=T2 永不自动；`isAutoExecutable` 是唯一判据 | `core/memagent/lifecycleAuto.ts`（新增） | `lifecycleAuto.test.ts`（V2-8 分档矩阵） |
| T0 即时 / T1 影子后自动：总闸 `mode` 为 off 时零 I/O；shadow 只写影子决策；active 时 T1 **首次只落影子**（`shadow_until = now+24h` + rollback_plan），满 24h 才执行，缺影子永不执行 | `lifecycleAuto.ts`、`mcpRecall.ts`（`mode='active'` 时旁路触发，动态 import 避开循环依赖） | `lifecycleAuto.test.ts`（V2-7 首轮不执行 / 12h 等待 / 25h 执行；t1=shadow 永不动） |
| `system:auto` 签名身份：复用 `lifecycleApproval` HMAC（subject=`system:auto`），无密钥 → `approval_key_unavailable` blocked，绝不无签名执行 | `lifecycleAuto.ts` | `lifecycleAuto.test.ts`（审计带 approval_subject/signature_status；无密钥 blocked） |
| 限额：单项目 24h ≤20 个动作、影响面 ≤ `floor(项目记忆数×2%)`、同一记忆 24h 一次、同类动作 7 天一次；locked/pinned/墓碑/L0 待迁移一律 blocked；同一提案同一原因 24h 只写一条 blocked 审计 | `lifecycleAuto.ts` | `lifecycleAuto.test.ts`（quota / impact=0 / memory_cooldown / protected） |
| 每个动作带 `rollback_plan {due_at, undo_until, baseline, restore_patch}`，只回滚本层改过的元数据字段 | `lifecycleAuto.ts` | `lifecycleAuto.test.ts`（due/undo_until/restore_patch 逐项断言） |
| 撤销：`lifecycle_op(action='undo')` 管理员专属 → 按审计 rollback_plan 做 version+1 逐字节恢复；重复撤销 `already`、超窗口 `expired`、缺计划/受保护/CAS 失败如实 blocked | `mcpLifecycleTools.ts`、`lifecycleAuto.ts`（`undoAutoAction`）、`mcpSchema.ts` | `lifecycleAuto.test.ts`（恢复 confidence/版本、already/not_found、非管理员拒绝） |
| 到期验证：`due_at` 到期且期间无 S10/无再次 reject/无撤销 → 写 `verified`；有负向信号 → 自动回滚（`rolled_back`） | `lifecycleAuto.ts`（`verifyDueAutoActions`） | `lifecycleAuto.test.ts`（verified / correction 回滚两条） |

> A 影响面：内核新增 1 文件 + 3 文件接线（mcpLifecycleTools / mcpRecall / mcpSchema）+ 1 个测试文件（14 例，新增）；`lifecycle_op` 只扩 `undo` 分支，既有 plan/approve/apply/outbox 语义一行未改；`mcpRecall` 只在 `echo.lifecycle_auto.mode='active'` 且有数据根时旁路触发（默认 shadow 不产生任何写入），动态 import 避开 `mcpRecall ↔ lifecycleProposal` 静态循环；双 tsconfig 0 error、改动文件 oxlint 0 error；全量 `vitest run --coverage` 497 文件 / 6281 例全绿。
> B 证据：`runLifecycleAuto` 真账本路径——off 时记忆与审计条数逐字节不变；T0 两次显式 reject 的记忆 confidence 0.50→0.45、version 1→2，`echo_action` 审计 `approval_subject=system:auto / signature_status=signed / rollback_plan.due_at=now+7d`；T1 冷记忆首轮只落 `shadow`（`shadow_until=now+24h`）且 decay_class 仍 cold，25h 后 `archive` 生效 version+1、正文不变；undo 后 confidence 回到 0.50、version+1；到期无负向写 `verified`，插入 correction 回执后自动回滚并恢复原值。
> C 变异：① 去掉 `mode='off'` 短路 → off 零写入用例红灯；② 跳过 T1 影子判断（首次即执行）→ 影子用例红灯；③ 去掉同一记忆 24h 冷却 → 冷却用例红灯；全部原样还原后 29 例绿。
> 未做（有意）：派生记录类动作（refresh/supersede/revoke）仍只走人工 approve/apply（自动层 T2）；自动动作暂不进 outbox（即时执行 + 审计流水即可回溯，outbox 仍服务人工 apply）；`mode` 默认 shadow、t1 默认 shadow，需显式改 active 才生效；看板与回执收件箱留 E6。

## 批次131（2026-12-15）· ECHO-LOOP v2 / E5：睡眠闭环 + 复活 + 冲突候选

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 睡眠闭环 `runSleepCycle(storage, input)`：八步顺序固定——① 回执补偿（过期未回执 → `coverage_gap`，同日幂等，单轮上限 200）② utility 重算（复用 `refreshUtilityProjection`，off 跳过）③ T1 合并/归档 + ⑧ 到期验证/回滚（复用 `runLifecycleAuto`，同源判定）④ 冲突只出候选（`echo_action status=candidate, tier=T2`，按 conflict_id 7 天去重）⑥ 复活 ⑦ GC 演算（`coreGc dry_run=true`） | `core/memagent/sleepCycle.ts`（新增） | `sleepCycle.test.ts` |
| 三个总闸（回执/投影/自动层）全 off → 整轮零 I/O、零审计；单步失败不阻断后续步骤，错误汇总进 `report.error`；每轮写一条 `sleep_cycle` 汇总审计 | `sleepCycle.ts`、`types.ts`（新增审计动作 `sleep_cycle`） | `sleepCycle.test.ts`（off 零写入 + 汇总审计字段） |
| 复活（§7.3）：archived/dormant 被冷层补查命中（`sim ≥0.8`）且词面重合 ≥2 → `warm`（version+1，只改 decay_class/last_access_time）；locked/pinned/墓碑不复活；shadow 只写 `resurrect_shadow`；30 天内复活 2 次且独立信号 <3 → `resurrect_rearchived` 并冷却 30 天 | `sleepCycle.ts`（`detectResurrectionCandidates` / `decideResurrection` / `runRevival`）、`agent.ts`（recall 审计新增 `cold_backfill:[{mem_id,sim}]`） | `sleepCycle.test.ts`（active 真回温 / shadow 不动 / 抖动冷却 / 三门槛纯函数） |
| 冲突候选：复用 `detectConflicts`，只写候选不写 `superseded_by`；`auto_supersede_eligible` 仅作标注（新者 confidence ≥0.85 且旧者 30 天未引用），真正落定仍属 T2 人工裁决 | `sleepCycle.ts`（`recordConflictCandidates`） | `sleepCycle.test.ts`（候选写入 + 记忆不变 + 7 天去重） |
| 调度接线：`SCHEDULE_TASKS` 新增 `sleep`（每日 03:00，与 decay 02:00 错开）；`main.ts` 新增 `runSleepTask`，真实执行写 `schedule_run`；`MAM_FORGETTING_DISABLED=1` 同停 decay/archive/sleep | `shared/growthConfig.ts`、`electron/main.ts`、`web/growth/types.ts` | `growthConfig.test.ts`（五项真源）、`scheduleRuns.test.ts`（页面调度项） |

> A 影响面：内核新增 1 文件 + 既有接线 3 文件（types / agent / main）+ shared 1 文件 + web 类型 2 文件 + 测试 4 文件；`agent.ts` 只新增 `cold_backfill` 审计字段（不改召回、不参与预算）；`runLifecycleAuto` / `refreshUtilityProjection` 一行未改；双 tsconfig 0 error；改动文件 oxlint 0 error；全量 `vitest run` 498 文件 / 6292 例绿。
> B 证据：InMemoryStorage 真账本路径——三总闸 off 时记忆与审计条数逐字节不变；过期未回执召回写入 `coverage_gap{reason:expired, recall_id}` 且第二次运行不重复补；冷记忆首轮只落 `echo_action shadow`（`shadow_until=now+24h`），25h 后 `archive` 生效 version+1、正文不变；archived 记忆被 `cold_backfill sim=0.91` 命中后变 `warm`（version+1、正文不变、审计 `observe_until=now+7d`）；shadow 档只写 `resurrect_shadow` 不改记忆；两条极性相反记忆只写 `candidate` 审计、version 不变。
> C 变异：① 把 `RESURRECT_MIN_SIM` 除以 2 → sim 门槛用例红灯；② 去掉词面重合门槛 → 重合用例红灯；③ 去掉三总闸全 off 短路 → off 零写入用例红灯；全部原样还原后 11 例绿。
> 未做（有意）：冲突自动裁决（`superseded_by` 落库）仍属 T2 人工；周日夜进化轮/反事实评估沿用既有 `self_growth` 调度，未在睡眠轮重复；看板/KPI 与回执收件箱留 E6。

## 批次132（2026-12-15）· ECHO-LOOP v2 / E6：回显闭环看板

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 看板新增 `echoLoop` 区块：ERP-1 十项 KPI（回执覆盖率 24h / 零点击标签占比 / 独立信号占比 / 重问率 / 纠错率 / 净化吞吐 7 天 T1 / 自动回滚率 / 误伤 / 复活成功率 / 审计日增体积），全部从真实审计现算，分母 0 一律 `unavailable` + 原因 | `web/feedbackLoop/metrics.ts`（`buildEchoLoopBoard`） | `echoLoopBoard.test.ts` |
| 六态分布：只认 `echo_state` 行（glance-v2 判态时由 `mcpRecall` 记一行；classic 不写、不补零），按 state 聚合 | `mcpRecall.ts`、`types.ts`（新增审计动作 `echo_state`）、`metrics.ts` | `echoLoopBoard.test.ts` |
| 动作流水：`echo_action` 最近 50 条（T0/T1/T2 的 applied/shadow/blocked/candidate），带 `undo_until`；页面「回显闭环」页签对 applied 且未过期行给「撤销」按钮，调 `lifecycle:op action=undo` | `metrics.ts`、`FeedbackLoopPage.tsx`、`lifecycleOpApi.ts`（`undoLifecycleAction`） | `echoLoopBoard.test.ts`（流水/撤销窗口） |
| 误伤口径落地：`rollback_plan.baseline` 增记动作前 `locked/pinned`，看板据此实测「受保护记忆被自动改动」条数（目标 0，无 applied 时不可核算） | `lifecycleAuto.ts`（`buildRollbackPlan`） | `echoLoopBoard.test.ts` |

> A 影响面：内核 2 文件（mcpRecall 只加一条旁路审计；lifecycleAuto 基线只加两个布尔字段）+ 看板 4 文件；`buildFeedbackLoopSnapshot` 新增字段（既有字段一行未改）；双 tsconfig 0 error；改动文件 oxlint 0 error + 全仓既有 4 error（chunkStore/feishuApi/designs test）不属本批；`test:gate` 4 分片全绿，`test:coverage` 499 文件 / 6299 例绿；索引 650 源码文件 `--check` 通过。
> B 证据（InMemoryStorage 真审计）：30 天窗口 2 召回 + 1 消费 → 回执覆盖率 50%；自动 confirm 2（含 1 条 S5）+ 人工显式 1 → 零点击 66.7% / 独立 50%；applied 3（含 1 条 T1、1 条 baseline.locked）+ rolled_back 1 → 回滚 33.3% / 误伤 1 / T1 吞吐 1；40 天前 resurrect 且仍 warm → 复活成功率 100%，不足 30 天 → unavailable；空账本十项全部 `value=null quality=unavailable`（含原因）。
> C 变异：① 分母 0 改返回 0/actual → 空账本用例红灯；② 误伤判据改成恒 false → 误伤用例红灯；③ 流水 `undo_until` 恒 null → 撤销窗口用例红灯；全部还原后 9 例绿。
> 未做（有意）：回执收件箱侧栏与「用户/项目画像」落表仍留后续；画像开关默认关（`profile_derive=false`），不做隐式生成。

## 批次133（2026-12-16）· ECHO-LOOP v2 / E6 收尾：回执收件箱侧栏 + 用户画像落表

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 系统级回执收件箱（只读侧栏）：顶部回执覆盖率/零点击/待撤销/自动成功率；中部按 Agent 分组的回执流（七段可核对数字 + 六态 + 回执通道/缺口原因）；底部近 30 天自动动作流水，T0/T1 未过期可撤销（T2 零按钮） | `core/memagent/echoInbox.ts`（新增 `buildReceiptInbox` 纯函数）、`web/shell/EchoInboxPanel.tsx`（新增）、`web/shell/Workspace.tsx`（命令条 🧾 开关 + 抽屉挂载）、`echoInboxPanel.css` | `echoInbox.test.ts` |
| 用户/项目画像落表：`buildUserProfile` 只收「category=preference\|decision + utility≥0.6 + 独立信号≥3 + 有 S3 采用/S10 纠错证据」的记忆；每周一条 `echo_profile_card` 审计（append-only，读侧取最新）；睡眠轮第 ⑨ 步接入，`profile_derive=false` 时整步零 I/O | `core/memagent/echoProfileCard.ts`（新增）、`sleepCycle.ts`、`types.ts`（新增审计动作 `echo_profile_card`）、`electron/main.ts`（传 `echo.profile_derive`） | `echoProfileCard.test.ts`、`sleepCycle.test.ts` |
| 个人记忆页顶部「派生画像」只读卡片（多项目卡 + 每条陈述带类别/采用/纠正/mem_id 证据）；默认关闭显示原因说明，读取面不可用如实报错，不伪装空画像 | `web/memory/DerivedProfileStrip.tsx`（新增）、`derivedProfile.css`、`personalEntry.tsx` | 由 `echoProfileCard.test.ts` 覆盖数据口径；UI 走实机验证 |

> A 影响面：内核新增 2 文件 + 既有接线 4 文件（sleepCycle/types/main/personalEntry）；壳层新增 2 文件 + Workspace 只加一个开关按钮与挂载点；`recall`/`echo_receipt`/`echo_action` 既有写入一行未改；双 tsconfig 0 error；改动文件 oxlint 0 warning/0 error（全仓既有 4 error 不属本批）；全量 `vitest run` 501 文件 / 6310 例绿。
> B 证据（InMemoryStorage 真审计）：4 次召回中 1 次有钩子回执 → 覆盖率 25%，过期缺口显示「过期未回执」、无回执显示「未上报」、零命中显示「静默（零命中）」；applied 3（1 过期、1 条 T2）+ rolled_back 1 → 待撤销 1、成功率 66.7%；profile_derive=false 零审计；3 次 S3 采用 → 首次写入画像、1 天后 skipped（weekly_not_due）、8 天后追加第二版且读侧取最新；只有 S5 高效用但无 S3/S10 → 不进画像。
> C 变异：① 忽略 coverage_gap 原因 → 缺口归因用例红灯；② 去掉 S3/S10 证据门槛 → 高效用无采用用例红灯；③ 去掉 7 天闸门 → skipped 用例红灯；④ allOff 忽略 `profileDerive` → 仅开画像时报告为 off 的用例红灯；全部还原后 22 例绿。
> 未做（有意）：画像不自动注入召回（只读展示）；冲突 `superseded_by` 仍属 T2 人工；侧栏不做跨会话事件订阅（打开时读一次 + 手动刷新）。

## 批次134（2026-12-16）· ECHO-LOOP v2 / E6 收尾：画像注入召回 + 侧栏实时订阅

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 画像注入召回：新增开关 `echo.profile_inject`（默认 false）；开启后把最新画像卡作为**背景条目**（`mem_id=profile:<项目>`、`category=context`）注入，硬上限 200t / 最多 5 条陈述；不参与打分与排序、不占 `[n]`、不写回记忆；Token 计入 `background.tokens`，省钱口径同源；审计新增 `profile_inject:{project_id,tokens,statements}` | `shared/growthConfig.ts`、`core/memagent/agent.ts`、`core/memagent/echoProfileCard.ts`（`PROFILE_INJECT_MAX_TOKENS`） | `profileInject.test.ts` |
| 注入边界：开关关、项目无画像卡、项目不匹配 → 一律不注入，行为与改造前逐字一致；画像读取失败静默跳过，不影响召回 | `agent.ts` | `profileInject.test.ts` |
| 回执收件箱实时订阅：主进程包装 `storage.appendAudit`，对 9 类动作向所有窗口单向广播 `storage:audit-tick`（只带 action/request_id/ts）；preload 暴露 `window.api.echo.onAuditTick` 并返回取消函数；侧栏收到后 600ms 去抖重读，头部显示「实时/手动」 | `electron/main.ts`、`electron/ipcChannels.ts`（`BROADCAST_CHANNELS`）、`electron/preload.ts`、`web/shell/EchoInboxPanel.tsx` | `auditTickWiring.test.ts`、`ipcChannels.test.ts` |
| 单向广播通道纳入 IPC 单一真源：`BROADCAST_CHANNELS` 显式豁免 `handleIpc`，门禁测试按此校验，避免「死桥」与漏注册 | `electron/ipcChannels.ts`、`electron/__tests__/ipcChannels.test.ts` | `ipcChannels.test.ts` |

> A 影响面：内核 2 文件（agent 注入 + 画像常量）、配置 1 文件、主进程 3 文件（包装/通道/preload）、侧栏 1 文件；召回默认路径零变化（开关默认关）；双 tsconfig 0 error；改动文件 oxlint 0 warning/0 error；`test:gate` 4 分片全绿 —— 503 文件 / 6316 例（重试 1 次，原生崩溃 0xC0000409 属已知环境问题）。
> B 证据：真实 agent 召回——开关开时 `background.items` 出现 `profile:P1`（`category=context`、≤200t、正文带「派生画像（只读、非证据）」），`hits` 不含伪命中，recall 审计带 `profile_inject:{project_id,statements:2}`；关闭后同查询不出现且审计无字段；无画像卡/项目不匹配均不注入。
> C 变异：① 去掉 `profile_inject` 开关判断 → 关闭用例红灯；② 画像卡不按项目匹配（取 cards[0]）→ 项目不匹配用例红灯；全部还原后 2 例绿。静态接线由 `auditTickWiring.test.ts` 锁死 main/preload/侧栏三端。
> 未做（有意）：画像注入不做语义裁剪（整卡陈述按效用排序截断）；侧栏广播只在面板打开时消费（关闭期事件丢弃，下次打开重读即可）；注入量随画像周更变化，不设「命中率」承诺。

## 批次135（2026-12-15）· 跨 Agent 接手口令 V1.1.1：12 位定位指纹 + 三道校验 + 服务端生成接手串

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 接手口令 V1.1.1：`接手 <project_id> / <session_id> / 指纹:<12位hex> / 目标:<一句话>`；指纹 = SHA-256(project_id + '\n' + 字典序 session_ids) 前 12 hex（48bit），两端可稳定复算（不用每次重生成的 pack_id）；解析器 fail-closed、目标可含斜杠、全角冒号/指纹大小写归一 | 新增 `core/memagent/takeoverCommand.ts`（`takeoverFingerprint` / `buildTakeoverCommand` / `parseTakeoverCommand`，9 类失败码） | `takeoverCommand.test.ts`（18 例：往返 / 全角冒号 / 大小写 / 12·8·13 位指纹 / 非 hex / 缺字段） |
| 运行时第③关：`handoff_context` 新增 `expected_fingerprint`；带指纹时必须显式传 `project_id` 与 `session_ids`（堵默认取第一个项目与 query 打分兜底），复算不符抛 `McpToolError`；不带指纹保持原宽松路径 | `core/memagent/mcpSessionTools.ts`、`mcpSchema.ts`（参数 + MCP_INSTRUCTIONS §14）、`specs/接入Agent行为规范.md` §12.1 | `mcpSessionTools.test.ts`（+5 例：放行 / 错指纹 / 缺项目 / 缺会话 / 不写失败审计） |
| 一键交接（V1.1 网页入口，V2 后降级为可选）：`session:handoff` 服务端用 node:crypto 生成 `takeover_command` 随包返回；preload/sessionsApi 透传；项目共享页预算下拉与两按钮收敛为单一「一键交接」复制口令 | `electron/main.ts`、`electron/preload.ts`、`web/sessions/sessionsApi.ts`、`web/sessions/SessionsPage.tsx` | `SessionsPage.test.tsx`（一键复制 / 零选择） |

> A 影响面：内核新增 1 文件 + 1 测试文件，改动 `mcpSessionTools` / `mcpSchema` / `main` / `preload` / 共享页 4 文件 + 3 个测试；`handoff_context` 不带指纹时的旧路径逐字不变；双 tsconfig 0 error；门禁 490 文件 6183 例失败 0。
> B 证据：解析 18/18 绿；运行时 35/35 绿（含指纹匹配放行/错指纹/缺项目/缺会话/不复写失败审计）；UI 8/8 绿（一键复制、零选择）。
> C 变异：指纹判定恒假 → 1 红、还原 11/11 绿；接手串置空 → 2 红、还原 8/8 绿。
> 未做（有意）：口令串仅留作跨设备兜底，本机多 Agent 走 V2 零粘贴队列；指纹不是签名（不防伪造，权限仍靠 scope + visibility）。

## 批次136（2026-12-15）· 零粘贴交接 V2：待接手队列 `handoff_offer` / `handoff_take`

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 待接手队列（与 sessions 同库）：`handoff_offers` 表 + `createHandoffOffer`（pending 幂等，同一会话集合返回同一 offer_id，objective 变更只改标题）/ `takeHandoffOffer`（`UPDATE ... WHERE offer_id=? AND status='pending'` 按 changes 原子领取，`target_agent` 不匹配不领走）/ `listHandoffOffers`；只存定位字段，不存正文/口号 | `core/memagent/sessionStore.ts`、`sessionTypes.ts`（`HandoffOffer` / `HandoffOfferInput`） | `sessionStore.test.ts`（登记→列表→原子领取 / 幂等 / 项目隔离 / target_agent 广播） |
| MCP 双工具：`handoff_offer(objective)` 交出方一句话登记（project 须 scope、会话须可见否则拒；省略 session_ids 取最近可见会话）；`handoff_take(project_id?)` 原子领取后复用 `runHandoffContextTool` 精确接手（同一套三道校验 + 双审计），空队列明确报错不降级 | `core/memagent/mcpSessionTools.ts`（`runHandoffOfferTool` / `runHandoffTakeTool`）、`mcpSchema.ts`（两工具 + MCP_INSTRUCTIONS §15）、`mcp.ts` / `mcpHttp.ts` 双通道 dispatch | `mcpSessionTools.test.ts`（登记→领取一次拿包 / 空队列 / target 隔离 / 越权拒绝 / 省略 session 取最近） |
| 工具数 26→28；接入规范同步 V2 两句话主路径与 V1.1 兜底口径 | `mcpSchema.ts`、`specs/接入Agent行为规范.md` §12.1、`specs/方案-跨Agent会话共享与交接-2026-12-06.md` | `mcp.test.ts` / `mcpHttp.test.ts`（工具数 28 与 dispatch 断言） |

> A 影响面：内核 4 文件 + 1 测试文件，双通道 dispatch 2 文件，工具数 4 处钉死测试同步；`handoff_context` 原路径复用未改一行；双 tsconfig 0 error；门禁 496 文件 6267 例失败 0。
> B 证据：A 登记→B 领取同包（真服务端 28 工具含两新工具，offer→take 拿 23,440 字符交接包含边界声明）；二次领取拒绝；错 agent 不领；空队列拒绝；越权项目/不可见会话拒绝；队列 26 例 + 运行时 15 例 + 双通道 141 例绿。
> C 变异：领取条件恒真 → 2 红、还原 26 绿；空队列不拒绝 → 1 红、还原 15 绿。
> 未做（有意）：V1.1 口令串降级跨设备兜底；网页一键交接按钮保留但非主路径。

## 批次135（2026-12-16）· E6 收尾：徽标翻转可验证化

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 广播载荷抽出纯函数真源：`AUDIT_TICK_ACTIONS`（9 类）+ `buildAuditTickPayload`（只产出 `{action,request_id,ts}`，非关注动作返回 null）+ `broadcastAuditTick`（逐窗发送、单窗抛错隔离、返回是否真的广播）；main 包装 `appendAudit` 改用它，白名单/载荷/广播三处可单测 | `electron/auditTick.ts`（新增）、`electron/main.ts` | `auditTick.test.ts`、`auditTickWiring.test.ts` |
| 侧栏徽标翻转有了组件级证据：jsdom 真渲染 `EchoInboxPanel`，模拟 `window.api.echo.onAuditTick` 回调 → 600ms 去抖内「手动」变「实时」，卸载时取消订阅；非白名单动作不翻转；无桥保持「手动」 | `web/shell/__tests__/EchoInboxPanel.test.tsx`（新增） | 该文件 3 例 |
| 接线静态门禁随重构更新：main 只断言包装/发送/纯函数调用，具体动作名到 `auditTick.ts` 校验，避免两处白名单漂移 | `electron/__tests__/auditTickWiring.test.ts` | 同文件 |

> A 影响面：主进程新增 1 文件 + main 包装处改用纯函数；侧栏逻辑一行未改（仅新增测试）；双 tsconfig 0 error；改动文件 oxlint 0 warning/0 error。
> B 证据：组件测试真实走订阅 → 回调 → 状态翻转 → 卸载取消订阅；纯函数测试证明 9 类动作载荷恰好三键、非关注动作 null、缺字段给安全缺省。
> C 变异：① 移除 `setLive(true)` → 徽标用例红灯；② 白名单判断恒放行 → 非关注动作用例红灯；均原样还原。

## 批次150（2026-12-16）· 首页效果证据卡 4 → 5：新增「跨 Agent 复用」

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 新增第 5 张卡「跨 Agent 复用」= 本 Agent 写入、被其它 Agent 命中的次数。纯函数 `computeCrossAgentReuse(audits, memories)` 建 `mem_id → created_by_agent` 表，遍历 `action==='recall'` 取使用者 `detail.client`，再逐条比对 `detail.mems`；两端缺任一即跳过（不当 0 处理），trim + 小写归一后比较 | `core/memagent/onboardGains.ts`（`CrossAgentReuseResult` / `computeCrossAgentReuse` / `RecallAggregate.crossAgentReuse` / `gCross`） | 新增 `core/memagent/__tests__/crossAgentReuse.test.ts`（6 例） |
| 卡序改为 g0 Token 节省 → g1 记忆命中总量 → g2 按项目共享 → g3 跨 Agent 复用 → g4 模型成本节省；`homeDigest` 用**全部历史**审计算跨 Agent 复用（不拿 24h 窗口冒充累计） | `core/memagent/homeDigest.ts` | `coreHome.test.ts`（32 例）、`coreReal.test.ts`（21 例） |
| g4 来源行精简为「内核账本 · 按单价折算的虚拟省额」（删掉「假设整库交付」类括注），desc 里「虚拟 / 假设基线」解释保留 | `core/memagent/onboardGains.ts` | `coreReal.test.ts:99-101`（`toContain('内核账本')` + `toContain('单价')`） |
| KPI 五卡版式：`KPI_TONE` / `KPI_BADGE` / `badgeTone` 扩到 5 项；CSS `repeat(5, minmax(0, 1fr))` + 响应式梯子（宽 5 / ≤1100 3 / ≤800 2 / ≤560 1） | `web/overview/OverviewPage.tsx`、`web/overview/homePage.css` | `overviewCards.test.tsx`（10 例，含卡序契约断言） |
| 旧 mock 卡名对齐真口径（「效率提升」→「记忆命中总量」、旧 g2 含义的「跨 Agent 复用」→「按项目共享」），并补第 5 条 mock | `web/Home/__tests__/Dashboard.test.tsx` | 同文件 11 例 |

> A 影响面：内核 2 文件（1 个新导出 + 1 处聚合接线）、渲染 2 文件（版式与注释）、类型透传 3 文件（`web/shell/overview.ts` / `web/AgentOnboard/coreOnboard.ts` / `web/AgentOnboard/Gains.tsx` 仅注释或类型）、测试 3 文件。`Gains.tsx` 渲染逻辑一行未改（仍按 map 渲染 title/big/desc/src，`renderGainDesc` 只放行 `<b>`）。`npm run typecheck` 双配置 0 error；`npm run verify:fast` 全绿（505 文件 / 6324 例，statements 80.85% / branches 72.43% / functions 78.1% / lines 84.71%）；`code:index:check` 最新。
> B 证据：6 例纯函数用例覆盖 A 写 B 用计入且两端 Agent 数正确、同 Agent 自用不计、大小写/空格归一、缺 `client` 跳过、`mem_id` 不在表或无来源跳过、空账本全 0；`overviewCards.test.tsx` 断言五卡顺序恰为 `['Token 节省','记忆命中总量','按项目共享','跨 Agent 复用','模型成本节省']`、标签不含 emoji（含 🔀）；`coreReal.test.ts` 断言样本 0 时 big='未取数'，且「跨 Agent 复用」只允许真卡出现。
> C 变异：把 g4 `src` 临时改回「内核账本 · 假设整库交付下的虚拟省额」→ `coreReal.test.ts:101` 按预期红灯（`expected '内核账本 · 假设整库交付下的虚拟省额' to contain '单价'`）→ 原样还原后 21/21 绿、定向 6 套件 86/86 绿。
> 未做（有意）：g1 / g4 计算公式一行不改（改了会与批次42 省量口径断裂），本轮只做诚实标注；跨 Agent 复用的真值取决于历史审计是否带 `detail.client`，初值可能为 0 或偏小，属诚实结果不补数。

## 批次136（2026-12-16）· ECHO-LOOP v2 上线开关可视 + 生产启用

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 新增「回显与闭环」开关卡（参数页第 1 页签）：回显文风 / 效用投影 / 回执协议 / 自动执行层 / T0 / T1 / 每周画像 / 画像注入八项；读 `growth:v1.echo` 现值，保存走 `saveGrowthConfigToLedger`（param_save 审计 + version+1），其余配置块整份继承 | `web/params/EchoLoopCard.tsx`（新增）、`web/params/ParamsPage.tsx` | `EchoLoopCard.test.tsx` |
| 一键按方案开启（glance-v2 + projection active + 生命周期 active + 画像开启；T1 保持影子、回执保持影子）；「立即生成画像」跑到期前强制派生并如实显示 written/empty/skipped | 同文件 | 同文件 |
| 新增 `coreLoadEchoConfig` / `coreSaveEchoConfig`：开关的读写单一入口，禁止页面另拼默认表 | `web/growth/coreGrowth.ts` | 同文件（mock 校验保存载荷） |
| 生产启用（运维动作，非代码）：`echo_style=glance-v2`、`projection=active`、`lifecycle_auto.mode=active`（T0 保持 active、T1 保持 shadow）、`profile_derive=true`；并强制派生一次画像落 `echo_profile_card` | `growth:v1` 账本 + `param_save` 审计 | 实测见批次报告 |

> A 影响面：新增参数卡片 + 2 个 core 读写函数；不改召回/生命周期内核判定；双 tsconfig 0 error；改动文件 oxlint 0；`test:gate` 506 文件 / 6327 例全绿。
> B 证据：组件测试证明「一键推荐值」只改四项、T1 保持 shadow、保存载荷与控件一致、立即生成显示真实卡数；生产启用后由账本与审计实测复核（见下一步实测）。
> C 变异：①推荐值把 T1 也改 active → 用例红灯；②保存时丢掉当前控件值（写默认）→ 用例红灯；均还原。

## 批次138（2026-12-16）· 生产实测三处异常一次性收口

| 改动 | 代码落点 | 测试 |
|---|---|---|
| `growth:v1` 现行配置多行残留（生产实查 3 行：v5 / v2 / v6）：读取改为「取全部现行行 → 按 `updated_at` 再 `version` 降序取第一」，保存改为「遍历删除所有现行行（不含 `growth:v1:history:*`）」。此前按 `listMemories` 顺序取第一行 → 应用读到旧 classic 配置，开 glance-v2 也无 `echo_state` | `core/memagent/paramsSnapshot.ts`（`findGrowthMemory` / `saveGrowthConfigToLedger`） | 新增 `core/memagent/__tests__/growthLedgerDedup.test.ts`（2 例） |
| `mode_dispatch` 显式 `null` 被误判 fallback：生长页整份保存会把默认值写成 `mode_dispatch: null`，按「key 存在」判定导致每次召回都写 `dispatch_config_fallback`（生产实测 12 次/30 分钟）。改为 `null`/`undefined` 一律按 `absent`（行为完全等价，只修审计口径） | 同文件（`modeDispatchFromLedger`） | `core/memagent/__tests__/p2p9Kernel.test.ts`（新增 1 条断言） |
| 参数页整体空白：未登录时 `recallHard:state` 只回 `{ok:false,error}`（无 `config`），`RecallHardCard` 把它当完整 state 调 `toDraft(state.config)` → React 渲染抛 `TypeError: reading 'a_hook'`，整页白屏且永远停在「正在读取」。改为「无 config 即按读取失败处理」并在无 state 时把错误显示出来 | `web/params/RecallHardCard.tsx` | `web/params/__tests__/RecallHardCard.test.tsx`（新增 1 例） |

> A 影响面：内核 1 文件（读/写/判态三处判定）、渲染 1 文件（失败态分支）；不新增依赖、不改任何公开签名与审计字段名。`npm run typecheck` 双配置 0 error；`npm run lint` 0 error（10 条既有 warning 与本次无关）。
> B 证据（生产真值，非模拟）：重打包重启后真实召回 → `echo_state` 4 行（`verify` / 4 命中 / 1 待核）；`echo_utility_snapshot` 4 行且 `mode:"active"`（utility 0 → 0.0801，`projected:true`）；`echo_action` 出现 `status:"applied" / reason:"auto_applied"`，T1 仍 `status:"shadow" / tier_shadow`；`echo_profile_card` 1 张卡（P1）。`mode_dispatch` 修复后同样调用不再产生 `dispatch_config_fallback`。
> C 变异：① `findGrowthMemory` 排序反向 → `growthLedgerDedup` 红灯；② 保存只删一行 → 同类红灯；③ 去掉 `raw.mode_dispatch == null` 分支 → `p2p9Kernel` 红灯；均原样还原后目标套件 12/12 绿。

## 批次139（2026-12-16）· 参数页界面文案人话化与报错去包装

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 参数页全量界面文案去除内部名：`growth:v1.echo` / `param_save` / `params:v1` / `share_write` / `policyFor` / `classic` / `glance-v2` / `L0` / `L1` / `payload` / `hooks 不热加载` 等一律换成人话；改动列表与 `DevPanel` 标签同步改为中文名（事实权重 / 载荷软上限 / 初次老化等） | `web/params/ParamsPage.tsx`、`EchoLoopCard.tsx`、`KbPolicyTable.tsx`、`ReflectFlagsCard.tsx`、`RecallEnhanceCard.tsx`、`KbManagementCard.tsx`、`AuditSyncCard.tsx`、`ShareCard.tsx`、`ShareDrawer.tsx`、`RefineQueueCard.tsx`、`SyncTeamCard.tsx`、`RecallHardCard.tsx`、`DevPanel.tsx`、`NormalConfigCard.tsx`、`LlmEngineCard.tsx` | `web/params/__tests__/ParamsPage.test.tsx` 断言新增「整页可见文本不得含内部参数名 / IPC 包装」；各卡断言同步为新文案 |
| 报错统一经 `humanErrorText` 去包装：`backup.ts` / `dataRoot.ts` / `appShell.ts` / `refineQueue.ts` / `recallHard.ts` / `sharePort.ts` / `llmEngine.ts` 的 `String(e.message)` 与主进程 `r.error` 全部改走人话出口；`humanErrorText` 新增权限拒绝映射（EACCES/EPERM → 没有权限执行此操作）；保存失败不再在界面显示 `[E_XXX]` 错误码 | 同上 bridge 文件 + `web/shared/kernelLoad.tsx` | 受影响卡单测（AppShellCard / RefineQueueCard / RecallHardCard / ShareCard / LlmEngineCard / ParamsPage）全部更新并通过 |
| 参数页保存提示与回执去 request_id/版本号裸值：「已保存全局参数」「已保存 · 第 N 版 · 时间」；`EchoLoopCard` 读失败时锁定控件并明示「显示的是默认值」 | `ParamsPage.tsx`、`EchoLoopCard.tsx` | `ParamsPage.test.tsx`、`EchoLoopCard.test.tsx` |

> A 影响面：15 个渲染文件（文案与错误出口）+ 1 个共享错误工具 + 8 个桥接文件；无签名变更、无行为逻辑改动（除 `humanErrorText` 新增一条权限映射）。
> B 证据：`npx vitest run src/web/params` 10 文件 106 例全绿；`src/web/memory` 14 文件 134 例全绿；typecheck 双配置 0 error、oxlint 0 error；真实页面卡由 CDP 回读确认。
> C 变异：ParamsPage 文案禁词断言在回写 `growth:v1` 文案时会红灯（旧文案已证明会命中该断言）。

## 批次140（2026-12-16）· 成员登录后账号菜单 + 免密快速切换 + 自动登录

| 改动 | 代码落点 | 测试 |
|---|---|---|
| 本机加密凭据库：快速登录账号（账号/设备名/密文密码）+ 自动登录会话令牌，safeStorage 加密、0600、原子写、换密钥环 fail-closed；任何视图不回密文/明文 | `electron/loginVault.ts` | `electron/__tests__/loginVault.test.ts`（7 例：无明文落盘/去重/移除联动/解密降级/无加密器拒绝/清空） |
| IPC 单一通道 `loginVault:invoke`（op 白名单 list/save/remove/clear/autoSave/autoClear/restore/switch）：写操作与切换需会话，list/restore 放开供启动恢复；免密切换由主进程解密密码直接 POST 本机 /api/login，密码与令牌不出主进程 | `electron/loginVaultIpc.ts`、`electron/ipcChannels.ts`、`electron/preload.ts`、`electron/main.ts` | `electron/__tests__/loginVaultIpc.test.ts`（7 例：op 白名单/会话闸门/主进程持密/失败降级） |
| 端到端：真起 home server + 真注册账号 + 真加密落盘 → 主进程持密登录 → /api/me 复核 200 | 同上 | `electron/__tests__/loginVault.integration.test.ts`（1 例） |
| 图1/图2 头像账号菜单：账号卡片 + 切换账号/我的账号/退出登录；登录其他账号列表当前打勾，点选免密切换；失败如实提示。已登录点头像出菜单，未登录仍走登录弹窗 | `web/shell/AccountMenu.tsx`、`accountMenu.css`、`accountMenuApi.ts`、`Workspace.tsx`、`theme.css` | `web/shell/__tests__/AccountMenu.test.tsx`（6 例）、`workspace.test.tsx`（更新 1 例 + 新增选项用例） |
| 登录弹窗两个勾选项「保持自动登录」「添加到快速登录」：仅勾选时按选项加密保存凭据/令牌；启动无本地会话时从凭据库恢复令牌并经 /api/me 核对，失效保持未登录 | `web/shell/ShellLoginDialog.tsx`、`Workspace.tsx` | `workspace.test.tsx`（勾选项默认态与可勾选） |

> A 影响面：新增 1 条 IPC 通道（preload + 主进程注册 + 自检清单）、2 个主进程模块、3 个渲染模块；原有登录弹窗语义不变（仅增勾选），未登录头像行为不变。`typecheck` 双配置 0 error；`npm test` 6353 例；`code:index` 660 源/242 文档重建通过。
> B 证据：端到端测试真起后端验证「保存→解密→登录→/api/me 200」整链；组件测试覆盖图1/图2交互、当前账号打勾、切换回执上抛、空列表/失败人话提示；`check-no-demo` hits=0。
> C 变异：①去掉账号去重 → loginVault 红灯；②禁用 IPC 会话闸门 → loginVaultIpc 红灯；均 cp 备份还原后绿。

## 批次141（2026-12-16）· 账号菜单定位回归修复
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 账号菜单漏 `.am-anchor` 包裹 → 按文档流落到页面底部左下角看不见；补 fixed 定位锚点（top:34px） | `web/shell/Workspace.tsx`（`<div className="am-anchor">` 包 `<AccountMenu>`） | `web/shell/__tests__/workspace.test.tsx` 增 `menuEl.closest('.am-anchor')` 断言 |

> A 影响面：仅 Workspace 渲染结构 + 1 条测试断言；typecheck 0 error、全量 6353/6353、`check-no-demo` hits=0。
> B 效果：测试钉住菜单在固定锚点内，不再落文档流底部。
> C 变异：临时去掉 `.am-anchor` 包裹 → 定位断言红灯；cp 还原后绿灯。

## 批次142（2026-12-16）· 快速登录回显与免密登录修复
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 「登录其他账号」标题与底部入口可点击 → 关菜单开登录弹窗（输入新账号） | `web/shell/AccountMenu.tsx`（`onLoginNew` prop + `am-login-new`/`am-login-new-btn`）、`accountMenu.css`、`Workspace.tsx` | `web/shell/__tests__/AccountMenu.test.tsx`（新增 1 例） |
| 新增 `localLogin` op：未登录态用本机已加密保存凭据登录，主进程持密 POST /api/login，密码不出主进程；只对凭据库已存在账号生效 | `electron/loginVaultIpc.ts`（op 白名单 + `loginWithSavedCredential` 共用编排 + 会话闸门豁免）、`web/shell/accountMenuApi.ts` | `electron/__tests__/loginVaultIpc.test.ts`（新增 2 例） |
| 登录弹窗打开即读凭据库 list/restore：账号框预填最近保存账号、提示本机已保存凭据/自动登录、提供「用本机凭据免密登录」按钮；勾选框不被自动改写以免覆盖用户本次选择 | `web/shell/ShellLoginDialog.tsx`、`theme.css`（slm-quick） | `web/shell/__tests__/ShellLoginDialog.quick.test.tsx`（4 例） |

> A 影响面：新增 1 个 IPC op、ShellLoginDialog 增只读回显与免密入口、账号菜单增 2 个入口；typecheck 0 error、全量 6360/6360、check-no-demo hits=0。
> B 效果：现查凭据库确认密文密码+令牌已写盘（用户误判「按钮没启用」）；新测试钉住账号预填、免密回执落会话、失败如实提示。
> C 变异：①给 localLogin 加会话闸门 → IPC 2 例红灯；②隐藏免密入口 → UI 3 例红灯；均 cp 还原后绿。

## 批次143（2026-12-16）· 「登录其他账号」已登录态给登录表单（切换账号不再只弹会话卡）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| ShellLoginDialog 增 `intent?: 'session' \| 'switch'`：switch 打开即登录表单（已登录也显示），标题「登录其他账号」，顶部提示当前账号 + 「返回当前账号」；session 意图的已登录会话卡新增「登录其他账号（切换账号）」按钮切到表单；提交按钮在已登录时文案「登录并切换账号」 | `web/shell/ShellLoginDialog.tsx`、`theme.css`（slm-switch-note / slm-link） | `web/shell/__tests__/ShellLoginDialog.quick.test.tsx`（+2 例：switch 直出表单、会话卡↔表单互切） |
| Workspace 增 `loginIntent` 状态 + 统一入口 `openLoginDialog(intent)`；账号菜单 `onLoginNew` 以 switch 意图打开，其余入口（头像未登录 / 菜单栏 / 右键 / 状态栏 / iframe 消息）一律 session 意图防止沿用上次意图 | `web/shell/Workspace.tsx`（ShellLoginDialog `intent={loginIntent}`） | `web/shell/__tests__/workspace.test.tsx`（账号菜单用例追加：切换账号→登录其他账号直出密码框 + 提示条） |

> A 影响面：仅壳层登录弹窗渲染分支 + Workspace 打开入口收敛；`ShellLoginDialog` 默认 intent=session，未传参调用方行为不变；typecheck 0 error、全量 6362/6362、`check-no-demo` hits=0、code:index 660/242。
> B 效果：测试钉住「已登录 + switch 意图 → slm-password 存在、slm-session 不存在、slm-switch-note 含当前账号」；会话卡按钮→表单→返回会话卡互切。
> C 变异：临时去掉 `!formMode` 判定（回到只给会话卡的旧行为）→ quick 2 例 + workspace 1 例红灯；cp 还原后绿灯。

## 批次144（2026-12-17）· 账号菜单可取消（再点头像 / 点外部 / Esc）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 头像点击改为开关：已登录时再点一次收合账号菜单 | `web/shell/Workspace.tsx`（`openAccountEntry` toggle） | `web/shell/__tests__/workspace.test.tsx`（新增 1 例） |
| 菜单挂载期间监听 document `pointerdown`（捕获）：落在 `.account-menu` 与 `[data-testid="shell-avatar"]` 之外即 `onClose`；菜单内部点击不误关 | `web/shell/AccountMenu.tsx` | `web/shell/__tests__/AccountMenu.test.tsx`（新增 1 例：内部不关 / 外部关 / Esc 关） |

> A 影响面：仅壳层账号菜单开关与外部点击监听；未登录点头像仍开登录弹窗；typecheck 0 error、全量 6363 用例（并行首跑 sessionStore/phase6Gate 2 例超时，单跑 40/40 绿）、`check-no-demo` hits=0、code:index 660/242。
> B 效果：测试钉住三种关闭路径（再点头像、点外部、Esc）与菜单内点击不误关。
> C 变异：临时把外部点击监听改成直接 return → AccountMenu 1 例 + workspace 1 例红灯；cp 还原后绿灯。

## 批次145（2026-12-17）· 代码审查 BUG-01 + RISK-01~05 修复（基础设施层）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| buildRecallPrelude 预算截断保留闭合标签（BUG-01）：先拼不含 CLOSE 的 body，按 `MAX_PRELUDE_CHARS-(CLOSE.length+1)` 截断再拼回 CLOSE | `core/memagent/recallPrelude.ts` | `__tests__/recallPrelude.test.ts`（+2：多命中累积超预算含 CLOSE 且可幂等剥离） |
| enqueue/flush 用 promise 链互斥锁串行化，堵住并发重复入队 + flush 中同内容 enqueue 命中 dup 后丢失（RISK-01） | `core/memagent/pendingWrites.ts`（withLock/enqueueLocked/flushLocked） | `__tests__/pendingWrites.test.ts`（+3：12 并发只入 1 条 / flush 中入队不丢 / 失败后锁释放） |
| LlmCallCtx 加 signal；judgeWithModel 超时 abort + 迟到 reject catch；网关 chat 桥接 signal 到 fetch（RISK-02） | `core/memagent/types.ts`、`modelGate.ts`、`electron/llmGateway.ts` | `__tests__/modelGate.test.ts`（+2）、`electron/__tests__/llmGateway.test.ts`（+1） |
| pendingStoreFile 抽 scan(quarantine)，count 只读不隔离损坏文件（RISK-03） | `core/memagent/pendingStoreFile.ts` | `__tests__/pendingWrites.test.ts`（+1：count 后无 rename/issue） |
| atomicFile 默认唯一 tmp 名（pid+uuid+counter），显式 tmpSuffix 仍覆盖（RISK-04） | `core/memagent/atomicFile.ts`（defaultTmpSuffix 导出） | `__tests__/atomicFile.test.ts`（+2：后缀唯一含 pid / 写后无残留） |
| crypto 提取 splitCipherTag 做长度校验，两处 WebCrypto 加密共用（RISK-05） | `core/memagent/crypto.ts` | `__tests__/l0vault.test.ts`（+2：正常切分 / 短输入抛 E_AUTH_L0） |

> A 影响面：仅上述基础设施模块及其调用方；LlmCallCtx.signal 可选、defaultTmpSuffix 新增导出、PendingStore 接口不变，均向后兼容；typecheck 0 error、相关 6 文件 124 用例全绿、code:index 660/242。
> B 效果：各新用例分别钉住截断闭合、并发幂等、signal 取消、count 只读、tmp 唯一、密文长度校验。
> C 变异：6 项逐项改回旧逻辑，对应用例精确红灯（BUG-01 两条 + RISK-01 两条 + 02/03/04/05 各一条），cp 还原后全绿；全程未用 git checkout --。

## 批次146（2026-12-18）· 主程序审查 P2-01~05 修复
- **P2-01 启动失败静默** → 新增 `src/electron/bootState.ts`（三态 idle/starting/done/failed + `shouldRunBootstrap`/`onReentry`/`nextPhase`）；`main.ts` 三态锁替换布尔 `bootStarted`，成功点 `nextPhase(ok)`；`whenReady` 与 `activate` 共用 `reportBootFailure`；failed 态重入把首次错误抛出而非 quietly return。测试 `src/electron/__tests__/bootState.test.ts`（4）。
- **P2-02 L0 二次构造重复抛错** → `l0Store.ts#shouldRetryL0AfterCorrupt`（仅 `L0StoreCorruptError && backupPath!==null` 重试）；`main.ts` catch 内非重试类带因重抛。测试 `l0Store.test.ts`（+3）。
- **P2-03 setupReselectDirs 无门禁** → `main.ts` handler 入口加 `wizardOpen()` 校验 + 拒绝动作日志。源码契约测试 `setupGate.test.ts`。
- **P3-04 裸 openExternal** → `main.ts` kbInvoke 的 `deps.openExternal` 改走 `openExternalGuarded(url, BrowserWindow.fromWebContents(e.sender))`。源码契约测试 `setupGate.test.ts`。
- **P3-05 genericAgents 任意路径** → `mcpSniff.ts#sanitizeGenericAgents`（数量/长度上限、拒文件系统根/系统目录/非字符串）；`main.ts` 嗅探前先净化。测试 `mcpSniff.test.ts`（+3）。

> A 影响面：5 文件 61 用例 + typecheck 0 error + code:index 661/242。新增 bootState.ts 可选导入、sanitize 内部使用，均向后兼容。
> B 效果：失败态抛错、仅损坏可重试、setup 门禁、外链走闸门、路径净化各有用例证明。
> C 变异：5 项逐项改回旧逻辑，对应用例精确红灯（01 一条/02 两条/03 两条/04 一条/05 两条），cp 还原后全绿，未用 git checkout --。

## 批次147（2026-12-18）· 写入兜底队列（pending）全链修复
| 改动 | 代码落点 | 测试 |
|---|---|---|
| BUG-P2 队列持久化：mcpPendingStore 从 MemoryPendingStore 换 FilePendingStore（AES-256-GCM 落盘 `USER_DATA/pending/`，密钥 create:true；密钥不可用降级内存 + warn 日志） | `electron/main.ts`（bootstrap 段） | `electron/__tests__/pendingReplay.test.ts`（源码契约） |
| BUG-P1 解锁即重放：新增主进程重放器 `replayPending`（writeFn=coreWrite，账户取条目自身身份，成功写 `pending_replay` 审计含 mem_id）；`l0:writeUnlock` 成功（管理员/成员）即触发；`l0:pendingWrites` 已解锁时先重放再取数（12s 轮询兜底） | `electron/main.ts`（registerL0Ipc） | `electron/__tests__/pendingReplay.test.ts`（源码契约：解锁路径 / 重放器 / 先重放后取数） |
| BUG-P3 失败留痕：flush 的空 catch 改为 `store.patch` 写回 attempts+1 与 last_error（截 300 字符）+ console.warn；PendingStore 接口新增 `patch`，File/Memory 两实现落地（文件实现解密→合并→再封存原子写回，旧明文条目 patch 即迁移密文） | `core/memagent/pendingWrites.ts`、`pendingStoreFile.ts` | `__tests__/pendingWrites.test.ts`（+2：真因留痕 / 文件 patch 与明文迁移） |
| RISK-P2 重试上限：`MAX_PENDING_ATTEMPTS=5`，非 E_L0_LOCKED 的失败才计次；达上限 skipped 不再重放、条目保留可查 | `core/memagent/pendingWrites.ts`（flushLocked） | `__tests__/pendingWrites.test.ts`（+1：达上限跳过） |
| RISK-P1 跨实例锁：实例私有锁改 `WeakMap<PendingStore,Promise>` 按 store 共享，8202/8204/主进程重放器共库时全局串行 | `core/memagent/pendingWrites.ts`（withLock） | `__tests__/pendingWrites.test.ts`（+2：跨实例并发幂等 / flush 窗口不误删） |
| BUG-P4 口径统一：readL0WriteState 的 pending 改读宿主 `l0:pendingWrites` 真计数（读不到回退内核值）；navStatus 条目带修复指引 | `web/shared/l0WriteState.ts`、`navStatusChannel.ts` | `__tests__/l0WriteState.test.ts`（+2）、`__tests__/navStatusChannel.test.ts`（断言更新） |
| 入队留痕：MCP 两端 write_memory 入队时写 `pending_enqueue` 审计（pending_id/字数/原因，不含正文）；返回 message 明确「是否入库以审计 pending_replay 为准」 | `core/memagent/mcp.ts`、`mcpHttp.ts` | `electron/__tests__/pendingReplay.test.ts`（源码契约） |
| QUAL-P1/P2 文案：l0:pendingWrites 的 source/note 与实现对齐（持久化/主动重放/审计凭据），不再出现「重启即清空」「下一次写入才重放」 | `electron/main.ts` | `electron/__tests__/pendingReplay.test.ts`（source/note 契约） |

> A 影响面：pending 全链（内核队列 / 主进程接线 / MCP 两端 / 渲染层状态卡）；flush 返回新增 skipped 字段向后兼容；PendingStore.patch 为新增必选方法（仅两实现 + 测试 mock）；typecheck 0 error、4 个相关测试文件 55 用例全绿、全量 6396 绿（当时 fileStorage 另有 7 例红，本轮未触碰该文件；后经批次148 查明真因是批次145 把原子写临时名改成唯一后缀、旧注入点失效，已改为占住目标路径修复，详见批次148 条目）、code:index 661/242。
> B 效果：持久化可重启恢复（既有用例）、解锁即重放有源码契约钉住、失败原因/次数落盘可查、达上限不空转、跨实例幂等成立、渲染层读到真计数。
> C 变异：5 处逐项改回旧逻辑精确红灯（锁共享 4 例 / 留痕 1 例 / 上限 1 例 / 持久化+解锁重放 2 例 / 宿主真计数 1 例），cp 还原逐字节一致后全绿，未用 git checkout --。

## 批次148（2026-12-18）· 代码审查 P1 项修复（pending 队列正确性 + 诚实化）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| BUG-01 入队原子化：`seal → writeFile(tmp) → fsync(tmp) → rename(tmp, path)`，tmp 名含 pid+时间戳+随机串，失败路径 `unlink(tmp)`；半写文件不再可能出现在正式名下 | `core/memagent/pendingStoreFile.ts`（enqueue） | `__tests__/pendingWrites.test.ts`（+1：入队后目录无 `.tmp-` 残留） |
| BUG-01/BUG-10 读错误 ≠ 损坏：`scan()` 把 `readFile` 失败单独走 `unreadable` issue 分支，只有 JSON 解析/解密/形状失败才 rename 隔离；`ENOENT` 直接跳过 | `core/memagent/pendingStoreFile.ts`（scan） | `__tests__/pendingWrites.test.ts`（+1：目录占位文件 → `unreadable` 且不 rename；真损坏仍隔离） |
| BUG-01 只读路径带锁：新增 `PendingWrites.snapshot(identity?)`，`count(identity?)` 改走它；主进程 `l0:pendingWrites` 不再直连 `store.list()`，避免与 enqueue/flush 交错把写入中的条目当损坏隔离 | `core/memagent/pendingWrites.ts`、`electron/main.ts` | `__tests__/pendingWrites.test.ts`（+1）、`electron/__tests__/pendingReplay.test.ts`（断言 `pendingReplayer.snapshot(` 且不再出现 `pendingStore.list()`） |
| BUG-02 去重键补维度：dup 判定加入 `project_id` + `category`，同正文写进不同项目/分类不再互相吞掉 | `core/memagent/pendingWrites.ts`（enqueueLocked） | `__tests__/pendingWrites.test.ts`（+1：同正文不同项目/分类各入各的） |
| BUG-16 指纹碰撞不吞写：djb2 指纹相同后必须再比一次 `content` 正文 | 同上 | `__tests__/pendingWrites.test.ts`（+1：探测真实指纹后伪造同指纹异正文，两条都在） |
| BUG-08 形状校验：`isPendingShapeValid` 要求 `id/content/category/project_id/created_at`，缺字段的旧残档隔离而不是让只读摘要抛错 | `core/memagent/pendingStoreFile.ts` | `__tests__/pendingWrites.test.ts`（+1：缺 content → quarantine） |
| BUG-06 账户作用域：`PendingIdentity`（user_id/enterprise_id/team_id/kernel_user_id/is_admin）；`pendingBelongsTo` 认内核账户与当年无主条目的引导/admin；`snapshot/count` 按身份过滤；`l0:pendingWrites` 只回本账户、管理员另标「全部账户」；审计记 `scope: self\|all` | `core/memagent/pendingWrites.ts`、`electron/main.ts` | `__tests__/pendingWrites.test.ts`（+1：成员能看到内核账户入队的条目）、`pendingReplay.test.ts`（`仅本账户` / `管理员视角` 契约） |
| BUG-07 不伪造 0：宿主通道读不到 pending 计数时返回 `null` 并带降级原因，不再回退成 0；`coreWriteStatus` 去掉 `?? 0` | `web/shared/l0WriteState.ts`、`web/write/coreWrite.ts` | `__tests__/l0WriteState.test.ts`（改写：`pending` 必须 null + `source: kernel`；新增未登录 `ok:false` 例） |
| RISK-03 退避 + 节流：失败后写 `retry_not_before`（30s 起、指数翻倍、上限 10min），窗口内 `flushLocked` 只计 `deferred` 不调 writeFn、不烧 attempts；轮询触发的重放节流到 60s 一次 | `core/memagent/pendingWrites.ts`（retryDelayMs/flushLocked）、`electron/main.ts`（POLL_REPLAY_MIN_INTERVAL_MS） | `__tests__/pendingWrites.test.ts`（+1：窗口内 deferred=1、attempts 不涨；patch 清窗口后立即重放成功） |
| RISK-04 重放失败不冒泡：MCP 两端 `flushPending()` 加 `.catch`，本次写入已成功就不因历史重放失败而报错 | `core/memagent/mcp.ts`、`mcpHttp.ts` | `__tests__/mcp.test.ts` / `mcpHttp.test.ts`（既有端到端用例保持绿） |
| RISK-07 删除失败不吞：`FilePendingStore.remove()` 非 ENOENT 错误重抛；flush 把「写入成功」与「删条目」拆成两个 try，删除失败计 flushed 并 warn，不再误记成重放失败 | `core/memagent/pendingStoreFile.ts`、`pendingWrites.ts` | `__tests__/pendingWrites.test.ts`（既有失败路径用例保持绿） |
| BUG-04 失败留痕可见：`PendingWriteSummary` 增 `attempts/last_error/retry_exhausted/retry_not_before`；任务窗逐条渲染「已重放失败 N 次 + 原因 + 达上限需人工处理」；note 文案据实改写 | `shared/pendingWritesView.ts`、`web/shell/Workspace.tsx`、`web/shell/theme.css` | `__tests__/pendingWritesView.test.ts`（+1 达上限例、+1 缺 content 例）、`web/shell/__tests__/taskpane.test.ts` / `workspace.test.tsx`（夹具补齐新字段） |
| QUAL-02/03/04/06：`flushPending` 公共返回类型补齐 `skipped/deferred`（含 agent.ts 闭包）；`pendingReplay.test.ts` 锚点切片改 `between(from,to)` 缺失即空串，不再靠魔法长度；前端测试 `hostCapability` 取值改为合法域 `native`；`patch()` 的 tmp 写失败路径补 `unlink(tmp)` | `core/memagent/types.ts`、`agent.ts`、`pendingStoreFile.ts`、`electron/__tests__/pendingReplay.test.ts`、`web/shared/__tests__/l0WriteState.test.ts` | 上述各文件 |
| BUG-17 原子写失败自清 tmp：`atomicWriteFileSync` 把「写 tmp → fsync → chmod → rename」整体包进 try，失败路径 `unlinkSync(tmp)` 后重抛原始错误。批次145 RISK-04 把 tmp 名改成唯一后缀后，旧实现靠「下次写同名 .tmp 顺带覆盖」的兜底彻底失效——每次写盘失败都会在数据目录留一个永不回收的垃圾文件 | `core/memagent/atomicFile.ts` | `__tests__/fileStorage.test.ts`（+1：目标被目录占住时抛 EPERM 且目录内无 `.tmp-` 残留、旧文件原封不动；另在 putMemory 失败用例内加成功/失败两处无残留断言） |
| 测试故障注入点修复（批次25 P0-6 用例自批次145 起静默失效）：`mkdirSync(db + '.tmp')` 依赖固定临时名，唯一后缀后注入不到 → 7 条「写盘失败必须显式可见」用例实际在测「写盘成功」。改为把**目标路径本身**挪开再用目录占住，让 `rename(tmp, db)` 稳定失败（本机实测 Windows 抛 EPERM）；断言统一 `/E(PERM\|ISDIR)/` 不绑平台码；「账本是否落盘」改用 `statSync(db).isFile()`（block 期间 db 是目录，`existsSync` 恒真） | `core/memagent/__tests__/fileStorage.test.ts` | 同文件 7 条用例由红转绿 + 新增 BUG-17 用例 |

> A 影响面：pending 内核（enqueue/scan/flush/snapshot/count/remove/patch）+ 主进程接线 + 两个 MCP 入口 + 渲染层状态与任务窗 + 原子写；`PendingFlushResult` 新增 `deferred`（已在 4 个构造点同步）、`PendingStore` 接口未改、`snapshot/count` 的 identity 参数可选，旧调用方零改动；`atomicWriteFileSync` 签名未变，只多一条失败路径清理；typecheck 0 error，9 个相关测试文件全绿，全量 6414 用例全绿（批次147 记录的 7 条 fileStorage 红灯本次查明是测试注入点失效，已一并修好），`code:index --write` 已刷新。
> B 效果：入队不再留半写文件、读不到≠损坏、只读路径与写路径串行、同正文跨项目不互吞、指纹碰撞不丢写、损坏残档不炸只读接口、成员看不到他人队列且看得到本机内核积压、读不到计数时界面显示「不可用」而非假的 0、临时故障不再烧光重试额度、MCP 不因历史重放失败而误报、任务窗能显示失败次数与原因、原子写失败不再在数据目录留永久垃圾、写盘失败可见性用例恢复真实断言。
> C 变异：4 项逐项改错（M1 去重键删 project_id / M2 指纹命中后不比正文 / M3 删退避跳过 / M4 pendingBelongsTo 恒 true），对应目标用例精确红灯（BUG-02 / BUG-16 / RISK-03 各 1 例，BUG-06 组 4 例），随后原样还原、源码逐字节比对一致、复测全绿。

## 批次149（2026-12-18）· 代码审查 P2/P3 项修复
| 改动 | 代码落点 | 测试 |
|---|---|---|
| BUG-03 死信出口：新增 `resetForRetry(id, identity?)`（attempts 归零 + 清 `last_error`/`retry_not_before`，下一轮真会再试）与 `dropOne(id, identity?)`（只删暂存条目）；两者都走同一把锁、都按 `pendingBelongsTo` 做越权保护；返回 false 表示条目已不存在（不是错误） | `core/memagent/pendingWrites.ts` | `__tests__/pendingWrites.test.ts`（+3：重置后可重放 / 只删指定条目 / 非管理员不能操作他人条目） |
| BUG-03 界面出口：任务窗逐条给「再试一次」「丢弃这条写入」，丢弃前 `window.confirm`；结果如实回显（成功才刷新），不假装成功 | `web/shell/Workspace.tsx`、`web/shell/taskpane.ts`、`web/shell/theme.css`、`shared/pendingWritesView.ts` | `web/shell/__tests__/taskpane.test.ts`（+4：retry 走对通道 / drop 走对通道 / ok=false 不谎报 / 浏览器·未登录·缺编号直接报错） |
| BUG-03 主进程接线：`l0:pendingWrites:retry` / `:drop` 两个通道 + `pendingActionGate`（登录 + 管理员语义） + 动作日志 `pending-reset-retry` / `pending-drop` | `electron/ipcChannels.ts`、`electron/preload.ts`、`electron/main.ts`、`desktop/hostBridge.ts` | `electron/__tests__/pendingReplay.test.ts`（契约锚点） |
| BUG-05 加密失败 ≠ 未解锁：`coreWrite` 的 seal 失败改抛 `E_L0_SEAL_FAILED`（带原真因文案），不再复用 `E_L0_LOCKED`；`errors.ts` 的文本判据排除历史残档 `[E_L0_LOCKED] L0 加密失败：…` | `core/memagent/memories.ts`、`errors.ts`、`types.ts`（ErrorCode 加码） | `__tests__/l0First.test.ts`（+1：真实 `coreWrite` 走损坏 seal → 抛 `E_L0_SEAL_FAILED`、带 ENOSPC 真因、`isL0LockedError` 为 false）、`__tests__/pendingWrites.test.ts`（BUG-05 组 2 例） |
| BUG-09 pending 目录随数据根迁移：`pendingDir` 改经 `classifiedDir(USER_DATA,'pending')`；`DATA_ROOT_MIGRATE_DIRS` 显式补 `pending`（`dataLayout` 的 `DIR_PLACEMENT` **故意不收** pending，否则会拼成 `<root>/pending/pending`） | `electron/main.ts`、`electron/dataRoot.ts`、`shared/dataLayout.ts` | `shared/__tests__/dataLayout.test.ts`、`electron/__tests__/pendingReplay.test.ts` |
| BUG-10 隔离留痕：`FilePendingStore` 第三参数 `onIssue`，`quarantine`/`unreadable` 两种 issue 都回调；主进程据此写 `pending-quarantine` warn 级动作日志（旧实现零日志） | `core/memagent/pendingStoreFile.ts`、`electron/main.ts` | `__tests__/pendingWrites.test.ts`（+1：真损坏 → 回调 quarantine） |
| BUG-11 启动失败不静默退出：主窗口创建失败 `throw` 交给 `bootstrap` 的 failed 分支（旧实现 `app.quit(); return;` 让用户看到一个无窗口的黑屏/无进程） | `electron/main.ts` | `electron/__tests__/bootState.test.ts`、`setupGate.test.ts`（既有契约） |
| BUG-12 macOS 无窗口时不复活：抽出 `createMainWindow()`，模块级 `recreateMainWindow` 在 `bootstrap` 末尾赋值、`win.on('closed')` 清空；`activate`/`showMainWindow` 优先用它，拿不到才回退 `bootstrap()` | `electron/main.ts` | `electron/__tests__/bootState.test.ts`（`onReentry` 三态） |
| BUG-13 自动嗅探输入加固：`isSystemRoot` 先按**原始 POSIX 形态**（`/etc` `/proc` `/sys` `/windows` `//` UNC）判否，再 `resolve(normalize())`（win32 上 `resolve('/etc')` 会变 `C:\etc` 绕过原判据）；`isSafeName` 拒 `/` `\` `..` | `electron/mcpSniff.ts` | `electron/__tests__/mcpSniff.test.ts`（+2：`..`/UNC/设备路径全拒且正常路径保留、name 带分隔符或 `..` 全拒且中文空格名不误伤） |
| BUG-14 YAML 块作用域：只在 `mcp_servers:` 块内收集候选行，取**最小缩进**那一层为直接子键（旧实现 `^ {2,4}(key):` 扫全文 → Hermes 的 `model:` 被当成服务名，一键写入把用户配置写歪） | `electron/mcpSniff.ts` | 同文件（+2：块内取值正确、块后其它顶层段不越界） |
| BUG-15 自动配方 id 全 ASCII：`[^a-z0-9]` 过滤；纯中文名走 djb2 短哈希 `auto:agent-<8hex>`（显示名仍保留中文，与 id 解耦）——非 ASCII 头值在现代 HTTP 栈上非法，客户端会「配置好了但连不上」 | `electron/mcpSniff.ts` | 同文件（+1：中文名全 ASCII 且稳定、ASCII 名仍走可读 slug） |
| RISK-05 L0 逐条容错：`load()` 只对整文件 JSON 解析/根形状失败抛 `L0StoreCorruptError`（整体隔离）；单个 envelope 形状不对 → 跳过并记 `lastSkippedBlobs`（主进程写 `l0-blobs-skipped`）。旧实现一个坏条目就把整份 `memories.l0.json` 改名 `.corrupt` → 换空库启动 → 所有历史原文「看不见」 | `core/memagent/l0Store.ts`、`electron/main.ts` | `__tests__/l0Store.test.ts`（+2：单条坏只跳过该条、整库不被隔离且无 `.corrupt`；全好时 `lastSkippedBlobs` 为空） |
| RISK-09 降级如实说：`pendingStoreKind` 记录 file/memory，降级时 `error` 级日志 `pending-store-degraded`；`l0:pendingWrites` 的 `source`/`note` 按真实存储形态生成——内存队列必须说「加密存储不可用，重启会丢」，不得继续显示磁盘队列文案 | `electron/main.ts` | `electron/__tests__/pendingReplay.test.ts`（断言 `pendingStoreKind` 与降级标记） |

> A 影响面：L0 错误码（`ErrorCode` 加 `E_L0_SEAL_FAILED`，全仓仅 `memories.ts` 抛、`errors.ts` 判、`pendingWrites` 消费）+ L0 库加载容错 + pending 内核新增 2 个方法（旧调用方零改动）+ 两个新 IPC 通道（`HostMethod` 与 `CHANNEL_TO_NATIVE` 同步补）+ 任务窗 UI + 主进程窗口生命周期 + 自动嗅探三个函数（纯函数，输入输出契约不变）；typecheck 0 error，`verify:fast` 全绿，全量用例与索引检查通过。
> B 效果：达上限的条目有真实出口（重置/丢弃）且非管理员碰不到别人的；加密失败终于暴露真因并进死信，不再伪装成「请解锁」；pending 目录随数据根搬家不丢；隔离与降级都有日志与诚实文案；主窗口创建失败不再静默退出、macOS 关窗后可复活；自动嗅探不会把 `..`/UNC 拼进系统目录、不会把 `model:` 当服务名、中文名写出的 id 一定 ASCII；单个坏 L0 条目不再拖垮整库。
> C 变异：7 项逐项改错——①删 `resetForRetry` 的账户判断 → BUG-03 越权 1 例红；②`memories.ts` 把 seal 失败重包回 `E_L0_LOCKED` → BUG-05 真实写入 1 例红；③`errors.ts` 去掉文本分支历史残档排除 → BUG-05 判据 1 例红；④`mcpSniff` 的 YAML 改回扫全文 → BUG-14 2 例红（含 2 例既有结构判定连带红）；⑤`autoSpecId` 保留中文 → BUG-15 1 例红；⑥`l0Store.load` 改回整库 throw → RISK-05 1 例红。每项都按读原文写回还原、逐字节比对一致，随后 4 个用例文件全绿。**未使用 `git checkout --`。**
> 说明：首轮 M2 只改 `errors.ts` 的 code 分支未触发红灯——查明那条 `if (code === 'E_L0_SEAL_FAILED') return false` 是**死分支**（该 code 本就不等于 `E_L0_LOCKED`），真正的修正在 `memories.ts` 的重包与文本分支对历史残档的排除；据此改写测试补上真实覆盖后才过闸门，未靠调测试蒙混。
> 收尾补记（2026-12-19）：`web/sessions/__tests__/SessionsPage.test.tsx` 首例的 `session:get` 参数断言原为**同步读 `hostCall.mock.calls`**，而详情由 `useEffect` 异步触发——并发 coverage 下列表文本先于 `session:get` 到达，断言读到 `undefined`（`expected undefined to deeply equal [...]`，见 `/tmp/verify149.log`）。改为 `await waitFor(() => expect(...some('session:get')).toBe(true))` 后再取 call 断言参数。A：全量 coverage 515/515 全绿、0 FAIL；B：此前稳定复现的 flaky 消失；C：把 waitFor 判据的通道名改错 → 1 例红（`expected false to be true`），`cp` 还原后 sha256 一致、8/8 绿。**纯测试改动，不进运行时产物，不触发重打包。**


## 批次151（2026-12-19）· 免密登录会话落盘 + 多账号点选
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 免密登录成功后先 `storeSessionId(r.sessionId)` 再 `onSession`（与密码登录/账号菜单切换同口径），避免重挂 iframe 后各页 /api/me 401 连锁重试 | `web/shell/ShellLoginDialog.tsx`（`quickLogin`） | `web/shell/__tests__/ShellLoginDialog.quick.test.tsx`（新增会话落盘用例） |
| 多账号时不再默认预填 `accts[0]`（admin），改为列出全部已保存账号供点选，点哪个用哪个免密登录 | `web/shell/ShellLoginDialog.tsx`（账号框预填条件 + `slm-saved-list`） | 同上（新增多账号列表 + 点选第二账号用例） |
| 账号点选列表样式（复用已有 CSS 令牌） | `web/shell/theme.css`（`.slm-saved-*`） | 视觉由用户实测 |

> A 影响面：typecheck 0 error；check-no-demo 655 文件零命中；code:index 661 源/242 文档一致；全量 515 文件 / 6436 用例全绿。
> B 效果：目标 2 文件 / 82 例绿，钉住会话落盘、多账号不预填 admin、点选指定账号免密。
> C 变异：去掉 `storeSessionId` 且把预填条件改回 `accts.length` → 3 例红灯；cp 还原后 9/9 绿。

## 批次152（2026-12-20）· 代码审查 13 项确定性 BUG 修复
| 改动 | 代码落点 | 测试 |
|---|---|---|
| BUG-01 HTTP body 逐 chunk `toString('utf8')` 割裂多字节汉字 → 三处（feedback/receipt/mcp）改 `Buffer[]` + `Buffer.concat` 后一次性解码；home `readJsonBody` 同口径；TCP 8202 改 `StringDecoder` 流式解码 | `core/memagent/mcpHttp.ts`、`core/memagent/mcp.ts`、`home/server.ts` | `__tests__/mcpHttp.test.ts`（+1：按 1 字节分块发中文正文，落库内容无 U+FFFD） |
| BUG-02 召回门禁时间戳记在 `callTool` 之前 → 参数非法 recall 也解锁；移到 await 成功后记，失败不记 | `core/memagent/mcpHttp.ts` | `__tests__/mcpHttp.test.ts`（+1：query 空的 recall 后 write 仍被硬拦且不落库） |
| BUG-03 `/recall/<id>/receipt` 分支 `consumeEchoReceipt` 裸跑 → 包 try/catch 回 500，`recordCoverageGap` 补 `.catch()` | `core/memagent/mcpHttp.ts` | `__tests__/echoReceiptHttp.test.ts`（+1：注入 queryAudit 抛错 storage，回 500 internal_error 不挂起） |
| BUG-04 member 分支 `decodeURIComponent` 在 try 外 → 加 `safeDecode`，畸形百分号序列保留原串不抛 URIError | `agentOnboard/server.ts` | `agentOnboard/__tests__/server.test.ts`（+1：member 请求 `%ZZ` 有响应不挂起） |
| BUG-05 审计只读镜像增量读把半行当完整行 → 只消费到最后一个 `\n`，未完结部分不推进偏移 | `core/memagent/auditLog.ts` | `__tests__/auditLog.test.ts`（+1：半行不计 skipped、补全后可见） |
| BUG-06 只读镜像审计损坏时降级分支二次构造必再抛 → `FileAuditLog` 加 `emptyOnCorrupt` 选项，降级为空账本 | `core/memagent/auditLog.ts`、`core/memagent/fileStorage.ts` | `__tests__/fileStorage.test.ts`（+1：只读+全坏账本构造不抛、审计空账本可用） |
| BUG-07 CAS 在第一次判定后、第二次判定前就 `splitL0FromRow`（已覆盖密文）→ 移到两次判定都通过之后 | `core/memagent/fileStorage.ts` | 既有 `fileStorage.test.ts` CAS 用例 + 代码审查确认 |
| BUG-08 L0 `items` 普通对象 + `assertMemId` 只校验非空 → `Object.create(null)` + `isSafeMemId` 统一门禁（load/get/getAll/put/deleteNow） | `core/memagent/l0Store.ts` | `__tests__/l0Store.test.ts`（+2：原型键 put 拒绝、load 跳原型键） |
| BUG-09 解密 `createDecipheriv/setAuthTag` 在 try 外 → 纳入 try，非法信封统一抛 `E_AUTH_L0` | `core/memagent/crypto.ts` | `__tests__/l0vault.test.ts`（+1：iv 长度非法抛 E_AUTH_L0 非 TypeError） |
| BUG-10 webhook `event.ts` 未校验 → `Date.parse` NaN 落审计；非法时回落服务器时间 | `core/memagent/webhook.ts` | `__tests__/webhook.test.ts`（+1：非法 ts 审计 ts 为有限数） |
| BUG-11 TCP `tools/call` 把 name 当 method 递归 → 拒绝 JSON-RPC 元方法名 | `core/memagent/mcp.ts` | `__tests__/mcp.test.ts`（+1：tools/call/initialize 名被拒 -32602） |
| BUG-12 L0 `persist()` 固定 tmp 名/失败残留/无目录 fsync → 收敛 `atomicWriteFileSync` | `core/memagent/l0Store.ts` | 既有 l0Store 批量/落盘用例 |
| BUG-13 `FilePendingStore.patch` 无 fsync → 抽 `writeAtomicWithFsync` 与 enqueue 共用 | `core/memagent/pendingStoreFile.ts` | 既有 pendingStoreFile 用例 |

> A 影响面：13 项涉及 11 个生产文件 + 8 个测试文件；typecheck 0 error，code:index 661 源/242 文档一致，全量 515 文件 / 6448 用例通过，check-no-demo 655 文件零命中、check-test-noise 白名单外零残留，`verify:fast` EXIT=0。
> B 效果：中文正文跨 chunk 不损坏；非法 recall 不解锁门禁；回执写失败不挂起；畸形路径不炸进程；审计半行不丢、损坏可读；L0 密文不被 CAS 判定失败覆盖；原型键与非法 id 全拒；解密错误码统一；webhook 审计时间有效；TCP 递归被挡；L0/pending 原子写语义一致。
> C 变异：3 处代码级变异逐项改错——①BUG-02 时间戳移回 await 前 → 门禁用例红；②BUG-08 去掉 load 的 `isSafeMemId` 过滤 → 原型键用例红；③BUG-05 改回消费到 size → 半行用例红。每项 `cp` 备份 + 还原，逐字节确认无变异残留后全绿。**未使用 `git checkout --` 还原变异。**
> 说明：本批全程用 `cp` 备份还原而非 git checkout。中途发现 `mcpSchema.ts` 与 `mcpHttp.test.ts` 的 C2/C3 断言被外部在途工作线写入（HEAD 两处均无 `pass:no-refs`/`必须就地标注`），已还原到 HEAD 文案，只保留本批 BUG-01/02 测试，未把他人改动算进本批交付。

## 批次153（2026-12-20）· 使用端提示词强化「正文必须就地标 [n]」
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 新增 `RAG_CITE_RULE` 单一真源（正文采用某条命中作为事实依据必须句末就地标 `[n]`、不得编造、hits=0 不标、不写就 `pass:no-refs` 空跑）；插入富媒体卡片分支（`markdown-compact` + cardRender 非空，此前完全没提 [n]）；`citeFull` 改用同源规则；`citeCompact` 区分纯文本档与富媒体卡（有 `display.card.hits[].index` 必须标、本条不豁免） | `core/memagent/mcpHttp.ts`（`RAG_CITE_RULE`、`recallEchoNote`） | `__tests__/mcpHttp.test.ts`（+4 断言：widget/auto/plain 三分支含「RAG 就地引用」与 `pass:no-refs`，纯文本档含「本条不豁免」） |
| `recall_memory` 工具描述改为「必须就地标注 [n]…不写正文 [n] 钩子就 pass:no-refs 空跑；纯文本 compact 无编号且未展开明细时才不得凭空标」 | `core/memagent/mcpSchema.ts` | `__tests__/mcpHttp.test.ts`（+2 断言：描述含「必须就地标注 [n]」与 `pass:no-refs`） |

> A 影响面：typecheck 0 error；`mcpHttp.test.ts` 88/88 绿；全量 515 文件 / 6448 用例全绿；code:index 661 源/242 文档一致。
> B 效果：四档指令均带 RAG 硬规则（widget 卡 / auto / 纯文本 compact），工具描述同步；对症回执漏报真因（`auto-feedback-audit.jsonl` 近两天全部 `pass:no-refs`）。
> C 变异：去掉卡片分支的 `RAG_CITE_RULE` → C6 断言红灯；`cp` 还原后 sha256 一致、88/88 绿。
> 说明：本批只提交仓库内改动；另同步了本机使用端提示词（Claude Code `~/.claude/CLAUDE.md`、Codex `.codex/AGENTS.md` 各加「就地引用」段；WorkBuddy 用户级 `MEMORY.md:59` 早有硬规则），不在仓库内。

## 批次154（2026-12-20）· 代码审查 RISK 第一批（安全边界 5 项）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| RISK-01 锁定表 `locks` 无上限、每次登录尝试整表 `persistLock()` → 加 `MAX_LOCK_ENTRIES=1000` 硬上限（先淘汰到期/已清零，再淘汰最久未用）；`persistLock` 仅在快照前后真的变化时写盘 | `auth/loginService.ts`、`home/server.ts` | `auth/__tests__/login.test.ts`（+1：写超上限后 `exportLockSnapshot` 有界且新 key 保留） |
| RISK-02 初始管理员口令明文长期驻留 `home-admin-initial.txt` → 管理员用初始口令首次成功登录后、或管理员改密成功后立即删文件并清内存变量 | `home/server.ts` | `home/__tests__/server.test.ts`（+2：登录后文件消失、改密后文件消失） |
| RISK-09 `verifyBundle` 用 checksums 的 `rel` 直接 `join(dir, rel)` → 先过 `assertSafeRel`，非法路径按 `E_SHARE_CHECKSUM_MISMATCH` 拒绝 | `core/memagent/share/import.ts` | `__tests__/share.import.test.ts`（+1：checksums 含 `../outside.txt` 即使哈希匹配也拒绝） |
| RISK-10 `assertSafeRel` 未挡 Windows ADS/保留名 → 逐段拒绝 `:`、尾随点/空格、`CON/PRN/AUX/NUL/COM1-9/LPT1-9`（含带扩展名）与 NUL 字节 | `core/memagent/share/store.ts` | `__tests__/share.store.test.ts`（+1：6 类非法路径全拒、正常路径放行） |
| RISK-11 `/api/password` 旧密码错误无限试 → 复用内存滑动窗口限速，按账号 5 次/分钟，超限 429 | `home/server.ts` | `home/__tests__/server.test.ts`（+1：5 次 401 后第 6 次 429） |

> A 影响面：typecheck 0 error；login/share/store/import/home server 定向 5 文件全绿；全量 verify:fast 结果见本轮回复。
> B 效果：锁定表有界且无效尝试不再整表落盘；初始口令明文在登录/改密后不留在磁盘；恶意迁移包不能读包外文件；Windows 危险路径名被拒；改密接口不能无限爆破当前口令。
> C 变异：① `assertSafeRel` 去掉 `:` 检查 → RISK-10 用例红灯；② 登录成功分支去掉 `clearInitialAdminFile()` → RISK-02 用例红灯；均 `cp` 备份还原后逐字节确认恢复。

## 批次155（2026-12-20）· 代码审查 RISK 第二批（凭据与进程探测异步化）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| RISK-03 `hash.ts` 的 `scryptSync` 阻塞事件循环（~50–150ms/次）→ 新增 `hashPasswordAsync`/`verifyPasswordAsync`（`node:crypto` 异步 `scrypt`，线程池），哈希格式与同步版互通；同步版保留给测试夹具/离线脚本 | `auth/hash.ts` | `auth/__tests__/hash.test.ts`（+2：异步/同步互校、非法 hash 不抛） |
| RISK-03 登录热路径：`login`/`changePassword` 抽出共用前置判定与收尾（`prepareLogin`/`finishLogin`/`checkNewPassword`），新增 `loginAsync`/`changePasswordAsync`；`DUMMY_PASSWORD_HASH` 改常量预计算（不再 import 时跑 `scryptSync`） | `auth/loginService.ts` | `auth/__tests__/login.test.ts`（+3：loginAsync 全分支、事件循环不被阻塞、changePasswordAsync） |
| RISK-03 `home/server.ts`：`/api/login`→`loginAsync`、`/api/password`→`changePasswordAsync`、`/api/register`→`hashPasswordAsync`（三处均 await；导入别名保持调用点不变） | `home/server.ts` | `home/__tests__/server.test.ts`（既有 HTTP 登录/注册/改密用例走异步路径） |
| RISK-04 `clientProcess.ts`：同步子进程（Powershell/tasklist/ps）→ 异步 `execFile`；`listProcessNames`/`probeRunningClients` 改 async；10s 缓存保留 + 并发调用共享同一在途任务（in-flight 合并） | `electron/clientProcess.ts`、`electron/main.ts`（`await probeRunningClients()`） | `electron/__tests__/clientProcess.test.ts`（缓存 2 例改 await + 新增在途合并 1 例） |
| RISK-04 `agentDetect.ts`：同步 `execFileSync`（CLI where/--version、卸载项 PS/reg）→ 异步 `execFile`；新增并发上限映射 `mapLimit`（CLI 6 并发、卸载项 4 并发，6 键不再串行）；`detectLocalAgents`/`detectCliAgents` 改 async | `electron/agentDetect.ts` | `electron/__tests__/agentDetect.test.ts`（既有纯函数回归）；`agentOnboard/__tests__/probe.test.ts`（+2：异步 detect 命中/失败、抛错降级） |
| RISK-04 `hostScan.ts`：`listProcessNames`/`detectMcpEntries`/`scanHost` 改异步 `execFile`（tasklist/wmic/ps/reg）；`main.ts` IPC `hostScanRun`/`hostAgentDetectRun` 直接返回 Promise（`handleIpc` 原生 await） | `electron/hostScan.ts` | `electron/__tests__/hostScan.test.ts`（既有解析纯函数回归） |
| RISK-04 接入探测链路：`AgentProbe` 允许返回 `Promise<Map>`；`runProbe` 改 async；`AgentOnboardService.testConnect`/`oneClickOnboard` 返回 Promise（同步 fake 也兼容）；`agentOnboard/server.ts` 两处路由 await；`createHostAgentProbe` await `detectLocalAgents` | `agentOnboard/probe.ts`、`agentOnboard/service.ts`、`agentOnboard/server.ts` | `agentOnboard/__tests__/service.test.ts`（+1 异步 probe + 既有用例改 await）、`probe.test.ts`、`a29/e2e` 改 await |

> A 影响面：typecheck（主 tsconfig + electron tsconfig）0 error；lint 0 error；定向 22 文件 301 用例全绿；全量 `verify:fast` EXIT=0（516 测试文件 / 6464 用例全绿、45 工具测试通过、`check-no-demo` 655 文件零命中、`check-test-noise` 8454 条记忆零残留、`code:index:check` 一致）。
> B 效果：登录/改密/注册 scrypt 不阻塞事件循环（定时器先于登录完成执行）；进程/注册表/卸载项探测不再同步子进程串行卡主进程，CLI 与卸载项并发受限；并发运行态探测共享在途任务不再重复拉起子进程；探测链路异步结果被正确 await（含异常降级）。
> C 变异：① `verifyPasswordAsync` 退回同步 → 「事件循环不被阻塞」红灯；② 去掉在途合并 `if (processInflight)` → 并发探测用例红灯（calls 2≠1）；③ `_testConnect` 不 await `runProbe` → 异步 probe 用例 TypeError 红灯；均 `cp` 备份还原。

## 批次156（2026-12-20）· 代码审查 RISK 第三批（8204 HTTP 超时 / 8202 TCP 超时与连接上限）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| RISK-05 8204 HTTP 未设超时 → `runMcpHttpServer` 设 `server.headersTimeout/requestTimeout/keepAliveTimeout` 缺省 30s/60s/5s（与 home/agentOnboard 同口径），可经 `opts.{headersTimeoutMs,requestTimeoutMs,keepAliveTimeoutMs}` 覆盖；传 `headersTimeoutMs` 时同步把 `connectionsCheckingInterval` 缩到 `max(10, min(headersTimeoutMs, 1000))ms`（Node 缺省 30s 检查一次，测试与真实短超时都靠它生效） | `core/memagent/mcpHttp.ts` | `__tests__/mcpHttp.test.ts`（+1：只缩 headersTimeout=80ms、requestTimeout 保持 60s，半请求头 socket 3s 内被断） |
| RISK-06 8202 TCP 无连接超时/无并发上限 → `runMcpServer` 新增 `opts.{idleTimeoutMs=120000, maxConnections=64}` 与 `liveSockets` 集合：空闲超时发 `-32000 连接空闲超时` 后 destroy；超上限的新连接立即回 `-32000 连接数已达上限` 并 `end()` + 1s 兜底 destroy；`stop()` 统一销毁所有存活 socket | `core/memagent/mcp.ts` | `__tests__/mcp.test.ts`（+2：空闲 socket 80ms 被断；maxConnections=1 时第二连接收到上限错误并关闭） |

> A 影响面：两个文件只改建 server/连接回调处，协议解析/工具分发未动；typecheck 双配置 0 error、lint 0 error；mcpHttp 89 例、mcp 定向全绿；全量 `verify:fast` 结果见本轮回复。
> B 效果：慢速/半开 HTTP 连接与空闲/超量 TCP 连接不再长期占住 8204/8202；默认值只收紧连接寿命，不改任何 JSON-RPC 语义。
> C 变异：① `server.headersTimeout` 写死 30s（忽略选项）→ RISK-05 用例红灯（首轮因测试同时缩 requestTimeout 被兜住而仍绿，已把测试改成只缩 headersTimeout 后复测红灯）；② `maxConnections` 判定短路为 false → RISK-06 第二连接用例红灯。均 `cp` 备份还原、sha256 一致。

## 批次157（2026-12-20）· 代码审查 RISK 第四批（写路径一致性与半态回滚）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| RISK-07 分支嫁接目标读-改-写无 CAS（并发写覆盖）→ `graft` 分支改 `buildTarget(t)`（去重补 `mem.mem_id`、confidence 加 `graftConfidenceStep`、`version+1`、`last_access_time/updated_at=now`）+ `compareAndSwapMemory` 最多 5 轮，失败重读最新行；目标已删/缺失即停不复活；storage 无 CAS 能力才退回 `putMemory` | `core/memagent/memories.ts` | `__tests__/merge.test.ts`（+1：`RacingStorage` 首轮 CAS 模拟并发写者写 `concurrent_writer`，最终 `grafted_from` 同时含并发写者与本次嫁接、`version=5`） |
| RISK-08 冲突裁决多次 `putMemory` 无补偿留半态 → 非 dryRun 块加 `wroteOld/wroteNew/wroteMerged` 标记，任一步抛错按反向顺序补偿（删 merged → 恢复 `newM` → 恢复 `oldM`，补偿错误吞掉保留原错上抛），最后原样 `throw e` | `core/memagent/conflict.ts` | `__tests__/conflict.test.ts`（+2：`FlakyStorage` 第 2 次 put 失败、第 3 次 put 失败两种半态均完整回滚、无审计残留） |
| RISK-12 `auditLog` 批量模式 append 先 push records 后落盘（内存超前于磁盘）→ 新增 `pendingRecords`；批量 `append`/`appendMany` 只进 `pending/pendingRecords`，`commitBatch` 落盘成功后才并入 `records` 并清空；非批量 `append`/`appendMany` 改为先 `writeBytes` 再 push `records` | `core/memagent/auditLog.ts` | `__tests__/auditLog.test.ts`（既有批量用例加断言：commit 前 `count()=0`、query 空；+1：commitBatch 写盘失败 count 仍 0，解除失败后提交可见） |
| RISK-13 `putMemory`/`compareAndSwapMemory` 失败时新写 L0 密文成永不清理孤儿 → 新增 `snapshotL0BeforePut`（记录 wroteNew/prev blob/pending 视图/known）与 `rollbackL0AfterFailedPut`（恢复 pending 视图；写了新密文且原状态已知时 `prev ? l0.put : l0.delete`，回滚错误吞掉），两处在 `splitL0FromRow` 前拍快照、catch 中回滚（L0 状态未知时不删，避免误删旧密文） | `core/memagent/fileStorage.ts` | `__tests__/fileStorage.test.ts`（+2：已有旧密文时 put 失败旧密文恢复；首次带密文写入失败 L0 无孤儿） |

> A 影响面：memories/conflict/auditLog/fileStorage 四处写路径，未改读路径与协议；typecheck 双配置 0 error、lint 0 error；merge/conflict/auditLog/fileStorage 定向全绿；全量 `verify:fast` 结果见本轮回复。
> B 效果：并发嫁接不丢对方更新；裁决失败不再留「旧值已归档、新值未归档、conflict_id 已清」半态；批量审计内存视图与磁盘一致；失败的 put 不在 L0 留孤儿密文。
> C 变异：① 嫁接 CAS 重试轮次 `5 → 1` → RISK-07 用例红灯；② 去掉 `wroteOld` 补偿 → RISK-08 用例红灯；③ 批量 append 立即 push `records` → RISK-12 用例红灯；④ putMemory catch 去掉 `rollbackL0AfterFailedPut` → RISK-13 用例红灯。均 `cp` 备份还原、sha256 一致。

## 批次158（2026-12-20）· 代码审查 QUAL 第一批（去重 / 收敛 / 边界修正）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| QUAL-01 `mcpHttp.ts` 同一 `remember` 实现写两份（Map 版与 SessionClient 版）→ 删除基线版，统一泛型 `rememberSession<V>`，两处调用点改 `rememberSession` | `core/memagent/mcpHttp.ts` | 既有 mcpHttp 89 例全绿 |
| QUAL-02 4 套原子写实现 → home `writeJsonAtomic`、`l0KeyringStore.writeFileAtomic`、`dataRoot.writeDataRootPointer` 统一委托 `atomicFile.ts#atomicWriteFileSync`（保留 opts.mode 与异步签名） | `home/server.ts`、`electron/l0KeyringStore.ts`、`electron/dataRoot.ts` | 各模块既有测试回归 + 全量 |
| QUAL-03 两份 JSONL 读写（`auditLog.ts`、`home/server.ts`）→ 新增 `src/shared/jsonl.ts`（`jsonlLine` / `appendJsonlTextSync` / `appendJsonlLineSync` / `jsonlLineEntries`，含偏移与残行标记）；auditLog 删除局部 `lineOf`、home 删除局部 `appendJsonLine` | `shared/jsonl.ts`（新建）、`core/memagent/auditLog.ts`、`home/server.ts` | `shared/__tests__/jsonl.test.ts`（新建 2 例：行序列化/追加字节数；偏移 `[0,8,9,17]`、hasNewline、残行）；home/auditLog 既有用例回归 |
| QUAL-04 `sortBackupsNewestFirst` 用宽口径 `kindOfBackupName !== null` 过滤 → 改 `isRecipeBackupName`（排除 `memories-notes.json` 等非本配方文件） | `electron/backupFiles.ts` | `electron/__tests__/backupFiles.test.ts`（未知/外部文件列表补 `memories-notes.json`） |
| QUAL-05 `recallInsight.ts` 空 catch 吞错 → `console.warn('recall_detail_fold_save_failed', e)` | `core/memagent/recallInsight.ts` | `__tests__/recallInsight.test.ts`（+断言：源码含 warn 与标记，html 含 `recall_detail_fold_save_failed`） |
| QUAL-06 `get_memory` 越权抛含真实 `project_id` 的错误（跨项目存在性探测）→ 统一回落 `{ ok:false, item:null, reason:'记忆不存在' }`，与不存在同口径 | `core/memagent/mcpReadTools.ts` | `__tests__/mcpReadTools.test.ts`（越界项目用例改断言统一回落，不再断言抛错泄 id） |

> A 影响面：typecheck 双配置 0 error、lint 0 error；jsonl 2 例 + 定向 9 文件全绿；全量 `verify:fast` 结果见本轮回复。
> B 效果：原子写与 JSONL 各只剩一套真源（后续修一次全局生效）；备份排序不再把外部 json 当备份列出；fold 落盘失败有日志可查；`get_memory` 不再借错误文案泄露越界项目 ID。
> C 变异：① `sortBackupsNewestFirst` 过滤退回 `kindOfBackupName(n) !== null` → QUAL-04 用例红灯；② 越权分支退回 `reason: 'memory_not_found:' + project_id` → QUAL-06 用例红灯。均 `cp` 备份还原、sha256 一致。

## 批次159（2026-12-20）· 代码审查 QUAL-07（巨型单文件拆分第一批 · 域抽出 + re-export/注入保持调用点不变）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| `sessionCollector.ts` 2045 → 1449 行：解析器区块整体移到新模块 `sessionParsers.ts`（610 行：`ParsedMessage/LineParser/BlockParser`、`stripPluginInjection/isPluginInjected`、`parseClaudeJsonl/parseCodexJsonl/parseScnetJsonl/parseWorkbuddyMd/parseWorkbuddyJsonl/parseDshProjcache/parseWebchatMd`、`readHermesSessions/readZcodeSessions/findHermesCnDb`）；collector 内 `import` 供扫描管线使用并 `export *` 原样对外，函数引用同一份 | `core/memagent/sessionParsers.ts`（新建）、`core/memagent/sessionCollector.ts` | `__tests__/sessionSplit.test.ts`（新建：12 个解析器符号仍从 collector 导出且与 parsers 同一函数引用）；既有 8 个采集器测试文件（46+16 例等）回归全绿 |
| `sessionStore.ts` 1347 → 1204 行：行类型与行→领域对象映射移出到 `sessionStoreRows.ts`（156 行：`SessionRow/TurnRow/HandoffOfferRow`、`FALLBACK_TITLE`、`finiteNumber/clampInt/escapeLike`、`rowToSession/rowToTurn/rowToHandoffOffer`），store 只保留 SQL 与业务方法 | `core/memagent/sessionStoreRows.ts`（新建）、`core/memagent/sessionStore.ts` | `__tests__/sessionSplit.test.ts`（+2：`rowToTurn` 只透出领域字段、role 兜底；`clampInt/escapeLike` 行为不变） |
| `main.ts` 8103 → 7833 行：备份域（`BackupConfig/BackupFileReceipt/defaultBackupConfig/loadBackupConfig/saveBackupConfig/backupPaths/auditArchiveBackupSources/rotateBackups/runBackupOnce/storageSize/listBackups/ensureBackupScheduler/scheduleRelaunch/applyDataRootMigration/importLegacyDbDir`）移到 `electron/backupService.ts`（336 行）；bootstrap 在路径常量赋值后调 `initBackupService({...getter 闭包})`，main.ts 调用点与 `registerBackupIpc` 留在原处（IPC 通道注册扫描仍命中 main.ts），调用名零改动 | `electron/backupService.ts`（新建）、`electron/main.ts` | `electron/__tests__/backupService.test.ts`（新建 3 例：未初始化抛错、配置原子写+缺省合并、`backupPaths` 跟随注入路径+空列表）；`ipcChannels/setupGate/pendingReplay/webchatWindow/auditTickWiring/backupFiles/auditArchiveBackup` 回归全绿 |

> A 影响面：typecheck 双配置 0 error、lint 0 error；定向 15 文件 176 例 + 新 2 文件 6 例全绿；全量 `verify:fast` 结果见本轮回复。
> B 效果：三个巨型单文件共减 615 行（main.ts −270、sessionCollector.ts −596 含加回 import、sessionStore.ts −143）；对外 API 引用同一份（re-export 身份断言钉住），main.ts 调用点未改；备份路径/配置行为由新测试直接驱动验证。
> C 变异：① `backupPaths` 把 l0 指向审计路径 → backupService 用例红灯；② `export *` 收窄成只 re-export 一个解析器 → sessionSplit 用例红灯；③ `rowToTurn` 无条件带出 `ts: null` → sessionSplit 用例红灯（首轮改 role 兜底分支未命中测试输入，改用 `ts` 空值分支后复测红灯）。均 `cp` 备份还原、sha256 一致。

## 批次160（2026-12-20）· 代码审查 QUAL-07 第二批（IPC 域抽出 + 采集源/表结构拆分）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| `main.ts` 7833 → 7484 行：三个 IPC 域整体移到 `src/electron/ipc/`——`registerRefineIpc`（§6f）、`registerRecallHardIpc`（含 appShellState/Set、webchatAuto 五个 handler）、`registerMcpClientsIpc`（§6c）；main.ts 只留同名薄包装函数，调用点零改动；运行期变量（refineQueueDir/llmGateway/recallHard/webchatAutoRef/APP_DATA_DIR/DATA_ROOT_POINTER）一律 getter 读取，不启动时快照 | `electron/ipc/refineIpc.ts`（99 行）、`electron/ipc/recallHardIpc.ts`（170）、`electron/ipc/mcpClientsIpc.ts`（205）、`electron/main.ts` | `electron/__tests__/ipcModules.test.ts`（新建 6 例：refineState 未登录按 info 拒/未就绪/就绪、refineSetEnabled 仅管理员改且落盘、recallHardState 两态、recallHardSet 成员改 B 拒/改 C 放行写审计、appShellState/Set 校验+落地、webchatAutoState 未就绪统一回执） |
| `ipcChannels.test.ts` 注册扫描面扩为 `main.ts + src/electron/ipc/*.ts`（readdirSync 全部 .ts）；「裸 channel 字符串注册」逐文件断言；新增断言 ipc 目录非空 | `electron/__tests__/ipcChannels.test.ts` | 既有 8 例全绿（含 4 个抽出通道仍被计入已注册集合） |
| `sessionCollector.ts` 1449 → 992 行：源目录探测/Agent 归口区（`DefaultSourcesOpts`/`UnsupportedSessionSource`/`normalizeAgentName`/`unsupportedAgentSessionSources`/`agentSessionInventory`/`buildAgentCoverage`/`defaultAgentSources`/`webchatSiteOf`/`agentFor`/`webchatExportSource`）整体移到 `sessionSources.ts`（470 行），`SessionLogSource` 接口真源一并移入；collector `import` 自用 + `export *` 保持对外 API 同一引用 | `core/memagent/sessionSources.ts`（新建）、`core/memagent/sessionCollector.ts` | `__tests__/sessionSplit.test.ts`（+2：8 个函数同一引用、`defaultAgentSources` 缺失目录不编造 + `webchatExportSource` 双角色/`agentFor` 站点后缀） |
| `sessionStore.ts` 1204 → 1106 行：构造函数内联 DDL + Phase 2 就地补列（110 行）移到 `sessionStoreSchema.ts`（117 行：`SESSION_SCHEMA_SQL` + `ensureSessionSchema(db)`），构造函数只调一次；幂等（IF NOT EXISTS + PRAGMA table_info 补列） | `core/memagent/sessionStoreSchema.ts`（新建）、`core/memagent/sessionStore.ts` | `__tests__/sessionSplit.test.ts`（+1：旧库缺 pinned/archived_at/legacy_key 时补齐、四张表齐全、重复调用不报错） |

> A 影响面：typecheck 双配置 0 error、lint 0 error（既有 13 warning）；定向 15 文件 186 例 + 新 ipcModules 6 例全绿；全量 `verify:fast` 结果见本轮回复。
> B 效果：main.ts 再减 349 行、sessionCollector 再减 457 行、sessionStore 再减 98 行；IPC handler 现在可被 vitest 直接驱动（假 deps 捕获 handler，不靠源码文本断言）；ipcChannels 静态门禁覆盖到抽出后的模块。
> C 变异：① refineSetEnabled 管理员闸门短路 → refineSetEnabled 用例红灯；② recallHardSet 成员 B 字段拦截短路 → recallHardSet 用例红灯；③ refineIpc 把 refineState 通道名写成 refineSetEnabled（注册集合缺 channel）→ ipcChannels 合计注册用例红灯（证明扫描面同步生效）；④ webchatExportSource 角色改单角色 → sessionSplit 红灯；⑤ ensureSessionSchema 跳过 legacy_key 补列 → sessionSplit 红灯。均 `cp` 备份还原、sha256 一致。

## 批次161（2026-12-20）· 代码审查 QUAL-07 第三批（L0 / Storage / Setup 三个 IPC 域抽出 + 测试读取目标同步）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| `main.ts` 7484 → 5925 行：`registerL0Ipc`（约 915 行）整块移到 `ipc/l0Ipc.ts`，main.ts 同名薄包装按原签名转发；`llmGateway` / `pendingRecoveryCard` / `homeServerRef` 经 getter 读取（不启动时快照），其余在注册时已赋值的运行期值（storage/l0Store/l0BackupStore/tenantTriple/L0_DB_PATH）直接传入 | `electron/ipc/l0Ipc.ts`（957 行）、`electron/main.ts` | `electron/__tests__/ipcDomains.test.ts`（+2：l0WriteUnlocked 恒读 vault 真值；l0SelfBrowse 未登录拒绝）；`pendingReplay.test.ts` 4 例 + `ipcChannels.test.ts` 全绿 |
| `registerStorageIpc`（约 355 行）整块移到 `ipc/storageMainIpc.ts`；`homeServerRef` 在调用点 3852 时尚未赋值（4076 才赋），必须 getter；其余依赖（requireDataUse / requireDataPlaneSession / requireSessionContext / validateAuditRecord / refreshProxyAccounting / refreshHybridFlags / removeRefineQueueRow 等）经 deps 注入 | `electron/ipc/storageMainIpc.ts`（412 行） | `ipcChannels.test`（通道注册合集仍齐全）+ `ipcDomains` 间接覆盖 |
| `registerSetupIpc`（约 283 行）连同只服务向导的 `trimStr` / `LlmSetupDraft` / `llmDraftInto` 移到 `ipc/setupIpc.ts`；`wizardOpen` 收进 `registerSetupIpc` 闭包（保持 `if (!wizardOpen())` 源文本不变，setupGate 源码契约原样命中）；`llmGateway` 赋值改 `setLlmGateway`，`pendingRecoveryCard` / `recoveryCardExported` 改 getter | `electron/ipc/setupIpc.ts`（404 行） | `ipcDomains.test.ts`（+3：向导已完成时 setupReselectDirs 拒绝且不选目录/不写指针/不重启；向导未完成走 select→persist→relaunch/exit；setupFinish 密码与恢复卡两道门禁拒绝且不写指针） |
| 源码契约测试读取目标随拆分同步：`pendingReplay.test.ts`、`setupGate.test.ts` 的 `main()` / `src()` 改为「main.ts + `src/electron/ipc/*.ts`（readdirSync 排序拼接）」，与 `ipcChannels.test` 同一口径 | `electron/__tests__/pendingReplay.test.ts`、`setupGate.test.ts` | 两文件既有用例全绿（41/41：pendingReplay 5 + setupGate 3 + ipcChannels 8 + ipcModules 6 + storageIpc 10 + webchatWindow 5 + auditTickWiring 4） |

> A 影响面：typecheck 双配置 0 error、lint 0 error（13 既有 warning）；main.ts 仅删除三块 + 薄包装 + 清理 24 个随迁未用导入；`registerL0Ipc`/`registerStorageIpc`/`registerSetupIpc` 调用点与签名未改；bootstrap 顺序未动。
> B 效果：main.ts 再减 1559 行；三个域现可被 vitest 直接驱动（假 deps 捕 handler）；行为契约由 `ipcDomains.test.ts` 直接断言（不再只靠源码文本）；源码扫描契约继续覆盖新家。
> C 变异：① setupReselectDirs 的 `if (!wizardOpen())` 短路 → 向导已完成用例红灯；② l0WriteUnlocked 写死 false → l0WriteUnlocked 用例红灯；③ `replayIfUnlocked('member_write_unlock')` 写错 → pendingReplay 红灯；④ setupFinish 恢复卡门禁写 `if (false)` → setupFinish 用例红灯；⑤ storageMainIpc 把 `IPC.storageLocation` 注册成 `IPC.storageGetMemory` → ipcChannels 合计注册红灯。均 `cp` 备份还原、sha256 一致。

## 批次162（2026-12-20）· IPC handler 行为用例补强（l0Ipc / storageMainIpc）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 新增 `ipcBehavior.test.ts`（28 例）：假 deps + 假 electron 直接驱动 40+ handler 中的关键路径——L0 写解锁（成员三态/管理员）、写锁、pendingWrites 成员/管理员分域与降级口径、pendingRetry/Drop 越权与缺编号、Split/Rebuild 确认口令与未解锁门禁、FilteredView/Rejudge 归属与质量门、SelfView/SelfBrowse 归属/无归属/锁定/审计、OwnerBackfillPreview/Run（备份 L0 文件+批量写 owner+审计）、Recovery 四通道、Blobs 参数上限、Decrypt 缺字段 | 测试 `electron/__tests__/ipcBehavior.test.ts`（新建 746 行） | 28/28 绿；与 `ipcDomains.test.ts`（5 例）、`ipcModules.test.ts`（6 例）互补 |
| storageMainIpc：storageLocation 会话门禁、GetMemory 管理员 admin_read 留痕/成员不留痕、GetProject/ListProjects 私有项目隔离、OpenMemoryFile 路径穿越/不存在/越权/成功导出+打开/打开失败、DeleteMemory 成员拒绝+管理员删除审计+清补炼队列、AppendAudit 成员安全动作拒绝+普通动作强制盖会话身份+管理员 tenant 补齐、PutMemory 参数快照双刷新、tenantGet/Read/Set、ownerBindingsRead/Set、hostAgentDetectConfig 门禁 | `electron/ipc/storageMainIpc.ts`、`electron/ipc/l0Ipc.ts`（实现未改） | 同文件 12 例存储域用例绿 |

> A 影响面：保持源文件与签名不动，仅新增测试文件；定向 `ipcBehavior.test.ts` 28/28、`ipcDomains.test.ts` 5/5、`ipcChannels.test.ts` 全绿。
> B 效果：l0Ipc/storageMainIpc 从「只被间接加载」变为关键 handler 有直接行为断言（权限、门禁、审计副作用、落盘位置），后续回归不靠源码文本或全链路兜底。
> C 变异：① `l0SelfView` 归属判定改成 `if (false)` → l0SelfView 用例红灯；② `storageMainIpc` 的 `if (ctx.role !== 'admin') return;` 去掉 → storageGetMemory 成员不记审计用例红灯。均 `cp` 备份还原、sha256 一致。

## 批次163（2026-12-20）· QUAL-07 第四批（统一周期调度抽出 + 测试临时目录自动清扫）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| `main.ts` 5925 → 5583 行：统一周期调度整块（5114–5455 附近：SCHEDULE_HOST/间隔/时区/开关、runDecayTask/runArchiveTask/runSleepTask/runVerdictReminderTask/runSelfGrowthTask、scheduleRunners、nextDue/lastRun 恢复、runScheduledTask、runScheduleTick、定时器接线）移到 `electron/scheduleService.ts`（404 行）；main.ts 只留 `createScheduleService({ storage, vector, tenantTriple, getSyncHub: () => syncHub, userData: USER_DATA, mlog, actionLog, runAutoReflectSweep }).start()` 接线；`syncHub`/`runAutoReflectSweep` 以 getter/回调注入，定时器、审计字段、日志文案逐字不变 | `electron/scheduleService.ts`（新建）、`electron/main.ts` | `electron/__tests__/scheduleService.test.ts`（新建 9 例：首轮五任务各一次+不重复 tick、FORGETTING_DISABLED 只停 3 项、配置停用只推进不写审计、历史 next_due 未来不跑/过期≥10min catch_up、runner 抛错 status=error 继续后续、tick 重入 busy 跳过、SCHEDULE_DISABLED start 不建定时器、ensureReady 幂等） |
| 测试临时目录自动清扫：`vite.config.ts` 注册 `test.globalSetup: ['./tools/vitest-global-setup.mjs']`，整套测试结束后清理系统临时目录下 `mam-*` 目录（删除失败忽略，不阻断结果）；后续 verify 不再需要人工清 `/tmp/mam-*` | `tools/vitest-global-setup.mjs`（新建）、`vite.config.ts` | 全量 verify 后 `/tmp/mam-*` 应为 0；既有测试不变 |

> A 影响面：main.ts 仅调度块替换 + 清理随迁未用导入（forgetting/echoUtility/sleepCycle/paramsSnapshot 的部分符号/SCHEDULE_*/growthSchedule/regression/evolution/ulid），其余 bootstrap 顺序与 sync reconcile 块未动；`npm run typecheck` 双配置 0 error；定向 scheduleService 9 例 + 两套 IPC 用例全绿；全量 `verify:fast` 结果见本轮回复。
> B 效果：main.ts 再减 342 行，调度器可在 vitest 中直接驱动（注入 runnerOverrides 验证编排）；`/tmp/mam-*` 不再随 verify 累积。
> C 变异：① `catch_up` 判定改成恒 `'cron'` → catch_up 用例红灯；② 配置停用判断（`task.key !== 'decay' && !cfg.schedule[task.key]`）改成 `if (false)` → task-disabled 用例红灯。均 `cp` 备份还原、sha256 一致。

## 批次164（2026-12-20）· QUAL-07 第五批（Trae 采集域 + 清空重采域抽出）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| Trae CN 加密会话库采集整段（库路径/扫描脚本/环境间隔/状态文件/runTraeImport 手动 IPC/自动轮询/traeDbSignature）移到 `electron/ipc/traeIpc.ts`（263 行）：`registerTraeIpc(deps)` 注册 `trae:import` 并按原 bootstrap 位置排自动定时器（`autoStart` 缺省 true）；main.ts 只留接线，`sessionStore`/`storage`/`tenantTriple` 走 getter，`importTraeSessions` 可注入；main.ts 5583 → 5317 行 | `electron/ipc/traeIpc.ts`（新建）、`electron/main.ts` | `electron/__tests__/traeLedgerIpc.test.ts` 10 例：门禁拒绝 / 会话上下文失效释放锁 / 成功落库+机器租户审计+状态 last_sig / 扫描失败不写轮次 / 存储未初始化 / 并发点击被锁 / 自动采集 no_db / 同签名不重扫 / 失败退避 1h 到点重试 |
| 批次35 清空重采整段（resetCollectorCursors / runRecollectCatchUp / ledgerResetPreview / ledgerResetRecollect）移到 `electron/ipc/ledgerResetIpc.ts`（173 行）：collectorCursor/collectorSeen/lastApply/reconciler 经 getter+setter 注入，recollectInFlight 随模块搬出（返回 isRecollectInFlight 供 collectorStatus）；RECOLLECT_MAX_ROUNDS / RECOLLECT_ROUND_GAP_MS 常量收进模块；备份→清空→游标归零→后台追采顺序与审计字段不变 | `electron/ipc/ledgerResetIpc.ts`（新建）、`electron/main.ts` | 同文件 6 例：预览门禁与 sourceCount/recollecting / 非管理员与口令不对拒绝且不备份 / 备份失败拒清空 / 成功链路（备份游标→清空+向量摘除+审计→游标归零→后台追采到空轮）/ 游标写盘失败如实回执 / 追采抛错释放锁 / 轮次上限 exhausted |

> A 影响面：main.ts 只替换两段（Trae 采集 186 行 → 16 行接线；清空重采 104 行 → 15 行接线）并清理随迁导入（importTraeSessions / planTraeAutoRun / TraeAutoState / purgeLedger / scanLedgerForReset / RECOLLECT_* 常量）；其余 bootstrap 顺序未动；`npm run typecheck` 双配置 0 error、lint 0 error；定向 8 文件 81 例全绿；全量 `verify:fast` 见本轮回复。
> B 效果：main.ts 再减 266 行；Trae 导入与清空重采可被 vitest 直接驱动（注入会话存储/扫描器/定时器），权限/口令/备份/游标/审计副作用全由行为断言钉住。
> C 变异：① Trae 手动并发锁 `if (traeImportInFlight)` 改 `if (false)` → 并发用例红；② 采集归属 `visibility: defaultSessionVisibility()` 写死 `'private'` → 成功与自动采集两用例红；③ 手动成功后的 `if (r.ok) writeTraeAutoState(...)` 改 `if (false)` → 状态 last_sig 用例红；④ RESET 口令门禁 `if (...) !== 'RESET'` 改 `if (false)` → 口令拒绝用例红；⑤ 追采终止 `if (s.collected === 0) break;` 改 `if (false) break;` → 成功链路用例红；⑥ 备份游标 `if (existsSync(collectorCursorFile))` 改 `if (false)` → 成功链路用例红。均 `cp` 备份还原、sha256 一致。

## 批次165（2026-12-20）· QUAL-07 第七批（bootstrap 剩余四块全部抽出）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 会话自动采集 + 交接 daemon + 会话历史回填整段（游标/seenHashes、首扫、源白名单与轮转、chat-exports 目录探测、defaultSessionVisibility/onboardCardNames、回填独立游标与 sessionOnly 扫描、reconciler 整轮）移到 `electron/collectorService.ts`（651 行，`createCollectorService(deps)`）。运行期变量（llmGateway/refineQueueDir/tenantTriple/sessionStore）走 deps/getter；回填审计经 deps.appendSessionAudit；对外返回 reconciler/buildSources/回填状态/游标 setter/聊天导出目录 get-set 等 | `electron/collectorService.ts`（新建）、`electron/main.ts` | `electron/__tests__/bootstrapSplit.test.ts`：可见性与卡片名单 / 回填成功链路（sessionOnly+游标落盘+轮次+审计）/ 存储缺失 / 扫描抛错释放锁 / 采集源 webchat 目录跟随与轮转 / detectedAgentNames 合并 |
| 会话域 13 个 IPC（sessionList/Get/Status/BackfillStart/BackfillStatus/Coverage/Handoff/Share/Summarize/Forget/Retention/ExportPack/ImportPack + collectorStatus/collectorTriggerNow）移到 `electron/ipc/sessionIpc.ts`（383 行）；公共账号映射/编辑权/会话审计提到 `electron/sessionAudit.ts`（56 行，采集回填与会话 IPC 共用） | `electron/ipc/sessionIpc.ts`、`electron/sessionAudit.ts`（新建） | 同文件 5 例：回填启动门禁与并发拒绝 / collectorStatus 透传+l0_locked_writes+recollecting / TriggerNow 拒绝零值回执与成功并名单、异常占位 advanced=false / sessionList 过滤与存储缺失 / sessionCoverage 源计数与卡片名单 |
| 网页导出域（chatExportsGet/Follow/Open/Set/Sites、webchatExportStatus/AuditRun/PurgePreview/PurgeRun、webchatExtGet/OpenFolder/OpenBrowser、扩展目录同步、8206 接收端、无头自动采集器）移到 `electron/ipc/webchatIpc.ts`（543 行）；自动采集器与接收端点改为模块级状态，导出 getWebchatAuto/stopWebchatAuto 供退出清理与 recallHard 读取；chatExportsDir 仍由 collectorService 持有并经 get/set 注入 | `electron/ipc/webchatIpc.ts`（新建）、`electron/main.ts` | `electron/__tests__/webchatIpc.test.ts` 9 例：注册即起 8206 + stop 清引用 / Get aligned 与缺目录 / Follow 无探测拒绝与成功写配置切目录 / Set 无窗口拒绝不写盘 / ExportStatus 无记录与有记录 / Sites 统计过滤非站点目录 / PurgePreview 门禁与候选 / PurgeRun 口令与备份失败 / ExtGet 与未知浏览器 |
| MCP（8202/8204）+ Webhook（8203）装配移到 `electron/agentBridge.ts`（191 行，`startAgentBridges(deps)`，getter 读 personalStore/sessionStore/llmGateway/recallHard/tenantTriple）；反思装配（审批密钥、通知 outbox、reflect:* handler、自动反思 sweep 与 2 分钟定时器）移到 `electron/ipc/reflectWiring.ts`（150 行，`await registerReflectWiring(deps)`，hybrid/sessionStore 等走 getter 避免 TDZ） | `electron/agentBridge.ts`、`electron/ipc/reflectWiring.ts`（新建，放 ipc/ 以被 ipcChannels 扫描） | `electron/__tests__/agentBridge.test.ts` 5 例：MCP 双端口参数与 getter 透传 / strictRecallGate 回落环境变量 / roundScopedRecall 环境变量 / Webhook 装配与监听 / refinePipeline 幂等与质量门映射；bootstrapSplit 内 reflectWiring 2 例：handler 全注册+sweep/notifier、自动 sweep 缺库 skip 与无到期会话 |

> A 影响面：main.ts 5317 → 3764 行（本批 -1553）；原 bootstrap 顺序与接线口径不变（Trae/清空重采/调度/Session IPC 调用点沿用原位置语义）；清理随迁未用导入，Vitest 5 下双配置 `npm run typecheck` 0 error、lint 0 error（13 既有 warning）；定向 3 新测试文件 28 例 + 既有 IPC/调度/会话测试全绿；全量 `verify:fast` 见本轮回复。
> B 效果：bootstrap 剩余四个域均可被 vitest 直接驱动（注入假 deps/假 electron/假内核 server），门禁、落盘、审计、互斥与回落逻辑由行为断言钉住。
> C 变异（8 项全红后 cp 还原、sha256 一致）：① 回填空轮终止 `if (turns.length === 0)` 改 `if (false)` → 回填用例红；② `resolveDefaultSessionVisibility(flags)` 写死 'project' → 可见性用例红；③ BackfillStart 并发判断 `if (isSessionBackfillInFlight())` 改 `if (false)` → 并发拒绝用例红；④ `l0_locked_writes` 写死 false → collectorStatus 用例红；⑤ PURGE 口令门禁改 `if (false)` → PurgeRun 用例红；⑥ strictRecallGate 回落环境变量写死 false → 回落用例红；⑦ refinePipeline `ok: !filtered` 改 `ok: true` → 映射用例红；⑧ runAutoReflectSweep `if (!sessionStore)` 改 `if (false)` → sweep skip 用例红。

## 批次166（2026-12-20）· 采集对账真实链路与 webchat 接收端接线端到端用例
| 改动 | 代码落点 | 测试 |
|---|---|---|
| `createReconciler` 支持注入扫描入口 `scan?: typeof scanSessionLogs`（缺省仍用真实 scanSessionLogs）；`createCollectorService` 把 `deps.scanSessionLogs` 透传给 reconciler，使测试注入替身与回填扫描同一调用面，不再绕过注入读真实宿主日志 | `core/memagent/sessionCollector.ts`、`electron/collectorService.ts` | `electron/__tests__/collectorReconciler.test.ts` 7 例：成功写条目/提交/推进游标与不触发退避、扫描抛错占位+退避(2×interval±20%)+游标不落盘、write_failed 部分写不推进+cursor-hold+错误审计、l0_locked 原因优先、commit_failed、session-ingest-failed、连续 6 次失败退避封顶 2h+autoRetryStopped+成功后归零恢复并推进游标 |
| `stopWebchatAuto()` 同步关闭 ingest HTTP 服务（closeAllConnections+close）并清句柄；接收端创建后登记模块级 `ingestServer`，退出/测试收尾真正释放监听端口 | `electron/ipc/webchatIpc.ts` | `electron/__tests__/webchatIngestWiring.test.ts` 3 例：真实监听+runtime/令牌落盘+真实 POST 落盘+状态文件与 chatExportsStatus 回执+同会话覆盖+/clear 回调、8206 被占自动 +1 且 runtime 写真实端口+stop 释放端口、同数据根重启复用令牌 |

> A 影响面：`createReconciler` 未传 `scan` 时行为不变（全部既有 sessionCollector/sessionSplit 测试通过）；`stopWebchatAuto` 新增关闭监听（既有 mock 测试用可选链不受影响）；全量 `verify:fast` EXIT=0：529 文件 / 6587 用例；覆盖率 79.48% 语句 / 83.24% 行。
> B 效果：reconciler 成功/失败/退避/停重试/恢复与 webchat 接收端真实 HTTP 落盘、端口探测、状态回执、停机释放端口均由行为断言钉住。
> C 变异（5 项全红后 cp 还原、sha256 一致）：① `scanFn = opts.scan ?? scanSessionLogs` 改 `scanFn = scanSessionLogs` → reconciler 5 例红；② `failed_l0_locked` 与 `failed` 原因优先级对调 → l0 用例红；③ 退避 `Math.min(backoffCapMs,…)` 去封顶 → 连续失败用例红；④ 端口探测 EADDRINUSE 分支置 false → wiring 3 例红；⑤ stop 不调 `ingestServer.close()` → webchat 端口释放用例红。

## 批次167（2026-12-20）· reconciler 用例去 coreWrite mock + 网页采集隐藏窗/登录窗行为用例
| 改动 | 代码落点 | 测试 |
|---|---|---|
| `collectorReconciler.test.ts` 去 coreWrite mock：改用真实 `FileStorage` + `InMemoryL0BlobStore` + 真实 `L0Vault`（`createTestVault`）+ `JsVectorBackend`，真跑 `coreWrite` 的规则质量门 → L0 加密封存 → 精确去重 → L1 落库 → 审计；仅替换扫描入口，失败路径用 `vi.spyOn(storage,'putMemory'/'commitBatch')` 在存储边界注错，`l0_locked` 用 `createTestVault({setup:false})` | `electron/__tests__/collectorReconciler.test.ts`（测试改造） | 9 例：成功（真行 has_l0 + L0 密文 v2 信封 + audit.jsonl write + 游标）、扫描抛错退避、write_failed 第一条落库/第二条 putMemory 失败不推游标+cursor-hold+错误审计、l0_locked、commit_failed、session-ingest-failed、质量门 filtered（bak_ 进 L0 备份库、不建行、游标照推）、跨轮精确去重（duplicated、不增行）、6 连败封顶 2h+恢复 |
| 网页自动采集登录窗关闭链路修正：仅「仍在 loginWins 在册」的登录窗关闭才触发 `verifySiteAfterLogin`；`openLogin` 的 `loadURL` 失败先摘除名单再销毁窗口，返回错误且不误触发登录后补采（不再残留空白窗让下次 `openLogin` 误返 ok） | `electron/webchatAutoCollect.ts` | 新增 `electron/__tests__/webchatAutoCollect.windows.test.ts` 6 例：隐藏窗（show:false/paintWhenInitiallyHidden/persist 分区/关节流/剥 UA 在 loadURL 前/新窗口 deny+warn/采完销毁）、补齐历史多批复用同一隐藏窗且轮末销毁、登录窗（可见/同分区/剥 UA/relogins 落盘/二次调用 show+focus 复用）、关登录窗真实补采更新 lastRound 且隐藏窗销毁、loadURL 失败返回错误并清名单不补采、stop 销毁登录窗并停止补采 |

> A 影响面：`collectorReconciler.test.ts` 不再 mock 内核写入，9 例全绿；`webchatAutoCollect.ts` 变动仅涉登录窗关闭/失败分支，既有 sequential/ua/config/webchatIpc 142 例全绿；`npm run typecheck` 0 error、lint 0 error（13 既有 warning）；全量 `verify:fast` 见回复。
> B 效果：真实内核质量门 filtered / 精确去重 duplicated / L0 加密封存 / 审计落盘由行为断言钉住；登录窗加载失败不再泄漏窗口与误补采，关窗补采与停机收尾由行为断言钉住。
> C 变异（3 项全红后 cp 还原、sha256 一致）：① 登录窗 closed 回调去掉 `tracked` 判断 → 加载失败用例红（多建隐藏窗）；② `stop()` 不销毁 `loginWins` → stop 用例红；③ `applyScanToStore` 把 filtered 计成 written → 质量门 filtered 用例红。

## 批次168（2026-12-21）· Codex 46 项 P1 批5（HTTP/MCP 协议与解析）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| B-06：`readBody` 改为 `settle once`，`error/aborted/close` 均结束 Promise；超限后继续排空但加可注入排空超时，避免客户端断开或不结束请求体时 Promise 永久悬挂 | `electron/webchatIngest.ts` | `electron/__tests__/webchatIngest.test.ts` 新增 2 例：超限后 `aborted` 立即结束；既不 end 也不断开时靠排空超时结束 |
| B-07：场景卡跳转改用单一 timer ref，卸载/再次点击先清理；`scrollIntoView` 调用前检查函数存在 | `web/growth/GrowthPage.tsx` | `web/growth/__tests__/GrowthPage.test.tsx` 新增 1 例：卸载后 timer 不触发，目标缺 `scrollIntoView` 不抛错 |
| B-08/B-09：MCP HTTP 层识别无 `id` 的 `notifications/*` 并返回 204 空响应；JSON 解析、顶层对象校验、会话/RPC 执行、序列化分段捕获，分别返回 -32700/-32600/-32603；带 id 的通知按原 id 回包 | `core/memagent/mcpHttp.ts` | `core/memagent/__tests__/mcpHttp.test.ts` 新增 2 例：通知 204 空响应、解析/非法请求错误码分流 |
| B-11：Webhook 查询串改用 `new URL(...).searchParams`，支持 `?hash=`、多参数与 `%2B/%3D/%26` 解码，兼容旧 `?=hash` | `electron/webhookServer.ts` | `electron/__tests__/webhookServer.test.ts` 新增 1 例：多参数与百分号解码 |
| B-15：Home `readJsonBody` 解析后校验普通对象，合法 JSON 的 null/数组/标量稳定返回 400 | `home/server.ts` | `home/__tests__/server.test.ts` 新增 1 例：顶层非对象 400 invalid_json |

> A 影响面：5 个源文件 + 5 个测试文件；`npm run code:index -- --write` 后 682 源码 / 242 文档；`typecheck` 双配置 0 error；`lint` 0 error（13 既有 warning，均非本批文件）；`test:tools`、`code:index:check`、`check:no-demo`、`check:test-noise` 全通过；全量 vitest 531 文件 / 6614 用例通过。工具包装层最后报安全策略拦截，但完整门禁输出已落盘且测试摘要完整。
> B 效果：6 项定向用例全绿；定向 5 文件 210 用例全绿。
> C 变异（6 项均红灯后 `cp` 还原、sha256 一致）：① 去掉 B-06 排空超时与 error 兜底 → 超时用例红；② 关闭 B-07 卸载清理并去掉方法检查 → `el.scrollIntoView is not a function` 红；③ B-08 改回 200 回包 → 204 用例红；④ B-09 非法请求码改 -32700 → -32600 用例红；⑤ B-11 忽略 `hash=` 参数 → 解码用例红；⑥ B-15 跳过顶层对象校验 → 400 用例红。

## 批次169（2026-12-21）· Codex 46 项 P1 批6（B-03 服务端字段继承 / B-12 账本校验失败不折叠）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| B-03：`configure` 的 `existing` 分支改为「校验前无条件继承服务端维护字段」（`keyHash/keyTail/keyRotatedAt/keyGraceUntil/keyRevoked/tested/lastTest/requestId/circuit/status`），客户端传入一律不采信；校验后 `circuit==='OPEN' ? DEGRADED : CONFIGURED` | `agentOnboard/service.ts` | `agentOnboard/__tests__/a29.test.ts` 新增 2 例：重复配置保留 keyHash/keyTail/keyRotatedAt；伪造注入 keyRevoked/tested/lastTest/circuit/keyHash 全部被丢弃 |
| B-12：抽出纯函数 `checksumFailOf(ledgerDir)`，账本缺失 / 读失败 / JSON 非法 / 顶层非对象 / `memories` 类型非法一律返回 `fail:null + error`，只有成功扫完才给数字（可为 0）；`computeChecksumFail` 转发并把诊断写入 `MonitorStats.checksumError`，审计 `agent_probe` 行同步带上 | `electron/agentProbe.ts` | 新增 `electron/__tests__/b12ChecksumFail.test.ts` 5 例：未初始化双 null、缺失诊断、JSON 非法诊断、结构非法诊断、成功扫描才给真实失败数/0 |

> A 影响面：2 个源文件 + 1 个测试文件新增 + 1 个测试文件追加；`npm run code:index -- --write` 后校验一致；`typecheck` 双配置 0 error；`lint` 0 error；`test:tools`、`code:index:check`、`check:no-demo`、`check:test-noise` 全通过；全量 vitest 通过。
> B 效果：定向 7 文件 104 用例全绿（`a29`/`service`/`server`/`agentProbe`/`b12ChecksumFail`/`metricsHonesty`/`MonitorPage`）。
> C 变异（2 项均红灯后 `cp` 还原、sha256 一致）：① B-03 去掉 `card.circuit = existing.circuit` → 伪造注入用例红；② B-12 异常分支改回 `{ fail: 0, error: null }` → JSON 非法用例红。

## 批次170（2026-12-21）· Codex 46 项 P1 批7（B-23~B-27 插件/扩展/会话回链）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| B-23：末尾卡片轮次水位 `tailMaxTurn` 移进按 sessionId 隔离的会话 store（曾为插件全局单值，A 会话高轮次会压掉 B 会话第 1 轮的卡片）；抽纯函数 `tailGateOf(state, turnOrder)`（推进水位 + 平局可见），无 session 标识才退回 `orphanTailState` 兜底 | `dsh-plugins/memagent-recall-card/client.js` | `tools/__tests__/dshRecallCardParse.test.mjs` 新增 2 例：跨会话隔离（A@50 不压 B@1）、orphan 水位不泄漏进正常会话 |
| B-24：`SessionTurnLinkResult` 增加 `error?: string`；`linkTurnMemories` 的 catch 不再与「无需链接」同形返回 `{linked:0,unlinked:0}`，失败带 `回链执行失败：<诊断>`；成功零命中形状不变（collectorService 的 `mlog('session:turn-link', …)` 自动带出 error） | `core/memagent/sessionTypes.ts`、`core/memagent/sessionStore.ts` | `core/memagent/__tests__/sessionStore.test.ts` 新增 1 例：monkey-patch `db.exec` 注错 → 必须带 error 且诊断入文；还原后恢复正常回链语义 |
| B-25：`writeStoredSig` 回报持久化结果（true/false，失败 console.warn），不再吞异常假装成功；历史交付段「签名没记上就不落断点」（否则账本没记+断点已落=永久漏采），回执新增 `sigPersisted/contentKeyPersisted`；`exportOneTab` 返回值带 `sigPersisted` | `browser-extension/webchat-exporter/background.js` | 新增 `tools/__tests__/webchatExporterBg.test.mjs` 11 例（chrome.storage 替身加载真实实现）：写成功/写失败回报/空键不写 |
| B-26：统一异步消息桥接 `respondAsync(sendResponse, promise)`——成功/失败恰好各回一次（reject 不再让弹窗永久忙等）；GET_STATUS/EXPORT_CURRENT/EXPORT_ALL/EXPORT_HISTORY/RESET_EXPORTS 五入口全部改走 | `browser-extension/webchat-exporter/background.js` | 同上：resolve 回原值一次、reject 回 `{ok:false,reason}` 一次 |
| B-27：`clearExportAccounts` 返回结构化 `{ok,cleared,reason?}`（读/写 storage 失败不再折成 0）；重置编排改经 `resetHooks` 间接调用，去重账清理失败**中止重导**并如实报告（旧签名仍会挡重导，不得谎报成功）；页面旧指纹清理失败只 warn 不中止 | `browser-extension/webchat-exporter/background.js` | 同上：清账成功/读失败/写失败/中止重导（runHistorySites 不得被调）/全成功编排/宿主清空失败仍中止第一步 |

> A 影响面：2 个 TS 源文件 + 2 个 JS 插件文件 + 1 个新测试文件 + 1 个测试文件追加；`code:index --write` 后 `--check` 一致；`typecheck` 双配置 0 error；`lint` 0 error；`test:tools` 58/58、`check:no-demo`、`check:test-noise` 全通过；全量 vitest 532 文件 / 6622 用例通过（首轮 3 例超时/断言抖动，隔离重跑 110/110 全绿后复跑全量全绿）。
> B 效果：DSH 插件与扩展走测试接缝（`__memagentRecallCard` / `__webchatExporterTest`）加载**真实实现**而非另抄一份；跨会话串卡、失败冒充零结果、吞存储异常、弹窗忙等、谎报重置成功均由行为断言钉住。
> C 变异（5 项均红灯后 `cp` 还原、sha256 一致）：① `tailGateOf` 固定读 `orphanTailState`（复现全局水位）→ B-23 两例红；② B-24 catch 去掉 error 字段 → B-24 用例红；③ `writeStoredSig` 吞错改回 true → B-25 用例红；④ `respondAsync` catch 不回 sendResponse → B-26 用例红；⑤ 重置编排 `if (!accounts.ok)` 改 `if (false)` → 中止用例红。

## 批次171（2026-12-21）· Codex 46 项收官（R-01~R-14 + Q-01~Q-04）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| R-01：会话/权限闸门先于请求体读取（匿名大 body 直接 401 断流，不再被读取/缓存）；拒绝后 req.resume() 排空 | `agentOnboard/server.ts` | `server.test.ts` +1：无会话 2MiB body → 401（旧实现先读满 1MiB 再 413） |
| R-02：`pendingStoreFile.patch` 按 ID promise 队列串行化（Map 只留在途条目，settle 自删）；只 ENOENT 静默，JSON 损坏/payload 类型非法如实上抛 | `core/memagent/pendingStoreFile.ts` | `pendingWrites.test.ts` +2：并发 10 patch attempts 全保留；ENOENT 幂等 + JSON 损坏 rejects |
| R-03：probe 调度抽 `createProbeScheduler`（在途保护 + 统一 catch，杜绝重叠执行与未处理拒绝） | `electron/agentProbe.ts` | `agentProbe.test.ts` +1：在途 trigger=false、结束后恢复、异常轮不冒泡 |
| R-04：`ScheduleService.start` 幂等 + 新增 `stop()`（保存 first/interval 句柄，shutdown 可清理） | `electron/scheduleService.ts` | `scheduleService.test.ts` +2：start 两次只排一轮；stop 后 tick 不再触发 |
| R-05：`registerReflectWiring` 返回 `dispose()` 停自动反思定时器 | `electron/ipc/reflectWiring.ts` | `reflectIpc.test.ts` +1：spy clearInterval 断言 dispose 真触发 |
| R-06：dsh feedback fetch 全程置于 AbortSignal.timeout 边界（连接 + text() 同界；超时可注入便于测试） | `dsh-plugins/memagent-recall-card/index.js` | `dshRecallCardParse.test.mjs` +1：fetch 挂起/text() 挂起均在超时内报「超时无响应」 |
| R-07：client.js `stores` Map LRU 上限 50（settle 自删模式：无监听淘汰、被订阅不淘汰、触碰续期） | `dsh-plugins/memagent-recall-card/client.js` | 同上 +1：无监听旧 store payload 被清；被订阅 store 不淘汰 |
| R-08：新增 `countSessionOwners()`；main.ts 仅单用户（≤1 owner）自动归属，多账号跳过并落 warn 审计（无主会话保持 NULL 待认领） | `core/memagent/sessionStore.ts`、`electron/main.ts` | `sessionStore.test.ts` +1：owner 去重计数 + 门禁模拟 |
| R-09：会话可见性改白名单——仅显式 `project` 放行，空值/未知枚举 fail-closed（写入路径已兜底 'private'） | `core/memagent/mcpAuth.ts` | `mcpAccountScope.test.ts` +1（2 断言组）：变体枚举全拒 |
| R-10：gateway 核心抽 `recallGatewayCore.mjs`——`GatewayHttpError` 类型化 400/413（不再全 502）+ `forward` 单次 settle + 客户端断开销毁上游 | `tools/recall-gateway.mjs`、`tools/recallGatewayCore.mjs`（新） | 新 `toolchainSafety.test.mjs`：400/413 分类 + forward resolve 一次 |
| R-11：collect-daemon `--once` 失败 exit 1 + 机器可读错误（抽 `collectDaemonOnce.mjs` 判定） | `tools/collect-daemon.mjs`、`tools/collectDaemonOnce.mjs`（新） | 同上：onceExitPlan 两态 |
| R-12：变异验证崩溃安全——备份+manifest，SIGKILL 后由下次启动 `recoverPendingMutations` 兜底恢复；spawnSync status=null/signal/spawn 失败单列「环境故障」不再冒充转红 | `tools/verify-webchat-id-mutations.mjs`、`tools/verifyMutationSafety.mjs`（新） | 同上：spawn 三分类 + 备份/恢复/manifest 往返 |
| R-13：test-gate 单次尝试 watchdog（默认 20min，env 可调）强杀在途 vitest；CI 全部 job `timeout-minutes` | `tools/testGateSpawn.mjs`（新）、`tools/test-gate.mjs`、`.github/workflows/ci.yml` | 同上：假命令 hang → timedOut=true 强杀 |
| R-14：打包时间戳毫秒+pid；原子 lockfile（活实例拒绝、stale 锁接管、损坏锁接管、退出清理） | `tools/packageLock.cjs`（新）、`tools/package-builder.cjs` | 同上：毫秒唯一性 + 互斥/stale/损坏三场景 |
| Q-01：hook 依赖补齐——Workspace 3 处补 `openLoginDialog`；GrowthPage activityRows 依赖改 `real?.regressionRecords`（局部每渲染新数组会让 memo 每帧失效）；顺手清 5 个 lint error | `web/shell/Workspace.tsx`、`web/growth/GrowthPage.tsx`、`host-hooks/session_review_patch.mjs` | lint：11 warnings 0 errors（3+1 处 Q-01 警告消失，其余为范围外既有基线） |
| Q-02：跨租户契约强化——大小写/空白变体仍 403 且成员同变体命中同卡；并发租户 configure 互不串写、审计不串租户、跨租户不可见 | `agentOnboard/__tests__/server.test.ts` | +1（多断言组） |
| Q-03：`resetAgentProbeState()` 显式重置（timer/deps/samples/熔断/缓存全清）；`ensureSlow` 对 reset 竞态做两段空值保护 | `electron/agentProbe.ts` | `agentProbe.test.ts` +1：重置后全回初始态 |
| Q-04：content.js `seenEls` 从 Set(引用) 改 Map(引用→标题)——虚拟列表回收复用时同引用换标题视为新条目（消除漏采误挡） | `browser-extension/webchat-exporter/content.js` | `toolchainSafety.test.mjs` 静态语义断言（页面脚本闭包依赖 document，无 DOM 环境做行为级验证） |

> A 影响面：`code:index --write/--check` 一致（682 源码/242 文档）；双配置 typecheck 0 error；lint 0 error（11 warnings 为基线）；`test:tools` 72/72；`check:no-demo`、`check:test-noise` 通过；全量 vitest **532 文件 / 6634 用例 / 0 errors**。
> B 效果：每项均有定向行为断言（新增/更新 12 个测试文件）；Q-01/Q-02 的 B 证据为 lint 消差与多断言组。
> C 变异（均红灯后 `cp` 还原、sha256 一致）：R-01 401→413 红；R-02 ENOENT 吞一切/JSON 吞错红；R-03 在途检查失效红；R-04 start 幂等失效红；R-05 dispose 空转红；R-06 去 signal 红；R-07 不淘汰红；R-08 COUNT(DISTINCT)→COUNT 红；R-09 白名单回 true 红；R-10 400→502 红；R-11 失败仍 0 红；R-12 status=null 判失效红；R-13 watchdog kill 删除红（限时 race harness：还原后绿基线 0、变异 1）；R-14 alive 检查失效红；Q-03 reset 不清 deps 红（unhandled error 路径，如实记录）；Q-04 seenEls 回退 has() 红；Q-01/Q-02 为 lint/测试增强，C 用一致性检查替代（无独立运行时行为）。

## 批次172（2026-12-22）· Codex 冷启动严格召回收口
| 改动 | 代码落点 | 测试 |
|---|---|---|
| 冷启动召回 RPC 内部超时 `2500 → 4500ms`；Codex `--strict` 的 initialize/召回响应做结构化校验，工具错误、无 `structuredContent.hits` 或无法解析均 fail-closed，其它宿主保持 fail-open | `core/memagent/recallHook.ts` | `core/memagent/__tests__/recallHook.test.ts`：超时下限 + 既有严格/宽松分支 |
| Codex 宿主 hook 超时 `5 → 8s`，写入 `commandWindows` 与 `onFailure:block`；仅 `force_recall` / 复盘补漏 / Stop 复盘三闸门使用 `--strict --client codex`，交接钩子仍 fail-open；Codex 首次可安全创建 `hooks.json`，必需源缺失、非法 JSON 或未知顶层字段整次拒绝改写 | `electron/hostHookInject.ts`、`electron/recallHard.ts`、`tools/install-force-recall.mjs` | `electron/__tests__/hostHookInject.test.ts` 新增创建/保留/幂等/必需源缺失/非法结构 6 例；`recallHard.test.ts` 锁 8s |
| Windows coverage 固定 `--maxWorkers=1`，规避 jsdom 导航后 native `0xC0000409`；前端自定义引擎输入用例由逐字符 `userEvent.type` 改为原子 `fireEvent.change`，语义不变并消除全量覆盖下的丢字抖动 | `package.json`、`web/params/__tests__/LlmEngineCard.test.tsx` | `LlmEngineCard.test.tsx` 13/13；串行全量覆盖 533 文件 / 6644 用例全绿（630.55s） |

> A 影响面：3 个运行时 TS 源文件 + 1 个安装脚本 + `package.json`；4 个测试文件更新；`code:index --write/--check` 后一致；双配置 typecheck、lint、`test:tools`、`check:no-demo`、`check:test-noise` 通过。
> B 效果：旧端日志证明 8204 在 `06:58:03` 已 `bootstrap:done`，`06:58:52` 首次召回仍 `rpc_error`，随后成功；扩展超时后实机 `recall-hook-status.json` 为 `status=ok,hits=6`（`2026-12-22T07:04:12.242Z`）。Codex `hooks.json` 由启动自动注入更新并在新进程冷启动后复测。
> C 变异：`HOOK_TIMEOUT_MS` 由 `4500` 临时改为 `2499` → `recallHook.test.ts` 红灯（`21` 项中 `1` 项失败：`expected 2499 to be greater than or equal to 4500`）；`apply_patch` 原样恢复 `4500` 后同文件 `21/21` 全绿。恢复后 diff 仅保留预期的 `2500 → 4500` 改动。

## 批次173（2026-12-22）· Codex 46 项三项遗留收口（Q-02/Q-04 测试 + 11 条 exhaustive-deps）
| 改动 | 代码落点 | 测试 |
|---|---|---|
| Q-02：持久化失败分支注入可执行测试——用「父目录是普通文件」造 `mkdirSync` ENOTDIR，不打真磁盘不 mock；断言 500 + `ok:false` + `持久化失败` 文案 + `persist_failed` 审计 + 磁盘未生成 | `agentOnboard/__tests__/server.test.ts` +1 | 定向 18/18；删除 500 回执分支 → Q-02 用例红（200≠500） |
| Q-04：判重逻辑抽纯函数 `isSeenElement`/`recordSeenElement`（引用→标题双键），content.js 改调用；跳过判定从内联搬进 core.js 供单测直接 import | `browser-extension/webchat-exporter/shared/core.js` +2 函数/+2 导出、`content.js` 2 调用点、`toolchainSafety.test.mjs` 断言口径改、`web/__tests__/b28.test.ts` mock core 补 2 函数 | 新 `webchatSeenElements.test.ts` 4/4（同引用换标题必放行）；`isSeenElement` 退回 `has()` → 2 例红 |
| 11 条 exhaustive-deps 全归零：RetrievalPage 加 disable+理由、MetricGrid 去 useMemo 直接算、MonitorPage/MemoryLayeredPage/GrowthPage 依赖改稳定引用并体内内联 `?? []`、AgentOnboardPage 补 `refreshStats`、McpClientsPanel 预计算 conflict/invalid 标量 | `web/{retrieval,monitor,memory,growth,AgentOnboard}` 7 文件 | `npx oxlint src browser-extension` 0 warning/0 error；7 处回退旧形态 → 复现 10 条告警（McpClientsPanel 两处 filter 合并报 1） |
| 顺带补齐既有类型缺口 `REASON_ZH` 的 `bad_project`/`tool_error` 两键（`HookFailReason` 已含但中文表漏，长期 typecheck 红） | `core/memagent/mcpHookTools.ts`、`__tests__/mcpHookTools.test.ts` 枚举扩到 9 键 | 双配置 typecheck 0 error；mcpHookTools 8/8 |

> A 影响面：9 个源码/测试文件改动 + 2 个新测试文件；`code:index --write/--check` 一致；双配置 typecheck 0 error；oxlint 1225 文件 0 warning/0 error；`test:tools` 72/72；`check:no-demo`、`check:test-noise` 通过；全量 vitest **533 文件 / 6643 用例 / 0 failed**。
> B 效果：Q-02 用真实 500 分支行为断言钉住「持久化失败不冒充成功」；Q-04 用 4 例钉住「同引用换标题必须放行」；11 条依赖告警全部归零且 oxlint 两次复核一致。
> C 变异（3 项均红灯后 `cp` 还原、sha256 全部 OK）：① server.ts 删 500 回执 → Q-02 用例红；② `isSeenElement` 退回 `seenMap.has(el)` → Q-04 两例红；③ 7 处 exhaustive-deps 修复回退旧形态 → oxlint 由 0 复现 10 条告警。均在仓库根 `sha256sum -c` 核对 9 文件全部 OK。

## 批次174（2026-12-22）· 补记 Codex 46 项高危 15 条（文档追溯缺口，非新代码）
> 说明：B-01/02/04/05/10/13/14/16/17/18/19/20/21/22/28 的代码修复已在提交 `81dad27`（批次168~173）落地并经三道闸门验证，但前序批次只按「批次」写文档、未按 46 项编号逐项对齐，导致 `code-map.md` 与 `specs/` 全局零条目。本批纯补文档索引，不改任何运行时代码；`git blame` 逐行确认修复行归属 `81dad27` 或更早提交。

| 改动 | 代码落点 | 测试 |
|---|---|---|
| B-01：授权与业务统一走 `service.findCard()` 归一化解析；`/discover` 真实字段是 `name` 不是 `agent_name`，堵住大小写/空白变体绕过授权改写他租户卡片 | `agentOnboard/server.ts:349,362` | `server.test.ts`「B-01：member 用大小写/空白变体访问他租户卡片仍被 403 拦截」 |
| B-02：租户作为请求级不可变快照逐层传给 service，废弃共享可变 `this.tenant`；backend 分支与卡片租户写入同步透传 | `agentOnboard/server.ts:378`、`service.ts:207,325,498` | `server.test.ts`「B-02：并发两租户探测，卡片与审计写入各自租户」+ 跨租户 configure 多断言组 |
| B-04：仅成功变更请求落盘；失败请求不写盘，persist 抛错返回 500 + `persist_failed` 审计 | `agentOnboard/server.ts:431`（分支体 433-444） | `server.test.ts`「B-04：校验失败/版本冲突请求不落盘」+ Q-02 持久化失败用例（批次173） |
| B-05：加载状态仅 `ENOENT` 当空状态；损坏文件隔离备份 + fail-closed，启动日志记原因 | `agentOnboard/server.ts:118` | `server.test.ts`「B-05：状态文件损坏时拒绝启动并隔离备份」 |
| B-10：`FilePersonalStore.put` 先备份旧值，原子 `save()` 失败回滚内存，杜绝磁盘/内存分叉 | `core/memagent/personalStoreFile.ts:133` | `personal.test.ts` describe「B-10：FilePersonalStore.put 落盘失败回滚内存」 |
| B-13：home 审计基准文件损坏/结构非法不再静默置空后覆盖——隔离原件、标记基准损坏、保全证据 | `home/server.ts:279,514` | `home/__tests__/server.test.ts`「B-13：审计基准文件损坏 → 隔离备份 + 不覆盖原件」 |
| B-14：锁定快照损坏/结构非法不再静默当空表——隔离原件、标记、禁止 `persistLock` 覆盖证据 | `home/server.ts:314,527` | `home/__tests__/server.test.ts`「B-14：锁定快照损坏 → 隔离备份 + 不覆盖原件」 |
| B-16：账号变更构造变更前快照，多阶段变更走事务提交；写盘失败全量回滚内存账号与会话变更 | `home/server.ts:546,873,1298,1466`、`auth/loginService.ts:119` | 无专属 B-16 用例；由同级 `home/server.test.ts` 账号/注册回归间接覆盖（如实标注，未新增定向断言） |
| B-17：密码策略先原子落盘成功再更新内存；磁盘失败返回 500 且不采用新值 | `home/server.ts:377,1502` | `home/__tests__/server.test.ts`「B-17：策略保存失败返回 500，内存策略不采用新值」 |
| B-18：`takeHandoffOffer` 无调用方身份只能领广播任务（`target_agent IS NULL`），不能靠 `opts.target_agent` 缺失绕过定向限制 | `core/memagent/sessionStore.ts:1087-1096` | `sessionStore.test.ts`「B-18：无调用方身份时不得领取定向任务」 |
| B-19：目标过滤下推 SQL（`target_agent IS NULL OR target_agent = ?`），队首是他人定向任务不再阻塞后续可领任务 | `core/memagent/sessionStore.ts:1087-1096` | `sessionStore.test.ts`「B-19：队首是他 Agent 的定向任务不阻塞后续可领任务」 |
| B-20：先原子领取 offer，再生成交接包；生成失败 CAS 回滚为 pending + 超时回收，任务不永久消失 | `core/memagent/mcpSessionTools.ts:448`、`sessionStore.ts:1114` | `mcpSessionTools.test.ts` describe「B-20：交接领取生成的中间态失败必须回滚 offer」 |
| B-21：显式 `session_ids` 按 ID 精确查询 + 逐条可见性校验，不再只在最近 2000 条窗口里找 | `core/memagent/sessionHandoff.ts:551` | 无专属 B-21 用例；由 `mcpSessionTools.test.ts` 既有 `session_ids` 交接用例间接覆盖（如实标注） |
| B-22：`collectVisible` 租户/可见性谓词下推 SQL、`total` 用数据库真值，不可见记录不占分页窗口 | `core/memagent/mcpSessionTools.ts:130` | 无专属 B-22 用例；由 `mcpSessionTools.test.ts` 可见性/`share_session` 用例间接覆盖（如实标注） |
| B-28：`processedLabels` 仅在交付成功或确认重复后写入，点击失败/未切换/未读到内容/交付失败不落断点 | `browser-extension/webchat-exporter/content.js:295,390,395` | `web/__tests__/b28.test.ts` describe「B-28：失败项不得进入 processedLabels 断点」 |

> A 影响面：纯文档补记 15 条，零运行时代码改动；`code:index --write/--check` 后 682 源码 / 242 文档一致；工作区此前已提交且干净（`81dad27`），本批不触发重新打包。
> B 效果：15 项逐条对齐「编号 → 代码落点 → 测试」；12 项有专属行为用例，B-16/B-21/B-22 三项如实标注为间接覆盖、未伪造定向断言。
> C 变异：纯文档补记，无代码级变异——以「逐项 `grep -c` code-map 命中数从 0→1」+「`git blame` 修复行归属核验」作为一致性检查替代，不伪造代码级红灯。

## 批次175（2026-12-23）· 46 项定向补强（B-02/B-04/B-16/B-21/B-22/Q-02/R-08）

| 项目 | 改动 | 代码落点 | 定向测试 |
|---|---|---|---|
| B-04 | 写请求使用隔离草稿与 JSON 深拷贝；构造候选卡片/审计后先原子写盘，成功才替换 live 内存，写盘失败回滚草稿并返回 500 | `agentOnboard/server.ts:90,112,422,486` | `agentOnboard/__tests__/server.test.ts`「Q-02：持久化失败…」 |
| Q-02 | 在持久化失败回执之上补强内存与重启断言：失败请求不得提交卡片/审计，恢复写盘后只恢复成功请求 | `agentOnboard/__tests__/server.test.ts:520` | 同文件定向测试：GET 内存为空、磁盘不存在、重启仅见第二次成功卡片 |
| B-16 | 账号更新/改密先完成账号文件提交，再写审计、吊销会话、删除初始口令文件；写盘失败全量回滚内存；成员同步异常独立记录且不回滚已提交账号 | `home/server.ts:549,1331,1488` | `home/__tests__/server.test.ts:1484,1529,1566`（含两次回滚与成员同步失败不回滚） |
| B-02 | `OnboardBackend` 六方法新增请求租户参数；service 逐次透传同一 `TenantStamp`，client 兼容接收并忽略本地镜像后端参数 | `agentOnboard/service.ts:324-326,377,406,436,527`、`agentOnboard/client.ts` | `agentOnboard/__tests__/service.test.ts:186`「六个后端方法逐次透传同一个请求级租户快照」 |
| B-21 | 保留显式 `session_ids` 精确查询与逐条可见性校验，新增超窗口遮挡回归：2401 条较新会话存在时旧可见命中、旧隐藏项拒绝且无泄密 | `core/memagent/sessionHandoff.ts:551` | `core/memagent/__tests__/sessionHandoff.test.ts:227` |
| B-22 | 删除 `collectVisible()` 的 12×200 固定扫描窗口；`runListSessionsTool` 直接使用 `SessionStore.listSessions` 的真实 `items/total/hasMore` | `core/memagent/mcpSessionTools.ts:140` | `core/memagent/__tests__/mcpSessionTools.test.ts:143`：2401 条会话首尾分页与 `has_more` |
| R-08 | 新增无主会话自愈门禁：读账号文件与库内 owner 数，多账号零 owner、多 owner、账号文件不可读均跳过自愈并记录原因/计数 | `electron/unownedSessionGate.ts:57`、`electron/main.ts:1971` | `electron/__tests__/unownedSessionGate.test.ts`：5 例覆盖单/多账号、零/多 owner、缺文件、坏文件 |

> A 影响面：7 项仅触及 Agent Onboard、Home 账号、会话分页/交接、启动自愈门禁及相关测试；全量快闸通过（typecheck、lint、test:tools 72/72、code:index:check、check:no-demo、check:test-noise；test:coverage 534 个测试文件、6655 个用例全过）。
> B 效果：7 项均有专属行为断言；B-04/Q-02 同时覆盖失败不提交与重启不复活，B-16 覆盖写盘失败回滚及成员同步独立失败，B-21/B-22 覆盖 2401 条超窗口场景，R-08 覆盖多账号零 owner fail-closed。
> C 变异：将 `src/core/memagent/mcpSessionTools.ts` 的 `has_more: page.hasMore` 临时改为 `has_more: false`，B-22 用例「超过旧 2400 条扫描窗口后仍返回真实 total、has_more 与精确分页」在 `mcpSessionTools.test.ts:161` 红灯（expected false to be true）；原样恢复后该文件 17/17 绿灯。

## 批次176（2026-12-23）· 加密缓存解锁重放统一口径 + 采集守护分片接线

| 改动 | 代码落点 | 定向测试 |
|---|---|---|
| 同步 §11.3/§11.4/§11.5：删除 Agent 侧手工 pending 文件流程，统一为内核加密队列（写前探锁 → 已解锁直接入库 / 未解锁加密暂存 → 解锁自动重放 → 入库即清缓存 → `pending_replay` 审计） | `specs/接入Agent行为规范.md:175-193` | `electron/__tests__/pendingReplay.test.ts`「接入规范已同步为内核缓存口径」 |
| `getDrainDaemonPending` 延迟注入（collectorService 晚于 L0 IPC 创建），解锁与 60s 节流轮询都触发 `collect-daemon/pending/*.json` 密文分片入库，全成功才删片 | `electron/ipc/l0Ipc.ts:64-65,78,152-180,458-462`、`electron/main.ts:1215-1232,2532-2536,2924` | `electron/__tests__/pendingReplay.test.ts`「解锁后采集守护分片重放 + 解锁页不卡顿」4 例 |
| 解锁页不卡顿：解锁 IPC 先返回，两类缓存排在 150ms 后入库；`replayPending` 逐条之间 `setImmediate` 让出事件循环 | `electron/ipc/l0Ipc.ts:114-116,168-179` | 同上「解锁 IPC 只调度延迟重放，不同步 await 重放」+「逐条重放之间让出事件循环」 |

> A 影响面：仅触及 L0 IPC 解锁重放接线、main.ts 启动装配、接入规范与定向契约测试；全量快闸通过（typecheck、oxlint、test:tools 72/72、code:index:check、check:no-demo、check:test-noise、全量 vitest）。
> B 效果：解锁后 MCP pending 队列与采集守护密文分片都自动入库并清缓存；解锁 IPC 不等待重放，逐条让出保持主进程响应。
> C 变异：删 `l0Ipc.ts` 解锁分支的 `drainDaemonShards(why);` → `pendingReplay.test.ts` 1/10 红灯，cp 还原后 10/10 绿灯，sha256 前后一致。

## 批次177（2026-12-24）· WorkBuddy 重复复盘根治（真实用户轮次边界 + 卡前后正文合并 + 非 strict 只审计）

| 改动 | 代码落点 | 定向测试 |
|---|---|---|
| 三个 Stop/UserPrompt 钩子统一识别真实用户轮次：支持 WorkBuddy `<system-reminder>...<user_query>真实问题</user_query>`，剥离 `<cb_summary>` / `<conversation_history_summary>` / 独立 `system-reminder` / `error_recovery` 等宿主注入块；反馈消息后跟纯 meta 仍继续向前识别反馈 | `electron/host-hooks/session_review.mjs`、`electron/host-hooks/session_review_patch.mjs`、`electron/host-hooks/fold_card_check.mjs` | `core/memagent/__tests__/sessionReviewPatch.test.ts`、`sessionReviewFeedback.test.ts`、`foldCardCheck.test.ts`：真实 WorkBuddy 跨轮、`<cb_summary>`、独立 meta、反馈后尾随 meta、当前轮不误用旧轮 |
| 当前轮正文按真实用户边界截取并合并同一轮所有 assistant 正文；`session_review_patch` 只检查“上一真实提问 → 当前真实提问”之间的已完成回答，`session_review` / `fold_card_check` 只检查最后一条真实用户消息之后，卡前进度句与卡后完整回答不再互相覆盖 | 同上 | 三组测试：卡前后正文合并、短进度句不覆盖复盘、卡后多段正文全部合并、WorkBuddy 跨轮旧卡旧复盘不干扰新轮 |
| WorkBuddy 非 strict 的 `session_review` 只写 `advisory:*` 审计并返回 `{continue:true}`，不再把 Stop 反馈回灌成第二轮回答；strict Codex 保持 `{decision:'block',reason}` 阻断契约，且 strict 优先事件 `last_assistant_message`，非 strict 优先转录当前轮完整正文 | `electron/host-hooks/session_review.mjs` | `sessionReviewFeedback.test.ts`：缺复盘/缺沉淀仅 advisory、strict 缺复盘与圈码四段、非 strict 短 `last_assistant_message` 不覆盖完整复盘 |
| 复盘补漏提示明确“上一轮已结束、历史消息不可编辑，不要追补或新增第二段复盘”，把约束只施加到接下来生成的最终回答 | `electron/host-hooks/session_review_patch.mjs` | `sessionReviewPatch.test.ts`：补漏文案与历史轮边界断言 |
| `fold_card_check` 兼容 WorkBuddy `🔎 召回凭证：req_xxx`，最近窗口扩至 600 行；仍只写审计并输出 `{continue:true}`，零阻断、零 `hookSpecificOutput` 回灌 | `electron/host-hooks/fold_card_check.mjs` | `foldCardCheck.test.ts`：「召回凭证」兼容、反馈轮静默放行、`echo:feedback-fold-card` 仅审计、多段卡后正文合并 |

> A 影响面：3 个运行时钩子脚本 + 3 个测试文件；`npm run code:index -- --write` 后 `--check` 一致；全量 `verify:fast` 与 `tools/__tests__/host-hook-stage.test.mjs` 结果见交付汇报。
> B 效果：定向三文件 64/64 用例通过；真实 WorkBuddy 场景（摘要/user_query 跨轮、卡前后多段正文、非 strict 不回灌、冲突钩子只审计）由行为断言钉住。
> C 变异：把 `session_review.mjs` 非 strict 分支临时改成 `{continue:false, reason}` → `sessionReviewFeedback.test.ts -t "缺复盘：exit 0"` 红灯；`apply_patch` 原样恢复 `process.stdout.write(JSON.stringify(STRICT ? { decision: 'block', reason } : PASS));` 后三组定向测试 64/64 复绿。

## 批次178（2026-12-25）· 残留项补强（CAS 并发串行 + 专项回归测试 + 同步 reg 异步化 + 原子写收敛 + main.ts 第八批拆分 + 审计降级重载）

| 残留项 | 改动 | 代码落点 | 定向测试 |
|---|---|---|---|
| BUG-07 残留：进程内 CAS 并发窗口 | 新增 `writeTail` FIFO 写队列 + `serializeWrite()`；`putMemory` / `compareAndSwapMemory` / `deleteMemory` 各自整段（判定 → L0 → 落盘）串行，前序失败不阻断后续；跨进程仍由 `.lock` 兜底 | `src/core/memagent/fileStorage.ts`（`writeTail` / `serializeWrite` / `putMemoryLocked` / `compareAndSwapMemoryLocked` / `deleteMemoryLocked`） | `src/core/memagent/__tests__/fileStorage.test.ts`：「BUG-07（批次178 专项）：CAS 判定失败绝不改写 L0 密文」「CAS 在 L0 写入期间与并发写串行——后到 CAS 判定失败，不覆盖先到者的 L0 密文」（`GatedL0` 卡住首写 L0，第二个 CAS 并发进入后必须返回 false） |
| BUG-12 残留：缺专项回归测试 | 不改实现，补持久化失败用例：L0 路径被目录占住 → 写盘拒绝、内存回滚、无 `.tmp-*` 残留、恢复后重开仅见原信封 | `src/core/memagent/__tests__/l0Store.test.ts`「BUG-12（批次178 专项）：L0 库 persist 收敛到 atomicWriteFileSync」 | 同左 |
| BUG-13 残留：缺专项回归测试 | 不改实现，补 `patch` 与 `enqueue` 共用 fsync 原子路径用例：写回后无 `.tmp-` 残留；坏条目 patch 拒绝且原文件逐字节不变 | `src/core/memagent/__tests__/pendingWrites.test.ts`「BUG-13（批次178 专项）：patch 与 enqueue 共用 fsync 原子路径」 | 同左 |
| RISK-04 残留：注册表同步查询阻塞 | `execFileSync` 换异步 `execFile`（3s 超时、`windowsHide`、三根并行 `Promise.all`），调用点改 `await registryDisplayIcons()` | `src/electron/ipc/webchatIpc.ts`（`queryRegistryDisplayIcons` / `registryDisplayIcons` / `launchBrowserExtensionPage`） | `src/electron/__tests__/webchatIpc.test.ts` + `webchatWindow.test.ts`（类型检查 + 既有契约全过） |
| QUAL-02 残留：两处本地原子写副本 | 删除本地 tmp+rename 实现，统一调 `atomicWriteFileSync`（0600 / 默认模式、唯一 tmp 后缀、fsync、失败清 tmp）；`dshProfile` 保留备份轮转与 `{ok,error}` 返回契约 | `src/agentOnboard/server.ts`（`writeFileAtomic`）、`src/electron/dshProfile.ts`（`writeFileAtomic`） | `src/agentOnboard/__tests__/server.test.ts`、`src/electron/__tests__/dshProfile.test.ts`（新增：备份 + 原子替换 + 无 `.tmp-` 残留 + 备份最多 3 份） |
| QUAL-07 第八批：main.ts §7 拆分 | 新建 `src/electron/staticServer.ts`：`createStaticServerApi(deps)` 返回 `startStaticServer` / `isTrustedUrl` / `isTrustedSender` / `openExternalGuarded`（含 MIME 表、路径穿越防护、外链确认与 `app:external-*` 日志）；`main.ts` 只留接线，§7 实现整块移出 | `src/electron/staticServer.ts`、`src/electron/main.ts`（`createStaticServerApi` 接线 + §7 注释） | `src/electron/__tests__/webchatWindow.test.ts`、`auditTickWiring.test.ts`、`setupGate.test.ts`、`ipcChannels.test.ts`、`pendingReplay.test.ts` + 双 tsconfig typecheck |
| BUG-06 残留：降级镜像重载抛错 | `maybeReload` 的 `loadAll()` 包 try/catch：`emptyOnCorrupt` 实例重载失败保留旧视图并推进偏移，不再穿出查询接口；未开该选项仍原样抛 `AuditLogCorruptError` | `src/core/memagent/auditLog.ts`（`maybeReload`） | `src/core/memagent/__tests__/auditLog.test.ts`「批次178（BUG-06 残留）：emptyOnCorrupt 只读镜像重载失败不穿出查询接口」2 例 |

> A 影响面：内核存储/审计/L0/pending、Electron 主进程静态服务与外链闸门、webchat IPC、agentOnboard 写盘、dshProfile 写盘；仅移动与收敛既有行为，无接口签名变化。定向 4 文件 149/149 通过；11 文件影响面 200/200 通过；双 tsconfig typecheck 0；oxlint 0 warnings / 0 errors（1333 文件）；`test:tools` 72/72；`check:no-demo` 通过；`check:test-noise` 通过；`code:index --check` 一致；全量 vitest + coverage 537 文件 / 6706 用例全过（Statements 79.78% / Branches 71.39% / Functions 77.24% / Lines 83.56%）。
> B 效果：BUG-07 专项用例在「L0 写入被卡住时并发 CAS」场景下断言后到 CAS 返回 false 且 L0 密文为先到者；BUG-12/13 专项用例断言失败回滚与无 tmp 残留；BUG-06 专项用例断言降级镜像在文件变短且损坏时查询不抛错；dshProfile 专项用例断言备份先生成、备份最多 3 份且无 `.tmp-` 残留；静态服务拆分后 main.ts 行为不变（既有契约测试全过）。
> C 变异：临时把 `FileStorage.compareAndSwapMemory` 改为直接调 `this.compareAndSwapMemoryLocked(expected, next)`（绕过 `serializeWrite`）→ `fileStorage.test.ts`「CAS 在 L0 写入期间与并发写串行」在 `expect(r2).toBe(false)` 红灯（expected true to be false）；原样恢复 `serializeWrite` 包装后 4 文件 149/149 复绿。

## 批次179（2026-12-25）· 网页采集对话脱敏导出到知识库（Obsidian Vault 只读备份）

| 需求点 | 改动 | 代码落点 | 定向测试 |
|---|---|---|---|
| 内核导出器 | 新增 `conversationVaultExport.ts`：`resolveVaultExportDir` 固定 `<Vault根>/08_Material_素材/对话归档`，越界拒绝；`renderConversationMarkdown` 逐条 `guardItem`（内部先 `sanitizeL1`，密钥/用户绝对路径/提示注入任一命中整篇拒收），frontmatter 记 `agent`/`site`/`session_id`/`title`/`sha256`/`collected_at`（北京时间 +08:00）/`source_locator`/`project_id`；`exportConversationsToVault` 按 frontmatter `sha256` 去重 + `wx` 独占写不覆盖 + 50MB 红线；配置 `vault-export.json`（`enabled` 默认 false、`vaultRoot` 默认 `D:/Work Folder/Obsidian Vault`、`agentName` 空=取站点中文名）；`enabled=false` 时内核零写入（安全默认） | `src/core/memagent/conversationVaultExport.ts` | `src/core/memagent/__tests__/conversationVaultExport.test.ts`（7 例：北京时间、agent 默认/覆盖、目录越界、脱敏无泄漏、红线拒收、关闭零写入+落盘+幂等+换名同内容跳过、sessionIds 过滤与配置往返） |
| 主进程服务与采集自动导出 | 新增 `vaultExportService.ts`：只读 `source_agent` 前缀 `webchat-export` 的会话（`source_agent` → site，turn 超过 500 条翻页取全并有已完成会话按 sql 排序）；`exportOnce` 手动导出传 `force:true`（只把内核入参 `enabled` 置真，不受自动开关约束）；`exportCollected(sessionIds)` 仅在开关开启且本次有新入库会话时导出；`collectorService.ts` 增 `onSessionsCollected` 回调（`sessionIds.size > 0` 才触发）；`main.ts` 创建服务并接线。审计 `collector:vault-export:{written,manual,auto,config}` 只记计数/文件名/哈希，不记正文 | `src/electron/vaultExportService.ts`、`src/electron/collectorService.ts`、`src/electron/main.ts` | `src/electron/__tests__/vaultExportService.test.ts`（3 例：站点提取；只导网页来源+自动关零写入+开启自动写+幂等；开关关时手动仍可导、自动零写入） |
| IPC 与宿主桥 | `ipcChannels.ts` 增 `vaultExport:get/pickRoot/set/run/open`、`chatExports:downloadSubdirSet`；`webchatIpc.ts` 读走 `requireSessionContext`、写/目录/运行/打开走 `requireAdminContext`，`get` 回配置+目录+`.md` 计数，`pickRoot` 弹系统目录框，`set` 校验 patch 类型，`run` 只回计数/文件名/人话 errors（截前 5）；`preload.ts` 新增 `vaultExport` 桥与 `chatExports.setDownloadSubdir`；`hostBridge.ts` 补 `HostMethod` 与 `CHANNEL_TO_NATIVE` 映射（同源 iframe 可用） | `src/electron/ipcChannels.ts`、`src/electron/ipc/webchatIpc.ts`、`src/electron/preload.ts`、`src/desktop/hostBridge.ts` | `src/electron/__tests__/webchatIpc.test.ts`（新增 vaultExport/downloadSubdir 用例）、`src/desktop/__tests__/hostBridge.test.ts`、`src/electron/__tests__/ipcChannels.test.ts` |
| 插件兜底下载子目录可指定 | `collectorService.ts` 读写 `chat-exports.json.downloadSubdir`（正则白名单 `DOWNLOAD_SUBDIR_RE` 防 `..`/绝对路径，写前校验）；`webchatIngest.ts#writeWebchatRuntime` 把 `downloadSubdir` 写进插件目录 `runtime.json`；插件 `background.js` 读取优先级：`chrome.storage` 用户设置 > `runtime.json` 下发 > 默认 `chat-exports`，弹窗可改并实时生效；`shared/core.js` 新增 `safeDownloadSubdir` + `fileNameFor(payload, downloadSubdir)`；`popup.html/js` 加输入框与保存；`webchatIpc:refreshExtensionRuntime` 在保存后刷新 runtime | `src/electron/collectorService.ts`、`src/electron/webchatIngest.ts`、`src/electron/ipc/webchatIpc.ts`、`browser-extension/webchat-exporter/{background.js,popup.html,popup.js,shared/core.js}` | `tools/__tests__/webchatExporterBg.test.mjs`（下载子目录默认/存储优先/非法回落）、`src/electron/__tests__/webchatExtensionCore.test.ts`（`fileNameFor` 子目录）、`src/electron/__tests__/webchatIngestWiring.test.ts` |
| UI 第⑤节与原型 | `WebChatExportCard.tsx` 新增 ⑤ 区：自动导出开关、Vault 路径输入+「选择路径」+「保存设置」、agent 名输入（留空取站点）、「导出全部已入库对话」按钮、「打开归档目录」、已归档份数、人话回执/错误；清理旧格式小节编号顺延 ⑥；新增 UI 原型 `design/ui/网页采集导出到知识库_原型.html` | `src/web/AgentOnboard/WebChatExportCard.tsx`、`design/ui/网页采集导出到知识库_原型.html` | `src/web/AgentOnboard/__tests__/WebChatExportCard.test.tsx`（新增 10 例：配置展示/开关/保存设置/选路径/手动导出回执/失败人话/打开目录/下载子目录保存与拒收） |

> A 影响面：内核新模块 + 主进程服务/采集回调 + IPC/preload/hostBridge 映射 + 插件 4 文件 + 渲染卡片 + 原型 + 规格；定向 6 文件 84 例全过；双 tsconfig typecheck 0；oxlint 0 warnings/0 errors（1331 文件）；`test:tools` 73/73；全量 vitest 6706 例仅 1 例失败为批次178 在途改动 `dshProfile.test.ts`（与本轮无关，见交付汇报）。
> B 效果：用真实主库（3597 个网页会话，先备份到临时副本只读验证）导出到临时 Vault：`written 647 / skipped 2753 / rejected 197`（197 例均「含用户绝对路径」被整篇拒收），落盘目录以 `08_Material_素材/对话归档` 结尾，样本文件含 `agent/site/session_id/title/sha256/collected_at(+08:00)/source_locator/project_id` frontmatter，密钥/手机号/邮箱三类泄漏扫描均 false；第二次全量导出 `written 0 / skipped 3400`（幂等）。
> C 变异：临时把 `renderConversationMarkdown` 的 `guardItem` 红线分支改为放行原文 → `conversationVaultExport.test.ts`「命中 guardItem 红线时整篇拒收」红灯（expected false to be true）；`cp` 原样还原（sha256 一致）后 7/7 复绿。

| 2026-12-26 回执修正 | `WebChatExportCard.tsx` 手动导出回执把 `errors.slice(0,2)` 原样拼接改为按原因聚合计数（同类只列一次 + 份数，按数量倒序最多 3 类，超 3 类标「等 N 类」），并给「跳过」补人话「（内容已存在，未重复写入）」。真因：197 条拒收全是同一原因，切片取到两条相同文案 | `src/web/AgentOnboard/WebChatExportCard.tsx` | `webChatExportCard.test.tsx` 新增 1 例（5 条密钥 + 197 条路径 → 路径文案只出现 1 次且带 197 份、排序、跳过解释） |
> A 影响面：仅渲染层回执文案；`npm run typecheck`（双 tsconfig）、`oxlint` 0/0、定向 52/52 通过。
> B 效果：新增用例断言同类原因只出现一次并带份数、多类按数量倒序；回执含「跳过 N 份（内容已存在，未重复写入）」。
> C 变异：把计数累加 `(reasonCounts.get(key) ?? 0) + 1` 改成 `1` → 新用例红灯（1 failed | 51 passed）；`cp` 备份原样还原后 52/52 复绿。

| 2026-12-26 成员权限 + 归档子路径可配 | ⑤ 区 `vaultExport:pickRoot/set/run/open` 由 `requireAdminContext` 改为 `requireSessionContext`（`get` 本已是 session）；`VaultExportConfig` 新增 `archiveSubdir`（默认 `08_Material_素材/AI对话归档`），新增 `normalizeArchiveSubdir`（拒绝绝对路径/盘符/`.`/`..`/NUL，空串回落默认），`resolveVaultExportDir(vaultRoot, archiveSubdir)` 按子路径解析并校验不越界；服务层 `getDir`/`exportCollected`/`exportConversationsToVault` 全走该子路径；`vaultExport:set` 接收 `archiveSubdir`（非法抛错→`{ok:false,error}`）；UI ⑤ 区新增「保存路径（相对 Vault 根）」输入框 + 「保存路径：<完整路径>」展示 | `src/core/memagent/conversationVaultExport.ts`、`src/electron/vaultExportService.ts`、`src/electron/ipc/webchatIpc.ts`、`src/electron/preload.ts`、`src/web/AgentOnboard/WebChatExportCard.tsx` | `conversationVaultExport.test.ts`（默认子目录/AI对话归档、自定义子路径、越界与绝对路径拒绝、旧配置回落默认、非法写入拒绝）、`vaultExportService.test.ts`（自定义子路径落盘）、`webchatIpc.test.ts`（管理员 mock 抛错下 ⑤ 区 handler 仍正常，`archiveSubdir` 透传与非法拒绝）、`WebChatExportCard.test.tsx`（保存路径输入/展示/三项一起提交/非法保存原因） |
> A 影响面：⑤ 区权限面（4 个 handler）+ 导出目录解析链路（core/service/IPC/UI/preload）；定向 5 文件 77/77、`npm run typecheck`（双 tsconfig）通过、`oxlint` 0 warnings/0 errors。
> B 效果：`webchatIpc.test.ts` 用「管理员校验一调用即抛错」的 mock 驱动 `get/set/run/pickRoot/open` 全部成功进入业务分支；`archiveSubdir` 经 set→getDir 生效；`conversationVaultExport.test.ts` 用真实临时目录验证默认落 `08_Material_素材/AI对话归档`、自定义落 `我的归档/对话`。
> C 变异：临时把 `vaultExportRun` 的 `requireSessionContext` 改回 `requireAdminContext` → 权限用例红灯（1 failed | 9 passed）；`cp` 原样还原后 10/10 复绿。

| 2026-12-26 vaultExport 回执数不准（显示「已整篇拒收 5 份」而非 187/197） | `webchatIpc.ts` `vaultExport:run` 返回体里 `errors: r.errors.slice(0, 5)` 截断，前端只能对前 5 条聚合；改为原样返回完整 `errors` 数组（前端已有的按原因聚合逻辑保持不变）。实测 3597 条网页会话构成：拒收 197 = 密钥 8 + 用户绝对路径 187 + 提示注入 2；新增 647 = 去重后不重复内容数，跳过 2753 = 内容 sha256 完全相同的重复会话 | `src/electron/ipc/webchatIpc.ts`、`src/electron/__tests__/webchatIpc.test.ts` | `webchatIpc.test.ts` 新增「原样返回全部拒收原因（不截断）」用例 | 
> A 影响面：`vaultExport:run` 返回值字段结构不变、仅不再截断；`typecheck` 通过、`lint` 0 warnings/0 errors、`webchatIpc.test.ts` 11/11。
> B 效果：用例注入 12 条同原因 `errors`，断言返回 `errors.length === 12`（旧实现为 5）。
> C 变异：把 `errors: r.errors` 改回 `errors: r.errors.slice(0, 5)` → 用例红灯（expected 5 to be 12）；`cp` 备份还原后 11/11 复绿。

| 2026-12-26 Vault 导出改「清洗脱敏门」：命中密钥/路径/提示注入替换占位符，100% 导出不再整篇拒收 | `share/guard.ts` 新增 `redactItem`（复用同一组 SECRET/PATH/INJECTION 规则 + PEM 整块 + 认证头整行替换；先去零宽；输出前复扫三组规则，仍命中则重跑一轮，再不干净整段替换为「[整段内容已脱敏]」）；`conversationVaultExport.ts` `renderConversationMarkdown` 改用 `redactItem`，标题与 source_locator 也过门；`VaultExportResult` 增 `redacted: { sessions, secret, path, injection }`（按写入会话计份数）；服务/IPC/preload 透传；UI 回执改「新增 N 份（其中脱敏 K 份：…）· 跳过 M 份（内容已存在，未重复写入）」 | `src/core/memagent/share/guard.ts`、`src/core/memagent/conversationVaultExport.ts`、`src/electron/vaultExportService.ts`、`src/electron/ipc/webchatIpc.ts`、`src/electron/preload.ts`、`src/web/AgentOnboard/WebChatExportCard.tsx` | `share.guard.test.ts`（新增 redactItem 4 例）、`conversationVaultExport.test.ts`（清洗脱敏门替换不拒收 / 100% 导出 4 会话 / 标题与来源定位脱敏）、`webchatIpc.test.ts`（redacted 透传）、`WebChatExportCard.test.tsx`（脱敏回执文案） |
> A 影响面：共享投影 `guardItem`/`guardFile` 未改（仍整条拦）；Vault 导出链路 core/service/IPC/preload/UI 全改；定向 6 文件 102/102、`npm run typecheck` 通过、`npm run lint` 0 warnings/0 errors。全量 vitest 本轮被宿主安全策略拦截未执行。
> B 效果：真实主库副本 3597 条网页会话导出到空目录 → written 717 / skipped 2880 / rejected 0，redacted {sessions 88, secret 8, path 78, injection 2}；落盘 717 篇全文（含 frontmatter）用 scanSecrets/scanPersonalPaths/scanInjection 归一化回扫 0 命中；首轮实测发现标题漏脱敏 1 篇，已把 title 与 source_locator 纳入脱敏门后复测 0 命中。
> C 变异：把 `redactItem` 中路径 pass 改为遍历空数组 → `share.guard.test.ts`/`conversationVaultExport.test.ts` 4 例红灯；`cp` 备份还原后 30/30 复绿。

| 2026-12-26 回执跳过拆分（A）+ 采集覆盖卡片新增 Agent 对话导出 | 内核 `conversationVaultExport.ts`：`VaultExportResult` 增 `skippedExisting`（目录已有同 sha / 同名文件）与 `skippedDuplicate`（同批先出现的相同正文），`skipped` 仍为两者之和；`VaultExportConfig` 增 `agentArchiveSubdir`（默认 `08_Material_素材/Agent对话归档`）+ 常量 `AGENT_EXPORT_DEFAULT_SUBDIR`；服务 `vaultExportService.ts` 增 `exportAgentOnce()` / `getAgentDir()`，会话列表按来源分 `webchat`（`webchat-export*`）与 `agent`（补集），Agent 导出沿用同一 `exportConversationsToVault`（同一脱敏门/幂等/不覆盖）；IPC 增 `agentArchive:get/run/open` 三通道（`requireSessionContext` 成员权限）；preload + hostBridge 补 `agentArchive` 桥；新文件 `web/AgentOnboard/vaultExportReceipt.ts` 统一回执文案（网页卡片与覆盖卡片共用）；`SessionCoverageCard.tsx` 底部新增 Agent 对话导出区（导出按钮 / 打开归档目录 / 已归档份数 / 保存路径 / 回执 / 错误） | `src/core/memagent/conversationVaultExport.ts`、`src/electron/vaultExportService.ts`、`src/electron/ipcChannels.ts`、`src/electron/ipc/webchatIpc.ts`、`src/electron/preload.ts`、`src/desktop/hostBridge.ts`、`src/web/AgentOnboard/vaultExportReceipt.ts`、`src/web/AgentOnboard/WebChatExportCard.tsx`、`src/web/AgentOnboard/SessionCoverageCard.tsx` | `conversationVaultExport.test.ts`（跳过拆分 / 旧配置回落 agentArchiveSubdir）、`vaultExportService.test.ts`（Agent 只导非网页来源、写 Agent对话归档、脱敏=1、幂等第二次 skippedExisting=3）、`webchatIpc.test.ts`（agentArchive 三通道成员权限 + 透传拆分字段）、`WebChatExportCard.test.tsx`（跳过拆分文案 + 旧响应回落文案）、`SessionCoverageCard.test.tsx`（覆盖卡片导出区/回执/失败） |
> A 影响面：网页对话导出（5 个 `vaultExport:*` + 内核 `exportConversationsToVault`）、采集覆盖卡片、IPC 通道表/preload/hostBridge、一份共用回执工具；定向 6 文件 97/97、`npm run typecheck`（双 tsconfig）通过、`oxlint` 0 warnings/0 errors、`code:index --write/--check` 一致。
> B 效果：真实主库副本 863 条非网页（Agent）会话 → 临时 Vault：写入 744 / 跳过 25（全 skippedDuplicate）/ 拒收 94（均为 0 轮空会话：workbuddy-projects 69、codex 21、qoder-cn 2、claude-code 2）/ 脱敏 196（密钥 35、用户路径 175、提示注入 19）；写落到 `08_Material_素材/Agent对话归档`（744 篇，按来源分 11 个 agent），`AI对话归档` 未创建；二次导出 written 0 / skippedExisting 769 / skippedDuplicate 0 / rejected 94。
> C 变异：内核把 `dirHashes.has(sha256)` 分支的 `countSkip('existing')` 改为 `countSkip('duplicate')` → `conversationVaultExport.test.ts`「跳过拆分」红灯（1 failed | 9 passed）；`cp` 原样还原后 10/10 复绿。

| 2026-12-26 补丁4.1 空会话单列（不再计拒收） | `VaultExportResult` 新增 `empty`（0 轮次 / 清洗后为空）；`exportConversationsToVault` 把 `会话没有可导出的对话正文` / `脱敏后没有可导出的正文` 计 `empty` 而非 `rejected`；service 日志 / `vaultExport:run` 与 `agentArchive:run` / preload 类型透传；`vaultExportReceipt.ts` 回执追加 ` · 无正文 N 份（没有可导出的对话内容，不算拒收）` | `src/core/memagent/conversationVaultExport.ts`、`src/electron/vaultExportService.ts`、`src/electron/ipc/webchatIpc.ts`、`src/electron/preload.ts`、`src/web/AgentOnboard/vaultExportReceipt.ts` | `conversationVaultExport.test.ts`（空会话计 empty）、`SessionCoverageCard.test.tsx`（回执含无正文句）、`vaultExportService.test.ts` |
> A 影响面：回执结果字段增 1；6 个定向测试文件 98/98、`typecheck` 通过、`oxlint` 0/0。
> B 效果：真实主库副本 863 条 Agent 会话 → written 744 / skippedDuplicate 25 / skippedExisting 0 / empty 94 / rejected 0；二次导出 written 0 / skippedExisting 769 / empty 94 / rejected 0。
> C 变异：把 `result.empty += 1` 改为 `result.rejected += 1` → 「空会话」用例红灯；`cp` 还原后 11/11 复绿。

| 2026-12-26 补丁5 · 采集即自动导出（网页/Agent 各走各的采集器）+ Agent 保存路径可设 + 脱敏分类对账 | ① 自动导出：`main.ts` `onSessionsCollected` 同时调 `vaultExport.exportCollected(ids)`（网页→AI对话归档）与 `vaultExport.exportAgentCollected(ids)`（Agent→Agent 归档）；`vaultExportService.ts` 新增 `exportAgentCollected(sessionIds)`（受同一 `enabled` 开关控制，关则零写入，走 `kind:'agent'` 只导非 webchat 来源、幂等跳过已有）；Trae 独立链路 `traeIpc.ts` 增 `onSessionsImported` 回调（落库后带采集到的 sessionIds 触发，异常只 `mlog('vault-export:auto-fail')` 不阻断采集），`main.ts` 注入 `exportAgentCollected`。② 保存路径可设：新增 IPC `agentArchive:set`（成员权限，接收 `agentArchiveSubdir`/`enabled`，共用 `vault-export.json`），`agentArchive:get` 补 `subdir`/`autoEnabled`；preload/hostBridge 补 `agentArchive` 桥；`SessionCoverageCard.tsx` 增「保存路径（相对 Vault 根）」输入框 +「保存路径」按钮 + 自动导出开关，回执/展示以实际保存路径为准。③ 回执口径：`guard.ts` `redactItem` 区分 `blobHits`（base64 长串→`[长串内容已脱敏]`）与 `injectionHits`；`conversationVaultExport.ts` `redactions` 增 `blob`/`whole`（整段兜底只记 whole，不再同时虚构 secret/path/injection 命中），`VaultRedactionStats` 增可选 `blob`/`whole`；`vaultExportReceipt.ts` 分类展示「密钥/用户路径/提示注入/长串内容/整段脱敏」，分类数之和大于脱敏份数时追加重叠说明 | `src/core/memagent/share/guard.ts`、`src/core/memagent/conversationVaultExport.ts`、`src/electron/vaultExportService.ts`、`src/electron/main.ts`、`src/electron/ipc/traeIpc.ts`、`src/electron/ipc/webchatIpc.ts`、`src/electron/ipcChannels.ts`、`src/electron/preload.ts`、`src/desktop/hostBridge.ts`、`src/web/AgentOnboard/SessionCoverageCard.tsx`、`src/web/AgentOnboard/vaultExportReceipt.ts` | `share.guard.test.ts`（长串单列 blobHits、全角注入整段兜底不虚构三类）、`conversationVaultExport.test.ts`（长串/整段分列且不冒充三类、normalize fallback）、`vaultExportService.test.ts`（网页/Agent 自动导出自各来源分派、关开关零写入、自定义 Agent 子路径）、`traeLedgerIpc.test.ts`（onSessionsImported 回调 + 失败不阻断）、`webchatIpc.test.ts`（agentArchive:set 成员权限/越界拒绝/get 回 read）、`SessionCoverageCard.test.tsx`（路径输入保存/开关/失败人话）、`vaultExportReceipt.test.ts`（744/194/35/173/17/1/2 文案与重叠说明） |
> A 影响面：Vault 导出内核统计字段（新增可选 blob/whole，旧字段语义不变）+ 主进程自动导出接线（collector 与 Trae 两条）+ agentArchive 通道/preload/hostBridge + 采集覆盖卡片 + 回执文案；定向 9 文件 92 例全过；`npm run typecheck`（双 tsconfig）通过；`npm run lint` 0 warnings / 0 errors。
> B 效果：真实 Vault `08_Material_素材/Agent对话归档` 744 篇占位符实测：密钥 35、用户路径 173、提示注入 17、长串内容 1、整段脱敏 2，并集 194 —— 旧回执「提示注入 18」多算的 1 份正是长串占位符，现与实盘逐项一致；`vaultExportReceipt.test.ts` 用同一组数字钉死新文案（含「同一份可命中多类，分类数不相加」）。
> C 变异：① `exportAgentCollected` 的 `kind:'agent'` 去掉 → `vaultExportService.test.ts` 新增用例红灯，`cp` 还原复绿；② `redactItem` 把 blob 计入 injectionHits → `share.guard.test.ts` 长串用例红灯，`cp` 还原 23/23 复绿。

| 2026-12-26 补丁6 · 启动后台自动发现接入 + 导出路径改独立绝对路径（缺失时选目录） | ① 启动扫描：`startupAutoOnboard.ts` 去掉成员跳过（成员也扫，仅 MCP 配置写入保留管理员门槛），默认延迟 2000ms 并在 `requestIdleCallback` 空闲时起扫，排期即标记“本会话已扫”避免切到接入页重复起扫；24h 新鲜快照直接复用并同样打标。`autoOnboard.ts`：`runAutoOnboardOnLogin` 去掉管理员前置跳过；`runAutoOnboard` 仅管理员才调 `autoWireMcpForAgents`（成员不再产生 MCP 写入失败污染快照）。② 导出路径：`conversationVaultExport.ts` 配置改为独立绝对路径 `archiveDir` / `agentArchiveDir`（默认 `D:/Work Folder/Obsidian Vault/08_Material_素材/AI对话归档` 与 `.../Agent对话归档`），`normalizeExportDir`+`resolveExportDir` 拒绝空/相对路径；旧 `vaultRoot+archiveSubdir` 配置读取时自动迁移；导出前检查目录存在，缺失返回 `dirMissing:true` 不擅自建目录。③ 界面：网页导出卡片与采集覆盖卡片改为“完整绝对路径”输入框 +「选择路径」按钮，去掉 Vault 根与相对子路径；点导出遇 `dirMissing` 自动弹目录选择框、保存新路径并重试导出；卡片展示目录不存在提示。IPC：`vaultExport:pickDir`（替代 pickRoot）、新增 `agentArchive:pickDir`；`vaultExport:get/set` 与 `agentArchive:get/set` 字段改为 `archiveDir/agentArchiveDir`；preload/hostBridge 同步 | `src/web/AgentOnboard/startupAutoOnboard.ts`、`src/web/AgentOnboard/autoOnboard.ts`、`src/core/memagent/conversationVaultExport.ts`、`src/electron/vaultExportService.ts`、`src/electron/ipc/webchatIpc.ts`、`src/electron/ipcChannels.ts`、`src/electron/preload.ts`、`src/desktop/hostBridge.ts`、`src/web/AgentOnboard/SessionCoverageCard.tsx`、`src/web/AgentOnboard/WebChatExportCard.tsx`、`src/web/AgentOnboard/vaultExportReceipt.ts` | `startupAutoOnboard.test.ts`（成员也启动扫描）、`conversationVaultExport.test.ts`（绝对路径默认/相对拒绝/旧配置迁移/dirMissing 不建目录）、`vaultExportService.test.ts`（独立绝对目录分派）、`webchatIpc.test.ts`（pickDir/成员权限/绝对路径校验/archiveDir 回读）、`webchatIngestWiring.test.ts`、`SessionCoverageCard.test.tsx`（绝对路径保存/目录缺失弹选目录重试）、`WebChatExportCard.test.tsx`（独立路径展示保存/缺失重试） |
> A 影响面：Vault 导出配置结构（新增 archiveDir/agentArchiveDir，旧配置自动迁移）+ 导出内核目录校验 + IPC 通道/pickDir/preload/hostBridge + 两张导出卡片 + 启动自动接入触发（去掉成员门槛、空闲调度、打标时机）。定向 9 文件 141 例全绿；`npm run typecheck` 通过；`npm run lint` 0 warnings / 0 errors。
> B 效果：成员账号启动后不再跳过扫描；页面挂载不会因启动延迟而重复起扫；导出目录缺失时核心返回 `dirMissing:true`、不创建目录，两张卡片导出会自动弹目录选择框并保存后重试；绝对导出路径可自由指定，默认仍为 `D:/Work Folder/Obsidian Vault/08_Material_素材/...`。
> C 变异：① `startupAutoOnboard` 加回 `member` 跳过 → 新用例红灯，`cp` 还原复绿；② 核心去掉目录不存在判断 → `dirMissing` 用例红灯，还原复绿；③ 卡片去掉 `dirMissing` 弹选分支 → 缺失重试用例红灯，还原复绿。

| 2026-12-26 补丁7 · 「导出与修复」接真实核对结果（用户选「接真实核对结果」） | ① 纯逻辑 `core/memagent/webchatRepair.ts`：`readExportConflicts`/`appendExportConflict`/`resolveExportConflict` 追加式 JSONL 冲突账（同 id 后写为准，只接受 `keep_existing`/`use_incoming`，拒绝自动 merge），`snapshotMissingTime`、`deriveRepairSignals`、`deriveRepairAdvice`（三条建议严格按用户口径，仅计数 > 0 出现）、`deriveRepairChecks`（无证据 unknown，不冒充通过）。② 接收端 `webchatIngest.ts`：同 `conversationId` 同正文 `deduped:true`；不同正文不覆盖不合并，新正文落 `<数据根>/conflicts/<site>/` 隔离副本并登记 `pending` 冲突，返回 `conflict:true/conflictId/conflictPath`；无账本目录则 409；`runtime.json` 增 `reexportRequest`。③ IPC/webchatIpc + preload + hostBridge：`webchatRepair:op`（`status`/`resolve`/`reexport`，成员权限；`reexport` 用审计快照 `url→exportedAt` 构造 `preserveAt` 下发），`webchatAudit:run` 补回 `signals/advice/conflicts`；`publicConflicts` 只回状态字段不回正文/绝对路径。④ 扩展 `background.js`：轮询 `runtime.json` 处理新 `reexportRequest`（id 去重、不重复重导），`deliverMarkdown` 前 `preserveExportTime` 保留原始导出时间；Service Worker 休眠时借 alarm 补查。⑤ UI 新增 `ExportRepairPanel.tsx` 替换 `WebOnboardPage.tsx` 静态三条文案，动作真调重导/检查站点选择器/人工二选一 | `src/core/memagent/webchatRepair.ts`、`src/electron/webchatIngest.ts`、`src/electron/ipc/webchatIpc.ts`、`src/electron/ipcChannels.ts`、`src/electron/preload.ts`、`src/desktop/hostBridge.ts`、`browser-extension/webchat-exporter/background.js`、`src/web/webonboard/ExportRepairPanel.tsx`、`src/web/webonboard/WebOnboardPage.tsx` | `webchatRepair.test.ts`（5 例）、`ExportRepairPanel.test.tsx`（新增 3 例）、`WebOnboardPage.test.tsx`（新增 1 例）、`hostBridge.test.ts`（新增 1 例）、`webchatIpc.test.ts`（新增 1 例）、`webchatIngest.test.ts`（新增 1 例）、`webchatIdReconcile.test.ts`（更新幂等/409）、`webchatIngestWiring.test.ts`（更新冲突不覆盖+账本）、`webchatExtensionBackground.test.ts`（沙箱补 setInterval/clearInterval）、`tools/__tests__/webchatExporterBg.test.mjs`（新增 1 例） |
> A 影响面：网页导出接收/审计/修复全链 + 扩展后台 + 真实核对面板与宿主桥映射；全量 vitest 540 文件 / 6751 例通过、`npm run typecheck`（双 tsconfig）通过、`npm run lint` 0 warnings/0 errors、`test:tools` 74/74、`code:index --write/--check` 一致、`check:no-demo` 与 `check:test-noise` 通过。
> B 效果：三条建议「缺时间→扩展重新导出，保留原始时间 / 缺角色→检查站点选择器 / ID 冲突→不合并，转为人工确认」全部由真实信号驱动；无快照无冲突账时出「未取数」，不铺静态文案；冲突人工裁决仅二选一不合并；重导请求按 `preserveAt` 保留原始导出时间且同 id 不重复重导。
> C 变异：把 `deriveRepairAdvice` 的 `signals.missingTime > 0` 改为 `>= 0` → `webchatRepair.test.ts`「无异常时一条静态建议都不出」与 `ExportRepairPanel.test.tsx`「三类真实计数均为 0」红灯（2 failed | 6 passed）；`cp` 原样还原（sha256 一致）后 8/8 复绿。

| 2026-12-26 补丁8 · DeepSeek「高峰时段限用」按钮（默认选中「限用」不选「不限」） | ① 新增 `shared/llmPeakHours.ts`：`isPeakHours`/`bjtClock`/`PEAK_WINDOWS_BJT`（北京时间 09:00–12:00、18:00–23:00，左闭右开，UTC+8 换算不依赖宿主机时区）。② `electron/llmGateway.ts`：`LlmEngineConfig.peakLimit`（DeepSeek 预设默认 `true`，旧配置缺字段继承默认；显式 `false` 真实落盘不被默认值覆盖），新增 `autoPool()` 统一 `usable`/`listModels`/`callOrder`/`block` 口径——高峰时段排除 `peakLimit=true` 的引擎，排除后为空则保留兜底（不把整机打死）；`LlmEnginePatch` + `mergeLlmConfig` 支持切换。③ `web/hostLlm.ts` 视图补 `peakLimit`；`web/params/LlmEngineCard.tsx` 仅 DeepSeek 行渲染「高峰时段限用：限用 / 不限」二选一按钮组（`aria-pressed` 标明选中态，默认「限用」），`EngineRowDraft`/`draftsDirty` 纳入保存；UI `callOrder` 与内核同口径让位 | `src/shared/llmPeakHours.ts`、`src/electron/llmGateway.ts`、`src/web/hostLlm.ts`、`src/web/params/LlmEngineCard.tsx` | `src/shared/__tests__/llmPeakHours.test.ts`（3 例）、`src/electron/__tests__/llmGateway.test.ts`（新增 5 例）、`src/web/params/__tests__/LlmEngineCard.test.tsx`（新增 3 例） |
> A 影响面：LLM 引擎路由候选池 + 配置落盘/回读 + 渲染层视图与按钮；全量 vitest 541 文件 / 6762 例通过、`npm run typecheck`（双 tsconfig）通过、`npm run lint` 0/0、`test:tools` 74/74、`code:index --write/--check` 一致、`check:no-demo`/`check:test-noise` 通过。
> B 效果：DeepSeek 行显示「限用 / 不限」按钮组且默认「限用」选中「不限」未选中；高峰时段限用的 DeepSeek 让位给其它可用引擎，切「不限」后恢复按测速排队；非高峰不受影响；唯一可用引擎仍兜底；成员只读禁用。
> C 变异：把 `autoPool()` 的 `return normal.length > 0 ? normal : all` 改为 `return all` → `llmGateway.test.ts`「高峰时段：限用的 DeepSeek 让位…」红灯（1 failed | 49 passed）；`cp` 原样还原（sha256 一致）后 50/50 复绿。

| 2026-12-26 补丁9 · AI 助手采集默认路径 = AI对话归档 + LLM 精炼引擎自动拨测 | ① `collectorService.ts`：`CHAT_EXPORTS_DEFAULT_DIR = VAULT_EXPORT_DEFAULT_DIR`（`D:/Work Folder/Obsidian Vault/08_Material_素材/AI对话归档`），`chat-exports.json` 显式 `dir` 仍优先；默认目录缺失**不自动创建**（移除启动 mkdir），采集扫描诚实跳过。② `webchatIngest.ts`：导出前校验采集路径存在，缺失返回 409 `dirMissing:true` 并提示到接入页「采集路径」点「更换」重新指定；`webchatIpc.ts` `chatExportsGet` 缺失文案改为「采集路径不存在，请点『更换』…」。③ 防回灌：新增 `shared/vaultArchiveMark.ts`（`archive_kind: 'multiagent-memory/vault-export'` + `isVaultArchiveMarkdown`），`conversationVaultExport.ts` frontmatter 写标记，`sessionCollector.ts` webchat-md 分支跳过带标记归档文档（默认采集路径与归档目录重合时不回采）。④ 自动拨测：新增 `shared/llmProbeSchedule.ts`（10 分钟周期 / 启动 30 秒首轮）与 `electron/llmAutoProbe.ts`：`autoProbeTargets` 只选启用且前提齐备（有模型名、需密钥已有密钥）、未熔断、距上次拨测（含手动）已满周期、且非「高峰限用且当前高峰」的引擎；`createLlmAutoProbe` 逐个真测→`applyProbeResult(cfg,id,r,now)` 写回（成功写延时，失败不写延时）→落盘并重载网关；`startLlmAutoProbe` 串行定时、stop 停表。`main.ts` bootstrap 启动、shutdown 停表；`applyProbeResult` 增可选 `now` 参数。⑤ `LlmEngineCard.tsx` 注明自动拨测节奏与高峰限用不自动测 | `src/shared/vaultArchiveMark.ts`、`src/shared/llmProbeSchedule.ts`、`src/electron/collectorService.ts`、`src/electron/webchatIngest.ts`、`src/electron/ipc/webchatIpc.ts`、`src/core/memagent/conversationVaultExport.ts`、`src/core/memagent/sessionCollector.ts`、`src/electron/llmAutoProbe.ts`、`src/electron/llmGateway.ts`、`src/electron/main.ts`、`src/web/params/LlmEngineCard.tsx` | `bootstrapSplit.test.ts`（更新默认路径 + 新增缺失/显式配置 1 例）、`webchatIngest.test.ts`（新增 409 1 例）、`webchatExportCollector.test.ts`（新增标记跳过 1 例）、`conversationVaultExport.test.ts`（新增标记 1 例）、`llmAutoProbe.test.ts`（新增 7 例）、`llmGateway.test.ts`、`LlmEngineCard.test.tsx`（新增说明 1 例）、`webchatIpc.test.ts`（更新文案断言） |
> A 影响面：网页采集默认路径/接收端落盘/归档导出/采集器扫描 + LLM 网关自动拨测与主进程生命周期；全量 vitest 542 文件 / 6774 例通过、`npm run typecheck` 通过、`npm run lint` 0 warnings/0 errors、`check:no-demo` / `check:test-noise` 通过、`code:index --write/--check` 一致。
> B 效果：接入页采集路径默认显示 `D:/Work Folder/Obsidian Vault/08_Material_素材/AI对话归档`；该目录缺失时不自动建、接收端拒绝写入并引导「更换」指定路径；归档成品不会被采集器回采。LLM 启用引擎每 10 分钟自动真实拨测，顺序按最新延时更新；高峰限用引擎在高峰时段不自动测；失败如实记 `lastProbeOk:false` 且不覆盖延时。
> C 变异：把 `llmAutoProbe.ts` 的 `if (peak && e.peakLimit === true) return false;` 短路为 `if (false && ...)` → `llmAutoProbe.test.ts`「高峰时段限用的引擎在高峰时段不自动拨测」红灯（1 failed | 6 passed）；`cp` 原样还原（sha256 一致）后 7/7 复绿。

| 2026-12-29 文心一言侧栏改版选择器修复（登录修复后仍 dom_changed） | `browser-extension/webchat-exporter/shared/core.js` 的 `yiyan.sidebarItemSelector` 由旧 `span[class*="_copy_"]:not([class*="_duplicate_"]) > span[class*="history-item-text"]` 换为 `#history-list-wrapper-nomal div[class*="_container_"] > div[class*="_item_"]:not([class*="_fixed-item_"])`；同步改两份镜像 `release/installer/win-unpacked/resources/webchat-exporter/shared/core.js` 与 `<数据根>/webchat-extension/shared/core.js`（三份 sha256 一致）。`webchatExtensionCore.test.ts` 旧 2026-12-01 marquee 用例改为 2026-12-29 新侧栏 fixture 用例 | `browser-extension/webchat-exporter/shared/core.js`、`src/electron/__tests__/webchatExtensionCore.test.ts`、`src/electron/__tests__/fixtures/yiyan-sidebar-2026-12-29.html`、`release/installer/win-unpacked/resources/webchat-exporter/shared/core.js`、`<数据根>/webchat-extension/shared/core.js` |
> A 影响面：仅文心一言站点侧栏会话行识别（其它 6 站选择器与通用三路未动）；定向 `webchatExtensionCore.test.ts` 52/52 全绿、`npm run typecheck` 通过、`code:index --write/--check` 一致。全量 `npm test` 542 文件中 540 通过，2 例与本改动无关（`llmGateway.test.ts:443` 密钥/模型列表、`phase6Gate.test.ts:122` 5s 超时，单跑 phase6Gate 通过）。
> B 效果：2026-12-29 真快照 `debug-yiyan.html`（`https://wenxin.baidu.com/new-chat`，侧栏 20 行含 1 固定项）新选择器认出 19 条真实会话、排除 `_fixed-item_`；旧选择器命中 0（先红后绿）。
> C 变异：`cp` 备份后把 `sidebarItemSelector` 改回旧值 →「文心一言：2026-12-29 新侧栏结构必须认出真实会话行，排除固定项」红灯；`cp` 原样还原（sha256 一致）后 52/52 复绿。

| 2026-12-29 文心一言会话正文 missing-user 修复（侧栏修好后 19 条全 missing-user） | `browser-extension/webchat-exporter/shared/core.js` 的 `yiyan.selectors` 在最前新增 `[class*="_right-bubble_"], [class*="_ask-content_"]`（user）与 `[class*="_left-bubble_"]`（assistant），保留旧通用规则作兜底；同步改两份镜像 `release/installer/win-unpacked/resources/webchat-exporter/shared/core.js` 与 `<数据根>/webchat-extension/shared/core.js`（三份 sha256 一致）。`webchatExtensionCore.test.ts` 新增 2026-12-29 真实会话页 fixture 用例 | `browser-extension/webchat-exporter/shared/core.js`、`src/electron/__tests__/webchatExtensionCore.test.ts`、`src/electron/__tests__/fixtures/yiyan-chat-content-2026-12-29.html`、`release/installer/win-unpacked/resources/webchat-exporter/shared/core.js`、`<数据根>/webchat-extension/shared/core.js` |
> A 影响面：仅文心一言消息角色识别，其它 6 站未动；定向 `webchatExtensionCore.test.ts` 53/53 全绿、`npm run typecheck` 通过、`code:index --write/--check` 一致。全量 `npm test` 542 文件中 541 通过，1 例与本改动无关（`llmGateway.test.ts:443` 密钥/模型列表）。
> B 效果：2026-12-29 10:15 真会话页快照 `debug-yiyan.html`（`/chat/12639079503532952979`）从 2 条 assistant / 0 条 user（missing-user）变为 4 条 user/assistant 交替，正文干净无「回答完成共参考…」外壳；旧用例先红后绿。
> C 变异：`cp` 备份后把新 user 规则改回 `[class*="question"]` →「文心一言：2026-12-29 真实会话页必须抽到 user/assistant 交替」红灯；`cp` 还原（sha256 一致）后 53/53 复绿。

| 2026-12-29 自动反思 sweep 透传 project_id（12-15 起每 2 分钟 McpToolError 空转） | `src/electron/ipc/reflectWiring.ts` 的 `runAutoReflectSweep` 在到期会话筛选中加 `typeof s.project_id === 'string' && s.project_id.trim() !== ''`，并在 `runReflectTool` 入参显式传 `project_id: due.project_id`；`bootstrapSplit.test.ts` 新增两条 2026-12-29 用例（多项目账本透传、跳过错 project_id 会话） | `src/electron/ipc/reflectWiring.ts`、`src/electron/__tests__/bootstrapSplit.test.ts`、`specs/code-index.generated.md` |
> A 影响面：仅自动反思 sweep（`client='auto_reflect'`），手动 `reflect:*` IPC 与影子反思未动；定向 `bootstrapSplit.test.ts` 17/17 全绿、`npm run typecheck` 通过、`code:index --write/--check` 一致。全量 `npm test` 542 文件中 541 通过，1 例与本改动无关（`llmGateway.test.ts:443` 密钥/模型列表）。
> B 效果：多项目账本（P1/记忆系统/inbox）下 sweep 不再抛 `McpToolError: 未提供 project_id`，进入 `reflectMemory` 并写 `action='reflect'` 审计；缺 project_id 会话被跳过，不产生 reflect 审计。
> C 变异：① `cp` 备份后删 `project_id: due.project_id` →「必须透传会话 project_id」红灯（McpToolError）；② 删 `typeof s.project_id === 'string'` 条件 →「跳过缺 project_id 的会话」红灯（project_id 非法）；`cp` 原样还原（sha256 一致）后 17/17 复绿。
> 配套运行态配置：`<数据根>/config/llm-config.json` 启用探测通过的 `deepseek`（glm-4.7-flash 429 期间作可用引擎），不改源码、不入 git。

| 2026-12-29 WorkBuddy 重复复盘/重复卡片/重复正文根因修复（统一出卡与最终正文协议 + hooks 只审计） | 新增共享常量 `WORKBUDDY_WIDGET_FLOW`（`mcpSchema.ts`）：show_widget 前零可见正文、每轮恰好调用一次 show_widget、widget_code 原样传固定模板、工具返回后只输出一条最终正文（唯一主要回答/凭证/复盘/沉淀），并让 `MCP_INSTRUCTIONS`、`recall_memory.description`、`recallEchoNote('markdown-compact','widget')` 三处同源引用，清除「卡后零文字 / 出卡后只给空内容 / WorkBuddy card 恒为 null」旧口径。`fold_card_check.mjs` 改为有界递归解析嵌套对象/数组/字符串化 JSON，统计全部 show_widget 调用，以最后一张卡后的 assistant 文本作为最终正文；卡前正文、卡后为空、多次出卡、手写模板、重复复盘标题均只记审计（stdout 恒 `{continue:true}`、零 hookSpecificOutput）。`session_review.mjs` 增加 `readOk` 与现有轮次最后一张卡后正文取文，读取成功但为空不再回退 `eventTail`；`session_review_patch.mjs` 增加 `PATCH_ENABLED=--patch`，默认只审计不注入，显式 `--patch` 才输出 additionalContext；两脚本补 `IS_MAIN` 入口保护；三个钩子的用户轮次/反馈轮/上一轮边界也改为同一有界递归解析（嵌套对象/数组/字符串化 JSON）；三处下发清除「卡片放在回答末尾」旧位置口径，统一为 show_widget 前零可见正文、卡片位于最终正文之前。`hostHookInject.ts` 确认 WorkBuddy 不自动注入 `--patch`/`--strict`。 | `src/core/memagent/mcpSchema.ts`、`src/core/memagent/mcpHttp.ts`、`src/electron/host-hooks/fold_card_check.mjs`、`src/electron/host-hooks/session_review.mjs`、`src/electron/host-hooks/session_review_patch.mjs`、`src/electron/hostHookInject.ts`、`src/core/memagent/__tests__/mcpHttp.test.ts`、`src/core/memagent/__tests__/foldCardCheck.test.ts`、`src/core/memagent/__tests__/sessionReviewFeedback.test.ts`、`src/core/memagent/__tests__/sessionReviewPatch.test.ts`、`src/electron/__tests__/hostHookInject.test.ts`、`specs/recall-echo-contract.md`、`specs/已知边界台账.md`、`specs/code-index.generated.md`、`AGENTS.md`、`CLAUDE.md`、`.workbuddy/memory/MEMORY.md` |
> A 影响面：仅 WorkBuddy/CodeBuddy 出卡指令与三个 host hook 的解析/审计判定；定向 6 文件 293/293 全绿、`npm run typecheck` 通过、`npm run lint` 0 warnings/0 errors、`npm run test:tools` 74/74；全量 vitest 542 文件 6789/6790，唯一失败为既有无关 `llmGateway.test.ts:443`（密钥/模型列表）。
> B 效果：三处下发文案逐字包含同一 `WORKBUDDY_WIDGET_FLOW`；真脚本夹具验证卡前零正文→卡后正文为 ok，卡前正文/卡后为空/多次出卡/手写模板/重复复盘均落 echo:issues 且零回灌；session_review 卡前旧复盘不能替代卡后正文、读取成功为空不回退 eventTail；session_review_patch 默认不注入、`--patch` 才注入。
> C 变异：`cp` 备份 `fold_card_check.mjs` 后把 `classifyCardPlacement` 的 `if (before.trim())` 改为 `if (false && before.trim())` → `foldCardCheck.test.ts` 3 failed | 46 passed（含「卡前进度短句 + 卡后正文 → 违规」与「卡前有正文 + 卡后正文」）；`cp` 原样还原（sha256 一致）后 49/49 复绿。
| 2026-12-30 小米 MiMO 登录态跨重启丢失 + 未登录误报 dom_changed（2A SSO 静默续期） | ① 新增 `src/electron/webchatAutoSso.ts`：`renewMimoSsoIfNeeded` 在隐藏采集窗/登录窗打开站点前，仅当 `mimo` 且缺 `.mimo.mi.com` 会话 Cookie（`mimo-mi-st_serviceToken`）而分区有持久 `.account.xiaomi.com` `passToken` 时，走站点自己的 `https://mimo.mi.com/studio/open-apis/v1/genLoginUrl` → 302 `account.xiaomi.com/pass/serviceLogin?sid=mimo-mi-st` → `mimo.mi.com/sts` 静默换发会话 Cookie；只读 Cookie 存在性、令牌明文不进日志，失败 fail-open 交回 `need_relogin`。`webchatAutoCollect.ts` 在 `collectSite` 与 `openLogin` 各接一处调用。② 登录墙判据补「立即登录 / 未登录」：`webchatAutoConfig.ts` `looksLikeLoginPage` 与 `core.js` `detectLoginWall`。③ 域名迁移：`core.js` `mimo.hosts` 与 `SITE_ENTRY_URL.mimo`、`manifest.json` 补 `mimo.mi.com`（旧域名保留兼容），三份 `core.js` 镜像同 sha256。 | `src/electron/webchatAutoSso.ts`、`src/electron/webchatAutoCollect.ts`、`src/electron/webchatAutoConfig.ts`、`browser-extension/webchat-exporter/shared/core.js`、`browser-extension/webchat-exporter/manifest.json`、`src/electron/__tests__/webchatAutoSso.test.ts`、`src/electron/__tests__/webchatAutoConfig.test.ts`、`src/electron/__tests__/webchatExtensionCore.test.ts`、`release/installer/win-unpacked/resources/webchat-exporter/shared/core.js`、`<数据根>/webchat-extension/shared/core.js`、`specs/code-index.generated.md` |
> A 影响面：仅小米站点登录态续期与登录墙判据，其余 6 站选择器/登录流程未动；定向 5 文件 195/195 全绿、`npm run typecheck` 通过、`code:index --write/--check` 一致。全量 `npm test` 543 文件 / 6801 例通过（详见下方复核）。
> B 效果：真机探针（Electron + `persist:webchat-mimo`）实证 12:17 留存的 `passToken` 静默走 `genLoginUrl` → `serviceLogin` → `mimo.mi.com/sts` → `/studio?userId=271380455`，换回 `.mimo.mi.com` 三个会话级 Cookie，侧栏恢复 SolidWorks 3 条会话、无「立即登录 / 未登录」。未登录页判据先红后绿（旧判据 `needRelogin=false` → 新判据 `true`）。
> C 变异：`cp` 备份后把 `webchatAutoSso.ts` 的 `if (!isMimoSsoSite(site)) return` 改为 `if (false && !isMimoSsoSite(site)) return` → `webchatAutoSso.test.ts`「只作用于 mimo，不碰其他站点」红灯（1 failed | 5 passed）；`cp` 原样还原（sha256 一致）后 6/6 复绿。

| 2026-12-31 AGENTS.md §1.1（Agent 先查记忆库 MCP）整节重建（纯文档） | `AGENTS.md` §1.1 按 13 项审查结论重建：工具清单锚定 `mcpSchema.ts#MCP_TOOLS` 并更正 26→28 个（补 `handoff_offer`/`handoff_take`）；回显改「先判 `display.card`」两分支（富媒体 WorkBuddy/CodeBuddy 原样传 `display.card.widget_code` + `WORKBUDDY_WIDGET_FLOW`；纯文本宿主输出 `display.markdown`）；判档补 `qoder-*` 派生名与 `MEMAGENT_HTML_DETAILS_CLIENTS`；紧凑档改「无链接、无编号」；气泡档「卡内卡外零 `<a>`」；新增 `x-memagent-recall-gate: strict` 硬门禁并区分 `force_recall.mjs` 宿主钩子；Reflect 边界更新到 S1–S2（HMAC-SHA256 审批、`reflect:approve/proposals/writeback`、`reflect_runs`、outbox）；删 `§9` 内引改指向 `specs/`；单段 3907 字符拆为四组 | `AGENTS.md`、`specs/code-map.md`、`specs/已知边界台账.md`、`specs/code-index.generated.md` |
> A 影响面：仅 `AGENTS.md` §1.1 与 `specs/` 两份台账（纯文档，无源码改动，不触发打包闭环）；`npm run code:index -- --write/--check` 一致。
> B 效果：真源核对脚本输出 `has_11=true`、文件约 22.3k 字符 / 37.8KB；28 个工具名与 `MCP_TOOLS` 实际注册集合逐一比对一致；旧口径（`共 **26`、`只有首行`、`卡底再挂`、`审批无签名`、`不构成不出卡理由`、`反馈 ↗`）全局扫描零命中；残留 `§9` 仅两处合法外链（文件头说明与附录指向 `specs/已知边界台账.md`）。
> C 变异：不适用（纯文档无代码级变异；以「旧口径全局扫描零命中 + 工具名集合比对 + 索引一致性」三项替代）。

| 2026-12-31 数据根 §6 修复与 AGENTS.md 规则拆分（代码 + 文档） | ① 代码修复：`src/shared/dataLayout.ts` 移除 `'refine-queue.json': 'config'` 归类（真实落点 `ledgerDir`，`main.ts` §6f），消除「白名单含它但 `dataFileLocations` 探测不到」的静默失效；`dataLayout.test.ts` 新增「refine-queue 不进归类」锁、`dataRoot.test.ts` 新增「白名单不含 refine-queue.json / DIRS 含 pending」锁。② 文档拆分：新建 `specs/AGENTS/`，git mv `开发纪律_三道闸门.md`、`recall-echo-contract.md`、`改哪里-任务到文件速查.md`、`已知边界台账.md` 四文档入内；新建 `specs/AGENTS/data-root.md`（§6 细则真源，修复审查 10 处文档侧 9 处）；`AGENTS.md` 37,810 → 12,530 字符（§0 每条规则压到 1–2 行、§6 重建为指针）；`meta/index.md` 三处指针更新 | `AGENTS.md`、`specs/AGENTS/*`、`src/shared/dataLayout.ts`、`src/shared/__tests__/dataLayout.test.ts`、`src/electron/__tests__/dataRoot.test.ts`、`meta/index.md` |
> A 影响面：`dataLayout.ts` 仅删一行映射（无读取方使用 refine-queue 的 classifiedPath，grep 证实只有 main.ts/refineIpc 走 ledgerDir）；迁移白名单随 FILE_PLACEMENT 派生自动收窄；文档移动用 git mv 保历史。B 效果：两测试文件 55 例全绿；变异验证（误加回归类）→ 2 例红灯 → 还原 → 55 例绿灯；typecheck 双 tsconfig 通过；索引 --write/--check 一致。C 变异：即上（白名单误加 refine-queue.json → dataLayout/dataRoot 各 1 例红灯）。

| 2026-12-31 AGENTS.md §1 项目是什么修复（纯文档） | ① 入口数以 `vite.config.ts#input` 为唯一真源：24→29 个构建入口，删除 L29「23 个页面」手抄枚举；② 根目录 9 个不入构建演示页（memory-lifecycle-*/program-runtime-*）显式标注非真实入口；③「无云依赖」改「数据与审计不依赖云端存储（LLM 网关/webhook 是出网能力，数据不出本机）」；④ 分层表补周边配套行 tools/、browser-extension/、dsh-plugins/；⑤ §2 后补 §3 占位指针指向 specs/AGENTS/改哪里-任务到文件速查.md，消除章节断号 | `AGENTS.md`、`specs/code-map.md`、`specs/AGENTS/已知边界台账.md` |
> A 影响面：仅 `AGENTS.md` §1（纯文档，不触发打包）；12845 字符 ≤ 40k 上限。B 效果：旧口径（24 个 HTML 入口/23 个页面/无云依赖）扫描零命中，新口径五项全部命中；索引 --write/--check 一致。C 变异：不适用（纯文档，以「旧口径零命中 + 新口径全命中 + 数字与 vite.config.ts 实测一致」三项替代）。

| 2026-12-31 AGENTS.md §4/§5/§7/§8 审查修复（文档 + 代码注释） | ①§4：scope 改「自由字符串无类型约束，真源=全库 actionLog/uiLog 字面量」不手抄清单；删无代码依据的 `float.log`（悬浮窗日志并入 actions.log）；写入路径写全 `src/web/shared/actionLog.ts` 并注明 `src/shared/actionLog.ts` 宿主桥共用层；补「轮转失败宁超上限不丢日志」。②§5：补「角色变更后旧会话快照最长 12h 强制失效」边界；补真源 `src/types/home.ts#TenantContext`；`home-admin-initial.txt` 改「账号文件同目录」。③§7 新增第 9 条「规则文档中文命名」与第 10 条「枚举不手抄」。④§8：verify 行补 `CODEBUDDY_SAFE_DELETE_ENABLED=0` 环境判据；报告命名收敛为 `MANUAL-TEST-FIX-BATCH-<n>.md`（旧 BATCH 命名留档）；与 §2/§0 重复处改指针。⑤代码注释：`actionLog.ts` L4/L69 轮转命名 `actions.1.log`→`actions.log.1`（与实现一致） | `AGENTS.md`、`src/electron/actionLog.ts`、`specs/code-map.md`、`specs/AGENTS/已知边界台账.md` |
> A 影响面：`actionLog.ts` 仅两行注释（零行为改动，rotate 实现未动）；AGENTS.md 13,248 字符 ≤40k。B 效果：typecheck 双 tsconfig 绿；actionLog/dataRoot/dataLayout 测试 69/69 绿；旧口径（float.log/onboarding/backup scope 清单/写数据根 home-admin-initial）扫描零命中，新口径九项全命中；索引 --write/--check 一致。C 变异：注释改动零行为语义，以「rotate 函数体 diff 为空 + 测试 69 绿」替代代码级变异；文档侧以「旧口径零命中+新口径命中」替代。

| 2026-12-31 AGENTS.md 全文审查 15 处修复（纯文档） | ①`CLAUDE.md` 回显段整体重写对齐 §1.1 现行协议（删 display.line/echo 取数、html-details 档、compact 明细链接、首行 [1][2][3] 等旧口径，977 字符）；②AGENTS.md：L45 档位名对齐契约四档（补 markdown-full、标 html-details legacy）、L1/L131 去重并统一 specs/AGENTS/ 路径、§4 脱敏真源化补 recovery、§7.10 加工具清单豁免、§6「五组细则」措辞、§0 交付闭环判据拆四条、§5 标题去批次号、附录编号沿革统一、§1.1 富媒体宿主收窄、事故锁补指针、§1 拆句、§2 补 typecheck/test:coverage、L8 阅读顺序补 CLAUDE.md、附录加术语表 | `AGENTS.md`、`CLAUDE.md`、`specs/code-map.md`、`specs/AGENTS/已知边界台账.md` |
> A 影响面：仅两份规则文档与台账（纯文档，无源码改动，不触发打包）；AGENTS.md 13,673 字符 ≤40k。B 效果：旧口径（批次7 标题/备份五组判据/原 §N 标注/api_key 清单/CLAUDE.md 四项旧协议）扫描零命中，新口径十项命中；`code:index --write/--check` 全绿（694 源码 / 244 文档）。C 变异：不适用（纯文档，以「旧口径零命中 + 新口径命中 + 索引一致」三项替代）。

| 2026-12-31 specs/AGENTS 五文件审查 14 处修复（纯文档） | ①事实/引用：AGENTS.md 附录「34 条」改实测 35 条；改哪里速查判档行改「真源 `echoProfile.ts#resolveEchoProfile`（`mcpRecall.ts#recallDisplayMode` 为薄封装兼容）」；数据根细则迁移白名单去手抄行号改符号锚点 `dataRoot.ts#DATA_ROOT_MIGRATE_FILES/#DATA_ROOT_MIGRATE_DIRS`；回显契约 §10 加历史快照标注（旧 [1][2][3] 口径已被 2026-11-21 「compact 无编号」覆盖）。②职责/口径：接入页「已接入 vs 实测 ✓」判别口径从数据根细则 §3 移入 AGENTS.md §1.1 客户端接入组；三道闸门 §4 补「等待确认不阻塞打包闭环中途步骤」括注；数据根细则 §5 sync-hub 标「刻意不备份，如需另立判据」。③结构收敛：改哪里速查 33k→5.5k 字符精简重写（35 条任务→入口短行，批次叙事归 code-map）；已知边界台账 H1 去旧编号「9.」、加「grep 主题词检索 + 新条目统一日期·主题」守则；回显契约 H1/title 改「召回回显契约」对齐文件名。④去重：AGENTS.md §6 refine-queue 教训收敛为一句指针。⑤补强：附录术语表补 档位/气泡档/会话工作记忆/批次 4 词；闸门 A2 示例数字标注「非当前值」；附录沿革句补 AGENTS.full.md §3 源头链 | `AGENTS.md`、`specs/AGENTS/*`、`specs/code-map.md` |
> A 影响面：仅 AGENTS.md（13,918 字符 ≤40k）与 specs/AGENTS/ 五文件，零源码改动不触发打包。B 效果：旧口径七项扫描零命中、新口径十四项全命中；速查表 35 行实测与附录数一致；`code:index --write/--check` 全绿（694 源码 / 244 文档）。C 变异：不适用（纯文档，以「旧口径零命中 + 新口径命中 + 行数实测一致」三项替代）。

| 2026-12-31 docs:gate 落地（A2–A9 规则文档门禁，A2–A6/A9 错误级 + A7/A8 警告级） | 新建 `tools/docsGate.mjs`（A2 字符上限 / A3 索引新鲜度 / A4 §1.1 工具数与集合 ≡ `MCP_TOOLS` / A5 规则文档禁手抄 `.ts:N` 行号（台账豁免）/ A6 specs/AGENTS 中文命名 / A7 哨兵句重复粗筛警告（豁免 CLAUDE.md 台账 方案）/ A8 同步集漏改警告 / A9 章节号连续）；`package.json` 加 `docs:gate` 并接入 `verify:fast`；`AGENTS.md` §2 加命令行 + 附录加方案指针（14,110 字符）；`规则文档维护与校验方案.md` §三 更新落地状态；顺手把 `召回回显契约.md` 4 处手抄行号（`agent.ts:187/228/251`、`mcpRecall.ts:255/28`、`mcp.ts:189`）改符号锚点（`agent.ts#matchedTerms` / `mcpRecall.ts#recallDisplayMode/#HTML_DETAILS_CLIENT_IDS` / `mcp.ts#runMcpServer`） | `tools/docsGate.mjs`、`package.json`、`AGENTS.md`、`specs/AGENTS/规则文档维护与校验方案.md`、`specs/AGENTS/召回回显契约.md`、`specs/code-map.md` |\n> A 影响面：新门禁脚本不进 app 产物（tools/ 门禁脚本 + package.json scripts，非 src/ 源码，不触发打包闭环）；AGENTS.md ≤40k。B 效果：`docs:gate` 全绿（A7 警告 1 条为 AGENTS.md↔契约 同源判据，已知）；变异验证 A4（28→27）→ 红灯、A5（注入 foo.ts:12）→ 红灯、还原后绿灯；索引 --write/--check 一致。C 变异：即上两项。

| 2026-12-31 反思运行态修复：拨测保留熔断 / 重试换引擎 / SLO 口径与展示（源码 + 文档） | ① `src/electron/llmGateway.ts#applyProbeResult` 只改拨测字段，未过期 `blocked` 原样带回（自动拨测每 10 分钟一轮 + 手动测试 + 首启保存都走它，旧实现只回 `{ engines }` 把熔断清空）；② 重试换引擎：`LlmCallCtx.exclude_engines`（`src/core/memagent/types.ts`）+ `LlmCallOptions.exclude_engines`，`race()` 优先排除上一轮判废引擎，全排除时回退全部候选；`reflectionService.ts#callModel` 第二次尝试下发 `exclude_engines`；③ `reflectionSlo.ts`：可用性分母排除 `CITATION_INVALID`、`alert_when` 删「连续失败放宽口径」假文案、新增导出 `formatSloValue`（null → 样本不足/不可用；ratio→百分比；ms→本地千分位），告警文案与 `ReflectPage.tsx` 实测列共用；页面 SLO 卡脚注同步；④ `AGENTS.md` §0 沉淀规则加「同步写入本文件 §9 沉淀台账」+ 新增 §9 台账 | `src/electron/llmGateway.ts`、`src/core/memagent/types.ts`、`src/core/memagent/reflectionService.ts`、`src/core/memagent/reflectionSlo.ts`、`src/web/reflect/ReflectPage.tsx`、`AGENTS.md`、`specs/AGENTS/已知边界台账.md`；测试 `llmGateway.test.ts`（+2）、`reflectionService.test.ts`（+1）、`reflectionSlo.test.ts`（+2 改 1）、`ReflectPage.test.tsx` 35 例 |
> A 影响面：仅 4 处生产模块 + 1 页展示 + 规则文档；typecheck 双 tsconfig 绿、oxlint 0 新告警。B 效果：14 例新增/修改断言驱动真实行为——熔断保留（过期丢弃、拨测成功不解除）、exclude 换引擎与全排除回退、重试第二跳带 `exclude_engines`、可用性 4/3=75% 且只引用非法时仍 100%、告警文案 `实测 75.00%`、`formatSloValue` 三态。C 变异：删 `blocked` 保留 → 红灯；删 `exclude_engines` 下发 → 红灯；`race` 滤除失效 → 红灯；删 `QUALITY_CODES` 排除 → 红灯；告警改回原始 `i.value` → 红灯；cp 还原后 102 例全绿。\n

## 2026-12-31 · 反思输出容错 P0 + 审批后写回档（4B）+ Reflect 引擎白名单
> 改动：① `reflectionService.ts#extractJsonText`（剥离 ```json 围栏与前后说明后再严格 `JSON.parse`）；`parseModelOutput` 的 `support.method/evidence_count/contradiction_count` 改服务端回填（只校验 `kind` 枚举与 `calibrated_probability` 为 null/缺省）；`callModel` 重试提示带上轮具体失败原因（截断 160 字）；写回闸门放行 `suggest_observation`（审批档出候选、零写入）。② `electron/llmGateway.ts`：`REFLECT_EXCLUDED_MODEL_PATTERN=/qwen2\.5:3b/i` + `LlmCallOptions.usage`，`race` 对 `usage='reflect'` 排除 qwen2.5:3b（只剩它时回退全量）。③ `ReflectPage.tsx`：默认写策略改「审批后写回」（`suggest_observation`），自动落库/只读仍可选 | 文件 `src/core/memagent/reflectionService.ts`、`src/electron/llmGateway.ts`、`src/web/reflect/ReflectPage.tsx`；测试 `reflectionService.test.ts`（+4）、`llmGateway.test.ts`（+1）、`ReflectPage.test.tsx`（改 2） |
> A 影响面：仅 3 处生产模块；typecheck 双 tsconfig 绿、oxlint 0/0。B 效果：围栏 JSON 通过且引用不变、support 计数回填为 1/0 且伪造概率仍拒、第二次 prompt 含「evidence_refs 含白名单外引用」、默认参数下 suggest 出候选零写入、reflect 用例绕过 qwen2.5:3b 选 deepseek 且非 reflect 仍可选、只剩它回退全量、页面默认 select 值为 suggest_observation。C 变异：`JSON.parse(raw)` 还原 → 红；强查 `evidence_count` → 红；重试改回旧泛化提示 → 红；删 `approvalTierRun` 放行 → 红；`scoped = all` → 红；页面默认改回 persist → 红；cp 还原后 134 例全绿。


## 2027-01-01 · 反馈页召回回显分页 + 壳层属性检查器删除
> 改动：① `src/web/feedback/FeedbackPage.tsx` 召回回显表接 `shared/paginate`（默认 `DEFAULT_PAGE_SIZE=10`）+ `shared/PageNav`，表底 `recall-echo-foot` 显示「显示 a–b / 共 N 条」与页码条；`FeedbackPage.test.tsx` 新增分页用例（12 条 → 第 1 页 10、第 2 页 2，切 20 条/页回第 1 页）。② 属性检查器整块删除：`shell/Workspace.tsx` 移除 inspector 状态/展开竖条/面板/右键菜单/命令面板项/F1 行/`Prop` 组件/`--insp-w`，`activeNav` 仅检查器使用故一并删；`shell/theme.css` 删 `.insp-reveal`/`.inspector-pane`/`.insp-*`/`.prop-*`，`.right-col` 改固定 320px 只在任务窗打开时渲染；`electron/ipcChannels.ts` `ShellShortcut` 去 `'inspector'`；`electron/main.ts` before-input-event 不再捕获 Ctrl+Shift+I（带 Shift 一律放行）；`e2e/shell.spec.ts` 检查器用例改「不存在」断言 | 文件 `src/web/feedback/FeedbackPage.tsx`、`src/web/shell/Workspace.tsx`、`src/web/shell/theme.css`、`src/electron/ipcChannels.ts`、`src/electron/main.ts`、`src/web/memory/MemoryManagementPage.tsx`（title 文案）、`src/web/memory/MemoryPage.tsx`、`src/web/shared/selectionChannel.ts`（注释）、`e2e/shell.spec.ts`、`e2e/home.spec.ts`（注释） |
> A 影响面：壳层布局、快捷键桥与反馈页；选区回传链路（状态栏/底部审计/复制 ID）不动。typecheck 双 tsconfig 绿、oxlint 0/0；workspace 70 例、FeedbackPage 14 例全绿。B 效果：12 条回显默认只显示 10 行并可翻页；壳层无 `.inspector-pane`/`.insp-reveal`/`shell-inspector`，Ctrl+Shift+I 不产生右侧面板；选区回传仍把状态栏「已选」置 1 条、非法/异源/错页回传被丢弃。C 变异：默认页大小改 20 → 分页用例红；把 `<aside data-testid="shell-inspector" />` 注回 Workspace → 不存在断言红；cp 还原后 84 例全绿。


## 2027-01-01 · 反馈看板候选明细分页
> 改动：`src/web/feedbackLoop/FeedbackLoopPage.tsx` 生命周期「候选明细」接 `shared/paginate`（默认 10 条/页）+ `shared/PageNav`，表底 `fb-life-cand-foot` 显示「显示 a–b / 共 N 条」；去掉 `.slice(0, 200)` 硬截断（候选全量分页，条数与「候选」列同源）；`src/web/feedbackLoop/feedbackLoopEntry.tsx` 引入 `shared/p0.css` 提供 `.p0-pager`/`.card-ft` 基元 | 文件 `src/web/feedbackLoop/FeedbackLoopPage.tsx`、`src/web/feedbackLoop/feedbackLoopEntry.tsx`；测试 `src/web/feedbackLoop/__tests__/candidatePager.test.tsx`（新增 2 例） |
> A 影响面：仅反馈看板生命周期页与入口样式；不碰 plan/审计读取 | 文件如上。typecheck 绿、oxlint 0/0；candidatePager 2 例 + flowReasons 2 例绿。B 效果：12 条候选首屏 10 行、第 2 页 2 行、切 20 条/页回第 1 页；205 条候选显示 21 页且条数=205。C 变异：默认页大小改 20 → 分页用例红；注回 `.slice(0, 200)` → 205 条用例红；`cp` 还原后 2 例绿。


## 2027-01-01 · 展示层全员可见 + 反馈看板读数修复
> 改动：`src/shared/memoryOwnership.ts` `displayVisibleToSession` 改为已登录成员/管理员一律可见（去租户/归属/私人池过滤，匿名仍拒绝）；`src/web/feedbackLoop/metrics.ts` 兼容 signals 对象映射、快照透传 `echoStyle`/`lifecycleAuto`、T1 影子档时净化吞吐带 reason；`src/web/feedbackLoop/FeedbackLoopPage.tsx` 补 `auto_feedback_coverage`/`auto_feedback_decisions` 的 toneOf 分支、`attention` 仅 warn/bad、六态空态按真实 echoStyle 说明、动作流水头标 T1 影子档；测试 `src/web/feedbackLoop/__tests__/boardStates.test.tsx`（新增 3 例）、`echoLoopBoard.test.ts`（+2）、`memoryOwnership.test.ts` / `reflectIpc.test.ts` / `storageIpc.test.ts` / `home/server.test.ts` / `sessionStore.test.ts`（可见性口径改全员可见） | 文件如上。
> A 影响面：展示层可见性（storageIPC/reflectIPC/home/server/sessionStore 读口）与反馈看板三页读数；数据面 `memoryVisibleToSession`、写归属校验未动。typecheck 双工程绿、oxlint 0/0；相关 13 文件测试全绿。B 效果：账本实测成员可见数 `echo_action` 88132 shadow 等全部恢复（不再为 0）；独立信号/重问率按对象键计算；覆盖率 12.5% 判需关注；需关注清单只含 warn/bad。C 变异：可见性回退缺租户拒绝 → memoryOwnership 红；signals 只认数组 → echoLoopBoard 红；删 toneOf 分支 → boardStates 红；attention 含 muted → boardStates 红；六态文案回退 classic → boardStates 红；`cp` 还原后全绿。


## 2027-01-01 · 参数页回声入口命名 + 钩子预召回出卡
> 改动：`src/web/params/ParamsPage.tsx` 「回显与闭环」组标题改「回显与闭环（回声 / 生命周期自动）」（可发现性，entry 在「记忆策略」页签底部）；`src/core/memagent/recallPrelude.ts` 新增 `extractRecallCardWidget` / `appendCardPrelude` / `MAX_CARD_BLOCK_CHARS=24000` / `CARD_INSTRUCTION_HEAD`（纯函数，卡模板独立预算，零命中/缺失/超限 fail-open）；`src/core/memagent/recallHook.ts` 成功路径把同一响应的 `display.card.widget_code` 附在注入块末尾（指令 + `<widget>` 原样模板），self-test 增 8 断言；B 网关（recallGateway）不附加（无组件能力） | 文件如上；测试 `recallPrelude.test.ts`（+1 describe 4 例）、`recallHook.test.ts`（+1 假 MCP server 成功路径）、`ParamsPage.test.tsx`（+1 标题入口词）。
> A 影响面：A 钩子注入块、参数页标题；B 网关、C 门禁、stripRecallPrelude 幂等剥离不受影响（卡块在 OPEN/CLOSE 标记之外）。typecheck 双工程绿、oxlint 0/0、self-test 30/30。B 效果：假 MCP server 返回 widget_code → additionalContext 含 `<widget>模板</widget>`；参数页标题含「回声 / 生命周期自动」。C 变异：卡模板吞掉 → 2 红；提取器返 null → 1 红；钩子不接卡 → recallHook 1 红；标题回退 → ParamsPage 1 红；`cp` 还原后全绿。

## 2027-01-01 · 动作流水表头分页 + 反馈看板「0 与不可核算」口径文案
> 改动：① `src/web/feedbackLoop/FeedbackLoopPage.tsx` 「回显闭环 → 自动动作流水」由 `.pp-row` 列表改为 `table.tbl`（表头：时间/动作/档位/状态/对象/备注 / 撤销，`fb-action-table`），接 `shared/paginate` + `shared/PageNav`（默认 10 条/页，表底 `fb-action-foot`）；新增 `ACTION_STATUS_ZH`/`ACTION_KIND_ZH` 枚举中文映射（未知值原样，title 保留原文），撤销按钮与 `fb-action-*` testid 保持。② `src/web/feedbackLoop/metrics.ts` 拒绝占比/反馈可归因的分母是「明确反馈裁决」，0 裁决时覆写 reason（原 pct() 缺省误写「窗口内无召回，分母为 0」）；覆盖率 0% 与反馈驱动净化 0 次的 note 改为指向真实因果链（无明确反馈是使用现状，非统计故障；净化需先有不适用反馈累计到阈值）。首页「模型成本节省」跳变诊断：卡值 = Σ(每条非内部召回审计的 saved_tokens) × 参数单价（¥0.2/Mtok），累计只增，实测全部历史 ≈ ¥3.6 千（每次召回 +~¥1.8，近几天每天 +¥60~140），无读数错误。 | 文件 `src/web/feedbackLoop/FeedbackLoopPage.tsx`、`src/web/feedbackLoop/metrics.ts`；测试 `boardStates.test.tsx`（+1 动作流水表头分页）、`metrics.test.ts`（+2 原因与说明文案） |
> A 影响面：反馈看板回显闭环页与指标明细文案；动作流水撤销链路、候选明细分页、六态分布不动。typecheck 双工程绿；feedbackLoop 4 文件 33 例绿。B 效果：13 条动作首屏 10 行、第 2 页 3 行、表头六列、状态译中文；0 裁决时拒绝占比/可归因 reason 含「明确反馈裁决」。C 变异：删 rejectRate reason 覆写 → metrics 红；分页改全量渲染 → boardStates 红；还原后 22 例绿。

## 2027-01-01 · 动作流水表拉满宽度 + 审计日增体积接真 + 复活/成本卡口径补数据
> 改动：① `src/web/shared/p7FeedbackBoard.css` 新增 `.p7-page .tbl` 全宽规则（此前本页无 .tbl 样式，浏览器 shrink-to-fit 让动作流水表挤左侧、右侧大片空白）：width:100% + 表头左对齐 + 长对象列 overflow-wrap:anywhere。② `src/core/memagent/ledgerView.ts` `digestAuditRows` 新增 `bytesToday`（dayStart 起的行 JSON.stringify 长度合计，主进程一次扫描顺手累出）；`src/web/feedbackLoop/metrics.ts` `buildEchoLoopBoard`/`buildFeedbackLoopSnapshot`/`collectFeedbackLoopSnapshot` 透传 `auditBytesToday` → 审计日增体积卡从恒「不可核算」变估算真值（KB/MB 格式化在页面 `fmtMetric`），digest 不可用仍如实不可核算。③ 复活成功率 0 分母 reason 带真实数据（全账本复活次数 + 最早一次距今天数；当前真值 = 0 次，B3 自动复活/手动复活产生第一笔 echo_action=resurrect 后满 30 天自动核算）。 | 文件 `p7FeedbackBoard.css`、`ledgerView.ts`、`feedbackLoop/metrics.ts`、`FeedbackLoopPage.tsx`；测试 `ledgerView.test.ts`（+1 bytesToday）、`echoLoopBoard.test.ts`（+2）、`metricsCards.test.ts`（+1 CSS 契约） |
> A 影响面：digest 消费方（首页三面板/接入页）新增字段向后兼容；反馈看板回显闭环页。typecheck 双工程绿；7 个测试文件 55 例绿。B 效果：bytesToday 逐行手算一致；auditBytesToday=1536 → estimated、缺省 → unavailable；resurrect 1 行（不足 30 天）reason 含「已复活 1 次」。C 变异：auditBytesToday→null 与复活文案 MUTATED → 红；还原 → 55 例绿。
> 成本卡跳变复核（用户质疑「2千多→3千多突增」）：sqlite 全量复算，卡值 = Σ(非内部召回 saved_tokens)×¥0.2/Mtok（单价自 2026-11-11 起 0.2 未变，param_save 审计 9 条佐证；过滤口径 2026-12-15 dd3eee6 后未动）；逐日累计 12-19=¥2,518 → 12-25=¥2,924 → 12-26=¥3,003 → 今日=¥3,628，每天 +¥50~140 自然增长、无单日异常跳变；「2千多→3千多」是累计口径跨过 3000 关口的观感，非读数错误。

## 2027-01-01 · 全局保存统一冲刷回显闭环卡（T1「保存成功却不生效」事故修复）
> 现象与根因：参数页有两个保存口径——页头全局「保存/Ctrl+S」只写 params 快照（cfg/kbs/dev），回显卡内「保存开关」才写 growth 账本（echo.t1）。用户切 T1 下拉后点全局保存，看到「已保存 · 第 N 版」（快照版本 9→10，审计佐证），但 T1 不在快照载荷里 → 重开仍 shadow。sqlite 复核：当日 param_save 仅 2 条快照记录、0 条 growth_config，growth 最新行仍是 2026-12-31 v8（t1=shadow）。修复：① 新增 `src/web/params/echoLoopPendingSave.ts` 登记处（registerEchoLoopFlush/hasEchoLoopPending/flushEchoLoopPending）；② `EchoLoopCard.tsx` dirty 跟踪（改动即 `echo-dirty` 提示 + 注册冲刷；卡内保存成功/全局冲刷成功后清 dirty；仅 dirty 时注册，未 dirty 不注册避免抹掉外部登记）；③ `ParamsPage.tsx` handleSave 快照保存成功后统一冲刷，toast 明示「已保存全局参数（含回显闭环开关）」/「…回显闭环开关保存失败：<原因>」；组副标题与卡提示同步改口径。 | 文件 `echoLoopPendingSave.ts`（新）、`EchoLoopCard.tsx`、`ParamsPage.tsx`；测试 `echoLoopPendingSave.test.ts`（4 例）、`EchoLoopCard.test.tsx`（+3）、`ParamsPage.test.tsx`（+3） |
> A 影响面：仅参数页保存链路与回显卡；growth 账本唯一写入口未动，快照载荷未变。typecheck 双工程绿；3 个测试文件 34 例绿。B 效果：切 T1→全局保存→toast 含「含回显闭环开关」、echo-dirty 消失（coreSaveEchoConfig 被调）；冲刷失败 toast 带原因且 dirty 保持。C 变异：删 flush 调用 → ParamsPage 红；删 setDirty(true) → EchoLoopCard 红；还原后全绿。

## 2027-01-01 · 回显折叠卡位置最终定版「复盘后沉淀前」（三处同源 + 钩子侧 + 审计侧统一）
> 用户要求：「回显折叠卡片输出位置改为复盘后沉淀前，三处做统一，禁止有歧义，不要再出现重复输出」。唯一顺序：主要回答 → 仅一次凭证行 → 唯一复盘 → 恰好一次 show_widget（原样 widget_code）→ 唯一一行「沉淀：…」；卡前不得出现沉淀，卡后除沉淀行外零正文。改动：① `src/core/memagent/mcpSchema.ts#WORKBUDDY_WIDGET_FLOW` 单一真源重写，清理互斥旧词（`show_widget 前零可见正文` / `工具返回后只输出一条最终正文` / `卡片位于最终正文之前` / `末尾零回显文本`），同步 `MCP_INSTRUCTIONS` §2 与 `recall_memory.description`；② `mcpHttp.ts#recallEchoNote`（widget 与 bubbleCard 两分支）统一新口径；③ `recallPrelude.ts#CARD_INSTRUCTION_HEAD` 与 `recallInsight.ts` / `mcpRecall.ts` 注释同步；④ 三个 host hook：`fold_card_check.mjs`（全文校验凭证/复盘/重复 + `classifyCardPlacement` 新判据 `review-card-sediment`，卡前空/卡前沉淀/卡后空/卡后非沉淀/重复均审计）、`session_review.mjs` 与 `session_review_patch.mjs`（取当前轮卡前+卡后全部 assistant 文本合并为完整回答，不再只取卡后，移除未用 `isWidgetCall`）。 | 测试 `mcpHttp.test.ts`（+C7 三处零互斥旧口径）、`recallPrelude.test.ts`、`foldCardCheck.test.ts`、`sessionReviewFeedback.test.ts`、`sessionReviewPatch.test.ts` |
> A 影响面：三处下发、钩子注入、三个 host hook 审计与规则文档同源；卡模板结构/样式、参数页、反馈看板不动。B 效果：三处下发逐字含 `复盘后沉淀前` 与完整顺序、C7 反向断言零残留旧措辞；真脚本夹具复习后沉淀前为 ok、卡前无复盘/卡后非沉淀/卡前沉淀均记 `echo:issues` 且 stdout 恒 `{continue:true}`；session_review 不再把卡前复盘误判为缺失。C 变异：mcpSchema 退回旧措辞 / fold_card_check 退回 card-first / session_review 退回只取卡后正文 → 6 例红；还原后 6 文件 220 例绿。typecheck 双工程绿；verify:fast 绿。
