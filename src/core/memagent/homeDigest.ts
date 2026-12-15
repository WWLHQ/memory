// 首页数据聚合（内核侧，2026-12-12）：
// 把原先在渲染层 getHomeFeed 里「拉全量 listMemoriesLean + 24h 审计窗口再本地推导」的那一段搬到主进程，
// 与批次81 的 AuditDigest 同一思路：全量口径一个不少，但跨进程只下发「几个数字 + 最多 120 个图谱节点」。
// 纯函数，不依赖 electron / window / React —— 主进程、内存后端与测试走同一份实现。
import type { AuditRecord, Memory } from './types.ts';
import type { AnomalyItem, ActiveMemory, TodoItem } from '../../types/home.ts';
import type { Gain } from '../../types/agentOnboard.ts';
import { findParamsSnapshot, isInternalPrefRow } from './paramsSnapshot.ts';
import { isInternalRecallAudit, normalizeUnitPrice } from './recallInsight.ts';
import { computeCrossAgentReuse, computeOnboardGains, emptyOnboardGains } from './onboardGains.ts';
import { deriveLayerGraph, emptyLayerGraph, type LayerGraph } from './layerGraph.ts';
import { isL0LockedText } from './errors.ts';
import { digestAuditRows, type AuditDigest } from './ledgerView.ts';

/** 明细窗口：异常 / 近 1h 召回行 / 待办溯源只看最近 24 小时（全量计数走 digest） */
export const HOME_AUDIT_DETAIL_WINDOW_MS = 24 * 3_600_000;

/**
 * L0 写密钥锁定异常只看最近 30 分钟：采集器每 5min 一轮（失败按 41-D 退避），
 * 解锁写密钥后下一轮就没有新失败行了——按全量历史计数会让这条 error 永远挂着，那就是假警报。
 */
export const L0_LOCK_ANOMALY_WINDOW_MS = 30 * 60_000;

/** 下发到渲染层的异常上限（真信号不该被刷屏埋掉；error 已置顶） */
export const HOME_ANOMALY_CAP = 50;

export type HomeStrataLayer = 'L0' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6';

export interface HomeStrataCount {
  layer: HomeStrataLayer;
  count: number;
}

/** 概览页用的数值快照（全部来自同一份账本） */
export interface HomeFacts {
  /** 内核记忆主表条数 */
  memories: number;
  /** 审计流水累计条数 */
  audits: number;
  /** 今日 00:00 起 action=write 条数 */
  writeToday: number;
  /** 今日 00:00 起 action=recall 条数 */
  recallToday: number;
  /** 近 1 小时 action=recall 条数（首页「近 1 小时召回」口径） */
  recallHour?: number;
  /** 含 conflict_id 的记忆条数（冲突标记；不等于裁决队列条数） */
  conflicts: number;
  /** 冷/休眠/归档记忆条数（用户可见「冷 / 归档」口径） */
  coldOrArchived?: number;
}

/** 首页「近 1 小时召回」一行：全部取自已落库的 recall 审计，不生成示例行。 */
export interface HomeRecallRow {
  /** 真实 query；账本未记录时为空串（UI 显示「未记录查询」） */
  query: string;
  /** 本次真实命中条数 */
  hits: number;
  /** 命中候选的 relevance 均值（0–100）；账本无 mems_detail 时为 null */
  qualityPct: number | null;
  /** 命中记忆真实所属层（去重，按命中顺序）；账本查不到对应记忆时为空 */
  layers: HomeStrataLayer[];
  /** 审计时间（epoch ms） */
  at: number;
  /** 真实 request_id；账本缺失时为空串 */
  request_id: string;
}

/** 最近入库的真实记忆（记忆助手「最近记住了什么」用；只取可读正文，不碰 L0 密文） */
export interface HomeRecentMemory {
  mem_id: string;
  title: string;
  layer: Exclude<HomeStrataLayer, 'L0'>;
  created_at: number;
  category: string;
}

/** 首页聚合结果（主进程一次算好；渲染层不再为几行明细搬全量账本） */
export interface HomeDigest {
  raw: {
    gains: Gain[];
    anomalies: AnomalyItem[];
    activeMemories: ActiveMemory[];
    todos: TodoItem[];
  };
  graph: LayerGraph;
  effectGains: Gain[];
  facts: HomeFacts;
  strata: HomeStrataCount[];
  recentRecalls: HomeRecallRow[];
  recentMemories: HomeRecentMemory[];
  /** 顶栏同步态原料：待回传条数与最近一条真实同步审计时间 */
  pendingSync: number;
  lastReconcileAt: number;
}

function asRecord(detail: unknown): Record<string, unknown> {
  return (detail && typeof detail === 'object' ? detail : {}) as Record<string, unknown>;
}

/** 审计里**最后一次「写密钥解锁」**的时间戳（0 = 账本里还没有解锁记录） */
function lastWriteUnlockTs(audits: readonly AuditRecord[]): number {
  let last = 0;
  for (const a of audits) {
    if (a.action !== 'security_change') continue;
    const op = String(asRecord(a.detail).op ?? '');
    if (op === 'l0_write_unlock' || op === 'l0_write_unlock_member') {
      if (typeof a.ts === 'number' && a.ts > last) last = a.ts;
    }
  }
  return last;
}

/**
 * 异常速览（真实）：从内核审计派生——反代理降级 / 召回证据稀薄 / 召回零命中 / L0 写密钥锁定。
 * 解锁之前的被挡已被解锁动作消化：只统计「最后一次解锁之后」发生的被挡（仍然锁着才算数）。
 */
export function deriveKernelAnomalies(
  audits: readonly AuditRecord[],
  now = Date.now(),
  windowMs = L0_LOCK_ANOMALY_WINDOW_MS,
): AnomalyItem[] {
  const out: AnomalyItem[] = [];
  let l0LockedCount = 0;
  let l0LockedLastId = '';
  const unlockedAt = lastWriteUnlockTs(audits);
  for (const a of audits) {
    const d = asRecord(a.detail);
    if (a.action === 'llm_fallback') {
      out.push({
        level: 'error',
        title: 'LLM 反代理降级',
        detail: `${String(d.source ?? '?')} · ${String(d.reason ?? '?')} (${String(d.code ?? '?')})`,
        request_id: a.request_id,
      });
    } else if (a.action === 'recall') {
      if (d.evidence_thin === true) {
        out.push({ level: 'warn', title: '召回证据稀薄', detail: `query=${String(d.query ?? '?')}`, request_id: a.request_id });
      } else if (Number(d.hits ?? -1) === 0) {
        out.push({ level: 'warn', title: '召回零命中', detail: `query=${String(d.query ?? '?')}`, request_id: a.request_id });
      }
    } else if (a.action === 'write' && a.ts >= now - windowMs && a.ts > unlockedAt && isL0LockedText(String(d.error ?? ''))) {
      l0LockedCount++;
      l0LockedLastId = a.request_id;
    }
  }
  if (l0LockedCount > 0) {
    out.push({
      level: 'error',
      title: 'L0 写密钥未解锁：写入被挡',
      detail: `近 ${Math.round(windowMs / 60_000)} 分钟 ${l0LockedCount} 条没入库（不是内容问题）· 输入管理密码解锁写密钥后会自动重采`,
      request_id: l0LockedLastId,
    });
  }
  return out;
}

/** error 置顶、去重、截断（无 request_id 的行按标题+明细去重） */
export function finalizeAnomalies(items: readonly AnomalyItem[], limit = 8): AnomalyItem[] {
  const seen = new Set<string>();
  return [...items]
    .sort((a, b) => (a.level === 'error' ? 0 : 1) - (b.level === 'error' ? 0 : 1))
    .filter((a) => {
      const key = a.request_id || `no-rid|${a.title}|${a.detail}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

/**
 * 待办（真实）：含 conflict_id 的记忆只作「冲突标记」，不冒充已入队的待裁决冲突。
 * request_id 必须来自真实冲突审计；账本没有这类审计 → 留空串（绝不编造）。
 */
export function deriveTodos(memories: readonly Memory[], audits: readonly AuditRecord[]): TodoItem[] {
  const conflicts = memories.filter((m) => Boolean((m as { conflict_id?: unknown }).conflict_id));
  if (conflicts.length === 0) return [];
  const first = conflicts[0] as Memory & { conflict_id?: unknown };
  const conflictId = typeof first.conflict_id === 'string' ? first.conflict_id : '';
  const requestId = findConflictRequestId(first.mem_id, conflictId, audits);
  return [
    {
      label: `冲突标记 ${conflicts.length} 条`,
      detail: '是否待裁决以「冲突裁决」页为准',
      request_id: requestId,
      kind: 'dispute',
    },
  ];
}

/** 在真实审计里找「这条冲突/记忆」的 request_id；找不到返回 ''（绝不编造） */
function findConflictRequestId(memId: string, conflictId: string, audits: readonly AuditRecord[]): string {
  const CONFLICT_ACTIONS = new Set<AuditRecord['action']>(['conflict_resolve']);
  const refsOf = (detail: unknown): string[] => {
    const d = asRecord(detail);
    const list: string[] = [];
    for (const k of ['old_id', 'new_id', 'mem_id', 'memory_id', 'conflict_id', 'merged_mem_id']) {
      const v = d[k];
      if (typeof v === 'string') list.push(v.split('@')[0]);
    }
    if (Array.isArray(d.mems)) for (const v of d.mems) if (typeof v === 'string') list.push(v.split('@')[0]);
    return list;
  };
  // 从最近往前找：优先最近一次真实处置
  for (let i = audits.length - 1; i >= 0; i--) {
    const a = audits[i];
    if (!CONFLICT_ACTIONS.has(a.action) || !a.request_id) continue;
    const refs = refsOf(a.detail);
    if ((conflictId && refs.includes(conflictId)) || refs.includes(memId)) return a.request_id;
  }
  return '';
}

/** 最近入库：按真实 created_at 倒序，只取有可读正文的未删除记忆；不补示例、不取 L0 密文。 */
export function deriveRecentMemories(memories: readonly Memory[], limit = 3): HomeRecentMemory[] {
  const rows = memories
    .filter((m) => m.deleted !== true && typeof m.created_at === 'number' && Number.isFinite(m.created_at) && m.created_at > 0)
    .slice()
    .sort((a, b) => b.created_at - a.created_at);
  const out: HomeRecentMemory[] = [];
  for (const m of rows) {
    if (String(m.layer) === 'L0') continue;
    const text = String(m.content ?? m.content_l1 ?? '').trim();
    if (!text) continue;
    out.push({
      mem_id: m.mem_id,
      title: text.length > 60 ? `${text.slice(0, 60)}…` : text,
      layer: m.layer as Exclude<HomeStrataLayer, 'L0'>,
      created_at: m.created_at,
      category: String(m.category),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 近 1 小时召回行（纯函数）：倒序取最近 limit 条 recall 审计。
 * 层级来自同一份 memories 的 mem_id→layer；质量来自 mems_detail 的 relevance 均值。
 * 任一字段账本没记就留空/null，绝不补数。
 */
export function deriveRecentRecalls(
  audits: readonly AuditRecord[],
  memories: readonly Memory[],
  now: number,
  sinceMs: number,
  limit = 8,
): HomeRecallRow[] {
  const layerOf = new Map<string, HomeStrataLayer>();
  for (const m of memories) {
    const layer = (m as { layer?: unknown }).layer;
    if (typeof layer === 'string') layerOf.set(m.mem_id, layer as HomeStrataLayer);
  }
  const out: HomeRecallRow[] = [];
  for (let i = audits.length - 1; i >= 0 && out.length < limit; i--) {
    const a = audits[i];
    if (a.action !== 'recall' || typeof a.ts !== 'number' || a.ts < now - sinceMs) continue;
    const d = asRecord(a.detail);
    // 编码损坏的探针查询（连续 ? 或只剩替换符）不是真实召回：列表如实隐藏，不展示一串问号。
    const rawQuery = typeof d.query === 'string' ? d.query : '';
    if (/[?？]{2,}/.test(rawQuery) || /\uFFFD/.test(rawQuery) || !rawQuery.replace(/[\s?？\uFFFD]+/g, '')) continue;
    const mems = Array.isArray(d.mems) ? d.mems.filter((x): x is string => typeof x === 'string') : [];
    const layers: HomeStrataLayer[] = [];
    for (const id of mems) {
      const layer = layerOf.get(id);
      if (layer && !layers.includes(layer)) layers.push(layer);
    }
    const detailRows = Array.isArray(d.mems_detail) ? d.mems_detail : [];
    const relevances = detailRows
      .map((row) => (Array.isArray(row) && typeof row[1] === 'number' ? row[1] : null))
      .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0 && v <= 1);
    const qualityPct = relevances.length > 0
      ? Math.round((relevances.reduce((s, v) => s + v, 0) / relevances.length) * 100)
      : null;
    const hits = Number.isFinite(Number(d.hits)) ? Math.max(0, Number(d.hits)) : mems.length;
    out.push({
      query: rawQuery,
      hits,
      qualityPct,
      layers,
      at: a.ts,
      request_id: typeof a.request_id === 'string' ? a.request_id : '',
    });
  }
  return out;
}

const ledgerText = (s: unknown): string => typeof s === 'string' ? s.trim() : '';

/** L0 口径与 l0Split.decide 同源：拆库后 has_l0，未拆库老行原文在行上，三者并集且不重复。 */
function hasOriginal(m: Memory): boolean {
  return !!m.has_l0 || ledgerText(m.content_l0_enc).length > 0 || ledgerText(m.content_orig).length > 0;
}

/** 四卡（纯函数）：计数来自审计聚合摘要，不再为「累计动作」搬全量审计。 */
function buildGains(
  memories: readonly Memory[],
  totals: { total: number; recent: number; sinceMs: number },
  conflictCount: number,
): Gain[] {
  return [
    { icon: '🧠', title: '累计记忆', big: String(memories.length), desc: '内核记忆主表条数', src: '内核账本·实时' },
    { icon: '📝', title: '累计动作', big: String(totals.total), desc: '审计流水累计条数', src: '内核账本·实时' },
    { icon: '⚡', title: '近 1h 调用', big: String(totals.recent), desc: `审计 ts ≥ now−${Math.round(totals.sinceMs / 60000)}min`, src: '内核账本·实时' },
    { icon: '⚖', title: '冲突标记', big: String(conflictCount), desc: '含 conflict_id 的记忆', src: '内核账本·实时' },
  ];
}

/** 近 1h 召回 Top3：按 digest 的 mem_id 计频，补真实标题 / decay（行不在可见账本里就跳过） */
function deriveActiveMemories(digestTop: AuditDigest['recallTop'], memories: readonly Memory[]): ActiveMemory[] {
  const byId = new Map(memories.map((m) => [m.mem_id, m]));
  const out: ActiveMemory[] = [];
  for (const info of digestTop) {
    const m = byId.get(info.mem_id);
    if (!m) continue;
    out.push({
      title: m.content.length > 40 ? `${m.content.slice(0, 40)}…` : m.content,
      hits: info.count,
      decayClass: m.decay_class === 'archived' || m.decay_class === 'dormant' ? 'cold' : m.decay_class,
      request_id: info.request_id,
    });
  }
  return out;
}

/** 审计明细窗口：24h 全量窗口 ∪ 最近 50 条冲突处置（按 ts 升序、同 request_id+ts+action 去重） */
export function selectAuditDetailWindow(
  audits: readonly AuditRecord[],
  now: number,
  windowMs = HOME_AUDIT_DETAIL_WINDOW_MS,
): AuditRecord[] {
  const since = now - windowMs;
  const picked: AuditRecord[] = audits.filter((a) => typeof a.ts === 'number' && a.ts >= since);
  const conflicts = audits
    .filter((a) => a.action === 'conflict_resolve')
    .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0))
    .slice(0, 50);
  const seen = new Set(picked.map((a) => `${a.request_id}|${a.ts}|${a.action}`));
  for (const a of conflicts) {
    const k = `${a.request_id}|${a.ts}|${a.action}`;
    if (seen.has(k)) continue;
    seen.add(k);
    picked.push(a);
  }
  picked.sort((x, y) => (Number(x.ts) || 0) - (Number(y.ts) || 0));
  return picked;
}

export interface BuildHomeDigestInput {
  /** 会话可见的完整记忆行（含内部参数/生长配置行；函数内按同一口径过滤） */
  memories: readonly Memory[];
  /** 会话可见的完整审计行 */
  audits: readonly AuditRecord[];
  now?: number;
  /** 近 N 毫秒窗口（召回 Top3 / 近 1h 调用计数），默认 1h */
  sinceMs?: number;
  topN?: number;
}

/**
 * 主进程侧一次算好首页全部数字（口径与旧 getHomeFeed 渲染层实现逐字一致）：
 *  · digest：审计全量计数 / 累计命中 / Top3 / 同步时间（digestAuditRows）
 *  · 明细：24h 窗口派生异常 / 近 1h 召回行 / 冲突待办
 *  · 记忆：四卡 / 图谱 / 层级刻度 / 最近入库 / 效果五卡（单价取过滤前的参数快照）
 */
export function buildHomeDigest(input: BuildHomeDigestInput): HomeDigest {
  const now = input.now ?? Date.now();
  const sinceMs = input.sinceMs ?? 3_600_000;
  const rawMemories = input.memories;
  // 内部反思抽样自己发的 recall 不是用户召回：不计次数/省量，也不进首页「最近召回」。
  const audits = input.audits.filter((a) => !isInternalRecallAudit(a));
  const digest = digestAuditRows(audits, { since: now - sinceMs, dayStart: startOfToday(now), topN: input.topN ?? 3 });
  const windowRows = selectAuditDetailWindow(audits, now);

  // 成本单价必须从「过滤前」的原始账本取：参数快照属于内部配置行，过滤后就不在 memories 里了。
  const unitPrice = normalizeUnitPrice(findParamsSnapshot(rawMemories as Memory[])?.cfg?.cost_cny_per_mtok);
  // 内部配置快照（params:/growth: + system 用户）不是用户记忆：不参与分层读数/待办/增益
  const memories = rawMemories.filter((m) => !isInternalPrefRow(m));

  const conflictCount = memories.filter((m) => Boolean((m as { conflict_id?: unknown }).conflict_id)).length;
  const gains = buildGains(memories, { total: digest.total, recent: digest.sinceTotal, sinceMs }, conflictCount);
  const anomalies = finalizeAnomalies(deriveKernelAnomalies(windowRows, now), HOME_ANOMALY_CAP);

  const facts: HomeFacts = {
    memories: memories.length,
    audits: digest.total,
    writeToday: digest.today.write,
    recallToday: digest.today.recall,
    recallHour: digest.sinceByAction.recall ?? 0,
    conflicts: conflictCount,
    coldOrArchived: memories.filter(
      (m) => m.decay_class === 'cold' || m.decay_class === 'dormant' || m.decay_class === 'archived',
    ).length,
  };

  const graph = deriveLayerGraph(memories as Memory[]);
  // 批次55：L0 用账本行原文标记，L1–L6 直接取同一份图谱层节点计数（不二次读账本）
  const strata: HomeStrataCount[] = [
    { layer: 'L0', count: memories.filter(hasOriginal).length },
    ...graph.hubs.map((h) => ({ layer: h.layer as HomeStrataLayer, count: h.count })),
  ];

  // 跨 Agent 复用按「全部历史」审计算（与其余累计口径一致），不能用 24h 明细窗口冒充
  const crossAgentReuse = computeCrossAgentReuse(audits, memories as Memory[]);
  const effectGains = computeOnboardGains(windowRows, memories as Memory[], now, unitPrice, {
    calls: digest.recall.count,
    hitsSum: digest.recall.hitsSum,
    savedTokens: digest.recall.savedTokens,
    injectedTokens: digest.recall.injectedTokens,
    sampledCount: digest.recall.sampledCount,
    sampledSaved: digest.recall.sampledSaved,
    sampledInjected: digest.recall.sampledInjected,
    crossAgentReuse,
  });

  return {
    raw: {
      gains,
      anomalies,
      activeMemories: deriveActiveMemories(digest.recallTop, memories),
      todos: deriveTodos(memories, windowRows),
    },
    graph,
    effectGains,
    facts,
    strata,
    recentRecalls: deriveRecentRecalls(windowRows, memories, now, sinceMs),
    recentMemories: deriveRecentMemories(memories),
    pendingSync: memories.filter((m) => m.pending_sync === true).length,
    lastReconcileAt: digest.lastSyncTs,
  };
}

/** UTC+08:00 今日起点（epoch ms）：审计 ts 是 epoch，用户口径统一东八区 */
export function startOfToday(now = Date.now()): number {
  const nowUtc8 = new Date(now + 8 * 3600_000);
  return Date.UTC(nowUtc8.getUTCFullYear(), nowUtc8.getUTCMonth(), nowUtc8.getUTCDate()) - 8 * 3600_000;
}

/** 账本不可达时的空摘要（诚实空态；调用方必须同时给出错误原因，不得把读不到说成账本为空） */
export function emptyHomeDigest(): HomeDigest {
  return {
    raw: { gains: [], anomalies: [], activeMemories: [], todos: [] },
    graph: emptyLayerGraph(),
    effectGains: emptyOnboardGains(),
    facts: { memories: 0, audits: 0, writeToday: 0, recallToday: 0, recallHour: 0, conflicts: 0, coldOrArchived: 0 },
    strata: [],
    recentRecalls: [],
    recentMemories: [],
    pendingSync: 0,
    lastReconcileAt: 0,
  };
}
