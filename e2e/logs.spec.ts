// E2E 测试：日志记录页（REQ-011 / P15）自包含（系统分配端口）
// 数据真相 = 内核审计账本：空账本 → 无事件流；纯浏览器无登录会话 → L0 授权如实提示需登录。
// 现行结构：4 个页签（0 日志流 / 1 异常 / 2 程序日志 / 3 L0 查阅）；面板 hidden 常驻，断言前先切页签。
// 程序运行日志卡在「程序日志」页签，纯浏览器如实标注不可用。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, type StaticServer } from './servers.ts';

let APP = '';
let staticSrv: StaticServer | undefined;

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist'); // 端口 0：不与桌面服务/其它 spec 争用
  APP = `http://localhost:${staticSrv.port}/logs.html`;
});

test.afterAll(async () => {
  await staticSrv?.stop();
  await disconnectBrowser();
});

/** 相对亮度（WCAG）：用于验证级别色在两套主题下都够对比 */
function hexLum(hex: string): number {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [hexLum(a), hexLum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** 切到指定页签（0 日志流 / 1 异常 / 2 程序日志 / 3 L0 查阅） */
async function logsTab(page: import('playwright-core').Page, i: 0 | 1 | 2 | 3): Promise<void> {
  await page.locator(`[data-testid="logs-tab-${i}"]`).click();
  await expect(page.locator(`[data-testid="logs-tab-${i}"]`)).toHaveAttribute('aria-selected', 'true');
}

test.describe('日志记录页 · 真实账本', () => {
  test('空账本：事件流为空态，无 n/a 告警、无红底错误行', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await expect(page.locator('[data-testid="logs-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="log-empty"]')).toContainText('账本暂无审计事件');
    await expect(page.locator('tr[data-testid^="log-"]')).toHaveCount(0);
    await expect(page.locator('tr.err-row')).toHaveCount(0);
    // 无日志 → 无缺 request_id 的 n/a 告警（R-LOG2 只在真实日志缺链时出现）
    await expect(page.locator('[data-testid="missing-warn"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="log-count"]')).toContainText('命中 0 条');
    expect(errors).toEqual([]);
  });

  test('程序运行日志卡：纯浏览器如实不可用，不渲染假日志', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await logsTab(page, 2);
    await expect(page.locator('[data-testid="program-log"]')).toBeVisible();
    await expect(page.locator('#programLogUnavailable')).toContainText('非桌面壳环境');
    await expect(page.locator('#programLog [data-testid="program-log-line"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('L0 授权：未登录 → 不渲染密码输入，如实提示需登录（不伪造解锁）', async ({ page }) => {
    await page.goto(APP);
    await logsTab(page, 3);
    await expect(page.locator('[data-testid="l0-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="l0-sample"]')).toContainText('[L0 已加密 · 需授权]');
    await expect(page.locator('[data-testid="l0-card"]')).toContainText('未登录（登录后生效）');
    await expect(page.locator('[data-testid="l0-pwd"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="l0-submit"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="l0-grant-id"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="l0-request"]')).toHaveCount(0);
  });

  test('过滤与仅异常开关：空账本仍为空（异常聚合各类计数为 0）', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="lf-form"]').selectOption('web');
    await expect(page.locator('[data-testid="log-count"]')).toContainText('命中 0 条');
    await page.locator('[data-testid="lf-abnormal"]').check();
    await expect(page.locator('[data-testid="log-empty"]')).toBeVisible();
    await logsTab(page, 1);
    // 现行设计：异常聚合卡常驻（有处置页跳转），空账本时各类计数必须为 0，不隐藏也不造假
    await expect(page.locator('[data-testid="error-aggr"]')).toBeVisible();
    await expect(page.locator('[data-testid="error-aggr"] .p0-aggr-item:not(.zero)')).toHaveCount(0);
    const items = page.locator('[data-testid="error-aggr"] .p0-aggr-item');
    expect(await items.count()).toBeGreaterThan(0);
    for (let i = 0; i < await items.count(); i += 1) {
      await expect(items.nth(i)).toContainText('× 0');
    }
    await logsTab(page, 0);
    await page.locator('[data-testid="lf-kw"]').fill('req_l03');
    await expect(page.locator('tr[data-testid^="log-"]')).toHaveCount(0);
  });

  test('空账本无可查阅审计的行（R-LOG6 需真实记录）', async ({ page }) => {
    await page.goto(APP);
    await expect(page.locator('[data-testid^="audit-"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="audit-modal"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="modal-close"]')).toHaveCount(0);
  });

  test('审计区无普通删除按钮（R-LOG8）', async ({ page }) => {
    await page.goto(APP);
    await expect(page.locator('[data-testid="logs-page"]')).not.toContainText('删除审计');
  });

  test('程序运行日志配色跟随皮肤：浅/深/跟随系统三态真实切换，级别色两套主题对比达标', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);

    const readVars = () => page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const panel = document.querySelector('[data-testid="program-log"]') as HTMLElement;
      return {
        theme: document.documentElement.getAttribute('data-theme') ?? '',
        bg: cs.getPropertyValue('--log-term-bg').trim(),
        ink: cs.getPropertyValue('--log-term-ink').trim(),
        warn: cs.getPropertyValue('--log-term-warn').trim(),
        err: cs.getPropertyValue('--log-term-err').trim(),
        track: cs.getPropertyValue('--log-term-scroll-track').trim(),
        panelBg: getComputedStyle(panel).backgroundColor,
      };
    });
    const apply = async (mode: 'light' | 'dark' | 'system') => {
      await page.evaluate((m) => localStorage.setItem('memdesk.shell.theme.v1', m), mode);
      await page.reload();
      await expect(page.locator('[data-testid="logs-page"]')).toBeVisible();
      await logsTab(page, 2);
    };

    // 浅色：浅底深字，级别色对浅底达标
    await apply('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const light = await readVars();
    expect(light.theme).toBe('light');
    expect(hexLum(light.bg)).toBeGreaterThan(0.8);
    for (const color of [light.ink, light.warn, light.err]) {
      expect(contrastRatio(color, light.bg)).toBeGreaterThanOrEqual(4.5);
    }

    // 深色：深底浅字，级别色对深底达标
    await apply('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const dark = await readVars();
    expect(dark.theme).toBe('dark');
    expect(hexLum(dark.bg)).toBeLessThan(0.08);
    for (const color of [dark.ink, dark.warn, dark.err]) {
      expect(contrastRatio(color, dark.bg)).toBeGreaterThanOrEqual(4.5);
    }
    // 同一面板的真实渲染底色随主题变化；滚动条轨道也不再写死深色
    expect(dark.panelBg).not.toBe(light.panelBg);
    expect(dark.track).not.toBe(light.track);

    // 跟随系统：系统深色 → 深色令牌；系统浅色 → 浅色令牌
    // 跟随系统：用可控的 matchMedia 桩验证「system → 解析系统深/浅色」；
    // 并发下 Chromium 的 emulateMedia 与 reload 会竞速，不能把系统偏好当稳定输入。
    await page.addInitScript(() => {
      const scheme = localStorage.getItem('e2e:color-scheme');
      if (scheme !== 'dark' && scheme !== 'light') return;
      const orig = window.matchMedia.bind(window);
      window.matchMedia = ((q: string) => {
        if (!q.includes('prefers-color-scheme')) return orig(q);
        return {
          matches: scheme === 'dark', media: q, onchange: null,
          addListener() {}, removeListener() {},
          addEventListener() {}, removeEventListener() {},
          dispatchEvent() { return false; },
        } as MediaQueryList;
      }) as typeof window.matchMedia;
    });
    await page.evaluate(() => localStorage.setItem('e2e:color-scheme', 'dark'));
    await apply('system');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect((await readVars()).theme).toBe('dark');
    await page.evaluate(() => localStorage.setItem('e2e:color-scheme', 'light'));
    await page.reload();
    await expect(page.locator('[data-testid="logs-page"]')).toBeVisible();
    await logsTab(page, 2);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect((await readVars()).theme).toBe('light');
    expect(errors).toEqual([]);
  });
});
