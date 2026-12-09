// S2-3（2026-12-08）：Reflect 写回协调器（规格 G04.2 / §11 S2-3）。
//
// 只做一件事：把一条「已通过 S2-1 门槛校验、拿到 S2-2 审批凭证」的提案，
// 原子写回 reflections（+ 版本 + 证据 + 链接），并落幂等账本。纯协调，不碰 L0 锁
//（S2-5 才处理「同时改源记忆才探锁」——纯派生写回零探锁）。
//
// 三条纪律（测试钉住）：
// 1) 失败零半条：saveReflection 抛错 → 补偿 unclaimApproval（释放占用）→ 抛 ReflectError，
//    绝不留下「已消费却没写库」的孤儿审批；
// 2) 重放同结果：同幂等键先查账本，命中直接返回首次结果（replayed=true），零新增；
// 3) 审批五类拒绝任一命中 → 零写入，返回对应错误码，不烧掉审批。
//
// 原子性说明：SQLite 后端的 saveReflection 内部已 `BEGIN IMMEDIATE` 落整包（同事务），
// claim 与 saveReflection 之间靠「claim 成功才写 + 写失败补偿释放」保证消费与写回绑定；
// 幂等账本 recordWrite 用 ON CONFLICT DO NOTHING 保首次结果。
import { sha256hex } from './sync.ts';
import { ReflectError } from './reflectTypes.ts';
import type { StorageBackend } from './types.ts';
import { buildReflectionProposal, reflectionProposalHash, type ReflectionProposal } from './reflectionProposal.ts';
import { judgeReflectApproval, signReflectApproval, type ReflectApprovalRecord, type ReflectApprovalStore } from './reflectionApproval.ts';
import type {
  ReflectRunRecord, ReflectionBundle, ReflectionEvidenceRecord, ReflectionLinkRecord,
  ReflectionRecord, ReflectionVersionRecord,
} from './reflectionStore.ts';

export type ReflectWritebackCode =
  | 'WRITEBACK_STORE_MISSING'   // 后端无审批端口（InMemory 未装配等）→ 降级零写入
  | 'WRITEBACK_FORBIDDEN'       // 越权（跨项目 / 他人审批）
  | 'APPROVAL_INCOMPLETE'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_CONSUMED'
  | 'PROPOSAL_HASH_MISMATCH'
  | 'APPROVAL_SIGNATURE_INVALID'
  | 'APPROVAL_FORBIDDEN'
  | 'WRITEBACK_SAVE_FAILED';    // saveReflection 抛错（已补偿释放 claim）

export type ReflectWritebackVerdict =
  | { ok: true; reflection_id: string; replayed: boolean; approval_id: string }
  | { ok: false; code: ReflectWritebackCode; reason: string };

/** 幂等键（规格 G05.5）：审批 + 载荷 + 目标三合一；同键重放零新增，不同载荷冲突 */
export function writebackIdemKey(approval_id: string, proposal_hash: string, target_reflection_id: string): string {
  return `${approval_id}:${proposal_hash}:${target_reflection_id}`;
}

/** 从源 run 派生稳定目标 id（不给 target_reflection_id 时的兜底，保证同提案重放同一目标） */
export function deriveReflectionId(proposal: ReflectionProposal): string {
  return `refl_${reflectionProposalHash(proposal).slice(0, 16)}`;
}

export interface PersistReflectionOptions {
  storage: StorageBackend;
  proposal: ReflectionProposal;
  /** 审批主体（与签发时一致，agent:… / user:…）；也是版本行 actor */
  subject: string;
  /** HMAC 密钥（与签发同一把；本仓库主进程 loadOrCreateApprovalKey 提供） */
  approvalKey: string;
  now: number;
  /** 审批凭证（persist_observation 必填） */
  approval_id: string;
  /** 目标 reflection_id；缺省由 deriveReflectionId 派生 */
  target_reflection_id?: string;
}

/** F4（2026-12-09）：派生反思的 TTL。observation 90 天、mental_model 180 天；
 * 只在写回时写入真实 expires_at，到期由 lifecycleProposal 的 refresh 规则接住（不静默删除）。 */
export const REFLECTION_TTL_DAYS: Record<ReflectionRecord['kind'], number> = {
  observation: 90,
  mental_model: 180,
  insight: 180,
  decision: 180,
  pitfall: 90,
  note: 30,
};
const DAY_MS = 24 * 60 * 60 * 1000;

/** 组装写回用的 ReflectionBundle（证据落 excerpt_hash，主表落 content_hash，版本/链接同包） */
export function buildWritebackBundle(proposal: ReflectionProposal, reflection_id: string, subject: string, now: number): ReflectionBundle {
  const reflection: ReflectionRecord = {
    reflection_id,
    project_id: proposal.project_id,
    kind: proposal.kind,
    status: 'active',
    title: proposal.title,
    content: proposal.content,
    scope: proposal.scope,
    topic_key: proposal.topic_key,
    conclusions: proposal.conclusions,
    uncertainties: proposal.uncertainties,
    conflicts: proposal.conflicts,
    source_run_id: proposal.source_run_id,
    model: proposal.model,
    prompt_version: proposal.prompt_version,
    policy_version: proposal.policy_version,
    version: 1,
    content_hash: sha256hex(proposal.content),
    superseded_by: null,
    expires_at: now + REFLECTION_TTL_DAYS[proposal.kind] * DAY_MS,
    last_verified_at: null,
    created_at: now,
    updated_at: now,
  };
  const version: ReflectionVersionRecord = {
    reflection_id,
    version: 1,
    content: proposal.content,
    content_hash: reflection.content_hash,
    status: 'active',
    actor: subject,
    reason: 'reflect_writeback',
    created_at: now,
  };
  const evidence: ReflectionEvidenceRecord[] = proposal.evidence.map((e) => ({
    reflection_id,
    version: 1,
    ref: e.ref,
    mem_id: e.mem_id,
    layer: e.layer,
    mem_version: e.mem_version,
    content_hash: e.content_hash,
    excerpt_hash: sha256hex(e.excerpt),
    score: e.score,
    recall_request_id: e.recall_request_id,
  }));
  const links: ReflectionLinkRecord[] = [];
  return { reflection, version, evidence, links };
}

/**
 * 原子写回（persist_observation）。返回 ok=true 带 replayed（重放零新增）或首次写入；
 * 五类拒绝与缺端口返回 ok=false 对应错误码；saveReflection 抛错 → 补偿释放 claim 后抛 ReflectError。
 */
export async function persistReflection(
  opts: PersistReflectionOptions,
): Promise<ReflectWritebackVerdict> {
  const { storage, proposal, subject, approvalKey, now, approval_id } = opts;
  const approvals: ReflectApprovalStore | undefined = storage.reflectApprovals;
  if (!approvals) {
    return { ok: false, code: 'WRITEBACK_STORE_MISSING', reason: '该存储后端未装配写回审批端口，零写入（不假装已审批）' };
  }
  // 无派生知识库 = 无处落 reflections，同样零写入（不拿缺库当成功）；
  // 捕获局部常量，让「非 undefined」在后续多个 await 之后仍被 TS 收窄保留
  const derivedStore = storage.reflections;
  if (!derivedStore) {
    return { ok: false, code: 'WRITEBACK_STORE_MISSING', reason: '该存储后端未装配派生知识端口，写回无处落库，零写入' };
  }
  const hash = reflectionProposalHash(proposal);
  const target_reflection_id = opts.target_reflection_id ?? deriveReflectionId(proposal);
  const idemKey = writebackIdemKey(approval_id, hash, target_reflection_id);

  // 幂等优先：同键重放直接返回首次结果，零新增（规格 G05.5）
  const replay = await approvals.getWriteResult(idemKey);
  if (replay) {
    return { ok: true, reflection_id: replay.reflection_id ?? target_reflection_id, replayed: true, approval_id };
  }

  // 五类判定（纯判定，未落库）；缺审批 / 改载荷 / 越权 / 过期 / 已消费 在此拦
  const record = await approvals.getApproval(approval_id);
  const verdict = judgeReflectApproval(record, hash, { project_id: proposal.project_id, subject }, now, approvalKey);
  if (!verdict.ok) {
    return { ok: false, code: verdict.code, reason: verdict.reason };
  }

  // 原子占用：并发只有一个赢家；输了（已被别人消费）→ 如实返回已消费，不写
  const claimed = await approvals.claimApproval(approval_id, subject, now);
  if (!claimed) {
    return { ok: false, code: 'APPROVAL_CONSUMED', reason: '审批已被并发消费，本次未占用' };
  }

  // 原子写库（SQLite 内部单事务落整包）。失败 → 补偿释放占用，绝不留孤儿审批。
  const bundle = buildWritebackBundle(proposal, target_reflection_id, subject, now);
  try {
    await derivedStore.saveReflection(bundle);
  } catch (err) {
    await approvals.unclaimApproval(approval_id, subject, now);
    throw new ReflectError('WRITEBACK_SAVE_FAILED', `写回落库失败，已释放审批占用：${(err as Error).message}`, {
      approval_id, reflection_id: target_reflection_id,
    });
  }

  // 记幂等账本（同键已存在不覆盖，保首次结果）
  await approvals.recordWrite({
    idem_key: idemKey,
    approval_id,
    reflection_id: target_reflection_id,
    request_id: proposal.source_run_id,
    result_json: JSON.stringify({ reflection_id: target_reflection_id, proposal_id: proposal.proposal_id, written_at: now }),
    created_at: now,
  });
  return { ok: true, reflection_id: target_reflection_id, replayed: false, approval_id };
}

// ─────────────────────────────────────────────────────────────────────────────
// S2-4（2026-12-08）：审批签发（页面「审批」区，规格 G05.2 / G15）。
//
// 只从「已落盘的真实运行记录」重建提案并签发凭证——签发方拿不到未运行的提案，
// 也拿不到未通过门槛的内容（提案门槛在 S2-1 生成时已过，这里按同一口径重建）。
// 签发是**人类会话**动作：角色/越权判定由调用方（IPC 层）按「共享项目 admin / 私有
// 项目 owner」先校，本函数只负责重建 + 签名 + 落审批库 + 留审计。
//
// 纪律：运行记录缺失 / 审批端口缺失 → 如实返回 not_found / store_missing，零签发；
// 重建提案不通过门槛 → 返回该拒绝码，不签发凑数凭证。
// ─────────────────────────────────────────────────────────────────────────────

export type ReflectApprovalIssueVerdict =
  | { ok: true; approval: ReflectApprovalRecord; proposal: ReflectionProposal }
  | { ok: false; code: 'RUN_NOT_FOUND' | 'WRITEBACK_STORE_MISSING' | 'INSUFFICIENT_EVIDENCE'
    | 'CONFLICTING_EVIDENCE' | 'TOPIC_DUPLICATE' | 'EMPTY_CONTENT'; reason: string };

export interface IssueReflectApprovalOptions {
  /** 目标运行记录（reflect_runs 的一行，含 based_on 证据四元组） */
  run: ReflectRunRecord;
  storage: StorageBackend;
  /** HMAC 密钥（与 S2-3 验签同一把） */
  approvalKey: string;
  /** 签发主体（user:… / agent:…）；写进凭证 subject，写回验签须一致 */
  subject: string;
  now: number;
  /** 已存在的同 topic_key 主题键；传了且命中即拒绝重复（页面查库后传入，本函数不读库） */
  existing_topic_keys?: string[];
}

/** 从运行记录重建提案（与 S2-1 同口径）；不过门槛返回对应拒绝码，不签发。 */
export function proposalFromRun(
  run: ReflectRunRecord,
  opts: { existing_topic_keys?: string[] } = {},
): { proposal: ReflectionProposal } | { code: 'INSUFFICIENT_EVIDENCE' | 'CONFLICTING_EVIDENCE' | 'TOPIC_DUPLICATE' | 'EMPTY_CONTENT'; reason: string } {
  const input = {
    proposal_id: `rp_${run.request_id}`,
    project_id: run.project_id,
    kind: 'observation' as const,
    content: run.answer,
    topic_key: null,
    conclusions: run.conclusions,
    uncertainties: run.uncertainties,
    conflicts: run.conflicts,
    evidence: run.based_on,
    source_run_id: run.request_id,
    // 运行记录只存 { model, tier }（不臆造 price/quota/used）；提案只用到这两个字段
    model: run.model as import('./types.ts').ModelInfo,
    prompt_version: run.prompt_version,
    now: run.created_at,
    ...(opts.existing_topic_keys === undefined ? {} : { existing_topic_keys: opts.existing_topic_keys }),
  };
  const result = buildReflectionProposal(input);
  if (!result.ok) return { code: result.code, reason: result.reason };
  return { proposal: result.proposal };
}

/**
 * S2-1 门槛③「重复拒绝」的查库侧（2026-12-08 收口）：
 * 同项目 active 派生记录的**主题键**与**正文哈希**。签发前必须先查这两个集合——
 * 否则 topic_key 恒为 null 时 `existing_topic_keys` 永远匹配不上，门槛形同死代码。
 * 没有派生库端口返回 null（调用方如实降级为「无法判重」，不假装查过）。
 */
export async function loadDuplicateGuard(
  storage: StorageBackend,
  project_id: string,
  limit = 200,
): Promise<{ topic_keys: string[]; content_hashes: Set<string> } | null> {
  const store = storage.reflections;
  if (!store) return null;
  const rows = await store.listReflections({ project_id, status: 'active', limit });
  const topic_keys = rows
    .map((r) => r.topic_key)
    .filter((k): k is string => typeof k === 'string' && k.length > 0);
  return { topic_keys, content_hashes: new Set(rows.map((r) => r.content_hash)) };
}

/** 重建提案 + 签发 + 落审批库。失败零签发、不假凭证（签发后写库失败如实上抛）。 */
export async function issueReflectApproval(opts: IssueReflectApprovalOptions): Promise<ReflectApprovalIssueVerdict> {
  const { run, storage, approvalKey, subject, now } = opts;
  // S2-1 门槛③：查同项目已存在的主题键 / 正文哈希，门禁不过就零签发
  const guard = await loadDuplicateGuard(storage, run.project_id);
  const existingTopicKeys = opts.existing_topic_keys ?? guard?.topic_keys;
  const built = proposalFromRun(run, existingTopicKeys === undefined ? {} : { existing_topic_keys: existingTopicKeys });
  if (!('proposal' in built)) {
    return { ok: false, code: built.code, reason: built.reason };
  }
  const proposal = built.proposal;
  // 同正文已存在 → 重复提案，改走 supersede，不重复签新凭证（规格 G04.3「重复拒绝」）
  if (guard?.content_hashes.has(sha256hex(proposal.content))) {
    return {
      ok: false, code: 'TOPIC_DUPLICATE',
      reason: '同项目已有相同正文的活跃派生记录，重复签发会造出内容重复的观察；应改走 supersede 更新既有记录',
    };
  }
  const approvals: ReflectApprovalStore | undefined = storage.reflectApprovals;
  if (!approvals) return { ok: false, code: 'WRITEBACK_STORE_MISSING', reason: '该存储后端未装配写回审批端口，无法签发' };
  const record = signReflectApproval(
    proposal, reflectionProposalHash(proposal), subject, now, approvalKey,
    {
      action: 'persist_observation',
      payload_json: JSON.stringify({ proposal_id: proposal.proposal_id, source_run_id: run.request_id }),
    },
  );
  await approvals.issueApproval(record);
  return { ok: true, approval: record, proposal };
}
