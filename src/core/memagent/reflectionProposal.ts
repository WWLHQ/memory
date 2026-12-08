// S2-1（2026-12-08）：Reflect 写回提案生成（规格 G04 / §11 S2-1）。
//
// 只做一件事：把一次「已通过严格校验」的 Reflect 结果，构造成一条可审批、可落盘的
// 观察/心理模型候选（ReflectionProposal）。纯函数、零写入——是否真正写 reflections
// 由 S2-2（审批）与 S2-3（原子写回）决定；本文件不碰存储、不碰 L0 锁。
//
// 三条纪律（与 lifecycleProposal 同口径）：
// 1) 生成门槛不过就拒绝，不产出「凑数的弱提案」；
// 2) dry-run 零写入——本文件没有任何落库/落盘副作用；
// 3) proposal_hash 只覆盖「提案内容 + 策略版本」，不含 approval 段，
//    否则审批一落盘哈希就变、签名无法自证（与 lifecycleProposal.proposalHash 同一威胁模型）。
import { sha256hex } from './sync.ts';
import type { ModelInfo } from './types.ts';
import type { ReflectConclusion, ReflectConflict, ReflectEvidence } from './reflectTypes.ts';
import type { ReflectionKind, ReflectionScope } from './reflectionStore.ts';

export const REFLECT_PROPOSAL_POLICY_VERSION = 'reflect-proposal-v1';

/** 最低独立证据数：不同 mem_id 计数（同一源多版本只算 1 条） */
export const MIN_PROPOSAL_EVIDENCE = 2;

export interface ReflectionProposal {
  proposal_id: string;
  policy_version: string;
  project_id: string;
  kind: ReflectionKind;
  /** 观察/心理模型正文（写回时的 reflections.content） */
  content: string;
  /** 主题键（supersede 分组）；不给则为 null，不拿 query 哈希冒充 */
  topic_key: string | null;
  title: string | null;
  scope: ReflectionScope | null;
  conclusions: ReflectConclusion[] | null;
  uncertainties: string[] | null;
  conflicts: ReflectConflict[] | null;
  /** 证据四元组 + 出处（写回时的 reflection_evidence 行来源） */
  evidence: Array<{
    ref: string;
    mem_id: string;
    layer: string;
    mem_version: number;
    content_hash: string;
    /** 源记忆正文摘录；写回时落 excerpt_hash（不存原文，只存哈希） */
    excerpt: string;
    recall_request_id: string | null;
    score: number | null;
  }>;
  /** 产生该候选的 Reflect 运行号（reflect_runs.request_id） */
  source_run_id: string;
  /** 推断类结论须显式标注：support.kind === 'inference' 的记忆不得静默写成观察 */
  inference_marked: boolean;
  risk: 'low' | 'high';
  model: { model: string; tier: ModelInfo['tier'] };
  prompt_version: string;
  now: number;
  /** 生成时未审批；审批字段由 S2-2 填入，本文件恒为 null */
  approval: null;
}

export interface ReflectionProposalInput {
  proposal_id: string;
  project_id: string;
  kind?: ReflectionKind;
  /** 观察/心理模型正文；调用方已精炼。缺省会用 conclusions 文本兜底（不编造内容） */
  content?: string;
  topic_key?: string | null;
  title?: string | null;
  scope?: ReflectionScope | null;
  conclusions: ReflectConclusion[];
  uncertainties: string[];
  conflicts: ReflectConflict[];
  /** 已通过项目/版本/内容校验的证据（与审计 evidence_objects 同源） */
  evidence: ReflectEvidence[];
  source_run_id: string;
  model: ModelInfo;
  prompt_version: string;
  now: number;
  /** 已存在的同 topic_key 主题键；命中即拒绝重复（调用方查库后传入，本文件不读库） */
  existing_topic_keys?: string[];
}

export type ReflectionProposalCode =
  | 'INSUFFICIENT_EVIDENCE'
  | 'CONFLICTING_EVIDENCE'
  | 'TOPIC_DUPLICATE'
  | 'EMPTY_CONTENT';

export type ReflectionProposalResult =
  | { ok: true; proposal: ReflectionProposal }
  | { ok: false; code: ReflectionProposalCode; reason: string };

/** proposal_hash 覆盖范围：项目 + 类型 + 正文 + 证据四元组 + 源 run + 策略版本；不含 approval。 */
export function reflectionProposalHash(p: ReflectionProposal): string {
  const evidence = p.evidence.map((e) => [
    e.mem_id, e.mem_version, e.content_hash, e.recall_request_id ?? '',
  ]);
  return sha256hex(JSON.stringify({
    project_id: p.project_id,
    kind: p.kind,
    content: p.content,
    topic_key: p.topic_key,
    evidence,
    source_run_id: p.source_run_id,
    policy_version: p.policy_version,
  }));
}

/**
 * 生成一条写回候选。门槛（规格 G04.3）：
 * 1) ≥2 条独立证据（不同 mem_id）；
 * 2) 无未决冲突（resolution === 'unresolved' 即拒绝）；
 * 3) 主题不重复（给了 existing_topic_keys 且当前 topic_key 命中即拒绝）；
 * 4) 正文非空（不拿空串落库）。
 * 有推断类结论时 inference_marked=true，显式标注「这是推断而非观察」，不静默混入。
 */
export function buildReflectionProposal(input: ReflectionProposalInput): ReflectionProposalResult {
  const distinctMems = new Set(input.evidence.map((e) => e.mem_id));
  if (distinctMems.size < MIN_PROPOSAL_EVIDENCE) {
    return {
      ok: false,
      code: 'INSUFFICIENT_EVIDENCE',
      reason: `写回候选需 ≥${MIN_PROPOSAL_EVIDENCE} 条独立证据，当前 ${distinctMems.size} 条`,
    };
  }
  if (input.conflicts.some((c) => c.resolution === 'unresolved')) {
    return {
      ok: false,
      code: 'CONFLICTING_EVIDENCE',
      reason: `存在未决冲突（${input.conflicts.filter((c) => c.resolution === 'unresolved').length} 条），不得写回观察`,
    };
  }
  const topic_key = input.topic_key ?? null;
  if (topic_key && input.existing_topic_keys?.includes(topic_key)) {
    return { ok: false, code: 'TOPIC_DUPLICATE', reason: `主题「${topic_key}」已有候选或记录，改走 supersede 而非新建` };
  }
  const trimmed = input.content?.trim();
  let content: string;
  if (trimmed) {
    content = trimmed;
  } else {
    // 兜底：用结论正文拼一句，仍空就拒绝——绝不落空记录
    const fallback = input.conclusions.map((c) => c.text).filter(Boolean).join(' ');
    if (!fallback.trim()) {
      return { ok: false, code: 'EMPTY_CONTENT', reason: '无观察正文可写回' };
    }
    content = fallback.trim();
  }
  const inference_marked = input.conclusions.some((c) => c.support.kind === 'inference');

  const proposal: ReflectionProposal = {
    proposal_id: input.proposal_id,
    policy_version: REFLECT_PROPOSAL_POLICY_VERSION,
    project_id: input.project_id,
    kind: input.kind ?? 'observation',
    content,
    topic_key,
    title: input.title ?? null,
    scope: input.scope ?? null,
    conclusions: input.conclusions,
    uncertainties: input.uncertainties,
    conflicts: input.conflicts,
    evidence: input.evidence.map((e) => ({
      ref: e.ref,
      mem_id: e.mem_id,
      layer: e.layer,
      mem_version: e.version,
      content_hash: e.content_hash,
      excerpt: e.excerpt,
      recall_request_id: e.recall_request_id,
      score: e.score,
    })),
    source_run_id: input.source_run_id,
    inference_marked,
    risk: inference_marked ? 'high' : 'low',
    model: { model: input.model.model, tier: input.model.tier },
    prompt_version: input.prompt_version,
    now: input.now,
    approval: null,
  };
  return { ok: true, proposal };
}
