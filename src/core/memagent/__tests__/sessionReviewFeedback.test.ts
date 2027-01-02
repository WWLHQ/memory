/**
 * session_review.mjs 回归测试：
 * 非 strict 只审计不回灌、strict 保持阻断、反馈放行、当前轮边界（最后一张卡后的正文）与四段式兼容。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hook = join(process.cwd(), 'src/electron/host-hooks/session_review.mjs');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp cleanup best effort */ }
  }
});

type RunOptions = {
  strict?: boolean;
  stopHookActive?: boolean;
  lastAssistantMessage?: string;
};

function runHook(lines: string[], options: RunOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'session-review-'));
  dirs.push(dir);
  const tp = join(dir, 'transcript.jsonl');
  writeFileSync(tp, lines.join('\n'), 'utf8');
  const event: Record<string, unknown> = {
    transcript_path: tp,
    stop_hook_active: options.stopHookActive ?? false,
  };
  if (options.lastAssistantMessage !== undefined) event.last_assistant_message = options.lastAssistantMessage;
  const r = spawnSync(process.execPath, [hook, ...(options.strict ? ['--strict', '--client', 'codex'] : [])], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir, MEMAGENT_MCP_URL: 'http://127.0.0.1:1/mcp' },
  });
  let audit = '';
  for (const p of [
    join(dir, 'MultiAgent Memory', 'session-review-audit.jsonl'),
    join(dir, 'MultiAgent Memory', 'logs', 'session-review-audit.jsonl'),
    join(dir, 'logs', 'session-review-audit.jsonl'),
  ]) {
    try { audit = readFileSync(p, 'utf8'); break; } catch { /* try next */ }
  }
  return { ...r, audit };
}

const user = (text: string) => JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'text', text }] });
const assistant = (text: string) => JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const widget = () => JSON.stringify({ type: 'function_call', name: 'show_widget', arguments: { title: '本轮召回统计与明细' } });

const REVIEW_BODY = [
  '**① 现象与真正根因**：重复输出。',
  '**② 排查中走过的弯路**：误取了旧轮正文。',
  '**③ 修复点与防复发机制**：按真实用户边界取文。',
  '**④ 遗留未解项与下一步**：继续观察真实宿主。',
].join('\n\n');
const FULL_REVIEW = `正文\n\n### 本次会话复盘\n${REVIEW_BODY}\n\n沉淀：本轮无新耐久知识，跳过`;
const REVIEW_PART = FULL_REVIEW.split('\n\n沉淀：')[0];
const SEDIMENT_PART = '沉淀：本轮无新耐久知识，跳过';
const META_ONLY = '<system-reminder>\n仅宿主元数据，不是真实用户提问。\n</system-reminder>';

describe('session_review.mjs 非 strict 只审计不回灌', () => {
  it('缺复盘：exit 0、{continue:true}、无 hookSpecificOutput、只记 advisory:no-review', () => {
    const r = runHook([user('真实提问'), assistant('只有正文，没有复盘和沉淀')]);
    const out = JSON.parse(r.stdout || '{}');
    expect(r.status).toBe(0);
    expect(out).toEqual({ continue: true });
    expect(r.stdout).not.toContain('hookSpecificOutput');
    expect(r.audit).toContain('advisory:no-review');
  });

  it('有复盘但缺沉淀：只记 advisory:no-sediment，不制造第二次输出', () => {
    const r = runHook([
      user('真实提问'),
      assistant(`正文\n\n### 本次会话复盘\n${REVIEW_BODY}`),
    ]);
    const out = JSON.parse(r.stdout || '{}');
    expect(out).toEqual({ continue: true });
    expect(r.audit).toContain('advisory:no-sediment');
  });
});

describe('session_review.mjs strict 与既有契约', () => {
  it('strict 缺复盘仍阻断，并记录 block:no-review', () => {
    const r = runHook([user('真实提问'), assistant('只有正文，没有复盘和沉淀')], { strict: true });
    const out = JSON.parse(r.stdout || '{}');
    expect(r.status).toBe(0);
    expect(out.decision).toBe('block');
    expect(out.reason).toContain('本次会话复盘');
    expect(r.audit).toContain('block:no-review');
  });

  it('strict 下 **① 现象与真正根因** 等圈码四段通过', () => {
    const r = runHook([user('真实提问'), assistant(FULL_REVIEW)], { strict: true });
    const out = JSON.parse(r.stdout || '{}');
    expect(out).toEqual({ continue: true });
    expect(r.audit).toContain('pass:skip-or-hold');
  });

  it('stop_hook_active 直接放行', () => {
    const r = runHook([user('真实提问'), assistant('无复盘')], { stopHookActive: true });
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
  });
});

describe('session_review.mjs 当前轮边界与统一出卡协议', () => {
  it('Stop feedback 注入轮即使无复盘也放行', () => {
    const r = runHook([
      user('真实提问'),
      assistant('正文\n\n沉淀：本轮无新耐久知识，跳过'),
      user('Stop hook feedback:\n本轮回答尚未输出「本次会话复盘」…'),
      assistant('已按纠偏删除卡后文字。'),
    ]);
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).toContain('pass:feedback-turn');
  });

  it('反馈后跟纯宿主 meta 消息，仍识别为反馈轮', () => {
    const r = runHook([
      user('真实提问'),
      assistant('只有正文'),
      user('【复盘补漏】上一轮缺少复盘'),
      user(META_ONLY),
      assistant('已响应反馈。'),
    ]);
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).toContain('pass:feedback-turn');
  });

  it('复盘后沉淀前出卡：卡前复盘 + widget + 卡后沉淀行，放行', () => {
    const r = runHook([
      user('真实提问'),
      assistant(`${REVIEW_PART}\n\n🔎 本轮召回：req_01M8BXBS150DG84W6FDB8D2TJ1`),
      widget(),
      assistant(SEDIMENT_PART),
    ]);
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).toContain('pass:skip-or-hold');
    expect(r.audit).not.toContain('advisory:no-review');
  });

  it('卡前有复盘但卡后缺沉淀行：判缺沉淀，不再误判 empty-tail', () => {
    const r = runHook([
      user('真实提问'),
      assistant(REVIEW_PART),
      widget(),
    ]);
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).not.toContain('"decision":"pass:');
    expect(r.audit).toContain('no-sediment');
    expect(r.audit).not.toContain('empty-tail');
  });

  it('卡前进度短句 + 卡后完整复盘：合并全文识别复盘，放行', () => {
    const r = runHook([
      user('真实提问'),
      assistant('我先查一下现有实现。'),
      widget(),
      assistant(FULL_REVIEW),
    ]);
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).not.toContain('advisory:no-review');
  });

  it('嵌套对象/字符串化 JSON 里的 show_widget 不破坏全文复盘识别', () => {
    const nested = JSON.stringify({
      type: 'event',
      payload: JSON.stringify({ item: { type: 'function_call', name: 'show_widget', arguments: { widget_code: 'x' } } }),
    });
    const r = runHook([
      user('真实提问'),
      assistant(FULL_REVIEW),
      nested,
      assistant(FULL_REVIEW),
    ]);
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).not.toContain('advisory:no-review');
  });

  it('嵌套对象/字符串化 JSON 中的最新真实用户消息也作为当前轮边界', () => {
    const nestedUser = JSON.stringify({
      type: 'event',
      payload: JSON.stringify({ message: { type: 'message', role: 'user', content: [{ type: 'text', text: '<user_query>新的嵌套提问</user_query>' }] } }),
    });
    const r = runHook([
      user('上一轮真实问题'),
      assistant(FULL_REVIEW),
      nestedUser,
      assistant('这一轮只有正文，没有复盘'),
    ]);
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).toContain('advisory:no-review');
  });

  it('当前 Stop 轮不会误用上一轮旧卡与旧复盘', () => {
    const r = runHook([
      user('上一轮真实问题'),
      assistant(FULL_REVIEW),
      widget(),
      user('这一轮真实新问题'),
      assistant('这一轮只有正文，没有复盘'),
    ]);
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).toContain('advisory:no-review');
  });

  it('WorkBuddy cb_summary 不算真实用户边界，也不会遮住上一轮完整复盘', () => {
    const r = runHook([
      user('真实提问'),
      assistant(FULL_REVIEW.replace('本次会话复盘', '本次问题复盘')),
      user('<cb_summary>\n会话摘要\n</cb_summary>'),
    ]);
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).not.toContain('advisory:no-review');
  });

  it('非 strict 读取成功但为空时不回退 eventTail，避免旧卡片说明语冒充最终正文', () => {
    const r = runHook(
      [user('真实提问')],
      { lastAssistantMessage: FULL_REVIEW },
    );
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).not.toContain('"decision":"pass:');
    expect(r.audit).toContain('empty-tail');
  });

  it('非 strict 读转录当前轮完整正文（卡前复盘+卡后沉淀），忽略 last_assistant_message 短确认语', () => {
    const r = runHook(
      [user('真实提问'), assistant(REVIEW_PART), widget(), assistant(SEDIMENT_PART)],
      { lastAssistantMessage: '（卡片已输出，卡后零文字）' },
    );
    expect(JSON.parse(r.stdout || '{}')).toEqual({ continue: true });
    expect(r.audit).not.toContain('advisory:no-review');
  });
});
