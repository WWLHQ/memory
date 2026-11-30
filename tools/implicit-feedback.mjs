#!/usr/bin/env node
// T3（2026-11-29）：隐式采信提交器 —— 任何宿主 Stop/会话复核钩子把「本轮回答 + 召回编号映射」喂进来，
// 这里按命中编号逐条向本机 MCP 提交 feedback(implicit=true, verdict=confirm)。
//
// 用法（默认 dry-run，不落事件）：
//   node tools/implicit-feedback.mjs --recall rec_xxx --hits mem_a,mem_b --answer-file answer.txt
//   node tools/implicit-feedback.mjs ... --apply        # 真写事件（内核侧幂等去重）
//
// 环境变量（不读硬编码绝对路径）：
//   MEMA_MCP_URL     默认 http://127.0.0.1:8204/mcp
//   MEMA_TOKEN_FILE  令牌文件路径（只读，不回显）
//   MEMA_TOKEN       直接给令牌（优先于文件）
//   MEMA_ACTOR       事件 actor，默认 stop_hook
//
// 退出码：0 成功或无需提交；1 参数/传输失败（钩子侧应 fail-open，不要阻断用户回合）。
import { readFile } from 'node:fs/promises';

const args = process.argv.slice(2);
const opt = (name, def = '') => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);

const recallId = opt('recall');
const hits = opt('hits').split(',').map((s) => s.trim()).filter(Boolean);
const answerFile = opt('answer-file');
const apply = flag('apply');

if (!recallId || hits.length === 0) {
  console.error('缺少 --recall 或 --hits（逗号分隔的 mem_id，按回显编号顺序）');
  process.exit(1);
}

const answer = answerFile ? await readFile(answerFile, 'utf8') : '';
// 编号从回答里抽；没有回答文本时只提交全部命中（钩子拿不到正文的退化路径，显式告知）
const cited = answer
  ? [...answer.matchAll(/\[(\d{1,3}(?:\s*[,，]\s*\d{1,3})*)\]/g)]
    .flatMap((m) => m[1].split(/[,，]/).map((n) => Number(n.trim())))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= hits.length)
  : hits.map((_, i) => i + 1);
const targets = [...new Set(cited)].sort((a, b) => a - b).map((n) => hits[n - 1]);

if (targets.length === 0) {
  console.log(JSON.stringify({ recall_id: recallId, submitted: [], reason: 'answer_has_no_citation' }));
  process.exit(0);
}

async function token() {
  if (process.env.MEMA_TOKEN) return process.env.MEMA_TOKEN.trim();
  const file = process.env.MEMA_TOKEN_FILE;
  if (!file) return '';
  return (await readFile(file, 'utf8')).trim();
}

const url = process.env.MEMA_MCP_URL || 'http://127.0.0.1:8204/mcp';
const actor = process.env.MEMA_ACTOR || 'stop_hook';

if (!apply) {
  console.log(JSON.stringify({ dry_run: true, recall_id: recallId, targets, endpoint: url }, null, 2));
  process.exit(0);
}

const auth = await token();
async function call(name, toolArgs) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(auth ? { authorization: `Bearer ${auth}` } : {}),
      'x-memagent-client': 'stop_hook',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: toolArgs } }),
  });
  const text = await res.text();
  let payload;
  try { payload = JSON.parse(text); } catch { payload = { raw: text.slice(0, 400) }; }
  return { status: res.status, payload };
}

const submitted = [];
const skipped = [];
for (const mem_id of targets) {
  const r = await call('feedback', {
    mem_id, verdict: 'confirm', implicit: true, recall_id: recallId,
    source: 'stop_hook', actor, note: 'cited',
  });
  const body = r.payload?.result?.structuredContent ?? r.payload?.result ?? r.payload;
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  if (r.status >= 400 || /isError":true/.test(text)) skipped.push({ mem_id, status: r.status, detail: text.slice(0, 200) });
  else submitted.push(mem_id);
}
console.log(JSON.stringify({ recall_id: recallId, submitted, skipped }));

// 契约：只有当 feedback 工具明确报错（结构化 isError）或 HTTP 4xx/5xx 时退出 1；重复事件不算失败
process.exit(skipped.length > 0 && submitted.length === 0 ? 1 : 0);
