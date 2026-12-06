// 生命周期页「衰减规则」版式契约（2026-12-06 用户要求）：
// 「温度分布」与「口径」必须同一行、等宽、等高。
// 判据全部落在 CSS 文本上：jsdom 没有排版引擎，只能锁规则本身（旧版沿用共享 .cols-2
// 的 1.16fr / .84fr，两列不等宽；口径卡内容更短，高度也不等）。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/web/lifecycle/lifecyclePage.css'), 'utf8');

const decayRule = (selector: string): string =>
  css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{[^}]*\\}`))?.[0] ?? '';

describe('生命周期 · 衰减规则两卡并排等宽等高', () => {
  it('本页衰减面板的两列改为各 1fr（不再用共享的 1.16fr / .84fr，且必须显式 display:grid）', () => {
    const rule = decayRule('.lifecycle7-page [data-testid="lifecycle-decay"] .cols-2');
    expect(rule).not.toBe('');
    expect(rule).toContain('display: grid');
    expect(rule).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
  });

  it('两卡纵向 flex + 页脚贴底 → 同行卡片高度拉齐（口径卡不再比温度分布矮）', () => {
    const card = decayRule('.lifecycle7-page [data-testid="lifecycle-decay"] .cols-2 > .card');
    expect(card).toContain('display: flex');
    expect(card).toContain('flex-direction: column');
    const foot = decayRule('.lifecycle7-page [data-testid="lifecycle-decay"] .cols-2 > .card > .pipe-foot');
    expect(foot).toContain('margin-top: auto');
  });
});
