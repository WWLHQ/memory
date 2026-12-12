// 批次91：L0→L1「规则门 + 模型门」串联口径（2026-12-12 用户拍板）
import { describe, it, expect, beforeEach } from 'vitest';
import { checkL0ToL1QualityWithModel, filteredAuditDetail } from '../qualityGate.ts';
import { clearModelGateCache } from '../modelGate.ts';
import type { LlmProvider, LlmCallResponse } from '../types.ts';

function judgeLlm(reply: string): LlmProvider & { calls: number; prompts: string[] } {
  const p = {
    calls: 0,
    prompts: [] as string[],
    listModels: () => [{ model: 'fake-judge', tier: 'free' as const, price: 0, quota: 0, used: 0 }],
    call: async (_m: string, prompt: string): Promise<LlmCallResponse> => {
      p.calls++;
      p.prompts.push(prompt);
      return { text: reply, tokens: 1 };
    },
  };
  return p as unknown as LlmProvider & { calls: number; prompts: string[] };
}

describe('checkL0ToL1QualityWithModel', () => {
  beforeEach(() => clearModelGateCache());

  it('规则门已拦截 → 不送模型（省钱），并如实标注没走到模型层', async () => {
    const llm = judgeLlm('{"meaningful":true,"confidence":0.9}');
    const r = await checkL0ToL1QualityWithModel('好的', { judge: { llm, model: 'fake-judge' } });
    expect(r.ok).toBe(false);
    // 「好的」会先被判 thin（脱敏后有效字不足）——具体码不重要，关键是**没走到模型层**
    expect(r.code).not.toBe('model_meaningless');
    expect(llm.calls).toBe(0);
    expect(r.model?.used).toBe(false);
    expect(r.model?.reason_zh).toContain('规则门已拦截');
  });

  it('mode=off → 只跑规则（旧行为，零调用）', async () => {
    const llm = judgeLlm('{"meaningful":false,"confidence":0.99}');
    const r = await checkL0ToL1QualityWithModel('部署脚本必须校验 Redis 连接，避免超时', {
      judge: { llm, model: 'fake-judge' }, config: { mode: 'off' },
    });
    expect(r.ok).toBe(true);
    expect(llm.calls).toBe(0);
    expect(r.model?.mode).toBe('off');
  });

  it('模型判无意义且置信度过门槛 → 按 model_meaningless 拦截', async () => {
    const llm = judgeLlm('{"meaningful":false,"reason_code":"status_report","confidence":0.91}');
    const r = await checkL0ToL1QualityWithModel('刚才那一轮已经跑完了，接口返回 200，接下来我会再看一下日志，稍后统一汇报', {
      judge: { llm, model: 'fake-judge' },
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('model_meaningless');
    expect(r.reason).toContain('模型判定无实际意义');
    expect(r.model?.confidence).toBeCloseTo(0.91);
    expect(llm.calls).toBe(1);
  });

  it('置信度不足门槛 → 放行（宁可放过不可错杀）', async () => {
    const llm = judgeLlm('{"meaningful":false,"reason_code":"low_signal","confidence":0.4}');
    const r = await checkL0ToL1QualityWithModel('把接口超时从 60s 调到 120s，避免批量导出失败', {
      judge: { llm, model: 'fake-judge' },
    });
    expect(r.ok).toBe(true);
    expect(r.model?.would_block).toBe(false);
  });

  it('mode=observe → 判了但不拦，只留 would_block 痕迹', async () => {
    const llm = judgeLlm('{"meaningful":false,"reason_code":"narration","confidence":0.95}');
    const r = await checkL0ToL1QualityWithModel('刚才那一轮已经跑完了，接口返回 200，接下来我会再看一下日志，稍后统一汇报', {
      judge: { llm, model: 'fake-judge' }, config: { mode: 'observe' },
    });
    expect(r.ok).toBe(true);
    expect(r.model?.would_block).toBe(true);
    expect(r.model?.verdict).toBe('drop');
  });

  it('模型不可用 → fail-open 放行 + degraded_reason（不静默、不装作判过）', async () => {
    const llm = { listModels: () => [], call: async () => { throw new Error('network down'); } } as unknown as LlmProvider;
    const r = await checkL0ToL1QualityWithModel('部署脚本必须校验 TLS 证书，避免中间人攻击', {
      judge: { llm, model: 'fake-judge' },
    });
    expect(r.ok).toBe(true);
    expect(r.model?.used).toBe(false);
    expect(r.model?.degraded_reason).toContain('network down');
  });

  it('送判的是脱敏产物而不是原文（密钥不进模型调用）', async () => {
    const llm = judgeLlm('{"meaningful":true,"confidence":0.8}');
    const r = await checkL0ToL1QualityWithModel('接口地址 http://10.0.0.8:8080/api 的 token=sk-abcdefghijklmnopqrst 一直 502', {
      judge: { llm, model: 'fake-judge' },
    });
    expect(r.ok).toBe(true);
    expect(llm.prompts[0]).not.toContain('sk-abcdefghijklmnopqrst');
    expect(llm.prompts[0]).toContain('[服务地址]');
    expect(llm.prompts[0]).toContain('[API_KEY]');
  });

  it('审计 detail 带 model_gate（含未判时的 used=false），可对账是哪一版门放/拦的', async () => {
    const llm = judgeLlm('{"meaningful":false,"reason_code":"low_signal","confidence":0.88,"sensitive":{"found":true,"kinds":["customer"]}}');
    const r = await checkL0ToL1QualityWithModel('这个客户那边说要再等等，接口一直返回 200 没问题，后面有变化我再同步给大家', { judge: { llm, model: 'fake-judge' } });
    const d = filteredAuditDetail('这个客户那边说要再等等，接口一直返回 200 没问题，后面有变化我再同步给大家', r) as { model_gate?: Record<string, unknown> };
    expect(d.model_gate?.used).toBe(true);
    expect(d.model_gate?.verdict).toBe('drop');
    expect(d.model_gate?.sensitive_kinds).toEqual(['customer']);
    expect(typeof d.model_gate?.model).toBe('string');
  });
});
