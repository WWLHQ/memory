// JSONL → 向量库桥接回归锁（KB-MOUNT v1 §4.4 过渡口径）。
// @vitest-environment node
// 变异锚点：缺 source 映射时瞎猜来源 → 「跳过计数」红灯；导入不判 pending 增量 → 「幂等 unchanged」红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bridgeChunksToStore, KB_BRIDGE_META_KEY } from '../chunkBridge.ts';
import { openKbChunkStore, type KbChunkStore } from '../chunkStore.ts';
import { KB_CHUNKER_V, type KbChunk } from '../types.ts';

let dir = '';
let store: KbChunkStore | null = null;

function chunk(id: string, docId: string, textHash: string): KbChunk {
  return {
    chunk_id: id,
    doc_id: docId,
    ordinal: 0,
    heading_path: '首',
    heading_level: 1,
    text: '正文',
    text_hash: textHash,
    token_count: 4,
    token_count_src: 'estimate',
    chunker_v: KB_CHUNKER_V,
    vector_status: 'pending',
    vector_model: null,
    vector_dim: null,
    vec_offset: null,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kb-bridge-'));
  store = openKbChunkStore(join(dir, 'chunks.sqlite.db'));
});

afterEach(() => {
  store?.close();
  store = null;
  rmSync(dir, { recursive: true, force: true });
});

describe('桥接', () => {
  it('首次导入：全部计为 imported（需重嵌）', () => {
    const r = bridgeChunksToStore(store!, [chunk('c1', 'd1', 'h1'), chunk('c2', 'd1', 'h2')], new Map([['d1', 'obsidian:v1']]));
    expect(r).toEqual({ imported: 2, unchanged: 0, skipped: 0 });
    expect(store!.stats().by_status.pending).toBe(2);
    expect(store!.loadAllChunks()[0]!.source_id).toBe('obsidian:v1');
  });

  it('重复导入同一批：0 imported，已 ready 的不会被打回 pending', () => {
    const map = new Map([['d1', 'obsidian:v1']]);
    bridgeChunksToStore(store!, [chunk('c1', 'd1', 'h1')], map);
    store!.setVector('c1', [1, 2, 3, 4]);
    expect(store!.stats().by_status.ready).toBe(1);

    const again = bridgeChunksToStore(store!, [chunk('c1', 'd1', 'h1')], map);
    expect(again.imported).toBe(0);
    expect(again.unchanged).toBe(1);
    expect(store!.stats().by_status.ready).toBe(1);
  });

  it('缺 doc→source 映射的块跳过并计数，绝不猜来源', () => {
    const r = bridgeChunksToStore(
      store!,
      [chunk('c1', 'd1', 'h1'), chunk('c9', 'd-unknown', 'h9')],
      new Map([['d1', 'obsidian:v1']]),
    );
    expect(r.imported).toBe(1);
    expect(r.skipped).toBe(1);
    expect(store!.stats().chunks).toBe(1);
  });

  it('写桥接时间戳（可判定「是否已升级过」）', () => {
    bridgeChunksToStore(store!, [chunk('c1', 'd1', 'h1')], new Map([['d1', 'obsidian:v1']]), 12345);
    expect(store!.getMeta(KB_BRIDGE_META_KEY)).toBe('12345');
  });
});
