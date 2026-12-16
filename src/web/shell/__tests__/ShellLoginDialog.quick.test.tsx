// 登录弹窗「快速登录回显 + 免密入口」单测：
// 钉住两个用户反馈：①已保存的账号打开弹窗要回显状态，不再像按钮没启用；②再次登录无需重输密码。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { TenantContext } from '../../../types/home.ts';
import { ShellLoginDialog } from '../ShellLoginDialog.tsx';
import { accountMenuApi } from '../accountMenuApi.ts';
import { fetchSessionContext } from '../../shared/session.ts';
import { clearStoredSessionId, storeSessionId } from '../../Home/crossTabAuth.ts';

vi.mock('../accountMenuApi.ts', () => ({
  detectForm: () => 'desktop',
  accountMenuApi: {
    list: vi.fn(),
    restore: vi.fn(),
    localLogin: vi.fn(),
    save: vi.fn(),
  },
}));

vi.mock('../../Home/useLoginMirror.ts', () => ({
  useLoginMirror: () => ({ login: vi.fn() }),
}));

vi.mock('../../shared/session.ts', () => ({
  fetchSessionContext: vi.fn(async () => null),
}));

const ctx = {
  user_id: '13838528400', team_id: 't1', enterprise_id: 'e1', role: 'member',
  session_id: 'sid-quick',
} as TenantContext;

describe('登录弹窗快速登录回显', () => {
  const listMock = vi.mocked(accountMenuApi.list);
  const restoreMock = vi.mocked(accountMenuApi.restore);
  const localLoginMock = vi.mocked(accountMenuApi.localLogin);
  const onSession = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    listMock.mockResolvedValue({
      ok: true,
      accounts: [{ account: '13838528400', label: '工作站-8400', savedAt: 1000, isAutoLogin: true }],
    });
    restoreMock.mockResolvedValue({ ok: true, account: '13838528400', sessionId: 'sid-quick' });
    localLoginMock.mockResolvedValue({ ok: true, context: ctx, sessionId: 'sid-quick' });
  });

  function renderDialog() {
    return render(<ShellLoginDialog open onClose={vi.fn()} onSession={onSession} />);
  }

  it('打开时读本机凭据库并回显：账号框预填已保存账号，提示已保存凭据与自动登录', async () => {
    renderDialog();
    await waitFor(() => expect(screen.getByTestId('slm-account')).toHaveValue('13838528400'));
    expect(screen.getByTestId('slm-quick-entry')).toHaveTextContent('已开启保持自动登录');
    expect(screen.getByTestId('slm-quick-login')).toBeInTheDocument();
  });

  it('再次登录点免密：主进程持密登录，回执落会话，无需输入密码', async () => {
    renderDialog();
    await waitFor(() => expect(screen.getByTestId('slm-quick-login')).toBeEnabled());
    expect(screen.getByTestId('slm-password')).toHaveValue('');
    fireEvent.click(screen.getByTestId('slm-quick-login'));
    await waitFor(() => expect(onSession).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: '13838528400' }), 'login',
    ));
    expect(localLoginMock).toHaveBeenCalledWith(
      expect.objectContaining({ account: '13838528400' }),
    );
    expect(screen.getByTestId('slm-notice')).toHaveTextContent('免密登录');
  });

  it('免密失败如实提示原因，不冒充登录成功', async () => {
    localLoginMock.mockResolvedValue({
      ok: false, code: 'E_LOGIN_FAILED', error: '快速登录失败', reason: 'wrong',
    });
    renderDialog();
    await waitFor(() => expect(screen.getByTestId('slm-quick-login')).toBeEnabled());
    fireEvent.click(screen.getByTestId('slm-quick-login'));
    await waitFor(() => expect(screen.getByTestId('slm-error')).toHaveTextContent('密码已失效'));
    expect(onSession).not.toHaveBeenCalledWith(expect.anything(), 'login');
  });

  it('没有已保存账号时不显示免密入口，保留密码登录', async () => {
    listMock.mockResolvedValue({ ok: true, accounts: [] });
    restoreMock.mockResolvedValue({ ok: true, account: null, sessionId: null });
    renderDialog();
    await waitFor(() => expect(listMock).toHaveBeenCalledOnce());
    expect(screen.queryByTestId('slm-quick-entry')).not.toBeInTheDocument();
    expect(screen.getByTestId('slm-submit')).toBeInTheDocument();
  });

  it('已登录且 intent=switch：直接给登录表单（不是会话卡），并提示登录后将切换本机会话', async () => {
    storeSessionId('sid-quick');
    vi.mocked(fetchSessionContext).mockResolvedValue(ctx);
    try {
      render(<ShellLoginDialog open intent="switch" onClose={vi.fn()} onSession={onSession} />);
      await waitFor(() => expect(screen.getByTestId('slm-password')).toBeInTheDocument());
      expect(screen.queryByTestId('slm-session')).not.toBeInTheDocument();
      expect(screen.getByTestId('slm-account')).toBeInTheDocument();
      expect(screen.getByTestId('slm-switch-note')).toHaveTextContent('13838528400');
      expect(screen.getByTestId('slm-submit')).toHaveTextContent('登录并切换账号');
    } finally {
      clearStoredSessionId();
      vi.mocked(fetchSessionContext).mockResolvedValue(null);
    }
  });

  it('已登录且 intent=session：显示会话卡，点「登录其他账号」切到表单，点「返回当前账号」回会话卡', async () => {
    storeSessionId('sid-quick');
    vi.mocked(fetchSessionContext).mockResolvedValue(ctx);
    try {
      renderDialog();
      await waitFor(() => expect(screen.getByTestId('slm-session')).toBeInTheDocument());
      expect(screen.queryByTestId('slm-password')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('slm-switch-account'));
      await waitFor(() => expect(screen.getByTestId('slm-password')).toBeInTheDocument());
      expect(screen.getByTestId('slm-switch-note')).toHaveTextContent('13838528400');
      fireEvent.click(screen.getByTestId('slm-back-session'));
      await waitFor(() => expect(screen.getByTestId('slm-session')).toBeInTheDocument());
      expect(screen.queryByTestId('slm-password')).not.toBeInTheDocument();
    } finally {
      clearStoredSessionId();
      vi.mocked(fetchSessionContext).mockResolvedValue(null);
    }
  });
});
