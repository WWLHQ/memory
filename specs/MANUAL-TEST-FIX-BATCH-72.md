# 批次 72 手动测试报告（反馈 / 生命周期 / 反思数据打通 · P0 + 模型门禁）

- 日期：2026-12-08（北京时间）
- 范围：P0 口径修复（F1–F4）+ Reflect 模型门禁修复 + 真账本端到端验收
- 方案文档：`specs/修复方案_反馈与生命周期数据打通_2026-12-08.md`（执行状态见其 §9）
- 数据根：`D:\MultiAgent Memory`；账本 `data/memories.sqlite.db`

## 1. 安装包产物

| 项 | 值 |
|---|---|
| 路径 | `release/installer/MultiAgent Memory-0.1.0-setup.exe` |
| 大小 | 642,854,107 字节 |
| SHA256 | `F3F51A69DF84E234F15D523A24650BCBDBBB49F44F4F15F899B7E26DD8E85D97` |
| 主进程一致性 | `app.asar.unpacked/dist-electron/main.cjs` 与 `dist-electron/main.cjs` SHA256 相同 |
| 产物标记 | 主进程含 `gateway:auto`（模型门禁）与 `filtered_by_scope`（plan 读口径）各 1 处 |
| 运行态 | 4 进程、8200–8204 全部 LISTENING、`main.log` 有 `bootstrap:done` |

## 2. 改动清单（用户可感知）

1. **反馈看板「闭环四段」不再静默为 0**：反馈 / 净化 / 生长 / 生命周期每段下面都写明原因（窗口内无裁决、只读演算迁移 N 条、策略未启用或无降档事件、无 applied 需先审批）；读数为 `null` 时显示「不可核算」而不是 0。
2. **生命周期「候选」从 0 变回真实值**：plan 的读口径改回「租户边界 + 他人私有池隔离」，不再被成员令牌的项目作用域整片过滤。真账本实测候选 **2483 条**（archive 32 / merge 2450 / trust_adjustment 1），并回报 `filtered_by_scope` 与 `scope_rule`。
3. **候选表只渲染前 200 条**（真实账本四位数会卡死页面），顶部如实标「候选共 N 条，本页只渲染前 200 条」。
4. **反思「记录」页不再空白**：运行记录为空但审计有 `reflect` 行时，直接展示审计流水并写明「只保留证据 / 用量，不会回填成完整回答」。
5. **反思终于能跑通真实模型**：`listModels()` 是路由台账（云端引擎未配代理单价/配额时不入表），此前被当成「没有模型」，导致 agens / openrouter 直调 200 却报 `LLM_UNAVAILABLE`。新增 `LlmProvider.usable?()` 自证口，Reflect 在台账为空但网关可用时退化为「网关自动选路」并如实标注 `gateway:auto`。
6. **本机不可用引擎已停用**：`ollama`（未安装，端口 9931 无监听）与 `Agnes_hub`（不可达）改为 `enabled:false`，让 3 引擎预算落在实测可用的 agens / openrouter / zhipu 上。
7. **反思结论自动落库（免人工审批，默认开）**：写策略新增「自动落库 · 免人工审批」并作为默认档。成功反思只要过证据/冲突门槛（≥2 条独立证据、无未决冲突、正文非空），就直接写 `reflections` + 版本 + 证据 + 链接，不再要求签名审批；失败只降级（审计 `WRITEBACK_SAVE_FAILED`），不阻断结论。参数 `reflect.auto_persist=false` 才回到「必须审批」。
8. **模型没接通的常驻提示**：反思页顶部常驻「反思模型没有接通」提示（来自最近一条 `LLM_UNAVAILABLE` 审计或本次失败），指向「参数 → 模型引擎」，并明确声明不会用模板或旧结论冒充。
9. **反思页 P1 作用域拦截已修**：`reflect_memory` / 页面 `reflect:run` 的门禁此前严格按 `scope_project_ids` 判定，成员账号（scope 只有 P-shared / P-<自己>）在反思页永远报「当前 MCP 令牌作用域不含项目 P1」。现改为与 `lifecycle_op plan` 同口径：只隔离**他人私有池**，general / shared 池对同租户可见。
10. **「是否开启后台自动反思」交给用户在 UI 决定**：参数页「反思」卡片新增开关「后台自动反思」（`reflect-auto-shadow`），开启即 `shadow_sample=20%`、关闭即 `0`，下方百分比仍可微调；不再需要改配置文件。开关会写回参数快照并留动作日志，默认关。

## 3.1 真机端到端（2026-12-09 00:17，管理员登录后点「开始反思」）

| 项 | 结果 |
|---|---|
| 反思结果 | 审计 `0feb1251…d03d`，状态「已写回」，6 条证据 / 0 冲突 / 4 条结论 |
| `reflections` | 0 → **1**（`refl_fc312f56f37bbc75`，P1，active，v1） |
| `reflection_versions` | 0 → **1** |
| `reflection_evidence` | 0 → **6**（E1–E6 真实 mem_id + content_hash） |
| `reflect_runs` | 1 → **2** |
| stale 传播 | **已验证**：手动编辑一条被引用记忆（v3→v4，正文加「（stale验证）」）→ 60s 内 `reflect_stale_outbox` 出现 `stale_marked:1`、派生记录 `active→stale_pending`；改回原文（v6，哈希一致）→ 下一次反思复核 `stale_pending→active`（真实 revive） |

## 3. 验收证据（真账本，非契约测试）

| 项 | 改前 | 改后（实测） |
|---|---|---|
| 成员视角生命周期候选 | 0 条 | **2483 条**，`scope_rule=tenant`、`filtered_by_scope=0` |
| 生命周期审批 → 生效 | `lifecycle_op` 0 条 | 管理员 approve `signature_status=signed` → apply `status=applied`，记忆版本 4→5，`lifecycle_op` 审计 `applied` 落库 |
| `reflect_memory` | 连续 `LLM_UNAVAILABLE`（704ms 即失败） | 成功：3 条结论 / 0 冲突 / 6 条证据，`ok:true`，耗时正常 |
| `reflect_runs` | 0 行 | **1 行**（可回放运行记录，`persistRuns` 默认开） |
| `reflections` | 0 行 | 0 行（**符合设计**：`reflect.writeback=off`，需管理员开启写回后审批/存草稿） |
| 反馈强标签（30 天窗） | 页面 0 | confirm 14 / reject 2 → `reject_rate=12.5%` |

被归档的记忆：`mem_01M89DJA3SHNX38S9847B6M87P`（cold、从未被引用、v4→v5）。属可恢复操作：`manage_memory(action=restore)` 即可还原。

## 4. 验证步骤（手动）

1. 打开「记忆管理 → 反馈看板」：四段下面都有原因文案；「生命周期」页签四列不再是清一色 0（生效列 1）。
2. 打开「记忆管理 → 生命周期」：候选显示 2483，顶部提示「只渲染前 200 条」；点「刷新候选」走零写入演算。
3. 打开「记忆管理 → 反思 → 记录」：默认看到 1 条可回放运行记录（本轮 23:36 那次）；本轮之前的运行只出现在审计里。
4. 打开「记忆管理 → 反思 → 反思」发起一次运行：应返回 3 条结论、6 条证据，不再报「模型不可用」。
5. 重启后 L0 默认锁定（`get_write_status.l0_unlocked=false`），需在安全页重新解锁后采集/写入才继续 —— 预期安全行为。

## 5. 已知边界（不隐瞒）

- **派生知识（reflections 四表）已接通**：真机点一次「开始反思（自动落库）」即产生 1 条派生记录 + 1 版 + 6 条证据（见 §3.1）。再跑一次会继续累加。
- **stale 传播（F6）已真机验证**：证据记忆正文被手动编辑后 60s 内标记 `stale_pending`，改回原文后在下一次反思复核中复活为 `active`。注意 `manage_memory.delete` 默认不开放（需 `MCP_ALLOW_DELETE=1`），因此删除路径不是常规触发口，正文编辑/改写才是。
- **后台自动反思由 UI 开关控制**：参数页开关默认关；开启后按 `shadow_sample`（默认 20%）抽样，60 秒扫一次最近 10 分钟召回，会持续消耗模型 token。
- **回退了一处未完成的生长默认值改动**：工作树里原有一处把 `DEFAULT_EVOLUTION.mode` 从 `suggest` 改为 `auto` 的改动，但配套的 4 个测试文件（mcpGrowthTools / rankWeightStep / evolutionSettingsCard / evolutionRun）未同步，导致 8 个用例红。已把该改动备份到 `specs/reports/GROWTH-AUTO-DEFAULT-WIP-2026-12-09.patch` 并回退，保持「默认只出建议」的安全档；要启用 auto 需单独一轮补齐配套测试与行为验证。
- **`refresh` 生命周期动作**仍如实 `blocked`（需重跑 LLM + 证据重校验，单独排期）。
- **`refresh` 生命周期动作**仍如实 `blocked`（需重跑 LLM + 证据重校验，单独排期）。
- **反馈补 `recall_id`（F9）** 未做；生命周期去重目前靠 `request_id` 兜底，语义正确但 `distinctRecalls` 不是「按召回」原意。
- 本轮用的限时成员令牌（`e2e-member-check-20261208`）仅用于验收 plan 读口径，1 小时后自动失效；不影响管理员主令牌。

## 6. 回退

- 模型门禁：删掉 `reflectionService.ts` 的 `usable?.()` 兜底即回到旧行为（会重新出现 `LLM_UNAVAILABLE`）。
- plan 读口径：把 `memoryInAccountScope && (classifyProject !== 'user' || projectInScope)` 换回 `memoryInAccountScope && projectInScope` 即回到「成员候选 0」。
- 四段原因 / 记录页兜底：纯展示层，删除对应 JSX 即恢复旧观感，不影响数据。
- 被归档记忆可用 `manage_memory(action=restore)` 还原；`reflect_runs` 新增行不影响记忆正文。
- 引擎启停：`config/llm-config.json` 的 `enabled` 字段改回 `true` 即恢复旧引擎池。
