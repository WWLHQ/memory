// 自动回显反馈裁决器（2026-12-13，P0）——纯函数、零 I/O。
//
// 目标（用户 2026-12-13 拍板）：人尽量不参与，信号全部来自账本里**真实发生过**的行为，
// 自动裁决成正向弱标签或负向生命周期候选。任何「看起来合理」的推断都不允许伪造。
//
// 硬边界：
//  · 正向只产 `implicit confirm`（弱标签）：永不改 trust / 温度 / 生命周期 / 强化计数；
//  · 负向只产「生命周期候选」：绝不自动执行删除 / 归档 / 合并 / 隔离；
//  · 自证护栏（V2-6）：仅 S1（回答引用 [n]）/ S2（14 天内复用）/ S9（同会话继续）/ S11（会话收尾）
//    这类同源自证信号时**不得**判正向，必须叠加至少一条独立信号（S3 召回后写入嫁接 / S5 明细页真实
//    打开 / S12 跨 Agent 复用）；独立负向 S10（3 轮内纠正）与 S7/S8 才允许出生命周期候选；
//  · 14 天半衰期；「每条记忆每天最多一条裁决」由调用方按 beijingDayKey 做幂等；
//  · 显式反馈永远优先：同一 (recall, mem) 已有显式事件时自动裁决让位。
import type { AuditRecord } from './types.ts';

/** 自动信号编码（与规格 S1–S13 对应；S6「用户口头否定」走显式 reject，不在此处伪造） */
export type AutoSignalCode =
  | 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S7' | 'S8'
  | 'S9' | 'S10' | 'S11' | 'S12' | 'S13';

/** 权重：正向合计 ≥ POSITIVE_MIN_SCORE 且含独立信号才确认；负向 ≤ NEGATIVE_MAX_SCORE 且含强负才出候选 */
export const AUTO_SIGNAL_WEIGHTS: Record<AutoSignalCode, number> = {
  S1: 2,    // 回答正文真引用了 [n]（Stop 钩子采集，implicit confirm 事件 / 回执 kind=cited）
  S2: 1,    // 14 天内被再次召回（复用），单条记忆封顶 +2
  S3: 3,    // 召回后写入的新内容被去重嫁接回该记忆（说明真被采纳）
  S4: -1,   // 同一会话 10 分钟内几乎相同的问题重问（上次答案没解决问题）
  S5: 0.5,  // 本机召回明细页被真实打开（说明用户想进一步看依据）
  S7: -3,   // 记忆被 archive / forget / delete
  S8: -2,   // 记忆被合并 / 取代
  // ── E1 新增（规格 §5.1 S9–S13）──
  S9: 1,    // 召回后同会话继续推进（桥接回执 kind=turn_continued），自证
  S10: -3,  // 用户在 3 轮内说「不对/不是/已经改了」（宿主钩子回执 kind=correction），强负
  S11: 0.5, // 会话结束 30 分钟内无重问（回执 kind=session_end），自证
  S12: 2,   // 跨 Agent：24h 内另一 client 召回同一条记忆（复用即建链），独立
  S13: -1,  // 同一实体被更新写入且未嫁接（回执 kind=downstream_overlap），独立负向
};

/** 自证信号：只证明「系统自己又用了它」，不能单独证明对用户有用（V2-6：永不能单独转正） */
export const SELF_EVIDENCE_SIGNALS: readonly AutoSignalCode[] = ['S1', 'S2', 'S9', 'S11'];
/** 独立正向信号：来自召回之后的外部行为，必须至少有一条才允许判 confirm */
export const INDEPENDENT_POSITIVE_SIGNALS: readonly AutoSignalCode[] = ['S3', 'S5', 'S12'];
/** 强负信号：只有它们出现才允许出生命周期候选（S4 单独累积不够） */
export const STRONG_NEGATIVE_SIGNALS: readonly AutoSignalCode[] = ['S7', 'S8', 'S10'];

/** S12 口径：另一 Agent（不同 client 标识）在 24h 内召回同一条记忆 = 跨 Agent 复用 */
export const CROSS_AGENT_REUSE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** S11 口径：会话结束 30 分钟内无重问；服务端只在收到 session_end 回执时计分，不推断会话结束 */
export const SESSION_END_IDLE_MS = 30 * 60 * 1000;
/** S10 口径：纠正窗口按用户轮次计（最近 3 轮内） */
export const CORRECTION_MAX_TURNS = 3;

export const REUSE_CAP = 2;
export const POSITIVE_MIN_SCORE = 3;
export const NEGATIVE_MAX_SCORE = -3;
export const HALF_LIFE_DAYS = 14;
/** 同会话重问判定：相似度阈值（字符二元组 Jaccard） */
export const REPEAT_QUERY_SIMILARITY = 0.8;
/** 同会话重问判定：两次召回的最大间隔 */
export const REPEAT_QUERY_WINDOW_MS = 10 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 自动反馈运行模式：off 完全不跑；shadow 只写裁决审计、不写反馈事件；active 正向写弱标签 */
export type FeedbackAutoMode = 'off' | 'shadow' | 'active';
export type AutoDecision = 'confirm' | 'candidate' | 'none' | 'explicit_present';

export interface AutoSignalSample {
  code: AutoSignalCode;
  /** 该信号发生的真实时刻（用于半衰） */
  at: number;
}

export interface AutoSignalScore {
  count: number;
  /** 半衰后权重（S2 已按封顶截断） */
  weighted: number;
}

export interface AutoDecisionResult {
  decision: AutoDecision;
  score: number;
  reasons: string[];
  signals: Partial<Record<AutoSignalCode, AutoSignalScore>>;
  /** 只由自证信号构成（护栏命中时即使分够也不判正向） */
  self_evidence_only: boolean;
}

export function isValidFeedbackAutoMode(v: unknown): v is FeedbackAutoMode {
  return v === 'off' || v === 'shadow' || v === 'active';
}

/** 半衰因子：14 天前的信号权重减半；未来时间按 0 天计（不放大） */
export function decayFactor(at: number, now: number, halfLifeDays = HALF_LIFE_DAYS): number {
  if (!Number.isFinite(at) || !Number.isFinite(now)) return 0;
  const ageDays = Math.max(0, (now - at) / DAY_MS);
  return Math.pow(0.5, ageDays / Math.max(1, halfLifeDays));
}

/** 信号聚合：按编码累计次数与半衰权重；S2（复用）加权后封顶 REUSE_CAP */
export function scoreSignals(
  samples: AutoSignalSample[], now: number,
): { signals: Partial<Record<AutoSignalCode, AutoSignalScore>>; score: number } {
  const signals: Partial<Record<AutoSignalCode, AutoSignalScore>> = {};
  for (const s of samples) {
    const weight = AUTO_SIGNAL_WEIGHTS[s.code];
    if (typeof weight !== 'number') continue;
    const cur = signals[s.code] ?? { count: 0, weighted: 0 };
    cur.count += 1;
    cur.weighted += weight * decayFactor(s.at, now);
    signals[s.code] = cur;
  }
  if (signals.S2 && signals.S2.weighted > REUSE_CAP) signals.S2.weighted = REUSE_CAP;
  let score = 0;
  for (const v of Object.values(signals)) score += v.weighted;
  // 保留 1 位小数：半衰会让「刚好 3 分」变成 2.997，按 1 位小数归一后仍算达标，
  // 避免「信号完全成立却因为过了几分钟就判不出」的伪精度问题。
  return { signals, score: Math.round(score * 10) / 10 };
}

/** 纯函数裁决：不给 I/O、不给默认值，所有判定都能从入参复算 */
export function decideAutoFeedback(input: {
  samples: AutoSignalSample[];
  now: number;
  /** 同一 (recall, mem) 是否已有显式反馈事件（显式优先，自动让位） */
  hasExplicit?: boolean;
}): AutoDecisionResult {
  const { signals, score } = scoreSignals(input.samples, input.now);
  const codes = Object.keys(signals) as AutoSignalCode[];
  const selfOnly = codes.length > 0 && codes.every((c) => SELF_EVIDENCE_SIGNALS.includes(c));
  const hasIndependent = codes.some((c) => INDEPENDENT_POSITIVE_SIGNALS.includes(c));
  const hasStrongNegative = codes.some((c) => STRONG_NEGATIVE_SIGNALS.includes(c));
  const base = { score, signals, self_evidence_only: selfOnly };

  if (input.hasExplicit) {
    return { ...base, decision: 'explicit_present', reasons: ['同一召回已有显式反馈，自动裁决让位（显式永远优先）'] };
  }
  if (score >= POSITIVE_MIN_SCORE && hasIndependent) {
    return {
      ...base, decision: 'confirm',
      reasons: [
        `正向分 ${score} ≥ ${POSITIVE_MIN_SCORE}`,
        `含独立信号 ${codes.filter((c) => INDEPENDENT_POSITIVE_SIGNALS.includes(c)).join('/')}`,
        '只写 implicit confirm 弱标签，不改 trust/生命周期',
      ],
    };
  }
  if (score <= NEGATIVE_MAX_SCORE && hasStrongNegative) {
    return {
      ...base, decision: 'candidate',
      reasons: [
        `负向分 ${score} ≤ ${NEGATIVE_MAX_SCORE}`,
        `含强负信号 ${codes.filter((c) => STRONG_NEGATIVE_SIGNALS.includes(c)).join('/')}`,
        '只出生命周期候选，需人工审批才执行',
      ],
    };
  }
  const reasons: string[] = [];
  if (score >= POSITIVE_MIN_SCORE && selfOnly) reasons.push('仅自证信号（引用/复用），按护栏不判正向');
  else if (score >= POSITIVE_MIN_SCORE) reasons.push('正向分够但缺独立信号');
  if (score <= NEGATIVE_MAX_SCORE && !hasStrongNegative) reasons.push('负向分够但无强负信号（仅重问不构成候选）');
  if (reasons.length === 0) reasons.push('分数未达阈值，只作样本');
  return { ...base, decision: 'none', reasons };
}

/** 北京时间日键（所有日期口径统一 UTC+8） */
export function beijingDayKey(now: number): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

function queryChars(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 字符二元组 Jaccard：中文近似重复问题足够用，不做语义推断 */
export function querySimilarity(a: string, b: string): number {
  const x = queryChars(a);
  const y = queryChars(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (s: string): Set<string> => {
    const out = new Set<string>();
    if (s.length === 1) out.add(s);
    for (let i = 0; i + 1 < s.length; i += 1) out.add(s.slice(i, i + 2));
    return out;
  };
  const gx = grams(x);
  const gy = grams(y);
  let inter = 0;
  for (const g of gx) if (gy.has(g)) inter += 1;
  const union = gx.size + gy.size - inter;
  return union === 0 ? 0 : inter / union;
}

/** 同会话重问：相似度 ≥ 0.8 且间隔 ≤ 10 分钟 */
export function isRepeatQuery(prev: string, next: string, gapMs: number): boolean {
  if (gapMs < 0 || gapMs > REPEAT_QUERY_WINDOW_MS) return false;
  return querySimilarity(prev, next) >= REPEAT_QUERY_SIMILARITY;
}

/**
 * S10 的文本规则词表（规格 §8.5「不对/不是这个/已经改了」）。
 * 只在**短句**里判定：长段落里出现「不对」多半是在引用或讨论，不做推断；
 * 命中后仍由调用方要求「有回执 + 能定位到具体命中」才计分，定位不到不猜。
 */
export const CORRECTION_PATTERNS: readonly RegExp[] = [
  /不对/, /不是这个/, /不是这条/, /不是这样/, /已经改(过|了)/, /改过了/, /说错/, /记错/,
  /^不是[吧啊呀。！!，,\s]*$/,
];

/** S10 检测：true = 用户在纠正（调用方据此回执 kind=correction），不返回具体条目 */
export function detectTextCorrection(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const t = text.trim();
  if (!t || t.length > 80) return false;
  return CORRECTION_PATTERNS.some((re) => re.test(t));
}

export interface AutoNegativeCandidate {
  mem_id: string;
  project_id: string;
  recall_id: string;
  score: number;
  ts: number;
}

/**
 * 从裁决审计里取负向候选（纯函数，只读入参）。
 * 同一条记忆多次候选只保留最新一条；显式拒绝产生的候选由 lifecycleProposal 自己演算，这里不掺。
 */
export function negativeCandidatesFromAudits(audits: AuditRecord[]): AutoNegativeCandidate[] {
  const byMem = new Map<string, AutoNegativeCandidate>();
  for (const a of audits) {
    if (a.action !== 'auto_feedback_decision') continue;
    const d = a.detail as { mem_id?: unknown; decision?: unknown; score?: unknown; project_id?: unknown };
    if (d.decision !== 'candidate' || typeof d.mem_id !== 'string') continue;
    if (typeof a.project_id !== 'string') continue;
    const prev = byMem.get(d.mem_id);
    if (prev && prev.ts >= a.ts) continue;
    byMem.set(d.mem_id, {
      mem_id: d.mem_id,
      project_id: a.project_id,
      recall_id: a.request_id,
      score: typeof d.score === 'number' ? d.score : 0,
      ts: a.ts,
    });
  }
  return [...byMem.values()];
}
