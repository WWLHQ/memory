import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, safeStorage, session, shell, Tray } from 'electron';
process.on('uncaughtException', (err) => {
  console.error('[uncaught]', err?.message, err?.stack);
});
process.on('unhandledRejection', (reason) => {
  console.error('[unhandled-rejection]', reason);
});
// Electron 主进程入口：
// - bootstrap：静态服务 + 本机后端（home / agentOnboard / MCP / webhook）+ FileStorage（userData 持久化），
//   失败统一走 handleBootFailure（日志 + 弹窗 + exit(1)，A3）；
// - 窗口：主窗口加载 workspace.html（工作台壳层），webPreferences.preload 只注入主 frame；
// - IPC：channel 常量统一在 ipcChannels.ts，启动时校验注册完整性（A2）。
import { createServer, type HomeServer } from '../home/server.ts';
import { createServer as createAgentOnboardServer } from '../agentOnboard/server.ts';
import { SqliteStorage } from '../core/memagent/sqliteStorage.ts';
import { FilePersonalStore } from '../core/memagent/personalStoreFile.ts';
import { parsePersonalOwnerBindings, type PersonalOwnerBinding } from '../core/memagent/personalStore.ts';
import { createPersonalApi, type PersonalSyncPort } from '../core/memagent/personal.ts';
import { FileL0BlobStore, shouldRetryL0AfterCorrupt } from '../core/memagent/l0Store.ts';
import { backupTargetDir } from './backupFiles.ts';
import { validateAuditRecord as sharedValidateAuditRecord } from '../shared/auditShape.ts';
import { classifyExternalLink } from '../shared/externalLink.ts';
import { type BootPhase, shouldRunBootstrap, onReentry, nextPhase } from './bootState.ts';
import { IPC, BROADCAST_CHANNELS, missingChannels, handleBootFailure, SHELL_SHORTCUT_CHANNEL, type ShellShortcut } from './ipcChannels.ts';
import { broadcastAuditTick } from './auditTick.ts';
import { initAgentProbe, getMonitorStats } from './agentProbe.ts';
import { sampleSystemUsage } from './systemUsage.ts';
import { checkDataUse } from './dataUseGate.ts';
import { initActionLog, actionLog, actionLogError, tailActionLog } from './actionLog.ts';
import type { TenantContext } from '../types/home.ts';
import {
  DATA_ROOT_POINTER_VERSION, LEDGER_FILE_NAME, L0_FILE_NAME, L0_KEYRING_FILE_NAME,
  adoptLibraryDirIntoPlace, dataRootPointerPath, defaultDataRoot, detectDataRoots, ensureDirWritable,
  hasAnyData, hasLibraryDirs, migrateLegacyLibraryDir, readDataRootPointer, resolveLibraryPaths,
  samePath, summarizeDataDir, validateDataRootPath, wizardRequired, writeDataRootPointer,
  type DataRootPointer, type DataRootSummary, type LegacyLibraryMigrateReport, type LibraryPaths,
} from './dataRoot.ts';
import { classifiedPath, classifiedDir, libraryDir } from '../shared/dataLayout.ts';
import {
  isHiddenLaunch, loginItemArgs, readShellSettings, resolveCloseAction,
  writeShellSettings, type ShellSettings,
} from './appShell.ts';
import { isWebchatStoragePath } from './webchatWindow.ts';
import { AUDIT_FILE_NAME } from '../core/memagent/auditLog.ts';
import {
  applyProbeResult, applyProxyAccounting, llmEngineViews, loadLlmConfig, loadLlmGateway, loadLlmKeys, mergeLlmConfig,
  normalizeLlmCallOptions, saveLlmConfig, saveLlmKey, testEngine, type LlmConfigPatch, type LlmGatewayProvider,
} from './llmGateway.ts';
import { BILLING_TTL_MS, LlmBillingService } from './llmBilling.ts';
import { UNSET_MANUAL_BILLING } from '../shared/billing.ts';
import { createServer as httpCreateServer } from 'node:http';
import { RecallHardController } from './recallHard.ts';
import { ensureStableHookScript } from './recallHookScript.ts';
// 原子任务24B：宿主钩子自动注入（默认关闭，配置 host_hook_autoinject 显式开启）
import { runHostHookAutoInject } from './runHostHookAutoInject.ts';
// stdio 桥接脚本（2026-11-18）：写到引导指针同目录，客户端配置只留启动命令 → 令牌轮换零维护
// 端点常量与客户端配方同一真源（stdio 启动命令里的端点不许另写字面量）
import { MemoryPendingStore, type PendingStore } from '../core/memagent/pendingWrites.ts';
import { ensureSharedProject } from '../core/memagent/mcpRecall.ts';
import { FileTokenStore, type TokenStorePort } from '../core/memagent/tokenStore.ts';
import { FileMemberStore } from '../core/memagent/memberStore.ts';
import { loadOrCreateTenant } from './tenantSource.ts';
import { loadOwnerBindings } from './ownerBindings.ts';
import { DEFAULT_TENANT, type TenantTriple } from '../shared/tenantDefaults.ts';
import { evaluateUnownedSessionHealGate } from './unownedSessionGate.ts';
import { PgSyncHub } from '../core/memagent/pgSyncHub.ts';
import { reconcile as syncReconcileEngine } from '../core/memagent/sync.ts';
import type { Form, Memory } from '../core/memagent/types.ts';
import { SessionStore } from '../core/memagent/sessionStore.ts';
import { SESSION_RETENTION_DEFAULTS } from '../core/memagent/sessionTypes.ts';
import { FilePendingStore } from '../core/memagent/pendingStoreFile.ts';
import { createFilePendingCodec } from '../core/memagent/pendingCrypto.ts';
import { coreWrite } from '../core/memagent/memories.ts';
import { runShareIpc } from './shareIpc.ts';
import { exportShare } from '../core/memagent/share/index.ts';
import { loadShareConfig } from '../core/memagent/share/config.ts';
import type { ShareSessionSource } from '../core/memagent/share/types.ts';
import type { ModelGateConfig } from '../core/memagent/qualityGate.ts';
import type { ModelJudgeOptions } from '../core/memagent/modelGate.ts';
import {
  QUALITY_GATE_CONFIG_FILE, DEFAULT_QUALITY_GATE_CONFIG, normalizeQualityGateConfig,
  type QualityGateConfig,
} from '../shared/qualityGateConfig.ts';
import { L0Vault } from '../core/memagent/l0vault.ts';
import { demoteStubLayers, scanStubLayers } from '../core/memagent/legacyLayers.ts';
import { rejudgeRows, scanRowsForRejudge } from '../core/memagent/rejudge.ts';
import { backfillMissingFields, scanRowsForBackfill, parseBackfillFields } from '../core/memagent/fieldBackfill.ts';
import { normalizeTenantFields, scanRowsForTenantNormalize } from '../core/memagent/tenantNormalize.ts';
import { buildRecoveryCard, formatRecoveryCode } from '../core/memagent/l0Recovery.ts';
import {
  REFINE_QUEUE_FILE, REFINE_MAX_ROWS_PER_DAY, enqueueRows, loadRefineQueue, nextPending,
  reconcileAndPersistRefineQueue, reconcileRefineQueue, removeRefineQueueRowAndPersist,
  refineRowLayers, refineRetryLeft, saveRefineQueue, settleRowOutcome,
  mergeRefineOutcomeAfterAwait,
} from '../core/memagent/refineQueue.ts';
import { MemAgentError } from '../core/memagent/errors.ts';
import { cleanupTempFiles, createHomeLockStore, createL0KeyringStore } from './l0KeyringStore.ts';
import {
  applyDataRootMigration, auditArchiveBackupSources, backupPaths, ensureBackupScheduler, importLegacyDbDir,
  initBackupService, listBackups, loadBackupConfig, runBackupOnce, saveBackupConfig, scheduleRelaunch,
  type BackupConfig,
} from './backupService.ts';
import { registerRefineIpc as registerRefineIpcImpl } from './ipc/refineIpc.ts';
import { registerRecallHardIpc as registerRecallHardIpcImpl } from './ipc/recallHardIpc.ts';
import { registerMcpClientsIpc as registerMcpClientsIpcImpl } from './ipc/mcpClientsIpc.ts';
import { registerL0Ipc as registerL0IpcImpl } from './ipc/l0Ipc.ts';
import { registerStorageIpc as registerStorageIpcImpl } from './ipc/storageMainIpc.ts';
import { registerSetupIpc as registerSetupIpcImpl } from './ipc/setupIpc.ts';
import { registerTraeIpc } from './ipc/traeIpc.ts';
import { registerSessionIpc } from './ipc/sessionIpc.ts';
import { registerWebchatIpc, getWebchatAuto, stopWebchatAuto } from './ipc/webchatIpc.ts';
import { registerLedgerResetIpc } from './ipc/ledgerResetIpc.ts';
import { registerReflectWiring } from './ipc/reflectWiring.ts';
import { startAgentBridges } from './agentBridge.ts';
import { createCollectorService, COLLECTOR_INTERVAL_MS, COLLECTOR_MAX_PER_ROUND } from './collectorService.ts';
import { createSessionAudit } from './sessionAudit.ts';
import { createScheduleService } from './scheduleService.ts';
import { proxyAccountingFromSnapshot, proxyCapsFromSnapshot, findParamsSnapshot } from '../core/memagent/paramsSnapshot.ts';
import { UNSET_PROXY_ACCOUNTING, proxyCostToday } from '../shared/proxyAccounting.ts';
import { JsVectorBackend } from '../core/memagent/vector.ts';
import { createMemAgent } from '../core/memagent/agent.ts';
import { createHybridRecallOptions } from './hybridAssembly.ts';
import type { DenseMemIndex } from './denseMemIndex.ts';
import { runDenseWarmup } from './denseWarmup.ts';
import { EMPTY_WARMUP_STATUS, type DenseWarmupStatus } from '../shared/denseWarmupStatus.ts';
import type { HybridRecallOptions } from '../core/memagent/types.ts';

// P2.5（2026-12-05）：dense 预热进度的**唯一真值**——主进程写，参数页经 IPC 只读。
// 只放计数与状态，不放正文/指纹/路径；未启用时保持 disabled（UI 据此不显示进度块）。
let denseWarmupStatus: DenseWarmupStatus = { ...EMPTY_WARMUP_STATUS };

// T6（2026-12-04）：hybrid 召回单例——bootstrap 构造一次，参数页开关热改 enabled/mmr。
// 缺省口径（用户拍板）：未配置 = 开（enabled 默认 true）；MMR 实验层默认关。
let hybridRecall: HybridRecallOptions | undefined;

// A 方案（2026-12-05）：常驻向量索引句柄——装配层交出，主进程负责 reload 与 index/drop。
// 不放进 hybridRecall：内核只应看到 `denseScan` 这个纯函数，不该拿到索引对象的其它能力。
let denseMemIndexRef: DenseMemIndex | null = null;

/** 索引 reload 收口：任何失败只记日志，绝不让召回因索引刷新失败而不可用 */
function reloadDenseIndex(tag: string): void {
  if (!denseMemIndexRef) return;
  const started = Date.now();
  try {
    denseMemIndexRef.reload();
    void mlog('hybrid:dense-index-reload', { tag, size: denseMemIndexRef.size, ms: Date.now() - started });
  } catch (e) {
    void mlog('hybrid:dense-index-reload-error', { tag, error: String((e as Error)?.message ?? e) });
  }
}

/** 参数页保存后即时生效：读 params:v1 快照里的 hybrid_enabled / hybrid_mmr 热改单例字段 */
async function refreshHybridFlags(): Promise<void> {
  if (!hybridRecall) return;
  try {
    const rows = await storage.listMemories({});
    const snap = findParamsSnapshot(rows);
    const cfg = snap?.cfg ?? {};
    hybridRecall.enabled = cfg.hybrid_enabled !== false; // 缺省开（T6 用户拍板）
    hybridRecall.mmr = { enabled: cfg.hybrid_mmr === true }; // 实验层默认关；sim 缺省由 agent 用 dense
  } catch {
    // 读不到快照保持现值，不猜测、不翻转
  }
}
import { FakeLlmProvider } from '../core/memagent/llm.ts';
import { reflectMemory } from '../core/memagent/reflectionService.ts';
import { purgeExpiredReflectRuns } from '../core/memagent/reflectionStore.ts';
import { parseReflectInput } from '../core/memagent/reflectContract.ts';
import { resolveReflectFlags } from '../core/memagent/reflectionFlags.ts';
import { startReflectShadowSweep } from './reflectShadowSweep.ts';
import { startReflectStaleSweep } from './reflectStaleSweep.ts';
import { createLifecycleIpcHandler } from './lifecycleIpc.ts';
import { knowledgeInvoke } from './knowledgeIpc.ts';
import type { KbDenseProvider } from './knowledgeVector.ts';
import { KB_VECTOR_DIM } from '../core/memagent/knowledge/chunkStore.ts';
import { createSafeStorageCipher } from './notionCipher.ts';
import { loginVaultInvoke } from './loginVaultIpc.ts';
import { readFile, appendFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { join, extname, normalize, sep, basename, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, statSync } from 'node:fs';

// ═══════════════════════════════════════════════════════════════════════════
// 文件地图（改代码先看这里；按 § 标题搜索，不要依赖行号）：
//   §1 路径与常量（DIST / USER_DATA / 端口）          搜 "§1 路径与常量"
//   §2 数据根目录（首次选择/迁移/指针）                搜 "§2 数据根目录"
//   §3 IPC 信任基座（来源白名单/注册表/采集器常量）    搜 "§3 IPC 信任基座"
//   §4 诊断日志（flog / mlog / mcp-token）             搜 "§4 诊断日志"
//   §5 备份（配置/调度/执行/列表）                     搜 "§5 备份"
//   §6 管理员门禁 + 备份/数据根 IPC                    搜 "§6 管理员门禁"
//   §6c MCP 客户端接入 IPC（状态/片段/一键写入）        搜 "§6c MCP 客户端接入"
//   §6d LLM 精炼网关 IPC（配置/拨测/逐层代理）          搜 "§6d LLM 精炼网关"
//   §7 静态服务与请求来源判定                          搜 "§7 静态服务"
//   §8 IPC 包装器 + 日志/存储 IPC                      搜 "§8 IPC 包装器"
//   §9 悬浮窗（Claude 归因）                           搜 "§9 悬浮窗"
//   §10 bootstrap（数据根→后端→采集器→窗口→退出）      搜 "§10 bootstrap"
//   §11 单实例与窗口生命周期                           搜 "§11 生命周期"
// 排查入口：<数据根>/actions.log（一行一个动作，格式 [ts] [level] [scope:action] [rid] {json}）。
// ═══════════════════════════════════════════════════════════════════════════

// ── §1 路径与常量 ───────────────────────────────────────────────────────────
// 静态资源目录：esbuild 产物位于 <root>/dist-electron/main.cjs，故 __dirname/../dist 即 <root>/dist；
// 打包后为 resources/app/dist（相对布局不变）。兜底再试 app.getAppPath()/dist（asar 场景）。
function resolveDistDir(): string {
  const candidate = join(__dirname, '..', 'dist');
  if (existsSync(candidate)) return candidate;
  try {
    const inApp = join(app.getAppPath(), 'dist');
    if (existsSync(inApp)) return inApp;
  } catch { /* ignore */ }
  return candidate;
}
// 顶层不再直接调用 app.getPath（避免 require('electron') 在打包环境中解析到 shim 导致崩溃）
// USER_DATA / DB_PATH 等在 bootstrap() 内部延迟初始化
const DIST = resolveDistDir();

/**
 * 批次62 A 方案：强制召回钩子脚本的真实路径。
 * 打包态 = dist-electron/recall-hard/force_recall.mjs（build:electron 生成的**自包含**产物，
 * 宿主用系统 node 直接执行，不依赖仓库源码与 TS 剥离）；
 * 开发态回退仓库 `.codebuddy/hooks/force_recall.mjs`（薄壳 import 同一份 recallHook.ts）。
 * 两者都不存在时不猜，返回打包态路径 —— 由 RecallHardController 在 UI 上如实报「脚本不存在」。
 */
function resolveRecallHookScript(): string {
  const packed = join(__dirname, 'recall-hard', 'force_recall.mjs');
  const dev = join(__dirname, '..', '..', '.codebuddy', 'hooks', 'force_recall.mjs');
  const source = existsSync(packed) ? packed : (existsSync(dev) ? dev : packed);
  // 2026-11-16 实测事故后改：宿主用**外部 node** 执行这个脚本，node 不认 asar 归档内的虚拟路径
  // （…\resources\app.asar\…\force_recall.mjs 在真实文件系统上不存在 → 每轮 ERR_MODULE_NOT_FOUND）。
  // 而打包态 __dirname 本身就是 …\app.asar.unpacked\dist-electron，写进宿主后又绑死了安装目录。
  // 两种路径都不可靠，所以统一复制到数据根固定位置，宿主配置只认这一个不变路径。
  const stable = ensureStableHookScript(source, USER_DATA);
  if (stable.degraded) {
    void mlog('recall-hard:hook-script-degraded', { note: stable.note, source, used: stable.path });
  } else if (stable.copied) {
    void mlog('recall-hard:hook-script-staged', { from: source, to: stable.path });
  }
  return stable.path;
}
// USER_DATA / DB_PATH 等移至 bootstrap 内部（顶层 let 声明，bootstrap 内赋值；
// flog/mlog 等顶层函数闭包依赖这些变量，必须在顶层声明而非 const 初始化）
let USER_DATA: string;
let DB_PATH: string;
/** 批次37-A：L0 原数据库文件（密文独立成库，不再和 L1–L6 混在 memories.db.json 里） */
let L0_DB_PATH: string;
/**
 * 批次41-A：内核审计账本文件（追加式 JSONL，跟记忆库同目录）。
 * 审计从 `memories.db.json` 里搬出去的理由只有一个：以前每追加一条审计 = 整库 stringify + fsync + rename。
 */
let AUDIT_PATH: string;
/** 批次37-A：L0 原数据库实例（主进程独占写；页面只能经 l0:blobs 按会话批量回读密文） */
let l0Store: FileL0BlobStore;
/** L0-first 拦截标记写入口（2026-11-17 用户拍板：不建独立备份文件，复用主 L0 库，bak_* 条目做标记） */
let l0BackupStore: FileL0BlobStore;
/**
 * 批次42-B：云端同步中枢（主进程 pglite 落盘，dataDir = 数据根 sync-hub/）。
 * init 失败不阻断应用启动（同步是增量能力）：置 null 并记日志，sync:* handler 如实报「中枢未就绪」。
 */
let syncHub: PgSyncHub | null = null;
/**
 * 批次37-B：两个库 + 密钥环的真实路径（按指针 ledgerDir/l0Dir 解析）。
 * 未走过首启向导的老指针两个字段都没有 → 都跟随数据根，行为与拆库前一致；
 * 但 `isSetupComplete()` 仍为 false，窗口照样进向导（兼容读取 ≠ 免向导）。
 */
let LIB_PATHS: LibraryPaths;
/** 密钥环与 L0 原数据库同目录：恢复 L0 需要的两件东西必须放在一起备份/搬走 */
let L0_KEYRING_PATH: string;
let MAIN_LOG: string;
let BACKUP_CFG_PATH: string;
let COLLECTOR_CURSOR_FILE: string;
let SESSION_BACKFILL_CURSOR_FILE: string;
let storage: SqliteStorage;
/** Phase 1 会话层：与 storage 同库；初始化失败置 null，IPC 如实报“会话存储未初始化”，不造假。 */
let sessionStore: SessionStore | null = null;

/** P1：会话摘要与写入共用 routeProxy 的封顶/当日花费快照。 */
async function sessionSummaryProxyOptions(): Promise<{
  priceCap: number | null; costCap: number | null; usedToday: number;
}> {
  const [mems, audits] = await Promise.all([storage.listMemories({}), storage.queryAudit({})]);
  const caps = proxyCapsFromSnapshot(mems);
  return {
    priceCap: caps.price_cap,
    costCap: caps.cost_cap,
    usedToday: proxyCostToday(audits),
  };
}
/**
 * 机器级租户三元组（45-A1 tenant.json 真源）。原为 bootstrap 局部 const；
 * T2 的 tenant:normalize handler 需要读它做归一目标 → 提升为模块级（bootstrap 内启动期一次性赋值，
 * 语义不变：tenant:set 改文件后仍须重启才会重新加载到本变量，「重启生效」口径不变）。
 */
let tenantTriple: TenantTriple = { ...DEFAULT_TENANT };
/** 第一轮个人记忆：独立于记忆主库的文件存储（<数据根>/personal-memory.db.json） */
let personalStoreRef: FilePersonalStore | null = null;
/**
 * 第二轮 owner 口径：登录账号 → 内核账号显式绑定（env MAM_PERSONAL_OWNER_BINDINGS）。
 * 未配置 / 不同名不绑定 → 个人条目仅本机可见，agent 不召回（fail-closed，绝不静默并号）。
 */
let personalOwnerBindings: PersonalOwnerBinding[] = [];
/** 登录会话真源（批次7）：敏感 IPC 经此校验管理员身份；bootstrap 创建后赋值 */
let homeServerRef: HomeServer | null = null;
/** L0 密钥环（§4.4）：DEK 只在主进程内存；退出时清空写密钥缓存 */
let l0VaultRef: L0Vault | null = null;
/**
 * 批次37-G：本次运行内**待导出**的 L0 恢复卡（正文含恢复码，只在内存，绝不落数据根/日志）。
 * 换发新卡即覆盖；导出成功不改写（用户可能第一次选了别处想再存一份）。
 */
let pendingRecoveryCard: { fingerprint: string; text: string } | null = null;
/**
 * 批次37-B：本次运行是否真导出过一张恢复卡。
 * 只在内存里记账（换发新卡即清零），所以「没导出过就重启」不会留下一个可以糊弄过去的持久标记。
 */
let recoveryCardExported = false;
/**
 * 批次62 UI 开关：A 宿主钩子 / B 内置 LLM 网关 / C 严格首步召回门禁 的主进程控制器。
 * bootstrap 内创建（依赖 USER_DATA 与 mcpToken）；C 的门禁 getter 直接传给 runMcpHttpServer，
 * 因此 UI 切换即时生效、无需重启；A/B 由它按配置 reconcile 到真值。
 */
let recallHard: RecallHardController | null = null;
const MIRROR_PORT = 8201;
const AGENT_ONBOARD_PORT = 8200;
const MCP_PORT = 8202;
const MCP_HTTP_PORT = 8204;
const WEBHOOK_PORT = 8203;
/**
 * 插件导出接收端（2026-11-16）：插件 POST 到 127.0.0.1 由应用自己落盘。
 * 端口被占就 +1 探测（最多 +9），实际端口写进插件目录的 runtime.json，插件不需要猜。
 */
/** 批次37-A：l0:blobs 单次回读上限（渲染层按 200 一批，留出余量；超限如实拒绝而不是静默截断） */
const L0_BLOBS_MAX_IDS = 500;
/**
 * 批次48 S11：顶部四段（定稿 final-01-workspace 实测）——
 * 第 1 段标题行高 32px，系统只画三个窗口按钮（titleBarOverlay 覆盖在标题行右侧）；
 * 菜单行 / Ribbon 标签行 / 功能区都在自绘内容里，不占用系统标题栏高度。
 */
const TITLEBAR_HEIGHT = 32;
const TITLEBAR_LIGHT = { color: '#f6f7fa', symbolColor: '#1f2430' };
const TITLEBAR_DARK = { color: '#1c2330', symbolColor: '#dde4f2' };

// ── §2 数据根目录（批次6）───────────────────────────────────────────────────
// 引导指针固定放在 %APPDATA%\MultiAgent Memory\data-root.json（不随 userData 漂移）；
// 有指针时在 app ready 前 setPath，保证 Chromium 缓存与全部应用数据都落在用户选定目录。
let APP_DATA_DIR: string | null = null;
try {
  APP_DATA_DIR = app?.getPath ? normalize(app.getPath('appData')) : null;
} catch {
  APP_DATA_DIR = null;
}
const DATA_ROOT_POINTER: string | null = APP_DATA_DIR ? dataRootPointerPath(APP_DATA_DIR) : null;
const DEFAULT_DATA_ROOT: string | null = APP_DATA_DIR ? defaultDataRoot(APP_DATA_DIR) : null;

type DataRootSetupReason = 'first-run' | 'corrupt' | 'unusable';
interface DataRootStartup { root?: string; setup?: DataRootSetupReason; previousRoot?: string; error?: string }
let dataRootPointerWriteError: string | null = null;

/** 启动早期解析数据根：可用则在 ready 前 setPath；首次启动/指针损坏/目录不可用 → 交给 prepareDataRoot */
function resolveDataRootAtStartup(): DataRootStartup {
  if (!APP_DATA_DIR || !DATA_ROOT_POINTER) return { setup: 'unusable', error: '无法确定应用数据目录（appData）' };
  const read = readDataRootPointer(DATA_ROOT_POINTER);
  if (read.status === 'missing') return { setup: 'first-run' };
  if (read.status === 'corrupt') return { setup: 'corrupt', error: read.error };
  const v = validateDataRootPath(read.pointer.root);
  if (!v.ok) return { setup: 'unusable', previousRoot: read.pointer.root, error: v.error };
  const writable = ensureDirWritable(v.root);
  if (!writable.ok) return { setup: 'unusable', previousRoot: v.root, error: writable.error };
  try {
    app.setPath('userData', v.root);
    return { root: v.root };
  } catch (e) {
    return { setup: 'unusable', previousRoot: v.root, error: `设置 userData 失败：${String((e as Error)?.message ?? e)}` };
  }
}
const dataRootStartup = resolveDataRootAtStartup();

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function describeSummary(s: DataRootSummary): string {
  const when = s.newest ? new Date(s.newest).toLocaleString() : '无修改记录';
  return `${s.dir}（${s.files} 个文件，${formatBytes(s.bytes)}，最近修改 ${when}）`;
}

/** 首启/修复对话框：默认位置 / 选择文件夹 / 退出；不可写就带着原因继续问，绝不静默降级 */
async function chooseDataRootInteractive(): Promise<string | null> {
  const repair = dataRootStartup.setup === 'unusable';
  let lastError = dataRootStartup.error ?? '';
  if (repair && dataRootStartup.previousRoot) lastError = `上次使用的数据目录不可用：${dataRootStartup.previousRoot}\n原因：${lastError}`;
  for (;;) {
    const res = await dialog.showMessageBox({
      type: repair || dataRootStartup.setup === 'corrupt' ? 'warning' : 'question',
      title: '选择数据存放位置',
      message: repair ? '数据目录不可用，请重新选择' : '首次启动：选择数据存放位置',
      detail: [
        lastError,
        `默认位置：${DEFAULT_DATA_ROOT}`,
        '记忆库、采集游标、main.log、MCP 令牌、备份配置等全部数据都会保存在该位置。',
      ].filter(Boolean).join('\n\n'),
      buttons: repair ? ['重新选择文件夹…', '改用默认位置', '退出'] : ['使用默认位置', '选择文件夹…', '退出'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (res.response === 2) return null;
    const useDefault = repair ? res.response === 1 : res.response === 0;
    if (useDefault) {
      const w = ensureDirWritable(DEFAULT_DATA_ROOT as string);
      if (w.ok) return DEFAULT_DATA_ROOT;
      lastError = `默认位置不可写：${w.error}`;
      continue;
    }
    const pick = await dialog.showOpenDialog({ title: '选择数据存放文件夹', properties: ['openDirectory', 'createDirectory'] });
    if (pick.canceled || !pick.filePaths[0]) continue;
    const v = validateDataRootPath(pick.filePaths[0]);
    if (!v.ok) { lastError = v.error; continue; }
    const w = ensureDirWritable(v.root);
    if (!w.ok) { lastError = `目录不可写：${w.error}`; continue; }
    return v.root;
  }
}

/** 目标位置已是空目录时，询问是否复制最近一份旧数据；绝不把两份不同记忆库合并 */
async function chooseMigrationSource(chosenRoot: string): Promise<string | undefined> {
  if (!APP_DATA_DIR || hasAnyData(chosenRoot)) return undefined;
  const candidates: DataRootSummary[] = [];
  const push = (s: DataRootSummary) => { if (!candidates.some((c) => samePath(c.dir, s.dir))) candidates.push(s); };
  if (dataRootStartup.previousRoot && existsSync(dataRootStartup.previousRoot)
    && !samePath(dataRootStartup.previousRoot, chosenRoot) && hasAnyData(dataRootStartup.previousRoot)) {
    push(summarizeDataDir(dataRootStartup.previousRoot));
  }
  for (const s of detectDataRoots(APP_DATA_DIR, chosenRoot)) push(s);
  candidates.sort((a, b) => b.newest.localeCompare(a.newest) || b.bytes - a.bytes);
  const best = candidates[0];
  if (!best) return undefined;
  const others = candidates.slice(1);
  const res = await dialog.showMessageBox({
    type: 'question',
    title: '检测到旧数据',
    message: '是否把旧数据复制到新的数据位置？',
    detail: [
      `迁移源：${describeSummary(best)}`,
      others.length ? `其他检测到的位置（不会自动迁移）：\n${others.map(describeSummary).join('\n')}` : '',
      '迁移只复制白名单数据（记忆库/采集游标/日志/MCP 令牌/备份配置等），不覆盖新位置已有文件，也不删除旧位置。',
    ].filter(Boolean).join('\n\n'),
    buttons: ['迁移旧数据', '不迁移（从空库开始）'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  return res.response === 0 ? best.dir : undefined;
}

/**
 * 读指针（批次37-B 向导与 `dataRoot:get` 共用）。没有指针文件 / 损坏 → null，
 * 由调用方按「没配好」处理：向导会重新问，绝不静默当成已配置。
 */
function readSetupPointer(): DataRootPointer | null {
  const r = DATA_ROOT_POINTER ? readDataRootPointer(DATA_ROOT_POINTER) : ({ status: 'missing' } as const);
  return r.status === 'ok' ? r.pointer : null;
}

/**
 * 首启向导是否还开着（批次37-B 的唯一门禁口径）：
 * `setupDone` 只有在「两库位置已定 + L0 管理密码已设 + 恢复卡已导出」三件事都做完后才置真，
 * 所以这里只看指针字段就够了——升级上来的老指针没有 setupDone，照样进向导（用户拍板：升级也走强制向导）。
 */
function isWizardIncomplete(): boolean {
  // 批次41-H：主进程判定收成纯函数 wizardRequired（缺失/损坏/老指针没 setupDone 一律进向导），端壳只做读指针
  const read = DATA_ROOT_POINTER ? readDataRootPointer(DATA_ROOT_POINTER) : ({ status: 'missing' } as const);
  return wizardRequired(read);
}

/** 主窗口地址：向导没走完先进 setup.html，走完进 workspace.html（工作台壳层，带上两个后端端口） */
function mainWindowUrl(staticPort: number, wizardFirst: boolean): string {
  const origin = `http://127.0.0.1:${staticPort}`;
  if (wizardFirst) return `${origin}/setup.html`;
  // 2026-11-22 修复：backend 必须给「镜像服务的完整 origin」，不能再拼一次静态端口
  // （旧值 http://127.0.0.1:<静态端口>:8201 不是合法 URL，页面每次都报 backend_param_rejected 再兜底）。
  const backend = `http://127.0.0.1:${MIRROR_PORT}`;
  const agentBackend = `http://127.0.0.1:${AGENT_ONBOARD_PORT}`;
  return `${origin}/workspace.html?backend=${backend}&agentBackend=${agentBackend}`;
}

/**
 * 库位置选择（批次37-B 第一段向导）。
 * 取消 = 返回 null，由调用方诚实退出；绝不带着半配好的指针继续启动，也不替用户塞默认值。
 */
async function chooseLibraryDir(step: string, what: string, defaultDir: string): Promise<string | null> {
  for (;;) {
    const res = await dialog.showMessageBox({
      type: 'question',
      title: `首启设置 ${step}`,
      message: `${what}放在哪里？`,
      detail: [
        `默认位置：${defaultDir}`,
        '两个库可以在同一目录，也可以分开（比如把原数据库单独放加密盘）。',
        '文件名固定、不可改：记忆库 memories.db.json / 原数据库 memories.l0.json，密钥环 l0-keyring.json 与原数据库同目录。',
        '所选目录必须可写；选已有库文件的目录=直接用那份，向导不会覆盖它。',
      ].join('\n'),
      buttons: ['使用默认位置', '选择文件夹…', '退出'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (res.response === 2) return null;
    if (res.response === 0) return defaultDir;
    const pick = await dialog.showOpenDialog({ title: `${step} 选择文件夹`, properties: ['openDirectory', 'createDirectory'] });
    if (pick.canceled || !pick.filePaths[0]) continue;
    const v = validateDataRootPath(pick.filePaths[0]);
    if (!v.ok) { dialog.showErrorBox('目录不可用', v.error); continue; }
    const w = ensureDirWritable(v.root);
    if (!w.ok) { dialog.showErrorBox('目录不可写', `${v.root}\n${w.error}`); continue; }
    return v.root;
  }
}

/**
 * 换目录时把数据根里的同名库**复制**过去（不删源、目标已存在则不动）。
 * 记忆库 / 原数据库 / 密钥环 / 审计账本四件都走这里——少搬一件就等于把恢复与追责的拼图拆散了。
 */
function adoptLibraryFile(fromDir: string, toDir: string, fileName: string): { copied: boolean; kept_target: boolean; error?: string } {
  if (samePath(fromDir, toDir)) return { copied: false, kept_target: false };
  const dst = join(toDir, fileName);
  const src = join(fromDir, fileName);
  if (existsSync(dst)) return { copied: false, kept_target: true };
  if (!existsSync(src)) return { copied: false, kept_target: false };
  try {
    mkdirSync(toDir, { recursive: true });
    copyFileSync(src, dst);
    return { copied: true, kept_target: false };
  } catch (e) {
    return { copied: false, kept_target: false, error: String((e as Error)?.message ?? e) };
  }
}

/** 两库位置依次问完（原数据库默认跟记忆库同目录）；任一步取消 → null */
async function chooseLibraryDirs(root: string): Promise<{ ledgerDir: string; l0Dir: string } | null> {
  // 2026-11-18 归类布局：两库默认落到 <数据根>/data（不能叫 databases——Chromium 保留名），
  // 用户仍可在对话框里改选任意目录。
  const libsRoot = libraryDir(root);
  const ledgerDir = await chooseLibraryDir('1/2', 'L1–L6 记忆库（可检索正文 + 层级 + 审计）', libsRoot);
  if (!ledgerDir) return null;
  const l0Dir = await chooseLibraryDir('2/2', 'L0 原数据库（每条记忆的加密原文，唯一的原件副本）', ledgerDir);
  if (!l0Dir) return null;
  return { ledgerDir, l0Dir };
}

/** 把两库位置写进指针（保留 root / migrateFrom 等既有字段）；失败弹错误框并返回 false */
function persistPointer(pointer: DataRootPointer): boolean {
  if (!DATA_ROOT_POINTER) return false;
  try {
    writeDataRootPointer(DATA_ROOT_POINTER, { ...pointer, updatedAt: new Date().toISOString() });
    return true;
  } catch (e) {
    dialog.showErrorBox('无法保存库位置设置', `本次仍使用所选位置，但下次启动会重新询问。\n${String((e as Error)?.message ?? e)}`);
    return false;
  }
}

/**
 * 批次37-B 第一段：把两个库的位置定下来并落指针，然后重启（路径在 ready 前解析，重启才生效）。
 * 已指定过（指针两个字段都在）直接放行。返回 false = 已安排退出，调用方不再继续 bootstrap。
 */
async function ensureLibraryDirs(pointer: DataRootPointer): Promise<boolean> {
  if (hasLibraryDirs(pointer)) return true;
  const dirs = await chooseLibraryDirs(pointer.root);
  if (!dirs) {
    actionLog('dataRoot', 'setup:dirs-canceled', { root: pointer.root });
    app.exit(0);
    return false;
  }
  const next: DataRootPointer = { ...pointer, ledgerDir: dirs.ledgerDir, l0Dir: dirs.l0Dir };
  actionLog('dataRoot', 'setup:dirs-set', { ledgerDir: dirs.ledgerDir, l0Dir: dirs.l0Dir });
  if (!persistPointer(next)) { app.exit(0); return false; }
  try {
    app.relaunch();
  } catch (e) {
    console.error('[setup] relaunch failed', e);
  }
  app.exit(0);
  return false;
}

/**
 * 批次37-B：把数据根里已有的库文件补送到各自目录（复制，不删源，目标已存在一律不动）。
 * 放在 bootstrap 里而不是向导里，是因为 migrateFrom（旧数据迁移）也在这一步才落进数据根——
 * 向导执行时那两个文件可能还没搬来。缺这一句的后果是「换了目录 → 账本凭空变空」，所以每启动都核对一次。
 */
function adoptLibraryFilesIntoPlace(): void {
  const moves: [string, ReturnType<typeof adoptLibraryFile>][] = [
    ['记忆库', adoptLibraryFile(USER_DATA, LIB_PATHS.ledgerDir, LEDGER_FILE_NAME)],
    ['原数据库', adoptLibraryFile(USER_DATA, LIB_PATHS.l0Dir, L0_FILE_NAME)],
    ['L0 密钥环', adoptLibraryFile(USER_DATA, LIB_PATHS.l0Dir, L0_KEYRING_FILE_NAME)],
    ['审计账本', adoptLibraryFile(USER_DATA, LIB_PATHS.ledgerDir, AUDIT_FILE_NAME)],
  ];
  // 批次49 P1-13：增量日志与记忆库同批补送；目标已有记忆库时不动它，避免把两份日志混在一起。
  if (!moves[0][1].kept_target) {
    const journal = adoptLibraryFile(USER_DATA, LIB_PATHS.ledgerDir, `${LEDGER_FILE_NAME}.journal.jsonl`);
    if (journal.copied || journal.error) moves.push(['记忆库增量日志', journal]);
  }
  const copied: string[] = moves.filter(([, r]) => r.copied).map(([n]) => n);
  const errors = moves.filter(([, r]) => r.error).map(([n, r]) => `${n}: ${r.error}`);
  // 批次41-A：归档目录整批补送（逐文件，目标同名不动）——漏了它 = 换了目录后历史审计查不到
  const archive = adoptLibraryDirIntoPlace(USER_DATA, LIB_PATHS.ledgerDir, 'audit-archive');
  if (archive.copied > 0) copied.push(`审计归档（${archive.copied} 个文件）`);
  for (const err of archive.errors) errors.push(`审计归档: ${err}`);
  if (copied.length > 0 || errors.length > 0) {
    actionLog('dataRoot', 'setup:library-adopted', { copied, errors, ledgerDir: LIB_PATHS.ledgerDir, l0Dir: LIB_PATHS.l0Dir });
  }
  if (errors.length > 0) {
    dialog.showErrorBox('库文件没能送到指定目录', `${errors.join('\n')}\n\n向导不会删原文件；本次按指定目录启动，若那里没有库就是空账本——请手动复制或重新选择目录。`);
  }
}

/**
 * ready 后、bootstrap 前：首次启动/指针损坏/原目录不可用时完成选择，写指针并重启。
 * 重启后指针在 ready 前生效，Chromium 缓存与全部应用数据才真正落到新根目录。
 */
async function prepareDataRoot(): Promise<boolean> {
  if (!dataRootStartup.setup) {
    // 数据根可用，但两库位置从未指定（升级上来的老指针）→ 照样强制走一次向导
    const read = DATA_ROOT_POINTER ? readDataRootPointer(DATA_ROOT_POINTER) : { status: 'missing' as const };
    if (read.status !== 'ok') return true;
    return ensureLibraryDirs(read.pointer);
  }
  if (!APP_DATA_DIR || !DEFAULT_DATA_ROOT || !DATA_ROOT_POINTER) {
    throw new Error('无法确定应用数据目录（appData），请检查系统环境后重试');
  }
  const root = await chooseDataRootInteractive();
  if (!root) { app.exit(0); return false; }
  const migrateFrom = await chooseMigrationSource(root);
  dataRootStartup.setup = undefined;
  const base: DataRootPointer = {
    version: DATA_ROOT_POINTER_VERSION,
    root,
    ...(migrateFrom ? { migrateFrom } : {}),
    updatedAt: new Date().toISOString(),
  };
  try {
    writeDataRootPointer(DATA_ROOT_POINTER, base);
  } catch (e) {
    dataRootPointerWriteError = String((e as Error)?.message ?? e);
    dialog.showErrorBox('无法保存数据位置', `本次仍使用所选位置，但下次启动会重新询问。\n${dataRootPointerWriteError}`);
    try { app.setPath('userData', root); } catch { /* ignore */ }
    return true;
  }
  // 首启在同一次向导里接着问两个库的位置（ensureLibraryDirs 自己负责重启与退出）
  return ensureLibraryDirs(base);
}

// IPC 信任面：只接受精确的页面来源（静态服务端口在 bootstrap 拿到后填充）+ dist 下的 file: 页面。
// 绝不接受「任意 127.0.0.1 端口」——否则开发服务器或其它本机应用的页面也能调存储/备份 IPC。
// ── §3 IPC 信任基座 ─────────────────────────────────────────────────────────
const trustedIpcOrigins = new Set<string>();
let trustedFileRoot: string | null = null;
const registeredIpcChannels = new Set<string>();

// 端口冲突改由单实例锁 + 各 server 的 error 事件兜底诊断：
// 不在模块加载期杀任何进程（避免误杀占用同端口的他人程序）。
// COLLECTOR_CURSOR_FILE 改为 bootstrap 内赋值（USER_DATA 在 app ready 后才可用）

// storage / MAIN_LOG 改为 bootstrap 内赋值（DB_PATH/USER_DATA 在 app ready 后才可用）
// ── §4 诊断日志（旧版 mlog；批次7 起新代码一律用 actionLog）─────────────
/**                                                    bootstrap         ?+ collector                                */
async function mlog(step: string, detail?: unknown): Promise<void> {
  try {
    await mkdir(USER_DATA, { recursive: true });
    const ts = new Date().toISOString();
    const extra = detail === undefined ? '' : ' ' + JSON.stringify(detail);
    await appendFile(MAIN_LOG, `[${ts}] ${step}${extra}\n`, 'utf8');
  } catch {
    //                               
  }
}

/**
 * MCP 访问令牌：首次启动生成 32 字节随机 hex 并持久化到 userData/mcp-token.txt（0600），后续复用。
 * 只允许通过文件把令牌交给 Agent；绝不打进日志/审计。
 */
function loadOrCreateMcpToken(): string {
  const file = classifiedPath(USER_DATA, 'mcp-token.txt');
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(saved)) return saved;
  } catch {
    /* 首次启动：文件不存在 */
  }
  const token = randomBytes(32).toString('hex');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, token + '\n', { encoding: 'utf8', mode: 0o600 });
  return token;
}

type AdminGate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

/**
 * 敏感 IPC 的管理员闸门（批次7）：会话必须是 home server 真源里的有效会话，且 role=admin。
 * 拒绝时落一行 warn 日志（channel + 原因）；成功路径由 handleIpc 的统一耗时日志覆盖。
 */
// ── §6 管理员门禁 + 备份/数据根 IPC ─────────────────────────────────────────
/** 敏感 IPC 的管理员校验：以 home server 会话为准（不信任渲染层自报角色） */
function requireAdmin(sessionId: unknown, channel: string): AdminGate {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  const ctx = sid ? homeServerRef?.getSessionContext(sid) ?? null : null;
  if (!ctx) {
    actionLog('ipc', channel, { denied: 'no_session' }, { level: 'warn' });
    return { ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作（会话已过期或未登录）' };
  }
  if (ctx.role !== 'admin') {
    actionLog('ipc', channel, { denied: 'not_admin', user: ctx.user_id }, { level: 'warn' });
    return { ok: false, code: 'E_AUTH_FORBIDDEN', error: '需要管理员权限' };
  }
  return { ok: true, ctx };
}

async function registerBackupIpc(): Promise<void> {
  ensureBackupScheduler();
  handleIpc(IPC.backupGetConfig, (_e, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.backupGetConfig);
    return loadBackupConfig();
  });
  handleIpc(IPC.backupSaveConfig, (_e, patch: Partial<BackupConfig>, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.backupSaveConfig);
    if (!gate.ok) return { ok: false, error: gate.error };
    const cur = loadBackupConfig();
    const cfg = { ...cur, ...patch };
    // 钳制
    cfg.hour = Math.min(23, Math.max(0, Math.round(cfg.hour ?? 3)));
    cfg.minute = Math.min(59, Math.max(0, Math.round(cfg.minute ?? 0)));
    cfg.keepCount = Math.min(50, Math.max(1, Math.round(cfg.keepCount ?? 7)));
    cfg.enabled = !!cfg.enabled;
    cfg.dir = typeof cfg.dir === 'string' ? cfg.dir.trim() : '';
    // 批次41-F：手动改 dir 也走与数据根同一套校验（绝对路径 / 拒 UNC·相对 / 可写），
    // 拒绝时如实报错不落配置——配错目录会让滚动删除在共享目录里误删别人的同名文件。
    if (cfg.dir) {
      const dv = validateDataRootPath(cfg.dir);
      if (!dv.ok) {
        void mlog('backup:dir-invalid', { by: gate.ctx.user_id, dir: cfg.dir, error: dv.error });
        return { ok: false, error: `备份目录非法：${dv.error}` };
      }
      const dw = ensureDirWritable(dv.root);
      if (!dw.ok) {
        void mlog('backup:dir-unwritable', { by: gate.ctx.user_id, dir: dv.root, error: dw.error });
        return { ok: false, error: `备份目录不可写：${dw.error}` };
      }
      cfg.dir = dv.root;
    }
    saveBackupConfig(cfg);
    void mlog('backup:config-saved', { by: gate.ctx.user_id, enabled: cfg.enabled, hour: cfg.hour, minute: cfg.minute, keepCount: cfg.keepCount, dir: cfg.dir || '(default)' });
    return { ok: true, cfg };
  });
  handleIpc(IPC.backupChooseDir, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.backupChooseDir);
    if (!gate.ok) return { ok: false, dir: '', error: gate.error };
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const res = await dialog.showOpenDialog(win, { title: '选择备份目录', properties: ['openDirectory', 'createDirectory'] });
    if (res.canceled || res.filePaths.length === 0) return { ok: false, dir: '' };
    const raw = res.filePaths[0];
    // 批次41-F：原生目录选择结果也必须校验后落配置，与数据根同规格
    const dv = validateDataRootPath(raw);
    if (!dv.ok) {
      void mlog('backup:dir-invalid', { by: gate.ctx.user_id, dir: raw, error: dv.error });
      return { ok: false, dir: '', error: `备份目录非法：${dv.error}` };
    }
    const dw = ensureDirWritable(dv.root);
    if (!dw.ok) {
      void mlog('backup:dir-unwritable', { by: gate.ctx.user_id, dir: dv.root, error: dw.error });
      return { ok: false, dir: '', error: `备份目录不可写：${dw.error}` };
    }
    const cfg = loadBackupConfig();
    cfg.dir = dv.root;
    saveBackupConfig(cfg);
    void mlog('backup:dir-changed', { by: gate.ctx.user_id, dir: dv.root });
    return { ok: true, dir: dv.root };
  });
  handleIpc(IPC.backupRunNow, (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.backupRunNow);
    if (!gate.ok) return { ok: false, error: gate.error };
    void mlog('backup:manual-requested', { by: gate.ctx.user_id });
    return runBackupOnce('manual');
  });
  handleIpc(IPC.backupList, (_e, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.backupList);
    return listBackups();
  });
}

/**
 * 数据存放位置（全局参数页）：展示当前根目录，更改/恢复默认时写指针并重启。
 * 旧数据由下次启动的 applyDataRootMigration 复制到新根（不覆盖、不删除源）。
 */
function registerDataRootIpc(): void {
  handleIpc(IPC.dataRootGet, (_e, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.dataRootGet);
    return {
    root: USER_DATA,
    defaultRoot: DEFAULT_DATA_ROOT,
    isDefault: !!DEFAULT_DATA_ROOT && samePath(USER_DATA, DEFAULT_DATA_ROOT),
    pointer: DATA_ROOT_POINTER,
    activeDbPath: DB_PATH,
    // 批次37-A：L0 原数据库独立位置（页面「记忆存储在哪」卡片据此显示两个库）
    activeL0Path: L0_DB_PATH,
    l0ReadOnly: l0Store.readOnly,
    // 批次41-A：审计账本独立成追加文件，位置与体量如实回显（页面据此说明「审计不再混在主库里」）
    activeAuditPath: AUDIT_PATH,
    audit: storage.auditStats,
    actionsLogPath: classifiedPath(USER_DATA, 'actions.log'),
    };
  });
  handleIpc(IPC.dataRootOpen, async (_e, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.dataRootOpen);
    const err = await shell.openPath(USER_DATA);
    if (err) return { ok: false, error: err };
    return { ok: true, path: USER_DATA };
  });
  handleIpc(IPC.dataRootChange, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.dataRootChange);
    if (!gate.ok) return { ok: false, error: gate.error };
    return scheduleDataRootChange('change', gate.ctx.user_id);
  });
  handleIpc(IPC.dataRootRestoreDefault, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.dataRootRestoreDefault);
    if (!gate.ok) return { ok: false, error: gate.error };
    return scheduleDataRootChange('restore', gate.ctx.user_id);
  });
}

// ── 个人记忆 IPC（独立存储 personal-memory.db.json；第二轮接真实 PgSyncHub）──────────
// 单一数据面：op = list/quick_add/confirm/reject/revoke/delete/push_team/retry_sync；
// owner 由会话解析，渲染层不得自报；个人确认不会自动提权为团队可见，上行必须显式授权。
// 每个写动作经内核 personal.ts 落 personal_memory 审计并回执 request_id；失败如实返回 code/error。
function registerPersonalIpc(opts: {
  kernelUserId: string;
  bindings: PersonalOwnerBinding[];
  sync: PersonalSyncPort | undefined;
}): void {
  handleIpc(IPC.personalInvoke, async (_e, op: unknown, payload?: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.personalInvoke);
    if (!gate.ok) return { ok: false, code: gate.code, error: gate.error };
    const store = personalStoreRef;
    if (!store) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '个人记忆存储尚未就绪（数据根未初始化）' };
    const api = createPersonalApi({
      store,
      owner: gate.ctx.user_id,
      kernelUserId: opts.kernelUserId,
      ownerBindings: opts.bindings,
      form: 'desktop',
      team_id: gate.ctx.team_id,
      enterprise_id: gate.ctx.enterprise_id,
      sync: opts.sync,
      appendAudit: (a) => storage.appendAudit(a),
    });
    const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const id = typeof p.id === 'string' ? p.id : '';
    try {
      switch (op) {
        case 'list': return { ok: true, data: await api.list() };
        case 'quick_add': return { ok: true, data: await api.quickAdd(String(p.content ?? '')) };
        case 'edit': return { ok: true, data: await api.edit(id, String(p.content ?? '')) };
        case 'import_from_agent': return {
          ok: true,
          data: await api.importFromAgent({
            content: String(p.content ?? ''),
            sourceAgent: String(p.source_agent ?? ''),
            sourceRefId: String(p.source_ref_id ?? ''),
            originTs: typeof p.origin_ts === 'number' ? p.origin_ts : undefined,
          }),
        };
        case 'reject_from_agent': return {
          ok: true,
          data: await api.rejectFromAgent({
            content: String(p.content ?? ''),
            sourceAgent: String(p.source_agent ?? ''),
            sourceRefId: String(p.source_ref_id ?? ''),
            originTs: typeof p.origin_ts === 'number' ? p.origin_ts : undefined,
          }),
        };
        case 'confirm': return { ok: true, data: await api.confirm(id) };
        case 'reject': return { ok: true, data: await api.reject(id) };
        case 'revoke': return { ok: true, data: await api.revoke(id) };
        case 'delete': return { ok: true, data: await api.remove(id, p.confirm === true) };
        case 'push_team': return {
          ok: true,
          data: await api.pushToTeam(id, {
            explicit: p.explicit === true,
            team_id: typeof p.team_id === 'string' ? p.team_id : undefined,
          }),
        };
        case 'retry_sync': return { ok: true, data: await api.retrySync(id) };
        default: return { ok: false, code: 'E_NOT_IMPLEMENTED', error: `未知个人记忆动作：${String(op)}` };
      }
    } catch (e) {
      return { ok: false, code: (e as { code?: string })?.code ?? 'E_PERSONAL', error: String((e as Error)?.message ?? e) };
    }
  });
}

// ── §6c MCP 客户端接入 IPC（批次15）────────────────────────────────────────
// 状态扫描需登录会话（批次27 P3-4）；含令牌片段与一键写配置会暴露/改写本机凭据 → 仅管理员。
// 令牌只在返回值出现一次，日志只记客户端/路径/备份与结果，绝不记令牌。
function registerMcpClientsIpc(token: string): void {
  registerMcpClientsIpcImpl(token, {
    handleIpc, requireAdmin, requireSession, actionLog,
    queryAudit: (filter) => storage.queryAudit(filter),
    getAppDataDir: () => APP_DATA_DIR,
    getDataRootPointer: () => DATA_ROOT_POINTER,
  });
}

// ── §6d LLM 精炼网关 IPC（批次31 建，批次32 多引擎化）───────────────────────
// 读配置需登录会话；写配置/真拨测仅管理员；逐层精炼代理需登录会话（内核写路径经此走主进程 HTTP）。
// 各引擎 API Key 只经参数写入 0600 文件（llm-keys.json），绝不回显、绝不进日志/审计；
// 拨测/精炼错误文本已由网关 safeErrorText 清洗（状态码 + 截断响应体，不含密钥）。

let llmGateway: LlmGatewayProvider | null = null;

/**
 * 批次48 A16：反代理记账（云端单价/日配额）由参数页写入参数快照，主进程内核路由读取同一份真源。
 * 启动时与每次 params 快照写入后刷新；读不到 → 未设置（云端引擎不进入路由，不编造）。
 */
async function refreshProxyAccounting(): Promise<void> {
  try {
    applyProxyAccounting(proxyAccountingFromSnapshot(await storage.listMemories({})));
  } catch {
    applyProxyAccounting(UNSET_PROXY_ACCOUNTING);
  }
}

const LLM_REFINE_LAYERS = ['L2', 'L3', 'L4', 'L5', 'L6'] as const;
const LLM_REFINE_CATEGORIES = ['fact', 'decision', 'pitfall', 'insight', 'preference', 'context'] as const;

/** 网关视图：引擎列表（含 keySet，不含密钥本体）+ 预设 + 当前是否可用 */
function llmGatewayView() {
  return llmEngineViews(loadLlmConfig(USER_DATA), loadLlmKeys(USER_DATA));
}

/**
 * 批次48 A31：余额查询服务（独立 billing 凭据槽 + 每引擎 10 分钟 TTL）。
 * 余额查询只打厂商余额端点：不计入 cost_cap、不写 llm_proxy 审计（用户拍板口径）。
 */
let llmBillingSvc: LlmBillingService | null = null;

/** 余额视图：逐引擎 refreshAll（force=页面手动刷新，绕过 TTL）；凭据明文不出主进程 */
async function llmBillingView(force: boolean) {
  if (!llmBillingSvc) return { ok: false, error: '余额查询服务未初始化' };
  const cfg = loadLlmConfig(USER_DATA);
  const manualOf = (id: string) => cfg.engines.find((e) => e.id === id)?.billing ?? UNSET_MANUAL_BILLING;
  const engines = await llmBillingSvc.refreshAll(cfg, loadLlmKeys(USER_DATA), manualOf, force);
  return { ok: true, ttlMs: BILLING_TTL_MS, asOf: Date.now(), engines };
}

function registerLlmIpc(): void {
  llmBillingSvc = new LlmBillingService({ dataDir: USER_DATA });
  handleIpc(IPC.llmConfigGet, (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.llmConfigGet);
    if (!gate.ok) throw new Error(gate.error);
    return { ok: true, ...llmGatewayView() };
  });
  handleIpc(IPC.llmConfigSet, (_e, patch: LlmConfigPatch | undefined, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.llmConfigSet);
    if (!gate.ok) return { ok: false, error: gate.error };
    const prevCfg = loadLlmConfig(USER_DATA);
    let merged: ReturnType<typeof mergeLlmConfig>;
    try {
      merged = mergeLlmConfig(prevCfg, patch ?? {});
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
    const { cfg, keyOp } = merged;
    // P1-11：端点主机变了但旧密钥仍留着 = 把旧 Key 自动发给新主机。要求先清/换密钥。
    const keys = loadLlmKeys(USER_DATA);
    for (const e of cfg.engines) {
      const prev = prevCfg.engines.find((p) => p.id === e.id);
      if (!prev || !keys[e.id] || prev.baseURL === e.baseURL) continue;
      let sameHost = false;
      try { sameHost = new URL(prev.baseURL).host === new URL(e.baseURL).host; } catch { sameHost = false; }
      if (!sameHost && keyOp?.id !== e.id) {
        return { ok: false, error: `引擎 ${e.name} 的端点主机已变更，请重新填写或清除 API Key 后再保存` };
      }
    }
    saveLlmConfig(USER_DATA, cfg);
    if (keyOp) saveLlmKey(USER_DATA, keyOp.id, keyOp.value); // 空值 = 清除；密钥本体不进日志
    llmGateway = loadLlmGateway(USER_DATA);
    const savedDetail = {
      by: gate.ctx.user_id,
      keyOp: keyOp ? { id: keyOp.id, cleared: !keyOp.value } : null,
      engines: cfg.engines.map((e) => ({ id: e.id, enabled: e.enabled, model: e.model })),
      usable: !!llmGateway,
    };
    void mlog('llm:config-saved', savedDetail);
    // 批次34：同一条也落 actions.log —— AGENTS §4 写明排查第一入口是 actions.log，此前这两个 LLM 事件只进 main.log
    actionLog('llm', 'config-saved', savedDetail);
    return { ok: true, ...llmGatewayView() };
  });
  handleIpc(IPC.llmTest, async (_e, target: unknown, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.llmTest);
    if (!gate.ok) return { ok: false, error: gate.error };
    const id = typeof target === 'string' ? target : '';
    const r = await testEngine(loadLlmConfig(USER_DATA), loadLlmKeys(USER_DATA), id);
    // 拨测结果写回配置 → 精炼按「最近实测最快」排队（失败不记延时，避免把坏引擎顶到前面）
    saveLlmConfig(USER_DATA, applyProbeResult(loadLlmConfig(USER_DATA), id, r));
    llmGateway = loadLlmGateway(USER_DATA);
    // r.error 来自网关 safeErrorText（状态码 + 截断响应体，不含密钥）
    const probeDetail = {
      by: gate.ctx.user_id, engine: id || '(空)', ok: r.ok, model: r.model, latencyMs: r.latencyMs,
      enabled: r.enabled, // 批次34：拨测不再要求启用，回显当时是否已勾选，便于区分「连通但未启用」
      ...(r.error ? { error: r.error } : {}),
    };
    void mlog('llm:test-engine', probeDetail);
    actionLog('llm', 'test-engine', probeDetail);
    return { ...r };
  });
  handleIpc(IPC.llmRefine, async (_e, payload: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.llmRefine);
    if (!gate.ok) throw new Error(gate.error);
    if (!llmGateway) throw new Error('LLM 网关未启用：请管理员在参数页配置并启用至少一个引擎（测试连通通过）');
    const p = (payload ?? {}) as {
      mode?: unknown; layer?: unknown; input?: unknown; category?: unknown; prompt?: unknown;
      request_id?: unknown; usage?: unknown; temperature?: unknown; timeoutSec?: unknown; max_tokens?: unknown;
    };
    const request_id = typeof p.request_id === 'string' && p.request_id ? p.request_id : 'llm-refine';
    if (p.mode === 'layer') {
      if (!(LLM_REFINE_LAYERS as readonly unknown[]).includes(p.layer)
        || typeof p.input !== 'string' || !p.input
        || !(LLM_REFINE_CATEGORIES as readonly unknown[]).includes(p.category)) {
        throw new Error('llm:refine 参数非法');
      }
      const options = normalizeLlmCallOptions(p.temperature, p.timeoutSec, p.max_tokens);
      const text = await llmGateway.refineLayer(
        '', p.layer as Parameters<typeof llmGateway.refineLayer>[1], p.input,
        p.category as Parameters<typeof llmGateway.refineLayer>[3],
        { request_id, usage: 'write', ...options },
      );
      // 批次48 A24：把本层调用的真实 usage 一并回传，渲染层内核按 tokens × 单价记账
      const usage = llmGateway.takeUsage();
      return { ok: true, text, tokens: usage ? usage.tokens : null };
    }
    if (p.mode === 'raw') {
      if (typeof p.prompt !== 'string' || !p.prompt) throw new Error('llm:refine 参数非法');
      const usage = p.usage === 'judge' ? 'judge' : typeof p.usage === 'string' ? p.usage : 'call';
      const options = normalizeLlmCallOptions(usage === 'judge' ? 0 : p.temperature, p.timeoutSec);
      const r = await llmGateway.call('', p.prompt, { request_id, usage, ...options });
      return { ok: true, ...r };
    }
    throw new Error('llm:refine 参数非法');
  });
  // 批次48 A31-b：余额视图（需登录会话；force = 页面手动刷新）。不写 llm_proxy 审计、不计 cost_cap。
  handleIpc(IPC.llmBilling, async (_e, req: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.llmBilling);
    if (!gate.ok) return { ok: false, error: gate.error };
    const force = !!((req ?? {}) as { force?: unknown }).force;
    return await llmBillingView(force);
  });
  // 批次48 A31-b：独立 billing 凭据写入/清除（仅管理员）。凭据只落 0600 文件，日志只记「写/清」不记明文。
  handleIpc(IPC.llmBillingKey, async (_e, payload: unknown, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.llmBillingKey);
    if (!gate.ok) return { ok: false, error: gate.error };
    const p = (payload ?? {}) as { id?: unknown; value?: unknown };
    const id = typeof p.id === 'string' ? p.id.trim() : '';
    if (!id) return { ok: false, error: '缺少引擎 id' };
    const value = typeof p.value === 'string' ? p.value.trim() : '';
    llmBillingSvc?.saveCredential(id, value);
    actionLog('llm', 'billing-key', { by: gate.ctx.user_id, engine: id, cleared: !value });
    // 凭据变了就立即重查（绕过 TTL），页面能马上看到新的 provenance
    return await llmBillingView(true);
  });
}

// ── §6b L0 密钥环 IPC（9-D，§4.4）──────────────────────────────────────────
// 管理端（初始化/轮换/授权/撤销/写密钥/迁移）只认管理员；申请/查阅端只认登录会话。
// user_id 一律取自 home server 会话（不信任渲染层自报），密码只经参数传递、绝不落日志。

function l0Fail(e: unknown): { ok: false; code: string; error: string } {
  const code = e instanceof MemAgentError ? e.code : 'E_AUTH_L0';
  return { ok: false, code, error: String((e as Error)?.message ?? e) };
}

/** 任意登录会话闸门（L0 申请/解锁/心跳/结束；不要求管理员） */
function requireSession(sessionId: unknown, channel: string, level: 'warn' | 'info' = 'warn'): AdminGate {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  const ctx = sid ? homeServerRef?.getSessionContext(sid) ?? null : null;
  if (!ctx) {
    // 未登录是预期状态，不是故障：轮询类只读接口用 info 记账，不再每 10s 往「问题」面板灌一条警告。
    actionLog('ipc', channel, { denied: 'no_session' }, { level });
    return { ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作（会话已过期或未登录）' };
  }
  return { ok: true, ctx };
}

/**
 * T1 数据使用门禁：admin / member 均放行（超集模型），admin 调用强制留痕。
 * 判定逻辑在 dataUseGate.ts 纯函数里（可单测），此处只注入会话真源与审计落点。
 * 审计走独立的 ipc:data-use 动作名，不污染既有 handleIpc 耗时日志。
 */
function requireDataUse(sessionId: unknown, channel: string): AdminGate {
  const r = checkDataUse(sessionId, channel, {
    getSessionContext: (sid) => homeServerRef?.getSessionContext(sid) ?? null,
    auditAdminUse: (ch, user) => {
      actionLog('ipc', 'data-use', { channel: ch, user, actor_role: 'admin', via: 'admin_override' });
    },
  });
  if (!r.ok) {
    actionLog('ipc', channel, { denied: 'no_session' }, { level: 'warn' });
    return { ok: false, code: r.code, error: r.error };
  }
  return { ok: true, ctx: r.ctx };
}

/**
 * 批量改写账本前的自动备份（§4.4.6 口径，批次24 起 L0 迁移与遗留账本清理共用）：
 * 备份失败 → 调用方拒绝改写，绝不无备份动用户数据。
 */
async function backupBeforeKernelChange(dirPrefix: string, logAction: string): Promise<string> {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const cfg = loadBackupConfig();
  // 批次58：这里是「一次性回滚快照」而不是滚动备份——四类源**故意放进同一个子目录**，
  // 好在出事时整套回到同一时刻；目录位置取记忆库组（原数据库组可能被指到另一块盘，回滚快照分两处反而难用）。
  const base = backupTargetDir('ledger', cfg, classifiedDir(USER_DATA, 'backups'));
  const dir = join(base, `${dirPrefix}-${ts}`);
  await mkdir(dir, { recursive: true });
  // 高风险变更前必须把已确认 journal 压进主快照；失败则拒绝后续破坏性操作。
  storage.flushJournal();
  // 四类当前源 + journal + 全部审计归档放入同一回滚目录，恢复时不需要另找增量/历史账。
  const copied: string[] = [];
  for (const src of Object.values(backupPaths())) {
    if (!existsSync(src)) continue;
    await copyFile(src, join(dir, basename(src)));
    copied.push(basename(src));
  }
  for (const a of auditArchiveBackupSources()) {
    const target = join(dir, a.name);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(a.src, target);
    copied.push(a.name);
  }
  actionLog('kernel', logAction, { dir, copied });
  return dir;
}

/**
 * 把内存里那张待导出的恢复卡写盘（批次37-G 换发后 / 批次37-B 向导强制导出共用同一段真实现）。
 * 原生「另存为」，默认落系统下载目录并逐字提示别和数据根放一起。
 * 卡面含恢复码：日志只记文件名/字节数/指纹，绝不记正文；选在数据根内也允许（不替用户保管决定），
 * 但回执如实标注 inside_data_root 供页面警告。
 */
async function exportPendingRecoveryCard(user: string): Promise<
  { ok: true; file_name: string; inside_data_root: boolean; fingerprint: string }
  | { ok: false; canceled?: true; error: string }
> {
  const card = pendingRecoveryCard;
  if (!card) {
    return { ok: false, error: '本次没有待导出的恢复卡：恢复码只在生成那一次可见，请重新换发一张' };
  }
  const res = await dialog.showSaveDialog({
    title: '导出 L0 恢复卡',
    defaultPath: join(app.getPath('downloads'), `L0恢复卡-${card.fingerprint}.txt`),
    filters: [{ name: '文本', extensions: ['txt'] }],
    message: '请存到与这台电脑分开的地方（U 盘/打印/密码管理器）——和数据根放在一起的备份，会在同一次事故里一起没了',
  });
  if (res.canceled || !res.filePath) {
    actionLog('kernel', 'l0:recovery-export-canceled', { user });
    return { ok: false, canceled: true, error: '未导出恢复卡：恢复码仍在内存里，可再次点击导出' };
  }
  try {
    await writeFile(res.filePath, card.text, { encoding: 'utf8', mode: 0o600 });
    const inside = samePath(dirname(res.filePath), USER_DATA)
      || normalize(res.filePath).startsWith(normalize(USER_DATA) + sep);
    recoveryCardExported = true;
    actionLog('kernel', 'l0:recovery-exported', {
      file: basename(res.filePath), bytes: Buffer.byteLength(card.text), fingerprint: card.fingerprint,
      inside_data_root: inside, user,
    });
    return { ok: true, file_name: basename(res.filePath), inside_data_root: inside, fingerprint: card.fingerprint };
  } catch (e) {
    const err = String((e as Error)?.message ?? e);
    actionLog('kernel', 'l0:recovery-export-fail', { error: err }, { level: 'error' });
    return { ok: false, error: `恢复卡写入失败：${err}` };
  }
}

/**
 * 发一张恢复卡：主进程拼卡面正文（l0Recovery.ts 引了 node:crypto，渲染层打包不了），
 * 并把码明文**只**放进本次返回值——之后任何接口都只回状态，绝不回显。
 * 批次37-B 首启向导与批次37-G 安全页发码共用：新码覆盖旧码，上一次导出随之作废。
 */
function issueRecoveryCard(i: { recovery_code: string; fingerprint: string; created_at: number }): {
  recovery_code: string; recovery_code_grouped: string; fingerprint: string; created_at: number;
} {
  pendingRecoveryCard = {
    fingerprint: i.fingerprint,
    text: buildRecoveryCard({
      code: i.recovery_code, fingerprint: i.fingerprint, l0_path: L0_DB_PATH,
      created_at: i.created_at, has_admin_password: true,
    }),
  };
  // 新码 = 新卡：上一次导出作废，向导/卡面都要求重新导一次（旧码已经进不了这个进程了）
  recoveryCardExported = false;
  return {
    recovery_code: i.recovery_code,
    recovery_code_grouped: formatRecoveryCode(i.recovery_code),
    fingerprint: i.fingerprint,
    created_at: i.created_at,
  };
}

/**
 * @param pendingStoreKind 批次149（RISK-09）：队列真实形态。降级为内存实现时，只读摘要必须
 * 如实说「临时队列，重启会丢」——不能让界面继续宣称「加密落盘持久化 · 重启不丢失」。
 * 实现已移到 ipc/l0Ipc.ts（批次161 QUAL-07 第三批），此处保留薄包装与调用签名。
 */
function registerL0Ipc(
  vault: L0Vault,
  collectorVector: JsVectorBackend,
  pendingStore: PendingStore,
  pendingStoreKind: () => 'file' | 'memory' = () => 'file',
  getDrainDaemonPending?: () => ((why: string) => Promise<void>) | undefined,
): void {
  registerL0IpcImpl({
    handleIpc, requireAdmin, requireSession, l0Fail, actionLog,
    backupBeforeKernelChange, issueRecoveryCard, exportPendingRecoveryCard,
    reconcileRefineQueueDir, gateRuntime,
    vault, collectorVector, pendingStore, pendingStoreKind,
    storage, l0Store, l0BackupStore, tenantTriple, getHomeServerRef: () => homeServerRef,
    L0_DB_PATH, L0_BLOBS_MAX_IDS,
    getLlmGateway: () => llmGateway,
    getPendingRecoveryCard: () => pendingRecoveryCard,
    getDrainDaemonPending,
  });
}

/**
 * 遗留账本清理（批次24）：§2.2 规则落地前 stub 精炼器给历史行编满 L2–L6，
 * 且可召回正文取的是 stub L2。这里提供只读预览 + 管理员执行两条通道，
 * 把这类行降级回真实的 L1；执行前自动备份，备份失败一律拒绝改写。
 */
/**
 * 遗留账本清理（批次24）：§2.2 规则落地前 stub 精炼器给历史行编满 L2–L6，
 * 且可召回正文取的是 stub L2。这里提供只读预览 + 管理员执行两条通道，
 * 把这类行降级回真实的 L1；执行前自动备份，备份失败一律拒绝改写。
 */
/** 批次28-C：启动自动清理（不再等管理员点卡）。命中才备份+改写；失败只记日志不影响启动。 */
async function autoDemoteLegacyLayers(): Promise<void> {
  try {
    const scan = await scanStubLayers(storage);
    if (scan.hits === 0) return;
    const backupDir = await backupBeforeKernelChange('legacy-auto-demote', 'legacy:auto-demote-backup');
    const now = Date.now();
    const report = await demoteStubLayers({
      storage, admin_user_id: 'system:startup', request_id: `req_legacy_auto_${now}`, now,
    });
    actionLog('kernel', 'legacy:auto-demote', {
      scanned: report.scanned, hits: report.hits, demoted: report.demoted,
      mislabeled: report.mislabeled, missing_l1: report.missing_l1, dir: backupDir,
    });
  } catch (e) {
    actionLog('kernel', 'legacy:auto-demote-fail', { error: String((e as Error)?.message ?? e) }, { level: 'error' });
  }
}

function registerLegacyIpc(): void {
  handleIpc(IPC.legacyScan, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.legacyScan);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      return { ok: true, scan: await scanStubLayers(storage) };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.legacyDemote, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.legacyDemote);
    if (!gate.ok) return { ok: false, error: gate.error };
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('legacy-demote', 'legacy:demote-backup');
    } catch (e) {
      actionLog('kernel', 'legacy:demote-backup-fail', { error: String((e as Error)?.message ?? e) }, { level: 'error' });
      return { ok: false, error: `清理前备份失败：${String((e as Error)?.message ?? e)}` };
    }
    try {
      const now = Date.now();
      const report = await demoteStubLayers({
        storage, admin_user_id: gate.ctx.user_id, request_id: `req_legacy_${now}`, now,
      });
      actionLog('kernel', 'legacy:demote', {
        scanned: report.scanned, hits: report.hits, demoted: report.demoted,
        missing_l1: report.missing_l1, dir: backupDir,
      });
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });
}

// ── §6f L2–L6 后台补炼队列（批次39）──────────────────────────────────────────
// 用户拍板（2026-11-02）：写入只落 L0（密文）+ 脱敏 L1，L2–L6 交给后台异步队列补炼；
// 存量 1585 行全量补炼；单条最多试 3 个引擎；每日额度默认 500 行；llm_partial 不自动重试（要点「重试失败行」才回队）。
// 〔批次41-I 后续 · 已正规化〕每日额度不再是编译期常量：由参数页「限额/不限额」按钮运行时决定
//   （队列状态 cap_enabled / cap_rows，仅管理员可改）。「不限额」= 今日不按行数截断，主动权交给用户；
//   常量 REFINE_MAX_ROWS_PER_DAY=500 只剩「默认值 + cap_rows 非法时回落值」。吞吐仍受模型速度限制（~15s tick × 单行多层真调）。
// 队列状态落 ledger 目录 refine-queue.json（0600，只有 mem_id + 状态 + 原因码，正文一个字不落）。
// 关键取舍：引擎没就绪时**不起活也不把行判死**——没有真实调用就没有失败，也不消耗当日额度。

/** 每 15 秒最多补炼一行：本机 7B 模型单次约 28s，靠 refineInFlight 防重入，不靠间隔排队 */
const REFINE_TICK_MS = 15_000;
let refineQueueDir = '';
let refineInFlight = false;
let refineTimer: ReturnType<typeof setInterval> | null = null;
let kernelShutdownPromise: Promise<void> | null = null;
/** bootstrap 注册的统一退出执行器；before-quit 不能只等一个可能尚未创建的 promise。 */
let requestKernelShutdown: (() => Promise<void>) | null = null;

/* ---------- 批次91：质量门·模型判定运行时（2026-12-12 用户拍板） ---------- */

/**
 * 质量门模型判定配置：<应用数据目录>/quality-gate.json（Windows = %APPDATA%/MultiAgent Memory/）。
 * 文件缺失 / 坏 JSON → 用默认档（block + 0.7），**不是**关掉模型层——用户明确要模型介入；
 * mtime 缓存避免每条写入都读盘。
 */
let gateCfgCache: { mtimeMs: number; cfg: QualityGateConfig } | null = null;
function readQualityGateConfig(): QualityGateConfig {
  try {
    const file = classifiedPath(USER_DATA, QUALITY_GATE_CONFIG_FILE);
    const st = statSync(file);
    if (gateCfgCache && gateCfgCache.mtimeMs === st.mtimeMs) return gateCfgCache.cfg;
    const cfg = normalizeQualityGateConfig(JSON.parse(readFileSync(file, 'utf8')));
    gateCfgCache = { mtimeMs: st.mtimeMs, cfg };
    return cfg;
  } catch {
    return DEFAULT_QUALITY_GATE_CONFIG;
  }
}

/**
 * 判定器装配：借 llmGateway 的引擎与路由台账第一个模型（配置里指定 model 时以配置为准）。
 * 网关不可用 / 不在台账里 → 返回空判定器，内核如实标 unavailable 并按 fail-open 放行（写审计）。
 */
function gateRuntime(): {
  gateJudge: ModelJudgeOptions;
  gateConfig: Partial<ModelGateConfig>;
} {
  const cfg = readQualityGateConfig();
  const models = llmGateway ? llmGateway.listModels() : [];
  return {
    gateJudge: {
      llm: cfg.model_gate === 'off' ? undefined : (llmGateway as unknown as ModelJudgeOptions['llm']),
      model: cfg.model ?? models[0]?.model,
      maxChars: cfg.max_chars,
      timeoutMs: cfg.timeout_ms,
    },
    gateConfig: {
      mode: cfg.model_gate,
      minConfidence: cfg.min_confidence,
      maxChars: cfg.max_chars,
      timeoutMs: cfg.timeout_ms,
      sensitiveScan: cfg.sensitive_scan,
    },
  };
}

const refineQueuePath = (): string => join(refineQueueDir, REFINE_QUEUE_FILE);

async function runRefineTick(vector: JsVectorBackend): Promise<void> {
  if (kernelShutdownPromise) return;
  if (refineInFlight || !refineQueueDir) return;
  refineInFlight = true;
  try {
    const state = loadRefineQueue(refineQueueDir);
    const id = nextPending(state); // 已含「未启用 / 当日额度用尽」两道闸门
    if (!id) return;
    if (!llmGateway || !llmGateway.usable()) return;
    const now = Date.now();
    const r = await refineRowLayers(id, {
      storage, vector, llm: llmGateway, llmModel: 'llm-gateway',
      request_id: `req_refine_${now}`, now, actor: 'refine_queue',
      // OPT-2：当日剩余重试额度（settleRowOutcome 会把本行实际重试次数记回队列）
      retryLeft: refineRetryLeft(state, now),
    });
    const settledStale = settleRowOutcome(state, id, r, now);
    // LLM 调用期间管理员可能改开关/配额或重试其它行：重新读最新状态，只合并本行结果。
    let latest: ReturnType<typeof loadRefineQueue> | null = null;
    try { latest = loadRefineQueue(refineQueueDir); } catch (e) {
      actionLog('kernel', 'refine:queue-reload-error', { mem_id: id, error: String((e as Error)?.message ?? e) }, { level: 'error' });
    }
    const settled = mergeRefineOutcomeAfterAwait(state, latest, id, settledStale);
    saveRefineQueue(refineQueueDir, settled);
    // 只记计数与层名：新正文、L1、原文一律不进动作日志
    actionLog('kernel', 'refine:row', {
      mem_id: id, ok: r.ok, refined_by: r.refined_by, to_layer: r.to_layer,
      layers: r.layers.length, targets: r.targets?.length ?? null, llm_calls: r.llm_calls,
      code: r.code ?? null, stop_layer: r.stop_layer ?? null, stop_code: r.stop_code ?? null,
      ms: Date.now() - now,
      day_rows: settled.dayRows, day_limit: settled.cap_enabled ? settled.cap_rows : null,
      cap_enabled: settled.cap_enabled,
    });
  } catch (e) {
    actionLog('kernel', 'refine:tick-error', { error: String((e as Error)?.message ?? e) }, { level: 'error' });
  } finally {
    refineInFlight = false;
  }
}

/** 启动：把「有 L1 但没有任一深层」的存量行全部入队（幂等，已在队列里的不重复计），然后起定时器 */
async function startRefineQueue(vector: JsVectorBackend): Promise<void> {
  try {
    refineQueueDir = LIB_PATHS?.ledgerDir ?? USER_DATA;
    await mkdir(refineQueueDir, { recursive: true });
    const state = loadRefineQueue(refineQueueDir);
    const live = await storage.listMemories({});
    const { state: enq, report } = enqueueRows(state, live);
    // 批次41-C：启动即对账——把账本里已不存在的行（硬删/清空/重判遗留的幽灵）从队列摘掉，
    // 任何删除通道没同步摘除都能在这里自净一遍（覆盖本机已攒下的存量幽灵）。
    const { state: next, pruned } = reconcileRefineQueue(enq, live.map((m) => m.mem_id));
    saveRefineQueue(refineQueueDir, next);
    actionLog('kernel', 'refine:backfill-scan', {
      ...report, pending: Object.values(next.items).filter((i) => i.state === 'pending').length,
      pruned_ghosts: pruned, enabled: next.enabled, file: refineQueuePath(),
    });
    if (!refineTimer) {
      refineTimer = setInterval(() => { void runRefineTick(vector); }, REFINE_TICK_MS);
      refineTimer.unref?.();
    }
  } catch (e) {
    actionLog('kernel', 'refine:start-error', { error: String((e as Error)?.message ?? e) }, { level: 'error' });
  }
}

/**
 * 批次41-C：按「当前未删行」对账并摘掉补炼队列里的幽灵条目（覆盖所有硬删通道：
 * 清空重采 / 规则重判 / 手动删除 / 按 L0 重建的 purge，批次41-P 补最后一条）。
 * 只在全量摘除发生时落盘 + 记一条动作日志（pruned>0）。
 * 删行的通道执行完调用一次即可，队列文件在写锁进程内维护。
 */
async function reconcileRefineQueueDir(why: string): Promise<void> {
  if (!refineQueueDir) return;
  try {
    const live = new Set((await storage.listMemories({})).map((m) => m.mem_id));
    const r = reconcileAndPersistRefineQueue({
      queueDir: refineQueueDir, liveIds: live,
      load: () => loadRefineQueue(refineQueueDir),
      save: (s) => saveRefineQueue(refineQueueDir, s),
    });
    if (r.persisted) actionLog('kernel', 'refine:queue-reconciled', { pruned: r.pruned, why });
  } catch (e) {
    actionLog('kernel', 'refine:queue-reconcile-error', { error: String((e as Error)?.message ?? e), why }, { level: 'warn' });
  }
}

/** 批次41-C：单条硬删后只摘这一个 id（热路径，不做全量对账；id 不在队列则幂等不动）。 */
function removeRefineQueueRow(id: string): void {
  if (!refineQueueDir || !id) return;
  try {
    void removeRefineQueueRowAndPersist({
      queueDir: refineQueueDir, id,
      load: () => loadRefineQueue(refineQueueDir),
      save: (s) => saveRefineQueue(refineQueueDir, s),
    });
  } catch (e) {
    actionLog('kernel', 'refine:queue-remove-error', { error: String((e as Error)?.message ?? e) }, { level: 'warn' });
  }
}

/**
 * 统一退出顺序（2026-12-05）：先停后台调度与入口，再给在途请求一个有界宽限，
 * 最后 flush/close 存储与中枢。close 后 FileStorage 会拒绝晚到写入，避免无锁写。
 */
function shutdownKernelServices(services: {
  storage: { close: () => void };
  home: { close: () => void };
  agentOnboard: { stop: () => Promise<void> | void };
  recallHard?: { stop: () => Promise<void> | void } | null;
  mcp: { stop: () => void };
  mcpHttp: { stop: () => void };
  webhookSrv: { close: (cb?: () => void) => void };
  reconciler: { stop: () => void };
}): Promise<void> {
  if (kernelShutdownPromise) return kernelShutdownPromise;
  kernelShutdownPromise = (async () => {
    if (refineTimer) { clearInterval(refineTimer); refineTimer = null; }
    services.reconciler.stop();
    stopWebchatAuto();
    services.home.close();
    homeServerRef = null;
    services.mcp.stop();
    services.mcpHttp.stop();
    try { services.webhookSrv.close(); } catch { /* 已关闭 */ }
    await Promise.race([
      Promise.allSettled([
        Promise.resolve(services.agentOnboard.stop()),
        Promise.resolve(services.recallHard?.stop()),
      ]),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
    // 等待正在执行的补炼单行收尾；超时仍继续退出，由存储 close 的批次 flush 保证已有操作落盘。
    const deadline = Date.now() + 2500;
    while (refineInFlight && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    try {
      services.storage.close();
      await mlog('kernel:storage-close', { result: 'flushed', refine_drained: !refineInFlight });
    } catch (e) {
      await mlog('kernel:storage-close-fail', { error: String((e as Error)?.message ?? e) });
      actionLogError('kernel', 'storage:close-commit-fail', e, { note: '退出前未提交批次落盘失败，数据可能未保存' });
    }
    await Promise.allSettled([
      l0VaultRef?.onExit(),
      syncHub?.close(),
    ]);
    syncHub = null;
  })().catch(async (e) => {
    await mlog('kernel:shutdown-error', { error: String((e as Error)?.message ?? e) });
  });
  return kernelShutdownPromise;
}

function registerRefineIpc(): void {
  registerRefineIpcImpl({
    handleIpc, requireSession, requireAdmin, l0Fail, actionLog,
    getRefineQueueDir: () => refineQueueDir,
    getLlmGateway: () => llmGateway,
    listMemories: () => storage.listMemories({}),
  });
}

/**
 * 批次62 UI 开关：A / B / C 三层状态读取与切换。
 * 读状态需要登录会话（返回的是本机真值：宿主 settings 里是否真装了钩子、网关端口是否真在跑、门禁当前值）；
 * 保存需要管理员（会改写宿主配置 / 起停本机端口 / 改变所有 Agent 的首步门禁强度）。
 */
function registerRecallHardIpc(): void {
  registerRecallHardIpcImpl({
    handleIpc, requireSession, l0Fail, actionLog, appShellStateView, updateShellSettings,
    getRecallHard: () => recallHard,
    getWebchatAuto: () => getWebchatAuto(),
  });
}

async function scheduleDataRootChange(mode: 'change' | 'restore', actor?: string): Promise<{  ok: boolean; root?: string; restartRequired?: boolean; canceled?: boolean; error?: string;
}> {
  if (!DATA_ROOT_POINTER || !DEFAULT_DATA_ROOT) return { ok: false, error: '无法确定数据目录指针位置' };
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  let root = DEFAULT_DATA_ROOT;
  if (mode === 'change') {
    const pick = await dialog.showOpenDialog(win, { title: '选择新的数据存放位置', properties: ['openDirectory', 'createDirectory'] });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false, canceled: true };
    const v = validateDataRootPath(pick.filePaths[0]);
    if (!v.ok) return { ok: false, error: v.error };
    root = v.root;
  }
  if (samePath(root, USER_DATA)) return { ok: true, root: USER_DATA, restartRequired: false };
  const writable = ensureDirWritable(root);
  if (!writable.ok) return { ok: false, error: `目录不可写：${writable.error}` };
  const migrateFrom = hasAnyData(USER_DATA) ? USER_DATA : undefined;
  const targetHasData = hasAnyData(root);
  const confirm = await dialog.showMessageBox(win, {
    type: 'warning',
    title: mode === 'restore' ? '恢复默认数据位置' : '更改数据存放位置',
    message: '应用将自动重启',
    detail: [
      `新位置：${root}`,
      migrateFrom ? `现有数据将复制到新位置（不删除原位置）：${USER_DATA}` : '当前没有需要迁移的数据。',
      targetHasData ? '目标目录已有数据：同名文件会先备份为 *.bak-<时间戳>，再用当前数据覆盖。' : '',
      '重启后记忆库、采集游标、main.log、MCP 令牌、备份配置等全部数据都使用新位置。',
    ].filter(Boolean).join('\n\n'),
    buttons: ['确认并重启', '取消'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (confirm.response !== 0) return { ok: false, canceled: true };
  try {
    writeDataRootPointer(DATA_ROOT_POINTER, {
      version: DATA_ROOT_POINTER_VERSION,
      root,
      ...(migrateFrom ? { migrateFrom } : {}),
      ...(targetHasData ? { migrateOverwrite: true } : {}),
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
  void mlog('data-root:change-scheduled', { by: actor, mode, from: USER_DATA, to: root, migrate: !!migrateFrom, overwrite: targetHasData });
  scheduleRelaunch();
  return { ok: true, root, restartRequired: true };
}

// ── §7 静态服务与请求来源判定 ───────────────────────────────────────────────
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

/** 静态页服务：监听 0（系统分配），只服务 dist/ 且限制路径穿越；返回实际端口 */
function startStaticServer(): Promise<number> {
  return new Promise((resolve) => {
    const srv = httpCreateServer((req, res) => {
      // 批次41-G：畸形 % 序列会让 decodeURIComponent 抛 URIError，未捕获会打断整个请求回调
      let urlPath: string;
      try {
        urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
      } catch {
        res.writeHead(400);
        res.end('bad request');
        return;
      }
      if (urlPath === '/') urlPath = '/workspace.html';
      const filePath = normalize(join(DIST, urlPath));
      // 前缀边界必须是「目录分隔符」而非字符串前缀：否则 dist-evil/ 也能通过 startsWith(DIST)
      if (filePath !== DIST && !filePath.startsWith(DIST + sep)) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      readFile(filePath)
        .then((buf) => {
          res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] ?? 'application/octet-stream' });
          res.end(buf);
        })
        .catch(() => {
          res.writeHead(404);
          res.end('not found');
        });
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve(typeof addr === 'object' && addr ? addr.port : 0);
    });
  });
}

/** 只信任本机页面：精确静态端口（bootstrap 填充）或 dist 下的 file: 页面；外部站点/其它本机端口一律不信任 */
function isTrustedUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === 'file:') {
      if (!trustedFileRoot) return false;
      // 批次27 P3-6：Windows 下 file:///D:/... 的 u.pathname 是 /D:/...，旧实现直接 normalize
      // 得到 \d:\...，永远匹配不上 d:\... 根目录——该分支在 Windows 上从未生效过。
      // fileURLToPath 按平台正确转换；根目录拼 sep 保证目录边界（dist-evil 同样拒绝）。
      let filePath: string;
      try {
        filePath = normalize(fileURLToPath(u)).toLowerCase();
      } catch {
        return false; // file: URL 无法转为本机路径（畸形）→ 不信任
      }
      return filePath.startsWith(normalize(trustedFileRoot + sep).toLowerCase());
    }
    if (u.protocol !== 'http:') return false;
    return trustedIpcOrigins.has(`${u.protocol}//${u.host}`);
  } catch {
    return false;
  }
}

/** 只信任本机渲染进程：拒绝被导航到外部页面的 frame 直接调用 IPC（纵深防御） */
function isTrustedSender(event: { senderFrame?: { url?: string } | null }): boolean {
  return isTrustedUrl(event.senderFrame?.url ?? '');
}

/**
 * 外部链接统一出口：协议/凭据先过滤；非白名单 https 域名必须经用户确认。
 * 只把 host 放进确认框，不展示完整 URL（避免把查询串里的敏感信息二次暴露）。
 */
async function openExternalGuarded(raw: string, parent: BrowserWindow | null): Promise<void> {
  const decision = classifyExternalLink(raw);
  if (!decision.ok) {
    void mlog('app:external-blocked', { reason: decision.reason });
    return;
  }
  if (decision.trusted) {
    await shell.openExternal(decision.url);
    return;
  }
  const opts = {
    type: 'question' as const,
    title: '打开外部链接？',
    message: `即将用系统浏览器打开：${decision.host}`,
    detail: '请核对域名，谨防钓鱼。只有你点「打开」后才会离开本应用。',
    buttons: ['取消', '打开'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const { response } = parent && !parent.isDestroyed()
    ? await dialog.showMessageBox(parent, opts)
    : await dialog.showMessageBox(opts);
  if (response === 1) {
    void mlog('app:external-open', { host: decision.host });
    await shell.openExternal(decision.url);
  }
}

/**
 * 带来源校验的 IPC 注册（所有存储/宿主动作统一走这里）；同时记录已注册 channel 供启动自检。
 * 批次7：每个 IPC 动作统一留一行耗时日志（成功/失败），失败额外带 error（脱敏见 shared/actionLog）。
 */
// ── §8 IPC 包装器 + 日志/存储 IPC ───────────────────────────────────────────
/** 观测类通道：成功调用不写动作日志，避免「看日志」本身污染被看的日志（轮询会刷屏） */
const QUIET_IPC_CHANNELS = new Set<string>([IPC.logTail, IPC.hybridWarmupStatus]);

/** 统一 IPC 包装：来源校验 + 耗时/异常动作日志（每个通道一行 ipc:action） */
function handleIpc<A extends unknown[], R>(
  channel: string,
  fn: (event: Electron.IpcMainInvokeEvent, ...args: A) => R,
): void {
  registeredIpcChannels.add(channel);
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedSender(event)) {
      actionLog('ipc', channel, { rejected: 'untrusted_sender' }, { level: 'warn' });
      throw new Error(`IPC rejected: untrusted sender (${channel})`);
    }
    const started = Date.now();
    try {
      const result = await fn(event, ...(args as A));
      if (!QUIET_IPC_CHANNELS.has(channel)) actionLog('ipc', channel, { ms: Date.now() - started });
      return result;
    } catch (e) {
      actionLog('ipc', channel, { ms: Date.now() - started, error: String((e as Error)?.message ?? e) }, { level: 'error' });
      throw e;
    }
  });
}

/** 单向 IPC（ipcMain.on）：同样做来源校验并纳入注册清单 */
function handleIpcEvent<A extends unknown[]>(
  channel: string,
  fn: (event: Electron.IpcMainEvent, ...args: A) => void,
): void {
  registeredIpcChannels.add(channel);
  ipcMain.on(channel, (event, ...args) => {
    if (!isTrustedSender(event)) {
      actionLog('ipc', channel, { rejected: 'untrusted_sender' }, { level: 'warn' });
      return;
    }
    // 日志通道自身不再记日志（否则每条 UI 日志都会翻倍）
    if (channel !== IPC.logWrite) actionLog('ipc', channel, { args: args.length });
    fn(event, ...(args as A));
  });
}

/**
 * 渲染层动作日志入口（批次7）：统一校验形状后写入 actions.log。
 * 只接受 { scope, action, detail?, level?, requestId? }，绝不信任渲染层的其他字段。
 */
function registerLogIpc(): void {
  handleIpcEvent(IPC.logWrite, (_e, payload: unknown) => {
    const p = payload as { scope?: unknown; action?: unknown; detail?: unknown; level?: unknown; requestId?: unknown } | null;
    if (!p || typeof p.scope !== 'string' || typeof p.action !== 'string') return;
    const level = p.level === 'warn' || p.level === 'error' ? p.level : 'info';
    actionLog(p.scope.slice(0, 40), p.action.slice(0, 80), p.detail, {
      level,
      requestId: typeof p.requestId === 'string' ? p.requestId.slice(0, 80) : undefined,
    });
  });
  // 程序运行日志窗口（批次19 起由日志记录页使用）：只读尾读，limit 由渲染层传入（1..50 由 tailActionLog 钳制）
  handleIpc(IPC.logTail, (_e, limit?: unknown, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.logTail);
    return tailActionLog(typeof limit === 'number' ? limit : 5);
  });
  // P2.5（2026-12-05）：dense 预热进度（只读）。回浅拷贝，防止渲染层拿到内部对象引用后改到真值。
  handleIpc(IPC.hybridWarmupStatus, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.hybridWarmupStatus);
    return { ...denseWarmupStatus };
  });
}

/**
 * 顶部自绘标题栏（批次48 S10）：窗口按钮覆盖层跟随壳层主题换底色/符号色。
 * 只接受 light|dark 两个值；按钮本身仍由系统绘制与响应，主进程不接管点击。
 */
function registerShellIpc(): void {
  handleIpc(IPC.shellTitleBarTheme, (event, theme: unknown) => {
    const w = BrowserWindow.fromWebContents(event.sender);
    if (!w || w.isDestroyed()) return { ok: false, error: '找不到调用方窗口' };
    const colors = theme === 'dark' ? TITLEBAR_DARK : TITLEBAR_LIGHT;
    w.setTitleBarOverlay({ ...colors, height: TITLEBAR_HEIGHT });
    return { ok: true };
  });
}

/**
 * 批次26-B P1-2：数据面写通道会话闸门（删除/审计写/宿主真扫；读与 putMemory 保持开放）。
 * 拒绝时 throw（而非返回 {ok:false}）：调用方是内核 StorageBackend，约定以 Promise 拒绝表达失败，
 * 页面才能把「需要登录」如实透出，而不是把错误对象当成功吞掉。
 */
function requireDataPlaneSession(sessionId: unknown, channel: string): void {
  const gate = requireSession(sessionId, channel);
  if (!gate.ok) throw new Error(gate.error);
}

/** 读/管理通道需要有效会话并返回租户上下文；与写通道同一真源，不接受渲染层自报身份。 */
function requireSessionContext(sessionId: unknown, channel: string): TenantContext {
  const gate = requireSession(sessionId, channel);
  if (!gate.ok) throw new Error(gate.error);
  return gate.ctx;
}

function requireAdminContext(sessionId: unknown, channel: string): TenantContext {
  const gate = requireAdmin(sessionId, channel);
  if (!gate.ok) throw new Error(gate.error);
  return gate.ctx;
}

/** 审计写形状校验（P1-2）：内核合法自报的 request_id（ulid/req_* 关联键，P0-2 依赖）放行，
 *  伪造的超长/非法字符 id、缺 action/ts 的记录整条拒绝 —— 不做语义猜测，只挡注入面。
 *  批次28-A：实现抽到 shared/auditShape.ts，与 home server HTTP 数据面同口径。 */
const validateAuditRecord = sharedValidateAuditRecord;

async function registerStorageIpc(): Promise<void> {
  await registerStorageIpcImpl({
    handleIpc, requireAdmin, requireSession, requireDataUse, requireDataPlaneSession, requireSessionContext,
    validateAuditRecord, backupBeforeKernelChange, refreshProxyAccounting, refreshHybridFlags, removeRefineQueueRow,
    storage, tenantTriple, getHomeServerRef: () => homeServerRef, USER_DATA, DB_PATH,
  });
}

// ── §6e 首启向导 IPC（批次37-B；实现已移到 ipc/setupIpc.ts，此处保留薄包装与调用点）──
function registerSetupIpc(vault: L0Vault, staticPort: number): void {
  registerSetupIpcImpl({
    handleIpc, l0Fail, actionLog, issueRecoveryCard, exportPendingRecoveryCard,
    chooseLibraryDirs, persistPointer, readSetupPointer, mainWindowUrl,
    vault, staticPort, LIB_PATHS, USER_DATA,
    getLlmGateway: () => llmGateway,
    setLlmGateway: (g) => { llmGateway = g; },
    getPendingRecoveryCard: () => pendingRecoveryCard,
    isRecoveryCardExported: () => recoveryCardExported,
  });
}

// ── §10 bootstrap ───────────────────────────────────────────────────────────
// P2-01（2026-12-18）：三态启动锁。旧版布尔锁 bootStarted 一旦置 true 永不回滚，
// 首次 bootstrap 失败后 activate 再触发只会 quietly return——窗口起不来且无提示。
// 新口径：idle→starting→done/failed；进行中/已完成不重入，失败态把首次错误抛给调用方
// 走统一 handleBootFailure（日志+弹窗+exit）。不原地重试，避免二次注册 IPC/抢端口。
let bootPhase: BootPhase = 'idle';
let bootError: unknown;
/**
 * 批次149（BUG-12）：窗口重建入口。bootstrap 完整跑完后注册；窗口被真正销毁（`closed`）时清空。
 * activate 靠它区分两种处境——「内核服务还在跑，只是没窗口」→ 重建窗口；
 * 「服务已随之关停」→ 退回 bootstrap（不能只建窗口，否则界面全是死桥）。
 */
let recreateMainWindow: (() => void) | null = null;

async function bootstrap(): Promise<void> {
  if (!shouldRunBootstrap(bootPhase)) {
    // 进行中/已完成：正常跳过；失败：把首次错误抛给调用方显式报错（不再静默）
    if (onReentry(bootPhase, bootError) === 'throw') throw bootError;
    return;
  }
  bootPhase = 'starting';
  // 延迟初始化 USER_DATA / DB_PATH（在 Electron 主进程上下文中，require('electron') 才返回真实 API）
  // 赋值给顶层 let，供 flog/mlog 等顶层函数闭包使用（避免模块加载期 ReferenceError）
  USER_DATA = app.getPath('userData');
  // 批次37-B：两个库各有自己的目录（首启向导写进指针）；没走过向导的老指针 = 都跟随数据根，
  // 这是「兼容读取」而不是「绕过向导」——向导门禁见 prepareDataRoot / setup:state
  // 老档2 布局：两库/密钥环/审计曾落在 <root>/databases —— 那是 Chromium 用户配置目录的保留名，
  // 启动瞬间即被引擎整目录递归删除（C++ 层，Node 探针抓不到）。必须在读指针之前先搬走，
  // 否则后面每一步读到的都是「空库」，表现为写密钥授权消失、记忆全空。见 shared/dataLayout.ts 顶部。
  const legacyLibraryMigration: LegacyLibraryMigrateReport = DATA_ROOT_POINTER
    ? migrateLegacyLibraryDir(DATA_ROOT_POINTER)
    : { migrated: false };
  {
    const p = DATA_ROOT_POINTER ? readDataRootPointer(DATA_ROOT_POINTER) : { status: 'missing' as const };
    LIB_PATHS = p.status === 'ok'
      ? resolveLibraryPaths(p.pointer)
      : {
        root: USER_DATA, ledgerDir: USER_DATA, l0Dir: USER_DATA,
        ledger: join(USER_DATA, LEDGER_FILE_NAME), l0: join(USER_DATA, L0_FILE_NAME),
        keyring: join(USER_DATA, L0_KEYRING_FILE_NAME), audit: join(USER_DATA, AUDIT_FILE_NAME),
      };
  }
  // 2026-12-05 存储切换：SQLite 用独立文件，源 JSON 库保留不动（可回退：改回 FileStorage + 此行）。
  DB_PATH = join(dirname(LIB_PATHS.ledger), 'memories.sqlite.db');
  L0_DB_PATH = LIB_PATHS.l0;
  AUDIT_PATH = LIB_PATHS.audit;
  L0_KEYRING_PATH = join(LIB_PATHS.l0Dir, L0_KEYRING_FILE_NAME);
  COLLECTOR_CURSOR_FILE = classifiedPath(USER_DATA, 'collector-cursor.json');
  SESSION_BACKFILL_CURSOR_FILE = classifiedPath(USER_DATA, 'session-backfill-cursor.json');
  MAIN_LOG = classifiedPath(USER_DATA, 'main.log');
  BACKUP_CFG_PATH = classifiedPath(USER_DATA, 'backup-config.json');
  initBackupService({
    userData: () => USER_DATA,
    dbPath: () => DB_PATH,
    l0DbPath: () => L0_DB_PATH,
    l0KeyringPath: () => L0_KEYRING_PATH,
    auditPath: () => AUDIT_PATH,
    configPath: () => BACKUP_CFG_PATH,
    dataRootPointer: () => DATA_ROOT_POINTER,
    mlog,
    flushJournal: () => storage.flushJournal(),
    appendAudit: (record) => storage.appendAudit(record),
    relaunch: () => { app.relaunch(); app.exit(0); },
  });
  // 第一轮个人记忆：独立文件，与 memories.db.json / 审计账本分开（不扩 Memory 主表）
  personalStoreRef = new FilePersonalStore(classifiedPath(USER_DATA, 'personal-memory.db.json'));
  // 动作日志（批次7）：先于迁移/服务启动初始化，保证启动期动作也有落盘
  initActionLog({ file: classifiedPath(USER_DATA, 'actions.log') });
  actionLog('app', 'bootstrap:start', { root: USER_DATA });
  // 老布局搬迁必须留痕：这次动了用户的库文件位置，成功/改名/失败三类都要能事后倒查
  if (legacyLibraryMigration.migrated) {
    void mlog('data-root:legacy-library-migrated', legacyLibraryMigration);
    actionLog('dataRoot', 'setup:legacy-library-migrated', legacyLibraryMigration as never,
      { level: (legacyLibraryMigration.errors?.length ?? 0) > 0 ? 'error' : 'info' });
  }
  // 数据根迁移必须在 FileStorage/服务启动前完成（无在途写）：只复制白名单、不覆盖、不删源
  const dataRootMigration = applyDataRootMigration();
  const legacyDbImported = importLegacyDbDir();
  // 批次37-B：库文件必须落在指针指定的目录（migrateFrom 的数据是上一步才进数据根的，所以核对只能放这里）
  adoptLibraryFilesIntoPlace();
  // 批次37-A：L0 原数据库必须在 FileStorage 之前就绪 —— 写记忆时信封要能立刻搬家。
  // 读不动（结构损坏）时：原件已由 l0Store 改名 *.corrupt 保留，本次按空库继续，但必须把
  // 「原件在哪 / 哪些行会断链」写进主日志与动作日志，绝不静默开空库（与记忆库 D3 同口径）。
  try {
    l0Store = new FileL0BlobStore(L0_DB_PATH);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    // P2-02（2026-12-18）：旧实现无条件用相同路径二次 new，注释假设「原件已改名隔离」。
    // 但该假设只在结构损坏且 backupPath 非空时成立；权限/磁盘/锁失败会原样再抛，
    // 且此刻在 catch 内没有再包 try → 冒泡成 boot 失败无明确原因。仅可重试类重试，其余带因重抛。
    if (!shouldRetryL0AfterCorrupt(e)) {
      void mlog('storage:l0-store-fatal', { path: L0_DB_PATH, error: msg, retryable: false });
      throw e;
    }
    void mlog('storage:l0-corrupt-notice', { path: L0_DB_PATH, error: msg });
    actionLog('kernel', 'l0:store-corrupt', { path: L0_DB_PATH, error: msg }, { level: 'error' });
    l0Store = new FileL0BlobStore(L0_DB_PATH); // 原件已隔离，重试即得到空库（不再抛）
  }
  if (l0Store.readOnly) {
    void mlog('storage:l0-readonly', { path: L0_DB_PATH, lockedBy: l0Store.lockedBy ?? null });
  }
  // 批次149（RISK-05）：单条 blob 损坏只跳过该条，但必须如实留痕——这些 id 对应的 L1 行
  // 之后读原文会得到 E_L0_MISSING_BLOB（断链）。旧实现会把整库改名隔离，代价是所有历史原文不可见。
  const skippedL0 = l0Store.lastSkippedBlobs;
  if (skippedL0.length > 0) {
    void mlog('storage:l0-blobs-skipped', { path: L0_DB_PATH, count: skippedL0.length, ids: skippedL0.slice(0, 20) });
    actionLog('kernel', 'l0:blobs-skipped', {
      path: L0_DB_PATH, count: skippedL0.length, ids: skippedL0.slice(0, 20),
      note: '这些条目的密文形状不合法，已跳过；其余条目照常可用（不再整库隔离）',
    }, { level: 'warn' });
  }
  // L0-first 拦截标记（2026-11-17 用户拍板）：不建独立备份文件——质量门拦截条目的原文密文
  // 直接落主 L0 库（key = bak_*，blob.status='filtered' + 归属），统计/展示/重判都从主库过滤。
  l0BackupStore = l0Store;
  storage = new SqliteStorage(DB_PATH, { l0: l0Store, auditPath: AUDIT_PATH, journal: true });
  // E6 收尾：审计追加广播（回执收件箱准实时刷新）。
  // 白名单与载荷由 auditTick.ts 纯函数统一裁定，payload 仅 {action, request_id, ts}（不含 detail/正文）；
  // 无窗口时静默跳过，广播失败绝不影响审计落盘与业务。
  const rawAppendAudit = storage.appendAudit.bind(storage);
  storage.appendAudit = async (record) => {
    await rawAppendAudit(record);
    const wins = BrowserWindow.getAllWindows().map((w) => ({
      send: (channel: string, payload: unknown) => w.webContents.send(channel, payload),
    }));
    broadcastAuditTick(record, wins, IPC.storageAuditTick);
  };
  // Phase 1 会话层：同一 SQLite 连接建 sessions/session_turns，不另开第二个库。
  // 建表失败不阻断记忆主链路，但必须显式留痕；会话 IPC 会返回“未初始化”，不伪造空会话。
  try {
    sessionStore = new SessionStore(storage.getSessionDb());
    // 归属自愈：历史导入漏写 owner 的 private 会话，成员视角读不到（覆盖卡会显示 0）。
    // 幂等迁移，只在启动时补一次，不覆盖已有归属。
    // R-08：仅同时满足「账号文件可证明单账号」与「库里 ≤1 个 owner」才自动归属。
    // 多账号零 owner、库内多 owner、账号文件损坏都 fail-closed，保持 NULL 待认领。
    const distinctOwners = sessionStore.countSessionOwners();
    const healGate = evaluateUnownedSessionHealGate(USER_DATA, distinctOwners);
    if (!healGate.allow) {
      const detail = {
        reason: healGate.reason,
        account_count: healGate.account_count,
        distinct_owners: healGate.distinct_owners,
      };
      void mlog('session:heal-unowned-skipped', detail);
      actionLog('session', 'heal-unowned-skipped', detail, { level: 'warn' });
    } else {
      const unownedHealed = sessionStore.healUnownedSessions(tenantTriple.user_id);
      if (unownedHealed > 0) {
        void mlog('session:heal-unowned', { healed: unownedHealed });
        actionLog('session', 'heal-unowned', { healed: unownedHealed });
      }
    }
    void mlog('session:store-ready', sessionStore.health());
  } catch (e) {
    sessionStore = null;
    const msg = String((e as Error)?.message ?? e);
    void mlog('session:store-init-failed', { error: msg });
    actionLog('session', 'store-init-failed', { error: msg }, { level: 'error' });
  }
  // 上次损坏已隔离 → 本次是空库：必须让用户知道原件位置，不能静默开空库
  const corruptNotice = storage.takeCorruptionNotice();
  if (corruptNotice) void mlog('storage:corrupt-notice', corruptNotice);
  // 批次41-A 存量迁移闸门：库里还压着历史审计时（本机实测 11,666 行 / 2.9 MiB），先按项目不变量
  // 「批量改写账本前先备份」做一次备份，备成了才把它们搬进 audit.jsonl 并清空库里那格。
  // 备份没做成 → 本次不搬，历史审计原样留在库里（读与查照旧），绝不无备份动用户的账本；
  // 只读镜像（写锁被别的进程持有）同样不搬 —— 那是写方的账本，等持有写锁的进程自己搬。
  {
    const pending = storage.auditStats.legacy_rows_in_ledger;
    if (pending > 0 && storage.auditStats.readonly) {
      void mlog('bootstrap:audit-migrate-deferred', { legacy_rows: pending, reason: 'readonly' });
    } else if (pending > 0) {
      try {
        const dir = await backupBeforeKernelChange('audit-log-split', 'audit:log-backup');
        const moved = storage.migrateLegacyAudit();
        void mlog('bootstrap:audit-migrated', { rows: moved, to: AUDIT_PATH, backup_dir: dir });
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        void mlog('bootstrap:audit-migrate-skipped', { legacy_rows: pending, error: msg });
        actionLog('kernel', 'audit:log-migrate-skipped', { legacy_rows: pending, error: msg }, { level: 'warn' });
      }
    }
  }
  // 批次41-A：审计搬出主库后，「账本在哪 / 多少行 / 有没有读不动的行」必须每次启动都留痕——
  // 审计是追责用的，一个静默空账本比一个报错的账本危险得多。
  {
    const a = storage.auditStats;
    void mlog('bootstrap:audit-log', {
      path: a.path, rows: a.rows, bytes: a.bytes, archive_files: a.archive_files,
      archived_rows: a.archived_rows, skipped_lines: a.skipped_lines,
      legacy_rows_in_ledger: a.legacy_rows_in_ledger, readonly: a.readonly,
    });
    actionLog('kernel', 'audit:log-open', {
      path: a.path, rows: a.rows, bytes: a.bytes, archive_files: a.archive_files,
      archived_rows: a.archived_rows, skipped_lines: a.skipped_lines, readonly: a.readonly,
    });
    if (a.migrated_rows > 0) {
      actionLog('kernel', 'audit:log-migrated', { migrated_rows: a.migrated_rows, to: a.path });
    }
    if (a.skipped_lines > 0) {
      actionLog('kernel', 'audit:log-bad-lines', { path: a.path, skipped_lines: a.skipped_lines }, { level: 'warn' });
    }
    if (a.corruption) {
      actionLog('kernel', 'audit:log-corrupt', a.corruption, { level: 'error' });
    }
  }
  // 批次45-A1 单一租户真源：数据根级 tenant.json（0600）。采集器 / webhook / MCP 引导账户统一读它，
  // 不再各自写死三元组（首建 = 规范缺省 u1/t1/e1，与存量账本一致）；损坏 fail-fast 阻断启动。
  tenantTriple = loadOrCreateTenant(USER_DATA);
  void mlog('bootstrap:tenant-source', { file: classifiedPath(USER_DATA, 'tenant.json'), ...tenantTriple });
  actionLog('app', 'bootstrap:tenant-source', { user_id: tenantTriple.user_id, team_id: tenantTriple.team_id, enterprise_id: tenantTriple.enterprise_id });
  // Phase 1 存量接桥：把旧 `Memory.session_id`（agent:file）回填成 sessions/session_turns，
  // 让 1,259 个旧会话在会话页可见、并能被记忆页 chip 解析。幂等，不原地改 memories 行。
  if (sessionStore) {
    try {
      const legacy = sessionStore.backfillLegacyFromMemories({
        ownerUserId: tenantTriple.user_id,
        teamId: tenantTriple.team_id,
        enterpriseId: tenantTriple.enterprise_id,
      });
      void mlog('session:legacy-backfill', legacy);
      actionLog('session', 'legacy-backfill', legacy);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      void mlog('session:legacy-backfill-failed', { error: msg });
      actionLog('session', 'legacy-backfill-failed', { error: msg }, { level: 'error' });
    }
  }

  // P1 会话保留期：启动后延迟 60s 跑一次，之后每 24h；摘要 180 天、原文 90 天、总库 1GB。
  // 删除只针对 sessions/session_turns，不碰 memories/L0；所有结果如实记审计与动作日志。
  const SESSION_RETENTION_DISABLED = process.env.MAM_SESSION_RETENTION_DISABLED === '1';
  const envInt = (name: string, fallback: number): number => {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
  };
  const runSessionRetention = async (why: string): Promise<ReturnType<SessionStore['purgeSessionRetention']> | null> => {
    if (!sessionStore) return null;
    try {
      const now = Date.now();
      const result = sessionStore.purgeSessionRetention({
        now,
        summaryDays: envInt('MAM_SESSION_SUMMARY_DAYS', SESSION_RETENTION_DEFAULTS.summaryDays),
        rawDays: envInt('MAM_SESSION_RAW_DAYS', SESSION_RETENTION_DEFAULTS.rawDays),
        maxBytes: envInt('MAM_SESSION_MAX_BYTES', SESSION_RETENTION_DEFAULTS.maxBytes),
      });
      void mlog('session:retention', { why, ...result });
      actionLog('session', 'retention', { why, ...result });
      if (result.summaries_cleared > 0 || result.turns_deleted > 0) {
        try {
          await storage.appendAudit({
            request_id: `req_session_retention_${now}`,
            action: 'session_retention',
            ts: now,
            project_id: 'P_SYSTEM',
            enterprise_id: tenantTriple.enterprise_id,
            team_id: tenantTriple.team_id,
            detail: {
              why,
              summaries_cleared: result.summaries_cleared,
              turns_deleted: result.turns_deleted,
              size_trimmed: result.size_trimmed,
              summary_days: result.summary_days,
              raw_days: result.raw_days,
              max_bytes: result.max_bytes,
            },
          });
        } catch { /* 审计失败不阻断清理 */ }
      }
      return result;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      void mlog('session:retention-failed', { why, error: msg });
      actionLog('session', 'retention-failed', { why, error: msg }, { level: 'error' });
      return null;
    }
  };
  if (!SESSION_RETENTION_DISABLED) {
    const first = setTimeout(() => { void runSessionRetention('startup'); }, 60_000);
    const daily = setInterval(() => { void runSessionRetention('daily'); }, 24 * 60 * 60_000);
    first.unref?.();
    daily.unref?.();
  }

  // 第二轮 owner 口径：登录账号 → 内核账号显式绑定。OB-1 起真源为本机文件 personal-owner-bindings.json
  // （管理员可在安全页 UI 维护）；env MAM_PERSONAL_OWNER_BINDINGS 仍保留为最高优先覆盖（现网语义不变）。
  // 损坏（文件或 env）= 明确告警 + 保持空表，绝不猜映射：未绑定的个人条目仅本机可见，agent 不召回。
  try {
    const fileBindings = loadOwnerBindings(USER_DATA);
    const envRaw = process.env.MAM_PERSONAL_OWNER_BINDINGS;
    if (typeof envRaw === 'string' && envRaw.trim()) {
      personalOwnerBindings = parsePersonalOwnerBindings(envRaw);
      actionLog('app', 'bootstrap:personal-owner-bindings', { count: personalOwnerBindings.length, kernel_user_id: tenantTriple.user_id, via: 'env_override', file_count: fileBindings.length });
    } else {
      personalOwnerBindings = fileBindings;
      actionLog('app', 'bootstrap:personal-owner-bindings', { count: personalOwnerBindings.length, kernel_user_id: tenantTriple.user_id, via: 'file' });
    }
  } catch (e) {
    personalOwnerBindings = [];
    const msg = String((e as Error)?.message ?? e);
    void mlog('bootstrap:personal-owner-bindings-bad', { error: msg });
    actionLog('app', 'bootstrap:personal-owner-bindings-bad', { error: msg }, { level: 'error' });
  }

  // 批次42-B 云端同步中枢：主进程 pglite 落盘（数据根 sync-hub/，跨端同机中枢——桌面/Web/CLI 同源）。
  // 建表幂等；init 失败不阻断启动（同步是增量能力，ROADMAP 批次42 总边界），置 null + 日志，
  // sync:* handler 如实报「中枢未就绪」，绝不假装可用。
  //
  // B4（批次B类）：SYNC_HUB_PG_URL 设置 = 接远端共享 Postgres 中枢（多机前提，标准 PG 方言，pglite/pg 双后端同构）；
  //   未设置则沿用单机 pglite 落盘——现状行为零变化。远端模式 init 失败 = 连接/建表失败，明确报
  //   sync-hub-remote-fail，**绝不静默退回本地 pglite**（fail-fast，避免远端配置下悄悄丢到本地库）。
  // B1（批次B类）：SYNC_MULTI_TENANT=1 + tenant.json 规范三元组 = 中枢层跨机团队硬过滤（fail-closed）；
  //   远端共享中枢被多机共用时，伪造 team_id 的越权读写在 push/pull/reconcile 入口即拒。
  {
    const hubDir = join(USER_DATA, 'sync-hub');
    const syncHubPgUrl = process.env.SYNC_HUB_PG_URL?.trim() || undefined;
    const syncMultiTenant = process.env.SYNC_MULTI_TENANT === '1' || process.env.SYNC_MULTI_TENANT === 'true';
    const syncHubOpts = {
      pgUrl: syncHubPgUrl,
      canonicalTenant: {
        team_id: tenantTriple.team_id,
        enterprise_id: tenantTriple.enterprise_id,
        user_id: tenantTriple.user_id,
      },
      multiTenant: syncMultiTenant,
    };
    try {
      const hub = syncHubPgUrl
        ? new PgSyncHub(undefined, syncHubOpts) // B4 远端：dataDir 无意义，走 pgUrl 后端
        : new PgSyncHub(hubDir, syncHubOpts);   // 默认：单机 pglite 落盘
      await hub.init();
      syncHub = hub;
      void mlog('bootstrap:sync-hub', { dir: hubDir, remote: !!syncHubPgUrl, multiTenant: syncMultiTenant, team_id: tenantTriple.team_id });
      actionLog('app', 'bootstrap:sync-hub', { dir: hubDir, remote: !!syncHubPgUrl, multiTenant: syncMultiTenant, team_id: tenantTriple.team_id });
    } catch (e) {
      syncHub = null;
      const err = String((e as Error)?.message ?? e);
      const tag = syncHubPgUrl ? 'sync-hub-remote-fail' : 'sync-hub-fail';
      void mlog(tag, { dir: hubDir, pgUrl: syncHubPgUrl ? '(set)' : '(unset)', multiTenant: syncMultiTenant, error: err });
      actionLog('app', tag, { dir: hubDir, pgUrl: syncHubPgUrl ? '(set)' : '(unset)', multiTenant: syncMultiTenant, error: err }, { level: 'error' });
    }
  }

  // 批次45-A2 存量租户归一：把历史行的 team_id/enterprise_id 重盖成 tenant.json 规范值（user_id 保留），
  // 幂等（已归一 mismatched=0 零写盘）、逐行审计。沿用批次41-A 审计迁移口径：改写前先备份
  //（备份失败即本次不迁，绝不无备份动用户的账本）；只读镜像同样不迁——等持有写锁的进程自己迁。
  {
    const target = { team_id: tenantTriple.team_id, enterprise_id: tenantTriple.enterprise_id };
    const preview = await scanRowsForTenantNormalize(storage, target);
    if (preview.mismatched > 0 && storage.auditStats.readonly) {
      void mlog('bootstrap:tenant-normalize-deferred', { mismatched: preview.mismatched, reason: 'readonly' });
    } else if (preview.mismatched > 0) {
      try {
        const dir = await backupBeforeKernelChange('tenant-normalize', 'ledger:tenant-backup');
        const now = Date.now();
        const report = await normalizeTenantFields({
          storage, target, admin_user_id: tenantTriple.user_id,
          request_id: `req_tenant_norm_${now}`, now, backup_confirmed: true,
        });
        void mlog('bootstrap:tenant-normalized', {
          mismatched: preview.mismatched, normalized: report.normalized, failed: report.failed,
          by_field: report.by_field, by_user: report.by_user, to: dir,
        });
        actionLog('kernel', 'ledger:tenant-normalized', {
          total: report.total, mismatched: report.mismatched, normalized: report.normalized,
          failed: report.failed, tombstones: report.tombstones, target, backup_dir: dir,
        });
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        void mlog('bootstrap:tenant-normalize-skipped', { mismatched: preview.mismatched, error: msg });
        actionLog('kernel', 'ledger:tenant-normalize-skipped', { mismatched: preview.mismatched, error: msg }, { level: 'warn' });
      }
    } else {
      void mlog('bootstrap:tenant-normalize-clean', { total: preview.total, target });
    }
  }
  void mlog('bootstrap:data-root', {
    root: USER_DATA,
    defaultRoot: DEFAULT_DATA_ROOT,
    isDefault: !!DEFAULT_DATA_ROOT && samePath(USER_DATA, DEFAULT_DATA_ROOT),
    pointer: DATA_ROOT_POINTER,
    pointerWriteError: dataRootPointerWriteError,
    l0Path: L0_DB_PATH,
    l0ReadOnly: l0Store.readOnly,
    l0Count: await l0Store.count(),
    migration: dataRootMigration
      ? { from: dataRootMigration.from, copied: dataRootMigration.copied, skipped: dataRootMigration.skipped, errors: dataRootMigration.errors, dbSource: dataRootMigration.dbSource }
      : null,
    legacyDbImported,
  });
  if (dataRootMigration || legacyDbImported) {
    void storage.appendAudit({
      request_id: `req_dataroot_${Date.now().toString(36)}`,
      action: 'memory_op',
      ts: Date.now(),
      project_id: 'P1',
      detail: {
        op: 'data_root_migrate',
        from: dataRootMigration?.from ?? legacyDbImported,
        to: USER_DATA,
        copied: dataRootMigration?.copied ?? [],
        skipped: dataRootMigration?.skipped ?? [],
        backedUp: dataRootMigration?.backedUp ?? [],
        errors: dataRootMigration?.errors ?? [],
        legacyDbImported,
      },
    } as never);
  }
  void mlog('bootstrap:start');
  registerStorageIpc();
  registerLogIpc();
  registerShellIpc();
  registerBackupIpc();
  registerDataRootIpc();
  // 快速登录凭据库：单一通道；密码/令牌经 safeStorage 加密落盘，明文不出主进程。
  // performLogin 用解密密码请求本机 /api/login（无 Origin → 本机服务放行），回执不含密码。
  {
    const vaultCipher = createSafeStorageCipher(safeStorage);
    handleIpc(IPC.loginVaultInvoke, (_e, op: unknown, payload: unknown, sessionId?: unknown) =>
      loginVaultInvoke(op, payload, sessionId, {
        dataRoot: USER_DATA,
        cipher: vaultCipher,
        now: () => Date.now(),
        requireSession: (sid) => {
          const gate = requireSession(sid, IPC.loginVaultInvoke);
          return gate.ok ? { ok: true, ctx: gate.ctx } : { ok: false, code: gate.code, error: gate.error };
        },
        performLogin: async (account, password, form) => {
          try {
            const res = await fetch(`http://127.0.0.1:${MIRROR_PORT}/api/login`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ account, password, form }),
            });
            const body = await res.json().catch(() => ({})) as {
              context?: TenantContext; sessionId?: string; reason?: string; remaining?: number; lockedUntil?: number;
            };
            if (res.ok && body.context) return { ok: true, context: body.context, sessionId: body.sessionId };
            return { ok: false, reason: body.reason ?? `http_${res.status}`, remaining: body.remaining, lockedUntil: body.lockedUntil };
          } catch (e) {
            return { ok: false, reason: `backend_unreachable: ${String((e as Error)?.message ?? e)}` };
          }
        },
      }));
  }
  // 知识库接入页：单一 op 通道；读状态开放，写操作在 knowledgeInvoke 内逐 op 过会话闸门。
  handleIpc(IPC.kbInvoke, (e, op: unknown, payload: unknown, sessionId?: unknown) =>
    knowledgeInvoke(op, {
      ...(payload && typeof payload === 'object' ? payload : {}),
      sessionId: sessionId ?? null,
    }, {
      dataRoot: USER_DATA,
      storage,
      channel: IPC.kbInvoke,
      requireSession: (sid) => requireSession(sid, IPC.kbInvoke),
      pickDirectory: async () => {
        const pick = await dialog.showOpenDialog({
          title: '选择 Obsidian vault 根目录',
          properties: ['openDirectory'],
        });
        return pick.canceled ? null : pick.filePaths[0] ?? null;
      },
      // P4：safeStorage 不可用时返回拒绝型加密器，授权直接 fail-closed（不落明文）
      cipher: createSafeStorageCipher(safeStorage),
      // P3-04（2026-12-18）：OAuth 回调 URL 也走统一外链闸门——协议/file:/javascript: 过滤 +
      // 非白名单域名弹确认。旧实现裸 shell.openExternal(url)，若 appId/endpoint 配置被篡改可打开任意协议。
      openExternal: async (url: string) => {
        await openExternalGuarded(url, BrowserWindow.fromWebContents(e.sender));
      },
      // B（批次124）：知识库分块向量用同一份随包 bge-m3 编码器（hybrid.provider）。
      // 已降级成 hash（denseEnabled=false）或维度不符时返回 null —— 宁可让块停在 pending 显示
      // 「待向量化」，也不把 hash 向量写进 bge-m3 口径的向量表。
      kbEmbedder: () => {
        const provider = hybridRecall?.provider as unknown as KbDenseProvider | undefined;
        if (!provider || provider.dim !== KB_VECTOR_DIM) return null;
        if (provider.denseEnabled === false) return null;
        return provider;
      },
      // C（批次124）：知识库新写入的条目并入 L2–L6 补炼队列。队列自身的闸门（引擎未就绪不起活、
      // 不判死、不占额度；每日行数上限）照旧生效，这里只负责「别等到下次重启才入队」。
      refineEnqueue: async (memIds: string[]) => {
        const usable = Boolean(llmGateway?.usable());
        if (!refineQueueDir || memIds.length === 0) return { queued: 0, engineUsable: usable };
        const rows: Memory[] = [];
        for (const id of memIds) {
          const m = await storage.getMemory(id);
          if (m) rows.push(m);
        }
        const { state: next, report } = enqueueRows(loadRefineQueue(refineQueueDir), rows);
        saveRefineQueue(refineQueueDir, next);
        actionLog('kernel', 'refine:kb-enqueue', {
          rows: rows.length, added: report.added, already_queued: report.already_queued,
          settled: report.settled, thin_skipped: report.thin_skipped, engine_usable: usable,
        });
        return { queued: report.added, engineUsable: usable };
      },
      refineStatus: () => {
        const usable = Boolean(llmGateway?.usable());
        if (!refineQueueDir) {
          return {
            engine_usable: usable, queue_pending: 0, queue_enabled: false,
            cap_enabled: true, cap_rows: REFINE_MAX_ROWS_PER_DAY, day_rows: 0,
          };
        }
        try {
          const st = loadRefineQueue(refineQueueDir);
          const items = Object.values(st.items);
          const count = (s: string) => items.filter((i) => i.state === s).length;
          // 最近一次失败的人话原因：队列里已截断、不含正文（settleRowOutcome 侧 clampReason）。
          // 页面必须能说「引擎可用但补炼在失败」，否则「已接入」就是替上游限流背书。
          const lastFailed = items
            .filter((i) => i.state === 'failed' && i.reason)
            .sort((a, b) => b.updated_at - a.updated_at)[0];
          return {
            engine_usable: usable,
            queue_pending: count('pending'),
            queue_enabled: st.enabled,
            cap_enabled: st.cap_enabled,
            cap_rows: st.cap_rows,
            day_rows: st.dayRows,
            queue_done: count('done'),
            queue_failed: count('failed'),
            queue_skipped: count('skipped'),
            last_error: lastFailed ? { reason: String(lastFailed.reason).slice(0, 120), at: lastFailed.updated_at } : null,
          };
        } catch {
          return {
            engine_usable: usable, queue_pending: 0, queue_enabled: false,
            cap_enabled: true, cap_rows: REFINE_MAX_ROWS_PER_DAY, day_rows: 0,
          };
        }
      },
    }));
  registerPersonalIpc({
    kernelUserId: tenantTriple.user_id,
    bindings: personalOwnerBindings,
    sync: syncHub ? { push: (m, f) => syncHub!.push(m, f) } : undefined,
  });
  void mlog('backup:scheduler-ready');

  // 账号只来自真实注册（POST /api/register 落盘）；不再预置演示账号

  // 敏感 Web 权限默认拒绝（本应用不需要摄像头/麦克风/定位/通知/USB 等）
  try {
    const DENY = new Set([
      'media', 'audioCapture', 'videoCapture', 'geolocation', 'notifications',
      'midi', 'midiSysex', 'usb', 'serial', 'hid', 'idle-detection',
    ]);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(!DENY.has(permission));
    });
  } catch (err) {
    console.error('[electron] setPermissionRequestHandler failed', err);
  }

  // 批次49 P1-8：为所有本机页面响应加 CSP。页面全部由本机静态服务加载，脚本均为打包后的外链；
  // 因此 script-src 不需要 unsafe-inline（style 仍允许内联，React 的 style 属性依赖它）。
  // connect/frame 允许本机回环任意端口：壳层用 iframe 承载各子页面，端口在启动时动态分配。
  // wasm-unsafe-eval / worker blob 供本地向量模型使用；object/base/form 收紧到最小面。
  const APP_CSP = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    "connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*",
    "frame-src 'self' http://127.0.0.1:* http://localhost:*",
    "child-src 'self' blob: http://127.0.0.1:* http://localhost:*",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*",
  ].join('; ');
  try {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const responseHeaders = details.responseHeaders ?? {};
      // 覆盖页面自带策略，确保所有本机页面同一口径（不叠加多个 CSP 造成意外收紧）。
      for (const key of Object.keys(responseHeaders)) {
        if (key.toLowerCase() === 'content-security-policy') delete responseHeaders[key];
      }
      responseHeaders['Content-Security-Policy'] = [APP_CSP];
      callback({ responseHeaders });
    });
  } catch (err) {
    // CSP 装配失败不能静默：记录后继续启动，但安全负责人需从日志看到此降级。
    void mlog('bootstrap:csp-failed', String((err as Error)?.message ?? err));
    actionLog('app', 'bootstrap:csp-failed', { error: String((err as Error)?.message ?? err) }, { level: 'error' });
  }

  // 静态服务端口是 IPC/CORS 信任的唯一页面来源，必须在创建任何窗口/服务前确定
  const staticPort = await startStaticServer();
  void mlog('bootstrap:static-server', { port: staticPort });
  const uiOrigins = [`http://127.0.0.1:${staticPort}`, `http://localhost:${staticPort}`];
  for (const o of uiOrigins) trustedIpcOrigins.add(o);
  trustedFileRoot = DIST;

  // preload 只在主 frame 执行（webPreferences.preload），overview.html 内嵌 <iframe> 拿不到
  // window.__ELECTRON__/window.api 属预期行为：子页面统一走 desktop/hostBridge.ts 的消息桥，
  // 由顶层窗口代理 storage.*/hostScan.* 等能力。session.registerPreloadScript 对子 frame 无效，勿再尝试。

  // 批次45-B1/B2 成员/API 密钥域模型：文件化成员库 userData/members.json（0600）。
  // 构造时缺文件即落一份**真实空表**（{ members: [], api_keys: [] }）——§9 欠账的表从第一天起就真实存在；
  // 损坏 fail-fast（与 mcp-tokens.json 同口径）。45-B2 起 home 账号域经 ServerOptions.memberStore 单向同步进本库。
  const memberStore = new FileMemberStore(classifiedPath(USER_DATA, 'members.json'));
  void mlog('bootstrap:member-store-ready', { file: classifiedPath(USER_DATA, 'members.json') });
  actionLog('app', 'bootstrap:member-store-ready', { file: 'members.json' });

  // home server（登录/审计镜像）：CORS/IPC 同源白名单 = 静态服务精确来源
  const home = createServer({
    port: MIRROR_PORT,
    dataFile: classifiedPath(USER_DATA, 'home-audit.json'),
    allowedOrigins: uiOrigins,
    // 未打包（npm run dev 配合桌面壳调试）时额外信任 Vite dev 源 5180；打包态严格只认自身静态端口
    allowDevOrigins: !app.isPackaged,
    // 批次28-A：内核数据面 —— 浏览器页面凭登录会话直连本进程的 FileStorage；
    // 桌面端持有写锁（唯一写者），HTTP 数据面与 IPC 数据面共用同一账本实例。
    kernelStorage: storage,
    kernelInfo: { readonly: storage.readOnly, db_path: DB_PATH },
    // 第一轮个人记忆：HTTP 数据面与 IPC 数据面共用同一独立存储实例
    personalStore: personalStoreRef ?? undefined,
    // 第二轮：owner 口径（内核 account.user_id + 显式绑定）+ 同一 PgSyncHub 真实同步通道
    personalKernelUserId: tenantTriple.user_id,
    personalOwnerBindings: personalOwnerBindings,
    personalSyncHub: syncHub ?? undefined,
    // P1-5：管理员数据面统一使用内核租户（tenant.json），避免管理端写入 local/admin-team 后“写丢”。
    adminDataTenant: { enterprise_id: tenantTriple.enterprise_id, team_id: tenantTriple.team_id },
    // 批次45-B2：home 账号 → 内核 Member 单向同步（注册/角色/团队变更 + 启动对账）
    memberStore,
    onLog: (scope, action, detail) => { actionLog(scope, action, detail); },
  });
  // 登录会话真源：敏感 IPC（数据位置/备份/安全）用 getSessionContext 校验管理员
  homeServerRef = home;
  home.listen(MIRROR_PORT, '127.0.0.1').on('error', (e) => { void mlog('bootstrap:home-listen-error', String(e?.message ?? e)); });

  // L0 密钥环（§4.4）：DEK 只在主进程内存；管理/授权密码只以 PBKDF2 包裹 DEK 落盘。
  // 启动即作废上次未消费的授权（连续性已断）并清空内存密钥，写密钥需管理员重新解锁。
  const l0KeyringFile = L0_KEYRING_PATH;
  await cleanupTempFiles(l0KeyringFile);
  const l0Vault = new L0Vault({
    keyring: createL0KeyringStore(l0KeyringFile),
    locks: createHomeLockStore(() => homeServerRef),
    audit: storage,
    storage,
    form: 'desktop',
    // 密钥环丢失但 L0 库仍有密文时，禁止 setup 生成新 DEK（旧密文会永久不可解）。
    hasExistingCiphertext: async () => (await l0Store.count()) > 0,
  });
  try {
    await l0Vault.onAppRestart();
  } catch (e) {
    // 启动清扫失败（通常 = 密钥环损坏）不能静默：记录后继续启动，
    // 但所有 L0 写路径仍会因 load() 抛错而 fail-closed，安全页会显示 keyring_error。
    actionLog('l0', 'restart-sweep-failed', { error: String((e as Error)?.message ?? e) }, { level: 'error' });
  }
  // 进程内向量索引提前建：清库/重判/按 L0 重建三条改写路径都要同步摘除或刷新向量，
  // 而它们注册在下面的 IPC 段里（采集器共用这一个索引，声明原先在采集区，随批次37-E 上移）。
  const collectorVector = new JsVectorBackend();
  // S5 / D6：MCP 写入兜底队列（L0 写密钥锁定期间暂存）。两个 MCP 端口共用同一实例，
  // 任务窗只读摘要。
  // 批次147（BUG-P2）：队列从内存实现换成**加密落盘持久化**（AES-256-GCM，密钥与本目录同存）——
  // 原内存实现重启即清空，已暂存的写入在重放前就被静默丢掉（12-17 22:45 count=2 → 重启 → count=0 实证）。
  // 密钥不可用（损坏/IO 失败）→ 降级回内存队列并留 warn 日志：宁可进程内可用，也不因存储故障让写入路径崩溃。
  // 批次149（BUG-09）：目录落点改走单一真源 classifiedDir（与 backups/exports 同一口径）。
  // 旧实现写死 `join(USER_DATA,'pending')`，没进 dataLayout 也没进迁移白名单，
  // 换数据根时队列与 pending.key 全留在旧根 → 未重放的写入在新根凭空消失。
  const pendingDir = classifiedDir(USER_DATA, 'pending');
  let mcpPendingStore: PendingStore;
  /**
   * 批次149（RISK-09）：队列的真实形态。降级到内存时必须让界面如实说「重启会丢」——
   * 旧实现密钥不可用就静默换成 MemoryPendingStore（只 warn 一行），而 source 文案仍写死
   * 「AES 加密落盘持久化 · 重启不丢失」：用户看到「已加密落盘」，实际重启即丢，
   * 正是批次147 要修的那个 bug 以另一种方式回来了。
   */
  let pendingStoreKind: 'file' | 'memory' = 'file';
  try {
    const pendingCodec = await createFilePendingCodec(join(pendingDir, 'pending.key'), { create: true });
    // 批次149（BUG-10）：隔离/读不到必须留痕——这是改文件系统的写动作，不能只 console.warn。
    mcpPendingStore = new FilePendingStore(pendingDir, pendingCodec, (issue) => {
      actionLog('l0', 'pending-quarantine', {
        file: issue.file, action: issue.action, error: issue.error,
        note: issue.action === 'quarantine'
          ? '该条目已改名隔离（原件保留），不会再被重放'
          : '该条目读不到且无法隔离，下一轮会再试',
      }, { level: 'warn' });
    });
  } catch (e) {
    const err = String((e as Error)?.message ?? e);
    actionLog('kernel', 'pending-store-file-unavailable', { error: err, fallback: 'memory' }, { level: 'warn' });
    mcpPendingStore = new MemoryPendingStore();
    // 降级用 error 级：这不是「小问题」——它直接改变持久化承诺
    actionLog('kernel', 'pending-store-degraded', {
      error: err,
      impact: '写入兜底队列降级为进程内内存队列：重启后未重放的暂存写入会丢失',
    }, { level: 'error' });
    pendingStoreKind = 'memory';
  }
  // 采集守护服务在下方创建（晚于 L0 IPC 注册），用 getter 延迟注入其加密分片入库口：
  // 解锁写密钥后立即重放 collect-daemon/pending/*.json，成功即删分片。
  let collectorDrainDaemonPending: ((why: string) => Promise<void>) | undefined;
  registerL0Ipc(l0Vault, collectorVector, mcpPendingStore, () => pendingStoreKind, () => collectorDrainDaemonPending);
  // 批次37-B：首启向导通道（登录之前用，不带会话）
  registerSetupIpc(l0Vault, staticPort);
  registerLegacyIpc();
  // 批次28-C：遗留账本自动清理 —— 批次24 的清理卡要管理员手动点，实际一直没执行；
  // 现在启动即扫描（stub 深层行 + 误标层行），命中就先备份再自动降级回 L1，审计可回查。
  void autoDemoteLegacyLayers();
  // 空闲到期必须有主进程定时兜底：无人操作时也按 5min 清会话/DEK 并作废 grant（§4.4.3）
  const l0Sweeper = setInterval(() => {
    void l0Vault.sweep().catch((e) => { void mlog('l0:sweep-error', String((e as Error)?.message ?? e)); });
  }, 30_000);
  l0Sweeper.unref?.();
  l0VaultRef = l0Vault;
  // S1-4：stale outbox 消费（60s）。写路径已在同一事务登记「源记忆变了」，
  // 这里只是定时把未处理事件兑现成 stale_pending；开关 reflect.stale_sweep 关着时空转不读库。
  startReflectStaleSweep({
    storage,
    log: (event, data) => { void mlog(event, data); },
  });
  void mlog('bootstrap:l0-vault-ready', { keyring: l0KeyringFile, ...(await l0Vault.status()) });

  const agentOnboard = await createAgentOnboardServer({
    port: AGENT_ONBOARD_PORT,
    dataFile: classifiedPath(USER_DATA, 'agent-onboard.json'),
    allowedOrigins: uiOrigins,
    // 未打包调试时允许 Vite dev 源；打包态不放开
    allowDevOrigins: !app.isPackaged,
    // 批次26 P0-5：写端点以 x-session-id 经登录服务校验（密钥类操作需 admin）；缺省拒绝
    getSession: (sid) => homeServerRef?.getSessionContext(sid) ?? null,
    onLog: (scope, action, detail) => { actionLog(scope, action, detail); },
  }).catch((e) => {
    // 端口被占（EADDRINUSE）→ 写诊断日志后上抛，避免 bootstrap 静默挂起
    void mlog('bootstrap:agentOnboard-error', String((e as Error)?.message ?? e));
    throw e;
  });

  // 批次45-A1 的 tenantTriple 装配已上移至存量归一块之前（两个批次共用同一真源）。

  // MCP 两端口都要求令牌：HTTP 走 Authorization/x-mcp-token，TCP 走 initialize params.token。
  // 令牌只落 userData/mcp-token.txt（0600），用户把它配置给 Agent；日志只记路径，绝不记明文。
  const mcpToken = loadOrCreateMcpToken();
  const mcpTokenFile = classifiedPath(USER_DATA, 'mcp-token.txt');
  void mlog('bootstrap:mcp-token-ready', { file: mcpTokenFile });
  // 批次41-U：「令牌就绪」此前只在 main.log，日志页（读 actions.log）查不到；补双写。
  // 值只有文件路径，与 mlog 同一份载荷——令牌明文绝不进任何日志。
  actionLog('app', 'bootstrap:mcp-token-ready', { file: mcpTokenFile });
  // 客户端接入面板（批次15）：令牌就绪后才能生成片段/一键写入
  registerMcpClientsIpc(mcpToken);
  // 批次62 UI 开关：A 宿主钩子 / B 内置 LLM 网关 / C 严格首步召回门禁。
  // 必须在 mcpToken 就绪后创建（B 的网关要拿令牌去 8204 召回），
  // 且必须在 runMcpHttpServer 之前完成 init（C 的初始门禁值从这里来）。
  recallHard = new RecallHardController({
    dataDir: USER_DATA,
    hookScript: resolveRecallHookScript(),
    mcpToken,
    mcpUrl: `http://127.0.0.1:${MCP_HTTP_PORT}/mcp`,
    log: (action, detail) => {
      void mlog(action, detail);
      actionLog('kernel', action, detail);
    },
  });
  // 初始化失败不阻断启动：三层各自 fail-closed/独立，UI 会如实显示哪一层没起来
  await recallHard.init().catch((e) => {
    void mlog('bootstrap:recall-hard-init-error', String((e as Error)?.message ?? e));
    actionLog('kernel', 'recall-hard:init-error', { error: String((e as Error)?.message ?? e).slice(0, 160) }, { level: 'error' });
  });
  registerRecallHardIpc();
  // 原子任务24B：宿主钩子自动注入。默认关闭（host_hook_autoinject=false），只有管理员显式开启才
  // 探测已确认宿主并把五个钩子幂等写入其 settings.json；失败只记日志、绝不阻断启动。
  // 必须在 recallHard.init() 之后（配置已加载）、MCP HTTP 启动之前完成（C 门禁不受影响）。
  if (recallHard.hostAutoInjectEnabled()) {
    const injectSummary = await runHostHookAutoInject({
      dataDir: USER_DATA,
      dirname: __dirname,
      log: (action, detail) => {
        void mlog(action, detail);
        actionLog('kernel', action, detail);
      },
    });
    void mlog('bootstrap:host-hook-autoinject', {
      confirmed: injectSummary.confirmedHosts,
      results: injectSummary.results,
      error: injectSummary.error,
    });
  }
  // LLM 精炼网关（批次31）：配置/密钥就绪后内核写路径才能产出 L2–L6；未配置时保持 stub 口径
  llmGateway = loadLlmGateway(USER_DATA);
  await refreshProxyAccounting();
  void mlog('bootstrap:llm-gateway', { usable: !!llmGateway });
  registerLlmIpc();
  const reflectWiring = await registerReflectWiring({
    handleIpc, requireSession, storage,
    getSessionStore: () => sessionStore,
    getTenantTriple: () => tenantTriple,
    getLlmGateway: () => llmGateway,
    getHybrid: () => hybrid,
    l0Vault, l0BackupStore,
    userData: USER_DATA,
    mlog,
  });
  const { runAutoReflectSweep, reflectNotifier } = reflectWiring;
  // 2026-11-30：生命周期执行器页面入口（与 MCP lifecycle_op 同内核；outbox/密钥按 dataLayout 注入）
  const lifecycleOp = createLifecycleIpcHandler({
    storage,
    requireSession,
    outboxFile: classifiedPath(USER_DATA, 'lifecycle-outbox.jsonl'),
    approvalKeyFile: classifiedPath(USER_DATA, 'lifecycle-approval.key'),
  });
  handleIpc(IPC.lifecycleOp, (_e, args, sessionId?: unknown) => lifecycleOp(args, sessionId));
  // 批次39：写入只落 L0+L1，深层由这条后台队列补炼（存量启动即入队，幂等；引擎没就绪就先排着不判死）
  registerRefineIpc();
  // 2026-11-22 启动提速：存量回填要整表扫 5700+ 条并把队列写回磁盘（实测 217ms，且和首屏 IPC 抢主线程）。
  // 队列是幂等的后台工作，晚到首屏渲染完成后再跑，不改变任何数据；首屏不再等它。
  const afterFirstPaint: Array<() => void> = [];
  afterFirstPaint.push(() => void startRefineQueue(collectorVector));
  // 原子任务 B：监控仪表盘只读聚合（Agent 健康 + 写入率 + 校验异常）由主进程定时拨测提供。
  // 注册 IPC（公开只读观测，不需会话）；启动 60s 一轮拨测 + 慢计算缓存 + 每 5 分钟落 agent_probe 审计。
  handleIpc(IPC.monitorStats, () => getMonitorStats());
  // 首页运行状态卡：整机 CPU / 内存只读采样（公开观测，不需会话）
  handleIpc(IPC.systemUsage, () => sampleSystemUsage());
  initAgentProbe({
    storage,
    ledgerDir: LIB_PATHS?.ledgerDir ?? USER_DATA,
    ports: [AGENT_ONBOARD_PORT, MIRROR_PORT, MCP_PORT, WEBHOOK_PORT, MCP_HTTP_PORT],
  });

  // D6-2：启动自动建共享项目 P-shared（若注册表无则建；只读镜像/无写权限时静默跳过，绝不阻碍启动）
  await ensureSharedProject(storage);

  // D6-4 令牌代理：文件化受限令牌库 userData/mcp-tokens.json（0600；缺库 = 空库，引导令牌兜底 admin）。
  // 批次49 P1-4：库损坏不再阻断整个桌面端启动——原文件先备份，令牌库降级为「拒绝签发/解析为空」，
  // 引导令牌仍可用；损坏详情进动作日志，绝不静默把坏库覆盖成空库。
  let tokenStore: TokenStorePort;
  try {
    tokenStore = new FileTokenStore(classifiedPath(USER_DATA, 'mcp-tokens.json'));
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    void mlog('bootstrap:token-store-unavailable', msg);
    actionLog('app', 'bootstrap:token-store-unavailable', { error: msg }, { level: 'error' });
    tokenStore = {
      resolve: () => null,
      list: () => [],
      mint: () => { throw new Error(`受限令牌库不可用（原文件已保留/备份）：${msg}`); },
    };
  }

  // 批次45-B1 成员库装配已上移至 home server 创建之前（45-B2 同步注入）；此处不再重复创建。

  // 45-A1：引导账户三元组来自租户真源（缺省 u1/t1/e1，行为等价；is_admin=true = 本机属主，D6-3 口径不变）
  const mcpBootstrapAccount = {
    ...tenantTriple, is_admin: true as const, scope_project_ids: ['*'],
    kernel_user_id: tenantTriple.user_id,
  };

  // T4（2026-12-04）：hybrid 召回装配——bge-m3 int8 随包模型 + lazy ONNX，失败/缺文件降级单路 hash。
  // 开关默认开（T6 用户拍板）；onFallback 走动作日志，不阻塞 bootstrap。
  const hybridModelDir = app.isPackaged
    ? join(process.resourcesPath, 'models', 'bge-m3-int8')
    : join(__dirname, '..', 'models', 'bge-m3-int8');
  hybridRecall = createHybridRecallOptions({
    modelDir: hybridModelDir,
    enabled: true,
    // 2026-12-05：编码/推理走 worker_threads（同目录 embed-worker.cjs，随 dist-electron 一起 unpacked），
    // 主进程事件循环不再被 ONNX 拖死；dev 未构建该产物时自动回退进程内。
    workerPath: join(__dirname, 'embed-worker.cjs'),
    // 2026-12-05 召回提速：dense 向量按正文持久缓存，命中即跳过推理（单条 ~160-300ms）。
    // 纯派生数据，与主库同目录；删掉该文件只会让下一次召回变慢，不影响任何语义。
    vectorCachePath: join(dirname(DB_PATH), 'dense-vectors.sqlite.db'),
    onFallback: (reason) => { void mlog('hybrid:fallback', { reason }); },
    onStats: (s) => { void mlog('hybrid:embed-stats', s); },
    // A 方案（2026-12-05）：索引句柄交回主进程（reload / ensure / drop 由这里统一驱动）。
    onIndexReady: (idx) => { denseMemIndexRef = idx; },
  });
  const hybrid = hybridRecall;
  await refreshHybridFlags(); // 参数快照里的开关覆盖缺省（缺省开）
  void mlog('bootstrap:hybrid', { assembled: Boolean(hybrid), modelDir: hybridModelDir });
  // S4-4：shadow 反思抽样（参数页 shadow_sample，缺省 0 = 不跑）。只读、只写 reflect_shadow 审计，
  // 不回给用户、不落 reflect_runs、不触发 stale；失败只计数，绝不冒泡到主进程。
  startReflectShadowSweep({
    storage,
    flags: async () => resolveReflectFlags(findParamsSnapshot(await storage.listMemories({}))?.cfg),
    log: (event, data) => { void mlog(event, data); },
    run: async ({ query, project_id, identity, shadow_recall_id }) => {
      const flags = resolveReflectFlags(findParamsSnapshot(await storage.listMemories({}))?.cfg);
      const ma = createMemAgent({
        form: 'desktop',
        account: {
          user_id: identity.user_id ?? '',
          team_id: identity.team_id ?? '',
          enterprise_id: identity.enterprise_id ?? '',
        },
        storage, l0: l0Vault, l0Backup: l0BackupStore,
        llm: new FakeLlmProvider(), vector: new JsVectorBackend(), hybrid,
      });
      await reflectMemory(parseReflectInput({
        query,
        project_id,
        budget: 'low',
        max_tokens: 512,
        write_policy: 'read_only',
        include_derived: false,
      }), {
        recall: (req) => ma.recall({ ...req, client: 'reflect_shadow' }),
        storage,
        provider: () => llmGateway,
        // shadow 不回给用户，金额不是它要回答的问题；缺省单价 → unavailable，不猜
        pricingCnyPerMTok: () => null,
        flags: { ...flags, persistRuns: false, staleSweep: false, writeback: 'off', autoReview: false },
        identity: { ...identity, session_id: shadow_recall_id },
        client: 'reflect_shadow',
        auditAction: 'reflect_shadow',
      });
      return { ok: true };
    },
  });
  // S5-H15：通知 outbox 投递（60s 一次）。未配置地址时只保留 pending 行，不发网络请求。
  const reflectNotifyTimer = setInterval(() => {
    void reflectNotifier.sweep().catch((e) => mlog('reflect-notify:sweep-failed', String((e as Error)?.message ?? e)));
  }, 60_000);
  reflectNotifyTimer.unref?.();
  // S1-1 / S6：reflect_runs TTL 清理（创建时写 expires_at = +30 天）。启动清一次 + 每日一次；
  // 只有真删到记录才写审计/动作日志，0 条不制造噪音；后端没端口时如实跳过。
  const purgeReflectRuns = async (reason: 'startup' | 'daily') => {
    const outcome = await purgeExpiredReflectRuns(storage, Date.now());
    if (!outcome.supported) {
      await mlog('reflect-runs:purge-skip', { reason, cause: 'storage_unsupported' });
      return;
    }
    if (outcome.deleted === 0) return;
    const ts = Date.now();
    try {
      await storage.appendAudit({
        request_id: `reflect_purge_${ts}`, action: 'reflect_run_purge', ts,
        detail: { deleted: outcome.deleted, reason },
      });
    } catch (e) {
      actionLogError('kernel', 'reflect_runs_purge_audit_failed', e);
    }
    actionLog('kernel', 'reflect_runs_purge', { deleted: outcome.deleted, reason });
  };
  void purgeReflectRuns('startup').catch((e) => actionLogError('kernel', 'reflect_runs_purge_failed', e));
  const reflectPurgeTimer = setInterval(() => {
    void purgeReflectRuns('daily').catch((e) => actionLogError('kernel', 'reflect_runs_purge_failed', e));
  }, 86_400_000);
  reflectPurgeTimer.unref?.();
  // A 方案：账本一变更就通知索引（写入/合并/删除都走 storage 的 putMemory / deleteMemory）。
  // 挂在这里而不是内核里：存储层是「账本已落盘」的唯一收口，比逐个写入路径插桩可靠。
  if (denseMemIndexRef && typeof (storage as { attachDenseIndex?: unknown }).attachDenseIndex === 'function') {
    const idx = denseMemIndexRef;
    (storage as unknown as { attachDenseIndex(h: unknown): void }).attachDenseIndex({
      ensure: (mem_id: string, text: string) => idx.ensure(mem_id, text),
      drop: (mem_id: string) => idx.drop(mem_id),
    });
  }
  // A 方案：启动后先把上次预热留在 dense_mem 里的映射装进内存矩阵（不等本轮预热跑完）。
  // 20s 是「不抢 bootstrap」与「首次召回前就绪」的折中；预热在 30s 开始。
  {
    const idxTimer = setTimeout(() => reloadDenseIndex('startup'), 20_000);
    idxTimer.unref?.();
  }
  // 启动空闲期预热（把模型加载 ~2.4s 挪出首次召回）；15s 后执行，不与 bootstrap 抢 CPU。
  if (hybrid?.warm) {
    const warm = hybrid.warm;
    setTimeout(() => {
      try { warm(); void mlog('hybrid:warm', { ok: true }); }
      catch (e) { void mlog('hybrid:warm-error', { reason: String((e as Error)?.message ?? e) }); }
    }, 15_000).unref?.();
  }
  // 进程内召回候选缓存预热（2026-12-06）：list 段每召 ~500ms 来自 48MB doc 读取+解析，
  // 常驻后命中≈0ms。10s 启动空闲期把高频 project 读一次进缓存，首召不再付这笔钱；
  // 失败只降命中率、不改账本（warmListCache 内部异常照常抛到这里的 catch）。
  {
    const cacheTimer = setTimeout(() => {
      const t0 = Date.now();
      void Promise.all([
        storage.warmListCache({ project_id: 'P1' }),
        storage.warmListCache({ project_id: 'P_SYSTEM' }),
      ]).then(([p1, system]) => {
        void mlog('list-cache:warm', { p1, system, ms: Date.now() - t0, ...storage.listCacheStats() });
      }).catch((e) => {
        void mlog('list-cache:warm-error', { reason: String((e as Error)?.message ?? e) });
      });
    }, 10_000);
    cacheTimer.unref?.();
  }
  // P2（2026-12-05）：持久向量全量预热——把每条可召回正文的 bge-m3 向量铺进
  // dense-vectors.sqlite.db，召回只再编码 query（候选全命中缓存）。
  //  - 幂等：命中即跳过，跑两次的第二次 encoded=0（不烧 CPU）。
  //  - 断点续跑：进度只体现为「缓存里有没有这条」，中断后重启自动从缺口继续。
  //  - 低优先级：分页 200 条、每批 8 条、批间让出 200ms；推理在 worker 线程，主进程只读写 sqlite。
  //  - 降级即停：dense 一旦判死（provider 切 hash），写缓存就是给 bge-m3 口径塞 hash 向量。
  // 逃生阀：MAM_DENSE_WARMUP=0 关闭；MAM_DENSE_WARMUP_SLEEP 调批间间隔（毫秒）。
  if (hybrid?.denseWarmup && process.env.MAM_DENSE_WARMUP !== '0') {
    const kit = hybrid.denseWarmup;
    const sleepEnv = Number(process.env.MAM_DENSE_WARMUP_SLEEP ?? '');
    // P2.5：分母取「启动那一刻的可召回条目数」（与预热同一条 WHERE），
    // 拿缓存行数当分母会把进度算过 100%（缓存按唯一正文存，条目数按行计）。
    const initialTotal = storage.countWarmupTexts();
    denseWarmupStatus = { ...EMPTY_WARMUP_STATUS, state: 'pending', total: initialTotal };
    const warmupTimer = setTimeout(() => {
      const startedAt = Date.now();
      // 日志按 30s 节流（700+ 批会把日志写爆），但内存状态按 1s 刷新——进度条要平滑，
      // 这两个节奏是分开的：日志是排查用的，状态是给人看的。
      let lastLogAt = startedAt;
      denseWarmupStatus = {
        ...EMPTY_WARMUP_STATUS, state: 'running', total: initialTotal, started_at: startedAt,
      };
      void mlog('hybrid:warmup-start', { cacheRows: kit.cacheRows(), total: initialTotal });
      void runDenseWarmup({
        loadPage: (after, limit) => Promise.resolve(storage.listWarmupTexts(after, limit)),
        embed: (texts) => kit.embed(texts),
        cache: { get: (t) => kit.get(t), set: (t, v) => kit.set(t, v) },
        // A 方案：每扫到一条就建「mem_id ↔ 正文」映射。缓存命中的行也走这里——
        // 现网 6014 行 dense_vectors 是 P2 只写缓存留下的，没有映射就永远装不进矩阵。
        ...(denseMemIndexRef ? { onIndex: ({ mem_id, content }) => denseMemIndexRef!.ensure(mem_id, content) } : {}),
        ...(Number.isFinite(sleepEnv) && sleepEnv >= 0 ? { sleepMs: sleepEnv } : {}),
        minProgressIntervalMs: 1_000,
        shouldStop: () => !kit.denseAlive(),
        onProgress: (p) => {
          denseWarmupStatus = {
            ...denseWarmupStatus,
            scanned: p.scanned, unique: p.unique, encoded: p.encoded, hits: p.hits,
            failed: p.failed, batches: p.batches, elapsed_ms: p.elapsedMs,
          };
          if (Date.now() - lastLogAt >= 30_000) {
            lastLogAt = Date.now();
            void mlog('hybrid:warmup-progress', p);
          }
        },
      })
        .then((r) => {
          denseWarmupStatus = {
            ...denseWarmupStatus,
            state: r.stopped ? 'error' : 'done',
            scanned: r.scanned, unique: r.unique, encoded: r.encoded, hits: r.hits,
            failed: r.failed, batches: r.batches, elapsed_ms: r.elapsedMs,
            finished_at: Date.now(),
            reason: r.stopped ? (r.reason ?? '预热中途停止') : null,
          };
          void mlog('hybrid:warmup-done', r);
          actionLog('app', 'hybrid:warmup-done', r);
          // A 方案：预热把新映射写进了 dense_mem，矩阵要重装一次才能按 id 扫到它们。
          reloadDenseIndex('warmup-done');
        })
        .catch((e) => {
          const reason = String((e as Error)?.message ?? e);
          denseWarmupStatus = { ...denseWarmupStatus, state: 'error', finished_at: Date.now(), reason };
          void mlog('hybrid:warmup-error', { reason });
          actionLog('app', 'hybrid:warmup-error', { reason }, { level: 'error' });
          // 中途失败也重装：已完成那部分映射仍然有效，不能因为尾巴失败就整轮不用
          reloadDenseIndex('warmup-error');
        });
    }, 30_000);
    warmupTimer.unref?.();
  }

  const { mcp, mcpHttp, webhookSrv } = startAgentBridges({
    storage, l0Vault, l0BackupStore, hybrid, tokenStore, memberStore,
    account: mcpBootstrapAccount, pending: mcpPendingStore, mcpToken,
    getPersonalStore: () => personalStoreRef,
    getSessionStore: () => sessionStore,
    getLlmGateway: () => llmGateway,
    getRecallHard: () => recallHard,
    getTenantTriple: () => tenantTriple,
    reflectNotify: reflectNotifier.enqueue,
    gateRuntime,
    actionLog, mlog,
    userData: USER_DATA,
    trustedOrigins: trustedIpcOrigins,
    ports: { mcp: MCP_PORT, mcpHttp: MCP_HTTP_PORT, webhook: WEBHOOK_PORT },
  });

  const sessionAudit = createSessionAudit({ storage, getTenantTriple: () => tenantTriple, mlog });

  const collector = await createCollectorService({
    userData: USER_DATA,
    libRoot: LIB_PATHS.root,
    collectorCursorFile: COLLECTOR_CURSOR_FILE,
    sessionBackfillCursorFile: SESSION_BACKFILL_CURSOR_FILE,
    storage, vector: collectorVector, sessionStore, tenantTriple,
    l0Vault, l0BackupStore,
    getLlmGateway: () => llmGateway,
    getRefineQueueDir: () => refineQueueDir,
    sessionSummaryProxyOptions,
    appendSessionAudit: sessionAudit.appendSessionAudit,
    gateRuntime,
    actionLog, mlog,
    env: process.env,
    platform: process.platform,
  });
  collectorDrainDaemonPending = collector.drainDaemonPending;
  const { reconciler, buildSources, defaultSessionVisibility } = collector;

  // ── 网页对话导出域（批次165：抽到 ./ipc/webchatIpc.ts，接线与口径不变）────────────
  registerWebchatIpc({
    handleIpc, requireSessionContext, requireAdminContext, requireSession, requireAdmin, l0Fail, actionLog, mlog,
    storage, vector: collectorVector, backupBeforeKernelChange, userData: USER_DATA,
    getChatExportsDir: collector.getChatExportsDir,
    setChatExportsDir: collector.setChatExportsDir,
    pluginChatExportsDir: collector.pluginChatExportsDir,
    chatExportsCfgFile: collector.chatExportsCfgFile,
  });

  registerTraeIpc({
    handleIpc, requireDataUse, requireSessionContext, actionLog, mlog,
    getSessionStore: () => sessionStore,
    getStorage: () => storage,
    getTenantTriple: () => tenantTriple,
    defaultSessionVisibility,
    userData: USER_DATA,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    cwd: process.cwd(),
    env: process.env,
    platform: process.platform,
  });

  // ── 会话域 IPC（批次165：抽到 ./ipc/sessionIpc.ts，接线与口径不变）──────────────
  registerSessionIpc({
    handleIpc, requireSessionContext, requireAdminContext, requireSession, requireDataUse, actionLog, mlog,
    storage, sessionStore, sessionAudit, collector,
    getLlmGateway: () => llmGateway,
    sessionSummaryProxyOptions,
    runSessionRetention,
    isRecollectInFlight: () => ledgerResetIpc.isRecollectInFlight(),
  });

  // ── 批次35：记忆库清空重采（批次164：抽到 ./ipc/ledgerResetIpc.ts，接线与口径不变）──────
  const ledgerResetIpc = registerLedgerResetIpc({
    handleIpc, requireSession, requireAdmin, l0Fail, actionLog, mlog,
    storage, vector: collectorVector, userData: USER_DATA,
    collectorCursorFile: collector.collectorCursorFile,
    backupBeforeKernelChange, reconcileRefineQueueDir, drainDaemonPending: collector.drainDaemonPending,
    buildSources, reconciler,
    getLastApply: collector.getLastApply,
    setCollectorCursor: collector.setCollectorCursor,
    setCollectorSeen: collector.setCollectorSeen,
    maxPerRound: COLLECTOR_MAX_PER_ROUND,
  });

  // 批次36-C：存量按当前质量门重判。与「清空重采」的区别——只删按新口径本不该入库的行，
  // 保留行的正文/向量/采集游标都不动，判定只喂 content_l1，因此不需要 L0 写密钥、不调 LLM。
  handleIpc(IPC.rulesRejudgePreview, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.rulesRejudgePreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      return { ok: true, preview: await scanRowsForRejudge(storage) };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.rulesRejudgeRun, async (_e, confirmText?: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.rulesRejudgeRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    // 二次确认口令：删除不可逆，必须逐字输入 REJUDGE（与整库清空的 RESET 区分开）
    if ((confirmText ?? '').trim().toUpperCase() !== 'REJUDGE') {
      actionLog('kernel', 'rules:rejudge-rejected', { reason: 'confirm_text', user: gate.ctx.user_id });
      return { ok: false, error: '未输入确认口令 REJUDGE，已取消（重判会删行，不可逆）' };
    }
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('rules-rejudge', 'rules:rejudge-backup');
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      actionLog('kernel', 'rules:rejudge-backup-fail', { error: err }, { level: 'error' });
      return { ok: false, error: `重判前备份失败：${err}` };
    }
    try {
      const now = Date.now();
      const report = await rejudgeRows({
        storage, vector: collectorVector, admin_user_id: gate.ctx.user_id,
        request_id: `req_rejudge_${now}`, now, backup_confirmed: true,
      });
      actionLog('kernel', 'rules:rejudge-run', {
        gate_version: report.gate_version, total: report.total, purge: report.purge,
        purged: report.purged, restamped: report.restamped,
        skipped_protected: report.skipped_protected, skipped_no_l1: report.skipped_no_l1,
        with_l0_cipher: report.with_l0_cipher,
        failed: report.failed, dir: backupDir,
      });
      // 批次41-C：重判删掉的行在队列里即成幽灵，按「当前未删行」对账摘除（放行行不动）
      void reconcileRefineQueueDir('rules-rejudge');
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });

  // 批次41-T：存量补齐缺失的 sha256 / 向量。`sha256` 随提交 `843282c`（2026-10-31）才引入，
  // 之前的历史行行上就是空的——本机实测 533 行缺 sha256、1 行缺 embedding。代价是有边界的：
  // 缺向量的行语义召回恒 0 分；缺指纹的行在云端同步的每日全量对账里会被列进 missing（批次42 的前置事实）。
  // **不设逐字口令**：本通道不删行、不改正文、不动层级/version/updated_at，只把两个空字段填上，
  // 与 REJUDGE / RESET / REBUILD（都会删或重造内容）不同类；但批量改写账本前必须先备份这条不变量照守。
  handleIpc(IPC.ledgerFieldsPreview, async (_e, sessionId?: string, fieldsIn?: unknown) => {
    const gate = requireSession(sessionId, IPC.ledgerFieldsPreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    const fields = parseBackfillFields(fieldsIn);
    if (!fields) return { ok: false, error: '回填字段参数非法（只能选 sha256 / embedding / source_excerpt）' };
    try {
      return { ok: true, preview: await scanRowsForBackfill(storage, {}, fields) };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.ledgerFieldsBackfill, async (_e, sessionId?: string, fieldsIn?: unknown) => {
    const gate = requireAdmin(sessionId, IPC.ledgerFieldsBackfill);
    if (!gate.ok) return { ok: false, error: gate.error };
    const fields = parseBackfillFields(fieldsIn);
    if (!fields) return { ok: false, error: '回填字段参数非法（只能选 sha256 / embedding / source_excerpt）' };
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('field-backfill', 'ledger:fields-backup');
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      actionLog('kernel', 'ledger:fields-backup-fail', { error: err }, { level: 'error' });
      return { ok: false, error: `回填前备份失败：${err}` };
    }
    try {
      const now = Date.now();
      const report = await backfillMissingFields({
        storage, vector: collectorVector, admin_user_id: gate.ctx.user_id,
        request_id: `req_fields_${now}`, now, backup_confirmed: true, fields,
      });
      actionLog('kernel', 'ledger:fields-backfill', {
        total: report.total, fillable_rows: report.fillable_rows,
        sha256_filled: report.sha256_filled, embedding_filled: report.embedding_filled,
        source_excerpt_filled: report.source_excerpt_filled, fields: [...fields],
        indexed: report.indexed, protected_rows: report.protected_rows,
        unfillable_sha256: report.unfillable_sha256, unfillable_embedding: report.unfillable_embedding,
        unfillable_source_excerpt: report.unfillable_source_excerpt,
        failed: report.failed, dir: backupDir,
      });
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });

  // 批次42-B：云端同步中枢 sync:* 通道。上行/下行/对账/冲突列表/审计游标需会话；
  // 人工裁决（sync:resolve）需管理员（§42-B 口径：裁决是管理动作）。team_id 由渲染层
  // kernelAccount 传入（45-A1 已归一为 tenant.json 规范真值；主进程校验非空，不校验来源——
  // 信任边界 = 本机渲染层，与 storage:* 通道一致）。
  const syncHubReady = () => syncHub !== null;
  handleIpc(IPC.syncPush, async (_e, mem?: unknown, form?: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncPush);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    if (!mem || typeof mem !== 'object') return { ok: false, error: 'sync:push 需要记忆行对象' };
    try {
      const r = await syncHub!.push(mem as Memory, (typeof form === 'string' ? form : 'desktop') as Form);
      return { ok: true, result: r };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncPull, async (_e, scope?: unknown, since?: unknown, form?: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncPull);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    const sc = (scope ?? {}) as { team_id?: unknown; user_id?: unknown };
    if (typeof sc.team_id !== 'string' || !sc.team_id) return { ok: false, error: 'sync:pull 需要 team_id（渲染层 kernelAccount 规范三元组）' };
    try {
      const r = await syncHub!.pull(
        { team_id: sc.team_id, user_id: typeof sc.user_id === 'string' ? sc.user_id : undefined },
        Number(since) || 0,
        (typeof form === 'string' ? form : 'desktop') as Form,
      );
      return { ok: true, items: r.items, cursor: r.cursor };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncReconcile, async (_e, scope?: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncReconcile);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    const sc = (scope ?? {}) as { team_id?: unknown };
    if (typeof sc.team_id !== 'string' || !sc.team_id) return { ok: false, error: 'sync:reconcile 需要 team_id' };
    try {
      const r = await syncHub!.reconcile({ team_id: sc.team_id });
      return { ok: true, items: r.items, losers: r.losers, missing_local: r.missing_local };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncConflicts, async (_e, teamId?: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncConflicts);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    try {
      const conflicts = await syncHub!.listConflicts(typeof teamId === 'string' && teamId ? teamId : undefined);
      return { ok: true, conflicts };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncResolve, async (_e, conflictId?: unknown, winner?: unknown, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.syncResolve);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    if (typeof conflictId !== 'string' || !conflictId) return { ok: false, error: 'sync:resolve 需要 conflict_id' };
    if (winner !== 'local' && winner !== 'remote' && winner !== 'both') return { ok: false, error: "sync:resolve winner 只能是 'local' | 'remote' | 'both'" };
    try {
      const result = await syncHub!.resolve(conflictId, winner, gate.ctx.user_id);
      if (result.status !== 'resolved') {
        return {
          ok: false, code: 'E_SYNC_STATE',
          error: result.status === 'already_resolved' ? '该冲突已被处理，请刷新队列' : '冲突不存在或已失效，请刷新队列',
        };
      }
      actionLog('kernel', 'sync:resolve', { conflict_id: conflictId, winner, mem_ids: result.mem_ids, by: gate.ctx.user_id });
      return { ok: true, result };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncCursor, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncCursor);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    try { return { ok: true, cursor: await syncHub!.getCursor() }; } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncAuditCount, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncAuditCount);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    try { return { ok: true, count: await syncHub!.auditCount() }; } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncAuditsFrom, async (_e, start?: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncAuditsFrom);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    try {
      const audits = await syncHub!.auditsFrom(Number(start) || 0);
      return { ok: true, audits };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncInfo, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncInfo);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    try { return { ok: true, info: await syncHub!.info() }; } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncAuditsTail, async (_e, limit?: unknown, teamId?: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncAuditsTail);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    try {
      const audits = await syncHub!.auditsTail(
        Number(limit) || 100,
        typeof teamId === 'string' && teamId ? teamId : undefined,
      );
      return { ok: true, audits };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncResolved, async (_e, teamId?: unknown, limit?: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.syncResolved);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    try {
      const conflicts = await syncHub!.listResolved(
        typeof teamId === 'string' && teamId ? teamId : undefined,
        Number(limit) || 20,
      );
      return { ok: true, conflicts };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.syncRebuild, async (_e, teamId?: unknown, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.syncRebuild);
    if (!gate.ok) return { ok: false, code: gate.code ?? 'E_AUTH_SESSION', error: gate.error };
    if (!syncHubReady()) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '同步中枢未就绪（sync-hub 初始化失败，见 actions.log）' };
    if (typeof teamId !== 'string' || !teamId) return { ok: false, error: 'sync:rebuild 需要 team_id' };
    try {
      const deleted = await syncHub!.rebuildMirror(teamId, gate.ctx.user_id);
      actionLog('kernel', 'sync:rebuild', { team_id: teamId, by: gate.ctx.user_id, deleted }, { level: 'warn' });
      return { ok: true, deleted };
    } catch (e) { return l0Fail(e); }
  });

  console.log(`[collector] 会话采集器已创建（§5.1 周期 ${COLLECTOR_INTERVAL_MS / 1000}s，预设 5min）`);
  void mlog('bootstrap:collector-created', { intervalMs: COLLECTOR_INTERVAL_MS });

  // ── 统一周期调度（批次163：抽到 ./scheduleService.ts，接线与口径不变）────────────────
  const scheduleService = createScheduleService({
    storage,
    vector: collectorVector,
    tenantTriple,
    getSyncHub: () => syncHub,
    userData: USER_DATA,
    mlog,
    actionLog,
    runAutoReflectSweep,
  });
  scheduleService.start();

  // 批次43-A：§3.4 每日全量对账调度 —— reconcile(hub, local, {team_id}) 补本地缺的行 +
  // 指纹校验（integrity_issues 只如实报，绝不静默覆盖已有行）。中枢未装配（sync-hub init
  // 失败）时跳过：没有远端可对账，不伪造对账回执。引擎侧 sync_reconcile 审计由 hub 落账。
  const SYNC_RECONCILE_INTERVAL_MS = Number(process.env.MAM_SYNC_RECONCILE_INTERVAL_MS) || 24 * 3600_000;
  const SYNC_RECONCILE_FIRST_DELAY_MS = Number(process.env.MAM_SYNC_RECONCILE_FIRST_DELAY_MS) || 10 * 60_000;
  const runSyncReconcileScheduled = async (why: string): Promise<void> => {
    if (!syncHub) return;
    try {
      const r = await syncReconcileEngine(syncHub, storage, { team_id: tenantTriple.team_id, user_id: tenantTriple.user_id });
      void mlog('sync:reconcile-scheduled', { why, backfilled: r.backfilled, integrity_issues: r.integrity_issues });
      actionLog('kernel', 'sync:reconcile-scheduled', {
        why, backfilled: r.backfilled, integrity_issues: r.integrity_issues,
      }, r.integrity_issues.length > 0 ? { level: 'warn' } : undefined);
    } catch (err) {
      const e = String((err as Error)?.message ?? err);
      void mlog('sync:reconcile-scheduled:error', { why, error: e });
      actionLog('kernel', 'sync:reconcile-scheduled:error', { why, error: e }, { level: 'error' });
    }
  };
  if (process.env.MAM_SYNC_RECONCILE_DISABLED === '1') {
    void mlog('sync:reconcile-scheduler-disabled', { reason: 'MAM_SYNC_RECONCILE_DISABLED=1' });
  } else {
    setTimeout(() => {
      void runSyncReconcileScheduled('first');
      setInterval(() => void runSyncReconcileScheduled('interval'), SYNC_RECONCILE_INTERVAL_MS);
    }, SYNC_RECONCILE_FIRST_DELAY_MS);
    void mlog('bootstrap:sync-reconcile-scheduled', {
      firstDelayMs: SYNC_RECONCILE_FIRST_DELAY_MS, intervalMs: SYNC_RECONCILE_INTERVAL_MS,
      hubReady: syncHub !== null,
    });
  }

  // 首启向导页尚未纳入自绘标题栏（它自己就是独立页面，本轮不改它），因此只在工作台窗口上去掉系统标题栏。
  const wizardFirst = isWizardIncomplete();
  // 批次48 S10：顶部只有壳层自绘的一条标题栏；系统只保留三个窗口按钮覆盖在右侧
  const shellChrome = {
    titleBarStyle: 'hidden' as const,
    titleBarOverlay: {
      ...(nativeTheme.shouldUseDarkColors ? TITLEBAR_DARK : TITLEBAR_LIGHT),
      height: TITLEBAR_HEIGHT,
    },
  };
  // 批次149（BUG-12）：把「建窗口」抽成可重复调用的函数。旧实现把建窗口写死在 bootstrap 里，
  // 而 bootstrap 在 done 态直接 return —— macOS 点 Dock / 关窗后从任务栏唤起时进程活着却永远不再出窗口。
  // 建窗口与「启动内核服务」本来就是两件事：activate 需要的只是前者。
  let noticeShown = false;
  const createMainWindow = (): BrowserWindow => {
    let created: BrowserWindow;
    try {
      created = new BrowserWindow({
        width: 1280,
        height: 860,
        title: '多Agent记忆助手',
        // 阶段 A：开机自启带 --hidden 时不弹窗（只在托盘）；
        // 首启向导例外——该走完的向导必须可见，不能藏在托盘里让人以为没启动。
        show: wizardFirst ? true : !hiddenLaunch,
        ...(wizardFirst ? {} : shellChrome),
        webPreferences: {
          preload: join(__dirname, 'preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          // 批次49 P1-8：渲染层不需要 Node 全局；preload 已打包为 CJS，仅用 contextBridge/ipcRenderer。
          // 开启 Chromium 沙箱后，即使渲染进程被 XSS 攻破也无法直接触达 Node/系统 API。
          sandbox: true,
        },
      });
    } catch (e) {
      // 批次41-E（P1-6）：主窗口创建失败不能再静默 return——否则进程存活并持有单实例锁，
      // 用户表现为「双击没反应」，只能杀进程恢复。这里显式报错并退出。
      const winFailMsg = String((e as Error)?.message ?? e);
      void mlog('bootstrap:window-failed', winFailMsg);
      // 补一条动作日志（此前只进 main.log，动作日志查不到）——只带原因与日志路径，不带窗口内容
      actionLog('app', 'bootstrap:window-failed', { error: winFailMsg, logPath: MAIN_LOG }, { level: 'error' });
      dialog.showErrorBox(
        '主窗口创建失败',
        `应用启动失败，无法创建主窗口，正在退出。\n原因：${winFailMsg}\n日志：${MAIN_LOG}`,
      );
      // 批次149（BUG-11）：这里绝不能再 `app.quit(); return;`——那会让 bootPhase 停在 'starting'：
      // shouldRunBootstrap('starting')=false → onReentry 返回 'return' → 之后任何 activate 都静默什么都不做，
      // P2-01「绝不静默」的失败出口在这条提前返回上失效（若 app.quit 又被 before-quit 的 drain 拦住，
      // 进程就成了无窗口僵尸）。改为 throw，交给唯一的失败出口 reportBootFailure（置 failed + 落日志 + exit）。
      throw new Error(`主窗口创建失败：${winFailMsg}`);
    }
    const win = created;

    // 阶段 A：关窗=收进托盘（除非正在退出）。
    // 关键：「隐藏」必须走 preventDefault 让窗口对象继续活着——否则后台服务随窗口一起停，
    // 托盘常驻就是个空壳（这正是本阶段最容易写错的一处）。
    win.on('close', (event) => {
      const action = resolveCloseAction({ quitting, keepInTray: currentShellSettings().keepInTray });
      if (action === 'close') return;
      event.preventDefault();
      win.hide();
      void mlog('app:window-hidden', {});
      notifyHiddenOnce();
    });
    // 托盘与自启：联动口径见 updateShellSettings（无托盘就不写自启，避免开机后打不开）
    if (currentShellSettings().keepInTray) ensureTray();
    applyAutoStart(currentShellSettings().autoStart);

    win.webContents.setWindowOpenHandler(({ url }) => {
      // 仅本机页面允许开新窗口并注入 preload；来源必须是精确受信 origin，外部 URL 交给系统浏览器
      if (isTrustedUrl(url)) {
        const child = new BrowserWindow({
          width: 1280,
          height: 860,
          title: '记忆助手',
          webPreferences: {
            preload: join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        void child.loadURL(url);
        return { action: 'deny' };
      }
      void openExternalGuarded(url, win);
      return { action: 'deny' };
    });

    // 顶部默认菜单删除后：应用内快捷键由主进程统一捕获，再交给壳层渲染层执行动作。
    // 这样焦点落在中心区 iframe 页面里时，F5/F9/F1/Ctrl+F/K/B/`/1..8 也不会因壳层收不到 keydown 而失效。
    // 复制/粘贴/全选不在此拦截，仍由 Chromium 原生编辑命令处理。
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.alt) return;
      const key = input.key.toLowerCase();
      let action: ShellShortcut | null = null;
      // v5-BC：Ctrl+Shift+I 折叠/展开属性检查器（唯一放行的 Shift 组合；其余带 Shift 的按键不拦截）
      if ((input.control || input.meta) && input.shift && key === 'i') action = 'inspector';
      else if (input.shift) return;
      else if (key === 'f5') action = 'refresh';
      else if (key === 'f9') action = 'security';
      else if (key === 'f1') action = 'help';
      else if ((input.control || input.meta) && (key === 'f' || key === 'k')) action = 'search';
      // v5 快捷键表：Ctrl+` 底部面板 / Ctrl+B 功能导航 / Ctrl+1..8 快速切换视图
      else if ((input.control || input.meta) && (key === '`' || key === '~')) action = 'dock';
      else if ((input.control || input.meta) && key === 'b') action = 'nav';
      else if ((input.control || input.meta) && key >= '1' && key <= '8') action = `quick${key}` as ShellShortcut;
      if (!action) return;
      event.preventDefault();
      win.webContents.send(SHELL_SHORTCUT_CHANNEL, action);
    });

    // 显式传端口：?backend= 供 mirrorClient 走 home server，?agentBackend= 供 useBackendMirror 走 agentOnboard server
    // 批次37-B：首启向导没走完（两库位置 / L0 管理密码 / 恢复卡导出）就先进 setup.html。
    // 门禁判据在主进程（指针里的 setupDone），页面只是载体——绕过页面也进不了数据面，各条 IPC 各有闸门。
    // （wizardFirst 在创建窗口前已算好：决定是否启用自绘标题栏。）
    // 仅在首次建窗时记一条：重建窗口（BUG-12 activate 路径）不该重复刷这条启动日志。
    if (!noticeShown) {
      actionLog('dataRoot', wizardFirst ? 'setup:wizard-open' : 'setup:wizard-skipped', {
        ledgerDir: LIB_PATHS.ledgerDir, l0Dir: LIB_PATHS.l0Dir,
      });
    }
    void win.loadURL(mainWindowUrl(staticPort, wizardFirst));
    // 首屏事件循环空出来后再跑非关键后台任务（补炼回填等），避免和状态栏/首页首次读数抢主线程。
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        const tasks = afterFirstPaint.splice(0);
        for (const run of tasks) run();
      }, 400);
    });

    // 隔离提示只弹一次：重建窗口时不该再打扰用户一遍。
    if (corruptNotice && !noticeShown) {
      noticeShown = true;
      const detail = [
        `损坏文件：${corruptNotice.db_path}`,
        `备份位置：${corruptNotice.backup_path ?? '备份失败（请保留原文件排查）'}`,
        `检测时间：${corruptNotice.ts}`,
        `错误：${corruptNotice.error}`,
      ].join('\n');
      win.webContents.once('did-finish-load', () => {
        void dialog.showMessageBox(win, {
          type: 'warning',
          title: '本地记忆库曾被隔离',
          message: '上次启动检测到本地记忆库损坏，已隔离损坏文件并新建空库。',
          detail,
          buttons: ['知道了'],
        });
      });
    }
    return win;
  };
  const win: BrowserWindow = createMainWindow();

  // 跨 Agent 共享：IPC（权限由主进程会话判定）+ 启动增量对齐（延迟 3s，避开启动峰值）
  handleIpc(IPC.shareInvoke, async (_e, op: unknown, payload?: unknown, sid?: string) =>
    runShareIpc({
      root: USER_DATA,
      storage,
      getSessionContext: (s) => homeServerRef?.getSessionContext(s ?? undefined) ?? null,
      write: async (input) => {
        const r = await coreWrite(
          { content: input.content, category: input.category, project_id: input.project_id, source_agent: 'share' },
          {
            storage,
            vector: new JsVectorBackend(),
            account: mcpBootstrapAccount,
            request_id: `req_share_${Date.now()}`,
            now: Date.now(),
            l0: l0Vault,
            l0Backup: l0BackupStore,
            ...gateRuntime(),
          },
        );
        return { mem_id: r.mem_id };
      },
      personal: async () => {
        const store = personalStoreRef;
        if (!store) return [];
        const rows = await store.list(mcpBootstrapAccount.user_id);
        return rows.map((r) => ({
          id: r.id,
          content: r.content,
          state: r.state,
          ...(typeof (r as unknown as { scope?: unknown }).scope === 'string'
            ? { scope: (r as unknown as { scope: string }).scope }
            : {}),
        }));
      },
      sessions: async () => {
        const store = sessionStore;
        if (!store) return [];
        const page = store.listSessions({ limit: 60 });
        const out: ShareSessionSource[] = [];
        for (const s of page.items) {
          let summary: ShareSessionSource['summary'] = null;
          if (s.summary_json) {
            try {
              const raw = JSON.parse(s.summary_json) as ShareSessionSource['summary'];
              summary = raw ? { goal: raw.goal, decisions: raw.decisions, pitfalls: raw.pitfalls, next_actions: raw.next_actions } : null;
            } catch {
              summary = null;
            }
          }
          out.push({
            session_id: s.session_id,
            project_id: s.project_id,
            title: s.title,
            visibility: s.visibility,
            last_activity_at: s.last_activity_at,
            summary,
          });
        }
        return out;
      },
      openPath: (p) => shell.openPath(p),
      log: (action, detail) => actionLog('kernel', action, detail),
    }, String(op ?? ''), (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>, sid ?? null),
  );

  setTimeout(() => {
    const cfg = loadShareConfig(USER_DATA).config;
    if (!cfg.enabled || cfg.auto_export === 'off') return;
    void exportShare({ root: USER_DATA, storage, account: mcpBootstrapAccount, config: cfg }, { mode: 'incremental' })
      .then((r) => {
        if (!r.ok) actionLog('kernel', 'share:auto-export-failed', { code: r.error?.code, message: r.error?.message }, { level: 'warn' });
      })
      .catch((e) => actionLog('kernel', 'share:auto-export-failed', { error: String((e as Error)?.message ?? e) }, { level: 'warn' }));
  }, 3000).unref?.();

  // 所有 IPC 注册完毕（含 share:invoke）：preload 声明了但没注册的 channel = 渲染层死桥；宁可启动失败也不静默。
  // 单向广播通道（BROADCAST_CHANNELS，如 storage:audit-tick）只 send 不 handle，按单一真源豁免。
  const missing = missingChannels(registeredIpcChannels)
    .filter((c) => !BROADCAST_CHANNELS.includes(c));
  if (missing.length > 0) throw new Error(`IPC 注册缺失: ${missing.join(', ')}`);

  // 首扫自带 10s 延迟（startFirstScan 内部 setTimeout），不依赖窗口事件，避免事件名写错导致永不触发
  collector.startFirstScan();
  bootPhase = nextPhase(bootPhase, 'ok'); // P2-01：只有完整跑完才进入 done，失败态可被 activate 检出
  void mlog('bootstrap:done');


  const shutdown = () => shutdownKernelServices({ storage, home, agentOnboard, recallHard, mcp, mcpHttp, webhookSrv, reconciler });
  requestKernelShutdown = shutdown;
  // 批次149（BUG-12）：`closed` 只在**窗口真的被销毁**时触发（收进托盘走 preventDefault + hide，不触发）。
  // 真销毁意味着用户/系统确实要收尾：关服务，并清掉重建入口——此后 activate 必须重新 bootstrap
  // （内核服务已停，光重建窗口会得到一个全是死桥的界面）。
  win.on('closed', () => {
    recreateMainWindow = null;
    void shutdown();
  });
  // 重建入口（BUG-12）：activate 在「进程还活着、内核服务仍在跑、但窗口已被销毁」时调它，
  // 只重建窗口、不重启内核。旧实现没有这条路径，activate 只能走 bootstrap，
  // 而 bootstrap 在 done 态直接 return → macOS 点 Dock / 关闭后再唤起时永远不出窗口。
  recreateMainWindow = () => {
    createMainWindow();
    actionLog('app', 'window-recreated', { why: 'activate' });
  };
}



// ── 阶段 A：托盘常驻 + 开机自启（2026-11-18） ────────────────────────────────
// 为什么必须做：不做这层，后台采集只成立在「app 恰好开着」时——关窗即退出（见下方
// window-all-closed）、且全库无开机自启。判据全部下沉 appShell.ts（纯函数可单测），
// 这里只做 electron 接线（Tray / setLoginItemSettings），避免判据两份漂移。
let trayRef: Tray | null = null;
/** 托盘「退出」/系统退出置真：此时关窗必须放行，否则进程永远退不掉 */
let quitting = false;
let shellSettings: ShellSettings | null = null;
let hiddenBalloonShown = false;
const hiddenLaunch = isHiddenLaunch(process.argv);

/** 托盘图标：打包态取 extraResources 的 icon.png；开发态回仓库 build-resources */
function trayIconPath(): string {
  const packed = join(process.resourcesPath ?? '', 'icon.png');
  if (existsSync(packed)) return packed;
  return join(__dirname, '..', 'build-resources', 'icon.png');
}

function currentShellSettings(): ShellSettings {
  if (!shellSettings) shellSettings = readShellSettings(app.getPath('userData'));
  return shellSettings;
}

/**
 * 仅在打包态写登录项。
 * 开发态 app.isPackaged=false 时写注册表会把 electron.exe 注册成开机启动——污染用户环境且无从解释。
 */
function applyAutoStart(on: boolean): void {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    app.setLoginItemSettings({ openAtLogin: on, args: loginItemArgs() });
    void mlog('app:autostart', { openAtLogin: on, args: loginItemArgs() });
  } catch (e) {
    void mlog('app:autostart-fail', { on, error: String((e as Error)?.message ?? e) });
  }
}

function showMainWindow(): void {
  // 批次149（BUG-12）：没有窗口时优先走「只重建窗口」，别退化成 bootstrap（done 态会直接 return）。
  if (recreateMainWindow) {
    const existing = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return;
    }
    try {
      recreateMainWindow();
    } catch (e) {
      reportBootFailure(e);
    }
    return;
  }
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
  if (!win) { void bootstrap(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateShellSettings(patch: Partial<ShellSettings>): void {
  // 联动约束（无托盘就不写自启）在 appShell.writeShellSettings 里统一收敛，这里不再重复一套判据
  const next = writeShellSettings(app.getPath('userData'), { ...currentShellSettings(), ...patch });
  shellSettings = next;
  applyAutoStart(next.autoStart);
  if (next.keepInTray) ensureTray();
  else if (trayRef) { trayRef.destroy(); trayRef = null; }
  if (trayRef) trayRef.setContextMenu(buildTrayMenu());
  actionLog('app', 'shell:settings', { keepInTray: next.keepInTray, autoStart: next.autoStart });
}

/** 壳层状态真值：`applied` 是系统里**真有没有**登录项，不是配置里写的意图 */
function appShellStateView(): {
  ok: true; keepInTray: boolean; autoStart: boolean; platform: string;
  applied: boolean | null; trayActive: boolean; autostartNote: string;
} {
  const cur = currentShellSettings();
  let applied: boolean | null = null;
  let autostartNote = '';
  if (process.platform !== 'win32') {
    autostartNote = '当前系统不支持开机自启设置（本功能仅 Windows）';
  } else if (!app.isPackaged) {
    autostartNote = '开发态不写系统登录项：打包装机后才会真正生效（此处显示的是配置意图）';
  } else {
    try {
      applied = app.getLoginItemSettings({ args: loginItemArgs() }).openAtLogin;
    } catch {
      applied = null;
      autostartNote = '读取系统登录项失败：无法确认是否已生效';
    }
  }
  return {
    ok: true,
    keepInTray: cur.keepInTray,
    autoStart: cur.autoStart,
    platform: process.platform,
    applied,
    trayActive: trayRef !== null,
    autostartNote,
  };
}

function buildTrayMenu(): Menu {
  const cur = currentShellSettings();
  return Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => showMainWindow() },
    { type: 'separator' },
    {
      label: '关窗后留在托盘（后台继续跑）',
      type: 'checkbox',
      checked: cur.keepInTray,
      click: (item) => updateShellSettings({ keepInTray: item.checked }),
    },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: cur.autoStart,
      click: (item) => updateShellSettings({ autoStart: item.checked }),
    },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]);
}

function ensureTray(): void {
  if (trayRef) return;
  let icon = nativeImage.createFromPath(trayIconPath());
  if (icon.isEmpty()) {
    void mlog('app:tray-icon-missing', { path: trayIconPath() });
    icon = nativeImage.createEmpty();
  } else {
    icon = icon.resize({ width: 16, height: 16 });
  }
  trayRef = new Tray(icon);
  trayRef.setToolTip('多Agent记忆助手：后台运行中');
  trayRef.setContextMenu(buildTrayMenu());
  trayRef.on('click', () => showMainWindow());
  void mlog('app:tray-created', {});
}

/** 首次收进托盘时提示一次：否则用户以为进程已退出（气泡失败不影响关窗路径） */
function notifyHiddenOnce(): void {
  if (hiddenBalloonShown || !trayRef || process.platform !== 'win32') return;
  hiddenBalloonShown = true;
  try {
    trayRef.displayBalloon({
      title: '仍在后台运行',
      content: '窗口已收进托盘，后台服务继续。要彻底退出请用托盘菜单里的「退出」。',
    });
  } catch { /* 气泡不可用不是错误 */ }
}

// 顶层注册：exe 正常启动时 require("electron") 返回主进程完整对象（app 一定可用）。
// 保留 app 判空：若 main.cjs 被误用普通 Node 加载（shim 环境，app 为 undefined），
// 直接记日志并退出，避免静默卡死成"打不开"。
// 单实例：第二个实例直接退出并唤起已有窗口（避免两个进程抢同一端口/同一账本文件）
// ── §11 单实例与窗口生命周期 ────────────────────────────────────────────────
const gotSingleInstanceLock = app?.requestSingleInstanceLock ? app.requestSingleInstanceLock() : true;
if (app && !gotSingleInstanceLock) {
  app.quit();
}

if (app && gotSingleInstanceLock) {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
  // 未捕获异常/未处理拒绝由顶部 process.on 统一记录（app 上没有同名事件，别写 app.on）
  // L0 安全钩子（§4.4.3/§4.4.4）：退出清空内存密钥；锁屏/休眠在 whenReady 内注册（powerMonitor 需 app ready）
  app.on('before-quit', (event) => {
    // 阶段 A：一旦进入退出流程，关窗拦截必须让路（否则 app.quit() 会被 close 拦截吞掉）。
    quitting = true;
    // 窗口可能已先关闭并启动统一 shutdown；等待同一个 promise，避免提前退出或重复并发关闭。
    event.preventDefault();
    void (async () => {
      try {
        const shutdown = requestKernelShutdown;
        if (shutdown) {
          await Promise.race([shutdown(), new Promise((resolve) => setTimeout(resolve, 6000))]);
        } else {
          await Promise.race([
            Promise.allSettled([l0VaultRef?.onExit(), syncHub?.close()]),
            new Promise((resolve) => setTimeout(resolve, 3000)),
          ]);
        }
      } catch (e) {
        actionLogError('app', 'before-quit:drain-error', e);
      } finally {
        // 防止 shutdown 异常或 app.exit 触发的二次 before-quit 再次进入等待。
        requestKernelShutdown = null;
        app.exit(0);
      }
    })();
  });
  app.on('browser-window-created', (_e, win) => {
    win.webContents.on('did-fail-load', (_e, code, desc, url) => console.error('[fail-load]', code, desc, url));
    win.webContents.on('render-process-gone', (_e, d) => console.error('[gone]', JSON.stringify(d)));
    // 导航闸门：只允许留在本机页面；外部 http(s) 交给系统浏览器，其余一律拦截。
    // 网页采集窗例外（persist:webchat-*）：它们本来就要浏览外部站点；若也套用此闸门，
    // DeepSeek 扫码确认后的回调导航会被 preventDefault + openExternal 丢给 QQ浏览器，
    // Electron 登录窗就永远停在「扫码成功」页（2026-11-19 真机根因）。
    if (!isWebchatStoragePath(win.webContents.session.storagePath)) {
      win.webContents.on('will-navigate', (event, url) => {
        if (isTrustedUrl(url)) return;
        event.preventDefault();
        void openExternalGuarded(url, win);
      });
    }
    win.on('closed', () => console.error('[window-closed]'));
  });
} else if (!app) {
  console.error('[main] require("electron") 返回的对象没有 app（shim 环境）— 请在 Electron 主进程中运行 main.cjs');
}
// P2-01：启动失败统一出口。记录 bootError/bootPhase（供 activate 重入时检出并显式报错），
// 再走 handleBootFailure（日志+弹窗+exit）。whenReady 与 activate 共用同一条。
function reportBootFailure(err: unknown): void {
  bootError = err;
  bootPhase = nextPhase(bootPhase, 'error');
  handleBootFailure(err, {
    log: (e) => {
      console.error('[electron] bootstrap failed', e);
      void mlog('bootstrap:fatal', String(e));
    },
    showError: (title, message) => dialog.showErrorBox(title, message),
    exit: (code) => app.exit(code),
  });
}

if (app?.whenReady && gotSingleInstanceLock) {
  // 单点失败出口：日志 + 弹窗 + 退出（旧实现双 catch 串联，第二层永远不可达 → 无窗口僵尸进程）
  app.whenReady().then(async () => {
    // 批次48 S10：删除 Electron 默认应用菜单（File/Edit/View/Window 那条）。
    // 不再自建中文菜单顶替：顶部只保留壳层自绘的一条标题栏与 Ribbon。
    // 复制/粘贴/全选仍由 Chromium 原生编辑命令处理；F5/Ctrl+F/Ctrl+K/F1/F9 由壳层渲染层接管。
    Menu.setApplicationMenu(null);
    // 锁屏/休眠立即清空 L0 查阅会话与写密钥并作废 active grants（§4.4.3；两者互不替代 §4.4.4）
    powerMonitor.on('lock-screen', () => { void l0VaultRef?.onSecurityLock('screen_lock').catch(() => undefined); });
    powerMonitor.on('suspend', () => { void l0VaultRef?.onSecurityLock('suspend').catch(() => undefined); });
    if (!(await prepareDataRoot())) return;
    await bootstrap();
  }).catch(reportBootFailure);
}

app?.on?.('window-all-closed', () => {
  if (process.platform === 'darwin') return;
  // 阶段 A：常驻开启时不退出（进程要留着跑后台采集/本机服务）。
  // 保底判断：托盘真的在才算数——托盘没建起来却拒绝退出，会变成「关不掉的幽灵进程」。
  if (shellSettings?.keepInTray && trayRef) return;
  void app?.quit?.();
});

app?.on?.('activate', () => {
  if (!gotSingleInstanceLock) return;
  if (BrowserWindow.getAllWindows().length > 0) return;
  // 批次149（BUG-12）：有重建入口就只重建窗口（内核服务仍在跑）。
  // 旧实现无条件调 bootstrap()，而它在 done 态直接 return → 进程活着但窗口永远不再出现，
  // 即使起来也因内核已关停而全是死桥（macOS 点 Dock / 关闭后再唤起即复现）。
  if (recreateMainWindow) {
    try {
      recreateMainWindow();
      return;
    } catch (e) {
      // 重建失败（含建窗失败）走统一失败出口，绝不静默
      reportBootFailure(e);
      return;
    }
  }
  // P2-01：旧版 void bootstrap() 既无 catch，失败态重入又被 bootStarted 静默吞掉。
  // bootstrap() 在 failed 态会把首次错误抛出 → 这里接住并走统一失败出口，绝不静默。
  void bootstrap().catch(reportBootFailure);
});
