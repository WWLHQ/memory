// 召回洞察（批次11/13）：项目背景筛选 / 省量核算 / 聊天窗口提示行与累计金额的唯一纯函数真源。
// 批次13：追加折叠明细（<details> 四段），提示行仍是唯一摘要行；数字全部同源。
// 约束：数字全部来自真实账本（记忆内容 + recall 审计），未配置单价时金额一律 null，绝不编造。
import type {
  AuditRecord, Category, Hit, Memory, RecallBackground, RecallBackgroundItem, RecallMode, RecallResult, RecallSavings,
} from './types.ts';
import { displayTerms, pickHitSpans } from './hitHighlight.ts';
// A6：模式中文名的唯一真源就是调度层那张表，回显不另立一份文案
import { RECALL_MODE_SPECS } from './recallModes.ts';
// REQ-014 / T2：「以最新为准」标注文案的唯一真源（回显/明细页共用，各写一份必然漂移）
import { supersedeNote } from './recallSupersede.ts';
import {
  actualFact, derivedFact, estimatedFact, hashEchoSnapshot, unavailableFact,
  type EchoFact,
} from './echoFacts.ts';
// ECHO-LOOP v2（E3）：六态回显的唯一判定真源（纯函数，零 I/O）
import {
  classifyEchoState, echoStateSuffix, withEchoDegradedNote,
  ECHO_STATE_LABELS,
  type EchoState,
} from './recallEchoState.ts';

/**
 * 本地预算单位 t 的确定性换算：全链路同源 —— 召回硬熔断裁剪（agent.ts）、背景选入、
 * 省量核算、金额换算都读它。**不是 LLM tokenizer 的 token 数**，也未接入网关真实 usage。
 * 已知限制：中文按「2 字 1t」会低估真实 BPE 分词（常见汉字约 1 字 1–2 token），
 * 因此 3000t 是项目内预算刻度，不代表真实上下文长度；真实用量应以网关 usage 为准。
 * 改这个口径会同时改变新写入的 payload_tokens 与历史审计的统计含义，必须整体迁移，
 * 不得只改本函数（见 specs/MANUAL-TEST-FIX-BATCH-42.md §9）。
 */
export const CHARS_PER_BUDGET_UNIT = 2;
export const estTokens = (s: string): number => Math.ceil(s.length / CHARS_PER_BUDGET_UNIT);

/** 项目背景上限：最多 5 条、单条 160 字、合计 300t（且不得挤占 payload 硬熔断余量） */
export const BACKGROUND_MAX_ITEMS = 5;
export const BACKGROUND_ITEM_CHARS = 160;
export const BACKGROUND_MAX_TOKENS = 300;

/** 背景优先级：决策/踩坑/偏好优先，其次事实/洞察/上下文 */
const CATEGORY_PRIORITY: Record<Category, number> = {
  decision: 5, pitfall: 4, preference: 3, fact: 2, insight: 1, context: 0,
};

function updatedAt(m: Memory): number {
  return m.updated_at ?? m.created_at ?? 0;
}

/** 背景排序：置顶 > 类别优先级 > 最近更新 > mem_id（确定性） */
function compareBackground(a: Memory, b: Memory): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  const p = CATEGORY_PRIORITY[b.category] - CATEGORY_PRIORITY[a.category];
  if (p !== 0) return p;
  const dt = updatedAt(b) - updatedAt(a);
  if (dt !== 0) return dt;
  return a.mem_id.localeCompare(b.mem_id);
}

/**
 * 选项目背景：与本次命中去重、排除合并影子；minimal 模式不携带（16.5 次模式 ≤200t 语义）。
 * maxTokens 由调用方按硬熔断余量传入，保证 payload + background ≤ 3000t。
 */
export function selectRecallBackground(
  mems: Memory[],
  excludeIds: ReadonlySet<string>,
  opts: { minimal?: boolean; maxTokens?: number } = {},
): RecallBackground {
  if (opts.minimal) return { items: [], tokens: 0, candidates: 0 };
  const maxTokens = Math.max(0, opts.maxTokens ?? BACKGROUND_MAX_TOKENS);
  const pool = mems.filter(
    (m) => !excludeIds.has(m.mem_id) && !m.merged_into && !m.deleted && m.content.trim().length > 0,
  );
  const items: RecallBackgroundItem[] = [];
  let tokens = 0;
  for (const m of [...pool].sort(compareBackground)) {
    if (items.length >= BACKGROUND_MAX_ITEMS) break;
    const truncated = m.content.length > BACKGROUND_ITEM_CHARS;
    const content = truncated ? `${m.content.slice(0, BACKGROUND_ITEM_CHARS)}…` : m.content;
    const t = estTokens(content);
    if (tokens + t > maxTokens) continue;
    items.push({
      mem_id: m.mem_id, category: m.category, content, tokens: t,
      pinned: m.pinned, created_at: m.created_at, truncated,
    });
    tokens += t;
  }
  return { items, tokens, candidates: pool.length };
}

/** 全量注入基线：项目全部可读记忆（排除合并影子/墓碑） */
export function corpusTokens(mems: Memory[]): number {
  return mems
    .filter((m) => !m.merged_into && !m.deleted)
    .reduce((sum, m) => sum + estTokens(m.content), 0);
}

/** 省量核算：preCapTokens = 硬熔断裁剪前的命中 token（topK + 冷回填） */
export function computeRecallSavings(args: {
  memories: Memory[];
  hits: Hit[];
  background: RecallBackground;
  preCapTokens: number;
}): RecallSavings {
  const corpus = corpusTokens(args.memories);
  const payload = args.hits.reduce((sum, h) => sum + estTokens(h.content), 0);
  const background = args.background.tokens;
  const injected = payload + background;
  return {
    corpus_tokens: corpus,
    payload_tokens: payload,
    background_tokens: background,
    injected_tokens: injected,
    budget_trimmed_tokens: Math.max(0, args.preCapTokens - payload),
    saved_tokens: Math.max(0, corpus - injected),
  };
}

/* ---------- 累计用量（recall 审计）与金额换算 ---------- */

export interface RecallRollup {
  today_calls: number;
  today_injected_tokens: number;
  today_saved_tokens: number;
  /** 旧版审计无省量字段：payload 计入用量，但不参与省量/省额（诚实标注） */
  today_legacy_calls: number;
  /** 旧版审计连 payload_tokens 都没有：累计用量不可核算，不能按 0 补数 */
  today_unknown_usage_calls?: number;
  all_calls: number;
  all_injected_tokens: number;
  all_saved_tokens: number;
  all_legacy_calls: number;
  all_unknown_usage_calls?: number;
}

export interface RecallEchoSnapshot {
  schema: 'memagent.recall.echo.v1';
  request_id: string;
  observed_at: number;
  snapshot_hash: string;
  hit_count: EchoFact<number>;
  background_count: EchoFact<number>;
  scanned_memories: EchoFact<number>;
  payload_tokens: EchoFact<number>;
  background_tokens: EchoFact<number>;
  injected_tokens: EchoFact<number>;
  corpus_tokens: EchoFact<number>;
  saved_tokens: EchoFact<number>;
  budget_trimmed_tokens: EchoFact<number>;
  today_calls: EchoFact<number>;
  all_calls: EchoFact<number>;
  today_saved_tokens: EchoFact<number>;
  all_saved_tokens: EchoFact<number>;
  /**
   * E3（ECHO-LOOP v2）：六态回显。仅 `echo_style='glance-v2'` 时写入；
   * classic 档不含该字段——快照哈希与改造前逐字一致，老账本/老断言不受影响。
   */
  state?: EchoState;
  cost: {
    currency: 'CNY';
    unit_price_cny_per_mtok: EchoFact<number>;
    this_call_cny: EchoFact<number>;
    saved_cny: EchoFact<number>;
    today_cny: EchoFact<number>;
    all_cny: EchoFact<number>;
  };
}

export interface RecallMoneyBlock {
  calls: number;
  /** 该时间窗内真实累计注入 token（今日消费的唯一真源） */
  injected_tokens: number;
  cost_cny: number | null;
  saved_cny: number | null;
  legacy_calls: number;
}

/**
 * 阶段5-F：金额是**估算**，不是账单。
 * 口径 = 本地预算单位 t（estTokens = 字符数 / CHARS_PER_BUDGET_UNIT）× 用户在全局参数页自设的单价；
 * 未接入网关真实 usage，且中文按「2 字 1t」会低估真实 BPE。UI 必须带「估算」字样，不得显示成真实扣费。
 */
export interface RecallMoney {
  unit_price_cny_per_mtok: number;
  this_call: { injected_tokens: number; cost_cny: number | null; saved_cny: number | null };
  today: RecallMoneyBlock;
  all: RecallMoneyBlock;
}

/** 批次 RAG：短收摘要与统计汇总的唯一口径（三档模板共用；不写库、不进 display 契约） */
export interface RecallEchoSummary {
  /** 首行：命中数 + top3 编号依据词 + 省量比例 + 本次金额/金额未开 */
  headline: string;
  /** 第二行：注入 / 基线 / 背景 / 今日 / 全部 */
  stats: string;
  /** 只在真有告警时非空；正常轮次不产出常驻噪声 */
  warnings: string[];
  /**
   * A6（回显贯通）：本次模式与分流依据（§3.4「让用户知道系统替你选了 X，因为命中了这些词」）。
   * 会话视图（dispatch=null）为 null —— 没有分流动作就不编一行。
   */
  mode_line: string | null;
}

export interface RecallHint {
  /**
   * 聊天窗口逐字回显的单行提示。
   * A8：末尾带一行内的 `⚙ 模式：…` 段（dispatch=null 时省略），与 display.markdown 同口径——
   * 「客户端连 Markdown 都渲染不了 → 只输出 display.line」的兜底路径不能再把模式信息静默丢掉。
   */
  line: string;
  /**
   * 批次33-C：折叠档专用短摘要（最多两行 + 告警行，与 line 数字同源）。
   * 为什么另起一行：line 把命中/背景/省量/本次/今日/全部串成一条长句，在不渲染 HTML 的客户端里
   * 折成 4~5 行，用户要求「不点击只显示前 2 行」——明细挪到本机明细页后，聊天侧必须自带收口版本。
   */
  shortLine: string;
  /** 未配置单价 → null（提示行明示，不编造金额） */
  money: RecallMoney | null;
  rollup: RecallRollup;
  /**
   * 批次 RAG：新版短收摘要（buildRecallEchoSummary 生成）。
   * 可选 —— 老调用方手写 hint 时不至于类型失败；缺省时 compact 档退回 shortLine。
   */
  echo?: RecallEchoSummary;
  /** R0-T：本次回显唯一事实快照；所有档位与卡片只消费这份值。 */
  echoSnapshot?: RecallEchoSnapshot;
  /**
   * E3（ECHO-LOOP v2）：六态回显。仅 `echo_style='glance-v2'` 时存在；
   * classic 档缺省 —— 下游（卡片标题/明细页状态条）据此判断是否追加状态信息，保证 classic 逐字不变。
   */
  state?: EchoState;
}

/** 本地时区当日零点 */
export function localDayStart(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** 内部反思抽样自己发的召回，或只剩问号/连续问号的编码损坏探针：不算用户召回，不进回显次数/首页列表。 */
export function isInternalRecallAudit(a: AuditRecord): boolean {
  if (a.action !== 'recall') return false;
  const d = a.detail as Record<string, unknown> | undefined;
  if (d?.client === 'reflect_shadow') return true;
  const q = d?.query;
  if (typeof q !== 'string' || !q.trim()) return false;
  return /[?？]{2,}/.test(q) || /\uFFFD/.test(q) || !q.replace(/[\s?？\uFFFD]+/g, '');
}

/** 从 recall 审计累计今日/全部用量；缺省字段按旧账处理（用量按 payload 保守计，省量不计） */
export function rollupRecalls(audits: AuditRecord[], now: number): RecallRollup {
  const dayStart = localDayStart(now);
  const out: RecallRollup = {
    today_calls: 0, today_injected_tokens: 0, today_saved_tokens: 0, today_legacy_calls: 0, today_unknown_usage_calls: 0,
    all_calls: 0, all_injected_tokens: 0, all_saved_tokens: 0, all_legacy_calls: 0, all_unknown_usage_calls: 0,
  };
  for (const a of audits) {
    if (a.action !== 'recall' || a.ts > now || isInternalRecallAudit(a)) continue;
    const payload = num(a.detail.payload_tokens);
    const injected = num(a.detail.injected_tokens) ?? payload;
    const saved = num(a.detail.saved_tokens);
    out.all_calls++;
    if (injected === null) out.all_unknown_usage_calls = (out.all_unknown_usage_calls ?? 0) + 1;
    else out.all_injected_tokens += injected;
    if (saved === null) out.all_legacy_calls++;
    else out.all_saved_tokens += saved;
    if (a.ts >= dayStart) {
      out.today_calls++;
      if (injected === null) out.today_unknown_usage_calls = (out.today_unknown_usage_calls ?? 0) + 1;
      else out.today_injected_tokens += injected;
      if (saved === null) out.today_legacy_calls++;
      else out.today_saved_tokens += saved;
    }
  }
  return out;
}

const fmtInt = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function echoSnapshotOf(result: RecallResult, hint: RecallHint, price: number | null): RecallEchoSnapshot {
  return hint.echoSnapshot ?? buildRecallEchoSnapshot(result, hint.rollup, price, 0);
}

function factNumber(f: EchoFact<number>, fallback = 0): number {
  return f.value ?? fallback;
}

/** 金额格式：小额多留位数，去掉尾随 0；非法值给 — */
export function formatCny(n: number | null): string {
  if (n === null) return '不可核算';
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '¥0';
  const abs = Math.abs(n);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return `¥${n.toFixed(digits).replace(/\.?0+$/, '')}`;
}

function costOf(tokens: number, price: number): number {
  return (tokens / 1_000_000) * price;
}

/** 单价合法性：有限且 ≥0；null/非法 → 未配置 */
export function normalizeUnitPrice(price: unknown): number | null {
  return typeof price === 'number' && Number.isFinite(price) && price >= 0 ? price : null;
}

/**
 * R0-T：把本次召回的所有展示数值冻结成一份带质量标签的服务端快照。
 * Token 是字符预算估算；金额是本地单价换算；旧审计缺字段时保留 null，不补 0。
 */
export function buildRecallEchoSnapshot(
  result: RecallResult,
  rollup: RecallRollup,
  unitPriceCnyPerMTok: number | null,
  observedAt = Date.now(),
  /** E3：六态回显（仅 glance-v2 传；缺省不写该字段，classic 快照哈希逐字不变） */
  state?: EchoState,
): RecallEchoSnapshot {
  const price = normalizeUnitPrice(unitPriceCnyPerMTok);
  const t = result.savings;
  const tokenSource = 'recall_result.estTokens';
  const tokenMethod = 'chars_div_2_v1';
  const sumMethod = 'sum_of_estimated_tokens';
  const unitPriceFact = price === null
    ? unavailableFact<number>('local_pricing', 'unit_price_unset', observedAt)
    : actualFact(price, 'local_pricing', observedAt);
  const costFact = (tokens: number): EchoFact<number> => price === null
    ? unavailableFact<number>('local_pricing', 'unit_price_unset', observedAt)
    : estimatedFact(costOf(tokens, price), 'local_pricing', 'estimated_tokens_x_unit_price', observedAt);
  const todayUnknown = rollup.today_unknown_usage_calls ?? 0;
  const allUnknown = rollup.all_unknown_usage_calls ?? 0;
  // 2026-12-15 用户选 B：今日省 = 当前整库（只算一次）− 今日累计注入。
  // 不再把同一个 corpus 按调用次数重复累加；今日注入含本次，旧账按载荷下限计入。
  const todaySavedTokens = Math.max(0, t.corpus_tokens - rollup.today_injected_tokens);
  const body: Omit<RecallEchoSnapshot, 'snapshot_hash'> = {
    schema: 'memagent.recall.echo.v1',
    request_id: result.request_id,
    observed_at: observedAt,
    hit_count: actualFact(result.hits.length, 'recall_result.hits', observedAt),
    background_count: actualFact(result.background.items.length, 'recall_result.background.items', observedAt),
    scanned_memories: actualFact(result.scanned_memories, 'recall_result.scanned_memories', observedAt),
    payload_tokens: estimatedFact(t.payload_tokens, tokenSource, tokenMethod, observedAt),
    background_tokens: estimatedFact(t.background_tokens, tokenSource, tokenMethod, observedAt),
    injected_tokens: derivedFact(t.injected_tokens, tokenSource, sumMethod, observedAt),
    corpus_tokens: estimatedFact(t.corpus_tokens, tokenSource, tokenMethod, observedAt),
    saved_tokens: derivedFact(t.saved_tokens, tokenSource, 'max_zero_corpus_minus_injected', observedAt),
    budget_trimmed_tokens: derivedFact(t.budget_trimmed_tokens, tokenSource, 'max_zero_pre_cap_minus_payload', observedAt),
    today_calls: actualFact(rollup.today_calls, 'recall_audit', observedAt),
    all_calls: actualFact(rollup.all_calls, 'recall_audit', observedAt),
    // 今日省：整库每日只算一次（B 口径），旧账缺省量不再导致整段不可核算。
    today_saved_tokens: estimatedFact(todaySavedTokens, 'recall_audit', 'max_zero_corpus_once_minus_today_injected', observedAt),
    all_saved_tokens: rollup.all_legacy_calls > 0
      ? unavailableFact<number>('recall_audit', 'legacy_audit_missing_savings', observedAt)
      : estimatedFact(rollup.all_saved_tokens, 'recall_audit', tokenMethod, observedAt),
    ...(state ? { state } : {}),
    cost: {
      currency: 'CNY',
      unit_price_cny_per_mtok: unitPriceFact,
      this_call_cny: costFact(t.injected_tokens),
      saved_cny: costFact(t.saved_tokens),
      today_cny: todayUnknown > 0
        ? unavailableFact<number>('recall_audit', 'legacy_audit_missing_usage', observedAt)
        : costFact(rollup.today_injected_tokens),
      all_cny: allUnknown > 0
        ? unavailableFact<number>('recall_audit', 'legacy_audit_missing_usage', observedAt)
        : costFact(rollup.all_injected_tokens),
    },
  };
  return { ...body, snapshot_hash: hashEchoSnapshot(body) };
}

/**
 * 组装聊天窗口提示：命中 / 项目背景 / 省量 / 本次+今日+全部金额。
 * 提示行只含真实可核算字段；未配置单价时输出「未设置单价」，金额字段为 null。
 * E3（ECHO-LOOP v2）：`opts.echoStyle='glance-v2'` 时改出六态一行（无 ▶、命中段带状态后缀）；
 * 缺省 classic 逐字不变（V2-12 反向断言）。
 */
export interface BuildRecallHintOpts {
  echoStyle?: 'classic' | 'glance-v2';
  /** 记忆元数据：六态判定 stale / 置信度用；缺省时这两条判据不参与（不猜） */
  memories?: ReadonlyArray<Memory>;
  /** 调用方已知的降级原因（如 L0 未解锁）；不传则不编造 */
  degradedReasons?: string[];
}

export function buildRecallHint(
  result: RecallResult,
  rollup: RecallRollup,
  unitPriceCnyPerMTok: number | null,
  observedAt = Date.now(),
  opts: BuildRecallHintOpts = {},
): RecallHint {
  const price = normalizeUnitPrice(unitPriceCnyPerMTok);
  // E3：只有 glance-v2 才判六态并写进快照；classic 不判、不写，输出与改造前逐字一致（V2-12 反向断言）。
  const glance = opts.echoStyle === 'glance-v2';
  const state = glance
    ? classifyEchoState(result, observedAt, { memories: opts.memories, degradedReasons: opts.degradedReasons })
    : undefined;
  const echoSnapshot = buildRecallEchoSnapshot(result, rollup, price, observedAt, state);
  const factNum = (f: EchoFact<number>, fallback = 0): number => f.value ?? fallback;
  const hitCount = factNum(echoSnapshot.hit_count);
  // 2026-12-15 用户口径：摘要固定五段，顺序不可变：
  // 召回模式 ｜ 命中 ｜ 背景 ｜ 本次省t（钱） ｜ 今日省t（钱）
  // 命中/背景只报条数；省量同时给 token 与本地单价换算的金额，缺失一律「不可核算」，不补 0。
  // E3：glance-v2 在「命中」段括号里补状态后缀（待核/冲突/过时），其它状态不加。
  const hitPart = `🎯 命中 ${hitCount} 条${state ? echoStateSuffix(state) : ''}`;
  const bgPart = `📎 背景 ${factNum(echoSnapshot.background_count)} 条`;
  // 模式段：降级时把「降级：原因」并进同一括号（降级属于「系统替你做了什么裁决」的同类事实）
  const modeGlance = buildRecallModeGlance(result);
  const modePart = state && state.state === 'degraded'
    ? withEchoDegradedNote(modeGlance, state.degraded_reasons)
    : modeGlance;

  // 批次 RAG：告警抽成唯一函数，提示行与三档模板共用同一份（正常轮次不产出常驻噪声）
  const warnings = recallWarnings(result, rollup, unitPriceCnyPerMTok);
  // 摘要行内联的告警用短版（冒号前），detail 档告警段仍用完整版（recallWarnings 原值）——同源派生，不另立文案。
  const shortWarnings = warnings.map((w) => w.split(/[:：]/)[0]);

  let money: RecallMoney | null = null;
  if (price !== null) {
    money = {
      unit_price_cny_per_mtok: price,
      this_call: {
        injected_tokens: factNum(echoSnapshot.injected_tokens),
        cost_cny: echoSnapshot.cost.this_call_cny.value,
        saved_cny: echoSnapshot.cost.saved_cny.value,
      },
      today: {
        calls: factNum(echoSnapshot.today_calls),
        injected_tokens: rollup.today_injected_tokens,
        cost_cny: echoSnapshot.cost.today_cny.value,
        saved_cny: echoSnapshot.today_saved_tokens.value === null
          ? null : costOf(echoSnapshot.today_saved_tokens.value, price),
        legacy_calls: rollup.today_legacy_calls,
      },
      all: {
        calls: factNum(echoSnapshot.all_calls),
        injected_tokens: rollup.all_injected_tokens,
        cost_cny: echoSnapshot.cost.all_cny.value,
        saved_cny: echoSnapshot.all_saved_tokens.value === null
          ? null : costOf(echoSnapshot.all_saved_tokens.value, price),
        legacy_calls: rollup.all_legacy_calls,
      },
    };
  }

  const savedTokensText = (n: number | null): string => (n === null ? '不可核算' : `${fmtInt(n)}t`);
  const cnyText = (n: number | null | undefined): string => formatCny(n ?? null);
  // 本次与今日都报真实消耗，天然单调（今日 ≥ 本次）；虚拟省量只留在明细/卡片汇总。
  const thisSavePart = `⚡ 本次注入 ${savedTokensText(money?.this_call.injected_tokens ?? echoSnapshot.injected_tokens.value)}（${cnyText(money?.this_call.cost_cny)}）`;
  // 未设单价时 money 为 null，但**累计消费 token 与单价无关**，必须回落到 rollup 真实累计值，不能补 0。
  const todaySavePart = `📅 今日消费 ${savedTokensText(money?.today.injected_tokens ?? rollup.today_injected_tokens)}（${cnyText(money?.today.cost_cny)}）`;

  // 模式段是「本次实际生效的五种模式之一」的唯一口径：自动（事实优先）/ 手动（事实优先）/ 会话。
  // 行首 ▶ 是 compact 档的展开标记；气泡与卡片会去掉它（纯文本，不参与数字）。
  // glance-v2 的七段与 classic 完全同源同序，只是不带 ▶ 并多一个「命中」状态后缀。
  const line = `${glance ? '' : '▶ '}${[
    `⚙ ${modePart}`,
    hitPart,
    bgPart,
    thisSavePart,
    todaySavePart,
    `今日 ${rollup.today_calls} 次`,
    `全部 ${rollup.all_calls} 次`,
    ...shortWarnings,
  ].join(' ｜ ')}`;
  // 摘要统一为单行（折叠气泡标题与 compact 档共用）；shortLine 保留字段以兼容旧调用方，值即同一行。
  const shortLine = line;
  const hint: RecallHint = { line, shortLine, money, rollup, echoSnapshot, ...(state ? { state } : {}) };
  hint.echo = buildRecallEchoSummary(result, hint, unitPriceCnyPerMTok);
  return hint;
}

/* ---------- 批次 RAG：短收摘要 / 统计汇总 / 编号依据 —— 三档模板共用的唯一口径 ---------- */

/**
 * 省量比例：本次唯一新增的**展示派生值**（saved_tokens / corpus_tokens）。
 * 不写库、不进审计、不进 display 契约；分母为 0 或非法时输出「—」，绝不编造。
 */
export function recallSavingRatio(result: RecallResult): string {
  const corpus = result.savings.corpus_tokens;
  if (!Number.isFinite(corpus) || corpus <= 0) return '—';
  return `${((Math.max(0, result.savings.saved_tokens) / corpus) * 100).toFixed(1)}%`;
}

/** 本次命中依据词：按 hits 返回顺序去重取前 max 个，与打分同源，不从正文猜 */
export function recallHitTerms(result: RecallResult, max = 3): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const h of result.hits) {
    for (const raw of h.matched_terms ?? []) {
      const t = raw.trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      out.push(t);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** 告警与提示行完全同源（同一函数生成）：正常轮次为空，不做常驻噪声 */
export function recallWarnings(
  result: RecallResult, rollup: RecallRollup, unitPriceCnyPerMTok: number | null,
): string[] {
  const warnings: string[] = [];
  if (result.evidence_thin) warnings.push('⚠ 证据不足：未命中权威来源，建议事实优先重试');
  // P2-9-②：深度守卫触发与证据不足并列为可观测告警（回显/折叠卡同源）
  if (result.depth_guard?.triggered) {
    const g = result.depth_guard;
    warnings.push(`⚠ 深度守卫：缺失层 ${g.missing.join('、') || '无'}，已补 ${g.restored.join('、') || '无'}${g.reason ? ` · ${g.reason}` : ''}`);
  }
  if (result.budget.status === 'fused') {
    warnings.push(`⚠ 预算熔断：已裁剪 ${fmtInt(result.savings.budget_trimmed_tokens)}t`);
  }
  if (normalizeUnitPrice(unitPriceCnyPerMTok) !== null && rollup.today_legacy_calls > 0) {
    warnings.push(`⚠ 今日含 ${rollup.today_legacy_calls} 次旧记录（无省量字段，金额按载荷下限计）`);
  }
  return warnings;
}

/**
 * 2026-12-15 用户口径：摘要行必须显示「自动（具体模式）」，不能只写「自动」。
 * 只读 dispatch（与 mode_dispatch 审计同一对象），不在这里重新判模式：
 *   manual → 手动（X）；auto → 自动（本轮实际生效的五种模式之一）；会话视图 → 会话。
 */
export function buildRecallModeGlance(result: RecallResult): string {
  const d = result.dispatch;
  if (!d) return '会话';
  const effective = d.applied === 'auto' ? d.suggested : d.applied;
  const name = RECALL_MODE_SPECS[effective].name;
  return d.source === 'manual' ? `手动（${name}）` : `自动（${name}）`;
}

/**
 * A6（回显贯通 §3.4）：本次生效模式 + 分流来源 + 命中特征词；会话视图（dispatch=null）返回 null。
 * 只读 RecallResult.dispatch（与 mode_dispatch 审计同一份对象），不在这里重新判断模式——
 * 回显一旦自己再算一遍，就又变成第三套口径。
 */
export function buildRecallModeLine(result: RecallResult): string | null {
  const d = result.dispatch;
  if (!d) return null;
  const nameOf = (m: Exclude<RecallMode, null>): string =>
    (m === 'auto' ? '自动' : RECALL_MODE_SPECS[m].name);
  const kw = result.hit_keywords;
  let body: string;
  if (d.source === 'manual') {
    // A9：只有「用户指定什么就执行什么」才配写「用户指定」。
    // 内核做过裁决（16.5 降级 / 非法 scene 回落）时 dispatch.reason 会与标准手动文案不同，
    // 此时如实展示内核依据，绝不把裁决结果伪装成用户意图。
    const plainManual = `手动指定 ${nameOf(d.applied)}`;
    body = d.reason === plainManual
      ? `${nameOf(d.applied)}（用户指定）`
      : `${nameOf(d.applied)}（内核裁决 · ${plainClip(d.reason, 60)}）`;
  } else if (d.applied === 'auto') {
    // 自动分流建议了极简、本轮按默认口径执行（specs §2.6 A2 观测档）——如实说明，不冒充分流已落地
    body = `自动（分流建议${nameOf(d.suggested)} · 本轮按默认口径执行）`;
  } else {
    const why = kw.length > 0 ? `命中${kw.map((k) => `「${k}」`).join('')}` : '零命中走 scene 默认';
    body = `${nameOf(d.applied)}（自动分流 · ${plainClip(why, 60)}）`;
  }
  const sec = d.secondary ? ` · 次模式：${RECALL_MODE_SPECS[d.secondary].name}` : '';
  return `⚙ 模式：${body}${sec}`;
}

/** 明细页头部摘要（页面自带结构，不是聊天回显）：命中数 + 前 3 条代表词 + 省量比例 + 金额口径 */
export function buildRecallEchoSummary(
  result: RecallResult, hint: RecallHint, unitPriceCnyPerMTok: number | null,
): RecallEchoSummary {
  // 编号必须严格对应 hits[i]（RAG 契约）：取前 3 条命中的代表词，而不是 top3 命中词。
  // 否则首行的 [3] 可能只是第 1 条命中的第 3 个词，与依据段 [n] 指代的条目错配。
  const cited = result.hits.slice(0, 3)
    .map((h, i) => ({ n: i + 1, term: h.matched_terms?.[0]?.trim() ?? '' }))
    .filter((x) => x.term.length > 0);
  const termPart = cited.length > 0
    ? ' · 依据 ' + cited.map((x) => `[${x.n}]「${plainClip(x.term, 20)}」`).join('')
    : '';
  const s = echoSnapshotOf(result, hint, unitPriceCnyPerMTok);
  const moneyTag = s.cost.this_call_cny.value === null
    ? '金额未开'
    : `估算 ${formatCny(s.cost.this_call_cny.value)}`;
  const headline = `💠 Memory ｜ 命中 ${factNumber(s.hit_count)} 条${termPart} ｜ 省 ${recallSavingRatio(result)}`
    + `（${fmtInt(factNumber(s.saved_tokens))}t）｜ ${moneyTag}`;
  const stats = `📊 汇总：注入 ${fmtInt(factNumber(s.injected_tokens))}t / 基线 ${fmtInt(factNumber(s.corpus_tokens))}t`
    + ` · 背景 ${factNumber(s.background_count)} 条（${fmtInt(factNumber(s.background_tokens))}t）`
    + ` · 今日 ${factNumber(s.today_calls)} 次 · 全部 ${factNumber(s.all_calls)} 次`;
  return { headline, stats, warnings: recallWarnings(result, hint.rollup, unitPriceCnyPerMTok), mode_line: buildRecallModeLine(result) };
}

/** 统计汇总四行：字段全部来自 RecallResult / RecallHint，零新增计算（除展示派生比例） */
export function buildRecallStatLines(result: RecallResult, hint: RecallHint): string[] {
  const s = echoSnapshotOf(result, hint, hint.money?.unit_price_cny_per_mtok ?? null);
  return [
    `命中：${factNumber(s.hit_count)} 条（${fmtInt(factNumber(s.payload_tokens))}t） · 背景 ${factNumber(s.background_count)} 条（${fmtInt(factNumber(s.background_tokens))}t） · 扫描 ${fmtInt(factNumber(s.scanned_memories))} 条`,
    `用量：本次注入 ${fmtInt(factNumber(s.injected_tokens))}t / 全量基线 ${fmtInt(factNumber(s.corpus_tokens))}t · 预算 ${result.budget.status}（软 ${fmtInt(result.budget.soft)} / 警 ${fmtInt(result.budget.warn)} / 硬 ${fmtInt(result.budget.hard)}t）`,
    `省量：${fmtInt(factNumber(s.saved_tokens))}t（${recallSavingRatio(result)}） · ` + (s.cost.this_call_cny.value === null
      ? '金额未开'
      : `估算 ${formatCny(s.cost.this_call_cny.value)}（省 ${formatCny(s.cost.saved_cny.value)}）`),
    s.cost.today_cny.value === null || s.cost.all_cny.value === null
      ? `累计：今日 ${factNumber(s.today_calls)} 次 · 全部 ${factNumber(s.all_calls)} 次（旧记录缺用量，累计金额不可核算）`
      : `累计：今日 ${factNumber(s.today_calls)} 次（${formatCny(s.cost.today_cny.value)}） · 全部 ${factNumber(s.all_calls)} 次（${formatCny(s.cost.all_cny.value)}）`,
  ];
}

/** 相关度 5 格字符条：零样式做层级，不赌客户端是否放行内联 style */
function scoreBar(score: number): string {
  const filled = Math.max(0, Math.min(5, Math.round(score * 5)));
  return '▮'.repeat(filled) + '▯'.repeat(5 - filled);
}

/**
 * RAG 编号依据：hits[i] → [i+1]，1-based，按返回顺序（与 score 降序一致）。
 * hits=0 时不产出任何 [n]；无 matched_terms 时不写 🎯、不谎称语义命中。
 */
export function buildRecallCitationLines(
  result: RecallResult,
  markup: HitMarkup,
  clip: (s: string, maxChars: number) => string,
  maxChars = 120,
): string[] {
  return result.hits.map((h, i) => {
    const clipped = clip(h.content, maxChars);
    const body = markHitFragments(clipped, h.matched_terms, markup);
    const terms = displayTerms(h.matched_terms, h.content, 3);
    const why = terms.length > 0
      ? ' 🎯 命中' + terms.map((x) => `「${clip(x, 20)}」`).join('')
      : '';
    const note = terms.length > 0 ? '' : ' · 无字面重合，仅按相关度参考';
    return `[${i + 1}] ${body}（${h.layer}·${h.decay_class} · ${h.score.toFixed(2)} ${scoreBar(h.score)}）${why}${note}`;
  });
}

/** 统计汇总 + 编号依据两段的正文（HTML / 纯 Markdown 两档共用，只有高亮载体不同） */
function buildRecallEchoBody(
  result: RecallResult,
  hint: RecallHint,
  markup: HitMarkup,
  clip: (s: string, maxChars: number) => string,
): string {
  const stats = buildRecallStatLines(result, hint).map((l) => `- ${l}`).join('\n');
  const citeBlock = result.hits.length > 0
    ? `**🎯 本次用上的依据**\n\n${buildRecallCitationLines(result, markup, clip).map((l) => `- ${l}`).join('\n')}`
    : '';
  return `**📊 本次召回统计汇总**\n\n${stats}${citeBlock ? `\n\n${citeBlock}` : ''}`;
}

/* ---------- 聊天窗口明细：四段平铺纯 Markdown（2026-11-21 起三档统一零 HTML 标签） ---------- */

/** 纯 Markdown 不转义 HTML（客户端如 DSH 只渲染 Markdown，转义串会原样露出 &lt;） */
function plainClip(s: string, maxChars: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > maxChars ? `${one.slice(0, maxChars)}…` : one;
}

export interface RecallMarkdownOpts {
  /**
   * @deprecated 2026-11-21 用户拍板「禁止用 HTML」后，`buildRecallMarkdown` 恒为零 HTML 纯 Markdown
   * （html-details / markdown-full / markdown-compact 三档统一），本参数只为兼容旧调用方保留、
   * 已不再改变输出形态。真 HTML 折叠块（`<details>`/`<summary>`）改由 `buildRecallBubbleMarkdown`
   * 在 bubble-details 档单独生成（2026-11-26）。
   */
  htmlDetails?: boolean;
}

/* ---------- 批次59（方案 C）：回显里的「命中片段」高亮 ---------- */

/**
 * 高亮载体：html = `<mark>`（折叠档 / 明细页）；markdown = `**「」**`（纯 Markdown 档不引入 HTML 标签）；
 * plain = 原样（不做任何装饰，供不需要高亮的调用方）。
 */
export type HitMarkup = 'html' | 'markdown' | 'plain';

export interface RecallHitStyle {
  markup: HitMarkup;
  /**
   * 段标题里的一句话读法说明（`🧠 命中记忆 3 条（120t）｜ 黄色 = …`）。
   * **只在本次命中里真的存在 matched_terms 时追加**——没有命中词就不解释，
   * 也保证旧账本（无 matched_terms）的回显逐字不变。
   */
  readingHint?: string;
}

/**
 * 把命中词在给定文本里标出来（纯文本切片拼接，绝不用 innerHTML）。
 * 未命中 / 无 terms / 词已被截断切掉 → 原样返回，**不硬标**（§0 诚实约束）。
 */
export function markHitFragments(text: string, terms: string[] | undefined, markup: HitMarkup): string {
  if (markup === 'plain' || !terms || terms.length === 0) return text;
  const spans = pickHitSpans(terms, text);
  if (spans.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const sp of spans) {
    out += text.slice(cursor, sp.start);
    const seg = text.slice(sp.start, sp.end);
    out += markup === 'html' ? `<mark>${seg}</mark>` : `**「${seg}」**`;
    cursor = sp.end;
  }
  return out + text.slice(cursor);
}

/** 四段明细的结构：标题 + 逐条正文（不含列表符号，由各自的渲染器补） */
export interface RecallSection {
  title: string;
  lines: string[];
}

/**
 * 四段明细的唯一数据口径（批次33 抽出，聊天 Markdown / 本机明细页共用）：
 * 项目背景 / 命中记忆 / Token 用量 / 省钱与费用。clip 只管「截断 + 是否 HTML 转义」，数字完全同源。
 */
export function buildRecallSections(
  result: RecallResult,
  hint: RecallHint,
  unitPriceCnyPerMTok: number | null,
  clip: (s: string, maxChars: number) => string,
  maxChars = 120,
  hitStyle: RecallHitStyle = { markup: 'plain' },
): RecallSection[] {
  const s = echoSnapshotOf(result, hint, unitPriceCnyPerMTok);
  const t = {
    payload_tokens: factNumber(s.payload_tokens),
    background_tokens: factNumber(s.background_tokens),
    injected_tokens: factNumber(s.injected_tokens),
    corpus_tokens: factNumber(s.corpus_tokens),
    saved_tokens: factNumber(s.saved_tokens),
    budget_trimmed_tokens: factNumber(s.budget_trimmed_tokens),
  };
  const bg = result.background;
  const r = hint.rollup;
  const price = s.cost.unit_price_cny_per_mtok.value;

  const bgLines = bg.items.length > 0
    ? bg.items.map((it) => `[${it.category}] ${clip(it.content, maxChars)}`)
    : ['无（minimal 模式或账本暂无可用背景）'];

  // 批次59：本次是否真的有「命中依据」——没有就不高亮、不解释、不写 🎯 空标签
  const hasTerms = result.hits.some((h) => (h.matched_terms?.length ?? 0) > 0);
  const hitLines = result.hits.length > 0
    ? result.hits.map((h) => {
        const clipped = clip(h.content, maxChars);
        const body = markHitFragments(clipped, h.matched_terms, hitStyle.markup);
        const terms = displayTerms(h.matched_terms, h.content, 3);
        // 🎯 命中词 = 回答「为什么是它」；没有共有词时整段不出现
        const why = terms.length > 0
          ? ' 🎯 命中' + terms.map((x) => `「${clip(x, 20)}」`).join('')
          : '';
        // REQ-014 / T2：合并后的最新版才追加中性标注——正文（clipped）与数字一字不动，
        // 标注只是附在行尾的元信息；非 superseded 命中输出逐字不变（守恒）。
        const note = supersedeNote(h);
        return `[${h.layer}/${h.decay_class}] ${body}（相关度 ${h.score.toFixed(2)}）${why}${note ? ` ${note}` : ''}`;
      })
    : [`未命中（扫描 ${fmtInt(factNumber(s.scanned_memories))} 条，未注入命中内容）`];

  const tokenLines = [
    `本次注入：${fmtInt(t.injected_tokens)}t（命中 ${fmtInt(t.payload_tokens)}t + 背景 ${fmtInt(t.background_tokens)}t）`,
    `全量基线：${fmtInt(t.corpus_tokens)}t（项目全部可读记忆）`,
    `预算裁剪：${fmtInt(t.budget_trimmed_tokens)}t（${result.budget.status}；软 ${fmtInt(result.budget.soft)}t / 告警 ${fmtInt(result.budget.warn)}t / 硬 ${fmtInt(result.budget.hard)}t）`,
    `扫描记忆：${fmtInt(factNumber(s.scanned_memories))} 条`,
  ];

  const saveLines: string[] = [];
  if (price === null) {
    saveLines.push(`本次省：${fmtInt(t.saved_tokens)}t（金额未开：未设置单价，全局参数页可设 ¥/百万预算单位 t）`);
    saveLines.push(`今日：${factNumber(s.today_calls)} 次，省 ${s.today_saved_tokens.value === null ? '不可核算（旧记录缺省量）' : `${fmtInt(s.today_saved_tokens.value)}t`}`);
    saveLines.push(`全部：${factNumber(s.all_calls)} 次，省 ${s.all_saved_tokens.value === null ? '不可核算（旧记录缺省量）' : `${fmtInt(s.all_saved_tokens.value)}t`}`);
  } else {
    saveLines.push(`本次：估算花费 ${formatCny(s.cost.this_call_cny.value)}（省 ${formatCny(s.cost.saved_cny.value)}；省 ${fmtInt(t.saved_tokens)}t）`);
    saveLines.push(`今日：${factNumber(s.today_calls)} 次，估算花费 ${formatCny(s.cost.today_cny.value)}（省 ${s.today_saved_tokens.value === null ? '不可核算' : formatCny(costOf(s.today_saved_tokens.value, price))}）`);
    saveLines.push(`全部：${factNumber(s.all_calls)} 次，估算花费 ${formatCny(s.cost.all_cny.value)}（省 ${s.all_saved_tokens.value === null ? '不可核算' : formatCny(costOf(s.all_saved_tokens.value, price))}）`);
    saveLines.push(`单价：${formatCny(price)}/百万预算单位 t（用户在全局参数页设置，非厂商账单）`);
    saveLines.push('金额口径：本地预算单位 t（estTokens = 字符数 / CHARS_PER_BUDGET_UNIT）× 单价，为估算值，不是网关真实 usage 账单。');
  }
  if (r.today_legacy_calls > 0) {
    saveLines.push(`今日含 ${r.today_legacy_calls} 次旧记录（无省量字段，金额按载荷下限计）`);
  }

  const hitTitle = `💠 命中记忆 ${factNumber(s.hit_count)} 条 (${fmtInt(t.payload_tokens)}t)`;
  return [
    { title: `📎 项目背景 ${factNumber(s.background_count)} 条 (${fmtInt(t.background_tokens)}t)`, lines: bgLines },
    {
      // 读法说明只在真有命中词时追加：旧的/无语义的命中（matched_terms 为空）标题逐字不变
      title: hasTerms && hitStyle.readingHint ? `${hitTitle}｜ ${hitStyle.readingHint}` : hitTitle,
      lines: hitLines,
    },
    { title: `⚡ Token 用量（本次注入 ${fmtInt(t.injected_tokens)}t）`, lines: tokenLines },
    { title: `💰 省钱与费用（本次省 ${fmtInt(t.saved_tokens)}t）`, lines: saveLines },
  ];
}

/**
 * 批次 RAG 组装聊天窗口明细：外层短收 summary（html 档）或两行短摘要（纯 Markdown 档）
 * → 统计汇总四行 → `[n]` 编号依据（默认可见）→ 四段明细降级为二级折叠（html 档）/ 加粗小节（纯 Markdown 档）
 * → 告警段仅在真有 warning 时生成。四段数字仍由 buildRecallSections 唯一口径提供，逐字不变。
 */
export function buildRecallMarkdown(
  result: RecallResult,
  hint: RecallHint,
  unitPriceCnyPerMTok: number | null,
  _opts: RecallMarkdownOpts = {},
): string {
  // 纯 Markdown 明细恒零 HTML；htmlDetails 仅为 legacy 调用方保留签名，折叠气泡走独立构建口。
  const clip = plainClip;
  const markup: HitMarkup = 'markdown';
  const sections = buildRecallSections(result, hint, unitPriceCnyPerMTok, clip, 120, {
    markup: 'markdown', readingHint: '加粗「」= 与本次提问重合的片段；🎯 = 命中的词',
  });
  const echoBody = buildRecallEchoBody(result, hint, markup, clip);
  // P1-5：次模式参考内容进 detail / html 档（compact 单行契约不变，不放这里）。
  const secondaryLine = secondaryDisplayLine(result, clip);
  const secondaryBlock = secondaryLine ? `\n\n**↳ 次模式参考（未并入命中）**\n\n${secondaryLine}` : '';
  const sectionBlock = sections
    .map((s) => `**${s.title}**\n\n${s.lines.map((l) => `- ${l}`).join('\n')}`)
    .join('\n\n');
  return `**${hint.line}**\n\n${echoBody}${secondaryBlock}\n\n${sectionBlock}`;
}

/** 气泡摘要：与 compact 档共用 hint.line（五段 + 告警），只去掉行首 ▶（气泡不画黑三角）。 */
export function buildRecallBubbleSummary(
  _result: RecallResult,
  hint: RecallHint,
  _unitPriceCnyPerMTok: number | null,
): string {
  return hint.line.replace(/^▶\s*/, '');
}

/**
 * 2026-11-26 气泡档：给已实测或自证可渲染折叠的宿主下发真 `<details>`。
 * 外层 summary 由 buildRecallBubbleSummary 直接取本次真实召回数据生成，不含黑三角；
 * 展开后是统计汇总 + [n] 依据 + 四段二级折叠，数字与正文仍走同一套真源。
 */
/** 气泡档渲染选项（2026-11-29 新增 flatSections）。
 *  flatSections=true：四段（项目背景/命中记忆/Token 用量/省钱与费用）不再嵌套 `<details>`，
 *  改为卡内小节（`<p><strong>` + `<ul>`）。为什么需要：SCNet 桌面端实测会把**嵌套** `<details>`
 *  提升成与外层同级的独立折叠行，导致三段内容看起来在卡片之外；客户端可用
 *  `X-Memagent-Render: fold-flat` 自证「只能折叠一层」。缺省 false = 既有嵌套形态，逐字不变。 */
export interface RecallBubbleRenderOpts {
  flatSections?: boolean;
  /** 2026-11-30（A 方案 + 两次实机回归）：本机明细页一次性链接。注意：**气泡卡内不会出现 `<a>`**——
   *  SCNet 只要在消息里见到 `<a href>` 就整条按链接预览渲染，折叠卡不显示；一行多条链接还会变成多张同样的 chip。
   *  因此这里只保留字段口径（`display.detail_url`，JSON 不参与渲染），卡内一律用文字口令反馈。
   *  无值时（TCP 8202 / 未装配票据表）行为与既有逐字一致。 */
  detailUrl?: string | null;
}

export function buildRecallBubbleMarkdown(
  result: RecallResult,
  hint: RecallHint,
  unitPriceCnyPerMTok: number | null,
  bubbleOpts: RecallBubbleRenderOpts = {},
): string {
  // HTML 上下文必须转义：命中正文来自账本，可能含 <script>/& 等，不能原样塞进标签。
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // marked 等渲染器**不解析原始 HTML 块内部的 Markdown**：直接塞 `**加粗**` / `- 列表` 会在气泡里
  // 露成字面星号与短横。这里把行内加粗转 <strong>、列表行转 <li>，正文全部产出 HTML。
  const inline = (s: string): string => esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // 2026-11-30 回归（用户实机反馈两轮）：SCNet 把每个 `<a>` 折成一条「在侧栏预览」chip；
  // 而且**消息里一出现 `<a>` 就整条按链接预览渲染，折叠卡直接不出**（第二轮「折叠卡片怎么没有了」）。
  // 所以卡内零链接：命中行不挂链接、卡底不挂入口，只留纯文本反馈口令；
  // 明细页票据仍由 mcpRecall 照签，只放在 display.detail_url（JSON 字段，不参与渲染）。
  const listHtml = (lines: string[]): string => `<ul>${lines.map((l) => `<li>${inline(l)}</li>`).join('')}</ul>`;
  /** 逐行分块：连续 `- ` 行并成一个 <ul>，其余每行一个 <p>；空行只作分隔、不产生空标签。 */
  const textHtml = (text: string): string => {
    const out: string[] = [];
    let buf: string[] = [];
    const flush = () => { if (buf.length) { out.push(`<ul>${buf.join('')}</ul>`); buf = []; } };
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line) { flush(); continue; }
      if (line.startsWith('- ')) buf.push(`<li>${inline(line.slice(2))}</li>`);
      else { flush(); out.push(`<p>${inline(line)}</p>`); }
    }
    flush();
    return out.join('\n');
  };
  const clip = plainClip;
  const echoHtml = textHtml(buildRecallEchoBody(result, hint, 'markdown', clip));
  const secondaryLine = secondaryDisplayLine(result, clip);
  const secondaryBlock = secondaryLine
    ? `\n<p><strong>↳ 次模式参考（未并入命中）</strong></p>\n<p>${inline(secondaryLine)}</p>`
    : '';
  const sections = buildRecallSections(result, hint, unitPriceCnyPerMTok, clip, 120, { markup: 'markdown' });
  const sectionBlock = sections
    .map((s) => (bubbleOpts.flatSections
      // 扁平档：标题与小节正文都留在这一个 <details> 里，不再产生嵌套折叠。
      ? `<p><strong>${inline(s.title)}</strong></p>\n${listHtml(s.lines)}`
      : `<details>\n<summary>${inline(s.title)}</summary>\n${listHtml(s.lines)}\n</details>`))
    .join('\n');
  // 整段不留空行：让 marked 把外层 <details> 当作一个完整 HTML 块渲染，不出现半截 Markdown 解析。
  const summary = buildRecallBubbleSummary(result, hint, unitPriceCnyPerMTok);
  // T1（2026-11-29）：折叠气泡档统一挂反馈入口 —— 卡片已有 feedback_hint 字段，但气泡文本档
  // 从未把它呈现出来，导致 SCNet/Qoder 侧无法回传显式反馈。hits=0 时不出现（没有可反馈的条目）。
  // 2026-11-30（实机回归二次修正）：SCNet 一旦在消息里看到 `<a href>`，就整条按链接预览渲染，
  // `<details>` 折叠卡直接不出来了（用户实测「折叠卡片怎么没有了」）。所以**卡内不出现任何 `<a>`**：
  // 2026-11-30（第四次回归，用户拍板）：**整条回显零链接**。
  // 卡内放链接 → 折叠卡被顶掉；卡后放链接 → 链接本身有问题（用户实机反馈）。
  // 所以卡内卡外都不出 `<a>`，只留纯文本口令；明细页票据仍签，但只放在 display.detail_url（JSON 不参与渲染）。
  const feedbackBlock = result.hits.length
    ? `\n<p><strong>💬 反馈入口</strong> 对某条命中回复「N 有用」或「N 没用」（N = [n] 编号），即可把该条反馈写入本机账本</p>`
    : '';
  // 2026-11-30（用户要求）：展开区**第一行**先给模式详情（完整分流口径），之后才是统计汇总与四段。
  // 单一真源：与 display.line / 明细页同一函数，不在这里重算。
  const modeDetail = buildRecallModeLine(result);
  const modeBlock = modeDetail ? `\n<p>${inline(modeDetail)}</p>` : '';
  return `<details>\n<summary>${inline(summary)}</summary>${modeBlock}\n${echoHtml}${feedbackBlock}${secondaryBlock}\n${sectionBlock}\n</details>`;
}

/**
 * 2026-11-21 用户按截图定稿：compact 档（WorkBuddy 恒走此档）**只输出一整行加粗摘要**。
 * 行首 ▶ 就是「点开看明细」的标记，展开由客户端气泡折叠卡承载；不再输出「▶ 展开本次召回明细」
 * 链接行，也不再输出「📌 链接点不开时…」提示行 —— 用户明确「这显示这些就可以了」，
 * 截图里只有摘要那一行，多出来的链接/提示都属于未按要求实现。
 * detailUrl 保留在签名里仅为兼容旧调用方（detail_url 字段仍在 payload 里给需要的客户端），
 * 但 compact markdown 不再依赖它，也不把它写进用户可见文本。
 */
export function buildRecallCompactMarkdown(hint: RecallHint, _detailUrl?: string): string {
  return `**${hint.line}**`;
}

/* ---------- 2026-11-21 用户拍板：给富媒体宿主（WorkBuddy / CodeBuddy 桌面端）下发的结构化卡片数据 ---------- */

/** 卡片展开提示小字的唯一文案（宿主直接渲染，不得改写） */
export const RECALL_CARD_HINT = '点击查阅详细内容';

/** 批次 A2：每条命中的反馈入口提示（宿主逐条渲染，N 替换为该条 [n] 编号） */
export const RECALL_FEEDBACK_HINT = '回复「N 有用」或「N 没用」反馈本条';

/**
 * P1-5（2026-11-25）：次模式「参考了什么」的人话行，三档回显唯一真源。
 * 只陈述内核真实下发的 Hint（mode / content / note），不重算、不虚构；无 Hint 返回 null，宿主不得渲染空行。
 * content 已经由内核裁到 ≤200t，这里只做展示截断，不参与 payload / 省量口径。
 */
export function secondaryDisplayLine(result: RecallResult, clip = (s: string, n: number) => plainClip(s, n)): string | null {
  const sec = result.secondary_mode_hint;
  if (!sec) return null;
  const name = RECALL_MODE_SPECS[sec.mode].name;
  const note = sec.note ? `${sec.note}：` : '次模式参考摘要：';
  return `↳ 次模式 ${name} · ${note}${clip(sec.content, 160)}`;
}

/** 卡片里的一条命中/依据（index 即回答里就地标注的 [n]，1-based） */
export interface RecallCardHit {
  index: number;
  mem_id: string;
  layer: string;
  decay_class: string;
  /** 相关度 0–1（保留 3 位，与明细页同口径） */
  score: number;
  /** 命中的共有词（无则为空数组，不编造） */
  terms: string[];
  /** 正文片段 */
  excerpt: string;
  /** 批次 A2：反馈入口提示（常量 RECALL_FEEDBACK_HINT，宿主把 N 替换为 index） */
  feedback_hint: string;
  /** 批次 A3：累计被用户确认/强化次数（无记录则省略，不补 0 伪装） */
  reinforce_count?: number;
  /** 批次 B：合并提示（本条是合并后的最新版时带上；宿主后缀渲染在摘要后） */
  supersede_note?: string;
}

/**
 * 富媒体宿主的「卡片数据结构」——直接可渲染，宿主不必再从 display.line 里拆字符串。
 * 为什么单独下发：此前卡片标题靠 Agent 手拆 display.line，任何一处漏改就会出现
 * 「文本一行、卡片另一行」两套口径；这里给结构化字段，数字与文本摘要同源。
 */
export interface RecallCardData {
  /** 本次回显事实快照指纹；宿主可回查 display.echo */
  snapshot_hash: string;
  observed_at: number;
  /** Token 与金额的质量标签，宿主不得删改 */
  token_quality: 'estimated';
  cost_quality: EchoFact<number>['quality'];
  /** 标题第一行：模式简称 ｜ 命中 ｜ 背景 ｜ 省量（已去行首 ▶，不含金额） */
  titleLine1: string;
  /** 标题第二行：金额 ｜ 今日 ｜ 全部（不含小字提示） */
  titleLine2: string;
  /** 展开提示小字（固定 RECALL_CARD_HINT） */
  hint: string;
  /**
   * 本次召回模式（2026-11-24）：展开区顶部单独一行展示，取自 buildRecallModeLine 单一真源。
   * 标题第一行只有模式简称（如「⚙ 自动」），展开后需要看到完整分流依据（如「自动（分流建议极简 · 本轮按默认口径执行）」）。
   * dispatch=null（会话视图）时为 null，宿主不要渲染这一行。
   */
  mode: string | null;
  /** 统计汇总（label/value 成对，宿主按序渲染 4–5 行） */
  summary: Array<{ label: string; value: string }>;
  /** 项目背景（逐条独立） */
  background: Array<{ category: string; mem_id: string; excerpt: string }>;
  /** 命中记忆（每条含 [n]） */
  hits: RecallCardHit[];
  /** 本次用上的依据（与 hits 同源同序，编号一一对应） */
  basis: RecallCardHit[];
  /** 告警短版（正常轮次为空数组） */
  warnings: string[];
  /**
   * P1-5：次模式参考了哪条内容（人话一行，取自内核 secondary_mode_hint）。
   * 无次模式时为 null，宿主不渲染；不进 summary 四行契约，保持统计汇总口径不变。
   */
  secondary: string | null;
  /**
   * 2026-11-30：服务端生成的固定折叠卡 HTML，模型原样传给 show_widget 的 widget_code 参数。
   * 根治「卡片每次都变」——结构/样式由本函数唯一决定，模型不再手写 widget_code。
   * 含 data-recall-card-v1 标识，fold_card_check 据此审计是否用了固定模板。
   */
  widget_code: string;
}

/** 2026-11-30 固定卡模板标识：结构版本，改样式时升版本号。 */
export const RECALL_CARD_TEMPLATE_MARK = 'data-recall-card-v1';

/**
 * 2026-11-30 生成固定折叠卡 HTML（唯一真源）。
 * 只填数字与文本，结构恒定；模型原样使用即可，不需要也不允许手写样式。
 * 遵守 show_widget 契约：语义色变量、无硬编码颜色、默认收起；出卡位置遵守 WorkBuddy 统一协议
 * （复盘后沉淀前：回答→凭证→唯一复盘→恰好一次 show_widget→唯一沉淀行，详见 WORKBUDDY_WIDGET_FLOW）。
 */
export function buildRecallWidgetCode(card: RecallCardData): string {
  const e = htmlEscape;
  const rows = (xs: Array<{ label: string; value: string }>) =>
    xs.map((s) => `<div class="s"><span>${e(s.label)}</span><span>${e(s.value)}</span></div>`).join('');
  const bg = card.background.map((b) =>
    `<li>[${e(b.category)}] ${e(b.excerpt)} <span class="m">${e(b.mem_id)}</span></li>`).join('');
  const hs = card.hits.map((h) =>
    `<li><b>[${h.index}]</b> ${e(h.excerpt)} <span class="m">${e(h.layer)} · 相关 ${h.score} · ${e(h.terms.join('/'))}</span></li>`).join('');
  const ws = card.warnings.length
    ? `<p class="w">${card.warnings.map(e).join('；')}</p>` : '';
  const sec = card.secondary ? `<p class="m">${e(card.secondary)}</p>` : '';
  const mode = card.mode ? `<p class="m">${e(card.mode)}</p>` : '';
  const title1 = e(card.titleLine1);
  const title2 = e(card.titleLine2);
  const hint = e(card.hint);
  const feedback = card.hits.length
    ? `<p class="m">${card.hits.map((h) => `<span>${h.index} 有用</span>　<span>${h.index} 没用</span>`).join('　')}</p>`
    : '';
  return `<h2 style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">本次召回统计，默认收起</h2>`
    + `<details ${RECALL_CARD_TEMPLATE_MARK} style="background:var(--card);color:var(--card-foreground);border:0.5px solid var(--border);border-radius:var(--border-radius-lg);padding:12px 16px;font-size:13px;line-height:1.6">`
    + `<summary style="cursor:pointer;font-weight:500;list-style:none">🧠 Memory ｜ ${title1}${title2 ? ` ｜ ${title2}` : ''} <span style="color:var(--muted-foreground)">${hint}</span></summary>`
    + `<div style="margin-top:12px">${mode}${sec}`
    + `<p style="font-weight:500;margin:0 0 6px">📊 本次召回统计汇总</p>${rows(card.summary)}`
    + `<p style="font-weight:500;margin:12px 0 6px">📎 项目背景</p><ol style="margin:0;padding-left:20px">${bg}</ol>`
    + `<p style="font-weight:500;margin:12px 0 6px">💠 命中记忆</p><ol style="margin:0;padding-left:20px">${hs}</ol>`
    + ws + feedback
    + `</div></details>`;
}

/**
 * 构建卡片数据结构。数字全部复用 fmtInt / formatCny / hint.money / hint.rollup（唯一真源），
 * 标题两行从 hint.line 派生而非重算——保证卡片标题与文本摘要逐字一致，不出现两套口径。
 */
export function buildRecallCardData(
  result: RecallResult,
  hint: RecallHint,
  unitPriceCnyPerMTok: number | null,
  /** 批次 B：进化状态行（富媒体宿主由调用方算好传入；缺省不加该行，非富媒体宿主不计算） */
  growth?: { label: string; value: string } | null,
): RecallCardData {
  const s = echoSnapshotOf(result, hint, unitPriceCnyPerMTok);
  const t = {
    corpus_tokens: factNumber(s.corpus_tokens),
    injected_tokens: factNumber(s.injected_tokens),
    saved_tokens: factNumber(s.saved_tokens),
    payload_tokens: factNumber(s.payload_tokens),
    background_tokens: factNumber(s.background_tokens),
  };
  const r = {
    today_calls: factNumber(s.today_calls),
    all_calls: factNumber(s.all_calls),
    today_saved_tokens: s.today_saved_tokens.value,
    all_saved_tokens: s.all_saved_tokens.value,
  };

  // 2026-12-15 五段格式：标题第一行 = 五段（模式/命中/背景/本次省/今日省），
  // 告警另起第二行，不挤进标题；仍从 hint.line 派生，保证卡片与文本摘要逐字一致。
  const parts = hint.line.replace(/^▶\s*/, '').split(' ｜ ').map((s) => s.trim()).filter(Boolean);
  const titleLine1 = parts.filter((p) => !p.startsWith('⚠')).join(' ｜ ');
  const titleLine2 = parts.filter((p) => p.startsWith('⚠')).join(' ｜ ');

  const summary: Array<{ label: string; value: string }> = [
    {
      label: 'Token',
      value: `语料 ${fmtInt(t.corpus_tokens)}t → 注入 ${fmtInt(t.injected_tokens)}t，`
        + `省 ${fmtInt(t.saved_tokens)}t（命中 ${fmtInt(t.payload_tokens)}t ｜ 背景 ${fmtInt(t.background_tokens)}t）`,
    },
    {
      label: '费用',
      value: s.cost.this_call_cny.value === null
        ? '金额未开（未设置单价）'
        : `本次 ${formatCny(s.cost.this_call_cny.value)}，省 ${formatCny(s.cost.saved_cny.value)}`,
    },
    {
      label: '今日',
      value: s.cost.today_cny.value === null
        ? `${r.today_calls} 次 ｜ 累计金额不可核算（旧记录缺用量）`
        : `${r.today_calls} 次 ｜ ${formatCny(s.cost.today_cny.value)} ｜ 省 ${r.today_saved_tokens === null ? '不可核算' : formatCny(costOf(r.today_saved_tokens, s.cost.unit_price_cny_per_mtok.value ?? 0))}`,
    },
    {
      label: '全部',
      value: s.cost.all_cny.value === null
        ? `${r.all_calls} 次 ｜ 累计金额不可核算（旧记录缺用量）`
        : `${r.all_calls} 次 ｜ ${formatCny(s.cost.all_cny.value)} ｜ 省 ${r.all_saved_tokens === null ? '不可核算' : formatCny(costOf(r.all_saved_tokens, s.cost.unit_price_cny_per_mtok.value ?? 0))}`,
    },
  ];

  const hits: RecallCardHit[] = result.hits.map((h, i) => ({
    index: i + 1,
    mem_id: h.mem_id,
    layer: h.layer,
    decay_class: h.decay_class,
    score: Math.round(h.score * 1000) / 1000,
    terms: displayTerms(h.matched_terms, h.content, 5),
    excerpt: plainClip(h.content, 160),
    feedback_hint: RECALL_FEEDBACK_HINT,
    ...(h.reinforce_count !== undefined ? { reinforce_count: h.reinforce_count } : {}),
    // 批次 B：合并提示（REQ-014 superseded 补带 + merged_from_count，无则不带）
    ...(h.superseded
      ? { supersede_note: h.merged_from_count
        ? `以最新为准（合并自 ${h.merged_from_count} 条旧记录）`
        : '以最新为准' }
      : {}),
  }));

  // 批次 B：进化状态行固定最后（调用方未传则不加，四行口径不变）
  if (growth) summary.push({ label: growth.label, value: growth.value });

  const card: RecallCardData = {
    snapshot_hash: s.snapshot_hash,
    observed_at: s.observed_at,
    token_quality: 'estimated',
    cost_quality: s.cost.this_call_cny.quality,
    titleLine1,
    titleLine2,
    hint: RECALL_CARD_HINT,
    // 复用 buildRecallModeLine（与 display.markdown / 明细页同一真源），不另立模式文案
    mode: buildRecallModeLine(result),
    summary,
    background: result.background.items.map((it) => ({
      category: it.category,
      mem_id: it.mem_id,
      excerpt: plainClip(it.content, 160),
    })),
    hits,
    basis: hits,
    warnings: recallWarnings(result, hint.rollup, unitPriceCnyPerMTok),
    secondary: secondaryDisplayLine(result),
    widget_code: '',
  };
  // 2026-11-30：固定模板由服务端生成，模型只原样传，不再手写 → 卡片结构恒定
  card.widget_code = buildRecallWidgetCode(card);
  return card;
}

/* ---------- 本机召回明细页（批次33-C）：聊天里点链接展开，页面自己支持真折叠 ---------- */

export interface RecallDetailPageMeta {
  project_id: string;
  query: string;
  /** 调用方标识（批次15），页面标注「本次由 X 触发」 */
  client?: string;
  issuedAt: number;
  /** 票据过期时刻（由 RecallDetailTickets 决定，页面文案与真实过期一致） */
  expiresAt: number;
  /** 明细正文截断字数（页面明示，不假装全文） */
  clipChars?: number;
  /** R0-T：与服务端 display.echo 同一份快照指纹与观测时间 */
  snapshot_hash?: string;
  observed_at?: number;
}

/** 记忆内容进 HTML 前必须转义：正文里的尖括号不得破坏折叠结构 */
export function htmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function localTimeLabel(ms: number): string {
  return `${new Date(ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（UTC+08:00）`;
}

/**
 * 批次 RAG（T4）· 明细页单条命中卡：编号即正文引用 `[n]`，`id="hit-n"` 供 `/recall/<id>#hit-n` 直达。
 * 相关度用字符条（零依赖）而非色块；「复制引用」「有用/没用」都是**本地交互**——
 * 页面不含 MCP 令牌，反馈只生成可粘贴的 `feedback(...)` 指令文本，绝不冒充已生效。
 */
function hitCardHtml(h: Hit, index: number, maxChars: number): string {
  const n = index + 1;
  const body = markHitFragments(htmlEscape(plainClip(h.content, maxChars)), h.matched_terms, 'html');
  const terms = displayTerms(h.matched_terms, h.content, 3);
  const why = terms.length > 0
    ? `<p class="why">🎯 命中${terms.map((x) => `「${htmlEscape(plainClip(x, 20))}」`).join('')}</p>`
    : '<p class="why none">无字面重合，仅按相关度参考</p>';
  // mem_id 只在「纯安全字符」时才写进 onclick，否则隐藏反馈按钮——绝不把未经校验的 id 拼进脚本
  const safeId = /^[A-Za-z0-9_-]{1,64}$/.test(h.mem_id) ? h.mem_id : '';
  // REQ-014 / T2：合并后的最新版加一个中性徽标 + 一行说明；正文不动、编号不改
  const note = supersedeNote(h);
  const supBadge = note ? '<span class="badge sup">最新版</span>' : '';
  const supLine = note ? `<p class="supnote">${htmlEscape(note)}</p>` : '';
  const fb = safeId
    ? `<div class="fb"><button type="button" class="mini" data-mm-feedback="${safeId}" data-mm-verdict="confirm">这条有用</button>`
      + `<button type="button" class="mini" data-mm-feedback="${safeId}" data-mm-verdict="reject">这条没用</button>`
      + '<pre class="fbtxt" hidden></pre></div>'
    : '<p class="why none">该条 id 含非安全字符，已隐藏反馈按钮（不编造 id）。</p>';
  return `<article class="hit" id="hit-${n}">
<p class="hithead"><span class="badge num">[${n}]</span><span class="badge">${htmlEscape(h.layer)}</span><span class="badge">${htmlEscape(h.decay_class)}</span>${supBadge}<span class="rel">相关度 ${h.score.toFixed(2)} <span class="bar">${scoreBar(h.score)}</span></span><button type="button" class="mini" data-mm-copy="[${n}]">复制引用 [${n}]</button></p>
<p class="hitbody">${body}</p>
${why}
${supLine}
${fb}
</article>`;
}

/**
 * 渲染一次性本机明细页（批次 RAG T4 重构）：
 * 顶部状态条 → 统计汇总卡（四组字段，明细页可用真 `<table>`）→ `[n]` 编号命中卡（`id="hit-n"` 锚点、
 * 相关度条、层/热度徽标、`<mark>` 高亮、🎯 命中词、复制引用、就地反馈）→ 背景/用量/费用三段折叠
 * （折叠状态写 `localStorage`，同源仅本机）→ 页脚口径说明。
 * 纯字符串输出，不依赖模板引擎；所有动态内容走 htmlEscape；不含令牌、外部资源与远端脚本。
 */
export function buildRecallDetailPage(
  result: RecallResult,
  hint: RecallHint,
  unitPriceCnyPerMTok: number | null,
  meta: RecallDetailPageMeta,
  /** P2-17：CSP nonce（只允许本页这一段内联脚本执行；事件处理器改为 data-* + 监听） */
  nonce = '',
): string {
  const clipChars = meta.clipChars ?? 400;
  const facts = echoSnapshotOf(result, hint, unitPriceCnyPerMTok);
  const sections = buildRecallSections(
    result, hint, unitPriceCnyPerMTok, (s, n) => htmlEscape(plainClip(s, n)), clipChars,
    { markup: 'html', readingHint: '黄色 = 与本次提问重合的片段；🎯 = 命中的词' },
  );
  const hasTerms = result.hits.some((h) => (h.matched_terms?.length ?? 0) > 0);
  const echo = hint.echo ?? buildRecallEchoSummary(result, hint, unitPriceCnyPerMTok);
  const summaryLines = [echo.headline, echo.stats, ...(echo.mode_line ? [echo.mode_line] : [])]
    .map((l) => `<p class="sum">${htmlEscape(l)}</p>`)
    .join('\n');
  // P1-5：次模式参考内容在明细页可见（与 detail markdown / 卡片同源同一函数，无次模式则无此行）
  const secondaryHtml = secondaryDisplayLine(result)
    ? `<p class="supnote">${htmlEscape(secondaryDisplayLine(result)!)}</p>`
    : '';
  const ttlMin = Math.max(1, Math.round((meta.expiresAt - meta.issuedAt) / 60_000));
  // 顶部状态条：命中数 / 省量% / 预算 / 生成时间 / 有效期，一行可扫读（明细页的「我在看什么」）
  // E3：只有 glance-v2（hint.state 存在）才追加六态；classic 状态条逐字不变。
  const stateNote = hint.state ? ` · 状态 ${ECHO_STATE_LABELS[hint.state.state]}` : '';
  const statusBar = `命中 ${factNumber(facts.hit_count)} 条 · 省 ${recallSavingRatio(result)}（${fmtInt(factNumber(facts.saved_tokens))}t）`
    + ` · 预算 ${result.budget.status} · 生成 ${localTimeLabel(meta.issuedAt)} · 有效期 ${ttlMin} 分钟${stateNote}`;
  // 统计汇总卡：与聊天侧 buildRecallStatLines 同一口径，按「键：值」拆成两列，不重算任何数字
  const statRows = buildRecallStatLines(result, hint).map((line) => {
    const at = line.indexOf('：');
    return at > 0 ? { k: line.slice(0, at), v: line.slice(at + 1) } : { k: '汇总', v: line };
  });
  const statTable = `<table class="stats"><tbody>${statRows
    .map((r) => `<tr><th scope="row">${htmlEscape(r.k)}</th><td>${htmlEscape(r.v)}</td></tr>`)
    .join('')}</tbody></table>`;
  const snapshotMeta = `<p class="meta">事实快照 <code>${htmlEscape(meta.snapshot_hash ?? facts.snapshot_hash)}</code> · 观测于 ${localTimeLabel(meta.observed_at ?? facts.observed_at)}</p>`;
  const warnList = echo.warnings.length > 0
    ? `<ul class="warn">${echo.warnings.map((w) => `<li>${htmlEscape(w)}</li>`).join('')}</ul>`
    : '';
  // 依据段标题沿用 buildRecallSections 的第 2 段（数字与聊天侧同源，含读法说明），正文换成编号卡
  const citesTitle = sections[1]?.title ?? `💠 命中记忆 ${factNumber(facts.hit_count)} 条 (${fmtInt(factNumber(facts.payload_tokens))}t)`;
  const citeCards = result.hits.length > 0
    ? result.hits.map((h, i) => hitCardHtml(h, i, clipChars)).join('\n')
    : `<p class="muted">未命中（扫描 ${fmtInt(factNumber(facts.scanned_memories))} 条）：本页不编造条目，也不出现任何 [n] 编号。</p>`;
  const FOLD_KEYS = ['bg', 'token', 'money'];
  const otherFolds = [sections[0], sections[2], sections[3]]
    .filter((s): s is RecallSection => Boolean(s))
    .map((s, i) => `<details data-fold="${FOLD_KEYS[i] ?? 'seg'}">\n<summary>${htmlEscape(s.title)}</summary>\n`
      + `<ul>${s.lines.map((l) => `<li>${l}</li>`).join('')}</ul>\n</details>`)
    .join('\n');
  // 批次59：把「黄色是什么意思」「没标黄是什么意思」一次说清——不解释等于让用户猜
  const legend = hasTerms
    ? `<p class="legend">🟨 黄色片段 = 与本次提问「${htmlEscape(plainClip(meta.query, 60))}」重合的部分（🎯 后是命中的词）。
没标黄的条目 = 与本次提问没有字面重合，只能按相关度参考，不代表「没用上」。</p>\n`
    : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>召回明细 ｜ MultiAgent Memory</title>
<style>
:root { color-scheme: light dark; --fg: #1f2328; --muted: #6a737d; --border: #e3e6ea; --bg: #fff; --card: #f7f8fa; }
@media (prefers-color-scheme: dark) { :root { --fg: #e6e8eb; --muted: #9aa4ae; --border: #333a41; --bg: #16181c; --card: #1d2025; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px 16px 40px; background: var(--bg); color: var(--fg);
  font: 14px/1.65 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }
main { max-width: 880px; margin: 0 auto; }
h1 { font-size: 17px; margin: 0 0 10px; }
h2 { font-size: 14px; margin: 16px 0 8px; }
.sum { margin: 2px 0; font-weight: 600; }
.meta { color: var(--muted); font-size: 12px; margin: 8px 0 18px; }
.ops { display: flex; gap: 8px; margin-bottom: 12px; }
.ops button { font: inherit; font-size: 12px; padding: 4px 10px; border: 1px solid var(--border);
  border-radius: 6px; background: var(--card); color: var(--fg); cursor: pointer; }
details { border: 1px solid var(--border); border-radius: 8px; background: var(--card); margin: 0 0 10px; padding: 0 12px; }
summary { cursor: pointer; font-weight: 600; padding: 10px 0; list-style: disclosure-closed; }
details[open] summary { list-style: disclosure-open; border-bottom: 1px solid var(--border); }
ul { margin: 8px 0 12px; padding-left: 20px; }
li { margin: 3px 0; word-break: break-word; }
.statusbar { margin: 0 0 10px; padding: 6px 10px; border: 1px solid var(--border); border-radius: 6px;
  background: var(--card); font-size: 12px; color: var(--muted); }
table.stats { width: 100%; border-collapse: collapse; margin: 10px 0 14px; font-size: 12.5px; }
table.stats th, table.stats td { border-bottom: 1px solid var(--border); padding: 6px 8px; text-align: left; vertical-align: top; }
table.stats th { width: 56px; color: var(--muted); font-weight: 600; white-space: nowrap; }
.hit { border: 1px solid var(--border); border-radius: 8px; background: var(--card); padding: 10px 12px; margin: 0 0 10px; }
.hithead { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 6px; font-size: 12px; }
.badge { border: 1px solid var(--border); border-radius: 999px; padding: 0 7px; color: var(--muted); font-size: 11.5px; }
.badge.num { color: var(--fg); font-weight: 700; border-color: var(--fg); }
.rel { color: var(--muted); }
.bar { letter-spacing: 1px; color: var(--fg); }
.hitbody { margin: 0; word-break: break-word; }
.why { margin: 6px 0 0; font-size: 12px; }
.why.none, .muted { color: var(--muted); }
.badge.sup { border-color: #b8860b; color: #8a6d00; }
.supnote { margin: 6px 0 0; padding: 6px 8px; border-left: 3px solid #b8860b; background: #fffbe6;
  color: #6b5b00; font-size: 12px; }
.fb { display: flex; gap: 6px; margin: 8px 0 0; }
button.mini { font: inherit; font-size: 11.5px; padding: 2px 8px; border: 1px solid var(--border);
  border-radius: 6px; background: var(--bg); color: var(--fg); cursor: pointer; }
.fbtxt { margin: 6px 0 0; padding: 8px; background: var(--bg); border: 1px dashed var(--border);
  border-radius: 6px; font-size: 11.5px; white-space: pre-wrap; word-break: break-all; }
.warn { margin: 0 0 12px; padding-left: 20px; font-size: 12px; color: #8a6d00; }
footer { color: var(--muted); font-size: 12px; margin-top: 18px; border-top: 1px solid var(--border); padding-top: 12px; }
code { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
mark { background: #ffe58f; color: #1f2328; padding: 0 1px; border-radius: 3px; }
.legend { margin: 0 0 14px; padding: 8px 10px; border: 1px solid #f0e0a8; border-radius: 6px;
  background: #fffbe6; color: #6b5b00; font-size: 12px; line-height: 1.6; }
@media (prefers-color-scheme: dark) {
  mark { background: #7a6320; color: #fff8d6; }
  .legend { background: #2b2716; border-color: #4a431f; color: #e8d98a; }
  .supnote { background: #2b2716; border-left-color: #b8860b; color: #e8d98a; }
  .badge.sup { border-color: #b8860b; color: #e8d98a; }
}
</style>
</head>
<body>
<main>
<h1>🧠 本次召回明细</h1>
<p class="statusbar">${htmlEscape(statusBar)}</p>
${summaryLines}
${snapshotMeta}
${secondaryHtml}
<p class="meta">项目 <code>${htmlEscape(meta.project_id)}</code> ｜ 查询「${htmlEscape(plainClip(meta.query, 80))}」${meta.client ? ` ｜ 调用方 <code>${htmlEscape(meta.client)}</code>` : ''}
<br>本链接 ${ttlMin} 分钟内有效（过期后请在聊天里让助手用 detail=true 再取一次）</p>
<h2>📊 本次召回统计汇总</h2>
${statTable}
${warnList}${legend}<div class="ops">
<button type="button" data-mm-all="true">全部展开</button>
<button type="button" data-mm-all="false">全部收起</button>
</div>
<details data-fold="cites" open>
<summary>${htmlEscape(citesTitle)}</summary>
${citeCards}
</details>
${otherFolds}
<footer>
本页与聊天里的摘要<b>数字同源</b>（同一次 recall 的服务端事实快照，未在客户端重算或补数）。
<b>保真口径</b>：命中与背景正文按 ${clipChars} 字截断（超出以「…」标示），不补写、不推测、不合并改写；URL / 数字 / 金额一律照录记忆原文，引用时请以原文为准。
<b>以最新为准</b>：标有「最新版」的条目是同一事项合并后的当前口径；同一事项出现多个版本时，以「最新版」或创建时间更晚的一条为准。
Token 为本地字符预算估算（非 provider usage）；金额按全局参数页单价换算，为估算值，非厂商账单。旧审计缺字段时显示「不可核算」，不补 0。
编号 <code>[n]</code> 与聊天正文里的引用脚标一一对应，也可用 <code>/recall/&lt;id&gt;#hit-n</code> 直达单条依据。
「这条有用 / 没用」就地写入本机记忆库（同源 POST，票据 30 分钟有效 + mem_id 白名单）；写入失败时回退为可粘贴的 <code>feedback</code> 指令文本。本页不含 MCP 令牌。
折叠状态只写本机 <code>localStorage</code>，不上传、不落账本。
链接由一次性随机 id 保护（30 分钟过期、不落盘），MCP 令牌不出现在 URL 与本页任何位置；服务只监听 127.0.0.1。
</footer>
</main>
<script${nonce ? ` nonce="${htmlEscape(nonce)}"` : ''}>
(function () {
  var KEY = 'mm.recall.detail.folds.v1';
  var st = {};
  try { st = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { st = {}; }
  var boxes = [].slice.call(document.querySelectorAll('details[data-fold]'));
  boxes.forEach(function (d) {
    var k = d.getAttribute('data-fold');
    if (Object.prototype.hasOwnProperty.call(st, k)) d.open = !!st[k];
    d.addEventListener('toggle', function () {
      st[k] = d.open;
      try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { console.warn('recall_detail_fold_save_failed', e); }
    });
  });
  function mmAll(v) { boxes.forEach(function (d) { d.open = v; }); }
  function mmCopy(text, btn) {
    var done = function (ok) {
      if (!btn) return;
      var old = btn.getAttribute('data-label') || btn.textContent;
      btn.setAttribute('data-label', old);
      btn.textContent = ok ? '已复制' : '复制失败，请手选';
      setTimeout(function () { btn.textContent = old; }, 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
    } else { done(false); }
  };
  function mmFeedback(id, verdict, btn) {
    var box = btn.parentNode.querySelector('.fbtxt');
    if (!box) return;
    var cmd = '请调用 MCP 工具 feedback：feedback(verdict="' + verdict + '", mem_id="' + id + '")';
    // 就地反馈：同源 POST 到本页票据的 /feedback（票据 + mem_id 白名单 + Origin/Host 闸门）。
    // 成功显示「已记录 ✓」；失败（过期/端口不通/被拒）如实回退成可粘贴文本，绝不假装已生效。
    fetch(location.pathname + '/feedback', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mem_id: id, verdict: verdict })
    }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok && j.ok, j: j }; });
    }).then(function (x) {
      if (x.ok) {
        box.hidden = false;
        box.textContent = '已记录 ✓';
      } else {
        box.hidden = false;
        box.textContent = cmd + '（就地写入未生效：' + (x.j.error || '请求被拒') + '；可把这一行粘到聊天里让助手执行）';
        mmCopy(cmd, btn);
      }
    }).catch(function () {
      box.hidden = false;
      box.textContent = cmd + '（就地写入不可用：本页链接可能已过期或服务未启动；把这一行粘到聊天里让助手执行）';
      mmCopy(cmd, btn);
    });
  }
  // P2-17：不在 HTML 里写 onclick（CSP 可彻底去掉 script-src 'unsafe-inline'）。
  document.addEventListener('click', function (ev) {
    var el = ev.target;
    while (el && el !== document) {
      if (el.hasAttribute && el.hasAttribute('data-mm-copy')) {
        ev.preventDefault();
        mmCopy(el.getAttribute('data-mm-copy') || '', el);
        return;
      }
      if (el.hasAttribute && el.hasAttribute('data-mm-all')) {
        ev.preventDefault();
        mmAll(el.getAttribute('data-mm-all') === 'true');
        return;
      }
      if (el.hasAttribute && el.hasAttribute('data-mm-feedback')) {
        ev.preventDefault();
        mmFeedback(el.getAttribute('data-mm-feedback') || '', el.getAttribute('data-mm-verdict') || '', el);
        return;
      }
      el = el.parentNode;
    }
  });
})();
</script>
</body>
</html>
`;
}

/** 明细页失效（未知 id / 已过期 / id 格式非法）的诚实回执：不猜数据，给两条可执行的退路 */
export function buildRecallDetailExpiredPage(): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>明细链接已失效</title>
<style>body{font:15px/1.7 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;margin:0;padding:40px 20px;color:#1f2328;background:#fff}
main{max-width:720px;margin:0 auto}h1{font-size:18px}code{font-family:ui-monospace,Consolas,monospace;background:#f2f3f5;padding:1px 4px;border-radius:4px}
</style></head><body><main>
<h1>🧠 本次召回明细链接已失效</h1>
<p>这个链接是一次性的，只在签发后 30 分钟内有效，且不落盘。有效期内没打开、或超过时间，明细就取不回来了。</p>
<p>要看明细，任选一种：</p>
<ul>
<li>回到聊天窗口，让助手「用同一个问题再检索一次并展开明细」（即 <code>recall_memory</code> 置 <code>detail=true</code>），会重新得到一份纯 Markdown 四段明细；</li>
<li>或在客户端里重新提问一次；摘要行首的「▶」就是展开标记，点开气泡折叠卡即可看当次明细（2026-11-21 起摘要行不再附明细链接）。</li>
</ul>
<p>本页面不含令牌，也不显示任何其它项目的记忆；链接本身由随机 id 把守。</p>
</main></body></html>
`;
}
