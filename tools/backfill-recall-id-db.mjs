#!/usr/bin/env node
// 历史 feedback 回填 recall_id（SQLite 权威账本，2026-12-10）。
// 与 backfill-recall-id.mjs 同一判定：同项目、前 7 天内、detail.mems 含该 mem_id 的召回恰好 1 条才回填；
// 多条/零条留空。只改 audit.doc 里的 detail.recall_id，不碰 memories 表；默认 dry-run。
// 用法：node tools/backfill-recall-id-db.mjs [--root <数据根>] [--apply]
import { existsSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
const rootIdx = argv.indexOf('--root');
const root = rootIdx >= 0 ? argv[rootIdx + 1] : 'D:\\MultiAgent Memory';
const dbPath = join(root, 'data', 'memories.sqlite.db');
const WINDOW = 7 * 24 * 3600 * 1000;
const OPS = new Set(['confirm', 'reject', 'disputed']);
if (!existsSync(dbPath)) { console.error(`找不到 ${dbPath}`); process.exit(2); }

const db = new DatabaseSync(dbPath, { readOnly: !apply });
const rows = db.prepare('SELECT seq, request_id, action, ts, doc FROM audit').all()
  .map((r) => ({ ...r, rec: JSON.parse(r.doc) }));
const recalls = rows.filter((r) => r.rec.action === 'recall' && Array.isArray(r.rec.detail?.mems));

let filled = 0, ambiguous = 0, noEvidence = 0, skipped = 0;
const updates = [];
const samples = [];
for (const r of rows) {
  if (r.rec.action !== 'memory_op') continue;
  const d = r.rec.detail ?? {};
  if (!OPS.has(d.op)) continue;
  if (typeof d.recall_id === 'string' && d.recall_id) { skipped += 1; continue; }
  const memId = typeof d.mem_id === 'string' ? d.mem_id : '';
  if (!memId || typeof r.ts !== 'number') { noEvidence += 1; continue; }
  const ids = [...new Set(recalls.filter((x) => x.ts <= r.ts && x.ts >= r.ts - WINDOW
    && (!x.rec.project_id || !r.rec.project_id || x.rec.project_id === r.rec.project_id)
    && x.rec.detail.mems.includes(memId)).map((x) => x.rec.request_id))];
  if (ids.length === 1) {
    d.recall_id = ids[0];
    d.recall_id_source = 'backfill_unique';
    updates.push({ seq: r.seq, doc: JSON.stringify(r.rec) });
    filled += 1;
    if (samples.length < 20) samples.push({ mem_id: memId, ts: r.ts, recall_id: ids[0] });
  } else if (ids.length > 1) ambiguous += 1;
  else noEvidence += 1;
}
console.log(JSON.stringify({ dbPath, apply, filled, ambiguous, noEvidence, already_had: skipped, samples }, null, 2));
if (apply && updates.length) {
  const bak = `${dbPath}.bak-backfill-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(dbPath, bak);
  const stmt = db.prepare('UPDATE audit SET doc = ? WHERE seq = ?');
  db.exec('BEGIN');
  try { for (const u of updates) stmt.run(u.doc, u.seq); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  console.log(`已写回 ${updates.length} 条；备份 ${bak}`);
}
db.close();
