// S1-B：派生知识读路径校验（规格 G06 权威判据）。
// 只验「凭什么判定过期、判定后动了什么、没动什么」，不验注入 prompt（属 S1-B2）。
import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import {
  derivedItemCap, loadDerivedEvidence, MISSING_SOURCE_HASH, queryTerms, relevanceOf,
  sweepStaleReflections, verifyReflectionEvidence,
} from '../reflectionRetrieval.ts';
import type { ReflectionEvidenceRecord, ReflectionRecord } from '../reflectionStore.ts';
import { sha256hex } from '../sync.ts';
import type { StorageBackend } from '../types.ts';
import { reflectMemoryRow, reflectionBundle } from './reflectionFixtures.ts';

const SOURCE_CONTENT = '项目使用本地优先存储，密钥不离开本机。';

function evidence(over: Partial<ReflectionEvidenceRecord> = {}): ReflectionEvidenceRecord {
  return {
    reflection_id: 'rfl-1', version: 1, ref: 'E1', mem_id: 'm1', layer: 'L2', mem_version: 1,
    content_hash: sha256hex(SOURCE_CONTENT), excerpt_hash: sha256hex('项目使用本地优先存储'),
    score: 0.9, recall_request_id: 'recall-1', ...over,
  };
}

async function seed(over: { reflection?: Partial<ReflectionRecord>; evidence?: ReflectionEvidenceRecord[] } = {}) {
  const storage = new InMemoryStorage();
  await storage.putMemory(reflectMemoryRow({ content: SOURCE_CONTENT }));
  await storage.reflections.saveReflection(reflectionBundle({
    ...(over.reflection ? { reflection: over.reflection } : {}),
    ...(over.evidence ? { evidence: over.evidence } : {}),
  }));
  return storage;
}

describe('S1-B 证据复核：只有哈希一致才算有效', () => {
  it('一致 → valid；内容变了 → changed；源不存在 → missing（三者互斥归因，不合并成一句「过期」）', () => {
    const rows = [evidence()];
    expect(verifyReflectionEvidence(rows, () => sha256hex(SOURCE_CONTENT)))
      .toEqual({ valid: true, changed: [], missing: [] });
    expect(verifyReflectionEvidence(rows, () => sha256hex('改过的正文')))
      .toEqual({ valid: false, changed: ['m1'], missing: [] });
    expect(verifyReflectionEvidence(rows, () => null))
      .toEqual({ valid: false, changed: [], missing: ['m1'] });
  });

  it('空证据集不算「不可用」：没有证据就没有可失效的东西（由写入侧门槛拦，不在这里误判）', () => {
    expect(verifyReflectionEvidence([], () => null)).toEqual({ valid: true, changed: [], missing: [] });
  });
});

describe('S1-B 读路径 stale 校验：源变则标 stale_pending，且不级联删任何东西', () => {
  it('源记忆没变 → 一条都不标，状态保持 active', async () => {
    const storage = await seed();
    const result = await sweepStaleReflections(storage, { project_id: 'P1', now: 2_000 });
    expect(result).toEqual({ checked: 1, stale_marked: [], revived: [] });
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('active');
  });

  it('源记忆内容被改 → 标 stale_pending；记录、版本、证据、审计全都还在（可追、不级联删）', async () => {
    const storage = await seed();
    await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));

    const result = await sweepStaleReflections(storage, { project_id: 'P1', now: 2_000 });
    expect(result).toEqual({ checked: 1, stale_marked: ['rfl-1'], revived: [] });

    const row = await storage.reflections.getReflection('rfl-1');
    expect(row).toMatchObject({ status: 'stale_pending', updated_at: 2_000, version: 1 });
    // 引用可追：源记忆换了内容，仍能按 mem_id 找到「哪些派生记录引用了它」
    expect(await storage.reflections.findReflectionsByEvidence('m1')).toEqual([
      { reflection_id: 'rfl-1', version: 1, mem_id: 'm1', content_hash: sha256hex(SOURCE_CONTENT) },
    ]);
    expect(await storage.reflections.listReflectionVersions('rfl-1')).toHaveLength(1);
    expect(await storage.reflections.listReflectionEvidence('rfl-1', 1)).toHaveLength(1);
    // 审计是独立账本，stale 只改派生记录，不补写、不删除审计
    expect(await storage.queryAudit({})).toHaveLength(0);
  });

  it('源记忆被删除 → 同样标 stale（用哨兵哈希走同一条判定，不另写一套规则）', async () => {
    const storage = await seed();
    await storage.deleteMemory('m1');
    expect(MISSING_SOURCE_HASH).not.toBe(sha256hex(SOURCE_CONTENT)); // 哨兵不可能与真实哈希撞上

    const result = await sweepStaleReflections(storage, { project_id: 'P1', now: 2_000 });
    expect(result.stale_marked).toEqual(['rfl-1']);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('stale_pending');
  });

  it('同一条源记忆被两条记录引用 → 两条一起标；另一条无关的保持 active', async () => {
    const storage = await seed();
    await storage.reflections.saveReflection(reflectionBundle({
      reflection: { reflection_id: 'rfl-2', topic_key: 'storage-2', updated_at: 1_100 },
      evidence: [evidence({ reflection_id: 'rfl-2' })],
    }));
    await storage.putMemory(reflectMemoryRow({ mem_id: 'm2', content: '另一条无关记忆' }));
    await storage.reflections.saveReflection(reflectionBundle({
      reflection: { reflection_id: 'rfl-3', topic_key: 'other', updated_at: 1_200 },
      evidence: [evidence({ reflection_id: 'rfl-3', ref: 'E2', mem_id: 'm2', content_hash: sha256hex('另一条无关记忆') })],
    }));

    await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));
    const result = await sweepStaleReflections(storage, { project_id: 'P1', now: 2_000 });
    expect(result.checked).toBe(3);
    expect(result.stale_marked.sort()).toEqual(['rfl-1', 'rfl-2']);
    expect((await storage.reflections.getReflection('rfl-3'))?.status).toBe('active');
  });

  it('只校验本项目 active 记录（别的项目、已 stale 的都不碰）', async () => {
    const storage = await seed();
    await storage.reflections.saveReflection(reflectionBundle({
      reflection: { reflection_id: 'rfl-p2', project_id: 'P2', updated_at: 1_100 },
      evidence: [evidence({ reflection_id: 'rfl-p2' })],
    }));
    await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));

    const result = await sweepStaleReflections(storage, { project_id: 'P1', now: 2_000 });
    expect(result).toEqual({ checked: 1, stale_marked: ['rfl-1'], revived: [] });
    expect((await storage.reflections.getReflection('rfl-p2'))?.status).toBe('active');
    // 已 stale_pending 的不会重复「标」(from 守卫在存储层)
    const again = await sweepStaleReflections(storage, { project_id: 'P1', now: 3_000 });
    expect(again).toEqual({ checked: 1, stale_marked: [], revived: [] });
  });
});

describe('S1-B3 自动复活：源恢复才拉回，且只拉回 stale_pending', () => {
  const markStale = async (storage: Awaited<ReturnType<typeof seed>>) => {
    await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));
    const first = await sweepStaleReflections(storage, { project_id: 'P1', now: 2_000 });
    expect(first.stale_marked).toEqual(['rfl-1']);
  };

  it('源被改回原内容（回滚）→ 下一次校验自动回 active，并记本次复核时间', async () => {
    const storage = await seed();
    await markStale(storage);
    await storage.putMemory(reflectMemoryRow({ content: SOURCE_CONTENT, version: 3 }));

    const result = await sweepStaleReflections(storage, { project_id: 'P1', now: 3_000 });
    expect(result).toEqual({ checked: 1, stale_marked: [], revived: ['rfl-1'] });
    const row = await storage.reflections.getReflection('rfl-1');
    expect(row).toMatchObject({ status: 'active', updated_at: 3_000, last_verified_at: 3_000, version: 1 });
    // 版本、证据都不动：复活只是状态回退，不改派生内容
    expect(await storage.reflections.listReflectionVersions('rfl-1')).toHaveLength(1);
  });

  it('源仍不一致 / 源已删 → 不复活（不能靠「扫一遍」把失效记录洗白）', async () => {
    const storage = await seed();
    await markStale(storage);
    expect((await sweepStaleReflections(storage, { project_id: 'P1', now: 3_000 })).revived).toEqual([]);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('stale_pending');

    await storage.deleteMemory('m1');
    expect((await sweepStaleReflections(storage, { project_id: 'P1', now: 4_000 })).revived).toEqual([]);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('stale_pending');
  });

  it('没有证据可复核的 stale_pending 不复活（没有反例 ≠ 已验证）', async () => {
    const storage = new InMemoryStorage();
    await storage.reflections.saveReflection(reflectionBundle({ evidence: [] }));
    await storage.reflections.setReflectionStatus('rfl-1', 'stale_pending', { now: 1_500, from: 'active' });

    const result = await sweepStaleReflections(storage, { project_id: 'P1', now: 2_000 });
    expect(result.revived).toEqual([]);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('stale_pending');
  });

  it('已撤销（revoked）永不被复活路径拉起：from 守卫只认 stale_pending', async () => {
    const storage = await seed();
    await storage.reflections.setReflectionStatus('rfl-1', 'revoked', { now: 1_500, from: 'active' });

    const result = await sweepStaleReflections(storage, { project_id: 'P1', now: 2_000 });
    expect(result.revived).toEqual([]);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('revoked');
  });

  it('已过期的 stale_pending 不复活（过期记录不该被重新当作有效知识）', async () => {
    const storage = await seed();
    await storage.reflections.saveReflection(reflectionBundle({ reflection: { expires_at: 2_500 } }));
    await storage.reflections.setReflectionStatus('rfl-1', 'stale_pending', { now: 2_000, from: 'active' });

    expect((await sweepStaleReflections(storage, { project_id: 'P1', now: 3_000 })).revived).toEqual([]);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('stale_pending');
  });
});

describe('S1-B 降级：校验不得拖挂 Reflect', () => {
  it('后端没有派生知识端口 → storage_unsupported，零改库、不抛错', async () => {
    const bare = { getMemory: async () => null } as unknown as StorageBackend;
    expect(await sweepStaleReflections(bare, { project_id: 'P1', now: 2_000 }))
      .toEqual({ checked: 0, stale_marked: [], revived: [], skipped_reason: 'storage_unsupported' });
  });

  it('存库读失败 → store_failed，如实上报，不假装检查过', async () => {
    const broken = {
      getMemory: async () => null,
      reflections: {
        listReflections: async () => { throw new Error('db is locked'); },
      },
    } as unknown as StorageBackend;
    expect(await sweepStaleReflections(broken, { project_id: 'P1', now: 2_000 }))
      .toEqual({ checked: 0, stale_marked: [], revived: [], skipped_reason: 'store_failed' });
  });
});

describe('S1-B 状态迁移守卫：不覆盖别处写入', () => {
  it('from 不匹配时不动（已 stale_pending 的记录不会被第二次「标」改 updated_at）', async () => {
    const storage = await seed();
    const store = storage.reflections;
    expect(await store.setReflectionStatus('rfl-1', 'stale_pending', { now: 2_000, from: 'active' })).toBe(true);
    expect(await store.setReflectionStatus('rfl-1', 'stale_pending', { now: 9_000, from: 'active' })).toBe(false);
    expect((await store.getReflection('rfl-1'))?.updated_at).toBe(2_000);
    // 不存在的记录不会凭空造一行
    expect(await store.setReflectionStatus('rfl-missing', 'stale', { now: 2_000 })).toBe(false);
    expect(await store.getReflection('rfl-missing')).toBeNull();
  });
});

describe('S1-B2 派生证据选择：相关 → 复核 → 上限，缺一不注入', () => {
  async function extra(
    storage: InMemoryStorage,
    id: string,
    over: { kind?: 'observation' | 'mental_model'; content?: string; expires_at?: number; updated_at?: number } = {},
  ) {
    await storage.reflections.saveReflection(reflectionBundle({
      reflection: {
        reflection_id: id,
        topic_key: `${id}-topic`,
        kind: over.kind ?? 'observation',
        ...(over.content === undefined ? {} : { content: over.content }),
        ...(over.expires_at === undefined ? {} : { expires_at: over.expires_at }),
        ...(over.updated_at === undefined ? {} : { updated_at: over.updated_at }),
      },
      evidence: [evidence({ reflection_id: id })],
    }));
  }

  it('查询词切分与相关度只服务「选不选」，不进 prompt、不参与打分', () => {
    expect(queryTerms('本地优先 local_store')).toEqual(['local_store', '本地', '地优', '优先']);
    expect(relevanceOf(queryTerms('本地优先'), '本项目本地优先')).toBe(3);
    expect(relevanceOf(queryTerms('部署拓扑'), '本项目本地优先')).toBe(0);
  });

  it('上限 = min(3, floor(证据预算/3))：low=1 / medium=2 / high=3', () => {
    expect(derivedItemCap(3)).toBe(1);
    expect(derivedItemCap(6)).toBe(2);
    expect(derivedItemCap(10)).toBe(3);
    expect(derivedItemCap(30)).toBe(3);
    expect(derivedItemCap(0)).toBe(0);
  });

  it('相关且证据复核通过 → 注入 M1；字段带 reflection_id/version/kind/valid_from/verified_at', async () => {
    const storage = await seed();
    const result = await loadDerivedEvidence(storage, {
      project_id: 'P1', query: '本地优先', max_evidence: 6, now: 2_000,
    });
    expect(result.skipped).toEqual([]);
    expect(result.items).toEqual([{
      ref: 'M1', reflection_id: 'rfl-1', version: 1, kind: 'observation',
      valid_from: 1_000, verified_at: 2_000, excerpt: '本项目本地优先，密钥不离开本机。',
    }]);
  });

  it('无关 → 一条都不注入，如实记 no_relevant（不拿「沾边」的观点凑数）', async () => {
    const storage = await seed();
    const result = await loadDerivedEvidence(storage, {
      project_id: 'P1', query: '部署拓扑', max_evidence: 6, now: 2_000,
    });
    expect(result.items).toEqual([]);
    expect(result.skipped).toEqual([{ reason: 'no_relevant', count: 1 }]);
  });

  it('同相关度时心理模型优先于观察；超出上限的按相关度/复核时间淘汰', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow({ content: SOURCE_CONTENT }));
    await extra(storage, 'rfl-obs', { kind: 'observation', updated_at: 1_400 });
    await extra(storage, 'rfl-model', { kind: 'mental_model', updated_at: 1_300 });
    const result = await loadDerivedEvidence(storage, {
      project_id: 'P1', query: '本地优先', max_evidence: 3, now: 2_000,
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ ref: 'M1', reflection_id: 'rfl-model', kind: 'mental_model' });
  });

  it('源记忆变了 → 该条不注入并记 stale；只读，不改它的状态（stale 由 sweep 负责）', async () => {
    const storage = await seed();
    await storage.putMemory(reflectMemoryRow({ content: '改成云端优先', version: 2 }));
    const result = await loadDerivedEvidence(storage, {
      project_id: 'P1', query: '本地优先', max_evidence: 6, now: 2_000,
    });
    expect(result.items).toEqual([]);
    expect(result.skipped).toEqual([{ reason: 'stale', count: 1 }]);
    expect((await storage.reflections.getReflection('rfl-1'))?.status).toBe('active');
  });

  it('已过期的派生记录不注入（清理任务未接，读路径自己守住）', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow({ content: SOURCE_CONTENT }));
    await extra(storage, 'rfl-old', { expires_at: 1_500 });
    const result = await loadDerivedEvidence(storage, {
      project_id: 'P1', query: '本地优先', max_evidence: 6, now: 2_000,
    });
    expect(result.items).toEqual([]);
    expect(result.skipped).toEqual([{ reason: 'expired', count: 1 }]);
  });

  it('后端没有派生端口 → storage_unsupported；读库失败 → store_failed，都不抛错', async () => {
    const bare = { getMemory: async () => null } as unknown as StorageBackend;
    expect(await loadDerivedEvidence(bare, { project_id: 'P1', query: 'q', max_evidence: 6, now: 2_000 }))
      .toEqual({ items: [], skipped: [{ reason: 'storage_unsupported', count: 1 }] });
    const broken = {
      getMemory: async () => null,
      reflections: { listReflections: async () => { throw new Error('db is locked'); } },
    } as unknown as StorageBackend;
    expect(await loadDerivedEvidence(broken, { project_id: 'P1', query: 'q', max_evidence: 6, now: 2_000 }))
      .toEqual({ items: [], skipped: [{ reason: 'store_failed', count: 1 }] });
  });
});
