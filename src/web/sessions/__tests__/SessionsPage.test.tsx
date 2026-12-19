// Phase 3 会话交接页：真实 IPC 契约下的列表/详情/交接包/共享按钮。
// 只 mock hostCall，不 mock 页面内部状态；断言页面拿到数据后才显示，空态不伪造。
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hostCall = vi.hoisted(() => vi.fn());
vi.mock('../../../desktop/hostBridge.ts', () => ({ hostCall }));

import { SessionsPage } from '../SessionsPage.tsx';

const SESSION = {
  session_id: 'ses_demo_1',
  session_key: 'claude-code:demo',
  project_id: 'P1',
  source_agent: 'claude-code',
  title: '跨 Agent 交接',
  status: 'idle',
  visibility: 'project',
  last_activity_at: 1_790_000_000_000,
  turn_count: 2,
  user_turn_count: 1,
  assistant_turn_count: 1,
  legacy: 0,
  pinned: false,
  summary_source: 'heuristic',
  summary_text: '把 A 会话摘要给 B 用',
  summary_json: JSON.stringify({
    schema_version: 1,
    goal: '跨 Agent 交接',
    background: [],
    decisions: [{ text: '主路径走 handoff_context', turn_ids: ['t1'] }],
    constraints: ['MCP 不返回 L0 原文'],
    open_questions: ['WorkBuddy 之外是否注入'],
    next_actions: [{ text: '补页面测试', turn_ids: ['t2'] }],
    key_files: [{ path: 'src/core/memagent/sessionHandoff.ts', turn_ids: ['t2'] }],
    pitfalls: [],
  }),
  summary_version: 1,
  summary_at: 1_790_000_000_000,
  created_at: 1_789_999_000_000,
  updated_at: 1_790_000_000_000,
};

const TAKEOVER_COMMAND = '接手 P1 / ses_demo_1 / 指纹:a3f9c2e14b7d / 目标:继续上次工作';

const PACK = {
  ok: true,
  pack_id: 'pack_demo',
  project_id: 'P1',
  target_agent: null,
  sessions: [{ session_id: SESSION.session_id, source_agent: 'claude-code', title: SESSION.title, summary: SESSION.summary_text }],
  project_snapshot: { project_id: 'P1', background: [], preferences: [], decisions: [], constraints: [] },
  decisions: [],
  open_tasks: [],
  key_files: [],
  constraints: [],
  pitfalls: [],
  evidence: [{ id: 'S1', session_id: SESSION.session_id, turn_id: 't1', quote: '主路径走 handoff_context', role: 'user' }],
  warnings: [{ code: 'llm_unavailable', message: '模型不可用，使用规则摘要' }],
  omitted: [],
  token_estimate: 321,
  markdown: '[SESSION_PACK_V1]\n# 交接包\n主路径走 handoff_context',
  generated_at: 1_790_000_000_000,
};

function route(method: string) {
  if (method === 'session:coverage') {
    return Promise.resolve({
      ok: true,
      health: { sessions: 1, turns: 2, deleted: 0, pending_summary: 0, failed: 0, storage_bytes: 4096 },
      agents: [
        { agent: 'claude-code', sessions: 1, turns: 2, last_activity_at: SESSION.last_activity_at, source_path: 'C:/logs/claude', enabled: true, state: 'collecting' },
        { agent: 'Trae Code CN', sessions: 0, turns: 0, source_path: 'C:/Trae/database.db', enabled: false, state: 'unsupported', reason: '会话库加密，暂无读取器' },
      ],
      unsupported: [{ agent: 'Trae Code CN', path: 'C:/Trae/database.db', reason: '会话库加密，暂无读取器' }],
      projects: [{ project_id: 'P1', sessions: 1 }],
      sources: { enabled: 1, total: 4 },
      collector: { running: true, intervalMs: 300000, last: { written: 2, filtered: 0, failed: 0, ts: 1_790_000_000_000 } },
    });
  }
  if (method === 'session:list') return Promise.resolve({ ok: true, items: [SESSION], total: 1, limit: 50, offset: 0, hasMore: false });
  if (method === 'session:get') {
    return Promise.resolve({
      ok: true,
      session: SESSION,
      turns: [
        { turn_id: 't1', session_id: SESSION.session_id, seq: 0, role: 'user', content: '主路径走 handoff_context', content_sha: 'x', chars: 20 },
        { turn_id: 't2', session_id: SESSION.session_id, seq: 1, role: 'assistant', content: '补页面测试', content_sha: 'y', chars: 8 },
      ],
      total_turns: 2,
      turns_hidden: false,
      can_edit: true,
    });
  }
  if (method === 'session:handoff') return Promise.resolve({ ok: true, pack: PACK, takeover_command: TAKEOVER_COMMAND });
  if (method === 'session:share') return Promise.resolve({ ok: true, session: { ...SESSION, visibility: 'team' } });
  if (method === 'session:summarize') return Promise.resolve({ ok: true, result: { source: 'heuristic' } });
  if (method === 'session:forget') return Promise.resolve({ ok: true, turns_deleted: 2, already_forgotten: false });
  if (method === 'session:exportPack') {
    return Promise.resolve({ ok: true, filename: 'sessions-demo.memsession.json', json: '{"format":"mam.session.pack"}', bytes: 128, sessions: 1, turns: 2 });
  }
  throw new Error(`unexpected ${method}`);
}

beforeEach(() => {
  hostCall.mockReset();
  hostCall.mockImplementation((method: string) => route(method));
});

describe('SessionsPage', () => {
  it('列表 + 详情 + 交接包预览 + 共享按钮：全部来自 hostCall 真实回包', async () => {
    render(<SessionsPage />);
    expect((await screen.findAllByText('跨 Agent 交接')).length).toBeGreaterThan(0);
    expect(screen.getByTestId('sessions-coverage').textContent).toContain('1 / 4');
    expect(screen.getByTestId('sessions-coverage').textContent).toContain('待总结');
    expect(screen.getAllByText('主路径走 handoff_context').length).toBeGreaterThan(0);
    // session:get 由 useEffect 异步触发，先等调用到达再断言参数，避免并发 coverage 下同步读 mock 的竞态。
    await waitFor(() => {
      expect(hostCall.mock.calls.some((c) => c[0] === 'session:get')).toBe(true);
    });
    const getCall = hostCall.mock.calls.find((c) => c[0] === 'session:get');
    expect(getCall?.[1]).toEqual([SESSION.session_id, { include_turns: true, turn_limit: 200 }]);
    await waitFor(() => {
      expect(hostCall.mock.calls.some((c) => c[0] === 'session:handoff')).toBe(true);
    });
    expect(screen.getByText(/约 321 tokens/)).toBeTruthy();
    expect(screen.getByText(/llm_unavailable/)).toBeTruthy();
    expect(await screen.findByTestId('project-snapshot-card')).toBeTruthy();
    expect(screen.getByRole('button', { name: '导出会话包' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '导入会话包' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '交接包预览' }));
    expect(screen.getByTestId('handoff-markdown').textContent).toContain('[SESSION_PACK_V1]');
    expect(screen.getByText(/S1/)).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '轮次（脱敏 L1）' }));
    expect(screen.getByText('补页面测试')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '共享到团队' }));
    });
    await waitFor(() => {
      expect(hostCall).toHaveBeenCalledWith('session:share', [{ session_id: SESSION.session_id, visibility: 'team' }]);
    });
  });

  it('一键交接：单一按钮复制服务端算好的接手串（含 12 位指纹），用户零选择', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<SessionsPage />);
    const btn = await screen.findByTestId('one-click-handoff');
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('button', { name: '复制交接包' })).toBeNull();
    expect(screen.queryByRole('button', { name: '复制开场提示词' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: '交接包 token 预算' })).toBeNull();

    await act(async () => { fireEvent.click(btn); });
    expect(writeText).toHaveBeenCalledWith(TAKEOVER_COMMAND);
    expect(screen.getByRole('status').textContent).toContain('已复制');
  });

  it('采集覆盖抽屉：真实列出已安装但无稳定会话文件的 Agent 与路径', async () => {
    render(<SessionsPage />);
    fireEvent.click(await screen.findByRole('button', { name: '采集覆盖' }));
    expect(await screen.findByText('Trae Code CN')).toBeTruthy();
    expect(screen.getByText('C:/Trae/database.db')).toBeTruthy();
    expect(screen.getByText('会话库加密，暂无读取器')).toBeTruthy();
  });

  it('回填历史：点击后调用 session:backfill，并轮询到完成', async () => {
    hostCall.mockImplementation((method: string) => {
      if (method === 'session:backfill') {
        return Promise.resolve({ ok: true, started: true, status: { running: true, done: false, rounds: 0, turns: 0, sessionsCreated: 0, sessionsUpdated: 0, skipped: [] } });
      }
      if (method === 'session:backfillStatus') {
        return Promise.resolve({ ok: true, status: { running: false, done: true, rounds: 1, turns: 12, sessionsCreated: 2, sessionsUpdated: 0, skipped: [] } });
      }
      return route(method);
    });
    render(<SessionsPage />);
    const btn = await screen.findByRole('button', { name: '回填历史' });
    await act(async () => { fireEvent.click(btn); });
    await waitFor(() => expect(hostCall).toHaveBeenCalledWith('session:backfill', []));
    await waitFor(() => expect(hostCall).toHaveBeenCalledWith('session:backfillStatus', []));
  });

  it('导出会话包：调 session:exportPack；遗忘会话调 session:forget 并刷新列表', async () => {
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('correct-horse-1');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:demo');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      render(<SessionsPage />);
      await screen.findByTestId('sessions-page');
      await waitFor(() => expect(screen.getByRole('button', { name: '导出会话包' })).toBeTruthy());
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '导出会话包' })); });
      await waitFor(() => expect(hostCall).toHaveBeenCalledWith('session:exportPack', [{
        project_id: 'P1', session_ids: [SESSION.session_id], password: 'correct-horse-1',
      }]));
      expect(await screen.findByText(/已导出 1 个会话/)).toBeTruthy();

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '遗忘会话' })); });
      await waitFor(() => expect(hostCall).toHaveBeenCalledWith('session:forget', [{
        session_id: SESSION.session_id, reason: '',
      }]));
      expect(await screen.findByText(/删除 2 条脱敏轮次/)).toBeTruthy();
    } finally {
      prompt.mockRestore();
      confirm.mockRestore();
      create.mockRestore();
      revoke.mockRestore();
      click.mockRestore();
    }
  });

  it('无会话时显示诚实空态，不渲染假条目', async () => {
    hostCall.mockImplementation((method: string) => {
      if (method === 'session:coverage') {
        return Promise.resolve({ ok: true, health: { sessions: 0, turns: 0, deleted: 0, pending_summary: 0, failed: 0, storage_bytes: 0 }, agents: [], projects: [], sources: { enabled: 0, total: 4 }, collector: { running: false, intervalMs: 300000 } });
      }
      if (method === 'session:list') return Promise.resolve({ ok: true, items: [], total: 0, limit: 50, offset: 0, hasMore: false });
      if (method === 'session:handoff') return Promise.resolve({ ok: false, error: 'no session' });
      return Promise.resolve({ ok: false, error: 'no session' });
    });
    render(<SessionsPage />);
    expect(await screen.findByText('未发现可交接会话')).toBeTruthy();
    expect(screen.getByText('选择左侧会话')).toBeTruthy();
    expect(screen.queryByTestId(/session-item-/)).toBeNull();
  });

  it('只读账号：不显示共享/总结/原文按钮，但可看脱敏摘要', async () => {
    hostCall.mockImplementation((method: string) => {
      if (method === 'session:coverage') return route(method);
      if (method === 'session:list') return route(method);
      if (method === 'session:get') {
        return Promise.resolve({
          ok: true, session: SESSION, total_turns: 2, turns_hidden: false, can_edit: false,
          turns: [{ turn_id: 't1', session_id: SESSION.session_id, seq: 0, role: 'user', content: '主路径走 handoff_context', content_sha: 'x', chars: 20 }],
        });
      }
      if (method === 'session:handoff') return route(method);
      throw new Error(`unexpected ${method}`);
    });
    render(<SessionsPage />);
    expect(await screen.findByText('只读')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '共享到团队' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重新总结' })).toBeNull();
    expect(screen.queryByRole('button', { name: '查看原文' })).toBeNull();
  });

  it('宿主未连接：显示人话错误，不把异常当成功', async () => {
    hostCall.mockRejectedValue(new Error('宿主能力不可用（非桌面壳环境）'));
    render(<SessionsPage />);
    expect(await screen.findByText(/桌面端未连接/)).toBeTruthy();
    expect(screen.queryByTestId(/session-item-/)).toBeNull();
  });
});