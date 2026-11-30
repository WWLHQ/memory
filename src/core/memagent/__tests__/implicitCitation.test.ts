import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { reflectMemoryRow } from './reflectionFixtures.ts';
import { sha256hex } from '../sync.ts';
import { projectFeedbackEvents } from '../reflectionFeedback.ts';
import { citedHits, extractCitedIndices, submitCitedImplicitFeedback } from '../implicitCitation.ts';

describe('T3 隐式采信自动提交', () => {
  it('只认方括号纯数字：越界/非数字/重复全部剔除，按编号排序', () => {
    expect(extractCitedIndices('见 [2] 与 [1]，还有 [1,3]、[9]、[n]、[abc]', 3)).toEqual([1, 2, 3]);
    expect(extractCitedIndices('没有引用', 3)).toEqual([]);
    expect(extractCitedIndices('[0] [4]', 3)).toEqual([]);
  });

  it('编号映射到本次召回的 mem_id，不补位不猜', () => {
    const hits = [{ mem_id: 'a' }, { mem_id: 'b' }, { mem_id: 'c' }];
    expect(citedHits('依据 [3][1]', hits)).toEqual([{ index: 1, mem_id: 'a' }, { index: 3, mem_id: 'c' }]);
  });

  it('引用即写 implicit 事件，且重复提交幂等', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit({ request_id: 'r1', action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: sha256hex(reflectMemoryRow().content) }] } });
    const before = await storage.getMemory('m1');
    const first = await submitCitedImplicitFeedback(storage, {
      recallId: 'r1', answer: '按 [1] 的结论执行', hits: [{ mem_id: 'm1' }], actor: 'u1', client: 'scnet',
    });
    expect(first.submitted).toEqual(['m1']);
    const events = projectFeedbackEvents(await storage.queryAudit({}));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ signal: 'implicit', verdict: 'confirm', source: 'stop_hook', recall_id: 'r1' });
    const second = await submitCitedImplicitFeedback(storage, {
      recallId: 'r1', answer: '按 [1] 的结论执行', hits: [{ mem_id: 'm1' }], actor: 'u1',
    });
    expect(second).toMatchObject({ submitted: [], duplicates: ['m1'] });
    expect(projectFeedbackEvents(await storage.queryAudit({}))).toHaveLength(1);
    // 隐式事件绝不改记忆：版本/置信度/温度原样
    expect(await storage.getMemory('m1')).toEqual(before);
  });

  it('召回里没有该记忆 → stale 跳过并如实回 reason，不写事件', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    const r = await submitCitedImplicitFeedback(storage, {
      recallId: 'missing', answer: '[1]', hits: [{ mem_id: 'm1' }], actor: 'u1',
    });
    expect(r.submitted).toEqual([]);
    expect(r.skipped).toEqual([{ mem_id: 'm1', reason: 'evidence_not_in_recall' }]);
    expect(projectFeedbackEvents(await storage.queryAudit({}))).toHaveLength(0);
  });

  it('引用越界或没有引用 → 零事件，不进候选', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit({ request_id: 'r1', action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: sha256hex(reflectMemoryRow().content) }] } });
    const r = await submitCitedImplicitFeedback(storage, {
      recallId: 'r1', answer: '这段回答没有编号引用 [7]', hits: [{ mem_id: 'm1' }], actor: 'u1',
    });
    expect(r).toEqual({ submitted: [], duplicates: [], skipped: [] });
    expect(projectFeedbackEvents(await storage.queryAudit({}))).toHaveLength(0);
  });
});
