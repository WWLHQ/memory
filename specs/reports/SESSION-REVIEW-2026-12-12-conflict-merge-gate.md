# 会话复盘：冲突裁决合并被质量门误杀（2026-12-12）

## 1. 现象
用户在冲突裁决页对一对「项目文档规划」记忆点「合并 → 确认执行」，toast 显示：
「裁决未执行 · 合并内容未通过 L0→L1 质量门：助手能力清单段，无可用信息」，回执 `req_01M9MR69F58QN3H0D6N9D5W3ZY`。
用户给出截图与回执，要求按诊断修复。

## 2. 误判路径
- 先怀疑前端 toast / 状态判定（`DisputePage.tsx`），读完确认它只是如实展示内核原因，不参与判定。
- 再怀疑质量门规则过严，想改 `metaReplyReason` 的段级口径；但直接拿真实两条记忆跑 `checkL0ToL1Quality`：单条均 PASS，只有拼接后 BLOCK（`capability_list`）。这条证据把方向从「门太严」纠正为「调用方式错」。
- 用回执查 SQLite `audit` 表：`req_01M9MR69F58QN3H0D6N9D5W3ZY` 只在用户自己这条消息的 recall 行出现，没有 `conflict_resolve` / `memory_op` 落账——回执不可追溯是真问题，不是用户看错。

## 3. 真因
`src/core/memagent/conflict.ts` 的 merge 分支把两条正文拼成 `【合并】A ⟷ B` 后整体送 `checkL0ToL1Quality`。
`qualityGate.ts:metaReplyReason` 的段级判定（v5）：当全段无硬事实时，按顿号/逗号切出的子句里「能力清单片段」≥2 即拦。「需求文档，验收文档，页面原型图……主要做评审、总结」正好命中：`CAPABILITY_VERB_RE` 含「总结/规划」，`GENERIC_FRAGMENTS` 含「文档/文件/程序」等——两条各自合法的需求描述拼接后凭空变成「助手能力清单段」。
第二个问题：该拒绝路径 `return refused(...)` 早退，不写审计，导致 UI 显示的 request_id 在账本里查无此行。

## 4. 修复
| 改动 | 性质 | 效果 |
|---|---|---|
| `conflict.ts` merge 改为 old/new 各自 `checkL0ToL1Quality`，通过后用两条 `gate.content` 拼 L1；失败按 side 给出 `old:`/`new:` 门码 | 有意取舍：逐条过门，门槛不降（任一条不过仍整组回滚） | 合法需求段可合并；拼接不再产生误判 |
| 拒绝路径非 dry_run 写一条 `memory_op` 审计（`blocked: 'quality_gate'`，含 pairDetail、reason、codes） | 补真实账本事实 | 回执 request_id 可查；dry_run 仍零写入 |
| `types.ts` 加 `quality_gate_codes?: string[]` | 类型补齐 | 结果携带门码供对账 |
| `QUALITY_GATE_VERSION` 5→6 | 按纪律升级（merge 准入语义变更） | rejudge 可按版本对账 |
| 测试 4 项新增/修改：两条需求段合并成功、拒绝审计有痕、dry_run 拒绝零审计、噪声仍被逐条拦 | 行为锁定 | 正反向都钉住 |

## 5. 三道闸门证据
- **A 影响面**：`npm test` 455 文件 / 5687 用例全绿（版本变更后复跑同数）；`npm run typecheck` 0 error；`npm run lint` 0 error（`Found 9 warnings` 均为既有 hook 提示）；`check:no-demo` / `check:test-noise` 通过；`npm run code:index -- --write` + `--check` 通过；`python tools/validate_project.py` 通过（279 warning 为存量 frontmatter）；`python tools/generate.py --check` 在先 `generate.py` 后通过。
- **B 效果**：新增用例「逐条过门：两条合法需求正文各自可过、拼接会被误判 → 合并成功」断言 `ok/resolved=true`、`merged_from` 与两条归档；「质量门拦截」断言 `old:identity` / `new:short_low_signal` 与 1 条 `memory_op` 审计且 request_id 一致；`dry_run + 拒绝` 断言零审计。
- **C 变异**：把 `oldGate` 临时改为对拼接体判定、`newGate` 置恒真（`cp` 备份 → 改 → `vitest -t 逐条过门`）→ 2 用例红灯（`expected false to be true`）；`cp` 还原后同命令 28/28 绿灯。未使用 `git checkout --`。

## 6. 遗留与边界
- 本次只改 merge 准入路径；`auto_override` / `user_confirm` / `hold` 行为未动。
- 质量门 v6 只影响新写入行；存量 v5 行不会被自动改写，须走 rejudge 卡人工确认。
- AI 侧未验证：真实桌面端点「确认执行」的端到端交互尚未实机复测；打包重启后需用户实测确认。
- 页面 toast 仍只显示人类可读 reason，未把 `quality_gate_codes` 展示为可折叠明细（字段已随内核结果返回，供后续接 UI）。

## 7. 可复用教训
1. 「单条合法、拼接被拦」先怀疑调用方的组合方式，不要先改规则本体。
2. UI 显示 request_id 的拒绝路径必须落账，否则「可追溯」是假的；测试要断言审计存在与 request_id 一致。
3. 版本纪律：准入语义变更也要 +1，即使规则本体没改；便于 rejudge 对账。
4. 变异验证用 `cp` 备份/还原，禁止 `git checkout --`（会回滚同文件本轮未提交改动）。
