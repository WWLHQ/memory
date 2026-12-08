// S2-1：写回提案生成（规格 G04 / §11 S2-1）
// 门槛：≥2 独立证据 / 无未决冲突 / 主题不重复 / 正文非空；dry-run 零写入。
import { describe, expect, it } from 'vitest';
import {
  buildReflectionProposal,
  MIN_PROPOSAL_EVIDENCE,
  REFLECT_PROPOSAL_POLICY_VERSION,
  reflectionProposalHash,
  type ReflectionProposalInput,
} from '../reflectionProposal.ts';
import type { ReflectEvidence } from '../reflectTypes.ts';
import type { ModelInfo } from '../types.ts';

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

function input(patch: Partial<ReflectionProposalInput> = {}): ReflectionProposalInput {
  return {
    proposal_id: 'rp_1',
    project_id: 'P1',
    conclusions: [{
      text: '结论 A',
      support: { kind: 'multi_source', method: 'evidence_coverage_v1', evidence_count: 2, contradiction_count: 0, calibrated_probability: null },
      evidence_refs: ['E1', 'E2'],
    }],
    uncertainties: [],
    conflicts: [],
    evidence: evidence(3),
    source_run_id: 'req_run',
    model,
    prompt_version: 'reflect.prompt.v1',
    now: 1000,
    ...patch,
  };
}

describe('buildReflectionProposal', () => {
  it('门槛满足时产出候选：证据四元组落全、approval 恒 null（未审批）', () => {
    const r = buildReflectionProposal(input());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = r.proposal;
    expect(p.policy_version).toBe(REFLECT_PROPOSAL_POLICY_VERSION);
    expect(p.kind).toBe('observation');
    expect(p.approval).toBeNull();
    expect(p.evidence).toHaveLength(3);
    expect(p.evidence[0]).toMatchObject({
      ref: 'E1', mem_id: 'mem_1', layer: 'L1', mem_version: 1, content_hash: 'hash_1',
    });
    expect(p.source_run_id).toBe('req_run');
    expect(p.inference_marked).toBe(false);
    expect(p.risk).toBe('low');
  });

  it('少于 2 条独立证据（含同 mem 多版本）拒绝', () => {
    const same = [
      evidence(1)[0],
      { ...evidence(1)[0], version: 2 },
    ];
    const r = buildReflectionProposal(input({ evidence: same }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('INSUFFICIENT_EVIDENCE');
    expect(MIN_PROPOSAL_EVIDENCE).toBe(2);
  });

  it('未决冲突拒绝；可能随时间解决则放行（冲突不算推断）', () => {
    const unresolved = input({
      conflicts: [{ topic: 'T', positions: [{ text: 'p', evidence_refs: ['E1'] }], resolution: 'unresolved' }],
    });
    const ru = buildReflectionProposal(unresolved);
    expect(ru.ok).toBe(false);
    if (!ru.ok) expect(ru.code).toBe('CONFLICTING_EVIDENCE');
    const timeDep = input({
      conflicts: [{ topic: 'T', positions: [{ text: 'p', evidence_refs: ['E1'] }], resolution: 'possibly_time_dependent' }],
    });
    expect(buildReflectionProposal(timeDep).ok).toBe(true);
  });

  it('主题重复（existing 命中）拒绝，引导走 supersede', () => {
    const r = buildReflectionProposal(input({ topic_key: 'k', existing_topic_keys: ['k'] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('TOPIC_DUPLICATE');
  });

  it('推断类结论显式标注 inference_marked=true 且 risk=high', () => {
    const r = buildReflectionProposal(input({
      conclusions: [{
        text: '推断', support: { kind: 'inference', method: 'evidence_coverage_v1', evidence_count: 2, contradiction_count: 0, calibrated_probability: null }, evidence_refs: ['E1', 'E2'],
      }],
    }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.proposal.inference_marked).toBe(true);
      expect(r.proposal.risk).toBe('high');
    }
  });

  it('正文为空且有结论正文时兜底用结论，不编造', () => {
    const r = buildReflectionProposal(input({ content: undefined }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.proposal.content).toBe('结论 A');
  });

  it('正文与结论全空拒绝（不落空记录）', () => {
    const r = buildReflectionProposal(input({ content: '  ', conclusions: [] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('EMPTY_CONTENT');
  });
});

describe('reflectionProposalHash', () => {
  it('覆盖正文/证据/源run/策略版本，改任一即变；不覆盖 approval（本文件 approval 恒 null）', () => {
    const base = input();
    const a = buildReflectionProposal(base);
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    const h0 = reflectionProposalHash(a.proposal);
    const b = buildReflectionProposal(input({ ...base, content: '改正文' }));
    const c = buildReflectionProposal(input({ ...base, evidence: [...base.evidence, evidence(1)[0]] }));
    const d = buildReflectionProposal(input({ ...base, source_run_id: 'other' }));
    if (!b.ok || !c.ok || !d.ok) throw new Error('预期成功');
    expect(reflectionProposalHash(b.proposal)).not.toBe(h0);
    expect(reflectionProposalHash(c.proposal)).not.toBe(h0);
    expect(reflectionProposalHash(d.proposal)).not.toBe(h0);
  });

  it('同输入重算稳定（幂等）', () => {
    const a = buildReflectionProposal(input());
    const b = buildReflectionProposal(input());
    if (!a.ok || !b.ok) throw new Error('预期成功');
    expect(reflectionProposalHash(a.proposal)).toBe(reflectionProposalHash(b.proposal));
  });
});
