// 日志页展示标签（规格常量）。日志数据真相 = 内核审计账本，无演示日志。
// 约束：账本里出现的动作必须有中文标签，页面不得露出英文动作名。
export const ACTION_LABEL: Record<string, string> = {
  recall: '召回', write: '写入', graft: '层级嫁接', gc: '清理归档', memory_op: '记忆操作',
  sync: '同步', sync_up: '同步上行', sync_down: '同步下行', sync_fail: '同步失败', sync_reconcile: '同步对账',
  auto_bind: 'Agent 绑定', unbound: 'Agent 解绑', login: '登录', login_fail: '登录失败', logout: '退出登录',
  team_assign: '团队分配', llm_proxy: 'LLM 代理', llm_fallback: 'LLM 回退',
  mcp_timing: '召回分段耗时', mcp_call: 'MCP 调用',
  echo_receipt: '召回回执', echo_profile_decision: '能力档案判档', coverage_gap: '回执缺口',
  echo_utility_snapshot: '效用快照', echo_action: '自动动作',
  conflict_resolve: '冲突裁决', conflict_arbitrated: '冲突仲裁',
  mode_dispatch: '模式分流', mode_feedback: '模式反馈',
  dispatch_config_applied: '分流配置已生效', dispatch_config_fallback: '分流配置已回退',
  depth_guard: '深度守卫', rerank_fallback: '重排回退',
  l0_view: 'L0 查阅', l0_auth_fail: 'L0 授权失败', l0_auth_request: 'L0 查阅申请',
  l0_auth_grant: 'L0 授权发放', l0_auth_deny: 'L0 申请拒绝', l0_auth_revoke: 'L0 授权撤销',
  l0_auth_expire: 'L0 授权过期', security_change: '安全变更', audit_delete: '审计删除',
  reflect: '记忆反思', reflection_feedback: '反思反馈', lifecycle_op: '生命周期操作',
  param_save: '参数保存', growth_op: '净化生长',
  agent_onboard: 'Agent 接入', agent_test: 'Agent 测试', agent_rotate: '密钥轮换',
  agent_revoke: 'Agent 撤销', agent_probe: 'Agent 探测', monitor_alert: '监控告警',
  schedule_run: '定时任务', log_view: '日志查阅',
  personal_memory: '个人记忆', recall_feedback: '召回反馈', recall_breach: '召回越界',
  cold_recall: '冷召回', evidence_thin: '证据不足', merge: '合并', archive: '归档',
  insufficient_samples: '样本不足', weight_regression: '判重回归', weight_tuned: '权重调优',
};

export const FORM_LABEL: Record<string, string> = {
  desktop: '桌面', web: '网页', mobile: '移动', mac: 'macOS', linux: 'Linux', cli: '命令行',
  collector: '采集器', unknown: '未记录',
};

export const LEVEL_LABEL: Record<string, string> = {
  info: '信息', warn: '警告', error: '错误',
};

/** 动作分类（仅用于行内小色点，不改变动作语义） */
export type ActionCategory = 'memory' | 'recall' | 'sync' | 'security' | 'model';

export const ACTION_CATEGORY: Record<string, ActionCategory> = {
  recall: 'recall', write: 'memory', graft: 'memory', gc: 'memory', memory_op: 'memory',
  personal_memory: 'memory', merge: 'memory', archive: 'memory',
  mode_dispatch: 'recall', mode_feedback: 'recall', rerank_fallback: 'recall',
  conflict_resolve: 'recall', conflict_arbitrated: 'recall', depth_guard: 'recall',
  dispatch_config_applied: 'recall', dispatch_config_fallback: 'recall',
  mcp_timing: 'recall', recall_feedback: 'recall', recall_breach: 'recall',
  echo_receipt: 'recall', echo_profile_decision: 'recall', coverage_gap: 'recall',
  echo_utility_snapshot: 'recall', echo_action: 'recall',
  cold_recall: 'recall', evidence_thin: 'recall', reflect: 'recall', reflection_feedback: 'recall',
  sync: 'sync', sync_up: 'sync', sync_down: 'sync', sync_fail: 'sync', sync_reconcile: 'sync',
  auto_bind: 'sync', unbound: 'sync', mcp_call: 'sync', log_view: 'sync', schedule_run: 'sync',
  agent_onboard: 'sync', agent_test: 'sync', agent_rotate: 'sync', agent_revoke: 'sync',
  agent_probe: 'security', monitor_alert: 'security',
  l0_view: 'security', l0_auth_fail: 'security', l0_auth_request: 'security',
  l0_auth_grant: 'security', l0_auth_deny: 'security', l0_auth_revoke: 'security',
  l0_auth_expire: 'security', security_change: 'security', audit_delete: 'security',
  login: 'model', login_fail: 'model', logout: 'model', team_assign: 'model',
  llm_proxy: 'model', llm_fallback: 'model', param_save: 'model', growth_op: 'model',
  lifecycle_op: 'model', insufficient_samples: 'model', weight_regression: 'model', weight_tuned: 'model',
};

export function actionCategory(action: string): ActionCategory {
  return ACTION_CATEGORY[action] ?? 'sync';
}

/** 动作筛选分组（真实账本动作都在组内，避免漏筛） */
export const ACTION_GROUPS: { name: string; items: string[] }[] = [
  { name: '记忆', items: ['recall', 'write', 'graft', 'gc', 'memory_op', 'personal_memory', 'merge', 'archive'] },
  {
    name: '召回与分流',
    items: [
      'mode_dispatch', 'mode_feedback', 'rerank_fallback', 'conflict_resolve', 'conflict_arbitrated',
      'dispatch_config_applied', 'dispatch_config_fallback', 'depth_guard', 'mcp_timing',
      'recall_feedback', 'recall_breach', 'cold_recall', 'evidence_thin', 'reflect', 'reflection_feedback',
    ],
  },
  {
    name: '同步与连接',
    items: [
      'sync', 'sync_up', 'sync_down', 'sync_fail', 'sync_reconcile', 'auto_bind', 'unbound',
      'agent_onboard', 'agent_test', 'agent_rotate', 'agent_revoke', 'mcp_call', 'log_view',
      'schedule_run', 'agent_probe',
    ],
  },
  {
    name: 'L0 与安全',
    items: [
      'l0_view', 'l0_auth_fail', 'l0_auth_request', 'l0_auth_grant', 'l0_auth_deny',
      'l0_auth_revoke', 'l0_auth_expire', 'security_change', 'audit_delete', 'monitor_alert',
    ],
  },
  {
    name: '身份与模型',
    items: [
      'login', 'login_fail', 'logout', 'team_assign', 'llm_proxy', 'llm_fallback',
      'param_save', 'growth_op', 'lifecycle_op', 'insufficient_samples', 'weight_regression', 'weight_tuned',
    ],
  },
];
