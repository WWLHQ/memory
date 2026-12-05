// 2026-12-05：dense 向量持久缓存定向测试。
// @vitest-environment node
// （node:sqlite 仅存在于 Node 运行时，jsdom 客户端环境无法打包内建模块）
// 验收：float32 往返保真、维度不符视为未命中（脏数据不参与相似度）、超上限淘汰最旧、
// 文件可重建（删掉不影响语义）、关闭幂等。
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createDenseVectorStore, buildVectorFingerprint } from '../denseVectorStore.ts';

const dirs: string[] = [];
function tmpFile(): string {
  const d = mkdtempSync(join(tmpdir(), 'mam-vec-'));
  dirs.push(d);
  return join(d, 'dense-vectors.sqlite.db');
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('dense 向量持久缓存（召回提速的派生数据）', () => {
  it('写入后可跨实例读回，float32 精度往返', () => {
    const file = tmpFile();
    const a = createDenseVectorStore(file);
    expect(a).not.toBeNull();
    a!.set('正文 A', [0.25, -1.5, 0.1]);
    a!.close();

    const b = createDenseVectorStore(file);
    const got = b!.get('正文 A');
    expect(got).toHaveLength(3);
    expect(got![0]).toBeCloseTo(0.25, 6);
    expect(got![1]).toBeCloseTo(-1.5, 6);
    expect(got![2]).toBeCloseTo(0.1, 6);
    expect(b!.count).toBe(1);
    b!.close();
  });

  it('未写入的正文返回 null（不伪造零向量）', () => {
    const s = createDenseVectorStore(tmpFile())!;
    expect(s.get('从没算过的正文')).toBeNull();
    s.close();
  });

  it('BLOB 长度与维度不自洽时视为未命中，不截断冒充', () => {
    const file = tmpFile();
    const s = createDenseVectorStore(file)!;
    s.set('x', [1, 2, 3]);
    s.close();
    // 直接把 BLOB 改成 2 个 float（dim 仍写 3）：模拟脏数据/截断
    const raw = new DatabaseSync(file);
    raw.prepare('UPDATE dense_vectors SET vec = ? WHERE dim = 3').run(Buffer.alloc(8));
    raw.close();

    const s2 = createDenseVectorStore(file)!;
    expect(s2.get('x')).toBeNull();
    s2.close();
  });

  it('超过上限按最旧淘汰，条数不无限增长', () => {
    const s = createDenseVectorStore(tmpFile(), 10)!;
    for (let i = 0; i < 30; i++) s.set(`正文 ${i}`, [i, 0, 0]);
    expect(s.count).toBeLessThanOrEqual(10);
    // 最新写入的必须还在（淘汰的是最旧）
    expect(s.get('正文 29')).not.toBeNull();
    expect(s.get('正文 0')).toBeNull();
    s.close();
  });

  it('关闭幂等；关闭后读返回 null、写不抛错', () => {
    const s = createDenseVectorStore(tmpFile())!;
    s.set('a', [1, 0]);
    s.close();
    expect(() => s.close()).not.toThrow();
    expect(s.get('a')).toBeNull();
    expect(() => s.set('b', [1, 0])).not.toThrow();
  });

  it('路径不可用（父目录是文件）时返回 null，调用方降级为无缓存', () => {
    const d = mkdtempSync(join(tmpdir(), 'mam-vec-bad-'));
    dirs.push(d);
    const blocker = join(d, 'not-a-dir');
    writeFileSync(blocker, 'x');
    expect(createDenseVectorStore(join(blocker, 'sub', 'v.db'))).toBeNull();
  });
});

// P1（2026-12-05）：key 绑编码口径指纹 —— 换模型 / 改 maxLength / 改 prefix 后，
// 旧向量绝不允许被当有效命中（否则静默用错口径向量，召回质量掉但零报错）。
describe('编码口径指纹（P1）', () => {
  it('指纹随模型 / dim / maxLength / prefix 任一变化而不同', () => {
    const base = { modelId: 'bge-m3', dim: 1024, maxLength: 256, prefix: '' };
    const fp = buildVectorFingerprint(base);
    expect(buildVectorFingerprint({ ...base, modelId: 'other' })).not.toBe(fp);
    expect(buildVectorFingerprint({ ...base, dim: 768 })).not.toBe(fp);
    expect(buildVectorFingerprint({ ...base, maxLength: 384 })).not.toBe(fp);
    expect(buildVectorFingerprint({ ...base, prefix: 'query: ' })).not.toBe(fp);
    expect(buildVectorFingerprint(base)).toBe(fp);
  });

  it('指纹含分隔符 `|` 时被替换，不破坏 key 结构', () => {
    const fp = buildVectorFingerprint({ modelId: 'a|b', dim: 4, maxLength: 8, prefix: '' });
    expect(fp.includes('|')).toBe(false);
  });

  it('同指纹跨实例命中；不同指纹互不命中且旧行被清空', () => {
    const file = tmpFile();
    const a = createDenseVectorStore(file, undefined, 'fp-256')!;
    a.set('正文 X', [1, 2, 3]);
    expect(a.count).toBe(1);
    a.close();

    // 同口径：命中
    const same = createDenseVectorStore(file, undefined, 'fp-256')!;
    expect(same.get('正文 X')).not.toBeNull();
    expect(same.count).toBe(1);
    same.close();

    // 换成 384 口径：旧向量必须不可见，且表被清空（不占行数、不参与淘汰）
    const changed = createDenseVectorStore(file, undefined, 'fp-384')!;
    expect(changed.get('正文 X')).toBeNull();
    expect(changed.count).toBe(0);
    expect(changed.fingerprint).toBe('fp-384');
    changed.close();
  });

  it('旧格式库（纯 sha256 key、无 meta）在新指纹下被整体作废', () => {
    const file = tmpFile();
    // 手工造旧库：key 只有 sha256，没有 dense_meta 表
    const legacy = new DatabaseSync(file);
    legacy.exec(`CREATE TABLE dense_vectors (
      hash TEXT PRIMARY KEY, dim INTEGER NOT NULL, vec BLOB NOT NULL, created_at INTEGER NOT NULL)`);
    legacy.prepare('INSERT INTO dense_vectors (hash, dim, vec, created_at) VALUES (?, ?, ?, ?)')
      .run('a'.repeat(64), 3, Buffer.alloc(12), Date.now());
    legacy.close();

    const s = createDenseVectorStore(file, undefined, 'fp-new')!;
    expect(s.count).toBe(0);
    expect(s.get('任意正文')).toBeNull();
    s.close();

    const raw = new DatabaseSync(file);
    const rows = raw.prepare('SELECT COUNT(*) AS c FROM dense_vectors').get() as { c: number };
    raw.close();
    expect(Number(rows.c)).toBe(0);
  });

  it('重复写同一正文不虚增计数（避免提前触发淘汰）', () => {
    const s = createDenseVectorStore(tmpFile(), 10, 'fp')!;
    for (let i = 0; i < 20; i++) s.set('同一正文', [i, 0, 0]);
    expect(s.count).toBe(1);
    s.close();
  });

  // 关键：指纹必须同时体现在「key」上，而不能只靠「打开时清表」。
  // 构造 meta 已是新指纹、表内残留旧格式行（key = 纯 sha256，模拟清表中途失败 / 跨版本残留），
  // 若 key 不带指纹，这里会静默命中旧口径向量 → 本用例专门钉死 key 这一层。
  it('meta 已更新但残留旧格式行（纯 sha256 key）时，get 必须 miss', () => {
    const file = tmpFile();
    const text = '正文 Z';
    const legacyKey = createHash('sha256').update(text, 'utf8').digest('hex');
    const raw = new DatabaseSync(file);
    raw.exec(`CREATE TABLE dense_vectors (
      hash TEXT PRIMARY KEY, dim INTEGER NOT NULL, vec BLOB NOT NULL, created_at INTEGER NOT NULL)`);
    raw.exec('CREATE TABLE dense_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    raw.prepare('INSERT INTO dense_meta (k, v) VALUES (?, ?)').run('fingerprint', 'fp-new');
    const buf = Buffer.alloc(12);
    buf.writeFloatLE(1, 0);
    raw.prepare('INSERT INTO dense_vectors (hash, dim, vec, created_at) VALUES (?, ?, ?, ?)')
      .run(legacyKey, 3, buf, Date.now());
    raw.close();

    const s = createDenseVectorStore(file, undefined, 'fp-new')!;
    expect(s.get(text)).toBeNull();
    s.close();
  });
});
