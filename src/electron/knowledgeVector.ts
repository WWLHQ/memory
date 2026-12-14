// 知识库分块向量：宿主编排层（批次124 B 接线）。
//
// 定位：内核 `core/memagent/knowledge/pipeline.ts` 早就写好「桥接入库 → 增量嵌入 → 建索引」三段，
// 但宿主只 import 了它的 `chunkDbPath` 拿路径做显示，从来没调用过 → `chunks.sqlite.db` 与向量
// 永远不存在，页面只能诚实显示「未取数 · 向量库未建立」。
// 本文件只做「什么时候跑、用哪个 embedder」这两件宿主该管的事，不复制任何内核判定。
//
// 三条边界：
//  1) **没有真实 embedder 就不写向量**：模型未装配（缺文件/开关关）或已降级 hash 时返回
//     `reason='no_embedder'`，块留在 pending，页面显示「待向量化」——绝不用 hash 向量冒充 bge-m3。
//  2) **降级要当场拦**：BgeM3Int8Provider 内部失败会静默切 hash，所以包一层严格 embedder，
//     一旦发现 denseEnabled 已变 false 就抛错，让这一批记 failed（带原因），而不是偷偷写进去。
//  3) **每次调用自开自关 sqlite**：不做长连接。检索侧接线（KbSearchEngine 常驻）是下一步，
//     现在留个常驻句柄只会让 Windows 下临时目录删不掉（测试 afterEach EBUSY），收益为零。
import {
  drainPendingChunks,
  type EmbedQueueResult,
  type KbEmbedder,
} from '../core/memagent/knowledge/embedQueue.ts';
import { bridgeChunksToStore, type BridgeResult } from '../core/memagent/knowledge/chunkBridge.ts';
import { openChunkStoreFor } from '../core/memagent/knowledge/pipeline.ts';
import type { KbStoreStats } from '../core/memagent/knowledge/chunkStore.ts';
import { KbStore } from '../core/memagent/knowledge/store.ts';

/** bge-m3 双路 provider 暴露给本层的最小面；denseEnabled 决定「能不能真写向量」 */
export interface KbDenseProvider extends KbEmbedder {
  readonly id: string;
  readonly dim: number;
  readonly denseEnabled?: boolean;
}

export interface KbVectorDeps {
  dataRoot: string;
  /** null = 没有可用 dense 后端（模型缺文件/已降级）；此时只桥接不嵌入 */
  embedder: KbDenseProvider | null;
  /** 本次最多处理几批（缺省一次排空）；分片续跑时由调用方传 */
  maxBatches?: number;
  batch?: number;
  now?: number;
}

export interface KbVectorSyncResult {
  bridged: BridgeResult;
  embed: EmbedQueueResult | null;
  stats: KbStoreStats;
  /** 本次实际使用的嵌入口径（null = 未嵌入，块留在 pending） */
  embedder: { id: string; dim: number } | null;
  /** ok=嵌入已执行；no_embedder=没有可用 dense 后端，块留 pending（页面据此显示待向量化） */
  reason: 'ok' | 'no_embedder';
}

/** 严格 embedder：把「静默降级成 hash」变成可观测的失败，避免假向量落盘 */
function strictEmbedder(provider: KbDenseProvider): KbEmbedder {
  return {
    id: provider.id,
    dim: provider.dim,
    embed: async (texts: string[]) => {
      const vecs = await provider.embed(texts);
      if (provider.denseEnabled === false) {
        throw new Error('bge-m3 已降级为 hash：拒绝把降级向量当 bge-m3 写入');
      }
      return vecs;
    },
  };
}

/**
 * 桥接 + 嵌入。扫描/提炼成功后调用一次即可（幂等：同文块不会被打回 pending）。
 * 抛错只可能发生在 open 阶段（库被别的进程占用等）；单批嵌入失败由内核记 failed，不影响整次返回。
 */
export async function syncKbVectors(deps: KbVectorDeps): Promise<KbVectorSyncResult> {
  const now = deps.now ?? Date.now();
  const embedder = deps.embedder;
  const kbStore = new KbStore(deps.dataRoot);
  const sourceIdByDoc = new Map<string, string>();
  for (const [docId, doc] of kbStore.loadCatalog()) sourceIdByDoc.set(docId, doc.source_id);

  const store = openChunkStoreFor(deps.dataRoot);
  try {
    const bridged = bridgeChunksToStore(store, kbStore.loadChunks(), sourceIdByDoc, now);
    let embed: EmbedQueueResult | null = null;
    if (embedder) {
      embed = await drainPendingChunks(store, strictEmbedder(embedder), {
        batch: deps.batch,
        maxBatches: deps.maxBatches,
      });
    }
    return {
      bridged,
      embed,
      stats: store.stats(),
      embedder: embedder ? { id: embedder.id, dim: embedder.dim } : null,
      reason: embedder ? 'ok' : 'no_embedder',
    };
  } finally {
    try { store.close(); } catch { /* 关不掉也不影响本次回执 */ }
  }
}
