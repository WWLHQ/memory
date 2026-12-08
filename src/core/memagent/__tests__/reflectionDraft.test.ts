// OPT-4 反思草稿：证据门槛 + 落库 + 本地词法检索（AC-OPT4-2..9）。
// 用 InMemoryStorage（语义与 SQLite 对齐）与合成 fixture，不读真账本。
import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { sha256hex } from '../sync.ts';
import type { Memory, StorageBackend } from '../types.ts';
import type { ReflectEvidence } from '../reflectTypes.ts';
import type { ReflectRunRecord } from '../reflectionStore.ts';
import {
  EVIDENCE_MIN_FOR_DRAFT, SEARCH_SCAN_LIMIT,
  draftGate, matchTerms, parsePersistDraftInput, parseSearchReflectionsInput,
  persistReflectionDraft, searchReflections, verifyDraftEvidence,
} from '../reflectionService.ts';
import { DEFAULT_REFLECT_FLAGS } from '../reflectionFlags.ts';
import { loadDerivedEvidence } from '../reflectionRetrieval.ts';

const NOW = 1_800_000_000_000;
const C1 = '连接池上限 pool_size=5 过小，压测没覆盖真实并发，调大到 50 后恢复。';
const C2 = '告警里缺少连接池饱和度指标，故障只能靠人肉看曲线定位。';

function mem(over: Partial<Memory> = {}): Memory {
  return {
    mem_id: 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L2', content: C1, content_l1: C1,
    layer_specs: { L1: 'v1:清洗脱敏' }, refined_by: 'stub',
    decay_class: 'hot', pinned: false, locked: false, version: 1, created_at: NOW,
    ...over,
  };
}

function evidence(ref: string, memId: string, hash: string, over: Partial<ReflectEvidence> = {}): ReflectEvidence {
  return {
    ref, mem_id: memId, layer: 'L2', version: 1, content_hash: hash,
    excerpt: 'excerpt', recall_request_id: 'req_recall_1', score: 0.9, matched_terms: [],
    ...over,
  };
}

function makeRun(basedOn: ReflectEvidence[], over: Partial<ReflectRunRecord> = {}): ReflectRunRecord {
  return {
    request_id: 'req_r1',
    audit_id: 'req_r1',
    project_id: 'P1',
    query: '为什么连接池老是超时',
    answer: '根因是连接池上限过小；同时缺少饱和度告警，导致只能人工排查。',
    conclusions: [],
    uncertainties: [],
    conflicts: [],
    based_on: basedOn,
    usage: { llm_calls: 1 } as unknown as ReflectRunRecord['usage'],
    budget_level: 'medium',
    prompt_version: 'reflect.prompt.v1',
    policy_version: 'reflect.policy.v1',
    model: { model: 'fake-model', tier: 'cheap' },
    status: 'ok',
    error_code: null,
    echo_pre_hash: null,
    echo_final_hash: null,
    created_at: NOW,
    expires_at: NOW + 30 * 86_400_000,
    user_id: 'u1', team_id: 't1', enterprise_id: 'e1',
    ...over,
  };
}

async function seed(opts: { run?: ReflectRunRecord; mems?: Memory[] } = {}) {
  const storage = new InMemoryStorage();
  for (const m of opts.mems ?? [mem({ mem_id: 'm1' }), mem({ mem_id: 'm2', content: C2, content_l1: C2 })]) {
    await storage.putMemory(m);
  }
  const run = opts.run ?? makeRun([
    evidence('E1', 'm1', sha256hex(C1)),
    evidence('E2', 'm2', sha256hex(C2)),
  ]);
  await storage.saveReflectRun(run);
  return { storage, run };
}

const opts = (writeback: 'off' | 'suggest' | 'persist' = 'suggest') => ({
  now: NOW, flags: { ...DEFAULT_REFLECT_FLAGS, writeback }, actor: 'admin',
});

describe('OPT-4 门槛：纯函数 draftGate', () => {
  it('≥2 条证据允许 insight/decision/pitfall，strength=multi', () => {
    for (const kind of ['insight', 'decision', 'pitfall'] as const) {
      expect(draftGate(kind, EVIDENCE_MIN_FOR_DRAFT)).toEqual({ allow: true, strength: 'multi' });
    }
    expect(draftGate('note', 3)).toEqual({ allow: true, strength: 'multi' });
  });

  it('1 条证据只允许 note，其它 kind 拒绝', () => {
    expect(draftGate('note', 1)).toEqual({ allow: true, strength: 'single' });
    for (const kind of ['insight', 'decision', 'pitfall'] as const) {
      expect(draftGate(kind, 1)).toMatchObject({ allow: false, code: 'E_EVIDENCE_INSUFFICIENT' });
    }
  });

  it('0 条证据拒绝；任一 hash 失效也拒绝（不做「剔除后照写」）', () => {
    expect(draftGate('note', 0)).toMatchObject({ allow: false, code: 'E_EVIDENCE_INSUFFICIENT' });
    expect(draftGate('insight', 0)).toMatchObject({ allow: false });
    expect(draftGate('insight', 2, 1)).toMatchObject({ allow: false, code: 'E_EVIDENCE_INSUFFICIENT' });
    expect(draftGate('note', 1, 1)).toMatchObject({ allow: false });
  });
});

describe('OPT-4 校验：verifyDraftEvidence 逐条重算 sha256', () => {
  it('证据与当前记忆一致 → current=true；记忆被改 → 该条失效并报 ref', async () => {
    const { storage, run } = await seed();
    const ok = await verifyDraftEvidence(storage, run);
    expect(ok).toMatchObject({ valid: 2, invalid: 0, invalid_refs: [] });

    await storage.putMemory(mem({ mem_id: 'm2', content: '已经改成别的内容', version: 2 }));
    const stale = await verifyDraftEvidence(storage, run);
    expect(stale).toMatchObject({ valid: 1, invalid: 1, invalid_refs: ['E2'] });
  });

  it('记忆被删 → 失效（不按「找不到就跳过」放行）', async () => {
    const { storage, run } = await seed();
    const row = (await storage.getMemory('m1'))!;
    await storage.putMemory({ ...row, deleted: true });
    expect((await verifyDraftEvidence(storage, run)).valid).toBe(1);
  });
});

describe('OPT-4 落库：persistReflectionDraft', () => {
  it('AC-OPT4-2：2 条证据存 insight → 四表各新增行、status=draft、审计齐全、记忆未改', async () => {
    const { storage, run } = await seed();
    const before = (await storage.getMemory('m1'))!;
    const result = await persistReflectionDraft(storage, { run_id: run.request_id, kind: 'insight', title: '连接池根因' }, opts());

    expect(result).toMatchObject({
      kind: 'insight', status: 'draft', evidence_count: 2, evidence_strength: 'multi', version: 1, created: true,
    });
    const record = (await storage.reflections.getReflection(result.reflection_id))!;
    expect(record).toMatchObject({
      project_id: 'P1', kind: 'insight', status: 'draft', title: '连接池根因',
      content: run.answer, source_run_id: run.request_id, version: 1,
    });
    expect(record.content_hash).toBe(sha256hex(run.answer));
    expect(await storage.reflections.listReflectionVersions(result.reflection_id)).toHaveLength(1);
    expect(await storage.reflections.listReflectionEvidence(result.reflection_id)).toHaveLength(2);
    expect(await storage.reflections.listReflectionLinks(result.reflection_id)).toHaveLength(0);

    const audit = (await storage.queryAudit({ action: 'memory_op' })).filter((a) => (a.detail as { op?: string }).op === 'reflect_persist');
    expect(audit).toHaveLength(1);
    expect(audit[0].detail).toMatchObject({
      op: 'reflect_persist', gate: 'pass', kind: 'insight', evidence_count: 2,
      evidence_strength: 'multi', version: 1, source_request_id: run.request_id, writeback: 'suggest',
    });
    expect(JSON.stringify(audit[0].detail)).not.toContain(run.answer);

    // 记忆正文/版本一字不动
    expect((await storage.getMemory('m1'))!).toEqual(before);
  });

  it('AC-OPT4-3：1 条证据存 insight → 拒绝且库中零新增', async () => {
    const { storage } = await seed({
      mems: [mem({ mem_id: 'm1' }), mem({ mem_id: 'm2', content: C2, content_l1: C2 })],
      run: makeRun([evidence('E1', 'm1', sha256hex(C1))]),
    });
    await expect(persistReflectionDraft(storage, { run_id: 'req_r1', kind: 'insight' }, opts()))
      .rejects.toThrow(/E_EVIDENCE_INSUFFICIENT/);
    expect(await storage.reflections.listReflections({ project_id: 'P1' })).toHaveLength(0);
    const audit = (await storage.queryAudit({ action: 'memory_op' }))[0];
    expect(audit.detail).toMatchObject({ op: 'reflect_persist', gate: 'reject', error_code: 'E_EVIDENCE_INSUFFICIENT' });
  });

  it('AC-OPT4-4：1 条证据存 note → 允许且 strength=single；默认检索不返回、include_drafts 才返回', async () => {
    const { storage } = await seed({
      run: makeRun([evidence('E1', 'm1', sha256hex(C1))]),
    });
    const r = await persistReflectionDraft(storage, { run_id: 'req_r1', kind: 'note' }, opts());
    expect(r).toMatchObject({ kind: 'note', evidence_strength: 'single', evidence_count: 1 });

    const plain = await searchReflections(storage, { project_id: 'P1', query: '连接池' });
    expect(plain.hits).toHaveLength(0);
    const withDrafts = await searchReflections(storage, { project_id: 'P1', query: '连接池', include_drafts: true });
    expect(withDrafts.hits).toHaveLength(1);
    expect(withDrafts.hits[0]).toMatchObject({ evidence_strength: 'single', status: 'draft' });
  });

  it('AC-OPT4-5：hash 不匹配 → 拒绝、写 gate=reject、不产生半截行', async () => {
    const { storage } = await seed();
    await storage.putMemory(mem({ mem_id: 'm2', content: '被改过了', version: 2 }));
    await expect(persistReflectionDraft(storage, { run_id: 'req_r1', kind: 'insight' }, opts()))
      .rejects.toThrow(/hash/);
    expect(await storage.reflections.listReflections({ project_id: 'P1' })).toHaveLength(0);
    const audit = (await storage.queryAudit({ action: 'memory_op' }))[0];
    expect(audit.detail).toMatchObject({ gate: 'reject', error_code: 'E_EVIDENCE_INSUFFICIENT' });
    expect((audit.detail as { invalid_evidence_refs?: string[] }).invalid_evidence_refs).toEqual(['E2']);
  });

  it('AC-OPT4-8：writeback=off → 后端拒绝（即使页面绕过）', async () => {
    const { storage } = await seed();
    await expect(persistReflectionDraft(storage, { run_id: 'req_r1', kind: 'insight' }, opts('off')))
      .rejects.toThrow(/E_WRITEBACK_OFF/);
    expect(await storage.reflections.listReflections({ project_id: 'P1' })).toHaveLength(0);
  });

  it('正文只取 run.answer：页面自报 content 不被采纳', async () => {
    const { storage, run } = await seed();
    const raw = { run_id: run.request_id, kind: 'insight', content: '伪造的正文' };
    const parsed = parsePersistDraftInput(raw);
    expect(parsed).toEqual({ run_id: 'req_r1', kind: 'insight' });
    const r = await persistReflectionDraft(storage, parsed, opts());
    expect((await storage.reflections.getReflection(r.reflection_id))!.content).toBe(run.answer);
  });

  it('同 topic_key 再次落稿 → 版本递增复用同一主键，不新增第二条', async () => {
    const { storage, run } = await seed();
    const first = await persistReflectionDraft(storage, { run_id: run.request_id, kind: 'insight' }, opts());
    const second = await persistReflectionDraft(storage, { run_id: run.request_id, kind: 'insight' }, opts());
    expect(first.created).toBe(true);
    expect(second).toMatchObject({ reflection_id: first.reflection_id, version: 2, created: false });
    expect(await storage.reflections.listReflections({ project_id: 'P1' })).toHaveLength(1);
    expect(await storage.reflections.listReflectionVersions(first.reflection_id)).toHaveLength(2);
    // 证据按版本各一套（版本 2 覆盖 version=2 的行，version=1 保留）
    const evidence = await storage.reflections.listReflectionEvidence(first.reflection_id);
    expect(evidence.filter((e) => e.version === 1)).toHaveLength(2);
    expect(evidence.filter((e) => e.version === 2)).toHaveLength(2);
  });

  it('运行不存在 / 非成功 / 项目不符 / 正文超长 → 各自明确拒绝', async () => {
    const { storage } = await seed();
    await expect(persistReflectionDraft(storage, { run_id: 'req_missing', kind: 'insight' }, opts()))
      .rejects.toThrow(/E_RUN_NOT_FOUND/);

    await storage.saveReflectRun(makeRun([evidence('E1', 'm1', sha256hex(C1))], { request_id: 'req_bad', status: 'failed' }));
    await expect(persistReflectionDraft(storage, { run_id: 'req_bad', kind: 'insight' }, opts()))
      .rejects.toThrow(/E_RUN_NOT_OK/);

    await expect(persistReflectionDraft(storage, { run_id: 'req_r1', kind: 'insight' }, { ...opts(), project_id: 'P9' }))
      .rejects.toThrow(/E_PROJECT_MISMATCH/);

    await storage.saveReflectRun(makeRun([evidence('E1', 'm1', sha256hex(C1)), evidence('E2', 'm2', sha256hex(C2))], {
      request_id: 'req_long', answer: 'x'.repeat(8001),
    }));
    await expect(persistReflectionDraft(storage, { run_id: 'req_long', kind: 'insight' }, opts()))
      .rejects.toThrow(/E_CONTENT_TOO_LONG/);
  });
});

describe('OPT-4 检索：searchReflections', () => {
  async function seedActive() {
    const { storage, run } = await seed();
    // 直接落两条 active 的派生记录（模拟 S1/S2 已确认的派生知识），证据数分别为 2 / 1
    const base = (over: Partial<import('../reflectionStore.ts').ReflectionRecord>) => ({
      reflection_id: 'ref_a', project_id: 'P1', kind: 'observation' as const, status: 'active' as const,
      title: '连接池容量', content: '连接池容量类配置项必须按峰值两倍预留，并配饱和度告警。',
      scope: null, topic_key: 'topic-a', conclusions: null, uncertainties: null, conflicts: null,
      source_run_id: run.request_id, model: { model: 'fake-model', tier: 'cheap' as const },
      prompt_version: 'v1', policy_version: 'v1', version: 1, content_hash: sha256hex('x'),
      superseded_by: null, expires_at: null, last_verified_at: NOW, created_at: NOW, updated_at: NOW,
      ...over,
    });
    const ev = (id: string, ref: string) => ({
      reflection_id: id, version: 1, ref, mem_id: 'm1', layer: 'L2', mem_version: 1,
      content_hash: sha256hex(C1), excerpt_hash: sha256hex('e'), score: 0.9, recall_request_id: 'r1',
    });
    await storage.reflections.saveReflection({
      reflection: base({}),
      version: { reflection_id: 'ref_a', version: 1, content: '连接池容量类配置项必须按峰值两倍预留，并配饱和度告警。', content_hash: sha256hex('x'), status: 'active', actor: 'u1', reason: 'seed', created_at: NOW },
      evidence: [ev('ref_a', 'E1'), ev('ref_a', 'E2')],
      links: [],
    });
    await storage.reflections.saveReflection({
      reflection: base({
        reflection_id: 'ref_b', title: '连接池弱证据', content: '连接池这件事可能还有别的原因，仅一条证据。',
        topic_key: 'topic-b', updated_at: NOW + 1,
      }),
      version: { reflection_id: 'ref_b', version: 1, content: '连接池这件事可能还有别的原因，仅一条证据。', content_hash: sha256hex('y'), status: 'active', actor: 'u1', reason: 'seed', created_at: NOW },
      evidence: [ev('ref_b', 'E1')],
      links: [],
    });
    return { storage, run };
  }

  it('AC-OPT4-6：按覆盖率降序、match_terms 与命中词一致、弱证据默认排除', async () => {
    const { storage } = await seedActive();
    const r = await searchReflections(storage, { project_id: 'P1', query: '连接池 容量' });
    expect(r.method).toBe('local_lexical_v1');
    expect(r.hits.map((h) => h.reflection_id)).toEqual(['ref_a']); // ref_b 单证据 → 默认不可见
    expect(r.hits[0].match_terms.length).toBeGreaterThan(0);
    // 中文按 2-gram 分词：'连接池' → '连接' + '接池'，不会出现整词
    expect(r.hits[0].match_terms).toEqual(expect.arrayContaining(['连接', '接池']));
    expect(r.hits[0].evidence_refs).toEqual(['E1', 'E2']);
    expect(r.hits[0].evidence_strength).toBe('multi');
    expect(r.hits[0].excerpt.length).toBeLessThanOrEqual(200);
  });

  it('空查询 / 非法 limit → 参数错误；include_drafts 才带弱证据', async () => {
    const { storage } = await seedActive();
    await expect(searchReflections(storage, { project_id: 'P1', query: '   ' })).rejects.toThrow(/query/);
    expect(() => parseSearchReflectionsInput({ project_id: 'P1', query: 'x', limit: 0 })).toThrow(/limit/);
    const both = await searchReflections(storage, { project_id: 'P1', query: '连接池', include_drafts: true });
    expect(both.hits.map((h) => h.reflection_id).sort()).toEqual(['ref_a', 'ref_b']);
  });

  it('0 命中返回空数组 + scanned，不造结果', async () => {
    const { storage } = await seedActive();
    const r = await searchReflections(storage, { project_id: 'P1', query: '完全无关的词XYZ' });
    expect(r.hits).toEqual([]);
    expect(r.scanned).toBe(2);
  });

  it('AC-OPT4-9：500 条上限如实返回 scanned=500，不假装全量', async () => {
    const storage = new InMemoryStorage();
    const content = '连接池容量类配置项必须按峰值两倍预留。';
    for (let i = 0; i < SEARCH_SCAN_LIMIT + 100; i++) {
      const id = `ref_${String(i).padStart(4, '0')}`;
      await storage.reflections.saveReflection({
        reflection: {
          reflection_id: id, project_id: 'P1', kind: 'observation', status: 'active',
          title: null, content, scope: null, topic_key: null, conclusions: null, uncertainties: null,
          conflicts: null, source_run_id: 'r', model: { model: 'fake-model', tier: 'cheap' },
          prompt_version: 'v1', policy_version: 'v1', version: 1, content_hash: sha256hex(content),
          superseded_by: null, expires_at: null, last_verified_at: null, created_at: NOW, updated_at: NOW,
        },
        version: {
          reflection_id: id, version: 1, content, content_hash: sha256hex(content),
          status: 'active', actor: 'u1', reason: 'seed', created_at: NOW,
        },
        evidence: [
          { reflection_id: id, version: 1, ref: 'E1', mem_id: 'm1', layer: 'L2', mem_version: 1, content_hash: 'h', excerpt_hash: 'e', score: 0.9, recall_request_id: 'r1' },
          { reflection_id: id, version: 1, ref: 'E2', mem_id: 'm1', layer: 'L2', mem_version: 1, content_hash: 'h', excerpt_hash: 'e', score: 0.9, recall_request_id: 'r1' },
        ],
        links: [],
      });
    }
    const r = await searchReflections(storage as unknown as Pick<StorageBackend, 'appendAudit'> & { reflections?: StorageBackend['reflections'] }, { project_id: 'P1', query: '连接池' });
    expect(r.scanned).toBe(SEARCH_SCAN_LIMIT);
    expect(r.hits.length).toBe(10);
  });

  it('跨模块不变量：草稿不会被注入 Reflect prompt（loadDerivedEvidence 只取 active）', async () => {
    const { storage, run } = await seed();
    // 默认检索排除不了它 → 但注入路径必须排除（否则「模型观点」会被当既有知识回馈给下一次反思）
    const written = await persistReflectionDraft(storage, { run_id: run.request_id, kind: 'insight' }, opts());
    expect((await storage.reflections.getReflection(written.reflection_id))!.status).toBe('draft');

    const loaded = await loadDerivedEvidence(storage, {
      project_id: 'P1', query: '连接池 容量 告警', max_evidence: 6, now: NOW,
    });
    expect(loaded.items.map((i) => i.reflection_id)).not.toContain(written.reflection_id);
  });

  it('matchTerms：标识符优先且去重，最多 20 个', () => {
    // 标识符口径与 tokenCoverageWeighted 一致：含 [/\.#:()] 或 mem_/id_/uuid/sha 等前缀
    const doc = new Set(['mem_abc', '连接', '接池', '容量']);
    const terms = matchTerms(['连接', '接池', 'mem_abc', '连接', '不存在'], doc);
    expect(terms[0]).toBe('mem_abc');
    expect(terms).toContain('连接');
    expect(terms.filter((t) => t === '连接')).toHaveLength(1);
    expect(terms).not.toContain('不存在');
  });
});
