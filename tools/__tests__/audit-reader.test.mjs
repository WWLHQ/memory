import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { loadAuditRecords, loadJsonlRecords, resolveDataDirs } from '../audit-reader.mjs';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

const T0 = Date.parse('2026-12-05T10:00:00+08:00');

function makeLedger({ sqliteRows = [], jsonlLines = [], dbName = 'memories.sqlite.db', auditTable = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-reader-'));
  const ledgerDir = join(dir, 'data');
  mkdirSync(ledgerDir, { recursive: true });
  if (sqliteRows.length || dbName) {
    if (sqliteRows.length || !auditTable) {
      const db = new DatabaseSync(join(ledgerDir, dbName));
      if (auditTable) {
        db.exec(`CREATE TABLE audit (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL,
          action TEXT NOT NULL, ts INTEGER NOT NULL, doc TEXT NOT NULL)`);
        const ins = db.prepare('INSERT INTO audit (request_id, action, ts, doc) VALUES (?, ?, ?, ?)');
        for (const o of sqliteRows) ins.run(o.request_id, o.action, o.ts, JSON.stringify(o));
      } else {
        db.exec('CREATE TABLE memories (mem_id TEXT PRIMARY KEY, doc TEXT)');
      }
      db.close();
    }
  }
  if (jsonlLines.length) {
    writeFileSync(join(ledgerDir, 'audit.jsonl'), jsonlLines.join('\n') + '\n', 'utf8');
  }
  return { dir, ledgerDir };
}

const rec = (id, action, ts, extra = {}) => ({ request_id: id, action, ts, detail: { ...extra } });

test('单读口：只读 SQLite，jsonl 里独有的记录不参与（这是本轮核心行为锁）', () => {
  const a = rec('req_a', 'recall', T0);
  const onlyJsonl = rec('req_only_jsonl', 'recall', T0 + 5000);
  const { dir, ledgerDir } = makeLedger({
    sqliteRows: [a],
    jsonlLines: [JSON.stringify(a), JSON.stringify(onlyJsonl)],
  });
  const r = loadAuditRecords({ ledgerDir });
  assert.deepEqual(r.records.map((x) => x.request_id), ['req_a']);
  assert.equal(r.source.kind, 'sqlite');
  assert.equal(r.source.sqlite.ok, true);
  assert.equal(r.source.sqlite.raw_rows, 1);
  // 返回值里不再有 jsonl 源字段：结构上就不给人「还有第二源」的错觉
  assert.equal('jsonl' in r.source, false);
  rmSync(dir, { recursive: true, force: true });
});

test('表内去重：同一 request_id+action+ts 的 write 重试行只算一条', () => {
  const w = rec('req_w', 'write', T0, { status: 'err' });
  const { dir, ledgerDir } = makeLedger({ sqliteRows: [w, w, w] });
  const r = loadAuditRecords({ ledgerDir });
  assert.equal(r.records.length, 1);
  assert.equal(r.source.sqlite.raw_rows, 3);
  assert.equal(r.duplicates_removed, 2);
  rmSync(dir, { recursive: true, force: true });
});

test('SQLite 缺失：不静默退回 jsonl（单读口宁可报不可核算，也不偷偷换源）', () => {
  const { dir, ledgerDir } = makeLedger({ jsonlLines: [JSON.stringify(rec('req_j', 'recall', T0))] });
  const r = loadAuditRecords({ ledgerDir });
  assert.equal(r.records.length, 0);
  assert.equal(r.source.sqlite.ok, false);
  assert.match(r.source.sqlite.error, /审计库不存在/);
  assert.ok(r.warnings.some((w) => w.includes('审计库不存在')));
  assert.ok(r.warnings.some((w) => w.includes('不会退回读 jsonl')));
  rmSync(dir, { recursive: true, force: true });
});

test('旧版账本无 audit 表：明确告警且不拿 jsonl 顶替', () => {
  const { dir, ledgerDir } = makeLedger({ auditTable: false, jsonlLines: [JSON.stringify(rec('req_j', 'recall', T0))] });
  const r = loadAuditRecords({ ledgerDir });
  assert.equal(r.records.length, 0);
  assert.equal(r.source.sqlite.ok, false);
  assert.match(r.source.sqlite.error, /无 audit 表/);
  rmSync(dir, { recursive: true, force: true });
});

test('--since 是闭区间且下推到 SQL（ts 恰好等于边界仍计入）', () => {
  const old = rec('req_old', 'recall', T0);
  const edge = rec('req_edge', 'recall', T0 + 1000); // 恰好命中边界：>= 与 > 的判定分水岭
  const fresh = rec('req_new', 'recall', T0 + 5000);
  const { dir, ledgerDir } = makeLedger({ sqliteRows: [old, edge, fresh] });
  const r = loadAuditRecords({ ledgerDir, since: T0 + 1000 });
  assert.deepEqual(r.records.map((x) => x.request_id), ['req_edge', 'req_new']);
  assert.equal(r.source.sqlite.raw_rows, 2); // 过滤在 SQL 里做，不是全量读进来再筛
  rmSync(dir, { recursive: true, force: true });
});

test('守卫：jsonl 修改时间晚于库内最新记录 → 告警「可能仍有旧进程在写」', () => {
  const stale = rec('req_old', 'recall', T0 - 7 * 24 * 3600 * 1000);
  const { dir, ledgerDir } = makeLedger({ sqliteRows: [stale], jsonlLines: [JSON.stringify(stale)] });
  const f = join(ledgerDir, 'audit.jsonl');
  const now = new Date();
  utimesSync(f, now, now); // 模拟「jsonl 刚刚又被写过」
  const r = loadAuditRecords({ ledgerDir });
  assert.ok(r.warnings.some((w) => w.includes('晚于库内最新记录')), r.warnings.join(' | '));
  assert.ok(r.warnings.some((w) => w.includes('只有一个写入方')));
  rmSync(dir, { recursive: true, force: true });
});

test('loadJsonlRecords：显式离线解析单个归档文件（自身去重 + 不存在时告警）', () => {
  const { dir, ledgerDir } = makeLedger({
    jsonlLines: [JSON.stringify(rec('req_a', 'recall', T0)), JSON.stringify(rec('req_a', 'recall', T0)), JSON.stringify(rec('req_b', 'recall', T0 + 1000))],
  });
  const f = join(ledgerDir, 'audit.jsonl');
  const r = loadJsonlRecords({ file: f });
  assert.deepEqual(r.records.map((x) => x.request_id), ['req_a', 'req_b']);
  assert.equal(r.source.kind, 'jsonl');
  assert.equal(r.source.rows, 3);
  assert.equal(r.duplicates_removed, 1);
  const missing = loadJsonlRecords({ file: join(dir, 'nope.jsonl') });
  assert.equal(missing.records.length, 0);
  assert.ok(missing.warnings.some((w) => w.includes('不存在')));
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
