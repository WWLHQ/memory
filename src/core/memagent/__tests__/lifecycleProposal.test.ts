import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { reflectMemoryRow } from './reflectionFixtures.ts';
import { sha256hex } from '../sync.ts';
import { recordFeedbackEvent } from '../reflectionFeedback.ts';
import {
  approveLifecycleProposal, applyLifecycleProposal, buildLifecycleProposals, propagateReflectionStaleness,
} from '../lifecycleProposal.ts';

async function rejectedMemory(storage: InMemoryStorage, overrides = {}) {
  await storage.putMemory(reflectMemoryRow({ confidence: 0.5, ...overrides }));
  for (const recall_id of ['r1', 'r2']) {
    await storage.appendAudit({ request_id: recall_id, action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: sha256hex(reflectMemoryRow(overrides).content) }] } });
    await recordFeedbackEvent(storage, { recall_id, mem_id: 'm1', verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card' });
  }
}

describe('R9/R10 净化生长与生命周期', () => {
  it('两次不同召回的显式 reject 才产生候选；dry-run 零写入', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const before = await storage.getMemory('m1');
    const audits = await storage.queryAudit({});
    const proposals = buildLifecycleProposals([before!], audits, 10);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ stage: 'candidate', risk: 'low', proposed_patch: { confidence: 0.45 } });
    expect(await storage.getMemory('m1')).toEqual(before);
    expect(await storage.queryAudit({})).toHaveLength(audits.length);
  });

  it('隐式 reject 不可能进入事件；单次显式 reject 不产生候选', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit({ request_id: 'r1', action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: sha256hex(reflectMemoryRow().content) }] } });
    await recordFeedbackEvent(storage, { recall_id: 'r1', mem_id: 'm1', verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card' });
    expect(buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10)).toHaveLength(0);
  });

  it('自动回显反馈净负 → 只出生命周期候选，不自动执行（P2）', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow({ confidence: 0.5 }));
    const before = await storage.getMemory('m1');
    await storage.appendAudit({
      request_id: 'r9', action: 'auto_feedback_decision', ts: 5, project_id: 'P1',
      detail: { mem_id: 'm1', decision: 'candidate', score: -3, signals: { S7: { count: 1, weighted: -3 } } },
    });
    const proposals = buildLifecycleProposals([before!], await storage.queryAudit({}), 10);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ stage: 'candidate', action: 'trust_adjustment', proposed_patch: { confidence: 0.45 } });
    expect(proposals[0].reason).toContain('自动回显反馈净负');
    // 只读演算：记忆一字未改
    expect(await storage.getMemory('m1')).toEqual(before);
  });

  it('locked/pinned 提案 blocked，执行拒绝且状态不变', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage, { locked: true, pinned: true });
    const before = await storage.getMemory('m1');
    const [proposal] = buildLifecycleProposals([before!], await storage.queryAudit({}), 10);
    expect(proposal.stage).toBe('blocked');
    expect(() => approveLifecycleProposal(proposal, 'u1', 10)).toThrow();
    expect(await storage.getMemory('m1')).toEqual(before);
  });

  it('伪造已审批提案也不能绕过 locked/pinned 执行护栏', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage, { locked: true });
    const before = await storage.getMemory('m1');
    const proposal = { ...buildLifecycleProposals([before!], await storage.queryAudit({}), 10)[0],
      stage: 'approved' as const, risk: 'high' as const, approval: { subject: 'u1', approved_at: 10 } };
    expect((await applyLifecycleProposal(storage, proposal, 'u1', 12)).status).toBe('blocked');
    expect(await storage.getMemory('m1')).toEqual(before);
  });

  it('审批主体与执行者必须一致，CAS 成功后版本与审计同步变化', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const [proposal] = buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10);
    const approved = approveLifecycleProposal(proposal, 'u1', 10);
    expect((await applyLifecycleProposal(storage, approved, 'u2', 11)).status).toBe('blocked');
    const result = await applyLifecycleProposal(storage, approved, 'u1', 12);
    expect(result.status).toBe('applied');
    expect(await storage.getMemory('m1')).toMatchObject({ version: 2, confidence: 0.45 });
    expect((await storage.queryAudit({ action: 'lifecycle_op' })).at(-1)?.detail).toMatchObject({ status: 'applied', before_version: 1, after_version: 2 });
  });

  it('同一提案重放返回首次结果，不重复推进版本', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const [proposal] = buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10);
    const approved = approveLifecycleProposal(proposal, 'u1', 10);
    expect((await applyLifecycleProposal(storage, approved, 'u1', 12)).status).toBe('applied');
    expect(await applyLifecycleProposal(storage, approved, 'u1', 99)).toMatchObject({ status: 'applied', replayed: true });
    expect(await storage.getMemory('m1')).toMatchObject({ version: 2, confidence: 0.45 });
    expect(await storage.queryAudit({ action: 'lifecycle_op' })).toHaveLength(1);
  });

  it('审批后目标版本变化 → conflict，绝不覆盖新版本', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const [proposal] = buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10);
    const approved = approveLifecycleProposal(proposal, 'u1', 10);
    await storage.putMemory(reflectMemoryRow({ version: 2, confidence: 0.8 }));
    expect((await applyLifecycleProposal(storage, approved, 'u1', 12)).status).toBe('conflict');
    expect(await storage.getMemory('m1')).toMatchObject({ version: 2, confidence: 0.8 });
  });

  it('审计写失败回滚记忆，返回 rolled_back', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const [proposal] = buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10);
    const approved = approveLifecycleProposal(proposal, 'u1', 10);
    const originalAppend = storage.appendAudit.bind(storage);
    let calls = 0;
    storage.appendAudit = async (audit) => {
      calls += 1;
      if (calls === 1) throw new Error('disk full');
      return originalAppend(audit);
    };
    const result = await applyLifecycleProposal(storage, approved, 'u1', 12);
    expect(result.status).toBe('rolled_back');
    expect(await storage.getMemory('m1')).toMatchObject({ version: 1, confidence: 0.5 });
  });

  it('未实现 CAS 的后端拒绝执行，不退化为盲写', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const [proposal] = buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10);
    const approved = approveLifecycleProposal(proposal, 'u1', 10);
    Object.defineProperty(storage, 'compareAndSwapMemory', { value: undefined });
    expect((await applyLifecycleProposal(storage, approved, 'u1', 12)).status).toBe('blocked');
    expect(await storage.getMemory('m1')).toMatchObject({ version: 1 });
  });

  it('源证据哈希变化只传播 stale_pending，不自动复活或改写记录', () => {
    const records = [{ reflection_id: 'rf1', project_id: 'P1', status: 'active' as const,
      evidence: [{ mem_id: 'm1', content_hash: 'old' }] }];
    expect(propagateReflectionStaleness(records, [{ mem_id: 'm1', content_hash: 'new' }], 100))
      .toEqual([{ record: records[0], status: 'stale_pending', as_of: 100 }]);
    expect(records[0].status).toBe('active');
  });
});
