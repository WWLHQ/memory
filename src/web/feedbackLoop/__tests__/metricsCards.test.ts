// 反馈看板「指标明细」版式契约（2026-12-06 用户要求：表格行 → 卡片网格，一行 5 张）
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/web/shared/p7FeedbackBoard.css'), 'utf8');

describe('反馈看板 · 指标明细卡片网格', () => {
  it('卡容器一行 5 张等宽（repeat(5, minmax(0,1fr))），窄屏降 3/2 列', () => {
    const grid = css.match(/\.metrics\.mcards\{[^}]*\}/)?.[0] ?? '';
    expect(grid).toContain('repeat(5,minmax(0,1fr))');
    expect(css).toContain('@media (max-width:820px){.metrics.mcards{grid-template-columns:repeat(3,minmax(0,1fr))}}');
    expect(css).toContain('@media (max-width:560px){.metrics.mcards{grid-template-columns:repeat(2,minmax(0,1fr))}}');
  });

  it('卡面结构：状态徽标右上、当前值大号、目标与质量同排；旧表格行选择器不残留', () => {
    expect(css).toContain('.fb-mcard .fmc-top .mt-status');
    expect(css).toContain('.fb-mcard .fmc-value');
    expect(css).toContain('.fb-mcard .fmc-meta');
    expect(css).not.toContain('.mt-head');
    expect(css).not.toContain('.mt-row');
    expect(css).not.toContain('.mt-item');
    expect(css).not.toContain('.mt-chev');
    // 依据仍可展开（点卡片就地展开，口径与数据源保留）
    expect(css).toContain('.fb-mcard.open .mt-detail{display:block}');
  });
});

describe('反馈看板 · 自动动作流水表宽度（2027-01-01 用户：右侧空白浪费）', () => {
  it('本页自带 .tbl 全宽规则：width:100% + 表头左对齐 + 长对象列可断行', () => {
    expect(css).toContain('.p7-page .tbl { width: 100%');
    expect(css).toContain('.p7-page .tbl th { text-align: left');
    expect(css).toContain('overflow-wrap: anywhere');
  });
});
