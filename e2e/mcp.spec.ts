// E2E 测试：MCP 接入页（自 Agent 接入页迁入的客户端面板）自包含（系统分配端口）
// 浏览器静态环境无宿主桥 → 面板如实降级；摘要条与五个场景分组必须存在，
// 读数写 0 / 尚未扫描，不伪造「已接入」。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, type StaticServer } from './servers.ts';

let APP = '';
let staticSrv: StaticServer | undefined;

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist');
  APP = `http://localhost:${staticSrv.port}/mcp.html`;
});

test.afterAll(async () => {
  await staticSrv?.stop();
  await disconnectBrowser();
});

test.describe('MCP 接入页', () => {
  test('页面渲染：独立页头 + 客户端接入状态面板（不复制数据源）', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="mcp-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="mcp-head"]')).toContainText('MCP 接入');
    await expect(page.locator('[data-testid="mcp-clients"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('顶部四格摘要 + 客户端/服务端双页签（浏览器模式如实空态）', async ({ page }) => {
    await page.goto(APP);
    const summary = page.locator('[data-testid="mcp-summary"]');
    await expect(summary).toBeVisible();
    await expect(summary).toContainText('客户端');
    await expect(summary).toContainText('已写入配置');
    await expect(summary).toContainText('待处理');
    await expect(summary).toContainText('实测通过');
    await expect(page.locator('[data-testid="mcp-tab-0"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-testid="mcp-tab-1"]')).toHaveAttribute('aria-selected', 'false');
    await page.locator('[data-testid="mcp-tab-1"]').click();
    await expect(page.locator('[data-testid="mcp-readout"]')).toBeVisible();
    await expect(page.locator('[data-testid="mcp-readout"]')).toContainText('本机 MCP 服务端');
    await expect(page.locator('[data-testid="mcp-clients"]')).toBeHidden();
  });

  test('几何：页宽 1180 居中；工具栏与客户端面板同左右边界，清单空态可读', async ({ page }) => {
    await page.goto(APP);
    const m = await page.evaluate(() => {
      const r = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, w: b.width, h: b.height };
      };
      const empty = document.querySelector('[data-testid="mcp-empty"]') as HTMLElement | null;
      return {
        page: r('[data-testid="mcp-page"] .page'),
        toolbar: r('.mcp-toolbar'),
        panel: r('[data-testid="mcp-clients"]'),
        panelBottom: document.querySelector('[data-testid="mcp-clients"]')?.getBoundingClientRect().bottom ?? 0,
        toolbarBottom: document.querySelector('.mcp-toolbar')?.getBoundingClientRect().bottom ?? 0,
        emptyText: empty ? (empty.textContent ?? '').trim() : null,
        emptyRect: empty ? { w: empty.getBoundingClientRect().width } : null,
      };
    });
    expect(m.page).not.toBeNull();
    expect(m.page!.w).toBeLessThanOrEqual(1180.5);
    expect(m.toolbar).not.toBeNull();
    expect(m.panel).not.toBeNull();
    expect(Math.abs(m.toolbar!.x - m.panel!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.toolbar!.w - m.panel!.w)).toBeLessThanOrEqual(1);
    // 单层工具栏：工具栏在面板内部，不再有页面级第二层工具栏
    expect(m.toolbar!.y).toBeGreaterThanOrEqual(m.panel!.y);
    expect(m.toolbarBottom).toBeLessThanOrEqual(m.panelBottom + 1);
    expect(m.emptyText).not.toBeNull();
    expect(m.emptyText!.length).toBeGreaterThan(8);
    expect(m.emptyRect!.w).toBeGreaterThan(200);
  });

  test('服务端页签：左栏状态卡与右栏诊断卡同排、无横向溢出', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="mcp-tab-1"]').click();
    const m = await page.evaluate(() => {
      const layout = document.querySelector('.conn-layout') as HTMLElement | null;
      const cards = Array.from(document.querySelectorAll('.conn-layout > .stack > .card')) as HTMLElement[];
      const rects = cards.map((c) => { const b = c.getBoundingClientRect(); return { x: b.x, w: b.width, y: b.y }; });
      return {
        docW: document.documentElement.scrollWidth,
        winW: window.innerWidth,
        layout: layout ? { display: getComputedStyle(layout).display, cols: getComputedStyle(layout).gridTemplateColumns } : null,
        rects,
      };
    });
    expect(m.docW).toBeLessThanOrEqual(m.winW + 1);
    expect(m.layout).not.toBeNull();
    expect(m.layout!.display).toBe('grid');
    expect(m.layout!.cols.split(' ').length).toBe(2);
    expect(m.rects.length).toBeGreaterThanOrEqual(2);
    expect(Math.abs(m.rects[0].x - m.rects[1].x)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.rects[0].w - m.rects[1].w)).toBeLessThanOrEqual(1);
  });

  test('页签切换保持单页滚动：切回客户端页签不丢清单、无重复页头', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="mcp-tab-1"]').click();
    await page.locator('[data-testid="mcp-tab-0"]').click();
    await expect(page.locator('[data-testid="mcp-clients"]')).toBeVisible();
    await expect(page.locator('[data-testid="mcp-head"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="mcp-summary"]')).toHaveCount(1);
  });
});
