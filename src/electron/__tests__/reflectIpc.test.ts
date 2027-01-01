import { describe, expect, it, vi } from 'vitest';
import { InMemoryStorage } from '../../core/memagent/storage.ts';
import { sha256hex } from '../../core/memagent/sync.ts';
import type { ReflectRunRecord } from '../../core/memagent/reflectionStore.ts';
import { reflectMemoryRow } from '../../core/memagent/__tests__/reflectionFixtures.ts';
import { createReflectIpcHandlers } from '../reflectIpc.ts';
import { DEFAULT_REFLECT_FLAGS } from '../../core/memagent/reflectionFlags.ts';

const admin = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', role: 'admin' };
const member = { ...admin, role: 'member' };

async function setup() {
  const storage = new InMemoryStorage();
  const memory = reflectMemoryRow();
  await storage.putMemory(memory);
  await storage.appendAudit({
    request_id: 'req_recall', action: 'recall', ts: 1, project_id: 'P1',
    detail: { mems: ['m1'], evidence_objects: [{ mem_id: memory.mem_id, version: 1, content_hash: sha256hex(memory.content) }] },
  });
  await storage.appendAudit({
    request_id: 'req_reflect', action: 'reflect', ts: 2, project_id: 'P1',
    user_id: 'u1', team_id: 't1', enterprise_id: 'e1',
    detail: {
      ok: true, recall_request_id: 'req_recall',
      evidence_objects: [{
        ref: 'E1', mem_id: memory.mem_id, version: 1, content_hash: sha256hex(memory.content),
        recall_request_id: 'req_recall',
      }],
    },
  });
  return storage;
}

function handlers(storage: InMemoryStorage, ctx = admin) {
  const runReflect = vi.fn(async () => ({ ok: true }));
  const requireSession = vi.fn((sessionId: unknown) => sessionId === 'sid'
    ? { ok: true as const, ctx }
    : { ok: false as const, error: '需要登录' });
  return { api: createReflectIpcHandlers({ storage, requireSession, runReflect }), runReflect, requireSession };
}

describe('Reflect 工作台 IPC', () => {
  it('无会话拒绝；写回策略交给内核拒绝并审计，不静默降级', async () => {
    const storage = await setup();
    const { api, runReflect } = handlers(storage);
    await expect(api.run({ query: 'q' })).rejects.toThrow('需要登录');
    await api.run({ query: 'q', write_policy: 'persist_observation' }, 'sid');
    expect(runReflect).toHaveBeenCalledWith(
      { query: 'q', write_policy: 'persist_observation' },
      expect.objectContaining({ user_id: 'u1' }), 'sid',
    );
  });

  it('S0-1：参数形态错误也落审计（拒绝留痕，不静默）', async () => {
    const storage = await setup();
    const { api, runReflect } = handlers(storage);
    const before = (await storage.queryAudit({ action: 'reflect' })).length;
    await expect(api.run('不是对象', 'sid')).rejects.toThrow('Reflect 参数必须为对象');
    expect(runReflect).not.toHaveBeenCalled();
    const after = await storage.queryAudit({ action: 'reflect' });
    expect(after.length).toBe(before + 1);
    const fresh = after.find((row) => (row.detail as Record<string, unknown>).code === 'INVALID_ARGUMENT');
    expect(fresh?.detail).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT', phase: 'parse' });
    expect(String(fresh?.detail.error)).toContain('必须为对象');
    // 身份照写（S0-1：租户/用户/会话齐）
    expect(fresh).toMatchObject({ user_id: 'u1', team_id: 't1', enterprise_id: 'e1' });
  });

  it('不篡改调用方 write_policy，并把会话号传进审计身份', async () => {
    const storage = await setup();
    const { api, runReflect } = handlers(storage);
    await api.run({ query: 'q', actor: '伪造身份' }, 'sid');
    expect(runReflect).toHaveBeenCalledWith(
      { query: 'q', actor: '伪造身份' },
      expect.objectContaining({ user_id: 'u1', is_admin: true, scope_project_ids: ['*'] }),
      'sid',
    );
  });

  it('反馈写不可变事件且重复幂等，不改记忆版本与信任分', async () => {
    const storage = await setup();
    const { api } = handlers(storage);
    const before = await storage.getMemory('m1');
    const input = { recall_id: 'req_reflect', evidence_ref: 'E1', mem_id: 'm1', verdict: 'confirm' };
    expect((await api.feedback(input, 'sid')).status).toBe('accepted');
    expect((await api.feedback(input, 'sid')).status).toBe('duplicate');
    expect(await storage.getMemory('m1')).toEqual(before);
    const audits = await storage.queryAudit({ action: 'reflection_feedback' });
    expect(audits).toHaveLength(1);
    expect(audits[0].detail.event).toMatchObject({
      signal: 'explicit', source: 'ui', actor: 'u1', reflection_id: 'req_reflect', recall_id: 'req_recall',
    });
  });

  it('证据版本变化后拒绝反馈，审计不增加', async () => {
    const storage = await setup();
    const { api } = handlers(storage);
    await storage.putMemory(reflectMemoryRow({ version: 2 }));
    const count = (await storage.queryAudit({})).length;
    expect(await api.feedback({ recall_id: 'req_reflect', evidence_ref: 'E1', mem_id: 'm1', verdict: 'confirm' }, 'sid'))
      .toMatchObject({ status: 'stale', reason: 'target_version_changed' });
    expect(await storage.queryAudit({})).toHaveLength(count);
  });

  it('S3-1：撤销（withdraw）必须携带 supersedes_event_id；改判/撤销真落审计，改判带原事件号', async () => {
    const storage = await setup();
    const { api } = handlers(storage);
    const input = { recall_id: 'req_reflect', evidence_ref: 'E1', mem_id: 'm1', verdict: 'confirm' };
    const first = await api.feedback(input, 'sid');
    expect(first.status).toBe('accepted');
    if (first.status !== 'accepted') throw new Error('setup');
    const eventId = first.event?.event_id;
    expect(eventId).toBeTruthy();
    // 改判（reject）必须带上被改判的原事件号，服务端接受并落审计
    const flip = await api.feedback({ ...input, verdict: 'reject', supersedes_event_id: eventId }, 'sid');
    expect(flip.status).toBe('accepted');
    if (flip.status !== 'accepted') throw new Error('setup');
    // 撤销必须携带 supersedes_event_id；裸撤销拒绝
    await expect(api.feedback({ ...input, verdict: 'withdraw' }, 'sid')).rejects.toThrow('supersedes_event_id');
    // 撤销被改判后的事件（指向改判后的事件号）
    const revoke = await api.feedback({
      ...input, verdict: 'withdraw', supersedes_event_id: flip.event?.event_id,
    }, 'sid');
    expect(revoke.status).toBe('accepted');
    // 审计流水：confirm + reject + withdraw 三条，历史全保留
    const audits = await storage.queryAudit({ action: 'reflection_feedback' });
    expect(audits).toHaveLength(3);
    expect(audits.map((a) => (a.detail.event as { verdict: string }).verdict)).toEqual(['confirm', 'reject', 'withdraw']);
    // 改判事件的 supersedes 指向原 confirm；撤销指向 reject
    expect((audits[1].detail.event as { supersedes_event_id: string | null }).supersedes_event_id).toBe(eventId);
    expect((audits[2].detail.event as { supersedes_event_id: string | null }).supersedes_event_id).toBe(flip.event?.event_id);
  });

  it('S3-1：撤销 supersedes 目标不存在 / 跨主体 → 拒绝，审计不增加', async () => {
    const storage = await setup();
    const { api } = handlers(storage);
    const input = { recall_id: 'req_reflect', evidence_ref: 'E1', mem_id: 'm1', verdict: 'confirm' };
    const base = (await storage.queryAudit({ action: 'reflection_feedback' })).length;
    // 目标事件号不存在
    await expect(api.feedback({ ...input, verdict: 'withdraw', supersedes_event_id: 'evt_ghost' }, 'sid'))
      .rejects.toThrow('supersedes_event_id');
    expect((await storage.queryAudit({ action: 'reflection_feedback' })).length).toBe(base);
    // 先落一条再撤销一个不存在的目标仍被拒
    await api.feedback(input, 'sid');
    await expect(api.feedback({ ...input, verdict: 'withdraw', supersedes_event_id: 'evt_x' }, 'sid'))
      .rejects.toThrow('supersedes_event_id');
  });

  it('S3-1：feedback 参数形态——非对象 / 缺字段 / 非法 verdict / supersedes 非字符串 全部拒绝', async () => {
    const storage = await setup();
    const { api } = handlers(storage);
    await expect(api.feedback('不是对象', 'sid')).rejects.toThrow('反馈参数必须为对象');
    await expect(api.feedback({ mem_id: 'm1', verdict: 'confirm' }, 'sid'))
      .rejects.toThrow('反馈缺少');
    await expect(api.feedback({ recall_id: 'req_reflect', evidence_ref: 'E1', mem_id: 'm1', verdict: 'yolo' }, 'sid'))
      .rejects.toThrow('合法 verdict');
    await expect(api.feedback({ recall_id: 'req_reflect', evidence_ref: 'E1', mem_id: 'm1', verdict: 'withdraw', supersedes_event_id: 123 }, 'sid'))
      .rejects.toThrow('supersedes_event_id 必须为字符串');
    // 未登录
    await expect(api.feedback({ recall_id: 'req_reflect', evidence_ref: 'E1', mem_id: 'm1', verdict: 'confirm' }))
      .rejects.toThrow('需要登录');
  });

  it('历史展示层全员可见：成员与管理员同集合（含他人反思与跨租户行）', async () => {
    const storage = await setup();
    await storage.appendAudit({
      request_id: 'req_mine', action: 'reflect', ts: 3, project_id: 'P-u1',
      user_id: 'u1', team_id: 't1', enterprise_id: 'e1', detail: { ok: true },
    });
    await storage.appendAudit({
      request_id: 'req_other_tenant', action: 'reflect', ts: 4, project_id: 'P1',
      user_id: 'u2', enterprise_id: 'e2', team_id: 't9', detail: { ok: true },
    });
    // 缺 user_id 但有完整租户的行属于团队数据：展示层可见（不再按 requireUser 挡成 0）。
    await storage.appendAudit({
      request_id: 'req_legacy', action: 'reflect', ts: 5, project_id: 'P1',
      enterprise_id: 'e1', team_id: 't1', detail: { ok: true },
    });
    const adminApi = handlers(storage).api;
    expect((await adminApi.history({}, 'sid')).reflect.map((x) => x.request_id)).toEqual(['req_legacy', 'req_other_tenant', 'req_mine', 'req_reflect']);
    // 2027-01-01：展示层全员可见——成员与管理员同一份全量（含跨租户行）
    const memberApi = handlers(storage, member).api;
    expect((await memberApi.history({}, 'sid')).reflect.map((x) => x.request_id))
      .toEqual(['req_legacy', 'req_other_tenant', 'req_mine', 'req_reflect']);
    await expect(memberApi.history({ limit: 0 }, 'sid')).rejects.toThrow('1–500');
  });

  it('S1-5 运行记录随历史返回：批次85 展示层共享，成员/管理员同集合；无端口时如实给 null', async () => {
    const storage = await setup();
    const run = (request_id: string, user_id: string): ReflectRunRecord => ({
      request_id, audit_id: request_id, project_id: 'P1', user_id,
      enterprise_id: 'e1', team_id: 't1', // 真实 run 都带租户三元组；展示层尺要按租户判定
      query: '总结项目', answer: '本地优先。', conclusions: [], uncertainties: [], conflicts: [], based_on: [],
      usage: {
        recall_rounds: 1, rounds: [], candidates: 1, evidence_used: 1, llm_calls: 1,
        answer_truncated: false,
        tokens: {
          prompt: { value: 10, quality: 'estimated', source: 'test' },
          completion: { value: 5, quality: 'estimated', source: 'test' },
          total: { value: 15, quality: 'estimated', source: 'test' },
        },
        cost: { amount_cny: { value: 0.001, quality: 'estimated', source: 'test' }, currency: 'CNY' },
        budget_level: 'medium', truncated: false,
      },
      budget_level: 'medium' as const,
      prompt_version: 'reflect.prompt.v1', policy_version: 'reflect.policy.v1',
      model: { model: 'reflect-test', tier: 'free' as const },
      status: 'ok' as const, error_code: null, echo_pre_hash: null, echo_final_hash: null,
      created_at: 10, expires_at: null,
    });
    await storage.saveReflectRun(run('req_run_mine', 'u1'));
    await storage.saveReflectRun(run('req_run_other', 'u2'));

    // 批次85：展示层回放共享——成员与管理员同集合（含 u2 的 run）
    const memberApi = handlers(storage, member).api;
    expect((await memberApi.history({}, 'sid')).runs?.map((r) => r.request_id).sort())
      .toEqual(['req_run_mine', 'req_run_other']);
    expect((await handlers(storage).api.history({}, 'sid')).runs?.map((r) => r.request_id).sort())
      .toEqual(['req_run_mine', 'req_run_other']);

    // 后端没有 listReflectRuns 端口 → null（页面降级到审计流水），不拿审计冒充运行记录
    const noPort = {
      queryAudit: (f: Parameters<InMemoryStorage['queryAudit']>[0]) => storage.queryAudit(f),
    } as unknown as InMemoryStorage;
    const degraded = await handlers(noPort).api.history({}, 'sid');
    expect(degraded.runs).toBeNull();
    expect(degraded.reflect.length).toBeGreaterThan(0);
  });

  it('S6：SLO 面板真读窗口内审计；观察不足 7 天不宣称通过，端口缺失的指标如实 unavailable', async () => {
    const storage = await setup();
    const now = Date.now();
    const base = { action: 'reflect' as const, project_id: 'P1', user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };
    await storage.appendAudit({
      ...base, request_id: 'req_slo_ok', ts: now - 1_000,
      detail: { ok: true, latency_ms: 1_200, usage: { budget_level: 'medium' } },
    });
    await storage.appendAudit({
      ...base, request_id: 'req_slo_bad', ts: now - 2_000, detail: { ok: false, code: 'CITATION_INVALID' },
    });
    const { api } = handlers(storage);
    const report = await api.slo({}, 'sid');
    expect(report.ok).toBe(true);
    expect(report.observation.state).toBe('observing');
    expect(report.observation.required_days).toBe(7);
    expect(report.indicators.find((i) => i.key === 'citation_invalid')!.value).toBe(1);
    expect(report.indicators.find((i) => i.key === 'p95_latency_medium')!.value).toBe(1_200);
    // 本机没有审批记录 → 样本不足（不拿 0 条过期冒充达标）
    expect(report.indicators.find((i) => i.key === 'writeback_rollback')!.status).toBe('insufficient_data');
    expect(report.indicators.find((i) => i.key === 'approval_expired')!.status).toBe('insufficient_data');
    expect(report.verdict).toBe('alert');
    await expect(api.slo({ window_days: 0 }, 'sid')).rejects.toThrow('1–30');
    await expect(api.slo({}, undefined)).rejects.toThrow('需要登录');
  });
});

// ── S2-4：页面建议 / 审批（规格 §11 S2-4、G05.2、G15）────────────────────────
// 覆盖：签发成功 / 五类拒绝里的关键几条 / 越权（他人运行、共享项目、他人私有项目、
// 他人凭证、未登录）/ 签发→执行→重放同结果 / 提案可见性过滤。
const KEY24 = 'reflect-approve-ipc-test-key-0001';
const NOW24 = 3_000_000;

function runRecord(o: {
  request_id: string; user_id?: string; project_id?: string;
  status?: ReflectRunRecord['status']; evidence?: number;
}): ReflectRunRecord {
  const n = o.evidence ?? 2;
  return {
    request_id: o.request_id, audit_id: o.request_id, project_id: o.project_id ?? 'P1',
    user_id: o.user_id ?? 'u1',
    enterprise_id: 'e1', team_id: 't1', // 真实 run 都带租户三元组；展示层尺要按租户判定
    query: '总结项目', answer: '本地优先存储是项目长期约定。',
    conclusions: [], uncertainties: [], conflicts: [],
    based_on: Array.from({ length: n }, (_, i) => ({
      ref: `E${i + 1}`, mem_id: `mem_${i + 1}`, layer: 'L1', version: 1,
      content_hash: `hash_${i + 1}`, excerpt: `第 ${i + 1} 条证据`,
      recall_request_id: 'req_recall', score: 0.9, matched_terms: [],
    })),
    usage: {
      recall_rounds: 1, rounds: [], candidates: n, evidence_used: n, llm_calls: 1,
      answer_truncated: false,
      tokens: {
        prompt: { value: 10, quality: 'estimated', source: 'test' },
        completion: { value: 5, quality: 'estimated', source: 'test' },
        total: { value: 15, quality: 'estimated', source: 'test' },
      },
      cost: { amount_cny: { value: 0.001, quality: 'estimated', source: 'test' }, currency: 'CNY' },
      budget_level: 'medium', truncated: false,
    },
    budget_level: 'medium',
    prompt_version: 'reflect.prompt.v1', policy_version: 'reflect.policy.v1',
    model: { model: 'reflect-test', tier: 'free' },
    status: o.status ?? 'ok', error_code: null, echo_pre_hash: null, echo_final_hash: null,
    created_at: 10, expires_at: null,
  };
}

/** 登记三种项目：P1 共享（general）、P-u1 本人私有、P-u2 他人私有（G05.2 判据要靠它） */
async function setup24() {
  const storage = await setup();
  await storage.createProject({ project_id: 'P1', kind: 'general', display_name: '本机默认', created_by: 'system' });
  await storage.createProject({ project_id: 'P-u1', kind: 'user', owner_user_id: 'u1', display_name: '本人私有池', created_by: 'u1' });
  await storage.createProject({ project_id: 'P-u2', kind: 'user', owner_user_id: 'u2', display_name: '他人私有池', created_by: 'u2' });
  return storage;
}

function handlers24(storage: InMemoryStorage, ctx: { user_id: string; role: string } = admin) {
  const requireSession = vi.fn((sessionId: unknown) => sessionId === 'sid'
    ? { ok: true as const, ctx: ctx as unknown as typeof admin }
    : { ok: false as const, error: '需要登录' });
  const api = createReflectIpcHandlers({
    storage, requireSession, runReflect: vi.fn(async () => ({ ok: true })),
    approvalKey: () => KEY24,
    now: () => NOW24,
  });
  return { api, requireSession };
}

describe('Reflect 审批 / 写回 IPC（S2-4）', () => {
  it('管理员为已成功运行签发凭证：hash 前 12 位可核对、落库未消费、审计带角色', async () => {
    const storage = await setup24();
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_a' }));
    const { api } = handlers24(storage);
    const issued = await api.approve({ run_id: 'req_run_a' }, 'sid');
    expect(issued).toMatchObject({
      ok: true, project_id: 'P1', subject: 'user:u1', risk: 'low', inference_marked: false, evidence_count: 2,
    });
    expect(issued.proposal_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(issued.expires_at).toBeGreaterThan(issued.issued_at);
    const rows = await storage.reflectApprovals.listApprovals({ unconsumed: true });
    expect(rows.map((r) => r.approval_id)).toEqual([issued.approval_id]);
    expect(rows[0].consumed_at).toBeNull();
    const audits = await storage.queryAudit({ action: 'reflect_approve' });
    expect(audits).toHaveLength(1);
    expect(audits[0].detail).toMatchObject({ ok: true, role: 'admin', approval_id: issued.approval_id });
  });

  it('签发被拒的四种情形都如实报错并落审计，不签发凑数凭证', async () => {
    const storage = await setup24();
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_fail', status: 'failed' }));
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_thin', evidence: 1 }));
    const { api } = handlers24(storage);

    await expect(api.approve({ run_id: 'req_run_missing' }, 'sid')).rejects.toThrow('RUN_NOT_FOUND');
    await expect(api.approve({ run_id: 'req_run_fail' }, 'sid')).rejects.toThrow('RUN_NOT_FOUND');
    await expect(api.approve({ run_id: 'req_run_thin' }, 'sid')).rejects.toThrow('INSUFFICIENT_EVIDENCE');
    await expect(api.approve({}, 'sid')).rejects.toThrow('run_id');
    expect(await storage.reflectApprovals.listApprovals({})).toHaveLength(0);
    const denied = (await storage.queryAudit({ action: 'reflect_approve' })).filter((row) => row.detail.ok === false);
    expect(denied.length).toBeGreaterThanOrEqual(3);
  });

  it('审批密钥未装配时拒绝签发（不假签）', async () => {
    const storage = await setup24();
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_nokey' }));
    const noKey = createReflectIpcHandlers({
      storage,
      requireSession: () => ({ ok: true, ctx: admin as unknown as typeof admin }),
      runReflect: vi.fn(async () => ({ ok: true })),
      now: () => NOW24,
    });
    await expect(noKey.approve({ run_id: 'req_run_nokey' }, 'sid')).rejects.toThrow('WRITE_NOT_SUPPORTED');
    expect(await storage.reflectApprovals.listApprovals({})).toHaveLength(0);
  });

  it('越权签发一律服务端拒绝：未登录 / 为他人运行 / 共享项目 / 他人私有项目', async () => {
    const storage = await setup24();
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_a' }));
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_u2', user_id: 'u2' }));

    // 未登录
    await expect(handlers24(storage).api.approve({ run_id: 'req_run_a' })).rejects.toThrow('需要登录');
    // 成员为他人运行签发：运行归属 u2，先于项目判定拦下
    const memberApi = handlers24(storage, member).api;
    await expect(memberApi.approve({ run_id: 'req_run_u2' }, 'sid')).rejects.toThrow('不能为他人运行签发审批');
    // 成员为共享（general）项目签发：运行是自己的，项目不是私有池
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_shared' }));
    await expect(memberApi.approve({ run_id: 'req_run_shared' }, 'sid')).rejects.toThrow('项目需管理员签发审批');
    // 成员为他人私有项目签发：运行归属是自己，但项目 owner 不是本人
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_private_u2', project_id: 'P-u2' }));
    await expect(memberApi.approve({ run_id: 'req_run_private_u2' }, 'sid')).rejects.toThrow('owner 不是当前用户');
    // 项目未登记 → fail-closed
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_ghost', project_id: 'P-ghost' }));
    await expect(memberApi.approve({ run_id: 'req_run_ghost' }, 'sid')).rejects.toThrow('APPROVAL_FORBIDDEN');
    expect(await storage.reflectApprovals.listApprovals({})).toHaveLength(0);
  });

  it('私有项目 owner 可签发；签发后执行写回落库，重放同凭证同结果零新增', async () => {
    const storage = await setup24();
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_private', project_id: 'P-u1' }));
    const memberApi = handlers24(storage, member).api;
    const issued = await memberApi.approve({ run_id: 'req_run_private' }, 'sid');
    expect(issued).toMatchObject({ ok: true, project_id: 'P-u1', subject: 'user:u1' });

    const written = await memberApi.writeback({ approval_id: issued.approval_id }, 'sid');
    expect(written).toMatchObject({ ok: true, status: 'persisted', project_id: 'P-u1', source_run_id: 'req_run_private', replayed: false });
    const rows = await storage.reflections.listReflections({ project_id: 'P-u1' });
    expect(rows).toHaveLength(1);
    expect(rows[0].source_run_id).toBe('req_run_private');
    expect(rows[0].content).toContain('本地优先存储');
    // 审批已被消费
    const approval = await storage.reflectApprovals.getApproval(issued.approval_id);
    expect(approval?.consumed_at).toBe(NOW24);

    // 重放同凭证：幂等键命中 → 同 reflection_id、replayed=true、零新增
    const again = await memberApi.writeback({ approval_id: issued.approval_id }, 'sid');
    expect(again).toMatchObject({ ok: true, replayed: true, reflection_id: written.reflection_id });
    expect(await storage.reflections.listReflections({ project_id: 'P-u1' })).toHaveLength(1);
  });

  it('S2-1 重复拒绝：同正文已写回派生层后，再为同内容运行签发一律拒绝', async () => {
    const storage = await setup24();
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_dup1', project_id: 'P-u1' }));
    const memberApi = handlers24(storage, member).api;
    const first = await memberApi.approve({ run_id: 'req_run_dup1' }, 'sid');
    const written = await memberApi.writeback({ approval_id: first.approval_id }, 'sid');
    expect(written).toMatchObject({ ok: true, status: 'persisted' });

    // 另一条运行：正文与已写回的派生记录逐字相同（runRecord 的 answer 固定）
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_dup2', project_id: 'P-u1' }));
    await expect(memberApi.approve({ run_id: 'req_run_dup2' }, 'sid')).rejects.toThrow('TOPIC_DUPLICATE');
    // 零签发：审批库里仍只有第一张（拒绝不留凑数凭证）
    expect(await storage.reflectApprovals.listApprovals({ project_id: 'P-u1' })).toHaveLength(1);
    // 派生记录也没多出第二条
    expect(await storage.reflections.listReflections({ project_id: 'P-u1' })).toHaveLength(1);
  });

  it('writeback 越权拒绝：执行他人凭证 / 成员执行共享项目凭证 / 未登录', async () => {
    const storage = await setup24();
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_a' }));
    const issued = await handlers24(storage).api.approve({ run_id: 'req_run_a' }, 'sid');
    // 成员执行管理员（他人）签发的凭证
    await expect(handlers24(storage, member).api.writeback({ approval_id: issued.approval_id }, 'sid'))
      .rejects.toThrow('APPROVAL_FORBIDDEN');
    // 未登录
    await expect(handlers24(storage).api.writeback({ approval_id: issued.approval_id })).rejects.toThrow('需要登录');
    // 凭证不存在
    await expect(handlers24(storage).api.writeback({ approval_id: 'ra_none' }, 'sid')).rejects.toThrow('APPROVAL_INCOMPLETE');
    expect(await storage.reflections.listReflections({ project_id: 'P1' })).toHaveLength(0);
  });

  it('提案列表：批次85 展示层共享，成员与管理员看同一份全量', async () => {
    const storage = await setup24();
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_a' }));
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_b', user_id: 'u2', project_id: 'P-u2' }));
    const mine = await handlers24(storage).api.approve({ run_id: 'req_run_a' }, 'sid');
    const others = await handlers24(storage, { ...member, user_id: 'u2' }).api.approve({ run_id: 'req_run_b' }, 'sid');

    const asAdmin = await handlers24(storage).api.proposals({}, 'sid');
    expect(asAdmin.ok).toBe(true);
    expect(asAdmin.approvals.map((a) => a.approval_id).sort()).toEqual([mine.approval_id, others.approval_id].sort());
    // 读投影不含签名，只给元数据 + 源运行号
    expect(asAdmin.approvals.find((a) => a.approval_id === mine.approval_id)?.source_run_id).toBe('req_run_a');
    expect(asAdmin.approvals[0]).not.toHaveProperty('signature');
    // G15：列表要带证据条数与风险（按源运行重建提案取值，不是凭空默认 low）
    const enriched = asAdmin.approvals.find((a) => a.approval_id === mine.approval_id);
    expect(enriched?.evidence_count).toBe(2);
    expect(enriched?.risk).toBe('low');
    expect(enriched?.inference_marked).toBe(false);

    // 批次85：展示层只读聚合共享；写侧 approve/writeback 仍按 subject + project 门禁（见下方越权用例）
    const asMember = await handlers24(storage, member).api.proposals({}, 'sid');
    expect(asMember.approvals.map((a) => a.approval_id).sort()).toEqual([mine.approval_id, others.approval_id].sort());
    // 缺端口 → 如实说 store_missing，不冒充空列表
    const noStore = { ...storage, reflectApprovals: undefined } as unknown as InMemoryStorage;
    expect(await handlers24(noStore).api.proposals({}, 'sid')).toMatchObject({ ok: false, reason: 'store_missing', approvals: [] });
  });

  it('验收 12.2：已消费超 60s 却无账本 → 标记孤儿，正常写回的不误报', async () => {
    const storage = await setup24();
    // ① 模拟「claim 成功后进程崩了」：只占用审批，不走写回
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_orphan' }));
    const orphan = await handlers24(storage).api.approve({ run_id: 'req_run_orphan' }, 'sid');
    await storage.reflectApprovals.claimApproval(orphan.approval_id, 'user:u1', NOW24 - 120_000);
    // ② 正常链路：签发 → 写回 → 有账本
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_ok', project_id: 'P-u1' }));
    const memberApi = handlers24(storage, member).api;
    const ok = await memberApi.approve({ run_id: 'req_run_ok' }, 'sid');
    await memberApi.writeback({ approval_id: ok.approval_id }, 'sid');

    const listed = await handlers24(storage).api.proposals({ all: true }, 'sid');
    const byId = new Map(listed.approvals.map((a) => [a.approval_id, a]));
    expect(byId.get(orphan.approval_id)?.orphan_write).toBe(true);
    expect(byId.get(ok.approval_id)?.orphan_write).toBe(false);
    // 未消费的一律 false（谈不上孤儿）
    expect(byId.get(orphan.approval_id)?.consumed_at).not.toBeNull();
  });

  it('OPT-4：非管理员落稿拒绝、writeback=off 拒绝、缺省开关（未注入）也拒绝', async () => {
    const storage = await setup24();
    await storage.saveReflectRun(runRecord({ request_id: 'req_run_p', evidence: 2 }));

    // AC-OPT4-7：成员调 persist → 明确拒绝且零写入
    const memberApi = createReflectIpcHandlers({
      storage,
      requireSession: (sid: unknown) => (sid === 'sid'
        ? { ok: true as const, ctx: member as unknown as typeof admin }
        : { ok: false as const, error: '需要登录' }),
      runReflect: vi.fn(async () => ({ ok: true })),
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, writeback: 'suggest' }),
    });
    await expect(memberApi.persist({ run_id: 'req_run_p', kind: 'insight' }, 'sid')).rejects.toThrow('E_FORBIDDEN');
    expect(await storage.reflections.listReflections({ project_id: 'P1' })).toHaveLength(0);

    // writeback=off：即使管理员也拒绝
    const offApi = createReflectIpcHandlers({
      storage,
      requireSession: (sid: unknown) => (sid === 'sid'
        ? { ok: true as const, ctx: admin as unknown as typeof admin }
        : { ok: false as const, error: '需要登录' }),
      runReflect: vi.fn(async () => ({ ok: true })),
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, writeback: 'off' }),
    });
    await expect(offApi.persist({ run_id: 'req_run_p', kind: 'insight' }, 'sid')).rejects.toThrow('E_WRITEBACK_OFF');

    // 没接开关的宿主：默认 writeback=off（不用「未配置=放行」当默认）
    const bareApi = createReflectIpcHandlers({
      storage,
      requireSession: (sid: unknown) => (sid === 'sid'
        ? { ok: true as const, ctx: admin as unknown as typeof admin }
        : { ok: false as const, error: '需要登录' }),
      runReflect: vi.fn(async () => ({ ok: true })),
    });
    await expect(bareApi.persist({ run_id: 'req_run_p', kind: 'insight' }, 'sid')).rejects.toThrow('E_WRITEBACK_OFF');
    expect(await storage.reflections.listReflections({ project_id: 'P1' })).toHaveLength(0);
  });

  it('OPT-4：管理员 + writeback=suggest 落稿成功；search 需登录且空查询报错', async () => {
    const storage = await setup24();
    // 证据必须与**真实记忆行**的 content_hash 一致，否则命中门槛拒绝（这正是设计意图）
    const m1 = reflectMemoryRow();
    const m2 = { ...m1, mem_id: 'mem_draft_2', content: '告警里缺少连接池饱和度指标，只能人工看曲线。' };
    await storage.putMemory(m2);
    await storage.saveReflectRun({
      ...runRecord({ request_id: 'req_run_ok2', evidence: 0 }),
      based_on: [
        { ref: 'E1', mem_id: m1.mem_id, layer: 'L2', version: 1, content_hash: sha256hex(m1.content), excerpt: 'e1', recall_request_id: 'req_recall', score: 0.9, matched_terms: [] },
        { ref: 'E2', mem_id: m2.mem_id, layer: 'L2', version: 1, content_hash: sha256hex(m2.content), excerpt: 'e2', recall_request_id: 'req_recall', score: 0.9, matched_terms: [] },
      ],
    });
    const api = createReflectIpcHandlers({
      storage,
      requireSession: (sid: unknown) => (sid === 'sid'
        ? { ok: true as const, ctx: admin as unknown as typeof admin }
        : { ok: false as const, error: '需要登录' }),
      runReflect: vi.fn(async () => ({ ok: true })),
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, writeback: 'suggest' }),
    });
    const written = await api.persist({ run_id: 'req_run_ok2', kind: 'insight' }, 'sid');
    expect(written).toMatchObject({ kind: 'insight', status: 'draft', evidence_strength: 'multi' });

    await expect(api.search({ project_id: 'P1', query: '  ' }, 'sid')).rejects.toThrow('E_INVALID_ARGUMENT');
    await expect(api.search({ project_id: 'P1', query: 'q' })).rejects.toThrow('需要登录');
    const found = await api.search({ project_id: 'P1', query: '连接池', include_drafts: true }, 'sid');
    expect(found.method).toBe('local_lexical_v1');
    expect(Array.isArray(found.hits)).toBe(true);
  });
});

describe('R-05：自动反思定时器 dispose 句柄', () => {
  it('registerReflectWiring 返回 dispose；调用后 clearInterval 真被触发', async () => {
    const cleared: unknown[] = [];
    const orig = globalThis.clearInterval;
    (globalThis as { clearInterval: typeof clearInterval }).clearInterval = ((t: unknown) => {
      cleared.push(t);
      return orig(t as Parameters<typeof orig>[0]);
    }) as typeof clearInterval;
    try {
      const { registerReflectWiring } = await import('../ipc/reflectWiring.ts');
      const wiring = await registerReflectWiring({
        handleIpc: () => {},
        requireSession: () => ({ ok: false, error: '测试桩' }),
        storage: {} as never,
        getSessionStore: () => null,
        getTenantTriple: () => ({ user_id: 'u', team_id: 't', enterprise_id: 'e' }),
        getLlmGateway: () => null,
        getHybrid: () => undefined,
        l0Vault: {} as never,
        l0BackupStore: {} as never,
        userData: tmpReflectDir(),
        mlog: () => {},
      });
      expect(typeof wiring.dispose).toBe('function');
      expect(cleared).toHaveLength(0);
      wiring.dispose();
      expect(cleared).toHaveLength(1);
    } finally {
      globalThis.clearInterval = orig;
    }
  });
});

function tmpReflectDir(): string {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'reflect-wiring-'));
}
