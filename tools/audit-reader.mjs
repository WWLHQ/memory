// tools/audit-reader.mjs
// 审计**单读口**（批次72，2026-12-05）：唯一读源 = `memories.sqlite.db` 的 `audit` 表。
//
// 为什么从双读改单读（上一版批次70 是 SQLite + audit.jsonl 并集去重）：
//   · 双读把「同一事实」放在两处，判重 key（request_id|action|ts）是推断出来的、不是库约束，
//     任何一处判重写错就静默丢数据，而且靠「实测重复只出现在 write」这种经验在支撑；
//   · 调用方每处都要理解「哪边是超集」，三个脚本各写一遍就是三个犯错点。
//
// 改成单口前做过一次性合并（2026-12-05 22:03，可回滚）：
//   · jsonl 独有 64,628 条已回填进 audit 表（备份 `backups/audit-single-reader-2026-12-05T14-03-37-083Z/`）；
//   · 合并后唯一 key 77,577，与双读并集的 77,577 逐条一致（回填脚本按 key 差集插入，非全量覆盖）。
//   · 表内仍留 5,825 条 `write` 重试重复（历史数据，未删以免改 seq），读取时按 key 去重，口径正确。
//
// 现在 jsonl 只是历史归档文件：本模块默认路径**不再读它**。
//   需要分析单个归档文件时用 `loadJsonlRecords()`（--file 显式离线），与默认统计口径完全分离。
//
// 目录解析一并收口：`data-root.json` 的 `ledgerDir` 才是账本真位置（`<root>/data`）。
import { existsSync, readFileSync, statSync } from 'node:fs';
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

/**
 * jsonl 是否仍在增长（单读口的正确性守卫）。
 * 单读口的前提是「只有 SQLite 在写」。若归档文件的修改时间晚于库内最新 ts，
 * 说明还有旧版桌面端/旧路径在写 jsonl，此时只看 SQLite 会漏数 —— 必须显式告警，不能装作没看见。
 * 只 stat 不读内容：这里只判断「有没有新写入」，不承担解析职责。
 */
function jsonlGrowthWarning(ledgerDir, latestTs) {
  const f = join(ledgerDir, AUDIT_FILE_NAME);
  if (!existsSync(f)) return null;
  let mtimeMs = 0;
  try {
    mtimeMs = statSync(f).mtimeMs;
  } catch {
    return null;
  }
  // 允许 60s 误差：合并/备份等操作也会碰 mtime
  if (latestTs !== null && mtimeMs > latestTs + 60_000) {
    return `audit.jsonl 的修改时间（${new Date(mtimeMs).toISOString()}）晚于库内最新记录（${new Date(latestTs).toISOString()}）：`
      + '可能仍有旧进程/旧路径在写 jsonl，单读口会漏掉这部分，请确认只有一个写入方';
  }
  return null;
}

function loadSqliteRecords(dbPath, since) {
  const out = { rows: 0, raw_rows: 0, records: [], error: null, table_missing: false, latest_ts: null };
  if (!existsSync(dbPath)) {
    out.error = `审计库不存在：${dbPath}`;
    return out;
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    // 不退回 jsonl：单读口一旦降级读第二源，就重新变回双口且无提示
    out.error = '本机 Node 不支持 node:sqlite（需 ≥ 22.5）：审计无法读取，统计不可核算';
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
    out.raw_rows = rows.length;
    let bad = 0;
    for (const r of rows) {
      const o = parseLine(r.doc);
      if (o) out.records.push(o);
      else bad += 1;
    }
    out.rows = out.records.length;
    if (bad > 0) out.error = `审计表有 ${bad} 行无法解析（已跳过，未猜）`;
    try {
      const t = db.prepare('select max(ts) t from audit').get();
      out.latest_ts = typeof t?.t === 'number' ? t.t : null;
    } catch {
      // 取不到最新 ts 只是少一条守卫，不影响记录本身
    }
  } catch (e) {
    out.error = `审计库读取失败：${String(e?.message ?? e)}`;
  } finally {
    try { db?.close(); } catch { /* 只读句柄，关不掉也不影响 */ }
  }
  return out;
}

/**
 * 读取一批审计记录（**单读口**：只读 SQLite audit 表；表内同 key 重复行合并为一条）。
 * @param {object} opts
 * @param {string} opts.ledgerDir 账本目录（`<root>/data`）
 * @param {number|null} [opts.since] 只要 ts >= since 的记录（毫秒，闭区间，SQL 下推）
 */
export function loadAuditRecords({ ledgerDir, since = null } = {}) {
  const warnings = [];
  const source = {
    kind: 'sqlite',
    sqlite: { path: join(ledgerDir, LEDGER_DB_NAME), rows: 0, raw_rows: 0, ok: false, error: null },
  };
  let duplicatesRemoved = 0;

  const s = loadSqliteRecords(source.sqlite.path, since);
  source.sqlite.rows = s.rows;
  source.sqlite.raw_rows = s.raw_rows;
  source.sqlite.error = s.error;
  if (s.error) warnings.push(s.error);

  // 表内按 key 去重：write 重试行（同一 request_id+action+ts）历史上会重复落库
  const byKey = new Map();
  for (const o of s.records) {
    const k = auditKey(o);
    if (byKey.has(k)) {
      duplicatesRemoved += 1;
      continue;
    }
    byKey.set(k, o);
  }
  source.sqlite.ok = byKey.size > 0 && !s.error;

  const growth = jsonlGrowthWarning(ledgerDir, s.latest_ts);
  if (growth) warnings.push(growth);
  if (byKey.size === 0) {
    warnings.push('审计表没有可用记录：统计不可核算（单读口只认 SQLite，不会退回读 jsonl）');
  }

  const records = [...byKey.values()].sort((a, b) => a.ts - b.ts);
  return { records, source, warnings, duplicates_removed: duplicatesRemoved };
}

/**
 * 显式离线：读**单个** jsonl 归档文件（`--file` 专用）。
 * 与默认统计口径完全分离 —— 它不参与 loadAuditRecords，也不在任何默认路径上被调用。
 * @param {object} opts
 * @param {string} opts.file jsonl 文件绝对/相对路径
 * @param {number|null} [opts.since] ts >= since（毫秒，闭区间）
 */
export function loadJsonlRecords({ file, since = null } = {}) {
  const warnings = [];
  const byKey = new Map();
  let duplicatesRemoved = 0;
  let raw = '';
  if (!file || !existsSync(file)) {
    warnings.push(`jsonl 文件不存在：${file ?? '(未指定)'}`);
    return { records: [], source: { kind: 'jsonl', file: file ?? null, rows: 0 }, warnings, duplicates_removed: 0 };
  }
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    warnings.push(`jsonl 读取失败：${file} — ${String(e?.message ?? e)}`);
    return { records: [], source: { kind: 'jsonl', file, rows: 0 }, warnings, duplicates_removed: 0 };
  }
  let rows = 0;
  for (const line of raw.split('\n')) {
    const o = parseLine(line);
    if (!o) continue;
    if (since !== null && !(o.ts >= since)) continue;
    rows += 1;
    const k = auditKey(o);
    if (byKey.has(k)) {
      duplicatesRemoved += 1;
      continue;
    }
    byKey.set(k, o);
  }
  return {
    records: [...byKey.values()].sort((a, b) => a.ts - b.ts),
    source: { kind: 'jsonl', file, rows },
    warnings,
    duplicates_removed: duplicatesRemoved,
  };
}

export default loadAuditRecords;
