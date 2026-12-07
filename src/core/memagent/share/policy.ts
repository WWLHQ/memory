// 准入判定：决定「这一条能不能进投影」。
// 顺序即优先级：先命中先返回，绝不因为后面的规则把已排除项放回来。
import type { Memory } from '../types.ts';
import { stabilityOf } from './derive.ts';
import type {
  ShareDecision,
  SharePersonalLike,
  ShareSessionLike,
  ShareTarget,
} from './types.ts';

export interface MemoryPolicyCtx {
  now: number;
  /** 进 FACT.md 的最低稳定度（天），通常传 SHARE_LIMITS.factMinStabilityDays */
  minStabilityDays: number;
  /** 目标文件类型；缺省按最严格的 'fact' 处理 */
  target?: ShareTarget;
}

/** Memory 在运行时可能带历史/外部字段：只做保守读取，不假设类型完整 */
type MemoryWithRuntimeFlags = Memory & { enabled?: boolean };

export function decideMemory(m: Memory, ctx: MemoryPolicyCtx): ShareDecision {
  const row = m as MemoryWithRuntimeFlags;

  // 1) L0：密文与原文一律不导出（has_l0 为 true 时正文可能只是标记，也不导出）
  //    历史数据/外部写入可能残留 layer='L0'（类型不允许），按字符串比较 fail-closed。
  const layer: string = row.layer;
  if (row.has_l0 === true || layer === 'L0') return { include: false, reason: 'l0' };

  // 2) 敏感级 private：整条排除，不做半遮
  if (row.sensitivity === 'private') return { include: false, reason: 'sensitivity_private' };

  // 3) 被禁用 / 锁定 / 墓碑：不导出（locked 是用户主动保护，尊重它）
  if (row.enabled === false || row.locked === true || row.deleted === true) {
    return { include: false, reason: 'disabled' };
  }

  // 4) 事实过期
  if (typeof row.valid_until === 'number' && Number.isFinite(row.valid_until) && row.valid_until < ctx.now) {
    return { include: false, reason: 'expired' };
  }

  // 5) FACT.md 的稳定度门槛；kb/memory 不受此限
  const target: ShareTarget = ctx.target ?? 'fact';
  if (target === 'fact' && stabilityOf(row, ctx.now) < ctx.minStabilityDays) {
    return { include: false, reason: 'low_stability' };
  }

  return { include: true };
}

/** 会话：private 一律不进 episodic；缺省/未知按 private 处理（fail-closed） */
export function decideSession(s: ShareSessionLike | null | undefined): ShareDecision {
  if (!s) return { include: false, reason: 'private' };
  if (s.visibility === 'private') return { include: false, reason: 'private' };
  return { include: true };
}

/** 个人偏好：必须已确认，且非 private 敏感级 */
export function decidePersonal(p: SharePersonalLike | null | undefined): ShareDecision {
  if (!p) return { include: false, reason: 'unconfirmed' };
  if (p.confirmed !== true) return { include: false, reason: 'unconfirmed' };
  if (p.sensitivity === 'private' || p.scope === 'private') {
    return { include: false, reason: 'sensitivity_private' };
  }
  return { include: true };
}

/** 便捷包装：只要布尔结果时用它，需要排除原因时用 decideMemory */
export function shouldInclude(m: Memory, ctx: MemoryPolicyCtx): boolean {
  return decideMemory(m, ctx).include;
}
