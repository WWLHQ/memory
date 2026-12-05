// tools/audit-reader.mjs
// 审计双读口（批次70，2026-12-05）：内核审计已从 audit.jsonl 迁到 memories.sqlite.db 的 audit 表。
//
// 为什么必须双读（本轮实测，不是推测）：
//   · 本机 `data/audit.jsonl` 最后一次写入是 12-05 10:30，之后全部召回只进 SQLite；
//   · SQLite `audit` 表 18,654 行覆盖 12-01 20:21 → 现在，是 jsonl 的**超集**（recall 291 vs jsonl 163）；
//   · 但 jsonl 里仍有一条 SQLite 没有的记录（`req_col_1796437814082_0_err|write`，切换瞬间丢的），
//     所以不能简单「只读 SQLite」丢掉历史，也不能「两个都读」直接相加。
//
// 合并规则（唯一）：
//   1. SQLite 先入表，key = `request_id|action|ts`（毫秒级同一事件）；
//   2. jsonl（在档 + audit-archive/）逐行补入，key 已存在则丢弃并计入 `duplicates_removed`；
//   3. 结果按 ts 升序返回。
//   实测的重复全部出现在 write 重试行（同一 request_id+ts 反复记）；本文件服务的 recall /
//   mcp_call / mode_dispatch 三类动作实测零重复 —— 所以这个 key 不会把不同事件合并掉。
//
// 目录解析也一并收口：`data-root.json` 的 `ledgerDir` 才是账本真位置（`<root>/data`）。
// recall-stats.mjs 原来按 `<root>/audit.jsonl` 找，文件早就不在那儿了 → 直接报「审计日志不存在」。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

// 本模块是 ESM，但 node:sqlite 只能同步 require（动态 import 会变 async，调用方全是同步统计脚本）
const require = createRequire(import.meta.url);

export const AUDIT_FILE_NAME = 'audit.jsonl';
export const LEDGER_DB_NAME = 'memories.sqlite.db';
export const LEDGER_JSON_NAME = 'memories.db.json';
export const ROOT_DIR_NAME = 'MultiAgent Memory';
export const POINTER_NAME = 'data-root.json';

/** 平台默认配置目录（引导指针所在地） */
export function appDataDir(env = process.env, platform = process.platform) {
  if (platform === 'win32') return env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support');
  return env.XDG_CONFIG_HOME || join(homedir(), '.config');
}

/**
 * 解析数据根与账本目录。
 * 优先级：显式 root > 指针文件（被显式 root 覆盖时仍读 ledgerDir）> 平台默认根。
 * ledgerDir 缺省 = `<root>/data`（迁移后账本一律在此）。
 */
export function resolveDataDirs({ root, pointerDir = appDataDir() } = {}) {
  const fallbackRoot = join(pointerDir, ROOT_DIR_NAME);
  // 指针实际位于「默认根目录内」：%APPDATA%\MultiAgent Memory\data-root.json（不是 %APPDATA% 下）
  let ptr = {};
  try {
    ptr = JSON.parse(readFileSync(join(fallbackRoot, POINTER_NAME), 'utf8')) ?? {};
  } catch {
    // 指针缺失 → 用默认根，不猜别处
  }
  const explicit = typeof root === 'string' && root.trim() ? root.trim() : null;
  const ptrRoot = typeof ptr?.root === 'string' && ptr.root.trim() ? ptr.root.trim() : null;
  const resolvedRoot = explicit ?? ptrRoot ?? fallbackRoot;
  // 显式 root 时不再采信指针里的 ledgerDir（那是别的根的路径），按约定回落到 <root>/data
  const ptrLedger = !explicit && typeof ptr?.ledgerDir === 'string' && ptr.ledgerDir.trim()
    ? ptr.ledgerDir.trim() : null;
  return {
    root: resolvedRoot,
    ledgerDir: ptrLedger ?? join(resolvedRoot, 'data'),
    pointer_dir: pointerDir,
    pointer_found: Boolean(ptrRoot),
  };
}

function auditKey(o) {
  return `${o.request_id}|${o.action}|${o.ts}`;
}

function parseLine(line) {
  if (!line || !line.trim()) return null;
  try {
    const o = JSON.parse(line);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    if (typeof o.request_id !== 'string' || typeof o.action !== 'string' || typeof o.ts !== 'number') return null;
    return o;
  } catch {
    return null;
  }
}

/** 在档 + audit-archive/（文件名含 UTC 时间戳，字典序 = 时间序） */
export function listAuditJsonlFiles(ledgerDir) {
  const files = [];
  const active = join(ledgerDir, AUDIT_FILE_NAME);
  if (existsSync(active)) files.push(active);
  const archiveDir = join(ledgerDir, 'audit-archive');
  try {
    for (const name of readdirSync(archiveDir).filter((f) => f.endsWith('.jsonl')).sort()) {
      files.push(join(archiveDir, name));
    }
  } catch {
    // 没有归档目录属正常
  }
  return files;
}

function loadSqliteRecords(dbPath, since) {
  const out = { rows: 0, records: [], error: null, table_missing: false };
  if (!existsSync(dbPath)) {
    out.error = `审计库不存在：${dbPath}`;
    return out;
  }
  let DatabaseSync;
  try {
    // 动态加载：node < 22.5 没有 node:sqlite，此时退回只读 jsonl（并在 warnings 里说明）
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    out.error = '本机 Node 不支持 node:sqlite（需 ≥ 22.5），已退回只读 audit.jsonl';
    return out;
  }
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const exists = db.prepare("select name from sqlite_master where type='table' and name='audit'").get();
    if (!exists) {
      out.table_missing = true;
      out.error = `审计库无 audit 表（旧版账本）：${dbPath}`;
      return out;
    }
    const sql = since === null
      ? 'select doc from audit order by seq'
      : 'select doc from audit where ts >= ? order by seq';
    const rows = since === null ? db.prepare(sql).all() : db.prepare(sql).all(since);
    let bad = 0;
    for (const r of rows) {
      const o = parseLine(r.doc);
      if (o) out.records.push(o);
      else bad += 1;
    }
    out.rows = out.records.length;
    if (bad > 0) out.error = `审计表有 ${bad} 行无法解析（已跳过，未猜）`;
  } catch (e) {
    out.error = `审计库读取失败：${String(e?.message ?? e)}`;
  } finally {
    try { db?.close(); } catch { /* 只读句柄，关不掉也不影响 */ }
  }
  return out;
}

/**
 * 读取一批审计记录（SQLite 优先 + jsonl 补历史，去重后按 ts 升序）。
 * @param {object} opts
 * @param {string} opts.ledgerDir 账本目录（`<root>/data`）
 * @param {number|null} [opts.since] 只要 ts >= since 的记录（毫秒）
 * @param {boolean} [opts.withSqlite=true] 关掉则只读 jsonl（--file 显式指定单文件时用）
 */
export function loadAuditRecords({ ledgerDir, since = null, withSqlite = true } = {}) {
  const warnings = [];
  const source = {
    sqlite: { path: join(ledgerDir, LEDGER_DB_NAME), rows: 0, ok: false, error: null },
    jsonl: { files: [], rows: 0, only_here: 0 },
  };
  const byKey = new Map();
  let duplicatesRemoved = 0;

  if (withSqlite) {
    const s = loadSqliteRecords(source.sqlite.path, since);
    source.sqlite.rows = s.rows;
    source.sqlite.ok = s.rows > 0 && !s.error;
    source.sqlite.error = s.error;
    for (const o of s.records) {
      const k = auditKey(o);
      if (!byKey.has(k)) byKey.set(k, o);
    }
    if (s.error) warnings.push(s.error);
  } else {
    source.sqlite.error = '未启用（显式只读单个 jsonl 文件）';
  }

  const files = listAuditJsonlFiles(ledgerDir);
  source.jsonl.files = files;
  for (const f of files) {
    let raw;
    try {
      raw = readFileSync(f, 'utf8');
    } catch (e) {
      warnings.push(`jsonl 读取失败（已跳过）：${f} — ${String(e?.message ?? e)}`);
      continue;
    }
    for (const line of raw.split('\n')) {
      const o = parseLine(line);
      if (!o) continue;
      if (since !== null && !(o.ts >= since)) continue;
      source.jsonl.rows += 1;
      const k = auditKey(o);
      if (byKey.has(k)) {
        duplicatesRemoved += 1;
        continue;
      }
      byKey.set(k, o);
      source.jsonl.only_here += 1;
    }
  }

  if (files.length === 0) warnings.push(`没有 audit.jsonl：${join(ledgerDir, AUDIT_FILE_NAME)}`);
  if (!source.sqlite.ok && source.jsonl.rows === 0) {
    warnings.push('SQLite 审计表与 audit.jsonl 都没有可用记录：统计不可核算');
  }

  const records = [...byKey.values()].sort((a, b) => a.ts - b.ts);
  return { records, source, warnings, duplicates_removed: duplicatesRemoved };
}

export default loadAuditRecords;
