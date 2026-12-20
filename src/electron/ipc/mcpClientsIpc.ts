// MCP 客户端接入 IPC（批次160 QUAL-07 第二批：从 main.ts §6c 抽出；main.ts 里 registerMcpClientsIpc(token) 调用点未改）
//
// 令牌只在返回值出现一次，日志只记客户端/路径/备份与结果，绝不记令牌（口径与抽出前一致）。
// 依赖注入：handleIpc/requireAdmin/requireSession/actionLog/queryAudit 与两个路径 getter（APP_DATA_DIR / DATA_ROOT_POINTER
// 由 main.ts bootstrap 赋值，不能在此静态 import main.ts）。
import type { IpcMainInvokeEvent } from 'electron';
import { dirname } from 'node:path';
import { IPC } from '../ipcChannels.ts';
import {
  applyRecallEvidence, enableMcpClient, inheritedHostOf, readStoredToken, scanMcpClients, setAutoMcpSpecs,
  snippetForClient, wireMcpClient,
} from '../mcpClients.ts';
import { buildAutoMcpSpecs, genericUserDirs, sanitizeGenericAgents } from '../mcpSniff.ts';
import { resolveRecallCardSource } from '../dshProfile.ts';
import { attachLiveProbe } from '../mcpProbe.ts';
import { probeRunningClients } from '../clientProcess.ts';
import { ensureMcpBridgeScript } from '../mcpBridgeScript.ts';
import { MCP_ENDPOINT } from '../../agentOnboard/mcpClients.ts';
import type { ActionLogOptions } from '../../shared/actionLog.ts';
import type { TenantContext } from '../../types/home.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

export interface McpClientsIpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireAdmin: (sessionId: unknown, channel: string) => Gate;
  requireSession: (sessionId: unknown, channel: string, level?: 'warn' | 'info') => Gate;
  actionLog: (scope: string, action: string, detail?: unknown, opts?: ActionLogOptions) => unknown;
  queryAudit: (filter: { action: 'recall' }) => Promise<Array<{ ts: number; detail?: unknown }>>;
  getAppDataDir: () => string | null;
  getDataRootPointer: () => string | null;
}

export function registerMcpClientsIpc(token: string, deps: McpClientsIpcDeps): void {
  const { handleIpc, requireAdmin, requireSession, actionLog, queryAudit, getAppDataDir, getDataRootPointer } = deps;
  /**
   * stdio 接入目标（2026-11-18）：桥接脚本放**引导指针同目录**，指针按设计永不搬，
   * 所以这条绝对路径跨数据根迁移/重装都稳定 —— 客户端配置写一次就不用再改。
   * 令牌与端点都不进配置：脚本运行时读指针 → `<数据根>/keys/mcp-token.txt`。
   */
  const stdioTarget = (): { bridgePath: string; pointerPath: string; endpoint: string } | { error: string } => {
    const appDataDir = getAppDataDir();
    const pointerPath = getDataRootPointer();
    if (!appDataDir || !pointerPath) {
      return { error: '无法确定应用数据目录（appData），无法生成 stdio 启动命令' };
    }
    return {
      bridgePath: ensureMcpBridgeScript(dirname(pointerPath)),
      pointerPath,
      endpoint: MCP_ENDPOINT,
    };
  };
  handleIpc(IPC.mcpClients, async (_e, sessionId?: string, opts?: { fast?: boolean; genericAgents?: Array<{ name: string; dirs: string[] }> }) => {
    // ②本地诊断：MCP 客户端配置扫描只读本机文件（配置路径/开关/运行态），不涉及账号或租户数据，
    // 因此不再要求登录——登录前也能看开关状态（此前重启后未登录会显示「未知」）。审计证据取不到则退回纯文件口径。
    void sessionId;
    // 2026-12-13 通用接入（B 层）：未登记配方的新装 Agent，按安装目录/用户目录做结构嗅探——
    // 只有真的读到 mcpServers/mcp_servers 服务表才生成 `auto:<slug>` 运行时配方；
    // 读不到不造假，只回候选文件清单，由页面如实标「需手工」。
    let autoSniff: { sniffed: Record<string, string>; candidates: Record<string, string[]> } =
      { sniffed: {}, candidates: {} };
    if (Array.isArray(opts?.genericAgents) && opts.genericAgents.length > 0) {
      try {
        // P3-05（2026-12-18）：先净化渲染层回传的目录（数量/长度/系统根），再叠加主进程推导的用户目录。
        // 合法安装目录可在任意盘符，故不按固定白名单限制，只挡明显不该被嗅探的输入。
        const safeAgents = sanitizeGenericAgents(opts.genericAgents);
        const built = buildAutoMcpSpecs(safeAgents.map((a) => ({
          name: a.name, dirs: [...a.dirs, ...genericUserDirs(a.name)],
        })));
        setAutoMcpSpecs(built.specs);
        autoSniff = { sniffed: built.sniffed, candidates: built.candidates };
      } catch (e) {
        // 嗅探失败不得影响既有客户端扫描：清空运行时配方并记录真实原因
        setAutoMcpSpecs([]);
        actionLog('mcp', 'client-sniff-failed', { error: String((e as Error)?.message ?? e) }, { level: 'warn' });
      }
    } else {
      // 不带 genericAgents 的调用（MCP 面板自身刷新 / 首页快读）**不清空**上次嗅探结果：
      // 否则自动识别的行刚出现又被下一次单路刷新抹掉，用户永远看不到、也点不到接入。
      // 名单的更新只发生在接入流程带 genericAgents 的真实扫描里。
    }
    // 2026-11-22 首页快读：首页「MCP 接入」卡只读配置面（路径/开关/证据），不展示运行态与实测连通。
    // fast=true 跳过 tasklist（同步子进程，实测 0.45–0.5s）与逐客户端 tools/list 探活（最坏数秒），
    // 避免首页首次读数被这两项拖住；「MCP 接入」页仍走完整扫描，数据不缩水。
    const fast = opts?.fast === true;
    // 批次30：召回审计作为接入证据（Zcode 等配置存应用内部的客户端文件扫不到，但真实调用可证明接通）；
    // 审计读不到时退回纯文件扫描，不影响扫描本身。
    let recallEvidence: Parameters<typeof applyRecallEvidence>[1] = [];
    try {
      recallEvidence = (await queryAudit({ action: 'recall' })).map((a) => ({
        ts: a.ts, client: (a.detail as { client?: unknown } | null)?.client,
      }));
    } catch { /* 证据不可用 → 纯文件口径 */ }
    const scan = scanMcpClients({ currentToken: token, recallEvidence });
    // T6：附上桌面客户端软件运行态（CLI 客户端无稳定进程 → 不给值，UI 不显示）。首页快读不需要。
    if (!fast) {
      const running = await probeRunningClients();
      for (const c of scan.clients) {
        if (running[c.id] !== undefined) c.running = running[c.id];
      }
    }
    // 2026-11-18「实测连通」：拿**每个客户端配置里的令牌**真调一次 tools/list，用状态码说话。
    // 为什么必须实测：令牌轮换后 6 个客户端全 401，而 state 是读配置推的、页面照样全绿（当天真实事故）。
    // 同令牌只探一次（多数客户端共用一份），无文件面的客户端不探、如实留空。只读探活，令牌绝不进日志。
    try {
      if (fast) return { ...scan, autoSniff };
      // stdio 客户端配置里没有令牌可读——但它用的就是**当前令牌**（桥接脚本现读同一份 keys/mcp-token.txt），
      // 所以对它们用现役令牌实测才等价于「它启动后能不能调通」；http 客户端仍只认它自己配置里的那份。
      const stdioIds = new Set(scan.clients.filter((c) => c.transport === 'stdio').map((c) => c.id));
      // 2026-11-28 用户要求「不能只显示实测 —，要把工作做完」：
      // 无稳定配置文件的客户端分两种，都必须给出确定结论（而不是留白）——
      //  · 宿主继承（deepseek harness ← Qoder）：用宿主配置里的令牌实测，口径 via='host'
      //  · 纯手工（Zcode，配置存应用内部）：用它要粘贴的那份「现役令牌」实测，口径 via='current'
      // 有配置文件但读不到令牌的（如缺 Authorization）仍不测，如实说「配置里没有令牌」。
      const manualIds = new Set(
        scan.clients.filter((c) => c.displayPath === null && !stdioIds.has(c.id)).map((c) => c.id),
      );
      const resolveToken = (id: string): string | null => {
        if (stdioIds.has(id)) return token;
        const stored = readStoredToken(id);
        if (stored) return stored;
        return manualIds.has(id) ? token : null;
      };
      const viaOf = (id: string): 'config' | 'host' | 'current' | undefined => {
        if (stdioIds.has(id)) return 'current';
        const stored = readStoredToken(id);
        if (stored) return inheritedHostOf(id) ? 'host' : 'config';
        return manualIds.has(id) ? 'current' : undefined;
      };
      const live = await attachLiveProbe(scan.clients, resolveToken, {
        endpoint: scan.endpoint, currentToken: token,
      }, viaOf);
      scan.live = {
        at: Date.now(), checked: live.checked, failed: live.failed,
        ...(live.server ? { server: live.server } : {}),
      };
      if (live.failed > 0) {
        actionLog('mcp', 'client-live-probe-bad', {
          checked: live.checked, failed: live.failed,
          clients: scan.clients
            .filter((c) => c.live && !c.live.ok)
            .map((c) => `${c.id}:${c.live?.status ?? 0}`),
        }, { level: 'warn' });
      }
    } catch { /* 探活是增强信息：失败不得影响扫描本身 */ }
    return { ...scan, autoSniff };
  });
  // 第 3 个参数 = 传输形态（'stdio' 输出**不含令牌**的启动命令片段；缺省/其它 = 原 HTTP 片段）
  handleIpc(IPC.mcpClientSnippet, (_e, id: unknown, sessionId?: string, mode?: unknown) => {
    const gate = requireAdmin(sessionId, IPC.mcpClientSnippet);
    if (!gate.ok) return { ok: false, error: gate.error };
    const wantStdio = mode === 'stdio';
    const target = wantStdio ? stdioTarget() : null;
    if (wantStdio && target && 'error' in target) return { ok: false, error: target.error };
    try {
      return {
        ok: true,
        snippet: wantStdio && target && !('error' in target)
          ? snippetForClient(String(id ?? ''), token, target.endpoint, target)
          : snippetForClient(String(id ?? ''), token),
      };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // 第 3 个参数 = 传输形态（'stdio' = 改成令牌零维护的启动命令；缺省 = 原 HTTP 一键接入）
  handleIpc(IPC.mcpClientWire, (_e, id: unknown, sessionId?: string, mode?: unknown) => {
    const gate = requireAdmin(sessionId, IPC.mcpClientWire);
    if (!gate.ok) return { ok: false, error: gate.error };
    const client = String(id ?? '');
    const wantStdio = mode === 'stdio';
    const target = wantStdio ? stdioTarget() : null;
    if (wantStdio && target && 'error' in target) return { ok: false, error: target.error };
    const r = wireMcpClient(client, token, {
      currentToken: token,
      // DSH 折叠卡插件源目录（打包后走 resources，开发期回落仓库根）；令牌不进这里。
      pluginSourceDir: resolveRecallCardSource() ?? undefined,
      ...(wantStdio && target && !('error' in target)
        ? { mode: 'stdio' as const, bridgePath: target.bridgePath, pointerPath: target.pointerPath }
        : {}),
    });
    actionLog('mcp', 'client-wire', {
      client, mode: wantStdio ? 'stdio' : 'http', ok: r.ok, changed: !!r.changed, path: r.path, backup: r.backupPath,
      ...(r.plugin ? { plugin: { ok: r.plugin.ok, changed: r.plugin.changed, files: r.plugin.files, ...(r.plugin.error ? { error: r.plugin.error } : {}) } } : {}),
      ...(r.error ? { error: r.error } : {}),
    }, { level: r.ok ? 'info' : 'warn' });
    return r;
  });
  handleIpc(IPC.mcpClientEnable, (_e, id: unknown, sessionId?: string) => {
    // 一键打开只清「当前系统用户自己 home 目录、自己客户端配置」里的禁用标记，纯本地自助修复，
    // 不碰租户共享数据与他人配置 → 与扫描（requireSession）同口径，任意登录成员都可修自己的开关。
    // 一键接入/片段（写入含令牌条目）仍需管理员，保持 requireAdmin。
    const gate = requireSession(sessionId, IPC.mcpClientEnable);
    if (!gate.ok) return { ok: false, error: gate.error };
    const client = String(id ?? '');
    const r = enableMcpClient(client);
    // 只记客户端 / 路径 / 备份 / 结果；配置原文与令牌绝不进日志。
    actionLog('mcp', 'client-enable', {
      client, ok: r.ok, changed: !!r.changed, path: r.path, backup: r.backupPath,
      ...(r.error ? { error: r.error } : {}),
    }, { level: r.ok ? 'info' : 'warn' });
    return r;
  });
}

