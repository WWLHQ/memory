import type { EchoFact } from './echoFacts.ts';
import type { AuditRecord, LlmProvider } from './types.ts';

export type ReflectionProvider = LlmProvider;

export type ReflectBudgetLevel = 'low' | 'medium' | 'high';
export type ReflectWritePolicy = 'read_only' | 'suggest_observation' | 'persist_observation';
/** S5-H20：回答风格（只改文风，不改事实与引用；缺省 neutral = 与未接入前逐字一致） */
export type ReflectAnswerStyle = 'neutral' | 'concise' | 'detailed';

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
  /** §8.1：是否加载观察/心理模型（仅 Reflect）；服务端开关 reflect.derived_in_reflect 关闭时整条路径不启用 */
  include_derived: boolean;
  /** S5-H20：回答风格（可选）；仅改表达，不改事实、证据与引用校验 */
  answer_style?: ReflectAnswerStyle;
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

export interface ReflectDerivedUsed {
  /** prompt 里的 `M*` 编号，与 conclusions / conflicts 的引用逐字对应 */
  ref: string;
  reflection_id: string;
  version: number;
  /**
   * 注入的派生证据类型。
   * OPT-4 起 ReflectionKind 扩展了草稿四类（insight/decision/pitfall/note），
   * 但注入路径只取 active 且非弱证据，实际仍只会是 observation/mental_model；
   * 这里跟随单一真源用宽类型，避免两处枚举各写一份后再次漂移。
   */
  kind: import('./reflectionStore.ts').ReflectionKind;
  /** 本次复核证据哈希通过的时间 */
  verified_at: number;
}

export interface ReflectResult {
  ok: true;
  request_id: string;
  answer: string;
  conclusions: ReflectConclusion[];
  uncertainties: string[];
  conflicts: ReflectConflict[];
  based_on: ReflectEvidence[];
  /** §8.2：本次真正注入并允许被引用的派生证据；开关未启用时不出现该字段 */
  derived_used?: ReflectDerivedUsed[];
  usage: ReflectUsage;
  writeback: {
    /** not_requested = read_only；suggested = 只出候选零写入；persisted = 审批后已落 reflections */
    status: 'not_requested' | 'suggested' | 'persisted';
    proposal_ids: string[];
    reflection_ids: string[];
    approval_id: string | null;
    audit_id: string | null;
    /** 同幂等键重放命中（零新增，原样返回首次结果）；缺省 = 非重放 */
    replayed?: boolean;
  };
  audit_id: string;
  /** S1：本次运行是否已落 reflect_runs；false 时审计 detail.run_persist_skip 给出原因 */
  run_persisted?: boolean;
}

export type ReflectErrorCode =
  | 'INVALID_ARGUMENT' | 'FORBIDDEN' | 'NO_EVIDENCE' | 'EVIDENCE_THIN'
  | 'CONFLICTING_EVIDENCE' | 'BUDGET_EXCEEDED' | 'LLM_UNAVAILABLE'
  | 'CITATION_INVALID' | 'TIMEOUT' | 'ECHO_FACT_MISSING' | 'WRITE_NOT_SUPPORTED'
  | 'REFLECT_DISABLED' | 'WRITEBACK_SAVE_FAILED';

export class ReflectError extends Error {
  constructor(readonly code: ReflectErrorCode, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'ReflectError';
  }
}

export interface ReflectAuditRecord extends AuditRecord {
  /** S4：shadow 运行写 reflect_shadow，避免混进用户反思记录 */
  action: 'reflect' | 'reflect_shadow';
}

export interface ReflectionModelOutput {
  answer: string;
  conclusions: ReflectConclusion[];
  uncertainties: string[];
  conflicts: ReflectConflict[];
  /** 模型认为证据不足时提出的补充检索词（≤2 条，纯主题，不得指定 mem_id）；缺省=无需补查 */
  search_plan?: string[];
}
