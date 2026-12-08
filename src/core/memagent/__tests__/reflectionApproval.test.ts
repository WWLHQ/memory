// S2-2：Reflect 写回审批（规格 G05 / §11 S2-2）
// 五类拒绝 + 原子消费 + 幂等账本 + HMAC 验签。
// 纯判定用 InMemoryReflectApprovalStore；SQLite 实现另由 SqliteStorage 单测覆盖。
import { describe, expect, it } from 'vitest';
import {
  REFLECT_APPROVAL_ALG,
  REFLECT_APPROVAL_TTL_MS,
  judgeReflectApproval,
  signReflectApproval,
  type ReflectApprovalRecord,
} from '../reflectionApproval.ts';
import {
  buildReflectionProposal,
  reflectionProposalHash,
  type ReflectionProposal,
} from '../reflectionProposal.ts';
import { InMemoryReflectApprovalStore } from '../storage.ts';
import type { ReflectEvidence } from '../reflectTypes.ts';
import type { ModelInfo } from '../types.ts';

// ── 辅助 ─────────────────────────────────────────────────────────────────────

const KEY = 'test-key-32bytes!@#$%^&*()_+123';
const NOW = 1_000_000;

const model: ModelInfo = { model: 'reflect-test', tier: 'free', price: 0, quota: 0, used: 0 };

function evidence(n: number): ReflectEvidence[] {
  return Array.from({ length: n }, (_, i) => ({
    ref: `E${i + 1}`,
    mem_id: `mem_${i + 1}`,
    layer: 'L1',
    version: 1,
    content_hash: `hash_${i + 1}`,
    excerpt: `第 ${i + 1} 条证据`,
    recall_request_id: 'req_recall',
    score: 0.9 - i * 0.1,
    matched_terms: [],
  }));
}

function makeProposal(patch: Partial<Parameters<typeof buildReflectionProposal>[0]> = {}): ReflectionProposal {
  const r = buildReflectionProposal({
    proposal_id: 'rp_test',
    project_id: 'P1',
    conclusions: [{
      text: '测试结论',
      support: { kind: 'multi_source', method: 'evidence_coverage_v1', evidence_count: 2, contradiction_count: 0, calibrated_probability: null },
      evidence_refs: ['E1', 'E2'],
    }],
    uncertainties: [],
    conflicts: [],
    evidence: evidence(2),
    source_run_id: 'req_run_1',
    model,
    prompt_version: 'reflect.prompt.v1',
    now: NOW,
    ...patch,
  });
  if (!r.ok) throw new Error(`提案构建失败：${(r as any).reason ?? ''}`);
  return r.proposal;
}

function makeRecord(proposal: ReflectionProposal, patch: Partial<ReflectApprovalRecord> = {}): ReflectApprovalRecord {
  const hash = reflectionProposalHash(proposal);
  return {
    ...signReflectApproval(proposal, hash, 'alice', NOW, KEY, {
      approval_id: 'apv_test',
      project_id: 'P1',
      policy_version: 'reflect-proposal-v1',
      action: 'persist_observation',
    }),
    ...patch,
  };
}

// ── signReflectApproval ─────────────────────────────────────────────────────

describe('signReflectApproval', () => {
  it('签发：HMAC 覆盖 hash + subject + issued_at，expires_at = now + TTL', () => {
    const p = makeProposal();
    const hash = reflectionProposalHash(p);
    const rec = signReflectApproval(p, hash, 'alice', NOW, KEY, { approval_id: 'apv_1' });
    expect(rec.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(rec.expires_at).toBe(NOW + REFLECT_APPROVAL_TTL_MS);
    expect(rec.consumed_at).toBeNull();
    expect(rec.consumed_by).toBeNull();
  });

  it('密钥为空 → 抛错', () => {
    const p = makeProposal();
    expect(() => signReflectApproval(p, reflectionProposalHash(p), 'alice', NOW, '')).toThrow('审批签名密钥为空');
  });

  it('主体为空 → 抛错', () => {
    const p = makeProposal();
    expect(() => signReflectApproval(p, reflectionProposalHash(p), '', NOW, KEY)).toThrow('审批主体不能为空');
  });

  it('alg 常量与 REFLECT_APPROVAL_ALG 一致', () => {
    expect(REFLECT_APPROVAL_ALG).toBe('hmac-sha256');
  });
});

// ── judgeReflectApproval ─────────────────────────────────────────────────────

describe('judgeReflectApproval', () => {
  const p = makeProposal();
  const hash = reflectionProposalHash(p);
  const expected = { project_id: 'P1' };

  it('合法记录 → ok=true', () => {
    const rec = makeRecord(p);
    const verdict = judgeReflectApproval(rec, hash, expected, NOW, KEY);
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect(verdict.record.approval_id).toBe(rec.approval_id);
  });

  it('缺审批（record=null）→ APPROVAL_INCOMPLETE', () => {
    const v = judgeReflectApproval(null, hash, expected, NOW, KEY);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_INCOMPLETE');
  });

  it('改载荷（hash 不匹配）→ PROPOSAL_HASH_MISMATCH', () => {
    const rec = makeRecord(p);
    const wrongHash = 'deadbeef'.repeat(8);
    const v = judgeReflectApproval(rec, wrongHash, expected, NOW, KEY);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('PROPOSAL_HASH_MISMATCH');
  });

  it('跨项目 → APPROVAL_FORBIDDEN', () => {
    const rec = makeRecord(p, { project_id: 'P2' });
    const v = judgeReflectApproval(rec, hash, expected, NOW, KEY);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_FORBIDDEN');
  });

  it('他人审批（subject 不符）→ APPROVAL_FORBIDDEN', () => {
    const rec = makeRecord(p);
    const v = judgeReflectApproval(rec, hash, { ...expected, subject: 'bob' }, NOW, KEY);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_FORBIDDEN');
  });

  it('过期（now > expires_at）→ APPROVAL_EXPIRED', () => {
    const rec = makeRecord(p);
    const v = judgeReflectApproval(rec, hash, expected, NOW + REFLECT_APPROVAL_TTL_MS + 1, KEY);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_EXPIRED');
  });

  it('已消费（consumed_at 非 null）→ APPROVAL_CONSUMED', () => {
    const rec = makeRecord(p, { consumed_at: NOW - 1000, consumed_by: 'alice' });
    const v = judgeReflectApproval(rec, hash, expected, NOW, KEY);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_CONSUMED');
  });

  it('签名被篡改 → APPROVAL_SIGNATURE_INVALID', () => {
    const rec = makeRecord(p, { signature: '0'.repeat(64) });
    const v = judgeReflectApproval(rec, hash, expected, NOW, KEY);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_SIGNATURE_INVALID');
  });

  it('签名非 hex → APPROVAL_SIGNATURE_INVALID', () => {
    const rec = makeRecord(p, { signature: 'not-hex' });
    const v = judgeReflectApproval(rec, hash, expected, NOW, KEY);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_SIGNATURE_INVALID');
  });

  it('密钥不匹配 → APPROVAL_SIGNATURE_INVALID', () => {
    const rec = makeRecord(p);
    const v = judgeReflectApproval(rec, hash, expected, NOW, 'wrong-key');
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('APPROVAL_SIGNATURE_INVALID');
  });
});

// ── 原子消费 + 幂等（内存实现）─────────────────────────────────────────────

describe('InMemoryReflectApprovalStore', () => {
  function store() {
    return new InMemoryReflectApprovalStore() as any;
  }

  it('签发：同 id 重复插入不覆盖', async () => {
    const s = store();
    const p = makeProposal();
    const hash = reflectionProposalHash(p);
    const rec1 = signReflectApproval(p, hash, 'alice', NOW, KEY, { approval_id: 'apv_dup' });
    const rec2 = signReflectApproval(p, hash, 'bob', NOW, KEY, { approval_id: 'apv_dup' });
    await s.issueApproval(rec1);
    await s.issueApproval(rec2);
    const got = await s.getApproval('apv_dup');
    expect(got?.subject).toBe('alice'); // 首条胜出
  });

  it('原子消费：并发只有一个赢家', async () => {
    const s = store();
    const p = makeProposal();
    const hash = reflectionProposalHash(p);
    const rec = signReflectApproval(p, hash, 'alice', NOW, KEY, { approval_id: 'apv_claim' });
    await s.issueApproval(rec);
    const [r1, r2] = await Promise.all([
      s.claimApproval('apv_claim', 'agent-A', NOW),
      s.claimApproval('apv_claim', 'agent-B', NOW),
    ]);
    expect(r1 + r2 === 1).toBe(true); // 恰好一个 true
    const claimed = await s.getApproval('apv_claim');
    expect(claimed?.consumed_at).toBe(NOW);
  });

  it('二次消费 → false（已消费）', async () => {
    const s = store();
    const p = makeProposal();
    const hash = reflectionProposalHash(p);
    const rec = signReflectApproval(p, hash, 'alice', NOW, KEY, { approval_id: 'apv_once' });
    await s.issueApproval(rec);
    await s.claimApproval('apv_once', 'agent-A', NOW);
    const again = await s.claimApproval('apv_once', 'agent-A', NOW + 1000);
    expect(again).toBe(false);
  });

  it('幂等账本：同 idem_key 不覆盖首次结果', async () => {
    const s = store();
    const first = {
      idem_key: 'idem_1', approval_id: 'apv_x', reflection_id: 'refl_1',
      request_id: 'req_1', result_json: '{"ok":true}', created_at: NOW,
    };
    const second = { ...first, result_json: '{"ok":false}' };
    await s.recordWrite(first);
    await s.recordWrite(second);
    const got = await s.getWriteResult('idem_1');
    expect(got?.result_json).toBe('{"ok":true}'); // 首次结果
  });

  it('不存在的审批 → getApproval 返回 null，claimApproval 返回 false', async () => {
    const s = store();
    expect(await s.getApproval('apv_nope')).toBeNull();
    expect(await s.claimApproval('apv_nope', 'x', NOW)).toBe(false);
  });
});

// ── 集成：提案 → 签发 → 判定 → 改载荷后拒绝 ───────────────────────────────

describe('提案 + 审批 端到端', () => {
  it('同提案同 hash → 合法；改正文 → hash 变 → 拒绝', () => {
    const p = makeProposal();
    const hash1 = reflectionProposalHash(p);
    const rec = makeRecord(p);

    // 合法
    expect(judgeReflectApproval(rec, hash1, { project_id: 'P1' }, NOW, KEY).ok).toBe(true);

    // 改正文 → 新 hash → 载荷不匹配
    const p2 = makeProposal({ content: '改过的正文' });
    const hash2 = reflectionProposalHash(p2);
    const v = judgeReflectApproval(rec, hash2, { project_id: 'P1' }, NOW, KEY);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('PROPOSAL_HASH_MISMATCH');
  });

  it('TTL 边界：now === expires_at → 仍合法；now = expires_at + 1 → 过期', () => {
    const p = makeProposal();
    const hash = reflectionProposalHash(p);
    const rec = signReflectApproval(p, hash, 'alice', NOW, KEY, { approval_id: 'apv_ttl' });
    const boundary = judgeReflectApproval(rec, hash, { project_id: 'P1' }, rec.expires_at, KEY);
    expect(boundary.ok).toBe(true);
    const past = judgeReflectApproval(rec, hash, { project_id: 'P1' }, rec.expires_at + 1, KEY);
    expect(past.ok).toBe(false);
    if (!past.ok) expect(past.code).toBe('APPROVAL_EXPIRED');
  });
});
