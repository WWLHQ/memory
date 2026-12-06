// 首页运行状态卡的遥测口径：CPU / 内存取本软件全部进程，不是整机。
// 闸门 B：真实增量如实换算；窗口无增量/异常数据一律 null，不补 0。
import { describe, it, expect } from 'vitest';
import { aggregateAppMetrics, cpuPctBetween, cpuTimesFromCpus } from '../systemUsage.ts';

const cpu = (user: number, nice: number, sys: number, idle: number, irq: number) => ({
  times: { user, nice, sys, idle, irq },
});

describe('systemUsage', () => {
  it('逐核 tick 汇总：total 含 idle，idle 单独累计', () => {
    const t = cpuTimesFromCpus([
      cpu(10, 0, 5, 85, 0),
      cpu(20, 1, 4, 75, 0),
    ]);
    expect(t).toEqual({ idle: 160, total: 200 });
  });

  it('两次快照如实算整机使用率（保留 1 位小数）', () => {
    const prev = { idle: 100, total: 200 };
    const next = { idle: 130, total: 300 };
    expect(cpuPctBetween(prev, next)).toBe(70);
  });

  it('窗口内没有 tick 增量 → null（不拿 0 冒充）', () => {
    expect(cpuPctBetween({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBeNull();
  });

  it('异常快照（idle 超过 total / 倒退）→ null', () => {
    expect(cpuPctBetween({ idle: 100, total: 200 }, { idle: 400, total: 300 })).toBeNull();
    expect(cpuPctBetween({ idle: 100, total: 200 }, { idle: 80, total: 250 })).toBeNull();
  });

  it('本软件全部进程：CPU 按单核累加后除以核数，内存按 workingSetSize(KB) 累加', () => {
    expect(aggregateAppMetrics([
      { cpu: { percentCPUUsage: 50 }, memory: { workingSetSize: 1024 } },
      { cpu: { percentCPUUsage: 150 }, memory: { workingSetSize: 2048 } },
      { cpu: { percentCPUUsage: 0 }, memory: { workingSetSize: 0 } },
    ], 4)).toEqual({ cpuPct: 50, workingSetBytes: 3 * 1024 * 1024 });
  });

  it('本软件读数缺失 → null，不补 0', () => {
    expect(aggregateAppMetrics([], 8)).toEqual({ cpuPct: null, workingSetBytes: null });
    expect(aggregateAppMetrics([
      { cpu: { percentCPUUsage: Number.NaN }, memory: { workingSetSize: -1 } },
    ], 0)).toEqual({ cpuPct: null, workingSetBytes: null });
  });
});