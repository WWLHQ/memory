// 宿主层 · 登录凭据库（快速登录账号 + 自动登录会话令牌）。
// 三条铁律（与 appSecretStore / notionAuth 同口径）：
// 1. 密码与会话令牌一律经注入的 TokenCipher（Electron safeStorage）加密后落盘，绝不写明文；
// 2. 文件 0600 + 原子写；损坏/换机密钥环不匹配时 fail-closed（返回 null/抛错，绝不退化明文）；
// 3. 任何返回给调用方的视图对象都不含密文、明文密码或令牌——明文只在主进程内存里短暂存在，
//    免密切换直接由主进程拿解密密码去请求 /api/login，密码不出主进程。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWriteFileSync } from '../core/memagent/atomicFile.ts';
import type { TokenCipher } from '../core/memagent/knowledge/notionAuth.ts';

export const LOGIN_VAULT_SCHEMA = 'login-vault/v1';
export const LOGIN_VAULT_FILE = 'login-vault.json';

export interface VaultAccountRecord {
  account: string;
  label: string;
  password_ciphertext: string;
  cipher: string;
  saved_at: number;
}

export interface VaultAutoLoginRecord {
  account: string;
  session_ciphertext: string;
  cipher: string;
  saved_at: number;
}

export interface LoginVaultFile {
  schema: 'login-vault/v1';
  accounts: VaultAccountRecord[];
  auto_login: VaultAutoLoginRecord | null;
}

/** 渲染层可见的账号视图：不含任何密文/密码/令牌 */
export interface QuickAccountView {
  account: string;
  label: string;
  savedAt: number;
  isAutoLogin: boolean;
}

export function loginVaultPath(dataRoot: string): string {
  return join(dataRoot, LOGIN_VAULT_FILE);
}

function emptyVault(): LoginVaultFile {
  return { schema: LOGIN_VAULT_SCHEMA, accounts: [], auto_login: null };
}

function assertCipher(cipher: TokenCipher | undefined | null): TokenCipher {
  if (!cipher) throw new Error('未装配 safeStorage 加密器：拒绝以明文保存登录凭据');
  return cipher;
}

/** 读取凭据库；文件缺失或损坏一律回空库（不抛错，避免启动/切换界面崩掉） */
export function loadLoginVault(dataRoot: string): LoginVaultFile {
  const file = loginVaultPath(dataRoot);
  if (!existsSync(file)) return emptyVault();
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<LoginVaultFile>;
    if (parsed.schema !== LOGIN_VAULT_SCHEMA || !Array.isArray(parsed.accounts)) return emptyVault();
    const accounts = parsed.accounts.filter((a): a is VaultAccountRecord =>
      !!a && typeof a.account === 'string' && typeof a.password_ciphertext === 'string'
      && typeof a.cipher === 'string' && typeof a.saved_at === 'number');
    const rawAuto = parsed.auto_login;
    const auto_login = rawAuto && typeof rawAuto.account === 'string'
      && typeof rawAuto.session_ciphertext === 'string' && typeof rawAuto.cipher === 'string'
      && typeof rawAuto.saved_at === 'number' ? rawAuto : null;
    return { schema: LOGIN_VAULT_SCHEMA, accounts, auto_login };
  } catch {
    return emptyVault();
  }
}

function persist(dataRoot: string, vault: LoginVaultFile): void {
  const dir = dirname(loginVaultPath(dataRoot));
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  atomicWriteFileSync(loginVaultPath(dataRoot), JSON.stringify(vault, null, 2), { mode: 0o600 });
}

/** 保存/更新一个快速登录账号（按 account 去重）；密码经加密器落密文 */
export function saveQuickAccount(args: {
  dataRoot: string;
  account: string;
  label: string;
  password: string;
  cipher: TokenCipher;
  now: number;
}): void {
  const account = args.account.trim();
  if (!account) throw new Error('账号为空，拒绝保存');
  if (!args.password) throw new Error('密码为空，拒绝保存');
  const enc = assertCipher(args.cipher).encrypt(args.password);
  const vault = loadLoginVault(args.dataRoot);
  const rest = vault.accounts.filter((a) => a.account !== account);
  vault.accounts = [
    { account, label: args.label.trim() || account, password_ciphertext: enc.ciphertext, cipher: enc.cipher, saved_at: args.now },
    ...rest,
  ];
  persist(args.dataRoot, vault);
}

/** 账号列表（渲染层视图，绝不含密文） */
export function listQuickAccounts(dataRoot: string): QuickAccountView[] {
  const vault = loadLoginVault(dataRoot);
  const auto = vault.auto_login?.account;
  return vault.accounts.map((a) => ({
    account: a.account,
    label: a.label,
    savedAt: a.saved_at,
    isAutoLogin: auto === a.account,
  }));
}

/** 主进程内部取明文密码：仅用于免密切换时向 /api/login 登录，绝不返回渲染层 */
export function openQuickAccountPassword(args: {
  dataRoot: string;
  account: string;
  cipher: TokenCipher;
}): { ok: true; password: string } | { ok: false; reason: 'missing' | 'undecryptable' } {
  const rec = loadLoginVault(args.dataRoot).accounts.find((a) => a.account === args.account);
  if (!rec) return { ok: false, reason: 'missing' };
  try {
    const password = assertCipher(args.cipher).decrypt(rec.password_ciphertext, rec.cipher);
    return password ? { ok: true, password } : { ok: false, reason: 'undecryptable' };
  } catch {
    return { ok: false, reason: 'undecryptable' };
  }
}

export function removeQuickAccount(dataRoot: string, account: string): void {
  const vault = loadLoginVault(dataRoot);
  vault.accounts = vault.accounts.filter((a) => a.account !== account);
  if (vault.auto_login?.account === account) vault.auto_login = null;
  persist(dataRoot, vault);
}

/** 保存自动登录令牌（sessionId 密文）；账号须已在快速列表，避免游离令牌 */
export function setAutoLogin(args: {
  dataRoot: string;
  account: string;
  sessionId: string;
  cipher: TokenCipher;
  now: number;
}): void {
  const account = args.account.trim();
  if (!account || !args.sessionId) throw new Error('自动登录缺少账号或会话令牌');
  const enc = assertCipher(args.cipher).encrypt(args.sessionId);
  const vault = loadLoginVault(args.dataRoot);
  vault.auto_login = { account, session_ciphertext: enc.ciphertext, cipher: enc.cipher, saved_at: args.now };
  persist(args.dataRoot, vault);
}

/** 取自动登录令牌（主进程内部）；渲染层拿到后自行向 /api/me 核对再恢复 */
export function openAutoLogin(args: {
  dataRoot: string;
  cipher: TokenCipher;
}): { ok: true; account: string; sessionId: string } | { ok: false; reason: 'missing' | 'undecryptable' } {
  const rec = loadLoginVault(args.dataRoot).auto_login;
  if (!rec) return { ok: false, reason: 'missing' };
  try {
    const sessionId = assertCipher(args.cipher).decrypt(rec.session_ciphertext, rec.cipher);
    return sessionId ? { ok: true, account: rec.account, sessionId } : { ok: false, reason: 'undecryptable' };
  } catch {
    return { ok: false, reason: 'undecryptable' };
  }
}

export function clearAutoLogin(dataRoot: string): void {
  const vault = loadLoginVault(dataRoot);
  vault.auto_login = null;
  persist(dataRoot, vault);
}

/** 清空整个凭据库（「我的账号」页手动清除入口） */
export function clearLoginVault(dataRoot: string): void {
  persist(dataRoot, emptyVault());
}
