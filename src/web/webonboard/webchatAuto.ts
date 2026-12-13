// AI 助手接入页 ·「会话自动采集」卡的渲染层桥（2026-11-19 自参数页迁入；页面 2026-12-13 更名）
//
// 语义边界：页面只显示主进程回执的真值（本轮结果 / 下次时间 / 是否在跑），
// 不在渲染层推断「站点登录有没有过期」——那只能由真跑一轮才知道。
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { getStoredSessionId } from '../Home/crossTabAuth.ts';

export type AutoSiteStatus = 'exported' | 'no_new' | 'need_relogin' | 'dom_changed' | 'error' | 'skipped';

/** 状态枚举的中文名（唯一来源；页面不许自己再写一套） */
export const AUTO_STATUS_LABEL: Record<AutoSiteStatus, string> = {
  exported: '已导出',
  no_new: '无新增',
  need_relogin: '需要重新登录',
  dom_changed: '页面结构变了',
  error: '失败',
  skipped: '已跳过',
};

/** 用户自定义站点（设置页新增/删除用；内置 7 站不在这里） */
export interface AutoCustomSite {
  key: string;
  label: string;
  entryUrl: string;
  hosts: string[];
  sidebarSelector?: string;
  userSelector?: string;
  assistantSelector?: string;
}

export interface AutoConfigView {
  enabled: boolean;
  intervalMinutes: number;
  /** 定时轮每轮最多收几条新的（已采过的不占名额） */
  perRound: number;
  sites: string[];
  /** 自定义站点定义；老配置没有这个字段时按空数组处理 */
  customSites?: AutoCustomSite[];
}

export interface AutoSiteResult {
  site: string;
  status: AutoSiteStatus;
  scanned: number;
  /** 已在册（导出目录里已有同名文件）而跳过的条数 */
  skipped?: number;
  exported: number;
  /** 点开后没认出用户提问、未落盘的条数；硬校验拒绝坏文件，下一轮自动重试 */
  missing?: number;
  reason?: string;
  /** 补齐历史：侧栏是否已扫到底（主进程回执真值，view() 已透传） */
  reachedEnd?: boolean;
}

export interface AutoRoundView {
  at: number;
  trigger: 'timer' | 'manual' | 'startup' | 'sweep';
  results: AutoSiteResult[];
}

export interface AutoStateView {
  ok: boolean;
  error?: string;
  config: AutoConfigView;
  running: boolean;
  lastRound: AutoRoundView | null;
  nextAt: number | null;
  loginWindows: string[];
  sites: Array<{ key: string; label: string }>;
  blocked: string;
  /** 站点最近一次重新登录时间；晚于 lastRound.at 的 need_relogin 已被处理，计数剔除 */
  relogins: Record<string, number>;
  /** 当前任务（种类 + 逐站进度）；没有任务为 null。UI 只按它在唯一一个按钮上显示进行中文案 */
  activity?: AutoActivityView | null;
  /** 兼容字段：等价于 activity.kind==='repair' 的进度 */
  repairProgress: RepairProgressView | null;
  /** 上一次一键修复的存档；没修过为 null */
  lastRepair?: AutoRepairRecordView | null;
}

/** 当前任务：kind 决定「哪个按钮显示进行中」，done/total/site 决定显示几分之几 */
export interface AutoActivityView {
  kind: 'round' | 'sweep' | 'repair' | 'login';
  startedAt: number;
  done: number;
  total: number;
  site: string | null;
}

/** 上一次一键修复的存档：修复可能 1 秒结束，没有它用户就无从核对刚才做了什么 */
export interface AutoRepairRecordView {
  at: number;
  sites: string[];
  fixed: number;
  stillFailed: number;
  unadapted: number;
  durationMs: number;
}

/** 任务种类 → 中文动词（唯一真源：按钮文案、状态条、提示都读它） */
export const ACTIVITY_VERB: Record<AutoActivityView['kind'], string> = {
  round: '采集',
  sweep: '补齐历史',
  repair: '修复异常',
  login: '登录后补采',
};

/** 毫秒 → 人话时长：不足 1 分钟报秒（向上取整，1 秒也如实说 1 秒，不显示 0 秒） */
export function fmtDuration(ms: number): string {
  const sec = Math.max(1, Math.ceil(Math.max(0, ms) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分`;
}

/**
 * 「正在干什么」一整行：任务名 + 几分之几 + 当前站 + 已用时。
 * 用户原话「不知道是否在修复」就是缺这一行——只有布尔 running 时，UI 只能写「正在采集」。
 */
export function activityText(
  a: AutoActivityView | null | undefined,
  labelOf: (key: string) => string,
  now: number,
): string {
  if (!a) return '';
  const verb = ACTIVITY_VERB[a.kind] ?? '处理';
  // done = 已完成站数，正在处理的是第 done+1 站；不写「第 0 站」这种唬人的序号
  const step = Math.min(a.done + 1, a.total);
  const where = a.site ? ` ·${labelOf(a.site)}` : '';
  const elapsed = fmtDuration(now - a.startedAt);
  return `${verb} · 第 ${step}/${a.total} 站${where} · 已 ${elapsed}`;
}

/**
 * 「上次修复」一整行：查了几站（列出站名）、修好几站、仍异常几站、用时。
 * 修复只重采异常站，整轮常常 1 秒结束；没有这行，用户只会看到「点完什么都没发生」。
 */
export function repairRecordText(
  r: AutoRepairRecordView | null | undefined,
  labelOf: (key: string) => string,
): string {
  if (!r) return '';
  const names = r.sites.length > 0 ? `（${r.sites.map(labelOf).join('、')}）` : '';
  return `检查 ${r.sites.length} 站${names} · 修好 ${r.fixed} · 仍异常 ${r.stillFailed} · 用时 ${fmtDuration(r.durationMs)}`;
}

/** 一键修复进度：done/total 逐站推进，activeSite 是当前正在真重采的站点 */
export interface RepairProgressView {
  done: number;
  total: number;
  activeSite: string;
  status: string;
}

/** 失败站点摘要（页面摘要卡与卡片明细共用；只带主进程真值，不推断原因） */
export interface AutoFailureBrief {
  site: string;
  label: string;
  status: AutoSiteStatus;
  reason: string;
  advice: string;
}

/**
 * 失败态的中文处理建议（唯一真源；页面与卡片共用）。
 * 只按主进程已经给出的 reason 归类，不编造未给出的原因；所有动作都在本页有真实按钮。
 */
export function failureAdvice(status: AutoSiteStatus, reason: string): string {
  // 「未适配」不是登录问题：重登一百次也不会多一条会话，必须说清楚是等适配
  if (reason.includes('还没适配侧栏')) {
    return '该站点还没适配「会话行」选择器（不是登录问题，重新登录也没用）：已禁止用通用路硬点，免得点进功能页。等适配后启用。';
  }
  if (status === 'dom_changed') {
    return reason.includes('地址都没变')
      ? '页面结构变了：点过会话但页面没切换（侧栏条目可能不是会话链接）。先点「打开登录窗」确认登录态，再点「立即采一轮」；仍失败在「采集站点」取消勾选该站点，等适配后再启用。'
      : '页面结构变了：先点该站点「打开登录窗」重新登录，再点「立即采一轮」；仍失败看下方本轮明细的诊断。';
  }
  if (reason.includes('页面执行失败') || reason.includes('WebFrame')) {
    return '隐藏页面在脚本执行前被关闭：点「立即采一轮」重试；仍失败在「采集站点」取消勾选该站点，等适配后再启用。';
  }
  if (reason.includes('接收端未就绪')) {
    return '本机接收端未就绪：确认桌面端仍在运行、导出目录可写，再点「立即采一轮」。';
  }
  if (reason.includes('入口地址')) {
    return '该站点没有配置入口地址：在上方「采集站点」里取消勾选它。';
  }
  if (reason.includes('导出失败')) {
    return '导出落盘失败：检查导出目录权限与剩余空间，再点「补齐历史会话」。';
  }
  return '按上面的原因处理后点「立即采一轮」；连续失败看下方本轮明细与动作日志。';
}

export interface AutoResult {
  ok: boolean;
  state: AutoStateView | null;
  error: string | null;
  /** true=上一轮还在跑，本次动作没有真正启动（不是「做了没效果」） */
  busy?: boolean;
}

export interface AutoPatch {
  enabled?: boolean;
  intervalMinutes?: number;
  perRound?: number;
  sites?: string[];
  /** 整份替换自定义站点列表（null 表示清空）；删除站也走这里 */
  customSites?: AutoCustomSite[];
}

export function webchatAutoAvailable(): boolean {
  const cap = hostCapability();
  return cap === 'native' || cap === 'bridge';
}

const NO_HOST = '当前不是桌面宿主环境：自动采集要起隐藏浏览器并写进本机接收端，浏览器模式没有它';

function toResult(r: AutoStateView | null | undefined, action: string): AutoResult {
  if (!r) return { ok: false, state: null, error: `${action}：主进程没有回执（宿主桥可能不可用）` };
  if (r.ok !== true) {
    // 失败回执可能只有 { ok:false, error }（未授权 / 接收端未就绪 / 采集抛错），根本没有 config。
    // 把它当 state 交给组件会让 `config.sites` 直接崩在渲染里——失败时宁可不更新状态。
    const looksLikeState = r.config && Array.isArray(r.config.sites);
    return { ok: false, state: looksLikeState ? r : null, error: r.error ?? `${action}失败` };
  }
  return { ok: true, state: r, error: null };
}

async function call(
  method: 'webchatAuto:state' | 'webchatAuto:set' | 'webchatAuto:run' | 'webchatAuto:sweep', args: unknown[], action: string,
): Promise<AutoResult> {
  if (!webchatAutoAvailable()) return { ok: false, state: null, error: NO_HOST };
  try {
    const raw = await hostCall<AutoStateView & { state?: AutoStateView; busy?: boolean }>(method, [...args, getStoredSessionId()]);
    // run 的回执是 {ok, summary, state}：真值在 state 里，summary 只用于账本
    const view = (raw && typeof raw === 'object' && 'state' in raw && raw.state) ? raw.state : raw;
    return { ...toResult(view as AutoStateView, action), busy: raw?.busy === true };
  } catch (e) {
    return { ok: false, state: null, error: String((e as Error)?.message ?? e) };
  }
}

export const webchatAutoState = (): Promise<AutoResult> => call('webchatAuto:state', [], '读取自动采集状态');
export const webchatAutoSet = (patch: AutoPatch): Promise<AutoResult> => call('webchatAuto:set', [patch], '保存自动采集设置');
export const webchatAutoRun = (): Promise<AutoResult> => call('webchatAuto:run', [], '立即采一轮');
/**
 * 补齐历史（现语义：全量对账同步）：每批都从侧栏顶部发现会话，与导出目录里的 <会话ID>.md 做差集。
 * 没有游标、没有「上次停在第几条」，删掉某个 md 文件后点它就能把那条重新采回来。
 */
export const webchatAutoSweep = (): Promise<AutoResult> => call('webchatAuto:sweep', [], '补齐历史');

export interface RepairIssuesResult extends AutoResult {
  fixed: number;
  stillFailed: number;
  sites: string[];
}

/**
 * 一键修复异常：主进程对每个异常站点真重采一轮，只有新采到的结果才能换掉旧异常。
 * 不弹确认、不铺长解释；回执的 state 才是真值，fixed/stillFailed 只用于按钮态与回显。
 * 仍失败的站点如实保留在 state 里，页面不自己抹状态。
 */
export async function webchatAutoRepairIssues(): Promise<RepairIssuesResult> {
  if (!webchatAutoAvailable()) {
    return { ok: false, state: null, error: NO_HOST, fixed: 0, stillFailed: 0, sites: [] };
  }
  try {
    const raw = await hostCall<{
      ok: boolean; error?: string; busy?: boolean;
      fixed?: number; stillFailed?: number; sites?: string[]; state?: AutoStateView;
    }>('webchatAuto:clearIssues', [getStoredSessionId()]);
    const view = (raw?.state ?? raw) as AutoStateView;
    const r = toResult(view, '一键修复异常');
    return {
      ...r, busy: raw?.busy === true, error: r.error ?? raw?.error ?? null,
      fixed: raw?.fixed ?? 0, stillFailed: raw?.stillFailed ?? 0, sites: raw?.sites ?? [],
    };
  } catch (e) {
    return { ok: false, state: null, error: String((e as Error)?.message ?? e), fixed: 0, stillFailed: 0, sites: [] };
  }
}

/** 打开登录窗口（可见窗口，用户自己登；登录态落在该站点的持久 partition 里） */
export async function webchatAutoLogin(site: string): Promise<{ ok: boolean; error?: string }> {
  if (!webchatAutoAvailable()) return { ok: false, error: NO_HOST };
  try {
    return await hostCall<{ ok: boolean; error?: string }>('webchatAuto:login', [site, getStoredSessionId()]);
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}

/** 网页对话导出目录：路径只从主进程读，渲染层不硬编码、不猜 */
export interface ExportDirView {
  ok: boolean;
  dir?: string;
  pluginDir?: string | null;
  aligned?: boolean | null;
  error?: string;
}

export async function webchatExportDir(): Promise<ExportDirView> {
  if (!webchatAutoAvailable()) return { ok: false, error: NO_HOST };
  try {
    return await hostCall<ExportDirView>('chatExports:get', []);
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}

/** 在系统文件管理器里打开当前导出目录 */
export async function webchatExportOpen(): Promise<{ ok: boolean; path?: string; error?: string }> {
  if (!webchatAutoAvailable()) return { ok: false, error: NO_HOST };
  try {
    return await hostCall<{ ok: boolean; path?: string; error?: string }>('chatExports:open', []);
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}

/** 弹系统目录选择框改导出目录；取消 = 现状不变 */
export async function webchatExportSet(): Promise<{ ok: boolean; dir?: string; canceled?: boolean; error?: string }> {
  if (!webchatAutoAvailable()) return { ok: false, error: NO_HOST };
  try {
    return await hostCall<{ ok: boolean; dir?: string; canceled?: boolean; error?: string }>('chatExports:set', []);
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}
