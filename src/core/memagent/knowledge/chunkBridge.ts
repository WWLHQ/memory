// KB-MOUNT v1 P2：P1 旁表（`chunks.jsonl`）→ P2 向量库（`chunks.sqlite.db`）的桥。
//
// 为什么需要这一层（边界台账已记）：§1.3 写 `chunks.jsonl`、§4.4 写 `chunks.sqlite.db`，
// 两处口径是规格内部演进的结果。P1 已按 JSONL 落地并交付，P2 不回头改 P1 的写路径，
// 而是提供**幂等桥接**：按 chunk_id upsert 进 sqlite，正文不重解析、记忆条目不重写。
// 后续（P2 收尾或 P3）可由 scanner 直接写 sqlite，本桥保留为「老库升级/重建」入口。
import type { KbChunk } from './types.ts';
import type { KbChunkStore } from './chunkStore.ts';

export const KB_BRIDGE_META_KEY = 'jsonl_bridged_at';

export interface BridgeResult {
  /** 新插入或内容变更（需重嵌）的块数 */
  imported: number;
  /** 已存在且正文未变（不改状态）的块数 */
  unchanged: number;
  /** 因缺 doc→source 映射被跳过的块数 */
  skipped: number;
}

/**
 * 把 JSONL 里的分块灌进 sqlite。
 * - 幂等：`upsertChunks` 在 text_hash 不变时不动 status（已 ready 的不会被打回 pending）；
 * - 缺 `source_id` 映射的块**跳过并计数**，不猜来源（猜错会让出处指向别的 vault）。
 */
export function bridgeChunksToStore(
  store: KbChunkStore,
  chunks: KbChunk[],
  sourceIdByDoc: Map<string, string>,
  now: number = Date.now(),
): BridgeResult {
  const rows = [];
  let skipped = 0;
  for (const c of chunks) {
    const sourceId = sourceIdByDoc.get(c.doc_id);
    if (!sourceId) {
      skipped += 1;
      continue;
    }
    rows.push({
      ...c,
      source_id: sourceId,
      deleted_at: null,
    });
  }

  const before = store.stats().by_status.pending;
  if (rows.length > 0) store.upsertChunks(rows);
  const after = store.stats();

  // 判据：pending 增加量 = 新插入 / 正文变更的块（同文重复 upsert 不会把 ready 打回 pending）
  const imported = Math.max(0, after.by_status.pending - before);
  store.setMeta(KB_BRIDGE_META_KEY, String(now));
  return { imported, unchanged: rows.length - imported, skipped };
}
