// 阶段A（2026-12-03）：混合检索纯算法层 —— RRF 融合 / 归一化 / MMR 重排。
// 规格真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §五。
// 红线：纯函数、零副作用、默认关、未接线；不写记忆、不写审计、不改 Memory.embedding。
// 时间衰减按拍板 B1 由 scoreMemory → freshnessOf 承担，本层不做二次衰减。
import { MemAgentError } from './errors.ts';
import type { HybridRankConfig, Scored, SparseVector } from './types.ts';

/** 用户拍板默认值；不写死在 agent.ts，未来可进 growth:v1 热更 */
export const DEFAULT_HYBRID_RANK_CONFIG: HybridRankConfig = {
  per_route: 24,
  rrf_k: 60,
  mmr_lambda: 0.7,
  top_k: 14,
};

/**
 * 粗排 top-K（2026-12-04 内存事故修复 / 2026-12-05 卡顿修复）：
 * 候选超过该数时先按保底相关度粗排，只把 top-K 送 dense 编码。
 * 背景：全库 ~8394 条一次性进 ONNX（512 token 批）会让 ORT 原生内存 +1.8GB 且永不归还
 * （实测 RSS 725MB → 2678MB），桌面端 2.4GB 卡死。
 * 2026-12-05 再收：64 条 × 512 token 仍使主进程 4 核打满 35s、/api/health 阻塞 >10s
 * （界面卡假死），降到 24 条 —— RRF 融合只需每路有足够候选，24 条覆盖头部排序足够，
 * 未入模型者沿用粗排保底相关度（不归 0，排序语义不变）。
 * 2026-12-05 三收（召回太慢）：24 → 16。bge-m3-int8 单条 ~300ms，16 条是「top-5 命中质量」
 * 与「单次编码 ≤5s」的折中；配合 dense 向量持久缓存，命中后整次召回只剩 query 一条要编码。
 */
export const DEFAULT_HYBRID_COARSE_TOP_K = 16;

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

/**
 * 稀疏向量内积：两路 L2 归一化后的 lexical 权重点积（indices 升序、values 同序）。
 * 双指针 O(n+m)，同 id 才相乘累加；非法输入（长度不等/无序）明确报错，不静默给 0。
 */
export function sparseDot(a: SparseVector, b: SparseVector): number {
  if (a.indices.length !== a.values.length || b.indices.length !== b.values.length) {
    throw new MemAgentError('E_VECTOR', '稀疏向量 indices/values 长度不等');
  }
  let i = 0;
  let j = 0;
  let sum = 0;
  while (i < a.indices.length && j < b.indices.length) {
    const ai = a.indices[i]!;
    const bj = b.indices[j]!;
    if (ai === bj) { sum += a.values[i]! * b.values[j]!; i++; j++; }
    else if (ai < bj) i++;
    else j++;
  }
  return sum;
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
 * A 方案（2026-12-05）：把「未进 RRF 榜的候选」压到「榜尾」之下，只保留相对次序。
 *
 * 为什么必须做：hybrid 启用时 `relevance` 有两个来源——进榜的是 norm(RRF)（0–1，榜尾可能只有 0.1），
 * 未进榜的是粗排保底分。hash 口径下保底分很小（<0.15），两种量纲勉强可比；换成 bge-m3 全库余弦后
 * 保底分是 0.5–0.9，会**大面积压过榜上命中**，等于把 RRF 的名次整个作废。
 *
 * 口径（诚实、可复现）：
 *  - 榜上原值不动；
 *  - 未上榜者按 `baseRel / max(baseRel)` 映射到 `[0, floor)`，`floor` = 榜上最小值；
 *    因此任一未上榜者严格小于榜尾，「RRF 名次 > 保底序」不会被翻转；
 *  - 榜为空（全部候选都没进融合，例如 dense 分全 ≤0）→ 原样返回 baseRel，没有可对齐的对象；
 *  - 榜上分全为 0（normalizeScores 的退化分支）→ floor=0，未上榜者一律 0（与榜上同分，按 scoreMemory 其它分量排）。
 */
export function blendUnrankedRel(
  rel: Map<string, number>,
  baseRel: Map<string, number>,
): Map<string, number> {
  const out = new Map(rel);
  if (rel.size === 0) {
    for (const [id, v] of baseRel) out.set(id, v);
    return out;
  }
  let floor = Number.POSITIVE_INFINITY;
  for (const v of rel.values()) if (v < floor) floor = v;
  const unranked: Array<[string, number]> = [];
  let maxBase = 0;
  for (const [id, v] of baseRel) {
    if (rel.has(id)) continue;
    unranked.push([id, v]);
    if (v > maxBase) maxBase = v;
  }
  if (unranked.length === 0 || maxBase <= 0 || !Number.isFinite(floor)) {
    for (const [id] of unranked) out.set(id, 0);
    return out;
  }
  const cap = floor * (1 - 1e-9); // 严格小于榜尾：归一化到 [0, floor)
  for (const [id, v] of unranked) {
    out.set(id, round(Math.max(0, v) / maxBase * cap));
  }
  return out;
}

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

export interface HybridRelevanceInput {
  /** 已按 dense cosine 排序的候选（数组顺序 = 名次，从 1 起） */
  dense: Scored[];
  /** 已按 sparse 内积排序的候选（数组顺序 = 名次，从 1 起） */
  sparse: Scored[];
  cfg?: HybridRankConfig;
  mmr?: { enabled: boolean; sim: Similarity };
}

export interface HybridRelevanceResult {
  /** mem_id → norm(RRF) 相关性，只含融合后 top_k 条；未入榜的记忆不在表里 */
  rel: Map<string, number>;
  diag: { rrf: number; dense_hits: number; sparse_hits: number; mmr_applied: boolean };
}

/**
 * 阶段C 降维注入的纯函数核心：两路 Top-N → RRF →（可选 MMR）→ 归一化 → relevance map。
 * 不写记忆、不写审计、不碰 scoreMemory；调用方把 rel.get(mem_id) 当 relevance 入参即可。
 */
export function hybridRelevance(input: HybridRelevanceInput): HybridRelevanceResult {
  const cfg = input.cfg ?? DEFAULT_HYBRID_RANK_CONFIG;
  const ranked = hybridRank({
    dense: input.dense, sparse: input.sparse, cfg,
    ...(input.mmr ? { mmr: input.mmr } : {}),
  });
  // 阶段D 关键：mmrRerank 只改「选中顺序」，返回的 score 仍是 norm(RRF)；若直接把这份
  // score 当 relevance 注入 scoreMemory，后续按分数重排会把 MMR 的多样性顺序整个抹掉。
  // 故 MMR 启用时按选中顺序重算 MMR value = λ·norm(RRF) − (1−λ)·maxSim（负分钳 0），
  // 再归一化，让「选中顺序 = relevance 降序」，穿透 scoreMemory 后仍保持多样性。
  const byRank = normalizeScores(ranked);
  const normed = input.mmr?.enabled
    ? (() => {
      const picked: Scored[] = [];
      const values: Scored[] = [];
      for (const s of byRank) {
        let maxSim = 0;
        for (const p of picked) maxSim = Math.max(maxSim, input.mmr!.sim(s.mem_id, p.mem_id));
        picked.push(s);
        values.push({
          mem_id: s.mem_id,
          score: Math.max(0, round(cfg.mmr_lambda * s.score - (1 - cfg.mmr_lambda) * maxSim)),
        });
      }
      return normalizeScores(values);
    })()
    : byRank;
  return {
    rel: new Map(normed.map((s) => [s.mem_id, s.score])),
    diag: {
      rrf: cfg.rrf_k,
      dense_hits: input.dense.slice(0, cfg.per_route).length,
      sparse_hits: input.sparse.slice(0, cfg.per_route).length,
      mmr_applied: input.mmr?.enabled === true,
    },
  };
}
