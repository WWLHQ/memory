// 2027-01-01：反馈看板 · 生命周期 · 候选明细分页（默认每页 10 条，与全站 shared/paginate 同口径）
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ collect: vi.fn(), plan: vi.fn() }));

vi.mock('../metrics.ts', () => ({
  FEEDBACK_WINDOW_DAYS: 30,
  collectFeedbackLoopSnapshot: h.collect,
}));
vi.mock('../../lifecycle/lifecycleOpApi.ts', () => ({ planLifecycle: h.plan, undoLifecycleAction: vi.fn() }));
vi.mock('../../kernel.ts', () => ({ getKernel: () => ({ gcFull: vi.fn() }), getKernelStorage: () => ({}) }));
vi.mock('../../shared/hostTheme.ts', () => ({ useHostTheme: () => 'light' }));
vi.mock('../../shared/actionLog.ts', () => ({ uiLog: vi.fn() }));
vi.mock('../../shared/shellNavigate.ts', () => ({ requestShellView: vi.fn() }));

import { FeedbackLoopPage } from '../FeedbackLoopPage.tsx';

const NOW = Date.UTC(2027, 0, 1, 2, 0);

function metric(key: string, value: number | null) {
  return {
    key, label: key, target: '—',
    metric: { value, unit: 'count' as const, quality: 'actual' as const, source: 'audit' },
    note: '',
  };
}

const SNAPSHOT = {
  windowDays: 30,
  generatedAt: NOW,
  metrics: [metric('coverage', 10), metric('strong_labels', 3)],
  lifecycle: [{ cls: 'hot', count: 2 }],
  lifecycleBoard: {
    columns: [
      { key: 'candidate', label: '候选', metric: { value: 12, unit: 'count', quality: 'actual', source: 'plan' }, note: '' },
      { key: 'approved', label: '批准', metric: { value: 0, unit: 'count', quality: 'actual', source: 'audit' }, note: '' },
      { key: 'applied', label: '生效', metric: { value: 0, unit: 'count', quality: 'actual', source: 'audit' }, note: '' },
      { key: 'rolled_back', label: '回滚', metric: { value: 0, unit: 'count', quality: 'actual', source: 'audit' }, note: '' },
    ],
    blocked: 0, conflict: 0, signature: { signed: 0, unsigned: 0 },
  },
  echoLoop: {
    receiptWindowHours: 24,
    receiptCoverage: metric('receipt', 0), zeroClickShare: metric('zero', 0), independentShare: metric('ind', 0),
    reaskRate: metric('reask', 0), correctionRate: metric('corr', 0), purificationThroughput: metric('purify', 0),
    autoRollbackRate: metric('rollback', 0), mistouch: metric('mistouch', 0), revivalSuccessRate: metric('revival', 0),
    auditDailyBytes: metric('bytes', null), states: [], stateTotal: 0, actions: [],
  },
  policy: { enabled: false, windowDays: 30, rejectDowngradeThreshold: 3, autoMode: 'active', evolutionMode: 'suggest', weights: { w_f: 0.3, w_i: 0.3, w_c: 0.2, w_a: 0.2 }, source: 'default' as const },
  purification: { dryRun: true as const, scanned: 1, migrated: 0, summariesCreated: 0, mergedOriginals: 0, compressed: 0 },
  empty: false,
};

function candidates(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    proposal_id: `prop_${i}`, mem_id: `mem_${i}`, project_id: 'P1', action: 'archive',
    stage: 'candidate', risk: 'low', reason: `理由 ${i}`, evidence_count: 2,
    target_reflection_id: null, target_version: 1, target_content_hash: 'h',
  }));
}

describe('反馈看板 · 候选明细分页', () => {
  it('12 条候选：默认每页 10 条，第 2 页 2 条；切 20 条/页回第 1 页', async () => {
    h.plan.mockResolvedValue({ action: 'plan', count: 12, candidates: candidates(12), dry_run: true, writes: 0, project_id: null });
    h.collect.mockResolvedValue(SNAPSHOT);
    render(<FeedbackLoopPage />);
    await waitFor(() => expect(screen.getByTestId('fb-tab-lifecycle')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('fb-tab-lifecycle'));

    expect(screen.getAllByTestId('fb-life-row')).toHaveLength(10);
    expect(screen.getByTestId('fb-life-cand-foot')).toHaveTextContent('显示 1–10 / 共 12 条');

    fireEvent.click(screen.getByTestId('pg-page-2'));
    expect(screen.getAllByTestId('fb-life-row')).toHaveLength(2);
    expect(screen.getByTestId('fb-life-cand-foot')).toHaveTextContent('显示 11–12 / 共 12 条');

    fireEvent.change(screen.getByTestId('pg-size'), { target: { value: '20' } });
    expect(screen.getAllByTestId('fb-life-row')).toHaveLength(12);
    expect(screen.getByTestId('fb-life-cand-foot')).toHaveTextContent('显示 1–12 / 共 12 条');
  });

  it('候选不再硬截 200 条：205 条候选全量分页（首页 10 / 共 205）', async () => {
    h.plan.mockResolvedValue({ action: 'plan', count: 205, candidates: candidates(205), dry_run: true, writes: 0, project_id: null });
    h.collect.mockResolvedValue(SNAPSHOT);
    render(<FeedbackLoopPage />);
    await waitFor(() => expect(screen.getByTestId('fb-tab-lifecycle')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('fb-tab-lifecycle'));

    expect(screen.getAllByTestId('fb-life-row')).toHaveLength(10);
    expect(screen.getByTestId('fb-life-cand-foot')).toHaveTextContent('共 205 条');
    expect(screen.getByTestId('pg-info')).toHaveTextContent('第 1 / 21 页');
  });
});
