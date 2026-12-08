// 生命周期执行器 · 页面入口的受信编排（2026-11-30）
// 与 MCP `lifecycle_op` 共用同一内核实现（runLifecycleOpTool），不复制判定：
//   · 身份取会话（requireSession），approve/apply 由内核 requireApprover 统一判定：
//     管理员或私有项目 owner 可审批，member 只能 plan（S3-6，MCP 与页面同一判据）；
//   · outbox 与审批密钥走主进程注入的绝对路径（dataLayout 归类），页面只传动作与参数；
//   · 参数不合法一律抛错，不静默降级。
import type { McpAccount } from '../core/memagent/mcpAuth.ts';
import { runLifecycleOpTool } from '../core/memagent/mcpLifecycleTools.ts';
import { LifecycleOutbox, createFileOutboxIo } from '../core/memagent/lifecycleOutbox.ts';
import type { StorageBackend } from '../core/memagent/types.ts';
import type { SessionTenant } from '../shared/memoryOwnership.ts';
import { IPC } from './ipcChannels.ts';

export interface LifecycleIpcDeps {
  storage: StorageBackend;
  requireSession: (sessionId: unknown, channel: string) => { ok: true; ctx: SessionTenant } | { ok: false; error: string };
  /** config/lifecycle-outbox.jsonl 绝对路径；缺省 = 不装配（页面如实显示 unavailable） */
  outboxFile?: string;
  /** keys/lifecycle-approval.key 绝对路径；缺省 = 未签名路径 */
  approvalKeyFile?: string;
  now?: () => number;
}

const ACTIONS = new Set(['plan', 'approve', 'apply', 'outbox']);

export function createLifecycleIpcHandler(deps: LifecycleIpcDeps) {
  return async (raw: unknown, sessionId?: unknown) => {
    const gate = deps.requireSession(sessionId, IPC.lifecycleOp);
    if (!gate.ok) throw new Error(gate.error);
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('生命周期参数必须为对象');
    const args = raw as Record<string, unknown>;
    const action = String(args.action ?? '');
    if (!ACTIONS.has(action)) throw new Error(`lifecycle.action 非法：${action || '(空)'}（允许 plan/approve/apply/outbox）`);
    const account: McpAccount = {
      user_id: gate.ctx.user_id,
      team_id: gate.ctx.team_id,
      enterprise_id: gate.ctx.enterprise_id,
      is_admin: gate.ctx.role === 'admin',
      scope_project_ids: gate.ctx.role === 'admin' ? ['*'] : ['P-shared', `P-${gate.ctx.user_id}`],
    };
    const outbox = deps.outboxFile ? new LifecycleOutbox(createFileOutboxIo(deps.outboxFile)) : null;
    return runLifecycleOpTool(deps.storage, args, account, {
      outbox: outbox ?? undefined,
      approvalKeyFile: deps.approvalKeyFile,
      now: deps.now,
    });
  };
}