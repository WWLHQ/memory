// 阶段A（2026-12-03）：混合检索纯算法层 —— RRF 融合 / 归一化 / MMR 重排。
// 规格真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §五。
// 红线：纯函数、零副作用、默认关、未接线；不写记忆、不写审计、不改 Memory.embedding。
// 时间衰减按拍板 B1 由 scoreMemory → freshnessOf 承担，本层不做二次衰减。
import { MemAgentError } from './errors.ts';
import type { HybridRankConfig, Scored } from './types.ts';

/** 用户拍板默认值；不写死在 agent.ts，未来可进 growth:v1 热更 */
export const DEFAULT_HYBRID_RANK_CONFIG: HybridRankConfig = {
  per_route: 24,
  rrf_k: 60,
  mmr_lambda: 0.7,
  top_k: 14,
};

/** 消除浮点加法顺序差异，保证同分确定性排序（测试/审计可复现） */
function round(v: number): number {
  return Math.round(v * 1e12) / 1e12;
}

function assertConfig(cfg: HybridRankConfig): void {
  if (!Number.isInteger(cfg.per_route) || cfg.per_route < 1) {
    throw new MemAgentError('E_VECTOR', `非法每路候选数：${cfg.per_route}`);
  }
  if (!Number.isInteger(cfg.rrf_k) || cfg.rrf_k < 0) {
    throw new MemAgentError('E_VECTOR', `非法 RRF k：${cfg.rrf_k}`);
  }
  if (!Number.isInteger(cfg.top_k) || cfg.top_k < 1) {
    throw new MemAgentError('E_VECTOR', `非法 top_k：${cfg.top_k}`);
  }
  if (typeof cfg.mmr_lambda !== 'number' || cfg.mmr_lambda < 0 || cfg.mmr_lambda > 1) {
    throw new MemAgentError('E_VECTOR', `非法 MMR λ：${cfg.mmr_lambda}`);
  }
}

/**
 * RRF 融合：两路候选各自已取 Top per_route（数组顺序即排名，从 1 起）。
 * score(d) = Σ_r 1 / (k + rank_r(d))
 * 同一路重复 mem_id 只计最好名次；结果按分数降序，同分按 mem_id 字典序。
 */
export function fuseRRF(dense: Scored[], sparse: Scored[], cfg: HybridRankConfig): Scored[] {
  assertConfig(cfg);
  const ranks = new Map<string, { d?: number; s?: number }>();
  const put = (list: Scored[], key: 'd' | 's'): void => {
    list.slice(0, cfg.per_route).forEach((s, i) => {
      const cur = ranks.get(s.mem_id) ?? {};
      if (cur[key] === undefined) cur[key] = i + 1;
      ranks.set(s.mem_id, cur);
    });
  };
  put(dense, 'd');
  put(sparse, 's');
  return [...ranks.entries()]
    .map(([mem_id, r]) => ({
      mem_id,
      score: round((r.d === undefined ? 0 : 1 / (cfg.rrf_k + r.d))
        + (r.s === undefined ? 0 : 1 / (cfg.rrf_k + r.s))),
    }))
    .sort((a, b) => b.score - a.score || a.mem_id.localeCompare(b.mem_id));
}

/** 最大值归一化到 [0,1]；全零保持全零（不制造假相关） */
export function normalizeScores(list: Scored[]): Scored[] {
  let max = 0;
  for (const s of list) if (s.score > max) max = s.score;
  if (max <= 0) return list.map((s) => ({ ...s, score: 0 }));
  return list.map((s) => ({ ...s, score: round(s.score / max) }));
}

export type Similarity = (a: string, b: string) => number;

/**
 * MMR 贪心重排：argmax[λ·norm(RRF) − (1−λ)·max_{s∈Selected} sim(d,s)]。
 * sim 由调用方注入（阶段C 传 dense cosine），本层不碰向量库。
 * λ=1 等价按分数排序；λ=0 纯多样性。默认不启用（见 hybridRank）。
 */
export function mmrRerank(candidates: Scored[], sim: Similarity, lambda: number, topK: number): Scored[] {
  if (candidates.length === 0) return [];
  const norm = normalizeScores(candidates);
  const selected: Scored[] = [];
  const rest = [...norm];
  while (rest.length > 0 && selected.length < topK) {
    let bestIdx = 0;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < rest.length; i++) {
      let maxSim = 0;
      for (const s of selected) maxSim = Math.max(maxSim, sim(rest[i].mem_id, s.mem_id));
      const value = lambda * rest[i].score - (1 - lambda) * maxSim;
      if (value > bestScore) { bestScore = value; bestIdx = i; }
    }
    const [picked] = rest.splice(bestIdx, 1);
    if (picked) selected.push(picked);
  }
  return selected;
}

export interface HybridRankArgs {
  dense: Scored[];
  sparse: Scored[];
  cfg?: HybridRankConfig;
  /** 默认不启用；显式 enabled=true 且注入 sim 才做 MMR */
  mmr?: { enabled: boolean; sim: Similarity };
}

/** 组合入口：RRF 融合 →（可选 MMR）→ top_k 截断 */
export function hybridRank(args: HybridRankArgs): Scored[] {
  const cfg = args.cfg ?? DEFAULT_HYBRID_RANK_CONFIG;
  const fused = fuseRRF(args.dense, args.sparse, cfg);
  return args.mmr?.enabled
    ? mmrRerank(fused, args.mmr.sim, cfg.mmr_lambda, cfg.top_k)
    : fused.slice(0, cfg.top_k);
}
