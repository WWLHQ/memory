// E6 收尾 · 上线开关卡：保存走 param_save 唯一入口；一键推荐值只改四项、不动 T1 影子档；
// 立即生成画像走到期前强制派生并如实回显结果。
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ECHO_LOOP } from '../../../shared/growthConfig.ts';

const { save, derive, load } = vi.hoisted(() => ({
  save: vi.fn(async (_echo?: unknown, _requestId?: string) => ({ request_id: 'req_x', version: 7 })),
  derive: vi.fn(async (_storage?: unknown, _opts?: unknown) => ({ status: 'written', snapshot: { cards: [{}, {}] } })),
  load: vi.fn(async () => ({ ...DEFAULT_ECHO_LOOP })),
}));

vi.mock('../../growth/coreGrowth.ts', () => ({
  coreLoadEchoConfig: load,
  coreSaveEchoConfig: save,
}));
vi.mock('../../kernel.ts', () => ({
  getKernelStorage: () => ({}),
  newRequestId: () => 'req_x',
}));
vi.mock('../../../core/memagent/echoProfileCard.ts', () => ({
  deriveUserProfile: derive,
}));

import { EchoLoopCard } from '../EchoLoopCard.tsx';

beforeEach(() => {
  save.mockClear();
  derive.mockClear();
  load.mockClear();
  load.mockImplementation(async () => ({ ...DEFAULT_ECHO_LOOP }));
});

describe('E6 · 回显与闭环开关', () => {
  it('一键按方案开启：只改 glance-v2 / projection active / lifecycle active / profile_derive，T1 保持影子', async () => {
    render(<EchoLoopCard />);
    await waitFor(() => expect(screen.getByTestId('echo-preset')).toBeTruthy());
    fireEvent.click(screen.getByTestId('echo-preset'));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const saved = save.mock.calls[0]![0] as unknown as Record<string, unknown>;
    expect(saved.echo_style).toBe('glance-v2');
    expect(saved.projection).toBe('active');
    expect((saved.lifecycle_auto as Record<string, unknown>).mode).toBe('active');
    expect((saved.lifecycle_auto as Record<string, unknown>).t1).toBe('shadow');
    expect(saved.profile_derive).toBe(true);
    expect(saved.receipt_mode).toBe('shadow');
    await waitFor(() => expect(screen.getByTestId('echo-note').textContent).toContain('已保存'));
  });

  it('手动改值后保存：保存的是当前控件值', async () => {
    render(<EchoLoopCard />);
    await waitFor(() => expect((screen.getByTestId('echo-style') as HTMLSelectElement).value).toBe('classic'));
    fireEvent.change(screen.getByTestId('echo-style'), { target: { value: 'glance-v2' } });
    fireEvent.change(screen.getByTestId('echo-projection'), { target: { value: 'active' } });
    fireEvent.click(screen.getByTestId('echo-save'));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const saved = save.mock.calls[0]![0] as unknown as Record<string, unknown>;
    expect(saved.echo_style).toBe('glance-v2');
    expect(saved.projection).toBe('active');
    expect(saved.profile_derive).toBe(false);
  });

  it('立即生成画像：显示 written 与卡数；失败不伪装成功', async () => {
    render(<EchoLoopCard />);
    await waitFor(() => expect(screen.getByTestId('echo-derive-now')).toBeTruthy());
    fireEvent.click(screen.getByTestId('echo-derive-now'));
    await waitFor(() => expect(screen.getByTestId('echo-profile-note').textContent).toContain('已生成 2 张画像卡'));
    expect(derive).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ enabled: true, force: true }));
  });

  it('读不到真实配置（未登录）：如实报错并锁住控件，不拿默认值冒充当前配置', async () => {
    load.mockImplementation(async () => { throw new Error('需要登录后操作（会话已过期或未登录）'); });
    render(<EchoLoopCard />);
    await waitFor(() => expect(screen.getByTestId('echo-note').textContent).toContain('读取失败'));
    expect((screen.getByTestId('echo-save') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('echo-preset') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('echo-style') as HTMLSelectElement).disabled).toBe(true);
  });
});
