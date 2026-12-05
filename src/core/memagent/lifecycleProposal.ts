import { sha256hex } from './sync.ts';
import { projectFeedbackEvents } from './reflectionFeedback.ts';
import type { AuditRecord, Memory, StorageBackend } from './types.ts';

export const LIFECYCLE_POLICY_VERSION = 'lifecycle-v1';
export const MIN_EXPLICIT_REJECT_RECALLS = 2;
export type LifecycleStage = 'observed' | 'candidate' | 'planned' | 'approved' | 'applied' | 'verified'
  | 'held' | 'blocked' | 'rolled_back';
export type LifecycleAction = 'trust_adjustment' | 'quarantine' | 'refresh' | 'supersede' | 'revoke';

export interface LifecycleProposal {
  proposal_id: string;
  policy_version: string;
  stage: LifecycleStage;
  action: LifecycleAction;
  project_id: string;
  mem_id: string;
  target_version: number;
  target_content_hash: string;
  reason: string;
  observed_at: number;
  evidence_event_ids: string[];
  risk: 'low' | 'high';
  proposed_patch: { confidence?: number; decay_class?: 'archived' };
  approval: { subject: string; approved_at: number; proposal_hash?: string; signature?: string } | null;
}

export interface ReflectionLifecycleRecord {
  reflection_id: string;
  project_id: string;
  status: 'active' | 'stale_pending' | 'stale' | 'superseded' | 'revoked';
  evidence: Array<{ mem_id: string; content_hash: string }>;
}

function clampConfidence(value: number): number {
  return Math.min(1, Math.max(0.05, value));
}

/**
 * T5：审批签名覆盖的规范载荷哈希。
 * 只包含「提案内容 + 目标版本 + 动作 + 补丁」，**不含** stage / approval ——
 * 否则审批一落盘哈希就变，签名无法自证。任何字段改动都必须让哈希变化。
 */
export function proposalHash(p: LifecycleProposal): string {
  return sha256hex(JSON.stringify({
    proposal_id: p.proposal_id,
    policy_version: p.policy_version,
    project_id: p.project_id,
    mem_id: p.mem_id,
    target_version: p.target_version,
    target_content_hash: p.target_content_hash,
    action: p.action,
    proposed_patch: p.proposed_patch,
  }));
}

export function buildLifecycleProposals(
  memories: Memory[], audits: AuditRecord[], now: number,
): LifecycleProposal[] {
  const events = projectFeedbackEvents(audits).filter((e) => e.signal === 'explicit' && e.verdict === 'reject');
  // 反馈页的 ma._feedback 只写 memory_op；此前只读 reflection_feedback，导致页面 reject 永远进不了候选。
  // 没有 recall_id 的条目用 request_id 作为事件去重键，不伪造召回号。
  const memoryRejects = audits.filter((a) => a.action === 'memory_op'
    && a.detail?.op === 'reject' && typeof a.detail?.mem_id === 'string')
    .map((a) => ({
      event_id: a.request_id,
      mem_id: String(a.detail.mem_id),
      recall_id: typeof a.detail.recall_id === 'string' ? a.detail.recall_id : a.request_id,
    }));
  return memories.filter((m) => !m.deleted).map((memory) => {
    const evidence = events.filter((e) => e.mem_id === memory.mem_id
      && e.target_version === memory.version && e.target_content_hash === sha256hex(memory.content));
    const memRejects = memoryRejects.filter((e) => e.mem_id === memory.mem_id);
    const distinctRecalls = new Set([...evidence.map((e) => e.recall_id), ...memRejects.map((e) => e.recall_id)]).size;
    const enough = distinctRecalls >= MIN_EXPLICIT_REJECT_RECALLS;
    const protectedMemory = memory.locked || memory.pinned;
    const base = {
      policy_version: LIFECYCLE_POLICY_VERSION,
      project_id: memory.project_id, mem_id: memory.mem_id, target_version: memory.version,
      target_content_hash: sha256hex(memory.content),
      evidence_event_ids: [...evidence.map((e) => e.event_id), ...memRejects.map((e) => e.event_id)],
    };
    if (!enough) return null;
    const proposal: LifecycleProposal = {
      ...base, proposal_id: '', stage: protectedMemory ? 'blocked' : 'candidate', action: 'trust_adjustment',
      reason: protectedMemory ? '受保护：需先人工解除' : `${distinctRecalls} 条显式拒绝`,
      observed_at: now, risk: 'low', proposed_patch: { confidence: clampConfidence((memory.confidence ?? 0.5) - 0.05) },
      approval: null,
    };
    proposal.proposal_id = `prop_${sha256hex(JSON.stringify({ ...base, action: proposal.action, proposed_patch: proposal.proposed_patch })).slice(0, 32)}`;
    return proposal;
  }).filter((p): p is LifecycleProposal => p !== null);
}

export function approveLifecycleProposal(
  proposal: LifecycleProposal, subject: string, now: number,
  /** T5：审批签名（由 lifecycleApproval.ts 的 signApproval 产出；缺省=未签名，apply 时可按需拒绝） */
  approval?: { proposal_hash: string; signature: string },
): LifecycleProposal {
  if (proposal.stage === 'blocked' || proposal.stage === 'applied' || proposal.stage === 'verified') {
    throw new Error('blocked/applied/verified 提案不能审批');
  }
  if (!subject.trim()) throw new Error('审批主体不能为空');
  const hash = proposalHash(proposal);
  if (approval && approval.proposal_hash !== hash) throw new Error('审批签名载荷与提案不一致');
  return {
    ...proposal, stage: 'approved', risk: 'high',
    approval: { subject, approved_at: now, ...approval },
  };
}

export interface ApplyLifecycleResult {
  status: 'applied' | 'blocked' | 'rolled_back' | 'conflict';
  audit_id: string;
  memory?: Memory;
  replayed?: boolean;
}

export interface ApplyLifecycleOptions {
  /** T5：开启后必须携带可验证签名，否则 blocked（approval_signature_*）。缺省 false = 旧行为逐字不变 */
  requireSignature?: boolean;
  /** T5：验签函数（node 侧用 lifecycleApproval.verifyApprovalSignature 实现；纯浏览器可不传） */
  verifyApproval?: (proposal: LifecycleProposal) => { ok: boolean; reason?: string };
}

export async function applyLifecycleProposal(
  storage: StorageBackend, proposal: LifecycleProposal, actor: string, now = Date.now(),
  opts: ApplyLifecycleOptions = {},
): Promise<ApplyLifecycleResult> {
  const requestId = `req_${sha256hex(proposal.proposal_id + actor).slice(0, 32)}`;
  const replay = async (): Promise<ApplyLifecycleResult | null> => {
    const previous = await storage.queryAudit({ request_id: requestId, action: 'lifecycle_op' });
    if (!previous.some((row) => row.detail.status === 'applied'
      && (row.detail.proposal as LifecycleProposal | undefined)?.proposal_id === proposal.proposal_id)) return null;
    return { status: 'applied', audit_id: requestId, memory: (await storage.getMemory(proposal.mem_id)) ?? undefined, replayed: true };
  };
  const appliedBefore = await replay();
  if (appliedBefore) return appliedBefore;
  const fail = async (status: ApplyLifecycleResult['status'], reason: string): Promise<ApplyLifecycleResult> => {
    await storage.appendAudit({ request_id: requestId, action: 'lifecycle_op', ts: now, project_id: proposal.project_id,
      detail: { proposal, actor, status, reason } });
    return { status, audit_id: requestId };
  };
  if (proposal.policy_version !== LIFECYCLE_POLICY_VERSION) return fail('blocked', 'policy_version_mismatch');
  if (proposal.stage !== 'approved' || proposal.approval?.subject !== actor) return fail('blocked', 'approval_required');
  // T5：签名门禁——显式开启时，缺签名/验签失败一律 blocked，绝不「没签名也放行」
  if (opts.requireSignature) {
    if (!proposal.approval.signature || !proposal.approval.proposal_hash) {
      return fail('blocked', 'approval_signature_required');
    }
    if (proposal.approval.proposal_hash !== proposalHash(proposal)) {
      return fail('blocked', 'approval_payload_changed');
    }
    const verified = opts.verifyApproval?.(proposal) ?? { ok: false, reason: 'verifier_not_configured' };
    if (!verified.ok) return fail('blocked', `approval_signature_invalid:${verified.reason ?? 'unknown'}`);
  }
  if (!storage.compareAndSwapMemory) return fail('blocked', 'cas_not_supported');
  const current = await storage.getMemory(proposal.mem_id);
  if (!current || current.version !== proposal.target_version || sha256hex(current.content) !== proposal.target_content_hash) {
    return await replay() ?? fail('conflict', 'target_version_changed');
  }
  if (current.locked || current.pinned) return fail('blocked', 'protected_memory');
  if (proposal.action === 'refresh' || proposal.action === 'supersede' || proposal.action === 'revoke') {
    return fail('blocked', 'reflection_store_not_available');
  }
  if (proposal.action !== 'trust_adjustment' && proposal.action !== 'quarantine') return fail('blocked', 'unsupported_action');
  const next: Memory = {
    ...current, version: current.version + 1, updated_at: now,
    ...(proposal.action === 'trust_adjustment' && typeof proposal.proposed_patch.confidence === 'number'
      ? { confidence: clampConfidence(proposal.proposed_patch.confidence) } : { decay_class: 'archived' as const }),
  };
  if (!await storage.compareAndSwapMemory(current, next)) {
    return await replay() ?? fail('conflict', 'cas_failed');
  }
  try {
    await storage.appendAudit({ request_id: requestId, action: 'lifecycle_op', ts: now, project_id: current.project_id,
      detail: { proposal, actor, status: 'applied', before_version: current.version, after_version: next.version,
        before_hash: sha256hex(current.content), after_hash: sha256hex(next.content) } });
  } catch (error) {
    const restored = await storage.compareAndSwapMemory(next, current);
    await storage.appendAudit({ request_id: requestId, action: 'lifecycle_op', ts: now, project_id: current.project_id,
      detail: { proposal, actor, status: restored ? 'rolled_back' : 'blocked', reason: 'audit_append_failed',
        rollback_restored: restored, error: String(error) } }).catch(() => undefined);
    return { status: restored ? 'rolled_back' : 'blocked', audit_id: requestId };
  }
  return { status: 'applied', audit_id: requestId, memory: next };
}

export function propagateReflectionStaleness(
  records: ReflectionLifecycleRecord[], changed: Array<{ mem_id: string; content_hash: string }>, asOf: number,
): Array<{ record: ReflectionLifecycleRecord; status: 'stale_pending'; as_of: number }> {
  const hashes = new Map(changed.map((c) => [c.mem_id, c.content_hash]));
  return records.filter((r) => r.status === 'active' && r.evidence.some((e) => hashes.has(e.mem_id)
    && hashes.get(e.mem_id) !== e.content_hash)).map((record) => ({ record, status: 'stale_pending' as const, as_of: asOf }));
}
