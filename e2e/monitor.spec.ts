// E2E 测试：监控仪表盘（REQ-006 / P6）自包含（系统分配端口）
// 指标卡 = 真实账本实算：空账本时 20 卡全部「暂无数据」（真实 0 的卡如实显示 0）（值位不显示数字，不伪造 crit/warn）；
// 告警时间线 = 真实 monitor_alert 审计，空账本 → 诚实空态。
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

test.describe('监控仪表盘 · 真实账本', () => {
  test('22 指标卡渲染（af 版式收进「全部指标」折叠）：空值显「暂无数据」，人话短名，不伪造 crit/warn', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="monitor-page"]')).toBeVisible();
    // 批次49：六格汇总（af-g3 af-stat）常驻真实派生
    await expect(page.locator('[data-testid="monitor-summary"] .af-stat')).toHaveCount(6);
    // 指标页签展示全部指标（P6-T3 全量功能保留）
    await page.locator('[data-testid="mon-tab-metrics"]').click();
    await expect(page.locator('[data-testid="metric-grid"]')).toBeVisible();
    await expect(page.locator('.mon-mcard')).toHaveCount(22);
    // 熔断无真实探活采样 → 「暂无数据」且级别 ok（诚实：不伪造严重告警）
    await expect(page.locator('[data-testid="metric-熔断状态"]')).toHaveClass(/ok/);
    await expect(page.locator('[data-testid="metric-熔断状态"]')).toContainText('暂无数据');
    await expect(page.locator('[data-testid="metric-连通成功率(5min)"]')).toContainText('暂无数据');
    await expect(page.locator('.mon-mcard.crit')).toHaveCount(0);
    // 用户点名的四项必须是人话短名，页面不得再出现原始字段名 / 规格编号
    const text = await page.locator('[data-testid="metric-grid"]').innerText();
    for (const raw of ['payload_tokens', 'pipeline_llm_tokens', 'RawArchive', 'p95', 'p99', '12.1']) {
      expect(text, `UI 泄漏原始标记：${raw}`).not.toContain(raw);
    }
    for (const label of ['注入量', '链路开销', '尾延迟', '精炼等待']) {
      expect(text).toContain(label);
    }
    expect(errors).toEqual([]);
  });

  test('告警时间线：空账本 → 诚实空态，无种子告警行', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="mon-tab-alerts"]').click();
    await expect(page.locator('[data-testid="alerts-empty"]')).toContainText('当前本机没有告警记录');
    await expect(page.locator('[data-testid^="alert-"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="alert-req-"]')).toHaveCount(0);
  });

  test('筛选级别=严重 → 命中 0 条（无告警可筛）', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="mon-tab-alerts"]').click();
    await page.locator('[data-testid="f-level"]').selectOption('crit');
    await expect(page.locator('[data-testid="monitor-page"]')).toContainText('命中 0 条');
    await expect(page.locator('[data-testid="alerts-empty"]')).toBeVisible();
    await expect(page.locator('[data-testid="alert-2"]')).toHaveCount(0);
  });

  test('宿主 Agent 筛选：选项由真实账本派生，空账本只保留「全部」', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="mon-tab-alerts"]').click();
    const opts = page.locator('[data-testid="f-agent"] option');
    // 批次48 A25：不再内置 coder-01 / writer-02 / sync-00 之类占位名；空账本 = 仅「全部」
    await expect(opts).toHaveCount(1);
    await expect(page.locator('[data-testid="f-agent"]')).toContainText('全部');
    await expect(page.locator('[data-testid="f-agent"]')).not.toContainText('sync-00');
    await expect(page.locator('[data-testid="f-agent"]')).not.toContainText('coder-01');
    await page.locator('[data-testid="f-agent"]').selectOption('all');
    await expect(page.locator('[data-testid="monitor-page"]')).toContainText('命中 0 条');
    await expect(page.locator('[data-testid="alerts-empty"]')).toBeVisible();
  });
});
