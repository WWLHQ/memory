// 阶段D（2026-12-04）：MMR 实验层接线验收。
// 规格真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §五·第五步 / §八·D。
// 红线：默认关；仅 scene=critical 且显式 enabled 才运行；sim 可注入、缺省用 dense cosine；
//       不改 scoreMemory / 时间窗 / 影子探测 / 预算熔断，三系统审计形状不变。
import { describe, expect, it } from 'vitest';
import { createMemAgent } from '../agent.ts';
import { FakeLlmProvider } from '../llm.ts';
import { InMemoryStorage } from '../storage.ts';
import { JsVectorBackend } from '../vector.ts';
import type { EmbeddingProvider, HybridEmbedding, HybridRecallOptions } from '../types.ts';

const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };
const DOCS = ['alpha config', 'gamma config', 'beta config'] as const;

/** dense 排序 alpha > gamma > beta；sparse 只有 alpha 非零 —— RRF 榜序 alpha,gamma,beta */
function fakeDenseProvider(): EmbeddingProvider {
  const vec = (t: string): HybridEmbedding => {
    if (t.includes('alpha')) return { dense: [1, 0, 0], sparse: { indices: [1], values: [1] } };
    if (t.includes('gamma')) return { dense: [0.9, 0.1, 0], sparse: { indices: [3], values: [1] } };
    return { dense: [0.5, 0.5, 0], sparse: { indices: [2], values: [1] } };
  };
  return {
    id: 'fake-mmr', dim: 3, local: true,
    async embed(texts) { return texts.map((t) => vec(t).dense); },
    async embedHybrid(texts) { return texts.map((t) => vec(t)); },
  };
}

async function make(hybrid: HybridRecallOptions, docs: readonly string[]) {
  const storage = new InMemoryStorage();
  const ma = createMemAgent({
    form: 'desktop', account: ACCOUNT, llm: new FakeLlmProvider(),
    vector: new JsVectorBackend(), storage, hybrid,
  });
  const ids = new Map<string, string>();
  for (const text of docs) {
    const m = await ma._seedMemory({ content: text, category: 'fact', project_id: 'P1', decay_class: 'hot' });
    ids.set(text, m.mem_id);
  }
  return { ma, storage, ids };
}

/** 按 mem_id 注入的惩罚项：gamma 与 alpha 相似度为 1，其余 0；调用留痕验证 sim 真被执行 */
function makePenalty(idsRef: { current: Map<string, string> }) {
  const calls: Array<[string, string]> = [];
  const sim = (a: string, b: string): number => {
    calls.push([a, b]);
    return a === idsRef.current.get('gamma config') && b === idsRef.current.get('alpha config') ? 1 : 0;
  };
  return { sim, calls };
}

describe('阶段D · MMR 实验层门控', () => {
  it('非 critical：即使 enabled=true 也不运行，diag.mmr_applied=false，顺序=RRF', async () => {
    const idsRef = { current: new Map<string, string>() };
    const penalty = makePenalty(idsRef);
    const { ma, storage, ids } = await make(
      { enabled: true, provider: fakeDenseProvider(), mmr: { enabled: true, sim: penalty.sim } },
      DOCS,
    );
    idsRef.current = ids;
    const r = await ma.recall({ query: 'alpha', project_id: 'P1', scene: 'default' });
    const hits = r.hits.map((h) => h.mem_id);
    expect(hits.indexOf(ids.get('gamma config')!)).toBeLessThan(hits.indexOf(ids.get('beta config')!));
    expect(penalty.calls).toHaveLength(0);
    const audits = await storage.queryAudit({ action: 'recall' });
    expect(audits[0]!.detail.hybrid).toMatchObject({ mmr_applied: false });
  });

  it('critical + enabled=true：diag.mmr_applied=true，sim 真被调用，MMR 顺序穿透 scoreMemory', async () => {
    const idsRef = { current: new Map<string, string>() };
    const penalty = makePenalty(idsRef);
    const { ma, storage, ids } = await make(
      { enabled: true, provider: fakeDenseProvider(), mmr: { enabled: true, sim: penalty.sim } },
      DOCS,
    );
    idsRef.current = ids;
    const r = await ma.recall({ query: 'alpha', project_id: 'P1', scene: 'critical' });
    const hits = r.hits.map((h) => h.mem_id);
    // RRF 榜序 alpha,gamma,beta；MMR 惩罚 gamma 后应变成 alpha,beta,gamma。
    expect(hits.indexOf(ids.get('beta config')!)).toBeLessThan(hits.indexOf(ids.get('gamma config')!));
    expect(penalty.calls.length).toBeGreaterThan(0);
    const audits = await storage.queryAudit({ action: 'recall' });
    expect(audits[0]!.detail.hybrid).toMatchObject({ mmr_applied: true, rrf: 60 });
  });

  it('critical 但未显式启用：逐字走 C 的单路 RRF，diag.mmr_applied=false', async () => {
    const idsRef = { current: new Map<string, string>() };
    const penalty = makePenalty(idsRef);
    const { ma, storage, ids } = await make(
      { enabled: true, provider: fakeDenseProvider(), mmr: { enabled: false, sim: penalty.sim } },
      DOCS,
    );
    idsRef.current = ids;
    const r = await ma.recall({ query: 'alpha', project_id: 'P1', scene: 'critical' });
    const hits = r.hits.map((h) => h.mem_id);
    expect(hits.indexOf(ids.get('gamma config')!)).toBeLessThan(hits.indexOf(ids.get('beta config')!));
    expect(penalty.calls).toHaveLength(0);
    const audits = await storage.queryAudit({ action: 'recall' });
    expect(audits[0]!.detail.hybrid).toMatchObject({ mmr_applied: false });
  });

  it('critical + enabled=true 但 sim 缺省：自动用 dense cosine，零额外 provider 调用，顺序仍穿透', async () => {
    const provider = fakeDenseProvider();
    let hybridCalls = 0;
    const counted: EmbeddingProvider = {
      ...provider,
      async embedHybrid(texts) { hybridCalls++; return provider.embedHybrid!(texts); },
    };
    const { ma, storage, ids } = await make(
      { enabled: true, provider: counted, mmr: { enabled: true } },
      DOCS,
    );
    const r = await ma.recall({ query: 'alpha', project_id: 'P1', scene: 'critical' });
    expect(r.hits.length).toBeGreaterThan(0);
    expect(hybridCalls).toBe(1); // query 与全部候选一次批量，MMR 不额外编码
    // dense cosine：gamma 与 alpha 相似度 0.9 > beta 的 0.5，gamma 被压到 beta 之后。
    expect(r.hits.map((h) => h.mem_id).indexOf(ids.get('beta config')!))
      .toBeLessThan(r.hits.map((h) => h.mem_id).indexOf(ids.get('gamma config')!));
    const audits = await storage.queryAudit({ action: 'recall' });
    expect(audits[0]!.detail.hybrid).toMatchObject({ mmr_applied: true });
  });

  it('hybrid 未启用：mmr 配置存在也不执行，审计无 hybrid 字段', async () => {
    const { ma, storage } = await make(
      { enabled: false, provider: fakeDenseProvider(), mmr: { enabled: true } },
      ['alpha config'],
    );
    await ma.recall({ query: 'alpha', project_id: 'P1', scene: 'critical' });
    const audits = await storage.queryAudit({ action: 'recall' });
    expect(audits[0]!.detail).not.toHaveProperty('hybrid');
  });
});
