// P2.5：预热进度条的四态渲染锁。
// 关键纪律：宿主桥不可用时**整块不渲染**（绝不显示假进度）；跑完/未启用也不占位。
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { EMPTY_WARMUP_STATUS, type DenseWarmupStatus } from '../../../shared/denseWarmupStatus.ts';

const hostCallMock = vi.fn();
const hostCapabilityMock = vi.fn();

vi.mock('../../../desktop/hostBridge.ts', () => ({
  hostCall: (...args: unknown[]) => hostCallMock(...args),
  hostCapability: () => hostCapabilityMock(),
}));

const status = (patch: Partial<DenseWarmupStatus>): DenseWarmupStatus =>
  ({ ...EMPTY_WARMUP_STATUS, ...patch });

async function mount(): Promise<void> {
  const { WarmupProgress } = await import('../WarmupProgress.tsx');
  render(<WarmupProgress />);
}

describe('WarmupProgress', () => {
  beforeEach(() => {
    hostCallMock.mockReset();
    hostCapabilityMock.mockReset();
    hostCapabilityMock.mockReturnValue('native');
  });
  afterEach(() => cleanup());

  it('运行中：显示百分比与人话进度，并继续轮询', async () => {
    hostCallMock.mockResolvedValue(status({ state: 'running', total: 1000, scanned: 250, unique: 240, encoded: 240 }));
    await mount();
    await waitFor(() => expect(screen.getByTestId('warmup-progress')).toBeInTheDocument());
    expect(screen.getByTestId('warmup-progress')).toHaveTextContent('25%');
    expect(screen.getByTestId('warmup-bar')).toHaveAttribute('aria-valuenow', '25');
    expect(hostCallMock).toHaveBeenCalledWith('hybrid:warmupStatus', []);
  });

  it('已排期：显示排期提示，进度为 0', async () => {
    hostCallMock.mockResolvedValue(status({ state: 'pending', total: 8403 }));
    await mount();
    await waitFor(() => expect(screen.getByTestId('warmup-progress')).toBeInTheDocument());
    expect(screen.getByTestId('warmup-progress')).toHaveTextContent('30 秒');
    expect(screen.getByTestId('warmup-bar')).toHaveAttribute('aria-valuenow', '0');
  });

  it('异常停止：显示原因，且不再轮询', async () => {
    hostCallMock.mockResolvedValue(status({ state: 'error', total: 100, scanned: 40, reason: '连续 3 批编码失败' }));
    await mount();
    await waitFor(() => expect(screen.getByTestId('warmup-progress')).toHaveTextContent('连续 3 批编码失败'));
    await new Promise((r) => setTimeout(r, 30));
    expect(hostCallMock).toHaveBeenCalledTimes(1);
  });

  it('跑完 / 未启用：整块不渲染（跑完不打扰用户）', async () => {
    hostCallMock.mockResolvedValue(status({ state: 'done', total: 100, scanned: 100 }));
    await mount();
    await waitFor(() => expect(hostCallMock).toHaveBeenCalled());
    expect(screen.queryByTestId('warmup-progress')).toBeNull();
  });

  it('宿主桥不可用（纯浏览器）：不轮询也不渲染', async () => {
    hostCapabilityMock.mockReturnValue('none');
    await mount();
    await new Promise((r) => setTimeout(r, 20));
    expect(hostCallMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('warmup-progress')).toBeNull();
  });

  it('桥读失败：不渲染假数据，也不抛错', async () => {
    hostCallMock.mockRejectedValue(new Error('untrusted_sender'));
    await mount();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('warmup-progress')).toBeNull();
  });
});
