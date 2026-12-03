// 阶段A（2026-12-03）：混合检索纯算法层定向测试。
// 验收口径：RRF=Σ1/(k+rank)；归一化 max→1；MMR λ 两极端；参数边界明确报错；默认不启用 MMR。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HYBRID_RANK_CONFIG,
  fuseRRF,
  hybridRank,
  mmrRerank,
  normalizeScores,
  type Similarity,
} from '../hybridRank.ts';

const CFG = DEFAULT_HYBRID_RANK_CONFIG;

describe('阶段A 混合检索纯算法层（默认关、未接线）', () => {
  it('默认参数 = 用户拍板值 (24/60/0.7/14)', () => {
    expect(CFG.per_route).toBe(24);
    expect(CFG.rrf_k).toBe(60);
    expect(CFG.mmr_lambda).toBe(0.7);
    expect(CFG.top_k).toBe(14);
  });

  it('RRF 按 Σ1/(k+rank) 融合，同路重复 mem_id 只计最好名次', () => {
    const dense = [
      { mem_id: 'a', score: 0.9 },
      { mem_id: 'b', score: 0.8 },
      { mem_id: 'c', score: 0.7 },
      { mem_id: 'a', score: 0.6 }, // 重复，只计 rank1
    ];
    const sparse = [
      { mem_id: 'a', score: 1 },
      { mem_id: 'c', score: 0.9 },
    ];
    const r = fuseRRF(dense, sparse, CFG);
    expect(r.map((x) => x.mem_id)).toEqual(['a', 'c', 'b']);
    expect(r[0]!.score).toBeCloseTo(2 / 61, 10);
    expect(r[1]!.score).toBeCloseTo(1 / 63 + 1 / 62, 10);
    expect(r[2]!.score).toBeCloseTo(1 / 62, 10);
  });

  it('同分按 mem_id 字典序确定性排序（可复现）', () => {
    const r = fuseRRF(
      [{ mem_id: 'a', score: 1 }, { mem_id: 'b', score: 0.9 }],
      [{ mem_id: 'b', score: 1 }, { mem_id: 'a', score: 0.9 }],
      CFG,
    );
    expect(r.map((x) => x.mem_id)).toEqual(['a', 'b']);
    expect(r[0]!.score).toBeCloseTo(r[1]!.score, 12);
  });

  it('归一化 max→1，全零保持全零（不制造假相关）', () => {
    const r = normalizeScores([
      { mem_id: 'a', score: 2 },
      { mem_id: 'b', score: 1 },
      { mem_id: 'c', score: 0 },
    ]);
    expect(r.map((x) => x.score)).toEqual([1, 0.5, 0]);
    expect(normalizeScores([{ mem_id: 'z', score: 0 }])[0]!.score).toBe(0);
  });

  it('MMR λ=1 等价按分数排序', () => {
    const sim: Similarity = (a, b) => (a === b ? 1 : 0);
    const r = mmrRerank(
      [{ mem_id: 'a', score: 1 }, { mem_id: 'b', score: 0.5 }, { mem_id: 'c', score: 0.2 }],
      sim, 1, 3,
    );
    expect(r.map((x) => x.mem_id)).toEqual(['a', 'b', 'c']);
  });

  it('MMR λ=0 优先选与已选最不相似的', () => {
    // a、b 高相似；c 与二者都不相似 → 第二位应选 c 而非 b
    const sim: Similarity = (a, b) => {
      if (a === b) return 1;
      if ((a === 'a' && b === 'b') || (a === 'b' && b === 'a')) return 1;
      return 0;
    };
    const r = mmrRerank(
      [{ mem_id: 'a', score: 1 }, { mem_id: 'b', score: 0.9 }, { mem_id: 'c', score: 0.8 }],
      sim, 0, 3,
    );
    expect(r.map((x) => x.mem_id)).toEqual(['a', 'c', 'b']);
  });

  it('组合入口默认不启用 MMR，按 top_k=14 截断', () => {
    const dense = Array.from({ length: 20 }, (_, i) => ({
      mem_id: `m${String(i).padStart(2, '0')}`, score: 20 - i,
    }));
    const r = hybridRank({ dense, sparse: [] });
    expect(r).toHaveLength(CFG.top_k);
    expect(r[0]!.mem_id).toBe('m00');
  });

  it('非法参数明确报错（边界锁）', () => {
    expect(() => fuseRRF([], [], { ...CFG, per_route: 0 })).toThrow(/非法每路候选数/);
    expect(() => fuseRRF([], [], { ...CFG, rrf_k: -1 })).toThrow(/非法 RRF k/);
    expect(() => fuseRRF([], [], { ...CFG, top_k: 0 })).toThrow(/非法 top_k/);
    expect(() => fuseRRF([], [], { ...CFG, mmr_lambda: 1.5 })).toThrow(/非法 MMR λ/);
  });
});
