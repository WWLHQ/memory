#!/usr/bin/env node
// tools/recall-mode-stats.mjs
// 只读统计 mode_dispatch 审计：按 source / mode→applied / weights_source 分组。
// 2026-12-05（批次70）：改走 tools/audit-reader.mjs 双读口——审计已迁 SQLite，
//   只读 jsonl 会漏掉 12-05 10:30 之后的全部 mode_dispatch（本机 291 条里漏 128 条）。
// 参考 tools/recall-stats.mjs；不改库、不写审计。
import { loadAuditRecords, resolveDataDirs } from './audit-reader.mjs';

const dirs = resolveDataDirs();
const root = dirs.root;
const ledgerDir = dirs.ledgerDir;

const sinceIdx = process.argv.indexOf('--since');
const sinceRaw = sinceIdx >= 0 ? process.argv[sinceIdx + 1] : null;
const since = sinceRaw ? Date.parse(sinceRaw) : NaN;

const loaded = loadAuditRecords({ ledgerDir, since: Number.isNaN(since) ? null : since });
const rows = loaded.records.filter((o) => o.action === 'mode_dispatch');

function group(keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r) || '(空)';
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m].sort((a, b) => b[1] - a[1]);
}
function table(title, entries) {
  console.log(`\n## ${title}（共 ${rows.length} 条）`);
  console.log('| 分组 | 条数 |');
  console.log('|---|---:|');
  for (const [k, v] of entries) console.log(`| ${k} | ${v} |`);
}

console.log(`# mode_dispatch 分布（数据根 ${root} / 账本 ${ledgerDir}${Number.isNaN(since) ? '' : ` / since ${sinceRaw}`}）`);
table('按 source', group((r) => String(r.detail?.source)));
table('按 mode→applied', group((r) => `${String(r.detail?.mode)}→${String(r.detail?.applied_mode)}`));
table('按 weights_source', group((r) => String(r.detail?.weights_source)));

if (rows.length) {
  const ts = rows.map((r) => r.ts).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (ts.length) console.log(`\n首条 ${new Date(ts[0]).toISOString()} ｜ 末条 ${new Date(ts[ts.length - 1]).toISOString()}`);
}
