// 2026-12-06 用户要求「分组即栏、按组内卡片数降序」的独立验证：
// 用与生产夹具不同数量/顺序的自造数据直接渲染 MetricGrid，锁「列序 = 卡片数降序（同数按设计稿组序）」。
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MetricGrid } from '../MetricGrid.tsx';
import type { MetricCard } from '../types.ts';

const GROUPS = ['安全', '采集与备份', '人工审核', '队列', '冷存储', 'Agent 健康', 'Agent 使用(7d)', '检索性能(1h)'] as const;
// 自造数量：安全1 / 采集与备份2 / 人工审核3 / 队列4 / 冷存储2 / Agent 健康5 / Agent 使用1 / 检索性能6
const WANT: Record<string, number> = {
  '检索性能(1h)': 6, 'Agent 健康': 5, 队列: 4, 人工审核: 3, 冷存储: 2, 采集与备份: 2, 安全: 1, 'Agent 使用(7d)': 1,
};

function cards(): MetricCard[] {
  const out: MetricCard[] = [];
  let n = 0;
  // 故意按 GROUPS 顺序（数量乱序）生成，确保排序不是碰巧
  for (const g of GROUPS) {
    for (let i = 0; i < WANT[g]; i += 1) {
      out.push({ group: g, metric: `m${n += 1}`, value: n, threshold: '测试口径', level: 'ok', jump: '' });
    }
  }
  return out;
}

describe('MetricGrid 分组即栏 · 按卡片数降序', () => {
  it('列序 = 卡片数降序；同数（采集与备份2/冷存储2）按设计稿组序稳定排序', () => {
    render(<MetricGrid cards={cards()} />);
    const cols = [...document.querySelectorAll('[data-testid^="mgroup-"]')].map((el) => ({
      id: el.getAttribute('data-testid')!,
      count: Number(el.getAttribute('data-count')),
    }));
    expect(cols.map((c) => c.id)).toEqual([
      'mgroup-检索性能(1h)',   // 6
      'mgroup-Agent 健康',     // 5
      'mgroup-队列',           // 4
      'mgroup-人工审核',       // 3
      'mgroup-冷存储',         // 2（设计稿序在前）
      'mgroup-采集与备份',     // 2（设计稿序在后）
      'mgroup-Agent 使用(7d)', // 1（设计稿序在前）
      'mgroup-安全',           // 1
    ]);
    const counts = cols.map((c) => c.count);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts); // 严格非升序
  });
});
