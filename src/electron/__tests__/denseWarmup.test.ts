// P2（2026-12-05）：dense 全量预热的行为锁。用真 sqlite 缓存 + 假 embed，
// 只验本模块自己的纪律：幂等、断点续跑、去重、失败隔离、连续失败停机、停止信号。
// @vitest-environment node
// （node:sqlite 仅存在于 Node 运行时，jsdom 客户端环境无法打包内建模块）
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createDenseVectorStore, type DenseVectorCache } from '../denseVectorStore.ts';
import { runDenseWarmup, type DenseWarmupPageRow } from '../denseWarmup.ts';

const dirs: string[] = [];
function tmpFile(): string {
  const d = mkdtempSync(join(tmpdir(), 'mam-warmup-'));
  dirs.push(d);
  return join(d, 'vectors.db');
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** keyset 分页加载器（与 SqliteStorage.listWarmupTexts 同语义：mem_id > after 升序） */
function loaderOf(rows: DenseWarmupPageRow[]): (after: string, limit: number) => Promise<DenseWarmupPageRow[]> {
  const sorted = [...rows].sort((a, b) => (a.mem_id < b.mem_id ? -1 : a.mem_id > b.mem_id ? 1 : 0));
  return async (after: string, limit: number) =>
    sorted.filter((r) => r.mem_id > after).slice(0, limit);
}

/** 假编码：返回确定性向量，并记录被编码过的文本（用于断言去重/幂等） */
function fakeEmbed(badBatches = new Set<number>(), opts: { shortReturn?: boolean } = {}) {
  let batch = 0;
  const calls: string[][] = [];
  const fn = async (texts: string[]): Promise<number[][]> => {
    const idx = batch++;
    if (badBatches.has(idx)) throw new Error(`第 ${idx} 批模拟失败`);
    calls.push([...texts]);
    if (opts.shortReturn) return texts.slice(1).map(() => [1, 0]);
    return texts.map((t) => [t.length, 1]);
  };
  return { fn, calls };
}

const noSleep = (): Promise<void> => Promise.resolve();

describe('runDenseWarmup', () => {
  it('铺满全量：去重 + 跳过空正文，每条正文都能从持久缓存读回', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-test')!;
    const rows = [
      { mem_id: 'm01', content: '正文 A' },
      { mem_id: 'm02', content: '正文 B' },
      { mem_id: 'm03', content: '正文 A' }, // 重复正文
      { mem_id: 'm04', content: '   ' }, // 空白
      { mem_id: 'm05', content: '正文 C' },
    ];
    const emb = fakeEmbed();
    const report = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: emb.fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      pageSize: 2, batchSize: 2, sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    });
    expect(report.scanned).toBe(5);
    expect(report.unique).toBe(3); // A/B/C（A 去重、空白跳过）
    expect(report.encoded).toBe(3);
    expect(report.hits).toBe(0);
    expect(report.failed).toBe(0);
    expect(report.stopped).toBe(false);
    for (const t of ['正文 A', '正文 B', '正文 C']) expect(cache.get(t)).not.toBeNull();
    expect(cache.get('   ')).toBeNull();
    cache.close();
  });

  it('幂等：同一批数据跑第二次，一条都不再编码', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-test')!;
    const rows = [
      { mem_id: 'm01', content: '一' },
      { mem_id: 'm02', content: '二' },
    ];
    const first = fakeEmbed();
    await runDenseWarmup({
      loadPage: loaderOf(rows), embed: first.fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    });
    expect(first.calls.length).toBe(1);

    const second = fakeEmbed();
    const report = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: second.fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    });
    expect(second.calls.length).toBe(0); // 没有第二次推理
    expect(report.encoded).toBe(0);
    expect(report.hits).toBe(2);
    cache.close();
  });

  it('断点续跑：只补缺口，已缓存的一条不重算', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-test')!;
    cache.set('已有', [9, 9]); // 模拟上一轮已完成的部分
    const rows = [
      { mem_id: 'm01', content: '已有' },
      { mem_id: 'm02', content: '缺一' },
      { mem_id: 'm03', content: '缺二' },
    ];
    const emb = fakeEmbed();
    const report = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: emb.fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    });
    expect(report.hits).toBe(1);
    expect(report.encoded).toBe(2);
    expect(emb.calls.flat().sort()).toEqual(['缺一', '缺二'].sort());
    cache.close();
  });

  it('失败隔离：某一批抛错只记 failed，其余批次照常落盘，坏批不留半截向量', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-test')!;
    const rows = Array.from({ length: 6 }, (_, i) => ({ mem_id: `m0${i}`, content: `正-${i}` }));
    const emb = fakeEmbed(new Set([0])); // 第 0 批失败
    const report = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: emb.fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      batchSize: 2, sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    });
    expect(report.failed).toBe(2);
    expect(report.encoded).toBe(4);
    expect(report.stopped).toBe(false);
    expect(cache.get('正-0')).toBeNull(); // 失败批一条都没写
    expect(cache.get('正-2')).not.toBeNull();
    cache.close();
  });

  it('输出条数与输入不符：整批丢弃并记 failed，绝不写错位向量', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-test')!;
    const rows = [
      { mem_id: 'm01', content: '甲' },
      { mem_id: 'm02', content: '乙' },
    ];
    const emb = fakeEmbed(new Set(), { shortReturn: true });
    const report = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: emb.fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      batchSize: 2, sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    });
    expect(report.encoded).toBe(0);
    expect(report.failed).toBe(2);
    expect(cache.get('甲')).toBeNull();
    cache.close();
  });

  it('连续失败达阈值即整体停止（不空转），已完成部分保留', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-test')!;
    const rows = Array.from({ length: 10 }, (_, i) => ({ mem_id: `m0${i}`, content: `文-${i}` }));
    const emb = fakeEmbed(new Set([0, 1, 2, 3, 4])); // 全失败
    const report = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: emb.fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      batchSize: 1, maxConsecutiveFailures: 3,
      sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    });
    expect(report.stopped).toBe(true);
    expect(report.reason).toContain('连续 3 批编码失败');
    expect(report.batches).toBe(3); // 没有继续跑第 4 批
    cache.close();
  });

  it('停止信号：中途停手，已完成部分仍在缓存里（下次续跑）', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-test')!;
    const rows = Array.from({ length: 8 }, (_, i) => ({ mem_id: `m0${i}`, content: `停-${i}` }));
    let done = 0;
    const emb = {
      fn: async (texts: string[]): Promise<number[][]> => {
        done += texts.length;
        return texts.map(() => [1, 0]);
      },
    };
    const report = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: emb.fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      batchSize: 2, shouldStop: () => done >= 4,
      sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    });
    expect(report.stopped).toBe(true);
    expect(report.reason).toBe('shouldStop');
    expect(report.encoded).toBe(4);
    expect(cache.get('停-0')).not.toBeNull();
    expect(cache.get('停-7')).toBeNull();
    cache.close();
  });

  it('读库失败：显式 stopped + reason，不假装跑完', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-test')!;
    const report = await runDenseWarmup({
      loadPage: async () => { throw new Error('库被占用'); },
      embed: async (t) => t.map(() => [1]),
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    });
    expect(report.stopped).toBe(true);
    expect(report.reason).toContain('读库失败');
    expect(report.scanned).toBe(0);
    cache.close();
  });

  it('进度回调至少一次，且数字自洽（unique = hits + encoded + failed）', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-test')!;
    const rows = Array.from({ length: 5 }, (_, i) => ({ mem_id: `m0${i}`, content: `进-${i}` }));
    const seen: number[] = [];
    const report = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: async (t) => t.map(() => [1, 0]),
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      batchSize: 2, sleepMs: 0, minProgressIntervalMs: 0,
      onProgress: (p) => seen.push(p.unique), sleep: noSleep,
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(report.hits + report.encoded + report.failed).toBe(report.unique);
    cache.close();
  });
});

// A 方案（2026-12-05）：预热同时建「mem_id ↔ 正文」映射。
// 三条口径的回归锁：同正文多 id、缓存命中轮次也要建、建映射失败不拖垮编码。
describe('runDenseWarmup · onIndex 索引映射', () => {
  it('同一正文挂多条记忆：每条都回调（去重只省编码，不省映射）', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-idx')!;
    const rows = [
      { mem_id: 'm01', content: '同正文 A' },
      { mem_id: 'm02', content: '同正文 A' },
      { mem_id: 'm03', content: '正文 B' },
    ];
    const indexed: string[] = [];
    const emb = fakeEmbed();
    const r = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: emb.fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      pageSize: 10, batchSize: 10, sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
      onIndex: ({ mem_id }) => indexed.push(mem_id),
    });
    expect(r.unique).toBe(2);          // 编码口径仍是去重后的 2 条
    expect(indexed.sort()).toEqual(['m01', 'm02', 'm03']);
    // 编码只发生一次（同正文只编一次）
    expect(emb.calls.flat()).toEqual(['同正文 A', '正文 B']);
    cache.close();
  });

  it('第二轮全命中缓存（encoded=0）：映射仍要重建——历史库有向量、没有映射就永远装不进矩阵', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-idx')!;
    const rows = [
      { mem_id: 'm01', content: '同正文 A' },
      { mem_id: 'm03', content: '正文 B' },
    ];
    const base = {
      loadPage: loaderOf(rows),
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      pageSize: 10, batchSize: 10, sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
    };
    await runDenseWarmup({ ...base, embed: fakeEmbed().fn });
    const indexed: string[] = [];
    const r2 = await runDenseWarmup({ ...base, embed: fakeEmbed().fn, onIndex: ({ mem_id }) => indexed.push(mem_id) });
    expect(r2.encoded).toBe(0);
    expect(r2.hits).toBe(2);
    expect(indexed.sort()).toEqual(['m01', 'm03']);
    cache.close();
  });

  it('onIndex 抛错：只计 failed，编码照常完成、不触发连续失败停机', async () => {
    const cache = createDenseVectorStore(tmpFile(), undefined, 'fp-idx')!;
    const rows = [
      { mem_id: 'm01', content: '正文 A' },
      { mem_id: 'm02', content: '正文 B' },
    ];
    const r = await runDenseWarmup({
      loadPage: loaderOf(rows), embed: fakeEmbed().fn,
      cache: cache as Pick<DenseVectorCache, 'get' | 'set'>,
      pageSize: 10, batchSize: 10, sleepMs: 0, minProgressIntervalMs: 0, sleep: noSleep,
      onIndex: () => { throw new Error('索引表锁死'); },
    });
    expect(r.stopped).toBe(false);
    expect(r.encoded).toBe(2);
    expect(r.failed).toBe(2); // 两条映射各记一次失败
    expect(cache.get('正文 A')).not.toBeNull();
    cache.close();
  });
});
