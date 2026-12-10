// Trae CN 会话库读取器（SQLCipher 4 页面级解密）。
//
// 边界（诚实原则）：
//   · 只做「给定已验证密钥 → 解密本地 database.db → 只读会话」；不扫进程内存、不碰网络。
//   · 密钥由外部扫描器（Python ctypes，见 tools/trae-key-scan.py）提取并缓存；本模块不猜密钥。
//   · 密钥必须过 HMAC-SHA512 校验；校验失败一律拒绝，绝不产出半解密的库或伪造会话。
//   · 解密产物写到调用方给的临时路径（只读打开），不覆盖源库。
//
// SQLCipher 4 页格式（与 trae-db-decrypt / wechat-decrypt 同源，已在本机样本结构上核对）：
//   page_size=4096, reserve=80, IV=16, salt=page1[0:16]
//   mac_salt = salt ^ 0x3a；mac_key = PBKDF2-HMAC-SHA512(key, mac_salt, 2, 32)
//   page1 校验数据 = page1[16 : 4096-80+16]，末尾追加 pgno=1 的小端 u32
//   page1 存储 HMAC  = page1[4096-64 : 4096]
//   解密：page1 用 salt 后的密文，恢复 SQLite 头；其余页 decrypt(page[:4016], iv=page[4016:4032])

import { createDecipheriv, createHmac, pbkdf2Sync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readSync, closeSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

export const SQLCIPHER4_PAGE_SIZE = 4096;
export const SQLCIPHER4_RESERVE = 80;
export const SQLCIPHER4_IV_SIZE = 16;
export const SQLCIPHER4_HMAC_SIZE = 64;
export const SQLCIPHER4_KEY_SIZE = 32;
export const SQLCIPHER4_SALT_SIZE = 16;
export const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');

export interface TraeKeyFile {
  enc_key: string;
  salt: string;
  db_path?: string;
  source?: string;
  extracted_at?: number;
}

function isHex(s: unknown, bytes: number): s is string {
  return typeof s === 'string' && new RegExp(`^[0-9a-fA-F]{${bytes * 2}}$`).test(s);
}

export function parseKeyFile(input: unknown): { key: Buffer; salt: Buffer } | { error: string } {
  if (!input || typeof input !== 'object') return { error: '密钥文件不是 JSON 对象' };
  const f = input as Partial<TraeKeyFile>;
  if (!isHex(f.enc_key, SQLCIPHER4_KEY_SIZE)) return { error: 'enc_key 必须是 64 位十六进制（32 字节）' };
  if (!isHex(f.salt, SQLCIPHER4_SALT_SIZE)) return { error: 'salt 必须是 32 位十六进制（16 字节）' };
  return { key: Buffer.from(f.enc_key, 'hex'), salt: Buffer.from(f.salt, 'hex') };
}

/** derive mac_key = PBKDF2-HMAC-SHA512(enc_key, salt ^ 0x3a, 2, 32) */
export function deriveMacKey(key: Buffer, salt: Buffer): Buffer {
  const macSalt = Buffer.from(salt);
  for (let i = 0; i < macSalt.length; i += 1) macSalt[i] ^= 0x3a;
  return pbkdf2Sync(key, macSalt, 2, SQLCIPHER4_KEY_SIZE, 'sha512');
}

/** HMAC-SHA512(mac_key, page1[16:4032] || u32le(1)) == page1[4032:4096] */
export function verifyPage1(key: Buffer, page1: Buffer): boolean {
  if (page1.length < SQLCIPHER4_PAGE_SIZE) return false;
  const salt = page1.subarray(0, SQLCIPHER4_SALT_SIZE);
  const macKey = deriveMacKey(key, salt);
  const dataEnd = SQLCIPHER4_PAGE_SIZE - SQLCIPHER4_RESERVE + SQLCIPHER4_IV_SIZE; // 4032
  const hmacData = page1.subarray(SQLCIPHER4_SALT_SIZE, dataEnd);
  const stored = page1.subarray(SQLCIPHER4_PAGE_SIZE - SQLCIPHER4_HMAC_SIZE, SQLCIPHER4_PAGE_SIZE);
  const pgno = Buffer.alloc(4);
  pgno.writeUInt32LE(1, 0);
  const calc = createHmac('sha512', macKey).update(hmacData).update(pgno).digest();
  return calc.length === stored.length && timingSafeEqual(calc, stored);
}

function readPage(fd: number, pgno: number): Buffer | null {
  const buf = Buffer.alloc(SQLCIPHER4_PAGE_SIZE);
  const n = readSync(fd, buf, 0, SQLCIPHER4_PAGE_SIZE, (pgno - 1) * SQLCIPHER4_PAGE_SIZE);
  if (n <= 0) return null;
  if (n < SQLCIPHER4_PAGE_SIZE) {
    // 末页不足：补零到整页（SQLCipher 页对齐；不足页不是合法 sqlite 页，填充不参与校验）
    buf.fill(0, n);
  }
  return buf;
}

function decryptPage(key: Buffer, page: Buffer, pgno: number): Buffer {
  const ivStart = SQLCIPHER4_PAGE_SIZE - SQLCIPHER4_RESERVE; // 4016
  const iv = page.subarray(ivStart, ivStart + SQLCIPHER4_IV_SIZE); // 4016:4032
  const decipher = createDecipheriv('aes-256-cbc', key, iv);
  // SQLCipher 页数据区是 16 的整数倍，使用无 padding 的 CBC（密文与明文等长）
  decipher.setAutoPadding(false);
  const reserveZeros = Buffer.alloc(SQLCIPHER4_RESERVE);
  if (pgno === 1) {
    const encrypted = page.subarray(SQLCIPHER4_SALT_SIZE, ivStart); // 16:4016
    const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return Buffer.concat([SQLITE_HEADER, plain, reserveZeros]);
  }
  const encrypted = page.subarray(0, ivStart);
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return Buffer.concat([plain, reserveZeros]);
}

export interface DecryptResult {
  ok: boolean;
  output?: string;
  pages?: number;
  error?: string;
}

/**
 * 解密整库。先读第一页做 HMAC 校验，失败立即拒绝；成功后逐页解密写临时库。
 * 调用方负责 sourcePath 存在、outputPath 目录可写；产物是明文 SQLite，用完即删。
 */
export function decryptTraeDatabase(key: Buffer, sourcePath: string, outputPath: string): DecryptResult {
  if (!existsSync(sourcePath)) return { ok: false, error: '源数据库不存在' };
  const size = statSync(sourcePath).size;
  if (size < SQLCIPHER4_PAGE_SIZE) return { ok: false, error: '源数据库不足一页' };
  if (size % SQLCIPHER4_PAGE_SIZE !== 0) return { ok: false, error: '源数据库大小未按 4096 页对齐' };

  const src = openSync(sourcePath, 'r');
  let page1: Buffer | null = null;
  try {
    page1 = readPage(src, 1);
  } finally {
    closeSync(src);
  }
  if (!page1) return { ok: false, error: '读取第一页失败' };
  if (!verifyPage1(key, page1)) return { ok: false, error: '密钥 HMAC 校验失败：拒绝解密' };

  try {
    mkdirSync(dirname(outputPath), { recursive: true });
  } catch (e) {
    return { ok: false, error: `无法创建输出目录：${String((e as Error)?.message ?? e)}` };
  }

  const pages = size / SQLCIPHER4_PAGE_SIZE;
  const fin = openSync(sourcePath, 'r');
  let fout = -1;
  try {
    fout = openSync(outputPath, 'w');
    for (let pgno = 1; pgno <= pages; pgno += 1) {
      const page = pgno === 1 ? page1 : readPage(fin, pgno);
      if (!page) throw new Error(`读取第 ${pgno} 页失败`);
      const plain = decryptPage(key, page, pgno);
      writeSync(fout, plain, 0, plain.length, (pgno - 1) * SQLCIPHER4_PAGE_SIZE);
    }
  } catch (e) {
    return { ok: false, error: `解密失败：${String((e as Error)?.message ?? e)}` };
  } finally {
    closeSync(fin);
    if (fout >= 0) closeSync(fout);
  }
  return { ok: true, output: outputPath, pages };
}

/** 解密后自检：明文库第一页应是标准 SQLite 头。 */
export function looksLikeSqlite(path: string): boolean {
  if (!existsSync(path)) return false;
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(SQLITE_HEADER.length);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return n === buf.length && buf.equals(SQLITE_HEADER);
  } finally {
    closeSync(fd);
  }
}

/** 临时文件清理（收尾纪律：明文库用完即删）。 */
export function removeDecrypted(path: string | undefined): void {
  if (!path) return;
  try { if (existsSync(path)) unlinkSync(path); } catch { /* 清理失败不抛，调用方记录即可 */ }
}
