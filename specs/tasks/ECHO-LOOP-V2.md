---
title: 召回回显 v2 · 自动回执驱动的记忆闭环（ECHO-LOOP v2）
date: 2026-12-15
status: 设计稿，待用户拍板（§13 五个决策）
scope: 回显形态 / 回执采集 / 信号体系 / 自动执行层 / 睡眠闭环 / 指标与实施
---

# ECHO-LOOP v2：让「回显」成为记忆系统的感觉器官

> **依据**：以 GitHub 已公开的 `WWLHQ/memory` 基线 `393aa5c` 及其在途改动为唯一事实源（不是从零设想）。
> 现行回显契约见 [`recall-echo-contract.md`](../recall-echo-contract.md)，反馈闭环见 [`FEEDBACK-LOOP.md`](FEEDBACK-LOOP.md)，
> 自动裁决见 `specs/reports/SESSION-REVIEW-2026-12-13-自动回显反馈.md`，自生长见 [`SELF-EVOLUTION.md`](SELF-EVOLUTION.md)。
> **本文只写增量与取舍，不重复既有契约。**

## 0. 现状核对（现查现证）

### 0.1 已经能跑的部分

| 能力 | 真实落点 | 现状 |
|---|---|---|
| 四档回显 + 富媒体卡 + 明细页 | `recallInsight.ts`、`mcpRecall.ts`、`recallDetailTickets.ts` | 数字全部同源 `display.echo`，四档判档已稳定 |
| 自动回显反馈 P0–P3 | `autoFeedbackPolicy.ts`、`autoFeedback.ts` | S1–S8、14 天半衰、自证护栏、默认 `active` 只写 implicit confirm |
| 反馈 → 生命周期候选 | `lifecycleProposal.ts` | 显式 reject / 自动净负 → 候选；受保护记忆 `blocked` |
| 反馈 → 生长 | `feedbackSignal.ts`、`evolution/*`、`growthConfig.ts` | 降档、权重建议、NDCG 离线评估、自动采纳与回滚骨架 |
| 反思与派生记录 | `reflection*` | 只读为主；派生写回未全接线 |
| 跨 Agent 复用 | `share*`、`handoff_context` | 会话交接包已可用 |
| 观测 | `web/feedbackLoop/metrics.ts`、增长页 | 有反馈覆盖率、强标签量、候选/批准/生效/回滚四列 |

### 0.2 七个断点（本设计要逐条闭合）

| # | 断点 | 证据 | 后果 |
|---|---|---|---|
| G1 | 回执采集依赖宿主钩子或人工点击 | `auto_feedback.mjs` 只在已验证宿主产生 S1；S5 要用户点明细页 | 覆盖率不可控，「零点击」在多数客户端不成立 |
| G2 | 弱标签不参与排序 | implicit 只进 `projectFeedback.weak`，`scoreMemory` 不读 | 反馈再多，召回排序不变，用户感受不到「越用越懂」 |
| G3 | 负向只到候选，执行必须管理员 | `mcpLifecycleTools.ts` 的 approve/apply 仅 admin / 私有项目 owner | 闭环断在 L4，候选堆积不落地 |
| G4 | 回显是「统计面板」不是「状态」 | 每轮都报 Token/金额/累计，无「可信 / 待核 / 冲突 / 未命中」区分 | 噪音大、无交互、用户不知道要不要管 |
| G5 | 无「回执」归因通道 | `recall` 审计只有 `mems`，后续行为无法自动挂回本次召回 | 只能靠模型自报 `[n]`，不可证 |
| G6 | 无复活路径 | `forgetting.ts`：archived/dormant 只能显式找回 | 误归档不可自愈，越用越少 |
| G7 | 无用户/项目画像沉淀 | 反馈只落在单条记忆 | 偏好无法跨记忆聚合，「越用越懂用户」缺载体 |
| G8 | 无闭环 KPI 与反事实评估 | 看板只有反馈计数 | 无法证明「变聪明」，无法发现自我强化 |

## 1. 目标与红线

### 1.1 五个目标

1. **零点击为主**：≥90% 的召回在无人操作下产生可归因信号（回执协议，§3）。
2. **轻交互、少打扰**：只有低置信、冲突、疑似过时三种情况才问用户，且同一记忆 7 天内最多问一次（§4）。
3. **反馈可落地**：信号经「效用分」有界影响排序（±15% 上限），低风险治理动作自动执行并可撤销（§5–§6）。
4. **闭环可验证**：采集 → 归因 → 决策 → 执行 → 验证五段，每段都有审计与 KPI（§9）。
5. **防自我强化**：自证信号不得单独转正；保留 5% 探索流量；所有自动动作有回滚计划（§5.4）。

### 1.2 不可让步的红线

| 红线 | 约束 |
|---|---|
| 破坏性动作不自动 | delete / L0 改写 / 清空 / 跨项目迁移 / 解除 locked·pinned 一律人工确认 |
| 弱信号不改正文 | implicit 只影响 `utility` 与 `decay_class(hot↔warm↔cold)`，不改 content、不改 trust、不改 L0 |
| 显式永远优先 | 同一 `(recall, mem)` 有显式反馈时，自动裁决必须让位 |
| 每个自动动作可撤销 | 必须带 `rollback_plan` 与 TTL；撤销恢复逐字节一致（version+1） |
| 不伪造 | 分母为 0 显示「不可核算」；无证据不判断；失败如实退避 |
| L0 锁定不影响闭环 | 自动层只读 L1–L6 与元数据，L0 未解锁时降级为 `l0_locked` 而不是报错 |

## 2. 总体架构：三段闭环

```
Turn（一次问答，秒级）
  召回 → 回显(六态) → 签发回执 → 宿主/钩子自动回传 → S1/S5/S9
        ↓
Session（会话结束，分钟级）
  会话回执 → 纠错归因(S10) → 跨 Agent 复用(S12) → 弱标签事件 → 效用分增量
        ↓
Sleep（每日/每周，后台）
  效用重算 → 合并/冲突/归档(T1) → 复活 → 进化轮(NDCG+回诊) → 回滚检查 → 看板快照
        ↓
  下一轮召回按新效用/新生命周期排序（有界、可解释、可回滚）
```

数据流单一真源：**回执（receipt）→ 信号（signal）→ 效用（utility）→ 策略（policy）→ 动作（action）→ 验证（verified）**。
每一步都写 `audit.jsonl`，`request_id` 一路可回查，任何结论都能离线复算。

## 3. 回执协议 ERP-1（Echo Receipt Protocol）

### 3.1 签发

每次 `recall_memory` 成功都签发一个回执（与 `recall_id` 一对一）：

```ts
interface EchoReceipt {
  receipt_id: string;        // rcp_<sha256(recall_id)[:32]>，确定性，重放同值
  recall_id: string;         // 已有 request_id
  project_id: string;
  session_id: string | null; // MCP initialize / 桥接注入
  turn_id: number | null;    // 宿主钩子递增；无钩子为 null（不猜）
  issued_at: number;
  expires_at: number;        // 默认 2h（明细页票据 TTL 独立，不混用）
  hits_digest: string;       // sha256(project|mem_id@version 列表)，防张冠李戴
  signal_policy: 'auto' | 'ask' | 'silent';  // 本轮回显状态决定（§4.1）
}
```

下发位置：`display.receipt`（新增字段）；HTTP 结果块追加一行结构化 JSON（不参与聊天正文渲染）。

### 3.2 绑定（谁的回执）

三条通道，优先级从高到低：

| 通道 | 注入方式 | 可靠性 | 适用 |
|---|---|---|---|
| A. 宿主钩子 | Stop / SessionEnd / UserPromptSubmit 把 `{receipt_id, cited[], answer_hash, turn_id}` POST `/recall/:id/receipt` | 高（能看到最终回答） | DSH 插件、WorkBuddy hooks、已有 `.codebuddy` 钩子 |
| B. stdio 桥接 | `mcp-bridge.cjs` 在后续每次 `tools/call` 注入 `X-Memagent-Receipt` + `X-Memagent-Session` + 递增 `X-Memagent-Turn` | 中（只知道「还在这个会话里继续干活」） | 所有 stdio 客户端，零配置 |
| C. 明细页 / 文字口令 | 用户点开明细页（S5）或回复「N 有用/没用」（显式） | 低但真实 | 无钩子、无桥接的宿主兜底 |

**隐私**：A 通道只上报 `cited` 编号、`answer_hash`（sha256）与**客户端本地算好的**词面重合位图（如命中词是否出现在回答中，1 bit/词），**不上报回答原文**；服务端不落正文。

### 3.3 消费与幂等

- 幂等键：`(receipt_id, kind, payload_hash)`；重复上报返回 `duplicate:true`，不重复计分。
- 过期回执：HTTP 200 + `status:'expired'`（沿用明细页过期口径，不抛 404）。
- 回执只能被**同会话**或**管理员令牌**消费；跨项目回执直接拒绝（`cross_project`）。
- 每次消费落 `echo_receipt` 审计：`{receipt_id, kind, cited, accepted, reason}`；不含正文。

### 3.4 没有钩子时怎么自动（G1 的解法）

1. 桥接器把「召回后 30 分钟内仍有后续 `tools/call`」记为 `turn_continued`（弱正，S9 的一半）。
2. 桥接器把「下一次 `recall_memory` 的 query 与本轮高度相似」交给服务端判重问（S4 已有）。
3. 服务端在 Sleep 轮做**文本重合回溯**：后续 `write`/`recall` 的正文/查询与某次召回命中段的词面重合 ≥ 阈值，记为 `downstream_overlap`（弱正，S9 的另一半；只算词面，不做语义推断）。
4. 以上都拿不到 → 状态降为 `silent`，只写 `coverage_gap` 审计，**不伪造标签**。

### 3.5 能力档案 ACP-1（Agent Capability Profile）

> 目标：新增一个 Agent 时**不改代码、不重打包**，由它自己声明「能渲染什么、能回报什么」，服务端据此选承载与回执通道；声明错了能自愈，没声明就安全降级。

#### 3.5.1 数据结构

```ts
interface AgentCapabilityProfile {
  schema: 'memagent.agent-profile.v1';
  client_id: string;                 // 归一化：小写，仅 [a-z0-9._-]，最长 64
  display_name: string;
  transport: 'http' | 'stdio' | 'tcp';
  abilities: {
    markdown: boolean;               // 默认 true
    fold: boolean;                   // 能渲染 <details>/<summary>
    fold_flat: boolean;              // 只能折一层（SCNet 型）
    card: boolean;                   // 能渲染组件卡（display.card / widget_code）
    buttons: boolean;                // 能把反馈提示升级为按钮
    detail_link: boolean;            // 能渲染本机明细页链接
    max_detail_tokens: number;       // 明细预算，默认 1200，上限 3000
  };
  receipts: {
    hook: boolean;                   // Stop / SessionEnd 钩子
    bridge: boolean;                 // stdio 桥接注入
    detail_page: boolean;            // 明细页打开信号
    text: boolean;                   // 「N 有用」文字口令
  };
  source: 'header' | 'initialize' | 'onboard' | 'seed' | 'probe' | 'observed' | 'default';
  confidence: 'declared' | 'verified' | 'observed' | 'default';
  verified_at: number | null;
  last_seen_at: number;
  expires_at: number;                // 默认 30 天；能力声明变更即失效
  failures: { render: number; receipt: number; last_at: number | null };
  evidence: string[];                // 关联 recall / echo_profile 审计 request_id
}
```

#### 3.5.2 协商优先级（命中即停，后面的只作补全）

| 优先级 | 来源 | 写法 | 置信度 |
|---:|---|---|---|
| 1 | 能力头 | `X-Memagent-Capabilities: fold,card,hook` 或 JSON | declared |
| 2 | 渲染头（兼容旧） | `X-Memagent-Render: fold` / `fold-flat` | declared |
| 3 | initialize | `clientInfo` + 宿主上报的 `capabilities` | declared |
| 4 | 一键接入配方 | onboarding 写入的 client id + 能力位 | verified |
| 5 | 内置种子 | `qoder→fold`、`workbuddy/codebuddy/dsh→card`、`scnet→fold-flat`、`codex/cursor→text` | verified |
| 6 | 实测探针 | `tools/list` 成功 + 首轮回执被真实消费 | observed |
| 7 | 默认 | 未知客户端 | default |

**判据是纯函数**：

```ts
resolveEchoProfile({ declared, seed, observed, now })
  → { displayMode, card, receiptChannels, source, confidence, warnings }
```

规则：
- `declared` 与 `observed` 冲突 → 以 `declared` 为准，但连续 3 次渲染失败后自动降级 7 天（见 3.5.4）；
- `observed` 只有样本 ≥5 且消费率 ≥80% 才可升为 `verified`，否则只作补全；
- 任何字段缺失都取**更保守**的默认（例如 `fold` 缺失 = false），**不根据 UA 猜 GUI**；
- 解析失败不抛错，记 `echo_profile_decision(reason=parse_failed)` 并走默认档。

#### 3.5.3 存储与生效

- 路径：`<数据根>/config/agent-profiles/<client_id>.json`，原子写（临时文件 + rename），0600；
- 在 `src/shared/dataLayout.ts` 的 `DATA_SUBDIRS.config` 与 `FILE_PLACEMENT` 登记，**不进迁移白名单**（可从声明与审计重建）；
- 生效时机：下一次 `recall_memory`；同一客户端多入口（HTTP / stdio / TCP）共用一份 profile；
- 版本化：profile 每次变更保留上一版（`<client_id>.prev.json`），支持按 `request_id` 回滚；
- 过期：`expires_at` 到期后重新走优先级 1–6；期间沿用旧值并标 `stale`，不阻断召回。

#### 3.5.4 自愈与降级

| 事件 | 动作 | 恢复 |
|---|---|---|
| 声明 `fold` 但连续 3 次回显出现裸标签/渲染失败 | 该 client 的 `fold=false`，降 `markdown-compact` 并记 `render_broken` | 7 天后探针通过自动恢复 |
| 回执通道声明了但 7 天消费率为 0 | `confidence` 降为 `observed`，回执改选下一通道 | 下一次真实消费即恢复 |
| profile 文件损坏/不可解析 | 用种子档，写 `profile_corrupt`，不覆盖原文件 | 下次声明写入时修复 |
| 客户端版本升级（UA/自报名变化） | 保留 `declared` 能力，重跑探针 | 探针通过转 `verified` |

**能力只影响「怎么显示、怎么回报」，永不授予写 / 删 / 审批能力**：profile 中没有、也不允许出现 `can_delete`、`can_approve` 一类字段。

#### 3.5.5 与现有实现的关系

| 现有 | v2 变化 |
|---|---|
| `HTML_DETAILS_CLIENT_IDS` / `qoder-*` 前缀 | 变成**种子数据**，不再是唯一判据 |
| `clientIsRichCardHost` 硬编码四个名字 | 改为读 profile 的 `abilities.card`，种子保持现状 |
| `X-Memagent-Render: fold` | 保留，作为优先级 2 的兼容入口 |
| `X-Memagent-Client` | 作为 `client_id` 来源，仍优先于 UA |
| `recallDisplayMode(client, detail, renderFold)` | 改为 `resolveEchoProfile(...)` 的薄封装，输出与旧签名等价 |

**迁移红线**：没有 profile、也没有声明时，输出必须与改造前**逐字一致**（compact / 白名单 / 卡片名单全部按种子复现）。

#### 3.5.6 审计与验收

- 每次判档写 `echo_profile_decision`：`{client_id, source, confidence, display_mode, card, receipt_channels, warnings}`；
- 回执缺口写 `coverage_gap`：`{client_id, reason: 'no_hook' | 'no_bridge' | 'expired' | 'cross_project'}`；
- **ACP-1**：声明头优先于种子，冲突时按声明执行；
- **ACP-2**：无 profile + 无声明时，输出与改造前逐字一致（快照比对）；
- **ACP-3**：连续 3 次渲染失败自动降级 7 天，探针通过后恢复；
- **ACP-4**：profile 任何字段都不能让自动层执行 delete / L0 / 解除锁定（构造 `can_delete:true` 必须被忽略并报警）；
- **ACP-5**：profile 解析失败 → 默认档 + 一条告警，不抛错、不阻断召回；
- **ACP-6**：同一 `client_id` 的两个入口读到同一份 profile（文件 mtime 与内容一致）。
- **变异点**：去掉优先级 1（声明失效）／把 `fold` 缺失默认成 true（未知客户端露标签）／让 profile 能写 `can_delete`（越权）／跳过 `expires_at`（陈旧能力永久生效）。

## 4. 回显 v2：从「统计面板」到「六态回执」

### 4.1 六态与判据

| 状态 | 判据（全部来自本次真实结果） | 人类可见一行 | 交互策略 |
|---|---|---|---|
| `ok` 可信 | `hits>0`、top1 相关度 ≥0.72、无冲突、非 evidence_thin | `🧠 记忆 · 命中 N 条（高可信 M）` | 静默，不打扰 |
| `verify` 待核 | top1 相关度 0.45–0.72，或 evidence_thin，或置信度 <0.4 | `🧠 记忆 · 命中 N 条（其中 M 条待核）` | 最多问一次「这条对吗？」 |
| `conflict` 冲突 | 同一实体/主题存在 ≥2 条互斥高置信记忆 | `🧠 记忆 · 2 条冲突待裁决` | 给「以第 1/2 条为准」二选一 |
| `empty` 未命中 | `hits=0` | `🧠 记忆 · 未命中（已扫 X 条）` | 可选「记住这次的结论」入口 |
| `degraded` 降级 | L0 锁定、向量未就绪、存储只读、超预算 | `🧠 记忆 · 部分可用（原因）` | 只说明，不问 |
| `stale` 疑似过时 | 命中条目超半衰期 ≥2 倍且 30 天未被引用 | `🧠 记忆 · 1 条可能过时` | 给「过时了」一键（不强制） |

六态互斥，按 `degraded > conflict > stale > verify > ok > empty` 优先级判定；判定是纯函数 `classifyEchoState(result, hint, now)`，零 I/O，可单测穷举。

### 4.2 三层信息架构（默认极简）

| 层 | 内容 | 何时出现 |
|---|---|---|
| L0 一行 | 状态 + 命中数 + 唯一必要的动作提示 | 每轮 |
| L1 展开（卡片/气泡） | 本次统计汇总、`[n]` 依据、为什么召回、反馈入口 | 用户点开 |
| L2 明细页 | Token/金额/四段/逐条反馈按钮/「为什么这条」 | 用户主动点或冲突裁决时 |

**取舍（需拍板，§13-D1）**：现行每轮都报「省 Xt / ¥Y」属于维护者视角，不是用户视角。v2 默认把 Token/金额移到 L1/L2，L0 只保留状态与命中数；`display.echo` 里的数字一个不少，诚实口径不变。用 `growth:v1.echo_style: 'classic' | 'glance-v2'` 过渡，默认 `classic` 直到验收通过。

### 4.3 每轮文案模板（全部由服务端生成，Agent 原样输出）

**核心五段 + 两个次数段，顺序不可变**（2026-12-15 用户定稿）：

```
<召回模式> ｜ <命中> ｜ <背景> ｜ <本次注入t（钱）> ｜ <今日累计消费t（钱）> ｜ 今日 <N> 次 ｜ 全部 <M> 次
```

```
ok:        ⚙ 自动（事实优先） ｜ 🎯 命中 3 条 ｜ 📎 背景 2 条 ｜ ⚡ 本次注入 783t（¥0.00016） ｜ 📅 今日消费 29,641t（¥0.0059） ｜ 今日 24 次 ｜ 全部 2,460 次
verify:    ⚙ 自动（极简轻量） ｜ 🎯 命中 3 条（待核 1） ｜ 📎 背景 2 条 ｜ ⚡ 本次注入 783t（¥0.00016） ｜ 📅 今日消费 29,641t（¥0.0059） ｜ 今日 24 次 ｜ 全部 2,460 次
conflict:  ⚙ 自动（事实优先） ｜ 🎯 命中 3 条（冲突 2） ｜ 📎 背景 2 条 ｜ ⚡ 本次注入 783t（¥0.00016） ｜ 📅 今日消费 29,641t（¥0.0059） ｜ 今日 24 次 ｜ 全部 2,460 次
stale:     ⚙ 自动（极简轻量） ｜ 🎯 命中 2 条（过时 1） ｜ 📎 背景 1 条 ｜ ⚡ 本次注入 620t（¥0.00012） ｜ 📅 今日消费 29,641t（¥0.0059） ｜ 今日 24 次 ｜ 全部 2,460 次
empty:     ⚙ 自动（极简轻量） ｜ 🎯 命中 0 条 ｜ 📎 背景 0 条 ｜ ⚡ 本次注入 120t（¥0.00002） ｜ 📅 今日消费 29,641t（¥0.0059） ｜ 今日 24 次 ｜ 全部 2,460 次
degraded:  ⚙ 自动（降级：L0 未解锁） ｜ 🎯 命中 2 条 ｜ 📎 背景 1 条 ｜ ⚡ 本次注入 620t（¥0.00012） ｜ 📅 今日消费 29,641t（¥0.0059） ｜ 今日 24 次 ｜ 全部 2,460 次
```

**字段口径（禁止自行重算或改写）**：

| 段 | 取值 | 品质 | 缺失时 |
|---|---|---|---|
| 召回模式 | `echo.dispatch` 的实际模式：自动时写 `自动（事实优先）` / `自动（极简轻量）`，手动时写 `手动（…）`；会话视图无 dispatch → `⚙ 会话` | actual | 不显示该段则整行不合法 |
| 命中 | `echo.hits` 条数 + 状态后缀（待核/冲突/过时，来自六态） | actual | 无命中写 `0 条` |
| 背景 | `echo.background` 条数 | actual | 写 `0 条` |
| **本次注入t** | `echo.injected_tokens`（本次真实注入，不是省量） | derived | `不可核算` |
| **本次注入钱** | `echo.cost.this_call_cny`（真实花费估算） | estimated | `¥不可核算` |
| **今日消费t** | `echo.money.today.injected_tokens` = 今日（本地零点起）全部真实召回注入量之和，**排除 `client=reflect_shadow` 内部召回与编码损坏查询**；与「本次注入」同口径，天然单调（今日 ≥ 本次） | actual | `不可核算` |
| **今日消费钱** | `echo.money.today.cost_cny`（`今日累计 injected × 单价`）；**不得**用虚拟省量换算 | estimated | `¥不可核算` |
| 今日次数 | `rollup.today_calls`，**排除 `client=reflect_shadow` 的内部召回** | actual | `0 次` |
| 全部次数 | `rollup.all_calls`，同样排除内部召回 | actual | `0 次` |

规则：
- 七段顺序固定，段内只放该段内容；`t` 表示 token，金额是本地估算，不是厂商账单；
- **「本次注入」与「今日消费」同口径**：都是真实注入量，禁止出现「本次 > 今日」；虚拟省量只留在明细页/卡片汇总，不进这一行；
- 单价缺失时金额写 `不可核算`，但 token 仍必须报真实值（累计消费与单价无关）；旧审计缺省量不再影响「今日消费」读数（按载荷下限计入 + 保留告警），**不补 0 冒充真实值**；
- 一行内不出现链接、不出现 HTML；有卡片能力时整行作为卡片标题第一行（`display.card.titleLine1`），第二行只放回执状态（如「回执已自动采集 · 0 操作」）；
- 状态后缀不得挤掉核心段：`待核/冲突/过时` 只能跟在「命中」段括号里；
- 旧格式（`今日 N 次 / 全部 N 次`）保留在 `echo_style='classic'` 分支；`glance-v2` 同样带次数，但位置固定在行尾；

### 4.4 用户可做的动作（自然语言优先，按钮可选）

| 用户说什么（正则/短语） | 归因 | 系统行为 |
|---|---|---|
| `N 有用` / `N 没用` | 显式强标签（已有） | 写事件，进强标签与提案 |
| `N 不是这个` / `不是第 N 条` | 显式负 + 纠错 | 降该条 utility，回一句「已记录，下次优先别的」 |
| `N 过时了` / `这条已经改了` | 显式负 + 过时候选 | 生成 `archive/supersede` 候选（T1 自动、可撤销） |
| `别再用这条` / `别再提` | 显式强负 | utility 置底（−1），排序列后，不删 |
| `用第 N 条`（冲突场景） | 冲突裁决 | 胜者 utility+，败者标 `superseded_by`（保留原文） |
| `记住：…` | 新增记忆 | 走正常 `write_memory`，回执里挂回本次召回（S3） |

解析入口统一走 `feedback` 工具的 `intent` 字段（新增：`confirm|reject|wrong|stale|mute|prefer|remember`），保持幂等；解析不确定时**不猜**，回问一次。

### 4.5 客户端能力矩阵（沿用四档，不新增档位）

> 下表是 ACP-1 的**种子值**（见 §3.5），运行时以能力档案为准；客户端的声明与实测结果可以覆盖种子，但产物始终是这四档 + 卡片通道。

| 客户端 | L0 形态 | L1 | L2 | 回执通道 |
|---|---|---|---|---|
| Qoder 系（fold） | 气泡 summary = 六态一行 | 真 `<details>` 四段 + 为什么召回 | 明细页链接仅在 `display.detail_url` | A/B/C |
| DSH 桌面端 | 本地插件折叠卡（标题=六态一行） | 卡内展开 | JSON 字段 | A（插件）+B |
| WorkBuddy / CodeBuddy | `show_widget` 固定模板卡 | 卡内展开 | `display.detail_url` 字段 | A+B |
| 纯文本 CLI | 一行 | 无 | 明细页地址需用户主动要 | B/C |
| SCNet（fold-flat） | 气泡 summary | 卡内小节（不嵌套） | 同 Qoder | B/C |

**卡片模板由服务端 `buildRecallWidgetCode` 唯一生成**（沿用 2026-11-30 定论），v2 只改内容不改渲染契约。

### 4.6 空/错/降级的行为

| 场景 | 行为 | 禁止 |
|---|---|---|
| 未命中 | 明说「未命中」+ 扫描条数；不注入任何记忆 | 编造记忆、用背景冒充命中 |
| L0 未解锁 | `degraded`，只返回 L1–L6 脱敏层 | 报错中断召回、假装已解锁 |
| 向量未就绪 | `degraded`，关键词召回兜底并标注 | 静默返回空当「没有记忆」 |
| 超预算 | 裁剪命中并写 `budget_trimmed_tokens` | 悄悄丢命中不标注 |
| 回执上报失败 | 本地重试 3 次（指数退避）后丢弃并记 `coverage_gap` | 阻断召回、伪造成功 |

### 4.7 推荐组合：对话内五段 + 独立侧栏（回执收件箱）

**2026-12-15 用户定稿**：不做「每家 Agent 一套侧栏」，只做一份**与 Agent 无关的系统级侧栏**，和对话内回显分工。

| 层 | 对话内回显 | 独立侧栏 |
|---|---|---|
| 定位 | 主回显，始终在注意力焦点内 | 回执收件箱 + 自动动作流水 + 撤销台 |
| 内容 | 七段一行 + 可选六态后缀 | 按 Agent / 会话分组的同源七段、回执覆盖率、动作流水、撤销按钮 |
| 覆盖 | 按 ACP-1 判档（文本/折叠/卡片） | **一次实现覆盖所有 Agent**（不依赖宿主渲染能力） |
| 反馈归因 | ERP-1 回执（钩子/桥接/明细页/文字口令） | 汇总展示，不替代 ERP-1 |
| 人工动作 | 正常 0 次；仅冲突/低置信/过时轻问一次 | 只在撤销或查看时点，默认 0 次 |

**侧栏为什么能通用**：所有 Agent 都打同一个 8204，服务端天然知道每次召回与回执；侧栏只订阅服务端事件，不嵌进任何宿主，因此不需要为 Qoder/DSH/WorkBuddy 各写插件。它解决「显示与运维通用」，**不解决**「这轮回答到底用了哪条」——后者仍必须由 ERP-1 回执提供。

**数据源（全部本机，只读）**：
1. `recall` 审计行 + `EchoSnapshot`（七段数字唯一真源）；
2. ERP-1 回执事件（引用、纠错、采纳、重问）；
3. `system:auto` 动作流水与 `rollback_plan`；
4. `agent-profiles/*.json`（能力档案与回执覆盖率分母）。

**界面三块（一屏内）**：
- **顶部**：今日回执覆盖率、零点击占比、待撤销动作数、自动动作成功率；
- **中部**：按 Agent/会话分组的回执流，每行七段 + 六态 + 回执来源（钩子/桥接/明细页/口令）+ 时间；
- **底部**：自动动作流水（T0/T1），每条带 `rollback_plan` 与「撤销」；T2 只读展示，不提供按钮。

**硬边界**：
- 侧栏默认只读；「撤销」只对 T0/T1 且未过期动作生效，删除/L0/解锁/T2 永不出现按钮；
- 侧栏不生成第二套数字，全部引用 `display.echo` 与审计，禁止前端重算；
- 侧栏打不开或崩溃不影响召回与回显；回执缺失只降覆盖率，不阻断主链路；
- 不把侧栏当聊天窗口，不复制 Agent 回答正文，不落 L0。

**验收（SB-1~SB-6）**：
- SB-1：任一 Agent 只改接入配置、不改侧栏代码，侧栏能看到它的七段回执；
- SB-2：无回执的 Agent 显示「覆盖率缺口」，不冒充已归因；
- SB-3：T0/T1 动作可一键撤销，撤销后账本与审计真的变化，7 天后按钮消失；
- SB-4：侧栏数字与 `display.line` / 明细页逐字同源（变异：改一侧必须整组红灯）；
- SB-5：侧栏进程退出，召回、回显、写入均不受影响（fail-open for read-only UI）；
- SB-6：T2 动作在侧栏零按钮，只有文字说明与跳转管理页。

**实施顺序**：随 E0（回执协议）先出只读收件箱 → E1（信号）加六态与覆盖率 → E4（执行层）加动作流水与撤销。侧栏不阻塞对话内五段上线。

## 5. 信号体系 v2（S1–S13）

### 5.1 信号表

| 码 | 信号 | 观察点 | 权重 | 自证? | 延迟 |
|---|---|---|---:|---|---|
| S1 | 回答正文引用 `[n]` | 宿主钩子 / Stop | +2 | **是** | 秒 |
| S2 | 14 天内被再次召回 | 账本 | +1（封顶 +2） | **是** | 天 |
| S3 | 召回后写入嫁接回该记忆 | `write.graft_to` | +3 | 否 | 分钟 |
| S4 | 10 分钟内几乎相同问题重问 | 账本 Jaccard | −1 | 否 | 分钟 |
| S5 | 明细页被真实打开 | `onViewDetail` | +0.5 | 否 | 秒 |
| S6 | 显式反馈（confirm/reject/disputed） | `feedback` | 强标签，独立通道 | 否 | 秒 |
| S7 | 记忆被 archive/forget/delete | `memory_op` | −3 | 否 | 天 |
| S8 | 记忆被合并/取代 | `merge`/`supersede` | −2 | 否 | 天 |
| **S9** | **召回后同会话继续推进（无重问）且桥接看到后续调用** | 桥接 `turn_continued` | +1 | **是** | 分钟 |
| **S10** | **用户在 3 轮内说「不对/不是/已经改了」** | 文本规则 + 可选判定 | **−3** | 否 | 分钟 |
| **S11** | **会话结束 30 分钟内无重问** | SessionEnd / 窗口 | +0.5 | **是** | 分钟 |
| **S12** | **跨 Agent 交接后 24h 内被另一 Agent 复用同一记忆** | `share_read`/`recall` | +2 | 否 | 小时 |
| **S13** | **同一实体被更新写入且未嫁接（事实被覆盖）** | `write` 实体重叠 | −1 | 否 | 分钟 |

裁决规则保持 P0 已落地口径：正向 ≥3 **且** 至少一条独立信号（S3/S5/S10/S12）；负向 ≤−3 **且** 至少一条强负（S7/S8/S10）；显式优先；14 天半衰；每条记忆每天最多一次裁决；自证信号永不能单独转正。

### 5.2 效用分（G2 的解法）

```ts
// 纯函数，输入全部来自审计；不读 L0、不改记忆正文
utility(mem, now) =
  tanh( Σ_signals w_i × 0.5^(age_days/14) / 6 )      // [-1, 1]
utility_ewma = 0.9 × utility_prev + 0.1 × utility_now  // 保险丝：单次最多移动 ±0.1
```

投影规则（有界、可解释、可回滚）：

| 规则 | 值 |
|---|---|
| 排序加分 | `score + 0.03 × utility_ewma`（最大 ±0.03，约相当于相关度 3 个百分点） |
| 降档 | 仅当 `utility_ewma ≤ −0.6` 且样本 ≥5，才允许 `hot→warm→cold`（不进 archived/dormant） |
| 升温/复活 | 仅当 `utility_ewma ≥ +0.5` 且样本 ≥5，允许 `cold→warm`（复活规则见 §7.3） |
| 受保护 | `locked/pinned` 只允许加分不允许减分；永不被自动降档 |
| 样本门槛 | 独立信号 <3 条时 utility 视为 0（不投影，避免小样本噪声） |

### 5.3 防自我强化（硬约束）

1. **自证隔离**：S1/S2/S9/S11 只能作为「辅助分」，不能单独构成 confirm。
2. **探索流量**：5% 召回（按 `sha256(recall_id)` 取模）不加 utility 投影，写 `explore:true`，用于估计无偏效果。
3. **变化上限**：单条记忆 7 天内 utility 累计变化 ≤0.3，排序加分 ≤±0.03，超出即 `guarded` 不投影。
4. **负反馈冷却**：同一条被降档后 14 天内不再自动降档；被用户纠正过的记忆 30 天内不回到原 rank 区间。
5. **可撤销**：每次投影写 `echo_utility_snapshot`（before/after），支持按 `request_id` 回滚。

### 5.4 为什么不让 implicit 直接改 trust

trust/confidence 是「事实可信度」，用户行为是「此刻有没有用」。两者混用会造成：一次任务里没用到的正确记忆被系统性降权，越用越偏。所以 v2 新增独立字段 `utility`，与 confidence 正交，只作用于排序与冷热档，不改变事实可信度。

## 6. 三档执行层（G3 的解法）

| 层 | 动作 | 风险 | 默认 | 撤销 | 审批 |
|---|---|---|---|---|---|
| **T0 即时自动** | utility 投影、hot→warm→cold 降档、cold→warm 升温、候选抑制 | 低（可逆、不改正文） | **active** | 快照回滚 | `system:auto` 签名 |
| **T1 影子后自动** | 精确重复合并（hash 相同）、cold+90 天无引用归档、过时记忆隔离（archived 带 `restore_at`） | 中（可恢复） | **shadow 24h 后 active** | 7 天内一键恢复 | `system:auto` 签名 + 限额 |
| **T2 人工确认** | delete、L0 改写、解除 locked/pinned、跨项目迁移、高置信事实冲突 | 高（不可逆/越权） | 永远手动 | 无 | 管理员或项目 owner（沿用 `mcpLifecycleTools`） |

### 6.1 `system:auto` 自动审批

- 身份：`subject='system:auto'`，用 `lifecycle-approval.key` 做 HMAC 签名（复用 `lifecycleApproval.ts`），提案哈希仍走 `proposalHash()`。
- 能力边界（写进配置 `lifecycle_auto`，缺省见 §6.3）：
  - 单项目每日最多 20 个自动动作；单日影响面 ≤ 项目记忆数的 2%；
  - 同一记忆 24h 内最多一次自动动作；同类动作冷却 7 天；
  - `locked/pinned`、`degraded`、L0 相关一律 `blocked`；
  - 每个动作必须带 `rollback_plan {due_at, restore_patch, baseline}`。
- 验证：动作后 7 天进入 `verified`，条件 = 无撤销、无 S10、且该记忆未被再次 reject；否则 `rolled_back`。
- 出口：`lifecycle_op(action='outbox')` 可看队列；新增 `lifecycle_op(action='undo', proposal_id)` 支持管理员撤销（T1 必须）。

### 6.2 生命周期状态机（在既有九态上补两条路径）

```
observed → candidate → planned → approved → applied → verified
                ↑                     ↓          ↓
              held                  blocked   rolled_back
```

新增：`applied → verified`（7 天观察通过）、`applied → rolled_back`（自动/人工撤销）、`rolled_back → candidate`（可再次提案）。

### 6.3 默认值（拍板项，§13-D2）

```ts
lifecycle_auto: {
  mode: 'shadow',        // off | shadow | active；上线先跑 14 天影子
  t0: 'active',          // 低风险即时生效
  t1: 'shadow',          // 24h 影子后自动；验收后改 active
  t2: 'manual',          // 永不自动
  daily_quota_per_project: 20,
  daily_impact_ratio: 0.02,
  per_memory_cooldown_h: 24,
  verify_days: 7,
}
```

### 6.4 与生长（growth）的接口

- 反馈标签进入 NDCG 评估时**强弱分离**（沿用 SELF-EVOLUTION §1.2）：强标签 1.0、弱标签 0.5，且弱标签只做单独评估。
- 进化轮仍只在 `mode='auto'` 且过门槛时写配置；默认 `suggest` 不改。
- v2 新增 `feedback_policy` 族的一轮评估：utility 投影是否让重问率下降（见 §9），达标才建议把 `echo_style` 或 `t1` 升级。

## 7. 净化 / 生长 / 复活（Sleep 闭环，G6/G7）

### 7.1 每日 03:00（本地时区）

| 步 | 动作 | 默认 | 产出 |
|---|---|---|---|
| 1 | 回执补偿：补齐未消费回执，记 `coverage_gap` | 只读 | 覆盖率快照 |
| 2 | utility 重算 + 投影（T0） | active | `echo_utility_snapshot` |
| 3 | 精确重复合并（hash 相同，T1） | shadow→active | `merge` + 回滚计划 |
| 4 | 冲突检测：同实体不同值 → 候选；新者置信 ≥0.85 且旧者 30 天未引用 → 旧者 `superseded_by`（保留原文） | shadow | `conflict` 候选 |
| 5 | 冷归档：cold + 90 天无引用（T1） | shadow→active | `archive` + 恢复点 |
| 6 | 复活：archived/dormant 被新查询以 ≥0.8 相关度命中且词面重合 ≥2 → `warm` | active（可逆） | `lifecycle_auto:resurrect` |
| 7 | GC 演算 `dry_run=true` | 只演算 | 报告，不删 |
| 8 | 回滚检查：到期计划重算，跌破阈值即回滚 | active | `rolled_back`/`rollback_kept` |

### 7.2 每周日 03:00

- 进化轮（判重 / 召回权重 / 分流词表 / 反馈策略），沿用 `evolution/loop.ts` 五态与 `guard`；
- 反事实评估：抽取 1% 召回做「影子重排」，只记 NDCG 差，不改线上排序；
- 看板快照落 `specs/reports/recall-snapshots.jsonl`（持续累积，不清理）。

### 7.3 复活规则（G6）

| 条件 | 动作 | 边界 |
|---|---|---|
| archived/dormant 被召回命中（相关度 ≥0.8） | 自动 `warm`，写 `resurrect` 审计，挂 7 天观察 | 不恢复 pinned/locked；不撤销原归档理由 |
| 用户说「之前那条…」且命中 archived | 同上，并回显「已恢复一条归档记忆」 | 一次只恢复 top1 |
| 30 天内复活 2 次仍无独立信号 | 退回 archived，冷却 30 天 | 防抖动 |

### 7.4 用户/项目画像（G7，需拍板 §13-D4）

从 utility 高分且 `category=preference|decision` 的记忆中，每周生成一张**派生画像卡**（存在 `personal.html`，不覆盖原记忆）：
- 只陈述「被反复采用/纠正」的事实，带 `[n]` 证据与时间；
- 默认关闭（`profile_derive: false`），开启后也只读展示，不自动注入召回；
- 不推断敏感属性，不做人格判断。

## 8. 端到端交互流程

### 8.1 普通问答（ok）

`用户提问 → 召回 → 一行「命中 3 条（高可信 2）」→ Agent 回答 → Stop 钩子上报 cited → S1/S9 → 弱分量累积 → 夜间 utility 投影`。
用户全程零操作；回执失败只记 `coverage_gap`。

### 8.2 低置信（verify）

回显一行带「1 条待核」→ 用户可回「2 不是这个」→ 立即降 utility 并回一句确认 → 夜间进 T1 候选（如连续 2 次）。
若用户不回复：7 天内不再问同一条，只按弱信号处理。

### 8.3 冲突（conflict）

并列两条（带日期与来源层级）→ 用户「用第2条」→ 胜者 utility+、败者 `superseded_by`（保留原文）→ 下次召回只出胜者，明细页仍可查败者。
用户不裁决：按「时间新 + 置信高 + 引用多」自动裁决，但标 `auto_resolved` 并保留 7 天撤销。

### 8.4 未命中（empty）

一行「未命中（已扫 X 条）」→ Agent 正常回答；若本轮产生决策性结论，Stop 钩子可建议「记住这条」，用户回「记住：…」才写入。禁止自动写入。

### 8.5 纠错（S10）

用户在 3 轮内说「不对/不是这个/已经改了」→ 归因到上一条回执最近命中 → 显式负 + 纠错 → 生成 T1 候选并回「已记录」。
若定位不到唯一回执：不猜，回问一次「是指第几条？」。

### 8.6 看板（维护者）

`feedback-loop.html` 新增四块：
1. 回显状态分布（六态饼图/表）；
2. 回执覆盖率与缺口原因（无钩子 / 无桥接 / 过期 / 跨项目）；
3. 自动动作流水（T0/T1，含撤销按钮与 rollback 状态）；
4. 闭环 KPI 趋势（重问率、纠错率、NDCG、复活成功率、回滚率）。

## 9. 指标与验收

### 9.1 KPI（分母为 0 一律「不可核算」，不补零）

| 指标 | 口径 | 目标 |
|---|---|---|
| 回执覆盖率 RCR | 被消费回执 / 总召回（24h 内） | ≥90% |
| 零点击标签占比 | 自动标签 / 全部标签 | ≥80% |
| 独立信号占比 | 含独立信号的 confirm / 全部 confirm | ≥30% |
| 重问率 | S4 召回 / 总召回 | ≤5%，4 周下降 ≥20% |
| 纠错率 | S10 条数 / 总召回 | ≤3% |
| 排序质量 | NDCG@5（配对强标签） | 提升 ≥0.02，p≤0.10 |
| 净化吞吐 | T1 实际动作 / 周 | ≥1 |
| 自动回滚率 | rolled_back / 自动动作 | ≤5% |
| 误伤 | 受保护记忆被自动改动 | **0** |
| 复活成功率 | 复活后 30 天仍 warm / 复活总数 | ≥50% |
| 审计体积 | `audit.jsonl` 日增 | ≤2MB |

### 9.2 字段级 AC（每条都要有端到端用例 + 变异验证）

| AC | 断言 | 变异点（必须红灯） |
|---|---|---|
| V2-1 | 同一回执重复上报幂等，标签只计一次 | 去掉幂等键 |
| V2-2 | 过期回执返回 `expired` 且零写入 | 去掉过期判断 |
| V2-3 | `echo_receipt` 审计不含回答原文/正文 | 把 answer 原文写进 detail |
| V2-4 | 六态互斥且优先级正确 | 调换 `degraded` 与 `conflict` 顺序 |
| V2-5 | utility 投影最多 ±0.03，单次 EWMA 移动 ≤0.1 | 去掉 clamp |
| V2-6 | 自证信号单独存在时永不 confirm | 删 `hasIndependent` 条件（沿用既有变异） |
| V2-7 | T1 动作必须有 24h 影子与 rollback_plan，缺一即 blocked | 跳过影子判断 |
| V2-8 | T2 动作在自动路径中零调用（delete/L0 永不出现） | 在自动层加 delete 分支 |
| V2-9 | 复活只对 archived/dormant 且相关度 ≥0.8 生效 | 去掉阈值 |
| V2-10 | `lifecycle_auto.mode='off'` 时零写入、行为逐字不变 | 去掉 off 短路 |
| V2-11 | 分母为 0 的 KPI 显示 `unavailable`，不显示 0 | 补零 |
| V2-12 | `echo_style='classic'` 时回显与改造前逐字一致 | 改 classic 分支 |

## 10. 实施计划（E0–E6）

| 阶段 | 目标 | 主要文件 | 开关/默认 | 验收 |
|---|---|---|---|---|
| **E0** | 回执协议 + 桥接注入 + `/recall/:id/receipt` + 能力档案 ACP-1 | `mcpRecall.ts`、`mcpHttp.ts`、`mcpBridgeScript.ts`、`echoReceipt.ts`(新)、`echoProfile.ts`(新)、`dataLayout.ts`、`agentOnboard/mcpClients.ts` | `echo_receipt: shadow`、`agent_profile: shadow` | V2-1/2/3；ACP-1/2/5；覆盖率基线 |
| **E1** | 信号 v2 + S9–S13 采集 + 独立性 | `autoFeedbackPolicy.ts`、`autoFeedback.ts`、`hostHookInject.ts`、`tools/auto_feedback.mjs` | `feedback_policy.auto_mode=active` | V2-6；影子对账 |
| **E2** | utility + 有界重排 + 探索 | `echoUtility.ts`(新)、`agent.ts`/`forgetting.ts` 接线 | `echo_projection: shadow→active` | V2-5；NDCG 对照 |
| **E3** | 六态回显 + 文案 + 卡片 v2 + 明细页 | `recallInsight.ts`、`recallEchoState.ts`(新)、`mcpSchema.ts` | `echo_style: classic→glance-v2` | V2-4/12；三端目视 |
| **E4** | T0/T1 自动执行 + `system:auto` + undo | `lifecycleAuto.ts`(新)、`lifecycleProposal.ts`、`mcpLifecycleTools.ts` | `lifecycle_auto.mode=shadow→active` | V2-7/8/10 |
| **E5** | 睡眠闭环 + 复活 + 冲突自动裁决 | `sleepCycle.ts`(新)、`forgetting.ts`、`main.ts` | 每夜 03:00 | V2-9；误伤 0 |
| **E6** | 看板 + KPI + 画像（可选）+ 文档/索引/打包 | `web/feedbackLoop/*`、`web/personal/*`、`specs/*` | `profile_derive=false` | V2-11；全量门禁 |

**每阶段收尾**：A 影响面回归（typecheck / oxlint / 全量 vitest / 索引 `--write` 后 `--check`）、B 端到端真账本验证、C 代码级变异红灯→还原→绿灯；有源码改动走「关端 → 打包 → 验产物 → 启端 → 核运行态」。

**总门禁**：`npm run verify` 全绿 + 真实客户端（Qoder / DSH / WorkBuddy 至少三端）回显与回执目视 + `audit.jsonl` 抽样复算。

## 11. 风险与诚实边界

1. **无钩子客户端覆盖率天然低**：桥接只能看到「会话继续」，看不到最终回答；覆盖率按客户端分列，不合并吹成整体 90%。
2. **S10 文本规则会误判**：`不对` 可能指别的事；只在「3 轮内 + 有回执 + 唯一命中」时生效，不确定就问一次。
3. **utility 仍是相关代理**：排序只动 ±0.03，不能宣称「全局最优」；结论只在评估窗口内成立。
4. **T1 自动归档可能误伤**：用 24h 影子 + 7 天撤销 + 复活路径三层兜底，但「用户当下没用到」不等于「以后不用」，所以不进 delete。
5. **审计体积随回执增长**：回执只存哈希与编号，正文零落盘；超过 2MB/日即采样。
6. **L0 未解锁**：自动层只用元数据与 L1–L6；需要 L0 的动作一律 `blocked`，不静默绕过。
7. **冲突自动裁决可能错**：保留原文、7 天可撤销、页面可回查；不把「自动裁决」写成「已确认事实」。
8. **多项目隔离**：回执、效用、动作全部按 `project_id` 隔离；跨项目一律拒绝。
9. **冷启动**：无回执历史时所有 KPI 显示「还需 N 次召回」，不显示 0 或假曲线。
10. **安全**：回执令牌只认本机 0600 令牌；不把记忆正文、路径、密钥写进回执或日志。

## 12. 对照公开资料（借鉴与不借鉴）

| 项目 | 公开做法 | 借鉴 | 不借鉴/原因 |
|---|---|---|---|
| **mem0** | 写入期 LLM 决策 ADD/UPDATE/DELETE/NOOP；向量 + 图 | NOOP（重复不写）、每条变更可审计 | 不让 LLM 自动 DELETE；本系统删除必须人工 |
| **Letta / MemGPT** | 自编辑记忆块 + sleep-time agent 后台整理 | 「Turn 热路径 / Sleep 冷路径」两段式 | 不把原始自编辑权交给 Agent，避免越权改库 |
| **Zep / Graphiti** | 双时间知识图谱，矛盾边 `invalid_at` 失效而非删除 | 冲突用 `superseded_by` 保留原文 | 不引入外部图库；本地账本 + 现有 `memory_links` 足够 |
| **MemoryOS** | STM/MTM/LPM + 热度晋升/FIFO | 热度（utility）+ 冷热档 + 复活 | 不做固定 FIFO 淘汰；本系统按证据与引用 |
| **A-MEM** | Zettelkasten 笔记互链、动态演化 | 复用即建链（S12）、图谱 1 跳扩展已有开关 | 不自动重写笔记正文 |
| **LangMem** | 热路径 memory manager + 后台 prompt optimizer | 反馈标签 → 后台评估 → 可回滚采纳 | 不自动改系统提示词，只改召回参数且有 guard |
| **ChatGPT Memory** | 用户可见记忆列表、可删可关 | 透明：明细页可看「为什么召回」与逐条反馈 | 不做云端画像；本地优先，默认不生成画像 |
| **Anthropic Memory Tool** | 客户端侧文件式记忆 | 桥接注入会话/回执头的思路 | 不做文件系统直写，路径漂移不可审计 |

**一句话**：公开项目普遍把「反馈」当写入期信号；本设计的差异点是**把回显本身变成回执信道**，让「读」也产生可归因证据，并用有界效用分把证据接回排序与生命周期。

## 13. 需要拍板的五个决策

| # | 决策 | 选项 | 建议 |
|---|---|---|---|
| D1 | 回显默认是否精简为六态一行（Token/金额移入展开） | classic / glance-v2 | 先 `classic` 跑 7 天，三端目视通过后切 `glance-v2` |
| D2 | 自动执行层默认范围 | 仅 T0 / T0+T1 / 全自动 | T0 立即 active，T1 先 14 天 shadow 再 active，T2 永不自动 |
| D3 | 探索流量比例 | 1% / 5% / 10% | 5%（足够估偏且不影响体验） |
| D4 | 是否生成用户/项目画像卡 | 开 / 关 | 默认关，先做「偏好记忆」的只读聚合 |
| D5 | KPI 目标值是否按 §9.1 执行 | 照表 / 调整 | 照表，首月只看趋势不看绝对值 |

## 14. 验收后的「越用越懂」是什么样（可观测定义）

1. 同样的问题，第二次召回把上次被采用的那条排在前面（utility 生效，±0.03 内）；
2. 用户说「不是这个」后，同类问题 7 天内不再优先出同一条；
3. 三个月没用的冷记忆自动归档，但被重新提及时 1 次召回即恢复；
4. 冲突记忆只出胜者，败者可查、可撤销；
5. 看板能回答「这个月系统自动做了什么、撤销了几条、重问率降了多少」——而不是只有「反馈 0 次」。
