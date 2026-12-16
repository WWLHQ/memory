// 快速登录凭据库的渲染层 client：壳层标题栏在顶层窗口，有 preload，直接 window.api.loginVault.invoke。
// 不经过 hostBridge（iframe 场景才需要）；密码/令牌从不出主进程，这里只发 op + 参数、收账号视图/登录回执。
import type { TenantContext } from '../../types/home.ts';

export interface QuickAccount {
  account: string;
  label: string;
  savedAt: number;
  isAutoLogin: boolean;
}

export type VaultResult<T = unknown> =
  | ({ ok: true } & T)
  | { ok: false; code?: string; error: string; reason?: string; remaining?: number };

interface VaultBridge {
  invoke: (op: string, payload?: unknown, sessionId?: string | null) => Promise<{
    ok: boolean; data?: unknown; error?: string; code?: string; reason?: string; remaining?: number;
  }>;
}

function bridge(): VaultBridge | null {
  if (typeof window === 'undefined' || window.__ELECTRON__ !== true) return null;
  const api = (window as unknown as { api?: { loginVault?: VaultBridge } }).api;
  return api?.loginVault ?? null;
}

async function call<T>(op: string, payload: unknown): Promise<VaultResult<T>> {
  const b = bridge();
  if (!b) return { ok: false, code: 'HOST_UNAVAILABLE', error: '未连接桌面宿主，快速登录不可用' };
  try {
    const r = await b.invoke(op, payload) as Record<string, unknown>;
    if (r.ok === true) return { ok: true, ...(r as unknown as T) };
    return {
      ok: false,
      code: typeof r.code === 'string' ? r.code : undefined,
      error: typeof r.error === 'string' ? r.error : '操作失败',
      reason: typeof r.reason === 'string' ? r.reason : undefined,
      remaining: typeof r.remaining === 'number' ? r.remaining : undefined,
    };
  } catch (e) {
    return { ok: false, code: 'HOST_ERROR', error: `凭据库调用失败：${String((e as Error)?.message ?? e)}` };
  }
}

export const accountMenuApi = {
  /** 本机快速账号列表（需会话由主进程判定；无会话返回拒绝） */
  list: () => call<{ accounts: QuickAccount[] }>('list', {}),
  /** 登录成功时保存凭据；autoLogin=true 时用 sessionId 同时写自动登录令牌 */
  save: (p: { account: string; label: string; password: string; autoLogin: boolean; sessionId?: string }) =>
    call('save', p),
  remove: (account: string) => call('remove', { account }),
  clear: () => call('clear', {}),
  autoSave: (p: { account: string; sessionId: string }) => call('autoSave', p),
  autoClear: () => call('autoClear', {}),
  /** 启动恢复：取自动登录令牌（仍须渲染层向 /api/me 复核） */
  restore: () => call<{ account: string | null; sessionId: string | null }>('restore', {}),
  /** 免密切换：主进程持密请求 /api/login；成功回真实 context + sessionId */
  switchAccount: (p: { account: string; form: string; keepAutoLogin: boolean }) =>
    call<{ context: TenantContext; sessionId: string }>('switch', p),
  /** 未登录态免密登录：仅本机已加密保存凭据的账号可用，密码不出主进程 */
  localLogin: (p: { account: string; form: string; keepAutoLogin: boolean }) =>
    call<{ context: TenantContext; sessionId: string }>('localLogin', p),
};

/** 端形态识别（与 ShellLoginDialog 同口径） */
export function detectForm(): string {
  if (typeof navigator === 'undefined' || !navigator.userAgent) return 'cli';
  const ua = navigator.userAgent;
  if (/Mobi|Android|iPhone|iPad|iPod/i.test(ua)) return 'mobile';
  if (/Mac/i.test(ua)) return 'mac';
  if (/Linux/i.test(ua)) return 'linux';
  return 'desktop';
}
