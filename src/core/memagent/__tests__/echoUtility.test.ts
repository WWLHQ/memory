// ECHO-LOOP v2 · E2 效用分（specs/tasks/ECHO-LOOP-V2.md §5.2/§5.3）：
// 纯函数口径（样本门槛 / 半衰 / EWMA 保险丝 / 有界加分 / 冷热裁决 / 探索流量）
// + 真实账本投影（shadow 只写快照、active 才迁移、7 天变化上限、off 零写入）。
import { describe, expect, it } from 'vitest';
import {
  EWMA_MAX_STEP, UTILITY_BONUS_MAX, UTILITY_7D_CHANGE_CAP, applyUtilityEwma, collectUtilitySamples,
  computeUtility, decideUtilityMove, isExploreRecall, readUtilityHints, refreshUtilityProjection,
  resetUtilityProjectionThrottle, utilityBonus, utilityTargetClass,
} from '../echoUtility.ts';
import { runForgettingCycle } from '../forgetting.ts';
import { InMemoryStorage } from '../storage.ts';
import type { Memory } from '../types.ts';
import { sha256hex } from '../sync.ts';

const DAY = 24 * 3600 * 1000;
const NOW = 1_800_000_000_000;

function mem(o: Partial<Memory> = {}): Memory {
  return {
    mem_id: o.mem_id ?? 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L2', content: o.content ?? '本地优先存储怎么配',
    decay_class: 'hot', pinned: false, locked: false, version: 1,
    created_at: NOW - 2 * DAY,
    ...o,
  };
}

const signal = (code: 'S1' | 'S2' | 'S3' | 'S5' | 'S7' | 'S10' | 'S12', at: number) => ({ code, at });

describe('E2 · 效用分纯函数', () => {
  it('自证信号不计入样本门槛：只有 S1/S2 时 utility 恒 0', () => {
    const u = computeUtility([signal('S1', NOW), signal('S2', NOW), signal('S2', NOW)], NOW);
    expect(u.independent).toBe(0);
    expect(u.raw).toBe(0);
  });

  it('独立信号 3 条以上才投影，正向 tanh 有界（≤1）', () => {
    const u = computeUtility([signal('S3', NOW), signal('S5', NOW), signal('S12', NOW)], NOW);
    expect(u.independent).toBe(3);
    expect(u.raw).toBeGreaterThan(0);
    expect(u.raw).toBeLessThanOrEqual(1);
  });

  it('强负信号（S7/S10）把 utility 拉成负数，且不越过 −1', () => {
    const u = computeUtility([
      signal('S7', NOW), signal('S10', NOW), signal('S10', NOW), signal('S7', NOW - DAY),
    ], NOW);
    expect(u.raw).toBeLessThan(0);
    expect(u.raw).toBeGreaterThanOrEqual(-1);
  });

  it('14 天半衰：同样的信号越老权重越低', () => {
    const fresh = computeUtility([signal('S3', NOW), signal('S5', NOW), signal('S12', NOW)], NOW).raw;
    const old = computeUtility([
      signal('S3', NOW - 14 * DAY), signal('S5', NOW - 14 * DAY), signal('S12', NOW - 14 * DAY),
    ], NOW).raw;
    expect(old).toBeGreaterThan(0);
    expect(old).toBeLessThan(fresh);
  });

  it('EWMA 保险丝：单次移动 ≤0.1，prev 缺省视为 0', () => {
    expect(applyUtilityEwma(null, 1)).toBeCloseTo(EWMA_MAX_STEP, 6);
    expect(applyUtilityEwma(1, -1)).toBeCloseTo(1 - EWMA_MAX_STEP, 6);
    expect(applyUtilityEwma(0.5, 0.5)).toBeCloseTo(0.5, 6);
  });

  it('排序加分 0.03×ewma，绝对值封顶 0.03', () => {
    expect(utilityBonus(1)).toBeCloseTo(UTILITY_BONUS_MAX, 6);
    expect(utilityBonus(-1)).toBeCloseTo(-UTILITY_BONUS_MAX, 6);
    expect(utilityBonus(0.5)).toBeCloseTo(0.015, 6);
  });

  it('冷热裁决：阈值 + 样本数 + 受保护条目只升不降', () => {
    const base = { ewma: -0.7, independent: 5 } as const;
    expect(decideUtilityMove({ decay_class: 'hot', ...base })).toBe('down');
    expect(decideUtilityMove({ decay_class: 'warm', ...base })).toBe('down');
    expect(decideUtilityMove({ decay_class: 'cold', ...base })).toBeNull();
    expect(decideUtilityMove({ decay_class: 'hot', ...base, locked: true })).toBeNull();
    expect(decideUtilityMove({ decay_class: 'hot', ...base, pinned: true })).toBeNull();
    // 样本不足：即使分数达标也不动
    expect(decideUtilityMove({ decay_class: 'hot', ewma: -0.7, independent: 4 })).toBeNull();
    expect(decideUtilityMove({ decay_class: 'cold', ewma: 0.6, independent: 4 })).toBeNull();
    // 升温只走 cold→warm
    expect(decideUtilityMove({ decay_class: 'cold', ewma: 0.6, independent: 5 })).toBe('up');
    expect(utilityTargetClass({ decay_class: 'cold', ewma: 0.6, independent: 5 })).toBe('warm');
    expect(utilityTargetClass({ decay_class: 'hot', ewma: -0.7, independent: 5 })).toBe('warm');
    expect(utilityTargetClass({ decay_class: 'warm', ewma: -0.7, independent: 5 })).toBe('cold');
    // archived/dormant 永不被 utility 自动迁移
    expect(decideUtilityMove({ decay_class: 'archived', ewma: -1, independent: 9 })).toBeNull();
    expect(decideUtilityMove({ decay_class: 'dormant', ewma: 1, independent: 9 })).toBeNull();
  });

  it('探索流量确定性且约 5%：ratio=0 恒 false，ratio=1 恒 true', () => {
    expect(isExploreRecall('req_1', 0)).toBe(false);
    expect(isExploreRecall('req_1', 1)).toBe(true);
    let hit = 0;
    const total = 2000;
    for (let i = 0; i < total; i++) if (isExploreRecall(`req_${i}`, 0.05)) hit += 1;
    expect(hit).toBeGreaterThan(0);
    expect(hit / total).toBeLessThan(0.1);
    // 同一 id 永远同一判定（可复算，不随机）
    expect(isExploreRecall('req_42', 0.05)).toBe(isExploreRecall('req_42', 0.05));
    expect(sha256hex('req_42')).toHaveLength(64);
  });
});

describe('E2 · 从审计采集信号', () => {
  it('回执/嫁接/归档/合并按记忆归属；未指明 cited 的 correction 不猜', () => {
    const audits = [
      { request_id: 'r1', action: 'recall' as const, ts: NOW - DAY, detail: { query: 'q', mems: ['m1', 'm2'], client: 'qoder' } },
      { request_id: 'r1', action: 'echo_receipt' as const, ts: NOW - DAY / 2, detail: { kind: 'cited', cited: ['m1'] } },
      { request_id: 'r2', action: 'echo_receipt' as const, ts: NOW - 1000, detail: { kind: 'correction', cited: [] } },
      { request_id: 'w1', action: 'write' as const, ts: NOW - 2000, detail: { graft_to: 'm2' } },
      { request_id: 'o1', action: 'memory_op' as const, ts: NOW - 3000, detail: { op: 'archive', mem_id: 'm3' } },
      { request_id: 'g1', action: 'merge' as const, ts: NOW - 4000, detail: { old_id: 'm4', new_id: 'm5' } },
    ];
    const map = collectUtilitySamples(audits);
    expect(map.get('m1')?.map((s) => s.code)).toEqual(['S1']);
    expect(map.get('m2')?.map((s) => s.code).sort()).toEqual(['S3']);
    expect(map.get('m3')?.map((s) => s.code)).toEqual(['S7']);
    expect(map.get('m4')?.map((s) => s.code)).toEqual(['S8']);
    expect(map.get('m5')?.map((s) => s.code)).toEqual(['S8']);
  });

  it('S2 复用按前一次召回计一次；S12 只在 24h 内不同 client 时出现', () => {
    const audits = [
      { request_id: 'r1', action: 'recall' as const, ts: NOW - 2 * DAY, detail: { query: 'q', mems: ['m1'], client: 'qoder' } },
      { request_id: 'r2', action: 'recall' as const, ts: NOW - DAY, detail: { query: 'q', mems: ['m1'], client: 'claude' } },
      { request_id: 'r3', action: 'recall' as const, ts: NOW - DAY / 2, detail: { query: 'q', mems: ['m1'], client: 'claude' } },
    ];
    const codes = collectUtilitySamples(audits).get('m1')!.map((s) => s.code);
    expect(codes.filter((c) => c === 'S2')).toHaveLength(2);
    expect(codes.filter((c) => c === 'S12')).toHaveLength(1);
  });
});

describe('E2 · 效用投影（真实账本）', () => {
  it('off：零写入，不产生快照', async () => {
    resetUtilityProjectionThrottle();
    const storage = new InMemoryStorage();
    await storage.putMemory(mem());
    await storage.appendAudit({ request_id: 'w1', action: 'write', ts: NOW, detail: { graft_to: 'm1' } });
    const out = await refreshUtilityProjection(storage, { mode: 'off', now: NOW, force: true });
    expect(out.written).toBe(0);
    expect(await storage.queryAudit({ action: 'echo_utility_snapshot' })).toHaveLength(0);
  });

  it('shadow：只写快照（projected=false），记忆冷热档不变', async () => {
    resetUtilityProjectionThrottle();
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({ decay_class: 'hot' }));
    for (let i = 0; i < 3; i++) {
      await storage.appendAudit({ request_id: `w${i}`, action: 'write', ts: NOW - i * 1000, detail: { graft_to: 'm1' } });
    }
    const out = await refreshUtilityProjection(storage, { mode: 'shadow', now: NOW, force: true });
    expect(out.written).toBe(1);
    const rows = await storage.queryAudit({ action: 'echo_utility_snapshot' });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toMatchObject({ mem_id: 'm1', projected: false, moved: null, mode: 'shadow' });
    expect((await storage.listMemories({}))[0]!.decay_class).toBe('hot');
  });

  it('active：7 天累计变化封顶——跨日投影到上限后标 guarded 不再投影（同日重复投影不刷行）', async () => {
    resetUtilityProjectionThrottle();
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({ decay_class: 'hot' }));
    for (let i = 0; i < 3; i++) {
      await storage.appendAudit({ request_id: `w${i}`, action: 'write', ts: NOW - i * 1000, detail: { graft_to: 'm1' } });
    }
    // 第一次投影
    await refreshUtilityProjection(storage, { mode: 'active', now: NOW, force: true });
    const afterFirst = (await storage.queryAudit({ action: 'echo_utility_snapshot' })).length;
    expect(afterFirst).toBe(1);
    // 10 分钟后再跑：同日不重复写快照（召回链路 10 分钟一轮，不能刷噪声）
    const sameDay = await refreshUtilityProjection(storage, { mode: 'active', now: NOW + 10 * 60_000, force: true });
    expect(sameDay.written).toBe(0);
    // 跨日继续累积，直到 7 天窗口内累计变化触顶
    let now = NOW;
    let guardedRow: { before: number; after: number; projected: boolean; guarded: boolean } | null = null;
    for (let i = 0; i < 5 && guardedRow === null; i++) {
      now += 25 * 3600_000;
      await refreshUtilityProjection(storage, { mode: 'active', now, force: true });
      const rows = await storage.queryAudit({ action: 'echo_utility_snapshot' });
      const d = rows[rows.length - 1]!.detail as { before: number; after: number; projected: boolean; guarded: boolean };
      if (d.guarded) guardedRow = d;
    }
    expect(guardedRow).not.toBeNull();
    expect(guardedRow!.projected).toBe(false);
    expect(guardedRow!.after).toBe(guardedRow!.before);
    // 7 天窗口内的累计变化不超过上限
    const rows = (await storage.queryAudit({ action: 'echo_utility_snapshot' })).filter((r) => r.ts >= now - 7 * DAY);
    const totalChange = rows.reduce((acc, r) => {
      const d = r.detail as { before: number; after: number };
      return acc + Math.abs(d.after - d.before);
    }, 0);
    expect(totalChange).toBeLessThanOrEqual(UTILITY_7D_CHANGE_CAP + 1e-9);
  });

  it('active：长期正信号把 cold 升到 warm（跨 7 天窗口累积，EWMA 单次 ≤0.1）', async () => {
    resetUtilityProjectionThrottle();
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({ decay_class: 'cold', created_at: NOW - 120 * DAY }));
    let now = NOW;
    let warmed = false;
    for (let i = 0; i < 10 && !warmed; i++) {
      // 每轮补一条独立正信号（S3 嫁接），保持 raw 在高位
      await storage.appendAudit({ request_id: `w${i}`, action: 'write', ts: now, detail: { graft_to: 'm1' } });
      await storage.appendAudit({ request_id: `s5_${i}`, action: 'auto_feedback_signal', ts: now, detail: { signal: 'S5', recall_id: `r${i}`, mem_ids: ['m1'] } });
      const out = await refreshUtilityProjection(storage, { mode: 'active', now, force: true });
      if (out.moved > 0) warmed = true;
      now += 8 * DAY;
    }
    expect(warmed).toBe(true);
    expect((await storage.listMemories({}))[0]!.decay_class).toBe('warm');
  });

  it('readUtilityHints：读最新快照的 after 与 14 天内升温时刻', () => {
    const audits = [
      { request_id: 'a', action: 'echo_utility_snapshot' as const, ts: NOW - 2 * DAY, detail: { mem_id: 'm1', before: 0, after: 0.1, independent: 5, moved: 'up' } },
      { request_id: 'b', action: 'echo_utility_snapshot' as const, ts: NOW - DAY, detail: { mem_id: 'm1', before: 0.1, after: 0.2, independent: 5, moved: null } },
    ];
    const hints = readUtilityHints(audits, NOW);
    expect(hints.get('m1')).toEqual({ ewma: 0.2, independent: 5, upgraded_at: NOW - 2 * DAY });
  });
});

describe('E2 · 遗忘环接线', () => {
  it('utility 提示存在时：cold + 高分升温；14 天内升温过的条目不被年龄口径降回 cold', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({ mem_id: 'cold1', decay_class: 'cold', created_at: NOW - 120 * DAY }));
    await storage.putMemory(mem({ mem_id: 'warm1', decay_class: 'warm', created_at: NOW - 60 * DAY, last_access_time: NOW - 60 * DAY }));
    const utility = new Map([
      ['cold1', { ewma: 0.6, independent: 6, upgraded_at: null }],
      ['warm1', { ewma: 0.1, independent: 6, upgraded_at: NOW - DAY }],
    ]);
    const report = await runForgettingCycle(storage, NOW, { utility, weeklyCompress: false });
    expect(report.migrated).toBe(1);
    const byId = new Map((await storage.listMemories({})).map((m) => [m.mem_id, m] as const));
    expect(byId.get('cold1')!.decay_class).toBe('warm');
    expect(byId.get('warm1')!.decay_class).toBe('warm');
  });

  it('不给 utility 提示 → 与改造前逐字一致（年龄口径）', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({ mem_id: 'hot1', decay_class: 'hot', created_at: NOW - 10 * DAY }));
    const report = await runForgettingCycle(storage, NOW, { weeklyCompress: false });
    expect(report.migrated).toBe(1);
    expect((await storage.listMemories({}))[0]!.decay_class).toBe('warm');
  });
});
