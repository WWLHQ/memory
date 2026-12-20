// 批次160 QUAL-07 第二批：从 main.ts 抽到 src/electron/ipc/*.ts 的 IPC 域模块契约。
// 断言核心：通道名与抽出前一致（IPC 常量）；会话/管理员闸门与字段级权限判定仍在 handler 内；
// 副作用全部委托注入的 deps（测试可驱动真实行为，不靠扫 main.ts 源码）。
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { IPC } from '../ipcChannels.ts';
import { registerRefineIpc, type RefineIpcDeps } from '../ipc/refineIpc.ts';
import { registerRecallHardIpc, type RecallHardIpcDeps } from '../ipc/recallHardIpc.ts';
import { REFINE_QUEUE_FILE, loadRefineQueue } from '../../core/memagent/refineQueue.ts';
import type { TenantContext } from '../../types/home.ts';
import type { RecallHardController } from '../recallHard.ts';
import type { WebchatAutoCollector } from '../webchatAutoCollect.ts';

type Handler = (e: unknown, ...args: unknown[]) => unknown;
const ctxOf = (role: 'admin' | 'member'): TenantContext => ({
  enterprise_id: 'e', team_id: 't', user_id: `u-${role}`, perspective: 'enterprise',
  session_id: 'sid', role,
} as unknown as TenantContext);
const okGate = (role: 'admin' | 'member') => ({ ok: true as const, ctx: ctxOf(role) });

function capture(): { handlers: Map<string, Handler>; handleIpc: RefineIpcDeps['handleIpc'] } {
  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as RefineIpcDeps['handleIpc'];
  return { handlers, handleIpc };
}

describe('批次160：ipc/refineIpc（补炼队列 IPC 抽出）', () => {
  function setup(dir: string, gate: { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string }, adminGate: { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string }) {
    const { handlers, handleIpc } = capture();
    const requireSession = vi.fn(() => gate);
    const requireAdmin = vi.fn(() => adminGate);
    const actionLog = vi.fn();
    const deps: RefineIpcDeps = {
      handleIpc, requireSession: requireSession as unknown as RefineIpcDeps['requireSession'],
      requireAdmin: requireAdmin as unknown as RefineIpcDeps['requireAdmin'],
      l0Fail: (e) => ({ ok: false, code: 'E_AUTH_L0', error: String((e as Error)?.message ?? e) }),
      actionLog: actionLog as unknown as RefineIpcDeps['actionLog'],
      getRefineQueueDir: () => dir,
      getLlmGateway: () => null,
      listMemories: async () => [],
    };
    registerRefineIpc(deps);
    return { handlers, requireSession, requireAdmin, actionLog };
  }

  it('refineState：会话未登录按 info 记账拒之门外；队列目录未就绪单独报错；就绪返回汇总', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mam-refine-ipc-'));
    try {
      const bad = setup(dir, { ok: false, error: '需要登录后操作（会话已过期或未登录）' }, okGate('admin'));
      const denied = await bad.handlers.get(IPC.refineState)!(null, 'no-session');
      expect(denied).toEqual({ ok: false, error: '需要登录后操作（会话已过期或未登录）' });
      expect(bad.requireSession).toHaveBeenCalledWith('no-session', IPC.refineState, 'info');

      const notReady = setup('', okGate('member'), okGate('admin'));
      expect(await notReady.handlers.get(IPC.refineState)!(null, 'sid')).toEqual({
        ok: false, error: '补炼队列还没就绪（主进程启动中或数据根不可写）',
      });

      const ready = setup(dir, okGate('member'), okGate('admin'));
      const res = await ready.handlers.get(IPC.refineState)!(null, 'sid') as { ok: boolean; engine: { loaded: boolean; usable: boolean } };
      expect(res.ok).toBe(true);
      expect(res.engine).toEqual({ loaded: false, usable: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refineSetEnabled：仅管理员可改；改后落盘（loadRefineQueue 读回 enabled=true）且写审计', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mam-refine-ipc2-'));
    try {
      const denied = setup(dir, okGate('member'), { ok: false, code: 'E_AUTH_FORBIDDEN', error: '需要管理员权限' });
      const r1 = await denied.handlers.get(IPC.refineSetEnabled)!(null, true, 'sid');
      expect(r1).toEqual({ ok: false, error: '需要管理员权限' });
      expect(existsSync(join(dir, REFINE_QUEUE_FILE))).toBe(false); // 拒绝不发生产物修改

      const admin = setup(dir, okGate('admin'), okGate('admin'));
      const r2 = await admin.handlers.get(IPC.refineSetEnabled)!(null, true, 'sid') as { ok: boolean };
      expect(r2.ok).toBe(true);
      expect(loadRefineQueue(dir).enabled).toBe(true);
      expect(admin.actionLog).toHaveBeenCalledWith('kernel', 'refine:set-enabled', expect.objectContaining({ enabled: true }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('批次160：ipc/recallHardIpc（硬前置召回 / 壳层 / 网页自动采集 IPC 抽出）', () => {
  function setup(opts: { gate: { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string }; rh?: unknown; auto?: unknown }) {
    const { handlers, handleIpc } = capture();
    const requireSession = vi.fn(() => opts.gate);
    const actionLog = vi.fn();
    const updateShellSettings = vi.fn();
    const deps: RecallHardIpcDeps = {
      handleIpc: handleIpc as unknown as RecallHardIpcDeps['handleIpc'],
      requireSession: requireSession as unknown as RecallHardIpcDeps['requireSession'],
      l0Fail: (e) => ({ ok: false, code: 'E_AUTH_L0', error: String((e as Error)?.message ?? e) }),
      actionLog: actionLog as unknown as RecallHardIpcDeps['actionLog'],
      appShellStateView: () => ({
        ok: true, keepInTray: true, autoStart: false, platform: 'win32', applied: false, trayActive: true, autostartNote: '',
      }),
      updateShellSettings,
      getRecallHard: () => (opts.rh ?? null) as RecallHardController | null,
      getWebchatAuto: () => (opts.auto ?? null) as WebchatAutoCollector | null,
    };
    registerRecallHardIpc(deps);
    return { handlers, requireSession, actionLog, updateShellSettings };
  }

  it('recallHardState：未就绪明确报未就绪；就绪返回控制器状态', async () => {
    const notReady = setup({ gate: okGate('member') });
    expect(await notReady.handlers.get(IPC.recallHardState)!(null, 'sid')).toEqual({
      ok: false, error: '硬前置召回还没就绪（主进程启动中或数据根不可写）',
    });
    const state = { a: { installed: true }, b: { running: false }, c: { effective: false } };
    const ready = setup({ gate: okGate('member'), rh: { state: () => state } });
    expect(await ready.handlers.get(IPC.recallHardState)!(null, 'sid')).toEqual(state);
  });

  it('recallHardSet：成员改 B（网关/上游）被拒且不调 apply；改 C 放行并调 apply + 写审计', async () => {
    const apply = vi.fn(async () => ({ a: {}, b: {}, c: {} }));
    const rh = { state: () => ({}), apply };
    const member = setup({ gate: okGate('member'), rh });
    const denied = await member.handlers.get(IPC.recallHardSet)!(null, { b_gateway: true }, 'sid');
    expect(denied).toEqual({ ok: false, code: 'E_AUTH_FORBIDDEN', error: 'A / C 成员可改；B（LLM 网关与上游地址）仍需管理员' });
    expect(apply).not.toHaveBeenCalled();

    const allowed = await member.handlers.get(IPC.recallHardSet)!(null, { c_strict_gate: true }, 'sid') as { ok?: boolean };
    expect(apply).toHaveBeenCalledWith({ c_strict_gate: true });
    expect(allowed).toEqual({ a: {}, b: {}, c: {} });
    expect(member.actionLog).toHaveBeenCalledWith('kernel', 'recall-hard:set', expect.objectContaining({ fields: ['c_strict_gate'] }));
  });

  it('appShellState / appShellSet：需登录；合法补丁才调 updateShellSettings，非法补丁不落地', async () => {
    const member = setup({ gate: okGate('member') });
    const view = await member.handlers.get(IPC.appShellState)!(null, 'sid') as { ok: boolean; trayActive: boolean };
    expect(view.ok).toBe(true);
    expect(view.trayActive).toBe(true);

    await member.handlers.get(IPC.appShellSet)!(null, { keepInTray: true }, 'sid');
    expect(member.updateShellSettings).toHaveBeenCalledWith({ keepInTray: true });

    const bad = await member.handlers.get(IPC.appShellSet)!(null, { keepInTray: 'yes' }, 'sid');
    expect(bad).toEqual({ ok: false, error: 'keepInTray 必须是布尔值' });
    expect(member.updateShellSettings).toHaveBeenCalledTimes(1);

    const denied = setup({ gate: { ok: false, error: '需要登录后操作（会话已过期或未登录）' } });
    expect(await denied.handlers.get(IPC.appShellState)!(null, undefined)).toEqual({
      ok: false, error: '需要登录后操作（会话已过期或未登录）',
    });
  });

  it('webchatAutoState：未就绪统一回执；就绪返回采集器状态', async () => {
    const notReady = setup({ gate: okGate('member') });
    expect(await notReady.handlers.get(IPC.webchatAutoState)!(null, 'sid')).toEqual({
      ok: false, error: '自动采集还没就绪（主进程启动中或初始化失败）',
    });
    const ready = setup({ gate: okGate('member'), auto: { state: () => ({ busy: false }) } });
    expect(await ready.handlers.get(IPC.webchatAutoState)!(null, 'sid')).toEqual({ busy: false });
  });
});
