// ECHO-LOOP v2 · E3：回显六态判定（specs/tasks/ECHO-LOOP-V2.md §4.1）。
//
// 定位：把「本次召回到底可不可信」压成一个互斥状态，供回显一行/卡片/明细页共用。
// 硬边界：
//  · 纯函数、零 I/O：只读 RecallResult 与调用方传入的记忆元数据，不查库、不写审计；
//  · 不猜：拿不到记忆元数据时 `stale` 与「置信度 <0.4」两条判据不参与（显示 0，不补假数据）；
//  · 判据全部来自本次真实结果（hits/score/evidence_thin/budget/conflict_notes），不引入外部阈值文件；
//  · 优先级固定：degraded > conflict > stale > verify > ok > empty（与设计稿一致，顺序即语义）。
import type { Memory, RecallResult } from './types.ts';
import { policyFor } from './forgetting.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 高可信门槛：top1 相关度 ≥0.72 且无证据不足/低置信时才判 ok（设计稿 §4.1） */
export const ECHO_OK_TOP1 = 0.72;
/** 记忆行置信度低于该值 → 待核（设计稿 §4.1「置信度 <0.4」） */
export const ECHO_LOW_CONFIDENCE = 0.4;
/** 「30 天未被引用」门槛：最后一次引用（无记录则按创建时间）距今超过它 + 超半衰期 2 倍 → 疑似过时 */
export const ECHO_STALE_IDLE_DAYS = 30;
/** 疑似过时：年龄需达到半衰期的倍数 */
export const ECHO_STALE_HALF_LIFE_MULTIPLE = 2;

export type EchoStateName = 'degraded' | 'conflict' | 'stale' | 'verify' | 'ok' | 'empty';

/** 六态判定结果（唯一真源；回显一行、卡片标题、明细页状态条都从这里取数） */
export interface EchoState {
  state: EchoStateName;
  /** 相关度 ≥0.72 的命中条数（ok 的必要条件之一） */
  high_confidence_count: number;
  /** 待核条数（相关度 <0.72；证据不足但全高相关度时把 top1 标为待核，不新增条目） */
  verify_count: number;
  /** 互斥冲突涉及的条目数（来自 conflict_notes 的 winner/loser 去重） */
  conflict_count: number;
  /** 疑似过时条数（需记忆元数据才算得出来，缺数据恒 0） */
  stale_count: number;
  /** 降级原因（空数组 = 未降级）；不编造，只收本结果里可证的事实 */
  degraded_reasons: string[];
  scanned_memories: number;
}

export interface EchoStateOptions {
  /**
   * 记忆元数据（用于 stale / 置信度判定）。缺省时这两条判据不参与——
   * 「拿不到就不判」比按 0 补数更诚实。
   */
  memories?: ReadonlyArray<Memory>;
  /** 调用方已知的降级原因（如 L0 未解锁、向量未就绪）；不传则不加。 */
  degradedReasons?: string[];
}

/** 六态中文名（明细页/看板展示用；聊天一行只用后缀，不改这段文案） */
export const ECHO_STATE_LABELS: Record<EchoStateName, string> = {
  degraded: '部分可用',
  conflict: '冲突',
  stale: '疑似过时',
  verify: '待核',
  ok: '可信',
  empty: '未命中',
};

/** 疑似过时：年龄 ≥ 2×半衰期，且最后一次引用（无记录按创建）距今 ≥30 天 */
function isStaleHit(m: Memory | undefined, now: number): boolean {
  if (!m) return false;
  const halfLifeMs = (m.half_life_days ?? policyFor(m.category).half_life_days) * DAY_MS;
  const age = now - m.created_at;
  const idle = now - (m.last_access_time ?? m.created_at);
  return age >= ECHO_STALE_HALF_LIFE_MULTIPLE * halfLifeMs && idle >= ECHO_STALE_IDLE_DAYS * DAY_MS;
}

/**
 * 六态判定（纯函数）。
 * 与设计稿 §4.1 的 `classifyEchoState(result, hint, now)` 等价：hint 只承载展示数值、不参与状态判定，
 * 故不占形参位；需要记忆元数据时由 `opts.memories` 显式传入。
 */
export function classifyEchoState(
  result: RecallResult,
  now: number,
  opts: EchoStateOptions = {},
): EchoState {
  const memById = new Map<string, Memory>();
  for (const m of opts.memories ?? []) memById.set(m.mem_id, m);

  const hits = result.hits;
  const scanned = result.scanned_memories;
  const highConfidence = hits.filter((h) => h.score >= ECHO_OK_TOP1).length;
  const lowScore = hits.filter((h) => h.score < ECHO_OK_TOP1).length;

  // degraded：只收本结果可证的事实，调用方可补充（L0 未解锁等），永远不猜
  const degraded = [...(opts.degradedReasons ?? [])];
  if (result.budget.status === 'fused') degraded.push('超预算已裁剪');
  if (result.depth_guard?.triggered) {
    const missing = result.depth_guard.missing;
    degraded.push(missing.length > 0 ? `深度守卫缺层（${missing.join('、')}）` : '深度守卫缺层');
  }

  // conflict：conflict_notes 每条是一对互斥记忆（winner/loser），按条目去重计「涉及几条」
  const conflictIds = new Set<string>();
  for (const note of result.conflict_notes ?? []) {
    if (note.winner) conflictIds.add(note.winner);
    if (note.loser) conflictIds.add(note.loser);
  }
  const conflictCount = conflictIds.size >= 2 ? conflictIds.size : 0;

  const staleCount = hits.filter((h) => isStaleHit(memById.get(h.mem_id), now)).length;

  const top1 = hits[0];
  const top1Confidence = top1 ? memById.get(top1.mem_id)?.confidence : undefined;
  const lowConfidence = typeof top1Confidence === 'number'
    && Number.isFinite(top1Confidence) && top1Confidence < ECHO_LOW_CONFIDENCE;
  const evidenceThin = result.evidence_thin === true;

  let state: EchoStateName;
  let verifyCount = lowScore;
  if (degraded.length > 0) {
    state = 'degraded';
  } else if (conflictCount > 0) {
    state = 'conflict';
  } else if (staleCount > 0) {
    state = 'stale';
  } else if (hits.length === 0) {
    state = 'empty';
  } else if (evidenceThin || lowConfidence || lowScore > 0) {
    state = 'verify';
    // 证据不足 / top1 低置信但相关度都 ≥0.72：把 top1 标为待核（标注已有条目，不新增条目）
    if (verifyCount === 0) verifyCount = 1;
  } else {
    state = 'ok';
  }

  return {
    state,
    high_confidence_count: highConfidence,
    verify_count: verifyCount,
    conflict_count: conflictCount,
    stale_count: staleCount,
    degraded_reasons: degraded,
    scanned_memories: scanned,
  };
}

/** 「命中」段的状态后缀：只有待核/冲突/过时带后缀，其它状态不加（不得挤掉核心段） */
export function echoStateSuffix(state: EchoState): string {
  switch (state.state) {
    case 'verify':
      return state.verify_count > 0 ? `（待核 ${state.verify_count}）` : '';
    case 'conflict':
      return `（冲突 ${state.conflict_count}）`;
    case 'stale':
      return `（过时 ${state.stale_count}）`;
    default:
      return '';
  }
}

/**
 * 降级原因并入模式段：`自动（事实优先）` → `自动（事实优先 · 降级：超预算已裁剪）`。
 * 为什么放模式段：模式段本就是「本次系统替你做了什么裁决」的唯一位置，降级属于同类事实。
 */
export function withEchoDegradedNote(modeGlance: string, reasons: string[]): string {
  if (reasons.length === 0) return modeGlance;
  const note = `降级：${reasons.join('、')}`;
  return modeGlance.endsWith('）')
    ? `${modeGlance.slice(0, -1)} · ${note}）`
    : `${modeGlance}（${note}）`;
}
