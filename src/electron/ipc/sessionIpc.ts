// 会话域 IPC（批次165 QUAL-07 第六批从 main.ts 抽出）：
// sessionList/Get/Status/BackfillStart/BackfillStatus/Coverage/Handoff/Share/Summarize/Forget/
// Retention/ExportPack/ImportPack + collectorStatus/collectorTriggerNow。
// 门禁（requireSessionContext/requireDataUse/requireSession）、账号映射与审计走注入；
// 采集器状态（reconciler/回填/记账）由 deps.collector 提供，ledgerResetIpc 的追采标志走 getter。
import { existsSync } from 'node:fs';
import { IPC } from '../ipcChannels.ts';
import type { IpcMainInvokeEvent } from 'electron';
import { storageForAccount } from '../../core/memagent/mcpAccountStorage.ts';
import { summarizeSession } from '../../core/memagent/sessionSummary.ts';
import { buildHandoffPack } from '../../core/memagent/sessionHandoff.ts';
import { buildTakeoverCommand } from '../../core/memagent/takeoverCommand.ts';
import { exportSessionPack, importSessionPack } from '../../core/memagent/sessionTransfer.ts';
import { sessionInAccountScope, sessionTurnsReadable } from '../../core/memagent/mcpAuth.ts';
import { isSessionStatus, isSessionVisibility } from '../../core/memagent/sessionTypes.ts';
import { agentSessionInventory, buildAgentCoverage } from '../../core/memagent/sessionCollector.ts';
import { actionLog } from '../actionLog.ts';
import type { SqliteStorage } from '../../core/memagent/sqliteStorage.ts';
import type { SessionStore } from '../../core/memagent/sessionStore.ts';
import type { TenantContext } from '../../types/home.ts';
import type { CollectorService } from '../collectorService.ts';
import type { createSessionAudit } from '../sessionAudit.ts';
import type { LlmGatewayProvider } from '../llmGateway.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

export interface SessionIpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireSessionContext: (sessionId: unknown, channel: string) => TenantContext;
  requireAdminContext: (sessionId: unknown, channel: string) => TenantContext;
  requireDataUse: (sessionId: unknown, channel: string) => Gate;
  requireSession: (sessionId: unknown, channel: string) => Gate;
  actionLog: typeof actionLog;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
  storage: SqliteStorage;
  sessionStore: SessionStore | null;
  sessionAudit: ReturnType<typeof createSessionAudit>;
  collector: CollectorService;
  getLlmGateway: () => LlmGatewayProvider | null;
  sessionSummaryProxyOptions: () => Promise<{ priceCap: number | null; costCap: number | null; usedToday: number }>;
  runSessionRetention: (why: string) => Promise<unknown>;
  isRecollectInFlight: () => boolean;
}

export function registerSessionIpc(deps: SessionIpcDeps): void {
  const { handleIpc, requireSessionContext, requireDataUse, sessionStore, collector, storage } = deps;
  const { localSessionAccount, canEditSession, appendSessionAudit } = deps.sessionAudit;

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
    return { ok: true, ...sessionStore.health(account), collector: { running: !collector.reconciler.stopped, intervalMs: collector.reconciler.intervalMs } };
  });

  handleIpc(IPC.sessionBackfillStart, (_e, sessionId?: unknown) => {
    const gate = requireDataUse(sessionId, IPC.sessionBackfillStart);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    if (collector.isSessionBackfillInFlight()) return { ok: false, error: '会话历史回填正在运行，请稍后查看进度' };
    void collector.runSessionBackfill();
    return { ok: true, started: true, status: collector.getSessionBackfillState() };
  });

  handleIpc(IPC.sessionBackfillStatus, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.sessionBackfillStatus);
    return { ok: true, status: collector.getSessionBackfillState() };
  });

  handleIpc(IPC.sessionCoverage, (_e, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.sessionCoverage);
    if (!sessionStore) return { ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' };
    const account = localSessionAccount(ctx);
    const sources = collector.buildSources();
    const rows = sessionStore.coverage(account);
    // 接入页有几张卡就返回几条：名单来自 agent-onboard.json，不再只列“库里已有会话”的 6 个源。
    const onboard = collector.onboardCardNames();
    const inventoryNames = onboard.length > 0
      ? onboard
      : (collector.getDetectedAgentNames().length > 0 ? collector.getDetectedAgentNames() : rows.map((a) => a.agent));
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
        running: !collector.reconciler.stopped,
        intervalMs: collector.reconciler.intervalMs,
        ...((() => { const la = collector.getLastApply(); return la ? { last: { written: la.written, filtered: la.filtered, failed: la.failed, ts: la.ts } } : {}; })()),
      },
    };
  });

  // ── Trae CN 加密会话库采集 + 自动采集（批次164：抽到 ./ipc/traeIpc.ts，接线与口径不变）──────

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
    const proxy = await deps.sessionSummaryProxyOptions();
    const result = await summarizeSession(sessionStore, sid, {
      provider: deps.getLlmGateway(),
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
    const result = await deps.runSessionRetention('manual');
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
    const last = collector.reconciler.last;
    return {
      ok: true,
      running: !collector.reconciler.stopped,
      intervalMs: collector.reconciler.intervalMs,
      last: last ? { collected: last.collected, deduped: last.deduped, roleSkipped: last.roleSkipped, skipped: last.skipped, ts: last.ts } : null,
      // 批次41-D：失败退避状态（连续失败轮数 + 是否已因达上限停自动重试；UI 显示「上次失败原因 + 手动重跑」）
      consecutiveFails: collector.reconciler.consecutiveFails,
      autoRetryStopped: collector.reconciler.autoRetryStopped,
      // 批次35：清空重采进度（本轮入库/质量门拦下）+ 追采是否在跑
      apply: collector.getLastApply(),
      // 批次41-W：最近一轮是不是「L0 写密钥没解锁」——这是用户输管理密码就能解的障，
      // 页面据此直接给解锁入口，而不是只报 failed=N 让用户猜。只有布尔与计数，无正文。
      l0_locked_writes: (collector.getLastApply()?.failed_l0_locked ?? 0) > 0,
      recollecting: deps.isRecollectInFlight(),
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
      collector.addDetectedAgentNames(agentNames);
    }
    const r = await collector.reconciler.runOnce();
    // 批次41-D：手动重跑也按成败口径回显——reconciler 失败时给合成占位 skipped[0]='采集异常: …'，据此区分「跑成功」与「没推进」
    const advanced = !(r.skipped[0] ?? '').startsWith('采集异常');
    return {
      ok: true,
      advanced,
      consecutiveFails: collector.reconciler.consecutiveFails,
      autoRetryStopped: collector.reconciler.autoRetryStopped,
      collected: r.collected,
      deduped: r.deduped,
      roleSkipped: r.roleSkipped,
      skipped: r.skipped,
      ts: r.ts,
    };
  });
}
