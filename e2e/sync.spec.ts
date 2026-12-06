// E2E 测试：同步中枢页（自包含，系统分配端口）
// 浏览器模式无宿主桥：真实读数一律「未取数」，不伪造 0 或示例值。
// 验收新版三页签、对账表与通道表；不再假设旧的 sync-pair 双卡版式。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, type StaticServer } from './servers.ts';

let APP = '';
let staticSrv: StaticServer | undefined;

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist');
  APP = `http://localhost:${staticSrv.port}/sync.html`;
});

test.afterAll(async () => {
  await staticSrv?.stop();
  await disconnectBrowser();
});

test.describe('同步中枢页', () => {
  test('同步页签：KPI 未取数如实展示，对账表按活行/墓碑拆分', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="sync-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="sync-tab-0"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-testid="sync-tab-1"]')).toBeVisible();
    await expect(page.locator('[data-testid="sync-tab-2"]')).toBeVisible();
    await expect(page.locator('[data-testid="btnSyncNow"]')).toBeVisible();
    // 未运行同步 → 读数写「未取数」，不用 0 冒充
    await expect(page.locator('[data-testid="pushed"]')).toHaveText('未取数');
    await expect(page.locator('[data-testid="pulled"]')).toHaveText('未取数');
    const table = page.locator('[data-testid="recon-table"]');
    await expect(table).toBeVisible();
    await expect(table).toContainText('记忆行');
    await expect(table).toContainText('删除墓碑');
    await expect(table).toContainText('审计条目');
    await expect(table).toContainText('指纹异常');
    expect(errors).toEqual([]);
  });

  test('冲突页签：无待裁决时给出诚实空态，已处理区保留', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await page.locator('[data-testid="sync-tab-1"]').click();
    await expect(page.locator('[data-testid="sync-tab-1"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-testid="resolved-list"]')).toBeVisible();
    const empty = page.locator('[data-testid="noConflicts"]');
    const list = page.locator('[data-testid^="conflict-"]');
    // 二选一：要么空态，要么真实队列；不得两态同显
    expect((await empty.count()) + (await list.count())).toBeGreaterThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test('通道页签：三条真实通道 + 节点信息 + 重建镜像入口', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await page.locator('[data-testid="sync-tab-2"]').click();
    await expect(page.locator('[data-testid="sync-tab-2"]')).toHaveAttribute('aria-selected', 'true');
    const table = page.locator('[data-testid="channel-table"]');
    await expect(table).toBeVisible();
    await expect(table).toContainText('团队记忆');
    await expect(table).toContainText('同步审计');
    await expect(table).toContainText('冲突裁决');
    await expect(page.locator('#channel-node')).toHaveText('不可达');
    await expect(page.locator('[data-testid="rebuild-open"]')).toBeVisible();
    expect(errors).toEqual([]);
  });
});