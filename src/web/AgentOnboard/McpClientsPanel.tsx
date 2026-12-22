// MCP 客户端接入面板（批次15 建 / 批次21 交互收敛 / 批次23 一键适配全部 + 逐客户端接通指引；
// 批次48 起 1:1 对齐设计真源 stratum-a-full.html 的 af-panel + af-table 六列版式）。
// 把「🧠 提示行 + 四段折叠明细」推广到所有已接入 Agent。
// 状态来自主进程读取本机配置与安装痕迹（mcp:clients）；只显示本机真实检出的客户端，
// 未安装的不占位。片段/一键写入需管理员（主进程二次校验）。
// 无法自动写入的客户端不再只显示「未连通/需配置」：按客户端给出设置菜单/配置文件/条目名/端点与修复步骤。
// 浏览器模式（无宿主桥）如实降级：只说明无法扫描，绝不伪造「已接入」或客户端列表。
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { MCP_CLIENT_HEADER_NAME, MCP_ENDPOINT, impliedTransport, specOfMcpClient, type McpWireState } from '../../agentOnboard/mcpClients.ts';
import type { BadgeClass } from '../../types/agentOnboard.ts';
import { currentSessionId, useSessionContext } from '../shared/session.ts';
import { MCP_MANUAL_HINT, MCP_SWITCH_POLL_MS } from '../shared/mcpSwitch.ts';
import { listMcpPending, markMcpPending, subscribeMcpPending } from '../shared/mcpPending.ts';

interface ClientRow {
  id: string;
  name: string;
  badge: BadgeClass;
  format: string;
  writable: boolean;
  displayPath: string | null;
  installed: boolean;
  /** config=配置文件真存在；marker=只剩安装痕迹目录（可能已卸载/残留） */
  installEvidence?: 'config' | 'app' | 'marker' | 'none';
  state: McpWireState;
  hasAuth: boolean;
  /** 条目承载方式：stdio=配置里只有启动命令（令牌零维护）/ http=令牌抄在配置里（轮换需重写） */
  transport?: 'http' | 'stdio';
  /** 2026-11-18 实测连通：真调一次 tools/list 的结果（无令牌可读时缺省 → UI 说「实测 —」并说明原因） */
  live?: {
    ok: boolean; status: number; tools?: number; error?: string; at: number; ms?: number;
    /** 用的是哪份令牌：config=该客户端配置 / host=宿主（继承客户端）/ current=现役令牌（=片段里那份） */
    via?: 'config' | 'host' | 'current';
  };
  /** 配置文件真实 mtime/大小（仅文件存在时有值）：用于配置时间与漂移指纹 */
  configMtime?: number;
  configSize?: number;
  /** 令牌与当前 mcp-token.txt 的关系；stale=配置里的令牌已失效（401） */
  tokenState?: 'live' | 'stale' | 'unknown';
  /** 批次41-X：配置里是否带显式身份头；false = 已接入但缺身份头（可点「补身份头」） */
  hasClientId?: boolean;
  /** 条目里实际读到、但与本客户端 id 不符的身份头值（2026-11-28） */
  foundClientId?: string;
  /** 配置含 BOM/注释/尾逗号，读取已无损规范化；一键接入会写回干净 JSON（无需手工改） */
  repairable?: boolean;
  /** 客户端应用内把本服务标成已禁用（显式 true 才有）；T3 接入页据此显示「客户端已关闭」 */
  disabled?: boolean;
  /** 客户端软件当前是否在运行（T6）；仅桌面客户端有值，CLI 无值 → 不显示 */
  running?: boolean;
  foundUrl?: string;
  rulesHint: string;
  note?: string;
  error?: string;
}

interface ScanReply {
  endpoint: string;
  home?: string;
  scannedAt?: number;
  clients: ClientRow[];
  /** 实测连通汇总：服务端自身的探测结果 + 探了几个、几个不通 */
  live?: {
    at: number; checked: number; failed: number;
    server?: { ok: boolean; status: number; tools?: number; error?: string; at: number };
  };
}

interface WireReply {
  ok: boolean;
  changed?: boolean;
  path?: string;
  backupPath?: string;
  /** 一键接入时自动修复了配置格式（BOM/注释/尾逗号）并固化写回 */
  repaired?: boolean;
  error?: string;
}

/** 真实观测事件：只记录实际扫描/写入/状态变化，写入本机 localStorage，不用演示值填充。 */
export interface McpHistoryEvent {
  at: number;
  kind: 'diagnostic' | 'write' | 'pending' | 'drift';
  status: 'ok' | 'warn' | 'bad';
  code: string;
  label: string;
}

/** 页面摘要条只读这些真值（全部来自 mcp:clients 回执；未扫描 = null，不用 0 冒充） */
export interface McpSummary {
  available: boolean;
  endpoint: string;
  scannedAt: number | null;
  liveAt: number | null;
  /** 清单内客户端（有配置/程序证据，不含仅痕迹） */
  installed: number;
  /** 本机真实检出（含仅安装痕迹） */
  detected: number;
  wired: number;
  missingAuth: number;
  /** 需手工：manual + missing_entry + no_config */
  manual: number;
  readFailed: number;
  stopped: number;
  traceOnly: number;
  uninstalled: number;
  pending: number;
  pendingDetail: string;
  conflict: number;
  invalid: number;
  failed: number;
  checked: number;
  passed: number;
  serverOk: boolean | null;
  serverStatus: number | null;
  serverTools: number | null;
  scanError: string;
  history: McpHistoryEvent[];
  drift: string[];
}

const STATE_LABEL: Record<McpWireState, { text: string; cls: string }> = {
  wired: { text: '已接入', cls: 'ok' },
  missing_auth: { text: '缺令牌（调用会 401）', cls: 'warn' },
  missing_entry: { text: '未配置本服务', cls: '' },
  conflict: { text: '冲突：同名条目指向其它端点', cls: 'bad' },
  invalid: { text: '配置无法解析', cls: 'bad' },
  no_config: { text: '无配置文件（可新建）', cls: '' },
  manual: { text: '需手工添加', cls: '' },
};

/** 表格状态列的短文案（完整语义在 title 与详情折叠里，不丢信息） */
const STATE_BADGE: Record<McpWireState, string> = {
  wired: '已接入',
  missing_auth: '缺令牌',
  missing_entry: '未配置',
  conflict: '冲突',
  invalid: '无法解析',
  no_config: '可新建',
  manual: '需手工',
};

/** 每个状态下一步该做什么（无法自动写入时也给出具体位置，避免用户猜） */
const STATE_HINT: Record<McpWireState, string> = {
  wired: '无需操作；重启该客户端后即可使用记忆提示',
  missing_auth: '补齐 Authorization 请求头（写前备份原文件）',
  missing_entry: '写入本服务条目（可自动写入，写前备份）',
  conflict: '同名条目指向其它端点：改成当前端点或删除该条目后刷新',
  invalid: '配置文件无法解析：先手工修复，再点「刷新状态」',
  no_config: '自动新建配置文件并写入本服务条目',
  manual: '无稳定配置路径：复制片段后按下方指引在客户端设置中粘贴',
};

/** 批次41-X：「已接入但缺显式身份头」——状态仍是 wired（调用能通），只是服务端认不出这是哪一家。
 *  这类行需要允许重新写入（补头），所以不能因 state==='wired' 就锁死按钮。 */
function needsClientId(row: ClientRow): boolean {
  return row.state === 'wired' && row.hasClientId === false;
}

/**
 * 实测失败（tools/list 未通，典型 401）但静态配置完整（state=wired）。
 * 2026-12-11 踩坑：旧实现只看静态 state，忽略 live → 这类行既没有修复按钮、一键适配也跳过，
 * 用户看到「已接入」却「实测 ✗ 401」时无处可修。实测失败必须和缺令牌/缺身份头一样可修复。
 */
function liveFailed(row: ClientRow): boolean {
  return row.live?.ok === false;
}

/** 能否切到 stdio（零维护形态）：可写、配置没坏、且还不是 stdio。
 *  2026-11-28：只对 JSON / TOML 生效——YAML 插件式配置（deepseek harness）的免令牌形态
 *  取决于该插件自己的字段，本服务不猜着改，UI 给等宽徽标说明，不留空槽。 */
function canStdio(row: ClientRow): boolean {
  return row.writable && (row.format === 'json' || row.format === 'toml')
    && row.transport !== 'stdio' && row.state !== 'conflict' && row.state !== 'invalid';
}

type FormBadge = { text: string; cls: string; title: string };

/** 由规格推导形态（读不到配置文件时的兜底；真源在 agentOnboard/mcpClients 的 impliedTransport） */
function impliedTransportOf(id: string): 'http' | 'stdio' | undefined {
  const spec = specOf(id);
  return spec ? impliedTransport(spec) : undefined;
}

/** 传输形态徽标：stdio = 配置里没有令牌（轮换零维护）；http = 令牌抄在配置里（轮换要重写）
 *  2026-11-28 用户要求「把工作做完」：形态恒有确定值——读不到配置就由规格推导，不再一律「形态未定」。 */
function transportBadge(row: ClientRow): FormBadge | null {
  const fromConfig = row.transport;
  const transport = fromConfig ?? impliedTransportOf(row.id);
  if (transport === 'stdio') {
    return {
      text: 'stdio 免令牌', cls: 'ok',
      title: 'stdio（本地启动方式）= 客户端不直接连服务，而是启动本机的一个小程序，由它代连。'
        + '配置里只有启动命令（node <桥接脚本> <引导指针> <端点> <客户端id>），没有任何令牌；'
        + '桥接脚本每次调用现读数据根的 keys/mcp-token.txt：令牌轮换、数据根搬家都不需要改这份配置。',
    };
  }
  if (transport === 'http') {
    // 2026-11-28 用户要求：HTTP 连接成功也用绿色，别让「通了」看着像「没配好」。
    // 判据只认实测结果（拿该客户端配置里的令牌真调过 tools/list 且成功），不认「配置里写着」。
    const live = row.live?.ok === true;
    const base = 'HTTP（网络直连方式）= 客户端直接请求本机地址 http://127.0.0.1:8204/mcp。'
      + '令牌（Bearer）被抄进了这份客户端配置：令牌一轮换它就会 401，必须重写配置。';
    if (fromConfig) {
      return {
        text: 'HTTP 直连', cls: live ? 'ok' : '',
        title: base + '点「改用免令牌方式」可改成免令牌形态（配置里不再有令牌）。'
          + (live ? '当前实测已连通（用该客户端配置里的令牌调 tools/list 成功）。' : ''),
      };
    }
    return {
      text: 'HTTP 直连', cls: live ? 'ok' : '',
      title: `将以此形态接入：${row.name} 的配置存在客户端应用内部（没有稳定配置文件可读），`
        + '「复制片段」给出的就是 HTTP 直连条目（mcpServers + url + headers），粘进它的 MCP 设置即为此形态；'
        + '本系统无法代写，只能复制粘贴。',
    };
  }
  return null;
}

/**
 * 接入形态徽标（2026-11-28 用户要求「每行统一 = 名称 + 形态」）：恒有值。
 * 顺序 = ① 配置里读到的形态 → ② 由规格推导（无配置文件也能确定：片段就是 HTTP 直连）
 * → ③ 两者都没有才说「形态未定」（仅 format=unknown 且不继承宿主的客户端可能落到这里）。
 */
function formBadge(row: ClientRow): FormBadge {
  return transportBadge(row) ?? {
    text: '形态未定', cls: '',
    title: '该客户端既读不到配置、规格里也没有确定的接入格式（format=unknown 且不继承宿主）：只能复制片段按其官方文档手工接入，接入方式确定后这里会显示实际形态',
  };
}

/** 客户端软件运行态徽标（2026-11-28 统一格式）：无可信桌面进程名的客户端如实说「不可测」，绝不用「未启动」冒充。 */
function runBadge(row: ClientRow): { text: string; cls: string; title: string } {
  if (row.running === true) {
    return { text: '已启动', cls: 'ok', title: '客户端软件当前在运行（按真实进程名判定）' };
  }
  if (row.running === false) {
    return { text: '未启动', cls: 'bad', title: '客户端软件当前没有在运行（按真实进程名判定）；不启动它，改了配置也不会生效' };
  }
  return {
    text: '不可测', cls: '',
    title: '该客户端没有可信的桌面进程名（CLI / 由宿主托管），不臆测成「未启动」；改动后按客户端自己的加载时机生效',
  };
}

/**
 * 实测连通徽标（2026-11-18）：只认 HTTP 状态码，不认"配置文件里看着像"。
 * 2026-11-28：无稳定配置文件的客户端不再一律留白「—」，按令牌来源给确定结论并标口径——
 *  · host    = 用宿主（Qoder）配置里的令牌测，等价于「经宿主下发后能不能调通」
 *  · current = 用它要粘贴的那份现役令牌测，等价于「粘贴片段后能不能调通」
 * 口径必须写在徽标里，绝不让「片段令牌能通」冒充「它自己的配置能通」。
 */
function liveBadge(row: ClientRow): { text: string; cls: string; title: string } {
  const live = row.live;
  if (!live) {
    return {
      text: '实测 —', cls: '',
      title: row.displayPath
        ? '这份配置里没有可用的令牌（缺 Authorization 或值为空），没有令牌可测；点「一键接入/补齐令牌」写入后再刷新'
        : '该客户端没有稳定配置文件（配置存应用内部），读不到它自己的令牌、无法实测；用「复制片段」接入后以客户端日志为准',
    };
  }
  const when = `${formatClock(live.at)}（UTC+08:00）`;
  const via = live.via === 'host' ? ' · 经宿主令牌' : live.via === 'current' ? ' · 片段令牌' : '';
  const viaTitle = live.via === 'host'
    ? '（用的是宿主 Qoder CN 配置里的令牌：本客户端随宿主下发，流量走同一份配置）'
    : live.via === 'current'
      ? '（用的是「复制片段」里给出的现役令牌：粘贴该片段后即可连通）'
      : '（用的是该客户端配置里存的令牌）';
  if (live.ok) {
    return {
      text: `实测 ✓ ${live.tools ?? '?'} 工具${via}`, cls: 'ok',
      title: `调用 tools/list：HTTP ${live.status}，返回 ${live.tools ?? '?'} 个工具${viaTitle} · ${when}`,
    };
  }
  const why = live.status === 401
    ? '令牌已失效（401）：所用令牌与当前 mcp-token.txt 不一致'
    : live.status === 0
      ? (live.error ?? '连接失败（服务未启动？）')
      : `HTTP ${live.status}${live.error ? `：${live.error}` : ''}`;
  return { text: `实测 ✗ ${live.status || '不可达'}${via}`, cls: 'bad', title: `${why}${viaTitle} · ${when}` };
}

function specOf(id: string) {
  try {
    return specOfMcpClient(id);
  } catch {
    return null;
  }
}

/** 异常行的「怎么处理」：步骤来自 guideFor（同一真源），不另写一套文案 */
function needsFixHint(row: ClientRow): boolean {
  return row.state === 'invalid' || row.state === 'conflict';
}

/**
 * 逐客户端接通指引（批次23）：给出具体位置（设置菜单/配置文件）、条目名、端点与修复步骤。
 * 不自动写入的客户端也必须告诉用户在哪个设置里填什么，而不是只显示「需配置」。
 */
function guideFor(row: ClientRow, endpoint: string): string {
  const spec = specOf(row.id);
  const where = spec?.connectHint ?? row.displayPath ?? `${row.name} 设置`;
  const path = row.displayPath ?? '客户端设置（无稳定配置文件）';
  const key = spec?.serverKey ?? 'MultiAgent Memory';
  switch (row.state) {
    case 'wired':
      if (row.repairable) {
        return `配置含 BOM/注释/尾逗号（读取已无损规范化）：点本行「一键修复并接入」自动备份后写回干净 JSON，无需手工改文件；重启该客户端后生效`;
      }
      if (row.transport === 'stdio') {
        return '已用 stdio 零维护形态接入：配置里只有启动命令（令牌不在其中），桥接脚本每次调用现读令牌——令牌轮换、数据根搬家都不用改这份配置，重启客户端即生效';
      }
      if (liveFailed(row)) {
        return row.writable
          ? `实测失败（HTTP ${row.live?.status ?? '?'}）：配置里的令牌已失效或端点不对。点本行「重写配置」自动备份后，按当前端点与现役令牌重写本服务条目（含身份头），重启客户端后再复测`
          : `实测失败（HTTP ${row.live?.status ?? '?'}）：令牌已失效；该客户端无稳定配置路径，点「复制片段」把含现役令牌的条目粘进客户端后重启`;
      }
      if (!needsClientId(row)) {
        // 只在配置文件真读到该头时才声称「已写入」；无文件面的客户端（如审计证据升级来的 wired）无从判定，不谎报
        return row.hasClientId === true
          ? `${STATE_HINT.wired}（身份头 ${MCP_CLIENT_HEADER_NAME} 已在配置中确认）`
          : STATE_HINT.wired;
      }
      return row.writable
        ? `点本行「补身份头」：自动备份后给 ${where} 的 ${key} 条目补请求头 ${MCP_CLIENT_HEADER_NAME}: ${row.id}（写前备份，令牌与身份头都不落日志）`
        : `打开 ${where}，在 ${key} 条目补请求头 ${MCP_CLIENT_HEADER_NAME}: ${row.id}（点「复制片段」获取，保存后点「刷新状态」）`;
    case 'missing_auth':
      return row.writable
        ? `点本行「补齐令牌」：自动备份后写入 ${where} 的 Authorization 与身份头 ${MCP_CLIENT_HEADER_NAME}: ${row.id}（令牌一次性下传，不落日志）`
        : `打开 ${where}，在 ${key} 条目补请求头 Authorization: Bearer <令牌> 与 ${MCP_CLIENT_HEADER_NAME}: ${row.id}（点「复制片段」获取）`;
    case 'missing_entry':
    case 'no_config':
      if (row.repairable && row.writable) {
        return `配置含 BOM/注释/尾逗号（读取已无损规范化）：点本行「一键修复并接入」自动备份后写回干净 JSON 并写入 ${key} 条目，`
          + `端点 ${endpoint}，请求头含身份头 ${MCP_CLIENT_HEADER_NAME}: ${row.id}——无需手工改文件`;
      }
      return row.writable
        ? `点本行「一键接入」或顶部「⚡ 一键适配全部」：自动备份后写入 ${where}（条目 ${key}，端点 ${endpoint}，请求头含身份头 ${MCP_CLIENT_HEADER_NAME}: ${row.id}）`
        : `打开 ${where}，新增 HTTP MCP 服务器：名称 ${key}，URL ${endpoint}，请求头 Authorization: Bearer <令牌> 与 ${MCP_CLIENT_HEADER_NAME}: ${row.id}（点「复制片段」或「一键适配全部」生成）`;
    case 'conflict':
      return `打开 ${path}，把 ${key} 条的 URL 从 ${row.foundUrl ?? '其它端点'} 改成 ${endpoint}（或删除该条目），保存后点「刷新状态」，再点「一键接入」`;
    case 'invalid': {
      // 真语法错误（规范化后仍解析失败）才需要人工；BOM/注释/尾逗号在扫描时已标 repairable，
      // 那种情况 state 会被降级为 missing_entry，走「一键修复并接入」分支，不会落到这里。
      const kind = spec?.format === 'toml' ? 'TOML' : spec?.format === 'json' ? 'JSON' : '配置文件';
      return `打开 ${where} 修复 ${kind} 语法${row.error ? `（${row.error}）` : ''}，保存后点「刷新状态」再点本行「一键接入」；`
        + '这类是真正损坏的语法（不是 BOM/注释/尾逗号），系统不会自动覆盖，避免改坏配置';
    }
    case 'manual':
    default:
      return `打开 ${where}，新增 HTTP MCP 服务器：名称 ${key}，URL ${endpoint}，请求头 Authorization: Bearer <令牌> 与 ${MCP_CLIENT_HEADER_NAME}: ${row.id}（点「复制片段」或「一键适配全部」生成片段）`;
  }
}

/** 用户可见时间统一 UTC+08:00（扫描时间戳是 epoch） */
function formatClock(ts: number): string {
  const d = new Date(ts + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

const HISTORY_KEY = 'memagent.mcp.history.v1';
const BASELINE_KEY = 'memagent.mcp.config-baseline.v1';
const HISTORY_MAX = 20;

function loadStored<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch { return fallback; }
}

function saveStored(key: string, value: unknown): void {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* 存储不可用不影响扫描 */ }
}

function appendHistory(prev: McpHistoryEvent[], events: McpHistoryEvent[]): McpHistoryEvent[] {
  if (events.length === 0) return prev;
  const next = [...prev, ...events].slice(-HISTORY_MAX);
  saveStored(HISTORY_KEY, next);
  return next;
}

/** 配置指纹：mtime/大小 + 可读状态。只在本机保存，不含令牌。 */
function configStamp(row: ClientRow): string {
  return [
    row.configMtime ?? 0, row.configSize ?? 0, row.state,
    row.hasAuth ? 1 : 0, row.hasClientId === undefined ? '?' : row.hasClientId ? 1 : 0,
    row.foundClientId ?? '', row.transport ?? '', row.foundUrl ?? '',
  ].join('|');
}

function diagnosticEvent(row: ClientRow, fallbackAt: number): McpHistoryEvent {
  const at = row.live?.at ?? fallbackAt;
  if (row.live) {
    const code = row.live.ok ? '200' : String(row.live.status || 'ERR');
    return {
      at, kind: 'diagnostic', status: row.live.ok ? 'ok' : 'bad', code,
      label: `${row.name} · ${row.live.ok ? `${row.live.tools ?? '?'} 个工具` : (row.live.error ?? '实测失败')}`,
    };
  }
  const code = row.state === 'missing_auth' ? '401'
    : row.state === 'conflict' ? 'CONFLICT'
      : row.state === 'invalid' ? 'PARSE' : 'UNKNOWN';
  const status = row.state === 'wired' ? 'ok' : row.state === 'missing_auth' ? 'warn' : 'bad';
  return { at, kind: 'diagnostic', status, code, label: `${row.name} · ${STATE_LABEL[row.state].text}` };
}

export interface McpPanelApi {
  refresh: (opts?: { announce?: boolean; silent?: boolean }) => void;
  wireAll: () => void;
}

export function McpClientsPanel({ onInstalledCount, onSummary, variant = 'embedded', apiRef }: {
  onInstalledCount?: (n: number) => void;
  onSummary?: (s: McpSummary) => void;
  variant?: 'embedded' | 'page';
  apiRef?: { current: McpPanelApi | null };
} = {}) {
  const session = useSessionContext();
  const capability = hostCapability();
  const [scan, setScan] = useState<ScanReply | null>(null);
  const [scanError, setScanError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [snippets, setSnippets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  /** ①待生效来自共享信号（首页/接入页/壳层同源），不再用本地 Record */
  const [pendingList, setPendingList] = useState<string[]>(() => listMcpPending());
  /** 手动打开提示的行内展开（提示就显示在该客户端按钮旁，不甩到页面最底部） */
  const [manualHintId, setManualHintId] = useState('');
  /** 配置异常的手工修复步骤行内展开（无法解析/冲突不能自动覆盖，必须让下一步看得见） */
  const [fixHintId, setFixHintId] = useState('');
  /** 循环检测：上一轮的实测失败数，用于"由好变坏"时提示一次（不至于每 12 秒刷屏） */
  const lastFailedRef = useRef(0);
  /** 页面视图：真实观测历史（本机 localStorage，最多 20 条） */
  const [history, setHistory] = useState<McpHistoryEvent[]>(() => loadStored<McpHistoryEvent[]>(HISTORY_KEY, []));
  /** 页面视图：配置 mtime/状态发生变化的客户端（不是 mock，来自扫描回执） */
  const [driftIds, setDriftIds] = useState<string[]>([]);
  /** 页面视图：写入成功但尚未实测通过的客户端 */
  const [writePending, setWritePending] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'ok' | 'issue'>('all');
  const [expandedId, setExpandedId] = useState('');
  const lastSigRef = useRef<Record<string, string>>({});
  const baselineRef = useRef<Record<string, string>>(loadStored<Record<string, string>>(BASELINE_KEY, {}));
  const justWroteRef = useRef<Set<string>>(new Set());

  const pushEvents = useCallback((events: McpHistoryEvent[]) => {
    if (variant !== 'page' || events.length === 0) return;
    setHistory((prev) => appendHistory(prev, events));
  }, [variant]);

  const refresh = useCallback((opts: { announce?: boolean; silent?: boolean } = {}) => {
    if (capability === 'none') return Promise.resolve();
    // silent = 后台轮询：不置 scanning，避免每 12 秒把按钮闪一次禁用态
    if (!opts.silent) setScanning(true);
    return hostCall<ScanReply>('mcp:clients', [currentSessionId()])
      .then((r) => {
        setScan(r);
        setScanError('');
        if (variant === 'page') {
          const visible = r.clients.filter((c) => c.installed && (c.installEvidence !== 'marker' || !c.displayPath));
          const at = typeof r.scannedAt === 'number' ? r.scannedAt : Date.now();
          // 诊断历史：只在上一次扫描后状态/实测结果变化时追加，避免 12 秒轮询刷屏。
          const events: McpHistoryEvent[] = [];
          for (const row of visible) {
            const sig = `${row.state}|${row.live?.ok ? 1 : 0}|${row.live?.status ?? 0}|${row.live?.tools ?? -1}|${row.hasAuth ? 1 : 0}|${row.hasClientId === undefined ? '?' : row.hasClientId ? 1 : 0}`;
            if (lastSigRef.current[row.id] !== sig) {
              events.push(diagnosticEvent(row, at));
              lastSigRef.current[row.id] = sig;
            }
          }
          // 配置漂移：mtime/大小/可读状态与上次基线不同；自己刚写入的客户端不算漂移。
          const nextBaseline = { ...baselineRef.current };
          const changed:string[] = [];
          for (const row of visible) {
            if (!row.displayPath || row.configMtime === undefined) continue;
            const stamp = configStamp(row);
            const old = baselineRef.current[row.id];
            if (old !== undefined && old !== stamp && !justWroteRef.current.has(row.id)) changed.push(row.id);
            nextBaseline[row.id] = stamp;
          }
          baselineRef.current = nextBaseline;
          saveStored(BASELINE_KEY, nextBaseline);
          justWroteRef.current.clear();
          if (changed.length > 0) {
            const changedRows = changed.map((id) => visible.find((c) => c.id === id)).filter(Boolean) as ClientRow[];
            events.push(...changedRows.map((row) => ({
              at, kind: 'drift' as const, status: 'warn' as const, code: '变更',
              label: `${row.name} · 配置已变化`,
            })));
          }
          // 写入待生效：只有真实 tools/list 通过才移除。
          setWritePending((prev) => prev.filter((id) => {
            const row = visible.find((c) => c.id === id);
            return !!row && row.live?.ok !== true;
          }));
          pushEvents(events);
          // 保留仍存在的漂移项；已消失的客户端自动清理。
          setDriftIds((prev) => Array.from(new Set([
            ...prev.filter((id) => visible.some((c) => c.id === id)),
            ...changed,
          ])));
        }
        if (opts.announce) {
          // 2026-11-28 用户反馈「检出 8 个为什么只列 6 个」：口径必须与清单一致——
          // 与 rows 用同一个判据（无配置文件路径的痕迹客户端也算真安装），只把「本该有配置却没有」
          // 的残留目录排除在外并单独说明。
          const listed = r.clients.filter((c) => c.installed && (c.installEvidence !== 'marker' || !c.displayPath)).length;
          const traces = r.clients.filter((c) => c.installed && c.installEvidence === 'marker' && !!c.displayPath).length;
          const at = typeof r.scannedAt === 'number' ? formatClock(r.scannedAt) : formatClock(Date.now());
          setMessage(`已重新扫描：检出 ${listed} 个已安装客户端`
            + (traces > 0 ? `（另有 ${traces} 个仅安装痕迹、配置缺失，不计入清单）` : '')
            + ` · ${at}（UTC+08:00）`);
        }
        // 循环检测：实测失败数「由 0 变正」→ 主动提示（令牌轮换/服务未起都会走到这里；
        // 只有真调过 tools/list 才算数，state=已接入但 401 的历史坑就是靠这条暴露的）。
        const failed = r.live?.failed ?? 0;
        if (failed > 0 && lastFailedRef.current === 0) {
          const at = typeof r.live?.at === 'number' ? formatClock(r.live.at) : formatClock(Date.now());
          setMessage(`⚠ 实测连通异常（${at}，UTC+08:00）：${failed} 个客户端用自己配置里的令牌调不通`
            + `（服务端${r.live?.server?.ok ? '自身正常' : '也不通'}）——点该行「补齐令牌」或右上「⚡ 一键适配全部」修复`);
        }
        lastFailedRef.current = failed;
      })
      .catch((e) => {
        const reason = String((e as Error)?.message ?? e);
        setScan(null);
        setScanError(reason);
        pushEvents([{ at: Date.now(), kind: 'diagnostic', status: 'bad', code: 'SCAN', label: `本机扫描失败 · ${reason.slice(0, 80)}` }]);
        if (opts.announce) setMessage(`重新扫描失败：${reason}`);
      })
      .finally(() => { if (!opts.silent) setScanning(false); });
  }, [capability, pushEvents, variant]);

  useEffect(() => { void refresh(); }, [refresh]);

  // T3 落点② 同步：与首页/壳层同口径 12 秒静默轮询，避免「首页已红、接入页仍绿」的不一致
  useEffect(() => {
    if (capability === 'none') return;
    const t = setInterval(() => {
      void refresh({ silent: true });
      setPendingList(listMcpPending()); // ①过期待生效自动掉
    }, MCP_SWITCH_POLL_MS);
    return () => clearInterval(t);
  }, [capability, refresh]);

  // ①其它落点改了待生效信号 → 本页立刻跟上
  useEffect(() => subscribeMcpPending(() => setPendingList(listMcpPending())), []);

  /**
   * 分组（2026-11-28 口径修正）：
   * ① 有配置文件 → 真安装，进清单，可自动写入；
   * ② 没有配置文件路径（configPath=null，如 Zcode / deepseek harness：配置存在应用内部存储）
   *    但安装痕迹存在 → **同样是真安装**，进清单、按「需手工」呈现，只能复制片段手工粘贴；
   * ③ 本该有配置文件路径、但文件不存在、只剩目录 → 才是「仅痕迹 · 可能已卸载」，单列弱提示。
   * 用户反馈「本来就有 8 个客户端却只列 6 个」的根因就是 ② 被当成 ③ 一起排除了。
   * 兼容旧回执（无 installEvidence）：installed 仍按已安装展示，避免升级窗口期清单突然空掉。
   */
  const rows = useMemo<ClientRow[]>(
    () => (scan
      ? scan.clients.filter((r) => r.installed && (r.installEvidence !== 'marker' || !r.displayPath))
      : []),
    [scan],
  );
  const traceOnly = useMemo<ClientRow[]>(
    () => (scan
      ? scan.clients.filter((r) => r.installed && r.installEvidence === 'marker' && !!r.displayPath)
      : []),
    [scan],
  );

  /** 计数回调 = 本机真实检出的已安装客户端数（与清单同口径，痕迹不计入） */
  useEffect(() => { onInstalledCount?.(rows.length); }, [rows.length, onInstalledCount]);

  /** 七态总览：把 McpWireState 的七个真实状态全部列出（未出现的状态如实显示 0） */
  const stateCounts = useMemo<Record<McpWireState, number>>(() => {
    const init: Record<McpWireState, number> = {
      wired: 0, missing_auth: 0, missing_entry: 0, conflict: 0, invalid: 0, no_config: 0, manual: 0,
    };
    for (const r of rows) init[r.state] += 1;
    return init;
  }, [rows]);

  const copySnippet = (row: ClientRow) => {
    if (!session.sid) { setMessage('请先登录后再复制（HTTP 片段含令牌）'); return; }
    const id = row.id;
    // stdio 形态的片段里没有令牌，复制/外发都安全；http 形态仍是一次性展示的含令牌片段
    const stdio = row.transport === 'stdio';
    setBusy(`snippet:${id}`);
    hostCall<{ ok: boolean; snippet?: string; error?: string }>(
      'mcp:clientSnippet', stdio ? [id, session.sid, 'stdio'] : [id, session.sid],
    )
      .then(async (r) => {
        if (!r.ok || !r.snippet) { setMessage(`片段生成失败：${r.error ?? '未知原因'}`); return; }
        setSnippets((prev) => ({ ...prev, [id]: r.snippet! }));
        try {
          await navigator.clipboard.writeText(r.snippet);
          setMessage(stdio
            ? '已复制 stdio 启动命令片段（不含令牌，可安全转发）；粘贴到客户端配置后重启生效'
            : '已复制（含令牌，请勿外传）；粘贴到客户端配置后重启生效');
        } catch {
          setMessage('浏览器拒绝剪贴板：请在下方片段框中手动复制');
        }
      })
      .catch((e) => setMessage(`片段生成失败：${String((e as Error)?.message ?? e)}`))
      .finally(() => setBusy(''));
  };

  const wire = (row: ClientRow) => {
    if (!session.sid) { setMessage('请先登录后再写入配置'); return; }
    setBusy(`wire:${row.id}`);
    hostCall<WireReply>('mcp:clientWire', [row.id, session.sid])
      .then((r) => {
        if (!r.ok) { setMessage(`写入失败：${r.error ?? '未知原因'}`); return; }
        const headerOnly = row.state === 'wired' && !row.repairable && !liveFailed(row);
        setMessage(r.changed
          ? `${headerOnly ? `已为 ${row.name} 补写身份头 ${MCP_CLIENT_HEADER_NAME}` : `已${r.repaired ? '修复配置格式（BOM/注释/尾逗号）并' : ''}写入 ${row.name}`}`
            + `${r.backupPath ? `（原文件已备份：${r.backupPath}）` : ''}；请重启该客户端后验证提示行`
          : `${row.name} 已是最新，未改动`);
        if (r.changed) {
          justWroteRef.current.add(row.id);
          setWritePending((prev) => Array.from(new Set([...prev, row.id])));
          setDriftIds((prev) => prev.filter((id) => id !== row.id));
          pushEvents([{ at: Date.now(), kind: 'write', status: 'ok', code: '写入', label: `${row.name} · 配置已更新` }]);
        }
        return refresh();
      })
      .catch((e) => setMessage(`写入失败：${String((e as Error)?.message ?? e)}`))
      .finally(() => setBusy(''));
  };

  /**
   * 改用 stdio（2026-11-18）：把配置从「令牌抄在配置里」改成「只写启动命令」。
   * 桥接脚本由主进程写到引导指针同目录（数据根搬家也不动），令牌每次现读 → 轮换零维护。
   * 与 HTTP 一键接入同一条写入路径：先备份原文件、冲突/无法解析一律拒绝。
   */
  const toStdio = async (row: ClientRow) => {
    if (!session.sid) { setMessage('请先登录后再写入配置'); return; }
    setBusy(`stdio:${row.id}`);
    try {
      const r = await hostCall<WireReply>('mcp:clientWire', [row.id, session.sid, 'stdio']);
      if (!r.ok) { setMessage(`改用免令牌方式失败：${r.error ?? '未知原因'}`); return; }
      setMessage(r.changed
        ? `${row.name} 已改用 stdio 零维护形态${r.backupPath ? `（原配置已备份：${r.backupPath}）` : ''}：`
          + '配置里不再有令牌，令牌轮换/数据根搬家都不用重写；请重启该客户端后验证提示行'
        : `${row.name} 已是 stdio 形态，未改动`);
      if (r.changed) {
        justWroteRef.current.add(row.id);
        setWritePending((prev) => Array.from(new Set([...prev, row.id])));
        setDriftIds((prev) => prev.filter((id) => id !== row.id));
        pushEvents([{ at: Date.now(), kind: 'write', status: 'ok', code: '写入', label: `${row.name} · 改用免令牌` }]);
      }
      await refresh();
    } catch (e) {
      setMessage(`改用免令牌方式失败：${String((e as Error)?.message ?? e)}`);
    } finally {
      setBusy('');
    }
  };

  /** 全部改用 stdio：对所有可写、且还不是 stdio 的客户端逐个改写（冲突/无法解析跳过并如实列出） */
  const toStdioAll = async () => {
    if (!session.sid) { setMessage('请先登录后再写入配置'); return; }
    const targets = rows.filter(canStdio);
    if (targets.length === 0) { setMessage('没有需要改写的客户端：可写的都已经是 stdio 形态了'); return; }
    setBusy('stdio-all');
    const failed: string[] = [];
    let changed = 0;
    let unchanged = 0;
    const changedIds: string[] = [];
    for (let i = 0; i < targets.length; i += 1) {
      const row = targets[i];
      setMessage(`⇄ 正在改用免令牌方式：${i + 1}/${targets.length} · ${row.name}…`);
      try {
        const r = await hostCall<WireReply>('mcp:clientWire', [row.id, session.sid, 'stdio']);
        if (!r.ok) failed.push(`${row.name}（${r.error ?? '未知原因'}）`);
        else if (r.changed) { changed += 1; changedIds.push(row.id); }
        else unchanged += 1;
      } catch (e) {
        failed.push(`${row.name}（${String((e as Error)?.message ?? e)}）`);
      }
    }
    setMessage(
      `⇄ 全部改用免令牌完成：改写 ${changed} 个 · 已是免令牌 ${unchanged} 个`
      + (failed.length > 0 ? ` · 失败 ${failed.length} 个：${failed.join('；')}` : '')
      + '。请重启对应客户端后验证；此后令牌轮换无需再动任何客户端配置。',
    );
    if (changedIds.length > 0) {
      for (const id of changedIds) justWroteRef.current.add(id);
      setWritePending((prev) => Array.from(new Set([...prev, ...changedIds])));
      setDriftIds((prev) => prev.filter((id) => !changedIds.includes(id)));
      pushEvents(changedIds.map((id) => {
        const row = rows.find((r) => r.id === id);
        return { at: Date.now(), kind: 'write' as const, status: 'ok' as const, code: '写入', label: `${row?.name ?? id} · 改用免令牌` };
      }));
    }
    setBusy('');
    await refresh();
  };

  const canWire = (row: ClientRow) =>
    row.writable
    && row.state !== 'conflict'
    && row.state !== 'invalid'
    && (row.state !== 'wired' || needsClientId(row) || row.repairable === true || liveFailed(row));

  /**
   * 批次23：一键适配全部 —— 所有已安装客户端一次处理：
   *  · 可写客户端（JSON/TOML）自动备份后写入；
   *  · 无法自动写入的（冲突/无法解析/无稳定配置路径）自动生成含令牌片段，行内给出具体接通位置与步骤。
   * 每个写入仍由主进程二次校验管理员会话；冲突/无法解析一律拒绝覆盖。
   */
  const wireAll = async () => {
    if (!session.sid) { setMessage('请先登录后再写入配置'); return; }
    if (rows.length === 0) { setMessage('未检测到已安装的 MCP 客户端，无需适配'); return; }
    const targets = rows.filter(canWire);
    const pending = rows.filter((r) => !canWire(r) && (r.state !== 'wired' || needsClientId(r)));
    setBusy('wire-all');
    const failed: string[] = [];
    let written = 0;
    let unchanged = 0;
    const writtenIds: string[] = [];
    for (let i = 0; i < targets.length; i += 1) {
      const row = targets[i];
      setMessage(`⚡ 一键适配中：自动写入 ${i + 1}/${targets.length} · ${row.name}…`);
      try {
        const r = await hostCall<WireReply>('mcp:clientWire', [row.id, session.sid]);
        if (!r.ok) failed.push(`${row.name}（${r.error ?? '未知原因'}）`);
        else if (r.changed) { written += 1; writtenIds.push(row.id); }
        else unchanged += 1;
      } catch (e) {
        failed.push(`${row.name}（${String((e as Error)?.message ?? e)}）`);
      }
    }
    if (writtenIds.length > 0) {
      for (const id of writtenIds) justWroteRef.current.add(id);
      setWritePending((prev) => Array.from(new Set([...prev, ...writtenIds])));
      setDriftIds((prev) => prev.filter((id) => !writtenIds.includes(id)));
      pushEvents(writtenIds.map((id) => {
        const row = rows.find((r) => r.id === id);
        return { at: Date.now(), kind: 'write' as const, status: 'ok' as const, code: '写入', label: `${row?.name ?? id} · 配置已更新` };
      }));
    }
    let snippetsMade = 0;
    for (let i = 0; i < pending.length; i += 1) {
      const row = pending[i];
      setMessage(`⚡ 一键适配中：生成配置片段 ${i + 1}/${pending.length} · ${row.name}…`);
      try {
        const r = await hostCall<{ ok: boolean; snippet?: string; error?: string }>(
          'mcp:clientSnippet', [row.id, session.sid],
        );
        if (r.ok && r.snippet) {
          setSnippets((prev) => ({ ...prev, [row.id]: r.snippet! }));
          snippetsMade += 1;
        } else {
          failed.push(`${row.name}（片段：${r.error ?? '未知原因'}）`);
        }
      } catch (e) {
        failed.push(`${row.name}（片段：${String((e as Error)?.message ?? e)}）`);
      }
    }
    if (targets.length === 0 && snippetsMade === 0 && failed.length === 0) {
      setMessage('⚡ 一键适配完成：所有已安装客户端均已接入，无需改动');
    } else {
      setMessage(
        `⚡ 一键适配完成：自动写入 ${written} 个 · 已是最新 ${unchanged} 个`
        + ` · 生成配置片段 ${snippetsMade} 份`
        + (failed.length > 0 ? ` · 失败 ${failed.length} 个：${failed.join('；')}` : '')
        + (snippetsMade > 0
          ? `。仅生成片段：${pending.map((r) => r.name).join('、')}（无稳定配置文件或配置由客户端应用托管，请按行内接通指引手工添加）`
          : '')
        + '；请重启对应客户端后验证记忆提示',
      );
    }
    setBusy('');
    await refresh();
  };

  const admin = session.role === 'admin';
  const disabledReason = session.loading ? '正在校验管理员身份…' : admin ? '' : '需管理员';

  /** T3 落点②：只清禁用标记并备份原配置；成功后显示「待生效」，绝不冒充已打开。 */
  const enableSwitch = (row: ClientRow) => {
    if (!session.sid) { setMessage('请先登录后再打开开关'); return; }
    setBusy(`enable:${row.id}`);
    hostCall<WireReply>('mcp:clientEnable', [row.id, session.sid])
      .then((r) => {
        if (!r.ok) { setMessage(`一键打开失败：${r.error ?? '未知原因'}`); return; }
        markMcpPending(row.id);
        justWroteRef.current.add(row.id);
        setPendingList(listMcpPending());
        setMessage('已清除禁用标记并备份原配置。请在设置里手动打开开关，或重新打开软件后生效。');
      })
      .catch((e) => setMessage(`一键打开失败：${String((e as Error)?.message ?? e)}`))
      .finally(() => setBusy(''));
  };
  const scannedAt = scan && typeof scan.scannedAt === 'number' ? formatClock(scan.scannedAt) : '';
  const endpoint = scan?.endpoint ?? MCP_ENDPOINT;
  const activeRows = rows.filter((r) => !r.disabled);
  const wiredActive = activeRows.filter((r) => r.state === 'wired').length;
  const missingAuthActive = activeRows.filter((r) => r.state === 'missing_auth').length;
  const manualActive = activeRows.filter((r) => r.state === 'manual' || r.state === 'missing_entry' || r.state === 'no_config').length;
  const readFailedActive = activeRows.filter((r) => r.state === 'conflict' || r.state === 'invalid').length;
  const stoppedActive = rows.filter((r) => r.disabled === true).length;
  const pendingRows = activeRows.filter((r) => r.state !== 'wired' || r.live?.ok === false);
  const pendingParts: Array<[string, number]> = [
    ['缺令牌', pendingRows.filter((r) => r.state === 'missing_auth').length],
    ['需手工', pendingRows.filter((r) => r.state === 'manual' || r.state === 'missing_entry' || r.state === 'no_config').length],
    ['读取失败', pendingRows.filter((r) => r.state === 'conflict' || r.state === 'invalid').length],
    ['实测失败', pendingRows.filter((r) => r.state === 'wired' && r.live?.ok === false).length],
  ];
  const pendingDetail = pendingParts.filter(([, n]) => n > 0).map(([label, n]) => `${label} ${n}`).join(' · ') || '无待处理';
  const checked = scan?.live?.checked ?? 0;
  const failed = scan?.live?.failed ?? 0;
  // 依赖清理：activeRows 是每渲染新数组，先算成数字再进 effect 依赖，避免 effect 自激
  const conflictActive = activeRows.filter((r) => r.state === 'conflict').length;
  const invalidActive = activeRows.filter((r) => r.state === 'invalid').length;

  // 摘要上报：只报主进程回执里的真值（未扫描 → null / 0），页面据此渲染读数条
  useEffect(() => {
    onSummary?.({
      available: capability !== 'none',
      endpoint,
      scannedAt: typeof scan?.scannedAt === 'number' ? scan.scannedAt : null,
      liveAt: typeof scan?.live?.at === 'number' ? scan.live.at : null,
      installed: rows.length,
      detected: rows.length + traceOnly.length,
      wired: wiredActive,
      missingAuth: missingAuthActive,
      manual: manualActive,
      readFailed: readFailedActive,
      stopped: stoppedActive,
      traceOnly: traceOnly.length,
      uninstalled: scan ? scan.clients.filter((c) => !c.installed).length : 0,
      pending: pendingRows.length,
      pendingDetail,
      conflict: conflictActive,
      invalid: invalidActive,
      failed,
      checked,
      passed: Math.max(0, checked - failed),
      serverOk: scan?.live?.server ? scan.live.server.ok : null,
      serverStatus: scan?.live?.server ? scan.live.server.status : null,
      serverTools: scan?.live?.server?.tools ?? null,
      scanError,
      history,
      drift: driftIds,
    });
  }, [
    onSummary, capability, endpoint, scan, rows.length, traceOnly.length, scannedAt, scanError,
    wiredActive, missingAuthActive, manualActive, readFailedActive, stoppedActive, pendingRows.length,
    pendingDetail, checked, failed, history, driftIds, conflictActive, invalidActive,
  ]);
  const wireTargets = rows.filter(canWire);
  const snippetTargets = rows.filter((r) => !canWire(r) && (r.state !== 'wired' || needsClientId(r)));
  const stdioTargets = rows.filter(canStdio);
  const batchLabel = wireTargets.length > 0
    ? `⚡ 一键适配全部（自动 ${wireTargets.length}${snippetTargets.length > 0 ? ` + 片段 ${snippetTargets.length}` : ''}）`
    : snippetTargets.length > 0
      ? `⚡ 一键适配全部（生成 ${snippetTargets.length} 份片段）`
      : '⚡ 一键适配全部';
  const batchTitle = capability === 'none'
    ? '浏览器模式无法写入本机配置'
    : disabledReason
      || (rows.length === 0
        ? '未检测到已安装客户端'
        : wireTargets.length > 0
          ? `自动为 ${wireTargets.length} 个可写客户端先备份再写入${snippetTargets.length > 0 ? `，并为 ${snippetTargets.length} 个客户端生成接通片段` : ''}`
          : snippetTargets.length > 0
            ? `没有可自动写入的客户端：为 ${snippetTargets.length} 个客户端生成含令牌片段与接通步骤`
            : '全部客户端已接入，点击可复核');

  const copyAllSnippets = async () => {
    if (!session.sid) { setMessage('请先登录后再复制（HTTP 片段含令牌）'); return; }
    if (rows.length === 0) { setMessage('没有可复制的客户端片段'); return; }
    setBusy('copy-all');
    const parts: string[] = [];
    const failed: string[] = [];
    for (const row of rows) {
      try {
        const r = await hostCall<{ ok: boolean; snippet?: string; error?: string }>(
          'mcp:clientSnippet', row.transport === 'stdio' ? [row.id, session.sid, 'stdio'] : [row.id, session.sid],
        );
        if (r.ok && r.snippet) parts.push(`# ${row.name}\n${r.snippet}`);
        else failed.push(`${row.name}（${r.error ?? '未知原因'}）`);
      } catch (e) {
        failed.push(`${row.name}（${String((e as Error)?.message ?? e)}）`);
      }
    }
    if (parts.length > 0) {
      try {
        await navigator.clipboard.writeText(parts.join('\n\n'));
        setMessage(`已复制 ${parts.length} 份客户端片段（含令牌，请勿外传）` + (failed.length ? `；失败 ${failed.length} 个` : ''));
      } catch {
        setMessage('浏览器拒绝剪贴板：请在详情中逐行复制');
      }
    } else {
      setMessage(`片段生成失败：${failed.join('；') || '未知原因'}`);
    }
    setBusy('');
  };

  const rewriteDrift = async () => {
    if (!session.sid) { setMessage('请先登录后再写入配置'); return; }
    const drifted = rows.filter((r) => driftIds.includes(r.id));
    const targets = drifted.filter((r) => canWire(r));
    if (targets.length === 0) {
      // 2026-12-13：老化记录可能是已卸载/已移除的客户端（不在当前列表）——清掉过期记录，
      // 不能再统一糊一句「漂移客户端均不可自动写入」，那会让人以为列表里 10 家都不能写。
      const names = drifted.map((r) => r.name).filter(Boolean);
      if (names.length === 0) {
        setDriftIds([]);
        setMessage('已清理过期的配置老化记录（对应客户端已不在本机列表中）');
        setBusy('');
        return;
      }
      setMessage(`漂移客户端不可自动写入：${names.join('、')}（请打开详情手工处理）`);
      return;
    }
    setBusy('drift-rewrite');
    let changed = 0;
    for (const row of targets) {
      try {
        const r = await hostCall<WireReply>('mcp:clientWire', [row.id, session.sid]);
        if (r.ok && r.changed) {
          changed += 1;
          justWroteRef.current.add(row.id);
          setDriftIds((prev) => prev.filter((id) => id !== row.id));
          setWritePending((prev) => Array.from(new Set([...prev, row.id])));
          pushEvents([{ at: Date.now(), kind: 'write', status: 'ok', code: '写入', label: `${row.name} · 漂移后重写` }]);
        }
      } catch { /* 汇总到下一次扫描 */ }
    }
    setMessage(`已重写 ${changed} 个漂移配置；其余保持原样`);
    setBusy('');
    await refresh();
  };

  useEffect(() => {
    if (apiRef) apiRef.current = { refresh: (o) => { void refresh(o); }, wireAll: () => { void wireAll(); } };
  });

  if (variant === 'page') {
    const q = query.trim().toLowerCase();
    const match = (r: ClientRow) => !q || [r.name, r.id, r.displayPath ?? ''].some((v) => v.toLowerCase().includes(q));
    const viewRows = rows.filter((r) => match(r) && (
      filter === 'all'
        ? true
        : filter === 'ok'
          ? r.state === 'wired' && r.disabled !== true
          : r.disabled !== true && (r.state !== 'wired' || r.live?.ok === false)
    ));
    const okCount = activeRows.filter((r) => r.state === 'wired').length;
    const issueCount = pendingRows.length;
    const authBadge = (row: ClientRow) => row.hasAuth
      ? { text: '已注入', cls: 'ok' }
      : row.displayPath ? { text: '缺失', cls: 'bad' } : { text: '未取路径', cls: '' };
    const cidText = (row: ClientRow) => row.hasClientId === true ? row.id
      : row.foundClientId ? `不符：${row.foundClientId}`
        : row.displayPath ? '缺失' : '待粘贴';
    const primaryAction = (row: ClientRow) => {
      if (!row.writable || !canWire(row)) return null;
      const label = row.repairable ? '一键修复'
        : liveFailed(row) ? '重写配置'
          : row.state === 'wired' ? '补身份头'
            : row.state === 'missing_auth' ? '补齐令牌' : '一键接入';
      return { label, run: () => wire(row) };
    };

    return (
      <section className="mcp-page-panel" id="mcpClients" data-testid="mcp-clients">
        {writePending.length > 0 && (
          <div className="notice warn" data-testid="mcp-pending">
            <span className="ni">!</span>
            <div><b>配置已写入，等待客户端重载。</b>{writePending.map((id) => rows.find((r) => r.id === id)?.name ?? id).join('、')}</div>
            <div className="right"><button className="btn xs" type="button" onClick={() => { void refresh({ announce: true }); }}>立即核对</button></div>
          </div>
        )}
        {driftIds.length > 0 && (
          <div className="notice" data-testid="mcp-drift">
            <span className="ni">i</span>
            <div><b>{driftIds.length} 个配置已变化。</b>不影响现有连接，需要时重写。</div>
            <div className="right"><button className="btn xs" type="button" disabled={busy !== ''} onClick={() => { void rewriteDrift(); }}>重新写入</button></div>
          </div>
        )}
        {capability === 'none' && (
          <div className="af-alert warn" data-testid="mcp-browser-note">浏览器模式读不到本机配置；请在桌面端打开。</div>
        )}
        {scanError && <div className="af-alert bad" data-testid="mcp-scan-error">读取本机配置失败：{scanError}</div>}
        {!admin && capability !== 'none' && (
          <div className="af-alert warn" data-testid="mcp-admin-gate">普通成员只读；写入与含令牌片段需管理员。</div>
        )}
        {scan?.live && scan.live.failed > 0 && (
          <div className="af-alert bad" data-testid="mcp-live-alert">
            <b>{scan.live.failed}/{scan.live.checked} 个客户端实测失败。</b>
            {scan.live.server?.ok ? `服务端正常（HTTP 200 · ${scan.live.server.tools ?? '?'} 个工具）。` : `服务端也不通：${scan.live.server?.error ?? '未探测'}。`}
          </div>
        )}
        {message && <div className="af-alert" data-testid="mcp-message">{message}</div>}

        <div className="mcp-toolbar" data-testid="mcp-toolbar">
          <div className="chips" data-filter-group="mcp-state">
            <button className={`chip${filter === 'all' ? ' on' : ''}`} type="button" data-filter="all" onClick={() => setFilter('all')}>全部 <b>{rows.length}</b></button>
            <button className={`chip${filter === 'ok' ? ' on' : ''}`} type="button" data-filter="ok" onClick={() => setFilter('ok')}>已接入 <b>{okCount}</b></button>
            <button className={`chip${filter === 'issue' ? ' on' : ''}`} type="button" data-filter="warn" onClick={() => setFilter('issue')}>待处理 <b>{issueCount}</b></button>
          </div>
          <div className="right">
            <input className="input" style={{ width: 172, height: 27 }} placeholder="搜索客户端" aria-label="搜索客户端" value={query} onChange={(e) => setQuery(e.target.value)} />
            <span className="badge" title="每 12 秒静默复检">12 秒轮询</span>
            <button className="btn sm" type="button" data-testid="mcp-copy-all" disabled={!admin || busy !== '' || rows.length === 0} onClick={() => { void copyAllSnippets(); }}>复制全部片段</button>
          </div>
        </div>

        <div className="card flush" id="mcp-table-card">
          {viewRows.length > 0 ? (
            <table className="tbl mcp-table" data-testid="mcp-table" id="mcp-table">
              <thead><tr><th style={{ width: '35%' }}>客户端</th><th style={{ width: '14%' }}>配置状态</th><th style={{ width: '18%' }}>实测</th><th style={{ width: '15%' }}>身份头</th><th style={{ width: '18%', textAlign: 'right' }}>操作</th></tr></thead>
              <tbody>
                {viewRows.map((row) => {
                  const pendingSwitch = pendingList.includes(row.id);
                  const statusText = row.disabled === true ? '客户端已关闭' : pendingSwitch ? '待生效' : STATE_BADGE[row.state];
                  const statusCls = row.disabled === true ? 'bad' : pendingSwitch ? 'warn' : STATE_LABEL[row.state].cls;
                  const lv = liveBadge(row);
                  const rb = runBadge(row);
                  const tb = formBadge(row);
                  const ab = authBadge(row);
                  const action = primaryAction(row);
                  const isOpen = expandedId === row.id;
                  return (
                    <Fragment key={row.id}>
                      <tr data-client={row.id} data-state={row.state}>
                        <td>
                          <div className="client-cell">
                            <div className="client-icon">{row.name.slice(0, 2).toUpperCase()}</div>
                            <div style={{ minWidth: 0 }}>
                              <div className="nm" data-testid={`client-${row.id}`}>{row.name}</div>
                              <div className="path" title={row.displayPath ?? '无稳定配置路径'}>{row.displayPath ?? '无稳定配置路径'}</div>
                              <div className="client-flags">
                                <span className={`af-badge ${rb.cls}`} data-testid={`run-${row.id}`} title={rb.title}>{rb.text}</span>
                                <span className={`af-badge ${tb.cls}`} data-testid={`transport-${row.id}`} title={tb.title}>{tb.text}</span>
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className={`badge ${statusCls}`} data-testid={`state-${row.id}`} title={STATE_LABEL[row.state].text}>{statusText}</span>
                          <div className="mini">{row.configMtime ? `配置 ${formatClock(row.configMtime)}` : '配置时间未取数'}</div>
                          {row.repairable && <span className="af-badge warn" data-testid={`repairable-${row.id}`} title="BOM/注释/尾逗号可无损修复">可修复</span>}
                        </td>
                        <td>
                          <span className={`badge ${lv.cls}`} data-testid={`live-${row.id}`} title={lv.title}>{lv.text}</span>
                          <div className="mini">{row.live?.ms !== undefined ? `${row.live.ms}ms` : row.live ? formatClock(row.live.at) : '未实测'}</div>
                        </td>
                        <td>
                          <span className={`badge ${ab.cls}`} title={row.hasAuth ? '配置里已有 Authorization' : '配置里没有 Authorization'}>{ab.text}</span>
                          <div className="mini mono" data-testid={`clientid-${row.id}`} title={`X-Memagent-Client：${cidText(row)}`}>X-Memagent-Client：{cidText(row)}</div>
                        </td>
                        <td>
                          <div className="row-end" style={{ justifyContent: 'flex-end' }}>
                            <button className="btn xs" type="button" data-testid={`detail-${row.id}`} onClick={() => setExpandedId(isOpen ? '' : row.id)}>{isOpen ? '收起' : '详情'}</button>
                            {row.writable && <button className="btn xs" type="button" data-act="mcp-copy" disabled={!admin || busy !== ''} onClick={() => copySnippet(row)}>复制片段</button>}
                            {!row.writable && <button className="btn xs primary" type="button" data-act="mcp-copy" disabled={!admin || busy !== ''} onClick={() => copySnippet(row)}>复制片段</button>}
                            {action && <button className="btn xs primary" type="button" data-act="mcp-wire" data-testid={`wire-${row.id}`} disabled={!admin || busy !== ''} onClick={action.run}>{action.label}</button>}
                            {!action && row.writable && <button className="btn xs" type="button" onClick={() => { void refresh({ announce: true }); }} title="重新扫描并实测全部客户端">复测</button>}
                          </div>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="mcp-detail"><td colSpan={5}><div className="inner">
                          <div>
                            <div className="guide" data-testid={`guide-${row.id}`}><b>{row.name}</b> · {guideFor(row, endpoint)}</div>
                            <div className="endpoint" style={{ marginTop: 7 }}><span>{endpoint}</span><span className="right"><button className="btn xs" type="button" onClick={() => { void navigator.clipboard?.writeText(endpoint); }}>复制</button></span></div>
                            {row.error && <div className="af-alert bad" style={{ marginTop: 6 }}>{row.error}</div>}
                            {snippets[row.id] && <pre className="af-pre" data-testid={`snippet-${row.id}`}>{snippets[row.id]}</pre>}
                            {row.note && <div className="af-note" style={{ marginTop: 6 }}>{row.note}</div>}
                            {manualHintId === row.id && <div className="af-alert warn" data-testid={`manual-hint-${row.id}`}><b>手动打开位置：</b>{MCP_MANUAL_HINT}</div>}
                          </div>
                          <div className="af-stack" style={{ gap: 6 }}>
                            <span className="af-note">触发规则：{row.rulesHint}</span>
                            {row.foundUrl && row.state === 'conflict' && <span className="af-note">当前指向：{row.foundUrl}</span>}
                            <div className="af-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                              {canStdio(row) && <button className="af-btn sm" type="button" data-testid={`stdio-${row.id}`} disabled={!admin || busy !== ''} onClick={() => { void toStdio(row); }}>改用免令牌</button>}
                              {row.writable && row.format !== 'json' && row.format !== 'toml' && <span className="af-badge" data-testid={`stdio-na-${row.id}`}>免令牌不适用</span>}
                              {row.disabled === true && row.format === 'json' && !pendingSwitch && <button className="af-btn sm" type="button" disabled={!session.sid || busy !== ''} onClick={() => enableSwitch(row)}>一键打开</button>}
                              {pendingSwitch && <button className="af-btn sm" type="button" onClick={() => setManualHintId(row.id)}>去设置手动打开</button>}
                              {needsFixHint(row) && <button className="af-btn sm" type="button" data-testid={`fix-hint-btn-${row.id}`} onClick={() => setFixHintId(fixHintId === row.id ? '' : row.id)}>{fixHintId === row.id ? '收起' : '怎么处理'}</button>}
                            </div>
                            {fixHintId === row.id && needsFixHint(row) && <div className="af-alert warn" data-testid={`fix-hint-${row.id}`}>{guideFor(row, endpoint)}{row.error ? `（${row.error}）` : ''}</div>}
                          </div>
                        </div></td></tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="empty" data-testid="mcp-empty">
              <div className="ec">0</div>
              <b>{rows.length === 0 ? '未发现 MCP 客户端' : '没有匹配的客户端'}</b>
              <span>{rows.length === 0 ? '本机没有可读配置，也没有安装痕迹。' : '调整筛选或清空搜索。'}</span>
              <button className="btn sm" type="button" onClick={() => { setQuery(''); setFilter('all'); void refresh({ announce: true }); }}>重新扫描</button>
            </div>
          )}
        </div>

        <div className="grid-2" style={{ marginTop: 10 }}>
          <section className="card">
            <div className="card-hd"><h2>仅安装痕迹</h2><span className="badge">{traceOnly.length} 个</span></div>
            <div className="card-bd">
              {traceOnly.length > 0 ? traceOnly.map((r) => (
                <div className="found-row" key={r.id}><b className="name">{r.name}</b><span className="badge warn">配置缺失</span><span className="meta"><span className="mini">不计入接入状态</span></span></div>
              )) : <div className="note">无。</div>}
            </div>
          </section>
          <section className="card">
            <div className="card-hd"><h2>待生效</h2><span className="badge warn">{writePending.length} 个</span><span className="right mini">12 秒轮询</span></div>
            <div className="card-bd">
              {writePending.length > 0 ? writePending.map((id) => {
                const row = rows.find((r) => r.id === id);
                return <div className="found-row" key={id}><b className="name">{row?.name ?? id}</b><span className="badge warn">等待重载</span><span className="meta"><button className="btn xs" type="button" onClick={() => { void refresh({ announce: true }); }}>立即核对</button></span></div>;
              }) : <div className="note">无。</div>}
            </div>
          </section>
        </div>

        <details className="af-det" style={{ marginTop: 8 }}>
          <summary>高级操作</summary>
          <div className="det-b af-row" style={{ gap: 6 }}>
            <button className="af-btn sm" type="button" data-act="mcp-stdio-all" data-testid="mcp-stdio-all" disabled={!admin || busy !== '' || scanning || stdioTargets.length === 0} onClick={() => { void toStdioAll(); }}>全部改用免令牌（{stdioTargets.length}）</button>
            <button className="af-btn sm" type="button" data-act="mcp-refresh" disabled={capability === 'none' || scanning} onClick={() => { setMessage(''); void refresh({ announce: true }); }}>{scanning ? '扫描中…' : '刷新状态'}</button>
          </div>
        </details>
      </section>
    );
  }

  return (
    <section className="af-panel" id="mcpClients" data-testid="mcp-clients">
      <div className="af-ph">
        <h3>MCP 客户端接入状态</h3>
        <span className="hint">
          真实读取本机配置文件
          {scannedAt && (
            <span data-testid="mcp-scanned-at" title="最近一次真实扫描本机配置的时间（UTC+08:00）">
              {' '}· 上次扫描 {scannedAt}（UTC+08:00）
            </span>
          )}
        </span>
        <button
          className="af-btn pri sm" type="button" data-act="mcp-wire-all" data-testid="mcp-wire-all"
          disabled={!admin || busy !== '' || scanning || capability === 'none' || rows.length === 0}
          title={batchTitle}
          onClick={() => { void wireAll(); }}
        >
          {busy === 'wire-all' ? '适配中…' : batchLabel}
        </button>
        <button
          className="af-btn sm" type="button" data-act="mcp-refresh"
          disabled={capability === 'none' || scanning}
          title={capability === 'none' ? '浏览器模式无法读取本机配置' : '重新读取本机客户端配置与安装痕迹'}
          onClick={() => { setMessage(''); void refresh({ announce: true }); }}
        >
          {scanning ? '扫描中…' : '刷新状态'}
        </button>
        <button
          className="af-btn sm" type="button" data-act="mcp-stdio-all" data-testid="mcp-stdio-all"
          disabled={!admin || busy !== '' || scanning || capability === 'none' || stdioTargets.length === 0}
          title={capability === 'none'
            ? '浏览器模式无法写入本机配置'
            : disabledReason
              || (stdioTargets.length === 0
                ? '可写的客户端都已经是 stdio 零维护形态（或配置冲突/无法解析需先手工修正）'
                : `把 ${stdioTargets.length} 个客户端改成 stdio 零维护形态：配置里不再有令牌，`
                  + '桥接脚本每次现读数据根的 keys/mcp-token.txt —— 此后令牌轮换 / 数据根搬家都不用重写配置（逐行备份原文件）')}
          onClick={() => { void toStdioAll(); }}
        >
          {busy === 'stdio-all' ? '改写中…' : `⇄ 全部改用免令牌（${stdioTargets.length}）`}
        </button>
      </div>

      <div className="af-pb af-stack" style={{ gap: 8 }}>
        <div className="af-row">
          <span className="af-pill" data-testid="mcp-endpoint">{endpoint}</span>
          <span className="af-badge">
            {capability === 'none' ? '浏览器模式（只读说明）' : scanError ? '扫描失败' : scanning ? '扫描中…' : '本机配置真扫'}
          </span>
          {scan?.live?.server && (
            <span
              className={scan.live.server.ok ? 'af-badge ok' : 'af-badge bad'}
              data-testid="mcp-server-live"
              title={`用当前 mcp-token.txt 实测本机 MCP 端点：HTTP ${scan.live.server.status}${scan.live.server.error ? ` · ${scan.live.server.error}` : ''}（${formatClock(scan.live.server.at)} UTC+08:00）`}
            >
              {scan.live.server.ok ? `服务端 ✓ ${scan.live.server.tools ?? '?'} 工具` : `服务端 ✗ ${scan.live.server.status || '不可达'}`}
            </span>
          )}
        </div>

        {capability === 'none' && (
          <div className="af-alert warn" data-testid="mcp-browser-note">
            浏览器模式无法读取本机客户端配置，因此不列出任何客户端、也不显示「已接入」。请在桌面端打开本页并点「刷新状态」。
          </div>
        )}
        {scanError && (
          <div className="af-alert bad" data-testid="mcp-scan-error">
            读取本机配置失败：{scanError}（下方不展示客户端状态，避免把未知当成「已接入」）
          </div>
        )}
        {!admin && capability !== 'none' && (
          <div className="af-alert warn" data-testid="mcp-admin-gate">
            普通成员只读；复制含令牌片段与一键写入需管理员（主进程按登录会话二次校验）。
          </div>
        )}
        {scan?.live && scan.live.failed > 0 && (
          <div className="af-alert bad" data-testid="mcp-live-alert">
            <b>⚠ 实测连通异常（{formatClock(scan.live.at)}，UTC+08:00）：</b>
            {scan.live.failed}/{scan.live.checked} 个客户端用<b>自己配置里的令牌</b>调 tools/list 失败——
            {scan.live.server?.ok
              ? `服务端本身正常（HTTP 200 · ${scan.live.server.tools ?? '?'} 个工具），是客户端配置里的令牌过期/路径不对。`
              : `服务端自己也不通（${scan.live.server?.error ?? '未探测'}），先看桌面端是否在运行、8204 是否被占用。`}
            点对应行的「补齐令牌」，或右上「⚡ 一键适配全部」统一重写；本面板每轮自动复检（循环检测）。
          </div>
        )}
        {message && <div className="af-alert" data-testid="mcp-message">{message}</div>}

        {rows.length > 0 && (
          <p className="af-note" data-testid="mcp-state-summary">
            <b>七态总览（本机真扫）：</b>
            {(Object.keys(STATE_LABEL) as McpWireState[]).map((s) => (
              <span key={s} style={{ marginLeft: 8, whiteSpace: 'nowrap' }} data-testid={`mcp-state-${s}`}>
                {STATE_BADGE[s]} <b>{stateCounts[s]}</b>
              </span>
            ))}
          </p>
        )}

        {rows.length > 0 ? (
          <div className="af-scrollx" id="mcp-client-rows">
            <table className="af-table" data-testid="mcp-table">
              <thead>
                <tr>
                  <th>客户端</th><th>配置文件</th><th>状态</th>
                  <th>身份头 X-Memagent-Client</th><th>建议</th><th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const disabledByClient = row.disabled === true;
                  const switchPending = pendingList.includes(row.id);
                  const badge = switchPending
                    ? { text: '已清除标记 · 待生效', cls: 'warn', title: '已清除禁用标记，待客户端重读配置后生效' }
                    : disabledByClient
                      ? { text: '客户端已关闭', cls: 'bad', title: '该客户端在应用内把本服务标成已禁用' }
                      : { text: STATE_BADGE[row.state], cls: STATE_LABEL[row.state].cls, title: STATE_LABEL[row.state].text };
                  const lv = liveBadge(row);
                  const tb = formBadge(row);
                  const rb = runBadge(row);
                  const snippet = snippets[row.id];
                  return (
                    <Fragment key={row.id}>
                      <tr
                        data-client={row.id}
                        data-state={row.state}
                        data-switch={switchPending ? 'pending' : disabledByClient ? 'off' : undefined}
                      >
                        <td>
                          {/* 2026-11-28 用户要求：所有接入 Agent 统一成固定三行（与截图一致）——
                              第一行「名称」、第二行「形态 + 启动态」（未启动紧跟 HTTP 后面）、第三行「实测工具数」。
                              名称独占一行是为了行与行在同一列上对齐：名称长短不同也不会把徽标挤到不同高度。 */}
                          <div className="af-client" data-testid={`client-${row.id}`}>
                            <div className="af-client-name">
                              <b>{row.name}</b>
                            </div>
                            <div className="af-client-form">
                              {/* 2026-11-28 用户要求：启动态在前、形态在后（「已启动」在「HTTP 直连」上面） */}
                              <span className={`af-badge ${rb.cls}`} data-testid={`run-${row.id}`} title={rb.title}>{rb.text}</span>
                              <span className={`af-badge ${tb.cls}`} data-testid={`transport-${row.id}`} title={tb.title}>{tb.text}</span>
                            </div>
                            <div className="af-client-meta">
                              <span className={`af-badge ${lv.cls}`} data-testid={`live-${row.id}`} title={lv.title}>{lv.text}</span>
                            </div>
                          </div>
                        </td>
                        <td className="num" title={row.displayPath ?? '无稳定配置路径'}>
                          {row.displayPath ?? '无稳定配置路径'}
                        </td>
                        <td>
                          <span className={`af-badge ${badge.cls}`} data-testid={`state-${row.id}`} title={badge.title}>
                            {badge.text}
                          </span>
                          {row.repairable && (
                            <span
                              className="af-badge warn"
                              data-testid={`repairable-${row.id}`}
                              title="配置含 UTF-8 BOM/JSONC 注释/尾逗号，读取已无损规范化；点「一键修复并接入」自动写回干净 JSON，无需手工改文件"
                            >
                              格式可一键修复
                            </span>
                          )}
                          {needsFixHint(row) && (
                            <button
                              className="af-btn sm" type="button" data-act="mcp-fix-hint"
                              data-testid={`fix-hint-btn-${row.id}`}
                              title="展开该客户端的具体修复位置与步骤（修复前系统拒绝写入，避免改坏配置）"
                              onClick={() => setFixHintId(fixHintId === row.id ? '' : row.id)}
                            >
                              {fixHintId === row.id ? '收起处理办法' : '怎么处理'}
                            </button>
                          )}
                        </td>
                        <td>
                          {row.hasClientId === true ? (
                            <span className="af-badge ok" title={`配置里已带 ${MCP_CLIENT_HEADER_NAME}: ${row.id}`}>✓ {row.id}</span>
                          ) : row.state === 'wired' && row.foundClientId ? (
                            /* 2026-11-28：有身份头但值不是本客户端（Zcode 曾被写成 deepseek-harness）——
                               服务端会把调用记到别的客户端名下，必须显式说出来并可直接重写。 */
                            <span
                              className="af-badge warn"
                              data-testid={`clientid-wrong-${row.id}`}
                              title={`配置里写的是 ${MCP_CLIENT_HEADER_NAME}: ${row.foundClientId}，与本客户端 id（${row.id}）不符：服务端会把调用归到 ${row.foundClientId} 名下——点本行「补身份头」按正确 id 重写`}
                            >
                              不符：{row.foundClientId}
                            </span>
                          ) : row.state === 'wired' && row.hasClientId === false ? (
                            <span className="af-badge warn" title={`已接入但缺 ${MCP_CLIENT_HEADER_NAME}，服务端只能按 UA 归并调用方`}>缺失</span>
                          ) : (
                            <span className="af-badge">—</span>
                          )}
                        </td>
                        <td className="af-note" data-hint={row.state} data-testid={`guide-${row.id}`}>
                          {guideFor(row, endpoint)}
                        </td>
                        <td>
                          <div className="af-row" style={{ gap: 6 }}>
                            <button
                              className={row.writable ? 'af-btn sm' : 'af-btn sm pri'}
                              type="button" data-act="mcp-copy"
                              disabled={!admin || busy !== ''}
                              title={disabledReason || (row.transport === 'stdio'
                                ? '生成 stdio 启动命令片段（不含令牌，可安全转发）并复制'
                                : '生成含令牌的配置片段并复制（可手工粘贴）')}
                              onClick={() => copySnippet(row)}
                            >
                              复制片段
                            </button>
                            {!row.writable && (
                              /* 2026-11-28 用户要求「把所有动作跟其他卡片对齐」：不可代写的客户端
                                 （Zcode 这类配置存应用内部）原来这个槽位是空的（表格里看着像「–」），
                                 现补一枚等宽徽标说明唯一可行动作，每行的动作列槽位恒定。 */
                              <span
                                className="af-badge"
                                data-testid={`manual-${row.id}`}
                                title={`${row.name} 的配置存在客户端应用内部（无稳定配置文件）：点左侧「复制片段」把 JSON 粘到它的 MCP 设置里即接通，系统无法代写`}
                              >
                                {row.state === 'wired' ? '已手工接入' : '需手工粘贴'}
                              </span>
                            )}
                            {row.writable && (
                              <button
                                className={row.state === 'wired' && !needsClientId(row) && !row.repairable && !liveFailed(row) ? 'af-btn sm off' : 'af-btn sm pri'}
                                type="button" data-act="mcp-wire" data-testid={`wire-${row.id}`}
                                disabled={!admin || busy !== '' || !canWire(row)}
                                title={disabledReason
                                  || (liveFailed(row)
                                    ? `实测失败（HTTP ${row.live?.status ?? '?'}）：配置里的令牌已失效。点此自动备份后，按当前端点与现役令牌重写本服务条目（含身份头），与「补齐令牌」同为修复入口`
                                    : row.repairable
                                      ? '配置含 UTF-8 BOM/JSONC 注释/尾逗号：自动备份原文件后写回干净 JSON 并合并本服务条目，无需手工改配置'
                                      : row.state === 'wired'
                                        ? needsClientId(row)
                                          ? `已接入但缺显式身份头 ${MCP_CLIENT_HEADER_NAME}：备份原文件后补写该头（服务端据此识别调用方，避免多客户端串号）`
                                          : '已接入，无需重复写入'
                                        : row.state === 'conflict' || row.state === 'invalid'
                                          ? '配置冲突/真语法错误：系统不自动覆盖，避免改坏配置'
                                          : '备份原文件后合并写入本服务条目（含身份头）')}
                                onClick={() => wire(row)}
                              >
                                {row.repairable ? '一键修复并接入'
                                  : liveFailed(row) ? '重写配置'
                                    : row.state === 'wired'
                                      ? needsClientId(row) ? '补身份头' : '已接入'
                                      : row.state === 'missing_auth' ? '补齐令牌' : '一键接入'}
                              </button>
                            )}
                            {canStdio(row) && (
                              <button
                                className="af-btn sm" type="button" data-act="mcp-stdio" data-testid={`stdio-${row.id}`}
                                disabled={!admin || busy !== ''}
                                title={disabledReason
                                  || `把 ${row.name} 的配置从「令牌抄在配置里」改成「只写启动命令」：`
                                    + '配置里不再有令牌，桥接脚本每次调用现读数据根的 keys/mcp-token.txt，'
                                    + '此后令牌轮换 / 数据根搬家都不用重写这份配置（写前备份原文件）'}
                                onClick={() => { void toStdio(row); }}
                              >
                                {busy === `stdio:${row.id}` ? '改写中…' : '改用免令牌方式'}
                              </button>
                            )}
                            {row.writable && row.format !== 'json' && row.format !== 'toml' && (
                              /* 槽位恒定：YAML 插件式配置（deepseek harness）不支持本服务改写免令牌形态，
                                 给等宽徽标说明原因，不留空槽——避免同一列上某些行少一个控件。 */
                              <span
                                className="af-badge"
                                data-testid={`stdio-na-${row.id}`}
                                title={`${row.name} 的配置是插件式 YAML（cordis.patch.yml 里的插件声明）：改写成免令牌形态取决于该插件自己的字段，本服务不猜着改；如需免令牌请按该客户端文档配置，当前形态「HTTP 直连」可正常一键接入`}
                              >
                                免令牌不适用
                              </span>
                            )}
                            {disabledByClient && !switchPending && row.format === 'json' && (
                              <button
                                className="af-btn sm pri" type="button" data-act="mcp-enable"
                                disabled={!session.sid || busy !== ''}
                                title={'备份原配置后只清掉禁用标记；客户端不会实时重读配置，仍需手动打开或重新打开软件'}
                                onClick={() => enableSwitch(row)}
                              >
                                一键打开
                              </button>
                            )}
                            {disabledByClient && !switchPending && row.format !== 'json' && (
                              <span className="af-note">该客户端配置不是 JSON，请到设置中手动打开开关</span>
                            )}
                            {switchPending && (
                              <button className="af-btn sm" type="button" data-act="mcp-manual"
                                onClick={() => setManualHintId(row.id)}>
                                去设置手动打开
                              </button>
                            )}
                          </div>
                          {disabledReason !== '' && (
                            <div className="af-note" data-testid={`wire-block-${row.id}`}>
                              {disabledReason === '需管理员' ? '需管理员登录后才能写入配置' : disabledReason}
                            </div>
                          )}
                        </td>
                      </tr>
                      <tr className="aob-detail-row">
                        <td colSpan={6}>
                          {fixHintId === row.id && needsFixHint(row) && (
                            <div className="af-alert warn" data-testid={`fix-hint-${row.id}`}>
                              <b>怎么处理（{row.name}）：</b>
                              <div>{guideFor(row, endpoint)}</div>
                              {row.error && <div>解析错误：{row.error}</div>}
                              <div>修复后点右上「刷新状态」复核；状态恢复为可写后再点本行「一键接入」。</div>
                            </div>
                          )}
                          <details className="af-det" data-testid={`detail-${row.id}`}>
                            <summary>详情 · 触发规则 / 完整指引 / 配置片段</summary>
                            <div className="det-b af-stack" style={{ gap: 6 }}>
                              <span className="af-note">触发规则：{row.rulesHint}</span>
                              {row.foundUrl && row.state === 'conflict' && (
                                <span className="af-note">当前指向：{row.foundUrl}</span>
                              )}
                              {row.note && <span className="af-note">{row.note}</span>}
                              {row.error && <div className="af-alert bad">{row.error}</div>}
                              {manualHintId === row.id && (
                                <div
                                  className="af-alert warn"
                                  data-testid={`manual-hint-${row.id}`}
                                  ref={(el) => { el?.scrollIntoView?.({ block: 'nearest' }); }}
                                >
                                  <b>手动打开位置：</b>{MCP_MANUAL_HINT}
                                </div>
                              )}
                              {snippet && (
                                <pre className="af-pre" data-testid={`snippet-${row.id}`}>
                                  {snippet}
                                </pre>
                              )}
                            </div>
                          </details>
                        </td>
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : capability === 'none' ? (
          <div className="af-empty" data-testid="mcp-empty">
            浏览器模式读不到本机客户端配置：请在桌面端打开本页并点「刷新状态」；未安装的客户端不会占位显示。
          </div>
        ) : scanError ? (
          <div className="af-empty" data-testid="mcp-empty">
            配置读取失败（{scanError}）：为避免把未知当成「已接入」，这里不列出客户端；修复后点「刷新状态」重试。
          </div>
        ) : !scan ? (
          <div className="af-empty" data-testid="mcp-empty">
            尚未完成首轮扫描：点右上「刷新状态」读取本机已安装的 MCP 客户端。
          </div>
        ) : (
          <div className="af-empty" data-testid="mcp-empty">
            未检测到已安装的 MCP 客户端：安装并启动一次客户端后，点「刷新状态」重新扫描。未安装的客户端不再占位显示。
          </div>
        )}

        {traceOnly.length > 0 && (
          <div className="af-note" data-testid="mcp-trace-only" style={{ marginTop: 10 }}>
            <b>仅安装痕迹（{traceOnly.length}）：</b>
            {traceOnly.map((r) => r.name).join('、')}
            —— 这本该有配置文件却读不到（只剩目录），可能已卸载或配置被删；不计入上面「已安装」清单，也不参与接入状态计数。
          </div>
        )}

        <details className="af-det" data-testid="mcp-actions-help">
          <summary>操作说明与实测连通口径</summary>
          <div className="det-b">
            <p className="af-note">
              所有客户端共用同一端点与令牌；提示行（项目背景 / 命中记忆 / Token / 费用）与四段折叠明细由服务端返回，
              接入成功并重启客户端后即生效，无需各客户端单独改造。仅显示本机真实检出的客户端。
              <b>实测连通</b>：每行拿<b>该客户端配置里的令牌</b>真调一次 tools/list，用 HTTP 状态码说话——
              「已接入」只说明配置里写着条目，401 说明令牌过期，两者不是一回事；本面板每轮静默复检（循环检测），
              由好变坏时会主动提示。
            </p>
            <p className="af-note">
              <b>复制片段</b>：生成含令牌的配置片段，任何客户端都可粘贴（令牌只在此处一次性展示）；
              <b>一键接入</b>：管理员专用，先备份再合并写入，支持 JSON（Qoder / Claude Code / Cursor / Gemini / Qwen）与 TOML（Codex）；
              <b>一键适配全部</b>：一次处理所有已安装客户端——可写的自动备份写入，无法自动写入的自动生成片段并给出具体接通位置与步骤；
              配置冲突/无法解析时拒绝覆盖。
              <b>改用免令牌方式 / ⇄ 全部改用免令牌</b>：把客户端配置从「HTTP 直连 + 令牌抄在配置里」改成「只写启动命令」
              node &lt;桥接脚本&gt; &lt;引导指针&gt; &lt;端点&gt; &lt;客户端id&gt;——
              配置里<b>不再有令牌</b>，桥接脚本每次调用现读数据根的 keys/mcp-token.txt，
              所以<b>令牌轮换、数据根搬家都不用重写任何客户端配置</b>（脚本落在引导指针同目录，路径本身也不随数据根漂移）。
              <b>补身份头</b>：条目已接入但缺 {MCP_CLIENT_HEADER_NAME} 时出现——服务端据此认出「这次调用来自哪一家」，
              缺了就只能按 User-Agent 归并，多台客户端共用通用 UA（如 Node 的 node）时会把 A 的调用记成 B。
            </p>
          </div>
        </details>

        <p className="af-note">
          写入前自动备份原文件（.bak- 只留最新 3 份）；冲突 / 无法解析一律拒绝覆盖。令牌只在写入时一次性传给受信渲染层，绝不进日志。
          安全说明：片段中的 Authorization 令牌只在此处一次性展示，绝不写入日志/审计；一键写入支持结构稳定的
          JSON（Qoder CN / Claude Code / Cursor / Gemini / Qwen / Trae CN / WorkBuddy）与 TOML（Codex）客户端，
          同名条目指向其它端点时拒绝覆盖。deepseek harness 随宿主 Qoder 下发（对宿主一键接入即自动接通）；
          Zcode 的配置存应用内部存储（表单 / JSON 两种方式，无文件面不代写），「复制片段」输出的 mcpServers JSON 可整段粘贴进其 JSON 标签页，保存即接通。
          服务端召回审计会记录调用方（client），可在审计页按 Agent 核验是否真的调用了记忆库。
          stdio 形态下配置里没有凭据：桥接脚本按「引导指针 → 数据根 → keys/mcp-token.txt」现查令牌，
          指针与脚本同放 %APPDATA%\MultiAgent Memory（跨数据根迁移不变），所以迁移/轮换都不需要再动客户端。
        </p>
      </div>
    </section>
  );
}

export default McpClientsPanel;
