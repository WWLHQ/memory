// P5 · 飞书令牌信封（KB-MOUNT v1 §6.2）。
// §6.2：user_access_token 约 2h + refresh_token 约 30 天，到期前 5 分钟刷新；
//       safeStorage 加密后落数据根；不写日志、不进共享投影；刷新失败 → auth_expired，暂停 source 不删数据。
// 加解密由宿主注入（与 P4 共用 TokenCipher）；本模块不含任何明文落盘路径。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { atomicWriteFileSync } from '../atomicFile.ts';
import { keyFile, keysDir } from './paths.ts';
import type { TokenCipher } from './notionAuth.ts';
import {
  FEISHU_REFRESH_AHEAD_MS,
  feishuTokenStatus,
  type FeishuTokenEnvelope,
  type FeishuTokenState,
} from './feishuTypes.ts';

export interface FeishuTokenPair {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  refreshExpiresAt: number | null;
}

/** 保存令牌对：两份 token 都先加密，再原子落 `keys/<auth_ref>.json`（0600） */
export function saveFeishuToken(
  dataRoot: string,
  authRef: string,
  pair: FeishuTokenPair,
  cipher: TokenCipher,
  meta: { scopes: string[]; obtainedAt: number },
): FeishuTokenEnvelope {
  if (!pair.accessToken) throw new Error('access_token 为空，拒绝保存');
  if (!pair.refreshToken) throw new Error('refresh_token 为空，拒绝保存');
  const access = cipher.encrypt(pair.accessToken);
  const refresh = cipher.encrypt(pair.refreshToken);
  const envelope: FeishuTokenEnvelope = {
    schema: 'feishu-token/v1',
    access_ciphertext: access.ciphertext,
    refresh_ciphertext: refresh.ciphertext,
    cipher: access.cipher,
    access_expires_at: pair.accessExpiresAt,
    refresh_expires_at: pair.refreshExpiresAt,
    scopes: [...meta.scopes],
    obtained_at: meta.obtainedAt,
  };
  const dir = keysDir(dataRoot);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  atomicWriteFileSync(keyFile(dataRoot, authRef), JSON.stringify(envelope, null, 2), { mode: 0o600 });
  return envelope;
}

/** 读取信封（密文原样）；不存在或 schema 不符返回 null */
export function loadFeishuEnvelope(dataRoot: string, authRef: string): FeishuTokenEnvelope | null {
  const file = keyFile(dataRoot, authRef);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<FeishuTokenEnvelope>;
    if (parsed.schema !== 'feishu-token/v1') return null;
    if (typeof parsed.access_ciphertext !== 'string' || typeof parsed.refresh_ciphertext !== 'string') return null;
    return {
      schema: 'feishu-token/v1',
      access_ciphertext: parsed.access_ciphertext,
      refresh_ciphertext: parsed.refresh_ciphertext,
      cipher: typeof parsed.cipher === 'string' ? parsed.cipher : 'unknown',
      access_expires_at: typeof parsed.access_expires_at === 'number' ? parsed.access_expires_at : 0,
      refresh_expires_at: typeof parsed.refresh_expires_at === 'number' ? parsed.refresh_expires_at : null,
      scopes: Array.isArray(parsed.scopes) ? parsed.scopes.filter((s): s is string => typeof s === 'string') : [],
      obtained_at: typeof parsed.obtained_at === 'number' ? parsed.obtained_at : 0,
    };
  } catch {
    // 密文文件损坏等同未授权：重新授权即可，不静默重建
    return null;
  }
}

/** 解密出 token 对（只在内存用；调用方用完即弃，不得写日志/审计） */
export function openFeishuTokens(
  envelope: FeishuTokenEnvelope,
  cipher: TokenCipher,
): FeishuTokenPair | null {
  try {
    return {
      accessToken: cipher.decrypt(envelope.access_ciphertext, envelope.cipher),
      refreshToken: cipher.decrypt(envelope.refresh_ciphertext, envelope.cipher),
      accessExpiresAt: envelope.access_expires_at,
      refreshExpiresAt: envelope.refresh_expires_at,
    };
  } catch {
    return null;
  }
}

export type RefreshDecision =
  | { action: 'use'; reason: 'fresh' }
  | { action: 'refresh'; reason: 'expiring' | 'expired' }
  | { action: 'reauth'; reason: 'no_token' | 'refresh_expired' | 'no_scope' | 'undecryptable' };

/**
 * 刷新决策（纯函数）：到期前 5 分钟就换，避免「刚好在扫描中途过期」。
 * refresh_token 也过期 → 必须重新授权（reauth），绝不用过期 token 硬扫。
 */
export function decideRefresh(args: {
  envelope: FeishuTokenEnvelope | null;
  decryptable: boolean;
  now: number;
}): RefreshDecision {
  const { envelope, decryptable, now } = args;
  if (!envelope) return { action: 'reauth', reason: 'no_token' };
  if (!decryptable) return { action: 'reauth', reason: 'undecryptable' };
  const state: FeishuTokenState = feishuTokenStatus(envelope, now);
  if (state === 'no_scope') return { action: 'reauth', reason: 'no_scope' };
  const refreshAlive = envelope.refresh_expires_at === null || envelope.refresh_expires_at > now;
  if (!refreshAlive) return { action: 'reauth', reason: 'refresh_expired' };
  if (envelope.access_expires_at <= now) return { action: 'refresh', reason: 'expired' };
  if (envelope.access_expires_at - now <= FEISHU_REFRESH_AHEAD_MS) return { action: 'refresh', reason: 'expiring' };
  return { action: 'use', reason: 'fresh' };
}

/** 令牌指纹：给人看的「哪一条」，绝不回显任何 token 片段（连前后 4 位都不给） */
export function feishuTokenFingerprint(envelope: FeishuTokenEnvelope | null): string {
  if (!envelope) return '未授权';
  const head = envelope.access_ciphertext.slice(0, 8);
  return `密文 ${head}…（${envelope.scopes.length} 个 scope，到期 ${new Date(envelope.access_expires_at).toISOString()}）`;
}
