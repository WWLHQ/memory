// 审计事件广播的纯函数真源（E6 收尾）：主进程包装 storage.appendAudit 后，
// 只对侧栏关注的 9 类动作生成 {action, request_id, ts} 载荷（不含 detail/正文）。
// 单独成文件是为了让白名单与载荷可单测，避免「改了白名单忘了广播」或广播带隐私字段。
export const AUDIT_TICK_ACTIONS = [
  'recall', 'echo_receipt', 'coverage_gap', 'echo_state', 'echo_action',
  'auto_feedback_decision', 'reflection_feedback', 'echo_profile_card', 'sleep_cycle',
] as const;

export interface AuditTickPayload {
  action: string;
  request_id: string;
  ts: number;
}

/** 命中白名单 → 返回最小载荷；非关注动作 → null（调用方直接跳过） */
export function buildAuditTickPayload(
  record: { action: string; request_id?: string; ts?: number }, now = Date.now(),
): AuditTickPayload | null {
  if (!(AUDIT_TICK_ACTIONS as readonly string[]).includes(record.action)) return null;
  return {
    action: record.action,
    request_id: typeof record.request_id === 'string' ? record.request_id : '',
    ts: typeof record.ts === 'number' ? record.ts : now,
  };
}

/**
 * 把一次审计广播给所有窗口：非白名单不发送；单个窗口 send 抛错（已销毁）不影响其它窗口。
 * 返回本次是否真的广播（供测试与调用方判断）。
 */
export function broadcastAuditTick(
  record: { action: string; request_id?: string; ts?: number },
  windows: ReadonlyArray<{ send: (channel: string, payload: AuditTickPayload) => void }>,
  channel: string,
  now = Date.now(),
): boolean {
  const payload = buildAuditTickPayload(record, now);
  if (!payload) return false;
  for (const win of windows) {
    try { win.send(channel, payload); } catch { /* 窗口已销毁：跳过 */ }
  }
  return true;
}
