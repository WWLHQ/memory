// E2E 测试：监控告警（REQ-006 / P6）自包含（系统分配端口）
// 指标 = 真实账本实算 + 主进程拨测/队列回执：无样本显「暂无数据」，真实 0 如实显示，
// 不伪造 crit/warn；空账本总览是空态，指标/告警/后台任务页签仍可核对真实空态。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, type StaticServer } from './servers.ts';

let APP = '';
let staticSrv: StaticServer | undefined;

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist'); // 端口 0：不与桌面服务/其它 spec 争用
  APP = `http://localhost:${staticSrv.port}/monitor.html`;
});

test.afterAll(async () => {
  await staticSrv?.stop();
  await disconnectBrowser();
});

test.describe('监控告警 · 真实账本', () => {
  test('空账本总览 → 诚实空态；四页签与页头操作可用', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="monitor-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="monitor-head"]')).toContainText('最后刷新');
    await expect(page.locator('[data-testid="monitor-export"]')).toBeEnabled();
    await expect(page.locator('[data-testid="monitor-refresh"]')).toBeVisible();
    await expect(page.locator('[data-testid="monitor-empty"]')).toContainText('账本为空');
    await expect(page.locator('[data-testid="monitor-summary"]')).toHaveCount(0);
    for (const tab of ['overview', 'metrics', 'alerts', 'tasks']) {
      await expect(page.locator(`[data-testid="mon-tab-${tab}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-testid="mon-tab-metrics"]')).toContainText('22');
    expect(errors).toEqual([]);
  });

  test('指标页：22 行表格 / 8 组 / 搜索与只看异常；空值显「暂无数据」，不伪造级别', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="mon-tab-metrics"]').click();
    await expect(page.locator('[data-testid="metric-grid"]')).toBeVisible();
    await expect(page.locator('.metric-row')).toHaveCount(22);
    await expect(page.locator('.metric-group')).toHaveCount(8);
    await expect(page.locator('[data-testid="metric-熔断状态"]')).toHaveAttribute('data-level', 'ok');
    await expect(page.locator('[data-testid="metric-熔断状态"]')).toContainText('暂无数据');
    await expect(page.locator('[data-testid="metric-连通成功率(5min)"]')).toContainText('暂无数据');
    await expect(page.locator('.metric-row[data-level="crit"]')).toHaveCount(0);
    // 用户点名的四项必须是人话短名，页面不得再出现原始字段名 / 规格编号
    const text = await page.locator('[data-testid="metric-grid"]').innerText();
    for (const raw of ['payload_tokens', 'pipeline_llm_tokens', 'RawArchive', 'p95', 'p99', '12.1']) {
      expect(text, `UI 泄漏原始标记：${raw}`).not.toContain(raw);
    }
    for (const label of ['注入量', '链路开销', '尾延迟', '精炼等待']) expect(text).toContain(label);
    // 搜索命中一行；只看异常在空账本下没有可显示行 → 真实空态
    await page.locator('[data-testid="metric-search"]').fill('熔断');
    await expect(page.locator('.metric-row')).toHaveCount(1);
    await expect(page.locator('[data-testid="metric-熔断状态"]')).toBeVisible();
    await page.locator('[data-testid="metric-search"]').fill('');
    await page.locator('[data-testid="only-bad"]').click();
    await expect(page.locator('[data-testid="metrics-empty"]')).toContainText('当前筛选没有指标');
  });

  test('告警页：空账本诚实空态，级别按钮与 Agent 筛选不伪造记录', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="mon-tab-alerts"]').click();
    await expect(page.locator('[data-testid="alerts-empty"]')).toContainText('暂无告警');
    await expect(page.locator('[data-testid^="alert-req-"]')).toHaveCount(0);
    await page.locator('[data-testid="f-level"]').getByRole('button', { name: '严重' }).click();
    await expect(page.locator('[data-testid="monitor-page"]')).toContainText('命中 0 条');
    await expect(page.locator('[data-testid="alerts-empty"]')).toBeVisible();
    const opts = page.locator('[data-testid="f-agent"] option');
    await expect(opts).toHaveCount(1);
    await expect(page.locator('[data-testid="f-agent"]')).toContainText('全部 Agent');
    await expect(page.locator('[data-testid="f-agent"]')).not.toContainText('sync-00');
  });

  test('后台任务页：四格统计 + 表格空态，不白屏', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="mon-tab-tasks"]').click();
    await expect(page.locator('[data-testid="operations-summary"]')).toContainText('排队中');
    await expect(page.locator('[data-testid="operations-summary"]')).toContainText('已完成');
    await expect(page.locator('[data-testid="operations-status"]')).toBeVisible();
    await expect(page.locator('[data-testid="tasks-empty"]')).toContainText('暂无后台操作记录');
    await expect(page.locator('[data-testid="tasks-empty"]')).toBeVisible();
  });
});
