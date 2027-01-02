/**
 * fold_card_check.mjs 单元测试（2027-01-01 统一协议版：复盘后沉淀前，只读审计，零阻断零回灌）
 * 判据：完整顺序 = 回答 → 凭证 → 唯一复盘 → 恰好一次 show_widget → 唯一沉淀行；
 *       卡前空 / 卡前沉淀 / 卡后空 / 卡后非沉淀正文 / 多次出卡 / 手写模板 / 重复复盘均只记审计。
 * 2026-11-30 根治：任何情况都 {continue:true} 且不带 hookSpecificOutput，只写审计。
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hook = join(process.cwd(), 'src/electron/host-hooks/fold_card_check.mjs');
const dirs: string[] = [];

let mod: any;
beforeAll(async () => {
  // 动态导入真实脚本：不再在测试里复制实现，避免双份逻辑漂移。
  // @ts-expect-error 钩子脚本是 .mjs 产物、无类型声明
  mod = await import('../../../electron/host-hooks/fold_card_check.mjs');
});

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp cleanup best effort */ }
  }
});

const user = (text: string) => JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'text', text }] });
const assistant = (text: string) => JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const card = JSON.stringify({ type: 'function_call', name: 'show_widget', arguments: { widget_code: '💠 Memory' } });
const fixedCard = JSON.stringify({ type: 'function_call', name: 'show_widget', arguments: { widget_code: '<details data-recall-card-v1>🧠 Memory ｜ 🎯 命中 1 条 ｜ ⚡ 省 100t</details>' } });
const cardResult = JSON.stringify({ type: 'function_call_result', name: 'show_widget' });
const recall = JSON.stringify({
  type: 'function_call_result', name: 'DeferExecuteTool',
  output: { text: JSON.stringify({ request_id: 'req_TEST', hits: [{ mem_id: 'm1' }] }) },
});

const REVIEW_BODY = '### 本次会话复盘\n**① 现象与真正根因**：旧协议互斥。\n**② 排查中走过的弯路**：多次重写。\n**③ 修复点与防复发机制**：统一位置。\n**④ 遗留未解项与下一步**：打包验证。';
const SEDIMENT = '沉淀：本轮无新耐久知识，跳过';
const beforeCard = (body = '主要回答内容', cred = '🔎 本轮召回：req_TEST') => `${body}\n\n${cred}\n\n${REVIEW_BODY}`;

function runHook(lines: string[], stopHookActive = false) {
  const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-'));
  dirs.push(dir);
  return runHookAt(dir, lines, stopHookActive);
}

function runHookAt(dir: string, lines: string[], stopHookActive = false) {
  const tp = join(dir, 'transcript.jsonl');
  writeFileSync(tp, lines.join('\n'), 'utf8');
  const r = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ transcript_path: tp, stop_hook_active: stopHookActive }),
    encoding: 'utf8',
    env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir },
  });
  let audit = '';
  try { audit = readFileSync(join(dir, 'MultiAgent Memory', 'logs', 'fold-card-check-audit.jsonl'), 'utf8'); } catch { /* no audit */ }
  return { ...r, audit, dir };
}

function runHookRawStdin(dir: string, stdin: string) {
  const r = spawnSync(process.execPath, [hook], {
    input: stdin,
    encoding: 'utf8',
    env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir },
  });
  let audit = '';
  try { audit = readFileSync(join(dir, 'MultiAgent Memory', 'logs', 'fold-card-check-audit.jsonl'), 'utf8'); } catch { /* no audit */ }
  return { ...r, audit };
}

describe('fold_card_check 判据（统一协议）', () => {
  it('合规：有召回 + 凭证 + 出卡 + 无三角', () => {
    const text = '正文\n\n沉淀：跳过\n\n🔎 本轮召回：req_01M83JADRKQ36ZP01RZY7XV2PH';
    expect(mod.validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: true })).toEqual([]);
  });

  it('兼容 WorkBuddy「召回凭证」凭证行', () => {
    const text = '正文\n\n沉淀：跳过\n\n🔎 召回凭证：req_01M83JADRKQ36ZP01RZY7XV2PH';
    expect(mod.validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: true })).toEqual([]);
  });

  it('零命中合规：有凭证但无卡', () => {
    const text = '正文\n\n⚠ 本轮召回零命中，已回退现查';
    expect(mod.validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: false })).toEqual([]);
  });

  it('无召回：不要求凭证与卡', () => {
    expect(mod.validateEcho({ hadRecall: false, assistantText: '纯问答正文', hasOutputCard: false })).toEqual([]);
  });

  it('漏凭证：有召回有卡但缺 🔎 行', () => {
    const issues = mod.validateEcho({ hadRecall: true, assistantText: '正文\n\n沉淀：跳过', hasOutputCard: true });
    expect(issues.some((i: string) => i.includes('凭证行'))).toBe(true);
  });

  it('漏卡违规：有召回有凭证但没出卡', () => {
    const text = '正文\n\n🔎 本轮召回：req_01M83JADRKQ36ZP01RZY7XV2PH';
    const issues = mod.validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: false });
    expect(issues.some((i: string) => i.includes('缺 show_widget'))).toBe(true);
  });

  it('正文手画黑三角：违规', () => {
    const text = '▶ ⚙ 事实优先\n\n🔎 本轮召回：req_01M83JADRKQ36ZP01RZY7XV2PH';
    const issues = mod.validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: true });
    expect(issues.some((i: string) => i.includes('三角'))).toBe(true);
  });

  it('凭证行后有卡片说明文字：违规', () => {
    const text = '正文\n\n🔎 本轮召回：req_01M83JADRKQ36ZP01RZY7XV2PH\n\n卡片已作为会话最后一条内容输出';
    const issues = mod.validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: true });
    expect(issues.some((i: string) => i.includes('说明文字'))).toBe(true);
  });

  it('重复复盘标题：违规（唯一一段复盘）', () => {
    const text = '正文\n\n### 本次会话复盘\n内容1\n\n### 本次会话复盘\n内容2\n\n🔎 本轮召回：req_TEST724';
    const issues = mod.validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: true });
    expect(issues.some((i: string) => i.includes('重复复盘'))).toBe(true);
  });

  it('多问题叠加', () => {
    const issues = mod.validateEcho({ hadRecall: true, assistantText: '▶ 三角\n正文', hasOutputCard: false });
    expect(issues.length).toBeGreaterThanOrEqual(2);
  });
});

describe('findTextAfterCard 最后一张卡后的正文', () => {
  it('卡前正文与卡后空正文：findTextAfterCard 如实报告 textAfterCard=false', () => {
    const r = mod.findTextAfterCard([assistant('正文+复盘+沉淀+🔎'), fixedCard, cardResult]);
    expect(r.textAfterCard).toBe(false);
    expect(r.bodyBeforeCard).toContain('正文+复盘+沉淀');
    expect(r.cardCount).toBe(1);
  });

  it('复盘后沉淀前形态：卡前回答/凭证/复盘，卡后仅沉淀行', () => {
    const r = mod.findTextAfterCard([assistant(beforeCard()), fixedCard, cardResult, assistant(SEDIMENT)]);
    expect(r.textAfterCard).toBe(true);
    expect(r.bodyBeforeCard).toContain('### 本次会话复盘');
    expect(r.allTextAfterCard).toBe(SEDIMENT);
  });

  it('卡后的空 assistant 消息不算正文', () => {
    const r = mod.findTextAfterCard([fixedCard, cardResult, assistant('   ')]);
    expect(r.textAfterCard).toBe(false);
  });

  it('无卡片时不误报', () => {
    const r = mod.findTextAfterCard([assistant('正文'), cardResult]);
    expect(r.textAfterCard).toBe(false);
    expect(r.cardCount).toBe(0);
  });

  it('卡片后有多段 assistant 正文时会全部合并', () => {
    const r = mod.findTextAfterCard([
      fixedCard,
      cardResult,
      assistant('卡后第一段'),
      assistant('卡后第二段'),
    ]);
    expect(r.textAfterCard).toBe(true);
    expect(r.allTextAfterCard).toContain('卡后第一段');
    expect(r.allTextAfterCard).toContain('卡后第二段');
    expect(r.lastText).toBe('卡后第二段');
  });

  it('嵌套对象与字符串化 JSON 中的 show_widget 也能识别', () => {
    const nested = JSON.stringify({
      type: 'event',
      payload: JSON.stringify({ item: { type: 'function_call', name: 'show_widget', arguments: { widget_code: 'x' } } }),
    });
    const r = mod.findTextAfterCard([nested, assistant('卡后正文')]);
    expect(r.cardCount).toBe(1);
    expect(r.textAfterCard).toBe(true);
    expect(r.allTextAfterCard).toContain('卡后正文');
  });

  it('多次出卡：cardCount 统计全部调用', () => {
    const r = mod.findTextAfterCard([fixedCard, fixedCard, assistant('正文')]);
    expect(r.cardCount).toBe(2);
    expect(r.textAfterCard).toBe(true);
  });
});

describe('classifyCardPlacement 统一协议判定（复盘后沉淀前）', () => {
  it('卡前空 / 卡前沉淀 / 卡后空 / 卡后非沉淀 / 重复都违规，卡前回答复盘 + 卡后单沉淀合规', () => {
    const cls = mod.classifyCardPlacement as (b: string, a: string) => { ok: boolean; tag: string; reason?: string };
    const pre = beforeCard();
    expect(cls('', SEDIMENT).tag).toBe('card-no-body');
    expect(cls(pre, '').tag).toBe('card-tail-empty');
    expect(cls(pre, SEDIMENT)).toEqual({ ok: true, tag: 'review-card-sediment' });
    expect(cls(`${pre}\n\n${SEDIMENT}`, SEDIMENT).tag).toBe('sediment-before-card');
    const long = '同一段正文被写了两遍所以要判重复'.repeat(6);
    expect(cls(long, long).tag).toBe('duplicated');
    expect(cls(long, long).reason).toContain('重复');
    expect(cls(pre, long).tag).toBe('card-after-extra');
    expect(cls(pre, '（卡片已输出）').tag).toBe('confirm-tail');
  });
});

describe('fold_card_check 只读审计（真脚本）', () => {
  it('真脚本·bad-event 不再静默放行：非 JSON 事件 → warn:bad-event + 可观测原因', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-bad-'));
    dirs.push(dir);
    const r = runHookRawStdin(dir, 'not-json-at-all');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('"continue":true');
    expect(r.audit).toContain('warn:bad-event');
    expect(r.audit).toContain('unparsable');
  });

  it('真脚本·空 stdin → warn:bad-event（empty-stdin）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-empty-'));
    dirs.push(dir);
    const r = runHookRawStdin(dir, '');
    expect(r.status).toBe(0);
    expect(r.audit).toContain('warn:bad-event');
    expect(r.audit).toContain('empty-stdin');
  });

  it('真脚本·空 stdin 的审计必须带调用方诊断', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-diag-'));
    dirs.push(dir);
    const r = spawnSync(process.execPath, [hook], {
      input: '',
      encoding: 'utf8',
      env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir, FCC_DIAG_PARENT: '0', CODEBUDDY_SESSION_ID: 'sess_X-1234567890' },
    });
    expect(r.status).toBe(0);
    const rec = JSON.parse(readFileSync(join(dir, 'MultiAgent Memory', 'logs', 'fold-card-check-audit.jsonl'), 'utf8').trim().split('\n').pop() as string);
    expect(rec.decision).toBe('warn:bad-event');
    expect(rec.diag.bytes).toBe(0);
    expect(rec.diag.is_tty).toBe(false);
    expect(rec.diag.argv0).toBe('fold_card_check.mjs');
    expect(typeof rec.diag.ppid).toBe('number');
    expect(rec.diag.cwd.length).toBeGreaterThan(0);
    expect(rec.diag.ids.sid).toBe('sess_X-1');
  });

  it('invokerDiag / parentImage 纯函数：只取指认宿主的少量 env、id 只留前 8 位', () => {
    const diag = mod.invokerDiag as (raw: string, o: any) => any;
    const d = diag('', {
      env: {
        CODEBUDDY_HOST: 'workbuddy-desktop', PATH: 'C:/Windows', WORKBUDDY_APP_VERSION: 'x'.repeat(60),
        CODEBUDDY_SESSION_ID: 'abcdef1234567890', CODEBUDDY_TOOL_CALL_ID: 'call_8ee99c6edfa64660bd8041ae',
      },
      argv: ['node', 'C:/a/b/fold_card_check.mjs', '--x'],
      ppid: 4321, parent: 'WorkBuddy.exe', isTTY: false, cwd: 'D:/x',
    });
    expect(d.bytes).toBe(0);
    expect(d.env.PATH).toBeUndefined();
    expect(d.env.WORKBUDDY_APP_VERSION.length).toBe(40);
    expect(d.env.CODEBUDDY_HOST).toBe('workbuddy-desktop');
    expect(d.ids.sid).toBe('abcdef12');
    expect(d.ids.tool).toBe('call_8ee');
    expect(d.argv0).toBe('fold_card_check.mjs');
    expect(d.argv_rest).toBe('--x');
    expect(d.parent).toBe('WorkBuddy.exe');
    const pi = mod.parentImage as (p: number, run: any) => string;
    expect(pi(4321, () => '"node.exe","4321","Console","1","10,000 K"\r\n')).toBe('node.exe');
    expect(pi(4321, () => '')).toBe('');
    expect(pi(0, () => '"node.exe","1","Console","1","1 K"\r\n')).toBe('');
  });

  it('真脚本·卡前正文且卡后重复正文 → 记 echo:issues（重复/卡后非沉淀）', () => {
    const body = '提交与推送已完成，8 个文件 +500 −94，门禁全绿，远端 main 同步。'.repeat(3);
    const r = runHook([recall, assistant(`${beforeCard(body)}\n\n${SEDIMENT}`), fixedCard, assistant(body)]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('hookSpecificOutput');
    expect(r.audit).toContain('echo:issues');
    expect(r.audit).toContain('重复');
  });

  it('真脚本·复盘后沉淀前合规：卡前回答+凭证+复盘 → 卡 → 卡后唯一沉淀行 → ok', () => {
    const body = '卡片在复盘后、沉淀前，正文只写一次，这一轮不再重复输出。'.repeat(4);
    const r = runHook([recall, assistant(beforeCard(body)), fixedCard, assistant(SEDIMENT)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('"decision":"ok"');
    expect(r.audit).not.toContain('重复');
  });

  it('真脚本·卡前无复盘 + 卡后唯一沉淀行 → 违规（复盘必须在卡前）', () => {
    const r = runHook([recall, assistant('我先查一下。'), fixedCard, assistant(SEDIMENT)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:issues');
    expect(r.audit).toContain('卡片前缺少唯一一段');
  });

  it('真脚本·卡后为空 → 记 echo:issues（卡后缺少沉淀结论行）', () => {
    const r = runHook([recall, assistant(beforeCard()), fixedCard]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:issues');
    expect(r.audit).toContain('缺少沉淀结论行');
  });

  it('真脚本·每轮多次出卡 → 记 echo:issues（多次调用）', () => {
    const r = runHook([recall, assistant(beforeCard()), fixedCard, fixedCard, assistant(SEDIMENT)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:issues');
    expect(r.audit).toContain('多次调用 show_widget');
  });

  it('真脚本·最终正文重复两段复盘 → 记 echo:issues（重复复盘标题）', () => {
    const r = runHook([recall, assistant(`${beforeCard()}\n\n### 本次会话复盘\n第二段复盘`), fixedCard, assistant(SEDIMENT)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:issues');
    expect(r.audit).toContain('重复复盘');
  });

  it('真脚本·死循环回归：凭证行后补确认语 → 只审计不阻断，且不误报「缺凭证」', () => {
    const r = runHook([
      recall,
      assistant(beforeCard()), fixedCard, assistant(`${SEDIMENT}\n\n（卡片已独立输出，卡后无额外正文。）`),
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).not.toContain('缺 🔎');
    expect(r.audit).not.toContain('缺凭证');
    expect(r.audit).toContain('echo:issues');
  });

  it('真脚本：回答+凭证+复盘 → 出卡 → 唯一沉淀行 → ok', () => {
    const r = runHook([recall, assistant(beforeCard()), fixedCard, assistant(SEDIMENT)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('"decision":"ok"');
  });

  it('真脚本：WorkBuddy「🔎 召回凭证：req_xxx」同样通过', () => {
    const r = runHook([recall, assistant(beforeCard('正文', '🔎 召回凭证：req_TEST')), fixedCard, assistant(SEDIMENT)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('"decision":"ok"');
    expect(r.audit).not.toContain('缺 🔎');
  });

  it('真脚本：手写卡（无固定模板标识）→ 只记 echo:hand-written-card，不阻断', () => {
    const r = runHook([recall, assistant(beforeCard()), card, assistant(SEDIMENT)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:hand-written-card');
    expect(r.stdout).not.toContain('hookSpecificOutput');
  });

  it('真脚本：仅缺凭证（软违规）→ exit 0 且审计记 issues，不注入提醒', () => {
    const r = runHook([recall, assistant(beforeCard('正文无凭证', '')), fixedCard, assistant(SEDIMENT)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('凭证行');
    expect(r.stdout).not.toContain('hookSpecificOutput');
  });

  it('真脚本：嵌套对象/字符串化 JSON 里的 show_widget 固定模板也能正确识别', () => {
    const nested = JSON.stringify({
      type: 'event',
      payload: JSON.stringify({
        item: { type: 'function_call', name: 'show_widget', arguments: { widget_code: '<div data-recall-card-v1>固定模板</div>' } },
      }),
    });
    const r = runHook([recall, assistant(beforeCard()), nested, assistant(SEDIMENT)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('"decision":"ok"');
  });

  it('真脚本：stop_hook_active 时直接放行，阻断重试不循环', () => {
    const r = runHook([recall, assistant('正文 🔎 本轮召回：req_TEST'), card, assistant('卡后正文')], true);
    expect(r.status).toBe(0);
  });

  it('真脚本·互搏回归：Stop 回灌轮一律放行', () => {
    const feedback = user('Stop hook feedback:\n本轮回答尚未输出「本次会话复盘」…');
    const r = runHook([
      user('真实提问'), assistant('正文+复盘+沉淀 🔎 本轮召回：req_TEST'), card,
      assistant('（卡片已输出，卡后无额外正文。）'),
      feedback,
      assistant('### 本次会话复盘\n**① …**\n沉淀：跳过\n🔎 本轮召回：req_TEST'),
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('pass:feedback-turn');
  });

  it('真脚本·跨轮回归：上一轮的卡 + 本轮新提问的正文，不再误判卡后正文', () => {
    const r = runHook([
      assistant('上一轮正文 🔎 本轮召回：req_TEST'), card,
      user('用户的下一个真实问题'),
      assistant('本轮正文 🔎 本轮召回：req_TEST2'),
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('"decision":"ok"');
    expect(r.audit).not.toContain('echo:issues');
  });

  it('真脚本·无 Stop 前缀的【复盘补漏】反馈，后面跟纯 meta 仍识别为反馈轮', () => {
    const meta = user('<system-reminder>仅宿主元数据</system-reminder>');
    const r = runHook([
      user('真实提问'),
      assistant('正文+复盘 🔎 本轮召回：req_TEST'),
      user('【复盘补漏】上一轮缺少复盘'),
      meta,
      assistant('已响应反馈。'),
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('pass:feedback-turn');
    expect(r.stdout).not.toContain('hookSpecificOutput');
  });

  it('真脚本·【折叠卡违规】反馈即使无 Stop 前缀，也记 echo:feedback-fold-card', () => {
    const r = runHook([
      user('真实提问'),
      assistant('正文 🔎 本轮召回：req_TEST'),
      user('【折叠卡违规·只做一件事】删掉卡片后的正文'),
      assistant('已响应反馈。'),
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:feedback-fold-card');
    expect(r.stdout).not.toContain('hookSpecificOutput');
  });

  it('真脚本·本轮内卡后非沉淀正文：统一协议下判违规（卡后只允许沉淀行）', () => {
    const r = runHook([
      user('真实提问'),
      assistant(beforeCard()), fixedCard, assistant('卡后又多说了'),
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:issues');
    expect(r.stdout).not.toContain('hookSpecificOutput');
  });

  it('真脚本·折叠卡回灌轮写了正文 → 仍 exit 0、零回灌（只记 echo:feedback-fold-card）', () => {
    const fb = user('Stop hook feedback:\n【折叠卡违规·只做一件事】把「最后一张召回卡之后」的 assistant 文字整段删掉即可');
    const r = runHook([
      user('真实提问'), assistant('正文+复盘 🔎 本轮召回：req_TEST'), fixedCard,
      assistant('卡后一句'), fb,
      assistant('正文又写一遍+复盘 🔎 本轮召回：req_TEST'), fixedCard,
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:feedback-fold-card');
    expect(r.stdout).not.toContain('hookSpecificOutput');
  });

  it('固定模板标识与内核同源：hook 与 recallInsight 都用 data-recall-card-v1', () => {
    const src = readFileSync(hook, 'utf8');
    expect(src).toContain("'data-recall-card-v1'");
    expect(src).not.toContain('data-recall-card-v2');
  });

  it('真脚本·回灌轮零输出 → 仍只审计放行', () => {
    const fb = user('Stop hook feedback:\n【折叠卡违规·只做一件事】把最后一张召回卡之后的文字删掉');
    const r = runHook([
      user('真实提问'), assistant('正文 🔎 本轮召回：req_TEST'), fixedCard,
      assistant('卡后一句'), fb,
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:feedback-fold-card');
  });

  it('真脚本·同一转录重复触发：每次都 exit 0、无回灌', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-once-'));
    dirs.push(dir);
    const bad = [user('真实提问'), assistant('正文 🔎 本轮召回：req_TEST'), fixedCard, assistant('卡后正文')];
    const first = runHookAt(dir, bad);
    const second = runHookAt(dir, bad);
    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    expect(first.stdout).not.toContain('hookSpecificOutput');
    expect(second.stdout).not.toContain('hookSpecificOutput');
  });

  it('纯函数：sliceCurrentTurn 跳过 cb_summary 与纯 system-reminder，只取真实用户之后', () => {
    const slice = mod.sliceCurrentTurn as (lines: string[]) => string[];
    const nextAnswer = assistant('本轮唯一正文');
    const scoped = slice([
      assistant('上一轮正文'),
      card,
      user('<cb_summary>摘要</cb_summary>'),
      user('<system-reminder>仅元数据</system-reminder>'),
      user('<system-reminder>时间</system-reminder>\n<user_query>新的真实问题</user_query>'),
      nextAnswer,
    ]);
    expect(scoped).toEqual([nextAnswer]);
  });

  it('纯函数：嵌套对象/字符串化 JSON 中的真实用户消息也作为轮次边界', () => {
    const slice = mod.sliceCurrentTurn as (lines: string[]) => string[];
    const nestedUser = JSON.stringify({
      type: 'event',
      payload: JSON.stringify({
        message: { type: 'message', role: 'user', content: [{ type: 'text', text: '<user_query>新的嵌套问题</user_query>' }] },
      }),
    });
    const nextAnswer = assistant('本轮唯一正文');
    const scoped = slice([
      assistant('上一轮正文'),
      fixedCard,
      nestedUser,
      nextAnswer,
    ]);
    expect(scoped).toEqual([nextAnswer]);
  });

  it('纯函数：嵌套字符串化 JSON 中的反馈轮也能识别', () => {
    const isFeedbackTurn = mod.isFeedbackTurn as (lines: string[]) => boolean;
    const nestedFeedback = JSON.stringify({
      type: 'event',
      payload: JSON.stringify({ message: { type: 'message', role: 'user', content: [{ type: 'text', text: '【复盘补漏】上一轮缺少复盘' }] } }),
    });
    expect(isFeedbackTurn([user('真实提问'), assistant('只有正文'), nestedFeedback])).toBe(true);
  });

  it('纯函数：lastUserText / isFeedbackTurn 跳过尾随 meta，仍能定位反馈消息', () => {
    const lastUserText = mod.lastUserText as (lines: string[]) => string;
    const isFeedbackTurn = mod.isFeedbackTurn as (lines: string[]) => boolean;
    const lines = [
      user('真实提问'),
      user('【复盘补漏】上一轮缺少复盘'),
      user('<system-reminder>仅宿主元数据</system-reminder>'),
    ];
    expect(isFeedbackTurn(lines)).toBe(true);
    expect(lastUserText(lines)).toContain('【复盘补漏】');
  });

  it('入口闸门：被 import 时 IS_MAIN=false', () => {
    expect(mod.IS_MAIN).toBe(false);
  });

  it('parseHookEvent 纯函数：空 stdin/非 JSON 给原因，BOM 与前缀杂字可容忍', () => {
    const parse = mod.parseHookEvent as (raw: string) => { evt?: any; error?: string };
    expect(parse('').error).toContain('empty-stdin');
    expect(parse('garbage').error).toContain('unparsable');
    expect(parse('\uFEFF{"transcript_path":"x"}').evt?.transcript_path).toBe('x');
    expect(parse('noise before {"transcript_path":"y"}').evt?.transcript_path).toBe('y');
  });

  it('blockedRecently 纯函数：同转录 10 分钟内算已阻断，超时/换转录/空状态都不算', () => {
    const blockedRecently = mod.blockedRecently as (prev: any, tp: string, now: number) => boolean;
    const now = 1_700_000_000_000;
    expect(blockedRecently({ tp: 'a', at: now - 1000 }, 'a', now)).toBe(true);
    expect(blockedRecently({ tp: 'a', at: now - 11 * 60 * 1000 }, 'a', now)).toBe(false);
    expect(blockedRecently({ tp: 'b', at: now - 1000 }, 'a', now)).toBe(false);
    expect(blockedRecently(null, 'a', now)).toBe(false);
  });
});
