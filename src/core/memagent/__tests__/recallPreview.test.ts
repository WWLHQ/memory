// OPT-5：采纳前预估 + 建议 TTL（纯函数契约）。
// 手算 fixture：rows 选用 DEFAULT_SCORE_SHAPE（δ=0.10/κ=0 → coef=0.9+0.1·lin，base=rel），
// 断言值全部由公式逐项手算得出（容差按 round3 精度），不许倒推实现。
import { describe, expect, it } from 'vitest';
import { DEFAULT_RECALL_WEIGHTS, DEFAULT_SCORE_SHAPE } from '../../../shared/growthConfig.ts';
import type { AuditRecord } from '../types.ts';
import { beijingDay, previewRecallWeights, suggestionExpiry } from '../evolution/recallPreview.ts';

const NOW = 1_700_000_000_000;
const DAY = 24 * 3600_000;

const CURRENT = { w_f: 0.6, w_i: 0.3, w_c: 0.1, w_a: 0.0 };
const PROPOSED = { w_f: 0.1, w_i: 0.4, w_c: 0.5, w_a: 0.0 };
/** tuple = [mem_id, rel, f, imp, conf, boost]；三行 rel 相近（0.62/0.58/0.60），换权重可真正换榜 */
const ROWS: Array<[string, number, number, number, number, number]> = [
  ['m1', 0.62, 0.8, 0.1, 0.0, 0],
  ['m2', 0.58, 0.5, 0.5, 0.0, 0],
  ['m3', 0.60, 0.1, 0.9, 0.6, 0],
];

function recallAudit(requestId: string, ts: number, rows: unknown): AuditRecord {
  return {
    request_id: requestId, action: 'recall', ts, project_id: 'P1',
    detail: { mems_detail: rows },
  } as unknown as AuditRecord;
}

function feedbackAudit(recallId: string, memId: string, verdict: 'confirm' | 'reject'): AuditRecord {
  return {
    request_id: `fb_${recallId}_${memId}`, action: 'recall_feedback', ts: NOW,
    project_id: 'P1',
    detail: { recall_id: recallId, mem_id: memId, verdict },
  } as unknown as AuditRecord;
}

describe('OPT-5：suggestionExpiry（建议有效期派生，不写库）', () => {
  it('未过期：剩余天数向上取整；边界 now == expires_at 视为未过期（闭区间）', () => {
    const e1 = suggestionExpiry(NOW, 14, NOW + 13 * DAY);
    expect(e1).toMatchObject({ ttl_days: 14, expires_at: NOW + 14 * DAY, expired: false, days_left: 1 });
    const e2 = suggestionExpiry(NOW, 14, NOW + 14 * DAY);
    expect(e2.expired).toBe(false);
    expect(e2.days_left).toBe(0);
  });

  it('过期：expired=true、days_left=0', () => {
    const e = suggestionExpiry(NOW, 14, NOW + 14 * DAY + 1);
    expect(e).toMatchObject({ expired: true, days_left: 0, expires_at: NOW + 14 * DAY });
  });

  it('ttl 非法（缺省/0/越界/小数）→ 按默认 14，绝不用 0 冒充「立刻过期」', () => {
    for (const bad of [undefined, 0, 95, 3.5, Number.NaN]) {
      expect(suggestionExpiry(NOW, bad as number | undefined, NOW).ttl_days).toBe(14);
    }
  });
});

describe('OPT-5：previewRecallWeights（固定 fixture 手算）', () => {
  it('AC-OPT5-4：已知分量+标签 → current/proposed/delta 与手算一致；rank_churn=1', () => {
    // 手算（DEFAULT_SCORE_SHAPE，coef=0.9+0.1·lin，base=rel）：
    //   current：m1 lin=0.51→0.59 ｜ m2 lin=0.45→0.548 ｜ m3 lin=0.39→0.563 → 榜 [m1, m3, m2]
    //   proposed：m1 lin=0.12→0.565 ｜ m2 lin=0.25→0.537 ｜ m3 lin=0.67→0.58  → 榜 [m3, m1, m2]
    //   标签 m3=1 → current NDCG=1/log2(3)=0.63093…→0.631；proposed NDCG=1；delta=+0.369
    const result = previewRecallWeights({
      recallAudits: [recallAudit('rec_1', NOW, ROWS)],
      feedbackAudits: [feedbackAudit('rec_1', 'm3', 'confirm')],
      current: CURRENT,
      proposed: PROPOSED,
      windowDays: 30,
      now: NOW,
      minTagged: 1,
      shape: DEFAULT_SCORE_SHAPE,
    });
    expect(result.metric).toBe('ndcg10');
    expect(result.samples).toBe(1);
    expect(result.labels).toBe(1);
    expect(result.current).toBeCloseTo(0.631, 9);
    expect(result.proposed).toBeCloseTo(1, 9);
    expect(result.delta).toBeCloseTo(0.369, 9);
    expect(result.rank_churn).toBe(1);
    expect(result.insufficient).toBe(false);
    expect(result.quality).toBe('derived');
    // 日序列：单日桶，数字与总口径一致
    expect(result.series).toHaveLength(1);
    expect(result.series[0]).toMatchObject({
      day: beijingDay(NOW), samples: 1, current: 0.631, proposed: 1,
    });
  });

  it('AC-OPT5-5a：窗口内没有强标签 → 只报 rank_churn，NDCG 三项给 null，不冒充', () => {
    const result = previewRecallWeights({
      recallAudits: [recallAudit('rec_1', NOW, ROWS)],
      feedbackAudits: [],
      current: CURRENT,
      proposed: PROPOSED,
      windowDays: 30,
      now: NOW,
      minTagged: 1,
    });
    expect(result.metric).toBe('rank_churn');
    expect(result.current).toBeNull();
    expect(result.proposed).toBeNull();
    expect(result.delta).toBeNull();
    expect(result.rank_churn).toBe(1);
    expect(result.insufficient).toBe(false);
  });

  it('AC-OPT5-5b：样本 0 → insufficient，全部派生指标为 null，need_more 如实给缺口', () => {
    const result = previewRecallWeights({
      recallAudits: [],
      feedbackAudits: [],
      current: DEFAULT_RECALL_WEIGHTS,
      proposed: PROPOSED,
      windowDays: 30,
      now: NOW,
      minTagged: 10,
    });
    expect(result.insufficient).toBe(true);
    expect(result.samples).toBe(0);
    expect(result.need_more).toBe(10);
    expect(result.current).toBeNull();
    expect(result.proposed).toBeNull();
    expect(result.delta).toBeNull();
    expect(result.rank_churn).toBeNull();
    // series 空桶也要如实：没有编造的日数字
    expect(result.series).toEqual([]);
  });

  it('旧审计无 mems_detail → skipped_unparsable 如实计数，不计入样本（不回填不猜测）', () => {
    const result = previewRecallWeights({
      recallAudits: [recallAudit('rec_old', NOW - DAY, undefined)],
      feedbackAudits: [],
      current: CURRENT,
      proposed: PROPOSED,
      windowDays: 30,
      now: NOW,
      minTagged: 1,
    });
    expect(result.samples).toBe(0);
    expect(result.skipped_unparsable).toBe(1);
    expect(result.insufficient).toBe(true);
  });

  it('窗口裁剪：windowDays 越界钳到 [1, 90]，窗口外审计不计入样本', () => {
    const inWindow = recallAudit('rec_in', NOW - 2 * DAY, ROWS);
    // 请求 120 天被钳到 90 天：95 天前的样本在钳制后窗口之外
    const outOfWindow = recallAudit('rec_out', NOW - 95 * DAY, ROWS);
    const result = previewRecallWeights({
      recallAudits: [inWindow, outOfWindow],
      feedbackAudits: [feedbackAudit('rec_in', 'm3', 'confirm')],
      current: CURRENT,
      proposed: PROPOSED,
      windowDays: 120,
      now: NOW,
      minTagged: 1,
    });
    expect(result.window_days).toBe(90);
    expect(result.samples).toBe(1);
    expect(result.labels).toBe(1);
  });
});

describe('OPT-5：beijingDay（记账日 UTC+08:00）', () => {
  it('跨日边界按北京时间归日', () => {
    // UTC 2026-12-08 16:00 = 北京 2026-12-09 00:00
    expect(beijingDay(Date.UTC(2026, 11, 8, 16, 0, 0))).toBe('2026-12-09');
    // UTC 2026-12-07 20:00 = 北京 2026-12-08 04:00
    expect(beijingDay(Date.UTC(2026, 11, 7, 20, 0, 0))).toBe('2026-12-08');
  });
});
