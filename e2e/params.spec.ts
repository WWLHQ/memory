// E2E 测试：全局参数页（REQ-006 / P5）——接真实 home 后端账本，
// 让「保存 → 刷新 → 仍读到内核快照」是可验证的真状态，而不是内存假持久。
// 现行结构：5 个页签（0 记忆策略 / 1 召回 / 2 成本与队列 / 3 系统 / 4 高级），
//   各面板用 hidden 挂载（DOM 常驻），断言前必须切到对应页签；顶部摘要与保存条跨页签常驻。
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, startHomeBackend, closeServer, type StaticServer } from './servers.ts';
import { ADMIN_ACCOUNT } from '../src/auth/loginService.ts';

const ADMIN_PASSWORD = 'e2e-params-admin-pass';
import type { Page } from 'playwright-core';

const SESSION_KEY = 'session:realpage';
let APP = '';
let staticSrv: StaticServer | undefined;
let backend: Awaited<ReturnType<typeof startHomeBackend>> | undefined;
let ADMIN_SID = '';

async function loginViaApi(account: string, password: string): Promise<string> {
  const r = await fetch(`http://localhost:${backend!.port}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account, password, form: 'desktop' }),
  });
  const body = (await r.json()) as { sessionId?: string };
  if (!body.sessionId) throw new Error(`login failed for ${account}: ${r.status}`);
  return body.sessionId;
}

/** 页面加载前写入登录会话（内核数据面凭 x-session-id 直连真实账本） */
async function useSession(page: Page, sid: string): Promise<void> {
  await page.addInitScript(([key, value]) => {
    try { localStorage.setItem(key as string, value as string); } catch { /* about:blank */ }
  }, [SESSION_KEY, sid]);
}

/** 切到指定页签（0 记忆策略 / 1 召回 / 2 成本与队列 / 3 系统 / 4 高级） */
// 2026-12-13：页签已从 4 个扩到 6 个（0 记忆策略 / 1 召回 / 2 反思 / 3 成本与队列 / 4 系统 / 5 高级），
// 调用点的 index 已按语义整体校准；不要再用「第几个」记忆，一律对照 `ParamsPage.TABS`。
async function paramsTab(page: Page, i: 0 | 1 | 2 | 3 | 4 | 5): Promise<void> {
  await page.locator(`[data-testid="params-tab-${i}"]`).click();
  await expect(page.locator(`[data-testid="params-tab-${i}"]`)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator(`[data-testid="params-pane-${i}"]`)).toBeVisible();
}

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist'); // 端口 0：不与桌面服务/其它 spec 争用
  backend = await startHomeBackend({
    dataFile: join(tmpdir(), `e2e-params-${Date.now()}.json`),
    allowedOrigins: [`http://localhost:${staticSrv.port}`],
    adminPassword: ADMIN_PASSWORD,
  });
  ADMIN_SID = await loginViaApi(ADMIN_ACCOUNT, ADMIN_PASSWORD);
  APP = `http://localhost:${staticSrv.port}/params.html?backend=http://localhost:${backend.port}`;
});

test.afterAll(async () => {
  await closeServer(backend?.server);
  await staticSrv?.stop();
  await disconnectBrowser();
});

test.describe('全局参数页', () => {
  // 全部用例带真实登录会话：保存走 /api/kernel/invoke 写入后端账本（刷新不丢）
  test.beforeEach(async ({ page }) => { await useSession(page, ADMIN_SID); });

  test('系统页签可见独立的「跨 Agent 共享」卡片；纯浏览器如实报不可用，不伪造 rev', async ({ page }) => {
    await page.goto(APP);
    await paramsTab(page, 4);
    const share = page.locator('[data-testid="param-group-share"]');
    await expect(share.getByRole('heading', { name: '跨 Agent 共享' })).toBeVisible();
    await expect(page.locator('[data-testid="param-group-data"]')).not.toContainText('跨 Agent 共享');
    await expect(share).toContainText('只在桌面端可用');
    await expect(share).toContainText('○ 未启用');
    await expect(share).toContainText('未导出');
  });

  test('默认档位（中/数月/开/重要）+ 分类策略与计价入口各自落在正确页签', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="params-page"]')).toBeVisible();
    // 记忆策略页签：增长与遗忘的真实档位 + 只读分类策略
    await expect(page.locator('[data-testid="params-tab-0"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-testid="speed-mid"]')).toBeChecked();
    await expect(page.locator('[data-testid="retention-months"]')).toBeChecked();
    await expect(page.locator('[data-testid="kb-row-5"]')).toBeVisible(); // 六类知识库
    await expect(page.locator('[data-testid="param-group-taxonomy"]')).toContainText('只读');

    // 成本与队列页签：单价全局一份，首页与召回共用
    await paramsTab(page, 3);
    const costNote = page.locator('[data-testid="cost-scope-note"]');
    await expect(costNote).toBeVisible();
    await expect(costNote).toContainText('首页与召回共用');
    await expect(page.locator('[data-testid="cost-price"]')).toBeAttached();
    // LLM 精炼引擎整块已迁到「模型与成本 → 引擎」，参数页任何页签都不再出现
    await expect(page.locator('[data-testid="llm-engine-card"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('摘要读数 + 改动即「已修改未保存」+ 保存后回执持久', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="speed-mid"]')).toBeChecked();

    // 记忆策略页签：生命周期与分类策略两列都是真实数据
    await expect(page.locator('[data-testid="param-group-growth"]')).toBeVisible();
    await expect(page.locator('[data-testid="param-group-taxonomy"]')).toBeVisible();
    await expect(page.locator('[data-testid="param-group-growth"]')).toContainText('growth:v1');
    // 既有可编辑字段仍在（不丢参数）
    for (const id of ['speed-mid', 'retention-months', 'auto-organize', 'importance-normal']) {
      await expect(page.locator(`[data-testid="${id}"]`)).toBeAttached();
    }

    // 顶部摘要：参数量 / 生效范围 / 未保存改动（跨页签常驻）
    await expect(page.locator('[data-testid="sum-param-count"]')).toContainText('26');
    await expect(page.locator('[data-testid="sum-scope"]')).toContainText('范围');
    await expect(page.locator('[data-testid="sum-dirty"]')).toContainText('与内核快照一致');

    await page.locator('[data-testid="speed-fast"]').check();
    await expect(page.locator('[data-testid="sum-dirty"]')).toContainText('1');
    await expect(page.locator('[data-testid="sum-dirty"]')).toContainText('已修改未保存');
    await expect(page.locator('[data-testid="changed-list"]')).toContainText('已修改未保存');

    await page.locator('[data-testid="save-btn"]').click();
    await expect(page.locator('[data-testid="params-receipt"]')).toContainText(/req_/);
    await expect(page.locator('[data-testid="params-receipt"]')).toContainText(/v\d+/);
    await expect(page.locator('[data-testid="sum-dirty"]')).toContainText('与内核快照一致');

    // 刷新后：回执/版本来自内核快照，不是内存里的假状态
    await page.reload();
    await expect(page.locator('[data-testid="params-receipt"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="sum-saved-at"]')).toContainText(/v\d+/);
    await expect(page.locator('[data-testid="speed-fast"]')).toBeChecked();
    expect(errors).toEqual([]);

    // 还原默认档，避免把 fast 留给后续用例（仍是真保存，不是 mock）
    await page.locator('[data-testid="speed-mid"]').check();
    await page.locator('[data-testid="save-btn"]').click();
    await expect(page.locator('[data-testid="toast"]')).toContainText('已保存全局参数');
  });

  test('高级页签：开发者模式权重和/payload/NM 校验', async ({ page }) => {
    await page.goto(APP);
    await paramsTab(page, 5);
    await page.locator('[data-testid="dev-panel"] summary').click();
    await expect(page.locator('[data-testid="w-sum"]')).toContainText('和 1.00');
    await expect(page.locator('[data-testid="payload-check"]')).toContainText('递增 ✓');
    await expect(page.locator('[data-testid="nm-check"]')).toContainText('N<M ✓');
  });

  test('改遗忘速度 → 待保存 + 保存 toast（真实 req_ 回执）', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="speed-fast"]').check();
    await expect(page.locator('[data-testid="changed-list"]')).toContainText('遗忘速度=快');
    await page.locator('[data-testid="save-btn"]').click();
    // 保存 = 内核真写 + param_save 审计，回执 request_id 为运行时生成（非固定种子）
    await expect(page.locator('[data-testid="toast"]')).toContainText(/已保存全局参数（req_/);
    await expect(page.locator('[data-testid="changed-list"]')).toHaveCount(0);
  });

  test('权重破坏 → 保存拦截', async ({ page }) => {
    await page.goto(APP);
    await paramsTab(page, 5);
    await page.locator('[data-testid="w-w_f"]').fill('0.5');
    await page.locator('[data-testid="save-btn"]').click();
    await expect(page.locator('[data-testid="toast"]')).toContainText('拦截');
  });

  test('几何：每个页签内两列网格同排同宽；系统页四卡 2×2', async ({ page }) => {
    await page.goto(APP);
    await expect(page.locator('[data-testid="params-page"]')).toBeVisible();
    // 一次 evaluate 量同一帧：异步数据/字体加载若在两次测量之间把页面顶下去，
    // 会把「同一行」误判成 30+px 的 y 差（Linux CI 字体更慢，Windows 本地不复现）。
    const boxes = (sels: string[]) => page.evaluate((list) => list.map((s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height, bottom: b.bottom };
    }), sels);
    const settle = () => page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    await page.evaluate(async () => { await document.fonts.ready; });
    await settle();

    // 记忆策略：生命周期在左、分类策略在右，同一行等高
    const [growth, taxonomy] = await boxes([
      '[data-testid="param-group-growth"]', '[data-testid="param-group-taxonomy"]',
    ]);
    expect(growth).not.toBeNull();
    expect(taxonomy).not.toBeNull();
    expect(growth!.x).toBeLessThan(taxonomy!.x);
    expect(Math.abs(growth!.y - taxonomy!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(growth!.w - taxonomy!.w)).toBeLessThanOrEqual(1);

    // 成本与队列：计价在左、补炼队列在右，同排等宽（顶部对齐，不强行拉高）
    await paramsTab(page, 3);
    await settle();
    const [cost, queue] = await boxes([
      '[data-testid="param-group-cost"]', '[data-testid="param-group-queue"]',
    ]);
    expect(cost).not.toBeNull();
    expect(queue).not.toBeNull();
    expect(Math.abs(cost!.w - queue!.w)).toBeLessThanOrEqual(1);
    expect(Math.abs(cost!.y - queue!.y)).toBeLessThanOrEqual(1);

    // 系统：数据位置 / 自动备份 同排，后台常驻 / 审计与同步 同排
    await paramsTab(page, 4);
    await settle();
    const [data, backup, shell, audit, share] = await boxes([
      '[data-testid="param-group-data"]', '[data-testid="param-group-backup"]',
      '[data-testid="param-group-shell"]', '[data-testid="param-group-audit"]',
      '[data-testid="param-group-share"]',
    ]);
    expect(data).not.toBeNull();
    expect(backup).not.toBeNull();
    expect(shell).not.toBeNull();
    expect(audit).not.toBeNull();
    expect(share).not.toBeNull();
    expect(data!.x).toBeLessThan(backup!.x);
    expect(Math.abs(data!.y - backup!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(data!.w - backup!.w)).toBeLessThanOrEqual(1);
    expect(shell!.y).toBeGreaterThan(data!.y);
    expect(Math.abs(shell!.y - audit!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(shell!.w - audit!.w)).toBeLessThanOrEqual(1);
    // 跨 Agent 共享：独占整行，位于系统两列之上方，宽度 = 数据位置 + 间距 + 自动备份
    expect(share!.y).toBeGreaterThan(shell!.y);
    expect(Math.abs(share!.w - (backup!.x + backup!.w - data!.x))).toBeLessThanOrEqual(2);

    // 高级：底层参数独占整行，宽度 = 系统页一整行
    await paramsTab(page, 5);
    await settle();
    const [dev] = await boxes(['[data-testid="param-group-dev"]']);
    expect(dev).not.toBeNull();
    expect(Math.abs(dev!.w - (backup!.x + backup!.w - data!.x))).toBeLessThanOrEqual(2);
  });

  test('几何：页签内纵向栈只留基线 12px 间距，不再出现大片空白', async ({ page }) => {
    await page.goto(APP);
    const gapOf = (upper: string, lower: string) => page.evaluate(([a, b]) => {
      const u = document.querySelector(a as string)!.getBoundingClientRect();
      const l = document.querySelector(b as string)!.getBoundingClientRect();
      return l.top - u.bottom;
    }, [upper, lower]);

    // 系统页：数据位置与自动备份同排，后台常驻与审计同排；行间保持 12px
    await paramsTab(page, 4);
    expect(Math.abs((await gapOf('[data-testid="param-group-data"]', '[data-testid="param-group-shell"]')) - 12)).toBeLessThanOrEqual(1.5);

    // 成本页：两列同排，无行间空白
    await paramsTab(page, 3);
    const cost = await page.locator('[data-testid="param-group-cost"]').boundingBox();
    const queue = await page.locator('[data-testid="param-group-queue"]').boundingBox();
    expect(cost).not.toBeNull();
    expect(queue).not.toBeNull();
    expect(Math.abs(cost!.y - queue!.y)).toBeLessThanOrEqual(1);
  });
});