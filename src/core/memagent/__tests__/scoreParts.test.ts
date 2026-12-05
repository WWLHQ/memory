// M1-1：打分拆分（scoreParts / scoreFromParts / scoreMemory）逐位不变验证。
// 关键不变量：拆分后 scoreMemory 必须与旧实现逐位相同（含 pinned +0.15、钳制下限、千分位取整）。
import { describe, expect, it } from 'vitest';
import {
  scoreMemory, scoreParts, scoreFromParts, SCORE_WEIGHTS,
} from '../forgetting.ts';
import { DEFAULT_SCORE_SHAPE, LEGACY_SCORE_SHAPE } from '../../../shared/growthConfig.ts';
import type { Memory } from '../types.ts';

const DAY = 24 * 3600 * 1000;
const now = Date.now();
const OLD = 30 * DAY; // 30 天前，配合 insight 半衰期 30 天 → freshness 恰为 0.5

function mkMem(p: Partial<Memory> & { category: Memory['category'] }): Memory {
  return {
    mem_id: 'mem_x', content: 'x', layer: 'L1', decay_class: 'warm',
    created_at: now - OLD, ...p,
  } as Memory;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** 2026-12-05 形状公式的手算镜像：rel^(1+κ·boost) × ((1-δ) + δ·线性加权和) + pinned */
function manualScore(rel: number, p: { f: number; imp: number; conf: number; boost: number },
  w: typeof SCORE_WEIGHTS, shape = DEFAULT_SCORE_SHAPE, pinned = false): number {
  const lin = w.w_f * p.f + w.w_i * p.imp + w.w_c * p.conf + w.w_a * p.boost;
  const coef = 1 - shape.gate_delta + shape.gate_delta * lin;
  const base = shape.rel_exp_boost > 0 && p.boost > 0
    ? Math.pow(Math.max(0, Math.min(1, rel)), 1 + shape.rel_exp_boost * p.boost) : rel;
  return round3(base * coef + (pinned ? 0.15 : 0));
}

describe('scoreParts（M1-1）', () => {
  it('四分量钳制符合 17.5 下限', () => {
    const m = mkMem({ category: 'insight', importance: 0, confidence: 0.01, access_count: 100 });
    const p = scoreParts(m, now);
    expect(p.f).toBeCloseTo(0.5, 6);
    expect(p.imp).toBe(0.1); // CLAMP.importance
    expect(p.conf).toBe(0.05); // CLAMP.confidence
    expect(p.boost).toBe(1); // min(1, 100/10)
  });

  it('缺字段回退默认 0.5，access_count 缺省 boost=0', () => {
    const m = mkMem({ category: 'insight' });
    const p = scoreParts(m, now);
    expect(p.imp).toBe(0.5);
    expect(p.conf).toBe(0.5);
    expect(p.boost).toBe(0);
  });
});

/**
 * 2026-12-05 产品语义：元数据从「乘性主权重」降为「±δ 微调」。
 * 这三条钉住降级后的真实边界——置信度从 0.1 到 0.9（八倍差）在默认形状下只值 0.1×0.15×rel，
 * 参数页文案必须按这个口径写，不能再承诺「重要性/时间衰减能改写排序」。
 */
describe('打分形状 score_shape（2026-12-05 产品语义）', () => {
  const parts = { f: 0.8, imp: 0.8, conf: 0.8, boost: 0.8 };
  const rel = 0.9;

  it('默认形状 κ=0：rel 不被 boost 放大（分数 = rel × 门控系数，可手算）', () => {
    const p = { f: 0.8, imp: 0.8, conf: 0.8, boost: 1 };
    const lin = 0.35 * 0.8 + 0.30 * 0.8 + 0.15 * 0.8 + 0.20 * 1; // 0.84
    const coef = 0.90 + 0.10 * lin;                               // 0.984
    expect(scoreFromParts(0.5, p, SCORE_WEIGHTS, false)).toBe(round3(0.5 * coef));
    // 若 κ 默认值被改回 0.20，rel=0.5 会被抬成 0.5^1.2=0.435 → 0.428，这条立即红。
    expect(scoreFromParts(0.5, p, SCORE_WEIGHTS, false)).toBe(0.492);
  });

  it('δ=0：元数据完全退出排序（分数只由 rel 与 κ 指数决定）', () => {
    const shape = { gate_delta: 0, rel_exp_boost: 0 };
    const low = scoreFromParts(rel, { ...parts, conf: 0.05 }, SCORE_WEIGHTS, false, shape);
    const high = scoreFromParts(rel, { ...parts, conf: 1 }, SCORE_WEIGHTS, false, shape);
    expect(low).toBe(high);
    expect(low).toBeCloseTo(rel, 3); // δ=0 且 κ=0 → 分数 = rel
  });

  it('δ=0.10：置信度 0.05→1 的差被压到旧口径的约 1/10', () => {
    const legacyLow = scoreFromParts(rel, { ...parts, conf: 0.05 }, SCORE_WEIGHTS, false, LEGACY_SCORE_SHAPE);
    const legacyHigh = scoreFromParts(rel, { ...parts, conf: 1 }, SCORE_WEIGHTS, false, LEGACY_SCORE_SHAPE);
    const newLow = scoreFromParts(rel, { ...parts, conf: 0.05 }, SCORE_WEIGHTS, false, DEFAULT_SCORE_SHAPE);
    const newHigh = scoreFromParts(rel, { ...parts, conf: 1 }, SCORE_WEIGHTS, false, DEFAULT_SCORE_SHAPE);
    const legacyGap = legacyHigh - legacyLow;
    const newGap = newHigh - newLow;
    expect(legacyGap).toBeGreaterThan(0);
    // 门控把差距压到 1/10（0.1±0.005 为千分位取整误差留量）
    expect(newGap / legacyGap).toBeGreaterThan(0.08);
    expect(newGap / legacyGap).toBeLessThan(0.12);
  });

  it('同一条目：auto 形状（门控）与 manual 形状（全幅）分数不同——两套口径确实并存', () => {
    const autoScore = scoreMemory(mkMem({ category: 'insight', importance: 0.95, confidence: 0.95 }), 0.8, now, SCORE_WEIGHTS, DEFAULT_SCORE_SHAPE);
    const manualScoreV = scoreMemory(mkMem({ category: 'insight', importance: 0.95, confidence: 0.95 }), 0.8, now, SCORE_WEIGHTS, LEGACY_SCORE_SHAPE);
    expect(autoScore).not.toBe(manualScoreV);
    // 门控把系数从 lin 拉向 1（本例 lin≈0.60 → 0.96），所以**分数绝对值升高但区分度变窄**；
    // 反过来说：审计里的 score 不能跨口径比较（旧 0.482 vs 新 0.768 是同一条目）。
    expect(autoScore).toBeGreaterThan(manualScoreV);
  });
});

describe('scoreFromParts / scoreMemory 逐位一致（M1-1）', () => {
  it('scoreMemory === scoreFromParts(scoreParts(...))（含 pinned / 缺字段 / 钳制边界）', () => {
    const cases: Memory[] = [
      mkMem({ category: 'insight', pinned: false }),
      mkMem({ category: 'insight', pinned: true }),
      mkMem({ category: 'fact', importance: 0, confidence: 0.01, access_count: 100, pinned: true }),
      mkMem({ category: 'context', created_at: now - 3 * DAY, pinned: false }), // 极新鲜
      mkMem({ category: 'pitfall', created_at: now - 400 * DAY, pinned: true }), // 极老
    ];
    for (const m of cases) {
      for (const rel of [0, 0.2, 0.7, 1]) {
        const a = scoreMemory(m, rel, now);
        const b = scoreFromParts(rel, scoreParts(m, now), SCORE_WEIGHTS, m.pinned);
        expect(a).toBe(b);
        // 与独立手算公式一致（默认形状 δ=0.10 / κ=0，含 pinned +0.15）
        const p = scoreParts(m, now);
        expect(a).toBe(manualScore(rel, p, SCORE_WEIGHTS, DEFAULT_SCORE_SHAPE, m.pinned));
        // 回退闸：LEGACY（δ=1、κ=0）必须逐位等于改造前公式
        expect(scoreMemory(m, rel, now, SCORE_WEIGHTS, LEGACY_SCORE_SHAPE)).toBe(
          round3(rel * (SCORE_WEIGHTS.w_f * p.f + SCORE_WEIGHTS.w_i * p.imp + SCORE_WEIGHTS.w_c * p.conf + SCORE_WEIGHTS.w_a * p.boost)
            + (m.pinned ? 0.15 : 0)),
        );
      }
    }
  });

  it('pinned 加分恰为 +0.15 且不被千分位吞掉', () => {
    const base = mkMem({ category: 'insight', pinned: false });
    const pinned = mkMem({ category: 'insight', pinned: true });
    const rel = 0.5;
    // 两分各自千分位取整后相减有 IEEE-754 尾数误差，用 toBeCloseTo 判定
    expect(scoreMemory(pinned, rel, now) - scoreMemory(base, rel, now)).toBeCloseTo(0.15, 2);
  });

  it('随机属性测试：1000 例 scoreMemory 与手算公式逐位相同', () => {
    let seed = 123456789;
    const rnd = () => {
      // 确定性 LCG，避免 flaky
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const cats: Memory['category'][] = ['fact', 'preference', 'decision', 'pitfall', 'insight', 'context'];
    for (let i = 0; i < 1000; i++) {
      const m = mkMem({
        category: cats[Math.floor(rnd() * cats.length)],
        importance: rnd(),
        confidence: rnd(),
        access_count: Math.floor(rnd() * 200),
        created_at: now - Math.floor(rnd() * 500) * DAY,
        pinned: rnd() > 0.5,
      });
      const rel = rnd();
      const a = scoreMemory(m, rel, now);
      const p = scoreParts(m, now);
      expect(a).toBe(manualScore(rel, p, SCORE_WEIGHTS, DEFAULT_SCORE_SHAPE, m.pinned));
      // 同一例再验回退口径，确保 LEGACY 路径也逐位可复现
      expect(scoreMemory(m, rel, now, SCORE_WEIGHTS, LEGACY_SCORE_SHAPE)).toBe(
        manualScore(rel, p, SCORE_WEIGHTS, LEGACY_SCORE_SHAPE, m.pinned),
      );
    }
  });
});
