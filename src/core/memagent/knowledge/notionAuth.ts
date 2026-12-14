// P4 · Notion OAuth 令牌信封（KB-MOUNT v1 §5A）。
// §5A：用户级授权，token 用 Electron safeStorage 加密落数据根；不写日志、不进共享投影。
// 本模块不自带加密实现（safeStorage 只在 Electron 主进程可用）：加/解密由宿主注入，
// 内核只处理「密文信封 + 元数据」，任何返回给调用方/审计的对象都不含 plaintext。

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { atomicWriteFileSync } from '../atomicFile.ts';
import { keysDir, keyFile } from './paths.ts';
import type { NotionTokenEnvelope } from './notionTypes.ts';

/** 宿主注入的加密器（Electron safeStorage.encryptString 包装） */
export interface TokenCipher {
  encrypt(plaintext: string): { ciphertext: string; cipher: string };
  decrypt(ciphertext: string, cipher: string): string;
}

/** 未装配加密器时的_fail-closed_占位：绝不返回明文、绝不落盘 */
export const REFUSING_CIPHER: TokenCipher = {
  encrypt(): never {
    throw new Error('未装配 safeStorage 加密器：拒绝以明文保存 Notion token');
  },
  decrypt(): never {
    throw new Error('未装配 safeStorage 解密器：拒绝解密 Notion token');
  },
};

/** 保存 token：先经注入加密器转密文，再原子落 `keys/<auth_ref>.json`（0600） */
export function saveToken(
  dataRoot: string,
  authRef: string,
  plaintext: string,
  cipher: TokenCipher,
  meta: { expires_at: number | null; scopes: string[]; obtained_at: number },
): NotionTokenEnvelope {
  if (!plaintext) throw new Error('token 为空，拒绝保存');
  const sealed = cipher.encrypt(plaintext);
  const envelope: NotionTokenEnvelope = {
    schema: 'notion-token/v1',
    ciphertext: sealed.ciphertext,
    cipher: sealed.cipher,
    expires_at: meta.expires_at,
    obtained_at: meta.obtained_at,
    scopes: [...meta.scopes],
  };
  const dir = keysDir(dataRoot);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const file = keyFile(dataRoot, authRef);
  atomicWriteFileSync(file, JSON.stringify(envelope, null, 2), { mode: 0o600 });
  return envelope;
}

/** 读取信封（密文原样）；不存在返回 null（未授权，调用方据此暂停而非删数据） */
export function loadEnvelope(dataRoot: string, authRef: string): NotionTokenEnvelope | null {
  const file = keyFile(dataRoot, authRef);
  if (!existsSync(file)) return null;
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<NotionTokenEnvelope>;
  if (parsed.schema !== 'notion-token/v1' || typeof parsed.ciphertext !== 'string') return null;
  return parsed as NotionTokenEnvelope;
}

/** 令牌是否可用：信封存在、未过期、scope 非空即视为可用（明文正确性由宿主解密时校验） */
export function tokenStatus(
  envelope: NotionTokenEnvelope | null,
  now: number,
): 'missing' | 'expired' | 'no_scope' | 'ready' {
  if (!envelope) return 'missing';
  if (envelope.expires_at !== null && now >= envelope.expires_at) return 'expired';
  if (!envelope.scopes || envelope.scopes.length === 0) return 'no_scope';
  return 'ready';
}

/** 脱敏显示：任何需要展示 token 的地方都走这里，绝不返回原文片段 */
export function redactedToken(envelope: NotionTokenEnvelope | null): string {
  if (!envelope) return '<none>';
  return `notion-token/v1:***（cipher=${envelope.cipher}，len=${envelope.ciphertext.length}）`;
}

/** 只读 scope 校验：任一写 scope 命中即拒绝（§5A 只开只读工具） */
export function isReadOnlyScopes(scopes: string[]): boolean {
  const DENIED = ['write', 'update', 'delete', 'create', 'push'];
  return scopes.every((s) => !DENIED.some((d) => s.toLowerCase().includes(d)));
}
