// 会话摘要（跨 Agent 会话共享 Phase 2）
//
// 诚实边界：
//   · 没有 LLM / 模型不可用 / 输出不合 schema → 回退规则摘要，source 标 heuristic，绝不冒充 llm；
//   · 每条决策/待办/文件都保留 turn_ids，指向真实 session_turns.turn_id；
//   · 摘要只读已脱敏的 L1 轮次（SessionStore 已 sanitizeL1），不碰 L0 密文。
import { ulid } from './ulid.ts';
import { routeProxy, type ProxyPick } from './llm.ts';
import type { LlmProvider } from './types.ts';
import {
  SESSION_SUMMARY_SCHEMA_VERSION,
  validateSessionSummary,
  type SessionRecord,
  type SessionSummary,
  type SessionSummaryAction,
  type SessionSummaryDecision,
  type SessionSummaryKeyFile,
  type SessionSummarySource,
  type SessionTurn,
} from './sessionTypes.ts';
import type { SessionStore } from './sessionStore.ts';

export interface SessionSummaryAuditEvent {
  session_id: string;
  project_id: string;
  source: SessionSummarySource;
  version: number;
  model?: string;
  /** 统一反代理路由来源/花费/回退原因（P1：摘要与写入同一套 routeProxy 口径） */
  proxy_source?: string;
  proxy_cost?: number;
  proxy_reason?: string;
  warnings_count: number;
}

export interface SessionSummaryResult {
  ok: boolean;
  session_id: string;
  source: SessionSummarySource;
  version: number;
  model?: string;
  summary: SessionSummary;
  warnings: string[];
  /** 本次摘要走 routeProxy 的真实选择；未走模型时不填。 */
  proxy?: { model: string | null; source: string; cost: number; fallback: boolean; reason: string };
}

export interface SessionSummaryOptions {
  provider?: LlmProvider | null;
  /** false = 只做规则摘要（handoff 即时兜底、后台省成本时使用） */
  useLlm?: boolean;
  /** true = 即使已有摘要也重新生成 */
  force?: boolean;
  now?: () => number;
  /** P1：与写入共用 routeProxy 的封顶/当日花费快照；缺省不限制低价档、不封顶。 */
  proxy?: { priceCap?: number | null; costCap?: number | null; usedToday?: number };
  onAudit?: (event: SessionSummaryAuditEvent) => void | Promise<void>;
}

const MAX_TURNS_FOR_SUMMARY = 400;
const MAX_TURN_CHARS_FOR_LLM = 12_000;
const DEFAULT_WARNING_LLM_UNAVAILABLE = 'llm_unavailable';
const DEFAULT_WARNING_LLM_INVALID = 'llm_invalid_json';

const DECISION_RE = /决定|已定|结论|采用|拍板|确定|统一|不再|不要|复用|不新建|保留|改为|选择|禁止|必须/;
const CONSTRAINT_RE = /必须|不能|禁止|不得|红线|约束|只能|绝不|不允许|上限|下限|fail-closed|不落|不写/;
const QUESTION_RE = /[？?]|待确认|待定|是否|要不要|未决|需要确认/;
const ACTION_RE = /下一步|接下来|待办|要做|需要做|计划|继续|先做|落地|实施|补齐|安排/;
const PITFALL_RE = /踩坑|坑|错误|失败|异常|风险|注意|教训|回归|损坏|丢失/;
const FILE_RE = /(?:[A-Za-z]:)?[A-Za-z0-9_@./\\-]+\.(?:ts|tsx|js|mjs|cjs|json|md|py|css|html|yml|yaml|toml|sql|sh|ps1)\b/g;

function clip(s: string, max: number): string {
  const one = String(s ?? '').replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function splitSentences(text: string): string[] {
  return String(text ?? '')
    .replace(/\r/g, '')
    .split(/(?<=[。！？!?；;])\s*|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
}

function normText(s: string): string {
  return s.replace(/[\s，。！？!?；;：:、"'“”‘’（）()【】[\]]+/g, '').toLowerCase();
}

function pushUnique<T extends { text: string }>(list: T[], item: T): void {
  const key = normText(item.text);
  if (!key) return;
  if (list.some((x) => normText(x.text) === key)) return;
  list.push(item);
}

function turnIdOf(turn: SessionTurn): string {
  return turn.turn_id;
}


/** 规则摘要：不猜事实，只从真实轮次里抽句；每条都带 turn_id。 */
export function buildHeuristicSummary(turns: readonly SessionTurn[], title = ''): SessionSummary {
  const userTurns = turns.filter((t) => t.role === 'user');
  const firstUser = userTurns[0];
  const goal = clip(firstUser?.content ?? turns[0]?.content ?? title, 200);

  const background: string[] = [];
  for (const t of userTurns.slice(0, 2)) {
    const s = clip(t.content, 160);
    if (s && !background.includes(s)) background.push(s);
  }
  if (background.length === 0) {
    const s = clip(turns[0]?.content ?? '', 160);
    if (s) background.push(s);
  }

  const decisions: SessionSummaryDecision[] = [];
  const constraints: string[] = [];
  const openQuestions: string[] = [];
  const nextActions: SessionSummaryAction[] = [];
  const keyFiles: SessionSummaryKeyFile[] = [];
  const pitfalls: string[] = [];
  const seenFiles = new Set<string>();

  for (const turn of turns) {
    const sentences = splitSentences(turn.content);
    for (const sentence of sentences) {
      const text = clip(sentence, 180);
      if (!text) continue;
      if (DECISION_RE.test(text) && !QUESTION_RE.test(text)) {
        pushUnique(decisions, { text, turn_ids: [turnIdOf(turn)] });
      }
      if (CONSTRAINT_RE.test(text) && !QUESTION_RE.test(text)) {
        if (!constraints.some((x) => normText(x) === normText(text))) constraints.push(text);
      }
      if (QUESTION_RE.test(text)) {
        if (!openQuestions.some((x) => normText(x) === normText(text))) openQuestions.push(text);
      }
      if (ACTION_RE.test(text) && !QUESTION_RE.test(text)) {
        pushUnique(nextActions, { text, turn_ids: [turnIdOf(turn)] });
      }
      if (PITFALL_RE.test(text) && !QUESTION_RE.test(text)) {
        if (!pitfalls.some((x) => normText(x) === normText(text))) pitfalls.push(text);
      }
      for (const m of sentence.matchAll(FILE_RE)) {
        const path = m[0].replace(/^[（(【[「“'"]+/, '').replace(/[，。；：、）)】\]」”'"]+$/, '');
        if (!path || path.length < 3 || seenFiles.has(path)) continue;
        // 排除纯版本号/网址；保留带路径分隔符或常见源码扩展名的真实文件
        if (/^https?:/i.test(path)) continue;
        seenFiles.add(path);
        keyFiles.push({ path, why: clip(text, 90), turn_ids: [turnIdOf(turn)] });
        if (keyFiles.length >= 8) break;
      }
    }
    if (decisions.length >= 8 && nextActions.length >= 6 && keyFiles.length >= 8) break;
  }

  const confidence = Math.min(0.55, 0.32 + decisions.length * 0.02 + (turns.length >= 4 ? 0.03 : 0));
  return {
    schema_version: SESSION_SUMMARY_SCHEMA_VERSION,
    ...(title.trim() ? { title: clip(title, 80) } : {}),
    goal,
    background: background.slice(0, 4),
    decisions: decisions.slice(0, 8),
    constraints: constraints.slice(0, 8),
    open_questions: openQuestions.slice(0, 6),
    next_actions: nextActions.slice(0, 6),
    key_files: keyFiles.slice(0, 8),
    pitfalls: pitfalls.slice(0, 6),
    status: 'in_progress',
    confidence,
  };
}

export function renderSummaryText(summary: SessionSummary): string {
  const lines: string[] = [];
  if (summary.goal) lines.push(`目标：${summary.goal}`);
  if (summary.background.length) lines.push(`背景：${summary.background.join('；')}`);
  if (summary.decisions.length) lines.push(`已定决策：${summary.decisions.map((d) => d.text).join('；')}`);
  if (summary.constraints.length) lines.push(`约束：${summary.constraints.join('；')}`);
  if (summary.open_questions.length) lines.push(`待确认：${summary.open_questions.join('；')}`);
  if (summary.next_actions.length) lines.push(`下一步：${summary.next_actions.map((a) => a.text).join('；')}`);
  if (summary.key_files.length) lines.push(`关键文件：${summary.key_files.map((f) => f.path).join('、')}`);
  if (summary.pitfalls.length) lines.push(`踩坑：${summary.pitfalls.join('；')}`);
  return lines.join('\n');
}

/** 从已存 JSON 解析摘要；坏 JSON 返回 null（调用方应重算，不静默补字段）。 */
export function parseStoredSummary(raw: string | undefined): SessionSummary | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const v = validateSessionSummary(parsed);
    return v.ok ? v.value : null;
  } catch {
    return null;
  }
}

function llmPrompt(turns: readonly SessionTurn[]): string {
  const lines: string[] = [];
  let used = 0;
  for (const t of turns) {
    const content = clip(t.content, 600);
    const line = `[t${t.seq}] ${t.role}: ${content}`;
    if (used + line.length > MAX_TURN_CHARS_FOR_LLM) break;
    used += line.length;
    lines.push(line);
  }
  return `你是会话摘要器。只输出一个 JSON 对象，不要 Markdown、不要解释。
JSON 必须满足：
{
  "schema_version": 1,
  "title": "可选，≤80字",
  "goal": "会话目标，≤200字",
  "background": ["背景事实", "..."],
  "decisions": [{"text":"已定决策","rationale":"可选理由","turn_ids":["t12"]}],
  "constraints": ["约束"],
  "open_questions": ["未决问题"],
  "next_actions": [{"text":"下一步","owner":"可选","turn_ids":["t30"]}],
  "key_files": [{"path":"src/...","why":"为什么重要","turn_ids":["t5"]}],
  "pitfalls": ["踩坑/错误/风险"],
  "status": "in_progress|done|blocked",
  "confidence": 0.0
}
规则：
- 只依据下面的真实轮次，不补不存在的事实；
- turn_ids 使用 t<seq> 形式（如 t12），必须来自下面出现过的轮次；
- 没有内容的数组就返回 []，不要编造；
- 决策只收已经明确拍板/采用的结论，不把建议当决策。

轮次（已脱敏）：
${lines.join('\n')}`;
}

function parseLlmJson(text: string): unknown {
  const raw = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return JSON.parse(raw.slice(start, end + 1)) as unknown;
}

function mapLlmTurnIds(summary: SessionSummary, turns: readonly SessionTurn[]): SessionSummary {
  const seqToId = new Map<number, string>();
  for (const t of turns) seqToId.set(t.seq, t.turn_id);
  const idSet = new Set(turns.map((t) => t.turn_id));
  const mapIds = (ids: string[]): string[] => {
    const out: string[] = [];
    for (const id of ids) {
      const m = /^t(\d+)$/.exec(id.trim());
      const mapped = m ? seqToId.get(Number(m[1])) : (idSet.has(id) ? id : undefined);
      if (mapped && !out.includes(mapped)) out.push(mapped);
    }
    return out;
  };
  return {
    ...summary,
    decisions: summary.decisions.map((d) => ({ ...d, turn_ids: mapIds(d.turn_ids) })),
    next_actions: summary.next_actions.map((a) => ({ ...a, turn_ids: mapIds(a.turn_ids) })),
    key_files: summary.key_files.map((f) => ({ ...f, turn_ids: mapIds(f.turn_ids) })),
  };
}

async function buildLlmSummary(
  provider: LlmProvider,
  turns: readonly SessionTurn[],
  title: string,
  requestId: string,
  proxy: SessionSummaryOptions['proxy'] = {},
): Promise<{ summary: SessionSummary; model: string; pick: ProxyPick } | { error: string; pick: ProxyPick }> {
  let pick: ProxyPick;
  try {
    pick = routeProxy(
      provider.listModels(),
      proxy.priceCap ?? null,
      proxy.costCap ?? null,
      proxy.usedToday ?? 0,
    );
  } catch {
    return {
      error: DEFAULT_WARNING_LLM_UNAVAILABLE,
      pick: { model: null, source: 'agent:local', cost: 0, fallback: true, reason: '模型列表不可读' },
    };
  }
  if (!pick.model) return { error: DEFAULT_WARNING_LLM_UNAVAILABLE, pick };
  try {
    const resp = await provider.call(pick.model, llmPrompt(turns), { request_id: requestId, usage: 'session_summary' });
    const parsed = parseLlmJson(resp.text);
    if (!parsed) return { error: DEFAULT_WARNING_LLM_INVALID, pick };
    const validated = validateSessionSummary(parsed);
    if (!validated.ok) return { error: DEFAULT_WARNING_LLM_INVALID, pick };
    const withTitle = validated.value.title ? validated.value : { ...validated.value, ...(title ? { title: clip(title, 80) } : {}) };
    return { summary: mapLlmTurnIds(withTitle, turns), model: pick.model, pick };
  } catch {
    return { error: DEFAULT_WARNING_LLM_UNAVAILABLE, pick };
  }
}

/**
 * 生成/刷新一个会话的摘要。只写 sessions 的摘要列，不改轮次、可见性与正文。
 * 已存在摘要且 force=false 时直接返回旧摘要（不写审计）。
 */
export async function summarizeSession(
  store: SessionStore,
  sessionId: string,
  opts: SessionSummaryOptions = {},
): Promise<SessionSummaryResult | null> {
  const detail = store.getSession(sessionId, { includeTurns: true, turnLimit: MAX_TURNS_FOR_SUMMARY });
  if (!detail) return null;
  const { session, turns } = detail;
  const existing = parseStoredSummary(session.summary_json);
  if (!opts.force && existing && session.summary_source !== 'none') {
    return {
      ok: true,
      session_id: session.session_id,
      source: session.summary_source,
      version: session.summary_version ?? 1,
      ...(session.summary_model ? { model: session.summary_model } : {}),
      summary: existing,
      warnings: [],
    };
  }
  if (turns.length === 0) return null;

  const warnings: string[] = [];
  let summary = buildHeuristicSummary(turns, session.title);
  let source: SessionSummarySource = 'heuristic';
  let model: string | undefined;
  let proxyPick: ProxyPick | undefined;

  if (opts.useLlm !== false && opts.provider) {
    const llm = await buildLlmSummary(opts.provider, turns, session.title, `req_sesssum_${ulid()}`, opts.proxy);
    proxyPick = llm.pick;
    if ('summary' in llm) {
      summary = llm.summary;
      source = 'llm';
      model = llm.model;
    } else {
      warnings.push(llm.error);
    }
  } else {
    warnings.push(DEFAULT_WARNING_LLM_UNAVAILABLE);
  }

  const version = (session.summary_version ?? 0) + 1;
  const confidence = typeof summary.confidence === 'number'
    ? summary.confidence
    : (source === 'llm' ? 0.7 : 0.4);
  const updated = store.setSummary(session.session_id, {
    summary_json: JSON.stringify(summary),
    summary_text: renderSummaryText(summary),
    summary_version: version,
    summary_source: source,
    ...(model ? { summary_model: model } : {}),
    summary_confidence: confidence,
  });
  if (!updated) return null;
  try {
    await opts.onAudit?.({
      session_id: session.session_id,
      project_id: session.project_id,
      source,
      version,
      ...(model ? { model } : {}),
      ...(proxyPick ? {
        proxy_source: proxyPick.source,
        proxy_cost: proxyPick.cost,
        proxy_reason: proxyPick.reason,
      } : {}),
      warnings_count: warnings.length,
    });
  } catch {
    // 审计失败不阻断摘要落库；由调用方日志兜底
  }
  return {
    ok: true,
    session_id: session.session_id,
    source,
    version,
    ...(model ? { model } : {}),
    summary,
    warnings,
    ...(proxyPick ? { proxy: { ...proxyPick } } : {}),
  };
}

/** 摘要列表/交接包用的一行摘要；没有摘要时返回空串，不编造。 */
export function summaryExcerpt(session: SessionRecord, max = 180): string {
  const parsed = parseStoredSummary(session.summary_json);
  if (parsed) {
    const parts: string[] = [];
    if (parsed.goal) parts.push(parsed.goal);
    if (parsed.decisions.length) parts.push(`决策：${parsed.decisions.slice(0, 2).map((d) => d.text).join('；')}`);
    if (parsed.next_actions.length) parts.push(`下一步：${parsed.next_actions.slice(0, 2).map((a) => a.text).join('；')}`);
    return clip(parts.join('｜') || parsed.goal, max);
  }
  return clip(session.summary_text ?? '', max);
}

/** 供后台任务批量补摘要；只处理空闲会话，不阻塞扫描。 */
export async function summarizeStaleSessions(
  store: SessionStore,
  opts: SessionSummaryOptions & { limit?: number; minIdleMs?: number; projectId?: string } = {},
): Promise<SessionSummaryResult[]> {
  const rows = store.listSummaryCandidates({ limit: opts.limit ?? 3, minIdleMs: opts.minIdleMs, projectId: opts.projectId });
  const out: SessionSummaryResult[] = [];
  for (const row of rows) {
    const r = await summarizeSession(store, row.session_id, opts);
    if (r) out.push(r);
  }
  return out;
}