// 日志记录页（REQ-011 / P15）纯逻辑层
// R-LOG1 error 恒置顶 / R-LOG2 缺审计链补 n/a / R-LOG3 L0 授权 / R-LOG8 审计删除需 Admin。
import type { ErrorKind, L0State, LogEntry, LogFilter } from './types.ts';

const WINDOW_MS: Record<LogFilter['window'], number> = {
  '5min': 5 * 60e3, '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3,
};

/** R-LOG2：每条日志必带 request_id，缺失补 `n/a` 并标记告警 */
export function ensureRequestId(list: LogEntry[]): { fixed: LogEntry[]; missing: number } {
  let missing = 0;
  const fixed = list.map((l) => {
    if (!l.request_id) {
      missing += 1;
      return { ...l, request_id: 'n/a' };
    }
    return l;
  });
  return { fixed, missing };
}

/** error 分类（§2.3）：真实账本错误码/动作/原因都可判别，不能只认 extra.kind。 */
export function classifyError(l: LogEntry): ErrorKind | null {
  if (l.level !== 'error') return null;
  const extra = l.extra ?? {};
  const text = [
    l.action, l.message, extra.kind, extra.error, extra.reason, extra.status, extra.code,
  ].map((v) => String(v ?? '')).join(' ').toLowerCase();
  if (/熔断|breaker|circuit|e_breaker/.test(text)) return 'breaker_open';
  if (/l0|解密|decrypt|e_auth_l0|e_l0_/.test(text)) return 'l0_decrypt_fail';
  if (/向量|vector|embed|onnx|e_vector/.test(text)) return 'vector_error';
  if (/额度|quota|rate.?limit|429|token.*(limit|budget)|e_quota/.test(text)) return 'quota_exceed';
  if (/同步|sync|对账|hash.?mismatch|e_sync/.test(text)) return 'sync_fail';
  if (/冲突|conflict|裁决|pending/.test(text)) return 'conflict_pending';
  return null;
}

/** 异常聚合（§2.3）：按类型分组 + 处置入口 */
export const ERROR_TARGET: Record<ErrorKind, string> = {
  breaker_open: 'Agent 接入页',
  sync_fail: '重试同步',
  quota_exceed: '大模型配置',
  l0_decrypt_fail: '重新授权',
  vector_error: '回退 JS 实现',
  conflict_pending: 'P8 冲突裁决页',
};

export interface ErrorTargetRoute {
  /** 真实页面入口（与 overview/Overview.tsx 的 VIEWS 同源，全小写）；null = 本版本没有对应处置页 */
  href: string | null;
  /** 无跳转时的诚实说明：告诉用户本版本能做什么，绝不假装存在处置页 */
  note: string | null;
}

/**
 * 阶段5-B：处置入口接真。
 * 旧实现把 6 类异常一律交给一个假的跳转提示 toast，既不跳转也不说明。
 * 现在三类有真实落地页面 → 渲染真链接；三类确实没有对应页面 → 只给可执行说明，不伪造跳转。
 */
export const ERROR_TARGET_ROUTE: Record<ErrorKind, ErrorTargetRoute> = {
  breaker_open: { href: '/agentonboard.html', note: null },
  sync_fail: { href: null, note: '同步引擎已实现但未接入内核 API，本版本无对应处置页' },
  quota_exceed: { href: '/models.html', note: null },
  l0_decrypt_fail: { href: null, note: '请在本页「L0 授权」卡片重新解锁' },
  vector_error: { href: null, note: '自动回退 JS 实现，无处置页' },
  conflict_pending: { href: '/dispute.html', note: null },
};

export interface ErrorAggrItem {
  kind: ErrorKind;
  count: number;
  target: string;
  href: string | null;
  note: string | null;
}

export function aggrErrors(list: LogEntry[]): ErrorAggrItem[] {
  const map = new Map<ErrorKind, number>();
  for (const l of list) {
    const k = classifyError(l);
    if (k) map.set(k, (map.get(k) ?? 0) + 1);
  }
  return [...map.entries()].map(([kind, count]) => ({
    kind,
    count,
    target: ERROR_TARGET[kind],
    href: ERROR_TARGET_ROUTE[kind].href,
    note: ERROR_TARGET_ROUTE[kind].note,
  }));
}

/** 定稿 6 类全量聚合：计数为 0 的分类也保留（页面标 0× 而不是隐藏），样本范围由调用方如实标注。 */
export function aggrErrorsAll(list: LogEntry[]): ErrorAggrItem[] {
  const map = new Map<ErrorKind, number>();
  for (const l of list) {
    const k = classifyError(l);
    if (k) map.set(k, (map.get(k) ?? 0) + 1);
  }
  return (Object.keys(ERROR_TARGET) as ErrorKind[]).map((kind) => ({
    kind,
    count: map.get(kind) ?? 0,
    target: ERROR_TARGET[kind],
    href: ERROR_TARGET_ROUTE[kind].href,
    note: ERROR_TARGET_ROUTE[kind].note,
  }));
}

/** 当前样本里 level=error 但未归入 6 类的条数（如实标注，不硬塞进某一类） */
export function unclassifiedErrors(list: LogEntry[]): number {
  return list.filter((l) => l.level === 'error' && classifyError(l) === null).length;
}

/** R-LOG1 + §2.1：过滤六维 AND，error 恒置顶（不被时间窗过滤掉），同级 ts 倒序 */
export function filterLogs(list: LogEntry[], f: LogFilter, now = Date.now()): LogEntry[] {
  const errors = list.filter((l) => l.level === 'error');
  const others = list.filter((l) => l.level !== 'error');
  const byLevel = (arr: LogEntry[]) =>
    arr.filter((l) => {
      if (f.level !== 'all' && l.level !== f.level) return false;
      if (f.form !== 'all' && l.form !== f.form) return false;
      if (f.actions.length > 0 && !f.actions.includes(l.action)) return false;
      if (f.onlyAbnormal && l.level === 'info') return false;
      const kw = f.keyword.trim().toLowerCase();
      if (kw && !`${l.request_id} ${l.message} ${l.agent ?? ''}`.toLowerCase().includes(kw)) return false;
      return true;
    });
  const sortTs = (arr: LogEntry[]) => [...arr].sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());
  // error 独立通道：仅异常=只看 error+warn；关键词等过滤仍适用，但 error 不受时间窗限制（R-LOG1）
  const keptErrors = byLevel(errors).filter((l) => {
    const kw = f.keyword.trim().toLowerCase();
    if (kw && !`${l.request_id} ${l.message} ${l.agent ?? ''}`.toLowerCase().includes(kw)) return false;
    if (f.form !== 'all' && l.form !== f.form) return false;
    if (f.actions.length > 0 && !f.actions.includes(l.action)) return false;
    return true;
  });
  const keptOthers = byLevel(others).filter((l) => {
    const age = now - new Date(l.ts).getTime();
    return age <= WINDOW_MS[f.window];
  });
  return [...sortTs(keptErrors), ...sortTs(keptOthers)];
}

/** R-LOG3：L0 授权。密码校验由内核完成（crypto GCM 认证，绝不在页面硬编码口令）；
 *  页面只负责角色门禁、失败累计与锁定策略。 */
export const L0_MAX_FAIL = 5;
export const L0_LOCK_MS = 15 * 60e3;
export const L0_MIN_LEN = 8;

/** 预检：未登录 / 成员缺授权 / 锁定中 → 直接拒绝，不进入密码校验。
 *  成员凭管理员发放的 grant_id + 一次性授权密码查阅（§4.4.2）。 */
export function l0Precheck(state: L0State, now = Date.now(), grantId?: string): { blocked: boolean; message: string } {
  if (state.role === null) return { blocked: true, message: '未登录：L0 查阅需管理员或已授权账号（登录后生效）' };
  if (state.role === 'member' && !grantId?.trim()) {
    return { blocked: true, message: '普通成员：请先提交查阅申请，并用管理员发放的 grant_id + 一次性密码查阅' };
  }
  if (state.lockedUntil && now < state.lockedUntil) {
    const min = Math.ceil((state.lockedUntil - now) / 60e3);
    return { blocked: true, message: `已锁定（l0_auth_fail），剩余 ${min} 分钟` };
  }
  return { blocked: false, message: '' };
}

/** 记账：verified 由内核 browse 结果决定（对密码解开 = true） */
export function l0Record(state: L0State, verified: boolean, now = Date.now()): { state: L0State; ok: boolean; message: string } {
  if (verified) {
    return { state: { ...state, unlocked: true, failCount: 0, lockedUntil: null }, ok: true, message: '已解锁（本次会话有效，l0_view 已记审计）' };
  }
  const failCount = state.failCount + 1;
  if (failCount >= L0_MAX_FAIL) {
    return {
      state: { ...state, failCount, lockedUntil: now + L0_LOCK_MS },
      ok: false,
      message: `密码错误，已记审计；连续 ${L0_MAX_FAIL} 次锁定 15 分钟`,
    };
  }
  return { state: { ...state, failCount }, ok: false, message: '密码错误，已记审计' };
}

/** R-LOG8：审计删除仅 Admin + 二次确认 + 写 audit_delete（不可无痕） */
export function canDeleteAudit(role: 'admin' | 'member', confirmed: boolean): { allowed: boolean; reason: string } {
  if (role !== 'admin') return { allowed: false, reason: '普通用户无删除权限（R-LOG8）' };
  if (!confirmed) return { allowed: false, reason: '需二次确认' };
  return { allowed: true, reason: '将写审计 action=audit_delete（记录删除者/时间/范围，不可无痕）' };
}
