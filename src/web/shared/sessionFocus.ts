// 记忆页 → 会话交接页的深链（同源 iframe 共享 sessionStorage，避免把查询串塞进壳层 goto 协议）。
const KEY = 'memdesk.sessions.focus.v1';

export function focusSession(sessionId: string): void {
  try {
    if (sessionId) sessionStorage.setItem(KEY, sessionId);
  } catch {
    /* 隐私模式禁用存储时静默降级：仍会打开会话页，只是不自动选中 */
  }
}

/** 读取并清空，避免下次打开还停在上次的会话。 */
export function takeFocusedSession(): string {
  try {
    const v = sessionStorage.getItem(KEY) ?? '';
    if (v) sessionStorage.removeItem(KEY);
    return v;
  } catch {
    return '';
  }
}