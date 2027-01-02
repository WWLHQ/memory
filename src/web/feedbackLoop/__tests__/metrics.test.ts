// 反馈闭环验收看板 · 聚合口径测试（纯函数，无 DOM）
// 锁定三条硬约束：① 分母为 0 时显示「不可核算」而不是 0；② 缺 client 时归因率如实为 0%；
// ③ implicit 不进强标签（强标签 = memory_op 裁决 + reflection_feedback explicit）。
import { describe, expect, it } from 'vitest';
import { buildFeedbackLoopSnapshot, collectFeedbackLoopSnapshot, FEEDBACK_WINDOW_DAYS } from '../metrics.ts';
import type { AuditRecord, Memory } from '../../../core/memagent/types.ts';
import { DEFAULT_EVOLUTION, DEFAULT_FEEDBACK_POLICY, DEFAULT_RECALL_WEIGHTS } from '../../../shared/growthConfig.ts';
import type { GrowthConfig } from '../../../shared/growthConfig.ts';

const NOW = 1_795_000_000_000;
const DAY = 24 * 3600 * 1000;

function audit(action: AuditRecord['action'], ts: number, detail: Record<string, unknown> = {}, request_id = `req_${ts}`): AuditRecord {
  return { request_id, action, ts, form: 'web', detail } as AuditRecord;
}

function memory(mem_id: string, decay_class: Memory['decay_class'], over: Partial<Memory> = {}): Memory {
  return {
    mem_id, project_id: 'P1', category: 'fact', layer: 'L1', content: `内容 ${mem_id}`,
    decay_class, pinned: false, locked: false, version: 1, created_at: NOW - DAY, updated_at: NOW - DAY,
    ...over,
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

  it('缺 client 时归因率 0%（quality=actual，值为真实的 0），补上 client 后变 100%', () => {    const base = [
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

  it('强标签 = memory_op + reflection_feedback explicit；recall_feedback 只用于覆盖率', () => {
    const audits = [
      audit('recall', NOW - DAY, {}, 'rec_a'),
      audit('recall', NOW - DAY + 10, {}, 'rec_b'),
      audit('recall', NOW - DAY + 20, {}, 'rec_c'),
      audit('memory_op', NOW - DAY + 25, { op: 'confirm', mem_id: 'm1', client: 'feedback-page' }),
      audit('memory_op', NOW - DAY + 26, { op: 'reject', mem_id: 'm2', client: 'feedback-page' }),
      audit('reflection_feedback', NOW - DAY + 27, { event: { signal: 'explicit', verdict: 'confirm', mem_id: 'm1' } }),
      audit('recall_feedback', NOW - DAY + 30, { recall_id: 'rec_a', mem_id: 'm1', verdict: 'confirm' }),
      audit('recall_feedback', NOW - DAY + 31, { recall_id: 'rec_a', mem_id: 'm2', verdict: 'confirm' }),
    ];
    const snap = buildFeedbackLoopSnapshot({
      memories: [], audits, growth: growth(), growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    });
    expect(snap.metrics.find((m) => m.key === 'strong_labels')!.metric.value).toBe(3);
    // 3 次召回里只有 rec_a 被覆盖 → 33.3%
    expect(snap.metrics.find((m) => m.key === 'coverage')!.metric.value).toBe(33.3);
    expect(snap.metrics.find((m) => m.key === 'strong_labels')!.note).toContain('隐式采信只算弱信号');
  });

  it('生命周期分布排除已合并与内部配置行', () => {
    const snap = buildFeedbackLoopSnapshot({
      memories: [
        memory('a', 'hot'),
        memory('merged', 'cold', { merged_into: 'a' } as Partial<Memory>),
        memory('params:v1', 'hot', { user_id: 'system', content: 'params:v1:cfg' } as Partial<Memory>),
      ],
      audits: [], growth: growth(), growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    });
    expect(snap.lifecycle.reduce((s, x) => s + x.count, 0)).toBe(1);
  });

  it('生命周期候选接入反馈页 memory_op reject（不再只读 reflection_feedback）', () => {
    const audits = [
      audit('memory_op', NOW - 2 * DAY, { op: 'reject', mem_id: 'm1', client: 'feedback-page' }, 'op_1'),
      audit('memory_op', NOW - DAY, { op: 'reject', mem_id: 'm1', client: 'feedback-page' }, 'op_2'),
    ];
    const snap = buildFeedbackLoopSnapshot({
      memories: [memory('m1', 'hot')], audits, growth: growth(), growthFromLedger: true,
      purification: EMPTY_PURIFY, now: NOW,
    });
    expect(snap.lifecycleBoard.columns.find((c) => c.key === 'candidate')!.metric.value).toBe(1);
    expect(snap.lifecycleBoard.columns.find((c) => c.key === 'approved')!.metric.value).toBe(0);
  });

  it('生命周期四列只统计窗口内 lifecycle_op', () => {
    const proposal = { proposal_id: 'p1', approval: { subject: 'u1', approved_at: 1 } };
    const audits = [
      audit('lifecycle_op', NOW - 40 * DAY, { proposal, status: 'applied' }, 'old'),
      audit('lifecycle_op', NOW - DAY, { proposal, status: 'applied' }, 'new'),
    ];
    const snap = buildFeedbackLoopSnapshot({
      memories: [], audits, growth: growth({ feedback_policy: { ...DEFAULT_FEEDBACK_POLICY, window_days: 7 } }),
      growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    });
    const col = Object.fromEntries(snap.lifecycleBoard.columns.map((c) => [c.key, c.metric.value]));
    expect(col.approved).toBe(1);
    expect(col.applied).toBe(1);
    expect(snap.empty).toBe(false);
  });

  it('生命周期分布按真实档位计数，策略状态来自 growth:v1', () => {
    const snap = buildFeedbackLoopSnapshot({
      memories: [memory('a', 'hot'), memory('b', 'warm'), memory('c', 'warm'), memory('d', 'archived')],
      audits: [],
      growth: growth({
        feedback_policy: { enabled: true, window_days: 14, reject_downgrade_threshold: 2, auto_mode: 'shadow' },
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
    expect(snap.metrics.find((m) => m.key === 'strong_labels')!.metric.value).toBe(1);
    expect(snap.lifecycleBoard.columns.every((c) => c.metric.value === 0)).toBe(true);
    expect(snap.lifecycleBoard.signature).toEqual({ signed: 0, unsigned: 0 });
  });

  it('2027-01-01：窗口内有召回但 0 条裁决时，拒绝占比/反馈可归因不可核算，原因指向「无明确反馈裁决」而非「无召回」', () => {
    const audits = [audit('recall', NOW - DAY, {}, 'rec_a')];
    const snap = buildFeedbackLoopSnapshot({
      memories: [], audits, growth: growth(), growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    });
    const rejectRate = snap.metrics.find((m) => m.key === 'reject_rate')!;
    expect(rejectRate.metric.value).toBeNull();
    expect(rejectRate.metric.quality).toBe('unavailable');
    expect(rejectRate.metric.reason).toContain('明确反馈裁决');
    const attributable = snap.metrics.find((m) => m.key === 'attributable')!;
    expect(attributable.metric.value).toBeNull();
    expect(attributable.metric.reason).toContain('明确反馈裁决');
  });

  it('2027-01-01：覆盖率 0% 与反馈驱动净化 0 次的说明指向真实因果链，不再像统计故障', () => {
    const audits = [audit('recall', NOW - DAY, {}, 'rec_a')];
    const snap = buildFeedbackLoopSnapshot({
      memories: [], audits, growth: growth(), growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    });
    const coverage = snap.metrics.find((m) => m.key === 'coverage')!;
    expect(coverage.metric.value).toBe(0);
    expect(coverage.metric.quality).toBe('actual');
    expect(coverage.note).toContain('真实使用现状');
    expect(coverage.note).toContain('自动回显覆盖率');
    const pur = snap.metrics.find((m) => m.key === 'feedback_driven_purification')!;
    expect(pur.metric.value).toBe(0);
    expect(pur.note).toContain('因果链');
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

  it('S3-5：给了 lifecycle:op plan 读数就用同一快照（含派生候选），不再本地少算', () => {
    const snap = buildFeedbackLoopSnapshot({
      memories: [], audits: [], growth: growth(), growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
      lifecyclePlan: { candidate: 3, blocked: 2 },
    });
    const col = Object.fromEntries(snap.lifecycleBoard.columns.map((c) => [c.key, c.metric.value]));
    expect(col.candidate).toBe(3);
    expect(snap.lifecycleBoard.blocked).toBe(2);
    expect(snap.lifecycleBoard.columns[0].metric.source).toContain('生命周期候选演算');
  });

  it('collect 读取 gcFull 的扁平字段，不因 r.report 缺失而补 0', async () => {
    const audits = [audit('recall', NOW - DAY, {}, 'rec_a')];
    const storage = {
      listMemories: async () => [memory('m1', 'hot')],
      queryAudit: async () => audits,
    };
    const snap = await collectFeedbackLoopSnapshot(storage as never, async () => ({
      scanned: 7, migrated: 3, summaries_created: 2, merged_originals: 1, compressed: 4,
    }), NOW);
    const m = snap.metrics.find((x) => x.key === 'purification_cycle')!;
    expect(m.metric.value).toBe(3);
    expect(m.note).toContain('扫描 7');
  });

  it('净化演算返回空对象时不可用，不补 0', async () => {
    const storage = { listMemories: async () => [], queryAudit: async () => [] };
    const snap = await collectFeedbackLoopSnapshot(storage as never, async () => ({}), NOW);
    const m = snap.metrics.find((x) => x.key === 'purification_cycle')!;
    expect(m.metric.value).toBeNull();
    expect(m.metric.quality).toBe('unavailable');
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

// ── OPT-6（2026-12-08）：窗口下推 + 30 天统一口径 ──
describe('OPT-6：看板窗口化查询', () => {
  /** 模拟存储层：按 filter.since/until 真过滤（与 sqlite auditWhere 同义，闭区间） */
  function windowedStorage(audits: AuditRecord[]) {
    const seen: { since?: number }[] = [];
    return {
      seen,
      storage: {
        listMemories: async () => [memory('m1', 'hot')],
        queryAuditLite: async (f: { since?: number; until?: number } = {}) => {
          seen.push({ since: f.since });
          return audits.filter((a) => (f.since === undefined || a.ts >= f.since)
            && (f.until === undefined || a.ts <= f.until));
        },
        queryAudit: async () => audits,
      },
    };
  }

  it('AC-OPT6-4：窗口默认 30 天 —— 查询 since、返回 windowDays、页面常量三处同源', async () => {
    const { seen, storage } = windowedStorage([]);
    const snap = await collectFeedbackLoopSnapshot(storage as never, async () => ({}), NOW);
    expect(FEEDBACK_WINDOW_DAYS).toBe(30);
    expect(snap.windowDays).toBe(30);
    expect(seen).toEqual([{ since: NOW - 30 * DAY }]);
    // 纯函数缺省同样 30，不再回落到 7
    expect(buildFeedbackLoopSnapshot({
      memories: [], audits: [], growth: growth(), growthFromLedger: true, purification: EMPTY_PURIFY, now: NOW,
    }).windowDays).toBe(30);
  });

  it('AC-OPT6-3：窗口下推结果与「全量 + 内存过滤」逐条等价，含 ts == since 边界', async () => {
    const audits = [
      audit('recall', NOW - 31 * DAY, { mems: [{ mem_id: 'm_old' }] }, 'rec_old'), // 窗口外
      audit('recall', NOW - 30 * DAY, { mems: [{ mem_id: 'm1' }] }, 'rec_edge'), // 边界：必须计入
      audit('memory_op', NOW - 30 * DAY + 1, { op: 'confirm', mem_id: 'm1', recall_id: 'rec_edge' }, 'op_edge'),
      audit('recall', NOW - DAY, { mems: [{ mem_id: 'm1' }] }, 'rec_new'),
    ];
    const { storage } = windowedStorage(audits);
    const pushed = await collectFeedbackLoopSnapshot(storage as never, async () => ({
      scanned: 10, migrated: 2, summaries_created: 1, merged_originals: 3, compressed: 0,
    }), NOW);
    const memoryFiltered = buildFeedbackLoopSnapshot({
      memories: [memory('m1', 'hot')], audits, growth: growth(), growthFromLedger: true,
      purification: EMPTY_PURIFY, now: NOW,
    });
    expect(pushed.metrics).toEqual(memoryFiltered.metrics);
    expect(pushed.lifecycle).toEqual(memoryFiltered.lifecycle);
    expect(pushed.empty).toBe(false);
    // 覆盖率口径：边界召回在内 → 2 次召回、1 次有归因
    expect(pushed.metrics.find((m) => m.key === 'coverage')!.note).toContain('1/2');
  });

  it('AC-OPT6-6：30 天内 0 条 → empty=true，指标为不可核算，不补 0', async () => {
    const audits = [audit('recall', NOW - 60 * DAY, { mems: [] }, 'rec_old')];
    const { storage } = windowedStorage(audits);
    const snap = await collectFeedbackLoopSnapshot(storage as never, async () => ({}), NOW);
    expect(snap.empty).toBe(true);
    const coverage = snap.metrics.find((m) => m.key === 'coverage')!;
    expect(coverage.metric.value).toBeNull();
    expect(coverage.metric.quality).toBe('unavailable');
  });
});
