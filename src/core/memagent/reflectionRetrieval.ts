// S1-B（2026-12-07）：派生知识的读路径校验（规格 REFLECT-HINDSIGHT-ALIGN §6.5 / G06 / §7.3）。
//
// 只做一件事：把「派生记录引用的源记忆还准不准」这件事查清楚，并把不准的标成 stale_pending。
// 这是 G06 里的**权威读路径**——不依赖后台 outbox 有没有跑到，每次 Reflect 前一问就知道结果。
//
// S1-B2 追加：派生证据的选择与注入准备（规格 §7.3）——与 stale 校验共用同一条哈希判定。
//
// S1-B3（2026-12-07，用户拍板）追加：**源恢复后自动复活**。此前规格禁止自动复活（只能 refresh 出新版本），
// 实际运维里源被回滚/撤销删除后还要人工 refresh 一遍，代价远大于收益。现在的口径：
// 只有 `stale_pending` 且「当前版本证据非空、全部哈希与当下源一致、未过期」才回 `active`，
// 带 `from:'stale_pending'` 守卫（revoked / superseded 永不被这条路径拉起），并把 `last_verified_at` 记为本次复核时间。
// 没有证据可复核的记录不复活——「没有反例」不等于「已验证」。
//
// 明确不做（后续切片）：后台 sweep 定时器（S1-4）、outbox 入队（写路径）。
//
// 两条纪律：
// 1) 判定复用 `propagateReflectionStaleness` 这一条规则，不在本文件写第二套「什么叫过期」；
// 2) 任何存储异常都降级为「本次没检查」（skipped_reason），绝不拖挂 Reflect 主流程。
import { propagateReflectionStaleness, type ReflectionLifecycleRecord } from './lifecycleProposal.ts';
import { sanitizeL1 } from './layerRules.ts';
import type { ReflectionEvidenceRecord, ReflectionKind, ReflectionRecord } from './reflectionStore.ts';
import { sha256hex } from './sync.ts';
import type { StorageBackend } from './types.ts';

/**
 * 源记忆已不存在（删除 / 合并 / 被清）时的哨兵哈希。
 * 真实 sha256 恒为 64 位十六进制，永远不可能等于它 → 走 `propagateReflectionStaleness`
 * 的「哈希不一致」分支，不必为 deleted 另写一条判定规则。
 */
export const MISSING_SOURCE_HASH = '!source_missing';

/** 单次校验最多看多少条 active 记录（防止一条脏库把 Reflect 拖慢） */
export const STALE_SWEEP_MAX_ROWS = 200;

export type EvidenceSourceLookup = (mem_id: string) => string | null;

export interface EvidenceVerifyResult {
  /** 全部证据的源记忆哈希仍与引用时一致 */
  valid: boolean;
  /** 源记忆内容已变（哈希不一致）的 mem_id */
  changed: string[];
  /** 源记忆已不存在 / 已删除的 mem_id */
  missing: string[];
}

/**
 * 逐条比对「引用时的 content_hash」与「当前源记忆哈希」。
 * lookup 返回 null 表示源记忆已不可用（不存在或已删除），不是「哈希为空」。
 */
export function verifyReflectionEvidence(
  evidence: ReflectionEvidenceRecord[],
  lookup: EvidenceSourceLookup,
): EvidenceVerifyResult {
  const changed: string[] = [];
  const missing: string[] = [];
  for (const row of evidence) {
    const current = lookup(row.mem_id);
    if (current === null) { missing.push(row.mem_id); continue; }
    if (current !== row.content_hash) changed.push(row.mem_id);

  }
  return { valid: changed.length === 0 && missing.length === 0, changed, missing };
}

export interface StaleSweepResult {
  /** 本次实际校验了几条标签记录（active + stale_pending；0 = 没有派生记录或端口不可用） */
  checked: number;
  /** 本次真的被标成 stale_pending 的 reflection_id（未真正改成的不会出现在这里） */
  stale_marked: string[];
  /** S1-B3：本次由 stale_pending 真回 active 的 reflection_id（源恢复 / 回滚后自动复活） */
  revived: string[];
  /** 端口缺失 / 存储异常时的降级原因；如实上报，调用方写进审计，不假装检查过 */
  skipped_reason?: 'storage_unsupported' | 'store_failed';
}

/**
 * 读路径 stale 校验 + 复活：取本项目 active / stale_pending 派生记录 → 复核当前版本全部证据 →
 * 不一致的标 stale_pending；stale_pending 里证据齐全且重新一致的回到 active。绝不抛错。
 */
export async function sweepStaleReflections(
  storage: StorageBackend,
  opts: { project_id: string; now: number; max?: number },
): Promise<StaleSweepResult> {
  const store = storage.reflections;
  if (!store) return { checked: 0, stale_marked: [], revived: [], skipped_reason: 'storage_unsupported' };
  try {
    const limit = opts.max ?? STALE_SWEEP_MAX_ROWS;
    const activeRows: ReflectionRecord[] = await store.listReflections({
      project_id: opts.project_id, status: 'active', limit,
    });
    // S1-B3：stale_pending 也进扫描范围——不然源恢复后永远没人把记录拉回来
    const staleRows: ReflectionRecord[] = await store.listReflections({
      project_id: opts.project_id, status: 'stale_pending', limit,
    });
    const rows = [...activeRows, ...staleRows];
    if (rows.length === 0) return { checked: 0, stale_marked: [], revived: [] };

    // 先把每条记录「当前版本」的证据取齐，再统一查源记忆哈希：
    // 同一条源记忆可能被多条记录引用，哈希只查一次。
    const evidenceByRow = new Map<string, ReflectionEvidenceRecord[]>();
    const memIds = new Set<string>();
    for (const row of rows) {
      const evidence = await store.listReflectionEvidence(row.reflection_id, row.version);
      evidenceByRow.set(row.reflection_id, evidence);
      for (const e of evidence) memIds.add(e.mem_id);
    }
    const hashCache = new Map<string, string | null>();
    for (const mem_id of memIds) {
      const memory = await storage.getMemory(mem_id);
      hashCache.set(mem_id, memory && !memory.deleted ? sha256hex(memory.content) : null);
    }

    // 逐条复核：判定只在 verifyReflectionEvidence 里做一次，这里不写第二套「什么叫过期」
    const lifecycle: ReflectionLifecycleRecord[] = [];
    const changed = new Map<string, string>();
    const revivable: string[] = [];
    for (const row of rows) {
      const evidence = evidenceByRow.get(row.reflection_id) ?? [];
      const verdict = verifyReflectionEvidence(evidence, (mem_id) => hashCache.get(mem_id) ?? null);
      if (row.status === 'active') {
        lifecycle.push({
          reflection_id: row.reflection_id,
          project_id: row.project_id,
          status: row.status,
          evidence: evidence.map((e) => ({ mem_id: e.mem_id, content_hash: e.content_hash })),
        });
        for (const mem_id of verdict.missing) changed.set(mem_id, MISSING_SOURCE_HASH);
        for (const mem_id of verdict.changed) {
          const current = hashCache.get(mem_id);
          if (current) changed.set(mem_id, current);
        }
        continue;
      }
      // 复活门槛（三条同时满足）：证据非空、全部哈希当下仍一致、没有过期
      if (evidence.length === 0) continue;
      if (row.expires_at !== null && row.expires_at <= opts.now) continue;
      if (verdict.valid) revivable.push(row.reflection_id);
    }

    const staleMarked: string[] = [];
    if (changed.size > 0) {
      const flagged = propagateReflectionStaleness(
        lifecycle,
        [...changed].map(([mem_id, content_hash]) => ({ mem_id, content_hash })),
        opts.now,
      );
      for (const { record } of flagged) {
        // 只在「当前仍是 active」时推进：并发里已经被别人标过 / 撤过的，不覆盖
        const ok = await store.setReflectionStatus(record.reflection_id, 'stale_pending', {
          now: opts.now,
          from: 'active',
        });
        if (ok) staleMarked.push(record.reflection_id);
      }
    }

    const revived: string[] = [];
    for (const reflection_id of revivable) {
      // from 守卫：只拉起 stale_pending；revoked / superseded 永远不会被这条路径改回来
      const ok = await store.setReflectionStatus(reflection_id, 'active', {
        now: opts.now,
        from: 'stale_pending',
        verified_at: opts.now,
      });
      if (ok) revived.push(reflection_id);
    }
    return { checked: rows.length, stale_marked: staleMarked, revived };
  } catch {
    return { checked: 0, stale_marked: [], revived: [], skipped_reason: 'store_failed' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// S1-B2：派生证据进入 Reflect（规格 §7.3 / §8.2 / §10.1）
//
// 只做「挑哪些、复核后给多少条、按什么字段交给 prompt」；注入本身在 reflectionService 里：
// - 只在 Reflect 内加载（Recall 不注入，避免把观点当事实）；
// - 上限 = min(3, floor(证据预算 / 3))；
// - 每条必须在本次**重新校验全部证据哈希**，不一致/源已删 → 不注入，记 skipped；
// - 这里只读，不写 stale 状态（那是 sweepStaleReflections 的职责，不重复实现第二把刀）。

/** 注入 prompt 的一条派生证据（`M*`）；`excerpt` 已脱敏，去向只在 Reflect 内部 */
export interface DerivedEvidence {
  ref: string;
  reflection_id: string;
  version: number;
  kind: ReflectionKind;
  /** 该派生知识开始有效的时间；§6.2 无 valid_from 列，如实取 created_at */
  valid_from: number;
  /** 本次复核通过的时间（≠ 记录里的 last_verified_at，后者可能从未复核过） */
  verified_at: number;
  excerpt: string;
}

export type DerivedSkipReason =
  | 'storage_unsupported' | 'store_failed' | 'disabled'
  | 'no_relevant' | 'expired' | 'stale' | 'empty' | 'budget';

export interface DerivedSkip {
  reason: DerivedSkipReason;
  count: number;
}

export interface DerivedLoadResult {
  items: DerivedEvidence[];
  /** 本次没注入的原因与条数；调用方原样写审计，不假装注入过 */
  skipped: DerivedSkip[];
}

/** §7.3：最多 3 条 */
export const DERIVED_MAX_ITEMS = 3;
/** 单条正文进入 prompt 的字符上限（超长截断，不靠 prompt 预算兜底） */
export const DERIVED_EXCERPT_MAX = 400;
/** 先按相关度取这么多候选再复核证据，避免一条脏库把 Reflect 拖慢 */
export const DERIVED_CANDIDATE_MAX = 20;

/** 注入条数上限：不超过证据预算的 1/3，且最多 3 条（low=1 / medium=2 / high=3） */
export function derivedItemCap(maxEvidence: number): number {
  return Math.min(DERIVED_MAX_ITEMS, Math.max(0, Math.floor(maxEvidence / 3)));
}

/**
 * 查询词切分：拉丁词（≥2 字符）+ 中文二元组。
 * 只用于「这条派生知识跟本次问题有没有关系」，不参与打分排序之外的任何计算。
 */
export function queryTerms(query: string): string[] {
  const lower = query.toLowerCase();
  const latin = lower.match(/[a-z0-9_]{2,}/g) ?? [];
  const grams: string[] = [];
  for (const run of lower.replace(/[^\u4e00-\u9fa5]+/g, ' ').split(/\s+/)) {
    if (!run) continue;
    if (run.length <= 2) { grams.push(run); continue; }
    for (let i = 0; i + 2 <= run.length; i += 1) grams.push(run.slice(i, i + 2));
  }
  return [...new Set([...latin, ...grams])];
}

/** 相关度 = 标题/主题键/正文里出现的查询词个数（去重后计） */
export function relevanceOf(terms: string[], text: string): number {
  const haystack = text.toLowerCase();
  let hit = 0;
  for (const term of terms) if (haystack.includes(term)) hit += 1;
  return hit;
}

function skipCount(skipped: Map<DerivedSkipReason, number>, reason: DerivedSkipReason, n = 1): void {
  skipped.set(reason, (skipped.get(reason) ?? 0) + n);
}

function toSkips(skipped: Map<DerivedSkipReason, number>): DerivedSkip[] {
  return [...skipped].map(([reason, count]) => ({ reason, count }));
}

/**
 * 选择并复核本次可注入的派生证据。绝不抛错：
 * 存储缺失/读错 → `skipped.reason` 如实上报，Reflect 照常只用原始事实跑完。
 */
export async function loadDerivedEvidence(
  storage: StorageBackend,
  opts: { project_id: string; query: string; max_evidence: number; now: number; limit?: number },
): Promise<DerivedLoadResult> {
  const store = storage.reflections;
  if (!store) return { items: [], skipped: [{ reason: 'storage_unsupported', count: 1 }] };
  const cap = Math.max(0, Math.min(opts.limit ?? DERIVED_MAX_ITEMS, derivedItemCap(opts.max_evidence)));
  if (cap === 0) return { items: [], skipped: [] };

  const skipped = new Map<DerivedSkipReason, number>();
  let rows: ReflectionRecord[];
  try {
    rows = await store.listReflections({
      project_id: opts.project_id,
      status: 'active',
      limit: STALE_SWEEP_MAX_ROWS,
    });
  } catch {
    return { items: [], skipped: [{ reason: 'store_failed', count: 1 }] };
  }
  if (rows.length === 0) return { items: [], skipped: [] };

  const terms = queryTerms(opts.query);
  const ranked: Array<{ row: ReflectionRecord; relevance: number }> = [];
  for (const row of rows) {
    if (row.kind !== 'observation' && row.kind !== 'mental_model') { skipCount(skipped, 'no_relevant'); continue; }
    // 过期记录不再注入（清理任务未接，读路径自己守住）
    if (row.expires_at !== null && row.expires_at <= opts.now) { skipCount(skipped, 'expired'); continue; }
    const relevance = relevanceOf(terms, `${row.title ?? ''} ${row.topic_key ?? ''} ${row.content}`);
    if (relevance === 0) { skipCount(skipped, 'no_relevant'); continue; }
    ranked.push({ row, relevance });
  }
  // §7.3 排序：相关度 → 心理模型优先 → 最近复核时间 → 证据条数（在下面补）→ 更新时间
  ranked.sort((a, b) => b.relevance - a.relevance
    || (a.row.kind === b.row.kind ? 0 : a.row.kind === 'mental_model' ? -1 : 1)
    || (b.row.last_verified_at ?? -1) - (a.row.last_verified_at ?? -1)
    || b.row.updated_at - a.row.updated_at);

  const candidates = ranked.slice(0, DERIVED_CANDIDATE_MAX);
  const hashCache = new Map<string, string | null>();
  const hashOf = async (mem_id: string): Promise<string | null> => {
    if (hashCache.has(mem_id)) return hashCache.get(mem_id) ?? null;
    const memory = await storage.getMemory(mem_id);
    const hash = memory && !memory.deleted ? sha256hex(memory.content) : null;
    hashCache.set(mem_id, hash);
    return hash;
  };

  const items: DerivedEvidence[] = [];
  const pool: Array<{
    row: ReflectionRecord; relevance: number; count: number; evidence: ReflectionEvidenceRecord[];
  }> = [];
  for (const candidate of candidates) {
    let evidence: ReflectionEvidenceRecord[];
    try {
      evidence = await store.listReflectionEvidence(candidate.row.reflection_id, candidate.row.version);
    } catch {
      skipCount(skipped, 'store_failed');
      continue;
    }
    pool.push({ ...candidate, count: evidence.length, evidence });
  }
  // 证据条数参与排序（§7.3）；哈希复核放在排序之后，只对可能被注入的候选查一次
  pool.sort((a, b) => b.relevance - a.relevance
    || (a.row.kind === b.row.kind ? 0 : a.row.kind === 'mental_model' ? -1 : 1)
    || (b.row.last_verified_at ?? -1) - (a.row.last_verified_at ?? -1)
    || b.count - a.count
    || b.row.updated_at - a.row.updated_at);

  for (const candidate of pool) {
    if (items.length >= cap) break;
    // 判定只在 verifyReflectionEvidence 里做一次（与 sweep 同一条规则）
    const hashes = new Map<string, string | null>();
    for (const e of candidate.evidence) hashes.set(e.mem_id, await hashOf(e.mem_id));
    const verdict = verifyReflectionEvidence(candidate.evidence, (mem_id) => hashes.get(mem_id) ?? null);
    if (!verdict.valid) { skipCount(skipped, 'stale'); continue; }
    const excerpt = sanitizeL1(candidate.row.content).trim().slice(0, DERIVED_EXCERPT_MAX);
    if (!excerpt) { skipCount(skipped, 'empty'); continue; }
    items.push({
      ref: `M${items.length + 1}`,
      reflection_id: candidate.row.reflection_id,
      version: candidate.row.version,
      kind: candidate.row.kind,
      valid_from: candidate.row.created_at,
      verified_at: opts.now,
      excerpt,
    });
  }
  return { items, skipped: toSkips(skipped) };
}
