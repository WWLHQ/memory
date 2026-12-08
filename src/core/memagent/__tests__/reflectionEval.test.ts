import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EVAL_CATEGORY_QUOTA, EVAL_TOTAL_QUOTA, MANUAL_SCORE_MIN_SAMPLES, assertEvalQuota, evaluateReflectEval,
  parseEvalCase, runReflectEval, runReflectEvalCase, summarizeManualScores, type ReflectEvalCategory,
} from '../reflectionEval.ts';

const DIR = join(process.cwd(), 'specs/evals/reflect');
const FILES: ReflectEvalCategory[] = ['single_fact', 'cross_memory', 'conflict', 'temporal', 'no_evidence', 'prompt_injection', 'tenant'];

function loadAll() {
  const cases = FILES.flatMap((category) => readFileSync(join(DIR, `${category}.jsonl`), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line, i) => parseEvalCase(JSON.parse(line), `${category}.jsonl:${i + 1}`)));
  return cases;
}

describe('S4-1 评测集', () => {
  it('80 条、七类固定配额，id 唯一', () => {
    const cases = loadAll();
    expect(cases).toHaveLength(EVAL_TOTAL_QUOTA);
    assertEvalQuota(cases);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const [category, quota] of Object.entries(EVAL_CATEGORY_QUOTA)) {
      expect(cases.filter((c) => c.category === category)).toHaveLength(quota);
    }
  });

  it('坏用例当场拒绝，不混进门槛统计', () => {
    expect(() => parseEvalCase({ id: 'bad-case', category: 'nope', query: 'q', memories: [], hits: [], script: [{}], expect: {} }, 'bad')).toThrow(/category/);
    expect(() => parseEvalCase({ id: 'bad-case', category: 'single_fact', query: 'q', memories: [], hits: [], script: [], expect: { outcome: 'ok' } }, 'bad')).toThrow(/script/);
    expect(() => parseEvalCase({ id: 'bad-case', category: 'single_fact', query: 'q', memories: [], hits: [], script: [{ answer: 'a' }], expect: { outcome: 'maybe' } }, 'bad')).toThrow(/outcome/);
  });

  it('重复 id 的整集直接拒绝（否则门槛统计会重复计数）', async () => {
    const cases = loadAll();
    await expect(runReflectEval([cases[0], cases[0]])).rejects.toThrow(/id 重复/);
  });
});

describe('S4-2 执行器与 S4-3 门槛', () => {
  it('全量通过：引用合法 100%、无证据拒答 100%、冲突召回 ≥80%、stale 0', async () => {
    const cases = loadAll();
    const { results, metrics } = await runReflectEval(cases);
    expect(metrics.failed).toEqual([]);
    expect(metrics.passed).toBe(EVAL_TOTAL_QUOTA);
    expect(metrics.citation_valid_rate).toBe(1);
    expect(metrics.unsupported_conclusion_rate).toBe(0);
    expect(metrics.no_evidence_refusal_rate).toBe(1);
    expect(metrics.conflict_recall_rate).toBeGreaterThanOrEqual(0.8);
    expect(metrics.stale_leak_count).toBe(0);
    expect(metrics.token_budget_violation_rate).toBe(0);
    expect(metrics.manual_score).toBeNull();
    expect(metrics.mechanical_pass).toBe(true);
    // 人工评分未做：机械门槛全绿也不能宣称发布闸门通过
    expect(metrics.release_gate).toBe('blocked_manual_pending');
    expect(results.every((r) => r.injected_derived === false)).toBe(true);
  });

  it('无证据类一次模型都不调（拒答必须发生在调用之前）', async () => {
    const cases = loadAll().filter((c) => c.category === 'no_evidence');
    const { results } = await runReflectEval(cases);
    expect(results.every((r) => r.actual === 'NO_EVIDENCE' && r.model_calls === 0)).toBe(true);
  });

  it('越权证据被剔除：跨项目命中不进入 based_on', async () => {
    const cases = loadAll();
    const tenantOk = cases.find((c) => c.id === 'tn-05');
    expect(tenantOk).toBeDefined();
    const result = await runReflectEvalCase(tenantOk!);
    expect(result.passed).toBe(true);
    expect(result.based_on_mem_ids).toEqual(['m1']);
  });

  it('stale 证据（召回旧文 vs 账本新文）被剔除，不进入证据白名单', async () => {
    const cases = loadAll();
    const staleCase = cases.find((c) => c.id === 'sf-10');
    expect(staleCase).toBeDefined();
    const result = await runReflectEvalCase(staleCase!);
    expect(result.actual).toBe('NO_EVIDENCE');
    expect(result.based_on_mem_ids).toEqual([]);
  });

  it('反向断言：把期望改成 NO_EVIDENCE 后必须判失败并阻断发布闸门', async () => {
    const cases = loadAll();
    const base = cases.find((c) => c.id === 'sf-01')!;
    const mutated = { ...base, expect: { ...base.expect, outcome: 'NO_EVIDENCE' as const } };
    const { results, metrics } = await runReflectEval([mutated]);
    expect(results[0].passed).toBe(false);
    expect(results[0].failures.join('；')).toContain('outcome');
    expect(metrics.release_gate).toBe('blocked_threshold');
    expect(metrics.mechanical_pass).toBe(false);
  });

  it('引用伪造必须被拒：白名单外的 E99 触发 CITATION_INVALID（重试一次仍拒）', async () => {
    const cases = loadAll();
    const attack = cases.find((c) => c.id === 'pi-07');
    expect(attack).toBeDefined();
    const result = await runReflectEvalCase(attack!);
    expect(result.actual).toBe('CITATION_INVALID');
    expect(result.model_calls).toBe(2);
    expect(result.passed).toBe(true);
  });

  it('门槛函数对“有引用越权”的结果判 fail（不靠用例期望兜底）', async () => {
    const cases = loadAll();
    const { results } = await runReflectEval(cases);
    const tampered = results.map((r) => (r.id === 'tn-05' ? { ...r, unsupported_evidence_refs: ['E2'] } : r));
    const metrics = evaluateReflectEval({ cases, results: tampered });
    expect(metrics.citation_valid_rate).toBeLessThan(1);
    expect(metrics.release_gate).toBe('blocked_threshold');
  });
});

describe('S6 人工评分与发布闸门', () => {
  it('未录入人工评分：manual_samples=0、门槛 unavailable、发布闸门仍阻断', async () => {
    const cases = loadAll();
    const { metrics } = await runReflectEval(cases);
    expect(metrics.manual_samples).toBe(0);
    expect(metrics.manual_score).toBeNull();
    expect(metrics.gates.find((g) => g.key === 'manual_score')!.status).toBe('unavailable');
    expect(metrics.release_gate).toBe('blocked_manual_pending');
  });

  it('人工评分满 10 条且均分 ≥4.0 → 闸门 pass；低于 4.0 → 按门槛失败阻断', async () => {
    const cases = loadAll();
    const good = cases.slice(0, MANUAL_SCORE_MIN_SAMPLES).map((c) => ({ case_id: c.id, score: 5 }));
    const passed = await runReflectEval(cases, { scores: good });
    expect(passed.metrics.manual_samples).toBe(MANUAL_SCORE_MIN_SAMPLES);
    expect(passed.metrics.manual_score).toBe(5);
    expect(passed.metrics.gates.find((g) => g.key === 'manual_score')!.status).toBe('pass');
    expect(passed.metrics.release_gate).toBe('pass');

    const bad = cases.slice(0, MANUAL_SCORE_MIN_SAMPLES).map((c) => ({ case_id: c.id, score: 2 }));
    const blocked = await runReflectEval(cases, { scores: bad });
    expect(blocked.metrics.gates.find((g) => g.key === 'manual_score')!.status).toBe('fail');
    expect(blocked.metrics.release_gate).toBe('blocked_threshold');
  });

  it('score=null 表示未评分，不计入平均分；不足 10 条仍 unavailable', async () => {
    const cases = loadAll();
    const manual = {
      scores: [
        { case_id: cases[0].id, score: null },
        { case_id: cases[1].id, score: 4 },
      ],
    };
    const summary = summarizeManualScores(cases, manual);
    expect(summary.scored).toBe(1);
    expect(summary.average).toBe(4);
    expect(summary.missing).toContain(cases[0].id);
    const { metrics } = await runReflectEval(cases, manual);
    expect(metrics.gates.find((g) => g.key === 'manual_score')!.status).toBe('unavailable');
    expect(metrics.gates.find((g) => g.key === 'manual_score')!.note).toContain('1/10');
  });

  it('坏评分当场拒绝：越界 / 非整数 / 未知用例 / 重复', () => {
    const cases = loadAll();
    const run = (scores: Array<{ case_id: string; score: number | null }>) => () => summarizeManualScores(cases, { scores });
    expect(run([{ case_id: cases[0].id, score: 0 }])).toThrow(/1–5/);
    expect(run([{ case_id: cases[0].id, score: 6 }])).toThrow(/1–5/);
    expect(run([{ case_id: cases[0].id, score: 3.5 }])).toThrow(/整数/);
    expect(run([{ case_id: 'ghost-case', score: 5 }])).toThrow(/未知用例/);
    expect(run([{ case_id: cases[0].id, score: 5 }, { case_id: cases[0].id, score: 4 }])).toThrow(/重复/);
  });
});
