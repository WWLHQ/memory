import { describe, expect, it } from 'vitest';
import type { Memory } from '../../../core/memagent/types.ts';
import { deriveStatus, toLifecycleRecord } from '../coreLifecycle.ts';
import { isPersistedStatus } from '../labels.ts';

const base = (over: Partial<Memory> = {}): Memory => ({
  mem_id: 'mem_test',
  project_id: 'P1',
  category: 'fact',
  layer: 'L2',
  content: '真实记忆',
  decay_class: 'cold',
  pinned: false,
  locked: false,
  version: 1,
  created_at: Date.now(),
  ...over,
} as Memory);

describe('生命周期真实字段映射', () => {
  it('merged_into → 已合并（deprecated）并保留替代 ID', () => {
    const m = base({ decay_class: 'cold', merged_into: 'sum_1' });
    const r = toLifecycleRecord(m);
    expect(r.status).toBe('deprecated');
    expect(r.replaced_by).toBe('sum_1');
    expect(deriveStatus(m)).toBe('deprecated');
  });

  it('缺失可选字段标记 present=false，不把兜底值当真实值', () => {
    const r = toLifecycleRecord(base());
    expect(r.present).toEqual({
      half_life_days: false,
      confidence: false,
      importance: false,
      access_count: false,
      reinforce_count: false,
    });
    expect(r.confidence).toBe(0.5); // 仅调参初值
    expect(r.importance).toBe(0.5);
  });

  it('真实字段存在时 present=true', () => {
    const r = toLifecycleRecord(base({ confidence: 0.72, importance: 0.81, access_count: 4, reinforce_count: 2, half_life_days: 45 }));
    expect(r.present).toEqual({
      half_life_days: true,
      confidence: true,
      importance: true,
      access_count: true,
      reinforce_count: true,
    });
    expect(r.confidence).toBe(0.72);
    expect(r.half_life_days).toBe(45);
  });

  it('stale/deprecated 不是可写目标；真实四态才是', () => {
    expect(isPersistedStatus('active')).toBe(true);
    expect(isPersistedStatus('hibernating')).toBe(true);
    expect(isPersistedStatus('archived')).toBe(true);
    expect(isPersistedStatus('dormant')).toBe(true);
    expect(isPersistedStatus('stale')).toBe(false);
    expect(isPersistedStatus('deprecated')).toBe(false);
  });
});
