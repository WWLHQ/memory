import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, closeServer, type StaticServer } from './servers.ts';

let staticSrv: StaticServer | undefined;
let SHELL = '';
let REFLECT = '';

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist');
  SHELL = `http://localhost:${staticSrv.port}/workspace.html`;
  REFLECT = `http://localhost:${staticSrv.port}/reflect.html`;
});

test.afterAll(async () => {
  await closeServer(staticSrv?.server);
  await disconnectBrowser();
});

test.describe('记忆反思工作台', () => {
  test('记忆管理组唯一入口加载 reflect.html，三个子页可切换', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(SHELL);
    const entry = page.getByRole('treeitem', { name: /^反思/ });
    await expect(entry).toHaveCount(1);
    await entry.click();
    await expect(page.locator('iframe.page-frame[src*="reflect.html"]')).toHaveCount(1, { timeout: 15_000 });
    const frame = page.frameLocator('iframe.page-frame[src*="reflect.html"]');
    await expect(frame.getByTestId('reflect-page')).toBeVisible();
    await expect(frame.getByRole('heading', { name: '记忆反思', level: 1 })).toBeVisible();
    await expect(frame.getByRole('navigation', { name: '反思子页面' })).toBeVisible();
    for (const name of ['反思', '记录', '状态']) {
      await frame.getByRole('button', { name, exact: true }).click();
      await expect(frame.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    expect(errors).toEqual([]);
  });

  test('浏览器无宿主时诚实报错，不展示演示回答或虚构零统计', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(REFLECT);
    await expect(page.getByRole('alert')).toContainText('宿主能力不可用');
    await expect(page.getByTestId('reflect-page')).toBeVisible();
    await expect(page.getByTestId('reflect-result')).toHaveCount(0);
    const kpiValues = page.locator('.kpis .kpi .v');
    await expect(kpiValues).toHaveCount(4);
    for (let i = 0; i < 4; i += 1) await expect(kpiValues.nth(i)).toHaveText('不可用');
    await page.getByLabel(/希望记忆反思回答什么/).fill('总结真实账本');
    await page.getByRole('button', { name: '开始只读反思' }).click();
    await expect(page.getByRole('alert')).toContainText('宿主能力不可用');
    await expect(page.getByTestId('reflect-result')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('未开放的写回与审批明确标注，不提供假执行入口', async ({ page }) => {
    await page.goto(REFLECT);
    await expect(page.getByTestId('reflect-page')).toBeVisible();
    await expect(page.getByText(/自动写回/)).toBeVisible();
    await expect(page.getByText(/提案审批与执行/)).toBeVisible();
    await expect(page.getByText('未开放', { exact: true })).toHaveCount(2);
    await expect(page.getByRole('button', { name: /生成净化提案|审批并执行|回滚/ })).toHaveCount(0);
  });

  test('状态页按确认稿呈现四张卡片且不伪造模型失败', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(REFLECT);
    await expect(page.getByTestId('reflect-page')).toBeVisible();
    await page.getByRole('button', { name: '状态', exact: true }).click();
    const view = page.getByTestId('reflect-status-view');
    const cards = view.locator('.reflect-grid-equal > .reflect-card');
    await expect(cards).toHaveCount(4);
    const boxes = await cards.evaluateAll((els) => els.map((el) => {
      const rect = el.getBoundingClientRect();
      return { x: rect.x, y: rect.y };
    }));
    expect(boxes[1].y).toBe(boxes[0].y);
    expect(boxes[3].y).toBe(boxes[2].y);
    expect(boxes[2].y).toBeGreaterThan(boxes[0].y);
    expect(boxes[2].x).toBe(boxes[0].x);
    for (const title of ['数据质量口径', '角色与开放范围', '运行状态', '相关页面']) {
      await expect(view.getByText(title, { exact: true })).toBeVisible();
    }
    for (const quality of ['实读', '模型上报', '推导', '估算', '不可用']) {
      await expect(view.locator('.reflect-tag', { hasText: quality }).first()).toBeVisible();
    }
    await expect(view).toContainText('真实账本不可读');
    await expect(view).not.toContainText('LLM_UNAVAILABLE');
    await expect(view).toContainText('失败与空结果分开呈现');
  });

  test('深色主题、键盘焦点和窄屏布局可用', async ({ page }) => {
    await page.goto(REFLECT);
    await expect(page.getByTestId('reflect-page')).toBeVisible();
    await page.evaluate(() => localStorage.setItem('memdesk.shell.theme.v1', 'dark'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const bg = await page.getByTestId('reflect-page').evaluate((el) => getComputedStyle(el).backgroundColor);
    const channels = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    expect(channels).not.toBeNull();
    expect(Number(channels![1]) + Number(channels![2]) + Number(channels![3])).toBeLessThan(240);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: '反思', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: '反思', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByLabel(/希望记忆反思回答什么/)).toBeVisible();
    await page.evaluate(() => localStorage.removeItem('memdesk.shell.theme.v1'));
  });
});
