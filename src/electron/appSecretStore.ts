// 宿主层 · 应用级密钥（app secret）加密存储。
// 为什么需要：飞书的 refresh_token 换取新 access_token 时必须带 app_secret；
// 若只在内存里留，进程重启后 2 小时的 token 就再也刷不动，用户每次开应用都得重授权。
// 三条口径与 token 存储一致：safeStorage 加密、0600、任何回执都不回显密钥。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { atomicWriteFileSync } from '../core/memagent/atomicFile.ts';
import { keyFile, keysDir } from '../core/memagent/knowledge/paths.ts';
import type { TokenCipher } from '../core/memagent/knowledge/notionAuth.ts';

export interface AppSecretEnvelope {
  schema: 'app-secret/v1';
  app_id: string;
  secret_ciphertext: string;
  cipher: string;
  saved_at: number;
}

export function saveAppSecret(args: {
  dataRoot: string;
  ref: string;
  appId: string;
  secret: string;
  cipher: TokenCipher;
  now: number;
}): AppSecretEnvelope {
  const appId = args.appId.trim();
  const secret = args.secret.trim();
  if (!appId) throw new Error('app_id 为空');
  if (!secret) throw new Error('app_secret 为空');
  const sealed = args.cipher.encrypt(secret);
  const envelope: AppSecretEnvelope = {
    schema: 'app-secret/v1',
    app_id: appId,
    secret_ciphertext: sealed.ciphertext,
    cipher: sealed.cipher,
    saved_at: args.now,
  };
  const dir = keysDir(args.dataRoot);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  atomicWriteFileSync(keyFile(args.dataRoot, args.ref), JSON.stringify(envelope, null, 2), { mode: 0o600 });
  return envelope;
}

export function loadAppSecret(dataRoot: string, ref: string): AppSecretEnvelope | null {
  const file = keyFile(dataRoot, ref);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<AppSecretEnvelope>;
    if (parsed.schema !== 'app-secret/v1') return null;
    if (typeof parsed.app_id !== 'string' || typeof parsed.secret_ciphertext !== 'string') return null;
    return parsed as AppSecretEnvelope;
  } catch {
    return null;
  }
}

export function openAppSecret(args: {
  dataRoot: string;
  ref: string;
  cipher: TokenCipher | undefined;
}): { ok: true; appId: string; secret: string } | { ok: false; reason: 'missing' | 'cipher_unavailable' | 'undecryptable' } {
  const envelope = loadAppSecret(args.dataRoot, args.ref);
  if (!envelope) return { ok: false, reason: 'missing' };
  if (!args.cipher) return { ok: false, reason: 'cipher_unavailable' };
  try {
    const secret = args.cipher.decrypt(envelope.secret_ciphertext, envelope.cipher);
    if (!secret) return { ok: false, reason: 'undecryptable' };
    return { ok: true, appId: envelope.app_id, secret };
  } catch {
    return { ok: false, reason: 'undecryptable' };
  }
}
