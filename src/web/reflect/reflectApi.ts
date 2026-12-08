import { hostCall } from '../../desktop/hostBridge.ts';
import type { ReflectionFeedbackEvent } from '../../core/memagent/reflectionFeedback.ts';
import type { ReflectRunRecord } from '../../core/memagent/reflectionStore.ts';
import type { ReflectBudgetLevel, ReflectResult, ReflectWritePolicy } from '../../core/memagent/reflectTypes.ts';
import type { ReflectSloReport } from '../../core/memagent/reflectionSlo.ts';
import type { AuditRecord } from '../../core/memagent/types.ts';

export type ReflectPayload = ReflectResult & { project_id: string; resolved_from: 'explicit' | 'single_project' };

export interface ReflectHistory {
  reflect: AuditRecord[];
  feedback: ReflectionFeedbackEvent[];
  /** S1-5：可回放的运行记录；null = 本机后端不支持该端口（页面降级到审计流水） */
  runs: ReflectRunRecord[] | null;
}

export interface ReflectQuery {
  query: string;
  project_id?: string;
  budget: ReflectBudgetLevel;
  max_tokens: number;
  include_based_on: boolean;
  /** S2-4：写策略；缺省 read_only（只有页面显式选「建议 / 持久化」才传其它值） */
  write_policy?: ReflectWritePolicy;
  /** S2-4：persist_observation 必填的审批凭证（来自 approveReflect） */
  approval_id?: string;
}

export function runReflect(query: ReflectQuery): Promise<ReflectPayload> {
  return hostCall<ReflectPayload>('reflect:run', [{ ...query, write_policy: query.write_policy ?? 'read_only' }]);
}

/** S2-4：为一条已成功落盘的反思运行签发写回审批（共享项目需 admin / 私有项目需 owner，越权服务端拒绝）。 */
export interface ReflectApprovalIssued {
  ok: true;
  approval_id: string;
  proposal_id: string;
  proposal_hash: string;
  project_id: string;
  subject: string;
  risk: 'low' | 'high';
  inference_marked: boolean;
  evidence_count: number;
  issued_at: number;
  expires_at: number;
}

export function approveReflect(input: { run_id: string }): Promise<ReflectApprovalIssued> {
  return hostCall<ReflectApprovalIssued>('reflect:approve', [input]);
}

/** S2-4：提案/审批只读列表（admin 全量；成员只看自己签发的）。 */
export interface ReflectApprovalItem {
  approval_id: string;
  project_id: string;
  proposal_hash: string;
  policy_version: string;
  action: string;
  subject: string;
  source_run_id: string | null;
  issued_at: number;
  expires_at: number;
  consumed_at: number | null;
  consumed_by: string | null;
  /** G15：风险等级（推断类结论 = high）；null = 无从复核 */
  risk: 'low' | 'high' | null;
  /** G15：独立证据条数（按 mem_id 去重）；null = 无从复核 */
  evidence_count: number | null;
  inference_marked: boolean | null;
  /** 验收 12.2：已消费超 60s 却无账本 = 孤儿审批；null = 后端无账本查询端口 */
  orphan_write: boolean | null;
}

export interface ReflectProposalsPayload {
  ok: boolean;
  reason?: string;
  approvals: ReflectApprovalItem[];
}

export function loadReflectProposals(input: { project_id?: string; limit?: number; all?: boolean } = {}): Promise<ReflectProposalsPayload> {
  return hostCall<ReflectProposalsPayload>('reflect:proposals', [input]);
}

/** S2-4：用已签发凭证执行写回（原子落原提案，不重跑模型）。 */
export interface ReflectWritebackResult {
  ok: true;
  status: 'persisted';
  approval_id: string;
  reflection_id: string;
  replayed: boolean;
  project_id: string;
  source_run_id: string;
}

export function executeReflectWriteback(input: { approval_id: string }): Promise<ReflectWritebackResult> {
  return hostCall<ReflectWritebackResult>('reflect:writeback', [input]);
}

// ── OPT-4：反思草稿落库 + 本地词法检索 ────────────────────────────────────────
export type ReflectionDraftKind = 'insight' | 'decision' | 'pitfall' | 'note';

export interface ReflectPersistResult {
  reflection_id: string;
  version: number;
  kind: ReflectionDraftKind;
  status: 'draft';
  evidence_count: number;
  evidence_strength: 'single' | 'multi';
  topic_key: string;
  created: boolean;
  content_hash: string;
}

/** 把一次成功 Reflect 的结论存为反思草稿（仅管理员；writeback=off 时服务端拒绝）。 */
export function persistReflectDraft(input: {
  run_id: string;
  kind: ReflectionDraftKind;
  title?: string;
  topic_key?: string;
  project_id?: string;
}): Promise<ReflectPersistResult> {
  return hostCall<ReflectPersistResult>('reflect:persist', [input]);
}

export interface ReflectSearchHit {
  reflection_id: string;
  version: number;
  kind: string;
  status: string;
  title: string | null;
  excerpt: string;
  truncated: boolean;
  score: number;
  match_terms: string[];
  evidence_refs: string[];
  evidence_count: number;
  evidence_strength: 'single' | 'multi';
  topic_key: string | null;
  updated_at: number;
}

export interface ReflectSearchPayload {
  scanned: number;
  matched: number;
  hits: ReflectSearchHit[];
  method: 'local_lexical_v1';
}

/** 本地词法检索反思库（只读；默认只看 active 且非弱证据）。 */
export function searchReflections(input: {
  project_id: string;
  query: string;
  limit?: number;
  include_drafts?: boolean;
}): Promise<ReflectSearchPayload> {
  return hostCall<ReflectSearchPayload>('reflect:search', [input]);
}

export function loadReflectHistory(): Promise<ReflectHistory> {
  return hostCall<ReflectHistory>('reflect:history', [{ limit: 100 }]);
}

// ── S5-H14：项目级反思指令（只作约束，不作证据） ─────────────────────────────
export interface ReflectDirective {
  project_id: string;
  text: string;
  updated_at: number;
  updated_by: string;
  version: number;
}

export interface ReflectDirectiveHistoryItem {
  text: string;
  updated_at: number;
  updated_by: string;
  version: number;
}

export interface ReflectDirectivePayload {
  ok: boolean;
  project_id: string;
  directive: ReflectDirective | null;
  history: ReflectDirectiveHistoryItem[];
}

export function loadReflectDirective(project_id: string): Promise<ReflectDirectivePayload> {
  return hostCall<ReflectDirectivePayload>('reflect:directive:get', [{ project_id }]);
}

export function saveReflectDirective(input: { project_id: string; text: string }): Promise<{
  ok: boolean; project_id: string; mem_id: string; version: number; cleared: boolean; text_len: number;
}> {
  return hostCall('reflect:directive:save', [input]);
}

export function loadReflectDirectiveHistory(project_id: string): Promise<{
  ok: boolean; project_id: string; history: ReflectDirectiveHistoryItem[];
}> {
  return hostCall('reflect:directive:history', [{ project_id }]);
}

// ── S6：SLO 只读面板（规格 §10.3 / §12.3） ───────────────────────────────────
export interface ReflectSloPayload extends ReflectSloReport { ok: boolean }

/** 读取 SLO 面板（缺省 7 天窗口）；指标算不出时返回 insufficient_data / unavailable，不补 0。 */
export function loadReflectSlo(input: { window_days?: number } = {}): Promise<ReflectSloPayload> {
  return hostCall<ReflectSloPayload>('reflect:slo', [input]);
}

export function sendReflectFeedback(input: {
  recall_id: string;
  evidence_ref: string;
  mem_id: string;
  /** S3-1：'withdraw' = 撤销原反馈（必须带 supersedes_event_id）；其余为提交/改判 */
  verdict: 'confirm' | 'reject' | 'disputed' | 'withdraw';
  note?: string;
  supersedes_event_id?: string;
}): Promise<{ status: 'accepted' | 'duplicate' | 'stale'; event?: ReflectionFeedbackEvent; reason?: string }> {
  return hostCall('reflect:feedback', [input]);
}
