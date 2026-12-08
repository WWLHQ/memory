// OPT-1 报告聚合单测（node --test）：分位、分桶、按层/按分交叉表、非法值不补 0。
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSummary, quantile, summarizeDeltas } from '../graft-delta-summary.mjs';

test('quantile 用最近秩，不插值', () => {
  const v = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
  assert.equal(quantile(v, 0.5), 0.5);
  assert.equal(quantile(v, 0.9), 0.9);
  assert.equal(quantile(v, 0), 0.1);
  assert.equal(quantile([], 0.5), null);
});

test('summarizeDeltas：分位/判定/分桶/交叉表都由输入直接算', () => {
  const items = [
    { containment: 0.1, cov_new_in_target: 0.1, cov_target_in_new: 0.2, verdict: 'detach', layer: 'L2', score: 0.91, new_chars: 10, target_chars: 100 },
    { containment: 0.5, cov_new_in_target: 0.5, cov_target_in_new: 0.5, verdict: 'weak', layer: 'L2', score: 0.72, new_chars: 20, target_chars: 40 },
    { containment: 0.9, cov_new_in_target: 1, cov_target_in_new: 0.9, verdict: 'ok', layer: 'L3', score: 0.55, new_chars: 30, target_chars: 33 },
    { containment: 0.7, cov_new_in_target: 0.7, cov_target_in_new: 0.7, verdict: 'ok', layer: 'L3', score: 0.95, new_chars: 7, target_chars: 10, truncated: true },
    { containment: Number.NaN, verdict: 'ok', layer: 'L4' }, // 非法：只计数
  ];
  const s = summarizeDeltas(items);
  assert.equal(s.n, 4);
  assert.equal(s.invalid, 1);
  assert.equal(s.verdicts.detach, 1);
  assert.equal(s.verdicts.weak, 1);
  assert.equal(s.verdicts.ok, 2);
  assert.equal(s.containment.min, 0.1);
  assert.equal(s.containment.max, 0.9);
  assert.equal(s.containment.p50, 0.5);
  assert.equal(s.buckets.find((b) => b.label === '0.1–0.2').count, 1);
  assert.equal(s.buckets.find((b) => b.label === '0.5–0.6').count, 1);
  assert.equal(s.by_layer.find((r) => r.layer === 'L3').n, 2);
  assert.equal(s.by_layer.find((r) => r.layer === 'L3').ok, 2);
  assert.equal(s.by_score.find((r) => r.band === '0.90–1.00').n, 2);
  assert.equal(s.truncated.yes, 1);
  assert.equal(s.chars.new_median, 10); // [7,10,20,30] 最近秩 → 第 2 个
});

test('空输入不补 0，formatSummary 明确写 0 条', () => {
  const s = summarizeDeltas([]);
  assert.equal(s.n, 0);
  assert.equal(s.containment, null);
  const text = formatSummary('影子观测', s);
  assert.match(text, /0 条可用记录/);
  assert.doesNotMatch(text, /containment：min 0/);
});

test('同一输入两次聚合完全一致（确定性）', () => {
  const items = [
    { containment: 0.33, verdict: 'detach', layer: 'L2', score: 0.8 },
    { containment: 0.66, verdict: 'ok', layer: 'L2', score: 0.8 },
  ];
  assert.deepEqual(summarizeDeltas(items), summarizeDeltas(items));
});
