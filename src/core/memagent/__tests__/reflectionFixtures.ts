import type { LlmCallResponse, LlmProvider, Memory } from '../types.ts';
import {
  reflectionContentHash,
  type ReflectionBundle, type ReflectionEvidenceRecord, type ReflectionRecord,
  type ReflectionVersionRecord,
} from '../reflectionStore.ts';
import { sha256hex } from '../sync.ts';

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

/** 派生知识整包 fixture：只给关心的字段，其余走「版本 1 + 一条证据」的默认形状 */
export function reflectionBundle(overrides: {
  reflection?: Partial<ReflectionRecord>;
  version?: Partial<ReflectionVersionRecord>;
  evidence?: ReflectionEvidenceRecord[];
  links?: ReflectionBundle['links'];
} = {}): ReflectionBundle {
  const content = overrides.reflection?.content ?? '本项目本地优先，密钥不离开本机。';
  const reflectionId = overrides.reflection?.reflection_id ?? 'rfl-1';
  const version = overrides.reflection?.version ?? 1;
  const base: ReflectionRecord = {
    reflection_id: reflectionId,
    project_id: 'P1',
    kind: 'observation',
    status: 'active',
    title: '本地优先',
    content,
    scope: null,
    topic_key: 'storage',
    conclusions: null,
    uncertainties: null,
    conflicts: null,
    source_run_id: 'run-1',
    model: { model: 'reflect-test', tier: 'free' },
    prompt_version: 'reflect.prompt.v1',
    policy_version: 'reflect.policy.v1',
    version,
    content_hash: reflectionContentHash(content),
    superseded_by: null,
    expires_at: null,
    last_verified_at: 900,
    created_at: 1_000,
    updated_at: 1_000,
  };
  const reflection: ReflectionRecord = { ...base, ...overrides.reflection };
  const versionRecord: ReflectionVersionRecord = {
    reflection_id: reflectionId,
    version,
    content: reflection.content,
    content_hash: reflection.content_hash,
    status: reflection.status,
    actor: 'agent:reflect',
    reason: '首次生成',
    created_at: reflection.created_at,
    ...overrides.version,
  };
  const evidence: ReflectionEvidenceRecord[] = overrides.evidence ?? [{
    reflection_id: reflectionId,
    version,
    ref: 'E1',
    mem_id: 'm1',
    layer: 'L2',
    mem_version: 1,
    content_hash: sha256hex('项目使用本地优先存储，密钥不离开本机。'),
    excerpt_hash: sha256hex('项目使用本地优先存储'),
    score: 0.9,
    recall_request_id: 'recall-1',
  }];
  return { reflection, version: versionRecord, evidence, links: overrides.links ?? [] };
}
