import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { parseReflectInput } from '../reflectContract.ts';
import { reflectMemory, auditReflectParseFailure, fitPromptBudget, type ReflectionServiceOptions } from '../reflectionService.ts';
import { DEFAULT_REFLECT_FLAGS } from '../reflectionFlags.ts';
import type { ReflectionModelOutput } from '../reflectTypes.ts';
import type { Hit, Memory, RecallResult } from '../types.ts';
import { FakeReflectionProvider, reflectMemoryRow, reflectionBundle } from './reflectionFixtures.ts';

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

describe('S0-1 参数错误落审计', () => {
  it('非法预算档 / 越界 max_tokens → 抛 INVALID_ARGUMENT 且审计留痕', async () => {
    const { storage, service } = await setup();
    await expect(reflectMemory(
      { query: '项目如何存储？', project_id: 'P1', budget: 'enormous', max_tokens: 1200, write_policy: 'read_only' } as unknown as Parameters<typeof reflectMemory>[0],
      service,
    )).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    const audit = (await storage.queryAudit({ action: 'reflect' }))[0];
    expect(audit.detail).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT', phase: 'parse' });
    expect(String(audit.detail.error)).toContain('budget');

    await expect(reflectMemory(
      { query: '项目如何存储？', project_id: 'P1', budget: 'low', max_tokens: 'abc', write_policy: 'read_only' } as unknown as Parameters<typeof reflectMemory>[0],
      service,
    )).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect((await storage.queryAudit({ action: 'reflect' })).length).toBe(2);
  });

  it('缺 project_id → 抛 FORBIDDEN 但同样留审计（不静默拒绝）', async () => {
    const { storage, service } = await setup();
    await expect(reflectMemory(
      { query: '项目如何存储？', project_id: '', budget: 'medium', max_tokens: 1200, write_policy: 'read_only' } as unknown as Parameters<typeof reflectMemory>[0],
      service,
    )).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const audit = (await storage.queryAudit({ action: 'reflect' }))[0];
    expect(audit.detail).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT', phase: 'parse' });
  });
});

describe('R1/R2 只读 Reflect 服务', () => {
  it('正常综合：引用只能指向白名单证据，审计与用量可回查', async () => {
    const { storage, run } = await setup();
    const result = await run();
    expect(result.answer).toBe(validOutput.answer);
    expect(result.based_on[0]).toMatchObject({ ref: 'E1', mem_id: 'm1', version: 1 });
    expect(result.usage.tokens.total).toMatchObject({ value: 150, quality: 'provider_reported' });
    expect(result.usage.cost.amount_cny).toMatchObject({ value: 0.0003, quality: 'derived' });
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

  it('网关 usable 但路由台账为空（云端未配代理计价）→ 不由 Reflect 判死，走网关自动选路', async () => {
    // 2026-12-08：LlmGateway 的 listModels() 是路由台账，云端引擎未配单价/配额时不入表，
    // 网关仍然 usable。旧判据把这种情况当成「没有真实模型」，反思与派生知识因此长期为 0。
    const calls: string[] = [];
    const provider = {
      listModels: () => [],
      usable: () => true,
      async call(model: string) { calls.push(model); return { text: JSON.stringify(validOutput), tokens: 12 }; },
    };
    const { storage, run } = await setup({ provider: () => provider });
    const result = await run();
    expect(result.answer).toBe(validOutput.answer);
    expect(calls).toEqual(['gateway:auto']);
    expect((await storage.queryAudit({ action: 'reflect' }))[0].detail.ok).toBe(true);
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
    const detail = (await storage.queryAudit({ action: 'reflect' }))[0].detail as Record<string, unknown>;
    expect(detail.code).toBe('TIMEOUT');
    // 2026-12-13：超时也必须落原因与耗时，页面才不用显示「失败原因未记录」
    expect(String(detail.error)).toContain('模型调用超过');
    expect(String(detail.error)).toContain('已调用 0 次');
    expect(typeof detail.latency_ms).toBe('number');
  });

  // 批次108（用户口径 2026-12-13）：60s 是「每引擎一次」的时限，超时换引擎由网关逐台轮换；
  // 内核这一层必须把 timeoutSec 下发，且外层守卫不能和每引擎时限同值（否则会在换引擎前被掐死）。
  it('每引擎 60s 下发给网关；外层守卫按引擎数放宽（不掐死换引擎）', async () => {
    const ctxs: Array<{ timeoutSec?: number }> = [];
    const provider = {
      isStub: false,
      listModels: () => [{ model: 'reflect-test', price: 0, tier: 'free' as const, quota: Number.POSITIVE_INFINITY, used: 0 }],
      call: async (_m: string, _p: string, ctx: { timeoutSec?: number }) => {
        ctxs.push(ctx);
        return { text: JSON.stringify(validOutput), tokens: 0, engine: 'deepseek', engine_name: 'DeepSeek' };
      },
    };
    const { run } = await setup({ provider: () => provider });
    await run();
    expect(ctxs[0].timeoutSec).toBe(60);
  });

  it('CITATION_INVALID 熔断产出该输出的引擎，审计记 model_blocked 与真实引擎', async () => {
    const blocked: Array<{ id: string; reason: string }> = [];
    const provider = {
      isStub: false,
      listModels: () => [{ model: 'reflect-test', price: 0, tier: 'free' as const, quota: Number.POSITIVE_INFINITY, used: 0 }],
      call: async () => ({ text: '这不是 JSON', tokens: 0, engine: 'deepseek', engine_name: 'DeepSeek' }),
      block: (id: string, reason: string) => { blocked.push({ id, reason }); return true; },
    };
    const { storage, run } = await setup({ provider: () => provider });
    await expect(run()).rejects.toMatchObject({ code: 'CITATION_INVALID' });
    // 同一个引擎被两次判废也只熔断一次（按引擎去重）
    expect(blocked.map((b) => b.id)).toEqual(['deepseek']);
    expect(blocked[0].reason).toContain('CITATION_INVALID');
    const detail = (await storage.queryAudit({ action: 'reflect' }))[0].detail as Record<string, unknown>;
    expect(detail).toMatchObject({
      code: 'CITATION_INVALID', engine: 'deepseek', engine_name: 'DeepSeek', model_blocked: ['DeepSeek(deepseek)'],
    });
    expect(String(detail.error)).toContain('已熔断');
  });

  it('Provider 不支持熔断时只记「未能熔断」，不假装已禁用', async () => {
    const provider = {
      isStub: false,
      listModels: () => [{ model: 'reflect-test', price: 0, tier: 'free' as const, quota: Number.POSITIVE_INFINITY, used: 0 }],
      call: async () => ({ text: '这不是 JSON', tokens: 0, engine: 'kimi', engine_name: 'Kimi' }),
    };
    const { storage, run } = await setup({ provider: () => provider });
    await expect(run()).rejects.toMatchObject({ code: 'CITATION_INVALID' });
    const detail = (await storage.queryAudit({ action: 'reflect' }))[0].detail as Record<string, unknown>;
    expect(detail.model_blocked).toBeUndefined();
    expect(detail.model_block_skipped).toEqual(['Kimi(kimi)']);
    expect(String(detail.error)).not.toContain('已熔断');
  });

  // 2026-12-31：旧实现两次重试都走同一排队顺序、按 lastLatencyMs 仍选中同一台最快引擎，等于同一模型再答一次。
  it('输出未通过校验的重试换引擎：第二次调用把被判废的引擎放进 exclude_engines', async () => {
    const seen: Array<{ exclude_engines?: string[] }> = [];
    const provider = {
      isStub: false,
      listModels: () => [{ model: 'reflect-test', price: 0, tier: 'free' as const, quota: Number.POSITIVE_INFINITY, used: 0 }],
      call: async (_m: string, _p: string, ctx: { exclude_engines?: string[] }) => {
        seen.push(ctx);
        return seen.length === 1
          ? { text: '不是 JSON', tokens: 0, engine: 'ollama', engine_name: 'Ollama' }
          : { text: JSON.stringify(validOutput), tokens: 0, engine: 'kimi', engine_name: 'Kimi' };
      },
    };
    const { run } = await setup({ provider: () => provider });
    await run(); // 第二次由另一台引擎答对，整体成功
    expect(seen).toHaveLength(2);
    expect(seen[0].exclude_engines).toBeUndefined();
    expect(seen[1].exclude_engines).toEqual(['ollama']);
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

  it('S6 验收 12.2：上游只报 prompt/completion（未报 total）→ 总 token 与费用标 estimated，不冒充实测', async () => {
    const { run } = await setup({
      provider: () => new FakeReflectionProvider([() => Promise.resolve({
        text: JSON.stringify(validOutput), tokens: 0,
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      })]),
      pricingCnyPerMTok: () => 2,
    });
    const result = await run();
    expect(result.usage.tokens.total).toMatchObject({ value: 150, quality: 'estimated' });
    expect(result.usage.cost.amount_cny).toMatchObject({ value: 0.0003, quality: 'estimated' });
  });

  it('S0-1/S0-2：审计带身份与会话，max_tokens 真正下传', async () => {
    const provider = new FakeReflectionProvider([JSON.stringify(validOutput)]);
    const { storage, run } = await setup({
      provider: () => provider,
      identity: { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', session_id: 's1' },
      client: 'desktop',
    });
    const result = await run();
    expect(provider.calls[0].ctx).toMatchObject({ usage: 'reflect', max_tokens: 1200 });
    expect(result.usage).toMatchObject({ recall_rounds: 1, answer_truncated: false });
    expect((await storage.queryAudit({ action: 'reflect' }))[0]).toMatchObject({
      user_id: 'u1', team_id: 't1', enterprise_id: 'e1',
      detail: { client: 'desktop', session_id: 's1', requested_max_tokens: 1200, answer_truncated: false },
    });
  });

  it('S0-2：provider 报 length 时标记 answer_truncated，并计入 truncated', async () => {
    const { run } = await setup({
      provider: () => new FakeReflectionProvider([() => Promise.resolve({
        text: JSON.stringify(validOutput), tokens: 1200, finish_reason: 'length',
        usage: { prompt_tokens: 100, completion_tokens: 1200, total_tokens: 1300 },
      })]),
    });
    const result = await run();
    expect(result.usage).toMatchObject({ answer_truncated: true, truncated: true });
  });

  it('S0-3：search_plan 触发第二轮检索，证据随轮次增长', async () => {
    const m1 = reflectMemoryRow();
    const m2 = reflectMemoryRow({ mem_id: 'm2', content: '部署位置在本地机房。' });
    let recalls = 0;
    const recall = async () => {
      recalls += 1;
      const rows = recalls === 1 ? [m1] : [m2];
      return {
        hits: rows.map(hit), payload_tokens: 10, pipeline_llm_tokens: 0,
        budget: { soft: 1500, warn: 2000, hard: 3000, status: 'ok' as const },
        mode: 'auto' as const, hit_keywords: [], secondary_mode_hint: null, dispatch: null,
        request_id: `recall-${recalls}`, scanned_memories: 2,
        background: { items: [], tokens: 0, candidates: 0 },
        savings: { corpus_tokens: 10, payload_tokens: 10, background_tokens: 0, injected_tokens: 10, budget_trimmed_tokens: 0, saved_tokens: 0 },
      } satisfies RecallResult;
    };
    const provider = new FakeReflectionProvider([
      JSON.stringify({ ...validOutput, search_plan: ['部署位置'] }),
      JSON.stringify(validOutput),
    ]);
    const { storage, service } = await setup({ recall, provider: () => provider }, [m1, m2]);
    const result = await reflectMemory(parseReflectInput({
      query: '项目如何存储？', project_id: 'P1', include_based_on: true,
    }), service);
    expect(recalls).toBe(2);
    expect(provider.prompts).toHaveLength(2);
    expect(provider.prompts[1]).toContain('部署位置在本地机房');
    expect(result.usage.rounds).toHaveLength(2);
    expect(result.usage.rounds[1]).toMatchObject({ round: 2, new_evidence: 1 });
    expect(result.based_on).toHaveLength(2);
    expect(result.usage.recall_rounds).toBe(2);
    expect((await storage.queryAudit({ action: 'reflect' }))[0].detail.rounds).toHaveLength(2);
  });

  it('S0-5：开关关闭明确拒绝并审计；roundsMax 可把高档压回单轮', async () => {
    const disabled = await setup({ flags: { ...DEFAULT_REFLECT_FLAGS, enabled: false } });
    await expect(disabled.run()).rejects.toMatchObject({ code: 'REFLECT_DISABLED' });
    expect((await disabled.storage.queryAudit({ action: 'reflect' }))[0].detail.code).toBe('REFLECT_DISABLED');

    let recalls = 0;
    const single = await setup({
      recall: async () => {
        recalls += 1;
        return {
          hits: [hit(reflectMemoryRow())], payload_tokens: 1, pipeline_llm_tokens: 0,
          budget: { soft: 1500, warn: 2000, hard: 3000, status: 'ok' as const },
          mode: 'auto' as const, hit_keywords: [], secondary_mode_hint: null, dispatch: null,
          request_id: 'r1', scanned_memories: 1, background: { items: [], tokens: 0, candidates: 0 },
          savings: { corpus_tokens: 1, payload_tokens: 1, background_tokens: 0, injected_tokens: 1, budget_trimmed_tokens: 0, saved_tokens: 0 },
        } satisfies RecallResult;
      },
      provider: () => new FakeReflectionProvider([
        JSON.stringify({ ...validOutput, search_plan: ['补充'] }),
        JSON.stringify(validOutput),
      ]),
      flags: { ...DEFAULT_REFLECT_FLAGS, roundsMax: 1 },
    });
    await reflectMemory(parseReflectInput({ query: 'q', project_id: 'P1', budget: 'high' }), single.service);
    expect(recalls).toBe(1);
  });

  it('S0-1：参数解析失败也落审计', async () => {
    const { storage, service } = await setup();
    const auditId = await auditReflectParseFailure(service, 'P1', 'q', 'bad input');
    const audit = (await storage.queryAudit({ action: 'reflect' }))[0];
    expect(audit).toMatchObject({ request_id: auditId, detail: { ok: false, code: 'INVALID_ARGUMENT', phase: 'parse' } });
  });

  it('拒绝尚未开放的写回策略', async () => {
    const { service } = await setup();
    await expect(reflectMemory(parseReflectInput({ query: 'q', project_id: 'P1', write_policy: 'persist_observation', approval_id: 'a' }), service))
      .rejects.toMatchObject({ code: 'WRITE_NOT_SUPPORTED' });
  });

  // 写回门槛要求 ≥2 条独立证据（不同 mem_id），因此自动落库用例用两条记忆 + 双源结论
  const twoSourceOutput: ReflectionModelOutput = {
    answer: '项目使用本地优先存储，且密钥不离开本机。',
    conclusions: [{
      text: '本地优先存储且密钥不出本机',
      support: { kind: 'multi_source', method: 'evidence_coverage_v1', evidence_count: 2, contradiction_count: 0, calibrated_probability: null },
      evidence_refs: ['E1', 'E2'],
    }],
    uncertainties: [], conflicts: [],
  };
  const twoSourceSetup = (options: Partial<ReflectionServiceOptions> = {}) => setup({
    provider: () => new FakeReflectionProvider([JSON.stringify(twoSourceOutput)]), ...options,
  }, [
    reflectMemoryRow({ mem_id: 'm1', content: '项目使用本地优先存储。' }),
    reflectMemoryRow({ mem_id: 'm2', content: '密钥不离开本机。' }),
  ]);

  it('2026-12-08 自动落库：persist_observation 无审批也直接写派生知识，结果标 persisted', async () => {
    const { storage, service } = await twoSourceSetup();
    const result = await reflectMemory(parseReflectInput({
      query: '项目如何存储？', project_id: 'P1', write_policy: 'persist_observation',
    }), service);
    expect(result.writeback.status).toBe('persisted');
    expect(result.writeback.reflection_ids).toHaveLength(1);
    const rows = await storage.reflections.listReflections({ project_id: 'P1' });
    expect(rows).toHaveLength(1);
    expect(rows[0].source_run_id).toBe('reflect-1');
    // 免审批不等于免审计：成功审计存在且带写回状态
    const audit = (await storage.queryAudit({ action: 'reflect' })).find((r) => r.detail?.ok === true);
    expect(audit).toBeTruthy();
  });

  it('关掉 autoPersist → 回到「必须审批」，零写入', async () => {
    const { storage, service } = await twoSourceSetup({ flags: { ...DEFAULT_REFLECT_FLAGS, autoPersist: false } });
    await expect(reflectMemory(parseReflectInput({
      query: '项目如何存储？', project_id: 'P1', write_policy: 'persist_observation',
    }), service)).rejects.toMatchObject({ code: 'WRITE_NOT_SUPPORTED' });
    expect(await storage.reflections.listReflections({ project_id: 'P1' })).toHaveLength(0);
  });

  it('自动落库失败不阻断反思：结果仍 ok，审计记 WRITEBACK_SAVE_FAILED', async () => {
    const { storage, service } = await twoSourceSetup();
    (storage.reflections as unknown as { saveReflection: () => Promise<void> }).saveReflection = async () => {
      throw new Error('disk full');
    };
    const result = await reflectMemory(parseReflectInput({
      query: '项目如何存储？', project_id: 'P1', write_policy: 'persist_observation',
    }), service);
    expect(result.ok).toBe(true);
    expect(result.writeback.status).toBe('not_requested');
    const failed = (await storage.queryAudit({ action: 'reflect' }))
      .find((r) => r.detail?.code === 'WRITEBACK_SAVE_FAILED');
    expect(failed).toBeTruthy();
  });

  it('S1-A：成功运行落 reflect_runs，审计当场标注可回放，可按 request_id 读回', async () => {
    const { storage, run } = await setup({
      identity: { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', session_id: 's1' },
      client: 'workbuddy/1.4.2',
    });
    const result = await run();
    expect(result.run_persisted).toBe(true);

    const stored = await storage.getReflectRun(result.request_id);
    expect(stored).toMatchObject({
      request_id: result.request_id,
      audit_id: result.audit_id,
      project_id: 'P1',
      user_id: 'u1', team_id: 't1', enterprise_id: 'e1', session_id: 's1',
      client: 'workbuddy/1.4.2',
      answer: validOutput.answer,
      status: 'ok',
      error_code: null,
      budget_level: 'medium',
      model: { model: 'reflect-test', tier: 'free' },
    });
    // 证据与用量必须原样回放，不能只存一个「成功」摘要
    expect(stored!.based_on).toHaveLength(1);
    expect(stored!.based_on[0]).toMatchObject({ ref: 'E1', mem_id: 'm1', content_hash: expect.any(String) });
    expect(stored!.usage.tokens.total).toMatchObject({ value: 150, quality: 'provider_reported' });
    expect(stored!.usage.rounds).toHaveLength(1);

    const audit = (await storage.queryAudit({ action: 'reflect' }))[0];
    expect(audit.detail).toMatchObject({ ok: true, run_persisted: true });
    expect(audit.detail).not.toHaveProperty('run_persist_skip');
    expect((await storage.listReflectRuns({ project_id: 'P1' })).map((r) => r.request_id)).toEqual([result.request_id]);
  });

  it('S1-A：开关关闭只写审计不落记录，并如实写 run_persist_skip=disabled', async () => {
    const { storage, run } = await setup({ flags: { ...DEFAULT_REFLECT_FLAGS, persistRuns: false } });
    const result = await run();
    expect(result.run_persisted).toBe(false);
    expect(await storage.getReflectRun(result.request_id)).toBeNull();
    expect(await storage.listReflectRuns({})).toHaveLength(0);
    expect((await storage.queryAudit({ action: 'reflect' }))[0].detail).toMatchObject({
      ok: true, run_persisted: false, run_persist_skip: 'disabled',
    });
  });

  it('S1-A：落盘失败不拖挂结论，审计标注 persist_failed', async () => {
    const { storage, service } = await setup();
    storage.saveReflectRun = async () => { throw new Error('disk full'); };
    const result = await reflectMemory(parseReflectInput({ query: '项目如何存储？', project_id: 'P1' }), service);
    expect(result.ok).toBe(true);
    expect(result.answer).toBe(validOutput.answer);
    expect(result.run_persisted).toBe(false);
    expect((await storage.queryAudit({ action: 'reflect' }))[0].detail).toMatchObject({
      ok: true, run_persisted: false, run_persist_skip: 'persist_failed',
    });
  });
});

describe('S1-B 读路径 stale 校验接入 Reflect（开关 + 审计留痕）', () => {
  const NEW_CONTENT = '项目改为云端优先，密钥交给托管服务。';

  it('默认开启：证据与当前源记忆不一致 → 本次 Reflect 前标 stale_pending，并在审计留痕', async () => {
    const { storage, run } = await setup({}, [reflectMemoryRow({ content: NEW_CONTENT })]);
    // fixture 的证据哈希指向旧正文，而库里 m1 已经换成新正文 → 这条派生知识必须失效
    await storage.reflections.saveReflection(reflectionBundle());

    const result = await run();
    expect(result.ok).toBe(true);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('stale_pending');
    const audit = await storage.queryAudit({ action: 'reflect' });
    expect(audit[0].detail).toMatchObject({ ok: true, derived_checked: 1, derived_stale_marked: ['rfl-1'] });
  });

  it('关闭 stale_sweep：不校验、不标、不写这几个字段（反向用例）', async () => {
    const { storage, run } = await setup(
      { flags: { ...DEFAULT_REFLECT_FLAGS, staleSweep: false } },
      [reflectMemoryRow({ content: NEW_CONTENT })],
    );
    await storage.reflections.saveReflection(reflectionBundle());

    await run();
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('active');
    const detail = (await storage.queryAudit({ action: 'reflect' }))[0].detail;
    expect(detail).not.toHaveProperty('derived_checked');
    expect(detail).not.toHaveProperty('derived_stale_marked');
  });

  it('没有派生记录时零噪音：审计不出现 derived_* 字段', async () => {
    const { storage, run } = await setup();
    await run();
    const detail = (await storage.queryAudit({ action: 'reflect' }))[0].detail;
    expect(detail).not.toHaveProperty('derived_checked');
  });

  it('校验先于取证据：即使本次跑成 NO_EVIDENCE，失效标记也照样落库并进审计', async () => {
    const { storage, run } = await setup({}, []);
    await storage.reflections.saveReflection(reflectionBundle());

    await expect(run()).rejects.toMatchObject({ code: 'NO_EVIDENCE' });
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('stale_pending');
    expect((await storage.queryAudit({ action: 'reflect' }))[0].detail)
      .toMatchObject({ code: 'NO_EVIDENCE', derived_checked: 1, derived_stale_marked: ['rfl-1'] });
  });

  it('S1-B3 源恢复 → 本次 Reflect 前自动复活，并在审计留下 derived_revived', async () => {
    const { storage, run } = await setup();
    await storage.reflections.saveReflection(reflectionBundle());
    // 上轮被标 stale_pending（源当时不一致），现在证据已重新一致
    expect(await storage.reflections.setReflectionStatus('rfl-1', 'stale_pending', { now: 900, from: 'active' })).toBe(true);

    const result = await run();
    expect(result.ok).toBe(true);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('active');

    const audits = await storage.queryAudit({ action: 'reflect' });
    const revived = audits.find((a) => Array.isArray(a.detail.derived_revived));
    expect(revived?.detail).toMatchObject({ derived_checked: 1, derived_revived: ['rfl-1'] });
  });
});

describe('S1-B2 派生证据注入（开关 · 引用纪律 · 审计留痕）', () => {
  const on = { ...DEFAULT_REFLECT_FLAGS, derivedInReflect: true };
  const withDerived = (content = '本项目本地优先，密钥不离开本机。') => reflectionBundle({ reflection: { content } });

  it('默认关闭：不注入、prompt 无 DERIVED、结果无 derived_used（行为与注入前一致）', async () => {
    const provider = new FakeReflectionProvider([JSON.stringify(validOutput)]);
    const { storage, run } = await setup({ provider: () => provider });
    await storage.reflections.saveReflection(withDerived());

    const result = await run();
    expect(result.derived_used).toBeUndefined();
    expect(provider.prompts[0]).not.toContain('DERIVED');
    const detail = (await storage.queryAudit({ action: 'reflect' }))[0].detail;
    expect(detail).not.toHaveProperty('derived_injected');
    expect(detail).not.toHaveProperty('derived_skipped');
  });

  it('开关打开：DERIVED 段与 FACT 分开，结果与审计同一份注入清单，运行记录标 prompt v2', async () => {
    const provider = new FakeReflectionProvider([JSON.stringify(validOutput)]);
    const { storage, run } = await setup({ provider: () => provider, flags: on });
    await storage.reflections.saveReflection(withDerived());

    const result = await run();
    expect(provider.prompts[0]).toContain('DERIVED');
    expect(provider.prompts[0]).toContain('source_reflection_id');
    expect(provider.prompts[0]).toContain('必须至少包含 1 条 EVIDENCE 里的 E*');
    expect(result.derived_used).toEqual([
      { ref: 'M1', reflection_id: 'rfl-1', version: 1, kind: 'observation', verified_at: 1_000 },
    ]);
    // 只引 E1 是允许的：注入不等于必须引用
    const detail = (await storage.queryAudit({ action: 'reflect' }))[0].detail;
    expect(detail).toMatchObject({
      derived_injected: 1,
      derived_objects: [{ ref: 'M1', reflection_id: 'rfl-1', version: 1, kind: 'observation' }],
    });
    expect(detail).not.toHaveProperty('derived_cited');
    expect((await storage.getReflectRun(result.request_id))!.prompt_version).toBe('reflect.prompt.v2');
    // S1-B2.1：运行记录里的注入清单与返回的 derived_used 必须同一份（不再靠 prompt_version 猜）
    expect((await storage.getReflectRun(result.request_id))!.derived_used).toEqual(result.derived_used);
  });

  it('include_derived=false：即使开关打开也不注入（调用方可显式关掉观点层）', async () => {
    const provider = new FakeReflectionProvider([JSON.stringify(validOutput)]);
    const { storage, service } = await setup({ provider: () => provider, flags: on });
    await storage.reflections.saveReflection(withDerived());

    const result = await reflectMemory(
      parseReflectInput({ query: '项目如何存储？', project_id: 'P1', include_derived: false }),
      service,
    );
    expect(result.derived_used).toBeUndefined();
    expect(provider.prompts[0]).not.toContain('DERIVED');
  });

  it('服务端总闸 include_derived=false：调用方没关，也不注入（参数页一处关死观点层）', async () => {
    const provider = new FakeReflectionProvider([JSON.stringify(validOutput)]);
    const { storage, run } = await setup({ provider: () => provider, flags: { ...on, includeDerived: false } });
    await storage.reflections.saveReflection(withDerived());

    const result = await run(); // run() 走默认输入（include_derived 缺省 true）
    expect(result.derived_used).toBeUndefined();
    expect(provider.prompts[0]).not.toContain('DERIVED');
    expect((await storage.queryAudit({ action: 'reflect' }))[0].detail).not.toHaveProperty('derived_injected');
  });

  it('结论只引 M1 不引 E* → CITATION_INVALID（观点不能自证，重试一次仍拒）', async () => {
    const bad = {
      ...validOutput,
      conclusions: [{ ...validOutput.conclusions[0], evidence_refs: ['M1'] }],
    };
    const provider = new FakeReflectionProvider([JSON.stringify(bad)]);
    const { storage, run } = await setup({ provider: () => provider, flags: on });
    await storage.reflections.saveReflection(withDerived());

    await expect(run()).rejects.toMatchObject({ code: 'CITATION_INVALID' });
    expect(provider.prompts).toHaveLength(2);
  });

  it('结论引 E1 + M1 → 通过；审计把「真被引用的 M1」与「注入了几条」分开记', async () => {
    const output = {
      ...validOutput,
      conclusions: [{
        text: '本地优先，且历来如此',
        support: { kind: 'multi_source' as const, method: 'evidence_coverage_v1' as const, evidence_count: 2, contradiction_count: 0, calibrated_probability: null },
        evidence_refs: ['E1', 'M1'],
      }],
    };
    const provider = new FakeReflectionProvider([JSON.stringify(output)]);
    const { storage, run } = await setup({ provider: () => provider, flags: on });
    await storage.reflections.saveReflection(withDerived());

    const result = await run();
    expect(result.conclusions[0].evidence_refs).toEqual(['E1', 'M1']);
    const detail = (await storage.queryAudit({ action: 'reflect' }))[0].detail;
    expect(detail).toMatchObject({ derived_injected: 1, derived_cited: ['M1'] });
  });

  it('stale_sweep 关闭时源已变 → 不注入并如实记 derived_skipped=stale（不静默降级）', async () => {
    const provider = new FakeReflectionProvider([JSON.stringify(validOutput)]);
    const { storage, run } = await setup(
      { provider: () => provider, flags: { ...on, staleSweep: false } },
      [reflectMemoryRow({ content: '改成云端优先，密钥交给托管服务。' })],
    );
    await storage.reflections.saveReflection(withDerived());

    const result = await run();
    expect(result.derived_used).toEqual([]);
    const detail = (await storage.queryAudit({ action: 'reflect' }))[0].detail;
    expect(detail.derived_skipped).toEqual([{ reason: 'stale', count: 1 }]);
    expect(detail).not.toHaveProperty('derived_injected');
  });

  it('fitPromptBudget：超限先从末位丢派生条目，丢空仍超限才把超限交给调用方', () => {
    const build = (items: string[]) => items.map((i) => i.repeat(100)).join('') + '#'.repeat(20);
    const fitted = fitPromptBudget(['a', 'b', 'c'], build, 250);
    expect(fitted.items).toEqual(['a', 'b']);
    expect(fitted.dropped).toBe(1);
    expect(fitted.prompt.length).toBeLessThanOrEqual(250);

    const over = fitPromptBudget(['a', 'b'], (items) => items.join('') + '#'.repeat(30), 10);
    expect(over.items).toEqual([]);
    expect(over.dropped).toBe(2);
    expect(over.prompt.length).toBe(30); // 仍超限 → 调用方判 BUDGET_EXCEEDED
  });
});

describe('2026-12-31 P0 输出容错 · support 服务端回填 · 重试带原因 · 审批后写回档（4B）', () => {
  it('P0：模型把 JSON 包进 ```json 围栏或加前后说明 → 剥离后仍严格解析通过', async () => {
    const fenced = `以下是结果：\n\`\`\`json\n${JSON.stringify(validOutput)}\n\`\`\`\n以上。`;
    const provider = new FakeReflectionProvider([fenced]);
    const { run } = await setup({ provider: () => provider });
    const result = await run();
    expect(result.answer).toBe(validOutput.answer);
    expect(result.conclusions[0].evidence_refs).toEqual(['E1']);
  });

  it('P0：support 的 method 与计数由服务端回填——模型报错计数不判废，伪造概率仍拒', async () => {
    const sloppy = {
      ...validOutput,
      conclusions: [{
        text: '密钥不离开本机',
        support: { kind: 'single_source', method: 'whatever', evidence_count: 99, contradiction_count: 7, calibrated_probability: null },
        evidence_refs: ['E1'],
      }],
    };
    const provider = new FakeReflectionProvider([JSON.stringify(sloppy)]);
    const { run } = await setup({ provider: () => provider });
    const result = await run();
    expect(result.conclusions[0].support).toEqual({
      kind: 'single_source', method: 'evidence_coverage_v1', evidence_count: 1, contradiction_count: 0, calibrated_probability: null,
    });

    const fakeProb = {
      ...sloppy,
      conclusions: [{ ...sloppy.conclusions[0], support: { ...sloppy.conclusions[0].support, calibrated_probability: 0.9 } }],
    };
    const p2 = new FakeReflectionProvider([JSON.stringify(fakeProb), JSON.stringify(fakeProb)]);
    const { run: run2 } = await setup({ provider: () => p2 });
    await expect(run2()).rejects.toMatchObject({ code: 'CITATION_INVALID' });
  });

  it('P0：重试提示带上轮具体失败原因（不再只说「未通过严格校验」）', async () => {
    const bad = { ...validOutput, conclusions: [{ ...validOutput.conclusions[0], evidence_refs: ['E9'] }] };
    const provider = new FakeReflectionProvider([JSON.stringify(bad), JSON.stringify(validOutput)]);
    const { run } = await setup({ provider: () => provider });
    const result = await run();
    expect(result.answer).toBe(validOutput.answer);
    expect(provider.prompts).toHaveLength(2);
    expect(provider.prompts[1]).toContain('evidence_refs 含白名单外引用');
  });

  it('4B：默认参数（writeback=off）下审批后写回档可用——suggest_observation 出候选、零写入', async () => {
    const twoSourceOutput = {
      answer: '项目使用本地优先存储，且密钥不离开本机。',
      conclusions: [{
        text: '本地优先存储且密钥不出本机',
        support: { kind: 'multi_source', method: 'evidence_coverage_v1', evidence_count: 2, contradiction_count: 0, calibrated_probability: null },
        evidence_refs: ['E1', 'E2'],
      }],
      uncertainties: [], conflicts: [],
    };
    const provider = new FakeReflectionProvider([JSON.stringify(twoSourceOutput)]);
    const { storage, service } = await setup({ provider: () => provider }, [
      reflectMemoryRow({ mem_id: 'm1', content: '项目使用本地优先存储。' }),
      reflectMemoryRow({ mem_id: 'm2', content: '密钥不离开本机。' }),
    ]);
    expect(DEFAULT_REFLECT_FLAGS.writeback).toBe('off');
    const result = await reflectMemory(parseReflectInput({
      query: '项目如何存储？', project_id: 'P1', write_policy: 'suggest_observation',
    }), service);
    expect(result.writeback.status).toBe('suggested');
    expect(result.writeback.proposal_ids).toHaveLength(1);
    expect(await storage.reflections.listReflections({ project_id: 'P1' })).toHaveLength(0);
  });
});
