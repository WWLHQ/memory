// ── 网页对话导出（Webchat）域 IPC + 接收端 + 自动采集器（批次165 QUAL-07 第六批从 main.ts 抽出）──
// 含：chat-exports 目录读写/打开/跟随/站点统计、网页导出状态记账与完整性审计、旧格式导出清理、
// 自研浏览器插件目录同步/引导打开、127.0.0.1 导出接收端（8206 起 +1 探测）与无头自动采集器。
// 目录状态由 collectorService 持有（采集源同一真源），经 get/set 注入；
// 自动采集器与接收端端点是本模块模块级状态，stopWebchatAuto() 供退出清理与 recallHard 读取。
import { app, BrowserWindow, clipboard, dialog, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IPC } from '../ipcChannels.ts';
import { classifiedDir, classifiedPath } from '../../shared/dataLayout.ts';
import { samePath as sameFsPath, siteExportStats } from '../chatExportsLocations.ts';
import { resolveWebchatExtensionDir } from '../webchatExtensionPath.ts';
import { ensureStableExtensionDir } from '../webchatExtensionCopy.ts';
import { createWebchatIngestServer, newWebchatIngestToken, writeWebchatRuntime } from '../webchatIngest.ts';
import { createWebchatAutoCollector, type WebchatAutoCollector } from '../webchatAutoCollect.ts';
import { formatAuditReport, readAuditSnapshots, resolveAuditDir, runAudit } from '../../core/memagent/webchatAuditStore.ts';
import {
  deriveRepairAdvice, deriveRepairSignals, readExportConflicts, resolveExportConflict,
  snapshotMissingTime, type ExportConflict,
} from '../../core/memagent/webchatRepair.ts';
import { purgeWebchatExports, selectWebchatExportMemories } from '../../core/memagent/webchatPurge.ts';
import {
  buildExtensionPageActivationScript, extensionPageActivation, resolveBrowserExecutable, type SupportedBrowser,
} from '../browserLaunch.ts';
import { actionLog } from '../actionLog.ts';
import type { SqliteStorage } from '../../core/memagent/sqliteStorage.ts';
import type { JsVectorBackend } from '../../core/memagent/vector.ts';
import type { TenantContext } from '../../types/home.ts';
import type { VaultExportService } from '../vaultExportService.ts';
import { validateDownloadSubdir } from '../collectorService.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

export const WEBCHAT_INGEST_PORT = 8206;
export const WEBCHAT_INGEST_PORT_PROBE = 9;

export interface WebchatIpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireSessionContext: (sessionId: unknown, channel: string) => TenantContext;
  requireAdminContext: (sessionId: unknown, channel: string) => TenantContext;
  requireSession: (sessionId: unknown, channel: string) => Gate;
  requireAdmin: (sessionId: unknown, channel: string) => Gate;
  l0Fail: (e: unknown) => { ok: false; error: string } & Record<string, unknown>;
  actionLog: typeof actionLog;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
  storage: SqliteStorage;
  vector: JsVectorBackend;
  backupBeforeKernelChange: (reason: string, logAction: string) => Promise<string>;
  userData: string;
  getChatExportsDir: () => string;
  setChatExportsDir: (dir: string) => void;
  pluginChatExportsDir: string | null;
  chatExportsCfgFile: string;
  getDownloadSubdir: () => string;
  setDownloadSubdir: (value: string) => string;
  vaultExport: VaultExportService;
}

/** 阶段 B：网页会话无头采集器（窗口 + 定时器，随进程生命周期；托盘常驻后才能真正常跑） */
let autoCollector: WebchatAutoCollector | null = null;
/** 阶段 B：接收端的实际监听端点（端口被占时 +1 探测，采集器不能硬编码 8206） */
let ingestEndpoint: { port: number; token: string } | null = null;
/** 接收端 HTTP 服务句柄：退出/测试收尾时一并关闭，释放监听端口 */
let ingestServer: { close: (cb?: () => void) => unknown; closeAllConnections?: () => void } | null = null;

export function getWebchatAuto(): WebchatAutoCollector | null {
  return autoCollector;
}

export function stopWebchatAuto(): void {
  autoCollector?.stop();
  autoCollector = null;
  ingestEndpoint = null;
  try {
    ingestServer?.closeAllConnections?.();
    ingestServer?.close();
  } catch {
    // 已关闭 / 未 listen 的服务：忽略
  }
  ingestServer = null;
}

export function registerWebchatIpc(deps: WebchatIpcDeps): void {
  const {
    handleIpc, requireSessionContext, requireAdminContext, requireSession, requireAdmin, l0Fail,
    actionLog, mlog, storage,
  } = deps;
  const getChatExportsDir = deps.getChatExportsDir;

  // 网页版对话导出目录（chat-exports）：渲染层引导页读真实路径 / 打开目录，帮用户把
  // 浏览器插件导出位置指到这里。只回路径与打开结果，不回任何文件内容（内容一律走采集链路）。
  // pluginDir/aligned：把「插件实际写哪」一并回给 UI，让用户看得见两边是否一致，不用自己猜。
  handleIpc(IPC.chatExportsGet, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.chatExportsGet);
    const dir = getChatExportsDir();
    const exists = existsSync(dir);
    const aligned = deps.pluginChatExportsDir
      ? sameFsPath(dir, deps.pluginChatExportsDir, process.platform)
      : null;
    return {
      ok: exists,
      dir,
      pluginDir: deps.pluginChatExportsDir,
      aligned,
      downloadSubdir: deps.getDownloadSubdir(),
      ...(exists ? {} : { error: `采集路径不存在，请点「更换」重新指定导出路径：${dir}` }),
    };
  });
  // 跟随插件落点：把采集目录改回探测到的插件真实写入位置（用户不必自己找路径、也不必改浏览器下载目录）。
  handleIpc(IPC.chatExportsFollow, (_e, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.chatExportsFollow);
    if (!deps.pluginChatExportsDir) {
      return { ok: false, error: '没探测到浏览器下载目录，无法自动跟随；请点「更改路径」手动选。' };
    }
    try {
      mkdirSync(deps.pluginChatExportsDir, { recursive: true });
      writeFileSync(deps.chatExportsCfgFile, `${JSON.stringify({ dir: deps.pluginChatExportsDir }, null, 2)}\n`, {
        encoding: 'utf8', mode: 0o600,
      });
    } catch (err) {
      return { ok: false, error: `跟随失败：${String((err as Error)?.message ?? err)}` };
    }
    deps.setChatExportsDir(deps.pluginChatExportsDir);
    void mlog('collector:chat-exports-follow-plugin', { dir: getChatExportsDir() });
    actionLog('collector', 'chat-exports-follow-plugin', { dir: getChatExportsDir() });
    return { ok: true, dir: getChatExportsDir() };
  });
  // 壳层「网页导出状态」（0.3.0）：读接收端记账文件，给引导卡显示「最近一次网页导出」。
  // 没有记录 = 应用运行以来还没收到过任何网页导出（不是故障，由 UI 说清口径与指引）。
  handleIpc(IPC.webchatExportStatus, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.webchatExportStatus);
    const file = classifiedPath(deps.userData, 'webchat-export-status.json');
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as {
        day?: string; count?: number; recent?: { at: number; site: string; file: string; bytes: number }[];
        updatedAt?: number;
      };
      const recent = Array.isArray(raw.recent) ? raw.recent.slice(0, 10) : [];
      return {
        ok: true,
        todayCount: typeof raw.count === 'number' ? raw.count : 0,
        day: typeof raw.day === 'string' ? raw.day : '',
        last: recent[0] ?? null,
        recent,
      };
    } catch {
      return { ok: true, todayCount: 0, day: '', last: null, recent: [] };
    }
  });
  // 导出来源统计（按站点数 .md）：卡片「导出来源」区按真实目录内容显示，
  // 而不是把七个站点全列一遍让用户自己猜哪家导出过。只回计数，不回文件名/正文。
  handleIpc(IPC.chatExportsSites, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.chatExportsSites);
    const list = (path: string, dirs: boolean): string[] => {
      try {
        return readdirSync(path, { withFileTypes: true })
          .filter((d) => (dirs ? d.isDirectory() : d.isFile()))
          .map((d) => d.name);
      } catch {
        return [];
      }
    };
    const sites = siteExportStats({
      dir: getChatExportsDir(),
      listDirs: (p) => list(p, true),
      listFiles: (p) => list(p, false),
    });
    return { ok: true, dir: getChatExportsDir(), sites, total: sites.reduce((n, s) => n + s.count, 0) };
  });
  // 网页对话导出完整性审计（2026-11-17 用户诉求）：
  // 「请判断一下导出文档和原对话有无差异，是不是全部导出有无遗漏，正确率如何统计」
  // 口径见 core/memagent/webchatAudit.ts。这里跑一次比对，返回**人话报告**（不是 JSON 原文）。
  // 审计快照由插件随导出一起送上来（接收端落 <数据根>/webchat-audit/）；
  // 没有快照 = 那些导出发生在本功能上线之前 → 如实说「无法比对」，不估数。
  /** 真实核对信号 + 冲突账本 → 修复建议（只回计数与状态，不回正文/绝对路径） */
  const collectRepairState = () => {
    const auditDir = resolveAuditDir(deps.userData);
    const snapshots = readAuditSnapshots(auditDir);
    const out = runAudit(auditDir);
    const conflicts = readExportConflicts(deps.userData);
    const signals = deriveRepairSignals({
      snapshots, auditSummary: out.summary, conflicts,
      selectorDiagnostics: 0, // 诊断文件计数暂无读口，不冒充有/无
    });
    return { snapshots, out, conflicts, signals, advice: deriveRepairAdvice(signals) };
  };
  const publicConflicts = (conflicts: readonly ExportConflict[]) => conflicts.map((c) => ({
    id: c.id, site: c.site, conversationId: c.conversationId, status: c.status,
    at: c.at, resolvedAt: c.resolvedAt,
  }));

  handleIpc(IPC.webchatAuditRun, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.webchatAuditRun);
    const dir = resolveAuditDir(deps.userData);
    try {
      const state = collectRepairState();
      const out = state.out;
      actionLog('collector', 'webchat-audit-run', {
        sessions: out.summary.sessions,
        withSnapshot: out.summary.sessionsWithSnapshot,
        accuracy: out.summary.accuracy,
        advice: state.advice.map((a) => `${a.kind}:${a.count}`),
      });
      return {
        ok: true,
        dir,
        report: formatAuditReport(out),
        summary: out.summary,
        diffCount: out.results.filter((r) => (
          r.result.missing > 0 || r.result.extra > 0 || r.result.truncated > 0
          || r.result.rewritten > 0 || r.result.roleMismatch > 0
        )).length,
        signals: state.signals,
        advice: state.advice,
        conflicts: publicConflicts(state.conflicts),
      };
    } catch (e) {
      const error = String((e as Error)?.message ?? e);
      actionLog('collector', 'webchat-audit-failed', { error }, { level: 'warn' });
      return { ok: false, error: `审计失败：${error}` };
    }
  });

  // 真实核对 / 修复动作（成员权限，与 ⑤ 导出区一致）：
  //   status   —— 读真实信号、建议与冲突清单
  //   resolve  —— 冲突人工二选一（keep_existing / use_incoming），绝不自动合并
  //   reexport —— 请求扩展重新导出，并把审计快照里的原始时间随 runtime.json 下发保留
  handleIpc(IPC.webchatRepairOp, (_e, op: unknown, payload: unknown, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.webchatRepairOp);
    const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    try {
      if (op === 'status') {
        const state = collectRepairState();
        return { ok: true, signals: state.signals, advice: state.advice, conflicts: publicConflicts(state.conflicts) };
      }
      if (op === 'resolve') {
        const id = typeof p.id === 'string' ? p.id.trim() : '';
        const decision = p.decision;
        if (decision !== 'keep_existing' && decision !== 'use_incoming') {
          return { ok: false, error: '请明确选择「保留原文件」或「采用新导出」，不支持自动合并' };
        }
        const r = resolveExportConflict(deps.userData, id, decision);
        // 人工选「采用新导出」才把隔离副本升为正式文件；「保留原文件」一字不动。
        if (r.ok && decision === 'use_incoming' && r.conflict) {
          copyFileSync(r.conflict.incomingPath, r.conflict.existingPath);
        }
        actionLog('collector', 'webchat-repair-conflict-resolved', { id, decision, ok: r.ok });
        return r.ok
          ? { ok: true, conflict: publicConflicts([r.conflict as ExportConflict])[0] }
          : { ok: false, error: r.error };
      }
      if (op === 'reexport') {
        const state = collectRepairState();
        const preserveAt: Record<string, number> = {};
        for (const snap of state.snapshots) {
          if (snap.url && !snapshotMissingTime(snap)) preserveAt[snap.url] = snap.exportedAt;
        }
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        refreshExtensionRuntime({ id, at: Date.now(), preserveAt });
        actionLog('collector', 'webchat-repair-reexport-requested', {
          id, preservedTimes: Object.keys(preserveAt).length,
        });
        return { ok: true, id, preservedTimes: Object.keys(preserveAt).length };
      }
      return { ok: false, error: '不支持的修复动作' };
    } catch (e) {
      const error = String((e as Error)?.message ?? e);
      actionLog('collector', 'webchat-repair-failed', { op, error }, { level: 'warn' });
      return { ok: false, error: `修复操作失败：${error}` };
    }
  });
  // 按来源清理「旧格式网页导出条目」（2026-11-17 用户诉求）：
  // 插件 0.5.3 给抽取层补上结构后，同一段对话抽出的正文变了 → 采集幂等键跟着变 → 重导内容会与旧格式条目
  // 并存。旧条目丢掉列表层级与代码围栏，留着只污染召回、还让「重导」看起来像「翻倍」。
  // 判据唯一来源 core/memagent/webchatPurge.ts（`collector:webchat-export` 前缀精确匹配），
  // 这里只做门禁、备份与留痕；采集游标、导出文件、其它来源的行一概不动。
  handleIpc(IPC.webchatPurgePreview, async (_e, site?: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatPurgePreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const rows = await storage.listMemories({ include_deleted: true });
      return { ok: true, preview: selectWebchatExportMemories(rows, { site }).preview };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.webchatPurgeRun, async (_e, confirmText?: string, site?: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.webchatPurgeRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    // 二次确认口令：删行不可逆，必须逐字输入 PURGE（与整库 RESET、规则重判 REJUDGE 区分开）
    if ((confirmText ?? '').trim().toUpperCase() !== 'PURGE') {
      actionLog('kernel', 'webchat:purge-rejected', { reason: 'confirm_text', user: gate.ctx.user_id });
      return { ok: false, error: '未输入确认口令 PURGE，已取消（删除不可逆）' };
    }
    let backupDir: string;
    try {
      backupDir = await deps.backupBeforeKernelChange('webchat-purge', 'webchat:purge-backup');
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      actionLog('kernel', 'webchat:purge-backup-fail', { error: err }, { level: 'error' });
      return { ok: false, error: `清理前备份失败：${err}` };
    }
    try {
      const now = Date.now();
      const report = await purgeWebchatExports({
        storage, vector: deps.vector, admin_user_id: gate.ctx.user_id,
        request_id: `req_webchat_purge_${now}`, now, backup_confirmed: true, site,
      });
      actionLog('kernel', 'webchat:purge', {
        site: site ?? 'all', total: report.total, purged: report.purged,
        failed: report.failed, vector_failed: report.vector_failed,
        with_l0_cipher: report.with_l0_cipher, tombstones: report.tombstones,
        dir: backupDir,
      });
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.chatExportsOpen, async (_e, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.chatExportsOpen);
    if (!existsSync(getChatExportsDir())) {
      return { ok: false, error: `目录不存在：${getChatExportsDir()}` };
    }
    const err = await shell.openPath(getChatExportsDir());
    return err ? { ok: false, error: err } : { ok: true, path: getChatExportsDir() };
  });
  // 更改导出目录：系统目录选择框 → 建目录 → 持久化配置 → 内存变量即时生效（采集源每轮现取）。
  // 取消/失败不改变现状；配置文件只存路径，无敏感内容。
  handleIpc(IPC.chatExportsSet, async (e, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.chatExportsSet);
    const win = BrowserWindow.fromWebContents(e.sender) ?? BrowserWindow.getFocusedWindow();
    if (!win) return { ok: false, error: '找不到可显示目录选择框的窗口' };
    const picked = await dialog.showOpenDialog(win, {
      title: '选择网页对话导出目录（浏览器插件把对话导出到这里）',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, canceled: true };
    const dir = picked.filePaths[0];
    try {
      mkdirSync(dir, { recursive: true });
    } catch (err) {
      return { ok: false, error: `目录不可用：${String((err as Error)?.message ?? err)}` };
    }
    try {
      writeFileSync(deps.chatExportsCfgFile, `${JSON.stringify({ dir }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      return { ok: false, error: `保存配置失败：${String((err as Error)?.message ?? err)}` };
    }
    deps.setChatExportsDir(dir);
    void mlog('collector:chat-exports-dir-changed', { dir });
    actionLog('collector', 'chat-exports-dir-changed', { dir });
    return { ok: true, dir };
  });

  // 自研浏览器插件的一键引导：读随包分发的插件目录 / 打开目录 / 打开扩展管理页。
  // 不静默安装：Chromium 只允许用户在扩展页手动「加载已解压的扩展程序」。
  //
  // 目录分两层：随包目录（只读来源，升级会整目录替换）→ 首次需要时复制到 <数据根>/webchat-extension。
  // 给用户看/让他去选的都是后者 —— 换机器自动重算、升级重装不失效、路径不随安装位置漂移。
  let stableExtensionDir: { dir: string; copied: string[]; ok: boolean; error?: string } | null = null;
  const webchatExtensionDir = (): string => {
    if (!stableExtensionDir) {
      const bundled = resolveWebchatExtensionDir({
        appPath: app.getAppPath(),
        resourcesPath: process.resourcesPath,
        isPackaged: app.isPackaged,
      });
      stableExtensionDir = ensureStableExtensionDir({
        sourceDir: bundled,
        targetDir: join(deps.userData, 'webchat-extension'),
      });
      if (!stableExtensionDir.ok) {
        actionLog('collector', 'webchat-extension-copy-failed', {
          bundled, target: stableExtensionDir.dir, error: stableExtensionDir.error ?? null,
        }, { level: 'warn' });
      } else if (stableExtensionDir.copied.length > 0) {
        actionLog('collector', 'webchat-extension-copied', {
          target: stableExtensionDir.dir, files: stableExtensionDir.copied,
        });
      }
    }
    return stableExtensionDir.dir;
  };
  // 启动即同步一次（不等用户点开接入页）：升级后浏览器里那份旧副本要能马上拿到新代码，
  // 否则用户重新加载扩展读到的还是老的 —— 这正是「插件明明修了、浏览器里还报同样的错」的坑。
  try { webchatExtensionDir(); } catch { /* 复制失败已记 warn 日志，不阻塞启动 */ }

  // 把当前接收端端点 + 插件兜底下载子目录写进 runtime.json（子目录改动后即时生效）
  const refreshExtensionRuntime = (reexportRequest?: { id: string; at: number; preserveAt: Record<string, number> }): void => {
    const ep = ingestEndpoint;
    if (!ep) return;
    try {
      const runtime = writeWebchatRuntime({
        extDir: webchatExtensionDir(), port: ep.port, token: ep.token,
        downloadSubdir: deps.getDownloadSubdir(), reexportRequest,
      });
      actionLog('collector', 'webchat-ingest-runtime-refreshed', { runtime });
    } catch (err) {
      actionLog('collector', 'webchat-ingest-runtime-refresh-failed', {
        error: String((err as Error)?.message ?? err),
      }, { level: 'warn' });
    }
  };

  // 插件兜底下载子目录（相对浏览器下载目录，Chromium 不允许扩展写绝对路径）：
  // 改完同步进 runtime.json，插件弹窗/后台下次读取即生效。
  handleIpc(IPC.chatExportsDownloadSubdirSet, (_e, value: unknown, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.chatExportsDownloadSubdirSet);
    try {
      const subdir = deps.setDownloadSubdir(validateDownloadSubdir(String(value ?? '')));
      refreshExtensionRuntime();
      actionLog('collector', 'chat-exports-download-subdir-changed', { subdir });
      return { ok: true, downloadSubdir: subdir };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });

  // ⑤ 导出脱敏对话到知识库（成员权限：已登录成员均可配置与导出；只回计数/目录/人话原因，不送正文或原始 JSON）
  handleIpc(IPC.vaultExportGet, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.vaultExportGet);
    const cfg = deps.vaultExport.getConfig();
    const dir = deps.vaultExport.getDir();
    const agentDir = deps.vaultExport.getAgentDir();
    const countMd = (d: string): number => {
      try {
        return d && existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.md')).length : 0;
      } catch { return 0; }
    };
    return {
      ok: true, config: cfg, dir, exists: dir ? existsSync(dir) : false,
      agentDir, agentExists: agentDir ? existsSync(agentDir) : false,
      fileCount: countMd(dir),
    };
  });
  // 选择网页对话导出目录（绝对路径，由用户选目录，不依赖 Vault 根）
  handleIpc(IPC.vaultExportPickDir, async (e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.vaultExportPickDir);
    const win = BrowserWindow.fromWebContents(e.sender) ?? BrowserWindow.getFocusedWindow();
    if (!win) return { ok: false, error: '找不到可显示目录选择框的窗口' };
    const picked = await dialog.showOpenDialog(win, {
      title: '选择网页对话导出目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, canceled: true };
    return { ok: true, dir: picked.filePaths[0] };
  });
  handleIpc(IPC.vaultExportSet, (_e, patch: unknown, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.vaultExportSet);
    if (!patch || typeof patch !== 'object') return { ok: false, error: '配置格式不正确' };
    const p = patch as Partial<{ enabled: boolean; agentName: string; archiveDir: string; agentArchiveDir: string }>;
    try {
      const cfg = deps.vaultExport.setConfig({
        ...(typeof p.enabled === 'boolean' ? { enabled: p.enabled } : {}),
        ...(typeof p.agentName === 'string' ? { agentName: p.agentName } : {}),
        ...(typeof p.archiveDir === 'string' ? { archiveDir: p.archiveDir } : {}),
        ...(typeof p.agentArchiveDir === 'string' ? { agentArchiveDir: p.agentArchiveDir } : {}),
      });
      return { ok: true, config: cfg, dir: deps.vaultExport.getDir(), agentDir: deps.vaultExport.getAgentDir() };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  handleIpc(IPC.vaultExportRun, async (_e, scope: unknown, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.vaultExportRun);
    const r = deps.vaultExport.exportOnce(scope === 'incremental' ? { sessionIds: [] } : undefined);
    return {
      ok: r.ok,
      written: r.written, skipped: r.skipped, rejected: r.rejected,
      skippedExisting: r.skippedExisting, skippedDuplicate: r.skippedDuplicate, empty: r.empty,
      redacted: r.redacted,
      files: r.files, errors: r.errors,
      dirMissing: r.dirMissing === true,
      error: r.error,
    };
  });
  handleIpc(IPC.vaultExportOpen, async (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.vaultExportOpen);
    const dir = deps.vaultExport.getDir();
    if (!dir || !existsSync(dir)) return { ok: false, error: '归档目录不存在，先开启并导出一次' };
    const err = await shell.openPath(dir);
    return err ? { ok: false, error: err } : { ok: true, path: dir };
  });

  // 采集覆盖卡片的 Agent 对话导出（2026-12-26）：成员权限，与 ⑤ 区一致；只回计数/目录/人话原因
  handleIpc(IPC.agentArchiveGet, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.agentArchiveGet);
    const cfg = deps.vaultExport.getConfig();
    const dir = deps.vaultExport.getAgentDir();
    let count = 0;
    try {
      count = dir && existsSync(dir)
        ? readdirSync(dir).filter((f) => f.endsWith('.md')).length : 0;
    } catch { count = 0; }
    return {
      ok: true, dir, exists: dir ? existsSync(dir) : false, fileCount: count,
      archiveDir: cfg.agentArchiveDir, autoEnabled: cfg.enabled,
    };
  });
  // 选择 Agent 对话导出目录（绝对路径）
  handleIpc(IPC.agentArchivePickDir, async (e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.agentArchivePickDir);
    const win = BrowserWindow.fromWebContents(e.sender) ?? BrowserWindow.getFocusedWindow();
    if (!win) return { ok: false, error: '找不到可显示目录选择框的窗口' };
    const picked = await dialog.showOpenDialog(win, {
      title: '选择 Agent 对话导出目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, canceled: true };
    return { ok: true, dir: picked.filePaths[0] };
  });
  // Agent 对话导出目录（独立绝对路径）与自动导出开关：成员权限，与 ⑤ 区共用 vault-export.json
  handleIpc(IPC.agentArchiveSet, (_e, patch: unknown, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.agentArchiveSet);
    if (!patch || typeof patch !== 'object') return { ok: false, error: '配置格式不正确' };
    const p = patch as Partial<{ agentArchiveDir: string; enabled: boolean }>;
    try {
      const cfg = deps.vaultExport.setConfig({
        ...(typeof p.enabled === 'boolean' ? { enabled: p.enabled } : {}),
        ...(typeof p.agentArchiveDir === 'string' ? { agentArchiveDir: p.agentArchiveDir } : {}),
      });
      return { ok: true, config: cfg, dir: deps.vaultExport.getAgentDir(), archiveDir: cfg.agentArchiveDir };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  handleIpc(IPC.agentArchiveRun, async (_e, _scope: unknown, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.agentArchiveRun);
    const r = deps.vaultExport.exportAgentOnce();
    return {
      ok: r.ok,
      written: r.written, skipped: r.skipped, rejected: r.rejected,
      skippedExisting: r.skippedExisting, skippedDuplicate: r.skippedDuplicate, empty: r.empty,
      redacted: r.redacted,
      files: r.files, errors: r.errors,
      dirMissing: r.dirMissing === true,
      error: r.error,
    };
  });
  handleIpc(IPC.agentArchiveOpen, async (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.agentArchiveOpen);
    const dir = deps.vaultExport.getAgentDir();
    if (!dir || !existsSync(dir)) return { ok: false, error: 'Agent 归档目录不存在，先导出一次' };
    const err = await shell.openPath(dir);
    return err ? { ok: false, error: err } : { ok: true, path: dir };
  });

  // 插件导出接收端（根因见 webchatIngest.ts 顶部）：QQ 浏览器把 chrome.downloads 的
  // chat-exports/<站点>/ 子目录整个剥掉、文件甩进 %TEMP%，应用扫 Downloads\chat-exports
  // 永远「采到 0 条」。这里起一个只监听 127.0.0.1 的接收端，把「端口 + 令牌」写进插件
  // 目录的 runtime.json；插件据此直推 → 由应用自己写进 getChatExportsDir() → 采集器必然扫到。
  try {
    const ingestCfgFile = classifiedPath(deps.userData, 'webchat-ingest.json');
    let ingestToken = '';
    try {
      const cfg = JSON.parse(readFileSync(ingestCfgFile, 'utf8')) as { token?: string };
      if (typeof cfg.token === 'string' && cfg.token.length >= 16) ingestToken = cfg.token;
    } catch {
      // 无配置 / 损坏 → 下面新生成
    }
    if (!ingestToken) {
      ingestToken = newWebchatIngestToken();
      try {
        writeFileSync(ingestCfgFile, JSON.stringify({ token: ingestToken, createdAt: Date.now() }, null, 2), 'utf8');
      } catch {
        // 写不进去也能用：本次运行内令牌有效；重启换新令牌时插件会重新读 runtime.json 自动跟上
      }
    }
    // 壳层「网页导出状态」记账（0.3.0）：每次插件直推成功落盘都记一笔，
    // 用户就能在应用里看到「最近一次网页导出」，不用对着浏览器猜「到底导没导」。
    const exportStatusFile = classifiedPath(deps.userData, 'webchat-export-status.json');
    type ExportStatusEntry = { at: number; site: string; file: string; bytes: number };
    const loadExportStatus = (): { day: string; count: number; recent: ExportStatusEntry[] } => {
      try {
        const raw = JSON.parse(readFileSync(exportStatusFile, 'utf8')) as {
          day?: string; count?: number; recent?: ExportStatusEntry[];
        };
        return {
          day: typeof raw.day === 'string' ? raw.day : '',
          count: typeof raw.count === 'number' ? raw.count : 0,
          recent: Array.isArray(raw.recent) ? raw.recent.slice(0, 10) : [],
        };
      } catch {
        return { day: '', count: 0, recent: [] };
      }
    };
    const recordExportSaved = (info: { site: string; path: string; bytes: number; at: number }): void => {
      const st = loadExportStatus();
      const day = new Date(info.at).toISOString().slice(0, 10);
      if (st.day !== day) {
        st.day = day;
        st.count = 0;
      }
      st.count += 1;
      st.recent = [{ at: info.at, site: info.site, file: info.path, bytes: info.bytes }, ...st.recent].slice(0, 10);
      try {
        writeFileSync(exportStatusFile, JSON.stringify({ ...st, updatedAt: info.at }, null, 2), 'utf8');
      } catch {
        // 状态文件写不进不影响导出：UI 少一次显示，主链路不受影响
      }
      actionLog('collector', 'webchat-export-saved', { site: info.site, bytes: info.bytes });
    };
    const ingest = createWebchatIngestServer({
      token: ingestToken,
      resolveExportDir: () => getChatExportsDir(),
      // 诊断线索走独立目录：不进导出目录，采集器不会把它当对话扫走
      resolveDiagDir: () => classifiedDir(deps.userData, 'webchat-verify'),
      // 审计快照走独立目录：原对话 + 导出文档成对落盘，供「导出完整性审计」逐条比对
      resolveAuditDir: () => resolveAuditDir(deps.userData),
      // ID 冲突账本与隔离副本放在数据根：不污染导出目录、不进记忆库
      resolveConflictDir: () => deps.userData,
      onSaved: recordExportSaved,
      // 清空旧导出（插件「清空旧导出并重新导出」按钮触发）：只删导出目录里的 .md 与审计快照，
      // 不动记忆库、不动诊断目录。留痕便于事后核对「重导前到底清掉了多少」。
      onCleared: (info) => {
        actionLog('collector', 'webchat-exports-cleared', {
          deleted: info.deleted,
          audit: info.deletedAudit,
          sites: info.sites.join(','),
        });
      },
    });
    ingestServer = ingest;
    const tryIngestListen = (port: number, left: number): void => {
      const onListenError = (e: NodeJS.ErrnoException): void => {
        ingest.removeListener('error', onListenError);
        if (e?.code === 'EADDRINUSE' && left > 0) {
          tryIngestListen(port + 1, left - 1);
          return;
        }
        actionLog('collector', 'webchat-ingest-listen-failed', {
          port, error: String(e?.message ?? e),
        }, { level: 'warn' });
      };
      ingest.once('error', onListenError);
      ingest.listen(port, '127.0.0.1', () => {
        ingest.removeListener('error', onListenError);
        // 记下实际端点：无头采集器要用它 POST /export（端口试过 +1，不能假设是 8206）
        ingestEndpoint = { port, token: ingestToken };
        ingest.on('error', (e) => {
          actionLog('collector', 'webchat-ingest-error', { error: String((e as Error)?.message ?? e) }, { level: 'warn' });
        });
        try {
          const runtime = writeWebchatRuntime({
            extDir: webchatExtensionDir(), port, token: ingestToken,
            downloadSubdir: deps.getDownloadSubdir(),
          });
          actionLog('collector', 'webchat-ingest-ready', { port, runtime });
        } catch (err) {
          actionLog('collector', 'webchat-ingest-runtime-failed', {
            port, error: String((err as Error)?.message ?? err),
          }, { level: 'warn' });
        }
      });
    };
    tryIngestListen(WEBCHAT_INGEST_PORT, WEBCHAT_INGEST_PORT_PROBE);
  } catch (e) {
    actionLog('collector', 'webchat-ingest-init-failed', {
      error: String((e as Error)?.message ?? e),
    }, { level: 'warn' });
  }
  // 阶段 B：无头自动采集器。构造即排程（配置 enabled 时才真排），窗口与定时器随进程存活；
  // 托盘常驻（阶段 A）保证进程在，这两件事才成立。
  try {
    autoCollector = createWebchatAutoCollector({
      root: () => deps.userData,
      coreJsPath: () => join(webchatExtensionDir(), 'shared', 'core.js'),
      ingest: () => ingestEndpoint,
      // 与接收端共用同一导出目录真源：已采会话集合从实际 .md 文件名读，不再依赖旧内容账
      exportDir: () => getChatExportsDir(),
      log: (event, data, level) => actionLog('collector', event, data ?? {}, level ? { level } : undefined),
    });
    actionLog('collector', 'webchat-auto:ready', {
      enabled: autoCollector.state().config.enabled,
      intervalMinutes: autoCollector.state().config.intervalMinutes,
    });
  } catch (e) {
    actionLog('collector', 'webchat-auto:init-failed', {
      error: String((e as Error)?.message ?? e),
    }, { level: 'error' });
  }
  /** 批次178（RISK-04 残留）：注册表 DisplayIcon 查询改异步 execFile（旧实现 execFileSync 最多阻塞主进程 3×3s） */
  const queryRegistryDisplayIcons = (root: string): Promise<string> => new Promise((resolve) => {
    execFile('reg', ['query', root, '/s', '/v', 'DisplayIcon'], {
      encoding: 'utf8', windowsHide: true, timeout: 3000,
    }, (err, stdout) => resolve(err ? '' : String(stdout ?? '')));
  });
  const registryDisplayIcons = async (): Promise<string[]> => {
    if (process.platform !== 'win32') return [];
    const roots = [
      'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    ];
    const texts = await Promise.all(roots.map(queryRegistryDisplayIcons));
    const icons: string[] = [];
    for (const text of texts) {
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^\s*DisplayIcon\s+REG_SZ\s+(.+)$/i);
        if (m && /msedge|QQBrowser/i.test(m[1])) icons.push(m[1].trim());
      }
    }
    return icons;
  };
  /** 跑地址栏激活脚本，返回退出码（0 成功 / 2 没窗口 / 3 无法激活）。 */
  const runActivationScript = (script: string): Promise<number> => new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
      { windowsHide: true, timeout: 20000 },
      (err) => {
        if (!err) { resolve(0); return; }
        const code = (err as { code?: unknown }).code;
        if (typeof code === 'number') { resolve(code); return; }
        reject(err);
      },
    );
  });
  /**
   * 打开浏览器扩展页。
   * 只能「模拟用户在地址栏输入」——内部页既不能走协议 handler，也不能当命令行参数（Chromium 丢弃）。
   * 失败一律把地址留在剪贴板 + 给出手动三步，绝不让用户对着空白页猜。
   * result 是给审计日志用的稳定短码（0/2/3/4 各自含义见 browserLaunch.ts）。
   */
  const launchBrowserExtensionPage = async (
    browser: SupportedBrowser,
  ): Promise<{ ok: boolean; error?: string; result: string }> => {
    const label = browser === 'edge' ? 'Edge' : 'QQ 浏览器';
    const spec = extensionPageActivation(browser);
    const exe = resolveBrowserExecutable(browser, {
      env: process.env,
      platform: process.platform,
      exists: existsSync,
      registryIcons: await registryDisplayIcons(),
    });
    if (!exe) {
      return {
        ok: false,
        result: 'no-executable',
        error: `未找到 ${label} 可执行文件，请用「一键打开插件目录」后手动打开扩展页。`,
      };
    }
    // 地址先落剪贴板：即便后面模拟输入失败，用户 Ctrl+V 一下就能打开，这一下不算白点。
    clipboard.writeText(spec.url);
    const manual = `地址已复制到剪贴板：在浏览器里按 Ctrl+L，再按 Ctrl+V，回车。`;
    try {
      const code = await runActivationScript(
        buildExtensionPageActivationScript({
          processName: spec.processName,
          executable: exe,
          titleHints: spec.titleHints,
        }),
      );
      if (code === 0) return { ok: true, result: 'ok' };
      if (code === 2) return { ok: false, result: 'no-window', error: `${label} 窗口没出现。${manual}` };
      if (code === 3) {
        return { ok: false, result: 'no-focus', error: `没能把 ${label} 切到前台（被其它窗口挡住）。${manual}` };
      }
      if (code === 4) {
        return { ok: false, result: 'no-navigate', error: `${label} 没跳转到扩展页（浏览器拦了自动跳转）。${manual}` };
      }
      return { ok: false, result: `code-${code}`, error: `自动打开扩展页失败（退出码 ${code}）。${manual}` };
    } catch (err) {
      return {
        ok: false,
        result: 'error',
        error: `自动打开扩展页失败：${String((err as Error)?.message ?? err)}。${manual}`,
      };
    }
  };
  handleIpc(IPC.webchatExtGet, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.webchatExtGet);
    const dir = webchatExtensionDir();
    return existsSync(join(dir, 'manifest.json'))
      ? { ok: true, path: dir }
      : { ok: false, error: `插件目录不存在：${dir}` };
  });
  handleIpc(IPC.webchatExtOpenFolder, async (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.webchatExtOpenFolder);
    const dir = webchatExtensionDir();
    if (!existsSync(join(dir, 'manifest.json'))) {
      return { ok: false, error: `插件目录不存在：${dir}` };
    }
    const err = await shell.openPath(dir);
    return err ? { ok: false, error: err } : { ok: true, path: dir };
  });
  handleIpc(IPC.webchatExtOpenBrowser, async (_e, browser: unknown, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.webchatExtOpenBrowser);
    if (browser !== 'edge' && browser !== 'qq') return { ok: false, error: '未知的浏览器类型' };
    const opened = await launchBrowserExtensionPage(browser);
    // 成败都记账：只在成功时记，失败就成了「用户说打不开、日志里查不到任何痕迹」。
    actionLog(
      'collector',
      'webchat-extension-open-browser',
      { browser, result: opened.result },
      opened.ok ? {} : { level: 'warn' },
    );
    return opened.ok ? { ok: true } : { ok: false, error: opened.error };
  });

}
