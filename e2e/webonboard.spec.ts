// E2E 测试：网页端接入页（自动采集 + 自带插件导出卡）自包含（系统分配端口）
// 浏览器静态环境没有主进程隐藏浏览器/落盘通道 → 自动采集如实显示「不可用」，
// 摘要条与场景分组必须存在且不伪造「已就绪」；导出卡原样保留。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, type StaticServer } from './servers.ts';

let APP = '';
let staticSrv: StaticServer | undefined;

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist');
  APP = `http://localhost:${staticSrv.port}/webonboard.html`;
});

test.afterAll(async () => {
  await staticSrv?.stop();
  await disconnectBrowser();
});

test.describe('网页端接入页', () => {
  test('页面渲染：自动采集卡 + 导出卡（浏览器模式如实降级）', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="webonboard-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="webonboard-head"]')).toContainText('网页端接入');
    await expect(page.locator('[data-testid="webonboard-page"]')).toContainText('自动采集');
    expect(errors).toEqual([]);
  });

  test('设计稿骨架：四格摘要 + 自动采集/站点/导入/导出四页签（不可用如实降级）', async ({ page }) => {
    await page.goto(APP);
    const summary = page.locator('[data-testid="webonboard-summary"]');
    await expect(summary).toBeVisible();
    await expect(summary).toContainText('启用站点');
    await expect(summary).toContainText('正常');
    await expect(summary).toContainText('需登录');
    await expect(summary).toContainText('本轮新导出文件');
    await expect(summary).toContainText('不可用');
    await expect(page.locator('[data-testid="webonboard-tab-0"]')).toHaveAttribute('aria-selected', 'true');
    // 浏览器静态环境无主进程通道：自动采集如实降级，不伪造采集卡片/读数
    await expect(page.locator('[data-testid="webchat-auto-unavailable"]').first()).toContainText('浏览器模式');
    await expect(page.locator('[data-testid="webonboard-run-top"]')).toBeDisabled();
    await page.locator('[data-testid="webonboard-tab-3"]').click();
    await expect(page.locator('[data-testid="webonboard-group-export"]')).toBeVisible();
    await expect(page.locator('[data-testid="webonboard-group-export"]')).toContainText('导出');
  });

  test('几何：页宽 1180 居中；导出页左栏导出卡与核对卡同宽、右栏更窄，无横向溢出', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="webonboard-tab-3"]').click();
    const m = await page.evaluate(() => {
      const r = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right };
      };
      const grid = document.querySelector('.wa-grid') as HTMLElement | null;
      const exportGroup = document.querySelector('[data-testid="webonboard-group-export"]') as HTMLElement | null;
      const integrityEl = exportGroup?.nextElementSibling as HTMLElement | null;
      return {
        page: r('[data-testid="webonboard-page"] .page'),
        exp: r('[data-testid="webonboard-group-export"]'),
        integrity: integrityEl ? (() => { const b = integrityEl.getBoundingClientRect(); return { x: b.x, w: b.width }; })() : null,
        rail: r('.wa-grid > .rail'),
        grid: grid ? { cols: getComputedStyle(grid).gridTemplateColumns, gap: parseFloat(getComputedStyle(grid).columnGap || '0') } : null,
        docW: document.documentElement.scrollWidth,
        winW: window.innerWidth,
      };
    });
    expect(m.page).not.toBeNull();
    expect(m.page!.w).toBeLessThanOrEqual(1180.5);
    expect(m.exp).not.toBeNull();
    expect(m.integrity).not.toBeNull();
    expect(m.rail).not.toBeNull();
    expect(m.grid).not.toBeNull();
    expect(m.grid!.cols.split(' ').length).toBe(2);
    expect(Math.abs(m.exp!.x - m.integrity!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.exp!.w - m.integrity!.w)).toBeLessThanOrEqual(1);
    expect(m.rail!.w).toBeLessThan(m.exp!.w);
    expect(m.rail!.x).toBeGreaterThan(m.exp!.x);
    expect(m.docW).toBeLessThanOrEqual(m.winW + 1);
  });
});
