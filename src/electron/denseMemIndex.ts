// P3（2026-12-05）：dense 向量「按记忆 id 索引」的进程内矩阵——把召回粗排从
// 「全量加载 8400 条 Memory（含 1024 维 embedding，约 168MB JSON）」改成
// 「一次点积扫描（6014×1024 ≈ 6.2M 次乘加）」。
//
// 为什么必须常驻内存：向量本体 6014 条 × 4KB ≈ 24MB。若每次召回从 sqlite 读 24MB BLOB，
// 光 IO 就 50ms+，不比现在的 526ms 好多少；常驻后扫描本身是纯浮点运算。
//
// 三条纪律：
//  1. 幂等重建：矩阵只是派生数据，`reload()` 随时可按库重建；重建期间旧矩阵继续服务（不阻塞召回）。
//  2. 缺失即降级：新写入但还没编码的记忆不在矩阵里 → `scan()` 不返回它，调用方回退词法分数，
//     绝不返回 0 冒充「语义不相关」。
//  3. 指纹一致：dense_mem 的 hash 用与向量缓存**同一个 keyOf**（`指纹|sha256(正文)`），
//     换模型后旧映射自然失效，不会把旧口径向量当成新口径。
import { DatabaseSync } from 'node:sqlite';

/** 矩阵里的一行：mem_id 与其向量在扁平缓冲里的偏移 */
export interface DenseMemIndex {
  /** 矩阵当前条目数（可服务的记忆条数） */
  readonly size: number;
  /** 从 sqlite 重建（同步、幂等；失败保留旧矩阵） */
  reload(): void;
  /**
   * 记录「mem_id ↔ 正文」的映射。向量本体由向量缓存负责写入，
   * 本方法只建索引；正文变化时 hash 变化 → 旧行 UPDATE 成新 hash。
   */
  ensure(mem_id: string, text: string): void;
  /** 删除映射（记忆被删/合并时调用；矩阵行留空洞不搬移，换取 O(1)） */
  drop(mem_id: string): void;
  /** 全库余弦扫描：mem_id → 余弦（缺失条目不在 Map 里，调用方据此回退） */
  scan(query: number[]): Map<string, number>;
  close(): void;
}

const FLOAT_BYTES = 4;

/** 建索引表（幂等）。由 store 在构造时调用一次。 */
export function ensureDenseMemTable(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS dense_mem (
    mem_id     TEXT PRIMARY KEY,
    hash       TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_dense_mem_hash ON dense_mem (hash)');
}

/**
 * 建内存矩阵索引。`keyOf` 必须与向量缓存**同一个 keyOf**（指纹 + 正文哈希）。
 *
 * `_fingerprint` 只是签名占位：指纹一致性不在这里二次校验——换模型时向量缓存会把
 * `dense_vectors` 整表清空，`dense_mem.hash` 就 JOIN 不上任何行，映射自然失效；
 * 再在这里比一次指纹属重复防御，反而容易漏改两处。
 */
export function createDenseMemIndex(
  db: DatabaseSync,
  _fingerprint: string,
  keyOf: (text: string) => string,
): DenseMemIndex {
  let ids: string[] = [];
  let rowOf = new Map<string, number>();
  let flat = new Float32Array(0);
  let dim = 0;
  let size = 0;
  let closed = false;

  const stmtByMem = db.prepare(
    `SELECT m.mem_id AS mem_id, v.dim AS dim, v.vec AS vec
       FROM dense_mem m JOIN dense_vectors v ON v.hash = m.hash`,
  );
  const stmtUpsertMem = db.prepare(
    'INSERT OR REPLACE INTO dense_mem (mem_id, hash, updated_at) VALUES (?, ?, ?)',
  );
  const stmtDropMem = db.prepare('DELETE FROM dense_mem WHERE mem_id = ?');

  const decode = (buf: Uint8Array, rowDim: number): Float32Array | null => {
    if (buf.byteLength !== rowDim * FLOAT_BYTES) return null; // 脏数据不猜、不截断
    const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
    const out = new Float32Array(rowDim);
    for (let i = 0; i < rowDim; i++) out[i] = b.readFloatLE(i * FLOAT_BYTES);
    return out;
  };

  const reload = (): void => {
    if (closed) return;
    try {
      const rows = stmtByMem.all() as { mem_id: string; dim: number; vec: Uint8Array }[];
      const nextIds: string[] = [];
      const vectors: Float32Array[] = [];
      let nextDim = 0;
      for (const r of rows) {
        if (!Number.isInteger(r.dim) || r.dim <= 0) continue;
        if (nextDim === 0) nextDim = r.dim;
        if (r.dim !== nextDim) continue; // 维度不一致的行跳过（换模型中途的残留）
        const v = decode(r.vec, r.dim);
        if (!v) continue;
        nextIds.push(r.mem_id);
        vectors.push(v);
      }
      const nextFlat = new Float32Array(vectors.length * nextDim);
      for (let i = 0; i < vectors.length; i++) nextFlat.set(vectors[i]!, i * nextDim);
      const nextRowOf = new Map<string, number>();
      for (let i = 0; i < nextIds.length; i++) nextRowOf.set(nextIds[i]!, i);
      // 原子替换：重建失败时上面的 try 会抛，旧矩阵原样保留
      ids = nextIds;
      rowOf = nextRowOf;
      flat = nextFlat;
      dim = nextDim;
      size = nextIds.length;
    } catch {
      // 保留旧矩阵（降级为「本次不刷新」），不影响召回可用性
    }
  };

  const ensure = (mem_id: string, text: string): void => {
    if (closed || !mem_id || text.trim().length === 0) return;
    try {
      stmtUpsertMem.run(mem_id, keyOf(text), Date.now());
    } catch {
      // 写失败只丢一条索引，不影响召回
    }
  };

  const drop = (mem_id: string): void => {
    if (closed) return;
    try {
      stmtDropMem.run(mem_id);
    } catch {
      // 同上
    }
    if (rowOf.delete(mem_id)) size = Math.max(0, size - 1);
  };

  const scan = (query: number[]): Map<string, number> => {
    const out = new Map<string, number>();
    if (closed || size === 0 || dim === 0 || query.length !== dim) return out;
    const q = query;
    const buf = flat;
    const d = dim;
    let off = 0;
    for (let i = 0; i < ids.length; i++, off += d) {
      // 四路展开：既省循环开销，也让 V8 更容易把累加器留在寄存器里
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
      let k = 0;
      for (; k + 3 < d; k += 4) {
        const b0 = buf[off + k]!, b1 = buf[off + k + 1]!, b2 = buf[off + k + 2]!, b3 = buf[off + k + 3]!;
        s0 += q[k]! * b0;
        s1 += q[k + 1]! * b1;
        s2 += q[k + 2]! * b2;
        s3 += q[k + 3]! * b3;
      }
      for (; k < d; k++) s0 += q[k]! * buf[off + k]!;
      out.set(ids[i]!, s0 + s1 + s2 + s3);
    }
    return out;
  };

  // 构造时不自动加载：6014 条 ≈ 100–300ms，bootstrap 期同步做会拖慢启动。
  // 由调用方在空闲时机显式 reload()；未加载前 scan() 返回空 Map（调用方回退词法分数）。

  return {
    get size() { return size; },
    reload,
    ensure,
    drop,
    scan,
    close(): void {
      closed = true;
      ids = [];
      rowOf = new Map();
      flat = new Float32Array(0);
      size = 0;
    },
  };
}
