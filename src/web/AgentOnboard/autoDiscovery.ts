// 登录自动发现链路（批次16）：三路真实信号合并 + 对可写 JSON 客户端自动写入 MCP。
//  ① hostScan:run        —— 本机进程 / MCP 注册表 / agent 配置文件（宿主真扫）
//  ② hostAgentDetect:run —— 五路安装痕迹（CLI where/which / 安装目录 exe / 开始菜单 / 配置 / 注册表卸载项）
//  ③ mcp:clients         —— 各 MCP 客户端配置文件真实内容（wired/missing_auth/…）
// 纯浏览器无宿主能力 → 如实返回失败（绝不使用内核模拟冒充本机命中）。
import type {
  BadgeClass, DiscoveredAgent, InstalledAgent,
} from '../../types/agentOnboard.ts';
import type { HostScanResult } from '../../desktop/hostScan.ts';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import {
  MCP_ENDPOINT, findMcpSpecByName, type McpClientSpec, type McpWireState,
} from '../../agentOnboard/mcpClients.ts';
import type { OnboardMcpSummary } from './onboardState.ts';
import { currentSessionId } from '../shared/session.ts';
import { isDesktopAppClient } from '../../shared/desktopAppClients.ts';

export interface McpClientRow {
  id: string;
  name: string;
  state: McpWireState;
  writable: boolean;
  format: string;
  installed: boolean;
  displayPath?: string | null;
  error?: string;
  foundUrl?: string;
  /** true = 结构嗅探出来的运行时配方（`auto:<slug>`）：新装 Agent 没登记配方，但安装目录里读到了 MCP 服务表 */
  auto?: boolean;
  /** 客户端应用内的「已禁用」标记（显式 true 才有）；自动发现不据此伪造已接入 */
  disabled?: boolean;
  /** 2026-12-12 方案 A：配置是否已声明严格召回门禁头。false = 老配置，一键接入会补齐 */
  hasStrictGate?: boolean;
  /** 主进程拿该客户端配置里的令牌实测 tools/list 的结果；缺省=没读到令牌，不冒充连通 */
  live?: { ok: boolean; status: number; tools?: number; error?: string; at: number; ms?: number; via?: 'config' | 'host' | 'current' };
  tokenState?: 'live' | 'stale' | 'unknown';
}

/** 发现信号开关（设计与扫描页一致；关掉的信号不参与本轮发现） */
export interface DiscoverSignals {
  mcp?: boolean;
  proc?: boolean;
  hb?: boolean;
  manual?: boolean;
}

export interface HostInstallScan {
  found: InstalledAgent[];
  /** 软证据（配置目录存在，仅证明「用过」）：不建卡，供页面区分「未安装」与「安装痕迹缺失」 */
  softFound?: InstalledAgent[];
  probes: Record<string, string>;
  err: string | null;
}

export interface LocalAgentScan {
  /** 至少一路真实扫描成功（零命中仍是成功扫描） */
  ok: boolean;
  capability: 'native' | 'bridge' | 'none';
  source: 'host' | 'browser';
  discovered: DiscoveredAgent[];
  installed: InstalledAgent[];
  installedProbes: Record<string, string>;
  mcpClients: McpClientRow[];
  endpoint: string;
  /** 通用嗅探报告（2026-12-13）：命中的配置文件 / 未命中时的候选文件清单（页面据此如实说「需手工」） */
  autoSniff?: { sniffed: Record<string, string>; candidates: Record<string, string[]> };
  /** 各路扫描的真实失败原因 */
  errors: string[];
  scannedAt: number;
}

const BADGE_RANK: Record<BadgeClass, number> = { p0: 0, p1: 1, p2: 2, p3: 3 };

function keyOf(name: string): string {
  return name.trim().toLowerCase();
}

function errText(e: unknown): string {
  return (e as Error)?.message ?? String(e);
}

function mergeDiscovered(
  hostFound: HostScanResult['found'],
  installed: InstalledAgent[],
): DiscoveredAgent[] {
  const byName = new Map<string, DiscoveredAgent>();
  for (const f of installed) {
    byName.set(keyOf(f.agent), {
      name: f.agent,
      badge: f.badge,
      label: f.label,
      signal: `安装痕迹（${f.via}）· ${f.source}`,
      bound: true,
      ok: true,
      source: 'host',
      installHit: true,
    });
  }
  for (const f of hostFound) {
    const key = keyOf(f.name);
    const hit = byName.get(key);
    const signal = `${f.signal} · ${f.source}`;
    if (!hit) {
      byName.set(key, {
        name: f.name, badge: f.badge, label: f.label, signal, bound: true, ok: true,
        source: 'host', installHit: true,
      });
    } else {
      hit.installHit = true;
      if (!hit.signal.startsWith(f.signal)) hit.signal = `${signal}；${hit.signal}`;
    }
  }
  return [...byName.values()].sort((a, b) => BADGE_RANK[a.badge] - BADGE_RANK[b.badge]);
}

function signalEnabled(signals: DiscoverSignals | undefined, key: keyof DiscoverSignals): boolean {
  return signals?.[key] !== false;
}

/**
 * 三路真实扫描并合并。Promise.allSettled：任一路失败不影响其它路，
 * 失败原因全部带出（UI 如实展示，绝不把失败当「未安装」）。
 */
export async function scanLocalAgents(signals?: DiscoverSignals): Promise<LocalAgentScan> {
  const capability = hostCapability();
  const base: LocalAgentScan = {
    ok: false, capability, source: capability === 'none' ? 'browser' : 'host',
    discovered: [], installed: [], installedProbes: {}, mcpClients: [],
    endpoint: MCP_ENDPOINT, errors: [], scannedAt: Date.now(),
  };
  if (capability === 'none') {
    return { ...base, errors: ['非桌面壳环境：浏览器无法读取本机进程/安装痕迹，请使用桌面应用'] };
  }

  const hostOn = signalEnabled(signals, 'mcp') || signalEnabled(signals, 'proc') || signalEnabled(signals, 'hb');
  const mcpOn = signalEnabled(signals, 'mcp');
  // 2026-12-13 通用接入（B 层）：MCP 扫描必须等安装扫描出结果——未登记配方的新装 Agent
  // 要把自己的安装目录交给主进程做结构嗅探，扫不到目录就没法自动接入。
  const [hostR, installR] = await Promise.allSettled([
    hostOn
      ? hostCall<HostScanResult>('hostScan:run')
      : Promise.resolve({ found: [], probes: {}, platform: 'win32', ok: true, scannedAt: Date.now() }),
    hostCall<HostInstallScan>('hostAgentDetect:run'),
  ]);

  const errors: string[] = [];
  let hostOk = false;
  let hostFound: HostScanResult['found'] = [];
  if (hostR.status === 'fulfilled' && hostR.value) {
    const allFound = Array.isArray(hostR.value.found) ? hostR.value.found : [];
    // 聊天类桌面端（ima/豆包/千问/元宝/Kimi）不是 Agent：不进 Agent 接入（2026-12-12 用户口径）
    hostFound = allFound.filter((f) => signalEnabled(signals, f.signal as keyof DiscoverSignals) && !isDesktopAppClient(f.name));
    hostOk = hostR.value.ok === true || hostFound.length > 0;
    if (!hostR.value.ok) {
      const probes = hostR.value.probes
        ? Object.entries(hostR.value.probes).filter(([, v]) => String(v).startsWith('失败'))
        : [];
      errors.push(`宿主扫描部分失败${probes.length ? `（${probes.map(([k, v]) => `${k}=${v}`).join('; ')}）` : ''}`);
    }
  } else {
    errors.push(`宿主扫描失败：${hostR.status === 'rejected' ? errText(hostR.reason) : '无返回'}`);
  }

  let installOk = false;
  let installed: InstalledAgent[] = [];
  let installedProbes: Record<string, string> = {};
  if (installR.status === 'fulfilled' && installR.value) {
    installOk = true;
    const raw = Array.isArray(installR.value.found) ? installR.value.found : [];
    installed = raw.filter((f) => f && typeof f.agent === 'string' && f.agent.trim() && !isDesktopAppClient(f.agent));
    installedProbes = installR.value.probes && typeof installR.value.probes === 'object'
      ? installR.value.probes
      : {};
    if (installR.value.err) errors.push(`安装痕迹探测部分失败：${installR.value.err}`);
  } else {
    errors.push(`安装痕迹探测失败：${installR.status === 'rejected' ? errText(installR.reason) : '无返回'}`);
  }

  // 未登记配方、但能定位安装目录的新装 Agent → 交给主进程做 MCP 配置结构嗅探（B 层）。
  // 已登记配方的客户端仍走原路径，不重复嗅探（避免对同一目录反复读文件）。
  const genericAgents = installed
    .filter((f) => typeof f.installDir === 'string' && f.installDir !== '' && !mcpSpecForAgent(f.agent))
    .map((f) => ({ name: f.agent, dirs: [f.installDir as string] }));
  const mcpR = mcpOn
    ? await (async (): Promise<{
      status: 'fulfilled';
      value: {
        endpoint?: string; clients?: McpClientRow[];
        autoSniff?: { sniffed: Record<string, string>; candidates: Record<string, string[]> };
      };
    } | { status: 'rejected'; reason: unknown }> => {
      try {
        const v = await hostCall<{
          endpoint?: string; clients?: McpClientRow[];
          autoSniff?: { sniffed: Record<string, string>; candidates: Record<string, string[]> };
        }>('mcp:clients', [currentSessionId(), genericAgents.length > 0 ? { genericAgents } : undefined]);
        return { status: 'fulfilled', value: v };
      } catch (e) {
        return { status: 'rejected', reason: e };
      }
    })()
    : { status: 'fulfilled' as const, value: { endpoint: MCP_ENDPOINT, clients: [] as McpClientRow[], autoSniff: undefined } };

  let mcpClients: McpClientRow[] = [];
  let endpoint = MCP_ENDPOINT;
  let autoSniff: LocalAgentScan['autoSniff'];
  if (mcpR.status === 'fulfilled' && mcpR.value) {
    mcpClients = Array.isArray(mcpR.value.clients) ? mcpR.value.clients : [];
    if (typeof mcpR.value.endpoint === 'string' && mcpR.value.endpoint) endpoint = mcpR.value.endpoint;
    if (mcpR.value.autoSniff) autoSniff = mcpR.value.autoSniff;
  } else {
    errors.push(`MCP 客户端配置扫描失败：${mcpR.status === 'rejected' ? errText(mcpR.reason) : '无返回'}`);
  }

  const discovered = mergeDiscovered(hostFound, installed);
  // MCP 真实连通：拿客户端配置里的令牌实测 tools/list（主进程 live）；
  // 没有 live 就是「未验证」，不能把配置存在（wired）当成已连通。
  for (const d of discovered) {
    const spec = mcpSpecForAgent(d.name);
    // 未登记配方 → 认结构嗅探出的运行时配方行（同名、auto=true），实测口径一致
    const row = spec
      ? mcpClients.find((c) => c.id === spec.id)
      : mcpClients.find((c) => c.auto === true && c.name === d.name);
    if (row?.live) {
      d.mcp = {
        checked: true,
        ok: row.live.ok === true,
        ...(row.live.error ? { reason: row.live.error } : {}),
        ...(typeof row.live.tools === 'number' ? { tools: row.live.tools } : {}),
        // 2026-12-13：卡片统计要用真实样本（通过率/平均耗时/最近检测），这里把实测耗时与时间一并带出
        ...(typeof row.live.ms === 'number' ? { ms: row.live.ms } : {}),
        ...(typeof row.live.at === 'number' ? { at: row.live.at } : {}),
      };
    }
  }
  return {
    ...base,
    ok: hostOk || installOk,
    discovered,
    installed,
    installedProbes,
    mcpClients,
    endpoint,
    ...(autoSniff ? { autoSniff } : {}),
    errors,
    scannedAt: Date.now(),
  };
}

/** agent 名 → MCP 客户端配方（含别名；未收录 → undefined） */
export function mcpSpecForAgent(name: string): McpClientSpec | undefined {
  return findMcpSpecByName(name);
}

/**
 * 对「已连通」的 agent 自动写入 MCP 配置（仅管理员 + 已知结构客户端，JSON/TOML 均可）。
 * 客户端未收录/未知格式 → 记「需手工」，不伪造已接入；
 * 冲突/无法解析/无会话/无权限 → 记失败并带真实原因。
 */
export async function autoWireMcpForAgents(
  agentNames: string[],
  scan: Pick<LocalAgentScan, 'capability' | 'mcpClients' | 'endpoint'>,
  session: { sid: string | null; role: 'admin' | 'member' | null },
): Promise<OnboardMcpSummary> {
  const summary: OnboardMcpSummary = {
    endpoint: scan.endpoint,
    wired: [], changed: [], manual: [], failed: [],
  };
  const seen = new Set<string>();
  for (const name of agentNames) {
    const key = keyOf(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const spec = mcpSpecForAgent(name);
    // 2026-12-13 通用接入：没登记配方时，认结构嗅探出的运行时配方（同名 + auto）。
    // 都不是 MCP 客户端（如 Amp/iFlow）：无配置可写，不计入（与既有口径一致，不污染「需手工」名单）。
    const autoRow = spec ? undefined : scan.mcpClients.find((c) => c.auto === true && c.name === name);
    if (!spec && !autoRow) continue;
    const clientId = spec ? spec.id : autoRow!.id;
    const clientName = spec ? spec.name : autoRow!.name;
    if (spec && !spec.writable) {
      summary.manual.push(spec.name);
      continue;
    }
    const row = spec
      ? scan.mcpClients.find((c) => c.id === spec.id)
      : autoRow;
    // 2026-12-12 方案 A：老配置虽是 wired，但缺 x-memagent-recall-gate: strict 时也要走一次
    // mcp:clientWire 补齐门禁头（wire 幂等，内容相同不写盘）。有门禁头才跳过，避免每次登录空写。
    if (row?.state === 'wired' && row.hasStrictGate !== false) {
      summary.wired.push(clientName);
      continue;
    }
    if (row?.state === 'conflict') {
      summary.failed.push({ client: clientName, reason: `同名条目指向其它端点（${row.foundUrl ?? '未填写'}），拒绝覆盖` });
      continue;
    }
    if (row?.state === 'invalid') {
      summary.failed.push({ client: clientName, reason: `配置文件无法解析：${row.error ?? '格式错误'}` });
      continue;
    }
    if (scan.capability === 'none') {
      summary.failed.push({ client: clientName, reason: '浏览器模式无法写本机配置' });
      continue;
    }
    if (!session.sid) {
      summary.failed.push({ client: clientName, reason: '无登录会话，无法校验管理员权限' });
      continue;
    }
    if (session.role !== 'admin') {
      summary.failed.push({ client: clientName, reason: '需管理员权限才能写入 MCP 配置' });
      continue;
    }
    try {
      const r = await hostCall<{ ok: boolean; changed?: boolean; error?: string }>(
        'mcp:clientWire', [clientId, session.sid],
      );
      if (r?.ok) {
        summary.wired.push(clientName);
        if (r.changed) summary.changed.push(clientName);
      } else {
        summary.failed.push({ client: clientName, reason: r?.error ?? '写入失败（未知原因）' });
      }
    } catch (e) {
      summary.failed.push({ client: clientName, reason: `写入失败：${errText(e)}` });
    }
  }
  return summary;
}


