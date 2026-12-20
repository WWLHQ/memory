// 补炼队列 IPC（批次160 QUAL-07 第二批：从 main.ts §6f 抽出；main.ts 里的 registerRefineIpc() 调用点未改）
//
// 依赖全部经 deps 注入（不反向 import main.ts）：refineQueueDir / llmGateway 是 main.ts 运行期变量，
// 用 getter 每次读取当前值；queue 读写在 core/memagent/refineQueue.ts，本模块只做 IPC 装配与闸门。
import type { IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { IPC } from '../ipcChannels.ts';
import {
  REFINE_QUEUE_FILE, enqueueRows, loadRefineQueue, retryFailed, saveRefineQueue, setRefineCap, summarizeRefineQueue,
} from '../../core/memagent/refineQueue.ts';
import type { LlmGatewayProvider } from '../llmGateway.ts';
import type { Memory } from '../../core/memagent/types.ts';
import type { ActionLogOptions } from '../../shared/actionLog.ts';
import type { TenantContext } from '../../types/home.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

export interface RefineIpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireSession: (sessionId: unknown, channel: string, level?: 'warn' | 'info') => Gate;
  requireAdmin: (sessionId: unknown, channel: string) => Gate;
  l0Fail: (e: unknown) => { ok: false; code: string; error: string };
  actionLog: (scope: string, action: string, detail?: unknown, opts?: ActionLogOptions) => unknown;
  getRefineQueueDir: () => string;
  getLlmGateway: () => LlmGatewayProvider | null;
  listMemories: () => Promise<Memory[]>;
}

export function registerRefineIpc(deps: RefineIpcDeps): void {
  const { handleIpc, requireSession, requireAdmin, l0Fail, actionLog, listMemories, getRefineQueueDir, getLlmGateway } = deps;
  const refineQueuePath = (): string => join(getRefineQueueDir(), REFINE_QUEUE_FILE);
  const view = () => ({
    summary: summarizeRefineQueue(loadRefineQueue(getRefineQueueDir()), refineQueuePath()),
    engine: { loaded: Boolean(getLlmGateway()), usable: Boolean(getLlmGateway()?.usable()) },
  });
  handleIpc(IPC.refineState, async (_e, sessionId?: string) => {
    // 首页每 10s 轮询一次；未登录时按 info 记账（预期状态），避免「问题」面板堆满 no_session 警告。
    const gate = requireSession(sessionId, IPC.refineState, 'info');
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!getRefineQueueDir()) return { ok: false, error: '补炼队列还没就绪（主进程启动中或数据根不可写）' };
    try {
      return { ok: true, ...view() };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.refineSetEnabled, async (_e, enabled: unknown, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.refineSetEnabled);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (typeof enabled !== 'boolean') return { ok: false, error: '需要一个布尔值（开 / 关）' };
    try {
      const state = loadRefineQueue(getRefineQueueDir());
      saveRefineQueue(getRefineQueueDir(), { ...state, enabled, updated_at: Date.now() });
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
      const state = loadRefineQueue(getRefineQueueDir());
      const next = setRefineCap(state, { enabled: p.enabled, rows: typeof p.rows === 'number' ? p.rows : undefined });
      saveRefineQueue(getRefineQueueDir(), next);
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
      const { state, report } = enqueueRows(loadRefineQueue(getRefineQueueDir()), await listMemories());
      saveRefineQueue(getRefineQueueDir(), state);
      actionLog('kernel', 'refine:backfill-run', { ...report, user: gate.ctx.user_id });
      return { ok: true, report, ...view() };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.refineRetryFailed, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.refineRetryFailed);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const { state, retried } = retryFailed(loadRefineQueue(getRefineQueueDir()));
      saveRefineQueue(getRefineQueueDir(), state);
      actionLog('kernel', 'refine:retry-failed', { retried, user: gate.ctx.user_id });
      return { ok: true, retried, ...view() };
    } catch (e) { return l0Fail(e); }
  });
}

