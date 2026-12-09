import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { reflectMemoryRow } from './reflectionFixtures.ts';
import { sha256hex } from '../sync.ts';
import { recordFeedbackEvent } from '../reflectionFeedback.ts';
import { runLifecycleOpTool } from '../mcpLifecycleTools.ts';
import { LifecycleOutbox, createFileOutboxIo } from '../lifecycleOutbox.ts';
import { DEFAULT_MCP_ACCOUNT } from '../mcpAuth.ts';

const ADMIN = { ...DEFAULT_MCP_ACCOUNT };
const MEMBER = { ...DEFAULT_MCP_ACCOUNT, user_id: 'u9', is_admin: false };

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'mema-lifecycle-'));
  dirs.push(d);
  return d;
}

async function rejectedMemory(storage: InMemoryStorage): Promise<void> {
  await storage.putMemory(reflectMemoryRow({ confidence: 0.5 }));
  for (const recall_id of ['r1', 'r2']) {
    await storage.appendAudit({ request_id: recall_id, action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: sha256hex(reflectMemoryRow().content) }] } });
    await recordFeedbackEvent(storage, { recall_id, mem_id: 'm1', verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card' });
  }
}

async function planOf(storage: InMemoryStorage) {
  const plan = await runLifecycleOpTool(storage, { action: 'plan' }, ADMIN) as {
    count: number; dry_run: boolean; writes: number;
    candidates: Array<{ proposal_id: string; mem_id: string; stage: string; target_version: number }>;
  };
  return plan;
}

describe('lifecycle_op：执行器对外暴露', () => {
  it('plan 只演算：列候选但零写入、零审计', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const beforeMemory = await storage.getMemory('m1');
    const beforeAudits = (await storage.queryAudit({})).length;
    const plan = await planOf(storage);
    expect(plan).toMatchObject({ count: 1, dry_run: true, writes: 0 });
    expect(plan.candidates[0]).toMatchObject({ mem_id: 'm1', stage: 'candidate', target_version: 1 });
    expect(await storage.getMemory('m1')).toEqual(beforeMemory);
    expect((await storage.queryAudit({})).length).toBe(beforeAudits);
  });

  it('非管理员不能 approve/apply（与 create_project/mint_token 同一门禁）', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const plan = await planOf(storage);
    await expect(runLifecycleOpTool(storage, { action: 'approve', proposal_id: plan.candidates[0].proposal_id }, MEMBER))
      .rejects.toThrow(/仅管理员/);
    await expect(runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: plan.candidates[0].proposal_id,
      approval: { subject: 'u9', approved_at: 1, proposal_hash: 'x' },
    }, MEMBER)).rejects.toThrow(/仅管理员/);
  });

  it('approve → apply 全链路：签名审批、CAS 生效、outbox 落终态', async () => {
    const dir = await tempDir();
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const outbox = new LifecycleOutbox(createFileOutboxIo(join(dir, 'lifecycle-outbox.jsonl')));
    const opts = { outbox, approvalKeyFile: join(dir, 'lifecycle-approval.key') };
    const plan = await planOf(storage);
    const pid = plan.candidates[0].proposal_id;

    const approved = await runLifecycleOpTool(storage, { action: 'approve', proposal_id: pid }, ADMIN, opts) as {
      signature_status: string; approval: { subject: string; approved_at: number; proposal_hash: string; signature: string };
    };
    expect(approved.signature_status).toBe('signed');
    expect(approved.approval.subject).toBe(ADMIN.user_id);
    expect(approved.approval.signature).toMatch(/^[0-9a-f]{64}$/);
    // approve 本身不落盘、不改记忆
    expect(await storage.getMemory('m1')).toMatchObject({ version: 1, confidence: 0.5 });

    const applied = await runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: pid, approval: approved.approval,
    }, ADMIN, opts) as { status: string; version: { before: number; after: number }; outbox_id: string | null };
    expect(applied.status).toBe('applied');
    expect(applied.version).toEqual({ before: 1, after: 2 });
    expect(applied.outbox_id).toBeTruthy();
    expect(await storage.getMemory('m1')).toMatchObject({ version: 2, confidence: 0.45 });
    expect(await outbox.summary()).toMatchObject({ pending: 0, applied: 1 });
  });

  it('载荷被篡改 → 提案哈希不符被拒；目标版本已变 → 提案失效，绝不错改新版本', async () => {
    const dir = await tempDir();
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const opts = { approvalKeyFile: join(dir, 'lifecycle-approval.key') };
    const plan = await planOf(storage);
    const pid = plan.candidates[0].proposal_id;
    const approved = await runLifecycleOpTool(storage, { action: 'approve', proposal_id: pid }, ADMIN, opts) as {
      approval: { subject: string; approved_at: number; proposal_hash: string; signature: string };
    };

    await expect(runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: pid,
      approval: { ...approved.approval, proposal_hash: 'deadbeef' },
    }, ADMIN, opts)).rejects.toThrow(/不一致/);

    await storage.putMemory(reflectMemoryRow({ version: 2, confidence: 0.8 }));
    // S3-3 口径：目标版本已变 → apply 返回 conflict（CAS 冲突可见），绝不错改新版本
    const drifted = await runLifecycleOpTool(storage, { action: 'apply', proposal_id: pid, approval: approved.approval }, ADMIN, opts) as { status: string };
    expect(drifted.status).toBe('conflict');
    expect(await storage.getMemory('m1')).toMatchObject({ version: 2, confidence: 0.8 });
  });

  it('未装配密钥：approve/apply 一律 fail-closed，不生成不可验签的审批', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const plan = await planOf(storage);
    const pid = plan.candidates[0].proposal_id;
    await expect(runLifecycleOpTool(storage, { action: 'approve', proposal_id: pid }, ADMIN))
      .rejects.toThrow(/审批密钥未配置/);
    await expect(runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: pid,
      approval: { subject: ADMIN.user_id, approved_at: 1, proposal_hash: 'x' },
    }, ADMIN)).rejects.toThrow(/审批密钥未配置/);
    expect(await storage.getMemory('m1')).toMatchObject({ version: 1, confidence: 0.5 });
  });

  it('outbox 未装配时如实回 available:false；装配后能看到 pending', async () => {
    const storage = new InMemoryStorage();
    const bare = await runLifecycleOpTool(storage, { action: 'outbox' }, ADMIN) as { available: boolean; reason?: string };
    expect(bare.available).toBe(false);
    expect(bare.reason).toContain('未装配');

    const dir = await tempDir();
    const outbox = new LifecycleOutbox(createFileOutboxIo(join(dir, 'ob.jsonl')));
    await outbox.enqueue({ proposal_id: 'p1', mem_id: 'm1', project_id: 'P1', action: 'trust_adjustment', request_id: 'r1' });
    const withBox = await runLifecycleOpTool(storage, { action: 'outbox' }, ADMIN, { outbox }) as {
      available: boolean; summary: Record<string, number>; pending: Array<{ proposal_id: string }>;
    };
    expect(withBox.available).toBe(true);
    expect(withBox.summary.pending).toBe(1);
    expect(withBox.pending[0].proposal_id).toBe('p1');
  });
});

/** ===== S3 闭环（2026-12-08）：六类候选 + refresh/supersede/revoke 可执行 + 角色矩阵 ===== */
import { reflectionBundle } from './reflectionFixtures.ts';
import { applyLifecycleProposal } from '../lifecycleProposal.ts';
import { approveLifecycleProposal, proposalHash } from '../lifecycleProposal.ts';
import type { ReflectionBundle } from '../reflectionStore.ts';

async function saveBundle(storage: InMemoryStorage, bundle: ReflectionBundle): Promise<void> {
  await storage.reflections.saveReflection(bundle);
}

function evidenceRow(reflection_id: string, mem: { mem_id: string; content: string }, version = 1) {
  return {
    reflection_id, version, ref: `E-${mem.mem_id}`, mem_id: mem.mem_id, layer: 'L2',
    mem_version: version, content_hash: sha256hex(mem.content), excerpt_hash: 'x', score: null, recall_request_id: null,
  };
}

/** F2（2026-12-08）：plan 读口径只保留租户边界 + 他人私有池隔离。
 *  成员令牌默认 scope 只有 P-shared / P-<自己>，旧口径把 general 池（本机主项目 P1）整片过滤，
 *  页面「候选 0」看起来像数据没接通。写路径门禁不变。 */
describe('F2：plan 读口径（租户边界而非令牌项目作用域）', () => {
  it('成员令牌 scope 不含 P1 → plan 仍列出 P1 候选，并回报 filtered_by_scope / scope_rule', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage); // m1 在 P1，2 次不同召回显式拒绝
    const member = { ...MEMBER, scope_project_ids: ['P-shared', 'P-u9'] };
    const plan = await runLifecycleOpTool(storage, { action: 'plan' }, member) as {
      count: number; filtered_by_scope: number; scope_rule: string;
      candidates: Array<{ mem_id: string | null; project_id: string; action: string }>;
    };
    expect(plan.scope_rule).toBe('tenant');
    expect(plan.filtered_by_scope).toBe(0);
    expect(plan.candidates.some((c) => c.mem_id === 'm1' && c.project_id === 'P1')).toBe(true);
  });

  it('他人私有池（P-u2）仍被隔离并计入 filtered_by_scope，不因放宽读口径而泄露', async () => {
    const storage = new InMemoryStorage();
    await storage.createProject({ project_id: 'P-u2', kind: 'user', owner_user_id: 'u2', created_by: 'u2' });
    const others = reflectMemoryRow({ mem_id: 'm_u2', project_id: 'P-u2', content: 'u2 私有池里的记忆。' });
    await storage.putMemory(others);
    for (const recall_id of ['u2-r1', 'u2-r2']) {
      await storage.appendAudit({ request_id: recall_id, action: 'recall', ts: 1, project_id: 'P-u2',
        detail: { mems: ['m_u2'], evidence_objects: [{ mem_id: 'm_u2', version: 1, content_hash: sha256hex(others.content) }] } });
      await recordFeedbackEvent(storage, { recall_id, mem_id: 'm_u2', verdict: 'reject', signal: 'explicit', actor: 'u2', source: 'recall_card' });
    }
    const member = { ...MEMBER, scope_project_ids: ['P-shared', 'P-u9'] };
    const plan = await runLifecycleOpTool(storage, { action: 'plan' }, member) as {
      filtered_by_scope: number; candidates: Array<{ project_id: string }>;
    };
    expect(plan.candidates.some((c) => c.project_id === 'P-u2')).toBe(false);
    expect(plan.filtered_by_scope).toBe(1);
  });

  it('显式传不在作用域的项目 → 写路径语义仍抛错（读请省略 project_id）', async () => {
    const storage = new InMemoryStorage();
    const member = { ...MEMBER, scope_project_ids: ['P-shared', 'P-u9'] };
    await expect(runLifecycleOpTool(storage, { action: 'plan', project_id: 'P1' }, member))
      .rejects.toThrow(/作用域不含项目 P1/);
  });
});

describe('S3：六类候选与派生记录执行', () => {
  it('S3-2 plan 列出六类候选：refresh / supersede / revoke / quarantine / merge / archive，理由风险证据齐全', async () => {
    const storage = new InMemoryStorage();
    const m1 = reflectMemoryRow({ confidence: 0.3 }); // quarantine：2 次显式拒绝 + confidence < 0.4
    const cold = reflectMemoryRow({ mem_id: 'm_cold', content: '冷记忆：早年的临时记录。', decay_class: 'cold' });
    const dup1 = reflectMemoryRow({ mem_id: 'm_dup1', content: '完全重复的一句话。' });
    const dup2 = reflectMemoryRow({ mem_id: 'm_dup2', content: '完全重复的一句话。', created_at: 2 });
    const live = reflectMemoryRow({ mem_id: 'm_live', content: '仍有效的证据行。' });
    for (const m of [m1, cold, dup1, dup2, live]) await storage.putMemory(m);
    // quarantine：2 次显式拒绝 + confidence 0.3（cold 不拒 → 不混入）
    for (const recall_id of ['q1', 'q2']) {
      await storage.appendAudit({ request_id: recall_id, action: 'recall', ts: 1, project_id: 'P1',
        detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: sha256hex(reflectMemoryRow().content) }] } });
      await recordFeedbackEvent(storage, { recall_id, mem_id: 'm1', verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card' });
    }
    // 派生记录：refresh（stale_pending，证据可读）/ supersede（同题新版）/ revoke（证据已死）
    await saveBundle(storage, reflectionBundle({
      reflection: { reflection_id: 'r_stale', project_id: 'P1', status: 'stale_pending', topic_key: null },
      evidence: [evidenceRow('r_stale', live)],
    }));
    await saveBundle(storage, reflectionBundle({
      reflection: { reflection_id: 'r_sup_old', project_id: 'P1', status: 'active', topic_key: 'tk', version: 1 },
      evidence: [evidenceRow('r_sup_old', live)],
    }));
    await saveBundle(storage, reflectionBundle({
      reflection: {
        reflection_id: 'r_sup_new', project_id: 'P1', status: 'active', topic_key: 'tk', version: 2,
        content: '同主题更新版本，内容不同。',
      },
      evidence: [evidenceRow('r_sup_new', live)],
    }));
    await saveBundle(storage, reflectionBundle({
      reflection: { reflection_id: 'r_dead', project_id: 'P1', status: 'active', topic_key: null },
      evidence: [evidenceRow('r_dead', { mem_id: 'm_gone', content: '已删除记忆的旧正文' })],
    }));

    const plan = await runLifecycleOpTool(storage, { action: 'plan' }, ADMIN) as {
      candidates: Array<{ action: string; risk: string; reason: string; target_reflection_id: string | null; proposed_patch: Record<string, unknown>; evidence_count: number }>;
    };
    const actions = plan.candidates.map((c) => c.action);
    for (const a of ['refresh', 'supersede', 'revoke', 'quarantine', 'merge', 'archive']) {
      expect(actions, `缺少 ${a} 候选：${JSON.stringify(actions)}`).toContain(a);
    }
    const sup = plan.candidates.find((c) => c.action === 'supersede')!;
    expect(sup.target_reflection_id).toBe('r_sup_old');
    expect(sup.proposed_patch.superseded_by).toBe('r_sup_new');
    const revoke = plan.candidates.find((c) => c.action === 'revoke')!;
    expect(revoke.risk).toBe('high');
    expect(revoke.reason).toContain('证据已失效');
    for (const c of plan.candidates) expect(c.reason.length).toBeGreaterThan(4);
  });

  it('S3-3 refresh 全链路：approve→apply 复核激活（verified_at 落值），重放 replayed', async () => {
    const dir = await tempDir();
    const storage = new InMemoryStorage();
    const live = reflectMemoryRow({ mem_id: 'm_live', content: '仍有效的证据行。' });
    await storage.putMemory(live);
    await saveBundle(storage, reflectionBundle({
      reflection: { reflection_id: 'r_stale', project_id: 'P1', status: 'stale_pending', topic_key: null, last_verified_at: null },
      evidence: [evidenceRow('r_stale', live)],
    }));
    const opts = { approvalKeyFile: join(dir, 'lifecycle-approval.key') };
    const plan = await runLifecycleOpTool(storage, { action: 'plan' }, ADMIN) as {
      candidates: Array<{ proposal_id: string; action: string; target_reflection_id: string | null }>;
    };
    const cand = plan.candidates.find((c) => c.action === 'refresh')!;
    expect(cand.target_reflection_id).toBe('r_stale');
    const approved = await runLifecycleOpTool(storage, { action: 'approve', proposal_id: cand.proposal_id }, ADMIN, opts) as {
      approval: { subject: string; approved_at: number; proposal_hash: string; signature: string };
    };
    const applied = await runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: cand.proposal_id, approval: approved.approval,
    }, ADMIN, opts) as { status: string; replayed: boolean };
    expect(applied.status).toBe('applied');
    expect(applied.replayed).toBe(false);
    const rec = await storage.reflections.getReflection('r_stale');
    expect(rec?.status).toBe('active');
    expect(rec?.last_verified_at).not.toBeNull();
    // 重放：同 request 再 apply → applied+replayed，不二次改状态
    const again = await runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: cand.proposal_id, approval: approved.approval,
    }, ADMIN, opts) as { status: string; replayed: boolean };
    expect(again).toMatchObject({ status: 'applied', replayed: true });
    const audit = (await storage.queryAudit({ action: 'lifecycle_op' })).filter((a) => a.detail.status === 'applied');
    expect(audit.some((a) => a.detail.after_status === 'active' && a.detail.target === 'reflection')).toBe(true);
  });

  it('S3-3 CAS 冲突可见：审批后状态被并发迁移 → conflict，绝不错改', async () => {
    const dir = await tempDir();
    const storage = new InMemoryStorage();
    const live = reflectMemoryRow({ mem_id: 'm_live', content: '仍有效的证据行。' });
    await storage.putMemory(live);
    await saveBundle(storage, reflectionBundle({
      reflection: { reflection_id: 'r_stale', project_id: 'P1', status: 'stale_pending', topic_key: null },
      evidence: [evidenceRow('r_stale', live)],
    }));
    const opts = { approvalKeyFile: join(dir, 'lifecycle-approval.key') };
    const plan = await runLifecycleOpTool(storage, { action: 'plan' }, ADMIN) as {
      candidates: Array<{ proposal_id: string; action: string }>;
    };
    const cand = plan.candidates.find((c) => c.action === 'refresh')!;
    const approved = await runLifecycleOpTool(storage, { action: 'approve', proposal_id: cand.proposal_id }, ADMIN, opts) as {
      approval: { subject: string; approved_at: number; proposal_hash: string; signature: string };
    };
    // 并发：另一条路径先把记录复活（from=stale_pending 抢先成功）
    expect(await storage.reflections.setReflectionStatus('r_stale', 'active', { now: 5, from: 'stale_pending' })).toBe(true);
    const applied = await runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: cand.proposal_id, approval: approved.approval,
    }, ADMIN, opts) as { status: string };
    expect(applied.status).toBe('conflict');
    const rec = await storage.reflections.getReflection('r_stale');
    expect(rec?.status).toBe('active'); // 未被二次改写
    // 冲突归因可辨：是「目标状态漂移」这一层拦下的，不是深层 CAS 兜底
    const conflictRow = (await storage.queryAudit({ action: 'lifecycle_op' })).find((a) => a.detail?.status === 'conflict');
    expect(conflictRow?.detail?.reason).toBe('refresh_target_status_changed');
    const blocked = (await storage.queryAudit({ action: 'lifecycle_op' })).some((a) => a.detail.status === 'conflict');
    expect(blocked).toBe(true);
  });

  it('S3-3 supersede/revoke 可执行：旧版标 superseded（历史版本保留）/ revoke 后 revoked', async () => {
    const dir = await tempDir();
    const storage = new InMemoryStorage();
    const live = reflectMemoryRow({ mem_id: 'm_live', content: '仍有效的证据行。' });
    await storage.putMemory(live);
    await saveBundle(storage, reflectionBundle({
      reflection: { reflection_id: 'r_old', project_id: 'P1', status: 'active', topic_key: 'tk', version: 1 },
      evidence: [evidenceRow('r_old', live)],
    }));
    await saveBundle(storage, reflectionBundle({
      reflection: {
        reflection_id: 'r_new', project_id: 'P1', status: 'active', topic_key: 'tk', version: 2,
        content: '同主题更新版本。',
      },
      evidence: [evidenceRow('r_new', live)],
    }));
    await saveBundle(storage, reflectionBundle({
      reflection: { reflection_id: 'r_dead', project_id: 'P1', status: 'active', topic_key: null },
      evidence: [evidenceRow('r_dead', { mem_id: 'm_gone', content: '已删除记忆的旧正文' })],
    }));
    const opts = { approvalKeyFile: join(dir, 'lifecycle-approval.key') };
    const plan = await runLifecycleOpTool(storage, { action: 'plan' }, ADMIN) as {
      candidates: Array<{ proposal_id: string; action: string; target_reflection_id: string | null }>;
    };
    for (const action of ['supersede', 'revoke'] as const) {
      const cand = plan.candidates.find((c) => c.action === action)!;
      const approved = await runLifecycleOpTool(storage, { action: 'approve', proposal_id: cand.proposal_id }, ADMIN, opts) as {
        approval: { subject: string; approved_at: number; proposal_hash: string; signature: string };
      };
      const applied = await runLifecycleOpTool(storage, {
        action: 'apply', proposal_id: cand.proposal_id, approval: approved.approval,
      }, ADMIN, opts) as { status: string };
      expect(applied, `${action} 应 applied`).toMatchObject({ status: 'applied' });
    }
    expect((await storage.reflections.getReflection('r_old'))?.status).toBe('superseded');
    expect((await storage.reflections.getReflection('r_old'))?.superseded_by).toBe('r_new');
    expect((await storage.reflections.getReflection('r_dead'))?.status).toBe('revoked');
    // 历史保留：三个记录的版本行都还在
    expect(await storage.reflections.listReflectionVersions('r_old')).toHaveLength(1);
    expect(await storage.reflections.listReflectionVersions('r_new')).toHaveLength(1);
    expect(await storage.reflections.listReflectionVersions('r_dead')).toHaveLength(1);
  });

  it('S3-3 派生库缺省：apply blocked reflection_store_not_available，不假装成功', async () => {
    const storage = new InMemoryStorage();
    const now = 1_000_000;
    const proposal: Parameters<typeof applyLifecycleProposal>[1] = {
      proposal_id: 'prop_x', policy_version: 'lifecycle-v1', stage: 'approved', action: 'refresh',
      project_id: 'P1', mem_id: '', target_reflection_id: 'r_x', target_version: 1, target_content_hash: 'h',
      reason: '测试', observed_at: now, evidence_event_ids: [], risk: 'low', proposed_patch: {},
      approval: { subject: 'u1', approved_at: now },
    };
    // 未装配 reflections 端口的后端：如实 blocked，不抛「不可用」以外的假成功
    const bare = Object.assign(Object.create(Object.getPrototypeOf(storage)), storage) as InMemoryStorage & { reflections?: unknown };
    delete (bare as { reflections?: unknown }).reflections;
    const r = await applyLifecycleProposal(bare as never, proposal, 'u1', now);
    expect(r).toMatchObject({ status: 'blocked' });
    const audit = (await storage.queryAudit({ action: 'lifecycle_op' })).at(-1);
    expect(audit?.detail).toMatchObject({ status: 'blocked', reason: 'reflection_store_not_available' });
    expect(proposalHash(approveLifecycleProposal(proposal, 'u1', now))).toBeTruthy();
  });

  it('S3-6 角色矩阵：私有项目 owner 可审批执行；共享项目成员仅可 plan；他人私有池拒绝', async () => {
    const dir = await tempDir();
    const storage = new InMemoryStorage();
    await storage.createProject({ project_id: 'P-u9', kind: 'user', owner_user_id: 'u9', created_by: 'u9' });
    await storage.createProject({ project_id: 'P-u2', kind: 'user', owner_user_id: 'u2', created_by: 'u2' });
    const own = reflectMemoryRow({ mem_id: 'm_own', project_id: 'P-u9', content: 'u9 私有池里的记忆。' });
    const others = reflectMemoryRow({ mem_id: 'm_u2', project_id: 'P-u2', content: 'u2 私有池里的记忆。' });
    for (const m of [own, others]) {
      await storage.putMemory(m);
      for (const recall_id of [`${m.mem_id}-r1`, `${m.mem_id}-r2`]) {
        await storage.appendAudit({ request_id: recall_id, action: 'recall', ts: 1, project_id: m.project_id,
          detail: { mems: [m.mem_id], evidence_objects: [{ mem_id: m.mem_id, version: 1, content_hash: sha256hex(m.content) }] } });
        await recordFeedbackEvent(storage, { recall_id, mem_id: m.mem_id, verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card' });
      }
    }
    const opts = { approvalKeyFile: join(dir, 'lifecycle-approval.key') };
    const plan = await runLifecycleOpTool(storage, { action: 'plan' }, MEMBER) as {
      candidates: Array<{ proposal_id: string; project_id: string; mem_id: string | null; action: string }>;
    };
    // member 可建议：能看到自己私有池的候选
    const ownCand = plan.candidates.find((c) => c.project_id === 'P-u9' && c.mem_id === 'm_own');
    expect(ownCand).toBeTruthy();
    // owner 审批 + 执行自己的私有池提案 → 全链路成功
    const approved = await runLifecycleOpTool(storage, { action: 'approve', proposal_id: ownCand!.proposal_id }, MEMBER, opts) as {
      approval: { subject: string; approved_at: number; proposal_hash: string; signature: string };
    };
    expect(approved.approval.subject).toBe('u9');
    const applied = await runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: ownCand!.proposal_id, approval: approved.approval,
    }, MEMBER, opts) as { status: string };
    expect(applied.status).toBe('applied');
    // 共享池提案：member 审批被拒（仅管理员或私有项目 owner）
    await rejectedMemory(storage);
    const sharedPlan = await runLifecycleOpTool(storage, { action: 'plan' }, ADMIN) as {
      candidates: Array<{ proposal_id: string; project_id: string; mem_id: string | null }>;
    };
    const shared = sharedPlan.candidates.find((c) => c.project_id === 'P1' && c.mem_id === 'm1');
    expect(shared).toBeTruthy();
    await expect(runLifecycleOpTool(storage, { action: 'approve', proposal_id: shared!.proposal_id }, MEMBER))
      .rejects.toThrow(/仅管理员或私有项目 owner/);
    // 他人私有池：作用域门禁先拦（比 owner 判定更早、不泄露归属细节），同样拒绝
    const u2Cand = sharedPlan.candidates.find((c) => c.project_id === 'P-u2');
    expect(u2Cand).toBeTruthy();
    await expect(runLifecycleOpTool(storage, { action: 'approve', proposal_id: u2Cand!.proposal_id }, MEMBER))
      .rejects.toThrow(/作用域不含项目 P-u2/);
    // admin 不受限
    const adminApproved = await runLifecycleOpTool(storage, { action: 'approve', proposal_id: shared!.proposal_id }, ADMIN, opts) as {
      approval: { subject: string };
    };
    expect(adminApproved.approval.subject).toBe('u1');
  });
});