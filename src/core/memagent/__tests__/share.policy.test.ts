// 共享准入判定（2026-12-07）。
// 变异锚点：删掉 sensitivity==='private' 分支 → 第 3 条必须红灯；
// 把 has_l0 判定改成 false → 第 2 条必须红灯。
import { describe, expect, it } from 'vitest';
import type { Memory } from '../types.ts';
import { stabilityOf } from '../share/derive.ts';
import { decideMemory, decidePersonal, decideSession } from '../share/policy.ts';

const NOW = 1_800_000_000_000;

function mem(over: Partial<Memory> = {}): Memory {
  return {
    mem_id: 'mem_test_1',
    project_id: 'P1',
    enterprise_id: 'E1',
    team_id: 'T1',
    category: 'fact',
    layer: 'L3',
    content: '一条稳定事实',
    decay_class: 'warm',
    pinned: false,
    locked: false,
    version: 1,
    created_at: 1_700_000_000_000,
    ...over,
  };
}

const FACT_CTX = { now: NOW, minStabilityDays: 180, target: 'fact' as const };

describe('stabilityOf', () => {
  it('显式 stability_days 优先', () => {
    expect(stabilityOf(mem({ stability_days: 400 }), NOW)).toBe(400);
  });

  it('L3/warm = 180，L2/warm = 90', () => {
    expect(stabilityOf(mem({ layer: 'L3' }), NOW)).toBe(180);
    expect(stabilityOf(mem({ layer: 'L2' }), NOW)).toBe(90);
  });

  it('hot 放大、cold 缩小，强化与 pinned 有上限奖励', () => {
    expect(stabilityOf(mem({ layer: 'L2', decay_class: 'hot' }), NOW)).toBe(108);
    expect(stabilityOf(mem({ layer: 'L2', decay_class: 'cold' }), NOW)).toBe(54);
    expect(stabilityOf(mem({ layer: 'L1', reinforce_count: 100 }), NOW)).toBe(210); // 30 + min(180, 3000)
    expect(stabilityOf(mem({ layer: 'L1', pinned: true }), NOW)).toBe(210);
  });
});

describe('decideMemory', () => {
  it('默认包含（L3 稳定事实）', () => {
    expect(decideMemory(mem(), FACT_CTX)).toEqual({ include: true });
  });

  it('L0：has_l0 或 layer=L0 一律排除', () => {
    expect(decideMemory(mem({ has_l0: true }), FACT_CTX)).toEqual({ include: false, reason: 'l0' });
    // 运行时可能残留 L0 行（类型上不允许，历史数据可能）
    expect(decideMemory(mem({ layer: 'L0' as unknown as Memory['layer'] }), FACT_CTX)).toEqual({
      include: false,
      reason: 'l0',
    });
  });

  it('sensitivity=private 整条排除', () => {
    expect(decideMemory(mem({ sensitivity: 'private' }), FACT_CTX)).toEqual({
      include: false,
      reason: 'sensitivity_private',
    });
  });

  it('locked / deleted / enabled=false 排除', () => {
    expect(decideMemory(mem({ locked: true }), FACT_CTX)).toEqual({ include: false, reason: 'disabled' });
    expect(decideMemory(mem({ deleted: true }), FACT_CTX)).toEqual({ include: false, reason: 'disabled' });
    expect(decideMemory(mem({ enabled: false } as Partial<Memory>), FACT_CTX)).toEqual({
      include: false,
      reason: 'disabled',
    });
  });

  it('valid_until 过期排除，未过期包含', () => {
    expect(decideMemory(mem({ valid_until: NOW - 1 }), FACT_CTX)).toEqual({
      include: false,
      reason: 'expired',
    });
    expect(decideMemory(mem({ valid_until: NOW + 1 }), FACT_CTX)).toEqual({ include: true });
  });

  it('FACT 有 180 天门槛：L2 被挡、L3 放行', () => {
    expect(decideMemory(mem({ layer: 'L2' }), FACT_CTX)).toEqual({
      include: false,
      reason: 'low_stability',
    });
    expect(decideMemory(mem({ layer: 'L3' }), FACT_CTX)).toEqual({ include: true });
  });

  it('kb/memory 目标不受稳定度门槛限制', () => {
    expect(decideMemory(mem({ layer: 'L1' }), { ...FACT_CTX, target: 'kb' })).toEqual({ include: true });
    expect(decideMemory(mem({ layer: 'L1' }), { ...FACT_CTX, target: 'memory' })).toEqual({ include: true });
  });

  it('显式 stability_days 可覆盖层基数', () => {
    expect(decideMemory(mem({ layer: 'L1', stability_days: 200 }), FACT_CTX)).toEqual({ include: true });
  });

  it('排除原因优先于稳定度：private 的 L2 报 private 而不是 low_stability', () => {
    expect(decideMemory(mem({ layer: 'L2', sensitivity: 'private' }), FACT_CTX)).toEqual({
      include: false,
      reason: 'sensitivity_private',
    });
  });
});

describe('decideSession', () => {
  it('private 与缺失一律排除', () => {
    expect(decideSession({ visibility: 'private' })).toEqual({ include: false, reason: 'private' });
    expect(decideSession(null)).toEqual({ include: false, reason: 'private' });
    expect(decideSession(undefined)).toEqual({ include: false, reason: 'private' });
  });

  it('project / team 放行', () => {
    expect(decideSession({ visibility: 'project' })).toEqual({ include: true });
    expect(decideSession({ visibility: 'team' })).toEqual({ include: true });
  });
});

describe('decidePersonal', () => {
  it('未确认一律排除', () => {
    expect(decidePersonal({ confirmed: false })).toEqual({ include: false, reason: 'unconfirmed' });
    expect(decidePersonal(null)).toEqual({ include: false, reason: 'unconfirmed' });
  });

  it('已确认且非 private 放行', () => {
    expect(decidePersonal({ confirmed: true })).toEqual({ include: true });
  });

  it('已确认但 private 敏感级 / private scope 排除', () => {
    expect(decidePersonal({ confirmed: true, sensitivity: 'private' })).toEqual({
      include: false,
      reason: 'sensitivity_private',
    });
    expect(decidePersonal({ confirmed: true, scope: 'private' })).toEqual({
      include: false,
      reason: 'sensitivity_private',
    });
  });
});
