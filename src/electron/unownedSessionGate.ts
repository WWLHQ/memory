import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { classifiedPath } from '../shared/dataLayout.ts';

export const HOME_ACCOUNTS_FILE = 'home-accounts.json';

export type UnownedSessionGateReason =
  | 'single_user'
  | 'multi_user'
  | 'multi_account'
  | 'accounts_unreadable';

export interface UnownedSessionGate {
  allow: boolean;
  reason: UnownedSessionGateReason;
  account_count: number | null;
  distinct_owners: number;
}

/** home/server.ts 以 home-audit.json 所在目录为账号文件目录，门禁必须读取同一真源。 */
export function resolveHomeAccountsFile(userDataRoot: string): string {
  return join(dirname(classifiedPath(userDataRoot, 'home-audit.json')), HOME_ACCOUNTS_FILE);
}

function readAccountsResult(file: string): { count: number } | { unreadable: true } {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { count: 0 };
    return { unreadable: true };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { unreadable: true };
  }
  if (!Array.isArray(parsed)) return { unreadable: true };
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { unreadable: true };
    const account = item as Record<string, unknown>;
    if (typeof account.account !== 'string' || !account.account.trim()) return { unreadable: true };
    if (typeof account.passwordHash !== 'string' || !account.passwordHash.trim()) return { unreadable: true };
    if (typeof account.enterprise_id !== 'string' || typeof account.team_id !== 'string') {
      return { unreadable: true };
    }
  }
  return { count: parsed.length };
}

/**
 * R-08：无主 private 会话只在可证明的单账号环境自动归属。
 * 账号文件存在但读不了/结构非法时 fail-closed；账号 ≥2 即使库内尚无 owner 也不得归给当前账号。
 */
export function evaluateUnownedSessionHealGate(
  userDataRoot: string,
  distinctOwners: number,
): UnownedSessionGate {
  const owners = Number.isFinite(distinctOwners) ? Math.max(0, Math.trunc(distinctOwners)) : 0;
  const accounts = readAccountsResult(resolveHomeAccountsFile(userDataRoot));
  if ('unreadable' in accounts) {
    return { allow: false, reason: 'accounts_unreadable', account_count: null, distinct_owners: owners };
  }
  if (owners > 1) {
    return { allow: false, reason: 'multi_user', account_count: accounts.count, distinct_owners: owners };
  }
  if (accounts.count >= 2) {
    return { allow: false, reason: 'multi_account', account_count: accounts.count, distinct_owners: owners };
  }
  return { allow: true, reason: 'single_user', account_count: accounts.count, distinct_owners: owners };
}
