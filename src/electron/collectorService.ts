// ── 会话采集服务（批次165 QUAL-07 第六批从 main.ts 抽出）─────────────────────────
// 含：游标/seenHashes 持久化、交接 daemon 分片落盘、首扫调度、采集源白名单与轮转、
// 会话历史回填（独立游标/sessionOnly/每轮 2000 轮）与 reconciler 整轮（含退避、批次提交、
// 会话落库+摘要、补炼入队）。
// 运行期变量（storage / sessionStore / llmGateway / tenantTriple / refineQueueDir）经 deps 读取；
// 对外只暴露原 bootstrap 内被其它域引用的那几项（reconciler、buildSources、回填状态、游标 setter…）。
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { classifiedPath } from '../shared/dataLayout.ts';
import { detectChatExportsDirs } from './chatExportsLocations.ts';
import { defaultAgentSources, scanSessionLogs, webchatExportSource } from '../core/memagent/sessionCollector.ts';
import { VAULT_EXPORT_DEFAULT_DIR } from '../core/memagent/conversationVaultExport.ts';
import type { CollectorCursor, ScanResult } from '../core/memagent/sessionCollector.ts';
import { createReconciler, applyScanToStore } from '../core/memagent/sessionCollector.ts';
import { DAEMON_DIR_NAME, drainCollectPending, PENDING_DIR_NAME } from '../core/memagent/collectDaemon.ts';
import { createFilePendingCodec } from '../core/memagent/pendingCrypto.ts';
import { resolveDefaultSessionVisibility } from '../core/memagent/sessionTypes.ts';
import { summarizeStaleSessions } from '../core/memagent/sessionSummary.ts';
import { coreWrite } from '../core/memagent/memories.ts';
import { enqueueRows, loadRefineQueue, saveRefineQueue } from '../core/memagent/refineQueue.ts';
import type { AuditAction, Category, Memory } from '../core/memagent/types.ts';
import type { SqliteStorage } from '../core/memagent/sqliteStorage.ts';
import type { SessionStore } from '../core/memagent/sessionStore.ts';
import type { L0Vault } from '../core/memagent/l0vault.ts';
import type { FileL0BlobStore } from '../core/memagent/l0Store.ts';
import type { TenantTriple } from '../shared/tenantDefaults.ts';
import type { JsVectorBackend } from '../core/memagent/vector.ts';
import type { LlmGatewayProvider } from './llmGateway.ts';
import type { ModelGateConfig } from '../core/memagent/qualityGate.ts';
import type { ModelJudgeOptions } from '../core/memagent/modelGate.ts';
import type { actionLog as actionLogFn } from './actionLog.ts';

export const COLLECTOR_INTERVAL_MS = 300_000;
export const COLLECTOR_MAX_PER_ROUND = 50;
export const COLLECTOR_FIRST_SCAN_DELAY_MS = 10_000;
export const COLLECTOR_BACKOFF_CAP_MS = 2 * 60 * 60_000;
export const COLLECTOR_MAX_CONSECUTIVE_FAILS = 6;
/** 插件兜底下载子目录白名单：相对浏览器下载目录，禁绝对路径与 .. */
export const DOWNLOAD_SUBDIR_RE = /^[a-zA-Z0-9_一-龥-]+(?:\/[a-zA-Z0-9_一-龥-]+)*$/;
/** 网页对话采集默认路径（用户 2026-12-26 指定）：与 AI对话归档默认目录同一处，缺失时不自动建目录 */
export const CHAT_EXPORTS_DEFAULT_DIR = VAULT_EXPORT_DEFAULT_DIR;
export function validateDownloadSubdir(value: string): string {
  const trimmed = String(value ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!trimmed || !DOWNLOAD_SUBDIR_RE.test(trimmed)) {
    throw new Error('下载子目录只能包含中英文、数字、下划线、连字符，且不能含 .. 或绝对路径');
  }
  return trimmed;
}

export const SESSION_BACKFILL_MAX_TURNS = 2000;
export const SESSION_BACKFILL_MAX_ROUNDS = 200;

export interface SessionBackfillState {
  running: boolean; done: boolean; rounds: number; turns: number;
  sessionsCreated: number; sessionsUpdated: number; skipped: string[];
  startedAt?: number; finishedAt?: number; error?: string; note?: string;
}

export interface CollectorServiceDeps {
  userData: string;
  libRoot: string;
  collectorCursorFile: string;
  sessionBackfillCursorFile: string;
  storage: SqliteStorage;
  vector: JsVectorBackend;
  sessionStore: SessionStore | null;
  tenantTriple: TenantTriple;
  l0Vault: L0Vault;
  l0BackupStore: FileL0BlobStore;
  getLlmGateway: () => LlmGatewayProvider | null;
  getRefineQueueDir: () => string | null;
  sessionSummaryProxyOptions: () => Promise<{ priceCap: number | null; costCap: number | null; usedToday: number }>;
  appendSessionAudit: (action: import('./sessionAudit.ts').SessionAuditAction, projectId: string, detail: Record<string, unknown>) => Promise<void>;
  gateRuntime: () => { gateJudge: ModelJudgeOptions; gateConfig: Partial<ModelGateConfig> };
  actionLog: typeof actionLogFn;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** 测试注入：覆盖网页对话采集默认目录（缺省 CHAT_EXPORTS_DEFAULT_DIR） */
  defaultChatExportsDir?: string;
  /** 测试注入：替换真实文件系统探测与扫描/等待 */
  scanSessionLogs?: typeof scanSessionLogs;
  sleep?: (ms: number) => Promise<void>;
  /** 本轮采集成功且游标推进后回调（用于自动导出脱敏对话到知识库） */
  onSessionsCollected?: (sessionIds: string[]) => void | Promise<void>;
}

export interface CollectorService {
  reconciler: ReturnType<typeof createReconciler>;
  collectorCursorFile: string;
  buildSources: (offset?: number) => ReturnType<typeof defaultAgentSources>;
  defaultSessionVisibility: () => 'private' | 'project';
  onboardCardNames: () => string[];
  getDetectedAgentNames: () => string[];
  addDetectedAgentNames: (names: string[]) => void;
  runSessionBackfill: () => Promise<void>;
  getSessionBackfillState: () => SessionBackfillState;
  isSessionBackfillInFlight: () => boolean;
  startFirstScan: () => void;
  drainDaemonPending: (why: string) => Promise<void>;
  getLastApply: () => { written: number; filtered: number; duplicated: number; failed: number; failed_l0_locked: number; ts: number } | null;
  setCollectorCursor: (c: CollectorCursor) => void;
  setCollectorSeen: (s: Set<string>) => void;
  getChatExportsDir: () => string;
  setChatExportsDir: (dir: string) => void;
  getDownloadSubdir: () => string;
  setDownloadSubdir: (value: string) => string;
  pluginChatExportsDir: string | null;
  chatExportsCfgFile: string;
  /** 测试用：触发一轮 reconciler（与 onScan 同一闭包） */
  runOnce: () => Promise<ScanResult>;
}

export async function createCollectorService(deps: CollectorServiceDeps): Promise<CollectorService> {
  const { actionLog, mlog } = deps;
  const USER_DATA = deps.userData;
  const storage = deps.storage;
  const collectorVector = deps.vector;
  const sessionStore = deps.sessionStore;
  const tenantTriple = deps.tenantTriple;
  const l0Vault = deps.l0Vault;
  const l0BackupStore = deps.l0BackupStore;
  const sessionBackfillCursorFile = deps.sessionBackfillCursorFile;
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const scanFn = deps.scanSessionLogs ?? scanSessionLogs;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  // 会话自动采集（§5.1 双链路补偿 P0）：游标 + seenHashes 持久化到 userData，首扫延迟、周期 5min，
  // 只读真实存在的 Agent 会话日志（Claude Code JSONL / workbuddy Markdown 等），无日志则诚实 skip。      
  const collectorCursorFile = deps.collectorCursorFile;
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
            { storage, vector: collectorVector, account: tenantTriple, request_id: `req_daemon_${Date.now()}`, now: Date.now(), l0: l0Vault, l0Backup: l0BackupStore, ...deps.gateRuntime() },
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
    env,
    platform,
    readText: (p) => {
      try { return readFileSync(p, 'utf8'); } catch { return null; }
    },
    listDirs: (p) => {
      try {
        return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
      } catch { return []; }
    },
  });
  /**
   * 网页版 Agent 对话导出目录：浏览器插件定时把对话写成 Markdown 到这里，采集器递归扫描入库。
   * 默认 = `D:/Work Folder/Obsidian Vault/08_Material_素材/AI对话归档`（用户 2026-12-26 指定）。
   * 只有用户在「采集路径」显式改过（写进 chat-exports.json 的 dir）才用用户值；
   * 默认目录不存在时**不自动创建**：接收端拒绝写入并提示用户到接入页重新指定导出路径。
   */
  const pluginChatExportsDir = detectedChatExportsDirs[0] ?? null;
  let chatExportsDir = deps.defaultChatExportsDir ?? CHAT_EXPORTS_DEFAULT_DIR;
  const chatExportsCfgFile = classifiedPath(USER_DATA, 'chat-exports.json');
  let downloadSubdir = 'chat-exports';
  try {
    const cfg = JSON.parse(readFileSync(chatExportsCfgFile, 'utf8')) as { dir?: string; downloadSubdir?: string };
    if (cfg.dir) chatExportsDir = cfg.dir;
    // 插件兜底下载子目录只能是相对路径的一段或几段，禁绝对路径与 ..，防路径穿越
    if (typeof cfg.downloadSubdir === 'string' && DOWNLOAD_SUBDIR_RE.test(cfg.downloadSubdir.trim())) {
      downloadSubdir = cfg.downloadSubdir.trim();
    }
  } catch {
    // 无配置 / 损坏 → 用缺省目录（不阻塞启动）
  }
  const getDownloadSubdir = (): string => downloadSubdir;
  const setDownloadSubdir = (value: string): string => {
    const trimmed = validateDownloadSubdir(value);
    let dir = chatExportsDir;
    try {
      const cfg = JSON.parse(readFileSync(chatExportsCfgFile, 'utf8')) as { dir?: string };
      if (cfg.dir) dir = cfg.dir;
    } catch { /* 配置文件缺失时沿用当前目录 */ }
    writeFileSync(chatExportsCfgFile, `${JSON.stringify({ dir, downloadSubdir: trimmed }, null, 2)}\n`, {
      encoding: 'utf8', mode: 0o600,
    });
    downloadSubdir = trimmed;
    return trimmed;
  };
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
      const raw = JSON.parse(await readFile(sessionBackfillCursorFile, 'utf8')) as { cursor?: CollectorCursor };
      sessionBackfillCursor = raw.cursor ?? {};
    } catch {
      sessionBackfillCursor = {}; // 首次 / 损坏：从零开始；session_turns 的 INSERT OR IGNORE 保证幂等
    }
  };
  const saveSessionBackfillCursor = async (): Promise<void> => {
    await mkdir(USER_DATA, { recursive: true });
    await writeFile(sessionBackfillCursorFile, JSON.stringify({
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
        const scan = await scanFn({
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
        await sleep(50);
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
      await deps.appendSessionAudit('session_backfill', 'P1', {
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

  const refineQueueDir = deps.getRefineQueueDir();
  const reconciler = createReconciler({
    intervalMs: COLLECTOR_INTERVAL_MS, // §5.1 预设 5min
    scan: deps.scanSessionLogs,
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
              { storage, vector: collectorVector, account: tenantTriple, request_id: `req_col_${Date.now()}`, now: Date.now(), l0: l0Vault, l0Backup: l0BackupStore, ...deps.gateRuntime() },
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
                void deps.sessionSummaryProxyOptions().then((proxy) => summarizeStaleSessions(storeForSummary, {
                  provider: deps.getLlmGateway(),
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
        // 开启「自动导出到知识库」后，本轮新入库的对话由导出服务脱敏落 Markdown；
        // 导出失败绝不阻断采集游标推进（Vault 可写性是外部条件，不连坐账本）。
        if (deps.onSessionsCollected && sessionIds.size > 0) {
          try {
            await deps.onSessionsCollected([...sessionIds.values()]);
          } catch (e) {
            void mlog('vault-export:auto-fail', { error: String((e as Error)?.message ?? e) });
          }
        }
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

  return {
    reconciler,
    collectorCursorFile,
    buildSources,
    defaultSessionVisibility,
    onboardCardNames,
    getDetectedAgentNames: () => detectedAgentNames,
    addDetectedAgentNames: (names: string[]) => {
      if (names.length > 0) detectedAgentNames = [...new Set([...detectedAgentNames, ...names])];
    },
    runSessionBackfill,
    getSessionBackfillState: () => sessionBackfillState,
    isSessionBackfillInFlight: () => sessionBackfillInFlight,
    startFirstScan,
    drainDaemonPending,
    getLastApply: () => lastApply,
    setCollectorCursor: (c: CollectorCursor) => { collectorCursor = c; },
    setCollectorSeen: (s: Set<string>) => { collectorSeen = s; },
    getChatExportsDir: () => chatExportsDir,
    setChatExportsDir: (dir: string) => { chatExportsDir = dir; },
    getDownloadSubdir,
    setDownloadSubdir,
    pluginChatExportsDir,
    chatExportsCfgFile,
    runOnce: () => reconciler.runOnce(),
  };
}