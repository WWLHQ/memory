// 运行仪表盘派生层单测：只测纯函数，不渲染、不读真账本。
// 重点钉住「读不到不补 0」与「可用/不可用两种文案」——这是本页最容易退化的地方。
import { describe, expect, it } from 'vitest';
import type { OverviewSnapshot } from '../../shell/overview.ts';
import { barWidth, buildDashboardModel, fmtClock, fmtCount, fmtPct, sparkPoints } from '../dashboardModel.ts';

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
    ...over,
  } as OverviewSnapshot;
}

describe('格式：读不到给「未取数」，真实 0 给 0，不互补', () => {
  it('fmtCount / fmtPct / fmtClock 的边界', () => {
    expect(fmtCount(1234)).toBe('1,234');
    expect(fmtCount(0)).toBe('0');
    expect(fmtCount(null)).toBe('未取数');
    expect(fmtCount(Number.NaN)).toBe('未取数');
    expect(fmtPct(62.5)).toBe('62.5%');
    expect(fmtPct(null)).toBe('未取数');
    expect(fmtClock(0)).toBe('未取数');
    expect(fmtClock(null)).toBe('未取数');
  });

  it('sparkPoints：少于两点不画；多点按 min/max 归一', () => {
    expect(sparkPoints([])).toBe('');
    expect(sparkPoints([5])).toBe('');
    const pts = sparkPoints([0, 10]).split(' ');
    expect(pts).toHaveLength(2);
    expect(pts[0]).toBe('0.00,28.00');
    expect(pts[1]).toBe('100.00,2.00');
  });

  it('barWidth：0/负数/分母 0 → 0%，有量至少 1%', () => {
    expect(barWidth(0, 10)).toBe('0%');
    expect(barWidth(-1, 10)).toBe('0%');
    expect(barWidth(5, 0)).toBe('0%');
    expect(barWidth(1, 1000)).toBe('1%');
    expect(barWidth(5, 10)).toBe('50%');
  });
});

describe('模型：真实快照 → 四张 KPI + 告警 + 层级 + 运行态', () => {
  it('从既有字段直接取值，不另造指标', () => {
    const m = buildDashboardModel(snap());
    expect(m.kpis.map((k) => k.key)).toEqual(['memories', 'recall', 'audits', 'token']);
    expect(m.kpis[0]).toMatchObject({ value: '1,234', unit: '条', sub: '今日写入 12 条' });
    expect(m.kpis[1]).toMatchObject({ value: '34', sub: '嫁接 5 · 质量门拦截 2' });
    expect(m.kpis[2]).toMatchObject({ value: '5,678', sub: '最近 1 小时可见 1 条 · 全量 90' });
    expect(m.kpis[3]).toMatchObject({ value: '62.5%' });
    expect(m.kpis[3].series).toEqual([10, 30, 20]);
    expect(m.layers.map((l) => [l.layer, l.count, l.pct])).toEqual([['L1', 10, 100], ['L2', 5, 50]]);
    expect(m.layerMax).toBe(10);
    expect(m.recalls[0]).toMatchObject({ query: '连接池为什么超时', hits: 4, quality: '87%', layers: 'L2 · L3' });
    expect(m.runtime.find((r) => r.label === 'MCP 客户端')?.value).toBe('1 / 2 已接入');
    expect(m.runtime.find((r) => r.label === '补炼队列')?.value).toBe('待 3 · 完成 10 · 失败 1');
  });

  it('告警按真实状态汇总：账本失败 / L0 未解锁 / 冲突 / 补炼失败 / MCP 未接入 / 待回传', () => {
    const m = buildDashboardModel(snap({
      storageError: 'EACCES',
      l0Write: { available: true, unlocked: false, detail: 'locked' },
      pendingSync: 4,
    }));
    const tags = m.alerts.map((a) => a.tag);
    expect(tags).toEqual(['账本', 'L0', '冲突', '补炼', 'MCP', '同步']);
    expect(m.alerts[1]).toMatchObject({ tone: 'warn', href: 'security.html' });
    expect(m.alerts[3].text).toContain('1 行补炼失败');
  });

  it('读不到：facts=null / today.ok=false / token 未采样 → 全部「未取数」或未采样，绝不显示 0', () => {
    const m = buildDashboardModel(snap({
      facts: null,
      today: { ok: false, write: 0, recall: 0, graft: 0, filtered: 0, error: '账本不可读' },
      token: { ok: false, savedPct: null, recallCount: 0, savedTokens: 0, series: [], error: '无审计' },
      strata: null,
      mcp: { ok: false, available: false, endpoint: null, clients: [], error: '非桌面壳' },
      refine: { ok: false, available: false, view: null, error: '非桌面壳' },
      engines: { ok: false, available: false, engines: [], error: '非桌面壳' },
      dataRoot: { available: false, root: null, error: '非桌面壳' },
      systemUsage: { ok: false, checkedAt: 1, cpuPct: null, memUsedBytes: null, memTotalBytes: null, memPct: null, error: '非桌面壳' },
    }));
    expect(m.kpis[0].value).toBe('未取数');
    expect(m.kpis[1].value).toBe('未取数');
    expect(m.kpis[1].sub).toContain('账本不可读');
    expect(m.kpis[3].value).toBe('未采样');
    expect(m.layers).toEqual([]);
    expect(m.runtime.find((r) => r.label === 'MCP 客户端')?.value).toBe('不可用');
    expect(m.runtime.find((r) => r.label === '整机占用')?.value).toBe('未取数');
    expect(m.footer.dataRoot).toBe('非桌面壳');
  });

  it('同一快照两次派生深度相等（可重复渲染/可快照）', () => {
    const s = snap();
    expect(JSON.stringify(buildDashboardModel(s))).toBe(JSON.stringify(buildDashboardModel(s)));
  });
});
