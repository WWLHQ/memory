import {
  ReflectError, type ReflectBudget, type ReflectBudgetLevel, type ReflectInput,
} from './reflectTypes.ts';

const BUDGETS: Record<ReflectBudgetLevel, Omit<ReflectBudget, 'level'>> = {
  low: { max_tokens: 512, max_rounds: 1, max_evidence: 3, max_evidence_chars: 2_000, max_prompt_chars: 12_000 },
  medium: { max_tokens: 1_200, max_rounds: 2, max_evidence: 6, max_evidence_chars: 4_000, max_prompt_chars: 24_000 },
  high: { max_tokens: 2_400, max_rounds: 3, max_evidence: 10, max_evidence_chars: 6_000, max_prompt_chars: 40_000 },
};

const INPUT_KEYS = new Set([
  'query', 'project_id', 'budget', 'max_tokens', 'include_based_on', 'response_schema',
  'write_policy', 'approval_id', 'session_id', 'include_derived', 'answer_style',
]);

function invalid(message: string): never {
  throw new ReflectError('INVALID_ARGUMENT', message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertSchema(schema: unknown, depth = 0): void {
  if (depth > 6 || !isObject(schema)) invalid('response_schema 必须为受限 JSON Schema 对象');
  const allowed = new Set([
    'type', 'properties', 'required', 'items', 'enum', 'minLength', 'maxLength',
    'minimum', 'maximum', 'additionalProperties', 'description',
  ]);
  for (const key of Object.keys(schema)) if (!allowed.has(key)) invalid(`response_schema 不支持字段 ${key}`);
  if (schema.type !== undefined && !['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(String(schema.type))) {
    invalid('response_schema.type 非法');
  }
  if (schema.properties !== undefined) {
    if (!isObject(schema.properties) || Object.keys(schema.properties).length > 32) invalid('response_schema.properties 非法');
    for (const child of Object.values(schema.properties)) assertSchema(child, depth + 1);
  }
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some((k) => typeof k !== 'string'))) {
    invalid('response_schema.required 非法');
  }
  if (schema.items !== undefined) assertSchema(schema.items, depth + 1);
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length > 64)) invalid('response_schema.enum 非法');
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) invalid('response_schema 仅允许 additionalProperties:false');
}

export function reflectBudget(
  level: ReflectBudgetLevel,
  requestedMaxTokens = 1_200,
  opts: { maxRounds?: number; singleRound?: boolean } = {},
): ReflectBudget {
  const base = BUDGETS[level];
  // S0-1 收口：档位非法/上限非法在这里就明确拒绝，不靠「访问 undefined 属性」的 TypeError 冒充参数错误
  if (!base) invalid('budget 非法（只接受 low / medium / high）');
  if (!Number.isInteger(requestedMaxTokens) || requestedMaxTokens < 1 || requestedMaxTokens > 8_192) {
    invalid('max_tokens 须为 1–8192 的整数');
  }
  const cap = opts.maxRounds === undefined ? base.max_rounds : Math.min(base.max_rounds, Math.max(1, Math.round(opts.maxRounds)));
  return {
    level, ...base,
    max_tokens: Math.min(requestedMaxTokens, base.max_tokens),
    max_rounds: opts.singleRound ? 1 : cap,
  };
}

export function parseReflectInput(raw: unknown): ReflectInput {
  if (!isObject(raw)) invalid('参数必须为对象');
  for (const key of Object.keys(raw)) if (!INPUT_KEYS.has(key)) invalid(`未知参数 ${key}`);
  if (typeof raw.query !== 'string' || raw.query.trim().length < 1 || raw.query.length > 8_000) invalid('query 长度须为 1–8000');
  const budget = raw.budget ?? 'medium';
  if (budget !== 'low' && budget !== 'medium' && budget !== 'high') invalid('budget 非法');
  const maxTokens = raw.max_tokens ?? 1_200;
  if (!Number.isInteger(maxTokens) || (maxTokens as number) < 256 || (maxTokens as number) > 4_096) invalid('max_tokens 须为 256–4096 的整数');
  if ((maxTokens as number) > BUDGETS[budget].max_tokens) invalid('max_tokens 超出所选预算档上限');
  const writePolicy = raw.write_policy ?? 'read_only';
  if (writePolicy !== 'read_only' && writePolicy !== 'suggest_observation' && writePolicy !== 'persist_observation') invalid('write_policy 非法');
  if (raw.include_based_on !== undefined && typeof raw.include_based_on !== 'boolean') invalid('include_based_on 必须为布尔值');
  if (raw.include_derived !== undefined && typeof raw.include_derived !== 'boolean') invalid('include_derived 必须为布尔值');
  if (raw.answer_style !== undefined
    && raw.answer_style !== 'neutral' && raw.answer_style !== 'concise' && raw.answer_style !== 'detailed') {
    invalid('answer_style 非法（neutral / concise / detailed）');
  }
  for (const key of ['project_id', 'approval_id', 'session_id'] as const) {
    const value = raw[key];
    if (value !== undefined && (typeof value !== 'string' || value.length < 1 || value.length > 128)) invalid(`${key} 非法`);
  }
  if (raw.response_schema !== undefined) assertSchema(raw.response_schema);
  return {
    query: raw.query.trim(),
    ...(raw.project_id === undefined ? {} : { project_id: raw.project_id as string }),
    budget,
    max_tokens: maxTokens as number,
    include_based_on: raw.include_based_on === undefined ? true : raw.include_based_on as boolean,
    ...(raw.response_schema === undefined ? {} : { response_schema: raw.response_schema as Record<string, unknown> }),
    write_policy: writePolicy,
    ...(raw.approval_id === undefined ? {} : { approval_id: raw.approval_id as string }),
    ...(raw.session_id === undefined ? {} : { session_id: raw.session_id as string }),
    // §8.1：缺省 true（是否真的注入还由服务端开关 reflect.derived_in_reflect 决定，默认关）
    include_derived: raw.include_derived === undefined ? true : raw.include_derived as boolean,
    ...(raw.answer_style === undefined ? {} : { answer_style: raw.answer_style as import('./reflectTypes.ts').ReflectAnswerStyle }),
  };
}
