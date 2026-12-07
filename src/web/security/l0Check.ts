// L0 密钥环在「安全检查」里的展示口径（纯函数，便于单测）。
// 关键边界：写密钥解锁是「提示」不是「需处理」——它只影响加密写入，不代表故障；
// 锁定后新 L0 写入返回 E_L0_LOCKED，属预期安全行为。
import type { L0VaultStatus } from '../../core/memagent/types.ts';

export type L0CheckTone = 'ok' | 'hint' | 'err' | 'info';

/** 管理员可读 → 解锁=提示、锁定=通过；成员只读/未读取=只读；读取失败=失败。 */
export function l0CheckTone(
  l0: Pick<L0VaultStatus, 'write_unlocked'> | null,
  l0Err: string,
  memberLimited: boolean,
): L0CheckTone {
  if (l0Err) return memberLimited ? 'info' : 'err';
  if (!l0) return 'info';
  return l0.write_unlocked ? 'hint' : 'ok';
}

/** 操作列文案：解锁→锁定写密钥；锁定→去解锁；成员/未读取→去查看。 */
export function l0ActionLabel(
  l0: Pick<L0VaultStatus, 'write_unlocked'> | null,
  memberLimited: boolean,
): string {
  if (l0?.write_unlocked) return '锁定写密钥';
  if (memberLimited || !l0) return '去查看';
  return '去解锁';
}
