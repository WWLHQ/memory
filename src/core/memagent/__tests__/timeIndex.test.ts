// S5-H11（2026-12-08）：时间索引 —— 有效期判定、as_of 过滤、新旧并列、独立开关回退。
import { describe, expect, it } from 'vitest';
import { createMemAgent } from '../agent.ts';
import { FakeLlmProvider } from '../llm.ts';
import { PARAMS_PREF_PREFIX } from '../paramsSnapshot.ts';
import { InMemoryStorage } from '../storage.ts';
import {
  filterAsOf, isValidAt, memoryValidity, parseQueryTimestampValue, parseTimeFilterMode, timeCounterparts,
  type TimeCounterpart,
} from '../timeIndex.ts';
import { JsVectorBackend } from '../vector.ts';
import type { Hit, Memory } from '../types.ts';

const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };
const TS = 1_000;

function mem(overrides: Partial<Memory> & Pick<Memory, 'mem_id' | 'content'>): Memory {
  return {
    project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L3', decay_class: 'hot', pinned: false, locked: false,
    version: 1, created_at: 100, ...overrides,
  };
}

describe('S5-H11 纯函数', () => {
  it('有效期回退：valid_from 缺省用 created_at，valid_to 缺省回落 valid_until', () => {
    expect(memoryValidity(mem({ mem_id: 'a', content: 'x', created_at: 10 }))).toEqual({ from: 10, to: null });
    // valid_until 早于生效时间（from）视为无失效时间，不制造反向区间
    expect(memoryValidity(mem({ mem_id: 'b', content: 'x', valid_until: 99 }))).toEqual({ from: 100, to: null });
    expect(memoryValidity(mem({ mem_id: 'c', content: 'x', valid_from: 5, valid_until: 200 }))).toEqual({ from: 5, to: 200 });
  });

  it('区间左闭右开：to 当刻已失效', () => {
    const m = mem({ mem_id: 'a', content: 'x', valid_from: 10, valid_to: 20 });
    expect(isValidAt(m, 10)).toBe(true);
    expect(isValidAt(m, 19)).toBe(true);
    expect(isValidAt(m, 20)).toBe(false);
    expect(isValidAt(m, 9)).toBe(false);
  });

  it('filterAsOf 同时给出保留集与剔除计数（不静默丢条）', () => {
    const rows = [
      mem({ mem_id: 'a', content: 'x', valid_from: 1, valid_to: 10 }),
      mem({ mem_id: 'b', content: 'x', valid_from: 1 }),
      mem({ mem_id: 'c', content: 'x', valid_from: 20 }),
    ];
    const r = filterAsOf(rows, 15);
    expect(r.kept.map((m) => m.mem_id)).toEqual(['b']);
    expect(r.excluded).toBe(2);
  });

  it('新旧并列：只按显式冲突对 / 合并血缘配对，标 historical 或 future', () => {
    const cur = mem({ mem_id: 'cur', content: 'x', conflict_id: 'c1', valid_from: 10 });
    const old = mem({ mem_id: 'old', content: 'x', conflict_id: 'c1', valid_from: 1, valid_to: 10 });
    const future = mem({ mem_id: 'future', content: 'x', conflict_id: 'c1', valid_from: 50 });
    const unrelated = mem({ mem_id: 'u', content: 'x' });
    const pairs = timeCounterparts({
      hits: [{ mem_id: 'cur' }] as Hit[],
      all: [cur, old, future, unrelated],
      ts: 15,
    });
    const byId = new Map<string, TimeCounterpart>(pairs.map((p) => [p.memory.mem_id, p]));
    expect(byId.get('old')).toMatchObject({ state: 'historical', relation: 'conflict' });
    expect(byId.get('future')).toMatchObject({ state: 'future', relation: 'conflict' });
    expect(byId.has('u')).toBe(false);
  });

  it('参数解析：只接受 off/as_of 与合法时间点', () => {
    expect(parseTimeFilterMode(undefined)).toBe('off');
    expect(parseTimeFilterMode('as_of')).toBe('as_of');
    expect(parseTimeFilterMode('bogus')).toBeNull();
    expect(parseQueryTimestampValue('2026-12-08T00:00:00+08:00', 0)).toBe(Date.parse('2026-12-08T00:00:00+08:00'));
    expect(parseQueryTimestampValue(1234, 0)).toBe(1234);
    expect(parseQueryTimestampValue('not-a-date', 0)).toBeNull();
  });
});

function makeAgent() {
  const storage = new InMemoryStorage();
  const ma = createMemAgent({
    form: 'desktop', account: ACCOUNT, llm: new FakeLlmProvider(), vector: new JsVectorBackend(), storage,
  });
  return { ma, storage };
}

async function seedConflictPair(ma: ReturnType<typeof makeAgent>['ma'], storage: InMemoryStorage) {
  const cur = await ma._seedMemory({ content: 'alpha 现行事实：端口 8204', category: 'fact', project_id: 'P1', layer: 'L3' });
  const old = await ma._seedMemory({ content: 'alpha 旧事实：端口 8100', category: 'fact', project_id: 'P1', layer: 'L3' });
  await storage.putMemory({ ...cur, conflict_id: 'c-alpha', valid_from: 600 });
  await storage.putMemory({ ...old, conflict_id: 'c-alpha', valid_from: 100, valid_to: 500 });
  return { cur, old };
}

describe('S5-H11 召回接入', () => {
  it('as_of：过期版本不进候选，但作为 historical 并列，且结果带过滤事实', async () => {
    const { ma, storage } = makeAgent();
    const { cur, old } = await seedConflictPair(ma, storage);

    const r = await ma.recall({
      project_id: 'P1', query: 'alpha 事实', top_k: 5,
      time_filter: 'as_of', query_timestamp: TS,
    });

    expect(r.time_filter).toMatchObject({ mode: 'as_of', query_timestamp: TS });
    expect(r.time_filter?.excluded).toBeGreaterThanOrEqual(1);
    expect(r.time_filter?.historical_ids).toContain(old.mem_id);
    const ids = r.hits.map((h) => h.mem_id);
    expect(ids).toContain(cur.mem_id);
    const historical = r.hits.find((h) => h.mem_id === old.mem_id);
    expect(historical?.temporal_state).toBe('historical');
    expect(r.hits.find((h) => h.mem_id === cur.mem_id)?.temporal_state).toBe('current');
  });

  it('开关关闭：as_of 被忽略并如实标注，召回回到旧行为（新旧都在）', async () => {
    const { ma, storage } = makeAgent();
    const { cur, old } = await seedConflictPair(ma, storage);
    await storage.putMemory(mem({
      mem_id: 'params_s5', content: `${PARAMS_PREF_PREFIX}${JSON.stringify({ cfg: { time_index: false }, kbs: [], dev: {} })}`,
      category: 'preference', user_id: 'system', project_id: 'P_SYSTEM', pinned: true, created_at: 1, updated_at: 1,
    }));

    const r = await ma.recall({
      project_id: 'P1', query: 'alpha 事实', top_k: 5,
      time_filter: 'as_of', query_timestamp: TS,
    });

    expect(r.time_filter).toBeUndefined();
    const ids = r.hits.map((h) => h.mem_id);
    expect(ids).toContain(cur.mem_id);
    expect(ids).toContain(old.mem_id);
    const audit = (await storage.queryAudit({ action: 'recall' })).at(-1);
    expect(audit?.detail).toMatchObject({ time_index_skip: 'disabled' });
  });

  it('非法参数明确拒绝，不静默降级', async () => {
    const { ma } = makeAgent();
    await expect(ma.recall({ project_id: 'P1', query: 'alpha', time_filter: 'bogus' as never }))
      .rejects.toThrow(/time_filter/);
    await expect(ma.recall({ project_id: 'P1', query: 'alpha', time_filter: 'as_of', query_timestamp: 'bad' as never }))
      .rejects.toThrow(/query_timestamp/);
  });
});
