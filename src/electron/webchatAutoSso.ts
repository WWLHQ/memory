/**
 * 小米 MiMO SSO 静默续期（2026-12-30 实机取证）。
 *
 * 事实：Studio 登录态是 `.mimo.mi.com` 的会话级 Cookie（mimo-mi-st_serviceToken），
 * 不落盘，每次桌面端重启都会丢；而小米账号 Cookie（`.account.xiaomi.com` passToken）
 * 是持久的。走站点自己的登录入口即可静默换发新会话，无需用户再次手输账号密码：
 *   https://mimo.mi.com/studio/open-apis/v1/genLoginUrl
 *   -> 302 https://account.xiaomi.com/pass/serviceLogin?sid=mimo-mi-st&callback=...
 *   -> 302 https://mimo.mi.com/sts?... -> https://mimo.mi.com/studio/
 *
 * 纪律：只读 passToken 存在性，绝不读取/落盘令牌明文；失败 fail-open，交回 need_relogin。
 */
export const MIMO_SSO_SITE = 'mimo';
export const MIMO_SSO_ENTRY = 'https://mimo.mi.com/studio/open-apis/v1/genLoginUrl';
export const MIMO_STUDIO_URL = 'https://mimo.mi.com/studio/';
export const MIMO_PASS_TOKEN_NAME = 'passToken';
export const MIMO_SESSION_COOKIE_NAME = 'mimo-mi-st_serviceToken';

export interface SsoRenewReport {
  attempted: boolean;
  renewed: boolean;
  reason?: 'not_applicable' | 'already_logged_in' | 'no_pass_token' | 'sso_failed';
}

export type SsoLog = (event: string, data?: Record<string, unknown>, level?: 'warn' | 'error') => void;

interface CookieLike {
  domain?: string;
  name?: string;
  session?: boolean;
}

interface SsoWebContents {
  session?: {
    cookies: { get(filter: { name?: string; domain?: string }): Promise<CookieLike[]> };
  };
  isLoading?: () => boolean;
}

export interface SsoWindowLike {
  isDestroyed?: () => boolean;
  loadURL(url: string): Promise<void>;
  webContents: SsoWebContents;
}

export function isMimoSsoSite(site: string): boolean {
  return site === MIMO_SSO_SITE;
}

async function hasDomainCookie(wc: SsoWebContents, name: string, domainSuffix: string): Promise<boolean> {
  const list = await wc.session?.cookies.get({ name });
  return Array.isArray(list) && list.some((c) => {
    const d = String(c.domain ?? '').toLowerCase().replace(/^\./, '');
    return c.name === name && (d === domainSuffix || d.endsWith(`.${domainSuffix}`));
  });
}

async function settle(wc: SsoWebContents, ms = 150): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (!wc.isLoading || !wc.isLoading()) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, ms));
}

function withSsoTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => { if (timer) clearTimeout(timer); }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}超时（${ms}ms）`)), ms);
    }),
  ]);
}

/** 在隐藏采集窗打开站点前调用：只在缺会话 Cookie 且有持久 passToken 时静默续期一次。 */
export async function renewMimoSsoIfNeeded(
  site: string,
  win: SsoWindowLike,
  log: SsoLog,
  timeoutMs = 20_000,
): Promise<SsoRenewReport> {
  if (!isMimoSsoSite(site)) return { attempted: false, renewed: false, reason: 'not_applicable' };
  const wc = win.webContents;
  try {
    if (await hasDomainCookie(wc, MIMO_SESSION_COOKIE_NAME, 'mimo.mi.com')) {
      return { attempted: false, renewed: false, reason: 'already_logged_in' };
    }
    if (!(await hasDomainCookie(wc, MIMO_PASS_TOKEN_NAME, 'account.xiaomi.com'))) {
      return { attempted: false, renewed: false, reason: 'no_pass_token' };
    }
    await withSsoTimeout(win.loadURL(MIMO_SSO_ENTRY), timeoutMs, '小米 SSO 续期');
    await settle(wc);
    if (!(await hasDomainCookie(wc, MIMO_SESSION_COOKIE_NAME, 'mimo.mi.com')) && !win.isDestroyed?.()) {
      await withSsoTimeout(win.loadURL(MIMO_STUDIO_URL), timeoutMs, '小米 Studio 落地');
      await settle(wc);
    }
    const renewed = await hasDomainCookie(wc, MIMO_SESSION_COOKIE_NAME, 'mimo.mi.com');
    // 只记布尔与原因，绝不记录 passToken / serviceToken 明文
    log('webchat-auto:mimo-sso-renew', { ok: renewed, hadPassToken: true });
    return { attempted: true, renewed, reason: renewed ? undefined : 'sso_failed' };
  } catch (e) {
    log('webchat-auto:mimo-sso-renew', {
      ok: false,
      hadPassToken: true,
      error: String((e as Error)?.message ?? e).slice(0, 120),
    }, 'warn');
    return { attempted: true, renewed: false, reason: 'sso_failed' };
  }
}
