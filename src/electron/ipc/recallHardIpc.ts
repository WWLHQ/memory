// 硬前置召回 / 阶段 A 壳层开关 / 阶段 B 网页自动采集 IPC（批次160 QUAL-07 第二批：从 main.ts 抽出）
//
// 权限边界（2026-11-16 下放口径不变）：recallHardState / appShellState / webchatAutoState 只需登录会话；
// 写操作在 handler 内按字段细分（B 层网关/上游仍需管理员）——members 可改 A/C，B 不下放。
import type { IpcMainInvokeEvent } from 'electron';
import { IPC } from '../ipcChannels.ts';
import { parseRecallHardPatch, memberForbiddenFields } from '../../shared/recallHardConfig.ts';
import { parseShellPatch, type ShellSettings } from '../appShell.ts';
import { parseAutoPatch } from '../webchatAutoConfig.ts';
import type { RecallHardController } from '../recallHard.ts';
import type { WebchatAutoCollector } from '../webchatAutoCollect.ts';
import type { ActionLogOptions } from '../../shared/actionLog.ts';
import type { TenantContext } from '../../types/home.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

export interface RecallHardIpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireSession: (sessionId: unknown, channel: string, level?: 'warn' | 'info') => Gate;
  l0Fail: (e: unknown) => { ok: false; code: string; error: string };
  actionLog: (scope: string, action: string, detail?: unknown, opts?: ActionLogOptions) => unknown;
  appShellStateView: () => {
    ok: true; keepInTray: boolean; autoStart: boolean; platform: string;
    applied: boolean | null; trayActive: boolean; autostartNote: string;
  };
  updateShellSettings: (patch: Partial<ShellSettings>) => void;
  getRecallHard: () => RecallHardController | null;
  getWebchatAuto: () => WebchatAutoCollector | null;
}

export function registerRecallHardIpc(deps: RecallHardIpcDeps): void {
  const { handleIpc, requireSession, l0Fail, actionLog, appShellStateView, updateShellSettings, getRecallHard, getWebchatAuto } = deps;
  handleIpc(IPC.recallHardState, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.recallHardState);
    if (!gate.ok) return { ok: false, error: gate.error };
    const rh = getRecallHard();
    if (!rh) return { ok: false, error: '硬前置召回还没就绪（主进程启动中或数据根不可写）' };
    return rh.state();
  });
  handleIpc(IPC.recallHardSet, async (_e, patch: unknown, sessionId?: string) => {
    // 2026-11-16 权限下放：A 宿主钩子 / C 内核门禁 对登录成员开放，B（网关+上游）仍需管理员。
    // 所以先过登录闸门，再按**字段**细分——不要退回 requireAdmin，那会把 A/C 一起锁死。
    const gate = requireSession(sessionId, IPC.recallHardSet);
    if (!gate.ok) return { ok: false, error: gate.error };
    const rh = getRecallHard();
    if (!rh) return { ok: false, error: '硬前置召回还没就绪（主进程启动中或数据根不可写）' };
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
      const next = await rh.apply(parsed.patch);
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
  // 不属于「只读观测」，所以和 getRecallHard() 一样先过登录闸门。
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
    const auto = getWebchatAuto();
    if (!auto) return autoNotReady;
    return auto.state();
  });
  handleIpc(IPC.webchatAutoSet, async (_e, patch: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoSet);
    if (!gate.ok) return { ok: false, error: gate.error };
    const auto = getWebchatAuto();
    if (!auto) return autoNotReady;
    // 已有自定义站 key 要传进去：否则「新增站点同时勾选它」会被当成不支持的站点拒掉
    const known = (auto.state().config.customSites ?? []).map((s) => s.key);
    const parsed = parseAutoPatch(patch, known);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const next = auto.apply(parsed.patch);
    actionLog('collector', 'webchat-auto:set', { user: gate.ctx.user_id, fields: Object.keys(parsed.patch) });
    return next;
  });
  handleIpc(IPC.webchatAutoRun, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    const auto = getWebchatAuto();
    if (!auto) return autoNotReady;
    try {
      const summary = await auto.runNow();
      return { ok: true, busy: summary.busy === true, summary, state: auto.state() };
    } catch (e) {
      return { ok: false, error: `采集失败：${String((e as Error)?.message ?? e)}` };
    }
  });
  handleIpc(IPC.webchatAutoSweep, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoSweep);
    if (!gate.ok) return { ok: false, error: gate.error };
    const auto = getWebchatAuto();
    if (!auto) return autoNotReady;
    try {
      const summary = await auto.sweepNow();
      return { ok: true, busy: summary.busy === true, summary, state: auto.state() };
    } catch (e) {
      return { ok: false, error: `补齐历史失败：${String((e as Error)?.message ?? e)}` };
    }
  });
  handleIpc(IPC.webchatAutoClearIssues, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.webchatAutoClearIssues);
    if (!gate.ok) return { ok: false, error: gate.error };
    const auto = getWebchatAuto();
    if (!auto) return autoNotReady;
    // 真修复：对异常站点真重采一轮（几十秒），只认新采到的结果；仍失败如实保留。
    const r = await auto.repairIssues();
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
    const auto = getWebchatAuto();
    if (!auto) return autoNotReady;
    if (typeof site !== 'string' || !site) return { ok: false, error: '站点必填' };
    const r = await auto.openLogin(site);
    actionLog('collector', 'webchat-auto:login-open', { site, ok: r.ok });
    return r;
  });
}

