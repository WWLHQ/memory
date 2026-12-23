// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateUnownedSessionHealGate, resolveHomeAccountsFile } from '../unownedSessionGate.ts';

const roots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'memagent-unowned-gate-'));
  roots.push(root);
  return root;
}

function account(name: string) {
  return {
    account: name,
    passwordHash: `hash-${name}`,
    enterprise_id: 'e1',
    team_id: 't1',
  };
}

function writeAccounts(root: string, data: unknown): void {
  const file = resolveHomeAccountsFile(root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data), 'utf8');
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('R-08：无主会话自愈门禁', () => {
  it('账号文件不存在按 0 账号处理，单用户数据库允许自愈', () => {
    const root = makeRoot();
    expect(evaluateUnownedSessionHealGate(root, 0)).toEqual({
      allow: true,
      reason: 'single_user',
      account_count: 0,
      distinct_owners: 0,
    });
  });

  it('单账号且库内 0/1 个 owner 时允许自愈', () => {
    const root = makeRoot();
    writeAccounts(root, [account('only-user')]);
    expect(evaluateUnownedSessionHealGate(root, 0)).toMatchObject({
      allow: true, reason: 'single_user', account_count: 1, distinct_owners: 0,
    });
    expect(evaluateUnownedSessionHealGate(root, 1)).toMatchObject({
      allow: true, reason: 'single_user', account_count: 1, distinct_owners: 1,
    });
  });

  it('两个账号但库内 owner 全为 NULL 时禁止自动归属', () => {
    const root = makeRoot();
    writeAccounts(root, [account('alice'), account('bob')]);
    expect(evaluateUnownedSessionHealGate(root, 0)).toEqual({
      allow: false,
      reason: 'multi_account',
      account_count: 2,
      distinct_owners: 0,
    });
  });

  it('库内已有两个不同 owner 时禁止自愈', () => {
    const root = makeRoot();
    expect(evaluateUnownedSessionHealGate(root, 2)).toEqual({
      allow: false,
      reason: 'multi_user',
      account_count: 0,
      distinct_owners: 2,
    });
  });

  it('账号文件损坏、非数组或条目结构非法时 fail-closed', () => {
    const root = makeRoot();
    const invalid: unknown[] = [
      '{bad-json',
      { accounts: [] },
      [{ account: 'alice' }],
      [{ ...account('alice'), passwordHash: '  ' }],
      [{ ...account('alice'), enterprise_id: 1 }],
      [{ ...account('alice'), team_id: null }],
      [null],
    ];
    for (const raw of invalid) {
      writeAccounts(root, raw);
      expect(evaluateUnownedSessionHealGate(root, 0)).toEqual({
        allow: false,
        reason: 'accounts_unreadable',
        account_count: null,
        distinct_owners: 0,
      });
    }
  });
});
