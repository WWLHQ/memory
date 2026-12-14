// 混合检索回归锁（KB-MOUNT v1 §4.5，验收 B4 的算法侧）。
// @vitest-environment node
// 变异锚点：
// 1) docIds 白名单不过滤 → 「private 文档的块不得出现在结果里」红灯；
// 2) 归一化去掉、直接用原始点积 → 「余弦与向量模长无关」红灯；
// 3) 融合改成只用 BM25 → 「只有向量命中（正文不含关键词）的块进不了结果」红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildBm25Index } from '../bm25.ts';
import { openKbChunkStore, type KbChunkRow, type KbChunkStore } from '../chunkStore.ts';
import type { KbEmbedder } from '../embedQueue.ts';
import {
  buildKbVectorIndex,
  cosineTopK,
  KbSearchEngine,
  normalizeQueryVec,
  searchKbChunks,
} from '../kbSearch.ts';
import { KB_CHUNKER_V } from '../types.ts';

const corpus = [
  {
    chunk_id: 'k-obsidian',
    doc_id: 'd-pub',
    heading_path: '接入 > Obsidian',
    text: 'Obsidian 采取只读扫描，绝不写入 vault 内任何文件。',
  },
  {
    chunk_id: 'k-vector',
    doc_id: 'd-pub',
    heading_path: '向量化 > 分块',
    text: '每个分块控制在 256 tokens，重叠 64。',
  },
  {
    chunk_id: 'k-private',
    doc_id: 'd-private',
    heading_path: '私密',
    text: 'Obsidian 私密笔记本的只读扫描结论。',
  },
];

/** 3 维假向量：让 k-vector 在向量路上压倒性第一 */
function vecOf(chunkId: string): number[] {
  if (chunkId === 'k-vector') return [1, 0, 0];
  if (chunkId === 'k-obsidian') return [0, 1, 0];
  return [0, 0, 1];
}

const embedder: KbEmbedder = {
  id: 'fake-3d',
  dim: 3,
  async embed(texts: string[]) {
    return texts.map((t) => (t.includes('256') ? [1, 0, 0] : [0, 1, 0]));
  },
};

describe('向量索引与余弦', () => {
  it('构建时 L2 归一化：点积即余弦，与模长无关', () => {
    const idx = buildKbVectorIndex(
      corpus.map((c) => ({
        chunk_id: c.chunk_id,
        doc_id: c.doc_id,
        source_id: 'obsidian:v1',
        heading_path: c.heading_path,
        ordinal: 0,
        text: c.text,
        vec: vecOf(c.chunk_id).map((v) => v * 10), // 人为放大模长
      })),
    );
    expect(idx.count).toBe(3);
    const top = cosineTopK(idx, [1, 0, 0], 1);
    expect(top[0]!.chunk_id).toBe('k-vector');
    expect(top[0]!.score).toBeCloseTo(1, 5); // 归一化后同向 = 1
  });

  it('维度不符的查询向量返回空（不猜、不补零）', () => {
    const idx = buildKbVectorIndex([
      {
        chunk_id: 'a',
        doc_id: 'd',
        source_id: 's',
        heading_path: 'h',
        ordinal: 0,
        text: 't',
        vec: [1, 0, 0],
      },
    ]);
    expect(cosineTopK(idx, [1, 0], 3)).toEqual([]);
  });

  it('零向量查询无意义 → null', () => {
    expect(normalizeQueryVec([0, 0, 0])).toBeNull();
    const n = normalizeQueryVec([3, 4])!;
    expect(n[0]).toBeCloseTo(0.6, 6);
    expect(n[1]).toBeCloseTo(0.8, 6);
  });

  it('空索引安全返回空', () => {
    const empty = buildKbVectorIndex([]);
    expect(empty.count).toBe(0);
    expect(cosineTopK(empty, [1], 3)).toEqual([]);
  });
});

describe('混合检索', () => {
  const bm25 = buildBm25Index(
    corpus.map((c) => ({ id: c.chunk_id, text: c.text, heading_path: c.heading_path })),
  );

  it('BM25 与向量两路都能进结果（RRF 融合生效）', async () => {
    const idx = buildKbVectorIndex(
      corpus.map((c) => ({
        chunk_id: c.chunk_id,
        doc_id: c.doc_id,
        source_id: 'obsidian:v1',
        heading_path: c.heading_path,
        ordinal: 0,
        text: c.text,
        vec: vecOf(c.chunk_id),
      })),
    );
    const hits = await searchKbChunks({
      query: 'Obsidian 只读扫描',
      corpus,
      bm25,
      index: idx,
      options: { embedder, topK: 10 },
    });
    const ids = hits.map((h) => h.chunk_id);
    expect(ids).toContain('k-obsidian'); // 关键词命中
    expect(ids).toContain('k-vector'); // 关键词不命中但向量命中
    const obsidian = hits.find((h) => h.chunk_id === 'k-obsidian')!;
    expect(obsidian.routes.bm25_rank).not.toBeNull();
    expect(obsidian.routes.title_hit).toBe(true); // 标题含 Obsidian
  });

  it('docIds 白名单挡住 private 文档', async () => {
    const hits = await searchKbChunks({
      query: 'Obsidian 只读扫描',
      corpus,
      bm25,
      index: null,
      options: { docIds: ['d-pub'], topK: 10 },
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.doc_id === 'd-pub')).toBe(true);
    expect(hits.map((h) => h.chunk_id)).not.toContain('k-private');
  });

  it('无 embedder 时只走 BM25，不崩也不返回向量命中', async () => {
    const hits = await searchKbChunks({
      query: 'Obsidian 只读扫描',
      corpus,
      bm25,
      index: null,
      options: { topK: 10 },
    });
    expect(hits.map((h) => h.chunk_id)).toContain('k-obsidian');
    expect(hits.every((h) => h.routes.vec_rank === null)).toBe(true);
  });

  it('结果带出处与摘要，正文可回溯', async () => {
    const hits = await searchKbChunks({
      query: 'vault 只读',
      corpus,
      bm25,
      index: null,
      options: { docIds: ['d-pub'] },
    });
    const hit = hits[0]!;
    expect(hit.heading_path).toBe('接入 > Obsidian');
    expect(hit.doc_id).toBe('d-pub');
    expect(hit.snippet.length).toBeLessThanOrEqual(161);
    expect(hit.text).toContain('vault');
  });

  it('topK 截断生效', async () => {
    const hits = await searchKbChunks({
      query: 'Obsidian 只读 扫描 分块 256 私密',
      corpus,
      bm25,
      index: null,
      options: { topK: 1 },
    });
    expect(hits).toHaveLength(1);
  });

  it('完全无命中返回空数组（不返回噪声）', async () => {
    const hits = await searchKbChunks({
      query: '量子纠缠 超导材料',
      corpus,
      bm25,
      index: null,
      options: { topK: 10 },
    });
    expect(hits).toEqual([]);
  });
});

describe('KbSearchEngine（持库缓存）', () => {
  let dir = '';
  let store: KbChunkStore | null = null;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kb-search-'));
    store = openKbChunkStore(join(dir, 'chunks.sqlite.db'));
    const rows: KbChunkRow[] = corpus.map((c, i) => ({
      chunk_id: c.chunk_id,
      doc_id: c.doc_id,
      source_id: 'obsidian:v1',
      ordinal: i,
      heading_path: c.heading_path,
      heading_level: 2 as const,
      text: c.text,
      text_hash: `h-${c.chunk_id}`,
      token_count: 20,
      token_count_src: 'estimate' as const,
      chunker_v: KB_CHUNKER_V,
      vector_status: 'pending' as const,
      vector_model: null,
      vector_dim: null,
      vec_offset: null,
      deleted_at: null,
    }));
    store.upsertChunks(rows);
    store.setVectors(corpus.map((c) => ({ chunkId: c.chunk_id, vec: vecOf(c.chunk_id) })));
  });

  afterEach(() => {
    store?.close();
    store = null;
    rmSync(dir, { recursive: true, force: true });
  });

  it('refresh 后语料与向量都进来', () => {
    const engine = new KbSearchEngine(store!, { embedder });
    const r = engine.refresh();
    expect(r).toEqual({ chunks: 3, vectors: 3, vectors_reset: false });
    expect(engine.stats()).toMatchObject({ chunks: 3, vectors: 3, dim: 3, disposed: false });
  });

  it('search 走真实库数据，白名单仍生效', async () => {
    const engine = new KbSearchEngine(store!, { embedder });
    engine.refresh();
    const hits = await engine.search('Obsidian 只读', { docIds: ['d-pub'] });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.doc_id === 'd-pub')).toBe(true);
  });

  it('dispose 释放矩阵后检索返回空（B7 卸载路径）', async () => {
    const engine = new KbSearchEngine(store!, { embedder });
    engine.refresh();
    engine.dispose();
    expect(engine.stats()).toMatchObject({ chunks: 0, vectors: 0, disposed: true });
    expect(await engine.search('Obsidian')).toEqual([]);
  });
});
