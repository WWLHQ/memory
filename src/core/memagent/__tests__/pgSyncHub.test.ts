// PgSyncHub（REQ-008 §2 Postgres 中枢落地）验收：与内存 SyncHub 语义一致 + pglite 落盘重启 + 引擎集成
// @vitest-environment node
// （pglite 仅存在于 Node 运行时，jsdom 客户端环境无法打包）
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PgSyncHub } from '../pgSyncHub.ts';
import { SyncHub, reconcile, sha256hex, syncDown, syncUp } from '../sync.ts';
import { InMemoryStorage } from '../storage.ts';
import type { Memory } from '../types.ts';

const NOW = 1_800_000_000_000;

function mem(o: Partial<Memory> = {}): Memory {
  return {
    mem_id: o.mem_id ?? `m${Math.random().toString(36).slice(2, 8)}`,
    project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L2', content: o.content ?? 'some sync content',
    decay_class: 'hot', pinned: false, locked: false, version: 1, created_at: NOW,
    updated_at: NOW,
    ...o,
  };
}

type TestRows = { rows: Record<string, unknown>[] };
type TestQuery = (sql: string, params?: unknown[]) => Promise<TestRows>;
type TestGate = (sql: string, params: unknown[] | undefined, run: () => Promise<TestRows>) => Promise<TestRows>;
interface TestTx { query: TestQuery }
interface TestDb {
  query: TestQuery;
  transaction?: <T>(callback: (tx: TestTx) => Promise<T>) => Promise<T>;
}

/** 同时覆盖普通 query 与事务 callback 内的 tx.query，便于注入确定性的提交延迟/失败。 */
function spyOnHubQueries(hub: PgSyncHub) {
  const holder = hub as unknown as { db: TestDb };
  const original = holder.db;
  let gate: TestGate = (_sql, _params, run) => run();
  const query = vi.fn<TestQuery>(async (sql, params) =>
    gate(sql, params, () => original.query(sql, params)));
  const transaction = vi.fn(async <T>(callback: (tx: TestTx) => Promise<T>): Promise<T> => {
    if (!original.transaction) throw new Error('当前后端不支持 transaction');
    return original.transaction((tx) => callback({
      query: async (sql, params) => gate(sql, params, () => tx.query(sql, params)),
    }));
  });
  holder.db = new Proxy(original, {
    get(target, property, receiver) {
      if (property === 'query') return query;
      if (property === 'transaction') return transaction;
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return {
    query,
    setGate(next: TestGate) { gate = next; },
    restore() { holder.db = original; },
  };

}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('PgSyncHub 与内存 SyncHub 语义一致', () => {
  let hub: PgSyncHub;

  beforeEach(async () => {
    hub = new PgSyncHub();
    await hub.init();
  });
  afterEach(async () => {
    await hub.close();
  });

  it('push 全分支：create / dedup / ahead 覆盖 / behind 跳过 / LWW / conflict 挂队列', async () => {
    // create
    expect(await hub.push(mem({ mem_id: 'm1', content: 'first note' }), 'desktop')).toBe('applied');
    // 同 mem_id 同内容重推（equal + version 相同）→ 非 ahead 非并发，behind? equal+version 相等 → 落到 LWW/conflict 分支前……
    // 内存版语义：equal 且 version 相同 → updated_at 相同 → conflict。此处先验证 dedup（不同 mem_id 同内容）
    expect(await hub.push(mem({ mem_id: 'm2', content: 'first note' }), 'web')).toBe('dedup');

    // ahead：本端时钟占优 → 覆盖 applied
    expect(await hub.push(mem({ mem_id: 'm1', content: 'second note', vclock: { desktop: 2 }, version: 2, updated_at: NOW + 1000 }), 'desktop')).toBe('applied');
    // behind：落后中枢 → behind（D2：同步层据此保留本地不动，只做下行拉取）
    expect(await hub.push(mem({ mem_id: 'm1', content: 'stale note', vclock: { desktop: 1 }, version: 1 }), 'desktop')).toBe('behind');

    // concurrent + 本端 updated_at 更晚 → LWW 胜，败者 archived 留档（首推带 desktop 分量，二推 mobile 分量 → concurrent）
    expect(await hub.push(mem({ mem_id: 'm3', content: 'base v1', vclock: { desktop: 1 } }), 'desktop')).toBe('applied');
    expect(await hub.push(mem({ mem_id: 'm3', content: 'later local edit', vclock: { mobile: 1 }, version: 2, updated_at: NOW + 5000 }), 'mobile')).toBe('lww');
    const rec3 = await hub.reconcile({ team_id: 't1' });
    expect(rec3.items.find((m) => m.mem_id === 'm3')!.content).toBe('later local edit');
    expect(rec3.losers.some((m) => m.mem_id === 'm3' && m.decay_class === 'archived')).toBe(true);

    // concurrent + 镜像更晚 → behind（本地败者留档，本端不再覆盖中枢）
    expect(await hub.push(mem({ mem_id: 'm4', content: 'remote wins base', vclock: { desktop: 1 } }), 'desktop')).toBe('applied');
    expect(await hub.push(mem({ mem_id: 'm4', content: 'earlier local edit', vclock: { mobile: 1 }, version: 2, updated_at: NOW - 5000 }), 'mobile')).toBe('behind');
    const rec4 = await hub.reconcile({ team_id: 't1' });
    expect(rec4.items.find((m) => m.mem_id === 'm4')!.content).toBe('remote wins base');
    expect(rec4.losers.filter((m) => m.mem_id === 'm4')).toHaveLength(1);

    // concurrent + updated_at 相同 → 9.7 裁决队列（首推带 desktop 分量，二推 mobile 分量 → concurrent）
    expect(await hub.push(mem({ mem_id: 'm5', content: 'conflicted base', vclock: { desktop: 1 } }), 'desktop')).toBe('applied');
    expect(await hub.push(mem({ mem_id: 'm5', content: 'parallel edit same ts', vclock: { mobile: 1 }, version: 2 }), 'mobile')).toBe('conflict');
    const pending = await hub.listConflicts();
    expect(pending).toHaveLength(1);
    expect(pending[0].mem_id).toBe('m5');
    // 裁决：local 胜 → 镜像更新 + 败者留档 + 出队
    await hub.resolve(pending[0].conflict_id, 'local');
    expect(await hub.listConflicts()).toHaveLength(0);
    const rec5 = await hub.reconcile({ team_id: 't1' });
    expect(rec5.items.find((m) => m.mem_id === 'm5')!.content).toBe('parallel edit same ts');
    expect(rec5.losers.some((m) => m.mem_id === 'm5')).toBe(true);
  });

  it('pull：since 增量 + team 隔离 + preference user 过滤 + 墓碑不下行', async () => {
    await hub.push(mem({ mem_id: 'a1', content: 'team one note', team_id: 't1' }), 'desktop');
    await hub.push(mem({ mem_id: 'b1', content: 'team two note', team_id: 't2' }), 'desktop');
    await hub.push(mem({ mem_id: 'p1', content: 'alice pref', team_id: 't1', category: 'preference', user_id: 'alice' }), 'desktop');

    const r1 = await hub.pull({ team_id: 't1' }, 0);
    expect(r1.items.map((m) => m.mem_id).sort()).toEqual(['a1', 'p1']);
    // user 隔离：bob 拉不到 alice 的偏好
    const rBob = await hub.pull({ team_id: 't1', user_id: 'bob' }, 0);
    expect(rBob.items.map((m) => m.mem_id)).toEqual(['a1']);
    // team 隔离：t2 只拉到 t2
    const r2 = await hub.pull({ team_id: 't2' }, 0);
    expect(r2.items.map((m) => m.mem_id)).toEqual(['b1']);
    // 增量：since=当前 cursor → 空
    const r3 = await hub.pull({ team_id: 't1' }, r1.cursor);
    expect(r3.items).toHaveLength(0);

    // LWW 产生墓碑 → 不下行
    await hub.push(mem({ mem_id: 'a1', content: 'a1 edited later', vclock: { mobile: 1 }, version: 2, updated_at: NOW + 2000 }), 'mobile');
    const r4 = await hub.pull({ team_id: 't1' }, 0);
    expect(r4.items.filter((m) => m.mem_id === 'a1')).toHaveLength(1);
    expect(r4.items.find((m) => m.mem_id === 'a1')!.content).toBe('a1 edited later');
  });

  it('reconcile：指纹不一致报 missing_local', async () => {
    const bad = mem({ mem_id: 'bad1', content: 'tampered content' });
    // 直接注入与内容不符的 sha256（模拟中枢数据被篡改）
    await hub.push({ ...bad, sha256: sha256hex('original content') }, 'desktop');
    const r = await hub.reconcile({ team_id: 't1' });
    expect(r.missing_local).toEqual(['bad1']);
  });

  it('审计：auditCount/auditsFrom 截取本轮（与内存版 audits.slice 语义一致）', async () => {
    expect(await hub.auditCount()).toBe(0);
    await hub.push(mem({ mem_id: 'm1', content: 'audit note one' }), 'desktop');
    const start = await hub.auditCount();
    expect(start).toBe(1);
    await hub.push(mem({ mem_id: 'm2', content: 'audit note two' }), 'desktop');
    const round = await hub.auditsFrom(start);
    expect(round).toHaveLength(1);
    expect(round[0].action).toBe('sync_up');
    expect(round[0].form).toBe('desktop');
  });

  it('并发：seq1 提交被延迟、seq2 先完成时，pull 不会把 seq1 永久跳过', async () => {
    const probes = spyOnHubQueries(hub);
    let releaseFirstInsert: (() => void) | undefined;
    const firstInsertGate = new Promise<void>((resolve) => { releaseFirstInsert = resolve; });
    let insertCount = 0;
    probes.setGate(async (sql, _params, run) => {
      if (sql.startsWith('INSERT INTO hub_memories') && !sql.includes('#loser#')) {
        insertCount += 1;
        if (insertCount === 1) await firstInsertGate;
      }
      return run();
    });

    const first = hub.push(mem({ mem_id: 'slow-seq1', content: 'slow first commit' }), 'desktop');
    await vi.waitFor(() => expect(insertCount).toBe(1));
    let secondFinished = false;
    const second = hub.push(mem({ mem_id: 'fast-seq2', content: 'fast second commit' }), 'desktop');
    void second.then(() => { secondFinished = true; });

    // 给旧实现足够时间让 seq2 独立提交；事务实现下 seq2 必须等 seq1 释放游标行锁。
    await delay(500);
    const finishedBeforeRelease = secondFinished;
    // PGlite 可能让 pull 排在未提交事务之后，因此不能在释放 gate 前死等它。
    const beforeRelease = await Promise.race([
      hub.pull({ team_id: 't1' }, 0),
      delay(50).then(() => undefined),
    ]);
    releaseFirstInsert?.();
    await Promise.all([first, second]);

    // 客户端若采用释放前读到的 cursor，随后增量拉取仍必须拿到 seq1，不能因 cursor=2 永久漏掉。
    const observedCursor = beforeRelease?.cursor ?? 0;
    const missed = await hub.pull({ team_id: 't1' }, observedCursor);
    expect(missed.items.map((m) => m.mem_id)).toContain('slow-seq1');
    // 修复后 seq2 不能越过未提交的 seq1 先完成。
    expect(finishedBeforeRelease).toBe(false);
    const all = await hub.pull({ team_id: 't1' }, 0);
    expect(all.items.map((m) => m.mem_id).sort()).toEqual(['fast-seq2', 'slow-seq1']);
    const after = await hub.pull({ team_id: 't1' }, all.cursor);
    expect(after.items).toHaveLength(0);
    probes.restore();
  }, 20_000);

  it('pull 一致性：增量行读取后发生新提交，返回的 cursor 不得越过本页行集', async () => {
    await hub.push(mem({ mem_id: 'snapshot-1', content: 'first snapshot row' }), 'desktop');
    const probes = spyOnHubQueries(hub);
    let markRowRead: (() => void) | undefined;
    const rowRead = new Promise<void>((resolve) => { markRowRead = resolve; });
    let releaseRows: (() => void) | undefined;
    const rowsGate = new Promise<void>((resolve) => { releaseRows = resolve; });
    let armed = true;
    probes.setGate(async (sql, _params, run) => {
      const isPullRows = sql.includes('is_loser = false') && sql.includes('version_seq > $2');
      const result = await run();
      if (armed && isPullRows) {
        armed = false;
        markRowRead?.();
        await rowsGate;
      }
      return result;
    });

    const pulling = hub.pull({ team_id: 't1' }, 0);
    await rowRead;
    await hub.push(mem({ mem_id: 'snapshot-2', content: 'commits during pull' }), 'desktop');
    releaseRows?.();
    const page = await pulling;

    expect(page.items.map((m) => m.mem_id)).toEqual(['snapshot-1']);
    expect(page.cursor).toBe(1);
    const next = await hub.pull({ team_id: 't1' }, page.cursor);
    expect(next.items.map((m) => m.mem_id)).toEqual(['snapshot-2']);
    expect(next.cursor).toBe(2);
    probes.restore();
  }, 20_000);

  it('失败回滚：memory/seen 已写后 audit 失败，cursor、行、seen、audit 全部回滚；重试不跳号', async () => {
    const probes = spyOnHubQueries(hub);
    let failed = false;
    probes.setGate(async (sql, _params, run) => {
      if (!failed && sql.startsWith('INSERT INTO hub_audits')) {
        failed = true;
        throw new Error('injected audit failure');
      }
      return run();
    });

    await expect(hub.push(mem({ mem_id: 'rollback-me', content: 'shared rollback content' }), 'desktop'))
      .rejects.toThrow('injected audit failure');
    expect(await hub.getCursor()).toBe(0);
    expect(await hub.auditCount()).toBe(0);
    expect(await hub.reconcile({ team_id: 't1' })).toMatchObject({ items: [], losers: [], missing_local: [] });
    const auditsBeforeRetry = await hub.auditCount(); // reconcile 的只读审计不属于失败 push

    probes.restore();
    // 使用相同内容换 mem_id：若失败事务的 hub_seen 未回滚，这里会被误判为 dedup。
    expect(await hub.push(mem({ mem_id: 'after-rollback', content: 'shared rollback content' }), 'desktop'))
      .toBe('applied');
    expect(await hub.getCursor()).toBe(1);
    const pulled = await hub.pull({ team_id: 't1' }, 0);
    expect(pulled.cursor).toBe(1);
    expect(pulled.items.map((m) => m.mem_id)).toEqual(['after-rollback']);
    expect(await hub.auditsFrom(auditsBeforeRetry)).toHaveLength(2); // sync_up + sync_down
  });

  it('resolve 多步原子：第二条记忆写入失败时，胜者 seq、败者行、出队与审计全部回滚', async () => {
    const base = mem({ mem_id: 'resolve-atomic', content: 'base', vclock: { desktop: 1 } });
    await hub.push(base, 'desktop');
    await hub.push({ ...base, content: 'winner edit', vclock: { desktop: 2 }, version: 2 }, 'desktop');
    await hub.push({ ...base, content: 'conflicting edit', vclock: { mobile: 1 }, version: 2 }, 'mobile');
    const [conflict] = await hub.listConflicts();
    expect(conflict).toBeDefined();
    const cursorBefore = await hub.getCursor();
    const auditsBefore = await hub.auditCount();

    const probes = spyOnHubQueries(hub);
    let armed = false;
    let resolveInsertCount = 0;
    probes.setGate(async (sql, _params, run) => {
      if (armed && sql.startsWith('INSERT INTO hub_memories')) {
        resolveInsertCount += 1;
        if (resolveInsertCount === 2) throw new Error('injected resolve loser failure');
      }
      return run();
    });
    armed = true;
    await expect(hub.resolve(conflict.conflict_id, 'local')).rejects.toThrow('injected resolve loser failure');
    armed = false;

    expect(await hub.getCursor()).toBe(cursorBefore);
    expect((await hub.listConflicts()).map((c) => c.conflict_id)).toContain(conflict.conflict_id);
    expect(await hub.auditCount()).toBe(auditsBefore);
    const afterFailure = await hub.reconcile({ team_id: 't1' });
    expect(afterFailure.items.find((m) => m.mem_id === 'resolve-atomic')?.content).toBe('winner edit');
    expect(afterFailure.losers).toHaveLength(0);

    probes.restore();
    await hub.resolve(conflict.conflict_id, 'local');
    expect(await hub.listConflicts()).toHaveLength(0);
    expect(await hub.getCursor()).toBe(cursorBefore + 2);
    const resolved = await hub.reconcile({ team_id: 't1' });
    expect(resolved.items.find((m) => m.mem_id === 'resolve-atomic')?.content).toBe('conflicting edit');
    expect(resolved.losers).toHaveLength(1);
  });
});

describe('PgSyncHub P2 页面能力（节点信息 / 已处理 / 两边都留 / 重建镜像）', () => {
  let hub: PgSyncHub;
  beforeEach(async () => { hub = new PgSyncHub(); await hub.init(); });
  afterEach(async () => { await hub.close(); });

  it('info：真实后端、版本、延迟与连接数；审计尾读按最近 N 条返回', async () => {
    await hub.push(mem({ mem_id: 'i1', content: 'info row 1' }), 'desktop');
    await hub.push(mem({ mem_id: 'i2', content: 'info row 2' }), 'desktop');
    const info = await hub.info();
    expect(info.backend).toBe('pglite');
    expect(info.endpoint).toMatch(/^pglite:\/\//);
    expect(info.version).toMatch(/PostgreSQL/i);
    expect(info.latency_ms).not.toBeNull();
    const tail = await hub.auditsTail(1, 't1');
    expect(tail).toHaveLength(1);
    expect(tail[0].action).toBe('sync_up');
  }, 15_000);

  it('两边都留：原子生成两个新 id、原记录转墓碑；listResolved 带 winner/by/时间', async () => {
    await hub.push(mem({ mem_id: 'bf1', content: 'desk side', vclock: { desktop: 1 }, version: 1 }), 'desktop');
    await hub.push(mem({ mem_id: 'bf1', content: 'web side', vclock: { web: 1 }, version: 2 }), 'web');
    const [c] = await hub.listConflicts('t1');
    expect(c).toBeTruthy();
    const r = await hub.resolve(c.conflict_id, 'both', 'admin');
    expect(r).toMatchObject({ status: 'resolved', winner: 'both' });
    expect(r.mem_ids).toHaveLength(2);
    expect(new Set(r.mem_ids).size).toBe(2);
    const mirror = await hub.reconcile({ team_id: 't1' });
    expect(mirror.items.find((m) => m.mem_id === 'bf1')?.deleted).toBe(true);
    const a = mirror.items.find((m) => m.mem_id === r.mem_ids[0]);
    const b = mirror.items.find((m) => m.mem_id === r.mem_ids[1]);
    expect(a?.tags).toContain('sync-src:local');
    expect(b?.tags).toContain('sync-src:remote');
    const history = await hub.listResolved('t1', 10);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ conflict_id: c.conflict_id, status: 'resolved', resolved_by: 'admin' });
    expect(history[0].resolution?.winner).toBe('both');
    // 再裁决必须明确 already_resolved，不静默成功
    expect((await hub.resolve(c.conflict_id, 'local', 'admin')).status).toBe('already_resolved');
  }, 15_000);

  it('rebuildMirror：清空本团队镜像/败者/冲突/幂等账本并落 rebuild 审计，其他团队不受影响', async () => {
    await hub.push(mem({ mem_id: 'rb1', team_id: 't1', content: 'team one' }), 'desktop');
    await hub.push(mem({ mem_id: 'rb2', team_id: 't2', content: 'team two' }), 'desktop');
    await hub.push(mem({ mem_id: 'rb-cf', team_id: 't1', content: 'base', vclock: { desktop: 1 }, version: 1 }), 'desktop');
    await hub.push(mem({ mem_id: 'rb-cf', team_id: 't1', content: 'parallel', vclock: { web: 1 }, version: 2 }), 'web');
    const deleted = await hub.rebuildMirror('t1', 'admin');
    expect(deleted.memories).toBeGreaterThanOrEqual(2);
    expect(deleted.conflicts).toBe(1);
    expect((await hub.reconcile({ team_id: 't1' })).items).toHaveLength(0);
    expect(await hub.listConflicts('t1')).toHaveLength(0);
    expect(await hub.listResolved('t1')).toHaveLength(0);
    expect((await hub.reconcile({ team_id: 't2' })).items.map((m) => m.mem_id)).toContain('rb2');
    const audits = await hub.auditsTail(5, 't1');
    expect(audits.some((a) => a.detail?.rebuild === true)).toBe(true);
  }, 15_000);
});

describe('PgSyncHub 落盘持久化（dataDir）', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = join(tmpdir(), `pglite-hub-test-${randomUUID()}`);
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('close 后重开同 dataDir：镜像 / 幂等账本 / 游标 / 冲突队列全部保留', async () => {
    const hub1 = new PgSyncHub(dataDir);
    await hub1.init();
    await hub1.push(mem({ mem_id: 'keep1', content: 'persisted note', team_id: 't1' }), 'desktop');
    // 挂一个冲突再 resolve，验证冲突队列状态也落盘（首推带 desktop 分量，二推 mobile 分量 → concurrent + 同 ts → conflict）
    await hub1.push(mem({ mem_id: 'cf1', content: 'conflict base', team_id: 't1', vclock: { desktop: 1 }, version: 1 }), 'desktop');
    await hub1.push(mem({ mem_id: 'cf1', content: 'parallel same ts', team_id: 't1', vclock: { mobile: 1 }, version: 2 }), 'mobile');
    const pending = await hub1.listConflicts();
    expect(pending).toHaveLength(1);
    const cursorBefore = await hub1.getCursor();
    expect(cursorBefore).toBeGreaterThan(0);
    await hub1.close();

    const hub2 = new PgSyncHub(dataDir);
    await hub2.init();
    // 镜像保留
    const rec = await hub2.reconcile({ team_id: 't1' });
    expect(rec.items.map((m) => m.mem_id)).toContain('keep1');
    // 幂等账本保留：同内容不同 mem_id 仍去重
    expect(await hub2.push(mem({ mem_id: 'other-id', content: 'persisted note', team_id: 't1' }), 'web')).toBe('dedup');
    // 游标单调保留（不回卷）
    expect(await hub2.getCursor()).toBe(cursorBefore);
    await hub2.push(mem({ mem_id: 'after-restart', content: 'post restart', team_id: 't1' }), 'desktop');
    expect(await hub2.getCursor()).toBe(cursorBefore + 1);
    // 冲突队列保留 + 可继续裁决
    expect(await hub2.listConflicts()).toHaveLength(1);
    await hub2.resolve(pending[0].conflict_id, 'remote');
    expect(await hub2.listConflicts()).toHaveLength(0);
    await hub2.close();
  }, 20_000); // PGlite(WASM) 启停在慢盘/并行负载下可超 5s 默认值
});

describe('PgSyncHub × 三端引擎集成（syncUp/syncDown/reconcile）', () => {
  it('桌面→中枢→Web 全链路 + 与内存版同路径结果一致', async () => {
    // PgSyncHub 路径
    const pgHub = new PgSyncHub();
    await pgHub.init();
    const desk1 = new InMemoryStorage();
    await desk1.putMemory(mem({ mem_id: 'e1', content: 'engine flow note' }));
    await desk1.putMemory(mem({ mem_id: 'e2', content: 'second note' }));
    const up1 = await syncUp(desk1, pgHub, 'desktop');
    expect(up1.applied).toBe(2);
    expect(up1.audits.length).toBe(2);
    const web1 = new InMemoryStorage();
    const down1 = await syncDown(pgHub, web1, { team_id: 't1' }, 0);
    expect(down1.pulled).toBe(2);
    expect((await web1.getMemory('e2'))!.content).toBe('second note');
    await pgHub.close();

    // 内存版同路径（结果一致）
    const memHub = new SyncHub();
    const desk2 = new InMemoryStorage();
    await desk2.putMemory(mem({ mem_id: 'e1', content: 'engine flow note' }));
    await desk2.putMemory(mem({ mem_id: 'e2', content: 'second note' }));
    const up2 = await syncUp(desk2, memHub, 'desktop');
    expect(up2.applied).toBe(up1.applied);
    const web2 = new InMemoryStorage();
    const down2 = await syncDown(memHub, web2, { team_id: 't1' }, 0);
    expect(down2.pulled).toBe(down1.pulled);
    expect((await web2.getMemory('e2'))!.content).toBe((await web1.getMemory('e2'))!.content);

    // reconcile 引擎 × PgSyncHub：全量补漏
    const pgHub2 = new PgSyncHub();
    await pgHub2.init();
    await pgHub2.push(mem({ mem_id: 'only-hub', content: 'hub only note' }), 'desktop');
    const fresh = new InMemoryStorage();
    const rc = await reconcile(pgHub2, fresh, { team_id: 't1' });
    expect(rc.backfilled).toBe(1);
    expect((await fresh.getMemory('only-hub'))!.content).toBe('hub only note');
    await pgHub2.close();
  }, 20_000); // 同上：两次 PGlite 启停，慢盘/并行下超 5s
});

describe('PgSyncHub B1 多机硬过滤（multiTenant + canonicalTenant）', () => {
  const canon = { team_id: 't-canon', enterprise_id: 'e1', user_id: 'u1' };

  it('规范团队正常读写；跨机伪造 team_id 的 push/pull/reconcile 全部 fail-closed 拒绝', async () => {
    const hub = new PgSyncHub(undefined, { multiTenant: true, canonicalTenant: canon });
    await hub.init();
    // 规范团队：正常
    expect(await hub.push(mem({ mem_id: 'c1', team_id: 't-canon', content: 'canon note' }), 'desktop')).toBe('applied');
    const r = await hub.pull({ team_id: 't-canon' }, 0);
    expect(r.items.map((m) => m.mem_id)).toContain('c1');
    expect((await hub.reconcile({ team_id: 't-canon' })).items.map((m) => m.mem_id)).toContain('c1');

    // 跨机伪造：push 拒（B1 入口拦截，中枢不落入侵者数据）
    await expect(hub.push(mem({ mem_id: 'evil1', team_id: 't-evil', content: 'intrusion' }), 'desktop'))
      .rejects.toThrow(/B1/);
    // 跨机伪造：pull 拒
    await expect(hub.pull({ team_id: 't-evil' }, 0)).rejects.toThrow(/B1/);
    // 跨机伪造：reconcile 拒
    await expect(hub.reconcile({ team_id: 't-evil' })).rejects.toThrow(/B1/);
    // 中枢确未落入侵者数据（规范团队视图里看不到 evil1）
    expect((await hub.reconcile({ team_id: 't-canon' })).items.map((m) => m.mem_id)).not.toContain('evil1');
    await hub.close();
  });

  it('未开 multiTenant（单机默认）：不做团队硬过滤，跨团队写入照常', async () => {
    const hub = new PgSyncHub(undefined); // 默认不启用 B1
    await hub.init();
    expect(await hub.push(mem({ mem_id: 'x1', team_id: 't-other', content: 'other team' }), 'desktop')).toBe('applied');
    const r = await hub.pull({ team_id: 't-other' }, 0);
    expect(r.items.map((m) => m.mem_id)).toContain('x1');
    await hub.close();
  });

  it('canonicalTenant 未传但 multiTenant=1：等效关闭（无基准比对），不误拒', async () => {
    const hub = new PgSyncHub(undefined, { multiTenant: true }); // 无 canonicalTenant
    await hub.init();
    expect(await hub.push(mem({ mem_id: 'y1', team_id: 't-any', content: 'any team' }), 'desktop')).toBe('applied');
    await hub.close();
  });
});
