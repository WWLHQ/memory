// 嵌入队列回归锁（KB-MOUNT v1 §4.6，验收 B1/B2/B3）。
// @vitest-environment node
// 变异锚点：
// 1) 维度校验去掉 → 「64 维向量必须 failed」红灯；
// 2) 重试循环写成单次 → 「前两次抛错第三次成功仍 ready」红灯；
// 3) 批失败不逐行标 failed → 「重试耗尽后 by_status.failed 等于批内条数」红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openKbChunkStore, type KbChunkRow, type KbChunkStore } from '../chunkStore.ts';
import { drainPendingChunks, type KbEmbedder } from '../embedQueue.ts';
import { KB_CHUNKER_V } from '../types.ts';

let dir = '';
let store: KbChunkStore | null = null;

function seed(n: number): void {
  const rows: KbChunkRow[] = Array.from({ length: n }, (_, i) => ({
    chunk_id: `c${i}`,
    doc_id: 'd1',
    source_id: 'obsidian:v1',
    ordinal: i,
    heading_path: '首',
    heading_level: 1,
    text: `第 ${i} 段正文`,
    text_hash: `h${i}`,
    token_count: 8,
    token_count_src: 'estimate',
    chunker_v: KB_CHUNKER_V,
    vector_status: 'pending',
    vector_model: null,
    vector_dim: null,
    vec_offset: null,
    deleted_at: null,
  }));
  store!.upsertChunks(rows);
}

/** 假嵌入器：dim 可配、可注入失败序列，记录每次调用条数 */
function fakeEmbedder(opts: {
  dim?: number;
  failTimes?: number;
  alwaysFail?: boolean;
} = {}): KbEmbedder & { calls: number[] } {
  const dim = opts.dim ?? 4;
  let fails = opts.failTimes ?? 0;
  const calls: number[] = [];
  return {
    id: 'fake',
    dim,
    calls,
    async embed(texts: string[]): Promise<number[][]> {
      calls.push(texts.length);
      if (opts.alwaysFail) throw new Error('boom');
      if (fails > 0) {
        fails -= 1;
        throw new Error('transient');
      }
      return texts.map((t, i) => Array.from({ length: dim }, (_, d) => (t.length + i + d) % 7));
    },
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kb-embedq-'));
  store = openKbChunkStore(join(dir, 'chunks.sqlite.db'));
});

afterEach(() => {
  store?.close();
  store = null;
  rmSync(dir, { recursive: true, force: true });
});

describe('正常消费', () => {
  it('10 条 / 批 4 → 3 批全部 ready', async () => {
    seed(10);
    const emb = fakeEmbedder();
    const r = await drainPendingChunks(store!, emb, { batch: 4 });
    expect(r.embedded).toBe(10);
    expect(r.failed).toBe(0);
    expect(r.batches).toBe(3);
    expect(r.has_more).toBe(false);
    expect(emb.calls).toEqual([4, 4, 2]);
    expect(store!.stats().by_status.ready).toBe(10);
    expect(store!.listPending(10)).toHaveLength(0);
  });

  it('空队列是零成本空转', async () => {
    const r = await drainPendingChunks(store!, fakeEmbedder(), { batch: 4 });
    expect(r).toMatchObject({ embedded: 0, failed: 0, batches: 0, has_more: false });
  });

  it('记录最后成功处理的 chunk_id（观测口径）', async () => {
    seed(3);
    const r = await drainPendingChunks(store!, fakeEmbedder(), { batch: 2 });
    expect(r.last_chunk_id).toBe('c2');
    expect(store!.lastEmbeddedChunkId()).toBe('c2');
  });
});

describe('失败与重试', () => {
  it('前两次抛错、第三次成功 → 整批仍 ready（重试真的生效）', async () => {
    seed(3);
    const emb = fakeEmbedder({ failTimes: 2 });
    const r = await drainPendingChunks(store!, emb, { batch: 3, maxRetry: 3 });
    expect(r.embedded).toBe(3);
    expect(r.failed).toBe(0);
    expect(emb.calls).toHaveLength(3); // 2 次失败 + 1 次成功
    expect(store!.stats().by_status.ready).toBe(3);
  });

  it('重试耗尽 → 批内逐行 failed，带原因，正文不丢', async () => {
    seed(3);
    const r = await drainPendingChunks(store!, fakeEmbedder({ alwaysFail: true }), {
      batch: 3,
      maxRetry: 1,
    });
    expect(r.embedded).toBe(0);
    expect(r.failed).toBe(3);
    expect(r.errors).toHaveLength(3);
    expect(r.errors[0]!.reason).toContain('boom');
    const s = store!.stats();
    expect(s.by_status.failed).toBe(3);
    expect(s.chunks).toBe(3);
  });

  it('维度不符 → failed 且 0 向量（禁止混维写入）', async () => {
    seed(2);
    const r = await drainPendingChunks(store!, fakeEmbedder({ dim: 64 }), { batch: 2 });
    // 嵌入器声明 dim=64，但返回的也是 64 → 合法；下面用「返回长度与声明不一致」构造真错位
    expect(r.embedded).toBe(2);
    expect(store!.vectorOf('c0')).toHaveLength(64);

    store!.close();
    store = openKbChunkStore(join(dir, 'chunks2.sqlite.db'));
    seed(1);
    const liar: KbEmbedder = {
      id: 'fake-liar',
      dim: 1024,
      async embed() {
        return [[0.1, 0.2, 0.3]]; // 只有 3 维，与声明 1024 不符
      },
    };
    const r2 = await drainPendingChunks(store!, liar, { batch: 1 });
    expect(r2.failed).toBe(1);
    expect(store!.stats().vectors).toBe(0);
    expect(r2.errors[0]!.reason).toContain('dim_mismatch');
  });

  it('返回条数不符 → 整批失败，不写半批', async () => {
    seed(2);
    const short: KbEmbedder = {
      id: 'short',
      dim: 4,
      async embed() {
        return [[1, 0, 0, 0]]; // 只返回 1 条
      },
    };
    const r = await drainPendingChunks(store!, short, { batch: 2, maxRetry: 0 });
    expect(r.embedded).toBe(0);
    expect(r.failed).toBe(2);
    expect(store!.stats().vectors).toBe(0);
  });
});

describe('断点续跑', () => {
  it('maxBatches 分片：两次调度跑完，第二次只处理剩下的', async () => {
    seed(9);
    const emb = fakeEmbedder();
    const first = await drainPendingChunks(store!, emb, { batch: 3, maxBatches: 1 });
    expect(first.embedded).toBe(3);
    expect(first.has_more).toBe(true);

    const second = await drainPendingChunks(store!, emb, { batch: 3 });
    expect(second.embedded).toBe(6);
    expect(second.has_more).toBe(false);
    expect(store!.stats().by_status.ready).toBe(9);
  });

  it('进程重启后继续（重开库，未 ready 的仍是待办）', async () => {
    seed(6);
    await drainPendingChunks(store!, fakeEmbedder(), { batch: 2, maxBatches: 1 });
    const readyBefore = store!.stats().by_status.ready;
    expect(readyBefore).toBe(2);
    const file = join(dir, 'chunks.sqlite.db');
    store!.close();

    store = openKbChunkStore(file);
    expect(store.listPending(10)).toHaveLength(4);
    const r = await drainPendingChunks(store, fakeEmbedder(), { batch: 2 });
    expect(r.embedded).toBe(4);
    expect(store.stats().by_status.ready).toBe(6);
  });

  it('已 failed 的行不会无限重跑（不进 pending 队列）', async () => {
    seed(1);
    await drainPendingChunks(store!, fakeEmbedder({ alwaysFail: true }), { batch: 1, maxRetry: 0 });
    const again = await drainPendingChunks(store!, fakeEmbedder(), { batch: 1 });
    expect(again.embedded).toBe(0);
    expect(again.batches).toBe(0);
  });
});

describe('进度回调', () => {
  it('每批回调一次，embedded 单调累加', async () => {
    seed(5);
    const seen: { batch: number; embedded: number }[] = [];
    await drainPendingChunks(store!, fakeEmbedder(), {
      batch: 2,
      onProgress: (p) => seen.push({ batch: p.batch, embedded: p.embedded }),
    });
    expect(seen).toEqual([
      { batch: 1, embedded: 2 },
      { batch: 2, embedded: 4 },
      { batch: 3, embedded: 5 },
    ]);
  });
});
