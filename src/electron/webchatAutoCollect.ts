// 阶段 B：网页会话无头自动采集器（Electron 侧接线）。
//
// 为什么不用 Playwright：本项目打包明确排除 node_modules（`electron-builder.config.cjs` 的
// `files: ['!node_modules/**/*']`），主进程 bundle 也只外置 electron/pg/pglite
// （`tools/build-electron.cjs`），所以运行期 `require('playwright')` 必然失败；
// 它还要自带 150MB+ 浏览器二进制。改用 Electron 自带 Chromium：
//   · 隐藏 BrowserWindow + `persist:` partition → 登录态落在 <userData>/Partitions/，
//     与主进程自己的 Local State 天然隔离（放同一个 userDataDir 会互抢 lockfile）；
//   · `executeJavaScript(core.js 源码)` 等价于插件的 addScriptTag，选择器一行都不用重写；
//   · 不是 CDP 注入，`navigator.webdriver` 不上报，风控面更小。
//
// 三条纪律（与插件同源）：抽取为空不产出、单站失败不打断、成功后才记账。
import { BrowserWindow } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WEBCHAT_SITES } from '../shared/webchatSites.ts';
import {
  AUTO_LOAD_TIMEOUT_MS, AUTO_MAX_ATTEMPTS_MANUAL, AUTO_MAX_ATTEMPTS_ROUND, AUTO_MAX_ATTEMPTS_SWEEP,
  AUTO_MAX_CHATS_MANUAL, AUTO_MAX_CHATS_PER_ROUND, AUTO_MAX_CHATS_SWEEP, AUTO_SITE_BUDGET_MS, AUTO_SWEEP_MAX_BATCHES,
  DEFAULT_AUTO_CONFIG, entryUrlFor, appendLedger, sitesToRepair, withTimeout, snapshotAfterRelease,
  autoDir, buildDriverScript, buildDetailExtractScript, countAbnormal, isAbnormalSiteStatus,
  isAllowedDetailUrl, judgeSite, mergeRepairRound,
  parseDriverResult, readAutoConfig, readAutoState, writeAutoConfig, writeAutoState,
  type AutoActivity, type AutoPatch, type AutoState, type RepairRecord, type RoundSummary,
  type SiteRoundResult, type WebchatAutoConfig,
} from './webchatAutoConfig.ts';
import { applyCleanUserAgent } from './webchatAutoUa.ts';
import { renewMimoSsoIfNeeded } from './webchatAutoSso.ts';
import { conversationIdFromUrl, listCollectedIds, pickNewChatsById } from './webchatIdReconcile.ts';

export interface AutoCollectorDeps {
  /** 数据根（配置/状态/账本都落这里） */
  root: () => string;
  /** shared/core.js 的绝对路径（开发态读仓库，安装态读 resources/webchat-exporter） */
  coreJsPath: () => string;
  /** 本机接收端（端口是探测出来的，拿不到就如实报「未就绪」而不是硬编码） */
  ingest: () => { port: number; token: string } | null;
  /** 导出根目录（与接收端共用同一真源）；扫 <root>/<site>/*.md 得「已采 ID 集合」 */
  exportDir: () => string;
  log: (event: string, data?: Record<string, unknown>, level?: 'warn' | 'error') => void;
}

export interface AutoStateView {
  ok: true;
  config: WebchatAutoConfig;
  running: boolean;
  lastRound: RoundSummary | null;
  nextAt: number | null;
  /** 已登录窗口（用户在点「重新登录」时能看到窗口是否开着） */
  loginWindows: string[];
  /** 已知站点（卡片渲染站点列表用；label 只显示中文名） */
  sites: Array<{ key: string; label: string }>;
  /** 本轮不可用的原因（接收端未就绪等），空串=正常 */
  blocked: string;
  /** 站点最近一次重新登录的时间；晚于 lastRound.at 的 need_relogin 已被用户处理，计数剔除 */
  relogins: Record<string, number>;
  /** 当前正在跑的任务（含种类与逐站进度）；没有任务时为 null */
  activity: AutoActivity | null;
  /** 兼容字段：等价于 activity.kind==='repair' 时的进度，其它任务为 null */
  repairProgress: RepairProgressView | null;
  /** 上一次一键修复的存档（落盘）；从没修过为 null */
  lastRepair: RepairRecord | null;
}

export interface RepairProgressView {
  done: number;
  total: number;
  activeSite: string;
  status: string;
}

/** 一键修复回执：fixed=这轮真修好的站点数；stillFailed=真重采后仍异常的站点数（绝不藏） */
export interface RepairResult {
  fixed: number;
  stillFailed: number;
  sites: string[];
  /** true=上一轮还在跑，本次未执行（不是「修了没效果」，必须和真跑区分开） */
  busy?: boolean;
  /** busy 时说清在跑什么、跑到哪一步 */
  error?: string;
  state: AutoStateView;
}

export interface WebchatAutoCollector {
  state(): AutoStateView;
  apply(patch: AutoPatch): AutoStateView;
  runNow(): Promise<RoundSummary>;
  /** 补齐历史：按游标把侧栏剩下的会话分批采完（一次性把历史补齐，之后回到增量） */
  sweepNow(): Promise<RoundSummary>;
  /**
   * 一键修复：对上一轮快照里的全部异常站点真重采一轮。
   * 只有新采到的结果才能换掉旧异常；仍失败的如实保留新原因，绝不标记为「已处理」。
   */
  repairIssues(): Promise<RepairResult>;
  openLogin(site: string): Promise<{ ok: boolean; error?: string }>;
  stop(): void;
}

export function createWebchatAutoCollector(deps: AutoCollectorDeps): WebchatAutoCollector {
  let cfg: WebchatAutoConfig = readAutoConfig(deps.root());
  let state: AutoState = readAutoState(deps.root());
  let running = false;
  /** 采集器已停止（退出/重建实例）：停止期间不再触发登录后补采，避免关窗即重启一轮 */
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let nextAt: number | null = null;
  // 当前任务（种类 + 逐站进度）：只在内存里，UI 轮询 state 时读到；不落 state.json（那是持久结果快照）
  let activity: AutoActivity | null = null;
  const wins = new Map<string, BrowserWindow>();
  const loginWins = new Map<string, BrowserWindow>();

  /** 起一个任务：UI 靠 kind 决定「哪个按钮显示进行中文案」，不再让所有按钮一起变「正在…」 */
  function beginTask(kind: AutoActivity['kind'], total: number, site: string | null): void {
    activity = { kind, startedAt: Date.now(), done: 0, total: Math.max(1, total), site };
  }

  /** 推进一格并换当前站：done 只增不减，翻页时用它算「x/N」 */
  function stepTask(site: string | null, done?: number): void {
    if (!activity) return;
    activity = {
      ...activity,
      site,
      done: done ?? Math.min(activity.done + 1, activity.total),
    };
  }

  function endTask(): void { activity = null; }

  /** 给用户看的一句话任务描述（busy 拒绝、日志共用同一口径，不写第二套） */
  function describeActivity(): string {
    if (!activity) return '空闲';
    const name = { round: '采集', sweep: '补齐历史', repair: '修复异常', login: '登录后补采' }[activity.kind];
    const where = activity.site ? ` ·${siteLabel(activity.site)}` : '';
    return `${name}中 ${Math.min(activity.done + 1, activity.total)}/${activity.total}${where}`;
  }

  function siteLabel(key: string): string {
    return WEBCHAT_SITES.find((s) => s.key === key)?.label
      ?? cfg.customSites.find((s) => s.key === key)?.label
      ?? key;
  }

  const blockedReason = (): string => (deps.ingest() ? '' : '本机接收端未就绪（端口没起来）：暂时无法落盘，不是站点问题');

  function clearTimer(): void {
    if (timer) { clearTimeout(timer); timer.unref?.(); timer = null; }
    nextAt = null;
  }

  function schedule(): void {
    clearTimer();
    if (!cfg.enabled) return;
    const delay = cfg.intervalMinutes * 60_000;
    nextAt = Date.now() + delay;
    timer = setTimeout(() => {
      void runRound('timer').catch((e) => {
        deps.log('webchat-auto:round-fail', { error: String((e as Error)?.message ?? e) }, 'warn');
      }).finally(() => schedule());
    }, delay);
    timer.unref?.();
  }

  /**
   * 该站点的隐藏窗口。
   * 复用范围只限「同一站点的单次采集/多批次 sweep 内」；**跨站不保留**——
   * 轮采纪律见 `releaseHiddenWindow`：一站采完立刻销毁，下一站再建。
   * 登录态在 `persist:webchat-<site>` 分区（磁盘）里，销毁窗口不丢登录态。
   */
  function ensureHiddenWindow(site: string): BrowserWindow {
    const existed = wins.get(site);
    if (existed && !existed.isDestroyed()) return existed;
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 860,
      title: `自动采集 · ${site}`,
      // 隐藏窗口也要走完整渲染管线（BrowserWindow 选项，不是 webPreferences 里的；默认 true，写出来防误改）
      paintWhenInitiallyHidden: true,
      webPreferences: {
        partition: `persist:webchat-${site}`,
        // 隐藏窗口默认会被节流：setTimeout 可能被拖到分钟级，等页面变化的轮询直接失效
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    // 站点风控只认 UA 里的 Electron 标记；必须在 loadURL 前剥离，否则第一屏就被判「使用环境异常」
    applyCleanUserAgent(win.webContents);
    // 绝对护栏：采集器窗口一律不许开新窗口。
    // 2026-11-19 真机事故：隐藏窗没登录 DeepSeek，驱动把登录页的「用户协议/备案/反馈表」
    // 当成会话逐个点击 → 弹出 5 个外部窗口，用户被严重打扰。就算 item 判据日后又出错，
    // 这一层也要保证「最坏只是采不到」，绝不能变成「替用户乱点外部链接」。
    win.webContents.setWindowOpenHandler((details) => {
      deps.log('webchat-auto:popup-denied', { site, url: String(details.url ?? '').slice(0, 200) }, 'warn');
      return { action: 'deny' };
    });
    win.on('closed', () => { wins.delete(site); });
    wins.set(site, win);
    return win;
  }

  /**
   * 轮采收尾：一站采集结束后立刻销毁该站隐藏窗口（2026-12-01 用户要求）。
   *
   * 采集动作本来就是串行的（`for ... await`），但窗口此前按站点长期复用 →
   * 一轮跑完 7 个站点，7 个 Chromium 渲染进程全留在内存里（实测私有内存约 3.2 GB）。
   * 现在改成「一站采完 → 销毁窗口 → 下一站新建」，任意时刻最多一个采集渲染进程。
   *
   * 代价：每站下一轮要重新加载页面（多几秒）。登录态在 `persist:webchat-<site>`
   * 分区里，不受销毁窗口影响。
   */
  function releaseHiddenWindow(site: string): void {
    const w = wins.get(site);
    if (w && !w.isDestroyed()) w.destroy();
    wins.delete(site);
  }

  /**
   * 任务收尾兜底：把当前持有的隐藏窗口**全部**销毁（幂等，重复调用无副作用）。
   *
   * 站点级 `releaseHiddenWindow` 已经逐站释放，但它依赖「每条路径都记得写 finally」。
   * 只要将来有任一分支漏掉（新增采集入口、异常早退、批量循环中途 return），
   * 那个站的 Chromium 渲染进程就会永久常驻 —— 正是 2026-12-01「一轮跑完 7 个渲染进程 ~3.2 GB」的老病。
   * 因此每个任务的最外层 finally 必须再兜一次，保证「任务结束 = 零采集窗口」。
   */
  function releaseAllHiddenWindows(): void {
    const held = Array.from(wins.values());
    wins.clear();
    for (const w of held) { if (!w.isDestroyed()) w.destroy(); }
  }

  /**
   * 注入页面内的跳过键 = 导出目录里该站点现存的 .md 文件名（<会话ID>.md）。
   *
   * 迁移完成前曾把旧内容指纹（doneKeys）一起注入做兜底，避免时间戳文件被重复导出；
   * 迁移已实跑（2026-11-20）后必须撤掉：否则删掉 <ID>.md 后旧内容键仍命中跳过，
   * 「删文件即重采」失效。文件系统是唯一账本，state.doneKeys 只读兼容、不再参与判据。
   */
  function skipKeysForSite(site: string): string[] {
    // 没有 `## 用户` 的旧坏文件不算已采：否则 2026-11-19 那些「只有助手」的会话
    // 会被文件系统的 ID 账永久挡住，修了抽取代码也永远不会被重采回来。
    return [...listCollectedIds(join(deps.exportDir(), site), { requireUserMessage: true })];
  }

  async function collectSite(
    site: string,
    maxChats: number,
    opts?: { startAt?: number; startKey?: string; maxAttempts?: number },
  ): Promise<SiteRoundResult> {
    const entry = entryUrlFor(site, cfg);
    if (!entry) return { site, status: 'error', scanned: 0, exported: 0, reason: `没有该站点的入口地址：${site}` };
    const ingest = deps.ingest();
    if (!ingest) return { site, status: 'error', scanned: 0, exported: 0, reason: blockedReason() };

    const win = ensureHiddenWindow(site);
    // 小米 MiMO（2026-12-30）：Studio 登录态是会话级 Cookie，重启桌面端即丢；
    // 分区里有持久账号 passToken 时先静默走一次站点自己的 SSO 续期，再打开站点。
    await renewMimoSsoIfNeeded(site, win, deps.log);
    try {
      // 打开站点也必须有上限：302 连环跳 / 证书拦截 / 下载弹窗都会让 loadURL 永不返回。
      await withTimeout(win.loadURL(entry), AUTO_LOAD_TIMEOUT_MS, '打开站点');
    } catch (e) {
      return { site, status: 'error', scanned: 0, exported: 0, reason: `打开站点失败：${String((e as Error)?.message ?? e)}` };
    }
    // 文心一言 2026-11-29 真事故：yiyan.baidu.com 302 → wenxin.baidu.com/search/...，
    // loadURL 返回后导航还没落地就 executeJavaScript → WebFrame was removed。
    // 修法：① 注入前等导航稳定（isLoading 落 false + 一小段 settle）；② 撞 WebFrame 错误
    // 就 reload 一次再注入。这是真的重跑，不是把 error 记成已处理。
    const settleNav = async () => {
      for (let i = 0; i < 40; i += 1) {
        if (!win.webContents.isLoading()) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      await new Promise((r) => setTimeout(r, 150));
    };
    const skipKeys = skipKeysForSite(site);
    // 驱动脚本内部要逐条点开会话（每条最多 CHAT_WAIT_MS=10s），所以这里的超时必须按「要走的步数」
    // 放大，不能一律 30s：否则 sweep 30 条会在半路被误判超时。上限压到单站预算的 3/4，
    // 给 loadURL 与收尾留余量。
    const steps = opts?.maxAttempts ?? maxChats;
    const driverTimeout = Math.min(
      AUTO_SITE_BUDGET_MS - 90_000,
      Math.max(90_000, steps * 15_000 + 30_000),
    );
    const injectAndRun = async (): Promise<unknown> => {
      const coreSrc = readFileSync(deps.coreJsPath(), 'utf8');
      await win.webContents.executeJavaScript(coreSrc, true);
      return withTimeout(
        win.webContents.executeJavaScript(
          buildDriverScript({
            siteKey: site,
            customSites: cfg.customSites,
            maxChats,
            skipKeys,
            startAt: opts?.startAt ?? 0,
            startKey: opts?.startKey ?? '',
            maxAttempts: opts?.maxAttempts,
          }), true,
        ),
        driverTimeout,
        '页面采集脚本',
      );
    };
    // 2026-11-29 17:04 实采暴露新文案：wenxin 跳转搜索页时撞的是
    // 「Render frame was disposed before the request completed」（不是旧 WebFrame was removed），
    // 旧正则没兜住 → 直接报 error。补上 disposed 系文案，让这类导航竞态同样 reload 真重跑。
    const isNavRace = (msg: string) => /WebFrame was removed|frame was (?:destroyed|disposed)|Render frame was disposed|Execution context was destroyed|Cannot find context/i.test(msg);
    let raw: unknown;
    try {
      await settleNav();
      try {
        raw = await injectAndRun();
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        if (!isNavRace(msg) || win.isDestroyed()) throw e;
        deps.log('webchat-auto:nav-race-retry', { site, msg: msg.slice(0, 120) }, 'warn');
        await withTimeout(win.loadURL(entry), AUTO_LOAD_TIMEOUT_MS, '重载站点');
        await settleNav();
        raw = await injectAndRun();
      }
    } catch (e) {
      return { site, status: 'error', scanned: 0, exported: 0, reason: `页面执行失败：${String((e as Error)?.message ?? e)}` };
    }

    const parsed = parseDriverResult(raw);
    if (!parsed) return judgeSite(site, null, 0);
    // 页面自己承认停在登录墙（Kimi 未登录时侧栏写着「登录以同步历史会话」）：
    // 这种「0 条」跟「结构变了」是两件事，混着报会让人一直去修适配器，其实只要登录一次。
    if (parsed.loginWall && parsed.items.length === 0) {
      return { site, status: 'need_relogin', scanned: 0, exported: 0, reason: `${parsed.loginWall}（站点没登录，采集窗里看不到任何会话）` };
    }
    // 逐条切换结果落动作日志：抽不到时这里是唯一能判「没跳转 vs 跳了没正文」的证据，
    // 不落日志就只能靠再打一次包去猜（2026-11-19 就是这么被坑了一轮）
    deps.log('webchat-auto:steps', {
      site,
      scanned: parsed.items.length,
      steps: parsed.steps.map((s) => `${s.title.slice(0, 12)}:${s.why || `ok/${s.msgs}`}:c${s.containers}`).join(','),
      diag: { semantic: parsed.diag?.semantic ?? null, groupRows: parsed.diag?.groupRows ?? null, msgRows: parsed.diag?.messageAreaRows ?? null },
    });
    // 一条都没抽到 → 落一份页面快照：下次排查读结构，不用「再打一版包让用户再点一次」
    if (parsed.debug) {
      const file = join(autoDir(deps.root()), `debug-${site}.html`);
      try {
        mkdirSync(autoDir(deps.root()), { recursive: true });
        writeFileSync(file, [
          `<!-- url: ${parsed.debug.url} -->`,
          `<!-- title: ${parsed.debug.title} -->`,
          `<!-- visibility: ${parsed.debug.visibility} -->`,
          parsed.debug.html,
        ].join('\n'), 'utf8');
        deps.log('webchat-auto:snapshot', { site, file, bytes: parsed.debug.html.length, visibility: parsed.debug.visibility });
      } catch (e) {
        deps.log('webchat-auto:snapshot-fail', { site, error: String((e as Error)?.message ?? e) }, 'warn');
      }
    }

    // 智谱两阶段第二段：页面内只捕获了 gdetail URL（脚本没被导航摧毁），
    // 主进程在同一个隐藏窗里逐条 loadURL 详情页 → 注入 core.js → 抽正文。
    // 导航发生在脚本之外，不会杀任何正在跑的 executeJavaScript。
    if (parsed.detailUrls?.length) {
      const detailChats: typeof parsed.chats = [];
      for (let di = 0; di < parsed.detailUrls.length; di += 1) {
        const detailUrl = parsed.detailUrls[di];
        if (!isAllowedDetailUrl(site, detailUrl)) {
          deps.log('webchat-auto:detail-url-rejected', { site, url: detailUrl.slice(0, 160) }, 'warn');
          continue;
        }
        const label = parsed.items[di] || `会话${di + 1}`;
        try {
          // gdetail 带 authCode 的 SPA 常在加载中二次导航（location.replace / 重定向）→
          // loadURL 的 promise 以 ERR_ABORTED(-3) reject，但 webContents 可能已到详情。
          // 这里只记录不中断：吞掉后照常 settle + 注入 + 抽取，抽不到也会落真实 DOM 快照，
          // 下一轮照快照精修，不再靠猜。
          try {
            await withTimeout(win.loadURL(detailUrl), AUTO_LOAD_TIMEOUT_MS, '打开会话详情');
          } catch (navErr) {
            deps.log('webchat-auto:detail-nav-aborted', {
              site, url: detailUrl.slice(0, 160),
              error: String((navErr as Error)?.message ?? navErr),
              at: win.webContents.getURL(),
            }, 'warn');
          }
          await settleNav();
          await win.webContents.executeJavaScript(readFileSync(deps.coreJsPath(), 'utf8'), true);
          const raw = await win.webContents.executeJavaScript(buildDetailExtractScript({ siteKey: site, title: label }), true);
          const d = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
          const msgs = Array.isArray(d.messages)
            ? (d.messages as Array<Record<string, unknown>>)
              .filter((m) => typeof m?.role === 'string' && typeof m?.text === 'string')
              .map((m) => ({ role: m.role as string, text: m.text as string }))
            : [];
          if (msgs.length && typeof d.markdown === 'string' && d.markdown.trim() && msgs.some((m) => m.role === 'user')) {
            const chatId = conversationIdFromUrl(detailUrl) ?? '';
            detailChats.push({
              title: label, id: chatId, url: detailUrl,
              path: typeof d.path === 'string' ? d.path : '',
              messages: msgs, key: typeof d.key === 'string' ? d.key : '',
              sig: typeof d.sig === 'string' ? d.sig : '',
              markdown: d.markdown,
            });
          } else if (d.debug && typeof d.debug === 'object') {
            // 详情页抽不到 → 落快照：下一轮照真实 DOM 补选择器，不再靠猜
            const snap = d.debug as Record<string, unknown>;
            const file = join(autoDir(deps.root()), `debug-${site}-detail.html`);
            try {
              mkdirSync(autoDir(deps.root()), { recursive: true });
              writeFileSync(file, [
                `<!-- url: ${String(snap.url || '')} -->`, `<!-- title: ${String(snap.title || '')} -->`,
                `<!-- visibility: ${String(snap.visibility || '')} -->`, String(snap.html || ''),
              ].join('\n'), 'utf8');
              deps.log('webchat-auto:detail-snapshot', { site, file, bytes: String(snap.html || '').length }, 'warn');
            } catch { /* 快照写失败不阻断 */ }
          }
        } catch (e) {
          deps.log('webchat-auto:detail-extract-fail', { site, url: detailUrl.slice(0, 160), error: String((e as Error)?.message ?? e) }, 'warn');
        }
      }
      deps.log('webchat-auto:detail-extracted', { site, urls: parsed.detailUrls.length, chats: detailChats.length });
      parsed.chats = [...parsed.chats, ...detailChats];
    }

    // 主进程侧再按「文件系统即账本」对一次差集：页面内已跳一遍，这里防并发/回传脏数据
    const collected = listCollectedIds(join(deps.exportDir(), site), { requireUserMessage: true });
    const fresh = pickNewChatsById(parsed.chats, collected);
    let exported = 0;
    const failures: string[] = [];
    for (const chat of fresh) {
      try {
        const res = await fetch(`http://127.0.0.1:${ingest.port}/export`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${ingest.token}` },
          body: JSON.stringify({
            site,
            title: chat.title,
            url: chat.url,
            // 会话 ID 决定落盘文件名；接收端同名即覆盖，不再出现 -1/-2 副本
            conversationId: chat.id || undefined,
            exportedAt: Date.now(),
            markdown: chat.markdown,
            auditSource: chat.messages,
          }),
        });
        const body = await res.json() as { ok?: boolean; error?: string };
        if (res.ok && body.ok) {
          exported += 1;
          // 不再写内容指纹账：文件本身（<ID>.md）就是账，删文件即重采。
          // 失败依然不记任何东西——那会让这段内容永远导不出去（插件 0.4.0 的教训）。
        } else {
          failures.push(`${chat.title}: ${body.error ?? `HTTP ${res.status}`}`);
        }
      } catch (e) {
        failures.push(`${chat.title}: ${String((e as Error)?.message ?? e)}`);
      }
    }

    // 进度信息（跳过了几条 / 下批从哪开始 / 是否扫到底）必须随结果回传：
    // 补齐历史靠它推进游标，只报「导出 0 条」等于把「走完了」和「卡住了」混成一种状态
    const missing = Math.max(0, parsed.attempts - parsed.chats.length - parsed.skipped);
    const progress = {
      skipped: parsed.skipped, missing, nextStart: parsed.nextStart, cursorKey: parsed.cursorKey, reachedEnd: parsed.reachedEnd,
    };
    const judged = { ...judgeSite(site, parsed, exported), ...progress };
    if (failures.length > 0) {
      const reason = `有 ${failures.length} 条导出失败：${failures.slice(0, 2).join('；')}`;
      return exported > 0
        ? { ...judged, reason }
        : { site, status: 'error', scanned: judged.scanned, exported: 0, reason, ...progress };
    }
    return judged;
  }

  /**
   * 带总预算的采集入口（2026-11-29）：任何一步卡住都在预算内强制收口成 error 并销毁该站窗口。
   * 纪律：超时如实记 error（原因写明超时），绝不伪装成 no_new；`running` 由外层 finally 释放。
   */
  async function collectSiteSafe(
    site: string,
    maxChats: number,
    opts?: { startAt?: number; startKey?: string; maxAttempts?: number },
  ): Promise<SiteRoundResult> {
    try {
      return await withTimeout(collectSite(site, maxChats, opts), AUTO_SITE_BUDGET_MS, `${site} 采集`);
    } catch (e) {
      const reason = `采集超时被强制收口：${String((e as Error)?.message ?? e)}`;
      deps.log('webchat-auto:site-timeout', { site, reason }, 'warn');
      // 超时 = 页面里那段脚本可能还在跑：必须销毁窗口，否则它会一直占着 partition
      const w = wins.get(site);
      if (w && !w.isDestroyed()) { w.destroy(); wins.delete(site); }
      return { site, status: 'error', scanned: 0, exported: 0, reason };
    }
  }

  /**
   * 登录窗关闭后立刻对该站真补采一次（2026-11-29 用户第二问：登录了还让重登）。
   * 旧实现只写一个 relogins 时间戳：error 站的状态永远不改、UI 永远挂失败块，
   * 用户看到的就是「我明明登录了，你还要我登录」。现在状态只由真重采结果决定。
   */
  async function verifySiteAfterLogin(site: string): Promise<void> {
    if (stopped || !cfg.sites.includes(site)) return;
    // 修复轮/采集轮还在跑：等它释放（最多 5 分钟），别对同一 partition 并行开第二个流程
    for (let i = 0; i < 300 && running; i += 1) await new Promise((r) => setTimeout(r, 1000));
    if (running || stopped) {
      deps.log('webchat-auto:login-verify-skip', { site, why: 'running' }, 'warn');
      return;
    }
    running = true;
    beginTask('login', 1, site);
    try {
      const plan = planFor('manual');
      let fresh: SiteRoundResult;
      try {
        fresh = await collectSiteSafe(site, plan.maxChats, { startAt: 0, maxAttempts: plan.maxAttempts });
      } finally {
        releaseHiddenWindow(site);
      }
      const old = state.lastRound?.results ?? [];
      const results = old.some((r) => r.site === site)
        ? old.map((r) => (r.site === site ? fresh : r))
        : [...old, fresh];
      state = writeAutoState(deps.root(), { ...state, lastRound: { at: Date.now(), trigger: 'manual', results } });
      deps.log('webchat-auto:login-verify', {
        site, status: fresh.status, scanned: fresh.scanned, exported: fresh.exported,
      });
    } finally {
      releaseAllHiddenWindows();
      running = false;
      endTask();
    }
  }

  /** 按触发方式决定「收几条新的 / 最多走几步」 */
  function planFor(trigger: RoundSummary['trigger']): { maxChats: number; maxAttempts: number } {
    if (trigger === 'sweep') return { maxChats: AUTO_MAX_CHATS_SWEEP, maxAttempts: AUTO_MAX_ATTEMPTS_SWEEP };
    if (trigger === 'manual') return { maxChats: AUTO_MAX_CHATS_MANUAL, maxAttempts: AUTO_MAX_ATTEMPTS_MANUAL };
    // 定时轮「收几条」由用户在参数页选（默认 3）。步数跟着放大：顶部压着已采的，步数不够就永远收不满
    const perRound = cfg.perRound ?? AUTO_MAX_CHATS_PER_ROUND;
    return { maxChats: perRound, maxAttempts: Math.max(AUTO_MAX_ATTEMPTS_ROUND, perRound * 3) };
  }

  /**
   * 补齐历史：没有游标，每批都从侧栏顶部重新对账。
   *
   * 已采会话由「文件系统里的 <ID>.md」跳过，所以下一批会自然越过上一批采到的，继续找没采的；
   * 不再写 state.cursors（位置游标在虚拟列表 + 动态排序下不是稳定坐标，曾撞 200 上限死锁）。
   */
  async function collectSiteSweep(site: string): Promise<SiteRoundResult> {
    const plan = planFor('sweep');
    let exported = 0;
    let scanned = 0;
    let skipped = 0;
    let missing = 0;
    let batches = 0;
    let last: SiteRoundResult | null = null;
    // 状态跨批聚合：整站结果不能只看最后一批。中间批若真出错（抽取失败 / 页面结构变了 / 要重登），
    // 末批的空尾批 no_new 不该把异常盖掉；反之末批误报也不能抹掉前面所有「扫到底」的正常批。
    // 只收明确的异常态，正常态（no_new/exported）不记——导出条数另行合计。
    let worstStatus: 'error' | 'need_relogin' | 'dom_changed' | null = null;
    let worstReason = '';
    // 2026-11-30 补不全根因：旧版每批 startAt=0 且 `exported===0` 就 break，
    // 顶部 40 条已采 → 一批空转就停，10 批预算形同虚设，侧栏第 41 条以后永远不扫。
    // 修法：用每批回传的 nextStart 推进游标；只有真正扫到底（reachedEnd）或站点不可采才停。
    let cursor = 0;
    // 稳定键游标：每批回传 cursorKey（下一条待处理项的 href/sid），下一批按它在 items 里重新定位。
    // 数字 nextStart 只作诊断/兜底：虚拟列表每批条数会变（豆包 318→246→238），下标会指错条目。
    let cursorKey = '';
    for (let batch = 0; batch < AUTO_SWEEP_MAX_BATCHES; batch += 1) {
      const r = await collectSiteSafe(site, plan.maxChats, { startAt: cursor, startKey: cursorKey, maxAttempts: plan.maxAttempts });
      last = r;
      batches += 1;
      scanned = r.scanned || scanned;
      exported += r.exported;
      skipped += r.skipped ?? 0;
      missing += r.missing ?? 0;
      // 站点不可采就停：拿同一批空转 10 次只会把「未登录」重复十遍
      if (r.status === 'need_relogin' || r.status === 'dom_changed' || r.status === 'error') {
        // 记下异常供整站聚合；错误优先（error > need_relogin > dom_changed）
        const rank = { error: 3, need_relogin: 2, dom_changed: 1 } as const;
        const prevRank = worstStatus ? rank[worstStatus] : 0;
        if (rank[r.status] > prevRank) { worstStatus = r.status; worstReason = r.reason ?? ''; }
        break;
      }
      // 扫到底才停；「这批导出 0」只说明这一段都在账里，游标还要继续往下推
      if (r.reachedEnd) break;
      // 游标没前进就停：稳定键与数字都不动 = 驱动回传异常值，避免同一批死循环
      const nextKey = r.cursorKey ?? '';
      const next = r.nextStart ?? 0;
      if (!nextKey && next <= cursor) break;
      cursorKey = nextKey;
      cursor = next;
    }
    const base = last ?? { site, status: 'no_new' as const, scanned: 0, exported: 0 };
    // 优先级：真异常 > 有导出 > 末批状态。这样「跳过 120 + 末批空尾批」不再被报成结构变了，
    // 而中间批真出错也不会被末批的 no_new 盖住。
    const status = worstStatus ?? (exported > 0 ? 'exported' : base.status);
    const reason = worstReason || (base.reason
      ?? (batches > 0 ? `补齐历史：走了 ${batches} 批，采到 ${exported} 条新的` : undefined));
    return {
      ...base,
      site,
      scanned,
      exported,
      skipped,
      missing,
      status,
      reason,
    };
  }

  async function runRound(trigger: RoundSummary['trigger']): Promise<RoundSummary> {
    if (running) {
      // 已经在跑就不再叠加（并发点击「立即采一轮」不该起两个浏览器流程），
      // 但必须带上 busy 标记：否则前端拿到的是一份旧快照，看起来像「点了没反应」。
      const last = state.lastRound;
      return { ...(last ?? { at: Date.now(), trigger, results: [] }), busy: true };
    }
    running = true;
    beginTask(trigger === 'sweep' ? 'sweep' : 'round', cfg.sites.length, cfg.sites[0] ?? null);
    try {
      const results: SiteRoundResult[] = [];
      const plan = planFor(trigger);
      for (const site of cfg.sites) {
        stepTask(site);
        // 轮采：一站 await 完再下一站；无论成败都在 finally 里销毁该站窗口，
        // 保证「同一时刻最多一个采集渲染进程」（见 releaseHiddenWindow）。
        try {
          if (trigger === 'sweep') {
            results.push(await collectSiteSweep(site));
          } else {
            // 增量轮恒从侧栏顶部开始：顺序=时间倒序，新的在最上面；已采的由页面内 skipKeys 跳过
            results.push(await collectSiteSafe(site, plan.maxChats, { startAt: 0, maxAttempts: plan.maxAttempts }));
          }
        } finally {
          releaseHiddenWindow(site);
        }
      }
      const summary: RoundSummary = { at: Date.now(), trigger, results };
      state = writeAutoState(deps.root(), { ...state, lastRound: summary });
      appendLedger(deps.root(), summary);
      deps.log('webchat-auto:round', {
        trigger,
        sites: results.map((r) => `${r.site}:${r.status}:${r.exported}/${r.scanned}`).join(','),
      });
      return summary;
    } finally {
      // 兜底：站点级释放各自已跑过，这里再全清一次，保证「一轮结束 = 零采集窗口」
      releaseAllHiddenWindows();
      running = false;
      endTask();
    }
  }

  function view(): AutoStateView {
    return {
      ok: true,
      config: cfg,
      running,
      lastRound: state.lastRound,
      nextAt,
      loginWindows: [...loginWins.keys()],
      // 内置 + 用户自定义站一起回给 UI：设置页要能勾选/删除自定义站
      sites: [
        ...WEBCHAT_SITES.map((s) => ({ key: s.key, label: s.label })),
        ...cfg.customSites.map((s) => ({ key: s.key, label: s.label })),
      ],
      blocked: blockedReason(),
      relogins: state.relogins,
      activity,
      // 兼容旧字段：只把 repair 任务翻译成 repairProgress，其它任务一律 null
      repairProgress: activity && activity.kind === 'repair'
        ? {
          done: activity.done,
          total: activity.total,
          activeSite: activity.site ?? '',
          status: activity.done >= activity.total ? '汇总中' : '采集中',
        }
        : null,
      lastRepair: state.lastRepair ?? null,
    };
  }

  // 启动即排程；enabled=false 时只是不排（手动仍可用）
  schedule();

  return {
    state: view,
    apply(patch: AutoPatch): AutoStateView {
      cfg = writeAutoConfig(deps.root(), { ...cfg, ...patch });
      schedule();
      deps.log('webchat-auto:config', { enabled: cfg.enabled, intervalMinutes: cfg.intervalMinutes, sites: cfg.sites.join(',') });
      return view();
    },
    runNow: () => runRound('manual'),
    sweepNow: () => runRound('sweep'),
    async repairIssues(): Promise<RepairResult> {
      const results = state.lastRound?.results ?? [];
      const abnormalBefore = new Set(results.filter((r) => isAbnormalSiteStatus(r.status)).map((r) => r.site));
      // 范围收敛到「异常站 + 结果表里没有的站」（判据在 sitesToRepair，单测直接锁这条）：
      // 正常的 no_new / exported 站跳过，不再把已采的 30 条重点一遍。
      const sites = sitesToRepair(cfg.sites, results);
      if (sites.length === 0) {
        return { fixed: 0, stillFailed: 0, sites: [], state: view() };
      }
      if (running) {
        // 采集/同步进行中别叠第二个窗口流程。旧实现这里静默返回 fixed:0：
        // 前端拿到一份「什么都没变」的回执，看着就像「修复一键就停了、也没进度」。
        // 现在必须明确告诉用户是在跑什么、跑到哪，以及本轮补修还没开始。
        return {
          fixed: 0, stillFailed: countAbnormal(results), sites, busy: true,
          error: `正在${describeActivity()}，这轮跑完再修复异常（本次没有执行修复）`,
          state: view(),
        };
      }
      running = true;
      // 进度初值：0/N，当前站是第一个待采站。UI 轮询能看到「修复中 0/7 ·doubao」。
      const startedAt = Date.now();
      beginTask('repair', sites.length, sites[0]);
      // 释放锁必须发生在「取回执快照」之前：`return { state: view() }` 里 view() 先求值、
      // finally 后执行，回执就会带着 running=true / 进度非空 回到前端 →
      // 按钮永久禁用、永远显示「正在修复异常」（2026-11-29 实事故：修完了还点不动）。
      const release = () => { releaseAllHiddenWindows(); running = false; endTask(); };
      let out: { fixed: number; stillFailed: number; sites: string[] };
      try {
        const plan = planFor('manual');
        // 对每个选中站真重采（复用已修好的入口/点击/导航重试逻辑），拿到新结果。
        // 每站完成就增量写一次 state：全站真重采要十几分钟，若等全部跑完才写盘，
        // UI 轮询 state 期间一直读到旧快照（"缺失1失败2"不变），用户以为修复没生效。
        // 增量写的是 real 结果的合并态（新站已进、失败如实保留），绝不写占位或伪造成功。
        const fresh: SiteRoundResult[] = [];
        for (let i = 0; i < sites.length; i += 1) {
          const site = sites[i];
          stepTask(site, i);
          try {
            fresh.push(await collectSiteSafe(site, plan.maxChats, { startAt: 0, maxAttempts: plan.maxAttempts }));
          } finally {
            // 轮采纪律同 runRound：修完一站立刻释放该站窗口
            releaseHiddenWindow(site);
          }
          const partial = mergeRepairRound(results, fresh, sites);
          state = writeAutoState(deps.root(), {
            ...state,
            lastRound: { at: Date.now(), trigger: 'manual', results: partial },
          });
          const justDone = fresh[fresh.length - 1];
          deps.log('webchat-auto:repair-progress', {
            done: fresh.length, total: sites.length, site, status: justDone.status,
          });
          // 下一站成为当前站；全采完时用 done=total 收口，finally 再清空
          stepTask(sites[i + 1] ?? site, fresh.length);
        }
        const merged = mergeRepairRound(results, fresh, sites);
        const stillFailed = countAbnormal(merged);
        // fixed = 修复前异常、本轮不再异常的站数（真重采证明修好，不是从快照抹掉）
        const abnormalAfter = new Set(merged.filter((r) => isAbnormalSiteStatus(r.status)).map((r) => r.site));
        const fixed = [...abnormalBefore].filter((s) => !abnormalAfter.has(s)).length;
        // 未适配站：重采多少次都是同一个结构错误，必须单独计数——否则「修了还是 2 站失败」会被当成修复无效
        const unadapted = merged.filter((r) => r.reason?.includes('还没适配侧栏')).length;
        const summary: RoundSummary = { at: Date.now(), trigger: 'manual', results: merged };
        const record: RepairRecord = {
          at: summary.at, sites, fixed, stillFailed, unadapted, durationMs: Date.now() - startedAt,
        };
        state = writeAutoState(deps.root(), { ...state, lastRound: summary, lastRepair: record });
        appendLedger(deps.root(), summary);
        deps.log('webchat-auto:repair-issues', {
          sites: sites.join(','), fixed, stillFailed, unadapted, durationMs: record.durationMs,
          results: merged.map((r) => `${r.site}:${r.status}`).join(','),
        });
        out = { fixed, stillFailed, sites };
      } catch (e) {
        release();
        throw e;
      }
      return { ...out, state: snapshotAfterRelease(release, view) };
    },
    async openLogin(site: string): Promise<{ ok: boolean; error?: string }> {
      const entry = entryUrlFor(site, cfg);
      if (!entry) return { ok: false, error: `没有该站点的入口地址：${site}` };
      // 用户去登录了：把旧的隐藏窗销毁，下一轮重建，确保拿到登录后的新 cookie 而不是旧会话快照
      const stale = wins.get(site);
      if (stale && !stale.isDestroyed()) { stale.destroy(); wins.delete(site); }
      const existed = loginWins.get(site);
      if (existed && !existed.isDestroyed()) { existed.show(); existed.focus(); return { ok: true }; }
      const win = new BrowserWindow({
        width: 1180, height: 820, title: `登录 ${site}`,
        webPreferences: {
          partition: `persist:webchat-${site}`,
          backgroundThrottling: false,
          contextIsolation: true, nodeIntegration: false, sandbox: true,
        },
      });
      // 与采集窗同一处理：登录窗也要在 loadURL 前去掉 Electron 标记，否则登录页先弹环境异常
      applyCleanUserAgent(win.webContents);
      // 小米 MiMO：点「打开登录窗」时若账号 passToken 仍在，先静默续期，用户不必再手输密码
      await renewMimoSsoIfNeeded(site, win, deps.log);
      // 关窗 = 用户登录完了：立刻对该站真补采一次，由真实结果改写状态。
      // 2026-11-29 真事故：旧实现只写 relogins 时间戳、等下一轮（每小时），而 UI 的
      // 「已重新登录，等下一轮确认」又只对 need_relogin 生效 → error 站永远挂失败块。
      win.on('closed', () => {
        // 只有仍在册的登录窗关闭才触发补采：openLogin 加载失败会先摘除再销毁，
        // 那不是用户登录完成，不能启动 verifySiteAfterLogin
        const tracked = loginWins.delete(site);
        if (!tracked || stopped) return;
        void verifySiteAfterLogin(site);
      });
      loginWins.set(site, win);
      try {
        await win.loadURL(entry);
      } catch (e) {
        // 加载失败：窗口不能留在 loginWins 里（否则再次点「重新登录」会 show 一个空白窗并返回 ok），
        // 先摘除再销毁，closed 回调因 tracked=false 不会误触发补采
        loginWins.delete(site);
        if (!win.isDestroyed()) win.destroy();
        return { ok: false, error: `打开登录窗口失败：${String((e as Error)?.message ?? e)}` };
      }
      // 记下重新登录动作：计数端用它剔除「登录晚于该轮快照」的过期 need_relogin（不伪造采集成功）
      state = writeAutoState(deps.root(), { ...state, relogins: { ...state.relogins, [site]: Date.now() } });
      return { ok: true };
    },
    stop(): void {
      stopped = true;
      clearTimer();
      releaseAllHiddenWindows();
      for (const w of loginWins.values()) { if (!w.isDestroyed()) w.destroy(); }
      loginWins.clear();
    },
  };
}

/** 默认配置副本（主进程未初始化时给 UI 一个诚实的默认值） */
export const AUTO_FALLBACK_CONFIG: WebchatAutoConfig = { ...DEFAULT_AUTO_CONFIG };
