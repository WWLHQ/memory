// S5（2026-12-08）：Reflect 侧增强 —— 回答风格（H20）、项目指令注入（H14）、完成通知（H15）。
import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { parseReflectInput } from '../reflectContract.ts';
import { reflectMemory, type ReflectionServiceOptions } from '../reflectionService.ts';
import { DEFAULT_REFLECT_FLAGS } from '../reflectionFlags.ts';
import { saveDirective } from '../reflectDirectives.ts';
import type { ReflectNotifyEvent } from '../reflectionNotify.ts';
import type { ReflectionModelOutput } from '../reflectTypes.ts';
import type { Hit, Memory, RecallResult } from '../types.ts';
import { FakeReflectionProvider, reflectMemoryRow } from './reflectionFixtures.ts';

const validOutput: ReflectionModelOutput = {
  answer: '项目采用本地优先存储。',
  conclusions: [{
    text: '密钥不离开本机',
    support: { kind: 'single_source', method: 'evidence_coverage_v1', evidence_count: 1, contradiction_count: 0, calibrated_probability: null },
    evidence_refs: ['E1'],
  }],
  uncertainties: [], conflicts: [],
};

function hit(memory: Memory): Hit {
  return {
    mem_id: memory.mem_id, content: memory.content, layer: memory.layer, decay_class: memory.decay_class,
    pinned: memory.pinned, locked: memory.locked, score: 0.9, evidence_ref: 'src:test', matched_terms: ['项目'],
  };
}

async function setup(options: Partial<ReflectionServiceOptions> = {}) {
  const storage = new InMemoryStorage();
  const rows = [reflectMemoryRow()];
  for (const memory of rows) await storage.putMemory(memory);
  const provider = new FakeReflectionProvider([JSON.stringify(validOutput)]);
  const recall = async () => ({
    hits: rows.map(hit), payload_tokens: 100, pipeline_llm_tokens: 0,
    budget: { soft: 1500, warn: 2000, hard: 3000, status: 'ok' as const },
    mode: 'auto' as const, hit_keywords: [], secondary_mode_hint: null, dispatch: null,
    request_id: 'recall-1', scanned_memories: rows.length,
    background: { items: [], tokens: 0, candidates: 0 },
    savings: { corpus_tokens: 100, payload_tokens: 100, background_tokens: 0, injected_tokens: 100, budget_trimmed_tokens: 0, saved_tokens: 0 },
  } satisfies RecallResult);
  let seq = 0;
  const service: ReflectionServiceOptions = {
    storage, recall, provider: () => provider, pricingCnyPerMTok: () => 2,
    now: () => 1_000 + seq++, newRequestId: () => 'reflect-s5', ...options,
  };
  return { storage, provider, service };
}

describe('S5-H20 回答风格', () => {
  it('只接受三档；非法值在参数层拒绝', () => {
    expect(parseReflectInput({ query: 'q', project_id: 'P1', answer_style: 'concise' }).answer_style).toBe('concise');
    expect(() => parseReflectInput({ query: 'q', project_id: 'P1', answer_style: 'poetic' })).toThrow(/answer_style/);
  });

  it('concise 只加文风行，不加事实；审计记 answer_style', async () => {
    const { storage, provider, service } = await setup();
    const out = await reflectMemory(parseReflectInput({
      query: '项目如何存储？', project_id: 'P1', answer_style: 'concise',
    }), service);
    expect(out.answer).toBe(validOutput.answer);
    expect(provider.prompts[0]).toContain('回答风格：尽量简短');
    expect(provider.prompts[0]).not.toContain('回答风格：给出分点');
    const audit = (await storage.queryAudit({ action: 'reflect' })).at(-1);
    expect(audit?.detail).toMatchObject({ answer_style: 'concise' });
  });

  it('缺省取参数页默认（detailed）；neutral 不落审计字段', async () => {
    const { storage, provider, service } = await setup({
      flags: { ...DEFAULT_REFLECT_FLAGS, answerStyle: 'detailed' },
    });
    await reflectMemory(parseReflectInput({ query: '项目如何存储？', project_id: 'P1' }), service);
    expect(provider.prompts[0]).toContain('回答风格：给出分点');
    expect((await storage.queryAudit({ action: 'reflect' })).at(-1)?.detail.answer_style).toBe('detailed');

    const neutral = await setup({ flags: { ...DEFAULT_REFLECT_FLAGS, answerStyle: 'neutral' } });
    await reflectMemory(parseReflectInput({ query: '项目如何存储？', project_id: 'P1' }), neutral.service);
    expect(neutral.provider.prompts[0]).not.toContain('回答风格：');
    expect((await neutral.storage.queryAudit({ action: 'reflect' })).at(-1)?.detail.answer_style).toBeUndefined();
  });
});

describe('S5-H14 项目指令注入', () => {
  it('指令进 DIRECTIVES 段并明确「不是证据」；审计记版本；开关关闭则不注入', async () => {
    const { storage, provider, service } = await setup();
    await saveDirective(storage, { project_id: 'P1', text: '回答先给结论，不要建议周末加班。', request_id: 'req_d1', updated_by: 'u1', now: 900 });

    await reflectMemory(parseReflectInput({ query: '项目如何存储？', project_id: 'P1' }), service);
    const prompt = provider.prompts[0];
    expect(prompt).toContain('DIRECTIVES');
    expect(prompt).toContain('回答先给结论，不要建议周末加班。');
    expect(prompt).toContain('不得写入 evidence_refs');
    expect((await storage.queryAudit({ action: 'reflect' })).at(-1)?.detail).toMatchObject({ directive_used: { version: 1 } });

    const off = await setup({ flags: { ...DEFAULT_REFLECT_FLAGS, directives: false } });
    await reflectMemory(parseReflectInput({ query: '项目如何存储？', project_id: 'P1' }), off.service);
    expect(off.provider.prompts[0]).not.toContain('DIRECTIVES');
    expect((await off.storage.queryAudit({ action: 'reflect' })).at(-1)?.detail.directive_used).toBeUndefined();
  });
});

describe('S5-H15 完成通知', () => {
  it('成功反思入队一条只含计数的元数据事件；失败只降级为审计', async () => {
    const events: ReflectNotifyEvent[] = [];
    const ok = await setup({ notify: (event) => { events.push(event); return true; } });
    await reflectMemory(parseReflectInput({ query: '项目如何存储？', project_id: 'P1' }), ok.service);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'reflect_completed', project_id: 'P1', conclusions: 1, conflicts: 0, evidence_used: 1,
      event_id: 'reflect_completed:reflect-s5',
    });
    expect(JSON.stringify(events[0])).not.toContain('密钥不离开本机');
    expect((await ok.storage.queryAudit({ action: 'reflect' })).at(-1)?.detail).toMatchObject({ notify: 'enqueued' });

    const bad = await setup({ notify: () => { throw new Error('outbox down'); } });
    const out = await reflectMemory(parseReflectInput({ query: '项目如何存储？', project_id: 'P1' }), bad.service);
    expect(out.answer).toBe(validOutput.answer);
    expect((await bad.storage.queryAudit({ action: 'reflect' })).at(-1)?.detail).toMatchObject({ ok: true, notify: 'failed' });
  });
});
