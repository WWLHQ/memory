// E2E：会话交接页在纯浏览器静态环境下必须“诚实空态”——
// 没有 Electron 宿主桥就不伪造会话/覆盖读数，页面结构、筛选与导出入口仍可用。
// 双 Agent 的真实交接链路由 sessionHandoff.test.ts 在内核层验证。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, type StaticServer } from './servers.ts';

let APP = '';
let staticSrv: StaticServer | undefined;

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist');
  APP = `http://localhost:${staticSrv.port}/sessions.html`;
});

test.afterAll(async () => {
  await staticSrv?.stop();
  await disconnectBrowser();
});

test.describe('会话交接页', () => {
  test('页面渲染：页头、采集覆盖、筛选与导出/导入入口齐全', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="sessions-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="sessions-page"] h1')).toHaveText('项目共享');
    await expect(page.locator('[data-testid="sessions-coverage"]')).toContainText('采集源');
    await expect(page.locator('[data-testid="sessions-coverage"]')).toContainText('待总结');
    await expect(page.getByRole('button', { name: '导出会话包' })).toBeVisible();
    await expect(page.getByRole('button', { name: '导入会话包' })).toBeVisible();
    await expect(page.getByLabel('按 Agent 筛选')).toBeVisible();
    await expect(page.getByLabel('按共享范围筛选')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('纯浏览器无宿主桥：如实报不可用/未取数，不伪造会话列表', async ({ page }) => {
    await page.goto(APP);
    await expect(page.locator('[data-testid="sessions-page"]')).toContainText('采集器状态未知');
    await expect(page.locator('[data-testid="sessions-coverage"]')).toContainText('未取数');
    const alert = page.locator('.sp-alert[role="alert"]');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/桌面端未连接|宿主|不可用/);
    await expect(page.locator('[data-testid^="session-item-"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="session-detail"]')).toBeVisible();
    await expect(page.locator('[data-testid="session-detail"]')).toContainText('选择左侧会话');
  });

  test('布局：无横向溢出，筛选栏与列表同宽', async ({ page }) => {
    await page.goto(APP);
    const m = await page.evaluate(() => {
      const rect = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: b.x, w: b.width };
      };
      return {
        docW: document.documentElement.scrollWidth,
        winW: window.innerWidth,
        toolbar: rect('.sp-toolbar'),
        grid: rect('.sp-grid'),
      };
    });
    expect(m.docW).toBeLessThanOrEqual(m.winW + 1);
    expect(m.toolbar).not.toBeNull();
    expect(m.grid).not.toBeNull();
    expect(Math.abs(m.toolbar!.x - m.grid!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.toolbar!.w - m.grid!.w)).toBeLessThanOrEqual(1);
  });
});
