// 首页顶层间距契约（2026-12-06）：
// .hm-page 用 flex gap(10px) 统一各区块间距；「最近审计」曾额外写 margin-top:10px，
// 与 gap 叠加成 20px（唯一一处双倍间距）。本用例锁住「只靠 gap、显式 margin-top 为 0」。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/web/overview/homePage.css'), 'utf8');

describe('首页顶层间距', () => {
  it('容器只用 flex gap（10px），并清零顶层子元素外边距', () => {
    expect(css).toMatch(/\.hm-page \{[^}]*gap: 10px;/s);
    expect(css).toContain('.hm-page > * { margin-top: 0; margin-bottom: 0; }');
  });

  it('「最近审计」不再自带 margin-top（否则与 gap 叠加成 20px）', () => {
    const rule = css.match(/\.hm-page \.home-recent-audit \{[^}]*\}/)?.[0] ?? '';
    expect(rule).not.toBe('');
    expect(rule).toContain('margin-top: 0');
    expect(rule).not.toMatch(/margin-top: \d+px/);
  });

  it('列内相邻卡片同样只靠 gap：需要处理 / 近 1 小时召回 / 记忆层级 与最近审计间距一致（10px）', () => {
    // 基础 .card + .card{margin-top:10px} 会与 .af-stack 的 gap:10px 叠加成 20px，
    // 表现为「左栏三卡 20px、顶部最近审计 10px」的间距不一致。
    expect(css).toContain('.hm-page .ov-module .af-stack > .card + .card { margin-top: 0; }');
  });

  it('左栏卡片间距与右栏一致（只由 gap 决定），两栏同底边由 stretch 保证', () => {
    // 2026-12-06 用户二次反馈：space-between 把剩余高度摊进左栏间距里，左右不等距。
    // 判据：grid 两栏 stretch 到同一底边；左栏间距只由 gap(10px) 决定，禁止 space-between。
    const grid = css.match(/\.hm-page \.ov-module \{[^}]*\}/)?.[0] ?? '';
    expect(grid).toContain('align-items: stretch');
    expect(grid).not.toContain('align-items: start');
    const main = css.match(/\.hm-page \.home-main \{[^}]*\}/)?.[0] ?? '';
    expect(main).toContain('gap: 10px');
    expect(main).not.toContain('space-between');
    // 右栏同样只靠 gap(10px)，两栏间距口径一致
    const rail = css.match(/\.hm-page \.home-rail \{[^}]*\}/)?.[0] ?? '';
    expect(rail).toContain('gap: 10px');
    expect(rail).not.toContain('space-between');
  });

  it('图谱卡也不许被拉高：按原尺寸定高，剩余高度不再由任何卡片吸收', () => {
    // 2026-12-06 用户五次反馈：让 L1–L6 图谱卡吸收高度差同样是「把卡片拉高」，一并撤销。
    // 判据：末卡与图谱卡都必须 flex: 0 0 auto；图谱 SVG 不许放开 max-height。
    const grow = css.match(/\.hm-page \.home-main > \.card:last-child \{[^}]*\}/)?.[0] ?? '';
    expect(grow).not.toContain('flex: 1 1 auto');
    expect(css).not.toMatch(/\.hm-page \.home-main > \.card:last-child \{[^}]*flex:\s*1 1 auto/s);
    const graph = css.match(/\.hm-page \.home-main > \.ov-graph-card \{[^}]*\}/)?.[0] ?? '';
    expect(graph).toContain('flex: 0 0 auto');
    expect(graph).not.toContain('flex: 1 1 auto');
    // 最近审计已并入左栏：整宽约束改左栏宽、间距与其它卡一致（margin-top: 0，交给 gap）
    const recent = css.match(/\.hm-page \.home-recent-audit \{[^}]*\}/)?.[0] ?? '';
    expect(recent).toContain('margin-top: 0');
    expect(recent).toContain('width: 100%');
    expect(css).not.toMatch(/\.home-recent-audit[^{]*\{[^}]*calc\(100% - var\(--rail-w\)/s);
    const main = css.match(/\.hm-page \.home-main \{[^}]*\}/)?.[0] ?? '';
    expect(main).toContain('gap: 10px');
    expect(main).not.toContain('space-between');
  });
});
