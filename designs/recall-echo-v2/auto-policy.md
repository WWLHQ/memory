# AP-1 · 自动化策略表与调度器（spec.md §8 的字段级落地设计）

> 配套：`designs/recall-echo-v2/spec.md` §8（自动化优先 / 四闸口 / 打扰预算 / 熔断）
> 状态：设计稿 v1（2026-12-14）。**尚未进 `specs/`，不是运行时真源**；评审通过后迁入 `specs/` 并挂到 `code-map.md`。
> 覆盖：① 档位存储结构 ② 状态机迁移表 ③ 熔断判定伪码 ④ 调度器 ⑤ 落地顺序与验收。

---

## 0. 三条前置约束

1. **不新建第二套状态名。** 现网已有 `active / hibernating / archived / deprecated / stale / dormant` 与 `decay_class = hot / warm / cold / dormant`。本设计**复用**它们，§8.4 里的 `growth/stable/aging` 只是叙述用的阶段名，落地一律走 §2.1 的映射表。
2. **不把策略塞进 `memories.db.json`。** 该文件整库序列化，策略是高频小写；混进去等于每改一次档位就重写整个记忆库。用独立 `policy.json` + 原子替换。
3. **执行器不新增对外入口。** 现有净化执行器「仅受信内核可调」，调度器也必须是内核内组件，**不暴露 MCP 工具、不开 HTTP 端点**。人只能通过设置页改策略，不能通过 API 直接触发执行。

**一处必须先核对的事实差异**：`decay_class` 的枚举在两处记忆里记录不一致（一处为 `hot/warm/cold/dormant`，另一处多一个 `archived`）。**落库前必须以 `src/core/memagent/` 的实际枚举校对一次**，本设计按四值 + 独立 `archived` 标记书写；若实际含 `archived`，则 §2 的 `archived` 状态与 `decay_class` 合并即可，其余不变。

---

## 1. 档位存储结构（policy 表）

### 1.1 载体与写盘

| 项 | 决定 | 理由 |
|---|---|---|
| 文件 | `<dataRoot>/policy.json` | 与 `memories.db.json`、`audit.jsonl` 同根，备份清单里加一条即可 |
| 写盘 | 临时文件 + `fsync` + `rename` 原子替换 | 防半写导致策略损坏 |
| 版本 | 顶层 `revision`（整数，单调 +1） | 所有写操作 CAS：`WHERE revision = ?` |
| 一致性 | 内容哈希 `etag = sha256(canonical(body))` | 设置页保存时带上旧 `etag`，不匹配拒绝保存 |
| 损坏恢复 | JSON 解析失败 → 用 `policy.default.json` 重建 + 写 `policy.recovered` 事件 + G4 卡片告知 | **不静默重置**：档位是用户设置，丢了必须让人知道 |
| 备份 | 纳入现有备份范围 | 否则换机后回到默认档，行为突变 |

### 1.2 字段表

顶层：

| 字段 | 类型 | 默认 | 取值域 | 谁改 | 审计 |
|---|---|---|---|---|---|
| `schema_version` | int | 1 | 1 | 迁移 | `policy.migrated` |
| `policy_id` | string | `pol_local` | 常量 | — | — |
| `revision` | int | 1 | ≥1 | 每次写 | 事件带 `revision` |
| `updated_at` / `updated_by` | ms / enum | — | `user` / `auto_downgrade` / `migration` | 写时自动 | — |
| `tier` | enum | `standard` | `conservative` / `standard` / `aggressive` | 人（升档需 G3）/ 自动降档 | `policy.tier_changed` |

`budgets`：

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `daily_event_cap` | `{ratio, min, max}` | `{0.02, 20, 500}` | 单日自动事件上限 = 活跃记忆数 × ratio，夹在 min/max 之间 |
| `batch_cap` | int | 50 | 单批影响条数上限（超了拆批，不升档） |
| `interrupt_daily` | int | 1 | 每日打断上限（G1–G4 合计） |
| `interrupt_weekly` | int | 5 | 每周打断上限；超出自动降档 |
| `undo_window_s` | int | 10 | 撤销窗口 |
| `dissent_window_days` | int | 7 | 静默执行后的异议期 |

`automate`：

| 子项 | 字段 | 默认 | 说明 |
|---|---|---|---|
| 净化 | `purge.enabled` | true | 归档/隔离/合并总开关 |
| | `purge.archive_after_idle_days` | 180 | 转 `dormant`→`archived` 的空闲门槛 |
| | `purge.require_evidence_thin` | true | 必须同时证据单薄才归档 |
| 合并 | `merge.enabled` | true | |
| | `merge.dup_threshold` | 0.92 | 相似度 ≥ 此值才合并 |
| | `merge.cross_state` | false | 跨状态（如 dormant 并入 active）默认关 |
| 隔离 | `quarantine.enabled` | true | 质量门拦截后移入隔离区 |
| | `quarantine.codes` | `["narration", "no_assertion"]` | 只隔离白名单拦截码，未知码一律等人 |
| 生长 | `growth.enabled` | true | |
| | `growth.min_evidence` | 1 | 独立证据条数下限 |
| | `growth.dup_reject` | 0.85 | 重复度 ≥ 此值改走合并 |
| | `growth.demote_if_unused_days` | 7 | 入库 7 天零命中降一档 |
| 衰减 | `decay.enabled` | true | 仅算排序新鲜度 |
| | `decay.apply_to_locked` | **false，且不可改为 true** | `locked` 是用户承诺，只有人能手动改单条 |

`gates`（四闸口，直接对应 spec §8.6）：

| 字段 | 默认 | 约束 |
|---|---|---|
| `G1_irreversible.mode` | `always_ask` | **恒为 always_ask**，任何档位不可改；写入时若被改成别的值，直接拒绝并记 `policy.rejected` |
| `G2_conflict.mode` | `ask_when_hit` | 只在冲突条目被召回命中时提示，平时静默 |
| `G2_conflict.quiet_downgrade` | 0.5 | 未裁决前两条同时乘 0.5 |
| `G3.max_delta_confidence` | 0.3 | 单次置信度变动超此值必须人签 |
| `G3.require_preview` | true | G3 卡片必须带影响面预览 |
| `G4.enabled` | true | 熔断复盘卡 |

`weights`（与现网 `feedback` 口径逐值对齐，改这里等于改反馈语义，必须同步 §7.6）：

| 字段 | 默认 | 现网依据 |
|---|---|---|
| `confirm_delta` | +0.1 | `confirm` → confidence +0.1 |
| `reject_delta` | −0.05 | 下限 0.05 |
| `confidence_floor` / `ceil` | 0.05 / 1.0 | 同上 |
| `daily_delta_cap` | 0.2 | 防自激第三闸 |
| `half_life_bonus_days` | 3 | confirm 延长半衰期 |
| `half_life_cap_days` | 90 | 上限 |
| `negative_signals_required` | 2 | 降档需两次独立负信号 |

`breaker`：

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | true | |
| `window_days` | 7 | 回滚率统计窗 |
| `rollback_rate_max` | 0.10 | 超此值熔断 |
| `hit_rate_drop_max` | 0.15 | 召回命中率相对基线下降幅度 |
| `drop_consecutive_days` | 3 | 连续天数 |
| `min_sample_calls` | 30 | **样本不足不判熔断**，防小样本误伤 |
| `conflict_spike_mult` | 2.0 | 冲突数单日突增倍数 |
| `cooldown_hours` | 24 | 暂停自动执行时长 |
| `downgrade_steps` | 1 | 熔断后降几档 |

`scheduler`：

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | true | |
| `interval_minutes` | 15 | tick 间隔 |
| `startup_delay_s` | 60 | 启动后首轮延迟 |
| `quiet_hours` | `["23:00","07:00"]` | 只跑 A 级静默，不发任何卡片 |
| `max_runtime_ms` | 60000 | 超时保存进度、下轮续跑 |
| `lock_timeout_min` | 10 | 僵尸锁抢占阈值 |

### 1.3 默认档位 JSON（`policy.default.json`）

```json
{
  "schema_version": 1,
  "policy_id": "pol_local",
  "revision": 1,
  "tier": "standard",
  "budgets": { "daily_event_cap": { "ratio": 0.02, "min": 20, "max": 500 },
               "batch_cap": 50, "interrupt_daily": 1, "interrupt_weekly": 5,
               "undo_window_s": 10, "dissent_window_days": 7 },
  "automate": {
    "purge":      { "enabled": true, "archive_after_idle_days": 180, "require_evidence_thin": true },
    "merge":      { "enabled": true, "dup_threshold": 0.92, "cross_state": false },
    "quarantine": { "enabled": true, "codes": ["narration", "no_assertion"] },
    "growth":     { "enabled": true, "min_evidence": 1, "dup_reject": 0.85, "demote_if_unused_days": 7 },
    "decay":      { "enabled": true, "apply_to_locked": false }
  },
  "gates": {
    "G1_irreversible": { "mode": "always_ask" },
    "G2_conflict":     { "mode": "ask_when_hit", "quiet_downgrade": 0.5 },
    "G3":              { "max_delta_confidence": 0.3, "require_preview": true },
    "G4":              { "enabled": true }
  },
  "weights": { "confirm_delta": 0.1, "reject_delta": -0.05, "confidence_floor": 0.05,
               "confidence_ceil": 1.0, "daily_delta_cap": 0.2, "half_life_bonus_days": 3,
               "half_life_cap_days": 90, "negative_signals_required": 2 },
  "breaker": { "enabled": true, "window_days": 7, "rollback_rate_max": 0.10,
               "hit_rate_drop_max": 0.15, "drop_consecutive_days": 3, "min_sample_calls": 30,
               "conflict_spike_mult": 2.0, "cooldown_hours": 24, "downgrade_steps": 1 },
  "scheduler": { "enabled": true, "interval_minutes": 15, "startup_delay_s": 60,
                 "quiet_hours": ["23:00", "07:00"], "max_runtime_ms": 60000, "lock_timeout_min": 10 },
  "updated_at": 0, "updated_by": "migration"
}
```

### 1.4 档位预设（不是三份 JSON，而是一张覆盖表）

只覆盖差异项，其余继承默认；**存储时展开成完整快照**，避免"读的时候少了字段就用默认"这种隐式行为。

| 字段 | conservative | standard | aggressive |
|---|---|---|---|
| `automate.merge.enabled` | false | true | true |
| `automate.purge.archive_after_idle_days` | 180 | 180 | 120 |
| `automate.merge.cross_state` | false | false | true |
| `automate.growth.enabled` | false | true | true |
| `budgets.batch_cap` | 20 | 50 | 200 |
| `weights.daily_delta_cap` | 0.1 | 0.2 | 0.3 |
| `budgets.interrupt_daily` | 1 | 1 | **1**（不因激进放宽） |

### 1.5 读写契约

- 升档：走 G3，卡片必须列出"将多自动做什么"，确认后写。
- 降档：**自动、不询问**，写 `policy.tier_changed{by:"auto_downgrade", reason}`；因为降档是止损，询问本身就是打扰。
- `G1.mode`、`decay.apply_to_locked` 两项在白名单外，写入层直接拒绝（不是 UI 层禁用）。
- 优先级：请求参数（`graph_expand` 这类单次开关）> 项目级 policy > 全局 `policy.json` > 内置默认。**单次参数不得改持久策略。**

---

## 2. 状态机迁移表

### 2.1 设计名 → 现网枚举（先解决名字打架）

| §8.4 设计名 | 现网状态 | 判定 |
|---|---|---|
| growth | `active`（新建 ≤7 天） | 时间派生，不单独存状态 |
| stable | `active` | 同上 |
| aging | `hibernating` | 长期未用但可召回 |
| dormant | `dormant` | 超 180 天 |
| archived | `archived` | 已归档，仍可被显式检索 |
| （无） | `stale` | **待校验/冲突**，由证据与冲突驱动，不由时间驱动 |
| （无） | `deprecated` | 已被替代，`merged_into` / `replaced_by` 驱动 |
| tombstone | 删除后的墓碑事件 | 只留事件，不留状态 |

`decay_class` 与状态**并行存在**：`decay_class` 只影响排序新鲜度，状态影响是否参与召回。两者由同一批规则驱动，但不互相赋值。

### 2.2 迁移表

列含义：触发 = 判定条件；Guard = 必须同时成立；动作 = 实际写什么；可逆 = 能否自动回退；人 = 是否需人。

| # | from → to | 触发 | Guard | 动作 | 可逆 | 人 |
|---|---|---|---|---|---|---|
| T1 | `active → hibernating` | `idle > 45d` | `!locked && !pinned && freshness < 0.5` | 只改状态 | 是（T5 反向） | 否 |
| T2 | `hibernating → dormant` | `idle > 180d` | `!locked && !pinned` | 只改状态 | 是 | 否 |
| T3 | `dormant → archived` | `idle > 180d` 且 `evidence_thin` | `!locked && !pinned` 且 `archive_after_idle_days` 达标 | 状态 + `archived=true` | 是（批回滚） | 否 |
| T4 | `active → stale` | 冲突未裁决，或 `evidence_thin` 且 90d 零命中 | `!locked` | 状态 + `conflict_id`（若有） | 是 | 否 |
| T5 | `stale/hibernating/dormant → active` | 新证据通过校验，或 24h 内 2 次独立命中 | 两次 `request_id` 不同 | 状态回升 | 是 | 否 |
| T6 | 任意 → `deprecated` | 被合并或替代 | `merged_into` / `replaced_by` 已写 | 状态 + 谱系字段 | 是（拆合并） | 否 |
| T7 | 任意 → `archived`（手动） | 用户在治理页点归档 | — | 状态 | 是 | **是（显式操作）** |
| T8 | 任意 → 墓碑 | 用户删除 | — | 写墓碑事件，正文入 L0 清理流程 | **否** | **是（G1）** |
| T9 | `archived → active` | 用户恢复 | — | 状态 | 是 | 是 |

T8/T9 与「删记忆」绑定，永不进自动路径——这是 spec §8.9 那条"100 次删除请求必须 100 次人工确认"的落点。

### 2.3 事件与审计（复用现有信封，不新增 schema）

沿用 `audit.jsonl` 的 `action` + `detail` 结构，**不新开事件类型文件**：

```json
{
  "action": "memory_op",
  "detail": {
    "op": "automation.transition",
    "rule_id": "T3",
    "batch_id": "01M9TA7Q2K...",
    "mem_id": "mem_01...",
    "from": "dormant", "to": "archived",
    "guards": { "idle_days": 214, "evidence_thin": true, "locked": false },
    "evidence": { "request_ids": ["req_...", "req_..."] },
    "policy": { "revision": 7, "tier": "standard" }
  }
}
```

- 事件必须自带 `rule_id` 与 `evidence`，否则事后无法回答"凭什么动这条"。
- 合并另发 `automation.merge`，含 `keep_id` / `drop_id` / `similarity`，并保留合并前快照引用（批撤销用）。

### 2.4 并发与崩溃恢复（工程上最容易漏的一半）

- **CAS**：迁移写入条件为 `WHERE mem_id=? AND state=? AND updated_at=?`，失败即放弃本条（不重试、不覆盖）。
- **单飞**：同一 tick 内一条记忆只处理一次；跨 tick 用 `rule_id + mem_id + 日期` 去重键，24h 内不重复执行同一规则。
- **意图先落盘**：每批先写 `automation-journal.jsonl`（`batch_id`、计划条目、policy revision），再执行，再写结果行。
- **崩溃恢复**：启动时扫 journal，凡有 `begin` 无 `end` 的批次 → **整批回滚**（按 journal 里记录的旧值），并写 `automation.recovered` 事件。宁可白做一批，不留半批状态。
- **批撤销**：`batch_id` 可整批回滚；回滚写补偿事件，不物理删历史。

---

## 3. 熔断判定伪码

### 3.1 指标来源

| 指标 | 来源 | 窗口 | 备注 |
|---|---|---|---|
| `rollbackRate` | `automation-journal.jsonl` 的 `rolled_back` / `total_batches` | 7 天 | 分母为 0 时视为 0，不熔断 |
| `hitRate` | `audit.jsonl` 中 `recall` 且 `hits>0` 的比例 | 当日 vs 前 30 天基线 | **排除 `scope=session`**，会话视图不代表检索质量 |
| `sampleCalls` | 同日 `recall` 次数 | 当日 | `< min_sample_calls` 直接返回 OK |
| `conflictSpike` | 当日新增 `conflict_id` 数 / 前 7 日均值 | 1 天 | 均值 0 时按 1 计，避免除零放大 |
| `overCap` | 任何批 `size > batch_cap` | 实时 | 直接证据，不需统计 |

### 3.2 伪码

```ts
type BreakerInput = {
  now: number
  policy: Policy
  metrics: {
    batches7d: number; rolledBack7d: number
    hitRateToday: number | null; hitRateBaseline30d: number | null
    sampleCallsToday: number
    conflictsToday: number; conflictsAvg7d: number
    batchesOverCap: string[]           // batch_id 列表
  }
}

function evaluateBreaker(i: BreakerInput): { trip: boolean; reasons: string[] } {
  const b = i.policy.breaker
  if (!b.enabled) return { trip: false, reasons: ['disabled'] }

  // 样本不足不判：小样本会把正常波动放大成事故
  if (i.metrics.sampleCallsToday < b.min_sample_calls) {
    return { trip: false, reasons: ['insufficient_sample'] }
  }

  const reasons: string[] = []

  // 1) 回滚率
  if (i.metrics.batches7d >= 5) {                       // 批次数太少不看比例
    const rate = i.metrics.rolledBack7d / i.metrics.batches7d
    if (rate > b.rollback_rate_max) reasons.push(`rollback_rate=${rate.toFixed(3)}`)
  }

  // 2) 命中率连续下降（缺基线时不判，不猜）
  if (i.metrics.hitRateToday !== null && i.metrics.hitRateBaseline30d !== null) {
    const drop = i.metrics.hitRateBaseline30d - i.metrics.hitRateToday
    if (drop > b.hit_rate_drop_max) {
      if (consecutiveDropDays(i.now, b.drop_consecutive_days, b.hit_rate_drop_max)) {
        reasons.push(`hit_rate_drop=${drop.toFixed(3)}`)
      }
    }
  }

  // 3) 冲突突增
  if (i.metrics.conflictsToday > b.conflict_spike_mult * Math.max(1, i.metrics.conflictsAvg7d)) {
    reasons.push(`conflict_spike=${i.metrics.conflictsToday}`)
  }

  // 4) 单批越界（直接证据）
  if (i.metrics.batchesOverCap.length > 0) {
    reasons.push(`over_cap=${i.metrics.batchesOverCap.length}`)
  }

  return { trip: reasons.length > 0, reasons }
}
```

### 3.3 触发后的动作顺序（严格串行，不可打乱）

```
1. scheduler.pause()                     // 先停，防止边回滚边执行
2. rollbackBatch(inflight)               // 回滚在飞批次（按 journal 旧值）
3. tier = downgrade(tier, downgrade_steps)   // 标准→保守；保守已最低
4. audit.write({op:'automation.breaker_tripped', reasons, metrics})
5. enqueueGateCard({gate:'G4', reasons, affected:rollbackBatch.ids})
6. cooldownUntil = now + cooldown_hours * 3600_000
```

### 3.4 恢复（滞后，避免抖动）

- cooldown 到期后**不直接恢复**：需同窗口指标回落到阈值 **一半** 以下，且连续 2 个 tick 成立。
- 恢复只回到"暂停前档位 − 1 档"的下限，**需要人点一次才能升回**（G3）。
- 恢复写 `automation.breaker_cleared{recovered_at, tier_after}`。

---

## 4. 调度器

### 4.1 触发源

| 源 | 时机 | 做什么 |
|---|---|---|
| 定时 tick | 每 15 分钟 | 全量扫描一轮（限时限量） |
| 启动 | 启动后 60s | 崩溃恢复 + 首轮 tick |
| 事件驱动 | 新记忆写入后 5 分钟（合并批） | 只跑 growth 评估，不跑全量 |

### 4.2 单飞与锁

- 锁文件 `<dataRoot>/automation.lock`，内容 `{pid, acquired_at, heartbeat_at}`；每 30s 心跳。
- 心跳超 `lock_timeout_min` → 视为僵尸锁，可抢占并记 `automation.lock_stolen`。
- **不允许多实例并发**：UI 多开、打包版 + 开发版同时跑是最常见的重复执行来源。

### 4.3 tick 流程

```
tick(now):
  if paused or now < cooldownUntil: return
  if not tryLock(): return

  policy = loadPolicy()                       // 记 revision
  if evaluateBreaker(...).trip: tripBreaker(); return

  budget = loadBudget(now)                    // 当日已用事件/批次/打断
  cap = min(budget.dailyCap, activeMemories * policy.budgets.daily_event_cap.ratio)
  if budget.eventsToday >= cap: return        // 顺延，不转人工

  plan = []
  plan += planTransitions(policy, limit)      // §2.2 T1–T5
  plan += planMerges(policy, limit)           // 相似度 Top-N
  plan += planQuarantine(policy, limit)
  plan += planGrowth(policy, limit)           // 仅事件驱动轮
  plan  = plan.slice(0, min(batch_cap, cap - budget.eventsToday))

  if quietHours(now): plan = plan.filter(p => p.level === 'A')   // 夜里只做静默

  batchId = newUlid()
  journal.begin(batchId, plan, policy.revision)
  for item of plan:
      if !casApply(item): skipped.push(item)      // CAS 失败即跳过，不重试
      budget.consume(1)
  journal.end(batchId, results)
  writeBudget(budget)

  if budget.interruptsToday > policy.budgets.interrupt_daily:
      autoDowngrade('interrupt_budget_exceeded')   // 超打扰预算自动降档，不询问
```

### 4.4 预算记账

`<dataRoot>/automation-budget.json`：

```json
{ "date": "2026-12-14", "events": 37, "batches": 3, "interrupts": 0,
  "downgraded_at": null, "last_tick_at": 1797253500000 }
```

- 每日 00:00（本地时区）重置；跨天恢复以 `date` 判定。
- `interrupts` 只在真正弹卡（G1–G4）时 +1；收件箱简报不计入打断。
- 超 `interrupt_daily` → 自动降档 + 当日剩余卡片改投收件箱。

### 4.5 幂等清单

| 层 | 键 |
|---|---|
| 批 | `batch_id`（ULID） |
| 条目 | `rule_id + mem_id + yyyy-mm-dd` |
| 事件 | `automation.transition` 内 `batch_id + mem_id` |
| 卡片 | `gate + batch_id`（同批只出一张） |

---

## 5. 落地顺序（对齐三道闸门）

| 原子任务 | 范围 | A 影响面 | B 效果 | C 变异 |
|---|---|---|---|---|
| **P1** policy 存储 | `policy.json` 读写、CAS、默认值、迁移、拒绝非法项 | 备份清单、设置页读路径 | 改档位后重启仍生效；`G1.mode` 改成 `never` 被拒 | 把 `G1.mode` 校验注释掉 → 必须红灯 |
| **P2** 状态机 + journal | T1–T6、CAS、崩溃回滚 | 净化候选执行器调用点 | 构造 3 批，kill 中途 → 重启后整批回滚 | 把 `journal.begin` 挪到执行之后 → 恢复用例必须红灯 |
| **P3** 熔断 | 指标派生 + trip + 降档 + cooldown | recall 审计读取 | 造回滚率 20% → 触发、降档、暂停 24h | 把 `min_sample_calls` 判定删掉 → 小样本用例红灯 |
| **P4** 调度器 | tick、锁、预算、quiet hours、事件驱动 | 主进程生命周期、启动顺序 | 15 分钟内只跑一轮；两实例只有一个动 | 去掉 tryLock → 并发用例红灯 |

**P1 与 P2 必须分开交付**：P1 只读不写记忆，风险低；P2 第一次真正自动改状态，需要完整的崩溃恢复证据。

---

## 6. 验收（8 条，可机检）

- [ ] 改 `tier=aggressive` 后重启，读回的 `budgets.batch_cap == 200`（快照不被默认值覆盖）。
- [ ] 手改 `policy.json` 把 `G1.mode` 设为 `never`：启动时拒绝、记 `policy.rejected`、保持 `always_ask`。
- [ ] `policy.json` 写坏（截断半截 JSON）：自动重建默认档，**并出 G4 卡告知**，不是静默。
- [ ] 造 214 天未用 + 证据单薄 + 未锁定：下一 tick 转 `archived`，事件含 `rule_id=T3` 与 `evidence`。
- [ ] 同一条 `locked=true`：任何自动规则都不命中（含作为合并被丢弃方）。
- [ ] 执行中 kill 进程：重启后该批整批回滚，状态与批前逐字段一致，写 `automation.recovered`。
- [ ] 造回滚率 20% + 样本 ≥30：熔断触发，顺序为 停→回滚→降档→事件→卡→冷却，且 24h 内不再执行。
- [ ] 当日打断已达上限：后续卡片进收件箱、不弹窗，并自动降一档。

---

## 7. 有意取舍与风险

1. **独立 `policy.json` 的一致性**：不是事务文件，极端断电可能丢最后一次写入。取舍：宁可丢一次设置，也不让每次改档位重写整库。
2. **阈值 45/180 天**：与现网 `agingHintText`（45 天）对齐；`archive_after_idle_days=180` 沿用 spec §8.2。激进档调到 120 天属有意放宽，需在 G3 卡里显式说明。
3. **自动降档不询问**：会在用户不知情时变保守。补偿措施是 G4 卡与收件箱简报里写清"因何降档"，**不能只改不告**。
4. **`importance` 不进自动路径**：自动系统只动 `confidence`、`decay_class`、状态；`importance` 与正文只有人或 Reflect 能改。
5. **quiet hours 只降级不阻塞**：夜里仍跑 A 级静默动作，否则凌晨写入的记忆要等到早上才归位。
6. **已知未覆盖**：跨项目策略、多用户并发（当前单机单用户假设）、L0 密文状态与归档的交互，三者本版不处理，落地时单列。
