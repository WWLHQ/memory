// E6 · 回显闭环看板口径（specs/tasks/ECHO-LOOP-V2.md §9.1）：全部数字来自真实审计；
// 分母为 0 一律 unavailable（V2-11），不补 0；动作流水带撤销窗口；六态只认 echo_state 行。
import { describe, expect, it } from 'vitest';
import { buildEchoLoopBoard } from '../metrics.ts';
import type { AuditRecord, Memory } from '../../../core/memagent/types.ts';

const DAY = 24 * 3600_000;
const NOW = 1_800_000_000_000;

function a(over: Partial<AuditRecord> & { detail?: Record<string, unknown> }): AuditRecord {
  return { request_id: `r-${Math.random().toString(36).slice(2, 8)}`, action: 'recall', ts: NOW - 3600_000, ...over } as AuditRecord;
}

function mem(over: Partial<Memory> = {}): Memory {
  return {
    mem_id: 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L2', content: '正文', decay_class: 'warm',
    pinned: false, locked: false, version: 1, created_at: NOW - 2 * DAY, ...over,
  };
}

describe('E6 · 空账本：全部不可核算，不补 0', () => {
  it('分母为 0 → value=null + unavailable + reason；状态与动作空', () => {
    const board = buildEchoLoopBoard({ audits: [], memories: [], now: NOW });
    for (const k of ['receiptCoverage', 'zeroClickShare', 'independentShare', 'reaskRate',
      'correctionRate', 'autoRollbackRate', 'mistouch', 'revivalSuccessRate', 'auditDailyBytes'] as const) {
      expect(board[k].value).toBeNull();
      expect(board[k].quality).toBe('unavailable');
      expect(typeof board[k].reason).toBe('string');
    }
    expect(board.states).toEqual([]);
    expect(board.stateTotal).toBe(0);
    expect(board.actions).toEqual([]);
  });
});

describe('E6 · 回执覆盖率（24h）', () => {
  it('2 次召回、1 次消费 → 50%；窗口外召回不计入分母', () => {
    const audits = [
      a({ request_id: 'rc1', action: 'recall', ts: NOW - 3600_000 }),
      a({ request_id: 'rc2', action: 'recall', ts: NOW - 2 * 3600_000 }),
      a({ request_id: 'rc3', action: 'recall', ts: NOW - 30 * 3600_000 }),
      a({ request_id: 'rc1', action: 'echo_receipt', ts: NOW - 1800_000, detail: { kind: 'cited' } }),
    ];
    const board = buildEchoLoopBoard({ audits, memories: [], now: NOW });
    expect(board.receiptCoverage).toMatchObject({ value: 50, unit: 'percent', quality: 'actual' });
  });
});

describe('E6 · 标签与独立信号', () => {
  it('自动 confirm 2（其中 1 条含 S5 独立信号）+ 人工显式 1 → 零点击 66.7%、独立 50%', () => {
    const audits = [
      a({ action: 'auto_feedback_decision', detail: { decision: 'confirm', signals: ['S1', 'S2'] } }),
      a({ action: 'auto_feedback_decision', detail: { decision: 'confirm', signals: ['S1', 'S5'] } }),
      a({ action: 'reflection_feedback', detail: { event: { signal: 'explicit', verdict: 'reject' } } }),
      a({ action: 'recall' }),
    ];
    const board = buildEchoLoopBoard({ audits, memories: [], now: NOW });
    expect(board.zeroClickShare.value).toBe(66.7);
    expect(board.independentShare.value).toBe(50);
  });
});

describe('E6 · 重问率与纠错率', () => {
  it('S4 自动裁决 1 条 / 召回 2 条 → 重问 50%；correction 回执 1 条 → 纠错 50%', () => {
    const audits = [
      a({ action: 'recall', request_id: 'rc1' }),
      a({ action: 'recall', request_id: 'rc2' }),
      a({ action: 'auto_feedback_decision', request_id: 'rc1', detail: { decision: 'reject', signals: ['S4'] } }),
      a({ action: 'echo_receipt', request_id: 'rc2', detail: { kind: 'correction' } }),
    ];
    const board = buildEchoLoopBoard({ audits, memories: [], now: NOW });
    expect(board.reaskRate.value).toBe(50);
    expect(board.correctionRate.value).toBe(50);
  });
});

describe('E6 · 动作流水 / 回滚 / 误伤 / 净化吞吐', () => {
  const plan = (locked = false, pinned = false) => ({
    due_at: NOW + 7 * DAY, undo_until: NOW + 7 * DAY,
    baseline: { version: 1, content_hash: 'h', decay_class: 'warm', confidence: 0.5, merged_into: null, locked, pinned },
    restore_patch: { confidence: 0.5 },
  });
  it('applied 3（含 1 条 T1、1 条保护状态被改）+ rolled_back 1 → 回滚 33.3%、误伤 1、T1 吞吐 1', () => {
    const audits = [
      a({ action: 'echo_action', detail: { status: 'applied', tier: 'T0', action: 'trust_adjustment', proposal_id: 'p1', mem_id: 'm1', rollback_plan: plan() } }),
      a({ action: 'echo_action', detail: { status: 'applied', tier: 'T1', action: 'archive', proposal_id: 'p2', mem_id: 'm2', rollback_plan: plan() } }),
      a({ action: 'echo_action', detail: { status: 'applied', tier: 'T0', action: 'trust_adjustment', proposal_id: 'p3', mem_id: 'm3', rollback_plan: plan(true) } }),
      a({ action: 'echo_action', detail: { status: 'rolled_back', tier: 'T0', action: 'trust_adjustment', proposal_id: 'p4', mem_id: 'm1' } }),
    ];
    const board = buildEchoLoopBoard({ audits, memories: [], now: NOW });
    // 回滚率分母是 applied 动作数（rolled_back 是这些动作的后续状态行，不重复进分母）
    expect(board.autoRollbackRate.value).toBe(33.3);
    expect(board.mistouch).toMatchObject({ value: 1, quality: 'actual' });
    expect(board.purificationThroughput).toMatchObject({ value: 1, quality: 'actual' });
    expect(board.actions.map((x) => x.proposal_id)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(board.actions[0].undo_until).toBe(NOW + 7 * DAY);
  });
});

describe('E6 · 复活成功率（满 30 天才核算）', () => {
  it('40 天前复活且仍 warm → 100%；窗口内复活不足 30 天 → unavailable', () => {
    const audits = [
      a({ action: 'echo_action', ts: NOW - 40 * DAY, detail: { status: 'resurrect', action: 'resurrect', mem_id: 'm1', tier: 'T0' } }),
    ];
    const warm = buildEchoLoopBoard({ audits, memories: [mem({ mem_id: 'm1', decay_class: 'warm' })], now: NOW });
    expect(warm.revivalSuccessRate).toMatchObject({ value: 100, quality: 'actual' });
    const cold = buildEchoLoopBoard({ audits, memories: [mem({ mem_id: 'm1', decay_class: 'cold' })], now: NOW });
    expect(cold.revivalSuccessRate.value).toBe(0);
    const recent = buildEchoLoopBoard({
      audits: [a({ action: 'echo_action', detail: { status: 'resurrect', action: 'resurrect', mem_id: 'm1' } })],
      memories: [mem({ mem_id: 'm1' })], now: NOW,
    });
    expect(recent.revivalSuccessRate.value).toBeNull();
    // 2027-01-01（用户）：不可核算也要讲数据在哪——已复活次数与最早一次的天数进 reason
    expect(recent.revivalSuccessRate.reason).toContain('已复活 1 次');
    expect(recent.revivalSuccessRate.reason).toContain('满 30 天观察期');
    const none = buildEchoLoopBoard({ audits: [], memories: [], now: NOW });
    expect(none.revivalSuccessRate.reason).toContain('还没有任何复活事件');
  });

  it('auditBytesToday：接了 digest 给估算真值；没接保持不可核算不编数', () => {
    const withBytes = buildEchoLoopBoard({ audits: [], memories: [], now: NOW, auditBytesToday: 1536 });
    expect(withBytes.auditDailyBytes).toMatchObject({ value: 1536, quality: 'estimated' });
    expect(withBytes.auditDailyBytes.source).toContain('JSON');
    const noBytes = buildEchoLoopBoard({ audits: [], memories: [], now: NOW });
    expect(noBytes.auditDailyBytes).toMatchObject({ value: null, quality: 'unavailable' });
  });
});

describe('E6 · 六态分布只认 echo_state 行', () => {
  it('按 state 聚合；没有行时为空（classic 不产生）', () => {
    const audits = [
      a({ action: 'echo_state', detail: { state: 'ok' } }),
      a({ action: 'echo_state', detail: { state: 'ok' } }),
      a({ action: 'echo_state', detail: { state: 'verify', verify: 1 } }),
    ];
    const board = buildEchoLoopBoard({ audits, memories: [], now: NOW });
    expect(board.stateTotal).toBe(3);
    expect(board.states).toEqual([{ state: 'ok', count: 2 }, { state: 'verify', count: 1 }]);
  });
});

describe('E6 · 2027-01-01 修复：signals 对象映射 / 文风与 T1 档位', () => {
  it('signals 为对象映射 {S2:{count,weighted}} 时也能识别独立信号与 S4', () => {
    const audits = [
      a({ action: 'recall', request_id: 'rc1' }),
      a({ action: 'recall', request_id: 'rc2' }),
      a({ action: 'auto_feedback_decision', detail: { decision: 'confirm', signals: { S1: { count: 1 }, S2: { count: 2 } } } }),
      a({ action: 'auto_feedback_decision', detail: { decision: 'confirm', signals: { S2: { count: 1 }, S12: { count: 1, weighted: 1.7 } } } }),
      a({ action: 'auto_feedback_decision', detail: { decision: 'reject', signals: { S4: { count: 1 } } } }),
    ];
    const board = buildEchoLoopBoard({ audits, memories: [], now: NOW });
    // 2 条 confirm 中 1 条带非自证信号 S12 → 50%
    expect(board.independentShare).toMatchObject({ value: 50, quality: 'actual' });
    // 1 条含 S4 / 2 次召回 → 50%
    expect(board.reaskRate).toMatchObject({ value: 50, quality: 'actual' });
  });

  it('echoStyle 与 lifecycleAuto 进快照；T1=shadow 时净化吞吐为 0 并带原因', () => {
    const shadow = buildEchoLoopBoard({
      audits: [], memories: [], now: NOW,
      echoStyle: 'glance-v2', lifecycleAuto: { mode: 'active', t0: 'active', t1: 'shadow' },
    });
    expect(shadow.echoStyle).toBe('glance-v2');
    expect(shadow.lifecycleAuto.t1).toBe('shadow');
    expect(shadow.purificationThroughput.value).toBe(0);
    expect(shadow.purificationThroughput.reason).toContain('影子档');

    const active = buildEchoLoopBoard({
      audits: [], memories: [], now: NOW,
      echoStyle: 'glance-v2', lifecycleAuto: { mode: 'active', t0: 'active', t1: 'active' },
    });
    expect(active.purificationThroughput.reason).toBeUndefined();
  });
});
