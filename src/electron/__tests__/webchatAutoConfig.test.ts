// 阶段 B（无头自动采集）纯逻辑层单测。
//
// 只测判据，不碰 Electron、不连站点：真正的风险不在「能不能起窗口」，
// 而在「这一轮到底该采哪几条 / 什么样算采过 / 登录失效怎么判 / 空正文会不会进库」。
// 这些判据一旦判错，失败方式是静默的（库里悄悄多出空记忆、或永远不再采），所以必须有测试钉住。
import { afterEach, describe, expect, test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  AUTO_DEFAULT_INTERVAL, AUTO_DIR_NAME, AUTO_MAX_INTERVAL, AUTO_MIN_INTERVAL, DEFAULT_AUTO_CONFIG,
  SITE_ENTRY_URL, appendLedger, autoConfigPath, autoLedgerPath, buildDriverScript, buildDetailExtractScript,
  clearAbnormalResults, judgeSite, isAllowedDetailUrl,
  countAbnormal, isAbnormalSiteStatus, mergeRepairResults, mergeRepairRound, normalizeAutoConfig, normalizeAutoState, parseAutoPatch,
  normalizeRepairRecord,
  sitesToRepair, normalizeCustomSite, entryUrlFor,
  parseDriverResult, pickNewChats, readAutoConfig, readAutoState, writeAutoConfig, writeAutoState, withTimeout,
  snapshotAfterRelease,
  type DriverChat,
} from '../webchatAutoConfig.ts';
import { WEBCHAT_SITES } from '../../shared/webchatSites.ts';

const temps: string[] = [];
function tempDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), `mam-auto-${tag}-`));
  temps.push(d);
  return d;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

// ── 配置 ────────────────────────────────────────────────────────────────────

describe('默认配置', () => {
  test('默认关闭 + 60 分钟 + 只选 deepseek（单站实测过才敢默认开）', () => {
    expect(DEFAULT_AUTO_CONFIG).toEqual({ enabled: false, intervalMinutes: 60, perRound: 3, sites: ['deepseek'], customSites: [] });
    expect(AUTO_DEFAULT_INTERVAL).toBe(60);
  });

  test('上下限是 15–1440 分钟（不是随便取的：低于 15 分钟等于自找风控）', () => {
    expect(AUTO_MIN_INTERVAL).toBe(15);
    expect(AUTO_MAX_INTERVAL).toBe(1440);
  });
});

describe('配置容错', () => {
  test('非对象输入 → 全默认', () => {
    for (const raw of [null, undefined, 0, 'x', [], true]) {
      expect(normalizeAutoConfig(raw)).toEqual(DEFAULT_AUTO_CONFIG);
    }
  });

  test('周期夹取到区间内，不做整体丢弃', () => {
    expect(normalizeAutoConfig({ intervalMinutes: 1 }).intervalMinutes).toBe(AUTO_MIN_INTERVAL);
    expect(normalizeAutoConfig({ intervalMinutes: 99999 }).intervalMinutes).toBe(AUTO_MAX_INTERVAL);
    expect(normalizeAutoConfig({ intervalMinutes: 30 }).intervalMinutes).toBe(30);
  });

  test('周期取整 + 非有限数回落默认', () => {
    expect(normalizeAutoConfig({ intervalMinutes: 29.6 }).intervalMinutes).toBe(30);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '30', null]) {
      expect(normalizeAutoConfig({ intervalMinutes: bad }).intervalMinutes).toBe(AUTO_DEFAULT_INTERVAL);
    }
  });

  test('enabled 必须是真布尔：字符串 "true" 不当 true（否则配置文件手改成 "false" 会变成已启用）', () => {
    expect(normalizeAutoConfig({ enabled: 'false' }).enabled).toBe(false);
    expect(normalizeAutoConfig({ enabled: 'true' }).enabled).toBe(false);
    expect(normalizeAutoConfig({ enabled: true }).enabled).toBe(true);
  });

  test('站点白名单过滤 + 去重；全非法时给空数组而不是回默认（用户明确不要任何站点要尊重）', () => {
    expect(normalizeAutoConfig({ sites: ['deepseek', 'nope', 'deepseek', 42] }).sites).toEqual(['deepseek']);
    expect(normalizeAutoConfig({ sites: ['nope'] }).sites).toEqual([]);
    expect(normalizeAutoConfig({ sites: 'deepseek' }).sites).toEqual(['deepseek']);
  });
});

describe('配置落盘', () => {
  test('没有文件 → 默认；写了再读得到同一份', () => {
    const d = tempDir('cfg');
    expect(readAutoConfig(d)).toEqual(DEFAULT_AUTO_CONFIG);
    const next = writeAutoConfig(d, { enabled: true, intervalMinutes: 30, perRound: 3, sites: ['deepseek', 'kimi'], customSites: [] });
    expect(next).toEqual({ enabled: true, intervalMinutes: 30, perRound: 3, sites: ['deepseek', 'kimi'], customSites: [] });
    expect(readAutoConfig(d)).toEqual(next);
    expect(autoConfigPath(d)).toContain(AUTO_DIR_NAME);
  });

  test('落盘时也会夹取（写入口是最后一道闸门，不能指望调用方先校验）', () => {
    const d = tempDir('clamp');
    expect(writeAutoConfig(d, { enabled: true, intervalMinutes: 3, perRound: 3, sites: ['deepseek'], customSites: [] }).intervalMinutes).toBe(AUTO_MIN_INTERVAL);
  });

  test('坏 JSON → 回落默认，绝不抛（启动主路径要用）', () => {
    const d = tempDir('broken');
    writeAutoConfig(d, DEFAULT_AUTO_CONFIG);
    writeFileSync(autoConfigPath(d), '{ this is not json', 'utf8');
    expect(readAutoConfig(d)).toEqual(DEFAULT_AUTO_CONFIG);
  });
});

describe('配置补丁校验', () => {
  test('非对象 / 空对象一律拒绝（空补丁要报错，不能静默成功）', () => {
    for (const raw of [null, 'x', 0, [], {}]) {
      expect(parseAutoPatch(raw).ok).toBe(false);
    }
  });

  test('类型不对要给出可读原因，不静默忽略', () => {
    const r1 = parseAutoPatch({ enabled: 'yes' });
    expect(r1.ok).toBe(false);
    const r2 = parseAutoPatch({ intervalMinutes: '30' });
    expect(r2.ok).toBe(false);
    const r3 = parseAutoPatch({ sites: 'deepseek' });
    expect(r3.ok).toBe(false);
  });

  test('周期越界 → 报错而不是夹取（用户手填的值不能悄悄变形）', () => {
    expect(parseAutoPatch({ intervalMinutes: 5 }).ok).toBe(false);
    expect(parseAutoPatch({ intervalMinutes: 5000 }).ok).toBe(false);
    expect(parseAutoPatch({ intervalMinutes: 45 }).ok).toBe(true);
  });

  test('未收录站点 → 整个补丁拒绝并点名是哪个', () => {
    const r = parseAutoPatch({ sites: ['deepseek', 'nope'] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('nope');
  });

  test('合法补丁只带传进来的字段（不把整份配置回写，避免并发覆盖）', () => {
    const r = parseAutoPatch({ enabled: true });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.patch).toEqual({ enabled: true });
  });

  test('站点去重', () => {
    const r = parseAutoPatch({ sites: ['kimi', 'kimi', 'deepseek'] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.patch.sites).toEqual(['kimi', 'deepseek']);
  });
});

// ── 站点入口页与插件真源一致性 ──────────────────────────────────────────────

describe('站点入口页', () => {
  /** 从插件 core.js 里抠 key → hosts[0]：插件是站点知识的真源，主进程这份只能跟它对齐 */
  function coreSites(): Map<string, string> {
    const text = readFileSync(
      join(process.cwd(), 'browser-extension', 'webchat-exporter', 'shared', 'core.js'), 'utf8',
    );
    const out = new Map<string, string>();
    const re = /key:\s*'([a-z0-9_-]+)',\s*label:\s*'[^']*',\s*hosts:\s*\[\s*'([^']+)'/g;
    for (const m of text.matchAll(re)) out.set(m[1], m[2]);
    // 抠不到就等于测试自己失效：宁可红，也不要「零条断言全绿」
    expect(out.size).toBeGreaterThanOrEqual(WEBCHAT_SITES.length);
    return out;
  }

  test('每个站点都有入口页（漏填就是「选中了却打不开」，必须红）', () => {
    for (const s of WEBCHAT_SITES) {
      expect(SITE_ENTRY_URL[s.key], `站点 ${s.key} 缺入口页`).toBeTruthy();
    }
  });

  test('入口页域名与插件 core.js 的 hosts[0] 一致（两边漂了立刻红）', () => {
    for (const [key, host] of coreSites()) {
      const url = SITE_ENTRY_URL[key];
      expect(url, `站点 ${key} 缺入口页`).toBeTruthy();
      expect(new URL(url).host, `站点 ${key} 的入口页域名与插件不一致`).toBe(host);
      expect(new URL(url).protocol).toBe('https:');
    }
  });

  test('导航竞态重试覆盖文心新文案 Render frame was disposed（2026-11-29 17:04 实采暴露）', () => {
    // isNavRace 在 collect.ts 里、依赖真 BrowserWindow 不好单测；用源码断言钉住判据本身。
    // 变异：把 disposed 从正则删掉，这条必须红。
    const src = readFileSync(join(process.cwd(), 'src/electron/webchatAutoCollect.ts'), 'utf8');
    const isNavRaceLine = src.split('\n').find((l) => l.includes('const isNavRace'));
    expect(isNavRaceLine).toBeTruthy();
    expect(isNavRaceLine).toContain('disposed');
    expect(isNavRaceLine).toContain('WebFrame was removed');
  });

  test('Kimi 入口是中国版 kimi.com：国内手机号/微信登录，国际版 kimi.ai 账号不通用（2026-11-29 用户截图实证）', () => {
    expect(new URL(SITE_ENTRY_URL.kimi).host).toBe('www.kimi.com');
    expect(coreSites().get('kimi')).toBe('www.kimi.com');
  });

  test('入口页不带路径与查询串（第一站就是站点首页，深链交给站点自己跳）', () => {
    // 2026-12-30：小米 Studio 迁到 mimo.mi.com/studio，根路径是 MiMo 官网、不跳 Studio，
    // 故 mimo 是唯一带固定子路径的例外；其余站点仍旧不带路径/查询串。
    for (const [key, url] of Object.entries(SITE_ENTRY_URL)) {
      const u = new URL(url);
      expect(u.pathname, `${key} 入口页不该带路径`).toBe(key === 'mimo' ? '/studio/' : '/');
      expect(u.search, `${key} 入口页不该带查询串`).toBe('');
    }
  });

  test('没有多余站点（入口页表里不该出现词表外的 key）', () => {
    const known = new Set(WEBCHAT_SITES.map((s) => s.key));
    for (const key of Object.keys(SITE_ENTRY_URL)) expect(known.has(key)).toBe(true);
  });
});

// ── 采集账状态 ──────────────────────────────────────────────────────────────

describe('采集账状态', () => {
  test('非对象输入 → 空账', () => {
    for (const raw of [null, undefined, 0, 'x', []]) {
      expect(normalizeAutoState(raw)).toEqual({ doneKeys: {}, cursors: {}, lastRound: null, relogins: {}, lastRepair: null });
    }
  });

  test('relogins 只收「字符串键 → 正有限数字」，脏数据整条丢弃（登录回写快照）', () => {
    const s = normalizeAutoState({
      relogins: { deepseek: 1700000000000, bad: 'yesterday', '': 1, zero: 0, nan: Number.NaN },
    });
    expect(s.relogins).toEqual({ deepseek: 1700000000000 });
  });

  test('doneKeys 只收「字符串键 → 有限数字值」，脏数据整条丢弃', () => {
    const s = normalizeAutoState({
      doneKeys: { 'deepseek:abc': 1, bad: 'yesterday', '': 3, nan: Number.NaN },
    });
    expect(s.doneKeys).toEqual({ 'deepseek:abc': 1 });
  });

  test('lastRound 缺 results / 缺 at 就当没有（UI 靠它显示「上次」，结构不对会渲染崩）', () => {
    expect(normalizeAutoState({ lastRound: { at: 1 } }).lastRound).toBeNull();
    expect(normalizeAutoState({ lastRound: { results: [] } }).lastRound).toBeNull();
    const ok = normalizeAutoState({ lastRound: { at: 5, trigger: 'manual', results: [] } });
    expect(ok.lastRound).toEqual({ at: 5, trigger: 'manual', results: [] });
  });

  test('落盘往返；坏 JSON → 空账不抛', () => {
    const d = tempDir('st');
    expect(readAutoState(d)).toEqual({ doneKeys: {}, cursors: {}, lastRound: null, relogins: {}, lastRepair: null });
    const next = writeAutoState(d, { doneKeys: { 'deepseek:k1': 111 }, cursors: {}, lastRound: null, relogins: {}, lastRepair: null });
    expect(readAutoState(d)).toEqual(next);
    writeFileSync(join(d, AUTO_DIR_NAME, 'state.json'), 'nope', 'utf8');
    expect(readAutoState(d)).toEqual({ doneKeys: {}, cursors: {}, lastRound: null, relogins: {}, lastRepair: null });
  });

  test('账本是追加，不是覆盖（要能回看一轮轮的结果）', () => {
    const d = tempDir('ledger');
    appendLedger(d, { at: 1, trigger: 'startup', results: [] });
    appendLedger(d, { at: 2, trigger: 'timer', results: [] });
    const lines = readFileSync(autoLedgerPath(d), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1]).at).toBe(2);
  });
});

// ── 一键清理异常 ────────────────────────────────────────────────────────────

describe('一键清理异常', () => {
  const roundAt = 1_700_000_000_000;
  const now = roundAt + 60_000;

  test('三类异常全部一次清掉：need_relogin / dom_changed / error 都不留在快照里', () => {
    const before = normalizeAutoState({
      lastRound: {
        at: roundAt, trigger: 'timer',
        results: [
          { site: 'deepseek', status: 'need_relogin', scanned: 0, exported: 0, reason: '未登录' },
          { site: 'yiyan', status: 'error', scanned: 0, exported: 0, reason: 'WebFrame removed' },
          { site: 'kimi', status: 'dom_changed', scanned: 3, exported: 0, reason: '点了没跳转' },
        ],
      },
    });
    const r = clearAbnormalResults(before, now);
    expect(r.cleared).toBe(3);
    expect(r.sites).toEqual(['deepseek', 'yiyan', 'kimi']);
    expect(r.state.lastRound?.results).toEqual([]);
    // need_relogin 走既有「已重新登录」口径，时间戳晚于该轮快照
    expect(r.state.relogins.deepseek).toBe(now);
  });

  test('正常结果一张不删：只清异常，不把「无新增 / 已导出」一起抹掉', () => {
    const before = normalizeAutoState({
      lastRound: {
        at: roundAt, trigger: 'manual',
        results: [
          { site: 'deepseek', status: 'exported', scanned: 4, exported: 2 },
          { site: 'kimi', status: 'no_new', scanned: 5, exported: 0 },
          { site: 'yiyan', status: 'skipped', scanned: 2, exported: 0 },
          { site: 'qianwen', status: 'error', scanned: 0, exported: 0, reason: '接收端未就绪' },
        ],
      },
    });
    const r = clearAbnormalResults(before, now);
    expect(r.cleared).toBe(1);
    expect(r.sites).toEqual(['qianwen']);
    expect(r.state.lastRound?.results.map((x) => x.site)).toEqual(['deepseek', 'kimi', 'yiyan']);
    expect(r.state.lastRound?.at).toBe(roundAt);
  });

  test('没有异常 → 原样返回，cleared=0（不制造假动作、不改 relogins）', () => {
    const before = normalizeAutoState({
      lastRound: { at: roundAt, trigger: 'timer', results: [{ site: 'deepseek', status: 'no_new', scanned: 3, exported: 0 }] },
      relogins: { kimi: roundAt - 10 },
    });
    const r = clearAbnormalResults(before, now);
    expect(r.cleared).toBe(0);
    expect(r.sites).toEqual([]);
    expect(r.state).toBe(before);
  });

  test('异常判据只认这三类，不能把正常状态误算成失败', () => {
    for (const s of ['need_relogin', 'dom_changed', 'error'] as const) expect(isAbnormalSiteStatus(s)).toBe(true);
    for (const s of ['exported', 'no_new', 'skipped'] as const) expect(isAbnormalSiteStatus(s)).toBe(false);
  });
});

// ── 一键修复（真重采，取代屏蔽式 clearAbnormalResults）─────────────────────

describe('一键修复 · mergeRepairResults', () => {
  const results = [
    { site: 'deepseek', status: 'no_new' as const, scanned: 5, exported: 0 },
    { site: 'yiyan', status: 'error' as const, scanned: 0, exported: 0, reason: 'WebFrame removed' },
    { site: 'qianwen', status: 'dom_changed' as const, scanned: 12, exported: 0, reason: '点了没跳转' },
  ];

  test('真修好的站点被新结果替换，正常的站点一张不动', () => {
    const fresh = [
      { site: 'yiyan', status: 'exported' as const, scanned: 3, exported: 2 },
      { site: 'qianwen', status: 'no_new' as const, scanned: 12, exported: 0, reason: '都在账里' },
    ];
    const merged = mergeRepairResults(results, fresh);
    expect(merged[0]).toBe(results[0]); // no_new 站点引用都不变，绝不被重采结果波及
    expect(merged[1].status).toBe('exported');
    expect(merged[2].status).toBe('no_new');
    expect(countAbnormal(merged)).toBe(0);
  });

  test('真重采后仍失败的站点如实保留新原因，绝不伪造成功、不静默抹掉', () => {
    const fresh = [
      { site: 'yiyan', status: 'error' as const, scanned: 0, exported: 0, reason: '302 到 wenxin 后 frame 又销毁' },
      { site: 'qianwen', status: 'dom_changed' as const, scanned: 12, exported: 0, reason: '点 data-session-id 祖先仍没进会话' },
    ];
    const merged = mergeRepairResults(results, fresh);
    expect(countAbnormal(merged)).toBe(2);
    expect(merged[1].reason).toContain('wenxin');       // 新原因必须进来，旧原因不许留
    expect(merged[2].reason).toContain('data-session-id');
  });

  test('没跑到（fresh 里没有该异常站点）→ 旧异常原样留着，不凭空消除', () => {
    const merged = mergeRepairResults(results, [
      { site: 'yiyan', status: 'exported' as const, scanned: 2, exported: 1 },
    ]);
    expect(merged[1].status).toBe('exported');
    expect(merged[2]).toBe(results[2]); // qianwen 没重采 → 原样
    expect(countAbnormal(merged)).toBe(1);
  });

  test('mergeRepairRound：新勾选的站点（上次没结果）也进结果表，用本轮真值不造假', () => {
    const old = [
      { site: 'deepseek', status: 'no_new' as const, scanned: 5, exported: 0 },
      { site: 'yiyan', status: 'error' as const, scanned: 0, exported: 0, reason: 'frame 销毁' },
    ];
    const fresh = [
      { site: 'deepseek', status: 'exported' as const, scanned: 5, exported: 1 },
      { site: 'yiyan', status: 'exported' as const, scanned: 3, exported: 2 },
      { site: 'kimi', status: 'no_new' as const, scanned: 8, exported: 0 },
      { site: 'chatglm', status: 'no_new' as const, scanned: 4, exported: 0 },
    ];
    const selected = ['deepseek', 'yiyan', 'kimi', 'chatglm', 'mimo'];
    const merged = mergeRepairRound(old, fresh, selected);
    // 顺序跟选中列表：新勾选站进表，且用的是本轮真重采结果
    expect(merged.map((r) => r.site)).toEqual(['deepseek', 'yiyan', 'kimi', 'chatglm']);
    expect(merged[2].status).toBe('no_new');
    expect(merged[3].status).toBe('no_new');
    // mimo 选中但没跑到（fresh 也没有）→ 不造占位，不进表
    expect(merged.some((r) => r.site === 'mimo')).toBe(false);
    expect(countAbnormal(merged)).toBe(0);
  });

  test('mergeRepairRound：真重采仍失败的站点如实保留，不因范围扩大而抹掉', () => {
    const old = [{ site: 'yiyan', status: 'error' as const, scanned: 0, exported: 0, reason: '旧 frame 错' }];
    const fresh = [{ site: 'yiyan', status: 'error' as const, scanned: 0, exported: 0, reason: 'wenxin 新 frame 错' }];
    const merged = mergeRepairRound(old, fresh, ['yiyan', 'kimi']);
    expect(countAbnormal(merged)).toBe(1);
    expect(merged[0].reason).toContain('wenxin');
  });

  test('countAbnormal 只数三类异常，正常结果一个不算', () => {
    expect(countAbnormal(results)).toBe(2);
    expect(countAbnormal([])).toBe(0);
    expect(countAbnormal([{ site: 'x', status: 'exported', scanned: 1, exported: 1 }])).toBe(0);
  });
});

// ── 页内驱动脚本 ────────────────────────────────────────────────────────────

describe('页内驱动脚本 · 结构', () => {
  test('站点名与上限被真实写进脚本（不是模板里的占位没替换）', () => {
    const src = buildDriverScript({ siteKey: 'deepseek', maxChats: 2 });
    expect(src).toContain('"deepseek"');
    // 上限不再是「只点前 N 条」，而是「最多收 N 条新的 + 最多走几步」
    expect(src).toContain('const maxNew = 2;');
    expect(src).toContain('const maxAttempts = 2;');
    // 注入回退：core.js 没注入必须显式返回原因，而不是静默空结果
    expect(src).toContain('WebchatExporterCore');
    expect(src).toContain('core.js 未注入');
  });

  test('站点名走 JSON.stringify 注入：带引号也逃不出字符串（不拼裸字符串）', () => {
    const evil = "x'); process.exit(1); ('";
    const src = buildDriverScript({ siteKey: evil, maxChats: 1 });
    expect(src).toContain(`"x'); process.exit(1); ('"`);
    // 整段仍是「先 const siteKey = ..., 再跑逻辑」的结构，没有被提前闭合
    expect(src).toContain('const siteKey = "x\'); process.exit(1); (\'";');
  });

  test('等待预算可注入且被夹到最小 300ms', () => {
    expect(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, chatWaitMs: 800 })).toContain('Date.now() + 800');
    expect(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, chatWaitMs: 1 })).toContain('Date.now() + 300');
  });
});

// ── 驱动脚本真跑（假 DOM + 假 core.js） ─────────────────────────────────────
//
// 为什么必须真跑：这段脚本是字符串，TypeScript 一眼都看不到它。
// 只做 `toContain` 断言等于没测——上一轮真正的问题（把「跳了但没正文」误判成「没跳转」）
// 恰恰在逻辑里，不在文案里。所以这里用假 document / 假 core 把三种切换结果各跑一遍。
describe('页内驱动脚本 · 三态真跑', () => {
  /** 造一个最小页面：listSidebarItems 给出 n 条、click 按场景改状态 */
  function makePage(
    scenario: 'content' | 'no-nav' | 'nav-no-content' | 'headless' | 'headless-late' | 'missing-user' = 'content',
    n = 3,
  ): {
    doc: unknown; loc: { href: string; pathname: string }; msgs: () => number; clicks: () => number;
    topReached: () => boolean; topHits: () => number;
  } {
    const state = {
      msgs: [] as Array<{ role: string; text: string }>,
      href: 'https://chat.deepseek.com/',
      clicks: 0,
      topReached: false,
      topHits: 0,
    };
    const loc = { get href(): string { return state.href; }, get pathname(): string { return new URL(state.href).pathname; } };
    // 场景 headless：点击后首条是助手（模拟虚拟列表停在底部、第一条用户没渲染）；滚到顶后补出用户首条
    // querySelector 必须按选择器匹配语义返回：只有消息类选择器命中滚动锚点，
    // 其余（如登录页探测的 input[type="password"]）返回 null——无差别返回真值会把登录页探测误判成命中。
    const scrollEl = {
      scrollHeight: 1000,
      clientHeight: 300,
      set scrollTop(v: number) { if (v === 0) { state.topReached = true; state.topHits += 1; } },
      get scrollTop(): number { return state.topReached ? 0 : 100; },
    };
    const doc = {
      querySelector: (sel: string) => (String(sel).includes('message') ? scrollEl : null),
      querySelectorAll: (): unknown[] => [scrollEl],
    };
    const core = {
      listSidebarItems: () => Array.from({ length: n }, (_v, i) => ({
        label: `会话${i + 1}`,
        el: {
          click(): void {
            state.clicks += 1;
            if (scenario === 'content') {
              state.href = `https://chat.deepseek.com/a/chat/s/0000000${state.clicks}`;
              state.msgs = [{ role: 'user', text: `第${state.clicks}条` }, { role: 'assistant', text: '答' }];
            } else if (scenario === 'headless') {
              state.href = `https://chat.deepseek.com/a/chat/s/0000000${state.clicks}`;
              // 底部视角：虚拟列表只渲染后半段，首条是助手（顶上的用户提问还没进来）
              state.msgs = [{ role: 'assistant', text: '答' }, { role: 'user', text: `第${state.clicks}条第2问` }];
            } else if (scenario === 'headless-late' || scenario === 'missing-user') {
              state.href = `https://chat.deepseek.com/a/chat/s/0000000${state.clicks}`;
              // 更坏的底部视角：当前只挂着助手，用户提问一条都没渲染
              state.msgs = [{ role: 'assistant', text: '答' }];
            } else if (scenario === 'nav-no-content') {
              state.href = `https://chat.deepseek.com/a/chat/s/0000000${state.clicks}`;
            }
          },
        },
      })),
      describeSidebar: () => ({ semantic: 11, groupRows: 11, groups: [], anchors: [{ href: '/a/chat/s/1', text: '会话1' }], messageAreaRows: 0 }),
      // headless：滚到顶后把首条用户补回来；headless-late：第一次滚顶还没挂上，轮询第二次才补出
      extractMessages: () => {
        const withHead = [{ role: 'user', text: `第${state.clicks}条第1问` }, { role: 'user', text: `第${state.clicks}条第2问` }, { role: 'assistant', text: '答' }];
        if (scenario === 'missing-user') return [{ role: 'assistant', text: '答' }];
        if (scenario === 'headless' && state.topReached && state.clicks > 0) return withHead;
        if (scenario === 'headless-late' && state.topHits >= 2 && state.clicks > 0) return withHead;
        return state.msgs;
      },
      signature: (ms: Array<{ role: string; text: string }>) => ms.map((m) => `${m.role}:${m.text}`).join('\n'),
      contentKey: (site: string, sig: string) => `key:${site}:${sig}`,
      formatMarkdown: () => '## 用户\n第1条',
      findScrollAncestor: () => doc.querySelectorAll()[0],
      SITES: [{ key: 'deepseek', label: 'DeepSeek' }],
    };
    // core.js 只经由 globalThis 取（脚本里就是 globalThis.WebchatExporterCore）；
    // document / location 在 jsdom 里是只读 getter，不能覆盖，所以走参数注入（参数会遮蔽同名全局）
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = core;
    return {
      doc, loc, msgs: () => state.msgs.length, clicks: () => state.clicks,
      topReached: () => state.topReached, topHits: () => state.topHits,
    };
  }

  /** 真跑脚本：document / location 作为形参注入，脚本内部同名引用被遮蔽 */
  function runner(page: { doc: unknown; loc: unknown }) {
    return async (src: string): Promise<Record<string, unknown>> => {
      // eslint-disable-next-line no-new-func
      const fn = new Function('document', 'location', `return ${src}`) as (
        d: unknown, l: unknown,
      ) => Promise<Record<string, unknown>>;
      return await fn(page.doc, page.loc);
    };
  }

  afterEach(() => {
    delete (globalThis as unknown as { WebchatExporterCore?: unknown }).WebchatExporterCore;
  });

  // 2026-12-01 补齐历史游标漂移：虚拟列表每批重载后条数/顺序会变，数字下标会指错条目。
  // 稳定键 cursorKey 从上批回传，下一批按 href 在 items 里重新定位起点。
  test('startKey 命中 → 从该条的下一条继续扫，不重复点已走过的', async () => {
    const clicked: string[] = [];
    const loc = { href: 'https://chat.deepseek.com/', pathname: '/' };
    const doc = { querySelector: (): null => null, querySelectorAll: (): unknown[] => [], body: { innerText: '' } };
    const mk = (label: string, id: string): Record<string, unknown> => ({
      label,
      el: { click(): void { clicked.push(label); }, closest: () => ({ href: `https://chat.deepseek.com/a/chat/s/${id}` }) },
    });
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      // 第二批的 items 顺序变了（会话2 被挤到末尾），但稳定键仍能定位
      listSidebarItems: () => [mk('会话1', 'aaa'), mk('会话2', 'bbb'), mk('会话3', 'ccc')],
      describeSidebar: () => ({ semantic: 3, groupRows: 3, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [], signature: () => '', formatMarkdown: () => '', contentKey: () => '', SITES: [],
    };
    const r = await runner({ doc, loc })(buildDriverScript({
      siteKey: 'deepseek', maxChats: 3, chatWaitMs: 300, startKey: 'https://chat.deepseek.com/a/chat/s/aaa',
    }));
    // 从会话1 的下一条开始 → 点会话2、会话3，不点会话1
    expect(clicked).toEqual(['会话2', '会话3']);
    expect(r.cursorKey).toBe('');
  });

  test('startKey 认不出（列表重排条目滚出）→ 回退顶部从 0 重扫，不死锁在末尾', async () => {
    const clicked: string[] = [];
    const loc = { href: 'https://chat.deepseek.com/', pathname: '/' };
    const doc = { querySelector: (): null => null, querySelectorAll: (): unknown[] => [], body: { innerText: '' } };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      listSidebarItems: () => ['会话A', '会话B'].map((label) => ({
        label, el: { click(): void { clicked.push(label); }, closest: () => ({ href: `https://chat.deepseek.com/a/chat/s/${label}` }) },
      })),
      describeSidebar: () => ({ semantic: 2, groupRows: 2, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [], signature: () => '', formatMarkdown: () => '', contentKey: () => '', SITES: [],
    };
    const r = await runner({ doc, loc })(buildDriverScript({
      siteKey: 'deepseek', maxChats: 2, chatWaitMs: 300, startAt: 2, startKey: 'https://chat.deepseek.com/a/chat/s/已滚出的条目',
    }));
    expect(clicked).toEqual(['会话A', '会话B']);
    expect(r.cursorKey).toBe('');
  });

  test('未到底时回传 cursorKey = 下一条待处理项的稳定键（供下批定位）', async () => {
    const loc = { href: 'https://chat.deepseek.com/', pathname: '/' };
    const doc = { querySelector: (): null => null, querySelectorAll: (): unknown[] => [], body: { innerText: '' } };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      listSidebarItems: () => ['会话A', '会话B', '会话C'].map((label) => ({
        label, el: { click(): void { loc.href = `https://chat.deepseek.com/a/chat/s/${label}`; }, closest: () => ({ href: `https://chat.deepseek.com/a/chat/s/${label}` }) },
      })),
      describeSidebar: () => ({ semantic: 3, groupRows: 3, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [{ role: 'user', text: '问' }], signature: () => 'sig', formatMarkdown: () => 'md', contentKey: () => '', SITES: [],
    };
    const r = await runner({ doc, loc })(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, maxAttempts: 1, chatWaitMs: 300 }));
    expect(r.cursorKey).toBe('https://chat.deepseek.com/a/chat/s/会话B');
  });

  test('点开后内容真的变了 → 拿到会话，why 为空，key/正文都在', async () => {
    const page = makePage('content');
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 2, chatWaitMs: 1200 }));
    const chats = r.chats as Array<{ title: string; markdown: string; key: string }>;
    const steps = r.steps as Array<{ why: string; msgs: number }>;
    expect(chats).toHaveLength(2);
    expect(chats[0].title).toBe('会话1');
    expect(chats[0].markdown).toContain('## 用户');
    expect(chats[0].key).toContain('key:deepseek:');
    expect(steps.every((s) => s.why === '')).toBe(true);
  });

  test('点了但页面没切换 → why=click-no-nav（不是「没抽到」这种糊成一片的话）', async () => {
    const page = makePage('no-nav');
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 2, chatWaitMs: 600 }));
    expect((r.chats as unknown[]).length).toBe(0);
    const steps = r.steps as Array<{ why: string; urlBefore: string; urlAfter: string }>;
    expect(steps).toHaveLength(2);
    expect(steps[0].why).toBe('click-no-nav');
    expect(steps[0].urlAfter).toBe(steps[0].urlBefore);
  });

  test('地址跳了但正文读不到 → why=nav-no-content（与 click-no-nav 必须区分开）', async () => {
    const page = makePage('nav-no-content');
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, chatWaitMs: 600 }));
    expect((r.chats as unknown[]).length).toBe(0);
    const steps = r.steps as Array<{ why: string; urlBefore: string; urlAfter: string }>;
    expect(steps[0].why).toBe('nav-no-content');
    expect(steps[0].urlAfter).not.toBe(steps[0].urlBefore);
  });

  test('侧栏体检按对象回传（这一段曾经被当成字符串，导致 UI 永远显示「诊断：(空)」）', async () => {
    const page = makePage('no-nav');
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, chatWaitMs: 300 }));
    const diag = r.diag as { semantic: number; groupRows: number };
    expect(diag.semantic).toBe(11);
    expect(diag.groupRows).toBe(11);
  });

  test('一条都没抽到 → 带页面快照（url/title/visibility/HTML），供离线下查结构', async () => {
    const page = makePage('nav-no-content');
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, chatWaitMs: 300 }));
    const dbg = r.debug as { url: string; title: string; visibility: string; html: string } | null;
    expect(dbg).toBeTruthy();
    expect(dbg?.url).toContain('chat.deepseek.com');
    expect(typeof dbg?.visibility).toBe('string');
    expect(typeof dbg?.html).toBe('string');
  });

  test('正常抽到内容时不留快照（不能每轮往盘上写几百 KB）', async () => {
    const page = makePage('content');
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, chatWaitMs: 800 }));
    expect(r.debug).toBeNull();
  });

  test('登录页：一条都不点，needRelogin=true（2026-11-19 弹 5 个外链窗口的真因）', async () => {
    let clicks = 0;
    const loc = { href: 'https://chat.deepseek.com/', pathname: '/' };
    const doc = {
      querySelector: (): null => null,
      querySelectorAll: (): unknown[] => [],
      body: { innerText: '忘记密码 立即注册 验证码登录 用户协议 隐私政策' },
    };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      listSidebarItems: () => ['忘记密码', '立即注册', '用户协议', '浙ICP备2023025'].map((label) => ({
        label, el: { click(): void { clicks += 1; } },
      })),
      describeSidebar: () => ({ semantic: 0, groupRows: 18, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [],
      signature: () => '',
      formatMarkdown: () => '', contentKey: () => '', SITES: [],
    };
    const r = await runner({ doc, loc })(buildDriverScript({ siteKey: 'deepseek', maxChats: 10, chatWaitMs: 300 }));
    expect(r.needRelogin).toBe(true);
    expect((r.steps as unknown[]).length).toBe(0);
    expect((r.chats as unknown[]).length).toBe(0);
    expect(clicks).toBe(0);
  });

  test('小米未登录落地页「立即登录 / 未登录」判 needRelogin，不误报 dom_changed（2026-12-30）', async () => {
    let clicks = 0;
    const loc = { href: 'https://mimo.mi.com/studio/#/c', pathname: '/studio/' };
    const doc = {
      querySelector: (): null => null,
      querySelectorAll: (): unknown[] => [],
      body: { innerText: 'MiMo-V2.6-Pro New 立即登录 陪您聊天、创作或脑洞大开 未登录' },
    };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      listSidebarItems: () => ['立即登录', '未登录'].map((label) => ({
        label, el: { click(): void { clicks += 1; } },
      })),
      describeSidebar: () => ({ semantic: 1, groupRows: 19, groups: [], anchors: [], messageAreaRows: 3 }),
      extractMessages: () => [],
      signature: () => '',
      formatMarkdown: () => '', contentKey: () => '', SITES: [],
    };
    const r = await runner({ doc, loc })(buildDriverScript({ siteKey: 'mimo', maxChats: 10, chatWaitMs: 300 }));
    expect(r.needRelogin).toBe(true);
    expect(clicks).toBe(0);
  });

  test('登录页 URL（forgot_password）也算：即使文案没命中也不点', async () => {
    let clicks = 0;
    const loc = { href: 'https://chat.deepseek.com/forgot_password', pathname: '/forgot_password' };
    const doc = { querySelector: (): null => null, querySelectorAll: (): unknown[] => [], body: { innerText: '' } };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      listSidebarItems: () => [{ label: '返回登录', el: { click(): void { clicks += 1; } } }],
      describeSidebar: () => ({ semantic: 0, groupRows: 2, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [], signature: () => '', formatMarkdown: () => '', contentKey: () => '', SITES: [],
    };
    const r = await runner({ doc, loc })(buildDriverScript({ siteKey: 'deepseek', maxChats: 10, chatWaitMs: 300 }));
    expect(r.needRelogin).toBe(true);
    expect(clicks).toBe(0);
  });

  test('千问 div[data-session-id] 无 href：点内层文本必须落到可导航祖先，不再 click-no-nav', async () => {
    const clickedOn: string[] = [];
    const loc = { href: 'https://www.qianwen.com/chat/workbench', pathname: '/chat/workbench', host: 'www.qianwen.com' };
    const doc = {
      querySelector: (): null => null,
      querySelectorAll: (): unknown[] => [],
      body: { innerText: '千问' },
    };
    // 内层文本 div（listSidebarItems 命中的元素）：closest 对 a[href] 返回 null，
    // 对 data-session-id 行返回真正在 React 上绑了导航的祖先。
    const row = {
      click(): void { clickedOn.push('row'); loc.href = `https://www.qianwen.com/chat/s/sid123`; },
    };
    const leaf = {
      click(): void { clickedOn.push('leaf'); },
      closest: (sel: string) => (sel.includes('data-session-id') ? row : null),
    };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      listSidebarItems: () => [{ label: 'SolidWorks插件自动提取图号', el: leaf }],
      describeSidebar: () => ({ semantic: 0, groupRows: 1, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [],
      signature: () => '',
      formatMarkdown: () => '',
      contentKey: () => '',
      SITES: [],
    };
    await runner({ doc, loc })(buildDriverScript({ siteKey: 'qianwen', maxChats: 1, chatWaitMs: 400 }));
    // 关键：点击落在 row（可导航祖先），不是 leaf（内层文本 div）
    expect(clickedOn).toContain('row');
    expect(clickedOn).not.toContain('leaf');
    expect(loc.href).toContain('/chat/s/sid123');
  });

  test('千问 settle 数真会话行：通用路先返回菜单也不许提前点，等 data-session-id 行挂载', async () => {
    // 现场 2026-11-29 16:38：debug-qianwen.html 里 14 个 data-session-id 行都在，
    // 但 driver 扫到 26 条全是「云空间/定时任务/Qwen-快速 API」菜单 → click-no-nav。
    // 真因：settle 用 collectItems().length 判断，通用路菜单先返回就骗过等待。
    // 修后：只数 [data-session-id][data-session-switch-target="normal"]，菜单不算数。
    const clickedOn: string[] = [];
    const loc = { href: 'https://www.qianwen.com/chat/workbench', pathname: '/chat/workbench', host: 'www.qianwen.com' };
    let realRows = 0; // 会话行延迟挂载：前几次 querySelectorAll 返回 0
    const menuEl = {
      click(): void { clickedOn.push('menu'); },
      closest: (sel: string) => (sel.includes('data-session-id') ? null : null),
    };
    const rowEl = {
      click(): void { clickedOn.push('session-row'); loc.href = 'https://www.qianwen.com/chat/s/real-sid'; },
      closest: (sel: string) => (sel.includes('data-session-id') ? rowEl : null),
    };
    const doc = {
      querySelector: (): null => null,
      // 真会话行选择器：前 3 次 0 条，之后 1 条（模拟异步挂载）
      querySelectorAll: (sel: string): unknown[] => {
        if (sel.includes('data-session-id') && sel.includes('switch-target')) {
          realRows += 1;
          return realRows > 3 ? [{}] : [];
        }
        return [];
      },
      body: { innerText: '千问' },
    };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      // 会话行未挂载时 ⓪ 路落空 → 回落通用路返回菜单（旧判据 collectItems().length>0 立刻 break 点菜单）；
      // 会话行挂载后 ⓪ 路命中 → 返回真会话行。这才是现场真实行为。
      listSidebarItems: () => (realRows > 3
        ? [{ label: 'SolidWorks插件自动提取图号', el: rowEl }]
        : [{ label: '云空间千问创作', el: menuEl }]),
      describeSidebar: () => ({ semantic: 0, groupRows: 8, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [],
      signature: () => '',
      formatMarkdown: () => '',
      contentKey: () => '',
      // settle 判据现在从 core.js 的 SITES 现取站点声明的会话行选择器（不在主进程再抄一份），
      // 所以假 core 必须像真 core 一样带 SITES，否则等于测了一条现实里不存在的路径。
      SITES: [{
        key: 'qianwen', label: '千问', hosts: ['www.qianwen.com'], selectors: [],
        sidebarItemSelector: '[data-session-id][data-session-switch-target="normal"]', strictSidebar: true,
      }],
    };
    await runner({ doc, loc })(buildDriverScript({ siteKey: 'qianwen', maxChats: 1, chatWaitMs: 1000 }));
    expect(clickedOn).not.toContain('menu');
  });

  test('非登录页也过滤外链/页脚条目：只留真正的会话条目', async () => {
    const clicked: string[] = [];
    const loc = { href: 'https://chat.deepseek.com/', pathname: '/', host: 'chat.deepseek.com' };
    const doc = { querySelector: (): null => null, querySelectorAll: (): unknown[] => [], body: { innerText: '' } };
    const mk = (label: string, href: string, target = ''): Record<string, unknown> => ({
      label,
      el: {
        click(): void { clicked.push(label); },
        closest: () => ({ getAttribute: () => target, href }),
      },
    });
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      listSidebarItems: () => [
        mk('真实会话', 'https://chat.deepseek.com/a/chat/s/1'),
        mk('用户协议', 'https://cdn.deepseek.com/policies/zh-CN/deepseek-terms-of-use.html'),
        mk('浙ICP备2023025', 'https://beian.miit.gov.cn/'),
        mk('反馈表', 'https://xxx.feishu.cn/share/base/form/x', '_blank'),
      ],
      describeSidebar: () => ({ semantic: 4, groupRows: 4, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [], signature: () => '', formatMarkdown: () => '', contentKey: () => '', SITES: [],
    };
    const r = await runner({ doc, loc })(buildDriverScript({ siteKey: 'deepseek', maxChats: 10, chatWaitMs: 300 }));
    expect(r.needRelogin).toBe(false);
    expect(r.items).toEqual(['真实会话']);
    expect(clicked).toEqual(['真实会话']);
  });

  test('core.js 没注入 → 明确报原因，不返回空结果装正常', async () => {
    const page = { doc: {}, loc: {} };
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 1 }));
    expect(r.diagText).toContain('core.js 未注入');
    expect((r.items as unknown[]).length).toBe(0);
  });

  // ── 2026-11-19 采集停滞事故的回归锁 ──────────────────────────────────────
  // 事故：每轮固定从侧栏第 1 条点满 N 条，最新几条采过之后永远 no_new，其余 190+ 条从未被点。
  // 修法：页面内拿 skipKeys 判「已采」，命中就往下继续找，直到收满 maxChats 条新的或用完 maxAttempts。

  /** 侧栏 4 条里前 2 条已采过：key 由 contentKey(sig) 决定，这里按同一算法反推出来 */
  const keyOf = (n: number) => `key:deepseek:user:第${n}条\nassistant:答`;

  test('顶部 2 条已采过 → 跳过它们往下采到第 3、4 条（不再卡死在前 N 条）', async () => {
    const page = makePage('content', 4);
    const r = await runner(page)(buildDriverScript({
      // maxAttempts 必须大于 maxChats：否则点满 2 次（都在账里）就停，等于旧的停死行为
      siteKey: 'deepseek', maxChats: 2, maxAttempts: 4, chatWaitMs: 600, skipKeys: [keyOf(1), keyOf(2)],
    }));
    const chats = r.chats as Array<{ title: string; key: string }>;
    expect(chats.map((c) => c.title)).toEqual(['会话3', '会话4']);
    expect(chats.map((c) => c.key)).toEqual([keyOf(3), keyOf(4)]);
    expect(r.skipped).toBe(2);
    expect(r.attempts).toBe(4);
  });

  test('走完侧栏 → reachedEnd=true，nextStart=条目总数（补齐历史据此收尾）', async () => {
    const page = makePage('content', 4);
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 10, maxAttempts: 10, chatWaitMs: 600 }));
    expect((r.chats as unknown[]).length).toBe(4);
    expect(r.reachedEnd).toBe(true);
    expect(r.nextStart).toBe(4);
  });

  test('步数用完就停，并回报 nextStart（下批从这条接着走，不从头重扫）', async () => {
    const page = makePage('content', 6);
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 10, maxAttempts: 2, chatWaitMs: 600 }));
    expect((r.chats as unknown[]).length).toBe(2);
    expect(r.reachedEnd).toBe(false);
    expect(r.nextStart).toBe(2);
  });

  test('startAt 游标生效（补齐历史）：传 4 就从第 5 条扫，不再从顶部重扫（补不全根因）', async () => {
    const page = makePage('content', 6);
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 2, maxAttempts: 10, startAt: 4, chatWaitMs: 600 }));
    expect((r.chats as Array<{ title: string }>).map((c) => c.title)).toEqual(['会话5', '会话6']);
    expect(r.attempts).toBe(2);
    expect(r.reachedEnd).toBe(true);
    expect(r.nextStart).toBe(6);
  });

  test('驱动产出的每条会话都带稳定 ID，且按 <ID>.md 跳过键去重', async () => {
    const page = makePage('content', 3);
    const r = await runner(page)(buildDriverScript({
      siteKey: 'deepseek', maxChats: 5, maxAttempts: 5, chatWaitMs: 600, skipKeys: ['00000002.md'],
    }));
    const chats = r.chats as Array<{ id: string; title: string }>;
    expect(chats.map((c) => c.id)).toEqual(['00000001', '00000003']);
    expect(chats.map((c) => c.title)).toEqual(['会话1', '会话3']);
    expect(r.skipped).toBe(1);
  });

  test('首条不是用户（虚拟列表停在底部）→ 滚到顶补抽，首条用户找回来', async () => {
    const page = makePage('headless', 1);
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, chatWaitMs: 600 }));
    const chats = r.chats as Array<{ messages: Array<{ role: string; text: string }> }>;
    // 滚到顶后首条是用户，且补出来的「第1问」在最前，后面接着原本的「第2问」
    expect(chats[0].messages[0]).toEqual({ role: 'user', text: '第1条第1问' });
    expect(chats[0].messages[1]).toEqual({ role: 'user', text: '第1条第2问' });
    expect(page.topReached()).toBe(true);
  });

  test('滚顶一次没挂上用户提问 → 轮询重试后补回来', async () => {
    const page = makePage('headless-late', 1);
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, chatWaitMs: 600 }));
    const chats = r.chats as Array<{ messages: Array<{ role: string; text: string }> }>;
    expect(chats).toHaveLength(1);
    expect(chats[0].messages[0]).toEqual({ role: 'user', text: '第1条第1问' });
    expect(page.topHits()).toBeGreaterThanOrEqual(2);
  });

  test('滚顶后仍没有用户提问 → 不产出会话，step 标 missing-user（绝不落坏文件）', async () => {
    const page = makePage('missing-user', 1);
    const r = await runner(page)(buildDriverScript({ siteKey: 'deepseek', maxChats: 1, chatWaitMs: 600 }));
    expect(r.chats).toEqual([]);
    const steps = r.steps as Array<{ why: string }>;
    expect(steps).toHaveLength(1);
    expect(steps[0].why).toBe('missing-user');
    expect(r.attempts).toBe(1);
    expect(r.skipped).toBe(0);
  });

  test('未适配站（strictSidebar 无选择器）先等页面稳定再扫：不在会话列表挂载前拍空快照', async () => {
    // 2026-11-29 现场：Kimi/智谱 登录后侧栏确实有会话，但采集在 ~150ms 就扫、debug 快照也是同一刻拍的，
    // 于是永远 0 条，还被误判成「页面没有会话」。这里锁住「先等够、后扫」这个次序。
    const samples: number[] = [];
    const doc = {
      querySelector: (): null => null,
      querySelectorAll: (): unknown[] => { samples.push(Date.now()); return []; },
      body: { innerText: '新建会话 我的 Kimi 插件 任务中心 灵感库' },
    };
    const loc = { href: 'https://www.kimi.com/', pathname: '/', host: 'www.kimi.com' };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      SITES: [{ key: 'kimi', label: 'Kimi', strictSidebar: true }],
      listSidebarItems: () => [],
      describeSidebar: () => ({ semantic: 0, groupRows: 0, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [], signature: () => '', formatMarkdown: () => '', contentKey: () => '',
      detectLoginWall: () => null,
    };
    const t0 = Date.now();
    await runner({ doc, loc })(buildDriverScript({
      siteKey: 'kimi', maxChats: 1, chatWaitMs: 300, unadaptedWaitMs: 600,
    }));
    // 600ms 预算下至少要真等一轮以上，不能加载完立刻扫
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400);
    expect(samples.length).toBeGreaterThan(0);
  });

  test('未适配等待默认夹到 6s、可显式关闭；有选择器的站仍走选择器等待', () => {
    const on = buildDriverScript({ siteKey: 'kimi', maxChats: 1 });
    expect(on).toContain('const UN_WAIT_MS = 6000;');
    expect(on).toContain('UN_WAIT_MS > 0');
    expect(on).toContain('unStable >= 3');
    const off = buildDriverScript({ siteKey: 'kimi', maxChats: 1, unadaptedWaitMs: 0 });
    expect(off).toContain('const UN_WAIT_MS = 0;');
  });

  test('智谱 window.open 只捕获不导航源码锁：只对 chatglm 生效，禁止同窗导航（会杀脚本 context）', () => {
    const on = buildDriverScript({ siteKey: 'chatglm', maxChats: 1 });
    expect(on).toContain("siteKey === 'chatglm'");
    expect(on).toContain('globalThis.open = function (url)');
    expect(on).toContain('DETAIL_URLS.push(String(url))');
    // 同窗导航是 2026-11-30 480s 超时的根因，绝不能回来
    expect(on).not.toContain('location.href = String(url)');
    expect(on).toContain('detailUrls: detailUrls');
    const off = buildDriverScript({ siteKey: 'deepseek', maxChats: 1 });
    expect(off).not.toContain('globalThis.open = function');
    expect(off).not.toContain('DETAIL_URLS.push');
  });

  test('智谱：会话行 window.open 只捕获 URL、不导航，本脚本存活并把详情 URL 回传主进程', async () => {
    const origOpen = globalThis.open;
    try {
      let navHref = 'https://chatglm.cn/';
      const loc = {
        get href(): string { return navHref; },
        set href(v: string) { navHref = v; },
        get pathname(): string { return new URL(navHref).pathname; },
        host: 'chatglm.cn',
      };
      const doc = {
        querySelector: (): null => null,
        querySelectorAll: (): unknown[] => [],
        body: { innerText: '' },
      };
      (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
        SITES: [{ key: 'chatglm', label: '智谱清言', sidebarItemSelector: 'div.sidebar-recent__row', strictSidebar: true }],
        listSidebarItems: () => [{
          label: '学习客厅英语单词',
          el: {
            click(): void {
              (globalThis as unknown as { open: (u: string) => unknown }).open(
                'https://original.chatglm.cn/main/gdetail/67453772?targetName=x'
              );
            },
          },
        }],
        describeSidebar: () => ({ semantic: 1, groupRows: 1, groups: [], anchors: [], messageAreaRows: 0 }),
        extractMessages: () => [{ role: 'user', text: '问' }, { role: 'assistant', text: '答' }],
        signature: () => 'sig', contentKey: () => 'k', formatMarkdown: () => '## 用户\n问',
        findScrollAncestor: () => null, detectLoginWall: () => null,
      };
      const r = await runner({ doc, loc })(buildDriverScript({ siteKey: 'chatglm', maxChats: 1, chatWaitMs: 600 }));
      // 关键：本窗不导航（导航会摧毁脚本 context → 480s 超时），URL 只被捕获回传
      expect(loc.href).toBe('https://chatglm.cn/');
      expect((r.detailUrls as string[])).toEqual(['https://original.chatglm.cn/main/gdetail/67453772?targetName=x']);
      expect((r.chats as unknown[]).length).toBe(0);
      expect((r.steps as Array<{ why: string }>)[0].why).toBe('');
    } finally {
      (globalThis as unknown as { open: unknown }).open = origOpen;
    }
  });

  test('选择器站：命中一下又被重渲染时不以「选择器命中」为就绪，只认真收集到条目', async () => {
    // 2026-11-29 千问实证：整轮 0.95s、选择器命中一下又消失，collectItems 拿到 0，快照却已有会话行。
    let calls = 0;
    const doc = {
      querySelector: (): null => null,
      // 选择器与收集结果同步「前 3 次空、之后 1 行」：模拟挂载完成前的不稳定期
      querySelectorAll: (sel: string): unknown[] => (String(sel).includes('data-session-id')
        ? (calls > 3 ? [{}] : [])
        : []),
      body: { innerText: '最近对话' },
    };
    const loc = { href: 'https://www.qianwen.com/', pathname: '/', host: 'www.qianwen.com' };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      SITES: [{ key: 'qianwen', label: '千问', sidebarItemSelector: '[data-session-id]', strictSidebar: true }],
      listSidebarItems: () => {
        calls += 1;
        return calls < 4 ? [] : [{ label: '会话A', el: { click(): void { /* 不需要真跳转 */ } } }];
      },
      describeSidebar: () => ({ semantic: 1, groupRows: 1, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [{ role: 'user', text: '问' }, { role: 'assistant', text: '答' }],
      signature: () => 'sig', contentKey: () => 'k', formatMarkdown: () => '## 用户\n问',
      findScrollAncestor: () => null, detectLoginWall: () => null,
    };
    const t0 = Date.now();
    const r = await runner({ doc, loc })(buildDriverScript({ siteKey: 'qianwen', maxChats: 1, chatWaitMs: 300 }));
    // 前 3 次采样都是空 → 必须继续等，不能拿到空集合就往下走
    expect(calls).toBeGreaterThanOrEqual(4);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400);
    expect((r.items as string[]).length).toBe(1);
  });

  test('选择器站就绪判据源码锁：选择器命中 + collectItems 双条件连续 3 次，且下限 4s', () => {
    const src = buildDriverScript({ siteKey: 'qianwen', maxChats: 1 });
    expect(src).toContain('n = document.querySelectorAll(SIDEBAR_SEL).length;');
    expect(src).toContain('got = collectItems().length;');
    expect(src).toContain('if (n > 0 && got > 0) { sbHits += 1; if (sbHits >= 3) break; }');
    expect(src).toContain('const SB_FLOOR = 4000;');
  });

  test('0 条时的快照先拍侧栏再拼整页，上限 90 万字符（防 Kimi「对话」被截断误判成未登录）', async () => {
    // 2026-11-29 真事故：整页 outerHTML 砍到 30 万字符后，Kimi 侧栏「对话」整块落在截断之外，
    // 快照只剩访客导航 → 结论被带偏成「没登录」。
    const doc = {
      querySelector: (sel: string) => (String(sel).includes('sidebar') ? { outerHTML: '<aside class="sidebar">对话</aside>' } : null),
      querySelectorAll: (): unknown[] => [],
      body: { innerText: '' },
      documentElement: { outerHTML: '<html><body>正文</body></html>' },
      title: 'Kimi',
      visibilityState: 'visible',
    };
    const loc = { href: 'https://www.kimi.com/', pathname: '/', host: 'www.kimi.com' };
    (globalThis as unknown as { WebchatExporterCore: unknown }).WebchatExporterCore = {
      SITES: [{ key: 'kimi', label: 'Kimi', strictSidebar: true }],
      listSidebarItems: () => [],
      describeSidebar: () => ({ semantic: 0, groupRows: 0, groups: [], anchors: [], messageAreaRows: 0 }),
      extractMessages: () => [], signature: () => '', formatMarkdown: () => '', contentKey: () => '',
      detectLoginWall: () => null, findScrollAncestor: () => null,
    };
    const r = await runner({ doc, loc })(buildDriverScript({ siteKey: 'kimi', maxChats: 1, chatWaitMs: 300, unadaptedWaitMs: 400 }));
    const debug = r.debug as { html: string } | null;
    expect(debug).not.toBeNull();
    expect(debug?.html.startsWith('<!-- sidebar:')).toBe(true);
    expect(debug?.html).toContain('<!-- full page:');
    expect(debug?.html).toContain('<aside class="sidebar">对话</aside>');
  });
});

// ── 页面回传结果解析 ────────────────────────────────────────────────────────

describe('页面结果解析', () => {
  // 故意放宽成 unknown：本组测的就是「页面回传的脏数据」（类型系统挡不住运行时脏值）
  const chat = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    title: '标题', url: 'https://chat.deepseek.com/a/1', path: '/a/1',
    messages: [{ role: 'user', text: '你好' }], key: 'deepseek:abc', sig: 'sig', markdown: '## 用户\n你好',
    ...over,
  });

  test('非对象 → null（不伪造空结果）', () => {
    for (const raw of [null, undefined, 0, 'x']) expect(parseDriverResult(raw)).toBeNull();
  });

  test('空正文的会话被丢掉：不许往库里塞空记忆', () => {
    const r = parseDriverResult({ items: ['a'], diag: '', chats: [chat({ markdown: '   ' })] });
    expect(r?.chats).toEqual([]);
  });

  test('只有助手没有用户的会话被丢掉（第二道闸，坏文件不许进落盘层）', () => {
    const r = parseDriverResult({
      items: ['a'], diag: '',
      chats: [chat({ messages: [{ role: 'assistant', text: '答' }], markdown: '## 助手\n答' })],
    });
    expect(r?.chats).toEqual([]);
  });

  test('没有消息的会话被丢掉（正文与消息必须同时成立）', () => {
    const r = parseDriverResult({ items: ['a'], diag: '', chats: [chat({ messages: [] })] });
    expect(r?.chats).toEqual([]);
  });

  test('缺 key 的会话被丢掉（没有指纹就判不了「采过没」）', () => {
    const r = parseDriverResult({ items: ['a'], diag: '', chats: [chat({ key: '' })] });
    expect(r?.chats).toEqual([]);
  });

  test('混入坏条目时，好的照留（单条失败不打断整轮）', () => {
    const r = parseDriverResult({
      items: ['a', 42, null], diag: { semantic: 3, groupRows: 4 }, chats: [chat({ markdown: '' }), chat({ key: 'k2' })],
    });
    expect(r?.items).toEqual(['a']);
    expect(r?.diag).toMatchObject({ semantic: 3, groupRows: 4 });
    expect(r?.chats.map((c) => c.key)).toEqual(['k2']);
  });

  test('侧栏体检是对象就按对象收（当年按字符串收，真结构被丢成「(空)」）', () => {
    const r = parseDriverResult({
      items: ['a'],
      diag: { semantic: 11, groupRows: 11, groups: [{ cls: 'c08e6e93', count: 11, sample: '会话' }], anchors: [{ href: '/a/chat/s/1', text: '会话1' }], messageAreaRows: 0 },
    });
    expect(r?.diag).toEqual({
      semantic: 11, groupRows: 11, messageAreaRows: 0,
      groups: [{ cls: 'c08e6e93', count: 11, sample: '会话' }],
      anchors: [{ href: '/a/chat/s/1', text: '会话1' }],
    });
  });

  test('diagText 单独收自由文本（core.js 没注入这类）', () => {
    const r = parseDriverResult({ items: [], diag: null, diagText: 'core.js 未注入' });
    expect(r?.diag).toBeNull();
    expect(r?.diagText).toBe('core.js 未注入');
  });

  test('快照只收有 HTML 的；正文超长按上限截断', () => {
    // 上限 2026-11-29 从 30 万提到 90 万：30 万会把 Kimi 侧栏「对话」截掉，快照误判成「没登录」
    const big = 'x'.repeat(1_000_000);
    const r = parseDriverResult({ items: [], debug: { url: 'u', title: 't', visibility: 'visible', html: big } });
    expect(r?.debug?.html.length).toBe(900_000);
    expect(parseDriverResult({ items: [], debug: { url: 'u', html: '' } })?.debug).toBeNull();
  });

  test('steps 逐条收：脏数据逐条丢弃，不整块炸掉', () => {
    const r = parseDriverResult({
      items: ['a'],
      steps: [{ title: '会话1', urlBefore: 'u1', urlAfter: 'u2', msgs: 0, containers: 7, why: 'nav-no-content' }, null, 'x'],
    });
    expect(r?.steps).toHaveLength(1);
    expect(r?.steps[0]).toMatchObject({ why: 'nav-no-content', containers: 7 });
  });

  test('缺 url/path/sig 不致命（各站点路由形态不同），缺正文才致命', () => {
    const r = parseDriverResult({ items: ['a'], chats: [chat({ url: undefined, path: undefined, sig: undefined })] });
    expect(r?.chats[0]).toMatchObject({ url: '', path: '', sig: '' });
  });

  test('消息里非字符串字段被过滤', () => {
    const r = parseDriverResult({
      items: [], chats: [chat({ messages: [{ role: 'user', text: 1 }, { role: 'user', text: 'ok' }] })],
    });
    expect(r?.chats[0].messages).toEqual([{ role: 'user', text: 'ok' }]);
  });
});

// ── 去重与判定 ──────────────────────────────────────────────────────────────

describe('本轮该采哪几条', () => {
  const mk = (key: string): DriverChat => ({
    title: key, id: '', url: '', path: '', messages: [{ role: 'user', text: 'x' }], key, sig: '', markdown: '## 用户\nx',
  });

  test('已采过的剔掉（重跑不重复入库）', () => {
    const out = pickNewChats([mk('a'), mk('b')], { a: 1 });
    expect(out.map((c) => c.key)).toEqual(['b']);
  });

  test('本轮内重复只留第一条（同一会话在侧栏出现两次）', () => {
    const out = pickNewChats([mk('a'), mk('a'), mk('b')], {});
    expect(out.map((c) => c.key)).toEqual(['a', 'b']);
  });

  test('账里记 0 也算采过（不要用真值判断，时间戳可能是 0）', () => {
    const out = pickNewChats([mk('a')], { a: 0 });
    expect(out).toEqual([]);
  });
});

describe('单站结果判定', () => {
  const parsed = (
    items: string[],
    chats: DriverChat[] = [],
    steps: Array<{ why: string; containers?: number }> = [],
    diag: { semantic?: number; groupRows?: number } | null = null,
    needRelogin = false,
    sidebarMode: 'selector' | 'unadapted' | 'generic' = 'generic',
  ): ReturnType<typeof parseDriverResult> => ({
    items,
    chats,
    steps: steps.map((s, i) => ({
      title: `会话${i + 1}`, urlBefore: 'u1', urlAfter: s.why === 'nav-no-content' ? 'u2' : 'u1',
      msgs: 0, containers: s.containers ?? 0, why: s.why,
    })),
    diag: diag ? { semantic: diag.semantic ?? 0, groupRows: diag.groupRows ?? 0, groups: [], anchors: [], messageAreaRows: 0 } : null,
    diagText: '',
    needRelogin,
    sidebarMode,
    nextStart: 0,
    cursorKey: '',
    attempts: 0,
    skipped: 0,
    reachedEnd: false,
    debug: null,
  });
  const one: DriverChat = {
    title: 't', id: '', url: '', path: '', messages: [{ role: 'user', text: 'x' }], key: 'k', sig: '', markdown: 'm',
  };

  test('有错误 → error，且原因原样带出（不吞异常）', () => {
    expect(judgeSite('deepseek', parsed(['a']), 1, 'net::ERR_CONNECTION_CLOSED')).toMatchObject({
      status: 'error', exported: 0, reason: 'net::ERR_CONNECTION_CLOSED',
    });
  });

  test('页面没回传 → error（不是 need_relogin：不能把解析失败说成登录失效）', () => {
    expect(judgeSite('deepseek', null, 0)).toMatchObject({ status: 'error', scanned: 0 });
  });

  test('侧栏一条都没识别到 → need_relogin，且带侧栏体检数字（不再只说「(空)」）', () => {
    const r = judgeSite('deepseek', parsed([], [], [], { semantic: 0, groupRows: 2 }), 0);
    expect(r.status).toBe('need_relogin');
    expect(r.reason).toContain('语义条目 0');
  });

  // 2026-11-29：0 条不是一种故障。只声明 strictSidebar 的站（智谱/Kimi）是「还没适配」，
  // 让用户去登录八次也修不好；必须报 dom_changed 且说清是选择器问题。
  test('只声明 strictSidebar、没有行选择器 → dom_changed「还没适配」，不报 need_relogin', () => {
    const r = judgeSite('chatglm', parsed([], [], [], { semantic: 12 }, false, 'unadapted'), 0);
    expect(r).toMatchObject({ status: 'dom_changed', scanned: 0 });
    expect(r.reason).toContain('还没适配侧栏');
  });

  test('行选择器已生效但 0 命中：侧栏有可点条目 → 结构可能变了（dom_changed）', () => {
    const r = judgeSite('qianwen', parsed([], [], [], { semantic: 9 }, false, 'selector'), 0);
    expect(r.status).toBe('dom_changed');
    expect(r.reason).toContain('结构可能又变了');
  });

  test('行选择器已生效、侧栏确实没有可点条目 → 没有会话（no_new），不是故障', () => {
    const r = judgeSite('qianwen', parsed([], [], [], { semantic: 0 }, false, 'selector'), 0);
    expect(r.status).toBe('no_new');
    expect(r.reason).toContain('当前没有历史会话');
  });

  test('点了没跳转 → dom_changed，说明里点明「地址都没变」', () => {
    const r = judgeSite('deepseek', parsed(['a', 'b'], [], [{ why: 'click-no-nav' }, { why: 'click-no-nav' }]), 0);
    expect(r).toMatchObject({ status: 'dom_changed', scanned: 2, exported: 0 });
    expect(r.reason).toContain('地址都没变');
  });

  test('跳了但没正文 → dom_changed，说明里点明「地址跳过去了但正文一条都没读到」+ 容器数', () => {
    const r = judgeSite('deepseek', parsed(['a'], [], [{ why: 'nav-no-content', containers: 7 }]), 0);
    expect(r.status).toBe('dom_changed');
    expect(r.reason).toContain('地址跳过去了但正文一条都没读到');
    expect(r.reason).toContain('7 个');
  });

  test('混合失败 → 分别计数（不把两种故障并成一句「失败了」）', () => {
    const r = judgeSite('deepseek', parsed(['a', 'b', 'c'], [], [
      { why: 'click-no-nav' }, { why: 'nav-no-content' }, { why: 'error:boom' },
    ]), 0);
    expect(r.reason).toContain('1 条点了没跳转');
    expect(r.reason).toContain('1 条跳过去没读到正文');
    expect(r.reason).toContain('1 条报错');
  });

  test('登录页即使扫到 12 条也判 need_relogin，不误报成 dom_changed 让人去改选择器', () => {
    const r = judgeSite('deepseek', parsed(['忘记密码', '用户协议'], [], [], null, true), 0);
    expect(r.status).toBe('need_relogin');
    expect(r.reason).toContain('本轮没有点击任何条目');
    expect(r.reason).toContain('重新登录');
  });

  test('一条都没点到 → 说明里讲清是「没点到」，不是「抽不到」', () => {
    const r = judgeSite('deepseek', parsed(['a'], [], []), 0);
    expect(r.reason).toContain('一条会话都没点到');
  });

  test('抽到内容但一条都没入库 → no_new；入库了 → exported', () => {
    expect(judgeSite('deepseek', parsed(['a'], [one]), 0)).toMatchObject({ status: 'no_new', scanned: 1, exported: 0 });
    expect(judgeSite('deepseek', parsed(['a'], [one]), 1)).toMatchObject({ status: 'exported', scanned: 1, exported: 1 });
  });

  test('成功时不带 reason（UI 那格写「无异常」，不许出现空字符串原因）', () => {
    expect(judgeSite('deepseek', parsed(['a'], [one]), 1).reason).toBeUndefined();
  });

  test('点开的全被去重命中 → no_new，不能报成 dom_changed（别让人去改没坏的选择器）', () => {
    // 侧栏最新几条采过之后每轮都会走到这里：抽到了正文、但 key 全在账里
    const p = { ...parsed(['a', 'b'])!, attempts: 2, skipped: 2, reachedEnd: true };
    const r = judgeSite('deepseek', p, 0);
    expect(r.status).toBe('no_new');
    expect(r.reason).toContain('已在账里');
    // 反面对照：真的没抽到正文（attempts 有、skipped=0）仍然必须是 dom_changed
    const bad = { ...parsed(['a', 'b'], [], [{ why: 'click-no-nav' }])!, attempts: 2, skipped: 0 };
    expect(judgeSite('deepseek', bad, 0).status).toBe('dom_changed');
  });

  test('没扫到底时 no_new 文案要说「还有几条没走到」，不能让人以为补完了（2026-11-30 补不全）', () => {
    const p = { ...parsed(['a', 'b', 'c', 'd'])!, attempts: 2, skipped: 2, reachedEnd: false, nextStart: 2 };
    const r = judgeSite('deepseek', p, 0);
    expect(r.status).toBe('no_new');
    expect(r.reason).toContain('还有 2 条没走到');
    expect(r.reason).toContain('接着往下');
  });

  // 2026-12-01 文心一言实证：末批 startAt=items.length=38 循环零次、attempts=0/skipped=0，
  // 旧逻辑落 dom_changed → 表格同时显示「跳过 120」和「页面结构变了」，用户反复修都修不好。
  test('空尾批（扫到底且本批零点击）→ no_new，不是 dom_changed', () => {
    const p = { ...parsed(Array.from({ length: 38 }, (_, i) => `会话${i}`))!, attempts: 0, skipped: 0, reachedEnd: true, nextStart: 38 };
    const r = judgeSite('yiyan', p, 0);
    expect(r.status).toBe('no_new');
    expect(r.reason).toContain('扫到底');
    // 反面对照：有点击但全失败且没扫到底，仍必须 dom_changed（别把真故障也放过去）
    const bad = { ...parsed(['a', 'b'], [], [{ why: 'click-no-nav' }, { why: 'click-no-nav' }])!, attempts: 2, skipped: 0, reachedEnd: false };
    expect(judgeSite('yiyan', bad, 0).status).toBe('dom_changed');
  });
});

// ── 一键修复范围（2026-11-29 用户：不是只修失败的吗，全跑太浪费时间）────────────────
describe('一键修复范围', () => {
  const r = (site: string, status: string) => ({ site, status, scanned: 0, exported: 0 }) as never;

  test('只修异常站 + 结果表里没有的站，正常的 no_new/exported 跳过', () => {
    const out = sitesToRepair(
      ['doubao', 'deepseek', 'yiyan', 'kimi'],
      [r('doubao', 'error'), r('deepseek', 'no_new'), r('yiyan', 'exported')],
    );
    // doubao 异常要修；kimi 从没结果要补；deepseek/yiyan 正常 → 不重跑
    expect(out).toEqual(['doubao', 'kimi']);
  });

  test('全部正常且都有结果 → 一个都不跑（空数组，不是全量）', () => {
    const out = sitesToRepair(['deepseek', 'yiyan'], [r('deepseek', 'no_new'), r('yiyan', 'no_new')]);
    expect(out).toEqual([]);
  });

  test('没勾选的异常站不会偷偷跑（范围只取 selected）', () => {
    const out = sitesToRepair(['deepseek'], [r('doubao', 'error'), r('deepseek', 'no_new')]);
    expect(out).toEqual([]);
  });
});

// ── 自定义站点（用户要能自己加站/删站）────────────────────────────────────────────
describe('自定义站点', () => {
  test('名称 + 入口地址即可入库，key 由域名派生且带 custom- 前缀', () => {
    const def = normalizeCustomSite({ label: ' 某AI ', entryUrl: 'https://chat.example.com/x' });
    expect(def).not.toBeNull();
    expect(def!.label).toBe('某AI');
    expect(def!.key).toBe('custom-chat-example-com');
    expect(def!.hosts[0]).toBe('chat.example.com');
  });

  test('缺名称 / 非 http(s) 入口一律拒，不落半条脏数据', () => {
    expect(normalizeCustomSite({ entryUrl: 'https://a.com' })).toBeNull();
    expect(normalizeCustomSite({ label: 'X', entryUrl: 'javascript:alert(1)' })).toBeNull();
    expect(normalizeCustomSite({ label: 'X', entryUrl: 'not-a-url' })).toBeNull();
  });

  test('不允许覆盖内置站 key（内置适配经过实测，优先级更高）', () => {
    expect(normalizeCustomSite({ key: 'kimi', label: '假Kimi', entryUrl: 'https://x.com' })).toBeNull();
  });

  test('新增站点同一次提交里勾选它，不会被「不支持的站点」拒掉', () => {
    const parsed = parseAutoPatch({
      customSites: [{ label: '某AI', entryUrl: 'https://chat.example.com/'.replace(/\/$/, '/') }],
      sites: ['deepseek', 'custom-chat-example-com'],
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.patch.customSites?.[0].key).toBe('custom-chat-example-com');
  });

  test('入口地址查表：内置走内置表，自定义走用户填的 entryUrl，查不到返回 null', () => {
    const cfg = normalizeAutoConfig({ sites: [], customSites: [{ label: '某AI', entryUrl: 'https://chat.example.com/' }] });
    const key = cfg.customSites[0].key;
    expect(entryUrlFor('deepseek', cfg)).toContain('deepseek');
    expect(entryUrlFor(key, cfg)).toBe('https://chat.example.com/');
    expect(entryUrlFor('nope', cfg)).toBeNull();
  });
});

// ── 超时护栏（2026-11-29：修复轮 19:39 卡在智谱，running 永久 true，界面一直「修复中 2/4」） ──
describe('超时护栏', () => {
  test('正常返回：原值透传，不额外包装', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 1000, '步骤')).resolves.toBe('ok');
  });

  test('永不 settle 的 Promise 在预算内被拒，原因写明是哪一步超时', async () => {
    await expect(withTimeout(new Promise<never>(() => {}), 30, '页面采集脚本'))
      .rejects.toThrow('页面采集脚本 超时');
  });

  test('原 Promise 抛错原样透传（不吞异常、不改写成超时）', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000, '步骤')).rejects.toThrow('boom');
  });
});

// ── 回执快照顺序（2026-11-29：一键修复真跑完了，按钮却一直灰、显示「正在修复异常」） ──
describe('回执快照必须在释放锁之后取', () => {
  test('snapshot 执行时 release 已经跑过（回执不会带着 running=true 回前端）', () => {
    let running = true;
    let progress: string | null = '采集中';
    const snap = snapshotAfterRelease(
      () => { running = false; progress = null; },
      () => ({ running, progress }),
    );
    expect(snap).toEqual({ running: false, progress: null });
  });

  test('release 抛错时不取快照（错误照常冒泡，不伪造一个「已完成」的状态）', () => {
    let called = false;
    expect(() => snapshotAfterRelease(() => { throw new Error('release-fail'); }, () => { called = true; return 1; }))
      .toThrow('release-fail');
    expect(called).toBe(false);
  });
});

describe('采集层回执取法（源码锁：防止退回 finally 里写 view()）', () => {
  test('repairIssues 用 snapshotAfterRelease 取快照，且没有旧的「先求值再 finally 释放」写法', () => {
    const src = readFileSync(join(process.cwd(), 'src/electron/webchatAutoCollect.ts'), 'utf8');
    expect(src).toContain('snapshotAfterRelease(release, view)');
    expect(src).not.toContain('return { fixed, stillFailed, sites, state: view() };');
  });
});

// ── 修复存档（2026-11-29：修复只重采异常站，1 秒就结束，没有存档等于没有痕迹） ──
describe('lastRepair 存档归一化', () => {
  test('老 state.json 没有 lastRepair → null（不能是 undefined，UI 要能直接判空）', () => {
    expect(normalizeAutoState({ lastRound: null }).lastRepair).toBeNull();
    expect(normalizeRepairRecord(undefined)).toBeNull();
  });

  test('结构完整才认：缺 at / 负数一律当没有，不拿半份数据编「修好 0」', () => {
    expect(normalizeRepairRecord({ sites: ['kimi'], fixed: 0, stillFailed: 2, unadapted: 2, durationMs: 900 })).toBeNull();
    expect(normalizeRepairRecord({ at: 1, sites: [], fixed: -1, stillFailed: 0, unadapted: 0, durationMs: 1 })).toBeNull();
  });

  test('正常记录原样保留，站点名过滤掉非字符串', () => {
    const r = normalizeRepairRecord({
      at: 100, sites: ['kimi', 3, '', 'chatglm'], fixed: 1, stillFailed: 1, unadapted: 1, durationMs: 1_100,
    });
    expect(r).toEqual({ at: 100, sites: ['kimi', 'chatglm'], fixed: 1, stillFailed: 1, unadapted: 1, durationMs: 1_100 });
  });
});

// ── 任务种类（2026-11-29：用户说「点一键修复后采集和同步全部执行」） ──
describe('busy 回执与活动任务口径', () => {
  test('上一轮在跑时 runNow 的回执带 busy=true，不能被当成「采了 0 条」', () => {
    const src = readFileSync(join(process.cwd(), 'src/electron/webchatAutoCollect.ts'), 'utf8');
    // 源码锁：busy 标记必须跟着旧快照一起回，且不能写进 state.json（那是持久结果）
    expect(src).toContain('busy: true');
    expect(src).toContain("beginTask(trigger === 'sweep' ? 'sweep' : 'round'");
  });

  test('修复被拒时回执带 busy 与原因，绝不静默返回 fixed:0', () => {
    const src = readFileSync(join(process.cwd(), 'src/electron/webchatAutoCollect.ts'), 'utf8');
    expect(src).toContain('本次没有执行修复');
    // 旧写法（静默返回）必须消失：它会让界面看起来「修了一下，但什么都没发生」
    expect(src).not.toContain('return { fixed: 0, stillFailed: countAbnormal(results), sites, state: view() };');
  });
});

// ── 智谱两阶段详情抽取（2026-11-30：同窗导航杀脚本 → 480s 超时） ──
describe('智谱详情页 URL 白名单与抽取脚本', () => {
  test('详情 URL 只放行 chatglm 官方域的 /main/gdetail/，其它域/协议/路径一律拒绝', () => {
    expect(isAllowedDetailUrl('chatglm', 'https://original.chatglm.cn/main/gdetail/67453772?cid=x')).toBe(true);
    expect(isAllowedDetailUrl('chatglm', 'https://chatglm.cn/main/gdetail/67453772?cid=x')).toBe(true);
    expect(isAllowedDetailUrl('chatglm', 'http://chatglm.cn/main/gdetail/x')).toBe(false);
    expect(isAllowedDetailUrl('chatglm', 'https://evil.com/main/gdetail/x')).toBe(false);
    expect(isAllowedDetailUrl('chatglm', 'https://chatglm.cn/main/home')).toBe(false);
    expect(isAllowedDetailUrl('kimi', 'https://original.chatglm.cn/main/gdetail/x')).toBe(false);
    expect(isAllowedDetailUrl('chatglm', 'not a url')).toBe(false);
  });

  test('详情抽取脚本带 core.js 抽取 + markdown + 快照兜底，且不自己导航', () => {
    const src = buildDetailExtractScript({ siteKey: 'chatglm', title: '学习客厅英语单词' });
    expect(src).toContain('C.extractMessages(document, "chatglm")');
    expect(src).toContain('C.formatMarkdown');
    expect(src).toContain('debug = { url: location.href');
    expect(src).not.toContain('location.href =');
    expect(src).toContain('"学习客厅英语单词"');
  });

  test('parseDriverResult 保留捕获到的详情 URL，且只收 http(s)', () => {
    const r = parseDriverResult({
      items: ['学习客厅英语单词'], chats: [], steps: [],
      detailUrls: ['https://original.chatglm.cn/main/gdetail/x', 'javascript:alert(1)', 42],
    });
    expect(r?.detailUrls).toEqual(['https://original.chatglm.cn/main/gdetail/x']);
  });
});
