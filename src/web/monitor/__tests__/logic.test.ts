import { describe, it, expect } from 'vitest';
import {
  evalLevel, inWindow, filterAlerts, groupMetrics, percentile, levelBadge,
  metricStatus, attentionFromMetrics, alertsFromMetrics, mergeAlerts,
} from '../logic.ts';
import { SEED_ALERTS, SEED_METRICS } from './fixtures.ts';
import type { MetricCard } from '../types.ts';

const NOW = new Date('2026-10-10T11:00:00Z').getTime();

describe('evalLevel / levelBadge', () => {
  it('级别透传与徽标', () => {
    const c: MetricCard = { group: '队列', metric: 'x', value: 1, threshold: '', level: 'warn', jump: '' };
    expect(evalLevel(c)).toBe('warn');
    expect(levelBadge('crit')).toBe('严重');
    expect(levelBadge('warn')).toBe('告警');
    expect(levelBadge('ok')).toBe('正常');
  });
});

describe('inWindow', () => {
  it('时间窗边界', () => {
    expect(inWindow('2026-10-10T10:30:00Z', '1h', NOW)).toBe(true);
    expect(inWindow('2026-10-10T09:00:00Z', '1h', NOW)).toBe(false);
    expect(inWindow('2026-10-10T09:00:00Z', '24h', NOW)).toBe(true);
  });
});

describe('filterAlerts（12.2 三维 AND）', () => {
  it('级别过滤', () => {
    expect(filterAlerts(SEED_ALERTS, { level: 'crit', window: '7d', agent: 'all' }, NOW).length).toBe(2);
  });
  it('Agent 过滤（all 广播条目保留）', () => {
    // coder-01 命中 2 条 + agent='all' 广播条 1 条
    expect(filterAlerts(SEED_ALERTS, { level: 'all', window: '7d', agent: 'coder-01' }, NOW).length).toBe(3);
  });
  it('组合过滤', () => {
    const r = filterAlerts(SEED_ALERTS, { level: 'crit', window: '1h', agent: 'all' }, NOW);
    expect(r.every((a) => a.level === 'crit')).toBe(true);
  });
});

describe('groupMetrics', () => {
  it('22 卡分 8 组（2026-11-24 精炼队列拆三卡），按设计稿顺序：检索 → 连接 → Agent → 后台 → 落盘 → 人工 → 采集 → 安全', () => {
    const g = groupMetrics(SEED_METRICS);
    expect(SEED_METRICS.length).toBe(22);
    expect(g.length).toBe(8);
    expect(g.map(([k]) => k)).toEqual([
      '检索性能(1h)', 'Agent 健康', 'Agent 使用(7d)', '队列', '冷存储', '人工审核', '采集与备份', '安全',
    ]);
    expect(g[0][0]).toBe('检索性能(1h)');
    expect(g[g.length - 1][0]).toBe('安全');
    expect(SEED_METRICS.some((m) => m.metric === '死信消息(24h)')).toBe(false);
    expect(SEED_METRICS.some((m) => m.metric === '精炼等待')).toBe(true);
  });
});

describe('指标状态与「需要关注」（不依赖 monitor_alert 生产源）', () => {
  const card = (over: Partial<MetricCard>): MetricCard => ({
    group: '队列', metric: 'x', value: 0, threshold: '>0 ⚠️', level: 'ok', jump: '', ...over,
  });

  it('状态人话：无样本=暂无数据，阈值命中=严重/告警，过滤与观察不冒充异常', () => {
    expect(metricStatus(card({ value: '未取数' }))).toEqual({ text: '暂无数据', cls: '' });
    expect(metricStatus(card({ level: 'crit' }))).toEqual({ text: '严重', cls: 'bad' });
    expect(metricStatus(card({ level: 'warn' }))).toEqual({ text: '告警', cls: 'warn' });
    expect(metricStatus(card({ metric: '质量门拦截(24h)' })).text).toBe('过滤');
    expect(metricStatus(card({ metric: 'MCP 调用(24h)' })).text).toBe('观察');
  });

  it('需要关注只收真实有值的 crit/warn；标题带当前值，目标按分组落到任务/裁决/安全', () => {
    const list = attentionFromMetrics([
      card({ metric: '精炼失败', value: 2, unit: '条', level: 'warn', group: '队列' }),
      card({ metric: '待裁决', value: 21, unit: '条', level: 'crit', group: '人工审核' }),
      card({ metric: '写入成功率', value: '未取数', level: 'ok', group: '冷存储' }),
      card({ metric: '哈希校验失败', value: '未取数', level: 'warn', group: '冷存储' }),
    ]);
    expect(list.map((a) => a.metric)).toEqual(['待裁决', '精炼失败']);
    expect(list[0].title).toContain('21条');
    expect(list[0].target).toBe('dispute');
    expect(list[1].target).toBe('tasks');
  });

  it('实时告警标记 live；与同文案历史告警合并时只留实时一条', () => {
    const live = alertsFromMetrics([card({ metric: '精炼失败', value: 2, unit: '条', level: 'warn' })], NOW);
    expect(live).toHaveLength(1);
    expect(live[0].live).toBe(true);
    expect(live[0].ts).toBe(new Date(NOW).toISOString());
    const history = [{ ...live[0], live: false, request_id: 'r1' }];
    expect(mergeAlerts(live, history)).toHaveLength(1);
    expect(mergeAlerts(live, history)[0].live).toBe(true);
  });
});

describe('percentile', () => {
  it('p95/p99 nearest-rank', () => {
    expect(percentile([1, 2, 3, 4, 5], 95)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
    expect(percentile([], 99)).toBe(0);
  });
});

describe('种子覆盖（12.1）', () => {
  it('含 crit 与 warn 样本', () => {
    expect(SEED_METRICS.some((m) => m.level === 'crit')).toBe(true);
    expect(SEED_METRICS.some((m) => m.level === 'warn')).toBe(true);
  });
  it('告警时间线含 request_id 与 memory_id', () => {
    expect(SEED_ALERTS.every((a) => a.request_id)).toBe(true);
    expect(SEED_ALERTS.some((a) => a.memory_id)).toBe(true);
  });
});
