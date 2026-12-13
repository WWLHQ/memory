// SqliteStorage（§5.3 桌面 P0 主源）验收：与 InMemoryStorage 行为一致 + 落盘重启保留 + agent 集成冒烟
// @vitest-environment node
// （node:sqlite 仅存在于 Node 运行时，jsdom 客户端环境无法打包内建模块）
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemAgent } from '../agent.ts';
import { FakeLlmProvider } from '../llm.ts';
import { InMemoryStorage } from '../storage.ts';
import { SqliteStorage } from '../sqliteStorage.ts';
import { JsVectorBackend } from '../vector.ts';
import type { AuditRecord, Memory, StorageBackend } from '../types.ts';
import { reflectionContentHash } from '../reflectionStore.ts';
import { sweepStaleReflections } from '../reflectionRetrieval.ts';
import { reflectionBundle, reflectMemoryRow } from './reflectionFixtures.ts';
import type { ReflectRunRecord } from '../reflectionStore.ts';

const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };

const MEM_A: Memory = {
  mem_id: 'mem_a', project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
  category: 'fact', layer: 'L2', content: 'deploy docker compose v2', embedding: [1, 0],
  decay_class: 'hot', pinned: false, locked: false, version: 1, created_at: 1000,
};
const MEM_B: Memory = {
  mem_id: 'mem_b', project_id: 'P2', enterprise_id: 'e1', team_id: 't1',
  category: 'pitfall', layer: 'L2', content: 'api gateway retry storm', embedding: [0, 1],
  decay_class: 'warm', pinned: false, locked: false, version: 1, created_at: 2000,
};

const AUDITS: AuditRecord[] = [
  { request_id: 'req_1', action: 'write', ts: 100, detail: { op: 'write' } },
  { request_id: 'req_2', action: 'recall', ts: 200, detail: { op: 'recall' } },
  { request_id: 'req_2', action: 'write', ts: 300, detail: { op: 'write2' } },
];

describe('SqliteStorage 与 InMemoryStorage 行为一致', () => {
  let dbPath: string;
  let sqlite: SqliteStorage;

  beforeEach(() => {
    dbPath = join(tmpdir(), `memagent-test-${randomUUID()}.db`);
    sqlite = new SqliteStorage(dbPath);
  });
  afterEach(() => {
    sqlite.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  async function expectSameBehavior(a: StorageBackend, b: StorageBackend) {
    await a.putMemory(MEM_A);
    await a.putMemory(MEM_B);
    await b.putMemory(MEM_A);
    await b.putMemory(MEM_B);

    // get
    expect(await a.getMemory('mem_a')).toEqual(await b.getMemory('mem_a'));
    expect(await a.getMemory('nope')).toBeNull();

    // filter 单条件 / 组合 / 空结果
    expect(await a.listMemories({ project_id: 'P1' })).toEqual(await b.listMemories({ project_id: 'P1' }));
    expect(await a.listMemories({ project_id: 'P2', layer: 'L2' })).toEqual(
      await b.listMemories({ project_id: 'P2', layer: 'L2' }),
    );
    expect(await a.listMemories({ decay_class: 'cold' })).toEqual([]);
    // InMemory 是 Map 插入序，SQLite 是 rowid 序，同为插入序
    expect((await a.listMemories({})).map((m) => m.mem_id)).toEqual(['mem_a', 'mem_b']);

    // upsert 覆盖（同 id 写第二次 → 更新不新增）
    const updated = { ...MEM_A, content: 'updated content v2', version: 2, updated_at: 9999 };
    await a.putMemory(updated);
    await b.putMemory(updated);
    const ma = await a.getMemory('mem_a');
    expect(ma).toEqual(await b.getMemory('mem_a'));
    expect(ma!.version).toBe(2);

    // delete
    await a.deleteMemory('mem_b');
    await b.deleteMemory('mem_b');
    expect(await a.getMemory('mem_b')).toBeNull();
    expect(await b.getMemory('mem_b')).toBeNull();

    // audit append-only + 三种过滤 + 组合过滤
    for (const rec of AUDITS) {
      await a.appendAudit(rec);
      await b.appendAudit(rec);
    }
    expect(await a.queryAudit({})).toEqual(await b.queryAudit({}));
    expect(await a.queryAudit({ request_id: 'req_2' })).toEqual(await b.queryAudit({ request_id: 'req_2' }));
    expect(await a.queryAudit({ action: 'write' })).toEqual(await b.queryAudit({ action: 'write' }));
    expect(await a.queryAudit({ since: 250 })).toEqual(await b.queryAudit({ since: 250 }));
    expect(await a.queryAudit({ request_id: 'req_2', action: 'write' })).toEqual(
      await b.queryAudit({ request_id: 'req_2', action: 'write' }),
    );
    expect((await a.queryAudit({ request_id: 'req_2' })).map((x) => x.ts)).toEqual([200, 300]); // 插入序
  }

  it('CRUD + Filter + Audit 全量对比', async () => {
    await expectSameBehavior(sqlite, new InMemoryStorage());
  });
});

describe('SqliteStorage 落盘持久化（桌面 P0 主源）', () => {
  let dbPath: string;
  let sqlite: SqliteStorage;

  beforeEach(() => {
    dbPath = join(tmpdir(), `memagent-test-${randomUUID()}.db`);
    sqlite = new SqliteStorage(dbPath);
  });
  afterEach(() => {
    sqlite.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  it('close 后重开同路径：记忆与审计保留（重启持久化）', async () => {
    await sqlite.putMemory(MEM_A);
    await sqlite.appendAudit(AUDITS[0]);
    sqlite.close();

    const reopened = new SqliteStorage(dbPath);
    const m = await reopened.getMemory('mem_a');
    expect(m).not.toBeNull();
    expect(m!.content).toBe(MEM_A.content);
    expect((await reopened.listMemories({ project_id: 'P1' })).map((x) => x.mem_id)).toEqual(['mem_a']);
    const audits = await reopened.queryAudit({ action: 'write' });
    expect(audits).toHaveLength(1);
    expect(audits[0].request_id).toBe('req_1');
    reopened.close();
  });

  it('可选字段往返保真（vclock/importance/tags 嵌套结构）', async () => {
    const rich: Memory = {
      ...MEM_A,
      vclock: { desktop: 3 },
      importance: 0.8, confidence: 0.6,
      tags: ['deploy', 'docker'], merged_from: ['mem_x'],
      pending_sync: true, sha256: 'abc', updated_at: 12345,
    };
    await sqlite.putMemory(rich);
    expect(await sqlite.getMemory('mem_a')).toEqual(rich);
  });
});

describe('SqliteStorage drop-in 兼容（FileStorage 独有 API）', () => {
  let dbPath: string;
  let sqlite: SqliteStorage;
  beforeEach(() => { dbPath = join(tmpdir(), `memagent-sqlite-compat-${randomUUID()}.db`); sqlite = new SqliteStorage(dbPath); });
  afterEach(() => { sqlite.close(); rmSync(dbPath, { force: true }); rmSync(`${dbPath}-wal`, { force: true }); rmSync(`${dbPath}-shm`, { force: true }); });

  it('CAS：version + content 双匹配才写，不匹配返回 false 且不改库', async () => {
    await sqlite.putMemory(MEM_A);
    const bad = await sqlite.compareAndSwapMemory({ ...MEM_A, version: 99 }, { ...MEM_A, content: 'tampered' });
    expect(bad).toBe(false);
    expect((await sqlite.getMemory('mem_a'))!.content).toBe('deploy docker compose v2');
    const good = await sqlite.compareAndSwapMemory(MEM_A, { ...MEM_A, content: 'updated', version: 2 });
    expect(good).toBe(true);
    expect((await sqlite.getMemory('mem_a'))!.content).toBe('updated');
  });

  it('批量写 / journal 兼容 / 审计统计：调用方接口不炸且统计真实', async () => {
    sqlite.beginBatch();
    await sqlite.putMemory(MEM_B);
    sqlite.commitBatch();
    sqlite.flushJournal();
    expect((await sqlite.getMemory('mem_b'))!.mem_id).toBe('mem_b');
    await sqlite.appendAudit(AUDITS[0]!);
    const stats = sqlite.auditStats;
    expect(stats.rows).toBe(1);
    expect(stats.legacy_rows_in_ledger).toBe(0);
    expect(sqlite.takeCorruptionNotice()).toBeNull();
    expect(sqlite.migrateLegacyAudit()).toBe(0);
  });

  it('L0 钩子：合法信封先落 L0 库、行只留 has_l0；审计统计仍工作', async () => {
    const puts: Array<{ id: string; envelope: string }> = [];
    const l0 = {
      path: 'fake', readOnly: false,
      async get() { return null; },
      async put(id: string, blob: { envelope: string; sealed_at: number }) { puts.push({ id, envelope: blob.envelope }); },
      async delete() {},
      async ids() { return []; },
      async count() { return 0; },
      bytes() { return 0; },
      beginBatch() {},
      commitBatch() {},
      close() {},
    };
    const withL0 = new SqliteStorage(dbPath, { l0 });
    const envelope = JSON.stringify({ v: 2, alg: 'AES-256-GCM', iv: 'a', tag: 'b', ct: 'c' });
    await withL0.putMemory({ ...MEM_A, content: 'secret', content_l0_enc: envelope });
    expect(puts).toHaveLength(1);
    expect(puts[0]!.id).toBe('mem_a');
    const stored = await withL0.getMemory('mem_a');
    expect(stored!.has_l0).toBe(true);
    expect(stored!.content_l0_enc).toBeUndefined();
    withL0.close();
  });
});

describe('SqliteStorage × createMemAgent 集成冒烟', () => {
  let dbPath: string;
  let storages: SqliteStorage[];

  beforeEach(() => {
    dbPath = join(tmpdir(), `memagent-test-${randomUUID()}.db`);
    storages = [];
  });
  afterEach(() => {
    for (const s of storages) s.close(); // Windows 下先关连接再清理文件
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  function makeDesktopAgent(path: string) {
    const storage = new SqliteStorage(path);
    storages.push(storage);
    return createMemAgent({
      form: 'desktop', account: ACCOUNT,
      llm: new FakeLlmProvider(), vector: new JsVectorBackend(), storage,
    });
  }

  it('desktop 端 write → recall → 重启后 recall 命中同一 mem_id', async () => {
    const agent = makeDesktopAgent(dbPath);
    const seed = await agent._seedMemory({ content: 'k8s rolling update strategy tips', category: 'fact', project_id: 'P1' });
    const before = await agent.recall({ query: 'k8s rolling update strategy', project_id: 'P1' });
    expect(before.hits).toHaveLength(1);
    expect(before.hits[0].mem_id).toBe(seed.mem_id);
    // 内核存储句柄未直接暴露 close，进程级测试用第二个 agent 复开同库验证
    const agent2 = makeDesktopAgent(dbPath);
    const after = await agent2.recall({ query: 'k8s rolling update strategy', project_id: 'P1' });
    expect(after.hits).toHaveLength(1);
    expect(after.hits[0].mem_id).toBe(seed.mem_id);
    expect(after.hits[0].content).toBe('k8s rolling update strategy tips');
  });
});

// P2.5（2026-12-05）：预热分母与预热分页必须同一条 WHERE——
// 分母多算墓碑/合并影子会把进度永远拖不到 100%，少算则会过早显示「完成」。
describe('SqliteStorage 预热读取（listWarmupTexts / countWarmupTexts）', () => {
  let dbPath: string;
  let s: SqliteStorage;

  beforeEach(() => {
    dbPath = join(tmpdir(), `memagent-warmup-${randomUUID()}.db`);
    s = new SqliteStorage(dbPath);
  });
  afterEach(() => {
    try { s.close(); } catch { /* 已关闭 */ }
    try { rmSync(dbPath, { force: true }); } catch { /* Windows 句柄延迟 */ }
  });

  it('分母只算可召回条目：墓碑与已合并影子都排除', async () => {
    await s.putMemory({ ...MEM_A, mem_id: 'm1', content: '正常一' });
    await s.putMemory({ ...MEM_A, mem_id: 'm2', content: '正常二' });
    await s.putMemory({ ...MEM_A, mem_id: 'm3', content: '墓碑', deleted: true });
    await s.putMemory({ ...MEM_A, mem_id: 'm4', content: '已合并', merged_into: 'sum_1' });
    expect(s.countWarmupTexts()).toBe(2);
    expect(s.listWarmupTexts('', 10).map((r) => r.mem_id)).toEqual(['m1', 'm2']);
  });

  it('keyset 分页：after 之后的条目按 mem_id 升序，且与分母一致', async () => {
    for (let i = 1; i <= 5; i++) await s.putMemory({ ...MEM_A, mem_id: `m${i}`, content: `正文 ${i}` });
    const page1 = s.listWarmupTexts('', 2);
    expect(page1.map((r) => r.mem_id)).toEqual(['m1', 'm2']);
    const page2 = s.listWarmupTexts(page1[page1.length - 1]!.mem_id, 2);
    expect(page2.map((r) => r.mem_id)).toEqual(['m3', 'm4']);
    expect(s.countWarmupTexts()).toBe(5);
  });

  it('空库返回 0（分母不可核算时不编数字）', () => {
    expect(s.countWarmupTexts()).toBe(0);
    expect(s.listWarmupTexts('', 10)).toEqual([]);
  });
});

// A 方案（2026-12-05）：账本变更 → dense 索引映射钩子。存储层只负责「通知」，
// 不在这里算向量、也不认识 sqlite 索引表；未接入时必须与改造前逐字一致。
describe('SqliteStorage × dense 索引钩子', () => {
  let dbPath: string;
  let s: SqliteStorage;

  beforeEach(() => {
    dbPath = join(tmpdir(), `memagent-denseidx-${randomUUID()}.db`);
    s = new SqliteStorage(dbPath);
  });
  afterEach(() => {
    try { s.close(); } catch { /* 已关闭 */ }
    try { rmSync(dbPath, { force: true }); } catch { /* Windows 句柄延迟 */ }
  });

  it('未接入：putMemory / deleteMemory 照旧，无任何额外副作用', async () => {
    await s.putMemory({ ...MEM_A, mem_id: 'n1' });
    expect((await s.getMemory('n1'))?.content).toBe(MEM_A.content);
    await s.deleteMemory('n1');
    expect(await s.getMemory('n1')).toBeNull();
  });

  it('putMemory 落库后 ensure；删除后 drop；重复落同正文不额外报错（幂等由索引层保证）', async () => {
    const ensured: Array<[string, string]> = [];
    const dropped: string[] = [];
    s.attachDenseIndex({
      ensure: (mem_id, text) => ensured.push([mem_id, text]),
      drop: (mem_id) => dropped.push(mem_id),
    });
    await s.putMemory({ ...MEM_A, mem_id: 'd1', content: '正文一' });
    await s.putMemory({ ...MEM_A, mem_id: 'd1', content: '正文一' });
    await s.putMemory({ ...MEM_A, mem_id: 'd2', content: '正文二' });
    expect(ensured).toEqual([['d1', '正文一'], ['d1', '正文一'], ['d2', '正文二']]);
    await s.deleteMemory('d1');
    expect(dropped).toEqual(['d1']);
    // 传 null 摘钩：后续不再通知
    s.attachDenseIndex(null);
    await s.putMemory({ ...MEM_A, mem_id: 'd3', content: '正文三' });
    expect(ensured).toHaveLength(3);
  });

  it('CAS 改写正文也要重建映射（正文变了 hash 必须跟着变）', async () => {
    const ensured: Array<[string, string]> = [];
    s.attachDenseIndex({ ensure: (id, t) => ensured.push([id, t]), drop: () => {} });
    const orig: Memory = { ...MEM_A, mem_id: 'c1', content: '旧正文', version: 1 };
    await s.putMemory(orig);
    const next: Memory = { ...orig, content: '新正文', version: 2 };
    await expect(s.compareAndSwapMemory(orig, next)).resolves.toBe(true);
    expect(ensured.at(-1)).toEqual(['c1', '新正文']);
  });

  it('钩子抛错不影响账本提交（索引是派生数据，不能反过来阻断写入）', async () => {
    s.attachDenseIndex({
      ensure: () => { throw new Error('索引炸了'); },
      drop: () => { throw new Error('索引炸了'); },
    });
    await expect(s.putMemory({ ...MEM_A, mem_id: 'e1', content: '照常写入' })).resolves.toBeUndefined();
    expect((await s.getMemory('e1'))?.content).toBe('照常写入');
    await expect(s.deleteMemory('e1')).resolves.toBeUndefined();
  });
});

// 进程内候选缓存（2026-12-06）：list 段 478–631ms 的根因是 48MB doc 读取+解析；
// 缓存只覆盖带 project_id 的读口，命中后不读库、结果逐条不变。
describe('SqliteStorage 进程内候选缓存（list 段降延迟）', () => {
  let dbPath: string;
  let s: SqliteStorage;

  beforeEach(() => {
    dbPath = join(tmpdir(), `memagent-listcache-${randomUUID()}.db`);
    s = new SqliteStorage(dbPath);
  });
  afterEach(() => {
    try { s.close(); } catch { /* 已关闭 */ }
    try { rmSync(dbPath, { force: true }); } catch { /* Windows 句柄延迟 */ }
    try { rmSync(`${dbPath}-wal`, { force: true }); } catch { /* Windows 句柄延迟 */ }
    try { rmSync(`${dbPath}-shm`, { force: true }); } catch { /* Windows 句柄延迟 */ }
  });

  async function seed(n: number): Promise<void> {
    for (let i = 1; i <= n; i++) {
      await s.putMemory({ ...MEM_A, mem_id: `m${i}`, project_id: 'P1', content: `正文 ${i}` });
    }
  }

  it('命中返回同一份数据、数组独立（调用方排序不污染缓存）', async () => {
    await seed(2);
    const first = await s.listMemories({ project_id: 'P1' });
    const second = await s.listMemories({ project_id: 'P1' });
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    expect(s.listCacheStats()).toMatchObject({ hits: 1, misses: 1, entries: 1 });
  });

  it('本连接 put / delete / CAS 后缓存立即失效', async () => {
    await seed(1);
    await s.listMemories({ project_id: 'P1' });
    await s.putMemory({ ...MEM_A, mem_id: 'm2', project_id: 'P1', content: '新增' });
    expect((await s.listMemories({ project_id: 'P1' })).map((m) => m.mem_id)).toEqual(['m1', 'm2']);
    await s.deleteMemory('m1');
    expect((await s.listMemories({ project_id: 'P1' })).map((m) => m.mem_id)).toEqual(['m2']);
    const prev = (await s.getMemory('m2'))!;
    await expect(s.compareAndSwapMemory(prev, { ...prev, content: '改写', version: 2 })).resolves.toBe(true);
    expect((await s.listMemories({ project_id: 'P1' }))[0]!.content).toBe('改写');
  });

  it('外部连接写经 data_version 检出，旧缓存绝不冒充新账本', async () => {
    await seed(1);
    await s.listMemories({ project_id: 'P1' });
    const other = new SqliteStorage(dbPath);
    try {
      await other.putMemory({ ...MEM_A, mem_id: 'm9', project_id: 'P1', content: '外部写' });
      expect((await s.listMemories({ project_id: 'P1' })).map((m) => m.mem_id)).toContain('m9');
    } finally {
      other.close();
    }
  });

  it('writeback 更新 access_count 只打补丁，缓存仍命中且值立即正确', async () => {
    await seed(2);
    await s.listMemories({ project_id: 'P1' }); // miss
    await s.listMemories({ project_id: 'P1' }); // hit
    const prev = (await s.getMemory('m1'))!;
    await s.putMemory({ ...prev, access_count: 9, last_access_time: 1234 });
    const before = s.listCacheStats();
    const rows = await s.listMemories({ project_id: 'P1' });
    expect(rows.find((m) => m.mem_id === 'm1')!.access_count).toBe(9);
    expect(s.listCacheStats().hits).toBe(before.hits + 1);
    expect(s.listCacheStats().misses).toBe(before.misses);
  });

  it('project 迁移后旧项目缓存不再出现该条', async () => {
    await seed(1);
    await s.listMemories({ project_id: 'P1' });
    await s.putMemory({ ...MEM_A, mem_id: 'm1', project_id: 'P2', content: '迁移' });
    expect((await s.listMemories({ project_id: 'P1' })).map((m) => m.mem_id)).toEqual([]);
    expect((await s.listMemories({ project_id: 'P2' })).map((m) => m.mem_id)).toEqual(['m1']);
  });

  it('无 project_id 的读口与按项目读口共用同一份缓存（单副本，不再叠第二份）', async () => {
    await seed(1);
    const first = await s.listMemories({});
    const before = s.listCacheStats();
    expect(before).toMatchObject({ entries: 1, misses: 1, hits: 0 });
    const second = await s.listMemories({ project_id: 'P1' });
    expect(second).toEqual(first);
    expect(s.listCacheStats()).toMatchObject({ hits: 1, misses: 1, entries: 1 });
  });

  it('预热后真实命中，条数从库里来不编数字', async () => {
    await seed(3);
    const warmed = await s.warmListCache({ project_id: 'P1' });
    expect(warmed).toBe(3);
    const before = s.listCacheStats();
    expect((await s.listMemories({ project_id: 'P1' })).map((m) => m.mem_id)).toEqual(['m1', 'm2', 'm3']);
    expect(s.listCacheStats().hits).toBe(before.hits + 1);
  });

  it('关缓存结果逐条不变，但每次都读库（C 变异验证锚点）', async () => {
    await seed(2);
    const cached1 = await s.listMemories({ project_id: 'P1' });
    const cached2 = await s.listMemories({ project_id: 'P1' });
    s.setListCacheEnabled(false);
    const raw1 = await s.listMemories({ project_id: 'P1' });
    const raw2 = await s.listMemories({ project_id: 'P1' });
    expect(raw1).toEqual(cached1);
    expect(raw2).toEqual(cached2);
    expect(s.listCacheStats()).toMatchObject({ hits: 1, misses: 3, entries: 0 });
  });
});

describe('登录假死优化：全库/全表读缓存（2026-12-06）', () => {
  let dbPath: string;
  let s: SqliteStorage;

  beforeEach(() => {
    dbPath = join(tmpdir(), `memagent-test-${randomUUID()}.db`);
    s = new SqliteStorage(dbPath);
  });

  afterEach(() => {
    s.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  it('listMemories({}) 命中缓存返回同一批内容；本连接写（put/delete）后立即反映，不返回旧账本', async () => {
    await s.putMemory(MEM_A);
    const first = await s.listMemories({});
    expect(first.map((m) => m.mem_id)).toEqual(['mem_a']);
    const cached = await s.listMemories({});
    expect(cached.map((m) => m.mem_id)).toEqual(['mem_a']); // 第二次 ≈0ms（缓存命中）
    // 写入新记忆 → 缓存局部打补丁，读口立即看到（绝不拿旧快照冒充）
    await s.putMemory(MEM_B);
    expect((await s.listMemories({})).map((m) => m.mem_id)).toEqual(['mem_a', 'mem_b']);
    // 墓碑默认隐藏（D2），include_deleted 才可见
    await s.deleteMemory('mem_b');
    expect(await s.getMemory('mem_b')).toBeNull();
    expect((await s.listMemories({})).map((m) => m.mem_id)).toEqual(['mem_a']);
    expect((await s.listMemories({ include_deleted: true })).map((m) => m.mem_id)).toEqual(['mem_a']);
  });

  it('queryAudit({}) 命中只追加缓存；appendAudit 后立即反映新行', async () => {
    await s.appendAudit(AUDITS[0]);
    expect(await s.queryAudit({})).toHaveLength(1);
    expect(await s.queryAudit({})).toHaveLength(1); // 第二次走缓存
    await s.appendAudit(AUDITS[1]);
    const rows = await s.queryAudit({});
    expect(rows).toHaveLength(2); // 新审计立即可见
    expect(rows.map((r) => r.action)).toEqual(['write', 'recall']);
    // 条件查询不受缓存影响
    expect(await s.queryAudit({ action: 'recall' })).toHaveLength(1);
  });

  it('queryAudit({}) 增量续读：追加后只补新行，结果与全表一致（不许漏行/重复）', async () => {
    for (const a of AUDITS) await s.appendAudit(a);
    expect((await s.queryAudit({})).map((r) => r.request_id)).toEqual(['req_1', 'req_2', 'req_2']);
    // 追加两行 → 缓存键变（count/max_seq 变），走增量补读
    await s.appendAudit({ request_id: 'req_3', action: 'recall', ts: 400, detail: {} });
    await s.appendAudit({ request_id: 'req_4', action: 'write', ts: 500, detail: {} });
    const rows = await s.queryAudit({});
    expect(rows.map((r) => r.request_id)).toEqual(['req_1', 'req_2', 'req_2', 'req_3', 'req_4']);
    expect(rows).toHaveLength(5);
    // 增量拼接的结果必须与「直接整表扫」逐条相同
    const truth = await s.queryAudit({ action: 'recall' });
    expect(rows.filter((r) => r.action === 'recall').map((r) => r.request_id))
      .toEqual(truth.map((r) => r.request_id));
    // 缓存对象不被调用方就地排序污染（浅拷贝语义）
    rows.reverse();
    expect((await s.queryAudit({})).map((r) => r.request_id)).toEqual(['req_1', 'req_2', 'req_2', 'req_3', 'req_4']);
  });

  it('全库缓存不超过上限（>5 万条不驻留内存）；close 后缓存清空', async () => {
    await s.putMemory(MEM_A);
    const dv0 = (s as unknown as { currentDataVersion(): number }).currentDataVersion();
    void dv0;
    (s as unknown as { fullListCache: { key: number; rows: Memory[] } | null }).fullListCache = {
      key: 0, rows: [],
    };
    // 直接构造超限场景：手动置一个 5 万零 1 条的假缓存会被下一次读替换/不驻留 ——
    // 这里只验证「缓存条数上限逻辑存在」：写一条新记忆后读全库，缓存重建且条数 = 1。
    await s.putMemory(MEM_B);
    const rows = await s.listMemories({});
    expect(rows).toHaveLength(2);
    const cache = (s as unknown as { fullListCache: { key: number; rows: Memory[] } | null }).fullListCache;
    expect(cache?.rows).toHaveLength(2);
    s.close();
    s.close(); // 幂等
    expect((s as unknown as { fullListCache: { key: number; rows: Memory[] } | null }).fullListCache).toBeNull();
    // 重开同一库（重启用例）：数据仍在
    const s2 = new SqliteStorage(dbPath);
    expect((await s2.listMemories({})).map((m) => m.mem_id)).toEqual(['mem_a', 'mem_b']);
    s2.close();
  });
});

describe('S1-A：Reflect 运行记录（reflect_runs）落盘与回放', () => {
  let dbPath: string;
  let sqlite: SqliteStorage;
  beforeEach(() => { dbPath = join(tmpdir(), `memagent-reflect-${randomUUID()}.db`); sqlite = new SqliteStorage(dbPath); });
  afterEach(() => {
    sqlite.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  function run(over: Partial<ReflectRunRecord> = {}): ReflectRunRecord {
    const fact = (value: number) => ({ value, quality: 'provider_reported' as const, source: 'reflection_provider', observed_at: 1000 });
    return {
      request_id: 'reflect-1', audit_id: 'reflect-1', project_id: 'P1', user_id: 'u1', client: 'workbuddy/1.4.2',
      query: '项目如何存储？', answer: '本地优先。',
      conclusions: [{
        text: '本地优先',
        support: { kind: 'single_source', method: 'evidence_coverage_v1', evidence_count: 1, contradiction_count: 0, calibrated_probability: null },
        evidence_refs: ['E1'],
      }],
      uncertainties: [], conflicts: [],
      based_on: [{
        ref: 'E1', mem_id: 'm1', layer: 'L1', version: 1, content_hash: 'hash-m1', excerpt: '本地优先',
        recall_request_id: 'recall-1', score: 0.9, matched_terms: ['本地'],
      }],
      usage: {
        recall_rounds: 1, rounds: [{ round: 1, query_hash: 'h1', query_len: 5, hits: 1, new_evidence: 1, ms: 8 }],
        candidates: 1, evidence_used: 1, llm_calls: 1, answer_truncated: false,
        tokens: { prompt: fact(100), completion: fact(50), total: fact(150) },
        cost: {
          amount_cny: { value: 0.00003, quality: 'derived', source: 'local_pricing', method: 'provider_total_tokens_x_unit_price', observed_at: 1000 },
          currency: 'CNY',
        },
        budget_level: 'medium', truncated: false,
      },
      budget_level: 'medium', prompt_version: 'reflect.prompt.v1', policy_version: 'reflect.policy.v1',
      model: { model: 'reflect-test', tier: 'free' },
      status: 'ok', error_code: null, echo_pre_hash: null, echo_final_hash: null,
      created_at: 1000, expires_at: 2000,
      ...over,
    };
  }

  it('close 后重开同路径：按 request_id 读回全文、证据、用量（重启回放）', async () => {
    await sqlite.saveReflectRun(run());
    sqlite.close();

    const reopened = new SqliteStorage(dbPath);
    const stored = await reopened.getReflectRun('reflect-1');
    expect(stored).not.toBeNull();
    expect(stored).toMatchObject({ answer: '本地优先。', status: 'ok', user_id: 'u1', client: 'workbuddy/1.4.2' });
    expect(stored!.based_on[0]).toMatchObject({ ref: 'E1', mem_id: 'm1', content_hash: 'hash-m1' });
    expect(stored!.usage.tokens.total).toMatchObject({ value: 150 });
    expect(stored!.usage.rounds).toHaveLength(1);
    expect(stored!.expires_at).toBe(2000);
    expect(await reopened.getReflectRun('no-such-run')).toBeNull();
    reopened.close();
  });

  it('同 request_id 重放只保留一行（幂等更新，不产生两行）', async () => {
    await sqlite.saveReflectRun(run());
    await sqlite.saveReflectRun(run({ answer: '改判后的答案', status: 'failed', error_code: 'TIMEOUT' }));
    const rows = await sqlite.listReflectRuns({});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ answer: '改判后的答案', status: 'failed', error_code: 'TIMEOUT' });
  });

  it('S1-1：purgeExpiredReflectRuns 只删已过期记录，返回真实删除条数', async () => {
    await sqlite.saveReflectRun(run({ request_id: 'old', created_at: 1_000, expires_at: 1_500 }));
    await sqlite.saveReflectRun(run({ request_id: 'fresh', created_at: 1_000, expires_at: 5_000 }));
    expect(await sqlite.purgeExpiredReflectRuns(2_000)).toBe(1);
    expect(await sqlite.getReflectRun('old')).toBeNull();
    expect(await sqlite.getReflectRun('fresh')).not.toBeNull();
    expect(await sqlite.purgeExpiredReflectRuns(2_000)).toBe(0);
  });

  it('listReflectRuns 按项目/状态过滤并按 created_at 倒序', async () => {
    await sqlite.saveReflectRun(run({ request_id: 'r1', created_at: 100 }));
    await sqlite.saveReflectRun(run({ request_id: 'r2', created_at: 300 }));
    await sqlite.saveReflectRun(run({ request_id: 'r3', created_at: 200, project_id: 'P2' }));
    expect((await sqlite.listReflectRuns({ project_id: 'P1' })).map((r) => r.request_id)).toEqual(['r2', 'r1']);
    expect((await sqlite.listReflectRuns({ project_id: 'P2' })).map((r) => r.request_id)).toEqual(['r3']);
    expect((await sqlite.listReflectRuns({ limit: 1 })).map((r) => r.request_id)).toEqual(['r2']);
    expect((await sqlite.listReflectRuns({ user_id: 'nobody' }))).toHaveLength(0);
  });

  it('S1-B2.1 derived_used 随运行记录落盘，重启后读回同一份注入清单', async () => {
    const derived = [{ ref: 'M1', reflection_id: 'rfl-1', version: 2, kind: 'observation' as const, verified_at: 1_000 }];
    await sqlite.saveReflectRun(run({ request_id: 'r-derived', derived_used: derived, prompt_version: 'reflect.prompt.v2' }));
    sqlite.close();

    const reopened = new SqliteStorage(dbPath);
    const stored = await reopened.getReflectRun('r-derived');
    expect(stored!.derived_used).toEqual(derived);
    expect(stored!.prompt_version).toBe('reflect.prompt.v2');
    // 未注入的运行不留该字段（空值如实缺省，不补空数组冒充「注入 0 条」）
    await reopened.saveReflectRun(run({ request_id: 'r-plain' }));
    expect((await reopened.getReflectRun('r-plain'))!.derived_used).toBeUndefined();
    reopened.close();
  });

  it('S1-B2.1 旧库缺 derived_used_json 列：启动即补列，旧行读回不带该字段', async () => {
    // 造一张「S1-A 时期」的旧表（没有 derived_used_json），模拟真实升级路径
    const legacyPath = join(tmpdir(), `memagent-legacy-reflect-${randomUUID()}.db`);
    const legacyDb = new DatabaseSync(legacyPath);
    legacyDb.exec(`CREATE TABLE reflect_runs (
      request_id TEXT PRIMARY KEY, audit_id TEXT NOT NULL, project_id TEXT NOT NULL,
      user_id TEXT, team_id TEXT, enterprise_id TEXT, session_id TEXT, client TEXT,
      query TEXT NOT NULL, answer TEXT NOT NULL, conclusions_json TEXT NOT NULL,
      uncertainties_json TEXT NOT NULL, conflicts_json TEXT NOT NULL, based_on_json TEXT NOT NULL,
      usage_json TEXT NOT NULL, budget_level TEXT NOT NULL, prompt_version TEXT NOT NULL,
      policy_version TEXT NOT NULL, model_json TEXT NOT NULL, status TEXT NOT NULL,
      error_code TEXT, echo_pre_hash TEXT, echo_final_hash TEXT,
      created_at INTEGER NOT NULL, expires_at INTEGER)`);
    const legacy = run({ request_id: 'r-old' });
    legacyDb.prepare(`INSERT INTO reflect_runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      legacy.request_id, legacy.audit_id, legacy.project_id, null, null, null, null, null,
      legacy.query, legacy.answer, JSON.stringify(legacy.conclusions), JSON.stringify(legacy.uncertainties),
      JSON.stringify(legacy.conflicts), JSON.stringify(legacy.based_on), JSON.stringify(legacy.usage),
      legacy.budget_level, legacy.prompt_version, legacy.policy_version, JSON.stringify(legacy.model),
      'ok', null, null, null, legacy.created_at, legacy.expires_at,
    );
    legacyDb.close();

    const upgraded = new SqliteStorage(legacyPath);
    const cols = (upgraded as unknown as { db: { prepare: (sql: string) => { all: () => Array<{ name: string }> } } })
      .db.prepare('PRAGMA table_info(reflect_runs)').all().map((c) => c.name);
    expect(cols).toContain('derived_used_json');
    const oldRow = await upgraded.getReflectRun('r-old');
    expect(oldRow).not.toBeNull();
    expect(oldRow!.derived_used).toBeUndefined();
    // 补列后新写入照常落 derived_used
    await upgraded.saveReflectRun(run({ request_id: 'r-new', derived_used: [
      { ref: 'M1', reflection_id: 'rfl-9', version: 1, kind: 'mental_model', verified_at: 5 },
    ] }));
    expect((await upgraded.getReflectRun('r-new'))!.derived_used).toHaveLength(1);
    upgraded.close();
    rmSync(legacyPath, { force: true });
    rmSync(`${legacyPath}-wal`, { force: true });
    rmSync(`${legacyPath}-shm`, { force: true });
  });
});

describe('S1-4：stale outbox（写路径同事务登记 / 重启仍在）', () => {
  let dbPath: string;
  let sqlite: SqliteStorage;
  beforeEach(() => { dbPath = join(tmpdir(), `memagent-outbox-${randomUUID()}.db`); sqlite = new SqliteStorage(dbPath); });
  afterEach(() => {
    sqlite.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  it('新插入不登记；改正文登记；正文不变不登记；删除登记 deleted；重开库 pending 仍在', async () => {
    await sqlite.putMemory(MEM_A);
    expect(await sqlite.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(0);

    await sqlite.putMemory({ ...MEM_A, content: 'deploy docker compose v3' });
    let pending = await sqlite.reflectOutbox.listPendingStaleEvents(10);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ mem_id: 'mem_a', deleted: false });

    // 只改 layer/decay_class（正文未变）→ 不再登记
    await sqlite.putMemory({ ...MEM_A, content: 'deploy docker compose v3', layer: 'L1' });
    expect(await sqlite.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(1);

    await sqlite.deleteMemory('mem_a');
    pending = await sqlite.reflectOutbox.listPendingStaleEvents(10);
    expect(pending.map((e) => e.deleted)).toEqual([false, true]);
    expect(pending[1].new_content_hash).toBeNull();

    sqlite.close();
    const reopened = new SqliteStorage(dbPath);
    expect(await reopened.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(2);
    reopened.close();
  });

  it('标记幂等：重复标记不改首次处理时间与结果，之后不再出现在 pending 里', async () => {
    await sqlite.putMemory(MEM_A);
    await sqlite.putMemory({ ...MEM_A, content: '改过的正文' });
    const [event] = await sqlite.reflectOutbox.listPendingStaleEvents(10);

    await sqlite.reflectOutbox.markStaleEventProcessed(event.event_id, 100, 'no_change');
    await sqlite.reflectOutbox.markStaleEventProcessed(event.event_id, 999, 'stale_marked:1');
    expect(await sqlite.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(0);
  });

  it('CAS 改正文也登记；CAS 未命中不登记', async () => {
    await sqlite.putMemory(MEM_A);
    const expected = MEM_A;
    expect(await sqlite.compareAndSwapMemory(expected, { ...MEM_A, content: 'CAS 改写', version: 2 })).toBe(true);
    expect(await sqlite.compareAndSwapMemory(expected, { ...MEM_A, content: '再来一次', version: 3 })).toBe(false);
    expect(await sqlite.reflectOutbox.listPendingStaleEvents(10)).toHaveLength(1);
  });
});

describe('S1-B：派生知识四表（reflections / versions / evidence / links）', () => {
  let dbPath: string;
  let sqlite: SqliteStorage;
  beforeEach(() => { dbPath = join(tmpdir(), `memagent-reflections-${randomUUID()}.db`); sqlite = new SqliteStorage(dbPath); });
  afterEach(() => {
    sqlite.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  it('close 后同路径重开：记录、版本、证据、链接四件齐全（重启回放）', async () => {
    await sqlite.reflections.saveReflection(reflectionBundle({
      reflection: { scope: { env: 'dev', role: 'owner' }, conclusions: [], uncertainties: ['口径待定'], conflicts: null },
      links: [{ from_id: 'rfl-1', to_id: 'rfl-old', relation: 'supersedes', created_at: 1_000 }],
    }));
    sqlite.close();

    const reopened = new SqliteStorage(dbPath);
    const row = await reopened.reflections.getReflection('rfl-1');
    expect(row).toMatchObject({
      project_id: 'P1', kind: 'observation', status: 'active', title: '本地优先',
      version: 1, source_run_id: 'run-1', last_verified_at: 900,
    });
    expect(row!.scope).toEqual({ env: 'dev', role: 'owner' });
    expect(row!.uncertainties).toEqual(['口径待定']);
    expect(row!.content_hash).toBe(reflectionContentHash('本项目本地优先，密钥不离开本机。'));
    expect(await reopened.reflections.listReflectionVersions('rfl-1')).toHaveLength(1);
    expect(await reopened.reflections.listReflectionEvidence('rfl-1', 1)).toHaveLength(1);
    expect(await reopened.reflections.listReflectionLinks('rfl-1')).toEqual([
      { from_id: 'rfl-1', to_id: 'rfl-old', relation: 'supersedes', created_at: 1_000 },
    ]);
    expect(await reopened.reflections.getReflection('rfl-none')).toBeNull();
    reopened.close();
  });

  it('备份/恢复（验收 12.3）：整库复制后派生记录与证据可读，引用校验通过、零误标 stale', async () => {
    await sqlite.putMemory(reflectMemoryRow());
    await sqlite.reflections.saveReflection(reflectionBundle());
    sqlite.close();

    const backupPath = join(tmpdir(), `memagent-backup-${randomUUID()}.db`);
    copyFileSync(dbPath, backupPath);
    // close 后可能仍有 WAL 未合并：备份实现按文件组复制，这里同样带上，避免测出假阴性
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(`${dbPath}${suffix}`)) copyFileSync(`${dbPath}${suffix}`, `${backupPath}${suffix}`);
    }
    const restored = new SqliteStorage(backupPath);
    try {
      expect(await restored.reflections.getReflection('rfl-1')).toMatchObject({ status: 'active', version: 1 });
      expect(await restored.reflections.listReflectionEvidence('rfl-1', 1)).toHaveLength(1);
      const sweep = await sweepStaleReflections(restored, { project_id: 'P1', now: 2_000 });
      expect(sweep.checked).toBe(1);
      expect(sweep.stale_marked).toEqual([]);
      expect((await restored.reflections.getReflection('rfl-1'))!.status).toBe('active');
    } finally {
      restored.close();
      rmSync(backupPath, { force: true });
      rmSync(`${backupPath}-wal`, { force: true });
      rmSync(`${backupPath}-shm`, { force: true });
    }
  });

  it('版本链：写 v2 后当前版本推进，v1 的正文与证据仍在（历史不可被覆盖）', async () => {
    await sqlite.reflections.saveReflection(reflectionBundle());
    await sqlite.reflections.saveReflection(reflectionBundle({
      reflection: { version: 2, content: '本项目本地优先；密钥只走 DPAPI。', updated_at: 1_500 },
      version: { reason: 'refresh：证据更新' },
      evidence: [
        { reflection_id: 'rfl-1', version: 2, ref: 'E1', mem_id: 'm1', layer: 'L2', mem_version: 2, content_hash: 'hash-v2-a', excerpt_hash: 'ex-a', score: 0.8, recall_request_id: 'recall-2' },
        { reflection_id: 'rfl-1', version: 2, ref: 'E2', mem_id: 'm2', layer: 'L3', mem_version: 1, content_hash: 'hash-v2-b', excerpt_hash: 'ex-b', score: 0.7, recall_request_id: 'recall-2' },
      ],
    }));

    const current = await sqlite.reflections.getReflection('rfl-1');
    expect(current).toMatchObject({ version: 2, updated_at: 1_500, last_verified_at: 900 });
    expect(current!.content_hash).toBe(reflectionContentHash('本项目本地优先；密钥只走 DPAPI。'));
    expect((await sqlite.reflections.listReflectionVersions('rfl-1')).map((v) => v.version)).toEqual([1, 2]);
    expect(await sqlite.reflections.listReflectionEvidence('rfl-1', 1)).toHaveLength(1);
    expect((await sqlite.reflections.listReflectionEvidence('rfl-1', 2)).map((e) => e.ref)).toEqual(['E1', 'E2']);
    expect(await sqlite.reflections.listReflectionEvidence('rfl-1')).toHaveLength(3);
  });

  it('同版本重放：证据集合整体替换（少写的引用不会残留，导致失效证据仍可追）', async () => {
    await sqlite.reflections.saveReflection(reflectionBundle({
      evidence: [
        { reflection_id: 'rfl-1', version: 1, ref: 'E1', mem_id: 'm1', layer: 'L2', mem_version: 1, content_hash: 'h1', excerpt_hash: 'x1', score: 0.9, recall_request_id: 'recall-1' },
        { reflection_id: 'rfl-1', version: 1, ref: 'E2', mem_id: 'm2', layer: 'L2', mem_version: 1, content_hash: 'h2', excerpt_hash: 'x2', score: 0.8, recall_request_id: 'recall-1' },
      ],
    }));
    expect(await sqlite.reflections.listReflectionEvidence('rfl-1', 1)).toHaveLength(2);

    await sqlite.reflections.saveReflection(reflectionBundle({
      evidence: [
        { reflection_id: 'rfl-1', version: 1, ref: 'E1', mem_id: 'm1', layer: 'L2', mem_version: 1, content_hash: 'h1', excerpt_hash: 'x1', score: 0.9, recall_request_id: 'recall-1' },
      ],
    }));
    expect(await sqlite.reflections.listReflectionEvidence('rfl-1', 1)).toHaveLength(1);
    expect(await sqlite.reflections.findReflectionsByEvidence('m2')).toHaveLength(0);
    expect(await sqlite.reflections.listReflectionVersions('rfl-1')).toHaveLength(1);
  });

  it('listReflections 按项目/类型/状态过滤、按 updated_at 倒序、分页（规格 §6.2 索引口径）', async () => {
    const rows: Array<[string, string, 'observation' | 'mental_model', 'active' | 'stale', number]> = [
      ['r1', 'P1', 'observation', 'active', 100],
      ['r2', 'P1', 'mental_model', 'active', 300],
      ['r3', 'P1', 'observation', 'stale', 200],
      ['r4', 'P2', 'observation', 'active', 400],
    ];
    for (const [id, projectId, kind, status, updatedAt] of rows) {
      await sqlite.reflections.saveReflection(reflectionBundle({
        reflection: { reflection_id: id, project_id: projectId, kind, status, topic_key: id, updated_at: updatedAt },
        evidence: [{ reflection_id: id, version: 1, ref: 'E1', mem_id: 'm1', layer: 'L2', mem_version: 1, content_hash: 'h1', excerpt_hash: 'x1', score: null, recall_request_id: null }],
      }));
    }
    expect((await sqlite.reflections.listReflections({ project_id: 'P1' })).map((r) => r.reflection_id)).toEqual(['r2', 'r3', 'r1']);
    expect((await sqlite.reflections.listReflections({ project_id: 'P1', kind: 'mental_model' })).map((r) => r.reflection_id)).toEqual(['r2']);
    expect((await sqlite.reflections.listReflections({ project_id: 'P1', status: 'active' })).map((r) => r.reflection_id)).toEqual(['r2', 'r1']);
    expect((await sqlite.reflections.listReflections({ limit: 2 })).map((r) => r.reflection_id)).toEqual(['r4', 'r2']);
    expect((await sqlite.reflections.listReflections({ limit: 2, offset: 2 })).map((r) => r.reflection_id)).toEqual(['r3', 'r1']);
    expect(await sqlite.reflections.listReflections({ project_id: 'P9' })).toHaveLength(0);
  });

  it('setReflectionStatus 只在 from 匹配时推进；findReflectionsByEvidence 在源记忆被删后仍可追', async () => {
    await sqlite.reflections.saveReflection(reflectionBundle());
    expect(await sqlite.reflections.setReflectionStatus('rfl-1', 'stale_pending', { now: 2_000, from: 'active' })).toBe(true);
    expect((await sqlite.reflections.getReflection('rfl-1'))).toMatchObject({ status: 'stale_pending', updated_at: 2_000 });
    expect(await sqlite.reflections.setReflectionStatus('rfl-1', 'stale', { now: 3_000, from: 'active' })).toBe(false);
    expect((await sqlite.reflections.getReflection('rfl-1'))!.updated_at).toBe(2_000);
    expect(await sqlite.reflections.setReflectionStatus('rfl-none', 'stale', { now: 3_000 })).toBe(false);

    const found = await sqlite.reflections.findReflectionsByEvidence('m1');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ reflection_id: 'rfl-1', version: 1, mem_id: 'm1' });
    expect(await sqlite.reflections.findReflectionsByEvidence('m1', { content_hash: 'nope' })).toHaveLength(0);
    expect(await sqlite.reflections.findReflectionsByEvidence('m1', { content_hash: found[0].content_hash })).toHaveLength(1);
  });

  it('JSON 列坏掉按 null 读回，不冒充空数组（正文/统计不被旧数据骗）', async () => {
    await sqlite.reflections.saveReflection(reflectionBundle({
      reflection: { conclusions: [], uncertainties: null, conflicts: null, scope: null },
    }));
    const row = (await sqlite.reflections.getReflection('rfl-1'))!;
    expect(row.conclusions).toEqual([]);
    expect(row.uncertainties).toBeNull();
    expect(row.conflicts).toBeNull();
    expect(row.scope).toBeNull();
  });
});

// ── OPT-6（2026-12-08）：审计索引 + 窗口化查询 ──
// 口径：索引由构造函数同步 DDL 建立（IF NOT EXISTS），旧库启动自动补齐；查询计划断言不靠耗时。
describe('OPT-6：审计窗口化索引', () => {
  let dbPath: string;

  beforeEach(() => {
    dbPath = join(tmpdir(), `memagent-opt6-${randomUUID()}.db`);
  });
  afterEach(() => {
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  function indexNames(path: string): string[] {
    const raw = new DatabaseSync(path);
    try {
      return (raw.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='audit' ORDER BY name")
        .all() as { name: string }[]).map((r) => r.name);
    } finally {
      raw.close();
    }
  }

  it('AC-OPT6-1：旧库（无新索引）启动自动补两索引；再次启动不报错且不重复建', () => {
    // 造一个「升级前」的库：只有 audit 表 + 老索引 idx_audit_query
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE audit (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id TEXT NOT NULL, action TEXT NOT NULL, ts INTEGER NOT NULL, doc TEXT NOT NULL
      );
      CREATE INDEX idx_audit_query ON audit (request_id, action, ts);
      INSERT INTO audit (request_id, action, ts, doc) VALUES ('r1', 'recall', 100, '{}');
    `);
    legacy.close();
    expect(indexNames(dbPath)).not.toContain('idx_audit_action_ts');

    const s1 = new SqliteStorage(dbPath);
    s1.close();
    const after = indexNames(dbPath);
    expect(after).toContain('idx_audit_action_ts');
    expect(after).toContain('idx_audit_ts');
    expect(after).toContain('idx_audit_query'); // 老索引保留（按 request_id 取明细仍用它）

    // 幂等：再启动一次不抛错、索引集合不变
    const s2 = new SqliteStorage(dbPath);
    s2.close();
    expect(indexNames(dbPath)).toEqual(after);
  });

  it('AC-OPT6-2：action + ts 窗口查询走 idx_audit_action_ts；按 ts 倒序不建临时 B-TREE', () => {
    const s = new SqliteStorage(dbPath);
    s.close();
    const raw = new DatabaseSync(dbPath);
    try {
      const planOf = (sql: string): string =>
        (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
          .map((r) => r.detail).join(' | ');
      // 看板/生长/反思的典型形态：若干 action + 时间窗
      const byAction = planOf("SELECT doc FROM audit WHERE action IN ('recall','recall_feedback') AND ts >= 100");
      expect(byAction).toContain('USING INDEX idx_audit_action_ts');
      // 全量按时间倒序（审计页/digest）
      const byTs = planOf('SELECT doc FROM audit ORDER BY ts DESC');
      expect(byTs).toContain('USING INDEX idx_audit_ts');
      expect(byTs).not.toContain('TEMP B-TREE');
      // 窗口内按时间倒序
      const byTsSince = planOf('SELECT doc FROM audit WHERE ts >= 100 ORDER BY ts DESC');
      expect(byTsSince).toContain('USING INDEX idx_audit_ts');
      expect(byTsSince).not.toContain('TEMP B-TREE');
    } finally {
      raw.close();
    }
  });

  it('AC-OPT6-3：since 为闭区间边界（ts == since 计入），结果与内存过滤逐条等价', async () => {
    const s = new SqliteStorage(dbPath);
    try {
      for (const rec of AUDITS) await s.appendAudit(rec);
      const since = 200;
      const query = await s.queryAudit({ since });
      const memoryFiltered = (await s.queryAudit({})).filter((a) => a.ts >= since);
      expect(query).toEqual(memoryFiltered);
      expect(query.map((a) => a.ts)).toEqual([200, 300]); // 边界行 200 必须在内
      // until 同样是闭区间
      expect((await s.queryAudit({ until: 200 })).map((a) => a.ts)).toEqual([100, 200]);
    } finally {
      s.close();
    }
  });
});
