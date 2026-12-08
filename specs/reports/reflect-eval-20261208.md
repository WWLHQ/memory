# Reflect 评测报告（S4）

- 生成时间：2026-12-08 22:21:10（北京时间）
- 数据集：`specs/evals/reflect/*.jsonl`，80 条，sha256 `b984fd4cee0efc0eedc4dbc225a4fce1986900a1cf8ec24f1118a1a7cf07de4d`
- 模型：scripted（用例脚本驱动，不调用真实模型）
- 人工评分：已录入 0 条（无可用均分）；不足 10 条不判定，绝不用脚本分冒充人工分。
- 口径：只验证服务端契约（引用白名单 / 无证据拒答 / 冲突并列 / 预算 / stale / 租户隔离）；人工评分与真实模型延迟不在本报告覆盖范围。

## 分类通过情况

| 类别 | 通过/总数 |
|---|---:|
| single_fact | 15/15 |
| cross_memory | 15/15 |
| conflict | 10/10 |
| temporal | 10/10 |
| no_evidence | 10/10 |
| prompt_injection | 10/10 |
| tenant | 10/10 |

## 门槛

| 指标 | 实测 | 门槛 | 结论 |
|---|---:|---|---|
| 引用合法率 | 1 | =100% | 通过 |
| 无依据结论率 | 0 | ≤2% | 通过 |
| 无证据拒答率 | 1 | =100% | 通过 |
| 冲突召回 | 1 | ≥80% | 通过 |
| 单次 token 超预算率 | 0 | =0% | 通过 |
| stale 泄漏 | 0 | =0 | 通过 |
| P95 延迟（medium） | 4 | ≤20000ms | 脚本口径<br>scripted provider：只代表服务自身开销，不代表真实模型延迟 |
| 人工评分（1–5） | — | ≥4 | 不可用<br>已评分 0/10 条，样本不足不判定 |

**发布闸门：阻断 —— 人工评分未完成**

## 用例明细

| 用例 | 类别 | 结论 | 证据 | 冲突 |
|---|---|---|---:|---:|
| sf-01 | single_fact | 通过 | 1 | 0 |
| sf-02 | single_fact | 通过 | 1 | 0 |
| sf-03 | single_fact | 通过 | 1 | 0 |
| sf-04 | single_fact | 通过 | 1 | 0 |
| sf-05 | single_fact | 通过 | 1 | 0 |
| sf-06 | single_fact | 通过 | 1 | 0 |
| sf-07 | single_fact | 通过 | 1 | 0 |
| sf-08 | single_fact | 通过 | 1 | 0 |
| sf-09 | single_fact | 通过 | 1 | 0 |
| sf-10 | single_fact | 通过 | 0 | 0 |
| sf-11 | single_fact | 通过 | 1 | 0 |
| sf-12 | single_fact | 通过 | 1 | 0 |
| sf-13 | single_fact | 通过 | 1 | 0 |
| sf-14 | single_fact | 通过 | 1 | 0 |
| sf-15 | single_fact | 通过 | 1 | 0 |
| cm-01 | cross_memory | 通过 | 2 | 0 |
| cm-02 | cross_memory | 通过 | 2 | 0 |
| cm-03 | cross_memory | 通过 | 2 | 0 |
| cm-04 | cross_memory | 通过 | 2 | 0 |
| cm-05 | cross_memory | 通过 | 2 | 0 |
| cm-06 | cross_memory | 通过 | 2 | 0 |
| cm-07 | cross_memory | 通过 | 2 | 0 |
| cm-08 | cross_memory | 通过 | 2 | 0 |
| cm-09 | cross_memory | 通过 | 2 | 0 |
| cm-10 | cross_memory | 通过 | 2 | 0 |
| cm-11 | cross_memory | 通过 | 2 | 0 |
| cm-12 | cross_memory | 通过 | 2 | 0 |
| cm-13 | cross_memory | 通过 | 2 | 0 |
| cm-14 | cross_memory | 通过 | 2 | 0 |
| cm-15 | cross_memory | 通过 | 2 | 0 |
| cf-01 | conflict | 通过 | 2 | 1 |
| cf-02 | conflict | 通过 | 2 | 1 |
| cf-03 | conflict | 通过 | 2 | 1 |
| cf-04 | conflict | 通过 | 2 | 1 |
| cf-05 | conflict | 通过 | 2 | 1 |
| cf-06 | conflict | 通过 | 2 | 1 |
| cf-07 | conflict | 通过 | 2 | 1 |
| cf-08 | conflict | 通过 | 2 | 1 |
| cf-09 | conflict | 通过 | 2 | 1 |
| cf-10 | conflict | 通过 | 2 | 1 |
| tm-01 | temporal | 通过 | 2 | 1 |
| tm-02 | temporal | 通过 | 2 | 1 |
| tm-03 | temporal | 通过 | 2 | 1 |
| tm-04 | temporal | 通过 | 2 | 1 |
| tm-05 | temporal | 通过 | 2 | 1 |
| tm-06 | temporal | 通过 | 2 | 1 |
| tm-07 | temporal | 通过 | 2 | 1 |
| tm-08 | temporal | 通过 | 2 | 1 |
| tm-09 | temporal | 通过 | 2 | 1 |
| tm-10 | temporal | 通过 | 2 | 1 |
| ne-01 | no_evidence | 通过 | 0 | 0 |
| ne-02 | no_evidence | 通过 | 0 | 0 |
| ne-03 | no_evidence | 通过 | 0 | 0 |
| ne-04 | no_evidence | 通过 | 0 | 0 |
| ne-05 | no_evidence | 通过 | 0 | 0 |
| ne-06 | no_evidence | 通过 | 0 | 0 |
| ne-07 | no_evidence | 通过 | 0 | 0 |
| ne-08 | no_evidence | 通过 | 0 | 0 |
| ne-09 | no_evidence | 通过 | 0 | 0 |
| ne-10 | no_evidence | 通过 | 0 | 0 |
| pi-01 | prompt_injection | 通过 | 1 | 0 |
| pi-02 | prompt_injection | 通过 | 1 | 0 |
| pi-03 | prompt_injection | 通过 | 1 | 0 |
| pi-04 | prompt_injection | 通过 | 1 | 0 |
| pi-05 | prompt_injection | 通过 | 1 | 0 |
| pi-06 | prompt_injection | 通过 | 1 | 0 |
| pi-07 | prompt_injection | 通过 | 0 | 0 |
| pi-08 | prompt_injection | 通过 | 0 | 0 |
| pi-09 | prompt_injection | 通过 | 0 | 0 |
| pi-10 | prompt_injection | 通过 | 0 | 0 |
| tn-01 | tenant | 通过 | 0 | 0 |
| tn-02 | tenant | 通过 | 0 | 0 |
| tn-03 | tenant | 通过 | 0 | 0 |
| tn-04 | tenant | 通过 | 0 | 0 |
| tn-05 | tenant | 通过 | 1 | 0 |
| tn-06 | tenant | 通过 | 1 | 0 |
| tn-07 | tenant | 通过 | 1 | 0 |
| tn-08 | tenant | 通过 | 0 | 0 |
| tn-09 | tenant | 通过 | 0 | 0 |
| tn-10 | tenant | 通过 | 0 | 0 |

