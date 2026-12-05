// 召回真实数据统计器（批次60 周监控）：从本机审计日志算「真实使用」的召回质量，只读，绝不改账本。
// 为什么需要它：A 方案（覆盖率融合）的收益是用 leave-one-out 评测器证明的，那是「模拟检索」；
//   真实使用里会不会真的更容易搜到，只能看审计里每次 recall 的 hits / evidence_thin / 延迟。
// 设计约束（诚实、可复核）：
//   · 只读审计与账本；--snapshot 只追加一份统计快照到仓库内 specs/reports/。
//   · 不编造指标：缺字段（老审计没有 latency_ms 之类）就如实跳过并在输出里标注覆盖率。
//   · top1 覆盖率用生产的 tokenCoverage 重算（import forgetting.ts），与线上口径一致。
//   · 样本量不足时明确说「不足以下结论」，不给小数精度伪装可信度。
//
// 2026-12-05（批次72）单读口：
//   · 审计唯一读源 = `memories.sqlite.db` 的 audit 表。批次70 的双读（SQLite + audit.jsonl 并集去重）已撤：
//     jsonl 独有的 64,628 条已一次性回填进库（唯一 key 77,577，与双读并集逐条一致），jsonl 从此只是归档文件。
//   · 账本真位置是 `<root>/data`（指针的 ledgerDir），不是 `<root>`。旧代码按 `<root>/audit.jsonl` 找，
//     文件早已不在那儿 → 直接退出「审计日志不存在」，等于本工具前几周一直没跑出数。
//
// 用法：
//   node tools/recall-stats.mjs                       # 全量统计（含上线前后对比）
//   node tools/recall-stats.mjs --since 2026-11-12T08:00  # 只看某个时刻之后（通常是重启后）
//   node tools/recall-stats.mjs --json                # 机器可读
//   node tools/recall-stats.mjs --snapshot            # 追加快照到 specs/reports/recall-snapshots.jsonl
//   node tools/recall-stats.mjs --file <x.jsonl>      # 显式离线：只解析那一个归档文件（不读 SQLite）
//   node tools/recall-stats.mjs --root <数据根>        # 覆盖数据根（账本默认取 <root>/data）
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LEDGER_JSON_NAME, loadAuditRecords, loadJsonlRecords, resolveDataDirs } from './audit-reader.mjs';

const require = createRequire(import.meta.url);

function parseArgs(argv) {
  const a = { since: null, json: false, snapshot: false, file: null, root: null };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${k} 缺参数值`);
      i += 1;
      return v;
    };
    if (k === '--since') a.since = Date.parse(next());
    else if (k === '--json') a.json = true;
    else if (k === '--snapshot') a.snapshot = true;
    else if (k === '--file') a.file = next();
    else if (k === '--root') a.root = next();
    else if (k === '--help' || k === '-h') a.help = true;
    else throw new Error(`未知参数：${k}`);
  }
  return a;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('用法：node tools/recall-stats.mjs [--since ISO] [--json] [--snapshot] [--file path] [--root dir]');
  process.exit(0);
}

const forgetting = await import(pathToFileURL(resolve('src/core/memagent/forgetting.ts')).href);
const vector = await import(pathToFileURL(resolve('src/core/memagent/vector.ts')).href);
// #46：证据不足率口径归一只认内核真源 resolveEvidenceThin，不在工具侧重复解读口径版本。
const { resolveEvidenceThin } = await import(pathToFileURL(resolve('src/core/memagent/evidenceThin.ts')).href);

/**
 * 账本目录：--root 指定数据根（账本默认 <root>/data）；否则按引导指针的 ledgerDir，回落到 <默认根>/data。
 * 兼容旧布局：显式 --root 且该目录下就有 audit.jsonl、没有 data/ 子目录时，把 root 当账本目录。
 * --file 走显式离线分支：只解析指定 jsonl，不碰 SQLite（与默认单读口分离）。
 */
function resolveLedger() {
  if (args.file) return { ledgerDir: dirname(resolve(args.file)), file: resolve(args.file), root: null };
  const dirs = resolveDataDirs({ root: args.root });
  const asRoot = args.root ? resolve(args.root) : null;
  const legacyLayout = asRoot
    && existsSync(join(asRoot, 'audit.jsonl'))
    && !existsSync(dirs.ledgerDir);
  return { ledgerDir: legacyLayout ? asRoot : dirs.ledgerDir, file: null, root: dirs.root };
}

const ledger = resolveLedger();
const loaded = ledger.file
  ? loadJsonlRecords({ file: ledger.file, since: args.since })
  : loadAuditRecords({ ledgerDir: ledger.ledgerDir, since: args.since });
const records = loaded.records;
if (records.length === 0) {
  console.error(`审计里没有任何可用记录：${ledger.ledgerDir}`);
  for (const w of loaded.warnings) console.error(`  - ${w}`);
  console.error('（桌面端没运行过、或数据根换了位置 → 如实报错，不编造数据）');
  process.exit(1);
}

// 账本只用于重算 top1 覆盖率；优先 SQLite（现役），旧 JSON 账本兜底
let memText = new Map();
memText = readMemTextFromSqlite(join(ledger.ledgerDir, 'memories.sqlite.db'));
if (memText.size === 0) memText = readMemTextFromJson(join(ledger.ledgerDir, LEDGER_JSON_NAME));

function readMemTextFromSqlite(dbPath) {
  const out = new Map();
  if (!existsSync(dbPath)) return out;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      for (const row of db.prepare('select mem_id, doc from memories').all()) {
        const m = JSON.parse(row.doc);
        out.set(row.mem_id, m.content_l1 || m.content || '');
      }
    } finally {
      try { db.close(); } catch { /* 只读句柄 */ }
    }
  } catch {
    return new Map(); // 读不到 → 覆盖率标不可用，不用 0 冒充
  }
  return out;
}

function readMemTextFromJson(dbPath) {
  const out = new Map();
  if (!existsSync(dbPath)) return out;
  try {
    const db = JSON.parse(readFileSync(dbPath, 'utf8'));
    for (const m of Object.values(db.memories ?? {})) {
      if (m && m.mem_id) out.set(m.mem_id, m.content_l1 || m.content || '');
    }
  } catch {
    return new Map();
  }
  return out;
}


const recalls = records
  .filter((r) => r.action === 'recall' && r.detail)
  .filter((r) => (args.since ? r.ts >= args.since : true));
const mcpCalls = records
  .filter((r) => r.action === 'mcp_call' && r.detail)
  .filter((r) => (args.since ? r.ts >= args.since : true));

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const pct = (a, p) => {
  if (!a.length) return 0;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))];
};
const rate = (n, d) => (d ? Number((n / d).toFixed(4)) : null);

const withHits = recalls.filter((r) => typeof r.detail.hits === 'number');
const zeroHits = withHits.filter((r) => r.detail.hits === 0).length;
const thinResolved = withHits.map((r) => resolveEvidenceThin(r.detail));
const thinKnown = thinResolved.filter((t) => t.thin !== null);
const thin = thinKnown.filter((t) => t.thin === true).length;
const latencies = recalls.map((r) => r.detail.latency_ms).filter((x) => typeof x === 'number');

// top1 覆盖率：命中排第一的那条，正文到底覆盖了提问多少 token（只有回显高亮的覆盖率能力才能算）
const coverages = [];
for (const r of recalls) {
  const first = Array.isArray(r.detail.mems) ? r.detail.mems[0] : undefined;
  const q = r.detail.query;
  if (!first || typeof q !== 'string' || !q.trim()) continue;
  const text = memText.get(first);
  if (typeof text !== 'string' || !text) continue;
  coverages.push(forgetting.tokenCoverage(new Set(vector.tokenize(q)), new Set(vector.tokenize(text))));
}

// 重复 query：同一条 query 被重复发起（可能是上次没搜到 / 不满意，属于弱信号，只作参考）
const qCount = new Map();
for (const r of recalls) {
  const q = typeof r.detail.query === 'string' ? r.detail.query.trim().toLowerCase() : '';
  if (q) qCount.set(q, (qCount.get(q) ?? 0) + 1);
}
const repeated = [...qCount.values()].filter((n) => n > 1).length;

// 首调合规：可靠会话里第一条就是 recall_memory 的比例（批次47 L3 的审计能力）
const reliable = mcpCalls.filter((r) => r.detail.reliable === true);
const firstRecall = reliable.filter((r) => r.detail.first_call === true && r.detail.tool === 'recall_memory').length;

const sinceLabel = args.since ? new Date(args.since).toISOString() : '全部';
const stats = {
  generated_at: new Date().toISOString(),
  since: sinceLabel,
  // 单读口来源：默认只读 SQLite audit 表；--file 离线模式下来源就是那一个 jsonl
  audit_source: {
    kind: loaded.source.kind,
    ledger_dir: ledger.ledgerDir,
    root: ledger.root,
    source_path: loaded.source.kind === 'sqlite' ? loaded.source.sqlite.path : loaded.source.file,
    rows_in_source: loaded.source.kind === 'sqlite' ? loaded.source.sqlite.rows : loaded.source.rows,
    sqlite_raw_rows: loaded.source.kind === 'sqlite' ? loaded.source.sqlite.raw_rows : null,
    sqlite_ok: loaded.source.kind === 'sqlite' ? loaded.source.sqlite.ok : null,
    sqlite_error: loaded.source.kind === 'sqlite' ? loaded.source.sqlite.error : null,
    duplicates_removed: loaded.duplicates_removed,
    merged_rows: records.length,
    warnings: loaded.warnings,
  },
  recall_calls: recalls.length,
  // 未命中是最直接的「搜不到」信号
  zero_hit_rate: rate(zeroHits, withHits.length),
  hits_known: withHits.length,
  // evidence_thin = 所有命中分都 <0.3，等于「有结果但都很弱」
  evidence_thin_rate: rate(thin, thinKnown.length),
  evidence_thin_known: thinKnown.length,
  avg_hits: withHits.length ? Number(mean(withHits.map((r) => r.detail.hits)).toFixed(2)) : null,
  latency_ms: latencies.length
    ? { p50: pct(latencies, 0.5), p95: pct(latencies, 0.95), max: Math.max(...latencies), n: latencies.length }
    : null,
  top1_coverage_mean: coverages.length ? Number(mean(coverages).toFixed(3)) : null,
  top1_coverage_n: coverages.length,
  repeat_query_rate: rate(repeated, qCount.size),
  first_call_recall_rate: rate(firstRecall, reliable.length),
  mcp_reliable_calls: reliable.length,
  clients: [...new Set(recalls.map((r) => r.detail.client).filter(Boolean))],
};

// 样本量不足时不给「率」的可信度伪装
const caveats = [];
if (recalls.length < 30) caveats.push(`recall 样本仅 ${recalls.length} 次（<30），未命中率/覆盖率不足以单独下结论`);
if (!latencies.length) caveats.push('审计里没有 latency_ms（老版本审计），延迟指标不可用');
if (!coverages.length) caveats.push('top1 覆盖率不可用（账本缺失或命中条目已被删）');
if (!reliable.length) caveats.push('没有可靠会话的 mcp_call 审计，首调合规率不可用');

if (args.json) {
  console.log(JSON.stringify({ ...stats, caveats }, null, 2));
} else {
  const src = stats.audit_source;
  console.log(`账本：${src.ledger_dir}`);
  if (src.kind === 'jsonl') {
    console.log(`审计来源：显式离线 jsonl ${src.source_path}（${src.rows_in_source} 行 → 去重后 ${src.merged_rows} 条；不读 SQLite）`);
  } else {
    console.log(`审计来源：SQLite audit 表 ${src.sqlite_raw_rows} 行 → 去重后 ${src.merged_rows} 条`
      + `${src.sqlite_ok ? '' : '（不可用）'}（重复丢弃 ${src.duplicates_removed}；单读口不读 audit.jsonl）`);
  }
  if (src.warnings.length) for (const w of src.warnings) console.log(`  ⚠ ${w}`);
  console.log(`统计区间：${sinceLabel}｜recall ${stats.recall_calls} 次｜客户端：${stats.clients.join(', ') || '未知'}`);
  console.log('');
  const line = (label, value, extra = '') => console.log(`  ${label.padEnd(20)} ${value}${extra}`);
  line('未命中率 (hits=0)', stats.zero_hit_rate === null ? '不可用' : `${(stats.zero_hit_rate * 100).toFixed(1)}%`, `  (n=${stats.hits_known})`);
  line('证据不足率', stats.evidence_thin_rate === null ? '不可用' : `${(stats.evidence_thin_rate * 100).toFixed(1)}%`, `  (n=${stats.evidence_thin_known})`);
  line('平均命中数', stats.avg_hits ?? '不可用');
  line('top1 覆盖率均值', stats.top1_coverage_mean ?? '不可用', `  (n=${stats.top1_coverage_n})`);
  line('重复 query 占比', stats.repeat_query_rate === null ? '不可用' : `${(stats.repeat_query_rate * 100).toFixed(1)}%`);
  line('首调召回合规率', stats.first_call_recall_rate === null ? '不可用' : `${(stats.first_call_recall_rate * 100).toFixed(1)}%`, `  (可靠会话 ${stats.mcp_reliable_calls})`);
  line('延迟 p50 / p95 / max', stats.latency_ms
    ? `${stats.latency_ms.p50} / ${stats.latency_ms.p95} / ${stats.latency_ms.max} ms`
    : '不可用');
  if (caveats.length) {
    console.log('');
    console.log('注意：');
    for (const c of caveats) console.log(`  - ${c}`);
  }
}

if (args.snapshot) {
  const out = resolve('specs/reports/recall-snapshots.jsonl');
  mkdirSync(dirname(out), { recursive: true });
  appendFileSync(out, JSON.stringify(stats) + '\n', 'utf8');
  console.log('');
  console.log(`快照已追加：${out}`);
}
