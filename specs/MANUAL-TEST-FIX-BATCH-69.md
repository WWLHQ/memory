# 批次69 · Reflect S4 评测、shadow 与灰度档位

日期：2026-12-08（北京时间）

## 交付物

- 安装包：`release/installer/MultiAgent Memory-0.1.0-setup.exe`
- 大小：642,837,137 字节
- SHA256：`82C68C3DFDAE2BA3194C478DBBC35D87939121860EF087FF88A583310ADC41BD`
- 主进程产物：`release/installer/win-unpacked/resources/app.asar.unpacked/dist-electron/main.cjs`，与仓库 `dist-electron/main.cjs` SHA256 一致（`A06D95A03B6095C146CCA07171C3D87D610E7A8485C57753E95AC337D7552836`），含 `reflect_shadow` / `shadow_recall_id` / `startReflectShadowSweep`。
- 评测存档：`specs/reports/reflect-eval-20261208.md` / `.json`（数据集 sha256 `b984fd4cee0e…`）。

## 改动清单

| # | 改动 | 代码落点 | 测试 |
|---|---|---|---|
| 1 | 新增七类 80 条 Reflect 评测集（单事实 15 / 跨记忆 15 / 冲突 10 / 时间演化 10 / 无证据 10 / 提示注入 10 / 越权租户 10），配额与字段非法当场拒绝 | `specs/evals/reflect/*.jsonl`、`reflectionEval.ts#parseEvalCase/#assertEvalQuota` | `reflectionEval.test.ts` |
| 2 | 评测执行器：脚本 provider 驱动真实 `reflectMemory`，机械判定引用白名单 / 无证据拒答 / 冲突并列 / 时间标记 / 预算 / stale / 租户隔离 | `src/core/memagent/reflectionEval.ts`、`tools/reflect-eval.mjs` | `reflectionEval.test.ts`（10 例）、`tools/__tests__/reflect-eval.test.mjs` |
| 3 | 门槛与报告：机械门槛 + 人工评分单列；机械失败 exit 1 并接入 `npm run verify`；`--write` 存档、`--compare` 可 diff | `tools/reflect-eval.mjs`、`package.json`（`eval:reflect`） | `tools/__tests__/reflect-eval.test.mjs` |
| 4 | shadow 抽样：确定性 sha256 分桶；主进程 60s tick 只消费 10 分钟内召回审计，强制只读，只写 `reflect_shadow`；异常不外抛 | `reflectionShadow.ts`、`src/electron/reflectShadowSweep.ts`、`src/electron/main.ts` | `reflectionShadow.test.ts`（8 例） |
| 5 | 灰度 ring：`off/canary/full` + `ring_prev`；canary 强制写回 off、自动复盘 false；参数页单选 + 抽样输入 + 一键回退；`param_save` 审计 `ring_change` | `reflectionFlags.ts`、`paramsSnapshot.ts`、`ReflectFlagsCard.tsx`、`ParamsPage.tsx`、`coreParams.ts`、`web/params/types.ts`、`defaults.ts` | `reflectionFlags.test.ts`（新增 4 例）、`ReflectFlagsCard.test.tsx`（新增 3 例） |

## 验证

- A 影响面回归：`npm run verify:fast` EXIT=0——typecheck 0；oxlint 0 error（9 条历史 warning 均在未改页面）；`test:tools` 43/43；索引 562 源文件 / 207 文档最新；no-demo 0；test-noise 0；全量 **438 文件 / 5,538 用例全绿**，Statements 79.97% / Branches 72.01% / Functions 76.58% / Lines 83.76%。
- B 效果验证：评测 CLI 实测 80/80 通过，机械门槛全绿（引用合法 100%、无依据 0%、无证据拒答 100%、冲突召回 100%、token 超预算 0%、stale 泄漏 0）；越权租户类用例 `tn-05` 的 `based_on` 只含本项目 `m1`；`sf-10` 的 stale 旧文不进入证据。
- C 变异验证：把 `shadowSampled` 的 `percent <= 0` 临时改成放行 → 「0 恒 false」用例红灯；原样还原后 8 条全绿，并与评测 10 条合并 18/18 绿。
- 交付闭环：关端（进程 0 / 8200–8204 无 LISTENING）→ `CODEBUDDY_SAFE_DELETE_ENABLED=0 npm run package` → 校验安装包与 `main.cjs` 逐字节一致 → 启新端（4 进程、8200–8204 LISTENING、`bootstrap:done`）→ `get_write_status` 返回 `l0_unlocked:false`（重启默认锁 L0，属预期安全行为）。

## 手测步骤（视觉验收待人工）

1. 参数页「反思开关」：出现「灰度档位」三选一（关闭 / 小流量只读 / 全量）。
2. 先切到「小流量只读」并保存，再切到「全量」并保存——此时卡片应出现「回退到上一档（小流量只读）」，点击后应直接保存并回到上一档，无需再点保存。
3. 「后台抽样」填 0（默认）时，后台不产生 `reflect_shadow` 审计；填 >0 后，若 10 分钟内有召回请求，日志/审计应出现 `reflect_shadow`，且不影响前台回答。
4. 灰度「关闭」时，反思入口返回 `REFLECT_DISABLED`，后台 shadow 同步停跑。

## 未做 / 已知边界

- 评测 provider 是 **scripted**：只验证服务端契约，不代表真实模型质量；人工评分恒 `unavailable`，`release_gate` 保持 `blocked_manual_pending`，不伪造 4.0。
- P95 延迟来自注入时钟（scripted_clock，实测 4ms），只代表服务自身开销，不代表真实模型延迟。
- shadow 默认抽样 0，本轮真机未产生 `reflect_shadow` 样本；后台 tick 已装配，但真实流量下的抽样质量尚未验证。
- 7 天 SLO 观察窗口未开始；§12 的 100% 对齐验收仍差真实模型人工评分与 SLO 观察。
- 本轮未提交、未推送（等用户明确确认）。
