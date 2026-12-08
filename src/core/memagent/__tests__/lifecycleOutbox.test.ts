import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { reflectMemoryRow } from './reflectionFixtures.ts';
import { sha256hex } from '../sync.ts';
import { recordFeedbackEvent } from '../reflectionFeedback.ts';
import {
  approveLifecycleProposal, applyLifecycleProposal, buildLifecycleProposals, proposalHash,
} from '../lifecycleProposal.ts';
import { signApproval, verifyApprovalSignature } from '../lifecycleApproval.ts';
import { LifecycleOutbox, reconcilePendingOnRestart } from '../lifecycleOutbox.ts';

function memIo(initial = '') {
  let text = initial;
  return {
    io: { read: async () => text, write: async (t: string) => { text = t; } },
    get text() { return text; },
  };
}

async function rejectedMemory(storage: InMemoryStorage) {
  await storage.putMemory(reflectMemoryRow({ confidence: 0.5 }));
  for (const recall_id of ['r1', 'r2']) {
    await storage.appendAudit({ request_id: recall_id, action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: sha256hex(reflectMemoryRow().content) }] } });
    await recordFeedbackEvent(storage, { recall_id, mem_id: 'm1', verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card' });
  }
}

describe('T5 outbox：持久化与重放', () => {
  it('enqueue 幂等：同提案重复登记不新增副本', async () => {
    const h = memIo();
    const box = new LifecycleOutbox(h.io, () => 100);
    const a = await box.enqueue({ proposal_id: 'p1', mem_id: 'm1', project_id: 'P1', action: 'trust_adjustment', request_id: 'req1' });
    const b = await box.enqueue({ proposal_id: 'p1', mem_id: 'm1', project_id: 'P1', action: 'trust_adjustment', request_id: 'req1' });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(await box.list()).toHaveLength(1);
    expect(h.text.trim().split('\n')).toHaveLength(1);
  });

  it('settle 只前进一次：终态不被 pending 覆盖，计数可核算', async () => {
    const h = memIo();
    const box = new LifecycleOutbox(h.io, () => 100);
    await box.enqueue({ proposal_id: 'p1', mem_id: 'm1', project_id: 'P1', action: 'quarantine', request_id: 'req1' });
    expect(await box.settle('p1', 'applied')).toMatchObject({ status: 'applied', attempts: 1 });
    expect(await box.settle('p1', 'pending')).toMatchObject({ status: 'applied', attempts: 1 });
    expect(await box.summary()).toMatchObject({ pending: 0, applied: 1 });
  });

  it('重启后 pending 可重放；exec 抛错保持 pending 并记录 attempts', async () => {
    const h = memIo();
    const box = new LifecycleOutbox(h.io, () => 100);
    await box.enqueue({ proposal_id: 'p1', mem_id: 'm1', project_id: 'P1', action: 'trust_adjustment', request_id: 'r1' });
    await box.enqueue({ proposal_id: 'p2', mem_id: 'm2', project_id: 'P1', action: 'trust_adjustment', request_id: 'r2' });
    const reopened = new LifecycleOutbox(h.io, () => 200);
    const r = await reopened.replayPending(async (entry) => {
      if (entry.proposal_id === 'p2') throw new Error('cas_timeout');
      return { status: 'applied' as const, reason: 'ok' };
    });
    expect(r).toEqual({ processed: 1, failed: 1 });
    const byId = new Map((await reopened.list()).map((e) => [e.proposal_id, e]));
    expect(byId.get('p1')).toMatchObject({ status: 'applied' });
    expect(byId.get('p2')).toMatchObject({ status: 'pending', attempts: 1, reason: 'cas_timeout' });
  });

  it('malformed 行被跳过而不是让整份 outbox 读不出来', async () => {
    const h = memIo('{not json\n');
    const box = new LifecycleOutbox(h.io);
    expect(await box.list()).toEqual([]);
    expect(h.text).toBe('{not json\n');
  });
});

describe('T5 审批签名：载荷绑定与门禁', () => {
  const key = 'test-key-0123456789';

  it('签名绑定提案哈希与审批人/时间：改补丁或改审批人都验不过', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const [proposal] = buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10);
    const sig = signApproval(proposal, 'u1', 10, key);
    const approved = approveLifecycleProposal(proposal, 'u1', 10, sig);
    expect(verifyApprovalSignature(approved, key)).toEqual({ ok: true });
    expect(verifyApprovalSignature(approved, 'other-key')).toMatchObject({ ok: false, reason: 'signature_mismatch' });
    const tampered = { ...approved, proposed_patch: { confidence: 0.01 } };
    expect(verifyApprovalSignature(tampered, key)).toMatchObject({ ok: false, reason: 'proposal_hash_mismatch' });
    const reSubject = { ...approved, approval: { ...approved.approval!, subject: 'u2' } };
    expect(verifyApprovalSignature(reSubject, key)).toMatchObject({ ok: false, reason: 'signature_mismatch' });
  });

  it('approve 时签名载荷与提案不一致直接抛错', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const [proposal] = buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10);
    expect(() => approveLifecycleProposal(proposal, 'u1', 10, { proposal_hash: 'deadbeef', signature: 'x' })).toThrow();
  });

  it('requireSignature：无签名 / 无验签器一律 blocked，记忆零改动', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const [proposal] = buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10);
    const unsigned = approveLifecycleProposal(proposal, 'u1', 10);
    expect((await applyLifecycleProposal(storage, unsigned, 'u1', 11, { requireSignature: true })).status).toBe('blocked');
    const signed = approveLifecycleProposal(proposal, 'u1', 10, signApproval(proposal, 'u1', 10, key));
    expect((await applyLifecycleProposal(storage, signed, 'u1', 11, {
      requireSignature: true, verifyApproval: (p) => verifyApprovalSignature(p, key),
    })).status).toBe('applied');
    expect(await storage.getMemory('m1')).toMatchObject({ version: 2, confidence: 0.45 });
  });

  it('proposalHash 只覆盖提案内容：stage/approval 变化不改哈希', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const [proposal] = buildLifecycleProposals([(await storage.getMemory('m1'))!], await storage.queryAudit({}), 10);
    const approved = approveLifecycleProposal(proposal, 'u1', 10);
    expect(proposalHash(approved)).toBe(proposalHash(proposal));
  });
});

describe('S3-4 重启对账：pending 可见、失败不吞', () => {
  const enqueuePending = async (box: LifecycleOutbox) => {
    await box.enqueue({ proposal_id: 'p1', mem_id: 'm1', project_id: 'P1', action: 'trust_adjustment', request_id: 'req1' });
  };

  it('审计可证已 applied → 落 applied，不再留僵尸 pending', async () => {
    const h = memIo();
    const box = new LifecycleOutbox(h.io, () => 100);
    await enqueuePending(box);
    const r = await reconcilePendingOnRestart(box, async (e) => e.proposal_id === 'p1');
    expect(r).toEqual({ processed: 1, failed: 0, resumed: 0 });
    expect((await box.list())[0]).toMatchObject({ status: 'applied', reason: 'restart_reconciled_applied' });
  });

  it('无法证明执行 → 保持 pending 并记原因与尝试次数，不静默丢弃', async () => {
    const h = memIo();
    const box = new LifecycleOutbox(h.io, () => 100);
    await enqueuePending(box);
    const r = await reconcilePendingOnRestart(box, async () => false);
    expect(r).toEqual({ processed: 1, failed: 0, resumed: 1 });
    expect((await box.pending())[0]).toMatchObject({
      status: 'pending', attempts: 1, reason: 'restart_pending_requires_manual_reapply',
    });
  });

  it('终态条目不被对账改写', async () => {
    const h = memIo();
    const box = new LifecycleOutbox(h.io, () => 100);
    await enqueuePending(box);
    await box.settle('p1', 'blocked', 'protected_memory');
    const r = await reconcilePendingOnRestart(box, async () => true);
    expect(r).toEqual({ processed: 0, failed: 0, resumed: 0 });
    expect((await box.list())[0]).toMatchObject({ status: 'blocked', reason: 'protected_memory', attempts: 1 });
  });
});
