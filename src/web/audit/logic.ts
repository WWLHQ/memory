// 审计日志页（REQ-006 / P11）纯逻辑层
// 全部为纯函数，便于单测覆盖（T2 验收）。
import type { AuditAction, AuditEntry, AuditFilter } from './types.ts';

/** 审计动作中文可读名（4.3 枚举可读化） */
export const ACTION_LABEL: Record<AuditAction, string> = {
  recall: '召回',
  write: '写入',
  verify: '核验',
  dispute: '争议',
  archive: '归档',
  ban: '封禁',
  merge: '合并',
  recall_skip: '召回跳过',
  recall_breach: '召回超支',
  rerank_on: '重排开启',
  rerank_fallback: '重排回退',
  cold_recall: '冷召回',
  mode_dispatch: '模式分流',
  mode_feedback: '模式反馈',
  dispatch_config_applied: '分流配置已生效',
  dispatch_config_fallback: '分流配置已回退',
  depth_guard: '深度守卫',
  conflict_arbitrated: '冲突仲裁',
  mode_fallback: '模式兜底',
  evidence_thin: '证据不足',
  graft: '层级嫁接',
  memory_op: '记忆操作',
  l0_view: 'L0 查阅',
  l0_auth_fail: 'L0 授权失败',
  l0_auth_request: 'L0 授权申请',
  l0_auth_grant: 'L0 授权发放',
  l0_auth_deny: 'L0 授权拒绝',
  l0_auth_revoke: 'L0 授权撤销',
  l0_auth_expire: 'L0 授权过期',
  security_change: '安全变更',
  agent_onboard: 'Agent 接入',
  agent_test: 'Agent 连通测试',
  agent_rotate: 'Agent 密钥轮换',
  agent_revoke: 'Agent 密钥吊销',
  auto_bind: 'Agent 自动绑定',
  unbound: 'Agent 撤销绑定',
  admin_read: '管理员数据读取',
  // 真实账本已出现的扩展动作
  agent_probe: 'Agent 探活',
  log_view: '日志查阅',
  mcp_call: 'MCP 调用',
  mcp_timing: 'MCP 耗时',
  schedule_run: '定时任务执行',
  filtered_l0_to_l1: 'L0 降层过滤',
  sync: '同步',
  reflect: '记忆反思',
  reflection_feedback: '反思反馈',
  lifecycle_op: '生命周期操作',
  param_save: '参数保存',
  growth_op: '生长操作',
  monitor_alert: '监控告警',
  login_fail: '登录失败',
  logout: '退出登录',
  personal_memory: '个人记忆操作',
  recall_feedback: '召回反馈',
  weight_update: '权重更新',
  weight_rollback: '权重回滚',
  insufficient_samples: '样本不足',
  gc: '垃圾回收',
  llm_proxy: '模型代理',
  llm_fallback: '模型回退',
  sync_fail: '同步失败',
  conflict_resolve: '冲突裁决',
  login: '登录',
  sync_up: '同步上传',
  sync_down: '同步下载',
  sync_reconcile: '同步核对',
  team_assign: '团队分配',
  audit_delete: '审计删除',
  weight_regression: '权重回归',
  weight_tuned: '权重已调',
  // 跨 Agent 共享投影（2026-12-07）
  share_read: '共享读取',
  share_write: '共享写入',
  share_export: '共享导出',
  share_import: '共享导入',
  share_conflict: '共享冲突',
  share_bootstrap: '共享引导',
  // ECHO-LOOP v2（2026-12-15）
  echo_receipt: '召回回执',
  echo_profile_decision: '能力档案判档',
  coverage_gap: '回执缺口',
  echo_utility_snapshot: '效用快照',
  echo_action: '自动动作',
};

const ACTION_CATEGORY: Partial<Record<AuditAction, string>> = {
  recall: 'memory', write: 'memory', verify: 'memory', dispute: 'memory', archive: 'memory', ban: 'memory', merge: 'memory', graft: 'memory', memory_op: 'memory', filtered_l0_to_l1: 'memory',
  recall_skip: 'recall', recall_breach: 'recall', cold_recall: 'recall', mode_dispatch: 'recall', mode_feedback: 'recall', evidence_thin: 'recall', depth_guard: 'recall', conflict_arbitrated: 'recall', rerank_on: 'recall', rerank_fallback: 'recall', dispatch_config_applied: 'recall', dispatch_config_fallback: 'recall', mode_fallback: 'recall',
  l0_view: 'security', l0_auth_fail: 'security', l0_auth_request: 'security', l0_auth_grant: 'security', l0_auth_deny: 'security', l0_auth_revoke: 'security', l0_auth_expire: 'security', security_change: 'security',
  agent_onboard: 'agent', agent_test: 'agent', agent_rotate: 'agent', agent_revoke: 'agent', auto_bind: 'agent', unbound: 'agent', agent_probe: 'agent',
  mcp_call: 'mcp', mcp_timing: 'mcp', log_view: 'log', schedule_run: 'schedule',
  admin_read: 'security', login: 'security', login_fail: 'security', logout: 'security',
  share_read: 'mcp', share_write: 'mcp', share_export: 'mcp', share_import: 'mcp', share_conflict: 'mcp',
  share_bootstrap: 'security',
  echo_receipt: 'recall', echo_profile_decision: 'recall', coverage_gap: 'recall',
  echo_utility_snapshot: 'memory', echo_action: 'memory',
};

/** 未知动作不显示英文原文；原文只放进 title，供排查 */
export function actionLabel(a: AuditAction | string): string {
  return ACTION_LABEL[a as AuditAction] ?? '未识别动作';
}

export function actionCategory(a: AuditAction | string): string {
  return ACTION_CATEGORY[a as AuditAction] ?? 'other';
}

const RESULT_LABELS: Record<string, string> = {
  ok: '成功', success: '成功', completed: '完成', done: '完成', active: '生效', granted: '已发放', issued: '已签发',
  denied: '拒绝', deny: '拒绝', fail: '失败', failed: '失败', error: '失败', '401': '未授权', '403': '未授权',
  blocked: '阻止', skip: '跳过', skipped: '跳过', fallback: '回退', partial: '部分成功', pending: '待处理',
  archived: '归档', deleted: '删除', locked: '锁定', revoked: '已撤销', expired: '已过期', warn: '告警', warning: '告警',
};

/** 结果码 → 中文；未识别的 Code 不把英文铺到界面，统一「其他」 */
export function resultLabel(raw?: string): string {
  if (!raw) return '';
  const key = raw.trim().toLowerCase();
  if (RESULT_LABELS[key]) return RESULT_LABELS[key];
  if (/[\u4e00-\u9fa5]/.test(raw)) return raw;
  return '其他';
}

export function resultTone(raw?: string): string {
  if (!raw) return '';
  if (/拒绝|失败|未授权|error|fail|denied|deny|401|403/i.test(raw)) return 'err';
  if (/阻止|跳过|回退|告警|blocked|skip|fallback|warn|partial/i.test(raw)) return 'warn';
  return 'ok';
}

const SOURCE_LABELS: Record<string, string> = {
  web: '网页端', api: '接口', kernel: '内核', mirror: '镜像', agent: 'Agent', desktop: '桌面端',
  collector: '采集器', auto: '自动分流', mcp: 'MCP', cli: '命令行', mobile: '移动端',
};

/**
 * 来源列：渠道中文名 + 真实 Agent 名（来源于哪个 Agent）。
 * 两者都真实存在时并列显示「渠道 · Agent」；缺哪个就不硬凑，都不明显示「未记录」。
 * 采集器前缀（collector:xxx）转成「采集器 · xxx」，不把英文内部名铺到界面。
 */
export function sourceLabel(e: AuditEntry): string {
  const raw = (e.source ?? '').trim();
  const key = raw.toLowerCase().split(':')[0];
  const channel = raw ? (SOURCE_LABELS[key] ?? SOURCE_LABELS[raw] ?? '') : '';
  const agent = (e.agent ?? '').trim();
  const agentText = agent
    ? (/^collector:/i.test(agent) ? `采集器 · ${agent.replace(/^collector:/i, '')}` : agent)
    : '';
  if (channel && agentText) {
    // 采集器前缀已含渠道名，避免「采集器 · 采集器 · xxx」重复
    if (agentText.startsWith('采集器') && channel === '采集器') return agentText;
    return `${channel} · ${agentText}`;
  }
  if (agentText) return agentText;
  if (channel) return channel;
  return '未记录';
}

const TYPE_LABELS: Record<string, string> = {
  memory: '记忆', recall: '召回', l0: 'L0', agent: 'Agent', policy: '策略', log: '日志', mcp: 'MCP', schedule: '任务',
};

export function resourceTypeLabel(type?: string): string {
  return type ? TYPE_LABELS[type] ?? '记录' : '记录';
}

export function objectText(e: AuditEntry): string {
  if (!e.resource_id) return '未记录';
  return `${resourceTypeLabel(e.resource_type)} · ${e.resource_id}`;
}

export const STATUS_LABEL: Record<string, string> = {
  active: '生效', archived: '归档', deleted: '删除', pending: '待处理', locked: '锁定',
};

export function statusLabel(v?: string): string {
  if (!v) return '';
  return STATUS_LABEL[v] ?? (/[\u4e00-\u9fa5]/.test(v) ? v : '其他');
}

/** 耗时：仅真实数字；缺失显示「未记录」 */
export function durationText(ms?: number): string {
  return typeof ms === 'number' && Number.isFinite(ms) ? `${ms} ms` : '未记录';
}

/** 审计时间统一固定 UTC+08:00（与日志页同口径，不跟随浏览器时区） */
export function auditStamp(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '未记录';
  return new Date(t + 8 * 3600_000).toISOString().slice(5, 19).replace('T', ' ');
}

export function auditClock(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '未记录';
  return new Date(t + 8 * 3600_000).toISOString().slice(11, 19);
}

export function auditRange(first?: string, last?: string): string {
  if (!first || !last) return '未记录';
  const a = auditStamp(first);
  const b = auditStamp(last);
  if (a === '未记录' || b === '未记录') return '未记录';
  return `${a.slice(0, 14)} → ${b.slice(0, 14)}`;
}

/** D4 深链支持的过滤字段（未列出的维度不解析，避免把未知参数当筛选） */
const INITIAL_FILTER_KEYS = ['action', 'enterprise_id', 'user_id', 'ip_address', 'device_info', 'request_id', 'agent', 'from', 'to'] as const;

/** D4：从 `?user_id=xxx&request_id=yyy&from=...` 解析审计页初始过滤 */
export function initialAuditFilter(search: string): AuditFilter {
  const p = new URLSearchParams(search);
  const out: Record<string, string> = {};
  for (const k of INITIAL_FILTER_KEYS) {
    const v = p.get(k);
    if (v) out[k] = v;
  }
  return out as AuditFilter;
}

/** D4：从 `?chain=<request_id>` 直接进入 request_id 链路视图 */
export function initialAuditChain(search: string): string | null {
  const v = new URLSearchParams(search).get('chain')?.trim();
  return v || null;
}

export function hasActiveFilter(f: AuditFilter): boolean {
  return Object.values(f).some((v) => typeof v === 'string' && v.trim() !== '');
}

/** 过滤（§P11 过滤栏各维，全部 AND） */
export function filterEntries(list: AuditEntry[], f: AuditFilter): AuditEntry[] {
  return list.filter((e) => {
    if (f.enterprise_id && e.enterprise_id !== f.enterprise_id) return false;
    if (f.user_id && e.user_id !== f.user_id) return false;
    if (f.ip_address && e.ip_address !== f.ip_address) return false;
    if (f.device_info && !e.device_info.includes(f.device_info)) return false;
    if (f.action && e.action !== f.action) return false;
    if (f.request_id && e.request_id !== f.request_id) return false;
    if (f.agent && (e.agent ?? '') !== f.agent) return false;
    if (f.from && e.created_at < localInputToIso(f.from)) return false;
    if (f.to && e.created_at > localInputToIso(f.to)) return false;
    return true;
  });
}

/** datetime-local（本地时间）→ ISO；解析失败则不参与过滤（不静默改变结果） */
export function localInputToIso(v: string): string {
  const t = Date.parse(v);
  return Number.isNaN(t) ? v : new Date(t).toISOString();
}

/** 链路追踪（18.2-E）：同一 request_id 全部行，按时间升序 */
export function chainByRequest(list: AuditEntry[], requestId: string): AuditEntry[] {
  return list
    .filter((e) => e.request_id === requestId)
    .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
}

function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 导出 CSV（4.3 全量字段） */
export function exportCsv(list: AuditEntry[]): string {
  const headers = [
    'created_at', 'action', 'resource_type', 'resource_id', 'old_status', 'new_status',
    'old_id', 'new_id', 'evidence_thin', 'request_id', 'payload_tokens',
    'pipeline_llm_tokens', 'enterprise_id', 'user_id', 'ip_address', 'device_info',
    'agent', 'result', 'source', 'duration_ms', 'note',
  ];
  const rows = list.map((e) =>
    headers.map((h) => csvCell((e as unknown as Record<string, unknown>)[h])).join(','),
  );
  return [headers.join(','), ...rows].join('\n');
}

/** 导出 JSON */
export function exportJson(list: AuditEntry[]): string {
  return JSON.stringify(list, null, 2);
}

export interface ChainStage {
  key: 'kernel' | 'rid' | 'quality' | 'mirror' | 'disk';
  label: string;
  value: string;
  /** 是否有真实证据；false 时页面只显示「未记录」，不补造节点 */
  evidence: boolean;
}

/**
 * 链路视图 5 段（18.2-E）：只连真实存在的事件。
 * 段位不补造——查不到对应动作/字段时 evidence=false，页面显示「未记录」。
 */
export function chainStages(rows: AuditEntry[]): ChainStage[] {
  const first = rows[0];
  const quality = rows.filter((e) => e.action === 'graft' || e.action === 'merge');
  const mirror = rows.filter((e) => (e.source ?? '').includes('mirror') || (e.action as string) === 'mirror');
  return [
    {
      key: 'kernel', label: '内核调用',
      value: first ? `${auditClock(first.created_at)} · ${actionLabel(first.action)} · ${objectText(first)}` : '未记录',
      evidence: !!first,
    },
    {
      key: 'rid', label: 'request_id',
      value: first?.request_id || '未记录',
      evidence: !!first?.request_id,
    },
    {
      key: 'quality', label: '质量门',
      value: quality.length ? `${quality.length} 行` : '未记录',
      evidence: quality.length > 0,
    },
    {
      key: 'mirror', label: '镜像上抛',
      value: mirror.length ? `${mirror.length} 行` : '未记录',
      evidence: mirror.length > 0,
    },
    {
      key: 'disk', label: '落盘（只追加）',
      value: rows.length ? `${rows.length} 行` : '未记录',
      evidence: rows.length > 0,
    },
  ];
}
