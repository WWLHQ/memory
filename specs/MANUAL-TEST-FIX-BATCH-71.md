# 批次 71 手动测试报告（S6 验收与发布闭环）

- 日期：2026-12-08（北京时间）
- 范围：SLO 面板 / 人工评分工具 / §12 验收补证 / 发布闸门判定
- 上位规格：`specs/tasks/REFLECT-HINDSIGHT-ALIGN.md` §12、§0.1.14
- 验收报告：`specs/reports/reflect-acceptance-20261208.md`

## 1. 安装包产物

| 项 | 值 |
|---|---|
| 路径 | `release/installer/MultiAgent Memory-0.1.0-setup.exe` |
| 大小 | 642,850,603 字节 |
| SHA256 | `8549770F1F1072A1B67607F88BAD5723ECB1233A4E6084A047E8A96882E4414E` |
| 主进程一致性 | `app.asar.unpacked/dist-electron/main.cjs` 与 `dist-electron/main.cjs` SHA256 均为 `2B240BF50D9A9FE633863336C4B48DC2B34F91F6D20F5DAD8AC69117D2A15FBD` |
| 产物标记 | 主进程含 `reflectSlo` / `reflect:slo` / `reflect_run_purge` / `purgeExpiredReflectRuns` 共 6 处 |
| 运行态 | 重启后 4 进程、8200–8204 全部 LISTENING、`main.log` 出现 `bootstrap:done`；`get_write_status` 返回 `l0_unlocked:false`（重启默认锁 L0，属预期） |

## 2. 改动清单（用户可感知）

1. **SLO 面板**：反思页「状态」新增第五张卡「SLO 观察（7 天窗口）」，展示可用性、P95(medium)、引用非法、stale 泄漏、写回孤儿率、审批过期率六项；样本不足显示「样本不足」，端口缺失显示「不可用」，观察不足 7 天判定恒「观察中」，不会因当前零异常就显示「达标」。
2. **人工评分工具**：`node tools/reflect-eval.mjs --manual-template <file>` 生成 80 条待评分模板（`score` 全为 `null`）；人工填写后 `--manual-score <file>` 复跑，≥10 条且均分 ≥4.0 才过闸门，否则发布闸门保持 `blocked_manual_pending`。
3. **验收补证**：孤儿反思反馈单列 `unattributedFeedback`（进生长审计 `skipped_unattributed`）；上游只报 prompt/completion 时总 token 与费用改标 `estimated`（不再冒充实测）；灰度 ring 切换/回退落 `ring_change` 审计；备份/恢复（含 WAL）后派生记录与引用校验用例化。
4. **验收报告**：`specs/reports/reflect-acceptance-20261208.md` 逐条列出 §12 判据、证据命令与结论；未达项（审批严格同事务、源记忆写回探锁、真实模型人工评分、7 天观察）单列并给处置。
5. **补齐 S1-1 遗留**：`reflect_runs` TTL 清理落地（启动 + 每日清理 `expires_at < now`，真删才写 `reflect_run_purge` 审计，0 条不写；SQLite/内存同口径，无端口如实跳过）。

## 3. 验证步骤（手动）

1. 打开「记忆管理 → 反思 → 状态」：能看到第五张卡；未产生过 Reflect 运行时显示「样本不足 / 观察中」，且不出现「达标」。
2. 参数页切换「灰度 ring」档位后再切回：审计 `param_save` 行含 `ring_change`，`cfg.reflect.ring_prev` 保留上一档。
3. 运行 `npm run eval:reflect`：80/80，机械门槛全绿；报告 `specs/reports/reflect-eval-20261208.md` 顶部显示「人工评分：已录入 0 条」。
4. 生成模板 `node tools/reflect-eval.mjs --manual-template specs/reports/reflect-manual-score-20261208.json`：80 条 `score` 均为 `null`。
5. 重启后 L0 默认锁定属预期；需在安全页重新解锁后采集/写入才继续。

## 4. 已知边界（不隐瞒）

- 真实模型人工评分 0/80：脚本评测只证明服务端契约；模板未预填任何分数。
- 7 天 SLO 观察从 2026-12-08 起算，真实数据根当前 `reflect` 审计 0 条（未配置模型），面板只能显示「样本不足 / 观察中」。
- 写回回滚率用「已消费 >60s 无账本行」的孤儿审批近似，不是严格事务计数器；stale 泄漏按读路径结构判据记 0 并单列拦截数。
- 12.2 审批严格同事务、源记忆写回探锁两项保持未勾选，理由见验收报告 §2。

## 5. 回退

- SLO 面板只读，不改任何运行路径；删除该卡不影响 Reflect。
- 人工评分文件是独立输入，不传 `--manual-score` 即回到未评分状态（闸门仍阻断）。
- 其余改动均为测试/审计增量；回退代码即恢复旧行为，无数据迁移。
