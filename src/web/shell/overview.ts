// 壳层「概览」数据条（批次48 S2）：只从真实链路取值，逐项标明来源与失败原因。
//
// 数据源：
//   · 内核账本 getHomeFeed(getKernelStorage()) —— 累计记忆 / 累计动作（审计条数）/ 近 1h 调用 / 冲突标记
//   · home server /api/health —— 后端可达性（HTTP 状态）
//   · 本机会话标记 hasActiveSession() —— 是否登录（只读布尔）
//   · llm:billing —— 需要会话；非桌面壳/未登录/未初始化一律给原因，不显示编造余额
//
// 绝不在此处做「近似值」：任一来源失败就保留该字段的失败原因，不拿 0 冒充成功读数。

import { homeBaseUrl } from '../backend.ts';
import { hasActiveSession } from '../Home/crossTabAuth.ts';
import { getHomeFeed, emptySync, type HomeRecentMemory } from '../Home/coreHome.ts';
import { emptyLayerGraph, type LayerGraph } from '../Home/layerGraph.ts';
import type { RawHomeFeed } from '../../home/dashboard.ts';
import { getKernelStorage } from '../kernel.ts';
import { currentSessionId } from '../shared/session.ts';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { loadL0Write } from './statusbar.ts';
import type { Gain } from '../../types/agentOnboard.ts';
import type { HomeFacts, HomeRecallRow, HomeStrataCount } from '../Home/coreHome.ts';
import type { AuditRecord } from '../../core/memagent/types.ts';
import { refineQueueState, refineQueueAvailable, type RefineQueueView } from '../params/refineQueue.ts';
import { hostLlmAvailable, type LlmEngineView } from '../hostLlm.ts';
import { getDataRoot } from '../memory/dataRoot.ts';
import { humanErrorText } from '../shared/kernelLoad.tsx';
import { computeSavedPct } from '../shared/savedPct.ts';
import type { McpWireState } from '../../agentOnboard/mcpClients.ts';
import type { SystemUsageSnapshot } from '../../shared/systemUsage.ts';
import { coreListConflicts } from '../../core/memagent/conflict.ts';

export interface OverviewHealth {
  status: 'ok' | 'down';
  detail: string;
  checkedAt: number;
}

export interface OverviewBilling {
  /** ok = 拿到了真实视图；unavailable = 有明确原因（未登录/非桌面壳/未初始化） */
  status: 'ok' | 'unavailable';
  detail: string;
  /** 视图中 vendor_live 的引擎数 / 总引擎数；仅 status=ok 时有值 */
  live?: number;
  total?: number;
}

/** 最近审计一行（UTC+08:00 时钟 + 动作 + 人话摘要，均来自内核审计账本） */
export interface OverviewAuditRow {
  t: string;
  action: string;
  memo: string;
}

export interface OverviewRecentAudits {
  ok: boolean;
  rows: OverviewAuditRow[];
  /** 全量审计行数（提示「查看全部」口径）；读不到为 0 */
  total: number;
  error: string | null;
}

/** 冲突裁决页同源队列（不是记忆主表 conflict_id 原始计数） */
export interface OverviewConflictQueue {
  ok: boolean;
  count: number | null;
  error: string | null;
}

/** 今日概览（UTC+08:00 今日起内核审计实算；四类真实计数，读不到给原因不冒充 0） */
export interface OverviewTodayPanel {
  ok: boolean;
  /** 今日入库成功（write 且 dedup≠filtered） */
  write: number;
  /** 今日召回 */
  recall: number;
  /** 今日分支嫁接 */
  graft: number;
  /** 今日被质量门拦下（write 且 dedup=filtered） */
  filtered: number;
  error: string | null;
}

/** TOKEN 节省率（今日召回真实省量 ÷（省量 + 注入）；sparkline 取近 N 次 payload） */
export interface OverviewTokenPanel {
  ok: boolean;
  /** 今日省量占「省量 + 注入」的比例（0–100）；无今日召回或旧账无省量字段为 null（未采样） */
  savedPct: number | null;
  /** 今日召回次数 */
  recallCount: number;
  /** 今日召回累计真实省量 token（只累加带 saved_tokens 的采样记录） */
  savedTokens: number;
  /** 近 N 次召回 payload_tokens 序列（倒序取末尾，供 sparkline 画真实曲线） */
  series: number[];
  error: string | null;
}

/** 补炼队列面板（主进程真队列；非桌面壳诚实不可用） */
export interface OverviewRefinePanel {
  ok: boolean;
  /** 桌面壳内可探主进程（含「没加载/不可用」的网关实况）；浏览器 = false */
  available: boolean;
  view: RefineQueueView | null;
  error: string | null;
}

/** MCP 客户端接入面板（主进程读本机配置；非桌面壳诚实不可用） */
export interface OverviewMcpRow {
  id: string;
  name: string;
  state: McpWireState;
  label: string;
  detail: string;
  /** 客户端应用内把本服务标成已禁用（显式 true 才有）；T3 首页据此显示「客户端已关闭」 */
  disabled?: boolean;
}

export interface OverviewMcpPanel {
  ok: boolean;
  available: boolean;
  endpoint: string | null;
  clients: OverviewMcpRow[];
  error: string | null;
  /** 这次是「瞬时没读到」（桥往返被渲染层长任务挤掉），不是配置缺失：
   *  首页不据此立刻下「开关状态未知」的结论，等下一次 12 秒复核。 */
  transient?: boolean;
}

/** 引擎延迟排行（llm:config 引擎 lastLatencyMs；未拨测 = null，不编造） */
export interface OverviewEngineRow {
  name: string;
  model: string;
  latencyMs: number | null;
}

export interface OverviewEnginePanel {
  ok: boolean;
  available: boolean;
  engines: OverviewEngineRow[];
  error: string | null;
}

/** 运行状态卡的系统遥测（主进程 system:usage；浏览器或失败时 ok=false + 原因） */
export type OverviewSystemUsage = SystemUsageSnapshot;

/** 数据根（dataRoot:get）；非桌面壳诚实不可用 */
export interface OverviewDataRoot {
  available: boolean;
  root: string | null;
  error: string | null;
}

/** L0 写密钥锁状态（只读，绝不解锁/持有密钥）。available=false = 读不到，页面不得猜成「已解锁」或「未解锁」。 */
export interface OverviewL0Write {
  available: boolean;
  unlocked: boolean;
  detail: string | null;
  /**
   * true = 只是启动冷启时探针超时（内核首次装载账本/探针尚未就绪），后台仍会重试；
   * 页面按「暂不可读」静默处理，不弹「重读」打扰用户（2026-11-22 用户要求）。
   */
  transient?: boolean;
}

export interface OverviewSnapshot {
  loadedAt: number;
  /** host = 桌面壳经 IPC 读主进程账本；browser = 浏览器内存账本（非本机库） */
  kernelMode: 'host' | 'browser';
  storageError: string | null;
  /** 首页常驻「写密钥未解锁」提示的真源：只要 available 且未解锁就显示，不依赖近 30 分钟是否有写入被拒 */
  l0Write?: OverviewL0Write;
  gains: Gain[];
  /** 异常速览（真实账本派生；概览页编号洞察用） */
  raw: RawHomeFeed;
  /** 待回传条数（sync.wired=false 的诚实标注） */
  pendingSync: number;
  health: OverviewHealth;
  session: boolean;
  billing: OverviewBilling;
  /** 同一次账本读取得到的数值快照；读不到时 null（概览页统计卡直接显示真实数字） */
  facts: HomeFacts | null;
  /** 同一次账本读取的同步真值（wired=false = 同步中枢未接入，不冒充已同步） */
  sync?: { lastReconcileAt: number; pendingSync: number; wired: boolean };
  /** 批次55：同一次账本读取派生的 L0–L6 计数，供层级刻度直接复用；读不到时 null */
  strata: HomeStrataCount[] | null;
  /** 近 1 小时最近 8 条真实召回（首页召回表；读不到时为空） */
  recentRecalls?: HomeRecallRow[];
  /** 最近入库的真实记忆（记忆助手「最近记住了什么」用；读不到时为空） */
  recentMemories?: HomeRecentMemory[];
  /** 冲突裁决页同源队列；读不到时 ok=false，不拿 raw conflict_id 冒充 */
  conflictQueue?: OverviewConflictQueue;
  /** 批次57-B：层级图谱 / 效果证据四卡（来自 getHomeFeed，同一次账本读取） */
  effectGains: Gain[];
  graph: LayerGraph;
  /** 批次57-B：以下面板各自独立取数，任一失败只影响自身面板 */
  recentAudits: OverviewRecentAudits;
  /** 批次57-C：今日概览 / TOKEN 节省率（同一份全量审计实算，与 recentAudits 同源一次读取） */
  today: OverviewTodayPanel;
  token: OverviewTokenPanel;
  refine: OverviewRefinePanel;
  mcp: OverviewMcpPanel;
  engines: OverviewEnginePanel;
  dataRoot: OverviewDataRoot;
  /** 整机 CPU / 内存实时采样；老快照或浏览器模式可缺省（卡片显示未取数） */
  systemUsage?: OverviewSystemUsage;
}

interface RawBillingEngine {
  provenance?: string;
}

interface McpClientRaw {
  id: string;
  name: string;
  state: McpWireState;
  installed: boolean;
  displayPath: string | null;
  /** 客户端应用内的「已禁用」标记（显式 true 才有）；T3 首页状态卡据此判开关，不只看 state */
  disabled?: boolean;
}

interface McpScanReply {
  endpoint: string;
  clients: McpClientRaw[];
}

const MCP_STATE_LABEL: Record<string, string> = {
  wired: '已接入',
  missing_auth: '缺令牌',
  missing_entry: '未配置',
  conflict: '冲突',
  invalid: '无法解析',
  no_config: '无配置',
  manual: '需手工',
};

function describeError(e: unknown): string {
  return humanErrorText(e);
}

/** UTC+08:00 时钟（审计 ts 是 epoch；用户可见时间统一本地时区） */
function fmtClock(ts: number): string {
  const d = new Date(ts + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function asRecord(detail: unknown): Record<string, unknown> {
  return (detail && typeof detail === 'object' ? detail : {}) as Record<string, unknown>;
}

/** 把一条审计翻译成人话摘要（recall 命中数 / write 结果 / 其余取 detail 关键字段，绝不编造） */
export function auditMemo(a: AuditRecord): string {
  const d = asRecord(a.detail);
  switch (a.action) {
    case 'recall': {
      const hits = String(d.hits ?? 0);
      const q = typeof d.query === 'string' && d.query ? ` · ${d.query.slice(0, 24)}` : '';
      return `命中 ${hits}${q}`;
    }
    case 'write': {
      if (typeof d.error === 'string' && d.error) return d.error;
      if (d.action === 'filtered_l0_to_l1') return `质量门拦下${typeof d.code === 'string' && d.code ? ` · ${d.code}` : ''}`;
      if (d.dedup === 'grafted') return '入库成功 · 分支嫁接';
      return '入库成功';
    }
    case 'graft': {
      const layer = typeof d.layer === 'string' && d.layer ? ` · ${d.layer}` : '';
      return `分支嫁接到已有记忆${layer}`;
    }
    case 'log_view': {
      const layer = typeof d.layer === 'string' && d.layer ? d.layer : '日志';
      const form = typeof d.form === 'string' && d.form ? ` · ${d.form}` : '';
      return `${layer} 查看${form}`;
    }
    case 'l0_auth_fail':
      return typeof d.reason === 'string' && d.reason ? `L0 授权失败 · ${d.reason}` : 'L0 授权失败';
    case 'personal_memory': {
      const op = typeof d.op === 'string' && d.op ? d.op : '个人记忆操作';
      return `个人记忆 · ${op}`;
    }
    case 'agent_probe': {
      const rate = typeof d.connectivityRate === 'number' ? `${d.connectivityRate}%` : '连通率未记录';
      const circuit = typeof d.circuit === 'string' ? d.circuit : '熔断状态未记录';
      const latency = typeof d.avgLatencyMs === 'number' ? `${d.avgLatencyMs}ms` : '延迟未记录';
      return `连通 ${rate} · ${circuit} · ${latency}`;
    }
    case 'mcp_timing': {
      const total = typeof d.total_ms === 'number' ? d.total_ms : null;
      const gate = typeof d.gate_ms === 'number' ? d.gate_ms : null;
      const tool = typeof d.tool_ms === 'number' ? d.tool_ms : null;
      return total == null
        ? 'MCP 耗时未记录'
        : `总 ${total}ms（门禁 ${gate ?? '未记录'} / 工具 ${tool ?? '未记录'}）`;
    }
    case 'mode_dispatch': {
      const applied = typeof d.applied_mode === 'string' ? d.applied_mode : (typeof d.mode === 'string' ? d.mode : '模式未记录');
      const scene = typeof d.scene === 'string' ? ` · ${d.scene}` : '';
      return `分流 ${applied}${scene}`;
    }
    case 'security_change': {
      const op = typeof d.op === 'string' ? d.op : '';
      const label: Record<string, string> = {
        l0_write_unlock_member: 'L0 写密钥解锁（成员）',
        l0_setup: 'L0 密钥初始化',
        l0_change_password: 'L0 管理密码修改',
      };
      return label[op] ?? (op ? `安全变更 · ${op}` : '安全变更');
    }
    case 'schedule_run': {
      const task = typeof d.task === 'string' ? d.task : '定时任务';
      const status = typeof d.status === 'string' ? d.status : '状态未记录';
      const ms = typeof d.duration_ms === 'number' ? ` · ${d.duration_ms}ms` : '';
      return `${task} · ${status}${ms}`;
    }
    case 'dispatch_config_fallback': {
      const src = typeof d.source === 'string' ? d.source : '分流配置';
      return `${src} · 回落默认`;
    }
    case 'mcp_call': {
      const tool = typeof d.tool === 'string' ? d.tool : 'MCP 工具';
      return `${tool}${d.first_call === true ? ' · 首调' : ''}`;
    }
    case 'gc': {
      const n = typeof d.freshness_updated === 'number' ? d.freshness_updated : null;
      return n == null ? '记忆清理' : `记忆清理 · 更新 ${n} 条`;
    }
    case 'llm_fallback':
      return `${String(d.reason ?? '?')}（${String(d.code ?? '?')}）`;
    default: {
      const parts: string[] = [];
      for (const k of ['project_id', 'mem_id', 'model', 'engine', 'source']) {
        const v = d[k];
        if (typeof v === 'string' && v) parts.push(v);
      }
      return parts.length ? parts.slice(0, 2).join(' · ') : '账本无明细字段';
    }
  }
}

/**
 * 健康探测超时（2026-12-05）：旧值 3000ms 在 ONNX 召回 / collector 扫描造成的 CPU 尖峰期
 * 实测被拖到 3.8–4.7s → F5 一次探测必红。提到 8000ms 覆盖观测尖峰：
 * 服务真离线时 fetch 立即 ECONNREFUSED，不等满 8s；只有「服务在但主进程忙」才会等到响应。
 */
export const HEALTH_PROBE_TIMEOUT_MS = 8000;

export async function probeHealth(
  base: string = homeBaseUrl(),
  timeoutMs: number = HEALTH_PROBE_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
): Promise<OverviewHealth> {
  if (!base) return { status: 'down', detail: '未配置 home 后端地址', checkedAt: Date.now() };
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const r = await fetchImpl(`${base}/api/health`, { signal: ctrl?.signal });
    return {
      status: r.ok ? 'ok' : 'down',
      detail: `HTTP ${r.status}${r.ok ? '' : '（后端未就绪）'}`,
      checkedAt: Date.now(),
    };
  } catch (e) {
    return { status: 'down', detail: `不可达：${describeError(e)}`, checkedAt: Date.now() };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeBilling(session: boolean): Promise<OverviewBilling> {
  if (hostCapability() === 'none') return { status: 'unavailable', detail: '非桌面壳：无 llm:billing 通道' };
  if (!session) return { status: 'unavailable', detail: '需登录后查询（余额视图按会话鉴权）' };
  try {
    // 统一走宿主调用：桌面壳主 frame 与中心区 iframe 都能拿到真实结果
    const r = await hostCall<{ ok: boolean; engines?: unknown[]; error?: string }>(
      'llm:billing',
      [{ force: false }, currentSessionId()],
    );
    if (!r?.ok) return { status: 'unavailable', detail: `查询失败：${r?.error ?? '未知原因'}` };
    const engines = (r.engines ?? []) as RawBillingEngine[];
    const live = engines.filter((e) => e.provenance === 'vendor_live').length;
    return {
      status: 'ok',
      detail: live === 0 ? '无可查余额引擎（未配置或厂商无接口）' : `${live} 个引擎厂商实时可查`,
      live,
      total: engines.length,
    };
  } catch (e) {
    return { status: 'unavailable', detail: `查询异常：${describeError(e)}` };
  }
}

/** UTC+08:00 今日起点（epoch ms）：审计 ts 是 epoch，用户口径统一东八区 */
function todayStartUtc8(): number {
  const nowUtc8 = new Date(Date.now() + 8 * 3600_000);
  return Date.UTC(nowUtc8.getUTCFullYear(), nowUtc8.getUTCMonth(), nowUtc8.getUTCDate()) - 8 * 3600_000;
}

/** 一次全量审计读取，同口径派生三块面板（最近审计 / 今日概览 / TOKEN 节省率），任一失败共用同一原因 */
async function loadAuditPanels(recentLimit: number): Promise<{
  recent: OverviewRecentAudits;
  today: OverviewTodayPanel;
  token: OverviewTokenPanel;
}> {
  const emptyRecent: OverviewRecentAudits = { ok: false, rows: [], total: 0, error: null };
  const emptyToday: OverviewTodayPanel = { ok: false, write: 0, recall: 0, graft: 0, filtered: 0, error: null };
  const emptyToken: OverviewTokenPanel = { ok: false, savedPct: null, recallCount: 0, savedTokens: 0, series: [], error: null };
  try {
    const audits = await getKernelStorage().queryAudit({});
    const dayStart = todayStartUtc8();
    const isToday = (a: AuditRecord) => typeof a.ts === 'number' && a.ts >= dayStart;
    const recallToday = audits.filter((a) => a.action === 'recall' && isToday(a));
    const writeRec = audits.filter((a) => a.action === 'write' && isToday(a));
    // 质量门拦下的写入 detail.action='filtered_l0_to_l1'（qualityGate.filteredAuditDetail）；其余 write = 入库成功
    const today: OverviewTodayPanel = {
      ok: true,
      write: writeRec.filter((a) => asRecord(a.detail).action !== 'filtered_l0_to_l1').length,
      recall: recallToday.length,
      graft: audits.filter((a) => a.action === 'graft' && isToday(a)).length,
      filtered: writeRec.filter((a) => asRecord(a.detail).action === 'filtered_l0_to_l1').length,
      error: null,
    };
    // TOKEN 节省率：今日召回真实省量 ÷（省量 + 注入），与成本节省同源；旧账无省量字段 → 未采样。
    // sparkline 仍取今日召回倒序 payload_tokens（真实序列，用于看注入量走势）。
    const payloads = recallToday
      .map((a) => Number(asRecord(a.detail).payload_tokens))
      .filter((n) => Number.isFinite(n) && n >= 0);
    const series = [...payloads].reverse().slice(-12);
    let sampledSaved = 0;
    let sampledInjected = 0;
    let samples = 0;
    for (const a of recallToday) {
      const d = asRecord(a.detail);
      const saved = Number(d.saved_tokens);
      const injected = Number(d.injected_tokens ?? d.payload_tokens);
      if (Number.isFinite(saved) && saved >= 0 && Number.isFinite(injected) && injected >= 0) {
        samples++;
        sampledSaved += saved;
        sampledInjected += injected;
      }
    }
    const savedPct = samples > 0 ? computeSavedPct(sampledSaved, sampledInjected) : null;
    const savedTokens = Math.round(sampledSaved);
    const token: OverviewTokenPanel = {
      ok: true,
      savedPct,
      recallCount: recallToday.length,
      savedTokens,
      series,
      error: null,
    };
    const rows = audits.slice(-recentLimit).reverse().map((a) => ({
      t: typeof a.ts === 'number' ? fmtClock(a.ts) : '无时间戳',
      action: a.action,
      memo: auditMemo(a),
    }));
    const recent: OverviewRecentAudits = { ok: true, rows, total: audits.length, error: null };
    return { recent, today, token };
  } catch (e) {
    const reason = `账本读不到：${describeError(e)}`;
    emptyRecent.error = reason;
    emptyToday.error = reason;
    emptyToken.error = reason;
    return { recent: emptyRecent, today: emptyToday, token: emptyToken };
  }
}

/** 补炼队列：主进程真队列（refine:state）；非桌面壳诚实不可用 */
async function loadRefinePanel(): Promise<OverviewRefinePanel> {
  if (!refineQueueAvailable()) {
    return { ok: false, available: false, view: null, error: '非桌面壳：补炼队列由主进程维护，浏览器模式没有它' };
  }
  const r = await refineQueueState();
  return { ok: r.ok, available: true, view: r.view, error: r.error };
}

/** MCP 接入：主进程读本机客户端配置（mcp:clients）；非桌面壳诚实不可用。
 *  T3 起导出：首页 12 秒轻量轮询只复核这一路，不整页重读账本。 */
export async function loadMcpPanel(sid: string | null): Promise<OverviewMcpPanel> {
  if (hostCapability() === 'none') {
    return { ok: false, available: false, endpoint: null, clients: [], error: '非桌面壳：无法读取本机 MCP 客户端配置' };
  }
  try {
    // fast=true：首页卡只看配置面，跳过 tasklist 与逐客户端实测探活（接管耗时最坏数秒的同步/网络操作）。
    const r = await hostCall<McpScanReply>('mcp:clients', [sid, { fast: true }]);
    const clients = (r.clients ?? [])
      .filter((c) => c.installed !== false)
      .map((c) => ({
        id: c.id,
        name: c.name,
        state: c.state,
        label: MCP_STATE_LABEL[c.state] ?? c.state,
        detail: c.displayPath ?? '',
        ...(c.disabled === true ? { disabled: true } : {}),
      }));
    return { ok: true, available: true, endpoint: r.endpoint ?? null, clients, error: null };
  } catch (e) {
    // 2026-12-06 实测：`宿主桥不可达` 的真实成因几乎都是渲染层主线程被长任务占住
    // （bridge p50 38ms / p90 7.6s / p99 34s，同刻主进程 ipc 仅 0–45ms），不是配置读不到。
    // 这一路单独标成 transient，让首页等下一轮复核，别把「MCP 开关」直接抹成未知。
    const raw = describeError(e);
    const timeout = /宿主桥不可达|超时|timeout|timed out/i.test(raw);
    return {
      ok: false, available: true, endpoint: null, clients: [],
      error: timeout ? '本机界面忙，这次没读到（稍后自动重试）' : `读取本机配置失败：${raw}`,
      transient: timeout,
    };
  }
}

/** 引擎延迟排行：llm:config 各引擎 lastLatencyMs（未拨测 = null，不编造） */
async function loadEnginePanel(sid: string | null): Promise<OverviewEnginePanel> {
  if (!hostLlmAvailable()) {
    return { ok: false, available: false, engines: [], error: '非桌面壳：无 llm:config 通道' };
  }
  try {
    const r = await hostCall<{ ok: boolean; engines?: LlmEngineView[]; error?: string }>(
      'llm:config',
      [sid],
    );
    if (!r.ok || !Array.isArray(r.engines)) {
      return { ok: false, available: true, engines: [], error: r.error ?? '主进程未返回引擎列表' };
    }
    const rows = r.engines.map((e) => ({
      name: e.name || e.id,
      model: e.model,
      latencyMs: typeof e.lastLatencyMs === 'number' ? e.lastLatencyMs : null,
    }));
    return { ok: true, available: true, engines: rows, error: null };
  } catch (e) {
    return { ok: false, available: true, engines: [], error: describeError(e) };
  }
}

/** 系统遥测：主进程只读采样；非桌面壳/失败一律 ok:false + 原因，不补 0。 */
export async function loadSystemUsage(): Promise<OverviewSystemUsage> {
  const empty = (error: string): OverviewSystemUsage => ({
    ok: false, checkedAt: Date.now(), cpuPct: null, memUsedBytes: null, memTotalBytes: null, memPct: null, error,
  });
  if (hostCapability() === 'none') return empty('非桌面壳：无 system:usage 通道');
  try {
    const r = await hostCall<SystemUsageSnapshot>('system:usage', []);
    if (!r || typeof r !== 'object') return empty('主进程未返回系统遥测');
    return r;
  } catch (e) {
    return empty(`系统遥测读取失败：${describeError(e)}`);
  }
}

/** 数据根：dataRoot:get 真目录；非桌面壳诚实不可用 */
async function loadDataRoot(): Promise<OverviewDataRoot> {
  if (hostCapability() === 'none') {
    return { available: false, root: null, error: '非桌面壳：无数据根' };
  }
  const r = await getDataRoot();
  return r.ok ? { available: true, root: r.info.root, error: null } : { available: true, root: null, error: r.error };
}

/** 写锁探针的等待上限：它只决定首页 L0 红条，不该拖住整页读数。
 *  浏览器同源 iframe 若无父窗口桥，内核写锁三级降级 + pending 计数会串行吃满多次 3s 探测窗口，
 *  整页会长时间停在「正在读取…」；超时即按「读不到」如实降级，其余面板照常渲染。 */
const L0_WRITE_PROBE_TIMEOUT_MS = 2500;

async function loadL0WriteBounded(): Promise<Awaited<ReturnType<typeof loadL0Write>>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timedOut = new Promise<Awaited<ReturnType<typeof loadL0Write>>>((resolve) => {
    timer = setTimeout(
      () => resolve({ status: 'unavailable', detail: '写锁状态读取超时（不阻塞首页其它读数）' }),
      L0_WRITE_PROBE_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([loadL0Write(), timedOut]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 冲突裁决页同源队列：与「冲突裁决」页共用 coreListConflicts，避免两处口径漂移。 */
async function loadConflictQueue(): Promise<OverviewConflictQueue> {
  try {
    const pairs = await coreListConflicts(getKernelStorage());
    return { ok: true, count: pairs.length, error: null };
  } catch (e) {
    return { ok: false, count: null, error: describeError(e) };
  }
}

/** 真实加载：所有来源并行，任一失败都只影响自身字段，不影响其它读数 */
export async function loadOverview(): Promise<OverviewSnapshot> {
  const session = hasActiveSession();
  const sid = currentSessionId();
  const [
    feed,
    health,
    billing,
    auditPanels,
    refine,
    mcp,
    engines,
    dataRoot,
    l0WriteGuard,
    conflictQueue,
    systemUsage,
  ] = await Promise.all([
    getHomeFeed(getKernelStorage()).catch((e) => ({
      raw: { gains: [], anomalies: [], activeMemories: [], todos: [] } as RawHomeFeed,
      sync: emptySync(),
      graph: emptyLayerGraph(),
      effectGains: [] as Gain[],
      storageError: describeError(e),
      facts: null as HomeFacts | null,
      strata: null as HomeStrataCount[] | null,
      recentRecalls: [] as HomeRecallRow[],
      recentMemories: [] as HomeRecentMemory[],
    })),
    probeHealth(),
    probeBilling(session),
    loadAuditPanels(8),
    loadRefinePanel(),
    loadMcpPanel(sid),
    loadEnginePanel(sid),
    loadDataRoot(),
    loadL0WriteBounded(),
    loadConflictQueue(),
    loadSystemUsage(),
  ]);

  const f = feed as typeof feed & {
    storageError?: string | null;
    graph?: LayerGraph | null;
    effectGains?: Gain[];
    facts?: HomeFacts | null;
    strata?: HomeStrataCount[] | null;
    sync?: { lastReconcileAt?: number; pendingSync?: number; wired?: boolean };
    recentRecalls?: HomeRecallRow[];
    recentMemories?: HomeRecentMemory[];
  };
  return {
    loadedAt: Date.now(),
    kernelMode: hostCapability() === 'none' ? 'browser' : 'host',
    storageError: f.storageError ?? null,
    gains: (f.raw.gains ?? []) as Gain[],
    effectGains: f.effectGains ?? [],
    graph: f.graph ?? emptyLayerGraph(),
    raw: f.raw,
    pendingSync: f.sync?.pendingSync ?? 0,
    health,
    session,
    billing,
    facts: f.facts ?? null,
    strata: f.strata ?? null,
    sync: {
      lastReconcileAt: f.sync?.lastReconcileAt ?? 0,
      pendingSync: f.sync?.pendingSync ?? 0,
      wired: f.sync?.wired === true,
    },
    recentRecalls: f.recentRecalls ?? [],
    // 记忆标题属于账本内容：未登录不下发到快照，避免只靠 UI 遮挡。
    recentMemories: session ? f.recentMemories ?? [] : [],
    conflictQueue,
    recentAudits: auditPanels.recent,
    today: auditPanels.today,
    token: auditPanels.token,
    refine,
    mcp,
    engines,
    dataRoot,
    systemUsage,
    // 写锁只认 shared/l0WriteState（内核 getWriteStatus）—— 成员也读得到；
    // 不再从 requireAdmin 的 l0Status 里取，否则成员会被误报「读不到写锁」。
    l0Write: l0WriteGuard.status === 'ok'
      ? { available: true, unlocked: l0WriteGuard.view.unlocked, detail: null }
      : {
        available: false,
        unlocked: false,
        detail: 'detail' in l0WriteGuard ? l0WriteGuard.detail : null,
        // 仅「超时」属于启动期的暂态：不当作告警，页面静默后台重试
        transient: ('detail' in l0WriteGuard ? String(l0WriteGuard.detail ?? '') : '').includes('超时'),
      },
  };
}
