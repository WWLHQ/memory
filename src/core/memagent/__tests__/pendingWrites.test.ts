// 批次44-D4：写入落盘兜底队列的单元契约（内存 / 文件实现 + flush 重放语义）
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryPendingStore, PendingWrites, type PendingWrite } from '../pendingWrites.ts';
import { createPendingCodec } from '../pendingCrypto.ts';
import { FilePendingStore } from '../pendingStoreFile.ts';

const codec = createPendingCodec(Buffer.alloc(32, 7));
const fileStore = (dir: string) => new FilePendingStore(dir, codec);

const req = (content: string) => ({
  content,
  category: 'fact' as const,
  project_id: 'P1',
  source_agent: 'mcp-test',
});

describe('PendingWrites（内存实现）', () => {
  it('enqueue → count/list → flush 成功清空，保留原始写入字段', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    expect(await q.count()).toBe(0);

    const id = await q.enqueue({ ...req('第一条'), importance: 0.9, tags: ['d4'] });
    expect(id).toMatch(/^pend_/);
    expect(await q.count()).toBe(1);

    const items: PendingWrite[] = await store.list();
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('pending');
    expect(items[0].content).toBe('第一条');
    expect(items[0].importance).toBe(0.9);
    expect(items[0].tags).toEqual(['d4']);
    expect(items[0].created_at).toBeGreaterThan(0);

    const seen: string[] = [];
    const out = await q.flush(async (r) => { seen.push(r.content); return {}; });
    expect(out).toEqual({ flushed: 1, failed: 0 });
    expect(seen).toEqual(['第一条']);
    expect(await q.count()).toBe(0);
  });

  it('队列为空 → flush 直接短路，不调用 writeFn', async () => {
    const q = new PendingWrites(new MemoryPendingStore());
    let called = 0;
    const out = await q.flush(async () => { called += 1; return {}; });
    expect(out).toEqual({ flushed: 0, failed: 0 });
    expect(called).toBe(0);
  });

  it('重放失败（仍锁定）→ 该条保留、failed 计数，下次解锁可继续重放', async () => {
    const q = new PendingWrites(new MemoryPendingStore());
    await q.enqueue(req('锁定期写入'));
    const failed = await q.flush(async () => { throw new Error('[E_L0_LOCKED] 写密钥未解锁'); });
    expect(failed).toEqual({ flushed: 0, failed: 1 });
    expect(await q.count()).toBe(1); // 绝不丢

    const ok = await q.flush(async () => ({}));
    expect(ok).toEqual({ flushed: 1, failed: 0 });
    expect(await q.count()).toBe(0);
  });

  it('逐条独立：一条失败不影响其它条重放', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    await q.enqueue(req('A'));
    await q.enqueue(req('B'));
    await q.enqueue(req('C'));
    const out = await q.flush(async (r) => {
      if (r.content === 'B') throw new Error('B 写入失败');
      return {};
    });
    expect(out).toEqual({ flushed: 2, failed: 1 });
    const left = await store.list();
    expect(left.map((i) => i.content)).toEqual(['B']);
  });
});

describe('PendingWrites 账户隔离（2026-12-05）', () => {
  const alice = { enterprise_id: 'e1', team_id: 't1', user_id: 'alice' };
  const bob = { enterprise_id: 'e1', team_id: 't1', user_id: 'bob' };

  it('A 入队的内容不会被 B 去重、计数或重放；跨租户同样隔离', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    await q.enqueue(req('相同内容'), alice);
    const bobId = await q.enqueue(req('相同内容'), bob);
    expect(await q.count(alice)).toBe(1);
    expect(await q.count(bob)).toBe(1);
    const otherTenant = { ...bob, enterprise_id: 'e2', team_id: 't2' };
    expect(await q.count(otherTenant)).toBe(0);

    const seen: string[] = [];
    const out = await q.flush(async (r) => { seen.push(`${r.user_id ?? '?'}:${r.content}`); return {}; }, bob);
    expect(out).toEqual({ flushed: 1, failed: 0 });
    expect(seen).toEqual(['?:相同内容']); // MemReq 不被队列篡改；账户归属只存在元数据
    expect((await store.list()).map((i) => i.created_by)).toEqual(['alice']);
    expect(await q.count(alice)).toBe(1);
    expect(bobId).not.toBe((await store.list())[0].id);
  });

  it('旧无主记录仅引导内核账户或 admin 可重放，普通用户不能接手', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    await q.enqueue(req('历史无主'));
    expect(await q.count({ ...bob, kernel_user_id: 'u1' })).toBe(0);
    expect(await q.flush(async () => ({}), bob)).toEqual({ flushed: 0, failed: 0 });
    expect(await q.count({ ...bob, is_admin: true })).toBe(1);
    expect(await q.flush(async () => ({}), { ...bob, is_admin: true })).toEqual({ flushed: 1, failed: 0 });
  });
});

describe('FilePendingStore（落盘 + 重启可恢复）', () => {
  let dir = '';

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'memagent-pending-'));
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('写入落盘 → 新实例（模拟进程重启）仍能读回并重放', async () => {
    const first = fileStore(dir);
    const q1 = new PendingWrites(first);
    const id = await q1.enqueue({ ...req('重启不丢'), half_life_days: 30 });
    expect(id).toMatch(/^pend_/);
    expect(await first.count()).toBe(1);

    // 全新实例（内存态全部丢失），只靠磁盘恢复
    const afterRestart = fileStore(dir);
    const items = await afterRestart.list();
    expect(items).toHaveLength(1);
    expect(items[0].content).toBe('重启不丢');
    expect(items[0].half_life_days).toBe(30);

    const q2 = new PendingWrites(afterRestart);
    const seen: string[] = [];
    const out = await q2.flush(async (r) => { seen.push(r.content); return {}; });
    expect(out).toEqual({ flushed: 1, failed: 0 });
    expect(seen).toEqual(['重启不丢']);
    expect(await afterRestart.count()).toBe(0);
  });

  it('P2-19：损坏 / 半写 / 缺 payload 的 JSON 被隔离并记 issue，不阻断其它条目重放', async () => {
    const store = fileStore(dir);
    await writeFile(join(dir, 'pending-corrupt.json'), '{not-json', 'utf8');
    await writeFile(join(dir, 'pending-nopayload.json'), JSON.stringify({ schema: 'memagent.pending.v1' }), 'utf8');
    await new PendingWrites(store).enqueue(req('完好条目'));
    // enqueue 自身的去重检查会先 list 一次：issue 在该次 list 里产生，下一次 list 会清空重报集合。
    const issues = store.issues();
    const items = await store.list();
    expect(items).toHaveLength(1);
    expect(items[0].content).toBe('完好条目');
    expect(issues.map((i) => i.file).sort()).toEqual(['pending-corrupt.json', 'pending-nopayload.json']);
    expect(issues.every((i) => i.action === 'quarantine' && i.error.length > 0)).toBe(true);
    const names = await readdir(dir);
    expect(names.filter((n) => /^pending-(corrupt|nopayload)\.json\.corrupt-\d+$/.test(n))).toHaveLength(2);
    // 已隔离：下一次 list 不再重复报同一条
    expect(await store.list()).toHaveLength(1);
    expect(store.issues()).toEqual([]);
  });

  it('空目录 / 目录不存在 → list 返回空数组，无异常', async () => {
    const empty = fileStore(join(dir, 'not-created-yet'));
    expect(await empty.list()).toEqual([]);
    expect(await empty.count()).toBe(0);
    expect(await new PendingWrites(empty).flush(async () => ({}))).toEqual({ flushed: 0, failed: 0 });
  });

  it('P0-2：磁盘上只有密文，且未注入加密器时拒绝构造（绝不回退明文）', async () => {
    const secretDir = join(dir, 'sealed-only');
    const store = fileStore(secretDir);
    await new PendingWrites(store).enqueue(req('绝不明文落盘的原文'));
    const names = await readdir(secretDir);
    expect(names).toHaveLength(1);
    const raw = await readFile(join(secretDir, names[0]), 'utf8');
    expect(raw).not.toContain('绝不明文落盘的原文');
    expect(JSON.parse(raw)).toMatchObject({ schema: 'memagent.pending.v1' });
    expect(() => new FilePendingStore(secretDir, undefined as never)).toThrow(/加密器/);
  });
});

describe('REQ-013 / C2 内容级幂等去重', () => {
  it('同 content 重复 enqueue → 返回同一 pending_id，不入队第二条', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const id1 = await q.enqueue(req('重复内容'));
    const id2 = await q.enqueue(req('重复内容'));
    expect(id2).toBe(id1); // 幂等：返回已有 id
    expect(await q.count()).toBe(1); // 不重复入队
    const items = await store.list();
    expect(items[0].content_hash).toBeDefined();
  });

  it('不同 content → 各自入队，互不影响', async () => {
    const q = new PendingWrites(new MemoryPendingStore());
    const a = await q.enqueue(req('内容A'));
    const b = await q.enqueue(req('内容B'));
    expect(a).not.toBe(b);
    expect(await q.count()).toBe(2);
  });

  it('flush 成功后 pending 清除；重发同 content 可再次入队（非永久屏蔽）', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const id1 = await q.enqueue(req('被消费'));
    await q.flush(async () => ({}));
    expect(await q.count()).toBe(0);
    const id2 = await q.enqueue(req('被消费'));
    expect(id2).not.toBe(id1); // 已清空，重新入队
    expect(await q.count()).toBe(1);
  });

  it('pending 语义不变：flush 失败时仍保留，不谎报成功', async () => {
    const q = new PendingWrites(new MemoryPendingStore());
    await q.enqueue(req('待解锁'));
    const failed = await q.flush(async () => { throw new Error('E_L0_LOCKED'); });
    expect(failed.flushed).toBe(0);
    expect(await q.count()).toBe(1); // 保留，绝不丢
  });
});

describe('RISK-03 count 只读无副作用（2026-12-17）', () => {
  it('count() 遇到损坏条目只跳过，不 rename 隔离、不产生 issue', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memagent-count-ro-'));
    try {
      const store = fileStore(dir);
      await writeFile(join(dir, 'pending-corrupt.json'), '{bad-json', 'utf8');
      await store.enqueue({
        id: 'good', status: 'pending', created_at: 1,
        content: 'ok', category: 'fact', project_id: 'P1', source_agent: 'test',
      });
      const namesBefore = (await readdir(dir)).sort();
      expect(await store.count()).toBe(1); // 跳过损坏条目，只数完好的一条
      const namesAfter = (await readdir(dir)).sort();
      expect(namesAfter).toEqual(namesBefore); // 文件系统未被改动：没有 .corrupt-* 生成
      expect(store.issues()).toEqual([]); // 也没有 issue 残留
      // 显式 list() 仍保留隔离行为（原契约不变）
      expect(await store.list()).toHaveLength(1);
      expect(store.issues().map((i) => i.file)).toEqual(['pending-corrupt.json']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('RISK-01 并发串行化（2026-12-17）', () => {
  it('并发 enqueue 同内容 → 只有一条入队（check-then-act 原子化）', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const ids = await Promise.all(Array.from({ length: 12 }, () => q.enqueue(req('并发同内容'))));
    expect(new Set(ids).size).toBe(1); // 全部返回同一 pending_id
    expect(await q.count()).toBe(1); // 队列里也只有一条
  });

  it('flush 重放期间并发 enqueue 同内容 → 不被误判 dup，重放后仍留在队列（不丢数据）', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const oldId = await q.enqueue(req('先入队'));

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let entered!: () => void;
    const inFlush = new Promise<void>((r) => { entered = r; });

    const flushing = q.flush(async () => {
      entered();
      await gate; // 卡在 writeFn 内部，模拟 flush 已 list 但尚未 remove 的窗口
      return {};
    });
    await inFlush; // 确认已进入 writeFn

    // flush 进行中并发入队同内容。注意：修复后 enqueue 会排队等锁，不能同步等它返回再 release，
    // 否则 writeFn 等 gate、enqueue 等锁 → 死锁。先发起（拿到 promise），release 后再统一 await。
    // 旧实现无锁：enqueue 会在此刻命中尚未移除的 dup 返回旧 id，随后被 flush 删掉 → 丢。
    const enqueuing = q.enqueue(req('先入队'));
    release();
    const [out, newId] = await Promise.all([flushing, enqueuing]);

    expect(out).toEqual({ flushed: 1, failed: 0 });
    expect(await q.count()).toBe(1); // 新写入没丢，等下次 flush 重放
    const items = await store.list();
    expect(items[0].id).toBe(newId); // 留在队列的是刚入队的新条目
    expect(items[0].id).not.toBe(oldId); // 且不是已被重放移除的旧条目
    expect(items[0].content).toBe('先入队');
  });

  it('enqueue 内部错误后锁仍释放，后续 enqueue 不卡死', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const original = store.enqueue.bind(store);
    let first = true;
    store.enqueue = async (item) => {
      if (first) { first = false; throw new Error('模拟入队失败'); }
      return original(item);
    };
    await expect(q.enqueue(req('会失败'))).rejects.toThrow('模拟入队失败');
    // 若锁未释放，下一句会永远挂起（测试超时）
    const id = await q.enqueue(req('恢复后'));
    expect(id).toMatch(/^pend_/);
    expect(await q.count()).toBe(1);
  });
});
