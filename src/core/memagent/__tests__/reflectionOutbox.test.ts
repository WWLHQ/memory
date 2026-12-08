// S1-4：stale outbox 写路径登记 + 消费语义（规格 §6.4）。
// 只验三件事：什么时候登记、消费时动谁不动谁、失败/缺端口如实降级。
import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { consumeStaleOutbox, STALE_OUTBOX_BATCH_MAX } from '../reflectionOutbox.ts';
import { sha256hex } from '../sync.ts';
import type { StorageBackend } from '../types.ts';
import { reflectMemoryRow, reflectionBundle } from './reflectionFixtures.ts';

const ORIGINAL = '项目使用本地优先存储，密钥不离开本机。';

async function seed() {
  const storage = new InMemoryStorage();
  await storage.putMemory(reflectMemoryRow({ content: ORIGINAL }));
  await storage.reflections.saveReflection(reflectionBundle());
  return storage;
}

describe('S1-4 写路径登记：只有正文真的变了才入队', () => {
  it('新插入不登记（没有引用者）；改正文登记一条，带新哈希', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow({ content: ORIGINAL }));
    expect(await storage.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(0);

    await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));
    const pending = await storage.reflectOutbox.listPendingStaleEvents(10);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      mem_id: 'm1', deleted: false, new_content_hash: sha256hex('改成云端优先'),
    });
  });

  it('正文没变（只改访问计数/版本）不登记——否则每次召回回写都把观点层打成 stale', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow({ content: ORIGINAL }));
    await storage.putMemory(reflectMemoryRow({ content: ORIGINAL, version: 2, access_count: 9 } as never));
    expect(await storage.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(0);
  });

  it('删除登记 deleted 事件；CAS 改正文登记，CAS 未命中不登记', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow({ content: ORIGINAL }));

    const expected = reflectMemoryRow({ content: ORIGINAL });
    expect(await storage.compareAndSwapMemory(expected, reflectMemoryRow({ content: '新正文', version: 2 }))).toBe(true);
    expect(await storage.compareAndSwapMemory(expected, reflectMemoryRow({ content: '又改', version: 3 }))).toBe(false);

    await storage.deleteMemory('m1');
    const pending = await storage.reflectOutbox.listPendingStaleEvents(10);
    expect(pending.map((e) => e.deleted)).toEqual([false, true]);
    expect(pending[1].new_content_hash).toBeNull();
  });
});

describe('S1-4 消费：按事件把引用它的派生记录标失效', () => {
  it('源改了 → 标 stale_pending、事件置 processed、写 reflection_stale 审计；重复消费不再动任何东西', async () => {
    const storage = await seed();
    await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));

    const result = await consumeStaleOutbox(storage, { now: 2_000 });
    expect(result).toEqual({ events: 1, stale_marked: ['rfl-1'], failed: [] });
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('stale_pending');
    expect(await storage.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(0);

    const audits = await storage.queryAudit({ action: 'reflection_stale' });
    expect(audits).toHaveLength(1);
    expect(audits[0].detail).toMatchObject({
      mem_id: 'm1', deleted: false, stale_marked: ['rfl-1'], new_content_hash: sha256hex('改成云端优先'),
    });

    // 幂等：第二次没有 pending，状态与审计都不再变化
    const again = await consumeStaleOutbox(storage, { now: 3_000 });
    expect(again).toEqual({ events: 0, stale_marked: [], failed: [] });
    expect(await storage.queryAudit({ action: 'reflection_stale' })).toHaveLength(1);
  });

  it('正文改回原值 → 同批事件按最后一次哈希折叠，不误标（no_change）', async () => {
    const storage = await seed();
    await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));
    await storage.putMemory(reflectMemoryRow({ content: ORIGINAL, version: 3 }));

    const result = await consumeStaleOutbox(storage, { now: 2_000 });
    expect(result.events).toBe(2);
    expect(result.stale_marked).toEqual([]);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('active');
    const audits = await storage.queryAudit({ action: 'reflection_stale' });
    // 同一记忆的两条事件合并成一条审计，detail.events 说明折叠了几条（不是没扫到）
    expect(audits).toHaveLength(1);
    expect(audits[0].detail).toMatchObject({ events: 2, stale_marked: [] });
  });

  it('已撤销（revoked）的记录不会被 outbox 拉起法庭：from 守卫只认 active', async () => {
    const storage = await seed();
    await storage.reflections.setReflectionStatus('rfl-1', 'revoked', { now: 1_500, from: 'active' });
    await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));

    expect((await consumeStaleOutbox(storage, { now: 2_000 })).stale_marked).toEqual([]);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('revoked');
  });

  it('缺端口 / 读库失败：如实给 skipped_reason，不假装消费过', async () => {
    const bare = {} as unknown as StorageBackend;
    expect(await consumeStaleOutbox(bare, { now: 1 }))
      .toEqual({ events: 0, stale_marked: [], failed: [], skipped_reason: 'storage_unsupported' });

    const broken = {
      reflectOutbox: { listPendingStaleEvents: async () => { throw new Error('db locked'); } },
      reflections: new InMemoryStorage().reflections,
    } as unknown as StorageBackend;
    expect(await consumeStaleOutbox(broken, { now: 1 }))
      .toEqual({ events: 0, stale_marked: [], failed: [], skipped_reason: 'store_failed' });
  });

  it('单条事件处理失败 → 进 failed 且 result=error（失败可见，不当成已处理成功）', async () => {
    const inner = await seed();
    await inner.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));
    const brokenStore = {
      ...inner.reflections,
      findReflectionsByEvidence: async () => { throw new Error('index broken'); },
    };
    const storage = {
      reflectOutbox: inner.reflectOutbox,
      reflections: brokenStore,
      appendAudit: () => { throw new Error('audit down'); },
    } as unknown as StorageBackend;

    const result = await consumeStaleOutbox(storage, { now: 2_000 });
    expect(result.failed).toHaveLength(1);
    expect(result.stale_marked).toEqual([]);
    expect((await inner.reflectOutbox.listPendingStaleEvents(10))).toHaveLength(0);
  });

  it('批量上限受 STALE_OUTBOX_BATCH_MAX 约束（积压不会一次把主进程卡死）', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow({ content: ORIGINAL }));
    for (let i = 0; i < 3; i += 1) {
      await storage.putMemory(reflectMemoryRow({ content: `正文-${i}`, version: i + 2 }));
    }
    expect(await storage.reflectOutbox.listPendingStaleEvents(STALE_OUTBOX_BATCH_MAX)).toHaveLength(3);
    const first = await consumeStaleOutbox(storage, { now: 2_000, limit: 2 });
    expect(first.events).toBe(2);
    expect(await storage.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(1);
  });
});
