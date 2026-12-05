// 2026-12-05：dense 向量持久缓存（召回提速的唯一结构性手段）。
//
// 背景（现查）：bge-m3-int8 在 4 线程 CPU 上单条正文约 300ms，一次召回 24 条候选 → 7s 起，
// 加上编码/排队实测热态 12–14s；而候选正文绝大多数长期不变，向量本可复用。
// 进程内缓存（BgeM3Int8Provider.cache）两个缺陷：① 重启即失效；② 换 query 候选集就变，
// 命中率低。本模块把 dense 向量按「正文 sha256」落盘，召回只需编码 query + 真正没见过的正文。
//
// 定位：纯派生数据（缓存）。删掉本文件对应的 sqlite 只会让下一次召回变慢，不影响任何语义；
// 因此不并入 memories.sqlite.db（避免污染主库 schema / 迁移 / 备份口径）。
//
// 失败一律降级为「无缓存」：任何 sqlite 异常都返回 null，由调用方继续走模型，
// 绝不让缓存故障影响召回可用性。
//
// P1（2026-12-05）：key 纳入「模型指纹」。原实现 key 只有 sha256(正文)，换模型 / 改 dim /
// 改 maxLength / 改 prefix 之后旧向量仍被当有效命中 → 静默用错口径的向量，召回质量掉但零报错。
// 现 key = `<fingerprint>|sha256(正文)`，并用 dense_meta 表记录当前指纹：
// 指纹不一致 → 整表清空重建（派生数据，清空只损失一次重算），绝不拿旧口径向量充数。
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DenseVectorCache } from '../core/memagent/types.ts';
import { createDenseMemIndex, ensureDenseMemTable, type DenseMemIndex } from './denseMemIndex.ts';

export type { DenseVectorCache };

/**
 * P3（2026-12-05）：向量缓存 + 内存矩阵索引的组合体。
 * 两者共用**同一个 sqlite 连接与同一个文件**（`dense-vectors.sqlite.db`）：
 * 缓存负责「正文 → 向量」的持久化，索引负责「记忆 → 向量」的进程内扫描。
 */
export interface DenseVectorStore extends DenseVectorCache {
  /** 全库语义扫描矩阵（未 reload 前为空，scan 返回空 Map） */
  readonly memIndex: DenseMemIndex;
}

/**
 * 行数上限。bge-m3 dim=1024 → 4KB/条，12000 条 ≈ 48MB；
 * 现网 8457 条记忆，留 1.4 倍余量。超出按 created_at 淘汰最旧 10%。
 */
export const DEFAULT_VECTOR_CACHE_MAX_ROWS = 12_000;

/** 无指纹时代的占位指纹；只在未显式传指纹时使用（测试/旧调用方），装配层必须显式传 */
export const DEFAULT_VECTOR_FINGERPRINT = 'v0';

export interface VectorFingerprintParts {
  /** 模型标识（如 MahradHosseini/bge-m3-onnx-int8）；缺省 '' */
  modelId?: string;
  dim: number;
  /** 截断上限：改它等于换了编码口径，旧向量作废 */
  maxLength: number;
  /** query/passage 前缀：改它同样作废 */
  prefix: string;
}

/**
 * 编码口径指纹。字段顺序固定，任一变化即产生不同指纹 → 整库失效重建。
 * 用 `@` 连接（不参与 key 分隔，key 分隔用 `|`），并把 `|` 替换掉，防 key 解析歧义。
 */
export function buildVectorFingerprint(p: VectorFingerprintParts): string {
  if (!Number.isInteger(p.dim) || p.dim <= 0) throw new Error(`非法 dim：${p.dim}`);
  if (!Number.isInteger(p.maxLength) || p.maxLength <= 0) throw new Error(`非法 maxLength：${p.maxLength}`);
  return [p.modelId ?? '', p.dim, p.maxLength, p.prefix].join('@').replace(/\|/g, '/');
}

function hashOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 建一个 sqlite 支撑的 dense 向量缓存。任何构造失败都返回 null（调用方视为无缓存）。
 */
export function createDenseVectorStore(
  file: string,
  maxRows: number = DEFAULT_VECTOR_CACHE_MAX_ROWS,
  fingerprint: string = DEFAULT_VECTOR_FINGERPRINT,
): DenseVectorStore | null {
  let db: DatabaseSync;
  try {
    mkdirSync(dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec(`CREATE TABLE IF NOT EXISTS dense_vectors (
      hash TEXT PRIMARY KEY,
      dim INTEGER NOT NULL,
      vec BLOB NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    db.exec('CREATE TABLE IF NOT EXISTS dense_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    // P3：记忆 ↔ 向量 的索引表（内存矩阵的来源）；与 dense_vectors 同库同连接
    ensureDenseMemTable(db);
  } catch {
    return null;
  }

  // 指纹校验：不一致（或旧库没有 meta）→ 清空整表。旧库的 key 是纯 sha256、不含 `|`，
  // 即便漏清也不会被新 key 命中，但仍占行数并干扰淘汰，故一律清掉。
  let stale = false;
  try {
    const row = db.prepare('SELECT v FROM dense_meta WHERE k = ?').get('fingerprint') as { v?: string } | undefined;
    if (row?.v !== fingerprint) {
      db.exec('DELETE FROM dense_vectors');
      db.prepare('INSERT OR REPLACE INTO dense_meta (k, v) VALUES (?, ?)').run('fingerprint', fingerprint);
      stale = true;
    }
  } catch {
    // meta 读写失败不阻断缓存：本轮按「无历史行」继续（get 会自然全 miss）
    stale = true;
  }

  let count = 0;
  if (!stale) {
    try {
      const row = db.prepare('SELECT COUNT(*) AS c FROM dense_vectors').get() as { c?: number } | undefined;
      count = Number(row?.c ?? 0);
    } catch {
      count = 0;
    }
  }

  /** key = 指纹 + 正文哈希：口径变了 key 必然不同，物理上不可能误命中 */
  const keyOf = (text: string): string => `${fingerprint}|${hashOf(text)}`;

  const getStmt = db.prepare('SELECT vec, dim FROM dense_vectors WHERE hash = ?');
  const putStmt = db.prepare(
    'INSERT OR REPLACE INTO dense_vectors (hash, dim, vec, created_at) VALUES (?, ?, ?, ?)',
  );
  const pruneStmt = db.prepare(
    `DELETE FROM dense_vectors WHERE hash IN (
       SELECT hash FROM dense_vectors ORDER BY created_at ASC LIMIT ?
     )`,
  );

  let closed = false;

  // P3：内存矩阵索引（与缓存共享同一连接与同一 keyOf 口径）
  const memIndex = createDenseMemIndex(db, fingerprint, keyOf);

  return {
    memIndex,

    get(text: string): number[] | null {
      if (closed) return null;
      try {
        const row = getStmt.get(keyOf(text)) as { vec?: Uint8Array; dim?: number } | undefined;
        if (!row?.vec || !row.dim) return null;
        const buf = Buffer.from(row.vec);
        // BLOB 长度必须与维度自洽，否则视为脏数据（不猜、不截断）
        if (buf.byteLength !== row.dim * 4) return null;
        const out = Array.from({ length: row.dim }, (_, i) => buf.readFloatLE(i * 4));
        return out;
      } catch {
        return null;
      }
    },

    set(text: string, vec: number[]): void {
      if (closed || vec.length === 0) return;
      try {
        const buf = Buffer.allocUnsafe(vec.length * 4);
        for (let i = 0; i < vec.length; i++) buf.writeFloatLE(vec[i]!, i * 4);
        const key = keyOf(text);
        // 已存在则只覆盖值，不涨计数（否则重复编码同一正文会虚高，提前触发淘汰）
        const exists = getStmt.get(key) !== undefined;
        putStmt.run(key, vec.length, buf, Date.now());
        if (!exists) count += 1;
        if (count > maxRows) {
          const drop = Math.max(1, Math.floor(maxRows * 0.1));
          pruneStmt.run(drop);
          count = Math.max(0, count - drop);
        }
      } catch {
        // 写失败只丢缓存，不影响本轮召回结果
      }
    },

    get count(): number {
      return count;
    },

    get fingerprint(): string {
      return fingerprint;
    },

    close(): void {
      if (closed) return;
      closed = true;
      try { memIndex.close(); } catch { /* 索引关闭失败不影响后续 */ }
      try {
        db.close();
      } catch {
        // 关闭失败不影响进程退出
      }
    },
  };
}
