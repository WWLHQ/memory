// P4 宿主层 · safeStorage 加密器适配（KB-MOUNT v1 §5A / §6.2）。
// 内核 notionAuth.feishuAuth 只认 TokenCipher 接口；真正的密钥在操作系统密钥环里。
// 铁律：拿不到加密能力时返回 REFUSING_CIPHER（fail-closed），绝不退化成明文或自造 AES。
import { REFUSING_CIPHER, type TokenCipher } from '../core/memagent/knowledge/notionAuth.ts';

/** Electron safeStorage 的最小面（便于测试注入，不 import electron） */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plaintext: string): Buffer;
  decryptString(ciphertext: Buffer): string;
}

export const SAFE_STORAGE_CIPHER_ID = 'electron-safeStorage/v1';

/**
 * 把 safeStorage 包成 TokenCipher。
 * - 不可用（Linux 无 keyring / 未登录桌面会话）→ REFUSING_CIPHER：写 token 会抛错而不是明文落地。
 * - 密文用 base64 存进 JSON 信封，避免二进制字段。
 */
export function createSafeStorageCipher(safe: SafeStorageLike | null | undefined): TokenCipher {
  if (!safe) return REFUSING_CIPHER;
  let available = false;
  try {
    available = safe.isEncryptionAvailable() === true;
  } catch {
    available = false;
  }
  if (!available) return REFUSING_CIPHER;
  return {
    encrypt(plaintext: string) {
      const buf = safe.encryptString(plaintext);
      return { ciphertext: buf.toString('base64'), cipher: SAFE_STORAGE_CIPHER_ID };
    },
    decrypt(ciphertext: string) {
      try {
        return safe.decryptString(Buffer.from(ciphertext, 'base64'));
      } catch {
        // 换机器/换用户后密钥环不同，解不开属预期：调用方据此判 auth_expired 并重新授权
        throw new Error('safeStorage 解密失败：密钥环不匹配或密文损坏，需重新授权');
      }
    },
  };
}

/** 判定当前是否能安全落 token（UI 据此提前禁用「授权」按钮并给出原因） */
export function cipherAvailability(safe: SafeStorageLike | null | undefined): {
  ok: boolean;
  reason?: string;
} {
  if (!safe) return { ok: false, reason: '当前进程不是 Electron 主进程，无法使用 safeStorage' };
  try {
    if (!safe.isEncryptionAvailable()) {
      return { ok: false, reason: '系统密钥环不可用（Linux 需 gnome-keyring/kwallet，且需桌面会话）' };
    }
  } catch {
    return { ok: false, reason: 'safeStorage 探活失败' };
  }
  return { ok: true };
}
