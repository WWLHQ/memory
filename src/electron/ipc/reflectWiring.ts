// ── 反思（Reflect）装配（批次165 QUAL-07 第六批从 main.ts 抽出）────────────────────
// 本模块负责：写回审批 HMAC 密钥加载、反思完成通知 outbox 投递器、reflect:* 页面 IPC 注册、
// 对话结束自动反思 sweep 与其 2 分钟定时器（unref）。
// 运行期变量（sessionStore / tenantTriple / llmGateway / hybrid）一律走 deps getter——
// 尤其 hybrid 在 bootstrap 中晚于本模块调用点才赋值，值快照会直接撞 TDZ。
import { IPC } from '../ipcChannels.ts';
import type { IpcMainInvokeEvent } from 'electron';
import { createReflectIpcHandlers } from '../reflectIpc.ts';
import { createReflectNotifier } from '../reflectNotify.ts';
import { loadOrCreateApprovalKey } from '../../core/memagent/lifecycleApproval.ts';
import { resolveReflectFlags } from '../../core/memagent/reflectionFlags.ts';
import { findParamsSnapshot } from '../../core/memagent/paramsSnapshot.ts';
import { createMemAgent } from '../../core/memagent/agent.ts';
import { FakeLlmProvider } from '../../core/memagent/llm.ts';
import { JsVectorBackend } from '../../core/memagent/vector.ts';
import { runReflectTool } from '../../core/memagent/mcpReflectTool.ts';
import { recordCoverageSnapshot } from '../../core/memagent/autoFeedback.ts';
import { classifiedPath } from '../../shared/dataLayout.ts';
import type { SqliteStorage } from '../../core/memagent/sqliteStorage.ts';
import type { SessionStore } from '../../core/memagent/sessionStore.ts';
import type { L0Vault } from '../../core/memagent/l0vault.ts';
import type { FileL0BlobStore } from '../../core/memagent/l0Store.ts';
import type { TenantTriple } from '../../shared/tenantDefaults.ts';
import type { TenantContext } from '../../types/home.ts';
import type { LlmGatewayProvider } from '../llmGateway.ts';
import type { HybridRecallOptions } from '../../core/memagent/types.ts';
import type { ReflectNotifier } from '../reflectNotify.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

export interface ReflectWiringDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireSession: (sessionId: unknown, channel: string) => Gate;
  storage: SqliteStorage;
  getSessionStore: () => SessionStore | null;
  getTenantTriple: () => TenantTriple;
  getLlmGateway: () => LlmGatewayProvider | null;
  getHybrid: () => HybridRecallOptions | undefined;
  l0Vault: L0Vault;
  l0BackupStore: FileL0BlobStore;
  userData: string;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
}

export async function registerReflectWiring(deps: ReflectWiringDeps): Promise<{
  runAutoReflectSweep: () => Promise<Record<string, unknown>>;
  reflectNotifier: ReflectNotifier;
  /** R-05：停掉自动反思定时器（应用 shutdown / 测试 teardown 显式调用） */
  dispose: () => void;
}> {
  const { handleIpc, requireSession, storage, l0Vault, l0BackupStore, mlog } = deps;
  const USER_DATA = deps.userData;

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
        llm: new FakeLlmProvider(), vector: new JsVectorBackend(), hybrid: deps.getHybrid(),
      });
      const out = await runReflectTool(ma, storage, args, {
        provider: () => deps.getLlmGateway(),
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
    const sessionStore = deps.getSessionStore();
    if (!sessionStore) return { skipped: 'session_store_unavailable' };
    const page = sessionStore.listSessions({ since: now - 7 * 24 * 3600 * 1000, limit: 20 });
    const reflected = new Set((await storage.queryAudit({ action: 'reflect' }))
      .filter((a) => a.ts > now - 24 * 3600 * 1000)
      .map((a) => String((a.detail as { session_id?: unknown }).session_id ?? '')));
    // 2026-12-29：会话必须带 project_id 才进自动反思——多项目账本下 runReflectTool 的
    // resolveProjectId 要求显式 project_id，否则每 2 分钟抛 McpToolError 且连 reflect 审计都不写。
    const due = page.items.find((s) => !!s.owner_user_id && s.turn_count >= 8
      && typeof s.project_id === 'string' && s.project_id.trim() !== ''
      && (s.status !== 'active' || now - s.last_activity_at >= 5 * 60_000)
      && !reflected.has(s.session_id));
    if (!due) return { ran: 0, reason: 'no_due_session' };
    const owner = due.owner_user_id!;
    const account = {
      user_id: owner, team_id: deps.getTenantTriple().team_id, enterprise_id: deps.getTenantTriple().enterprise_id,
      is_admin: false, scope_project_ids: ['P-shared', `P-${owner}`],
    };
    const ma = createMemAgent({
      form: 'desktop', account, storage, l0: l0Vault, l0Backup: l0BackupStore,
      llm: new FakeLlmProvider(), vector: new JsVectorBackend(), hybrid: deps.getHybrid(),
    });
    const out = await runReflectTool(ma, storage, {
      query: '总结本次会话的决策、待办、错误与可复用结论',
      project_id: due.project_id,
      budget: 'medium', max_tokens: 1200, include_based_on: true,
      write_policy: 'persist_observation', session_id: due.session_id, include_derived: true,
    }, {
      provider: () => deps.getLlmGateway(), client: 'auto_reflect', session_id: due.session_id,
      ...(reflectApprovalKeyValue ? { approvalKey: () => reflectApprovalKeyValue } : {}),
      approvalSubject: `user:${owner}`, notify: reflectNotifier.enqueue,
    }, account);
    return { ran: 1, session_id: due.session_id, ok: (out.payload as { ok?: boolean }).ok ?? null };
  };
  // 会话结束钩子（2026-12-10）：每 2 分钟扫一次「空闲 ≥5 分钟或已非 active」的会话，
  // 满足轮次阈值就自动反思；24h 去重防重复，unref 不影响退出。
  // R-05：句柄随返回值暴露，调用方/测试可显式 dispose，不再只能等进程退出回收。
  const autoReflectTimer = setInterval(() => {
    void runAutoReflectSweep().catch((e) => mlog('reflect:auto-sweep-fail', String(e)));
  }, 120_000);
  autoReflectTimer.unref?.();
  return {
    runAutoReflectSweep,
    reflectNotifier,
    dispose: () => { clearInterval(autoReflectTimer); },
  };
}
