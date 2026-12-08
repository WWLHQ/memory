// S1-A：Reflect 运行记录（reflect_runs）构建、落盘结果与过滤口径。
// 只验「如实落盘/如实降级」，不验派生知识（reflections 属 S1-B）。
import { describe, expect, it } from 'vitest';
import {
  REFLECT_RUN_QUERY_MAX, REFLECT_RUN_RETENTION_DAYS, REFLECT_RUN_PROMPT_VERSION, REFLECT_RUN_POLICY_VERSION,
  buildReflectRunRecord, filterReflectRuns, persistReflectRun, purgeExpiredReflectRuns,
  type ReflectRunBuildInput, type ReflectRunRecord,
} from '../reflectionStore.ts';
import { InMemoryStorage } from '../storage.ts';
import type { ReflectUsage } from '../reflectTypes.ts';

const usage: ReflectUsage = {
  recall_rounds: 2,
  rounds: [
    { round: 1, query_hash: 'h1', query_len: 5, hits: 2, new_evidence: 2, ms: 12 },
    { round: 2, query_hash: 'h2', query_len: 3, hits: 1, new_evidence: 1, ms: 9 },
  ],
  candidates: 3,
  evidence_used: 3,
  llm_calls: 2,
  answer_truncated: false,
  tokens: {
    prompt: { value: 900, quality: 'provider_reported', source: 'reflection_provider', observed_at: 1000 },
    completion: { value: 120, quality: 'provider_reported', source: 'reflection_provider', observed_at: 1000 },
    total: { value: 1020, quality: 'provider_reported', source: 'reflection_provider', observed_at: 1000 },
  },
  cost: {
    amount_cny: { value: 0.000204, quality: 'derived', source: 'local_pricing', method: 'provider_total_tokens_x_unit_price', observed_at: 1000 },
    currency: 'CNY',
  },
  budget_level: 'medium',
  truncated: false,
};

function input(overrides: Partial<ReflectRunBuildInput> = {}): ReflectRunBuildInput {
  return {
    request_id: 'reflect-1',
    audit_id: 'reflect-1',
    project_id: 'P1',
    query: '项目如何存储？',
    answer: '本地优先。',
    conclusions: [{ text: '本地优先', support: { kind: 'single_source', method: 'evidence_coverage_v1', evidence_count: 1, contradiction_count: 0, calibrated_probability: null }, evidence_refs: ['E1'] }],
    uncertainties: [],
    conflicts: [],
    based_on: [{
      ref: 'E1', mem_id: 'm1', layer: 'L1', version: 1, content_hash: 'hash-m1', excerpt: '本地优先',
      recall_request_id: 'recall-1', score: 0.9, matched_terms: ['本地'],
    }],
    usage,
    model: { model: 'gpt-x', tier: 'cheap', price: 1, quota: 100, used: 1 },
    now: 1_000,
    ...overrides,
  };
}

describe('reflect_runs 记录构建', () => {
  it('身份缺省不写字段，不伪造 system/空串', () => {
    const rec = buildReflectRunRecord(input());
    expect(rec).not.toHaveProperty('user_id');
    expect(rec).not.toHaveProperty('team_id');
    expect(rec).not.toHaveProperty('session_id');
    expect(rec).not.toHaveProperty('client');
  });

  it('身份与调用方给全时逐字段落库，模型只存真实标识与档位', () => {
    const rec = buildReflectRunRecord(input({
      identity: { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', session_id: 's1' },
      client: 'workbuddy/1.4.2',
    }));
    expect(rec).toMatchObject({
      user_id: 'u1', team_id: 't1', enterprise_id: 'e1', session_id: 's1', client: 'workbuddy/1.4.2',
      model: { model: 'gpt-x', tier: 'cheap' },
    });
  });

  it('版本、状态与保留期按常量落定（30 天）', () => {
    const rec = buildReflectRunRecord(input({ status: 'partial', error_code: 'ECHO_FACT_MISSING' }));
    expect(rec.prompt_version).toBe(REFLECT_RUN_PROMPT_VERSION);
    expect(rec.policy_version).toBe(REFLECT_RUN_POLICY_VERSION);
    expect(rec.status).toBe('partial');
    expect(rec.error_code).toBe('ECHO_FACT_MISSING');
    expect(rec.expires_at).toBe(1_000 + REFLECT_RUN_RETENTION_DAYS * 86_400_000);
    expect(rec.echo_pre_hash).toBeNull();
    expect(rec.echo_final_hash).toBeNull();
  });

  it('query 按审计口径截断到 300 字，超长不落原文', () => {
    const long = 'x'.repeat(REFLECT_RUN_QUERY_MAX + 50);
    expect(buildReflectRunRecord(input({ query: long })).query).toHaveLength(REFLECT_RUN_QUERY_MAX);
  });

  it('budget_level 取自真实 usage，不由入参另写一份', () => {
    expect(buildReflectRunRecord(input()).budget_level).toBe('medium');
  });
});

describe('persistReflectRun 的诚实降级', () => {
  it('后端没有该方法 → storage_unsupported，不假装已存', async () => {
    await expect(persistReflectRun({}, buildReflectRunRecord(input()))).resolves.toEqual({
      persisted: false, reason: 'storage_unsupported',
    });
  });

  it('落盘抛错 → persist_failed，不向上抛（结论不能被持久化失败拖挂）', async () => {
    const outcome = await persistReflectRun({
      saveReflectRun: async () => { throw new Error('disk full'); },
    }, buildReflectRunRecord(input()));
    expect(outcome).toEqual({ persisted: false, reason: 'persist_failed' });
  });

  it('成功落盘 → persisted=true，记录原样交给后端', async () => {
    const saved: ReflectRunRecord[] = [];
    const outcome = await persistReflectRun({ saveReflectRun: async (run) => { saved.push(run); } }, buildReflectRunRecord(input()));
    expect(outcome).toEqual({ persisted: true });
    expect(saved[0]).toMatchObject({ request_id: 'reflect-1', answer: '本地优先。', status: 'ok' });
  });
});

describe('purgeExpiredReflectRuns（S1-1：TTL 清理与如实降级）', () => {
  it('无端口 → supported=false / deleted=0，不把「没清」说成「已清」', async () => {
    await expect(purgeExpiredReflectRuns({}, 1_000)).resolves.toEqual({ supported: false, deleted: 0 });
  });

  it('按 expires_at 真删过期记录，保留未到期；清理异常不阻断启动', async () => {
    const storage = new InMemoryStorage();
    const active = buildReflectRunRecord(input({ request_id: 'r_active', now: 1_000 }));
    const expired = { ...buildReflectRunRecord(input({ request_id: 'r_expired', now: 1_000 })), expires_at: 500 };
    await storage.saveReflectRun(active);
    await storage.saveReflectRun(expired);
    await expect(purgeExpiredReflectRuns(storage, 1_000)).resolves.toEqual({ supported: true, deleted: 1 });
    expect(await storage.getReflectRun('r_expired')).toBeNull();
    expect(await storage.getReflectRun('r_active')).not.toBeNull();

    const broken = await purgeExpiredReflectRuns({ purgeExpiredReflectRuns: async () => { throw new Error('busy'); } }, 1_000);
    expect(broken).toEqual({ supported: true, deleted: 0 });
  });
});

describe('filterReflectRuns 过滤与排序', () => {
  const rows = [
    buildReflectRunRecord(input({ request_id: 'r1', now: 100 })),
    buildReflectRunRecord(input({ request_id: 'r2', now: 300, identity: { user_id: 'u2' }, status: 'failed' })),
    buildReflectRunRecord(input({ request_id: 'r3', now: 200, project_id: 'P2' })),
  ];

  it('按项目过滤，时间倒序', () => {
    expect(filterReflectRuns(rows, { project_id: 'P1' }).map((r) => r.request_id)).toEqual(['r2', 'r1']);
  });

  it('按用户与状态过滤，空条件返回全部', () => {
    expect(filterReflectRuns(rows, { user_id: 'u2' }).map((r) => r.request_id)).toEqual(['r2']);
    expect(filterReflectRuns(rows, { status: 'failed' }).map((r) => r.request_id)).toEqual(['r2']);
    expect(filterReflectRuns(rows)).toHaveLength(3);
  });

  it('时间区间与分页不改变总口径', () => {
    expect(filterReflectRuns(rows, { since: 250 }).map((r) => r.request_id)).toEqual(['r2']);
    expect(filterReflectRuns(rows, { until: 250 }).map((r) => r.request_id)).toEqual(['r3', 'r1']);
    expect(filterReflectRuns(rows, { limit: 2 }).map((r) => r.request_id)).toEqual(['r2', 'r3']);
    expect(filterReflectRuns(rows, { offset: 2 }).map((r) => r.request_id)).toEqual(['r1']);
  });
});
