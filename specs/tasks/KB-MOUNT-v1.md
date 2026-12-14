# 知识库接入规格 v1（KB-MOUNT v1）

- 日期：2026-12-14（北京时间）
- 状态：**规格评审稿，未实施**
- 口径：本地记忆库为主账本；Obsidian 先做只读挂载；出站接口预留、默认关闭；终态为全量向量化 + 双向自动同步；第二数据源定为 Notion 只读（P4），飞书顺延到 P5。
- 依据：`design/ui/知识库接入页_设计稿_按功能重构.html`（页面与提炼规则）、`src/core/memagent/types.ts`（记忆主表）、`src/core/memagent/webhook.ts`（ingest 通道）、`src/core/memagent/refineQueue.ts`（500/日额度）、`src/core/memagent/vector.ts`（当前向量实现）、`src/core/memagent/share/*`（投影与导入纪律）；公开实现见附录 C。
- 本文只定义契约、字段、策略、验收与排期，不包含代码改动。

---

## 0. 一页结论

### 0.1 做什么 / 不做什么

| 做 | 不做 |
|---|---|
| Obsidian vault 只读扫描、解析、分块、提炼入记忆库 | P1 不写 vault、不改 `.obsidian/`、不移动/删除笔记 |
| 统一 `source/document/chunk/item` 旁表，Memory 主表不加字段 | 不把知识库原文整篇塞进 L1 |
| 分块向量化（bge-m3 本地）+ 混合检索 | 不把 `private` 内容入向量或出站 |
| 出站适配器接口，按目标、按用户开关，默认 deny | P1–P2 不做任何自动写回 |
| Notion Remote MCP 只读接入（P4） | 本期不做 Notion/飞书/IMA 写入 |
| 飞书 user OAuth 只读接入（P5） | 不做飞书 tenant 全租户抓取 |
| 双向自动同步的字段归属、冲突、防环、撤销规格（P6） | 不做“静默覆盖”、不做无审计的批量写回 |

### 0.2 已定参数（本规格的硬默认值）

| 参数 | 值 | 说明 |
|---|---|---|
| 删除宽限 | **7 天** | 连续 2 次全量扫描缺失，或首次缺失满 7 天，转 `deleted` |
| 彻底清除 | **30 天** | 清除 chunk、向量、原文快照；tombstone 再留 90 天 |
| 分块 | **256 tokens，重叠 64** | 与现有 bge-m3-int8 `maxLength=256` 对齐；标题感知；超长按句切 |
| 嵌入模型 | **本地 bge-m3-int8，1024 维** | ONNX int8；`maxLength=256`；不默认走云 |
| Notion 鉴权 | **Remote MCP OAuth** | 用户级授权；只读工具白名单，按页面/工作区范围 |
| 飞书鉴权 | **user OAuth** | 只读用户可见文档；tenant token 不作为默认 |
| 出站 | **默认关闭，逐目标开启** | 先预览、再确认、后自动；`private` 永不出口 |
| 提炼额度 | **500 行/日** | 沿用现有补炼队列上限；3 引擎；`llm_partial` 不自动重试 |
| 拆条上限 | **12 条/文档** | 只限“记忆条目”，不限 chunk 数 |

### 0.3 阶段

| 阶段 | 内容 | 出口条件 |
|---|---|---|
| P0 | 契约冻结（本文） | 字段/状态机/验收签字 |
| P1 | Obsidian 只读 | 1 万文件首扫、增量、删除、只读断言全过 |
| P2 | 全量向量化 | 复用现有 bge-m3-int8 hybrid、独立 chunk 向量表、断点续跑 |
| P3 | 出站预留 | 预览/确认/审计/撤销可用，默认关 |
| P4 | Notion 只读 | Remote MCP + OAuth + 页面树 + 增量/删除 |
| P5 | 飞书只读 | user OAuth + 知识库树 + 增量/删除 |
| P6 | 双向自动同步 | 冲突、防环、回收站、混沌测试 |

---

## 1. 术语、分层与落点

### 1.1 三层数据

| 层 | 内容 | 是否真源 | 可重建 |
|---|---|---|---|
| 原文快照 | 规范化后的 Markdown、frontmatter、附件引用 | 否（源在 vault/飞书） | 是 |
| 分块与向量 | `chunk` 文本、token 数、向量 | 否 | 是 |
| 记忆条目 | 结论句、分类、置信度、出处；写入 Memory 主表 | **是（主账本）** | 否（需重新提炼） |

规则：源文件删除只影响前两层；记忆条目只降权、不连带删除。

### 1.2 为什么用旁表

现有 `Memory` 主表没有文档、路径、分块、版本、删除标记等字段，直接加字段会破坏现有序列化与共享投影。设计稿也明确“状态存放：独立旁表，不改动记忆内核结构”。因此：

- **新增旁表**存 `source/document/chunk/item/tombstone/conflict/egress`；
- **Memory 主表只增记录**，用 `evidence_ref`、`tags`、`created_by_agent`、`source_excerpt` 建立反向索引；
- 旁表不是第二真源：删掉旁表最多丢“索引与出处”，不丢已写入的记忆条目。

### 1.3 目录布局

```
<dataRoot>/knowledge/
  sources.json          # 接入源与策略（含 egress 开关）
  catalog.json          # document 目录
  chunks.jsonl          # 分块正文（追加写，按 doc_id 分片）
  items.jsonl           # 提炼候选/校验结果/失败原因
  tombstones.jsonl      # 删除墓碑
  conflicts.json        # 待裁决冲突
  state.json            # 游标、扫描锁、批次号
  vectors/<model_id>.f32
  vectors/<model_id>.meta.json
  cache/feishu/...      # 飞书附件与图片（不落 vault）
  models/bge-m3-int8/   # 复用随包模型与校验清单
  revisions/<doc_id>/   # P6 写回前快照，最多 5 版
```

- 不写 `memories.db.json`、不写 `memories.l0.json`、不新增审计文件；审计复用 `audit.jsonl`。
- 所有 JSON 写入走现有原子写工具；JSONL 追加写 + 定期压缩。

---

## 2. 统一契约

### 2.1 实体

| 实体 | 字段 | 说明 |
|---|---|---|
| source | `source_id`、`kind`、`root`、`auth_ref`、`include[]`、`exclude[]`、`policy`、`cursor`、`enabled` | 一个 vault/一个飞书空间 = 一个 source |
| document | `doc_id`、`source_id`、`external_id`、`path`、`title`、`class`、`project_id`、`category_hint`、`sensitivity`、`content_hash`、`rev`、`size`、`mtime_ms`、`status`、`missing_count`、`first_seen_at`、`last_seen_at`、`deleted_at`、`purge_after`、`parser_v` | 文档级目录 |
| chunk | `chunk_id`、`doc_id`、`ordinal`、`heading_path`、`heading_level`、`text`、`text_hash`、`token_count`、`chunker_v`、`vector_status`、`vector_model`、`vector_dim`、`vec_offset` | 检索与向量单位 |
| item | `item_id`、`doc_id`、`chunk_id`、`conclusion`、`reason`、`conditions`、`quote`、`heading_path`、`category`、`confidence`、`item_hash`、`gate_status`、`reject_reason`、`mem_id` | 提炼候选；通过后写 Memory |
| link | `from_doc`、`to`、`kind`（wikilink/embed/parent）、`resolved` | 双链与目录关系 |
| tombstone | `entity`、`id`、`deleted_at`、`reason`、`purge_after` | 删除传播 |
| conflict | `conflict_id`、`doc_id`、`kind`、`local_rev`、`external_rev`、`base_rev`、`status`、`created_at` | P6 冲突 |
| egress_job | `job_id`、`target`、`items`、`mode`、`status`、`confirm_token`、`audit_id` | 出站任务 |

### 2.2 状态机

**document.status**：`active → missing → deleted → purged`；旁支 `excluded_private`、`excluded_optout`、`permission_denied`、`unsupported`、`oversize`。`missing` 可回 `active`（文件恢复）。

**chunk.vector_status**：`pending → ready`；失败 `failed`；跳过 `skipped`。只有 `ready` 参与向量召回。

**item.gate_status**：`candidate → validated → written`；不合格 `rejected`；来源删除/大改后 `stale`。

**conflict.status**：`open → resolved_local / resolved_external / resolved_merge / ignored`。

### 2.3 ID 与哈希

- `source_id`：`obsidian:<vault_uuid>`、`feishu:<tenant_key>:<space_id>`。vault_uuid 首次接入生成，存 `sources.json`，**不随路径变化**。
- `doc_id`：ULID。`(source_id, external_id)` 首次出现时生成；重命名只改 `path`。
- `external_id`：Obsidian 为相对路径（统一 `/`）；飞书为 `space_id:node_token`。
- `chunk_id`：`sha256(doc_id | heading_path | ordinal | text_hash)` 取前 32 位。
- `item_hash`：`sha256(规范化 conclusion | quote | evidence_ref)`。
- `Memory.sha256`：沿用同一 `item_hash`，用于跨次导入去重；同一结论来自不同文档时因 `evidence_ref` 不同而保留两条。

### 2.4 不变量

1. 只读源永不写入；写入只发生在 `knowledge/` 与 Memory 主表。
2. 源删除不删除 Memory 条目；只标 stale、降权、保留出处。
3. `private` 不入 chunk、不入向量、不出站；只在 catalog 留状态与计数。
4. 同一批次提交要么全成功，要么回滚；游标只随成功批次前进。
5. 任何出站都必须先有 `plan`，再有 `confirm_token`，最后 `apply`；无确认不写。
6. 旁表可丢弃、可重建；Memory 主表是唯一账本。

---

## 3. Obsidian 只读接入（P1）

### 3.1 扫描范围

P1 走**文件系统只读扫描**，不依赖 Obsidian 插件、不启 MCP、不改 `.obsidian/`；MCP 挂载（Local REST API）留作 P6 可选，不与本期混合。

**包含**：`**/*.md`、`**/*.markdown`；`.txt` 可选（默认关）。

**排除**：`.obsidian/**`、`.trash/**`、`.git/**`、`node_modules/**`、`Templates/**`（默认排除）、`*.canvas`（P2 再解析）、附件扩展名（png/jpg/jpeg/gif/webp/svg/pdf/docx/xlsx/pptx/mp3/mp4/zip/7z）。

**跳过并记状态**：

| 情况 | 判定 | 状态 |
|---|---|---|
| 文件 > 2 MiB | `size > 2*1024*1024` | `oversize` |
| 非 UTF-8 / 解码失败 | 严格解码失败 | `bad_encoding` |
| OneDrive/iCloud 占位未下载 | 读失败且 size 为 0/占位标记 | `offline` |
| 符号链接 / junction | 默认不跟随 | `unsupported` |
| 空文件 | 去空白后为空 | `empty` |
| frontmatter `sensitivity: private` | 命中 | `excluded_private` |
| frontmatter `memagent: false` / `kb: false` | 命中 | `excluded_optout` |
| 标题/路径命中“草稿/待定” | 且未显式 `kb_class` | `draft` |

### 3.2 五步配置（对齐设计稿）

1. **选 vault 根目录**：必须存在 `.obsidian/`，否则要求二次确认“这是 Obsidian 目录吗”。
2. **选分类白名单**：规范决策、事故复盘、手册参考、过程记录四类可勾选；草稿默认不勾。
3. **排除草稿/附件**：默认开；附件只登记引用，不读取内容。
4. **只读锁**：展示“只读，不会修改 vault”，不可关闭；写回属于 P6，单独开关。
5. **试扫 → 确认**：显示“N 份文档、预计 M 条、排除原因分布”，用户确认后才入库。

### 3.3 字段映射

#### 3.3.1 document

| 字段 | 来源 | 规则 |
|---|---|---|
| `doc_id` | 内部 ULID | 首次见 `(source_id, external_id)` 生成 |
| `external_id` | vault 相对路径 | 统一 `/`，保留大小写 |
| `path` | 相对路径 | 重命名时更新 |
| `title` | `frontmatter.title` > 首个 H1 > 文件名 | 去扩展名、去首尾空白 |
| `class` | 路径/标题规则 > `frontmatter.kb_class` | 见 3.4 |
| `project_id` | `frontmatter.project` > 顶层目录 | 缺省 `inbox` |
| `category_hint` | `frontmatter.type` | 映射见 3.3.3 |
| `sensitivity` | `frontmatter.sensitivity` / `private: true` | 缺省 `team` |
| `content_hash` | 规范化正文 SHA-256 | BOM 去除、CRLF→LF、行尾空白去重 |
| `rev` | `mtime_ms-size` | 快路径；冲突时用 `content_hash` |
| `size` / `mtime_ms` | `fs.stat` | |
| `status` | 扫描结果 | 见 2.2 |
| `parser_v` | 常量 `kb-obsidian-v1` | 解析规则升级时 +1 |

#### 3.3.2 chunk

| 字段 | 规则 |
|---|---|
| `heading_path` | `H1 > H2 > H3`；无标题用文件名 |
| `heading_level` | 1–3；H4 以下并入最近 H3 |
| `ordinal` | 文档内从 0 递增 |
| `text` | 该标题下正文，保留列表/表格/代码块 |
| `token_count` | bge-m3 tokenizer；无模型时按 `zh: chars/1.8`、`en: chars/4` 估算 |
| `text_hash` | 规范化后 SHA-256 |
| `chunker_v` | `kb-chunk-v1`（256/64，不超过模型 `maxLength=256`） |

#### 3.3.3 memory（写入主表）

| Memory 字段 | 来源 | 规则 |
|---|---|---|
| `mem_id` | 内核 ULID | 写入时生成 |
| `project_id` | document.project_id | 缺省 `inbox` |
| `category` | `frontmatter.type` > class 默认 | 六类映射见下 |
| `layer` | 固定 `L1` | L2–L6 由补炼队列生成 |
| `content` | **结论句** | ≤120 字；不是原文 |
| `content_orig` | 结构化 item JSON | 供溯源/查重；已脱敏 |
| `content_l1` | 同 `content` | 结论型 L1 |
| `source_excerpt` | 原文引句 | ≤200 字；必须逐字命中 |
| `evidence_ref` | `obsidian://<vault_id>/<path>#<heading_path>` | 必填 |
| `tags` | `kb:obsidian`、`kb:<class>`、`project:<id>`、`src:<path-hash8>` | 去重、小写 |
| `confidence` | 0.6 起 | 决策/复盘 0.7；摘要 0.5 |
| `sensitivity` | document.sensitivity | `private` 不写入 |
| `valid_from` / `valid_to` | frontmatter | 缺失为 null |
| `created_by_agent` | `kb:obsidian` | 便于审计与筛选 |
| `session_id` | 不设置 | 避免污染会话视图 |
| `sha256` | `item_hash` | 去重 |
| `version` | 1 | |
| `vclock` | `{local:1}` | |
| `origin` | `local` | 不新增枚举 |
| `refined_by` | `stub` / 真实引擎名 | 无 LLM 时为 stub |
| `layer_specs` | `{L1:'kb-split-v1'}` | |
| `deleted` / `deleted_at` | false / null | 源删除也不改，走旁表 stale |

**类别映射**：

| frontmatter.type / class | category |
|---|---|
| decision、adr、architecture | `decision` |
| incident、postmortem、复盘 | `pitfall` |
| fact、reference、manual | `fact` |
| insight、lesson | `insight` |
| preference、convention | `preference` |
| 其他 / 过程记录 | `context` |

**关键取舍**：知识库写入的是“结论型 L1”，不是“原文型 L1”。原文全文在 chunk 层，逐字引句在 `source_excerpt`，因此 L1 不承担“保留原文”的职责，避免把整篇笔记灌进记忆库。

### 3.4 分类白名单与判定

| class | 判定（路径/标题关键词） | 处理 |
|---|---|---|
| 规范决策 | `specs/`、`决策`、`ADR`、`方案`、`architecture` | 全链提炼 |
| 事故复盘 | `复盘`、`事故`、`incident`、`postmortem` | 全链 + 六项模板 |
| 手册参考 | `手册`、`指南`、`manual`、`reference`、`README` | 只登记 + 分块向量，**不产记忆条目** |
| 过程记录 | `日志`、`日报`、`周报`、`meeting`、`纪要` | 每篇最多 1 条摘要（`context`） |
| 草稿 | `草稿`、`待定`、`draft: true` | 跳过 |

`frontmatter.kb_class` 可显式覆盖路径判定；`frontmatter.kb: false` 一律跳过。

### 3.5 拆条规则

- **一个标题一条**；只取 H1–H3；跳过“参考资料/附录/更新日志/致谢”。
- **上限 12 条/文档**：按标题权重排序取前 12；权重 = H1 3 分、H2 2 分、H3 1 分 + 关键词（结论/决策/根因/教训/方案）+2 分 + 段落 ≥80 字 +1 分；同分按出现顺序。
- **字段约束**：结论 ≤120 字；缘由 ≤200 字；适用/不适用各 ≤120 字；引句 ≤200 字。
- **引句硬门**：规范化（折叠空白、去 `**`/`*`/`_`）后必须是该标题正文的子串；不命中即 `rejected: quote_miss`，不写 Memory。
- **事故模板六项**：现象、影响、根因、处置、预防、证据；≥4 项才算完整；不足则只产 1 条摘要并标 `template_incomplete`。
- **禁止跨文档聚合**：L4 只能来自同一条 L3；跨文档合并必须人工确认，且至少 2 条独立证据。
- **无 LLM 降级**：只写 L1 结论 + 分块索引；UI 显示“引擎未接入 · 仅落第一层”，不得显示全链完成。

### 3.6 增量策略

1. **触发**：应用启动、每 10 分钟定时、手动“立即扫描”；文件监听仅作加速，失败自动退化为定时。
2. **快路径**：`mtime_ms + size` 未变 → 跳过；变了才读文件算 `content_hash`；hash 相同只更新 stat。
3. **解析**：frontmatter → 标题分块 → 链接/标签；YAML 失败记 `frontmatter_error`，回退文件名，不阻塞整批。
4. **差量**：按 `chunk_id`/`text_hash` 比对；只对新增/变更块入向量队列；只对新增/变更标题产 item。
5. **提交**：每批 200 份或 5 分钟；一个批次一个事务；游标记录 `last_commit_seq + path`，崩溃重放幂等。
6. **并发**：同一 source 同时只允许 1 个扫描；锁文件带 pid+时间，30 分钟过期。
7. **失败隔离**：单文件失败不影响其他文件；失败重试 3 次后进死信，UI 可单独重试。
8. **读时变更**：读完再 stat 一次；若 `mtime/size` 变了，本次丢弃并标记 `changed_during_read`，下一轮再处理。

### 3.7 重命名、删除、恢复

| 情况 | 判定 | 动作 |
|---|---|---|
| 重命名/移动 | 旧路径消失 + 新路径同 `content_hash`（同批或 24h 内） | 保留 `doc_id`/`chunk_id`，只更新 `path` 与 `evidence_ref` |
| 内容改动 | 同路径 hash 变 | 重建 chunk；按 `item_hash` 差量重提炼；旧条目标 `stale` 后替换 |
| 删除 | 连续 2 次全量缺失，或首次缺失满 7 天 | `document.status=deleted`；Memory 条目标 stale、`confidence ×0.5`、tag `kb:stale`；**不删 Memory** |
| 恢复 | 同 hash 再次出现 | 同 `doc_id` 复活；清 stale；confidence 恢复 |
| 彻底清除 | `deleted_at + 30 天` | 删 chunk/向量/原文快照；tombstone 留 90 天 |
| 整目录删除 | 父路径缺失 | 级联软删，逐条 tombstone |
| 权限丢失（飞书） | 403 | `permission_denied`，不删已有条目，标 stale |

**stale 的落点**：不改 Memory 主表结构，用 `knowledge/items.jsonl` 记录 `mem_id → stale_reason`，并在 `tags` 加 `kb:stale`；召回侧按 tag 降权/过滤。P1 只降权，不做硬过滤。

### 3.8 边界情况

- **编码**：UTF-8 BOM 去除；UTF-16 检测后转码；非法字节跳过并记 `bad_encoding`。
- **换行**：CRLF/CR 统一为 LF，再算 hash。
- **代码块**：`#tag`、`[[link]]` 只在非代码区解析；chunk 文本保留代码块。
- **双链**：`[[path|alias]]`、`![[embed]]`；按路径/别名解析；未解析记 `link.unresolved`。
- **标签**：frontmatter `tags` 支持数组/逗号分隔；正文 `#tag` 去重。
- **重复标题**：路径优先；多 H1 时首个作标题，其余按 H2 处理。
- **大小写**：Windows 不区分大小写；身份比较时统一小写，显示保留原样。
- **嵌套 vault**：检测到子目录含 `.obsidian/` 时警告，默认只扫最外层。
- **加密笔记/锁定文件**：读失败即跳过，不重试。
- **附件**：只登记引用与 hash，不解析内容；P5 飞书附件落 `cache/`，不落 vault。

### 3.9 P1 验收

| 编号 | 验收项 | 判据 |
|---|---|---|
| A1 | 首扫规模 | 1 万文件 ≤ 5 分钟（SSD、2 MiB 上限内） |
| A2 | 增量延迟 | 100 文件变更 ≤ 30 秒 |
| A3 | 只读 | vault 内文件 mtime/内容前后一致，0 写入 |
| A4 | 重命名 | `doc_id` 不变，引用不断 |
| A5 | 删除 | 7 天内可恢复；30 天后 chunk/向量清除；Memory 仍在 |
| A6 | 私有 | `private` 0 chunk、0 向量、0 出站、召回不可见 |
| A7 | 引句门 | 构造 20 条假引句，全部被拒并留 `quote_miss` |
| A8 | 幂等 | 同一批重放 3 次，Memory 条数不变 |
| A9 | 崩溃恢复 | 批次中途杀进程，重启后无重复、无丢批 |
| A10 | 降级 | 无 LLM 时只落 L1，UI 文案正确 |

---

## 4. 全量向量化（P2）

### 4.0 维度纪律（先读）

现状是“两套向量”，不能混用：

| 通道 | 现状 | 本规格处置 |
|---|---|---|
| `Memory.embedding` | hash 词袋；实库 9,282 行 1024 维、37 行 64 维 | **保持 hash**，不迁 bge-m3；KB 不写这个字段 |
| hybrid dense | bge-m3-int8 ONNX，1024 维；实库 9,250/9,319 行有缓存（99.3%，69 行缺向量、356 组重复） | 复用其编码口径；KB 另建 chunk 表 |
| `embedding_dense` / `embedding_sparse` | 类型存在，实库 **0 行** | 不使用，不设计依赖 |

三条硬约束：

1. `cosine(a,b)` 在维度不等时返回 0；64 维查询对 1024 维行=全 0，禁止再产生新的混维写入。
2. 统一后端维度：所有内核装配走同一 `configuredVectorDim()`，或固定 1024；不得有的通道默认 64、有的 1024。
3. KB 向量只进独立 chunk 表，**不回写** `Memory.embedding`、`embedding_dense`、`embedding_sparse`。

### 4.1 目标与非目标

- **目标**：所有白名单内、非 `private` 的 chunk 都有 bge-m3-int8 向量；支持“全量重建”和“增量补嵌”。
- **非目标**：不把 Memory 主表已有条目的 `embedding` 换成 bge-m3（那是另一条迁移，见 4.6）；不做多模态图像向量；不做跨库联邦检索。

### 4.2 分块与 token

- **256 tokens，重叠 64**；与模型 `maxLength=256` 对齐，避免“600 块被截到 256”的静默丢尾。
- 按标题切，超长按句切，代码块不切；单块超过 256 token 时再按句滑窗（256/64），不提高模型上限。
- token 计数用 bge-m3 tokenizer；模型未就绪时用估算并在 `token_count_src=estimate` 标记。
- 每块保留 `heading_path`、`ordinal`、`text_hash`，便于重建与去重。

### 4.3 bge-m3 提供方（已存在，P2 复用）

| 项 | 规格 |
|---|---|
| 模型 | `MahradHosseini/bge-m3-onnx-int8`（现有随包模型），ONNX int8 |
| 维度 | 1024 |
| 截断 | `maxLength=256`；超出截断，因此分块必须 ≤256 |
| 运行 | `onnxruntime-node`，CPU；线程 `min(8, 逻辑核/2)`，最少 2；优先 worker_threads |
| 加载 | 首次编码懒加载；模型约 570 MB + tokenizer 17 MB |
| 存放 | 打包 `<resources>/models/bge-m3-int8`；dev `<root>/models/bge-m3-int8` |
| 指纹 | `MahradHosseini/bge-m3-onnx-int8@1024@256@` |
| 现状 | 2026-12-14 运行日志已 `hybrid:warmup-done`（扫描 9,185、唯一 6,673、失败 0）；P2 不重建 provider |

### 4.4 独立 chunk 向量表

不复用 `dense-vectors.sqlite.db`（它按整条 Memory 正文 sha256 建 key，没有 heading/chunk），也不写 Memory 行字段。新建：

`<dataRoot>/knowledge/chunks.sqlite.db`

| 表 | 字段 | 说明 |
|---|---|---|
| `kb_chunk` | `chunk_id TEXT PK`、`doc_id`、`source_id`、`ordinal`、`heading_path`、`text`、`text_hash`、`token_count`、`chunker_v`、`status`、`deleted_at` | 分块正文；`status` = pending/ready/failed/skipped |
| `kb_chunk_vec` | `chunk_id TEXT PK`、`model_id`、`dim`、`vec BLOB`、`vec_hash`、`created_at` | 1024 维 float32；一 chunk 一行 |
| `kb_meta` | `k`、`v` | 指纹、模型、chunker 版本、构建时间 |
| `kb_chunk_map` | `content_hash`、`chunk_id` | 去重/重建用 |

- 主键：`chunk_id = sha256(doc_id | heading_path | ordinal | text_hash)[:32]`。
- 指纹：`bge-m3-int8@1024@256@kb-chunk-v1`；任一变化 → 清空 `kb_chunk_vec` 重建，`kb_chunk` 保留。
- 写入：先写 `kb_chunk`（pending），再批量编码写 `kb_chunk_vec`，状态改 `ready`。
- 删除：文档删除只标 `deleted_at`；30 天后删 chunk 与向量；tombstone 另存。
- 不复用 `dense_mem` / `dense_vectors`，避免与 Memory 行向量混口径。

### 4.5 混合检索

- 召回通道：BM25（内存倒排）+ chunk 向量余弦 + 标题命中 + 时间衰减 + 项目过滤。
- 融合：沿用现有 hybrid 口径，`per_route=24`、`rrf_k=60`、`top_k=14`；MMR 仅 `critical` 且显式开启。
- 精排：现有 cross-encoder rerank 默认关闭；P2 先不接 bge-reranker，只用 RRF。
- ANN：≤20 万块先做暴力余弦（JS/WASM）；超过再评估 HNSW，不在 P2 引入新依赖。
- 过滤：`sensitivity != private`、`status=active`、`project_id` 可选、时间窗可选。
- 结果：返回 chunk 摘要 + `doc_id` + `heading_path` + 出处；不直接把 chunk 当 Memory 条目返回。

### 4.6 增量嵌入与重建

- 队列：`kb_chunk.status=pending`，批 16，失败重试 3 次后 `failed`。
- 触发重建：`chunker_v` 变化、`model_id`/维度/`maxLength` 变化、`text_hash` 变化。
- 断点：每批提交 offset；重启从最后 offset 继续。
- Memory 主表 `embedding`：P2 不迁移、不混写；若未来迁移，另立任务并带版本标记与回滚，不在 KB 接入里做。

### 4.7 规模与成本

| 规模 | 块数（256/64，约 12 块/文档） | 向量体积（f32） | 说明 |
|---|---|---|---|
| 1 千文档 | 1.2 万 | ~49 MB | 首轮分钟级 |
| 1 万文档 | 12 万 | ~492 MB | 首轮小时级，需断点 |
| 10 万文档 | 120 万 | ~4.9 GB | 需 ANN 与分片，P2 不做 |

模型 q8 约 570 MB；峰值内存按“模型 + 12 万块向量”估算约 1.2 GB。

### 4.8 隐私

- 默认本地嵌入，不出网。
- 若配置云嵌入，走 P3 egress 策略：默认 deny、逐目标开启、审计、`private` 永不出口。
- 向量文件与 chunk 文本同目录，沿用数据根权限；不写入共享投影。

### 4.9 P2 验收

| 编号 | 验收项 | 判据 |
|---|---|---|
| B1 | 全量 | 白名单非 private 块 100% `ready` |
| B2 | 增量 | 改 10 篇只嵌 10 篇的变更块 |
| B3 | 重建 | 换 `chunker_v` 后全量重建可断点续跑 |
| B4 | 检索 | 20 条人工查询，top-10 相关率 ≥ 基线（hash 向量） |
| B5 | 时延 | 12 万块、单查询 p95 ≤ 500 ms（本机） |
| B6 | 隐私 | private 块 0 向量；断网可完成本地嵌入 |
| B7 | 内存 | 空闲卸载后 RSS 回落到模型加载前 +200 MB 内 |

---

## 5. 出站预留（P3）

### 5.1 原则

- **默认全关**：`egress.targets.*.enabled=false`；用户逐目标开启。
- **三档模式**：`preview`（只出 diff）、`confirm`（每次确认）、`auto`（白名单内自动，需显式开启）。
- **永不出口**：`private`、L0 密文、令牌/密钥/绝对路径、未确认的个人记忆。
- **可撤销**：每次 apply 前存快照，保留 5 版；undo 走同一审计链。

### 5.2 配置

```json
{
  "egress": {
    "targets": {
      "obsidian": { "enabled": false, "mode": "preview", "allow_sensitivity": ["public","team"], "allow_categories": ["decision","pitfall","insight"], "max_items": 50 },
      "feishu":   { "enabled": false, "mode": "preview", "allow_sensitivity": ["public","team"], "allow_categories": ["decision","pitfall","insight"], "max_items": 50 }
    },
    "require_confirm": true,
    "confirm_ttl_sec": 600,
    "redact": ["token","authorization","cookie","email","abs_path"]
  }
}
```

### 5.3 适配器接口

| 方法 | 输入 | 输出 | 约束 |
|---|---|---|---|
| `capabilities()` | — | `{write,update,delete,move}` | 不支持的动作 UI 置灰 |
| `plan(items)` | 条目列表 | diff、目标路径、预计字节 | 只读，不落盘 |
| `apply(plan, token)` | 计划 + 确认令牌 | 结果、审计号、快照路径 | 令牌一次性、10 分钟过期 |
| `verify(result)` | 结果 | 逐条成功/失败 | 失败不回滚已成功项，留补偿任务 |
| `undo(job_id)` | 任务 | 恢复结果 | 仅限有快照的动作 |

### 5.4 审计与脱敏

- 审计动作：`kb.egress.plan`、`kb.egress.apply`、`kb.egress.undo`、`kb.egress.blocked`。
- 脱敏复用共享投影的三道闸：绝对路径、令牌、私钥；命中即整条拦截，不做半遮。
- 出站内容带 `origin=kb:<source_id>` 与 `job_id`，便于反查。

### 5.5 P3 范围

- 只做 `preview` + `confirm`；`auto` 留到 P6。
- Obsidian 写回只做 POC：仅 frontmatter 或 `<!-- memagent:begin -->` 标记块，不整篇覆盖。
- 飞书/Notion/IMA 只接 `preview`，不接 `apply`。

### 5.6 P3 验收

| 编号 | 验收项 | 判据 |
|---|---|---|
| C1 | 默认关 | 新装/升级后所有目标 `enabled=false` |
| C2 | 阻断 | `private`、L0、令牌、绝对路径 100% 被拦 |
| C3 | 预览 | preview 不产生任何外部写入（源文件 mtime 不变） |
| C4 | 确认 | 无 token/过期 token 一律拒绝 |
| C5 | 撤销 | apply 后 undo 能恢复原文与 frontmatter |
| C6 | 审计 | 每次 plan/apply/undo 都有可查记录 |

---

## 5A. Notion 只读（P4，Remote MCP）

> P4 先做 Notion：官方 Remote MCP 现成、OAuth 比飞书简单；飞书顺延 P5。详细字段映射在 P4 启动时冻结，本节只定契约方向。

- **传输**：官方 Remote MCP `https://mcp.notion.com/mcp`，OAuth 2.0；只启用 search/fetch/list 类只读工具，禁用 create/update/delete。
- **身份**：用户级授权，token 用 Electron `safeStorage` 加密落数据根；不写日志、不进共享投影。
- **对象**：page/database/block → `document/chunk`；`external_id=page_id`；`rev=last_edited_time`；路径按页面层级。
- **增量**：优先用 MCP search 的 `last_edited_time` 排序/过滤 + 本地游标；MCP 不支持增量过滤时，每日全量对账兜底。删除=页面归档或不可见，7 天 `deleted`、30 天清除。
- **限流**：并发 2、429 退避、5xx 重试 3 次；403 标 `permission_denied`，不删已有条目。
- **验收**：1000 页面 10 分钟首扫；改 5 页只重扫 5 页；删除/权限/结构抽检 20 页；OAuth 过期暂停不删数据。

## 6. 飞书只读（P5，user OAuth）

### 6.1 为什么放 P5

- P4 先用 Notion 验证云端 Remote MCP + OAuth 的通用管线；飞书权限模型更复杂，顺延到 P5 复用同一套 `document/chunk/item`。
- 公开实现成熟度：官方 `larksuite/lark-openapi-mcp` 仍标 Beta；`feishu-docx` 的 Wiki 递归导出与 OAuth 可直接借鉴。
- 本期只读，不做写回、不做事件驱动实时同步。

### 6.2 鉴权（user OAuth）

| 项 | 规格 |
|---|---|
| 应用 | 自建应用，拿 `app_id`/`app_secret` |
| 回调 | `http://127.0.0.1:<随机端口>/oauth/feishu/callback`，只监听本机 |
| 流程 | 授权码 + `state`（必填，一次性）；支持 PKCE 则启用 |
| Token | `user_access_token`（约 2 小时）+ `refresh_token`（约 30 天），到期前 5 分钟刷新 |
| 存储 | Electron `safeStorage` 加密后落数据根；不写日志、不进共享投影 |
| Scope | `docx:document:readonly`、`wiki:wiki:readonly`、`drive:drive:readonly`、`sheets:spreadsheet:readonly`、`bitable:app:readonly`（**以实现时开放平台为准**） |
| 降级 | 刷新失败 → 标 `auth_expired`，暂停该 source，不删已入库内容 |

### 6.3 对象与 API

| 对象 | API | 用途 |
|---|---|---|
| 知识库空间 | `GET /open-apis/wiki/v2/spaces` | 列出用户可见空间 |
| 空间节点树 | `GET /open-apis/wiki/v2/spaces/{space_id}/nodes` | 分页递归，深度上限 20，防环 |
| 节点详情 | `GET /open-apis/wiki/v2/spaces/get_node` | `obj_token`/`obj_type`/父节点 |
| 文档正文 | `GET /open-apis/docx/v1/documents/{document_id}/raw_content` | 纯文本 |
| 文档块 | `GET /open-apis/docx/v1/documents/{document_id}/blocks` | 结构化转 Markdown |
| 表格 | `GET /open-apis/sheets/v3/spreadsheets/{token}/sheets/query` + 值接口 | 转 CSV/Markdown 表 |
| 多维表格 | `GET /open-apis/bitable/v1/apps/{app_token}/tables/{table_id}/records` | 记录转 Markdown 表 |
| 云空间 | `GET /open-apis/drive/v1/files` | 文件夹枚举 |
| 附件 | `GET /open-apis/drive/v1/medias/{file_token}/download` | 落 `cache/feishu/`，不落 vault |

### 6.4 字段映射

| 统一字段 | 飞书来源 | 规则 |
|---|---|---|
| `source_id` | `feishu:<tenant_key>:<space_id>` | 一个空间一个 source |
| `external_id` | `<space_id>:<node_token>` | 节点移动不改 |
| `doc_id` | ULID | 首次见生成 |
| `title` | 节点标题 > 文档标题 | |
| `path` | 节点树路径 | `空间/父/子` |
| `rev` | `obj_edit_time` 或 `revision_id` | 两者都取，变化即重扫 |
| `content_hash` | 规范化正文 SHA-256 | 二次确认 |
| `project_id` | 空间名/顶层节点映射 | 缺省 `feishu:<space_id>` |
| `category_hint` | 节点类型/路径关键词 | 同 3.3.3 |
| `sensitivity` | 默认 `team` | 不提供 `private` 自动判定，需用户标 |

### 6.5 内容转换

- Docx blocks → Markdown：标题、段落、列表、代码、引用、表格；图片下载到 cache 并以相对路径引用。
- 表格 → 每个 sheet 一个 CSV + 一个 Markdown 预览；只对白名单 sheet 建 chunk。
- 多维表格 → 每条记录一行 Markdown，字段名做表头；附件字段只登记。
- 附件：PDF/Word 不在 P5 解析，只登记 `unsupported_attachment`；需要时 P6 再接文本抽取。
- 超长文档：>2 MiB 截断并标 `truncated`，保留前 2 MiB 的完整块。

### 6.6 增量与删除

- 增量：每 10 分钟拉一次节点树与 `obj_edit_time`；变化的节点再取正文算 hash。
- 全量对账：每日一次，纠正漏事件/漏页。
- 删除：节点从树中消失、进回收站、或父节点消失 → `missing`；7 天后 `deleted`；30 天清除。
- 权限：403 → `permission_denied`，不重试轰炸；24 小时后或手动重试。
- 事件订阅：可选加速；桌面端无公网回调，默认不用，避免引入常驻公网端口。

### 6.7 限流与错误

- 并发 2，串行分页；429 尊重 `Retry-After`；5xx 指数退避 3 次。
- 分页 token 失效 → 从当前页重取，不从头开始。
- Token 过期 → 暂停 source，刷新后从游标继续。
- 单文档失败隔离，不阻塞整棵树。

### 6.8 P5 验收

| 编号 | 验收项 | 判据 |
|---|---|---|
| D1 | 鉴权 | user OAuth 成功；token 加密落盘；日志无明文 |
| D2 | 树 | 1000 节点空间 10 分钟内完成首扫；无环、无重复 |
| D3 | 增量 | 改 5 篇只重扫 5 篇 |
| D4 | 删除 | 移出知识库 7 天后标 deleted；Memory 不删 |
| D5 | 权限 | 403 文档单独标状态，其他文档正常 |
| D6 | 内容 | 标题/段落/列表/表格转换抽检 20 篇，无结构错乱 |
| D7 | 限流 | 模拟 429，能退避并续跑 |

---

## 7. 双向自动同步（P6，终态）

### 7.1 字段归属

| 字段 | 归属 | 规则 |
|---|---|---|
| 标题 | 外部 | 本地不改；本地改写进建议队列 |
| 正文 | 外部 | 本地只写标记块，不整篇覆盖 |
| 标签 | 共享 | 外部标签保留；本地新增加 `local:` 前缀 |
| frontmatter 自定义键 | 外部 | `memagent_*` 除外 |
| Memory 条目/置信度/重要性 | 本地 | 永不被外部覆盖 |
| 删除意图 | 共享 | 双向 tombstone，30 天回收站 |

### 7.2 冲突

- 基线：上次同步的 `content_hash` 作为 `base_rev`。
- 三方合并：base / local / external；能合则合，不能合生成 `conflicts.json` + `*.conflict.md` 旁车文件。
- 默认策略：**不静默择一**；UI 列“待裁决”，人工选本地/外部/合并。
- 冲突期间暂停该文档的自动写回，避免抖动。

### 7.3 写回闸门

1. 只写白名单文档（用户勾选）。
2. 默认只写 frontmatter 或 `<!-- memagent:begin --> ... <!-- memagent:end -->` 区块。
3. 先 `plan` 出 diff，再 `confirm`，最后 `apply`；前 10 次强制人工确认。
4. 写入前存快照到 `revisions/<doc_id>/`，最多 5 版。
5. 写入后回读校验 hash；不一致标 `writeback_verify_failed`，不回滚已成功项，进补偿队列。

### 7.4 删除传播

- 本地删条目：不删源文档；只删本地记录。
- 本地删文档：外部移到回收站/`.trash`，不硬删。
- 外部删文档：本地 `deleted`，Memory 条目标 stale；30 天后清 chunk/向量。
- 任何一方硬删：另一方只标 tombstone，不级联硬删。

### 7.5 防环

- 写入带 `origin=kb-writeback`、`job_id`、`last_write_hash`。
- 扫描时若 `content_hash == last_write_hash`，跳过，不触发反向写回。
- 同一文档 10 秒内最多 1 次写回；批量 20 条/批。

### 7.6 撤销与审计

- `revisions/` 保留 5 版；undo 按 `job_id` 恢复。
- 审计：`kb.sync.writeback`、`kb.sync.conflict`、`kb.sync.delete`、`kb.sync.undo`。
- UI 提供“最近同步”列表与单条撤销。

### 7.7 P6 验收

| 编号 | 验收项 | 判据 |
|---|---|---|
| E1 | 无丢失 | 100 次随机增删改，Memory 与源文档均无丢失 |
| E2 | 冲突 | 20 组冲突全部进待裁决，无静默覆盖 |
| E3 | 防环 | 写回后 60 秒内无反向写回 |
| E4 | 删除 | 双向删除均进回收站，30 天内可恢复 |
| E5 | 撤销 | 任一写回可 undo 到前一版 |
| E6 | 限速 | 100 文档批量写回不触发对方限流封禁 |

---

## 8. UI 规格（对齐设计稿）

### 8.1 页面骨架

沿用设计稿五个页签，接入 Notion/飞书后“知识库清单”显示 4 行：

| 页签 | 内容 |
|---|---|
| 知识库清单 | Obsidian、Notion（P4）、飞书（P5）、IMA（未接）；状态徽标、文档数、最近扫描 |
| 接入概览 | 已扫描、已提炼、待提炼、已过期四张卡 |
| 提炼规则 | 五类白名单、拆条字段、事故模板 |
| 补炼与聚合 | L1–L6 状态、每日 500 额度、3 引擎、跨条聚合 |
| 巡检与裁决 | 每日指纹、过期/缺失/冲突、裁决按钮 |

### 8.2 Obsidian 配置卡

严格按 3.2 五步；第 4 步只读锁为静态说明，不可关闭；第 5 步展示试扫结果与排除原因。

### 8.3 文案与降级

- 未接 LLM：顶部横幅“未接入真实大模型引擎，当前只落 L1，L2–L6 不会生成”，按钮“去配置”。
- bge-m3-int8 缺文件：显示“hybrid 已降级 hash，模型未就绪”，按钮“导入模型”；**不自动下载**。
- 飞书/Notion 未授权或过期：显示“授权已过期，暂停同步”，按钮“重新授权”。
- 禁止文案：“实时同步”“原生连接器”“已全量向量化”在未达成时不得出现。

### 8.4 出站卡片

放参数页，不放新页签；每个目标一行：开关、模式（预览/确认/自动）、允许敏感级、允许类别、上次任务、撤销入口。默认全关。

### 8.5 UI 验收

- 空态：无 source、无模型、无 LLM、无权限各有独立文案，不显示 0 冒充成功。
- 状态一致：页面数字与 `catalog.json`/`items.jsonl` 实数一致。
- 只读提示：Obsidian 卡片常驻“不会修改 vault”。
- 降级可见：任何降级态在首屏可见，不藏在二级页。

---

## 9. 设计稿 / 代码 / 公开事实差异

| # | 设计稿或旧口径 | 代码/公开事实 | 本规格处理 |
|---|---|---|---|
| 1 | 原生连接器 0，IMA 不可接入 | 公开有 `ima.qq.com/agent-interface` 与社区 MCP | 本期不做 IMA；标注“待复核”，不写死不可接 |
| 2 | Notion 需导出中转 | 官方 Remote MCP `https://mcp.notion.com/mcp` 已可用 | P4 优先接入 Remote MCP；复用同一 `document/chunk`，不重复造导出 |
| 3 | 扫描 .md/.txt 原文 | `/ingest` 单条 1 MiB | 先分块再写；超限拒绝 |
| 4 | 一篇最多 12 条 | 现有 L4 有 `mustStartWith` 与长度契约 | 12 只限 item，不限 chunk；L4 仍按 layerRules 校验 |
| 5 | 引句逐字命中 | 代码无此门 | 新增 `quote_miss` 硬门，写前校验 |
| 6 | 状态放独立旁表 | 现有无 KB 表 | 新增 `knowledge/` 旁表，Memory 不加字段 |
| 7 | 只读接入 | 现有 share 可导出/导入 | P1 只读；出站走 P3 接口，默认关 |
| 8 | 全量向量化 | 主 `embedding` 是 hash（默认 64 维，实库多为 1024 维）；hybrid bge-m3-int8 **已接并预热成功**；`embedding_dense/sparse` 实库 0 行 | P2 复用现有 hybrid；新建独立 chunk 向量表；不迁主 embedding |
| 9 | 500 条/日额度 | 代码 `REFINE_MAX_ROWS_PER_DAY=500` | 沿用；大库首轮排队，不绕额度 |
| 10 | L4 同条生成 | 代码允许逐层单独生成，L4 失败不丢 L2/L3 | 沿用；跨文档聚合仍禁止 |
| 11 | 设计稿称“暂不提供 Notion/IMA 写回” | 公开 MCP 可写 | 本期仍不写；P6 只做 Obsidian/飞书白名单 |
| 12 | “全量向量化”目标 | 模型 570 MB、12 万块约 492 MB | 首轮小时级、需断点；不承诺分钟级 |
| 13 | 维度统一 | 实库 1024 维×9,282、64 维×37；`cosine` 维度不等=0 | 统一 `configuredVectorDim` 或固定 1024；禁止新增混维写入 |
| 14 | 600 分块 | 模型 `maxLength=256`，超出静默截断 | 分块改 256/64；超长滑窗，不抬上限 |
| 15 | chunk 向量 | 现有 dense 缓存按整条正文 sha256 建 key | 新建 `knowledge/chunks.sqlite.db`，不复用 `dense_mem` |

---

## 10. 里程碑与三道闸门

### 10.1 任务拆解

| 里程碑 | 交付物 | 估算 |
|---|---|---|
| M0 | 本文冻结；字段/状态机/错误码评审通过 | 1 人日 |
| M1 | Obsidian 只读：扫描、解析、增量、删除、只读断言 | 6–8 |
| M2 | 复用 bge-m3-int8、独立 chunk 向量表、混合检索、断点续跑 | 6–8 |
| M3 | egress 接口、preview/confirm、审计、撤销 | 3–4 |
| M4 | Notion Remote MCP 只读：OAuth、页面树、增量/删除、只读断言 | 5–7 |
| M5 | 飞书 user OAuth、知识库树、增量/删除 | 7–10 |
| M6 | 双向同步：归属、冲突、防环、回收站、撤销 | 10–15 |

> 合计（不含 IMA/P7）：**38–53 人日**。比原“飞书先行”表多 5–7 人日（多一个只读适配器），但把 OAuth 更简单的 Notion 放在飞书前，降低第一朵云的上线风险。

### 10.2 每个里程碑的 A/B/C

- **A 影响面**：列出被改模块与回归范围；P1 至少覆盖 ingest、refineQueue、recall、share、审计。
- **B 效果**：每条 AC 一个端到端用例，断言状态/审计真的变化；只读类反向断言“真的没变”。
- **C 变异**：至少一次代码级变异（如把 `quote_miss` 判定改反、把删除宽限改 0），指定测试必须红灯，还原后绿灯。

### 10.3 交付纪律

- P1–P5 只读/预览阶段不触发重新打包；一旦改运行时代码，按既有交付闭环执行。
- 每批结束更新 `specs/code-map.md` 与 `specs/已知边界台账.md`，再跑 `code:index --write/--check`。
- 本规格本身不改代码，不触发打包。

---

## 11. 风险与未验证

| 风险 | 影响 | 缓解 |
|---|---|---|
| bge-m3 CPU 吞吐低 | 首轮向量化数小时 | 断点续跑、夜间任务、进度可见 |
| 256 token 截断 | 长块尾部语义丢失 | 分块 ≤256；超长滑窗，不提高 `maxLength` |
| 模型 570 MB | 安装包/磁盘压力 | 不随包分发；首启下载/导入；可卸载 |
| 文件监听不可靠 | 漏增量 | 10 分钟定时 + 每日全量对账 |
| 500 条/日额度 | 大库提炼排队数月 | 按 class 优先级；手册只索引不提炼；额度可管理员调整 |
| 飞书 scope/接口变更 | 接入返工 | 以开放平台当前文档为准；适配层隔离 |
| user token 过期 | 同步中断 | 提前刷新；失败暂停不删数据 |
| 冲突语义复杂 | 双向写回丢内容 | 默认不自动；旁车文件；前 10 次人工确认 |
| 旁表膨胀 | 启动变慢 | JSONL 分片 + 定期压缩；只保留活跃文档 |
| 隐私/出境 | 合规风险 | 默认本地；egress 默认关；private 永不出口 |

**未验证项（不得写成已支持）**：

- bge-m3 在目标 Windows 机器上的实际吞吐与内存峰值；
- 飞书 scope 名称、分页上限、`obj_edit_time` 的刷新粒度；
- IMA 官方 Agent 接口的稳定性与配额（本期不接）；
- Obsidian 27124 端口冲突场景（仅影响未来 MCP 挂载，不影响 P1 文件扫描）；
- Notion Remote MCP 的 OAuth 细节（P4 启动时冻结；不阻塞 P1）。

---

## 12. 待确认（不阻塞 P1）

| # | 问题 | 建议默认 |
|---|---|---|
| 1 | `knowledge/` 是否允许用户改路径 | 跟随数据根，不单独配置 |
| 2 | 手册类是否也做 chunk 向量 | 做（可检索），但不产记忆条目 |
| 3 | 冲突旁车文件放哪 | `<vault>/.memagent-conflicts/`，P6 才启用 |
| 4 | 模型分发方式 | 首启下载/导入，二选一 |
| 5 | 写回范围 | 仅 frontmatter + 标记块 |
| 6 | Notion/飞书首扫范围 | 用户勾选的页面/空间，不默认全工作区/全租户 |

---

## 13. 全自动实施可行性（2026-12-14 用户口径）

> 结论：**可行，但“全自动”应定义为“无人逐篇操作、异常才找人”，不是“零人工”。** 读方向可以无人值守；双向写回必须保留破坏性闸门。

### 13.1 三层边界

| 层 | 自动化目标 | 仍需人工 | 判定 |
|---|---|---|---|
| 读：Obsidian 本地扫描/解析/增量/删除 | 首次选源后无人值守；10 分钟增量 + 每日对账 | 首次选 vault、分类白名单 | 高 |
| 读：Notion / 飞书 | OAuth 后定时增量 | OAuth、租户/页面授权、token 过期重授权 | 中高 |
| 读：IMA | 先验证官方接口；否则导出/上传 | 接口核实、导出动作 | 中低 |
| 写：Obsidian 标记块 | 白名单文档自动写回 | 前 10 次、冲突、删除 | 中 |
| 写：云知识库 | 限速、重试、回读 | 权限、冲突、限流、删除 | 中低 |
| 实施：代码/测试/扫描 | Agent 可端到端完成 P1/P2 | 凭证、策略、模型文件 | 高（仅 P1/P2） |

### 13.2 最小人工闸门（只保留 5 个）

1. 首次选源与 include/exclude；
2. OAuth / 租户或页面授权；
3. `private` / egress 白名单；
4. 删除、写回前 10 次、冲突裁决；
5. 模型 / LLM 就绪与降级确认。

其余全部进异常队列（`quote_miss` / `permission_denied` / `oversize` / `offline` / `writeback_verify_failed`），按周处理，不按文档处理。

### 13.3 推荐顺序与工期

- **第一版：P1 + P2**（Obsidian 只读 + 全量向量 + hybrid），13–17 人日；含测试目标 3–4 周。
- **第二版：P3** egress preview/confirm（3–4 人日），默认关闭，不自动写回。
- **第三版：P4** Notion 只读（5–7 人日）：官方 Remote MCP + OAuth；复用 `document/chunk`，只开只读工具。
- **第四版：P5** 飞书只读（7–10 人日）：user OAuth + 知识库树；权限模型更复杂，放在 Notion 之后。
- **第五版：P6** 双向同步（10–15 人日）；只写 frontmatter / 标记块，前 10 次人工确认，冲突不静默择一。
- **IMA 单列 P7**：先验证接口与配额；未验证前不排工期承诺。

### 13.4 自动化验收（新增）

| # | 判据 |
|---|---|
| A1 | 1 万文件首扫 ≤5 分钟；100 文件变更 ≤30 秒 |
| A2 | 连续 7 天无人值守，增量/对账 0 漏、0 重复 |
| A3 | `private` 0 chunk / 0 向量 / 0 egress；`memagent:false` 0 入库 |
| A4 | 异常队列可解释：每条有 `source` / `error` / `next_action`，无静默失败 |
| A5 | 写回前 10 次人工确认；冲突 100% 进待裁决，无静默覆盖 |
| A6 | 任一写回可 undo；30 天回收站可恢复 |
| A7 | 首版不承诺双向；`egress` 默认 deny，开启需显式配置 |

### 13.5 实施边界

- **P1/P2 不需要任何云凭证**，可由 Agent 端到端实现；用户只需给 vault 路径 + 一次入库确认。
- **P4/P5/P6 不能“全自动实施”**：OAuth 同意、租户管理员审批、删除/写回策略必须由人完成一次。
- 当前 `bge-m3-int8` 模型已在本机；换机时模型导入/下载是人工闸门，不能假装已就绪。
- 第二数据源顺序已定：**P4 Notion 只读 → P5 飞书只读 → P6 双向**；IMA 单列 P7。P4 的 OAuth 仍需用户授权一次。

---

## 附录 A：P1 测试夹具

1. 普通决策笔记（H1/H2/列表/代码块）。
2. 事故复盘（六项齐全）。
3. 事故复盘（缺 3 项，应降级为摘要）。
4. 手册（应只索引不提炼）。
5. 过程记录（应只出 1 条 context）。
6. 草稿（应跳过）。
7. `sensitivity: private`（应 0 chunk/0 向量）。
8. `memagent: false`（应跳过）。
9. 重命名（同 hash，doc_id 不变）。
10. 移动目录（同 hash，path 更新）。
11. 删除 7 天内恢复（同 doc_id）。
12. 删除 30 天后清除（chunk/向量消失，Memory 仍在）。
13. 非 UTF-8（应 `bad_encoding`）。
14. 2 MiB 以上（应 `oversize`）。
15. 代码块内 `#tag`/`[[link]]`（不应被解析）。
16. 假引句（应 `quote_miss`）。
17. 重复标题（路径优先）。
18. 嵌套 vault（应警告）。
19. 大小写重名（应不重复建 doc）。
20. 读取中修改（应 `changed_during_read`）。

## 附录 B：错误码

| 码 | 含义 | 处置 |
|---|---|---|
| `kb_bad_encoding` | 非 UTF-8/解码失败 | 跳过、记状态 |
| `kb_oversize` | 超过 2 MiB | 跳过或截断（可配） |
| `kb_quote_miss` | 引句不在原文 | 拒绝该条 |
| `kb_template_incomplete` | 事故模板不足 4 项 | 降级为摘要 |
| `kb_private_excluded` | 命中 private | 不入库 |
| `kb_permission_denied` | 飞书 403 | 标状态、延后重试 |
| `kb_auth_expired` | token 过期 | 暂停 source |
| `kb_vector_model_missing` | 模型未就绪 | 降级 hash，提示导入 |
| `kb_egress_blocked` | 出站被策略拦截 | 审计、提示 |
| `kb_conflict_open` | 冲突待裁决 | 暂停该文档写回 |

## 附录 C：公开依据

- Obsidian Local REST API（内置 MCP）：`https://github.com/coddingtonbear/obsidian-local-rest-api`
- mcp-obsidian（stdio 适配）：`https://github.com/MarkusPfundstein/mcp-obsidian`
- Notion 官方 Remote MCP：`https://developers.notion.com/guides/mcp/get-started-with-mcp`（`https://mcp.notion.com/mcp`）
- Notion MCP 官方仓库（自托管已弃用）：`https://github.com/makenotion/notion-mcp-server`
- 飞书官方 OpenAPI MCP：`https://github.com/larksuite/lark-openapi-mcp`
- 飞书文档 ↔ Markdown 导出：`https://github.com/leemysw/feishu-docx`
- 腾讯 WeKnora（知识库 MCP 形态参考）：`https://github.com/Tencent/WeKnora`
- IMA 社区实现（本期不接，仅备注）：`https://github.com/wangjianghu/ima-note-mcp`、`https://github.com/highkay/tencent-ima-copilot-mcp`

## 附录 D：A/B 基线（2026-12-14）

### D.1 方法

- 20 条人工改写查询，每条对应 1 条已知目标 Memory；查询尽量避开目标原文的独有词，用来测“语义改写”而非关键词命中。
- 候选集：`hardFilter` 通过且带 `embedding` 的 9,190 条；目标全部 `warm`，无冷层/已删行。
- 三路同候选集、同 `scoreMemory`，只换相关度来源：
  1. **hash**：`embedSync(query,1024)` 对 `Memory.embedding`；
  2. **dense**：bge-m3-int8（`maxLength=256`）query 向量对 `dense-vectors.sqlite.db` 文档向量；
  3. **rrf**：生产 `hybridRelevance`（`per_route=24`、`rrf_k=60`、`top_k=14`），dense + 词法两路；词法路用 query token 覆盖率近似生产 sparse，未接 cross-encoder、未开 MMR。
- 单次运行，无置信区间；结论只用于方向判断，不作为 P2 验收阈值。

### D.2 结果

| 指标 | hash 单路（关） | dense 单路 | RRF（开） |
|---|---|---|---|
| hit@1 | 20% | 15% | **35%** |
| hit@5 | 35% | 40% | **65%** |
| hit@10 | 35% | 45% | **75%** |
| MRR | 0.289 | 0.251 | **0.506** |

- top-10 重合率 0.60：开/关有 40% 结果不同，不是“只调了顺序”。
- RRF 相对 hash：10 条改善、4 条变差、6 条不变。

### D.3 读法

1. **语义路单独用并不稳**：dense 的 hit@1 和 MRR 都低于 hash；收益来自 dense 与词法互补的 RRF，而不是“换成 bge-m3 就变好”。
2. **RRF 把 hit@10 翻倍**（20 条 35%→75%），但 4/20 变差；50 条复测显示 `per_route=48` 并未消除这 4 条（见 D.4）。瓶颈是最终 top14 截断与单路候选质量，不是单纯 `per_route` 太小；先做“未入融合名单”的兜底或扩 `top_k`，再考虑 reranker。
3. **不能直接外推到 KB**：本轮是 Memory 整条正文、256 token 截断；KB 是 256/64 chunk，分布不同，P2 建好 `kb_chunk_vec` 后必须用同一套 20 条复测。
4. **hash 必须保留兜底**：dense 单路退步说明“去掉 hash”会丢 top-1；模型缺失/降级时仍应走 hash。

### D.4 复测建议

### D.4 50 条复测（2026-12-14）

在原 20 条基础上新增 30 条（共 50 条，目标全部 `warm`，候选 9,190）。同一方法跑 `per_route=24` 与 `48`：

| 指标 | hash 单路 | dense 单路 | RRF-24 | RRF-48 |
|---|---|---|---|---|
| hit@1 | 22% | 12% | 42% | **48%** |
| hit@5 | 36% | 28% | 64% | **66%** |
| hit@10 | 38% | 40% | **74%** | **74%** |
| MRR | 0.281 | 0.208 | 0.530 | **0.567** |

- 改善/变差：RRF-24 为 28/9，RRF-48 仍为 28/9；top-10 重合 0.59。
- 4 条回退**没有消失**：
  - #8 153→731（纯 dense 124、sparse 12；`top_k=48` 时回到前 30，D.5 复算 28）
  - #11 616→1060（纯 dense 148、sparse 248）
  - #12 250→1204（纯 dense 46、sparse 157）
  - #20 61→3132（纯 dense 154、sparse 95）
- `per_route=48` 只带来 hit@1 +6pp、hit@5 +2pp、MRR +0.037，hit@10 不变。
- 结论：瓶颈不只是 `per_route`，而是**最终 `top_k=14` 截断 + 单路候选质量**。4 条里只有 #8 能靠 `top_k=48` 恢复，另外 3 条仍不在融合名单。
- 下一步优先级：① 把未入 RRF 名单的 hash/词法 TopN 并回候选（兜底）；② 扩 `top_k` 到 48；③ 再上 bge-reranker，否则只是对已漏掉的目标重排。

### D.5 并回候选离线对照（2026-12-14）

只针对 D.4 的 4 条回退，保持只读。三路 RRF：dense、sparse、hash，权重 `1 / 1 / 0.5`，`rrf_k=60`，最终 `top_k=48`；N 为每路并回条数。

| # | hash 名次（纯余弦） | dense 名次 | sparse 名次 | RRF-48 + top_k48 | 并回 N=48 | 并回 N=192 | 并回 N=256 |
|---|---|---|---|---|---|---|---|
| 8 | 3605 | 124 | 12 | 28 | 35 | **11** | **11** |
| 11 | 2930 | 148 | 248 | 1128 | 1175 | 259 | **125** |
| 12 | 1045 | 46 | 157 | 83 | 83 | **19** | **19** |
| 20 | 93 | 154 | 95 | 3170 | 3208 | **35** | **37** |

读法：

1. **N=48 基本无效**：#11/#20 仍在千名外；#12 不变；#8 还略降。
2. **N=192/256 明显把目标拉回可重排区间**：4 条分别到 11 / 125 / 19 / 35 名，全部进入 top128；但**没有一条进入 top10**。真正起作用的是把 dense/sparse 的 N 扩到 256；hash 路（权重 0.5）对 4 条帮助有限，因为纯 hash 名次在 93–3605。
3. **并回是必要条件，不是充分条件**：它解决“目标被 731/3132 这种死名次丢掉”，但不解决最终排序。
4. **reranker 建议**：值得上，但只做 **top128 有界重排**（不是全库）；在 12 万 chunk 规模下，重排 128 条仍可控。当前 rerank 默认关闭、未接 cross-encoder，属于新增工作；若不做 reranker，就必须接受这 4 条进不了 top10 的事实，不能宣称“并回后已修复”。

**建议的 P2 顺序**：先实现并回 N=256 + `top_k=48`（兜底），再用 bge-reranker 对 top128 做 A/B；验收用 50 条全量，要求 hit@10 提升且 MRR 不退。

### D.6 并回 N=256 全量 50 条（2026-12-14）

同一批 50 条、9,198 候选；并回只收正分候选（dense/sparse/hash 各 Top256），三路权重 `1/1/0.5`，`rrf_k=60`，`top_k=48`。

| 指标 | hash 单路 | RRF-24 | RRF-48 | 并回 N=256 |
|---|---|---|---|---|
| hit@1 | 22% | 42% | **48%** | 44% |
| hit@5 | 36% | 64% | 66% | **72%** |
| hit@10 | 38% | 74% | 74% | **78%** |
| MRR | 0.281 | 0.530 | 0.573 | **0.573** |

- 相对 hash：37 条改善、0 条变差；top-10 重合 0.41。
- 相对 RRF-48：hit@10 +4pp、hit@5 +6pp、MRR 持平、hit@1 −4pp。
- 4 条回退：
  - #8 153→**7**（已进 top10）
  - #12 250→**31/32**（top128 内，未进 top10）
  - #20 61→**33**（top128 内，未进 top10）
  - #11 615→**130–220**（两次实现口径差，始终在 top128 边缘/之外）

**reranker 决策**：

1. 并回 N=256 已把 hit@10 从 74% 提到 78%，但 top-1 反而降 4pp；它解决“死名次”，不解决最终排序。
2. **top128 重排的天花板约 82%**：只能覆盖 #12/#20；#11 在 130–220，top128 看不到。
3. 若目标是救回 #11，需 **top256 重排**；理论天花板约 84%，但延迟/成本更高。
4. 当前 rerank 默认关闭、未接 cross-encoder，属于新增工作。**建议先做 top256 的 50 条 A/B，再决定是否默认开启**；只做 top128 则接受 #11 继续缺失。
5. 若暂不接 reranker，并回 N=256 可作为兜底上线，但不得宣称 4 条已全部修复。

### D.7 top256 reranker A/B：阻塞与前置条件（2026-12-14）

**阻塞事实**：本机只有 `models/bge-m3-int8`，没有 `bge-reranker-v2-m3` 或任何 cross-encoder ONNX；`DEFAULT_RERANK_CONFIG.enabled=false`，代码里只有 `RerankProvider` 接口，没有可执行的 reranker 实现。因此**无法在不新增模型/运行器的前提下做真实 top256 A/B**；不做 oracle 冒充。

**已有上限数据**（来自 D.6，不是 reranker 实测）：

- 并回 N=256：hit@10 78%、MRR 0.573。
- 4 条： #8 第 7（已进 top10）；#12 第 31/32；#20 第 33；#11 第 130–220。
- #12/#20/#11 都在 top256 内；完美 top256 重排理论上可到 **42/50 = 84%**，MRR 可维持或略升。

**决策**：目标 `hit@10 ≥84%` 等于“必须把 #11/#12/#20 三条全部救回”，零余量，不适合作为真实模型的上线门槛。当前**不建议直接接 bge-reranker**：

1. 先补模型与运行器：提供 `bge-reranker-v2-m3` ONNX int8 本地路径，或明确授权下载；用临时 harness 跑 50 条，不碰产品代码。
2. 或先修上游 `scoreMemory` 四分量（记忆 [4]：dense 序在 76.9%–92.3% 召回中被改写），再上重排；否则 reranker 只是在被污染的顺序上重排。
3. 若只做 top128：理论上限约 82%，达不到 84%，只能接受 #11 缺失。

**可接受的替代验收**：top256 实测 hit@10 ≥82% 且 MRR ≥0.573，再评估是否值得为最后 1–2 条付重排成本。

### D.8 scoreMemory 权重降权复测（2026-12-14）

方法：同一批 50 条、并回 N=256 / `top_k=48`、同一 `rel`；只改 `scoreMemory` 的权重与形状。

- `W0`：`w_f=.35 / w_i=.30 / w_c=.15 / w_a=.20`
- `W1`：`w_f=.35 / w_i=.15 / w_c=.15 / w_a=.10`
- 当前形状 `δ=0.10`；旧形状 `δ=1`（`gate_delta=1`，回到乘性主权重）。

| 形状 / 权重 | hit@1 | hit@5 | hit@10 | MRR |
|---|---|---|---|---|
| δ=0.10 / W0 | 44% | 72% | 78% | 0.573 |
| δ=0.10 / W1 | 44% | 72% | 78% | 0.574 |
| δ=1 / W0 | 46% | 78% | **84%** | 0.600 |
| δ=1 / W1 | 46% | 78% | **84%** | **0.615** |

4 条名次（δ=.10/W0 → δ=.10/W1 → δ=1/W0 → δ=1/W1）：

- #8：7 → 7 → 5 → 6
- #11：220 → 216 → 103 → 117
- #12：32 → 31 → 16 → **10**
- #20：25 → 24 → 14 → **11**

读法：

1. **权重降权在当前形状下几乎无感**：78%→78%、0.573→0.574；4 条只移动 1–4 名。因为 `δ=0.10` 已把四分量压成 `0.9–1.0` 的乘性微调（最大 10%），`w_i/w_a` 再降也几乎改不了排序。
2. **84% 是旧形状 `δ=1` 带来的，不是权重本身**：δ=1/W1 达 84%/0.615；W1 只把 MRR 从 0.600 拉到 0.615，并让 #12/#20 进 top10。
3. **不能据此回退 gate**：50 条目标是人工选定的 warm 记忆，可能高估 importance/access 收益；这与 2026-12-05 在 224 条真实埋点上“元数据改写 76.9%–92.3% 排序”的结论冲突。
4. **reranker 决策不变**：权重路线没把当前形状抬到 82%，不接 reranker；先拿 224+ 条真实查询复测 `δ=1` vs `δ=0.10`，确认形状回退是否真的成立，再谈 top256 重排。

### D.9 224 条真实 query 复测：δ=1 是形状回退还是样本偏差（2026-12-14）

审计口径：SQLite `audit` 表 `action='recall'` 共 10,484 条；`mems_detail` 有效（`len>=3`）9,810 条、去重后 1,530 个真实 query。**账本只存候选元组 `[mem_id, rel, f, imp, conf, boost]`，没有人工 target 标签**，因此不能直接复算 hit@10；本节改用「同一 query 内 `rel` 最高的候选」作语义序基准，衡量两种形状是否把它挤出原位。

原 224 条的抽样脚本/seed 未落盘；本次按记忆里的 130 dense 构成重建：130 条 `dense-bge-m3` + 94 条其他，按 query 去重、取最近一次，并排除本轮实验自身的元查询（`bge-reranker`/`scoreMemory`/`hit@10`/`KB-MOUNT` 等）。另做两组抽样敏感性。

| 224 抽样 | δ=.10 语义 top1 保留 | δ=1 语义 top1 保留 | δ=.10 语义 top3 保留 | δ=1 语义 top3 保留 | top1 被改动 |
|---|---|---|---|---|---|
| 最近 224 条 | 87.9% | 38.4% | 71.0% | 37.5% | 120/224 |
| 130 dense + 94 其他（主口径） | **86.2%** | **42.4%** | **77.2%** | **41.1%** | **109/224** |
| 同构成随机抽 | 87.9% | 40.6% | 83.9% | 35.3% | 118/224 |

主口径补充：语义 top1 的平均名次 δ=.10 为 1.18、δ=1 为 2.28；最差名次 3 vs 8。系数极差/rel 极差中位数 δ=.10 为 **0.284**、δ=1 为 **2.820**（rel 极差中位 0.088）——δ=1 下元数据扰动约为 rel 信号的 2.8 倍，δ=.10 下只有 0.28 倍。

读法：

1. **δ=1 在真实 query 上不是普遍增益**：三组抽样都把语义 top1 保留率从 86–88% 打到 38–42%，近一半 query 的 top1 被元数据换掉。
2. **50 条上的 84% 更可能是 warm 目标偏差**：那 50 条目标都是高 importance/高 access 的 warm 记忆，δ=1 的元数据权重正好把它们抬进 top10；换到真实 query 分布，同一形状会大量压掉语义最相关项。
3. **不能据此回退 gate**：δ=.10 的 0.284 信噪比与既有 224 条诊断（元数据改写 76.9%–92.3%）同向；回退 δ=1 会重新引入该问题。
4. **reranker 仍不接**：224 条真实账本无人工标签，无法证明 reranker 能把当前 78% 抬到 82%；且 `bge-reranker-v2-m3` 模型仍缺。下一步应是补一份带人工 target 的真实 query 集，而不是用无标签账本或 warm 样本做上线决策。
