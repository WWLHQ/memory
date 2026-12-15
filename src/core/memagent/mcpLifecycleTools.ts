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
import { classifyProject, isAdmin, projectInScope } from './mcpAuth.ts';
import type { McpAccount } from './mcpAuth.ts';
import { auditInAccountScope, memoryInAccountScope } from './mcpAuth.ts';
import {
  approveLifecycleProposal, applyLifecycleProposal, buildLifecycleProposals,
  type LifecycleProposal,
} from './lifecycleProposal.ts';
import { loadOrCreateApprovalKey, signApproval, verifyApprovalSignature } from './lifecycleApproval.ts';
import { undoAutoAction } from './lifecycleAuto.ts';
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

/** S3-6 角色矩阵：member 可建议（plan），审批/执行 = admin 或私有项目 owner（G05.2 同口径）。
 *  单一判据，approve 与 apply 共用；项目未登记 fail-closed。 */
async function requireApprover(storage: StorageBackend, acct: McpAccount, proposal: LifecycleProposal, action: string): Promise<void> {
  if (isAdmin(acct)) return;
  const project = await storage.getProject(proposal.project_id);
  if (project?.kind === 'user' && project.owner_user_id === acct.user_id) return;
  throw new Error(
    project?.kind === 'user'
      ? `lifecycle_op(action=${action})：私有项目 ${proposal.project_id} 的 owner 不是当前用户，拒绝审批`
      : `lifecycle_op(action=${action})：仅管理员或私有项目 owner 可审批（${proposal.project_id} 非当前用户私有池）`,
  );
}

/** S3-3：plan/approve/apply 都要能看见派生记录候选——从派生库读记录与证据行，读不到如实缺省。 */
async function loadReflectionCandidates(storage: StorageBackend, projectId: string) {
  const store = storage.reflections;
  if (!store) return undefined;
  try {
    const records = await store.listReflections(projectId ? { project_id: projectId } : {});
    const evidence: Record<string, Array<{ mem_id: string; content_hash: string }>> = {};
    for (const r of records.slice(0, 200)) {
      const rows = await store.listReflectionEvidence(r.reflection_id);
      evidence[r.reflection_id] = rows.map((e) => ({ mem_id: e.mem_id, content_hash: e.content_hash }));
    }
    return { records, evidence };
  } catch {
    return undefined; // 读失败 ≠ 没有候选；宁可少列也不编造
  }
}

async function findProposal(
  storage: StorageBackend, projectId: string, proposalId: string, now: number,
): Promise<LifecycleProposal> {
  const [memories, audits, reflections] = await Promise.all([
    storage.listMemories(projectId ? { project_id: projectId } : {}),
    storage.queryAudit({}),
    loadReflectionCandidates(storage, projectId),
  ]);
  const found = buildLifecycleProposals(memories as Memory[], audits as AuditRecord[], now, reflections)
    .find((p) => p.proposal_id === proposalId);
  if (!found) {
    throw new Error('lifecycle_op：提案不存在或已失效（目标记忆/记录版本或证据已变化，请重新 plan）');
  }
  return found;
}

/** S3-3：apply 专用——重新演算找不到提案时（目标状态已迁移 / 证据已变 / 已执行过），
 *  从 lifecycle_op 审计里找回该提案的最近载荷重建；签名与 CAS 门禁照常判定，不降级放行。
 *  已 applied 的直接回提案（applyLifecycleProposal 的 replay 判定按同 request_id 命中）。 */
async function findProposalForApply(
  storage: StorageBackend, projectId: string, proposalId: string, now: number,
): Promise<LifecycleProposal> {
  try {
    return await findProposal(storage, projectId, proposalId, now);
  } catch (error) {
    const rows = (await storage.queryAudit({ action: 'lifecycle_op' }))
      .filter((r) => (r.detail?.proposal as LifecycleProposal | undefined)?.proposal_id === proposalId)
      .sort((a, b) => b.ts - a.ts);
    const applied = rows.find((r) => r.detail?.status === 'applied');
    if (applied) return applied.detail.proposal as LifecycleProposal;
    const latest = rows.find((r) => r.detail?.status === 'approved_intent' || r.detail?.status === 'blocked' || r.detail?.status === 'conflict');
    if (latest) return latest.detail.proposal as LifecycleProposal;
    throw error;
  }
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
    // 2026-12-13 用户口径：「生效 / 回滚 / 待重试」是只读治理统计，所有人可读（不再限管理员）。
    // 仍保留一条边界：跨项目记忆编号不外泄——非管理员只拿计数/动作/尝试次数，mem_id 置空，
    // 避免用受限令牌按条枚举别的项目。
    if (!opts.outbox) {
      return { action, available: false, reason: '未装配 outbox（服务端未注入 lifecycleOutboxFile）' };
    }
    const isAdmin = Boolean(acct.is_admin);
    return {
      action, available: true,
      summary: await opts.outbox.summary(),
      pending: (await opts.outbox.pending()).map((e) => ({
        outbox_id: e.outbox_id, proposal_id: e.proposal_id, mem_id: isAdmin ? e.mem_id : null,
        action: e.action, attempts: e.attempts, created_at: e.created_at, reason: e.reason ?? null,
      })),
    };
  }

  if (action === 'undo') {
    // ECHO-LOOP v2（E4）§6.1 出口：撤销一次自动动作。仅管理员——自动层不是用户，
    // 撤销等于「替用户否决 system:auto」，权限必须高于自动层本身。
    if (!isAdmin(acct)) {
      throw new Error('lifecycle_op(action=undo)：仅管理员可撤销自动动作（system:auto 的变更）');
    }
    const proposalId = typeof args.proposal_id === 'string' ? args.proposal_id.trim() : '';
    if (!proposalId) throw new Error('lifecycle_op(action=undo).proposal_id 必填（来自 echo_action 审计的 proposal_id）');
    const result = await undoAutoAction(storage, proposalId, now(), { actor: acct.user_id });
    return { action, ...result };
  }

  if (action === 'plan') {
    const projectId = typeof args.project_id === 'string' ? args.project_id.trim() : '';
    if (projectId && !projectInScope(acct, projectId)) {
      throw new Error(`lifecycle_op.plan：当前令牌作用域不含项目 ${projectId}（只想看全部可读候选请省略 project_id）`);
    }
    const [allMemories, allAudits, reflections] = await Promise.all([
      storage.listMemories(projectId ? { project_id: projectId } : {}),
      storage.queryAudit({}),
      loadReflectionCandidates(storage, projectId),
    ]);
    // F2（2026-12-08）：plan 是零写入演算，读口径只保留「租户边界 + 他人私有池隔离」，
    // 不再用令牌 scope_project_ids 过滤 general 池。成员令牌默认 scope 只有
    // P-shared / P-<自己>，会把本机主项目（P1）的候选静默清成 0，页面看起来「数据没接通」。
    // 写路径（approve/apply）的作用域门禁在下方 projectInScope 判定，一行未改。
    const memories = allMemories.filter((m) => memoryInAccountScope(m, acct)
      && (classifyProject(m.project_id) !== 'user' || projectInScope(acct, m.project_id)));
    const filteredByScope = allMemories.length - memories.length;
    // S3-6：候选证据的可见性按「被引用的记忆」判定，不按反馈人——
    // 管理员/他人对成员自有记忆的显式拒绝，是 owner 做治理决策的必要证据。
    // 放宽仅限本 plan 演算：引用了作用域外记忆的行仍然不可见。
    const scopeMemIds = new Set(memories.map((m) => m.mem_id));
    const refsScopeMemoryOnly = (a: AuditRecord): boolean => {
      const d = (a.detail ?? {}) as Record<string, unknown>;
      const event = typeof d.event === 'object' && d.event !== null ? (d.event as { mem_id?: unknown }) : null;
      const rows = Array.isArray(d.evidence_objects) ? (d.evidence_objects as Array<{ mem_id?: unknown }>) : [];
      const ids = [d.mem_id, event?.mem_id, ...rows.map((r) => r?.mem_id),
        ...(Array.isArray(d.mems) ? (d.mems as unknown[]) : [])]
        .filter((v): v is string => typeof v === 'string' && v.length > 0);
      return ids.length > 0 && ids.every((id) => scopeMemIds.has(id));
    };
    const audits = allAudits.filter((a) => auditInAccountScope(a, acct) || refsScopeMemoryOnly(a));
    const proposals = buildLifecycleProposals(memories as Memory[], audits as AuditRecord[], now(), reflections)
      .filter((p) => !projectId || p.project_id === projectId)
      // 成员只看得到自己作用域内的提案（私有池 + 共享）；派生记录候选按项目归属过滤
      .filter((p) => p.target_reflection_id === null || projectInScope(acct, p.project_id));
    return {
      action, project_id: projectId || null, dry_run: true, writes: 0,
      count: proposals.length,
      /** F2：被租户/私有池边界挡掉的记忆行数——候选为 0 时能区分「真的没有」与「作用域过滤掉了」 */
      filtered_by_scope: filteredByScope,
      scope_rule: isAdmin(acct) ? 'admin_all' : 'tenant',
      candidates: proposals.map((p) => ({
        proposal_id: p.proposal_id, mem_id: p.mem_id || null, project_id: p.project_id,
        target_reflection_id: p.target_reflection_id,
        stage: p.stage, action: p.action, risk: p.risk, reason: p.reason,
        target_version: p.target_version, target_content_hash: p.target_content_hash,
        proposed_patch: p.proposed_patch,
        evidence_count: p.evidence_event_ids.length,
      })),
    };
  }

  if (action !== 'approve' && action !== 'apply') {
    throw new Error(`lifecycle_op.action 非法：${action}（允许 plan / approve / apply / undo / outbox）`);
  }
  const proposalId = typeof args.proposal_id === 'string' ? args.proposal_id.trim() : '';
  if (!proposalId) throw new Error('lifecycle_op.proposal_id 必填（来自 action=plan）');
  const projectId = typeof args.project_id === 'string' ? args.project_id : '';
  let proposal: LifecycleProposal;
  try {
    proposal = action === 'apply'
      ? await findProposalForApply(storage, projectId, proposalId, now())
      : await findProposal(storage, projectId, proposalId, now());
  } catch (error) {
    // apply 专用重放口：提案执行后状态已迁移（如 refresh 后 stale_pending→active），
    // 重新演算不再出候选——此时按「同提案 + 同主体」的已生效审计判重放，不挡恢复路径。
    if (action !== 'apply') throw error;
    const replayRequestId = `req_${sha256hex(proposalId + acct.user_id).slice(0, 32)}`;
    const previous = await storage.queryAudit({ request_id: replayRequestId, action: 'lifecycle_op' });
    const appliedRow = previous.find((row) => row.detail?.status === 'applied');
    if (!appliedRow) throw error;
    if (opts.outbox) await opts.outbox.settle(proposalId, 'applied');
    return {
      action, status: 'applied', audit_request_id: replayRequestId,
      proposal_id: proposalId,
      mem_id: (appliedRow.detail?.proposal as LifecycleProposal | undefined)?.mem_id ?? null,
      version: null, replayed: true,
    };
  }
  // S3-6：作用域门禁先拦（比 owner 判定更早、不泄露归属细节，见 mcpLifecycleTools.test S3-6）
  if (!projectInScope(acct, proposal.project_id)) {
    throw new Error(`lifecycle_op(action=${action})：当前令牌作用域不含项目 ${proposal.project_id}`);
  }
  // 审批/执行 = admin 或私有项目 owner；越权显式拒绝，不静默降级
  await requireApprover(storage, acct, proposal, action);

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
    // S3-3：审批意图落审计（含完整提案载荷）——apply 在目标状态迁移后仍能按载荷重建并诚实判定 CAS，
    // 而不是因「重新演算不出候选」把已签名审批变成废纸。仍不改记忆、不动 outbox。
    await storage.appendAudit({
      request_id: `req_${sha256hex(`approve:${proposal.proposal_id}:${subject}`).slice(0, 32)}`,
      action: 'lifecycle_op', ts: approvedAt, project_id: proposal.project_id,
      detail: { proposal, actor: subject, status: 'approved_intent' },
    });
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