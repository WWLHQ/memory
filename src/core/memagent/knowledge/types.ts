// 知识库接入（KB-MOUNT v1）实体、状态机与常量。
// 真源：specs/tasks/KB-MOUNT-v1.md §2.1（实体）、§2.2（状态机）、§2.3（ID 与哈希）。
// 纪律（§1.2）：旁表只存索引与出处，Memory 主表是唯一账本；删掉旁表最多丢索引，不丢已写入的记忆条目。

/** 解析规则版本（§3.3.1）：解析逻辑升级时 +1，用于判断是否需要重解析 */
export const KB_PARSER_V = 'kb-obsidian-v1';
/** 分块规则版本（§3.3.2）：256 tokens / 重叠 64，不超过 bge-m3 maxLength=256 */
export const KB_CHUNKER_V = 'kb-chunk-v1';
/** 拆条规则版本（§3.3.3 layer_specs.L1） */
export const KB_SPLIT_V = 'kb-split-v1';

/** 分块硬参数（§0.2 已定参数，不得随意调整） */
export const KB_CHUNK_TOKENS = 256;
export const KB_CHUNK_OVERLAP = 64;
/** 单文档拆条上限（§0.2）：只限记忆条目，不限 chunk 数 */
export const KB_MAX_ITEMS_PER_DOC = 12;
/** 删除宽限与清除周期（§0.2） */
export const KB_MISSING_GRACE_DAYS = 7;
export const KB_PURGE_AFTER_DAYS = 30;
export const KB_TOMBSTONE_DAYS = 90;
/** 单文件上限 2 MiB（§3.1） */
export const KB_MAX_FILE_BYTES = 2 * 1024 * 1024;

/**
 * document.status（§2.2）。
 * 主干：active → missing → deleted → purged；missing 可回 active（文件恢复）。
 * 旁支为排除类状态，不参与后续扫描重试（除 excluded_* 由 frontmatter 变更可回到 active）。
 * `draft` 取自 §3.1 的跳过表（草稿默认不勾），§2.2 未列但必须能落地。
 */
export type DocumentStatus =
  | 'active'
  | 'missing'
  | 'deleted'
  | 'purged'
  | 'excluded_private'
  | 'excluded_optout'
  | 'permission_denied'
  | 'unsupported'
  | 'oversize'
  | 'bad_encoding'
  | 'offline'
  | 'empty'
  | 'draft';

/** chunk.vector_status（§2.2）：只有 ready 参与向量召回 */
export type VectorStatus = 'pending' | 'ready' | 'failed' | 'skipped';

/** item.gate_status（§2.2）：不合格 rejected；来源删除/大改后 stale */
export type ItemGateStatus = 'candidate' | 'validated' | 'written' | 'rejected' | 'stale';

/** conflict.status（§2.2，P6 使用；P1 只建类型不产数据） */
export type ConflictStatus =
  | 'open'
  | 'resolved_local'
  | 'resolved_external'
  | 'resolved_merge'
  | 'ignored';

/** 文档分类白名单（§3.4）：规范决策 / 事故复盘 / 手册参考 / 过程记录 / 草稿 */
export type DocumentClass = 'spec' | 'postmortem' | 'manual' | 'note' | 'draft';

/** 敏感级（§3.3.1）：缺省 team；private 不入 chunk、不入向量、不出站（§2.4 不变量 3） */
export type Sensitivity = 'team' | 'private';

/** 记忆类别（与 Memory.category 对齐，§3.3.3 类别映射） */
export type KbCategory = 'decision' | 'pitfall' | 'fact' | 'insight' | 'preference' | 'context';

/** 接入源种类；P1 只有 obsidian，P4/P5 预留 */
export type SourceKind = 'obsidian' | 'notion' | 'feishu' | 'ima';

/** 出站模式（§5.1）：先预览、再确认、后自动；默认 deny */
export type EgressMode = 'preview' | 'confirm' | 'auto';

/** 接入源策略：分类白名单 + 是否收 .txt + 只读锁（只读恒真，不可关） */
export interface SourcePolicy {
  /** 勾选的文档分类；草稿默认不勾（§3.2 第 2 步） */
  classes: DocumentClass[];
  /** .txt 可选，默认关（§3.1 包含范围） */
  includeTxt: boolean;
  /** 只读锁：契约上恒 true，UI 不可关闭（§3.2 第 4 步） */
  readOnly: true;
  /** 出站开关，默认 deny（§5.2）；P1 恒 deny */
  egress: EgressMode | 'deny';
}

/** 接入源（§2.1）：一个 vault / 一个飞书空间 = 一个 source */
export interface KbSource {
  /** `obsidian:<vault_uuid>`｜`feishu:<tenant_key>:<space_id>`（§2.3，不随路径变化） */
  source_id: string;
  kind: SourceKind;
  /** 绝对路径（obsidian 为 vault 根） */
  root: string;
  /** 凭据引用（P1 为空；P4/P5 指向 keys/ 下的条目名，不存明文） */
  auth_ref: string | null;
  include: string[];
  exclude: string[];
  policy: SourcePolicy;
  /** 增量游标：`last_commit_seq + path`（§3.6 第 5 条） */
  cursor: { last_commit_seq: number; path: string | null; scanned_at: number | null };
  enabled: boolean;
  /** 首次接入生成的稳定标识（obsidian 为 vault_uuid） */
  created_at: number;
}

/** 文档目录项（§2.1 / §3.3.1） */
export interface KbDocument {
  doc_id: string;
  source_id: string;
  /** obsidian 为相对路径（统一 `/`）；飞书为 `space_id:node_token` */
  external_id: string;
  /** 当前相对路径；重命名只改这里 */
  path: string;
  title: string;
  class: DocumentClass;
  project_id: string;
  category_hint: string | null;
  sensitivity: Sensitivity;
  /** 规范化正文 SHA-256（去 BOM、CRLF→LF、行尾空白去重） */
  content_hash: string;
  /** 快路径版本号 `mtime_ms-size` */
  rev: string;
  size: number;
  mtime_ms: number;
  status: DocumentStatus;
  /** 连续全量扫描缺失次数，达 2 次或首缺满 7 天转 deleted（§3.7） */
  missing_count: number;
  first_seen_at: number;
  last_seen_at: number;
  deleted_at: number | null;
  /** 彻底清除时间点（deleted_at + 30 天） */
  purge_after: number | null;
  parser_v: string;
}

/** 分块（§2.1 / §3.3.2） */
export interface KbChunk {
  chunk_id: string;
  doc_id: string;
  ordinal: number;
  heading_path: string;
  heading_level: 1 | 2 | 3;
  text: string;
  text_hash: string;
  token_count: number;
  /** token 计数来源（§4.2）：模型未就绪时为 estimate，接入 bge-m3 tokenizer 后为 tokenizer */
  token_count_src?: 'estimate' | 'tokenizer';
  chunker_v: string;
  vector_status: VectorStatus;
  vector_model: string | null;
  vector_dim: number | null;
  vec_offset: number | null;
}

/** 提炼候选（§2.1 / §3.3.3） */
export interface KbItem {
  item_id: string;
  doc_id: string;
  chunk_id: string | null;
  /** 结论句 ≤120 字；不是原文 */
  conclusion: string;
  reason: string;
  conditions: string;
  /** 原文引句 ≤200 字；必须逐字命中（§3.5 引句硬门） */
  quote: string;
  heading_path: string;
  category: KbCategory;
  confidence: number;
  item_hash: string;
  gate_status: ItemGateStatus;
  reject_reason: string | null;
  mem_id: string | null;
}

/** 双链与目录关系（§2.1） */
export interface KbLink {
  from_doc: string;
  to: string;
  kind: 'wikilink' | 'embed' | 'parent';
  resolved: boolean;
}

/** 删除墓碑（§2.1）：留 90 天 */
export interface KbTombstone {
  entity: 'document' | 'chunk' | 'item';
  id: string;
  deleted_at: number;
  reason: string;
  purge_after: number;
}

/** 冲突（§2.1，P6） */
export interface KbConflict {
  conflict_id: string;
  doc_id: string;
  kind: string;
  local_rev: string;
  external_rev: string;
  base_rev: string | null;
  status: ConflictStatus;
  created_at: number;
}

/** 出站任务（§2.1 / §5，P3） */
export interface KbEgressJob {
  job_id: string;
  target: string;
  items: string[];
  mode: EgressMode;
  status: 'planned' | 'confirmed' | 'applied' | 'rolled_back' | 'failed';
  confirm_token: string | null;
  audit_id: string | null;
}

/** 扫描批次统计（供 UI 试扫展示与审计） */
export interface KbScanStats {
  scanned: number;
  added: number;
  changed: number;
  unchanged: number;
  renamed: number;
  missing: number;
  deleted: number;
  /** 排除原因分布：状态 → 文件数（§3.2 第 5 步「排除原因分布」） */
  excluded: Partial<Record<DocumentStatus, number>>;
  chunks: number;
  items_candidate: number;
  items_rejected: number;
  duration_ms: number;
}

/** 扫描游标与锁（§1.3 state.json） */
export interface KbScanState {
  /** 已提交批次号，只随成功批次前进（§2.4 不变量 4） */
  last_commit_seq: number;
  /** 最近一次成功扫描时间 */
  last_scan_at: number | null;
  /** 锁：pid + 取得时间，30 分钟过期（§3.6 第 6 条） */
  lock: { pid: number; acquired_at: number } | null;
  /** 最近一次扫描统计 */
  last_stats: KbScanStats | null;
}

/** 旁表汇总（内存态） */
export interface KbCatalog {
  sources: KbSource[];
  documents: Map<string, KbDocument>;
  state: KbScanState;
}
