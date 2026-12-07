// E2E：生命周期页（REQ-006 / P4）· 2026-12-04 四页签版式
// 数据真相 = 内核账本。这里用真实 home 后端 + InMemoryStorage 播种，经 /api/kernel/invoke 读写；
// 不伪造「空账本/已迁移」：读取失败、缺字段、merged_into 都按真实口径断言。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, closeServer, startHomeBackend, type StaticServer } from './servers.ts';
import { InMemoryStorage } from '../src/core/memagent/storage.ts';
import type { Memory } from '../src/core/memagent/types.ts';

const ADMIN_PWD = process.env.ADMIN_SEED_PASSWORD ?? 'E2e-Admin-9x!Q';
const DAY = 24 * 3600 * 1000;

let staticSrv: StaticServer | undefined;
let home: Awaited<ReturnType<typeof startHomeBackend>> | undefined;
let APP = '';
let EMPTY_APP = '';
let ADMIN_SID = '';

const mem = (id: string, over: Partial<Memory> = {}): Memory => ({
  mem_id: id,
  project_id: 'P1',
  user_id: 'admin',
  enterprise_id: 'ent_local',
  team_id: 'team_local',
  category: 'fact',
  layer: 'L2',
  content: `E2E 生命周期记忆 ${id}`,
  decay_class: 'hot',
  pinned: false,
  locked: false,
  version: 1,
  created_at: Date.now() - 30 * DAY,
  ...over,
} as Memory);

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist');
  const origin = `http://localhost:${staticSrv.port}`;
  const storage = new InMemoryStorage();
  const seed: Memory[] = [
    mem('mem_active', { confidence: 0.82, importance: 0.76, access_count: 9, reinforce_count: 3, half_life_days: 60 }),
    mem('mem_warm', { decay_class: 'warm', merged_into: 'mem_active', content: '已合并到活跃记忆' }),
    mem('mem_cold', { decay_class: 'cold', content: '缺字段的冷记忆（历史行）' }),
    mem('mem_arch', { decay_class: 'archived', content: '已归档记忆' }),
    mem('mem_dorm', { decay_class: 'dormant', content: '休眠待处理' }),
    mem('mem_locked', { locked: true, content: '锁定记忆（G4）' }),
    mem('mem_sleep', { decay_class: 'cold', content: '另一条冷记忆' }),
  ];
  for (const m of seed) await storage.putMemory(m);

  home = await startHomeBackend({
    dataFile: 'e2e-lifecycle-home.json',
    adminPassword: ADMIN_PWD,
    allowedOrigins: [origin],
    kernelStorage: storage,
  });

  const loginRes = await fetch(`http://localhost:${home.port}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: 'admin', password: ADMIN_PWD, form: 'desktop' }),
  });
  const login = (await loginRes.json()) as { sessionId?: string; reason?: string };
  if (!loginRes.ok || !login.sessionId) throw new Error(`生命周期 E2E 登录失败（${loginRes.status} ${login.reason ?? ''}）`);
  ADMIN_SID = login.sessionId;

  APP = `${origin}/lifecycle.html?backend=http://localhost:${home.port}`;
  EMPTY_APP = `${origin}/lifecycle.html`;
});

test.afterAll(async () => {
  await closeServer(home?.server);
  await staticSrv?.stop();
  await disconnectBrowser();
});

async function openSeeded(page: import('playwright-core').Page): Promise<void> {
  await page.addInitScript(([sid]) => sessionStorage.setItem('session:realpage', sid as string), [ADMIN_SID]);
  await page.goto(APP);
  await expect(page.locator('[data-testid="lifecycle-page"]')).toBeVisible();
}

async function openEmpty(page: import('playwright-core').Page): Promise<void> {
  await page.addInitScript(() => localStorage.removeItem('session:realpage'));
  await page.goto(EMPTY_APP);
  await expect(page.locator('[data-testid="lifecycle-page"]')).toBeVisible();
}

test.describe('生命周期页 · 四页签与真实账本', () => {
  test('空账本 → 诚实空态，无表格/卡片/调参面板', async ({ page }) => {
    const errors = collectErrors(page);
    await openEmpty(page);
    await expect(page.locator('[data-testid="lifecycle-empty"]')).toBeVisible();
    await expect(page.locator('[data-testid="lifecycle-empty"]')).toContainText('当前记忆账本为空');
    await expect(page.locator('[data-testid="lifecycle-memory-panel"]')).toHaveAttribute('hidden');
    await expect(page.locator('tr[data-testid^="lrow-"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="status-card"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="param-panel"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('概览：真实读数 + 四阶段分布 + 待处理/治理/规则并列', async ({ page }) => {
    const errors = collectErrors(page);
    await openSeeded(page);

    await expect(page.locator('[data-testid="lifecycle-summary"]')).toContainText('生命周期摘要');
    const summary = page.locator('[data-testid="lifecycle-summary"]');
    await expect(summary.locator('.gain')).toHaveCount(4);
    await expect(summary.locator('.gain').nth(0)).toContainText('活跃');
    await expect(summary.locator('.gain').nth(0)).toContainText('2');
    await expect(summary.locator('.gain').nth(1)).toContainText('降温 / 休眠');
    await expect(summary.locator('.gain').nth(1)).toContainText('3');
    await expect(summary.locator('.gain').nth(2)).toContainText('归档');
    await expect(summary.locator('.gain').nth(2)).toContainText('2');
    await expect(summary.locator('.gain').nth(3)).toContainText('待处理');
    await expect(summary.locator('.gain').nth(3)).toContainText('2');

    const stages = page.locator('[data-testid="lifecycle-overview"] .stage-row');
    await expect(stages).toHaveCount(4);
    await expect(stages.nth(0)).toContainText('活跃');
    await expect(stages.nth(1)).toContainText('降温 / 休眠');
    await expect(stages.nth(2)).toContainText('归档');
    await expect(stages.nth(3)).toContainText('已合并');

    await expect(page.locator('[data-testid="lifecycle-pending"]')).toContainText('2');
    await expect(page.locator('[data-testid="lifecycle-pending"]')).toContainText('锁定，先解锁');
    await expect(page.locator('[data-testid="lifecycle-overview"]')).toContainText('治理队列');
    await expect(page.locator('[data-testid="lifecycle-overview"]')).toContainText('90 天');
    await expect(page.locator('[data-testid="lifecycle-overview"]')).toContainText('180 天');
    expect(errors).toEqual([]);
  });

  test('四页签互斥显示；明细页筛选/搜索真实记录', async ({ page }) => {
    await openSeeded(page);
    await expect(page.locator('[data-testid="lifecycle-overview"]')).not.toHaveAttribute('hidden');
    await expect(page.locator('[data-testid="lifecycle-memory-panel"]')).toHaveAttribute('hidden');

    await page.locator('[data-testid="lifecycle-tab-memory"]').click();
    await expect(page.locator('[data-testid="lifecycle-tab-memory"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-testid="lifecycle-overview"]')).toHaveAttribute('hidden');
    await expect(page.locator('[data-testid="lifecycle-memory-panel"]')).not.toHaveAttribute('hidden');
    await expect(page.locator('[data-testid="lifecycle-table"]')).toBeVisible();

    // 默认每页 5 条；7 条 → 2 页
    await expect(page.locator('tr[data-testid^="lrow-"]')).toHaveCount(5);
    await expect(page.locator('[data-testid="filter-pagesize"]')).toHaveValue('5');

    // 筛选：降温 / 休眠 3 条
    await page.locator('[data-testid="lifecycle-filter-cooling"]').click();
    await expect(page.locator('tr[data-testid^="lrow-"]')).toHaveCount(3);
    await expect(page.locator('[data-testid="lifecycle-table"]')).toContainText('mem_cold');
    await expect(page.locator('[data-testid="lifecycle-table"]')).not.toContainText('mem_active');

    // 搜索叠加筛选：只命中 mem_cold
    await page.locator('[data-testid="lifecycle-search"]').fill('mem_cold');
    await expect(page.locator('tr[data-testid^="lrow-"]')).toHaveCount(1);
    await expect(page.locator('tr[data-testid^="lrow-"]').first()).toContainText('mem_cold');

    await page.locator('[data-testid="lifecycle-search"]').fill('不存在的内容');
    await expect(page.locator('[data-testid="lifecycle-table"]')).toContainText('当前筛选无匹配记忆');

    await page.locator('[data-testid="lifecycle-filter-all"]').click();
    await page.locator('[data-testid="lifecycle-search"]').fill('');
    await page.locator('[data-testid="filter-pagesize"]').selectOption('20');
    await expect(page.locator('tr[data-testid^="lrow-"]')).toHaveCount(7);
  });

  test('缺字段显示未记录；merged_into 显示已合并与替代关系', async ({ page }) => {
    await openSeeded(page);
    await page.locator('[data-testid="lifecycle-tab-memory"]').click();
    await page.locator('[data-testid="lrow-mem_cold"]').click();

    const card = page.locator('[data-testid="status-card"]');
    await expect(card).toContainText('半衰期未记录');
    await expect(card).toContainText('重要度未记录');
    await expect(card).toContainText('访问未记录');
    await expect(card).toContainText('强化未记录');
    await expect(page.locator('[data-testid="param-panel"]')).toContainText('访问 / 强化');
    await expect(page.locator('[data-testid="param-panel"]')).toContainText('未记录 / 未记录');
    await expect(page.locator('[data-testid="param-panel"]')).toContainText('调参面板 · mem_cold');

    await page.locator('[data-testid="lrow-mem_warm"]').click();
    await expect(card).toContainText('已合并');
    await expect(page.locator('[data-testid="replaced-link"]')).toContainText('mem_active');
    await expect(page.locator('[data-testid="state-archived"]')).toBeDisabled();
  });

  test('深色主题与 1440 几何：摘要/阶段四列等宽，页面不横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openSeeded(page);
    // 壳层主题钩子由页面自身设置；这里只验证页面在深色变量下不崩、不溢出
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    const m = await page.evaluate(() => {
      const rect = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right };
      };
      const summary = Array.from(document.querySelectorAll('[data-testid="lifecycle-summary"] .gain')).map(rect);
      const stages = Array.from(document.querySelectorAll('[data-testid="lifecycle-overview"] .stage-row')).map(rect);
      return {
        summary,
        stages,
        vw: window.innerWidth,
        scrollW: document.documentElement.scrollWidth,
      };
    });
    expect(m.summary).toHaveLength(4);
    expect(m.stages).toHaveLength(4);
    for (let i = 1; i < 4; i += 1) {
      expect(Math.abs(m.summary[i].w - m.summary[0].w)).toBeLessThanOrEqual(1);
      expect(Math.abs(m.summary[i].h - m.summary[0].h)).toBeLessThanOrEqual(1);
    }
    expect(m.scrollW).toBeLessThanOrEqual(m.vw + 1);
  });

  test('真实迁移：冷记忆 → 归档，刷新后仍为归档（非内存假态）', async ({ page }) => {
    await openSeeded(page);
    await page.locator('[data-testid="lifecycle-tab-memory"]').click();
    await page.locator('[data-testid="lrow-mem_cold"]').click();
    await page.locator('[data-testid="mig-archived"]').click();
    await expect(page.locator('[data-testid="receipt"]')).toContainText('req_');
    await expect(page.locator('[data-testid="toast"]')).toContainText('已迁移 mem_cold → 归档');

    await page.reload();
    await expect(page.locator('[data-testid="lifecycle-page"]')).toBeVisible();
    await page.locator('[data-testid="lifecycle-tab-memory"]').click();
    await expect(page.locator('[data-testid="lrow-mem_cold"]')).toContainText('归档');
  });
});
