// pending 队列 / 采集分片的静态加密（node-only）。
//
// 为什么需要：L0 写密钥未解锁时 write_memory 会进 pending 队列，内容仍是 L0 原文；
// 若直接 JSON 落盘，等于在数据根里留一份明文副本（备份/同步/取证都会带走）。
// 这里用 AES-256-GCM + 0600 密钥文件做“静态加密”，**不冒充 L0 的密码学边界**：
//   · L0 的 DEK 由管理密码包裹，攻击者拿到数据根也解不开；
//   · pending 密钥与本文件同目录，拿到整个数据根的同用户攻击者仍可解密。
// 因此本模块只负责消除“明文散落”，真正的机密性仍以 L0 解锁为前提；
// 无加密器时上层必须拒写（见 FilePendingStore / runDaemonRound），绝不回退明文。
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { MemAgentError } from './errors.ts';
import type { PendingCodec } from './pendingWrites.ts';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SEALED_PREFIX = 'v1.';
const KEY_SCHEMA = 'memagent.pending-key.v1';

function b64(buf: Uint8Array): string {
  return Buffer.from(buf).toString('base64');
}

function unb64(s: string): Buffer {
  return Buffer.from(s, 'base64');
}

/** 原子写 0600 密钥文件（先写临时文件 → fsync → rename） */
async function writeKeyAtomic(file: string, key: Buffer): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, `${JSON.stringify({ schema: KEY_SCHEMA, key: b64(key) })}\n`, { encoding: 'utf8', mode: 0o600 });
  const fh = await open(tmp, 'r+');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
  await rename(tmp, file);
}

/**
 * 读取 pending 密钥；`create=true` 时缺失则生成。
 * 读取失败/长度不对一律抛错——绝不“重新生成一把”去覆盖，否则已有密文永久不可解。
 */
export async function loadPendingKey(file: string, opts: { create?: boolean } = {}): Promise<Buffer> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw new MemAgentError('E_PENDING_KEY_IO', `无法读取 pending 密钥（${file}）：${String((e as Error)?.message ?? e)}`);
    }
    if (!opts.create) {
      throw new MemAgentError('E_PENDING_KEY_MISSING', `pending 密钥不存在（${file}）：拒绝按明文处理既有队列`);
    }
    const key = randomBytes(KEY_BYTES);
    await writeKeyAtomic(file, key);
    return key;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const key = b64From(parsed);
  if (!key || key.length !== KEY_BYTES) {
    throw new MemAgentError('E_PENDING_KEY_CORRUPT', `pending 密钥损坏（${file}）：拒绝重新生成覆盖`);
  }
  return key;
}

function b64From(parsed: unknown): Buffer | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as { schema?: unknown; key?: unknown };
  if (obj.schema !== KEY_SCHEMA || typeof obj.key !== 'string') return null;
  try {
    const buf = unb64(obj.key);
    return buf.length === KEY_BYTES ? buf : null;
  } catch {
    return null;
  }
}

/** 用给定 32 字节密钥构造编解码器（sealed = `v1.<iv>.<tag>.<ct>`，全部 base64url 安全字符） */
export function createPendingCodec(key: Buffer): PendingCodec {
  if (key.length !== KEY_BYTES) {
    throw new MemAgentError('E_PENDING_KEY_CORRUPT', `pending 密钥长度必须为 ${KEY_BYTES} 字节`);
  }
  return {
    async seal(plain: string): Promise<string> {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
      const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `${SEALED_PREFIX}${b64(iv)}.${b64(tag)}.${b64(ct)}`;
    },
    async open(sealed: string): Promise<string> {
      if (typeof sealed !== 'string' || !sealed.startsWith(SEALED_PREFIX)) {
        throw new MemAgentError('E_PENDING_SEALED_INVALID', 'pending 密文格式不合法');
      }
      const parts = sealed.slice(SEALED_PREFIX.length).split('.');
      if (parts.length !== 3) throw new MemAgentError('E_PENDING_SEALED_INVALID', 'pending 密文格式不合法');
      const [iv, tag, ct] = parts.map((p) => unb64(p));
      if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
        throw new MemAgentError('E_PENDING_SEALED_INVALID', 'pending 密文 iv/tag 长度不合法');
      }
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
      } catch {
        throw new MemAgentError('E_PENDING_DECRYPT_FAILED', 'pending 密文校验失败（密钥不匹配或文件被篡改）');
      }
    },
  };
}

/** 从文件读取/创建密钥并构造编解码器；drain 端必须 `create:false`，避免新建密钥解不开旧密文 */
export async function createFilePendingCodec(
  file: string,
  opts: { create?: boolean } = {},
): Promise<PendingCodec> {
  return createPendingCodec(await loadPendingKey(file, opts));
}

/** 清理崩溃残留的密钥临时文件（启动时调用；不删除正式密钥） */
export async function cleanupPendingKeyTempFiles(file: string): Promise<void> {
  const dir = dirname(file);
  const base = basename(file);
  try {
    for (const e of await readdir(dir)) {
      if (e.startsWith(`${base}.tmp-`)) await unlink(`${dir}/${e}`).catch(() => undefined);
    }
  } catch {
    /* 目录不存在 */
  }
}
