// 2027-01-01（用户事故）：参数页有两个保存——页头全局「保存」（写 params 快照）与
// 回显卡内「保存开关」（写 growth 账本）。用户切了 T1 下拉后点全局保存 / Ctrl+S，
// 快照版本号 +1 显示「已保存」，但 T1 根本不在快照载荷里 → 重开仍 shadow。
// 修复口径：回显卡在有未保存改动时向本登记处注册 flush；全局保存收尾统一冲刷，
// 一条保存路径，不再让「已保存」冒充「T1 已落账」。

export interface EchoLoopFlushResult {
  ok: boolean;
  /** ok=false 时的真实失败原因（humanErrorText 已剥壳） */
  error?: string;
}

type EchoLoopFlush = () => Promise<EchoLoopFlushResult>;

let pendingFlush: EchoLoopFlush | null = null;

/** 回显卡有未保存改动时注册；保存成功 / 放弃改动 / 卸载时传 null 注销 */
export function registerEchoLoopFlush(fn: EchoLoopFlush | null): void {
  pendingFlush = fn;
}

/** 诊断/测试用：当前是否有等待落账的回显改动 */
export function hasEchoLoopPending(): boolean {
  return pendingFlush !== null;
}

/** 全局保存收尾调用：无未保存改动时 ok=true 空过；有改动则执行回显卡的保存 */
export async function flushEchoLoopPending(): Promise<EchoLoopFlushResult> {
  if (!pendingFlush) return { ok: true };
  return pendingFlush();
}
