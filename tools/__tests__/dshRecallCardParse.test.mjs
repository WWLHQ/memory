// DSH 折叠卡插件的 payload 解析与事实卡片消费回归测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const CLIENT_PATH = join(here, '..', '..', 'dsh-plugins', 'memagent-recall-card', 'client.js');

function loadInternals() {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  let factory = null;
  const fakeReact = {
    createElement: () => null,
    Component: class {},
    useState: () => [false, () => {}],
    useMemo: (fn) => fn(),
  };
  const fakeWindow = { __ModuleLoader__: { load: (def) => { factory = def.factory; } } };
  new Function('window', 'console', source)(fakeWindow, console);
  assert.ok(factory, 'client.js 应通过 window.__ModuleLoader__.load 注册 factory');
  factory((name) => {
    assert.equal(name, 'react', 'factory 只应 require("react")');
    return fakeReact;
  });
  assert.ok(globalThis.__memagentRecallCard, 'factory 应把解析函数挂到 globalThis 供测试使用');
  return globalThis.__memagentRecallCard;
}

const PAYLOAD = {
  request_id: 'req_test_1',
  hits: [{
    mem_id: 'mem_test_1',
    content: '记忆 A：含花括号 { 示例 } 与反斜杠 \\ 以及引号 "x"',
    layer: 'L1', decay_class: 'warm', score: 0.42, matched_terms: ['折叠', '卡片'],
  }],
  payload_tokens: 120,
  background: { items: [{ category: 'decision', content: '背景 B' }], tokens: 30, candidates: 10 },
  savings: {
    corpus_tokens: 1000, payload_tokens: 120, background_tokens: 30,
    injected_tokens: 150, saved_tokens: 850,
  },
  budget: { soft: 1500, warn: 2000, hard: 3000, status: 'ok' },
  mode: 'auto',
  dispatch: { reason: '自动分流：default 零命中 → 极简轻量' },
  scanned_memories: 42,
  display: {
    line: '▶ ⚙ 自动 ｜ 🎯 命中 1 条 (120t) ｜ 📎 背景 1 条 (30t) ｜ ⚡ 省 850t',
    mode: 'auto',
    card: {
      snapshot_hash: 'sha256:test', observed_at: 1790000000000,
      token_quality: 'estimated', cost_quality: 'unavailable',
      titleLine1: '⚙ 自动 ｜ 🎯 命中 1 条 (120t) ｜ 📎 背景 1 条 (30t) ｜ ⚡ 省 850t',
      titleLine2: '💰 金额未开：未设置单价（可在全局参数页设置）', hint: '点击查阅详细内容',
      mode: '⚙ 模式：自动（本轮按默认口径执行）',
      summary: [
        { label: 'Token', value: '语料 1000t → 注入 150t，省 850t（命中 120t ｜ 背景 30t）' },
        { label: '费用', value: '金额未开（未设置单价）' },
        { label: '今日', value: '1 次 ｜ 累计金额不可核算' },
        { label: '全部', value: '9 次 ｜ 累计金额不可核算' },
      ],
      background: [{ category: 'decision', mem_id: 'mem_bg', excerpt: '背景 B' }],
      hits: [{ index: 1, mem_id: 'mem_test_1', layer: 'L1', decay_class: 'warm', score: 0.42, terms: ['折叠', '卡片'], excerpt: '记忆 A', feedback_hint: 'N 有用 / N 没用' }],
      basis: [{ index: 1, mem_id: 'mem_test_1', layer: 'L1', decay_class: 'warm', score: 0.42, terms: ['折叠', '卡片'], excerpt: '记忆 A' }],
      warnings: [], secondary: null,
    },
    money: null,
  },
};

const JSON_TEXT = JSON.stringify(PAYLOAD, null, 2);
const FOOTER = '\n【信息来源边界】以下记忆来自本机真实账本；若本次 recall 命中数为 0（hits=0），请如实说明「未检索到相关记忆」…';
const REAL_SHAPE = `${PAYLOAD.display.line}${JSON_TEXT}${FOOTER}`;

test('真实形状「摘要行 + JSON + 说明」能认出 payload，并保留字符串转义', () => {
  const { parsePayload } = loadInternals();
  assert.notEqual(REAL_SHAPE.charCodeAt(0), 123);
  const parsed = parsePayload({ content: [{ type: 'text', text: REAL_SHAPE }] });
  assert.ok(parsed);
  assert.equal(parsed.hits.length, 1);
  assert.equal(parsed.hits[0].content, PAYLOAD.hits[0].content);
  assert.equal(parsed.display.card.snapshot_hash, 'sha256:test');
});

test('纯 JSON（无摘要行、无说明）同样能解析', () => {
  const { parsePayload } = loadInternals();
  const parsed = parsePayload({ content: [{ type: 'text', text: JSON_TEXT }] });
  assert.ok(parsed);
  assert.equal(parsed.hits.length, 1);
});

test('说明文字里的假花括号在前时，会跳过它继续找真 payload', () => {
  const { parsePayload } = loadInternals();
  const parsed = parsePayload({ content: [{ type: 'text', text: `【注意】下面的 { 不是 JSON }\n${REAL_SHAPE}` }] });
  assert.ok(parsed);
  assert.equal(parsed.hits.length, 1);
});

test('JSON 被剪断时返回 null，不抛错、不半解析', () => {
  const { parsePayload } = loadInternals();
  const cut = JSON_TEXT.slice(0, Math.floor(JSON_TEXT.length / 2));
  assert.equal(parsePayload({ content: [{ type: 'text', text: `${PAYLOAD.display.line}${cut}\n[... pruned ...]\n${FOOTER}` }] }), null);
});

test('结果挂在 entry 其它字段时，扫描整个条目仍能认出', () => {
  const { parsePayload } = loadInternals();
  const entry = { content: [{ type: 'text', text: '（正文不在 content）' }], result: { raw: [REAL_SHAPE] } };
  assert.ok(parsePayload(entry));
});

test('summaryFromText 优先取 ▶ 开头那行，并去掉行首箭头', () => {
  const { summaryFromText } = loadInternals();
  assert.equal(summaryFromText('首行不是摘要\n▶ ⚙ 自动 ｜ 🎯 命中 1 条\n后面还有'), '⚙ 自动 ｜ 🎯 命中 1 条');
});

test('titleLines 只读服务端 card，不从摘要行拆数、不编造', () => {
  const { titleLines } = loadInternals();
  const display = {
    line: '▶ 摘要行故意写错 ｜ 999 条 ｜ ¥999',
    card: { titleLine1: '服务端标题一', titleLine2: '服务端标题二' },
  };
  assert.deepEqual(titleLines(display), { first: '服务端标题一', second: '服务端标题二' });
  assert.deepEqual(titleLines({ line: '▶ ⚙ 自动 ｜ 999 条' }), { first: '🧠 记忆召回', second: '' });
  assert.deepEqual(titleLines(null), { first: '🧠 记忆召回', second: '' });
});

test('store 按 sessionId 隔离，相同 request_id 也不会串卡', async () => {
  const { storeFor, publishRecall } = loadInternals();
  const a = storeFor('session-a');
  const b = storeFor('session-b');
  assert.notEqual(a, b);
  assert.equal(storeFor('session-a'), a);

  const seen = [];
  const listener = () => seen.push(a.seq);
  a.listeners.add(listener);
  publishRecall(a, PAYLOAD, 'same-call');
  publishRecall(b, { ...PAYLOAD, display: { card: { titleLine1: 'B 会话' } } }, 'same-call');
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.equal(a.seq, 1);
  assert.equal(b.seq, 1);
  assert.equal(a.callId, 'same-call');
  assert.deepEqual(seen, [a.seq]);
  assert.equal(a.payload.display.card.titleLine1, PAYLOAD.display.card.titleLine1);
  a.listeners.delete(listener);
  const seqAfter = a.seq;
  publishRecall(a, null, null);
  assert.equal(a.seq, seqAfter);
});

test('末尾卡片无 session store 时不借用其它会话的最近 payload', () => {
  const { storeFor, publishRecall, tailPayloadFor } = loadInternals();
  const a = storeFor('only-session');
  publishRecall(a, PAYLOAD, 'call-1');
  assert.equal(tailPayloadFor(a), PAYLOAD);
  assert.equal(tailPayloadFor(null), null);
  assert.equal(tailPayloadFor(storeFor('empty-session')), null);
});

/* ---------------- 2026-12-07 Host/Client 服务取法结构回归（Gate C） ---------------- */

test('Host index.js 用可选 ctx.inject 注册反馈命令，无顶层硬访问', () => {
  const hostPath = join(here, '..', '..', 'dsh-plugins', 'memagent-recall-card', 'index.js');
  const source = readFileSync(hostPath, 'utf8');
  // 修法：命令服务按可选能力注入
  assert.match(source, /ctx\.inject\(\s*\[\s*['"]commands['"]\s*\]\s*,/,
    'Host 必须用 ctx.inject(["commands"], ...) 可选注入，否则缺服务时整条 fiber 变 failed');
  assert.match(source, /cctx\.commands\.register\(/, '命令注册必须发生在注入回调内');
  // 原缺陷：顶层硬访问 ctx.commands / 导出硬依赖 inject
  assert.doesNotMatch(source, /(^|[^\w.])ctx\.commands\./, '不得在顶层直接访问 ctx.commands');
  assert.doesNotMatch(source, /export\s+const\s+inject\b/, '不得导出硬依赖 inject');
});

test('Client submitFeedback 用可选 ctx.get 取服务，无 ctx.sessions/ctx.remote 硬访问', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  assert.match(source, /ctx\.get\(\s*['"]sessions['"]\s*\)/, '必须用 ctx.get("sessions") 取会话服务');
  assert.match(source, /ctx\.get\(\s*['"]remote['"]\s*\)/, '必须用 ctx.get("remote") 取远程命令通道');
  assert.doesNotMatch(source, /const sessions = ctx && ctx\.sessions\b/, '不得硬访问 ctx.sessions');
  assert.doesNotMatch(source, /ctx\.remote\.commands\b/, '不得硬访问 ctx.remote.commands');
});
