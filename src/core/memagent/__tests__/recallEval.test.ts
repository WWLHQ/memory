// M2：召回权重离线评估（NDCG@k / 配对符号检验 / 护栏 / 弱标签分离 / 只读不改账）。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EVAL_K, MAX_GUARD_RISE, MIN_NDCG_GAIN, SIGN_TEST_P,
  decideOutcome, evaluateRecallWeights, guardCheck, ndcgAtK, rankIds, rescoreRow,
  samplesFromAudits, signTestP, type EvalSample,
} from '../evolution/recallEval.ts';
import type { MemDetailRow } from '../forgetting.ts';
import { LEGACY_SCORE_SHAPE, type RecallWeights } from '../../../shared/growthConfig.ts';
import { InMemoryStorage } from '../storage.ts';
import type { AuditRecord } from '../types.ts';

const row = (id: string, rel: number, f: number, imp: number, conf: number, boost: number): MemDetailRow =>
  [id, rel, f, imp, conf, boost];

describe('M2-1：同批 mems_detail 两套权重重排（可手算复现）', () => {
  // 5 条已知分量：只有 freshness / boost 拉开差异，便于手算
  const rows: MemDetailRow[] = [
    row('a', 0.9, 0.1, 0.5, 0.5, 0.0),
    row('b', 0.9, 0.5, 0.5, 0.5, 0.0),
    row('c', 0.9, 0.9, 0.5, 0.5, 0.0),
    row('d', 0.9, 0.5, 0.5, 0.5, 1.0),
    row('e', 0.9, 0.5, 0.5, 0.5, 0.5),
  ];
  const wFrom: RecallWeights = { w_f: 0.5, w_i: 0.2, w_c: 0.2, w_a: 0.1 };
  const wTo: RecallWeights = { w_f: 0.1, w_i: 0.2, w_c: 0.2, w_a: 0.5 };

  // 只用权重做变量时显式传 LEGACY（δ=1、κ=0），否则默认形状（δ=0.10/κ=0.20）会一起变。
  it('rescoreRow 与手算一致（LEGACY 形状）', () => {
    // c: 0.9 * (0.5*0.9 + 0.2*0.5 + 0.2*0.5 + 0.1*0) = 0.9 * 0.65 = 0.585
    expect(rescoreRow(rows[2], wFrom, LEGACY_SCORE_SHAPE)).toBe(0.585);
    // d: 0.9 * (0.1*0.5 + 0.2*0.5 + 0.2*0.5 + 0.5*1) = 0.9 * 0.75 = 0.675
    expect(rescoreRow(rows[3], wTo, LEGACY_SCORE_SHAPE)).toBe(0.675);
  });

  it('from 序 [c,d,e,b,a] / to 序 [d,e,c,b,a]（LEGACY 形状）', () => {
    expect(rankIds(rows, wFrom, LEGACY_SCORE_SHAPE)).toEqual(['c', 'd', 'e', 'b', 'a']);
    expect(rankIds(rows, wTo, LEGACY_SCORE_SHAPE)).toEqual(['d', 'e', 'c', 'b', 'a']);
  });

  it('默认形状（δ=0.10 / κ=0.20）与在线 scoreMemory 同源且与 LEGACY 不同', () => {
    // c: rel=0.9 且 boost=0（κ 分支不生效）→ 0.9 * (0.9 + 0.1*0.65) = 0.9 * 0.965 = 0.8685
    expect(rescoreRow(rows[2], wFrom)).toBeCloseTo(0.869, 3);
    // 形状确实生效：默认值不等于 LEGACY 值，避免「参数被忽略」的假绿
    expect(rescoreRow(rows[2], wFrom)).not.toBe(rescoreRow(rows[2], wFrom, LEGACY_SCORE_SHAPE));
  });
});

describe('NDCG@k / 符号检验 基础', () => {
  it('全相关 → 1；DCG/IDCG 手算复现', () => {
    expect(ndcgAtK([1, 1, 1], 3)).toBeCloseTo(1, 10);
    // gains [0,1] → DCG=1/log2(3)=0.63093，IDCG=1 → NDCG=0.63093
    expect(ndcgAtK([0, 1], 10)).toBeCloseTo(1 / Math.log2(3), 6);
    // 全 0 增益（IDCG=0）→ 0，不 NaN
    expect(ndcgAtK([0, 0], 10)).toBe(0);
  });

  it('配对符号检验（双侧精确二项）边界', () => {
    expect(signTestP(0, 0)).toBe(1);
    expect(signTestP(3, 3)).toBe(1);
    expect(signTestP(5, 0)).toBeCloseTo(0.0625, 10); // 2/32
    expect(signTestP(4, 0)).toBeCloseTo(0.125, 10); // 2/16 > 0.10 → 不显著
    expect(signTestP(40, 0)).toBeLessThan(1e-6);
    // 对称
    expect(signTestP(5, 1)).toBeCloseTo(signTestP(1, 5), 10);
  });
});

describe('M2-2 / M2-3 / M2-4：决策三态与护栏', () => {
  it('M2-2：样本 < minSamples → insufficient，needMore = 差额，不给建议', () => {
    const d = decideOutcome({ samples: 12, minSamples: 30, gain: 0.5, p: 0.001, guardPass: true });
    expect(d.status).toBe('insufficient');
    expect(d.needMore).toBe(18);
  });

  it('M2-3：0.019 → 不采纳；0.021 但 p=0.4 → 不采纳；0.021 且 p=0.05 → suggest', () => {
    expect(decideOutcome({ samples: 50, minSamples: 30, gain: 0.019, p: 0.01, guardPass: true }).status)
      .toBe('rejected');
    expect(decideOutcome({ samples: 50, minSamples: 30, gain: 0.021, p: 0.4, guardPass: true }).status)
      .toBe('rejected');
    expect(decideOutcome({ samples: 50, minSamples: 30, gain: 0.021, p: 0.05, guardPass: true }).status)
      .toBe('suggest');
    expect(MIN_NDCG_GAIN).toBe(0.02);
    expect(SIGN_TEST_P).toBe(0.10);
  });

  it('M2-4：护栏上升 > 0.02 → 一票否决（即使提升显著/达标）', () => {
    const bad = guardCheck({ rejectFrom: 0.10, rejectTo: 0.13, thinFrom: 0.05, thinTo: 0.05 });
    expect(bad.pass).toBe(false);
    expect(bad.rejectRise).toBeCloseTo(0.03, 10);
    const ok = guardCheck({ rejectFrom: 0.10, rejectTo: 0.11, thinFrom: 0.05, thinTo: 0.06 });
    expect(ok.pass).toBe(true);
    expect(MAX_GUARD_RISE).toBe(0.02);
    expect(
      decideOutcome({ samples: 50, minSamples: 30, gain: 0.10, p: 0.001, guardPass: bad.pass }).status,
    ).toBe('rejected');
  });
});

describe('M2-5：弱标签单独评估，不参与强 NDCG', () => {
  const rows: MemDetailRow[] = [
    row('a', 1.0, 0.2, 0.5, 0.5, 0.0),
    row('b', 1.0, 0.8, 0.5, 0.5, 0.0),
    row('c', 1.0, 0.5, 0.5, 0.5, 0.0),
  ];
  const wFrom: RecallWeights = { w_f: 0.7, w_i: 0.1, w_c: 0.1, w_a: 0.1 }; // b 在前
  const wTo: RecallWeights = { w_f: 0.1, w_i: 0.1, w_c: 0.1, w_a: 0.7 }; // boost 都 0 → 平，稳定序
  const strongOnly: EvalSample = { rows, labels: { a: 1, b: 0, c: 0 } };
  const withWeak: EvalSample = { ...strongOnly, weakLabels: { a: 0, b: 1, c: 1 } };

  it('加不加弱标签，强 NDCG 结果逐字段一致；弱结果单独给出', () => {
    const r1 = evaluateRecallWeights({ samples: [strongOnly], wFrom, wTo, minSamples: 1 });
    const r2 = evaluateRecallWeights({ samples: [withWeak], wFrom, wTo, minSamples: 1 });
    // 强指标不受弱标签影响
    expect({ s: r2.samples, f: r2.meanFrom, t: r2.meanTo, g: r2.gain, p: r2.p, st: r2.status })
      .toEqual({ s: r1.samples, f: r1.meanFrom, t: r1.meanTo, g: r1.gain, p: r1.p, st: r1.status });
    expect(r1.weak).toBeUndefined();
    expect(r2.weak).toBeDefined();
    expect(r2.weak!.samples).toBe(1);
  });
});

describe('M2 端到端：权重改好 → suggest；纯函数不改账（M2-6）', () => {
  // 一条 pos(gain1) / 一条 neg(gain0)；from 权重让 neg 排前（NDCG 差），to 权重让 pos 排前（NDCG 好）
  const rows: MemDetailRow[] = [
    row('A', 0.95, 0.95, 0.95, 0.95, 0.0), // neg
    row('B', 0.85, 0.95, 0.95, 0.95, 0.95), // pos
  ];
  const wFrom: RecallWeights = { w_f: 0.34, w_i: 0.33, w_c: 0.33, w_a: 0 };
  const wTo: RecallWeights = { w_f: 0.1, w_i: 0.1, w_c: 0.1, w_a: 0.7 };
  const one: EvalSample = { rows, labels: { A: 0, B: 1 } };

  it('40 次同构召回：to 权重把 pos 顶到第一 → gain>0.02 且 p 显著 → suggest，topN 标注', () => {
    const samples = Array.from({ length: 40 }, () => ({ ...one }));
    // 纯权重比较：形状钉成 LEGACY，让「权重变化」是唯一变量
    const r = evaluateRecallWeights({ samples, wFrom, wTo, minSamples: 30, shape: LEGACY_SCORE_SHAPE });
    expect(r.status).toBe('suggest');
    expect(r.samples).toBe(40);
    expect(r.improved).toBe(40);
    expect(r.declined).toBe(0);
    expect(r.gain).toBeGreaterThanOrEqual(MIN_NDCG_GAIN);
    expect(r.p).toBeLessThanOrEqual(SIGN_TEST_P);
    expect(r.topN).toBe(2); // 「在 top 2 内评估」
    expect(DEFAULT_EVAL_K).toBe(20);
  });

  it('M2-6：评估只读审计、不写任何账（前后审计条数不变）', async () => {
    const storage = new InMemoryStorage();
    const recall: AuditRecord = {
      request_id: 'r1', action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: ['A', 'B'], mems_detail: rows },
    };
    const fb: AuditRecord = {
      request_id: 'fb1', action: 'recall_feedback', ts: 2,
      detail: { recall_id: 'r1', mem_id: 'B', verdict: 'confirm' },
    };
    await storage.appendAudit(recall);
    await storage.appendAudit(fb);
    const before = (await storage.queryAudit({})).length;

    const built = samplesFromAudits(
      await storage.queryAudit({ action: 'recall' }),
      await storage.queryAudit({ action: 'recall_feedback' }),
    );
    expect(built.samples).toHaveLength(1);
    evaluateRecallWeights({ samples: built.samples, wFrom, wTo, minSamples: 1 });

    const after = (await storage.queryAudit({})).length;
    expect(after).toBe(before); // 零写入
    expect(await storage.queryAudit({ action: 'growth_op' })).toHaveLength(0);
  });

  it('M1-5：旧 recall 审计无 mems_detail → 如实跳过（不补零不推断）', () => {
    const old: AuditRecord = { request_id: 'r_old', action: 'recall', ts: 1, detail: { mems: ['A'] } };
    const withDetail: AuditRecord = {
      request_id: 'r_new', action: 'recall', ts: 2, detail: { mems: ['A', 'B'], mems_detail: rows },
    };
    const fb: AuditRecord = {
      request_id: 'fb1', action: 'recall_feedback', ts: 3,
      detail: { recall_id: 'r_new', mem_id: 'B', verdict: 'confirm' },
    };
    const built = samplesFromAudits([old, withDetail], [fb]);
    expect(built.skippedOld).toBe(1);
    expect(built.samples).toHaveLength(1);
    expect(built.samples[0].rows).toHaveLength(2);
  });

  it('R8：新 implicit 事件只进 weakLabels，不进入主 NDCG 强标签', () => {
    const recall: AuditRecord = { request_id: 'r1', action: 'recall', ts: 1, detail: { mems_detail: rows } };
    const event: AuditRecord = {
      request_id: 'evt1', action: 'reflection_feedback', ts: 2,
      detail: { event: {
        event_id: 'evt1', recall_id: 'r1', reflection_id: null, evidence_ref: null, mem_id: 'B',
        target_version: 1, target_content_hash: 'h', verdict: 'confirm', signal: 'implicit', actor: 'u1',
        source: 'recall_card', idempotency_key: 'k', supersedes_event_id: null,
        policy_version: 'reflection-feedback-v1', created_at: 2,
      } },
    };
    const built = samplesFromAudits([recall], [event]);
    expect(built.samples[0].labels).toEqual({});
    expect(built.samples[0].weakLabels).toEqual({ B: 1 });
    expect(evaluateRecallWeights({ samples: built.samples, wFrom, wTo, minSamples: 1 }).samples).toBe(0);
  });

  it('S6 验收 12.1：反思反馈进入评估样本；找不到 recall 的反馈显式计入 unattributedFeedback', () => {
    const recall: AuditRecord = { request_id: 'r1', action: 'recall', ts: 1, detail: { mems_detail: rows } };
    const explicit: AuditRecord = {
      request_id: 'evt1', action: 'reflection_feedback', ts: 2,
      detail: { event: {
        event_id: 'evt1', recall_id: 'r1', reflection_id: null, evidence_ref: null, mem_id: 'B',
        target_version: 1, target_content_hash: 'h', verdict: 'confirm', signal: 'explicit', actor: 'u1',
        source: 'reflect_card', idempotency_key: 'k1', supersedes_event_id: null,
        policy_version: 'reflection-feedback-v1', created_at: 2,
      } },
    };
    const orphanEvent: AuditRecord = {
      request_id: 'evt2', action: 'reflection_feedback', ts: 3,
      detail: { event: {
        event_id: 'evt2', recall_id: 'r_ghost', reflection_id: null, evidence_ref: null, mem_id: 'A',
        target_version: 1, target_content_hash: 'h', verdict: 'reject', signal: 'explicit', actor: 'u1',
        source: 'reflect_card', idempotency_key: 'k2', supersedes_event_id: null,
        policy_version: 'reflection-feedback-v1', created_at: 3,
      } },
    };
    const legacyOrphan: AuditRecord = {
      request_id: 'fb_legacy', action: 'recall_feedback', ts: 4,
      detail: { recall_id: 'r_ghost2', mem_id: 'A', verdict: 'reject' },
    };
    const built = samplesFromAudits([recall], [explicit, orphanEvent, legacyOrphan]);
    expect(built.samples).toHaveLength(1);
    expect(built.samples[0].labels).toEqual({ B: 1 });
    // 两条孤儿反馈（新事件 + 旧行）各自计数，不摊进样本、也不冒充「无标签 recall」
    expect(built.unattributedFeedback).toBe(2);
    expect(built.skippedUnlabeled).toBe(0);
  });
});
