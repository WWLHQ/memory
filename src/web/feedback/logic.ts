// 用户反馈页（REQ-006 / P9）纯逻辑层
import type { FeedbackAction, FeedbackDraft, FeedbackRecord } from './types.ts';

/** trust_delta（17.4）：confirm +0.1 / reject −0.05 / disputed 0（转人工） */
export function trustDelta(a: FeedbackAction): number {
  return a === 'confirm' ? 0.1 : a === 'reject' ? -0.05 : 0;
}

/** 表单校验：memory_id / 评分 / 评论全必填（不允许默认 3 星、不允许空评论直达账本） */
export function validateDraft(d: FeedbackDraft): { error: string | null; warning: string | null } {
  if (!d.memory_id) return { error: '请选择 memory_id（必填）', warning: null };
  if (!(Number.isInteger(d.rating) && d.rating >= 1 && d.rating <= 5))
    return {
      error: '请先选择 1–5 星评分（系统不再替你默认 3 星）',
      warning: d.action === 'reject' && !d.comment.trim()
        ? 'reject 建议填写原因，便于自生长归因（7.2）' : null,
    };
  if (!d.comment.trim())
    return {
      error: '请填写反馈原因（不允许空评论）',
      warning: d.action === 'reject' ? 'reject 建议填写原因，便于自生长归因（7.2）' : null,
    };
  return { error: null, warning: null };
}

export interface MemoryReputation {
  memory_id: string;
  /** 该记忆已评分记录的均值 */
  avgRating: number;
  /** 该记忆已评分记录条数 */
  count: number;
}

/** 统计卡（7.1/7.2） */
export interface FeedbackStats {
  confirm: number;
  reject: number;
  disputed: number;
  total: number;
  ratingDist: number[]; // index 0 → 1星
  avgRating: number;
  trustTotal: number;
  /** 按记忆聚合，至少 3 次真实评分才入榜 */
  topLiked: MemoryReputation[];
  topDisliked: MemoryReputation[];
}

export function statShare(list: FeedbackRecord[]): FeedbackStats {
  // 批次48 A13：只统计真实打过分的记录（1–5）；rating=0 = 未评分，不进均值/分布/好评差评榜，
  // 避免把默认值 3 星算成「真实口碑」。
  const rated = list.filter((f) => Number.isInteger(f.rating) && f.rating >= 1 && f.rating <= 5);
  const ratingDist = [0, 0, 0, 0, 0];
  let sum = 0;
  for (const f of rated) {
    ratingDist[f.rating - 1] += 1;
    sum += f.rating;
  }
  // 口碑榜按记忆聚合，不用单条记录代表一条记忆；不足 3 次评分不冒充实证。
  const byMem = new Map<string, number[]>();
  for (const f of rated) {
    const arr = byMem.get(f.memory_id) ?? [];
    arr.push(f.rating);
    byMem.set(f.memory_id, arr);
  }
  const ranked = [...byMem.entries()]
    .map(([memory_id, ratings]) => ({
      memory_id,
      avgRating: ratings.reduce((s, n) => s + n, 0) / ratings.length,
      count: ratings.length,
    }))
    .filter((x) => x.count >= 3);
  const topLiked = [...ranked]
    .sort((a, b) => b.avgRating - a.avgRating || b.count - a.count)
    .slice(0, 2);
  const topDisliked = [...ranked]
    .sort((a, b) => a.avgRating - b.avgRating || b.count - a.count)
    .slice(0, 2);
  return {
    confirm: list.filter((f) => f.action === 'confirm').length,
    reject: list.filter((f) => f.action === 'reject').length,
    disputed: list.filter((f) => f.action === 'disputed').length,
    total: list.length,
    ratingDist,
    avgRating: rated.length > 0 ? Math.round((sum / rated.length) * 100) / 100 : 0,
    trustTotal: Math.round(list.reduce((s, f) => s + f.trust_delta, 0) * 100) / 100,
    topLiked,
    topDisliked,
  };
}

/** 提交后的反馈记录（request_id 继承链路，fb_ 前缀） */
export function composeRecord(d: FeedbackDraft, requestId: string, delta = trustDelta(d.action)): FeedbackRecord {
  return {
    ...d,
    id: requestId || `fb_${Date.now().toString(36)}`,
    trust_delta: delta,
    created_at: new Date().toISOString(),
  };
}
