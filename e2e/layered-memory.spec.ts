// 记忆层级管理页 E2E（REQ-006 / P8 · 19.11；2026-12-04 设计稿结构）
// 自包含模式：自带静态服务（系统分配端口）serving dist。该页为独立入口（无登录门控）；
// 数据真相 = 本机账本；纯浏览器无 home 会话/主进程密钥环，L0 输入不渲染，页面如实降级。
import { test, expect, disconnectBrowser, collectErrors } from './harness.ts';
import { startStatic, type StaticServer } from './servers.ts';

let APP = '';
let staticSrv: StaticServer | undefined;

test.beforeAll(async () => {
  staticSrv = await startStatic(0, 'dist'); // 端口 0：不与桌面服务/其它 spec 争用
  APP = `http://localhost:${staticSrv.port}/memory-layered.html`;
});

test.afterAll(async () => {
  await staticSrv?.stop();
  await disconnectBrowser();
});

test.describe('记忆层级管理页', () => {
  test('空账本渲染空态提示，层轨道七层齐全，L0 四卡可见，无脚本异常', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-testid="layered-memory-page"]')).toBeVisible();
    await page.locator('[data-testid="layered-tab-browse"]').click();
    await expect(page.locator('[data-testid="memory-empty"]')).toBeVisible();
    await expect(page.locator('[data-testid="goto-write"]')).toBeVisible();
    // 层轨道：L6→L0 七个 chip，空账本计数 0；旧六卡/三列网格不复活
    await expect(page.locator('[data-testid="layer-strip"] .lchip')).toHaveCount(7);
    for (const id of ['L6', 'L5', 'L4', 'L3', 'L2', 'L1', 'L0']) {
      await expect(page.locator(`[data-testid="layer-chip-${id}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-testid="layer-card-L1"]')).toHaveCount(0);
    // 空账本用空态卡替代单表（有账本才渲染表）
    await expect(page.locator('[data-testid="L1-table"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="memory-empty"]')).toContainText('去写入页');

    // L0 页：会话 / 密文概况 / 本人直读 / 访问审计 + 条目卡
    await page.locator('[data-testid="layered-tab-l0"]').click();
    await expect(page.locator('[data-testid="l0-bar"]')).toBeVisible();
    await expect(page.locator('[data-testid="l0-self-read"]')).toBeVisible();
    await expect(page.locator('[data-testid="l0-entries"]')).toBeVisible();
    await expect(page.locator('[data-testid="l0-empty"]')).toContainText('未解锁');
    expect(errors).toEqual([]);
  });

  test('未登录：L0 授权框只读提示，不渲染密码/grant 输入（不伪造身份）', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="layered-tab-l0"]').click();
    await expect(page.locator('[data-testid="l0-bar"]')).toBeVisible();
    await expect(page.locator('[data-testid="l0-bar"]')).toContainText('未登录 · 登录后生效');
    await expect(page.locator('[data-testid="l0-bar"]')).toContainText('已锁定');
    await expect(page.locator('[data-testid="l0-pwd"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="l0-grant-id"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="l0-unlock"]')).toHaveCount(0);
    // 未登录不能锁定/直读，但失败次数按账本审计如实显示（读取中/未取数/次数）
    await expect(page.locator('[data-testid="l0-lock"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="l0-lock"]')).toBeDisabled();
    await expect(page.locator('[data-testid="l0-self-browse"]')).toBeDisabled();
  });

  test('概览真实读数 + 层阶梯 L6→L0 + 规则页阈值/安全/规格', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(APP);
    const sum = page.locator('[data-testid="layered-summary"]');
    await expect(sum).toBeVisible();
    await expect(sum).toContainText('记忆总数');
    await expect(sum).toContainText('层填充');
    // 阶梯：七层各一行，L0 自身列不适用（不用假数）
    await expect(page.locator('.layered-page .ladder-row[data-layer]')).toHaveCount(7);
    await expect(page.locator('.layered-page .ladder-row[data-layer="L0"]')).toContainText('L0');
    // 旧结构（六卡/流动条/规则语义）不复活
    await expect(page.locator('[data-testid="layered-flow"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="layered-layer-grid"]')).toHaveCount(0);

    await page.locator('[data-testid="layered-tab-rules"]').click();
    await expect(page.locator('[data-testid="layered-rules"]')).toBeVisible();
    // 阈值表读当前 growth config（六层，可编辑入口）
    await expect(page.locator('[data-testid="thr-table"]')).toBeVisible();
    await expect(page.locator('[data-testid="thr-table"] tbody tr')).toHaveCount(6);
    await expect(page.locator('[data-testid="thr-edit"]')).toBeVisible();
    await expect(page.locator('[data-testid="thr-table"]')).toContainText('L1');
    await expect(page.locator('[data-testid="thr-table"]')).toContainText('上限');
    // 层规格：L0–L6 七行，L0 不适用
    for (const id of ['L6', 'L5', 'L4', 'L3', 'L2', 'L1', 'L0']) {
      await expect(page.locator(`[data-testid="spec-${id}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-testid="spec-L0"]')).toContainText('不适用');
    await expect(page.locator('[data-testid="spec-L5"]')).toContainText('≤60 字');
    // L0 安全卡给出真实策略
    await expect(page.locator('[data-testid="layered-rules"]')).toContainText('AES-256');
    await expect(page.locator('[data-testid="layered-rules"]')).toContainText('5 次失败');
    expect(errors).toEqual([]);
  });

  test('几何：层轨道七 chip 同宽同高，宽屏单行不溢出', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(APP);
    await page.locator('[data-testid="layered-tab-browse"]').click();
    await expect(page.locator('[data-testid="layer-strip"]')).toBeVisible();
    const m = await page.evaluate(() => {
      const ids = ['L6', 'L5', 'L4', 'L3', 'L2', 'L1', 'L0'];
      const strip = document.querySelector('[data-testid="layer-strip"]') as HTMLElement;
      const sr = strip.getBoundingClientRect();
      return {
        stripLeft: sr.left,
        stripRight: sr.right,
        stripWidth: sr.width,
        chips: ids.map((id) => {
          const el = document.querySelector(`[data-testid="layer-chip-${id}"]`) as HTMLElement;
          const r = el.getBoundingClientRect();
          return { id, x: r.x, y: r.y, w: r.width, h: r.height, right: r.right };
        }),
      };
    });
    expect(m.chips.length).toBe(7);
    // 单行：y 全部一致
    for (const c of m.chips) expect(Math.abs(c.y - m.chips[0].y)).toBeLessThanOrEqual(1);
    // 同宽：七列等分
    for (const c of m.chips) expect(Math.abs(c.w - m.chips[0].w)).toBeLessThanOrEqual(1);
    expect(m.chips[0].h).toBeGreaterThan(30);
    // 不溢出轨道容器
    expect(m.chips[0].x).toBeGreaterThanOrEqual(m.stripLeft - 1);
    expect(m.chips[6].right).toBeLessThanOrEqual(m.stripRight + 1);
  });

  test('几何：页面可滚到内容末尾（详情不吸附不裁切）+ 选中行浅色主题可读', async ({ page }) => {
    await page.goto(APP);
    await page.locator('[data-testid="layered-tab-browse"]').click();
    const scroll = await page.evaluate(() => {
      const el = document.querySelector('.layered-page') as HTMLElement | null;
      if (!el) return null;
      el.scrollTop = el.scrollHeight;
      return { top: el.scrollTop, sh: el.scrollHeight, ch: el.clientHeight };
    });
    expect(scroll).not.toBeNull();
    if (scroll!.sh > scroll!.ch) {
      expect(scroll!.top + scroll!.ch).toBeGreaterThanOrEqual(scroll!.sh - 2);
    }
    // 详情卡不吸附视口（长内容随页滚到底，不被裁掉）
    const pos = await page.evaluate(() => {
      const d = document.querySelector('.layered-page .detail') as HTMLElement | null;
      return d ? getComputedStyle(d).position : 'absent';
    });
    expect(pos === 'absent' || pos === 'static').toBe(true);
    // 选中行：主题自适应底色 + 正文颜色由主题变量给出（不是固定深蓝配深字）
    const sel = await page.evaluate(() => {
      const tr = document.createElement('tr');
      tr.className = 'row sel';
      tr.innerHTML = '<td class="ldim">x</td>';
      const tbody = document.createElement('tbody');
      tbody.appendChild(tr);
      const table = document.createElement('table');
      table.className = 'layer-table';
      table.appendChild(tbody);
      const host = document.querySelector('.layered-page') ?? document.body;
      host.appendChild(table);
      const cs = getComputedStyle(tr.querySelector('td') as HTMLElement);
      const out = { bg: cs.backgroundColor, color: cs.color };
      table.remove();
      return out;
    });
    expect(sel.bg).not.toBe('rgb(26, 51, 82)'); // 旧固定深蓝已移除
    expect(sel.color).not.toBe(sel.bg); // 文字色不与底色相同（可读）
  });

  test('L0 固定 5 分钟连续会话：无自定义超时/本地口令配置', async ({ page }) => {
    await page.goto(APP);
    await expect(page.locator('[data-testid="l0-timeout"]')).toHaveCount(0);
    const keys = await page.evaluate(() => Object.keys(localStorage));
    expect(keys).not.toContain('l0_auto_lock_minutes');
    expect(keys).not.toContain('l0_pwd');
  });

  test('响应式：1280 宽保持左表单 + 右 360 详情，详情在视口内', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(APP);
    await page.locator('[data-testid="layered-tab-browse"]').click();
    await expect(page.locator('[data-testid="detail"]')).toBeVisible();
    const m = await page.evaluate(() => {
      const browse = document.querySelector('.layered-page .browse') as HTMLElement | null;
      const left = document.querySelector('.layered-page .browse > .card') as HTMLElement | null;
      const detail = document.querySelector('.layered-page .detail') as HTMLElement | null;
      const r = detail?.getBoundingClientRect();
      const lr = left?.getBoundingClientRect();
      return {
        vw: window.innerWidth,
        tracks: browse ? getComputedStyle(browse).gridTemplateColumns.trim().split(/\s+/).map(parseFloat) : [],
        leftRight: lr?.right ?? null,
        detail: r ? { x: r.x, y: r.y, w: r.width, right: r.right } : null,
        detailPosition: detail ? getComputedStyle(detail).position : null,
      };
    });
    expect(m.detail).not.toBeNull();
    expect(m.tracks.length).toBe(2);
    expect(Math.abs(m.tracks[1] - 360)).toBeLessThanOrEqual(1);
    expect(m.tracks[0]).toBeGreaterThan(0);
    // 左右不重叠，详情右边界在视口内
    expect(m.leftRight!).toBeLessThanOrEqual(m.detail!.x + 0.5);
    expect(m.detail!.w).toBeGreaterThan(200);
    expect(m.detail!.right).toBeLessThanOrEqual(m.vw + 0.5);
    expect(m.detail!.x).toBeGreaterThanOrEqual(0);
    expect(m.detailPosition).toBe('static');
  });

  test('响应式：1000 宽单列 + 详情悬浮抽屉，可滚到末尾且不裁切', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.goto(APP);
    await page.locator('[data-testid="layered-tab-browse"]').click();
    await expect(page.locator('[data-testid="detail"]')).toBeVisible();
    // 空账本无选中项：显式加 detail-open 触发真实窄屏抽屉样式（与有选中项时同一规则）
    await page.evaluate(() => document.querySelector('.layered-page .detail')?.classList.add('detail-open'));
    const m = await page.evaluate(() => {
      const browse = document.querySelector('.layered-page .browse') as HTMLElement | null;
      const detail = document.querySelector('.layered-page .detail') as HTMLElement;
      const cs = getComputedStyle(detail);
      const filler = document.createElement('div');
      filler.style.height = '2000px';
      filler.textContent = 'x';
      detail.appendChild(filler);
      detail.scrollTop = detail.scrollHeight;
      const r = detail.getBoundingClientRect();
      return {
        vw: window.innerWidth,
        tracks: browse ? getComputedStyle(browse).gridTemplateColumns.trim().split(/\s+/).length : 0,
        position: cs.position,
        overflowY: cs.overflowY,
        zIndex: cs.zIndex,
        rect: { x: r.x, w: r.width, right: r.right },
        scrollable: detail.scrollHeight > detail.clientHeight,
        reachedBottom: detail.scrollTop + detail.clientHeight >= detail.scrollHeight - 2,
      };
    });
    expect(m.tracks).toBe(1);
    expect(m.position).toBe('fixed');
    expect(['auto', 'scroll']).toContain(m.overflowY);
    expect(Number(m.zIndex)).toBeGreaterThan(0);
    expect(m.rect.right).toBeLessThanOrEqual(m.vw + 0.5);
    expect(m.rect.x).toBeGreaterThanOrEqual(0);
    expect(m.rect.w).toBeLessThanOrEqual(440 + 0.5);
    expect(m.scrollable).toBe(true);
    expect(m.reachedBottom).toBe(true);
  });

  test('响应式：1400 宽保持右列常驻（详情不悬浮）', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(APP);
    await page.locator('[data-testid="layered-tab-browse"]').click();
    await expect(page.locator('[data-testid="detail"]')).toBeVisible();
    const m = await page.evaluate(() => {
      const browse = document.querySelector('.layered-page .browse') as HTMLElement | null;
      const detail = document.querySelector('.layered-page .detail') as HTMLElement;
      const r = detail.getBoundingClientRect();
      return {
        vw: window.innerWidth,
        tracks: browse ? getComputedStyle(browse).gridTemplateColumns.trim().split(/\s+/).map(parseFloat) : [],
        position: getComputedStyle(detail).position,
        right: r.right,
      };
    });
    expect(m.tracks.length).toBe(2);
    expect(Math.abs(m.tracks[1] - 360)).toBeLessThanOrEqual(1);
    expect(m.position).toBe('static');
    expect(m.right).toBeLessThanOrEqual(m.vw + 0.5);
  });
});
