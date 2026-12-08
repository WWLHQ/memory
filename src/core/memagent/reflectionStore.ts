// S1-A（2026-12-07）：Reflect 运行记录（reflect_runs）持久化。
//
// 只做一件事：把一次「已通过严格校验、且已落到审计」的 Reflect 运行，如实存成可回放的一行。
// 明确不做（留在后续切片）：reflections 派生知识、写回审批、stale 扫描、失败运行的持久化。
//
// 三条纪律：
// 1) 落盘失败绝不改结论——调用方拿到 { persisted:false, reason }，审计照写，结果照返；
// 2) 后端没有该方法时如实报 storage_unsupported，不用内存 Map 冒充「已持久化」；
// 3) query 只存脱敏后截断的审计预览（与 reflect 审计同一口径），不在此处落原文。
import { sha256hex } from './sync.ts';
import type { ModelInfo, StorageBackend } from './types.ts';
import type {
  ReflectBudgetLevel, ReflectConclusion, ReflectConflict, ReflectDerivedUsed, ReflectEvidence, ReflectUsage,
} from './reflectTypes.ts';

export type ReflectRunStatus = 'ok' | 'failed' | 'partial';

/** §6.1 reflect_runs 的一行（字段名与建表列一一对应，未定义字段不臆造） */
export interface ReflectRunRecord {
  request_id: string;
  audit_id: string;
  project_id: string;
  user_id?: string;
  team_id?: string;
  enterprise_id?: string;
  session_id?: string;
  client?: string;
  /** 脱敏 + 截断后的问题预览（与审计 detail.query 同源） */
  query: string;
  answer: string;
  conclusions: ReflectConclusion[];
  uncertainties: string[];
  conflicts: ReflectConflict[];
  based_on: ReflectEvidence[];
  usage: ReflectUsage;
  budget_level: ReflectBudgetLevel;
  prompt_version: string;
  policy_version: string;
  /** 只存真实取到的模型标识与档位；不写供应商名（本仓库 ModelInfo 没有该字段） */
  model: { model: string; tier: ModelInfo['tier'] };
  /**
   * S1-B2.1：本次真正注入的派生证据清单（与结果里的 derived_used 同一份）。
   * 没有注入就不写该字段（空值如实缺省，不补空数组冒充「注入了 0 条」）。
   */
  derived_used?: ReflectDerivedUsed[];
  status: ReflectRunStatus;
  error_code: string | null;
  echo_pre_hash: string | null;
  echo_final_hash: string | null;
  created_at: number;
  /** null = 不设过期（当前恒为 created_at + 30 天，见 REFLECT_RUN_RETENTION_DAYS） */
  expires_at: number | null;
}

export interface ReflectRunFilter {
  project_id?: string;
  user_id?: string;
  status?: ReflectRunStatus;
  since?: number;
  until?: number;
  limit?: number;
  offset?: number;
}

/** 版本标识：prompt/policy 改口径时同步升版，便于按版本回溯旧记录 */
export const REFLECT_RUN_PROMPT_VERSION = 'reflect.prompt.v1';
/** S1-B2：注入了派生证据（DERIVED 段 + 结论必须引 E* 的硬约束）属于另一种 prompt 口径 */
export const REFLECT_RUN_PROMPT_VERSION_DERIVED = 'reflect.prompt.v2';
export const REFLECT_RUN_POLICY_VERSION = 'reflect.policy.v1';
/** §6.1 保留策略：默认 30 天（清理任务在 S4 接审计，本切片只写 expires_at 不删） */
export const REFLECT_RUN_RETENTION_DAYS = 30;
/** 与审计 detail.query 同一上限：脱敏后最多 300 字 */
export const REFLECT_RUN_QUERY_MAX = 300;

export interface ReflectRunIdentity {
  user_id?: string;
  team_id?: string;
  enterprise_id?: string;
  session_id?: string;
}

export interface ReflectRunBuildInput {
  request_id: string;
  audit_id: string;
  project_id: string;
  identity?: ReflectRunIdentity;
  client?: string;
  /** 已脱敏 + 截断的问题预览；调用方直接传审计用的那一份 */
  query: string;
  answer: string;
  conclusions: ReflectConclusion[];
  uncertainties: string[];
  conflicts: ReflectConflict[];
  based_on: ReflectEvidence[];
  usage: ReflectUsage;
  model: ModelInfo;
  /** S1-B2.1：注入清单随运行记录一起落盘；缺省 = 本次未注入 */
  derived_used?: ReflectDerivedUsed[];
  status?: ReflectRunStatus;
  error_code?: string | null;
  /** 本次 prompt 口径；缺省 v1，注入派生证据时调用方传 v2 */
  prompt_version?: string;
  now: number;
}

/** 统一在这里拼一行记录：身份字段缺省就不写（不伪造 system/空串），过期时间按保留策略算 */
export function buildReflectRunRecord(input: ReflectRunBuildInput): ReflectRunRecord {
  const identity = input.identity ?? {};
  const createdAt = input.now;
  return {
    request_id: input.request_id,
    audit_id: input.audit_id,
    project_id: input.project_id,
    ...(identity.user_id ? { user_id: identity.user_id } : {}),
    ...(identity.team_id ? { team_id: identity.team_id } : {}),
    ...(identity.enterprise_id ? { enterprise_id: identity.enterprise_id } : {}),
    ...(identity.session_id ? { session_id: identity.session_id } : {}),
    ...(input.client ? { client: input.client } : {}),
    query: input.query.slice(0, REFLECT_RUN_QUERY_MAX),
    answer: input.answer,
    conclusions: input.conclusions,
    uncertainties: input.uncertainties,
    conflicts: input.conflicts,
    based_on: input.based_on,
    usage: input.usage,
    budget_level: input.usage.budget_level,
    prompt_version: input.prompt_version ?? REFLECT_RUN_PROMPT_VERSION,
    policy_version: REFLECT_RUN_POLICY_VERSION,
    model: { model: input.model.model, tier: input.model.tier },
    ...(input.derived_used && input.derived_used.length ? { derived_used: input.derived_used } : {}),
    status: input.status ?? 'ok',
    error_code: input.error_code ?? null,
    echo_pre_hash: null,
    echo_final_hash: null,
    created_at: createdAt,
    expires_at: createdAt + REFLECT_RUN_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  };
}

export type ReflectPersistReason = 'disabled' | 'storage_unsupported' | 'persist_failed';

export interface ReflectPersistOutcome {
  persisted: boolean;
  reason?: ReflectPersistReason;
}

/**
 * 落盘一个运行记录。绝不抛错：Reflect 的主产物是结论与审计，
 * 持久化失败只降级为「本次不可回放」，并把原因交给审计（调用方写 run_persisted / run_persist_skip）。
 */
export async function persistReflectRun(
  storage: Pick<StorageBackend, 'saveReflectRun'>,
  record: ReflectRunRecord,
): Promise<ReflectPersistOutcome> {
  const save = storage.saveReflectRun;
  if (typeof save !== 'function') return { persisted: false, reason: 'storage_unsupported' };
  try {
    await save.call(storage, record);
    return { persisted: true };
  } catch {
    return { persisted: false, reason: 'persist_failed' };
  }
}

/**
 * S1-1 / S6 补齐：清理过期运行记录（`expires_at < now`）。
 * 不抛错：TTL 清理失败只记 `supported/deleted` 交给调用方审计，绝不阻断启动。
 */
export async function purgeExpiredReflectRuns(
  storage: Pick<StorageBackend, 'purgeExpiredReflectRuns'>,
  now: number,
): Promise<{ supported: boolean; deleted: number }> {
  const purge = storage.purgeExpiredReflectRuns;
  if (typeof purge !== 'function') return { supported: false, deleted: 0 };
  try {
    const deleted = await purge.call(storage, now);
    return { supported: true, deleted: Number.isFinite(deleted) ? deleted : 0 };
  } catch {
    return { supported: true, deleted: 0 };
  }
}

/** 列表过滤：语义与 StorageBackend.listReflectRuns 一致；内存/HTTP 后端复用同一份实现保证口径一致 */
export function filterReflectRuns(rows: ReflectRunRecord[], filter: ReflectRunFilter = {}): ReflectRunRecord[] {
  const matched = rows.filter((row) => {
    if (filter.project_id && row.project_id !== filter.project_id) return false;
    if (filter.user_id && row.user_id !== filter.user_id) return false;
    if (filter.status && row.status !== filter.status) return false;
    if (filter.since !== undefined && row.created_at < filter.since) return false;
    if (filter.until !== undefined && row.created_at > filter.until) return false;
    return true;
  }).sort((a, b) => b.created_at - a.created_at || (a.request_id < b.request_id ? 1 : -1));
  const offset = Math.max(0, Math.floor(filter.offset ?? 0));
  const limit = filter.limit === undefined ? matched.length : Math.max(0, Math.floor(filter.limit));
  return matched.slice(offset, offset + limit);
}

// ─────────────────────────────────────────────────────────────────────────────
// S1-B（2026-12-07）：派生知识（reflections / versions / evidence / links，规格 §6.2 §6.3）。
//
// 只做「怎么存、怎么按项目/类型/状态读回、怎么按证据反查、怎么迁状态」，
// 明确不做（后续切片）：写回审批（S2）、stale outbox 写路径与后台 sweep（S1-4）、
// 派生证据注入 prompt（S1-B2）、页面记录页（S1-5）、保留期清理。
//
// 三条纪律：
// 1) 记录、版本、证据、链接必须**同一事务**落——版本链与证据缺一段，引用就追不回来；
// 2) 状态迁移只能按 from 条件推进，绝不覆盖别处已写的新状态（stale 与 revoke 会打架）；
// 3) 空值如实为 null / 缺省，不补 0、不补空串（与 reflect_runs 同口径）。

/**
 * §6.2 kind：S1 原有观察/心理模型 + OPT-4 草稿四类（insight/decision/pitfall 需 ≥2 条已校验证据，note 为弱证据便签）。
 * 表上是 TEXT NOT NULL 无 CHECK，扩展枚举不需要迁移。
 */
export type ReflectionKind = 'observation' | 'mental_model' | 'insight' | 'decision' | 'pitfall' | 'note';
/**
 * §6.2 status：S1 五态 + OPT-4 的 draft（草稿：默认检索不可见、不是已确认知识）。
 * 「弱证据」不单独占一个 status——它是证据条数派生的事实（见 reflectionDraft.ts），
 * 避免「状态位」与「证据表」两处真源打架。
 */
export type ReflectionStatus = 'active' | 'stale_pending' | 'stale' | 'superseded' | 'revoked' | 'draft';
/** §6.3 链接关系：支持 / 矛盾 / 细化 / 取代 */
export type ReflectionLinkRelation = 'supports' | 'contradicts' | 'refines' | 'supersedes';
/** §6.2 scope_json：适用环境 / 版本 / 角色 / 时间段；只收标量，避免把任意结构塞进索引 */
export type ReflectionScope = Record<string, string | number | boolean | null>;

/** §6.2 reflections 的一行（字段名与建表列一一对应） */
export interface ReflectionRecord {
  reflection_id: string;
  project_id: string;
  kind: ReflectionKind;
  status: ReflectionStatus;
  title: string | null;
  content: string;
  scope: ReflectionScope | null;
  /** supersede 分组键：同主题的主题键相同，便于「同题多版」归并 */
  topic_key: string | null;
  conclusions: import('./reflectTypes.ts').ReflectConclusion[] | null;
  uncertainties: string[] | null;
  conflicts: import('./reflectTypes.ts').ReflectConflict[] | null;
  /** 产生该派生知识的 Reflect 运行号（reflect_runs.request_id） */
  source_run_id: string;
  model: { model: string; tier: ModelInfo['tier'] };
  prompt_version: string;
  policy_version: string;
  /** 从 1 起，每次 refresh/supersede 递增；版本行见 ReflectionVersionRecord */
  version: number;
  /** sha256(content)，用于 stale 复核与幂等判定 */
  content_hash: string;
  superseded_by: string | null;
  expires_at: number | null;
  /** 最近一次证据全部复核通过的时间；从未复核为 null（不拿 created_at 冒充） */
  last_verified_at: number | null;
  created_at: number;
  updated_at: number;
  user_id?: string;
  team_id?: string;
  enterprise_id?: string;
}

/** §6.3 reflection_versions 的一行：每个版本一条，不可变 */
export interface ReflectionVersionRecord {
  reflection_id: string;
  version: number;
  content: string;
  content_hash: string;
  status: ReflectionStatus;
  /** 谁改的（user:… / agent:… / lifecycle），只记标识不记口令 */
  actor: string;
  reason: string;
  created_at: number;
}

/** §6.3 reflection_evidence 的一行：证据绑定到「某一版本」，源记忆变了不等于旧版本证据失忆 */
export interface ReflectionEvidenceRecord {
  reflection_id: string;
  version: number;
  ref: string;
  mem_id: string;
  layer: string;
  mem_version: number;
  /** 引用时源记忆正文的 sha256；stale 复核就比对它 */
  content_hash: string;
  /** 摘录片段的 sha256（只存哈希，不存摘录原文） */
  excerpt_hash: string;
  score: number | null;
  recall_request_id: string | null;
}

/** §6.3 reflection_links 的一行 */
export interface ReflectionLinkRecord {
  from_id: string;
  to_id: string;
  relation: ReflectionLinkRelation;
  created_at: number;
}

/** 一次写入的最小完整单元：记录 + 该版本 + 该版本证据 + 关系链接 */
export interface ReflectionBundle {
  reflection: ReflectionRecord;
  version: ReflectionVersionRecord;
  evidence: ReflectionEvidenceRecord[];
  links: ReflectionLinkRecord[];
}

export interface ReflectionQueryFilter {
  project_id?: string;
  kind?: ReflectionKind;
  status?: ReflectionStatus;
  topic_key?: string;
  since?: number;
  until?: number;
  limit?: number;
  offset?: number;
}

/** 派生知识存储端口（由具体后端实现；未实现该端口 = 只能审计，不能回放派生知识） */
export interface ReflectionDerivedStore {
  /** 一个事务落整包；同 (reflection_id, version) 重放按覆盖处理（幂等），绝不产生半条 */
  saveReflection(bundle: ReflectionBundle): Promise<void>;
  getReflection(reflection_id: string): Promise<ReflectionRecord | null>;
  listReflections(filter: ReflectionQueryFilter): Promise<ReflectionRecord[]>;
  listReflectionVersions(reflection_id: string): Promise<ReflectionVersionRecord[]>;
  /** 不给 version 时返回该记录所有版本的证据（按 version 升序） */
  listReflectionEvidence(reflection_id: string, version?: number): Promise<ReflectionEvidenceRecord[]>;
  listReflectionLinks(reflection_id: string): Promise<ReflectionLinkRecord[]>;
  /**
   * 状态迁移：给了 from 就只在当前状态等于 from 时生效（并发安全），
   * 返回是否真的改了——调用方不得把 false 当成「已标 stale」。
   * 给了 verified_at 且迁移真的发生时才写 last_verified_at（复活 / 复核通过的唯一写口）。
   */
  setReflectionStatus(
    reflection_id: string,
    status: ReflectionStatus,
    opts: { now: number; from?: ReflectionStatus; superseded_by?: string | null; verified_at?: number },
  ): Promise<boolean>;
  /** 引用可追：源记忆被删/被改之后，仍能查到「哪些派生记录引用了它」 */
  findReflectionsByEvidence(
    mem_id: string,
    opts?: { content_hash?: string },
  ): Promise<Array<{ reflection_id: string; version: number; mem_id: string; content_hash: string }>>;
}

/** 正文哈希唯一口径：与 reflect 证据、生命周期提案都用同一个 sha256hex */
export function reflectionContentHash(content: string): string {
  return sha256hex(content);
}

/** 列表过滤：与 StorageBackend.listReflections 同一实现，内存/SQLite 复用，避免两套排序口径 */
export function filterReflections(rows: ReflectionRecord[], filter: ReflectionQueryFilter = {}): ReflectionRecord[] {
  const matched = rows.filter((row) => {
    if (filter.project_id && row.project_id !== filter.project_id) return false;
    if (filter.kind && row.kind !== filter.kind) return false;
    if (filter.status && row.status !== filter.status) return false;
    if (filter.topic_key && row.topic_key !== filter.topic_key) return false;
    if (filter.since !== undefined && row.updated_at < filter.since) return false;
    if (filter.until !== undefined && row.updated_at > filter.until) return false;
    return true;
  }).sort((a, b) => b.updated_at - a.updated_at || (a.reflection_id < b.reflection_id ? -1 : 1));
  const offset = Math.max(0, Math.floor(filter.offset ?? 0));
  const limit = filter.limit === undefined ? matched.length : Math.max(0, Math.floor(filter.limit));
  return matched.slice(offset, offset + limit);
}
