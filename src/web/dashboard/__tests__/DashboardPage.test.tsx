// 仪表盘页面渲染单测：确认四卡 / 召回行 / 审计行 / 告警 / 空态都按真实快照落位。
// 只 mock 数据加载（loadOverview），页面组件与样式原样运行。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DashboardPage } from '../DashboardPage.tsx';
import { loadOverview, type OverviewSnapshot } from '../../shell/overview.ts';

vi.mock('../../shell/overview.ts', () => ({ loadOverview: vi.fn() }));

const mocked = vi.mocked(loadOverview);

function snap(over: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  return {
    loadedAt: 1_800_000_000_000,
    kernelMode: 'host',
    storageError: null,
    gains: [],
    raw: { gains: [], anomalies: [], activeMemories: [], todos: [] },
    pendingSync: 0,
    health: { status: 'ok', detail: '127.0.0.1:8204 · 12ms', checkedAt: 1 },
    session: true,
    billing: { status: 'ok', detail: 'ok', live: 2, total: 3 },
    facts: { memories: 1234, audits: 5678, writeToday: 9, recallToday: 34, conflicts: 1, coldOrArchived: 2 },
    sync: { lastReconcileAt: 1_799_999_000_000, pendingSync: 3, wired: true },
    strata: [{ layer: 'L1', count: 10 }, { layer: 'L2', count: 5 }],
    recentRecalls: [{
      query: '连接池为什么超时', hits: 4, qualityPct: 87.2, layers: ['L2', 'L3'],
      at: 1_799_999_500_000, request_id: 'req_1',
    }],
    recentMemories: [],
    conflictQueue: { ok: true, count: 2, error: null },
    effectGains: [],
    graph: { nodes: [], edges: [] } as unknown as OverviewSnapshot['graph'],
    recentAudits: {
      ok: true, total: 90,
      rows: [{ t: '12:00:01', action: 'recall', memo: '命中 4 条' }], error: null,
    },
    today: { ok: true, write: 12, recall: 34, graft: 5, filtered: 2, error: null },
    token: { ok: true, savedPct: 62.5, recallCount: 4, savedTokens: 1000, series: [10, 30, 20], error: null },
    refine: {
      ok: true, available: true, error: null,
      view: {
        summary: {
          enabled: true, pending: 3, done: 10, failed: 1, skipped: 0, day: '2026-12-13', day_rows: 10,
          cap_enabled: true, cap_rows: 500, day_limit: 500, day_left: 490, max_engines_per_call: 3,
          stop_codes: {}, updated_at: 1, queue_path: 'q.json',
        },
        engine: { loaded: true, usable: true },
      },
    },
    mcp: {
      ok: true, available: true, endpoint: 'http://127.0.0.1:8204/mcp', error: null,
      clients: [
        { id: 'qoder', name: 'Qoder', state: 'wired', label: '已接入', detail: '' },
        { id: 'claude', name: 'Claude', state: 'missing_auth', label: '缺令牌', detail: '' },
      ],
    },
    engines: { ok: true, available: true, error: null, engines: [{ name: 'kimi', model: 'k2', latencyMs: 12 }] },
    dataRoot: { available: true, root: 'D:\\MultiAgent Memory', error: null },
    systemUsage: { ok: true, checkedAt: 1, cpuPct: 3.2, memUsedBytes: 2 * 1024 ** 3, memTotalBytes: 32 * 1024 ** 3, memPct: 6.25, error: null },
    l0Write: { available: true, unlocked: false, detail: null },
    ...over,
  } as OverviewSnapshot;
}

beforeEach(() => mocked.mockReset());

describe('DashboardPage', () => {
  it('用真实快照渲染四卡、召回行与审计行', async () => {
    mocked.mockResolvedValue(snap());
    render(<DashboardPage />);

    expect(await screen.findByTestId('kpi-memories')).toBeTruthy();
    expect(document.querySelectorAll('.db-kpi .af-stat')).toHaveLength(4);
    expect(screen.getByTestId('kpi-memories').textContent).toContain('1,234');
    expect(screen.getByTestId('kpi-recall').textContent).toContain('34');
    expect(screen.getByText('连接池为什么超时')).toBeTruthy();
    expect(screen.getByText('命中 4 条')).toBeTruthy();
    expect(screen.getByText(/层级分布/)).toBeTruthy();
  });

  it('L0 未解锁时给出告警与安全页入口', async () => {
    mocked.mockResolvedValue(snap());
    render(<DashboardPage />);
    // 顶部告警条与「需要处理」清单都会列出同一条，因此用 All
    const alerts = await screen.findAllByText(/写密钥未解锁/);
    expect(alerts.length).toBeGreaterThan(0);
    expect(screen.getAllByText('去安全页解锁')[0].getAttribute('href')).toBe('security.html');
  });

  it('账本读不到时显示原因，且 KPI 不补 0', async () => {
    mocked.mockResolvedValue(snap({ storageError: 'kernel down', facts: null }));
    render(<DashboardPage />);
    expect((await screen.findAllByText(/读取失败：kernel down/)).length).toBeGreaterThan(0);
    const kpi = screen.getByTestId('kpi-memories');
    expect(kpi.textContent).toContain('未取数');
    expect(kpi.textContent).not.toContain('1,234');
  });

  it('没有召回记录时说明是「没有行」而不是 0 次', async () => {
    mocked.mockResolvedValue(snap({ recentRecalls: [] }));
    render(<DashboardPage />);
    expect(await screen.findByText(/近 1 小时没有真实召回记录/)).toBeTruthy();
  });
});
