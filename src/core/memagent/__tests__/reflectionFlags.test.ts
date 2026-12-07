import { describe, expect, it } from 'vitest';
import { reflectBudget } from '../reflectContract.ts';
import { DEFAULT_REFLECT_FLAGS, resolveReflectFlags } from '../reflectionFlags.ts';

describe('S0-5 Reflect 开关与预算轮次', () => {
  it('预算档位给出 1/2/3 轮上限，调用方只能收紧不能放宽', () => {
    expect(reflectBudget('low', 512).max_rounds).toBe(1);
    expect(reflectBudget('medium', 1200).max_rounds).toBe(2);
    expect(reflectBudget('high', 2400).max_rounds).toBe(3);
    expect(reflectBudget('high', 2400, { maxRounds: 1 }).max_rounds).toBe(1);
    expect(reflectBudget('high', 2400, { maxRounds: 9 }).max_rounds).toBe(3);
    expect(reflectBudget('high', 2400, { singleRound: true }).max_rounds).toBe(1);
  });

  it('缺省保持旧行为：开启、最多 3 轮、只读', () => {
    expect(resolveReflectFlags(undefined)).toEqual(DEFAULT_REFLECT_FLAGS);
    expect(resolveReflectFlags({})).toEqual(DEFAULT_REFLECT_FLAGS);
    expect(resolveReflectFlags({ reflect: {} })).toEqual(DEFAULT_REFLECT_FLAGS);
  });

  it('非法/越界值回默认或钳制，不因配置错误阻断 Reflect', () => {
    expect(resolveReflectFlags({ reflect: { enabled: 'yes', rounds_max: 99 } })).toMatchObject({
      enabled: true, roundsMax: 3,
    });
    expect(resolveReflectFlags({ reflect: { rounds_max: -4, writeback: 'auto' } })).toMatchObject({
      roundsMax: 1, writeback: 'off',
    });
    expect(resolveReflectFlags({ reflect: { enabled: false, rounds_max: 2, writeback: 'persist', compat_v1: true } })).toEqual({
      enabled: false, roundsMax: 2, writeback: 'persist', autoReview: false, compatV1: true,
    });
  });
});
