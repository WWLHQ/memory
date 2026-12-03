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
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';

const PASS = { continue: true };
const LOG_PREFIX = '[fold_card_check] ';
const MAX_RECENT_LINES = 300;

// ── 正则模式 ───────────────────────────────────────────────────────────────
const RECALL_CREDENTIAL = /🔎\s*本轮召回[：:]\s*req_[0-9A-Z]+/;
const RECALL_ZERO_CRED = /⚠\s*本轮召回零命中/;
const HAND_DRAWN_TRIANGLE = /[▶▸▾◄]/;
const WIDGET_RECALL_CARD = /💠\s*Memory|命中\s*\d+\s*条|⚡\s*省|titleLine[12]|display\.card/;
const CARD_AFTER_PREFIX = '卡片后仍有 assistant 正文';
// 固定模板标识（服务端 buildRecallWidgetCode 生成），用于审计「模型是否原样传模板」
const FIXED_CARD_MARK = 'data-recall-card-v1';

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
function pass(tag = 'pass', detail = '') {
  audit(JSON.stringify({
    at: new Date().toISOString(),
    decision: tag,
    ...(detail ? { reason: detail } : {}),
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
export function sliceCurrentTurn(lines) {
  let start = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.role === 'user' || obj.type === 'user') { start = i + 1; break; }
  }
  return lines.slice(start);
}

export function isFeedbackTurn(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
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

export function lastUserText(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.role === 'user' || obj.type === 'user') {
      const c = obj.content;
      return (Array.isArray(c) ? c.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('')
        : typeof c === 'string' ? c : '');
    }
  }
  return '';
}

function hasRecallThisTurn(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type === 'function_call_result' && obj.name === 'DeferExecuteTool') {
      const out = obj?.output?.text || '';
      if (out.includes('"request_id"') && out.includes('"hits"')) return true;
    }
  }
  return false;
}

function extractLastAssistantText(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type === 'message' && obj.role === 'assistant' && Array.isArray(obj.content)) {
      const texts = obj.content
        .filter((c) => c?.type === 'output_text' || c?.type === 'text')
        .map((c) => c.text || '')
        .join('\n');
      if (texts) return texts;
    }
  }
  return '';
}

function extractBodyBeforeCard(lines, cardLine) {
  for (let i = cardLine - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type === 'message' && obj.role === 'assistant' && Array.isArray(obj.content)) {
      const texts = obj.content
        .filter((c) => c?.type === 'output_text' || c?.type === 'text')
        .map((c) => c.text || '')
        .join('\n');
      if (texts.trim()) return texts;
    }
  }
  return '';
}

export function findTextAfterCard(lines) {
  let lastCardLine = -1;
  let lastTextLine = -1;
  let lastText = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if ((obj.type === 'function_call' || obj.type === 'tool_use') && (obj.name === 'show_widget')) {
      lastCardLine = i;
    }
    if (obj.type === 'message' && obj.role === 'assistant' && Array.isArray(obj.content)) {
      const t = obj.content
        .filter((c) => c?.type === 'output_text' || c?.type === 'text')
        .map((c) => c.text || '')
        .join('');
      if (t.trim()) { lastTextLine = i; lastText = t; }
    }
  }
  return { lastCardLine, lastTextLine, textAfterCard: lastCardLine >= 0 && lastTextLine > lastCardLine, lastText };
}

function hasHandDrawnRecallCard(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type === 'function_call' || obj.type === 'tool_use') {
      const name = obj.name || '';
      if (name !== 'show_widget' && name !== 'DeferExecuteTool') continue;
      const argsStr = JSON.stringify(obj.arguments || obj.input || {});
      if (!argsStr.includes('show_widget') && name !== 'show_widget') continue;
      if (WIDGET_RECALL_CARD.test(argsStr)) return true;
    }
  }
  return false;
}

/** 本轮出的卡是否用了服务端固定模板（含 data-recall-card-v1 标识）。 */
function usedFixedCardTemplate(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if ((obj.type === 'function_call' || obj.type === 'tool_use') && obj.name === 'show_widget') {
      const a = obj.arguments || obj.input || {};
      const w = typeof a.widget_code === 'string' ? a.widget_code : '';
      return w.includes(FIXED_CARD_MARK);
    }
  }
  return false;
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
  const credMatch = RECALL_CREDENTIAL.exec(assistantText);
  if (credMatch) {
    const after = assistantText.slice(credMatch.index + credMatch[0].length).trim();
    if (after.length > 0 && after.length < 120 && /卡片|已输出|已作为|会话最后/.test(after)) {
      issues.push('凭证行后仍有卡片说明文字');
    }
  }
  return issues;
}

// ── 主流程：只审计，不阻断、不回灌 ───────────────────────────────────────────
function main() {
  let raw = '';
  try { raw = readFileSync(0, 'utf8'); } catch { pass('pass:no-stdin'); return; }
  let evt;
  try { evt = JSON.parse(raw); } catch { pass('pass:bad-event'); return; }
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
  const hasOutputCard = hasHandDrawnRecallCard(lines);
  const cardPos = findTextAfterCard(lines);
  const assistantText = cardPos.lastCardLine >= 0
    ? (extractBodyBeforeCard(lines, cardPos.lastCardLine) || extractLastAssistantText(lines))
    : extractLastAssistantText(lines);

  if (!assistantText) { pass('pass:empty-tail'); return; }

  const issues = validateEcho({ hadRecall, assistantText, hasOutputCard });
  if (cardPos.textAfterCard) {
    const tail = cardPos.lastText.replace(/\s+/g, ' ').slice(0, 60);
    issues.push(`卡片后仍有 assistant 正文（尾部："${tail}…"）`);
  }

  if (issues.length === 0) {
    // 合规且用了固定模板 → ok；有卡但手写（未用模板）→ 单独记 echo:hand-written-card，供迁移观察
    pass(hadRecall && hasOutputCard && !usedFixedCardTemplate(lines) ? 'echo:hand-written-card' : 'ok');
    return;
  }
  // 违规只记审计，不注入 additionalContext、不 exit 2 —— 结构上断掉「回灌→重写→再违规」循环。
  pass('echo:issues', issues.join('；'));
}

try { main(); } catch (e) { log(`钩子执行失败: ${e.message}`); pass('fail-open'); }
