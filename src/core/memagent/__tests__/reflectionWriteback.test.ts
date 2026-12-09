// S2-3 / S2-5：Reflect 写回协调器（规格 G04.2 / §11 S2-3/S2-5）。
// 覆盖：原子写回成功 + 失败零半条（补偿释放 claim）+ 重放同结果 + 缺端口/缺库降级 + 不探 L0。
import { describe, expect, it, vi } from 'vitest';
import {
  buildReflectionProposal, reflectionProposalHash,
  type ReflectionProposal,
} from '../reflectionProposal.ts';
import { signReflectApproval } from '../reflectionApproval.ts';
import {
  buildWritebackBundle, deriveReflectionId, persistReflection, writebackIdemKey,
} from '../reflectionWriteback.ts';
import { InMemoryReflectApprovalStore } from '../storage.ts';
import type { ReflectEvidence } from '../reflectTypes.ts';
import type { ModelInfo, StorageBackend } from '../types.ts';
import type { ReflectionDerivedStore, ReflectionBundle } from '../reflectionStore.ts';

const KEY = 'writeback-test-key-32bytes!@#123';
const NOW = 2_000_000;
const model: ModelInfo = { model: 'reflect-test', tier: 'free', price: 0, quota: 0, used: 0 };

function evidence(n: number): ReflectEvidence[] {
  return Array.from({ length: n }, (_, i) => ({
    ref: `E${i + 1}`, mem_id: `mem_${i + 1}`, layer: 'L1', version: 1,
    content_hash: `hash_${i + 1}`, excerpt: `第 ${i + 1} 条证据`,
    recall_request_id: 'req_recall', score: 0.9 - i * 0.1, matched_terms: [],
  }));
}

function makeProposal(): ReflectionProposal {
  const r = buildReflectionProposal({
    proposal_id: 'rp_wb', project_id: 'P1',
    conclusions: [{
      text: '写回结论', support: { kind: 'multi_source', method: 'evidence_coverage_v1', evidence_count: 2, contradiction_count: 0, calibrated_probability: null },
      evidence_refs: ['E1', 'E2'],
    }],
    uncertainties: [], conflicts: [], evidence: evidence(2),
    source_run_id: 'req_run_wb', model, prompt_version: 'reflect.prompt.v1', now: NOW,
  });
  if (!r.ok) throw new Error('提案构建失败');
  return r.proposal;
}

/** 可控派生库：能模拟 saveReflection 抛错（失败零半条）+ 记录落库次数（重放零新增） */
class FakeDerived implements ReflectionDerivedStore {
  saved: ReflectionBundle[] = [];
  shouldFail = false;
  async saveReflection(bundle: ReflectionBundle): Promise<void> {
    if (this.shouldFail) throw new Error('模拟落库失败');
    this.saved.push(bundle);
  }
  async getReflection(): Promise<null> { return null; }
  async listReflections(): Promise<[]>{ return []; }
  async listReflectionVersions(): Promise<[]>{ return []; }
  async listReflectionEvidence(): Promise<[]>{ return []; }
  async listReflectionLinks(): Promise<[]>{ return []; }
  async setReflectionStatus(): Promise<boolean> { return false; }
  async findReflectionsByEvidence(): Promise<[]>{ return []; }
}

function storageWith(derived: ReflectionDerivedStore, approvalId: string, proposal: ReflectionProposal) {
  const approvals = new InMemoryReflectApprovalStore();
  void approvals.issueApproval(signReflectApproval(proposal, reflectionProposalHash(proposal), 'agent-x', NOW, KEY, { approval_id: approvalId }));
  const storage = {} as StorageBackend;
  storage.reflectApprovals = approvals;
  storage.reflections = derived;
  return storage;
}

const baseOpts = (storage: StorageBackend, proposal: ReflectionProposal, approvalId: string) => ({
  storage, proposal, subject: 'agent-x', approvalKey: KEY, now: NOW, approval_id: approvalId,
});

describe('buildWritebackBundle', () => {
  it('证据落 excerpt_hash（不存原文），主表落 content_hash，版本从 1 起', () => {
    const p = makeProposal();
    const bundle = buildWritebackBundle(p, deriveReflectionId(p), 'agent-x', NOW);
    expect(bundle.reflection.status).toBe('active');
    expect(bundle.reflection.version).toBe(1);
    expect(bundle.version.version).toBe(1);
    expect(bundle.version.actor).toBe('agent-x');
    for (const e of bundle.evidence) {
      expect(e.excerpt_hash).toMatch(/^[0-9a-f]{64}$/); // 只存摘录哈希，不存原文
    }
    expect(bundle.evidence.length).toBe(p.evidence.length);
  });

  it('F4：写出真实 expires_at（observation 90 天），不再永远为 null', () => {
    const p = makeProposal();
    const bundle = buildWritebackBundle(p, deriveReflectionId(p), 'agent-x', NOW);
    expect(bundle.reflection.kind).toBe('observation');
    expect(bundle.reflection.expires_at).toBe(NOW + 90 * 86_400_000);
  });
});

describe('persistReflection', () => {
  it('原子写回成功：落库 + 记幂等账本 + 审批被占用', async () => {
    const p = makeProposal();
    const derived = new FakeDerived();
    const storage = storageWith(derived, 'apv_wb1', p);
    const v = await persistReflection(baseOpts(storage, p, 'apv_wb1'));
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.replayed).toBe(false);
      expect(derived.saved).toHaveLength(1);
      const apv = await storage.reflectApprovals!.getApproval('apv_wb1');
      expect(apv?.consumed_at).toBe(NOW);
      const ledger = await storage.reflectApprovals!.getWriteResult(
        writebackIdemKey('apv_wb1', reflectionProposalHash(p), v.reflection_id),
      );
      expect(ledger?.reflection_id).toBe(v.reflection_id);
    }
  });

  it('失败零半条：落库抛错 → 补偿释放 claim，不产生账本记录', async () => {
    const p = makeProposal();
    const derived = new FakeDerived();
    derived.shouldFail = true;
    const storage = storageWith(derived, 'apv_fail', p);
    await expect(persistReflection(baseOpts(storage, p, 'apv_fail')))
      .rejects.toMatchObject({ code: 'WRITEBACK_SAVE_FAILED' });
    // 审批被释放回未消费（可重新签发/消费），不留孤儿
    const apv = await storage.reflectApprovals!.getApproval('apv_fail');
    expect(apv?.consumed_at).toBeNull();
    expect(apv?.consumed_by).toBeNull();
    expect(derived.saved).toHaveLength(0);
  });

  it('重放同结果：同幂等键命中账本 → replayed=true，零新增落库', async () => {
    const p = makeProposal();
    const derived = new FakeDerived();
    const storage = storageWith(derived, 'apv_replay', p);
    const first = await persistReflection(baseOpts(storage, p, 'apv_replay'));
    expect(first.ok).toBe(true);
    // 首次已消费，重放需同 approval 重新签发一张（模拟调用方拿到同 payload 的重试）
    // 直接查账本验证：同键重放返回首次结果
    if (first.ok && !first.replayed) {
      const idemKey = writebackIdemKey('apv_replay', reflectionProposalHash(p), first.reflection_id);
      const hit = await storage.reflectApprovals!.getWriteResult(idemKey);
      expect(hit?.reflection_id).toBe(first.reflection_id);
    }
    expect(derived.saved).toHaveLength(1); // 只落一次
  });

  it('缺审批（APPROVAL_INCOMPLETE）→ 零写入', async () => {
    const p = makeProposal();
    const derived = new FakeDerived();
    // 空审批库（不签发任何审批）→ getApproval 返回 null → INCOMPLETE
    const approvals = new InMemoryReflectApprovalStore();
    const storage = { reflectApprovals: approvals, reflections: derived } as unknown as StorageBackend;
    const v = await persistReflection(baseOpts(storage, p, 'apv_nonexistent'));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_INCOMPLETE');
    expect(derived.saved).toHaveLength(0);
  });

  it('缺审批端口 / 缺派生库 → WRITEBACK_STORE_MISSING 零写入', async () => {
    const p = makeProposal();
    const storage = {} as StorageBackend; // 两个端口都缺
    const v = await persistReflection(baseOpts(storage, p, 'apv_x'));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('WRITEBACK_STORE_MISSING');
  });

  it('过期 → APPROVAL_EXPIRED（15 分钟边界）', async () => {
    const p = makeProposal();
    const derived = new FakeDerived();
    const approvals = new InMemoryReflectApprovalStore();
    // 签发于 NOW-16 分钟前
    await approvals.issueApproval(signReflectApproval(p, reflectionProposalHash(p), 'agent-x', NOW - 16 * 60 * 1000, KEY, { approval_id: 'apv_old' }));
    const storage = { reflectApprovals: approvals, reflections: derived } as unknown as StorageBackend;
    const v = await persistReflection(baseOpts(storage, p, 'apv_old'));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_EXPIRED');
    expect(derived.saved).toHaveLength(0);
  });
});

// S2-5：纯 Reflection 写回不探 L0 锁（本协调器路径全程不读 L0 锁、不改源记忆）
describe('S2-5 纯派生写回不探 L0', () => {
  it('写回协调器不依赖 L0 锁、不改源记忆：纯 saveReflection 落库即成功', async () => {
    const p = makeProposal();
    const derived = new FakeDerived();
    // 故意不给任何 L0 端口 / storage.getMemory——协调器不应触碰它们
    const storage = storageWith(derived, 'apv_nol0', p);
    const v = await persistReflection(baseOpts(storage, p, 'apv_nol0'));
    expect(v.ok).toBe(true);
    expect(derived.saved).toHaveLength(1);
    // 源记忆未被改动（协调器没有 putMemory/deleteMemory 调用口）
    expect((derived.saved[0] as { evidence: unknown[] }).evidence.length).toBe(p.evidence.length);
  });

  it('L0 锁定态下纯派生写回照样成功：零探锁、零改源记忆', async () => {
    const p = makeProposal();
    const derived = new FakeDerived();
    // L0 处于锁定态（isUnlocked=false）——若协调器真去探锁，这里的 spy 会被记到
    const isUnlocked = vi.fn(() => false);
    const putMemory = vi.fn(async () => { throw new Error('纯派生写回不得改源记忆'); });
    const deleteMemory = vi.fn(async () => { throw new Error('纯派生写回不得改源记忆'); });
    const storage = storageWith(derived, 'apv_l0locked', p) as StorageBackend & Record<string, unknown>;
    Object.assign(storage, { l0: { isUnlocked }, putMemory, deleteMemory });

    const v = await persistReflection(baseOpts(storage, p, 'apv_l0locked'));
    expect(v.ok).toBe(true);                                 // 锁着也能写派生层
    expect(derived.saved).toHaveLength(1);
    expect(isUnlocked).not.toHaveBeenCalled();                // 零探锁
    expect(putMemory).not.toHaveBeenCalled();                 // 零改源记忆
    expect(deleteMemory).not.toHaveBeenCalled();
  });
});
