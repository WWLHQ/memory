import { auditInAccountScope, type McpAccount } from '../core/memagent/mcpAuth.ts';
import { projectFeedbackEvents, recordFeedbackEvent, type ReflectionFeedbackEvent } from '../core/memagent/reflectionFeedback.ts';
import type { ReflectRunRecord } from '../core/memagent/reflectionStore.ts';
import type { AuditRecord, StorageBackend } from '../core/memagent/types.ts';
import type { SessionTenant } from '../shared/memoryOwnership.ts';
import { IPC } from './ipcChannels.ts';

export interface ReflectIpcDeps {
  storage: StorageBackend;
  requireSession: (sessionId: unknown, channel: string) => { ok: true; ctx: SessionTenant } | { ok: false; error: string };
  runReflect: (args: Record<string, unknown>, account: McpAccount, sessionId?: string) => Promise<unknown>;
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
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Reflect 参数必须为对象');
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
        || !['confirm', 'reject', 'disputed'].includes(String(input.verdict))) {
        throw new Error('反馈缺少 recall_id、mem_id 或合法 verdict');
      }
      if (input.evidence_ref !== undefined && typeof input.evidence_ref !== 'string') throw new Error('evidence_ref 必须为字符串');
      if (input.supersedes_event_id !== undefined && typeof input.supersedes_event_id !== 'string') throw new Error('supersedes_event_id 必须为字符串');
      if (input.note !== undefined && typeof input.note !== 'string') throw new Error('note 必须为字符串');
      return recordFeedbackEvent(deps.storage, {
        recall_id: input.recall_id,
        reflection_id: input.recall_id,
        ...(input.evidence_ref === undefined ? {} : { evidence_ref: input.evidence_ref }),
        mem_id: input.mem_id,
        verdict: input.verdict as 'confirm' | 'reject' | 'disputed',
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
  };
}
