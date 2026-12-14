// KB-MOUNT v1 P2（§4.6 增量嵌入与重建）。
//
// 队列语义：`kb_chunk.status=pending` 即待办；跑完一批把状态改 `ready`（与向量同事务），
// 因此「断点续跑」不需要额外游标——未 ready 的行天然就是剩下的活。`embed_last_chunk_id`
// 只用于日志与观测（最后成功处理的块），不作为续跑依据（用它反而会漏掉中间失败重试的行）。
//
// 失败纪律：单块失败绝不影响整批；批级 embed 抛错时按 maxRetry 重试，仍失败则整批标 failed。
// 维度纪律（§4.0 硬约束 1）：向量长度 ≠ embedder.dim 一律标 failed，禁止混维写入。
import type { KbChunkStore, KbPendingChunk } from './chunkStore.ts';

/** 批大小（§4.6） */
export const KB_EMBED_BATCH = 16;
/** 单批重试次数（§4.6：失败重试 3 次后 failed） */
export const KB_EMBED_MAX_RETRY = 3;

/** 嵌入能力最小契约：与 `EmbeddingProvider` 结构兼容（id/dim/embed），但只依赖这三个字段 */
export interface KbEmbedder {
  readonly id: string;
  readonly dim: number;
  embed(texts: string[]): Promise<number[][]>;
}

export interface EmbedQueueOptions {
  /** 批大小，默认 16 */
  batch?: number;
  /** 单批重试上限，默认 3 */
  maxRetry?: number;
  /** 本次最多处理多少批（默认无限）；用于「一轮跑一点」的分片续跑 */
  maxBatches?: number;
  /** 每批完成回调（进度展示） */
  onProgress?: (p: EmbedProgress) => void;
}

export interface EmbedProgress {
  batch: number;
  embedded: number;
  failed: number;
  remaining_hint: number;
}

export interface EmbedQueueResult {
  embedded: number;
  failed: number;
  batches: number;
  /** 是否还有 pending（true = 本次是分片跑，调用方应继续调度） */
  has_more: boolean;
  duration_ms: number;
  last_chunk_id: string | null;
  errors: { chunk_id: string; reason: string }[];
}

function dimMismatchReason(got: number, want: number): string {
  return `dim_mismatch: got ${got}, want ${want}`;
}

/**
 * 消费 `pending` 队列直到清空（或达到 maxBatches）。
 * 返回统计供 UI/审计展示；任何一批失败都不会抛出（除非 store 本身坏了）。
 */
export async function drainPendingChunks(
  store: KbChunkStore,
  embedder: KbEmbedder,
  opts: EmbedQueueOptions = {},
): Promise<EmbedQueueResult> {
  const batch = Math.max(1, Math.floor(opts.batch ?? KB_EMBED_BATCH));
  const maxRetry = Math.max(0, Math.floor(opts.maxRetry ?? KB_EMBED_MAX_RETRY));
  const maxBatches = opts.maxBatches === undefined ? Number.POSITIVE_INFINITY : opts.maxBatches;
  const started = Date.now();

  let embedded = 0;
  let failed = 0;
  let batches = 0;
  let lastChunkId: string | null = store.lastEmbeddedChunkId();
  const errors: { chunk_id: string; reason: string }[] = [];

  for (;;) {
    if (batches >= maxBatches) break;
    const rows: KbPendingChunk[] = store.listPending(batch);
    if (rows.length === 0) break;

    let vecs: number[][] | null = null;
    let lastErr = '';
    for (let attempt = 0; attempt <= maxRetry; attempt += 1) {
      try {
        vecs = await embedder.embed(rows.map((r) => r.text));
        if (vecs.length !== rows.length) {
          throw new Error(`embed 返回条数不符：${vecs.length} != ${rows.length}`);
        }
        lastErr = '';
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        vecs = null;
      }
    }

    if (vecs === null) {
      // 整批失败：逐行标 failed（保留原因，便于人工重判；不删除正文）
      for (const r of rows) {
        store.markFailed(r.chunk_id, `embed_batch_failed: ${lastErr}`);
        errors.push({ chunk_id: r.chunk_id, reason: lastErr });
        failed += 1;
      }
      batches += 1;
      opts.onProgress?.({ batch: batches, embedded, failed, remaining_hint: 0 });
      continue;
    }

    // 逐条校验维度，合法的合成一批一次写（同事务 ready）
    const ok: { chunkId: string; vec: number[] }[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!;
      const vec = vecs[i];
      if (!Array.isArray(vec) || vec.length === 0) {
        store.markFailed(row.chunk_id, 'empty_vector');
        errors.push({ chunk_id: row.chunk_id, reason: 'empty_vector' });
        failed += 1;
        continue;
      }
      if (vec.length !== embedder.dim) {
        const reason = dimMismatchReason(vec.length, embedder.dim);
        store.markFailed(row.chunk_id, reason);
        errors.push({ chunk_id: row.chunk_id, reason });
        failed += 1;
        continue;
      }
      ok.push({ chunkId: row.chunk_id, vec });
    }

    if (ok.length > 0) {
      store.setVectors(ok);
      embedded += ok.length;
      lastChunkId = ok[ok.length - 1]!.chunkId;
      // 断点记录只作观测口径；真正续跑依据是「还有没有 pending」
      store.setLastEmbeddedChunkId(lastChunkId);
    }

    batches += 1;
    opts.onProgress?.({
      batch: batches,
      embedded,
      failed,
      remaining_hint: store.listPending(1).length,
    });
  }

  const hasMore = store.listPending(1).length > 0;
  return {
    embedded,
    failed,
    batches,
    has_more: hasMore,
    duration_ms: Date.now() - started,
    last_chunk_id: lastChunkId,
    errors,
  };
}
