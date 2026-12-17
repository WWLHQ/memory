// 成员登录后的头像账号菜单（图1 / 图2）：
// 图1 —— 当前账号卡片（昵称 / 账号）+ 切换账号 / 我的账号 / 退出登录；
// 图2 —— 点「切换账号」弹「登录其他账号」列表，当前账号打勾，点非当前项免密一键切换。
// 交互边界：只展示真实会话身份与本机已保存账号；切换由主进程持密请求 /api/login，
// 成功回执（context + sessionId）交回壳层落会话，密码/令牌绝不进渲染层。
import { useEffect, useState } from 'react';
import { accountMenuApi, detectForm, type QuickAccount } from './accountMenuApi.ts';
import type { TenantContext } from '../../types/home.ts';
import './accountMenu.css';

export interface AccountMenuProps {
  /** 当前真实身份（/api/me 已确认）；用于高亮当前账号与填充账号卡片 */
  identity: TenantContext;
  onClose: () => void;
  /** 打开「我的账号」（账号与安全页 / 会话弹窗由壳层决定） */
  onMyAccount: () => void;
  /** 退出登录：壳层执行真实 /api/logout + 清会话 */
  onLogout: () => void;
  /** 免密切换成功：壳层落会话 + 重挂中心区 */
  onSwitched: (ctx: TenantContext, sid: string) => void;
  /** 「登录其他账号」入口：关菜单 + 开登录弹窗，输入新账号密码登录 */
  onLoginNew: () => void;
}

type Stage = 'root' | 'switch';

export function AccountMenu({ identity, onClose, onMyAccount, onLogout, onSwitched, onLoginNew }: AccountMenuProps) {
  const [stage, setStage] = useState<Stage>('root');
  const [accounts, setAccounts] = useState<QuickAccount[]>([]);
  const [listState, setListState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [listErr, setListErr] = useState<string | null>(null);
  const [busyAccount, setBusyAccount] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  // 打开菜单即拉真实账号列表（失败如实显示原因，不编造账号）
  useEffect(() => {
    let alive = true;
    setListState('loading');
    void accountMenuApi.list().then((r) => {
      if (!alive) return;
      if (r.ok) {
        setAccounts(r.accounts);
        setListState('ready');
      } else {
        setListState('error');
        setListErr(r.error);
      }
    });
    return () => { alive = false; };
  }, []);

  // Esc 关闭（与 ShellLoginDialog 同口径）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 点菜单外部关闭（点空白 / 切页 / 点别的按钮）；头像自身由 Workspace 切换开关处理，不在这里关
  useEffect(() => {
    const onDown = (e: Event) => {
      const t = e.target as Element | null;
      if (!t || typeof t.closest !== 'function') return;
      if (t.closest('.account-menu') || t.closest('[data-testid="shell-avatar"]')) return;
      onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  async function switchTo(account: string) {
    if (busyAccount) return;
    if (account === identity.user_id) return;
    setBusyAccount(account);
    setActionErr(null);
    const r = await accountMenuApi.switchAccount({
      account,
      form: detectForm(),
      keepAutoLogin: accounts.find((a) => a.account === account)?.isAutoLogin ?? false,
    });
    setBusyAccount(null);
    if (r.ok) {
      onSwitched(r.context, r.sessionId);
      return;
    }
    setActionErr(r.reason === 'wrong' ? `密码已变更或账号异常，请删除后重新添加（剩余可尝试次数：${typeof r.remaining === 'number' ? `${r.remaining} 次` : '后端未提供'}）` : r.error);
  }

  const current = identity.user_id;

  return (
    <div className="account-menu" data-testid="shell-account-menu" role="dialog" aria-label="账号菜单">
      {stage === 'root' ? (
        <>
          <div className="am-card">
            <span className="am-avatar" aria-hidden="true">{(current || 'U').slice(0, 1).toUpperCase()}</span>
            <div className="am-ident">
              <div className="am-name">暂无昵称</div>
              <div className="am-account" data-testid="am-account">{current}</div>
            </div>
          </div>
          <div className="am-actions">
            <button
              className="am-item"
              type="button"
              data-testid="am-switch"
              onClick={() => setStage('switch')}
            >
              <span className="am-ic" aria-hidden="true">⇄</span>
              <span>切换账号</span>
              <span className="am-arrow" aria-hidden="true">›</span>
            </button>
            <button className="am-item" type="button" data-testid="am-mine" onClick={onMyAccount}>
              <span className="am-ic" aria-hidden="true">◎</span>
              <span>我的账号</span>
            </button>
            <button className="am-item danger" type="button" data-testid="am-logout" onClick={onLogout}>
              <span className="am-ic" aria-hidden="true">⏻</span>
              <span>退出登录</span>
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="am-head">
            <button className="am-back" type="button" data-testid="am-back" onClick={() => setStage('root')} aria-label="返回">‹</button>
            <button
              className="am-head-title"
              type="button"
              data-testid="am-login-new"
              title="输入新账号密码登录（不在本机保存的账号）"
              onClick={onLoginNew}
            >
              登录其他账号<span className="am-head-arrow" aria-hidden="true">↗</span>
            </button>
          </div>
          {listState === 'loading' && <div className="am-hint">正在读取本机快速账号…</div>}
          {listState === 'error' && <div className="am-hint err" data-testid="am-list-error">{listErr}</div>}
          {listState === 'ready' && accounts.length === 0 && (
            <div className="am-hint" data-testid="am-empty">本机还没有保存快速登录账号。登录时勾选「添加到快速登录」即可出现在这里。</div>
          )}
          <div className="am-list">
            {accounts.map((a) => {
              const isCurrent = a.account === current;
              return (
                <button
                  key={a.account}
                  className={`am-account-row${isCurrent ? ' current' : ''}`}
                  type="button"
                  data-testid={`am-account-${a.account}`}
                  disabled={isCurrent || busyAccount !== null}
                  onClick={() => void switchTo(a.account)}
                >
                  <span className="am-row-ident">
                    <span className="am-row-name">{a.label}</span>
                    <span className="am-row-account">{a.account}</span>
                  </span>
                  <span className="am-row-mark" aria-label={isCurrent ? '当前账号' : '点击免密切换'}>
                    {busyAccount === a.account ? '…' : isCurrent ? '✓' : ''}
                  </span>
                </button>
              );
            })}
          </div>
          {actionErr && <div className="am-hint err" data-testid="am-action-error" role="alert">{actionErr}</div>}
          <button
            className="am-login-new"
            type="button"
            data-testid="am-login-new-btn"
            onClick={onLoginNew}
          >
            <span className="am-ic" aria-hidden="true">＋</span>
            <span>用新账号密码登录</span>
            <span className="am-arrow" aria-hidden="true">↗</span>
          </button>
          <div className="am-hint am-hint-quiet">上面只列出本机已保存凭据的账号；要登录别的账号请点这里输入密码。</div>
        </>
      )}
    </div>
  );
}
