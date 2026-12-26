// 批次44-D4：写入落盘兜底队列的单元契约（内存 / 文件实现 + flush 重放语义）
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryPendingStore, PendingWrites, MAX_PENDING_ATTEMPTS, type PendingWrite } from '../pendingWrites.ts';
import { createPendingCodec } from '../pendingCrypto.ts';
import { FilePendingStore } from '../pendingStoreFile.ts';

const codec = createPendingCodec(Buffer.alloc(32, 7));
const fileStore = (dir: string) => new FilePendingStore(dir, codec);

/** 批次148：flush 结果多了 deferred（退避窗口内未尝试）；断言一律按全字段比，防止漏计。 */
const flushResult = (flushed: number, failed: number, skipped = 0, deferred = 0) =>
  ({ flushed, failed, skipped, deferred });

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
    expect(out).toEqual(flushResult(1, 0));
    expect(seen).toEqual(['第一条']);
    expect(await q.count()).toBe(0);
  });

  it('队列为空 → flush 直接短路，不调用 writeFn', async () => {
    const q = new PendingWrites(new MemoryPendingStore());
    let called = 0;
    const out = await q.flush(async () => { called += 1; return {}; });
    expect(out).toEqual(flushResult(0, 0));
    expect(called).toBe(0);
  });

  it('重放失败（仍锁定）→ 该条保留、failed 计数，下次解锁可继续重放', async () => {
    const q = new PendingWrites(new MemoryPendingStore());
    await q.enqueue(req('锁定期写入'));
    const failed = await q.flush(async () => { throw new Error('[E_L0_LOCKED] 写密钥未解锁'); });
    expect(failed).toEqual(flushResult(0, 1));
    expect(await q.count()).toBe(1); // 绝不丢

    // 「仍锁定」不计失败次数、不进退避：解锁后立刻就能重放
    const ok = await q.flush(async () => ({}));
    expect(ok).toEqual(flushResult(1, 0));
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
    expect(out).toEqual(flushResult(2, 1));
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
    expect(out).toEqual(flushResult(1, 0));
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
    expect(await q.flush(async () => ({}), bob)).toEqual(flushResult(0, 0));
    expect(await q.count({ ...bob, is_admin: true })).toBe(1);
    expect(await q.flush(async () => ({}), { ...bob, is_admin: true })).toEqual(flushResult(1, 0));
  });

  it('批次148（BUG-06）：本机内核账户入队的条目对本机登录账号可见（否则状态栏谎报 0）', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    // 桌面默认令牌经 MCP 写入：created_by = 内核账户 u1
    await q.enqueue(req('桌面默认入口写入'), { user_id: 'u1', enterprise_id: 'e1', team_id: 't1' });
    // 成员 bob 登录后看队列：内核账户的条目算本机自己的
    const bobView = { ...bob, kernel_user_id: 'u1' };
    expect(await q.count(bobView)).toBe(1);
    // 但 bob 看不到「另一个真实登录账号 alice」的条目
    await q.enqueue(req('alice 的写入'), alice);
    expect(await q.count(bobView)).toBe(1);
    expect((await q.snapshot(bobView)).map((i) => i.content)).toEqual(['桌面默认入口写入']);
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
    expect(out).toEqual(flushResult(1, 0));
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
    expect(await new PendingWrites(empty).flush(async () => ({}))).toEqual(flushResult(0, 0));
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

    expect(out).toEqual(flushResult(1, 0));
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

describe('RISK-P1 跨实例锁共享（批次147）', () => {
  it('两个 PendingWrites 实例包同一 store：并发 enqueue 同内容也只入一条（锁按 store 共享，不按实例）', async () => {
    const store = new MemoryPendingStore();
    const q1 = new PendingWrites(store);
    const q2 = new PendingWrites(store); // 8202/8204 各自 new 的真实形态
    const ids = await Promise.all([
      ...Array.from({ length: 6 }, () => q1.enqueue(req('跨实例并发同内容'))),
      ...Array.from({ length: 6 }, () => q2.enqueue(req('跨实例并发同内容'))),
    ]);
    expect(new Set(ids).size).toBe(1); // 内容幂等在跨实例下仍然成立
    expect(await store.count()).toBe(1);
  });

  it('实例 A flush 期间实例 B enqueue 同内容：不被误删（跨实例不交错）', async () => {
    const store = new MemoryPendingStore();
    const q1 = new PendingWrites(store);
    const q2 = new PendingWrites(store);
    const oldId = await q1.enqueue(req('跨实例窗口'));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let entered!: () => void;
    const inFlush = new Promise<void>((r) => { entered = r; });
    const flushing = q1.flush(async () => { entered(); await gate; return {}; });
    await inFlush;
    // 修复前：q2 的锁与 q1 无关，enqueue 会在 remove 前命中 dup 返回旧 id，随后被 q1 删除 → 丢。
    const enqueuing = q2.enqueue(req('跨实例窗口'));
    release();
    const [out, newId] = await Promise.all([flushing, enqueuing]);
    expect(out.flushed).toBe(1);
    expect(newId).not.toBe(oldId);
    const left = await store.list();
    expect(left).toHaveLength(1);
    expect(left[0].id).toBe(newId);
  });
});

describe('批次147：失败留痕（BUG-P3）与重试上限（RISK-P2）', () => {
  it('非锁定失败 → attempts+1、last_error 留真因，条目保留；仍锁定失败不计次', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const id = await q.enqueue(req('会失败的写入'));

    // ① 仍锁定（E_L0_LOCKED）：预期状态，不计次、不留痕
    const locked = await q.flush(async () => { throw new Error('[E_L0_LOCKED] 写密钥未解锁'); });
    expect(locked).toEqual(flushResult(0, 1));
    let items = await store.list();
    expect(items[0].attempts).toBeUndefined();
    expect(items[0].last_error).toBeUndefined();
    expect(items[0].retry_not_before).toBeUndefined(); // 仍锁定不进退避

    // ② 真实失败：原因落盘可查，并进入退避
    const out = await q.flush(async () => { throw new Error('存储盘符不可写'); });
    expect(out).toEqual(flushResult(0, 1));
    items = await store.list();
    expect(items[0].attempts).toBe(1);
    expect(items[0].last_error).toContain('存储盘符不可写');
    expect(items[0].retry_not_before).toBeGreaterThan(Date.now());
    expect(items[0].id).toBe(id); // 条目没被删
  });

  it('批次148（RISK-03）：失败后进入退避窗口，窗口内 flush 不调 writeFn、不烧 attempts', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    await q.enqueue(req('退避目标'));
    await q.flush(async () => { throw new Error('磁盘暂时不可写'); });

    let called = 0;
    const out = await q.flush(async () => { called += 1; return {}; });
    expect(out).toEqual(flushResult(0, 0, 0, 1)); // deferred=1，一次都没试
    expect(called).toBe(0);
    expect((await store.list())[0].attempts).toBe(1); // 额度没被轮询烧掉

    // 把窗口推到过去（等价于等到点）→ 立刻可重试并成功
    const id = (await store.list())[0].id;
    await store.patch(id, { retry_not_before: 0 });
    expect(await q.flush(async () => ({}))).toEqual(flushResult(1, 0));
    expect(await q.count()).toBe(0);
  });

  it('连续失败达 MAX_PENDING_ATTEMPTS → skipped，不再调用 writeFn（不无限重试），条目保留可查', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const id = await q.enqueue(req('永远写不进去'));
    // 前 5 次：每次失败 attempts+1（每次先把退避窗口推到过去，模拟"时间到了"）
    for (let i = 1; i <= 5; i += 1) {
      await store.patch(id, { retry_not_before: 0 });
      const out = await q.flush(async () => { throw new Error(`第${i}次失败`); });
      expect(out.failed).toBe(1);
    }
    let items = await store.list();
    expect(items[0].attempts).toBe(5);
    // 第 6 次：跳过，不再重放（writeFn 一次都不被调）
    let called = 0;
    const out = await q.flush(async () => { called += 1; return {}; });
    expect(out).toEqual(flushResult(0, 0, 1, 0));
    expect(called).toBe(0);
    expect(await store.count()).toBe(1); // 条目保留，等人工处理
    items = await store.list();
    expect(items[0].id).toBe(id);
  });

  it('FilePendingStore.patch：密文条目原地更新后仍可读；旧明文条目 patch 后迁移为密文', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memagent-pending-patch-'));
    try {
      const store = fileStore(dir);
      const id = await new PendingWrites(store).enqueue(req('patch 目标'));
      await store.patch(id, { attempts: 2, last_error: '网络抖动' });
      const items = await store.list();
      expect(items[0].attempts).toBe(2);
      expect(items[0].last_error).toBe('网络抖动');
      expect(items[0].content).toBe('patch 目标'); // 其它字段不动
      // 磁盘上仍是密文
      const names = (await readdir(dir)).filter((n) => n.startsWith(`pending-${id}`));
      const raw = await readFile(join(dir, names[0]), 'utf8');
      expect(raw).not.toContain('patch 目标');

      // 旧明文条目：patch 一次即封存（绝不写回明文）
      const legacyId = 'pend_legacy';
      await writeFile(join(dir, `pending-${legacyId}.json`), JSON.stringify({
        id: legacyId, status: 'pending', created_at: 1,
        content: '旧明文条目', category: 'fact', project_id: 'P1', source_agent: 'test',
      }), 'utf8');
      await store.patch(legacyId, { attempts: 1, last_error: '旧条目也留痕' });
      const rawAfter = await readFile(join(dir, `pending-${legacyId}.json`), 'utf8');
      expect(rawAfter).not.toContain('旧明文条目');
      expect(JSON.parse(rawAfter)).toMatchObject({ schema: 'memagent.pending.v1' });
      const after = await store.list();
      const legacy = after.find((i) => i.id === legacyId);
      expect(legacy?.attempts).toBe(1);
      expect(legacy?.content).toBe('旧明文条目');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('BUG-13（批次178 专项）：patch 与 enqueue 共用 fsync 原子路径——写回后无 .tmp- 残留；坏条目失败不动原文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memagent-patch-atomic-'));
    try {
      const store = fileStore(dir);
      const id = await new PendingWrites(store).enqueue(req('patch 原子写'));
      await store.patch(id, { attempts: 3, last_error: '第一次失败' });
      const names = await readdir(dir);
      expect(names.filter((n) => n.includes('.tmp-'))).toEqual([]); // 成功路径不留半成品
      expect((await store.list())[0]).toMatchObject({ attempts: 3, last_error: '第一次失败' });
      // 损坏条目的 patch 必须显式失败，且原文件原样保留（不留 .tmp-、不改名）
      const badPath = join(dir, 'pending-bad.json');
      await writeFile(badPath, '{broken', 'utf8');
      await expect(store.patch('bad', { attempts: 1 })).rejects.toThrow(/JSON 解析失败/);
      expect(await readFile(badPath, 'utf8')).toBe('{broken');
      expect((await readdir(dir)).filter((n) => n.includes('.tmp-'))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('MemoryPendingStore.patch：不存在的 id 静默返回（与 remove 幂等口径一致）', async () => {
    const store = new MemoryPendingStore();
    await expect(store.patch('nope', { attempts: 1 })).resolves.toBeUndefined();
  });
});

describe('批次148：P1 修复回归', () => {
  it('BUG-02：相同正文写进不同项目 / 不同 category 时各自入队，绝不互相吞掉', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const base = req('同一段正文');
    const a = await q.enqueue({ ...base, project_id: 'P1' });
    const b = await q.enqueue({ ...base, project_id: 'P2' });
    const c = await q.enqueue({ ...base, project_id: 'P1', category: 'decision' });
    const aAgain = await q.enqueue({ ...base, project_id: 'P1' }); // 真正重复
    expect(new Set([a, b, c]).size).toBe(3); // 三个归属各得一条
    expect(aAgain).toBe(a); // 完全相同的写入仍然幂等
    expect(await q.count()).toBe(3);
  });

  it('BUG-16：指纹相同但正文不同的条目不会被误判成重复（碰撞不吞写）', async () => {
    // 先拿到"正文甲"的真实指纹
    const probeStore = new MemoryPendingStore();
    await new PendingWrites(probeStore).enqueue(req('正文甲'));
    const hash = (await probeStore.list())[0].content_hash;

    // 再让一个**正文不同**的条目带上同一个指纹（模拟 djb2 32 位碰撞）
    const store = new MemoryPendingStore();
    await store.enqueue({
      id: 'pend_forged', status: 'pending', created_at: 1,
      content: '正文乙', content_hash: hash,
      category: 'fact', project_id: 'P1', source_agent: 'mcp-test',
    });
    const q = new PendingWrites(store);
    const id = await q.enqueue(req('正文甲'));
    expect(id).not.toBe('pend_forged'); // 旧实现：命中指纹即返回别人的 id，本次写入静默消失
    expect(await q.count()).toBe(2);
  });

  it('BUG-01：FilePendingStore.enqueue 原子落盘——中途不产生可被误读的最终文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memagent-atomic-'));
    try {
      const store = fileStore(dir);
      await new PendingWrites(store).enqueue(req('原子写入'));
      const names = await readdir(dir);
      // 只有最终文件，没有残留的 .tmp-* 半成品
      expect(names.filter((n) => n.includes('.tmp-'))).toEqual([]);
      expect(names.filter((n) => /^pending-pend_.*\.json$/.test(n))).toHaveLength(1);
      expect((await store.list())[0].content).toBe('原子写入');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('BUG-01/BUG-10：读不到文件（EISDIR/EBUSY/EPERM）不得被当成损坏隔离', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memagent-busy-'));
    try {
      const store = fileStore(dir);
      await new PendingWrites(store).enqueue(req('被占用的条目'));
      const id = (await store.list())[0].id;
      // 造一个"名字像条目但读不出来"的东西（目录：Windows=EISDIR/EPERM，Linux=EISDIR）。
      // 旧实现会把任何读取失败都当损坏 rename 隔离——连目录都会被改名。
      const unreadable = join(dir, 'pending-unreadable.json');
      await mkdir(unreadable);

      const items = await store.list();
      expect(items.map((i) => i.id)).toEqual([id]); // 好条目照常读出
      expect(await readdir(unreadable)).toEqual([]); // 仍是个目录 → 没被改名隔离
      expect(store.issues().map((i) => `${i.file}:${i.action}`)).toEqual(['pending-unreadable.json:unreadable']);

      // 真损坏（JSON 解析失败）仍然隔离：不能被"读错不隔离"顺带放过
      await writeFile(join(dir, 'pending-corrupt.json'), '{broken', 'utf8');
      await store.list();
      expect(store.issues().map((i) => `${i.file}:${i.action}`).sort())
        .toEqual(['pending-corrupt.json:quarantine', 'pending-unreadable.json:unreadable']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('BUG-08：缺 content 的旧明文残档被隔离，而不是让只读摘要抛错', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memagent-shape-'));
    try {
      const store = fileStore(dir);
      await writeFile(join(dir, 'pending-broken.json'), JSON.stringify({
        id: 'broken', status: 'pending', created_at: 1, category: 'fact', project_id: 'P1',
        // 故意缺 content
      }), 'utf8');
      const items = await store.list();
      expect(items).toEqual([]); // 不进来
      const names = await readdir(dir);
      expect(names.some((n) => /^pending-broken\.json\.corrupt-\d+$/.test(n))).toBe(true);
      expect(store.issues().map((i) => i.file)).toEqual(['pending-broken.json']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('BUG-01：snapshot 是带锁只读路径，与 enqueue 串行且不改文件系统', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    await q.enqueue(req('快照条目'));
    const snap = await q.snapshot();
    expect(snap.map((i) => i.content)).toEqual(['快照条目']);
    // 按账户过滤
    expect(await q.snapshot({ user_id: 'someone-else' })).toEqual([]);
    expect(await q.count()).toBe(1);
  });
});

describe('批次149：P2/P3 修复回归', () => {
  /** 把一条打到重试上限（MAX_PENDING_ATTEMPTS 次非锁定失败），返回条目 id */
  async function exhaust(q: PendingWrites, store: MemoryPendingStore, content: string): Promise<string> {
    const id = await q.enqueue(req(content));
    for (let i = 0; i < MAX_PENDING_ATTEMPTS; i += 1) {
      await store.patch(id, { retry_not_before: 0 }); // 清退避窗口，强制本轮真尝试
      await q.flush(async () => { throw new Error(`第${i + 1}次失败`); });
    }
    return id;
  }

  it('BUG-03：达上限的条目可 resetForRetry 重置——attempts 归零、原因与退避窗口清空，下一轮真会再试', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const id = await exhaust(q, store, '死信条目');
    const before = (await store.list())[0];
    expect(before.attempts).toBe(MAX_PENDING_ATTEMPTS);
    expect(before.last_error).toBeTruthy();
    // 达上限后 flush 只 skipped，不再调 writeFn
    expect(await q.flush(async () => ({}))).toEqual(flushResult(0, 0, 1));

    expect(await q.resetForRetry(id)).toBe(true);
    const after = (await store.list())[0];
    expect(after.attempts).toBe(0);
    expect(after.last_error).toBeUndefined();
    expect(after.retry_not_before).toBeUndefined();

    // 重置后下一轮真的会再试（旧实现永久跳过）
    const sent: string[] = [];
    expect(await q.flush(async (r) => { sent.push(r.content); return {}; })).toEqual(flushResult(1, 0));
    expect(sent).toEqual(['死信条目']);
    expect(await q.count()).toBe(0);
  });

  it('BUG-03：dropOne 只删这条暂存条目，不动其它条目；不存在时返回 false（不是错误）', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const doomed = await exhaust(q, store, '要丢弃的');
    const keep = await q.enqueue(req('要保留的'));
    expect(await q.dropOne(doomed)).toBe(true);
    expect((await store.list()).map((i) => i.id)).toEqual([keep]);
    expect(await q.dropOne('pend_not_exist')).toBe(false);
  });

  it('BUG-03：重置与丢弃都按账户约束——非管理员不能操作别人的条目', async () => {
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const mine = await q.enqueue(req('我的'), { user_id: 'alice', enterprise_id: 'e1', team_id: 't1' });
    const other = await q.enqueue(req('别人的'), { user_id: 'bob', enterprise_id: 'e1', team_id: 't1' });
    const alice = { user_id: 'alice', enterprise_id: 'e1', team_id: 't1' };
    expect(await q.resetForRetry(other, alice)).toBe(false);
    expect(await q.dropOne(other, alice)).toBe(false);
    expect(await q.resetForRetry(mine, alice)).toBe(true);
    expect((await store.list()).map((i) => i.id).sort()).toEqual([mine, other].sort());
  });

  it('BUG-05：加密失败（E_L0_SEAL_FAILED）不是「仍锁定」——必须计次并留真因', async () => {
    // 这条用例守的是 errors.ts 的判据：旧实现把 seal 失败重包成 E_L0_LOCKED，
    // 重放就按「仍锁定」处理（不计次、不留原因），条目既不暴露病因也永不进死信。
    const { isL0LockedError } = await import('../errors.ts');
    const { MemAgentError } = await import('../errors.ts');
    expect(isL0LockedError(new MemAgentError('E_L0_SEAL_FAILED', 'L0 加密失败：磁盘已满'))).toBe(false);
    // 跨 IPC 后只剩消息串的形态也要能区分
    expect(isL0LockedError(new Error('[E_L0_SEAL_FAILED] L0 加密失败：磁盘已满'))).toBe(false);
    expect(isL0LockedError(new Error('L0 加密失败：DEK 损坏'))).toBe(false);
    // 升级前的历史残档：旧实现写进审计/last_error 的是 `[E_L0_LOCKED] L0 加密失败：…`，
    // 这类**只按 code 判会被当「仍锁定」**——文本判据必须认得出它其实是加密失败。
    expect(isL0LockedError(new Error('[E_L0_LOCKED] L0 加密失败：磁盘已满'))).toBe(false);
    // 真正的未解锁仍然认
    expect(isL0LockedError(new MemAgentError('E_L0_LOCKED', 'L0 写密钥未解锁'))).toBe(true);
    expect(isL0LockedError(new Error('[E_L0_LOCKED] 写密钥未解锁'))).toBe(true);
  });

  it('BUG-05：seal 类失败计入 attempts 并写入 last_error（不再被当锁定静默重试）', async () => {
    const { MemAgentError } = await import('../errors.ts');
    const store = new MemoryPendingStore();
    const q = new PendingWrites(store);
    const id = await q.enqueue(req('加密会失败'));
    await q.flush(async () => { throw new MemAgentError('E_L0_SEAL_FAILED', 'L0 加密失败：磁盘已满'); });
    const it = (await store.list())[0];
    expect(it.id).toBe(id);
    expect(it.attempts).toBe(1);
    expect(it.last_error).toContain('加密失败');
    expect(typeof it.retry_not_before).toBe('number');
  });

  it('BUG-10：隔离/读不到必须回调留痕（旧实现零日志）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memagent-issue-log-'));
    const seen: { file: string; action: string }[] = [];
    try {
      const store = new FilePendingStore(dir, codec, (issue) => seen.push({ file: issue.file, action: issue.action }));
      // 真损坏 → quarantine 必须回调
      await writeFile(join(dir, 'pending-corrupt.json'), '{broken-json', 'utf8');
      await store.list();
      expect(seen.some((s) => s.file === 'pending-corrupt.json' && s.action === 'quarantine')).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('R-02：patch 按 ID 串行化 + 吞错收窄', () => {
  it('同 ID 并发 patch 串行执行，attempts 不丢更新（读改写不再交错）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pending-b8-'));
    try {
      const store = fileStore(dir);
      const q = new PendingWrites(store);
      const id = await q.enqueue(req('并发 patch 目标'));
      // 并发发 10 个 patch：旧实现并发读改写会互相覆盖只剩 1 次；新实现按 ID 串行，10 次全保留
      await Promise.all(Array.from({ length: 10 }, (_, i) =>
        store.patch(id, { attempts: i + 1, last_error: `e${i}` })));
      const items = await store.list();
      expect(items).toHaveLength(1);
      expect(items[0].attempts).toBe(10);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('目标不存在（ENOENT）幂等静默；JSON 损坏上抛不再吞掉', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pending-b8-'));
    try {
      const store = fileStore(dir);
      await expect(store.patch('pend_not_exist', { attempts: 1 })).resolves.toBeUndefined();
      // 伪造一个 JSON 损坏条目 → patch 必须上抛（旧实现静默 return）
      const badPath = join(dir, 'pending-pend_bad.json');
      await writeFile(badPath, '{oops-not-json\n', 'utf8');
      await expect(store.patch('pend_bad', { attempts: 1 })).rejects.toThrow(/JSON 解析失败/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
