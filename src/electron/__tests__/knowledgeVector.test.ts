// @vitest-environment node
// 批次124 B 回归锁：宿主是否真的把「分块 → 向量库」这一段跑起来。
// 三条硬约束：① 没有 dense 后端就不许写向量（块留 pending）；② 有后端就必须写出 1024 维、可被 listReady 读到；
// ③ 同一批重复同步必须幂等（同文块不重嵌、ready 不掉回 pending）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { syncKbVectors, type KbDenseProvider } from '../knowledgeVector.ts';
import { createObsidianSource } from '../../core/memagent/knowledge/sourceConfig.ts';
import { scanSource } from '../../core/memagent/knowledge/scanner.ts';
import { chunkDbPath } from '../../core/memagent/knowledge/pipeline.ts';
import { openChunkStoreFor } from '../../core/memagent/knowledge/pipeline.ts';
import { KB_VECTOR_DIM } from '../../core/memagent/knowledge/chunkStore.ts';

const NOTE = [
  '---',
  'type: decision',
  'project: P1',
  '---',
  '# 索引方案',
  '## 结论',
  '因此我们应当采用本地只读扫描，绝不写入 vault 内任何文件。',
  '## 原因',
  '因为旁表可重建，主表才是唯一账本。',
].join('\n');

let dataRoot = '';
let vault = '';

/** 固定 1024 维假后端：只验「宿主有没有把数据写进向量表」，不验模型质量 */
function fakeProvider(overrides: Partial<KbDenseProvider> = {}): KbDenseProvider {
  return {
    id: 'bge-m3-int8',
    dim: KB_VECTOR_DIM,
    denseEnabled: true,
    embed: vi.fn(async (texts: string[]) => texts.map(() => Array.from({ length: KB_VECTOR_DIM }, () => 0.05))),
    ...overrides,
  };
}

beforeEach(async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'kbvec-data-'));
  vault = mkdtempSync(join(tmpdir(), 'kbvec-vault-'));
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(vault, '方案.md'), NOTE, 'utf8');
  const created = await createObsidianSource({ dataRoot, root: vault });
  if (!created.ok) throw new Error(`建档失败：${created.reason}`);
  const source = created.source;
  await scanSource({ dataRoot, source });
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
  rmSync(vault, { recursive: true, force: true });
});

describe('syncKbVectors（宿主向量接线）', () => {
  it('没有 dense 后端：只桥接不写向量，块全部留在待向量化', async () => {
    const r = await syncKbVectors({ dataRoot, embedder: null });
    expect(r.reason).toBe('no_embedder');
    expect(r.embedder).toBeNull();
    expect(r.embed).toBeNull();
    expect(r.bridged.skipped).toBe(0);
    expect(r.stats.chunks).toBeGreaterThan(0);
    expect(r.stats.vectors).toBe(0);
    expect(r.stats.by_status.pending).toBeGreaterThan(0);
  });

  it('有 dense 后端：写出 1024 维向量，listReady 能读到且能按块取回', async () => {
    const provider = fakeProvider();
    const r = await syncKbVectors({ dataRoot, embedder: provider });
    expect(r.reason).toBe('ok');
    expect(r.embedder).toEqual({ id: 'bge-m3-int8', dim: KB_VECTOR_DIM });
    expect(r.stats.by_status.pending).toBe(0);
    expect(r.stats.vectors).toBeGreaterThan(0);
    expect(r.embed?.embedded).toBe(r.stats.vectors);

    const store = openChunkStoreFor(dataRoot);
    try {
      const ready = store.listReady();
      expect(ready.length).toBe(r.stats.vectors);
      expect(ready[0]!.vec.length).toBe(KB_VECTOR_DIM);
    } finally {
      store.close();
    }
    expect(chunkDbPath(dataRoot).endsWith('chunks.sqlite.db')).toBe(true);
  });

  it('幂等：同一批再同步一次不重嵌、ready 不掉回 pending', async () => {
    const provider = fakeProvider();
    const first = await syncKbVectors({ dataRoot, embedder: provider });
    const calls = (provider.embed as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    const second = await syncKbVectors({ dataRoot, embedder: provider });
    expect((provider.embed as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(calls);
    expect(second.stats.vectors).toBe(first.stats.vectors);
    expect(second.stats.by_status.pending).toBe(0);
    expect(second.embed?.embedded).toBe(0);
  });

  it('后端中途降级成 hash：拒绝写入并记 failed，不把假向量当 bge-m3', async () => {
    // 同一个对象上翻转 denseEnabled（真实 provider 就是这样静默降级的）
    // denseEnabled 在类型上是 readonly：测试用可变视图改它，避免为了测试把生产类型放宽成可写
    const mutable: { denseEnabled: boolean } = { denseEnabled: true };
    const provider: KbDenseProvider = {
      id: 'bge-m3-int8',
      dim: KB_VECTOR_DIM,
      get denseEnabled() { return mutable.denseEnabled; },
      embed: async (texts: string[]) => {
        mutable.denseEnabled = false; // 模拟内核 provider 静默降级：返回向量的同时也翻掉存活标记
        return texts.map(() => Array.from({ length: KB_VECTOR_DIM }, () => 0.05));
      },
    };
    const r = await syncKbVectors({ dataRoot, embedder: provider });
    expect(r.reason).toBe('ok');
    expect(r.embed?.embedded).toBe(0);
    expect(r.embed?.failed).toBeGreaterThan(0);
    expect(r.stats.vectors).toBe(0);
  });

  it('维度不符时记 failed（禁止混维写入）', async () => {
    const provider = fakeProvider({ embed: async (texts: string[]) => texts.map(() => Array.from({ length: 8 }, () => 0.05)) });
    const r = await syncKbVectors({ dataRoot, embedder: provider });
    expect(r.embed?.embedded).toBe(0);
    expect(r.embed?.failed).toBeGreaterThan(0);
    expect(r.stats.vectors).toBe(0);
  });
});
