// F4（2026-12-08）：反馈看板「闭环四段」每个 0 必须带原因。
// 用户质疑「数据到底接通没有」——静默的 0 与「没有数据」无法区分，本用例钉住四段的原因文案。
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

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

const NOW = Date.UTC(2026, 11, 8, 2, 0);

function metric(key: string, value: number | null, unit: 'count' | 'percent' = 'count') {
  return {
    key, label: key, target: '—',
    metric: { value, unit, quality: value === null ? ('unavailable' as const) : ('actual' as const), source: 'audit' },
    note: '',
  };
}

/** 全部为 0 的真实形状（当前账本窗口外的典型读数） */
const ZERO_SNAPSHOT = {
  windowDays: 30,
  generatedAt: NOW,
  metrics: [metric('coverage', 0, 'percent'), metric('strong_labels', 0), metric('evidence_thin', 0, 'percent'),
    metric('reject_rate', 0, 'percent'), metric('attributable', 0, 'percent'), metric('implicit_capture', 0),
    metric('feedback_driven_purification', 0), metric('purification_cycle', 0)],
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
  policy: { enabled: false, windowDays: 0, rejectDowngradeThreshold: 0, evolutionMode: 'suggest', weights: { w_f: 0, w_i: 0, w_c: 0, w_a: 0 }, source: 'default' as const },
  purification: { dryRun: true as const, scanned: 9000, migrated: 0, summariesCreated: 0, mergedOriginals: 0, compressed: 0 },
  empty: false,
};

describe('反馈看板 · 闭环四段原因（F4）', () => {
  it('四段都是 0 时逐段写明原因，不留静默空白', async () => {
    h.plan.mockResolvedValue({ action: 'plan', count: 0, candidates: [], dry_run: true, writes: 0, project_id: null });
    h.collect.mockResolvedValue(ZERO_SNAPSHOT);
    render(<FeedbackLoopPage />);
    await waitFor(() => expect(screen.getByTestId('fb-flow')).toBeInTheDocument());

    expect(screen.getByTestId('fb-flow-reason-feedback')).toHaveTextContent('窗口 30 天内 memory_op 裁决与反思显式反馈均为 0');
    expect(screen.getByTestId('fb-flow-reason-purify')).toHaveTextContent('只读演算');
    expect(screen.getByTestId('fb-flow-reason-growth')).toHaveTextContent('未启用');
    expect(screen.getByTestId('fb-flow-reason-growth')).toHaveTextContent('reject_downgrade 为 0');
    expect(screen.getByTestId('fb-flow-reason-lifecycle')).toHaveTextContent('需管理员或私有项目 owner 审批后执行');
  });

  it('读数不可核算（null）时原因写「不可核算」，不冒充 0', async () => {
    h.plan.mockRejectedValue(new Error('plan unavailable'));
    h.collect.mockResolvedValue({
      ...ZERO_SNAPSHOT,
      metrics: ZERO_SNAPSHOT.metrics.map((m) => (m.key === 'strong_labels'
        ? metric('strong_labels', null) : m)),
      purification: { ...ZERO_SNAPSHOT.purification, migrated: null, error: '净化演算失败' },
      lifecycleBoard: {
        ...ZERO_SNAPSHOT.lifecycleBoard,
        columns: ZERO_SNAPSHOT.lifecycleBoard.columns.map((c) => (c.key === 'applied'
          ? { ...c, metric: { ...c.metric, value: null, quality: 'unavailable' as const } } : c)),
      },
    });
    render(<FeedbackLoopPage />);
    await waitFor(() => expect(screen.getByTestId('fb-flow')).toBeInTheDocument());

    expect(screen.getByTestId('fb-flow-reason-feedback')).toHaveTextContent('不可核算');
    expect(screen.getByTestId('fb-flow-reason-purify')).toHaveTextContent('净化演算失败');
    expect(screen.getByTestId('fb-flow-reason-lifecycle')).toHaveTextContent('不可核算');
  });
});
