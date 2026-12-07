import type { EchoFact } from './echoFacts.ts';
import type { AuditRecord, LlmProvider } from './types.ts';

export type ReflectionProvider = LlmProvider;

export type ReflectBudgetLevel = 'low' | 'medium' | 'high';
export type ReflectWritePolicy = 'read_only' | 'suggest_observation' | 'persist_observation';

export interface ReflectInput {
  query: string;
  project_id?: string;
  budget: ReflectBudgetLevel;
  max_tokens: number;
  include_based_on: boolean;
  response_schema?: Record<string, unknown>;
  write_policy: ReflectWritePolicy;
  approval_id?: string;
  session_id?: string;
}

export interface ReflectBudget {
  level: ReflectBudgetLevel;
  max_tokens: number;
  max_rounds: number;
  max_evidence: number;
  max_evidence_chars: number;
  max_prompt_chars: number;
}

export interface ReflectEvidence {
  ref: string;
  mem_id: string;
  layer: string;
  version: number;
  content_hash: string;
  excerpt: string;
  recall_request_id: string;
  score: number;
  matched_terms: string[];
}

export interface ReflectConclusion {
  text: string;
  support: {
    kind: 'single_source' | 'multi_source' | 'inference';
    method: 'evidence_coverage_v1';
    evidence_count: number;
    contradiction_count: number;
    calibrated_probability: null;
  };
  evidence_refs: string[];
}

export interface ReflectConflict {
  topic: string;
  positions: Array<{ text: string; evidence_refs: string[] }>;
  resolution: 'unresolved' | 'possibly_time_dependent';
}

export interface ReflectRoundUsage {
  round: number;
  query_hash: string;
  query_len: number;
  hits: number;
  new_evidence: number;
  ms: number;
}

export interface ReflectUsage {
  recall_rounds: number;
  rounds: ReflectRoundUsage[];
  candidates: number;
  evidence_used: number;
  llm_calls: number;
  answer_truncated: boolean;
  tokens: {
    prompt: EchoFact<number>;
    completion: EchoFact<number>;
    total: EchoFact<number>;
  };
  cost: {
    amount_cny: EchoFact<number>;
    currency: 'CNY';
  };
  budget_level: ReflectBudgetLevel;
  truncated: boolean;
}

export interface ReflectResult {
  ok: true;
  request_id: string;
  answer: string;
  conclusions: ReflectConclusion[];
  uncertainties: string[];
  conflicts: ReflectConflict[];
  based_on: ReflectEvidence[];
  usage: ReflectUsage;
  writeback: {
    status: 'not_requested';
    proposal_ids: string[];
    reflection_ids: string[];
    approval_id: null;
    audit_id: string | null;
  };
  audit_id: string;
}

export type ReflectErrorCode =
  | 'INVALID_ARGUMENT' | 'FORBIDDEN' | 'NO_EVIDENCE' | 'EVIDENCE_THIN'
  | 'CONFLICTING_EVIDENCE' | 'BUDGET_EXCEEDED' | 'LLM_UNAVAILABLE'
  | 'CITATION_INVALID' | 'TIMEOUT' | 'ECHO_FACT_MISSING' | 'WRITE_NOT_SUPPORTED'
  | 'REFLECT_DISABLED';

export class ReflectError extends Error {
  constructor(readonly code: ReflectErrorCode, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'ReflectError';
  }
}

export interface ReflectAuditRecord extends AuditRecord {
  action: 'reflect';
}

export interface ReflectionModelOutput {
  answer: string;
  conclusions: ReflectConclusion[];
  uncertainties: string[];
  conflicts: ReflectConflict[];
  /** 模型认为证据不足时提出的补充检索词（≤2 条，纯主题，不得指定 mem_id）；缺省=无需补查 */
  search_plan?: string[];
}
