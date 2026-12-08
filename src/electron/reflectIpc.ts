import { randomUUID } from 'node:crypto';
import { auditInAccountScope, type McpAccount } from '../core/memagent/mcpAuth.ts';import { projectFeedbackEvents, recordFeedbackEvent, type ReflectionFeedbackEvent } from '../core/memagent/reflectionFeedback.ts';
import { auditReflectParseFailure } from '../core/memagent/reflectionService.ts';
import {
  parsePersistDraftInput, parseSearchReflectionsInput, persistReflectionDraft, searchReflections,
} from '../core/memagent/reflectionDraft.ts';
import { DEFAULT_REFLECT_FLAGS, type ReflectFlags } from '../core/memagent/reflectionFlags.ts';
import type { ReflectRunRecord } from '../core/memagent/reflectionStore.ts';
import { issueReflectApproval, persistReflection, proposalFromRun } from '../core/memagent/reflectionWriteback.ts';
import { listDirectiveHistory, loadDirective, saveDirective } from '../core/memagent/reflectDirectives.ts';
import type { ReflectApprovalRecord } from '../core/memagent/reflectionApproval.ts';
import { REFLECT_SLO_DEFAULT_WINDOW_DAYS, computeReflectSlo } from '../core/memagent/reflectionSlo.ts';
import type { AuditRecord, ProjectRecord, StorageBackend } from '../core/memagent/types.ts';
import type { SessionTenant } from '../shared/memoryOwnership.ts';
import { IPC } from './ipcChannels.ts';

export interface ReflectIpcDeps {
  storage: StorageBackend;
  requireSession: (sessionId: unknown, channel: string) => { ok: true; ctx: SessionTenant } | { ok: false; error: string };
  runReflect: (args: Record<string, unknown>, account: McpAccount, sessionId?: string) => Promise<unknown>;
  /** S2-4：审批 HMAC 密钥（与 S2-3 验签同一把）；缺省 = 未装配，approve 如实拒绝不假签 */
  approvalKey?: () => string;
  /**
   * OPT-4：Reflect 开关快照（写回策略/总开关）。缺省按默认值（writeback=off）——
   * 即「没接开关的宿主也不能落稿」，绝不用「未配置 = 放行」充当默认。
   * 允许异步：主进程需要读记忆库才能定位参数快照。
   */
  flags?: () => ReflectFlags | Promise<ReflectFlags>;
  now?: () => number;
}

export interface ReflectHistory {
  reflect: AuditRecord[];
  feedback: ReflectionFeedbackEvent[];
  /**
   * S1-5：可回放的运行记录（reflect_runs）。
   * null = 后端没有这个端口（如实说「不支持」，不拿审计冒充运行记录）；[] = 后端支持但本机没有记录。
   */
  runs: ReflectRunRecord[] | null;
}

export function createReflectIpcHandlers(deps: ReflectIpcDeps) {
  function accountFor(ctx: SessionTenant): McpAccount {
    return {
      user_id: ctx.user_id,
      team_id: ctx.team_id,
      enterprise_id: ctx.enterprise_id,
      is_admin: ctx.role === 'admin',
      scope_project_ids: ctx.role === 'admin' ? ['*'] : ['P-shared', `P-${ctx.user_id}`],
    };
  }

  return {
    run: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectRun);
      if (!gate.ok) throw new Error(gate.error);
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        // S0-1：参数形态错误也要落审计，避免「页面报错但账本没痕」
        await auditReflectParseFailure({
          storage: deps.storage,
          client: 'reflect_ipc',
          identity: {
            user_id: gate.ctx.user_id,
            team_id: gate.ctx.team_id,
            enterprise_id: gate.ctx.enterprise_id,
            ...(typeof sessionId === 'string' ? { session_id: sessionId } : {}),
          },
        }, undefined, null, 'Reflect 参数必须为对象');
        throw new Error('Reflect 参数必须为对象');
      }
      const args = raw as Record<string, unknown>;
      // 只读限制由内核对 write_policy 统一拒绝并落审计；这里不再提前抛错，避免「页面拒绝了但账本没有」。
      return deps.runReflect(args, accountFor(gate.ctx), typeof sessionId === 'string' ? sessionId : undefined);
    },

    feedback: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectFeedback);
      if (!gate.ok) throw new Error(gate.error);
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('反馈参数必须为对象');
      const input = raw as Record<string, unknown>;
      if (typeof input.recall_id !== 'string' || typeof input.mem_id !== 'string'
        || typeof input.evidence_ref !== 'string'
        || !['confirm', 'reject', 'disputed', 'withdraw'].includes(String(input.verdict))) {
        throw new Error('反馈缺少 recall_id、evidence_ref、mem_id 或合法 verdict');
      }
      // S3-1：先判类型再判「撤销必须带原事件号」，让非法类型与缺字段给出各自明确的原因
      if (input.supersedes_event_id !== undefined && typeof input.supersedes_event_id !== 'string') throw new Error('supersedes_event_id 必须为字符串');
      if (input.verdict === 'withdraw' && input.supersedes_event_id === undefined) {
        throw new Error('撤销（withdraw）必须携带 supersedes_event_id');
      }
      if (input.evidence_ref !== undefined && typeof input.evidence_ref !== 'string') throw new Error('evidence_ref 必须为字符串');
      if (input.note !== undefined && typeof input.note !== 'string') throw new Error('note 必须为字符串');
      return recordFeedbackEvent(deps.storage, {
        recall_id: input.recall_id,
        reflection_id: input.recall_id,
        ...(input.evidence_ref === undefined ? {} : { evidence_ref: input.evidence_ref }),
        mem_id: input.mem_id,
        verdict: input.verdict as 'confirm' | 'reject' | 'disputed' | 'withdraw',
        signal: 'explicit',
        actor: gate.ctx.user_id,
        source: 'ui',
        ...(input.supersedes_event_id === undefined ? {} : { supersedes_event_id: input.supersedes_event_id }),
        ...(input.note === undefined ? {} : { note: input.note }),
      });
    },

    history: async (raw: unknown, sessionId?: unknown): Promise<ReflectHistory> => {
      const gate = deps.requireSession(sessionId, IPC.reflectHistory);
      if (!gate.ok) throw new Error(gate.error);
      const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const limit = input.limit === undefined ? 100 : input.limit;
      if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 500) throw new Error('limit 须为 1–500 的整数');
      const since = input.since === undefined ? 0 : input.since;
      if (!Number.isFinite(since) || (since as number) < 0) throw new Error('since 必须为非负时间戳');
      const account = accountFor(gate.ctx);
      const audits = await deps.storage.queryAudit({ action: 'reflect', since: since as number });
      // 2026-12-06：页面读侧改用「租户/用户边界」而不是「项目池作用域」。
      // 旧写法 projectInScope 让 member 看不到本地默认业务项目（P1 属 general 池、成员令牌 scope 为空
      // → fail-closed），于是本机唯一一条真实反思审计被过滤掉，页面恒显示「暂无反思审计」；
      // 而同一登录态的检索/反馈/记忆库页都直接读内核账本，口径不一致。
      // 这里保留跨租户/跨用户隔离（auditInAccountScope），只去掉与页面不符的项目池限制。
      const reflect = audits.filter((row) => auditInAccountScope(row, account, { requireUser: true }))
        .sort((a, b) => b.ts - a.ts).slice(0, limit as number);
      const visibleIds = new Set(reflect.map((row) => row.request_id));
      const feedbackAudits = await deps.storage.queryAudit({ action: 'reflection_feedback', since: since as number });
      const feedback = projectFeedbackEvents(feedbackAudits).filter((event) =>
        visibleIds.has(event.recall_id)
        || (event.reflection_id !== null && visibleIds.has(event.reflection_id)));

      // S1-5：运行记录是「回放」的真源，审计只是流水。后端没有该端口时返回 null（页面如实降级），
      // 不把审计行包装成运行记录。可见性与审计同口径：本人记录；管理员可看全部。
      let runs: ReflectRunRecord[] | null = null;
      if (typeof deps.storage.listReflectRuns === 'function') {
        const rows = await deps.storage.listReflectRuns({ limit: limit as number });
        const isAdmin = gate.ctx.role === 'admin';
        runs = rows.filter((row) => isAdmin || row.user_id === gate.ctx.user_id);
      }
      return { reflect, feedback, runs };
    },

    /**
     * S6（规格 §12.3）：SLO 只读面板。数据全部真读，指标算不出就报不可用/样本不足，
     * 不拿 0 冒充达标；观察窗口不足 7 天时 verdict 恒为 observe。
     * 可见性与「记录」页同口径：成员只看本人数据，管理员看全量。
     */
    slo: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectSlo);
      if (!gate.ok) throw new Error(gate.error);
      const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const windowDays = input.window_days === undefined ? REFLECT_SLO_DEFAULT_WINDOW_DAYS : input.window_days;
      if (!Number.isInteger(windowDays) || (windowDays as number) < 1 || (windowDays as number) > 30) {
        throw new Error('window_days 须为 1–30 的整数');
      }
      const now = deps.now ? deps.now() : Date.now();
      const since = now - (windowDays as number) * 86_400_000;
      const account = accountFor(gate.ctx);
      const audits = (await deps.storage.queryAudit({ action: 'reflect', since }))
        .filter((row) => auditInAccountScope(row, account, { requireUser: true }));
      const isAdmin = gate.ctx.role === 'admin';
      let runs: ReflectRunRecord[] = [];
      const listRuns = deps.storage.listReflectRuns;
      if (listRuns) {
        runs = (await listRuns.call(deps.storage, { since, limit: 500 }))
          .filter((row) => isAdmin || row.user_id === gate.ctx.user_id);
      }

      let approvals: Array<{ issued_at: number; expires_at: number; consumed_at: number | null }> | null = null;
      let writeback: { consumed: number; orphaned: number } | null = null;
      const store = deps.storage.reflectApprovals;
      if (store) {
        try {
          const rows = await store.listApprovals({ unconsumed: false, limit: 500 });
          const mine = `user:${gate.ctx.user_id}`;
          const visible = isAdmin ? rows : rows.filter((row) => row.subject === mine);
          approvals = visible.map((row) => ({
            issued_at: row.issued_at, expires_at: row.expires_at, consumed_at: row.consumed_at,
          }));
          if (typeof store.listWriteResultsByApproval === 'function') {
            const consumed = visible.filter((row) => row.consumed_at !== null).slice(0, 200);
            let orphaned = 0;
            for (const row of consumed) {
              const ledgerRows = await store.listWriteResultsByApproval(row.approval_id);
              if (ledgerRows.length === 0 && now - (row.consumed_at as number) > 60_000) orphaned += 1;
            }
            writeback = { consumed: consumed.length, orphaned };
          }
        } catch {
          approvals = null; // 读失败与「未装配」都如实报不可用，不当作 0 条过期
          writeback = null;
        }
      }

      return {
        ok: true,
        ...computeReflectSlo({
          audits, runs, approvals, now, windowDays: windowDays as number,
          signals: { stale_blocked: countStaleBlocked(audits), writeback },
        }),
      };
    },

    /**
     * S2-4：页面「审批」区——为一条**已成功落盘的** Reflect 运行签发写回凭证。
     * 越权口径（规格 G05.2）：共享/general 项目需 admin；私有项目（kind==='user'）需 owner；
     * 未登录、为他人运行签发、项目未登记一律服务端拒绝（不靠页面禁用兜底）。
     */
    approve: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectApprove);
      if (!gate.ok) throw new Error(gate.error);
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('审批参数必须为对象');
      const input = raw as Record<string, unknown>;
      const runId = input.run_id;
      if (typeof runId !== 'string' || !runId.trim() || runId.length > 200) throw new Error('approve 需提供 run_id（产出提案的反思运行号）');
      const now = deps.now ? deps.now() : Date.now();
      const reject = async (code: string, message: string): Promise<never> => {
        await appendApproveAudit(deps.storage, gate.ctx, runId.trim(), now, { ok: false, code, error: message });
        throw new Error(`${code}：${message}`);
      };
      const key = deps.approvalKey ? deps.approvalKey() : '';
      if (!key) return reject('WRITE_NOT_SUPPORTED', '审批密钥未装配，拒绝签发（不假签）');
      if (typeof deps.storage.getReflectRun !== 'function') return reject('WRITE_NOT_SUPPORTED', '本机后端没有运行记录端口，无法为提案签发审批');
      const run = await deps.storage.getReflectRun(runId.trim());
      if (!run) return reject('RUN_NOT_FOUND', `运行记录 ${runId.trim()} 不存在，不能为未运行的提案签发审批`);
      if (run.status !== 'ok') return reject('RUN_NOT_FOUND', `运行 ${runId.trim()} 未成功完成（${run.status}），不能签发审批`);
      const isAdmin = gate.ctx.role === 'admin';
      if (!isAdmin && run.user_id && run.user_id !== gate.ctx.user_id) {
        return reject('APPROVAL_FORBIDDEN', '不能为他人运行签发审批');
      }
      const project = typeof deps.storage.getProject === 'function' ? await deps.storage.getProject(run.project_id) : null;
      const verdict = canApproveReflectProject(gate.ctx, project);
      if (!verdict.ok) return reject('APPROVAL_FORBIDDEN', verdict.reason);
      const issued = await issueReflectApproval({
        run,
        storage: deps.storage,
        approvalKey: key,
        subject: `user:${gate.ctx.user_id}`,
        now,
      });
      if (!issued.ok) return reject(issued.code, issued.reason);
      await appendApproveAudit(deps.storage, gate.ctx, run.request_id, now, {
        ok: true,
        approval_id: issued.approval.approval_id,
        proposal_hash: issued.approval.proposal_hash,
        project_id: issued.approval.project_id,
        expires_at: issued.approval.expires_at,
        role: gate.ctx.role === 'admin' ? 'admin' : (project?.kind === 'user' ? 'owner' : 'member'),
      });
      return {
        ok: true,
        approval_id: issued.approval.approval_id,
        proposal_id: issued.proposal.proposal_id,
        proposal_hash: issued.approval.proposal_hash,
        project_id: issued.approval.project_id,
        subject: issued.approval.subject,
        risk: issued.proposal.risk,
        inference_marked: issued.proposal.inference_marked,
        evidence_count: new Set(issued.proposal.evidence.map((e) => e.mem_id)).size,
        issued_at: issued.approval.issued_at,
        expires_at: issued.approval.expires_at,
      };
    },

    /**
     * S2-4：执行写回——用已签发凭证把**原提案**原子落库，不重跑模型。
     * 重跑会生成新的源运行号 → proposal_hash 变 → 等于改载荷，故执行必须走这一条。
     * 越权：凭证主体必须是本人（admin 不限），且项目权限判定与签发同口径。
     */
    writeback: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectWriteback);
      if (!gate.ok) throw new Error(gate.error);
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('写回参数必须为对象');
      const input = raw as Record<string, unknown>;
      const approvalId = input.approval_id;
      if (typeof approvalId !== 'string' || !approvalId.trim() || approvalId.length > 200) throw new Error('writeback 需提供 approval_id');
      const key = deps.approvalKey ? deps.approvalKey() : '';
      if (!key) throw new Error('WRITE_NOT_SUPPORTED：审批密钥未装配，拒绝执行写回');
      const store = deps.storage.reflectApprovals;
      if (!store) throw new Error('WRITE_NOT_SUPPORTED：本机后端未装配审批库，拒绝执行写回');
      const record = await store.getApproval(approvalId.trim());
      if (!record) throw new Error(`APPROVAL_INCOMPLETE：审批 ${approvalId.trim()} 不存在`);
      const isAdmin = gate.ctx.role === 'admin';
      if (!isAdmin && record.subject !== `user:${gate.ctx.user_id}`) {
        throw new Error('APPROVAL_FORBIDDEN：不能执行他人签发的审批');
      }
      const project = typeof deps.storage.getProject === 'function' ? await deps.storage.getProject(record.project_id) : null;
      const verdict = canApproveReflectProject(gate.ctx, project);
      if (!verdict.ok) throw new Error(`APPROVAL_FORBIDDEN：${verdict.reason}`);
      let sourceRunId: string | null = null;
      try {
        const parsed = JSON.parse(record.payload_json) as { source_run_id?: unknown };
        if (typeof parsed.source_run_id === 'string') sourceRunId = parsed.source_run_id;
      } catch {
        sourceRunId = null;
      }
      if (!sourceRunId || typeof deps.storage.getReflectRun !== 'function') {
        throw new Error('APPROVAL_INCOMPLETE：凭证未绑定可回放的源运行，拒绝执行');
      }
      const run = await deps.storage.getReflectRun(sourceRunId);
      if (!run) throw new Error(`RUN_NOT_FOUND：源运行 ${sourceRunId} 已不可回放，拒绝执行`);
      const rebuilt = proposalFromRun(run);
      if (!('proposal' in rebuilt)) throw new Error(`${rebuilt.code}：提案重建未过门槛（${rebuilt.reason}）`);
      const now = deps.now ? deps.now() : Date.now();
      const written = await persistReflection({
        storage: deps.storage,
        proposal: rebuilt.proposal,
        subject: record.subject,
        approvalKey: key,
        now,
        approval_id: record.approval_id,
      });
      if (!written.ok) throw new Error(`${written.code}：${written.reason}`);
      return {
        ok: true,
        status: 'persisted' as const,
        approval_id: written.approval_id,
        reflection_id: written.reflection_id,
        replayed: written.replayed,
        project_id: rebuilt.proposal.project_id,
        source_run_id: sourceRunId,
      };
    },

    /** S2-4：提案/审批只读列表。admin 看全部；成员只看自己签发的（subject = user:<me>）。 */
    proposals: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectProposals);
      if (!gate.ok) throw new Error(gate.error);
      const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const limit = input.limit === undefined ? 50 : input.limit;
      if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 200) throw new Error('limit 须为 1–200 的整数');
      if (input.project_id !== undefined && (typeof input.project_id !== 'string' || !input.project_id.trim())) throw new Error('project_id 必须为非空字符串');
      const store = deps.storage.reflectApprovals;
      if (!store) return { ok: false, reason: 'store_missing', approvals: [] as ReflectApprovalView[] };
      const rows = await store.listApprovals({
        ...(typeof input.project_id === 'string' ? { project_id: input.project_id.trim() } : {}),
        unconsumed: input.all !== true,
        limit: limit as number,
      });
      const mine = `user:${gate.ctx.user_id}`;
      const visible = gate.ctx.role === 'admin' ? rows : rows.filter((row) => row.subject === mine);
      // G15：审批页要能看「证据 / 风险」，故按源运行号重建提案补上；取不到就如实给 null，不猜
      const now = deps.now ? deps.now() : Date.now();
      return { ok: true, approvals: await Promise.all(visible.map((row) => describeApproval(deps.storage, row, now))) };
    },

    /**
     * OPT-4：把一次成功 Reflect 的结论存为**反思草稿**（只写派生表，不写记忆正文）。
     * 门槛：管理员 + writeback≠off + 证据逐条 hash 复核 + ≥2 条证据（1 条只能存便签）。
     * 越权一律服务端拒绝（页面禁用只是提示），拒绝也写审计 gate='reject'。
     */
    persist: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectPersist);
      if (!gate.ok) throw new Error(gate.error);
      if (gate.ctx.role !== 'admin') throw new Error('E_FORBIDDEN：反思落稿仅管理员可操作');
      const input = parsePersistDraftInput(raw);
      const rawProject = (raw as Record<string, unknown>).project_id;
      if (rawProject !== undefined && (typeof rawProject !== 'string' || !rawProject.trim())) {
        throw new Error('E_INVALID_ARGUMENT：project_id 必须为非空字符串');
      }
      const flags = deps.flags ? await deps.flags() : DEFAULT_REFLECT_FLAGS;
      // 总开关关闭时连草稿也不允许落（与 Reflect 本身同一道门）
      if (!flags.enabled) throw new Error('E_DISABLED：Reflect 总开关已关闭，不允许落稿');
      return persistReflectionDraft(deps.storage, input, {
        now: deps.now ? deps.now() : Date.now(),
        flags,
        actor: gate.ctx.user_id,
        ...(typeof rawProject === 'string' ? { project_id: rawProject.trim() } : {}),
      });
    },

    /** OPT-4：本地词法检索（只读）。默认只看 active 且非弱证据；include_drafts 才放开草稿。 */
    search: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectSearch);
      if (!gate.ok) throw new Error(gate.error);
      const input = parseSearchReflectionsInput(raw);
      return searchReflections(deps.storage, input);
    },

    /** S5-H14：项目指令读取（当前版 + 版本历史）。任何登录角色可读，不返回其它项目。 */
    directiveGet: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectDirectiveGet);
      if (!gate.ok) throw new Error(gate.error);
      const projectId = directiveProjectId(raw);
      const directive = await loadDirective(deps.storage, projectId);
      const history = await listDirectiveHistory(deps.storage, projectId, 20);
      return { ok: true, project_id: projectId, directive, history };
    },

    /** S5-H14：保存项目指令 —— 共享/general 项目仅管理员，私有项目 `P-<本人>` 允许本人。 */
    directiveSave: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectDirectiveSave);
      if (!gate.ok) throw new Error(gate.error);
      const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const projectId = directiveProjectId(input);
      const isOwnerPrivate = projectId === `P-${gate.ctx.user_id}`;
      if (gate.ctx.role !== 'admin' && !isOwnerPrivate) {
        throw new Error('只有管理员或该私有项目所有者可以编辑项目指令');
      }
      if (typeof input.text !== 'string') throw new Error('指令正文必须为字符串（空字符串 = 清空）');
      const saved = await saveDirective(deps.storage, {
        project_id: projectId,
        text: input.text,
        request_id: `req_directive_${randomUUID()}`,
        updated_by: gate.ctx.user_id,
        enterprise_id: gate.ctx.enterprise_id,
        team_id: gate.ctx.team_id,
      });
      return { ok: true, project_id: projectId, ...saved };
    },

    /** S5-H14：版本历史（只读）。 */
    directiveHistory: async (raw: unknown, sessionId?: unknown) => {
      const gate = deps.requireSession(sessionId, IPC.reflectDirectiveHistory);
      if (!gate.ok) throw new Error(gate.error);
      const projectId = directiveProjectId(raw);
      return { ok: true, project_id: projectId, history: await listDirectiveHistory(deps.storage, projectId, 50) };
    },
  };
}

/** S5-H14：项目 ID 校验（1–128 字符）；缺省显式拒绝，不猜「当前项目」。 */
function directiveProjectId(raw: unknown): string {
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const projectId = typeof input.project_id === 'string' ? input.project_id.trim() : '';
  if (!projectId || projectId.length > 128) throw new Error('project_id 必填（1–128 字符）');
  return projectId;
}

/** S2-4 页面读投影：只给「凭证元数据 + 源运行号」，不含签名与载荷全文。 */
export interface ReflectApprovalView {
  approval_id: string;
  project_id: string;
  proposal_hash: string;
  policy_version: string;
  action: string;
  subject: string;
  source_run_id: string | null;
  issued_at: number;
  expires_at: number;
  consumed_at: number | null;
  consumed_by: string | null;
  /** G15：提案风险等级（inference_marked 即 high）；取不到源运行则 null，不冒充 low */
  risk: 'low' | 'high' | null;
  /** G15：独立证据条数（按 mem_id 去重）；null = 无从复核 */
  evidence_count: number | null;
  /** G15：是否需要提示「这是推断而非观察」 */
  inference_marked: boolean | null;
  /**
   * 验收 12.2：已消费超过 60s 却查不到账本行 = 孤儿审批（claim 成功但写回没走完）。
   * false = 未消费或已记账；null = 后端没有账本查询端口，无从判断（不当成「没问题」）。
   */
  orphan_write: boolean | null;
}

function toApprovalView(row: ReflectApprovalRecord): ReflectApprovalView {
  let sourceRunId: string | null = null;
  try {
    const parsed = JSON.parse(row.payload_json) as { source_run_id?: unknown };
    if (typeof parsed.source_run_id === 'string') sourceRunId = parsed.source_run_id;
  } catch {
    sourceRunId = null;
  }
  return {
    approval_id: row.approval_id,
    project_id: row.project_id,
    proposal_hash: row.proposal_hash,
    policy_version: row.policy_version,
    action: row.action,
    subject: row.subject,
    source_run_id: sourceRunId,
    issued_at: row.issued_at,
    expires_at: row.expires_at,
    consumed_at: row.consumed_at,
    consumed_by: row.consumed_by,
    risk: null,
    evidence_count: null,
    inference_marked: null,
    orphan_write: null,
  };
}

/**
 * G15 补齐：审批列表要给「证据 / 风险 / 到期」三项，凭证本身只存 hash 与 payload。
 * 按 payload 里的源运行号重建同一提案（与签发同口径），取 risk / 独立证据数；
 * 运行记录缺失或重建不过门槛 → 三项保持 null（如实说「无从复核」，不猜成 low/0）。
 */
async function describeApproval(storage: StorageBackend, row: ReflectApprovalRecord, now: number): Promise<ReflectApprovalView> {
  const base = toApprovalView(row);
  // 验收 12.2：孤儿判定（已消费 > 60s 且无账本）——跨表无法同事务，只能事后如实暴露
  let orphanWrite: boolean | null;
  if (row.consumed_at === null) {
    orphanWrite = false;
  } else {
    const store = storage.reflectApprovals;
    orphanWrite = typeof store?.listWriteResultsByApproval === 'function'
      ? (await store.listWriteResultsByApproval(row.approval_id)).length === 0 && now - row.consumed_at > 60_000
      : null;
  }
  if (!base.source_run_id || typeof storage.getReflectRun !== 'function') {
    return { ...base, orphan_write: orphanWrite };
  }
  try {
    const run = await storage.getReflectRun(base.source_run_id);
    if (!run) return { ...base, orphan_write: orphanWrite };
    const rebuilt = proposalFromRun(run);
    if (!('proposal' in rebuilt)) return { ...base, orphan_write: orphanWrite };
    return {
      ...base,
      risk: rebuilt.proposal.risk,
      inference_marked: rebuilt.proposal.inference_marked,
      evidence_count: new Set(rebuilt.proposal.evidence.map((e) => e.mem_id)).size,
      orphan_write: orphanWrite,
    };
  } catch {
    return { ...base, orphan_write: orphanWrite }; // 读库异常不阻断列表，保持 null 让页面显示「无从复核」
  }
}

/** S6：本窗口读路径拦截的 stale 注入条数（审计 derived_skipped 里 reason=stale 的计数）。 */
function countStaleBlocked(audits: AuditRecord[]): number {
  let total = 0;
  for (const row of audits) {
    const skipped = (row.detail as Record<string, unknown> | undefined)?.derived_skipped;
    if (!Array.isArray(skipped)) continue;
    for (const item of skipped) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as { reason?: unknown; count?: unknown };
      if (entry.reason !== 'stale') continue;
      total += typeof entry.count === 'number' && Number.isFinite(entry.count) ? entry.count : 1;
    }
  }
  return total;
}

/**
 * 谁能签发写回审批（规格 G05.2）：admin 全放行；私有项目（kind='user'）需 owner；
 * 共享/general/archive 项目对成员一律拒绝。项目未登记按 fail-closed 拒绝。
 */
export function canApproveReflectProject(ctx: SessionTenant, project: ProjectRecord | null): { ok: true } | { ok: false; reason: string } {
  if (ctx.role === 'admin') return { ok: true };
  if (!project) return { ok: false, reason: '项目未登记、无法确认归属，拒绝签发审批' };
  if (project.kind === 'user') {
    return project.owner_user_id === ctx.user_id
      ? { ok: true }
      : { ok: false, reason: `私有项目 ${project.project_id} 的 owner 不是当前用户，拒绝签发审批` };
  }
  return { ok: false, reason: `${project.kind ?? '共享'} 项目需管理员签发审批，成员越权` };
}

/** 审批动作落审计（G13：带租户三元组与用户，读侧才可按边界过滤）。失败不阻断主流程。 */
async function appendApproveAudit(
  storage: StorageBackend,
  ctx: SessionTenant,
  runId: string,
  now: number,
  detail: Record<string, unknown>,
): Promise<void> {
  try {
    await storage.appendAudit({
      request_id: runId,
      action: 'reflect_approve',
      project_id: typeof detail.project_id === 'string' ? detail.project_id : '',
      ts: now,
      user_id: ctx.user_id,
      team_id: ctx.team_id,
      enterprise_id: ctx.enterprise_id,
      detail: { ...detail, actor_role: ctx.role ?? null },
    } as AuditRecord);
  } catch {
    /* 审计失败不改签发结果；凭证本身已落库，页面可按 approval_id 复查 */
  }
}
