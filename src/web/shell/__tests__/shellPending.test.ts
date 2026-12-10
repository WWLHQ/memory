// 写入兜底计数：解锁后必须主动触发内核重放并重读，不能干等下一次 MCP 写入
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pendingWritesMock = vi.fn();
const l0StateMock = vi.fn();

vi.mock('../taskpane.ts', () => ({ loadPendingWrites: () => pendingWritesMock() }));
vi.mock('../../shared/l0WriteState.ts', () => ({ readL0WriteState: () => l0StateMock() }));
vi.mock('../../desktop/hostBridge.ts', () => ({ hostCall: vi.fn(), hostCapability: () => 'none' }));
vi.mock('../statusbar.ts', () => ({ loadCollectorStatus: vi.fn() }));
vi.mock('../../shared/session.ts', () => ({ currentSessionId: () => null }));

import { loadPendingCount } from '../shellStatus.ts';

describe('loadPendingCount · 解锁后自动重放', () => {
  beforeEach(() => {
    pendingWritesMock.mockReset();
    l0StateMock.mockReset();
  });

  it('写密钥已解锁：触发一次状态读取并重读计数（1 → 0）', async () => {
    pendingWritesMock
      .mockResolvedValueOnce({ status: 'ok', view: { count: 1 } })
      .mockResolvedValueOnce({ status: 'ok', view: { count: 0 } });
    l0StateMock.mockResolvedValue({ unlocked: true, pending: 1, source: 'kernel', detail: null });

    const r = await loadPendingCount();
    expect(pendingWritesMock).toHaveBeenCalledTimes(2);
    expect(r).toEqual({ status: 'ok', view: 0 });
  });

  it('写密钥未解锁：不重读，如实保留待解锁计数', async () => {
    pendingWritesMock.mockResolvedValue({ status: 'ok', view: { count: 1 } });
    l0StateMock.mockResolvedValue({ unlocked: false, pending: 1, source: 'kernel', detail: null });

    const r = await loadPendingCount();
    expect(pendingWritesMock).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ status: 'ok', view: 1 });
  });
});
