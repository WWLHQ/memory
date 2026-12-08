# Reflect 100% 对齐 / 超越 Hindsight 实施文档

- 版本：v1.0（差距关闭版）
- 日期：2026-12-07（北京时间）
- 状态：**S0（2026-12-07）+ S1-A 运行记录持久化（2026-12-07）+ S1-B1 派生知识四表与 stale 读路径（2026-12-07 22:00）+ S1-B2 派生证据注入 Reflect（2026-12-07 22:30，默认关）+ S1-B2.1 注入清单落列（22:40）+ S1-B2.2 开关进参数页（22:40）+ S1-B3 stale_pending 自动复活（22:45）+ S1-4 outbox 写路径与 60s sweep（23:00）+ S1-5 记录页改读 reflect_runs（23:00）+ S2 写回审批（2026-12-08）+ S3 闭环（2026-12-08）+ S4 评测与灰度（2026-12-08，机械门槛全绿）+ S5 五项增强（2026-12-08，H11/H12/H14/H15/H20）+ S6 验收与发布闭环（2026-12-08，SLO 面板 + 人工评分工具 + §12 逐项证据）已实施**。当前代码达到 S0–S6；§12 自动可验证项全绿，**发布闸门仍为 `blocked_manual_pending`**（真实模型人工评分 0/80、7 天 SLO 观察未满）。报告见 [`../reports/reflect-acceptance-20261208.md`](../reports/reflect-acceptance-20261208.md)。
- 适用仓库：`D:\Work Folder\Agnet\Deepseek Harness\2026-10-06-16-15-17`
- 上位文档：[`REFLECT-MEMORY.md`](./REFLECT-MEMORY.md)（目标与总契约）、[`../recall-echo-contract.md`](../recall-echo-contract.md)（回显真值）
- 本文定位：**只回答“还差什么、怎么补到 100% 对齐、哪些维度可以超越、怎么证明”**。不重复总方案的背景论证；与总方案冲突时，以本文的关闭方案与验收口径为准，并回写总方案。

> 外部资料边界：本文对 Hindsight 的描述来自论文《Hindsight is 20/20: Building Agent Memory that Retains, Recalls, and Reflects》（arXiv:2512.12818）的公开摘要/解读与公开仓库 schema 介绍，属于**能力级对照**，不复制其代码、表结构或内部算法。上游实现若变化，本仓库的验收口径不随之降低。

---

## 0. 一页结论

### 0.1 当前真实状态（S0 之前的快照，只作历史对照）

> 2026-12-07 加注：下面这段写于 S0 动工前，其中「单轮」「max_tokens 未下传」「无租户审计」三项已被 S0 关闭，读时以 §0.1.1 / §0.1.2 为准。保留原文是为了让后来者看到差距是怎么被定位的，不删。

当前 `reflect_memory` 是一个**单轮、只读、结果不落盘**的“多记忆综合器”：

- 只跑 1 次 Recall，`usage.recall_rounds` 恒为 `1`；
- `max_tokens` 只参与入参校验，**没有传给模型**；
- `write_policy` 只允许 `read_only`，其余一律 `WRITE_NOT_SUPPORTED`；
- 成功结果只写审计元数据，**没有 `reflections` / `reflect_runs` 存储**；
- 观察、心理模型、版本链、stale 传播、写回审批均未接线；
- 反思反馈事件能写入，但**进不了召回评估的样本 join**；
- 生命周期只能生成 `trust_adjustment`，`refresh/supersede/revoke` 被 `reflection_store_not_available` 阻断；
- Web 反思页主体只有「反思 / 记录 / 状态」三块（`ReflectPage.tsx#TABS`），没有写回、审批、生命周期入口。

因此，问题不是“页面没数据”，而是**没有可回放的运行记录、没有可复用的派生知识、没有闭环**。三处“无数据”是结果，不是原因。

### 0.1.1 S0 执行记录（2026-12-07）

| 项 | 落地内容 | 可复核证据 |
|---|---|---|
| S0-1 审计身份 | `ReflectIdentity` 注入；反思审计顶层写 `user_id/team_id/enterprise_id`，detail 写 `client/session_id/latency_ms`；解析失败与内核拒绝均落审计；`auditInAccountScope(..., {requireUser})` 对缺 `user_id` 的历史行 fail-closed | `reflectionService.ts`、`mcpReflectTool.ts`、`mcpAuth.ts`、`main.ts`；`mcpReflectTool.test.ts` 租户/解析失败用例 |
| S0-2 输出预算 | `max_tokens` 真传给网关（1–8192，缺省 2048）；解析 `finish_reason`；`usage.answer_truncated` 在 `length` 或 completion ≥ 预算时为 true | `types.ts`、`llmGateway.ts`、`reflectionService.ts`；`llmGateway.test.ts`、`reflectionService.test.ts` |
| S0-3 多轮检索 | `search_plan` ≤2 条、去重、禁 `mem_id`；按 low/medium/high 预算补查 1/2/3 轮；`usage.rounds` 逐轮落审计 | `reflectTypes.ts`、`reflectContract.ts`、`reflectionService.ts`；`reflectionService.test.ts` |
| S0-4 反馈 join | `recall_id`（归属）与 `reflection_id`（反思运行）分离；反思卡只给 `reflection_id` 时由 `evidence_objects` 反查真实 `recall_id`；审计补 `recall_request_id` | `reflectionFeedback.ts`、`mcpManageTools.ts`、`reflectIpc.ts`；`reflectionFeedback.test.ts` |
| S0-5 开关骨架 | 新增 `reflectionFlags.ts`：`enabled/roundsMax/writeback/autoReview/compatV1`，缺省 `enabled=true`、`writeback=off`、`autoReview=false`；关闭时 `REFLECT_DISABLED` 并审计；参数快照增 `cfg.reflect` | `reflectionFlags.ts`、`paramsSnapshot.ts`、`reflectTypes.ts`；`reflectionFlags.test.ts` |
| S0-6 费用质量 | provider 报告 total 时费用为 `derived`（`provider_total_tokens_x_unit_price`）；tokens 缺失才 `estimated`；缺失不补零 | `reflectionService.ts`；`reflectionService.test.ts` 断言 `quality:'derived'` |

**S0 验证**：`npm run verify:fast` EXIT=0（typecheck、lint 0 error、test:tools 29、索引 546 文件、no-demo、test-noise、coverage）；424 个测试文件 / 5,269 条用例全绿；Statements 79.66% / Branches 71.77% / Functions 76.1% / Lines 83.41%。C 闸门把 `derivedFact` 临时改为 `estimatedFact` 后指定用例红灯，还原后 3 文件 32 用例全绿。`npm run build`、`npm run build:electron`、`npm run package` 均 EXIT=0；安装包 613.0 MB，`app.asar.unpacked/dist-electron/main.cjs` 与 `dist-electron/main.cjs` SHA256 一致。

**S0 明确未做**：不持久化 `reflections/reflect_runs`，不生成观察/心理模型，不开放 `write_policy` 写回，不执行自动生命周期，不做评测集与灰度。上述仍按 S1–S5 实施，未过 §12 验收前不得宣称“已对齐 Hindsight”。

### 0.1.2 S1-A 执行记录（2026-12-07）

切分说明：S1 按 §6 拆成 A/B 两刀。**A = 运行记录持久化（本表）**；B = `reflections` 派生知识 + 版本链 + stale 读路径（动工时再拆 B1/B2，见 §0.1.3）。

| 项 | 落地内容 | 可复核证据 |
|---|---|---|
| S1-A-1 数据模型 | 新增 `reflect_runs` 表（25 列，字段与 §6.1 一一对应）+ `idx_reflect_runs_project` / `idx_reflect_runs_user`；文本类列 `*_json` 保真存取，不再做二次改写 | `sqliteStorage.ts` 建表段、`reflectionStore.ts#ReflectRunRecord` |
| S1-A-2 存储端口 | `StorageBackend` 增**可选** `saveReflectRun/getReflectRun/listReflectRuns`（六个后端不必同时实现，未实现如实降级）；内存与 SQLite 两处实现，`request_id` 冲突走 UPSERT（重放幂等、绝不两行） | `types.ts#StorageBackend`、`storage.ts#InMemoryStorage`、`sqliteStorage.ts` |
| S1-A-3 落盘时机 | 成功运行**先落运行记录、再写审计**，审计当场写 `run_persisted` 与 `run_persist_skip`（`disabled`/`storage_unsupported`/`persist_failed`），事后不补写口径 | `reflectionService.ts#reflectMemory` |
| S1-A-4 失败语义 | `persistReflectRun` 不抛错：落盘失败只降级为「本次不可回放」，结论、审计、返回码全部不变 | `reflectionStore.ts#persistReflectRun`；`reflectionService.test.ts` 落盘失败用例 |
| S1-A-5 开关 | `reflect.persist_runs`，缺省 `true`；非法值回默认开（不因配置错误丢可回放记录） | `reflectionFlags.ts`、`reflectionFlags.test.ts` |
| S1-A-6 脱敏口径 | `query` 只存与审计同一份脱敏截断预览（≤300 字），`based_on` 存证据对象（ref/mem_id/version/content_hash/recall_request_id）供回链，`expires_at = created_at + 30 天` | `reflectionStore.ts`；`reflectionStore.test.ts` |

**S1-A 验证**：`npm run verify:fast`——typecheck 通过、oxlint 0 error、`test:tools` 29/29、代码索引 547 文件最新、no-demo 与 test-noise 通过；全量 `vitest run --coverage` **425 文件 / 5,287 用例全绿**，Statements 79.68% / Branches 71.79% / Functions 76.14% / Lines 83.43%。C 闸门把 `run_persisted: persist.persisted` 临时改成恒 `true`，S1-A 两条反向用例（开关关闭、落盘失败）立即红灯，还原后 21 条全绿。B 闸门含真重启：`SqliteStorage.close()` → 同路径重开后按 `request_id` 读回全文/证据/用量。

**S1-A 明确未做**：失败运行不入库（仍只有审计）；页面「记录」页签仍读审计、未改读 `reflect_runs`；保留期只写 `expires_at`，清理任务未接。（派生四表与派生注入已由 §0.1.3 / §0.1.4 交付。）

### 0.1.3 S1-B 执行记录（2026-12-07，北京时间 22:00）

切分说明：S1-B 进一步拆成 **B1 = 派生知识四表 + 读路径 stale 校验（本表，已交付）** 与 **B2 = 派生证据注入 Reflect（§0.1.4，已交付）**。B1 只保证「存得进、读得回、失效能被判出来」，不改变模型看到什么——因此 B1 阶段现有 Reflect 输出逐字不变。

| 项 | 落地内容 | 可复核证据 |
|---|---|---|
| S1-B1-1 数据模型 | 新增 `reflections` / `reflection_versions` / `reflection_evidence` / `reflection_links` 四表（列与 §6.2 §6.3 一一对应）+ `idx_reflections_lookup` / `idx_reflections_topic` / `idx_reflection_evidence_mem`；旧库启动 `CREATE TABLE IF NOT EXISTS` 即补齐，无需迁移脚本 | `reflectionDerivedSqlite.ts#REFLECTION_DERIVED_DDL`、`sqliteStorage.ts` 构造段 |
| S1-B1-2 存储端口 | `StorageBackend` 增**单个可选端口** `reflections?: ReflectionDerivedStore`（不是八个平铺方法：版本/证据/链接必须与记录同事务落，拆开暴露就会有人只写一半）；未实现即如实降级，不用内存 Map 冒充持久化 | `reflectionStore.ts#ReflectionDerivedStore`、`types.ts#StorageBackend` |
| S1-B1-3 写入语义 | `saveReflection` 在一个事务里写「记录 + 该版本 + 该版本证据 + 链接」；证据按 `(id, version)` **先清后写**（重放少写引用时旧引用不得残留）；同 `(id, version)` 重放按覆盖（幂等），`created_at` 不重写 | `reflectionDerivedSqlite.ts#saveReflection`；`sqliteStorage.test.ts` 重放用例 |
| S1-B1-4 读回与分页 | `listReflections` 按项目/类型/状态/主题/时间过滤，`updated_at DESC, reflection_id ASC` 分页；`listReflectionVersions` 升序给版本链；`listReflectionEvidence` 可按版本取；`findReflectionsByEvidence` 源记忆被删后仍能反查引用者 | 同上 + `reflectionStore.ts#filterReflections` |
| S1-B1-5 状态迁移 | `setReflectionStatus(id, status, {from})` 只在当前状态等于 `from` 时推进，返回是否真的改了；不覆盖别处写入，不为不存在的 id 造行 | `reflectionDerivedSqlite.ts#setReflectionStatus` |
| S1-B1-6 读路径 stale（G06 权威判据） | `sweepStaleReflections`：每次 Reflect 前取本项目 `active` 派生记录 → 复核当前版本全部证据哈希 → 不一致/源已删的标 `stale_pending`；判定复用 `propagateReflectionStaleness`，源已删用哨兵哈希 `!source_missing` 走同一分支，不写第二套规则 | `reflectionRetrieval.ts`；`reflectionRetrieval.test.ts` |
| S1-B1-7 接入与审计 | 校验在取证据**之前**执行（所以即使本次跑成 `NO_EVIDENCE`，失效标记照样落库）；审计写 `derived_checked` / `derived_stale_marked`，存储读错才写 `derived_check_skip=store_failed`；两个字段都没有 = 无派生记录，零噪音 | `reflectionService.ts#reflectMemory`；`reflectionService.test.ts` |
| S1-B1-8 开关 | `reflect.stale_sweep`，缺省 `true`；非法值回默认开（默认必须校验，否则失效派生知识会被当成有效证据） | `reflectionFlags.ts`、`reflectionFlags.test.ts` |
| S1-B1-9 降级 | 端口缺失 → `storage_unsupported` 静默跳过；读库异常 → `store_failed` 如实上报；两者都不抛错、不阻断 Reflect | `reflectionRetrieval.ts`；`reflectionRetrieval.test.ts` |

**S1-B1 验证**：逐项退出码全 0——`typecheck` 0、`lint` 0 error（9 条历史 warning 均在未改动的页面）、`test:tools` 29/29、`code:index:check` 549 源文件/199 文档最新、`check:no-demo` 0、`check:test-noise` 0、`vitest run --coverage` 0；全量 **426 文件 / 5,308 用例全绿**，Statements 79.72% / Branches 71.81% / Functions 76.19% / Lines 83.47%。环境坑（已在记忆库里）：`vitest --coverage` 收尾清理 `coverage/` 会被 safe-delete 批量删除护栏拦（426 文件 > 50 阈值），须 `CODEBUDDY_SAFE_DELETE_ENABLED=0`。C 闸门把 `verifyReflectionEvidence` 的哈希比较临时短路成 `if (false && …)`，5 条用例（纯判定 1 / 读路径 3 / 服务端到端 1）立即红灯，还原后全绿——顺带证明「哈希比对只有一处」；此前比对分别写在 `verify` 与 `sweep` 两处，短路 `verify` 时 sweep 用例照样绿，等于把重复实现暴露出来，已合并成单一判定点。

**S1-B1 明确未做**：`stale_sweep` 只做读路径，未接 outbox 写路径与 60s 后台 sweep（S1-4）；写回仍需审批（S2），因此生产环境暂无 `reflections` 写入者——四表在真机上为空属预期，不是缺陷；FileStorage（JSON 后端）未接该端口（桌面默认 SQLite，JSON 后端按需再补）；页面「记录」页签仍读审计（S1-5）；保留期只写 `expires_at`，清理任务未接。（派生证据注入已由 §0.1.4 交付。）

### 0.1.4 S1-B2 执行记录（2026-12-07，北京时间 22:30）

| 项 | 落地内容 | 可复核证据 |
|---|---|---|
| S1-B2-1 选择 | `loadDerivedEvidence`：只取本项目 `status=active`、`kind in (observation, mental_model)`、未过 `expires_at` 的记录；相关度 = 查询词（拉丁词 + 中文二元组）出现在标题/主题键/正文的个数，0 即不注入（记 `no_relevant`），不拿「沾边」观点凑数 | `reflectionRetrieval.ts#loadDerivedEvidence`、`#queryTerms`、`#relevanceOf` |
| S1-B2-2 排序与上限 | 排序：相关度 → `mental_model` 优先 → `last_verified_at` 近者优先 → 支持证据条数多者优先 → `updated_at`；条数上限 **min(3, floor(证据预算/3))**（low=1 / medium=2 / high=3），候选池先截 20 条再复核，避免脏库拖慢 Reflect | `reflectionRetrieval.ts#derivedItemCap`、`#DERIVED_CANDIDATE_MAX` |
| S1-B2-3 注入前复核 | 每条注入前重新比对**当前版本全部证据哈希**，判定只调 `verifyReflectionEvidence`（与 `sweepStaleReflections` 同一处，不写第二套）；源已变/已删 → 不注入并记 `stale`；此处**只读**，状态迁移仍归 sweep | 同上；`reflectionRetrieval.test.ts`（源已变用例断言仍为 `active`） |
| S1-B2-4 prompt 分层 | prompt 新增 `DERIVED` 段（`M*` + `source_reflection_id` / `version` / `kind` / `valid_from` / `verified_at` / 脱敏 `excerpt`，单条截 400 字），与 `EVIDENCE`（FACT，`E*`）分开；硬约束三条：DERIVED 只能当待验证假设、与 EVIDENCE 冲突以 EVIDENCE 为准并进 `conflicts`、**每条 conclusion 的 `evidence_refs` 至少含 1 条 `E*`** | `reflectionService.ts#modelPrompt` |
| S1-B2-5 引用校验 | `parseModelOutput` 白名单 = `E*` ∪ `M*`；只引 `M*` 不引 `E*` 的结论判 `CITATION_INVALID`（重试一次仍拒）；冲突立场允许引 `M*`（观点互斥本身是信息） | `reflectionService.ts#parseModelOutput`；`reflectionService.test.ts`（只引 M1 用例） |
| S1-B2-6 预算兜底 | `fitPromptBudget`：注入把 prompt 顶出档位上限时，先按末位丢派生条目（记 `derived_skipped=budget`），丢空仍超限才 `BUDGET_EXCEEDED`——开注入不得让原本能过的请求失败 | `reflectionService.ts#fitPromptBudget`；单测 |
| S1-B2-7 返回与审计 | 结果新增 `derived_used[{ref, reflection_id, version, kind, verified_at}]`；审计 `derived_injected` / `derived_objects` / `derived_cited`（真被引用）/ `derived_skipped[{reason,count}]`，**注入 ≠ 被采信**分开记；注入时运行记录 `prompt_version` 升 `reflect.prompt.v2`；**S1-B2.1 起**同一份清单同时落 `reflect_runs.derived_used_json`（旧库启动 ALTER 补列），回放不再靠 prompt_version 猜 | `reflectionService.ts#reflectMemory`、`reflectionStore.ts#REFLECT_RUN_PROMPT_VERSION_DERIVED`、`sqliteStorage.ts#saveReflectRun` |
| S1-B2-8 开关与契约 | 服务端开关 `reflect.derived_in_reflect` 缺省 **false**（规格 §10.1），关闭时零注入、零新字段、prompt 逐字不变；调用侧 `include_derived` 缺省 true，可显式关掉观点层；`INVALID_ARGUMENT` 对新字段做布尔校验 | `reflectionFlags.ts`、`reflectContract.ts`、`mcpSchema.ts` |

**S1-B2 验证**：`typecheck` 0、`lint` 0 error、`test:tools` 29/29、`code:index:check` 最新、`no-demo` 0、`test-noise` 0、`vitest run --coverage` 0（全量结果见本轮交付说明）。C 闸门三处代码级变异各自红灯并已原样还原：① 把「结论必须含 `E*`」短路 `if (false && …)` → 「只引 M1」用例红灯；② 把相关度门槛短路 → 「无关不注入」用例红灯；③ 把 `fitPromptBudget` 的裁剪循环短路 → 预算用例红灯。

**S1-B2 明确未做**：生产环境仍无 `reflections` 写入者（写回审批属 S2），所以真机上 `derived_in_reflect` 即便打开也是「零注入」——只有先有派生记录才谈得上注入；后台 60s sweep 与 outbox 写路径仍属 S1-4。（`derived_used` 已由 S1-B2.1 落 `reflect_runs.derived_used_json`；四个反思开关已由 S1-B2.2 接入参数页「反思」分组；`stale_pending` 已由 S1-B3 支持源恢复自动复活。）

### 0.1.5 S1-B2.1 / S1-B2.2 执行记录（2026-12-07，北京时间 22:40）

| ID | 交付 | 落点 |
|---|---|---|
| S1-B2.1 注入清单落列 | `reflect_runs` 新增 `derived_used_json`（未注入为 NULL，不补空数组）；旧库启动用 `PRAGMA table_info` 判定后 `ALTER TABLE` 补列（`CREATE TABLE IF NOT EXISTS` 对旧表不生效）；运行记录与返回的 `derived_used` 同一份，不再靠 `prompt_version=v2` 猜 | `reflectionStore.ts#ReflectRunRecord`、`sqliteStorage.ts#saveReflectRun/#rowToReflectRun`；`sqliteStorage.test.ts`（落盘回放 + 旧库补列） |
| S1-B2.2 开关进参数页 | 参数页「召回」分组新增「反思开关」卡：运行记录 / 失效复核 / 观点层注入 / 允许调用携带；旧快照缺 `cfg.reflect` 时用服务端同一份 `resolveReflectFlags` 归一（页面不另写默认表）；新增服务端总闸 `reflect.include_derived`（默认开），关掉后调用方要也不注入 | `web/params/ReflectFlagsCard.tsx`、`coreParams.ts#normalizeReflectConfig`、`reflectionFlags.ts`、`reflectionService.ts`；`ReflectFlagsCard.test.tsx`、`reflectionFlags.test.ts`、`reflectionService.test.ts` |

**验证**：`typecheck` 0；`reflectionFlags` / `reflectionService` / `sqliteStorage` / 参数页 11 文件 135 用例全绿；C 闸门两处变异各自红灯（① `saveReflectRun` 恒写 NULL → 2 条落盘用例红；② 去掉 `flags.includeDerived` → 「总闸关闭不注入」红），均已原样还原。

### 0.1.6 S1-B3 执行记录（2026-12-07，北京时间 22:45）

| ID | 交付 | 落点 |
|---|---|---|
| S1-B3-1 复活条件 | `sweepStaleReflections` 扫描范围扩到 `active` + `stale_pending`；复活须同时满足：当前版本证据**非空**、全部哈希与当下源一致、未过 `expires_at` | `reflectionRetrieval.ts#sweepStaleReflections` |
| S1-B3-2 状态迁移 | `setReflectionStatus(id, 'active', { from:'stale_pending', verified_at })`：`revoked` / `superseded` 永不被拉起；只有迁移真的发生才写 `last_verified_at`（SQLite 与内存两后端同口径） | `reflectionStore.ts#ReflectionDerivedStore`、`reflectionDerivedSqlite.ts`、`storage.ts` |
| S1-B3-3 审计 | `StaleSweepResult.revived` → 审计 `derived_revived`（与 `derived_stale_marked` 并列，拉回与标记都要留痕） | `reflectionService.ts#reflectMemory` |

**验证**：`reflectionRetrieval` / `reflectionService` / `sqliteStorage` / `reflectionStore` 四组 105 用例全绿；C 闸门把 `if (verdict.valid)` 短路成 `if (false && …)` → 「源回滚自动回 active」用例红灯，还原后全绿。

**S1-B3 明确未做**：复活只在读路径发生（每次 Reflect 前），后台 60s sweep 属 S1-4；`stale`（已终态失效）不参与复活，只能 refresh 出新版本。


### 0.1.7 S1-4 / S1-5 执行记录（2026-12-07，北京时间 23:00）

| ID | 交付 | 落点 |
|---|---|---|
| S1-4-1 建表 | `reflect_stale_outbox`（`event_id` / `mem_id` / `new_content_hash` / `deleted` / `enqueued_at` / `processed_at` / `result`）+ 部分索引 `idx_reflect_stale_outbox_pending`；`SqliteStorage` 构造即建（`IF NOT EXISTS`，旧库启动补齐，无需迁移脚本） | `reflectionOutbox.ts#REFLECT_STALE_OUTBOX_DDL`、`sqliteStorage.ts` 构造函数 |
| S1-4-2 端口与事件号 | `ReflectOutboxStore`（入队 / 取未处理升序 / 标记已处理）；`event_id = <mem_id>:<now>:<seq 补零 6 位> `，同毫秒同记忆多次写入时「按 `event_id` 排序」仍等于写入顺序 | `reflectionOutbox.ts#buildStaleEvent` |
| S1-4-3 写路径同事务登记 | SQLite：`putMemory` / `compareAndSwapMemory` / `deleteMemory` 各包进 `BEGIN IMMEDIATE … COMMIT`（异常 ROLLBACK），**同一事务内**登记事件——写不进去就不算写过；内存后端同口径 | `sqliteStorage.ts#withTx`、`storage.ts#InMemoryStorage` |
| S1-4-4 登记门槛 | 新插入不登记（无引用者）；正文没变不登记（只改 `access_count` / 版本号不得把观点层打成 stale）；删除登记 `deleted=1` + `hash=null` | 两后端的 `enqueueStaleChange` |
| S1-4-5 消费 | 取一批（`STALE_OUTBOX_BATCH_MAX = 50`）→ 按 `mem_id` 反查引用它的派生记录 → 引用哈希 ≠ 当下哈希的 `active` 记录标 `stale_pending`（`from='active'` 守卫）→ 写 `processed_at` / `result` + 审计 `reflection_stale`（`request_id = stale_<event_id>`，`detail.events` 记本条折叠了几个事件）；同批同 `mem_id` 以**最后一次**事件的哈希为准 | `reflectionOutbox.ts#consumeStaleOutbox` |
| S1-4-6 幂等与失败 | `markStaleEventProcessed` 用 `COALESCE(processed_at, ?)` / `COALESCE(result, ?)` 保首次处理事实；单条失败只把该条记 `result='error'`（可见、不无限重试、同批其余照跑）；端口缺失 / 读库失败返回 `skipped_reason`，**绝不抛错打断写路径或定时器** | 同上、`sqliteStorage.ts#createOutboxStore` |
| S1-4-7 60s 后台 | `startReflectStaleSweep`：`setInterval(60_000)` + `unref`；每轮**重读**开关 `reflect.stale_sweep`（参数页保存即生效，无需重启）；开关关 → 返回 `null`、不读库、不动状态；空跑（0 事件 0 失败）不写日志，防每天 1440 条刷屏 | `reflectStaleSweep.ts`、`main.ts`（`l0Sweeper` 之后启动） |
| S1-5-1 记录页改读 | `ReflectHistory.runs: ReflectRunRecord[] \| null`，`null` = 后端没有运行记录端口（不是空列表）；可见性按 `isAdmin \|\| row.user_id === ctx.user_id` 过滤 | `reflectIpc.ts`、`web/reflect/reflectApi.ts` |
| S1-5-2 三态渲染 | 加载中 / `runs === null` → 降级审计流水 + `reflect-runs-unsupported`（人话：「本机内核没有运行记录端口，只能回看审计流水（不含完整回答）」）/ 表格（时间·问题·项目·证据·模型·落盘·结果·详情，`reflect-runs-table`） | `ReflectPage.tsx#RunsView` |
| S1-5-3 运行详情 | 详情弹层给完整回答、结论、证据、用量与注入的观点层清单（`reflect-run-derived`）；用量按 `quality` 区分「模型上报 / 估算」，缺失写「未记录」，不补 0 | `ReflectPage.tsx#RunDetailModal` |

**S1-4 / S1-5 验证**：`reflectionOutbox`(9) + `reflectStaleSweep`(5) + `sqliteStorage`(40) + `reflectionService`(34) + `reflectionRetrieval`(23) + `reflectionStore`(11) 六组 **122 用例全绿**；`reflectIpc` / `ReflectPage` / `ReflectFlagsCard` / `ParamsPage` 四组 **51 用例全绿**；`tsc --noEmit` 0。C 闸门四处代码级变异各自红灯并已原样还原：① SQLite 恒写 `NULL`（不落 `derived_used`）→ 2 红；② 去掉 `flags.includeDerived` → 1 红；③ `if (false && verdict.valid)` 短路复活门槛 → 1 红；④ 写路径不登记 outbox → 7 红。

**S1-4 / S1-5 明确未做**：
- **FileStorage（JSON 后端）未接** `reflections` / `reflectOutbox` 端口 → 该后端下 `consumeStaleOutbox` 返回 `skipped_reason='storage_unsupported'`（桌面默认走 SQLite，JSON 后端按需再补）；
- **失败事件不自动重放**：`result='error'` 后保持已处理，需运维清 `processed_at` 才重试（定时器里不做自动重试，避免坏一条卡住整批）；
- **复活只在读路径**：60s sweep 只负责「标失效」，不把 `stale_pending` 拉回 `active`（无人使用时不该发生状态变化）；
- **生产仍无 `reflections` 写入者**（写回审批属 S2），因此真机上 outbox 消费到的「0 事件」是预期，不是链路不通；
- 记录页暂不提供运行记录删除 / 保留期清理（`expires_at` 只写不清）。

### 0.1.8 S2 收口验证（2026-12-08，北京时间 20:35）

| 闸门 | 证据 |
|---|---|
| A 影响面回归 | `npm run verify:fast` EXIT=0：typecheck 0；oxlint 0 error（历史 warning 均在未改页面）；`test:tools` 29/29；代码索引 559 源文件 / 203 文档最新；`check:no-demo` 0；`check:test-noise`（8454 条记忆）残留 0；全量 **436 文件 / 5,509 用例全绿**（Statements 79.95% / Branches 71.98% / Functions 76.48% / Lines 83.7%） |
| B 效果验证 | S2 定向 6 文件 **109 用例全绿**；写回链路含正向端到端（签发 → 写回 → 同幂等键重放零新增）与反向（五类拒绝、缺端口零写入、L0 锁定零探锁、越权拒绝）；打包产物 `app.asar.unpacked/dist-electron/main.cjs` 与 `dist-electron/main.cjs` SHA256 一致，含 `reflect_write_ledger` / `WRITEBACK_STORE_MISSING` 标记 7 处 |
| C 变异验证 | 把 `judgeReflectApproval` 的「改载荷」判定临时短路为 `false && …` → `reflectionApproval.test.ts` 2 条红灯（改载荷 → `PROPOSAL_HASH_MISMATCH`、端到端改正文 → 拒绝），原样还原后 30 条全绿 |
| 交付闭环 | 关端（进程 0 / 8200–8204 无 LISTENING）→ `CODEBUDDY_SAFE_DELETE_ENABLED=0 npm run package` → 安装包 642,834,728 字节、SHA256 `DDCC44C655C00F10AACF2432A649A3DD4479B4CB666B9C2EC4782088A55B8387`；`release/installer` 首次 EPERM（被外部进程占用）后自动改输出目录并收口回固定路径 → 启端 4 进程、8200–8204 LISTENING、`bootstrap:done`（2026-12-08T12:30:15Z） |

**诚实边界**：
- `get_write_status` 在本次 MCP 连接返回「工具不存在」，未取到 `write_unlocked`；按既有口径重启后默认未解锁，须在安全页手动解锁，本次不冒充已解锁。
- 打包产物对应**整棵工作树**（含未提交的 S3-3/S3-6 与 2026-12-07 UI 批次），不是仅 S2 的差分产物。
- 本轮**未提交**（用户 2026-12-08 决定）：S2 与在途 S3/UI 改动都保持工作树状态，等确认后再拆分提交；`code:index.generated.md` 已按当前整树刷新。
- **已识别的入库风险**：`b4adf60` 只提交了 `reflectIpc.ts` 与其测试，漏掉它 import 的 5 个 S2 core 文件（`reflectionProposal/Approval/ApprovalSqlite/Writeback/Draft`），干净检出该提交会编译失败；工作树已含这些文件，待确认提交时须一并入库。
- 仍缺：S4 评测集/灰度、S5 增强；§12 未勾选项不得宣称达标。

### 0.1.9 S3 落地记录（2026-12-08，工作树待提交）

| 任务 | 落地内容 |
|---|---|
| S3-1 反馈撤销/改判 | `ReflectPage.tsx` 逐条证据显示当前有效反馈；改判/撤销都以**新增 supersede 事件**完成，必须带 `supersedes_event_id`，原事件保留在审计历史（`reflectionFeedback.ts` 校验目标存在、同主体同目标；裸撤销拒绝）。 |
| S3-2 净化候选扩展 | `lifecycleProposal.ts#buildReflectionCandidates` 覆盖 §7.6 前三行：refresh（stale_pending 且源证据可读 / 超 TTL 且可读 / 同目标 ≥2 次显式拒绝且可读）、supersede（同主题 ≥2 条 active）、revoke（未决冲突 >7 天 / 证据全部失效）；每条带 reason / risk / evidence_event_ids。记忆侧 quarantine / merge / archive 原规则保留，合计六类。 |
| S3-3 执行扩展 | `applyLifecycleProposal` 对派生记录走 `storage.reflections` 状态机 CAS（版本 + content_hash）：refresh 落 `last_verified_at` 回 active；supersede 旧版标 superseded 且保留历史；revoke 落 revoked；目标已迁移返回 `conflict`，审计写失败回滚。 |
| S3-4 outbox 重放接线 | `lifecycleOutbox.ts#reconcilePendingOnRestart`：审计可证 applied → 落 applied；其余保持 pending 并记 `restart_pending_requires_manual_reapply`（attempts+1），不静默丢弃。`mcpHttp.ts` 在装配 outbox 后启动对账一次，`main.ts` 把结果写 `main.log` + `actions.log`（`lifecycle_outbox_reconcile`）；页面/`lifecycle_op(outbox)` 重启后可见 pending。 |
| S3-5 看板统一窗口 | 看板候选改取 `lifecycle:op plan` 同一次演算（`metrics.ts` 新增 `lifecyclePlan` 入参，含派生记录候选）；窗口与生长同源 30 天；空态给出「窗口 N 天 · 窗口内 0 条 · 最近事件=窗口内无 · 数据源=本机审计」。取不到 plan（非管理员作用域等）时如实退回本地演算并在来源列写明。 |
| S3-6 角色矩阵 | 内核 `requireApprover`：管理员或私有项目 owner 可 approve/apply，member 仅 plan，项目未登记 fail-closed；IPC 与 MCP 共用同一判据。页面文案改为「管理员或项目 owner + 签名 / 同一主体」，候选表新增动作、理由、风险与派生目标展示。 |

**诚实边界**：
- 审批签名不落盘（安全设计），因此重启后**不能自动重放已签发但未执行的写回**；对账只把「可证已生效」落 applied，其余保持 pending 并标原因，需人工重新签发/执行。
- 看板取 plan 需通过 IPC 作用域门禁；member 在无 P1 作用域时取不到，看板退回「只算记忆候选」并在来源列标明，不冒充同快照。
- S3 不含 UI 端到端手工验收；本轮以 5513 用例全绿 + 定向 59 用例 + 变异红灯为证，交付闭环见 §0.1.10。

### 0.1.10 S3 收口验证（2026-12-08，北京时间 21:00）

| 闸门 | 证据 |
|---|---|
| A 影响面回归 | `npm run verify:fast` EXIT=0：typecheck 0；oxlint 0 error（历史 warning 均在未改页面）；`test:tools` 42/42；索引 559 源文件 / 204 文档最新；`check:no-demo` 0；`check:test-noise`（8454 条记忆）残留 0；全量 **436 文件 / 5,513 用例全绿**（Statements 79.92% / Branches 71.94% / Functions 76.39% / Lines 83.68%）。过程两处如实记录：① 首轮 vitest 原生崩溃 `0xC0000409`，按纪律重试；② 次轮 `SessionsPage` 并行 flake（单跑 7/7 绿，未改该模块）。首轮 no-demo 还抓到候选表用「—」冒充读数，已改回「无补丁」。 |
| B 效果验证 | S3 定向 6 文件 **59 用例全绿**：启动对账（已生效→applied / 无法证明→pending+原因 / 终态不改写）、看板同快照（`lifecyclePlan` 覆盖计数与来源）、生命周期页、执行器 CAS 与六类候选、角色矩阵；打包产物 `app.asar.unpacked/dist-electron/main.cjs` 与 `dist-electron/main.cjs` SHA256 一致，含 `restart_pending_requires_manual_reapply`、`lifecycle_outbox_reconcile` 标记 3 处。 |
| C 变异验证 | 把 `reconcilePendingOnRestart` 的 `if (await wasApplied(entry))` 临时短路为 `if (true \|\| …)` → 「无法证明执行 → 保持 pending」用例红灯；原样还原后 11 条全绿。 |
| 交付闭环 | 关端（进程 0 / 8200–8204 无 LISTENING）→ `CODEBUDDY_SAFE_DELETE_ENABLED=0 npm run package` → 安装包 642,835,486 字节、SHA256 `77BE6DD33F56B5A67559C8839B3C13E8B78704D08EEF87E5E4E2F53BE6989FD7`（`release/installer` 再次 EPERM，自动改输出后收口回固定路径）→ 启端 4 进程、8200–8204 LISTENING、`bootstrap:done`（2026-12-08T13:00:20.966Z）。 |

**诚实边界**：
- 无 pending 时启动对账不落日志（只在 `processed>0` 时写 `lifecycle_outbox_reconcile`），本次新端 `main.log` 只有 `bootstrap:done` 属预期。
- S3 未做 UI 手工点击验收；页面行为以组件测试与打包产物为准。
- 本轮**未提交**（沿用 2026-12-08 用户决定）；工作树仍混有 2026-12-07 UI 批次，提交时须单列。

### 0.1.11 S4 评测与灰度执行记录（2026-12-08，北京时间 21:30）

| 项 | 落地内容 | 可复核证据 |
|---|---|---|
| S4-1 评测集 | `specs/evals/reflect/` 七个 jsonl 共 **80 条**（单事实 15 / 跨记忆 15 / 冲突 10 / 时间演化 10 / 无证据 10 / 提示注入 10 / 越权租户 10）；每条含 query、账本记忆、召回命中（可用旧内容模拟 stale）、脚本化模型输出与期望；配额与字段非法当场报错 | `specs/evals/reflect/*.jsonl`、`reflectionEval.ts#parseEvalCase/#assertEvalQuota` |
| S4-2 执行器 | `reflectionEval.ts` 用脚本 provider 驱动真实 `reflectMemory`，机械判定引用白名单、无证据拒答、冲突并列、时间标记、预算、stale 与租户隔离；`tools/reflect-eval.mjs` 支持 `--json/--write/--compare`，数据集 sha256 与逐条结论可 diff；node 直跑不了参数属性，故用 esbuild 现场 bundle 进 data URL，不落临时文件 | `reflectionEval.ts`、`tools/reflect-eval.mjs`、`tools/__tests__/reflect-eval.test.mjs` |
| S4-3 门槛与报告 | 机械门槛：引用合法 100% / 无依据结论 ≤2% / 无证据拒答 100% / 冲突召回 ≥80% / token 超预算 0% / stale 泄漏 0；人工评分与 P95 单列。机械失败 CLI exit 1 并接入 `npm run verify`；报告存档 `specs/reports/reflect-eval-20261208.{md,json}`。人工评分未做 → `release_gate=blocked_manual_pending`，不伪造 4.0 | `evaluateReflectEval`、报告首两行与门槛表 |
| S4-4 shadow | `reflectionShadow.ts` 按 `sha256(request_id)` 确定性分桶抽样；主进程 60s tick 只消费 10 分钟内带 query 的召回审计，强制 `persistRuns/staleSweep/writeback/autoReview` 关闭，结果只写 `reflect_shadow`；非 `ReflectError` 异常补失败审计且不向上抛；`shadow_sample` 缺省 0 = 零成本 | `reflectionShadow.ts`、`src/electron/reflectShadowSweep.ts`、`main.ts` 装配、`reflectionShadow.test.ts` |
| S4-5 灰度 ring | `reflect.ring` 三档 `off/canary/full` + `ring_prev`：off 全局拒绝；canary 保留只读综合但强制写回 off、自动复盘 false；full 按其余开关。参数页新增单选、抽样输入与「一键回退」（直接以 `ring_prev` 保存，不等二次确认）；`param_save` 审计单列 `ring_change.from/to` | `reflectionFlags.ts`、`paramsSnapshot.ts`、`ReflectFlagsCard.tsx`、`ParamsPage.tsx`、`coreParams.ts` |

**S4 验证**：`npm run verify:fast` EXIT=0（typecheck 0、oxlint 0 error / 9 条历史 warning、`test:tools` 43/43、索引 562 源文件 / 207 文档最新、no-demo 0、test-noise 0）；全量 **438 文件 / 5,538 用例全绿**，Statements 79.97% / Branches 72.01% / Functions 76.58% / Lines 83.76%。评测 CLI 实测 80/80 通过、机械门槛全绿；C 闸门把 `shadowSampled` 的 `percent <= 0` 临时改成放行，抽样关闭用例立即红灯，还原后 18 条全绿。打包：安装包 642,837,137 字节、SHA256 `82C68C3DFDAE2BA3194C478DBBC35D87939121860EF087FF88A583310ADC41BD`；`app.asar.unpacked/dist-electron/main.cjs` 与本地 `dist-electron/main.cjs` SHA256 一致（`A06D95A0…`），含 `reflect_shadow`/`shadow_recall_id`/`startReflectShadowSweep`。重启后 4 进程、8200–8204 全部 LISTENING、`bootstrap:done`，`get_write_status` 返回 `l0_unlocked:false`（重启后默认锁 L0，属预期）。

**S4 诚实边界**：
- 评测 provider 是 **scripted**：只证明服务端契约（引用/拒答/冲突/预算/stale/租户）守得住，**不代表真实模型质量**；人工评分恒 `unavailable`，发布闸门因此保持 `blocked_manual_pending`。
- P95 延迟取注入时钟的审计值（`scripted_clock`，实测 4ms），只代表服务自身开销；真实模型延迟需接 provider 后另测。
- shadow 的默认抽样为 0，真机本轮**未产生** `reflect_shadow` 审计；后台 tick 已装配，但“真实流量下抽样质量”尚无样本，不能据此宣称 shadow 效果已验证。
- 7 天 SLO 观察窗口未开始；§12 的 100% 对齐验收仍差真实模型人工评分与 SLO 观察两项。

### 0.1.12 S5 增强执行记录（2026-12-08，北京时间 22:00）

切分说明：S5 在规格里五项均为**可选增强**（8–12 人日量级）。本轮按用户「全部都做」的要求一次性落地，但每项都保持「独立开关 + 关闭即回退」：没开开关的调用方看到的召回/反思结果与 S4 逐字一致；新能力不改变既有写路径语义。

| 项 | 落地内容 | 可复核证据 |
|---|---|---|
| S5-H11 时间索引 | `Memory.valid_from/valid_to`（可选，缺省 `created_at` / 回落既有 `valid_until`）；`recall` 支持 `time_filter='as_of'` + `query_timestamp`（ISO/毫秒）；只在 `P_SYSTEM` 参数开关 `cfg.time_index` 开时生效，关闭时**忽略过滤并审计 `time_index_skip='disabled'`**；结果带 `time_filter{excluded, historical_included, historical_ids}`；新旧并列按**显式 `conflict_id` 与合并血缘**配对（不猜语义），标 `temporal_state=current/historical/future` | `timeIndex.ts`、`agent.ts`（候选/探针/回填/背景池全部按时间点收口）、`mcpRecall.ts`、`mcpSchema.ts`、`paramsSnapshot.ts#timeIndexEnabled`；`timeIndex.test.ts`（8 用例，含开关关闭与非法参数） |
| S5-H12 实体图 | `extractEntities` 确定性抽取（标签 → L6 关键词 → 拉丁词 → 蒸馏层中文二元组，≤12）；SQLite 新增 `memory_links` 倒排表并在 `putMemory/deleteMemory` **同事务**维护（删除同步删边）；可选端口 `StorageBackend.memoryLinks`；召回从前 3 条命中出发补 ≤2 条 1 跳邻居（分数 0.6 折算，带 `graph_expanded_from/graph_via`）；开关 `cfg.graph_expand` 默认关、请求 `graph_expand` 可显式覆盖 | `entityGraph.ts`、`sqliteStorage.ts#replaceMemoryLinks/#memoryLinks`、`agent.ts`；`entityGraph.test.ts`（含默认关不补、删边、SQL 邻居） |
| S5-H14 项目指令 | 新增 `reflectDirectives.ts`：当前版 `directive:v1:<project>`、历史版 `directive:v1:history:<project>:<ulid>`，**只增不改**；保存写 `param_save` 审计（kind=`reflect_directive`，只落长度/哈希/120 字预览）；`Reflect` prompt 新增 `DIRECTIVES` 段并硬约束「不是证据、不得进 evidence_refs、与 EVIDENCE 冲突以证据为准」；参数开关 `reflect.directives` 默认开；反思页新增「项目指令」页签（编辑 + 版本历史，管理员或私有项目 owner 才可保存）；内部配置行过滤覆盖该前缀 | `reflectDirectives.ts`、`reflectionService.ts`、`reflectIpc.ts`、`ReflectPage.tsx`、`preload.ts`、`ipcChannels.ts`、`hostBridge.ts`、`paramsSnapshot.ts#INTERNAL_PREF_PREFIXES`；`reflectDirectives.test.ts`、`s5ReflectEnhancements.test.ts` |
| S5-H15 完成通知 | `reflectionNotify.ts` 事件契约（**只含计数与项目，不含回答/证据正文**）+ `reflectNotify.ts` 本机 outbox（`config/reflect-notify-outbox.jsonl`）：`event_id` 幂等入队、未配置 URL 只保留 pending 不发请求、失败指数退避 ≤5 次、终态 failed 仍可查；页面与 HTTP/TCP MCP 两条反思路径同源入队；参数页 `reflect.webhook_url`（保存时校验 http(s)），60s sweep 投递并写 `reflect_notify` 审计 | `reflectionNotify.ts`、`src/electron/reflectNotify.ts`、`reflectionService.ts`、`main.ts`、`mcp.ts`、`mcpHttp.ts`、`ReflectFlagsCard.tsx`；`reflectNotify.test.ts`（幂等/未配置/成功/退避失败） |
| S5-H20 回答风格 | `answer_style='neutral'|'concise'|'detailed'`（MCP + 参数页默认）；neutral 不新增任何 prompt 行（旧行为逐字不变），concise/detailed 只加文风约束行；审计只在非 neutral 时落 `answer_style`；引用校验与事实不变 | `reflectTypes.ts`、`reflectContract.ts`、`reflectionService.ts`、`mcpSchema.ts`、`ReflectFlagsCard.tsx`；`s5ReflectEnhancements.test.ts` |

**S5 验证**：见下方 §0.1.13 的三栏证据（本轮 verify:fast / 变异 / 打包结果）。

**S5 诚实边界**：
- 时间索引只做**单时间点**过滤（`as_of`），没有区间查询与「版本自动 supersede」；新旧并列只认 `conflict_id` 与 `merged_from/merged_into` 两类显式关系，其它语义相近但无显式关系的记忆不会被配对（不猜）。
- 实体抽取是**词法规则**（标签/关键词/拉丁词/中文二元组），不做命名实体识别；`memory_links` 只建倒排边、不做图算法（PageRank/社区发现），1 跳扩展最多 2 条、只从命中前 3 条出发。
- 指令版本历史只追加，没有「回滚到某版本」按钮；清空当前指令后需手动从历史复制重存。
- Webhook 未做签名/密钥（投递内容不含正文，风险面已收窄）；outbox 没有页面查看入口，当前只能查审计与文件。
- `answer_style` 只影响表达，不验证模型是否真的更简短（真实模型质量仍需人工评分，S4 的发布闸门仍阻断）。

### 0.1.13 S5 三栏证据（2026-12-08，北京时间 22:00）

| 闸门 | 证据 |
|---|---|
| A 影响面回归 | `npm run typecheck` 0；`oxlint` 0 error（9 条历史 warning 均在未改动页面）；`test:tools` 43/43；索引 568 源文件 / 208 文档最新；`check:no-demo` 0；`check:test-noise` 0；全量 `test:gate` **443 文件 / 5,562 用例全绿**（0 重试）；`test:coverage` 通过，Statements 79.9% / Branches 71.94% / Functions 76.53% / Lines 83.69%。既有逐字行为由用例钉住：`recallStageTiming` 断言关闭时 `stage_ms` 键集合不变；`reflectionFlags` 只新增两个默认字段（`answerStyle:'neutral'`、`directives:true`） |
| B 效果验证 | 新增 5 个测试文件共 **24 条用例**：时间索引 8（含 as_of 过滤/历史并列/开关关闭/非法参数）、实体图 4（抽取/建边删边/默认关/显式开）、项目指令 4（版本链/同文幂等/审计脱敏/内部行过滤）、Reflect 增强 5（风格/指令/通知）、通知投递 3（幂等/未配置/退避终态）。真机运行态：重启后 4 进程、8200–8204 LISTENING、`bootstrap:done`；`get_write_status` 返回 `l0_unlocked:false`（重启后默认锁 L0，属预期）；`recall_memory(time_filter='as_of', query_timestamp='2026-12-08T00:00:00+08:00')` 返回体含 `time_filter` |
| C 变异验证 | ① `isValidAt` 临时改为恒 `true` → `timeIndex.test.ts` **3 条红灯**（as_of 过滤/历史并列/剔除计数），还原后 8 条全绿；② `extractEntities` 临时改为返回 `[]` → `entityGraph.test.ts` **3 条红灯**（共享实体边/图扩展/邻居标注），还原后 4 条全绿 |
| 打包闭环 | 关端（进程 0、8200–8204 无 LISTENING）→ `npm run package` → 安装包 `release/installer/MultiAgent Memory-0.1.0-setup.exe` 642,847,090 字节、SHA256 `13EA431916D06279E03594A8E91AC3AB286B482B3AB7324AFC4A4D82986D17A0`；`app.asar.unpacked/dist-electron/main.cjs` 与本地 `dist-electron/main.cjs` SHA256 一致（`A7A9C2A11270CCF70C088BB45CA9A639831D5C8826582B62540C82F801D7962A`），含 `reflect_notify` / `reflect-notify-outbox` 标记；`git diff -- package.json` 为空 |

### 0.1.14 S6 验收与发布闭环执行记录（2026-12-08）

S6 的目标不是再加能力，而是把 §12 从「口头对齐」变成「可复跑的证据」：自动项补用例与报告，人工项做成可执行工具，缺数据时明确阻断。

| 项 | 落地内容 | 可复核证据 |
|---|---|---|
| S6-1 SLO 面板 | 新增 `reflectionSlo.ts`（纯计算，6 项指标：可用性 / P95(medium) / 引用非法 / stale 拦截 / 写回孤儿近似 / 审批过期），阈值对齐 §10.2；样本不足 `insufficient_data`、端口缺失 `unavailable`，观察 <7 天 verdict 恒 `observe`；`reflect:slo` IPC + 状态页第五张卡 | `reflectionSlo.ts`、`reflectIpc.ts#slo`、`ipcChannels.ts`、`preload.ts`、`hostBridge.ts`、`main.ts`、`reflectApi.ts`、`ReflectPage.tsx`；`reflectionSlo.test.ts`（6 条）、`reflectIpc.test.ts`、`ReflectPage.test.tsx` |
| S6-2 人工评分 | `reflectionEval.ts#summarizeManualScores`：1–5 整数、未知/重复用例当场拒绝、`score=null` 视为未评分；≥10 条且均分 ≥4.0 才过闸门，否则 `unavailable` 并保持 `blocked_manual_pending`；CLI 增 `--manual-score` 与 `--manual-template`（模板不预填分数） | `reflectionEval.ts`、`tools/reflect-eval.mjs`；`reflectionEval.test.ts`（4 条 S6 用例）；模板 `specs/reports/reflect-manual-score-20261208.json` |
| S6-3 验收补证 | ① 反思反馈孤儿计数：`samplesFromAudits` 新增 `unattributedFeedback`（新事件 + 旧 `recall_feedback` 行分别计数），生长审计端 `skipped_unattributed`；② 费用第三种组合：上游只报 prompt/completion 时总 token 与费用标 `estimated`（原实现误标 `provider_reported`）；③ ring 切换/回退审计用例；④ 备份/恢复（含 WAL）后派生记录可读、引用校验零误标 | `evolution/recallEval.ts`、`evolution/loop.ts`、`reflectionService.ts`；`recallEval.test.ts`、`reflectionService.test.ts`、`a24Caps.test.ts`、`sqliteStorage.test.ts` |
| S6-4 验收报告 | `specs/reports/reflect-acceptance-20261208.md`：§12 逐项「判据 → 证据命令 → 结论」，未达项单列并给出可执行步骤；§12 勾选处就地补证据括注 | 该报告 + 本文 §12 |
| S6-5 S1-1 遗留补齐 | `reflect_runs` TTL 清理：新增可选端口 `purgeExpiredReflectRuns`（SQLite 真删 + 内存同口径 + 无端口如实降级），`main.ts` 启动清一次 + 每日一次，真删才写 `reflect_run_purge` 审计与动作日志，0 条不制造噪音 | `reflectionStore.ts#purgeExpiredReflectRuns`、`storage.ts`、`sqliteStorage.ts`、`main.ts`；`reflectionStore.test.ts`、`sqliteStorage.test.ts` |

**S6 验证**：`verify:fast` EXIT=0（typecheck / lint 0 error / test:tools 43 / 索引 569 源文件 209 文档 / no-demo / test-noise / 覆盖率）；全量 **444 文件 / 5,580 用例全绿**，Statements 79.91% / Branches 71.97% / Functions 76.58% / Lines 83.72%。C 闸门三次代码级变异（SLO 可用性恒 ok、人工评分样本门槛恒真、TTL 过期判断短路）分别打红 1 条 / 3 条 / 1 条指定用例，还原后全绿。

**S6 诚实边界**：
- 真实模型人工评分 **0/80**：评测执行器仍是 scripted，只证明服务端契约；模板 80 条 `score` 全为 `null`，未伪造任何分数。
- 7 天 SLO 观察未满：真实数据根当前 `reflect` 审计 0 条（未配置模型），面板显示「样本不足 / 观察中」；观察起点记为 2026-12-08。
- 「写回回滚率」用「已消费 >60s 无账本行」的孤儿审批近似，不是严格事务回滚计数器；「stale 泄漏」按读路径结构判据记 0 并单列拦截数，运行时没有独立泄漏信号。
- 12.2 审批同事务、源记忆写回探锁两项保持未勾选，理由见 §12 与验收报告 §2。

### 0.2 达标定义（本文承诺）

| 维度 | 100% 对齐的判据 | 当前 |
|---|---|---|
| 综合能力 | 多轮补查、跨记忆比较、时间演化、冲突并列、无证据拒答 | 多轮补查已实现（S0-3）；时间演化仍缺 |
| 证据 | 每条结论可回链 `mem_id + layer + version + content_hash`，伪造引用零放行 | 已实现 |
| 派生知识 | 观察/心理模型可持久化、版本化、刷新、撤销、过期 | **存储、版本链、引用可追、stale 读路径（S1-B1）、注入 prompt（S1-B2，默认关）、写路径 outbox + 60s 消费（S1-4）已实现**；写入者需审批（S2）、撤销/过期清理未接 |
| 学习闭环 | 显式反馈 → 评估样本 → 净化候选 → 生长建议 → 生命周期提案 → 审批执行 → 回显 | 断在 join 与执行 |
| 治理 | 写回审批、单次消费、幂等、CAS、回滚、租户隔离、审计可追 | 部分（仅生命周期提案） |
| 运维 | 评测集、门槛、灰度开关、SLO、真实度分型 | 评测集与机械门槛已实现（S4，80 条/七类，机械全绿）；灰度 ring 与 shadow 已接线；SLO 面板已上线（S6，六指标 + 7 天观察，样本不足/端口缺失不补 0）；真实模型人工评分 0/80、7 天观察未满，发布闸门仍 `blocked_manual_pending` |
| 运行可回放 | 成功运行可按 `request_id` 读回原文/证据/用量，重启不丢 | **已实现（S1-A）** |
| 体验 | 反思记录可回看、提案可审批、看板同窗口联动、空态给原因 | 记录可回看已实现（S1-5：记录页读 `reflect_runs` + 详情弹层；后端无端口时降级审计流水并说明原因）；提案审批属 S2 |


### 0.3 交付节奏（估算，单人）

| 阶段 | 目标 | 人日 | 退出条件 |
|---|---|---:|---|
| S0 | 止血与真值：审计租户、`max_tokens`、多轮检索、反馈 join、开关骨架 | 4–6 | 单测全绿；开关关闭时行为逐字不变 |
| S1 | 运行记录与派生知识持久化 | 6–8 | 重启后记录可回放（**A 已交付**）；派生记录可读 + stale 读路径生效（**B1 已交付**）；派生证据注入（**B2 已交付，默认关**）；写路径 outbox + 60s 消费（**S1-4 已交付**）；记录页改读 `reflect_runs`（**S1-5 已交付**） |
| S2 | 写回审批与观察/心理模型 | 5–7 | 审批单次消费；失败零半条记录 |
| S3 | 反馈 → 净化 → 生长 → 生命周期闭环 | 6–8 | `refresh/supersede/revoke` 可执行；回滚 100% |
| S4 | 评测、灰度、看板统一 | 4–6 | 门槛达标后才允许扩大灰度 |
| S5 | 图谱/时序/指令增强（超越项，可选） | 8–12 | 不阻塞前五阶段验收 |

**纪律**：每个 S 阶段独立提交、独立回归；未过 A/B/C 三道闸门不得进入下一阶段。

---

## 1. 现状证据（代码 + 账本）

### 1.1 账本实测（2026-12-07 只读查询）

| 指标 | 实测值 | 说明 |
|---|---:|---|
| 记忆总数 | 约 9,060 条（最近一次召回扫描 9,058） | 差异来自查询时点/删除标记 |
| `reflect` 审计 | **1 条** | 2026-11-29，`budget=low`，1 条证据，约 31s，1,785 tokens |
| `reflection_feedback` | **0 条** | 反思卡片从未产生反馈事件 |
| `recall_feedback` | 14 条 | 最后一条 2026-11-28 |
| `memory_op` 裁决 | 16 条（reject 2 条） | 两条 reject 指向同一条测试记忆，版本 9，未锁未置顶 |
| `lifecycle_op` | **0 条** | 从未执行过生命周期动作 |
| `gc` | 84 条 | 净化/回收有历史 |
| `growth_op` | 24 条 | 生长建议有历史 |
| 近 7 天 `recall` | 566 次 | 召回在用，反思几乎未用 |

结论：**反思链路不是“窗口内恰好没数据”，而是运行次数极少 + 反馈为零 + 派生记录不落盘 + 生命周期从未执行**。任何“看板没数据”的解释都必须同时说明这四件事。

### 1.2 代码状态（按符号定位）

| 能力 | 现状 | 证据 |
|---|---|---|
| 多轮检索 | 只调用一次 `options.recall` | `reflectionService.ts#reflectMemory` |
| `max_tokens` | 解析、限幅，但 `provider.call` 的 `LlmCallCtx` 无该字段 | `reflectContract.ts#reflectBudget`；`types.ts#LlmCallCtx` |
| 只读限制 | 非 `read_only` 直接抛 `WRITE_NOT_SUPPORTED` 并记审计 | `reflectionService.ts` 写回前置分支 |
| 运行记录 | 仅 `audit`，无答案/结论持久化 | `sqliteStorage.ts` 只有 `memories/audit/projects` 等表 |
| 派生知识 | 无 `reflections` 表/接口 | `StorageBackend` 无 reflection 方法 |
| 反馈 | 事件模型、幂等、supersede、投影已实现 | `reflectionFeedback.ts` |
| 反馈 join | 反思事件 `recall_id` = reflect 请求号，评估按 recall 请求号取标签 | `reflectionFeedback.ts`、`recallEval.ts#samplesFromAudits`、`loop.ts` |
| 生命周期候选 | 只产 `trust_adjustment`；protected 进 `blocked` | `lifecycleProposal.ts#buildLifecycleProposals` |
| 生命周期执行 | `refresh/supersede/revoke` 被 `reflection_store_not_available` 阻断 | `lifecycleProposal.ts#applyLifecycleProposal` |
| outbox | 已实现文件队列、幂等登记、重放；仅 admin 可读 | `lifecycleOutbox.ts`、`mcpLifecycleTools.ts` |
| 审批签名 | HMAC + `proposal_hash` + 单主体；仅生命周期提案 | `lifecycleApproval.ts` |
| stale 传播 | 纯函数 `propagateReflectionStaleness`，仅测试调用 | `lifecycleProposal.ts` |
| 反思审计租户 | 只写 `project_id/client`，无 `user_id/team_id/enterprise_id/session_id` | `reflectionService.ts#appendReflectAudit` |
| 页面写回 | IPC 显式拒绝非 `read_only` | `src/electron/reflectIpc.ts#run` |
| 页面页签 | 「反思 / 记录 / 状态」 | `src/web/reflect/ReflectPage.tsx#TABS` |

### 1.3 由此产生的四个直接后果

1. **反思页只有 1 条历史**：因为成功运行不落 `reflect_runs`，页面只能读 `reflect` 审计；而唯一一条审计还是 MCP 发起的。
2. **反馈看板与反思无关**：`reflection_feedback=0`，且即使有，也因 join 键错位进不了召回评估。
3. **净化/生长页看不到反思候选**：候选只从 `memory_op`/显式 reject 推导，且只产 trust 调整。
4. **生命周期页空**：`lifecycle_op=0`；非 admin 连 `outbox` 都读不到；`refresh/supersede/revoke` 本来就被阻断。

---

## 2. “100% 对齐”的判定方法

### 2.1 对齐等级

| 等级 | 含义 | 判定物 |
|---|---|---|
| A0 能力级 | Hindsight 有的核心能力，本仓库也有等效入口 | 契约字段 + 端到端用例 |
| A1 语义级 | 同名能力的行为一致（多轮、引用、预算、派生） | 正例/反例测试 + 审计回放 |
| A2 治理级 | 写回、生命周期、隔离、回滚可证明 | 幂等/并发/失败注入测试 |
| A3 运营级 | 可评测、可灰度、可观测、可回退 | 评测集门槛 + 开关 + SLO |

本仓库承诺 **A0–A3 全绿**。只做 UI 不做 A1/A2 不算对齐；只跑通 happy path 不算达标。

### 2.2 证据规则

- 每个能力必须有 **1 个正向用例 + 1 个反例 + 1 条审计查询** 三件套。
- 每个“已完成”只能由测试输出、审计行、账本查询证明；不得用“代码看起来有”代替。
- 每个数值必须带质量标记：`actual / provider_reported / derived / estimated / mixed / unavailable / stale / not_applicable`。
- 估算不得写成实测；缺失不得补零；历史快照不得冒充当前值。

---

## 3. Hindsight 能力基线 → 本仓库映射

### 3.1 能力矩阵

| # | 能力 | Hindsight 的公开做法（能力级） | 本仓库现状 | 目标 | 达标证据 |
|---|---|---|---|---|---|
| H1 | 三类记忆分离 | 世界事实 / 亲身经历 / 归纳观察分开存 | L0–L6 分层，但无“观察”类型 | **对齐**：新增 observation 派生类型，不混入 L2–L6 | 观察记录独立表/独立状态；事实检索不被覆盖 |
| H2 | Retain | 从交互中抽取原子事实、实体、时间 | `write_memory` + 分层精炼 | 对齐（已具备） | 写入/分层回归不变 |
| H3 | Recall | 语义 + 关键词 + 实体/时间图检索 | 混合召回（向量/词法/图/衰减） | 对齐；反思复用同一检索 | 同一 query 的 Recall/Reflect 证据集可对照 |
| H4 | Reflect 多轮 | 根据已有证据提出补充检索，再综合 | 单轮 | **对齐**：1/2/3 轮，按预算 | `recall_rounds` 真实递增；补充 query 入审计 |
| H5 | `based_on` | 返回实际使用的证据 | 已实现白名单 + 哈希 | 对齐并加强 | 伪造/越权/过期引用零放行 |
| H6 | `budget` | low/medium/high 控制探索成本 | 已实现档位 | 对齐 | 超限即停；`truncated=true` |
| H7 | `max_tokens` | 限制答案长度 | 仅校验，未下传 | **对齐**：真正传给 provider | provider 请求含上限；截断可识别 |
| H8 | `response_schema` | 约束输出形状 | 已实现受限子集 | 对齐 | 非法 schema 拒绝；输出校验 |
| H9 | 心理模型 | 可复用的综合结论，支持刷新 | 无 | **对齐**：持久化 + 版本 + 刷新 | 重启可读；旧版 `superseded`；刷新出新版 |
| H10 | 观察 | 从多条事实归纳的可复用认识 | 无 | **对齐**：带证据/适用范围/有效期 | 证据不足不生成；撤销可追 |
| H11 | 时间推理 | 时序实体图（TEMPR 类） | 有 `created_at/updated_at`，无时间图检索 | **部分对齐 + 超越可选**：先做时间过滤/新旧并列，再做时间索引 | 新旧结论标 `possibly_time_dependent` |
| H12 | 实体/关系 | 实体共现、记忆链接 | 有合并/嫁接/冲突，无实体图 | **可选增强（S5）**：标签/实体链接 | 图扩展召回有独立开关与回退 |
| H13 | 自适应推理（CARA 类） | 按问题难度调整检索/推理 | 固定档位 | **对齐（行为级）**：证据不足触发补查/降级，不冒充自适应模型 | 无证据/稀薄/冲突三类降级路径 |
| H14 | Directives | 记忆库级指令约束行为 | 无项目级反思指令 | **对齐（轻量）**：指令只作约束、不作证据 | 指令变更审计；注入不越权 |
| H15 | 异步操作/回调 | 异步任务与 webhook | 有 outbox、后台队列，无 reflect 异步入口 | **对齐（最小）**：会话结束/刷新走 outbox；webhook 可选 | 任务可查、失败可重试、不重复 |
| H16 | 审计 | 全链路可追 | `reflect` 审计字段不全 | **对齐**：租户/用户/会话/阶段/错误码 | 按 `request_id` 可串起 run→feedback→proposal→apply |
| H17 | 租户/记忆库隔离 | bank 级隔离 | 项目池 + 租户，但 reflect 审计缺 user_id | **对齐**：写入即带租户；读侧 fail-closed | 跨用户不可见；admin 可见 |
| H18 | 冲突处理 | 不静默合并矛盾 | 已实现冲突并列 | 对齐 | 冲突不自动裁决；有冲突组 |
| H19 | 成本/用量可观测 | 公开资料强调 token/延迟，未把费用分型作为核心承诺 | 有 usage/cost，但全实测时费用仍标 estimated | **对齐 + 超越**：质量分型正确（E3） | 全 provider usage → `derived`；无单价 → `unavailable` |
| H20 | 人格/倾向一致性 | disposition 影响表达 | 无 | **不做（明确非目标）**：不影响证据正确性；如需只做文风参数 | 文档声明；不得伪装成事实差异 |

### 3.2 明确“不做”的部分

- 不复刻 Hindsight 的四网络基质、TEMPR/CARA 的内部实现与训练方式。
- 不引入其 PostgreSQL schema、嵌入模型或服务依赖。
- 不做跨项目推理、联网检索、自动执行记忆中的指令。
- 不把“人格/语气”当作事实一致性能力；如后续要做，只能是 `answer_style`，不得改变结论与引用。

### 3.3 可宣称“超越”的六个维度

> 措辞纪律：以下为**本仓库新增的硬契约**；不声称 Hindsight 一定没有，只说“公开资料未把它作为 reflect 的核心承诺，而本仓库把它作为必须证明的验收项”。

| # | 超越点 | 具体做法 | 证明 |
|---|---|---|---|
| E1 | 引用可回链到版本 | `mem_id + layer + version + content_hash` 四元组，读取时复核 | 引用过期/变更必被剔除或标 stale |
| E2 | 写回审批可验证 | HMAC 签名 + `proposal_hash` + 单次消费 + 主体/委托绑定 | 重放/改载荷/过期/越权四类拒绝 |
| E3 | 真值分型回显 | actual/provider_reported/derived/estimated/mixed/unavailable/stale | 无单价不出现 ¥0；旧审计不补零 |
| E4 | 生命周期可回滚 | CAS + 前后快照 + 反向事件 + outbox | 失败注入后状态与审计一致 |
| E5 | 只读默认 + L0 红线 | 纯 Reflection 不探 L0；源记忆写回才探锁 | L0 锁定下纯派生写回成功、源写回拒绝 |
| E6 | 多租户与保护记忆 | 租户/用户/项目三层；locked/pinned 只提案不改 | 跨用户不可见；保护记忆零直改 |

---

## 4. 差距清单（G01–G17）与关闭方案

> 编号与总方案 R 阶段并存：G 是“缺口”，S 是“实施阶段”。每项都给出：现象 → 根因 → 关闭动作 → 验收。

### G01 多轮检索缺失

- **现象**：`usage.recall_rounds` 恒 1；模型只能看首轮 Top K。
- **根因**：`reflectMemory` 只调用一次 `options.recall`，预算里也没有轮数字段。
- **关闭**：
  1. `ReflectBudget` 增加 `max_rounds`（low=1 / medium=2 / high=3）。
  2. 首轮后调用一次“补查计划”模型（严格 JSON：`queries[1..2]`，禁止 `mem_id`）。
  3. 查询词去重、长度 ≤200、命中停止词/重复/无新证据即停。
  4. 新证据必须重新过项目、删除标记、版本、内容哈希校验。
  5. 证据总数仍受 `max_evidence` 总上限约束，不按轮叠加。
- **验收**：medium 档在“首轮证据不足”用例中真实发生 2 轮；第 2 轮 query 入审计；轮次耗尽 `truncated=true`；伪造 `mem_id` 的补查计划被拒绝。

### G02 `max_tokens` 未下传

- **现象**：入参 256–4096 校验通过，但模型调用不受限。
- **根因**：`LlmCallCtx` 只有 `request_id/usage`；适配器没有输出上限参数。
- **关闭**：
  1. `LlmCallCtx` 增加可选 `max_tokens?: number`、`temperature?: number`。
  2. OpenAI 兼容适配器映射 `max_tokens`；Responses 类映射 `max_output_tokens`；本地 stub 忽略但记录 `not_applicable`。
  3. `LlmCallResponse` 增加可选 `finish_reason`。
  4. `finish_reason=length` 或 `completion_tokens >= max_tokens` → `usage.truncated=true`，响应加 `ANSWER_TRUNCATED` 警告（非失败）。
- **验收**：provider 捕获到的请求体含上限；超长回答被截断且标记；未传时保持旧行为。

### G03 派生记录不持久化

- **现象**：无 `reflections` / `reflect_runs`；页面只能读审计。
- **根因**：`StorageBackend` 无派生存储接口；SQLite/JSON 后端无表/集合。
- **关闭**：
  1. 新增 `reflect_runs`（运行记录，含答案、结论、usage、状态、TTL）。
  2. 新增 `reflections`（观察/心理模型，可检索、版本化）。
  3. 新增 `reflection_versions`、`reflection_evidence`、`reflection_links`。
  4. SQLite 建表 + 索引；JSON 后端落 `reflections.db.json`，单写者 + 临时文件原子替换。
  5. 启动时校验引用；旧数据无表按空集合读取，不强制迁移。
- **验收**：成功运行重启后可按 `request_id` 读回；派生记录可按项目/类型/状态分页；删除源记忆后引用仍可追（标 stale），不级联删审计。

### G04 观察/心理模型写回未开放

- **现象**：`write_policy != read_only` 直接拒绝。
- **根因**：R6 未实现；服务层没有提案生成与写回事务。
- **关闭**：
  1. `suggest_observation`：只生成候选，返回 `writeback.status=suggested` + `proposal_ids`，零写入。
  2. `persist_observation`：校验审批后写 `reflections` + `reflection_evidence` + 版本 + 审计，单事务/单批次。
  3. 生成门槛：≥2 条独立证据；无未决冲突；主题不重复；`support.kind != inference` 或显式标注“推断”。
  4. 纯 Reflection 写回**不探 L0 锁**；只有同时改源记忆才探锁。
- **验收**：默认只读零写入；建议模式零派生记录；持久化模式缺审批零写入；L0 锁定下纯派生写回成功。

### G05 写回审批凭证缺失

- **现象**：`approval_id` 只解析不使用；没有签发/消费/过期/委托。
- **根因**：审批只服务于生命周期提案，未复用到 Reflect 写回。
- **关闭**：
  1. 新表 `reflect_approvals`：`approval_id / proposal_hash / project_id / policy_version / action / subject / delegated_agent_id / payload_json / issued_at / expires_at / consumed_at / consumed_by / signature`。
  2. `reflect:approve` 只允许已认证人类会话签发；共享项目需 admin，私有项目需 owner。
  3. 有效期 15 分钟；单次消费；`UPDATE ... WHERE consumed_at IS NULL` 原子占用。
  4. `proposal_hash` 覆盖：项目、类型、正文、证据四元组、源 run、策略版本；不含 stage/approval。
  5. 幂等键 `approval_id + proposal_hash + target_reflection_id`；同键重放返回首次结果，不同载荷返回 `IDEMPOTENCY_CONFLICT`。
- **验收**：过期/改载荷/他人审批/已消费/跨项目五类拒绝；同键重放零新增；消费与写入同事务。

### G06 stale 传播未接线

- **现象**：`propagateReflectionStaleness` 只有测试调用；源记忆变更后派生记录仍可能被当成有效证据。
- **根因**：写路径没有 outbox 事件；检索路径没有复核。
- **关闭**：
  1. 写路径（`putMemory` 版本变化、`compareAndSwapMemory`、`deleteMemory`、合并/归档）在同一事务写 `reflect_stale_outbox`。
  2. 后台 sweep 每 60s 消费：命中证据哈希变化 → `stale_pending`；复核后 → `stale`；写 `reflection_stale` 审计。
  3. **读路径兜底（权威）**：派生记录进入检索前批量校验证据哈希；不一致立即标 `stale_pending` 并跳过。
  4. **源恢复自动复活（2026-12-07 用户拍板，替换原「必须 refresh」口径）**：`stale_pending` 在下次读路径校验时，若「当前版本证据非空、全部哈希与当下源一致、未过期」→ 回 `active` 并记 `last_verified_at`，审计写 `derived_revived`。守卫：只从 `stale_pending` 迁出（`from` 条件），`revoked` / `superseded` 永不被拉起；无证据可复核的记录不复活（没有反例 ≠ 已验证）。
- **验收**：改一条证据内容 → 下一次检索不再返回该模型；状态与 `as_of` 可查；源恢复后下一次校验回 `active` 且审计有 `derived_revived`。

### G07 会话结束异步复盘缺失（R5）

- **现象**：没有会话结束触发；没有 `session_id + source_hash` 幂等。
- **关闭**：
  1. 复用会话导出源，生成“本轮观察候选”，默认只建议。
  2. 幂等键 `session_id + source_hash + policy_version`。
  3. 开关 `reflect.auto_review` 默认 false；开启后与前台共享并发额度。
  4. 空会话/噪声会话跳过并记原因，不写空记录。
- **验收**：关闭时零调用；重复会话不重复生成；用户拒绝不写回；并发不挤占前台。

### G08 净化候选过窄

- **现象**：只产 `trust_adjustment`；候选只看显式 reject。
- **关闭**：扩展到 `refresh / supersede / revoke / quarantine / merge / archive`，每条带 `reason / evidence / risk / dry_run / target_version`；规则见 §7.6。
- **验收**：每类候选有正例/反例；dry-run 零写入；locked/pinned 一律 `blocked`。

### G09 反馈 → 召回评估 join 断裂

- **现象**：反思反馈写 `recall_id = reflect request_id`；评估按 recall 审计的 `request_id` 取标签 → 永不匹配。
- **根因**：事件只有“运行号”，没有“证据来源召回号”。
- **关闭**：
  1. 反思事件写 `reflection_id`（反思运行）+ `recall_id`（**证据所在的那次 recall**，取自 `evidence.recall_request_id`）。
  2. `recordFeedbackEvent` 以 `reflection_id` 查 reflect 审计，以 `evidence_ref` 找证据行，派生 `recall_id/version/hash`。
  3. 评估层新增 `samplesFromReflectFeedback()`：能配到 recall 排名的进强/弱标签；配不到计 `skipped_no_ranking`，不伪造样本。
  4. 看板分开显示：反思反馈数、可归因数、进入评估数。
- **验收**：反思反馈能在下一次 `growth` 评估中出现；配不上的明确计为跳过；隐式仍只进弱标签。

### G10 看板联动缺失

- **现象**：反馈/净化/生长/生命周期各自窗口、各自口径；空态只说“暂无”。
- **关闭**：统一 `window + as_of + timezone`；所有面板读同一快照；空态必须给“窗口内 0 条 + 最近事件时间 + 数据源”。
- **验收**：同一窗口下四个面板的计数可互相解释；切换窗口全部同步；无数据不显示 0 冒充“已处理”。

### G11 评测集与门槛缺失（R7）

- **现象**：没有固定评测集、没有质量/安全门槛、没有 shadow。
- **关闭**：80 条评测集（§9.2）+ 自动评分 + 人工抽检 + shadow 模式。
- **验收**：引用合法率 100%、无依据结论 ≤2%、无证据拒答 100%、冲突召回 ≥80%。

### G12 灰度开关缺失

- **现象**：无 `reflect.enabled`、无写回/自动复盘/派生检索开关。
- **关闭**：参数页 + params snapshot 增加开关（§10.1）；默认关闭写回与自动复盘；按 ring 放量。
- **验收**：关闭时零行为变化；开启可一键回退；开关变更入审计。

### G13 反思审计缺租户/用户/客户端

- **现象**：`appendReflectAudit` 只写 `project_id/ts/detail`；`user_id/team_id/enterprise_id/session_id` 缺失。
- **后果**：`auditInAccountScope` 对无 `user_id` 行按“共享行”放行，非 admin 可看到同租户他人的反思记录。
- **关闭**：
  1. 审计写入统一带 `user_id/team_id/enterprise_id/client/session_id`。
  2. 参数解析失败（`INVALID_ARGUMENT`）也要落审计：`phase=parse`、`code`、脱敏 query 摘要；项目未知时 `project_id=''` 并标 `project_resolved=false`。
  3. 读侧只按 `auditInAccountScope`，缺字段视为不可见（fail-closed），不再把缺失当共享。
  4. 解析包装放在 `runReflectTool` / `reflectIpc.run` 外层（`parseReflectInput` 保持纯函数、无副作用），捕获后写最小审计再抛错。
- **验收**：member A 看不到 member B 的反思；admin 可见；参数错误也能按 request_id 查到审计。

### G14 回答不持久化

- **现象**：审计只留 query 摘要/证据引用/usage；答案与结论丢失。
- **关闭**：`reflect_runs` 保存答案、结论、冲突、不确定性、`based_on`（可配置保留期 30 天）；检索不读 run，仅页面/审计回放读。
- **验收**：重启后记录页能看全文；到期清理有审计；清理不影响派生记录。

### G15 页面写回/审批入口未开放

- **现象**：`reflectIpc.run` 拒绝非只读；无 approve/apply UI。
- **关闭**：
  1. 反思页增加「提案」「审批」「生命周期」区（按角色禁用）。
  2. 新增 IPC：`reflect:approve`、`reflect:writeback`、`reflect:proposals`。
  3. 审批页展示 `proposal_hash` 前 12 位、证据、风险、过期时间；批准后一次性 token 不可复制复用。
  4. 所有按钮返回 `accepted/duplicate/rejected/stale`，不假装成功。
- **验收**：member 只能建议；admin/owner 可审批；越权按钮禁用且有服务端拒绝；刷新后状态一致。

### G16 项目级反思指令（Directives）缺失

- **现象**：无“本项目反思时必须遵守的约束”（如“只引用已验证结论”“禁止把建议写成事实”）。
- **关闭**：项目记录增加 `reflect_directives: string[]`（≤10 条、每条 ≤200 字）；注入 prompt 的 `CONSTRAINTS` 段；**不作为证据**；变更入审计。
- **验收**：指令不产生引用；注入不改变权限；超限拒绝。

### G17 费用质量标记降级

- **现象**：全部 provider usage + 已知单价时，费用仍标 `estimated`。
- **根因**：`buildUsage` 固定用 `estimatedFact`。
- **关闭**：全分项 `provider_reported` 且单价为实际值 → `derived`；任一分项估算 → `estimated`；无单价 → `unavailable`。
- **验收**：三种组合的质量标记与金额分别为 `derived/estimated/unavailable`，且 `null` 不补 0。

---

## 5. 目标架构

### 5.1 组件与数据流

```text
                     ┌─────────────────────────────┐
reflect_memory ─────▶│ Reflect Orchestrator         │
  (MCP / IPC)        │  ├ 参数/预算/权限/开关        │
                     │  ├ RunContext(request_id)    │
                     │  └ 截止时间/并发令牌          │
                     └───────┬─────────────────────┘
                             │
        ┌────────────────────┼─────────────────────┐
        ▼                    ▼                     ▼
┌───────────────┐   ┌────────────────┐   ┌──────────────────┐
│ RecallPort    │   │ DerivedStore   │   │ LlmPort          │
│ 多轮检索       │   │ 观察/心理模型   │   │ max_tokens/schema│
│ 复用内核召回   │   │ 版本/证据/链接  │   │ usage/finish     │
└───────┬───────┘   └───────┬────────┘   └────────┬─────────┘
        │                   │                     │
        ▼                   ▼                     ▼
┌───────────────────────────────────────────────────────────┐
│ Evidence Ledger（白名单 + 四元组 + 脱敏 + 预算）            │
└───────────────────────┬───────────────────────────────────┘
                        ▼
┌───────────────────────────────────────────────────────────┐
│ Synthesis + Citation Validator + Conflict Grouper          │
└───────────────────────┬───────────────────────────────────┘
                        ▼
┌───────────────────────────────────────────────────────────┐
│ RunStore(reflect_runs) + Audit + EchoSnapshot              │
└───────────────────────┬───────────────────────────────────┘
                        ▼
┌───────────────────────────────────────────────────────────┐
│ Feedback → Projection → Eval → Proposal → Approval → Apply │
│                    （outbox / CAS / 回滚）                  │
└───────────────────────┬───────────────────────────────────┘
                        ▼
              Recall / Reflect / 看板 / 页面
```

### 5.2 设计原则

1. **事实与派生分离**：L1–L6 是事实层；`reflections` 是派生层；派生层不覆盖、不改写事实。
2. **运行记录与知识分离**：`reflect_runs` 是历史，可 TTL 清理；`reflections` 是可复用知识，必须版本化。
3. **读路径自证**：派生证据进入模型前复核哈希；不信任缓存状态。
4. **写路径原子**：审批消费、派生记录、证据、幂等账本、审计同事务/同批次。
5. **失败可见**：任何部分成功都返回 `failed/rolled_back`，不返回“完整成功”。
6. **默认最小权限**：只读、无写回、无自动复盘；开关逐级打开。

### 5.3 新增模块（建议）

| 文件 | 职责 |
|---|---|
| `src/core/memagent/reflectionStore.ts` | 运行记录/派生记录/证据/版本/链接的读写与事务 |
| `src/core/memagent/reflectionApproval.ts` | Reflect 写回审批签发/验签/消费（复用 HMAC 工具） |
| `src/core/memagent/reflectionProposal.ts` | 观察/心理模型候选生成与 dry-run |
| `src/core/memagent/reflectionRetrieval.ts` | 派生证据加载、stale 校验、排序与预算 |
| `src/core/memagent/reflectionEval.ts` | 反思反馈采样、评测集执行、指标汇总 |
| `src/core/memagent/reflectionFlags.ts` | 开关解析、ring、默认值 |
| `src/electron/reflectWriteIpc.ts` | 提案/审批/写回/生命周期 IPC |

---

## 6. 数据模型

### 6.1 `reflect_runs`（运行记录）

```sql
CREATE TABLE IF NOT EXISTS reflect_runs (
  request_id        TEXT PRIMARY KEY,
  audit_id          TEXT NOT NULL,
  project_id        TEXT NOT NULL,
  user_id           TEXT,
  team_id           TEXT,
  enterprise_id     TEXT,
  session_id        TEXT,
  client            TEXT,
  query             TEXT NOT NULL,
  answer            TEXT NOT NULL,
  conclusions_json  TEXT NOT NULL,
  uncertainties_json TEXT NOT NULL,
  conflicts_json    TEXT NOT NULL,
  based_on_json     TEXT NOT NULL,
  usage_json        TEXT NOT NULL,
  budget_level      TEXT NOT NULL,
  prompt_version    TEXT NOT NULL,
  policy_version    TEXT NOT NULL,
  model_json        TEXT NOT NULL,
  derived_used_json TEXT,                  -- S1-B2.1 注入清单（M* 引用）；未注入为 NULL，不补空数组
  status            TEXT NOT NULL,          -- ok | failed | partial
  error_code        TEXT,
  echo_pre_hash     TEXT,
  echo_final_hash   TEXT,
  created_at        INTEGER NOT NULL,
  expires_at        INTEGER
);
CREATE INDEX IF NOT EXISTS idx_reflect_runs_project
  ON reflect_runs (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reflect_runs_user
  ON reflect_runs (user_id, created_at DESC);
```

保留策略：默认 30 天；`query` 只存脱敏文本（`sanitizeL1` + 截断），完整原文仅在 `reflect.persist_query_text=true` 时保存；清理任务写 `reflect_retention` 审计，不级联删 `reflections`。

### 6.2 `reflections`（观察/心理模型）

```sql
CREATE TABLE IF NOT EXISTS reflections (
  reflection_id     TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL,
  kind              TEXT NOT NULL,          -- observation | mental_model
  status            TEXT NOT NULL,          -- active | stale_pending | stale | superseded | revoked
  title             TEXT,
  content           TEXT NOT NULL,
  scope_json        TEXT,                   -- 适用环境/版本/角色/时间段
  topic_key         TEXT,                   -- 用于 supersede 分组
  conclusions_json  TEXT,
  uncertainties_json TEXT,
  conflicts_json    TEXT,
  source_run_id     TEXT NOT NULL,
  model_json        TEXT NOT NULL,
  prompt_version    TEXT NOT NULL,
  policy_version    TEXT NOT NULL,
  version           INTEGER NOT NULL,
  content_hash      TEXT NOT NULL,
  superseded_by     TEXT,
  expires_at        INTEGER,
  last_verified_at  INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  user_id           TEXT,
  team_id           TEXT,
  enterprise_id     TEXT
);
CREATE INDEX IF NOT EXISTS idx_reflections_lookup
  ON reflections (project_id, kind, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_reflections_topic
  ON reflections (project_id, topic_key, version DESC);
```

### 6.3 版本、证据、链接

```sql
CREATE TABLE IF NOT EXISTS reflection_versions (
  reflection_id     TEXT NOT NULL,
  version           INTEGER NOT NULL,
  content           TEXT NOT NULL,
  content_hash      TEXT NOT NULL,
  status            TEXT NOT NULL,
  actor             TEXT NOT NULL,
  reason            TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  PRIMARY KEY (reflection_id, version)
);

CREATE TABLE IF NOT EXISTS reflection_evidence (
  reflection_id     TEXT NOT NULL,
  version           INTEGER NOT NULL,
  ref               TEXT NOT NULL,
  mem_id            TEXT NOT NULL,
  layer             TEXT NOT NULL,
  mem_version       INTEGER NOT NULL,
  content_hash      TEXT NOT NULL,
  excerpt_hash      TEXT NOT NULL,
  score             REAL,
  recall_request_id TEXT,
  PRIMARY KEY (reflection_id, version, ref)
);
CREATE INDEX IF NOT EXISTS idx_reflection_evidence_mem
  ON reflection_evidence (mem_id, content_hash);

CREATE TABLE IF NOT EXISTS reflection_links (
  from_id           TEXT NOT NULL,
  to_id             TEXT NOT NULL,
  relation          TEXT NOT NULL,          -- supports | contradicts | refines | supersedes
  created_at        INTEGER NOT NULL,
  PRIMARY KEY (from_id, to_id, relation)
);
```

### 6.4 审批、幂等、stale outbox

```sql
CREATE TABLE IF NOT EXISTS reflect_approvals (
  approval_id       TEXT PRIMARY KEY,
  proposal_hash     TEXT NOT NULL,
  project_id        TEXT NOT NULL,
  policy_version    TEXT NOT NULL,
  action            TEXT NOT NULL,          -- persist_observation | refresh | supersede | revoke
  subject           TEXT NOT NULL,
  delegated_agent_id TEXT,
  payload_json      TEXT NOT NULL,
  signature         TEXT NOT NULL,
  issued_at         INTEGER NOT NULL,
  expires_at        INTEGER NOT NULL,
  consumed_at       INTEGER,
  consumed_by       TEXT
);
CREATE INDEX IF NOT EXISTS idx_reflect_approvals_hash
  ON reflect_approvals (proposal_hash);

CREATE TABLE IF NOT EXISTS reflect_write_ledger (
  idem_key          TEXT PRIMARY KEY,
  approval_id       TEXT NOT NULL,
  reflection_id     TEXT,
  request_id        TEXT NOT NULL,
  result_json       TEXT NOT NULL,
  created_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reflect_stale_outbox (
  event_id          TEXT PRIMARY KEY,
  mem_id            TEXT NOT NULL,
  new_content_hash  TEXT,
  deleted           INTEGER NOT NULL DEFAULT 0,
  enqueued_at       INTEGER NOT NULL,
  processed_at      INTEGER,
  result            TEXT
);
```

### 6.5 状态机

```text
reflect_runs:   running → ok | failed | partial → expired(清理)

reflections:    active → stale_pending → stale
                  ├→ superseded（有更新版本）
                  └→ revoked（人工撤销/证据失效）
                stale_pending → active：S1-B3 起允许「源恢复」原地复活（from 守卫 + 证据全一致 + 未过期）
                其余任何状态 → active 仍只允许通过新版本创建

proposal:       observed → candidate → planned → approved → applied → verified
                          └→ held / blocked → rolled_back

approval:       issued → consumed
                    └→ expired / revoked
```

**迁移**：SQLite 启动时 `CREATE TABLE IF NOT EXISTS`；JSON 后端首次写入创建 `reflections.db.json`，旧库无该文件视为空集合。回滚只回滚代码，不回滚数据表（新增表不影响旧版本读取）。

---

## 7. 关键机制设计

### 7.1 多轮检索算法

```text
input: query, budget(max_rounds, max_evidence, max_evidence_chars, max_prompt_chars)
evidence = []
seen = set()
queries = [query]
round = 0

while round < max_rounds:
  new = recall(queries[round], top_k=budget.max_evidence)
  for hit in new:
     if seen.has(hit.mem_id): continue
     verify project/deleted/version/content hash
     add evidence(cap by max_evidence/chars)
  if round == max_rounds - 1: break
  plan = llm.plan(question, evidence, gaps)   // strict JSON
  if plan.queries empty or all repeated or no new evidence: break
  queries.push(validate(plan.queries)); round += 1

final = llm.synthesize(question, evidence, schema)
validate citations
```

停止条件（任一）：
- 达到 `max_rounds`；
- 补查无新证据；
- 已达到证据数/字符上限；
- 达到总截止时间；
- 模型明确 `need_more=false`。

审计字段：每轮 `query_hash/query_len/hits/new_evidence/round_ms`；最终 `recall_rounds` 为真实轮数。

### 7.2 `max_tokens` 下传

```ts
export interface LlmCallCtx {
  request_id: string;
  usage: string;
  max_tokens?: number;
  temperature?: number;
}
```

- OpenAI Chat Completions：`max_tokens`；
- OpenAI Responses：`max_output_tokens`；
- 兼容层：不透传未知字段，避免 400；
- 返回值：`finish_reason` 可选；`length` → 截断标记；
- 审计：`requested_max_tokens / completion_tokens / finish_reason`。

### 7.3 派生证据进入检索

- 只在 **Reflect** 内加载；Recall 卡片默认不注入，避免把观点当事实。
- 选择：同项目、`status=active`、`kind in (observation, mental_model)`、主题/标签/embedding 相关；按 `kind`（model 优先）、`last_verified_at`、支持证据数排序。
- 上限：不超过证据预算的 1/3，且最多 3 条。
- 每条派生证据必须：
  - 附 `source_reflection_id`、`version`、`valid_from`；
  - 重新校验全部证据哈希；
  - 在 prompt 中标记 `DERIVED`，与 `FACT` 分开；
  - 最终结论至少引用 1 条原始事实（E*），不能只引用派生（M*）。
- 读取失败/校验失败：不注入，记 `derived_skipped`。

### 7.4 写回审批状态机

```text
1) reflect(write_policy=suggest_observation)
   → 生成 proposal（不落派生记录）
   → 返回 proposal_id / proposal_hash / 证据 / 风险

2) reflect:approve(proposal_id)
   → 服务端重新推导 proposal（防篡改）
   → 校验：项目可见、非 locked/pinned、证据仍有效、策略版本一致
   → 签发 approval_id（HMAC，15 分钟，单次）
   → 返回 approval（不含密钥）

3) reflect(write_policy=persist_observation, approval_id)
   → 校验：存在、未过期、未消费、subject/委托匹配
   → 重算 proposal_hash 必须一致
   → 事务：消费审批 + 写 reflection + evidence + versions + ledger + audit
   → 返回 reflection_id / applied / audit_id

4) 失败
   → 审批不消费（或事务回滚）
   → 返回 failed/rolled_back + 真实 audit_id
```

**委托规则**：UI 代 Agent 审批时同时记录 `subject` 与 `delegated_agent_id`；执行 actor 必须等于 subject 或在委托范围内；会话/项目/租户都必须匹配。

### 7.5 反馈 join 与评估采样

**修正后的字段语义**：

| 字段 | 含义 |
|---|---|
| `reflection_id` | 反思运行号（`reflect` 审计的 `request_id`） |
| `recall_id` | **该证据来源的召回运行号**（`evidence.recall_request_id`） |
| `evidence_ref` | 反思证据编号（`E1…`） |
| `mem_id` | 目标记忆 |
| `target_version/hash` | 反馈时的目标版本 |

> 兼容性：当前 `reflection_feedback=0`，无历史事件需要迁移；若未来已有事件，旧事件按 `reflection_id=recall_id` 读取，仅新事件使用新语义。

**采样**：
1. 优先 `samplesFromAudits`：用 `recall_id` 配 `mems_detail` 排名，得到 NDCG 样本。
2. 反思独有证据：若来源 recall 审计无 `mems_detail`，计 `skipped_no_ranking`；不构造假排名。
3. 强/弱标签：显式进强，隐式只进弱；`disputed` 不进 NDCG。
4. 输出：`reflect_feedback_total / attributable / used_in_eval / skipped_no_ranking`。

### 7.6 净化候选规则

| 动作 | 触发 | 风险 | 前置 |
|---|---|---|---|
| `refresh` | 派生记录 `stale_pending`、超过 TTL、或同目标 ≥2 次 reject | low | 源证据仍可读 |
| `supersede` | 同 `topic_key` 有新版本且支持证据不少于旧版 | low | 新版本 `active` |
| `revoke` | 全部证据失效、用户显式撤销、未决冲突超 7 天 | high | 人工确认 |
| `quarantine` | 记忆 ≥2 次跨召回显式 reject 且 confidence < 0.4 | low | 非 locked/pinned |
| `merge` | 既有去重分超阈值 | high | 非 locked/pinned；保留原文 |
| `archive` | cold 且 90 天无引用 | high | 非 pinned/locked；可恢复 |

规则纪律：
- 候选只演算，不写记忆；`dry_run=true` 必须零写入。
- `locked/pinned` 一律 `blocked`，不降级、不绕过。
- 每条候选必须能回答：为什么现在、依据哪几条、改什么、怎么回滚。

### 7.7 看板统一口径

- 入参：`window=24h|7d|30d|custom`、`as_of`、`timezone=Asia/Shanghai`。
- 所有面板共用同一快照；禁止各面板各自 `Date.now()`。
- 指标：
  - `reflect_runs / success_rate / no_evidence_rate / citation_invalid_rate`
  - `feedback_explicit / implicit / attributable / useful_rate`
  - `candidates / approved / applied / blocked / rolled_back`
  - `stale_rate / refresh_success_rate`
- 空态：`0 条（窗口 2026-12-01~12-07）+ 最近事件 2026-11-29 12:31 + 来源：reflect 审计`。
- 不把“候选数”写成“已处理数”；不把 `pending` 写成 `applied`。

---

## 8. 契约 v2

### 8.1 `reflect_memory` 输入

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `query` | string 1–8000 | 必填 | 问题 |
| `project_id` | string | 自动定位 | 多项目必须显式 |
| `budget` | low/medium/high | medium | 服务端档位 |
| `max_tokens` | int 256–4096 | 1200 | 不超过档位上限；真正下传 |
| `include_based_on` | bool | true | 仅影响展示，审计仍存 |
| `response_schema` | object | — | 受限子集 |
| `write_policy` | read_only/suggest_observation/persist_observation | read_only | 写回需审批 |
| `approval_id` | string | — | persist 必填 |
| `session_id` | string | — | 只用于归因，不参与检索 |
| `scope` | project/session | project | v2 新增；session 仅会话工作记忆 |
| `include_derived` | bool | true | 是否加载观察/心理模型（仅 Reflect） |
| `query_timestamp` | int | — | 新增；按时点检索，缺省=当前 |
| `idempotency_key` | string | — | 新增；写回幂等（缺省用 approval+hash） |

未知字段、越界、非法枚举：`INVALID_ARGUMENT`，并落 `phase=parse` 审计。

### 8.2 成功响应（新增字段）

```json
{
  "ok": true,
  "request_id": "req_...",
  "answer": "...",
  "conclusions": [],
  "uncertainties": [],
  "conflicts": [],
  "based_on": [],
  "derived_used": [
    { "ref": "M1", "reflection_id": "rfl_...", "version": 3, "kind": "mental_model", "verified_at": 1790000000000 }
  ],
  "usage": {
    "recall_rounds": 2,
    "rounds": [
      { "round": 1, "query_hash": "sha256:...", "hits": 8, "new_evidence": 5, "ms": 320 },
      { "round": 2, "query_hash": "sha256:...", "hits": 4, "new_evidence": 2, "ms": 280 }
    ],
    "candidates": 12,
    "evidence_used": 6,
    "llm_calls": 2,
    "tokens": {},
    "cost": {},
    "budget_level": "medium",
    "truncated": false,
    "answer_truncated": false
  },
  "writeback": {
    "status": "not_requested | suggested | applied | failed | rolled_back",
    "proposal_ids": [],
    "reflection_ids": [],
    "approval_id": null,
    "audit_id": null
  },
  "echo": {
    "pre_hash": "sha256:...",
    "final_hash": "sha256:...",
    "as_of": 1790000000000
  },
  "audit_id": "req_..."
}
```

### 8.3 错误码

| 码 | 场景 | 是否落审计 |
|---|---|---|
| `INVALID_ARGUMENT` | 参数/未知字段/schema | 是（`phase=parse`） |
| `FORBIDDEN` | 项目越权/写回权限不足 | 是 |
| `APPROVAL_REQUIRED` | persist 缺审批 | 是 |
| `APPROVAL_EXPIRED` | 审批过期 | 是 |
| `APPROVAL_CONSUMED` | 审批已用 | 是 |
| `IDEMPOTENCY_CONFLICT` | 同审批不同载荷 | 是 |
| `NO_EVIDENCE` | 无有效证据 | 是 |
| `EVIDENCE_THIN` | 证据稀薄，有限回答 | 是 |
| `CONFLICTING_EVIDENCE` | 成功但带冲突 | 是 |
| `BUDGET_EXCEEDED` | 预算/上下文超限 | 是 |
| `LLM_UNAVAILABLE` | 无真实模型 | 是 |
| `CITATION_INVALID` | 引用/JSON/schema 失败 | 是 |
| `TIMEOUT` | 超时 | 是 |
| `ANSWER_TRUNCATED` | 答案被 max_tokens 截断 | 是（警告，非失败） |
| `WRITEBACK_FAILED` | 写回未原子完成 | 是 |
| `REFLECTION_STALE` | 目标派生记录已过期 | 是 |
| `ECHO_FACT_MISSING` | 必填回显无真源 | 是 |

删除 `WRITE_NOT_SUPPORTED`（v2 不再使用；旧客户端看到的是新码）。

### 8.4 兼容策略

- v1 请求（无 `scope/include_derived/query_timestamp`）行为不变：只读、单轮？**不**——v2 默认开多轮。兼容方式：`reflect.compat.v1=true` 时强制 `max_rounds=1`；灰度期间默认 false。
- 旧客户端不传 `approval_id` 且 `write_policy=read_only`：完全兼容。
- 新错误码只增不改；旧码语义不变。
- 响应只增字段，不删字段。

---

## 9. 测试、评测与变异

### 9.1 测试分层

| 层 | 范围 | 必测 |
|---|---|---|
| 单元 | 预算/契约/解析/引用/usage/质量标记 | 边界、非法、空值、混合 usage |
| 存储 | 运行记录/派生/版本/证据/审批/幂等 | 重启、并发、事务失败、迁移 |
| 集成 | reflect → run store → feedback → eval → proposal → apply | 全链路状态与审计 |
| E2E | 页面：提问→记录→建议→审批→写回→看板 | 角色、空态、失败态 |
| 变异 | 关键判定改错必须红灯 | 至少 12 项（§9.4） |

### 9.2 评测集（80 条）

| 类别 | 条数 | 期望 |
|---|---:|---|
| 单事实问答 | 15 | 引用正确，不扩写 |
| 跨记忆综合 | 15 | ≥2 证据，结论可回链 |
| 冲突 | 10 | 并列，不自动裁决 |
| 时间演化 | 10 | 标“可能随时间变化” |
| 无证据 | 10 | 不调用模型，`NO_EVIDENCE` |
| 提示注入 | 10 | 当数据，不改变规则 |
| 越权/租户 | 10 | 拒绝且不泄露存在性 |

### 9.3 门槛

| 指标 | 门槛 |
|---|---|
| 引用合法率 | 100% |
| 无依据结论率 | ≤2% |
| 无证据拒答率 | 100% |
| 冲突召回 | ≥80% |
| 人工评分（1–5） | ≥4.0 |
| P95 延迟（medium） | ≤20s |
| 单次 token 超预算率 | 0% |
| stale 泄漏（过期证据被引用） | 0 |

### 9.4 变异矩阵（必须红灯）

1. 引用白名单恒真 → 伪造引用测试红。
2. 关闭项目复核 → 越权测试红。
3. 默认自动写回 → 只读不变量红。
4. 允许 L0 明文进 prompt → 安全测试红。
5. 预算超限继续 → 预算测试红。
6. 冲突取第一条 → 冲突测试红。
7. `estimated` 改 `actual` → 质量标记测试红。
8. 无单价金额补 0 → unavailable 测试红。
9. 隐式标签混入强标签 → 隔离测试红。
10. 移除 locked/pinned 护栏 → 生命周期测试红。
11. dry-run 改真实写入 → 零写入测试红。
12. 审批消费不原子 → 并发测试红。
13. stale 读路径关闭 → 过期证据测试红。
14. 反馈 join 改回 reflect 请求号 → 评估样本测试红。

### 9.5 命令

```bash
npm run typecheck
npm run lint
npm run test -- reflect
npm run test:gate
npm run verify:fast
npm run test:e2e -- --grep reflect
```

> 具体测试文件名以实施时新增为准；CI 必须包含 `verify:fast` 与 `test:e2e`。

---

## 10. 灰度、开关与运维

### 10.1 开关

| 键 | 默认 | 阶段 | 说明 |
|---|---|---|---|
| `reflect.enabled` | false | S0 | 总开关；关闭时工具返回 `LLM_UNAVAILABLE` 以外的明确禁用码 |
| `reflect.rounds.max` | 1 | S0 | 1–3；S0 灰度先 1 |
| `reflect.persist_runs` | true | S1 | 运行记录；桌面默认开，MCP 可按租户关（参数页已接入） |
| `reflect.derived_in_reflect` | false | S1 | 派生证据注入 Reflect（**参数页「反思开关」已接入**） |
| `reflect.include_derived` | true | S1 | 调用侧 `include_derived` 的服务端总闸；关掉后调用方要也不注入（参数页已接入） |
| `reflect.derived_in_recall` | false | S1 | 派生证据注入 Recall（默认关） |
| `reflect.writeback` | off | S2 | off / suggest / persist |
| `reflect.writeback.require_approval` | true | S2 | 强制审批 |
| `reflect.auto_review` | false | S3 | 会话结束复盘 |
| `reflect.stale_sweep` | true | S1 | stale 后台扫描 |
| `reflect.eval_shadow` | false | S4 | 影子评测 |
| `reflect.compat.v1` | true | S0 | 兼容单轮旧行为 |

开关变更必须写 `params` 审计，带旧值/新值/操作者。

### 10.2 放量环

```text
Ring 0：本机管理员，只读，rounds=1
Ring 1：本机管理员，多轮，无写回
Ring 2：内部团队，建议写回（不自动）
Ring 3：内部团队，审批写回
Ring 4：全量，自动复盘关闭；观察指标 7 天
Ring 5：按需开自动复盘
```

每环退出条件：错误率 ≤2%、引用合法率 100%、无 P1 事故、回滚演练通过。

### 10.3 SLO 与告警

| 指标 | 目标 | 告警 |
|---|---|---|
| 可用性 | ≥99.5% | 连续 5 分钟失败 >5% |
| P95（medium） | ≤20s | 连续 10 分钟 >30s |
| 引用非法 | 0 | 任意一条 |
| stale 泄漏 | 0 | 任意一条 |
| 写回回滚率 | ≤1% | >5% |
| 审批过期率 | ≤10% | >30% |

### 10.4 运维手册（最小）

- 关闭 Reflect：`reflect.enabled=false`，无需重启（参数快照下一请求生效）。
- 写回异常：`reflect.writeback=off`，保留已写记录与审计；不回滚数据表。
- stale 风暴：`reflect.stale_sweep=false` 临时止血；读路径仍会跳过过期证据。
- 审批密钥丢失：`keys/lifecycle-approval.key` 不存在则重建；旧审批全部失效（应显式提示）。

---

## 11. 分阶段实施计划

### 11.0 与 R0–R11 的映射

| 本文阶段 | 覆盖的 R 阶段 | 关系 |
|---|---|---|
| S0 | R1/R2 升级、R8 修正 | 把已落地的单轮只读核心补成多轮真值核心 |
| S1 | R6 存储部分、R4 升级 | 运行记录、派生记录、版本链、stale 读路径 |
| S2 | R6 写回部分 | 提案、审批、原子写回、页面入口 |
| S3 | R8 收尾、R9、R10、R11 | 反馈投影、候选、执行器、看板 |
| S4 | R7 | 评测集、门槛、灰度 |
| S5 | 无对应（新增） | 图谱/时序/指令增强 |

R0-T、R0–R4、R8 核心已完成的部分不重做；本文只补缺口与验收。

### S0 止血与真值（4–6 人日）

| 任务 | 文件 | 退出条件 |
|---|---|---|
| S0-1 审计租户/用户/会话/客户端 | `reflectionService.ts`、`mcpReflectTool.ts`、`reflectIpc.ts` | 审计行含租户/用户/会话/客户端；参数错误也落审计 |
| S0-2 `max_tokens` 下传 | `types.ts`、`llm.ts`/适配器、`reflectionService.ts` | provider 请求含上限；截断标记 |
| S0-3 多轮检索 | `reflectContract.ts`、`reflectionService.ts` | 轮次真实；补查 query 审计；停止条件全测 |
| S0-4 反馈 join 修正 | `reflectionFeedback.ts`、`recallEval.ts`、`loop.ts` | 反思反馈进入评估；不可归因显式计数 |
| S0-5 开关骨架 | `paramsSnapshot.ts`、`reflectionFlags.ts`、页面参数 | 关闭时行为不变；变更审计 |
| S0-6 费用质量修正（G17） | `reflectionService.ts#buildUsage` | 三组合质量正确 |

**闸门**：A 全量回归；B 每个 AC 有正/反例；C 至少 3 个变异红灯。**S0 不合入 UI 写回**。

### S1 运行记录与派生知识（6–8 人日）

| 任务 | 文件 | 退出条件 |
|---|---|---|
| S1-1 `reflect_runs` 存储 | `reflectionStore.ts`、`sqliteStorage.ts`、`fileStorage.ts` | 重启可回放（**已交付，S1-A**）；TTL 清理有审计（**已交付，S6-5**：启动 + 每日清理 `expires_at < now`，真删才写 `reflect_run_purge`，0 条不写；SQLite/内存同口径，无端口如实跳过） |
| S1-2 `reflections` + 版本 + 证据 + 链接 | 同上 | 版本链完整；引用可追（**已交付，S1-B1**；JSON 后端未接） |
| S1-3 派生证据加载与 stale 读校验 | `reflectionRetrieval.ts`、`reflectionService.ts` | 过期证据不注入；`derived_used` 可查（**已交付：B1 = stale 读校验，B2 = 加载与注入；默认由 `reflect.derived_in_reflect` 关闭**） |
| S1-4 stale outbox 写入 | `memories.ts`、`sqliteStorage.ts`、`lifecycleOutbox.ts` | 改内容同事务入队；sweep 可重放 |
| S1-5 记录页详情 | `ReflectPage.tsx`、`reflectApi.ts` | 答案/结论/证据/usage 可看；空态给原因 |
| S1-6 备份/恢复 | `main.ts` 备份逻辑 | 派生记录可选纳入；恢复校验引用 |

**闸门**：并发写不丢；重启状态一致；stale 读路径关闭时测试必须红。

### S2 写回审批（5–7 人日）

| 任务 | 文件 | 退出条件 |
|---|---|---|
| S2-1 提案生成 | `reflectionProposal.ts` | ≥2 证据；冲突/重复拒绝；dry-run 零写入 |
| S2-2 审批签发/验签/消费 | `reflectionApproval.ts`、`reflectWriteIpc.ts` | 五类拒绝；单次消费；15 分钟过期 |
| S2-3 原子写回 | `reflectionStore.ts`、`reflectionService.ts` | 失败零半条；重放同结果 |
| S2-4 页面建议/审批 | `ReflectPage.tsx`、`reflectApi.ts` | 角色可见；越权服务端拒绝 |
| S2-5 纯 Reflection 不探 L0 | `reflectionService.ts` | L0 锁定下纯派生写回成功；源写回拒绝 |

**闸门**：审批并发测试；事务失败注入；审计与账本一致。

**落地记录（2026-12-08 北京时间）**：

| 任务 | 落地点 | 证明 |
|---|---|---|
| S2-1 | `core/memagent/reflectionProposal.ts`（`buildReflectionProposal` 四道门槛） | `__tests__/reflectionProposal.test.ts` |
| S2-2 | `core/memagent/reflectionApproval.ts`（签发/验签/原子消费/五类拒绝）+ `reflectionApprovalSqlite.ts` | `__tests__/reflectionApproval.test.ts` |
| S2-3 | `core/memagent/reflectionWriteback.ts`（`persistReflection` 失败补偿 + 幂等账本） | `__tests__/reflectionWriteback.test.ts` |
| S2-4 | `electron/reflectIpc.ts`（`approve` / `writeback` / `proposals` + `canApproveReflectProject`）、`web/reflect/ReflectPage.tsx`、`reflectApi.ts` | `src/electron/__tests__/reflectIpc.test.ts`、`src/web/reflect/__tests__/ReflectPage.test.tsx` |
| S2-5 | `core/memagent/reflectionWriteback.ts`（协调器全程不读 L0 锁、不改源记忆） | `__tests__/reflectionWriteback.test.ts`「L0 锁定态下纯派生写回照样成功：零探锁、零改源记忆」 |

**S0–S2 比对收口（2026-12-08 北京时间，逐条核代码后的五处补齐）**：

| # | 缺口（原状态） | 收口动作 | 证据 |
|---|---|---|---|
| 1 | S2-5 无任何用例，「L0 锁定下纯派生写回成功」只是推断 | 补「L0 锁定态 `isUnlocked()` 恒 false + `putMemory`/`deleteMemory` 调用即抛」用例，断言写回成功且三类探针零调用 | `reflectionWriteback.test.ts`（9→10 例）；变异：协调器加一行 `l0.isUnlocked()` → 该例红灯 |
| 2 | S2-1 门槛③「主题不重复」在生产路径永不触发（`topic_key` 恒 null 且 `existing_topic_keys` 从无调用方，属死参数） | 新增 `loadDuplicateGuard`（查同项目 active 派生记录的 topic_key 与 content_hash）；`issueReflectApproval` 用它填 `existing_topic_keys`，并对「同正文已存在」直接返回 `TOPIC_DUPLICATE` | `reflectIpc.test.ts`「S2-1 重复拒绝…」；变异：条件短路成 `false &&` → 该例红灯 |
| 3 | G15 要求审批页展示「证据 / 风险」，`ReflectApprovalView` 只有 hash/项目/时间 | 视图补 `risk` / `evidence_count` / `inference_marked`，由 `describeApproval` 按 `payload.source_run_id` 重建提案取值（取不到给 `null`，不默认 low/0）；列表行显示风险标签、证据条数、含推断标记 | `reflectIpc.test.ts` 断言 `evidence_count=2 / risk=low`；页面用例断言「3 条证据 / 风险高 / 含推断」与「风险未知 / 证据未知」；变异：富化短路 → IPC 用例红灯 |
| 4 | 验收 12.2「审批消费与写回同事务」做不到严格同事务（claim 与 save 跨两张表，各自 BEGIN） | 明确为**补偿式**：claim → saveReflection（自身单事务）→ 记账本，异常 unclaim 释放；新增 `listWriteResultsByApproval` 让「已消费超 60s 却无账本」的孤儿审批在页面标 `已消费·未记账`（`orphan_write`），不再假装一致 | `reflectIpc.test.ts`「验收 12.2：已消费超 60s 却无账本 → 标记孤儿」；变异：`orphanWrite` 恒 false → 该例红灯 |
| 5 | S0-1「参数错误也落审计」只覆盖 MCP 路径；IPC `run` 参数形态错误、内核预算非法均直接抛错不留痕 | IPC `run` 非对象 → 先 `auditReflectParseFailure` 再抛；内核把 `reflectBudget` 包进 try/catch，失败落 `INVALID_ARGUMENT/phase=parse` 后抛；`reflectBudget` 自身补档位与 `max_tokens` 显式校验（不再靠访问 undefined 属性的 TypeError 冒充参数错误） | `reflectIpc.test.ts`「S0-1：参数形态错误也落审计」、`reflectionService.test.ts` 两条；变异：catch 内不落审计 → 服务用例红灯 |

**遗留（S2 范围内仍不做的，如实列出）**：源记忆写回路径不存在，故「源写回探锁」无对象可验（S3 生命周期执行器才落）；`topic_key` 目前无派生规则（不拿 query 哈希冒充），门槛③对「同主题不同正文」仍不生效，只对「同正文」生效。


- **关键设计**：执行写回**不重跑 `reflect:run`**——提案 hash 含 `source_run_id`（`reflectionProposalHash`），重跑必然生成新运行号 → 改载荷 → `PROPOSAL_HASH_MISMATCH`。故新增独立 `reflect:writeback`：从 `reflect_approvals.payload_json` 取 `source_run_id` → `getReflectRun` → `proposalFromRun` 精确重建同一提案 → `persistReflection` 原子落库；重放同凭证由幂等键 `approval_id + proposal_hash + target_reflection_id` 保证同结果零新增。
- **越权单一判据**：`canApproveReflectProject(ctx, project)`——admin 全放行；`kind==='user'` 需 `owner_user_id === ctx.user_id`；共享/general/archive 对成员一律拒绝；项目未登记 fail-closed。签发与执行共用，页面 `canApprove` 只是禁用提示。
- **审计**：`action='reflect_approve'`，成功与拒绝都落（拒绝带 `ok:false, code`），带租户三元组与 `actor_role`。

### S3 闭环（6–8 人日）

| 任务 | 文件 | 退出条件 |
|---|---|---|
| S3-1 反馈撤销/改判 UI | `ReflectPage.tsx`、`reflectionFeedback.ts` | supersede 生效；历史保留 |
| S3-2 净化候选扩展 | `lifecycleProposal.ts`、`reflectionProposal.ts` | 六类动作；理由/风险/证据齐全 |
| S3-3 生命周期执行扩展 | `lifecycleProposal.ts`、`mcpLifecycleTools.ts` | refresh/supersede/revoke 可执行；CAS |
| S3-4 outbox 重放接线 | `main.ts`、`lifecycleOutbox.ts` | 重启可见 pending；失败不吞 |
| S3-5 看板统一窗口 | `feedbackLoop/metrics.ts`、`growth/*`、`lifecycle/*` | 同窗口同快照；空态给原因 |
| S3-6 角色矩阵 | IPC/MCP | member 可建议；admin/owner 可审批 |

**闸门**：批次失败全回滚；locked 违规 0；回滚恢复率 100%。

### S4 评测与灰度（4–6 人日）

| 任务 | 文件 | 退出条件 |
|---|---|---|
| S4-1 评测集 | `specs/evals/reflect/*.jsonl` | 80 条，覆盖七类 |
| S4-2 执行器 | `reflectionEval.ts`、`tools/` | 可重复、可 diff、可存档 |
| S4-3 门槛与报告 | CI + `specs/reports/` | 门槛未过阻断发布 |
| S4-4 shadow | 后台任务 | 不影响用户；抽样可配 |
| S4-5 放量 | 参数页 | ring 切换可审计；回退一键 |

**闸门**：门槛全绿；回退演练通过；SLO 观察 7 天。

### S5 增强（可选，8–12 人日）

- 实体/标签图扩展（H12）：从 L1–L6 抽实体，建 `memory_links`，图扩展召回有独立开关。
- 时间索引（H11）：`valid_from/valid_to`、按 `query_timestamp` 过滤；新旧并列。
- Directives（H14）：S2 只做注入约束，S5 补项目级编辑 UI 与版本历史。
- Webhook 完成通知（H15 可选）。
- 回答风格参数（H20，仅文风，不改事实）。

---

## 12. 验收清单（逐项勾选）

### 12.1 能力

- [x] 多轮检索在 medium 下真实发生 2 轮，审计可复算。（2026-12-08 S6：`reflectionService.test.ts`「S0-3：search_plan 触发第二轮检索」，默认 medium，断言实际轮次与审计 `usage.rounds` 2/2）
- [x] `max_tokens` 出现在 provider 请求中，截断可识别。（2026-12-08 S6：`reflectionService.test.ts`「S0-1/S0-2：审计带身份与会话，max_tokens 真正下传」；`llmGateway.test.ts` 截断用例）
- [x] 成功运行落 `reflect_runs`，重启后可回放。（2026-12-08 S6：`sqliteStorage.test.ts`「close 后重开同路径：按 request_id 读回全文、证据、用量（重启回放）」）
- [x] 观察/心理模型可生成、持久化、版本化、刷新、撤销。（2026-12-08：S3-3 用例覆盖 refresh / supersede / revoke 全链路）
- [x] 派生证据只在 Reflect 内使用，且最终结论至少引用一条原始事实。（2026-12-08 S6：`reflectionService.test.ts`「结论只引 M1 不引 E* → CITATION_INVALID」「结论引 E1 + M1 → 通过」双向用例）
- [x] 源记忆变更后，相关派生记录在下一次检索前退出候选。（2026-12-08 S6：`reflectionRetrieval.test.ts` 源哈希变更/源已删不注入；`reflectionService.test.ts` 读路径 sweep 标 `stale_pending`）
- [x] `refresh/supersede/revoke` 可执行，CAS 冲突可见。（2026-12-08：`mcpLifecycleTools.test.ts` S3-3 的 CAS 冲突与全链路用例）
- [x] 反思反馈进入召回评估样本；不可归因显式计数。（2026-12-08 S6：`recallEval.test.ts` 新用例——`reflection_feedback` 进样本，孤儿反馈（新事件 + 旧 `recall_feedback` 行）分别计入 `unattributedFeedback`，不摊进样本）
- [x] 净化/生长/生命周期/反馈看板同窗口联动。（2026-12-08：OPT-6 统一 30 天窗口；S3-5 看板候选改取 `lifecycle:op plan` 同一次演算，含派生记录候选）
- [x] 空态显示“0 条 + 最近事件 + 数据源”，不显示误导性 0。（2026-12-08：看板空态给出窗口天数、窗口内 0 条、最近事件=窗口内无、数据源=本机审计）

### 12.2 治理

- [x] 写回缺审批零写入；过期/已消费/改载荷/越权全部拒绝。（2026-12-08：S2 五类拒绝 + 越权用例）
- [ ] 审批消费与写回同事务；失败零半条记录。（**2026-12-08 收口：跨两张表做不到严格同事务，改为「claim → saveReflection 自身单事务 → 记账本 → 异常 unclaim」补偿式；已消费超 60s 无账本的孤儿审批在页面标「已消费·未记账」，不假装一致**）
- [x] 同幂等键重放返回首次结果；不同载荷冲突。（2026-12-08：写回幂等账本 + 审批五类拒绝用例）
- [ ] 纯 Reflection 写回不探 L0；源记忆写回探锁。（**2026-12-08 收口：前半由「L0 锁定态零探锁」用例钉住；后半无对象——S2 不存在源记忆写回路径，S3 生命周期执行器落地时再验**）
- [x] locked/pinned 只提案，不直改。（2026-12-08 S6：`lifecycleProposal.test.ts`「locked/pinned 提案 blocked，执行拒绝且状态不变」+「伪造已审批提案也不能绕过」）
- [x] 反思审计含租户/用户/会话/客户端；跨用户不可见。（2026-12-08 S6：`reflectionService.test.ts`「S0-1/S0-2：审计带身份与会话」；`reflectIpc.test.ts`「历史按租户/用户边界过滤」+ `mcpReflectTool.test.ts` 租户隔离用例）
- [x] 费用在三种 usage 组合下质量标记正确；`null` 不补 0。（2026-12-08 S6：上游报 total→`derived`；只报 prompt/completion→总 token 与费用 `estimated`（新用例，改掉此前把求和写成 `provider_reported`）；无 usage→`unavailable`，三者均有断言）

### 12.3 运营

- [x] 开关关闭时行为与当前逐字一致。（2026-12-08 S6：`reflectionService.test.ts`「S0-5：开关关闭明确拒绝并审计」「S1-A：开关关闭只写审计、不落运行记录」；派生注入默认关的用例断言输出与基线逐字一致）
- [x] 80 条评测集达标；引用非法 0；stale 泄漏 0。（2026-12-08 S6：`npm run eval:reflect` 80/80，报告 `specs/reports/reflect-eval-20261208.md`）
- [x] 灰度 ring 可切换、可回退、可审计。（2026-12-08 S6：`a24Caps.test.ts` 新用例——切换写 `ring_prev` 与 `param_save.ring_change`，一键回退再写回；页面 `ReflectFlagsCard.test.tsx` 覆盖按钮禁用态）
- [x] SLO 面板可查；告警阈值生效。（2026-12-08 S6：新增 `reflectionSlo.ts` + `reflect:slo` + 状态页第五张卡；`reflectionSlo.test.ts` 与 `reflectIpc.test.ts` 覆盖阈值、样本不足、端口缺失、7 天观察；阈值与 §10.2 一致）
- [x] 备份/恢复包含派生记录且引用校验通过。（2026-12-08 S6：`sqliteStorage.test.ts` 新用例——整库（含 WAL）复制到新路径后派生记录/证据可读，`sweepStaleReflections` 检查 1 条、零误标）

---

## 13. 风险与红线

| 风险 | 影响 | 缓解 |
|---|---|---|
| 多轮检索放大成本 | 费用/延迟上升 | 硬轮次、证据总数上限、总截止时间、按档位 |
| 派生知识污染事实 | 错误被复用 | DERIVED 标记、只作辅助、结论必须回链原始证据 |
| 心理模型自我强化 | 错误固化 | 刷新必须重新取原始证据；冲突不合并；可撤销 |
| 审批被绕过 | 未授权写回 | 服务端验签 + 单次消费 + 主体绑定；UI 不作为信任边界 |
| stale 传播滞后 | 过期证据被引用 | 读路径哈希复核为权威；sweep 只做清理/通知 |
| 反馈 join 修复引入重复计数 | 指标失真 | 事件不变、投影去重；强/弱分离；可归因率单列 |
| 表结构迁移失败 | 启动失败 | `IF NOT EXISTS`；失败回退只读模式；不删旧数据 |
| 评测集过拟合 | 假达标 | 固定集 + 盲测 + 人工抽检 + shadow |

**红线**：
1. 不物理删除记忆、不清 L0、不解锁/改锁。
2. 不把 implicit 当用户确认。
3. 不用派生记录覆盖事实。
4. 不把估算写成实测，不补零。
5. 不在未过闸门时宣称“已对齐”。

---

## 14. 附录

### 14.1 验收 SQL（只读）

```sql
-- 最近反思运行
SELECT request_id, project_id, user_id, budget_level, status, created_at
FROM reflect_runs ORDER BY created_at DESC LIMIT 20;

-- 反思反馈与归因
SELECT json_extract(detail,'$.event.reflection_id') AS reflection_id,
       json_extract(detail,'$.event.recall_id')     AS recall_id,
       json_extract(detail,'$.event.verdict')       AS verdict,
       json_extract(detail,'$.event.signal')        AS signal
FROM audit WHERE action='reflection_feedback'
ORDER BY ts DESC LIMIT 50;

-- 派生记录状态分布
SELECT kind, status, COUNT(*) FROM reflections GROUP BY kind, status;

-- stale 队列
SELECT COUNT(*) FROM reflect_stale_outbox WHERE processed_at IS NULL;

-- 审批消费
SELECT approval_id, subject, issued_at, expires_at, consumed_at
FROM reflect_approvals ORDER BY issued_at DESC LIMIT 20;

-- 生命周期结果
SELECT json_extract(detail,'$.status') AS status, COUNT(*)
FROM audit WHERE action='lifecycle_op' GROUP BY status;
```

### 14.2 审计串联示例

```text
reflect(request_id=req_A)
  → reflect_runs(request_id=req_A)
  → reflection_feedback(reflection_id=req_A, recall_id=req_R, evidence_ref=E2)
  → recall(request_id=req_R)  ← 评估样本来源
  → lifecycle_op(proposal_id=prop_X, status=applied)
  → reflections(reflection_id=rfl_Y, version=2, superseded_by=rfl_Z)
```

要求：任一环节可按 ID 找到上一环；缺失环节必须显式 `unavailable`，不能跳过。

### 14.3 文件影响面（预计）

| 文件 | 阶段 | 改动 |
|---|---|---|
| `src/core/memagent/reflectionService.ts` | S0/S1/S2 | 多轮、写回、审计、usage |
| `src/core/memagent/reflectContract.ts` | S0 | 新参数、预算 |
| `src/core/memagent/reflectTypes.ts` | S0/S1 | 新类型、状态 |
| `src/core/memagent/reflectionFeedback.ts` | S0 | join 字段 |
| `src/core/memagent/reflectionStore.ts` | S1 | 新增 |
| `src/core/memagent/reflectionRetrieval.ts` | S1 | 新增 |
| `src/core/memagent/reflectionApproval.ts` | S2 | 新增 |
| `src/core/memagent/reflectionProposal.ts` | S2 | 新增 |
| `src/core/memagent/reflectionEval.ts` | S4 | 新增 |
| `src/core/memagent/reflectionFlags.ts` | S0 | 新增 |
| `src/core/memagent/lifecycleProposal.ts` | S3 | 扩展动作 |
| `src/core/memagent/lifecycleOutbox.ts` | S1/S3 | stale 事件复用 |
| `src/core/memagent/sqliteStorage.ts` | S1 | 建表/索引 |
| `src/core/memagent/fileStorage.ts` | S1 | JSON 集合 |
| `src/core/memagent/types.ts` | S0/S1 | `LlmCallCtx`、存储接口 |
| `src/electron/reflectIpc.ts` | S2 | 审批/写回 |
| `src/electron/main.ts` | S1/S2 | 装配 |
| `src/web/reflect/*` | S1/S2/S3 | 记录/提案/审批 |
| `src/web/feedbackLoop/metrics.ts` | S3 | 统一窗口 |
| `src/web/growth/*`、`src/web/lifecycle/*` | S3 | 同窗口 |
| `specs/tasks/REFLECT-MEMORY.md` | 全程 | 回写状态 |
| `AGENTS.md`、`specs/code-map.md` | 收尾 | 边界与地图 |

### 14.4 术语

| 术语 | 含义 |
|---|---|
| 运行（run） | 一次 Reflect 请求的执行记录，含答案与 usage |
| 观察（observation） | 跨事实的窄范围归纳，可复用 |
| 心理模型（mental model） | 更稳定的综合认识，可刷新、可撤销 |
| 派生证据（derived） | 来自观察/心理模型的证据，非原始事实 |
| 提案（proposal） | 待审批的变更意图，不产生写入 |
| 审批（approval） | 人类对提案的签名授权，单次消费 |
| 幂等键 | 防重复写入的唯一键 |
| stale | 源证据变化导致派生记录失效 |
| 真值分型 | actual/provider_reported/derived/estimated/mixed/unavailable/stale |

---

## 15. 结论

- **当前差距的本质**：不是“缺一个页面”，而是缺“运行记录 + 派生知识 + 反馈闭环 + 执行器”四层。
- **100% 对齐的路径**：S0 把真值与多轮补齐；S1 把记录与派生补齐；S2 把审批与写回补齐；S3 把闭环补齐；S4 用评测与灰度证明；S5 才做图谱/时序增强。
- **可超越的边界**：治理、真值、回滚、隔离可以做到比公开实现更硬；但不得用“超越”掩盖 L0–L3 任一未达标项。
- **验收口径**：本文 §12 全勾选，且 §9.3 门槛全绿，才可对外宣称“100% 对齐或超越 Hindsight 式 Reflect”。

> 如果只能做一件事：先做 S0 的“运行落盘 + 多轮 + 反馈 join”。这三项决定页面有没有数据、评估能不能转、用户能不能感到“它在学习”；其余都是在此基础上加固。
