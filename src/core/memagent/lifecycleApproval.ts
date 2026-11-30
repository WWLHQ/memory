// T5（2026-11-29）：审批 HMAC 签名。node 专用（node:crypto），不要被浏览器端 import。
//
// 威胁模型：审批主体与提案内容分离存放（提案在审计/outbox，密钥在 keys/）。
// 只改 proposal 里的补丁或目标版本 → proposal_hash 变化 → 签名失效（approval_payload_changed）。
// 只改审批人/时间 → payload 变化 → HMAC 不匹配（approval_signature_invalid）。
import { createHmac, timingSafeEqual } from 'node:crypto';
import { proposalHash, type LifecycleProposal } from './lifecycleProposal.ts';

export const APPROVAL_SIGNATURE_ALG = 'hmac-sha256';

function payload(hash: string, subject: string, approvedAt: number): string {
  return `${APPROVAL_SIGNATURE_ALG}:${hash}:${subject}:${approvedAt}`;
}

export function signApproval(
  proposal: LifecycleProposal, subject: string, approvedAt: number, key: string,
): { proposal_hash: string; signature: string } {
  if (!key) throw new Error('审批签名密钥为空');
  if (!subject.trim()) throw new Error('审批主体不能为空');
  const hash = proposalHash(proposal);
  const signature = createHmac('sha256', key).update(payload(hash, subject, approvedAt)).digest('hex');
  return { proposal_hash: hash, signature };
}

export function verifyApprovalSignature(
  proposal: LifecycleProposal, key: string,
): { ok: boolean; reason?: string } {
  const approval = proposal.approval;
  if (!approval?.signature || !approval.proposal_hash) return { ok: false, reason: 'signature_missing' };
  if (!key) return { ok: false, reason: 'key_missing' };
  if (approval.proposal_hash !== proposalHash(proposal)) return { ok: false, reason: 'proposal_hash_mismatch' };
  const expected = createHmac('sha256', key)
    .update(payload(approval.proposal_hash, approval.subject, approval.approved_at)).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(approval.signature, 'hex');
  } catch {
    return { ok: false, reason: 'signature_malformed' };
  }
  if (actual.length !== expected.length) return { ok: false, reason: 'signature_malformed' };
  return timingSafeEqual(actual, expected) ? { ok: true } : { ok: false, reason: 'signature_mismatch' };
}

/** 读既有密钥；不存在则生成 32 字节随机密钥并以 0600 落盘（不覆盖已有密钥） */
export async function loadOrCreateApprovalKey(filePath: string): Promise<string> {
  const { readFile, writeFile, mkdir } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  const { randomBytes } = await import('node:crypto');
  try {
    const existing = (await readFile(filePath, 'utf8')).trim();
    if (existing) return existing;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  }
  const key = randomBytes(32).toString('hex');
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${key}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' }).catch(async (err) => {
    // 并发创建：别人先写了就复用，读不到才抛
    if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
  });
  return (await readFile(filePath, 'utf8')).trim();
}
