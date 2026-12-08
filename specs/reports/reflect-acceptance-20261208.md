# Reflect 验收报告（S6 · 2026-12-08）

- 规格：[`../tasks/REFLECT-HINDSIGHT-ALIGN.md`](../tasks/REFLECT-HINDSIGHT-ALIGN.md) §12
- 评测存档：[`reflect-eval-20261208.md`](./reflect-eval-20261208.md) / `.json`
- 人工评分模板：[`reflect-manual-score-20261208.json`](./reflect-manual-score-20261208.json)
- 结论：**机械项全部通过；发布闸门 `blocked_manual_pending`**（真实模型人工评分 0/80、7 天 SLO 观察未满）。

## 1. 自动可验证项（逐条证据）

复跑命令（任一用例均可单独跑）：

```bash
npx vitest run src/core/memagent/__tests__/reflectionService.test.ts
npx vitest run src/core/memagent/__tests__/reflectionRetrieval.test.ts
npx vitest run src/core/memagent/__tests__/sqliteStorage.test.ts
npx vitest run src/core/memagent/__tests__/recallEval.test.ts
npx vitest run src/core/memagent/__tests__/reflectionSlo.test.ts
npx vitest run src/core/memagent/__tests__/reflectionEval.test.ts
npx vitest run src/electron/__tests__/reflectIpc.test.ts
npx vitest run src/web/models/__tests__/a24Caps.test.ts
npx vitest run src/web/reflect/__tests__/ReflectPage.test.tsx
npm run eval:reflect
```

| § | 判据 | 证据（测试 / 命令） | 结论 |
|---|---|---|---|
| 12.1 | medium 下真实 2 轮、审计可复算 | `reflectionService.test.ts`「S0-3：search_plan 触发第二轮检索」断言轮次与 `usage.rounds` | 通过 |
| 12.1 | `max_tokens` 进 provider 请求、截断可识别 | `reflectionService.test.ts`「S0-1/S0-2：审计带身份与会话，max_tokens 真正下传」；`llmGateway.test.ts` 截断用例 | 通过 |
| 12.1 | 成功运行落 `reflect_runs`、重启可回放 | `sqliteStorage.test.ts`「close 后重开同路径：按 request_id 读回全文、证据、用量（重启回放）」 | 通过 |
| 12.1 | 观察/心理模型可生成、持久化、版本化、刷新、撤销 | S3-3 全链路用例（见 §0.1.9） | 通过 |
| 12.1 | 派生证据只在 Reflect 内用，结论至少引 1 条原始事实 | `reflectionService.test.ts`「只引 M* 不引 E* → `CITATION_INVALID`」+「引 E+M → 通过」 | 通过 |
| 12.1 | 源变更后派生记录下一次检索前退出候选 | `reflectionRetrieval.test.ts` 源哈希变更/源已删不注入；`reflectionService.test.ts` 读路径 sweep 标 `stale_pending` | 通过 |
| 12.1 | `refresh/supersede/revoke` 可执行、CAS 冲突可见 | `mcpLifecycleTools.test.ts` S3-3 | 通过 |
| 12.1 | 反思反馈进召回评估样本；不可归因显式计数 | `recallEval.test.ts`「S6 验收 12.1」：新事件进样本，孤儿反馈（新事件 + 旧行）分别计入 `unattributedFeedback` | 通过 |
| 12.2 | 写回缺审批零写入；五类拒绝 | S2 用例（见 §0.1.8） | 通过 |
| 12.2 | 同幂等键重放返回首次结果 | 写回幂等账本 + 审批拒绝用例 | 通过 |
| 12.2 | locked/pinned 只提案不直改 | `lifecycleProposal.test.ts`「locked/pinned 提案 blocked，执行拒绝且状态不变」「伪造已审批提案也不能绕过」 | 通过 |
| 12.2 | 反思审计含租户/用户/会话/客户端；跨用户不可见 | `reflectionService.test.ts`「S0-1/S0-2：审计带身份与会话」；`reflectIpc.test.ts`「历史按租户/用户边界过滤」；`mcpReflectTool.test.ts` 租户用例 | 通过 |
| 12.2 | 费用三种 usage 组合质量标记正确、`null` 不补 0 | `reflectionService.test.ts`：上游报 total → `derived`；只报 prompt/completion → 总 token 与费用 `estimated`（S6 新用例）；无 usage → `unavailable` | 通过 |
| 12.3 | 开关关闭行为逐字一致 | `reflectionService.test.ts`「S0-5：开关关闭明确拒绝并审计」「S1-A：开关关闭只写审计、不落运行记录」；派生注入默认关用例 | 通过 |
| 12.3 | 80 条评测集达标；引用非法 0；stale 泄漏 0 | `npm run eval:reflect -- --manual-score specs/reports/reflect-manual-score-20261208.json --write`：80/80 | 通过 |
| 12.3 | 灰度 ring 可切换/回退/审计 | `a24Caps.test.ts`「S6 验收 12.3」：切换写 `ring_prev` 与 `param_save.ring_change`，回退再写回 | 通过 |
| 12.3 | SLO 面板可查、告警阈值生效 | `reflectionSlo.test.ts`（6 条）+ `reflectIpc.test.ts`「S6：SLO 面板真读窗口内审计」+ `ReflectPage.test.tsx` 状态页第五张卡 | 通过 |
| 12.3 | 备份/恢复含派生记录且引用校验通过 | `sqliteStorage.test.ts`「备份/恢复（验收 12.3）」：整库（含 WAL）复制后记录/证据可读，`sweepStaleReflections` 检查 1 条、零误标 | 通过 |

## 2. 未能自动验证、如实阻断的项

| § | 判据 | 现状 | 处置 |
|---|---|---|---|
| 12.2 | 审批消费与写回严格同事务 | 跨两张表做不到严格同事务，现为「claim → `saveReflection` 单事务 → 记账本 → 异常 unclaim」补偿式；孤儿审批页面标「已消费·未记账」 | 保持未勾选；不假装原子 |
| 12.2 | 源记忆写回探锁 | S2 无源记忆写回路径；S3 生命周期只改 L1–L6 状态/正文，不重写 L0 | 保持未勾选；等出现 L0 重写路径再验 |
| 12.3 | 真实模型人工评分 ≥4.0 | 评测执行器为 scripted，人工评分 0/80（模板全是 `null`） | `blocked_manual_pending`；用模板录入 ≥10 条后复跑 `--manual-score` |
| 12.3 | 7 天 SLO 观察 | 观察从 2026-12-08 起算；真实数据根当前 `reflect` 审计 0 条（未配置模型），面板显示 `样本不足 / 观察中` | 观察满 7 天且指标全绿后，面板 verdict 才会变 `pass` |

## 2.1 S0–S6 与方案逐阶段对照（2026-12-08 复核）

| 阶段 | 方案要求 | 复核结论 | 差异 / 边界 |
|---|---|---|---|
| S0 | 审计租户、`max_tokens`、多轮检索、反馈 join、开关骨架、费用质量 | 全部落地，§12.1 相关项 8/8 有测试证据 | 无功能缺口 |
| S1 | 运行记录、派生四表、stale 读路径、派生注入、outbox、记录页、备份 | 全部落地 | JSON 后端未接（桌面默认 SQLite，未接即如实降级）；本轮补齐 S1-1 TTL 清理 |
| S2 | 提案、审批、原子写回、页面入口、纯派生不探 L0 | 全部落地 | 审批跨表为补偿式，非严格同事务；源记忆写回路径不存在，探锁无对象 |
| S3 | 反馈撤销/改判、六类净化候选、生命周期 CAS、outbox 重放、看板同窗口、角色矩阵 | 全部落地 | 审批签名不落盘，重启不能自动重放已签发未执行写回 |
| S4 | 80 条评测集、执行器、门槛、shadow、ring | 全部落地，80/80 | 评测 provider 为 scripted；shadow 真机无样本（默认抽样 0） |
| S5 | 时间索引、实体图、Directives、Webhook、回答风格 | 五项全部落地，均独立开关 | 均为词法/单时间点等已声明增强边界 |
| S6 | 验收与发布闭环 | SLO 面板、人工评分工具、§12 补证、S1-1 TTL 补齐 | 真实模型人工评分 0/80、7 天观察未满 → `blocked_manual_pending` |

**复核动作**：本轮把 S1-1 表里仍标「未做」的 TTL 清理补齐（`purgeExpiredReflectRuns` + 启动/每日清理 + 真删才审计），并补 3 条用例；其余「差异」均为方案已声明的诚实边界，不是未实现的功能。

## 3. SLO 面板口径（避免误读）

| 指标 | 数据源 | 阈值 | 样本不足时 |
|---|---|---|---|
| 可用性 | reflect 审计（排除 `REFLECT_DISABLED` / `WRITE_NOT_SUPPORTED` / `FORBIDDEN` / `INVALID_ARGUMENT`） | 目标 ≥99.5%；<95% 告警 | `insufficient_data` |
| P95 延迟（medium） | 成功审计中 `usage.budget_level=medium` 的 `latency_ms` | 目标 ≤20s；>30s 告警 | `insufficient_data` |
| 引用非法 | 审计 `code=CITATION_INVALID` | 目标 0；≥1 告警 | `insufficient_data` |
| stale 泄漏 | 读路径注入前逐条哈希复核；单列本窗口拦截数 | 目标 0 | 无 reflect 审计时 `insufficient_data` |
| 写回回滚（孤儿近似） | 已消费 >60s 仍无账本行的审批 / 已消费审批 | 目标 ≤1%；>5% 告警 | 端口缺失 `unavailable`、0 条 `insufficient_data` |
| 审批过期率 | 窗口内签发且未消费、已过期 | 目标 ≤10%；>30% 告警 | 端口缺失 `unavailable`、0 条 `insufficient_data` |

观察窗口：`REFLECT_SLO_REQUIRED_DAYS = 7`；不足 7 天 verdict 恒 `observe`，即使六项全绿也不显示 `pass`。

## 4. 人工评分与 7 天观察操作步骤

```bash
# 1) 生成/刷新待评分模板（80 条，score 全为 null）
node tools/reflect-eval.mjs --manual-template specs/reports/reflect-manual-score-20261208.json
# 2) 用真实模型跑完 80 条后，人工按 1–5 填 score（至少 10 条）
# 3) 复跑评测并写入报告
node tools/reflect-eval.mjs --manual-score specs/reports/reflect-manual-score-20261208.json --write
# 4) 观察满 7 天后打开「记忆管理 → 反思 → 状态」，确认 SLO 卡 verdict=达标
```

真实模型输出如何进入评测集：当前 `provider_mode=scripted` 只验证服务端契约；真实模型评测需另接 provider（规格 §9.1），本报告不把它算作已完成。

## 5. 三栏闸门（本轮）

| 闸门 | 证据 |
|---|---|
| A 影响面回归 | `verify:fast` EXIT=0：typecheck 0、oxlint 0 error（9 条历史 warning 未改动页面）、`test:tools` 43/43、索引 569 源文件/209 文档最新、no-demo 0、test-noise 0；全量 **444 文件 / 5,580 用例全绿**；覆盖率 Statements 79.91% / Branches 71.97% / Functions 76.58% / Lines 83.72% |
| B 效果验证 | SLO：IPC 用例喂入真实形状审计，断言 `citation_invalid=1`、`p95=1200ms`、审批端口缺失时报 `insufficient_data`（旧实现会崩或补 0）；UI 用例断言状态页第五张卡、观察 2.5/7 天时显示「观察中」且不宣称通过。人工评分：未录入→`unavailable`+`blocked_manual_pending`；满 10 条 5 分→`pass`；2 分→`blocked_threshold`。孤儿反馈：2 条计入 `unattributedFeedback`、样本仍 1 条。ring：切换/回退各落一条 `ring_change` 审计。备份：复制库后派生记录可读、零误标 |
| C 变异验证 | ① `availabilityIndicator` 临时恒 `ok` → `reflectionSlo.test.ts` **1 条红灯**（可用性告警），还原后 6 条全绿；② `manualEnough` 临时改 `true` → `reflectionEval.test.ts` **3 条红灯**（未录入 / 样本不足），还原后 14 条全绿；③ TTL 过期判断短路为 `false &&` → `reflectionStore.test.ts` **1 条红灯**（过期记录未删），还原后 13 条全绿 |
