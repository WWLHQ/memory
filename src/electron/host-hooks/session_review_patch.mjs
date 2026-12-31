#!/usr/bin/env node
// UserPromptSubmit 补漏钩子：检查上一条 assistant 回答是否含「复盘 + 沉淀结论」，
// 并对声明的 mem_id 用 get_memory 查库验真。只通过 additionalContext 注入提醒，不阻断对话。
// 默认 fail-open；Codex 通过 --strict --client codex 启用 fail-closed，令牌只发 loopback。
import { readFileSync, appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const PASS = { continue: true };
const MCP_URL = process.env.MEMAGENT_MCP_URL || 'http://127.0.0.1:8204/mcp';
const HOOK_TIMEOUT_MS = 2500;
const STRICT = process.argv.includes('--strict');
// 2026-12-29：默认只审计不注入；只有显式 --patch 才输出 additionalContext（WorkBuddy 不自动加 --patch）。
const PATCH_ENABLED = process.argv.includes('--patch');
const CLIENT = (() => {
  const exact = process.argv.indexOf('--client');
  if (exact >= 0 && process.argv[exact + 1]) return process.argv[exact + 1];
  const inline = process.argv.find((arg) => arg.startsWith('--client='));
  return inline ? inline.slice('--client='.length) : 'session-review-patch';
})();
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

const PATCH_NO_REVIEW = '【复盘补漏】检测到上一条已完成回复缺少「### 本次会话复盘」。上一条已经结束，历史消息不可编辑；不要补写、改写或追加复盘到上一轮。此提醒只约束接下来生成的最终回答：按顺序写四段（现象与真正根因、排查中走过的弯路、修复点与防复发机制、遗留未解项与下一步），末尾加一行沉淀结论，整条最终回答只保留一段复盘。';
const PATCH_NO_SEDIMENT = '【复盘补漏】检测到上一条已完成回复的复盘缺「沉淀：」结论行。上一条已经结束，历史消息不可编辑；不要追补或新增第二段复盘。此提醒只约束接下来生成的最终回答：若输出复盘，末尾必须有一行「沉淀：已写 mem_xxx / 沉淀：本轮无新耐久知识，跳过 / 沉淀：L0 未解锁，已挂起待重放」。';
const PATCH_NO_MEMID = '【复盘补漏】上一条沉淀行写了「已写 mem」但没有合法 mem_id，无法验真。上一条不可编辑，不要追补；接下来若声明已写，必须使用真实 write_memory 回执中的 mem_id，没有真实回执就写「跳过」或「挂起」。';
const PATCH_FAKE_MEM = '【复盘补漏】上一条声明的 mem_id 经 get_memory 查库确认不存在。上一条不可编辑，不要改写或追加第二段；接下来不要复用该 mem_id，必须改用真实回执或如实写「跳过/挂起」。';
const PATCH_BAD_REVIEW = '【复盘补漏】上一条已有复盘，但不是标准四段式或顺序错误。上一条不可编辑，不要追加第二段复盘；此提醒只约束接下来生成的最终回答：必须按顺序包含现象与真正根因、排查中走过的弯路、修复点与防复发机制、遗留未解项与下一步。';
const PATCH_SEDIMENT_NOT_LAST = '【复盘补漏】上一条回答的沉淀结论不是最后一行非空文本。上一条不可编辑，不要追补或新增第二段复盘；接下来生成的最终回答中，沉淀结论必须放在最后一行非空文本。';
const PATCH_VERIFY_UNAVAILABLE = '【复盘补漏】上一条声明「已写 mem_xxx」，但记忆服务不可达、令牌缺失或响应无法验真。上一条不可编辑，不要追补；请修复 8204/令牌/响应，或在本轮如实写「跳过/挂起」。';
const PATCH_INTERNAL = '【复盘补漏】复盘闸门发生内部错误，无法证明复盘与写入结果有效；Codex 严格模式下已阻断。';

// 数据根解析（2026-11-18 修）：优先读引导指针 data-root.json（档1 后数据根在 D 盘、档2 已按子目录归类）。
// 原实现写死 %APPDATA%\MultiAgent Memory 平铺路径 —— 迁移后令牌读的是废弃副本、审计写到废弃目录，
// 而且 fail-open 让失效完全静默。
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
function audit(line) {
  try {
    const file = join(dataRoot(), 'logs', 'session-review-patch-audit.jsonl');
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, line + '\n', 'utf8');
  } catch { /* 探针失败不影响钩子 */ }
}
function log(msg) { process.stderr.write(`[session_review_patch] ${msg}\n`); }
function pass(tag = 'pass') {
  audit(JSON.stringify({ at: new Date().toISOString(), decision: tag }));
  process.stdout.write(JSON.stringify(PASS));
}
function patch(reason, tag) {
  if (!PATCH_ENABLED) { pass(tag); return; }
  audit(JSON.stringify({ at: new Date().toISOString(), decision: tag }));
  process.stdout.write(JSON.stringify({
    continue: true,
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: reason,
    },
  }));
}
function block(reason, tag) {
  audit(JSON.stringify({ at: new Date().toISOString(), decision: tag }));
  process.stdout.write(JSON.stringify({ continue: false, stopReason: reason }));
}
function passOrStrictBlock(reason, tag, message = PATCH_INTERNAL) {
  if (STRICT) block(message, tag);
  else pass(reason);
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
function collectEvents(lines) {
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
function assistantTextsOfSlice(lines) {
  const { nodes } = collectEvents(lines);
  const seen = new Set();
  const texts = [];
  for (const entry of nodes) {
    const text = assistantText(entry.node);
    if (!text.trim()) continue;
    const key = `${entry.lineIndex}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    texts.push({ text, order: entry.order });
  }
  const cards = nodes.filter((entry) => isWidgetCall(entry.node));
  if (!cards.length) return texts.map((t) => t.text).join('\n\n');
  const lastCardOrder = cards[cards.length - 1].order;
  return texts.filter((t) => t.order > lastCardOrder).map((t) => t.text).join('\n\n');
}
function sliceHasAssistant(lines) {
  return collectEvents(lines).nodes.some((entry) => assistantText(entry.node).trim());
}
function previousTurnAssistantText(lines) {
  const { nodes } = collectEvents(lines);
  const users = collectUserEntries(nodes);
  if (users.length === 0) return '';
  const lastUserLine = users[users.length - 1].lineIndex;
  let start = -1;
  let end = lines.length;
  if (sliceHasAssistant(lines.slice(lastUserLine + 1))) {
    // UserPromptSubmit 触发时当前消息可能尚未写入转录；有回答则最后一条真实提问就是上一轮。
    start = lastUserLine + 1;
  } else if (users.length >= 2) {
    // 当前新提问已写入转录：只检查“上一条真实提问 → 当前提问”之间的已完成回答。
    start = users[users.length - 2].lineIndex + 1;
    end = lastUserLine;
  }
  if (start < 0) return '';
  return assistantTextsOfSlice(lines.slice(start, end));
}
/** Stop 回灌轮放行：与另两个钩子同判据，避免对同一条违规末条反复补漏 */
function isFeedbackTurn(tp) {
  const lines = readFileSync(tp, 'utf8').split('\n').slice(-200);
  const { nodes } = collectEvents(lines);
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
    const match = re.exec(text.slice(cursor));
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
  return { sid: res.headers.get('Mcp-Session-Id') || res.headers.get('mcp-session-id') || '', raw: await res.text() };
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
/** true=库里存在 / false=明确不存在 / null=无法判断（仅宽松模式放行） */
async function memExists(memId) {
  try {
    if (!isLoopback(MCP_URL)) { log('verify-skip: non-loopback mcp url'); return null; }
    let tokenText;
    try { tokenText = readFileSync(tokenFile(), 'utf8'); } catch { log('verify-skip: token missing'); return null; }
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
    // C 严格门禁：独立 session 必须先 recall_memory，否则 get_memory 会被拦。
    const recall = await rpc({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'recall_memory', arguments: { query: 'mem_id 补漏验真', top_k: 1, scene: 'task_start' } },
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
    passOrStrictBlock('pass:no-stdin', 'block:no-stdin');
    return;
  }
  let evt;
  try { evt = JSON.parse(raw); } catch {
    passOrStrictBlock('pass:bad-event', 'block:bad-event');
    return;
  }
  const tp = evt?.transcript_path;
  if (typeof tp !== 'string' || !tp) {
    passOrStrictBlock('pass:no-transcript', 'block:no-transcript');
    return;
  }
  try { if (isFeedbackTurn(tp)) { pass('pass:feedback-turn'); return; } } catch { /* fail-open */ }
  let tail;
  try {
    const lines = readFileSync(tp, 'utf8').split('\n').slice(-600);
    tail = previousTurnAssistantText(lines);
  } catch {
    passOrStrictBlock('pass:read-error', 'block:read-error');
    return;
  }
  if (!tail) {
    passOrStrictBlock('pass:empty-tail', 'block:empty-tail');
    return;
  }

  const checkText = stripFencedCodeBlocks(tail);
  const checkedTitles = checkText.match(new RegExp(REVIEW_TITLE.source, 'gm')) || [];
  if (checkedTitles.length > 1) log(`warn: ${checkedTitles.length} review titles in one response`);
  if (checkedTitles.length === 0) {
    if (STRICT) block(PATCH_NO_REVIEW, 'block:no-review');
    else patch(PATCH_NO_REVIEW, 'patch:no-review');
    return;
  }
  if (checkedTitles.length > 1 && STRICT) { block(PATCH_BAD_REVIEW, 'block:multi-title'); return; }
  const body = reviewBody(tail);
  if (STRICT && !validateReviewSections(body)) { block(PATCH_BAD_REVIEW, 'block:bad-sections'); return; }

  if (STRICT) {
    const sediment = parseStrictSediment(checkText);
    if (!sediment) {
      block(SEDIMENT_LINE.test(checkText) ? PATCH_SEDIMENT_NOT_LAST : PATCH_NO_SEDIMENT, SEDIMENT_LINE.test(checkText) ? 'block:sediment-not-last' : 'block:no-sediment');
      return;
    }
    if (sediment.kind === 'skip' || sediment.kind === 'hold') {
      pass('pass:skip-or-hold');
      return;
    }
    const exists = await memExists(sediment.memId);
    if (exists === true) { pass('pass:memid-verified'); return; }
    if (exists === false) { block(PATCH_FAKE_MEM, 'block:fake-memid'); return; }
    block(PATCH_VERIFY_UNAVAILABLE, 'block:verify-unavailable');
    return;
  }

  const sm = tail.match(SEDIMENT_LINE);
  if (!sm) { patch(PATCH_NO_SEDIMENT, 'patch:no-sediment'); return; }
  const verdict = sm[1].trim();
  if (verdict.includes('跳过') || verdict.includes('挂起')) { pass('pass:skip-or-hold'); return; }
  const idm = verdict.match(MEM_ID_RE);
  if (!idm) { patch(PATCH_NO_MEMID, 'patch:no-memid'); return; }
  const exists = await memExists(idm[0]);
  if (exists === true) { pass('pass:memid-verified'); return; }
  if (exists === false) { patch(PATCH_FAKE_MEM, 'patch:fake-memid'); return; }
  pass('pass:verify-unknown');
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
    passOrStrictBlock('pass:crash', 'block:crash');
  });
}
