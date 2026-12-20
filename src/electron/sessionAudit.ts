// 会话域公共断言/审计（批次165 QUAL-07 第六批从 main.ts 抽出）：
// 本机会话账号映射、会话编辑权（管理员/所有者/本机内核属主）、会话类审计写入。
// 采集回填（collectorService）与会话 IPC（ipc/sessionIpc.ts）共用同一份口径。
import type { SqliteStorage } from '../core/memagent/sqliteStorage.ts';
import type { ScopeAccount } from '../core/memagent/mcpAuth.ts';
import type { SessionRecord } from '../core/memagent/sessionTypes.ts';
import type { TenantTriple } from '../shared/tenantDefaults.ts';
import type { TenantContext } from '../types/home.ts';

export type SessionAuditAction =
  | 'session_read' | 'session_handoff' | 'session_share' | 'session_summary'
  | 'session_backfill' | 'session_forget' | 'session_export' | 'session_import';

export interface SessionAuditDeps {
  storage: SqliteStorage;
  getTenantTriple: () => TenantTriple;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
}

export function createSessionAudit(deps: SessionAuditDeps): {
  localSessionAccount: (ctx: TenantContext) => ScopeAccount;
  canEditSession: (ctx: TenantContext, row: SessionRecord) => boolean;
  appendSessionAudit: (action: SessionAuditAction, projectId: string, detail: Record<string, unknown>) => Promise<void>;
} {
  const { storage, getTenantTriple, mlog } = deps;
  const localSessionAccount = (ctx: TenantContext): ScopeAccount => ({
    user_id: ctx.user_id,
    team_id: ctx.team_id,
    enterprise_id: ctx.enterprise_id,
    is_admin: ctx.role === 'admin',
    scope_project_ids: ['*'],
    kernel_user_id: getTenantTriple().user_id,
  });
  const canEditSession = (ctx: TenantContext, row: SessionRecord): boolean => (
    ctx.role === 'admin'
    || row.owner_user_id === ctx.user_id
    || (!!row.owner_user_id && row.owner_user_id === getTenantTriple().user_id)
  );
  const appendSessionAudit = async (action: SessionAuditAction, projectId: string, detail: Record<string, unknown>): Promise<void> => {
    try {
      const t = getTenantTriple();
      await storage.appendAudit({
        request_id: `req_${action}_${Date.now()}`,
        action,
        ts: Date.now(),
        project_id: projectId,
        enterprise_id: t.enterprise_id,
        team_id: t.team_id,
        detail,
      });
    } catch (e) {
      void mlog('session:audit-failed', { action, error: String((e as Error)?.message ?? e) });
    }
  };
  return { localSessionAccount, canEditSession, appendSessionAudit };
}
