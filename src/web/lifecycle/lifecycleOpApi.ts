// 生命周期页 · 执行器桥（2026-11-30）
// 只做「转调 + 类型」：判定全部在主进程内核（runLifecycleOpTool），页面不重算、不伪造。
import { hostCall } from '../../desktop/hostBridge.ts';

export interface LifecyclePlanRow {
  proposal_id: string;
  mem_id: string;
  /** S3-3：派生记录目标的真实 id（mem_id 为空时用它展示，不补造） */
  target_reflection_id?: string | null;
  project_id: string;
  stage: 'candidate' | 'blocked' | string;
  action: string;
  risk: 'low' | 'high' | string;
  reason: string;
  target_version: number;
  target_content_hash: string;
  proposed_patch: { confidence?: number; decay_class?: string };
  evidence_count: number;
}

export interface LifecyclePlan {
  action: 'plan';
  project_id: string | null;
  dry_run: true;
  writes: 0;
  count: number;
  /** F2：被租户/私有池边界挡掉的记忆行数（候选 0 时可解释） */
  filtered_by_scope?: number;
  scope_rule?: 'admin_all' | 'tenant';
  candidates: LifecyclePlanRow[];
}

export interface LifecycleApproval {
  subject: string;
  approved_at: number;
  proposal_hash: string;
  signature?: string;
}

export interface LifecycleApproveResult {
  action: 'approve';
  signature_status: 'signed' | 'unsigned_no_key';
  proposal_id: string;
  mem_id: string;
  target_version: number;
  proposed_patch: { confidence?: number; decay_class?: string };
  approval: LifecycleApproval;
  next: string;
}

export interface LifecycleApplyResult {
  action: 'apply';
  status: 'applied' | 'blocked' | 'rolled_back' | 'conflict';
  audit_request_id: string;
  outbox_id: string | null;
  proposal_id: string;
  mem_id: string;
  version: { before: number; after: number } | null;
  replayed?: boolean;
}

export interface LifecycleOutboxPending {
  outbox_id: string;
  proposal_id: string;
  /** 2026-12-13：非管理员读取时服务端置空（防跨项目按条枚举），页面本来就不展示它 */
  mem_id: string | null;
  action: string;
  attempts: number;
  created_at: number;
  reason: string | null;
}

export interface LifecycleOutboxState {
  action: 'outbox';
  available: boolean;
  reason?: string;
  summary?: Record<string, number>;
  pending?: LifecycleOutboxPending[];
}

export interface LifecycleUndoResult {
  action: 'undo';
  status: 'rolled_back' | 'already' | 'not_found' | 'expired' | 'blocked' | 'conflict';
  proposal_id: string;
  mem_id: string | null;
  reason?: string;
  version?: { before: number; after: number } | null;
}

export function planLifecycle(projectId?: string): Promise<LifecyclePlan> {
  return hostCall<LifecyclePlan>('lifecycle:op', [{ action: 'plan', ...(projectId ? { project_id: projectId } : {}) }]);
}

export function approveLifecycle(proposalId: string, projectId?: string): Promise<LifecycleApproveResult> {
  return hostCall<LifecycleApproveResult>('lifecycle:op', [
    { action: 'approve', proposal_id: proposalId, ...(projectId ? { project_id: projectId } : {}) },
  ]);
}

export function applyLifecycle(proposalId: string, approval: LifecycleApproval, projectId?: string): Promise<LifecycleApplyResult> {
  return hostCall<LifecycleApplyResult>('lifecycle:op', [
    { action: 'apply', proposal_id: proposalId, approval, ...(projectId ? { project_id: projectId } : {}) },
  ]);
}

export function loadLifecycleOutbox(): Promise<LifecycleOutboxState> {
  return hostCall<LifecycleOutboxState>('lifecycle:op', [{ action: 'outbox' }]);
}

/** E6：撤销一次自动动作（仅管理员；服务端按审计 rollback_plan 做 version+1 恢复） */
export function undoLifecycleAction(proposalId: string): Promise<LifecycleUndoResult> {
  return hostCall<LifecycleUndoResult>('lifecycle:op', [{ action: 'undo', proposal_id: proposalId }]);
}