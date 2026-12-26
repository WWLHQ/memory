// Electron preload：contextIsolation 开启下，经 contextBridge 向渲染进程暴露存储桥接面与运行标识。
// channel 字符串一律取自 ipcChannels.ts（与主进程注册同一真源，避免声明了却没注册的死桥）。
import { contextBridge, ipcRenderer } from 'electron';
import { IPC, SHELL_SHORTCUT_CHANNEL, type ShellShortcut } from './ipcChannels.ts';
import { SESSION_STORAGE_KEY } from '../shared/sessionKey.ts';
import type { ActionLogTailResult } from '../shared/actionLog.ts';
import type { DenseWarmupStatus } from '../shared/denseWarmupStatus.ts';
import type { SystemUsageSnapshot } from '../shared/systemUsage.ts';

/**
 * 批次26-B P1-2：数据面 IPC 的会话自动附带。
 * 删除/审计写/宿主真扫由内核（core/memagent）发起，调用链上没有 sessionId 可显式传递，
 * 因此在 preload 这个受信边界统一读取登录态（页面主存储为 sessionStorage；旧 localStorage 仅兼容读取），
 * 主进程对这四条通道 requireSession 兜底校验；未登录时操作被拒绝（未登录只读原则）。
 */
const sidArg = (): string | null => {
  try {
    return sessionStorage.getItem(SESSION_STORAGE_KEY)
      ?? localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
};

const storage = {
  putMemory: (m: unknown) => ipcRenderer.invoke(IPC.storagePutMemory, m, sidArg()),
  getMemory: (id: string) => ipcRenderer.invoke(IPC.storageGetMemory, id, sidArg()),
  listMemories: (f: unknown) => ipcRenderer.invoke(IPC.storageListMemories, f, sidArg()),
  deleteMemory: (id: string) => ipcRenderer.invoke(IPC.storageDeleteMemory, id, sidArg()),
  appendAudit: (a: unknown) => ipcRenderer.invoke(IPC.storageAppendAudit, a, sidArg()),
  queryAudit: (f: unknown) => ipcRenderer.invoke(IPC.storageQueryAudit, f, sidArg()),
  countAudit: (f: unknown) => ipcRenderer.invoke(IPC.storageCountAudit, f, sidArg()),
  // 批次81：列表页只读投影 / 聚合摘要 / 记忆精简投影（明细页仍走 queryAudit 取全量）
  queryAuditLite: (f: unknown) => ipcRenderer.invoke(IPC.storageQueryAuditLite, f, sidArg()),
  queryAuditDigest: (o: unknown) => ipcRenderer.invoke(IPC.storageAuditDigest, o, sidArg()),
  listMemoriesLean: (f: unknown, mode?: unknown) => ipcRenderer.invoke(IPC.storageListMemoriesLean, f, mode, sidArg()),
  // 2026-12-12：首页整页聚合（主进程一次算好；渲染层不再为首页拉全量记忆）
  queryHomeDigest: (o: unknown) => ipcRenderer.invoke(IPC.storageHomeDigest, o, sidArg()),
  // ── 批次46-D6：项目注册表（多用户三池基础）──
  createProject: (input: unknown, sessionId?: string | null) => ipcRenderer.invoke(IPC.storageCreateProject, input, sessionId ?? sidArg()),
  getProject: (id: string, sessionId?: string | null) => ipcRenderer.invoke(IPC.storageGetProject, id, sessionId ?? sidArg()),
  listProjects: (f: unknown, sessionId?: string | null) => ipcRenderer.invoke(IPC.storageListProjects, f, sessionId ?? sidArg()),
  /** 账本位置：渲染层展示「记忆存储在哪」（真实路径） */
  location: (sessionId?: string | null) => ipcRenderer.invoke(IPC.storageLocation, sessionId ?? sidArg()) as Promise<{ path: string; source: string }>,
  /** 打开单条记忆文件：导出为 .json 并在默认查看器中打开（真实落盘 userData/memories-export/） */
  openMemoryFile: (memId: string, sessionId?: string | null) => ipcRenderer.invoke(IPC.storageOpenMemoryFile, memId, sessionId ?? sidArg()) as Promise<{ ok: boolean; path?: string; error?: string }>,
};

const reflect = {
  run: (args: unknown) => ipcRenderer.invoke(IPC.reflectRun, args, sidArg()),
  feedback: (input: unknown) => ipcRenderer.invoke(IPC.reflectFeedback, input, sidArg()),
  history: (input?: unknown) => ipcRenderer.invoke(IPC.reflectHistory, input ?? {}, sidArg()),
  // S2-4：写回审批签发（越权由主进程按角色/项目归属拒绝）与提案只读列表
  approve: (input: unknown) => ipcRenderer.invoke(IPC.reflectApprove, input, sidArg()),
  proposals: (input?: unknown) => ipcRenderer.invoke(IPC.reflectProposals, input ?? {}, sidArg()),
  writeback: (input: unknown) => ipcRenderer.invoke(IPC.reflectWriteback, input, sidArg()),
  // OPT-4：存为反思草稿（仅管理员）/ 本地词法检索反思库（只读）
  persist: (input: unknown) => ipcRenderer.invoke(IPC.reflectPersist, input, sidArg()),
  search: (input: unknown) => ipcRenderer.invoke(IPC.reflectSearch, input, sidArg()),
  // S5-H14：项目级反思指令（读 / 保存 / 版本历史）
  directiveGet: (input: unknown) => ipcRenderer.invoke(IPC.reflectDirectiveGet, input, sidArg()),
  directiveSave: (input: unknown) => ipcRenderer.invoke(IPC.reflectDirectiveSave, input, sidArg()),
  directiveHistory: (input: unknown) => ipcRenderer.invoke(IPC.reflectDirectiveHistory, input, sidArg()),
  // S6：SLO 只读面板
  slo: (input?: unknown) => ipcRenderer.invoke(IPC.reflectSlo, input ?? {}, sidArg()),
};

// 生命周期执行器（2026-11-30）：页面按钮 → 主进程受信编排 → 与 MCP lifecycle_op 同一内核实现
const lifecycle = {
  op: (args: unknown) => ipcRenderer.invoke(IPC.lifecycleOp, args, sidArg()),
};

// 个人记忆独立存储桥（第一轮本机闭环）：owner 由主进程按会话解析，渲染层只传动作与参数
const personal = {
  invoke: (op: string, payload?: unknown, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.personalInvoke, op, payload, sessionId ?? sidArg()) as Promise<{
      ok: boolean; data?: unknown; error?: string; code?: string;
    }>,
};

// 宿主真扫桥（discover 真实化）：渲染层调 hostScan.run() 拿主进程真实扫描结果（P1-2：需登录会话）
const hostScan = {
  run: () => ipcRenderer.invoke(IPC.hostScanRun, sidArg()),
};

// 本机 Agent 检测桥（后续扩展）：CLI 安装探测 + 接入配置建议（P1-2：需登录会话；T1：读配置也需会话）
const hostAgentDetect = {
  run: () => ipcRenderer.invoke(IPC.hostAgentDetectRun, sidArg()),
  config: (agentName: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.hostAgentDetectConfig, agentName, sessionId ?? sidArg()),
};

// 租户身份桥（批次26-B P1-3）：主进程按会话下发三元组，渲染层不得自报
// T2：机器级 tenant.json 三读一写——read 读真源文件（≠tenant:get 的会话三元组）；
// set 仅管理员（逐字口令 TENANT + 写前备份 + 审计，重启生效）；normalize 仅管理员（45-A2 口径归一存量账本）
const tenant = {
  get: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.tenantGet, sessionId) as Promise<{ ok: boolean; tenant?: { user_id: string; team_id: string; enterprise_id: string }; error?: string }>,
  read: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.tenantRead, sessionId) as Promise<{ ok: boolean; tenant?: { user_id: string; team_id: string; enterprise_id: string } | null; error?: string }>,
  set: (next: { user_id: string; team_id: string; enterprise_id: string }, confirm: string, requestId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.tenantSet, next, confirm, requestId, sessionId) as Promise<{
      ok: boolean; prev?: { user_id: string; team_id: string; enterprise_id: string };
      next?: { user_id: string; team_id: string; enterprise_id: string }; backup_file?: string; restart_required?: boolean; error?: string; code?: string;
    }>,
  normalize: (requestId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.tenantNormalize, requestId, sessionId) as Promise<{
      ok: boolean; total?: number; mismatched?: number; normalized?: number; failed?: number; backup_dir?: string | null; error?: string; code?: string;
    }>,
};

// OB：个人记忆账号绑定桥——read 登录可读（含生效来源 env/file）；set 仅管理员（逐字口令 BIND + 备份 + 审计，重启生效）
const ownerBindings = {
  read: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.ownerBindingsRead, sessionId) as Promise<{
      ok: boolean; bindings?: { account: string; kernel_user_id: string }[]; source?: 'env' | 'file';
      kernel_user_id?: string; env_override?: boolean; error?: string;
    }>,
  set: (next: { account: string; kernel_user_id: string }[], confirm: string, requestId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.ownerBindingsSet, next, confirm, requestId, sessionId) as Promise<{
      ok: boolean; prev?: { account: string; kernel_user_id: string }[]; next?: { account: string; kernel_user_id: string }[];
      backup_file?: string; restart_required?: boolean; error?: string; code?: string;
    }>,
};

// MCP 客户端接入桥（批次15）：状态扫描需登录会话（批次27 P3-4）；含令牌片段/一键写入需管理员（主进程按 sessionId 校验）
const mcpClients = {
  // opts.fast=true：首页快读，跳过同步 tasklist 与逐客户端实测探活（2026-11-22 启动提速）
  list: (sessionId?: string | null, opts?: { fast?: boolean }) => ipcRenderer.invoke(IPC.mcpClients, sessionId, opts),
  snippet: (id: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.mcpClientSnippet, id, sessionId) as Promise<{ ok: boolean; snippet?: string; error?: string }>,
  wire: (id: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.mcpClientWire, id, sessionId) as Promise<{ ok: boolean; changed?: boolean; path?: string; backupPath?: string; error?: string }>,
  enable: (id: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.mcpClientEnable, id, sessionId) as Promise<{ ok: boolean; changed?: boolean; path?: string; backupPath?: string; error?: string }>,
};

// 网页版对话导出目录桥（chat-exports）：渲染层引导用户把浏览器插件导出目录指到这里；
// 只回路径与打开动作，不回任何文件内容（内容一律走采集器入库链路）
const chatExports = {
  get: (sessionId?: string | null) => ipcRenderer.invoke(IPC.chatExportsGet, sessionId ?? sidArg()) as Promise<{
    ok: boolean; dir?: string; pluginDir?: string | null; aligned?: boolean | null; error?: string;
  }>,
  open: (sessionId?: string | null) => ipcRenderer.invoke(IPC.chatExportsOpen, sessionId ?? sidArg()) as Promise<{ ok: boolean; path?: string; error?: string }>,
  set: (sessionId?: string | null) => ipcRenderer.invoke(IPC.chatExportsSet, sessionId ?? sidArg()) as Promise<{ ok: boolean; dir?: string; canceled?: boolean; error?: string }>,
  follow: (sessionId?: string | null) => ipcRenderer.invoke(IPC.chatExportsFollow, sessionId ?? sidArg()) as Promise<{ ok: boolean; dir?: string; error?: string }>,
  // 导出来源统计：按站点目录数 .md（只回计数，不回文件名/内容）
  sites: (sessionId?: string | null) => ipcRenderer.invoke(IPC.chatExportsSites, sessionId ?? sidArg()) as Promise<{
    ok: boolean; dir?: string; sites?: { site: string; count: number }[]; total?: number; error?: string;
  }>,
  // 插件兜底下载子目录（相对浏览器下载目录；改后主进程同步进 runtime.json 即时生效）
  setDownloadSubdir: (subdir: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.chatExportsDownloadSubdirSet, subdir, sessionId ?? sidArg()) as Promise<{
      ok: boolean; downloadSubdir?: string; error?: string;
    }>,
};

// 记忆库 → 知识库单向脱敏 Markdown 导出桥（2026-12-25）：
// 只回配置 / 计数 / 归档目录，绝不把正文或 L0 送进渲染层。
const vaultExport = {
  get: (sessionId?: string | null) => ipcRenderer.invoke(IPC.vaultExportGet, sessionId ?? sidArg()) as Promise<{
    ok: boolean;
    config?: { enabled: boolean; agentName: string; archiveDir: string; agentArchiveDir: string };
    dir?: string; exists?: boolean; agentDir?: string; agentExists?: boolean;
    fileCount?: number; error?: string;
  }>,
  pickDir: (sessionId?: string | null) => ipcRenderer.invoke(IPC.vaultExportPickDir, sessionId ?? sidArg()) as Promise<{
    ok: boolean; dir?: string; canceled?: boolean; error?: string;
  }>,
  setConfig: (patch: { enabled?: boolean; agentName?: string; archiveDir?: string; agentArchiveDir?: string }, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.vaultExportSet, patch, sessionId ?? sidArg()) as Promise<{
      ok: boolean;
      config?: { enabled: boolean; agentName: string; archiveDir: string; agentArchiveDir: string };
      dir?: string; agentDir?: string; error?: string;
    }>,
  run: (scope?: 'all' | 'incremental', sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.vaultExportRun, scope ?? 'all', sessionId ?? sidArg()) as Promise<{
      ok: boolean; written?: number; skipped?: number; rejected?: number; files?: string[]; errors?: string[]; error?: string;
      dirMissing?: boolean;
      skippedExisting?: number; skippedDuplicate?: number; empty?: number;
      redacted?: { sessions: number; secret: number; path: number; injection: number };
    }>,
  open: (sessionId?: string | null) => ipcRenderer.invoke(IPC.vaultExportOpen, sessionId ?? sidArg()) as Promise<{
    ok: boolean; path?: string; error?: string;
  }>,
};

// Agent 对话归档桥（采集覆盖卡片）：只回计数/目录/人话原因，不送正文
const agentArchive = {
  get: (sessionId?: string | null) => ipcRenderer.invoke(IPC.agentArchiveGet, sessionId ?? sidArg()) as Promise<{
    ok: boolean; dir?: string; exists?: boolean; fileCount?: number; error?: string;
    archiveDir?: string; autoEnabled?: boolean;
  }>,
  pickDir: (sessionId?: string | null) => ipcRenderer.invoke(IPC.agentArchivePickDir, sessionId ?? sidArg()) as Promise<{
    ok: boolean; dir?: string; canceled?: boolean; error?: string;
  }>,
  set: (patch: { agentArchiveDir?: string; enabled?: boolean }, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.agentArchiveSet, patch, sessionId ?? sidArg()) as Promise<{
      ok: boolean; config?: unknown; dir?: string; archiveDir?: string; error?: string;
    }>,
  run: (scope?: 'all', sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.agentArchiveRun, scope ?? 'all', sessionId ?? sidArg()) as Promise<{
      ok: boolean; written?: number; skipped?: number; rejected?: number; files?: string[]; errors?: string[]; error?: string;
      dirMissing?: boolean;
      skippedExisting?: number; skippedDuplicate?: number; empty?: number;
      redacted?: { sessions: number; secret: number; path: number; injection: number };
    }>,
  open: (sessionId?: string | null) => ipcRenderer.invoke(IPC.agentArchiveOpen, sessionId ?? sidArg()) as Promise<{
    ok: boolean; path?: string; error?: string;
  }>,
};

// 自研浏览器插件桥：只回插件目录与打开动作，不执行安装脚本、不读插件内容。
const webchatExport = {
  status: (sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatExportStatus, sessionId ?? sidArg()) as Promise<{
    ok: boolean;
    todayCount: number;
    day: string;
    last: { at: number; site: string; file: string; bytes: number } | null;
    recent: { at: number; site: string; file: string; bytes: number }[];
  }>,
};

// 网页对话导出完整性审计桥：跑一次「导出文档 vs 原对话」逐条比对，返回人话报告。
// report 是 Markdown 文本（给人读），summary 是结构化计数（给 UI 画数字）。
const webchatAudit = {
  run: (sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatAuditRun, sessionId ?? sidArg()) as Promise<{
    ok: boolean;
    dir?: string;
    report?: string;
    diffCount?: number;
    summary?: {
      sessions: number;
      sessionsWithSnapshot: number;
      sourceMessages: number;
      exportedMessages: number;
      matched: number;
      textExact: number;
      roleMismatch: number;
      missing: number;
      extra: number;
      truncated: number;
      rewritten: number;
      accuracy: number | null;
    };
    error?: string;
  }>,
};

// 真实核对 / 修复动作桥（2026-12-26）：status 只读信号 + 冲突清单；
// resolve 人工二选一裁决（绝不合并）；reexport 通知扩展重导并保留原始时间。
const webchatRepair = {
  op: (op: 'status' | 'resolve' | 'reexport', payload?: Record<string, unknown>, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.webchatRepairOp, op, payload ?? {}, sessionId ?? sidArg()) as Promise<{
      ok: boolean;
      signals?: {
        snapshots: number; missingTime: number; roleMismatch: number;
        selectorDiagnostics: number; pendingConflicts: number;
      };
      conflicts?: Array<{
        id: string; site: string; conversationId: string; status: string;
        at: number; resolvedAt?: number;
      }>;
      advice?: Array<{ kind: string; title: string; advice: string; count: number; action: string }>;
      error?: string;
    }>,
};

// 按来源清理旧格式网页导出条目桥（2026-11-17）：预览需会话、执行仅管理员 + 逐字口令 PURGE。
// 与 ledgerReset 的分工：只删 `collector:webchat-export*` 来源的行，其它来源、采集游标、导出文件都不动。
const webchatPurge = {
  preview: (site?: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.webchatPurgePreview, site, sessionId) as Promise<{
      ok: boolean;
      preview?: {
        total: number;
        by_site: Record<string, number>;
        by_layer: Record<string, number>;
        with_l0_cipher: number;
        tombstones: number;
        sample_ids: string[];
      };
      error?: string;
    }>,
  run: (confirmText: string, site?: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.webchatPurgeRun, confirmText, site, sessionId) as Promise<{
      ok: boolean;
      report?: { total: number; purged: number; failed: number; vector_failed: number };
      backup_dir?: string;
      error?: string;
    }>,
};

const webchatExt = {
  get: (sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatExtGet, sessionId ?? sidArg()) as Promise<{ ok: boolean; path?: string; error?: string }>,
  openFolder: (sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatExtOpenFolder, sessionId ?? sidArg()) as Promise<{ ok: boolean; path?: string; error?: string }>,
  openBrowser: (browser: 'edge' | 'qq', sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatExtOpenBrowser, browser, sessionId ?? sidArg()) as Promise<{ ok: boolean; error?: string }>,
};

// 会话采集器桥（19.9 接入成功立即读各 agent 会话/记忆）：宿主真扫命中后立刻触发一次对账
// triggerNow(agentNames?, sessionId?)：传入已检测到的已安装 agent 名 → 扩展采集源白名单，立即读 L0；
// T1（数据使用门禁）：触发采集需登录会话（admin/member 均放行，admin 留痕），hostCall 展开参数须传 [agentNames, sessionId]
const collector = {
  triggerNow: (agentNames?: string[], sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.collectorTriggerNow, agentNames, sessionId ?? sidArg()) as Promise<{ ok: boolean; collected: number; deduped: number; roleSkipped: number; skipped: string[]; ts: number }>,
  status: (sessionId?: string | null) => ipcRenderer.invoke(IPC.collectorStatus, sessionId ?? sidArg()) as Promise<{
    ok: boolean; running: boolean; intervalMs: number;
    last?: { collected: number; deduped: number; roleSkipped: number; skipped: string[]; ts: number } | null;
    apply?: { written: number; filtered: number; duplicated: number; failed: number; failed_l0_locked: number; ts: number } | null;
    /** 批次41-W：最近一轮有写入失败是「L0 写密钥未解锁」（页面据此给解锁入口，不再只报 failed=N） */
    l0_locked_writes?: boolean;
    recollecting?: boolean;
  }>,
};

// Trae CN 加密会话库显式采集：只回统计，不回密钥/路径/正文；需登录会话。
const trae = {
  import: (sessionId?: string | null) => ipcRenderer.invoke(IPC.traeImport, sessionId ?? sidArg()) as Promise<{
    ok: boolean; sessions?: number; turns?: number; samples?: string[];
    keyMode?: string; elapsedMs?: number; scannedMb?: number; error?: string;
  }>,
};

// 跨 Agent 会话共享 Phase 1：列表 / 详情 / 健康度。只读；详情里的轮次已是脱敏 L1，不含 L0。
const sessions = {
  list: (filter?: Record<string, unknown>, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionList, filter ?? {}, sessionId ?? sidArg()) as Promise<{
      ok: boolean; items?: unknown[]; total?: number; limit?: number; offset?: number; hasMore?: boolean; error?: string;
    }>,
  get: (sessionId: string, opts?: { include_turns?: boolean; turn_limit?: number; turn_start?: number }, authSessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionGet, { session_id: sessionId, ...opts }, authSessionId ?? sidArg()) as Promise<{
      ok: boolean; session?: unknown; turns?: unknown[]; total_turns?: number; error?: string;
    }>,
  status: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionStatus, sessionId ?? sidArg()) as Promise<{
      ok: boolean; sessions?: number; turns?: number; deleted?: number; error?: string;
    }>,
  coverage: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionCoverage, sessionId ?? sidArg()) as Promise<{
      ok: boolean; health?: unknown; agents?: unknown[]; collector?: unknown; error?: string;
    }>,
  backfill: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionBackfillStart, sessionId ?? sidArg()) as Promise<{
      ok: boolean; started?: boolean; status?: unknown; error?: string;
    }>,
  backfillStatus: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionBackfillStatus, sessionId ?? sidArg()) as Promise<{
      ok: boolean; status?: unknown; error?: string;
    }>,
  handoff: (payload?: Record<string, unknown>, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionHandoff, payload ?? {}, sessionId ?? sidArg()) as Promise<{
      ok: boolean; pack?: unknown; takeover_command?: string; error?: string;
    }>,
  share: (payload: Record<string, unknown>, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionShare, payload, sessionId ?? sidArg()) as Promise<{
      ok: boolean; session?: unknown; error?: string;
    }>,
  summarize: (payload: Record<string, unknown>, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionSummarize, payload, sessionId ?? sidArg()) as Promise<{
      ok: boolean; result?: unknown; error?: string;
    }>,
  forget: (payload: Record<string, unknown>, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionForget, payload, sessionId ?? sidArg()) as Promise<{
      ok: boolean; session_id?: string; turns_deleted?: number; already_forgotten?: boolean; error?: string;
    }>,
  retention: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionRetention, sessionId ?? sidArg()) as Promise<{
      ok: boolean; result?: unknown; error?: string;
    }>,
  exportPack: (payload: Record<string, unknown>, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionExportPack, payload, sessionId ?? sidArg()) as Promise<{
      ok: boolean; filename?: string; json?: string; bytes?: number; sessions?: number; turns?: number; error?: string;
    }>,
  importPack: (payload: Record<string, unknown>, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.sessionImportPack, payload, sessionId ?? sidArg()) as Promise<{
      ok: boolean; imported?: number; merged?: number; skipped?: number; turns_imported?: number; sessions?: unknown[]; warnings?: string[]; error?: string;
    }>,
};

// 记忆库自动备份桥（记忆库管理页 P8 扩展）：备份位置/时间用户可设置，主进程调度器到点自动备份
// 批次7：写配置/选目录/立即备份属敏感操作 → 主进程按 sessionId 校验管理员；读操作保持可用。
const backup = {
  getConfig: (sessionId?: string | null) => ipcRenderer.invoke(IPC.backupGetConfig, sessionId ?? sidArg()) as Promise<{ enabled: boolean; dir: string; hour: number; minute: number; keepCount: number; lastRun?: string; lastOk?: boolean }>,
  saveConfig: (patch: { enabled?: boolean; dir?: string; hour?: number; minute?: number; keepCount?: number }, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.backupSaveConfig, patch, sessionId) as Promise<{ ok: true; cfg?: unknown } | { ok: false; error: string }>,
  chooseDir: (sessionId?: string | null) => ipcRenderer.invoke(IPC.backupChooseDir, sessionId) as Promise<{ ok: boolean; dir: string; error?: string }>,
  runNow: (sessionId?: string | null) => ipcRenderer.invoke(IPC.backupRunNow, sessionId) as Promise<{
    ok: boolean; file?: string; error?: string;
    files?: { kind: 'ledger' | 'l0' | 'keyring'; name: string; size: number }[];
    missing?: ('ledger' | 'l0' | 'keyring')[];
  }>,
  list: (sessionId?: string | null) => ipcRenderer.invoke(IPC.backupList, sessionId ?? sidArg()) as Promise<{
    dir: string; items: { name: string; time: string; size: number; kind: 'ledger' | 'l0' | 'keyring' }[];
  }>,
};

// 数据存放位置（批次6）：记忆库/游标/日志/MCP 令牌/备份配置等全部数据挂在用户选定目录
// 批次7：更改/恢复默认属敏感操作 → 主进程按 sessionId 校验管理员；查询/打开目录保持可用。
const dataRoot = {
  get: (sessionId?: string | null) => ipcRenderer.invoke(IPC.dataRootGet, sessionId ?? sidArg()) as Promise<{ root: string; defaultRoot: string; isDefault: boolean; pointer: string; activeDbPath: string; activeL0Path?: string; l0ReadOnly?: boolean }>,
  open: (sessionId?: string | null) => ipcRenderer.invoke(IPC.dataRootOpen, sessionId ?? sidArg()) as Promise<{ ok: boolean; path?: string; error?: string }>,
  change: (sessionId?: string | null) => ipcRenderer.invoke(IPC.dataRootChange, sessionId) as Promise<{ ok: boolean; root?: string; restartRequired?: boolean; canceled?: boolean; error?: string }>,
  restoreDefault: (sessionId?: string | null) => ipcRenderer.invoke(IPC.dataRootRestoreDefault, sessionId) as Promise<{ ok: boolean; root?: string; restartRequired?: boolean; canceled?: boolean; error?: string }>,
};

// 动作日志桥（批次7）：渲染层任何动作一行日志，主进程追加到 <数据根>/actions.log（无需等待返回）
const log = {
  write: (
    scope: string,
    action: string,
    detail?: unknown,
    opts?: { level?: 'info' | 'warn' | 'error'; requestId?: string },
  ) => ipcRenderer.send(IPC.logWrite, { scope, action, detail, level: opts?.level, requestId: opts?.requestId }),
  /** 批次17：尾读 <数据根>/actions.log 最近 N 行（程序运行日志窗口，批次19 起由日志记录页使用） */
  tail: (limit?: number, sessionId?: string | null) => ipcRenderer.invoke(IPC.logTail, limit, sessionId ?? sidArg()) as Promise<ActionLogTailResult>,
};

// P2.5（2026-12-05）：dense 全量预热进度桥——只读轮询（参数页进度条用）。
// 观测通道：主进程不为此写动作日志；只回状态与计数，不含正文/指纹/路径。
const recallWarmup = {
  status: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.hybridWarmupStatus, sessionId ?? sidArg()) as Promise<DenseWarmupStatus>,
};

// L0 密钥环桥（§4.4）：DEK 只在主进程；渲染层只能经此请求加密/解密/授权。
// 密码只作为参数一次性传递，主进程绝不回显/落盘；管理类操作由主进程按 sessionId 校验管理员。
const l0 = {
  status: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0Status, sessionId),
  setup: (password: string, sessionId?: string | null) => ipcRenderer.invoke(IPC.l0Setup, password, sessionId),
  changePassword: (oldPassword: string, newPassword: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0ChangePassword, oldPassword, newPassword, sessionId),
  requestAccess: (projectIds: string[], reason: string | undefined, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0Request, projectIds, reason, sessionId),
  listRequests: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0ListRequests, sessionId),
  listGrants: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0ListGrants, sessionId),
  grant: (req: unknown, sessionId?: string | null) => ipcRenderer.invoke(IPC.l0Grant, req, sessionId),
  deny: (requestId: string, reason: string | undefined, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0Deny, requestId, reason, sessionId),
  revoke: (grantId: string, reason: string | undefined, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0Revoke, grantId, reason, sessionId),
  unlock: (req: unknown, sessionId?: string | null) => ipcRenderer.invoke(IPC.l0Unlock, req, sessionId),
  heartbeat: (l0SessionId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0Heartbeat, l0SessionId, sessionId),
  lock: (l0SessionId: string, sessionId?: string | null) => ipcRenderer.invoke(IPC.l0Lock, l0SessionId, sessionId),
  writeUnlock: (password: string, memberId?: string | null, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0WriteUnlock, password, memberId, sessionId),
  writeLock: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0WriteLock, sessionId),
  /** §4.4.4-B：管理员为成员发放写解锁口令 */
  addMemberWriteWrap: (memberId: string, passphrase: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0AddMemberWriteWrap, memberId, passphrase, sessionId),
  /** §4.4.4-B：撤销某成员的写解锁口令 */
  removeMemberWriteWrap: (memberId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0RemoveMemberWriteWrap, memberId, sessionId),
  /** §4.4.4-B：查「本账号」有没有写解锁口令（需登录；只回布尔） */
  myWriteWrap: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0MyWriteWrap, sessionId),
  /** 写密钥是否在内存（只读布尔，不需要登录） */
  writeUnlocked: () => ipcRenderer.invoke(IPC.l0WriteUnlocked),
  seal: (plain: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0Seal, plain, sessionId) as Promise<{ ok: boolean; sealed?: string; code?: string; error?: string }>,
  decrypt: (req: unknown, sessionId?: string | null) => ipcRenderer.invoke(IPC.l0Decrypt, req, sessionId),
  sessionInfo: (l0SessionId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0SessionInfo, l0SessionId, sessionId),
  migrate: (opts: { oldPassword?: string } | undefined, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0Migrate, opts, sessionId),
  /** 批次37-A：拆库后批量回读 L0 信封（只回密文；需登录会话，主进程校验） */
  blobs: (memIds: string[], sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0Blobs, memIds, sessionId) as Promise<
      { ok: true; envelopes: Record<string, string> } | { ok: false; error: string }
    >,
  /** S5 / D6：MCP 写入兜底队列只读摘要（仅计数与摘要，不含正文与密钥材料；需登录会话） */
  pendingWrites: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0PendingWrites, sessionId),
  /**
   * 批次149（BUG-03）：死信条目的两个出口——「再试一次」重置重试次数、「丢弃这条写入」。
   * 只动队列里的暂存条目，不碰已入库记忆与 L0 密文；非管理员仅能操作本账户条目。
   */
  pendingRetry: (pendingId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0PendingRetry, sessionId, pendingId) as Promise<
      { ok: true; message: string } | { ok: false; error: string }
    >,
  pendingDrop: (pendingId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0PendingDrop, sessionId, pendingId) as Promise<
      { ok: true; message: string } | { ok: false; error: string }
    >,
  /** 批次37-C：存量拆分迁移（历史行的明文/遗留信封搬进 L0 原数据库）——预览只读、执行需管理员 + 逐字口令 */
  splitPreview: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0SplitPreview, sessionId),
  splitRun: (confirmText?: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0SplitRun, confirmText, sessionId),
  /** 批次37-E：按 L0 原文重建 L1–L6（预览需会话；执行需管理员 + 逐字 REBUILD + 强制双库备份） */
  rebuildPreview: (req?: { l0_session_id?: string; use_llm?: boolean }, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0RebuildPreview, req ?? {}, sessionId),
  rebuildRun: (req?: { confirm_text?: string; l0_session_id?: string; use_llm?: boolean }, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0RebuildRun, req ?? {}, sessionId),
  /** L0-first 拦截标记：列表/统计（本人看自己的，管理员看全部）；查阅需本人或管理员且密钥已解锁 */
  filteredList: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0FilteredList, sessionId),
  filteredView: (backupId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0FilteredView, backupId, sessionId) as Promise<
      { ok: true; content: string } | { ok: false; error: string }
    >,
  filteredRejudge: (backupId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0FilteredRejudge, backupId, sessionId) as Promise<
      { ok: true; mem_id: string; dedup: string } | { ok: false; error: string; still_filtered?: boolean; reason?: string }
    >,
  /** 口径一本人直读：解锁写密钥后免审批直读本人 L0 原文（归属校验在主进程） */
  selfView: (memId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0SelfView, memId, sessionId) as Promise<
      { ok: true; content: string } | { ok: false; error: string }
    >,
  selfBrowse: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0SelfBrowse, sessionId) as Promise<
      { ok: true; mine: number; decrypted: number; locked: boolean; no_owner: number; rows: Array<{ mem_id: string; content: string }> }
      | { ok: false; error: string; locked?: boolean }
    >,
  /** 存量归属回填：预览（登录统计）/ 执行（管理员 + 写密钥解锁 + 先备份 L0 库文件） */
  ownerBackfillPreview: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0OwnerBackfillPreview, sessionId) as Promise<
      { ok: true; total: number; no_owner: number; mine: number; others: number } | { ok: false; error: string }
    >,
  ownerBackfillRun: (targetUserId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0OwnerBackfillRun, sessionId, targetUserId) as Promise<
      { ok: true; backfilled: number; backup: string | null; target: string } | { ok: false; error: string }
    >,
  /**
   * 批次37-G：L0 恢复码（忘记管理密码的唯一找回通道，一次性）。
   * recovery_code 只在 issue/recover/init 那一次的返回值里出现；状态接口永不回显。
   */
  recoveryStatus: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0RecoveryStatus, sessionId),
  recoveryInit: (password: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0RecoveryInit, password, sessionId),
  recoveryIssue: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0RecoveryIssue, sessionId),
  recover: (req: { code: string; newPassword: string }, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.l0Recover, req, sessionId),
  recoveryExport: (sessionId?: string | null) => ipcRenderer.invoke(IPC.l0RecoveryExport, sessionId),
};

// 首启向导桥（批次37-B）：登录之前用，所以这些方法不带会话参数。
// 恢复码只在发那一次的返回值里出现，向导不缓存、不回显。
const setup = {
  state: () => ipcRenderer.invoke(IPC.setupState),
  reselectDirs: () => ipcRenderer.invoke(IPC.setupReselectDirs),
  setL0Password: (password: string) => ipcRenderer.invoke(IPC.setupSetL0Password, password),
  regenCode: (password: string) => ipcRenderer.invoke(IPC.setupRegenCode, password),
  exportCard: () => ipcRenderer.invoke(IPC.setupExportCard),
  finish: () => ipcRenderer.invoke(IPC.setupFinish),
  // 批次58：向导的两个可选步骤（备份路径 / 精炼大模型）——同样不带会话，门禁是「向导还没走完」
  chooseBackupDir: (group: 'ledger' | 'l0') => ipcRenderer.invoke(IPC.setupChooseBackupDir, group),
  setBackup: (patch: { ledgerDir?: string; l0Dir?: string; enabled?: boolean }) =>
    ipcRenderer.invoke(IPC.setupSetBackup, patch),
  llmTest: (draft: Record<string, unknown>) => ipcRenderer.invoke(IPC.setupLlmTest, draft),
  llmSave: (draft: Record<string, unknown>) => ipcRenderer.invoke(IPC.setupLlmSave, draft),
  skipLlm: () => ipcRenderer.invoke(IPC.setupSkipLlm),
};

// 遗留账本清理桥（批次24）：预览只读、执行需管理员；主进程执行前自动备份数据根。
const legacy = {
  scan: (sessionId?: string | null) => ipcRenderer.invoke(IPC.legacyScan, sessionId),
  demote: (sessionId?: string | null) => ipcRenderer.invoke(IPC.legacyDemote, sessionId),
};

// 记忆库清空重采桥（批次35）：预览需会话、执行仅管理员，且必须逐字带确认口令。
// 主进程按「备份 → 清空 → 清游标 → 后台追采」顺序做，回执里的 backup_dir 是唯一退路。
const ledgerReset = {
  preview: (sessionId?: string | null) => ipcRenderer.invoke(IPC.ledgerResetPreview, sessionId),
  run: (confirmText: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.ledgerResetRecollect, confirmText, sessionId),
};

// 存量规则重判桥（批次36-C）：预览需会话、执行仅管理员 + 逐字口令 REJUDGE。
// 与 ledgerReset 的分工：本桥只删「按当前质量门本不该入库」的行，保留行不清空、游标不动、无需 L0 写密钥。
const rulesRejudge = {
  preview: (sessionId?: string | null) => ipcRenderer.invoke(IPC.rulesRejudgePreview, sessionId),
  run: (confirmText: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.rulesRejudgeRun, confirmText, sessionId),
};

// 存量字段回填桥（批次41-T）：预览需会话、执行仅管理员，**没有逐字口令**——
// 本桥不删行、不改正文、不动层级/version，只把历史行缺失的 sha256 / 向量补上（执行前仍强制备份）。
const ledgerFields = {
  // REQ-014 C6-B：fields 可选，缺省只补历史两字段（守恒）；显式含 source_excerpt 才补原文摘录。
  preview: (sessionId?: string | null, fields?: unknown) => ipcRenderer.invoke(IPC.ledgerFieldsPreview, sessionId, fields),
  run: (sessionId?: string | null, fields?: unknown) => ipcRenderer.invoke(IPC.ledgerFieldsBackfill, sessionId, fields),
};

// 批次39：L2–L6 后台补炼队列桥。状态只读需会话；开关/补炼存量/重试失败行仅管理员。
// 队列里的正文一律不出主进程：状态视图只有 mem_id 计数、额度与原因码。
const refineQueue = {
  state: (sessionId?: string | null) => ipcRenderer.invoke(IPC.refineState, sessionId),
  setEnabled: (enabled: boolean, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.refineSetEnabled, enabled, sessionId),
  backfill: (sessionId?: string | null) => ipcRenderer.invoke(IPC.refineBackfill, sessionId),
  retryFailed: (sessionId?: string | null) => ipcRenderer.invoke(IPC.refineRetryFailed, sessionId),
  // 批次41-I 后续：设置每日额度（限额/不限额 + 行数），仅管理员；payload = {enabled, rows?}
  setCap: (payload: unknown, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.refineSetCap, payload, sessionId),
};

// LLM 精炼网关桥（批次31 建，批次32 多引擎化）：读配置需登录会话；写配置/真拨测仅管理员；refine 是内核写路径的逐层代理。
// 密钥只在 setConfig 的 patch.key 参数中出现一次，主进程写 0600 文件（llm-keys.json），任何返回值都不含密钥本体（只有 keySet）。
type LlmViewResult = {
  ok: boolean;
  usable?: boolean;
  engines?: unknown[];
  presets?: unknown[];
  error?: string;
};
const llm = {
  config: (sessionId?: string | null) => ipcRenderer.invoke(IPC.llmConfigGet, sessionId) as Promise<LlmViewResult>,
  setConfig: (patch: unknown, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.llmConfigSet, patch, sessionId) as Promise<LlmViewResult>,
  test: (engineId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.llmTest, engineId, sessionId) as Promise<{ ok: boolean; model?: string; latencyMs?: number; error?: string; enabled?: boolean }>,
  refine: (payload: unknown, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.llmRefine, payload, sessionId) as Promise<{ ok: boolean; text?: string; tokens?: number; error?: string }>,
  /** 批次48 A31：各引擎余额视图（逐字段 provenance；force=true 绕过 10 分钟 TTL 手动刷新） */
  billing: (req?: { force?: boolean }, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.llmBilling, req ?? {}, sessionId) as Promise<{
      ok: boolean; ttlMs?: number; asOf?: number; engines?: unknown[]; error?: string;
    }>,
  /** 批次48 A31：独立 billing 凭据（仅管理员；value 为空串 = 清除；返回只含 keySet 布尔） */
  setBillingKey: (id: string, value: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.llmBillingKey, { id, value }, sessionId) as Promise<{
      ok: boolean; ttlMs?: number; asOf?: number; engines?: unknown[]; error?: string;
    }>,
};

// 云端同步中枢（批次42-B）：渲染层代理主进程 PgSyncHub。上行/下行/对账需会话（sessionId 末参），
// 人工裁决 resolve 需管理员（主进程 requireAdmin 二次校验，角色不由渲染层自报）。
const sync = {
  push: (mem: unknown, form: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncPush, mem, form, sessionId) as Promise<{ ok: boolean; result?: string; error?: string }>,
  pull: (scope: unknown, since: number, form: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncPull, scope, since, form, sessionId) as Promise<{ ok: boolean; items?: unknown[]; cursor?: number; error?: string }>,
  reconcile: (scope: unknown, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncReconcile, scope, sessionId) as Promise<{ ok: boolean; items?: unknown[]; losers?: unknown[]; missing_local?: string[]; error?: string }>,
  conflicts: (teamId?: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncConflicts, teamId, sessionId) as Promise<{ ok: boolean; conflicts?: unknown[]; error?: string }>,
  resolve: (conflictId: string, winner: 'local' | 'remote', sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncResolve, conflictId, winner, sessionId) as Promise<{ ok: boolean; error?: string }>,
  cursor: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncCursor, sessionId) as Promise<{ ok: boolean; cursor?: number; error?: string }>,
  auditCount: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncAuditCount, sessionId) as Promise<{ ok: boolean; count?: number; error?: string }>,
  auditsFrom: (start: number, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncAuditsFrom, start, sessionId) as Promise<{ ok: boolean; audits?: unknown[]; error?: string }>,
  info: (sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncInfo, sessionId) as Promise<{ ok: boolean; info?: unknown; error?: string }>,
  auditsTail: (limit: number, teamId?: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncAuditsTail, limit, teamId, sessionId) as Promise<{ ok: boolean; audits?: unknown[]; error?: string }>,
  resolved: (teamId?: string, limit?: number, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncResolved, teamId, limit, sessionId) as Promise<{ ok: boolean; conflicts?: unknown[]; error?: string }>,
  rebuild: (teamId: string, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.syncRebuild, teamId, sessionId) as Promise<{ ok: boolean; deleted?: unknown; error?: string }>,
};

// 批次62：硬前置召回 A/B/C 三层开关。state 读真值（需会话）；set 会改宿主配置 / 起停网关 / 切门禁（仅管理员）。
// 上游地址只在入参与回执里出现，令牌与客户端 Authorization 一律不经过渲染层。
const recallHard = {
  state: (sessionId?: string | null) => ipcRenderer.invoke(IPC.recallHardState, sessionId),
  set: (patch: unknown, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.recallHardSet, patch, sessionId),
};

// 阶段 A：托盘常驻 / 开机自启。改的是本机壳层行为，不碰密钥与账本；回执里的 applied 是系统真值。
const appShell = {
  state: (sessionId?: string | null) => ipcRenderer.invoke(IPC.appShellState, sessionId),
  set: (patch: unknown, sessionId?: string | null) => ipcRenderer.invoke(IPC.appShellSet, patch, sessionId),
};

// 阶段 B：网页会话无头自动采集（起隐藏浏览器、访问站点、经本机接收端落盘）。全部需会话。
const webchatAuto = {
  state: (sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatAutoState, sessionId),
  set: (patch: unknown, sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatAutoSet, patch, sessionId),
  run: (sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatAutoRun, sessionId),
  sweep: (sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatAutoSweep, sessionId),
  clearIssues: (sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatAutoClearIssues, sessionId),
  login: (site: string, sessionId?: string | null) => ipcRenderer.invoke(IPC.webchatAutoLogin, site, sessionId),
};

// 原子任务 B：监控仪表盘只读聚合（Agent 健康 + 写入率 + 校验异常）。公开观测，不需会话。
const monitor = {
  stats: () => ipcRenderer.invoke(IPC.monitorStats),
};

// 首页运行状态卡：整机 CPU / 物理内存只读采样。公开观测，不需会话。
const system = {
  usage: () => ipcRenderer.invoke(IPC.systemUsage) as Promise<SystemUsageSnapshot>,
};

/**
 * 顶部自绘标题栏（批次48 S10）：把壳层当前主题同步给主进程的窗口按钮覆盖层。
 * 只改系统绘制的三个按钮的底色/符号色；按钮行为（最小化/最大化/关闭）仍归系统。
 */
const shell = {
  setTitleBarTheme: (theme: 'light' | 'dark') =>
    ipcRenderer.invoke(IPC.shellTitleBarTheme, theme) as Promise<{ ok: boolean; error?: string }>,
  /**
   * 快捷键事件订阅（主进程 before-input-event 捕获后转发）。
   * 返回取消订阅函数；壳层卸载时调用，避免重复注册。
   */
  onShortcut: (cb: (action: ShellShortcut) => void) => {
    const listener = (_event: unknown, action: ShellShortcut) => cb(action);
    ipcRenderer.on(SHELL_SHORTCUT_CHANNEL, listener);
    return () => ipcRenderer.removeListener(SHELL_SHORTCUT_CHANNEL, listener);
  },
};

// 快速登录凭据库：单一通道 + op 白名单；密码/令牌不出主进程，渲染层只拿账号视图与登录回执。
const loginVault = {
  invoke: (op: string, payload?: unknown, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.loginVaultInvoke, op, payload ?? {}, sessionId ?? sidArg()) as Promise<{
      ok: boolean; data?: unknown; error?: string; code?: string;
    }>,
};

// KB-MOUNT 知识库接入页（P1–P3）：单一通道 + op 白名单；不向渲染层暴露 fs 或 dataRoot 写权限。
const knowledge = {
  invoke: (op: string, payload?: unknown, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.kbInvoke, op, payload ?? {}, sessionId ?? sidArg()) as Promise<{
      ok: boolean; data?: unknown; error?: string; code?: string;
    }>,
};

/** E6 收尾：回执收件箱的审计追加订阅（主进程单向广播，只带 action/request_id/ts） */
const echo = {
  onAuditTick: (cb: (e: { action: string; request_id: string; ts: number }) => void) => {
    const handler = (_evt: unknown, payload: unknown) => {
      const p = payload as { action?: unknown; request_id?: unknown; ts?: unknown };
      if (!p || typeof p.action !== 'string') return;
      cb({
        action: p.action,
        request_id: typeof p.request_id === 'string' ? p.request_id : '',
        ts: typeof p.ts === 'number' ? p.ts : Date.now(),
      });
    };
    ipcRenderer.on(IPC.storageAuditTick, handler);
    return () => { ipcRenderer.removeListener(IPC.storageAuditTick, handler); };
  },
};

contextBridge.exposeInMainWorld('__ELECTRON__', true);
// 跨 Agent 共享投影（2026-12-07）：单一通道 + op 白名单；权限由主进程按会话判定
const share = {
  invoke: (op: string, payload?: unknown, sessionId?: string | null) =>
    ipcRenderer.invoke(IPC.shareInvoke, op, payload ?? {}, sessionId ?? sidArg()) as Promise<{
      ok: boolean; data?: unknown; error?: string; code?: string;
    }>,
};

contextBridge.exposeInMainWorld('api', { storage, echo, reflect, lifecycle, personal, share, loginVault, knowledge, hostScan, hostAgentDetect, tenant, ownerBindings, mcpClients, collector, trae, sessions, chatExports, vaultExport, agentArchive, webchatExport, webchatAudit, webchatRepair, webchatPurge, webchatExt, backup, dataRoot, log, recallWarmup, l0, setup, legacy, ledgerReset, rulesRejudge, ledgerFields, refineQueue, sync, llm, recallHard, appShell, webchatAuto, monitor, system, shell });
