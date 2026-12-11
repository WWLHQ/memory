#!/usr/bin/env node
// 历史 feedback 回填 recall_id（2026-12-10）。只做可证明的唯一匹配：
//   对每条缺 recall_id 的 memory_op(confirm/reject/disputed)，在它之前 7 天内找 recall 审计，
//   要求同项目、detail.mems 含该 mem_id 的召回**恰好只有一条**；多条/零条留空并计入 ambiguous。
// 默认同时扫描 audit.jsonl 与 audit-archive/*.jsonl；dry-run 只报告，--apply 才逐文件备份后重写。
// 不猜测、不取“最近一条”，不改记忆库。
import { readFileSync, writeFileSync, copyFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
const rootIdx = argv.indexOf('--root');
const root = rootIdx >= 0 ? argv[rootIdx + 1] : 'D:\\MultiAgent Memory';
const dataDir = join(root, 'data');
const archiveDir = join(dataDir, 'audit-archive');
const WINDOW = 7 * 24 * 3600 * 1000;
const OPS = new Set(['confirm', 'reject', 'disputed']);

const files = [];
if (existsSync(join(dataDir, 'audit.jsonl'))) files.push(join(dataDir, 'audit.jsonl'));
if (existsSync(archiveDir)) for (const f of readdirSync(archiveDir).filter((x) => x.endsWith('.jsonl'))) files.push(join(archiveDir, f));
if (files.length === 0) { console.error(`找不到审计文件：${dataDir}`); process.exit(2); }

const parsed = [];
for (const file of files) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    try { parsed.push({ file, i, rec: JSON.parse(line) }); } catch { /* 坏行原样保留 */ }
  });
}
const recalls = parsed.filter((x) => x.rec?.action === 'recall' && Array.isArray(x.rec.detail?.mems));

let filled = 0, ambiguous = 0, noEvidence = 0, skipped = 0;
const changed = new Set();
const samples = [];
for (const x of parsed) {
  const rec = x.rec;
  if (rec.action !== 'memory_op') continue;
  const d = rec.detail ?? {};
  if (!OPS.has(d.op)) continue;
  if (typeof d.recall_id === 'string' && d.recall_id) { skipped += 1; continue; }
  const memId = typeof d.mem_id === 'string' ? d.mem_id : '';
  if (!memId || typeof rec.ts !== 'number') { noEvidence += 1; continue; }
  const candidates = recalls.filter((r) => r.rec.ts <= rec.ts && r.rec.ts >= rec.ts - WINDOW
    && (!r.rec.project_id || !rec.project_id || r.rec.project_id === rec.project_id)
    && r.rec.detail.mems.includes(memId));
  const ids = [...new Set(candidates.map((r) => r.rec.request_id))];
  if (ids.length === 1) {
    d.recall_id = ids[0];
    d.recall_id_source = 'backfill_unique';
    filled += 1;
    changed.add(x.file);
    if (samples.length < 20) samples.push({ mem_id: memId, ts: rec.ts, recall_id: ids[0], file: x.file });
  } else if (ids.length > 1) ambiguous += 1;
  else noEvidence += 1;
}

console.log(JSON.stringify({ files: files.length, apply, filled, ambiguous, noEvidence, already_had: skipped, changed_files: [...changed], samples }, null, 2));
if (!apply || filled === 0) process.exit(0);

for (const file of changed) {
  const byLine = new Map(parsed.filter((x) => x.file === file).map((x) => [x.i, x.rec]));
  const original = readFileSync(file, 'utf8').split(/\r?\n/);
  const out = original.map((line, i) => (byLine.has(i) ? JSON.stringify(byLine.get(i)) : line));
  const bak = `${file}.bak-backfill-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(file, bak);
  writeFileSync(file, out.join('\n'), 'utf8');
  console.log(`已写回 ${file}；备份 ${bak}`);
}
