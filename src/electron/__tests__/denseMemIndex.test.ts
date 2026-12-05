// P3：dense 内存矩阵索引的行为锁——重建、扫描、缺失降级、维度/脏数据容错。
// 这层的错误会直接让召回排序变错（而不是变慢），所以每条纪律都要钉住。
// @vitest-environment node
// （node:sqlite 只在 Node 运行时可用，与 denseVectorStore.test 同口径）
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createDenseMemIndex, ensureDenseMemTable } from '../denseMemIndex.ts';

const FP = 'bge@1024@256@';
const keyOf = (text: string): string => `${FP}|${createHash('sha256').update(text, 'utf8').digest('hex')}`;

function vecBlob(vec: number[]): Buffer {
  const buf = Buffer.allocUnsafe(vec.length * 4);
  vec.forEach((v, i) => buf.writeFloatLE(v, i * 4));
  return buf;
}

describe('denseMemIndex（P3 全库扫描矩阵）', () => {
  let dir: string;
  let db: DatabaseSync;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mam-idx-'));
    db = new DatabaseSync(join(dir, 'v.db'));
    db.exec(`CREATE TABLE dense_vectors (
      hash TEXT PRIMARY KEY, dim INTEGER NOT NULL, vec BLOB NOT NULL, created_at INTEGER NOT NULL)`);
    ensureDenseMemTable(db);
  });

  afterEach(() => {
    try { db.close(); } catch { /* 已关 */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 句柄延迟 */ }
  });

  const put = (memId: string, text: string, vec: number[]): void => {
    db.prepare('INSERT OR REPLACE INTO dense_vectors (hash, dim, vec, created_at) VALUES (?, ?, ?, ?)')
      .run(keyOf(text), vec.length, vecBlob(vec), Date.now());
    db.prepare('INSERT OR REPLACE INTO dense_mem (mem_id, hash, updated_at) VALUES (?, ?, ?)')
      .run(memId, keyOf(text), Date.now());
  };

  it('重建后按 mem_id 返回余弦（归一化向量下等价点积）', () => {
    put('m1', '一', [1, 0, 0]);
    put('m2', '二', [0, 1, 0]);
    const idx = createDenseMemIndex(db, FP, keyOf);
    idx.reload();
    expect(idx.size).toBe(2);
    const scores = idx.scan([1, 0, 0]);
    expect(scores.get('m1')).toBeCloseTo(1, 5);
    expect(scores.get('m2')).toBeCloseTo(0, 5);
  });

  it('矩阵缺失的条目不出现在结果里（调用方据此回退，绝不返回 0 冒充不相关）', () => {
    put('m1', '一', [1, 0, 0]);
    const idx = createDenseMemIndex(db, FP, keyOf);
    idx.reload();
    const scores = idx.scan([1, 0, 0]);
    expect(scores.has('m1')).toBe(true);
    expect(scores.has('从未编码的记忆')).toBe(false);
  });

  it('未 reload 的空矩阵：scan 返回空 Map，不抛错', () => {
    put('m1', '一', [1, 0, 0]);
    const idx = createDenseMemIndex(db, FP, keyOf);
    expect(idx.size).toBe(0);
    expect(idx.scan([1, 0, 0]).size).toBe(0);
  });

  it('ensure 只建索引不搬向量：已编码的正文 reload 后可服务，未编码的仍然缺席', () => {
    put('m1', '已编码', [1, 0, 0]);
    const idx = createDenseMemIndex(db, FP, keyOf);
    idx.ensure('m2', '没编码过');
    idx.reload();
    expect(idx.scan([1, 0, 0]).has('m2')).toBe(false);
    expect(idx.scan([1, 0, 0]).has('m1')).toBe(true);
  });

  it('drop 后不再命中，size 递减', () => {
    put('m1', '一', [1, 0, 0]);
    put('m2', '二', [0, 1, 0]);
    const idx = createDenseMemIndex(db, FP, keyOf);
    idx.reload();
    idx.drop('m1');
    expect(idx.size).toBe(1);
    idx.reload();
    const scores = idx.scan([1, 0, 0]);
    expect(scores.has('m1')).toBe(false);
    expect(scores.has('m2')).toBe(true);
  });

  it('维度与首位不一致的行被跳过（换模型中途残留不会把矩阵算歪）', () => {
    put('m1', '一', [1, 0, 0]);
    put('bad', '坏', [1, 0, 0, 0]);
    const idx = createDenseMemIndex(db, FP, keyOf);
    idx.reload();
    expect(idx.size).toBe(1);
    expect(idx.scan([1, 0, 0]).has('bad')).toBe(false);
  });

  it('BLOB 长度与维度不自洽时跳过该行（脏数据不猜、不截断）', () => {
    db.prepare('INSERT INTO dense_vectors (hash, dim, vec, created_at) VALUES (?, ?, ?, ?)')
      .run(keyOf('脏'), 3, Buffer.alloc(8), Date.now());
    db.prepare('INSERT INTO dense_mem (mem_id, hash, updated_at) VALUES (?, ?, ?)')
      .run('dirty', keyOf('脏'), Date.now());
    const idx = createDenseMemIndex(db, FP, keyOf);
    idx.reload();
    expect(idx.size).toBe(0);
  });

  it('query 维度不符时返回空 Map（绝不用错维度的向量硬算）', () => {
    put('m1', '一', [1, 0, 0]);
    const idx = createDenseMemIndex(db, FP, keyOf);
    idx.reload();
    expect(idx.scan([1, 0]).size).toBe(0);
    expect(idx.scan([]).size).toBe(0);
  });

  it('close 后 scan 返回空 Map，且可重复 close', () => {
    put('m1', '一', [1, 0, 0]);
    const idx = createDenseMemIndex(db, FP, keyOf);
    idx.reload();
    idx.close();
    idx.close();
    expect(idx.scan([1, 0, 0]).size).toBe(0);
  });

  it('长向量（1024 维，四路展开的尾段）仍算得准', () => {
    const dim = 1024;
    const a = Array.from({ length: dim }, (_, i) => (i % 7) / 7);
    const b = Array.from({ length: dim }, (_, i) => ((i + 3) % 5) / 5);
    put('ma', '甲', a);
    put('mb', '乙', b);
    const idx = createDenseMemIndex(db, FP, keyOf);
    idx.reload();
    const scores = idx.scan(a);
    const expected = (x: number[], y: number[]): number => x.reduce((s, v, i) => s + v * y[i]!, 0);
    expect(scores.get('ma')).toBeCloseTo(expected(a, a), 3);
    expect(scores.get('mb')).toBeCloseTo(expected(a, b), 3);
  });
});
