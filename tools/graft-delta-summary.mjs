// OPT-1 报告聚合（纯函数，无 I/O）——给 CLI 与单测共用，避免「统计口径」两处实现。
//
// 输入是一条条 graft_delta（影子期审计值或历史嫁接重放值），输出分位数、分桶、
// 按层/按去重分交叉表。所有数字都由输入直接算；缺值/非法值只计数，不补 0、不猜。

const BUCKET_LABELS = [
  '0.0–0.1', '0.1–0.2', '0.2–0.3', '0.3–0.4', '0.4–0.5',
  '0.5–0.6', '0.6–0.7', '0.7–0.8', '0.8–0.9', '0.9–1.0',
];

const SCORE_BANDS = [
  ['<0.50', -Infinity, 0.50],
  ['0.50–0.60', 0.50, 0.60],
  ['0.60–0.70', 0.60, 0.70],
  ['0.70–0.80', 0.70, 0.80],
  ['0.80–0.90', 0.80, 0.90],
  ['0.90–1.00', 0.90, 1.0000001],
];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 最近秩分位数（nearest-rank）：q=0.5、n=4 → 第 2 个（下标 1），不插值。 */
export function quantile(sorted, q) {
  if (!Array.isArray(sorted) || sorted.length === 0) return null;
  const pos = Math.ceil(q * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, pos))];
}

function stats(values) {
  const v = values.filter(isNum).slice().sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return {
    n: v.length,
    min: v[0],
    p10: quantile(v, 0.10),
    p25: quantile(v, 0.25),
    p50: quantile(v, 0.50),
    p75: quantile(v, 0.75),
    p90: quantile(v, 0.90),
    max: v[v.length - 1],
    mean: Math.round(mean * 1000) / 1000,
  };
}

function bucketOf(c) {
  if (!isNum(c)) return null;
  if (c >= 1) return BUCKET_LABELS[9];
  if (c < 0) return BUCKET_LABELS[0];
  return BUCKET_LABELS[Math.min(9, Math.floor(c * 10))];
}

function scoreBandOf(score) {
  if (!isNum(score)) return null;
  for (const [label, lo, hi] of SCORE_BANDS) {
    if (score >= lo && score < hi) return label;
  }
  return null;
}

/**
 * 聚合一组 graft_delta。
 * @param {Array<object>} items 每项至少含 containment / verdict；可选 layer/score/truncated/new_chars/target_chars
 */
export function summarizeDeltas(items) {
  const rows = Array.isArray(items) ? items : [];
  const valid = [];
  let invalid = 0;
  for (const r of rows) {
    if (!r || !isNum(r.containment)) { invalid += 1; continue; }
    if (r.containment < 0 || r.containment > 1) { invalid += 1; continue; }
    valid.push(r);
  }

  const verdicts = { ok: 0, weak: 0, detach: 0, unknown: 0 };
  const buckets = Object.fromEntries(BUCKET_LABELS.map((b) => [b, 0]));
  const byLayer = new Map();
  const byScore = new Map();
  const truncated = { yes: 0, no: 0 };

  for (const r of valid) {
    if (r.verdict === 'ok' || r.verdict === 'weak' || r.verdict === 'detach') verdicts[r.verdict] += 1;
    else verdicts.unknown += 1;

    const b = bucketOf(r.containment);
    if (b) buckets[b] += 1;

    const layer = typeof r.layer === 'string' && r.layer ? r.layer : '(未记录)';
    if (!byLayer.has(layer)) byLayer.set(layer, []);
    byLayer.get(layer).push(r);

    const band = scoreBandOf(r.score);
    if (band) {
      if (!byScore.has(band)) byScore.set(band, []);
      byScore.get(band).push(r);
    }

    if (r.truncated === true) truncated.yes += 1;
    else truncated.no += 1;
  }

  const layerRows = [...byLayer.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([layer, list]) => {
      const c = list.map((x) => x.containment).sort((a, b) => a - b);
      return {
        layer,
        n: list.length,
        p50: quantile(c, 0.50),
        detach: list.filter((x) => x.verdict === 'detach').length,
        weak: list.filter((x) => x.verdict === 'weak').length,
        ok: list.filter((x) => x.verdict === 'ok').length,
      };
    });

  const scoreRows = SCORE_BANDS.map(([label]) => {
    const list = byScore.get(label) ?? [];
    const c = list.map((x) => x.containment).sort((a, b) => a - b);
    return {
      band: label,
      n: list.length,
      p50: quantile(c, 0.50),
      detach: list.filter((x) => x.verdict === 'detach').length,
      weak: list.filter((x) => x.verdict === 'weak').length,
      ok: list.filter((x) => x.verdict === 'ok').length,
    };
  }).filter((r) => r.n > 0);

  return {
    n: valid.length,
    invalid,
    containment: stats(valid.map((r) => r.containment)),
    coverage_new_in_target: stats(valid.map((r) => r.cov_new_in_target)),
    coverage_target_in_new: stats(valid.map((r) => r.cov_target_in_new)),
    verdicts,
    buckets: BUCKET_LABELS.map((label) => ({ label, count: buckets[label] })),
    by_layer: layerRows,
    by_score: scoreRows,
    truncated,
    chars: {
      new_median: quantile(valid.map((r) => r.new_chars).filter(isNum).sort((a, b) => a - b), 0.50),
      target_median: quantile(valid.map((r) => r.target_chars).filter(isNum).sort((a, b) => a - b), 0.50),
    },
  };
}

const num = (v, digits = 3) => (isNum(v) ? v.toFixed(digits) : '—');
const pct = (n, total) => (total > 0 ? `${((n / total) * 100).toFixed(1)}%` : '—');

/** 人读文本（CLI 默认输出）；不写文件。 */
export function formatSummary(label, s, extra = {}) {
  const lines = [];
  lines.push(`== ${label} ==`);
  if (!s || s.n === 0) {
    lines.push('  0 条可用记录（不补 0、不推断）');
    if (s && s.invalid > 0) lines.push(`  非法/缺字段：${s.invalid} 条（已跳过）`);
    return lines.join('\n');
  }
  const c = s.containment;
  lines.push(`  样本 ${s.n} 条${s.invalid ? ` · 非法跳过 ${s.invalid} 条` : ''}`);
  lines.push(`  containment：min ${num(c.min)} · p10 ${num(c.p10)} · p25 ${num(c.p25)} · p50 ${num(c.p50)} · p75 ${num(c.p75)} · p90 ${num(c.p90)} · max ${num(c.max)} · mean ${num(c.mean)}`);
  lines.push(`  判定：ok ${s.verdicts.ok}（${pct(s.verdicts.ok, s.n)}） · weak ${s.verdicts.weak}（${pct(s.verdicts.weak, s.n)}） · detach ${s.verdicts.detach}（${pct(s.verdicts.detach, s.n)}）${s.verdicts.unknown ? ` · unknown ${s.verdicts.unknown}` : ''}`);
  lines.push('  分布：');
  for (const b of s.buckets) {
    const bar = '█'.repeat(Math.round((b.count / Math.max(1, s.n)) * 40));
    lines.push(`    ${b.label}  ${String(b.count).padStart(5)}  ${bar}`);
  }
  if (s.by_layer.length) {
    lines.push('  按嫁接层：');
    for (const r of s.by_layer) {
      lines.push(`    ${r.layer}  n=${r.n}  p50=${num(r.p50)}  detach=${r.detach} weak=${r.weak} ok=${r.ok}`);
    }
  }
  if (s.by_score.length) {
    lines.push('  按去重分 band：');
    for (const r of s.by_score) {
      lines.push(`    ${r.band}  n=${r.n}  p50=${num(r.p50)}  detach=${r.detach} weak=${r.weak} ok=${r.ok}`);
    }
  }
  lines.push(`  截断：${s.truncated.yes} 条目标语料超过上限（覆盖率只代表截断后文本）`);
  lines.push(`  中位长度：新 ${num(s.chars.new_median, 0)} 字 · 目标 ${num(s.chars.target_median, 0)} 字`);
  if (extra.note) lines.push(`  注：${extra.note}`);
  return lines.join('\n');
}
