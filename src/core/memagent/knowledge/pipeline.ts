// KB-MOUNT v1 P2 编排：扫描（P1）→ 桥接入库 → 增量嵌入 → 建检索索引。
//
// 定位：把 P1/P2 已有能力串成**一条可验收的路径**（§4.9 B1「白名单非 private 块 100% ready」），
// 不做新的业务判定——每一步都只是调用已实现模块，编排层不藏口径。
//
// 分层：本文件属内核（core），不碰 Electron / IPC；生命周期（何时跑、跑多久）由调用方（主进程）决定。
import { KbStore } from './store.ts';
import { scanSource, type ScanOutcome } from './scanner.ts';
import { getSource } from './sourceConfig.ts';
import { bridgeChunksToStore, type BridgeResult } from './chunkBridge.ts';
import {
  openKbChunkStore,
  buildKbVectorFingerprint,
  type KbChunkStore,
} from './chunkStore.ts';
import { drainPendingChunks, type EmbedQueueResult, type KbEmbedder } from './embedQueue.ts';
import { KbSearchEngine } from './kbSearch.ts';
import { knowledgeRoot } from './paths.ts';
import type { KbSource } from './types.ts';

/** 向量库文件名（§4.4） */
export const KB_CHUNK_DB = 'chunks.sqlite.db';

export function chunkDbPath(dataRoot: string): string {
  return `${knowledgeRoot(dataRoot)}/${KB_CHUNK_DB}`;
}

/**
 * 从 catalog 取「可见文档」白名单（sensitivity != private 且未删除）。
 * 检索层的 private 过滤靠它，chunk 表不复制敏感级（单一真源在 catalog）。
 */
export function visibleDocIds(dataRoot: string): string[] {
  const catalog = new KbStore(dataRoot).loadCatalog();
  const out: string[] = [];
  for (const [docId, doc] of catalog) {
    if (doc.sensitivity === 'private') continue;
    if (doc.deleted_at !== null) continue;
    out.push(docId);
  }
  return out;
}

export interface KbIngestOptions {
  dataRoot: string;
  sourceId: string;
  /** 不传则不走向量：只做扫描 + 入库（模型未就绪时的可用路径） */
  embedder?: KbEmbedder | null;
  /** 本次嵌入最多跑几批（分片续跑）；缺省一次跑完 */
  maxBatches?: number;
  /** 批大小，缺省 16 */
  batch?: number;
  now?: number;
  /** 复用外部已打开的库（测试/主进程长连接）；不传则自开自关 */
  store?: KbChunkStore;
  /** 复用外部检索引擎（主进程缓存）；不传则只做数据，不建索引 */
  engine?: KbSearchEngine | null;
}

export interface KbIngestOutcome {
  source: KbSource;
  scan: ScanOutcome['stats'];
  bridged: BridgeResult;
  embed: EmbedQueueResult | null;
  /** 向量库统计（嵌入后） */
  store: ReturnType<KbChunkStore['stats']>;
  /** 索引刷新结果（未传 engine 时为 null） */
  index: { chunks: number; vectors: number; vectors_reset: boolean } | null;
}

/**
 * 跑一次「扫描 → 入库 → 嵌入 → 建索引」。
 * 语义要点：
 * - 扫描被锁（别的 pid 正在扫）时**不嵌也不建索引**，直接返回，避免把半批数据当全量；
 * - 未传 embedder 时 `embed=null`，块停在 pending，UI 应显示「待向量化」而不是「已完成」；
 * - `engine` 传入才会 refresh，且 refresh 前已把向量写完（同进程顺序保证）。
 */
export async function runKbIngest(opts: KbIngestOptions): Promise<KbIngestOutcome> {
  const now = opts.now ?? Date.now();
  const source = getSource(opts.dataRoot, opts.sourceId);
  if (!source) throw new Error(`接入源不存在：${opts.sourceId}`);

  const scanOutcome = await scanSource({
    dataRoot: opts.dataRoot,
    source,
    now,
  });

  const owned = opts.store ?? openKbChunkStore(chunkDbPath(opts.dataRoot));
  try {
    // 桥接入库：只导「catalog 里已知 source 的文档」，未知来源跳过（不猜）
    const jsonlChunks = new KbStore(opts.dataRoot).loadChunks();
    const sourceIdByDoc = new Map<string, string>();
    for (const [docId, doc] of new KbStore(opts.dataRoot).loadCatalog()) {
      sourceIdByDoc.set(docId, doc.source_id);
    }
    const bridged = bridgeChunksToStore(owned, jsonlChunks, sourceIdByDoc, now);

    let embed: EmbedQueueResult | null = null;
    if (opts.embedder) {
      embed = await drainPendingChunks(owned, opts.embedder, {
        batch: opts.batch,
        maxBatches: opts.maxBatches,
      });
    }

    let index: KbIngestOutcome['index'] = null;
    if (opts.engine) {
      index = opts.engine.refresh();
    }

    return {
      source,
      scan: scanOutcome.stats,
      bridged,
      embed,
      store: owned.stats(),
      index,
    };
  } finally {
    if (!opts.store) owned.close();
  }
}

/** 打开某数据根的 chunk 库（主进程长连接用） */
export function openChunkStoreFor(dataRoot: string): KbChunkStore {
  return openKbChunkStore(chunkDbPath(dataRoot), buildKbVectorFingerprint());
}
