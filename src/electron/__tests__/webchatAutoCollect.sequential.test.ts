// 轮采纪律（2026-12-01 用户要求）：一站采完 → 销毁该站隐藏窗口 → 下一站再建。
//
// 之前: 采集动作串行，但窗口按站点长期复用 → 一轮跑完 7 个站点，7 个渲染进程全留在内存里
// （实测私有内存约 3.2 GB）。现在任意时刻最多一个采集渲染进程。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const H = vi.hoisted(() => {
  const created: Array<{
    options: Record<string, unknown>;
    win: { destroyed: boolean };
    site: string;
    execCount: number;
  }> = [];
  /** 每次 loadURL / executeJavaScript 时仍在世的窗口数；取最大值即为「峰值并发窗口」 */
  const aliveSamples: number[] = [];
  const loadOrder: string[] = [];
  /** 命令这些站点在 loadURL 阶段直接失败（模拟打不开/超时），用于验证异常路径也不留窗口 */
  const failSites = new Set<string>();
  const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36 Electron/45.1.0';

  const alive = () => created.filter((c) => !c.win.destroyed).length;

  class FakeBrowserWindow {
    options: Record<string, unknown>;
    destroyed = false;
    webContents: {
      getUserAgent: () => string;
      setUserAgent: (ua: string) => void;
      isLoading: () => boolean;
      setWindowOpenHandler: (h: unknown) => void;
      loadURL: (url: string) => Promise<void>;
      executeJavaScript: (src: string) => Promise<unknown>;
      getURL: () => string;
    };
    private rec!: (typeof created)[number];

    constructor(options: Record<string, unknown>) {
      this.options = options;
      const partition = String((options.webPreferences as Record<string, unknown> | undefined)?.partition ?? '');
      const site = partition.replace(/^persist:webchat-/, '');
      this.rec = { options, win: this, site, execCount: 0 };
      created.push(this.rec);
      this.webContents = {
        getUserAgent: () => DEFAULT_UA,
        setUserAgent: () => {},
        isLoading: () => false,
        setWindowOpenHandler: () => {},
        loadURL: async (url: string) => {
          loadOrder.push(site);
          aliveSamples.push(alive());
          if (failSites.has(site)) throw new Error(`loadURL failed: ${url}`);
        },
        executeJavaScript: async () => {
          aliveSamples.push(alive());
          this.rec.execCount += 1;
          // 第一针注入 core.js；第二针取驱动结果 → 判「未登录」，本轮零点击、不发网络请求
          return this.rec.execCount === 2
            ? { items: [], chats: [], steps: [], needRelogin: true }
            : undefined;
        },
        getURL: () => '',
      };
    }
    loadURL(url: string): Promise<void> { return this.webContents.loadURL(url); }
    on(): void { /* closed 回调由 releaseHiddenWindow 自己兜住 wins.delete */ }
    show(): void {}
    focus(): void {}
    destroy(): void { this.destroyed = true; }
    isDestroyed(): boolean { return this.destroyed; }
  }

  return { created, aliveSamples, loadOrder, failSites, FakeBrowserWindow };
});

vi.mock('electron', () => ({ BrowserWindow: H.FakeBrowserWindow }));

import { createWebchatAutoCollector } from '../webchatAutoCollect.ts';
import { DEFAULT_AUTO_CONFIG, writeAutoConfig } from '../webchatAutoConfig.ts';

function makeDeps(sites: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'mam-seq-test-'));
  const core = join(root, 'core.js');
  writeFileSync(core, 'void 0;', 'utf8');
  writeAutoConfig(root, { ...DEFAULT_AUTO_CONFIG, enabled: false, sites });
  return {
    root: () => root,
    coreJsPath: () => core,
    ingest: () => ({ port: 8201, token: 'test' }),
    exportDir: () => join(root, 'exports'),
    log: () => {},
  };
}

describe('轮采：一站采完再下一站，且任意时刻最多一个采集窗口', () => {
  beforeEach(() => {
    H.created.length = 0;
    H.aliveSamples.length = 0;
    H.loadOrder.length = 0;
    H.failSites.clear();
  });

  it('三站串行：按配置顺序逐站建窗，采完即销毁', async () => {
    const sites = ['deepseek', 'kimi', 'chatglm'];
    const c = createWebchatAutoCollector(makeDeps(sites));
    try {
      const summary = await c.runNow();
      expect(summary.results.map((r) => r.site)).toEqual(sites);
      // 每站一个新窗口，跨站不复用
      expect(H.created.map((x) => x.site)).toEqual(sites);
      // 加载顺序 = 配置顺序（串行，不是同时开）
      expect(H.loadOrder).toEqual(sites);
      // 峰值并发窗口只能是 1
      expect(Math.max(...H.aliveSamples)).toBe(1);
      // 一轮结束后全部销毁，不留常驻渲染进程
      expect(H.created.every((x) => x.win.destroyed)).toBe(true);
    } finally {
      c.stop();
    }
  });

  it('异常站也不留窗口：某站加载失败，轮末仍然零采集窗口', async () => {
    const sites = ['deepseek', 'kimi', 'chatglm'];
    H.failSites.add('kimi');
    const c = createWebchatAutoCollector(makeDeps(sites));
    try {
      const summary = await c.runNow();
      // 异常站如实记 error，不伪造成功
      const kimi = summary.results.find((r) => r.site === 'kimi');
      expect(kimi).toBeTruthy();
      expect(kimi!.status).not.toBe('ok');
      // 失败站也必须在下一次建窗前被销毁：峰值并发窗口仍只能是 1
      expect(Math.max(...H.aliveSamples)).toBe(1);
      // 一轮结束（含异常路径）后不允许留下任何常驻窗口
      expect(H.created.every((x) => x.win.destroyed)).toBe(true);
    } finally {
      c.stop();
    }
  });

  it('源码锁：runRound 与 repairIssues 都在 finally 里释放该站窗口', async () => {
    const src = readFileSync(join(process.cwd(), 'src', 'electron', 'webchatAutoCollect.ts'), 'utf8');
    expect(src).toContain('function releaseHiddenWindow');
    // 三处调用：runRound / repairIssues / verifySiteAfterLogin
    expect((src.match(/releaseHiddenWindow\(site\)/g) ?? []).length).toBeGreaterThanOrEqual(3);
    // runRound 的站点循环必须用 finally 兜住（异常也要释放，否则超时站会成为常驻进程）
    const loopStart = src.indexOf('for (const site of cfg.sites)');
    const loopEnd = src.indexOf('const summary: RoundSummary', loopStart);
    const loopBody = src.slice(loopStart, loopEnd);
    expect(loopBody).toContain('finally');
    expect(loopBody).toContain('releaseHiddenWindow(site)');
  });

  it('源码锁：每个任务的最外层收尾都调 releaseAllHiddenWindows 兜底', async () => {
    const src = readFileSync(join(process.cwd(), 'src', 'electron', 'webchatAutoCollect.ts'), 'utf8');
    expect(src).toContain('function releaseAllHiddenWindows');
    // 四处兜底：runRound finally / verifySiteAfterLogin finally / repairIssues release / stop
    expect((src.match(/releaseAllHiddenWindows\(\)/g) ?? []).length).toBeGreaterThanOrEqual(4);
    // runRound 的 finally 是「任务结束 = 零采集窗口」的最后一道保证，必须出现
    const roundStart = src.indexOf('async function runRound');
    const roundEnd = src.indexOf('function view()', roundStart);
    expect(src.slice(roundStart, roundEnd)).toContain('releaseAllHiddenWindows()');
  });
});
