// @vitest-environment node
// Trae SQLCipher 4 解密验收：
//   B·效果验证：构造符合 SQLCipher4 页格式的加密库 → 解密 → 还原 SQLite 头/明文页；错误密钥必须被拒。
//   C·变异验证：故意改 HMAC 字节 / 改 reserve → 解密必须失败（在测试内用篡改页验证判定有效）。
import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SQLCIPHER4_HMAC_SIZE,
  SQLCIPHER4_IV_SIZE,
  SQLCIPHER4_PAGE_SIZE,
  SQLCIPHER4_RESERVE,
  SQLCIPHER4_SALT_SIZE,
  SQLITE_HEADER,
  decryptTraeDatabase,
  deriveMacKey,
  looksLikeSqlite,
  parseKeyFile,
  verifyPage1,
} from '../traeSqlcipher.ts';

const dirs: string[] = [];
function dir(): string {
  const d = join(tmpdir(), `trae-sqlcipher-${Math.random().toString(36).slice(2)}`);
  mkdirSync(d, { recursive: true });
  dirs.push(d);
  return d;
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const KEY = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
const SALT = Buffer.from('20f37b9dd130d2d01202b9d29758df27', 'hex');
const IV_START = SQLCIPHER4_PAGE_SIZE - SQLCIPHER4_RESERVE; // 4016

/** 构造一页符合 SQLCipher4 的密文页 */
function encryptPage(key: Buffer, plain: Buffer, pgno: number, salt: Buffer): Buffer {
  const iv = randomBytes(SQLCIPHER4_IV_SIZE);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false); // SQLCipher 无 padding
  const page = Buffer.alloc(SQLCIPHER4_PAGE_SIZE);
  if (pgno === 1) {
    salt.copy(page, 0);
    // SQLCipher4 第一页：salt(16) + 密文(4000) + iv(16) + reserve(64)
    // 加密 body[16:4016]（4000 字节 = 去掉 SQLite 头后的明文），密文写回 16:4016
    const body = Buffer.concat([cipher.update(plain.subarray(SQLITE_HEADER.length, IV_START)), cipher.final()]);
    body.copy(page, SQLCIPHER4_SALT_SIZE);
  } else {
    // 其余页：密文(page[:4016]) + iv(16) + reserve(64)
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    body.copy(page, 0);
  }
  iv.copy(page, IV_START);
  if (pgno === 1) {
    const macKey = deriveMacKey(key, salt);
    const data = page.subarray(SQLCIPHER4_SALT_SIZE, IV_START + SQLCIPHER4_IV_SIZE);
    const pg = Buffer.alloc(4);
    pg.writeUInt32LE(1, 0);
    const hmac = createHmac('sha512', macKey).update(data).update(pg).digest();
    hmac.copy(page, SQLCIPHER4_PAGE_SIZE - SQLCIPHER4_HMAC_SIZE);
  }
  return page;
}

function makeEncryptedDb(key: Buffer, salt: Buffer, pageCount = 3): string {
  const d = dir();
  const p = join(d, 'enc.db');
  const pages: Buffer[] = [];
  for (let n = 1; n <= pageCount; n += 1) {
    const plain = Buffer.alloc(IV_START);
    if (n === 1) SQLITE_HEADER.copy(plain, 0);
    plain.write(`page-${n}`, 100);
    pages.push(encryptPage(key, plain, n, salt));
  }
  writeFileSync(p, Buffer.concat(pages));
  return p;
}

describe('traeSqlcipher', () => {
  it('parseKeyFile 拒绝非法密钥，接受合法密钥', () => {
    expect(parseKeyFile({ enc_key: 'zz', salt: '00' })).toMatchObject({ error: expect.any(String) });
    const ok = parseKeyFile({ enc_key: KEY.toString('hex'), salt: SALT.toString('hex') });
    expect(ok).toHaveProperty('key');
    if ('key' in ok) expect(ok.key.equals(KEY)).toBe(true);
  });

  it('deriveMacKey 与 Python 参考实现一致（salt ^ 0x3a, 2 轮 sha512）', () => {
    const macSalt = Buffer.from(SALT);
    for (let i = 0; i < macSalt.length; i += 1) macSalt[i] ^= 0x3a;
    const expected = pbkdf2Sync(KEY, macSalt, 2, 32, 'sha512');
    expect(deriveMacKey(KEY, SALT).equals(expected)).toBe(true);
  });

  it('B: 正确密钥解密构造库 → 得到标准 SQLite 头且页对齐', () => {
    const enc = makeEncryptedDb(KEY, SALT);
    const out = join(dir(), 'plain.db');
    const r = decryptTraeDatabase(KEY, enc, out);
    expect(r.ok).toBe(true);
    expect(r.pages).toBe(3);
    expect(looksLikeSqlite(out)).toBe(true);
    const plain = readFileSync(out);
    expect(plain.length).toBe(SQLCIPHER4_PAGE_SIZE * 3);
    expect(plain.subarray(100, 106).toString()).toBe('page-1');
    expect(plain.subarray(SQLCIPHER4_PAGE_SIZE + 100, SQLCIPHER4_PAGE_SIZE + 106).toString()).toBe('page-2');
  });

  it('B: 错误密钥被 HMAC 拒绝，不产出解密库', () => {
    const enc = makeEncryptedDb(KEY, SALT);
    const out = join(dir(), 'should-not-exist.db');
    const wrong = Buffer.alloc(32, 0xAB);
    const r = decryptTraeDatabase(wrong, enc, out);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('HMAC');
  });

  it('C 变异1: 篡改第一页 HMAC 一个字节 → verifyPage1 必须失败', () => {
    const enc = makeEncryptedDb(KEY, SALT);
    const buf = readFileSync(enc);
    const pos = SQLCIPHER4_PAGE_SIZE - SQLCIPHER4_HMAC_SIZE;
    buf[pos] ^= 0x01;
    const tampered = join(dir(), 'tampered.db');
    writeFileSync(tampered, buf);
    const r = decryptTraeDatabase(KEY, tampered, join(dir(), 'out.db'));
    expect(r.ok).toBe(false);
    expect(r.error).toContain('HMAC');
  });

  it('C 变异2: 篡改 salt → verifyPage1 必须失败（mac_key 派生对不上）', () => {
    const enc = makeEncryptedDb(KEY, SALT);
    const buf = readFileSync(enc);
    buf[0] ^= 0x01;
    const tampered = join(dir(), 'tampered-salt.db');
    writeFileSync(tampered, buf);
    const r = decryptTraeDatabase(KEY, tampered, join(dir(), 'out.db'));
    expect(r.ok).toBe(false);
  });

  it('verifyPage1 直接断言：正确库 true / 篡改 reserve 外数据 false', () => {
    const enc = makeEncryptedDb(KEY, SALT);
    const page1 = readFileSync(enc).subarray(0, SQLCIPHER4_PAGE_SIZE);
    expect(verifyPage1(KEY, page1)).toBe(true);
    const mutated = Buffer.from(page1);
    mutated[SQLCIPHER4_SALT_SIZE] ^= 0x02;
    expect(verifyPage1(KEY, mutated)).toBe(false);
  });

  it('非 4096 对齐的库直接拒绝', () => {
    const enc = makeEncryptedDb(KEY, SALT);
    const buf = readFileSync(enc);
    const bad = join(dir(), 'unaligned.db');
    writeFileSync(bad, buf.subarray(0, buf.length - 10));
    const r = decryptTraeDatabase(KEY, bad, join(dir(), 'out.db'));
    expect(r.ok).toBe(false);
    expect(r.error).toContain('对齐');
  });
});
