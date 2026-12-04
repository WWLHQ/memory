// 阶段E（2026-12-04）：fieldBackfill 旁字段回填验收。
// 规格真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §五·第二步 / §八·E。
// 红线：opt-in，默认 fields 不含 hybrid；绝不写回主向量 embedding；
//       三系统（净化生长/召回反馈/生命周期）口径零变化；provider 缺失如实跳过不猜。
import { describe, expect, it } from 'vitest';
import {
  backfillMissingFields, parseBackfillFields, scanRowsForBackfill,
} from '../fieldBackfill.ts';
import { InMemoryStorage } from '../storage.ts';
import { embedSync, DEFAULT_VECTOR_DIM } from '../vector.ts';
import type { EmbeddingProvider, HybridEmbedding, Memory } from '../types.ts';

const NOW = 1_800_000_000_000;
const TEXT = '需求：做一个 SolidWorks 批量导出 STEP 的插件。';
const HYBRID_FIELDS = ['hybrid'] as const;

function mem(over: Partial<Memory> = {}): Memory {
  return {
    mem_id: 'mem_hb_1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L1', content: TEXT, content_l1: TEXT,
    layer_specs: { L1: 'v1:清洗脱敏' }, decay_class: 'hot',
    pinned: false, locked: false, version: 1, created_at: NOW, created_by_agent: 'claude-code',
    ...over,
  };
}

async function seeded(mems: Memory[]) {
  const storage = new InMemoryStorage();
  for (const m of mems) await storage.putMemory(m);
  return storage;
}

const ok = { admin_user_id: 'admin', request_id: 'req_hb_1', now: NOW, backup_confirmed: true } as const;

function fakeProvider(calls: string[]): EmbeddingProvider {
  const vec = (t: string): HybridEmbedding => ({
    dense: [t.length, 0.5, 0.25],
    sparse: { indices: [1, 7], values: [2, 1] },
  });
  return {
    id: 'fake-hybrid', dim: 3, local: true,
    async embed(texts) { return texts.map((t) => vec(t).dense); },
    async embedHybrid(texts) { calls.push(...texts); return texts.map((t) => vec(t)); },
  };
}

describe('阶段E · 旁字段回填', () => {
  it('守恒：默认 fields 不补旁字段，parseBackfillFields 缺省仍是历史两字段', async () => {
    expect(parseBackfillFields(undefined)).toEqual(['sha256', 'embedding']);
    const storage = await seeded([mem()]);
    const p = await scanRowsForBackfill(storage);
    expect(p.missing_hybrid).toBe(0);
    const report = await backfillMissingFields({ storage, ...ok });
    expect(report.hybrid_filled).toBe(0);
    const m = await storage.getMemory('mem_hb_1');
    expect(m?.embedding_dense).toBeUndefined();
    expect(m?.embedding_sparse).toBeUndefined();
  });

  it('显式 hybrid + provider：dense/sparse 写旁字段，主向量一字不动', async () => {
    const calls: string[] = [];
    const storage = await seeded([mem({ embedding: embedSync(TEXT, DEFAULT_VECTOR_DIM) })]);
    const before = await storage.getMemory('mem_hb_1');
    const report = await backfillMissingFields({ storage, ...ok, fields: HYBRID_FIELDS, hybridProvider: fakeProvider(calls) });
    expect(report).toMatchObject({ missing_hybrid: 1, hybrid_filled: 1, failed: 0 });
    expect(calls).toEqual([TEXT]); // 一次批量，不逐行重复编码
    const m = await storage.getMemory('mem_hb_1');
    expect(m?.embedding_dense).toEqual([TEXT.length, 0.5, 0.25]);
    expect(m?.embedding_sparse).toEqual({ indices: [1, 7], values: [2, 1] });
    expect(m?.embedding).toEqual(before?.embedding); // 主向量原样
    expect(m?.content).toBe(TEXT);
    expect(m?.version).toBe(1);
  });

  it('provider 缺失：如实记 no_hybrid_provider / unfillable_hybrid，不猜向量', async () => {
    const storage = await seeded([mem()]);
    const p = await scanRowsForBackfill(storage, {}, HYBRID_FIELDS);
    expect(p).toMatchObject({ missing_hybrid: 1, unfillable_hybrid: 1, fillable_rows: 0 });
    expect(p.sample).toHaveLength(0);
    const report = await backfillMissingFields({ storage, ...ok, fields: HYBRID_FIELDS });
    expect(report).toMatchObject({ unfillable_hybrid: 1, hybrid_filled: 0 });
    const m = await storage.getMemory('mem_hb_1');
    expect(m?.embedding_dense).toBeUndefined();
    expect(m?.embedding_sparse).toBeUndefined();
  });

  it('无 L1：记 no_l1，不拿 content 或别的层凑向量', async () => {
    const storage = await seeded([mem({ content_l1: undefined })]);
    const p = await scanRowsForBackfill(storage, {}, HYBRID_FIELDS, fakeProvider([]));
    const report = await backfillMissingFields({
      storage, ...ok, fields: HYBRID_FIELDS, hybridProvider: fakeProvider([]),
    });
    expect(p.unfillable_hybrid).toBe(1);
    expect(report.hybrid_filled).toBe(0);
    expect((await storage.getMemory('mem_hb_1'))?.embedding_dense).toBeUndefined();
  });

  it('墓碑不补；二次运行幂等，hybrid_filled=0', async () => {
    const storage = await seeded([mem(), mem({ mem_id: 'mem_hb_dead', deleted: true })]);
    const first = await backfillMissingFields({
      storage, ...ok, fields: HYBRID_FIELDS, hybridProvider: fakeProvider([]),
    });
    expect(first).toMatchObject({ tombstones: 1, hybrid_filled: 1 });
    const second = await backfillMissingFields({
      storage, admin_user_id: 'admin', request_id: 'req_hb_2', now: NOW + 1,
      backup_confirmed: true, fields: HYBRID_FIELDS, hybridProvider: fakeProvider([]),
    });
    expect(second).toMatchObject({ fillable_rows: 0, hybrid_filled: 0, failed: 0 });
  });

  it('审计只记字段名与 provider 注入态，向量值/正文一字不进账本', async () => {
    const storage = await seeded([mem()]);
    await backfillMissingFields({ storage, ...ok, fields: HYBRID_FIELDS, hybridProvider: fakeProvider([]) });
    const json = JSON.stringify(await storage.queryAudit({}));
    expect(json).toContain('hybrid_dense');
    expect(json).toContain('"fields":["hybrid"]');
    expect(json).toContain('"hybrid_provider_injected":true');
    expect(json).not.toContain(TEXT);
    expect(json).not.toContain('"dense":[8');
  });

  it('parseBackfillFields 接受 hybrid，非法值仍整单拒绝', () => {
    expect(parseBackfillFields(['hybrid'])).toEqual(['hybrid']);
    expect(parseBackfillFields(['sha256', 'hybrid'])).toEqual(['sha256', 'hybrid']);
    expect(parseBackfillFields(['bogus'])).toBeNull();
  });
});
