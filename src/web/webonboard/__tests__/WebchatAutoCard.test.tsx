// 阶段 B · 参数页「网页会话自动采集」卡片单测。
//
// 这张卡是插件降级之后**唯一**的自动采集开关，所以判据要砸在「失败时用户能不能发现问题」上：
// 浏览器模式必须诚实降级、登录失效必须有显眼的重新登录入口、结果表必须有分母（扫到/导出）、
// 正在采集时按钮必须禁用、保存失败不许假装已生效。
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { WebchatAutoCard } from '../WebchatAutoCard.tsx';

type SiteResult = {
  site: string; status: string; scanned: number; exported: number;
  skipped?: number; missing?: number; reason?: string; reachedEnd?: boolean;
};
type View = {
  ok: boolean; error?: string;
  config: {
    enabled: boolean; intervalMinutes: number; perRound: number; sites: string[];
    /** 用户自定义站（2026-11-29 加）：卡片要能列出并删除 */
    customSites?: Array<{ key: string; label: string; entryUrl: string; hosts?: string[]; sidebarSelector?: string }>;
  };
  running: boolean;
  lastRound: { at: number; trigger: string; results: SiteResult[] } | null;
  nextAt: number | null;
  loginWindows: string[];
  sites: Array<{ key: string; label: string }>;
  blocked: string;
  relogins?: Record<string, number>;
  repairProgress?: { done: number; total: number; activeSite: string; status: string } | null;
  /** 当前任务（种类 + 逐站进度）：按钮文案与进度条只认它 */
  activity?: { kind: 'round' | 'sweep' | 'repair' | 'login'; startedAt: number; done: number; total: number; site: string | null } | null;
  /** 上一次一键修复的存档：修复 1 秒结束时靠它留痕 */
  lastRepair?: { at: number; sites: string[]; fixed: number; stillFailed: number; unadapted: number; durationMs: number } | null;
};

const SITES = [
  { key: 'deepseek', label: 'DeepSeek' },
  { key: 'kimi', label: 'Kimi' },
];

const base = (over: Partial<View> = {}): View => ({
  ok: true,
  config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ['deepseek'] },
  running: false,
  lastRound: null,
  nextAt: new Date('2026-11-18T23:30:00+08:00').getTime(),
  loginWindows: [],
  sites: SITES,
  blocked: '',
  ...over,
});

const TEST_DIR = 'C:\\Users\\LHQ\\Downloads\\chat-exports\\deepseek';

function setHost(opts: {
  state?: () => Promise<unknown>;
  set?: (patch: Record<string, unknown>) => Promise<unknown>;
  run?: () => Promise<unknown>;
  sweep?: () => Promise<unknown>;
  clearIssues?: () => Promise<unknown>;
  login?: (site: string) => Promise<unknown>;
  exportGet?: () => Promise<unknown>;
  exportOpen?: () => Promise<unknown>;
  exportSet?: () => Promise<unknown>;
  exportSites?: () => Promise<unknown>;
} = {}) {
  (window as unknown as { __ELECTRON__: boolean }).__ELECTRON__ = true;
  (window as unknown as { api: unknown }).api = {
    webchatAuto: {
      state: opts.state ?? (async () => base()),
      set: opts.set ?? (async (patch: Record<string, unknown>) => base({
        config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ['deepseek'], ...patch },
      })),
      run: opts.run ?? (async () => ({ ok: true, state: base() })),
      sweep: opts.sweep ?? (async () => ({ ok: true, state: base() })),
      clearIssues: opts.clearIssues ?? (async () => ({ ok: true, fixed: 0, stillFailed: 0, sites: [], state: base() })),
      login: opts.login ?? (async () => ({ ok: true })),
    },
    chatExports: {
      get: opts.exportGet ?? (async () => ({ ok: true, dir: TEST_DIR })),
      open: opts.exportOpen ?? (async () => ({ ok: true, path: TEST_DIR })),
      set: opts.exportSet ?? (async () => ({ ok: true, dir: TEST_DIR })),
      sites: opts.exportSites ?? (async () => ({ ok: true, sites: [], total: 0 })),
    },
  };
}

function clearHost() {
  delete (window as unknown as { __ELECTRON__?: boolean }).__ELECTRON__;
  delete (window as unknown as { api?: unknown }).api;
}

afterEach(() => { clearHost(); vi.restoreAllMocks(); });

describe('WebchatAutoCard · 环境降级', () => {
  test('浏览器模式：说明为什么没有，且不渲染任何开关', async () => {
    render(<WebchatAutoCard />);
    expect(screen.getByTestId('webchat-auto-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('wa-enable-pick')).toBeNull();
    expect(screen.queryByTestId('wa-run-btn')).toBeNull();
  });
});

describe('WebchatAutoCard · 真值展示', () => {
  test('已启用 + 有下次时间：徽标与文案都来自主进程回执', async () => {
    setHost({ state: async () => base({ config: { enabled: true, intervalMinutes: 30, perRound: 3, sites: ["deepseek"] } }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-enable-pick')).toBeTruthy());
    expect(screen.getByTestId('wa-enable-st').textContent).toContain('已启用');
    expect(screen.getByTestId('wa-interval-st').textContent).toContain('30 分钟');
    expect(screen.getByTestId('wa-next').textContent).not.toContain('未排程');
    // 30 分钟那颗按钮必须是选中态（否则用户看不出当前周期）
    const btn = screen.getByTestId('wa-interval-pick').querySelector('[data-value="30"]') as HTMLElement;
    expect(btn.getAttribute('aria-pressed')).toBe('true');
  });

  test('未启用：不排程，明确写「未排程」而不是留空或显示上次时间', async () => {
    setHost({ state: async () => base({ config: { enabled: false, intervalMinutes: 60, perRound: 3, sites: ["deepseek"] }, nextAt: null }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-enable-pick')).toBeTruthy());
    expect(screen.getByTestId('wa-enable-st').textContent).toContain('已停用');
    expect(screen.getByTestId('wa-next').textContent).toContain('未排程');
    // 停用不等于不能手动采：按钮仍可点
    expect((screen.getByTestId('wa-run-btn') as HTMLButtonElement).disabled).toBe(false);
  });

  test('blocked 有值时原样显示（例如接收端没起来），不静默吞掉', async () => {
    setHost({ state: async () => base({ blocked: '本机接收端未就绪：自动采集已暂停' }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('webchat-auto-blocked').textContent).toContain('接收端未就绪'));
  });

  test('从没采过时「上次」写人话，不用破折号冒充读数', async () => {
    setHost({ state: async () => base({ lastRound: null }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-last-at')).toBeTruthy());
    expect(screen.getByTestId('wa-last-at').textContent).toBe('上次：还没有采过');
  });

  test('已启用但主进程还没排出下次时间 → 「等待排程」，不显示成未排程也不是空白', async () => {
    setHost({ state: async () => base({ config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ["deepseek"] }, nextAt: null }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-next')).toBeTruthy());
    expect(screen.getByTestId('wa-next').textContent).toContain('等待排程');
  });
});

describe('WebchatAutoCard · 只发改动字段', () => {
  test('点「不启用」：patch 只有 enabled', async () => {
    const set = vi.fn(async (patch: Record<string, unknown>) => base({
      config: { enabled: Boolean(patch.enabled), intervalMinutes: 60, perRound: 3, sites: ["deepseek"] },
    }));
    setHost({ set });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-enable-pick')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-enable-pick').querySelector('[data-value="off"]') as HTMLElement);

    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    expect(set.mock.calls[0][0]).toEqual({ enabled: false });
    expect(screen.getByTestId('wa-enable-st').textContent).toContain('已停用');
  });

  test('点周期：patch 只有 intervalMinutes', async () => {
    const set = vi.fn(async (patch: Record<string, unknown>) => base({
      config: { enabled: true, intervalMinutes: Number(patch.intervalMinutes), perRound: 3, sites: ["deepseek"] },
    }));
    setHost({ set });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-interval-pick')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-interval-pick').querySelector('[data-value="120"]') as HTMLElement);

    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    expect(set.mock.calls[0][0]).toEqual({ intervalMinutes: 120 });
    expect(screen.getByTestId('wa-interval-st').textContent).toContain('120 分钟');
  });

  test('点站点：加站 / 取消站都发完整的 sites 数组（主进程按整表覆盖）', async () => {
    const set = vi.fn(async (patch: Record<string, unknown>) => base({
      config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: patch.sites as string[] },
    }));
    setHost({ set });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-site-kimi')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-site-kimi'));
    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    expect(set.mock.calls[0][0]).toEqual({ sites: ['deepseek', 'kimi'] });

    await userEvent.click(screen.getByTestId('wa-site-deepseek'));
    await waitFor(() => expect(set).toHaveBeenCalledTimes(2));
    expect(set.mock.calls[1][0]).toEqual({ sites: ['kimi'] });
  });
});

describe('WebchatAutoCard · 采集进行中', () => {
  test('主进程说在跑但没给任务种类 → 按钮禁用、状态写「进行中」（不自称是采集）', async () => {
    setHost({ state: async () => base({ running: true }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-run-btn')).toBeTruthy());
    expect((screen.getByTestId('wa-run-btn') as HTMLButtonElement).disabled).toBe(true);
    // 旧包没有 activity：只能说「进行中」，绝不能替主进程编一个任务名
    expect(screen.getByTestId('wa-run-st').textContent).toContain('进行中');
    // 三个按钮里一个有进行中文案的都没有：不知道在跑什么就别乱改文案
    expect(screen.getByTestId('wa-run-btn').textContent).toBe('立即采一轮');
    expect(screen.getByTestId('wa-sweep-btn').textContent).toBe('补齐历史会话');
    expect(screen.getByTestId('wa-clear-issues-btn').textContent).toBe('一键修复异常');
  });

  test('任务种类决定文案：activity=round 只有「立即采一轮」变进行中，补齐历史/修复保持原名', async () => {
    setHost({
      state: async () => base({
        running: true,
        activity: { kind: 'round', startedAt: Date.now() - 5_000, done: 1, total: 3, site: 'kimi' },
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-run-btn')).toBeTruthy());
    expect(screen.getByTestId('wa-run-btn').textContent).toContain('采集中');
    // 2026-11-29 用户原话「点一键修复后立即采集一轮和补齐历史会话全部执行」：
    // 旧实现三个按钮共用一个 running，会同时冒出「正在采集…」「正在同步…」。
    expect(screen.getByTestId('wa-sweep-btn').textContent).toBe('补齐历史会话');
    expect(screen.getByTestId('wa-clear-issues-btn').textContent).toBe('一键修复异常');
    expect(screen.getByTestId('wa-run-st').textContent).toContain('采集中');
    // 进度行：第几站 + 站名 + 已用时
    expect(screen.getByTestId('wa-activity-text').textContent).toContain('第 2/3 站');
    expect(screen.getByTestId('wa-activity-text').textContent).toContain('Kimi');
    expect(screen.getByTestId('wa-activity-text').textContent).toContain('已');
  });

  test('补齐历史进行中：只有「补齐历史会话」变「同步中」，采集按钮不变', async () => {
    setHost({
      state: async () => base({
        running: true,
        activity: { kind: 'sweep', startedAt: Date.now(), done: 0, total: 2, site: 'deepseek' },
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-sweep-btn')).toBeTruthy());
    expect(screen.getByTestId('wa-sweep-btn').textContent).toContain('同步中');
    expect(screen.getByTestId('wa-run-btn').textContent).toBe('立即采一轮');
  });

  test('上一次修复的结果常驻可查：即使只跑了 1 秒也要留下「检查几站/修好几站/用了多久」', async () => {
    setHost({
      state: async () => base({
        lastRepair: { at: Date.now(), sites: ['kimi', 'deepseek'], fixed: 1, stillFailed: 1, unadapted: 1, durationMs: 1_200 },
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-last-repair')).toBeTruthy());
    const txt = screen.getByTestId('wa-last-repair').textContent ?? '';
    expect(txt).toContain('检查 2 站');
    expect(txt).toContain('修好 1');
    expect(txt).toContain('仍异常 1');
    expect(txt).toContain('用时 2 秒'); // ceil(1.2s)：不谎报 1 秒
    // 未适配站重采修不好，必须单独说清，否则会被当成「修复无效」
    expect(txt).toContain('还没适配');
  });

  test('点「立即采一轮」：回执的 state 覆盖页面（不靠前端自己猜结果）', async () => {
    // 页面按本机时区渲染；断言也按本机时区算，避免 CI（UTC）与本地（UTC+8）两套结果。
    const at = new Date('2026-11-18T22:10:00+08:00').getTime();
    const localHm = `${String(new Date(at).getHours()).padStart(2, '0')}:${String(new Date(at).getMinutes()).padStart(2, '0')}`;
    const run = vi.fn(async () => ({
      ok: true,
      state: base({
        lastRound: {
          at, trigger: 'manual',
          results: [{ site: 'deepseek', status: 'exported', scanned: 4, exported: 2 }],
        },
      }),
    }));
    setHost({ run });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-run-btn')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-run-btn'));

    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('wa-row-deepseek')).toBeTruthy());
    expect(screen.getByTestId('wa-row-deepseek').textContent).toContain('已导出');
    expect(screen.getByTestId('wa-last-at').textContent).toContain(localHm);
  });
});

describe('WebchatAutoCard · 登录失效', () => {
  test('need_relogin：既有显眼告警，也有「重新登录」按钮，点了带站点名开登录窗', async () => {
    const login = vi.fn(async (site: string) => ({ ok: true, echo: site }));
    setHost({
      state: async () => base({
        lastRound: {
          at: Date.now(), trigger: 'timer',
          results: [{ site: 'deepseek', status: 'need_relogin', scanned: 0, exported: 0, reason: '侧栏未识别到会话' }],
        },
      }),
      login,
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-need-relogin')).toBeTruthy());
    expect(screen.getByTestId('wa-need-relogin').textContent).toContain('需重新登录 1 站');

    await userEvent.click(screen.getByTestId('wa-relogin-btn'));

    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0][0]).toBe('deepseek');
  });

  test('重新登录晚于该轮快照：旧 need_relogin 不再计入需处理，改显示待下轮确认', async () => {
    const roundAt = 1_700_000_000_000;
    setHost({
      state: async () => base({
        relogins: { deepseek: roundAt + 60_000 },
        lastRound: {
          at: roundAt, trigger: 'timer',
          results: [{ site: 'deepseek', status: 'need_relogin', scanned: 0, exported: 0, reason: '侧栏未识别到会话' }],
        },
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-relogin-awaiting')).toBeTruthy());
    expect(screen.getByTestId('wa-relogin-awaiting').textContent).toContain('已重新登录');
    expect(screen.queryByTestId('wa-need-relogin')).toBeNull();
    expect(screen.queryByTestId('wa-relogin-btn')).toBeNull();
  });

  test('没有 need_relogin 时不出现告警与按钮（不许常驻干扰）', async () => {
    setHost({
      state: async () => base({
        lastRound: { at: Date.now(), trigger: 'timer', results: [{ site: 'deepseek', status: 'no_new', scanned: 3, exported: 0 }] },
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-row-deepseek')).toBeTruthy());
    expect(screen.queryByTestId('wa-need-relogin')).toBeNull();
    expect(screen.queryByTestId('wa-relogin-btn')).toBeNull();
  });

  test('打开登录窗失败 → 报错，不假装成功', async () => {
    setHost({
      state: async () => base({
        lastRound: { at: Date.now(), trigger: 'timer', results: [{ site: 'deepseek', status: 'need_relogin', scanned: 0, exported: 0 }] },
      }),
      login: async () => ({ ok: false, error: '起窗口失败：E_DISPLAY' }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-relogin-btn')).toBeTruthy());
    await userEvent.click(screen.getByTestId('wa-relogin-btn'));
    await waitFor(() => expect(screen.getByTestId('webchat-auto-err').textContent).toContain('E_DISPLAY'));
  });
});

describe('WebchatAutoCard · 本轮结果表', () => {
  test('每个站点一行，带「扫到 / 导出」分母与失败原因', async () => {
    setHost({
      state: async () => base({
        lastRound: {
          at: Date.now(), trigger: 'timer',
          results: [
            { site: 'deepseek', status: 'exported', scanned: 5, exported: 2 },
            { site: 'kimi', status: 'dom_changed', scanned: 3, exported: 0, reason: '识别到 3 条会话但一条正文都没抽到' },
          ],
        },
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-row-kimi')).toBeTruthy());

    const ds = screen.getByTestId('wa-row-deepseek').querySelectorAll('td');
    expect(ds[0].textContent).toBe('DeepSeek');
    expect(ds[1].textContent).toBe('已导出');
    expect(ds[2].textContent).toBe('5');
    // 累计已导出读不到（此例没 mock sites）时写人话，不拿 0 冒充「没采过」
    expect(ds[3].textContent).toBe('暂无记录');
    expect(ds[4].textContent).toBe('0');
    expect(ds[5].textContent).toBe('2');
    expect(ds[6].textContent).toBe('0');
    expect(ds[7].textContent).toBe('无异常');

    const km = screen.getByTestId('wa-row-kimi');
    expect(km.textContent).toContain('页面结构变了');
    expect(km.textContent).toContain('一条正文都没抽到');

    // 列名按真值：旧「已采」是去重跳过数，会被误读成累计入库；「失败」是会话级抽取失败，
    // 与摘要里的「失败 N 站」站点级不是一回事（2026-11-29 用户指出数值对不上）。
    const heads = Array.from(screen.getByTestId('wa-results').querySelectorAll('th')).map((h) => h.textContent);
    expect(heads).toEqual(['站点', '结果', '发现', '已导出', '本轮跳过', '新导出文件非入库数', '待重试', '说明']);
  });

  test('「已导出」列来自导出目录累计真账本，与本轮 exported 分开', async () => {
    setHost({
      state: async () => base({
        lastRound: {
          at: Date.now(), trigger: 'timer',
          results: [
            { site: 'deepseek', status: 'no_new', scanned: 30, exported: 0, skipped: 30 },
            { site: 'kimi', status: 'exported', scanned: 4, exported: 2 },
          ],
        },
      }),
      exportSites: async () => ({ ok: true, sites: [{ site: 'deepseek', count: 135 }, { site: 'kimi', count: 7 }], total: 142 }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-exported-total-deepseek').textContent).toBe('135'));
    expect(screen.getByTestId('wa-exported-total-kimi').textContent).toBe('7');
    // 本轮 exported 仍是独立列：deepseek 本轮 0、kimi 本轮 2，不能被累计数盖掉
    expect(screen.getByTestId('wa-row-deepseek').querySelectorAll('td')[5].textContent).toBe('0');
    expect(screen.getByTestId('wa-row-kimi').querySelectorAll('td')[5].textContent).toBe('2');
  });

  test('没有上一轮结果时不渲染空表', async () => {
    setHost({ state: async () => base({ lastRound: null }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-run-btn')).toBeTruthy());
    expect(screen.queryByTestId('wa-results')).toBeNull();
  });

  // 2026-12-01 用户反馈「补齐历史导出完了也没提示」：trigger=sweep 且各站 reachedEnd 才显示完成态
  test('补齐历史全部扫到底 → 显示完成态「N 站侧栏已全部扫到底，历史已补齐」', async () => {
    setHost({
      state: async () => base({
        lastRound: {
          at: Date.now(), trigger: 'sweep',
          results: [
            { site: 'deepseek', status: 'no_new', scanned: 100, exported: 0, reachedEnd: true },
            { site: 'kimi', status: 'exported', scanned: 10, exported: 10, reachedEnd: true },
          ],
        },
      }),
    });
    render(<WebchatAutoCard />);
    const done = await waitFor(() => screen.getByTestId('wa-sweep-done'));
    expect(done.textContent).toContain('2 站侧栏已全部扫到底');
    expect(done.textContent).toContain('历史已补齐');
  });

  test('补齐历史有站没扫到底 → 如实报 X/N 与还差几站，不把半途当完成', async () => {
    setHost({
      state: async () => base({
        lastRound: {
          at: Date.now(), trigger: 'sweep',
          results: [
            { site: 'deepseek', status: 'no_new', scanned: 100, exported: 0, reachedEnd: true },
            { site: 'kimi', status: 'no_new', scanned: 30, exported: 0, reachedEnd: false },
          ],
        },
      }),
    });
    render(<WebchatAutoCard />);
    const done = await waitFor(() => screen.getByTestId('wa-sweep-done'));
    expect(done.textContent).toContain('1/2 站扫到底');
    expect(done.textContent).toContain('还有 1 站没走完');
    expect(done.textContent).not.toContain('历史已补齐');
  });

  test('非 sweep 轮不显示补齐完成态（定时/手动轮没有 reachedEnd 语义）', async () => {
    setHost({
      state: async () => base({
        lastRound: {
          at: Date.now(), trigger: 'timer',
          results: [{ site: 'deepseek', status: 'no_new', scanned: 3, exported: 0, reachedEnd: true }],
        },
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-run-btn')).toBeTruthy());
    expect(screen.queryByTestId('wa-sweep-done')).toBeNull();
  });

  test('missing 显示为「N 条待下轮重试」人话，不让纯数字变成看不懂的黑数字', async () => {
    setHost({
      state: async () => base({
        lastRound: {
          at: Date.now(), trigger: 'sweep',
          results: [
            { site: 'deepseek', status: 'no_new', scanned: 100, exported: 0, skipped: 94, missing: 4, reachedEnd: true,
              reason: '点开 18 条，18 条已在账里' },
          ],
        },
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-missing-deepseek')).toBeTruthy());
    expect(screen.getByTestId('wa-missing-deepseek').textContent).toContain('4 条待下轮重试');
    expect(screen.getByTestId('wa-row-deepseek').textContent).toContain('未写坏文件');
  });
});

describe('WebchatAutoCard · 一键修复异常', () => {
  const failedView = base({
    lastRound: {
      at: Date.now(), trigger: 'timer',
      results: [
        { site: 'deepseek', status: 'dom_changed', scanned: 3, exported: 0, reason: '识别到 3 条会话但一条正文都没抽到' },
        { site: 'kimi', status: 'error', scanned: 0, exported: 0, reason: '本机接收端未就绪' },
        { site: 'yiyan', status: 'need_relogin', scanned: 0, exported: 0, reason: '当前是登录页' },
      ],
    },
  });

  test('失败 + 需登录：一点清全部，无确认弹窗，回执 state 立即接管页面', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    const clear = vi.fn(async () => ({
      ok: true, fixed: 3, stillFailed: 0, sites: ['deepseek', 'kimi', 'yiyan'], state: base({ lastRound: null }),
    }));
    setHost({ state: async () => failedView, clearIssues: clear });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-failure-guide')).toBeTruthy());
    expect(screen.getByTestId('wa-failure-guide').textContent).toContain('失败 2 站');
    expect(screen.queryByTestId('wa-need-relogin')).toBeTruthy();

    await userEvent.click(screen.getByTestId('wa-clear-issues-btn'));

    await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
    expect(confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('wa-failure-guide')).toBeNull());
    expect(screen.queryByTestId('wa-need-relogin')).toBeNull();
  });

  test('修复挂起时只有「一键修复异常」显示逐站进度，且带第几站与站名', async () => {
    let release: ((v: unknown) => void) | undefined;
    const pending = new Promise<unknown>((r) => { release = r; });
    // state 首读=失败快照；点修复后主进程内存进度更新为 2/3，轮询应读到并显示
    let reads = 0;
    setHost({
      state: async () => {
        reads += 1;
        if (reads <= 1) return failedView;
        return base({
          sites: [...SITES, { key: 'yiyan', label: '文心一言' }],
          lastRound: failedView.lastRound,
          repairProgress: { done: 2, total: 3, activeSite: 'yiyan', status: '采集中' },
        });
      },
      clearIssues: async () => pending,
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-clear-issues-btn')).toBeTruthy());
    await userEvent.click(screen.getByTestId('wa-clear-issues-btn'));
    // done=2 表示已完成 2 站，正在处理第 3 站：文案写「3/3」，不是容易被读成「还剩 1 站」的「2/3」
    await waitFor(() => expect(screen.getByTestId('wa-clear-issues-btn').textContent).toContain('修复中 3/3'));
    expect(screen.getByTestId('wa-clear-issues-btn').textContent).toContain('文心一言');
    // 旧实现的坑：三个按钮共用一个 running → 修复时同时出现「正在采集…」「正在同步…」
    expect(screen.getByTestId('wa-run-btn').textContent).toBe('立即采一轮');
    expect(screen.getByTestId('wa-sweep-btn').textContent).toBe('补齐历史会话');
    release?.({ ok: true, fixed: 0, stillFailed: 0, sites: [], state: base() });
  });

  test('修复被拒（上一轮还在跑）→ 明确提示本次没执行，不静默当成功', async () => {
    setHost({
      state: async () => base(),
      clearIssues: async () => ({
        ok: true, busy: true, fixed: 0, stillFailed: 2, sites: ['kimi'],
        error: '正在采集中 1/2 ·Kimi，这轮跑完再修复异常（本次没有执行修复）',
        state: base(),
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-clear-issues-btn')).toBeTruthy());
    await userEvent.click(screen.getByTestId('wa-clear-issues-btn'));
    // 旧实现这条路径静默返回 fixed:0：用户只看到按钮闪一下恢复，什么都没有
    await waitFor(() => expect(screen.getByTestId('wa-note')).toBeTruthy());
    expect(screen.getByTestId('wa-note').textContent).toContain('没有执行修复');
  });

  test('失败指引只列站点与按钮，不再铺主进程原因和处理步骤', async () => {
    setHost({
      state: async () => base({
        sites: [...SITES, { key: 'qianwen', label: '千帆' }, { key: 'yiyan', label: '文心一言' }],
        lastRound: {
          at: Date.now(), trigger: 'timer',
          results: [
            { site: 'qianwen', status: 'dom_changed', scanned: 12, exported: 0, reason: '识别到 12 条会话，点了 12 条，地址都没变' },
            { site: 'yiyan', status: 'error', scanned: 0, exported: 0, reason: '页面执行失败：WebFrame was removed before script could run' },
          ],
        },
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-failure-guide')).toBeTruthy());
    const guide = screen.getByTestId('wa-failure-guide').textContent ?? '';
    expect(guide).toContain('千帆');
    expect(guide).toContain('一键修复异常');
    expect(guide).not.toContain('地址都没变');
    expect(guide).not.toContain('WebFrame');
    expect(guide).not.toContain('取消勾选');
    expect(guide).not.toContain('脚本执行前被关闭');
  });

  test('清理失败：如实报错，旧异常不消失（不假装已处理）', async () => {
    setHost({
      state: async () => failedView,
      clearIssues: async () => ({ ok: false, error: '写盘失败：EACCES' }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-clear-issues-btn')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-clear-issues-btn'));

    await waitFor(() => expect(screen.getByTestId('webchat-auto-err').textContent).toContain('EACCES'));
    expect(screen.getByTestId('wa-failure-guide')).toBeTruthy();
  });

  test('没有失败站时失败指引不常驻（清理按钮本身仍在，供下一轮异常直接处理）', async () => {
    setHost({ state: async () => base({ lastRound: { at: Date.now(), trigger: 'timer', results: [{ site: 'deepseek', status: 'no_new', scanned: 3, exported: 0 }] } }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-run-btn')).toBeTruthy());
    expect(screen.queryByTestId('wa-failure-guide')).toBeNull();
    expect(screen.getByTestId('wa-clear-issues-btn')).toBeTruthy();
  });
});

describe('WebchatAutoCard · 登录窗口常驻入口', () => {
  test('登录正常（无 need_relogin）时也有打开登录窗按钮：每个站点一个', async () => {
    setHost({ state: async () => base({ lastRound: null }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-login-open-deepseek')).toBeTruthy());
    expect(screen.getByTestId('wa-login-open-kimi')).toBeTruthy();
    // 没有 need_relogin，也绝不该出现旧的临时按钮（两条入口混淆）
    expect(screen.queryByTestId('wa-relogin-btn')).toBeNull();
    expect(screen.getByTestId('wa-login-win-status').textContent).toContain('无');
  });

  test('点常驻「打开登录窗」：带站点名调 webchatAuto:login', async () => {
    const login = vi.fn(async (_site: string) => ({ ok: true }));
    setHost({ state: async () => base({ lastRound: null }), login });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-login-open-deepseek')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-login-open-kimi'));

    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0][0]).toBe('kimi');
  });

  test('主进程回执 loginWindows：徽标与状态行显示已打开站点（不用破折号）', async () => {
    setHost({ state: async () => base({ lastRound: null, loginWindows: ['deepseek'] }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-login-win-count').textContent).toContain('已打开 1 个'));
    expect(screen.getByTestId('wa-login-win-status').textContent).toContain('DeepSeek');
    // 已开站点按钮文案变成「重新打开」，提示点了是聚焦已有窗口
    expect(screen.getByTestId('wa-login-open-deepseek').textContent).toContain('重新打开');
    expect(screen.getByTestId('wa-login-open-kimi').textContent).toContain('打开登录窗');
  });

  test('打开登录窗失败：报错且状态不假装已开', async () => {
    setHost({
      state: async () => base({ lastRound: null }),
      login: async () => ({ ok: false, error: '起窗口失败：E_DISPLAY' }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-login-open-deepseek')).toBeTruthy());
    await userEvent.click(screen.getByTestId('wa-login-open-deepseek'));
    await waitFor(() => expect(screen.getByTestId('webchat-auto-err').textContent).toContain('E_DISPLAY'));
  });
});

describe('WebchatAutoCard · 导出文件保存目录', () => {
  test('显示主进程给的目录（不硬编码），打开/更改按钮可用', async () => {
    const dirFromHost = 'D:\\My Data\\chat-exports\\deepseek';
    setHost({ exportGet: async () => ({ ok: true, dir: dirFromHost }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-path').textContent).toBe(dirFromHost));
    expect((screen.getByTestId('wa-export-dir-open') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('wa-export-dir-change') as HTMLButtonElement).disabled).toBe(false);
  });

  test('点「打开目录」调 chatExports:open', async () => {
    const open = vi.fn(async () => ({ ok: true, path: TEST_DIR }));
    setHost({ exportOpen: open });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-open')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-export-dir-open'));

    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  });

  test('打开失败：显示主进程原因，不假装成功', async () => {
    setHost({ exportOpen: async () => ({ ok: false, error: '目录不存在：D:\\gone' }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-open')).toBeTruthy());
    await userEvent.click(screen.getByTestId('wa-export-dir-open'));
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-err').textContent).toContain('目录不存在'));
  });

  test('目录不存在（ok=false 但仍回 dir）：仍显示路径，让用户能改回来', async () => {
    setHost({ exportGet: async () => ({ ok: false, dir: TEST_DIR, error: `目录不存在：${TEST_DIR}` }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-path').textContent).toBe(TEST_DIR));
    expect(screen.getByTestId('wa-export-dir-err').textContent).toContain('目录不存在');
    // 关键：读了失败也要给「更改路径」按钮，否则用户卡死在一个不存在的路径上
    expect(screen.getByTestId('wa-export-dir-change')).toBeTruthy();
  });

  test('点「更改路径」调 chatExports:set，成功后回显新目录', async () => {
    const newDir = 'E:\\new\\chat-exports';
    const set = vi.fn(async () => ({ ok: true, dir: newDir }));
    setHost({ exportSet: set });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-change')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-export-dir-change'));

    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-path').textContent).toBe(newDir));
  });

  test('更改对话框取消：不回显、不报错、现状不变', async () => {
    setHost({ exportSet: async () => ({ ok: false, canceled: true }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-path').textContent).toBe(TEST_DIR));
    await userEvent.click(screen.getByTestId('wa-export-dir-change'));
    // 取消后仍是原路径，且没有错误条
    await waitFor(() => expect((screen.getByTestId('wa-export-dir-change') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId('wa-export-dir-path').textContent).toBe(TEST_DIR);
    expect(screen.queryByTestId('wa-export-dir-err')).toBeNull();
  });

  test('更改失败：显示原因，路径仍是旧的（不假装已改）', async () => {
    setHost({ exportSet: async () => ({ ok: false, error: '保存配置失败：EACCES' }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-change')).toBeTruthy());
    await userEvent.click(screen.getByTestId('wa-export-dir-change'));
    await waitFor(() => expect(screen.getByTestId('wa-export-dir-err').textContent).toContain('EACCES'));
    expect(screen.getByTestId('wa-export-dir-path').textContent).toBe(TEST_DIR);
  });
});

describe('WebchatAutoCard · 失败路径', () => {
  test('保存失败：显示主进程原因，且徽标仍是旧真值', async () => {
    setHost({
      state: async () => base({ config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ["deepseek"] } }),
      set: async () => ({ ...base({ config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ["deepseek"] } }), ok: false, error: '写盘失败：EACCES' }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-enable-pick')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-enable-pick').querySelector('[data-value="off"]') as HTMLElement);

    await waitFor(() => expect(screen.getByTestId('webchat-auto-err').textContent).toContain('EACCES'));
    expect(screen.getByTestId('wa-enable-st').textContent).toContain('已启用');
  });
});

describe('WebchatAutoCard · 补齐历史', () => {
  test('点「补齐历史会话」→ 调 webchatAuto:sweep（不能错调成只采 10 条的 run）', async () => {
    const sweep = vi.fn(async () => ({
      ok: true,
      state: base({
        lastRound: {
          at: Date.parse('2026-11-19T19:40:00+08:00'), trigger: 'sweep',
          results: [{ site: 'deepseek', status: 'exported', scanned: 200, exported: 30 }],
        },
      }),
    }));
    const run = vi.fn(async () => ({ ok: true, state: base() }));
    setHost({ sweep, run });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-sweep-btn')).toBeTruthy());

    await userEvent.click(screen.getByTestId('wa-sweep-btn'));

    await waitFor(() => expect(sweep).toHaveBeenCalledTimes(1));
    expect(run).not.toHaveBeenCalled();
    // 结果表照常回显本轮真值（30/200），不是前端自己算的
    await waitFor(() => expect(screen.getByTestId('wa-row-deepseek').textContent).toContain('已导出'));
    expect(screen.getByTestId('wa-row-deepseek').textContent).toContain('30');
  });

  test('补齐历史失败：如实报错，不假装已经在补', async () => {
    setHost({ sweep: async () => ({ ok: false, error: '补齐历史失败：本机接收端未就绪' }) });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-sweep-btn')).toBeTruthy());
    const before = screen.getByTestId('wa-enable-st').textContent;

    await userEvent.click(screen.getByTestId('wa-sweep-btn'));

    await waitFor(() => expect(screen.getByTestId('webchat-auto-err').textContent).toContain('接收端未就绪'));
    // 失败回执只有 { ok:false, error }、没有 config：绝不能被当成新状态覆盖掉已加载的配置，
    // 否则整块设置区会消失（2026-11-19 单元测试抓到的真实崩溃路径）
    expect(screen.getByTestId('wa-enable-st').textContent).toBe(before);
  });

  test('补齐历史按钮上写明「只补还没采过的」，避免被当成重新全量导出', async () => {
    setHost({});
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-sweep-hint')).toBeTruthy());
    expect(screen.getByTestId('wa-sweep-hint').textContent).toContain('还没采过');
  });
});

describe('WebchatAutoCard · 每轮导出条数', () => {
  test('perRound 显示当前值，点「10 条」调用 apply({perRound:10})', async () => {
    let applied: Record<string, unknown> | null = null;
    setHost({
      state: async () => base({ config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ['deepseek'] } }),
      set: async (patch) => { applied = patch; return { ok: true, state: base({ config: { enabled: true, intervalMinutes: 60, perRound: 10, sites: ['deepseek'] } }) }; },
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-per-round-pick')).toBeTruthy());
    expect(screen.getByTestId('wa-per-round-st').textContent).toContain('3 条');

    await userEvent.click(screen.getByTestId('wa-per-round-pick').querySelector('[data-value="10"]') as HTMLElement);

    await waitFor(() => expect(applied).toEqual({ perRound: 10 }));
    await waitFor(() => expect(screen.getByTestId('wa-per-round-st').textContent).toContain('10 条'));
  });
});

// ── 自定义站点：用户要能自己加站 / 删站（2026-11-29 用户要求）──────────────────
describe('WebchatAutoCard · 自定义站点', () => {
  test('填名称+入口地址点添加 → 提交 customSites，新站自动勾选', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const set = vi.fn(async (patch: Record<string, unknown>) => {
      calls.push(patch);
      if (patch.customSites) {
        return base({ config: {
          enabled: true, intervalMinutes: 60, perRound: 3, sites: ['deepseek'],
          customSites: [{ key: 'custom-chat-example-com', label: '某AI', entryUrl: 'https://chat.example.com/', hosts: ['chat.example.com'] }],
        } });
      }
      return base({ config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ['deepseek', 'custom-chat-example-com'] } });
    });
    setHost({ set });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-custom-add')).toBeTruthy());

    await userEvent.type(screen.getByTestId('wa-custom-label'), '某AI');
    await userEvent.type(screen.getByTestId('wa-custom-url'), 'https://chat.example.com/');
    await userEvent.type(screen.getByTestId('wa-custom-sidebar'), '.chat-item');
    await userEvent.click(screen.getByTestId('wa-custom-add'));

    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    const first = calls[0].customSites as Array<Record<string, unknown>>;
    expect(first[0].label).toBe('某AI');
    expect(first[0].entryUrl).toBe('https://chat.example.com/');
    expect(first[0].sidebarSelector).toBe('.chat-item');
    // 第二次调用把新站勾上
    await waitFor(() => expect(calls.some((c) => Array.isArray(c.sites) && (c.sites as string[]).includes('custom-chat-example-com'))).toBe(true));
  });

  test('入口地址不合法 → 不提交，只在本区块报错（不污染整页错误条）', async () => {
    const set = vi.fn(async () => base());
    setHost({ set });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-custom-add')).toBeTruthy());
    await userEvent.type(screen.getByTestId('wa-custom-label'), '某AI');
    await userEvent.type(screen.getByTestId('wa-custom-url'), 'example.com');
    await userEvent.click(screen.getByTestId('wa-custom-add'));
    expect(screen.getByTestId('wa-custom-err').textContent).toContain('https://');
    expect(set).not.toHaveBeenCalled();
  });

  test('自定义站有删除按钮：点了连同勾选一起摘掉', async () => {
    // 形参显式声明：否则 mock.calls 的元组是 []，取 [0][0] 会被 TS 判成越界
    const set = vi.fn(async (_patch: Record<string, unknown>) => base({ config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ['deepseek'] } }));
    setHost({
      set,
      state: async () => base({
        config: {
          enabled: true, intervalMinutes: 60, perRound: 3, sites: ['deepseek', 'custom-x'],
          customSites: [{ key: 'custom-x', label: '示例站', entryUrl: 'https://chat.example.com/', hosts: ['chat.example.com'] }],
        },
        // 主进程的 state.sites = 内置 + 自定义；删除按钮只在自定义站上出现
        sites: [...SITES, { key: 'custom-x', label: '示例站' }],
      }),
    });
    render(<WebchatAutoCard />);
    await waitFor(() => expect(screen.getByTestId('wa-site-del-custom-x')).toBeTruthy());
    await userEvent.click(screen.getByTestId('wa-site-del-custom-x'));
    await waitFor(() => expect(set).toHaveBeenCalled());
    const patch = set.mock.calls[0][0] as Record<string, unknown>;
    expect(patch.customSites).toEqual([]);
    expect(patch.sites).toEqual(['deepseek']);
  });
});
