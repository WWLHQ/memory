// S4-4（2026-12-08）：shadow 反思的 60s 后台定时器。
//
// 只做「到点跑一轮」；抽样、开关读取、失败降级全部在 core（runReflectShadowTick），
// 这里不复制任何判定，也不把异常抛回主进程。
import { runReflectShadowTick, type ReflectShadowDeps, type ReflectShadowTickResult } from '../core/memagent/reflectionShadow.ts';

export const REFLECT_SHADOW_TICK_MS = 60_000;

export interface ReflectShadowSweepDeps extends ReflectShadowDeps {
  intervalMs?: number;
}

export async function runReflectShadowSweepTick(deps: ReflectShadowSweepDeps): Promise<ReflectShadowTickResult> {
  return runReflectShadowTick(deps);
}

/** 启动 60s 定时器；返回停止函数（测试与退出时用） */
export function startReflectShadowSweep(deps: ReflectShadowSweepDeps): () => void {
  const intervalMs = deps.intervalMs ?? REFLECT_SHADOW_TICK_MS;
  const timer = setInterval(() => {
    void runReflectShadowSweepTick(deps).catch(() => { /* 后台任务内部已降级；这里只防未捕获拒绝 */ });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
