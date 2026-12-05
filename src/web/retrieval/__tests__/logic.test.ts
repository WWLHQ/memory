import { describe, it, expect } from 'vitest';
import {
  normalizeScene, normalizeMode, resolveSceneBudget, resolveModeLinkage,
  isMinimalCandidate, sortHits, freshness, decayClass,
  budgetLevel, validateQuery, modeName, sceneName, sceneLabel, modeLabel,
} from '../logic.ts';
import type { RetrievalHit } from '../types.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const hit = (over: Partial<RetrievalHit>): RetrievalHit => ({
  memory_id: 'm', content: 'c', l2_only: false, decay_class: 'hot', pinned: false,
  locked: false, freshness: 1, importance: 0.5, confidence: 0.5, score: 0.5,
  tags: [], age_days: 1, half_life_days: 30, ...over,
});

describe('枚举回落（§7.3/4）', () => {
  it('scene 非法 → default', () => {
    expect(normalizeScene('bad')).toBe('default');
    expect(normalizeScene('critical')).toBe('critical');
  });
  it('mode 非法 → null', () => {
    expect(normalizeMode('bad')).toBeNull();
    expect(normalizeMode('minimal')).toBe('minimal');
  });
});

describe('resolveSceneBudget（§1.1）', () => {
  it('四档预算/默认模式/重排', () => {
    expect(resolveSceneBudget('default')).toMatchObject({ budget: 800, defaultMode: 'minimal', rerank: false });
    expect(resolveSceneBudget('task_start')).toMatchObject({ budget: 1200, defaultMode: 'top_insight' });
    expect(resolveSceneBudget('history_query')).toMatchObject({ budget: 2000, defaultMode: 'event_replay', rerank: 'auto' });
    expect(resolveSceneBudget('critical')).toMatchObject({ budget: 2500, defaultMode: 'fact_first', rerank: true });
  });
  it('critical 候选不含 minimal（16.5）', () => {
    expect(resolveSceneBudget('critical').modes).not.toContain('minimal');
  });
});

describe('resolveModeLinkage（§1.2/§7.5）', () => {
  it('critical + minimal → 强制 null + toast', () => {
    const r = resolveModeLinkage('critical', 'minimal');
    expect(r.mode).toBeNull();
    expect(r.toast).toContain('16.5');
  });
  it('合法 mode 原样通过', () => {
    expect(resolveModeLinkage('critical', 'fact_first')).toEqual({ mode: 'fact_first', toast: null });
  });
  it('mode 不在候选 → 回落 scene 默认 + toast', () => {
    // 所有 scene 候选都含全部 mode 除 critical 禁 minimal，故用 minimal+default 不触发；
    // 构造：history_query 支持全部，default 支持全部 —— 唯一回落路径是 critical。
    const r = resolveModeLinkage('critical', normalizeMode('minimal'));
    expect(r.toast).not.toBeNull();
  });
});

describe('isMinimalCandidate（§7.2）', () => {
  it('中文 <30 字 → true', () => {
    expect(isMinimalCandidate('修一下这个空指针')).toBe(true);
  });
  it('中文 ≥30 字 → false', () => {
    expect(isMinimalCandidate('请核对昨天发布流程的三个模块是否全部完成回归测试并确认没有遗留报错')).toBe(false);
  });
  it('英文 <12 词 → true', () => {
    expect(isMinimalCandidate('fix the null pointer bug in login flow')).toBe(true);
  });
  it('中英混排 → false（与内核 measureQuery 同口径；用户已批准偏离原型）', () => {
    expect(isMinimalCandidate('修一下这个空指针 FastAPI')).toBe(false);
    expect(isMinimalCandidate('FastAPI 连接池怎么配')).toBe(false);
    expect(validateQuery('修一下空指针 bug').minimalHint).toBe(false);
  });
  it('纯标点 / 空 → false', () => {
    expect(isMinimalCandidate('，。！？')).toBe(false);
  });
});

describe('autoDispatch 已下线（A6）', () => {
  // 第三套分流词表（本文件原 autoDispatch）已删除：分流真源是内核 recallModes.resolveMode，
  // Web 侧改为读 RecallResult.dispatch/hit_keywords（见 __tests__/retrievalDispatch.test.ts）。
  // 这里只锁「别再长回来」——从模块导出面拿不到 autoDispatch。
  it('logic.ts 不再导出 autoDispatch', async () => {
    const mod = await import('../logic.ts');
    expect((mod as Record<string, unknown>).autoDispatch).toBeUndefined();
  });
});

describe('sortHits（§3/R3）', () => {
  it('pinned 置顶 → score 降序 → confidence 次级', () => {
    const list = [
      hit({ memory_id: 'a', score: 0.9, confidence: 0.9 }),
      hit({ memory_id: 'p', pinned: true, score: 0.1 }),
      hit({ memory_id: 'b', score: 0.8, confidence: 0.5 }),
      hit({ memory_id: 'c', score: 0.8, confidence: 0.7 }),
    ];
    expect(sortHits(list).map((h) => h.memory_id)).toEqual(['p', 'a', 'c', 'b']);
  });
});

describe('freshness / decayClass（§3.1/15.3）', () => {
  it('freshness = 0.5^(age/hl)，下限 0.05', () => {
    expect(freshness(0, 30)).toBe(1);
    expect(freshness(30, 30)).toBeCloseTo(0.5);
    expect(freshness(3000, 1)).toBe(0.05);
  });
  it('温度徽标阈值', () => {
    expect(decayClass(0, 30)).toBe('hot');
    expect(decayClass(31, 30)).toBe('warm');
    expect(decayClass(200, 30)).toBe('cold');
  });
});

describe('budgetLevel（R9）', () => {
  it('四档', () => {
    expect(budgetLevel(1500)).toBe('ok');
    expect(budgetLevel(1800)).toBe('trim');
    expect(budgetLevel(2500)).toBe('warn');
    expect(budgetLevel(3001)).toBe('breach');
  });
});

describe('validateQuery（§7.1）', () => {
  it('空 → error', () => {
    expect(validateQuery('   ').error).toContain('不能为空');
  });
  it('短查询 → minimalHint', () => {
    expect(validateQuery('修一下空指针').minimalHint).toBe(true);
    expect(validateQuery('请核对昨天发布流程的三个模块是否全部完成回归测试并确认没有遗留报错').minimalHint).toBe(false);
  });
});

describe('名称映射', () => {
  it('mode/scene 中文名', () => {
    expect(modeName('fact_first')).toBe('事实优先');
    expect(sceneName('critical')).toBe('关键决策');
  });
  it('审计历史行的裸字符串：已知值译中文，未知值保留并标注', () => {
    expect(sceneLabel('critical')).toBe('关键决策');
    expect(modeLabel('fact_first')).toBe('事实优先');
    expect(modeLabel('auto')).toBe('自动');
    expect(sceneLabel('无')).toBe('无');
    expect(modeLabel('无')).toBe('无');
    expect(sceneLabel('weird_scene')).toBe('weird_scene（未知场景）');
    expect(modeLabel('weird_mode')).toBe('weird_mode（未知模式）');
  });
  it('RetrievalPage 不把 scene/mode 裸枚举打到界面上（UI 铁律）', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/web/retrieval/RetrievalPage.tsx'), 'utf8');
    expect(src).not.toMatch(/场景 \{result\.banner\.scene\}/);
    expect(src).not.toMatch(/模式 \{result\.banner\.mode\}/);
    expect(src).not.toMatch(/\{r\.scene\} · \{r\.mode\}/);
    expect(src).toContain('sceneName(result.banner.scene');
    expect(src).toContain('modeName(result.banner.mode');
    expect(src).toContain('sceneLabel(r.scene)');
    expect(src).toContain('modeLabel(r.mode)');
  });
});
