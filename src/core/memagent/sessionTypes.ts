// 会话层类型（跨 Agent 会话共享 Phase 1）
//
// 边界（与方案 §5、§12 一致）：
//   · sessions / session_turns 是独立实体，不把完整对话塞进 memories 表；
//   · session_turns.content 只存脱敏后的 L1 文本（SessionStore 落库前强制 sanitizeL1），不是 L0 原文；
//   · 默认可见性 private；共享必须显式升级，MCP 永不返回 L0 原文；
//   · 没有源、没有摘要、没有 LLM 时如实返回 none/heuristic，不伪造。
//
// 本文件只放纯类型与校验，不依赖 node:sqlite / Electron，方便 UI、MCP、采集器共用。

export const SESSION_SUMMARY_SCHEMA_VERSION = 1 as const;

export type SessionVisibility = 'private' | 'project' | 'team';
export type SessionStatus = 'active' | 'idle' | 'closed' | 'error';
export type SessionRole = 'user' | 'assistant';
export type SessionSummarySource = 'llm' | 'heuristic' | 'mixed' | 'none';

export const SESSION_VISIBILITIES: readonly SessionVisibility[] = ['private', 'project', 'team'];
export const SESSION_STATUSES: readonly SessionStatus[] = ['active', 'idle', 'closed', 'error'];
export const SESSION_SUMMARY_SOURCES: readonly SessionSummarySource[] = ['llm', 'heuristic', 'mixed', 'none'];

/** 单条会话轮次上限（采集器与存储都按此收口，防止一份巨型日志把库撑爆） */
export const SESSION_TURN_MAX_CHARS = 20_000;
/** 会话标题展示上限（不是原文；标题只是列表/交接包的第一眼识别） */
export const SESSION_TITLE_MAX_CHARS = 80;

/** 控制字符剥离规则；用字符码拼出 pattern，避免 eslint 把转义形式当字面控制字符。 */
const CONTROL_CHARS_RE = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}]`,
  'g',
);

export function isSessionVisibility(v: unknown): v is SessionVisibility {
  return typeof v === 'string' && (SESSION_VISIBILITIES as readonly string[]).includes(v);
}

export function isSessionStatus(v: unknown): v is SessionStatus {
  return typeof v === 'string' && (SESSION_STATUSES as readonly string[]).includes(v);
}

export function isSessionSummarySource(v: unknown): v is SessionSummarySource {
  return typeof v === 'string' && (SESSION_SUMMARY_SOURCES as readonly string[]).includes(v);
}

/** 标题归一：压平空白、去控制字符、截断；空标题由存储层用来源兜底，不在这里编造。 */
export function normalizeSessionTitle(raw: string): string {
  const oneLine = String(raw ?? '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return oneLine.length > SESSION_TITLE_MAX_CHARS
    ? `${oneLine.slice(0, SESSION_TITLE_MAX_CHARS - 1)}…`
    : oneLine;
}

/** 采集器产出的 turn（尚未分配 session_id/turn_id；由 SessionStore 统一分配）。 */
export interface SessionTurnInput {
  /** 稳定去重键：source_agent + 原生会话 ID/相对路径 + project_id */
  session_key: string;
  project_id: string;
  source_agent: string;
  /** 源内原生会话 ID；没有则留空（source_locator 兜底） */
  native_session_id?: string;
  /** 相对路径/来源定位，不存敏感绝对路径 */
  source_locator: string;
  /** 首条用户消息派生的标题；后续轮次可省略 */
  title?: string;
  visibility?: SessionVisibility;
  owner_user_id?: string;
  team_id?: string;
  enterprise_id?: string;
  seq: number;
  role: SessionRole;
  /** 已由采集口剥离插件注入的文本；Store 仍会再跑 sanitizeL1 */
  content: string;
  ts?: number;
  mem_id?: string;
}

export interface SessionRecord {
  session_id: string;
  session_key: string;
  /** 旧版会话主键（`agent:file` 形）；新会话为空。用于把存量记忆链回 canonical session_id。 */
  legacy_key?: string;
  project_id: string;
  owner_user_id?: string;
  team_id?: string;
  enterprise_id?: string;
  source_agent: string;
  native_session_id?: string;
  source_locator?: string;
  title: string;
  status: SessionStatus;
  visibility: SessionVisibility;
  started_at?: number;
  ended_at?: number;
  last_activity_at: number;
  turn_count: number;
  user_turn_count: number;
  assistant_turn_count: number;
  legacy: number;
  /** 会话置顶（只影响列表/交接包排序，不改变可见性） */
  pinned: boolean;
  /** 归档时间：归档后默认不出现在列表与交接包，可恢复 */
  archived_at?: number;
  summary_json?: string;
  summary_text?: string;
  summary_version?: number;
  summary_source: SessionSummarySource;
  summary_model?: string;
  summary_at?: number;
  summary_confidence?: number;
  deleted_at?: number;
  created_at: number;
  updated_at: number;
}

export interface SessionTurn {
  turn_id: string;
  session_id: string;
  seq: number;
  role: SessionRole;
  content: string;
  content_sha: string;
  ts?: number;
  chars: number;
  mem_id?: string;
  meta_json?: string;
}

export interface SessionListFilter {
  project_id?: string;
  agent?: string;
  status?: SessionStatus;
  visibility?: SessionVisibility;
  /** 只列 last_activity_at >= since 的会话 */
  since?: number;
  /** 标题/来源/原生 ID 的简单 LIKE 过滤（不是全文检索，Phase 2 再做摘要检索） */
  query?: string;
  limit?: number;
  offset?: number;
  includeDeleted?: boolean;
  /** 默认不列归档会话；显式 true 才包含 */
  includeArchived?: boolean;
}

/** share_session 可修改的会话元数据（可见性/置顶/归档）。 */
export interface SessionSharePatch {
  visibility?: SessionVisibility;
  pinned?: boolean;
  archived?: boolean;
}

export interface SessionListPage {
  items: SessionRecord[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

/** 零粘贴交接：A 登记、B 原子领取的待接手项（只含定位字段+指纹，不含正文）。 */
export interface HandoffOffer {
  offer_id: string;
  project_id: string;
  session_ids: string[];
  fingerprint: string;
  objective: string;
  target_agent: string | null;
  source_agent: string | null;
  status: 'pending' | 'taken';
  created_at: number;
  taken_at: number | null;
  taken_by: string | null;
}

export interface HandoffOfferInput {
  project_id: string;
  session_ids: string[];
  fingerprint: string;
  objective: string;
  target_agent?: string;
  source_agent?: string;
}

/** 统一会话引用：接受 canonical `ses_...` 或旧版 `agent:file`。 */
export interface SessionRef {
  session_id: string;
  project_id: string;
  legacy_key?: string;
}

/** 旧版记忆 → 会话实体回填结果（幂等；不伪造 0 会话）。 */
export interface SessionLegacyBackfillResult {
  sessions_created: number;
  turns_inserted: number;
  skipped_existing: number;
  skipped_empty: number;
}

/** session_turns.mem_id 回链结果。B-24：执行失败必须带 error，绝不冒充「无需链接」。 */
export interface SessionTurnLinkResult {
  linked: number;
  unlinked: number;
  /** 仅执行失败时出现（建临时表/UPDATE/JSON 扩展等数据库异常）；正常零命中时恒缺省。 */
  error?: string;
}

export interface SessionAppendResult {
  sessionsCreated: number;
  sessionsUpdated: number;
  turnsInserted: number;
  turnsSkipped: number;
  session_ids: string[];
}

export interface SessionHealth {
  sessions: number;
  turns: number;
  deleted: number;
  latest_activity_at?: number;
  earliest_activity_at?: number;
  /** 未总结会话数（summary_source='none' 或没有 summary_json；不含归档/删除） */
  pending_summary?: number;
  /** status='error' 的会话数（不含归档/删除） */
  failed?: number;
  /** 会话与记忆共用的 SQLite 文件占用（page_count × page_size，字节） */
  storage_bytes?: number;
}

/** 单个采集源的健康读数（P1：文件在变但连续 0 新增要能报警）。 */
export interface SessionSourceHealth {
  agent: string;
  /** 最近一次实际扫描时间；未扫描过则不填（不伪造 0） */
  last_scan_at?: number;
  /** 最近一次扫到新增会话/轮次的时间；从未有新增则不填 */
  last_nonzero_at?: number;
  /** 连续 0 新增天数（按最近一次有新增时间计算；从未新增按 1 天起算） */
  zero_streak_days: number;
  /** 本轮发现文件数；不可读源为 0 且带 reason */
  files_seen: number;
  /** 本轮有增量/内容变化的文件数 */
  files_changed: number;
  /** 本轮新增轮次数 */
  turns_new: number;
  /** 本轮新增会话数；采集层拿不到时为 0，不编造 */
  sessions_new: number;
  /** 最近一轮的跳过/失败原因（只记原因码或短文案，不含正文） */
  reason?: string;
  updated_at: number;
}

/** 采集器单源统计：由 scanSessionLogs 产出，供主进程落 session_source_health。 */
export interface SessionSourceScanStat {
  agent: string;
  files_seen: number;
  files_changed: number;
  turns_new: number;
  sessions_new?: number;
  reason?: string;
}

/** 遗忘一个会话：墓碑保留主键，轮次/摘要/标题内容删除。 */
export interface SessionForgetResult {
  session_id: string;
  turns_deleted: number;
  forgotten_at: number;
  /** 幂等重复遗忘时为 true，不重复写墓碑 */
  already_forgotten: boolean;
}

/** 保留期执行结果；所有计数来自真实 DELETE/UPDATE，不用估算。 */
export interface SessionRetentionResult {
  summaries_cleared: number;
  turns_deleted: number;
  bytes_before: number;
  bytes_after: number;
  max_bytes: number;
  summary_days: number;
  raw_days: number;
  /** true = 因总容量上限继续清最旧轮次 */
  size_trimmed: boolean;
  ran_at: number;
}

/** 保留期默认值（方案 §12.4：摘要 180 天、原文 90 天、总量 1GB）。 */
export const SESSION_RETENTION_DEFAULTS = {
  summaryDays: 180,
  rawDays: 90,
  maxBytes: 1024 * 1024 * 1024,
} as const;

/**
 * 接入页 project_share → 新采集会话默认可见性（Phase 3）。
 * 无任何有效开关视为项目共享（兼容历史卡片）；任一个显式关闭 → private（保守，宁可少共享）。
 * 只影响新采集，已有会话不追溯。
 */
export function resolveDefaultSessionVisibility(flags: readonly unknown[]): 'private' | 'project' {
  const bools = flags.filter((v): v is boolean => typeof v === 'boolean');
  if (bools.length === 0) return 'project';
  return bools.every((v) => v) ? 'project' : 'private';
}

/**
 * 单个 Agent 的会话适配状态（接入页覆盖卡/会话页共用）：
 *   · collecting：已注册真实会话源，且库里有会话；
 *   · idle：已注册真实会话源，但当前 0 会话；
 *   · unsupported：本机确有会话载体，但当前不可读（加密/空库/仅配置）；
 *   · no_store：本机未发现该 Agent 的可读会话文件。
 * 后两种必须带 reason，绝不把“未适配”伪装成 0 会话。
 */
export type SessionAgentState = 'collecting' | 'idle' | 'unsupported' | 'no_store';

/** 单个采集 Agent 的真实会话覆盖读数（Phase 3 接入页/会话页共用）。 */
export interface SessionAgentCoverage {
  agent: string;
  sessions: number;
  turns: number;
  last_activity_at?: number;
  /** 采集源目录（由主进程按默认源映射补齐；没有映射时不填） */
  source_path?: string;
  /** 目录当前是否存在（存在=可扫描；不表示已启用开关） */
  enabled?: boolean;
  /** 适配状态；缺省由调用方按旧口径解释（仅当旧宿主未返回时） */
  state?: SessionAgentState;
  /** state=unsupported / no_store 的真实原因（如实展示，不补 0） */
  reason?: string;
  /** 聚合到该卡片的采集源名（WorkBuddy 的旧 md 源 + 新版 projects 源会合并） */
  sources?: string[];
}

/** 结构化摘要（Phase 2 生成；Phase 1 只落 schema/校验，不伪造内容）。 */
export interface SessionSummaryDecision {
  text: string;
  rationale?: string;
  turn_ids: string[];
}

export interface SessionSummaryAction {
  text: string;
  owner?: string;
  turn_ids: string[];
}

export interface SessionSummaryKeyFile {
  path: string;
  why?: string;
  turn_ids: string[];
}

export interface SessionSummary {
  schema_version: typeof SESSION_SUMMARY_SCHEMA_VERSION;
  /** 可选展示标题（LLM 可给；规则摘要用首条用户消息派生） */
  title?: string;
  goal: string;
  background: string[];
  decisions: SessionSummaryDecision[];
  constraints: string[];
  open_questions: string[];
  next_actions: SessionSummaryAction[];
  key_files: SessionSummaryKeyFile[];
  pitfalls: string[];
  /** 可选进展状态；缺省不推断 */
  status?: 'in_progress' | 'done' | 'blocked';
  /** 可选摘要置信度（0–1）；与 sessions.summary_confidence 同源 */
  confidence?: number;
}

export type SessionSummaryValidation =
  | { ok: true; value: SessionSummary }
  | { ok: false; errors: string[] };

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function stringArray(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') return null;
    if (x.trim() !== '') out.push(x);
  }
  return out;
}

function turnIds(v: unknown): string[] | null {
  const arr = stringArray(v);
  return arr ? arr : null;
}

/**
 * 摘要 schema 校验（LLM 输出/外部导入都必须过这关）。
 * 诚实原则：不把缺失字段猜成空数组、不把错误结构静默修好；调用方拿到 errors 后应回退规则摘要。
 */
export function validateSessionSummary(input: unknown): SessionSummaryValidation {
  if (!isRecord(input)) return { ok: false, errors: ['摘要必须是 JSON 对象'] };
  const errors: string[] = [];
  if (input.schema_version !== SESSION_SUMMARY_SCHEMA_VERSION) {
    errors.push(`schema_version 必须为 ${SESSION_SUMMARY_SCHEMA_VERSION}`);
  }
  const goal = typeof input.goal === 'string' ? input.goal.trim() : '';
  if (typeof input.goal !== 'string') errors.push('goal 必须是字符串');
  if (input.title !== undefined && typeof input.title !== 'string') errors.push('title 若提供必须是字符串');
  if (input.status !== undefined && input.status !== 'in_progress' && input.status !== 'done' && input.status !== 'blocked') {
    errors.push('status 若提供必须是 in_progress/done/blocked');
  }
  if (input.confidence !== undefined && (typeof input.confidence !== 'number' || !Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1)) {
    errors.push('confidence 若提供必须是 0–1 的数字');
  }
  const background = stringArray(input.background);
  if (!background) errors.push('background 必须是字符串数组');
  const constraints = stringArray(input.constraints);
  if (!constraints) errors.push('constraints 必须是字符串数组');
  const openQuestions = stringArray(input.open_questions);
  if (!openQuestions) errors.push('open_questions 必须是字符串数组');
  const pitfalls = stringArray(input.pitfalls);
  if (!pitfalls) errors.push('pitfalls 必须是字符串数组');

  const decisions: SessionSummaryDecision[] = [];
  if (!Array.isArray(input.decisions)) {
    errors.push('decisions 必须是数组');
  } else {
    for (const [i, item] of input.decisions.entries()) {
      if (!isRecord(item) || typeof item.text !== 'string' || item.text.trim() === '') {
        errors.push(`decisions[${i}].text 必须是非空字符串`);
        continue;
      }
      const ids = turnIds(item.turn_ids ?? []);
      if (!ids) { errors.push(`decisions[${i}].turn_ids 必须是字符串数组`); continue; }
      decisions.push({
        text: item.text,
        ...(typeof item.rationale === 'string' && item.rationale.trim() !== '' ? { rationale: item.rationale } : {}),
        turn_ids: ids,
      });
    }
  }

  const nextActions: SessionSummaryAction[] = [];
  if (!Array.isArray(input.next_actions)) {
    errors.push('next_actions 必须是数组');
  } else {
    for (const [i, item] of input.next_actions.entries()) {
      if (!isRecord(item) || typeof item.text !== 'string' || item.text.trim() === '') {
        errors.push(`next_actions[${i}].text 必须是非空字符串`);
        continue;
      }
      const ids = turnIds(item.turn_ids ?? []);
      if (!ids) { errors.push(`next_actions[${i}].turn_ids 必须是字符串数组`); continue; }
      nextActions.push({
        text: item.text,
        ...(typeof item.owner === 'string' && item.owner.trim() !== '' ? { owner: item.owner } : {}),
        turn_ids: ids,
      });
    }
  }

  const keyFiles: SessionSummaryKeyFile[] = [];
  if (!Array.isArray(input.key_files)) {
    errors.push('key_files 必须是数组');
  } else {
    for (const [i, item] of input.key_files.entries()) {
      if (!isRecord(item) || typeof item.path !== 'string' || item.path.trim() === '') {
        errors.push(`key_files[${i}].path 必须是非空字符串`);
        continue;
      }
      const ids = turnIds(item.turn_ids ?? []);
      if (!ids) { errors.push(`key_files[${i}].turn_ids 必须是字符串数组`); continue; }
      keyFiles.push({
        path: item.path,
        ...(typeof item.why === 'string' && item.why.trim() !== '' ? { why: item.why } : {}),
        turn_ids: ids,
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      schema_version: SESSION_SUMMARY_SCHEMA_VERSION,
      ...(typeof input.title === 'string' && input.title.trim() !== '' ? { title: input.title.trim() } : {}),
      goal,
      background: background!,
      decisions,
      constraints: constraints!,
      open_questions: openQuestions!,
      next_actions: nextActions,
      key_files: keyFiles,
      pitfalls: pitfalls!,
      ...(input.status === 'in_progress' || input.status === 'done' || input.status === 'blocked' ? { status: input.status } : {}),
      ...(typeof input.confidence === 'number' ? { confidence: input.confidence } : {}),
    },
  };
}