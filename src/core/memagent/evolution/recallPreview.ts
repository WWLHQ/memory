// OPT-5（2026-12-08）：采纳前预估 + 回溯试算（纯函数，只读）。
//
// 要回答的是用户的真实问题：「如果按这套建议权重排，过去 N 天会不会更好？」
// 因此这里**不重跑检索**——只用账本里已经落下的 `recall.detail.mems_detail`
// （M1-2 埋点：[mem_id, rel, f, imp, conf, boost]）在同一批候选上换权重重排。
// 重排口径全部复用 recallEval 的 `rankIds / ndcgAtK`（其内部 `rescoreRow` 与在线
// scoreMemory 同一公式），保证「预估」与「真实排序」同源，不会出现两套打分。
//
// 三条纪律：
// 1) **只读**：本模块不接 storage、不写审计、不改配置；写审计由调用方（mcpGrowthTools）负责。
// 2) **labels=0 不冒充 NDCG**：没有任何强标签时 NDCG 无从判别，只报 `rank_churn`（榜单变动率），
//    `metric='rank_churn'`，NDCG 三项给 null——不返回编造的分数。
// 3) **样本不足不硬算**：`samples < min_samples.recall_tagged` → `insufficient:true`，
//    所有派生指标给 null，只如实给 samples/labels 两个真实计数。
import type { AuditRecord } from '../types.ts';
import { DEFAULT_SCORE_SHAPE, type RecallWeights, type ScoreShape } from '../../../shared/growthConfig.ts';
import { isMemDetailRow, ndcgAtK, rankIds } from './recallEval.ts';
import { projectFeedbackEvents } from '../reflectionFeedback.ts';

const DAY = 24 * 3600_000;
/** preview 的 NDCG 深度：top-10（与契约里的 `ndcg10` 一致） */
export const PREVIEW_K = 10;
/** 缺省回溯窗口（天） */
export const PREVIEW_DEFAULT_WINDOW_DAYS = 30;
/** 回溯窗口上限（天）：再长就把半年前的分布算进「当前效果」了 */
export const PREVIEW_MAX_WINDOW_DAYS = 90;

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const avg = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

/** 记账日用 UTC+08:00（与全站用户可见时间、补炼队列同一口径） */
export function beijingDay(ts: number): string {
  const t = new Date(ts + 8 * 3600_000);
  const mm = String(t.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(t.getUTCDate()).padStart(2, '0');
  return `${t.getUTCFullYear()}-${mm}-${dd}`;
}

export interface SuggestionExpiry {
  ttl_days: number;
  /** 建议产出日 + TTL：过期时刻（毫秒） */
  expires_at: number;
  expired: boolean;
  /** 剩余天数（向上取整，已过期为 0） */
  days_left: number;
}

/**
 * 建议有效期派生（**不写库**：建议只存在审计里，加列等于改表）。
 * `ttlDays` 非法（缺省/越界/非数）时按默认 14 算，绝不用 0 冒充「立刻过期」。
 */
export function suggestionExpiry(suggestionTs: number, ttlDays: number | undefined, now: number): SuggestionExpiry {
  const ttl = Number.isInteger(ttlDays) && (ttlDays as number) >= 1 && (ttlDays as number) <= 90
    ? (ttlDays as number) : 14;
  const expiresAt = suggestionTs + ttl * DAY;
  const expired = now > expiresAt;
  return {
    ttl_days: ttl,
    expires_at: expiresAt,
    // 边界：正好等于 expires_at 视为未过期（`[ts, ts+ttl]` 闭区间）
    expired,
    days_left: expired ? 0 : Math.ceil((expiresAt - now) / DAY),
  };
}

export interface PreviewInput {
  /** 已按作用域过滤好的 recall 审计（含 window 外的，本函数自己按窗口切） */
  recallAudits: AuditRecord[];
  /** recall_feedback / reflection_feedback 事件审计（强标签来源） */
  feedbackAudits: AuditRecord[];
  /** 当前生效权重 */
  current: RecallWeights;
  /** 建议权重 */
  proposed: RecallWeights;
  windowDays: number;
  now: number;
  /** 不足判定门槛：取 evolution.min_samples.recall_tagged */
  minTagged: number;
  /** 打分形状：缺省 = DEFAULT_SCORE_SHAPE（与在线同源） */
  shape?: ScoreShape;
  k?: number;
}

export interface PreviewSeriesPoint {
  /** UTC+08:00 的 YYYY-MM-DD */
  day: string;
  samples: number;
  current: number | null;
  proposed: number | null;
}

export interface PreviewResult {
  action: 'preview';
  family: 'recall_weights';
  window_days: number;
  k: number;
  /** 窗口内**有可用 mems_detail** 的召回条数（真实计数，不受 insufficient 影响） */
  samples: number;
  /** 其中带强标签（confirm/reject）且至少有一个正样本、可进 NDCG 的召回条数 */
  labels: number;
  /** 无可用分量的旧审计条数（如实计数，不回填） */
  skipped_unparsable: number;
  metric: 'ndcg10' | 'rank_churn';
  current: number | null;
  proposed: number | null;
  /** proposed − current（正数=建议更好）。labels=0 或样本不足时为 null */
  delta: number | null;
  /** top-k 榜单发生变化的召回占比（0–1）。样本不足时为 null */
  rank_churn: number | null;
  insufficient: boolean;
  need_more: number;
  series: PreviewSeriesPoint[];
  /** 全部派生数字的口径：本地重算，不是厂商账单、不是在线指标 */
  quality: 'derived';
  reason: string;
}

interface RecallSample {
  requestId: string;
  ts: number;
  rows: Array<[string, number, number, number, number, number]>;
  /** 该召回的强标签（mem_id → 1/0）；无标签 = 空对象 */
  labels: Record<string, number>;
}

/** mems_detail 行数组（过滤掉结构不合法的行） */
function toRows(md: unknown): Array<[string, number, number, number, number, number]> {
  return Array.isArray(md) ? md.filter(isMemDetailRow) : [];
}

/** 强标签：只认显式 confirm/reject（implicit 弱标签与 disputed 不进主 NDCG，与 recallEval 同口径） */
function strongLabelsByRecall(feedbackAudits: AuditRecord[]): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  for (const event of projectFeedbackEvents(feedbackAudits)) {
    if (event.verdict === 'disputed' || event.verdict === 'withdraw') continue;
    if (event.signal === 'implicit') continue;
    const target = out.get(event.recall_id) ?? {};
    target[event.mem_id] = event.verdict === 'confirm' ? 1 : 0;
    out.set(event.recall_id, target);
  }
  // 兼容尚未走事件投影的旧审计行（与 samplesFromAudits 同一兜底）
  for (const a of feedbackAudits) {
    if (a.action !== 'recall_feedback') continue;
    const d = a.detail as { recall_id?: unknown; mem_id?: unknown; verdict?: unknown; implicit?: unknown };
    if (typeof d.recall_id !== 'string' || typeof d.mem_id !== 'string') continue;
    if (d.implicit === true) continue;
    const gain = d.verdict === 'confirm' ? 1 : d.verdict === 'reject' ? 0 : null;
    if (gain === null) continue;
    const target = out.get(d.recall_id) ?? {};
    target[d.mem_id] = gain;
    out.set(d.recall_id, target);
  }
  return out;
}

/**
 * 预估主入口。返回结构即 §5.3 的 preview 契约（外加计数与口径字段）。
 * 不抛错：窗口内没有任何可用分量时返回 `samples:0 / insufficient:true`，由调用方如实展示。
 */
export function previewRecallWeights(input: PreviewInput): PreviewResult {
  const k = input.k ?? PREVIEW_K;
  const shape = input.shape ?? DEFAULT_SCORE_SHAPE;
  const windowDays = Math.min(PREVIEW_MAX_WINDOW_DAYS, Math.max(1, Math.round(input.windowDays)));
  const start = input.now - windowDays * DAY;
  const labelsByRecall = strongLabelsByRecall(input.feedbackAudits);

  const samples: RecallSample[] = [];
  let skippedUnparsable = 0;
  for (const a of input.recallAudits) {
    if (a.action !== 'recall') continue;
    if (!(a.ts >= start && a.ts <= input.now)) continue;
    const rows = toRows(a.detail?.mems_detail);
    if (rows.length < 2) { skippedUnparsable += 1; continue; }
    samples.push({
      requestId: a.request_id,
      ts: a.ts,
      rows,
      labels: labelsByRecall.get(a.request_id) ?? {},
    });
  }

  // 只有「带强标签且至少一个正样本」的召回能进 NDCG：全零增益时 NDCG 恒 0，无法判别（与 evalOne 同口径）
  const labeled = samples.filter((s) => Object.keys(s.labels).length > 0
    && s.rows.some((r) => s.labels[r[0]] === 1));
  const insufficient = samples.length < Math.max(1, input.minTagged);

  // 榜单变动率：同批候选换权重后 top-k 顺序是否变了（不需要标签，故 labels=0 时仍可算）
  let churnConsidered = 0;
  let churnChanged = 0;
  for (const s of samples) {
    churnConsidered += 1;
    const from = rankIds(s.rows, input.current, shape).slice(0, k).join('|');
    const to = rankIds(s.rows, input.proposed, shape).slice(0, k).join('|');
    if (from !== to) churnChanged += 1;
  }

  // NDCG@k：只对「有强标签且至少一个正样本」的召回有意义（无正标签时 NDCG 恒 0，无法判别）
  const gains: Array<{ from: number; to: number; ts: number }> = labeled
    .map((s) => ({ ...ndcgPair(s, input, shape, k), ts: s.ts }));
  const meanCurrent = avg(gains.map((g) => g.from));
  const meanProposed = avg(gains.map((g) => g.to));

  const byDay = new Map<string, { samples: number; gains: Array<{ from: number; to: number }> }>();
  for (const s of samples) {
    const day = beijingDay(s.ts);
    const bucket = byDay.get(day) ?? { samples: 0, gains: [] };
    bucket.samples += 1;
    byDay.set(day, bucket);
  }
  for (const g of gains) byDay.get(beijingDay(g.ts))?.gains.push({ from: g.from, to: g.to });
  const series: PreviewSeriesPoint[] = [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([day, bucket]) => ({
      day,
      samples: bucket.samples,
      current: insufficient || bucket.gains.length === 0 ? null : round3(avg(bucket.gains.map((x) => x.from))),
      proposed: insufficient || bucket.gains.length === 0 ? null : round3(avg(bucket.gains.map((x) => x.to))),
    }));

  const metric: PreviewResult['metric'] = labeled.length === 0 ? 'rank_churn' : 'ndcg10';
  if (insufficient) {
    return {
      action: 'preview', family: 'recall_weights', window_days: windowDays, k,
      samples: samples.length, labels: labeled.length, skipped_unparsable: skippedUnparsable,
      metric, current: null, proposed: null, delta: null, rank_churn: null,
      insufficient: true, need_more: Math.max(0, Math.max(1, input.minTagged) - samples.length),
      series, quality: 'derived',
      reason: `窗口内可用召回分量 ${samples.length} 条，未达最小样本 ${Math.max(1, input.minTagged)} 条：不给预估结论`,
    };
  }
  if (labeled.length === 0) {
    const churn = churnConsidered === 0 ? 0 : round3(churnChanged / churnConsidered);
    return {
      action: 'preview', family: 'recall_weights', window_days: windowDays, k,
      samples: samples.length, labels: 0, skipped_unparsable: skippedUnparsable,
      metric: 'rank_churn', current: null, proposed: null, delta: null, rank_churn: churn,
      insufficient: false, need_more: 0, series, quality: 'derived',
      reason: `窗口内没有带强标签（有用/没用）的召回，算不出 NDCG：只给榜单变动率 ${churn}（${samples.length} 次召回）`,
    };
  }
  const cur = round3(meanCurrent);
  const prop = round3(meanProposed);
  return {
    action: 'preview', family: 'recall_weights', window_days: windowDays, k,
    samples: samples.length, labels: labeled.length, skipped_unparsable: skippedUnparsable,
    metric: 'ndcg10', current: cur, proposed: prop, delta: round3(prop - cur),
    rank_churn: churnConsidered === 0 ? 0 : round3(churnChanged / churnConsidered),
    insufficient: false, need_more: 0, series, quality: 'derived',
    reason: `按 ${labeled.length} 条带标签召回重算：NDCG@${k} ${cur} → ${prop}（差 ${round3(prop - cur) >= 0 ? '+' : ''}${round3(prop - cur)}）`,
  };
}

/** 单条召回在两套权重下的 NDCG@k（排序与打分复用 recallEval 的 rankIds / ndcgAtK） */
function ndcgPair(
  s: RecallSample, input: PreviewInput, shape: ScoreShape, k: number,
): { from: number; to: number } {
  const gainById = new Map<string, number>();
  for (const r of s.rows) gainById.set(r[0], s.labels[r[0]] ?? 0);
  const fromGains = rankIds(s.rows, input.current, shape).map((id) => gainById.get(id) ?? 0);
  const toGains = rankIds(s.rows, input.proposed, shape).map((id) => gainById.get(id) ?? 0);
  return { from: ndcgAtK(fromGains, k), to: ndcgAtK(toGains, k) };
}
