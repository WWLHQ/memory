// S4-2/S4-3（2026-12-08）：Reflect 评测执行器 CLI。
//
// 只读评测集、只写报告；判定逻辑全部在 src/core/memagent/reflectionEval.ts，本文件不复制门槛。
// 口径（诚实优先）：
//   · provider_mode=scripted —— 模型输出由用例脚本驱动，衡量服务端契约，不代表真实模型质量；
//   · 人工评分恒为 unavailable，report 里绝不出现伪造的 4.0；
//   · P95 延迟来自注入时钟的审计值，只代表服务自身开销，gate 标 scripted。
// 用法：
//   node tools/reflect-eval.mjs                # 跑全量，失败（机械门槛）退出码 1
//   node tools/reflect-eval.mjs --json         # 机器可读
//   node tools/reflect-eval.mjs --write        # 存档到 specs/reports/reflect-eval-<YYYYMMDD>.{md,json}
//   node tools/reflect-eval.mjs --compare specs/reports/reflect-eval-20261201.json
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVAL_DIR = join(ROOT, 'specs/evals/reflect');
const REPORT_DIR = join(ROOT, 'specs/reports');
const CATEGORY_ORDER = ['single_fact', 'cross_memory', 'conflict', 'temporal', 'no_evidence', 'prompt_injection', 'tenant'];

function parseArgs(argv) {
  const a = { json: false, write: false, compare: null, dir: EVAL_DIR, out: REPORT_DIR, manual: null, template: null };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${k} 缺参数值`);
      i += 1;
      return v;
    };
    if (k === '--json') a.json = true;
    else if (k === '--write') a.write = true;
    else if (k === '--compare') a.compare = resolve(next());
    else if (k === '--dir') a.dir = resolve(next());
    else if (k === '--out') a.out = resolve(next());
    else if (k === '--manual-score') a.manual = resolve(next());
    else if (k === '--manual-template') a.template = resolve(next());
    else if (k === '--help' || k === '-h') {
      console.log('node tools/reflect-eval.mjs [--json] [--write] [--compare <prev.json>] [--dir <dir>] [--out <dir>]');
      console.log('  --manual-score <file>     人工评分 JSON（{scores:[{case_id,score:1-5,note?}]}；score=null 表示未评分）');
      console.log('  --manual-template <file>  生成待评分模板后退出（不跑评测）');
      process.exit(0);
    } else throw new Error(`未知参数 ${k}`);
  }
  return a;
}

// node 的 strip-only 模式不支持参数属性（reflectTypes.ReflectError 用到），
// 因此用已安装的 esbuild 现场 bundle 成 ESM 再以 data URL 导入，不落任何临时文件。
async function loadEvalModule() {
  const bundled = await build({
    entryPoints: [join(ROOT, 'src/core/memagent/reflectionEval.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    logLevel: 'silent',
  });
  const code = bundled.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

const evalModule = await loadEvalModule();
const { parseEvalCase, assertEvalQuota, runReflectEval } = evalModule;

function loadDataset(dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
  const expected = CATEGORY_ORDER.map((c) => `${c}.jsonl`);
  const missing = expected.filter((f) => !files.includes(f));
  const extra = files.filter((f) => !expected.includes(f));
  if (missing.length) throw new Error(`评测集缺少文件：${missing.join(', ')}`);
  if (extra.length) throw new Error(`评测集含未登记文件：${extra.join(', ')}`);
  const cases = [];
  const rawParts = [];
  for (const file of expected) {
    const text = readFileSync(join(dir, file), 'utf8');
    rawParts.push(`${file}\n${text}`);
    text.split(/\r?\n/).forEach((line, index) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let raw;
      try {
        raw = JSON.parse(trimmed);
      } catch (error) {
        throw new Error(`${file}:${index + 1} 不是合法 JSON：${error.message}`);
      }
      cases.push(parseEvalCase(raw, `${file}:${index + 1}`));
    });
  }
  assertEvalQuota(cases);
  const sha256 = createHash('sha256').update(rawParts.join('\n')).digest('hex');
  return { cases, sha256 };
}

/** S6：人工评分录入文件；score=null 视为「尚未评分」，不参与平均分。 */
function loadManual(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const scores = Array.isArray(raw) ? raw : raw?.scores;
  if (!Array.isArray(scores)) throw new Error(`人工评分文件 ${path} 必须是数组或 {scores:[...]}`);
  return { scores };
}

function writeManualTemplate(cases, path) {
  mkdirSync(dirname(path), { recursive: true });
  const payload = {
    generated_at: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace('T', ' '),
    instructions: '按 1–5 分给真实模型输出评分（5=可直接采用，1=不可用）；score 置 null 表示未评分。至少 10 条才能过人工门槛（均分 ≥4.0）。',
    scores: cases.map((c) => ({ case_id: c.id, category: c.category, query: c.query, score: null, note: '' })),
  };
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`已生成人工评分模板：${path}（${cases.length} 条，score 先留 null）`);
}

function todayStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function pct(value) {
  return `${(value * 100).toFixed(2)}%`;
}

const STATUS_LABEL = { pass: '通过', fail: '失败', unavailable: '不可用', scripted: '脚本口径' };

function printHuman(payload) {
  const { metrics, cases, dataset_sha256 } = payload;
  console.log(`Reflect 评测（provider=scripted）：${metrics.total} 条 / 通过 ${metrics.passed} 条 / 数据集 ${dataset_sha256.slice(0, 12)}`);
  console.log(`人工评分：已录入 ${metrics.manual_samples} 条${metrics.manual_score === null ? '（无可用均分）' : `，均分 ${metrics.manual_score}`}`);
  for (const category of CATEGORY_ORDER) {
    const rows = cases.filter((c) => c.category === category);
    const passed = rows.filter((c) => metrics.failed.indexOf(c.id) < 0).length;
    console.log(`  ${category.padEnd(18)} ${String(passed).padStart(2)}/${String(rows.length).padStart(2)}`);
  }
  console.log('门槛：');
  for (const gate of metrics.gates) {
    const value = gate.value === null ? '—' : (gate.key.includes('rate') ? pct(gate.value) : String(gate.value));
    console.log(`  ${gate.label.padEnd(12)} ${value.padStart(9)}  门槛 ${gate.threshold.padEnd(8)} ${STATUS_LABEL[gate.status]}${gate.note ? `（${gate.note}）` : ''}`);
  }
  if (metrics.failed.length) {
    console.log('未通过用例：');
    for (const id of metrics.failed) {
      const result = payload.results.find((r) => r.id === id);
      console.log(`  - ${id}：${result ? result.failures.join('；') : '无结果'}`);
    }
  }
  console.log(`发布闸门：${metrics.release_gate === 'pass' ? '通过' : metrics.release_gate === 'blocked_manual_pending' ? '阻断（人工评分未完成）' : '阻断（机械门槛失败）'}`);
}

function renderMarkdown(payload) {
  const { cases, results, metrics, dataset_sha256, generated_at } = payload;
  const lines = [];
  lines.push('# Reflect 评测报告（S4）');
  lines.push('');
  lines.push(`- 生成时间：${generated_at}（北京时间）`);
  lines.push(`- 数据集：\`specs/evals/reflect/*.jsonl\`，${metrics.total} 条，sha256 \`${dataset_sha256}\``);
  lines.push('- 模型：scripted（用例脚本驱动，不调用真实模型）');
  lines.push(`- 人工评分：已录入 ${metrics.manual_samples} 条${metrics.manual_score === null ? '（无可用均分）' : `，均分 ${metrics.manual_score}`}；不足 10 条不判定，绝不用脚本分冒充人工分。`);
  lines.push('- 口径：只验证服务端契约（引用白名单 / 无证据拒答 / 冲突并列 / 预算 / stale / 租户隔离）；人工评分与真实模型延迟不在本报告覆盖范围。');
  lines.push('');
  lines.push('## 分类通过情况');
  lines.push('');
  lines.push('| 类别 | 通过/总数 |');
  lines.push('|---|---:|');
  for (const category of CATEGORY_ORDER) {
    const rows = cases.filter((c) => c.category === category);
    const passed = rows.filter((c) => metrics.failed.indexOf(c.id) < 0).length;
    lines.push(`| ${category} | ${passed}/${rows.length} |`);
  }
  lines.push('');
  lines.push('## 门槛');
  lines.push('');
  lines.push('| 指标 | 实测 | 门槛 | 结论 |');
  lines.push('|---|---:|---|---|');
  for (const gate of metrics.gates) {
    const value = gate.value === null ? '—' : (gate.key.includes('rate') ? pct(gate.value) : String(gate.value));
    lines.push(`| ${gate.label} | ${value} | ${gate.threshold} | ${STATUS_LABEL[gate.status]}${gate.note ? `<br>${gate.note}` : ''} |`);
  }
  lines.push('');
  lines.push(`**发布闸门：${metrics.release_gate === 'pass' ? '通过' : metrics.release_gate === 'blocked_manual_pending' ? '阻断 —— 人工评分未完成' : '阻断 —— 机械门槛失败'}**`);
  lines.push('');
  if (metrics.failed.length) {
    lines.push('## 未通过用例');
    lines.push('');
    lines.push('| 用例 | 期望 | 实际 | 原因 |');
    lines.push('|---|---|---|---|');
    for (const id of metrics.failed) {
      const r = results.find((x) => x.id === id);
      lines.push(`| ${id} | ${r?.expected ?? '—'} | ${r?.actual ?? '—'} | ${(r?.failures ?? ['无结果']).join('；')} |`);
    }
    lines.push('');
  }
  lines.push('## 用例明细');
  lines.push('');
  lines.push('| 用例 | 类别 | 结论 | 证据 | 冲突 |');
  lines.push('|---|---|---|---:|---:|');
  for (const r of results) {
    lines.push(`| ${r.id} | ${r.category} | ${r.passed ? '通过' : '失败'} | ${r.evidence_refs.length} | ${r.conflict_topics.length} |`);
  }
  lines.push('');
  return lines.join('\n');
}

function loadCompare(path) {
  if (!existsSync(path)) throw new Error(`--compare 文件不存在：${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

function diffCompare(previous, current) {
  const prevMap = new Map((previous.results ?? []).map((r) => [r.id, r.passed]));
  const changes = [];
  for (const r of current.results) {
    if (!prevMap.has(r.id)) changes.push({ id: r.id, change: '新增' });
    else if (prevMap.get(r.id) !== r.passed) changes.push({ id: r.id, change: r.passed ? '修复' : '回归' });
  }
  for (const id of prevMap.keys()) {
    if (!current.results.some((r) => r.id === id)) changes.push({ id, change: '移除' });
  }
  return changes;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { cases, sha256 } = loadDataset(args.dir);
  if (args.template) {
    writeManualTemplate(cases, args.template);
    return;
  }
  const manual = args.manual ? loadManual(args.manual) : undefined;
  const { results, metrics } = await runReflectEval(cases, manual);
  const payload = {
    generated_at: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace('T', ' '),
    provider_mode: 'scripted',
    dataset_sha256: sha256,
    cases,
    results,
    metrics,
    manual: manual ?? null,
  };
  if (args.compare) {
    const changes = diffCompare(loadCompare(args.compare), payload);
    payload.compare = changes;
  }
  if (args.write) {
    mkdirSync(args.out, { recursive: true });
    const stamp = todayStamp();
    const jsonPath = join(args.out, `reflect-eval-${stamp}.json`);
    const mdPath = join(args.out, `reflect-eval-${stamp}.md`);
    writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    writeFileSync(mdPath, `${renderMarkdown(payload)}\n`, 'utf8');
    if (!args.json) console.log(`已存档：${jsonPath}\n已存档：${mdPath}`);
  }
  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    printHuman(payload);
    if (payload.compare) {
      console.log('与上一份报告对比：');
      if (!payload.compare.length) console.log('  无变化');
      for (const c of payload.compare) console.log(`  ${c.id}：${c.change}`);
    }
  }
  process.exitCode = metrics.mechanical_pass ? 0 : 1;
}

main().catch((error) => {
  console.error(`[reflect-eval] ${error.message}`);
  process.exitCode = 2;
});
