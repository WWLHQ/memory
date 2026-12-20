// ── 批次35：记忆库清空重采 IPC（批次164 QUAL-07 第五批从 main.ts 抽出）──────────────
// 收紧质量门只能挡住**以后**的写入，救不回已经落库的助手自述/过程旁白——那批噪声是旧采集口径
// （助手消息照采）灌进来的，唯一诚实的做法是整库清空 + 采集游标归零 + 立即按新规则追采。
// 顺序固定：备份 → 清空 → 清游标 → 追采。备份失败一律拒绝清空（不可逆操作不留裸奔窗口）。
//
// main.ts 的采集运行态（collectorCursor / collectorSeen / lastApply / reconciler）仍在 bootstrap 闭包里，
// 通过 getter / setter 注入；recollectInFlight 只服务本域，随模块搬到这里，main.ts 用返回句柄读取。
import { existsSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { IPC } from '../ipcChannels.ts';
import { actionLog } from '../actionLog.ts';
import { purgeLedger, scanLedgerForReset } from '../../core/memagent/ledgerReset.ts';
import type { CollectorCursor, Reconciler } from '../../core/memagent/sessionCollector.ts';
import type { SqliteStorage } from '../../core/memagent/sqliteStorage.ts';
import type { JsVectorBackend } from '../../core/memagent/vector.ts';
import type { TenantContext } from '../../types/home.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

/** 批次35：清空重采后的连续补采——单轮仍钳 COLLECTOR_MAX_PER_ROUND，最多 80 轮（≈4000 条），轮间让出 300ms */
export const RECOLLECT_MAX_ROUNDS = 80;
export const RECOLLECT_ROUND_GAP_MS = 300;

export interface LedgerResetIpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireSession: (sessionId: unknown, channel: string, level?: 'warn' | 'info') => Gate;
  requireAdmin: (sessionId: unknown, channel: string) => Gate;
  l0Fail: (e: unknown) => { ok: false; code: string; error: string };
  actionLog: typeof actionLog;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
  storage: SqliteStorage;
  vector: JsVectorBackend;
  userData: string;
  collectorCursorFile: string;
  backupBeforeKernelChange: (dirPrefix: string, logAction: string) => Promise<string>;
  reconcileRefineQueueDir: (why: string) => Promise<void> | void;
  drainDaemonPending: (why: string) => Promise<void> | void;
  buildSources: () => readonly unknown[];
  reconciler: Pick<Reconciler, 'runOnce'>;
  getLastApply: () => { written: number; filtered: number } | null;
  setCollectorCursor: (c: CollectorCursor) => void;
  setCollectorSeen: (s: Set<string>) => void;
  maxPerRound: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface LedgerResetIpcHandle {
  isRecollectInFlight: () => boolean;
  resetCollectorCursors: () => Promise<{ ok: boolean; error?: string }>;
  runRecollectCatchUp: () => Promise<void>;
}

export function registerLedgerResetIpc(deps: LedgerResetIpcDeps): LedgerResetIpcHandle {
  const {
    handleIpc, requireSession, requireAdmin, l0Fail, actionLog, mlog,
    storage, vector: collectorVector, userData, collectorCursorFile,
    backupBeforeKernelChange, reconcileRefineQueueDir, drainDaemonPending,
    buildSources, reconciler, getLastApply, setCollectorCursor, setCollectorSeen,
    maxPerRound,
  } = deps;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let recollectInFlight = false;

  const resetCollectorCursors = async (): Promise<{ ok: boolean; error?: string }> => {
    setCollectorCursor({});
    setCollectorSeen(new Set<string>());
    try {
      await mkdir(userData, { recursive: true });
      await writeFile(
        collectorCursorFile,
        JSON.stringify({ cursor: {}, seen: [], updatedAt: new Date(now()).toISOString() }),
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
        await sleep(RECOLLECT_ROUND_GAP_MS);
      }
      const lastApply = getLastApply();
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
        collector: { sourceCount: buildSources().length, recollecting: recollectInFlight, maxPerRound },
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
      const t = now();
      const report = await purgeLedger({
        storage, vector: collectorVector, admin_user_id: gate.ctx.user_id,
        request_id: `req_ledger_reset_${t}`, now: t, backup_confirmed: true,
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

  return {
    isRecollectInFlight: () => recollectInFlight,
    resetCollectorCursors,
    runRecollectCatchUp,
  };
}
