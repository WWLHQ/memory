// 登录凭据库单测：密文落盘（文件无明文）/ 去重 / 移除联动自动登录 / 解密失败降级 / 清空。
import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TokenCipher } from '../../core/memagent/knowledge/notionAuth.ts';
import {
  loginVaultPath, saveQuickAccount, listQuickAccounts, openQuickAccountPassword,
  removeQuickAccount, setAutoLogin, openAutoLogin, clearAutoLogin, clearLoginVault,
} from '../loginVault.ts';

// 可逆但非明文的假加密（异或+base64），只验证「文件里没有明文」与「可解回」，不冒充 safeStorage
const fake: TokenCipher = {
  encrypt(p) {
    const x = Buffer.from(Array.from(Buffer.from(p, 'utf8'), (b) => b ^ 0x5a)).toString('base64');
    return { ciphertext: x, cipher: 'test-xor/v1' };
  },
  decrypt(c, _cipher) {
    return Buffer.from(Array.from(Buffer.from(c, 'base64'), (b) => b ^ 0x5a)).toString('utf8');
  },
};

describe('loginVault 本机加密凭据库', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'login-vault-'));
  });

  it('保存后文件不含明文密码；列表只回视图字段不回密文', () => {
    saveQuickAccount({ dataRoot: root, account: '138', label: '工作站', password: 'P@ssw0rd-SECRET', cipher: fake, now: 1 });
    const file = readFileSync(loginVaultPath(root), 'utf8');
    expect(file).not.toContain('P@ssw0rd-SECRET');
    const list = listQuickAccounts(root);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({ account: '138', label: '工作站', savedAt: 1, isAutoLogin: false });
    expect(JSON.stringify(list)).not.toContain('password_ciphertext');
    expect(JSON.stringify(list)).not.toContain('ciphertext');
  });

  it('同账号重复保存覆盖而非追加；解密可拿回明文（仅主进程内部）', () => {
    saveQuickAccount({ dataRoot: root, account: '138', label: 'A', password: 'old', cipher: fake, now: 1 });
    saveQuickAccount({ dataRoot: root, account: '138', label: 'B', password: 'new', cipher: fake, now: 2 });
    expect(listQuickAccounts(root)).toHaveLength(1);
    expect(listQuickAccounts(root)[0].label).toBe('B');
    expect(openQuickAccountPassword({ dataRoot: root, account: '138', cipher: fake })).toEqual({ ok: true, password: 'new' });
  });

  it('移除账号时联动清掉该账号的自动登录令牌', () => {
    saveQuickAccount({ dataRoot: root, account: '138', label: 'A', password: 'pw', cipher: fake, now: 1 });
    setAutoLogin({ dataRoot: root, account: '138', sessionId: 'sid-1', cipher: fake, now: 2 });
    expect(openAutoLogin({ dataRoot: root, cipher: fake })).toEqual({ ok: true, account: '138', sessionId: 'sid-1' });
    removeQuickAccount(root, '138');
    expect(listQuickAccounts(root)).toHaveLength(0);
    expect(openAutoLogin({ dataRoot: root, cipher: fake })).toEqual({ ok: false, reason: 'missing' });
  });

  it('密钥环变更导致解密失败 → undecryptable 降级，不崩、不回明文', () => {
    saveQuickAccount({ dataRoot: root, account: '138', label: 'A', password: 'pw', cipher: fake, now: 1 });
    const broken: TokenCipher = { encrypt: fake.encrypt, decrypt: () => { throw new Error('keyring mismatch'); } };
    expect(openQuickAccountPassword({ dataRoot: root, account: '138', cipher: broken })).toEqual({ ok: false, reason: 'undecryptable' });
    setAutoLogin({ dataRoot: root, account: '138', sessionId: 'sid', cipher: fake, now: 2 });
    expect(openAutoLogin({ dataRoot: root, cipher: broken })).toEqual({ ok: false, reason: 'undecryptable' });
  });

  it('未装配加密器时 fail-closed：拒绝保存，绝不落明文', () => {
    expect(() => saveQuickAccount({ dataRoot: root, account: '138', label: 'A', password: 'pw', cipher: null as unknown as TokenCipher, now: 1 })).toThrow(/拒绝以明文/);
    expect(existsSync(loginVaultPath(root))).toBe(false);
  });

  it('清空凭据库后一切回空', () => {
    saveQuickAccount({ dataRoot: root, account: '138', label: 'A', password: 'pw', cipher: fake, now: 1 });
    setAutoLogin({ dataRoot: root, account: '138', sessionId: 'sid', cipher: fake, now: 2 });
    clearLoginVault(root);
    expect(listQuickAccounts(root)).toEqual([]);
    expect(openAutoLogin({ dataRoot: root, cipher: fake })).toEqual({ ok: false, reason: 'missing' });
  });

  it('clearAutoLogin 只清令牌不动账号列表', () => {
    saveQuickAccount({ dataRoot: root, account: '138', label: 'A', password: 'pw', cipher: fake, now: 1 });
    setAutoLogin({ dataRoot: root, account: '138', sessionId: 'sid', cipher: fake, now: 2 });
    clearAutoLogin(root);
    expect(listQuickAccounts(root)).toHaveLength(1);
    expect(listQuickAccounts(root)[0].isAutoLogin).toBe(false);
  });
});
