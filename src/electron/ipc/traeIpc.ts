// ── Trae CN 加密会话库采集（2026-12-10；批次164 QUAL-07 第五批从 main.ts 抽出）────────
// 密钥只在 Trae 运行时可读，解密 800MB+ 库耗时数十秒：
//   · 手动：接入页按钮显式触发（带登录+数据用途门禁）；
//   · 自动：按「库文件签名（大小+mtime）」变化低频轮询，库没变绝不重复扫，
//     失败后 1 小时内不再重试，避免空转占 CPU。
// 主进程持有密钥与明文库（临时目录，用完即删）；IPC 只回统计，不回密钥/路径/正文。
//
// 抽出口径：runTraeImport / 手动 IPC / 自动轮询 / 状态文件 / 库签名 全在本模块；
// main.ts 只在原位置调用 registerTraeIpc(...)（注册通道 + 排自动定时器，行为与之前一致）。
// 运行期变量 sessionStore / storage / tenantTriple 走 getter——它们在 bootstrap 中途才赋值。
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { IPC } from '../ipcChannels.ts';
import { actionLog } from '../actionLog.ts';
import { classifiedPath } from '../../shared/dataLayout.ts';
import { importTraeSessions } from '../../core/memagent/traeImport.ts';
import { planTraeAutoRun, type TraeAutoState } from '../../core/memagent/traeAutoPlan.ts';
import type { AuditAction } from '../../core/memagent/types.ts';
import type { SessionStore } from '../../core/memagent/sessionStore.ts';
import type { SqliteStorage } from '../../core/memagent/sqliteStorage.ts';
import type { TenantTriple } from '../../shared/tenantDefaults.ts';
import type { TenantContext } from '../../types/home.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

export interface TraeImportOutcome {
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

export interface TraeIpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireDataUse: (sessionId: unknown, channel: string) => Gate;
  requireSessionContext: (sessionId: unknown, channel: string) => TenantContext;
  actionLog: typeof actionLog;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
  getSessionStore: () => SessionStore | null;
  getStorage: () => SqliteStorage;
  getTenantTriple: () => TenantTriple;
  defaultSessionVisibility: () => 'private' | 'project';
  userData: string;
  /** 缺省按 APPDATA 推导；测试可注入 */
  dbPath?: string;
  /** 缺省按 packaged 推导（<resources>/trae-tools vs tools/）；测试可注入 */
  scanScript?: string;
  isPackaged: boolean;
  resourcesPath?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: () => number;
  /** 测试注入：替换真实 Python 解密扫描器 */
  importSessions?: typeof importTraeSessions;
  /** 缺省 true：与原 bootstrap 一样立即排自动定时器；单测传 false 避免挂定时器 */
  autoStart?: boolean;
  /** 采集成功且会话落库后回调（用于自动导出 Agent 对话到知识库；失败不阻断采集） */
  onSessionsImported?: (sessionIds: string[]) => void | Promise<void>;
}

export interface TraeIpcHandle {
  runTraeImport: (origin: 'manual' | 'auto') => Promise<TraeImportOutcome>;
  runTraeAutoTick: () => Promise<void>;
  traeDbSignature: () => string;
  isInFlight: () => boolean;
}

export function registerTraeIpc(deps: TraeIpcDeps): TraeIpcHandle {
  const {
    handleIpc, requireDataUse, requireSessionContext, actionLog, mlog,
    getSessionStore, getStorage, getTenantTriple, defaultSessionVisibility, userData,
  } = deps;
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const now = deps.now ?? (() => Date.now());
  const importSessions = deps.importSessions ?? importTraeSessions;
  const TRAE_DB_PATH = deps.dbPath ?? join(
    env.APPDATA
      ?? (platform === 'win32' ? join(env.USERPROFILE ?? '', 'AppData', 'Roaming') : ''),
    'Trae CN', 'ModularData', 'ai-agent', 'database.db',
  );
  // 开发态用仓库 tools/；打包态脚本随 extraResources 落在 <resources>/trae-tools/。
  const TRAE_SCAN_SCRIPT = deps.scanScript ?? (deps.isPackaged
    ? join(deps.resourcesPath ?? process.resourcesPath, 'trae-tools', 'trae-key-scan.py')
    : join(deps.cwd ?? process.cwd(), 'tools', 'trae-key-scan.py'));
  // 运维可调：TRAE_AUTO_FIRST_DELAY_MS / TRAE_AUTO_INTERVAL_MS 便于现场验证与降频，缺省 90s / 30min。
  const envMs = (name: string, fallback: number): number => {
    const v = Number(env[name]);
    return Number.isFinite(v) && v >= 1000 ? v : fallback;
  };
  const TRAE_AUTO_INTERVAL_MS = envMs('TRAE_AUTO_INTERVAL_MS', 30 * 60_000);
  const TRAE_AUTO_FIRST_DELAY_MS = envMs('TRAE_AUTO_FIRST_DELAY_MS', 90_000);
  const TRAE_AUTO_RETRY_MS = 60 * 60_000;
  const TRAE_STATE_FILE = () => classifiedPath(userData, 'trae-import-state.json');

  const readTraeAutoState = (): TraeAutoState => {
    try { return JSON.parse(readFileSync(TRAE_STATE_FILE(), 'utf8')) as TraeAutoState; } catch { return {}; }
  };
  const writeTraeAutoState = (s: TraeAutoState): void => {
    try { writeFileSync(TRAE_STATE_FILE(), JSON.stringify(s, null, 2), 'utf8'); } catch { /* 状态文件写失败不影响采集 */ }
  };
  /** 库签名：主库 + WAL 的大小与 mtime；读不到返回空串（Trae 未安装/未运行）。 */
  const traeDbSignature = (): string => {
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
  };

  /** 采集 + 落库（手动/自动共用，不含权限门禁）：只写会话轮次，不产 memories。 */
  const runTraeImport = async (origin: 'manual' | 'auto'): Promise<TraeImportOutcome> => {
    const sessionStore = getSessionStore();
    if (!sessionStore) return { ok: false, sessions: 0, turns: 0, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const storage = getStorage();
    const tenantTriple = getTenantTriple();
    const started = now();
    try {
      const result = await importSessions({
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
        void mlog('trae:import-failed', { origin, error: result.error, ms: now() - started });
        actionLog('trae', 'import-failed', { origin, error: result.error, ms: now() - started }, { level: 'warn' });
        return { ok: false, sessions: 0, turns: 0, error: result.error, ...(result.keyMode ? { keyMode: result.keyMode } : {}) };
      }

      // 会话层落库：与常规采集同口径（ensureSessions 建实体 + appendTurns 幂等 + 审计）。
      // 只写会话轮次，不产 memories——正文的记忆层由常规采集器按 L0 口径另走，这里不伪造记忆。
      const prepared = result.prepared;
      const ids = sessionStore.ensureSessions(prepared);
      const sr = sessionStore.appendTurns(prepared);
      sessionStore.linkTurnMemories(sr.session_ids);
      // 采集一次就自动导出一次（Agent 归档）：导出失败只记日志，绝不把成功采集判成失败
      const collectedIds = [...new Set([...(sr.session_ids ?? []), ...ids.values()])];
      if (deps.onSessionsImported && collectedIds.length > 0) {
        try {
          await deps.onSessionsImported(collectedIds);
        } catch (e) {
          void mlog('vault-export:auto-fail', { origin, error: String((e as Error)?.message ?? e) });
        }
      }
      try {
        await storage.appendAudit({
          request_id: `req_trae_${now()}`,
          action: 'session_ingest' as AuditAction,
          ts: now(),
          project_id: 'P1',
          // 采集是本机共享动作：补机器租户、不写登录用户，避免成员首页按 user_id 过滤后整批漏掉。
          enterprise_id: tenantTriple.enterprise_id,
          team_id: tenantTriple.team_id,
          detail: {
            source: 'trae-import', origin,
            sessions_created: sr.sessionsCreated, sessions_updated: sr.sessionsUpdated,
            turns_inserted: sr.turnsInserted, turns_skipped: sr.turnsSkipped,
            key_mode: result.keyMode ?? 'unknown', ms: now() - started,
          },
        });
      } catch (e) {
        void mlog('trae:audit-failed', { error: String((e as Error)?.message ?? e) });
      }
      void mlog('trae:import-done', {
        origin, sessions: result.sessions, turns: result.turns, inserted: sr.turnsInserted,
        created: ids.size, ms: now() - started,
      });
      actionLog('trae', 'import-done', {
        origin, sessions: result.sessions, turns: result.turns,
        inserted: sr.turnsInserted, created: ids.size, ms: now() - started,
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
  };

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
      if (r.ok) writeTraeAutoState({ ...readTraeAutoState(), last_sig: traeDbSignature(), last_ok_at: now() });
      return r;
    } finally {
      traeImportInFlight = false;
    }
  });

  // ── Trae 自动采集（库变化才扫）──────────────────────────────────────────
  const runTraeAutoTick = async (): Promise<void> => {
    if (!getSessionStore()) return;
    const sig = traeDbSignature();
    const st = readTraeAutoState();
    const decision = planTraeAutoRun({ sig, state: st, now: now(), inFlight: traeImportInFlight });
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
      const next: TraeAutoState = { ...st, last_attempt_at: now(), ...(r.ok ? { last_sig: sig, last_ok_at: now() } : { next_retry_at: now() + TRAE_AUTO_RETRY_MS }) };
      writeTraeAutoState(next);
    } finally {
      traeImportInFlight = false;
    }
  };

  if (deps.autoStart !== false) {
    setTimeout(() => {
      void runTraeAutoTick();
      const timer = setInterval(() => void runTraeAutoTick(), TRAE_AUTO_INTERVAL_MS);
      timer.unref?.();
    }, TRAE_AUTO_FIRST_DELAY_MS).unref?.();
  }

  return {
    runTraeImport,
    runTraeAutoTick,
    traeDbSignature,
    isInFlight: () => traeImportInFlight,
  };
}
