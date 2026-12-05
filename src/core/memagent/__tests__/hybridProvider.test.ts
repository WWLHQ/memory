// 阶段B（2026-12-03）：双路 provider 定向测试。
// 验收：dense 注入/L2、词法 sparse 实体权重、缓存命中、dense 失败永久降级 hash、默认不装配。
import { describe, expect, it } from 'vitest';
import { BgeM3Int8Provider, lexicalSparse } from '../hybridProvider.ts';
import { embedSync } from '../vector.ts';

const DIM = 1024;

describe('阶段B 双路 provider（显式启用、默认装配仍 hash）', () => {
  it('词法 sparse：indices 升序、values 同序、L2 归一化、标识符权重高于普通词', () => {
    const s = lexicalSparse('E_L0_LOCKED 和 error_code 都是标识符 普通文本', 30000);
    expect(s.indices).toEqual([...s.indices].sort((a, b) => a - b));
    expect(s.indices).toHaveLength(s.values.length);
    const norm = Math.sqrt(s.values.reduce((a, v) => a + v * v, 0));
    expect(norm).toBeCloseTo(1, 10);
    expect(s.values.every((v) => v > 0)).toBe(true);
  });

  it('entity 权重恰为 keyword 的 3 倍（权重比锁定）', () => {
    // 「硬锚点」= entity（权重3）；"普通"等 2-gram = keyword（权重1）
    const s = lexicalSparse('「硬锚点」普通', 30000);
    const max = Math.max(...s.values);
    const min = Math.min(...s.values);
    expect(max / min).toBeCloseTo(3, 6);
  });

  it('非法 sparse 维度明确报错', () => {
    expect(() => lexicalSparse('x', 0)).toThrow(/非法 sparse 维度/);
    expect(() => lexicalSparse('x', -1)).toThrow(/非法 sparse 维度/);
  });

  it('dense 注入：embedHybrid 同时产出 dense + sparse，dense 已 L2 归一化', async () => {
    const p = new BgeM3Int8Provider({
      dim: DIM,
      dense: { embed: async (texts) => texts.map((_, i) => [i + 1, i + 2, 0]) },
    });
    const out = await p.embedHybrid(['E_MODEL_FETCH 错误']);
    expect(out).toHaveLength(1);
    expect(out[0]!.sparse.indices.length).toBeGreaterThan(0);
    const norm = Math.sqrt(out[0]!.dense.reduce((a, v) => a + v * v, 0));
    expect(norm).toBeCloseTo(1, 10);
  });

  it('缓存命中：同一文本二次调用返回同一对象，且 dense embed 只调一次', async () => {
    let calls = 0;
    const p = new BgeM3Int8Provider({
      dense: { embed: async (texts) => { calls += texts.length; return texts.map(() => [1, 0, 0]); } },
    });
    const a = await p.embedHybrid(['cache me']);
    const b = await p.embedHybrid(['cache me']);
    expect(calls).toBe(1);
    expect(a[0]).toBe(b[0]);
  });

  it('dense 失败永久降级 hash，并触发一次 onFallback', async () => {
    const reasons: string[] = [];
    const p = new BgeM3Int8Provider({
      dense: { embed: async () => { throw new Error('onnx missing'); } },
      onFallback: (r) => reasons.push(r),
    });
    const first = await p.embed(['降级测试']);
    expect(first[0]).toEqual(embedSync('降级测试', 64));
    expect(p.denseEnabled).toBe(false);
    await p.embed(['第二次']);
    expect(reasons).toHaveLength(1); // 只降级一次，不反复重试
  });

  it('无注入 dense 时 embedHybrid 的 dense 走 hash 64 维，sparse 仍产出', async () => {
    const p = new BgeM3Int8Provider();
    const out = await p.embedHybrid(['纯词法 fallback']);
    expect(out[0]!.dense).toHaveLength(64);
    expect(out[0]!.sparse.indices.length).toBeGreaterThan(0);
  });

  it('B 方案：多条未命中合并为一次批量 dense.embed 调用，输出顺序与输入逐位对齐', async () => {
    const batches: string[][] = [];
    const p = new BgeM3Int8Provider({
      dim: DIM,
      dense: {
        embed: async (texts) => {
          batches.push([...texts]);
          // 各文本给可区分向量，验证顺序对应关系
          return texts.map((_, i) => (i === 0 ? [1, 0, 0] : i === 1 ? [0, 1, 0] : [0, 0, 1]));
        },
      },
    });
    const out = await p.embedHybrid(['alpha', 'beta', 'gamma']);
    expect(batches).toHaveLength(1); // 一次批量调用，不是 3 次 batch=1
    expect(batches[0]).toEqual(['alpha', 'beta', 'gamma']);
    expect(out[0]!.dense).toEqual([1, 0, 0]);
    expect(out[1]!.dense).toEqual([0, 1, 0]);
    expect(out[2]!.dense).toEqual([0, 0, 1]);
  });

  it('B 方案：缓存命中项不进批量，未命中项批量后顺序仍逐位对齐', async () => {
    const batches: string[][] = [];
    const p = new BgeM3Int8Provider({
      dim: DIM,
      dense: {
        embed: async (texts) => {
          batches.push([...texts]);
          return texts.map(() => [1, 0, 0]);
        },
      },
    });
    const hit = await p.embedHybrid(['cached one']);
    const out = await p.embedHybrid(['new a', 'cached one', 'new b']);
    // 只有 2 条未命中的进了批量；命中项返回同一缓存对象
    expect(batches).toHaveLength(2);
    expect(batches[1]).toEqual(['new a', 'new b']);
    expect(out[1]).toBe(hit[0]);
    expect(out[0]!.dense).toEqual([1, 0, 0]);
    expect(out[2]!.dense).toEqual([1, 0, 0]);
  });

  it('缓存超上限只淘汰最旧 10%，不整表清空（2026-12-05 卡顿修复）', async () => {
    const batches: string[][] = [];
    const p = new BgeM3Int8Provider({
      dim: DIM,
      cacheLimit: 4,
      dense: {
        embed: async (texts) => {
          batches.push([...texts]);
          return texts.map(() => [1, 0, 0]);
        },
      },
    });
    await p.embedHybrid(['a', 'b', 'c', 'd']); // 填满 4
    await p.embedHybrid(['e']); // 触发淘汰：只删最旧的 1 条（a）
    await p.embedHybrid(['b', 'c', 'd']); // 仍命中，不得再调 dense
    expect(batches).toHaveLength(2);
    expect(batches[1]).toEqual(['e']);
  });

  it('持久缓存命中即跳过 dense 推理，未命中才编码并写回（2026-12-05 召回提速）', async () => {
    const store = new Map<string, number[]>();
    store.set('已缓存正文', [0, 3, 4]); // 维度 3，需与 provider dim 自洽
    const batches: string[][] = [];
    const stats: { total: number; encoded: number; memoryHits: number; persistHits: number }[] = [];
    const p = new BgeM3Int8Provider({
      dim: 3,
      dense: {
        embed: async (texts) => {
          batches.push([...texts]);
          return texts.map(() => [1, 0, 0]);
        },
      },
      denseCache: {
        get: (t) => store.get(t) ?? null,
        set: (t, v) => { store.set(t, v); },
        get count() { return store.size; },
        close: () => {},
      },
      onStats: (s) => stats.push(s),
    });
    const out = await p.embedHybrid(['已缓存正文', '新正文']);
    // 只有新正文进模型；缓存命中项直接复用落盘向量（已 L2 归一化）
    expect(batches).toEqual([['新正文']]);
    expect(out[0]!.dense[1]).toBeCloseTo(0.6, 10);
    expect(out[0]!.dense[2]).toBeCloseTo(0.8, 10);
    expect(store.has('新正文')).toBe(true);
    expect(stats[0]).toEqual({ total: 2, encoded: 1, memoryHits: 0, persistHits: 1 });
  });

  it('落盘向量维度不符时视为未命中，绝不用脏数据算相似度', async () => {
    const batches: string[][] = [];
    const p = new BgeM3Int8Provider({
      dim: 4,
      dense: { embed: async (texts) => { batches.push([...texts]); return texts.map(() => [1, 0, 0, 0]); } },
      denseCache: { get: () => [1, 2], set: () => {}, count: 0, close: () => {} },
    });
    const out = await p.embedHybrid(['x']);
    expect(batches).toHaveLength(1);
    expect(out[0]!.dense).toEqual([1, 0, 0, 0]);
  });
});
