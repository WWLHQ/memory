// 本机注册防脚本挑战：不再把一次性验证码回传给调用方。
// 服务端只下发随机 challenge + 难度，调用方必须找到一个 nonce，使 sha256(`${challenge}:${nonce}`)
// 以指定数量的十六进制 0 开头。它不是人类验证，只抬高脚本批量注册的成本，并与限速一起生效。
import { createHash } from 'node:crypto';

/** 十六进制前导 0 的数量；4 个约 6.5 万次哈希，浏览器一次注册可接受。 */
export const CAPTCHA_PROOF_DIFFICULTY = 4;
/** 防死循环上限（远高于期望值；找不到按失败处理，不静默放行）。 */
const MAX_PROOF_ATTEMPTS = 5_000_000;

export function proofDigest(challenge: string, nonce: string): string {
  return createHash('sha256').update(`${challenge}:${nonce}`).digest('hex');
}

export function verifyCaptchaProof(challenge: string, nonce: string, difficulty: number): boolean {
  if (!challenge || !/^\d{1,12}$/.test(nonce)) return false;
  const d = Math.max(1, Math.min(8, Math.floor(difficulty)));
  return proofDigest(challenge, nonce).startsWith('0'.repeat(d));
}

/** 仅测试/E2E 使用：按服务端口径求 nonce。 */
export function solveCaptchaProof(challenge: string, difficulty: number): string {
  const prefix = '0'.repeat(Math.max(1, Math.min(8, Math.floor(difficulty))));
  for (let n = 0; n < MAX_PROOF_ATTEMPTS; n++) {
    if (proofDigest(challenge, String(n)).startsWith(prefix)) return String(n);
  }
  throw new Error('captcha_proof_unavailable');
}
