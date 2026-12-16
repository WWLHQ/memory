// 登录凭据库 IPC 编排（op 白名单）：渲染层只传 op + 参数，明文密码仅在 save 时进入主进程内存，
// 立即加密落盘；免密切换由主进程解密密码后直接 POST 本机 /api/login，密码/令牌绝不回渲染层。
// 权限：本凭据库只对「已登录会话」开放写与切换（requireSession），list/restore 需会话或本机启动态。
import type { TokenCipher } from '../core/memagent/knowledge/notionAuth.ts';
import type { TenantContext } from '../types/home.ts';
import {
  saveQuickAccount, listQuickAccounts, removeQuickAccount,
  setAutoLogin, clearAutoLogin, clearLoginVault,
  openQuickAccountPassword, openAutoLogin,
  type QuickAccountView,
} from './loginVault.ts';

export type LoginVaultOp =
  | 'list' | 'save' | 'remove' | 'clear'
  | 'autoSave' | 'autoClear' | 'restore' | 'switch' | 'localLogin';

export interface LoginVaultDeps {
  dataRoot: string;
  cipher: TokenCipher;
  now: () => number;
  /** 免密切换：主进程用解密密码请求本机登录，返回真实后端回执（不回密码） */
  performLogin: (account: string, password: string, form: string) => Promise<LoginAttempt>;
  /** 会话闸门：未登录拒绝（code/error 与全局 requireSession 同口径） */
  requireSession: (sessionId: unknown) => { ok: true; ctx: TenantContext } | { ok: false; code?: string; error: string };
}

export type LoginAttempt =
  | { ok: true; context: TenantContext; sessionId?: string }
  | { ok: false; reason: string; remaining?: number; lockedUntil?: number };

export type VaultReply =
  | ({ ok: true } & Record<string, unknown>)
  | { ok: false; code: string; error: string; reason?: string };

const OPS: readonly LoginVaultOp[] = ['list', 'save', 'remove', 'clear', 'autoSave', 'autoClear', 'restore', 'switch', 'localLogin'];

function isOp(op: unknown): op is LoginVaultOp {
  return typeof op === 'string' && (OPS as readonly string[]).includes(op);
}

function obj(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** 本机凭据登录共用编排：主进程解密密码 → 请求真实 /api/login → 回执不含密码。 */
async function loginWithSavedCredential(
  p: Record<string, unknown>,
  deps: LoginVaultDeps,
): Promise<VaultReply> {
  const account = str(p.account);
  if (!account) return { ok: false, code: 'E_BAD_ARGS', error: '目标账号为空' };
  const secret = openQuickAccountPassword({ dataRoot: deps.dataRoot, account, cipher: deps.cipher });
  if (!secret.ok) {
    return {
      ok: false,
      code: secret.reason === 'missing' ? 'E_NO_CREDENTIAL' : 'E_UNDECRYPTABLE',
      error: secret.reason === 'missing' ? '该账号未保存快速登录凭据，请删除后重新添加' : '凭据解密失败（密钥环变更），请删除后重新添加',
      reason: secret.reason,
    };
  }
  const attempt = await deps.performLogin(account, secret.password, str(p.form) || 'desktop');
  if (!attempt.ok) {
    return {
      ok: false,
      code: 'E_LOGIN_FAILED',
      error: '快速登录失败，请删除该账号后重新用密码登录',
      reason: attempt.reason,
      ...(typeof attempt.remaining === 'number' ? { remaining: attempt.remaining } : {}),
    };
  }
  const sid = attempt.sessionId || '';
  if (p.keepAutoLogin === true && sid) {
    setAutoLogin({ dataRoot: deps.dataRoot, account, sessionId: sid, cipher: deps.cipher, now: deps.now() });
  }
  return { ok: true, context: attempt.context, sessionId: sid };
}

/** 单一入口：所有 op 经此分派；未知 op 拒绝，任何异常不外泄密码/令牌 */
export async function loginVaultInvoke(
  op: unknown,
  payload: unknown,
  sessionId: unknown,
  deps: LoginVaultDeps,
): Promise<VaultReply> {
  if (!isOp(op)) return { ok: false, code: 'E_BAD_OP', error: '不支持的凭据库操作' };

  // list / restore / localLogin 是「本机登录与启动恢复」路径：允许无会话。
  // - localLogin 只从本机已加密保存的凭据里取密码，主进程持密请求 /api/login，密码不出主进程；
  //   目标账号必须已存在于凭据库，未保存的账号一律拒绝（无凭据可用）；
  // - 其余写操作与「已登录态切号 switch」必须已登录，防未登录页面驱动本机凭据。
  if (op !== 'list' && op !== 'restore' && op !== 'localLogin') {
    const gate = deps.requireSession(sessionId);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
  }

  const p = obj(payload);
  try {
    switch (op) {
      case 'list': {
        const accounts: QuickAccountView[] = listQuickAccounts(deps.dataRoot);
        return { ok: true, accounts };
      }
      case 'save': {
        const account = str(p.account);
        const password = typeof p.password === 'string' ? p.password : '';
        const label = str(p.label);
        if (!account || !password) return { ok: false, code: 'E_BAD_ARGS', error: '账号或密码为空' };
        saveQuickAccount({ dataRoot: deps.dataRoot, account, label, password, cipher: deps.cipher, now: deps.now() });
        if (p.autoLogin === true && typeof p.sessionId === 'string' && p.sessionId) {
          setAutoLogin({ dataRoot: deps.dataRoot, account, sessionId: p.sessionId, cipher: deps.cipher, now: deps.now() });
        }
        return { ok: true };
      }
      case 'remove': {
        removeQuickAccount(deps.dataRoot, str(p.account));
        return { ok: true };
      }
      case 'clear': {
        clearLoginVault(deps.dataRoot);
        return { ok: true };
      }
      case 'autoSave': {
        const account = str(p.account);
        const sid = str(p.sessionId);
        if (!account || !sid) return { ok: false, code: 'E_BAD_ARGS', error: '自动登录缺少账号或会话' };
        setAutoLogin({ dataRoot: deps.dataRoot, account, sessionId: sid, cipher: deps.cipher, now: deps.now() });
        return { ok: true };
      }
      case 'autoClear': {
        clearAutoLogin(deps.dataRoot);
        return { ok: true };
      }
      case 'restore': {
        const r = openAutoLogin({ dataRoot: deps.dataRoot, cipher: deps.cipher });
        if (!r.ok) return { ok: true, account: null, sessionId: null, reason: r.reason };
        return { ok: true, account: r.account, sessionId: r.sessionId };
      }
      case 'switch':
      case 'localLogin': {
        // switch=已登录态切号（前面 requireSession 已过）；localLogin=未登录态用本机已存凭据登录。
        // 两者共用同一持密编排：密码解密只在主进程，渲染层只收 context + sessionId。
        return loginWithSavedCredential(p, deps);
      }
    }
  } catch (e) {
    return { ok: false, code: 'E_INTERNAL', error: `凭据库操作失败：${String((e as Error)?.message ?? e)}` };
  }
}
