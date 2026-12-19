// 启动状态机（P2-01 修复，2026-12-18）：bootstrap 只能成功执行一次；失败后必须显式报错，
// 不能再让 activate 的重入 quietly return（旧实现 bootStarted 一置 true 就永不回滚 →
// 首次失败后窗口起不来且无任何提示）。
//
// 为什么失败后「不重试」而只「显式报错」：bootstrap 内部会注册 181 个 IPC handler、抢 5 个端口、
// 建 SQLite/审计流。半途失败后原地重试会 ipcMain.handle duplicate 抛错、端口 EADDRINUSE，
// 比「干净退出 + 弹窗告知」更糟。所以策略是：进行中/已成功 → 不重入；失败 → 把首次错误抛给调用方
// 走统一的 handleBootFailure（日志 + 弹窗 + exit(1)）。

export type BootPhase = 'idle' | 'starting' | 'done' | 'failed';

/** 当前是否应真正执行 bootstrap 主体：只有 idle 才执行 */
export function shouldRunBootstrap(phase: BootPhase): boolean {
  return phase === 'idle';
}

/**
 * 重入时如何处置：'return' = 正常跳过（进行中/已完成）；'throw' = 把首次失败抛给调用方。
 * 这是 P2-01 的核心判据——failed 必须 throw，绝不能 return。
 */
export function onReentry(phase: BootPhase, firstError: unknown): 'return' | 'throw' {
  if (phase === 'failed') return 'throw';
  void firstError;
  return 'return';
}

/** 成功/失败后的下一状态（纯函数，便于钉住状态迁移） */
export function nextPhase(current: BootPhase, outcome: 'ok' | 'error'): BootPhase {
  if (outcome === 'ok') return 'done';
  // 已在 done 的后续事件不改变终态
  if (current === 'done') return 'done';
  return 'failed';
}
