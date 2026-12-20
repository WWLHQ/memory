// 批次167：网页自动采集的两类真实窗口行为（隐藏采集窗 / 登录窗）。
// 覆盖：隐藏窗风控选项与新窗口拦截、补齐历史同站复用隐藏窗且轮末销毁、
// 登录窗可见/复用/relogins 落盘、关登录窗触发真实补采改写站点状态、加载失败不残留不误补采、stop 收尾。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const H = vi.hoisted(() => {
  type Handler = (details: { url?: string }) => { action: string };
  type Rec = {
    options: Record<string, unknown>;
    site: string;
    kind: 'hidden' | 'login';
    win: FakeWin;
    loads: string[];
    execCount: number;
    appliedUa: string | null;
    uaAtLoad: string | null;
    showCount: number;
    focusCount: number;
    openHandler?: Handler;
    handlers: Record<string, Array<() => void>>;
  };
  class FakeWin {
    options: Record<string, unknown>;
    destroyed = false;
    rec!: Rec;
    webContents: {
      getUserAgent: () => string;
      setUserAgent: (ua: string) => void;
      isLoading: () => boolean;
      setWindowOpenHandler: (h: Handler) => void;
      loadURL: (url: string) => Promise<void>;
      executeJavaScript: (src: string) => Promise<unknown>;
      getURL: () => string;
    };

    constructor(options: Record<string, unknown>) {
      this.options = options;
      const wp = (options.webPreferences ?? {}) as Record<string, unknown>;
      const partition = String(wp.partition ?? '');
      const site = partition.replace(/^persist:webchat-/, '');
      const rec: Rec = {
        options, site, kind: options.show === false ? 'hidden' : 'login', win: this,
        loads: [], execCount: 0, appliedUa: null, uaAtLoad: null, showCount: 0, focusCount: 0,
        handlers: {},
      };
      this.rec = rec;
      created.push(rec);
      this.webContents = {
        getUserAgent: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36 Electron/45.1.0',
        setUserAgent: (ua: string) => { rec.appliedUa = ua; },
        isLoading: () => false,
        setWindowOpenHandler: (h: Handler) => { rec.openHandler = h; },
        loadURL: async (url: string) => {
          rec.uaAtLoad = rec.appliedUa;
          rec.loads.push(url);
          if (failSites.has(rec.site)) throw new Error(`loadURL failed: ${url}`);
        },
        executeJavaScript: async () => {
          rec.execCount += 1;
          // 每个采集批次：第 1 针注入 core.js，第 2 针取驱动结果
          if (rec.execCount % 2 === 1) return undefined;
          return driverResults.length > 0
            ? driverResults.shift()
            : { items: [], chats: [], steps: [], needRelogin: true };
        },
        getURL: () => '',
      };
    }
    loadURL(url: string): Promise<void> { return this.webContents.loadURL(url); }
    on(event: string, cb: () => void): void {
      (this.rec.handlers[event] ??= []).push(cb);
    }
    show(): void { this.rec.showCount += 1; }
    focus(): void { this.rec.focusCount += 1; }
    destroy(): void {
      if (this.destroyed) return;
      this.destroyed = true;
      for (const cb of this.rec.handlers.closed ?? []) cb();
    }
    isDestroyed(): boolean { return this.destroyed; }
  }

  const created: Rec[] = [];
  const failSites = new Set<string>();
  const driverResults: unknown[] = [];
  return { created, failSites, driverResults, FakeWin };
});

vi.mock('electron', () => ({ BrowserWindow: H.FakeWin }));

import { createWebchatAutoCollector } from '../webchatAutoCollect.ts';
import { DEFAULT_AUTO_CONFIG, readAutoState, writeAutoConfig } from '../webchatAutoConfig.ts';

const roots: string[] = [];

beforeEach(() => {
  H.created.length = 0;
  H.failSites.clear();
  H.driverResults.length = 0;
});

afterEach(() => {
  while (roots.length > 0) {
    try { rmSync(roots.pop()!, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
async function waitFor(fn: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await sleep(10);
  }
}

function makeDeps(sites: string[], logs: Array<{ event: string; data?: Record<string, unknown>; level?: string }>) {
  const root = mkdtempSync(join(tmpdir(), 'mam-win-test-'));
  roots.push(root);
  const core = join(root, 'core.js');
  writeFileSync(core, 'void 0;', 'utf8');
  writeAutoConfig(root, { ...DEFAULT_AUTO_CONFIG, enabled: false, sites });
  return {
    root: () => root,
    coreJsPath: () => core,
    ingest: () => ({ port: 8201, token: 'test' }),
    exportDir: () => join(root, 'exports'),
    log: (event: string, data?: Record<string, unknown>, level?: string) => { logs.push({ event, data, level }); },
  };
}

describe('网页自动采集窗口行为：隐藏采集窗', () => {
  it('隐藏窗用隔离分区 + 关闭节流 + 剥 UA 后才 loadURL；新窗口一律 deny 并记 warn；采完销毁', async () => {
    const logs: Array<{ event: string; data?: Record<string, unknown>; level?: string }> = [];
    const c = createWebchatAutoCollector(makeDeps(['deepseek'], logs));
    try {
      const summary = await c.runNow();
      expect(summary.results[0].status).toBe('need_relogin');
      expect(H.created).toHaveLength(1);
      const rec = H.created[0];
      expect(rec.kind).toBe('hidden');
      expect(rec.options).toMatchObject({ show: false, paintWhenInitiallyHidden: true });
      expect(rec.options.webPreferences).toMatchObject({
        partition: 'persist:webchat-deepseek',
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      });
      expect(rec.uaAtLoad).toBeTruthy();
      expect(rec.uaAtLoad!.toLowerCase()).not.toContain('electron');
      expect(rec.uaAtLoad).toContain('Chrome/131.0.0.0');

      expect(rec.openHandler).toBeTruthy();
      expect(rec.openHandler!({ url: 'https://example.com/agreement' })).toEqual({ action: 'deny' });
      const denied = logs.find((l) => l.event === 'webchat-auto:popup-denied');
      expect(denied).toBeTruthy();
      expect(denied!.level).toBe('warn');
      expect(denied!.data).toMatchObject({ site: 'deepseek' });
      expect(rec.win.isDestroyed()).toBe(true);
    } finally {
      c.stop();
    }
  });

  it('补齐历史多批复用同一隐藏窗（不每批重建），整轮结束销毁', async () => {
    const logs: Array<{ event: string; data?: Record<string, unknown>; level?: string }> = [];
    H.driverResults.push(
      { items: ['a', 'b'], chats: [], steps: [], skipped: 1, attempts: 1, nextStart: 1, cursorKey: 'row-b', reachedEnd: false },
      { items: ['a', 'b'], chats: [], steps: [], attempts: 0, skipped: 0, reachedEnd: true },
    );
    const c = createWebchatAutoCollector(makeDeps(['deepseek'], logs));
    try {
      const summary = await c.sweepNow();
      expect(summary.trigger).toBe('sweep');
      expect(H.created).toHaveLength(1);
      const rec = H.created[0];
      expect(rec.loads).toHaveLength(2);
      expect(summary.results[0].status).toBe('no_new');
      expect(summary.results[0].exported).toBe(0);
      expect(summary.results[0].reason).toContain('补齐历史已扫到底');
      expect(rec.win.isDestroyed()).toBe(true);
    } finally {
      c.stop();
    }
  });
});

describe('网页自动采集窗口行为：登录窗', () => {
  it('openLogin 建可见窗、同分区、剥 UA 在 loadURL 前；写 relogins；再次调用复用并 show/focus', async () => {
    const logs: Array<{ event: string; data?: Record<string, unknown>; level?: string }> = [];
    const deps = makeDeps(['deepseek'], logs);
    const c = createWebchatAutoCollector(deps);
    try {
      const r = await c.openLogin('deepseek');
      expect(r.ok).toBe(true);
      expect(H.created).toHaveLength(1);
      const rec = H.created[0];
      expect(rec.kind).toBe('login');
      expect(rec.options.show).not.toBe(false);
      expect(rec.options.webPreferences).toMatchObject({ partition: 'persist:webchat-deepseek', backgroundThrottling: false });
      expect(rec.uaAtLoad).toBeTruthy();
      expect(rec.uaAtLoad!.toLowerCase()).not.toContain('electron');
      expect(rec.loads).toHaveLength(1);
      expect(rec.handlers.closed).toHaveLength(1);

      const st = c.state();
      expect(st.loginWindows).toEqual(['deepseek']);
      expect(typeof st.relogins.deepseek).toBe('number');
      expect(st.relogins.deepseek).toBeGreaterThan(0);
      const persisted = readAutoState(deps.root());
      expect(persisted.relogins.deepseek).toBe(st.relogins.deepseek);

      const r2 = await c.openLogin('deepseek');
      expect(r2.ok).toBe(true);
      expect(H.created).toHaveLength(1);
      expect(rec.showCount).toBe(1);
      expect(rec.focusCount).toBe(1);
      expect(rec.loads).toHaveLength(1);
    } finally {
      c.stop();
    }
  });

  it('关闭登录窗触发真实补采：隐藏窗跑完自动销毁，lastRound 换成该站真实结果', async () => {
    const logs: Array<{ event: string; data?: Record<string, unknown>; level?: string }> = [];
    const c = createWebchatAutoCollector(makeDeps(['deepseek'], logs));
    try {
      await c.openLogin('deepseek');
      const loginWin = H.created[0];
      expect(loginWin.kind).toBe('login');

      loginWin.win.destroy(); // 用户关掉登录窗（Electron destroy/关闭都会触发 closed）

      await waitFor(() => (c.state().lastRound?.results ?? []).some((r) => r.site === 'deepseek'));
      const st = c.state();
      expect(st.loginWindows).toEqual([]);
      const res = st.lastRound!.results.find((r) => r.site === 'deepseek')!;
      expect(res.status).toBe('need_relogin');
      expect(res.reason).toContain('当前是登录/找回密码页');
      expect(H.created).toHaveLength(2);
      const hidden = H.created[1];
      expect(hidden.kind).toBe('hidden');
      expect(hidden.site).toBe('deepseek');
      expect(hidden.win.isDestroyed()).toBe(true);
      const verified = logs.find((l) => l.event === 'webchat-auto:login-verify');
      expect(verified?.data).toMatchObject({ site: 'deepseek', status: 'need_relogin' });
    } finally {
      c.stop();
    }
  });

  it('openLogin 加载失败：返回明确错误、销毁窗口并从名单摘除，不误触发登录后补采', async () => {
    const logs: Array<{ event: string; data?: Record<string, unknown>; level?: string }> = [];
    H.failSites.add('deepseek');
    const c = createWebchatAutoCollector(makeDeps(['deepseek'], logs));
    try {
      const r = await c.openLogin('deepseek');
      expect(r.ok).toBe(false);
      expect(r.error).toContain('打开登录窗口失败');
      expect(H.created).toHaveLength(1);
      expect(H.created[0].win.isDestroyed()).toBe(true);
      expect(c.state().loginWindows).toEqual([]);
      expect(c.state().relogins.deepseek).toBeUndefined();

      await sleep(40);
      expect(H.created).toHaveLength(1);
      expect(logs.some((l) => l.event === 'webchat-auto:login-verify')).toBe(false);
    } finally {
      c.stop();
    }
  });

  it('stop() 销毁已打开的登录窗并清名单；停止后关闭登录窗不再触发补采', async () => {
    const logs: Array<{ event: string; data?: Record<string, unknown>; level?: string }> = [];
    const c = createWebchatAutoCollector(makeDeps(['deepseek'], logs));
    try {
      await c.openLogin('deepseek');
      const loginWin = H.created[0];
      c.stop();
      expect(loginWin.win.isDestroyed()).toBe(true);
      expect(c.state().loginWindows).toEqual([]);
      await sleep(40);
      expect(H.created).toHaveLength(1);
      expect(logs.some((l) => l.event === 'webchat-auto:login-verify')).toBe(false);
    } finally {
      c.stop();
    }
  });
});
