// P7 宿主层 · IMA 凭据落盘（KB-MOUNT v1 §13.3 / 台账 P7 第 6 条）。
// IMA 不是 OAuth：用户在 ima.qq.com/agent-interface 生成 Client ID + API Key（Key 只显示一次）。
// 三条硬口径：
// 1) api_key 只以密文落 `keys/<auth_ref>.json`（0600），文件名不含 `:`（Windows 上非法）；
// 2) 未装配加密器时 fail-closed：抛错/拒绝，绝不退化成明文；
// 3) 任何回执都不回显 key（连片段都不给），只给「已保存 / 保存于何时 / client_id 尾 4 位」。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { atomicWriteFileSync } from '../core/memagent/atomicFile.ts';
import { keyFile, keysDir } from '../core/memagent/knowledge/paths.ts';
import type { TokenCipher } from '../core/memagent/knowledge/notionAuth.ts';
import type { ImaCredential } from '../core/memagent/knowledge/imaTypes.ts';

export const IMA_DEFAULT_AUTH_REF = 'ima-default';

export interface ImaCredentialEnvelope {
  schema: 'ima-cred/v1';
  client_id: string;
  api_key_ciphertext: string;
  cipher: string;
  saved_at: number;
}

/** 保存凭据：client_id 明文（本身不是秘密，需用于请求头），api_key 密文 */
export function saveImaCredential(args: {
  dataRoot: string;
  authRef?: string;
  clientId: string;
  apiKey: string;
  cipher: TokenCipher;
  now: number;
}): ImaCredentialEnvelope {
  const clientId = args.clientId.trim();
  const apiKey = args.apiKey.trim();
  if (!clientId) throw new Error('client_id 为空');
  if (!apiKey) throw new Error('api_key 为空');
  const sealed = args.cipher.encrypt(apiKey);
  const envelope: ImaCredentialEnvelope = {
    schema: 'ima-cred/v1',
    client_id: clientId,
    api_key_ciphertext: sealed.ciphertext,
    cipher: sealed.cipher,
    saved_at: args.now,
  };
  const dir = keysDir(args.dataRoot);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  atomicWriteFileSync(
    keyFile(args.dataRoot, args.authRef ?? IMA_DEFAULT_AUTH_REF),
    JSON.stringify(envelope, null, 2),
    { mode: 0o600 },
  );
  return envelope;
}

export function loadImaEnvelope(dataRoot: string, authRef: string = IMA_DEFAULT_AUTH_REF): ImaCredentialEnvelope | null {
  const file = keyFile(dataRoot, authRef);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<ImaCredentialEnvelope>;
    if (parsed.schema !== 'ima-cred/v1') return null;
    if (typeof parsed.client_id !== 'string' || typeof parsed.api_key_ciphertext !== 'string') return null;
    return parsed as ImaCredentialEnvelope;
  } catch {
    return null;
  }
}

/** 解密取回可用凭据；解密失败（密钥环变更）返回人话原因，调用方提示重新粘贴 */
export function openImaCredential(args: {
  dataRoot: string;
  authRef?: string;
  cipher: TokenCipher | undefined;
}): { ok: true; credential: ImaCredential } | { ok: false; reason: 'missing' | 'cipher_unavailable' | 'undecryptable' } {
  const envelope = loadImaEnvelope(args.dataRoot, args.authRef);
  if (!envelope) return { ok: false, reason: 'missing' };
  if (!args.cipher) return { ok: false, reason: 'cipher_unavailable' };
  try {
    const apiKey = args.cipher.decrypt(envelope.api_key_ciphertext, envelope.cipher);
    if (!apiKey) return { ok: false, reason: 'undecryptable' };
    return { ok: true, credential: { client_id: envelope.client_id, api_key: apiKey } };
  } catch {
    return { ok: false, reason: 'undecryptable' };
  }
}

/** 展示用指纹：client_id 尾 4 位 + 保存时间；不含 key */
export function imaCredentialFingerprint(envelope: ImaCredentialEnvelope | null): string {
  if (!envelope) return '未保存';
  const tail = envelope.client_id.slice(-4);
  return `client_id …${tail}（保存于 ${new Date(envelope.saved_at).toISOString()}）`;
}
