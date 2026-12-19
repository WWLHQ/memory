// 壳层登录弹窗（批次49）：菜单栏 / 快速访问工具条 / 登录状态处三处入口共用同一个实例。
//
// 口径：
// - 只走真实 POST /api/login，并用 /api/me 核对身份；会话仍存 localStorage（session:realpage）；
// - 401（密码错误/账号不存在）、后端不可达、成功三态如实显示，文案与登录页同源；
// - 已登录时在弹窗内显示账号 / 团队 / 角色，并提供登出（登出结果同样如实回执）。

import { useEffect, useState } from 'react';
import { useLoginMirror } from '../Home/useLoginMirror.ts';
import { clearStoredSessionId, getStoredSessionId, storeSessionId } from '../Home/crossTabAuth.ts';
import { fetchSessionContext } from '../shared/session.ts';
import { homeBaseUrl } from '../backend.ts';
import { accountMenuApi, detectForm as detectVaultForm, type QuickAccount } from './accountMenuApi.ts';
import { Icon } from './Icons.tsx';
import type { Form } from '../../types/agentOnboard.ts';
import type { TenantContext } from '../../types/home.ts';

/** 端形态识别（与登录页同口径） */
function detectForm(): Form {
  if (typeof navigator === 'undefined' || !navigator.userAgent) return 'cli';
  const ua = navigator.userAgent;
  if (/Mobi|Android|iPhone|iPad|iPod/i.test(ua)) return 'mobile';
  if (/Mac/i.test(ua)) return 'mac';
  if (/Linux/i.test(ua)) return 'linux';
  return 'desktop';
}

/**
 * 登出真实会话：通知后端 /api/logout + 清本机会话。登录弹窗与壳层快捷按钮共用同一口径，
 * 避免两处各写一份 fetch/clear（曾因此出现「弹窗登出了但快捷入口还显示已登录」）。
 * 后端不可达也要清本机（否则用户卡在假登录态），但如实回执 backendAccepted。
 */
export async function logoutCurrentSession(): Promise<{ backendAccepted: boolean }> {
  const current = getStoredSessionId();
  let backendAccepted = false;
  if (current) {
    try {
      const res = await fetch(`${homeBaseUrl()}/api/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-id': current },
      });
      backendAccepted = res.ok;
    } catch {
      backendAccepted = false;
    }
  }
  clearStoredSessionId();
  return { backendAccepted };
}

export interface ShellLoginDialogProps {
  open: boolean;
  onClose: () => void;
  /** 打开意图：switch = 账号菜单「登录其他账号」进来，已登录也直接给登录表单；缺省 session = 看会话 / 未登录登录 */
  intent?: 'session' | 'switch';
  /** 会话变化回传：reason=check 仅打开弹窗时的 /api/me 复核；login/logout 才是用户真的切换了会话 */
  onSession: (ctx: TenantContext | null, reason: 'check' | 'login' | 'logout') => void;
}

interface DialogError {
  code: string;
  text: string;
}

export function ShellLoginDialog({ open, onClose, onSession, intent = 'session' }: ShellLoginDialogProps) {
  const { login } = useLoginMirror();
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<DialogError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [context, setContext] = useState<TenantContext | null>(null);
  const [sid, setSid] = useState<string | null>(null);
  const [check, setCheck] = useState<'none' | 'loading' | 'valid' | 'invalid'>('none');
  /** 密码显示切换：默认隐藏；切换只改 type，不改值也不抢焦点 */
  const [showPw, setShowPw] = useState(false);
  /** 登录选项：保持自动登录（持久化会话令牌）/ 添加到快速登录（加密保存凭据） */
  const [keepAutoLogin, setKeepAutoLogin] = useState(false);
  const [addQuickLogin, setAddQuickLogin] = useState(false);
  /** 本机已加密保存的快速账号：用于回显勾选状态 + 提供免密登录入口（只读视图，不含密码） */
  const [savedAccounts, setSavedAccounts] = useState<QuickAccount[]>([]);
  const [savedAutoAccount, setSavedAutoAccount] = useState<string | null>(null);
  const [quickBusy, setQuickBusy] = useState(false);
  /** 已登录时是否显示登录表单（登录其他账号）：switch 意图打开即 true，会话卡里点「登录其他账号」也置 true */
  const [formMode, setFormMode] = useState(false);

  // 每次打开都核对本机会话：有 sessionId 就向 /api/me 查真实身份，查不到即如实标为失效
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setShowPw(false);
    setKeepAutoLogin(false);
    setAddQuickLogin(false);
    setQuickBusy(false);
    setFormMode(intent === 'switch');
    // 回显本机已保存的凭据状态：让用户看见「添加到快速登录 / 保持自动登录」是否已启用，
    // 并在账号框预填最近保存的账号（list/restore 是本机恢复路径，无需会话）。
    void accountMenuApi.list().then((r) => {
      if (!alive || !r.ok) return;
      const accts = r.accounts ?? [];
      setSavedAccounts(accts);
      // 不再默认预填 accts[0]（凭据库顺序里 admin 常排第一，导致每次都登 admin）。
      // 改为列出全部已保存账号让用户点选；仅在仅有一个账号时预填，避免多账号下误登。
      if (accts.length === 1 && !getStoredSessionId()) setAccount(accts[0].account);
    });
    void accountMenuApi.restore().then((r) => {
      if (!alive || !r.ok || !r.account) return;
      setSavedAutoAccount(r.account);
    });
    const current = getStoredSessionId();
    setSid(current);
    setErr(null);
    setNotice(null);
    if (!current) {
      setContext(null);
      setCheck('none');
      onSession(null, 'check');
      return () => { alive = false; };
    }
    setCheck('loading');
    fetchSessionContext(current).then((ctx) => {
      if (!alive) return;
      setContext(ctx);
      setCheck(ctx ? 'valid' : 'invalid');
      onSession(ctx, 'check');
    });
    return () => { alive = false; };
  }, [open, onSession, intent]);

  // Esc 关闭（点击遮罩由 onMouseDown 处理）
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  /** 本机免密登录：账号必须已在凭据库加密保存，主进程持密请求 /api/login，密码不回渲染层 */
  async function quickLogin(saved: QuickAccount) {
    if (busy || quickBusy) return;
    setQuickBusy(true);
    setErr(null);
    setNotice(null);
    try {
      const r = await accountMenuApi.localLogin({
        account: saved.account,
        form: detectVaultForm(),
        keepAutoLogin: saved.isAutoLogin,
      });
      if (r.ok) {
        // 免密登录必须与密码登录、账号菜单切换同口径：会话先落 localStorage，
        // 否则 onSession 里的 hasActiveSession() 读不到 sid，界面呈「已登录但无会话」，
        // 重挂 iframe 后各页 /api/me 拿到 401 触发连锁重试（用户感知为「卡 5-10 秒」）。
        const sid = r.sessionId || getStoredSessionId();
        if (sid) storeSessionId(sid);
        setSid(sid);
        setContext(r.context);
        setCheck('valid');
        setFormMode(false);
        setPassword('');
        onSession(r.context, 'login');
        setNotice(`已用本机保存的凭据免密登录：${r.context.user_id} · 团队 ${r.context.team_id}。`);
        return;
      }
      setErr({
        code: r.code ?? '免密失败',
        text: r.reason === 'wrong'
          ? '本机保存的密码已失效或账号异常，请删除该快速账号后用密码重新登录。'
          : r.error,
      });
    } finally {
      setQuickBusy(false);
    }
  }

  async function submit() {
    if (busy) return;
    setNotice(null);
    if (!account.trim()) {
      setErr({ code: '本地校验', text: '账号不能为空（本机校验，未发请求）' });
      return;
    }
    if (!password) {
      setErr({ code: '本地校验', text: '密码不能为空（本机校验，未发请求）' });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await login({ account: account.trim(), password, form: detectForm() });
      if (res.ok) {
        setSid(res.context.session_id || getStoredSessionId());
        setContext(res.context);
        setCheck('valid');
        setFormMode(false);
        setPassword('');
        onSession(res.context, 'login');
        // 登录选项：按勾选把凭据/令牌交主进程加密落盘。失败如实提示，但不回滚已成功的登录。
        if (addQuickLogin || keepAutoLogin) {
          const sidForVault = res.context.session_id || getStoredSessionId() || '';
          const saved = await accountMenuApi.save({
            account: account.trim(),
            label: res.context.team_id || account.trim(),
            password,
            autoLogin: keepAutoLogin,
            sessionId: sidForVault,
          });
          setNotice(saved.ok
            ? `登录成功：${res.context.user_id} · 团队 ${res.context.team_id}。凭据已加密保存到本机，可免密切换/自动登录。`
            : `登录成功，但保存到本机失败：${saved.error}（不影响本次会话）。`);
        } else {
          setNotice(`登录成功：${res.context.user_id} · 团队 ${res.context.team_id} · 角色 ${res.context.role === 'admin' ? '管理员' : '成员'}。会话已保存在本机。`);
        }
        return;
      }
      if (res.reason === 'wrong') {
        const remaining = typeof res.remaining === 'number' ? res.remaining : null;
        const tail = remaining === null
          ? '连续 5 次失败会锁定 15 分钟。'
          : remaining > 0
            ? `还可尝试 ${remaining} 次（连续 5 次将锁定 15 分钟）。`
            : '已达 5 次失败，账号即将锁定。';
        setErr({ code: 'HTTP 401', text: `密码错误。${tail}` });
      } else if (res.reason === 'locked') {
        const until = res.lockedUntil ? new Date(res.lockedUntil) : null;
        setErr({
          code: 'HTTP 423',
          text: `账号已锁定${until ? `，至 ${until.toLocaleTimeString()} 后可重试` : '（临时锁定 15 分钟）'}。`,
        });
      } else if (res.reason === 'no_account') {
        setErr({ code: '后端拒绝', text: '账号不存在（后端未受理该账号，未创建会话）。' });
      } else if (res.reason === 'empty') {
        setErr({ code: 'HTTP 400', text: '账号或密码为空（后端拒绝）。' });
      } else if (res.reason === 'origin_blocked') {
        setErr({
          code: '来源被拒',
          text: `后端在线（${homeBaseUrl()}），但当前页面来源不在受信白名单内。请使用桌面端，或运行 npm run dev 拉起受信登录服务。`,
        });
      } else {
        setErr({
          code: '后端不可达',
          text: `登录后端未响应（${homeBaseUrl()}）。请确认桌面主进程已启动，或运行 npm run dev / npm run dev:backend。`,
        });
      }
      // 登录失败后端已清掉旧会话：弹窗同步回到未登录
      setSid(getStoredSessionId());
      setContext(null);
      setCheck('none');
      onSession(null, 'check');
    } finally {
      setBusy(false);
    }
  }

  async function doLogout() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    setErr(null);
    try {
      const { backendAccepted } = await logoutCurrentSession();
      setSid(null);
      setContext(null);
      setCheck('none');
      onSession(null, 'logout');
      setNotice(backendAccepted
        ? '已登出：后端已受理，本机会话已清除（其它视图回到只读）。'
        : `已清除本机会话；后端未确认登出（${homeBaseUrl()} 不可达或未受理）。`);
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;
  const role = context ? (context.role === 'admin' ? '管理员' : '成员') : '未登录（无角色）';
  const typedAccount = account.trim().toLowerCase();
  const matchedSaved = typedAccount
    ? savedAccounts.find((a) => a.account.toLowerCase() === typedAccount) ?? null
    : null;

  return (
    <div className="slm-mask" data-testid="shell-login-modal" role="presentation"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="slm-box" role="dialog" aria-modal="true" aria-label="登录与会话">
        <div className="slm-head">
          <span className="slm-mark"><span className="dot ok" /></span>
          <b>{intent === 'switch' ? '登录其他账号' : '登录与会话'}</b>
          <span className="slm-spring" />
          <button className="slm-x" type="button" aria-label="关闭登录弹窗" data-testid="slm-close" onClick={onClose}>✕</button>
        </div>

        {check === 'valid' && context && !formMode ? (
          <div className="slm-session" data-testid="slm-session">
            <div className="slm-ok-title">已登录（/api/me 已确认）</div>
            <div className="slm-grid">
              <span>账号</span><b data-testid="slm-session-account">{context.user_id}</b>
              <span>团队</span><b data-testid="slm-session-team">{context.team_id}</b>
              <span>企业</span><b>{context.enterprise_id}</b>
              <span>角色</span><b data-testid="slm-session-role">{role}</b>
              <span>会话</span><b className="slm-mono">{sid ? `${sid.slice(0, 10)}…` : '本机已保存'}</b>
            </div>
            <div className="slm-note">会话保存在本机 localStorage（session:realpage），关闭应用后仍有效；后端重启后旧会话可能失效，此处会如实提示。</div>
            <button className="slm-btn" type="button" data-testid="slm-switch-account" onClick={() => setFormMode(true)} disabled={busy}>
              登录其他账号（切换账号）
            </button>
            <button className="slm-btn ghost" type="button" data-testid="slm-logout" onClick={() => void doLogout()} disabled={busy}>
              {busy ? '处理中…' : '登出（清除本机会话）'}
            </button>
          </div>
        ) : (
          <>
            {check === 'valid' && context && (
              <div className="slm-switch-note" data-testid="slm-switch-note">
                <span>当前已登录 <b>{context.user_id}</b>（团队 {context.team_id}）。用下方账号登录后将切换本机会话。</span>
                <button className="slm-link" type="button" data-testid="slm-back-session" onClick={() => setFormMode(false)}>返回当前账号</button>
              </div>
            )}
            {!(check === 'valid' && context) && check !== 'none' && (
              <div className="slm-stale" data-testid="slm-session-invalid">
                {check === 'loading'
                  ? '正在核对本机会话（/api/me）…'
                  : '本机会话已失效：后端 /api/me 未授权（会话 401），请重新登录。'}
              </div>
            )}
            {savedAccounts.length > 0 && !formMode && (
              <div className="slm-saved-list" data-testid="slm-saved-list">
                <div className="slm-saved-hint">本机已保存 {savedAccounts.length} 个账号，点选即免密登录：</div>
                {savedAccounts.map((a) => (
                  <button
                    key={a.account}
                    type="button"
                    className={`slm-saved-item${a.account.toLowerCase() === typedAccount ? ' active' : ''}`}
                    data-testid={`slm-saved-${a.account}`}
                    onClick={() => { setAccount(a.account); void quickLogin(a); }}
                    disabled={busy || quickBusy}
                  >
                    <span className="slm-saved-name">{a.label || a.account}</span>
                    <span className="slm-saved-acct">{a.account}</span>
                    {a.isAutoLogin && <span className="slm-saved-auto">自动登录</span>}
                  </button>
                ))}
              </div>
            )}
            <label className="slm-field">
              <span>账号</span>
              <input
                type="text"
                data-testid="slm-account"
                placeholder="账号（手机号或邮箱）"
                value={account}
                autoComplete="username"
                onChange={(e) => setAccount(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
              />
            </label>
            {matchedSaved && (
              <div className="slm-quick" data-testid="slm-quick-entry">
                <div className="slm-quick-hint">
                  本机已为 <b>{matchedSaved.account}</b> 加密保存凭据
                  {savedAutoAccount === matchedSaved.account ? '，并已开启保持自动登录' : ''}。无需重新输入密码。
                </div>
                <button
                  className="slm-btn ghost"
                  type="button"
                  data-testid="slm-quick-login"
                  onClick={() => void quickLogin(matchedSaved)}
                  disabled={busy || quickBusy}
                >
                  {quickBusy ? '免密登录中…' : '用本机凭据免密登录'}
                </button>
              </div>
            )}
            <label className="slm-field">
              <span>密码</span>
              <span className="slm-pw">
                <input
                  type={showPw ? 'text' : 'password'}
                  data-testid="slm-password"
                  placeholder="密码"
                  value={password}
                  autoComplete="current-password"
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
                />
                <button
                  type="button"
                  className="slm-pw-eye"
                  data-testid="slm-pw-toggle"
                  aria-label={showPw ? '隐藏密码' : '显示密码'}
                  aria-pressed={showPw}
                  title={showPw ? '隐藏密码' : '显示密码'}
                  // 按下时不抢焦点，输入框保持光标位置；只切换 type，内容不变
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setShowPw((v) => !v)}
                >
                  <Icon name={showPw ? 'eye' : 'eye-off'} size={13} />
                </button>
              </span>
            </label>
            <div className="slm-options">
              <label className="slm-opt">
                <input
                  type="checkbox"
                  data-testid="slm-keep-auto"
                  checked={keepAutoLogin}
                  onChange={(e) => setKeepAutoLogin(e.target.checked)}
                />
                <span>保持自动登录</span>
              </label>
              <label className="slm-opt">
                <input
                  type="checkbox"
                  data-testid="slm-add-quick"
                  checked={addQuickLogin}
                  onChange={(e) => setAddQuickLogin(e.target.checked)}
                />
                <span>添加到快速登录</span>
              </label>
            </div>
            <div className="slm-opt-note">勾选项决定「本次登录是否重新保存凭据」：勾选后经系统密钥环加密落本机，下次可免密登录、在账号菜单里免密切换。上方若提示本机已保存该账号，直接点免密登录即可，不必再输密码；勾选框不自动改动，以免覆盖你本次的选择。</div>
            <button className="slm-btn" type="button" data-testid="slm-submit" onClick={() => void submit()} disabled={busy}>
              {busy ? '登录中…' : check === 'valid' && context ? '登录并切换账号' : '登录'}
            </button>
          </>
        )}

        {err && (
          <div className="slm-err" role="alert" data-testid="slm-error">
            <span className="slm-code">{err.code}</span>
            <span>{err.text}</span>
          </div>
        )}
        {notice && <div className="slm-notice" role="status" data-testid="slm-notice">{notice}</div>}

        <div className="slm-foot">
          <span>后端 <b className="slm-mono">{homeBaseUrl()}</b></span>
          <span>POST /api/login · 会话 /api/me · 兜底页 login.html</span>
        </div>
      </div>
    </div>
  );
}
