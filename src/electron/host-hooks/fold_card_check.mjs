#!/usr/bin/env node
// Stop 钩子：召回回显合规审计（2026-11-30 根治版）
//
// 【为什么不再阻断/回灌】
// 旧版（2026-11-23~29）把「卡片后正文」升级为 exit 2 硬阻断，其余项用 additionalContext 提醒。
// 实测宿主（WorkBuddy）不传 stop_hook_active：无论 continue:false 还是 additionalContext，
// 都会被当成新的 user 消息回灌 → 模型为「响应反馈」重写整条回答 → 又出卡 → 又卡后文字
// → 再阻断。2026-11-30 审计日志一天内 6 次 block:card-after-text（10:58/15:32/19:37/21:07/21:43/22:24），
// 每次都是一次完整重写（重复 recall + 重复出卡 + 重复复盘），用户手动 Stop 才终止。
// 10 分钟去重（block-once-skip）只把「无限」收成「多次」，不是根治。
//
// 2026-11-30 根治契约：
//   hook 只做只读审计——任何情况都输出 {continue:true} 且【不带 hookSpecificOutput】，
//   零阻断、零 stderr 回灌、零 additionalContext 注入 → 结构上不可能触发新一轮。
//   违规仍写 fold-card-check-audit.jsonl（decision=echo-*），供观察与统计，不再试图当场纠正。
//   约束力前移到生成侧：display.card.widget_code（服务端固定模板，模型原样传）+ recallEchoNote 指令。
//
// fail-open：任何异常静默放行。
// 事件读取：从 stdin(fd 0) 读宿主注入的 JSON。
// 审计：fold-card-check-audit.jsonl（dataRoot/logs/）。
import { readFileSync, appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PASS = { continue: true };
const LOG_PREFIX = '[fold_card_check] ';
const MAX_RECENT_LINES = 600;

// ── 正则模式 ───────────────────────────────────────────────────────────────
const RECALL_CREDENTIAL = /🔎\s*(?:本轮召回|召回凭证)[：:]\s*req_[0-9A-Z]+/;
const RECALL_ZERO_CRED = /⚠\s*本轮召回零命中/;
const HAND_DRAWN_TRIANGLE = /[▶▸▾◄]/;
const CARD_AFTER_PREFIX = '卡片后仍有 assistant 正文';
const CARD_DUP_PREFIX = '卡片前后两段正文重复';
// 2027-01-01 用户最终定版：卡片位置 = 复盘后、沉淀前。
// 完整顺序：主要回答 → 凭证行 → 唯一复盘 → 恰好一次 show_widget → 唯一一行「沉淀：…」。
// 卡前/卡后正文合起来才是本轮完整回答；卡后只允许沉淀行，不允许重写回答/复盘或写确认语。
// 这样与 agent loop「工具返回后必再产生一条 assistant 消息」一致，从结构上杜绝重复输出与钩子回灌。
const MIN_DUP_CHARS = 80;    // 卡前/卡后任一短于 80 字（进度语、一句确认）不参与重复判定
const DUP_MIN_LCS = 60;      // 公共子串 ≥60 字才算「同一段被复制」
const DUP_MIN_RATIO = 0.25;  // 且占较短一方 ≥25%
const CONFIRM_TAIL = /(卡片已|卡已输出|已作为|见上|卡后零文字)/;
const SEDIMENT_LINE = /^沉淀[:：]\s*.+/;
// 固定模板标识（服务端 buildRecallWidgetCode 生成），用于审计「模型是否原样传模板」
const FIXED_CARD_MARK = 'data-recall-card-v1';
const HOST_BLOCK_TAGS = [
  'system-reminder', 'cb_summary', 'conversation_history_summary', 'task-notification',
  'previous_tool_call', 'previous_assistant_message', 'previous_user_message',
  'teammate-message', 'image_local_path', 'user_info', 'identity_context',
  'memory_and_skills_reminder', 'current-expert', 'craft_mode', 'additional_data',
  'current_time', 'environment_context', 'error_recovery',
];
const HOST_BLOCK_RE = new RegExp(`<(${HOST_BLOCK_TAGS.join('|')})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, 'gi');
const HOST_TAG_RE = new RegExp(`<(${HOST_BLOCK_TAGS.join('|')})\\b`, 'i');
const USER_QUERY_RE = /<user_query\b[^>]*>([\s\S]*?)<\/user_query>/gi;
const CONTINUATION_RE = /^\s*Please continue with the conversation based on the summarized context above\b/i;
const FEEDBACK_MARKERS = [
  'stop hook feedback',
  '【复盘补漏】',
  '本轮回答尚未输出「本次会话复盘」',
  '【折叠卡违规',
];
// 2026-12-29：同一轮出现多段复盘标题 → 重复输出审计。
const REVIEW_TITLE_GLOBAL = /^#{2,4}\s*(?:本次会话复盘|本次问题复盘|本次复盘|会话复盘|问题复盘)\s*$/gm;
// 有界递归解析：WorkBuddy/宿主可能把事件嵌套在对象/数组/字符串化 JSON 中。
const MAX_WALK_DEPTH = 8;
const MAX_WALK_NODES = 5000;

/** 保留导出：历史调用方/测试仍引用；根治版不再据此阻断，只用于分类审计。 */
export function pickBlockingIssues(issues) {
  return issues.filter((i) => typeof i === 'string' && i.startsWith(CARD_AFTER_PREFIX));
}

// ── 数据根解析 ─────────────────────────────────────────────────────────────
function legacyBase() {
  const appdata = process.env.APPDATA || process.env.LOCALAPPDATA;
  return appdata ? join(appdata, 'MultiAgent Memory') : join(homedir(), '.config', 'multiagent-memory');
}
function dataRoot() {
  try {
    const p = JSON.parse(readFileSync(join(legacyBase(), 'data-root.json'), 'utf8'));
    if (p && typeof p.root === 'string' && p.root.trim()) return p.root;
  } catch { /* 回落老位置 */ }
  return legacyBase();
}

// ── 审计探针 ───────────────────────────────────────────────────────────────
function audit(line) {
  try {
    const file = join(dataRoot(), 'logs', 'fold-card-check-audit.jsonl');
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, line + '\n', 'utf8');
  } catch { /* 探针失败不影响钩子 */ }
}
function log(msg) { process.stderr.write(LOG_PREFIX + msg + '\n'); }
/** 唯一出口：只写审计 + 纯 continue，绝不带 hookSpecificOutput（否则宿主回灌触发新一轮）。 */
function pass(tag = 'pass', detail = '', extra = null) {
  audit(JSON.stringify({
    at: new Date().toISOString(),
    decision: tag,
    ...(detail ? { reason: detail } : {}),
    ...extra,
  }));
  process.stdout.write(JSON.stringify(PASS));
}

// ── 阻断去重纯函数（旧版遗留，保留供历史回归；根治版不再阻断、不读写状态文件） ──
const BLOCK_WINDOW_MS = 10 * 60 * 1000;

export function blockedRecently(prev, tp, now) {
  if (!prev || typeof prev !== 'object') return false;
  if (prev.tp !== tp) return false;
  const at = typeof prev.at === 'number' ? prev.at : 0;
  return now - at >= 0 && now - at < BLOCK_WINDOW_MS;
}

// ── 转录解析 ───────────────────────────────────────────────────────────────
function parseLines(lines) {
  return lines.map((line) => {
    const t = line.trim();
    if (!t) return null;
    try { return JSON.parse(t); } catch { return null; }
  });
}
function parseMaybeJsonString(value) {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  if (!t || (t[0] !== '{' && t[0] !== '[') || t.length > 2_000_000) return null;
  try { return JSON.parse(t); } catch { return null; }
}
/** 有界遍历嵌套对象/数组/字符串化 JSON，回调所有对象节点。 */
function walkNested(value, visit, depth = 0, state = { count: 0 }) {
  if (depth > MAX_WALK_DEPTH || state.count > MAX_WALK_NODES) return;
  if (typeof value === 'string') {
    const parsed = parseMaybeJsonString(value);
    if (parsed !== null) walkNested(parsed, visit, depth + 1, state);
    return;
  }
  if (!value || typeof value !== 'object') return;
  state.count += 1;
  if (!Array.isArray(value)) visit(value, depth);
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    walkNested(child, visit, depth + 1, state);
  }
}
function assistantTextOf(node) {
  if (node?.type !== 'message' || node.role !== 'assistant') return '';
  if (typeof node.content === 'string') return node.content;
  if (!Array.isArray(node.content)) return '';
  return node.content
    .filter((c) => typeof c?.text === 'string' && c.type !== 'image_blob_ref')
    .map((c) => c.text || '')
    .join('\n');
}
function collectTranscript(lines) {
  const nodes = [];
  const objs = parseLines(lines);
  objs.forEach((obj, lineIndex) => {
    if (!obj) return;
    let seq = 0;
    walkNested(obj, (node, depth) => {
      nodes.push({ node, lineIndex, depth, order: lineIndex * 100000 + (seq += 1) });
    });
  });
  return { nodes, objs };
}
function isWidgetCall(node) {
  const type = node?.type;
  const callLike = type === 'function_call' || type === 'tool_use' || type === 'tool_call'
    || (node?.name === 'show_widget' && (node.arguments !== undefined || node.input !== undefined));
  return callLike && node?.name === 'show_widget';
}
function widgetCodeOf(node) {
  let args = node?.arguments ?? node?.input ?? {};
  if (typeof args === 'string') args = parseMaybeJsonString(args) ?? {};
  return args && typeof args === 'object' && typeof args.widget_code === 'string' ? args.widget_code : '';
}
function userText(obj) {
  if (!(obj?.role === 'user' || obj?.type === 'user')) return '';
  const c = obj.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c
    .filter((x) => typeof x?.text === 'string' && x.type !== 'image_blob_ref')
    .map((x) => x.text)
    .join('\n');
}
function stripHostBlocks(text) {
  return String(text || '').replace(HOST_BLOCK_RE, '');
}
function isHookFeedbackText(text) {
  const raw = String(text || '');
  if (/<user_query\b/i.test(raw)) return false;
  const lower = raw.toLowerCase();
  return FEEDBACK_MARKERS.some((marker) => lower.includes(marker.toLowerCase()));
}
function realUserQueryText(text) {
  if (!text.trim() || isHookFeedbackText(text)) return '';
  const stripped = stripHostBlocks(text);
  const queries = [];
  USER_QUERY_RE.lastIndex = 0;
  let m;
  while ((m = USER_QUERY_RE.exec(stripped)) !== null) {
    const q = stripHostBlocks(m[1]).trim();
    if (q) queries.push(q);
  }
  if (queries.length > 0) return queries.join('\n');
  if (/<user_query\b/i.test(stripped) || HOST_TAG_RE.test(text) || CONTINUATION_RE.test(stripped.trim())) return '';
  return stripped.trim();
}
function collectUserEntries(nodes) {
  const seen = new Set();
  const out = [];
  for (const entry of nodes) {
    const node = entry.node;
    if (!(node?.role === 'user' || node?.type === 'user')) continue;
    const text = userText(node);
    if (!text.trim()) continue;
    const key = `${entry.lineIndex}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, order: entry.order, lineIndex: entry.lineIndex });
  }
  return out;
}

export function sliceCurrentTurn(lines) {
  const { nodes } = collectTranscript(lines);
  const users = collectUserEntries(nodes);
  let start = 0;
  for (let i = users.length - 1; i >= 0; i -= 1) {
    if (realUserQueryText(users[i].text)) { start = users[i].lineIndex + 1; break; }
  }
  return lines.slice(start);
}

export function isFeedbackTurn(lines) {
  const { nodes } = collectTranscript(lines);
  const users = collectUserEntries(nodes);
  for (let i = users.length - 1; i >= 0; i -= 1) {
    const text = users[i].text;
    if (isHookFeedbackText(text)) return true;
    if (realUserQueryText(text)) return false;
    // <cb_summary>、纯 system-reminder 等宿主注入不是用户轮次，继续向前找。
  }
  return false;
}

export function lastUserText(lines) {
  const { nodes } = collectTranscript(lines);
  const users = collectUserEntries(nodes);
  for (let i = users.length - 1; i >= 0; i -= 1) {
    const text = users[i].text;
    if (isHookFeedbackText(text) || realUserQueryText(text)) return text;
  }
  return '';
}

function collectAssistantTexts(nodes) {
  const seen = new Set();
  const out = [];
  for (const entry of nodes) {
    const text = assistantTextOf(entry.node);
    if (!text.trim()) continue;
    // 同一行里同一段文本可能既在对象里又在字符串化 JSON 里出现，按「行号+文本」去重。
    const key = `${entry.lineIndex}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, order: entry.order, lineIndex: entry.lineIndex });
  }
  return out;
}
function collectWidgetCards(nodes) {
  return nodes
    .filter((entry) => isWidgetCall(entry.node))
    .map((entry) => ({
      order: entry.order,
      lineIndex: entry.lineIndex,
      widgetCode: widgetCodeOf(entry.node),
      args: entry.node.arguments ?? entry.node.input ?? {},
    }));
}

function hasRecallThisTurn(lines) {
  const { nodes } = collectTranscript(lines);
  return nodes.some(({ node }) => {
    if (node.type !== 'function_call_result' || node.name !== 'DeferExecuteTool') return false;
    const out = typeof node?.output?.text === 'string' ? node.output.text : JSON.stringify(node?.output ?? '');
    return out.includes('"request_id"') && out.includes('"hits"');
  });
}

export function findTextAfterCard(lines) {
  const { nodes } = collectTranscript(lines);
  const cards = collectWidgetCards(nodes);
  const texts = collectAssistantTexts(nodes);
  const lastCard = cards.length ? cards[cards.length - 1] : null;
  const afterTexts = lastCard ? texts.filter((t) => t.order > lastCard.order) : [];
  const beforeTexts = lastCard ? texts.filter((t) => t.order < lastCard.order) : texts;
  const lastTextEntry = texts.length ? texts[texts.length - 1] : null;
  return {
    lastCardLine: lastCard ? lastCard.lineIndex : -1,
    lastCardOrder: lastCard ? lastCard.order : -1,
    lastTextLine: lastTextEntry ? lastTextEntry.lineIndex : -1,
    cardCount: cards.length,
    textAfterCard: Boolean(lastCard && afterTexts.length > 0),
    allTextAfterCard: afterTexts.map((t) => t.text).join('\n\n'),
    bodyBeforeCard: beforeTexts.map((t) => t.text).join('\n\n'),
    allAssistantText: texts.map((t) => t.text).join('\n\n'),
    lastText: lastTextEntry ? lastTextEntry.text : '',
    lastCardWidgetCode: lastCard ? lastCard.widgetCode : '',
  };
}

function normForDup(t) {
  return String(t || '').replace(/\s+/g, '');
}

/** 最长公共子串长度（滚动数组，够用且不炸内存） */
export function longestCommonSubstringLen(a, b) {
  if (!a || !b) return 0;
  const x = a.length >= b.length ? a : b;
  const y = a.length >= b.length ? b : a;
  let prev = new Uint16Array(y.length + 1);
  let cur = new Uint16Array(y.length + 1);
  let best = 0;
  for (let i = 1; i <= x.length; i += 1) {
    const cx = x.charCodeAt(i - 1);
    for (let j = 1; j <= y.length; j += 1) {
      if (cx === y.charCodeAt(j - 1)) {
        const v = prev[j - 1] + 1;
        cur[j] = v;
        if (v > best) best = v;
      } else cur[j] = 0;
    }
    const tmp = prev; prev = cur; cur = tmp;
    cur.fill(0);
  }
  return best;
}

/** 卡后那段是不是卡前那段的复制（同一段正文被渲染两遍） */
export function looksDuplicated(before, after) {
  const a = normForDup(before);
  const b = normForDup(after);
  if (a.length < MIN_DUP_CHARS || b.length < MIN_DUP_CHARS) return false;
  const lcs = longestCommonSubstringLen(a, b);
  return lcs >= DUP_MIN_LCS && lcs / Math.min(a.length, b.length) >= DUP_MIN_RATIO;
}

/**
 * 卡片位置判定（2027-01-01 用户最终定版：复盘后沉淀前）：
 * - 卡前为空                      → 违规（card-no-body：回答/凭证/复盘须在卡前）
 * - 卡前已有「沉淀：」             → 违规（sediment-before-card）
 * - 卡后为空                      → 违规（card-tail-empty：卡后须有唯一沉淀行）
 * - 卡后不是唯一一行「沉淀：…」     → 违规（card-after-extra / confirm-tail）
 * - 卡前卡后两段正文高度重复        → 违规（duplicated）
 * - 卡前回答+凭证+复盘 + 卡后单沉淀  → 合规（review-card-sediment）
 */
export function classifyCardPlacement(bodyBeforeCard, textAfterCard) {
  const before = String(bodyBeforeCard || '');
  const after = String(textAfterCard || '');
  if (!before.trim()) {
    return { ok: false, tag: 'card-no-body', reason: '卡片前缺少回答/凭证/复盘（卡片须位于复盘后沉淀前）' };
  }
  if (!after.trim()) {
    return { ok: false, tag: 'card-tail-empty', reason: '卡片后缺少沉淀结论行（卡后为空）' };
  }
  if (looksDuplicated(before, after)) {
    return {
      ok: false,
      tag: 'duplicated',
      reason: `${CARD_DUP_PREFIX}（卡前 ${normForDup(before).length} 字 / 卡后 ${normForDup(after).length} 字，同一段正文被渲染了两遍）`,
    };
  }
  const beforeLines = before.trim().split('\n').map((x) => x.trim()).filter(Boolean);
  if (beforeLines.some((l) => SEDIMENT_LINE.test(l))) {
    return { ok: false, tag: 'sediment-before-card', reason: '「沉淀：」出现在卡片之前（沉淀必须是卡片后的最后一行）' };
  }
  const afterLines = after.trim().split('\n').map((x) => x.trim()).filter(Boolean);
  if (afterLines.length !== 1 || !SEDIMENT_LINE.test(afterLines[0])) {
    if (after.trim().length < MIN_DUP_CHARS && CONFIRM_TAIL.test(after)) {
      return { ok: false, tag: 'confirm-tail', reason: '卡片后仍有 assistant 正文（卡片说明/确认语）' };
    }
    return { ok: false, tag: 'card-after-extra', reason: '卡片后只允许唯一一行「沉淀：...」结论，不得重写回答/凭证/复盘或写确认语' };
  }
  return { ok: true, tag: 'review-card-sediment' };
}

/** 本轮出的卡是否用了服务端固定模板（含 data-recall-card-v1 标识）。 */
function usedFixedCardTemplate(lines) {
  const { nodes } = collectTranscript(lines);
  const cards = collectWidgetCards(nodes);
  const last = cards.length ? cards[cards.length - 1] : null;
  return Boolean(last && last.widgetCode.includes(FIXED_CARD_MARK));
}

export function validateEcho({ hadRecall, assistantText, hasOutputCard }) {
  const issues = [];
  if (hadRecall && !RECALL_CREDENTIAL.test(assistantText) && !RECALL_ZERO_CRED.test(assistantText)) {
    issues.push('本轮已召回但正文缺 🔎 本轮召回：req_xxx 凭证行');
  }
  const isZeroHit = RECALL_ZERO_CRED.test(assistantText);
  if (hadRecall && !isZeroHit && !hasOutputCard) {
    issues.push('本轮召回命中但缺 show_widget 折叠卡');
  }
  if (HAND_DRAWN_TRIANGLE.test(assistantText)) {
    issues.push('正文含手画三角符号（▶/▸/▾）');
  }
  const reviewTitles = String(assistantText || '').match(REVIEW_TITLE_GLOBAL) || [];
  if (reviewTitles.length > 1) {
    issues.push(`正文含重复复盘标题（${reviewTitles.length} 段）`);
  }
  const credMatch = RECALL_CREDENTIAL.exec(assistantText);
  if (credMatch) {
    const after = assistantText.slice(credMatch.index + credMatch[0].length).trim();
    if (after.length > 0 && after.length < 120 && /卡片|已输出|已作为|会话最后/.test(after)) {
      issues.push('凭证行后仍有卡片说明文字');
    }
  }
  return issues;
}

// ── 事件解析（2026-12-05：解析失败不再静默 pass，必须留下可观测的告警） ──────
export function parseHookEvent(raw) {
  const s = String(raw || '').replace(/^\uFEFF/, '').trim();
  if (!s) return { error: 'empty-stdin（宿主没传事件体）' };
  const candidates = [s];
  const braceAt = s.indexOf('{');
  if (braceAt > 0) candidates.push(s.slice(braceAt));
  for (const c of candidates) {
    try {
      const evt = JSON.parse(c);
      if (evt && typeof evt === 'object') return { evt };
    } catch { /* 试下一个 */ }
  }
  return { error: `unparsable(len=${s.length}, head=${s.slice(0, 60).replace(/[\r\n\t]+/g, ' ')})` };
}

// ── 调用方诊断（2026-12-05：历史 204 次 bad-event 全是空 stdin，必须能指认是谁在调） ──
/** 只取「能指认宿主」的少量环境变量：全量 env 有 130+ 键，会把审计行写到 4KB。 */
const ENV_PICK = ['CODEBUDDY_HOST', 'WORKBUDDY_APP_VERSION', 'ELECTRON_RUN_AS_NODE', 'CLAUDE_CODE_ENTRYPOINT', 'TERM'];
/** 环境变量 → 短键名（显式映射，不能靠去前缀，否则 CODEBUDDY_SESSION_ID 和 CLAUDE_SESSION_ID 会撞名覆盖） */
const ENV_IDS = {
  CODEBUDDY_SESSION_ID: 'sid',
  CODEBUDDY_CONVERSATION_REQUEST_ID: 'req',
  CODEBUDDY_TOOL_CALL_ID: 'tool',
  CLAUDE_SESSION_ID: 'claude_sid',
};

/**
 * 描述「这次是谁把钩子拉起来的」。
 * 历史：207/208 次 bad-event 在 ±3s 内没有 session_review 的调用记录（另一个 Stop 钩子），
 * 说明空 stdin 的那些调用不是正常 Stop 事件，而是另一条只有本钩子参与的调用路径。
 * 光记 "empty-stdin" 无法区分宿主，故补：字节数、是否 TTY、argv、cwd、父进程 pid 与映像名、宿主标记。
 */
export function invokerDiag(raw, opts = {}) {
  const env = opts.env ?? process.env;
  const argv = opts.argv ?? process.argv;
  const ppid = opts.ppid ?? process.ppid;
  const s = String(raw ?? '');
  const picked = {};
  for (const k of ENV_PICK) if (env[k]) picked[k] = String(env[k]).slice(0, 40);
  const ids = {};
  for (const [k, short] of Object.entries(ENV_IDS)) {
    const v = String(env[k] ?? '');
    if (v) ids[short] = v.slice(0, 8);
  }
  return {
    bytes: Buffer.byteLength(s, 'utf8'),
    is_tty: opts.isTTY ?? Boolean(process.stdin.isTTY),
    argv0: basename(String(argv[1] || '')),
    argv_rest: argv.slice(2).join(' ').slice(0, 80),
    cwd: opts.cwd ?? process.cwd(),
    ppid,
    parent: opts.parent !== undefined ? opts.parent : parentImage(ppid),
    env: picked,
    ids,
  };
}

/** 父进程映像名（tasklist 约 150ms，只在异常路径调用；查不到就留空，不抛）。 */
export function parentImage(ppid, run = execFileSync) {
  if (!ppid || process.env.FCC_DIAG_PARENT === '0') return '';
  try {
    const out = String(run('tasklist', ['/FI', `PID eq ${ppid}`, '/FO', 'CSV', '/NH'], { timeout: 1500, encoding: 'utf8' }) || '');
    const first = out.trim().split('\n')[0] || '';
    const name = first.split(',')[0].replace(/"/g, '').trim();
    return /^[A-Za-z0-9._-]+\.exe$/i.test(name) ? name : '';
  } catch { return ''; }
}

// ── 主流程：只审计，不阻断、不回灌 ───────────────────────────────────────────
function main() {
  let raw = '';
  try { raw = readFileSync(0, 'utf8'); } catch { pass('warn:no-stdin', 'stdin（fd 0）读取失败', { diag: invokerDiag('') }); return; }
  const parsed = parseHookEvent(raw);
  if (!parsed.evt) { pass('warn:bad-event', `事件解析失败：${parsed.error}`, { diag: invokerDiag(raw) }); return; }
  const evt = parsed.evt;
  if (evt.stop_hook_active === true) { pass('pass:active'); return; }
  const tp = evt.transcript_path;
  if (typeof tp !== 'string' || !tp) { pass('pass:no-transcript'); return; }

  let lines;
  try { lines = readFileSync(tp, 'utf8').split('\n').slice(-MAX_RECENT_LINES); }
  catch { pass('pass:read-error'); return; }

  // 回灌轮：只记审计、静默放行——绝不输出任何回灌内容，否则又是一轮重写。
  if (isFeedbackTurn(lines)) {
    const fb = lastUserText(lines);
    pass(/折叠卡|卡后|删掉/.test(fb) ? 'echo:feedback-fold-card' : 'pass:feedback-turn');
    return;
  }

  lines = sliceCurrentTurn(lines);
  const hadRecall = hasRecallThisTurn(lines);
  const cardPos = findTextAfterCard(lines);
  const hasOutputCard = cardPos.cardCount > 0;
  // 2027-01-01 统一协议：卡片位于复盘后沉淀前，卡前+卡后合并才是完整回答；
  // 凭证/复盘/重复/三角校验看全文，卡后只允许唯一沉淀行由 classifyCardPlacement 判定。
  const bodyBefore = hasOutputCard ? cardPos.bodyBeforeCard : '';
  const postBody = hasOutputCard ? cardPos.allTextAfterCard : '';
  const assistantText = cardPos.allAssistantText;

  if (!assistantText.trim() && !hasOutputCard) { pass('pass:empty-tail'); return; }

  const issues = [];
  if (assistantText.trim()) {
    issues.push(...validateEcho({ hadRecall, assistantText, hasOutputCard }));
  }
  if (hasOutputCard) {
    if (cardPos.cardCount > 1) {
      issues.push(`本轮多次调用 show_widget（${cardPos.cardCount} 次，只允许恰好一次）`);
    }
    const placement = classifyCardPlacement(bodyBefore, postBody);
    if (!placement.ok) issues.push(placement.reason);
    // 有真实召回时，复盘必须位于卡片之前（与三处下发协议一致）
    REVIEW_TITLE_GLOBAL.lastIndex = 0;
    const hasReviewBeforeCard = REVIEW_TITLE_GLOBAL.test(bodyBefore);
    REVIEW_TITLE_GLOBAL.lastIndex = 0;
    if (hadRecall && !hasReviewBeforeCard) {
      issues.push('卡片前缺少唯一一段「### 本次会话复盘」（卡片须位于复盘后沉淀前）');
    }
    if (issues.length === 0) {
      // 合规且用了固定模板 → ok；有卡但手写（未用模板）→ 单独记 echo:hand-written-card，供迁移观察
      if (hadRecall && !usedFixedCardTemplate(lines)) { pass('echo:hand-written-card'); return; }
      pass('ok', 'review-card-sediment');
      return;
    }
  } else if (issues.length === 0) {
    pass('ok');
    return;
  }
  // 违规只记审计，不注入 additionalContext、不 exit 2 —— 结构上断掉「回灌→重写→再违规」循环。
  pass('echo:issues', issues.join('；'));
}

// ── 入口闸门（2026-12-05 真因修订）：被 import 时绝不能跑 main() ──────────────
// 历史 204 次 bad-event 全部来自「测试 import 本文件」：import 会执行模块顶层，main() 去读
// 宿主 stdin（此刻是 vitest 的 fd 0，空的），于是往生产审计里写 warn:bad-event。
// 证据：这些行的 diag.argv0 = vmThreads.js（vitest worker），且 ±3s 内没有兄弟钩子
// session_review 的 invoked 记录 —— 它们根本不是 Stop 事件。
export const IS_MAIN = (() => {
  try {
    const entry = process.argv[1] ? realpathSync(process.argv[1]) : '';
    return entry !== '' && entry === realpathSync(fileURLToPath(import.meta.url));
  } catch { return false; }
})();

if (IS_MAIN) {
  try { main(); } catch (e) { log(`钩子执行失败: ${e.message}`); pass('fail-open'); }
}
