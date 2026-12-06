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

  it('宿主未连接：显示桌面端未连接，不把异常当 0 条', async () => {
    hostCall.mockResolvedValue({ ok: false, error: '宿主能力不可用（非桌面壳环境）' });
    render(<SessionCoverageCard />);
    expect(await screen.findByText(/桌面端未连接/)).toBeTruthy();
    expect(screen.queryByText(/^0 会话/)).toBeNull();
  });
});