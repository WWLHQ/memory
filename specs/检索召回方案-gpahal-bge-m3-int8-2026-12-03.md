# 检索召回方案 · gpahal/bge-m3-onnx-int8（2026-12-03 · 优化版）

> **状态**：设计稿，**未实施**。本轮只优化方案文档，不改源码、不打包、不提交、不推送。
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

---

## 九、验收口径

- **A**：既有 recall 测试全绿；默认配置结果与改造前逐条一致；静态门禁 + 索引一致。
- **B**：RRF 分数 = `Σ1/(60+rank)`；MMR 多样性项生效；`f` 只来自 `freshnessOf`、无二次衰减；维度不符返 0 非 NaN。
- **C**：把 RRF k 改错 / `mmr.enabled` 改反 / λ 改 1 → 指定测试必须红灯；还原后绿灯、零残留。
- **三系统专项**：生命周期提案形状与 `proposalHash` 不变；`feedbackSignal.vectorOf` 仍返回 hash 64；进化轮 `growth_op` 五态与回诊计划字段不变；recall 审计既有 detail 字段逐字不变。

> 本轮为纯方案文档，无代码变异对象，三道闸门不适用；实施各期按原子动作逐条过闸。
