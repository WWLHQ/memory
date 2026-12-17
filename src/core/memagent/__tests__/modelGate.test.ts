// 批次91：质量门「模型判定层」单测（2026-12-12 用户拍板：规则门之后再加模型判断）
import { describe, it, expect, beforeEach } from 'vitest';
import {
  buildModelGatePrompt, parseModelGateVerdict, judgeWithModel, clearModelGateCache, modelGateCacheSize,
} from '../modelGate.ts';
import type { LlmProvider, LlmCallResponse } from '../types.ts';

function fakeLlm(reply: string | Error, opts: { stub?: boolean } = {}): LlmProvider & { calls: number } {
  const provider = {
    calls: 0,
    listModels: () => [{ model: 'fake-judge', tier: 'free' as const, price: 0, quota: 0, used: 0 }],
    isStub: opts.stub === true,
    call: async (): Promise<LlmCallResponse> => {
      provider.calls++;
      if (reply instanceof Error) throw reply;
      return { text: reply, tokens: 1 };
    },
  };
  return provider as unknown as LlmProvider & { calls: number };
}

describe('buildModelGatePrompt', () => {
  it('把待判内容放进数据分隔块，并给出严格 JSON 契约', () => {
    const p = buildModelGatePrompt('部署脚本必须校验 TLS 证书');
    expect(p).toContain('部署脚本必须校验 TLS 证书');
    expect(p).toContain('"meaningful"');
    expect(p).toContain('拿不准时必须 meaningful=true');
    expect(p.split('<<<').length).toBe(2);
  });

  it('超长文本按 maxChars 截断并标注原长（不静默截断）', () => {
    const p = buildModelGatePrompt('a'.repeat(100), 20);
    expect(p).toContain('…（已截断，原长 100 字）');
  });
});

describe('parseModelGateVerdict', () => {
  it('标准 JSON → drop + 置信度 + reason_code', () => {
    const r = parseModelGateVerdict('{"meaningful":false,"reason_code":"narration","confidence":0.92,"sensitive":{"found":false,"kinds":[]}}');
    expect(r.verdict).toBe('drop');
    expect(r.confidence).toBeCloseTo(0.92);
    expect(r.reason_code).toBe('narration');
  });

  it('带 ```json 围栏与前后噪声也能解析', () => {
    const r = parseModelGateVerdict('好的：\n```json\n{"meaningful":true,"confidence":0.8}\n```\n以上。');
    expect(r.verdict).toBe('keep');
    expect(r.confidence).toBeCloseTo(0.8);
  });

  it('半结构化键值文本退回解析（模型偶尔不吐 JSON）', () => {
    const r = parseModelGateVerdict('meaningful: false\nconfidence: 0.9');
    expect(r.verdict).toBe('drop');
    expect(r.confidence).toBeCloseTo(0.9);
  });

  it('完全无法解析 → unparsable（绝不能当成 drop）', () => {
    expect(parseModelGateVerdict('我觉得这条还行吧').verdict).toBe('unparsable');
    expect(parseModelGateVerdict('').verdict).toBe('unparsable');
  });

  it('敏感类目随判定返回（kinds 去空去超长）', () => {
    const r = parseModelGateVerdict(JSON.stringify({
      meaningful: true, confidence: 0.7,
      sensitive: { found: true, kinds: ['password', '', 'x'.repeat(40)] },
    }));
    expect(r.sensitive.found).toBe(true);
    expect(r.sensitive.kinds).toEqual(['password']);
  });
});

describe('judgeWithModel', () => {
  beforeEach(() => clearModelGateCache());

  it('未接入真实模型（stub）→ unavailable + 明确原因，绝不假装判过', async () => {
    const llm = fakeLlm('{"meaningful":false}', { stub: true });
    const v = await judgeWithModel('随便一段', { llm, model: 'fake-judge' });
    expect(v.verdict).toBe('unavailable');
    expect(v.degraded_reason).toContain('未接入真实模型');
    expect(llm.calls).toBe(0);
  });

  it('drop 判定 → 带中文原因（审计与界面共用）', async () => {
    const llm = fakeLlm('{"meaningful":false,"reason_code":"status_report","confidence":0.88}');
    const v = await judgeWithModel('正在处理中', { llm, model: 'fake-judge' });
    expect(v.verdict).toBe('drop');
    expect(v.reason_zh).toContain('纯状态汇报');
    expect(llm.calls).toBe(1);
  });

  it('同一文本同模型第二次命中缓存（不多花钱）', async () => {
    const llm = fakeLlm('{"meaningful":true,"confidence":0.8}');
    await judgeWithModel('缓存命中用例正文', { llm, model: 'fake-judge' });
    const again = await judgeWithModel('缓存命中用例正文', { llm, model: 'fake-judge' });
    expect(again.cached).toBe(true);
    expect(llm.calls).toBe(1);
    expect(modelGateCacheSize()).toBeGreaterThan(0);
  });

  it('上游抛错 → unavailable（fail-open 的判据），不抛给调用方', async () => {
    const llm = fakeLlm(new Error('502 bad gateway'));
    const v = await judgeWithModel('上游会失败的一段', { llm, model: 'fake-judge' });
    expect(v.verdict).toBe('unavailable');
    expect(v.reason_code).toBe('error');
    expect(v.degraded_reason).toContain('502');
  });

  it('超时 → unavailable + timeout 码（不把慢当成「无意义」）', async () => {
    const llm = {
      listModels: () => [],
      call: () => new Promise<LlmCallResponse>(() => { /* 永不返回 */ }),
    } as unknown as LlmProvider;
    const v = await judgeWithModel('永不返回的一段', { llm, model: 'fake-judge', timeoutMs: 20 });
    expect(v.verdict).toBe('unavailable');
    expect(v.reason_code).toBe('timeout');
  });

  it('RISK-02：超时时向 provider 传递 signal 并 abort（真正取消在途请求）', async () => {
    let seen: AbortSignal | undefined;
    const llm = {
      listModels: () => [],
      call: (_m: string, _p: string, ctx: { signal?: AbortSignal }) => {
        seen = ctx.signal;
        return new Promise<LlmCallResponse>(() => { /* 永不返回 */ });
      },
    } as unknown as LlmProvider;
    const v = await judgeWithModel('要被取消的一段', { llm, model: 'fake-judge', timeoutMs: 20 });
    expect(v.reason_code).toBe('timeout');
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen!.aborted).toBe(true); // 超时后 signal 必须已中止
  });

  it('RISK-02：超时后 call 迟到的 reject 不产生 unhandled rejection（进程级监听兜底）', async () => {
    let rejectLater!: (e: Error) => void;
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => { unhandled.push(e); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const llm = {
        listModels: () => [],
        call: () => new Promise<LlmCallResponse>((_, reject) => { rejectLater = reject; }),
      } as unknown as LlmProvider;
      const v = await judgeWithModel('迟到失败的一段', { llm, model: 'fake-judge', timeoutMs: 20 });
      expect(v.reason_code).toBe('timeout');
      rejectLater(new Error('late boom'));
      await new Promise((r) => setTimeout(r, 30)); // 给微任务/事件循环一个轮次让 unhandled 触发
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
