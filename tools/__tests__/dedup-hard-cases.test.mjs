// OPT-3 难例集聚合单测（node --test）：分带边界、确定性、隐私、坏埋点不猜测。
// 用合成 fixture，绝不读真账本（真账本的端到端核对由 npm run eval:dedup-cases + SQL 对照完成）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertPrivacySafeOutDir, bandOf, buildRecord, extractEval, histogram05,
  isValidEval, recordsToLines, summarizeCases, thresholdSweep, DIM_KEYS,
} from '../dedup-hard-cases.mjs';

const ev = (over = {}) => ({
  schema_v: 1, layer: 'L3',
  dims: { vec: 0.5, kw: 0.4, entity: 0.3, struct: 0.6, llm: 0.5 },
  score: 0.512, threshold: 0.62, merged: false,
  ...over,
});

test('AC-OPT3-2 分带边界：0.45→ambiguous / 0.60→near_threshold（阈值≈0.62）/ 0.85→high', () => {
  assert.equal(bandOf(0.45, 0.62), 'ambiguous');   // 左端含
  assert.equal(bandOf(0.599, 0.62), 'ambiguous');  // 右端不含
  assert.equal(bandOf(0.60, 0.62), 'near_threshold');
  assert.equal(bandOf(0.85, 0.62), 'high');        // high 优先于 near_threshold
  assert.equal(bandOf(1.0, 0.62), 'high');
  assert.equal(bandOf(0.7, 0.62), 'other');
  assert.equal(bandOf(0.3, 0.62), 'other');
  assert.equal(bandOf(Number.NaN, 0.62), null);
  assert.equal(bandOf(0.5, Number.NaN), null);
});

test('阈值抖动带随 threshold 平移：阈值 0.75 时 0.72 落 near_threshold', () => {
  assert.equal(bandOf(0.72, 0.75), 'near_threshold');
  assert.equal(bandOf(0.72, 0.62), 'other');
});

test('AC-OPT3-1 确定性：同一 fixture 两次聚合逐字节一致（乱序输入也一致）', () => {
  const mk = (i) => buildRecord(ev({ score: 0.4 + (i % 7) * 0.05 }), `mem_${(i * 37) % 11}`, 1700000000000 + ((i * 53) % 9) * 1000);
  const input = Array.from({ length: 40 }, (_, i) => mk(i));
  const a = recordsToLines(input.map((r) => ({ ...r })));
  const b = recordsToLines([...input].reverse().map((r) => ({ ...r })));
  assert.equal(a, b);
  const s1 = summarizeCases({ records: input, scores: input.map((r) => r.score), counts: { write_records: 40, with_eval: 40, invalid: 0, no_eval: 0 }, bandsSelected: ['ambiguous', 'high', 'near_threshold'] });
  const s2 = summarizeCases({ records: [...input].reverse(), scores: [...input].reverse().map((r) => r.score), counts: { write_records: 40, with_eval: 40, invalid: 0, no_eval: 0 }, bandsSelected: ['ambiguous', 'high', 'near_threshold'] });
  assert.equal(JSON.stringify(s1), JSON.stringify(s2));
});

test('AC-OPT3-1 排序：按 (ts, mem_id)，ts 空排最后', () => {
  const rec = (ts, id) => ({ schema_v: 1, mem_id: id, layer: 'L2', score: 0.5, threshold: 0.62, merged: false, dims: {}, band: 'ambiguous', ts });
  const lines = recordsToLines([rec(3, 'b'), rec(1, 'z'), rec(1, 'a'), rec(null, 'q')]);
  const ids = lines.trim().split('\n').map((l) => JSON.parse(l).mem_id);
  assert.deepEqual(ids, ['a', 'z', 'b', 'q']);
});

test('AC-OPT3-3 隐私：默认记录只有结构字段，绝无正文/标题/路径', () => {
  const r = buildRecord(ev(), 'mem_x', 1);
  assert.deepEqual(Object.keys(r), ['schema_v', 'mem_id', 'layer', 'score', 'threshold', 'merged', 'dims', 'band', 'ts']);
  const text = JSON.stringify(r);
  for (const banned of ['content', 'excerpt', 'title', 'path', '正文']) {
    assert.ok(!text.includes(banned), `不得出现 ${banned}`);
  }
  assert.deepEqual(Object.keys(r.dims), DIM_KEYS.filter((k) => k && true).filter((k) => ['vec', 'kw', 'entity', 'struct', 'llm'].includes(k)));
});

test('AC-OPT3-3 隐私闸：--with-excerpt 输出目录必须在 .local/ 下', () => {
  assert.doesNotThrow(() => assertPrivacySafeOutDir('.local/dedup-hard-cases'));
  assert.throws(() => assertPrivacySafeOutDir('specs/reports'), /\.local/);
  assert.throws(() => assertPrivacySafeOutDir('tools/out'), /\.local/);
});

test('AC-OPT3-4 坏埋点：缺字段/类型不符 → invalid，不崩溃不猜测', () => {
  assert.equal(isValidEval(ev()), true);
  assert.equal(isValidEval(null), false);
  assert.equal(isValidEval({ score: 'x', threshold: 0.62, merged: false, layer: 'L2' }), false);
  assert.equal(isValidEval(ev({ merged: 'yes' })), false);
  assert.equal(isValidEval(ev({ threshold: undefined })), false);
  assert.equal(isValidEval(ev({ layer: '' })), false);
  // extractEval：detail.dedup_eval=null → 无埋点（no_eval），绝不按 0 分计入（M-OPT3-4 反向断言）
  const noEval = extractEval({ action: 'write', ts: 1, detail: { mem_id: 'm1', dedup_eval: null } });
  assert.equal(noEval.eval, null);
  const missing = extractEval({ action: 'write', ts: 1, detail: { mem_id: 'm1' } });
  assert.equal(missing.eval, null);
});

test('摘要：band 计数 / 0.05 直方图 / merged 比例 / 按层 / 阈值扫描', () => {
  const recs = [
    buildRecord(ev({ score: 0.5, layer: 'L2' }), 'a', 1),
    buildRecord(ev({ score: 0.52, layer: 'L2' }), 'b', 2),
    buildRecord(ev({ score: 0.58, layer: 'L3', merged: true }), 'c', 3),
    buildRecord(ev({ score: 0.63, layer: 'L3', merged: true }), 'd', 4),
    buildRecord(ev({ score: 0.9, layer: 'L4', merged: true }), 'e', 5),
    buildRecord(ev({ score: 0.85, layer: 'L4', merged: true }), 'f', 6),
  ];
  const s = summarizeCases({ records: recs, scores: recs.map((r) => r.score), counts: { write_records: 10, with_eval: 6, invalid: 0, no_eval: 4 }, bandsSelected: ['ambiguous', 'high', 'near_threshold'] });
  assert.equal(s.emitted, 6);
  assert.equal(s.band_counts.ambiguous, 3);   // 0.50 / 0.52 / 0.58
  assert.equal(s.band_counts.high, 2);        // 0.90 / 0.85
  assert.equal(s.band_counts.near_threshold, 1); // 0.63（0.62±0.05）
  assert.equal(s.merged.true, 4);
  assert.equal(s.merged.ratio, Math.round((4 / 6) * 10000) / 10000);
  assert.deepEqual(s.by_layer, [{ layer: 'L2', n: 2 }, { layer: 'L3', n: 2 }, { layer: 'L4', n: 2 }]);
  const b050 = s.score_histogram_05.find((b) => b.label === '0.50-0.55');
  assert.equal(b050.count, 2);                // 0.50 / 0.52（0.58 落 0.55-0.60）
  const b085 = s.score_histogram_05.find((b) => b.label === '0.85-0.90');
  assert.equal(b085.count, 1);                // 0.85（0.90 落 0.90-0.95；顶 bins 含 1.0）
  // 阈值扫描：score>=t 的条数，手算对照
  assert.deepEqual(s.threshold_sweep.map((x) => x.t), [0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85]);
  assert.deepEqual(s.threshold_sweep.map((x) => x.merged_if), [6, 6, 6, 6, 4, 3, 2, 2, 2, 2, 2]);
  // 手算对照：scores=[0.50,0.52,0.58,0.63,0.85,0.90]
  //   t=0.35~0.50：全 6 条 ≥t；t=0.55：0.58/0.63/0.85/0.90=4；t=0.60：0.63/0.85/0.90=3；t≥0.65：0.85/0.90=2
});

test('thresholdSweep / histogram05：空输入返回全 0 结构，不崩溃', () => {
  assert.deepEqual(thresholdSweep([]).map((x) => x.merged_if), Array(11).fill(0));
  assert.equal(histogram05([]).reduce((acc, b) => acc + b.count, 0), 0);
  assert.equal(histogram05([]).length, 20);
});
