// OPT-4（2026-12-08）：反思草稿落库 + 证据门槛 + 本地词法检索。
//
// 三条纪律（都有 AC / 变异钉住）：
// 1) **正文只取 reflect_runs 的 answer**——页面只传 run_id/kind/title，不接受自报正文，
//    否则「模型观点」可以被页面改成任意内容再冒充「某次反思的产物」。
// 2) **证据必须逐条复核**：重算当前记忆 content 的 sha256 与证据里的 content_hash 比对，
//    任一条失效即整稿拒绝（E_EVIDENCE_INSUFFICIENT）——不做「剔除失效后照写」，
//    否则草稿会静默丢掉它自己声称的支撑。
// 3) **弱证据不另设状态位**：evidence_strength 由 reflection_evidence 条数派生（1=single、≥2=multi），
//    避免「状态列」与「证据表」两处真源打架；检索时按条数过滤。
//
// 不做：不写回记忆正文（writeback=persist 的审批链仍关闭）、不改 confidence/层级、
// 不引向量检索（本地词法 + 500 条有界扫描，文档与返回值都如实标注 scanned）。
import { sha256hex } from './sync.ts';
import { tokenize } from './vector.ts';
import { tokenCoverageWeighted } from './forgetting.ts';
import { ulid } from './ulid.ts';
import type {
  ReflectionBundle, ReflectionEvidenceRecord, ReflectionKind, ReflectionRecord, ReflectionStatus,
  ReflectRunRecord,
} from './reflectionStore.ts';
import type { StorageBackend } from './types.ts';
import type { ReflectFlags } from './reflectionFlags.ts';
import type { ReflectEvidence } from './reflectTypes.ts';

/** 允许落 `insight|decision|pitfall` 的最少已校验证据数；只有 1 条时只能存便签 */
export const EVIDENCE_MIN_FOR_DRAFT = 2;
/** 弱证据便签的 kind（默认检索排除） */
export const WEAK_EVIDENCE_KIND = 'note';
/** 检索只扫描最近 N 条派生记录：本机是词法检索，不假装全量召回 */
export const SEARCH_SCAN_LIMIT = 500;
/** 检索返回正文的截断长度（不返回全文） */
export const SEARCH_EXCERPT_MAX = 200;
/** 单条草稿正文上限：超出直接拒绝，让用户先编辑而不是静默截断 */
export const DRAFT_CONTENT_MAX = 8000;
/** 标题上限 */
export const DRAFT_TITLE_MAX = 200;
/** topic_key 上限 */
export const DRAFT_TOPIC_KEY_MAX = 128;

/** 可落草的 kind 白名单（observation/mental_model 走 S2 提案链，不在这里） */
export const DRAFT_KINDS = ['insight', 'decision', 'pitfall', 'note'] as const;
export type ReflectionDraftKind = (typeof DRAFT_KINDS)[number];

export type EvidenceStrength = 'single' | 'multi';

/** 默认检索可见的状态：只有 active。draft 必须显式 include_drafts 才可见 */
export const SEARCH_DEFAULT_STATUS: readonly ReflectionStatus[] = ['active'];
export const SEARCH_DRAFT_STATUS: readonly ReflectionStatus[] = ['active', 'draft'];

export interface DraftEvidenceItem extends ReflectionEvidenceRecord {
  /** true = 当前记忆正文的 sha256 与证据记录一致 */
  current: boolean;
}

export interface DraftEvidenceCheck {
  items: DraftEvidenceItem[];
  /** 复核通过（current=true）的条数 */
  valid: number;
  /** 失效条数与它们的 ref（只报 ref，不报正文） */
  invalid: number;
  invalid_refs: string[];
}

export interface DraftGateResult {
  allow: boolean;
  /** 拒绝原因码（E_*）；allow=true 时为 undefined */
  code?: string;
  reason?: string;
  strength: EvidenceStrength | null;
}

/**
 * 证据门槛（§4.3 表）。纯函数：只看条数与 kind，不看存储，便于单测与变异。
 * `invalidCount > 0` 一律拒绝——0 条或「有失效」都不允许落稿。
 */
export function draftGate(kind: ReflectionDraftKind, validCount: number, invalidCount = 0): DraftGateResult {
  if (invalidCount > 0) {
    return {
      allow: false,
      code: 'E_EVIDENCE_INSUFFICIENT',
      reason: `${invalidCount} 条证据的 content_hash 已与当前记忆不一致，拒绝落稿（请重新反思再存）`,
      strength: null,
    };
  }
  if (validCount >= EVIDENCE_MIN_FOR_DRAFT) {
    return { allow: true, strength: 'multi' };
  }
  if (validCount === 1) {
    // 单条证据只允许便签：默认检索排除，避免「一条证据的模型观点」被当既有知识读到
    if (kind === WEAK_EVIDENCE_KIND) return { allow: true, strength: 'single' };
    return {
      allow: false,
      code: 'E_EVIDENCE_INSUFFICIENT',
      reason: `仅 1 条证据时只允许存「便签」（kind=${WEAK_EVIDENCE_KIND}），不允许写成 ${kind}`,
      strength: null,
    };
  }
  return {
    allow: false,
    code: 'E_EVIDENCE_INSUFFICIENT',
    reason: `没有任何校验通过的证据（至少需要 ${EVIDENCE_MIN_FOR_DRAFT} 条才能存草稿）`,
    strength: null,
  };
}

/** 证据 → 派生表行；hash 校验在这里做（读当前记忆重算 sha256） */
export async function verifyDraftEvidence(
  storage: Pick<StorageBackend, 'getMemory'>,
  run: Pick<ReflectRunRecord, 'based_on'>,
): Promise<DraftEvidenceCheck> {
  const items: DraftEvidenceItem[] = [];
  const invalidRefs: string[] = [];
  for (const e of run.based_on as ReflectEvidence[]) {
    const memory = await storage.getMemory(e.mem_id);
    // 与 reflect 生证据同一口径：比对的是「记忆主正文 content」的 sha256
    const current = Boolean(memory && !memory.deleted && sha256hex(memory.content) === e.content_hash);
    if (!current) invalidRefs.push(e.ref);
    items.push({
      reflection_id: '',
      version: 0,
      ref: e.ref,
      mem_id: e.mem_id,
      layer: e.layer,
      mem_version: e.version,
      content_hash: e.content_hash,
      excerpt_hash: sha256hex(e.excerpt ?? ''),
      score: typeof e.score === 'number' && Number.isFinite(e.score) ? e.score : null,
      recall_request_id: e.recall_request_id ?? null,
      current,
    });
  }
  const valid = items.filter((i) => i.current).length;
  return { items, valid, invalid: items.length - valid, invalid_refs: invalidRefs };
}

export interface PersistDraftInput {
  run_id: string;
  kind: ReflectionDraftKind;
  title?: string;
  topic_key?: string;
}

export interface PersistDraftOptions {
  now: number;
  flags: Pick<ReflectFlags, 'writeback'>;
  /** 审计署名：来自已验证的登录会话，不冒充用户 */
  actor: string;
  /** 页面声明的项目；与运行记录不一致时拒绝（防跨项目落稿） */
  project_id?: string;
}

export interface PersistDraftResult {
  reflection_id: string;
  version: number;
  kind: ReflectionKind;
  status: ReflectionStatus;
  evidence_count: number;
  evidence_strength: EvidenceStrength;
  topic_key: string;
  created: boolean;
  content_hash: string;
}

function isDraftKind(value: unknown): value is ReflectionDraftKind {
  return typeof value === 'string' && (DRAFT_KINDS as readonly string[]).includes(value);
}

/** topic_key 默认值：项目 + 问题归一化后的哈希前 16 位（同题多次反思归并到同一分组） */
export function defaultTopicKey(projectId: string, query: string): string {
  const normalized = query.toLowerCase().replace(/\s+/g, ' ').trim();
  return `reflect:${projectId}:${sha256hex(normalized).slice(0, 16)}`;
}

/** 参数校验（IPC 与内核共用同一套判定，页面绕过也拦得住） */
export function parsePersistDraftInput(raw: unknown): PersistDraftInput {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('E_INVALID_ARGUMENT：落稿参数必须为对象');
  const input = raw as Record<string, unknown>;
  const runId = typeof input.run_id === 'string' ? input.run_id.trim() : '';
  if (!runId || runId.length > 200) throw new Error('E_INVALID_ARGUMENT：run_id 必填且不超过 200 字符');
  if (!isDraftKind(input.kind)) {
    throw new Error(`E_INVALID_ARGUMENT：kind 只能是 ${DRAFT_KINDS.join(' / ')}`);
  }
  const kind = input.kind;
  let title: string | undefined;
  if (input.title !== undefined) {
    if (typeof input.title !== 'string') throw new Error('E_INVALID_ARGUMENT：title 必须为字符串');
    const t = input.title.trim();
    if (t.length > DRAFT_TITLE_MAX) throw new Error(`E_INVALID_ARGUMENT：title 不超过 ${DRAFT_TITLE_MAX} 字`);
    if (t) title = t;
  }
  let topicKey: string | undefined;
  if (input.topic_key !== undefined) {
    if (typeof input.topic_key !== 'string') throw new Error('E_INVALID_ARGUMENT：topic_key 必须为字符串');
    const k = input.topic_key.trim();
    if (k.length > DRAFT_TOPIC_KEY_MAX) throw new Error(`E_INVALID_ARGUMENT：topic_key 不超过 ${DRAFT_TOPIC_KEY_MAX} 字符`);
    if (k) topicKey = k;
  }
  return { run_id: runId, kind, ...(title ? { title } : {}), ...(topicKey ? { topic_key: topicKey } : {}) };
}

/**
 * 写一条反思草稿（`reflections` + `reflection_versions` + `reflection_evidence`，同事务由端口保证）。
 * 只写派生表，**不动记忆正文/层级/confidence**。
 */
export async function persistReflectionDraft(
  storage: Pick<StorageBackend, 'getReflectRun' | 'getMemory' | 'appendAudit'> & { reflections?: StorageBackend['reflections'] },
  input: PersistDraftInput,
  options: PersistDraftOptions,
): Promise<PersistDraftResult> {
  if (!options.flags || options.flags.writeback === 'off') {
    throw new Error('E_WRITEBACK_OFF：反思写回策略为 off（只读），不允许落稿；请在参数页把 reflect.writeback 设为 suggest');
  }
  const store = storage.reflections;
  if (!store) throw new Error('E_NOT_SUPPORTED：本机后端未装配派生知识库，无法落稿');
  if (typeof storage.getReflectRun !== 'function') throw new Error('E_NOT_SUPPORTED：本机后端不支持运行记录回放，无法校验来源');

  const run = await storage.getReflectRun(input.run_id);
  if (!run) throw new Error(`E_RUN_NOT_FOUND：运行记录 ${input.run_id} 不存在（可能是 30 天已过期或未开启 persist_runs）`);
  if (run.status !== 'ok') throw new Error(`E_RUN_NOT_OK：只允许从成功的反思运行落稿（本次 status=${run.status}）`);
  if (options.project_id && options.project_id !== run.project_id) {
    throw new Error('E_PROJECT_MISMATCH：运行记录不属于该页面项目');
  }
  const content = (run.answer ?? '').trim();
  if (!content) throw new Error('E_RUN_EMPTY：该运行没有可落稿的结论正文');
  if (content.length > DRAFT_CONTENT_MAX) {
    throw new Error(`E_CONTENT_TOO_LONG：结论正文 ${content.length} 字，超过 ${DRAFT_CONTENT_MAX} 字上限（请先精简再存）`);
  }

  const check = await verifyDraftEvidence(storage, run);
  const gate = draftGate(input.kind, check.valid, check.invalid);
  const now = options.now;
  if (!gate.allow) {
    // 拒绝也要留痕：gate='reject' + 原因码，绝不只让页面报错而账本无痕
    await appendPersistAudit(storage, {
      run, now, actor: options.actor, gate: 'reject', kind: input.kind,
      evidenceCount: check.valid, strength: null,
      code: gate.code ?? 'E_EVIDENCE_INSUFFICIENT', reason: gate.reason ?? '',
      reflectionId: null, version: null, topicKey: null,
      invalidRefs: check.invalid_refs,
    });
    throw new Error(`${gate.code ?? 'E_EVIDENCE_INSUFFICIENT'}：${gate.reason ?? '证据不足'}`);
  }

  const topicKey = input.topic_key ?? defaultTopicKey(run.project_id, run.query);
  const existing = await store.listReflections({ project_id: run.project_id, topic_key: topicKey, limit: 1 });
  const prior = existing[0] ?? null;
  const reflectionId = prior ? prior.reflection_id : `ref_${ulid()}`;
  const version = prior ? Math.max(1, Math.floor(prior.version)) + 1 : 1;
  const createdAt = prior ? prior.created_at : now;
  const contentHash = sha256hex(content);

  const evidence: ReflectionEvidenceRecord[] = check.items.map((item) => ({
    reflection_id: reflectionId,
    version,
    ref: item.ref,
    mem_id: item.mem_id,
    layer: item.layer,
    mem_version: item.mem_version,
    content_hash: item.content_hash,
    excerpt_hash: item.excerpt_hash,
    score: item.score,
    recall_request_id: item.recall_request_id,
  }));

  const record: ReflectionRecord = {
    reflection_id: reflectionId,
    project_id: run.project_id,
    kind: input.kind,
    status: 'draft',
    title: input.title ?? null,
    content,
    scope: null,
    topic_key: topicKey,
    conclusions: run.conclusions ?? null,
    uncertainties: run.uncertainties ?? null,
    conflicts: run.conflicts ?? null,
    source_run_id: run.request_id,
    model: run.model,
    prompt_version: run.prompt_version,
    policy_version: run.policy_version,
    version,
    content_hash: contentHash,
    superseded_by: null,
    expires_at: null,
    // 这次落稿刚刚逐条复核通过，如实记为「此刻已验」
    last_verified_at: now,
    created_at: createdAt,
    updated_at: now,
    ...(run.user_id === undefined ? {} : { user_id: run.user_id }),
    ...(run.team_id === undefined ? {} : { team_id: run.team_id }),
    ...(run.enterprise_id === undefined ? {} : { enterprise_id: run.enterprise_id }),
  };

  const bundle: ReflectionBundle = {
    reflection: record,
    version: {
      reflection_id: reflectionId,
      version,
      content,
      content_hash: contentHash,
      status: 'draft',
      actor: options.actor,
      reason: `OPT-4 反思草稿（run=${run.request_id}，证据 ${check.valid} 条）`,
      created_at: now,
    },
    evidence,
    // 不做「草稿互链」：关系边必须有真实语义（支持/矛盾/细化/取代），
    // 同题多版已由 topic_key + version 表达，凭空连一条 supports 等于编造关系。
    links: [],
  };
  await store.saveReflection(bundle);

  const strength: EvidenceStrength = gate.strength ?? 'single';
  await appendPersistAudit(storage, {
    run, now, actor: options.actor, gate: 'pass', kind: input.kind,
    evidenceCount: check.valid, strength,
    code: null, reason: '',
    reflectionId, version, topicKey,
    invalidRefs: [],
  });

  return {
    reflection_id: reflectionId,
    version,
    kind: input.kind,
    status: 'draft',
    evidence_count: check.valid,
    evidence_strength: strength,
    topic_key: topicKey,
    created: prior === null,
    content_hash: contentHash,
  };
}

interface PersistAuditArgs {
  run: ReflectRunRecord;
  now: number;
  actor: string;
  gate: 'pass' | 'reject';
  kind: ReflectionDraftKind;
  evidenceCount: number;
  strength: EvidenceStrength | null;
  code: string | null;
  reason: string;
  reflectionId: string | null;
  version: number | null;
  topicKey: string | null;
  invalidRefs: string[];
}

/** 审计只记结构与计数：草稿正文一个字都不进账本（与 layer_refine 同口径） */
async function appendPersistAudit(
  storage: Pick<StorageBackend, 'appendAudit'>,
  args: PersistAuditArgs,
): Promise<void> {
  const { run, now } = args;
  try {
    await storage.appendAudit({
      request_id: run.request_id,
      action: 'memory_op',
      ts: now,
      project_id: run.project_id,
      ...(run.user_id === undefined ? {} : { user_id: run.user_id }),
      ...(run.team_id === undefined ? {} : { team_id: run.team_id }),
      ...(run.enterprise_id === undefined ? {} : { enterprise_id: run.enterprise_id }),
      detail: {
        op: 'reflect_persist',
        gate: args.gate,
        kind: args.kind,
        evidence_count: args.evidenceCount,
        evidence_strength: args.strength,
        ...(args.reflectionId ? { reflection_id: args.reflectionId } : {}),
        ...(args.version === null ? {} : { version: args.version }),
        ...(args.topicKey ? { topic_key: args.topicKey } : {}),
        source_request_id: run.request_id,
        writeback: 'suggest',
        actor: args.actor,
        ...(args.code ? { error_code: args.code } : {}),
        ...(args.reason ? { error: args.reason.slice(0, 300) } : {}),
        ...(args.invalidRefs.length ? { invalid_evidence_refs: args.invalidRefs.slice(0, 20) } : {}),
      },
    });
  } catch {
    // 审计失败不阻断已经落库的草稿；但也不假装写成了——调用方拿到的是落库结果本身
  }
}

export interface SearchReflectionsInput {
  project_id: string;
  query: string;
  limit?: number;
  include_drafts?: boolean;
}

export interface ReflectionSearchHit {
  reflection_id: string;
  version: number;
  kind: ReflectionKind;
  status: ReflectionStatus;
  title: string | null;
  /** 截断后的正文（≤ SEARCH_EXCERPT_MAX） */
  excerpt: string;
  truncated: boolean;
  score: number;
  match_terms: string[];
  evidence_refs: string[];
  evidence_count: number;
  evidence_strength: EvidenceStrength;
  topic_key: string | null;
  updated_at: number;
}

export interface SearchReflectionsResult {
  scanned: number;
  /** 词法命中条数（排序前） */
  matched: number;
  hits: ReflectionSearchHit[];
  /** 本机词法检索的口径说明，页面直接展示，不夸大召回率 */
  method: 'local_lexical_v1';
}

export function parseSearchReflectionsInput(raw: unknown): SearchReflectionsInput {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('E_INVALID_ARGUMENT：检索参数必须为对象');
  const input = raw as Record<string, unknown>;
  const projectId = typeof input.project_id === 'string' ? input.project_id.trim() : '';
  if (!projectId || projectId.length > 128) throw new Error('E_INVALID_ARGUMENT：project_id 必填且不超过 128 字符');
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  if (!query) throw new Error('E_INVALID_ARGUMENT：query 不能为空');
  if (query.length > 500) throw new Error('E_INVALID_ARGUMENT：query 不超过 500 字');
  const limit = input.limit === undefined ? 10 : input.limit;
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 50) {
    throw new Error('E_INVALID_ARGUMENT：limit 须为 1–50 的整数');
  }
  if (input.include_drafts !== undefined && typeof input.include_drafts !== 'boolean') {
    throw new Error('E_INVALID_ARGUMENT：include_drafts 必须为布尔值');
  }
  return {
    project_id: projectId,
    query,
    limit: limit as number,
    include_drafts: input.include_drafts === true,
  };
}

/** 命中词：query token 与正文 token 的交集，标识符优先，去重后最多 20 个 */
export function matchTerms(queryTokens: readonly string[], docTokens: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of queryTokens) {
    if (!docTokens.has(t) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  // 标识符（含路径/符号/ID）更能说明「为什么命中」，排在前面
  out.sort((a, b) => {
    const ai = /[/.#:()]|^(mem_|id_|uuid|sha|did:|cid:|0x)/.test(a) ? 0 : 1;
    const bi = /[/.#:()]|^(mem_|id_|uuid|sha|did:|cid:|0x)/.test(b) ? 0 : 1;
    return ai - bi;
  });
  return out.slice(0, 20);
}

/**
 * 本地词法检索（500 条有界）。
 * 排序：覆盖率降序 → updated_at 降序 → reflection_id 升序（确定性）。
 * 弱证据（single）默认不可见；`include_drafts` 才放开 draft，但 single 仍只在 include_drafts 下可见。
 */
export async function searchReflections(
  storage: Pick<StorageBackend, 'appendAudit'> & { reflections?: StorageBackend['reflections'] },
  input: SearchReflectionsInput,
): Promise<SearchReflectionsResult> {
  // 内核也校验一次：IPC 已 parse，但直接调用（测试/内部）也必须挡住空查询
  if (!input.project_id || !input.project_id.trim()) throw new Error('E_INVALID_ARGUMENT：project_id 不能为空');
  if (!input.query || !input.query.trim()) throw new Error('E_INVALID_ARGUMENT：query 不能为空');
  const store = storage.reflections;
  if (!store) throw new Error('E_NOT_SUPPORTED：本机后端未装配派生知识库，无法检索');
  const rows = await store.listReflections({ project_id: input.project_id, limit: SEARCH_SCAN_LIMIT });
  const scanned = rows.length;
  const allowed = new Set<ReflectionStatus>(input.include_drafts ? SEARCH_DRAFT_STATUS : SEARCH_DEFAULT_STATUS);
  const queryTokens = tokenize(input.query);

  const scored: Array<{ row: ReflectionRecord; score: number; docTokens: Set<string> }> = [];
  for (const row of rows) {
    if (!allowed.has(row.status)) continue;
    const docTokens = new Set(tokenize(`${row.title ?? ''} ${row.content}`));
    const score = tokenCoverageWeighted(queryTokens, docTokens);
    if (score <= 0) continue;
    scored.push({ row, score, docTokens });
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.row.updated_at !== a.row.updated_at) return b.row.updated_at - a.row.updated_at;
    return a.row.reflection_id < b.row.reflection_id ? -1 : 1;
  });

  const hits: ReflectionSearchHit[] = [];
  for (const { row, score, docTokens } of scored) {
    if (hits.length >= (input.limit ?? 10)) break;
    const evidence = await store.listReflectionEvidence(row.reflection_id, row.version);
    const strength: EvidenceStrength = evidence.length >= EVIDENCE_MIN_FOR_DRAFT ? 'multi' : 'single';
    // 弱证据默认排除：即使它状态是 active，也不让「一条证据支撑的模型观点」被当既有知识读到
    if (strength === 'single' && !input.include_drafts) continue;
    const full = row.content ?? '';
    const excerpt = full.length > SEARCH_EXCERPT_MAX ? full.slice(0, SEARCH_EXCERPT_MAX) : full;
    hits.push({
      reflection_id: row.reflection_id,
      version: row.version,
      kind: row.kind,
      status: row.status,
      title: row.title,
      excerpt,
      truncated: full.length > SEARCH_EXCERPT_MAX,
      score: Math.round(score * 10000) / 10000,
      match_terms: matchTerms(queryTokens, docTokens),
      evidence_refs: evidence.map((e) => e.ref),
      evidence_count: evidence.length,
      evidence_strength: strength,
      topic_key: row.topic_key,
      updated_at: row.updated_at,
    });
  }

  return { scanned, matched: scored.length, hits, method: 'local_lexical_v1' };
}
