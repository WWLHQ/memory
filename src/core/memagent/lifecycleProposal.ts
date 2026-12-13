import { sha256hex } from './sync.ts';
import { projectFeedbackEvents } from './reflectionFeedback.ts';
import { negativeCandidatesFromAudits } from './autoFeedbackPolicy.ts';
import type { AuditRecord, Memory, StorageBackend } from './types.ts';
import type { ReflectionRecord } from './reflectionStore.ts';

export const LIFECYCLE_POLICY_VERSION = 'lifecycle-v1';
export const MIN_EXPLICIT_REJECT_RECALLS = 2;
export type LifecycleStage = 'observed' | 'candidate' | 'planned' | 'approved' | 'applied' | 'verified'
  | 'held' | 'blocked' | 'rolled_back';
/** §7.6 六类动作：refresh / supersede / revoke（派生记录）+ quarantine / merge / archive（源记忆）；
 *  trust_adjustment 为 v1 起就有的存量动作，保留不删（历史审计要能回读）。 */
export type LifecycleAction = 'trust_adjustment' | 'quarantine' | 'merge' | 'archive'
  | 'refresh' | 'supersede' | 'revoke';

export interface LifecycleProposal {
  proposal_id: string;
  policy_version: string;
  stage: LifecycleStage;
  action: LifecycleAction;
  project_id: string;
  mem_id: string;
  /** S3-3：派生记录目标（refresh/supersede/revoke）；null = 目标是源记忆（mem_id） */
  target_reflection_id: string | null;
  target_version: number;
  target_content_hash: string;
  reason: string;
  observed_at: number;
  evidence_event_ids: string[];
  risk: 'low' | 'high';
  proposed_patch: { confidence?: number; decay_class?: 'archived'; superseded_by?: string; merge_into?: string };
  approval: { subject: string; approved_at: number; proposal_hash?: string; signature?: string } | null;
}

export interface ReflectionLifecycleRecord {
  reflection_id: string;
  project_id: string;
  status: 'active' | 'stale_pending' | 'stale' | 'superseded' | 'revoked';
  evidence: Array<{ mem_id: string; content_hash: string }>;
}

/** S3-2：派生记录候选的输入。evidence 按 reflection_id 给证据行；取不到的记录如实缺失，不演算。 */
export interface ReflectionCandidateInput {
  records: ReflectionRecord[];
  evidence: Record<string, Array<{ mem_id: string; content_hash: string }>>;
}

/** §7.6 archive 前置：cold 且 90 天无引用 */
export const ARCHIVE_IDLE_DAYS = 90;
/** §7.6 revoke 触发之一：未决冲突超 7 天 */
export const REVOKE_CONFLICT_DAYS = 7;

function clampConfidence(value: number): number {
  return Math.min(1, Math.max(0.05, value));
}

/**
 * T5：审批签名覆盖的规范载荷哈希。
 * 只包含「提案内容 + 目标版本 + 动作 + 补丁 + 目标标识」，**不含** stage / approval ——
 * 否则审批一落盘哈希就变，签名无法自证。任何字段改动都必须让哈希变化。
 */
export function proposalHash(p: LifecycleProposal): string {
  return sha256hex(JSON.stringify({
    proposal_id: p.proposal_id,
    policy_version: p.policy_version,
    project_id: p.project_id,
    mem_id: p.mem_id,
    target_reflection_id: p.target_reflection_id,
    target_version: p.target_version,
    target_content_hash: p.target_content_hash,
    action: p.action,
    proposed_patch: p.proposed_patch,
  }));
}

interface MemoryCandidateContext {
  memory: Memory;
  hash: string;
  evidence: Array<{ event_id: string; recall_id: string }>;
  /** 引用审计里最近一次被召回/引用的时间；从未引用为 null */
  lastReferencedAt: number | null;
}

function memoryContexts(
  memories: Memory[], audits: AuditRecord[], now: number,
): Map<string, MemoryCandidateContext> {
  const allFeedback = projectFeedbackEvents(audits);
  const events = allFeedback.filter((e) => e.signal === 'explicit' && e.verdict === 'reject');
  // 反馈页的 ma._feedback 只写 memory_op；此前只读 reflection_feedback，导致页面 reject 永远进不了候选。
  // 没有 recall_id 的条目用 request_id 作为事件去重键，不伪造召回号。
  const memoryRejects = audits.filter((a) => a.action === 'memory_op'
    && a.detail?.op === 'reject' && typeof a.detail?.mem_id === 'string')
    .map((a) => ({
      event_id: a.request_id,
      mem_id: String(a.detail.mem_id),
      recall_id: typeof a.detail.recall_id === 'string' ? a.detail.recall_id : a.request_id,
    }));
  // 引用判定只看真实审计：recall 的 detail.mems 或 reflect 证据行提到该记忆都算「被引用过」
  const referencedAt = new Map<string, number>();
  for (const a of audits) {
    if (a.action !== 'recall' && a.action !== 'reflect') continue;
    const mems = Array.isArray(a.detail?.mems) ? (a.detail.mems as string[]) : [];
    const rows = Array.isArray(a.detail?.evidence_objects) ? (a.detail.evidence_objects as Array<{ mem_id?: string }>) : [];
    const ids = new Set([...mems, ...rows.map((r) => r?.mem_id).filter((v): v is string => typeof v === 'string')]);
    for (const id of ids) {
      const prev = referencedAt.get(id);
      if (prev === undefined || (typeof a.ts === 'number' && a.ts > prev)) {
        if (typeof a.ts === 'number') referencedAt.set(id, a.ts);
      }
    }
  }
  const map = new Map<string, MemoryCandidateContext>();
  for (const memory of memories) {
    if (memory.deleted) continue;
    const hash = sha256hex(memory.content);
    const evidence = [
      ...events.filter((e) => e.mem_id === memory.mem_id && e.target_version === memory.version && e.target_content_hash === hash)
        .map((e) => ({ event_id: e.event_id, recall_id: e.recall_id })),
      ...memoryRejects.filter((e) => e.mem_id === memory.mem_id).map((e) => ({ event_id: e.event_id, recall_id: e.recall_id })),
    ];
    map.set(memory.mem_id, { memory, hash, evidence, lastReferencedAt: referencedAt.get(memory.mem_id) ?? null });
  }
  void now;
  return map;
}

/** S3-2：派生记录候选演算（§7.6 前三行：refresh / supersede / revoke）。纯函数、零写入。 */
function buildReflectionCandidates(
  rc: ReflectionCandidateInput, ctx: Map<string, MemoryCandidateContext>, audits: AuditRecord[], now: number,
): LifecycleProposal[] {
  const out: LifecycleProposal[] = [];
  const feedback = projectFeedbackEvents(audits);
  const activeByTopic = new Map<string, ReflectionRecord[]>();
  for (const r of rc.records) {
    if (r.topic_key && r.status === 'active') {
      const list = activeByTopic.get(`${r.project_id}|${r.topic_key}`) ?? [];
      list.push(r);
      activeByTopic.set(`${r.project_id}|${r.topic_key}`, list);
    }
  }
  const evidenceDead = (r: ReflectionRecord): boolean => {
    const rows = rc.evidence[r.reflection_id] ?? [];
    if (rows.length === 0) return false; // 证据行读不到 ≠ 失效；不演算
    return rows.every((e) => {
      const m = ctx.get(e.mem_id)?.memory;
      return !m || m.deleted || ctx.get(e.mem_id)?.hash !== e.content_hash;
    });
  };
  const evidenceReadable = (r: ReflectionRecord): boolean => {
    const rows = rc.evidence[r.reflection_id] ?? [];
    if (rows.length === 0) return false;
    return rows.every((e) => {
      const m = ctx.get(e.mem_id)?.memory;
      return !!m && !m.deleted && ctx.get(e.mem_id)?.hash === e.content_hash;
    });
  };
  const rejectRecalls = (r: ReflectionRecord): Set<string> => new Set(
    feedback.filter((e) => e.reflection_id === r.reflection_id && e.verdict === 'reject' && e.signal === 'explicit')
      .map((e) => e.recall_id),
  );

  for (const r of rc.records) {
    if (r.status !== 'active' && r.status !== 'stale_pending') continue;
    const base = {
      policy_version: LIFECYCLE_POLICY_VERSION,
      project_id: r.project_id, mem_id: '', target_reflection_id: r.reflection_id,
      target_version: r.version, target_content_hash: r.content_hash, observed_at: now, approval: null,
    };
    const build = (
      action: LifecycleAction, risk: 'low' | 'high', reason: string,
      eventIds: string[], patch: LifecycleProposal['proposed_patch'] = {},
    ): LifecycleProposal => {
    const proposal: LifecycleProposal = {
      ...base, proposal_id: '', stage: 'candidate', action, risk, reason,
      evidence_event_ids: eventIds, proposed_patch: patch,
    };
    proposal.proposal_id = `prop_${sha256hex(proposalIdBase({
      policy_version: base.policy_version, project_id: base.project_id, mem_id: base.mem_id,
      target_reflection_id: base.target_reflection_id, target_version: base.target_version,
      target_content_hash: base.target_content_hash, evidence_event_ids: eventIds,
      action, proposed_patch: proposal.proposed_patch,
    })).slice(0, 32)}`;
    return proposal;
  };
    // refresh：stale_pending / 超 TTL / 同目标 ≥2 次显式拒绝；前置「源证据仍可读」
    if (r.status === 'stale_pending' && evidenceReadable(r)) {
      out.push(build('refresh', 'low', '记录已进入 stale_pending 且源证据仍可读，可复核激活（回滚=再次置回 stale_pending）', []));
    } else if (r.status === 'active' && r.expires_at !== null && now > r.expires_at && evidenceReadable(r)) {
      out.push(build('refresh', 'low', '已超过 TTL 且源证据仍可读，可复核续期（回滚=清除 last_verified_at）', []));
    } else if (r.status === 'active' && rejectRecalls(r).size >= MIN_EXPLICIT_REJECT_RECALLS && evidenceReadable(r)) {
      const ids = feedback.filter((e) => e.reflection_id === r.reflection_id && e.verdict === 'reject' && e.signal === 'explicit')
        .map((e) => e.event_id);
      out.push(build('refresh', 'low', `同一目标 ${rejectRecalls(r).size} 次显式拒绝且源证据仍可读，建议复核重 derivation`, ids));
    }
    // supersede：同 topic_key 有更新且证据不少于旧版的新 active 版本
    if (r.topic_key && r.status === 'active') {
      const newer = (activeByTopic.get(`${r.project_id}|${r.topic_key}`) ?? [])
        .filter((o) => o.reflection_id !== r.reflection_id && o.version > r.version
          && (rc.evidence[o.reflection_id]?.length ?? 0) >= (rc.evidence[r.reflection_id]?.length ?? 0))
        .sort((a, b) => b.version - a.version)[0];
      if (newer) {
        out.push(build('supersede', 'low',
          `同主题存在更新版本 ${newer.reflection_id}（v${newer.version}）且证据不少于本版（历史保留，不删除）`,
          [], { superseded_by: newer.reflection_id }));
      }
    }
    // revoke：全部证据失效 或 未决冲突超 7 天；高风险、需人工审批
    if (r.status === 'active') {
      if (evidenceDead(r)) {
        out.push(build('revoke', 'high', '全部源证据已失效（被删或内容已变），保留审计并撤销该记录', []));
      } else if ((r.conflicts ?? []).some((c) => c.resolution === 'unresolved') && now - r.updated_at > REVOKE_CONFLICT_DAYS * 24 * 3600 * 1000) {
        out.push(build('revoke', 'high', '未决冲突超过 7 天未复核，建议撤销（历史保留）', []));
      }
    }
  }
  return out;
}

/** proposal_id 的哈希基底：与 v1 同口径（不含 observed_at / approval，跨调用稳定），
 *  只新增 target_reflection_id（派生记录目标必须参与寻址）。 */
function proposalIdBase(p: Pick<LifecycleProposal, 'policy_version' | 'project_id' | 'mem_id' | 'target_reflection_id'
  | 'target_version' | 'target_content_hash' | 'evidence_event_ids' | 'action' | 'proposed_patch'>): string {
  return JSON.stringify({
    policy_version: p.policy_version, project_id: p.project_id, mem_id: p.mem_id,
    target_reflection_id: p.target_reflection_id, target_version: p.target_version,
    target_content_hash: p.target_content_hash, evidence_event_ids: p.evidence_event_ids,
    action: p.action, proposed_patch: p.proposed_patch,
  });
}

export function buildLifecycleProposals(
  memories: Memory[], audits: AuditRecord[], now: number,
  /** S3-2：传入派生记录才演算 refresh/supersede/revoke；缺省只出源记忆候选（与 v1 行为一致） */
  reflections?: ReflectionCandidateInput,
): LifecycleProposal[] {
  const ctx = memoryContexts(memories, audits, now);
  const out: LifecycleProposal[] = [];
  const makeMemoryProposal = (
    c: MemoryCandidateContext, action: LifecycleAction, risk: 'low' | 'high', reason: string,
    patch: LifecycleProposal['proposed_patch'], stage: LifecycleStage = 'candidate',
  ): LifecycleProposal => {
    const base = {
      policy_version: LIFECYCLE_POLICY_VERSION,
      project_id: c.memory.project_id, mem_id: c.memory.mem_id, target_reflection_id: null,
      target_version: c.memory.version, target_content_hash: c.hash,
      evidence_event_ids: c.evidence.map((e) => e.event_id), observed_at: now, approval: null,
    };
    const proposal: LifecycleProposal = {
      ...base, proposal_id: '', stage, action, risk, reason, proposed_patch: patch,
    };
    proposal.proposal_id = `prop_${sha256hex(proposalIdBase({ ...base, action: proposal.action, proposed_patch: proposal.proposed_patch })).slice(0, 32)}`;
    return proposal;
  };
  for (const c of ctx.values()) {
    const distinctRecalls = new Set(c.evidence.map((e) => e.recall_id)).size;
    const protectedMemory = c.memory.locked || c.memory.pinned;
    // §7.6 archive：cold 且 90 天无引用（引用看真实审计；从未引用按「无引用」计）。
    // 注意：archive 不依赖拒绝反馈，必须在 `enough` 判定之前演算，否则冷记忆永远进不了候选。
    const idle = c.lastReferencedAt === null || now - c.lastReferencedAt > ARCHIVE_IDLE_DAYS * 24 * 3600 * 1000;
    if (!protectedMemory && c.memory.decay_class === 'cold' && idle) {
      out.push(makeMemoryProposal(c, 'archive', 'high',
        c.lastReferencedAt === null ? 'cold 且从未被引用（审计无记录），可归档（可恢复）'
          : `cold 且 ${Math.floor((now - c.lastReferencedAt) / (24 * 3600 * 1000))} 天无引用，可归档（可恢复）`,
        { decay_class: 'archived' }));
    }
    const enough = distinctRecalls >= MIN_EXPLICIT_REJECT_RECALLS;
    if (!enough) continue;
    const confidence = c.memory.confidence ?? 0.5;
    if (protectedMemory) {
      out.push(makeMemoryProposal(c, 'trust_adjustment', 'low', '受保护：需先人工解除', { confidence: clampConfidence(confidence - 0.05) }, 'blocked'));
    } else if (confidence < 0.4) {
      // §7.6 quarantine：≥2 次跨召回显式 reject 且 confidence < 0.4
      out.push(makeMemoryProposal(c, 'quarantine', 'low', `${distinctRecalls} 条显式拒绝且 confidence ${confidence.toFixed(2)} < 0.4，隔离归档（可恢复）`, { decay_class: 'archived' }));
    } else {
      out.push(makeMemoryProposal(c, 'trust_adjustment', 'low', `${distinctRecalls} 条显式拒绝`, { confidence: clampConfidence(confidence - 0.05) }));
    }
  }
  // §7.6 merge：既有去重分超阈值。当前账本没有独立去重分字段，唯一可核的「满分重复」= 同项目内
  // 另一条未删记忆正文哈希完全一致（score 1.0）；不拿相似度近似冒充去重分。
  const byHash = new Map<string, Memory>();
  for (const c of ctx.values()) {
    const key = `${c.memory.project_id}|${c.hash}`;
    const first = byHash.get(key);
    if (!first) { byHash.set(key, c.memory); continue; }
    const keep = first.created_at <= c.memory.created_at ? first : c.memory;
    const drop = keep === first ? c.memory : first;
    if (drop.locked || drop.pinned) continue;
    out.push(makeMemoryProposal(ctx.get(drop.mem_id)!, 'merge', 'high',
      `与 ${keep.mem_id} 正文完全一致（去重分 1.0），合并指向后者并保留原文`, { merge_into: keep.mem_id }));
  }
  if (reflections) out.push(...buildReflectionCandidates(reflections, ctx, audits, now));
  // 2026-12-13（P2）：自动回显反馈净负（score ≤ -3 且含强负信号）→ 生命周期候选。
  // 只出候选、不改任何记忆；受保护记忆标 blocked，仍需人工审批才执行（与显式拒绝候选同一条流水线）。
  const seenMem = new Set(out.map((p) => p.mem_id).filter((id) => id !== ''));
  for (const neg of negativeCandidatesFromAudits(audits)) {
    const c = ctx.get(neg.mem_id);
    if (!c || seenMem.has(neg.mem_id)) continue;
    const confidence = c.memory.confidence ?? 0.5;
    if (c.memory.locked || c.memory.pinned) {
      out.push(makeMemoryProposal(c, 'trust_adjustment', 'low',
        `自动回显反馈净负（score ${neg.score}）：受保护记忆需先人工解除`, { confidence: clampConfidence(confidence - 0.05) }, 'blocked'));
    } else {
      out.push(makeMemoryProposal(c, 'trust_adjustment', 'low',
        `自动回显反馈净负（score ${neg.score}，召回 ${neg.recall_id}）：仅候选，需人工审批`, { confidence: clampConfidence(confidence - 0.05) }));
    }
    seenMem.add(neg.mem_id);
  }
  return out;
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

/** S3-3：refresh 前置「源证据仍可读」在执行时再次核验（审批后证据可能又变了）。 */
async function reflectionEvidenceReadable(
  storage: StorageBackend, proposal: LifecycleProposal,
): Promise<{ ok: boolean; rows: Array<{ mem_id: string; content_hash: string }> }> {
  const store = storage.reflections;
  if (!store) return { ok: false, rows: [] };
  const rows = await store.listReflectionEvidence(proposal.target_reflection_id!, proposal.target_version);
  if (rows.length === 0) return { ok: false, rows };
  for (const row of rows) {
    const m = await storage.getMemory(row.mem_id);
    if (!m || m.deleted || sha256hex(m.content) !== row.content_hash) return { ok: false, rows };
  }
  return { ok: true, rows };
}

async function applyReflectionAction(
  storage: StorageBackend, proposal: LifecycleProposal, actor: string, now: number,
  fail: (status: ApplyLifecycleResult['status'], reason: string) => Promise<ApplyLifecycleResult>,
  requestId: string,
): Promise<ApplyLifecycleResult> {
  const store = storage.reflections;
  if (!store) return fail('blocked', 'reflection_store_not_available');
  const current = await store.getReflection(proposal.target_reflection_id!);
  if (!current || current.version !== proposal.target_version || current.content_hash !== proposal.target_content_hash) {
    return fail('conflict', 'target_version_changed');
  }
  const cas = (status: Parameters<typeof store.setReflectionStatus>[1], from: ReflectionRecord['status'],
    extra: { verified_at?: number; superseded_by?: string } = {}) =>
    store.setReflectionStatus(proposal.target_reflection_id!, status, { now, from, ...extra });
  let after: ReflectionRecord['status'];
  if (proposal.action === 'refresh') {
    // 目标状态漂移 = CAS 冲突（审批针对的是 stale_pending 快照）；缺证据才是 blocked
    if (current.status !== 'stale_pending') return fail('conflict', 'refresh_target_status_changed');
    if (!(await reflectionEvidenceReadable(storage, proposal)).ok) return fail('blocked', 'evidence_unreadable');
    if (!await cas('active', 'stale_pending', { verified_at: now })) return fail('conflict', 'cas_failed');
    after = 'active';
  } else if (proposal.action === 'supersede') {
    const nextId = proposal.proposed_patch.superseded_by;
    if (typeof nextId !== 'string' || !nextId) return fail('blocked', 'superseded_by_required');
    const next = await store.getReflection(nextId);
    if (!next || next.status !== 'active') return fail('blocked', 'superseded_by_invalid');
    if (current.status !== 'active') return fail('conflict', 'supersede_target_status_changed');
    if (!await cas('superseded', 'active', { superseded_by: nextId })) return fail('conflict', 'cas_failed');
    after = 'superseded';
  } else if (proposal.action === 'revoke') {
    if (current.status !== 'active' && current.status !== 'stale_pending' && current.status !== 'stale') {
      return fail('conflict', 'revoke_target_status_changed');
    }
    if (!await cas('revoked', current.status)) return fail('conflict', 'cas_failed');
    after = 'revoked';
  } else {
    return fail('blocked', 'unsupported_reflection_action');
  }
  try {
    await storage.appendAudit({ request_id: requestId, action: 'lifecycle_op', ts: now, project_id: proposal.project_id,
      detail: { proposal, actor, status: 'applied', target: 'reflection',
        before_status: current.status, after_status: after } });
  } catch (error) {
    // 状态迁移已发生但审计没落上：如实回写并标注 rolled_back（状态机允许 stale_pending/active 互转的只有 refresh）
    const restored = proposal.action === 'refresh'
      ? await store.setReflectionStatus(proposal.target_reflection_id!, 'stale_pending', { now, from: 'active' })
      : false;
    await storage.appendAudit({ request_id: requestId, action: 'lifecycle_op', ts: now, project_id: proposal.project_id,
      detail: { proposal, actor, status: restored ? 'rolled_back' : 'blocked', reason: 'audit_append_failed',
        rollback_restored: restored, error: String(error) } }).catch(() => undefined);
    return { status: restored ? 'rolled_back' : 'blocked', audit_id: requestId };
  }
  return { status: 'applied', audit_id: requestId };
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
    return { status: 'applied', audit_id: requestId,
      memory: proposal.target_reflection_id ? undefined : (await storage.getMemory(proposal.mem_id)) ?? undefined,
      replayed: true };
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
  // S3-3：派生记录动作走 reflections 端口（状态机 CAS），不碰源记忆
  if (proposal.target_reflection_id) {
    return applyReflectionAction(storage, proposal, actor, now, fail, requestId);
  }
  if (!storage.compareAndSwapMemory) return fail('blocked', 'cas_not_supported');
  const current = await storage.getMemory(proposal.mem_id);
  if (!current || current.version !== proposal.target_version || sha256hex(current.content) !== proposal.target_content_hash) {
    return await replay() ?? fail('conflict', 'target_version_changed');
  }
  if (current.locked || current.pinned) return fail('blocked', 'protected_memory');
  if (proposal.action !== 'trust_adjustment' && proposal.action !== 'quarantine'
    && proposal.action !== 'archive' && proposal.action !== 'merge') return fail('blocked', 'unsupported_action');
  const next: Memory = {
    ...current, version: current.version + 1, updated_at: now,
    ...(proposal.action === 'trust_adjustment' && typeof proposal.proposed_patch.confidence === 'number'
      ? { confidence: clampConfidence(proposal.proposed_patch.confidence) } : {}),
    ...(proposal.action === 'quarantine' || proposal.action === 'archive' ? { decay_class: 'archived' as const } : {}),
    ...(proposal.action === 'merge' && typeof proposal.proposed_patch.merge_into === 'string'
      ? { merged_into: proposal.proposed_patch.merge_into } : {}),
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
