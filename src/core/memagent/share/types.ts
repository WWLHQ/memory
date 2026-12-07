// 跨 Agent 共享投影（agent-memory-share）的契约类型。
// 硬边界：共享目录是 memories.db.json 的**派生投影**，不是第二真源；
// 本文件只放类型 / 常量 / 错误码，零 IO、零副作用，便于被主进程与 MCP 两侧同时引用。

export const SHARE_SCHEMA = {
  config: 'memagent.share.config.v1',
  state: 'memagent.share.state.v1',
  manifest: 'memagent.share.manifest.v1',
} as const;

export type ShareSensitivity = 'public' | 'team' | 'private';

/** 渲染目标：FACT.md 有稳定度门槛，kb/memory 没有 */
export type ShareTarget = 'fact' | 'kb' | 'memory' | 'user' | 'tools';

export type ShareExcludeReason =
  | 'l0'
  | 'private'
  | 'unconfirmed'
  | 'low_stability'
  | 'sensitivity_private'
  | 'expired'
  | 'disabled';

export type ShareDecision =
  | { include: true }
  | { include: false; reason: ShareExcludeReason };

export const SHARE_ERROR_CODES = [
  'E_SHARE_DISABLED',
  'E_SHARE_NOT_EXPORTED',
  'E_SHARE_MANIFEST_STALE',
  'E_SHARE_REDACT_BLOCKED',
  'E_SHARE_SECRET_BLOCKED',
  'E_SHARE_INJECTION_BLOCKED',
  'E_SHARE_CONFLICT',
  'E_SHARE_CHECKSUM_MISMATCH',
  'E_SHARE_BUDGET_EXCEEDED',
  'E_SHARE_RULE_TARGET_FORBIDDEN',
  'E_SHARE_RULE_BUDGET',
  'E_SHARE_IMPORT_DISABLED',
  'E_SHARE_SCOPE_DENIED',
] as const;

export type ShareErrorCode = (typeof SHARE_ERROR_CODES)[number];

/** 与 specs/tasks/AGENT-MEMORY-SHARE.md §15.4 常量表保持一致 */
export const SHARE_LIMITS = {
  /** share_read 单次返回上限，对齐 recallPrelude.MAX_PRELUDE_CHARS */
  readMaxChars: 6000,
  /** 进 FACT.md 的最低稳定度（天） */
  factMinStabilityDays: 180,
  /** 规则块体积上限 */
  ruleBlockMaxChars: 4000,
  /** AGENTS.md 总长红线：超过会被宿主整份跳过 */
  agentsMdMaxChars: 40000,
  /** 单文件注入拦截率超过该值 → 整文件降级为 stats-only */
  injectionDegradeRatio: 0.05,
} as const;

export interface ShareRetentionConfig {
  episodic_days: number;
  archive_revs: number;
  journal_max_bytes: number;
}

export interface ShareLimitsConfig {
  max_file_bytes: number;
  max_total_bytes: number;
  max_episodes_per_day: number;
}

export interface ShareRuleTarget {
  path: string;
  kind: 'project';
}

export interface ShareRulesConfig {
  enabled: boolean;
  targets: ShareRuleTarget[];
  max_block_chars: number;
}

export interface ShareImportConfig {
  enabled: boolean;
  require_checksums: boolean;
}

export interface ShareConfig {
  schema: typeof SHARE_SCHEMA.config;
  enabled: boolean;
  auto_export: 'off' | 'share_only' | 'all';
  retention: ShareRetentionConfig;
  limits: ShareLimitsConfig;
  rules: ShareRulesConfig;
  import: ShareImportConfig;
}

/** 默认关闭：enabled=false 时不建目录、不写文件、不注册自动导出 → 既有行为逐字节不变 */
export const DEFAULT_SHARE_CONFIG: ShareConfig = {
  schema: SHARE_SCHEMA.config,
  enabled: false,
  auto_export: 'share_only',
  retention: { episodic_days: 14, archive_revs: 5, journal_max_bytes: 1048576 },
  limits: { max_file_bytes: 262144, max_total_bytes: 2097152, max_episodes_per_day: 40 },
  rules: { enabled: false, targets: [], max_block_chars: SHARE_LIMITS.ruleBlockMaxChars },
  import: { enabled: false, require_checksums: true },
};

export interface ShareFileState {
  sha256: string;
  bytes: number;
  count: number;
}

export interface ShareRuleState {
  rev: number;
  block_hash: string;
  backup?: string;
}

/** 机器状态：可丢、可重建；重建时 rev 取 manifest，绝不倒退 */
export interface ShareState {
  schema: typeof SHARE_SCHEMA.state;
  rev: number;
  last_export_at: number | null;
  last_mode: 'full' | 'incremental' | null;
  source_digest: string | null;
  files: Record<string, ShareFileState>;
  rules: Record<string, ShareRuleState>;
  last_error: string | null;
}

export type ShareWriteMode =
  | 'generated'
  | 'static'
  | 'append'
  | 'rotating'
  | 'brief'
  | 'stats';

export interface ShareFileReceipt {
  path: string;
  bytes: number;
  sha256: string;
  count?: number;
  write_mode?: ShareWriteMode;
  stale?: boolean;
}

export type ShareGateState = 'pass' | 'degraded' | 'blocked';

export interface ShareManifest {
  schema: typeof SHARE_SCHEMA.manifest;
  rev: number;
  generated_at: number;
  generated_at_iso: string;
  source: { memory_count: number; selected: number; audit_tail: number };
  selection: { excluded: number; reasons: Partial<Record<ShareExcludeReason, number>> };
  files: ShareFileReceipt[];
  /** 如实标注降级项（如 MCP 侧无个人上下文 → USER.md） */
  degraded: string[];
  rules: { applied_rev: number | null; targets: string[] };
  gates: { sanitize: ShareGateState; secret_scan: ShareGateState; injection_scan: ShareGateState };
}

export interface ShareStatus {
  enabled: boolean;
  root: string;
  rev: number | null;
  last_export_at: number | null;
  last_mode: 'full' | 'incremental' | null;
  degraded: string[];
  drifted: boolean;
  last_error: string | null;
  /** 上次导出的排除原因分布（只计数，不含正文） */
  excluded: Partial<Record<ShareExcludeReason, number>>;
  files: ShareFileReceipt[];
}

export interface ShareExportResult {
  ok: boolean;
  rev: number;
  mode: 'full' | 'incremental';
  dry_run: boolean;
  changed: ShareFileReceipt[];
  unchanged: string[];
  bytes: number;
  ms: number;
  degraded: string[];
  error?: { code: ShareErrorCode; message: string };
}

export interface ShareReadResult {
  ok: boolean;
  rev: number;
  files: string[];
  chars: number;
  truncated: boolean;
  omitted: string[];
  markdown: string;
  error?: { code: ShareErrorCode; message: string };
}

export type ShareWriteScope = 'fact' | 'decision' | 'preference';
export type ShareWriteAction = 'propose' | 'apply';
export type ShareResolve = 'keep_local' | 'overwrite';

export interface ShareWriteArgs {
  content: string;
  project_id: string;
  scope: ShareWriteScope;
  action?: ShareWriteAction;
  resolve?: ShareResolve;
}

export interface ShareWriteResult {
  ok: boolean;
  action: ShareWriteAction;
  deduped: boolean;
  mem_id: string | null;
  rev_before: number;
  rev_after: number;
  changed: string[];
  diff?: string;
  error?: { code: ShareErrorCode; message: string };
}

export interface ShareImportResult {
  ok: boolean;
  dry_run: boolean;
  accepted: number;
  deduped: number;
  rejected: number;
  conflicts: number;
  excluded: Partial<Record<ShareExcludeReason, number>>;
  error?: { code: ShareErrorCode; message: string };
}

/** 只读适配：会话与个人记忆用结构类型，S0 不与具体 store 耦合 */
export interface ShareSessionLike {
  visibility?: 'private' | 'project' | 'team';
}

export interface SharePersonalLike {
  confirmed?: boolean;
  scope?: string;
  sensitivity?: ShareSensitivity;
}

/** ---------- 派生条目（render 的输入，全部为已脱敏文本） ---------- */

export interface FactEntry {
  mem_id: string;
  project_id: string;
  text: string;
  observed_at: number;
  source: string;
  confidence: number;
  valid_until?: number;
}

export interface KbEntry {
  mem_id: string;
  project_id: string;
  category: 'decision' | 'pitfall' | 'insight' | 'context';
  text: string;
  created_at: number;
}

export interface ProjectEntry {
  project_id: string;
  name: string;
  description: string;
  memory_count: number;
  decision_count: number;
  pinned_count: number;
  last_activity: number;
}

export interface PrefEntry {
  id: string;
  topic: string;
  text: string;
}

export interface ToolEntry {
  name: string;
  text: string;
  observed_at: number;
}

export interface EpisodeEntry {
  session_id: string;
  project_id?: string;
  title: string;
  goal: string;
  decisions: string[];
  pitfalls: string[];
  next_actions: string[];
  last_activity_at: number;
}

export interface EpisodeDay {
  /** YYYY-MM-DD（UTC，确定性） */
  date: string;
  entries: EpisodeEntry[];
}

export interface ConflictPair {
  key: string;
  local_id: string;
  incoming_hash: string;
}

/** 会话来源的结构化视图（由主进程从 SessionStore 映射，避免内核耦合） */
export interface ShareSessionSource {
  session_id: string;
  project_id?: string;
  title?: string;
  visibility?: 'private' | 'project' | 'team';
  last_activity_at: number;
  summary?: {
    goal?: string;
    decisions?: Array<{ text: string }>;
    pitfalls?: string[];
    next_actions?: Array<{ text: string }>;
  } | null;
}

/** 个人记忆的结构化视图（只读；已确认才进 USER.md） */
export interface SharePersonalSource {
  id: string;
  content: string;
  topic?: string;
  state?: 'pending' | 'confirmed' | 'rejected' | string;
  confirmed?: boolean;
  scope?: string;
  sensitivity?: ShareSensitivity;
}

export interface ShareJournalEvent {
  ts: number;
  event: 'export' | 'write' | 'import' | 'conflict' | 'bootstrap';
  rev: number;
  mode?: 'full' | 'incremental';
  files?: string[];
  bytes?: number;
  mem_id?: string;
  reason?: string;
  hash?: string;
}
