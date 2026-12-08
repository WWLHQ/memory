// S5-H11（2026-12-08）：时间索引 —— 记忆有效期与「按时间点检索」的纯函数。
//
// 边界：
//  - 只做「判定/过滤/新旧配对」，不碰存储、不碰打分；接入在 agent.ts（recall 候选层）。
//  - 有效期字段全部可选：`valid_from` 缺省 = created_at；`valid_to` 缺省回落到既有的 `valid_until`
//    （跨 Agent 共享投影用过的同义字段），因此旧账本零迁移、行为逐字不变。
//  - 独立开关由参数快照 `cfg.time_index` 控制，关掉即回退到未接入前的行为。
import type { Hit, Memory } from './types.ts';

export type TimeFilterMode = 'off' | 'as_of';

export interface TimeFilterInfo {
  mode: 'as_of';
  query_timestamp: number;
  /** 被时间过滤剔除的记忆条数（excluded + 命中条数 = 过滤前候选数） */
  excluded: number;
  /** 为「新旧并列」补进来的历史/未来版本条数 */
  historical_included: number;
  historical_ids: string[];
}

export interface TimeCounterpart {
  memory: Memory;
  /** historical = 该版本在查询时点已失效（旧版）；future = 该版本在查询时点尚未生效（新版） */
  state: 'historical' | 'future';
  /** 与哪条命中构成一对（命中 mem_id） */
  paired_with: string;
  /** 配对依据：conflict = 显式冲突对；merge = 合并血缘 */
  relation: 'conflict' | 'merge';
}

/** 解析 `time_filter`；非法值返回 null（调用方按参数错误拒绝，不静默降级）。 */
export function parseTimeFilterMode(value: unknown): TimeFilterMode | null {
  if (value === undefined || value === null) return 'off';
  return value === 'off' || value === 'as_of' ? value : null;
}

/** 解析 `query_timestamp`：毫秒数或 ISO 日期字符串；非法返回 null。 */
export function parseQueryTimestampValue(value: unknown, now: number): number | null {
  if (value === undefined || value === null) return now;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/** 记忆有效期（左闭右开）：from ≤ t < to；to=null 表示长期有效。 */
export function memoryValidity(
  m: Pick<Memory, 'valid_from' | 'valid_to' | 'valid_until' | 'created_at'>,
): { from: number; to: number | null } {
  const from = typeof m.valid_from === 'number' && Number.isFinite(m.valid_from) ? m.valid_from : (m.created_at ?? 0);
  const toRaw = typeof m.valid_to === 'number' && Number.isFinite(m.valid_to)
    ? m.valid_to
    : typeof m.valid_until === 'number' && Number.isFinite(m.valid_until) ? m.valid_until : null;
  return { from, to: toRaw !== null && toRaw > from ? toRaw : null };
}

export function isValidAt(
  m: Pick<Memory, 'valid_from' | 'valid_to' | 'valid_until' | 'created_at'>,
  ts: number,
): boolean {
  const { from, to } = memoryValidity(m);
  return from <= ts && (to === null || ts < to);
}

/** as_of 过滤：保留在查询时点有效的记忆；被剔除的只用于审计计数，不注入。 */
export function filterAsOf<T extends Pick<Memory, 'valid_from' | 'valid_to' | 'valid_until' | 'created_at'>>(
  memories: readonly T[],
  ts: number,
): { kept: T[]; excluded: number } {
  const kept: T[] = [];
  let excluded = 0;
  for (const m of memories) {
    if (isValidAt(m, ts)) kept.push(m); else excluded += 1;
  }
  return { kept, excluded };
}

/**
 * 新旧并列：为本次命中寻找「同一事实的另一版本」，供调用方看到时间变化而非被静默替换。
 *
 * 配对依据只用账本里**已有**的显式关系，不猜语义：
 *  1. `conflict_id` 相同的显式冲突对；
 *  2. `merged_from` / `merged_into` 的合并血缘。
 * 只在时间过滤开启时调用；不改变原有排序与打分，补进来的条目由调用方按低权重追加。
 */
export function timeCounterparts(opts: {
  hits: readonly Pick<Hit, 'mem_id'>[];
  all: readonly Memory[];
  ts: number;
  limit?: number;
}): TimeCounterpart[] {
  const hitIds = new Set(opts.hits.map((h) => h.mem_id));
  const byId = new Map(opts.all.map((m) => [m.mem_id, m] as const));
  const out: TimeCounterpart[] = [];
  const seen = new Set<string>();
  const limit = Math.max(0, opts.limit ?? 2);

  const push = (memory: Memory | undefined, pairedWith: string, relation: 'conflict' | 'merge'): void => {
    if (out.length >= limit) return;
    if (!memory || memory.deleted || hitIds.has(memory.mem_id) || seen.has(memory.mem_id)) return;
    const { from, to } = memoryValidity(memory);
    const state: 'historical' | 'future' = from > opts.ts ? 'future' : to !== null && to <= opts.ts ? 'historical' : 'historical';
    seen.add(memory.mem_id);
    out.push({ memory, state, paired_with: pairedWith, relation });
  };

  for (const hit of opts.hits) {
    if (out.length >= limit) break;
    const m = byId.get(hit.mem_id);
    if (!m) continue;
    // 合并血缘：本条吸收了哪些旧版 / 本条被谁合并
    for (const oldId of m.merged_from ?? []) push(byId.get(oldId), m.mem_id, 'merge');
    if (m.merged_into) push(byId.get(m.merged_into), m.mem_id, 'merge');
    // 显式冲突对（同一 conflict_id 下的另一条）
    if (m.conflict_id) {
      for (const other of opts.all) {
        if (other.conflict_id !== m.conflict_id || other.mem_id === m.mem_id) continue;
        push(other, m.mem_id, 'conflict');
      }
    }
  }
  return out;
}
