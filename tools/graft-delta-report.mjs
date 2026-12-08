#!/usr/bin/env node
// OPT-1 只读报告：真实账本上的嫁接差异分布（影子观测 + 历史嫁接重放）。
//
// 为什么需要「历史重放」：影子字段只有升级后新写入才会产生，而阈值要现在定。
// 历史 `graft` 审计已记录 new_id/target_id/layer/score，记忆行也都在库里，
// 用**生产同一份** computeGraftDelta（import src/core/memagent/graftDelta.ts）重算即可，
// 口径与将来真写入完全一致；报告里明确标注它是 derived（本地重算），不是写入时真值。
//
// 硬约束：
//   · 只读：SQLite 以 readOnly 打开，审计走 audit-reader 单读口，全程不写任何文件；
//   · 不补 0：缺记忆行 / 缺字段只计数，不推断；
//   · 不打印正文：只输出覆盖率、长度、分位与 id 计数。
//
// 用法：
//   npm run audit:graft-delta
//   npm run audit:graft-delta -- --json
//   npm run audit:graft-delta -- --root "D:\MultiAgent Memory" --since-days 90
//   npm run audit:graft-delta -- --source observed   # 只看升级后的影子记录
//   npm run audit:graft-delta -- --source replay     # 只重放历史嫁接
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadAuditRecords, resolveDataDirs } from './audit-reader.mjs';
import { formatSummary, summarizeDeltas } from './graft-delta-summary.mjs';

const require = createRequire(import.meta.url);
const DB_FILE = 'memories.sqlite.db';
const DAY = 24 * 3600 * 1000;

function parseArgs(argv) {
  const out = { source: 'both', sinceDays: null, limit: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = argv[++i];
    else if (a === '--ledger') out.ledger = argv[++i];
    else if (a === '--db') out.db = argv[++i];
    else if (a === '--source') out.source = argv[++i];
    else if (a === '--since-days') out.sinceDays = Number(argv[++i]);
    else if (a === '--limit') out.limit = Number(argv[++i]);
    else if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('只读：真实账本上的嫁接差异（containment）分布。\n'
    + '选项：--root <数据根> | --ledger <账本目录> | --db <sqlite> | --source both|observed|replay | '
    + '--since-days <N> | --limit <N> | --json\n'
    + '说明：--json 输出机器可读；本工具不写库、不写文件、不打印记忆正文。');
  process.exit(0);
}
if (!['both', 'observed', 'replay'].includes(args.source)) {
  console.error(`--source 非法：${args.source}（允许 both/observed/replay）`);
  process.exit(2);
}

const dirs = args.ledger
  ? { root: args.root ? resolve(args.root) : null, ledgerDir: resolve(args.ledger) }
  : resolveDataDirs({ root: args.root });
const ledgerDir = dirs.ledgerDir;
const since = args.sinceDays !== null && Number.isFinite(args.sinceDays) && args.sinceDays > 0
  ? Date.now() - args.sinceDays * DAY
  : null;

const loaded = loadAuditRecords({ ledgerDir, since });
const records = loaded.records;

function observedItems() {
  const items = [];
  for (const a of records) {
    if (a.action !== 'write') continue;
    const d = a.detail && typeof a.detail === 'object' ? a.detail : {};
    const gd = d.graft_delta;
    if (!gd || typeof gd !== 'object') continue;
    items.push({
      ...gd,
      layer: typeof gd.layer === 'string' ? gd.layer : d.graft_layer,
      score: typeof d.score === 'number' ? d.score : gd.score,
      threshold: typeof d.threshold === 'number' ? d.threshold : gd.threshold,
      ts: a.ts,
    });
  }
  return items.sort((x, y) => (x.ts ?? 0) - (y.ts ?? 0));
}

function loadMemories(dbPath) {
  const out = { map: new Map(), error: null };
  if (!existsSync(dbPath)) { out.error = `记忆库不存在：${dbPath}`; return out; }
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); }
  catch { out.error = '本机 Node 不支持 node:sqlite（需 ≥ 22.5）'; return out; }
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('select doc from memories').all();
    let bad = 0;
    for (const r of rows) {
      try {
        const m = JSON.parse(r.doc);
        if (m && typeof m.mem_id === 'string') out.map.set(m.mem_id, m);
        else bad += 1;
      } catch { bad += 1; }
    }
    if (bad > 0) out.error = `记忆表有 ${bad} 行无法解析（已跳过）`;
  } catch (e) {
    out.error = `记忆库读取失败：${String(e?.message ?? e)}`;
  } finally {
    try { db?.close(); } catch { /* 只读句柄 */ }
  }
  return out;
}

async function replayItems() {
  const dbPath = args.db ? resolve(args.db) : join(ledgerDir, DB_FILE);
  const mem = loadMemories(dbPath);
  if (mem.error) return { items: [], missing: 0, errors: 0, error: mem.error, dbPath };
  const mod = await import(pathToFileURL(resolve('src/core/memagent/graftDelta.ts')).href);
  const { computeGraftDelta } = mod;
  const grafts = records.filter((a) => a.action === 'graft');
  const items = [];
  let missing = 0;
  let missingNew = 0;
  let missingTarget = 0;
  let errors = 0;
  const cap = args.limit && Number.isFinite(args.limit) && args.limit > 0 ? args.limit : grafts.length;
  // --limit 取**最近** N 条（最新嫁接最可能有完整记忆行），不是最老的 N 条；
  // 全量扫描时顺序无影响。
  const picked = cap < grafts.length ? grafts.slice(grafts.length - cap) : grafts;
  for (const a of picked) {
    const d = a.detail && typeof a.detail === 'object' ? a.detail : {};
    const newId = d.new_id;
    const targetId = d.target_id;
    const n = mem.map.get(newId);
    const t = mem.map.get(targetId);
    if (!n || !t) {
      missing += 1;
      if (!n) missingNew += 1;
      if (!t) missingTarget += 1;
      continue;
    }
    try {
      const delta = computeGraftDelta(n.content_l1 ?? n.content ?? '', t, {
        layer: typeof d.layer === 'string' ? d.layer : undefined,
      });
      items.push({
        ...delta,
        layer: typeof d.layer === 'string' ? d.layer : n.layer,
        score: typeof d.score === 'number' ? d.score : undefined,
        threshold: typeof d.threshold === 'number' ? d.threshold : undefined,
        target_id: targetId,
        ts: a.ts,
      });
    } catch {
      errors += 1;
    }
  }
  return { items: items.sort((x, y) => x.ts - y.ts), missing, missingNew, missingTarget, errors, error: null, dbPath, scanned: Math.min(cap, grafts.length) };
}

const wantObserved = args.source === 'both' || args.source === 'observed';
const wantReplay = args.source === 'both' || args.source === 'replay';

const observed = wantObserved ? observedItems() : [];
const replay = wantReplay ? await replayItems() : { items: [], missing: 0, errors: 0, error: null };

const report = {
  schema_v: 1,
  generated_at: new Date().toISOString(),
  root: dirs.root,
  ledger_dir: ledgerDir,
  since: since === null ? null : new Date(since).toISOString(),
  audit: {
    records: records.length,
    writes: records.filter((a) => a.action === 'write').length,
    grafts: records.filter((a) => a.action === 'graft').length,
    source_ok: loaded.source.sqlite.ok,
    warnings: loaded.warnings,
  },
  observed: {
    count: observed.length,
    summary: summarizeDeltas(observed),
  },
  replay: {
    count: replay.items.length,
    scanned: replay.scanned ?? 0,
    missing_memories: replay.missing,
    missing_new: replay.missingNew ?? 0,
    missing_target: replay.missingTarget ?? 0,
    errors: replay.errors,
    error: replay.error,
    summary: summarizeDeltas(replay.items),
  },
};

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(loaded.source.sqlite.ok ? 0 : 1);
}

console.log('嫁接差异只读报告（OPT-1 影子期）');
console.log(`数据根：${dirs.root ?? '(未指定，按指针/默认)'}`);
console.log(`账本：${ledgerDir}`);
console.log(`审计：${report.audit.records} 条（write ${report.audit.writes} / graft ${report.audit.grafts}）`
  + (since === null ? '' : `，since ${report.since}`));
if (!loaded.source.sqlite.ok) {
  console.log('警告：审计 SQLite 不可用或为空，下面的 0 条不代表「没有差异」，只代表「没读到」。');
}
for (const w of loaded.warnings) console.log(`警告：${w}`);
console.log('');

if (wantObserved) {
  console.log(formatSummary('影子观测（升级后新写入才有的 graft_delta）', report.observed.summary, {
    note: '这是写入时真值（actual）；历史行没有该字段 = 当时未计算，不回填。',
  }));
  console.log('');
}
if (wantReplay) {
  if (replay.error) {
    console.log('== 历史嫁接重放（derived）==');
    console.log(`  无法重放：${replay.error}`);
  } else {
    console.log(formatSummary(`历史嫁接重放（derived，扫描 ${report.replay.scanned} 条 graft）`, report.replay.summary, {
      note: `本地重算、非写入时真值；缺记忆行 ${replay.missing} 条（新行缺失 ${replay.missingNew ?? 0} / 目标缺失 ${replay.missingTarget ?? 0}），计算失败 ${replay.errors} 条（不补 0）。`,
    }));
  }
  console.log('');
}
console.log('阈值参考（仅建议，不在本工具内改任何配置）：');
console.log('  · detach 边界看 containment p10/p25 与左侧桶；weak 上界看 p50 附近；');
console.log('  · 若左侧桶（<0.35）占比很高，说明当前嫁接里有相当一部分是「同主题不同信息」；');
console.log('  · 定阈值前先确认 shadow 样本量与历史重放口径一致（对比 observed 与 replay 的同层 p50）。');
