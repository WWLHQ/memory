// 2026-12-02 首页按 design/ui/首页_插入总览模块_设计稿.html 全页改造：
// ① KPI = .home-kpi 五卡（8px 圆角、25px mono 主值、来源行 + 审计入口）；
// ② 总览模块 = .ov-module（左图谱/异常/审计，右今日/TOKEN/补炼/MCP/引擎）；
// ③ 下方 = 需要处理 / 近 1 小时召回 / 运行状态 / 快捷入口 / 记忆层级，全部真实数据；
// ④ 页头 = 首页 + 本机主源/同步/L0 + 刷新/写入记忆（不再有登出/立即备份）。
// jsdom 不加载外链 CSS，版式靠读 overviewPage.css + homePage.css 钉住。
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { OverviewSnapshot, OverviewRefinePanel } from '../../shell/overview.ts';
import { emptyLayerGraph } from '../../../core/memagent/layerGraph.ts';

const css = [
  readFileSync(`${process.cwd()}/src/web/overview/overviewPage.css`, 'utf8'),
  readFileSync(`${process.cwd()}/src/web/overview/homePage.css`, 'utf8'),
].join('\n');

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

import { OverviewPage } from '../OverviewPage.tsx';

const FIVE_GAINS = [
  { icon: '🪙', title: 'Token 节省', big: '0%', desc: '本周期共 <b>2 次召回</b>，每次平均带 <b>750t</b> 上下文；带得越少，Agent 越省', src: '内核账本 · 每次召回实算' },
  { icon: '⚡', title: '记忆命中总量', big: '4 条命中', desc: '跨会话召回 <b>2 次</b>，累计命中 <b>4 条</b>记忆', src: '内核账本 · 每次命中实算' },
  { icon: '🔁', title: '按项目共享', big: '3 条 · 2 域', desc: '一次写入，同项目内的 Agent 都能命中；目前这批记忆分布在 <b>2 个</b>项目域', src: '内核账本 · 按项目统计' },
  { icon: '🔀', title: '跨 Agent 复用', big: '5 次', desc: '其他 Agent 命中本 Agent 写入的记忆共 <b>5 次</b>；涉及 1 个来源 Agent、2 个使用 Agent', src: '内核账本 · 按 Agent 归属实算' },
  { icon: '💸', title: '模型成本节省', big: '¥0.002', desc: '本周期共 <b>2 次召回</b>，累计少注入 <b>1,000t</b>；金额按你设的单价折算，属估算值', src: '内核账本 · 按单价折算' },
];

/** 可用补炼队列视图（真实 RefineQueueView 形状，面板完整渲染用） */
const REFINED_VIEW = {
  summary: {
    enabled: true, pending: 2, done: 3, failed: 1, skipped: 0,
    day: '2026-11-21', day_rows: 6, cap_enabled: true, cap_rows: 500, day_limit: 500, day_left: 494,
    max_engines_per_call: 3, stop_codes: { thin_l1: 1 }, updated_at: 1, queue_path: 'refine-queue.json',
  },
  engine: { loaded: true, usable: true },
};

const MCP_OK = { ok: true, available: true, endpoint: '127.0.0.1:8204', clients: [], error: null };
const ENGINES_OK = { ok: true, available: true, engines: [{ name: 'deepseek', model: 'deepseek-chat', latencyMs: 420 }], error: null };
const TODAY_OK = { ok: true, write: 1, recall: 2, graft: 0, filtered: 0, error: null };
const REFINE_OK: OverviewRefinePanel = { ok: true, available: true, view: REFINED_VIEW, error: null };

function snap(over: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  return {
    loadedAt: Date.UTC(2026, 10, 10, 1, 30, 0),
    kernelMode: 'host',
    storageError: null,
    gains: [],
    raw: { gains: [], anomalies: [], activeMemories: [], todos: [] },
    pendingSync: 0,
    sync: { lastReconcileAt: 0, pendingSync: 0, wired: false },
    recentRecalls: [
      { query: '首页信息架构', hits: 4, qualityPct: 92, layers: ['L1', 'L4'], at: Date.UTC(2026, 10, 10, 1, 20, 0), request_id: 'req_7f3a' },
      { query: 'MCP 客户端配置', hits: 2, qualityPct: null, layers: ['L1'], at: Date.UTC(2026, 10, 10, 1, 10, 0), request_id: '' },
    ],
    health: { status: 'ok', detail: 'HTTP 200', checkedAt: 1 },
    session: true,
    billing: { status: 'ok', detail: '1 个引擎厂商实时可查', live: 1, total: 1 },
    facts: { memories: 7, audits: 12, writeToday: 1, recallToday: 2, conflicts: 1 },
    strata: [{ layer: 'L1', count: 7 }],
    effectGains: FIVE_GAINS,
    graph: emptyLayerGraph(),
    recentAudits: { ok: true, rows: [], total: 12, error: null },
    today: TODAY_OK,
    token: { ok: true, savedPct: 40, recallCount: 2, savedTokens: 600, series: [900, 600], error: null },
    refine: REFINE_OK,
    mcp: MCP_OK,
    engines: ENGINES_OK,
    dataRoot: { available: true, root: 'D:\\data', error: null },
    systemUsage: { ok: true, checkedAt: 1, cpuPct: 12.3, memUsedBytes: 8 * 1024 ** 3, memTotalBytes: 16 * 1024 ** 3, memPct: 50, error: null },
    l0Write: { available: true, unlocked: true, detail: null },
    ...over,
  };
}

describe('首页 KPI 五卡：设计稿版式契约', () => {
  it('五卡网格 5 等份轨道，卡 = 8px 圆角 + 左侧 2px 色条', () => {
    expect(css).toMatch(/\.hm-page \.home-kpis\s*\{[^}]*grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
    expect(css).toMatch(/\.hm-page \.home-kpi\s*\{[^}]*border-radius:\s*8px/);
    expect(css).toMatch(/\.hm-page \.home-kpi::before\s*\{[^}]*width:\s*2px/);
  });

  it('主值 = mono 25px，来源行小字，不再有 af-stat 的 k/v/d 结构', () => {
    expect(css).toMatch(/\.hm-page \.home-kpi \.hk-value\s*\{[^}]*font:\s*700 25px\/1\.1 var\(--mono\)/);
    expect(css).toMatch(/\.hm-page \.home-kpi \.hk-foot\s*\{[^}]*font-size:\s*9px/);
  });
});

describe('效果证据五卡：结构与顺序（真实渲染）', () => {
  beforeEach(() => {
    h.loadOverview.mockReset();
    h.loadMcpPanel.mockReset();
    h.loadSystemUsage.mockReset();
    h.loadMcpPanel.mockResolvedValue(MCP_OK);
    h.loadSystemUsage.mockResolvedValue({ ok: true, checkedAt: 2, cpuPct: 13.4, memUsedBytes: 9 * 1024 ** 3, memTotalBytes: 16 * 1024 ** 3, memPct: 56.3, error: null });
  });

  it('五卡同容器、同 class，hk-top/hk-value/hk-foot 齐全；图标 emoji 不渲染', async () => {
    h.loadOverview.mockResolvedValue(snap());
    render(<OverviewPage />);
    const wrap = await screen.findByTestId('home-gains');
    const cards = screen.getAllByTestId('home-gain-card');
    expect(cards).toHaveLength(5);
    for (const card of cards) {
      expect(card.parentElement).toBe(wrap);
      expect(card.className).toContain('home-kpi');
      expect(card.querySelector('.hk-top')).not.toBeNull();
      expect(card.querySelector('.hk-value')).not.toBeNull();
      expect(card.querySelector('.hk-foot')).not.toBeNull();
      expect(card.querySelector('.hk-label')!.textContent).not.toMatch(/[🪙⚡🔁🔀💸]/u);
    }
    // 顺序即契约：跨 Agent 复用插在「按项目共享」与「模型成本节省」之间（用户指定）
    const titles = cards.map((c) => c.querySelector('.hk-label')!.textContent);
    expect(titles).toEqual(['Token 节省', '记忆命中总量', '按项目共享', '跨 Agent 复用', '模型成本节省']);
    // 真实徽标不冒充窗口：Token 卡写「全部」、效率卡写「累计」；账本没有「近 30 天」聚合
    expect(wrap.textContent).toContain('累计');
    expect(wrap.textContent).toContain('全部');
    expect(wrap.textContent).not.toContain('近 30 天');
  });

  it('右栏顺序：运行状态置顶 → 今日概览 → TOKEN → 补炼 → MCP → 引擎', async () => {
    h.loadOverview.mockResolvedValue(snap());
    render(<OverviewPage />);
    await waitFor(() => expect(screen.getByTestId('home-status')).toBeInTheDocument());
    const order = ['home-status', 'home-today', 'home-token', 'home-refine', 'home-mcp', 'home-engine'].map((id) => screen.getByTestId(id));
    expect(order[0].parentElement).toBe(order[1].parentElement);
    for (let i = 0; i < order.length - 1; i += 1) {
      expect(order[i].compareDocumentPosition(order[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('页头 = 首页 + 本机主源/同步/L0 副行 + 刷新/写入记忆', async () => {
    h.loadOverview.mockResolvedValue(snap());
    render(<OverviewPage />);
    const head = await screen.findByTestId('overview-head');
    expect(head.className).toContain('page-head');
    expect(head.querySelector('h1')!.textContent).toBe('首页');
    const sub = head.querySelector('.page-sub')!.textContent!;
    expect(sub).toContain('本机主源');
    expect(sub).toContain('同步');
    expect(sub).toContain('云端未确认');
    expect(sub).toContain('L0');
    expect(screen.getByTestId('home-refresh')).toBeInTheDocument();
    expect(screen.getByTestId('home-write')).toBeInTheDocument();
    expect(screen.queryByTestId('ov-logout')).toBeNull();
    expect(screen.queryByRole('button', { name: '立即备份' })).toBeNull();
  });

  it('未登录页头显示「登录」、不渲染「登出」', async () => {
    h.loadOverview.mockResolvedValue(snap({ session: false }));
    render(<OverviewPage />);
    await screen.findByTestId('overview-head');
    expect(screen.queryByTestId('ov-logout')).toBeNull();
    expect(screen.getAllByRole('button', { name: '登录' }).length).toBeGreaterThan(0);
  });

  it('新版式真实区域：需要处理 / 近 1 小时召回 / 运行状态 / 记忆层级；异常速览与快捷入口已取消', async () => {
    h.loadOverview.mockResolvedValue(snap());
    render(<OverviewPage />);
    expect(await screen.findByTestId('home-worklist')).toBeInTheDocument();
    expect(screen.getAllByTestId('home-recall-table')).toHaveLength(1);
    expect(screen.getByTestId('home-status')).toBeInTheDocument();
    expect(screen.queryByTestId('home-quick')).toBeNull();
    expect(screen.queryByTestId('home-anomalies')).toBeNull();
    expect(screen.getByTestId('home-recent-audit')).toBeInTheDocument();
    // 2026-12-15 用户要求：首页删除「记忆层级」卡片，保留 L1–L6 图谱
    expect(screen.queryByTestId('home-layer-card')).toBeNull();
    expect(screen.getByTestId('home-overview-embed')).toBeInTheDocument();
    // 左栏顺序：需要处理 → 近 1 小时召回 → 最近审计（记忆层级卡已删除）
    const workEl = screen.getByTestId('home-worklist');
    const recallEl = screen.getByTestId('home-recall-table');
    const auditEl = screen.getByTestId('home-recent-audit');
    expect(workEl.compareDocumentPosition(recallEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(recallEl.compareDocumentPosition(auditEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 召回表：真实 query、命中、质量缺失显示未记录、无 request_id 显示账本无链路
    expect(screen.getByText('首页信息架构')).toBeInTheDocument();
    expect(screen.getAllByText('未记录').length).toBeGreaterThan(0);
    expect(screen.getByText('账本无链路')).toBeInTheDocument();
    // 运行状态卡：真实 CPU / 内存读取 + 本软件标注
    expect(screen.getByTestId('home-cpu').textContent).toContain('12.3%');
    expect(screen.getByTestId('home-mem').textContent).toContain('50.0%');
    expect(screen.getByTestId('home-cpu').textContent).toContain('本软件');
    expect(screen.getByTestId('home-mem').textContent).toContain('本软件');
  });

  it('系统遥测读不到 → CPU / 内存如实「未取数」，不拿 0 冒充', async () => {
    h.loadOverview.mockResolvedValue(snap({
      systemUsage: { ok: false, checkedAt: 1, cpuPct: null, memUsedBytes: null, memTotalBytes: null, memPct: null, error: '非桌面壳：无 system:usage 通道' },
    }));
    render(<OverviewPage />);
    const cpu = await screen.findByTestId('home-cpu');
    expect(cpu.textContent).toContain('未取数');
    expect(cpu.textContent).not.toContain('0.0%');
    expect(screen.getByTestId('home-mem').textContent).toContain('未取数');
    expect(screen.getByTestId('home-cpu').querySelector('b')?.getAttribute('title')).toContain('无 system:usage 通道');
  });

  it('异常不再单独成卡，但仍进入「需要处理」待办', async () => {
    h.loadOverview.mockResolvedValue(snap({
      raw: {
        gains: [], activeMemories: [], todos: [],
        anomalies: [{ title: 'LLM 降级', detail: 'deepseek 超时', level: 'error', request_id: 'req_ab12' }],
      },
    }));
    render(<OverviewPage />);
    const worklist = await screen.findByTestId('home-worklist');
    expect(worklist.textContent).toContain('LLM 降级');
    expect(screen.queryByTestId('home-anomalies')).toBeNull();
  });

  it('层级条不再按层配色：strata bar 走默认 accent（设计稿口径）', () => {
    expect(css).toMatch(/\.af-strata-cell \.bar i\s*\{[^}]*background:\s*var\(--accent\)/);
    expect(css).not.toMatch(/\.af-strata-cell \.bar i\s*\{[^}]*background:\s*var\(--c-l/);
  });
});
