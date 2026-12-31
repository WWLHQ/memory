#!/usr/bin/env node
// Stop 钩子：每轮回答收尾前的「复盘 + 沉淀结论」双闸门。
// ① 复盘标题存在（容忍常见变体）→ 否则拦住补写；② 若声明"已写 mem_xxx"→ 用 get_memory 查库验真。
// 第2问风险管控：正则放宽 + 补写指令明示"改写而非追加" + 多标题按已复盘放行并 stderr 记 warn。
// 默认 fail-open；Codex 通过 --strict --client codex 启用 fail-closed，令牌只发 loopback。
import { readFileSync, appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

// 数据根解析（2026-11-18 修）：优先读引导指针 data-root.json（档1 后数据根在 D 盘、档2 已按子目录归类）。
// 原实现把 %APPDATA%\MultiAgent Memory 的平铺路径写死，迁移后令牌与钩子状态全读废弃目录，
// 且 fail-open 让失效完全静默 —— 这类「写到别的目录还自认成功」的坑比报错危险。
function legacyBase() {
  const appdata = process.env.APPDATA || process.env.LOCALAPPDATA;
  return appdata ? join(appdata, 'MultiAgent Memory') : join(homedir(), '.config', 'multiagent-memory');
}
function dataRoot() {
  try {
    const p = JSON.parse(readFileSync(join(legacyBase(), 'data-root.json'), 'utf8'));
    if (p && typeof p.root === 'string' && p.root.trim()) return p.root;
  } catch { /* 指针缺失/损坏 → 回落老位置 */ }
  return legacyBase();
}
/** 归类后路径优先：<root>/<sub>/<file> 存在就用它，否则回落 <root>/<file>（老布局兼容） */
function pick(sub, file) {
  const classified = join(dataRoot(), sub, file);
  try { readFileSync(classified); return classified; } catch { return join(dataRoot(), file); }
}

/** 执行探针：每次调用追加一行（时间/判定/原因），用于确认 Stop 钩子是否真被调用。无敏感正文。 */
function audit(line) {
  try {
    const file = join(dirname(hookStatusPath()), 'session-review-audit.jsonl');
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, line + '\n', 'utf8');
  } catch { /* 探针失败不影响钩子 */ }
}
function hookStatusPath() {
  return pick('logs', 'recall-hook-status.json');
}

const PASS = { continue: true };
const MCP_URL = process.env.MEMAGENT_MCP_URL || 'http://127.0.0.1:8204/mcp';
const HOOK_TIMEOUT_MS = 2500;
const STRICT = process.argv.includes('--strict');
const CLIENT = (() => {
  const exact = process.argv.indexOf('--client');
  if (exact >= 0 && process.argv[exact + 1]) return process.argv[exact + 1];
  const inline = process.argv.find((arg) => arg.startsWith('--client='));
  return inline ? inline.slice('--client='.length) : 'session-review-hook';
})();
// 标题变体一次收齐，降低"自然语言写法不同→误拦→补写两段"的概率
const REVIEW_TITLE = /^#{2,4}\s*(本次会话复盘|本次问题复盘|本次复盘|会话复盘|问题复盘)\s*$/m;
const SEDIMENT_LINE = /沉淀[:：]\s*(.+)$/m;
const MEM_ID_RE = /mem_[0-9A-Z]{20,}/;
const REVIEW_SECTIONS = [
  '现象与真正根因',
  '排查中走过的弯路',
  '修复点与防复发机制',
  '遗留未解项与下一步',
];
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

const BLOCK_NO_REVIEW = '本轮回答尚未输出「本次会话复盘」。历史消息不可编辑；不要改写或复述已有正文。请在后续输出中仅追加一段标准复盘，标题用 "### 本次会话复盘"，内容按顺序写：① 现象与真正根因；② 排查中走过的弯路/浪费的动作；③ 修复点与防复发机制；④ 遗留未解项与下一步。整条最终回答只保留一段复盘。';
const BLOCK_NO_SEDIMENT = '当前回答的复盘段里缺少「沉淀结论」行。不要新增第二段复盘；请在后续输出中仅补一行：沉淀：已写 mem_xxx（本轮有新耐久知识并已 write_memory）/ 沉淀：本轮无新耐久知识，跳过 / 沉淀：L0 未解锁，已挂起待重放。';
const BLOCK_FAKE_MEM = '复盘里声明的 mem_id 经查库确认不存在。历史消息不可编辑，也不要新增第二段复盘；请在后续输出中仅追加一行更正：改用 write_memory 真实回执中的 mem_id，或如实写「跳过/挂起」。';
const BLOCK_BAD_REVIEW = '当前回答已有复盘，但不是标准四段式或顺序错误。不要新增第二段复盘；请在后续输出中只补充缺失的章节项，按顺序覆盖：现象与真正根因、排查中走过的弯路、修复点与防复发机制、遗留未解项与下一步。';
const BLOCK_SEDIMENT_NOT_LAST = '沉淀结论必须是最终回答的最后一行非空文本。不要新增第二段复盘；请在后续输出中把说明写在前面，并让沉淀结论成为最后一行非空文本。';
const BLOCK_VERIFY_UNAVAILABLE = '复盘声明了「已写 mem_xxx」，但无法通过记忆服务验真。不要新增第二段复盘；请修复 8204/令牌/响应后重试，或在后续输出中如实更正为「跳过/挂起」。';
const BLOCK_INTERNAL = '复盘沉淀闸门发生内部错误，无法证明复盘与写入结果有效，已阻断本轮收尾。';

function log(msg) { process.stderr.write(`[session_review] ${msg}\n`); }
function pass(tag = 'pass') {
  audit(JSON.stringify({ at: new Date().toISOString(), decision: tag }));
  process.stdout.write(JSON.stringify(PASS));
}
function block(reason, tag = 'block') {
  const strictTag = tag.startsWith('block:') ? tag : `block:${tag}`;
  const decision = STRICT ? strictTag : `advisory:${strictTag.slice('block:'.length)}`;
  audit(JSON.stringify({ at: new Date().toISOString(), decision }));
  process.stdout.write(JSON.stringify(STRICT ? { decision: 'block', reason } : PASS));
}
function passOrStrictBlock(reason, tag, message = BLOCK_INTERNAL) {
  if (STRICT) block(message, tag);
  else pass(tag);
}

function assistantText(obj) {
  if (obj?.type !== 'message' || obj.role !== 'assistant' || !Array.isArray(obj.content)) return '';
  return obj.content
    .filter((c) => typeof c?.text === 'string' && c.type !== 'image_blob_ref')
    .map((c) => c.text || '')
    .join('\n');
}
function userText(obj) {
  if (!(obj?.type === 'message' && obj.role === 'user')) return '';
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
function walkNested(value, visit, depth = 0, state = { count: 0 }) {
  if (depth > 8 || state.count > 5000) return;
  if (typeof value === 'string') {
    const parsed = parseMaybeJsonString(value);
    if (parsed !== null) walkNested(parsed, visit, depth + 1, state);
    return;
  }
  if (!value || typeof value !== 'object') return;
  state.count += 1;
  if (!Array.isArray(value)) visit(value);
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    walkNested(child, visit, depth + 1, state);
  }
}
function collectTurnEvents(lines) {
  const nodes = [];
  const objs = parseLines(lines);
  objs.forEach((obj, lineIndex) => {
    if (!obj) return;
    let seq = 0;
    walkNested(obj, (node) => {
      nodes.push({ node, lineIndex, order: lineIndex * 100000 + (seq += 1) });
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
function collectTurnAssistantTexts(nodes) {
  const seen = new Set();
  const out = [];
  for (const entry of nodes) {
    const text = assistantText(entry.node);
    if (!text.trim()) continue;
    const key = `${entry.lineIndex}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, order: entry.order });
  }
  return out;
}
function readCurrentTurnAssistantText(tp) {
  const lines = readFileSync(tp, 'utf8').split('\n').slice(-600);
  const { nodes } = collectTurnEvents(lines);
  const users = collectUserEntries(nodes);
  let lastRealUserLine = -1;
  for (let i = users.length - 1; i >= 0; i -= 1) {
    if (realUserQueryText(users[i].text)) { lastRealUserLine = users[i].lineIndex; break; }
  }
  const scoped = lastRealUserLine >= 0 ? lines.slice(lastRealUserLine + 1) : lines;
  const { nodes: scopedNodes } = collectTurnEvents(scoped);
  const cards = scopedNodes.filter((entry) => isWidgetCall(entry.node));
  const texts = collectTurnAssistantTexts(scopedNodes);
  if (!cards.length) return texts.map((t) => t.text).join('\n\n');
  const lastCardOrder = cards[cards.length - 1].order;
  return texts.filter((t) => t.order > lastCardOrder).map((t) => t.text).join('\n\n');
}

/**
 * 【2026-11-24 根治 30 次死循环】识别 Stop hook 回灌轮：最后一条 user 消息是钩子反馈注入。
 * 与 fold_card_check 同判据。两个 Stop 钩子对同一条违规末条同时触发时：
 *   fold_card_check 说「删卡后文字」↔ 本钩子说「补复盘」→ 指令矛盾 → 补复盘又成卡后正文 → 循环。
 * 回灌轮的 assistant 输出只是为了响应某一钩子的反馈，不该被另一钩子再判一次「缺复盘」。
 * 放行后只对真实提问轮把关，打破互搏。
 */
function isFeedbackTurn(tp) {
  const allLines = readFileSync(tp, 'utf8').split('\n');
  const lines = allLines.slice(-200);
  const { nodes } = collectTurnEvents(lines);
  const users = collectUserEntries(nodes);
  for (let i = users.length - 1; i >= 0; i -= 1) {
    const text = users[i].text;
    if (isHookFeedbackText(text)) return true;
    if (realUserQueryText(text)) return false;
    // <cb_summary>、纯 system-reminder 等宿主注入不是用户轮次，继续向前找。
  }
  return false;
}

function tokenFile() {
  if (process.env.MEMAGENT_MCP_TOKEN_FILE) return process.env.MEMAGENT_MCP_TOKEN_FILE;
  return pick('keys', 'mcp-token.txt');
}
function isLoopback(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]');
  } catch { return false; }
}
function validateReviewSections(text) {
  let cursor = 0;
  for (const label of REVIEW_SECTIONS) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(
      `(?:^|\\r?\\n)\\s*(?:#{1,6}\\s*)?(?:\\*\\*)?(?:(?:[1-4][.、:：)\\-]?|[①②③④])\\s*)?${escaped}(?:\\*\\*)?\\s*(?:[:：].*)?$`,
      'm',
    );
    const tail = text.slice(cursor);
    const match = re.exec(tail);
    if (!match) return false;
    cursor += match.index + match[0].length;
  }
  return true;
}
function stripFencedCodeBlocks(text) {
  const kept = [];
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n');
}
function reviewBody(text) {
  const safe = stripFencedCodeBlocks(text);
  const match = new RegExp(REVIEW_TITLE.source, 'm').exec(safe);
  return match ? safe.slice(match.index + match[0].length) : '';
}
function lastNonEmptyLine(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) || '';
}
function parseStrictSediment(text) {
  const line = lastNonEmptyLine(text);
  const written = line.match(/^沉淀[:：]\s*已写\s+(mem_[0-9A-Z]{20,})(?:\s*[（(].*[）)])?\s*$/);
  if (written) return { kind: 'written', memId: written[1] };
  if (/^沉淀[:：]\s*本轮无新耐久知识，跳过\s*$/.test(line)) return { kind: 'skip' };
  if (/^沉淀[:：]\s*L0 未解锁，已挂起待重放\s*$/.test(line)) return { kind: 'hold' };
  return null;
}
function parseRpcBody(raw) {
  let text = raw.trim();
  if (text.startsWith('data:') || text.startsWith('event:') || text.startsWith('id:')) {
    const data = text.split(/\r?\n/).find((l) => l.startsWith('data:'));
    text = data ? data.slice(5).trim() : '';
  }
  try { return JSON.parse(text); } catch { return null; }
}
async function rpc(body, token, sid) {
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
    'Authorization': `Bearer ${token}`,
    'x-memagent-client': CLIENT,
  };
  if (sid) headers['Mcp-Session-Id'] = sid;
  const res = await fetch(MCP_URL, {
    method: 'POST', headers, body: JSON.stringify(body),
    signal: AbortSignal.timeout(HOOK_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`http ${res.status}`);
  return { sid: res.headers.get('Mcp-Session-Id') || '', raw: await res.text() };
}

function successfulRpcResult(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || 'error' in parsed) return null;
  const result = parsed.result;
  return result && typeof result === 'object' && !Array.isArray(result) ? result : null;
}

function successfulToolResult(parsed, requireHits = false) {
  const result = successfulRpcResult(parsed);
  if (!result || result.isError === true) return null;
  if (requireHits) {
    const sc = result.structuredContent;
    if (!sc || typeof sc !== 'object' || Array.isArray(sc) || !Array.isArray(sc.hits)) return null;
  }
  return result;
}

/** 查库验真：true=存在 / false=明确不存在 / null=无法判断（仅宽松模式放行） */
async function memExists(memId) {
  try {
    if (!isLoopback(MCP_URL)) { log('verify-skip: non-loopback mcp url'); return null; }
    let tokenText;
    try { tokenText = await readFile(tokenFile(), 'utf8'); } catch { log('verify-skip: token missing'); return null; }
    if (!tokenText.trim()) { log('verify-skip: token empty'); return null; }
    const init = await rpc({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: CLIENT, version: '1.0' } },
    }, tokenText.trim());
    const initParsed = parseRpcBody(init.raw);
    if (!successfulRpcResult(initParsed)) {
      log('verify-unknown: invalid initialize response');
      return null;
    }
    // C 严格门禁：独立会话必须先 recall_memory，否则所有非 recall 工具硬拦（实测）。
    // 用一个固定轻量 query 满足门禁；验真只关心 get_memory 的 ok 字段，不消费召回内容。
    const recall = await rpc({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'recall_memory', arguments: { query: 'mem_id 验真', top_k: 1, scene: 'task_start' } },
    }, tokenText.trim(), init.sid);
    const recallParsed = parseRpcBody(recall.raw);
    if (!successfulToolResult(recallParsed, true)) {
      log('verify-unknown: invalid recall response');
      return null;
    }
    const get = await rpc({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'get_memory', arguments: { mem_id: memId } },
    }, tokenText.trim(), init.sid);
    const parsed = parseRpcBody(get.raw);
    const result = successfulToolResult(parsed);
    if (!result) {
      log('verify-unknown: invalid get_memory response');
      return null;
    }
    const sc = result?.structuredContent ?? result;
    if (sc && typeof sc === 'object' && !Array.isArray(sc) && 'ok' in sc) {
      return typeof sc.ok === 'boolean' ? sc.ok : null;
    }
    const blocks = result?.content;
    if (Array.isArray(blocks)) {
      const text = blocks.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('');
      const m = text.match(/"ok"\s*:\s*(true|false)/);
      if (m) return m[1] === 'true';
    }
    log('verify-unknown: cannot determine ok, fail-open');
    return null;
  } catch (e) {
    log(`verify-error: ${String((e)?.message ?? e).slice(0, 100)}`);
    return null;
  }
}

async function main() {
  audit(JSON.stringify({ at: new Date().toISOString(), decision: 'invoked' }));
  let raw = '';
  try { raw = readFileSync(0, 'utf8'); } catch {
    passOrStrictBlock('pass:no-stdin', 'block:no-stdin', BLOCK_INTERNAL);
    return;
  }
  let evt;
  try { evt = JSON.parse(raw); } catch {
    passOrStrictBlock('pass:bad-event', 'block:bad-event', BLOCK_INTERNAL);
    return;
  }
  if (evt.stop_hook_active === true) { pass('pass:active'); return; }
  const tp = evt.transcript_path;
  const hasTranscript = typeof tp === 'string' && tp.length > 0;
  // 根治 30 次互搏：Stop 回灌轮放行，不再要求补复盘（fold_card_check 正在要求删卡后文字）
  try { if (hasTranscript && isFeedbackTurn(tp)) { pass('pass:feedback-turn'); return; } } catch { /* fail-open */ }
  const eventTail = typeof evt.last_assistant_message === 'string' ? evt.last_assistant_message.trim() : '';
  let transcriptTail = '';
  let readOk = false;
  if (hasTranscript) {
    try { transcriptTail = readCurrentTurnAssistantText(tp); readOk = true; } catch {
      if (!eventTail) {
        passOrStrictBlock('pass:read-error', 'block:read-error', BLOCK_INTERNAL);
        return;
      }
    }
  }
  // Codex strict 以事件末条为准；非 strict 只要转录读取成功就以转录当前轮（最后一张卡后的正文）为准，
  // 读取成功但为空时不得回退 eventTail（否则卡前旧复盘/卡片确认语会被误当最终正文）。
  const tail = STRICT ? (eventTail || transcriptTail) : (readOk ? transcriptTail : eventTail);
  if (!tail) {
    passOrStrictBlock(
      hasTranscript ? 'pass:empty-tail' : 'pass:no-transcript',
      hasTranscript ? 'block:empty-tail' : 'block:no-transcript',
      BLOCK_INTERNAL,
    );
    return;
  }

  // 管控3：多个复盘标题 → 视为已复盘放行，但记 warn（防补写出两段时误拦）
  const checkText = stripFencedCodeBlocks(tail);
  const titles = checkText.match(new RegExp(REVIEW_TITLE.source, 'gm')) || [];
  if (titles.length > 1) {
    log(`warn: ${titles.length} review titles in one response (possible duplicate)`);
    if (STRICT) block(BLOCK_BAD_REVIEW, 'block:multi-title');
    else pass('advisory:multi-title');
    return;
  }
  if (titles.length === 0) { block(BLOCK_NO_REVIEW, 'block:no-review'); return; }
  const body = reviewBody(tail);
  if (STRICT && !validateReviewSections(body)) { block(BLOCK_BAD_REVIEW, 'block:bad-sections'); return; }

  // 沉淀结论行检查
  if (STRICT) {
    const sediment = parseStrictSediment(checkText);
    if (!sediment) {
      if (!SEDIMENT_LINE.test(checkText)) block(BLOCK_NO_SEDIMENT, 'block:no-sediment');
      else block(BLOCK_SEDIMENT_NOT_LAST, 'block:sediment-not-last');
      return;
    }
    if (sediment.kind === 'skip' || sediment.kind === 'hold') {
      pass('pass:skip-or-hold');
      return;
    }
    const exists = await memExists(sediment.memId);
    if (exists === true) { pass('pass:memid-verified'); return; }
    if (exists === false) { block(BLOCK_FAKE_MEM, 'block:fake-memid'); return; }
    block(BLOCK_VERIFY_UNAVAILABLE, 'block:verify-unavailable');
    return;
  }

  const sm = tail.match(SEDIMENT_LINE);
  if (!sm) { block(BLOCK_NO_SEDIMENT, 'block:no-sediment'); return; }
  const verdict = sm[1].trim();
  if (verdict.includes('跳过') || verdict.includes('挂起')) { pass('pass:skip-or-hold'); return; } // 诚实表态，无需验真
  const idm = verdict.match(MEM_ID_RE);
  if (!idm) { block(BLOCK_NO_SEDIMENT, 'block:no-memid'); return; } // "已写"却没给合法 mem_id
  const exists = await memExists(idm[0]);
  if (exists === true) { pass('pass:memid-verified'); return; }
  if (exists === false) { block(BLOCK_FAKE_MEM, 'block:fake-memid'); return; }
  pass('pass:verify-unknown'); // null=无法判断 → fail-open
}
export const IS_MAIN = (() => {
  try {
    const entry = process.argv[1] ? realpathSync(process.argv[1]) : '';
    return entry !== '' && entry === realpathSync(fileURLToPath(import.meta.url));
  } catch { return false; }
})();

if (IS_MAIN) {
  main().catch((error) => {
    log(`crash: ${String(error?.message ?? error).slice(0, 120)}`);
    passOrStrictBlock('pass:crash', 'block:crash', BLOCK_INTERNAL);
  });
}
