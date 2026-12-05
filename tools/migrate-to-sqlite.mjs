// FileStorage JSON → SqliteStorage 一次性迁移（2026-12-05，原子任务）。
// 只读源库、目标库不存在才写；写完逐表计数校验，不一致即退出非 0 并删半成品。
// 用法: node tools/migrate-to-sqlite.mjs <src-memories.db.json> <dst-memories.db> [--audit <audit.jsonl>] [--force]
//   --force      目标已存在时允许追加（按 mem_id 幂等覆盖；不删目标已有行）
//   --audit      同时把 audit.jsonl 迁进 SQLite audit 表（默认不迁，避免重复）
import { readFileSync, existsSync, unlinkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const [src, dst, ...rest] = process.argv.slice(2);
if (!src || !dst) {
  console.error('用法: node tools/migrate-to-sqlite.mjs <src.json> <dst.db> [--audit <audit.jsonl>] [--force]');
  process.exit(2);
}
const auditIdx = rest.indexOf('--audit');
const auditPath = auditIdx >= 0 ? rest[auditIdx + 1] : null;
const force = rest.includes('--force');

if (!existsSync(src)) { console.error(`源库不存在: ${src}`); process.exit(2); }
if (existsSync(dst) && !force) { console.error(`目标已存在（加 --force 才追加）: ${dst}`); process.exit(2); }

const raw = readFileSync(src, 'utf8');
const doc = JSON.parse(raw);
if (!doc || typeof doc !== 'object' || typeof doc.memories !== 'object' || doc.memories === null) {
  console.error('源库结构非法: memories 非对象'); process.exit(2);
}
const memories = Object.values(doc.memories);
const projects = Object.values(doc.projects ?? {});
const legacyAudit = Array.isArray(doc.audit) ? doc.audit : [];

let externalAudit = [];
if (auditPath) {
  if (!existsSync(auditPath)) { console.error(`审计文件不存在: ${auditPath}`); process.exit(2); }
  externalAudit = readFileSync(auditPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { throw new Error(`审计行解析失败: ${line.slice(0, 120)}`); }
  });
}

const db = new DatabaseSync(dst);
try {
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      mem_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, layer TEXT NOT NULL,
      decay_class TEXT NOT NULL, doc TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_memories_filter ON memories (project_id, layer, decay_class);
    CREATE TABLE IF NOT EXISTS audit (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL,
      action TEXT NOT NULL, ts INTEGER NOT NULL, doc TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_audit_query ON audit (request_id, action, ts);
    CREATE TABLE IF NOT EXISTS projects (
      project_id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner_user_id TEXT,
      display_name TEXT, created_at INTEGER NOT NULL, created_by TEXT NOT NULL, doc TEXT NOT NULL);
  `);
  const put = db.prepare(`INSERT INTO memories (mem_id, project_id, layer, decay_class, doc)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(mem_id) DO UPDATE SET
    project_id=excluded.project_id, layer=excluded.layer, decay_class=excluded.decay_class, doc=excluded.doc`);
  const putProject = db.prepare(`INSERT INTO projects (project_id, kind, owner_user_id, display_name, created_at, created_by, doc)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET
    kind=excluded.kind, owner_user_id=excluded.owner_user_id, display_name=excluded.display_name,
    created_at=excluded.created_at, created_by=excluded.created_by, doc=excluded.doc`);
  const putAudit = db.prepare('INSERT INTO audit (request_id, action, ts, doc) VALUES (?, ?, ?, ?)');

  db.exec('BEGIN IMMEDIATE;');
  let mCount = 0, pCount = 0, aCount = 0;
  for (const m of memories) {
    if (!m || typeof m.mem_id !== 'string') continue;
    put.run(m.mem_id, m.project_id, m.layer, m.decay_class, JSON.stringify(m));
    mCount++;
  }
  for (const p of projects) {
    if (!p || typeof p.project_id !== 'string') continue;
    putProject.run(p.project_id, p.kind, p.owner_user_id ?? null, p.display_name ?? null, p.created_at, p.created_by, JSON.stringify(p));
    pCount++;
  }
  for (const a of [...legacyAudit, ...externalAudit]) {
    if (!a || typeof a.request_id !== 'string') continue;
    putAudit.run(a.request_id, a.action, a.ts ?? 0, JSON.stringify(a));
    aCount++;
  }
  db.exec('COMMIT;');

  const got = (sql) => db.prepare(sql).get().n;
  const actualMem = got('SELECT COUNT(*) AS n FROM memories');
  const actualProj = got('SELECT COUNT(*) AS n FROM projects');
  const actualAudit = got('SELECT COUNT(*) AS n FROM audit');
  if (actualMem !== mCount || actualProj !== pCount || actualAudit < aCount) {
    throw new Error(`计数校验失败: memories ${actualMem}/${mCount}, projects ${actualProj}/${pCount}, audit ${actualAudit}/${aCount}`);
  }
  console.log(JSON.stringify({ ok: true, src, dst, memories: mCount, projects: pCount, audit: aCount, note: '源库未改动；确认新库后再切换装配' }));
} catch (e) {
  console.error(`迁移失败: ${String(e?.message ?? e)}`);
  db.close();
  if (!force) { try { unlinkSync(dst); } catch {} }
  process.exit(1);
} finally {
  db.close();
}
