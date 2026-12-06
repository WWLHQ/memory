// 净化生长页版式契约（2026-12-06 用户两项：调度表列宽重分配；五维判重标签不再压字）
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/web/shared/p7Growth.css'), 'utf8');

describe('净化生长 · 调度策略表列宽', () => {
  it('主口径：下次到期 = 原 3/4（14%→10.5%）；宿主 = 原 2 倍（11%→22%）；六列合计 100%', () => {
    // 主口径 = 紧跟 table-layout:fixed 的那段（窄屏媒体查询另有回退宽度，单独断言）
    const mainBlock = css.slice(css.indexOf('.p7-page .sched-table{table-layout:fixed}'));
    const w = (n: number): string => mainBlock.match(new RegExp(`th:nth-child\\(${n}\\)\\{width:([\\d.]+%)\\}`))?.[1] ?? '';
    expect(w(4)).toBe('10.5%'); // 下次到期：14% × 3/4
    expect(w(5)).toBe('22%');   // 宿主：11% × 2
    const total = [1, 2, 3, 4, 5].reduce((s, n) => s + Number(w(n).replace('%', '')), 0) + 12; // 启用列 = 余量 12%
    expect(total).toBeCloseTo(100, 1);
    // 窄屏回退保留（宿主列隐藏、其余重排），不许被主口径覆盖掉
    expect(css).toContain('.p7-page .sched-table th:nth-child(5),.p7-page .sched-table td:nth-child(5){display:none}');
  });

  it('五维判重：标签列 128px 容下「LLM 裁决（llm_judge）」，不再压到条形图上', () => {
    const dim = css.match(/\.dim\{[^}]*\}/)?.[0] ?? '';
    expect(dim).toContain('grid-template-columns:128px minmax(0,1fr)');
    expect(css).toContain('.dim .dn{color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}');
  });
});
