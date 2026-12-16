// 登录凭据库 IPC 编排单测：op 白名单 / 会话闸门 / 免密切换主进程持密 / 失败降级。
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TokenCipher } from '../../core/memagent/knowledge/notionAuth.ts';
import type { TenantContext } from '../../types/home.ts';
import { saveQuickAccount } from '../loginVault.ts';
import { loginVaultInvoke, type LoginVaultDeps, type LoginAttempt } from '../loginVaultIpc.ts';

const cipher: TokenCipher = {
  encrypt: (p) => ({ ciphertext: Buffer.from(p, 'utf8').toString('base64'), cipher: 'test/v1' }),
  decrypt: (c, _cipher) => Buffer.from(c, 'base64').toString('utf8'),
};

const ctx: TenantContext = {
  user_id: '138', team_id: 't1', enterprise_id: 'e1', role: 'member',
  session_id: 'sid-new',
} as TenantContext;

describe('loginVaultInvoke IPC 编排', () => {
  let root: string;
  let seenPassword: string | undefined;
  let attemptResult: LoginAttempt;
  let deps: LoginVaultDeps;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lv-ipc-'));
    seenPassword = undefined;
    attemptResult = { ok: true, context: ctx, sessionId: 'sid-new' };
    deps = {
      dataRoot: root,
      cipher,
      now: () => 1000,
      requireSession: (sid) => sid === 'valid-sid'
        ? { ok: true, ctx }
        : { ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作' },
      performLogin: vi.fn(async (_a, password) => {
        seenPassword = password;
        return attemptResult;
      }),
    };
  });

  it('未知 op 直接拒绝', async () => {
    const r = await loginVaultInvoke('dropDatabase', {}, 'valid-sid', deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_BAD_OP');
  });

  it('save/remove/clear/switch 必须已登录；list/restore 允许无会话', async () => {
    for (const op of ['save', 'remove', 'clear', 'autoSave', 'autoClear', 'switch']) {
      const r = await loginVaultInvoke(op, {}, null, deps);
      expect(r.ok, op).toBe(false);
      if (!r.ok) expect(r.code).toBe('E_AUTH_SESSION');
    }
    expect((await loginVaultInvoke('list', {}, null, deps)).ok).toBe(true);
    expect((await loginVaultInvoke('restore', {}, null, deps)).ok).toBe(true);
  });

  it('save 落密文；list 只回视图不含密码；switch 主进程持密登录、回执不含密码', async () => {
    const saved = await loginVaultInvoke('save', { account: '138', label: '工作站', password: 'Sec<PASSWORD>', autoLogin: true, sessionId: 'sid-old' }, 'valid-sid', deps);
    expect(saved.ok).toBe(true);
    const list = await loginVaultInvoke('list', {}, 'valid-sid', deps) as unknown as { ok: boolean; accounts: unknown[] };
    expect(JSON.stringify(list)).not.toContain('Sec<PASSWORD>');
    expect(list).toMatchObject({ ok: true, accounts: [{ account: '138', label: '工作站', isAutoLogin: true }] });

    const sw = await loginVaultInvoke('switch', { account: '138', form: 'desktop', keepAutoLogin: true }, 'valid-sid', deps);
    expect(seenPassword).toBe('Sec<PASSWORD>');
    expect(sw).toMatchObject({ ok: true, sessionId: 'sid-new', context: ctx });
    expect(JSON.stringify(sw)).not.toContain('Sec<PASSWORD>');

    const restored = await loginVaultInvoke('restore', {}, null, deps);
    expect(restored).toMatchObject({ ok: true, account: '138', sessionId: 'sid-new' });
  });

  it('save 不带 autoLogin 时不写令牌；restore 回 missing', async () => {
    await loginVaultInvoke('save', { account: '138', label: 'A', password: 'pw' }, 'valid-sid', deps);
    const r = await loginVaultInvoke('restore', {}, null, deps);
    expect(r).toMatchObject({ ok: true, account: null, sessionId: null, reason: 'missing' });
  });

  it('localLogin 无会话可用，但只对已保存凭据的账号生效；密码不出主进程', async () => {
    saveQuickAccount({ dataRoot: root, account: '138', label: '工作站', password: 'S3cret-pass', cipher, now: 1000 });
    const r = await loginVaultInvoke('localLogin', { account: '138', form: 'desktop' }, null, deps);
    expect(r.ok).toBe(true);
    expect(seenPassword).toBe('S3cret-pass');
    expect(JSON.stringify(r)).not.toContain('S3cret-pass');
    expect(r).toMatchObject({ context: { user_id: '138' }, sessionId: 'sid-new' });
  });

  it('localLogin 未保存的账号拒绝，不调用后端登录', async () => {
    const r = await loginVaultInvoke('localLogin', { account: 'never-saved', form: 'desktop' }, null, deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_NO_CREDENTIAL');
    expect(seenPassword).toBeUndefined();
    expect(deps.performLogin).not.toHaveBeenCalled();
  });

  it('凭据不存在时 switch 拒绝且不调用登录', async () => {
    const r = await loginVaultInvoke('switch', { account: 'ghost' }, 'valid-sid', deps);
    expect(r).toMatchObject({ ok: false, code: 'E_NO_CREDENTIAL' });
    expect(vi.mocked(deps.performLogin)).not.toHaveBeenCalled();
  });

  it('后端拒绝切换 → E_LOGIN_FAILED 带真实 reason，不回密码', async () => {
    saveQuickAccount({ dataRoot: root, account: '138', label: 'A', password: 'wrong', cipher, now: 1 });
    attemptResult = { ok: false, reason: 'wrong', remaining: 2 };
    const r = await loginVaultInvoke('switch', { account: '138' }, 'valid-sid', deps);
    expect(r).toMatchObject({ ok: false, code: 'E_LOGIN_FAILED', reason: 'wrong', remaining: 2 });
    expect(JSON.stringify(r)).not.toContain('wrong-pw');
  });

  it('autoClear 只清令牌不清账号；clear 全清', async () => {
    await loginVaultInvoke('save', { account: '138', label: 'A', password: 'pw', autoLogin: true, sessionId: 'sid' }, 'valid-sid', deps);
    expect((await loginVaultInvoke('autoClear', {}, 'valid-sid', deps)).ok).toBe(true);
    let list = await loginVaultInvoke('list', {}, 'valid-sid', deps) as unknown as { accounts: unknown[] };
    expect(list.accounts).toHaveLength(1);
    expect((list.accounts[0] as { isAutoLogin: boolean }).isAutoLogin).toBe(false);
    await loginVaultInvoke('clear', {}, 'valid-sid', deps);
    list = await loginVaultInvoke('list', {}, 'valid-sid', deps) as unknown as { accounts: unknown[] };
    expect(list.accounts).toHaveLength(0);
  });
});
