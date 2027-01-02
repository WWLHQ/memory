/**
 * session_review_patch.mjs 回归测试：
 * 默认只审计不注入（只有显式 --patch 才注入）、真实用户轮次边界、宿主注入块、反馈放行、
 * 最后一张卡后的正文边界与 strict 兼容。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hook = join(process.cwd(), 'src/electron/host-hooks/session_review_patch.mjs');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp cleanup best effort */ }
  }
});

function runHook(lines: string[], args: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'session-review-patch-'));
  dirs.push(dir);
  const tp = join(dir, 'transcript.jsonl');
  writeFileSync(tp, lines.join('\n'), 'utf8');
  const r = spawnSync(process.execPath, [hook, ...args], {
    input: JSON.stringify({ transcript_path: tp }),
    encoding: 'utf8',
    env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir, MEMAGENT_MCP_URL: 'http://127.0.0.1:1/mcp' },
  });
  let audit = '';
  for (const p of [
    join(dir, 'MultiAgent Memory', 'session-review-patch-audit.jsonl'),
    join(dir, 'MultiAgent Memory', 'logs', 'session-review-patch-audit.jsonl'),
    join(dir, 'logs', 'session-review-patch-audit.jsonl'),
  ]) {
    try { audit = readFileSync(p, 'utf8'); break; } catch { /* try next */ }
  }
  return { ...r, audit };
}

const user = (text: string) => JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'text', text }] });
const assistant = (text: string) => JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const widget = () => JSON.stringify({ type: 'function_call', name: 'show_widget', arguments: { title: '本轮召回统计与明细' } });

const FULL_REVIEW = [
  '正文',
  '### 本次会话复盘',
  '**① 现象与真正根因**：重复输出。',
  '**② 排查中走过的弯路**：误取了旧轮正文。',
  '**③ 修复点与防复发机制**：按真实用户边界取文。',
  '**④ 遗留未解项与下一步**：继续观察真实宿主。',
  '🔎 本轮召回：req_01M8BXBS150DG84W6FDB8D2TJ1',
  '沉淀：本轮无新耐久知识，跳过',
].join('\n\n');

const REVIEW_PART = FULL_REVIEW.split('\n\n沉淀：')[0];
const SEDIMENT_PART = '沉淀：本轮无新耐久知识，跳过';

const CB_SUMMARY = '<cb_summary>\n上一轮会话摘要，不是真实用户提问。\n</cb_summary>';
const META_ONLY = '<system-reminder>\n仅宿主元数据，不是真实用户提问。\n</system-reminder>';
const REAL_WRAPPED = [
  '<system-reminder>当前时间与工具提示</system-reminder>',
  '<user_query>整个生产过程能否实现自动</user_query>',
].join('\n');

function injected(r: ReturnType<typeof runHook>): string {
  const out = JSON.parse(r.stdout || '{}');
  return out.hookSpecificOutput?.additionalContext || '';
}

describe('session_review_patch.mjs 默认只审计，显式 --patch 才注入', () => {
  it('普通缺复盘：默认不注入 additionalContext，只记 patch:no-review', () => {
    const r = runHook([user('真实提问'), assistant('只有正文，没有复盘和沉淀')]);
    expect(injected(r)).toBe('');
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).toContain('patch:no-review');
  });

  it('显式 --patch：缺复盘才输出 additionalContext 提醒', () => {
    const r = runHook([user('真实提问'), assistant('只有正文，没有复盘和沉淀')], ['--patch']);
    const text = injected(r);
    expect(text).toContain('复盘补漏');
    expect(text).toContain('历史消息不可编辑');
    expect(text).toContain('接下来生成的最终回答');
    expect(text).not.toContain('只改上一行');
    expect(text).not.toContain('只改写已有复盘段');
    expect(r.audit).toContain('patch:no-review');
  });

  it('显式 --patch：普通 system-reminder + user_query 是真实提问，仍会补漏', () => {
    const r = runHook([
      user('上一轮真实问题'),
      assistant('只有正文，没有复盘'),
      user(REAL_WRAPPED),
    ], ['--patch']);
    expect(injected(r)).toContain('复盘补漏');
    expect(r.audit).toContain('patch:no-review');
    expect(r.audit).not.toContain('pass:feedback-turn');
  });
});

describe('session_review_patch.mjs 真实轮次与复盘后沉淀前出卡', () => {
  it('复盘后沉淀前出卡：卡前复盘 + widget + 卡后沉淀行，不再补漏', () => {
    const r = runHook([user('真实提问'), assistant(REVIEW_PART), widget(), assistant(SEDIMENT_PART)], ['--patch']);
    expect(injected(r)).toBe('');
    expect(r.audit).toContain('pass:skip-or-hold');
  });

  it('卡前有复盘但卡后缺沉淀行：记录 no-sediment 而非 empty-tail（--patch 才注入补齐提示）', () => {
    const r = runHook([user('真实提问'), assistant(REVIEW_PART), widget()], ['--patch']);
    expect(injected(r)).toContain('沉淀：');
    expect(r.audit).toContain('patch:no-sediment');
    expect(r.audit).not.toContain('pass:empty-tail');
    expect(r.audit).not.toContain('patch:no-review');
  });

  it('卡前进度短句 + 卡后完整复盘：合并全文识别复盘，放行', () => {
    const r = runHook([user('真实提问'), assistant('我先查一下现有实现。'), widget(), assistant(FULL_REVIEW)], ['--patch']);
    expect(injected(r)).toBe('');
    expect(r.audit).not.toContain('patch:no-review');
  });

  it('嵌套对象/字符串化 JSON 中的当前真实用户消息也切出上一轮边界', () => {
    const nestedUser = JSON.stringify({
      type: 'event',
      payload: JSON.stringify({ message: { type: 'message', role: 'user', content: [{ type: 'text', text: '<user_query>当前新提问</user_query>' }] } }),
    });
    const r = runHook([
      user('上一轮真实问题'),
      assistant(FULL_REVIEW),
      nestedUser,
      assistant('当前回答只有正文，没有复盘'),
    ], ['--patch']);
    expect(injected(r)).toContain('复盘补漏');
    expect(r.audit).toContain('patch:no-review');
  });

  it('WorkBuddy 跨轮夹具：上一轮画卡与复盘、cb_summary、新 user_query 不会触发补漏', () => {
    const r = runHook([
      user('上一轮真实问题'),
      assistant('进度：先并行检查相关文件。'),
      widget(),
      assistant(FULL_REVIEW.replace('本次会话复盘', '本次问题复盘')),
      user(CB_SUMMARY),
      user(REAL_WRAPPED),
    ], ['--patch']);
    expect(injected(r)).toBe('');
    expect(r.audit).not.toContain('patch:no-review');
  });

  it('嵌套对象/字符串化 JSON 中的 show_widget 也作为上一轮取文边界', () => {
    const nested = JSON.stringify({
      type: 'event',
      payload: JSON.stringify({ item: { type: 'function_call', name: 'show_widget', arguments: { widget_code: 'x' } } }),
    });
    const r = runHook([
      user('上一轮真实问题'),
      assistant(FULL_REVIEW),
      nested,
      assistant(FULL_REVIEW),
      user(REAL_WRAPPED),
    ], ['--patch']);
    expect(injected(r)).toBe('');
    expect(r.audit).not.toContain('patch:no-review');
  });
});

describe('session_review_patch.mjs 反馈识别与 strict 兼容', () => {
  it.each([
    'Stop hook feedback:\n本轮回答尚未输出「本次会话复盘」…',
    '【复盘补漏】上一轮缺少沉淀结论',
    '【折叠卡违规·只做一件事】删掉卡片后的正文',
  ])('反馈回灌轮放行：%s', (feedback) => {
    const r = runHook([user('真实提问'), assistant('只有正文'), user(feedback), assistant('已响应反馈。')], ['--patch']);
    expect(injected(r)).toBe('');
    expect(r.audit).toContain('pass:feedback-turn');
  });

  it('反馈后面跟纯宿主 meta 消息，仍向前识别到反馈轮', () => {
    const r = runHook([
      user('真实提问'),
      assistant('只有正文'),
      user('【复盘补漏】上一轮缺少复盘'),
      user(META_ONLY),
      assistant('已响应反馈。'),
    ], ['--patch']);
    expect(injected(r)).toBe('');
    expect(r.audit).toContain('pass:feedback-turn');
  });

  it('--strict 兼容 **①…④** 四段式并正常放行', () => {
    const r = runHook([user('真实提问'), assistant(FULL_REVIEW)], ['--strict', '--client', 'codex']);
    const out = JSON.parse(r.stdout || '{}');
    expect(r.status).toBe(0);
    expect(out.continue).toBe(true);
    expect(r.audit).toContain('pass:skip-or-hold');
  });
});
