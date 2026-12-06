// 记忆助手整页（2026-11-10：原壳层浮窗改为独立页面 assistant.html）契约：
// - 页面自行读取真实账本快照（loadOverview，与首页/状态栏同源），不依赖壳层传 props；
// - 回答只转述本次快照；账本读不到就如实说「没读到」，绝不拿 0 冒充；
// - 刷新约定：页面内「重读」只重取数据（不重挂页面）；壳层 F5 才重挂 iframe（全站刷新）。
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  loadOverview: vi.fn(),
  defaultOverview: {
    loadedAt: 1,
    kernelMode: 'host' as const,
    storageError: null,
    gains: [],
    health: { status: 'ok' as const, detail: 'HTTP 200', checkedAt: 1 },
    session: false,
    billing: { status: 'unavailable' as const, detail: '需登录后查询' },
    raw: { gains: [] as unknown[], anomalies: [] as unknown[], activeMemories: [] as unknown[], todos: [] as unknown[] },
    pendingSync: 0,
    facts: { memories: 7, audits: 12, writeToday: 0, recallToday: 2, conflicts: 1 },
    strata: [],
    recentMemories: [] as unknown[],
    conflictQueue: { ok: true, count: 0, error: null },
    effectGains: [],
    graph: { nodes: [] as unknown[], edges: [] as unknown[] },
    recentAudits: { status: 'ok' as const, detail: '', items: [] as unknown[] },
    today: { status: 'ok' as const, detail: '', value: 0 },
    token: { status: 'ok' as const, detail: '', value: 0 },
    refine: { status: 'ok' as const, detail: '', items: [] as unknown[] },
    mcp: { status: 'ok' as const, detail: '', items: [] as unknown[] },
    engines: { status: 'ok' as const, detail: '', items: [] as unknown[] },
    dataRoot: { available: false, root: null, error: '组件单测：不探主进程' },
    l0Write: { available: true, unlocked: false, detail: null },
  },
}));

vi.mock('../../shell/overview.ts', () => ({ loadOverview: m.loadOverview }));

import { AssistantPage } from '../AssistantPage.tsx';
import { answerOverviewQuestion } from '../../overview/overviewPageData.ts';

beforeEach(() => {
  vi.clearAllMocks();
  m.loadOverview.mockResolvedValue(m.defaultOverview);
});

describe('记忆助手整页', () => {
  it('挂载即自取真实账本快照，并给出建议问题入口', async () => {
    render(<AssistantPage />);
    await waitFor(() => expect(m.loadOverview).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('memory-assistant-page')).toBeTruthy();
    expect(screen.getByTestId('ma-state').textContent).toContain('规则问答（非大模型）');
    expect(screen.getByTestId('ma-state').textContent).toContain('账本读取');
    // 建议问题可点
    expect(screen.getByRole('button', { name: '账本里有多少条记忆？' })).toBeTruthy();
  });

  it('回答只转述本次快照的真实数字', async () => {
    render(<AssistantPage />);
    await waitFor(() => expect(m.loadOverview).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '账本里有多少条记忆？' }));
    const answer = screen.getByTestId('ma-answer');
    expect(answer.textContent).toContain('账本里有 7 条记忆');
    expect(answer.textContent).toContain('累计审计 12 条');
  });

  it('成本：只报余额视图，不拿引擎数冒充金额，也不重复同一句', async () => {
    m.loadOverview.mockResolvedValueOnce({
      ...m.defaultOverview,
      billing: { status: 'ok', detail: '1 个引擎厂商实时可查', live: 1, total: 6 },
    } as never);
    render(<AssistantPage />);
    await waitFor(() => expect(m.loadOverview).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '成本余额能查吗？' }));
    const answer = screen.getByTestId('ma-answer');
    expect(answer.textContent).toContain('本页没有成本金额');
    expect(answer.textContent).toContain('1/6 个引擎可查实时余额');
    expect(answer.textContent).not.toContain('本页只转述余额视图状态');
    expect(answer.textContent).not.toContain('1 个引擎厂商实时可查'); // 不再重复同一句
  });

  it('最近记住：返回最近入库标题/层级/时间，而不是只报总数', async () => {
    m.loadOverview.mockResolvedValueOnce({
      ...m.defaultOverview,
      session: true,
      recentMemories: [
        { mem_id: 'm1', title: 'SolidWorks COM 注册失败', layer: 'L1', created_at: Date.UTC(2026, 11, 6, 3, 22, 0), category: 'lesson' },
      ],
    } as never);
    render(<AssistantPage />);
    await waitFor(() => expect(m.loadOverview).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '最近记住了什么？' }));
    const answer = screen.getByTestId('ma-answer');
    expect(answer.textContent).toContain('最近入库 1 条');
    expect(answer.textContent).toContain('SolidWorks COM 注册失败');
    expect(answer.textContent).toContain('L1');
    expect(answer.textContent).not.toContain('账本里有 7 条记忆');
  });

  it('未登录不泄露最近入库标题', () => {
    const out = answerOverviewQuestion('最近记住了什么？', {
      ...m.defaultOverview,
      session: false,
      recentMemories: [{ mem_id: 'm1', title: '不该出现的标题', layer: 'L1', created_at: 1, category: 'lesson' }],
    } as never);
    expect(out.lead).toContain('需登录');
    expect(`${out.lead}${out.body}`).not.toContain('不该出现的标题');
  });

  it('异常：error 项只列一次，提醒数不含 error', () => {
    const out = answerOverviewQuestion('审计里有什么异常？', {
      ...m.defaultOverview,
      raw: {
        ...m.defaultOverview.raw,
        anomalies: [
          { level: 'error', title: 'LLM 反代理降级', detail: 'quota', request_id: 'r1' },
          { level: 'warn', title: '召回零命中', detail: 'q', request_id: 'r2' },
        ],
      },
    } as never);
    expect(out.lead).toContain('1 条阻断 · 1 条提醒');
    expect(out.body.split('LLM 反代理降级').length).toBe(2); // 只出现一次
  });

  it('冲突：用裁决队列计数，不用记忆主表 conflict_id 冒充「待裁决」', () => {
    const queue = answerOverviewQuestion('现在有多少冲突待裁决？', {
      ...m.defaultOverview,
      conflictQueue: { ok: true, count: 0, error: null },
      facts: { ...m.defaultOverview.facts, conflicts: 3 },
    } as never);
    expect(queue.lead).toContain('0 条冲突待裁决');
    const fallback = answerOverviewQuestion('现在有多少冲突待裁决？', {
      ...m.defaultOverview,
      conflictQueue: undefined,
      facts: { ...m.defaultOverview.facts, conflicts: 3 },
    } as never);
    expect(fallback.lead).toContain('记忆主表有 3 条含冲突标记');
    expect(fallback.lead).not.toContain('待裁决');
  });

  it('同步：读快照 wired/lastReconcileAt，不硬编码未接通', () => {
    const out = answerOverviewQuestion('同步成功了吗？', {
      ...m.defaultOverview,
      pendingSync: 0,
      sync: { lastReconcileAt: Date.UTC(2026, 11, 6, 3, 22, 0), pendingSync: 0, wired: true },
    } as never);
    expect(out.lead).toContain('同步已接通');
    expect(out.body).toContain('最近对账');
    expect(out.body).not.toContain('未接通');
  });

  it('清空：只清当前会话，不重读账本', async () => {
    render(<AssistantPage />);
    await waitFor(() => expect(m.loadOverview).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '账本里有多少条记忆？' }));
    expect(screen.getByTestId('ma-answer')).toBeTruthy();
    fireEvent.click(screen.getByTestId('ma-clear'));
    expect(screen.queryByTestId('ma-answer')).toBeNull();
    expect(screen.getByTestId('ma-body').textContent).toContain('只依据本次快照');
    expect(m.loadOverview).toHaveBeenCalledTimes(1);
  });

  it('问登录/权限：未登录如实说账本查询也需要登录，不再声称「本地账本仍可读」（2026-11-16）', () => {
    const out = answerOverviewQuestion('现在的登录状态怎么样？', m.defaultOverview as never);
    expect(out.lead).toContain('需要先登录');
    expect(out.body).toContain('账本查询同样需要登录');
    expect(`${out.lead}${out.body}`).not.toContain('本地账本仍可读');
    expect(`${out.lead}${out.body}`).not.toContain('不受影响');
    // 登录态照常如实回答，不把未登录提示挂到已登录用户身上
    const loggedIn = answerOverviewQuestion('现在的登录状态怎么样？', { ...m.defaultOverview, session: true } as never);
    expect(loggedIn.lead).toContain('已登录');
    expect(loggedIn.body).toContain('已登录会话下账本可查询');
  });

  it('批次54：跟随壳层主题——挂载即写 html[data-theme]，assistant.html 的深色变量才会生效', () => {
    localStorage.setItem('memdesk.shell.theme.v1', 'dark');
    try {
      render(<AssistantPage />);
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    } finally {
      localStorage.setItem('memdesk.shell.theme.v1', 'light');
      document.documentElement.removeAttribute('data-theme');
    }
  });

  it('页面内「重读」只重新取数，不重挂页面（与 F5 全站刷新分层）', async () => {
    render(<AssistantPage />);
    await waitFor(() => expect(m.loadOverview).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('ma-refresh'));
    await waitFor(() => expect(m.loadOverview).toHaveBeenCalledTimes(2));
    // 页面仍在（未被卸载重建）
    expect(screen.getByTestId('memory-assistant-page')).toBeTruthy();
  });

  it('空输入不发送；Enter 发送后输入框清空', async () => {
    render(<AssistantPage />);
    await waitFor(() => expect(m.loadOverview).toHaveBeenCalled());
    const input = screen.getByRole('textbox', { name: '问账本' });
    expect(screen.getByTestId('ma-send')).toBeDisabled();
    fireEvent.change(input, { target: { value: '审计里有什么异常？' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('ma-answer')).toBeTruthy());
    expect(screen.getByTestId('ma-answer').textContent).toContain('审计无已知异常');
    expect(input).toHaveValue('');
  });

  it('账本读取失败时如实回答「没读到」，不拿 0 冒充', async () => {
    m.loadOverview.mockResolvedValueOnce({
      ...m.defaultOverview,
      storageError: 'E_LEDGER_LOCKED',
      facts: null,
    } as never);
    render(<AssistantPage />);
    await waitFor(() => expect(m.loadOverview).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '账本里有多少条记忆？' }));
    const answer = await screen.findByTestId('ma-answer');
    expect(answer.textContent).toContain('账本没读到，无法回答');
    expect(answer.textContent).toContain('账本暂时被占用，请稍后重试');
    expect(answer.textContent).not.toContain('E_LEDGER_LOCKED');
  });
});
