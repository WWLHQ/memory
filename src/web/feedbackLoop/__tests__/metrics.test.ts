// 反馈闭环验收看板 · 聚合口径测试（纯函数，无 DOM）
// 锁定三条硬约束：① 分母为 0 时显示「不可核算」而不是 0；② 缺 client 时归因率如实为 0%；
// ③ implicit 不进强标签（只数 recall_feedback 显式事件）。
import { describe, expect, it } from 'vitest';
import { buildFeedbackLoopSnapshot } from '../metrics.ts';
import type { AuditRecord, Memory } from '../../../core/memagent/types.ts';
import { DEFAULT_EVOLUTION, DEFAULT_FEEDBACK_POLICY, DEFAULT_RECALL_WEIGHTS } from '../../../shared/growthConfig.ts';
import type { GrowthConfig } from '../../../shared/growthConfig.ts';

const NOW = 1_795_000_000_000;
const DAY = 24 * 3600 * 1000;

function audit(action: AuditRecord['action'], ts: number, detail: Record<string, unknown> = {}, request_id = `req_${ts}`): AuditRecord {
  return { request_id, action, ts, form: 'web', detail } as AuditRecord;
}

function memory(mem_id: string, decay_class: Memory['decay_class']): Memory {
  return {
    mem_id, project_id: 'P1', category: 'fact', layer: 'L1', content: `内容 ${mem_id}`,
    decay_class, pinned: false, locked: false, version: 1, created_at: NOW - DAY, updated_at: NOW - DAY,
  } as Memory;
}

function growth(overrides: Partial<GrowthConfig> = {}): GrowthConfig {
  return {
    weights: {} as GrowthConfig['weights'],
    thresholds: {} as GrowthConfig['thresholds'],
    schedule: {} as GrowthConfig['schedule'],
    recall_weights: { ...DEFAULT_RECALL_WEIGHTS },
    feedback_policy: { ...DEFAULT_FEEDBACK_POLICY },
    evolution: { ...DEFAULT_EVOLUTION },
    schedule_exprs: {},
    mode_dispatch: null,
    ...overrides,
  } as GrowthConfig;
}

const EMPTY_PURIFY = {
  dryRun: true as const, scanned: 10, migrated: 2, summariesCreated: 1, mergedOriginals: 3, compressed: 0,
};

describe('反馈闭环看板 · 指标口径', () => {
  it('分母为 0（窗口内无召回）时覆盖率与证据不足率都是不可核算，不得补 0', () => {
    const snap = buildFeedbackLoopSnapshot({
      memories: [memory('m1', 'hot')], audits: [], growth: growth(), growthFromLedger: true,
      purification: EMPTY_PURIFY, now: NOW,
    });
    const coverage = snap.metrics.find((m) => m.key === 'coverage')!;
    expect(coverage.metric.value).toBeNull();
    expect(coverage.metric.quality).toBe('unavailable');
    const thin = snap.metrics.find((m) => m.key === 'evidence_thin')!;
    expect(thin.metric.value).toBeNull();
  });

  it('缺 client 时归因率 0%（quality=actual，值为真实的 0），补上 client 后变 100%', () => {
    const base = [
      audit('recall', NOW - DAY, { mems: [{ mem_id: 'm1' }] }, 'rec_a'),
      audit('memory_op', NOW - DAY + 1, { op: 'confirm', mem_id: 'm1' }, 'op_1'),
    ];
    const without = buildFeedbackLoopSnapshot({
      memories: [memory('m1', 'hot')], audits: base, growth: growth(), growthFromLedger: true,
      purification: EMPTY_PURIFY, now: NOW,
    });
    const a1 = without.metrics.find((m) => m.key === 'attributable')!;
    expect(a1.metric.value).toBe(0);
    expect(a1.metric.quality).toBe('actual');

    const withClient = buildFeedbackLoopSnapshot({
      memories: [memory('m1', 'hot')],
      audits: [
        base[0],
        audit('memory_op', NOW - DAY + 1, { op: 'confirm', mem_id: 'm1', client: 'scnet' }, 'op_1'),
      ],
      growth: growth(), growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    });
    expect(withClient.metrics.find((m) => m.key === 'attributable')!.metric.value).toBe(100);
  });

  it('强标签只数 recall_feedback 显式事件；覆盖率按不同召回去重', () => {
    const audits = [
      audit('recall', NOW - DAY, {}, 'rec_a'),
      audit('recall', NOW - DAY + 10, {}, 'rec_b'),
      audit('recall', NOW - DAY + 20, {}, 'rec_c'),
      audit('recall_feedback', NOW - DAY + 30, { recall_id: 'rec_a', mem_id: 'm1', verdict: 'confirm' }),
      audit('recall_feedback', NOW - DAY + 31, { recall_id: 'rec_a', mem_id: 'm2', verdict: 'confirm' }),
    ];
    const snap = buildFeedbackLoopSnapshot({
      memories: [], audits, growth: growth(), growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    });
    expect(snap.metrics.find((m) => m.key === 'strong_labels')!.metric.value).toBe(2);
    // 3 次召回里只有 rec_a 被覆盖 → 33.3%
    expect(snap.metrics.find((m) => m.key === 'coverage')!.metric.value).toBe(33.3);
  });

  it('生命周期分布按真实档位计数，策略状态来自 growth:v1', () => {
    const snap = buildFeedbackLoopSnapshot({
      memories: [memory('a', 'hot'), memory('b', 'warm'), memory('c', 'warm'), memory('d', 'archived')],
      audits: [],
      growth: growth({
        feedback_policy: { enabled: true, window_days: 14, reject_downgrade_threshold: 2 },
        evolution: { ...DEFAULT_EVOLUTION, mode: 'auto' },
      }),
      growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    });
    const byCls = Object.fromEntries(snap.lifecycle.map((x) => [x.cls, x.count]));
    expect(byCls.hot).toBe(1);
    expect(byCls.warm).toBe(2);
    expect(byCls.cold).toBe(0);
    expect(byCls.archived).toBe(1);
    expect(snap.policy).toMatchObject({ enabled: true, windowDays: 14, rejectDowngradeThreshold: 2, evolutionMode: 'auto' });
  });

  it('implicit 弱信号单独计数，不进强标签，也不影响 lifecycleBoard 四列', () => {
    const audits = [
      audit('recall', NOW - DAY, {}, 'rec_a'),
      audit('reflection_feedback', NOW - DAY + 5, { event: { signal: 'implicit', verdict: 'confirm', recall_id: 'rec_a', mem_id: 'm1' } }, 'rec_a'),
      audit('reflection_feedback', NOW - DAY + 6, { event: { signal: 'explicit', verdict: 'reject', recall_id: 'rec_a', mem_id: 'm1' } }, 'rec_a'),
    ];
    const snap = buildFeedbackLoopSnapshot({
      memories: [memory('m1', 'hot')], audits, growth: growth(), growthFromLedger: true,
      purification: EMPTY_PURIFY, now: NOW,
    });
    expect(snap.metrics.find((m) => m.key === 'implicit_capture')!.metric.value).toBe(1);
    expect(snap.lifecycleBoard.columns.every((c) => c.metric.value === 0)).toBe(true);
    expect(snap.lifecycleBoard.signature).toEqual({ signed: 0, unsigned: 0 });
  });

  it('lifecycleBoard：批准/生效/回滚数自 lifecycle_op 审计，签名覆盖如实统计', () => {
    const proposal = { proposal_id: 'p1', approval: { subject: 'u1', approved_at: 1, signature: 'abc' } };
    const unsigned = { proposal_id: 'p2', approval: { subject: 'u1', approved_at: 2 } };
    const audits = [
      audit('lifecycle_op', NOW - 50, { proposal, status: 'applied' }, 'req_a'),
      audit('lifecycle_op', NOW - 40, { proposal: unsigned, status: 'rolled_back' }, 'req_b'),
      audit('lifecycle_op', NOW - 30, { proposal, status: 'blocked', reason: 'protected_memory' }, 'req_c'),
      audit('lifecycle_op', NOW - 20, { proposal, status: 'conflict' }, 'req_d'),
    ];
    const snap = buildFeedbackLoopSnapshot({
      memories: [], audits, growth: growth(), growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    });
    const col = Object.fromEntries(snap.lifecycleBoard.columns.map((c) => [c.key, c.metric.value]));
    expect(col).toMatchObject({ candidate: 0, approved: 4, applied: 1, rolled_back: 1 });
    expect(snap.lifecycleBoard.signature).toEqual({ signed: 3, unsigned: 1 });
    expect(snap.lifecycleBoard.blocked).toBe(1);
    expect(snap.lifecycleBoard.conflict).toBe(1);
  });

  it('净化演算失败时该项为不可用并带原因，不显示 0', () => {
    const snap = buildFeedbackLoopSnapshot({
      memories: [], audits: [], growth: growth(), growthFromLedger: true,
      purification: { ...EMPTY_PURIFY, migrated: null, error: 'ma 不可用' }, now: NOW,
    });
    const m = snap.metrics.find((x) => x.key === 'purification_cycle')!;
    expect(m.metric.value).toBeNull();
    expect(m.metric.quality).toBe('unavailable');
    expect(m.metric.reason).toBe('ma 不可用');
  });
});
