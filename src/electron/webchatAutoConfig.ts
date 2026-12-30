// 阶段 B（无头自动采集）的纯逻辑层：配置、采集账、去重判据、页内驱动脚本。
//
// 为什么单独成文件：真正的难点不是「打开浏览器」，而是「某一轮到底该采哪几条 / 什么样算采过 /
// 登录失效怎么判」这些判据。它们必须能在单测里跑（不能依赖 Electron 或真实站点），
// 所以全部下沉到这里；`webchatAutoCollect.ts` 只做窗口与网络接线。
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WEBCHAT_SITES } from '../shared/webchatSites.ts';
import { conversationIdFromUrl, sanitizeConversationId } from './webchatIdReconcile.ts';

export const AUTO_DIR_NAME = 'webchat-auto-collect';
export const AUTO_CONFIG_FILE = 'config.json';
export const AUTO_STATE_FILE = 'state.json';
export const AUTO_LEDGER_FILE = 'ledger.jsonl';

/** 周期上下限：默认 60 分钟（保守防风控），最短 15 分钟 */
export const AUTO_MIN_INTERVAL = 15;
export const AUTO_MAX_INTERVAL = 1440;
export const AUTO_DEFAULT_INTERVAL = 60;
/** 单站单轮最多点开几个会话：定时轮保守（避免长时间占用），手动轮放宽 */
export const AUTO_MAX_CHATS_PER_ROUND = 3;
/** 手动「立即采一轮」的上限：用户就在屏幕前等，一次多走几条才有意义 */
export const AUTO_MAX_CHATS_MANUAL = 10;

/**
 * 单轮最多「尝试点开」几条（含已采过的）。
 *
 * 为什么必须有这个上限：2026-11-19 事故——驱动脚本每轮都从侧栏第 1 条开始点、点满 maxChats 就停，
 * 而侧栏最新几条早就采过 → 每轮 3 条全被去重命中 → 状态恒 no_new，其余 190+ 条永远轮不到。
 * 修法是「往下多走几步，跳过已采的继续找新的」，所以上限从「收几条」变成「试几条」。
 */
export const AUTO_MAX_ATTEMPTS_ROUND = 15;
/** 手动轮的尝试上限：要多收 10 条新的，就得允许多走几步（顶部通常压着已采的） */
export const AUTO_MAX_ATTEMPTS_MANUAL = 30;
/** 「补齐历史」每批收几条新的 / 每批试几条 */
export const AUTO_MAX_CHATS_SWEEP = 30;
export const AUTO_MAX_ATTEMPTS_SWEEP = 40;
/** 补齐历史每站点最多跑几批（40×10=400 条，足够覆盖 200 条侧栏） */
export const AUTO_SWEEP_MAX_BATCHES = 10;

/** 每轮最多收几条新的：上下限（用户可在参数页选，默认 3） */
export const AUTO_MIN_PER_ROUND = 1;
export const AUTO_MAX_PER_ROUND = 50;

/**
 * 用户自定义站点（设置页「新增站点」填的那份）。
 * 为什么必须带选择器：内置站靠实测 DOM 适配，用户加的新站我们没有任何结构证据，
 * 只给个网址就"自动识别"等于让通用启发式去瞎点（Kimi 就是这样点进 /sheets 的）。
 * 所以新增一个站至少要交两样：会话行选择器 + 入口地址；正文选择器可选（走通用兜底）。
 */
export interface CustomSiteDef {
  /** 稳定 key（小写字母/数字/中划线），落 state、导出目录、日志都用它 */
  key: string;
  label: string;
  entryUrl: string;
  /** 域名白名单（core.js 用它判断当前页属于哪个站）；缺省从 entryUrl 取 host */
  hosts: string[];
  /** 会话行选择器：点它必须能切到会话（这是能不能采到的分水岭） */
  sidebarSelector?: string;
  userSelector?: string;
  assistantSelector?: string;
}

export interface WebchatAutoConfig {
  /** 总开关（关掉 = 定时器不跑，手动「立即采一轮」仍可用） */
  enabled: boolean;
  intervalMinutes: number;
  /** 定时轮每轮最多收几条**新的**（已采过的由页面内 skipKeys 跳过，不占名额） */
  perRound: number;
  /** 启用的站点 key（本期默认只有 deepseek） */
  sites: string[];
  /** 用户自定义站点定义；内置 7 站不在这里 */
  customSites: CustomSiteDef[];
}

export const DEFAULT_AUTO_CONFIG: WebchatAutoConfig = {
  enabled: false,
  intervalMinutes: AUTO_DEFAULT_INTERVAL,
  perRound: AUTO_MAX_CHATS_PER_ROUND,
  sites: ['deepseek'],
  customSites: [],
};

const SITE_KEYS = WEBCHAT_SITES.map((s) => s.key);
const CUSTOM_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** 自定义站 key 必须带前缀：内置站以后新增同名 key 时不会互撞 */
const CUSTOM_KEY_PREFIX = 'custom-';

/** 入库前把一条自定义站点拍平：key 规整、入口必须是 http(s)、hosts 缺省从 URL 取 */
export function normalizeCustomSite(raw: unknown): CustomSiteDef | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const label = typeof o.label === 'string' ? o.label.trim().slice(0, 24) : '';
  const entryUrl = typeof o.entryUrl === 'string' ? o.entryUrl.trim() : '';
  let host = '';
  try {
    const u = new URL(entryUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    host = u.hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!label || !host) return null;
  let key = typeof o.key === 'string' ? o.key.trim().toLowerCase() : '';
  if (!CUSTOM_KEY_RE.test(key)) {
    // 用户没填 key 或格式不合规：用域名派生一个稳定 key（同域重加会命中同一条）
    key = CUSTOM_KEY_PREFIX + host.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  }
  if (SITE_KEYS.includes(key)) return null; // 不允许覆盖内置站
  const hosts = Array.isArray(o.hosts)
    ? [...new Set(o.hosts.filter((h): h is string => typeof h === 'string' && !!h.trim()).map((h) => h.trim().toLowerCase()))]
    : [];
  if (!hosts.includes(host)) hosts.unshift(host);
  const sel = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const s = v.trim();
    return s ? s.slice(0, 200) : undefined;
  };
  return {
    key,
    label,
    entryUrl,
    hosts,
    sidebarSelector: sel(o.sidebarSelector),
    userSelector: sel(o.userSelector),
    assistantSelector: sel(o.assistantSelector),
  };
}

/**
 * 各站点入口页（无头窗口第一站）。
 * 取值原则：core.js 里该站点 `hosts[0]` 的 https 根路径——真源是 core.js，这里只是主进程侧的可用副本
 * （core.js 是浏览器脚本，主进程不能 import）。新增站点时两处一起改，
 * `webchatAutoConfig.test.ts` 会断言「每个已知站点都必须有入口页 + 域名与 hosts[0] 一致」，漏填或漂了立刻红。
 * 备用域名（hosts[1..]）不在这里列：站点自己会 302 过去，主进程侧不做候选轮询。
 */
export const SITE_ENTRY_URL: Record<string, string> = {
  deepseek: 'https://chat.deepseek.com/',
  doubao: 'https://www.doubao.com/',
  // 2026-11-29：yiyan.baidu.com 已 302 到 wenxin.baidu.com，旧入口会让隐藏窗在导航中销毁 WebFrame
  // （lastRound 里 yiyan 连续报「页面执行失败：WebFrame was removed」）。直接用新域名作第一站。
  yiyan: 'https://wenxin.baidu.com/',
  qianwen: 'https://www.qianwen.com/',
  // 2026-11-29：用户在中国大陆，登录的是 kimi.com（+86 手机/微信），kimi.ai 是国际版、账号不通用。
  // 入口改中国版；国际版仍保留在 core.js hosts 里兼容已有国际版登录态。
  kimi: 'https://www.kimi.com/',
  chatglm: 'https://chatglm.cn/',
  mimo: 'https://mimo.mi.com/studio/',
};

/** 周期夹取 + 站点过滤；坏值一律回落默认，绝不抛（启动主路径要用） */
export function normalizeAutoConfig(raw: unknown): WebchatAutoConfig {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const enabled = typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_AUTO_CONFIG.enabled;
  const rawInterval = typeof src.intervalMinutes === 'number' && Number.isFinite(src.intervalMinutes)
    ? Math.round(src.intervalMinutes)
    : DEFAULT_AUTO_CONFIG.intervalMinutes;
  const intervalMinutes = Math.min(AUTO_MAX_INTERVAL, Math.max(AUTO_MIN_INTERVAL, rawInterval));
  const rawPerRound = typeof src.perRound === 'number' && Number.isFinite(src.perRound)
    ? Math.round(src.perRound)
    : DEFAULT_AUTO_CONFIG.perRound;
  const perRound = Math.min(AUTO_MAX_PER_ROUND, Math.max(AUTO_MIN_PER_ROUND, rawPerRound));
  const customSites: CustomSiteDef[] = [];
  if (Array.isArray(src.customSites)) {
    for (const item of src.customSites) {
      const def = normalizeCustomSite(item);
      if (!def) continue;
      if (customSites.some((s) => s.key === def.key)) continue;
      customSites.push(def);
    }
  }
  const knownKeys = new Set([...SITE_KEYS, ...customSites.map((s) => s.key)]);
  const sites = Array.isArray(src.sites)
    ? [...new Set(src.sites.filter((k): k is string => typeof k === 'string' && knownKeys.has(k)))]
    : [...DEFAULT_AUTO_CONFIG.sites];
  return { enabled, intervalMinutes, perRound, sites, customSites };
}

/** 站点入口地址：内置查表，自定义站查用户填的 entryUrl（查不到返回 null，不猜） */
export function entryUrlFor(site: string, cfg?: WebchatAutoConfig | null): string | null {
  const builtin = SITE_ENTRY_URL[site];
  if (builtin) return builtin;
  const def = (cfg?.customSites ?? []).find((s) => s.key === site);
  return def ? def.entryUrl : null;
}

export type AutoPatch = Partial<WebchatAutoConfig>;

/**
 * 校验 UI 提交的改动。
 * `knownSiteKeys` 让调用方把「当前已有的自定义站 key」带进来——否则用户新加一个站
 * 再勾选它会因为不在内置白名单里被拒（加站与勾选往往在同一次提交里）。
 */
export function parseAutoPatch(
  raw: unknown,
  knownSiteKeys: string[] = [],
): { ok: true; patch: AutoPatch } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '参数格式不对：需要 { enabled?, intervalMinutes?, perRound?, sites?, customSites? }' };
  }
  const src = raw as Record<string, unknown>;
  const patch: AutoPatch = {};
  if (src.customSites !== undefined) {
    if (!Array.isArray(src.customSites)) return { ok: false, error: 'customSites 必须是数组' };
    const list: CustomSiteDef[] = [];
    for (const item of src.customSites) {
      const def = normalizeCustomSite(item);
      if (!def) return { ok: false, error: '自定义站点缺少名称或入口地址（入口需是 http/https 完整网址）' };
      if (list.some((s) => s.key === def.key)) continue;
      list.push(def);
    }
    patch.customSites = list;
  }
  if (src.enabled !== undefined) {
    if (typeof src.enabled !== 'boolean') return { ok: false, error: 'enabled 必须是布尔值' };
    patch.enabled = src.enabled;
  }
  if (src.intervalMinutes !== undefined) {
    if (typeof src.intervalMinutes !== 'number' || !Number.isFinite(src.intervalMinutes)) {
      return { ok: false, error: 'intervalMinutes 必须是数字' };
    }
    if (src.intervalMinutes < AUTO_MIN_INTERVAL || src.intervalMinutes > AUTO_MAX_INTERVAL) {
      return { ok: false, error: `采集周期须在 ${AUTO_MIN_INTERVAL}–${AUTO_MAX_INTERVAL} 分钟之间` };
    }
    patch.intervalMinutes = Math.round(src.intervalMinutes);
  }
  if (src.perRound !== undefined) {
    if (typeof src.perRound !== 'number' || !Number.isFinite(src.perRound)) {
      return { ok: false, error: 'perRound 必须是数字' };
    }
    if (src.perRound < AUTO_MIN_PER_ROUND || src.perRound > AUTO_MAX_PER_ROUND) {
      return { ok: false, error: `每轮导出条数须在 ${AUTO_MIN_PER_ROUND}–${AUTO_MAX_PER_ROUND} 之间` };
    }
    patch.perRound = Math.round(src.perRound);
  }
  if (src.sites !== undefined) {
    if (!Array.isArray(src.sites)) return { ok: false, error: 'sites 必须是数组' };
    const allowed = new Set([...SITE_KEYS, ...knownSiteKeys, ...(patch.customSites ?? []).map((s) => s.key)]);
    const bad = src.sites.filter((k) => typeof k !== 'string' || !allowed.has(k));
    if (bad.length > 0) return { ok: false, error: `不支持的站点：${bad.map(String).join(', ')}` };
    patch.sites = [...new Set(src.sites as string[])];
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: '没有要改的字段' };
  return { ok: true, patch };
}

export function autoDir(root: string): string {
  return join(root, AUTO_DIR_NAME);
}
export function autoConfigPath(root: string): string {
  return join(autoDir(root), AUTO_CONFIG_FILE);
}
export function autoStatePath(root: string): string {
  return join(autoDir(root), AUTO_STATE_FILE);
}
export function autoLedgerPath(root: string): string {
  return join(autoDir(root), AUTO_LEDGER_FILE);
}

function atomicWrite(file: string, body: string): void {
  const tmp = `${file}.tmp`;
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(tmp, body, 'utf8');
  try {
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* 清理失败不掩盖原始错误 */ }
    throw e;
  }
}

export function readAutoConfig(root: string): WebchatAutoConfig {
  try {
    const f = autoConfigPath(root);
    if (!existsSync(f)) return { ...DEFAULT_AUTO_CONFIG };
    return normalizeAutoConfig(JSON.parse(readFileSync(f, 'utf8')));
  } catch {
    return { ...DEFAULT_AUTO_CONFIG };
  }
}

export function writeAutoConfig(root: string, cfg: WebchatAutoConfig): WebchatAutoConfig {
  const next = normalizeAutoConfig(cfg);
  atomicWrite(autoConfigPath(root), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

export type SiteStatus = 'exported' | 'no_new' | 'need_relogin' | 'dom_changed' | 'error' | 'skipped';

export interface SiteRoundResult {
  site: string;
  status: SiteStatus;
  /** 侧栏识别到几条会话（分母；没有它永远答不了「是不是漏了」） */
  scanned: number;
  exported: number;
  /** 人话原因（错误 / DOM 诊断），只在非成功时出现 */
  reason?: string;
  /** 本轮因「已在账里」而跳过的条数（诊断用：>0 说明去重真的在起作用） */
  skipped?: number;
  /** 发现但抽取失败的条数（区分「没有新会话」与「有新会话但没采到」） */
  missing?: number;
  /** 补齐历史：下一批从侧栏第几条开始（undefined = 本轮没跑驱动）。只作诊断，跨批推进改用 cursorKey */
  nextStart?: number;
  /** 补齐历史：下一批起点的稳定会话键（跨批重载不漂移；空 = 到底或本轮没跑驱动） */
  cursorKey?: string;
  /** 补齐历史：侧栏是否已扫到底 */
  reachedEnd?: boolean;
}

export interface RoundSummary {
  at: number;
  trigger: 'timer' | 'manual' | 'startup' | 'sweep';
  results: SiteRoundResult[];
  /**
   * 仅在回执里出现（不落盘）：true = 这轮没有真启动，因为上一轮还在跑。
   * 前端据此区分「真的采了 0 条」与「点了但没轮次可跑」。
   */
  busy?: boolean;
}

/**
 * 当前正在跑的任务（运行时真值，不落盘）。
 *
 * 2026-11-29 用户明确：「点一键修复时采集和同步同时执行」「停得很快、没有进度」。
 * 旧实现只有一个布尔 running，UI 只能把「立即采一轮」和「补齐历史会话」两个按钮同时改成
 * 「正在采集…」「正在同步…」——看起来像两个任务并发。真相是同一件事（running=true），
 * 必须带上任务种类与逐站进度，UI 才能只在一个按钮上说人话。
 */
export interface AutoActivity {
  kind: 'round' | 'sweep' | 'repair' | 'login';
  /** 本次任务开始时间（UI 用它算「已 3 秒」，不必再靠轮询倒计时） */
  startedAt: number;
  done: number;
  total: number;
  /** 当前正在采的站点 key；没有具体站点时为 null */
  site: string | null;
}

/**
 * 上一次一键修复的存档（落盘）。
 *
 * 修复只重采异常站，未适配站 0.3 秒就返回，整轮可能 1 秒结束——只在内存里留进度等于没有痕迹，
 * 用户点完只看到「什么都没发生」。把结果留在 state.json 里，下一次打开也能核对。
 */
export interface RepairRecord {
  at: number;
  /** 本轮实际重采的站点 key（只含异常站与结果表缺失站） */
  sites: string[];
  fixed: number;
  stillFailed: number;
  /** 其中「还没适配侧栏会话行选择器」的站数：这类站重采无效，必须单独说清 */
  unadapted: number;
  durationMs: number;
}

export interface AutoState {
  /**
   * @deprecated 旧内容指纹账：新架构改用「导出目录里的 <会话ID>.md」当账，本字段只读兼容、不再写入。
   * 迁移完成前仍作为兜底跳过键注入驱动，避免历史会话在迁移前被重复导出。
   */
  doneKeys: Record<string, number>;
  /**
   * @deprecated 旧侧栏位置游标：虚拟列表 + 动态排序下位置不稳定，且会撞 200 上限死锁，已停止读写。
   */
  cursors: Record<string, number>;
  /** 上次一轮的结果（UI 直接显示，不用去翻账本） */
  lastRound: RoundSummary | null;
  /**
   * 站点 → 用户最近一次点「重新登录」的时间（2026-11-24）。
   * lastRound 是历史快照，登录动作不会重跑采集；用本表把「登录时间晚于该轮」的 need_relogin
   * 视为已被用户处理（计数剔除），下一轮采集结果出来后自然由新快照接管。不伪造成功状态。
   */
  relogins: Record<string, number>;
  /** 上一次一键修复的结果（落盘）：修复可能 1 秒结束，没有这条就查不到「刚才到底修了什么」 */
  lastRepair: RepairRecord | null;
}

export const DEFAULT_AUTO_STATE: AutoState = { doneKeys: {}, cursors: {}, lastRound: null, relogins: {}, lastRepair: null };

export function normalizeAutoState(raw: unknown): AutoState {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const keys: Record<string, number> = {};
  if (src.doneKeys && typeof src.doneKeys === 'object') {
    for (const [k, v] of Object.entries(src.doneKeys as Record<string, unknown>)) {
      if (typeof k === 'string' && k && typeof v === 'number' && Number.isFinite(v)) keys[k] = v;
    }
  }
  const lr = src.lastRound as RoundSummary | undefined;
  const lastRound = lr && typeof lr === 'object' && Array.isArray(lr.results) && typeof lr.at === 'number'
    ? { at: lr.at, trigger: lr.trigger ?? 'timer', results: lr.results } as RoundSummary
    : null;
  const cursors: Record<string, number> = {};
  if (src.cursors && typeof src.cursors === 'object') {
    for (const [k, v] of Object.entries(src.cursors as Record<string, unknown>)) {
      // 游标是下标：负数/小数一律当没记过，避免把「从 -1 开始」带进驱动脚本
      if (typeof k === 'string' && k && typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        cursors[k] = Math.floor(v);
      }
    }
  }
  const relogins: Record<string, number> = {};
  if (src.relogins && typeof src.relogins === 'object') {
    for (const [k, v] of Object.entries(src.relogins as Record<string, unknown>)) {
      if (typeof k === 'string' && k && typeof v === 'number' && Number.isFinite(v) && v > 0) relogins[k] = v;
    }
  }
  return { doneKeys: keys, cursors, lastRound, relogins, lastRepair: normalizeRepairRecord(src.lastRepair) };
}

/**
 * 修复存档归一化：字段缺一个就当没有（宁可不显示，也不拿半份数据编一个「修好 0」的结论）。
 * 单独导出给测试直接锁：老 state.json 没有 lastRepair 时必须得到 null，而不是 undefined。
 */
export function normalizeRepairRecord(raw: unknown): RepairRecord | null {
  const src = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!src) return null;
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : -1);
  const at = num(src.at);
  const fixed = num(src.fixed);
  const stillFailed = num(src.stillFailed);
  const unadapted = num(src.unadapted);
  const durationMs = num(src.durationMs);
  if (at <= 0 || fixed < 0 || stillFailed < 0 || unadapted < 0 || durationMs < 0) return null;
  const sites = Array.isArray(src.sites)
    ? src.sites.filter((s): s is string => typeof s === 'string' && s.length > 0)
    : [];
  return { at, sites, fixed, stillFailed, unadapted, durationMs };
}

export function readAutoState(root: string): AutoState {
  try {
    const f = autoStatePath(root);
    if (!existsSync(f)) return { ...DEFAULT_AUTO_STATE, doneKeys: {}, cursors: {}, relogins: {} };
    return normalizeAutoState(JSON.parse(readFileSync(f, 'utf8')));
  } catch {
    return { ...DEFAULT_AUTO_STATE, doneKeys: {}, cursors: {}, relogins: {} };
  }
}

export function writeAutoState(root: string, state: AutoState): AutoState {
  const next = normalizeAutoState(state);
  atomicWrite(autoStatePath(root), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** 一键清理只认这三类异常；no_new / exported / skipped 是正常结果，绝不能被清掉。 */
export const ABNORMAL_SITE_STATUSES = ['need_relogin', 'dom_changed', 'error'] as const;
export type AbnormalSiteStatus = (typeof ABNORMAL_SITE_STATUSES)[number];

export function isAbnormalSiteStatus(status: SiteStatus): status is AbnormalSiteStatus {
  return (ABNORMAL_SITE_STATUSES as readonly string[]).includes(status);
}

/**
 * 一键修复：用「真重采」的新结果替换 lastRound 里同站点的旧异常结果。
 *
 * 与旧的 clearAbnormalResults（只把异常从快照移除 = 屏蔽）根本不同：
 *   · 只有真跑出来的新结果才能换掉旧异常；没跑到（站点不在 fresh 里）→ 旧异常原样留着；
 *   · 新结果仍是异常 → 如实保留新原因，绝不伪造成功、不静默抹掉；
 *   · 正常站点（no_new/exported/skipped）的结果一律不动；
 *   · 不写 relogins 假时间戳——那是「假装用户已登录」的屏蔽口径，真修复不认。
 */
export function mergeRepairResults(results: SiteRoundResult[], fresh: SiteRoundResult[]): SiteRoundResult[] {
  const bySite = new Map(fresh.map((r) => [r.site, r]));
  return results.map((r) => (isAbnormalSiteStatus(r.status) ? (bySite.get(r.site) ?? r) : r));
}

/**
 * 真修复的完整结果集（2026-11-29 用户第三问：勾选的站点不进结果表）。
 *
 * 旧 repairIssues 只重采「上一轮异常站」：新勾选的站点（Kimi/智谱/小米）从未异常，
 * 因而不在本轮结果里 → 用户勾选后结果表恒定不显示这些站。修法：以「全部选中站」
 * 为骨架，每站只要有真重采结果就用真值；没跑到的站保留旧结果兜底，绝不凭空造一条。
 * 顺序跟随 selectedSites，保证 UI 表格稳定。
 */
export function mergeRepairRound(
  oldResults: SiteRoundResult[],
  fresh: SiteRoundResult[],
  selectedSites: string[],
): SiteRoundResult[] {
  const freshBySite = new Map(fresh.map((r) => [r.site, r] as const));
  const oldBySite = new Map(oldResults.map((r) => [r.site, r] as const));
  const out: SiteRoundResult[] = [];
  const used = new Set<string>();
  for (const site of selectedSites) {
    const hit = freshBySite.get(site);
    if (hit) { out.push(hit); used.add(site); continue; }
    const old = oldBySite.get(site);
    if (old) { out.push(old); used.add(site); }
    // 既没真重采、也没旧结果：不造占位（真实缺失由运行态如实反映）
  }
  // 选中列表之外、旧结果里有的站：保留，避免修复把历史展示删掉
  for (const r of oldResults) {
    if (!used.has(r.site) && !freshBySite.has(r.site)) out.push(r);
  }
  return out;
}

/** 当前快照里仍异常的站点数（真修复前后都用它核对，不另算一套） */
export function countAbnormal(results: SiteRoundResult[]): number {
  return results.filter((r) => isAbnormalSiteStatus(r.status)).length;
}

/**
 * 一键修复要真重采哪些站。
 *
 * 只认两种：① 上一轮真异常的站；② 上一轮结果里根本没有的站（新勾选/自定义站第一次进来）。
 * 正常的 no_new / exported 站一律跳过——2026-11-29 用户明确「修复不是只修失败的吗，
 * 全跑太浪费时间」：全站跑一轮 18 分钟，其中大半时间在把已经采过的 30 条再点一遍。
 */
export function sitesToRepair(selected: string[], results: SiteRoundResult[]): string[] {
  const abnormal = new Set(results.filter((r) => isAbnormalSiteStatus(r.status)).map((r) => r.site));
  const seen = new Set(results.map((r) => r.site));
  return [...new Set(selected)].filter((s) => abnormal.has(s) || !seen.has(s));
}

/** 旧入口兼容：只标 relogins 不重采 = 屏蔽，已由 repairIssues 取代。保留导出仅为既有测试不编译失败。 */
export function clearAbnormalResults(state: AutoState, now: number): { state: AutoState; cleared: number; sites: string[] } {
  const results = state.lastRound?.results ?? [];
  const abnormal = results.filter((r) => isAbnormalSiteStatus(r.status));
  if (abnormal.length === 0) return { state, cleared: 0, sites: [] };
  const sites = [...new Set(abnormal.map((r) => r.site))];
  const at = state.lastRound?.at ?? 0;
  const relogins = { ...state.relogins };
  for (const r of abnormal) {
    if (r.status === 'need_relogin') relogins[r.site] = Math.max(relogins[r.site] ?? 0, now, at + 1);
  }
  const lastRound = state.lastRound
    ? { ...state.lastRound, results: results.filter((r) => !isAbnormalSiteStatus(r.status)) }
    : null;
  return { state: { ...state, lastRound, relogins }, cleared: abnormal.length, sites };
}

/** 采集账：追加一行 JSONL；写不进去不影响本轮结果（账是给人看的，不是判据） */
export function appendLedger(root: string, entry: RoundSummary): void {
  try {
    mkdirSync(autoDir(root), { recursive: true });
    writeFileSync(autoLedgerPath(root), `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'a' });
  } catch { /* 账写失败不阻断采集 */ }
}

// ─── 超时护栏（2026-11-29：修「修复中 2/4」永久卡死） ─────────────────────────
/**
 * 单站采集总预算。
 * 真事故：19:39 起的修复轮在智谱最后一次 19:42:44 nav-race-retry 后再无任何日志，
 * state.json 19:47 后没再写过，界面 20:02 仍显示「修复中 2/4」——`running` 永久 true，
 * 之后任何新一轮（包括用户登录成功后）都起不来。Electron 的 loadURL / executeJavaScript
 * 在某些导航/渲染场景会永不 settle，所以必须有外部预算把它收口。
 */
export const AUTO_SITE_BUDGET_MS = 8 * 60_000;
/** 打开站点超时：导航卡死时不能无限等（302 连环跳、证书弹窗、下载拦截都见过） */
export const AUTO_LOAD_TIMEOUT_MS = 30_000;

/**
 * 给 Promise 加超时（纯函数，可单测）。超时 reject，调用方把它记成 error 结果。
 * 注意：超时**不会**取消被包住的 Promise（Electron 没有中止 executeJavaScript 的接口），
 * 所以调用方超时后必须销毁该站窗口，否则那个页面会一直占着 partition 继续跑。
 */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`${label} 超时（${Math.round(ms / 1000)}s 未返回）`));
    }, Math.max(1, ms));
    (timer as unknown as { unref?: () => void }).unref?.();
    p.then(
      (v) => { if (settled) return; settled = true; clearTimeout(timer); resolve(v); },
      (e) => { if (settled) return; settled = true; clearTimeout(timer); reject(e); },
    );
  });
}

/**
 * 先释放运行锁、再取回执快照（纯函数，可单测）。
 *
 * 为什么必须单独抽出来：`return { ..., state: view() }` 里 view() 先求值、finally 后执行，
 * 回执就会带着 `running: true` + 非空 repairProgress 回到渲染层 →
 * 按钮永久 disabled、一直显示「正在修复异常」，用户看到的是「修完了却点不动」（2026-11-29 实事故）。
 * 单测直接锁「取快照那一刻 release 已经跑过」。
 */
export function snapshotAfterRelease<S>(release: () => void, snapshot: () => S): S {
  release();
  return snapshot();
}

// ─── 页内驱动脚本 ────────────────────────────────────────────────────────────
export interface DriverChat {
  title: string;
  url: string;
  path: string;
  /** 会话稳定 ID（从 URL 提取）；落盘文件名与去重都用它，正文改了也不重复采 */
  id: string;
  messages: Array<{ role: string; text: string }>;
  /** 内容指纹短键（core.js contentKey） */
  key: string;
  /** 完整签名（几十 KB，不进 key，仅用于判断「内容是否真的变了」） */
  sig: string;
  /** 页面里用 core.js formatMarkdown 生成的正文（与插件产物同格式） */
  markdown: string;
  /** 兼容 ID 对账模块的通用结构（只用 id/title，其余字段原样透传） */
  [k: string]: unknown;
}

/**
 * 侧栏体检结构（`core.describeSidebar()` 的**原样**结构）。
 *
 * 2026-11-19 事故：这里一度被当成字符串处理（`typeof src.diag === 'string'`），
 * 于是真结构被丢掉、UI 上永远显示「诊断：(空)」——诊断唯一的价值就是"抽不到时告诉你为什么"，
 * 丢掉它等于把最需要的那次排查也做瞎了。类型必须写清楚，不许再用 `any` 兜。
 */
export interface SidebarDiag {
  /** 侧栏里可点的语义条目数（a[href] / li / role=button|link） */
  semantic: number;
  /** 同类成组识别到的条目总数（hash 类名站点的主路径） */
  groupRows: number;
  groups: Array<{ cls: string; count: number; sample: string }>;
  /** 页面上前几个带 href 的锚点（判断"侧栏条目到底有没有链接"） */
  anchors: Array<{ href: string; text: string }>;
  /** 落在正文区里的行数（能证明"正文渲染出来了，只是认不出角色"） */
  messageAreaRows: number;
}

/**
 * 每一条会话的切换结果 —— 诊断的核心。
 *
 * 为什么必须逐条记：整轮只回一个「0 条」时，两种完全不同的故障长得一模一样：
 *   · `click-no-nav`    点了没跳转（条目不是会话链接 / 站点忽略模拟点击）
 *   · `nav-no-content`  地址跳过去了但正文读不到（选择器失效 / 渲染没跟上）
 * 修法完全不同（前者要换导航方式，后者要修抽取），不分开就永远只能猜。
 */
export interface DriverStep {
  title: string;
  urlBefore: string;
  urlAfter: string;
  /** 抽到的消息条数 */
  msgs: number;
  /** 当前页面疑似消息容器数量（区分"没渲染"与"渲染了但认不出角色"） */
  containers: number;
  /** '' = 抽到了；否则 `click-no-nav` / `nav-no-content` / `no-element` / `missing-user` / `error:…` */
  why: string;
}

export interface DriverResult {
  /** 侧栏识别到的会话标题（分母 + 诊断） */
  items: string[];
  /** 侧栏体检（core.describeSidebar 原结构；拿不到时 null） */
  diag: SidebarDiag | null;
  /** 自由文本诊断（core.js 没注入等，不属于侧栏体检的情况） */
  diagText: string;
  chats: DriverChat[];
  steps: DriverStep[];
  /**
   * 智谱清言等「会话详情靠 window.open 跳到另一个域」的站点：点开会话行时捕获到的详情 URL。
   * 捕获而不导航：同窗导航会摧毁本驱动脚本的 context（WebFrame was removed → 480s 超时）；
   * 主进程拿到这些 URL 后在页面外逐条 loadURL 抽正文。与 items/steps 按索引一一对应。
   */
  detailUrls?: string[];
  /** 当前页面是登录/注册/找回密码页：绝不能点上面任何"条目" */
  needRelogin: boolean;
  /** 页面自报的登录墙文案（如 Kimi「登录以同步历史会话」）；null = 没检测到 */
  loginWall?: string | null;
  /**
   * 侧栏识别模式（core.sidebarMode）：0 条时必须靠它区分三种故障，否则全被报成「未登录」。
   *  selector=有站点行选择器 / unadapted=只声明 strictSidebar 还没选择器 / generic=通用三路
   */
  sidebarMode?: 'selector' | 'unadapted' | 'generic';
  /** 下一批从侧栏第几条开始（= 本轮走到的位置；触底时等于 items.length）。只作诊断，跨批推进改用 cursorKey */
  nextStart: number;
  /**
   * 下一批起点的稳定会话键（itemKey：href 或 sid:）。
   *
   * 为什么不能只用 nextStart：虚拟列表每批重载后条数与顺序会变（2026-12-01 实测豆包 318→246→238），
   * 数字下标会指到不同条目；稳定键则在列表里重新定位，认不出就回退顶部重扫（文件系统账本去重兜底）。
   */
  cursorKey: string;
  /** 本轮实际点开了几条（含已采过的）：用来区分「走完了」和「到上限停了」 */
  attempts: number;
  /** 本轮因已在账里而跳过的条数 */
  skipped: number;
  /** 侧栏是否已扫到底（true = 后面没有更多条目了） */
  reachedEnd: boolean;
  /**
   * 一条都没抽到时的页面快照（正常时 null）。
   *
   * 为什么要有：抽不到的原因只能从真实 DOM 判断（选择器失效 / 消息区没渲染 / 落在登录页），
   * 而「改一版代码 → 打包 → 让用户再点一次」的代价是十分钟起步。
   * 存一份 HTML 到数据根，下一次排查直接读结构，不用再猜第二轮。
   */
  debug: PageSnapshot | null;
}

export interface PageSnapshot {
  url: string;
  title: string;
  /** 页面自报可见性（hidden 窗口若被站点按隐藏处理，渲染会停） */
  visibility: string;
  /** 页面 HTML（截断，够看出容器结构） */
  html: string;
}

/** 快照上限：够看清容器结构，又不至于让 IPC 回执膨胀到几十 MB */
const SNAPSHOT_MAX_CHARS = 900_000;

/** 单条会话最长等多久（含 URL 变化后的 settle 期） */
const CHAT_WAIT_MS = 10_000;
/** 滚顶补抽的轮询间隔/总预算：一次 sleep 不够（虚拟列表重挂可能慢半拍），但不能无限等。 */
const USER_POLL_MS = 250;
const USER_RETRY_MS = 1500;

/**
 * 生成注入页面的驱动脚本（字符串，在页面上下文执行）。
 *
 * 为什么整段放进页面跑：会话切换是 DOM 交互（点击侧栏 → 等内容渲染），
 * 在主进程里没法操作 DOM；跨进程来回 await 又会把「点完立刻抽」变成「抽到上一条」。
 *
 * 纪律（与插件 `content.js#waitForChange` 同源，2026-11-17 真机验证过）：
 *   ① 抽取为空就当没抽到（不产出空文件）；
 *   ② 单条失败不打断整轮，且**必须记下失败原因**；
 *   ③ 切换必须分三态判：没跳转 / 跳了但正文没跟上 / 真拿到内容 —— 不同故障不能混成一个 0。
 *
 * `chatWaitMs` 可注入：既让未来的手动轮能放宽预算，也让单测能用假 DOM 真跑这段脚本
 * （只做字符串断言等于没测——这段代码永远不会被 TypeScript 检查到）。
 */
export function buildDriverScript(input: {
  siteKey: string;
  maxChats: number;
  chatWaitMs?: number;
  /**
   * 已采过的内容键（**只传该站点的**，减小注入体积）。
   *
   * 为什么要在页面里跳过：内容键必须先抽到正文才能算，主进程没法预判「这条采没采过」。
   * 以前不去重就点固定 N 条，导致侧栏最新的几条采过之后采集永久停在同一位置（2026-11-19 事故）。
   */
  skipKeys?: string[];
  /** 从侧栏第几条开始扫（补齐历史分批推进用；缺省 0）。稳定键 startKey 优先，此值仅作兜底/诊断 */
  startAt?: number;
  /**
   * 上一批回传的稳定会话键：下一批在 items 里按 itemKey 重新定位起点，认不出就从 0 重扫。
   * 虚拟列表每批条数/顺序会变，数字下标会漂移（2026-12-01 豆包 318→246→238 实证）。
   */
  startKey?: string;
  /** 最多点开几条（**含已采过的**）：这是「走几步」的上限，不是「收几条」的上限 */
  maxAttempts?: number;
  /** 用户自定义站点定义：注入页面后由 core.js registerSites 合并进 SITES */
  customSites?: CustomSiteDef[];
  /**
   * 「未适配站」（只声明 strictSidebar、还没有行选择器）在扫描前等多久。
   * 缺省按 CHAT_WAIT_MS 夹到 4000–6000ms；测试可传小值，传 0 = 关闭等待。
   */
  unadaptedWaitMs?: number;
}): string {
  const { siteKey, maxChats } = input;
  const waitMs = Math.max(300, Math.round(input.chatWaitMs ?? CHAT_WAIT_MS));
  // 未适配站没有选择器可数，只能用「页面自己稳定」当判据；给 4s 保底、6s 封顶，
  // 免得为了一个站把整轮预算吃掉（超时护栏 AUTO_SITE_BUDGET_MS 是 8min，但轮次体感要短）。
  const unadaptedWaitMs = Math.max(0, Math.round(
    input.unadaptedWaitMs ?? Math.max(4000, Math.min(6000, waitMs)),
  ));
  // 跳转后正文迟迟不出来的宽限期：跟着主预算缩放，最小 300ms
  const graceMs = Math.max(300, Math.min(4000, Math.round(waitMs / 2)));
  const skipKeys = Array.isArray(input.skipKeys) ? input.skipKeys.filter((k) => typeof k === 'string' && k) : [];
  // startAt 供「补齐历史」分批推进游标：定时/手动轮传 0（恒从顶部），sweep 传上一批的 nextStart。
  // 2026-11-30：之前 void 掉它导致 sweep 10 批全从顶部重扫同一段 → 历史永远补不到第 41 条以后。
  const startAt = Math.max(0, Math.floor(input.startAt ?? 0));
  // 缺省 = 只点 maxChats 条（旧语义）。允许 maxAttempts < maxChats：那只是「走不到那么多条」，不是错
  const maxAttempts = Math.max(1, Math.floor(input.maxAttempts ?? maxChats));
  return `(async () => {
  const C = globalThis.WebchatExporterCore;
  if (!C) return { items: [], diag: null, diagText: 'core.js 未注入（WebchatExporterCore 不存在）', chats: [], steps: [], needRelogin: false, sidebarMode: 'generic', nextStart: 0, cursorKey: '', attempts: 0, skipped: 0, reachedEnd: false, debug: null };
  const siteKey = ${JSON.stringify(siteKey)};
  const CUSTOM_SITES = ${JSON.stringify(input.customSites ?? [])};
  if (CUSTOM_SITES.length && typeof C.registerSites === 'function') C.registerSites(CUSTOM_SITES);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 智谱清言会话行点开详情走 window.open，目标在另一个域（original.chatglm.cn/main/gdetail/…）。
  // 2026-11-30 14:35 实测教训：不能把它改写成同窗 location.href —— 整页导航会摧毁本驱动脚本
  // 正在运行的 JS context（WebFrame was removed），主进程 reload 重试后再次点开又再次被摧毁，
  // 循环直到 480s 预算耗尽（site-timeout + Chromium Network service crashed）。
  // 正解：只把 window.open 的目标 URL **捕获**下来（不导航、不弹窗，护栏仍是 deny），
  // 本脚本继续在列表页把 10 条 URL 全部收齐；主进程拿到 URL 后在页面外逐条 loadURL 抽正文。
  // 只对 chatglm 生效：构建期按 siteKey 决定是否注入，非 chatglm 的驱动脚本文本里压根不出现。
  const DETAIL_URLS = [];
  ${siteKey === 'chatglm' ? `if (typeof globalThis.open === 'function') {
    globalThis.open = function (url) {
      try { if (url) DETAIL_URLS.push(String(url)); } catch (e) { /* 测试替身不可写就忽略 */ }
      return null;
    };
  }` : ''}
  // ① 登录页/页脚/外链一律不算会话。2026-11-19 真机事故：登录页上「忘记密码 / 用户协议 /
  //    浙ICP备案 / 反馈表」被 listSidebarItems 当成 18 条“同类成组”会话，点了 10 次弹出 5 个外部窗口。
  //    这里不修改 core.js（它是插件真源），只在无头驱动这一侧收紧。
  const NON_CHAT_RE = /忘记密码|立即注册|注册账号|验证码登录|使用\\s*apple\\s*账号|用户协议|隐私政策|联系我们|ICP备|帮助中心|关于我们|登录\\s*\\/\\s*注册/i;
  const isExternalEntry = (el) => {
    try {
      const a = el && el.closest ? el.closest('a[href]') : null;
      if (!a) return false;
      if (a.getAttribute('target') === '_blank') return true;
      const u = new URL(a.href, location.href);
      return u.host !== location.host;
    } catch (e) { return false; }
  };
  const itemKey = (it) => {
    let href = '';
    try {
      const a = it && it.el && it.el.closest ? it.el.closest('a[href]') : null;
      if (a) href = String(a.href || '');
    } catch (e) { href = ''; }
    // 千问 2026-11-29 改版：会话行是 div[data-session-id]，没有 a[href]；
    // 用 data-session-id 当稳定键，虚拟列表滚动重挂后仍能认回同一条（label 可能重复）。
    if (!href) {
      try {
        const row = it && it.el && it.el.closest ? it.el.closest('[data-session-id]') : null;
        const sid = row ? String(row.getAttribute('data-session-id') || '') : '';
        if (sid) href = 'sid:' + sid;
      } catch (e) { /* 拿不到就退回 label */ }
    }
    return href || ('label:' + String((it && it.label) || ''));
  };
  /**
   * 实际点击目标：listSidebarItems 命中的常是行内文本 div，React 的会话切换绑在整行上。
   * 千问 2026-11-29 快照证明会话行是 div[data-session-switch-target="normal"][data-session-id]，
   * 没 a[href]——点内层文本 div 地址不变（dom_changed）。优先点可导航祖先，其余站点无此属性时原样返回。
   * 这是通用适配：任何「文本子 div + 带 data-session-id 的可导航行」结构都受益，不改变已有 a[href] 站点。
   */
  const clickTarget = (el) => {
    if (!el || typeof el.closest !== 'function') return el;
    try {
      const nav = el.closest('a[href], [data-session-id][data-session-switch-target="normal"]');
      if (nav && typeof nav.click === 'function') return nav;
    } catch (e) { /* 找不到就用原元素，保持旧行为 */ }
    return el;
  };
  // 传 siteKey：core.js 用它选站点专用侧栏选择器（千问 data-session-id 行），
  // 避免通用三路把工作台菜单/欢迎语当会话（2026-11-29 06:46 steps 实证）。
  const collectItems = () => C.listSidebarItems(document, { max: 1000, siteKey: siteKey })
    .filter((it) => !NON_CHAT_RE.test(String(it.label || '')) && !isExternalEntry(it.el));
  // 会话行是异步挂载的 React 虚拟列表：注入 core.js 后立刻扫只能看到欢迎语/菜单。
  // settle 的判据必须直接用「站点声明的会话行选择器」数真行——用 collectItems().length
  // 会被工作台菜单骗过（千问 2026-11-29 实证），而菜单点下去全是 click-no-nav。
  // 选择器从 core.js 的 SITES 现取，不在主进程再抄一份，避免两处漂移。
  const siteCfgInPage = (C.SITES || []).filter((s) => s && s.key === siteKey)[0] || null;
  const SIDEBAR_SEL = siteCfgInPage && siteCfgInPage.sidebarItemSelector ? siteCfgInPage.sidebarItemSelector : '';
  const UN_WAIT_MS = ${unadaptedWaitMs};
  if (SIDEBAR_SEL) {
    // 2026-11-29 千问实证：选择器「命中一下又被虚拟列表重渲染」时，n>0 就 break 会拿到空集合
    // （该站整轮只跑 0.95s → collectItems 得 0，而同一刻的快照里已经有会话行了）。
    // 判据改成「真正收集到条目」且连续 3 次采样（600ms）都 >0 才算就绪；
    // 下限 4s 给异步挂载留时间（旧值 1.5s 对千问不够），上限仍 8s，不会长期拖慢。
    const SB_FLOOR = 4000;
    const SB_DEADLINE = Date.now() + Math.max(SB_FLOOR, Math.min(8000, ${waitMs} * 2));
    let sbHits = 0;
    while (Date.now() < SB_DEADLINE) {
      let n = 0;
      let got = 0;
      // 两个条件都要：选择器真的命中（防止通用路把菜单当会话）+ collectItems 真的收到行
      // （防止选择器瞬态命中后虚拟列表重渲染，拿到的还是空集合）。
      try { n = document.querySelectorAll(SIDEBAR_SEL).length; } catch (e) { n = 0; }
      try { got = collectItems().length; } catch (e) { got = 0; }
      if (n > 0 && got > 0) { sbHits += 1; if (sbHits >= 3) break; } else { sbHits = 0; }
      await sleep(200);
    }
  } else if (siteCfgInPage && siteCfgInPage.strictSidebar && UN_WAIT_MS > 0) {
    // 未适配站（只声明 strictSidebar、还没有行选择器）：没有选择器可以数，但它同样会把会话列表
    // 异步挂上去 —— 2026-11-29 实证：Kimi/智谱 加载后 ~150ms 就被扫，侧栏「对话 / 最近」整块还没挂，
    // 扫到 0 条，连 debug 快照都拍在空态上（用那份快照会误判成「页面没有会话」）。
    // 所以这里换成与选择器无关的判据：「正文长度 + 可点节点数」连续 3 次采样（每 300ms）不变才收工，
    // 最短坚持 4s、最长不超过 UN_WAIT_MS（缺省 6s）。只对 strictSidebar 站生效：generic 站靠通用三路
    // 本来就能立刻找到会话，不该被这段等待拖慢。
    const unStart = Date.now();
    const unDeadline = unStart + UN_WAIT_MS;
    const unFloor = Math.min(UN_WAIT_MS, 4000);
    let unPrev = '';
    let unStable = 0;
    while (Date.now() < unDeadline) {
      await sleep(300);
      let unSig = '';
      try {
        const bodyEl = document.body;
        const clickables = document.querySelectorAll('a[href],button,[role="button"],[role="link"],li').length;
        unSig = (bodyEl ? String(bodyEl.innerText || '').length : 0) + ':' + clickables;
      } catch (e) { unSig = ''; }
      if (unSig && unSig === unPrev) unStable += 1; else { unStable = 0; unPrev = unSig; }
      if (Date.now() - unStart >= unFloor && unStable >= 3) break;
    }
  }
  let items = collectItems();
  // 虚拟列表只挂载可视区：逐屏滚一遍把没挂上的行也发现出来。
  // 滚动只负责「发现」，点之前会重新取活元素，避免点到已卸载的旧节点。
  try {
    const sc = items.length && C.findScrollAncestor ? C.findScrollAncestor(items[0].el) : null;
    const sh = sc ? Number(sc.scrollHeight || 0) : 0;
    const ch = sc ? Number(sc.clientHeight || 0) : 0;
    if (sc && sh > ch + 4) {
      const seen = new Set(items.map(itemKey));
      let prev = Number(sc.scrollTop || 0);
      for (let pass = 0; pass < 20; pass += 1) {
        sc.scrollTop = prev + Math.max(200, Math.floor(ch * 0.8));
        await sleep(120);
        const nowTop = Number(sc.scrollTop || 0);
        let added = 0;
        for (const more of collectItems()) {
          const k = itemKey(more);
          if (seen.has(k)) continue;
          seen.add(k); items.push(more); added += 1;
        }
        if (nowTop <= prev || added === 0) break;
        prev = nowTop;
      }
      sc.scrollTop = 0;
      await sleep(120);
    }
  } catch (e) { /* 滚不动就按当前可见条目跑，绝不因为滚动失败整轮作废 */ }
  const titles = items.map((i) => i.label);
  // ② 登录页判据：URL / 表单标记 / 登录页文案任一命中即整轮不点。
  //    必须放在任何 click 之前——判断错了最多少采一轮，点错了会替用户打开外部网站。
  const looksLikeLoginPage = () => {
    try {
      const p = String(location.pathname || '').toLowerCase();
      if (/\\/(login|signin|sign-in|register|signup|forgot[_\\-]?password|password[_\\-]?reset)/.test(p)) return true;
      if (document.querySelector('input[type="password"], [class*="verify-code"], [class*="ds-verify"]')) return true;
      const t = document.body ? String(document.body.innerText || '') : '';
      // 2026-12-30 小米 MiMo 未登录落地页只有「立即登录 / 未登录」，旧判据全不命中 →
      // 被误报 dom_changed 让用户反复改选择器。补齐这两个文案（真站快照比对其余 7 站零命中）。
      if (/忘记密码|立即注册|验证码登录|使用\\s*apple\\s*账号登录|立即登录|未登录/.test(t)) return true;
    } catch (e) { /* 拿不到就按非登录页处理，靠上面的 item 过滤兜底 */ }
    return false;
  };
  const needRelogin = looksLikeLoginPage();
  let diag = null;
  let diagText = '';
  try { diag = C.describeSidebar(document) || null; } catch (e) { diagText = '侧栏体检失败: ' + String((e && e.message) || e); }
  const readMsgs = () => { try { return C.extractMessages(document, siteKey); } catch (e) { return []; } };
  const countContainers = () => {
    try {
      return Math.min(999, document.querySelectorAll('[class*="ds-message"], [data-message-role], [class*="message"]').length);
    } catch (e) { return -1; }
  };
  const hasUserMsg = (arr) => Array.isArray(arr) && arr.some((m) => m && m.role === 'user');
  /**
   * 滚顶补抽必须把所有「真能滚」的消息祖先都推到 0。
   * 2026-11-19 老逻辑只取 document.querySelector 命中的第一个锚点：
   * 命中侧栏/外层 wrapper 或拿到 overflow:auto 但 scrollHeight==clientHeight 的假容器时，
   * scrollTop=0 什么也不会发生，首条 user 依旧没挂上，坏文件就被当成功导出。
   */
  const messageScrollRoots = () => {
    var anchors = [];
    try {
      var preferred = document.querySelectorAll('[class*="ds-message"], [data-message-role]');
      for (var pi = 0; pi < preferred.length; pi += 1) anchors.push(preferred[pi]);
    } catch (e) { /* 没精确锚点就退回泛指 */ }
    if (!anchors.length) {
      try {
        var fallback = document.querySelector('[class*="message"]');
        if (fallback) anchors.push(fallback);
      } catch (e) { /* 没有锚点就返回空，调用方按现状判 missing-user */ }
    }
    var roots = [];
    for (var ai = 0; ai < anchors.length; ai += 1) {
      var sc = C.findScrollAncestor ? C.findScrollAncestor(anchors[ai]) : null;
      if (!sc || roots.indexOf(sc) !== -1) continue;
      var sh = Number(sc.scrollHeight || 0);
      var ch = Number(sc.clientHeight || 0);
      if (sh > ch + 4) roots.push(sc);
    }
    return roots;
  };
  const scrollChatToTop = () => {
    var roots = messageScrollRoots();
    if (!roots.length) {
      try {
        var el = document.querySelector('[class*="ds-message"], [data-message-role], [class*="message"]');
        var sc = el && C.findScrollAncestor ? C.findScrollAncestor(el) : null;
        if (sc) roots = [sc];
      } catch (e) { /* 滚不动就按现状判 missing-user */ }
    }
    for (var ri = 0; ri < roots.length; ri += 1) {
      try { roots[ri].scrollTop = 0; } catch (e) { /* 单个容器失败不影响其它容器 */ }
    }
    return roots.length;
  };
  const chats = [];
  /**
   * 把「滚到顶部后抽到的前段」和「原本抽到的后段」按重叠拼起来。
   *
   * 为什么需要：DeepSeek 正文是虚拟列表，打开会话时停在底部，最顶上那条根本没渲染。
   * 滚到顶后新抽到的是前段，但底部又可能被卸载，所以两段都不能丢——靠尾部/头部的内容重叠对齐。
   */
  const mergeOverlap = (head, tail) => {
    if (!head.length) return tail;
    if (!tail.length) return head;
    let best = 0;
    const most = Math.min(head.length, tail.length);
    for (let k = most; k >= 1; k -= 1) {
      let same = true;
      for (let j = 0; j < k; j += 1) {
        const a = head[head.length - k + j];
        const b = tail[j];
        if (a.role !== b.role || a.text !== b.text) { same = false; break; }
      }
      if (same) { best = k; break; }
    }
    return head.concat(tail.slice(best));
  };
  const steps = [];
  let prevSig = C.signature(readMsgs());
  // 双轨跳过键：旧内容指纹（迁移前兼容）+ 新 <会话ID>.md 文件名（文件系统即账本）。
  // 命中就跳过继续往下找（不是停下），这是「采集能往前推进」的关键。
  const skipContentSet = new Set();
  const skipIdSet = new Set();
  for (const k of ${JSON.stringify(skipKeys)}) {
    if (k.endsWith('.md')) skipIdSet.add(k.slice(0, -3));
    else skipContentSet.add(k);
  }
  const idFromUrl = (u) => {
    try {
      const patterns = [
        /(?:^|\\/)a\\/chat\\/s\\/([0-9a-fA-F-]{8,})/,
        /(?:^|\\/)chat\\/([0-9]{8,})/,
        /(?:^|\\/)search\\/([0-9]{8,})/,
        /[?&]chat(?:id)?=([0-9a-zA-Z_-]{8,})/,
      ];
      for (const re of patterns) {
        const m = re.exec(String(u || ''));
        if (m && m[1]) return m[1];
      }
      return '';
    } catch (e) { return ''; }
  };
  const seenKeys = new Set();
  const seenIds = new Set();
  const detailUrls = [];
  const maxNew = ${maxChats};
  const maxAttempts = ${maxAttempts};
  // 补齐历史靠游标分批推进：sweep 每批把上一批的 nextStart 传回来，从这里接着扫。
  // 定时轮/手动轮恒传 0（顶部优先，新的在最上面）。游标是「本次脚本内的扫描起点」，
  // 不是持久化的位置状态：每批重新发现 items、重新对账，避开旧版持久 cursor 撞 200 上限的死锁。
  // 稳定键游标：上一批回传的 cursorKey 在本次 items 里按 itemKey 重新定位。
  // 认得出 → 从它的下一条继续（虚拟列表条数变了也不会指错条目）；
  // 认不出（列表重排/条目滚出）→ 退回数字 startAt；两者都没有 → 0 从顶部重扫。
  // 文件系统账本（skipKeys）在页面内逐条去重，回退重扫不会重复入库，只是多走几步。
  const START_KEY = ${JSON.stringify(input.startKey ?? '')};
  let startAt = Math.min(${startAt}, items.length);
  if (START_KEY) {
    let found = -1;
    for (let k = 0; k < items.length; k += 1) {
      if (itemKey(items[k]) === START_KEY) { found = k; break; }
    }
    startAt = found >= 0 ? found + 1 : 0;
  }
  let attempts = 0;
  let skipped = 0;
  let nextStart = startAt;
  // 触底 = 循环自然走完；中途 break（到步数/到条数上限）一律算「没扫完」，下批从 nextStart 接着来
  let reachedEnd = true;
  for (let i = startAt; i < items.length; i += 1) {
    if (needRelogin) { nextStart = i; reachedEnd = false; break; }
    if (attempts >= maxAttempts || chats.length >= maxNew) { nextStart = i; reachedEnd = false; break; }
    const label = items[i].label;
    const wanted = itemKey(items[i]);
    // 滚动发现阶段可能已把旧节点卸载：点之前重新取活元素，找不到才退回原节点（并如实记 no-element）
    const live = collectItems().find((it) => itemKey(it) === wanted || String(it.label || '') === label);
    const el = clickTarget(live ? live.el : items[i].el);
    const urlBefore = location.href;
    let msgs = [];
    let why = '';
    let capturedDetail = false;
    try {
      if (!el || typeof el.click !== 'function') {
        why = 'no-element';
      } else if (siteKey === 'chatglm') {
        // 智谱两阶段：本窗只捕获详情 URL，绝不导航（导航会杀本脚本 context）。
        // 主进程随后在页面外 loadURL(gdetail) 抽正文，故这里 msgs=0 不代表失败。
        const before = DETAIL_URLS.length;
        el.click();
        // window.open hook 是同步的；给 React handler 一个事件循环，兼容异步 dispatch 的站点
        for (let w = 0; w < 6 && DETAIL_URLS.length === before; w += 1) await sleep(100);
        const captured = DETAIL_URLS[before] || '';
        if (captured) {
          detailUrls.push(captured);
          capturedDetail = true;
        } else {
          why = 'click-no-nav';
        }
      } else {
        el.click();
        // 三态判：URL 变了要额外给 settle 期；只等"签名变化"会把"跳了但没正文"误当"没跳转"
        const SETTLE_MS = 800;
        const CONTENT_WAIT_MS = 2500;
        const deadline = Date.now() + ${waitMs};
        let urlChangedAt = 0;
        while (Date.now() < deadline) {
          await sleep(300);
          if (location.href !== urlBefore && !urlChangedAt) urlChangedAt = Date.now();
          msgs = readMsgs();
          const sig = C.signature(msgs);
          if (urlChangedAt) {
            const settled = Date.now() - urlChangedAt >= SETTLE_MS;
            if (msgs.length && settled && (!prevSig || sig !== prevSig)) break;
            if (Date.now() - urlChangedAt >= CONTENT_WAIT_MS) break;
          } else if (msgs.length && sig !== prevSig) {
            break;
          }
        }
        // 跳转了但正文为空：再给一轮宽限（路由比渲染快是常态，别把慢当成坏）
        if (!msgs.length && location.href !== urlBefore) {
          const d2 = Date.now() + ${graceMs};
          while (Date.now() < d2) {
            await sleep(400);
            msgs = readMsgs();
            if (msgs.length) break;
          }
        }
        if (!msgs.length) why = location.href === urlBefore ? 'click-no-nav' : 'nav-no-content';
      }
    } catch (e) {
      why = 'error:' + String((e && e.message) || e);
    }
    steps.push({
      title: label,
      urlBefore: urlBefore,
      urlAfter: capturedDetail ? String(detailUrls[detailUrls.length - 1]) : location.href,
      msgs: msgs.length,
      containers: countContainers(),
      why: why,
    });
    if (capturedDetail) { attempts += 1; nextStart = i + 1; continue; }
    if (!msgs.length) { attempts += 1; nextStart = i + 1; continue; }
    /**
     * 首条不是用户 → 顶部几乎肯定还没渲染（虚拟列表停在底部）。
     *
     * 2026-11-19 实测：3 轮以上的长会话稳定丢第一条用户提问，1 轮的短会话完整；
     * 且 core.js 里早就有 findScrollAncestor（注释写着"不滚动就永远只能导到眼前这十几条"），
     * 但无头驱动一次都没调用过。修法：滚到顶、等一帧渲染、再抽一次，两段重叠合并。
     * 抽不到绝不按现状导出：那正是 2026-11-19 8 份「只有助手」坏文件的入口。
     * 现在记 missing-user 并跳过，文件不动，下一轮继续补；好文件也绝不会被坏版本覆盖。
     */
    // 首条不是 user 就补抽：哪怕后面有 user，也说明顶部那条提问还没挂上（2026-11-19 的截图就是这个形态）。
    if (!msgs.length || msgs[0].role !== 'user') {
      try {
        var roots = scrollChatToTop();
        if (roots > 0) {
          // 滚顶后虚拟列表要重新挂载，一次固定 sleep 可能早于渲染；轮询到认出 user 或预算用尽。
          var headDeadline = Date.now() + ${USER_RETRY_MS};
          do {
            await sleep(${USER_POLL_MS});
            // 虚拟列表重挂可能把 scrollTop 又推回去；每轮重新压到顶部再抽。
            scrollChatToTop();
            var head = readMsgs();
            if (head.length) {
              msgs = mergeOverlap(head, msgs);
              if (hasUserMsg(msgs)) break;
            }
          } while (Date.now() < headDeadline);
        }
      } catch (e) { /* 滚不动继续走硬校验：下面会如实记 missing-user，不落坏文件 */ }
    }
    // 硬校验：没有用户提问的 md 一律不落盘。旧逻辑"补抽失败也导出"正是坏文件反复出现的入口。
    if (!hasUserMsg(msgs)) {
      why = 'missing-user';
      steps[steps.length - 1].why = why;
      steps[steps.length - 1].msgs = msgs.length;
      attempts += 1;
      nextStart = i + 1;
      continue;
    }
    attempts += 1;
    const sig2 = C.signature(msgs);
    prevSig = sig2;
    nextStart = i + 1;
    // 内容键只能抽完正文才知道，所以「跳过已采」必须发生在这里：命中就继续往下一条，而不是停下
    const key2 = C.contentKey(siteKey, sig2);
    const chatId = idFromUrl(location.href);
    if (skipContentSet.has(key2) || skipIdSet.has(chatId) || seenKeys.has(key2) || (chatId && seenIds.has(chatId))) {
      skipped += 1; continue;
    }
    seenKeys.add(key2);
    if (chatId) seenIds.add(chatId);
    const siteMeta = (C.SITES || []).find((s) => s.key === siteKey) || {};
    const plain = msgs.map((m) => ({ role: m.role, text: m.text }));
    chats.push({
      title: label,
      id: chatId,
      url: location.href,
      path: location.pathname,
      messages: plain,
      key: key2,
      sig: sig2,
      markdown: C.formatMarkdown({
        site: siteKey,
        siteLabel: siteMeta.label || siteKey,
        url: location.href,
        title: label,
        exportedAt: Date.now(),
        messages: plain,
      }),
    });
  }
  // 一条都没抽到才抓快照：正常轮不能往盘上写几百 KB 的 HTML
  // 智谱捕获模式 chats=0 是预期（正文留给主进程在详情页抽），此时不写列表页快照。
  let debug = null;
  if (chats.length === 0 && detailUrls.length === 0) {
    try {
      // 2026-11-29 事故：整页 outerHTML 一上来就砍到 30 万字符，Kimi 的侧栏「对话」整块落在截断之后，
      // 快照里只剩访客导航 → 被误判成「没登录」。现在先单拍侧栏（体积小、必然完整），再拼整页兜底。
      const sideEl = document.querySelector('aside, [class*="sidebar"], [class*="sider"]');
      const side = sideEl ? String(sideEl.outerHTML || '') : '';
      const full = document.documentElement ? String(document.documentElement.outerHTML || '') : '';
      const html = side
        ? '<!-- sidebar: ' + side.length + ' chars -->\\n' + side
          + '\\n<!-- full page: ' + full.length + ' chars -->\\n' + full
        : full;
      debug = {
        url: location.href,
        title: String(document.title || ''),
        visibility: String(document.visibilityState || ''),
        html: html.slice(0, ${SNAPSHOT_MAX_CHARS}),
      };
    } catch (e) { debug = null; }
  }
  // 登录页一个都不点：此时「没扫完」是真的，不能让调用方把 reachedEnd=true 当成「历史已补齐」
  if (needRelogin) { nextStart = 0; reachedEnd = false; }
  // cursorKey = 下一批起点的稳定键；触底（nextStart 落在末尾之后）时留空，sweep 据此收工。
  // 与 nextStart 同源（都指「下一条待处理项」），但稳定键跨批重载不漂移。
  const cursorKey = (nextStart >= 0 && nextStart < items.length) ? itemKey(items[nextStart]) : '';
  return { items: titles, diag: diag, diagText: diagText, chats: chats, steps: steps, detailUrls: detailUrls, needRelogin: needRelogin, loginWall: (typeof C.detectLoginWall === 'function' ? C.detectLoginWall() : null), sidebarMode: (typeof C.sidebarMode === 'function' ? C.sidebarMode(siteKey) : 'generic'), nextStart: nextStart, cursorKey: cursorKey, attempts: attempts, skipped: skipped, reachedEnd: reachedEnd, debug: debug };
})()`;
}

/**
 * 智谱详情 URL 的域白名单：只允许会话详情页所在的 chatglm 域。
 * 捕获到的 URL 来自站点自己的 window.open，但主进程 loadURL 前必须再核一次——
 * 绝不因为「站点点了」就把任意 URL 交给隐藏窗打开（2026-11-19 外链事故的同款风险）。
 */
export function isAllowedDetailUrl(site: string, url: string): boolean {
  if (site !== 'chatglm') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (u.hostname !== 'chatglm.cn' && u.hostname !== 'original.chatglm.cn') return false;
    return u.pathname.startsWith('/main/gdetail/');
  } catch { return false; }
}

/**
 * 详情页正文抽取脚本（注入到已 loadURL 的 gdetail 页）。
 * 与侧栏驱动分开：这边没有会话切换，只需 core.js 抽正文 → 组 markdown → 回传。
 * 抽不到时带一份 DOM 快照回来，供下一轮精修选择器（不猜、不臆造）。
 */
export function buildDetailExtractScript(input: {
  siteKey: string;
  title: string;
}): string {
  const siteKey = input.siteKey;
  const title = String(input.title || '').slice(0, 200);
  return `(async () => {
  const C = globalThis.WebchatExporterCore;
  if (!C) return { messages: [], debug: null, error: 'core.js 未注入' };
  const msgs = (typeof C.extractMessages === 'function' ? C.extractMessages(document, ${JSON.stringify(siteKey)}) : [])
    .map((m) => ({ role: String(m.role || ''), text: String(m.text || '') }))
    .filter((m) => m.text.trim());
  let debug = null;
  if (!msgs.length) {
    try {
      const full = document.documentElement ? String(document.documentElement.outerHTML || '') : '';
      debug = { url: location.href, title: String(document.title || ''), visibility: String(document.visibilityState || ''), html: full.slice(0, ${SNAPSHOT_MAX_CHARS}) };
    } catch (e) { debug = null; }
  }
  const sig = msgs.length ? C.signature(msgs) : '';
  const key = msgs.length ? C.contentKey(${JSON.stringify(siteKey)}, sig) : '';
  const siteMeta = (C.SITES || []).find((s) => s.key === ${JSON.stringify(siteKey)}) || {};
  const plain = msgs.map((m) => ({ role: m.role, text: m.text }));
  const markdown = msgs.length ? C.formatMarkdown({
    site: ${JSON.stringify(siteKey)},
    siteLabel: siteMeta.label || siteKey,
    url: location.href,
    title: ${JSON.stringify(title)},
    exportedAt: Date.now(),
    messages: plain,
  }) : '';
  return { messages: plain, sig, key, markdown, url: location.href, path: location.pathname, debug, error: null };
})()`;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function parseDiag(raw: unknown): SidebarDiag | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const groups = Array.isArray(o.groups)
    ? o.groups.slice(0, 5).map((g) => {
      const x = (g && typeof g === 'object' ? g : {}) as Record<string, unknown>;
      return { cls: String(x.cls ?? ''), count: num(x.count), sample: String(x.sample ?? '') };
    })
    : [];
  const anchors = Array.isArray(o.anchors)
    ? o.anchors.slice(0, 5).map((a) => {
      const x = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
      return { href: String(x.href ?? ''), text: String(x.text ?? '') };
    })
    : [];
  return {
    semantic: num(o.semantic),
    groupRows: num(o.groupRows),
    groups,
    anchors,
    messageAreaRows: num(o.messageAreaRows),
  };
}

function parseSteps(raw: unknown): DriverStep[] {
  if (!Array.isArray(raw)) return [];
  const out: DriverStep[] = [];
  for (const s of raw) {
    if (!s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    out.push({
      title: typeof o.title === 'string' ? o.title : '',
      urlBefore: typeof o.urlBefore === 'string' ? o.urlBefore : '',
      urlAfter: typeof o.urlAfter === 'string' ? o.urlAfter : '',
      msgs: num(o.msgs),
      containers: num(o.containers),
      why: typeof o.why === 'string' ? o.why : '',
    });
  }
  return out;
}

function parseSnapshot(raw: unknown): PageSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const html = typeof o.html === 'string' ? o.html : '';
  if (!html) return null;
  return {
    url: typeof o.url === 'string' ? o.url : '',
    title: typeof o.title === 'string' ? o.title : '',
    visibility: typeof o.visibility === 'string' ? o.visibility : '',
    html: html.slice(0, SNAPSHOT_MAX_CHARS),
  };
}

/** 解析页面回传结果；结构不对就当没拿到（不猜、不伪造空结果） */
export function parseDriverResult(raw: unknown): DriverResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const items = Array.isArray(src.items) ? src.items.filter((x): x is string => typeof x === 'string') : [];
  const chats: DriverChat[] = [];
  if (Array.isArray(src.chats)) {
    for (const c of src.chats) {
      const o = c as Record<string, unknown>;
      if (typeof o?.title !== 'string' || typeof o?.key !== 'string' || !o.key) continue;
      // 正文必须真的存在：空正文导出等于往库里塞空记忆（与插件「不产出空文件」同一条纪律）
      if (typeof o.markdown !== 'string' || !o.markdown.trim()) continue;
      const messages = Array.isArray(o.messages)
        ? o.messages
          .map((m) => m as Record<string, unknown>)
          .filter((m) => typeof m?.role === 'string' && typeof m?.text === 'string')
          .map((m) => ({ role: m.role as string, text: m.text as string }))
        : [];
      if (messages.length === 0) continue;
      // 第二道闸：即使页面驱动漏判，也不让「只有助手」的会话回传到落盘层。
      if (!messages.some((m) => m.role === 'user') || !/^##\s*用户\s*$/m.test(o.markdown)) continue;
      const url = typeof o.url === 'string' ? o.url : '';
      // ID 是落盘主键：页面已给就用页面值，缺了就从 URL 现提；两者都没有才留空（退化为标题键）。
      const id = sanitizeConversationId(
        typeof o.id === 'string' && o.id.trim() ? o.id.trim() : (conversationIdFromUrl(url) ?? ''),
      );
      chats.push({
        title: o.title,
        id,
        url,
        path: typeof o.path === 'string' ? o.path : '',
        messages,
        key: o.key,
        sig: typeof o.sig === 'string' ? o.sig : '',
        markdown: o.markdown,
      });
    }
  }
  return {
    items,
    diag: parseDiag(src.diag),
    diagText: typeof src.diagText === 'string' ? src.diagText : '',
    chats,
    steps: parseSteps(src.steps),
    detailUrls: Array.isArray(src.detailUrls)
      ? src.detailUrls.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u))
      : [],
    needRelogin: src.needRelogin === true,
    loginWall: typeof src.loginWall === 'string' && src.loginWall ? src.loginWall : null,
    sidebarMode: src.sidebarMode === 'selector' || src.sidebarMode === 'unadapted' ? src.sidebarMode : 'generic',
    nextStart: num(src.nextStart),
    cursorKey: typeof src.cursorKey === 'string' ? src.cursorKey : '',
    attempts: num(src.attempts),
    skipped: num(src.skipped),
    reachedEnd: src.reachedEnd === true,
    debug: parseSnapshot(src.debug),
  };
}

/** 侧栏体检 → 一句人话（UI 的说明列只有一行位置，不铺 JSON） */
export function formatDiag(diag: SidebarDiag | null, diagText = ''): string {
  if (!diag) return diagText || '没有侧栏体检数据';
  const parts = [
    `语义条目 ${diag.semantic}`,
    `同类成组 ${diag.groupRows}`,
    `正文区行 ${diag.messageAreaRows}`,
  ];
  if (diag.anchors.length > 0) parts.push(`首个锚点 ${diag.anchors[0].href || '(无 href)'}`);
  return parts.join(' / ');
}

/** 把逐条失败原因压成一句（区分「没跳转」和「跳了没正文」是这轮排查的关键） */
export function summarizeSteps(steps: DriverStep[]): string {
  const failed = steps.filter((s) => s.why);
  if (steps.length === 0) return '本轮一条会话都没点到（侧栏条目为 0 或全部超上限）';
  if (failed.length === 0) return '点开的会话都拿到了正文，但没有一条通过入库校验';
  const noNav = failed.filter((s) => s.why === 'click-no-nav').length;
  const noContent = failed.filter((s) => s.why === 'nav-no-content').length;
  const noEl = failed.filter((s) => s.why === 'no-element').length;
  const missingUser = failed.filter((s) => s.why === 'missing-user').length;
  const errs = failed.filter((s) => s.why.startsWith('error:')).length;
  if (missingUser === failed.length) return `点了 ${failed.length} 条，滚顶后仍没认出用户提问；本轮不落坏文件，下一轮继续重试`;
  if (noNav === failed.length) return `点了 ${failed.length} 条，地址都没变（点了但页面没切换，侧栏条目可能不是会话链接）`;
  if (noContent === failed.length) {
    const c = steps[0]?.containers ?? 0;
    return `点了 ${failed.length} 条，地址跳过去了但正文一条都没读到（页面疑似消息容器 ${c} 个）`;
  }
  const bits: string[] = [];
  if (noNav) bits.push(`${noNav} 条点了没跳转`);
  if (noContent) bits.push(`${noContent} 条跳过去没读到正文`);
  if (noEl) bits.push(`${noEl} 条拿不到可点元素`);
  if (missingUser) bits.push(`${missingUser} 条没认出用户提问`);
  if (errs) bits.push(`${errs} 条报错`);
  return `点了 ${failed.length} 条：${bits.join('、')}`;
}

/** 去重：只保留这一轮真正要导的（已采过 / 本轮内重复都剔掉） */
export function pickNewChats(chats: DriverChat[], doneKeys: Record<string, number>): DriverChat[] {
  const out: DriverChat[] = [];
  const seen = new Set<string>();
  for (const c of chats) {
    // 判「在不在账里」不能看值真假：时间戳为 0 也是采过（真值判断会让边界值重采）
    if (Object.prototype.hasOwnProperty.call(doneKeys, c.key) || seen.has(c.key)) continue;
    seen.add(c.key);
    out.push(c);
  }
  return out;
}

/** 判定单站结果：这条判据决定 UI 上显示「正常」还是「要重新登录」 */
export function judgeSite(
  site: string,
  parsed: DriverResult | null,
  exported: number,
  error?: string,
): SiteRoundResult {
  if (error) return { site, status: 'error', scanned: 0, exported: 0, reason: error };
  if (!parsed) return { site, status: 'error', scanned: 0, exported: 0, reason: '页面没有回传可解析结果' };
  const scanned = parsed.items.length;
  const diagText = formatDiag(parsed.diag, parsed.diagText);
  if (parsed.needRelogin) {
    // 登录页优先于一切：这一轮刻意零点击，绝不能报成「页面结构变了」让人去改选择器
    return {
      site, status: 'need_relogin', scanned, exported: 0,
      reason: `当前是登录/找回密码页，没有会话列表，本轮没有点击任何条目。请点上方「重新登录」在该站点登录一次。体检：${diagText}`,
    };
  }
  if (scanned === 0) {
    // 0 条不是一种故障：靠 sidebarMode 分清「未适配 / 没有会话 / 结构变了 / 未登录」，
    // 否则全被报成「请重新登录」，用户登录八次也修不好一个选择器问题。
    if (parsed.sidebarMode === 'unadapted') {
      return {
        site, status: 'dom_changed', scanned: 0, exported: 0,
        reason: `该站点还没适配侧栏「会话行」选择器（只声明了 strictSidebar，没有 sidebarItemSelector）；如果这是你新增的自定义站，在该站表单里补一行「会话行选择器」即可。本轮零点击、不再用通用路硬点。体检：${diagText}`,
      };
    }
    if (parsed.sidebarMode === 'selector') {
      const rows = parsed.diag?.semantic ?? 0;
      return rows > 0
        ? {
          site, status: 'dom_changed', scanned: 0, exported: 0,
          reason: `侧栏行选择器一条都没命中，但侧栏里有 ${rows} 个可点条目 —— 页面结构可能又变了。体检：${diagText}`,
        }
        : {
          site, status: 'no_new', scanned: 0, exported: 0,
          reason: '侧栏没有可点条目（站点行选择器已生效，0 条命中）：该站当前没有历史会话',
        };
    }
    // 侧栏一条都没有 + 也没抽到消息 = 最可能是未登录（登录页没有侧栏）
    return {
      site, status: 'need_relogin', scanned: 0, exported: 0,
      reason: `侧栏未识别到会话，可能未登录或侧栏被折叠。体检：${diagText}`,
    };
  }
  if (parsed.chats.length === 0) {
    // 空尾批：起点已落在侧栏末尾之后，循环一次都没走（attempts=0）且确认扫到底 —— 这是「扫完了这批没新东西」，
    // 不是「页面结构变了」。2026-12-01 文心一言实证：末批 startAt=items.length=38 循环零次、attempts=0，
    // judgeSite 旧逻辑直接落 dom_changed，表格同时显示「跳过 120」和「结构变了」，用户反复修都修不好。
    if (parsed.attempts === 0 && parsed.reachedEnd) {
      return {
        site, status: 'no_new', scanned, exported: 0,
        reason: `侧栏 ${scanned} 条已全部走到，本批没有需要点开的条目（补齐历史已扫到底）`,
      };
    }
    // 抽到了正文但全被去重命中 = 正常（这一区间没有新会话），绝不能报成「页面结构变了」：
    // 侧栏最新几条采过之后，每轮都会走到这里，误报会让人去改本来没坏的选择器。
    if (parsed.skipped > 0 && parsed.attempts > 0) {
      return {
        site, status: 'no_new', scanned, exported: 0,
        reason: parsed.reachedEnd
          ? `点开 ${parsed.attempts} 条，${parsed.skipped} 条已在账里（没有新会话，不是页面问题）`
          : `从第 ${parsed.nextStart + 1} 条起继续扫：已点开 ${parsed.attempts} 条、${parsed.skipped} 条在账里，侧栏还有 ${Math.max(0, scanned - parsed.nextStart)} 条没走到（补齐历史会接着往下）`,
      };
    }
    return {
      site, status: 'dom_changed', scanned, exported: 0,
      reason: `识别到 ${scanned} 条会话，${summarizeSteps(parsed.steps)}。体检：${diagText}`,
    };
  }
  return { site, status: exported > 0 ? 'exported' : 'no_new', scanned, exported };
}
