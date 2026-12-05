// 监控仪表盘（REQ-006 / P6）纯逻辑层
import type { AlertItem, AttentionItem, AttentionTarget, MetricCard, MonitorFilter } from './types.ts';
import { monitorGroupText, monitorText, monitorValueText } from '../growth/recallLabels.ts';

/** 阈值判定（12.1）：warn 阈值表，返回 ok/warn/crit */
export function evalLevel(card: MetricCard): 'ok' | 'warn' | 'crit' {
  return card.level;
}

/** 时间窗过滤（12.2） */
export function inWindow(ts: string, window: MonitorFilter['window'], now = Date.now()): boolean {
  const ms = { '1h': 3600e3, '24h': 86400e3, '7d': 604800e3 }[window];
  return now - new Date(ts).getTime() <= ms;
}

/** 告警筛选：级别 + 时间窗 + 宿主 Agent（三维 AND） */
export function filterAlerts(list: AlertItem[], f: MonitorFilter, now = Date.now()): AlertItem[] {
  return list.filter((a) => {
    if (f.level !== 'all' && a.level !== f.level) return false;
    if (!inWindow(a.ts, f.window, now)) return false;
    if (f.agent !== 'all' && a.agent !== f.agent && a.agent !== 'all') return false;
    return true;
  });
}

/** 指标页分组展示顺序（设计稿：检索 → 连接 → Agent 使用 → 后台任务 → 落盘 → 人工 → 采集 → 安全） */
export const MONITOR_GROUP_ORDER = [
  '检索性能(1h)', 'Agent 健康', 'Agent 使用(7d)', '队列', '冷存储', '人工审核', '采集与备份', '安全',
] as const;

/** 指标卡按组聚合，按设计稿固定顺序返回；未知分组排最后 */
export function groupMetrics(cards: MetricCard[]): [string, MetricCard[]][] {
  const map = new Map<string, MetricCard[]>();
  for (const c of cards) {
    if (!map.has(c.group)) map.set(c.group, []);
    map.get(c.group)!.push(c);
  }
  const rank = new Map<string, number>(MONITOR_GROUP_ORDER.map((g, i) => [g, i]));
  return [...map.entries()].sort(([a], [b]) => (rank.get(a) ?? 99) - (rank.get(b) ?? 99));
}

/** 指标卡值位：真实值 + 真源单位；空样本统一「暂无数据」 */
export function metricValueLabel(c: MetricCard): string {
  if (c.value === '未取数' && !c.parts) return '暂无数据';
  if (c.value === '无极简') return '近 1 天没有极简检索';
  const unit = c.unit || monitorText(c.metric).unit || '';
  // 成功卡只报成功数，失败/等待各自有独立卡；skipped 放详情，不混进主值
  if (c.metric === '精炼成功' && c.parts) return `${c.parts.ok}${unit}`;
  return `${monitorValueText(c.value)}${unit}`;
}

/** 指标状态文案：设计稿要人话状态，不用裸 emoji */
export function metricStatus(c: MetricCard): { text: string; cls: '' | 'ok' | 'warn' | 'bad' } {
  if (c.value === '未取数' && !c.parts) return { text: '暂无数据', cls: '' };
  if (c.value === '无极简') return { text: '暂无数据', cls: '' };
  if (c.metric === '质量门拦截(24h)') return { text: '过滤', cls: '' };
  if (c.metric === 'MCP 调用(24h)') return { text: '观察', cls: '' };
  if (c.level === 'crit') return { text: '严重', cls: 'bad' };
  if (c.level === 'warn') return { text: '告警', cls: 'warn' };
  return { text: '正常', cls: 'ok' };
}

function targetFor(c: MetricCard): AttentionTarget {
  if (c.group === '队列') return 'tasks';
  if (c.group === '人工审核') return 'dispute';
  if (c.group === '安全') return 'security';
  if (c.group === 'Agent 健康' || c.group === '采集与备份' || c.group === '冷存储') return 'alerts';
  return 'metrics';
}

/** 总览「需要关注」：直接按当前指标级别聚合，不依赖 monitor_alert 是否有人写 */
export function attentionFromMetrics(cards: MetricCard[]): AttentionItem[] {
  const items = cards
    .filter((c) => c.level !== 'ok' && (c.value !== '未取数' || c.parts))
    .map((c) => {
      const t = monitorText(c.metric);
      const value = metricValueLabel(c);
      const target = targetFor(c);
      return {
        id: `metric:${c.metric}`,
        level: c.level === 'crit' ? 'crit' : 'warn',
        title: `${t.label} ${value}`,
        detail: `${monitorGroupText(c.group)} · 阈值 ${t.threshold}`,
        value,
        source: monitorGroupText(c.group),
        metric: c.metric,
        target,
        action: target === 'tasks' || target === 'dispute' ? '处理' : '查看',
      } satisfies AttentionItem;
    });
  return items.sort((a, b) => (a.level === b.level ? 0 : a.level === 'crit' ? -1 : 1));
}

/** 当前指标阈值派生告警；与历史 monitor_alert 合并展示，但标记 live，绝不冒充审计历史 */
export function alertsFromMetrics(cards: MetricCard[], now = Date.now()): AlertItem[] {
  return attentionFromMetrics(cards).map((a) => ({
    ts: new Date(now).toISOString(),
    level: a.level,
    message: a.title,
    source: a.source,
    detail: a.detail,
    agent: 'all',
    live: true,
    target: a.target,
  }));
}

/** 实时阈值告警在前，历史账本告警在后；同文案不重复显示 */
export function mergeAlerts(live: AlertItem[], history: AlertItem[]): AlertItem[] {
  const seen = new Set(live.map((a) => `${a.level}|${a.message}`));
  return [...live, ...history.filter((a) => !seen.has(`${a.level}|${a.message}`))];
}

/** p 分位数（检索性能卡，nearest-rank 简化） */
export function percentile(nums: number[], p: number): number {
  if (nums.length === 0) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

/** 告警级别文案（页面不再使用裸 emoji） */
export function levelBadge(l: 'ok' | 'warn' | 'crit'): string {
  return l === 'crit' ? '严重' : l === 'warn' ? '告警' : '正常';
}
