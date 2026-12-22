#!/usr/bin/env node
// UserPromptSubmit 补漏钩子：检查上一条 assistant 回答是否含「复盘 + 沉淀结论」，
// 并对声明的 mem_id 用 get_memory 查库验真。只通过 additionalContext 注入提醒，不阻断对话。
// 默认 fail-open；Codex 通过 --strict --client codex 启用 fail-closed，令牌只发 loopback。
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';

const PASS = { continue: true };
const MCP_URL = process.env.MEMAGENT_MCP_URL || 'http://127.0.0.1:8204/mcp';
const HOOK_TIMEOUT_MS = 2500;
const STRICT = process.argv.includes('--strict');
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

const PATCH_NO_REVIEW = '【复盘补漏】上一轮回答缺少「### 本次会话复盘」。请在回答本条新消息前，先按既有复盘段落补上：① 现象与真正根因；② 走过的弯路；③ 修复点与防复发；④ 遗留项与下一步；末尾加一行沉淀结论。若上轮已写过，只把标题改成标准格式，不要新增第二段。';
const PATCH_NO_SEDIMENT = '【复盘补漏】上一轮复盘缺「沉淀：」结论行。请只在原复盘段末尾补一行：沉淀：已写 mem_xxx / 沉淀：本轮无新耐久知识，跳过 / 沉淀：L0 未解锁，已挂起待重放。不要新增第二段复盘。';
const PATCH_NO_MEMID = '【复盘补漏】上一轮沉淀行写了「已写 mem」但没有合法 mem_id，无法验真。请核对真实 write_memory 回执后改写这一行；没有真实回执就写「跳过」或「挂起」。';
const PATCH_FAKE_MEM = '【复盘补漏】上一轮声明的 mem_id 经 get_memory 查库确认不存在。请改掉那一行为真实 mem_id，或如实写「跳过/挂起」；只改这一行，不要新增第二段复盘。';
const PATCH_BAD_REVIEW = '【复盘补漏】上一轮复盘不是四段式或顺序错误。必须按顺序包含：现象与真正根因、排查中走过的弯路、修复点与防复发机制、遗留未解项与下一步；只改写已有复盘段。';
const PATCH_SEDIMENT_NOT_LAST = '【复盘补漏】沉淀结论必须是上一轮回答的最后一行非空文本；请把后续解释移到沉淀行之前，不要新增第二段复盘。';
const PATCH_VERIFY_UNAVAILABLE = '【复盘补漏】上一轮声明「已写 mem_xxx」，但记忆服务不可达、令牌缺失或响应无法验真。Codex 严格模式下已阻断；请修复 8204/令牌/响应后重试，或如实写「跳过/挂起」。';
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
/**
 * 【2026-11-26 根治复盘重复】取文口径与 fold_card_check / session_review 完全对齐。
 * 老实现取「最后一条 assistant 正文」，会被出卡后补的确认话覆盖 → 卡前已写复盘却误判缺复盘
 * → 在下一轮开头注入【复盘补漏】→ 模型补写第二段 → 又成卡后正文，互搏循环。
 * 新实现：有 show_widget 卡时取「卡前最后一条实质正文」；无卡才取最后一条。
 */
function assistantText(obj) {
  if (obj?.type !== 'message' || obj.role !== 'assistant' || !Array.isArray(obj.content)) return '';
  return obj.content
    .filter((c) => c?.type === 'output_text' || c?.type === 'text')
    .map((c) => c.text || '')
    .join('\n');
}
function lastCardLine(lines, from) {
  for (let i = lines.length - 1; i >= from; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if ((obj.type === 'function_call' || obj.type === 'tool_use') && obj.name === 'show_widget') return i;
  }
  return -1;
}
function readLastAssistantText(tp) {
  const lines = readFileSync(tp, 'utf8').split('\n');
  const from = Math.max(0, lines.length - 300);
  const cardLine = lastCardLine(lines, from);
  const scan = (start) => {
    for (let i = start; i >= from; i -= 1) {
      const line = lines[i].trim();
      if (!line) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      const t = assistantText(obj);
      if (t.trim()) return t;
    }
    return '';
  };
  // 2026-12-06 修：卡先出形态（卡前零正文）下，只往卡前找会取到空串 → 误判「缺复盘」→ 每轮注入补漏。
  // 先找卡前实质正文（兼容旧的卡在末尾形态），卡前为空再取卡后那条正文。
  const before = cardLine >= from ? scan(cardLine - 1) : '';
  if (before) return before;
  return scan(lines.length - 1);
}
/** Stop 回灌轮放行：与另两个钩子同判据，避免对同一条违规末条反复补漏 */
function isFeedbackTurn(tp) {
  const lines = readFileSync(tp, 'utf8').split('\n');
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 200); i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.role === 'user' || obj.type === 'user') {
      const c = obj.content;
      const txt = (Array.isArray(c) ? c.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('')
        : typeof c === 'string' ? c : '').toLowerCase();
      return txt.includes('stop hook feedback');
    }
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
      `(?:^|\\r?\\n)\\s*(?:#{1,6}\\s*)?(?:\\*\\*)?(?:[1-4][.、:：)\\-]?\\s*)?${escaped}(?:\\*\\*)?\\s*(?:[:：].*)?$`,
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
  try { tail = readLastAssistantText(tp); } catch {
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
main().catch((error) => {
  log(`crash: ${String(error?.message ?? error).slice(0, 120)}`);
  passOrStrictBlock('pass:crash', 'block:crash');
});
