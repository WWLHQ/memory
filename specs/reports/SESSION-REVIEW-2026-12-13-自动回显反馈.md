# SESSION-REVIEW-2026-12-13-自动回显反馈（P0–P3）

## 1. 现象

- 用户反馈：「显示反馈统计为 0 次，靠人点击进行显示反馈方式不合适」；随后明确「方案尽量不要人参与，人有时候看有时候不看，就是看了也不一定会点击，或者点击率很低，所以最好能自动实现回显反馈」。
- 观测事实：反馈闭环看板的「隐式采信自动提交」与覆盖率为 0；Stop 钩子 `auto_feedback.mjs` 默认关闭（`defaultOn:false`），且即便开启也只认 `[n]` 引用一种信号；`recall` 审计里没有任何「召回之后用户是否真的用了这条记忆」的派生信号。
- 已批准方案：原子任务 P0（裁决器 + 采集 + 影子/生效 + 看板分栏）→ P1（正向弱投影）→ P2（负向生命周期候选）→ P3（钩子增强）。

## 2. 误判路径

1. **先想「让用户多点一下」**：加按钮、加提示、加明细页入口。实测点击率低到无法形成样本，且用户已明确否决，此路作废。
2. **把「复用」直接当 confirm**（2026-12-09 已有实现）：`autoFeedbackOnRecall` 只按 14 天复用写 implicit confirm。问题是它属自证信号——系统自己反复召回同一条，并不能证明对用户有用；单独用它判定会自我强化。
3. **以为 `onViewDetail` 已能当信号**：它当时只写 `actions.log`，没有账本行、也没有 `recall_id`；票据 payload 里根本没带召回号，无法归因。
4. **想让自动裁决直接改 trust / 触发删除**：违反既有「隐式只进弱标签、破坏性动作必须人工审批」的边界，否决。
5. **默认 shadow**：按 P0 字面「影子模式」本可默认只算不写，但那样统计仍接近 0，等于没解决用户问题；最终定为默认 `active`（只写弱标签、无破坏性副作用），并保留 `shadow/off` 开关。此偏离已在代码注释与本报告明示。

## 3. 真因

- **采集缺口**：只有 S1（引用）一种信号，且钩子默认关。代码证据：`src/electron/hostHookInject.ts` 原 `defaultOn:false`；`auto_feedback.mjs` 只解析 `[n]`。
- **判定缺口**：没有信号聚合、半衰、阈值与护栏，`autoFeedback.ts` 只有 `pickReusePairs` 一条规则（L38-60），复用即 confirm。
- **归因缺口**：明细页打开无法回写账本——`onViewDetail` 签名只有 `outcome`（`mcpHttp.ts` L217），票据 `RecallDetailPayload` 没有 `recall_id`。
- **消费缺口**：负向没有任何通道进入生命周期候选；`lifecycleProposal.ts` 只读显式 reject 与 `memory_op reject`。
- **看板缺口**：`metrics.ts` 只统计 `reflection_feedback.signal=implicit`，没有裁决数量/模式，也没有「系统自己在跑」的可观测项。

## 4. 修复

| 改动 | 性质 | 效果 |
|---|---|---|
| 新增 `autoFeedbackPolicy.ts`：S1–S8 权重、14 天半衰、正向 ≥3 且必须有独立信号、负向 ≤-3 且必须有强负、显式优先、北京时间日键、重问 Jaccard | 新增（纯函数） | 判定可离线复算，护栏可单测钉死 |
| `autoFeedback.ts` 增 `runAutoFeedbackPolicy`：单次扫描账本建索引，逐 (recall, mem) 采样 → 裁决 → 写 `auto_feedback_decision`；active 下 confirm 写 implicit confirm | 新增旁路 | 无需人工点击即可产生弱标签；失败静默、10 分钟节流 |
| 明细页票据带 `recall_id`，`onViewDetail` 回传 `{recall_id, memIds}`，主进程落 `auto_feedback_signal(S5)` | 有意取舍（扩展回调签名，向后兼容） | 人点开明细页会成为一个独立弱信号 |
| `growthConfig` 增 `feedback_policy.auto_mode`（默认 active），旧账本补默认、非法值只回落该字段；`growth_evolve(action=policy)` 与生长页可选 | 新增配置 | 可切 shadow/off，不影响既有降档策略 |
| `lifecycleProposal` 消费 `negativeCandidatesFromAudits`，净负只出候选（受保护记忆 blocked） | 新增消费 | 负向进入治理队列但不自动执行 |
| `metrics.ts` 增「自动裁决（无需人工）」行与 `policy.autoMode` | 新增观测 | 看板能看到确认/候选/独立信号/模式 |
| `auto_feedback.mjs` 默认启用 | 有意取舍（用户要求人不参与） | 已确认宿主每轮自动采集 `[n]` 引用 |

## 5. 三道闸门证据

- **A 影响面**：typecheck（双 tsconfig）0 错；oxlint 0 error；受影响 27 套件 256 例 + `mcpHttp` 86 例全绿；`verify:fast` 全量 5806 例中仅 `src/home/__tests__/server.test.ts::批次49 P1-12` 一次 5s 超时，单跑 538ms 通过（既有并发抖动，与本批无关）。
- **B 效果**：
  - shadow：写入 1 条 `auto_feedback_decision(confirm)`，`reflection_feedback` 0 条（只算不写）。
  - active：写入 1 条裁决 + 1 条 `reflection_feedback(signal=implicit, verdict=confirm, note=auto:policy)`，记忆行逐字节未变；同 (recall, mem) 再跑不重复。
  - 负向：`memory_op(archive)` 后产出 `decision=candidate`，`reflection_feedback` 仍 0 条；生命周期页出 1 条候选，记忆未变。
  - off：零审计零事件。
- **C 变异**：把 `decideAutoFeedback` 正向条件的 `&& hasIndependent` 临时删除 → `自证护栏：只有 S1+S2 分够也不判正向` 红灯（14 例 1 失败）；原样还原后 14/14 绿。

## 6. 遗留与边界

- **AI 侧未验证到的部分**：没有在真实客户端里观察一整天的自动裁决数量；S3（召回后写入嫁接）与 S5（明细页打开）在真实使用中可能都很稀疏，active 下 confirm 数量可能长期偏低，这是设计上的保守，不是故障。
- **S1 依赖宿主钩子注入**：当前只有 WorkBuddy hooks 协议已验证；其它宿主未确认协议，不会产生 S1。
- **S4 是字符二元组相似度**，换说法重问可能识别不到；有意不做语义推断。
- **历史数据不回溯**：早于本批的删除/合并不会被补成候选；旧账本没有 `auto_mode` 的按默认 active 读，不回写历史。
- **未做**：真正的「弱投影」排序影响（implicit 目前只进 `projectFeedback.weak`，不参与打分）；若要让它影响排序，需另立任务并重新评估自我强化风险。

## 7. 可复用教训

1. **自动反馈的第一道题不是「怎么采」，而是「哪些信号是自证的」**：`[n]` 引用与复用都是系统自己的行为，必须配一条外部独立信号才允许确认；否则越自动越自我强化。
2. **迟到信号要用「回看窗口」而不是「即时判定」**：引用、明细页打开、删除都发生在召回之后，裁决器必须回头扫最近账本，而不是在召回当刻一次算完。
3. **归因字段要在签发时就带上**：明细页票据原缺 `recall_id`，导致「打开了」无法归到某次召回；任何一次性凭证都应同时携带它要归因的实体 id。
4. **默认值就是产品决策**：默认 shadow 安全但不解决问题，默认 active 才满足「人不参与」；把风险压到「只写弱标签、负向只出候选」后，默认值可以更主动。
