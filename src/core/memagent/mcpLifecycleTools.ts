// 生命周期执行器对外暴露（2026-11-30）：MCP 工具 `lifecycle_op` 的内核实现。
//
// 在 T5 已有能力之上只做「编排 + 门禁」，不复制任何判定：
//   · plan    —— buildLifecycleProposals 纯演算（零写入）；默认只列候选，返回候选/阻断清单；
//   · approve —— 管理员专属；对**当前账本重新推导**的提案签名（HMAC），不落盘、不改记忆；
//   · apply   —— 管理员专属；必须带回 approve 产出的 approval（proposal_hash + signature），
//                载荷被改/签名不符一律 blocked；执行前后走 outbox（pending → 终态）；
//   · outbox  —— 只读汇总 + 未完成条目（重启后可见未执行意图）。
//
// 纪律：审批主体必须等于执行者；不签名不冒充已签名（无密钥时 signature_status=unsigned）；
// 任何失败都不吞成成功，status 原样回传。
import type { AuditRecord, Memory, StorageBackend } from './types.ts';
import { isAdmin, projectInScope } from './mcpAuth.ts';
import type { McpAccount } from './mcpAuth.ts';
import { auditInAccountScope, memoryInAccountScope } from './mcpAuth.ts';
import {
  approveLifecycleProposal, applyLifecycleProposal, buildLifecycleProposals,
  type LifecycleProposal,
} from './lifecycleProposal.ts';
import { loadOrCreateApprovalKey, signApproval, verifyApprovalSignature } from './lifecycleApproval.ts';
import type { LifecycleOutbox } from './lifecycleOutbox.ts';
import { sha256hex } from './sync.ts';

export interface LifecycleOpOptions {
  outbox?: LifecycleOutbox;
  /** 审批 HMAC 密钥文件（keys/lifecycle-approval.key）；P2-6 起为**必需**：
   *  未配置时 approve/apply 都明确失败，绝不生成不可验签的「审批」或执行未签名变更。 */
  approvalKeyFile?: string;
  now?: () => number;
}

interface ApprovalInput {
  subject?: unknown;
  approved_at?: unknown;
  proposal_hash?: unknown;
  signature?: unknown;
}

function requireAdmin(acct: McpAccount, action: string): void {
  if (!isAdmin(acct)) throw new Error(`lifecycle_op(action=${action}) 仅管理员可用（当前令牌非 admin）`);
}

async function findProposal(
  storage: StorageBackend, projectId: string, proposalId: string, now: number,
): Promise<LifecycleProposal> {
  const [memories, audits] = await Promise.all([
    storage.listMemories(projectId ? { project_id: projectId } : {}),
    storage.queryAudit({}),
  ]);
  const found = buildLifecycleProposals(memories as Memory[], audits as AuditRecord[], now)
    .find((p) => p.proposal_id === proposalId);
  if (!found) {
    throw new Error('lifecycle_op：提案不存在或已失效（目标记忆版本/证据已变化，请重新 plan）');
  }
  return found;
}

function readApproval(raw: unknown): { subject: string; approved_at: number; proposal_hash: string; signature?: string } {
  if (typeof raw !== 'object' || raw === null) throw new Error('lifecycle_op(action=apply).approval 必填（由 action=approve 原样返回）');
  const a = raw as ApprovalInput;
  if (typeof a.subject !== 'string' || !a.subject.trim()) throw new Error('approval.subject 必填');
  if (typeof a.approved_at !== 'number' || !Number.isFinite(a.approved_at)) throw new Error('approval.approved_at 必填（毫秒时间戳）');
  if (typeof a.proposal_hash !== 'string' || !a.proposal_hash) throw new Error('approval.proposal_hash 必填');
  return {
    subject: a.subject, approved_at: a.approved_at, proposal_hash: a.proposal_hash,
    ...(typeof a.signature === 'string' && a.signature ? { signature: a.signature } : {}),
  };
}

export async function runLifecycleOpTool(
  storage: StorageBackend, args: Record<string, unknown>, acct: McpAccount, opts: LifecycleOpOptions = {},
): Promise<unknown> {
  const now = opts.now ?? (() => Date.now());
  const action = String(args.action ?? 'plan').trim();

  if (action === 'outbox') {
    // outbox 含全局治理意图；只允许管理员读取完整队列，避免受限令牌枚举其他项目。
    requireAdmin(acct, action);
    if (!opts.outbox) {
      return { action, available: false, reason: '未装配 outbox（服务端未注入 lifecycleOutboxFile）' };
    }
    return {
      action, available: true,
      summary: await opts.outbox.summary(),
      pending: (await opts.outbox.pending()).map((e) => ({
        outbox_id: e.outbox_id, proposal_id: e.proposal_id, mem_id: e.mem_id,
        action: e.action, attempts: e.attempts, created_at: e.created_at, reason: e.reason ?? null,
      })),
    };
  }

  if (action === 'plan') {
    const projectId = typeof args.project_id === 'string' ? args.project_id.trim() : '';
    if (projectId && !projectInScope(acct, projectId)) {
      throw new Error(`lifecycle_op.plan：当前令牌作用域不含项目 ${projectId}`);
    }
    const [allMemories, allAudits] = await Promise.all([
      storage.listMemories(projectId ? { project_id: projectId } : {}),
      storage.queryAudit({}),
    ]);
    const memories = allMemories.filter((m) => memoryInAccountScope(m, acct)
      && projectInScope(acct, m.project_id));
    const audits = allAudits.filter((a) => auditInAccountScope(a, acct));
    const proposals = buildLifecycleProposals(memories as Memory[], audits as AuditRecord[], now())
      .filter((p) => !projectId || p.project_id === projectId);
    return {
      action, project_id: projectId || null, dry_run: true, writes: 0,
      count: proposals.length,
      candidates: proposals.map((p) => ({
        proposal_id: p.proposal_id, mem_id: p.mem_id, project_id: p.project_id,
        stage: p.stage, action: p.action, risk: p.risk, reason: p.reason,
        target_version: p.target_version, target_content_hash: p.target_content_hash,
        proposed_patch: p.proposed_patch,
        evidence_count: p.evidence_event_ids.length,
      })),
    };
  }

  if (action !== 'approve' && action !== 'apply') {
    throw new Error(`lifecycle_op.action 非法：${action}（允许 plan / approve / apply / outbox）`);
  }
  requireAdmin(acct, action);
  const proposalId = typeof args.proposal_id === 'string' ? args.proposal_id.trim() : '';
  if (!proposalId) throw new Error('lifecycle_op.proposal_id 必填（来自 action=plan）');
  const projectId = typeof args.project_id === 'string' ? args.project_id : '';
  const proposal = await findProposal(storage, projectId, proposalId, now());

  // P2-6：审批密钥是「签名审批」承诺的前提。缺文件时既不冒充已签名，也不允许无签名执行，
  // 直接失败并点名配置（本机桌面装配总会传 keys/lifecycle-approval.key）。
  if (!opts.approvalKeyFile) {
    throw new Error('lifecycle_op：审批密钥未配置（lifecycleApprovalKeyFile），拒绝生成/执行未签名审批');
  }
  const key = await loadOrCreateApprovalKey(opts.approvalKeyFile);

  if (action === 'approve') {
    if (proposal.stage === 'blocked') throw new Error(`提案被阻断：${proposal.reason}（需先人工解除 locked/pinned）`);
    const subject = acct.user_id;
    const approvedAt = now();
    const sig = signApproval(proposal, subject, approvedAt, key);
    const approved = approveLifecycleProposal(proposal, subject, approvedAt, sig);
    return {
      action, signature_status: 'signed',
      proposal_id: proposal.proposal_id, mem_id: proposal.mem_id,
      target_version: proposal.target_version, proposed_patch: proposal.proposed_patch,
      approval: approved.approval,
      next: '把 approval 原样回传给 lifecycle_op(action=apply, proposal_id, approval)',
    };
  }

  // apply
  const approval = readApproval(args.approval);
  if (approval.subject !== acct.user_id) throw new Error('approval.subject 与当前令牌身份不一致（审批与执行必须同一主体）');
  if (!approval.signature) {
    return { action, status: 'blocked', reason: 'approval_signature_required' };
  }
  const approved = approveLifecycleProposal(proposal, approval.subject, approval.approved_at, {
    proposal_hash: approval.proposal_hash, signature: approval.signature,
  });
  const requestId = `req_${sha256hex(`${proposal.proposal_id}:${acct.user_id}:${approval.approved_at}`).slice(0, 32)}`;
  let outboxId: string | null = null;
  if (opts.outbox) {
    const enq = await opts.outbox.enqueue({
      proposal_id: proposal.proposal_id, mem_id: proposal.mem_id, project_id: proposal.project_id,
      action: proposal.action, request_id: requestId,
    });
    outboxId = enq.entry.outbox_id;
  }
  const result = await applyLifecycleProposal(storage, approved, acct.user_id, now(), {
    requireSignature: true,
    verifyApproval: (p: LifecycleProposal) => verifyApprovalSignature(p, key),
  });
  if (opts.outbox) {
    await opts.outbox.settle(proposal.proposal_id, result.status, result.status === 'applied' ? undefined : 'apply_returned_non_applied');
  }
  return {
    action, status: result.status, audit_request_id: result.audit_id, outbox_id: outboxId,
    proposal_id: proposal.proposal_id, mem_id: proposal.mem_id,
    version: result.memory ? { before: proposal.target_version, after: result.memory.version } : null,
    replayed: result.replayed === true,
  };
}