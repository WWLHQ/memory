import { describe, expect, it } from 'vitest';
import {
  MIMO_SSO_ENTRY,
  MIMO_STUDIO_URL,
  isMimoSsoSite,
  renewMimoSsoIfNeeded,
  type SsoWindowLike,
} from '../webchatAutoSso.ts';

type Cookie = { domain: string; name: string; session: boolean };

function makeWin(cookies: Cookie[], opts?: { failLoad?: boolean; autoAddSessionOnSso?: boolean }) {
  const loaded: string[] = [];
  const current = cookies.slice();
  const win: SsoWindowLike = {
    isDestroyed: () => false,
    loadURL: async (url: string) => {
      loaded.push(url);
      if (opts?.failLoad) throw new Error('net::ERR_TIMED_OUT');
      if (opts?.autoAddSessionOnSso !== false && url === MIMO_SSO_ENTRY) {
        current.push({ domain: '.mimo.mi.com', name: 'mimo-mi-st_serviceToken', session: true });
      }
    },
    webContents: {
      isLoading: () => false,
      session: {
        cookies: {
          get: async (filter: { name?: string }) => current.filter((c) => !filter.name || c.name === filter.name),
        },
      },
    },
  };
  return { win, loaded, current };
}

const PASS_TOKEN: Cookie = { domain: '.account.xiaomi.com', name: 'passToken', session: false };
const SESSION_COOKIE: Cookie = { domain: '.mimo.mi.com', name: 'mimo-mi-st_serviceToken', session: true };

describe('小米 MiMO SSO 静默续期（2026-12-30）', () => {
  it('只作用于 mimo，不碰其他站点', async () => {
    expect(isMimoSsoSite('mimo')).toBe(true);
    expect(isMimoSsoSite('deepseek')).toBe(false);
    const { win, loaded } = makeWin([PASS_TOKEN]);
    const logs: unknown[] = [];
    const r = await renewMimoSsoIfNeeded('deepseek', win, (...a) => logs.push(a));
    expect(r).toEqual({ attempted: false, renewed: false, reason: 'not_applicable' });
    expect(loaded).toEqual([]);
    expect(logs).toEqual([]);
  });

  it('已有会话 Cookie 时不重复走 SSO', async () => {
    const { win, loaded } = makeWin([PASS_TOKEN, SESSION_COOKIE]);
    const r = await renewMimoSsoIfNeeded('mimo', win, () => {});
    expect(r).toEqual({ attempted: false, renewed: false, reason: 'already_logged_in' });
    expect(loaded).toEqual([]);
  });

  it('无持久 passToken 时 fail-closed，不硬跳登录页', async () => {
    const { win, loaded } = makeWin([]);
    const r = await renewMimoSsoIfNeeded('mimo', win, () => {});
    expect(r).toEqual({ attempted: false, renewed: false, reason: 'no_pass_token' });
    expect(loaded).toEqual([]);
  });

  it('有 passToken 且缺会话 Cookie → 静默走 genLoginUrl 换回会话 Cookie', async () => {
    const { win, loaded } = makeWin([PASS_TOKEN]);
    const logs: Array<{ event: string; data?: Record<string, unknown>; level?: string }> = [];
    const r = await renewMimoSsoIfNeeded('mimo', win, (event, data, level) => logs.push({ event, data, level }));
    expect(r).toEqual({ attempted: true, renewed: true });
    expect(loaded).toEqual([MIMO_SSO_ENTRY]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toEqual({ event: 'webchat-auto:mimo-sso-renew', data: { ok: true, hadPassToken: true }, level: undefined });
    // 令牌明文绝不进日志
    expect(JSON.stringify(logs)).not.toContain('passToken=');
  });

  it('SSO 入口未直接落地会话 Cookie → 补载 Studio 页再核', async () => {
    const { win, loaded, current } = makeWin([PASS_TOKEN], { autoAddSessionOnSso: false });
    const original = win.loadURL;
    win.loadURL = async (url: string) => {
      await original(url);
      if (url === MIMO_STUDIO_URL) current.push(SESSION_COOKIE);
    };
    const r = await renewMimoSsoIfNeeded('mimo', win, () => {});
    expect(r).toEqual({ attempted: true, renewed: true });
    expect(loaded).toEqual([MIMO_SSO_ENTRY, MIMO_STUDIO_URL]);
  });

  it('SSO 失败或超时 → fail-open 交回 need_relogin，不抛异常', async () => {
    const { win } = makeWin([PASS_TOKEN], { failLoad: true });
    const logs: Array<{ event: string; level?: string }> = [];
    const r = await renewMimoSsoIfNeeded('mimo', win, (event, _data, level) => logs.push({ event, level }));
    expect(r).toEqual({ attempted: true, renewed: false, reason: 'sso_failed' });
    expect(logs[0]?.event).toBe('webchat-auto:mimo-sso-renew');
    expect(logs[0]?.level).toBe('warn');
  });
});
