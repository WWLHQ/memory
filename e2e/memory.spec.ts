// E2E 测试：记忆管理页（REQ-006 / P8）
// 自包含模式：自带静态服务（系统分配端口）serving dist/memory.html。
// 当前入口挂 MemoryManagementPage（六页签版），旧单表版 MemoryPage 已不在路由上。
// 注：账本无种子数据（真实账本诚实空态），测试覆盖空态渲染 + 六页签结构 + 无脚本异常。
// 写入流程由 e2e/write.spec.ts 独立覆盖（纯浏览器如实报 E_L0_LOCKED；真实加密写入在桌面主进程）。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, type StaticServer } from './servers.ts';

let APP = '';
let staticSrv: StaticServer | undefined;

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist'); // 端口 0：不与桌面服务/其它 spec 争用
  APP = `http://localhost:${staticSrv.port}/memory.html`;
});

test.afterAll(async () => {
  await staticSrv?.stop();
  await disconnectBrowser();
});

test.describe('记忆管理页', () => {
  test('空账本渲染诚实空态，无表格，无脚本异常', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="mm-page"]')).toBeVisible();
    // 无种子数据 → 空态文案出现（真实 0 条，不注入演示条目）
    await expect(page.locator('[data-testid="mm-empty-ledger"]')).toBeVisible();
    await expect(page.locator('[data-testid="mm-empty-ledger"]')).toContainText('账本暂无记忆（真实 0 条）');
    // 表格不可见（空账本不渲染 table）
    await expect(page.locator('[data-testid="memory-table"]')).not.toBeVisible();
    // 重复副条已删除（与页头同源信息），筛选条下直接是表格主体，不留空白占位
    await expect(page.locator('[data-testid="mm-truthbar"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="mm-page"]')).not.toContainText('六标签');
    // 2026-11-22：tagline 描述文字删除；标题下只剩一行真实读数（两个红框合成一行）
    await expect(page.locator('.p0-tagline')).toHaveCount(0);
    await expect(page.locator('[data-testid="mm-page"]')).not.toContainText('六个视图同源');
    const truth = page.locator('[data-testid="mm-truthline"]');
    await expect(truth).toHaveCount(1);
    for (const t of ['0 条记忆', '账本', '会话', 'L0', '冲突', '快照']) {
      await expect(truth).toContainText(t);
    }
    // 不再有第二条元信息行：页头只有这一行读数
    await expect(page.locator('[data-testid="mm-head"] .p0-ph-meta')).toHaveCount(0);
    await expect(page.locator('[data-testid="mm-head"] .p0-ph-sep')).toHaveCount(0);
    // 删掉重复副条后：筛选条与表格主体之间没有残留占位/空行
    const gapPx = await page.evaluate(() => {
      const f = document.querySelector('[data-testid="mm-filter"]');
      const body = document.querySelector('.mm-body');
      if (!f || !body) return -1;
      return body.getBoundingClientRect().top - f.getBoundingClientRect().bottom;
    });
    expect(gapPx, '筛选条与主体之间存在残留空白').toBeGreaterThanOrEqual(0);
    expect(gapPx).toBeLessThan(16);
    expect(errors).toEqual([]);
  });

  test('页面结构：三页签（记忆 / 待处理 / 分层）+ 筛选条可用 + 切页签不报错', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('.mm-tabstrip')).toHaveAttribute('aria-label', '记忆管理标签');
    for (const id of ['memory', 'attention', 'layers']) {
      await expect(page.locator(`[data-testid="mm-tab-${id}"]`)).toBeVisible();
    }
    // 旧状态页签与冲突/待重放/L0/个人页签已取消（裁决在 dispute.html、L0 在 security.html、个人记忆在 personal.html）
    for (const id of ['all', 'active', 'dormant', 'archived', 'deprecated', 'personal', 'conflict', 'review', 'l0']) {
      await expect(page.locator(`[data-testid="mm-tab-${id}"]`)).toHaveCount(0);
    }
    // 默认「记忆」页签带状态胶囊与筛选条
    await expect(page.locator('[data-testid="mm-filter"]')).toBeVisible();
    await expect(page.getByLabel('搜索记忆')).toBeVisible();
    for (const id of ['all', 'active', 'dormant', 'archived', 'deprecated']) {
      await expect(page.locator(`[data-testid="mm-status-${id}"]`)).toBeVisible();
    }

    // 切到「分层 L1–L6」应渲染真实分层卡片，再切回记忆
    await page.locator('[data-testid="mm-tab-layers"]').click();
    await expect(page.locator('[data-testid="mm-layer-cards"]')).toBeVisible();
    await expect(page.locator('[data-testid="layer-card-L1"]')).toBeVisible();
    await page.locator('[data-testid="mm-tab-attention"]').click();
    await expect(page.locator('[data-testid="mm-attention"]')).toBeVisible();
    await page.locator('[data-testid="mm-tab-memory"]').click();
    await expect(page.locator('[data-testid="mm-empty-ledger"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('几何：19px 标题 / 1180 内容宽 / 页头动作右对齐，无横向溢出', async ({ page }) => {
    await page.goto(APP);
    const m = await page.evaluate(() => {
      const h1 = document.querySelector('[data-testid="mm-head"] .mm-title-row h1') as HTMLElement | null;
      const t = document.querySelector('[data-testid="mm-truthline"]') as HTMLElement | null;
      const head = document.querySelector('[data-testid="mm-head"]') as HTMLElement | null;
      const actions = document.querySelector('[data-testid="mm-head"] .mm-head-actions') as HTMLElement | null;
      const pageEl = document.querySelector('.mm-library-app .mm-page') as HTMLElement | null;
      if (!h1 || !t || !head || !actions || !pageEl) return null;
      const a = h1.getBoundingClientRect();
      const b = t.getBoundingClientRect();
      const c = actions.getBoundingClientRect();
      const p = pageEl.getBoundingClientRect();
      const cs = getComputedStyle(head);
      const h1cs = getComputedStyle(h1);
      const pageCs = getComputedStyle(pageEl);
      return {
        fontSize: parseFloat(h1cs.fontSize),
        titleToTruth: b.top - a.bottom,
        headMarginBottom: parseFloat(cs.marginBottom),
        pageWidth: p.width,
        actionsRightGap: Math.abs((p.right - parseFloat(pageCs.paddingRight)) - c.right),
        overflowX: pageEl.scrollWidth - pageEl.clientWidth,
        headerHeight: head.getBoundingClientRect().height,
      };
    });
    expect(m).not.toBeNull();
    expect(m!.fontSize).toBeCloseTo(19, 0);
    expect(m!.pageWidth).toBeLessThanOrEqual(1180);
    expect(m!.titleToTruth).toBeGreaterThanOrEqual(0);
    expect(m!.titleToTruth).toBeLessThanOrEqual(10);
    expect(m!.headMarginBottom).toBeLessThanOrEqual(14);
    expect(m!.actionsRightGap).toBeLessThanOrEqual(2);
    expect(m!.overflowX).toBeLessThanOrEqual(1);
  });
});
