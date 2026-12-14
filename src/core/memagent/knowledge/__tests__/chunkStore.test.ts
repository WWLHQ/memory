// chunk 向量库回归锁（KB-MOUNT v1 §4.4，验收 B1/B2/B3 的存储侧）。
// @vitest-environment node
// （node:sqlite 仅存在于 Node 运行时；jsdom 环境无法打包该内建模块）
// 变异锚点：
// 1) 指纹不一致时不清向量表 → 「换 chunker_v 后 0 向量」红灯；
// 2) upsert 无条件把 status 打回 pending → 「同文重复 upsert 不丢 ready」红灯；
// 3) purgeDeleted 不删向量 → 「purge 后向量表残留」红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  buildKbVectorFingerprint,
  openKbChunkStore,
  type KbChunkRow,
  type KbChunkStore,
} from '../chunkStore.ts';
import { KB_CHUNKER_V } from '../types.ts';

let dir = '';
let file = '';
let store: KbChunkStore | null = null;

function row(over: Partial<KbChunkRow> = {}): KbChunkRow {
  return {
    chunk_id: 'c1',
    doc_id: 'd1',
    source_id: 'obsidian:v1',
    ordinal: 0,
    heading_path: '首 > 次',
    heading_level: 2,
    text: '本地只读扫描，绝不写入 vault。',
    text_hash: 'h1',
    token_count: 12,
    token_count_src: 'estimate',
    chunker_v: KB_CHUNKER_V,
    vector_status: 'pending',
    vector_model: null,
    vector_dim: null,
    vec_offset: null,
    deleted_at: null,
    ...over,
  };
}

const VEC = (n: number): number[] => Array.from({ length: 8 }, (_, i) => (n + i) / 10);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kb-chunkstore-'));
  file = join(dir, 'chunks.sqlite.db');
  store = openKbChunkStore(file);
});

afterEach(() => {
  store?.close();
  store = null;
  rmSync(dir, { recursive: true, force: true });
});

describe('建表与指纹', () => {
  it('默认指纹口径 = 模型@维度@截断@分块版本', () => {
    expect(buildKbVectorFingerprint()).toBe('bge-m3-int8@1024@256@kb-chunk-v1');
    expect(buildKbVectorFingerprint({ chunkerV: 'kb-chunk-v2' })).toBe(
      'bge-m3-int8@1024@256@kb-chunk-v2',
    );
  });

  it('首次打开新库不算「已重置向量」', () => {
    expect(store!.vectorsReset).toBe(false);
    expect(store!.stats().chunks).toBe(0);
  });

  it('入库后按状态统计正确', () => {
    store!.upsertChunks([row(), row({ chunk_id: 'c2', text_hash: 'h2' })]);
    const s = store!.stats();
    expect(s.chunks).toBe(2);
    expect(s.docs).toBe(1);
    expect(s.by_status.pending).toBe(2);
    expect(s.vectors).toBe(0);
  });
});

describe('upsert 与状态', () => {
  it('同文重复 upsert 不把 ready 打回 pending', () => {
    store!.upsertChunks([row()]);
    store!.setVector('c1', VEC(1));
    expect(store!.stats().by_status.ready).toBe(1);

    store!.upsertChunks([row()]); // 同 text_hash
    expect(store!.stats().by_status.ready).toBe(1);
    expect(store!.vectorOf('c1')).toHaveLength(8);
  });

  it('正文变更（text_hash 不同）必须回 pending 等重嵌', () => {
    store!.upsertChunks([row()]);
    store!.setVector('c1', VEC(1));
    store!.upsertChunks([row({ text: '改过的正文', text_hash: 'h9' })]);
    expect(store!.stats().by_status.pending).toBe(1);
    expect(store!.stats().by_status.ready).toBe(0);
  });

  it('setVectors 是批量同事务：一条空向量 → 整批回滚', () => {
    store!.upsertChunks([row(), row({ chunk_id: 'c2', text_hash: 'h2' })]);
    expect(() =>
      store!.setVectors([
        { chunkId: 'c1', vec: VEC(1) },
        { chunkId: 'c2', vec: [] },
      ]),
    ).toThrow();
    expect(store!.stats().vectors).toBe(0);
    expect(store!.stats().by_status.pending).toBe(2);
  });

  it('markFailed / markSkipped 落状态，正文仍在', () => {
    store!.upsertChunks([row(), row({ chunk_id: 'c2', text_hash: 'h2' })]);
    store!.markFailed('c1', 'dim_mismatch: got 64, want 1024');
    store!.markSkipped('c2', 'private');
    const s = store!.stats();
    expect(s.by_status.failed).toBe(1);
    expect(s.by_status.skipped).toBe(1);
    expect(store!.loadAllChunks()).toHaveLength(2);
    // 失败/跳过的行不再出现在待办队列里
    expect(store!.listPending(10)).toHaveLength(0);
  });
});

describe('指纹变化 → 清向量保留正文', () => {
  it('换 chunker_v 后重开：向量清空、正文保留、状态回 pending', () => {
    store!.upsertChunks([row(), row({ chunk_id: 'c2', text_hash: 'h2' })]);
    store!.setVectors([
      { chunkId: 'c1', vec: VEC(1) },
      { chunkId: 'c2', vec: VEC(2) },
    ]);
    expect(store!.stats().vectors).toBe(2);
    store!.close();

    store = openKbChunkStore(file, buildKbVectorFingerprint({ chunkerV: 'kb-chunk-v2' }));
    expect(store.vectorsReset).toBe(true);
    expect(store.stats().vectors).toBe(0);
    expect(store.stats().chunks).toBe(2);
    expect(store.stats().by_status.pending).toBe(2);
    expect(store.listPending(10)).toHaveLength(2);
  });

  it('指纹不变则向量原样保留（重启不重嵌）', () => {
    store!.upsertChunks([row()]);
    store!.setVector('c1', VEC(3));
    store!.close();

    store = openKbChunkStore(file);
    expect(store.vectorsReset).toBe(false);
    expect(store.stats().vectors).toBe(1);
    expect(store.listPending(10)).toHaveLength(0);
  });
});

describe('删除生命周期', () => {
  it('softDelete 只标时间，块与向量都还在，且不再出现在 pending/ready 结果里', () => {
    store!.upsertChunks([row()]);
    store!.setVector('c1', VEC(1));
    const n = store!.softDeleteByDoc('d1', 1000);
    expect(n).toBe(1);
    expect(store!.stats().chunks).toBe(1);
    expect(store!.stats().vectors).toBe(1);
    expect(store!.listReady()).toHaveLength(0);
    expect(store!.listPending(10)).toHaveLength(0);
  });

  it('purgeDeleted 清块 + 向量 + 映射', () => {
    store!.upsertChunks([row()]);
    store!.setVector('c1', VEC(1));
    store!.softDeleteByDoc('d1', 1000);
    expect(store!.purgeDeleted(2000)).toBe(1);
    expect(store!.stats().chunks).toBe(0);
    expect(store!.stats().vectors).toBe(0);
    expect(store!.vectorOf('c1')).toBeNull();
  });

  it('未到期的软删不会被 purge', () => {
    store!.upsertChunks([row()]);
    store!.softDeleteByDoc('d1', 5000);
    expect(store!.purgeDeleted(4000)).toBe(0);
    expect(store!.stats().chunks).toBe(1);
  });
});

describe('向量读写', () => {
  it('BLOB 往返逐位一致', () => {
    store!.upsertChunks([row()]);
    const vec = [0.5, -0.25, 1, 0, 0.125, -1, 0.75, 0.25];
    store!.setVector('c1', vec);
    const got = store!.vectorOf('c1');
    expect(got).toHaveLength(8);
    got!.forEach((v, i) => expect(Math.abs(v - vec[i]!)).toBeLessThan(1e-6));
  });

  it('listReady 带出处字段，可按 docIds 过滤', () => {
    store!.upsertChunks([
      row(),
      row({ chunk_id: 'c2', doc_id: 'd2', text_hash: 'h2' }),
    ]);
    store!.setVectors([
      { chunkId: 'c1', vec: VEC(1) },
      { chunkId: 'c2', vec: VEC(2) },
    ]);
    const all = store!.listReady();
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ doc_id: 'd1', source_id: 'obsidian:v1', heading_path: '首 > 次' });

    expect(store!.listReady({ docIds: ['d2'] })).toHaveLength(1);
    expect(store!.listReady({ docIds: ['d9'] })).toHaveLength(0);
    expect(store!.listReady({ docIds: [] })).toHaveLength(0);
  });
});
