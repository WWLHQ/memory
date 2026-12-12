// 接入页采集覆盖卡：只报真实会话库读数；无来源/未连接都如实显示。
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hostCall = vi.hoisted(() => vi.fn());
vi.mock('../../../desktop/hostBridge.ts', () => ({ hostCall }));

import { SessionCoverageCard } from '../SessionCoverageCard.tsx';

beforeEach(() => hostCall.mockReset());

describe('SessionCoverageCard', () => {
  it('显示每个来源 Agent 的真实会话/轮次与最近采集', async () => {
    hostCall.mockResolvedValue({
      ok: true,
      health: { sessions: 3, turns: 9 },
      agents: [
        { agent: 'deepseek-harness', sessions: 2, turns: 7, last_activity_at: 1_790_000_000_000 },
        { agent: 'claude-code', sessions: 1, turns: 2, last_activity_at: 1_789_000_000_000 },
      ],
      collector: { running: true, last: { ts: 1_790_000_000_000, written: 3 } },
    });
    render(<SessionCoverageCard />);
    await waitFor(() => expect(screen.getByTestId('coverage-deepseek-harness')).toBeTruthy());
    expect(screen.getByTestId('coverage-deepseek-harness').textContent).toContain('2');
    expect(screen.getByTestId('coverage-deepseek-harness').textContent).toContain('7');
    expect(screen.getByText(/3 会话 \/ 9 轮次/)).toBeTruthy();
  });

  it('没有来源：显示未发现，不伪造 Agent 行', async () => {
    hostCall.mockResolvedValue({
      ok: true, health: { sessions: 0, turns: 0 }, agents: [], collector: { running: false },
    });
    render(<SessionCoverageCard />);
    expect(await screen.findByText(/未发现任何已采集会话/)).toBeTruthy();
    expect(screen.queryByTestId('coverage-deepseek-harness')).toBeNull();
  });

  it('接入页每张卡都出现在覆盖列表：已适配/未发现会话分别标注', async () => {
    hostCall.mockResolvedValue({
      ok: true,
      health: { sessions: 22, turns: 514 },
      agents: [
        { agent: 'Claude Code', sessions: 2, turns: 5, state: 'collecting', enabled: true },
        { agent: 'Codex', sessions: 0, turns: 0, state: 'idle', enabled: true },
        { agent: 'WorkBuddy', sessions: 3, turns: 7, state: 'collecting', enabled: true, sources: ['workbuddy', 'workbuddy-projects'] },
        // 2026-12-10：Trae CN 解密读取器落地后按库里真实读数显示，不再是「暂不支持读取」
        { agent: 'Trae Code CN', sessions: 17, turns: 502, state: 'collecting', enabled: true, sources: ['trae-code-cn'] },
        { agent: 'Qwen Code', sessions: 0, turns: 0, state: 'no_store', reason: '本机未发现 ~/.qwen' },
      ],
      collector: { running: true },
    });
    render(<SessionCoverageCard />);
    await waitFor(() => expect(screen.getByTestId('coverage-Claude Code')).toBeTruthy());
    expect(screen.getByText('已适配 4/5')).toBeTruthy();
    expect(screen.getByTestId('coverage-state-Claude Code').textContent).toBe('采集中');
    expect(screen.getByTestId('coverage-state-Codex').textContent).toBe('已适配·暂无会话');
    expect(screen.getByTestId('coverage-state-Trae Code CN').textContent).toBe('采集中');
    expect(screen.getByTestId('coverage-Trae Code CN').textContent).toContain('502');
    expect(screen.getByTestId('coverage-state-Qwen Code').textContent).toBe('未发现会话');
  });

  it('宿主未连接：显示桌面端未连接，不把异常当 0 条', async () => {
    hostCall.mockResolvedValue({ ok: false, error: '宿主能力不可用（非桌面壳环境）' });
    render(<SessionCoverageCard />);
    expect(await screen.findByText(/桌面端未连接/)).toBeTruthy();
    expect(screen.queryByText(/^0 会话/)).toBeNull();
  });

  it('Trae 卡存在时显示采集按钮；点击触发 trae:import 并回显真实统计', async () => {
    const { fireEvent } = await import('@testing-library/react');
    hostCall.mockImplementation((method: string) => Promise.resolve(
      method === 'session:coverage'
        ? { ok: true, health: { sessions: 1, turns: 3 }, agents: [
            { agent: 'Trae Code CN', sessions: 17, turns: 502, state: 'collecting', enabled: true, sources: ['trae-code-cn'] },
          ], collector: { running: false } }
        : { ok: true, sessions: 17, turns: 502, inserted: 485, samples: ['会话A'] },
    ));
    render(<SessionCoverageCard />);
    const btn = await screen.findByTestId('trae-import-btn');
    expect(btn.textContent).toContain('立即采集');
    fireEvent.click(btn);
    expect(await screen.findByTestId('trae-import-msg')).toBeTruthy();
    expect(screen.getByTestId('trae-import-msg').textContent).toContain('17 会话');
    expect(screen.getByTestId('trae-import-msg').textContent).toContain('新入库 485 轮');
    expect(hostCall).toHaveBeenCalledWith('trae:import', []);
  });

  // 2026-12-10 用户实测：按钮回显「新入库 0 轮」被读成采集失败（其实幂等、库里已有）。
  it('Trae 采集成功但库内已存在：文案说明「无新增」，不写成容易误读的 0', async () => {
    const { fireEvent } = await import('@testing-library/react');
    hostCall.mockImplementation((method: string) => Promise.resolve(
      method === 'session:coverage'
        ? { ok: true, health: { sessions: 17, turns: 502 }, agents: [
            { agent: 'Trae Code CN', sessions: 17, turns: 502, state: 'collecting', enabled: true, sources: ['trae-code-cn'] },
          ], collector: { running: true } }
        : { ok: true, sessions: 17, turns: 502, inserted: 0 },
    ));
    render(<SessionCoverageCard />);
    fireEvent.click(await screen.findByTestId('trae-import-btn'));
    const msg = await screen.findByTestId('trae-import-msg');
    expect(msg.textContent).toContain('17 会话 / 502 轮次');
    expect(msg.textContent).toContain('无新增');
    expect(msg.textContent).not.toContain('新入库 0 轮');
  });

  // 2026-12-12 用户要求：采集覆盖必须与接入卡片一一对应，接入页没卡的品牌不许出现在这张卡里。
  it('与接入卡片一一对应：接入页没有卡的 Agent 不展示（历史假阳性行彻底消失）', async () => {
    hostCall.mockResolvedValue({
      ok: true,
      health: { sessions: 2, turns: 5 },
      agents: [
        { agent: 'Claude Code', sessions: 2, turns: 5, state: 'collecting', enabled: true },
        { agent: 'Qwen Code', sessions: 0, turns: 0, state: 'no_store', reason: '本机未发现 ~/.qwen' },
        { agent: 'iFlow CLI', sessions: 0, turns: 0, state: 'unsupported', reason: '该 Agent 尚未登记会话适配器' },
      ],
      collector: { running: true },
    });
    render(<SessionCoverageCard agentNames={['Claude Code']} />);
    await waitFor(() => expect(screen.getByTestId('coverage-Claude Code')).toBeTruthy());
    expect(screen.queryByTestId('coverage-Qwen Code')).toBeNull();
    expect(screen.queryByTestId('coverage-iFlow CLI')).toBeNull();
    expect(screen.getByText('已适配 1/1')).toBeTruthy();
  });

  it('名称写法不同也算同一张卡（接入卡片 deepseek harness ↔ 采集来源 deepseek-harness）', async () => {
    hostCall.mockResolvedValue({
      ok: true, health: { sessions: 1, turns: 2 },
      agents: [{ agent: 'deepseek-harness', sessions: 1, turns: 2, state: 'collecting' }],
      collector: { running: true },
    });
    render(<SessionCoverageCard agentNames={['deepseek harness']} />);
    await waitFor(() => expect(screen.getByTestId('coverage-deepseek-harness')).toBeTruthy());
  });

  it('真正不可读的载体仍标「暂不支持读取」，不因 Trae 改动放宽口径', async () => {    hostCall.mockResolvedValue({
      ok: true, health: { sessions: 0, turns: 0 },
      agents: [
        { agent: 'Cursor', sessions: 0, turns: 0, state: 'unsupported', reason: 'VS Code 全局状态库（state.vscdb），本版未适配读取', source_path: 'C:/Cursor/state.vscdb' },
      ],
      collector: { running: true },
    });
    render(<SessionCoverageCard />);
    await waitFor(() => expect(screen.getByTestId('coverage-state-Cursor')).toBeTruthy());
    expect(screen.getByTestId('coverage-state-Cursor').textContent).toBe('暂不支持读取');
    expect(screen.getByTestId('coverage-Cursor').textContent).toContain('state.vscdb');
  });

  it('Trae 采集失败：如实显示失败原因，不冒充成功', async () => {
    const { fireEvent } = await import('@testing-library/react');
    hostCall.mockImplementation((method: string) => Promise.resolve(
      method === 'session:coverage'
        ? { ok: true, health: { sessions: 0, turns: 0 }, agents: [
            { agent: 'Trae Code CN', sessions: 0, turns: 0, state: 'idle', enabled: true, sources: ['trae-code-cn'] },
          ], collector: { running: false } }
        : { ok: false, error: '未发现 Trae CN 进程（需先启动 Trae 并保持运行）' },
    ));
    render(<SessionCoverageCard />);
    fireEvent.click(await screen.findByTestId('trae-import-btn'));
    const msg = await screen.findByTestId('trae-import-msg');
    expect(msg.textContent).toContain('未发现 Trae CN 进程');
  });
});