// 监控页总览「四卡一栅格」契约（2026-12-06）：
// 旧版是两个独立 .grid-2，两行高度各随内容，行边界与内部分隔线不齐。
// 这里同时锁 DOM（单个 .mon-cards 容器装 4 张卡）与样式（两列等宽 + 每行等高 + 页脚贴底），
// 只改一处而漏另一处时本用例必红。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { resetKernelForTests } from '../../kernel.ts';

vi.mock('../useMonitorReal.ts', async (orig) => {
  const actual = await orig<typeof import('../useMonitorReal.ts')>();
  return {
    ...actual,
    loadRealMonitorData: vi.fn().mockResolvedValue({
      available: true, memCount: 1, auditCount: 1,
      metrics: [], alerts: [], operations: [], operationEntries: [],
    }),
  };
});

const { MonitorPage } = await import('../MonitorPage.tsx');

const themeCss = readFileSync(join(process.cwd(), 'src/web/monitor/theme.css'), 'utf8');

describe('监控页总览四卡对齐契约', () => {
  it('DOM：四张总览卡同属一个 .mon-cards 栅格，不再拆成两个 .grid-2', async () => {
    resetKernelForTests();
    render(<MonitorPage />);
    await waitFor(() => expect(screen.getByTestId('monitor-page')).toBeInTheDocument());
    const grid = document.querySelector('.mon-page .mon-cards');
    expect(grid).toBeTruthy();
    const cards = [...grid!.querySelectorAll(':scope > .card')];
    expect(cards).toHaveLength(4);
    expect(cards.map((c) => c.querySelector('h2')?.textContent)).toEqual([
      '需要关注', '近 24 小时召回', '最近告警', '后台任务',
    ]);
    // 旧容器必须消失（否则两套布局并存，行高又各随内容）
    expect(document.querySelector('.mon-page .grid-2')).toBeNull();
  });

  it('样式：两列等宽 + 每行等高 + 卡片纵向 flex、页脚贴底', () => {
    const block = themeCss.slice(themeCss.indexOf('.mon-page .mon-cards'), themeCss.indexOf('.task-kpi '));
    expect(block).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
    expect(block).toContain('grid-auto-rows: 1fr');
    expect(block).toContain('display: flex');
    expect(block).toContain('flex-direction: column');
    expect(block).toContain('.card-ft { margin-top: auto; }');
  });

  it('栅格内相邻卡片清零 margin-top（否则第 2/3/4 张卡顶边被压低 10px，「需要关注」与「近 24 小时召回」不等高）', () => {
    expect(themeCss).toContain('.mon-page .mon-cards > .card + .card { margin-top: 0; }');
  });
});
