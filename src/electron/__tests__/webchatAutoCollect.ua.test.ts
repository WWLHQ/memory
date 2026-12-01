import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 假 BrowserWindow：不连真 Electron，只把「UA 是否在 loadURL 前被改写」这件事变成可断言的调用序列。
const H = vi.hoisted(() => {
  const created: Array<{
    options: Record<string, unknown>;
    appliedUa: string | null;
    execCount: number;
  }> = [];
  const events: string[] = [];
  const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36 Electron/45.1.0';

  class FakeBrowserWindow {
    options: Record<string, unknown>;
    webContents: {
      getUserAgent: () => string;
      setUserAgent: (ua: string) => void;
      /** settleNav 注入前等导航落地要读它；假窗口恒返回已加载完成 */
      isLoading: () => boolean;
      setWindowOpenHandler: (h: unknown) => void;
      loadURL: (url: string) => Promise<void>;
      executeJavaScript: (src: string) => Promise<unknown>;
      openHandler?: unknown;
      appliedUa: string | null;
    };
    destroyed = false;

    constructor(options: Record<string, unknown>) {
      this.options = options;
      this.webContents = {
        appliedUa: null,
        isLoading: () => false,
        getUserAgent: () => { events.push('get-ua'); return DEFAULT_UA; },
        setUserAgent: (ua: string) => {
          events.push(`set-ua:${ua}`);
          this.webContents.appliedUa = ua;
          const rec = created.find((x) => x.options === this.options);
          if (rec) rec.appliedUa = ua;
        },
        setWindowOpenHandler: (h: unknown) => { events.push('popup-handler'); this.webContents.openHandler = h; },
        loadURL: async (url: string) => { events.push(`load:${url}`); },
        executeJavaScript: async () => {
          events.push('exec');
          const rec = created.find((x) => x.options === this.options)!;
          rec.execCount += 1;
          // 第一针注入 core.js；第二针取驱动结果。needRelogin 让这一轮零点击、不发网络请求。
          return rec.execCount === 2
            ? { items: [], chats: [], steps: [], needRelogin: true }
            : undefined;
        },
      };
      created.push({ options, appliedUa: null, execCount: 0 });
    }
    loadURL(url: string): Promise<void> { return this.webContents.loadURL(url); }
    on(): void {}
    show(): void {}
    focus(): void {}
    destroy(): void { this.destroyed = true; }
    isDestroyed(): boolean { return this.destroyed; }
  }

  return { created, events, FakeBrowserWindow, DEFAULT_UA };
});

vi.mock('electron', () => ({ BrowserWindow: H.FakeBrowserWindow }));

import { createWebchatAutoCollector } from '../webchatAutoCollect.ts';

function makeDeps() {
  const root = mkdtempSync(join(tmpdir(), 'mam-ua-test-'));
  const core = join(root, 'core.js');
  writeFileSync(core, 'void 0;', 'utf8');
  return {
    root: () => root,
    coreJsPath: () => core,
    ingest: () => ({ port: 8201, token: 'test' }),
    exportDir: () => join(root, 'exports'),
    log: () => {},
  };
}

function assertCleanUaApplied(index: number): void {
  const rec = H.created[index];
  expect(rec).toBeTruthy();
  expect(rec.appliedUa).toBeTruthy();
  expect(rec.appliedUa!.toLowerCase()).not.toContain('electron');
  expect(rec.appliedUa).toContain('Chrome/131.0.0.0');
  const setAt = H.events.findIndex((e) => e.startsWith('set-ua:'));
  const loadAt = H.events.findIndex((e) => e.startsWith('load:'));
  expect(setAt).toBeGreaterThanOrEqual(0);
  expect(loadAt).toBeGreaterThanOrEqual(0);
  expect(setAt).toBeLessThan(loadAt);
}

describe('采集器两类窗口都剥掉 Electron UA 标记', () => {
  beforeEach(() => {
    H.created.length = 0;
    H.events.length = 0;
  });

  it('登录窗在 loadURL 前剥离，且沿用 persist 分区', async () => {
    const c = createWebchatAutoCollector(makeDeps());
    try {
      const r = await c.openLogin('deepseek');
      expect(r.ok).toBe(true);
      expect(H.created).toHaveLength(1);
      expect((H.created[0].options.webPreferences as Record<string, unknown>).partition)
        .toBe('persist:webchat-deepseek');
      assertCleanUaApplied(0);
      expect(c.state().loginWindows).toEqual(['deepseek']);
    } finally {
      c.stop();
    }
  });

  it('隐藏采集窗在 loadURL 前剥离', async () => {
    const c = createWebchatAutoCollector(makeDeps());
    try {
      const summary = await c.runNow();
      expect(summary.results[0].status).toBe('need_relogin');
      expect(H.created).toHaveLength(1);
      expect(H.created[0].options.show).toBe(false);
      assertCleanUaApplied(0);
      expect(H.events).toContain('popup-handler');
    } finally {
      c.stop();
    }
  });
});

// ── 智谱详情 loadURL 中断不再吞整条（2026-11-30：ERR_ABORTED(-3) → 抽取 0 + 快照没落） ──
describe('智谱详情页导航中断不跳过抽取', () => {
  it('源码锁：详情 loadURL 单独 try/catch，中断只记日志，settle 与抽取在外层照常执行', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(process.cwd(), 'src', 'electron', 'webchatAutoCollect.ts'), 'utf8');
    // 详情 loadURL 被内层 try 单独包住，catch 里只记 detail-nav-aborted
    expect(src).toContain('await withTimeout(win.loadURL(detailUrl)');
    expect(src).toContain("deps.log('webchat-auto:detail-nav-aborted'");
    const inner = src.indexOf('await withTimeout(win.loadURL(detailUrl)');
    expect(inner).toBeGreaterThan(0);
    const innerCatch = src.indexOf("deps.log('webchat-auto:detail-nav-aborted'", inner);
    const settle = src.indexOf('await settleNav();', innerCatch);
    expect(innerCatch).toBeGreaterThan(inner);
    // settleNav 与 core.js 注入在 inner catch 之后（不在被跳过的分支里）
    expect(settle).toBeGreaterThan(innerCatch);
    expect(src.indexOf('buildDetailExtractScript', settle)).toBeGreaterThan(settle);
  });
});

// ── 补不全根因（2026-11-30）：sweep 游标推进 + break 条件 ──
// ── 2026-12-01 升级：游标从数组下标改稳定会话键（虚拟列表重载下标漂移）──
describe('补齐历史游标推进', () => {
  it('源码锁：sweep 用 cursorKey 稳定键推进，break 只认 reachedEnd/不可采，不再 exported===0 就停', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(process.cwd(), 'src', 'electron', 'webchatAutoCollect.ts'), 'utf8');
    expect(src).toContain('let cursor = 0;');
    expect(src).toContain('let cursorKey = \'\';');
    expect(src).toContain('{ startAt: cursor, startKey: cursorKey, maxAttempts: plan.maxAttempts }');
    expect(src).toContain('if (r.reachedEnd) break;');
    expect(src).toContain('cursorKey = nextKey;');
    expect(src).toContain('cursor = next;');
    // 旧的两处致命写法必须消失：sweep 循环内不再写死 startAt=0，也不再 exported===0 就停
    const loopStart = src.indexOf('let cursor = 0;');
    const loopEnd = src.indexOf('const base = last ??', loopStart);
    const loopBody = src.slice(loopStart, loopEnd);
    expect(loopBody).not.toContain('startAt: 0');
    expect(loopBody).not.toContain('r.exported === 0');
  });

  // 2026-12-01：整站状态不能取最后一批 base.status——中间批真出错会被末批空尾批 no_new 盖掉。
  it('源码锁：sweep 整站状态跨批聚合，异常优先于末批；不再 status 直接取 base.status', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(process.cwd(), 'src', 'electron', 'webchatAutoCollect.ts'), 'utf8');
    expect(src).toContain('let worstStatus:');
    expect(src).toContain('let worstReason');
    expect(src).toContain('const status = worstStatus ??');
    expect(src).toMatch(/status,\s*reason,/);
    // 旧的致命写法必须消失：return 对象里 status 直接赋值（末批状态盖全局）
    const tail = src.slice(src.indexOf('const status = worstStatus'));
    expect(tail).not.toContain("status: exported > 0 ? 'exported' : base.status");
  });
});
