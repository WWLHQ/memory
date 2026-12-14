# RE-1 · 通用召回回显规格 v1.0

> 状态：草案 v1.3（2026-12-14）· 适用对象：**所有 agent 宿主**（CLI / IDE / Web 工作台 / 桌面端 / 移动端）
> 版本：v1.0 内容层 + 三档；v1.1 补 §7 票据反馈通道与 §8 自动化；v1.2 §8 改为自动化优先（策略授权取代逐条确认，四闸口 + 打扰预算 + 熔断）；**v1.3 判档五值定稿（card 验回调、fold 验身份头），票据 POST 仅开 confirm**。
> 一句话：**RE-1 定义的是"回显协议"，不是"回显界面"。** 界面由宿主决定，内容与数字由本规格锁定。
> **本文件不是运行时真源。** 项目内运行时口径以 `specs/recall-echo-contract.md` 为准；RE-1 是把它通用化后的提案，冲突时以契约为准，直到 RE-1 被采纳进契约。

---

## 0. 三个必须先承认的事实

1. **MCP 只保证一条文本通道。** 任何富渲染都是宿主赏的，不是协议给的。
2. **折叠是宿主能力，不是内容能力。** 已实测：DSH 把 `<details>` 转义成字面尖括号；WorkBuddy 能解析但不提供折叠交互（summary 与正文平铺）；SCNet 只允许一层折叠，嵌套会被提升成同级独立行。
3. **通用性的瓶颈不是"画得好看"，是"有没有位置放"。** 有的宿主能把工具结果渲成卡片，有的只给一段纯文本，有的连工具结果都不给用户看。

由此得出唯一正确的默认值：**最丑但最不会坏的那一档，而且是零标签、零链接。**

---

## 1. 内容层：RE-1 echo 快照

### 1.1 顶层字段

| 字段 | 类型 | 说明 | 缺省时 |
|---|---|---|---|
| `schema` | string | 固定 `memagent.recall.echo.v1` | 拒绝渲染 |
| `request_id` | string | 一次召回的唯一 id，幂等去重用 | 拒绝渲染 |
| `observed_at` | epoch ms | 快照生成时刻（北京时间为展示口径） | 显示"时间不可用" |
| `hit_count` | metric | 命中条数 | `null` |
| `background_count` | metric | 背景条数 | `null` |
| `scanned_memories` | metric | 本次扫描的记忆总条数 | `null` |
| `payload_tokens` | metric | 命中正文估算 token | `null` |
| `background_tokens` | metric | 背景估算 token | `null` |
| `injected_tokens` | metric | 实际注入（命中 + 背景） | `null` |
| `corpus_tokens` | metric | 全量基线估算 | `null` |
| `saved_tokens` | metric | 省量 = 基线 − 注入 | `null` |
| `budget_trimmed_tokens` | metric | 被预算裁掉的量 | `null` |
| `today_calls` / `all_calls` | metric | 累计调用次数 | `null` |
| `today_saved_tokens` / `all_saved_tokens` | metric | 累计省量 | `null` |
| `cost` | object | 见 1.3 | `null` |
| `dispatch` | object | `source` / `suggested` / `applied` / `reason`，决定"模式"段 | `null` ⇒ 不显示模式段 |
| `hits[]` | array | `mem_id` / `content` / `layer` / `decay_class` / `score` / `matched_terms` / `evidence_ref` / `pinned` / `locked` | `[]` |
| `background.items[]` | array | `category` / `content` / `tokens` / `pinned` / `created_at` / `truncated` | `[]` |
| `snapshot_hash` | hex | 快照哈希，逐字一致性校验用（见 §3.4） | 拒绝渲染 |

### 1.2 quality 枚举（每个 metric 必带）

| quality | 含义 | 展示要求 |
|---|---|---|
| `actual` | 账本实数 | 原样显示 |
| `provider_reported` | 模型/网关自报 | 原样显示，不二次换算 |
| `derived` | 由其他 metric 算出 | 显示值 + 标"派生"（紧凑档可省标注，但**不得改值**） |
| `estimated` | 估算（如 `chars_div_2_v1`） | 显示值 + 标"估算" |
| `unavailable` / `stale` | 不可用 / 过期 | **显示"不可核算"** |
| `not_applicable` | 不适用 | 显示"—" |

**值域契约（最容易被违反的一条）：**

- `value=null` **必须**显示为"不可核算 / 不可用"，**严禁**写成 `0`、`¥0`、`—元` 或猜测值。
- token 永远是**估算**（`chars_div_2_v1`），不是模型 usage；金额永远是**本地单价换算**，不是厂商账单。两者在 T1/T2 档必须显式注明。
- 客户端**不得**从摘要行反推、补算、或复用上一次召回的数值。

`metric` 的结构固定为：

```
{ "value": <number|null>, "quality": "<枚举>", "source": "<来源>", "method": "<可选>", "reason": "<可选>", "observed_at": <ms> }
```

### 1.3 `cost`

```
cost = {
  "currency": "CNY",
  "unit_price_cny_per_mtok": metric,   // 用户在参数页设置
  "this_call_cny": metric,
  "saved_cny": metric,
  "today_cny": metric,
  "all_cny": metric
}
```

### 1.4 样例快照（fixture `fx-01`，取自一次真实召回，可作回归基准）

```json
{
  "schema": "memagent.recall.echo.v1",
  "request_id": "req_01M9T7MH6Z1Z9RF5FCFMQ5REP9",
  "observed_at": 1797250500060,
  "hit_count":            { "value": 3,         "quality": "actual" },
  "background_count":     { "value": 5,         "quality": "actual" },
  "scanned_memories":     { "value": 9371,      "quality": "actual" },
  "payload_tokens":       { "value": 458,       "quality": "estimated", "method": "chars_div_2_v1" },
  "background_tokens":    { "value": 300,       "quality": "estimated", "method": "chars_div_2_v1" },
  "injected_tokens":      { "value": 758,       "quality": "derived",   "method": "sum_of_estimated_tokens" },
  "corpus_tokens":        { "value": 8645497,   "quality": "estimated", "method": "chars_div_2_v1" },
  "saved_tokens":         { "value": 8644739,   "quality": "derived",   "method": "max_zero_corpus_minus_injected" },
  "budget_trimmed_tokens":{ "value": 45106,     "quality": "derived",   "method": "max_zero_pre_cap_minus_payload" },
  "today_calls":          { "value": 982,       "quality": "actual" },
  "all_calls":            { "value": 11284,     "quality": "actual" },
  "all_saved_tokens":     { "value": null,      "quality": "unavailable", "reason": "legacy_audit_missing_savings" },
  "dispatch": { "source": "auto", "suggested": "pattern_reasoning", "applied": "pattern_reasoning",
                "reason": "自动分流：default 命中 模式推理（通用、模板）" },
  "snapshot_hash": "e7c4fad6fbdb6686e89377d8ce43452793f4beb22a9b568d2fb6bc1d228db2b1"
}
```

> `all_saved_tokens` 故意保留为 `null` + `unavailable`：这是本规格的**活体反例**，用来防止实现方把空值补成 0。

---

## 2. 承载层：三档逐字样例

三档**共用同一份 echo 快照**。以下三段的数字必须逐字相同（§3.4 给机检方法）。

### 2.1 T0 · 纯文本单行（**唯一真通用档**）

适用：任何宿主，包括只有"把文本追加到回答末尾"这一项能力的 CLI。
硬约束：**单行、零 HTML 标签、零链接、零 Markdown 语法**（`▶` `｜` 是普通 Unicode 字符，不是标记）。

```text
▶ ⚙ 模式推理 ｜ 🎯 命中 3 条 (458t) ｜ 📎 背景 5 条 (300t) ｜ ⚡ 省 8,644,739t ｜ 💰 ¥0.000152（省 ¥1.73） ｜ 今日 982 次 ｜ 全部 11284 次
```

退化规则（按顺序判定，命中即停）：

| 条件 | 输出改写 |
|---|---|
| `dispatch=null`（会话视图） | 删除 `⚙ 模式…｜` 整段，从 `🎯` 开始 |
| `hit_count=0` | `🎯 命中 0 条`，且**不出现任何 `[n]` 编号** |
| `saved_tokens.quality=unavailable` | `⚡ 省 不可核算` |
| `cost=null` | 删除 `💰 …｜` 整段 |
| `all_saved_tokens=unavailable` | 仅影响展开档，T0 不受影响（T0 不显示省额） |
| 有告警 | 行尾追加 ` ｜ ⚠ <短原因>`，仍保持单行 |

### 2.2 T1 · 纯 Markdown 全量（无任何 HTML）

适用：渲染 Markdown 但不稳定支持 HTML 的宿主（Web 工作台、IDE 侧栏、多数客户端）。
硬约束：零 HTML 标签、零 `<a>` 链接、层级最多两级。

```markdown
**⚙ 模式推理**（自动分流：default 命中 模式推理（通用、模板）） ｜ 命中 3 条 ｜ 背景 5 条

**📊 本次召回统计汇总**
- 命中 3 条（458t） · 背景 5 条（300t） · 扫描 9,371 条
- 注入 758t / 全量基线 8,645,497t · 预算裁剪 45,106t
- 省量 8,644,739t · 估算 ¥0.000152（省 ¥1.73）
- 累计：今日 982 次（¥0.0979） · 全部 11284 次（¥1.61）

**🎯 本次用上的依据**
- [1] 落地顺序：write_memory / feedback / get_write_status 优先（L2·warm · 0.96）
- [2] decayClassFromAge 四档：hot ≤7d / warm ≤45d / cold ≤180d / dormant（L2·warm · 0.91）
- [3] 每轮第一步必须先 recall_memory（L1·hot · 0.11）

**📎 项目背景 5 条（300t）**
- [decision] DSH 插件 @local/memagent-recall-card 不能直接复用到 SCNet…
- [decision] 第二数据源顺序：P4 Notion → P5 飞书 → P6 双向 → P7 IMA…
- [decision] KB-DISTILL v1 知识库接入（待确认）…
- [decision] 设计稿真源归档口径…
- [fact] 边界条件适用场景定义…

**💠 命中记忆 3 条（458t）**
- [L2/warm] 批次落地顺序…（相关度 0.96）
- [L2/warm] decayClassFromAge 四档…（相关度 0.91）
- [L1/hot] 硬性流程规则：每轮第一步先检索…（相关度 0.11）

**⚡ Token 用量**
- 本次注入 758t（命中 458t + 背景 300t） · 全量基线 8,645,497t · 预算裁剪 45,106t
- 口径：估算（字符数 ÷ 2），非模型 usage

**💰 省钱与费用**
- 本次 ¥0.000152（省 ¥1.73） · 今日 982 次 ¥0.0979 · 全部 11284 次 ¥1.61
- 单价 ¥0.2/百万预算单位（用户设置，非厂商账单） · 全部省额：不可核算
```

截断规则：单条正文超过 80 字用 `…` 收尾，**不截断数字**；`[n]` 编号必须与 `🎯 依据` 段一一对应，不得跳号、不得补号。

### 2.3 T2 · 宿主组件卡（能力上限档）

适用：有组件插槽的宿主（CodeBuddy 的 `show_widget`、DSH 的 `turnTail`、带面板插槽的桌面端）。
**只有宿主声明了组件能力才可发；不声明一律不发。**

字段（服务端生成，客户端**原样使用**，不得重算、不得增删段）：

| 字段 | 内容 |
|---|---|
| `titleLine1` | `模式简称 ｜ 命中 N 条 (Nt) ｜ 背景 N 条 (Nt) ｜ ⚡ 省 Nt` |
| `titleLine2` | `本次 ¥X（省 ¥Y） ｜ 今日 N 次 ｜ 全部 N 次` + 灰色小字「点击查阅详细内容」 |
| `mode` | 完整分流口径（展开区第一行）；`null` 时不渲染该行 |
| `summary` | 4 行统计（命中/用量/省量/累计） |
| `basis[]` | `[n]` + 正文片段 + `Lx · 温度 · 分数` |
| `background[]` / `hits[]` | 逐条，`hits` 每条带 `feedback_hint`、`reinforce_count` |
| `secondary` | 次模式一句话，`null` 不显示 |
| `warnings[]` | 告警，放最后 |
| `widget_code` | 固定模板字符串，**逐字符原样传入宿主** |

渲染硬约束：
- 默认收起、标题两行、用小箭头（`▸/▾`）标示可展开，**不要行首大黑三角 `▶`**；
- 展开顺序固定：`mode → summary → 背景 → 命中 → 依据 → ⚠ 告警`；
- **卡内、卡后均零 `<a>` 链接**（宿主见到链接会整条改按链接预览渲染，卡片直接不显示）；
- 卡片之后**不输出任何文字**，也不得把 T0 单行与卡片同时输出（二选一，绝不并存）。

### 2.4 逐字一致性（可机检，这是"通用"的验收定义）

> **同一条 echo 快照喂给任意三个宿主，剥掉全部样式后，抽出的数字序列必须完全相同。**

实现方法：定义 `numbers(X)` 为按出现顺序抽取的数字串数组。T1 的数字比 T0 多（T0 只是子集），所以断言写成**子序列 + 逐项相等**，不是数组全等：

```
subseq(numbers(T0), numbers(T1))          // T0 的数字按原顺序全部出现在 T1 中
for each field in {hit, payload, bg, bg_tokens, saved, cost, saved_cny, today, all}:
    value_T0(field) == value_T1(field)    // 含千分位与小数位，字符串相等
sha256(canonical(echo)) == snapshot_hash  // 快照未被中间层改写
```

任何一项不等即判不合格：**不许"看起来差不多"，只许逐字相同**。

---

## 3. 判档与能力协商

### 3.1 优先级（高 → 低，命中即停）

| 序 | 依据 | 结果 |
|---|---|---|
| 1 | `X-Memagent-Render: card` **且**该 client 已在 `card_ok` | T2 |
| 2 | `X-Memagent-Render: card` 但未 ack 通过 | T1（试渲染，不承诺） |
| 3 | `X-Memagent-Render: fold` / `fold-flat` **且**带 `X-Memagent-Client` | 折叠档（T1 的变体） |
| 4 | `X-Memagent-Render: markdown` | T1 |
| 5 | `X-Memagent-Render: text`（可压过白名单） | T0 |
| 6 | 宿主注册表命中（客户端 id / UA / AAF 声明） | 该宿主登记档（**默认值缓存，不是能力来源**） |
| 7 | 请求参数 `detail=true` | T1 |
| 8 | **默认** | **T0** |

两条判档前置（2026-12-14 定稿）：`fold` 必须与 `X-Memagent-Client` 同时出现，否则忽略并落 T0；`card` 必须通过一次 `render-ack` 才算 T2，未 ack 按 T1 出且卡内必须自足（不依赖展开）。

**默认档必须是 T0。** 任何"猜不出来就当富媒体"的实现，都会在下一个宿主上炸一次。

### 3.2 能力矩阵

| 宿主类型 | 可用槽位 | 默认档 | 折叠 | 反馈通道 | 已知坑 |
|---|---|---|---|---|---|
| CLI（Codex / Claude Code / Qoder CLI） | S1 回答末尾 | T0 | 无 | 文字码 / 本地命令 | 加 `fold` 头会露裸标签 |
| IDE（Cursor / Windsurf 等） | S1 + S2 工具结果旁 | T0 → T1 | 无 | 同上 | 链接易被改成预览 chip |
| Web 工作台（SCNet / Qoder 客户端） | S1 + S3 侧栏 | T1 | **只可一层** | 本机回环页 | 嵌套 `<details>` 会被提升 |
| 富媒体宿主（CodeBuddy） | S1 + S4 卡片插槽 | T2 | 可 | 卡内按钮 | `display.card` 为 null 时仍须出卡 |
| DSH 桌面端 | S4（`turnTail`） | T2 | 可 | 宿主命令 `/memagent-feedback` | 走 Markdown 通道必露标签，只能靠插件 |
| WorkBuddy | S1（+ `show_widget`） | T0 文本 / T2 卡 | **不可**（解析但不交互） | 卡内按钮 | 加折叠白名单只会让明细全铺，更差 |
| 移动端 | S1 | T0 | 无 | 文字码 | 长行易换行，注意 2 行宽上限 |

槽位定义：**S1** 回答末尾文本 · **S2** 工具结果旁注 · **S3** 独立面板/侧栏 · **S4** 宿主组件插槽。
**能否"通用"只取决于 S1；S2–S4 是加分项，不是承诺项。**

### 3.3 失败与降级

| 情形 | 必须的行为 |
|---|---|
| 宿主声明了 T2 但没回调 | 降 T1，且**不得**重复输出 |
| 组件渲染失败 | 降 T1；**不静默吞掉**（吞掉 = 用户以为没召回） |
| 召回失败（超时/未启动/非法/损坏） | 明确写"本次未使用记忆" + 分型原因，**不得伪装成零命中** |
| `snapshot_hash` 校验不符 | 按"不可用"处理，数字全部降级为"不可核算" |
| 客户端不支持反馈通道 | 只显示可读文本，**不显示假按钮** |

降级原则一句话：**只降承载，不降内容。** 三档下的编号、顺序、数字、口径逐字一致。

---

## 4. 反馈通道（必须绕开对话）

| 通道 | 适用宿主 | 成本 |
|---|---|---|
| 卡内真按钮 → 本地 `feedback` 接口 | S3 / S4 | 0 token，0 轮次 |
| 回环确认页（`127.0.0.1:<port>/recall/<ticket>`） | 任意有浏览器的宿主 | 0 token，0 轮次 |
| 一次性反馈码 → 粘到本地面板/命令行 | 纯 CLI | 0 token，0 轮次 |
| 文字口令「N 有用」 | **兜底，不作设计** | 烧一轮对话 |

规则：反馈只写**不可变事件**，不直接改正文；写回要能解释"为什么这条加权/降权/进入净化候选"。
**票据通道的完整定义见 §7；自动反馈与自动化生命周期见 §8。**

---

## 5. Agent 侧禁止事项

1. 禁止补数：`null` 不得写成 `0` / `¥0` / "约 0"。
2. 禁止改写：命中数、省量、金额、编号逐字复制。
3. 禁止编造 `[n]`：编号必须存在于依据段，`hits=0` 时一律不标。
4. 禁止在 T0/T1 档输出任何 HTML 标签（`<details>`、`<mark>`、`<a>` 均不可）。
5. 禁止把"失败"写成"没找到相关记忆"。
6. 禁止 T0 单行与 T2 卡片同时出现。
7. 禁止跨轮复用上一次召回的数值。
8. 禁止把"估算 token"说成模型 usage、把"本地换算"说成账单。

---

## 6. 验收清单（6 条，全部可机检）

- [ ] `fx-01` 快照渲染 T0/T1，`numbers()` 逐项相等。
- [ ] `all_saved_tokens` 为 `unavailable` 时，展示为"不可核算"，全链路无 `0` 兜底。
- [ ] 构造 `hit_count=0` 快照：T0 显示"命中 0 条"，全文无 `[n]`。
- [ ] 构造 `dispatch=null` 快照：T0 不出现 `⚙ 模式…` 段。
- [ ] 构造召回失败快照：文案含"本次未使用记忆"+ 分型原因，且不含"0 条"。
- [ ] 任意档位下 `grep -c "<a "` 与 `grep -c "<details"` 均为 0（T2 卡除外，卡内亦为 0）。
- [ ] 全部可见文本中不出现 `http://127.0.0.1` 或票据链接（零链接硬规则；票据只进 `display.detail_url`）。
- [ ] 任何反馈提示不得写成"已记录 / 已生效"，除非 `POST` 返回 `ok:true`（未落地前只能写"尚未生效"）。

---

## 7. 票据反馈通道（§4 的落地形态）

### 7.1 定位与三条硬约束

票据不是 UI，是**入站凭据**：它只回答"这次能对哪一条命中、做哪一种反馈"，不承担展示。

1. **一票一源**：票据绑定一次 `request_id` + 一份 `snapshot_hash` + 那一次的 hits 列表。跨轮复用一律无效。
2. **零 token、零轮次**：写入走本机 HTTP，绝不回到对话里再发一条消息。
3. **票不可外发**：票据即 bearer 凭据，只在 `127.0.0.1` 生效；不进 URL 之外的地方（不写日志明文、不放 Referrer）。

与现有实现的关系：现有 `/recall/<id>` 只**读**（页面生成可粘贴的 `feedback(...)` 文本），§7 补的是**写**（POST 端点）与**撤销**。在 POST 未落地前，页面必须继续只生成文本且明写"尚未生效"，不得假装已提交。

### 7.2 票据格式

| 部分 | 值 | 说明 |
|---|---|---|
| 票 id | 22 字符 base64url（128 bit 随机） | 沿用现有 `RecallDetailTickets` 生成方式，不可猜、不含语义 |
| 短码 | `tk-XXXXXXXX`（前 5 字节 Crockford base32） | 给纯文本宿主：用户复制粘贴，服务端反查同一张票 |
| URL | `http://127.0.0.1:8204/recall/<id>#hit-<n>` | 阅读页；`#hit-n` 与依据段 `[n]` 一一对应 |
| 服务端载荷 | `request_id` / `snapshot_hash` / `project_id` / `issued_at` / `expires_at` / `hits[{index, mem_id, layer, score, evidence_ref, digest}]` / `used[]` / `nonce` | 只存内存，不下发；`digest` 为命中正文摘要，防止票被换绑 |
| 下发位置 | 仅 `display.detail_url`（JSON 字段） | **不得进卡内、不得进正文**——卡内零链接是四次实机回归的定论 |

写入端点（新增，**定稿：只开 confirm**）：

```
POST /recall/<ticket>/hit/<n>        body { action, idem, client }    action 仅接受 confirm
POST /recall/<ticket>/hit/<n>/undo   body { idem }                    仅 confirm 事件
POST /recall/<ticket>/render-ack     body { card_token, ok }          card 档准入
→ 200 { ok, duplicate, event_id, applied: { confidence, reinforce_count, half_life_days } }
→ 410 票过期或已淘汰（走失效页，仍是 200 HTML，见 7.4）
→ 403 非本机 / Origin 不符 / 票不含该 n
→ 422 action_not_open（reject / disputed 传入时）
```

`reject` / `disputed` 未开闸期间不走票据：负反馈继续以文字口令（`N 没用`）与治理页人工审批两条已有路径提交。页面上的"没用"按钮必须置灰并注明原因，不得点了没反应。

### 7.3 幂等键

```
idem = sha256(request_id | mem_id | hit_index | action | snapshot_hash)[0:16]
```

- **重复提交（双击、重放、刷新重提）必须返回 `duplicate:true`，且不写第二条事件。** 现有 `feedback` 已有基于「同 recall + evidence + 版本」的去重，票据侧只需把 `idem` 一并带上做交叉校验。
- 同一票同一 hit：`confirm` / `reject` / `disputed` 各最多一条有效事件；后到的**不同** action 走 `supersedes`（不删旧事件，追加新事件并把旧事件标 `superseded_by`）。
- 幂等表存内存 LRU；冷启动后用 `audit.jsonl` 重建最近 24h 的 `idem` 集合，避免重启后重复入账。
- **`idem` 由服务端重算校验**，不接受客户端自报值直接落库。

### 7.4 TTL 与失效

| 项 | 值 | 理由 |
|---|---|---|
| TTL | **30 分钟** | 与现有明细页票一致；足够"看完再点"，又短到不会跨会话误用 |
| 容量 | 200 张，LRU 淘汰 | 淘汰即失效，防内存无限涨 |
| 撤销窗口 | **10 秒** | 误点可救；写 compensation 事件，不物理删 |
| 失效响应 | HTTP **200** + 失效页（非 404） | 现有口径是 200，`code-map` 里有一处 404 旧记载，属已知不一致，以实现为准 |
| 读取消耗 | 否 | 反复打开阅读页不该烧票；只有写入才算用过 |
| 零命中 | 不签票 | 无 hit 可反馈，签票会诱导用户点空 |

安全边界：只监听 `127.0.0.1`；`rejectUntrustedHost` 校验 Host/Origin；`Referrer-Policy: no-referrer`；CSP `default-src 'none'`；票 id 不进 `actions.log`（日志里只记 `ticket_hash` 前 8 位）。撤销窗口过后回滚，走正常的反向反馈事件。

### 7.5 薄适配器最小接口

适配器只做三件事，**不碰业务、不改数字**。行数预算 30–80 行，超过说明把回显逻辑又抄了一遍。

```ts
type Action = 'confirm' | 'reject' | 'disputed'

type Caps = {
  html?: boolean
  fold?: 'none' | 'flat' | 'nested'
  widget?: boolean
  canOpenUrl?: boolean
  canPostLocal?: boolean   // 能对 127.0.0.1 发请求（决定按钮还是短码）
}

type Adapter = {
  id: string                        // 必填，作为 X-Memagent-Client 身份头，不参与鉴权
  caps: Caps
  render(echo: RecallEcho): void     // 选 T0/T1/T2，原样贴，零改写
  mountFeedback?(echo: RecallEcho, host: FeedbackHost): void
}

type FeedbackHost = {
  submit(hit: number, action: Action, idem: string): Promise<{ ok: boolean; duplicate?: boolean }>
}
```

六条接口约束：

1. 请求必须带 `X-Memagent-Client: <id>`，否则按 T0 处理（身份只用于归因，不做授权）。
2. `render` 只允许选档与贴文本，**禁止重算、四舍五入、补 0**。
3. 组件渲染失败：降一档，且只降一次；再失败转 T0。
4. 无 `canPostLocal` 的宿主：不给按钮，给短码 `tk-XXXXXXXX` + 一句「在本机记忆面板粘贴此码可反馈」。
5. `idem` 由适配器本地生成（同一 hit 重复点击复用同一个），不缓存票据、不预取。
6. 失败静默（不弹错），但要在下次 T0 行尾挂一次 `⚠ 反馈通道不可用`，让用户知道闭环断了。

### 7.6 与现有 `feedback` 工具的对齐

票据是 `feedback` 的**另一个入口**，不是第二套语义。字段映射：

| 票据侧 | `feedback` 参数 | 固定/规则 |
|---|---|---|
| `hits[n].mem_id` | `mem_id` | **服务端校验必须属于该 `request_id` 的 hits**，否则 403（防伪造） |
| `action` | `verdict` | 白名单，**当前仅 `confirm` 对票据开放**；`reject`/`disputed` 422 |
| `request_id` | `recall_id` | 必填，缺失即拒绝 |
| `hits[n].evidence_ref` | `evidence_ref` | 原样透传 |
| 页面来源 | `source` | 阅读页 = `ui`；宿主内按钮 = `recall_card`；命令行 = `cli` |
| — | `event_mode` | 恒 `explicit` |
| — | `implicit` | 恒 `false`（票据只承载人的显式动作） |
| `idem` / `ticket_id` | 不入参，写 `audit.detail` | 只做归因与去重，不改事件 schema |

效果口径完全继承现状：`confirm` → `confidence +0.1`、`reinforce_count +1`、有显式半衰期则 `+3 天`（上限 90）；`reject` → `confidence −0.05`（下限 0.05）；`disputed` → 不改置信度，写 `conflict_id` 并进冲突队列。

三条不对齐就是 bug：

- 票据**不得**绕过 `feedback` 的校验直接写账本；
- 票据**不得**引入只有它能用的新字段（`ticket_id` 只进审计 detail）；
- 票据**不得**改变投影开关（`projection` 不开，与现状一致）。

TCP 8202 路径不签票、零命中不签票，仍走文字口令——§7 不改变这两条既有行为。

### 7.7 §7 验收（5 条）

- [ ] 同一 `idem` 连发 3 次：账本只有 1 条事件，后两次 `duplicate:true`。
- [ ] 票过期后写入返回失效，且页面仍是 200 HTML。
- [ ] 用 A 票的 `request_id` 配 B 票的 `mem_id` 提交：403，账本零变化。
- [ ] `confirm` 后 8 秒内 `undo`：写补偿事件，原事件标 `superseded_by`，`confidence` 回到原值。
- [ ] 无 `canPostLocal` 的宿主：不出现按钮，短码可被本机面板识别并落到同一条 `mem_id`。
- [ ] 票据 POST 传 `reject`：`422 action_not_open`，账本零变化，页面"没用"按钮为置灰态。
- [ ] `card` 档首次请求未 ack：输出为 T1；连续 3 次未 ack 后永久 T1，清 `card_fail` 后可重试。

---

## 8. 自动化优先：反馈、净化、生长与生命周期

> 目标：**自动是主流程，人只在关键点出现。** 但"自动"不是"随便改"——每一条自动动作都必须可归因、可撤销、有上限，否则记忆库会自己把自己带偏。

### 8.0 授权模型：把"确认"从流程里搬到配置里

频繁打扰的真正原因不是"自动不够"，而是**把授权做成了逐条确认**。改法只有一句：**用一次性的策略授权，换掉无穷次的逐条点头。**

两种授权必须分清（这是整套自动化的地基）：

| | 逐条确认 | 策略授权 |
|---|---|---|
| 形态 | 每次动作弹卡，人点"允许" | 人在设置页选一次档位，之后同类动作自动执行 |
| 频次 | 随工作量线性增长 | 常数级（换档时才发生） |
| 适用 | 不可逆、跨边界、高风险 | 可逆、范围内、可撤销 |

**一条绝不能越的线：系统事件、后台通知、"用户没说话"都不是授权。** 默许执行的前提是"这个动作早已被用户的策略覆盖"，而不是"用户沉默所以默认同意"。不可逆动作在任何档位下都不享受策略授权，必须逐条问。

### 8.1 四类处置

| 类 | 典型动作 | 处置 | 人参与 |
|---|---|---|---|
| **A 静默自动** | 排序权重微调、`growth→stable→aging` 迁移、归档 dormant、重复合并、低质隔离、新事实入库 | 立即执行 + 写事件 + 7 天异议窗 | 无 |
| **B 静默执行 + 事后通报** | 单批影响 >50 条、合并跨状态条目、批量归档 | 执行完往收件箱放一条简报，不打断、不弹窗 | 无（可事后异议） |
| **C 提议待人** | 冲突裁决、跨项目合并、删正文、改 L0、置信度跨档跃迁 >0.3 | 进队列，一次点击可决 | **是（关键点）** |
| **D 禁止自动** | 把系统通知/后台事件当授权、自动二选一冲突、静默删除、把测算值写成实数 | 永不 | — |

**硬边界：隐式信号永不投影 trust**（现有实现已如此，继续保持）。它只影响本次/近期的召回排序，不改记忆的长期可信度——否则模型引用了自己上次编的内容，会被当成"被证实"。

### 8.2 自动净化（A/B 级，静默执行）

| 条件 | 动作 | 可逆 |
|---|---|---|
| `dormant` 且年龄 >180 天 且 证据单薄 且 90 天内零命中 | 归档（不删） | 是，一键恢复 |
| 同项目内重复度 ≥0.92 | 合并为一条，`evidence_ref` 取并集，保留较早 `created_at` | 是，保留合并前快照 |
| 与另一条冲突且置信度差 <0.2 | **不自动裁决**（硬规则）：两条同时降到 0.5× 并标「待裁决」 | 是 |
| 质量门拦截（`rejudge` 命中拦截码） | 移入隔离区，不参与召回 | 是 |
| 正文被判定为"叙述/无断言" | 降级为背景类，不进依据段 | 是 |

自动化只做**状态迁移**，不做**内容改写**。改写正文、删记录、动 L0，永远留在 C 级。

### 8.3 自动生长（A/B 级，静默执行）

写入门槛（全满足才自动落库）：

1. 至少 1 条独立证据（会话原文 / 文件路径 / 外部链接），不允许"模型自己的总结"单独成条；
2. 是陈述句而非问句、假设句、计划句（"要不要…""我打算…"不入库）；
3. 与现有条目重复度 <0.85，否则走合并而不是新增；
4. 落库即 `warm`，7 天内若零命中自动降一档（防止一次性写入占坑）。

生长与净化用同一套状态机，只是入口不同。

### 8.4 生命周期状态机

```
growth ──(7d 有命中)──> stable ──(>45d 无命中)──> aging ──(>180d)──> dormant ──(B 级自动)──> archived
   └──(7d 零命中)──> aging                    aging ──(命中)──> stable
```

> **这只是叙述阶段名，不是新枚举。** 落地一律映射到现网状态：growth/stable → `active`、aging → `hibernating`、dormant → `dormant`、archived → `archived`；另有 `stale`（待校验/冲突）与 `deprecated`（已被替代）由证据和谱系驱动，不由时间驱动。字段级映射、迁移表（T1–T9）、熔断伪码与调度器见 [`auto-policy.md`](auto-policy.md)。

- 每次迁移写**一条事件**（含触发条件、旧值、新值、依据三项），可在审计里逐条回放。
- 新鲜度只影响排序：`0.5^(年龄/半衰期)`，下限 0.05，不动正文、不改信任度。
- 状态迁移是**批量、可回滚**的：一次净化批给一个 `batch_id`，支持整批撤销。

### 8.5 防自激四道闸

1. **隐式不投影**：见 8.1。
2. **单条日调整上限 ±0.2**：同一天内反复被引用，收益递减，防止热条目垄断。
3. **同一次召回只计一次**：一条记忆在同一 `request_id` 下被引用 5 次也只算 1 次证据。
4. **负信号优先且需两次独立**：降档要 2 个互相独立的负信号（不同 `request_id` 或人显式 `reject`），单次"没被引用"不降档——没引用可能只是这次没问到。
5. **自动动作日预算**：单日自动写事件 ≤ 当日活跃记忆量的 2%（下限 20 条、上限 500 条）；超了不再执行，转为次日继续，**不转人工**（转人工等于把系统瓶颈变成人的负担）。

### 8.6 人的四个闸口与打扰预算

自动化不是"去掉人"，是"把人放到只有人能决定的地方"。全系统只留 **4 个闸口**：

| 闸口 | 触发条件 | 交互成本 |
|---|---|---|
| **G1 不可逆** | 删记忆、删正文、改 L0、跨项目合并 | 一卡一签，必须逐条（不受档位影响） |
| **G2 冲突裁决** | 两条互斥且都被召回命中；系统已同时降权至 0.5× | 二选一或"都留"，一次点击 |
| **G3 策略越界** | 单次影响超预算上限；或自动化档位要升档 | 确认框，带影响面预览 |
| **G4 熔断复盘** | 自动批次被回滚、回滚率超线、召回质量骤降 | 审阅一份批次报告（唯一允许**主动**打扰的自动场景） |

**打扰预算（硬指标，可验收）：**

- 默认档：**每天 ≤1 次打断、每周 ≤5 次**；非打断事项一律进"待办收件箱"，不弹窗、不进对话。
- 超出预算：自动降一档（标准 → 保守），并记一条事件；**降档不询问用户**，因为询问本身就是打扰。
- 单个闸口的交互上限：**1 次点击、10 秒内可完成**；超时未处理则保持现状（不自动选边），次日再入队。
- G1/G2 的"排队"不清空、不静默过期，宁可堆着也不替用户做决定。

### 8.7 自动化档位与熔断

三档预设，默认**标准**，换档是设置页的一次性动作：

| 参数 | 保守 | **标准（默认）** | 激进 |
|---|---|---|---|
| 自动净化（归档/隔离/合并） | 仅归档 | 归档 + 合并 + 隔离 | 全部，含跨状态合并 |
| 自动生长 | 关（只提议） | 开，门槛 1 条独立证据 | 开，允许同轮多写入 |
| 权重自动调整 | ±0.1 | ±0.2 | ±0.3（仍需两次独立负信号才降档） |
| 单批上限 | 20 条 | 50 条 | 200 条 |
| 打扰上限 | 每日 1 次 | 每日 1 次 | 每日 1 次（不因激进放宽） |

**熔断条件（任一命中即触发）：**

1. 近 7 天自动批次回滚率 >10%；
2. 召回命中率连续 3 天相对基线下降 >15%；
3. 冲突条目数单日突增 >2 倍；
4. 单批影响超过当前档位上限。

**熔断动作：**立即回滚该批 → 自动降一档 → 生成 G4 复盘卡 → **暂停自动执行 24h**。熔断是唯一允许主动打扰的自动路径，其余一律静默。

### 8.8 现状与差距（不许含糊）

| 能力 | 现状 | 差距 |
|---|---|---|
| 净化候选 + 人工审批 + CAS 执行 | 已有（R9/R10，审批无签名、执行器仅受信内核可调） | 缺"默许执行"定时器与批次回滚 |
| 卡片反馈写不可变事件 | 已有（`feedback`，显式/隐式隔离） | 缺票据 POST 端点（§7） |
| 自动生长 | 部分（`write_memory` 需人/Agent 主动调） | 缺抽取门槛与 7 天降档 |
| 自动生命周期迁移 | 未实现 | 状态机与 batch 机制均为设计提案 |
| 策略档位存储 + 自动调度器 | 无 | 需新增 policy 表与定时器；自动执行器当前仅受信内核可调，不对外开放 |

### 8.9 §8 验收（9 条）

- [ ] 档位=标准连续跑 7 天：打断次数 ≤5，全部打断只来自 G1–G4。
- [ ] 构造 100 次删除请求：任意档位下人工确认次数 = 100，零静默删除。
- [ ] 审计里不存在任何 `implicit=true` 事件被当作不可逆动作的授权依据。
- [ ] 同一记忆同日被引用 10 次：`confidence` 累计变化 ≤ +0.2。
- [ ] 单次"未被引用"不改变任何记忆状态。
- [ ] 一次自动净化批可整批回滚，回滚后状态与批前逐字段一致。
- [ ] 冲突记忆在人工裁决前永不被自动二选一。
- [ ] 熔断触发后：该批自动回滚、档位降一级、自动执行暂停 24h。
- [ ] 所有 A/B/C 级动作在审计里都能定位到触发证据（`request_id` + 条目 id + 策略版本）。

---

## 附录 A · 与现有四档的映射

| RE-1 档 | 现有 mode | 备注 |
|---|---|---|
| T0 | `markdown-compact`（取其 `display.line` 形态） | RE-1 额外要求零 Markdown 语法 |
| T1 | `markdown-full` | 结构对齐，RE-1 禁止二级以下嵌套 |
| T2 | `display.card` / `widget_code` | 与 `bubble-details` 互斥；后者只发给声明 `fold` 的宿主 |
| — | `bubble-details` | **不在 RE-1 三档内**：它是"宿主能折叠"的特例承载，属于 T1 的变体 |

## 附录 B · 术语

- **槽位（slot）**：宿主允许外部内容出现的位置，S1–S4。
- **承载（carrier）**：同一份内容的不同物理形态，文本 / Markdown / HTML / 组件 / 面板。
- **自证（self-declared capability）**：客户端主动声明自己会渲染什么，服务端据此判档，不做猜测。
- **逐字一致**：剥掉样式后数字与编号完全相同，可用哈希断言，不接受"视觉相近"。
