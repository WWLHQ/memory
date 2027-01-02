// 2027-01-01：反馈看板状态口径修复——
// ① 不可核算（muted）不得混进「需关注」文案与计数；② auto_feedback_coverage / auto_feedback_decisions 有独立 tone，
// 不再落到 default:'ok'；③ 六态空态按真实 echoStyle 说明，不再硬写 classic。
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({ collect: vi.fn(), plan: vi.fn() }));

vi.mock('../metrics.ts', () => ({
  FEEDBACK_WINDOW_DAYS: 30,
  collectFeedbackLoopSnapshot: h.collect,
}));
vi.mock('../../lifecycle/lifecycleOpApi.ts', () => ({ planLifecycle: h.plan }));
vi.mock('../../kernel.ts', () => ({ getKernel: () => ({ gcFull: vi.fn() }), getKernelStorage: () => ({}) }));
vi.mock('../../shared/hostTheme.ts', () => ({ useHostTheme: () => 'light' }));
vi.mock('../../shared/actionLog.ts', () => ({ uiLog: vi.fn() }));
vi.mock('../../shared/shellNavigate.ts', () => ({ requestShellView: vi.fn() }));

import { FeedbackLoopPage } from '../FeedbackLoopPage.tsx';

const NOW = Date.UTC(2027, 0, 1, 4, 0);

function metric(key: string, label: string, value: number | null, unit: 'count' | 'percent' = 'count') {
  return {
    key, label, target: '—',
    metric: {
      value, unit,
      quality: value === null ? ('unavailable' as const) : ('actual' as const),
      source: 'audit',
      ...(value === null ? { reason: '窗口内无样本，分母为 0' } : {}),
    },
    note: '',
  };
}

const un = (source = 'audit') => ({ value: null, unit: 'percent' as const, quality: 'unavailable' as const, source, reason: '分母为 0' });

const SNAPSHOT = {
  windowDays: 30,
  generatedAt: NOW,
  metrics: [
    metric('coverage', '反馈覆盖率', 0, 'percent'),
    metric('strong_labels', '明确反馈量', 1),
    metric('evidence_thin', '证据不足率', 0.5, 'percent'),
    metric('reject_rate', '拒绝占比', null, 'percent'),
    metric('attributable', '反馈可归因', null, 'percent'),
    metric('implicit_capture', '隐式采信自动提交', 1567),
    metric('feedback_driven_purification', '反馈驱动净化', 0),
    metric('purification_cycle', '单周期净化（只读）', 0),
    metric('auto_feedback_coverage', '自动回显覆盖率', 12.5, 'percent'),
    metric('auto_feedback_decisions', '自动裁决（无需人工）', 0),
  ],
  lifecycle: [{ cls: 'hot', count: 2 }],
  lifecycleBoard: {
    columns: [
      { key: 'candidate', label: '候选', metric: { value: 0, unit: 'count', quality: 'actual', source: 'plan' }, note: '' },
      { key: 'approved', label: '批准', metric: { value: 0, unit: 'count', quality: 'actual', source: 'audit' }, note: '' },
      { key: 'applied', label: '生效', metric: { value: 0, unit: 'count', quality: 'actual', source: 'audit' }, note: '' },
      { key: 'rolled_back', label: '回滚', metric: { value: 0, unit: 'count', quality: 'actual', source: 'audit' }, note: '' },
    ],
    blocked: 0, conflict: 0, signature: { signed: 0, unsigned: 0 },
  },
  policy: { enabled: true, windowDays: 14, rejectDowngradeThreshold: 2, autoMode: 'active', evolutionMode: 'suggest', weights: { w_f: 0, w_i: 0, w_c: 0, w_a: 0 }, source: 'growth:v1' as const },
  purification: { dryRun: true as const, scanned: 9000, migrated: 0, summariesCreated: 0, mergedOriginals: 0, compressed: 0 },
  empty: false,
  echoLoop: {
    receiptWindowHours: 24,
    receiptCoverage: un(), zeroClickShare: un(), independentShare: un(), reaskRate: un(), correctionRate: un(),
    purificationThroughput: { value: 0, unit: 'count' as const, quality: 'actual' as const, source: 'audit', reason: 'T1 当前为影子档（只观察不执行）' },
    autoRollbackRate: un(), mistouch: un(), revivalSuccessRate: un(), auditDailyBytes: un(),
    states: [], stateTotal: 0,
    echoStyle: 'glance-v2' as const,
    lifecycleAuto: { mode: 'active', t0: 'active', t1: 'shadow' as const },
    actions: [],
  },
};

describe('2027-01-01 反馈看板状态口径修复', () => {
  it('需关注只含 warn/bad：顶栏与清单不含不可核算项，计数一致', async () => {
    h.plan.mockResolvedValue({ action: 'plan', count: 0, candidates: [], dry_run: true, writes: 0, project_id: null });
    h.collect.mockResolvedValue(SNAPSHOT);
    render(<FeedbackLoopPage />);
    await waitFor(() => expect(screen.getByTestId('fb-flow')).toBeInTheDocument());

    // 5 项需关注（coverage / strong_labels / feedback_driven_purification / auto_feedback_coverage / auto_feedback_decisions）
    expect(screen.getByTestId('fb-summary')).toHaveTextContent('3 达标 · 5 需关注 · 2 不可核算');
    const banner = screen.getAllByTestId('fb-attention')[0];
    expect(banner).toHaveTextContent('需关注 5 项');
    expect(banner).not.toHaveTextContent('拒绝占比');
    // 原「需关注 4 项」徽标与清单同口径
    const card = screen.getAllByTestId('fb-attention')[1];
    expect(card).toHaveTextContent('5 项');
    expect(card).not.toHaveTextContent('拒绝占比');
  });

  it('自动回显覆盖率 12.5% 判需关注，自动裁决 0 条判需关注（不再落到 default ok）', async () => {
    h.plan.mockResolvedValue({ action: 'plan', count: 0, candidates: [], dry_run: true, writes: 0, project_id: null });
    h.collect.mockResolvedValue(SNAPSHOT);
    render(<FeedbackLoopPage />);
    await waitFor(() => expect(screen.getByTestId('fb-flow')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('fb-tab-metrics'));
    const cov = await screen.findByTestId('fb-metric-auto_feedback_coverage');
    const dec = screen.getByTestId('fb-metric-auto_feedback_decisions');
    expect(cov.textContent).toContain('需关注');
    expect(dec.textContent).toContain('需关注');
    // 不可核算仍是 muted，不混入需关注
    expect(screen.getByTestId('fb-metric-reject_rate').textContent).toContain('不可核算');
  });

  it('六态空态按实际 echoStyle（glance-v2）说明，不再误写成 classic；T1 影子档写明', async () => {
    h.plan.mockResolvedValue({ action: 'plan', count: 0, candidates: [], dry_run: true, writes: 0, project_id: null });
    h.collect.mockResolvedValue(SNAPSHOT);
    render(<FeedbackLoopPage />);
    await waitFor(() => expect(screen.getByTestId('fb-flow')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('fb-tab-echo'));
    const states = await screen.findByTestId('fb-echo-states');
    expect(states).toHaveTextContent('glance-v2');
    const empty = states.querySelector('.metrics-empty');
    expect(empty?.textContent).toContain('当前回显文风为 glance-v2');
    expect(states.textContent).not.toContain('classic 文风不产生六态');
    expect(states.textContent).not.toContain('回显文风为 classic 时只出七段');
    expect(screen.getByTestId('fb-echo-actions')).toHaveTextContent('当前 T1=影子档');
  });

  it('自动动作流水：带表头 + 分页（默认每页 10 条，翻页可见余量）', async () => {
    h.plan.mockResolvedValue({ action: 'plan', count: 0, candidates: [], dry_run: true, writes: 0, project_id: null });
    const actions = Array.from({ length: 13 }, (_, i) => ({
      proposal_id: `p${i + 1}`, mem_id: `mem_${i + 1}`, project_id: 'P1',
      action: 'archive', tier: 'T1', status: 'tier_shadow', reason: '影子档', ts: NOW - i * 1000, undo_until: null,
    }));
    h.collect.mockResolvedValue({ ...SNAPSHOT, echoLoop: { ...SNAPSHOT.echoLoop, actions } });
    render(<FeedbackLoopPage />);
    await waitFor(() => expect(screen.getByTestId('fb-flow')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('fb-tab-echo'));
    const table = await screen.findByTestId('fb-action-table');
    // 表头六列
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent);
    expect(heads).toEqual(['时间', '动作', '档位', '状态', '对象', '备注 / 撤销']);
    // 第一页只渲染 10 行；枚举值译中文
    expect(table.querySelectorAll('tbody tr')).toHaveLength(10);
    expect(table.querySelector('tbody tr')?.textContent).toContain('影子档（只观察）');
    expect(screen.getByTestId('fb-action-foot')).toHaveTextContent('/ 共 13 条');
    // 翻到第 2 页 → 余下 3 行
    fireEvent.click(screen.getByTestId('pg-page-2'));
    expect(table.querySelectorAll('tbody tr')).toHaveLength(3);
  });
});
