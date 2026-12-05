import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { loadAuditRecords, resolveDataDirs } from '../audit-reader.mjs';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

const T0 = Date.parse('2026-12-05T10:00:00+08:00');

function makeLedger({ sqliteRows = [], jsonlLines = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-reader-'));
  const ledgerDir = join(dir, 'data');
  mkdirSync(ledgerDir, { recursive: true });
  if (sqliteRows.length) {
    const db = new DatabaseSync(join(ledgerDir, 'memories.sqlite.db'));
    db.exec(`CREATE TABLE audit (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL,
      action TEXT NOT NULL, ts INTEGER NOT NULL, doc TEXT NOT NULL)`);
    const ins = db.prepare('INSERT INTO audit (request_id, action, ts, doc) VALUES (?, ?, ?, ?)');
    for (const o of sqliteRows) ins.run(o.request_id, o.action, o.ts, JSON.stringify(o));
    db.close();
  }
  if (jsonlLines.length) {
    writeFileSync(join(ledgerDir, 'audit.jsonl'), jsonlLines.join('\n') + '\n', 'utf8');
  }
  return { dir, ledgerDir };
}

const rec = (id, action, ts, extra = {}) => ({ request_id: id, action, ts, detail: { ...extra } });

test('双读：SQLite 与 jsonl 并集去重，两边独有的都保留', () => {
  const a = rec('req_a', 'recall', T0);
  const b = rec('req_b', 'recall', T0 + 1000);
  const c = rec('req_c', 'recall', T0 + 2000);
  const { dir, ledgerDir } = makeLedger({
    sqliteRows: [a, b],
    jsonlLines: [JSON.stringify(a), JSON.stringify(b), JSON.stringify(c)],
  });
  const r = loadAuditRecords({ ledgerDir });
  assert.deepEqual(r.records.map((x) => x.request_id), ['req_a', 'req_b', 'req_c']);
  assert.equal(r.duplicates_removed, 2); // a/b 在 SQLite 已有
  assert.equal(r.source.jsonl.only_here, 1);
  assert.equal(r.source.sqlite.rows, 2);
  assert.equal(r.source.sqlite.ok, true);
  rmSync(dir, { recursive: true, force: true });
});

test('去重口径：同一 request_id+action+ts 的 write 重试行只算一条', () => {
  const w = rec('req_w', 'write', T0, { status: 'err' });
  const { dir, ledgerDir } = makeLedger({ jsonlLines: [JSON.stringify(w), JSON.stringify(w), JSON.stringify(w)] });
  const r = loadAuditRecords({ ledgerDir });
  assert.equal(r.records.length, 1);
  assert.equal(r.duplicates_removed, 2);
  rmSync(dir, { recursive: true, force: true });
});

test('SQLite 缺失 → 只读 jsonl 并给 warning，不静默当空账本', () => {
  const { dir, ledgerDir } = makeLedger({ jsonlLines: [JSON.stringify(rec('req_j', 'recall', T0))] });
  const r = loadAuditRecords({ ledgerDir });
  assert.equal(r.records.length, 1);
  assert.equal(r.source.sqlite.ok, false);
  assert.match(r.source.sqlite.error, /审计库不存在/);
  assert.ok(r.warnings.some((w) => w.includes('审计库不存在')));
  rmSync(dir, { recursive: true, force: true });
});

test('--since 同时作用于两源，且是闭区间（ts 恰好等于边界仍计入）', () => {
  const old = rec('req_old', 'recall', T0);
  const edge = rec('req_edge', 'recall', T0 + 1000); // 恰好命中边界：>= 与 > 的判定分水岭
  const fresh = rec('req_new', 'recall', T0 + 5000);
  const { dir, ledgerDir } = makeLedger({
    sqliteRows: [old, edge, fresh],
    jsonlLines: [JSON.stringify(old), JSON.stringify(edge), JSON.stringify(fresh)],
  });
  const r = loadAuditRecords({ ledgerDir, since: T0 + 1000 });
  assert.deepEqual(r.records.map((x) => x.request_id), ['req_edge', 'req_new']);
  assert.equal(r.source.sqlite.rows, 2);
  assert.equal(r.source.jsonl.rows, 2); // jsonl 侧也过滤了，不是全量读进来再筛
  rmSync(dir, { recursive: true, force: true });
});

test('withSqlite=false：只读 jsonl（--file 显式指定单文件场景）', () => {
  const { dir, ledgerDir } = makeLedger({
    sqliteRows: [rec('req_s', 'recall', T0)],
    jsonlLines: [JSON.stringify(rec('req_j', 'recall', T0 + 1000))],
  });
  const r = loadAuditRecords({ ledgerDir, withSqlite: false });
  assert.deepEqual(r.records.map((x) => x.request_id), ['req_j']);
  rmSync(dir, { recursive: true, force: true });
});

test('archive 目录的 jsonl 也参与补齐', () => {
  const { dir, ledgerDir } = makeLedger({ sqliteRows: [rec('req_new', 'recall', T0 + 9000)] });
  const arc = join(ledgerDir, 'audit-archive');
  mkdirSync(arc, { recursive: true });
  writeFileSync(join(arc, 'audit-2026-12-01T00-00-00-000Z-001.jsonl'),
    JSON.stringify(rec('req_arc', 'recall', T0 - 9000)) + '\n', 'utf8');
  const r = loadAuditRecords({ ledgerDir });
  assert.deepEqual(r.records.map((x) => x.request_id), ['req_arc', 'req_new']);
  assert.equal(r.source.jsonl.files.length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('resolveDataDirs：账本在 <root>/data，不是 <root> 本身', () => {
  const d = resolveDataDirs({ root: 'D:/MultiAgent Memory', pointerDir: 'D:/__nonexistent__' });
  assert.equal(d.root, 'D:/MultiAgent Memory');
  assert.equal(d.ledgerDir, join('D:/MultiAgent Memory', 'data'));
});

test('resolveDataDirs：无指针时用平台默认根 + data', () => {
  const d = resolveDataDirs({ pointerDir: 'D:/__nonexistent__' });
  assert.equal(d.ledgerDir, join(d.root, 'data'));
  assert.equal(d.pointer_found, false);
});
