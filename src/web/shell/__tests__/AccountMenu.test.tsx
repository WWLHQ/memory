// 头像账号菜单单测（图1/图2）：菜单三项 / 切换列表当前打勾 / 免密切换回执上抛 / 失败如实提示。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { TenantContext } from '../../../types/home.ts';
import { AccountMenu } from '../AccountMenu.tsx';
import { accountMenuApi } from '../accountMenuApi.ts';

vi.mock('../accountMenuApi.ts', () => ({
  detectForm: () => 'desktop',
  accountMenuApi: {
    list: vi.fn(),
    switchAccount: vi.fn(),
  },
}));

const identity = {
  user_id: '13838528400a', team_id: 't1', enterprise_id: 'e1', role: 'member', session_id: 'sid-1',
} as TenantContext;

describe('AccountMenu 账号菜单', () => {
  const listMock = vi.mocked(accountMenuApi.list);
  const switchMock = vi.mocked(accountMenuApi.switchAccount);
  const onClose = vi.fn();
  const onMyAccount = vi.fn();
  const onLogout = vi.fn();
  const onSwitched = vi.fn();
  const onLoginNew = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    listMock.mockResolvedValue({
      ok: true,
      accounts: [
        { account: '13838528400', label: '工作站-8400', savedAt: 1, isAutoLogin: false },
        { account: '13838528400a', label: '工作站-8400a', savedAt: 2, isAutoLogin: true },
      ],
    });
    switchMock.mockResolvedValue({
      ok: true,
      context: { ...identity, user_id: '13838528400' },
      sessionId: 'sid-2',
    });
  });

  function renderMenu() {
    return render(
      <AccountMenu
        identity={identity}
        onClose={onClose}
        onMyAccount={onMyAccount}
        onLogout={onLogout}
        onSwitched={onSwitched}
        onLoginNew={onLoginNew}
      />,
    );
  }

  it('图1：账号卡片 + 切换账号/我的账号/退出登录三项，动作按钮上抛', async () => {
    renderMenu();
    await waitFor(() => expect(vi.mocked(accountMenuApi.list)).toHaveBeenCalledOnce());
    expect(screen.getByTestId('am-account')).toHaveTextContent('13838528400a');
    expect(screen.getByTestId('am-switch')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('am-mine'));
    expect(onMyAccount).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId('am-logout'));
    expect(onLogout).toHaveBeenCalledOnce();
  });

  it('图2：登录其他账号列表，当前账号打勾且不可点；返回可回图1', async () => {
    renderMenu();
    fireEvent.click(screen.getByTestId('am-switch'));
    await waitFor(() => expect(screen.getByTestId('am-account-13838528400a')).toBeInTheDocument());
    const current = screen.getByTestId('am-account-13838528400a');
    expect(current).toBeDisabled();
    expect(current).toHaveTextContent('✓');
    expect(screen.getByTestId('am-account-13838528400')).toBeEnabled();
    fireEvent.click(screen.getByTestId('am-back'));
    expect(screen.getByTestId('am-mine')).toBeInTheDocument();
  });

  it('点「登录其他账号」标题与底部入口都能跳登录界面输入新账号', async () => {
    renderMenu();
    fireEvent.click(screen.getByTestId('am-switch'));
    await waitFor(() => expect(screen.getByTestId('am-login-new')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('am-login-new'));
    expect(onLoginNew).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('am-login-new-btn'));
    expect(onLoginNew).toHaveBeenCalledTimes(2);
  });

  it('点非当前账号免密切换：回执 context/session 交回壳层，密码不经渲染层', async () => {
    renderMenu();
    fireEvent.click(screen.getByTestId('am-switch'));
    await waitFor(() => expect(screen.getByTestId('am-account-13838528400')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('am-account-13838528400'));
    await waitFor(() => expect(onSwitched).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: '13838528400' }),
      'sid-2',
    ));
    expect(switchMock).toHaveBeenCalledWith(
      { account: '13838528400', form: expect.any(String), keepAutoLogin: false },
    );
  });

  it('列表为空时给出人话提示，不伪造账号', async () => {
    listMock.mockResolvedValue({ ok: true, accounts: [] });
    renderMenu();
    fireEvent.click(screen.getByTestId('am-switch'));
    await waitFor(() => expect(screen.getByTestId('am-empty')).toBeInTheDocument());
    expect(screen.getByTestId('am-empty')).toHaveTextContent('还没有保存快速登录账号');
  });

  it('列表读取失败时如实显示错误，不崩', async () => {
    listMock.mockResolvedValue({ ok: false, code: 'HOST_UNAVAILABLE', error: '未连接桌面宿主' });
    renderMenu();
    fireEvent.click(screen.getByTestId('am-switch'));
    await waitFor(() => expect(screen.getByTestId('am-list-error')).toHaveTextContent('未连接桌面宿主'));
  });

  it('取消方式：Esc 关闭、点菜单外部关闭；点菜单内部与头像不误关', async () => {
    renderMenu();
    await waitFor(() => expect(vi.mocked(accountMenuApi.list)).toHaveBeenCalledOnce());
    fireEvent.pointerDown(screen.getByTestId('am-mine'));
    expect(onClose).not.toHaveBeenCalled();
    const outside = document.createElement('div');
    outside.setAttribute('data-testid', 'outside-node');
    document.body.appendChild(outside);
    try {
      fireEvent.pointerDown(outside);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      outside.remove();
    }
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
