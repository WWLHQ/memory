import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { reflectMemoryRow } from './reflectionFixtures.ts';
import { sha256hex } from '../sync.ts';
import { projectFeedbackEvents } from '../reflectionFeedback.ts';
import { autoFeedbackOnRecall, autoFeedbackStats, pickReusePairs } from '../autoFeedback.ts';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

function recallAudit(requestId: string, ts: number, mem = 'm1') {
  return {
    request_id: requestId, action: 'recall' as const, ts, project_id: 'P1',
    detail: {
      mems: [mem],
      evidence_objects: [{ mem_id: mem, version: 1, content_hash: sha256hex(reflectMemoryRow().content) }],
    },
  };
}

describe('自动回显反馈（复用 → 弱标签 + 分流标签）', () => {
  it('只挑窗口内、间隔≥10min 的旧召回，按时间从新到旧且每记忆只取一次', () => {
    const now = 100 * DAY;
    const audits = [
      recallAudit('too-old', now - 20 * DAY),
      recallAudit('too-close', now - 5 * 60_000),
      recallAudit('ok-1', now - 2 * HOUR),
      recallAudit('ok-2', now - 3 * HOUR),
    ];
    const pairs = pickReusePairs(audits, { recall_id: 'current', project_id: 'P1', mem_ids: ['m1'], ts: now });
    expect(pairs).toEqual([{ mem_id: 'm1', recall_id: 'ok-1' }]);
    expect(pickReusePairs(audits, { recall_id: 'current', project_id: 'P1', mem_ids: ['m1'], ts: now }, 5))
      .toHaveLength(1);
  });

  it('写入 implicit confirm 与自动分流正标签，且不改记忆本体', async () => {
    const storage = new InMemoryStorage();
    const mem = reflectMemoryRow();
    await storage.putMemory(mem);
    const now = 100 * DAY;
    await storage.appendAudit(recallAudit('r0', now - 2 * HOUR));
    await storage.appendAudit({
      request_id: 'r0', action: 'mode_dispatch', ts: now - 2 * HOUR, project_id: 'P1', detail: { mode: 'auto' },
    });
    const before = await storage.getMemory('m1');
    const out = await autoFeedbackOnRecall(storage, {
      recall_id: 'r1', project_id: 'P1', mem_ids: ['m1'], actor: 'u1', now,
    });
    expect(out.reused).toEqual([{ mem_id: 'm1', recall_id: 'r0' }]);
    expect(out.mode_feedback).toBe(1);
    const events = projectFeedbackEvents(await storage.queryAudit({}));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      signal: 'implicit', verdict: 'confirm', recall_id: 'r0', mem_id: 'm1', source: 'stop_hook',
    });
    const mode = (await storage.queryAudit({ action: 'mode_feedback' }));
    expect(mode).toHaveLength(1);
    expect(mode[0].detail).toMatchObject({ verdict: 'up', auto: true, source: 'auto_reuse' });
    expect(await storage.getMemory('m1')).toEqual(before);

    // 幂等：同一次召回再跑一遍不新增事件，也不重复写分流标签
    await autoFeedbackOnRecall(storage, { recall_id: 'r2', project_id: 'P1', mem_ids: ['m1'], actor: 'u1', now: now + 1000 });
    expect(projectFeedbackEvents(await storage.queryAudit({}))).toHaveLength(1);
    expect(await storage.queryAudit({ action: 'mode_feedback' })).toHaveLength(1);
  });

  it('诊断计数只读真实窗口，空账本覆盖率给 null 不给 0', async () => {
    const storage = new InMemoryStorage();
    expect(await autoFeedbackStats(storage, 100 * DAY)).toMatchObject({
      implicit: 0, auto_mode_feedback: 0, recall_total: 0, coverage: null,
    });
  });
});