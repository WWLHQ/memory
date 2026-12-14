// 双向同步契约（KB-MOUNT v1 §7.1 字段归属 / §7.2 冲突 / §7.3 写回闸门 / §7.5 防环）。
// 三条铁律（与规格一致，不得放宽）：
// 1) 标题、正文、frontmatter 自定义键归属**外部**：本地改写不落盘，只进建议队列（§7.1）；
// 2) 默认**不静默择一**：任何冲突进待裁决并暂停该文档自动写回（§7.2）；
// 3) 前 10 次写回**强制人工确认**，之后才允许同策略无人值守（§7.3 / A5）。
// 本模块只放契约与常量，零 IO、零网络。

/** 字段归属（§7.1 原表逐项落地） */
export type SyncFieldOwner = 'external' | 'local' | 'shared';

/** 字段 → 归属。键为 frontmatter 逻辑名（body/title/tags 为文档结构字段） */
export const FIELD_OWNERSHIP: Readonly<Record<string, SyncFieldOwner>> = {
  title: 'external',
  body: 'external',
  tags: 'shared',
  /** frontmatter 自定义键统一外部所有；`memagent_*` 前缀单独处理（本地） */
  frontmatter: 'external',
  memory: 'local',
  delete: 'shared',
};

/** 本地保留命名空间：只有这个前缀的键允许本地写回（§7.1「memagent_* 除外」） */
export const MEMAGENT_FM_PREFIX = 'memagent_';
/** 本地新增标签前缀（§7.1「本地新增加 local: 前缀」） */
export const LOCAL_TAG_PREFIX = 'local:';
/** 标记块边界（与 P3 egressPlan 同一对，避免两套标记） */
export const SYNC_BLOCK_BEGIN = '<!-- memagent:begin -->';
export const SYNC_BLOCK_END = '<!-- memagent:end -->';
/** 写回来源标记：扫描侧据此判断是不是自己写的（§7.5） */
export const SYNC_WRITEBACK_ORIGIN = 'kb-writeback';
/** 前 N 次写回强制人工确认（§7.3 第 3 条 / A5） */
export const WB_CONFIRM_FIRST_N = 10;
/** 同文档写回节流：10 秒内最多 1 次（§7.5） */
export const WB_QUIET_MS = 10_000;
/** 批量上限：20 条/批（§7.2 / §7.5） */
export const WB_BATCH_LIMIT = 20;

/** 写回任务状态机（§7.3：plan → confirm → apply，失败进补偿） */
export type SyncJobStatus = 'planned' | 'confirmed' | 'applied' | 'verify_failed' | 'undone';

/** 回读校验结果（§7.3 第 5 条） */
export type SyncVerify = 'ok' | 'failed';

/** 单文档同步基线（§7.2 base_rev；§7.5 last_write_hash 防环） */
export interface SyncDocState {
  doc_id: string;
  /** 上次同步时的外部 rev（飞书 obj_edit_time|revision_id、Notion last_edited_time） */
  base_rev: string | null;
  /** 上次同步时的规范化内容 hash = 三方合并的 base（§7.2 基线） */
  base_hash: string | null;
  /** 上次写回写入的内容 hash：扫描侧命中即跳过，防环（§7.5） */
  last_write_hash: string | null;
  last_write_at: number | null;
  /** 累计写回次数（决定是否已过「前 10 次人工确认」） */
  writeback_count: number;
  /** 冲突期间暂停自动写回（§7.2 末条） */
  suspended: boolean;
  suspended_reason: string | null;
}

export function emptyDocState(docId: string): SyncDocState {
  return {
    doc_id: docId,
    base_rev: null,
    base_hash: null,
    last_write_hash: null,
    last_write_at: null,
    writeback_count: 0,
    suspended: false,
    suspended_reason: null,
  };
}

/** 写回任务（§7.3 / §7.6：job_id 是 undo 的唯一入口） */
export interface KbSyncJob {
  job_id: string;
  doc_id: string;
  status: SyncJobStatus;
  /** 写前快照路径（revisions/<doc_id>/，最多 5 版） */
  snapshot: string | null;
  /** 计划文本哈希（confirm 时记录；apply 时复核，防确认后内容被替换） */
  plan_hash: string | null;
  /** 计划时的外部正文 hash（apply 并发保护基线） */
  before_hash: string;
  after_hash: string | null;
  /** 回读校验（写入后重新读目标，重算 hash） */
  verify: SyncVerify | null;
  /** 是否人工确认过（前 10 次必为 true） */
  human_confirmed: boolean;
  created_at: number;
  applied_at: number | null;
  audit_id: string | null;
}

/** 补偿队列条目（§7.3 第 5 条：不回滚已成功项，进补偿） */
export interface SyncCompensation {
  job_id: string;
  doc_id: string;
  reason: string;
  created_at: number;
}

/** 冲突裁决（§7.2：人工选本地/外部/合并，禁止静默择一） */
export type SyncConflictDecision = 'resolved_local' | 'resolved_external' | 'resolved_merge' | 'ignored';

/** 三方合并结果（单字段） */
export interface FieldMerge {
  key: string;
  owner: SyncFieldOwner;
  base: string | null;
  local: string | null;
  external: string | null;
  /** take_external=以外部为准；keep_local=本地命名空间；merged=共享字段合并；suggest=只出建议不落盘 */
  outcome: 'take_external' | 'keep_local' | 'merged' | 'suggest' | 'same';
}

/** 建议项：本地想改外部所有的字段，只登记不写（§7.1） */
export interface SyncSuggestion {
  key: string;
  value: string;
  reason: 'field_owned_by_external' | 'title_locked' | 'frontmatter_locked';
}

/** 合并结果 */
export interface MergeResult {
  /** 是否产生冲突（true 时 text 为 null，调用方必须走 openConflict） */
  conflict: boolean;
  /** 冲突种类：body=正文双改重叠；frontmatter=同一外部键双改 */
  conflictKind: 'body' | 'frontmatter' | null;
  /** 可写回文本（仅 conflict=false 时有值） */
  text: string | null;
  fields: FieldMerge[];
  suggestions: SyncSuggestion[];
  /** 写回是否实际改变了内容（false 表示无需写回，不是冲突） */
  changed: boolean;
}
