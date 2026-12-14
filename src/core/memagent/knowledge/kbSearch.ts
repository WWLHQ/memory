// KB-MOUNT v1 P2（§4.5 混合检索）：BM25 + chunk 向量余弦 + 标题命中 → RRF 融合。
//
// 三条纪律：
//   1. 融合口径**复用** `hybridRank.fuseRRF`（per_route=24 / rrf_k=60），不自造第三套融合公式；
//   2. 返回的是 **chunk 摘要 + 出处**（doc_id / heading_path），不是 Memory 条目（§4.5 结果口径）；
//   3. `private` 文档的块不得进结果：由调用方传 `docIds` 白名单（catalog 里 sensitivity != private 的 doc），
//      本层不做敏感级判定——分层上敏感级属 catalog，chunk 表不复制该字段。
import { DEFAULT_HYBRID_RANK_CONFIG, fuseRRF } from '../hybridRank.ts';
import type { HybridRankConfig, Scored } from '../types.ts';
import { buildBm25Index, searchBm25, tokenizeForBm25, type Bm25Index } from './bm25.ts';
import type { KbChunkStore, KbReadyVector } from './chunkStore.ts';
import type { KbEmbedder } from './embedQueue.ts';

/** 默认每路候选数 / RRF k / 最终条数（§4.5，与 hybrid 一致） */
export const KB_SEARCH_PER_ROUTE = DEFAULT_HYBRID_RANK_CONFIG.per_route; // 24
export const KB_SEARCH_RRF_K = DEFAULT_HYBRID_RANK_CONFIG.rrf_k; // 60
export const KB_SEARCH_TOP_K = 14;

/** 标题命中的加权（加到 BM25 分上，量级参照 BM25 典型分 1–10） */
const TITLE_HIT_WEIGHT = 2.0;

/** 内存向量索引：扁平 Float32Array，行内已 L2 归一化（余弦退化为点积） */
export interface KbVectorIndex {
  dim: number;
  count: number;
  /** 行 i 对应 ids[i] */
  ids: string[];
  matrix: Float32Array;
  /** 与 ids 同序的出处元信息 */
  rows: Omit<KbReadyVector, 'vec'>[];
}

/** 由 ready 向量行构建内存索引；维度不一致的行直接跳过（不猜、不补零） */
export function buildKbVectorIndex(rows: KbReadyVector[]): KbVectorIndex {
  const usable = rows.filter((r) => r.vec.length > 0);
  if (usable.length === 0) {
    return { dim: 0, count: 0, ids: [], matrix: new Float32Array(0), rows: [] };
  }
  const dim = usable[0]!.vec.length;
  const kept: KbReadyVector[] = [];
  for (const r of usable) {
    if (r.vec.length === dim) kept.push(r);
  }
  const matrix = new Float32Array(kept.length * dim);
  for (let i = 0; i < kept.length; i += 1) {
    const vec = kept[i]!.vec;
    let norm = 0;
    for (let d = 0; d < dim; d += 1) norm += vec[d]! * vec[d]!;
    norm = Math.sqrt(norm);
    const inv = norm > 0 ? 1 / norm : 0;
    const base = i * dim;
    for (let d = 0; d < dim; d += 1) matrix[base + d] = vec[d]! * inv;
  }
  return {
    dim,
    count: kept.length,
    ids: kept.map((r) => r.chunk_id),
    matrix,
    rows: kept.map((r) => ({
      chunk_id: r.chunk_id,
      doc_id: r.doc_id,
      source_id: r.source_id,
      heading_path: r.heading_path,
      ordinal: r.ordinal,
      text: r.text,
    })),
  };
}

/** 归一化查询向量；零向量返回 null（余弦无意义） */
export function normalizeQueryVec(vec: number[]): number[] | null {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) return null;
  const inv = 1 / norm;
  return vec.map((v) => v * inv);
}

/**
 * 暴力余弦 top-k（§4.5：≤20 万块先暴力，不引 HNSW）。
 * 维护一个「阈值 + 前 k 名」的插入表，复杂度 O(n·k) 远小于全排序。
 */
export function cosineTopK(
  index: KbVectorIndex,
  queryVec: number[],
  k: number,
): { chunk_id: string; score: number }[] {
  if (index.count === 0 || k <= 0 || index.dim !== queryVec.length) return [];
  const norm = normalizeQueryVec(queryVec);
  if (!norm) return [];

  const best: { chunk_id: string; score: number }[] = [];
  let worst = -Infinity;

  for (let i = 0; i < index.count; i += 1) {
    const base = i * index.dim;
    let dot = 0;
    for (let d = 0; d < index.dim; d += 1) dot += index.matrix[base + d]! * norm[d]!;
    if (best.length === k && dot <= worst) continue;
    const chunkId = index.ids[i]!;
    // 插入排序（k=24，成本可忽略）
    let pos = best.length;
    while (pos > 0 && best[pos - 1]!.score < dot) pos -= 1;
    best.splice(pos, 0, { chunk_id: chunkId, score: dot });
    if (best.length > k) best.pop();
    worst = best.length === k ? best[best.length - 1]!.score : -Infinity;
  }
  return best;
}

export interface KbSearchHit {
  chunk_id: string;
  doc_id: string;
  source_id: string;
  heading_path: string;
  ordinal: number;
  /** 完整块正文（内部/审计用；UI 只用 snippet） */
  text: string;
  /** 摘要（前 160 字，§4.5「返回 chunk 摘要」） */
  snippet: string;
  /** RRF 融合分（与 hybrid 同口径） */
  score: number;
  routes: {
    /** 在 BM25(+标题) 路的名次，1 起；未进榜为 null */
    bm25_rank: number | null;
    /** 在向量路的名次，1 起；未进榜为 null */
    vec_rank: number | null;
    /** 标题是否命中查询词 */
    title_hit: boolean;
  };
}

export interface KbSearchOptions {
  topK?: number;
  perRoute?: number;
  rrfK?: number;
  /** doc 级白名单（catalog 里 sensitivity != private 且 status=active 的 doc） */
  docIds?: string[];
  /** 不传则不走向量路（纯 BM25 可用，保证模型未就绪时检索不残废） */
  embedder?: KbEmbedder | null;
}

function snippetOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= 160 ? flat : `${flat.slice(0, 160)}…`;
}

/** 标题命中：query 的每个 token 是否出现在 heading_path 里（全中给满权重） */
function titleScore(headingPath: string, queryTokens: string[]): number {
  if (queryTokens.length === 0 || headingPath === '') return 0;
  const lower = headingPath.toLowerCase();
  let hit = 0;
  for (const t of queryTokens) if (lower.includes(t)) hit += 1;
  return hit === 0 ? 0 : (hit / queryTokens.length) * TITLE_HIT_WEIGHT;
}

export interface SearchKbArgs {
  query: string;
  /** 检索语料（chunk 元信息，用于 BM25 与出处回填） */
  corpus: { chunk_id: string; doc_id: string; heading_path: string; text: string }[];
  bm25: Bm25Index;
  index: KbVectorIndex | null;
  options?: KbSearchOptions;
  /** 已算好的查询向量（调用方缓存时可直接传，省一次编码） */
  queryVec?: number[] | null;
}

/**
 * 混合检索主函数（纯逻辑，便于单测）。
 * 顺序：BM25(+标题) 与向量各取 perRoute → fuseRRF → top_k → 回填出处。
 */
export async function searchKbChunks(args: SearchKbArgs): Promise<KbSearchHit[]> {
  const opts = args.options ?? {};
  const topK = Math.max(1, Math.floor(opts.topK ?? KB_SEARCH_TOP_K));
  const perRoute = Math.max(1, Math.floor(opts.perRoute ?? KB_SEARCH_PER_ROUTE));
  const cfg: HybridRankConfig = {
    ...DEFAULT_HYBRID_RANK_CONFIG,
    per_route: perRoute,
    rrf_k: Math.max(0, Math.floor(opts.rrfK ?? KB_SEARCH_RRF_K)),
  };

  const allow = opts.docIds ? new Set(opts.docIds) : null;
  const allowedCorpus = allow ? args.corpus.filter((c) => allow.has(c.doc_id)) : args.corpus;

  // ---- 路 1：BM25 + 标题命中 ----
  // 标题命中必须用与 BM25 相同的分词（CJK bigram）：中文单字几乎必然出现在某个标题里，
  // 用单字匹配会让「量子纠缠」命中「向量化 > 分块」（只因含「量」），等于把噪声当命中。
  const tokens = tokenizeForBm25(args.query);
  const titleHits = new Map<string, number>();
  for (const c of allowedCorpus) {
    const s = titleScore(c.heading_path, tokens);
    if (s > 0) titleHits.set(c.chunk_id, s);
  }

  const bm25Raw = searchBm25(args.bm25, args.query, perRoute * 2).filter((h) => {
    // bm25 索引是全量语料建的，白名单过滤在这里做
    if (!allow) return true;
    const doc = args.corpus.find((c) => c.chunk_id === h.id);
    return doc ? allow.has(doc.doc_id) : false;
  });
  const sparseMap = new Map<string, number>();
  for (const h of bm25Raw) sparseMap.set(h.id, h.score);
  for (const [id, bonus] of titleHits) sparseMap.set(id, (sparseMap.get(id) ?? 0) + bonus);
  const sparse: Scored[] = [...sparseMap.entries()]
    .map(([id, score]) => ({ mem_id: id, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, perRoute);

  // ---- 路 2：chunk 向量余弦 ----
  let dense: Scored[] = [];
  if (args.index && args.index.count > 0 && opts.embedder) {
    let qv = args.queryVec ?? null;
    if (!qv) {
      const out = await opts.embedder.embed([args.query]);
      qv = out[0] ?? null;
    }
    if (qv && qv.length === args.index.dim) {
      dense = cosineTopK(args.index, qv, perRoute * 2)
        .filter((h) => {
          if (!allow) return true;
          const row = args.index!.rows.find((r) => r.chunk_id === h.chunk_id);
          return row ? allow.has(row.doc_id) : false;
        })
        .slice(0, perRoute)
        .map((h) => ({ mem_id: h.chunk_id, score: h.score }));
    }
  }

  // ---- 融合（复用 hybrid 口径）----
  const fused = fuseRRF(dense, sparse, cfg).slice(0, topK);

  const byChunk = new Map(args.corpus.map((c) => [c.chunk_id, c]));
  const rowByChunk = new Map((args.index?.rows ?? []).map((r) => [r.chunk_id, r]));
  const bm25Rank = new Map(sparse.map((s, i) => [s.mem_id, i + 1]));
  const vecRank = new Map(dense.map((s, i) => [s.mem_id, i + 1]));

  const hits: KbSearchHit[] = [];
  for (const s of fused) {
    const meta = byChunk.get(s.mem_id);
    const row = rowByChunk.get(s.mem_id);
    if (!meta && !row) continue; // 语料里没有（索引过期），跳过而不是返回半条
    const headingPath = (meta ?? row)!.heading_path;
    const text = (meta ?? row)!.text;
    hits.push({
      chunk_id: s.mem_id,
      doc_id: (meta ?? row)!.doc_id,
      source_id: row?.source_id ?? '',
      heading_path: headingPath,
      ordinal: row?.ordinal ?? 0,
      text,
      snippet: snippetOf(text),
      score: s.score,
      routes: {
        bm25_rank: bm25Rank.get(s.mem_id) ?? null,
        vec_rank: vecRank.get(s.mem_id) ?? null,
        title_hit: titleHits.has(s.mem_id),
      },
    });
  }
  return hits;
}

/**
 * 检索引擎：持有 store 的 BM25 语料与内存向量索引，避免每次查询重建。
 * `dispose()` 释放矩阵（对应 §4.9 B7「空闲卸载后 RSS 回落」）。
 */
export class KbSearchEngine {
  private corpus: SearchKbArgs['corpus'] = [];
  private bm25: Bm25Index = buildBm25Index([]);
  private index: KbVectorIndex | null = null;
  private disposed = false;

  constructor(
    private readonly store: KbChunkStore,
    private readonly opts: { embedder?: KbEmbedder | null } = {},
  ) {}

  /** 从 chunk 表重建语料 + BM25 + 向量索引（扫描/嵌入完成后调用一次） */
  refresh(): { chunks: number; vectors: number; vectors_reset: boolean } {
    const all = this.store.loadAllChunks().filter((c) => c.deleted_at === null);
    this.corpus = all.map((c) => ({
      chunk_id: c.chunk_id,
      doc_id: c.doc_id,
      heading_path: c.heading_path,
      text: c.text,
    }));
    this.bm25 = buildBm25Index(
      all.map((c) => ({ id: c.chunk_id, text: c.text, heading_path: c.heading_path })),
    );
    this.index = buildKbVectorIndex(this.store.listReady());
    return {
      chunks: this.corpus.length,
      vectors: this.index.count,
      vectors_reset: this.store.vectorsReset,
    };
  }

  async search(query: string, options: KbSearchOptions = {}): Promise<KbSearchHit[]> {
    if (this.disposed) return [];
    return searchKbChunks({
      query,
      corpus: this.corpus,
      bm25: this.bm25,
      index: this.index,
      options: { ...options, embedder: options.embedder ?? this.opts.embedder ?? null },
    });
  }

  /** 释放内存矩阵（模型/索引空闲卸载路径） */
  dispose(): void {
    this.disposed = true;
    this.corpus = [];
    this.bm25 = buildBm25Index([]);
    this.index = null;
  }

  stats(): { chunks: number; vectors: number; dim: number; disposed: boolean } {
    return {
      chunks: this.corpus.length,
      vectors: this.index?.count ?? 0,
      dim: this.index?.dim ?? 0,
      disposed: this.disposed,
    };
  }
}
