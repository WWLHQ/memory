// REQ-005 首页（真实可算）：
//  · coreTraceLookup：.rid 点击溯源，真查 home server mirror 账本（/api/mirror/audit）；查询失败由 mirrorClient 记录并可见，不冒充「查无」。
//  · getHomeFeed：挂载后异步聚合「内核账本真实数据」——四卡（累计记忆/累计动作/近1h调用/冲突标记）+
//    异常速览 + 近 1h 召回 Top3 + 冲突标记 全部来自 storage（内核审计 / 记忆主表）真实计算。
//  设计不变量：首页任何数字都来自真实账本或可明确溯源；无示例/写死假文案（取代原 SEED 硬编码）。
import { mirrorFetch } from '../mirrorClient.ts';
import { kernelErrorText } from '../shared/kernelLoad.tsx';
import { isL0LockedText } from '../../core/memagent/errors.ts';
import type { StorageBackend, AuditRecord, Memory } from '../../core/memagent/types.ts';
import type { RawHomeFeed } from '../../home/dashboard.ts';
import type { AnomalyItem, ActiveMemory, TodoItem, SyncState } from '../../types/home.ts';
import type { Gain } from '../../types/agentOnboard.ts';
import { computeOnboardGains, emptyOnboardGains } from '../AgentOnboard/coreOnboard.ts';
import { deriveLayerGraph, emptyLayerGraph, type LayerGraph } from './layerGraph.ts';
import { findParamsSnapshot, isInternalPrefRow } from '../../core/memagent/paramsSnapshot.ts';
import { normalizeUnitPrice } from '../../core/memagent/recallInsight.ts';
import { digestAuditRows, type AuditDigest } from '../../core/memagent/ledgerView.ts';

/** 批次81：首页明细窗口。全量口径（累计条数/累计命中/Top3/同步时间）由主进程 digest 给，
 *  明细节（异常、近 1h 召回行、待办溯源）只看最近 24 小时，不再为了几行明细搬整本账本。 */
export const AUDIT_DETAIL_WINDOW_MS = 24 * 3_600_000;

/** 窗口行 + 补充行合并（按 ts 升序；同 request_id+ts+action 视为同一行，不重复计数） */
export function mergeAuditRows(windowRows: readonly AuditRecord[], extra: readonly AuditRecord[]): AuditRecord[] {
  const seen = new Set(windowRows.map((a) => `${a.request_id}|${a.ts}|${a.action}`));
  const out = [...windowRows];
  for (const a of extra) {
    const k = `${a.request_id}|${a.ts}|${a.action}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(a);
  }
  out.sort((x, y) => (Number(x.ts) || 0) - (Number(y.ts) || 0));
  return out;
}

export interface TraceHit {
  source: string;
  action: string;
  request_id: string;
  seq?: number;
}

/** 按 request_id 在 home 账本中溯源（后端不可达/未收录 → 空数组，不编造记录；查询失败由 mirrorClient 记录并可见） */
export async function coreTraceLookup(requestId: string, limit = 200): Promise<TraceHit[]> {
  const { items } = await mirrorFetch(undefined, limit);
  return items
    .map((raw) => raw as { source?: unknown; action?: unknown; request_id?: unknown; seq?: unknown })
    .filter((i) => i.request_id === requestId)
    .map((i) => ({
      source: String(i.source ?? 'unknown'),
      action: String(i.action ?? 'unknown'),
      request_id: String(i.request_id),
      seq: typeof i.seq === 'number' ? i.seq : undefined,
    }));
}

// ---------- 真实聚合（内核账本） ----------

/**
 * 四卡（真实可算）：全部从内核账本实时计算，无任何示例/假口径。
 *  · 累计记忆：内核记忆主表条数
 *  · 累计动作：审计流水累计条数
 *  · 近 1h 调用：审计 ts ≥ now−sinceMs 的条数
 *  · 冲突标记：含 conflict_id 的记忆（是否待裁决以「冲突裁决」页同源队列为准）
 */
/**
 * 四卡（纯函数）。
 * 2026-12-06 批次81：计数改由主进程聚合摘要给出（total / sinceTotal），
 * 不再为了「累计动作」这一个数字把 88,912 行审计搬进渲染层。
 */
function buildGains(
  memories: Memory[],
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

/** 未加载/内核不可达时的四卡占位（全 0，真实语义：账本为空） */
export function emptyGains(): Gain[] {
  return buildGains([], { total: 0, recent: 0, sinceMs: 3_600_000 }, 0);
}

/** mirror 账本单条（home server /api/mirror/audit 回填形状） */
export interface MirrorItem {
  seq?: number;
  source?: string;
  action?: string;
  request_id?: string;
  payload?: unknown;
  ts?: number;
}

export interface GetHomeFeedOpts {
  /** home server 镜像回填条目（真实账本兜底源；无内核 storage 时也能展示真实溯源） */
  mirrorItems?: MirrorItem[];
  /** 近 N 毫秒窗口（召回 Top3 计频窗），默认 1h */
  sinceMs?: number;
}

function asRecord(detail: unknown): Record<string, unknown> {
  return (detail && typeof detail === 'object' ? detail : {}) as Record<string, unknown>;
}

/**
 * 批次41-W：这条锁定异常只看**最近这一段时间**（默认 30 分钟）。
 * 采集器每 5min 一轮（失败按 41-D 退避），解锁写密钥后下一轮就没有新失败行了——
 * 按全量历史计数会让这条 error 在用户机上永远挂着，那就是假警报。
 */
export const L0_LOCK_ANOMALY_WINDOW_MS = 30 * 60_000;

/**
 * 审计里**最后一次「写密钥解锁」**的时间戳（0 = 账本里还没有解锁记录）。
 *
 * 为什么需要它：被挡写入是历史事实，解锁动作已经把它们处理掉了（内核解锁后会重放 pending、
 * 采集器下一轮会自动重采），所以「解锁之前的被挡」不该继续在首页报警。只按 30 分钟窗口过滤时，
 * 用户刚在安全页/写入页解锁完回到首页，仍会看到「L0 写密钥未解锁：写入被挡 → 去安全页解锁」，
 * 误以为没解开（2026-11-13 用户实测上报的就是这个）。真机 actions.log 可证：解锁后首页读到的
 * `l0:writeUnlocked` 已是 true，红条不显示，剩下的就是这条按时间窗聚合的旧异常。
 */
function lastWriteUnlockTs(audits: AuditRecord[]): number {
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

/** 异常速览（真实）：从内核审计派生——反代理降级 / 召回证据稀薄 / 召回零命中 / L0 写密钥锁定 */
function deriveKernelAnomalies(
  audits: AuditRecord[],
  now = Date.now(),
  windowMs = L0_LOCK_ANOMALY_WINDOW_MS,
): AnomalyItem[] {
  const out: AnomalyItem[] = [];
  // 批次41-W：写密钥锁定会让**每一条**入库失败（§4.4.4 不落明文），一轮采集几十条同类错误。
  // 逐条推等于把真信号埋进刷屏里，所以聚合成一条 error（只报计数与最近一次可溯源 id，正文不进首页）。
  let l0LockedCount = 0;
  let l0LockedLastId = '';
  // 解锁之前的被挡已被解锁动作消化：只统计「最后一次解锁之后」发生的被挡（仍然锁着才算数）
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

/** 异常速览（真实）：从 home server 镜像条目派生（兜底源） */
function deriveMirrorAnomalies(items: MirrorItem[]): AnomalyItem[] {
  const out: AnomalyItem[] = [];
  for (const it of items) {
    if (!it.request_id) continue;
    const p = asRecord(it.payload);
    if (it.action === 'recall' && p.evidence_thin === true) {
      out.push({ level: 'warn', title: '召回证据稀薄', detail: `query=${String(p.query ?? '?')}`, request_id: it.request_id });
    } else if (it.action === 'llm_fallback') {
      out.push({
        level: 'error',
        title: 'LLM 反代理降级',
        detail: `${String(p.source ?? it.source ?? '?')} · ${String(p.reason ?? '?')}`,
        request_id: it.request_id,
      });
    }
  }
  return out;
}

/** 近 1h 召回 Top3（真实）：按 recall 审计的 mem_id 计频，取前三并补真实标题 / decay */
async function deriveRecallTop3(
  digestTop: AuditDigest['recallTop'],
  storage: StorageBackend,
): Promise<ActiveMemory[]> {
  const out: ActiveMemory[] = [];
  for (const info of digestTop) {
    const memId = info.mem_id;
    const m = await storage.getMemory(memId);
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

/**
 * 待办（真实）：含 conflict_id 的记忆只作「冲突标记」，不冒充已入队的待裁决冲突。
 * request_id 必须来自真实冲突审计（dispute / conflict_resolve / conflict_detected 且 detail 引用该记忆或 conflict_id）；
 * 账本没有这类审计 → request_id 留空串（旧实现把 conflicts[0].mem_id 当 request_id，属冒用/合成，已移除）。
 */
function deriveTodos(memories: Memory[], audits: AuditRecord[]): TodoItem[] {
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
function findConflictRequestId(memId: string, conflictId: string, audits: AuditRecord[]): string {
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

/**
 * 聚合首页真实 feed（内核账本，无示例/假数据）。
 *  · gains：累计记忆 / 累计动作 / 近 1h 调用 / 冲突标记（实时计算）
 *  · anomalies：内核审计派生 ∪ mirror 镜像派生（真实）
 *  · activeMemories：recall 审计 mem_id 计频 Top3（真实）
 *  · todos：冲突记忆（真实）
 *  · graph：L1–L6 关系图谱（真实层内容/合并/冲突推导，冷记忆 G3 遮罩）
 *  · effectGains：效果证据四卡（Token 节省/效率/跨 Agent 复用/模型成本，内核账本真实聚合）
 *  · sync：顶栏同步态真实计算（lastReconcileAt = 最近一条真实同步审计 ts；同步引擎已实现但未接入内核 API → wired=false）
 * storage 不可达时（如纯浏览器无内核）安全降级为空，并把真实原因放进 storageError 由 UI 明示
 * （批次25 P0-7：绝不把「内核读不到」渲染成「账本为空」）。
 */
/** 批次55：层级刻度七档，和首页四卡共用同一次 listMemories 结果，避免二次读账本。 */
export type HomeStrataLayer = 'L0' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6';
export interface HomeStrataCount {
  layer: HomeStrataLayer;
  count: number;
}

/** 概览页用的数值快照（全部来自同一次账本读取，供统计卡直接显示真实数字） */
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

export interface HomeFeedResult {
  raw: RawHomeFeed;
  sync: SyncState;
  graph: LayerGraph;
  effectGains: Gain[];
  /** 内核账本读取失败时的真实原因；null = 已读到（可能为空账本） */
  storageError: string | null;
  /** 真实数值快照；storage 读不到时为 null（不拿 0 冒充成功读数） */
  facts: HomeFacts | null;
  /** L0–L6 真实计数；storage 读不到时为 null，调用方必须显示错误而非 0 */
  strata: HomeStrataCount[] | null;
  /** 近 1 小时最近 8 条真实召回；storage 读不到时为空数组 */
  recentRecalls: HomeRecallRow[];
  /** 最近入库的真实记忆（最多 3 条；读不到/无内容时为空） */
  recentMemories: HomeRecentMemory[];
}

/** 最近入库：按真实 created_at 倒序，只取有可读正文的未删除记忆；不补示例、不取 L0 密文。 */
function deriveRecentMemories(memories: Memory[], limit = 3): HomeRecentMemory[] {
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
function deriveRecentRecalls(
  audits: AuditRecord[],
  memories: Memory[],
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
      query: typeof d.query === 'string' ? d.query : '',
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

export async function getHomeFeed(storage: StorageBackend, opts: GetHomeFeedOpts = {}): Promise<HomeFeedResult> {
  const sinceMs = opts.sinceMs ?? 3_600_000;
  const now = Date.now();
  let anomalies: AnomalyItem[] = [];
  let activeMemories: ActiveMemory[] = [];
  let todos: TodoItem[] = [];
  let memories: Memory[] = [];
  let audits: AuditRecord[] = [];   // 明细窗口（异常 / 近 1h 召回行 / 待办溯源）
  let digest: AuditDigest | null = null;
  let storageOk = false;
  let storageError: string | null = null;

  const dayStartMs = (() => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); })();
  const windowSince = now - AUDIT_DETAIL_WINDOW_MS;

  // 成本单价必须从「过滤前」的原始账本取：参数快照属于内部配置行，过滤后就不在 memories 里了。
  // 这样首页「模型成本节省」卡与「全局参数 → 成本与配额 → 成本单价」读的是同一行、同一份配置。
  let unitPrice: number | null = null;
  try {
    // 批次81：三个读口——① 主进程聚合摘要（全量计数/累计命中/Top3/同步时间）；
    // ② 只读投影的 24h 明细窗口；③ 精简记忆投影（正文只留一句摘要，分层/关系字段全保留）。
    // 后端未实现这些可选读口（如老测试替身）时逐项回退到原 queryAudit / listMemories，语义不变。
    if (storage.queryAuditDigest) {
      const lite = storage.queryAuditLite?.bind(storage) ?? storage.queryAudit.bind(storage);
      const [d, win, conflicts, mems] = await Promise.all([
        storage.queryAuditDigest({ since: now - sinceMs, dayStart: dayStartMs, topN: 3 }),
        lite({ since: windowSince }),
        // 冲突溯源要按「最近一次真实处置」找 request_id；只补最近 50 条，不把全量冲突裁决搬过来
        lite({ action: 'conflict_resolve', limit: 50 }),
        storage.listMemoriesLean ? storage.listMemoriesLean({}) : storage.listMemories({}),
      ]);
      digest = d;
      audits = mergeAuditRows(win, conflicts);
      memories = mems;
    } else {
      const rows = await storage.queryAudit({});
      digest = digestAuditRows(rows, { since: now - sinceMs, dayStart: dayStartMs, topN: 3 });
      audits = rows;
      memories = await storage.listMemories({});
    }
    unitPrice = normalizeUnitPrice(findParamsSnapshot(memories)?.cfg?.cost_cny_per_mtok);
    // 内部配置快照（params:/growth: + system 用户）不是用户记忆：不参与分层读数/待办/增益
    memories = memories.filter((m) => !isInternalPrefRow(m));
    storageOk = true;
    anomalies = anomalies.concat(deriveKernelAnomalies(audits, now));
    activeMemories = await deriveRecallTop3(digest.recallTop, storage);
    todos = deriveTodos(memories, audits);
  } catch (e) {
    /* storage 不可达 → 仅用 mirror 兜底（浏览器无内核）；原因上抛给 UI 明示，绝不冒充空账本 */
    storageError = kernelErrorText(e);
  }

  const conflictCount = memories.filter((m) => Boolean((m as { conflict_id?: unknown }).conflict_id)).length;
  const gains = buildGains(
    memories,
    { total: digest?.total ?? 0, recent: digest?.sinceTotal ?? 0, sinceMs },
    conflictCount,
  );

  if (opts.mirrorItems?.length) {
    anomalies = anomalies.concat(deriveMirrorAnomalies(opts.mirrorItems));
  }

  // error 置顶、去重取近 8 条；无 request_id 的行按标题+明细去重（不能所有空 id 都被第一条吞掉）
  const seen = new Set<string>();
  const sorted = [...anomalies]
    .sort((a, b) => (a.level === 'error' ? 0 : 1) - (b.level === 'error' ? 0 : 1))
    .filter((a) => {
      const key = a.request_id || `no-rid|${a.title}|${a.detail}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8);

  // 顶栏同步态（真实）：内核 API 尚未装配同步中枢，绝不把任意审计冒充对账时间。
  // 旧实现取「最近任意审计 ts」冒充对账时间，顶栏会永远显示「已同步」——
  // 同步引擎（SyncHub / PgSyncHub + syncUp / syncDown）已实现并有集成测试，但未接入 agent.sync 与桌面主进程，
  // agent.sync 因此抛 E_NOT_IMPLEMENTED，故 wired=false 固定诚实标注「同步未实现」。
  // 阶段5-E / B11：lastReconcileAt 只记录账本里真实出现过的同步类审计时间，供 wired=true 时展示；
  // wired=false 时 TopBar 完全不读取它，绝不把本地/历史审计时间渲染成「已同步」。
  // SyncHub 的集成测试与进程内中枢不构成云端同步已接通的证据，不拿来翻 wired。
  // 最近一条真实同步类审计的 ts 由主进程摘要给（窗口外的历史同步也不会被漏掉）。
  const lastReconcileAt = storageOk ? (digest?.lastSyncTs ?? 0) : 0;
  const pendingSync = memories.filter((m) => m.pending_sync === true).length;
  const sync: SyncState = {
    form: 'desktop',
    role: storageOk ? 'primary' : 'offline',
    lastReconcileAt,
    pendingSync,
    wired: false,
  };

  const facts: HomeFacts | null = storageOk && digest
    ? {
        memories: memories.length,
        audits: digest.total,
        writeToday: digest.todayByAction.write ?? 0,
        recallToday: digest.todayByAction.recall ?? 0,
        recallHour: digest.sinceByAction.recall ?? 0,
        conflicts: conflictCount,
        coldOrArchived: memories.filter(
          (m) => m.decay_class === 'cold' || m.decay_class === 'dormant' || m.decay_class === 'archived',
        ).length,
      }
    : null;

  const graph = storageOk ? deriveLayerGraph(memories) : emptyLayerGraph();
  const recentMemories = storageOk ? deriveRecentMemories(memories) : [];
  // 批次55：L0 用账本行原文标记，L1–L6 直接取同一份 deriveLayerGraph 的层节点计数；
  // 不再让层级刻度自己二次调用 storage.listMemories / browse，避免会话或刷新时序造成一侧成功一侧失败。
  const strata: HomeStrataCount[] | null = storageOk
    ? [
        { layer: 'L0' as const, count: memories.filter(hasOriginal).length },
        ...graph.hubs.map((h) => ({ layer: h.layer as HomeStrataLayer, count: h.count })),
      ]
    : null;

  return {
    raw: { gains, anomalies: sorted, activeMemories, todos },
    sync,
    graph,
    // 全部历史口径走摘要（窗口里只有 24h，不能拿窗口行冒充累计）；单价仍取原始参数快照
    effectGains: storageOk && digest
      ? computeOnboardGains(audits, memories, Date.now(), unitPrice, {
        calls: digest.recall.count,
        hitsSum: digest.recall.hitsSum,
        savedTokens: digest.recall.savedTokens,
        injectedTokens: digest.recall.injectedTokens,
        sampledCount: digest.recall.sampledCount,
        sampledSaved: digest.recall.sampledSaved,
        sampledInjected: digest.recall.sampledInjected,
      })
      : emptyOnboardGains(),
    storageError,
    facts,
    strata,
    recentRecalls: storageOk ? deriveRecentRecalls(audits, memories, now, sinceMs) : [],
    recentMemories,
  };
}

/** 未加载/内核不可达时的同步态占位（offline · 从未对账 · 同步中枢未接入内核 API） */
export function emptySync(): SyncState {
  return { form: 'desktop', role: 'offline', lastReconcileAt: 0, pendingSync: 0, wired: false };
}

/** 拉取 home server 镜像账本（真实兜底源；失败返回空） */
export async function fetchMirrorItems(limit = 200): Promise<MirrorItem[]> {
  const { items } = await mirrorFetch(undefined, limit);
  return items as MirrorItem[];
}
