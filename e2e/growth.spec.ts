// E2E 测试：自我净化与生长页（REQ-009 / P14）自包含（系统分配端口）
// 数据真相 = 内核账本（浏览器空账本）：指标/判重/Δ 空态诚实展示；
// 手动触发/调度开关 = 真实写 growth_op 审计（同页内可观察到账本变化）。
// 现行结构：6 个页签（概览 / 净化判重 / 生长效果 / 进化回诊 / 调度策略 / 使用审计），只渲染当前页签。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, type StaticServer } from './servers.ts';
import type { Page } from 'playwright-core';

let APP = '';
let staticSrv: StaticServer | undefined;

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist'); // 端口 0：不与桌面服务/其它 spec 争用
  APP = `http://localhost:${staticSrv.port}/growth.html`;
});

test.afterAll(async () => {
  await staticSrv?.stop();
  await disconnectBrowser();
});

/** 切到指定页签（0 概览 / 1 净化判重 / 2 生长效果 / 3 进化回诊 / 4 调度策略 / 5 使用审计） */
async function gtab(page: Page, i: 0 | 1 | 2 | 3 | 4 | 5): Promise<void> {
  await page.locator(`[data-testid="gtab-${i}"]`).click();
  await expect(page.locator(`[data-testid="gtab-${i}"]`)).toHaveAttribute('aria-selected', 'true');
}

test.describe('自我净化与生长页 · 真实账本', () => {
  test('页面渲染：6 页签 + 概览四收益卡 + 判重/效果/进化/调度/审计', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="growth-page"]')).toBeVisible();
    await expect(page.locator('[data-testid^="gtab-"]')).toHaveCount(6);
    await expect(page.locator('[data-testid="growth-gain-hit"]')).toContainText('未采样');

    // 净化判重
    await gtab(page, 1);
    await expect(page.locator('[data-testid="dedup-card"]')).toContainText('五维判重');
    await expect(page.locator('[data-testid="sc-flow"]')).toContainText('写入');
    await expect(page.locator('[data-testid="growth-sec-check"]')).toContainText('红线自检');

    // 生长效果
    await gtab(page, 2);
    await expect(page.locator('[data-testid="growth-cards"]')).toContainText('检索命中率');
    await expect(page.locator('[data-testid="opt-rows"] tbody tr')).toHaveCount(5);
    await expect(page.locator('[data-testid="delta-panel"]')).toBeVisible();
    await expect(page.locator('[data-testid="regression-status"]')).toContainText('未到运行时间');

    // 进化回诊
    await gtab(page, 3);
    await expect(page.locator('[data-testid="evolution-timeline-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="regression-table"]')).toBeVisible();

    // 调度策略
    await gtab(page, 4);
    await expect(page.locator('[data-testid="sched-decay"]')).toContainText('每日 02:00');
    await expect(page.locator('[data-testid="sched-decay"]')).toContainText('记忆衰减（遗忘曲线推进）（不可停）');
    await expect(page.locator('[data-testid="sched-arch"]')).toContainText('调度由桌面端主进程执行');
    await expect(page.locator('[data-testid="sched-arch"]')).toContainText('本页不调度');
    await expect(page.locator('[data-testid="sched-run-self_growth"]')).toContainText('尚无运行记录');
    await expect(page.locator('[data-testid="sched-next-self_growth"]')).toContainText('无记录');
    await expect(page.locator('[data-testid="sched-host-self_growth"]')).toContainText('Web 端不调度');
    await expect(page.locator('[data-testid="schedule-timeline"]')).not.toContainText('已调度');

    // 使用审计
    await gtab(page, 5);
    await expect(page.locator('[data-testid="agent-usage"]')).toBeVisible();
    await expect(page.locator('[data-testid="agent-usage-empty"]')).toContainText('暂无数据');
    await expect(page.locator('[data-testid="growth-audit-table"]')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('空账本指标 → ①② 触发、③④⑤ 待命（诚实口径：未采样/未记录）', async ({ page }) => {
    await page.goto(APP);
    await gtab(page, 2);
    await expect(page.locator('[data-testid="opt-state-lower_threshold"]')).toHaveText('已触发');
    await expect(page.locator('[data-testid="opt-state-refine_keyword"]')).toHaveText('已触发');
    await expect(page.locator('[data-testid="opt-state-accelerate_decay"]')).toHaveText('待命');
    await expect(page.locator('[data-testid="opt-state-pre_index"]')).toHaveText('待命');
    await expect(page.locator('[data-testid="opt-state-regress_weights"]')).toHaveText('待命');
    await expect(page.locator('[data-testid="m-hit-rate"]')).toContainText('未采样');
    await expect(page.locator('[data-testid="m-lowq"]')).toContainText('未记录');
  });

  test('C4/R3：Δ 空态 + 无触发点（无基线不印数字）', async ({ page }) => {
    await page.goto(APP);
    await gtab(page, 2);
    await expect(page.locator('[data-testid="delta-value"]')).toContainText('无基线');
    await expect(page.locator('[data-testid="delta-panel"]')).toContainText('真实账本');
    await expect(page.locator('[data-testid="delta-empty"]')).toBeVisible();
    await expect(page.locator('[data-testid="delta-chart"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="tuned-point"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="growth-audit"]')).toHaveCount(0);
  });

  test('C3/R4：手动触发自生长 → 冷启动如实 no-op（样本不足，不伪造 weight_tuned）', async ({ page }) => {
    await page.goto(APP);
    await gtab(page, 2);
    await expect(page.locator('[data-testid="tuned-point"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="regression-status"]')).toContainText('未到运行时间');
    await page.locator('[data-testid="manual-trigger"]').click();
    await expect(page.locator('[data-testid="toast"]')).toContainText('样本不足');
    await expect(page.locator('[data-testid="regression-status"]')).toContainText('样本不足');
    await expect(page.locator('[data-testid="regression-status"]')).toContainText('积累样本，非故障');
    await expect(page.locator('[data-testid="tuned-point"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="delta-chart"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="growth-audit"]')).toHaveCount(0);
  });

  test('判重样本空态：无样本时不伪造综合分；重新判重按钮可用', async ({ page }) => {
    await page.goto(APP);
    await gtab(page, 1);
    await expect(page.locator('[data-testid="dedup-empty"]')).toContainText('当前记忆账本为空');
    await expect(page.locator('[data-testid="sample-label"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="dedup-score"]')).toHaveCount(0);
    await page.locator('[data-testid="resample-btn"]').click();
    await expect(page.locator('[data-testid="dedup-empty"]')).toBeVisible();
  });

  test('R1：开发者模式改权重和≠1 → 报错；改阈值破坏单调 → 报错', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="dev-mode"]').check();
    await gtab(page, 1);
    await expect(page.locator('[data-testid="dev-tune-panel"]')).toBeVisible();
    await page.locator('[data-testid="w-semantic"]').fill('0.40');
    await expect(page.locator('[data-testid="tune-errors"]')).toContainText('R1');
    await expect(page.locator('[data-testid="tune-errors"]')).toContainText('1.0500');
    await page.locator('[data-testid="w-semantic"]').fill('0.35');
    await expect(page.locator('[data-testid="tune-errors"]')).toHaveCount(0);
    await page.locator('[data-testid="th-L3"]').fill('0.72');
    await expect(page.locator('[data-testid="tune-errors"]')).toContainText('单调不减');
  });

  test('C6/R5：停用衰减复选框被禁用；其余可停并写真实审计', async ({ page }) => {
    await page.goto(APP);
    await gtab(page, 4);
    await expect(page.locator('[data-testid="sched-check-decay"]')).toBeDisabled();
    await page.locator('[data-testid="sched-check-archive"]').uncheck();
    await expect(page.locator('[data-testid="toast"]')).toContainText('schedule_changed');
    await gtab(page, 1);
    await expect(page.locator('[data-testid="growth-sec-check"]')).toBeVisible();
    await expect(page.locator('[data-testid="redline-status"]')).toContainText('合法 ✓');
  });

  test('概览跳转：最近动作/下一步可切到对应页签', async ({ page }) => {
    await page.goto(APP);
    await expect(page.locator('[data-testid="growth-recent-actions"]')).toBeVisible();
    await page.locator('[data-testid="growth-jump-dedup"]').click();
    await expect(page.locator('[data-testid="dedup-card"]')).toBeVisible();
    await page.locator('[data-testid="gtab-0"]').click();
    await page.locator('[data-testid="growth-jump-effect"]').click();
    await expect(page.locator('[data-testid="growth-cards"]')).toBeVisible();
  });

  test('白底：6 个页签内的卡片底色 = --panel（浅色 #FFFFFF / 深色 #0E1928）', async ({ page }) => {
    await page.goto(APP);
    const readBg = () => page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('.growth7-page .card'))
        .filter((el) => (el as HTMLElement).offsetParent !== null);
      return cards.map((el) => getComputedStyle(el as HTMLElement).backgroundColor);
    });
    for (const i of [0, 1, 2, 3, 4, 5] as const) {
      await gtab(page, i);
      const bgs = await readBg();
      expect(bgs.length).toBeGreaterThan(0);
      for (const bg of bgs) expect(bg).toBe('rgb(255, 255, 255)');
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    const dark = await readBg();
    expect(dark.length).toBeGreaterThan(0);
    for (const bg of dark) expect(bg).toBe('rgb(14, 25, 40)');
  });
});
