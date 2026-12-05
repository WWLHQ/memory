# 检索召回方案 · gpahal/bge-m3-onnx-int8（2026-12-03 · 优化版）

> **状态**：**已实施（2026-12-04）**。分期 A–E 与装配 T1–T6 全部落地并随安装包交付；仅 T7「召回质量对比」待真实运行数据后结算（§八 末表、§九）。实施校正见 §六 末注，构建/运维口径与 T7 方法见 §十。
> **模型锁定**：`gpahal/bge-m3-onnx-int8`（用户 2026-12-03 指定）。
> **拍板（2026-12-03 本会话）**：路径 B / 接受 ~660MB 包 / 衰减 B1 / top-K 放宽到 14 / MMR 默认关。
> **现查依据**：`hf-mirror` 模型文件树；本机进程·端口；`src/core/memagent/` 源码（`agent.ts` / `vector.ts` / `lifecycleProposal.ts` / `feedbackSignal.ts` / `evolution/loop.ts` / `dedup.ts` / `recallSupersede.ts` / `paramsSnapshot.ts` / `forgetting.ts` / `evidenceThin.ts` / `recallInsight.ts`）；`specs/检索召回链路改造-设计方案-2026-12-02.md`；`specs/reports/p1-6-7-8-reevaluation-2026-11-23.md`。
> **口径**：北京时间（UTC+08:00）。

---

## 一、拍板结论（本轮锁死，不再列待选项）

| 项 | 拍板值 | 落地含义 |
|---|---|---|
| 路径 | **B**：纯本地双向量 | 不引 Qdrant；存储仍在 `memories.db.json`，复用现有备份/恢复/审计 |
| 模型随包 | **接受** 124MB → ~660MB | 随包分发、`asarUnpack`、**禁运行时镜像下载**；SHA 校验只用于安装完整性 |
| 衰减口径 | **B1**：复用 `freshnessOf` 分类半衰期 | **不新增**全局 30 天衰减，从根上消除双重惩罚 |
| top-K | **放宽到 14** | 仅放宽候选池上限；最终注入仍受 `BUDGET.hard=3000t` 与 critical 层下限守卫 |
| MMR | **默认关** | 仅作 `critical` 模式候选层实验；A/B 不回退才考虑开默认 |

---

## 二、核心设计原则：旁路增强 + 降维注入

上一版（2026-12-03 首稿）要求「写入侧 6+ 处 `embedSync` 异步化 + 重建全部行上向量」，会直接改动**净化生长**与**召回反馈**共用的相似度口径。本版改为两条隔离手段，使三大系统**零改动**：

1. **旁路（旁路向量，不替换主向量）**
   `Memory.embedding`（hash 64 维）保留为权威相似度字段，`dedup.ts` / `feedbackSignal.ts` / `recallSupersede.ts` 继续读它。bge-m3 的 dense 1024 + sparse 存入**新增可选旁字段** `embedding_dense?` / `embedding_sparse?`，由 lazy provider 生成 + `WeakMap` 缓存；**写入侧 6 处 `embedSync` 一行不改**。

2. **降维注入（融合结果落回 `relevance` 标量）**
   hybrid 融合不新增排序通道，只替换 `agent.ts:279` 的 `relevance` 入参，继续喂给现有 `scoreMemory(m, relevance, now, recallWeights)`。因此 `f`/`imp`/`conf`/`boost` 四分量、pinned +0.15、时间窗 bonus、五模式分流、影子探测、3000t 熔断**全部照旧**。

> 一句话：**只换「相关性怎么算」，不动「分数怎么合成、审计怎么记、生命周期怎么流转」。**

| 维度 | 上一版首稿 | 本版优化 |
|---|---|---|
| 写入侧 | 6+ 处 `embedSync` 异步化 | **零改动**，hash 主向量保留 |
| 相似度口径 | 全库换 1024 维，旧行失分 | 旁字段隔离，旧行/历史行照旧 |
| 净化生长 | 需改 `vectorOf` 与冲突配对阈值 | **零改动**，`vectorOf` 仍读主向量 |
| 召回反馈 | 需重建 per-hit 评估口径 | **零改动**，分量仍由 `scoreMemory` 产出 |
| 改动面 | 架构级 | 新增 2 文件 + `agent.ts` 插入 1 分支 + 2 处校验 |

---

## 三、三系统对接契约（本版重点：逐系统证明不改）

### 3.1 记忆生命周期 — 零改动

- **现查锚点** `lifecycleProposal.ts:5-26,44-82,115-160`：`LIFECYCLE_POLICY_VERSION='lifecycle-v1'`；九态 `observed/candidate/planned/approved/applied/verified/held/blocked/rolled_back`；五动作 `trust_adjustment/quarantine/refresh/supersede/revoke`；`proposalHash()` 只覆盖「提案内容 + 目标版本 + 动作 + 补丁」，不含 stage/approval；`buildLifecycleProposals()` 从 `projectFeedbackEvents(audits)` 的 **explicit reject** 且 ≥2 次不同 recall 生成；`applyLifecycleProposal()` 走 CAS + 幂等回放 + `locked/pinned` blocked，落 `memory_op`/`lifecycle_op` 审计。
- **依赖输入**：`memory_op` 审计中的 explicit reject（mem_id + version + content_hash），**与召回排序、向量维度完全无关**。
- **本方案保证**：不碰 `proposalHash` 载荷、不碰 `Memory.version/content/locked/pinned/decay_class` 写入路径、不碰 `lifecycle_op` 审计形状。
- **唯一增量（观察项，非改码）**：MMR/双向量若改变命中集合，会影响"哪些 mem_id 被用户 reject"的样本分布。故 MMR 默认关，A/B 期间监控生命周期提案数量，不调阈值。

### 3.2 净化与生长 — 零改动

- **现查锚点**
  - `feedbackSignal.ts:14-17,27-49,64-85,101-134`：`FeedbackPolicy.enabled=false` 默认；只降不升 `hot→warm→cold`、不推 `dormant`；`vectorOf(m)` **行上 `embedding` 优先，缺向量才 `embedSync(…,64)` 现算**；`CONFLICT_PAIR_MIN_SIM=0.75` 与 `forgetting.ts:MERGE_SIM_THRESHOLD` 同值；冲突配对只认同项目/live/非自身/无 `conflict_id`。
  - `evolution/loop.ts:2-5,110-140`：`off` 连审计都不产；`suggest`（默认）只落建议审计、**绝不写 growth:v1**；`auto` 达标 + 护栏才写，采纳前存历史 + 写回诊计划；五态 `adopted/rejected/insufficient/guarded/rolled_back`。
  - `agent.ts:288-292`：`buildMemsDetail(scored, now, min(topK, sampleTopN))` 把 `[mem_id, relevance, f, imp, conf, boost]` 落 recall 审计，**供 M2 离线 NDCG 重算，禁止重跑向量检索**。
- **依赖输入**：`vectorOf` 读主向量（hash 64）；进化轮读 recall 审计里的**既有分量字段名**。
- **本方案保证**：旁字段不写回 `embedding` → `vectorOf` 与 0.75 阈值口径不变；融合结果经 `scoreMemory` 产出 → `[f,imp,conf,boost]` 字段名与语义不变 → 进化轮评估与回诊计划不变；`sample_top_n` 截断逻辑不变。
- **唯一增量（新增可选字段，向后兼容）**：recall 审计 `detail` 可新增 `hybrid:{rrf,sparse_hits,dense_hits,mmr_applied}`，**既有字段一个不删**；旧审计无该字段时评估侧如实跳过。

### 3.3 召回反馈 — 零改动（仅新增可选诊断字段）

- **现查锚点**：`evidenceThin.ts` 的 `resolveEvidenceThin(detail)`；`recallInsight.ts` 回显/省量核算；`memories.ts:900/963/975/994/1028/1057/1069` 的 `memory_op`（confirm/reject/disputed + 评分）；`feedbackSignal.ts:153-186` 的 `summarizeFeedbackSignals` 统计 `evidence_thin`/`reject_ratio`。
- **依赖输入**：recall 审计 `detail`（evidence_thin 字段）、`memory_op` 审计（op/mem_id）、`display` 回显快照。
- **本方案保证**：不改任何审计 action 名、不改 `validateAuditRecord` 形状、不改回显口径与省量算法。
- **唯一增量**：recall `detail.hybrid` 诊断字段（见 3.2），供后续分析"双向量是否真提升"；不参与回显数字。

### 3.4 为什么"不写回主向量"是硬约束

若把 dense 1024 写回 `embedding`：`feedbackSignal.vectorOf` 会立刻改走 1024 维，与历史行 hash 64 维度不符 → `cosine` 返 0 → 冲突配对 0.75 永远不命中 → 净化的冲突裁决链静默失效；`recallSupersede` 影子探测（sim≥0.85）同样失效。旁字段隔离是保住三系统的唯一低成本做法。

---

## 四、现查事实（写方案的硬依据）

### 4.1 模型（hf-mirror 实测）

- 仓库真实可达；文件：`model_quantized.onnx`、`tokenizer.json`、`sentencepiece.bpe.model`、`config.json`、`ort_config.json`、`special_tokens_map.json`、`tokenizer_config.json`、`export_onnx_int8.py`、`requirements.txt`、`README.md`。
- 一次前向同时输出 **dense 1024 + sparse lexical + ColBERT 多向量**（`hidden_size=1024` 已核）。
- 体积：`model_quantized.onnx` ≈ 544MB、`tokenizer.json` ≈ 16MB、`sentencepiece.bpe.model` ≈ 4.8MB；SHA 取 LFS oid，不硬编码。
- 缺口：**无 JS tokenizer**；`onnxruntime-node` 仅间接依赖，`tokenizers`/`fastembed`/`transformers` 均未安装。现有 `onnxEmbedding.ts` 只解析 `last_hidden_state` 单路，承载 sparse 必须扩展输出解析。
- 降级 sparse：tokenizer 未就位时，用 `dedup.ts:59-101` 的 `keywordSet`/`entitySet` 现算词法稀疏向量（零依赖、可测），dense 仍走模型。

### 4.2 本机运行态

- Qdrant：进程 0、`6333/6334` 无监听、无 Docker、无原生二进制 → 路径 A 不采纳。
- 桌面端现正常：进程 4、`8200–8204` LISTENING。

### 4.3 原程序锚点

| 锚点 | 事实 |
|---|---|
| `vector.ts:9` | `DEFAULT_VECTOR_DIM=64`，`embedSync` = hash 词袋 + cosine |
| `vector.ts:90` | `createEmbeddingProvider()` 已存在（阶段1），默认 hash |
| `onnxEmbedding.ts` / `modelFetch.ts` | 阶段2a 骨架已落（懒加载、可注入 session/tokenizer、localPath→cache→镜像、SHA、失败降级 hash），**未装配、未接线** |
| `agent.ts:119,198` | `topK` 硬校验 `1 ≤ topK ≤ 10` → 改 14 需同时改两处 |
| `agent.ts:262-285` | 主召回 = `hardFilter` → `fuseRelevance(cos, tokenCoverage)` → `scoreMemory` → sort → `slice(topK)` |
| `forgetting.ts:34-39,48,97` | `freshnessOf=0.5^(age/分类半衰期)`；`scoreMemory` 已含 `f` |
| `embedSync` 写入点 | `agent.ts:947`、`conflict.ts:207`、`dedup.ts:120`、`feedbackSignal.ts:48`、`fieldBackfill.ts:234`、`forgetting.ts:334,407`、`memories.ts` → **本方案全部不改** |
| `legacyLayers.ts:84` | 历史行 embedding 保持不动，维度不符 `cosine` 返 0 的既有行为保留 |

### 4.4 零出网红线

`p1-6-7-8-reevaluation-2026-11-23.md`：**模型随包分发则不破；首次下载即破——硬红线，只能随包**。据此：`modelFetch.ts` 运行时禁镜像分支，只留 `localPath` + SHA 校验；模型放 `resources/app.asar.unpacked/models/bge-m3-int8/`。

---

## 五、五步落地设计（按拍板值）

### 第一步：嵌入层 — 一次编码，两路输出（旁路）

- 扩展 `EmbeddingProvider`：新增 `embedHybrid(texts): Promise<HybridEmbedding[]>`，`HybridEmbedding={dense:number[],sparse:{indices:number[],values:number[]}}`。
- 实现 `BgeM3Int8Provider`：`onnxEmbedding.ts` 扩展输出解析（dense `last_hidden_state` + sparse lexical head），mean pooling + L2 归一化；tokenizer 用 `tokenizer.json` + `sentencepiece.bpe.model`；tokenizer 缺位时走 `dedup.ts` 词法降级 sparse。
- **lazy + WeakMap 缓存**：仅在召回 `hardFilter` 后对候选按需生成，键 = `(storage, mem_id, content_hash)`；不写回 `embedding`。冷启动首扫慢，由 `collectDaemon` 空闲预热缓解。
- 默认仍 `HashEmbeddingProvider`；配置开关 `hybrid.enabled=false`（进 `growth:v1`/`paramsSnapshot` 热更）。
- 随包分发 544MB；`modelFetch.ts` 禁运行时下载。

### 第二步：存储层 — 本地旁字段（不改主字段）

- `Memory` 增可选 `embedding_dense?: number[]` / `embedding_sparse?: {indices,values}`，向后兼容旧库；**写入侧不填**，由 lazy provider 在召回路径产出并缓存。
- dense 1024 常驻内存约 4MB/千条，8.4k ≈ 34MB，可接受。
- 若冷启动延迟不可接受：阶段 E 用既有 `fieldBackfill.ts` 回填入口**扩展**写旁字段（只改这一处，不动 6 处写入点）。

### 第三步：召回层 — RRF 融合，降维注入 `relevance`

`dense` 与 `sparse` 各取 Top 24 → 纯函数 RRF：

```
RRF(d) = Σ_{r∈{dense,sparse}} 1/(k + rank_r(d)),  k=60
```

- 新 `hybridRank.ts`（纯函数、可注入、可单测）；不依赖 Qdrant。
- 在 `agent.ts` 打分段插入**唯一分支**：`hybrid.enabled && 非 scope=session` 时，把 `relevance` 由 `fuseRelevance(cos, coverage)` 换成 `norm(RRF)`，其余 `scoreMemory` / `hardFilter` / 时间窗 / 影子探测 / 熔断**逐字不动**。
- `topK` 两处校验 `10 → 14`；放宽后靠 3000t 熔断控注入量，不改预算口径。

### 第四步：时间衰减 — B1（零额外代码）

- **不新增衰减函数**。RRF 结果进 `scoreMemory` 后，`freshnessOf` 的分类半衰期（fact365 / preference180 / decision30 / pitfall14 / insight30 / context2）自然生效。
- 因此不需要「RRF 后再乘 0.5^(age/30)」，从根上消除双重惩罚。
- 若未来要调半衰期，走既有 `paramsSnapshot.ts` 的 `forget_speed` 折算，不写死新常量。

### 第五步：MMR — 默认关，仅 critical 实验层

```
MMR(d) = λ·norm(RRF(d)) − (1−λ)·max_{s∈Selected} sim(d,s),  λ=0.7
```

- `sim` 用 dense cosine；纯函数放在 `hybridRank.ts`，开关 `mmr.enabled=false`。
- 仅 `critical` 模式且显式开启才运行；A/B 验证 top1 覆盖与 evidence_thin 不回退后才考虑默认。
- 选满 14 条后仍过 3000t 硬熔断与 critical 层下限守卫，MMR 不得挤掉关键层。

---

## 六、最小改动清单（逐文件）

| 文件 | 动作 | 理由 |
|---|---|---|
| `src/core/memagent/types.ts` | **扩**：`HybridEmbedding`/`SparseVector`/`HybridRankConfig`；`Memory` 加 2 可选旁字段 | 纯类型，默认行为不变 |
| `src/core/memagent/hybridRank.ts` | **新增**：RRF k=60 / MMR λ=0.7 / 归一化，纯函数 | 可注入可测，无副作用 |
| `src/core/memagent/onnxEmbedding.ts` | **扩**：`embedHybrid` + sparse 输出解析 + lazy cache | 阶段2a 骨架上扩展 |
| `src/core/memagent/modelFetch.ts` | **改**：禁运行时镜像下载，只留 localPath + SHA | 守零出网红线 |
| `src/core/memagent/agent.ts` | **改**：打分段插入 1 个 hybrid 分支；`topK` 校验 10→14（两处）；审计 `detail` 增 `hybrid` 字段 | 唯一召回链路改动点 |
| `src/shared/growthConfig.ts` / `paramsSnapshot.ts` | **扩**：`hybrid.enabled`/`mmr.enabled`/`rrf_k`/`λ` 热更，默认关 | 复用既有热更通道 |
| `tools/package-builder.cjs`（或 electron-builder 配置） | **改**：模型随包 `asarUnpack` | 交付 660MB 包 |
| `lifecycleProposal.ts` / `feedbackSignal.ts` / `evolution/loop.ts` / `dedup.ts` / `evidenceThin.ts` / `recallInsight.ts` / `forgetting.ts` / `memories.ts` | **不改** | 三系统零改动契约（§三） |
| 6 处 `embedSync` 写入点 | **不改** | 主向量口径不变 |

> **实施校正（2026-12-04，以最终落地的代码为准）**：
> - 模型随包不走 `tools/package-builder.cjs` 新增逻辑：`tools/build-electron.cjs` 把 `native-runtime/` 生产子树复制进 `dist-electron/node_modules`（与 pglite 同机制），`electron-builder.config.cjs` 用 `extraResources` 携带 `models/bge-m3-int8`；`npm run package` 前置 `tools/ensure-native-runtime.cjs`（子树缺位补装 + 模型 SHA 门禁）。
> - 原生依赖进 `package.json` dependencies：`tokenizers@0.23.2`、`onnxruntime-node@1.31.1`。
> - 开关真源落在 `paramsSnapshot.ts` + 参数页五文件（`types/defaults/coreParams/logic/NormalConfigCard`），未改 `growth:v1`；`hybrid_enabled` 缺省 **true**（用户 2026-12-04 拍板），`hybrid_mmr` 缺省 false。
> - 模型仓库改为 `MahradHosseini/bge-m3-onnx-int8`（原 `gpahal` 仓库已 404）；`model_quantized.onnx` 570,117,086B / `tokenizer.json` 17,082,799B，SHA256 与 HF LFS oid 双匹配。
> - tokenizer 不是 `sentencepiece.bpe.model`：走 `tokenizer.json` + `tokenizers@0.23`（异步 encode 契约、输出为 getter）；缺位时 sparse 走 `dedup.ts` 词法降级。

---

## 七、冲突消解

| 冲突 | 处置 |
|---|---|
| `topK≤10` vs top14 | 改 `agent.ts:119,198` 两处 + 全量回归，单独原子动作 |
| 双重时间衰减 | B1：不新增衰减，复用 `freshnessOf`（§五第四步） |
| 写入侧异步化 | 取消：旁字段 lazy 生成，6 处 `embedSync` 一行不改 |
| 维度 64→1024 | 主向量不换；旧行/历史行照旧，`cosine` 维度不符返 0 行为保留 |
| 544MB 随包 | 124MB → ~660MB；`asarUnpack` + SHA 完整性校验 |
| 无 JS tokenizer | 独立原子任务；缺位时 `dedup.ts` 词法 sparse 降级，失败永久降级 hash |
| 三系统契约 | §三逐条钉住；融合只替换 `relevance`，审计既有字段一个不删 |

---

## 八、分期实施（每期单独确认；未说动手不动）

| 期 | 内容 | 前提 | 验收 |
|---|---|---|---|
| A | 纯算法层：`types` + `hybridRank.ts`（RRF k=60、MMR λ=0.7），默认关、未接线 | 用户拍板 | 三道闸门；既有行为逐字不变 |
| B | `BgeM3Int8Provider` + lazy cache + tokenizer/词法降级 + 随包 | A | 定向用例；不改默认装配 |
| C | `agent.ts` 插入 hybrid 分支（降维注入）+ topK 14 + 审计 `hybrid` 字段 | B | Recall@5/top1 不回退；三系统审计形状不变；预算熔断不破 |
| D | MMR 实验层（默认关，仅 critical） | C | A/B 不回退才考虑开默认 |
| E（可选） | `fieldBackfill.ts` 扩展写旁字段，冷启动加速 | C 且延迟不可接受 | 只改这一处回填入口，不动写入侧 |

每期按 `AGENTS.md §0` 过 **A·影响面回归 / B·效果验证 / C·代码级变异**；有源码改动走交付闭环（关端→打包→验产物→启端→核运行态）；提交前人工确认。

**实施状态（2026-12-04，提交以 `git log` 为准）**：

| 项 | 状态 | 提交 / 证据 |
|---|---|---|
| A 纯算法层（RRF/MMR 纯函数） | ✅ 完成 | 文件首入库 `9f1df57`；MMR 落地 `849f5fc` |
| B Provider + lazy + 随包 | ✅ 完成 | `6af7a0b`（冷启动/异步契约）、`0e2bea0`（原生包随包） |
| C agent 接入 + topK 14 + 审计 hybrid | ✅ 完成 | `0e1de56`；粗排限库 `32a67e4`；诊断收口 `902710e` |
| D MMR 实验层（默认关） | ✅ 完成 | `849f5fc` |
| E 旁字段回填（`hybridBackfill`） | ✅ 完成 | `849f5fc` |
| T1–T6 装配·开关·交付（本方案落地补充项） | ✅ 完成 | `26d1e72`（装配+参数热改）、`0e2bea0`（原生包随包；含 pglite 复制顺序修复与三包终检） |
| T7 召回质量对比 | ⏳ 待真实数据 | 方法见 §十 末条 |

---

## 九、验收口径

- **A**：既有 recall 测试全绿；默认配置结果与改造前逐条一致；静态门禁 + 索引一致。
- **B**：RRF 分数 = `Σ1/(60+rank)`；MMR 多样性项生效；`f` 只来自 `freshnessOf`、无二次衰减；维度不符返 0 非 NaN。
- **C**：把 RRF k 改错 / `mmr.enabled` 改反 / λ 改 1 → 指定测试必须红灯；还原后绿灯、零残留。
- **三系统专项**：生命周期提案形状与 `proposalHash` 不变；`feedbackSignal.vectorOf` 仍返回 hash 64；进化轮 `growth_op` 五态与回诊计划字段不变；recall 审计既有 detail 字段逐字不变。

> 本轮为纯方案文档，无代码变异对象，三道闸门不适用；实施各期按原子动作逐条过闸。

---

## 十、构建 / 运维口径（2026-12-04 实施补齐）

- **模型与原生包是构建机资产，不进 git**：`models/bge-m3-int8/`（6 文件，约 613MB）与 `native-runtime/` 均已 `.gitignore`。`npm run package` 前置 `tools/ensure-native-runtime.cjs`：子树缺位时用 npm 补装生产依赖，并校验模型文件存在与 SHA256。
- **换机型打包前必须手动备模型**：`ensure-native-runtime.cjs` **只校验、不下载**（零出网红线）。新机步骤：从 HF `MahradHosseini/bge-m3-onnx-int8` 取 `model_quantized.onnx`（570,117,086B，SHA256 `17dbde8d…`）、`tokenizer.json`（17,082,799B，SHA256 `249df077…`）、`config.json`、`ort_config.json`、`special_tokens_map.json`、`tokenizer_config.json` 放入 `models/bge-m3-int8/`，再打包。
- **交付验证清单必须覆盖全部 external 外置包**：`@electric-sql/pglite`、`tokenizers`、`onnxruntime-node`。2026-12-04 曾因 `copyNativeRuntime()` 整目录 `rmSync` 执行在 `copyPglite()` 之后，pglite 被抹掉，启动报 `Cannot find module '@electric-sql/pglite'`；修复 = `copyPglite()` 后置 + `build-electron.cjs` 内置三包终检（缺任一即构建失败）。
- **打包后运行态核对**：`<APPDATA>/MultiAgent Memory/main.log` 出现 `bootstrap:done` 与 `bootstrap:hybrid {assembled:true, modelDir:…}`；8202/8204 监听；参数页「语义召回」默认开、「语义重排（实验）」默认关；重启后 L0 写密钥回到 `write_unlocked:false` 需重新解锁（预期安全行为）。
- **T7 质量对比方法（待真实数据）**：`node tools/recall-stats.mjs --since <ISO>` 看未命中率 / 证据不足率 / 平均命中 / 延迟 p50·p95；审计 `detail.hybrid` 的 `dense_hits` / `sparse_hits` / `rrf` / `mmr_applied` 判 hybrid 是否真生效；按开关关、开两段区间对比 Recall@5 与 top1 覆盖，不回退才把 `hybrid_mmr` 列入默认开候选。

---

## 十一、卡顿修复（2026-12-05）：CPU 尖峰 + 主进程阻塞

**现查证据（同一台 20 逻辑核机器，修复前 / 修复后）**

| 指标 | 修复前 | 修复后 |
|---|---|---|
| 召回期间 `/api/health` 延迟 | 8.5s → 两次 >10s 超时 | 1–2ms（仅首帧 0.9s） |
| 单次召回耗时（含冷启动） | 35.0s | 18.3s / 热态 11.9–14.1s |
| 主进程 CPU 峰值 | 380–407%（10 线程） | 386–455%（4 线程，总 CPU 时间 -66%） |
| 送入模型的候选 | 64 条 × 512 token | 24 条 × 实际长度（≤384） |

**四处改动**

1. `onnxEmbedding.ts`：`padMatrix` 改为按批内最长序列定宽（`padWidth`），上限仍 `maxLength`。原先 query 只有十几 token 也按 512 铺满，整批多算约 40 倍。
2. `hybridRank.ts`：`DEFAULT_HYBRID_COARSE_TOP_K` 64 → 24；未入模型者沿用粗排保底相关度（不归 0，排序语义不变）。
3. `hybridAssembly.ts` + `embedWorkerHost.ts` + `embedWorkerMain.ts`：tokenizer + ORT 推理整体搬进 `worker_threads`（产物 `dist-electron/embed-worker.cjs`，随 `dist-electron/**` 一起 asarUnpack）。主进程事件循环不再被 ONNX 拖死 —— 这是 health 从 >10s 回到 1ms 的唯一原因。`workerPath` 缺省或文件不存在时回退进程内推理。
4. `hybridProvider.ts`：缓存超上限改为按插入序淘汰最旧 10%（原为整表清空），`cacheLimit` 2000 → 10000。整表清空会让下一次召回把候选全部重新编码，与「命中即快」的设计意图相反。

**判据（防复发）**

- 判「召回是否阻塞主进程」只看并发探针：召回进行中 `curl http://127.0.0.1:8201/api/health` 必须保持毫秒级；>3s 即为主进程被占。
- `detail.stage_ms.hybrid` 是耗时唯一真源（其它 stage 均为个位数 ms）；调参前后都以此对比。
- worker 失败必须显式抛错（`embedWorkerHost.test.ts` 锁住超时/崩溃/错误回包三条），上层据此降级 hash，绝不返回空向量冒充成功。

---

## 十二、召回耗时二次优化（2026-12-05 下午）：从「12–14s」到「冷 4.1s / 热 0.48s」

**现查基线（同一台 20 逻辑核机器，审计 `detail.stage_ms` 为唯一真源）**

| 时点 | 召回 latency | hybrid 段 | 送模型条数 |
|---|---|---|---|
| 13:54–14:00 | 92.9s / 128.2s / 99.7s / 34.1s | 92.3s / 127.6s / 98.9s / 33.6s | 64 |
| 14:07–14:14 | 19.5s → 11.3–17.8s | 19.0s → 10.8–17.3s | 24 |
| 14:24（三条重叠，排队放大） | 36.4 / 47.4 / 46.0s | 35.7 / 46.8 / 45.4s | 24 |

**根因（实测拆解，不是猜）**：`stage_ms` 里除 `hybrid` 外全部个位数 ms（`list` 450–600ms），
耗时 100% 在 hybrid 段；hybrid 段里 100% 在 `embedHybrid`。用真模型直测 1/8/24 条：
`2687ms / 3758ms / 7024ms` —— **单条正文 ~300–470ms**，bge-m3（568M 参数）在 CPU 上就是这个量级。
所以「调超时 / 调线程」都只能改观感，**唯一结构性出路是少编码 + 复用已有向量**。

**四处改动**

1. `electron/denseVectorStore.ts`（新增）：dense 向量按「正文 sha256」落盘到
   `data/dense-vectors.sqlite.db`（派生数据，可删；上限 12000 条 ≈ 48MB，超出淘汰最旧 10%）。
   任何 sqlite 异常都返回 null → 继续走模型，缓存故障绝不影响召回可用性。
2. `core/memagent/hybridProvider.ts`：`embedHybrid` 三级命中 —— 进程内 → 落盘 → 才推理；
   新增 `onStats`（`total/encoded/memoryHits/persistHits`）落 `hybrid:embed-stats` 动作日志，
   让「这次召回到底编码了几条」可观测。
3. `core/memagent/onnxEmbedding.ts`：
   - **长度分桶**：按 token 数升序分批（输出按原下标回填）。真实候选长度极不均（10–384 token），
     原序分块让短句陪长文 pad 到上限；分桶实测 7788ms → 5396ms（-31%）。
   - **arena 反转**：`enableCpuMemArena/enableMemPattern` 由 false 改 true。当初关它是 batch=65×512
     的保守选择；现在 16 条 × 256 × batch 8，实测 RSS +115MB、推理再 -28%（5396 → 3929ms）。
   - 线程 `min(8, 核/2)`（worker 隔离后线程数只影响墙钟时间，不影响 UI）。
4. `electron/hybridAssembly.ts` + `main.ts`：`maxLength` 384→256（3929 → 2834ms）；
   装配 `vectorCachePath`；启动 15s 后 `warm()` 预热（模型加载 1.1–2.4s 挪出首次召回）。

**实测结果（打包后 PID 2164，`hybrid:embed-stats` 逐条对账）**

| 场景 | 召回 latency | 编码条数 | 说明 |
|---|---|---|---|
| 冷查询 #1 | 5.81s | 17 | 含首个 worker 批次 |
| 同 query 复问 | **0.48s**（审计）/ 1.04s（tool_ms） | 0 | 全命中，hybrid 段 19ms |
| 新 query | 5.12s / 4.75s / 4.13s | 17 / 15 / 15 | 稳定 ~300ms/条 |
| 冷查询期间 `/api/health` | **1ms**（仅首帧 0.72s） | — | 主进程零阻塞，界面不卡 |

落盘缓存 5 次召回后 62 条；同一 query 第二次起 hybrid 段只剩 19ms。

**判据（防复发）**

- 判「召回慢」先看 `stage_ms.hybrid` 与 `hybrid:embed-stats.encoded`：`encoded=0` 仍慢 = 问题不在模型。
- 冷查询 ≈ `encoded × 300ms`（8 线程 / 256 上限）；要再降只能减候选数或换小模型，别再动超时。
- arena 观察口径：RSS 只涨不落时先降 `maxBatch`/`maxLength`，最后才考虑关 arena。

---

## 十三、A 方案（2026-12-05 傍晚）：粗排换成全库 bge-m3 余弦 + 常驻索引保活

**为什么要动粗排（P3 实测结论，不是推测）**

预热铺满后 hybrid 段已降到 19–54ms，服务端总耗时 556–669ms 的大头变成 `list` 526–581ms：
`storage.listMemories({})` 每次召回全量构造 8400+ 条 Memory（含 1024 维 hash embedding，JSON 48MB）。
轻量读口（多路径 `json_extract` 只取评分字段）实测只降到 196ms —— 瓶颈是 48MB doc 的读取与解析本身，
不是 embedding 字段单独，**达不到 10ms 量级，必须进程内常驻**。

常驻后有一个绕不开的口径分叉：省掉 `Memory.embedding` 就没法再算 hash 余弦粗排
（`baseRel = cosine(qvec_hash, m.embedding)`），而 `qvec` 是 64 维 hash 向量。两条路：

| 路 | 做法 | 代价 |
|---|---|---|
| B | 再常驻一份 8405×1024 f32（24MB），保持 hash 余弦口径 | 两份矩阵 48MB，口径不变但质量不涨 |
| **A（本轮）** | 粗排改用「query 的 bge-m3 向量 vs 全库已编码向量」的全库余弦 | 粗排口径变化（质量方向为正），需 A/B 观测 |

选 A：常驻矩阵本来就是 bge-m3 向量，用它对 query 做一次全库点积（6014×1024 ≈ 6.2M 乘加，纯浮点），
比再维护一份 hash 矩阵更省内存，且把「词面相似」换成「语义相似」——这是这次改造唯一的质量收益来源。

### 13.1 口径决策：语义分**不**融合覆盖率

原口径 `relevance = cos^0.4 × coverage^0.6`（`RELEVANCE_FUSION_LAMBDA=0.6`）是批次60 为修
「长文被 hash 余弦稀释」打的补丁。搬到语义口径会立刻反噬：**覆盖率 0 时几何融合直接把分数乘成 0**，
「同义改写、零共有词」的高语义条目全部归零（本轮单测就是这个场景先红的）。

因此定两条：

1. 语义口径 `baseRel = max(0, denseCos)`，**不融合覆盖率**（覆盖率是 hash 口径的补丁，不是语义口径的）。
2. 硬标识符（错误码 / 配置键 / 单位）不靠覆盖率去惩罚语义候选，改由**词法补选**担保：
   粗排候选 = 语义 top-K **∪** 覆盖率 > 0 的前 `topK/2` 条（去重，总数 ≤ 1.5×topK）。
   这些条目进 RRF 后由 sparse（词法）路拿名次，不会因为「语义不够像」被整条丢掉。

### 13.2 三条降级纪律（缺一条就会静默错）

| 场景 | 必须的行为 | 落点 |
|---|---|---|
| provider 已降级（`denseEnabled=false`） | **不扫描**——hash 向量与 bge-m3 矩阵不同量纲，混算等于伪造相似度 | `agent.ts` 入口 gate |
| 扫描返回空 Map（索引未 reload / 重建中） | **整段回退** hash 余弦旧口径，绝不把空结果当「都不相关」 | `agent.ts` `scanned.size > 0` |
| 单条缺失（新写入还没编码） | 该条回退 hash 余弦，**不归 0**；`dense_covered` 如实少计 | `agent.ts` 逐条 `d !== undefined` |

审计新增两个字段（`detail.hybrid`）：`rel_basis`（`dense-bge-m3` / `hash-cosine`）与 `dense_covered`。
**没有 `rel_basis` 的旧审计 = 12-05 之前 hash 口径**，离线评估必须按它分组，不能跨口径直接算 NDCG 增量。

### 13.3 索引保活（否则矩阵永远是空的）

索引是派生数据，但它需要「记忆 → 正文 hash」的映射（`dense_mem` 表）才能把向量按 mem_id 装进矩阵。
P2 预热只写了 `dense_vectors`（正文 → 向量），**没有写映射**，所以现网 6014 行向量一个都进不了矩阵。
三条保活路径：

1. **预热补建映射**：`runDenseWarmup` 每条正文回调 `onIndex`（在正文去重**之前**执行——同一正文挂多条记忆，
   去重只省编码不省映射；缓存命中的行同样回调，这是现网 6014 行历史缺口的唯一补法）。
2. **账本变更即通知**：`SqliteStorage.attachDenseIndex({ensure,drop})`，`putMemory` / `compareAndSwapMemory`
   成功后 `ensure`、`deleteMemory` 后 `drop`。挂在存储层而不是逐个写入路径插桩——账本落盘只有这一处收口。
   钩子抛错吞掉：索引是派生数据，不能反过来阻断写入。
3. **reload 时机**：启动后 20s（不抢 bootstrap，早于 30s 预热）、预热完成/失败后各一次。
   重建失败保留旧矩阵（`reload` 内部 try/catch + 原子替换），召回不因刷新失败而不可用。

### 13.4 判据（防复发）

- 判「语义粗排是否真生效」只看审计 `hybrid.rel_basis`：`dense-bge-m3` 且 `dense_covered` 接近候选总数。
  出现 `hash-cosine` → 索引没 reload 或 provider 已降级，先查 `hybrid:dense-index-reload` 的 `size` 与 `hybrid:fallback`。
- 判「索引是否健康」看 `hybrid:dense-index-reload` 的 `size`：应≈可召回条目数（8400 级），恒 0 即映射没建。
- **不要给语义分搬覆盖率融合**：$\cos^{0.4}\times cov^{0.6}$ 在覆盖率 0 时归零，会静默吃掉语义召回的全部收益。
- 语义口径下 `EVIDENCE_THIN_RELEVANCE=0.3`（hash 口径标定）尚未重新标定，属已知遗留（见 13.6）。

### 13.5 实测（2026-12-05 17:1x，打包后 PID 23724，`memories.sqlite.db` 的 `audit` 表为唯一真源）

**索引与预热**

| 项 | 实测 |
|---|---|
| 启动 reload | `size=8406, ms=116~125`（从上一轮预热的 `dense_mem` 装载，不用等预热跑完） |
| 预热（第二轮起） | `scanned=8406 / unique=6017 / encoded=0 / hits=6017 / elapsed=1653~1741ms` |
| 预热（首轮，需编码） | 见 §十二：`encoded=6014 / 1145080ms`（19 分 05 秒） |
| 预热后 reload | `size=8406, ms=119~121` |

**召回（同机、同库 8402 候选）**

| 北京时间 | 粗排口径 | latency | `list` | `dense-scan` | `hybrid` | `rel_basis` | `dense_covered` |
|---|---|---|---|---|---|---|---|
| 16:58:30 | hash 余弦（旧） | 933ms | 456ms | — | 455ms | 无字段 | — |
| 17:13:17 | bge-m3 全库 | 980ms | 442ms | 46ms | 462ms | `dense-bge-m3` | 8402 |
| 17:18:02 | bge-m3 全库 | 971ms | 448ms | 34ms | 462ms | `dense-bge-m3` | 8402 |

三条读数说明：

1. **`dense-scan` 34–46ms**：8402×1024 的四路展开点积，与 P3 预估（10–30ms）同量级，比 48MB JSON 解析便宜一个数量级。
2. **总延迟没降**：`list` 仍是 442–456ms 的大头（本方案没换读口），`hybrid` 462ms 是**每次新 query 必付的 query 编码**（`hybrid:embed-stats` 实测 `total=1, encoded=1`，24 条候选全 `persistHits`）。要再降只有两条路：换轻量读口（`list`）或加 reranker 前先压 query 编码。
3. **相关性区分度不足（本轮最重要的负面结论）**：query「参数页预热进度条空闲预热状态」的 top5 relevance 为
   `0.807 / 0.804 / 0.790 / 0.774 / 0.764`——**跨度只有 0.043**，且 top1 是词面零覆盖、语义上无关的回显卡偏好条目。
   bge-m3 余弦在中文长文之间普遍落在 0.6–0.8 区间，绝对值高但**相对区分度低**，单靠它定序会被 `scoreMemory`
   的其它四分量主导。旧 hash 口径同一批 query 的 rel 跨度是 0.894–1.000（同样不算宽，但那是覆盖率融合后的相对序）。
   → 这不是接线错误（`rel_basis`/`dense_covered` 都对），是**模型分辨率的物理边界**：要真正改善排序必须上
   cross-encoder reranker（P4）或分数校准（见 13.6），本轮不宣称「质量提升」。

### 13.6 遗留与下一步（不在本轮范围内）

1. **`list` 442–456ms**：轻量读口（`json_extract` 取评分字段，P3 实测 196ms）尚未接进召回主路径。
   A 方案的语义粗排已经不需要 `Memory.embedding`，接读口的阻塞点只剩「冷回填与影子探测仍用 hash 余弦」——
   这两处可改为**定向小查询**（只取 cold/archived/dormant 与 merged 行的 embedding，各几百条），保住 0.85 阈值判据不变。
2. **reranker（P4）**：等模型文件到位；当前 top5 跨度 0.043 就是它要解决的问题。
3. **分数校准**：候选方案是把 dense 余弦做「本次候选内 min-max」而非绝对值。**未标定前不动**——
   它会把 `relevance` 从「绝对相关度」改成「相对排名」，影响 `EVIDENCE_THIN_RELEVANCE=0.3` 的语义。
4. **`EVIDENCE_THIN_RELEVANCE=0.3` 未按语义口径重标定**：hybrid 启用时 `relevance` 本就是 norm(RRF)（量级 0.1–1.0）
   或本轮的对齐值，与 hash 口径的 0.3 阈值不是同一把尺；属既有缺陷，需在 T7 A/B 时一并标定。

## 十四、打分口径收口（2026-12-05，批次69）

### 14.1 问题

审计 `mems_detail`（`[mem_id, rel, f, imp, conf, boost]`，只需 `len>=3` 的有效样本）离线重算证明：
现行 `score = rel × (0.35f + 0.30imp + 0.15conf + 0.20boost)` 的**系数扰动大于 rel 信号**。

| 口径池 | n（有效） | rel 极差中位 | 系数极差中位 | 信噪比 = 系数极差/rel 极差 | rel-top1 保留率 |
|---|---|---|---|---|---|
| dense-bge-m3 | 17 | 0.064 | 0.071 | 1.34 | 0.353 |
| hybrid 旧口径 | 94 | 0.106 | 0.208 | 1.49 | 0.489 |
| no-hybrid | 117 | 0.134 | 0.210 | 1.87 | 0.487 |

即：三分之二到八成的召回里，rel 最高的条目不是最终 top1。

### 14.2 判据（取代「系数极差 < 0.30」）

绝对极差与 rel 分辨率同量纲缩放，`dense` 池系数极差 0.071 已 < 0.30 却仍改写 2/3，**绝对阈值不可用**。改双判据：

- **信噪比 `ratio = 系数极差 / rel 极差`**：基线 1.34–1.87；目标 ≤ 0.5。
- **rel-top1 保留率 ≥ 0.7** 且 **rel-top3 全保留率 ≥ 0.7**。
- 注意：`ratio` 只对纯乘性系数变体（基线 / 弱门控）可比；`rel` 指数变体的 `score/rel` 不是纯系数，比值会虚高，此时只认保留率。

### 14.3 落地形状（可配）

```
score = rel^(1 + κ·boost) × ((1-δ) + δ·(w_f·f + w_i·imp + w_c·conf + w_a·boost))
```

- 真源 `shared/growthConfig.ts`：`ScoreShape { gate_delta, rel_exp_boost }`、`DEFAULT_SCORE_SHAPE = {0.10, 0}`、`LEGACY_SCORE_SHAPE = {1, 0}`。
- **默认 κ=0（2026-12-05 用户拍板）**：κ 旋钮保留在结构里，但不参与默认打分——理由见 14.4，门控存在时 rel 指数是负贡献。
- 回退：δ=1 且 κ=0 → 逐位等于改造前公式（`scoreParts.test.ts` 随机 1000 例钉住）。
- **手动模式（5 个具体模式）恒用 LEGACY（全幅）**：模式权重是显式排序偏好（`fact_first` = 要最可信），
  门控会把 0.13 的置信度差压到 0.013，A3 特性直接失效（`recallModeWeights` 用例实测红）。auto 档才走新形状。

### 14.4 离线对照（`len>=3`）

| 变体 | dense rel-top1 | hybrid | plain | 结论 |
|---|---|---|---|---|
| 基线 | 0.353 | 0.489 | 0.487 | — |
| 仅降权 w_i 0.15 / w_a 0.10 | 0.400 | 0.532 | 0.675 | 不够 |
| rel 指数 κ=0.20（无门控） | 0.471 | 0.713 | 0.778 | 不够，dense 仍有尾巴 |
| δ=0.10 + κ=0.20（组合对照） | 0.882 | 0.851 | 0.838 | 三池达标，但 κ 是负贡献 |
| **δ=0.10 纯门控（κ=0，现默认）** | **1.0** | **0.872** | **0.974** | 三池最优 → 已落默认 |

诚实边界：候选集固定、只在 topN 内换序，top3 的 rel 均值几乎不动（0.825→0.829），**不宣称质量提升**。

### 14.5 已知代价（产品语义必须同步）

1. 分数绝对值改变：同一条目旧 0.482 → 新 0.768（系数被拉向 1），**审计 score 不可跨口径比较**。
2. 元数据只剩 ±δ 调节幅度：`importance` 置顶、时间衰减不再能大幅改写排序，只做近似同分微调。
   文案落点：`FeedbackLoopPage` 召回权重段新增「这些权重的作用」行；`GrowthPage` 采纳提示改为「门控微调」。
3. `auto` 档 trimOrder 行为随之变化：`recallLayers` 中 L5 因 conf 0.95 的保底失效而被裁（用例已按新口径改写，
   手动模式的 trimOrder 由 `fact_first` 用例单独钉住）。

### 14.6 下一步

1. **δ 定标延后，κ 已定 0**：dense 有效样本仅 17 条，P2 全量预热后重扫 `δ∈{0.05,0.10,0.15}`；
   κ 保留旋钮（`κ∈{0,0.2,0.4}`）但默认固定 0，只有未来出现「门控幅度被调大」的需求时才需重测。
   当前数据：纯门控三池 1.0 / 0.872 / 0.974 优于 δ0.10+κ0.20 的 0.882 / 0.851 / 0.838。
2. `recallEval.rescoreRow / rankIds / evaluateRecallWeights` 已接 `shape` 参数，离线评估必须与在线同源或显式传 LEGACY。
3. 参数页尚无 δ/κ 输入口；`coreSaveGrowthConfig` 已改为继承账本现值，任何保存都不会重置形状。

## 十五、审计统计口径修复（2026-12-05，批次70）：双读口 + 目录收口

### 15.1 真问题（不是「漏一部分」，是「整轮没数」）

`tools/recall-stats.mjs` 一直按 `<数据根>/audit.jsonl` 找审计，但账本早已迁到 `<数据根>/data/`（指针里的 `ledgerDir`）：

```
node tools/recall-stats.mjs
→ 审计日志不存在：D:/MultiAgent Memory\audit.jsonl      # 文件根本不在这层
```

即「一周观察统计漏数」的实际形态是**统计跑不出来**；即便路径对了，也只读 jsonl 而 jsonl 停在 12-05 10:30。

### 15.2 两源实测关系（12-05 20:20 现查）

| 指标 | SQLite `audit` 表 | `audit.jsonl` + `audit-archive/` |
|---|---|---|
| 时间范围 | 12-01 20:21 → 现在 | 12-01 20:21 → 12-05 10:30 |
| 行数 | 18,659 | 100,570（3 档） |
| recall 条数 | 291 | 163（全历史合并后 1,686） |
| 与对方的关系 | **超集**（缺 1 条：切换瞬间的 `req_col_1796437814082_0_err`） | 含 35,942 行重复（write 重试行 + 迁移重写） |

结论：SQLite 是现役超集，但**不能只读 SQLite**（会丢那条切换瞬间的记录，也会在换机/重装后退化成空表）；
**更不能两个都读**（会重复计 35,942 行）。唯一正确做法是并集 + 去重。

### 15.3 落地：`tools/audit-reader.mjs`

- 合并规则：SQLite 先入（`select doc from audit [where ts >= ?]`），jsonl（在档 + `audit-archive/`）按
  `key = request_id|action|ts` 补入，key 已存在则丢弃并计入 `duplicates_removed`；结果按 `ts` 升序。
- 目录解析收口：`resolveDataDirs()` 读 `%APPDATA%\MultiAgent Memory\data-root.json` 的 `root` + `ledgerDir`，
  缺省回 `<root>/data`。显式 `--root` 时按约定取 `<root>/data`，并兼容「`--root` 目录下直接就有 audit.jsonl」的旧布局。
- 降级纪律：`node:sqlite` 不可用（< 22.5）/ 库不存在 / 无 `audit` 表 → 退回只读 jsonl，并在 `warnings` 里写明原因，不静默当空账本。
- 覆盖率重算改用 SQLite `memories` 表的 `doc`（8,494 条，现役），旧 `memories.db.json`（61 MB，停在 10:08）作兜底。

### 15.4 三个脚本统一接双读口

| 脚本 | 改前 | 改后（12-05 实测） |
|---|---|---|
| `recall-stats.mjs` | 退出码 1「审计日志不存在」 | recall 1,686 次（全历史含归档）；`--since 2026-12-05T00:00+08:00` → 139 次 |
| `recall-mode-stats.mjs` | 只读 jsonl → 163 条 mode_dispatch | 1,453 条（auto 1,356 / manual 64 / 无 source 33） |
| `eval-semantic-offline.mjs` | 只读 jsonl → 审计 query 少 128 次（偏差向旧提问） | 改读双读口；语料仍走 `memories.db.json`（`embedding` 只在 JSON 里） |

### 15.5 判据

- `tools/__tests__/audit-reader.test.mjs` 8 例：并集去重 / write 重试行折叠 / SQLite 缺失告警 / `--since` 双源生效 /
  `withSqlite=false` / archive 补齐 / 目录解析两条。
- 变异：把 `byKey` 改成 `byKey.set` 无条件覆盖 → 「jsonl 独有 1 条」用例红；去掉 `since` 传参 → `--since` 用例红。
- 诚实边界：合并按 `request_id|action|ts`，本机重复只出现在 write 重试行（recall / mcp_call / mode_dispatch 实测零重复）；
  若将来出现同毫秒同 request 的不同事件，会被折叠成一条——`duplicates_removed` 会暴露这个数量。

### 15.6 遗留

1. `eval-semantic-offline.mjs` 的语料仍读 JSON 账本（`embedding` 字段只在 JSON 里，SQLite `memories` 表未存向量）→ 语料会随 JSON 停写而老化。
2. 审计 `latency_ms` 含非 UI 调用方与 128 s 异常值（hook/长任务），不能直接当「召回慢」的证据。
3. δ 定标门槛：dense 有效样本（`mems_detail.length >= 3`）现 **22 条**（总 40 条），到 30+ 再扫 `δ∈{0.05,0.10,0.15}`。

### 15.7 当天撤销：双读口 → 单读口（2026-12-05 22:0x，批次72）

用户当天拍板「双读口要改为单读口」。§15.2 里「不能只读 SQLite」的两条理由，其中一条（切换瞬间那条记录）
被这次的**一次性合并**解决，另一条（换机/重装后退化空表）本来也不是「靠双读」解决的（换机后 jsonl 同样不在）：

| 双读的问题 | 单读的处置 |
|---|---|
| 同一事实两处，判重 key 是推断值不是库约束 | 库内唯一 key 77,577 成为唯一真相；判重只在同一源内做（`write` 重试行折叠） |
| 三个脚本各自理解「哪边是超集」 | 一个入口、一个源、一种结构；`source` 里**没有** jsonl 字段 |
| jsonl 早被停写，双读只是靠补历史维持完整外观 | jsonl 明确定位为归档；`--file` 才读它，与默认口径分离 |

**一次性合并（可回滚）**：`VACUUM INTO` 备份 → 18,774 行；jsonl 独有 64,628 条按 key 差集插入 →
83,402 行；唯一 key **77,577**，与双读并集 77,577 逐条一致；`recall` 1,700 行。
表内 5,825 条 `write` 重试重复未删（删会改 `seq`），读取时按 key 折叠。

**纪律变化（与 15.3 相反，按新规执行）**：不再「SQLite 不可用就退回 jsonl」。降级读第二源 = 重新变双口且无提示，
所以现在一律 `records=[]` + warning 明说「统计不可核算，不会退回读 jsonl」。
另加守卫 `jsonlGrowthWarning`：jsonl 的 mtime 晚于库内 `max(ts)`+60 s → 告警「可能仍有旧进程在写，单读口会漏数」，
这条是单读口的正确性前提（只允许一个写入方），不是可选提示。

**数据与钩子位置收口**：C 盘 `%APPDATA%\MultiAgent Memory` 只剩 `data-root.json`（205 B 引导指针，**必须留**：
启动时还不知道数据根在哪）；旧钩子与 Electron 缓存残留最后一次写入是 11-22 22:08，已整体移到
`D:/MultiAgent Memory/_migrated-from-appdata-2026-12-05/`（附 MANIFEST）。宿主 `settings.json` 的 4 条钩子命令
全部指向 `D:/MultiAgent Memory/recall-hard/*.mjs`，逐条 `stat` 存在。
