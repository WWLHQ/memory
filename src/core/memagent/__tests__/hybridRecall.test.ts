// 阶段C（2026-12-03）：召回 hybrid 分支接线 —— 默认关逐字不变 / 启用走 RRF / topK 14 / 审计字段。
// 规格真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §八·C。
// 红线：不写记忆、不改三系统审计形状；查询与候选双路由可注入 provider 提供（fake，零下载）。
import { describe, expect, it } from 'vitest';
import { createMemAgent } from '../agent.ts';
import { FakeLlmProvider } from '../llm.ts';
import { InMemoryStorage } from '../storage.ts';
import { JsVectorBackend } from '../vector.ts';
import { BgeM3Int8Provider } from '../hybridProvider.ts';
import { DEFAULT_HYBRID_RANK_CONFIG, sparseDot } from '../hybridRank.ts';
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
