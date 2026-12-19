import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, safeStorage, session, shell, Tray } from 'electron';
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
import { FileL0BlobStore, shouldRetryL0AfterCorrupt, type L0Blob } from '../core/memagent/l0Store.ts';
import {
  BACKUP_PREFIX, backupTargetDir, backupTargetDirs, kindOfBackupName, planBackupFiles, selectBackupsToDelete, sortBackupsNewestFirst,
  type BackupKind,
} from './backupFiles.ts';
import { validateAuditRecord as sharedValidateAuditRecord } from '../shared/auditShape.ts';
import { memoryVisibleToSession, projectVisibleToSession } from '../shared/memoryOwnership.ts';
import { authorizeStorageMutation } from '../shared/storageMutationAuth.ts';
import { classifyExternalLink } from '../shared/externalLink.ts';
import { scanHost } from './hostScan.ts';
import { type BootPhase, shouldRunBootstrap, onReentry, nextPhase } from './bootState.ts';
import { IPC, BROADCAST_CHANNELS, missingChannels, handleBootFailure, SHELL_SHORTCUT_CHANNEL, type ShellShortcut } from './ipcChannels.ts';
import { broadcastAuditTick } from './auditTick.ts';
import { initAgentProbe, getMonitorStats } from './agentProbe.ts';
import { sampleSystemUsage } from './systemUsage.ts';
import { createStorageReadWriteHandlers } from './storageIpc.ts';
import { checkDataUse } from './dataUseGate.ts';
import { initActionLog, actionLog, actionLogError, tailActionLog } from './actionLog.ts';
import type { TenantContext } from '../types/home.ts';
import {
  DATA_ROOT_POINTER_VERSION, LEDGER_FILE_NAME, L0_FILE_NAME, L0_KEYRING_FILE_NAME,
  adoptLibraryDirIntoPlace, clearDataRootMigrateFrom, dataRootPointerPath, defaultDataRoot, detectDataRoots, ensureDirWritable,
  hasAnyData, hasLibraryDirs, isSetupComplete, libraryFileState, migrateDataRoot, migrateLegacyLibraryDir, readDataRootPointer, resolveLibraryPaths,
  samePath, summarizeDataDir, validateDataRootPath, wizardRequired, writeDataRootPointer,
  type DataRootMigration, type DataRootPointer, type DataRootSummary, type LegacyLibraryMigrateReport, type LibraryPaths,
} from './dataRoot.ts';
import { classifiedPath, classifiedDir, libraryDir } from '../shared/dataLayout.ts';
import {
  isHiddenLaunch, loginItemArgs, parseShellPatch, readShellSettings, resolveCloseAction,
  writeShellSettings, type ShellSettings,
} from './appShell.ts';
import { resolveWebchatExtensionDir } from './webchatExtensionPath.ts';
import { ensureStableExtensionDir } from './webchatExtensionCopy.ts';
import { createWebchatIngestServer, newWebchatIngestToken, writeWebchatRuntime } from './webchatIngest.ts';
import { createWebchatAutoCollector, type WebchatAutoCollector } from './webchatAutoCollect.ts';
import { parseAutoPatch } from './webchatAutoConfig.ts';
import { isWebchatStoragePath } from './webchatWindow.ts';
import { detectChatExportsDirs, samePath as sameFsPath, siteExportStats } from './chatExportsLocations.ts';
import { formatAuditReport, resolveAuditDir, runAudit } from '../core/memagent/webchatAuditStore.ts';
import {
  buildExtensionPageActivationScript, extensionPageActivation, resolveBrowserExecutable, type SupportedBrowser,
} from './browserLaunch.ts';
import { AUDIT_FILE_NAME } from '../core/memagent/auditLog.ts';
import { detectLocalAgents, hostAgentConfig } from './agentDetect.ts';
import { applyRecallEvidence, enableMcpClient, inheritedHostOf, readStoredToken, scanMcpClients, setAutoMcpSpecs, snippetForClient, wireMcpClient } from './mcpClients.ts';
import { buildAutoMcpSpecs, genericUserDirs, sanitizeGenericAgents } from './mcpSniff.ts';
import { resolveRecallCardSource } from './dshProfile.ts';
import { attachLiveProbe } from './mcpProbe.ts';
import { probeRunningClients } from './clientProcess.ts';
import {
  applyProbeResult, applyProxyAccounting, LLM_PRESETS, llmEngineViews, loadLlmConfig, loadLlmGateway, loadLlmKeys, mergeLlmConfig,
  normalizeLlmCallOptions, saveLlmConfig, saveLlmKey, testEngine, type LlmConfigPatch, type LlmGatewayConfig, type LlmGatewayProvider,
} from './llmGateway.ts';
import { BILLING_TTL_MS, LlmBillingService } from './llmBilling.ts';
import { UNSET_MANUAL_BILLING } from '../shared/billing.ts';
import { createServer as httpCreateServer } from 'node:http';
import { runMcpServer } from '../core/memagent/mcp.ts';
import { runMcpHttpServer } from '../core/memagent/mcpHttp.ts';
// 钩子状态文件名：MCP 的 recall_hook_status 要读与钩子写入的同一个文件，不能各处写字面量。
import { HOOK_STATUS_FILE } from '../core/memagent/recallHook.ts';
import { RecallHardController } from './recallHard.ts';
import { ensureStableHookScript } from './recallHookScript.ts';
// 原子任务24B：宿主钩子自动注入（默认关闭，配置 host_hook_autoinject 显式开启）
import { runHostHookAutoInject } from './runHostHookAutoInject.ts';
// stdio 桥接脚本（2026-11-18）：写到引导指针同目录，客户端配置只留启动命令 → 令牌轮换零维护
import { ensureMcpBridgeScript } from './mcpBridgeScript.ts';
// 端点常量与客户端配方同一真源（stdio 启动命令里的端点不许另写字面量）
import { MCP_ENDPOINT } from '../agentOnboard/mcpClients.ts';
import { memberForbiddenFields, parseRecallHardPatch } from '../shared/recallHardConfig.ts';
import { MemoryPendingStore, PendingWrites, type PendingFlushResult, type PendingIdentity, type PendingStore } from '../core/memagent/pendingWrites.ts';
import { summarizePendingWrites } from '../shared/pendingWritesView.ts';
import { ensureSharedProject } from '../core/memagent/mcpRecall.ts';
import { FileTokenStore, type TokenStorePort } from '../core/memagent/tokenStore.ts';
import { FileMemberStore } from '../core/memagent/memberStore.ts';
import { loadOrCreateTenant, readTenantFile, writeTenant } from './tenantSource.ts';
import { loadOwnerBindings, writeOwnerBindings, normalizeOwnerBindingsInput } from './ownerBindings.ts';
import { DEFAULT_TENANT, type TenantTriple } from '../shared/tenantDefaults.ts';
import { PgSyncHub } from '../core/memagent/pgSyncHub.ts';
import { reconcile as syncReconcileEngine } from '../core/memagent/sync.ts';
import { createWebhook, HashIndex } from '../core/memagent/webhook.ts';
import { createWebhookHttpServer } from './webhookServer.ts';
import type { AuditAction, Category, Form, Memory } from '../core/memagent/types.ts';
import {
  agentSessionInventory, buildAgentCoverage,
  createReconciler, applyScanToStore, defaultAgentSources, scanSessionLogs, webchatExportSource,
  type CollectorCursor, type ScanResult,
} from '../core/memagent/sessionCollector.ts';
import { importTraeSessions } from '../core/memagent/traeImport.ts';
import { planTraeAutoRun, type TraeAutoState } from '../core/memagent/traeAutoPlan.ts';
import { DAEMON_DIR_NAME, drainCollectPending, PENDING_DIR_NAME } from '../core/memagent/collectDaemon.ts';
import { SessionStore } from '../core/memagent/sessionStore.ts';
import { storageForAccount } from '../core/memagent/mcpAccountStorage.ts';
import { summarizeSession, summarizeStaleSessions } from '../core/memagent/sessionSummary.ts';
import { buildHandoffPack } from '../core/memagent/sessionHandoff.ts';
import { buildTakeoverCommand } from '../core/memagent/takeoverCommand.ts';
import { exportSessionPack, importSessionPack } from '../core/memagent/sessionTransfer.ts';
import { sessionInAccountScope, sessionTurnsReadable, type ScopeAccount } from '../core/memagent/mcpAuth.ts';
import {
  isSessionStatus, isSessionVisibility, resolveDefaultSessionVisibility,
  SESSION_RETENTION_DEFAULTS, type SessionRecord,
} from '../core/memagent/sessionTypes.ts';
import { createFilePendingCodec } from '../core/memagent/pendingCrypto.ts';
import { FilePendingStore } from '../core/memagent/pendingStoreFile.ts';
import { coreWrite } from '../core/memagent/memories.ts';
import { runShareIpc } from './shareIpc.ts';
import { exportShare } from '../core/memagent/share/index.ts';
import { loadShareConfig } from '../core/memagent/share/config.ts';
import type { ShareSessionSource } from '../core/memagent/share/types.ts';
import { checkL0ToL1Quality, type ModelGateConfig } from '../core/memagent/qualityGate.ts';
import type { ModelJudgeOptions } from '../core/memagent/modelGate.ts';
import {
  QUALITY_GATE_CONFIG_FILE, DEFAULT_QUALITY_GATE_CONFIG, normalizeQualityGateConfig,
  type QualityGateConfig,
} from '../shared/qualityGateConfig.ts';
import { L0Vault } from '../core/memagent/l0vault.ts';
import { demoteStubLayers, scanStubLayers } from '../core/memagent/legacyLayers.ts';
import { purgeLedger, scanLedgerForReset } from '../core/memagent/ledgerReset.ts';
import { purgeWebchatExports, selectWebchatExportMemories } from '../core/memagent/webchatPurge.ts';
import { rejudgeRows, scanRowsForRejudge } from '../core/memagent/rejudge.ts';
import { backfillMissingFields, scanRowsForBackfill, parseBackfillFields } from '../core/memagent/fieldBackfill.ts';
import { normalizeTenantFields, scanRowsForTenantNormalize } from '../core/memagent/tenantNormalize.ts';
import { scanLedgerForSplit, splitLedger } from '../core/memagent/l0Split.ts';
import { makeL0Reader, rebuildLayersFromL0, scanRowsForRebuild } from '../core/memagent/rebuild.ts';
import { buildRecoveryCard, formatRecoveryCode } from '../core/memagent/l0Recovery.ts';
import {
  REFINE_QUEUE_FILE, REFINE_MAX_ROWS_PER_DAY, enqueueRows, loadRefineQueue, nextPending,
  reconcileAndPersistRefineQueue, reconcileRefineQueue, removeRefineQueueRowAndPersist,
  refineRowLayers, refineRetryLeft, retryFailed, saveRefineQueue, setRefineCap, settleRowOutcome, summarizeRefineQueue,
  mergeRefineOutcomeAfterAwait,
} from '../core/memagent/refineQueue.ts';
import { MemAgentError } from '../core/memagent/errors.ts';
import { cleanupTempFiles, createHomeLockStore, createL0KeyringStore } from './l0KeyringStore.ts';
import { decryptLedgerEnvelope, visibleL0Envelopes } from './l0LedgerAccess.ts';
import { listAuditArchiveSources } from './auditArchiveBackup.ts';
import type { L0GrantReq, L0UnlockReq } from '../core/memagent/types.ts';
import { runForgettingCycle, archiveAgedMemories } from '../core/memagent/forgetting.ts';
// ECHO-LOOP v2（E2）：decay 任务先跑一轮 utility 投影（active 才把提示交给层迁移）
import { refreshUtilityProjection } from '../core/memagent/echoUtility.ts';
// ECHO-LOOP v2（E5）：睡眠闭环（回执补偿 / 效用重算 / T1 合并归档 / 冲突候选 / 复活 / GC 演算）
import { runSleepCycle } from '../core/memagent/sleepCycle.ts';
import {
  forgettingPrefsFromSnapshot, growthConfigFromLedger, PARAMS_PREF_PREFIX, proxyAccountingFromSnapshot,
  proxyCapsFromSnapshot,
  findParamsSnapshot,
} from '../core/memagent/paramsSnapshot.ts';
import { UNSET_PROXY_ACCOUNTING, proxyCostToday } from '../shared/proxyAccounting.ts';
import { SCHEDULE_TASKS, resolveScheduleExpr, type ScheduleKey, type ScheduleTaskSpec } from '../shared/growthConfig.ts';
import { advanceNextDue, planNextDue } from '../shared/growthSchedule.ts';
import { ulid } from '../core/memagent/ulid.ts';
import { regressionRequestId, runGrowthRegression } from '../core/memagent/regression.ts';
import { runDedupRollbackCheck, runEvolutionRound, runRollbackCheck } from '../core/memagent/evolution/loop.ts';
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
import { runReflectTool } from '../core/memagent/mcpReflectTool.ts';
import { recordCoverageSnapshot } from '../core/memagent/autoFeedback.ts';
import { reflectMemory } from '../core/memagent/reflectionService.ts';
import { purgeExpiredReflectRuns } from '../core/memagent/reflectionStore.ts';
import { parseReflectInput } from '../core/memagent/reflectContract.ts';
import { resolveReflectFlags } from '../core/memagent/reflectionFlags.ts';
import { createReflectIpcHandlers } from './reflectIpc.ts';
import { createReflectNotifier } from './reflectNotify.ts';
import { startReflectShadowSweep } from './reflectShadowSweep.ts';
import { loadOrCreateApprovalKey } from '../core/memagent/lifecycleApproval.ts';
import { startReflectStaleSweep } from './reflectStaleSweep.ts';
import { createLifecycleIpcHandler } from './lifecycleIpc.ts';
import { knowledgeInvoke } from './knowledgeIpc.ts';
import type { KbDenseProvider } from './knowledgeVector.ts';
import { KB_VECTOR_DIM } from '../core/memagent/knowledge/chunkStore.ts';
import { createSafeStorageCipher } from './notionCipher.ts';
import { loginVaultInvoke } from './loginVaultIpc.ts';
import { readFile, appendFile, mkdir, writeFile, copyFile, readdir, unlink, stat } from 'node:fs/promises';
import { join, extname, normalize, sep, basename, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync, renameSync, copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';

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
/** 阶段 B：网页会话无头采集器（窗口 + 定时器，随进程生命周期；托盘常驻后才能真正常跑） */
let webchatAutoRef: WebchatAutoCollector | null = null;
/**
 * 阶段 B：接收端的**实际**监听端点。
 * 端口会被占用时 +1 探测（最多 +9），所以采集器不能硬编码 8206 —— 必须用这里记下的真值。
 */
let webchatIngestEndpoint: { port: number; token: string } | null = null;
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
const WEBCHAT_INGEST_PORT = 8206;
const WEBCHAT_INGEST_PORT_PROBE = 9;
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
const COLLECTOR_INTERVAL_MS = 300_000;
const COLLECTOR_MAX_PER_ROUND = 50;
const COLLECTOR_FIRST_SCAN_DELAY_MS = 10_000;
// 批次41-D（P1-12）：失败指数退避 5→10→20→40→80→120(cap) 封顶 2h；连续失败 6 轮后停自动重试（保留手动重跑）
const COLLECTOR_BACKOFF_CAP_MS = 2 * 60 * 60_000;
const COLLECTOR_MAX_CONSECUTIVE_FAILS = 6;
/** 批次35：清空重采后的连续补采——单轮仍钳 50 条，最多 80 轮（≈4000 条），轮间让出 300ms */
const RECOLLECT_MAX_ROUNDS = 80;
const RECOLLECT_ROUND_GAP_MS = 300;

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

// ── §5 备份（记忆库管理页 P8 扩展）──────────────────────────────────────────
// 备份配置持久化于 userData/backup-config.json；
// 调度器每分钟 tick 一次，到用户设定时刻自动把 memories.db.json / memories.l0.json / l0-keyring.json
// 各复制一份到备份目录（前缀 memories- / meml0- / l0key- + 时间戳，各自保留最近 N 份）。批次37-D。
// 日志：backup:start / backup:auto-done / backup-auto-error → mlog（main.log）
interface BackupConfig {
  enabled: boolean;
  dir: string;            // 备份位置（用户选定目录）；空 = 未设置（自动备份不触发，手动立即备份仍可用，落到 userData 下）
  /**
   * 批次58（首启向导「两个备份路径」）：分组专用目录，空 = 回落到 dir / 默认目录。
   * ledgerDir 收记忆库 + 审计账本，l0Dir 收原数据库 + 密钥环（密钥环必须跟原数据库一处，否则谁也解不开谁）。
   */
  ledgerDir?: string;
  l0Dir?: string;
  hour: number;          // 自动备份时刻 0-23
  minute: number;        // 0-59
  keepCount: number;     // 保留份数（默认 7）
  lastRun?: string;      // ISO 时间
  lastOk?: boolean;
}

// BACKUP_CFG_PATH 改为 bootstrap 内赋值

/** 批次37-D：一次备份里每个落盘文件的回执（哪个库、叫什么、多大）——回执逐文件如实列出，缺哪个也说明缺哪个 */
interface BackupFileReceipt {
  kind: BackupKind;
  name: string;
  size: number;
  /** 批次58：这份落到了哪个目录（两个备份路径时逐文件如实回执，不再假装只有一个目录） */
  dir?: string;
}
function defaultBackupConfig(): BackupConfig {
  return { enabled: false, dir: '', hour: 3, minute: 0, keepCount: 7 };
}

/** 重启应用让新路径生效：给 IPC 响应留出发送时间 */
function scheduleRelaunch(): void {
  setTimeout(() => {
    try {
      app.relaunch();
      app.exit(0);
    } catch (e) {
      void mlog('backup:relaunch-failed', String((e as Error)?.message ?? e));
    }
  }, 400);
}

/**
 * 启动期执行数据根迁移（此时没有 storage/服务在写）：只复制白名单文件，目标已存在则跳过；
 * 全部成功才清除指针里的 migrateFrom，失败保留以便下次重试（不覆盖、不删除源）。
 */
function applyDataRootMigration(): DataRootMigration | null {
  if (!DATA_ROOT_POINTER) return null;
  const read = readDataRootPointer(DATA_ROOT_POINTER);
  if (read.status !== 'ok' || !read.pointer.migrateFrom) return null;
  const from = read.pointer.migrateFrom;
  if (samePath(from, USER_DATA)) {
    clearDataRootMigrateFrom(DATA_ROOT_POINTER);
    return null;
  }
  const report = migrateDataRoot(from, USER_DATA, process.platform, { overwrite: read.pointer.migrateOverwrite === true });
  void mlog('data-root:migrate', {
    from: report.from, to: report.to, copied: report.copied, skipped: report.skipped,
    backedUp: report.backedUp, errors: report.errors, dbSource: report.dbSource,
  });
  if (report.errors.length === 0) clearDataRootMigrateFrom(DATA_ROOT_POINTER);
  else void mlog('data-root:migrate-incomplete', { errors: report.errors });
  return report;
}

/**
 * 旧版 P8「记忆库保存位置（dbDir）」已由全局数据根取代：若旧配置把库放在别处且新根尚无库，
 * 一次性导入该库，然后清掉 dbDir/pendingMove（其余备份配置保留）。
 */
function importLegacyDbDir(): string | null {
  if (!BACKUP_CFG_PATH || !DB_PATH) return null;
  let raw: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(readFileSync(BACKUP_CFG_PATH, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw) return null;
  const legacyDbDir = typeof raw.dbDir === 'string' && raw.dbDir.trim() ? normalize(raw.dbDir.trim()) : '';
  const hadLegacy = !!legacyDbDir || raw.pendingMove !== undefined;
  let imported: string | null = null;
  if (legacyDbDir) {
    const src = join(legacyDbDir, 'memories.db.json');
    if (existsSync(src) && !samePath(src, DB_PATH) && !existsSync(DB_PATH)) {
      try {
        copyFileSync(src, DB_PATH);
        imported = src;
      } catch (e) {
        void mlog('data-root:legacy-db-dir-import-error', { from: src, error: String((e as Error)?.message ?? e) });
      }
    }
  }
  if (hadLegacy) {
    delete raw.dbDir;
    delete raw.pendingMove;
    try {
      const tmp = `${BACKUP_CFG_PATH}.tmp`;
      writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8');
      renameSync(tmp, BACKUP_CFG_PATH);
    } catch (e) {
      void mlog('data-root:legacy-config-clean-error', String((e as Error)?.message ?? e));
    }
  }
  if (imported) void mlog('data-root:legacy-db-dir-imported', { from: imported, to: DB_PATH });
  return imported;
}

function loadBackupConfig(): BackupConfig {
  try {
    const raw = existsSync(BACKUP_CFG_PATH) ? readFileSync(BACKUP_CFG_PATH, 'utf8') : '';
    if (!raw) return defaultBackupConfig();
    const parsed = JSON.parse(raw) as Partial<BackupConfig>;
    return { ...defaultBackupConfig(), ...parsed };
  } catch {
    return defaultBackupConfig();
  }
}

function saveBackupConfig(cfg: BackupConfig): void {
  const tmp = `${BACKUP_CFG_PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  renameSync(tmp, BACKUP_CFG_PATH);
  void mlog('backup:config-saved', { enabled: cfg.enabled, dir: cfg.dir || '(default)', time: `${String(cfg.hour).padStart(2, '0')}:${String(cfg.minute).padStart(2, '0')}`, keep: cfg.keepCount });
}

/**
 * 批次37-D：双库备份的文件配方在 backupFiles.ts（纯函数 + 单测同一真源），这里只做落盘。
 * 批次41-A 起含审计账本：**只备记忆库不再等于备了审计**——审计搬出主库后是唯一一件「搬走了就不在老地方」的数据。
 * 归档目录 `audit-archive/` 不在这份配方里（轮转出的旧行仍在数据目录，从不删除），
 * 需要异地留存时请把数据目录整体纳入备份——这条边界写进 AGENTS §9 与手测报告，不假装备份覆盖了全量历史。
 */
function backupPaths(): Record<BackupKind, string> {
  return {
    ledger: DB_PATH,
    journal: `${DB_PATH}.journal.jsonl`,
    l0: L0_DB_PATH,
    keyring: L0_KEYRING_PATH,
    audit: AUDIT_PATH,
  };
}

/** 审计归档随 ledgerDir；只复制真实文件，不递归跟随符号链接。 */
function auditArchiveBackupSources(): { src: string; name: string }[] {
  try {
    return listAuditArchiveSources(AUDIT_PATH);
  } catch (e) {
    void mlog('backup:audit-archive-list-error', String((e as Error)?.message ?? e));
    return [];
  }
}

/** 按前缀滚动删除超出保留份数的旧备份（删除失败只忽略，不影响本次备份结果） */
async function rotateBackups(backupDir: string, prefix: string, keepCount: number): Promise<void> {
  const names = await readdir(backupDir);
  for (const n of selectBackupsToDelete(names, prefix, keepCount)) {
    await unlink(join(backupDir, n)).catch(() => { /* ignore */ });
  }
}

/**
 * 执行一次备份（批次37-D 起双库 + 密钥环；批次41-A 起再加审计账本）：各自复制一份、
 * 各自按 keepCount 滚动，回执逐文件记录。缺哪个就如实说缺哪个——绝不只备记忆库就宣称"已备份"。
 * 审计是追加式文件，复制瞬间可能截到半行；读侧按行容错，不影响其余行（不为此加锁，备份不该阻塞写入）。
 */
async function runBackupOnce(
  trigger: 'manual' | 'auto',
): Promise<{ ok: boolean; file?: string; files?: BackupFileReceipt[]; missing?: BackupKind[]; dirs?: string[]; error?: string }> {
  const cfg = loadBackupConfig();
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const fallbackDir = classifiedDir(USER_DATA, 'backups');
  const usedDirs = backupTargetDirs(cfg, fallbackDir).map((d) => d.dir);
  const files: BackupFileReceipt[] = [];
  try {
    // P1-13：备份只复制 memories.db.json；先把增量日志压缩进快照，否则最近写入不在备份里。
    storage.flushJournal();
    // flush 后若仍有新增写入，journal 会重新出现；配方同时保留主快照与 journal，避免漏掉这部分。
    const plan = planBackupFiles(ts, backupPaths(), (p) => existsSync(p));
    if (plan.files.length === 0) {
      return { ok: false, error: '记忆库、原数据库与审计账本都还不存在（尚未产生记忆）' };
    }
    for (const f of plan.files) {
      // 批次58：逐文件选目录（记忆库组 / 原数据库组各自一处），不再假设「所有备份都进同一个 dir」
      const dir = backupTargetDir(f.kind, cfg, fallbackDir);
      await mkdir(dir, { recursive: true });
      const target = join(dir, f.name);
      await copyFile(f.src, target);
      files.push({ kind: f.kind, name: f.name, size: (await stat(target)).size, dir });
      await rotateBackups(dir, BACKUP_PREFIX[f.kind], cfg.keepCount);
    }
    // 历史审计归档只增不删：按本轮备份时间建立子目录完整复制，不参与常规 keep 滚动。
    for (const a of auditArchiveBackupSources()) {
      const dir = backupTargetDir('audit', cfg, fallbackDir);
      const target = join(dir, `${ts}-audit-archive`, a.name);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(a.src, target);
      files.push({ kind: 'audit', name: basename(target), size: (await stat(target)).size, dir });
    }
    cfg.lastRun = new Date().toISOString();
    cfg.lastOk = true;
    if (trigger === 'auto') saveBackupConfig(cfg); // 手动触发也更新 lastRun 但不重复写 config（幂等无妨）
    await storage.appendAudit({
      request_id: `req_bk_${Date.now().toString(36)}`,
      action: 'memory_op',
      ts: Date.now(),
      project_id: 'P1',
      detail: {
        op: 'auto_backup', trigger, dir: usedDirs.join(' | '), dirs: usedDirs,
        files: files.map((f) => `${f.kind}:${f.name}`), missing: plan.missing, keep: cfg.keepCount,
        memories: Object.keys(storageSize()).length,
      },
    } as never);
    void mlog(`backup:${trigger}-done`, { files, missing: plan.missing, dirs: usedDirs });
    return { ok: true, file: files[0] ? join(files[0].dir ?? fallbackDir, files[0].name) : undefined, files, missing: plan.missing, dirs: usedDirs };
  } catch (e) {
    cfg.lastOk = false;
    void mlog(`backup:${trigger}-error`, String((e as Error)?.message ?? e));
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}

/** 内存中记忆条数（备份审计用；轻量读，不走全量拷贝） */
function storageSize(): Record<string, unknown> {
  try {
    const raw = readFileSync(DB_PATH, 'utf8');
    const doc = JSON.parse(raw) as { memories?: Record<string, unknown> };
    return doc.memories ?? {};
  } catch {
    return {};
  }
}

/** 备份历史（批次37-D：三类文件合并列表，最近 20 份倒序；kind 说明这份是哪个库；批次58：跨两个目录合并） */
async function listBackups(): Promise<{
  dir: string;
  dirs: string[];
  items: { name: string; time: string; size: number; kind: BackupKind; dir: string }[];
}> {
  const cfg = loadBackupConfig();
  const fallbackDir = classifiedDir(USER_DATA, 'backups');
  const dirs = backupTargetDirs(cfg, fallbackDir).map((d) => d.dir);
  const items: { name: string; time: string; size: number; kind: BackupKind; dir: string }[] = [];
  for (const dir of dirs) {
    try {
      if (!existsSync(dir)) continue;
      for (const n of sortBackupsNewestFirst(await readdir(dir))) {
        const s = await stat(join(dir, n));
        items.push({ name: n, time: s.mtime.toISOString(), size: s.size, kind: kindOfBackupName(n) ?? 'ledger' as const, dir });
      }
    } catch {
      // 某个目录读不动（权限/掉盘）：其余目录照常列，不因此把整个历史说成空
      continue;
    }
  }
  items.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
  return { dir: dirs[0] ?? fallbackDir, dirs, items: items.slice(0, 20) };
}

let backupTicker: NodeJS.Timeout | null = null;

/** 每分钟 tick：cfg.enabled 且当前 HH:mm 到达设定时刻且今日尚未跑过 → 自动备份 */
function ensureBackupScheduler(): void {
  if (backupTicker) return;
  backupTicker = setInterval(() => {
    const cfg = loadBackupConfig();
    if (!cfg.enabled) return;
    const now = new Date();
    const hh = now.getHours(), mm = now.getMinutes();
    const dueNow = hh === cfg.hour && mm === cfg.minute;
    if (!dueNow) return;
    const today = now.toISOString().slice(0, 10);
    const ranToday = cfg.lastRun?.slice(0, 10) === today;
    if (ranToday) return;
    void mlog('backup:auto-due');
    void runBackupOnce('auto');
  }, 60_000);
  backupTicker.unref?.();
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
  /**
   * stdio 接入目标（2026-11-18）：桥接脚本放**引导指针同目录**，指针按设计永不搬，
   * 所以这条绝对路径跨数据根迁移/重装都稳定 —— 客户端配置写一次就不用再改。
   * 令牌与端点都不进配置：脚本运行时读指针 → `<数据根>/keys/mcp-token.txt`。
   */
  const stdioTarget = (): { bridgePath: string; pointerPath: string; endpoint: string } | { error: string } => {
    if (!APP_DATA_DIR || !DATA_ROOT_POINTER) {
      return { error: '无法确定应用数据目录（appData），无法生成 stdio 启动命令' };
    }
    return {
      bridgePath: ensureMcpBridgeScript(dirname(DATA_ROOT_POINTER)),
      pointerPath: DATA_ROOT_POINTER,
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
      recallEvidence = (await storage.queryAudit({ action: 'recall' })).map((a) => ({
        ts: a.ts, client: (a.detail as { client?: unknown } | null)?.client,
      }));
    } catch { /* 证据不可用 → 纯文件口径 */ }
    const scan = scanMcpClients({ currentToken: token, recallEvidence });
    // T6：附上桌面客户端软件运行态（CLI 客户端无稳定进程 → 不给值，UI 不显示）。首页快读不需要。
    if (!fast) {
      const running = probeRunningClients();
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
 */
function registerL0Ipc(
  vault: L0Vault,
  collectorVector: JsVectorBackend,
  pendingStore: PendingStore,
  pendingStoreKind: () => 'file' | 'memory' = () => 'file',
): void {
  /** 查阅会话必须属于当前登录账号（管理员也不能借用他人会话；直接查阅请用管理密码） */
  const assertOwner = async (l0SessionId: unknown, ctx: TenantContext, channel: string): Promise<string> => {
    const id = typeof l0SessionId === 'string' ? l0SessionId.trim() : '';
    if (!id) throw new MemAgentError('E_AUTH_L0', '缺少 l0_session_id（§4.4.3）');
    const info = await vault.sessionInfo(id);
    if (info.user_id !== ctx.user_id) {
      actionLog('ipc', channel, { denied: 'not_owner', user: ctx.user_id }, { level: 'warn' });
      throw new MemAgentError('E_AUTH_L0', '该 L0 会话不属于当前登录账号（§4.4.2）');
    }
    return id;
  };

  /**
   * 批次147（BUG-P1 根因修复）：解锁后的主动重放器。
   *
   * 此前「解锁后自动重放」只在两处成立，且都不是解锁本身：
   *   ① MCP 客户端再次调 write_memory 成功后顺带 flush（agent.write 内，且只重放本账户条目）；
   *   ② 壳层状态卡 loadPendingCount 主动触发 getWriteStatus——但那是渲染层内核的**另一个空队列**，
   *      清的是空气（P1 根因）；主进程这条真队列无人重放。
   * 结果：解锁后「写入兜底 N 条待入库」一直挂着，实际一条都没入库，重启（内存队列）即丢。
   *
   * 现在重放在主进程这条真队列上执行：writeFn = coreWrite（与采集守护 drain 同一条主进程写路），
   * 账户三元组取条目自身携带的身份（旧条目缺省回退本机 tenant），每条成功都写 pending_replay
   * 审计（带 mem_id）——「到底入库没有」从此以审计为准，不再靠界面猜。
   * 触发点：l0:writeUnlock 成功（管理员/成员）+ l0:pendingWrites 状态轮询发现已解锁（兜底，
   * 覆盖「解锁发生在本进程重启前、条目是重启前遗留」的场景）。
   */
  const pendingReplayer = new PendingWrites(pendingStore);
  /**
   * 重放队列。identity 传了就只重放该账户的条目（批次148 BUG-06）——
   * 旧实现由「任一登录成员的 12s 状态轮询」触发时也跑全账号队列，
   * 等于任何一个成员可以替别的账号把他的待写入库。
   */
  const replayPending = async (why: string, identity?: PendingIdentity): Promise<PendingFlushResult> => {
    try {
      const r = await pendingReplayer.flush(async (it) => {
        const reqId = `req_preplay_${ulid()}`;
        const account = {
          user_id: it.created_by ?? tenantTriple.user_id,
          enterprise_id: it.enterprise_id ?? tenantTriple.enterprise_id,
          team_id: it.team_id ?? tenantTriple.team_id,
        };
        const wr = await coreWrite(it, {
          storage, vector: collectorVector, account, request_id: reqId, now: Date.now(),
          l0: vault, l0Backup: l0BackupStore, ...gateRuntime(),
        });
        // 入库凭据审计：detail 不含正文；被质量门拦下的条目 dedup=filtered 可区分（条目已按写入成功移除，
        // 原文密文仍在 L0 备份库可重判——与 MCP 直写被拦的口径一致）。
        try {
          await storage.appendAudit({
            request_id: reqId, action: 'pending_replay',
            project_id: it.project_id,
            enterprise_id: account.enterprise_id, team_id: account.team_id,
            user_id: it.created_by ?? account.user_id, ts: Date.now(),
            detail: {
              pending_id: it.id, mem_id: wr.mem_id,
              dedup: wr.dedup?.action ?? null, attempts: it.attempts ?? 0,
              enqueued_at: it.created_at, why,
            },
          });
        } catch { /* 审计失败不阻断重放本身 */ }
        actionLog('l0', 'pending-replay', { pending_id: it.id, mem_id: wr.mem_id, why });
        return wr;
      }, identity);
      if (r.flushed > 0 || r.failed > 0 || r.skipped > 0 || r.deferred > 0) {
        actionLog('l0', 'pending-replay-summary', { why, ...r });
      }
      return r;
    } catch (e) {
      actionLog('l0', 'pending-replay-error', { why, error: String((e as Error)?.message ?? e) }, { level: 'warn' });
      return { flushed: 0, failed: 0, skipped: 0, deferred: 0 };
    }
  };
  const replayIfUnlocked = (why: string): void => {
    if (!vault.isWriteUnlocked()) return;
    // 解锁是进程级动作（写密钥是全进程共享的），这里重放全部账户是预期行为，不传 identity。
    void replayPending(why);
  };
  /**
   * 批次148（RISK-03）：由状态轮询触发的重放要做节流。
   * 12s 一轮、每轮可能被 2~3 条 UI 路径触发，等于每 12s 就给失败条目烧一次重试额度。
   */
  const POLL_REPLAY_MIN_INTERVAL_MS = 60_000;
  let lastPollReplayAt = 0;

  // ── 管理端（仅管理员） ──
  handleIpc(IPC.l0Status, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Status);
    if (!gate.ok) return { ok: false, error: gate.error };
    return { ok: true, ...(await vault.status()) };
  });
  handleIpc(IPC.l0Setup, async (_e, password: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Setup);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.setupAdminPassword(password, gate.ctx.user_id);
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0ChangePassword, async (_e, oldPassword: string, newPassword: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0ChangePassword);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.changeAdminPassword(oldPassword, newPassword, gate.ctx.user_id);
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0ListRequests, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0ListRequests);
    if (!gate.ok) return { ok: false, error: gate.error };
    return { ok: true, requests: await vault.listRequests() };
  });
  handleIpc(IPC.l0ListGrants, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0ListGrants);
    if (!gate.ok) return { ok: false, error: gate.error };
    return { ok: true, grants: await vault.listGrants() };
  });
  handleIpc(IPC.l0Grant, async (_e, req: L0GrantReq, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Grant);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const grant = await vault.grantAccess({ ...req, admin_user_id: gate.ctx.user_id });
      return { ok: true, grant };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Deny, async (_e, requestId: string, reason: string | undefined, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Deny);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.denyRequest({ request_id: requestId, admin_user_id: gate.ctx.user_id, reason });
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Revoke, async (_e, grantId: string, reason: string | undefined, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Revoke);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.revokeGrant({ grant_id: grantId, admin_user_id: gate.ctx.user_id, reason });
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0WriteUnlock, async (_e, password: string, memberId?: string | null, sessionId?: string) => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (memberId) {
      // §4.4.4-B：成员自解锁写密钥——需登录且会话用户就是该成员（防越权替他人解），不要求管理员
      const ctx = sid ? homeServerRef?.getSessionContext(sid) ?? null : null;
      if (!ctx) return { ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作（会话已过期或未登录）' };
      if (ctx.user_id !== memberId) return { ok: false, code: 'E_AUTH_FORBIDDEN', error: '只能解锁自己的写密钥' };
      try {
        await vault.unlockWrite({ password, admin_user_id: memberId, member_id: memberId });
        // 批次147（BUG-P1）：解锁成功即刻重放兜底队列，不再等下一次 MCP 写入
        replayIfUnlocked('member_write_unlock');
        return { ok: true };
      } catch (e) { return l0Fail(e); }
    }
    const gate = requireAdmin(sessionId, IPC.l0WriteUnlock);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.unlockWrite({ password, admin_user_id: gate.ctx.user_id });
      // 批次147（BUG-P1）：解锁成功即刻重放兜底队列，不再等下一次 MCP 写入
      replayIfUnlocked('write_unlock');
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  /** 写密钥是否在内存：**不需要登录**，只回一个布尔。
   *  写锁是进程级全局事实（DEK 在不在内存），不属于任何账号的私密信息；
   *  如果这里也要会话，未登录/会话未传到的那份文档（如首页 index.html）就永远读不到真值，
   *  只能退到管理员通道得到 false —— 这正是「写入页解锁了、首页还报未解锁」的根因。 */
  handleIpc(IPC.l0WriteUnlocked, async () => ({ ok: true, write_unlocked: vault.isWriteUnlocked() }));
  handleIpc(IPC.l0WriteLock, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0WriteLock);
    if (!gate.ok) return { ok: false, error: gate.error };
    await vault.lockWrite({ admin_user_id: gate.ctx.user_id });
    return { ok: true };
  });
  /** §4.4.4-B：管理员为成员发放写解锁口令（需先解锁写密钥；vault 内部再校验 writeDek 在内存） */
  handleIpc(IPC.l0AddMemberWriteWrap, async (_e, memberId: string, passphrase: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0AddMemberWriteWrap);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.addMemberWriteWrap({ member_id: memberId, passphrase, admin_user_id: gate.ctx.user_id });
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  /** §4.4.4-B：撤销某成员的写解锁口令 */
  handleIpc(IPC.l0RemoveMemberWriteWrap, async (_e, memberId: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RemoveMemberWriteWrap);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.removeMemberWriteWrap({ member_id: memberId, admin_user_id: gate.ctx.user_id });
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  /** §4.4.4-B：查「本账号」有没有写解锁口令——需登录即可（成员也要看得见），member_id 只取会话账号 */
  handleIpc(IPC.l0MyWriteWrap, async (_e, sessionId?: string) => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const ctx = sid ? homeServerRef?.getSessionContext(sid) ?? null : null;
    if (!ctx) return { ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作（会话已过期或未登录）' };
    try {
      const { has_wrap, write_unlocked } = await vault.myWriteWrap(ctx.user_id);
      return { ok: true, has_wrap, write_unlocked, member_id: ctx.user_id };
    } catch (e) { return l0Fail(e); }
  });
  /** §4.4.6：迁移前自动备份（记忆库 + 密钥环）；备份失败 → 拒绝迁移，绝不无备份改写 */
  handleIpc(IPC.l0Migrate, async (_e, opts: { oldPassword?: string } | undefined, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Migrate);
    if (!gate.ok) return { ok: false, error: gate.error };
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('l0-migrate', 'l0:migrate-backup');
    } catch (e) {
      actionLog('kernel', 'l0:migrate-backup-fail', { error: String((e as Error)?.message ?? e) }, { level: 'error' });
      return { ok: false, error: `迁移前备份失败：${String((e as Error)?.message ?? e)}` };
    }
    try {
      const report = await vault.migrateLegacy(storage, {
        admin_user_id: gate.ctx.user_id,
        oldPassword: opts?.oldPassword,
      });
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });

  // ── 申请/查阅端（任意已登录账号；user_id 只信 home 会话） ──
  handleIpc(IPC.l0Request, async (_e, projectIds: string[], reason: string | undefined, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Request);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const r = await vault.requestAccess({ project_ids: projectIds ?? [], reason, user_id: gate.ctx.user_id });
      return { ok: true, ...r };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Unlock, async (_e, req: L0UnlockReq, sessionId?: string) => {
    // 批次26-B P1-11：无 grant_id = 管理密码直接查阅（scope ['*'] 全项目）→ 仅管理员；
    // 带 grant_id 的授权码查阅（grant_id + 一次性密码，§4.4.2）仍只需登录会话 + 归属校验。
    const gate = (req && typeof req === 'object' && !req.grant_id)
      ? requireAdmin(sessionId, IPC.l0Unlock)
      : requireSession(sessionId, IPC.l0Unlock);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const r = await vault.unlock({ grant_id: req?.grant_id, password: req?.password, user_id: gate.ctx.user_id });
      return { ok: true, ...r };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Heartbeat, async (_e, l0SessionId: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Heartbeat);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const id = await assertOwner(l0SessionId, gate.ctx, IPC.l0Heartbeat);
      return { ok: true, ...(await vault.heartbeat(id)) };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Lock, async (_e, l0SessionId: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Lock);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const id = await assertOwner(l0SessionId, gate.ctx, IPC.l0Lock);
      await vault.lock(id);
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0SessionInfo, async (_e, l0SessionId: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0SessionInfo);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const id = await assertOwner(l0SessionId, gate.ctx, IPC.l0SessionInfo);
      return { ok: true, info: await vault.sessionInfo(id) };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Decrypt, async (
    _e,
    req: { l0_session_id: string; project_id: string; mem_id: string; envelope: string },
    sessionId?: string,
  ) => {
    const gate = requireSession(sessionId, IPC.l0Decrypt);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const id = await assertOwner(req?.l0_session_id, gate.ctx, IPC.l0Decrypt);
      // 2026-12-05 P0：project_id/owner 不能信任渲染层自报。按 mem_id 从账本取真实归属，
      // 先做与记忆页相同的租户/用户可见性校验，再用真实字段执行 L0 项目/owner 授权。
      if (!req || typeof req.mem_id !== 'string' || typeof req.project_id !== 'string' || typeof req.envelope !== 'string') {
        throw new MemAgentError('E_AUTH_L0', '解密请求缺少 mem_id/project_id/envelope');
      }
      try {
        const content = await decryptLedgerEnvelope({
          storage, vault, ctx: gate.ctx, l0_session_id: id,
          mem_id: req.mem_id, envelope: req.envelope,
        });
        return { ok: true, content };
      } catch (e) {
        if (e instanceof MemAgentError && e.code === 'E_AUTH_L0') {
          actionLog('ipc', 'l0:decrypt', { denied: 'memory_not_visible', mem_id: req.mem_id }, { level: 'warn' });
        }
        throw e;
      }
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Seal, async (_e, plain: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Seal);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      // 写入加密只认主进程写密钥缓存（未解锁 → [E_L0_LOCKED]），不暴露任何密钥
      return { ok: true, sealed: await vault.seal(plain) };
    } catch (e) { return l0Fail(e); }
  });
  /**
   * 批次37-A：拆库后按 mem_id 批量回读 L0 信封（密文）。
   * 记忆库行上只剩 has_l0，正文原文在这独立文件里；渲染层持有的是账本镜像，取不到它，
   * 所以开这条只读通道。出主进程前只过登录会话校验（密文仍需授权会话才能解密），
   * 日志只记条数，绝不记信封值。缺的 id 如实不返回 —— 由内核判成断链错误。
   */
  handleIpc(IPC.l0Blobs, async (_e, memIds: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Blobs);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!Array.isArray(memIds)) return { ok: false, error: 'l0:blobs 需要 mem_id 数组' };
    const ids = [...new Set(memIds.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()))];
    if (ids.length === 0) return { ok: true, envelopes: {} };
    if (ids.length > L0_BLOBS_MAX_IDS) {
      return { ok: false, error: `一次最多回读 ${L0_BLOBS_MAX_IDS} 条（本次 ${ids.length} 条，请分批）` };
    }
    const found = await l0Store.getAll(ids);
    // 密文也按账本可见性过滤：不能仅凭 mem_id 枚举其他租户/用户的信封。
    const visible = await visibleL0Envelopes({ storage, found, ctx: gate.ctx });
    actionLog('ipc', 'l0:blobs', { asked: ids.length, found: found.size, visible: visible.size });
    return { ok: true, envelopes: Object.fromEntries(visible) };
  });

  /**
   * S5 / D6：MCP 写入兜底队列只读摘要。
   * L0 写密钥锁定期间 write_memory 会进 pending 队列；解锁后由主进程主动重放
   * （l0:writeUnlock 成功即触发；本只读摘要接口在已解锁时也顺带重放一次再返回真实计数，
   * 兜底覆盖「解锁动作没经过本 IPC / 条目是重启前遗留」的场景）。
   * 只回计数与可排查字段（id/时间/项目/来源/字数/评分/失败原因与次数），正文与密钥材料绝不出主进程；
   * 日志只记条数。队列实现由 bootstrap 注入且与两个 MCP server 共用一个实例。
   */
  handleIpc(IPC.l0PendingWrites, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0PendingWrites, 'info');
    if (!gate.ok) return { ok: false, error: gate.error };
    // 批次148（BUG-06）：只回当前登录账号自己的条目与计数。
    // 旧实现把全部账号的摘要（user_id / project_id / session_id / 来源 / 字数）返回给任一成员，
    // 且顺带触发全账号队列重放——成员可以替他人入库。
    // 管理员是唯一例外（排障需要看全机队列），但仍按账户分别标注，不合并成"别人的条目"。
    const isAdmin = gate.ctx.role === 'admin';
    const identity: PendingIdentity = {
      user_id: gate.ctx.user_id,
      enterprise_id: gate.ctx.enterprise_id,
      team_id: gate.ctx.team_id,
      // 本机内核账户（tenant.json）：MCP 用桌面默认令牌写入时 created_by 就是它。
      // 它属于「本机自己的入口」，不是别的登录账号——不带上它，成员登录后状态栏会对
      // 真实积压显示 0（与 BUG-07 同类的谎报）。会话上下文给了 kernel_user_id 时以它为准。
      kernel_user_id: gate.ctx.kernel_user_id ?? tenantTriple.user_id,
      is_admin: isAdmin,
    };
    // 批次148（RISK-03）：轮询触发的重放节流到 60s 一次，并且只重放本账号的条目。
    // 旧实现每 12s 就整队重放一次，几十秒的临时故障即可把条目的重试额度（5 次）烧光。
    if (vault.isWriteUnlocked() && Date.now() - lastPollReplayAt >= POLL_REPLAY_MIN_INTERVAL_MS) {
      lastPollReplayAt = Date.now();
      await replayPending('status_poll', isAdmin ? undefined : identity);
    }
    // 批次148（BUG-01）：经 pendingReplayer 的带锁快照读，不再直连 store.list()——
    // 读与 enqueue/flush 交错会把正在写入的条目当损坏隔离。
    const all = await pendingReplayer.snapshot(isAdmin ? undefined : identity);
    const { items, truncated } = summarizePendingWrites(all);
    actionLog('ipc', 'l0:pendingWrites', { count: all.length, shown: items.length, scope: isAdmin ? 'all' : 'self' }, { level: 'info' });
    return {
      ok: true,
      count: all.length,
      items,
      truncated,
      // 批次147（QUAL-P1/P2）：source/note 与实现严格对齐——队列已加密落盘持久化、
      // 解锁后主进程主动重放、入库以 pending_replay 审计为准；彻底删掉旧的「内存队列 / 等下一次写入」口径。
      // 批次149（RISK-09）：但降级成内存队列时**不能**这么说——那种实现重启即丢。
      source: pendingStoreKind() === 'file'
        ? (isAdmin
          ? '写入兜底队列（主进程 · AES 加密落盘持久化 · 与 8202/8204 MCP 共用 · 管理员视角：全部账户）'
          : '写入兜底队列（主进程 · AES 加密落盘持久化 · 与 8202/8204 MCP 共用 · 仅本账户）')
        : (isAdmin
          ? '写入兜底队列（主进程 · 临时队列：加密存储不可用，重启会丢 · 与 8202/8204 MCP 共用 · 管理员视角：全部账户）'
          : '写入兜底队列（主进程 · 临时队列：加密存储不可用，重启会丢 · 与 8202/8204 MCP 共用 · 仅本账户）'),
      // 批次148（BUG-04）：文案只承诺真能查到的东西。attempts / last_error / retry_exhausted
      // 已进摘要结构并在任务窗逐条展示，因此这里可以据实承诺「记录失败次数与原因」。
      note: pendingStoreKind() === 'file'
        ? 'L0 写密钥锁定期间的 write_memory 暂存于此（加密落盘，重启不丢失）。解锁写密钥后主进程立即重放入库，每条成功都记 pending_replay 审计（含 mem_id，可据此确认已入库）；重放失败的条目会保留并记录失败次数与原因，连续失败 5 次后不再自动重试——这类条目可在这里「再试一次」重置额度，或确认不再需要后「丢弃这条写入」。条目只是暂存，不代表已入库。'
        : '加密存储当前不可用，队列已降级为进程内临时队列：重启后未重放的暂存写入会丢失。请先排查数据目录可写性与密钥文件后重启应用。条目只是暂存，不代表已入库。',
      captured_at: new Date().toISOString(),
    };
  });

  /**
   * 批次149（BUG-03）：死信条目的两个人工出口。
   * 达重试上限后 flush 永久跳过该条，条目仍被 count() 统计——旧实现没有任何 IPC/UI 能重置或丢弃，
   * 于是状态栏永远显示 N 条待入库、提示「解锁即自动入库」，而解锁根本不会再尝试它。
   *
   * 两者都只动**队列里的暂存条目**：reset 清 attempts/失败原因/退避窗口（下轮 flush 会再试），
   * drop 直接把这条暂存删掉（该次写入确认放弃）。已入库的记忆与 L0 密文一律不碰。
   * 非管理员仅能操作本账户条目（pendingBelongsTo 同一判据）。
   */
  const pendingActionGate = (sessionId: string | undefined, channel: string) => {
    const gate = requireSession(sessionId, channel, 'info');
    if (!gate.ok) return { ok: false as const, error: gate.error };
    const isAdmin = gate.ctx.role === 'admin';
    const identity: PendingIdentity = {
      user_id: gate.ctx.user_id,
      enterprise_id: gate.ctx.enterprise_id,
      team_id: gate.ctx.team_id,
      kernel_user_id: gate.ctx.kernel_user_id ?? tenantTriple.user_id,
      is_admin: isAdmin,
    };
    return { ok: true as const, isAdmin, identity };
  };

  handleIpc(IPC.l0PendingRetry, async (_e, sessionId?: string, pendingId?: unknown) => {
    const g = pendingActionGate(sessionId, IPC.l0PendingRetry);
    if (!g.ok) return { ok: false, error: g.error };
    const id = typeof pendingId === 'string' ? pendingId.trim() : '';
    if (!id) return { ok: false, error: '缺少要重试的条目编号' };
    try {
      const done = await pendingReplayer.resetForRetry(id, g.isAdmin ? undefined : g.identity);
      actionLog('l0', 'pending-reset-retry', { pending_id: id, ok: done, scope: g.isAdmin ? 'all' : 'self' });
      return done
        ? { ok: true, message: '已重置这条的重试次数，解锁状态下下一轮会自动再试一次。' }
        : { ok: false, error: '没找到这条待重放条目（可能已被重放成功，或不属于当前账户）。' };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });

  handleIpc(IPC.l0PendingDrop, async (_e, sessionId?: string, pendingId?: unknown) => {
    const g = pendingActionGate(sessionId, IPC.l0PendingDrop);
    if (!g.ok) return { ok: false, error: g.error };
    const id = typeof pendingId === 'string' ? pendingId.trim() : '';
    if (!id) return { ok: false, error: '缺少要丢弃的条目编号' };
    try {
      const done = await pendingReplayer.dropOne(id, g.isAdmin ? undefined : g.identity);
      actionLog('l0', 'pending-drop', { pending_id: id, ok: done, scope: g.isAdmin ? 'all' : 'self' });
      return done
        ? { ok: true, message: '已丢弃这条暂存写入。它不会再入库；已入库的记忆与 L0 密文未做任何改动。' }
        : { ok: false, error: '没找到这条待重放条目（可能已被重放成功，或不属于当前账户）。' };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });

  /**
   * 批次37-C：存量拆分迁移 —— 把历史行上还躺着的 L0 原文搬进独立的 L0 原数据库。
   * 本机实测（2026-11-02）1642 行里 1641 行带着**明文** `content_orig`（约 5.5 MB）：拆库之前
   * 这批原文一直在记忆库文件里裸奔，拆库之后若不搬家就永远留在错误的位置。
   * 与 `l0:migrate` 的分工：那边把明文/v1 **再加密**在行上；这边把（加密后的）信封**换地方存**，
   * 行上只留 `has_l0`。明文必须经写密钥封存才允许进 L0 库——没解锁就整轮拒绝，绝不搬明文。
   */
  handleIpc(IPC.l0SplitPreview, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0SplitPreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      return { ok: true, preview: await scanLedgerForSplit(storage, l0Store) };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0SplitRun, async (_e, confirmText?: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0SplitRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    // 二次确认口令：搬完行上就再也没有原件，唯一退路是执行前的双库备份 → 逐字 SPLIT
    if ((confirmText ?? '').trim().toUpperCase() !== 'SPLIT') {
      actionLog('kernel', 'l0:split-rejected', { reason: 'confirm_text', user: gate.ctx.user_id });
      return { ok: false, error: '未输入确认口令 SPLIT，已取消（拆分后原文不再留在记忆库，不可逆）' };
    }
    let preview: Awaited<ReturnType<typeof scanLedgerForSplit>>;
    try {
      preview = await scanLedgerForSplit(storage, l0Store);
    } catch (e) { return l0Fail(e); }
    // 有明文却没解锁写密钥 → 在备份之前如实拒绝：本轮一行都搬不了，没必要先动盘
    if (preview.plaintext_orig > 0 && !(await vault.status()).write_unlocked) {
      actionLog('kernel', 'l0:split-rejected', { reason: 'write_key_locked', plaintext: preview.plaintext_orig, user: gate.ctx.user_id });
      return { ok: false, error: `${preview.plaintext_orig} 行带着明文原文：请先解锁 L0 写密钥再执行（§4.4.4，绝不把明文当 L0 存）` };
    }
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('l0-split', 'l0:split-backup');
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      actionLog('kernel', 'l0:split-backup-fail', { error: err }, { level: 'error' });
      return { ok: false, error: `拆分前备份失败：${err}` };
    }
    try {
      const now = Date.now();
      const report = await splitLedger({
        storage, l0Blobs: l0Store, seal: (p) => vault.seal(p),
        admin_user_id: gate.ctx.user_id, request_id: `req_l0_split_${now}`, now, backup_confirmed: true,
      });
      // 只记条数与字节：原文、信封、口令一律不落日志
      actionLog('kernel', 'l0:split-run', {
        scanned: report.total, moved: report.moved, sealed: report.sealed_from_plaintext,
        cipher_moved: report.cipher_moved, failed: report.failed,
        l0_count: report.l0_count, l0_bytes: report.l0_bytes,
        orphan_blobs: report.orphan_blobs, broken_links: report.broken_links,
        dir: backupDir,
      });
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });

  /**
   * 批次37-E：按 L0 原文重建 L1–L6（用户口径「删的只是 L1–L6 那份库，不用重新采集，直接从 L0 重新生成」）。
   * 原文怎么来只有两条路：行上的历史明文，或经**管理员的 L0 查阅会话**解密——本通道不开新的解密口子：
   * 传了 l0_session_id 就照 §4.4.2 校验归属并按会话 scope 解密；没传则密文一律判 `view_locked`、如实计数。
   * 预览也是读操作、但会真读原文（不改任何数据），所以同样要过会话校验。
   */
  const makeRebuildReader = async (l0SessionId: unknown, ctx: TenantContext, channel: string) => {
    const sid = (typeof l0SessionId === 'string' ? l0SessionId.trim() : '');
    if (!sid) return makeL0Reader({ l0Blobs: l0Store });
    const id = await assertOwner(sid, ctx, channel);
    return makeL0Reader({
      l0Blobs: l0Store,
      decrypt: (m, envelope) => {
        if (!memoryVisibleToSession(m, ctx)) throw new MemAgentError('E_AUTH_L0', '无权解密该记忆：租户/用户归属不匹配');
        return vault.decrypt({
          l0_session_id: id, project_id: m.project_id, mem_id: m.mem_id, envelope,
          ...(typeof m.user_id === 'string' && m.user_id ? { owner_user_id: m.user_id } : {}),
        });
      },
    });
  };

  handleIpc(IPC.l0RebuildPreview, async (_e, req: { l0_session_id?: string; use_llm?: boolean } | undefined, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0RebuildPreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const readL0 = await makeRebuildReader(req?.l0_session_id, gate.ctx, IPC.l0RebuildPreview);
      const llmReady = Boolean(llmGateway && llmGateway.usable());
      const preview = await scanRowsForRebuild({ storage, readL0, llmAvailable: req?.use_llm === true && llmReady });
      return { ok: true, llm_ready: llmReady, preview };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0RebuildRun, async (_e, req: { confirm_text?: string; l0_session_id?: string; use_llm?: boolean } | undefined, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RebuildRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    // 二次确认口令：旧 L1–L6 正文会被覆盖，唯一退路是执行前的双库备份 → 逐字 REBUILD
    if ((req?.confirm_text ?? '').trim().toUpperCase() !== 'REBUILD') {
      actionLog('kernel', 'l0:rebuild-rejected', { reason: 'confirm_text', user: gate.ctx.user_id });
      return { ok: false, error: '未输入确认口令 REBUILD，已取消（重建会覆盖现有 L1–L6 正文，不可逆）' };
    }
    let readL0: Awaited<ReturnType<typeof makeRebuildReader>>;
    let preview: Awaited<ReturnType<typeof scanRowsForRebuild>>;
    try {
      readL0 = await makeRebuildReader(req?.l0_session_id, gate.ctx, IPC.l0RebuildRun);
      const useLlm = req?.use_llm === true && Boolean(llmGateway && llmGateway.usable());
      preview = await scanRowsForRebuild({ storage, readL0, llmAvailable: useLlm });
    } catch (e) { return l0Fail(e); }
    // 密文没解锁就拒绝：别把盘动一遍才告诉用户读不到原文
    const locked = preview.by_unavailable.view_locked ?? 0;
    if (locked > 0) {
      actionLog('kernel', 'l0:rebuild-rejected', { reason: 'view_locked', rows: locked, user: gate.ctx.user_id });
      return { ok: false, error: `${locked} 行的原文是 L0 密文：请先在安全页解锁 L0 查阅会话再重建（§4.4.3，绝不猜正文）` };
    }
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('l0-rebuild', 'l0:rebuild-backup');
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      actionLog('kernel', 'l0:rebuild-backup-fail', { error: err }, { level: 'error' });
      return { ok: false, error: `重建前备份失败：${err}` };
    }
    try {
      const now = Date.now();
      const useLlm = req?.use_llm === true && Boolean(llmGateway && llmGateway.usable());
      const report = await rebuildLayersFromL0({
        storage, vector: collectorVector, readL0,
        llm: useLlm ? llmGateway ?? undefined : undefined,
        llmModel: useLlm ? 'llm-gateway' : undefined,
        useLlm,
        admin_user_id: gate.ctx.user_id, request_id: `req_l0_rebuild_${now}`, now, backup_confirmed: true,
      });
      // 只记计数与层级名：L0 原文、新旧正文一律不落日志
      actionLog('kernel', 'l0:rebuild-run', {
        scanned: report.total, rebuilt: report.rebuilt, l1_changed: report.rebuilt_l1_changed,
        purged: report.purged, deep_generated: report.deep_generated, deep_cleared: report.deep_cleared,
        llm: useLlm, llm_calls: report.llm_calls, refine_failed: report.refine_failed,
        protected_skipped: report.skipped_protected, unavailable_skipped: report.skipped_unavailable,
        failed: report.failed, dir: backupDir,
      });
      // 批次41-P：重建的 purge 分支同样是硬删行（rebuild.ts 的 deleteMemory），队列里即成幽灵。
      // 只在真删了行时才做一次全量对账——purged=0 是常态，不该为此白扫整本账本。
      if (report.purged > 0) void reconcileRefineQueueDir('l0-rebuild');
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });

  // ── L0-first 拦截标记（2026-11-17 用户拍板：不建独立备份文件）──────────────────
  // 质量门拦截条目以 bak_* 键落主 L0 库（blob.status='filtered' + 归属人）。
  // 权限：本人可查/可重判自己的（口径一：解锁写密钥后免审批直读）；管理员全量；
  // 旧数据无归属 → 仅管理员。所有查阅与重判都落审计。
  const filteredGateCheck = (blob: { owner_user_id?: string } | null, ctx: { user_id: string; role?: string }): string | null => {
    const isAdmin = ctx.role === 'admin';
    const isOwner = Boolean(blob?.owner_user_id && blob.owner_user_id === ctx.user_id);
    if (!isAdmin && !isOwner) {
      return '该条拦截记录不属于当前账号：仅本人或管理员可操作';
    }
    return null;
  };

  handleIpc(IPC.l0FilteredList, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0FilteredList);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const isAdmin = gate.ctx.role === 'admin';
      const all = l0BackupStore.listAll ? await l0BackupStore.listAll() : new Map();
      const items: Array<{
        id: string; sealed_at: number; owner: string; mine: boolean; project_id: string;
        source: string; filter_code: string; filter_reason: string;
      }> = [];
      let accepted_count = 0;
      for (const [id, blob] of all) {
        if (!id.startsWith('bak_')) { accepted_count++; continue; }
        const mine = Boolean(blob.owner_user_id && blob.owner_user_id === gate.ctx.user_id);
        if (!isAdmin && !mine) continue; // 旧数据无归属 → 仅管理员可见
        items.push({
          id, sealed_at: blob.sealed_at, owner: blob.owner_user_id ?? '', mine,
          project_id: blob.project_id ?? '', source: blob.source_agent ?? '',
          filter_code: blob.filter_code ?? '', filter_reason: blob.filter_reason ?? '',
        });
      }
      items.sort((a, b) => b.sealed_at - a.sealed_at);
      return {
        ok: true, role: isAdmin ? 'admin' : 'member',
        filtered_count: items.length, accepted_count,
        items: items.slice(0, 200), truncated: items.length > 200,
      };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0FilteredView, async (_e, backupId?: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0FilteredView);
    if (!gate.ok) return { ok: false, error: gate.error };
    const id = typeof backupId === 'string' ? backupId.trim() : '';
    try {
      if (!id.startsWith('bak_')) return { ok: false, error: '拦截标记条目 id 形状不合法' };
      const blob = await l0BackupStore.get(id);
      if (!blob || blob.status !== 'filtered') return { ok: false, error: '拦截标记条目不存在或已重判收尾' };
      const denied = filteredGateCheck(blob, gate.ctx);
      if (denied) {
        actionLog('kernel', 'l0:filtered-view-denied', { backup_id: id, user: gate.ctx.user_id, owner: blob.owner_user_id ?? null });
        return { ok: false, error: denied };
      }
      const content = await vault.decryptWithKey(blob.envelope);
      await storage.appendAudit({
        request_id: `req_l0fview_${Date.now()}`, action: 'l0_view', ts: Date.now(),
        project_id: blob.project_id, user_id: gate.ctx.user_id,
        detail: { source: 'filtered_marker', backup_id: id, via: 'self_read' },
      } as never);
      return { ok: true, content };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0FilteredRejudge, async (_e, backupId?: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0FilteredRejudge);
    if (!gate.ok) return { ok: false, error: gate.error };
    const id = typeof backupId === 'string' ? backupId.trim() : '';
    try {
      if (!id.startsWith('bak_')) return { ok: false, error: '拦截标记条目 id 形状不合法' };
      const blob = await l0BackupStore.get(id);
      if (!blob || blob.status !== 'filtered') return { ok: false, error: '拦截标记条目不存在或已重判收尾' };
      const denied = filteredGateCheck(blob, gate.ctx);
      if (denied) {
        actionLog('kernel', 'l0:filtered-rejudge-denied', { backup_id: id, user: gate.ctx.user_id, owner: blob.owner_user_id ?? null });
        return { ok: false, error: denied };
      }
      const plain = await vault.decryptWithKey(blob.envelope);
      // 先本地预判：避免把「仍会拦截」的原文交给 coreWrite 再落一条重复的 bak 标记。
      // 这里**故意只跑规则门**：人工「放行」是人的决定，不应该再被模型判定挡回来；
      // coreWrite 侧仍会走完整门（规则+模型），若模型坚持判无意义会再拦一次并如实记审计。
      const quality = checkL0ToL1Quality(plain);
      if (!quality.ok) {
        actionLog('kernel', 'l0:filtered-rejudge-still-blocked', { backup_id: id, code: quality.code ?? '', user: gate.ctx.user_id });
        return { ok: false, still_filtered: true, reason: quality.reason ?? '仍未通过质量门', error: `重判仍未通过质量门：${quality.reason ?? ''}` };
      }
      const now = Date.now();
      const r = await coreWrite(
        {
          content: plain,
          category: 'context',
          project_id: blob.project_id ?? 'P1',
          user_id: blob.owner_user_id,
          source_agent: blob.source_agent ? `${blob.source_agent}+rejudge` : 'l0-filtered-rejudge',
        },
        { storage, vector: collectorVector, account: tenantTriple, request_id: `req_l0frej_${now}`, now, l0: vault, l0Backup: l0BackupStore },
      );
      if (r.dedup.action === 'new' || r.dedup.action === 'grafted') {
        // 重判已有效落库（新增或嫁接）→ 收掉标记条目；原文已在主库有自己的 L0 密文
        await l0BackupStore.delete(id);
        await storage.appendAudit({
          request_id: `req_l0frej_${now}`, action: 'memory_op', ts: now, project_id: blob.project_id,
          user_id: gate.ctx.user_id, detail: { op: 'l0_filtered_rejudge', backup_id: id, mem_id: r.mem_id, dedup: r.dedup.action },
        } as never);
        actionLog('kernel', 'l0:filtered-rejudge-done', { backup_id: id, mem_id: r.mem_id, dedup: r.dedup.action, user: gate.ctx.user_id });
        return { ok: true, mem_id: r.mem_id, dedup: r.dedup.action };
      }
      actionLog('kernel', 'l0:filtered-rejudge-rejected', { backup_id: id, dedup: r.dedup.action, user: gate.ctx.user_id });
      return { ok: false, error: `重判写入被内核拒绝（${r.dedup.action}），标记条目保留` };
    } catch (e) { return l0Fail(e); }
  });

  // ── 口径一本人直读（2026-11-17 用户拍板）：解锁写密钥后免审批直读本人 L0 原文 ──────────
  // 与拦截卡同一模式：归属校验在主进程（blob.owner_user_id === 当前登录账号），密钥 gate 在 vault
  // （decryptWithKey：两把密钥都不在内存 → E_L0_LOCKED fail-closed）。查阅他人一律拒（§4.4.2）。
  handleIpc(IPC.l0SelfView, async (_e, memId?: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0SelfView);
    if (!gate.ok) return { ok: false, error: gate.error };
    const id = typeof memId === 'string' ? memId.trim() : '';
    try {
      if (!id || id.startsWith('bak_')) return { ok: false, error: '记忆 id 形状不合法（拦截标记条目请用拦截记录卡查阅）' };
      const blob = await l0Store.get(id);
      if (!blob) return { ok: false, error: '该记忆没有 L0 密文（可能早于拆库落成，或 L0 已随删除清理）' };
      if (!blob.owner_user_id) {
        return { ok: false, error: '该记录缺少归属元数据（历史数据）：本人直读不可用，请走授权申请（§4.4.2）' };
      }
      if (blob.owner_user_id !== gate.ctx.user_id) {
        actionLog('kernel', 'l0:self-view-denied', { mem_id: id, user: gate.ctx.user_id, owner: blob.owner_user_id });
        return { ok: false, error: '该 L0 记录不属于当前账号：查阅他人原文须先申请授权（§4.4.2）' };
      }
      const content = await vault.decryptWithKey(blob.envelope);
      await storage.appendAudit({
        request_id: `req_l0self_${Date.now()}`, action: 'l0_view', ts: Date.now(),
        project_id: blob.project_id, user_id: gate.ctx.user_id,
        detail: { source: 'self_read', mem_id: id },
      } as never);
      return { ok: true, content };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0SelfBrowse, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0SelfBrowse);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const all = l0Store.listAll ? await l0Store.listAll() : new Map<string, L0Blob>();
      const rows: Array<{ mem_id: string; content: string }> = [];
      let mine = 0;
      let no_owner = 0;
      let locked = false;
      for (const [id, blob] of all) {
        if (id.startsWith('bak_')) continue; // 拦截标记走专用卡，不混进本人列表
        if (!blob.owner_user_id) { no_owner++; continue; } // 存量无归属 → fail-closed 跳过（可在安全页回填）
        if (blob.owner_user_id !== gate.ctx.user_id) continue;
        mine++;
        try {
          rows.push({ mem_id: id, content: await vault.decryptWithKey(blob.envelope) });
        } catch (e) {
          // 密钥没解锁（E_L0_LOCKED）→ 整页如实报锁定；个别坏条目只跳过不拖垮全页
          if ((e as Error)?.message?.includes('E_L0_LOCKED') || (e as { code?: string })?.code === 'E_L0_LOCKED') locked = true;
        }
      }
      if (locked && rows.length === 0) {
        return { ok: false, locked: true, error: 'L0 密钥未解锁：请先在安全页解锁写密钥，再直读本人原文（§4.4.4）' };
      }
      await storage.appendAudit({
        request_id: `req_l0selfb_${Date.now()}`, action: 'l0_view', ts: Date.now(),
        user_id: gate.ctx.user_id,
        detail: { source: 'self_browse', mine, decrypted: rows.length, locked, no_owner },
      } as never);
      return { ok: true, mine, decrypted: rows.length, locked, no_owner, rows };
    } catch (e) { return l0Fail(e); }
  });

  // ── 存量 L0 归属回填（2026-11-17 用户拍板）────────────────────────────────────────
  // 预览：登录即可，只回数字统计（不含任何正文/密钥材料）。
  handleIpc(IPC.l0OwnerBackfillPreview, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0OwnerBackfillPreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const all = l0Store.listAll ? await l0Store.listAll() : new Map<string, L0Blob>();
      let total = 0, no_owner = 0, mine = 0, others = 0;
      for (const [id, blob] of all) {
        if (id.startsWith('bak_')) continue;
        total++;
        if (!blob.owner_user_id) no_owner++;
        else if (blob.owner_user_id === gate.ctx.user_id) mine++;
        else others++;
      }
      return { ok: true, total, no_owner, mine, others };
    } catch (e) { return l0Fail(e); }
  });

  // 执行：管理员 + 写密钥已解锁（现场确认闸门）+ 先给 L0 库文件做 .bak 备份；
  // 归属目标 = **管理员显式指定的账号**（home 账号表的 account 字段，通常选成员账号）——
  // 不再用执行者自己的账号：admin 与成员是两个账号，归给 admin 会让成员直读依旧读不到。
  handleIpc(IPC.l0OwnerBackfillRun, async (_e, sessionId?: string, targetUserId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0OwnerBackfillRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    const target = typeof targetUserId === 'string' ? targetUserId.trim() : '';
    try {
      if (!target || /[\s"'`]/.test(target)) {
        return { ok: false, error: '归属目标账号无效：请从账号列表中选择（不猜、不接受自由输入）' };
      }
      if (!vault.isWriteUnlocked()) {
        return { ok: false, error: 'L0 写密钥未解锁：请先在安全页解锁写密钥再执行回填（§4.4.4）' };
      }
      const all = l0Store.listAll ? await l0Store.listAll() : new Map<string, L0Blob>();
      const targets: Array<{ id: string; blob: L0Blob }> = [];
      for (const [id, blob] of all) {
        if (id.startsWith('bak_')) continue;
        if (!blob.owner_user_id) targets.push({ id, blob });
      }
      if (targets.length === 0) return { ok: true, backfilled: 0, backup: null, target };
      // 批量改写前先备份（项目不变量）：L0 库文件原样复制一份
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const backupPath = `${L0_DB_PATH}.before-owner-backfill-${stamp}.bak`;
      await copyFile(L0_DB_PATH, backupPath);
      let backfilled = 0;
      for (const { id, blob } of targets) {
        await l0Store.put(id, { ...blob, owner_user_id: target });
        backfilled++;
      }
      await storage.appendAudit({
        request_id: `req_l0bfill_${Date.now()}`, action: 'memory_op', ts: Date.now(),
        user_id: gate.ctx.user_id,
        detail: { op: 'l0_owner_backfill', backfilled, total: targets.length, target, backup: backupPath },
      } as never);
      actionLog('kernel', 'l0:owner-backfill-done', { backfilled, target, user: gate.ctx.user_id, backup: backupPath });
      return { ok: true, backfilled, backup: backupPath, target };
    } catch (e) { return l0Fail(e); }
  });

  // ── 批次37-G：L0 恢复码（忘记管理密码的唯一找回通道，一次性） ──────────────────
  // 卡面正文只能在主进程拼：l0Recovery.ts 引了 node:crypto，渲染层打包不了。
  // 码明文只在「发码那一次」的返回值里出现一次，之后任何接口都只回状态，绝不回显。
  handleIpc(IPC.l0RecoveryStatus, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RecoveryStatus);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      return { ok: true, ...(await vault.recoveryStatus()), has_pending_card: Boolean(pendingRecoveryCard) };
    } catch (e) { return l0Fail(e); }
  });

  /** 首启向导：一次建好 DEK + 管理密码包 + 恢复码包（已设过密码的库走「换发恢复码」） */
  handleIpc(IPC.l0RecoveryInit, async (_e, password?: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RecoveryInit);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const issued = await vault.initL0WithRecovery({ password: password ?? '', admin_user_id: gate.ctx.user_id });
      actionLog('kernel', 'l0:recovery-issued', { op: 'init', fingerprint: issued.fingerprint, user: gate.ctx.user_id });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) { return l0Fail(e); }
  });

  /** 换发一张新卡（卡被人看过 / 旧库首次发码）：需已解锁 L0 写密钥，否则等于给拿到文件的人免密发码 */
  handleIpc(IPC.l0RecoveryIssue, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RecoveryIssue);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const issued = await vault.rotateRecoveryCode({ admin_user_id: gate.ctx.user_id });
      actionLog('kernel', 'l0:recovery-issued', { op: 'rotate', fingerprint: issued.fingerprint, user: gate.ctx.user_id });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) { return l0Fail(e); }
  });

  /** 忘记管理密码 → 恢复码找回并当场设新密码；旧码当场作废，返回的是**新**码，必须重新导出卡 */
  handleIpc(IPC.l0Recover, async (_e, req?: { code?: string; newPassword?: string }, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Recover);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const issued = await vault.recoverWithCode({
        code: typeof req?.code === 'string' ? req.code : '',
        newPassword: typeof req?.newPassword === 'string' ? req.newPassword : '',
        admin_user_id: gate.ctx.user_id,
      });
      actionLog('kernel', 'l0:recovery-issued', { op: 'recover', fingerprint: issued.fingerprint, user: gate.ctx.user_id });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) { return l0Fail(e); }
  });

  /**
   * 导出恢复卡：实现抽到 `exportPendingRecoveryCard`（首启向导的强制导出走的是同一段真实现）。
   */
  handleIpc(IPC.l0RecoveryExport, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RecoveryExport);
    if (!gate.ok) return { ok: false, error: gate.error };
    return exportPendingRecoveryCard(gate.ctx.user_id);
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
    webchatAutoRef?.stop();
    webchatAutoRef = null;
    webchatIngestEndpoint = null;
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
  const view = () => ({
    summary: summarizeRefineQueue(loadRefineQueue(refineQueueDir), refineQueuePath()),
    engine: { loaded: Boolean(llmGateway), usable: Boolean(llmGateway?.usable()) },
  });
  handleIpc(IPC.refineState, async (_e, sessionId?: string) => {
    // 首页每 10s 轮询一次；未登录时按 info 记账（预期状态），避免「问题」面板堆满 no_session 警告。
    const gate = requireSession(sessionId, IPC.refineState, 'info');
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!refineQueueDir) return { ok: false, error: '补炼队列还没就绪（主进程启动中或数据根不可写）' };
    try {
      return { ok: true, ...view() };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.refineSetEnabled, async (_e, enabled: unknown, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.refineSetEnabled);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (typeof enabled !== 'boolean') return { ok: false, error: '需要一个布尔值（开 / 关）' };
    try {
      const state = loadRefineQueue(refineQueueDir);
      saveRefineQueue(refineQueueDir, { ...state, enabled, updated_at: Date.now() });
      actionLog('kernel', 'refine:set-enabled', { enabled, user: gate.ctx.user_id });
      return { ok: true, ...view() };
    } catch (e) { return l0Fail(e); }
  });
  // 批次41-I 后续：设置补炼每日额度（限额/不限额），仅管理员。载荷 = {enabled, rows?}
  handleIpc(IPC.refineSetCap, async (_e, payload: unknown, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.refineSetCap);
    if (!gate.ok) return { ok: false, error: gate.error };
    const p = (payload ?? {}) as { enabled?: unknown; rows?: unknown };
    if (typeof p.enabled !== 'boolean') return { ok: false, error: '需要一个 {enabled:boolean, rows?:number} 载荷' };
    if (p.enabled) {
      if (typeof p.rows !== 'number' || !Number.isFinite(p.rows) || p.rows < 1) {
        return { ok: false, error: '限额时 rows 必须是 ≥1 的数字' };
      }
    }
    try {
      const state = loadRefineQueue(refineQueueDir);
      const next = setRefineCap(state, { enabled: p.enabled, rows: typeof p.rows === 'number' ? p.rows : undefined });
      saveRefineQueue(refineQueueDir, next);
      // 只记布尔与计数：没有正文，且不限额时不落一个假的大数字
      actionLog('kernel', 'refine:set-cap', {
        cap_enabled: next.cap_enabled, cap_rows: next.cap_enabled ? next.cap_rows : null, user: gate.ctx.user_id,
      });
      return { ok: true, ...view() };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.refineBackfill, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.refineBackfill);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const { state, report } = enqueueRows(loadRefineQueue(refineQueueDir), await storage.listMemories({}));
      saveRefineQueue(refineQueueDir, state);
      actionLog('kernel', 'refine:backfill-run', { ...report, user: gate.ctx.user_id });
      return { ok: true, report, ...view() };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.refineRetryFailed, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.refineRetryFailed);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const { state, retried } = retryFailed(loadRefineQueue(refineQueueDir));
      saveRefineQueue(refineQueueDir, state);
      actionLog('kernel', 'refine:retry-failed', { retried, user: gate.ctx.user_id });
      return { ok: true, retried, ...view() };
    } catch (e) { return l0Fail(e); }
  });
}

/**
 * 批次62 UI 开关：A / B / C 三层状态读取与切换。
 * 读状态需要登录会话（返回的是本机真值：宿主 settings 里是否真装了钩子、网关端口是否真在跑、门禁当前值）；
 * 保存需要管理员（会改写宿主配置 / 起停本机端口 / 改变所有 Agent 的首步门禁强度）。
 */
function registerRecallHardIpc(): void {
  handleIpc(IPC.recallHardState, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.recallHardState);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!recallHard) return { ok: false, error: '硬前置召回还没就绪（主进程启动中或数据根不可写）' };
    return recallHard.state();
  });
  handleIpc(IPC.recallHardSet, async (_e, patch: unknown, sessionId?: string) => {
    // 2026-11-16 权限下放：A 宿主钩子 / C 内核门禁 对登录成员开放，B（网关+上游）仍需管理员。
    // 所以先过登录闸门，再按**字段**细分——不要退回 requireAdmin，那会把 A/C 一起锁死。
    const gate = requireSession(sessionId, IPC.recallHardSet);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!recallHard) return { ok: false, error: '硬前置召回还没就绪（主进程启动中或数据根不可写）' };
    const parsed = parseRecallHardPatch(patch);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    if (gate.ctx.role !== 'admin') {
      const forbidden = memberForbiddenFields(parsed.patch);
      if (forbidden.length > 0) {
        actionLog('ipc', IPC.recallHardSet, {
          denied: 'field_admin_only', user: gate.ctx.user_id, fields: forbidden.join(','),
        }, { level: 'warn' });
        return { ok: false, code: 'E_AUTH_FORBIDDEN', error: 'A / C 成员可改；B（LLM 网关与上游地址）仍需管理员' };
      }
    }
    try {
      const next = await recallHard.apply(parsed.patch);
      // 只记「改了哪几个字段」与三层真值，不记上游地址（可能带租户标识甚至密钥）
      actionLog('kernel', 'recall-hard:set', {
        user: gate.ctx.user_id,
        fields: Object.keys(parsed.patch),
        a_installed: next.a.installed, b_running: next.b.running, c_effective: next.c.effective,
      });
      return next;
    } catch (e) { return l0Fail(e); }
  });

  // ── 阶段 A：托盘常驻 / 开机自启（参数页两个开关） ─────────────────────────
  // 需会话：这两项改的是本机壳层行为（关窗是否退出、是否写系统登录项），
  // 不属于「只读观测」，所以和 recallHard 一样先过登录闸门。
  handleIpc(IPC.appShellState, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.appShellState);
    if (!gate.ok) return { ok: false, error: gate.error };
    return appShellStateView();
  });
  handleIpc(IPC.appShellSet, async (_e, patch: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.appShellSet);
    if (!gate.ok) return { ok: false, error: gate.error };
    const parsed = parseShellPatch(patch);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      updateShellSettings(parsed.patch);
    } catch (e) {
      // 写盘/注册表失败必须如实回执：报成功会让页面显示「已生效」而实际没落地
      const msg = String((e as Error)?.message ?? e);
      actionLog('app', 'appShell:set-fail', { error: msg }, { level: 'error' });
      return { ok: false, error: `保存失败：${msg}` };
    }
    actionLog('app', 'appShell:set', { user: gate.ctx.user_id, fields: Object.keys(parsed.patch) });
    return appShellStateView();
  });

  // ── 阶段 B：网页会话无头自动采集 ──────────────────────────────────────────
  // 需会话：会起隐藏浏览器、访问外部站点、把内容写进记忆库，不属于只读观测。
  const autoNotReady = { ok: false as const, error: '自动采集还没就绪（主进程启动中或初始化失败）' };
  handleIpc(IPC.webchatAutoState, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoState);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!webchatAutoRef) return autoNotReady;
    return webchatAutoRef.state();
  });
  handleIpc(IPC.webchatAutoSet, async (_e, patch: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoSet);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!webchatAutoRef) return autoNotReady;
    // 已有自定义站 key 要传进去：否则「新增站点同时勾选它」会被当成不支持的站点拒掉
    const known = (webchatAutoRef.state().config.customSites ?? []).map((s) => s.key);
    const parsed = parseAutoPatch(patch, known);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const next = webchatAutoRef.apply(parsed.patch);
    actionLog('collector', 'webchat-auto:set', { user: gate.ctx.user_id, fields: Object.keys(parsed.patch) });
    return next;
  });
  handleIpc(IPC.webchatAutoRun, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!webchatAutoRef) return autoNotReady;
    try {
      const summary = await webchatAutoRef.runNow();
      return { ok: true, busy: summary.busy === true, summary, state: webchatAutoRef.state() };
    } catch (e) {
      return { ok: false, error: `采集失败：${String((e as Error)?.message ?? e)}` };
    }
  });
  handleIpc(IPC.webchatAutoSweep, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoSweep);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!webchatAutoRef) return autoNotReady;
    try {
      const summary = await webchatAutoRef.sweepNow();
      return { ok: true, busy: summary.busy === true, summary, state: webchatAutoRef.state() };
    } catch (e) {
      return { ok: false, error: `补齐历史失败：${String((e as Error)?.message ?? e)}` };
    }
  });
  handleIpc(IPC.webchatAutoClearIssues, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoClearIssues);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!webchatAutoRef) return autoNotReady;
    // 真修复：对异常站点真重采一轮（几十秒），只认新采到的结果；仍失败如实保留。
    const r = await webchatAutoRef.repairIssues();
    actionLog('collector', 'webchat-auto:repair-issues-ipc', {
      user: gate.ctx.user_id, fixed: r.fixed, stillFailed: r.stillFailed, sites: r.sites.join(','),
      // busy=上一轮还在跑、本次没执行：与「修了但没效果」必须能分开查
      busy: r.busy === true,
    });
    return {
      ok: true, busy: r.busy === true, error: r.error,
      fixed: r.fixed, stillFailed: r.stillFailed, sites: r.sites, state: r.state,
    };
  });
  handleIpc(IPC.webchatAutoLogin, async (_e, site: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoLogin);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!webchatAutoRef) return autoNotReady;
    if (typeof site !== 'string' || !site) return { ok: false, error: '站点必填' };
    const r = await webchatAutoRef.openLogin(site);
    actionLog('collector', 'webchat-auto:login-open', { site, ok: r.ok });
    return r;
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
  // 批次47 P0-3：读写通道也需登录会话（此前只有删除/审计写有闸门，读与 putMemory 匿名可用）
  const rw = createStorageReadWriteHandlers({
    storage,
    requireSession: (sessionId, channel) => requireDataPlaneSession(sessionId, channel),
    // 批次48 A7：归属校验按 home server 会话真源判定（不接受渲染层自报租户）
    getSessionContext: (sessionId) => {
      const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
      return sid ? homeServerRef?.getSessionContext(sid) ?? null : null;
    },
  });
  // 统一写权限：deleteMemory / appendAudit / createProject 与 storageIpc.putMemory 共用同一判据。
  const authorize = (
    mutation: Parameters<typeof authorizeStorageMutation>[0]['mutation'],
    sessionId: unknown,
    channel: string,
    incoming?: unknown,
    existing?: unknown,
    project?: unknown,
    existingProject?: unknown,
  ) => {
    const ctx = requireSessionContext(sessionId, channel);
    const verdict = authorizeStorageMutation({ mutation, incoming, existing, project, existingProject, session: ctx });
    if (!verdict.ok) throw new Error(verdict.reason);
    return { ctx, verdict };
  };
  // P1-4：管理员普通数据读取留痕（IPC 数据面与 HTTP 同口径）。
  const recordAdminRead = async (
    ctx: TenantContext, method: string, count: number, target?: string,
  ): Promise<void> => {
    if (ctx.role !== 'admin') return;
    try {
      await storage.appendAudit({
        request_id: `req_admin_read_${ulid()}`,
        action: 'admin_read',
        form: 'desktop',
        enterprise_id: ctx.enterprise_id,
        team_id: ctx.team_id,
        user_id: ctx.user_id,
        ts: Date.now(),
        detail: { method, count, ...(target ? { target } : {}) },
      });
    } catch (e) {
      actionLog('ipc', 'admin-read-audit-failed', { method, error: String((e as Error)?.message ?? e) });
    }
  };
  handleIpc(IPC.storagePutMemory, async (_e, m, sessionId?: unknown) => {
    const r = await rw.putMemory(m, sessionId);
    // auto_export=all：桌面端任意写入后增量重投影（与 share_write 后触发同一条导出路径）
    try {
      const cfg = loadShareConfig(USER_DATA).config;
      if (cfg.enabled && cfg.auto_export === 'all') {
        setTimeout(() => {
          void exportShare({ root: USER_DATA, storage, config: cfg }, { mode: 'incremental' })
            .then((out) => {
              if (!out.ok) actionLog('kernel', 'share:auto-export-failed', { code: out.error?.code, message: out.error?.message }, { level: 'warn' });
            })
            .catch((e) => actionLog('kernel', 'share:auto-export-failed', { error: String((e as Error)?.message ?? e) }, { level: 'warn' }));
        }, 0).unref?.();
      }
    } catch {
      /* 自动导出失败不影响写入 */
    }
    // 批次48 A16：参数快照写入后立即刷新反代理记账（后续路由/审计用新值，无需重启）
    // T6：同挂点热刷 hybrid 开关（参数页保存即时生效，无需重启）
    const content = (m as { content?: unknown } | null)?.content;
    if (typeof content === 'string' && content.startsWith(PARAMS_PREF_PREFIX)) {
      await refreshProxyAccounting();
      await refreshHybridFlags();
    }
    return r;
  });
  handleIpc(IPC.storageGetMemory, async (_e, id, sessionId?: unknown) => {
    const row = await rw.getMemory(id, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageGetMemory);
    await recordAdminRead(ctx, 'getMemory', row == null ? 0 : 1, typeof id === 'string' ? id : undefined);
    return row;
  });
  handleIpc(IPC.storageListMemories, async (_e, f, sessionId?: unknown) => {
    const rows = await rw.listMemories(f, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageListMemories);
    await recordAdminRead(ctx, 'listMemories', rows.length);
    return rows;
  });
  handleIpc(IPC.storageDeleteMemory, async (_e, id, sessionId?: unknown) => {
    const { ctx } = authorize('deleteMemory', sessionId, IPC.storageDeleteMemory, undefined, undefined);
    const r = await storage.deleteMemory(id as string);
    // 硬删必须留审计：此前 IPC 删除无权限校验也无记录，成员可静默销毁任意记忆。
    try {
      await storage.appendAudit({
        request_id: `req_del_${ulid()}`,
        action: 'audit_delete',
        form: 'desktop',
        enterprise_id: ctx.enterprise_id,
        team_id: ctx.team_id,
        user_id: ctx.user_id,
        ts: Date.now(),
        detail: { op: 'delete_memory', mem_id: String(id) },
      });
    } catch (e) {
      actionLog('ipc', 'storage-delete-audit-failed', { mem_id: String(id), error: String((e as Error)?.message ?? e) });
    }
    // 批次41-C：硬删后同 id 的补炼队列条目即成幽灵，摘掉（热路径只删这一个，不触发全量对账）
    removeRefineQueueRow(id as string);
    return r;
  });
  handleIpc(IPC.storageAppendAudit, (_e, a, sessionId?: unknown) => {
    // 审计写权限统一：成员只允许普通内核动作，租户/user_id 强制取会话；
    // 管理/安全动作仍只允许 admin。修复 IPC 成员伪造 security_change 的缺口。
    const { verdict } = authorize('appendAudit', sessionId, IPC.storageAppendAudit, a);
    const stamped = verdict.record ?? a;
    validateAuditRecord(stamped);
    return storage.appendAudit(stamped as Parameters<typeof storage.appendAudit>[0]);
  });
  handleIpc(IPC.storageQueryAudit, async (_e, f, sessionId?: unknown) => {
    const rows = await rw.queryAudit(f, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageQueryAudit);
    await recordAdminRead(ctx, 'queryAudit', rows.length);
    return rows;
  });
  handleIpc(IPC.storageCountAudit, async (_e, f, sessionId?: unknown) => {
    const n = await rw.countAudit(f, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageCountAudit);
    await recordAdminRead(ctx, 'countAudit', n);
    return n;
  });
  // ── 批次81：列表页只读投影 / 审计聚合 / 记忆精简投影 ──
  // 目的：整本账本（audit 35.3MB / memories 53.1MB）不再每次跨进程搬，渲染层只拿投影/聚合。
  // 三通道与 queryAudit 同一会话闸门、同一租户可见性过滤；明细页仍走 storage:queryAudit 取全量。
  handleIpc(IPC.storageQueryAuditLite, async (_e, f, sessionId?: unknown) => {
    const rows = await rw.queryAuditLite(f, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageQueryAuditLite);
    await recordAdminRead(ctx, 'queryAuditLite', rows.length);
    return rows;
  });
  handleIpc(IPC.storageAuditDigest, async (_e, o, sessionId?: unknown) => {
    const d = await rw.auditDigest(o, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageAuditDigest);
    await recordAdminRead(ctx, 'auditDigest', d.total);
    return d;
  });
  handleIpc(IPC.storageListMemoriesLean, async (_e, f, mode?: unknown, sessionId?: unknown) => {
    const rows = await rw.listMemoriesLean(f, mode, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageListMemoriesLean);
    await recordAdminRead(ctx, 'listMemoriesLean', rows.length);
    return rows;
  });
  // 2026-12-12：首页整页聚合 —— 主进程一次读全量账本并算好四卡/图谱/层级/最近入库，
  // 渲染层只收数字与最多 120 个图谱节点（不再为首页搬 9,209 行精简记忆）。
  handleIpc(IPC.storageHomeDigest, async (_e, o, sessionId?: unknown) => {
    const d = await rw.homeDigest(o, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageHomeDigest);
    await recordAdminRead(ctx, 'homeDigest', d.facts.memories);
    return d;
  });
  // ── 批次46-D6 / 批次49 P1-9：项目注册表（多用户三池基础）──
  // 创建是全局注册表变更（可决定他人可见性），仅管理员；读按会话可见性过滤，避免成员枚举 user 私池。
  handleIpc(IPC.storageCreateProject, (_e, input, sessionId?: unknown) => {
    const { verdict } = authorize('createProject', sessionId, IPC.storageCreateProject, input);
    return storage.createProject((verdict.record ?? input) as Parameters<typeof storage.createProject>[0]);
  });
  handleIpc(IPC.storageGetProject, async (_e, id, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.storageGetProject);
    const p = await storage.getProject(id as string);
    const visible = p && projectVisibleToSession(p, ctx) ? p : null;
    await recordAdminRead(ctx, 'getProject', visible == null ? 0 : 1, typeof id === 'string' ? id : undefined);
    return visible;
  });
  handleIpc(IPC.storageListProjects, async (_e, f, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.storageListProjects);
    const rows = await storage.listProjects(f as Parameters<typeof storage.listProjects>[0]);
    const visible = rows.filter((p) => projectVisibleToSession(p, ctx));
    await recordAdminRead(ctx, 'listProjects', visible.length);
    return visible;
  });
  handleIpc(IPC.storageOpenMemoryFile, async (_e, memId: string, sessionId?: unknown) => {
    try {
      const ctx = requireSessionContext(sessionId, IPC.storageOpenMemoryFile);
      // 记忆 ID 仅允许安全字符（防路径穿越：memId 直接进导出文件名）
      if (typeof memId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(memId)) {
        return { ok: false, error: 'invalid memory id' };
      }
      const m = await storage.getMemory(memId);
      if (!m) return { ok: false, error: 'Memory not found (may have been deleted)' };
      // 导出等同于读取正文：必须与读通道同一套租户/用户边界，不能凭 memId 越权导出他人记忆。
      if (!memoryVisibleToSession(m, ctx)) return { ok: false, error: '无权导出该记忆' };
      const exportDir = classifiedDir(USER_DATA, 'memories-export');
      await mkdir(exportDir, { recursive: true });
      const filePath = join(exportDir, `${memId}.json`);
      await writeFile(filePath, JSON.stringify(m, null, 2), 'utf8');
      const err = await shell.openPath(filePath);
      if (err) return { ok: false, error: err };
      return { ok: true, path: filePath };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // 账本位置（「记忆存储在哪」卡片）：真实路径 + 来源（全局数据根）
  // P1-9：本机绝对路径属环境信息，仅登录会话可读（不向匿名渲染层暴露数据根布局）。
  handleIpc(IPC.storageLocation, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.storageLocation);
    return {
      path: DB_PATH,
      source: 'dataRoot',
    };
  });
  // 宿主真扫（discover 真实化）：主进程执行真实进程/配置探测，绝不返回伪造命中
  // P1-2：真扫一次最多返回 200 个真实进程名（本机信息面），纳入登录会话闸门
  handleIpc(IPC.hostScanRun, (_e, sessionId?: unknown) => {
    requireDataPlaneSession(sessionId, IPC.hostScanRun);
    return scanHost();
  });
  handleIpc(IPC.hostAgentDetectRun, (_e, sessionId?: unknown) => {
    requireDataPlaneSession(sessionId, IPC.hostAgentDetectRun);
    return detectLocalAgents();
  });
  // T1（数据使用门禁 · 按实际场景收缩）：读本机 Agent 配置属本机信息面 → 需登录会话
  // （admin/member 均放行，admin 强制打 admin_override 审计标）
  handleIpc(IPC.hostAgentDetectConfig, (_e, agentName, sessionId?: unknown) => {
    const gate = requireDataUse(sessionId, IPC.hostAgentDetectConfig);
    if (!gate.ok) return { ok: false, error: gate.error };
    return hostAgentConfig(agentName as string);
  });
  // 批次26-B P1-3：租户三元组由主进程按会话下发（真实源 = home server 会话），渲染层不再自报 mam.tenant.v1
  handleIpc(IPC.tenantGet, (_e, sessionId?: unknown) => {
    const gate = requireSession(sessionId, IPC.tenantGet);
    if (!gate.ok) return { ok: false, error: gate.error };
    return {
      ok: true,
      tenant: { user_id: gate.ctx.user_id, team_id: gate.ctx.team_id, enterprise_id: gate.ctx.enterprise_id },
    };
  });
  // ── T2（管理员与成员权限设计 §6.1）：机器级 tenant.json 三读一写 ─────────────
  // tenant:read：读机器级真源文件（与 tenant:get 的登录会话三元组是两套值，页面须各自标明，禁止合成一套）
  handleIpc(IPC.tenantRead, (_e, sessionId?: unknown) => {
    const gate = requireSession(sessionId, IPC.tenantRead);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      return { ok: true, tenant: readTenantFile(USER_DATA) };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // tenant:set：仅管理员 + 逐字口令 TENANT；入参只接受三元组（normalizeTenantTriple 过滤多余字段）；
  // 写前备份成功才允许写；审计 app:tenant-set 含新旧值 / 操作者 / request_id，不记任何密钥。重启后生效（tenantTriple 是启动期快照）。
  handleIpc(IPC.tenantSet, async (_e, next?: unknown, confirm?: unknown, requestId?: unknown, sessionId?: unknown) => {
    const gate = requireAdmin(sessionId, IPC.tenantSet);
    if (!gate.ok) return { ok: false, error: gate.error, code: gate.code };
    if (confirm !== 'TENANT') {
      actionLog('ipc', IPC.tenantSet, { denied: 'confirm_required' }, { level: 'warn' });
      return { ok: false, error: '二次确认未通过：需逐字输入 TENANT 才允许改写本机数据身份' };
    }
    try {
      const r = writeTenant(USER_DATA, next);
      actionLog('app', 'tenant-set', {
        old: r.prev, new: r.next, user: gate.ctx.user_id,
        request_id: typeof requestId === 'string' && requestId ? requestId : undefined,
        backup_file: r.backupFile, restart_required: true,
      });
      return { ok: true, prev: r.prev, next: r.next, backup_file: r.backupFile, restart_required: true };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // tenant:normalize：仅管理员；按 45-A2 口径把存量账本 team_id/enterprise_id 归一到 tenant.json 规范值
  //（user_id 保留）。mismatched=0 零写盘；有差异必须先备份成功才动账本，绝不无备份改用户数据。
  handleIpc(IPC.tenantNormalize, async (_e, requestId?: unknown, sessionId?: unknown) => {
    const gate = requireAdmin(sessionId, IPC.tenantNormalize);
    if (!gate.ok) return { ok: false, error: gate.error, code: gate.code };
    const target = { team_id: tenantTriple.team_id, enterprise_id: tenantTriple.enterprise_id };
    try {
      const preview = await scanRowsForTenantNormalize(storage, target);
      if (preview.mismatched === 0) {
        actionLog('app', 'tenant-normalize-clean', { total: preview.total, target, user: gate.ctx.user_id });
        return { ok: true, total: preview.total, mismatched: 0, normalized: 0, backup_dir: null };
      }
      const dir = await backupBeforeKernelChange('tenant-normalize', 'ledger:tenant-backup');
      const now = Date.now();
      const report = await normalizeTenantFields({
        storage, target, admin_user_id: tenantTriple.user_id,
        request_id: typeof requestId === 'string' && requestId ? requestId : `req_tenant_norm_${now}`,
        now, backup_confirmed: true,
      });
      actionLog('app', 'tenant-normalize', {
        total: report.total, mismatched: report.mismatched, normalized: report.normalized,
        failed: report.failed, target, backup_dir: dir, user: gate.ctx.user_id,
      });
      return {
        ok: true, total: report.total, mismatched: report.mismatched, normalized: report.normalized,
        failed: report.failed, tombstones: report.tombstones, backup_dir: dir,
      };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // ── OB（个人记忆账号绑定 UI 化）───────────────────────────────────────────
  // owner-bindings:read：登录即可读。绑定值本身非敏感（账号名 + 内核用户标识），且成员需要看到
  // 「自己绑没绑」才能理解个人记忆为什么 agent 召回不到。同时回报生效来源：env 覆盖优先于文件。
  handleIpc(IPC.ownerBindingsRead, (_e, sessionId?: unknown) => {
    const gate = requireSession(sessionId, IPC.ownerBindingsRead);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const bindings = loadOwnerBindings(USER_DATA);
      const envRaw = process.env.MAM_PERSONAL_OWNER_BINDINGS;
      const envOverride = typeof envRaw === 'string' && !!envRaw.trim();
      // env 接管时同时回传实际生效的 env 绑定：卡上必须显示「谁真的在生效」，
      // 不能只回文件空表让用户看到「暂无绑定」却不知道召回其实按 env 在走。
      let envBindings: { account: string; kernel_user_id: string }[] = [];
      if (envOverride) {
        try {
          envBindings = parsePersonalOwnerBindings(envRaw);
        } catch {
          envBindings = []; // env 值损坏：bootstrap 已有 bad 告警行，这里如实回空表
        }
      }
      return {
        ok: true,
        bindings,
        source: envOverride ? 'env' : 'file',
        kernel_user_id: tenantTriple.user_id,
        env_override: envOverride,
        env_bindings: envBindings,
      };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // owner-bindings:set：仅管理员 + 逐字口令 BIND + 校验（重复账号/重复目标拒绝）+
  // 机器级归属校验（每条 kernel_user_id 必须等于本机 tenant.json 的 user_id，防绑到不存在的目标）+
  // 写前备份 + 审计 + 重启生效提示（绑定在 bootstrap 一次性加载进 personalOwnerBindings）。
  handleIpc(IPC.ownerBindingsSet, async (_e, next?: unknown, confirm?: unknown, requestId?: unknown, sessionId?: unknown) => {
    const gate = requireAdmin(sessionId, IPC.ownerBindingsSet);
    if (!gate.ok) return { ok: false, error: gate.error, code: gate.code };
    if (confirm !== 'BIND') {
      actionLog('ipc', IPC.ownerBindingsSet, { denied: 'confirm_required' }, { level: 'warn' });
      return { ok: false, error: '二次确认未通过：需逐字输入 BIND 才允许改写个人记忆账号绑定' };
    }
    try {
      const validated = normalizeOwnerBindingsInput(next);
      const bad = validated.find((b) => b.kernel_user_id !== tenantTriple.user_id);
      if (bad) {
        return { ok: false, error: `绑定目标「${bad.kernel_user_id}」不是本机内核用户标识（本机为 ${tenantTriple.user_id}）——绑到别的目标永远不会生效，已拒绝` };
      }
      const r = writeOwnerBindings(USER_DATA, validated);
      actionLog('app', 'owner-bindings-set', {
        old: r.prev, new: r.next, user: gate.ctx.user_id,
        request_id: typeof requestId === 'string' && requestId ? requestId : undefined,
        backup_file: r.backupFile || undefined, restart_required: true,
      });
      return { ok: true, prev: r.prev, next: r.next, backup_file: r.backupFile || undefined, restart_required: true };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
}

// ── §6e 首启向导 IPC（批次37-B）────────────────────────────────────────────
// 向导跑在登录之前，所以这几条通道**不带会话**：门禁换成「本机此刻还没有需要保护的东西」——
// 设 L0 管理密码只在密钥环尚无 admin_wrap 时放行（那时 L0 库里没有任何密文，设密码不是越权）；
// 一旦 admin_wrap 存在，改密码/换发码一律回到 l0:recovery* 的管理员口径，向导只剩「导出这一张卡」。
// 恢复码只在发那一次返回；日志只记指纹（8 位散列）与目录，绝不记密码、绝不记码。
//
// 批次58：向导新增两个**可选**步骤（两个备份路径 / 精炼大模型）。它们同样没有会话，
// 门禁统一用「向导还没走完」这条更硬的本机判据（指针 setupDone !== true）：
// 走完之后 setup:setBackup / setup:llm* 一律拒绝，正规入口回到 backup:*（需管理员）与 llm:*（需管理员）。
const trimStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** 向导是否还开着（= 本机首启设置尚未完成）；所有 setup:* 写通道共用这一条 */
function wizardOpen(): boolean {
  return !isSetupComplete(readSetupPointer());
}

/** 精炼引擎草稿：预设厂商（preset）或自定义 OpenAI 兼容端点（name + baseURL），外加模型名与密钥 */
interface LlmSetupDraft {
  preset?: string;
  name?: string;
  baseURL?: string;
  model?: string;
  apiKey?: string;
}

/**
 * 把草稿折算成「如果现在保存，会得到什么配置」——**纯内存**，不落盘。
 * 拨测与保存都走这一条：先测后存，两次算法同一真源，不会出现「测的是 A 存的是 B」。
 * 自定义引擎按 baseURL 复用既有条目（重复点「测试」不会在配置里堆一串同地址副本）。
 */
function llmDraftInto(
  cfg: LlmGatewayConfig,
  draft: LlmSetupDraft,
): { ok: true; cfg: LlmGatewayConfig; id: string; apiKey: string } | { ok: false; error: string } {
  const model = trimStr(draft.model);
  const apiKey = trimStr(draft.apiKey);
  const preset = draft.preset ? LLM_PRESETS.find((p) => p.preset === draft.preset) ?? null : null;
  let id = '';
  let next = cfg;
  if (preset) {
    id = preset.preset;
    if (!cfg.engines.some((e) => e.id === id)) next = mergeLlmConfig(cfg, { add: { preset: id } }).cfg;
    if (!model) return { ok: false, error: '请填写模型名（精炼要指定具体模型，不能留空）' };
  } else {
    const name = trimStr(draft.name);
    const baseURL = trimStr(draft.baseURL);
    if (!name || !baseURL) return { ok: false, error: '自定义引擎请填写名称与 baseURL（OpenAI 兼容地址）' };
    if (!model) return { ok: false, error: '请填写模型名（精炼要指定具体模型，不能留空）' };
    const existing = cfg.engines.find((e) => e.baseURL === baseURL);
    if (existing) {
      id = existing.id;
      next = mergeLlmConfig(cfg, { engines: [{ id, name }] }).cfg;
    } else {
      const before = new Set(cfg.engines.map((e) => e.id));
      next = mergeLlmConfig(cfg, { add: { name, baseURL, model } }).cfg;
      id = next.engines.find((e) => !before.has(e.id))?.id ?? '';
    }
    if (!id) return { ok: false, error: '无法登记自定义引擎：请检查 baseURL 是否合法' };
  }
  // 模型名与（预设时允许改的）地址：预设引擎的 baseURL 以预设为准，用户只改模型
  next = mergeLlmConfig(next, { engines: [{ id, model }] }).cfg;
  const eng = next.engines.find((e) => e.id === id);
  if (eng?.needsKey && !apiKey) return { ok: false, error: '该厂商需要 API Key：请填写后再测试' };
  return { ok: true, cfg: next, id, apiKey };
}

function registerSetupIpc(vault: L0Vault, staticPort: number): void {
  handleIpc(IPC.setupState, async () => {
    const pointer = readSetupPointer();
    const paths = pointer ? resolveLibraryPaths(pointer) : LIB_PATHS;
    // 密钥环读不动（损坏）时按「没设过密码」如实回显，让向导给出真实下一步，而不是把用户卡死
    const vaultStatus = await vault.status().catch(() => null);
    const recovery = await vault.recoveryStatus().catch(() => null);
    const backupCfg = loadBackupConfig();
    const llmView = llmEngineViews(loadLlmConfig(USER_DATA), loadLlmKeys(USER_DATA));
    return {
      ok: true,
      setup_done: isSetupComplete(pointer),
      dirs_set: hasLibraryDirs(pointer),
      ledger_dir: paths.ledgerDir,
      l0_dir: paths.l0Dir,
      same_dir: samePath(paths.ledgerDir, paths.l0Dir),
      ledger_file: libraryFileState(paths.ledgerDir, LEDGER_FILE_NAME),
      l0_file: libraryFileState(paths.l0Dir, L0_FILE_NAME),
      has_admin_password: Boolean(vaultStatus?.has_admin_wrap),
      write_unlocked: Boolean(vaultStatus?.write_unlocked),
      has_recovery: Boolean(recovery?.has_recovery),
      card_pending: Boolean(pendingRecoveryCard),
      card_exported: recoveryCardExported,
      fingerprint: pendingRecoveryCard?.fingerprint ?? recovery?.fingerprint ?? '',
      // ── 批次58 新增两步的回显（可选步骤也要如实回显，页面不能自己猜「做没做」）──
      backup: {
        ledger_dir: backupCfg.ledgerDir ?? '',
        l0_dir: backupCfg.l0Dir ?? '',
        shared_dir: backupCfg.dir ?? '',
        default_dir: classifiedDir(USER_DATA, 'backups'),
        enabled: backupCfg.enabled,
        hour: backupCfg.hour,
        minute: backupCfg.minute,
        keep_count: backupCfg.keepCount,
      },
      llm: {
        usable: Boolean(llmGateway),
        skipped: pointer?.llmSkipped === true,
        engines: llmView.engines.map((e) => ({
          id: e.id, name: e.name, model: e.model, enabled: e.enabled,
          keySet: e.keySet, lastProbeOk: e.lastProbeOk, lastLatencyMs: e.lastLatencyMs,
        })),
        presets: llmView.presets,
      },
    };
  });

  /**
   * 改选两库位置（向导里唯一的「选错了想重来」出口）：重跑第一段对话框 → 写指针 → 重启。
   * 只改位置，不动文件（下一轮启动的 `adoptLibraryFilesIntoPlace` 负责把库补送到新目录，不删源）。
   */
  handleIpc(IPC.setupReselectDirs, async () => {
    // P2-03（2026-12-18）：与其它 setup 写通道一致，首启向导完成后一律拒绝重选两库位置。
    // 旧实现无此门禁——已登录页面仍可写指针 → app.relaunch() → app.exit(0)，非预期重启并改库位置。
    if (!wizardOpen()) {
      actionLog('dataRoot', 'setup:dirs-reselect-denied', { reason: 'wizard_closed' }, { level: 'warn' });
      return { ok: false, error: '首启设置已完成，改选数据位置请走物理迁移' };
    }
    const pointer = readSetupPointer();
    const dirs = await chooseLibraryDirs(pointer?.root ?? USER_DATA);
    if (!dirs) return { ok: false, canceled: true, error: '未选择目录：保持原位置不变' };
    const next: DataRootPointer = {
      ...(pointer ?? { version: DATA_ROOT_POINTER_VERSION, root: USER_DATA, updatedAt: '' }),
      ledgerDir: dirs.ledgerDir, l0Dir: dirs.l0Dir,
    };
    if (!persistPointer(next)) return { ok: false, error: '无法写入数据位置指针：请检查该目录是否可写' };
    actionLog('dataRoot', 'setup:dirs-set', { ledgerDir: dirs.ledgerDir, l0Dir: dirs.l0Dir, reselect: true });
    try {
      app.relaunch();
    } catch (e) {
      console.error('[setup] relaunch failed', e);
    }
    app.exit(0);
    return { ok: true, relaunch: true };
  });

  /** 首启设 L0 管理密码：一次建好 DEK + 密码包 + 恢复码包，码只在这里出现一次 */
  handleIpc(IPC.setupSetL0Password, async (_e, password?: string) => {
    if (password !== undefined && typeof password !== 'string') {
      return { ok: false, error: '管理密码必须是字符串' };
    }
    if ((await vault.status().catch(() => null))?.has_admin_wrap) {
      actionLog('dataRoot', 'setup:set-password-denied', { reason: 'already_set' }, { level: 'warn' });
      return { ok: false, error: '本机已设过 L0 管理密码：请在「安全」页用恢复码找回，向导不再改密码' };
    }
    try {
      const issued = await vault.initL0WithRecovery({ password: password ?? '', admin_user_id: 'setup:first-run' });
      actionLog('kernel', 'l0:recovery-issued', { op: 'init', fingerprint: issued.fingerprint, user: 'setup:first-run' });
      actionLog('dataRoot', 'setup:l0-password-set', { fingerprint: issued.fingerprint });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) { return l0Fail(e); }
  });

  /**
   * 密码已设但恢复卡没导出就重启（码明文只给过一次，本进程已经没有了）：
   * 用管理密码当场解锁 → 换发一张**新**码 → 立刻锁回去。旧码随之作废，不留下「旧卡还能用」的窗口。
   */
  handleIpc(IPC.setupRegenCode, async (_e, password?: string) => {
    if ((await vault.status().catch(() => null))?.has_admin_wrap !== true) {
      return { ok: false, error: '尚未设置 L0 管理密码：请先完成上一步' };
    }
    try {
      await vault.unlockWrite({ password: password ?? '', admin_user_id: 'setup:first-run' });
      const issued = await vault.rotateRecoveryCode({ admin_user_id: 'setup:first-run' });
      await vault.lockWrite({ admin_user_id: 'setup:first-run' });
      actionLog('kernel', 'l0:recovery-issued', { op: 'rotate', fingerprint: issued.fingerprint, user: 'setup:first-run' });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) {
      void vault.lockWrite({ admin_user_id: 'setup:first-run' }).catch(() => undefined);
      return l0Fail(e);
    }
  });

  /** 导出恢复卡：与批次37-G 同一段实现（原生另存为，日志只有文件名/字节/指纹） */
  handleIpc(IPC.setupExportCard, async () => exportPendingRecoveryCard('setup:first-run'));

  /**
   * 批次58 可选步骤①：为某一组备份挑目录（记忆库组 / 原数据库组）。
   * 只回目录、不落配置——用户在页面上还可能改主意，真正落盘统一走 setup:setBackup。
   * 校验用与数据根同一真源（绝对路径、拒 UNC/相对、可写探针），不另立一套判据。
   */
  handleIpc(IPC.setupChooseBackupDir, async (_e, group?: string) => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成：备份位置请到「记忆库」页修改' };
    const g = group === 'l0' ? 'l0' : 'ledger';
    const cfg = loadBackupConfig();
    const current = (g === 'ledger' ? cfg.ledgerDir : cfg.l0Dir) || cfg.dir || classifiedDir(USER_DATA, 'backups');
    const pick = await dialog.showOpenDialog({
      title: g === 'ledger' ? '选择记忆库备份目录' : '选择原数据库备份目录',
      defaultPath: existsSync(current) ? current : undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false, canceled: true, error: '未选择目录：保持原设置不变' };
    const v = validateDataRootPath(pick.filePaths[0]);
    if (!v.ok) return { ok: false, error: v.error };
    const w = ensureDirWritable(v.root);
    if (!w.ok) return { ok: false, error: `${v.root}\n${w.error}` };
    return { ok: true, group: g, dir: v.root };
  });

  /**
   * 批次58 可选步骤①落盘：两组备份目录 + 是否开启定时自动备份。
   * 空字符串 = 清空该组（回落到共用 dir / 默认目录），不是一个「空路径」。
   * 警告不阻断：备份目录与库同目录、或落在数据根里时如实提示「事故时会一起没」，但用户有权这么选。
   */
  handleIpc(IPC.setupSetBackup, async (_e, patch?: { ledgerDir?: unknown; l0Dir?: unknown; enabled?: unknown }) => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成：备份位置请到「记忆库」页修改' };
    const cfg = loadBackupConfig();
    const warnings: string[] = [];
    const next = { ...cfg };
    for (const key of ['ledgerDir', 'l0Dir'] as const) {
      if (patch?.[key] === undefined) continue;
      const raw = trimStr(patch[key]);
      if (!raw) { delete next[key]; continue; }
      const v = validateDataRootPath(raw);
      if (!v.ok) return { ok: false, error: `${key === 'ledgerDir' ? '记忆库' : '原数据库'}备份目录不可用：${v.error}` };
      const w = ensureDirWritable(v.root);
      if (!w.ok) return { ok: false, error: `${key === 'ledgerDir' ? '记忆库' : '原数据库'}备份目录不可写：${w.error}` };
      (next as Record<string, unknown>)[key] = v.root;
      const libDir = key === 'ledgerDir' ? LIB_PATHS.ledgerDir : LIB_PATHS.l0Dir;
      if (samePath(v.root, libDir)) warnings.push(`${key === 'ledgerDir' ? '记忆库' : '原数据库'}备份与库在同一目录：同一次事故里会一起没`);
      else if (samePath(v.root, USER_DATA)) warnings.push('备份目录就是数据根：整个目录出问题时备份也跟着没');
    }
    if (typeof patch?.enabled === 'boolean') next.enabled = patch.enabled;
    // 设了任一备份目录就默认把定时备份打开（否则「设了路径」等于没设，用户以为已在备份）
    if ((next.ledgerDir || next.l0Dir) && typeof patch?.enabled !== 'boolean') next.enabled = true;
    try {
      saveBackupConfig(next);
    } catch (e) {
      return { ok: false, error: `备份设置没保存：${String((e as Error)?.message ?? e)}` };
    }
    actionLog('dataRoot', 'setup:backup-set', {
      ledgerDir: next.ledgerDir ?? '', l0Dir: next.l0Dir ?? '', enabled: next.enabled,
      hour: next.hour, minute: next.minute, keep: next.keepCount,
    });
    return {
      ok: true,
      warnings,
      backup: {
        ledger_dir: next.ledgerDir ?? '', l0_dir: next.l0Dir ?? '', shared_dir: next.dir ?? '',
        enabled: next.enabled, hour: next.hour, minute: next.minute, keep_count: next.keepCount,
      },
    };
  });

  /**
   * 批次58 可选步骤②拨测：**不落盘**，只回答「这个厂商 + 这个模型 + 这把密钥此刻连通吗」。
   * 与参数页的 llm:test 同一条 testEngine，因此向导说「通」和页面说「通」是同一件事。
   */
  handleIpc(IPC.setupLlmTest, async (_e, draft?: LlmSetupDraft) => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成：模型请在参数页配置' };
    const built = llmDraftInto(loadLlmConfig(USER_DATA), draft ?? {});
    if (!built.ok) return { ok: false, error: built.error };
    const r = await testEngine(built.cfg, { [built.id]: built.apiKey }, built.id);
    const eng = built.cfg.engines.find((e) => e.id === built.id);
    actionLog('llm', 'setup-test', { engine: built.id, model: r.model ?? '', ok: r.ok, latencyMs: r.latencyMs ?? 0, ...(r.error ? { error: r.error } : {}) });
    return { ok: r.ok, model: r.model, latencyMs: r.latencyMs, error: r.error, engine: { id: built.id, name: eng?.name ?? '', model: eng?.model ?? '' } };
  });

  /**
   * 批次58 可选步骤②保存：**先在主进程再拨测一次**，通过才落盘并启用。
   * 为什么再测一次：页面上的「测试通过」只是几秒前的一次回执，不能当作写盘许可；
   * 主进程自己测过才写，「拨测通过才算已添加」这条口径不靠渲染层自觉。
   */
  handleIpc(IPC.setupLlmSave, async (_e, draft?: LlmSetupDraft) => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成：模型请在参数页配置' };
    const built = llmDraftInto(loadLlmConfig(USER_DATA), draft ?? {});
    if (!built.ok) return { ok: false, error: built.error };
    const probe = await testEngine(built.cfg, { [built.id]: built.apiKey }, built.id);
    if (!probe.ok) {
      actionLog('llm', 'setup-save-rejected', { engine: built.id, ok: false, ...(probe.error ? { error: probe.error } : {}) }, { level: 'warn' });
      return { ok: false, error: `连通性测试未通过，未保存：${probe.error ?? '未知原因'}`, probe };
    }
    const enabledCfg = mergeLlmConfig(built.cfg, { engines: [{ id: built.id, enabled: true }] }).cfg;
    const finalCfg = applyProbeResult(enabledCfg, built.id, probe);
    try {
      saveLlmConfig(USER_DATA, finalCfg);
      if (built.apiKey) saveLlmKey(USER_DATA, built.id, built.apiKey); // 密钥本体不进日志
    } catch (e) {
      return { ok: false, error: `模型配置没保存：${String((e as Error)?.message ?? e)}` };
    }
    llmGateway = loadLlmGateway(USER_DATA);
    const eng = finalCfg.engines.find((e) => e.id === built.id);
    actionLog('llm', 'setup-config-saved', {
      engine: built.id, name: eng?.name ?? '', model: eng?.model ?? '',
      latencyMs: probe.latencyMs ?? 0, usable: Boolean(llmGateway),
    });
    return {
      ok: true,
      engine: { id: built.id, name: eng?.name ?? '', model: eng?.model ?? '' },
      latencyMs: probe.latencyMs,
      usable: Boolean(llmGateway),
    };
  });

  /** 明确跳过精炼模型：只落一个标记（进度卡显示「已跳过」），门禁不变——这一步本来就是可选 */
  handleIpc(IPC.setupSkipLlm, async () => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成' };
    const pointer = readSetupPointer();
    const next: DataRootPointer = {
      ...(pointer ?? { version: DATA_ROOT_POINTER_VERSION, root: USER_DATA, updatedAt: '' }),
      ...(LIB_PATHS.ledgerDir ? { ledgerDir: LIB_PATHS.ledgerDir } : {}),
      ...(LIB_PATHS.l0Dir ? { l0Dir: LIB_PATHS.l0Dir } : {}),
      llmSkipped: true,
    };
    if (!persistPointer(next)) return { ok: false, error: '无法写入数据位置指针：请检查该目录是否可写' };
    actionLog('dataRoot', 'setup:llm-skipped', { usable: Boolean(llmGateway) }, { level: 'warn' });
    return { ok: true, skipped: true };
  });

  /**
   * 走完向导：只有「两库位置已定 + 备份位置至少一处 + 密码已设 + 本次真导出过一张卡」才落 setupDone。
   * 备份是**必选**（用户 2026-11-10 拍板）：不设备份的机器上两库只有一份，坏一次就没了，
   * 所以这条闸门放在主进程，页面把按钮点亮也没用。精炼模型仍可选，不在此列。
   * 落不了指针就如实报错——下次启动照样被向导拦住，绝不假装配置成功。
   */
  handleIpc(IPC.setupFinish, async () => {
    const pointer = readSetupPointer();
    const status = await vault.status().catch(() => null);
    if (!status?.has_admin_wrap) return { ok: false, error: '还没设置 L0 管理密码：这一步不能跳' };
    const backupCfg = loadBackupConfig();
    if (!trimStr(backupCfg.ledgerDir) && !trimStr(backupCfg.l0Dir)) {
      return { ok: false, error: '备份位置还没设置：这一步不能跳（至少给记忆库或原数据库选一处备份目录）' };
    }
    if (!recoveryCardExported || !pendingRecoveryCard) {
      return { ok: false, error: '恢复卡还没导出：没有这张卡，忘记管理密码时 L0 原文就找不回来' };
    }
    const next: DataRootPointer = {
      ...(pointer ?? { version: DATA_ROOT_POINTER_VERSION, root: USER_DATA, updatedAt: '' }),
      ledgerDir: LIB_PATHS.ledgerDir,
      l0Dir: LIB_PATHS.l0Dir,
      setupDone: true,
    };
    if (!persistPointer(next)) return { ok: false, error: '无法写入数据位置指针（首启设置没保存）：请检查该目录是否可写后重试' };
    actionLog('dataRoot', 'setup:done', {
      ledgerDir: LIB_PATHS.ledgerDir, l0Dir: LIB_PATHS.l0Dir, fingerprint: pendingRecoveryCard.fingerprint,
      // 批次58：精炼模型是可选项，走完时如实记下用户是「配了」「明确跳过」还是「压根没碰」
      llm: llmGateway ? 'configured' : (pointer?.llmSkipped ? 'skipped' : 'untouched'),
      backupEnabled: loadBackupConfig().enabled,
    });
    // 由主进程给下一步地址：端口参数只有它知道，页面自己拼会漏掉 backend/agentBackend
    return { ok: true, next_url: mainWindowUrl(staticPort, false) };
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
    const unownedHealed = sessionStore.healUnownedSessions(tenantTriple.user_id);
    if (unownedHealed > 0) {
      void mlog('session:heal-unowned', { healed: unownedHealed });
      actionLog('session', 'heal-unowned', { healed: unownedHealed });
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
  registerL0Ipc(l0Vault, collectorVector, mcpPendingStore, () => pendingStoreKind);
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
  // S2-4：写回审批 HMAC 密钥（keys/reflect-approval.key）；读失败不阻断启动，approve 会如实拒绝签发。
  // 与 lifecycle-approval.key 分开：两个审批域各自一把密钥，凭证不可跨域互用。
  let reflectApprovalKey: string | null = null;
  try {
    reflectApprovalKey = await loadOrCreateApprovalKey(classifiedPath(USER_DATA, 'reflect-approval.key'));
  } catch (e) {
    void mlog('bootstrap:reflect-approval-key-unavailable', String((e as { message?: string })?.message ?? e));
  }
  const reflectApprovalKeyValue = reflectApprovalKey;
  // S5-H15：反思完成通知 outbox（本机可查、幂等入队）；投递器每 60s 扫一次，未配置地址不发请求。
  const reflectNotifier = createReflectNotifier({
    filePath: classifiedPath(USER_DATA, 'reflect-notify-outbox.jsonl'),
    storage,
  });
  const reflectIpc = createReflectIpcHandlers({
    storage,
    requireSession,
    ...(reflectApprovalKeyValue ? { approvalKey: () => reflectApprovalKeyValue } : {}),
    // OPT-4：落稿/检索按参数快照的真实开关判定（未配置 → 默认 writeback=off → 拒绝落稿）
    flags: async () => resolveReflectFlags(findParamsSnapshot(await storage.listMemories({}))?.cfg),
    runReflect: async (args, account, sessionId) => {
      const ma = createMemAgent({
        form: 'desktop', account, storage, l0: l0Vault, l0Backup: l0BackupStore,
        llm: new FakeLlmProvider(), vector: new JsVectorBackend(), hybrid,
      });
      const out = await runReflectTool(ma, storage, args, {
        provider: () => llmGateway,
        client: 'desktop',
        ...(sessionId ? { session_id: sessionId } : {}),
        // S2-4：persist 档写回要验签；主体必须与签发时的 subject 一致（页面签发恒为 user:<本人>）
        ...(reflectApprovalKeyValue ? { approvalKey: () => reflectApprovalKeyValue } : {}),
        approvalSubject: `user:${account.user_id}`,
        // S5-H15：只入队（落本机 outbox）；投递由后台 sweep 按参数页配置决定
        notify: reflectNotifier.enqueue,
      }, account);
      return out.payload;
    },
  });
  handleIpc(IPC.reflectRun, (_e, args, sessionId?: unknown) => reflectIpc.run(args, sessionId));
  handleIpc(IPC.reflectFeedback, (_e, input, sessionId?: unknown) => reflectIpc.feedback(input, sessionId));
  handleIpc(IPC.reflectHistory, (_e, input, sessionId?: unknown) => reflectIpc.history(input, sessionId));
  handleIpc(IPC.reflectApprove, (_e, input, sessionId?: unknown) => reflectIpc.approve(input, sessionId));
  handleIpc(IPC.reflectProposals, (_e, input, sessionId?: unknown) => reflectIpc.proposals(input, sessionId));
  handleIpc(IPC.reflectWriteback, (_e, input, sessionId?: unknown) => reflectIpc.writeback(input, sessionId));
  // OPT-4：反思草稿落库（管理员 + writeback≠off + 证据门槛）与本地词法检索（只读）
  handleIpc(IPC.reflectPersist, (_e, input, sessionId?: unknown) => reflectIpc.persist(input, sessionId));
  handleIpc(IPC.reflectSearch, (_e, input, sessionId?: unknown) => reflectIpc.search(input, sessionId));
  // S5-H14：项目级反思指令（读 / 保存 / 版本历史；保存仅管理员或私有项目 owner）
  handleIpc(IPC.reflectDirectiveGet, (_e, input, sessionId?: unknown) => reflectIpc.directiveGet(input, sessionId));
  handleIpc(IPC.reflectDirectiveSave, (_e, input, sessionId?: unknown) => reflectIpc.directiveSave(input, sessionId));
  handleIpc(IPC.reflectDirectiveHistory, (_e, input, sessionId?: unknown) => reflectIpc.directiveHistory(input, sessionId));
  // S6：SLO 只读面板（真实审计 / 运行记录 / 审批；算不出报不可用，不补 0）
  handleIpc(IPC.reflectSlo, (_e, input, sessionId?: unknown) => reflectIpc.slo(input, sessionId));
  // 2026-12-09：对话过程中自动反思。不要求用户先输关键词：
  // 每轮生长调度先看「近 7 天、轮次 ≥8、24h 内没反思过」的会话，最多跑 1 个；
  // 受 reflect.auto_review / enabled / ring 控制，失败只放弃本轮，不影响生长主链。
  const runAutoReflectSweep = async (): Promise<Record<string, unknown>> => {
    const now = Date.now();
    void recordCoverageSnapshot(storage, now).catch(() => {});
    const flags = resolveReflectFlags(findParamsSnapshot(await storage.listMemories({}))?.cfg);
    if (!flags.enabled || !flags.autoReview || flags.ring === 'off') return { skipped: 'flag_off' };
    if (!sessionStore) return { skipped: 'session_store_unavailable' };
    const page = sessionStore.listSessions({ since: now - 7 * 24 * 3600 * 1000, limit: 20 });
    const reflected = new Set((await storage.queryAudit({ action: 'reflect' }))
      .filter((a) => a.ts > now - 24 * 3600 * 1000)
      .map((a) => String((a.detail as { session_id?: unknown }).session_id ?? '')));
    const due = page.items.find((s) => !!s.owner_user_id && s.turn_count >= 8
      && (s.status !== 'active' || now - s.last_activity_at >= 5 * 60_000)
      && !reflected.has(s.session_id));
    if (!due) return { ran: 0, reason: 'no_due_session' };
    const owner = due.owner_user_id!;
    const account = {
      user_id: owner, team_id: tenantTriple.team_id, enterprise_id: tenantTriple.enterprise_id,
      is_admin: false, scope_project_ids: ['P-shared', `P-${owner}`],
    };
    const ma = createMemAgent({
      form: 'desktop', account, storage, l0: l0Vault, l0Backup: l0BackupStore,
      llm: new FakeLlmProvider(), vector: new JsVectorBackend(), hybrid,
    });
    const out = await runReflectTool(ma, storage, {
      query: '总结本次会话的决策、待办、错误与可复用结论',
      budget: 'medium', max_tokens: 1200, include_based_on: true,
      write_policy: 'persist_observation', session_id: due.session_id, include_derived: true,
    }, {
      provider: () => llmGateway, client: 'auto_reflect', session_id: due.session_id,
      ...(reflectApprovalKeyValue ? { approvalKey: () => reflectApprovalKeyValue } : {}),
      approvalSubject: `user:${owner}`, notify: reflectNotifier.enqueue,
    }, account);
    return { ran: 1, session_id: due.session_id, ok: (out.payload as { ok?: boolean }).ok ?? null };
  };
  // 会话结束钩子（2026-12-10）：每 2 分钟扫一次「空闲 ≥5 分钟或已非 active」的会话，
  // 满足轮次阈值就自动反思；24h 去重防重复，unref 不影响退出。
  const autoReflectTimer = setInterval(() => {
    void runAutoReflectSweep().catch((e) => mlog('reflect:auto-sweep-fail', String(e)));
  }, 120_000);
  autoReflectTimer.unref?.();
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

  const mcp = runMcpServer({ storage, port: MCP_PORT, token: mcpToken, l0: l0Vault, l0Backup: l0BackupStore, tokenStore, memberStore, account: mcpBootstrapAccount, pending: mcpPendingStore, personal: personalStoreRef ?? undefined, hookStatusFile: classifiedPath(USER_DATA, HOOK_STATUS_FILE), reflectionProvider: () => llmGateway, reflectNotify: reflectNotifier.enqueue, hybrid, sessionStore: sessionStore ?? undefined, shareRoot: USER_DATA, ...gateRuntime() });
  mcp.ready
    .then((p) => { void mlog('bootstrap:mcp-listening', { port: p }); })
    .catch((e) => { void mlog('bootstrap:mcp-listen-error', String((e as Error)?.message ?? e)); });

  // 标准 MCP streamable-http（DSH dsh-mcp-client 走这条路连记忆库；POST /mcp → initialize/tools/list/tools/call）
  // 批次33-C：同一端口另开 GET /recall/<一次性 id> = 聊天里「展开明细」链接指向的本机明细页（真折叠），只记命中与否，不记 id 与正文。
  // C 方案：严格首步召回门禁由界面开关控制（运行时 getter，每次 tools/call 求值，切换即时生效、无需重启）；
  // 只影响带 Mcp-Session-Id 的可靠会话，无会话头的 UA 兜底客户端不硬拦。
  // 逃生开关 MAM_STRICT_RECALL_GATE=0：仅在**还没有配置文件**时把默认值压成关闭（之后界面可再开）。
  const strictRecallGate = recallHard
    ? recallHard.cStrict
    : () => process.env.MAM_STRICT_RECALL_GATE !== '0';
  const mcpHttp = runMcpHttpServer({
    storage, port: MCP_HTTP_PORT, token: mcpToken, l0: l0Vault, l0Backup: l0BackupStore, tokenStore, memberStore, account: mcpBootstrapAccount,
    hybrid,
    // 批次91：MCP 内核是 stub，质量门的语义判定借主进程网关（配置按 quality-gate.json）
    ...gateRuntime(),
    pending: mcpPendingStore,
    personal: personalStoreRef ?? undefined,
    strictRecallGate,
    /**
     * 第四层·轮级放行（2026-11-17 用户明确）：会话级口径下「一次召回解锁整个会话」，
     * 硬拦截形同虚设。开启后按「钩子账本最近一轮的时间戳」判定本轮是否召回。
     * 账本读不到（钩子没装）时内核会自动退回会话级，不会把工具全锁死。
     * 逃生阀 MAM_ROUND_SCOPED_GATE=0 可退回会话级，不需要改代码重打包。
     */
    roundScopedRecall: process.env.MAM_ROUND_SCOPED_GATE !== '0',
    // 钩子健康度自检：读钩子写的同一份状态文件（recall_hook_status）
    hookStatusFile: classifiedPath(USER_DATA, HOOK_STATUS_FILE),
    // ECHO-LOOP v2（E0）：能力档案 ACP-1 落 <数据根>/config/agent-profiles/（dataLayout 归类）
    dataRoot: USER_DATA,
    // 2026-11-30：生命周期执行器落盘（outbox 意向队列 + 审批 HMAC 密钥，各自按 dataLayout 归类）
    lifecycleOutboxFile: classifiedPath(USER_DATA, 'lifecycle-outbox.jsonl'),
    lifecycleApprovalKeyFile: classifiedPath(USER_DATA, 'lifecycle-approval.key'),
    // S3-4：启动对账（只报有 pending 的情况）；明细见 actions.log 的 lifecycle_outbox_reconcile。
    onLifecycleReconcile: (r) => {
      void mlog('bootstrap:lifecycle-outbox-reconciled', r);
      actionLog('kernel', 'lifecycle_outbox_reconcile', r);
    },
    reflectionProvider: () => llmGateway,
    // S5-H15：HTTP MCP 路径的反思完成也入同一 outbox（与页面路径同源，event_id 幂等）
    reflectNotify: reflectNotifier.enqueue,
    // Phase 2：四个会话共享工具（list/get/handoff/share）
    sessionStore: sessionStore ?? undefined,
    // 跨 Agent 共享投影：五个 share_* 工具的数据根
    shareRoot: USER_DATA,
    // 批次41-R：同一条也落 actions.log（批次34 对 llm:* 的同一口径）——日志页读的是 actions.log，
    // 只写 main.log 等于「明细页有没有被点开过」对用户不可见。值只有 ok/miss，无 id、无正文。
    onViewDetail: (outcome, detail) => {
      void mlog('mcp:recall_detail_view', { outcome });
      actionLog('mcp', 'recall_detail_view', { outcome });
      // 2026-12-13（P0）：明细页被真实打开 = 对本次召回的独立弱信号 S5（只记 id 白名单，不含正文）。
      if (outcome === 'ok' && detail?.recall_id && detail.memIds.length) {
        void storage.appendAudit({
          request_id: detail.recall_id,
          action: 'auto_feedback_signal',
          ts: Date.now(),
          detail: { signal: 'S5', recall_id: detail.recall_id, mem_ids: detail.memIds },
        }).catch(() => undefined);
      }
    },
  });
  mcpHttp.ready
    .then((p) => { void mlog('bootstrap:mcp-http-listening', { port: p }); })
    .catch((e) => { void mlog('bootstrap:mcp-http-listen-error', String((e as Error)?.message ?? e)); });

  // Webhook 入口（19.3）：POST /ingest 收外部 agent 推送 → SHA-256 去重 → coreWrite 走 L0 加密与 L1~L6 分层精炼
  // 批次26-A P0-4：信任边界与 MCP 同源（mcp-token.txt 令牌 + 受信 Origin + 1 MiB 上限）；status/hash 只回 id 与状态。
  const webhookVector = new JsVectorBackend();
  // P2-9：幂等索引落盘（重启后不会把同内容重复写入）。索引只存 hash + 结果元数据，无正文。
  const webhookHashFile = classifiedPath(USER_DATA, 'webhook-hash-index.json');
  const webhookHashIndex = new HashIndex({
    maxEntries: 2000,
    snapshot: {
      read: () => { try { return readFileSync(webhookHashFile, 'utf8'); } catch { return null; } },
      write: (raw) => {
        const tmp = `${webhookHashFile}.tmp-${process.pid}-${Date.now()}`;
        writeFileSync(tmp, raw, { encoding: 'utf8', mode: 0o600 });
        renameSync(tmp, webhookHashFile);
      },
    },
  });
  const webhook = createWebhook({
    storage,
    hashIndex: webhookHashIndex,
    // P2-10：webhook 是机器级写入通道，用本机属主账户走三池门禁（不绕过 projectInScope）。
    account: { user_id: tenantTriple.user_id, scope_project_ids: ['*'], is_admin: true },
    refinePipeline: async (input) => {
      const r = await coreWrite(
        {
          content: input.content,
          category: input.category,
          project_id: input.project_id,
          source_agent: input.source_agent,
        },
        { storage, vector: webhookVector, account: tenantTriple, request_id: `req_wh_${Date.now()}`, now: Date.now(), l0: l0Vault, l0Backup: l0BackupStore, ...gateRuntime() },
      );
      const filtered = r.dedup.action === 'filtered';
      return {
        ok: !filtered,
        // filtered 未入库 → error（不伪装成 duplicate）；grafted 已新建但嫁接到既有记忆 → grafted
        dedup: filtered ? 'error' : r.dedup.action === 'duplicated' ? 'duplicate' : r.dedup.action === 'grafted' ? 'grafted' : 'new',
        mem_id: r.mem_id,
        l2_preview: r.layers?.content_l2,
        refined_by: r.refined_by,
        error: filtered ? `L0→L1 质量门拦截：${(r.spec_violations ?? []).join('；')}` : undefined,
        ts: new Date().toISOString(),
      };
    },
  });

  const webhookSrv = createWebhookHttpServer({
    token: mcpToken,
    webhook,
    trustedOrigins: trustedIpcOrigins,
    onLog: (action, detail) => { actionLog('webhook', action, detail); },
  });
  webhookSrv.listen(WEBHOOK_PORT, '127.0.0.1', () => {
    console.log(`[webhook] listening 127.0.0.1:${WEBHOOK_PORT} (19.3 入口，需 mcp-token)`);
  });
  webhookSrv.on('error', (err) => {
    console.error('[webhook] listen failed', err.message);
  });
  void mlog('bootstrap:webhook-listening', { port: WEBHOOK_PORT });

  // 会话自动采集（§5.1 双链路补偿 P0）：游标 + seenHashes 持久化到 userData，首扫延迟、周期 5min，
  // 只读真实存在的 Agent 会话日志（Claude Code JSONL / workbuddy Markdown 等），无日志则诚实 skip。      
  const collectorCursorFile = COLLECTOR_CURSOR_FILE;
  let collectorCursor: CollectorCursor = {};
  let collectorSeen = new Set<string>();
  try {
    const raw = await readFile(collectorCursorFile, 'utf8');
    const parsed = JSON.parse(raw) as { cursor?: CollectorCursor; seen?: string[] };
    if (parsed.cursor) collectorCursor = parsed.cursor;
    collectorSeen = new Set(parsed.seen ?? []);
  } catch {
    // 首次启动 / 文件损坏 → 从空游标开始（不阻塞启动）
  }

  // 批次44-A：交接独立采集守护（daemon 只扫描+暂存，永不碰账本——collectDaemon.ts 头注口径）。
  // 桌面端是唯一写者（持 L0 写密钥）：逐条 coreWrite（dedup 幂等兜底重复），分片全成功才删除。
  // P0-2：分片为 AES-256-GCM 密文；drain 只读既有密钥（create:false），密钥缺失绝不新建/按明文猜。
  const daemonPendingKeyFile = join(USER_DATA, DAEMON_DIR_NAME, 'pending.key');
  const daemonPendingCodec = await createFilePendingCodec(daemonPendingKeyFile, { create: false }).catch((e) => {
    actionLog('kernel', 'daemon-pending-key-unavailable', { error: String((e as Error)?.message ?? e) }, { level: 'warn' });
    return undefined;
  });
  const drainDaemonPending = async (why: string): Promise<void> => {
    try {
      const r = await drainCollectPending({
        pendingDir: join(USER_DATA, DAEMON_DIR_NAME, PENDING_DIR_NAME),
        codec: daemonPendingCodec,
        write: async (it) => {
          await coreWrite(
            {
              content: it.content,
              category: (it.category as Category) ?? 'context',
              project_id: 'P1',
              source_agent: it.agent,
              session_id: undefined,
            },
            { storage, vector: collectorVector, account: tenantTriple, request_id: `req_daemon_${Date.now()}`, now: Date.now(), l0: l0Vault, l0Backup: l0BackupStore, ...gateRuntime() },
          );
        },
      });
      if (r.files > 0 || r.errors.length > 0) {
        void mlog('collector:daemon-drain', { why, files: r.files, written: r.written, failed: r.failedFiles.length });
        if (r.errors.length > 0) {
          actionLog('collector', 'daemon-drain-error', { why, errors: r.errors.slice(0, 3) }, { level: 'warn' });
        }
      }
    } catch (e) {
      void mlog('collector:daemon-drain-error', { why, error: String((e as Error)?.message ?? e) });
    }
  };

  // 首扫：等窗口 ready-to-show 后延迟触发一次（避免启动即抢 IO 卡住首屏）；
  // 之后由 reconciler 每 5min 自动对账，单轮最多 COLLECTOR_MAX_PER_ROUND 条。
  const startFirstScan = () => {
    void mlog('collector:first-scan:scheduled', { delayMs: COLLECTOR_FIRST_SCAN_DELAY_MS, maxPerRound: COLLECTOR_MAX_PER_ROUND });
    setTimeout(() => {
      void mlog('collector:first-scan:start');
      reconciler.runOnce()
        .then((s) => {
          void mlog('collector:first-scan:done', { collected: s.collected, deduped: s.deduped, roleSkipped: s.roleSkipped, skipped: s.skipped.length });
          void drainDaemonPending('first-scan');
        })
        .catch((e) => void mlog('collector:first-scan:error', String((e as Error)?.message ?? e)));
    }, COLLECTOR_FIRST_SCAN_DELAY_MS);
  };

  // 探测到的已安装 agent（宿主真扫 + 接入流程回填），用于扩展采集源白名单
  // 缺省覆盖 Qoder CN / Trae / Zcode / Cursor / Gemini / Qwen 等已知会话日志位置
  let detectedAgentNames: string[] = [];
  // 网页版 Agent 对话导出目录：浏览器插件定时把对话写成 Markdown 到这里，采集器递归扫描入库。
  // 关键事实：插件只能用「相对浏览器下载目录」的文件名（Chromium 拒绝绝对路径），
  // 所以它的真实落点是 <浏览器下载目录>/chat-exports。启动时从浏览器 Preferences 探测一次，
  // **缺省就用这个位置** —— 这样用户不用再在应用与浏览器两边手动对齐。
  const detectedChatExportsDirs = detectChatExportsDirs({
    env: process.env,
    platform: process.platform,
    readText: (p) => {
      try { return readFileSync(p, 'utf8'); } catch { return null; }
    },
    listDirs: (p) => {
      try {
        return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
      } catch { return []; }
    },
  });
  /** 插件真实写入位置（探测值）；探不到为 null（此时只能靠用户手选） */
  const pluginChatExportsDir = detectedChatExportsDirs[0] ?? null;
  let chatExportsDir = pluginChatExportsDir ?? join(LIB_PATHS.root, 'chat-exports');
  const chatExportsCfgFile = classifiedPath(USER_DATA, 'chat-exports.json');
  try {
    const cfg = JSON.parse(readFileSync(chatExportsCfgFile, 'utf8')) as { dir?: string };
    if (cfg.dir) chatExportsDir = cfg.dir;
  } catch {
    // 无配置 / 损坏 → 用缺省目录（不阻塞启动）
  }
  try {
    mkdirSync(chatExportsDir, { recursive: true });
  } catch {
    // 建目录失败不阻塞启动；扫描阶段会如实记录 skip
  }
  /**
   * 接入页的 project_share 真正决定「新建会话」默认可见性：全部已配置 Agent 都开启 → project，
   * 任一 Agent 关闭 → private（保守，宁可少共享也不越权）。只影响新采集，已有会话不追溯。
   */
  const defaultSessionVisibility = (): 'private' | 'project' => {
    try {
      const file = classifiedPath(USER_DATA, 'agent-onboard.json');
      if (!existsSync(file)) return 'project';
      const state = JSON.parse(readFileSync(file, 'utf-8')) as { cards?: Record<string, { isolation?: { project_share?: unknown } }> };
      const flags = Object.values(state.cards ?? {}).map((c) => c?.isolation?.project_share);
      return resolveDefaultSessionVisibility(flags);
    } catch {
      return 'project';
    }
  };
  /**
   * 接入页当前卡片名单（唯一事实源：用户接入/移除几个 Agent，覆盖列表就跟着变几个）。
   * 文件缺失/损坏时返回空数组，由调用方回退到宿主探测名单，绝不硬编码 10 个。
   */
  const onboardCardNames = (): string[] => {
    try {
      const file = classifiedPath(USER_DATA, 'agent-onboard.json');
      if (!existsSync(file)) return [];
      const state = JSON.parse(readFileSync(file, 'utf-8')) as { cards?: Record<string, unknown> };
      return Object.keys(state.cards ?? {}).filter((n) => typeof n === 'string' && n.trim() !== '');
    } catch {
      return [];
    }
  };
  /** 采集源白名单：优先接入页卡片（随接入数量动态扩展），其次宿主探测名单，最后缺省全量映射。 */
  const sourceAgentNames = (): string[] | undefined => {
    const onboard = onboardCardNames();
    if (onboard.length > 0) return onboard;
    return detectedAgentNames.length > 0 ? detectedAgentNames : undefined;
  };
  /**
   * 源顺序轮转：固定按 Claude → WorkBuddy → Qoder → Codex … 顺序扫时，单轮 50 条上限
   * 会让后面的源永远轮不到（本次 Codex/DSH 0 游标即此坑）。每轮从不同源开始，保证公平。
   */
  const allSources = () => [
    ...defaultAgentSources({ agents: sourceAgentNames() }),
    webchatExportSource(chatExportsDir),
  ];
  const buildSources = (offset = 0) => {
    const all = allSources();
    if (all.length === 0) return all;
    const start = ((Math.trunc(offset) % all.length) + all.length) % all.length;
    return start === 0 ? all : [...all.slice(start), ...all.slice(0, start)];
  };
  let collectorRotation = 0;
  // source 用函数形式：每轮现取游标与 agent 白名单，保证增量续采与动态扩展都生效
  let lastApply: { written: number; filtered: number; duplicated: number; failed: number; failed_l0_locked: number; ts: number } | null = null;

  // ── 会话历史回填（2026-12-06）────────────────────────────────────────────
  // 会话层上线前，旧采集游标已经把 Claude/DSH 的文件读到 EOF，但当时没有 session_turns；
  // 旧路径不会重放历史，所以覆盖表永远 0。回填使用独立游标 + sessionOnly 扫描：
  //   · 只写 session_turns，不产 memories、不碰 collector-cursor/seenHashes；
  //   · 不依赖 L0 写密钥（会话表是 L1 明文），L0 锁定时仍可补历史；
  //   · 每轮最多 2000 轮，源顺序轮转，完成后保存独立游标，可断点续跑。
  const SESSION_BACKFILL_MAX_TURNS = 2000;
  const SESSION_BACKFILL_MAX_ROUNDS = 200;
  let sessionBackfillCursor: CollectorCursor = {};
  let sessionBackfillInFlight = false;
  let sessionBackfillState: {
    running: boolean; done: boolean; rounds: number; turns: number;
    sessionsCreated: number; sessionsUpdated: number; skipped: string[];
    startedAt?: number; finishedAt?: number; error?: string; note?: string;
  } = { running: false, done: false, rounds: 0, turns: 0, sessionsCreated: 0, sessionsUpdated: 0, skipped: [] };

  const loadSessionBackfillCursor = async (): Promise<void> => {
    try {
      const raw = JSON.parse(await readFile(SESSION_BACKFILL_CURSOR_FILE, 'utf8')) as { cursor?: CollectorCursor };
      sessionBackfillCursor = raw.cursor ?? {};
    } catch {
      sessionBackfillCursor = {}; // 首次 / 损坏：从零开始；session_turns 的 INSERT OR IGNORE 保证幂等
    }
  };
  const saveSessionBackfillCursor = async (): Promise<void> => {
    await mkdir(USER_DATA, { recursive: true });
    await writeFile(SESSION_BACKFILL_CURSOR_FILE, JSON.stringify({
      cursor: sessionBackfillCursor,
      updatedAt: new Date().toISOString(),
    }), 'utf8');
  };

  const runSessionBackfill = async (): Promise<void> => {
    if (sessionBackfillInFlight) return;
    if (!sessionStore) {
      sessionBackfillState = { ...sessionBackfillState, running: false, done: false, error: '会话存储未初始化' };
      return;
    }
    sessionBackfillInFlight = true;
    const startedAt = Date.now();
    sessionBackfillState = {
      running: true, done: false, rounds: 0, turns: 0,
      sessionsCreated: 0, sessionsUpdated: 0, skipped: [], startedAt,
    };
    actionLog('session', 'backfill-start', { maxTurnsPerRound: SESSION_BACKFILL_MAX_TURNS });
    try {
      await loadSessionBackfillCursor();
      for (let round = 0; round < SESSION_BACKFILL_MAX_ROUNDS; round++) {
        const sources = buildSources(round);
        const scan = await scanSessionLogs({
          sources,
          cursor: sessionBackfillCursor,
          maxTurnsPerRun: SESSION_BACKFILL_MAX_TURNS,
          sessionOnly: true,
          sessionProjectId: 'P1',
          sessionVisibility: defaultSessionVisibility(),
          sessionOwnerUserId: tenantTriple.user_id,
          sessionTeamId: tenantTriple.team_id,
          sessionEnterpriseId: tenantTriple.enterprise_id,
        });
        sessionBackfillCursor = scan.cursors;
        await saveSessionBackfillCursor();
        const turns = scan.turns ?? [];
        if (turns.length > 0) {
          const sr = sessionStore.appendTurns(turns);
          sessionStore.linkTurnMemories(sr.session_ids);
          sessionBackfillState.turns += turns.length;
          sessionBackfillState.sessionsCreated += sr.sessionsCreated;
          sessionBackfillState.sessionsUpdated += sr.sessionsUpdated;
        }
        sessionBackfillState.rounds = round + 1;
        sessionBackfillState.skipped = scan.skipped.slice(-20);
        void mlog('session:backfill-round', {
          round: round + 1, turns: turns.length,
          created: sessionBackfillState.sessionsCreated, updated: sessionBackfillState.sessionsUpdated,
          skipped: scan.skipped.length,
        });
        if (turns.length === 0) {
          sessionBackfillState.done = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!sessionBackfillState.done) {
        sessionBackfillState.note = `达到 ${SESSION_BACKFILL_MAX_ROUNDS} 轮上限，可再次运行继续`;
      }
      sessionBackfillState.finishedAt = Date.now();
      actionLog('session', 'backfill-done', {
        rounds: sessionBackfillState.rounds, turns: sessionBackfillState.turns,
        sessionsCreated: sessionBackfillState.sessionsCreated,
        sessionsUpdated: sessionBackfillState.sessionsUpdated,
        done: sessionBackfillState.done, note: sessionBackfillState.note,
      });
      await appendSessionAudit('session_backfill', 'P1', {
        rounds: sessionBackfillState.rounds,
        turns: sessionBackfillState.turns,
        sessions_created: sessionBackfillState.sessionsCreated,
        sessions_updated: sessionBackfillState.sessionsUpdated,
        done: sessionBackfillState.done,
      });
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      sessionBackfillState.error = msg;
      sessionBackfillState.finishedAt = Date.now();
      void mlog('session:backfill-error', { error: msg });
      actionLog('session', 'backfill-error', { error: msg }, { level: 'error' });
    } finally {
      sessionBackfillState.running = false;
      sessionBackfillInFlight = false;
    }
  };

  const reconciler = createReconciler({
    intervalMs: COLLECTOR_INTERVAL_MS, // §5.1 预设 5min
    source: () => {
      const sources = buildSources(collectorRotation);
      collectorRotation = sources.length > 0 ? (collectorRotation + 1) % sources.length : 0;
      return {
      sources,
      cursor: collectorCursor,
      seenHashes: collectorSeen,
      maxItemsPerRun: COLLECTOR_MAX_PER_ROUND, // 单轮上限 50 条，防大批量灌入卡死事件循环
      maxTurnsPerRun: COLLECTOR_MAX_PER_ROUND * 20, // 会话轮次含 assistant：单轮 1000 条，游标续采
      // 会话层：同用户同机同 project_id 的 MVP 共享域；租户边界沿用本机 tenantTriple。
      // 可见性由接入页共享策略决定，每轮现取；原文仍只在本机 UI。
      sessionProjectId: 'P1',
      sessionVisibility: defaultSessionVisibility(),
      sessionOwnerUserId: tenantTriple.user_id,
      sessionTeamId: tenantTriple.team_id,
      sessionEnterpriseId: tenantTriple.enterprise_id,
      };
    },
    runOnStart: false,
    // 批次41-D（P1-12）：失败退避参数 + 记账回调（只落原因码，绝不落正文）
    backoffCapMs: COLLECTOR_BACKOFF_CAP_MS,
    maxConsecutiveFails: COLLECTOR_MAX_CONSECUTIVE_FAILS,
    onRoundFail: (info) => {
      // L0 写密钥锁定等长障时不再每 5min 空转刷屏：退避间隔递增、封顶 2h
      void mlog('collector:backoff', { fails: info.fails, delayMs: info.delayMs, reason: info.reason, capMs: COLLECTOR_BACKOFF_CAP_MS });
      actionLog('collector', 'backoff', { fails: info.fails, delayMs: info.delayMs, reason: info.reason }, { level: 'warn' });
    },
    onAutoRetryStopped: (info) => {
      void mlog('collector:backoff-auto-stopped', { fails: info.fails, reason: info.reason, manualOnly: true });
      actionLog('collector', 'backoff-auto-stopped', { fails: info.fails, reason: info.reason }, { level: 'error' });
    },
    onRecover: (info) => {
      void mlog('collector:backoff-recovered', { prevFails: info.prevFails });
      actionLog('collector', 'backoff-recovered', { prevFails: info.prevFails });
    },
    onScan: async (scan: ScanResult) => {
      // 扫描阶段会把新指纹写进 seenHashes；失败时整体回滚，避免残留“已见”导致下轮跳过
      const seenBefore = new Set(collectorSeen);
      // 一批写入只落盘一次（L0→L6 逐条 coreWrite 期间不逐次同步写盘），finally 统一 commit
      storage.beginBatch?.();
      // 批次39：本批真正落库的 mem_id —— 提交成功后进后台补炼队列（采集器仍然不炼深层，写入保持只落 L0+L1）
      const writtenIds: string[] = [];
      let applied: { written: number; filtered: number; duplicated: number; failed: number; failed_l0_locked: number } | null = null;
      let committed = false;
      // 同一批 turns 先建 canonical 会话实体；Memory.session_id 随之为 `ses_...`，
      // 不再写旧的 `source:file`，从根上消除新旧两套会话主键。
      const sessionIds = sessionStore && (scan.turns?.length ?? 0) > 0
        ? sessionStore.ensureSessions(scan.turns!)
        : new Map<string, string>();
      try {
        applied = await applyScanToStore(scan, {
          sessionIdFor: (item) => (item.session_key ? sessionIds.get(item.session_key) : undefined),
          write: async (input) => {
            const r = await coreWrite(
              {
                content: input.content,
                category: input.category as Category,
                project_id: input.project_id,
                source_agent: input.source_agent,
                session_id: input.session_id,
              },
              { storage, vector: collectorVector, account: tenantTriple, request_id: `req_col_${Date.now()}`, now: Date.now(), l0: l0Vault, l0Backup: l0BackupStore, ...gateRuntime() },
            );
            if (r.mem_id) writtenIds.push(r.mem_id);
            return { mem_id: r.mem_id, dedup: r.dedup };
          },          audit: async (rec) => {
            await storage.appendAudit({
              request_id: rec.request_id,
              action: rec.action as AuditAction,
              ts: rec.ts,
              project_id: rec.project_id,
              // 采集器是本机后台共享动作：补机器租户、不写某个登录用户的 user_id，
              // 否则成员首页按 user_id 过滤后会把整批采集审计全部漏掉。
              enterprise_id: tenantTriple.enterprise_id,
              team_id: tenantTriple.team_id,
              detail: rec.detail as Record<string, unknown>,
            });
          },
          project_id: 'P1',
        });
      } catch (e) {
        console.error('[collector] scan apply failed', e);
        void mlog('collector:scan-apply-error', String((e as Error)?.message ?? e));
      } finally {
        // 无论成功失败都尝试提交本批（异常时也避免已写入的内存数据丢失）
        try {
          storage.commitBatch();
          committed = true;
        } catch (e) {
          console.error('[collector] commit failed', e);
          void mlog('collector:commit-error', String((e as Error)?.message ?? e));
        }
      }

      // 游标只在「本批提交成功 + 无失败写入」后推进；否则保留旧游标 + 回滚 seen，下轮重采（coreWrite 去重兜底）。
      // 旧实现先写游标后 commit：崩溃窗口或单条写失败会永久跳过这些消息。
      const canAdvance = committed && applied !== null && applied.failed === 0;
      lastApply = applied ? { ...applied, ts: Date.now() } : null;
      if (canAdvance) {
        // P1 源健康度：即使本轮 0 轮次也要记录（文件在变但 0 新增需告警）。
        if (sessionStore && scan.source_stats && scan.source_stats.length > 0) {
          try {
            const health = sessionStore.recordSourceHealth(scan.source_stats);
            void mlog('session:source-health', {
              sources: health.length,
              zero_new: health.filter((x) => x.turns_new === 0).length,
            });
          } catch (e) {
            void mlog('session:source-health-failed', { error: String((e as Error)?.message ?? e) });
          }
        }
        // Phase 1：会话轮次与记忆同一轮落库。appendTurns 失败会抛错 → 游标不推进，下轮重采；
        // 记忆已提交、轮次未提交时，重扫靠 coreWrite/session_turns 双重幂等兜底，不会重复。
        if (sessionStore && (scan.turns?.length ?? 0) > 0) {
          try {
            const sr = sessionStore.appendTurns(scan.turns!);
            const linked = sessionStore.linkTurnMemories(sr.session_ids);
            void mlog('session:turn-link', linked);
            void mlog('session:ingest', {
              sessionsCreated: sr.sessionsCreated, sessionsUpdated: sr.sessionsUpdated,
              turnsInserted: sr.turnsInserted, turnsSkipped: sr.turnsSkipped,
            });
            actionLog('session', 'ingest', {
              sessionsCreated: sr.sessionsCreated, sessionsUpdated: sr.sessionsUpdated,
              turnsInserted: sr.turnsInserted, turnsSkipped: sr.turnsSkipped,
            });
            if (sr.turnsInserted > 0) {
              await storage.appendAudit({
                request_id: `req_session_${Date.now()}`,
                action: 'session_ingest',
                ts: Date.now(),
                project_id: 'P1',
                enterprise_id: tenantTriple.enterprise_id,
                team_id: tenantTriple.team_id,
                detail: {
                  sessions_created: sr.sessionsCreated,
                  sessions_updated: sr.sessionsUpdated,
                  turns_inserted: sr.turnsInserted,
                  turns_skipped: sr.turnsSkipped,
                  session_ids: sr.session_ids.slice(0, 20),
                },
              });
              // Phase 2：后台补摘要（不阻塞扫描；无 LLM 时规则摘要，source=heuristic）。
              const storeForSummary = sessionStore;
              if (storeForSummary) {
                void sessionSummaryProxyOptions().then((proxy) => summarizeStaleSessions(storeForSummary, {
                  provider: llmGateway,
                  proxy,
                  limit: 1,
                  minIdleMs: 5 * 60_000,
                  projectId: 'P1',
                  onAudit: async (e) => {
                    try {
                      await storage.appendAudit({
                        request_id: `req_sesssum_${Date.now()}`,
                        action: 'session_summary',
                        ts: Date.now(),
                        project_id: e.project_id,
                        enterprise_id: tenantTriple.enterprise_id,
                        team_id: tenantTriple.team_id,
                        detail: {
                          session_id: e.session_id, source: e.source, version: e.version,
                          ...(e.model ? { model: e.model } : {}),
                          ...(e.proxy_source ? { proxy_source: e.proxy_source } : {}),
                          ...(typeof e.proxy_cost === 'number' ? { proxy_cost: e.proxy_cost } : {}),
                          ...(e.proxy_reason ? { proxy_reason: e.proxy_reason } : {}),
                          warnings_count: e.warnings_count,
                        },
                      });
                    } catch { /* 审计失败不影响采集 */ }
                  },
                })).catch((err) => {
                  void mlog('session:summary-failed', { error: String((err as Error)?.message ?? err) });
                });
              }
            }
          } catch (e) {
            const msg = String((e as Error)?.message ?? e);
            void mlog('session:ingest-failed', { error: msg });
            actionLog('session', 'ingest-failed', { error: msg }, { level: 'error' });
            throw new Error(`collector:session-ingest-failed(${msg})`);
          }
        }
        collectorCursor = scan.cursors;
        try {
          await mkdir(USER_DATA, { recursive: true });
          await writeFile(
            collectorCursorFile,
            JSON.stringify({
              cursor: scan.cursors,
              seen: [...collectorSeen].slice(-5000), // 只保留最近 5000 条指纹，防文件无限膨胀
              updatedAt: new Date().toISOString(),
            }),
            'utf8',
          );
        } catch (e) {
          console.error('[collector] cursor persist failed', e);
        }
        // 批次39：本批新行入后台补炼队列（只在整批提交成功后入队，失败的批不入队——否则会把没落库的 id 排进去）
        if (writtenIds.length > 0 && refineQueueDir) {
          try {
            const rows: Memory[] = [];
            for (const id of writtenIds) {
              const m = await storage.getMemory(id);
              if (m) rows.push(m);
            }
            const { state: next, report } = enqueueRows(loadRefineQueue(refineQueueDir), rows);
            saveRefineQueue(refineQueueDir, next);
            if (report.added > 0) actionLog('kernel', 'refine:enqueue-collected', { written: writtenIds.length, ...report });
          } catch (e) {
            actionLog('kernel', 'refine:enqueue-collected-fail', { error: String((e as Error)?.message ?? e) }, { level: 'error' });
          }
        }
      } else {
        collectorSeen = seenBefore;
        if (applied !== null && applied.failed > 0) {
          // 批次41-W：单独报「其中多少是写密钥锁定」——这条决定了下一步是输密码还是查写入 bug
          void mlog('collector:cursor-hold', {
            failed: applied.failed, failed_l0_locked: applied.failed_l0_locked,
            collected: scan.collected, reason: applied.failed_l0_locked > 0 ? 'l0_locked' : 'write_failed',
          });
        }
      }

      if (scan.collected > 0 || (applied?.written ?? 0) > 0) {
        console.log(`[collector] period done: collected=${scan.collected} written=${applied?.written ?? 0}${applied && applied.filtered > 0 ? ` filtered=${applied.filtered}` : ''}${applied && applied.duplicated > 0 ? ` duplicated=${applied.duplicated}` : ''}${applied && applied.failed > 0 ? ` failed=${applied.failed}` : ''} ${scan.deduped ? `deduped=${scan.deduped}` : ''}${scan.roleSkipped ? ` roleSkipped=${scan.roleSkipped}` : ''}`);
      }
      if (scan.roleSkipped > 0) {
        // 批次35 采集口角色白名单（缺省只采 user）挡下的条数——被拦的不是丢失，是口径
        void mlog('collector:role-gate', { roleSkipped: scan.roleSkipped, collected: scan.collected, deduped: scan.deduped });
      }
      if (scan.skipped.length > 0) {
        for (const s of scan.skipped) console.log(`[collector] ${s}`);
      }
      // 批次41-D（P1-12）：本轮没推进（L0 写密钥锁定 / apply 或 commit 失败 / 有写失败）→ 抛出让 reconciler 计为失败并退避。
      // 正常推进（canAdvance）则不抛，reconciler 侧退避归零。原因只带码不带正文。
      // 批次41-W：l0_locked 优先于 write_failed——同为「有写失败」，但前者是用户输密码就能解的长障，
      // 混成一个码就等于把提示入口藏起来了（退避日志与 collector:status 都按这个原因码走）。
      if (!canAdvance) {
        const reason = applied === null ? 'apply_failed'
          : !committed ? 'commit_failed'
            : applied.failed_l0_locked > 0 ? 'l0_locked'
              : applied.failed > 0 ? 'write_failed'
                : 'not_advanced';
        throw new Error(`collector:round-not-advanced(${reason})`);
      }
    },
  });

  // 网页版对话导出目录（chat-exports）：渲染层引导页读真实路径 / 打开目录，帮用户把
  // 浏览器插件导出位置指到这里。只回路径与打开结果，不回任何文件内容（内容一律走采集链路）。
  // pluginDir/aligned：把「插件实际写哪」一并回给 UI，让用户看得见两边是否一致，不用自己猜。
  handleIpc(IPC.chatExportsGet, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.chatExportsGet);
    const aligned = pluginChatExportsDir
      ? sameFsPath(chatExportsDir, pluginChatExportsDir, process.platform)
      : null;
    return {
      ok: existsSync(chatExportsDir),
      dir: chatExportsDir,
      pluginDir: pluginChatExportsDir,
      aligned,
      ...(existsSync(chatExportsDir) ? {} : { error: `目录不存在：${chatExportsDir}` }),
    };
  });
  // 跟随插件落点：把采集目录改回探测到的插件真实写入位置（用户不必自己找路径、也不必改浏览器下载目录）。
  handleIpc(IPC.chatExportsFollow, (_e, sessionId?: unknown) => {
    requireAdminContext(sessionId, IPC.chatExportsFollow);
    if (!pluginChatExportsDir) {
      return { ok: false, error: '没探测到浏览器下载目录，无法自动跟随；请点「更改路径」手动选。' };
    }
    try {
      mkdirSync(pluginChatExportsDir, { recursive: true });
      writeFileSync(chatExportsCfgFile, `${JSON.stringify({ dir: pluginChatExportsDir }, null, 2)}\n`, {
        encoding: 'utf8', mode: 0o600,
      });
    } catch (err) {
      return { ok: false, error: `跟随失败：${String((err as Error)?.message ?? err)}` };
    }
    chatExportsDir = pluginChatExportsDir;
    void mlog('collector:chat-exports-follow-plugin', { dir: chatExportsDir });
    actionLog('collector', 'chat-exports-follow-plugin', { dir: chatExportsDir });
    return { ok: true, dir: chatExportsDir };
  });
  // 壳层「网页导出状态」（0.3.0）：读接收端记账文件，给引导卡显示「最近一次网页导出」。
  // 没有记录 = 应用运行以来还没收到过任何网页导出（不是故障，由 UI 说清口径与指引）。
  handleIpc(IPC.webchatExportStatus, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.webchatExportStatus);
    const file = classifiedPath(USER_DATA, 'webchat-export-status.json');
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
      dir: chatExportsDir,
      listDirs: (p) => list(p, true),
      listFiles: (p) => list(p, false),
    });
    return { ok: true, dir: chatExportsDir, sites, total: sites.reduce((n, s) => n + s.count, 0) };
  });
  // 网页对话导出完整性审计（2026-11-17 用户诉求）：
  // 「请判断一下导出文档和原对话有无差异，是不是全部导出有无遗漏，正确率如何统计」
  // 口径见 core/memagent/webchatAudit.ts。这里跑一次比对，返回**人话报告**（不是 JSON 原文）。
  // 审计快照由插件随导出一起送上来（接收端落 <数据根>/webchat-audit/）；
  // 没有快照 = 那些导出发生在本功能上线之前 → 如实说「无法比对」，不估数。
  handleIpc(IPC.webchatAuditRun, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.webchatAuditRun);
    const dir = resolveAuditDir(USER_DATA);
    try {
      const out = runAudit(dir);
      actionLog('collector', 'webchat-audit-run', {
        sessions: out.summary.sessions,
        withSnapshot: out.summary.sessionsWithSnapshot,
        accuracy: out.summary.accuracy,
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
      };
    } catch (e) {
      const error = String((e as Error)?.message ?? e);
      actionLog('collector', 'webchat-audit-failed', { error }, { level: 'warn' });
      return { ok: false, error: `审计失败：${error}` };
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
      backupDir = await backupBeforeKernelChange('webchat-purge', 'webchat:purge-backup');
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      actionLog('kernel', 'webchat:purge-backup-fail', { error: err }, { level: 'error' });
      return { ok: false, error: `清理前备份失败：${err}` };
    }
    try {
      const now = Date.now();
      const report = await purgeWebchatExports({
        storage, vector: collectorVector, admin_user_id: gate.ctx.user_id,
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
    if (!existsSync(chatExportsDir)) {
      return { ok: false, error: `目录不存在：${chatExportsDir}` };
    }
    const err = await shell.openPath(chatExportsDir);
    return err ? { ok: false, error: err } : { ok: true, path: chatExportsDir };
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
      writeFileSync(chatExportsCfgFile, `${JSON.stringify({ dir }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      return { ok: false, error: `保存配置失败：${String((err as Error)?.message ?? err)}` };
    }
    chatExportsDir = dir;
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
        targetDir: join(USER_DATA, 'webchat-extension'),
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

  // 插件导出接收端（根因见 webchatIngest.ts 顶部）：QQ 浏览器把 chrome.downloads 的
  // chat-exports/<站点>/ 子目录整个剥掉、文件甩进 %TEMP%，应用扫 Downloads\chat-exports
  // 永远「采到 0 条」。这里起一个只监听 127.0.0.1 的接收端，把「端口 + 令牌」写进插件
  // 目录的 runtime.json；插件据此直推 → 由应用自己写进 chatExportsDir → 采集器必然扫到。
  try {
    const ingestCfgFile = classifiedPath(USER_DATA, 'webchat-ingest.json');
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
    const exportStatusFile = classifiedPath(USER_DATA, 'webchat-export-status.json');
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
      resolveExportDir: () => chatExportsDir,
      // 诊断线索走独立目录：不进导出目录，采集器不会把它当对话扫走
      resolveDiagDir: () => classifiedDir(USER_DATA, 'webchat-verify'),
      // 审计快照走独立目录：原对话 + 导出文档成对落盘，供「导出完整性审计」逐条比对
      resolveAuditDir: () => resolveAuditDir(USER_DATA),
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
        webchatIngestEndpoint = { port, token: ingestToken };
        ingest.on('error', (e) => {
          actionLog('collector', 'webchat-ingest-error', { error: String((e as Error)?.message ?? e) }, { level: 'warn' });
        });
        try {
          const runtime = writeWebchatRuntime({ extDir: webchatExtensionDir(), port, token: ingestToken });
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
    webchatAutoRef = createWebchatAutoCollector({
      root: () => USER_DATA,
      coreJsPath: () => join(webchatExtensionDir(), 'shared', 'core.js'),
      ingest: () => webchatIngestEndpoint,
      // 与接收端共用同一导出目录真源：已采会话集合从实际 .md 文件名读，不再依赖旧内容账
      exportDir: () => chatExportsDir,
      log: (event, data, level) => actionLog('collector', event, data ?? {}, level ? { level } : undefined),
    });
    actionLog('collector', 'webchat-auto:ready', {
      enabled: webchatAutoRef.state().config.enabled,
      intervalMinutes: webchatAutoRef.state().config.intervalMinutes,
    });
  } catch (e) {
    actionLog('collector', 'webchat-auto:init-failed', {
      error: String((e as Error)?.message ?? e),
    }, { level: 'error' });
  }
  const registryDisplayIcons = (): string[] => {
    if (process.platform !== 'win32') return [];
    const roots = [
      'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    ];
    const icons: string[] = [];
    for (const root of roots) {
      try {
        const text = execFileSync('reg', ['query', root, '/s', '/v', 'DisplayIcon'], {
          encoding: 'utf8', windowsHide: true, timeout: 3000,
        });
        for (const line of text.split(/\r?\n/)) {
          const m = line.match(/^\s*DisplayIcon\s+REG_SZ\s+(.+)$/i);
          if (m && /msedge|QQBrowser/i.test(m[1])) icons.push(m[1].trim());
        }
      } catch {
        // 注册表读不到时回退固定路径；QQ 装在非系统盘时这里能补上 DisplayIcon。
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
      registryIcons: registryDisplayIcons(),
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

  // ── 跨 Agent 会话共享 Phase 3：本机会话交接 UI 的 IPC ─────────────────────
  // 会话正文只在本机渲染层看；MCP 永不返回 L0 原文。这里同样不返回 L0 密文。
  const localSessionAccount = (ctx: TenantContext): ScopeAccount => ({
    user_id: ctx.user_id,
    team_id: ctx.team_id,
    enterprise_id: ctx.enterprise_id,
    is_admin: ctx.role === 'admin',
    scope_project_ids: ['*'],
    kernel_user_id: tenantTriple.user_id,
  });
  const canEditSession = (ctx: TenantContext, row: SessionRecord): boolean => (
    ctx.role === 'admin'
    || row.owner_user_id === ctx.user_id
    || (!!row.owner_user_id && row.owner_user_id === tenantTriple.user_id)
  );
  const appendSessionAudit = async (action: 'session_read' | 'session_handoff' | 'session_share' | 'session_summary' | 'session_backfill' | 'session_forget' | 'session_export' | 'session_import', projectId: string, detail: Record<string, unknown>): Promise<void> => {
    try {
      await storage.appendAudit({
        request_id: `req_${action}_${Date.now()}`,
        action,
        ts: Date.now(),
        project_id: projectId,
        enterprise_id: tenantTriple.enterprise_id,
        team_id: tenantTriple.team_id,
        detail,
      });
    } catch (e) {
      void mlog('session:audit-failed', { action, error: String((e as Error)?.message ?? e) });
    }
  };

  handleIpc(IPC.sessionList, (_e, filter?: unknown, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionList);
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const f = filter && typeof filter === 'object' ? filter as Record<string, unknown> : {};
    const page = sessionStore.listSessions({
      account: localSessionAccount(ctx),
      project_id: typeof f.project_id === 'string' && f.project_id.trim() !== '' ? f.project_id : 'P1',
      ...(typeof f.agent === 'string' && f.agent.trim() !== '' ? { agent: f.agent } : {}),
      ...(typeof f.status === 'string' && isSessionStatus(f.status) ? { status: f.status } : {}),
      ...(typeof f.visibility === 'string' && isSessionVisibility(f.visibility) ? { visibility: f.visibility } : {}),
      ...(typeof f.since === 'number' && Number.isFinite(f.since) ? { since: f.since } : {}),
      ...(typeof f.query === 'string' && f.query.trim() !== '' ? { query: f.query } : {}),
      ...(typeof f.limit === 'number' ? { limit: f.limit } : {}),
      ...(typeof f.offset === 'number' ? { offset: f.offset } : {}),
      ...(f.include_deleted === true ? { includeDeleted: true } : {}),
      ...(f.include_archived === true ? { includeArchived: true } : {}),
    });
    return { ok: true, ...page };
  });

  handleIpc(IPC.sessionGet, async (_e, payload?: unknown, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionGet);
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    const sid = typeof p.session_id === 'string' ? p.session_id.trim() : '';
    if (sid === '') return { ok: false, error: '缺少 session_id' };
    const account = localSessionAccount(ctx);
    const r = sessionStore.getSession(sid, {
      includeTurns: p.include_turns !== false,
      account,
      ...(typeof p.turn_limit === 'number' ? { turnLimit: p.turn_limit } : {}),
      ...(typeof p.turn_start === 'number' ? { turnStart: p.turn_start } : {}),
    });
    if (!r) return { ok: false, error: `会话不存在、已删除或当前账号不可见：${sid}` };
    const turnsReadable = sessionTurnsReadable(r.session, account);
    const safe = turnsReadable ? r : { ...r, turns: [], total_turns: r.session.turn_count };
    await appendSessionAudit('session_read', r.session.project_id, {
      session_id: sid,
      scope: ctx.role === 'admin' ? 'admin' : 'local',
      turns: safe.turns.length,
      turns_hidden: !turnsReadable,
    });
    return { ok: true, ...safe, turns_hidden: !turnsReadable, can_edit: canEditSession(ctx, r.session) };
  });

  handleIpc(IPC.sessionStatus, (_e, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionStatus);
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const account = localSessionAccount(ctx);
    return { ok: true, ...sessionStore.health(account), collector: { running: !reconciler.stopped, intervalMs: reconciler.intervalMs } };
  });

  handleIpc(IPC.sessionBackfillStart, (_e, sessionId?: unknown) => {
    const gate = requireDataUse(sessionId, IPC.sessionBackfillStart);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    if (sessionBackfillInFlight) return { ok: false, error: '会话历史回填正在运行，请稍后查看进度' };
    void runSessionBackfill();
    return { ok: true, started: true, status: sessionBackfillState };
  });

  handleIpc(IPC.sessionBackfillStatus, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.sessionBackfillStatus);
    return { ok: true, status: sessionBackfillState };
  });

  handleIpc(IPC.sessionCoverage, (_e, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionCoverage);
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const account = localSessionAccount(ctx);
    const sources = buildSources();
    const rows = sessionStore.coverage(account);
    // 接入页有几张卡就返回几条：名单来自 agent-onboard.json，不再只列“库里已有会话”的 6 个源。
    const onboard = onboardCardNames();
    const inventoryNames = onboard.length > 0
      ? onboard
      : (detectedAgentNames.length > 0 ? detectedAgentNames : rows.map((a) => a.agent));
    const agents = buildAgentCoverage(agentSessionInventory(inventoryNames), rows);
    const unsupported = agents
      .filter((a) => a.state === 'unsupported')
      .map((a) => ({ agent: a.agent, path: a.source_path ?? '', reason: a.reason ?? '当前不可读' }));
    return {
      ok: true,
      health: sessionStore.health(account),
      agents,
      unsupported,
      projects: sessionStore.projects(account),
      source_health: sessionStore.sourceHealth(),
      sources: {
        enabled: sources.filter((s) => existsSync(s.dir)).length,
        total: sources.length,
      },
      collector: {
        running: !reconciler.stopped,
        intervalMs: reconciler.intervalMs,
        ...(lastApply ? { last: { written: lastApply.written, filtered: lastApply.filtered, failed: lastApply.failed, ts: lastApply.ts } } : {}),
      },
    };
  });

  // ── Trae CN 加密会话库采集（2026-12-10）─────────────────────────────────
  // 密钥只在 Trae 运行时可读，解密 800MB+ 库耗时数十秒：
  //   · 手动：接入页按钮显式触发（带登录+数据用途门禁）；
  //   · 自动：按「库文件签名（大小+mtime）」变化低频轮询，库没变绝不重复扫，
  //     失败后 1 小时内不再重试，避免空转占 CPU。
  // 主进程持有密钥与明文库（临时目录，用完即删）；IPC 只回统计，不回密钥/路径/正文。
  const TRAE_DB_PATH = join(
    process.env.APPDATA
      ?? (process.platform === 'win32' ? join(process.env.USERPROFILE ?? '', 'AppData', 'Roaming') : ''),
    'Trae CN', 'ModularData', 'ai-agent', 'database.db',
  );
  // 开发态用仓库 tools/；打包态脚本随 extraResources 落在 <resources>/trae-tools/。
  const TRAE_SCAN_SCRIPT = app.isPackaged
    ? join(process.resourcesPath, 'trae-tools', 'trae-key-scan.py')
    : join(process.cwd(), 'tools', 'trae-key-scan.py');
  // 运维可调：TRAE_AUTO_FIRST_DELAY_MS / TRAE_AUTO_INTERVAL_MS 便于现场验证与降频，缺省 90s / 30min。
  const envMs = (name: string, fallback: number): number => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v >= 1000 ? v : fallback;
  };
  const TRAE_AUTO_INTERVAL_MS = envMs('TRAE_AUTO_INTERVAL_MS', 30 * 60_000);
  const TRAE_AUTO_FIRST_DELAY_MS = envMs('TRAE_AUTO_FIRST_DELAY_MS', 90_000);
  const TRAE_AUTO_RETRY_MS = 60 * 60_000;
  const TRAE_STATE_FILE = () => classifiedPath(USER_DATA, 'trae-import-state.json');

  interface TraeImportOutcome {
    ok: boolean;
    sessions: number;
    turns: number;
    inserted?: number;
    skipped?: number;
    created?: number;
    error?: string;
    keyMode?: string;
    elapsedMs?: number;
    scannedMb?: number;
    samples?: string[];
  }

  /** 采集 + 落库（手动/自动共用，不含权限门禁）：只写会话轮次，不产 memories。 */
  async function runTraeImport(origin: 'manual' | 'auto'): Promise<TraeImportOutcome> {
    if (!sessionStore) return { ok: false, sessions: 0, turns: 0, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const started = Date.now();
    try {
      const result = await importTraeSessions({
        dbPath: TRAE_DB_PATH,
        scriptPath: TRAE_SCAN_SCRIPT,
        // 归属与常规采集同口径（本机内核用户 + 默认可见性）：不写就会落成
        // visibility='private' + owner=null，成员视角读不到 → 覆盖卡显示 0 会话。
        account: {
          user_id: tenantTriple.user_id,
          team_id: tenantTriple.team_id,
          enterprise_id: tenantTriple.enterprise_id,
          visibility: defaultSessionVisibility(),
        },
      });
      if (!result.ok || !result.prepared) {
        void mlog('trae:import-failed', { origin, error: result.error, ms: Date.now() - started });
        actionLog('trae', 'import-failed', { origin, error: result.error, ms: Date.now() - started }, { level: 'warn' });
        return { ok: false, sessions: 0, turns: 0, error: result.error, ...(result.keyMode ? { keyMode: result.keyMode } : {}) };
      }

      // 会话层落库：与常规采集同口径（ensureSessions 建实体 + appendTurns 幂等 + 审计）。
      // 只写会话轮次，不产 memories——正文的记忆层由常规采集器按 L0 口径另走，这里不伪造记忆。
      const prepared = result.prepared;
      const ids = sessionStore.ensureSessions(prepared);
      const sr = sessionStore.appendTurns(prepared);
      sessionStore.linkTurnMemories(sr.session_ids);
      try {
        await storage.appendAudit({
          request_id: `req_trae_${Date.now()}`,
          action: 'session_ingest' as AuditAction,
          ts: Date.now(),
          project_id: 'P1',
          // 采集是本机共享动作：补机器租户、不写登录用户，避免成员首页按 user_id 过滤后整批漏掉。
          enterprise_id: tenantTriple.enterprise_id,
          team_id: tenantTriple.team_id,
          detail: {
            source: 'trae-import', origin,
            sessions_created: sr.sessionsCreated, sessions_updated: sr.sessionsUpdated,
            turns_inserted: sr.turnsInserted, turns_skipped: sr.turnsSkipped,
            key_mode: result.keyMode ?? 'unknown', ms: Date.now() - started,
          },
        });
      } catch (e) {
        void mlog('trae:audit-failed', { error: String((e as Error)?.message ?? e) });
      }
      void mlog('trae:import-done', {
        origin, sessions: result.sessions, turns: result.turns, inserted: sr.turnsInserted,
        created: ids.size, ms: Date.now() - started,
      });
      actionLog('trae', 'import-done', {
        origin, sessions: result.sessions, turns: result.turns,
        inserted: sr.turnsInserted, created: ids.size, ms: Date.now() - started,
      });
      return {
        ok: true,
        sessions: result.sessions,
        turns: result.turns,
        inserted: sr.turnsInserted,
        skipped: sr.turnsSkipped,
        created: ids.size,
        ...(result.samples ? { samples: result.samples } : {}),
        ...(result.keyMode ? { keyMode: result.keyMode } : {}),
        ...(result.elapsedMs !== undefined ? { elapsedMs: result.elapsedMs } : {}),
        ...(result.scannedMb !== undefined ? { scannedMb: result.scannedMb } : {}),
      };
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      void mlog('trae:import-exception', { origin, error: msg });
      actionLog('trae', 'import-exception', { origin, error: msg }, { level: 'error' });
      return { ok: false, sessions: 0, turns: 0, error: `采集异常：${msg.slice(0, 200)}` };
    }
  }

  let traeImportInFlight = false;
  handleIpc(IPC.traeImport, async (_e, sessionId?: unknown) => {
    const gate = requireDataUse(sessionId, IPC.traeImport);
    if (!gate.ok) return { ok: false, error: gate.error, sessions: 0, turns: 0 };
    if (traeImportInFlight) return { ok: false, error: 'Trae 会话采集正在进行，请稍后查看覆盖表', sessions: 0, turns: 0 };
    traeImportInFlight = true;
    try {
      // 会话上下文用于审计归属；未登录/会话失效时如实拒绝，不抛裸异常给 UI。
      try {
        requireSessionContext(sessionId, IPC.traeImport);
      } catch (e) {
        actionLog('ipc', IPC.traeImport, { denied: 'session_context' }, { level: 'warn' });
        return { ok: false, error: `未登录或会话已失效，无法采集：${String((e as Error)?.message ?? e).slice(0, 80)}`, sessions: 0, turns: 0 };
      }
      const r = await runTraeImport('manual');
      // 手动成功即视为「已消费当前库版本」，自动轮询不会紧接着再跑一遍。
      if (r.ok) writeTraeAutoState({ ...readTraeAutoState(), last_sig: traeDbSignature(), last_ok_at: Date.now() });
      return r;
    } finally {
      traeImportInFlight = false;
    }
  });

  // ── Trae 自动采集（库变化才扫）──────────────────────────────────────────
  function readTraeAutoState(): TraeAutoState {
    try { return JSON.parse(readFileSync(TRAE_STATE_FILE(), 'utf8')) as TraeAutoState; } catch { return {}; }
  }
  function writeTraeAutoState(s: TraeAutoState): void {
    try { writeFileSync(TRAE_STATE_FILE(), JSON.stringify(s, null, 2), 'utf8'); } catch { /* 状态文件写失败不影响采集 */ }
  }
  /** 库签名：主库 + WAL 的大小与 mtime；读不到返回空串（Trae 未安装/未运行）。 */
  function traeDbSignature(): string {
    try {
      const main = statSync(TRAE_DB_PATH);
      let wal = '';
      try {
        const w = statSync(`${TRAE_DB_PATH}-wal`);
        wal = `${w.size}:${Math.round(w.mtimeMs)}`;
      } catch { /* 没有 WAL 是正常态 */ }
      return `${main.size}:${Math.round(main.mtimeMs)}:${wal}`;
    } catch {
      return '';
    }
  }
  async function runTraeAutoTick(): Promise<void> {
    if (!sessionStore) return;
    const sig = traeDbSignature();
    const st = readTraeAutoState();
    const decision = planTraeAutoRun({ sig, state: st, now: Date.now(), inFlight: traeImportInFlight });
    if (!decision.run) {
      // 每轮记一条判据结论（30 分钟一条，不刷屏），便于排查「为什么没自动采集」。
      void mlog('trae:auto-tick', { run: false, reason: decision.reason });
      return;
    }
    traeImportInFlight = true;
    try {
      void mlog('trae:auto-import-start', { sig_len: sig.length });
      actionLog('trae', 'auto-import-start', { origin: 'auto' });
      const r = await runTraeImport('auto');
      const next: TraeAutoState = { ...st, last_attempt_at: Date.now(), ...(r.ok ? { last_sig: sig, last_ok_at: Date.now() } : { next_retry_at: Date.now() + TRAE_AUTO_RETRY_MS }) };
      writeTraeAutoState(next);
    } finally {
      traeImportInFlight = false;
    }
  }
  setTimeout(() => {
    void runTraeAutoTick();
    const timer = setInterval(() => void runTraeAutoTick(), TRAE_AUTO_INTERVAL_MS);
    timer.unref?.();
  }, TRAE_AUTO_FIRST_DELAY_MS).unref?.();

  handleIpc(IPC.sessionHandoff, async (_e, payload?: unknown, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionHandoff);
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    try {
      const account = localSessionAccount(ctx);
      const pack = await buildHandoffPack(sessionStore, storageForAccount(storage, account), account, {
        ...(typeof p.project_id === 'string' && p.project_id.trim() !== '' ? { project_id: p.project_id.trim() } : {}),
        ...(typeof p.target_agent === 'string' && p.target_agent.trim() !== '' ? { target_agent: p.target_agent.trim() } : {}),
        ...(typeof p.query === 'string' && p.query.trim() !== '' ? { query: p.query.trim() } : {}),
        ...(Array.isArray(p.session_ids) ? { session_ids: p.session_ids.filter((x): x is string => typeof x === 'string') } : {}),
        ...(typeof p.budget_tokens === 'number' ? { budget_tokens: p.budget_tokens } : {}),
        ...(p.include_evidence === false ? { include_evidence: false } : {}),
      });
      await appendSessionAudit('session_handoff', pack.project_id, {
        pack_id: pack.pack_id,
        session_ids: pack.sessions.map((s) => s.session_id),
        target_agent: pack.target_agent ?? undefined,
        tokens: pack.token_estimate,
        warnings_count: pack.warnings.length,
      });
      // 一键交接：指纹在服务端用定位字段算（node:crypto 不进浏览器），随包返回接手串。
      // objective 来自 payload.query（默认「继续上次工作」），不参与指纹，只给人看。
      const takeoverSessionId = Array.isArray(p.session_ids) && typeof p.session_ids[0] === 'string'
        ? p.session_ids[0]
        : pack.sessions[0]?.session_id;
      let takeover_command: string | undefined;
      if (takeoverSessionId) {
        try {
          takeover_command = buildTakeoverCommand({
            projectId: pack.project_id,
            sessionId: takeoverSessionId,
            objective: typeof p.query === 'string' && p.query.trim() ? p.query.trim() : '继续上次工作',
          });
        } catch { /* 定位字段不合法时不给接手串，不阻断交接包 */ }
      }
      return { ok: true, pack, takeover_command };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });

  handleIpc(IPC.sessionShare, async (_e, payload?: unknown, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionShare);
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    const sid = typeof p.session_id === 'string' ? p.session_id.trim() : '';
    if (!sid) return { ok: false, error: '缺少 session_id' };
    const account = localSessionAccount(ctx);
    const current = sessionStore.getSession(sid, { includeTurns: false });
    if (!current) return { ok: false, error: `会话不存在或已删除：${sid}` };
    if (!sessionInAccountScope(current.session, account)) return { ok: false, error: '当前账号无权修改该会话' };
    if (!canEditSession(ctx, current.session)) return { ok: false, error: '只有会话所有者或管理员可以修改共享范围' };
    if (p.visibility !== undefined && !isSessionVisibility(p.visibility)) return { ok: false, error: 'visibility 必须是 private/project/team' };
    if (p.pinned !== undefined && typeof p.pinned !== 'boolean') return { ok: false, error: 'pinned 必须是布尔值' };
    if (p.archived !== undefined && typeof p.archived !== 'boolean') return { ok: false, error: 'archived 必须是布尔值' };
    if (p.visibility === undefined && p.pinned === undefined && p.archived === undefined) return { ok: false, error: '没有可修改的字段' };
    const updated = sessionStore.updateSharing(sid, {
      ...(p.visibility !== undefined ? { visibility: p.visibility } : {}),
      ...(p.pinned !== undefined ? { pinned: p.pinned } : {}),
      ...(p.archived !== undefined ? { archived: p.archived } : {}),
    });
    if (!updated) return { ok: false, error: '会话更新失败（可能已删除）' };
    await appendSessionAudit('session_share', updated.project_id, {
      session_id: sid,
      from: current.session.visibility,
      to: updated.visibility,
    });
    return { ok: true, session: updated };
  });

  handleIpc(IPC.sessionSummarize, async (_e, payload?: unknown, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionSummarize);
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    const sid = typeof p.session_id === 'string' ? p.session_id.trim() : '';
    if (!sid) return { ok: false, error: '缺少 session_id' };
    const current = sessionStore.getSession(sid, { includeTurns: false });
    if (!current) return { ok: false, error: `会话不存在或已删除：${sid}` };
    if (!sessionInAccountScope(current.session, localSessionAccount(ctx))) return { ok: false, error: '当前账号无权访问该会话' };
    if (!canEditSession(ctx, current.session)) return { ok: false, error: '只有会话所有者或管理员可以重新总结' };
    const proxy = await sessionSummaryProxyOptions();
    const result = await summarizeSession(sessionStore, sid, {
      provider: llmGateway,
      proxy,
      useLlm: p.use_llm !== false,
      force: true,
      onAudit: (event) => appendSessionAudit('session_summary', event.project_id, {
        session_id: event.session_id, source: event.source, version: event.version,
        ...(event.model ? { model: event.model } : {}),
        ...(event.proxy_source ? { proxy_source: event.proxy_source } : {}),
        ...(typeof event.proxy_cost === 'number' ? { proxy_cost: event.proxy_cost } : {}),
        ...(event.proxy_reason ? { proxy_reason: event.proxy_reason } : {}),
        warnings_count: event.warnings_count,
      }),
    });
    if (!result) return { ok: false, error: '会话没有可总结的轮次，或摘要写入失败' };
    return { ok: true, result };
  });

  handleIpc(IPC.sessionForget, async (_e, payload?: unknown, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionForget);
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    const sid = typeof p.session_id === 'string' ? p.session_id.trim() : '';
    if (!sid) return { ok: false, error: '缺少 session_id' };
    const current = sessionStore.getSession(sid, { includeTurns: false, includeDeleted: true });
    if (!current) return { ok: false, error: `会话不存在：${sid}` };
    if (!sessionInAccountScope(current.session, localSessionAccount(ctx))) {
      return { ok: false, error: '当前账号无权访问该会话' };
    }
    if (!canEditSession(ctx, current.session)) return { ok: false, error: '只有会话所有者或管理员可以遗忘会话' };
    const reason = typeof p.reason === 'string' ? p.reason.trim().slice(0, 120) : '';
    const result = sessionStore.forgetSession(sid);
    if (!result) return { ok: false, error: `会话不存在：${sid}` };
    if (!result.already_forgotten) {
      await appendSessionAudit('session_forget', current.session.project_id, {
        session_id: result.session_id,
        turns_deleted: result.turns_deleted,
        ...(reason ? { reason } : {}),
      });
    }
    return { ok: true, ...result };
  });

  handleIpc(IPC.sessionRetention, async (_e, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionRetention);
    if (ctx.role !== 'admin') return { ok: false, error: '仅管理员可执行保留期清理' };
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const result = await runSessionRetention('manual');
    if (!result) return { ok: false, error: '保留期清理失败：详见日志 session:retention-failed' };
    return { ok: true, result };
  });

  handleIpc(IPC.sessionExportPack, async (_e, payload?: unknown, sessionId?: unknown) => {
    const gate = requireDataUse(sessionId, IPC.sessionExportPack);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    const password = typeof p.password === 'string' ? p.password : '';
    const projectId = typeof p.project_id === 'string' && p.project_id.trim() ? p.project_id.trim() : 'P1';
    const ids = Array.isArray(p.session_ids)
      ? p.session_ids.filter((x): x is string => typeof x === 'string')
      : undefined;
    try {
      const account = localSessionAccount(gate.ctx);
      const result = exportSessionPack(sessionStore, account, {
        project_id: projectId,
        ...(ids && ids.length > 0 ? { session_ids: ids } : {}),
        password,
      });
      await appendSessionAudit('session_export', projectId, {
        sessions: result.sessions,
        turns: result.turns,
        bytes: result.bytes,
        scope: ids && ids.length > 0 ? 'selected' : 'project',
      });
      return result;
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });

  handleIpc(IPC.sessionImportPack, async (_e, payload?: unknown, sessionId?: unknown) => {
    const gate = requireDataUse(sessionId, IPC.sessionImportPack);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
    const raw = typeof p.json === 'string' ? p.json : '';
    const password = typeof p.password === 'string' ? p.password : '';
    try {
      const account = localSessionAccount(gate.ctx);
      const result = importSessionPack(sessionStore, account, raw, password);
      await appendSessionAudit('session_import', 'P_SYSTEM', {
        imported: result.imported,
        merged: result.merged,
        skipped: result.skipped,
        turns_imported: result.turns_imported,
      });
      return result;
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });

  handleIpc(IPC.collectorStatus, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.collectorStatus);
    const last = reconciler.last;
    return {
      ok: true,
      running: !reconciler.stopped,
      intervalMs: reconciler.intervalMs,
      last: last ? { collected: last.collected, deduped: last.deduped, roleSkipped: last.roleSkipped, skipped: last.skipped, ts: last.ts } : null,
      // 批次41-D：失败退避状态（连续失败轮数 + 是否已因达上限停自动重试；UI 显示「上次失败原因 + 手动重跑」）
      consecutiveFails: reconciler.consecutiveFails,
      autoRetryStopped: reconciler.autoRetryStopped,
      // 批次35：清空重采进度（本轮入库/质量门拦下）+ 追采是否在跑
      apply: lastApply,
      // 批次41-W：最近一轮是不是「L0 写密钥没解锁」——这是用户输管理密码就能解的障，
      // 页面据此直接给解锁入口，而不是只报 failed=N 让用户猜。只有布尔与计数，无正文。
      l0_locked_writes: lastApply !== null && lastApply.failed_l0_locked > 0,
      recollecting: recollectInFlight,
    };
  });
  // 19.9 接入成功立即对账：不等 5min 周期，接入后马上读新 agent 的会话日志
  // T1（数据使用门禁 · 按实际场景收缩）：触发采集会读取本机 Agent 会话数据 → 需登录会话
  // （admin/member 均放行，admin 强制打 admin_override 审计标）；签名 (agentNames, sessionId)，
  // hostCall 展开参数时调用方须传 [agentNames, sessionId]。
  handleIpc(IPC.collectorTriggerNow, async (_e, agentNames?: string[], sessionId?: string) => {
    const gate = requireDataUse(sessionId, IPC.collectorTriggerNow);
    if (!gate.ok) {
      return { ok: false, error: gate.error, collected: 0, deduped: 0, roleSkipped: 0, skipped: [], ts: Date.now() };
    }
    // 把 detector/接入流程探测到的 agent 并入白名单，再触发一轮采集
    if (agentNames && agentNames.length > 0) {
      detectedAgentNames = [...new Set([...detectedAgentNames, ...agentNames])];
    }
    const r = await reconciler.runOnce();
    // 批次41-D：手动重跑也按成败口径回显——reconciler 失败时给合成占位 skipped[0]='采集异常: …'，据此区分「跑成功」与「没推进」
    const advanced = !(r.skipped[0] ?? '').startsWith('采集异常');
    return {
      ok: true,
      advanced,
      consecutiveFails: reconciler.consecutiveFails,
      autoRetryStopped: reconciler.autoRetryStopped,
      collected: r.collected,
      deduped: r.deduped,
      roleSkipped: r.roleSkipped,
      skipped: r.skipped,
      ts: r.ts,
    };
  });

  // ── 批次35：记忆库清空重采（用户拍板「库内内容全部删除，按新入库规则重新拉取」）──────
  // 收紧质量门只能挡住**以后**的写入，救不回已经落库的助手自述/过程旁白——那批噪声是旧采集口径
  // （助手消息照采）灌进来的，唯一诚实的做法是整库清空 + 采集游标归零 + 立即按新规则追采。
  // 顺序固定：备份 → 清空 → 清游标 → 追采。备份失败一律拒绝清空（不可逆操作不留裸奔窗口）。
  let recollectInFlight = false;

  const resetCollectorCursors = async (): Promise<{ ok: boolean; error?: string }> => {
    collectorCursor = {};
    collectorSeen = new Set<string>();
    try {
      await mkdir(USER_DATA, { recursive: true });
      await writeFile(
        collectorCursorFile,
        JSON.stringify({ cursor: {}, seen: [], updatedAt: new Date().toISOString() }),
        'utf8',
      );
      return { ok: true };
    } catch (e) {
      // 内存游标已归零、文件没写进去：如实回显，重启后会退回旧游标（可能漏采），不假装成功
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  };

  /** 清空后连续补采到「本轮采不到新消息」或轮次上限；单轮上限仍是 COLLECTOR_MAX_PER_ROUND。 */
  const runRecollectCatchUp = async (): Promise<void> => {
    recollectInFlight = true;
    let rounds = 0;
    let items = 0;
    try {
      while (rounds < RECOLLECT_MAX_ROUNDS) {
        const s = await reconciler.runOnce();
        rounds++;
        items += s.collected;
        if (s.collected === 0) break;
        await new Promise((resolve) => setTimeout(resolve, RECOLLECT_ROUND_GAP_MS));
      }
      void mlog('collector:recollect-done', {
        rounds, items, exhausted: rounds >= RECOLLECT_MAX_ROUNDS,
        written: lastApply?.written ?? 0, filtered: lastApply?.filtered ?? 0,
      });
      void drainDaemonPending('recollect');
    } catch (e) {
      void mlog('collector:recollect-error', { rounds, error: String((e as Error)?.message ?? e) });
    } finally {
      recollectInFlight = false;
    }
  };

  handleIpc(IPC.ledgerResetPreview, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.ledgerResetPreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      return {
        ok: true,
        preview: await scanLedgerForReset(storage),
        collector: { sourceCount: buildSources().length, recollecting: recollectInFlight, maxPerRound: COLLECTOR_MAX_PER_ROUND },
      };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.ledgerResetRecollect, async (_e, confirmText?: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.ledgerResetRecollect);
    if (!gate.ok) return { ok: false, error: gate.error };
    // 二次确认口令：清空不可逆，必须逐字输入 RESET（UI 也要求手输，不接受默认值）
    if ((confirmText ?? '').trim().toUpperCase() !== 'RESET') {
      actionLog('kernel', 'ledger:reset-rejected', { reason: 'confirm_text', user: gate.ctx.user_id });
      return { ok: false, error: '未输入确认口令 RESET，已取消（清空不可逆）' };
    }
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('ledger-reset', 'ledger:reset-backup');
      if (existsSync(collectorCursorFile)) {
        await copyFile(collectorCursorFile, join(backupDir, 'collector-cursor.json'));
      }
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      actionLog('kernel', 'ledger:reset-backup-fail', { error: err }, { level: 'error' });
      return { ok: false, error: `清空前备份失败：${err}` };
    }
    try {
      const now = Date.now();
      const report = await purgeLedger({
        storage, vector: collectorVector, admin_user_id: gate.ctx.user_id,
        request_id: `req_ledger_reset_${now}`, now, backup_confirmed: true,
      });
      const cursorReset = await resetCollectorCursors();
      actionLog('kernel', 'ledger:reset-recollect', {
        total: report.total, purged: report.purged, failed: report.failed,
        with_l0_cipher: report.with_l0_cipher, llm_refined: report.llm_refined,
        cursor_reset: cursorReset.ok, ...(cursorReset.ok ? {} : { cursor_error: cursorReset.error }),
        dir: backupDir,
      });
      // 批次41-C：清空后队列里全是幽灵（行都删了），对账摘除；随后追采会重新入队活行
      void reconcileRefineQueueDir('ledger-reset');
      // 追采放后台：IPC 立即返回回执，页面靠 collector:status 观察进度，不等几分钟
      void runRecollectCatchUp();
      return {
        ok: true, report, backup_dir: backupDir,
        cursor_reset: cursorReset.ok, cursor_error: cursorReset.error,
        recollecting: true,
      };
    } catch (e) { return l0Fail(e); }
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

  // ── 统一周期调度（批次48 A23.2）：单 tick 驱动四个 cron 任务 ────────────────────
  // 旧实现（批次4 起）：setTimeout(10min) + setInterval(6h) 只跑 runForgettingCycle，
  // 该周期把「层迁移 + 到龄归档 + 合并摘要 + 每周冷压缩」塞在同一轮里。
  // 新实现：同一批内核函数按 cron 拆成四个任务（decay / verdict_reminder / self_growth / archive），
  // 由**一个** 60s tick 统一评估到期；旧固定 interval 已整体删除（不存在两套调度器并跑）。
  //
  // 等价迁移（逐项说清）：
  //   · decay   ← 旧周期的「层迁移 + 合并摘要 + 每周冷压缩」。现在每日 02:00 执行（13.3 口径，
  //     旧的 6h 频率按调度规格收口；weeklyCompress 仍按 7 天窗口判定，不受频率变化影响）。
  //   · archive ← 旧周期里的 autoArchiveDays 段。现在每月 1 日 04:00 单独执行；decay 不再传
  //     autoArchiveDays → 同一 tick 内绝不会两处归档（无双跑）。
  //   · 漏跑补跑：到期判定 = 「上次真实 schedule_run 记录的 next_due_at」。应用关闭期间错过的
  //     时间点在启动后首个 tick 立即补跑一次；补跑写完新的 next_due_at 后不会在同一周期重复。
  //   · 开关：growth:v1 快照的 schedule 四项（decay 恒开 R5）。用户停用某项 → 到期只推进内存中
  //     的下次到期，不写运行审计；页面据「无 schedule_run 记录」显示未运行，不伪造已执行。
  //   · MAM_FORGETTING_DISABLED=1 仍只停 decay/archive（旧语义）；MAM_SCHEDULE_DISABLED=1 停整个 tick。
  //   · 每条真实执行（含 skipped/error）都写 action='schedule_run' 审计，detail 含
  //     task / host / expr / tz_offset_min / trigger / started_at / duration_ms / status / result / next_due_at。
  const SCHEDULE_HOST = 'electron-main';
  const SCHEDULE_TICK_MS = Number(process.env.MAM_SCHEDULE_TICK_MS) || 60_000;
  const SCHEDULE_FIRST_DELAY_MS = Number(
    process.env.MAM_SCHEDULE_FIRST_DELAY_MS || process.env.MAM_FORGETTING_FIRST_DELAY_MS,
  ) || 60_000;
  // 固定时区偏移（分钟，东为正）。Asia/Shanghai = +480；不读系统时区/夏令时表，调度计算是纯函数。
  const SCHEDULE_TZ_OFFSET_MIN = -new Date().getTimezoneOffset();
  const SCHEDULE_DISABLED = process.env.MAM_SCHEDULE_DISABLED === '1';
  const FORGETTING_DISABLED = process.env.MAM_FORGETTING_DISABLED === '1';

  type TaskOutcome = { status: 'ok' | 'skipped' | 'error'; result?: Record<string, unknown>; error?: string };

  /** decay：层迁移 + 合并摘要 + 每周冷压缩（**不带 autoArchiveDays**，归档归 archive 任务） */
  const runDecayTask = async (): Promise<TaskOutcome> => {
    const now = Date.now();
    const prefs = forgettingPrefsFromSnapshot(await storage.listMemories({}));
    // E2：utility 投影。shadow 只补快照（不改冷热），active 才把提示交给层迁移；
    // off 时整段不执行，冷却/迁移与改造前逐字一致。
    const echoProjection = growthConfigFromLedger(await storage.listMemories({})).echo.projection;
    const utility = echoProjection === 'active'
      ? (await refreshUtilityProjection(storage, { mode: 'active', now, force: true })).hints
      : undefined;
    const gcAudits = await storage.queryAudit({ action: 'gc' });
    const lastCompress = Math.max(
      0, ...gcAudits.filter((a) => a.detail?.weeklyCompress === true).map((a) => a.ts),
    );
    const weeklyCompress = now - lastCompress >= 7 * 24 * 3600_000;
    storage.beginBatch?.();
    try {
      const report = await runForgettingCycle(storage, now, {
        enabled: prefs.enabled, weeklyCompress, vector: collectorVector,
        halfLifeDays: prefs.halfLifeDays,
        exemptAll: prefs.exemptAll,
        ...(utility ? { utility } : {}),
      });
      void mlog('forgetting:cycle:done', { why: 'cron', prefs, weeklyCompress, ...report });
      actionLog('kernel', 'forgetting:cycle:done', { why: 'cron', prefs, weeklyCompress, ...report });
      const skipped = !prefs.enabled ? 'auto_policy_disabled'
        : prefs.exemptAll ? 'global_importance_locked' : null;
      return {
        status: skipped ? 'skipped' : 'ok',
        result: { ...report, weeklyCompress, skipped_reason: skipped, enabled: prefs.enabled },
      };
    } finally {
      storage.commitBatch();
    }
  };

  /** archive：只做到龄归档（与 decay 拆开，避免同一轮重复执行） */
  const runArchiveTask = async (): Promise<TaskOutcome> => {
    const now = Date.now();
    const prefs = forgettingPrefsFromSnapshot(await storage.listMemories({}));
    if (prefs.exemptAll) return { status: 'skipped', result: { reason: 'global_importance_locked' } };
    if (typeof prefs.autoArchiveDays !== 'number' || prefs.autoArchiveDays <= 0) {
      return { status: 'skipped', result: { reason: 'retention_not_configured' } };
    }
    storage.beginBatch?.();
    try {
      const archived = await archiveAgedMemories(storage, now, { autoArchiveDays: prefs.autoArchiveDays });
      if (archived > 0) {
        await storage.appendAudit({
          request_id: `req_${ulid(now)}`, action: 'archive', form: 'desktop', project_id: 'P_SYSTEM',
          ts: now, detail: { archived, source: 'schedule', threshold_days: prefs.autoArchiveDays },
        });
      }
      return { status: 'ok', result: { archived, threshold_days: prefs.autoArchiveDays } };
    } finally {
      storage.commitBatch();
    }
  };

  /**
   * sleep：每日 03:00 睡眠闭环（ECHO-LOOP v2 · E5，specs/tasks/ECHO-LOOP-V2.md §7.1）。
   * 八步全部复用既有内核函数（不新增判定）：回执补偿 → utility 重算 → T1 合并/归档 →
   * 冲突候选 → 复活 → GC 演算 → 到期验证/回滚。三个总闸全 off 时整轮零写入、零审计。
   * 与 decay（02:00）错开：decay 先按年龄口径推进冷热，睡眠轮再按新状态收敛。
   */
  const runSleepTask = async (): Promise<TaskOutcome> => {
    const now = Date.now();
    const echo = growthConfigFromLedger(await storage.listMemories({})).echo;
    storage.beginBatch?.();
    try {
      const report = await runSleepCycle(storage, {
        now,
        receiptMode: echo.receipt_mode,
        projection: echo.projection,
        lifecycle: echo.lifecycle_auto,
        approvalKeyFile: classifiedPath(USER_DATA, 'lifecycle-approval.key'),
        profileDerive: echo.profile_derive,
        force: true,
      });
      const failed = typeof report.error === 'string' && report.error.length > 0;
      void mlog('echo:sleep-cycle:done', { ...report });
      actionLog('kernel', 'echo:sleep-cycle:done', { ...report }, failed ? { level: 'error' } : undefined);
      return {
        status: failed ? 'error' : 'ok',
        result: { ...report } as unknown as Record<string, unknown>,
        ...(failed ? { error: report.error } : {}),
      };
    } finally {
      storage.commitBatch();
    }
  };

  /** verdict_reminder：真实查一次待裁决冲突数（中枢未装配 → 如实 skipped，不伪造提醒） */
  const runVerdictReminderTask = async (): Promise<TaskOutcome> => {
    if (!syncHub) return { status: 'skipped', result: { reason: 'sync_hub_unavailable' } };
    try {
      const conflicts = await syncHub.listConflicts(tenantTriple.team_id);
      return { status: 'ok', result: { team_id: tenantTriple.team_id, pending_conflicts: conflicts.length } };
    } catch (e) {
      return { status: 'error', error: String((e as Error)?.message ?? e) };
    }
  };

  /**
   * self_growth：跑真实回归（目标函数 = 写入期合并/不合并的 F1，门槛见 core/regression.ts）。
   * 三种结果都如实落账：insufficient_samples / weight_regression(not_adopted) / weight_tuned(adopted)，
   * schedule_run 的 status 同步区分「样本不足 / 未达门槛 / 已采纳」。
   */
  const runSelfGrowthTask = async (): Promise<TaskOutcome> => {
    const now = Date.now();
    const result = await runGrowthRegression(storage, {
      now, requestId: regressionRequestId(now), form: 'desktop',
      enterpriseId: tenantTriple.enterprise_id, teamId: tenantTriple.team_id,
    });
    // M3：读取期进化轮（recall_weights / feedback_policy）+ 到期回诊回滚。
    // 与判重回归相互独立：进化轮抛错只放弃本轮，绝不改变写入期闭环的既有结论。
    let evolution: Record<string, unknown> | undefined;
    try {
      const round = await runEvolutionRound(storage, {
        now, requestId: `req_evo_${ulid(now)}`, form: 'desktop',
        enterpriseId: tenantTriple.enterprise_id, teamId: tenantTriple.team_id,
      });
      const rollback = await runRollbackCheck(storage, {
        now, requestId: `req_evorb_${ulid(now)}`, form: 'desktop',
        enterpriseId: tenantTriple.enterprise_id, teamId: tenantTriple.team_id,
      });
      // M5-4：判重族的回诊（同一套 due_at / max_drop 口径，指标换成测试集 F1）
      const dedupRollback = await runDedupRollbackCheck(storage, {
        now, requestId: `req_evodrb_${ulid(now)}`, form: 'desktop',
        enterpriseId: tenantTriple.enterprise_id, teamId: tenantTriple.team_id,
      });
      evolution = { round, rollback, dedupRollback };
    } catch (e) {
      evolution = { error: String(e) };
    }
    let autoReflect: Record<string, unknown> | undefined;
    try {
      autoReflect = await runAutoReflectSweep();
    } catch (e) {
      autoReflect = { error: String(e) };
    }
    if (result.status === 'insufficient_samples') {
      return {
        status: 'skipped',
        result: { reason: 'insufficient_samples', counts: result.counts, accumulating: true, evolution, auto_reflect: autoReflect },
      };
    }
    if (result.status === 'not_adopted') {
      return {
        status: 'skipped',
        result: {
          reason: result.reason, not_adopted: true, counts: result.counts,
          before_f1: result.before.test.f1, after_f1: result.after.test.f1, evolution, auto_reflect: autoReflect,
        },
      };
    }
    return {
      status: 'ok',
      result: {
        adopted: true, counts: result.counts,
        before_f1: result.before.test.f1, after_f1: result.after.test.f1, evolution, auto_reflect: autoReflect,
      },
    };
  };

  const scheduleRunners: Record<ScheduleKey, () => Promise<TaskOutcome>> = {
    decay: runDecayTask,
    verdict_reminder: runVerdictReminderTask,
    self_growth: runSelfGrowthTask,
    archive: runArchiveTask,
    sleep: runSleepTask,
  };

  // 调度态只放内存：启动时从真实 schedule_run 审计恢复，运行后更新并落审计。
  /** 某任务的下次到期（毫秒）；无记录 = 立即到期（首跑/补跑） */
  const nextDueByTask = new Map<ScheduleKey, number>();
  const lastRunByTask = new Map<ScheduleKey, number>();
  let scheduleReady: Promise<void> | null = null;
  let tickBusy = false;

  const bootstrapScheduleState = async (): Promise<void> => {
    // M0：先取当前调度表达式（读失败 → null，resolveScheduleExpr 会回退各任务默认）。
    // 单独 try 是刻意的：配置读不到不应该让「从审计恢复调度态」也一起失败。
    let exprs: Awaited<ReturnType<typeof growthConfigFromLedger>>['schedule_exprs'] | null = null;
    try {
      exprs = growthConfigFromLedger(await storage.listMemories({})).schedule_exprs;
    } catch (e) {
      void mlog('schedule:bootstrap-config-error', { error: String((e as Error)?.message ?? e) });
    }
    try {
      const rows = await storage.queryAudit({ action: 'schedule_run' });
      for (const row of rows) {
        const d = row.detail as { task?: unknown; expr?: unknown; next_due_at?: unknown };
        if (typeof d?.task !== 'string') continue;
        const task = SCHEDULE_TASKS.find((t) => t.key === d.task);
        if (!task) continue;
        if (row.ts <= (lastRunByTask.get(task.key) ?? 0)) continue;
        lastRunByTask.set(task.key, row.ts);
        // M0：表达式以**当前配置**为准；历史审计里的 expr 只用来判断它的 next_due 是否还可信。
        // 不一致 → 旧 next_due 作废，按新表达式重算（否则重启后「改了频率却不生效」）。
        nextDueByTask.set(task.key, planNextDue({
          key: task.key,
          expr: resolveScheduleExpr(task.key, exprs),
          audit_expr: typeof d.expr === 'string' ? d.expr : null,
          audit_next_due: typeof d.next_due_at === 'number' && Number.isFinite(d.next_due_at)
            ? d.next_due_at : null,
          last_run_ts: row.ts,
          tz_offset_min: SCHEDULE_TZ_OFFSET_MIN,
        }));
      }
    } catch (e) {
      void mlog('schedule:bootstrap-error', { error: String((e as Error)?.message ?? e) });
    }
    const now = Date.now();
    for (const t of SCHEDULE_TASKS) if (!nextDueByTask.has(t.key)) nextDueByTask.set(t.key, now);
  };
  const ensureScheduleReady = (): Promise<void> => (scheduleReady ??= bootstrapScheduleState());

  const runScheduledTask = async (
    task: ScheduleTaskSpec, trigger: 'first' | 'cron' | 'catch_up', expr: string,
  ): Promise<void> => {
    const startedAt = Date.now();
    let outcome: TaskOutcome;
    try {
      outcome = await scheduleRunners[task.key]();
    } catch (e) {
      outcome = { status: 'error', error: String((e as Error)?.message ?? e) };
    }
    const finishedAt = Date.now();
    // M0：推进用**本次实际执行的表达式**（= 当前配置），不是 SCHEDULE_TASKS 里的静态值
    const next = advanceNextDue(expr, finishedAt, SCHEDULE_TZ_OFFSET_MIN);
    lastRunByTask.set(task.key, finishedAt);
    nextDueByTask.set(task.key, next);
    const detail = {
      task: task.key, host: SCHEDULE_HOST, expr, tz_offset_min: SCHEDULE_TZ_OFFSET_MIN,
      trigger, started_at: startedAt, duration_ms: finishedAt - startedAt,
      status: outcome.status, result: outcome.result ?? {}, error: outcome.error ?? null,
      next_due_at: next,
    };
    try {
      await storage.appendAudit({
        request_id: `req_${ulid(finishedAt)}`, action: 'schedule_run', form: 'desktop',
        project_id: 'P_SYSTEM', ts: finishedAt, detail,
      });
    } catch (e) {
      // 审计写盘失败：内存态仍前进（避免每分钟重跑），但必须留痕，页面会继续显示旧记录
      void mlog('schedule:audit-error', { task: task.key, error: String((e as Error)?.message ?? e) });
      actionLog('kernel', 'schedule:audit-error', { task: task.key, error: String((e as Error)?.message ?? e) }, { level: 'error' });
    }
    void mlog('schedule:run', detail);
    actionLog('kernel', 'schedule:run', detail, outcome.status === 'error' ? { level: 'error' } : undefined);
  };

  const runScheduleTick = async (why: string): Promise<void> => {
    if (tickBusy) {
      void mlog('schedule:tick-skip', { why, reason: 'busy' });
      return;
    }
    tickBusy = true;
    try {
      await ensureScheduleReady();
      const now = Date.now();
      const due = SCHEDULE_TASKS.filter((t) => (nextDueByTask.get(t.key) ?? now) <= now);
      if (due.length === 0) return;
      // 只有真有到期任务时才读一次 growth:v1 快照（避免每 60s 全库扫描）
      const cfg = growthConfigFromLedger(await storage.listMemories({}));
      for (const task of due) {
        // M0：每个任务的实际表达式只在这里解析一次（配置 → 脏值/缺字段回退该任务默认）
        const expr = resolveScheduleExpr(task.key, cfg.schedule_exprs);
        // 旧环境变量语义：只停遗忘相关三项（decay/archive/sleep）；其余任务照常
        if (FORGETTING_DISABLED && (task.key === 'decay' || task.key === 'archive' || task.key === 'sleep')) {
          nextDueByTask.set(task.key, advanceNextDue(expr, now, SCHEDULE_TZ_OFFSET_MIN));
          continue;
        }
        // 用户停用（decay 恒开）：只推进下次到期，不写运行审计（页面显示「未运行」而非伪造）
        if (task.key !== 'decay' && !cfg.schedule[task.key]) {
          nextDueByTask.set(task.key, advanceNextDue(expr, now, SCHEDULE_TZ_OFFSET_MIN));
          void mlog('schedule:task-disabled', { task: task.key, next_due_at: nextDueByTask.get(task.key) });
          continue;
        }
        const scheduledAt = nextDueByTask.get(task.key) ?? now;
        const hasRun = lastRunByTask.has(task.key);
        const trigger: 'first' | 'cron' | 'catch_up' = !hasRun ? 'first'
          : (now - scheduledAt >= 10 * 60_000 ? 'catch_up' : 'cron');
        await runScheduledTask(task, trigger, expr);
      }
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      void mlog('schedule:tick-error', { why, error: err });
      actionLog('kernel', 'schedule:tick-error', { why, error: err }, { level: 'error' });
    } finally {
      tickBusy = false;
    }
  };

  if (SCHEDULE_DISABLED) {
    void mlog('schedule:scheduler-disabled', { reason: 'MAM_SCHEDULE_DISABLED=1' });
  } else {
    void ensureScheduleReady();
    setTimeout(() => {
      void runScheduleTick('first');
      setInterval(() => void runScheduleTick('interval'), SCHEDULE_TICK_MS);
    }, SCHEDULE_FIRST_DELAY_MS);
    void mlog('bootstrap:schedule-created', {
      host: SCHEDULE_HOST, tickMs: SCHEDULE_TICK_MS, firstDelayMs: SCHEDULE_FIRST_DELAY_MS,
      tzOffsetMin: SCHEDULE_TZ_OFFSET_MIN, tasks: SCHEDULE_TASKS.map((t) => t.key),
    });
  }
  if (FORGETTING_DISABLED) {
    void mlog('forgetting:scheduler-disabled', { reason: 'MAM_FORGETTING_DISABLED=1' });
  }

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
  startFirstScan();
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
