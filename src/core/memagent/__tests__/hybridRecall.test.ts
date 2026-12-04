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
import type { EmbeddingProvider, HybridEmbedding } from '../types.ts';

const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };

function makeAgent(hybrid?: { enabled: boolean; provider: EmbeddingProvider }) {
  const storage = new InMemoryStorage();
  const vector = new JsVectorBackend();
  const ma = createMemAgent({
    form: 'desktop', account: ACCOUNT, llm: new FakeLlmProvider(), vector, storage,
    ...(hybrid ? { hybrid } : {}),
  });
  return { ma, storage };
}

/** 双路 provider：query 与命中词的 dense/sparse 完全可控；无需模型/tokenizer */
function fakeHybrid(): EmbeddingProvider {
  let calls = 0;
  const provider: EmbeddingProvider = {
    id: 'fake-hybrid', dim: 3, local: true,
    async embed(texts) { return texts.map(() => [1, 0, 0]); },
    async embedHybrid(texts): Promise<HybridEmbedding[]> {
      calls++;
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
  Object.defineProperty(provider, 'calls', { get: () => calls });
  return provider;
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
