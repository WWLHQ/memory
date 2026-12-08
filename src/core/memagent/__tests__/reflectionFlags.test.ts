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
      persistRuns: true, staleSweep: true, derivedInReflect: false, includeDerived: true,
    });
  });

  it('S1-A：persist_runs 只认布尔值，非法值回默认开（不因配置错误丢掉可回放记录）', () => {
    expect(resolveReflectFlags({ reflect: { persist_runs: false } }).persistRuns).toBe(false);
    expect(resolveReflectFlags({ reflect: { persist_runs: true } }).persistRuns).toBe(true);
    expect(resolveReflectFlags({ reflect: { persist_runs: 'no' } }).persistRuns).toBe(true);
    expect(resolveReflectFlags({ reflect: {} }).persistRuns).toBe(true);
  });

  it('S1-B：stale_sweep 只认布尔值，非法值回默认开（默认必须校验，否则派生知识可被当成有效证据）', () => {
    expect(resolveReflectFlags({ reflect: { stale_sweep: false } }).staleSweep).toBe(false);
    expect(resolveReflectFlags({ reflect: { stale_sweep: 0 } }).staleSweep).toBe(true);
    expect(resolveReflectFlags({ reflect: {} }).staleSweep).toBe(true);
  });

  it('S1-B2：derived_in_reflect 默认关，只认布尔值（关着就不许观点进 prompt）', () => {
    expect(resolveReflectFlags(undefined).derivedInReflect).toBe(false);
    expect(resolveReflectFlags({ reflect: {} }).derivedInReflect).toBe(false);
    expect(resolveReflectFlags({ reflect: { derived_in_reflect: true } }).derivedInReflect).toBe(true);
    expect(resolveReflectFlags({ reflect: { derived_in_reflect: 'yes' } }).derivedInReflect).toBe(false);
  });

  it('S1-B2 · 参数页总闸：include_derived 默认开，只认布尔值（关掉后调用方要也不注入）', () => {
    expect(resolveReflectFlags(undefined).includeDerived).toBe(true);
    expect(resolveReflectFlags({ reflect: {} }).includeDerived).toBe(true);
    expect(resolveReflectFlags({ reflect: { include_derived: false } }).includeDerived).toBe(false);
    expect(resolveReflectFlags({ reflect: { include_derived: 'off' } }).includeDerived).toBe(true);
    // 总闸与注入开关相互独立：一个是「能不能带」，一个是「这次要不要带」
    expect(resolveReflectFlags({ reflect: { derived_in_reflect: true, include_derived: false } })).toMatchObject({
      derivedInReflect: true, includeDerived: false,
    });
  });
});
