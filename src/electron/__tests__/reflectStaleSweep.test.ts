// S1-4 后台消费：开关读参数快照、消费走 core、开关关着不读库不误标。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryStorage } from '../../core/memagent/storage.ts';
import { PARAMS_PREF_PREFIX } from '../../core/memagent/paramsSnapshot.ts';
import type { Memory } from '../../core/memagent/types.ts';
import { reflectMemoryRow, reflectionBundle } from '../../core/memagent/__tests__/reflectionFixtures.ts';
import { runReflectStaleTick, staleSweepEnabled, startReflectStaleSweep } from '../reflectStaleSweep.ts';

const ORIGINAL = '项目使用本地优先存储，密钥不离开本机。';

function paramsMemory(cfg: Record<string, unknown>): Memory {
  return {
    mem_id: 'params', project_id: 'P_SYSTEM', user_id: 'system', category: 'preference', layer: 'L1',
    content: PARAMS_PREF_PREFIX + JSON.stringify({ cfg, kbs: [], dev: {} }),
    decay_class: 'hot', pinned: true, locked: false, version: 1, created_at: 1,
  } as Memory;
}

async function seed() {
  const storage = new InMemoryStorage();
  await storage.putMemory(reflectMemoryRow({ content: ORIGINAL }));
  await storage.reflections.saveReflection(reflectionBundle());
  await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));
  return storage;
}

describe('S1-4 后台 60s 消费', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('缺省开：一次 tick 把事件兑现成 stale_pending 并写 reflection_stale', async () => {
    const storage = await seed();
    const logs: Array<[string, Record<string, unknown>]> = [];
    const result = await runReflectStaleTick({ storage, now: () => 2_000, log: (e, d) => logs.push([e, d]) });

    expect(result).toMatchObject({ events: 1, stale_marked: ['rfl-1'], failed: [] });
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('stale_pending');
    expect(await storage.queryAudit({ action: 'reflection_stale' })).toHaveLength(1);
    expect(logs[0][0]).toBe('reflect:stale-sweep');
    expect(logs[0][1]).toMatchObject({ events: 1, stale_marked: 1 });
  });

  it('参数页关掉 stale_sweep → 不读库、不消费、返回 null（事件仍在 pending）', async () => {
    const storage = await seed();
    await storage.putMemory(paramsMemory({ reflect: { stale_sweep: false } }));

    expect(await staleSweepEnabled(storage)).toBe(false);
    expect(await runReflectStaleTick({ storage, now: () => 2_000 })).toBeNull();
    expect(await storage.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(1);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('active');
  });

  it('参数快照写 true（或缺省）→ 开；读库异常 → 判定为关（不猜测）', async () => {
    const storage = new InMemoryStorage();
    expect(await staleSweepEnabled(storage)).toBe(true);
    await storage.putMemory(paramsMemory({ reflect: { stale_sweep: true } }));
    expect(await staleSweepEnabled(storage)).toBe(true);

    const broken = { listMemories: async () => { throw new Error('db locked'); } } as unknown as InMemoryStorage;
    expect(await staleSweepEnabled(broken)).toBe(false);
  });

  it('空跑不写日志（每天 1440 条 0 事件会把日志淹掉）', async () => {
    const storage = new InMemoryStorage();
    const logs: string[] = [];
    await runReflectStaleTick({ storage, now: () => 1_000, log: (e) => logs.push(e) });
    expect(logs).toEqual([]);
  });

  it('定时器按间隔触发，停止函数真的停（用假时钟验证）', async () => {
    vi.useFakeTimers();
    const storage = await seed();
    const ticks: number[] = [];
    const stop = startReflectStaleSweep({
      storage, intervalMs: 60_000, now: () => 2_000,
      log: () => { ticks.push(1); },
    });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(ticks).toHaveLength(1);
    stop();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(ticks).toHaveLength(1);
  });
});
