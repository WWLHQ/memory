import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import type { AuditRecord } from '../types.ts';
import { reflectMemoryRow } from './reflectionFixtures.ts';
import {
  FEEDBACK_POLICY_VERSION, projectFeedback, projectFeedbackEvents, recordFeedbackEvent,
} from '../reflectionFeedback.ts';

async function setup() {
  const storage = new InMemoryStorage();
  await storage.putMemory(reflectMemoryRow());
  await storage.appendAudit({
    request_id: 'req_recall', action: 'recall', ts: 1, project_id: 'P1',
    detail: { mems: ['m1'], mems_detail: [['m1', 1, 1, 1, 1, 0]], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: (await import('../sync.ts')).sha256hex(reflectMemoryRow().content), recall_request_id: 'req_recall' }] },
  });
  await storage.appendAudit({
    request_id: 'req_reflect', action: 'reflect', ts: 2, project_id: 'P1',
    detail: { recall_request_id: 'req_recall', evidence_objects: [{ ref: 'E1', mem_id: 'm1', version: 1, content_hash: (await import('../sync.ts')).sha256hex(reflectMemoryRow().content), recall_request_id: 'req_recall' }] },
  });
  return storage;
}

const explicit = {
  recall_id: 'req_recall', mem_id: 'm1', verdict: 'confirm' as const,
  signal: 'explicit' as const, actor: 'u1', source: 'recall_card' as const,
};

describe('R8 反馈事件闭环', () => {
  it('不可变事件落审计，重复提交幂等，不改记忆版本', async () => {
    const storage = await setup();
    const before = await storage.getMemory('m1');
    const first = await recordFeedbackEvent(storage, explicit);
    expect(first.status).toBe('accepted');
    const second = await recordFeedbackEvent(storage, { ...explicit, note: '补充说明' });
    expect(second.status).toBe('duplicate');
    expect(await storage.getMemory('m1')).toEqual(before);
    const audits = await storage.queryAudit({ action: 'reflection_feedback' });
    expect(audits).toHaveLength(1);
    expect(audits[0].detail.event).toMatchObject({ policy_version: FEEDBACK_POLICY_VERSION, signal: 'explicit' });
  });

  it('supersede 改判保留历史，投影只保留新 verdict', async () => {
    const storage = await setup();
    const first = await recordFeedbackEvent(storage, explicit);
    if (first.status !== 'accepted') throw new Error('setup');
    const second = await recordFeedbackEvent(storage, {
      ...explicit, verdict: 'reject', supersedes_event_id: first.event.event_id,
    });
    expect(second.status).toBe('accepted');
    const events = projectFeedbackEvents(await storage.queryAudit({ action: 'reflection_feedback' }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ verdict: 'reject', supersedes_event_id: first.event.event_id });
    expect(projectFeedback(await storage.queryAudit({ action: 'reflection_feedback' }), 'req_recall').strong).toEqual({ m1: 0 });
  });

  it('显式 supersede 隐式，强弱标签隔离', async () => {
    const storage = await setup();
    const weak = await recordFeedbackEvent(storage, { ...explicit, signal: 'implicit' });
    if (weak.status !== 'accepted') throw new Error('setup');
    await recordFeedbackEvent(storage, { ...explicit, supersedes_event_id: weak.event.event_id });
    const projection = projectFeedback(await storage.queryAudit({ action: 'reflection_feedback' }), 'req_recall');
    expect(projection.strong).toEqual({ m1: 1 });
    expect(projection.weak).toEqual({});
    expect(projection.counts).toMatchObject({ explicit: 1, implicit: 0 });
  });

  it('仅隐式反馈不会进入强标签，撤销后投影为空', async () => {
    const storage = await setup();
    const weak = await recordFeedbackEvent(storage, { ...explicit, signal: 'implicit' });
    if (weak.status !== 'accepted') throw new Error('setup');
    let projection = projectFeedback(await storage.queryAudit({ action: 'reflection_feedback' }), 'req_recall');
    expect(projection.strong).toEqual({});
    expect(projection.weak).toEqual({ m1: 1 });
    const revoke = await recordFeedbackEvent(storage, {
      ...explicit, signal: 'implicit', supersedes_event_id: weak.event.event_id,
    });
    expect(revoke.status).toBe('accepted');
    projection = projectFeedback(await storage.queryAudit({ action: 'reflection_feedback' }), 'req_recall');
    expect(projection).toMatchObject({ strong: {}, weak: {}, counts: { implicit: 1 } });
  });

  it('伪造归因、越权项目、版本变化全部拒绝或 stale', async () => {
    const storage = await setup();
    expect(await recordFeedbackEvent(storage, { ...explicit, recall_id: 'req_ghost' })).toMatchObject({ status: 'stale' });
    expect(await recordFeedbackEvent(storage, { ...explicit, recall_id: 'req_reflect', reflection_id: 'req_recall' }))
      .toMatchObject({ status: 'stale', reason: 'reflection_unavailable' });
    expect(await recordFeedbackEvent(storage, { ...explicit, reflection_id: 'req_ghost' })).toMatchObject({ status: 'stale' });
    const audits = await storage.queryAudit({});
    await storage.putMemory(reflectMemoryRow({ version: 2 }));
    expect(await recordFeedbackEvent(storage, explicit)).toMatchObject({ status: 'stale', reason: 'target_version_changed' });
    expect(await recordFeedbackEvent(storage, { ...explicit, recall_id: 'req_reflect', reflection_id: 'req_reflect' })).toMatchObject({ status: 'stale', reason: 'target_version_changed' });
    expect(await storage.queryAudit({})).toHaveLength(audits.length);
  });

  it('Reflect 证据按 evidence_ref 分别归因，并拒绝不存在的引用', async () => {
    const storage = await setup();
    const ok = await recordFeedbackEvent(storage, {
      ...explicit, recall_id: 'req_reflect', reflection_id: 'req_reflect', evidence_ref: 'E1', source: 'reflect_card',
    });
    expect(ok.status).toBe('accepted');
    if (ok.status !== 'accepted') throw new Error('setup');
    expect(ok.event.recall_id).toBe('req_recall');
    expect(ok.event.reflection_id).toBe('req_reflect');
    expect((await storage.queryAudit({ action: 'reflection_feedback' }))[0].request_id).toBe('req_recall');
    expect(await recordFeedbackEvent(storage, {
      ...explicit, recall_id: 'req_reflect', reflection_id: 'req_reflect', evidence_ref: 'E99',
    })).toMatchObject({ status: 'stale', reason: 'evidence_not_in_reflection' });
  });

  it('S0-4：反思卡只给 reflection_id 时由证据行反查真实 recall，修复 join 断链', async () => {
    const storage = await setup();
    const result = await recordFeedbackEvent(storage, {
      ...explicit, recall_id: undefined, reflection_id: 'req_reflect', evidence_ref: 'E1', source: 'reflect_card',
    });
    expect(result.status).toBe('accepted');
    if (result.status !== 'accepted') throw new Error('setup');
    expect(result.event.recall_id).toBe('req_recall');
    expect(projectFeedback(await storage.queryAudit({ action: 'reflection_feedback' }), 'req_recall').strong).toEqual({ m1: 1 });
    expect(projectFeedback(await storage.queryAudit({ action: 'reflection_feedback' }), 'req_reflect').strong).toEqual({});
  });

  it('locked/pinned 只记事件，状态逐字不变', async () => {
    const storage = await setup();
    await storage.putMemory(reflectMemoryRow({ locked: true, pinned: true }));
    const before = await storage.getMemory('m1');
    expect((await recordFeedbackEvent(storage, explicit)).status).toBe('accepted');
    expect(await storage.getMemory('m1')).toEqual(before);
  });

  it('评估采样旧隐式也只进 weakLabels', async () => {
    const audits: AuditRecord[] = [
      { request_id: 'r1', action: 'recall', ts: 1, detail: { mems_detail: [['m1', 1, 1, 1, 1, 0]] } },
      { request_id: 'r2', action: 'recall', ts: 2, detail: { mems_detail: [['m1', 1, 1, 1, 1, 0]] } },
      { request_id: 'fb1', action: 'recall_feedback', ts: 3, detail: { recall_id: 'r1', mem_id: 'm1', verdict: 'confirm', implicit: true } },
      { request_id: 'fb2', action: 'recall_feedback', ts: 4, detail: { recall_id: 'r2', mem_id: 'm1', verdict: 'confirm', implicit: false } },
    ];
    const { samplesFromAudits } = await import('../evolution/recallEval.ts');
    const built = samplesFromAudits(audits.slice(0, 2), audits.slice(2));
    expect(built.samples).toHaveLength(2);
    expect(built.samples[0]).toMatchObject({ labels: {}, weakLabels: { m1: 1 } });
    expect(built.samples[1]).toMatchObject({ labels: { m1: 1 } });
  });
});
