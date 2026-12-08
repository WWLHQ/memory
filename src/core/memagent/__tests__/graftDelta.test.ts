// OPT-1：嫁接差异度量（纯函数）单测。
// 重点锁三件事：双向覆盖取 min、标识符权重 3 真的生效、影子模式绝不改变行为。
import { describe, expect, it } from 'vitest';
import {
  computeGraftDelta, graftActionFor, graftConfidenceStep, graftTargetCorpus, graftVerdict,
  GRAFT_DELTA_MODE, GRAFT_DETACH_BELOW, GRAFT_WEAK_BELOW,
} from '../graftDelta.ts';
import type { Memory } from '../types.ts';

const mem = (patch: Partial<Memory>): Memory => ({ content: '', ...patch } as Memory);

const target = mem({
  content_l1: '连接池配置过小导致支付接口超时，改为 50 后恢复',
  content_l2: '支付链路超时：连接池 pool_size=5 过小，调到 50 恢复',
});

describe('graftTargetCorpus', () => {
  it('按 L1–L6 顺序拼接非空层，不拼接 content（避免同一段文字出现两次）', () => {
    const { text } = graftTargetCorpus(target);
    expect(text.startsWith('连接池配置过小')).toBe(true);
    expect(text).toContain('支付链路超时');
    expect(text.split('支付链路超时').length).toBe(2);
  });

  it('所有层都缺失时才退回 content', () => {
    expect(graftTargetCorpus(mem({ content: 'fallback only' })).text).toBe('fallback only');
  });

  it('超过上限 → 截断并如实标记', () => {
    const r = graftTargetCorpus(mem({ content_l1: 'a'.repeat(50) }), 10);
    expect(r.text).toHaveLength(10);
    expect(r.truncated).toBe(true);
  });
});

describe('computeGraftDelta：双向覆盖', () => {
  it('同一段文本 → containment=1 / verdict=ok / novelty=0', () => {
    const d = computeGraftDelta('连接池配置过小导致支付接口超时，改为 50 后恢复', target, { layer: 'L1' });
    expect(d.containment).toBe(1);
    expect(d.novelty).toBe(0);
    expect(d.verdict).toBe('ok');
    expect(d.mode).toBe('shadow');
    expect(d.schema_v).toBe(1);
  });

  it('只覆盖一半 → containment=0.5 / verdict=weak', () => {
    const d = computeGraftDelta('alpha beta gamma delta', mem({ content_l1: 'alpha beta epsilon zeta' }));
    expect(d.cov_new_in_target).toBe(0.5);
    expect(d.cov_target_in_new).toBe(0.5);
    expect(d.containment).toBe(0.5);
    expect(d.verdict).toBe('weak');
  });

  it('完全无关 → containment=0 / verdict=detach', () => {
    const d = computeGraftDelta('alpha beta gamma delta', mem({ content_l1: 'one two three four' }));
    expect(d.containment).toBe(0);
    expect(d.verdict).toBe('detach');
  });

  it('单向包含不算重复：新内容远长于目标时 min 取目标侧覆盖', () => {
    // 目标是新内容的前 4 个 token → cov_target_in_new=1，但 cov_new_in_target=4/8
    const d = computeGraftDelta('alpha beta gamma delta epsilon zeta eta theta', mem({ content_l1: 'alpha beta gamma delta' }));
    expect(d.cov_target_in_new).toBe(1);
    expect(d.cov_new_in_target).toBe(0.5);
    expect(d.containment).toBe(0.5);
  });

  it('标识符权重 3：路径 token 命中比普通词更值钱', () => {
    // 未加权应是 1/2；加权后 = 3/(3+1) = 0.75
    const d = computeGraftDelta('src/core/x.ts alpha', mem({ content_l1: 'src/core/x.ts beta' }));
    expect(d.cov_new_in_target).toBe(0.75);
    expect(d.containment).toBe(0.75);
  });

  it('空文本/空目标 → 0，不猜、不补', () => {
    expect(computeGraftDelta('', target).containment).toBe(0);
    expect(computeGraftDelta('有内容', mem({ content: '' })).containment).toBe(0);
  });

  it('len_ratio / 字数如实记录；目标截断时标记 truncated', () => {
    const d = computeGraftDelta('abcd', mem({ content_l1: 'a'.repeat(8) }), { maxTargetChars: 8 });
    expect(d.new_chars).toBe(4);
    expect(d.target_chars).toBe(8);
    expect(d.len_ratio).toBe(0.5);
    expect(d.truncated).toBe(false);
    const t = computeGraftDelta('abcd', mem({ content_l1: 'a'.repeat(20) }), { maxTargetChars: 8 });
    expect(t.truncated).toBe(true);
    expect(t.target_chars).toBe(8);
  });
});

describe('阈值与动作', () => {
  it('边界：<0.35 detach、[0.35,0.55) weak、>=0.55 ok', () => {
    expect(graftVerdict(GRAFT_DETACH_BELOW - 0.001)).toBe('detach');
    expect(graftVerdict(GRAFT_DETACH_BELOW)).toBe('weak');
    expect(graftVerdict(GRAFT_WEAK_BELOW - 0.001)).toBe('weak');
    expect(graftVerdict(GRAFT_WEAK_BELOW)).toBe('ok');
    expect(graftVerdict(Number.NaN)).toBe('detach');
  });

  it('影子模式无条件 graft（即使 verdict=detach）', () => {
    expect(GRAFT_DELTA_MODE).toBe('shadow');
    expect(graftActionFor({ verdict: 'detach' }, 'shadow')).toBe('graft');
    expect(graftActionFor({ verdict: 'weak' }, 'shadow')).toBe('graft');
    expect(graftActionFor({ verdict: 'ok' }, 'shadow')).toBe('graft');
  });

  it('enforce 才按 verdict 分流；weak 的 confidence 增量减半', () => {
    expect(graftActionFor({ verdict: 'detach' }, 'enforce')).toBe('detach');
    expect(graftActionFor({ verdict: 'weak' }, 'enforce')).toBe('graft_weak');
    expect(graftActionFor({ verdict: 'ok' }, 'enforce')).toBe('graft');
    expect(graftConfidenceStep('graft')).toBe(0.01);
    expect(graftConfidenceStep('graft_weak')).toBe(0.005);
    expect(graftConfidenceStep('detach')).toBe(0.01);
  });
});
