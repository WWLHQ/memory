// S1-4（2026-12-07）：stale outbox 的 60s 后台消费。
//
// 只做「按开关定时跑一次消费」：开关 `reflect.stale_sweep` 缺省开（参数页可关），
// 关着时定时器空转不读库（不做无用功、也不误标）。
// 消费逻辑本身在 core（consumeStaleOutbox），这里不加第二套判定。
import { findParamsSnapshot } from '../core/memagent/paramsSnapshot.ts';
import { resolveReflectFlags } from '../core/memagent/reflectionFlags.ts';
import { consumeStaleOutbox, type OutboxConsumeResult } from '../core/memagent/reflectionOutbox.ts';
import type { StorageBackend } from '../core/memagent/types.ts';

export const REFLECT_STALE_TICK_MS = 60_000;

export interface ReflectStaleSweepDeps {
  storage: StorageBackend;
  /** 可注入时钟（用例里给固定值；生产不传 = Date.now） */
  now?: () => number;
  intervalMs?: number;
  log?: (event: string, data: Record<string, unknown>) => void;
}

/** 每次跑之前重读开关（参数页保存后无需重启）。读不到快照 → 不跑，不猜测。 */
export async function staleSweepEnabled(storage: StorageBackend): Promise<boolean> {
  try {
    const rows = await storage.listMemories({});
    return resolveReflectFlags(findParamsSnapshot(rows)?.cfg).staleSweep;
  } catch {
    return false;
  }
}

/**
 * 跑一次。返回 null = 开关关着（没读库、没动任何状态）；
 * 否则返回真实消费结果（含失败与降级原因）。
 */
export async function runReflectStaleTick(deps: ReflectStaleSweepDeps): Promise<OutboxConsumeResult | null> {
  if (!(await staleSweepEnabled(deps.storage))) return null;
  const now = deps.now ? deps.now() : Date.now();
  const result = await consumeStaleOutbox(deps.storage, { now });
  // 只在真有事发生时写日志：空跑不刷屏（每天 1440 条「0 事件」会把日志淹掉）
  if (result.events > 0 || result.failed.length > 0 || result.skipped_reason) {
    deps.log?.('reflect:stale-sweep', {
      events: result.events,
      stale_marked: result.stale_marked.length,
      failed: result.failed.length,
      ...(result.skipped_reason ? { skip: result.skipped_reason } : {}),
    });
  }
  return result;
}

/** 启动 60s 定时器；返回停止函数（测试与退出时用） */
export function startReflectStaleSweep(deps: ReflectStaleSweepDeps): () => void {
  const intervalMs = deps.intervalMs ?? REFLECT_STALE_TICK_MS;
  const timer = setInterval(() => {
    void runReflectStaleTick(deps).catch(() => { /* 消费内部已降级；这里只防未捕获拒绝 */ });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
