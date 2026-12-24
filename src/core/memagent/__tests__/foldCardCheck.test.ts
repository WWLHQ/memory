/**
 * fold_card_check.mjs 单元测试（2026-11-30 根治版：只读审计，零阻断零回灌）
 * 判据：召回卡必须由 show_widget 渲染；有召回且命中>0 必须出卡；零命中可不出；
 *       卡片后不得再有 assistant 正文。
 * 2026-11-30 根治：宿主不传 stop_hook_active，exit 2 / additionalContext 均被当新 user
 *       消息回灌 → 模型重写整条 → 又出卡 → 又卡后正文 → 死循环（当日实测 6 次）。
 *       新契约：任何情况都 {continue:true} 且不带 hookSpecificOutput，只写审计。
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RECALL_CREDENTIAL = /🔎\s*(?:本轮召回|召回凭证)[：:]\s*req_[0-9A-Z]+/;
const RECALL_ZERO_CRED = /⚠\s*本轮召回零命中/;
const HAND_DRAWN_TRIANGLE = /[▶▸▾◄]/;

function validateEcho({ hadRecall, assistantText, hasOutputCard }: { hadRecall: boolean; assistantText: string; hasOutputCard: boolean }) {
  const issues: string[] = [];
  if (hadRecall && !RECALL_CREDENTIAL.test(assistantText) && !RECALL_ZERO_CRED.test(assistantText)) {
    issues.push('本轮已召回但正文缺 🔎 本轮召回：req_xxx 凭证行');
  }
  const isZeroHit = RECALL_ZERO_CRED.test(assistantText);
  if (hadRecall && !isZeroHit && !hasOutputCard) {
    issues.push('本轮召回命中但缺 show_widget 折叠卡');
  }
  if (HAND_DRAWN_TRIANGLE.test(assistantText)) {
    issues.push('正文含手画三角符号');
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

/** 与钩子 findTextAfterCard 逐字同逻辑：定位最后一张卡与最后一段正文的行号 */
function findTextAfterCard(lines: string[]) {
  let lastCardLine = -1;
  let lastTextLine = -1;
  let lastText = '';
  for (let i = 0; i < lines.length; i += 1) {
    let obj: any;
    try { obj = JSON.parse(lines[i]); } catch { continue; }
    if ((obj.type === 'function_call' || obj.type === 'tool_use') && obj.name === 'show_widget') lastCardLine = i;
    if (obj.type === 'message' && obj.role === 'assistant' && Array.isArray(obj.content)) {
      const t = obj.content.filter((c: any) => c?.type === 'output_text' || c?.type === 'text').map((c: any) => c.text || '').join('');
      if (t.trim()) { lastTextLine = i; lastText = t; }
    }
  }
  const afterTexts: string[] = [];
  if (lastCardLine >= 0) {
    for (let i = lastCardLine + 1; i < lines.length; i += 1) {
      let obj: any;
      try { obj = JSON.parse(lines[i]); } catch { continue; }
      if (obj?.type !== 'message' || obj.role !== 'assistant' || !Array.isArray(obj.content)) continue;
      const t = obj.content
        .filter((c: any) => typeof c?.text === 'string' && c.type !== 'image_blob_ref')
        .map((c: any) => c.text || '')
        .join('\n');
      if (t.trim()) afterTexts.push(t);
    }
    if (afterTexts.length > 0) lastText = afterTexts[afterTexts.length - 1];
  }
  return {
    lastCardLine,
    lastTextLine,
    textAfterCard: lastCardLine >= 0 && afterTexts.length > 0,
    allTextAfterCard: afterTexts.join('\n\n'),
    lastText,
  };
}

describe('fold_card_check 判据（最终版：必须出卡）', () => {
  it('合规：有召回 + 凭证 + 出卡 + 无三角', () => {
    const text = '正文\n\n沉淀：跳过\n\n🔎 本轮召回：req_01M83JADRKQ36ZP01RZY7XV2PH';
    expect(validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: true })).toEqual([]);
  });

  it('兼容 WorkBuddy「召回凭证」凭证行', () => {
    const text = '正文\n\n沉淀：跳过\n\n🔎 召回凭证：req_01M83JADRKQ36ZP01RZY7XV2PH';
    expect(validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: true })).toEqual([]);
  });

  it('零命中合规：有凭证但无卡', () => {
    const text = '正文\n\n⚠ 本轮召回零命中，已回退现查';
    expect(validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: false })).toEqual([]);
  });

  it('无召回：不要求凭证与卡', () => {
    expect(validateEcho({ hadRecall: false, assistantText: '纯问答正文', hasOutputCard: false })).toEqual([]);
  });

  it('漏凭证：有召回有卡但缺 🔎 行', () => {
    const issues = validateEcho({ hadRecall: true, assistantText: '正文\n\n沉淀：跳过', hasOutputCard: true });
    expect(issues.some(i => i.includes('凭证行'))).toBe(true);
  });

  it('漏卡违规：有召回有凭证但没出卡（核心新增判据）', () => {
    const text = '正文\n\n🔎 本轮召回：req_01M83JADRKQ36ZP01RZY7XV2PH';
    const issues = validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: false });
    expect(issues.some(i => i.includes('缺 show_widget'))).toBe(true);
  });

  it('正文手画黑三角：违规', () => {
    const text = '▶ ⚙ 事实优先\n\n🔎 本轮召回：req_01M83JADRKQ36ZP01RZY7XV2PH';
    const issues = validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: true });
    expect(issues.some(i => i.includes('三角'))).toBe(true);
  });

  it('凭证行后有卡片说明文字：违规', () => {
    const text = '正文\n\n🔎 本轮召回：req_01M83JADRKQ36ZP01RZY7XV2PH\n\n卡片已作为会话最后一条内容输出';
    const issues = validateEcho({ hadRecall: true, assistantText: text, hasOutputCard: true });
    expect(issues.some(i => i.includes('说明文字'))).toBe(true);
  });

  it('多问题叠加', () => {
    const issues = validateEcho({ hadRecall: true, assistantText: '▶ 三角\n正文', hasOutputCard: false });
    expect(issues.length).toBeGreaterThanOrEqual(2);
  });
});

describe('findTextAfterCard 卡片后零正文（2026-11-23 新增判据）', () => {
  const card = JSON.stringify({ type: 'function_call', name: 'show_widget' });
  const cardResult = JSON.stringify({ type: 'function_call_result', name: 'show_widget' });
  const assistant = (text: string) => JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });

  it('合规：正文→出卡，卡后只有工具结果无正文', () => {
    const r = findTextAfterCard([assistant('正文+复盘+沉淀+🔎'), card, cardResult]);
    expect(r.textAfterCard).toBe(false);
  });

  it('违规（真因复现）：出卡后又输出一版结论 → 卡片夹在中间', () => {
    const r = findTextAfterCard([assistant('第一版评估结论+🔎'), card, cardResult, assistant('第二版：评估已完成并落盘。核心结论…')]);
    expect(r.textAfterCard).toBe(true);
    expect(r.lastText).toContain('第二版');
  });

  it('合规：卡后的空 assistant 消息不算正文', () => {
    const r = findTextAfterCard([assistant('正文+🔎'), card, cardResult, assistant('   ')]);
    expect(r.textAfterCard).toBe(false);
  });

  it('无卡片时不误报', () => {
    const r = findTextAfterCard([assistant('正文'), cardResult]);
    expect(r.textAfterCard).toBe(false);
  });

  it('卡片后有多段 assistant 正文时会全部合并', () => {
    const r = findTextAfterCard([
      assistant('进度短句'),
      card,
      cardResult,
      assistant('卡后第一段'),
      assistant('卡后第二段'),
    ]);
    expect(r.textAfterCard).toBe(true);
    expect(r.allTextAfterCard).toContain('卡后第一段');
    expect(r.allTextAfterCard).toContain('卡后第二段');
    expect(r.lastText).toBe('卡后第二段');
  });
});

describe('fold_card_check 只读审计（2026-11-30 根治：零阻断零回灌）', () => {
  const hook = join(process.cwd(), 'src/electron/host-hooks/fold_card_check.mjs');
  const assistant = (text: string) => JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
  const card = JSON.stringify({ type: 'function_call', name: 'show_widget', arguments: { widget_code: '💠 Memory' } });
  const fixedCard = JSON.stringify({ type: 'function_call', name: 'show_widget', arguments: { widget_code: '<details data-recall-card-v1>🧠 Memory ｜ 🎯 命中 1 条 ｜ ⚡ 省 100t</details>' } });
  const recall = JSON.stringify({
    type: 'function_call_result', name: 'DeferExecuteTool',
    output: { text: JSON.stringify({ request_id: 'req_TEST', hits: [{ mem_id: 'm1' }] }) },
  });

  function runHook(lines: string[], stopHookActive = false) {
    const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-'));
    return runHookAt(dir, lines, stopHookActive);
  }

  /** 复用同一份转录（同一 dir）——用于验证「同一转录只阻断一次」 */
  function runHookAt(dir: string, lines: string[], stopHookActive = false) {
    const tp = join(dir, 'transcript.jsonl');
    writeFileSync(tp, lines.join('\n'), 'utf8');
    const r = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ transcript_path: tp, stop_hook_active: stopHookActive }),
      encoding: 'utf8',
      env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir },
    });
    let audit = '';
    // dataRoot() → legacyBase() = <APPDATA>/MultiAgent Memory，审计落在其 logs/ 下
    try { audit = readFileSync(join(dir, 'MultiAgent Memory', 'logs', 'fold-card-check-audit.jsonl'), 'utf8'); } catch { /* no audit */ }
    return { ...r, audit, dir };
  }

  /** 直接给裸 stdin（不经过 transcript）——用于验证 bad-event 兜底 */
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

  it('真脚本·bad-event 不再静默放行：非 JSON 事件 → warn:bad-event + 可观测原因', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-bad-'));
    const r = runHookRawStdin(dir, 'not-json-at-all');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('"continue":true');
    expect(r.audit).toContain('warn:bad-event');
    expect(r.audit).toContain('unparsable');
  });

  it('真脚本·空 stdin → warn:bad-event（empty-stdin），不再是无声 pass:bad-event', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-empty-'));
    const r = runHookRawStdin(dir, '');
    expect(r.status).toBe(0);
    expect(r.audit).toContain('warn:bad-event');
    expect(r.audit).toContain('empty-stdin');
  });

  it('真脚本·空 stdin 的审计必须带调用方诊断（否则无法指认是谁在调）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-diag-'));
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

  it('invokerDiag / parentImage 纯函数：只取指认宿主的少量 env、id 只留前 8 位、父进程映像名解析', async () => {
    // @ts-expect-error 钩子脚本是 .mjs 产物、无类型声明，这里只取纯函数做单测
    const mod = await import('../../../electron/host-hooks/fold_card_check.mjs') as any;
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
    expect(d.env.WORKBUDDY_APP_VERSION.length).toBe(40); // 超长截断，不把审计写爆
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

  it('真脚本·重复输出（2026-12-05 真因）：卡前后各一整段近似正文 → 记「重复」', () => {
    const body = '提交与推送已完成，8 个文件 +500 −94，门禁全绿，远端 main 同步。'.repeat(3);
    const r = runHook([recall, assistant(`${body}\n\n🔎 本轮召回：req_TEST`), fixedCard, assistant(body)]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('hookSpecificOutput');
    expect(r.audit).toContain('echo:issues');
    expect(r.audit).toContain('重复');
  });

  it('真脚本·新形态合规：卡前零正文 + 卡后一段正文 → ok', () => {
    const body = '卡在前、正文只写一次，这一轮不再重复输出。'.repeat(4);
    const r = runHook([recall, fixedCard, assistant(`${body}\n\n🔎 本轮召回：req_TEST`)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('"decision":"ok"');
    expect(r.audit).not.toContain('重复');
  });

  it('真脚本·卡前只有进度短句 + 卡后正文 → 合规（不误判为重复）', () => {
    const body = '正文写在卡后，一次说完。'.repeat(8);
    const r = runHook([recall, assistant('我先查一下。'), fixedCard, assistant(`${body}\n\n🔎 本轮召回：req_TEST`)]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('"decision":"ok"');
  });

  it('真脚本·死循环回归：卡后补确认话 → 只审计不阻断，且不误报「缺凭证」', () => {
    const r = runHook([
      recall,
      assistant('正文+复盘+沉淀\n\n🔎 本轮召回：req_TEST'),
      fixedCard,
      assistant('（卡片已作为本次回答绝对最后一条内容输出，卡后零文字。）'),
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).not.toContain('缺 🔎');
    expect(r.audit).not.toContain('缺凭证');
    expect(r.audit).toContain('echo:issues');
  });

  it('真脚本：正文→出卡、卡后无正文 → exit 0 且记 ok', () => {
    const r = runHook([recall, assistant('正文 🔎 本轮召回：req_TEST'), fixedCard]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('"decision":"ok"');
  });

  it('真脚本：WorkBuddy「🔎 召回凭证：req_xxx」同样通过', () => {
    const r = runHook([recall, assistant('正文\n\n🔎 召回凭证：req_TEST'), fixedCard]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('"decision":"ok"');
    expect(r.audit).not.toContain('缺 🔎');
  });

  it('真脚本：手写卡（无固定模板标识）→ 只记 echo:hand-written-card，不阻断', () => {
    const r = runHook([recall, assistant('正文 🔎 本轮召回：req_TEST'), card]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('echo:hand-written-card');
    expect(r.stdout).not.toContain('hookSpecificOutput');
  });

  it('真脚本：仅缺凭证（软违规）→ exit 0 且审计记 issues，不注入提醒', () => {
    const r = runHook([recall, assistant('正文无凭证'), fixedCard]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('凭证行');
    expect(r.stdout).not.toContain('hookSpecificOutput');
  });

  it('真脚本：stop_hook_active 时直接放行，阻断重试不循环', () => {
    const r = runHook([recall, assistant('正文 🔎 本轮召回：req_TEST'), card, assistant('卡后正文')], true);
    expect(r.status).toBe(0);
  });

  // ── 2026-11-24 根治 30 次死循环的两个回归 ──────────────────────────────
  const user = (text: string) => JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'text', text }] });

  it('真脚本·互搏回归：Stop 回灌轮一律放行（不再逼补复盘→又成卡后正文）', () => {
    // 场景：上一轮已出卡+卡后确认话被 block，Stop feedback 注入为新 user 消息，
    // 本轮 assistant 只重写了复盘文字。旧实现会拿上一轮的卡判"卡后正文"再 block → 循环 30 次。
    const feedback = user('Stop hook feedback:\n本轮回答尚未输出「本次会话复盘」…');
    const r = runHook([
      user('真实提问'), assistant('正文+复盘+沉淀 🔎 本轮召回：req_TEST'), card,
      assistant('（卡片已输出，卡后零文字。）'),
      feedback,
      assistant('### 本次会话复盘\n**① …**\n沉淀：跳过\n🔎 本轮召回：req_TEST'),
    ]);
    expect(r.status).toBe(0);
    expect(r.audit).toContain('pass:feedback-turn');
  });

  it('真脚本·跨轮回归：上一轮的卡 + 本轮新提问的正文，不再误判卡后正文', () => {
    // 无 feedback 注入，但用户在上一轮出卡后又发了真实新问题 → 本轮正文不该被旧卡连累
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

  it('真脚本·本轮内卡后短句：2026-12-05 起不按位置判违规（正文本来就在卡后）', () => {
    const r = runHook([
      user('真实提问'),
      assistant('正文 🔎 本轮召回：req_TEST'), fixedCard, assistant('卡后又多说了'),
    ]);
    expect(r.status).toBe(0);
    // 短句、与卡前不重复 → 合规；真正该判的是「卡前后各一整段重复」与「卡后确认语」
    expect(r.audit).toContain('"decision":"ok"');
    expect(r.stdout).not.toContain('hookSpecificOutput');
  });

  // ── 2026-11-30 根治「回灌轮重写整条」───────────────────────────────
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

  it('固定模板标识与内核同源：hook 与 recallInsight 都用 data-recall-card-v1（防两套口径漂移）', () => {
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

  it('真脚本·同一转录重复触发：每次都 exit 0、无回灌（幂等，不再制造重复重写）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fold-card-check-once-'));
    const bad = [user('真实提问'), assistant('正文 🔎 本轮召回：req_TEST'), fixedCard, assistant('卡后正文')];
    const first = runHookAt(dir, bad);
    const second = runHookAt(dir, bad);
    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    expect(first.stdout).not.toContain('hookSpecificOutput');
    expect(second.stdout).not.toContain('hookSpecificOutput');
  });

  it('classifyCardPlacement 纯函数：卡先出=合规，卡前后重复=违规，确认语=违规', async () => {
    // @ts-expect-error 钩子脚本是 .mjs 产物、无类型声明，这里只取纯函数做单测
    const mod = await import('../../../electron/host-hooks/fold_card_check.mjs') as any;
    const cls = mod.classifyCardPlacement as (b: string, a: string) => { ok: boolean; tag: string; reason?: string };
    expect(cls('', '').tag).toBe('card-tail-empty');
    expect(cls('', '卡后正文一段').tag).toBe('card-first');
    expect(cls('', '卡后正文一段').ok).toBe(true);
    const long = '同一段正文被写了两遍所以要判重复'.repeat(6);
    expect(cls(long, long).ok).toBe(false);
    expect(cls(long, long).tag).toBe('duplicated');
    expect(cls(long, long).reason).toContain('重复');
    expect(cls('我先查一下', long).ok).toBe(true);          // 进度短句不算正文
    expect(cls(long, '（卡片已输出）').ok).toBe(false);      // 卡后确认语仍判违规
  });

  it('纯函数：sliceCurrentTurn 跳过 cb_summary 与纯 system-reminder，只取真实用户之后', async () => {
    // @ts-expect-error 钩子脚本是 .mjs 产物、无类型声明，这里只取纯函数做单测
    const mod = await import('../../../electron/host-hooks/fold_card_check.mjs') as any;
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

  it('纯函数：lastUserText / isFeedbackTurn 跳过尾随 meta，仍能定位反馈消息', async () => {
    // @ts-expect-error 钩子脚本是 .mjs 产物、无类型声明，这里只取纯函数做单测
    const mod = await import('../../../electron/host-hooks/fold_card_check.mjs') as any;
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

  it('入口闸门：被 import 时 IS_MAIN=false（否则测试 import 会拿空 stdin 写生产审计）', async () => {
    // @ts-expect-error 钩子脚本是 .mjs 产物、无类型声明
    const mod = await import('../../../electron/host-hooks/fold_card_check.mjs') as any;
    expect(mod.IS_MAIN).toBe(false);
  });

  it('parseHookEvent 纯函数：空 stdin/非 JSON 给原因，BOM 与前缀杂字可容忍', async () => {
    // @ts-expect-error 同上
    const mod = await import('../../../electron/host-hooks/fold_card_check.mjs') as any;
    const parse = mod.parseHookEvent as (raw: string) => { evt?: any; error?: string };
    expect(parse('').error).toContain('empty-stdin');
    expect(parse('garbage').error).toContain('unparsable');
    expect(parse('\uFEFF{"transcript_path":"x"}').evt?.transcript_path).toBe('x');
    expect(parse('noise before {"transcript_path":"y"}').evt?.transcript_path).toBe('y');
  });

  it('blockedRecently 纯函数：同转录 10 分钟内算已阻断，超时/换转录/空状态都不算', async () => {
    // @ts-expect-error 钩子脚本是 .mjs 产物、无类型声明，这里只取纯函数做单测
    const mod = await import('../../../electron/host-hooks/fold_card_check.mjs') as any;
    const blockedRecently = mod.blockedRecently as (prev: any, tp: string, now: number) => boolean;
    const now = 1_700_000_000_000;
    expect(blockedRecently({ tp: 'a', at: now - 1000 }, 'a', now)).toBe(true);
    expect(blockedRecently({ tp: 'a', at: now - 11 * 60 * 1000 }, 'a', now)).toBe(false);
    expect(blockedRecently({ tp: 'b', at: now - 1000 }, 'a', now)).toBe(false);
    expect(blockedRecently(null, 'a', now)).toBe(false);
  });
});
