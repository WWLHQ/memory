// Trae 自动采集的触发判据（纯函数，便于单测与变异验证）。
//
// 为什么要单独抽出来：自动采集一旦「无条件跑」，就会在 Trae 开着的时候每 30 分钟
// 扫 800MB 库 + 爬进程内存（~30s CPU）；必须由三条硬判据挡住：
//   · 库文件签名没变 → 不扫（用户没产生新会话）
//   · 上次失败处于退避窗口 → 不扫（避免连败空转）
//   · 已有采集在跑 → 不并发（手动点击与自动轮询共用一把锁）

export interface TraeAutoState {
  /** 上次成功消费的库签名（主库+WAL 的大小与 mtime） */
  last_sig?: string;
  last_ok_at?: number;
  last_attempt_at?: number;
  /** 失败退避截止时间；未到点不重试 */
  next_retry_at?: number;
}

export type TraeAutoDecision =
  | { run: false; reason: 'no_db' | 'in_flight' | 'unchanged' | 'backoff' }
  | { run: true };

export function planTraeAutoRun(input: {
  /** 库签名；空串表示库不存在（Trae 未安装/未运行） */
  sig: string;
  state: TraeAutoState;
  now: number;
  inFlight: boolean;
}): TraeAutoDecision {
  if (!input.sig) return { run: false, reason: 'no_db' };
  if (input.inFlight) return { run: false, reason: 'in_flight' };
  if (input.state.next_retry_at && input.now < input.state.next_retry_at) {
    return { run: false, reason: 'backoff' };
  }
  if (input.state.last_sig === input.sig) return { run: false, reason: 'unchanged' };
  return { run: true };
}
