#!/usr/bin/env node
// OPT-3 只读难例集：把每次写入的 `dedup_eval` 埋点抽成结构化「灰区难例」+ 摘要统计，
// 作为 dedup 阈值 / OPT-1 graft 阈值调整的**可复现、可版本化回归基线**（§3.3）。
//
// 数据来源：audit `write` 行 detail.dedup_eval（批次48 A23.3 埋点，schema_v=1，
// 只有「存在查重候选」时才有值；无候选/早于埋点的行 = null，不回填不猜测）。
//
// 硬约束：
//   · 只读：审计走 audit-reader 单读口；记忆行（仅 --with-excerpt 需要）以 readOnly 打开，
//     全程不写库。AC 断言前后 mtime 不变。
//   · 隐私：默认输出只有结构字段（mem_id/layer/score/threshold/merged/dims/band/ts），
//     绝不含正文/标题/路径；--with-excerpt 才加 excerpt，且输出目录强制在 .local/ 下
//     （gitignored），否则退出码 2（AC-OPT3-3）。
//   · 不补 0：dedup_eval 缺失计 no_eval、坏字段计 invalid，不推断（AC-OPT3-4）。
//   · 确定性：记录按 (ts, mem_id) 固定排序、固定键序与数字格式，两次运行逐字节一致
//     （AC-OPT3-1）；摘要不含墙钟时间。
//
// 用法：
//   npm run eval:dedup-cases
//   npm run eval:dedup-cases -- --json                 # 只打印到 stdout，不写文件
//   npm run eval:dedup-cases -- --band ambiguous,high  # 只发这些带（默认三条灰区带）
//   npm run eval:dedup-cases -- --limit 2000           # 只看最近 N 条有埋点的写入
//   npm run eval:dedup-cases -- --with-excerpt         # 附 excerpt（强制落 .local/）
//   npm run eval:dedup-cases -- --root "D:\MultiAgent Memory" --out-dir ".local/foo"
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAuditRecords, resolveDataDirs } from './audit-reader.mjs';

const require = createRequire(import.meta.url);
const DB_FILE = 'memories.sqlite.db';

export const DEDUP_CASES_SCHEMA_V = 1;
/** 全部可能的 band（`other` 只进摘要计数，不在默认输出里）。 */
export const BANDS = ['ambiguous', 'high', 'near_threshold', 'other'];
/** 默认只发这三条「难例」带；`other` 是正常样本，不占文件。 */
export const DEFAULT_BANDS = ['ambiguous', 'high', 'near_threshold'];
/** dims 的固定键序（schema 固定，输出键序 = 该序，保证两次运行逐字节一致）。 */
export const DIM_KEYS = ['vec', 'kw', 'entity', 'struct', 'llm'];

/**
 * 分带（§3.3 表）。优先级 ambiguous > high > near_threshold，保证 AC-OPT3-2 的边界归属：
 * 0.45→ambiguous（含左端）；0.60→near_threshold（[0.45,0.60) 不含右端，阈值≈0.62 时落入 ±0.05）；
 * 0.85→high（优先于 near_threshold，避免高置信重复被阈值抖动带吃掉）。
 * 非有限数返回 null（调用方按 invalid 处理，不猜带）。
 */
export function bandOf(score, threshold) {
  if (!Number.isFinite(score) || !Number.isFinite(threshold)) return null;
  if (score >= 0.45 && score < 0.60) return 'ambiguous';
  if (score >= 0.85 && score <= 1.0) return 'high';
  if (score >= threshold - 0.05 && score <= threshold + 0.05) return 'near_threshold';
  return 'other';
}

/**
 * 单条埋点的结构化记录（固定键序 = 输出 JSON 键序）。只有结构字段，没有正文。
 * score/threshold 非有限数时保留 null（band 为 other）——是否 invalid 由 `isValidEval` 判。
 */
export function buildRecord(ev, memId, ts) {
  const dims = {};
  for (const k of DIM_KEYS) {
    const v = ev?.dims?.[k];
    if (typeof v === 'number' && Number.isFinite(v)) dims[k] = v;
  }
  return {
    schema_v: DEDUP_CASES_SCHEMA_V,
    mem_id: typeof memId === 'string' && memId ? memId : null,
    layer: typeof ev?.layer === 'string' && ev.layer ? ev.layer : null,
    score: typeof ev?.score === 'number' && Number.isFinite(ev.score) ? ev.score : null,
    threshold: typeof ev?.threshold === 'number' && Number.isFinite(ev.threshold) ? ev.threshold : null,
    merged: ev?.merged === true,
    dims,
    band: bandOf(ev?.score, ev?.threshold) ?? 'other',
    ts: typeof ts === 'number' && Number.isFinite(ts) ? ts : null,
  };
}

/** dedup_eval 是否「字段齐、类型对」：缺字段/类型不符 → invalid（AC-OPT3-4，不崩溃不猜测）。 */
export function isValidEval(ev) {
  return Boolean(ev)
    && typeof ev === 'object'
    && typeof ev.layer === 'string' && ev.layer !== ''
    && typeof ev.score === 'number' && Number.isFinite(ev.score)
    && typeof ev.threshold === 'number' && Number.isFinite(ev.threshold)
    && typeof ev.merged === 'boolean';
}

/** 从一条 audit write 记录抽取 (dedup_eval, mem_id, ts)；无埋点返回 { eval: null }。 */
export function extractEval(auditRow) {
  const d = auditRow?.detail && typeof auditRow.detail === 'object' ? auditRow.detail : {};
  const ev = d.dedup_eval;
  if (ev === null || ev === undefined) return { eval: null };
  return { eval: ev, mem_id: d.mem_id, ts: auditRow.ts };
}

/** score 0.05 直方图：区间 [lo, lo+0.05)，最顶 bins 含 1.0；返回 [{label, count}]。 */
export function histogram05(scores) {
  const out = [];
  for (let i = 0; i < 20; i++) {
    const lo = i / 20;
    const hi = (i + 1) / 20;
    const label = `${lo.toFixed(2)}-${i === 19 ? '1.00' : hi.toFixed(2)}`;
    const count = scores.filter((s) => s >= lo && (i === 19 ? s <= 1.0 : s < hi)).length;
    out.push({ label, count });
  }
  return out;
}

/**
 * 「若阈值取 t，merged 数如何变化」累计表（只计算，不写库）：
 * merged_if(t) = 该批 eval 里 score >= t 的条数。t 从 0.35 到 0.85 步长 0.05。
 */
export function thresholdSweep(scores) {
  const out = [];
  for (let t = 0.35; t <= 0.8501; t += 0.05) {
    const tt = Math.round(t * 100) / 100;
    out.push({ t: tt, merged_if: scores.filter((s) => s >= tt).length });
  }
  return out;
}

/**
 * 摘要统计（纯函数，输入 = 有效记录 + 计数 + 全量有效 score）。
 * 不含任何墙钟时间 → 同一输入两次输出逐字节一致（AC-OPT3-1）。
 */
export function summarizeCases({ records, counts, scores, bandsSelected }) {
  const bandCounts = {};
  for (const b of BANDS) bandCounts[b] = 0;
  const layerCounts = {};
  let mergedTrue = 0;
  for (const r of records) {
    if (!(r.band in bandCounts)) bandCounts[r.band] = 0;
    bandCounts[r.band] += 1;
    const lk = r.layer ?? '(null)';
    layerCounts[lk] = (layerCounts[lk] ?? 0) + 1;
    if (r.merged) mergedTrue += 1;
  }
  const byLayer = Object.keys(layerCounts).sort().map((k) => ({ layer: k, n: layerCounts[k] }));
  const withEval = counts.with_eval;
  return {
    schema_v: DEDUP_CASES_SCHEMA_V,
    bands_selected: [...bandsSelected],
    counts: { ...counts },
    band_counts: bandCounts,
    emitted: records.length,
    merged: { true: mergedTrue, false: withEval - mergedTrue, ratio: withEval > 0 ? Math.round((mergedTrue / withEval) * 10000) / 10000 : null },
    score_histogram_05: histogram05(scores),
    by_layer: byLayer,
    threshold_sweep: thresholdSweep(scores),
  };
}

/** 记录数组 → jsonl 文本（固定排序 (ts, mem_id)；ts 空排最后；mem_id 空排最后）。 */
export function recordsToLines(records) {
  const sorted = [...records].sort((a, b) => {
    const ta = a.ts ?? Number.POSITIVE_INFINITY;
    const tb = b.ts ?? Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    const ma = a.mem_id ?? '';
    const mb = b.mem_id ?? '';
    if (ma !== mb) return ma < mb ? -1 : 1;
    return 0;
  });
  return sorted.map((r) => JSON.stringify(r)).join('\n') + (sorted.length ? '\n' : '');
}

/** --with-excerpt 的隐私闸：输出目录必须落在 .local/ 下（gitignored），否则退出码 2（AC-OPT3-3）。 */
export function assertPrivacySafeOutDir(outDir) {
  const norm = resolve(outDir);
  const ok = norm.split(sep).includes('.local');
  if (!ok) {
    throw new Error(`--with-excerpt 的输出目录必须在 .local/ 下（含正文摘录，禁止入库）：${norm}`);
  }
  return norm;
}

/** 北京时间（UTC+08:00）的 YYYYMMDD，用于默认文件名。 */
export function beijingDateStamp(now = Date.now()) {
  const t = new Date(now + 8 * 3600_000);
  const mm = String(t.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(t.getUTCDate()).padStart(2, '0');
  return `${t.getUTCFullYear()}${mm}${dd}`;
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
    for (const r of rows) {
      try {
        const m = JSON.parse(r.doc);
        if (m && typeof m.mem_id === 'string') out.map.set(m.mem_id, m);
      } catch { /* 坏行跳过：excerpt 是可选增强，不为此中断 */ }
    }
  } catch (e) {
    out.error = `记忆库读取失败：${String(e?.message ?? e)}`;
  } finally {
    try { db?.close(); } catch { /* 只读句柄 */ }
  }
  return out;
}

function parseArgs(argv) {
  const out = { json: false, withExcerpt: false, bands: null, limit: null, outDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = argv[++i];
    else if (a === '--ledger') out.ledger = argv[++i];
    else if (a === '--db') out.db = argv[++i];
    else if (a === '--out-dir') out.outDir = argv[++i];
    else if (a === '--band') out.bands = argv[++i];
    else if (a === '--limit') out.limit = Number(argv[++i]);
    else if (a === '--json') out.json = true;
    else if (a === '--with-excerpt') out.withExcerpt = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('OPT-3 只读难例集：dedup_eval 灰区样本 + 摘要（默认写 specs/reports/，--json 只打印）。\n'
      + '选项：--root <数据根> | --ledger <账本目录> | --db <sqlite> | --limit <N>（最近 N 条）| '
      + '--band <逗号分隔：ambiguous,high,near_threshold,other> | --json | --with-excerpt（强制 .local/）| --out-dir <目录>');
    process.exit(0);
  }
  const bandsSelected = args.bands
    ? String(args.bands).split(',').map((s) => s.trim()).filter(Boolean)
    : [...DEFAULT_BANDS];
  const bad = bandsSelected.filter((b) => !BANDS.includes(b));
  if (bad.length) { console.error(`--band 非法：${bad.join(',')}（允许 ${BANDS.join('/')}）`); process.exit(2); }
  if (args.limit !== null && (!Number.isFinite(args.limit) || args.limit <= 0)) {
    console.error('--limit 须为正整数'); process.exit(2);
  }

  const dirs = args.ledger
    ? { root: args.root ? resolve(args.root) : null, ledgerDir: resolve(args.ledger) }
    : resolveDataDirs({ root: args.root });
  const ledgerDir = dirs.ledgerDir;
  const dbPath = args.db ? resolve(args.db) : join(ledgerDir, DB_FILE);

  const loaded = loadAuditRecords({ ledgerDir });
  const writesAll = loaded.records.filter((a) => a.action === 'write');
  const writesTotal = writesAll.length;
  // loadAuditRecords 已按 (request_id, action, ts) 表内去重（真实账本删了 7,187 条重试重复行，
  // 与 SQL 独立对照一致：去重后 52,289 = 报告 write_records，AC-OPT3-5 通过）。
  // 这里再按 request_id 做一道双保险：上游口径若变，这里兜底；无 request_id 的行不误伤。
  const seenReq = new Set();
  const deduped = [];
  let duplicates = 0;
  for (const a of writesAll) {
    if (a.request_id) {
      if (seenReq.has(a.request_id)) { duplicates += 1; continue; }
      seenReq.add(a.request_id);
    }
    deduped.push(a);
  }
  const writes = deduped;
  const extracted = writes.map(extractEval);
  const withEval = extracted.filter((x) => x.eval !== null);
  const noEval = extracted.length - withEval.length;
  const invalid = withEval.filter((x) => !isValidEval(x.eval)).length;
  const validItems = withEval.filter((x) => isValidEval(x.eval));
  const cap = args.limit && Number.isFinite(args.limit) && args.limit > 0
    ? Math.min(args.limit, validItems.length) : validItems.length;
  // --limit 取**最近** N 条（与 graft-delta-report 同口径：最新写入最接近当前配置）
  const picked = cap < validItems.length ? validItems.slice(validItems.length - cap) : validItems;

  let records = picked.map((x) => buildRecord(x.eval, x.mem_id, x.ts));
  if (args.withExcerpt) {
    const mem = loadMemories(dbPath);
    if (mem.error) { console.error(`--with-excerpt 需要记忆行：${mem.error}`); process.exit(2); }
    records = records.map((r) => {
      const m = mem.map.get(r.mem_id);
      const raw = (m?.content_l1 ?? m?.content ?? '');
      const excerpt = typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 120) : null;
      return excerpt ? { ...r, excerpt } : r;
    });
  }
  const recordsInBands = records.filter((r) => bandsSelected.includes(r.band));
  const lines = recordsToLines(recordsInBands);
  const summary = summarizeCases({
    records: recordsInBands,
    scores: records.map((r) => r.score).filter((s) => s !== null),
    counts: { write_records: extracted.length, write_duplicates_removed: duplicates, with_eval: withEval.length, invalid, no_eval: noEval },
    bandsSelected,
  });

  if (args.json) {
    console.log(JSON.stringify({ summary, records: recordsInBands }));
    return;
  }

  const outDir = args.outDir ? resolve(args.outDir) : args.withExcerpt
    ? resolve('.local/dedup-hard-cases')
    : resolve('specs/reports');
  if (args.withExcerpt) {
    try { assertPrivacySafeOutDir(outDir); }
    catch (e) { console.error(String(e?.message ?? e)); process.exit(2); }
  }
  mkdirSync(outDir, { recursive: true });
  const stamp = beijingDateStamp();
  const jsonlPath = join(outDir, `dedup-hard-cases-${stamp}.jsonl`);
  const summaryPath = join(outDir, `dedup-hard-cases-${stamp}.summary.json`);
  writeFileSync(jsonlPath, lines, 'utf8');
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');

  console.log(`OPT-3 灰区难例集（只读扫描，未写库）`);
  console.log(`数据根：${dirs.root ?? '(未解析)'}`);
  console.log(`审计：write ${writesTotal} 条（去重 ${duplicates}）→ 有效 ${extracted.length}（有埋点 ${withEval.length} / 无埋点 ${noEval} / 坏埋点 ${invalid}）`);
  console.log(`发出 ${recordsInBands.length} 条（band：${bandsSelected.join(', ')}）→ ${jsonlPath}`);
  console.log(`摘要 → ${summaryPath}`);
  console.log(`band 计数：${JSON.stringify(summary.band_counts)}`);
  console.log(`merged：true ${summary.merged.true} / false ${summary.merged.false}（比例 ${summary.merged.ratio ?? '不可核算'}）`);
  console.log(`阈值扫描（若阈值取 t，score>=t 条数）：${summary.threshold_sweep.map((s) => `${s.t.toFixed(2)}→${s.merged_if}`).join('，')}`);
}

const isCli = process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (isCli) await main();
