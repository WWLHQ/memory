// 2026-12-06 实测回归：首页「客户端 MCP 开关状态未知」红条的真因不是配置读不到，
// 而是 iframe 宿主桥往返被渲染层长任务挤掉（bridge p50 38ms / p90 7.6s / p99 34s，
// 同刻主进程 ipc 仅 0–45ms）。契约：
// ① 一次「瞬时没读到」不下结论、不弹红条（12 秒后自动复核）；
// ② 连续两次都没读到才算真的读不到，弹红条并保留「重读」；
// ③ 「重读」只重取 MCP 这一路，不重读整本账本（loadOverview 不得再被调用）。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { OverviewSnapshot } from '../../shell/overview.ts';
import { emptyLayerGraph } from '../../../core/memagent/layerGraph.ts';

const h = vi.hoisted(() => ({
  loadOverview: vi.fn(),
  loadMcpPanel: vi.fn(),
  loadSystemUsage: vi.fn(),
}));

vi.mock('../../shell/overview.ts', () => ({
  loadOverview: h.loadOverview,
  loadMcpPanel: h.loadMcpPanel,
  loadSystemUsage: h.loadSystemUsage,
}));
vi.mock('../../kernel.ts', () => ({ rebuildKernelForDataPlane: vi.fn() }));
vi.mock('../../shared/hostTheme.ts', () => ({ useHostTheme: () => 'light' }));
vi.mock('../../shared/shellNavigate.ts', () => ({ requestShellView: vi.fn() }));
// 12 秒巡检压到 60ms：只为验证「第几次失败才降级」，不改变判定逻辑本身
vi.mock('../../shared/mcpSwitch.ts', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../shared/mcpSwitch.ts')>();
  return { ...m, MCP_SWITCH_POLL_MS: 500 };
});

import { OverviewPage } from '../OverviewPage.tsx';

const MCP_MISS = {
  ok: false,
  available: true,
  endpoint: null,
  clients: [],
  error: '本机界面忙，这次没读到（稍后自动重试）',
  transient: true,
};

function snap(over: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  return {
    loadedAt: Date.now(),
    kernelMode: 'host',
    storageError: null,
    gains: [],
    raw: { gains: [], anomalies: [], activeMemories: [], todos: [] },
    pendingSync: 0,
    sync: { lastReconcileAt: 0, pendingSync: 0, wired: false },
    recentRecalls: [],
    health: { status: 'ok', detail: 'HTTP 200', checkedAt: 1 },
    session: true,
    billing: { status: 'ok', detail: '1 个引擎厂商实时可查', live: 1, total: 1 },
    facts: { memories: 7, audits: 12, writeToday: 1, recallToday: 2, conflicts: 1 },
    strata: [{ layer: 'L1', count: 7 }],
    effectGains: [],
    graph: emptyLayerGraph(),
    recentAudits: { ok: true, rows: [], total: 12, error: null },
    today: { ok: true, write: 1, recall: 2, graft: 0, filtered: 0, error: null },
    token: { ok: true, savedPct: 40, recallCount: 2, savedTokens: 600, series: [900, 600], error: null },
    refine: {
      ok: true, available: true, error: null,
      view: {
        summary: {
          enabled: true, pending: 0, done: 0, failed: 0, skipped: 0,
          day: '2026-12-06', day_rows: 0, cap_enabled: false, cap_rows: 0, day_limit: null, day_left: null,
          max_engines_per_call: 3, stop_codes: {}, updated_at: 1, queue_path: 'q.json',
        },
        engine: { loaded: true, usable: true },
      },
    },
    mcp: MCP_MISS,
    engines: { ok: true, available: true, engines: [], error: null },
    dataRoot: { available: true, root: 'D:\\data', error: null },
    systemUsage: { ok: true, checkedAt: 1, cpuPct: 12, memUsedBytes: 1, memTotalBytes: 2, memPct: 50, error: null },
    l0Write: { available: true, unlocked: true, detail: null },
    ...over,
  };
}

describe('MCP 客户端读不到：瞬时 vs 真读不到', () => {
  beforeEach(() => {
    h.loadOverview.mockReset();
    h.loadMcpPanel.mockReset();
    h.loadSystemUsage.mockReset();
    h.loadMcpPanel.mockResolvedValue(MCP_MISS);
    h.loadSystemUsage.mockResolvedValue({
      ok: true, checkedAt: 2, cpuPct: 13, memUsedBytes: 1, memTotalBytes: 2, memPct: 50, error: null,
    });
  });

  it('第一次瞬时没读到：不弹「开关状态未知」红条（不上来就吓人）', async () => {
    h.loadOverview.mockResolvedValue(snap());
    render(<OverviewPage />);
    await screen.findByTestId('home-gains');
    // 首轮渲染完成即成断言：此时只失败过 1 次（loadOverview 那次），不该降级
    expect(screen.queryByTestId('home-mcp-switch')).toBeNull();
  });

  it('连续两次都没读到才弹红条；「重读」只重取这一路（不重读账本）', async () => {
    h.loadOverview.mockResolvedValue(snap());
    render(<OverviewPage />);
    await screen.findByTestId('home-gains');

    const alert = await screen.findByTestId('home-mcp-switch-alert');
    expect(alert.textContent).toContain('客户端 MCP 开关状态未知');

    const overviewCalls = h.loadOverview.mock.calls.length;
    const mcpCalls = h.loadMcpPanel.mock.calls.length;
    fireEvent.click(screen.getByTestId('mcp-switch-reload'));
    await waitFor(() => expect(h.loadMcpPanel.mock.calls.length).toBeGreaterThan(mcpCalls));
    // 只多了一次 MCP 读取：整页 loadOverview 一次都没重跑（不再搬 35MB 账本）
    expect(h.loadOverview.mock.calls.length).toBe(overviewCalls);
    // 失败要留可见回执，不能点了像没反应
    expect(await screen.findByTestId('mcp-switch-reload-note')).toBeTruthy();
  });
});
