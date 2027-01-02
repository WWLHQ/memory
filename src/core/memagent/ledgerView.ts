// 列表页只读投影（批次81，2026-12-06）
//
// 为什么要有这个文件：账本实测 audit 88,860 行 / 35.3MB、memories 8,865 行 / 53.1MB。
// 任何「列表 / 统计」页面只要调 queryAudit({}) / listMemories({})，就要把整本账本跨进程搬一次
// （实测 host:storage:queryAudit p50 342ms、p90 612ms；渲染侧还要 structuredClone 一份 ≈400ms），
// 长任务把同源 iframe 与壳层共用的渲染主线程占住 → 界面「卡一下」「桥回执排不上队」。
//
// 投影口径（不是「假瘦身」，全部字段都还能查回来）：
//   · 只整字段丢弃**实测零读取**的诊断大块（AUDIT_DETAIL_DROP_KEYS）；
//   · 其余 detail 字段一个不少地下发（列表页/接入台账/反馈归因都读 detail，白名单漏一个就是静默丢数据）；
//   · 超长字符串截断并显式标注「…（已截断）」，超长数组只留前 N 项并标注「另有 n 项」；
//   · 记忆正文截断（列表只用于摘要展示），embedding / L0 密文 / L6 投影不随列表下发；
//   · 参数与生长配置这类内部配置行保留全文——首页要解析 cfg JSON。
// 明细一律按 request_id / mem_id 用原 queryAudit / getMemory 重取全量，绝不拿投影冒充原文。
//
// 为什么不用白名单（2026-12-06 实测教训）：按「渲染层读到的字段」手抄白名单，漏掉了
// 接入台账读的 detail.enterprise_id/team_id、配置档案 detail.config 等（它们走的是
// `str(d.xxx)` 这类间接读取，grep 抓不到），结果租户过滤全空、a29 三例测试当场变红。
// 投影的价值是省字节，不是省字段；宁可少省 7MB，也不许悄悄少一个字段。
import type { AuditRecord, Memory } from './types.ts';
import { isInternalPrefRow } from './paramsSnapshot.ts';

/**
 * 列表投影里**整字段不下发**的 heavy 诊断块。
 * 实测（2026-12-06，88,952 行真实账本）：`dedup_eval` 4.03MB / 12,495 行、`layer_decisions` 2.36MB / 15,398 行，
 * 渲染层没有任何读取方（去重评估与分层决策的明细只在账本里留证，不进 UI）。
 * 新增字段请先 grep 出真实读取方，再决定是否加进来——加错了就是静默丢数据。
 */
export const AUDIT_DETAIL_DROP_KEYS: readonly string[] = ['dedup_eval', 'layer_decisions'];

/** 列表投影里字符串的最大长度（顶层值；超出截断并标注） */
export const AUDIT_LITE_STRING_MAX = 160;
/** 嵌套对象/数组内部的字符串上限：列表只用于摘要，明细请按 request_id 重取全量 */
export const AUDIT_LITE_NESTED_STRING_MAX = 60;
/** 列表投影里数组的最大项数（超出只留前 N 项并标注） */
export const AUDIT_LITE_ARRAY_MAX = 12;
/** 嵌套对象最多保留的字段数（超出标注「另有 n 个字段」） */
export const AUDIT_LITE_OBJECT_MAX = 12;
/** 截断标注：让「这是投影」对读代码的人显式可见，绝不静默改字 */
export const TRUNCATED_MARK = '…（已截断）';

const DETAIL_DROP_SET = new Set(AUDIT_DETAIL_DROP_KEYS);

/** 结构化字符串（JSON 载荷）原样保留的最大长度；超过此值仍按普通文本截断 */
export const AUDIT_LITE_STRUCTURED_MAX = 64 * 1024;

/**
 * 这串是不是「被序列化成字符串的结构化数据」（账本里 payload / cfg / entry.payload 都长这样）。
 * 这类字符串一旦截断，读取方 JSON.parse 就抛错 —— 生长页的召回权重建议就是这样整块消失的，
 * 所以结构化串必须整段保留（仍设 64KB 上限，避免极端大块把列表撑爆）。
 */
function isStructuredString(v: string): boolean {
  const head = v.trimStart()[0];
  if (head !== '{' && head !== '[') return false;
  if (v.length > AUDIT_LITE_STRUCTURED_MAX) return false;
  try {
    JSON.parse(v);
    return true;
  } catch {
    return false;
  }
}

function trimValue(v: unknown, depth: number): unknown {
  const cap = depth === 0 ? AUDIT_LITE_STRING_MAX : AUDIT_LITE_NESTED_STRING_MAX;
  if (typeof v === 'string') {
    if (isStructuredString(v)) return v;
    return v.length > cap ? `${v.slice(0, cap)}${TRUNCATED_MARK}` : v;
  }
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
  if (Array.isArray(v)) {
    if (depth > 2) return { omitted: `另有 ${v.length} 项` };
    const kept = v.slice(0, AUDIT_LITE_ARRAY_MAX).map((x) => trimValue(x, depth + 1));
    if (v.length > AUDIT_LITE_ARRAY_MAX) kept.push({ omitted: `另有 ${v.length - AUDIT_LITE_ARRAY_MAX} 项` });
    return kept;
  }
  if (typeof v === 'object') {
    if (depth > 2) return { omitted: `另有 ${Object.keys(v as object).length} 个字段` };
    const entries = Object.entries(v as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const [k, val] of entries.slice(0, AUDIT_LITE_OBJECT_MAX)) out[k] = trimValue(val, depth + 1);
    if (entries.length > AUDIT_LITE_OBJECT_MAX) out.omitted = `另有 ${entries.length - AUDIT_LITE_OBJECT_MAX} 个字段`;
    return out;
  }
  return null;
}

/** 单条审计 → 列表投影（不改动入参；只丢黑洞诊断块，其余 detail 字段一个不少 + 长度裁剪） */
export function projectAuditRow(a: AuditRecord): AuditRecord {
  const out: AuditRecord = {
    request_id: a.request_id,
    action: a.action,
    ts: a.ts,
    detail: {},
  };
  const memId = (a as { memory_id?: unknown }).memory_id;
  if (typeof memId === 'string' && memId) (out as { memory_id?: string }).memory_id = memId;
  if (a.agent) out.agent = a.agent;
  if (a.form) out.form = a.form;
  if (a.user_id) out.user_id = a.user_id;
  if (a.enterprise_id) out.enterprise_id = a.enterprise_id;
  if (a.team_id) out.team_id = a.team_id;
  if (a.project_id) out.project_id = a.project_id;
  if (a.client_reported) out.client_reported = a.client_reported;
  const d = a.detail as unknown as Record<string, unknown> | undefined;
  if (d && typeof d === 'object') {
    const kept: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d)) {
      if (DETAIL_DROP_SET.has(k)) continue;
      if (v === undefined) continue;
      kept[k] = trimValue(v, 0);
    }
    out.detail = kept as AuditRecord['detail'];
  }
  return out;
}

export function projectAuditRows(rows: readonly AuditRecord[]): AuditRecord[] {
  return rows.map(projectAuditRow);
}

/** 记忆列表投影：正文只留摘要；大字段（embedding / L0 密文 / L6 / 出处摘录）不进列表 */
export const MEMORY_LITE_CONTENT_MAX = 120;

/** 不下发的大字段（整列丢掉，不进渲染层内存） */
const MEMORY_DROP_KEYS = new Set([
  'embedding', 'content_l6', 'content_l0_enc', 'content_orig', 'content_full', 'l0_blob',
]);

function truncateText(v: unknown, max: number): unknown {
  if (typeof v !== 'string') return v;
  return v.length > max ? `${v.slice(0, max)}${TRUNCATED_MARK}` : v;
}

/** 单条记忆 → 列表投影（内部参数/生长配置行保留全文：首页与参数页要靠它解析 cfg） */
export function projectMemoryRow(m: Memory): Memory {
  const keepWhole = isInternalPrefRow(m);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m as unknown as Record<string, unknown>)) {
    if (MEMORY_DROP_KEYS.has(k)) continue;
    if (keepWhole) { out[k] = v; continue; }
    if (k === 'content') { out[k] = truncateText(v, MEMORY_LITE_CONTENT_MAX); continue; }
    if (k === 'content_l1') { out[k] = truncateText(v, MEMORY_LITE_CONTENT_MAX); continue; }
    if (k === 'content_l2') { out[k] = truncateText(v, MEMORY_LITE_CONTENT_MAX); continue; }
    if (k === 'source_excerpt') { out[k] = truncateText(v, 120); continue; }
    out[k] = v;
  }
  return out as unknown as Memory;
}

export function projectMemoryRows(rows: readonly Memory[]): Memory[] {
  return rows.map(projectMemoryRow);
}

/** 首页/图谱用的更精简投影：分层、类别、衰减、冲突、嫁接关系 + 一句正文摘要，其余层内容全不留 */
export const MEMORY_LEAN_CONTENT_MAX = 60;

const MEMORY_LEAN_DROP = new Set([
  'embedding', 'content_l6', 'content_l0_enc', 'content_orig', 'content_full', 'l0_blob',
  'content_l2', 'content_l3', 'content_l4', 'content_l5', 'source_excerpt', 'layer_specs', 'session_id',
]);

/** 单条记忆 → 图谱/统计投影（参数与生长配置行仍保留全文，首页要解析 cfg） */
export function projectMemoryRowLean(m: Memory): Memory {
  if (isInternalPrefRow(m)) return m;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m as unknown as Record<string, unknown>)) {
    if (MEMORY_LEAN_DROP.has(k)) continue;
    if (k === 'content' || k === 'content_l1') { out[k] = truncateText(v, MEMORY_LEAN_CONTENT_MAX); continue; }
    out[k] = v;
  }
  return out as unknown as Memory;
}

export function projectMemoryRowsLean(rows: readonly Memory[]): Memory[] {
  return rows.map(projectMemoryRowLean);
}

/**
 * 冲突检测/裁决策略（2026-12-13）：**正文全文保留**，只丢向量与深层原文。
 *
 * 为什么不能复用 projectMemoryRowLean：`detectConflicts` 用 `m.content` 做极性判断和
 * 词面 Jaccard（conflict.ts），正文截断到 60 字会改变检测结果；而 embedding（本机实测
 * 30.2MB 文本 / 解析后约 75MB）把一次首页加载的 IPC 分配推到 ~120MB。
 * 丢了 embedding / content_l1..l6 / source_excerpt / layer_specs / session_id 后，
 * 跨进程体积从 76MB 降到 ~17MB，检测与裁决展示（正文、分类、conflict_id、置信度）逐字不变。
 
 */
const MEMORY_CONFLICT_DROP = new Set([
  'embedding', 'content_l1', 'content_l2', 'content_l3', 'content_l4', 'content_l5', 'content_l6',
  'content_l0_enc', 'content_orig', 'content_full', 'l0_blob', 'source_excerpt', 'layer_specs', 'session_id',
]);

export function projectMemoryRowConflict(m: Memory): Memory {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m as unknown as Record<string, unknown>)) {
    if (MEMORY_CONFLICT_DROP.has(k)) continue;
    out[k] = v;
  }
  return out as unknown as Memory;
}

export function projectMemoryRowsConflict(rows: readonly Memory[]): Memory[] {
  return rows.map(projectMemoryRowConflict);
}

// ── 主进程聚合（批次81）────────────────────────────────────────────
// 首页/看板要的是「几个数字 + 最近若干行」，不是整本 88,912 行。
// 这里的 digest 在主进程（或内存后端）一次算好再回渲染层：全量口径一个不少，
// 渲染层不再为了 4 个数字搬 35MB。
/** 摘要选项：since/dayStart 由调用方算好；recentLimit>0 时额外下发最近 N 行（列表投影） */
export interface AuditDigestOpts {
  since: number;
  dayStart: number;
  topN?: number;
  recentLimit?: number;
}

/** 首页三面板（最近审计 / 今日概览 / TOKEN 走势）所需的当日明细聚合，与全量计数同一次扫描得出 */export interface AuditDigestToday {
  /** 今日 write 且 detail.action !== 'filtered_l0_to_l1'（真实入库） */
  write: number;
  /** 今日 write 且 detail.action === 'filtered_l0_to_l1'（质量门拦下） */
  filtered: number;
  /** 今日 recall 条数 */
  recall: number;
  /** 今日 graft 条数 */
  graft: number;
  /** 今日召回中带真实省量/注入的采样累计（TOKEN 节省率同源） */
  sampledCount: number;
  sampledSaved: number;
  sampledInjected: number;
  /**
   * 今日召回 payload_tokens 序列（sparkline 用）。
   * 与旧实现逐字同序：`[...payloads].reverse().slice(-12)`，不在这里纠正历史口径。
   */
  recallPayloadSeries: number[];
}

export interface AuditDigest {
  /** 账本总行数（= 累计动作） */
  total: number;
  /** 动作 → 全量行数（键是真实 action，不翻译；翻译在渲染层同一份词表） */
  byAction: Record<string, number>;
  /** since 起（默认近 1 小时）行数与分动作计数 */
  since: number;
  sinceTotal: number;
  sinceByAction: Record<string, number>;
  /** 北京时间当天 0 点起的分动作计数（写/召回「今日」卡用） */
  todayByAction: Record<string, number>;
  /** 动作 → 最近一条 ts（同步态取 sync* 的最近时间，不再全量扫） */
  lastByAction: Record<string, number>;
  /** 召回全量聚合（接入增益四卡与 Token 节省率同口径） */
  recall: {
    count: number;
    hitsSum: number;
    savedTokens: number;
    injectedTokens: number;
    /** 同时带 saved_tokens 与 injected_tokens（或 payload 兜底）的采样条数 */
    sampledCount: number;
    sampledSaved: number;
    sampledInjected: number;
  };
  /** 全量召回里被命中次数最多的记忆（活跃记忆 Top3 用；渲染层不用再扫全量） */
  recallTop: Array<{ mem_id: string; count: number; request_id: string }>;
  /** 最近一条「真实同步类」审计的 ts（sync/sync_up/sync_down/sync_reconcile，排除 implemented:false 的占位行） */
  lastSyncTs: number;
  /** 今日三面板聚合（时间口径与 todayByAction 相同） */
  today: AuditDigestToday;
  /**
   * 今日账本字节增量（2027-01-01）：北京时间当天 0 点起的行，按 JSON.stringify(row) 长度累加。
   * 这是主进程在聚合时顺手算出的真实体积估算（与 JSONL 落盘行同构），渲染层不需要也不能读账本文件；
   * 反馈看板「审计日增体积」卡是唯一消费方，quality 按估算（estimated）标注。
   */
  bytesToday: number;
  /**
   * 最近 N 条审计（列表投影，最新在前）；N = opts.recentLimit，默认 0 = 不下发。
   * 首页「最近审计」直接用它，不再为 6 行把整本账本搬进渲染层。
   */
  recent: AuditRecord[];
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 全量审计 → 聚合摘要（纯函数）。
 * opts.dayStart 必须是**北京时间当天 0 点**的毫秒（调用方按 Asia/Shanghai 算，不在本函数里猜时区）。
 */
export function digestAuditRows(
  rows: readonly AuditRecord[],
  opts: AuditDigestOpts,
): AuditDigest {
  const topN = Math.max(0, Math.floor(opts.topN ?? 3));
  const recentLimit = Math.max(0, Math.floor(opts.recentLimit ?? 0));
  const SYNC_ACTIONS = new Set(['sync', 'sync_up', 'sync_down', 'sync_reconcile']);
  const out: AuditDigest = {
    total: rows.length,
    byAction: {},
    since: opts.since,
    sinceTotal: 0,
    sinceByAction: {},
    todayByAction: {},
    lastByAction: {},
    recall: { count: 0, hitsSum: 0, savedTokens: 0, injectedTokens: 0, sampledCount: 0, sampledSaved: 0, sampledInjected: 0 },
    recallTop: [],
    lastSyncTs: 0,
    today: {
      write: 0, filtered: 0, recall: 0, graft: 0,
      sampledCount: 0, sampledSaved: 0, sampledInjected: 0, recallPayloadSeries: [],
    },
    bytesToday: 0,
    recent: [],
  };
  const freq = new Map<string, { count: number; request_id: string }>();
  const todayPayloads: number[] = [];
  for (const a of rows) {
    const ts = typeof a.ts === 'number' ? a.ts : 0;
    const isToday = ts >= opts.dayStart;
    out.byAction[a.action] = (out.byAction[a.action] ?? 0) + 1;
    if (ts > (out.lastByAction[a.action] ?? 0)) out.lastByAction[a.action] = ts;
    if (ts >= opts.since) {
      out.sinceTotal += 1;
      out.sinceByAction[a.action] = (out.sinceByAction[a.action] ?? 0) + 1;
    }
    if (isToday) {
      out.todayByAction[a.action] = (out.todayByAction[a.action] ?? 0) + 1;
      // 今日字节增量：与 JSONL 落盘行同构的序列化长度，主进程一次扫描顺手累出（2027-01-01）
      out.bytesToday += JSON.stringify(a).length;
      if (a.action === 'write') {
        // 质量门拦下的写入 detail.action='filtered_l0_to_l1'（qualityGate.filteredAuditDetail）；
        // 其余 write = 真实入库（与首页「今日概览」逐字同口径）
        if ((a.detail as Record<string, unknown> | undefined)?.action === 'filtered_l0_to_l1') out.today.filtered += 1;
        else out.today.write += 1;
      } else if (a.action === 'graft') {
        out.today.graft += 1;
      } else if (a.action === 'recall') {
        out.today.recall += 1;
        const d = (a.detail ?? {}) as Record<string, unknown>;
        const payload = Number(d.payload_tokens);
        if (Number.isFinite(payload) && payload >= 0) todayPayloads.push(payload);
        const saved = Number(d.saved_tokens);
        const injected = Number(d.injected_tokens ?? d.payload_tokens);
        if (Number.isFinite(saved) && saved >= 0 && Number.isFinite(injected) && injected >= 0) {
          out.today.sampledCount += 1;
          out.today.sampledSaved += saved;
          out.today.sampledInjected += injected;
        }
      }
    }
    // 同步态：只认真实同步动作；`sync` 且 detail.implemented=false 是「未实现」占位行，不算对账证据
    if (SYNC_ACTIONS.has(a.action) && !(a.action === 'sync' && (a.detail as Record<string, unknown> | undefined)?.implemented === false)) {
      if (ts > out.lastSyncTs) out.lastSyncTs = ts;
    }
    if (a.action !== 'recall') continue;
    const d = (a.detail ?? {}) as Record<string, unknown>;
    out.recall.count += 1;
    out.recall.hitsSum += num(d.hits);
    out.recall.savedTokens += num(d.saved_tokens);
    out.recall.injectedTokens += num(d.injected_tokens ?? d.payload_tokens);
    const saved = d.saved_tokens;
    const injected = d.injected_tokens ?? d.payload_tokens;
    if (typeof saved === 'number' && Number.isFinite(saved) && saved >= 0
      && typeof injected === 'number' && Number.isFinite(injected) && injected >= 0) {
      out.recall.sampledCount += 1;
      out.recall.sampledSaved += saved;
      out.recall.sampledInjected += injected;
    }
    const mems = d.mems;
    if (!Array.isArray(mems)) continue;
    for (const id of mems) {
      if (typeof id !== 'string' || !id) continue;
      const cur = freq.get(id) ?? { count: 0, request_id: '' };
      cur.count += 1;
      cur.request_id = a.request_id;
      freq.set(id, cur);
    }
  }
  out.recallTop = [...freq.entries()]
    .sort((x, y) => y[1].count - x[1].count)
    .slice(0, topN)
    .map(([mem_id, v]) => ({ mem_id, count: v.count, request_id: v.request_id }));
  // 与旧实现逐字同序：[...payloads].reverse().slice(-12)（sparkline 只用于看走势，不纠正历史口径）
  out.today.recallPayloadSeries = [...todayPayloads].reverse().slice(-12);
  if (recentLimit > 0) out.recent = projectAuditRows(rows.slice(-recentLimit).reverse());
  return out;
}
