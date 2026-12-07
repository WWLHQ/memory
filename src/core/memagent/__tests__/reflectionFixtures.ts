import type { LlmCallResponse, LlmProvider, Memory } from '../types.ts';

export class FakeReflectionProvider implements LlmProvider {
  readonly isStub = false;
  readonly prompts: string[] = [];
  readonly calls: Array<{ prompt: string; ctx?: { request_id: string; usage: string; max_tokens?: number } }> = [];
  private index = 0;

  constructor(private responses: Array<string | Error | (() => Promise<LlmCallResponse>)>) {}

  listModels() {
    return [{ model: 'reflect-test', price: 0, tier: 'free' as const, quota: Number.POSITIVE_INFINITY, used: 0 }];
  }

  async call(_model: string, prompt: string, ctx?: { request_id: string; usage: string; max_tokens?: number }): Promise<LlmCallResponse> {
    this.prompts.push(prompt);
    this.calls.push({ prompt, ...(ctx ? { ctx } : {}) });
    const response = this.responses[Math.min(this.index, this.responses.length - 1)];
    this.index += 1;
    if (response instanceof Error) throw response;
    if (typeof response === 'function') return response();
    return { text: response, tokens: 0, usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } };
  }
}

export function reflectMemoryRow(overrides: Partial<Memory> = {}): Memory {
  return {
    mem_id: 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1', category: 'fact',
    layer: 'L2', content: '项目使用本地优先存储，密钥不离开本机。', decay_class: 'warm',
    pinned: false, locked: false, version: 1, created_at: 1, ...overrides,
  };
}
