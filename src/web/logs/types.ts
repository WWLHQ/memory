// 日志记录页（REQ-011 / P15）数据模型
// 规格：§1 数据模型 / §2.1 过滤 / §2.3 异常分类 / §2.4 L0 授权 / R-LOG1~8。

export type LogLevel = 'info' | 'warn' | 'error';
/** 端（19.10）；collector = 审计行无 form 时从 detail.source 兜底；unknown = 两者皆无 */
export type LogForm = 'desktop' | 'web' | 'mobile' | 'mac' | 'linux' | 'cli' | 'collector' | 'unknown';

/** 全动作枚举（4.3.1 全量子集，§0）；与内核 AuditAction 保持同一口径 */
export type LogAction =
  | 'recall' | 'write' | 'graft' | 'gc' | 'auto_bind' | 'unbound'
  | 'sync_up' | 'sync_down' | 'sync_fail' | 'sync_reconcile'
  | 'conflict_resolve' | 'llm_proxy' | 'llm_fallback'
  | 'l0_view' | 'l0_auth_fail' | 'l0_auth_request' | 'l0_auth_grant' | 'l0_auth_deny'
  | 'l0_auth_revoke' | 'l0_auth_expire' | 'security_change' | 'memory_op'
  | 'login' | 'team_assign'
  | 'mode_dispatch' | 'rerank_fallback' | 'audit_delete'
  // 真实账本里已存在、但旧页面没有中文标签/枚举的动作
  | 'mcp_call' | 'log_view' | 'agent_probe' | 'schedule_run'
  | 'sync' | 'reflect' | 'reflection_feedback' | 'lifecycle_op' | 'param_save' | 'growth_op'
  | 'agent_onboard' | 'agent_test' | 'agent_rotate' | 'agent_revoke' | 'monitor_alert'
  | 'login_fail' | 'logout' | 'personal_memory' | 'recall_feedback'
  | 'insufficient_samples' | 'weight_regression' | 'weight_tuned'
  | 'recall_breach' | 'cold_recall' | 'evidence_thin' | 'merge' | 'archive';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  form: LogForm;
  action: LogAction;
  agent?: string;
  /** 审计链主键（18.2-E）；缺失前端补 n/a（R-LOG2） */
  request_id: string;
  message: string;
  ref_audit?: string;
  /** 原始审计 detail（不再只认 detail.extra，否则真实账本 0 行可展开详情） */
  extra?: Record<string, unknown>;
}

/** 异常分类（§2.3） */
export type ErrorKind =
  | 'breaker_open' | 'sync_fail' | 'quota_exceed' | 'l0_decrypt_fail' | 'vector_error' | 'conflict_pending';

/** 过滤器（§2.1 六维） */
export interface LogFilter {
  level: 'all' | LogLevel;
  form: LogForm | 'all';
  actions: LogAction[];   // 空 = 全部
  window: '5min' | '1h' | '24h' | '7d';
  keyword: string;
  onlyAbnormal: boolean;
}

/** L0 授权状态（R-LOG3，会话级）；role=null 表示未登录/后端不可达 */
export interface L0State {
  role: 'admin' | 'member' | null;
  unlocked: boolean;
  failCount: number;
  lockedUntil: number | null;
}
