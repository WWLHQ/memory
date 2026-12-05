// 监控仪表盘（REQ-006 / P6）数据模型
// 规格：12.1 指标卡（阈值/级别/跳转）+ 12.2 告警时间线。

export type AlertLevel = 'ok' | 'warn' | 'crit';

/** 指标卡（12.1 全量 20 项，分 8 组；2026-11-15 用户批准删「死信」卡，同批新增 7 张真实信号卡） */
export interface MetricCard {
  group: 'Agent 健康' | '队列' | '冷存储' | '人工审核' | '检索性能(1h)' | 'Agent 使用(7d)' | '采集与备份' | '安全';
  metric: string;
  /** 当前值（数值或状态串，如 OPEN） */
  value: number | string;
  unit?: string;
  /** 精炼队列卡专用：三项真实计数（来自主进程补炼队列，无真源时整个字段缺失） */
  parts?: { ok: number; failed: number; waiting: number; skipped: number };
  /** 阈值描述文案 */
  threshold: string;
  level: AlertLevel;
  /** 跳转目标（P10/P7/P1/5.3/5.4 占位） */
  jump: string;
}

export type AttentionTarget = 'metrics' | 'alerts' | 'tasks' | 'security' | 'dispute';

/** 总览「需要关注」条目：只由当前指标阈值派生，不依赖告警审计 */
export interface AttentionItem {
  id: string;
  level: Exclude<AlertLevel, 'ok'>;
  title: string;
  detail: string;
  value: string;
  source: string;
  metric: string;
  target: AttentionTarget;
  action: '查看' | '处理';
}

/** 告警时间线条目 */
export interface AlertItem {
  ts: string;
  level: Exclude<AlertLevel, 'ok'>;
  message: string;
  request_id?: string;
  memory_id?: string;
  agent?: string;
  /** 人话来源（如「后台任务」「安全」）；历史账本缺字段时页面回退「告警审计」 */
  source?: string;
  /** 一句补充，如阈值 / 恢复情况；不承载内部键 */
  detail?: string;
  /** true = 当前指标阈值实时派生，不是账本历史告警 */
  live?: boolean;
  /** 实时告警的站内去向 */
  target?: 'metrics' | 'alerts' | 'tasks' | 'security' | 'dispute';
}

/** 筛选（12.2）：级别/时间窗/宿主 Agent */
export interface MonitorFilter {
  level: 'all' | 'warn' | 'crit';
  window: '1h' | '24h' | '7d';
  agent: string;
}
