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

/* ---------------- B-23：末尾卡片轮次水位必须按会话隔离 ---------------- */

test('B-23 tailGateOf 按会话隔离：B 会话第 1 轮不被 A 会话的高轮次压掉', () => {
  const { storeFor, tailGateOf } = loadInternals();
  const a = storeFor('tail-a');
  const b = storeFor('tail-b');
  assert.equal(tailGateOf(a, 50), true); // A 会话推进到第 50 轮，水位 50
  assert.equal(tailGateOf(b, 1), true); // B 会话第 1 轮照样出卡（修复前被全局水位判没）
  assert.equal(tailGateOf(a, 49), false); // 同会话内旧轮次仍被压掉
  assert.equal(tailGateOf(b, 1), true); // 同一轮次重渲染平局可见，不把自己判没
  assert.equal(tailGateOf(b, 2), true); // B 推进到第 2 轮
  assert.equal(tailGateOf(b, 1), false); // B 的旧轮次被压掉，且不影响 A
  assert.equal(tailGateOf(a, 50), true);
});

test('B-23 orphan 兜底水位独立于各会话 store', () => {
  const { tailGateOf, orphanTailState, storeFor } = loadInternals();
  assert.equal(tailGateOf(orphanTailState, 10), true);
  assert.equal(tailGateOf(orphanTailState, 9), false);
  // orphan 的高水位不得泄漏进正常会话
  assert.equal(tailGateOf(storeFor('tail-orphan-check'), 1), true);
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

/* ---------------- R-06：feedback fetch 全程超时/异常边界 ---------------- */

test('R-06：callFeedback 的 text() 读取也在超时/异常边界内；fetch 卡死在超时后如实报错', async () => {
  const { pathToFileURL } = await import('node:url');
  const hostUrl = pathToFileURL(join(here, '..', '..', 'dsh-plugins', 'memagent-recall-card', 'index.js')).href;
  const origFetch = globalThis.fetch;
  // AbortSignal.timeout 的定时器是 unref 的：测试需持有 ref 定时器保活事件循环，否则进程提前退出、测试被取消
  const keepAlive = setInterval(() => {}, 1000);
  const timeoutErr = (sig) => new Promise((_, reject) => {
    sig.addEventListener('abort', () => {
      const e = new Error('The operation was aborted due to timeout');
      e.name = 'TimeoutError';
      reject(e);
    });
  });
  try {
    // 场景1：fetch 永远 pending → 超时后返回「超时无响应」错误（不再永久挂起）
    globalThis.fetch = (_url, opts) => timeoutErr(opts.signal);
    await import(hostUrl); // 接缝由被测模块顶层挂载
    const callFeedback = globalThis.__memagentRecallCardHost.callFeedback;
    const t0 = Date.now();
    const out1 = await callFeedback('tok', { mem_id: 'm1', useful: true }, 60);
    assert.equal(out1.ok, false);
    assert.match(out1.error, /超时无响应/);
    assert.ok(Date.now() - t0 < 3000, '必须在超时边界内失败，而不是永久挂起');

    // 场景2：fetch 成功但 body 读取 hang → 同样在超时边界内失败（旧实现 text() 在 try 外）
    globalThis.fetch = async (_url, opts) => ({
      status: 200, ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => timeoutErr(opts.signal),
    });
    const out2 = await callFeedback('tok', { mem_id: 'm1', useful: true }, 60);
    assert.equal(out2.ok, false);
    assert.match(out2.error, /超时无响应/);
  } finally {
    clearInterval(keepAlive);
    globalThis.fetch = origFetch;
  }
});

test('R-07：stores Map 有上限淘汰——无监听旧 store 的 payload 被清，被订阅的不淘汰', () => {
  const { storeFor, publishRecall } = loadInternals();
  // evict-0 有历史 payload，但无订阅者 → 灌满触发淘汰后 store 必须被重建（payload 丢失）
  const old0 = storeFor('evict-0');
  publishRecall(old0, { hits: [], background: { items: [] }, display: {} }, 'call-evict');
  assert.equal(old0.payload != null, true, '前置：payload 已发布');
  for (let i = 0; i <= 50; i++) storeFor(`evict-fill-${i}`);
  const rebuilt0 = storeFor('evict-0');
  assert.notEqual(rebuilt0, old0, '无监听的旧 store 必须被淘汰重建');
  assert.equal(rebuilt0.payload, null, '重建后 payload 必须为空');
  // 被订阅的 store 不淘汰：挂监听器后灌满，它必须还是同一份
  const subscribed = storeFor('evict-keep');
  publishRecall(subscribed, { hits: [], background: { items: [] }, display: {} }, 'call-keep');
  const off = () => {};
  subscribed.listeners.add(off);
  for (let i = 60; i < 111; i++) storeFor(`evict-more-${i}`);
  assert.equal(storeFor('evict-keep'), subscribed, '被订阅的 store 不得被淘汰');
  assert.notEqual(storeFor('evict-keep').payload, null, '被订阅 store 的 payload 必须保留');
  subscribed.listeners.delete(off);
});

