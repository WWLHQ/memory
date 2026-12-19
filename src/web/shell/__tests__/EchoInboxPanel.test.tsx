// E6 收尾 · 侧栏徽标翻转（jsdom 真组件）：
// 订阅到主进程审计广播 → 600ms 去抖内立即把「手动」变「实时」，并触发一次重读；
// 关闭/卸载时取消订阅（不残留 ipcRenderer 监听）。
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
vi.mock('../../kernel.ts', () => ({
  getKernelStorage: () => ({
    queryAudit: vi.fn(async () => mockState.rows),
  }),
}));

import { EchoInboxPanel } from '../EchoInboxPanel.tsx';

type Tick = { action: string; ts: number };
let listeners: Array<(e: Tick) => void> = [];
const unsubscribed = { count: 0 };

function bjHHmm(ts: number): string {
  const d = new Date(ts + 8 * 3600_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

beforeEach(() => {
  listeners = [];
  unsubscribed.count = 0;
  mockState.rows = [];
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      echo: {
        onAuditTick: (cb: (e: Tick) => void) => {
          listeners.push(cb);
          return () => { unsubscribed.count += 1; };
        },
      },
    },
  });
});

afterEach(() => {
  delete (window as { api?: unknown }).api;
});

describe('E6 · 回执收件箱徽标', () => {
  it('初始「手动」；收到 recall 广播后变「实时」；卸载时取消订阅', async () => {
    const { unmount } = render(<EchoInboxPanel open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('echo-inbox').textContent).toContain('近 24h 回执覆盖率'));
    expect(screen.getByTestId('echo-inbox-live').textContent).toBe('手动');
    expect(listeners).toHaveLength(1);

    act(() => {
      for (const cb of listeners) cb({ action: 'recall', ts: Date.now() });
    });
    expect(screen.getByTestId('echo-inbox-live').textContent).toBe('实时');

    unmount();
    expect(unsubscribed.count).toBe(1);
  });

  it('非白名单动作不翻转（避免无关审计刷屏）', async () => {
    render(<EchoInboxPanel open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('echo-inbox')).toBeTruthy());
    act(() => {
      for (const cb of listeners) cb({ action: 'memory_op', ts: Date.now() });
    });
    expect(screen.getByTestId('echo-inbox-live').textContent).toBe('手动');
  });

  it('没有窗口广播桥时保持「手动」，不抛错（浏览器降级）', async () => {
    delete (window as { api?: unknown }).api;
    render(<EchoInboxPanel open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('echo-inbox-live').textContent).toBe('手动'));
  });
});

describe('E6 · 回执收件箱展示口径修复', () => {
  it('全部召回零回执时给出诚实缺口提示，不冒充已归因', async () => {
    const ts = Date.now() - 60_000;
    mockState.rows = [
      { request_id: 'r-zero', action: 'recall', ts, project_id: 'P1', detail: { client: 'workbuddy', hits: 2, mems: ['m1', 'm2'] } },
    ];
    render(<EchoInboxPanel open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('ei-zero-receipt-hint')).toBeTruthy());
    expect(screen.getByTestId('ei-zero-receipt-hint').textContent).toContain('真实缺口');
    expect(screen.getByTestId('ei-coverage').textContent).toContain('0/1');
  });

  it('有回执时不显示缺口提示；估算标注与北京时区生效', async () => {
    const ts = Date.now() - 60_000;
    mockState.rows = [
      { request_id: 'r-covered', action: 'recall', ts, project_id: 'P1', detail: { client: 'qoder', hits: 1, mems: ['m1'], saved_tokens: 40 } },
      { request_id: 'r-covered', action: 'echo_receipt', ts, project_id: 'P1', detail: { kind: 'cited', cited: ['m1'] } },
    ];
    const { container } = render(<EchoInboxPanel open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('ei-coverage').textContent).toContain('1/1'));
    expect(screen.queryByTestId('ei-zero-receipt-hint')).toBeNull();
    expect(screen.getByTestId('echo-inbox').textContent).toContain('估算上限');
    expect(container.querySelector('.ei-time')?.textContent).toBe(bjHHmm(ts));
  });
});
