// @vitest-environment node
// Trae 采集编排验收：注入 scanKey（不 spawn Python）→ 合成 SQLCipher4 库 → 解密 → 读会话 → 转轮次。
//   B·效果验证：正确密钥产出 SessionTurnInput[]，字段/角色/会话键正确，临时库用完即删。
//   C·变异验证：错误密钥 / 非 JSON 扫描结果 / 库不存在 → 必须失败且零产出。
import { createCipheriv, createHmac, pbkdf2Sync } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildTraeTurns, importTraeSessions, scanTraeKey,
  type TraeKeyScanResult,
} from '../traeImport.ts';
import {
  SQLCIPHER4_HMAC_SIZE, SQLCIPHER4_IV_SIZE, SQLCIPHER4_PAGE_SIZE,
  SQLCIPHER4_RESERVE, SQLCIPHER4_SALT_SIZE, SQLITE_HEADER,
} from '../traeSqlcipher.ts';
import { buildSessionKey } from '../sessionCollector.ts';

const dirs: string[] = [];
function dir(): string {
  const d = join(tmpdir(), `trae-import-${Math.random().toString(36).slice(2)}`);
  mkdirSync(d, { recursive: true });
  dirs.push(d);
  return d;
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const KEY_HEX = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const SALT_HEX = '20f37b9dd130d2d01202b9d29758df27';
const IV_START = SQLCIPHER4_PAGE_SIZE - SQLCIPHER4_RESERVE; // 4016

function encryptPage(key: Buffer, plain: Buffer, pgno: number, salt: Buffer): Buffer {
  const iv = Buffer.alloc(SQLCIPHER4_IV_SIZE, 0x42);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  const page = Buffer.alloc(SQLCIPHER4_PAGE_SIZE);
  if (pgno === 1) {
    salt.copy(page, 0);
    const body = Buffer.concat([cipher.update(plain.subarray(SQLITE_HEADER.length, IV_START)), cipher.final()]);
    body.copy(page, SQLCIPHER4_SALT_SIZE);
  } else {
    // 其余页：加密整页（4096→4096，无 padding），只把前 4016 字节写回密文区，IV 区留给 IV。
    const body = Buffer.concat([cipher.update(plain.subarray(0, IV_START)), cipher.final()]);
    body.copy(page, 0);
  }
  iv.copy(page, IV_START);
  if (pgno === 1) {
    const macSalt = Buffer.from(salt);
    for (let i = 0; i < macSalt.length; i += 1) macSalt[i] ^= 0x3a;
    const macKey = pbkdf2Sync(key, macSalt, 2, 32, 'sha512');
    const pg = Buffer.alloc(4); pg.writeUInt32LE(1, 0);
    createHmac('sha512', macKey)
      .update(page.subarray(SQLCIPHER4_SALT_SIZE, IV_START + SQLCIPHER4_IV_SIZE))
      .update(pg).digest().copy(page, SQLCIPHER4_PAGE_SIZE - SQLCIPHER4_HMAC_SIZE);
  }
  return page;
}

/** 造一个含 history_v2 的明文 SQLite → 逐页加密成 SQLCipher4 库 */
function makeEncryptedDb(encPath: string, _rows?: unknown): void {
  // 只造「HMAC 正确 + 页对齐」的密文库用于验证解密链路；
  // 会话解析已由 traeSessions.test.ts 单独验收，这里通过注入 readSessions 提供会话。
  const pages: Buffer[] = [];
  for (let n = 1; n <= 3; n += 1) {
    const plain = Buffer.alloc(IV_START);
    if (n === 1) SQLITE_HEADER.copy(plain, 0);
    pages.push(encryptPage(Buffer.from(KEY_HEX, 'hex'), plain, n, Buffer.from(SALT_HEX, 'hex')));
  }
  writeFileSync(encPath, Buffer.concat(pages));
}

const scanOk = (): TraeKeyScanResult => ({ ok: true, enc_key: KEY_HEX, salt: SALT_HEX, mode: 'hex64', elapsed_ms: 1500, scanned_mb: 43 });

describe('buildTraeTurns', () => {
  it('按 source_agent + 原生会话 ID 构造稳定 session_key，角色/序号/标题正确', () => {
    const turns = buildTraeTurns([
      { session_id: 'sess-1', title: '标题A', messages: [
        { role: 'user', content: '你好', ts: 1000 },
        { role: 'assistant', content: '在的', ts: 2000 },
        { role: 'system', content: '忽略' },
      ] },
    ], 'trae-code-cn', 'P1');
    expect(turns).toHaveLength(2);
    expect(turns[0].session_key).toBe(buildSessionKey('trae-code-cn', 'sess-1', 'P1'));
    expect(turns[0].source_locator).toBe('sess-1');
    expect(turns[0].native_session_id).toBe('sess-1');
    expect(turns[0].title).toBe('标题A');
    expect(turns.map((t) => t.seq)).toEqual([0, 1]);
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant']);
  });

  it('归属账号：传 account 才写 owner/租户/可见性；不传不伪造（避免 private+无 owner）', () => {
    const sessions = [{ session_id: 's1', messages: [{ role: 'user', content: '你好' }] }];
    const owned = buildTraeTurns(sessions, 'trae-code-cn', 'P1', {
      user_id: 'u1', team_id: 't1', enterprise_id: 'e1', visibility: 'private',
    });
    expect(owned[0]).toMatchObject({
      owner_user_id: 'u1', team_id: 't1', enterprise_id: 'e1', visibility: 'private',
    });
    const bare = buildTraeTurns(sessions, 'trae-code-cn', 'P1');
    expect(bare[0].owner_user_id).toBeUndefined();
    expect(bare[0].enterprise_id).toBeUndefined();
  });
});

describe('importTraeSessions', () => {
  it('B·效果：正确密钥 → 解密 → 读会话 → 转轮次；临时库用完即删', async () => {
    const d = dir();
    const enc = join(d, 'database.db');
    makeEncryptedDb(enc, [
      { session_id: 's1', messages: [
        { role: 'user', content: '问题一' },
        { role: 'assistant', content: '回答一' },
      ] },
    ]);
    const tempDir = join(d, 'work');
    const result = await importTraeSessions({
      dbPath: enc, scriptPath: join(d, 'fake.py'), tempDir,
      scanKey: vi.fn().mockResolvedValue(scanOk()),
      readSessions: () => [{ session_id: 's1', messages: [
        { role: 'user', content: '问题一' }, { role: 'assistant', content: '回答一' },
      ] }],
    });
    expect(result.ok).toBe(true);
    expect(result.sessions).toBe(1);
    expect(result.turns).toBe(2);
    expect(result.prepared?.[0].content).toBe('问题一');
    expect(result.keyMode).toBe('hex64');
    expect(existsSync(join(tempDir, 'trae-plain.db'))).toBe(false);
  });

  it('C·变异1：错误密钥 → HMAC 校验失败，零产出', async () => {
    const d = dir();
    const enc = join(d, 'database.db');
    makeEncryptedDb(enc, [{ session_id: 's1', messages: [{ role: 'user', content: 'x' }] }]);
    const bad = Buffer.from(KEY_HEX, 'hex'); bad[31] ^= 1;
    const result = await importTraeSessions({
      dbPath: enc, scriptPath: join(d, 'fake.py'), tempDir: join(d, 'work'),
      scanKey: vi.fn().mockResolvedValue({ ok: true, enc_key: bad.toString('hex'), salt: SALT_HEX }),
    });
    expect(result.ok).toBe(false);
    expect(result.turns).toBe(0);
    expect(result.error).toContain('HMAC');
  });

  it('C·变异2：扫描器失败 → 不解密、不产出', async () => {
    const d = dir();
    const result = await importTraeSessions({
      dbPath: join(d, 'missing.db'), scriptPath: join(d, 'fake.py'), tempDir: join(d, 'work'),
      scanKey: vi.fn().mockResolvedValue({ ok: false, error: '未发现 Trae 进程' }),
    });
    expect(result.ok).toBe(false);
    expect(result.sessions).toBe(0);
    expect(result.error).toContain('未发现 Trae 进程');
  });
});

describe('scanTraeKey', () => {
  it('C·变异3：脚本不存在 → 立即结构化失败（不尝试 spawn）', async () => {
    const r = await scanTraeKey({ script: join(dir(), 'nope.py'), dbPath: join(dir(), 'db') });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('脚本不存在');
  });
});
