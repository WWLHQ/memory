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

  it('S3-1：withdraw 撤销必须携带 supersedes_event_id，裸撤销拒绝且不落审计', async () => {
    const storage = await setup();
    const before = (await storage.queryAudit({})).length;
    await expect(recordFeedbackEvent(storage, { ...explicit, verdict: 'withdraw', source: 'ui' }))
      .rejects.toThrow('supersedes_event_id');
    expect(await storage.queryAudit({})).toHaveLength(before);
    // 隐式 withdraw 在投影层同样过滤（只认显式撤销）
    const implicitWithdraw: AuditRecord[] = [{
      request_id: 'r', action: 'reflection_feedback', ts: 1,
      detail: { event: {
        event_id: 'evt_w', recall_id: 'req_recall', reflection_id: null, evidence_ref: null, mem_id: 'm1',
        target_version: 1, target_content_hash: 'h', verdict: 'withdraw', signal: 'implicit', actor: 'u1',
        source: 'ui', idempotency_key: 'k', supersedes_event_id: 'evt_x', policy_version: FEEDBACK_POLICY_VERSION, created_at: 1,
      } },
    } as unknown as AuditRecord];
    expect(projectFeedbackEvents(implicitWithdraw)).toHaveLength(0);
  });

  it('S3-1：改判后撤销——三层历史全保留，投影回到「无有效反馈」', async () => {
    const storage = await setup();
    const first = await recordFeedbackEvent(storage, explicit);
    if (first.status !== 'accepted') throw new Error('setup');
    const second = await recordFeedbackEvent(storage, {
      ...explicit, verdict: 'reject', supersedes_event_id: first.event.event_id,
    });
    if (second.status !== 'accepted') throw new Error('setup');
    const revoke = await recordFeedbackEvent(storage, {
      ...explicit, verdict: 'withdraw', supersedes_event_id: second.event.event_id,
    });
    expect(revoke.status).toBe('accepted');
    if (revoke.status !== 'accepted') throw new Error('setup');
    // 历史保留：审计流水三条原样在，supersede 链完整
    const all = await storage.queryAudit({ action: 'reflection_feedback' });
    expect(all).toHaveLength(3);
    const ids = all.map((row) => (row.detail.event as { event_id: string }).event_id);
    expect(ids).toContain(first.event.event_id);
    expect(ids).toContain(second.event.event_id);
    // 投影：只有撤销占位 active，不产生任何强/弱标签
    const projected = projectFeedbackEvents(all);
    expect(projected).toHaveLength(1);
    expect(projected[0]).toMatchObject({ verdict: 'withdraw', supersedes_event_id: second.event.event_id });
    const projection = projectFeedback(all, 'req_recall');
    expect(projection.strong).toEqual({});
    expect(projection.weak).toEqual({});
    expect(projection.counts).toMatchObject({ explicit: 1, confirm: 0, reject: 0, disputed: 0 });
    expect(projection.counts.explicit).toBe(1); // withdraw 只计信号数，不重复计 verdict
  });

  it('S3-1：撤销他人主体或不同目标的事件被拒（supersede 校验）', async () => {
    const storage = await setup();
    const mine = await recordFeedbackEvent(storage, explicit);
    if (mine.status !== 'accepted') throw new Error('setup');
    const otherActor = {
      ...explicit, actor: 'u2',
      reflection_id: 'req_reflect', recall_id: 'req_reflect', evidence_ref: 'E1', source: 'reflect_card' as const,
    };
    // u2 撤销 u1 的事件 → actor 不匹配
    await expect(recordFeedbackEvent(storage, {
      ...otherActor, verdict: 'withdraw', supersedes_event_id: mine.event.event_id,
    })).rejects.toThrow('supersedes_event_id');
    // u1 拿不存在的目标事件号撤销 → 目标不存在
    await expect(recordFeedbackEvent(storage, {
      ...explicit, verdict: 'withdraw', supersedes_event_id: 'evt_ghost',
    })).rejects.toThrow('supersedes_event_id');
    // 全部被拒：审计无新增
    expect(await storage.queryAudit({ action: 'reflection_feedback' })).toHaveLength(1);
  });

  it('S3-1：撤销隐式反馈后改判重新提交，投影取最新有效事件', async () => {
    const storage = await setup();
    const weak = await recordFeedbackEvent(storage, { ...explicit, signal: 'implicit' });
    if (weak.status !== 'accepted') throw new Error('setup');
    // 撤销是显式动作（隐式事件只能是 confirm，见 feedbackEventFromAudit 的隐式约束）
    const revoke = await recordFeedbackEvent(storage, {
      ...explicit, signal: 'explicit', verdict: 'withdraw', supersedes_event_id: weak.event.event_id,
    });
    if (revoke.status !== 'accepted') throw new Error('setup');
    // 重新确认：以 withdraw 事件为父级改判，投影只保留最新有效事件
    const again = await recordFeedbackEvent(storage, {
      ...explicit, signal: 'explicit', supersedes_event_id: revoke.event.event_id,
    });
    expect(again.status).toBe('accepted');
    const projected = projectFeedbackEvents(await storage.queryAudit({ action: 'reflection_feedback' }));
    expect(projected).toHaveLength(1);
    expect(projected[0]).toMatchObject({ verdict: 'confirm', supersedes_event_id: revoke.event.event_id });
    // 重新提交的是显式事件 → 进强标签，弱标签为空（显式覆盖隐式）
    const feedback = projectFeedback(await storage.queryAudit({ action: 'reflection_feedback' }), 'req_recall');
    expect(feedback.strong).toEqual({ m1: 1 });
    expect(feedback.weak).toEqual({});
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
