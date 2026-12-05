// 阶段C（2026-12-03）：召回 hybrid 分支接线 —— 默认关逐字不变 / 启用走 RRF / topK 14 / 审计字段。
// 规格真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §八·C。
// 红线：不写记忆、不改三系统审计形状；查询与候选双路由可注入 provider 提供（fake，零下载）。
import { describe, expect, it } from 'vitest';
import { createMemAgent } from '../agent.ts';
import { FakeLlmProvider } from '../llm.ts';
import { InMemoryStorage } from '../storage.ts';
import { JsVectorBackend } from '../vector.ts';
import { BgeM3Int8Provider } from '../hybridProvider.ts';
import { DEFAULT_HYBRID_RANK_CONFIG, blendUnrankedRel, sparseDot } from '../hybridRank.ts';
import { MemAgentError } from '../errors.ts';
import type { EmbeddingProvider, HybridEmbedding, HybridRecallOptions } from '../types.ts';

const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };

function makeAgent(hybrid?: HybridRecallOptions) {
  const storage = new InMemoryStorage();
  const vector = new JsVectorBackend();
  const ma = createMemAgent({
    form: 'desktop', account: ACCOUNT, llm: new FakeLlmProvider(), vector, storage,
    ...(hybrid ? { hybrid } : {}),
  });
  return { ma, storage };
}

/** 双路 provider：query 与命中词的 dense/sparse 完全可控；无需模型/tokenizer。
 *  记录 calls 次数与 lastTexts（最近一次 embedHybrid 的输入文本），供粗排断言用。 */
function fakeHybrid(): EmbeddingProvider & { calls: number; lastTexts: string[] } {
  let calls = 0;
  const lastTexts: string[] = [];
  return {
    id: 'fake-hybrid', dim: 3, local: true,
    get calls() { return calls; },
    lastTexts,
    async embed(texts) { return texts.map(() => [1, 0, 0]); },
    async embedHybrid(texts): Promise<HybridEmbedding[]> {
      calls++;
      lastTexts.length = 0;
      lastTexts.push(...texts);
      return texts.map((t) => {
        const alpha = t.includes('alpha');
        return {
          dense: alpha ? [1, 0, 0] : [0, 1, 0],
          sparse: alpha
            ? { indices: [1], values: [1] }
            : { indices: [2], values: [1] },
        };
      });
    },
  };
}

describe('阶段C · hybrid 召回分支', () => {
  it('默认未注入：结果逐字走单路，审计无 hybrid 字段', async () => {
    const { ma, storage } = makeAgent();
    await ma._seedMemory({ content: 'alpha config key', category: 'fact', project_id: 'P1', decay_class: 'hot' });
    const r = await ma.recall({ query: 'alpha', project_id: 'P1' });
    expect(r.hits.length).toBeGreaterThan(0);
    const audits = await storage.queryAudit({ action: 'recall' });
    expect(audits[0]!.detail).not.toHaveProperty('hybrid');
  });

  it('enabled=true：dense/sparse 双路 RRF 决定命中顺序，审计落 hybrid 诊断', async () => {
    const provider = fakeHybrid();
    const { ma, storage } = makeAgent({ enabled: true, provider });
    const other = await ma._seedMemory({ content: 'beta config key', category: 'fact', project_id: 'P1', decay_class: 'hot' });
    const target = await ma._seedMemory({ content: 'alpha config key', category: 'fact', project_id: 'P1', decay_class: 'hot' });

    const r = await ma.recall({ query: 'alpha', project_id: 'P1' });
    // 主向量 hash 可能把 beta 排前；hybrid 启用后 alpha 的 dense/sparse 都是 top1，必居首。
    // beta 若 relevance=0 触发既有冷回填逃生阀，允许被补带——该行为逐字不变，不在本断言范围。
    expect(r.hits[0]!.mem_id).toBe(target.mem_id);
    expect(other.mem_id).toBeTruthy();
    const audits = await storage.queryAudit({ action: 'recall' });
    expect(audits[0]!.detail.hybrid).toMatchObject({
      rrf: DEFAULT_HYBRID_RANK_CONFIG.rrf_k, mmr_applied: false,
    });
    expect((provider as unknown as { calls: number }).calls).toBe(1);
  });

  it('top_k 14 合法（两处校验）；15 明确报错', async () => {
    const { ma } = makeAgent();
    for (let i = 0; i < 14; i++) {
      await ma._seedMemory({ content: `doc-${i} alpha`, category: 'fact', project_id: 'P1', decay_class: 'hot' });
    }
    await expect(ma.recall({ query: 'alpha', project_id: 'P1', top_k: 14 })).resolves.toBeDefined();
    await expect(ma.recall({ query: 'alpha', project_id: 'P1', top_k: 15 })).rejects.toThrow(MemAgentError);
    // session 分支同样放宽到 14：无 s1 记忆也应通过校验并返回空命中，而非抛「1–10」错。
    await expect(ma.recall({
      query: 'alpha', project_id: 'P1', scope: 'session', session_id: 's1', top_k: 14,
    })).resolves.toBeDefined();
    await expect(ma.recall({
      query: 'alpha', project_id: 'P1', scope: 'session', session_id: 's1', top_k: 15,
    })).rejects.toThrow(MemAgentError);
  });

  it('provider 无 embedHybrid：视作未启用，不报错、审计无 hybrid', async () => {
    const plain: EmbeddingProvider = { id: 'plain', dim: 3, local: true, async embed(t) { return t.map(() => [1, 0, 0]); } };
    const { ma, storage } = makeAgent({ enabled: true, provider: plain });
    await ma._seedMemory({ content: 'alpha config key', category: 'fact', project_id: 'P1', decay_class: 'hot' });
    await ma.recall({ query: 'alpha', project_id: 'P1' });
    const audits = await storage.queryAudit({ action: 'recall' });
    expect(audits[0]!.detail).not.toHaveProperty('hybrid');
  });

  it('输出条数不符：明确报错，不静默降级', async () => {
    const bad: EmbeddingProvider = {
      id: 'bad', dim: 3, local: true, async embed(t) { return t.map(() => [1, 0, 0]); },
      async embedHybrid() { return []; },
    };
    const { ma } = makeAgent({ enabled: true, provider: bad });
    await ma._seedMemory({ content: 'alpha', category: 'fact', project_id: 'P1', decay_class: 'hot' });
    await expect(ma.recall({ query: 'alpha', project_id: 'P1' })).rejects.toThrow(MemAgentError);
  });

  it('粗排 top-K（2026-12-04 内存事故修复）：候选超限时只送 top-K 进模型，审计落 coarse_rank', async () => {
    const provider = fakeHybrid();
    const { ma, storage } = makeAgent({ enabled: true, provider, coarseTopK: 4 });
    // 种 8 条候选（> topK=4），query 只与 alpha 类相关
    for (let i = 0; i < 4; i++) {
      await ma._seedMemory({ content: `alpha doc ${i} config`, category: 'fact', project_id: 'P1', decay_class: 'hot' });
    }
    for (let i = 0; i < 4; i++) {
      await ma._seedMemory({ content: `unrelated filler ${i} zzz`, category: 'fact', project_id: 'P1', decay_class: 'hot' });
    }
    const r = await ma.recall({ query: 'alpha config', project_id: 'P1' });
    expect(r.hits.length).toBeGreaterThan(0);
    // 进模型的输入 = query + 4 条粗排胜者，绝不出现 9 条（全库）
    expect(provider.lastTexts.length).toBe(5);
    const audits = await storage.queryAudit({ action: 'recall' });
    const detail = audits[0]!.detail as {
      hybrid?: { coarse_rank?: { total: number; embedded: number; skipped: number } };
    } | null;
    expect(detail?.hybrid?.coarse_rank).toEqual({ total: 8, embedded: 4, skipped: 4 });
    // 粗排胜者必须是 alpha 类（保底相关度靠 query 覆盖率选中），filler 一条都不进模型
    for (const t of provider.lastTexts.slice(1)) expect(t).toContain('alpha');
  });

  it('粗排保底：未进模型的候选沿用轻量相关度，与未启用 hybrid 同口径（不为 0）', async () => {
    const provider = fakeHybrid();
    const { ma, storage } = makeAgent({ enabled: true, provider, coarseTopK: 1 });
    const a = await ma._seedMemory({ content: 'alpha config key', category: 'fact', project_id: 'P1', decay_class: 'hot' });
    const b = await ma._seedMemory({ content: 'beta config key', category: 'fact', project_id: 'P1', decay_class: 'hot' });
    await ma.recall({ query: 'alpha config', project_id: 'P1' });
    // 只有一条候选进了模型（+query）；其余两条是粗排跳过者
    const embeddedContents = new Set(provider.lastTexts.slice(1));
    const all = [a, b];
    const skipped = all.filter((m) => !embeddedContents.has(m.content));
    expect(skipped.length).toBe(1);
    // 对照组：同内容重新种子（mem_id 会重新生成），按「同内容对应行」比较 relevance
    const { ma: ma2, storage: storage2 } = makeAgent();
    const twin = new Map<string, string>(); // hybrid 跑 mem_id → 对照跑 mem_id
    for (const m of all) {
      const t = await ma2._seedMemory({ content: m.content, category: 'fact', project_id: 'P1', decay_class: 'hot' });
      twin.set(m.mem_id, t.mem_id);
    }
    await ma2.recall({ query: 'alpha config', project_id: 'P1' });
    // mems_detail 只落审计不进返回值：两边都从 recall 审计行取
    const relOf = async (st: InMemoryStorage, id: string): Promise<number> => {
      const audits = await st.queryAudit({ action: 'recall' });
      const rows = audits[0]!.detail.mems_detail as Array<[string, number, number, number, number, number]> | undefined;
      if (!rows) throw new Error(`mems_detail 缺失: count=${audits.length} keys=${Object.keys(audits[0]!.detail).join(',')}`);
      const row = rows.find((r) => r[0] === id);
      if (!row) throw new Error(`mems_detail 无该行: id=${id} rows=${JSON.stringify(rows)}`);
      return row[1]!;
    };
    for (const m of skipped) {
      const relH = await relOf(storage, m.mem_id);
      expect(relH).toBeCloseTo(await relOf(storage2, twin.get(m.mem_id)!), 6);
      expect(relH).toBeGreaterThan(0); // 沿用轻量口径，绝不归 0
    }
  });
});

describe('阶段C · sparse 内积纯函数', () => {
  it('同 id 累加，缺 id 不计；非法长度报错', () => {
    expect(sparseDot(
      { indices: [1, 3, 5], values: [0.5, 0.5, 0.7] },
      { indices: [3, 5, 9], values: [0.4, 0.6, 0.2] },
    )).toBeCloseTo(0.5 * 0.4 + 0.7 * 0.6, 8);
    expect(() => sparseDot({ indices: [1], values: [] }, { indices: [], values: [] })).toThrow(MemAgentError);
  });

  it('词法 sparse 来自 BgeM3Int8Provider：错误码/配置键命中非零', async () => {
    const p = new BgeM3Int8Provider();
    const [q, d] = await p.embedHybrid(['E_L0_LOCKED timeout', 'E_L0_LOCKED timeout']);
    expect(sparseDot(q.sparse, d.sparse)).toBeGreaterThan(0);
  });
});

describe('2026-12-05 召回耗时：粗排默认上界逐字锁定', () => {
  it('DEFAULT_HYBRID_COARSE_TOP_K = 16（24→16 是为「单次召回 ≤5s」定的折中）', async () => {
    const { DEFAULT_HYBRID_COARSE_TOP_K } = await import('../hybridRank.ts');
    expect(DEFAULT_HYBRID_COARSE_TOP_K).toBe(16);
  });
});


// A 方案（2026-12-05）：粗排保底相关度从「hash 余弦 × 覆盖率」换成「全库 bge-m3 余弦」。
// 测的是**口径切换本身**与三条降级纪律，不测模型质量（质量需真库 A/B，见 specs 报告）。
describe('A 方案 · denseScan 全库语义粗排', () => {
  /** 三条候选：A 词面全中（旧口径必居粗排第一），B/C 词面零覆盖（只能靠语义抬上来） */
  async function seedTriplet(ma: ReturnType<typeof makeAgent>['ma']) {
    const a = await ma._seedMemory({ content: 'alpha config key', category: 'fact', project_id: 'P1', decay_class: 'hot' });
    const b = await ma._seedMemory({ content: 'beta gamma delta', category: 'fact', project_id: 'P1', decay_class: 'hot' });
    const c = await ma._seedMemory({ content: 'epsilon zeta eta', category: 'fact', project_id: 'P1', decay_class: 'hot' });
    return { a, b, c };
  }

  it('命中：粗排由语义余弦决定，进模型的是 B（不是词面覆盖 100% 的 A）', async () => {
    const provider = fakeHybrid();
    const ids = { a: '', b: '', c: '' };
    const seenQueries: number[][] = [];
    const denseScan = (q: number[]): Map<string, number> => {
      seenQueries.push(q);
      return new Map([[ids.b, 0.9], [ids.c, 0.05], [ids.a, 0.01]]);
    };
    const { ma, storage } = makeAgent({ enabled: true, provider, coarseTopK: 1, denseScan });
    const { a, b, c } = await seedTriplet(ma);
    ids.a = a.mem_id; ids.b = b.mem_id; ids.c = c.mem_id;
    await ma.recall({ query: 'alpha config', project_id: 'P1' });

    // query 先单独编码一次（拿语义向量去扫描），再补候选正文 → 两次调用
    expect(seenQueries).toHaveLength(1);
    expect(seenQueries[0]).toEqual([1, 0, 0]);
    // 语义第一是 B；A 虽非语义近邻，但词面覆盖 100%，按「词法补选」跟着进模型（topK/2=1 条）
    expect(provider.lastTexts).toEqual([b.content, a.content]);
    const audits = await storage.queryAudit({ action: 'recall' });
    const hybrid = (audits[0]!.detail as { hybrid?: Record<string, unknown> }).hybrid!;
    expect(hybrid.rel_basis).toBe('dense-bge-m3');
    expect(hybrid.dense_covered).toBe(3);
    expect(hybrid.coarse_rank).toEqual({ total: 3, embedded: 2, skipped: 1 });
  });

  it('扫描空 Map（索引未就绪）：整段回退旧口径，进模型的回到 A，审计写 hash-cosine', async () => {
    const provider = fakeHybrid();
    const { ma, storage } = makeAgent({
      enabled: true, provider, coarseTopK: 1, denseScan: () => new Map<string, number>(),
    });
    const { a } = await seedTriplet(ma);
    await ma.recall({ query: 'alpha config', project_id: 'P1' });
    // 回退路径走「一次调用 = query + 候选」：A 词面全中，是粗排胜者
    expect(provider.lastTexts).toEqual(['alpha config', a.content]);
    const audits = await storage.queryAudit({ action: 'recall' });
    expect((audits[0]!.detail as { hybrid?: Record<string, unknown> }).hybrid!.rel_basis).toBe('hash-cosine');
  });

  it('provider 已降级（denseEnabled=false）：不调用扫描，一次编码走旧路径', async () => {
    let scanCalls = 0;
    const provider = { ...fakeHybrid(), denseEnabled: false };
    const { ma, storage } = makeAgent({
      enabled: true, provider, coarseTopK: 1,
      denseScan: () => { scanCalls += 1; return new Map<string, number>(); },
    });
    await seedTriplet(ma);
    await ma.recall({ query: 'alpha config', project_id: 'P1' });
    expect(scanCalls).toBe(0);
    // 旧路径一次调用 = query + 1 条粗排胜者
    expect(provider.lastTexts).toHaveLength(2);
    const audits = await storage.queryAudit({ action: 'recall' });
    expect((audits[0]!.detail as { hybrid?: Record<string, unknown> }).hybrid!.rel_basis).toBe('hash-cosine');
  });

  it('单条缺失（新写入未编码）：该条回退 hash 余弦，relevance 不归 0，dense_covered 如实计数', async () => {
    const provider = fakeHybrid();
    const ids = { a: '', b: '', c: '' };
    const denseScan = (): Map<string, number> => new Map([[ids.b, 0.9]]); // 只有 B 被索引
    const { ma, storage } = makeAgent({ enabled: true, provider, coarseTopK: 16, denseScan });
    const { a, b, c } = await seedTriplet(ma);
    ids.a = a.mem_id; ids.b = b.mem_id; ids.c = c.mem_id;
    await ma.recall({ query: 'alpha config', project_id: 'P1' });

    const audits = await storage.queryAudit({ action: 'recall' });
    const detail = audits[0]!.detail as {
      hybrid?: Record<string, unknown>;
      mems_detail?: Array<[string, number, number, number, number, number]>;
    };
    expect(detail.hybrid!.dense_covered).toBe(1);
    const relOf = (id: string): number => detail.mems_detail!.find((r) => r[0] === id)![1];
    // A 词面全中：缺失语义向量 → 走 hash 余弦 × 覆盖率，必须 > 0
    expect(relOf(a.mem_id)).toBeGreaterThan(0);
    // B 有语义分 0.9 → 相关度应明显高于 C（缺向量、词面零覆盖）
    expect(relOf(b.mem_id)).toBeGreaterThan(relOf(c.mem_id));
  });
});

// A 方案配套：量纲对齐纯函数。语义保底分（0.5–0.9）不能让「没进 RRF 榜」的条目压过榜上命中。
describe('A 方案 · blendUnrankedRel 量纲对齐', () => {
  it('未上榜者按相对序压到榜尾之下（严格小于 floor）', () => {
    const rel = new Map([['a', 1], ['b', 0.5]]);
    const base = new Map([['a', 1], ['b', 0.5], ['c', 0.9], ['d', 0.3]]);
    const out = blendUnrankedRel(rel, base);
    expect(out.get('a')).toBe(1);
    expect(out.get('b')).toBe(0.5);
    expect(out.get('c')!).toBeLessThan(0.5);
    expect(out.get('d')!).toBeLessThan(0.5);
    // 相对序保留：c(0.9) > d(0.3)
    expect(out.get('c')!).toBeGreaterThan(out.get('d')!);
  });

  it('榜为空：原样返回保底分（没有可对齐的对象）', () => {
    const out = blendUnrankedRel(new Map(), new Map([['x', 0.72], ['y', 0]]));
    expect(out.get('x')).toBe(0.72);
    expect(out.get('y')).toBe(0);
  });

  it('全部在榜 / 保底分全 0：不改写、不产生 NaN', () => {
    const all = blendUnrankedRel(new Map([['a', 1]]), new Map([['a', 0.9]]));
    expect([...all.entries()]).toEqual([['a', 1]]);
    const zero = blendUnrankedRel(new Map([['a', 0.4]]), new Map([['a', 0.4], ['z', 0]]));
    expect(zero.get('z')).toBe(0);
    expect(Number.isNaN(zero.get('z'))).toBe(false);
  });

  it('榜上全 0（归一化退化）：未上榜者也归 0，不虚高', () => {
    const out = blendUnrankedRel(new Map([['a', 0]]), new Map([['a', 0], ['b', 0.8]]));
    expect(out.get('b')).toBe(0);
  });
});
