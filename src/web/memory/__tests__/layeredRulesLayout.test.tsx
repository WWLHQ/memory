// 层级管理「规则」页布局契约（2026-12-06 用户要求）：
// ① 层阈值与层规格必须在同一行、等宽（旧版 cols-2 是 1.16fr/.84fr 不等宽 + 层规格整行）；
// ② L0 安全整行拉宽（跨两列），内部 6 张小卡同排一行（旧版 2 列 3 行，卡片被挤窄）；
// ③ 同行相邻卡片必须清零 margin-top（基础 .card+.card=10px 会把右卡顶边压低 10px）。
// 三条分别锁 DOM 与 CSS，只改一处会红。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MemoryLayeredPage } from '../MemoryLayeredPage.tsx';

const css = readFileSync(join(process.cwd(), 'src/web/memory/layeredPage.css'), 'utf8');

describe('层级管理 · 规则页布局', () => {
  it('DOM：层阈值与层规格同属 .rules-row；L0 安全是整行独立卡，内含 6 张小卡', async () => {
    render(<MemoryLayeredPage />);
    await waitFor(() => expect(screen.getByTestId('layered-tab-rules')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('layered-tab-rules'));
    await waitFor(() => expect(screen.getByTestId('layered-rules')).toBeInTheDocument());

    const row = document.querySelector('.layered-page .rules-row');
    expect(row).toBeTruthy();
    const rowTitles = [...row!.querySelectorAll(':scope > .card > .card-hd h2')].map((h) => h.textContent);
    expect(rowTitles).toEqual(['层阈值', '层规格']);

    const l0 = document.querySelector('.layered-page .rules-l0');
    expect(l0).toBeTruthy();
    expect(l0!.querySelector('.card-hd h2')?.textContent).toBe('L0 安全');
    // 6 张小卡（AES-256 / 密钥 / 空闲上锁 / 失败锁定 / 写审计 / 不参与检索），不再折成 2 列 3 行
    expect(l0!.querySelectorAll('.safety > div')).toHaveLength(6);
    // 位置：L0 安全跟在同一行两卡之后，而不是原来的右栏
    expect(row!.nextElementSibling).toBe(l0);
  });

  it('CSS：两卡等宽 + 相邻卡清零 margin-top + L0 六列一排', () => {
    const rowRule = css.match(/\.layered-page \.rules-row \{[^}]*\}/)?.[0] ?? '';
    expect(rowRule).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
    expect(css).toContain('.layered-page .rules-row > .card + .card { margin-top: 0; }');
    const safetyRule = css.match(/\.layered-page \.rules-l0 \.safety \{[^}]*\}/)?.[0] ?? '';
    expect(safetyRule).toContain('repeat(6, minmax(0, 1fr))');
  });
});
