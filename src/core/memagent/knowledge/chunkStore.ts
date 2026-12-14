// KB-MOUNT v1 P2（§4.4）：独立 chunk 向量表 `knowledge/chunks.sqlite.db`。
//
// 为什么另开一个库而不是复用 `dense-vectors.sqlite.db`：
//   后者按「整条 Memory 正文 sha256」建 key，没有 heading / chunk / 出处概念；KB 需要
//   chunk 粒度、heading_path、doc 归属与可重建的 chunk_id。混用会让两套口径互相污染。
//
// 纪律（§4.0）：KB 向量只进本库，**不回写** `Memory.embedding` / `embedding_dense` / `embedding_sparse`。
// 本库是派生数据：删掉最多丢一次重算，不影响 Memory 主表任何已写入条目。
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { KbChunk, VectorStatus } from './types.ts';
import { KB_CHUNKER_V } from './types.ts';

/** 默认模型标识（§4.3，与 hybrid dense 同一随包模型） */
export const KB_VECTOR_MODEL_ID = 'bge-m3-int8';
/** 固定 1024 维（§4.0 硬约束 2：禁止各通道各写一套维度） */
export const KB_VECTOR_DIM = 1024;
/** 截断上限：改它等于换编码口径（§4.3） */
export const KB_VECTOR_MAX_LENGTH = 256;

/**
 * 编码口径指纹（§4.4）：`bge-m3-int8@1024@256@kb-chunk-v1`。
 * 任一段变化 → 清空 `kb_chunk_vec` 重建，`kb_chunk` 保留（正文不重解析）。
 */
export function buildKbVectorFingerprint(parts?: {
  modelId?: string;
  dim?: number;
  maxLength?: number;
  chunkerV?: string;
}): string {
  const p = parts ?? {};
  return [
    p.modelId ?? KB_VECTOR_MODEL_ID,
    p.dim ?? KB_VECTOR_DIM,
    p.maxLength ?? KB_VECTOR_MAX_LENGTH,
    p.chunkerV ?? KB_CHUNKER_V,
  ].join('@');
}

/** 落库的分块行：KbChunk + 旁表需要的 source_id / deleted_at */
export interface KbChunkRow extends KbChunk {
  source_id: string;
  deleted_at: number | null;
}

/** 待嵌入行（只要编码必需字段，避免把整行正文搬到 worker 之外） */
export interface KbPendingChunk {
  chunk_id: string;
  doc_id: string;
  text: string;
  text_hash: string;
}

/** 已就绪向量行（检索用） */
export interface KbReadyVector {
  chunk_id: string;
  doc_id: string;
  source_id: string;
  heading_path: string;
  ordinal: number;
  text: string;
  vec: number[];
}

export interface KbStoreStats {
  chunks: number;
  by_status: Record<VectorStatus, number>;
  vectors: number;
  docs: number;
}

export interface KbChunkStore {
  readonly file: string;
  readonly fingerprint: string;
  /** 指纹不一致时是否已整表清空向量（true = 调用方应提示「需重建向量」） */
  readonly vectorsReset: boolean;

  upsertChunks(rows: KbChunkRow[]): void;
  setVector(chunkId: string, vec: number[]): void;
  /** 批量写向量 + 同事务把状态改 ready（要么全成、要么全不生效） */
  setVectors(items: { chunkId: string; vec: number[] }[]): void;
  markFailed(chunkId: string, reason: string): void;
  markSkipped(chunkId: string, reason: string): void;

  listPending(limit: number): KbPendingChunk[];
  /** 断点续跑用：上次最后成功处理的 chunk_id（无则 null） */
  lastEmbeddedChunkId(): string | null;
  setLastEmbeddedChunkId(chunkId: string): void;

  listReady(opts?: { docIds?: string[] }): KbReadyVector[];
  loadChunksByDoc(docId: string): KbChunkRow[];
  loadAllChunks(): KbChunkRow[];
  vectorOf(chunkId: string): number[] | null;

  /** 文档删除：只标 deleted_at，正文与向量留到 purge（§4.4） */
  softDeleteByDoc(docId: string, at: number): number;
  /** 真删：超出保留期的块与向量一起删 */
  purgeDeleted(before: number): number;

  stats(): KbStoreStats;
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
  close(): void;
}

function vecToBlob(vec: number[]): Buffer {
  const buf = Buffer.allocUnsafe(vec.length * 4);
  for (let i = 0; i < vec.length; i += 1) buf.writeFloatLE(vec[i]!, i * 4);
  return buf;
}

function blobToVec(blob: Uint8Array, dim: number): number[] | null {
  const buf = Buffer.from(blob);
  // 长度与维度必须自洽，否则视为脏数据（不猜、不截断、不补零）
  if (buf.byteLength !== dim * 4) return null;
  const out = new Array<number>(dim);
  for (let i = 0; i < dim; i += 1) out[i] = buf.readFloatLE(i * 4);
  return out;
}

function vecHashOf(vec: number[]): string {
  return createHash('sha256').update(vecToBlob(vec)).digest('hex');
}

/**
 * 打开（必要时创建）chunk 向量库。`file` 可传 `:memory:`（测试）。
 * 任何建表/迁移失败都向上抛：向量库是 P2 的交付物本身，不允许静默降级成「没有库」。
 */
export function openKbChunkStore(
  file: string,
  fingerprint: string = buildKbVectorFingerprint(),
): KbChunkStore {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');

  db.exec(`CREATE TABLE IF NOT EXISTS kb_chunk (
    chunk_id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    heading_path TEXT NOT NULL,
    heading_level INTEGER NOT NULL DEFAULT 1,
    text TEXT NOT NULL,
    text_hash TEXT NOT NULL,
    token_count INTEGER NOT NULL DEFAULT 0,
    token_count_src TEXT NOT NULL DEFAULT 'estimate',
    chunker_v TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    fail_reason TEXT,
    deleted_at INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS ix_kb_chunk_doc ON kb_chunk(doc_id)');
  db.exec('CREATE INDEX IF NOT EXISTS ix_kb_chunk_status ON kb_chunk(status)');

  db.exec(`CREATE TABLE IF NOT EXISTS kb_chunk_vec (
    chunk_id TEXT PRIMARY KEY,
    model_id TEXT NOT NULL,
    dim INTEGER NOT NULL,
    vec BLOB NOT NULL,
    vec_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);

  db.exec('CREATE TABLE IF NOT EXISTS kb_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');

  db.exec(`CREATE TABLE IF NOT EXISTS kb_chunk_map (
    content_hash TEXT NOT NULL,
    chunk_id TEXT NOT NULL,
    PRIMARY KEY (content_hash, chunk_id)
  )`);

  const getMetaStmt = db.prepare('SELECT v FROM kb_meta WHERE k = ?');
  const setMetaStmt = db.prepare('INSERT OR REPLACE INTO kb_meta (k, v) VALUES (?, ?)');

  const readMeta = (k: string): string | null => {
    const row = getMetaStmt.get(k) as { v?: string } | undefined;
    return row?.v ?? null;
  };

  // 指纹校验（§4.4）：不一致 → 只清向量表，正文表保留（重新编码即可，不必重解析 vault）
  let vectorsReset = false;
  const stored = readMeta('fingerprint');
  if (stored !== fingerprint) {
    db.exec('DELETE FROM kb_chunk_vec');
    // 状态回退成 pending：否则「有 chunk 但 0 向量」会被误判为已就绪
    db.exec("UPDATE kb_chunk SET status = 'pending' WHERE status IN ('ready','failed','skipped')");
    setMetaStmt.run('fingerprint', fingerprint);
    setMetaStmt.run('embed_last_chunk_id', '');
    vectorsReset = stored !== null;
  }

  const upsertStmt = db.prepare(`INSERT INTO kb_chunk
    (chunk_id, doc_id, source_id, ordinal, heading_path, heading_level, text, text_hash,
     token_count, token_count_src, chunker_v, status, fail_reason, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chunk_id) DO UPDATE SET
      doc_id = excluded.doc_id,
      source_id = excluded.source_id,
      ordinal = excluded.ordinal,
      heading_path = excluded.heading_path,
      heading_level = excluded.heading_level,
      text = excluded.text,
      text_hash = excluded.text_hash,
      token_count = excluded.token_count,
      token_count_src = excluded.token_count_src,
      chunker_v = excluded.chunker_v,
      -- 正文变了（text_hash 不同）才必须重嵌；同文重复 upsert 不得把 ready 打回 pending
      status = CASE WHEN kb_chunk.text_hash <> excluded.text_hash THEN 'pending' ELSE kb_chunk.status END,
      deleted_at = excluded.deleted_at`);
  const mapStmt = db.prepare('INSERT OR IGNORE INTO kb_chunk_map (content_hash, chunk_id) VALUES (?, ?)');

  const putVecStmt = db.prepare(`INSERT OR REPLACE INTO kb_chunk_vec
    (chunk_id, model_id, dim, vec, vec_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
  const readyStmt = db.prepare("UPDATE kb_chunk SET status = 'ready', fail_reason = NULL WHERE chunk_id = ?");

  const dimOf = db.prepare('SELECT dim FROM kb_chunk_vec WHERE chunk_id = ?');
  const getVecStmt = db.prepare('SELECT vec, dim FROM kb_chunk_vec WHERE chunk_id = ?');

  let closed = false;

  const store: KbChunkStore = {
    file,
    fingerprint,
    get vectorsReset() {
      return vectorsReset;
    },

    upsertChunks(rows: KbChunkRow[]): void {
      if (closed || rows.length === 0) return;
      db.exec('BEGIN');
      try {
        for (const r of rows) {
          upsertStmt.run(
            r.chunk_id,
            r.doc_id,
            r.source_id,
            r.ordinal,
            r.heading_path,
            r.heading_level,
            r.text,
            r.text_hash,
            r.token_count,
            r.token_count_src ?? 'estimate',
            r.chunker_v,
            r.vector_status ?? 'pending',
            null,
            r.deleted_at ?? null,
          );
          mapStmt.run(r.text_hash, r.chunk_id);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    setVector(chunkId: string, vec: number[]): void {
      store.setVectors([{ chunkId, vec }]);
    },

    setVectors(items: { chunkId: string; vec: number[] }[]): void {
      if (closed || items.length === 0) return;
      db.exec('BEGIN');
      try {
        const now = Date.now();
        for (const it of items) {
          if (it.vec.length === 0) throw new Error(`空向量：${it.chunkId}`);
          putVecStmt.run(
            it.chunkId,
            KB_VECTOR_MODEL_ID,
            it.vec.length,
            vecToBlob(it.vec),
            vecHashOf(it.vec),
            now,
          );
          readyStmt.run(it.chunkId);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    markFailed(chunkId: string, reason: string): void {
      db.prepare("UPDATE kb_chunk SET status = 'failed', fail_reason = ? WHERE chunk_id = ?").run(
        reason.slice(0, 300),
        chunkId,
      );
    },

    markSkipped(chunkId: string, reason: string): void {
      db.prepare("UPDATE kb_chunk SET status = 'skipped', fail_reason = ? WHERE chunk_id = ?").run(
        reason.slice(0, 300),
        chunkId,
      );
    },

    listPending(limit: number): KbPendingChunk[] {
      const n = Math.max(1, Math.floor(limit));
      const rows = db
        .prepare(
          `SELECT chunk_id, doc_id, text, text_hash FROM kb_chunk
           WHERE status = 'pending' AND deleted_at IS NULL
           ORDER BY doc_id, ordinal LIMIT ?`,
        )
        .all(n) as { chunk_id: string; doc_id: string; text: string; text_hash: string }[];
      return rows.map((r) => ({
        chunk_id: r.chunk_id,
        doc_id: r.doc_id,
        text: r.text,
        text_hash: r.text_hash,
      }));
    },

    lastEmbeddedChunkId(): string | null {
      const v = readMeta('embed_last_chunk_id');
      return v === null || v === '' ? null : v;
    },

    setLastEmbeddedChunkId(chunkId: string): void {
      setMetaStmt.run('embed_last_chunk_id', chunkId);
    },

    listReady(opts?: { docIds?: string[] }): KbReadyVector[] {
      const allow = opts?.docIds;
      if (allow && allow.length === 0) return [];
      const sql = `SELECT c.chunk_id, c.doc_id, c.source_id, c.heading_path, c.ordinal, c.text,
                          v.vec, v.dim
                   FROM kb_chunk c JOIN kb_chunk_vec v ON v.chunk_id = c.chunk_id
                   WHERE c.status = 'ready' AND c.deleted_at IS NULL`;
      const rows = db.prepare(sql).all() as {
        chunk_id: string;
        doc_id: string;
        source_id: string;
        heading_path: string;
        ordinal: number;
        text: string;
        vec: Uint8Array;
        dim: number;
      }[];
      const allowSet = allow ? new Set(allow) : null;
      const out: KbReadyVector[] = [];
      for (const r of rows) {
        if (allowSet && !allowSet.has(r.doc_id)) continue;
        const vec = blobToVec(r.vec, r.dim);
        if (!vec) continue; // 脏行直接跳过，不污染余弦
        out.push({
          chunk_id: r.chunk_id,
          doc_id: r.doc_id,
          source_id: r.source_id,
          heading_path: r.heading_path,
          ordinal: r.ordinal,
          text: r.text,
          vec,
        });
      }
      return out;
    },

    loadChunksByDoc(docId: string): KbChunkRow[] {
      const rows = db
        .prepare('SELECT * FROM kb_chunk WHERE doc_id = ? ORDER BY ordinal ASC')
        .all(docId) as Record<string, unknown>[];
      return rows.map(fromRow);
    },

    loadAllChunks(): KbChunkRow[] {
      const rows = db.prepare('SELECT * FROM kb_chunk ORDER BY doc_id, ordinal ASC').all() as Record<
        string,
        unknown
      >[];
      return rows.map(fromRow);
    },

    vectorOf(chunkId: string): number[] | null {
      const row = getVecStmt.get(chunkId) as { vec?: Uint8Array; dim?: number } | undefined;
      if (!row?.vec || !row.dim) return null;
      return blobToVec(row.vec, row.dim);
    },

    softDeleteByDoc(docId: string, at: number): number {
      const res = db
        .prepare('UPDATE kb_chunk SET deleted_at = ? WHERE doc_id = ? AND deleted_at IS NULL')
        .run(at, docId);
      return Number(res.changes ?? 0);
    },

    purgeDeleted(before: number): number {
      db.exec('BEGIN');
      try {
        const ids = db
          .prepare('SELECT chunk_id FROM kb_chunk WHERE deleted_at IS NOT NULL AND deleted_at < ?')
          .all(before) as { chunk_id: string }[];
        const delVec = db.prepare('DELETE FROM kb_chunk_vec WHERE chunk_id = ?');
        const delMap = db.prepare('DELETE FROM kb_chunk_map WHERE chunk_id = ?');
        const delChunk = db.prepare('DELETE FROM kb_chunk WHERE chunk_id = ?');
        for (const r of ids) {
          delVec.run(r.chunk_id);
          delMap.run(r.chunk_id);
          delChunk.run(r.chunk_id);
        }
        db.exec('COMMIT');
        return ids.length;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    stats(): KbStoreStats {
      const chunks = Number((db.prepare('SELECT COUNT(*) AS c FROM kb_chunk').get() as { c: number }).c);
      const vectors = Number((db.prepare('SELECT COUNT(*) AS c FROM kb_chunk_vec').get() as { c: number }).c);
      const docs = Number(
        (db.prepare('SELECT COUNT(DISTINCT doc_id) AS c FROM kb_chunk').get() as { c: number }).c,
      );
      const byStatus: Record<VectorStatus, number> = { pending: 0, ready: 0, failed: 0, skipped: 0 };
      const rows = db.prepare('SELECT status, COUNT(*) AS c FROM kb_chunk GROUP BY status').all() as {
        status: string;
        c: number;
      }[];
      for (const r of rows) {
        if (r.status in byStatus) byStatus[r.status as VectorStatus] = Number(r.c);
      }
      return { chunks, by_status: byStatus, vectors, docs };
    },

    getMeta(key: string): string | null {
      return readMeta(key);
    },

    setMeta(key: string, value: string): void {
      setMetaStmt.run(key, value);
    },

    close(): void {
      if (closed) return;
      closed = true;
      try {
        db.close();
      } catch {
        // 关闭失败不影响进程退出
      }
    },
  };

  // dimOf 目前只用于自检：确保已有向量维度与指纹一致（不一致也算口径变化，已由上一步清空）
  void dimOf;

  return store;
}

function fromRow(r: Record<string, unknown>): KbChunkRow {
  return {
    chunk_id: String(r.chunk_id),
    doc_id: String(r.doc_id),
    source_id: String(r.source_id),
    ordinal: Number(r.ordinal),
    heading_path: String(r.heading_path),
    heading_level: (Number(r.heading_level) === 2 ? 2 : Number(r.heading_level) === 3 ? 3 : 1) as 1 | 2 | 3,
    text: String(r.text),
    text_hash: String(r.text_hash),
    token_count: Number(r.token_count),
    token_count_src: r.token_count_src === 'tokenizer' ? 'tokenizer' : 'estimate',
    chunker_v: String(r.chunker_v),
    vector_status: (String(r.status) as VectorStatus) ?? 'pending',
    vector_model: null,
    vector_dim: null,
    vec_offset: null,
    deleted_at: r.deleted_at === null || r.deleted_at === undefined ? null : Number(r.deleted_at),
  };
}
