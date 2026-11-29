import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { parseReflectInput } from '../reflectContract.ts';
import { reflectMemory, type ReflectionServiceOptions } from '../reflectionService.ts';
import type { ReflectionModelOutput } from '../reflectTypes.ts';
import type { Hit, Memory, RecallResult } from '../types.ts';
import { FakeReflectionProvider, reflectMemoryRow } from './reflectionFixtures.ts';

const validOutput: ReflectionModelOutput = {
  answer: '项目采用本地优先存储。',
  conclusions: [{
    text: '密钥不离开本机', support: { kind: 'single_source', method: 'evidence_coverage_v1', evidence_count: 1, contradiction_count: 0, calibrated_probability: null }, evidence_refs: ['E1'],
  }],
  uncertainties: [], conflicts: [],
};

function hit(memory: Memory): Hit {
  return {
    mem_id: memory.mem_id, content: memory.content, layer: memory.layer, decay_class: memory.decay_class,
    pinned: memory.pinned, locked: memory.locked, score: 0.9, evidence_ref: 'src:test', matched_terms: ['项目'],
  };
}

async function setup(options: Partial<ReflectionServiceOptions> = {}, rows?: Memory[]) {
  const storage = new InMemoryStorage();
  const memories = rows ?? [reflectMemoryRow()];
  for (const memory of memories) await storage.putMemory(memory);
  const recall = async () => ({
    hits: memories.map(hit), payload_tokens: 100, pipeline_llm_tokens: 0,
    budget: { soft: 1500, warn: 2000, hard: 3000, status: 'ok' as const },
    mode: 'auto' as const, hit_keywords: [], secondary_mode_hint: null, dispatch: null,
    request_id: 'recall-1', scanned_memories: memories.length,
    background: { items: [], tokens: 0, candidates: 0 },
    savings: { corpus_tokens: 100, payload_tokens: 100, background_tokens: 0, injected_tokens: 100, budget_trimmed_tokens: 0, saved_tokens: 0 },
  } satisfies RecallResult);
  let seq = 0;
  const service: ReflectionServiceOptions = {
    storage, recall, provider: () => new FakeReflectionProvider([JSON.stringify(validOutput)]),
    pricingCnyPerMTok: () => 2, now: () => 1_000 + seq++, newRequestId: () => 'reflect-1', ...options,
  };
  return { storage, service, run: () => reflectMemory(parseReflectInput({ query: '项目如何存储？', project_id: 'P1' }), service) };
}

describe('R1/R2 只读 Reflect 服务', () => {
  it('正常综合：引用只能指向白名单证据，审计与用量可回查', async () => {
    const { storage, run } = await setup();
    const result = await run();
    expect(result.answer).toBe(validOutput.answer);
    expect(result.based_on[0]).toMatchObject({ ref: 'E1', mem_id: 'm1', version: 1 });
    expect(result.usage.tokens.total).toMatchObject({ value: 150, quality: 'provider_reported' });
    expect(result.usage.cost.amount_cny.value).toBeCloseTo(0.0003);
    expect(result.writeback.status).toBe('not_requested');
    const audit = await storage.queryAudit({ action: 'reflect' });
    expect(audit).toHaveLength(1);
    expect(audit[0].detail.ok).toBe(true);
  });

  it('无证据不调用模型，并写失败审计', async () => {
    const provider = new FakeReflectionProvider([JSON.stringify(validOutput)]);
    const { storage, run } = await setup({ provider: () => provider }, []);
    await expect(run()).rejects.toMatchObject({ code: 'NO_EVIDENCE' });
    expect(provider.prompts).toHaveLength(0);
    expect((await storage.queryAudit({ action: 'reflect' }))[0].detail.code).toBe('NO_EVIDENCE');
  });

  it('无真实模型返回 LLM_UNAVAILABLE，不伪造答案', async () => {
    const { run } = await setup({ provider: () => null });
    await expect(run()).rejects.toMatchObject({ code: 'LLM_UNAVAILABLE' });
  });

  it('模型列表读取失败返回 LLM_UNAVAILABLE 并写审计', async () => {
    const { storage, run } = await setup({ provider: () => ({
      listModels() { throw new Error('provider unavailable'); },
      async call() { throw new Error('不应调用'); },
    }) });
    await expect(run()).rejects.toMatchObject({ code: 'LLM_UNAVAILABLE' });
    expect((await storage.queryAudit({ action: 'reflect' }))[0]).toMatchObject({
      detail: { ok: false, code: 'LLM_UNAVAILABLE' },
    });
  });

  it('模型超时返回 TIMEOUT 并写审计', async () => {
    const { storage, run } = await setup({
      provider: () => new FakeReflectionProvider([() => new Promise(() => {})]), timeoutMs: 5,
    });
    await expect(run()).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect((await storage.queryAudit({ action: 'reflect' }))[0].detail.code).toBe('TIMEOUT');
  });

  it('敏感信息在进入 prompt 前脱敏', async () => {
    const provider = new FakeReflectionProvider([JSON.stringify(validOutput)]);
    const secret = 'sk-live-1234567890abcdef';
    const { run } = await setup({ provider: () => provider }, [reflectMemoryRow({ content: `api_key=${secret} 项目本地优先` })]);
    const result = await run();
    expect(result.based_on[0].excerpt).not.toContain(secret);
    expect(provider.prompts[0]).not.toContain(secret);
  });

  it('跨项目证据被剔除', async () => {
    const { run } = await setup({}, [reflectMemoryRow({ project_id: 'P_OTHER' })]);
    await expect(run()).rejects.toMatchObject({ code: 'NO_EVIDENCE' });
  });

  it('召回后内容或版本变化不会成为证据', async () => {
    const { run } = await setup({ recall: async () => ({
      hits: [hit(reflectMemoryRow({ content: '召回时的旧内容' }))], payload_tokens: 1, pipeline_llm_tokens: 0,
      budget: { soft: 1500, warn: 2000, hard: 3000, status: 'ok' }, mode: 'auto', hit_keywords: [],
      secondary_mode_hint: null, dispatch: null, request_id: 'r', scanned_memories: 1,
      background: { items: [], tokens: 0, candidates: 0 },
      savings: { corpus_tokens: 1, payload_tokens: 1, background_tokens: 0, injected_tokens: 1, budget_trimmed_tokens: 0, saved_tokens: 0 },
    }) });
    await expect(run()).rejects.toMatchObject({ code: 'NO_EVIDENCE' });
  });

  it('重复证据去重，伪造引用经一次重试后拒绝', async () => {
    const bad = { ...validOutput, conclusions: [{ ...validOutput.conclusions[0], evidence_refs: ['E99'] }] };
    const provider = new FakeReflectionProvider([JSON.stringify(bad), JSON.stringify(validOutput)]);
    const row = reflectMemoryRow();
    const { run } = await setup({ provider: () => provider }, [row, row]);
    const result = await run();
    expect(result.based_on).toHaveLength(1);
    expect(provider.prompts).toHaveLength(2);
  });

  it('持续伪造引用返回 CITATION_INVALID', async () => {
    const bad = { ...validOutput, conclusions: [{ ...validOutput.conclusions[0], evidence_refs: ['E99'] }] };
    const { run } = await setup({ provider: () => new FakeReflectionProvider([JSON.stringify(bad)]) });
    await expect(run()).rejects.toMatchObject({ code: 'CITATION_INVALID' });
  });

  it('冲突必须结构化保留，不能被静默吞掉', async () => {
    const output: ReflectionModelOutput = {
      ...validOutput,
      conclusions: [{ ...validOutput.conclusions[0], support: { ...validOutput.conclusions[0].support, contradiction_count: 1 } }],
      conflicts: [{ topic: '部署位置', positions: [{ text: '本地', evidence_refs: ['E1'] }, { text: '云端', evidence_refs: ['E1'] }], resolution: 'unresolved' }],
    };
    const { run } = await setup({ provider: () => new FakeReflectionProvider([JSON.stringify(output)]) });
    expect((await run()).conflicts).toHaveLength(1);
  });

  it('未提供 usage 或单价时保持 unavailable，不补 0', async () => {
    const { run } = await setup({
      provider: () => new FakeReflectionProvider([() => Promise.resolve({ text: JSON.stringify(validOutput), tokens: 0 })]),
      pricingCnyPerMTok: () => null,
    });
    const result = await run();
    expect(result.usage.tokens.total).toMatchObject({ value: null, quality: 'unavailable' });
    expect(result.usage.cost.amount_cny).toMatchObject({ value: null, quality: 'unavailable' });
  });

  it('拒绝尚未开放的写回策略', async () => {
    const { service } = await setup();
    await expect(reflectMemory(parseReflectInput({ query: 'q', project_id: 'P1', write_policy: 'persist_observation', approval_id: 'a' }), service))
      .rejects.toMatchObject({ code: 'WRITE_NOT_SUPPORTED' });
  });
});
