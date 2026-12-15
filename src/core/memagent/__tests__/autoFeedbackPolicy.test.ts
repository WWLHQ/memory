import { describe, expect, it } from 'vitest';
import {
  AUTO_SIGNAL_WEIGHTS, beijingDayKey, decideAutoFeedback, decayFactor, detectTextCorrection, isRepeatQuery,
  negativeCandidatesFromAudits, querySimilarity, scoreSignals,
} from '../autoFeedbackPolicy.ts';
import { InMemoryStorage } from '../storage.ts';
import { reflectMemoryRow } from './reflectionFixtures.ts';
import { sha256hex } from '../sync.ts';
import { reconcileAutoFeedback, runAutoFeedbackPolicy } from '../autoFeedback.ts';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = 100 * DAY;

function recallAudit(requestId: string, ts: number, query = '本地优先存储怎么配', mem = 'm1', client?: string) {
  return {
    request_id: requestId, action: 'recall' as const, ts, project_id: 'P1',
    detail: {
      query,
      mems: [mem],
      ...(client ? { client } : {}),
      evidence_objects: [{ mem_id: mem, version: 1, content_hash: sha256hex(reflectMemoryRow().content) }],
    },
  };
}

/** E1：ERP-1 回执审计行（mcpHttp / recall 消费端写出的形状） */
function receiptAudit(requestId: string, ts: number, kind: string, cited: string[] = []) {
  return {
    request_id: requestId, action: 'echo_receipt' as const, ts, project_id: 'P1',
    detail: { receipt_id: `rcp_${'a'.repeat(32)}`, kind, cited, accepted: true, reason: 'ok' },
  };
}

describe('自动裁决纯函数（P0）', () => {
  it('14 天半衰：14 天前权重减半，未来时间不放大', () => {
    expect(decayFactor(NOW, NOW)).toBe(1);
    expect(decayFactor(NOW - 14 * DAY, NOW)).toBeCloseTo(0.5, 6);
    expect(decayFactor(NOW + DAY, NOW)).toBe(1);
  });

  it('权重表固定：S3 最强正向、S7 最强负向、S5 只作独立小信号', () => {
    expect(AUTO_SIGNAL_WEIGHTS.S3).toBe(3);
    expect(AUTO_SIGNAL_WEIGHTS.S7).toBe(-3);
    expect(AUTO_SIGNAL_WEIGHTS.S5).toBe(0.5);
  });

  it('S2 复用加权封顶 +2；总分按半衰折算', () => {
    const { signals } = scoreSignals([
      { code: 'S2', at: NOW }, { code: 'S2', at: NOW }, { code: 'S2', at: NOW },
    ], NOW);
    expect(signals.S2?.count).toBe(3);
    expect(signals.S2?.weighted).toBe(2);
  });

  it('自证护栏：只有 S1+S2 分够也不判正向', () => {
    const r = decideAutoFeedback({
      now: NOW,
      samples: [{ code: 'S1', at: NOW }, { code: 'S2', at: NOW }, { code: 'S2', at: NOW }],
    });
    expect(r.score).toBeGreaterThanOrEqual(3);
    expect(r.self_evidence_only).toBe(true);
    expect(r.decision).toBe('none');
  });

  it('S3 独立信号叠加自证信号 → confirm', () => {
    const r = decideAutoFeedback({
      now: NOW,
      samples: [{ code: 'S1', at: NOW }, { code: 'S3', at: NOW }],
    });
    expect(r.decision).toBe('confirm');
    expect(r.reasons.join(' ')).toContain('独立信号');
  });

  it('S7 强负 → 只出生命周期候选；S4 单独累积到 -3 不构成候选', () => {
    expect(decideAutoFeedback({ now: NOW, samples: [{ code: 'S7', at: NOW }] }).decision).toBe('candidate');
    const weak = decideAutoFeedback({
      now: NOW,
      samples: [{ code: 'S4', at: NOW }, { code: 'S4', at: NOW }, { code: 'S4', at: NOW }],
    });
    expect(weak.decision).toBe('none');
    expect(weak.reasons.join(' ')).toContain('无强负信号');
  });

  it('显式反馈优先：hasExplicit → explicit_present，即使负向分已够', () => {
    const r = decideAutoFeedback({ now: NOW, hasExplicit: true, samples: [{ code: 'S7', at: NOW }] });
    expect(r.decision).toBe('explicit_present');
  });

  it('重问判定：相似度 ≥0.8 且 10 分钟内；不同问题不误判', () => {
    expect(querySimilarity('本地优先存储怎么配', '本地优先存储怎么配置')).toBeGreaterThanOrEqual(0.8);
    expect(isRepeatQuery('本地优先存储怎么配', '本地优先存储怎么配置', 5 * 60_000)).toBe(true);
    expect(isRepeatQuery('本地优先存储怎么配', '今天天气怎么样', 5 * 60_000)).toBe(false);
    expect(isRepeatQuery('本地优先存储怎么配', '本地优先存储怎么配置', 11 * 60_000)).toBe(false);
  });

  it('北京时间日键：UTC+8 跨日边界正确', () => {
    const utcMidnight = Date.parse('2026-12-12T16:00:00Z');
    expect(beijingDayKey(utcMidnight)).toBe('2026-12-13');
    expect(beijingDayKey(utcMidnight - 1)).toBe('2026-12-12');
  });

  it('negativeCandidatesFromAudits：只取 candidate，同记忆保留最新', () => {
    const rows = [
      { request_id: 'r1', action: 'auto_feedback_decision', ts: 1, project_id: 'P1', detail: { mem_id: 'm1', decision: 'candidate', score: -3 } },
      { request_id: 'r2', action: 'auto_feedback_decision', ts: 2, project_id: 'P1', detail: { mem_id: 'm1', decision: 'candidate', score: -4 } },
      { request_id: 'r3', action: 'auto_feedback_decision', ts: 3, project_id: 'P1', detail: { mem_id: 'm2', decision: 'confirm', score: 5 } },
    ] as never;
    expect(negativeCandidatesFromAudits(rows)).toEqual([
      { mem_id: 'm1', project_id: 'P1', recall_id: 'r2', score: -4, ts: 2 },
    ]);
  });
});

describe('自动裁决主入口（shadow / active）', () => {
  it('shadow：只写裁决审计，不写任何反思反馈事件', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit(recallAudit('r0', NOW - HOUR));
    await storage.appendAudit({
      request_id: 'w1', action: 'write', ts: NOW - HOUR / 2, project_id: 'P1',
      detail: { graft_to: 'm1' },
    });
    const out = await runAutoFeedbackPolicy(storage, { mode: 'shadow', actor: 'u1', now: NOW, force: true });
    expect(out).toMatchObject({ mode: 'shadow', written: 1, confirm: 1 });
    expect(await storage.queryAudit({ action: 'auto_feedback_decision' })).toHaveLength(1);
    expect(await storage.queryAudit({ action: 'reflection_feedback' })).toHaveLength(0);
  });

  it('active：confirm 再写一条 implicit confirm 弱标签，且不改记忆本体', async () => {
    const storage = new InMemoryStorage();
    const mem = reflectMemoryRow();
    await storage.putMemory(mem);
    await storage.appendAudit(recallAudit('r0', NOW - HOUR));
    await storage.appendAudit({
      request_id: 'w1', action: 'write', ts: NOW - HOUR / 2, project_id: 'P1',
      detail: { graft_to: 'm1' },
    });
    const out = await runAutoFeedbackPolicy(storage, { mode: 'active', actor: 'u1', now: NOW, force: true });
    expect(out.confirm).toBe(1);
    const events = await storage.queryAudit({ action: 'reflection_feedback' });
    expect(events).toHaveLength(1);
    expect((events[0].detail.event as { signal?: string; verdict?: string; note?: string })).toMatchObject({
      signal: 'implicit', verdict: 'confirm', note: 'auto:policy',
    });
    expect(await storage.getMemory('m1')).toEqual(mem);
    // 同一条 (recall, mem) 不重复裁决
    await runAutoFeedbackPolicy(storage, { mode: 'active', actor: 'u1', now: NOW + 1000, force: true });
    expect(await storage.queryAudit({ action: 'auto_feedback_decision' })).toHaveLength(1);
    expect(await storage.queryAudit({ action: 'reflection_feedback' })).toHaveLength(1);
  });

  it('active：负向只写候选审计，不写反馈事件', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit(recallAudit('r0', NOW - HOUR));
    await storage.appendAudit({
      request_id: 'd1', action: 'memory_op', ts: NOW - HOUR / 2, project_id: 'P1',
      detail: { op: 'archive', mem_id: 'm1' },
    });
    const out = await runAutoFeedbackPolicy(storage, { mode: 'active', actor: 'u1', now: NOW, force: true });
    expect(out.candidate).toBe(1);
    const rows = await storage.queryAudit({ action: 'auto_feedback_decision' });
    expect(rows).toHaveLength(1);
    expect(rows[0].detail).toMatchObject({ mem_id: 'm1', decision: 'candidate' });
    expect(await storage.queryAudit({ action: 'reflection_feedback' })).toHaveLength(0);
  });

  it('off：完全不跑，零审计零事件', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit(recallAudit('r0', NOW - HOUR));
    const out = await runAutoFeedbackPolicy(storage, { mode: 'off', actor: 'u1', now: NOW, force: true });
    expect(out).toMatchObject({ mode: 'off', written: 0 });
    expect(await storage.queryAudit({ action: 'auto_feedback_decision' })).toHaveLength(0);
  });
});

describe('信号 v2（E1：S9–S13）', () => {
  it('权重表补齐 S9–S13：S10 强负、S12 独立正向', () => {
    expect(AUTO_SIGNAL_WEIGHTS.S9).toBe(1);
    expect(AUTO_SIGNAL_WEIGHTS.S10).toBe(-3);
    expect(AUTO_SIGNAL_WEIGHTS.S11).toBe(0.5);
    expect(AUTO_SIGNAL_WEIGHTS.S12).toBe(2);
    expect(AUTO_SIGNAL_WEIGHTS.S13).toBe(-1);
  });

  it('V2-6：只有自证信号（S1+S9+S11）分够也不判正向', () => {
    const r = decideAutoFeedback({
      now: NOW,
      samples: [
        { code: 'S1', at: NOW }, { code: 'S9', at: NOW }, { code: 'S11', at: NOW },
      ],
    });
    expect(r.score).toBeGreaterThanOrEqual(3);
    expect(r.self_evidence_only).toBe(true);
    expect(r.decision).toBe('none');
  });

  it('S12 是独立正向：S1+S12 → confirm', () => {
    const r = decideAutoFeedback({ now: NOW, samples: [{ code: 'S1', at: NOW }, { code: 'S12', at: NOW }] });
    expect(r.decision).toBe('confirm');
  });

  it('S10 强负单独成候选；S13 单独 −1 不构成候选', () => {
    expect(decideAutoFeedback({ now: NOW, samples: [{ code: 'S10', at: NOW }] }).decision).toBe('candidate');
    expect(decideAutoFeedback({ now: NOW, samples: [{ code: 'S13', at: NOW }] }).decision).toBe('none');
  });

  it('S10 文本规则：短句纠正命中，长段落与普通否定不误判', () => {
    expect(detectTextCorrection('不对，是另一个配置')).toBe(true);
    expect(detectTextCorrection('不是这个')).toBe(true);
    expect(detectTextCorrection('这个已经改了')).toBe(true);
    expect(detectTextCorrection('不是')).toBe(true);
    expect(detectTextCorrection('请问是不是要走代理')).toBe(false);
    expect(detectTextCorrection('这条记忆里写着「不对」只是引用示例，整段很长'.padEnd(90, '补'))).toBe(false);
  });

  it('端到端：cited + turn_continued + detail_view 回执 → 独立信号达标 confirm', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit(recallAudit('r0', NOW - 3 * HOUR));
    await storage.appendAudit(receiptAudit('r0', NOW - 2 * HOUR, 'cited', ['m1']));
    await storage.appendAudit(receiptAudit('r0', NOW - 2 * HOUR, 'turn_continued'));
    await storage.appendAudit(receiptAudit('r0', NOW - HOUR, 'detail_view', ['m1']));
    const out = await runAutoFeedbackPolicy(storage, { mode: 'shadow', actor: 'u1', now: NOW, force: true });
    expect(out.confirm).toBe(1);
    const rows = await storage.queryAudit({ action: 'auto_feedback_decision' });
    expect(rows).toHaveLength(1);
    expect((rows[0].detail as { signals?: Record<string, { count: number }> }).signals).toMatchObject({
      S1: { count: 1 }, S9: { count: 1 }, S5: { count: 1 },
    });
  });

  it('端到端：correction 回执 → S10 候选；downstream_overlap 单独 −1 只作样本', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit(recallAudit('r0', NOW - 2 * HOUR));
    await storage.appendAudit(receiptAudit('r0', NOW - HOUR, 'correction', ['m1']));
    const out = await runAutoFeedbackPolicy(storage, { mode: 'active', actor: 'u1', now: NOW, force: true });
    expect(out.candidate).toBe(1);
    expect(await storage.queryAudit({ action: 'reflection_feedback' })).toHaveLength(0);

    const s2 = new InMemoryStorage();
    await s2.putMemory(reflectMemoryRow());
    await s2.appendAudit(recallAudit('r1', NOW - 2 * HOUR));
    await s2.appendAudit(receiptAudit('r1', NOW - HOUR, 'downstream_overlap', ['m1']));
    const out2 = await runAutoFeedbackPolicy(s2, { mode: 'active', actor: 'u1', now: NOW, force: true });
    expect(out2).toMatchObject({ candidate: 0, confirm: 0, written: 0 });
  });

  it('correction 未指明命中时不猜（cited 为空 → 不计 S10）', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit(recallAudit('r0', NOW - 2 * HOUR));
    await storage.appendAudit(receiptAudit('r0', NOW - HOUR, 'correction', []));
    const out = await runAutoFeedbackPolicy(storage, { mode: 'active', actor: 'u1', now: NOW, force: true });
    expect(out).toMatchObject({ candidate: 0, written: 0 });
  });

  it('S12 跨 Agent：24h 内不同 client 召回同一条 → 独立信号转正', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.appendAudit(recallAudit('rA', NOW - 3 * HOUR, '本地优先存储怎么配', 'm1', 'qoder'));
    await storage.appendAudit(recallAudit('rB', NOW - HOUR, '本地优先存储怎么配', 'm1', 'workbuddy'));
    await storage.appendAudit(receiptAudit('rA', NOW - 2 * HOUR, 'cited', ['m1']));
    const out = await runAutoFeedbackPolicy(storage, { mode: 'shadow', actor: 'u1', now: NOW, force: true });
    expect(out.confirm).toBe(1);
    const rows = await storage.queryAudit({ action: 'auto_feedback_decision' });
    const rA = rows.find((r) => r.request_id === 'rA');
    const rASignals = rA ? (rA.detail as { signals?: Record<string, unknown> }).signals : null;
    expect(rASignals).toMatchObject({ S12: { count: 1 } });
  });

  it('影子对账：逐 (recall, mem) 对照显式反馈；无对照时不可核算', async () => {
    const storage = new InMemoryStorage();
    const row = (requestId: string, ts: number, mem: string, decision: string) => ({
      request_id: requestId, action: 'auto_feedback_decision' as const, ts, project_id: 'P1',
      detail: { mem_id: mem, decision, score: decision === 'confirm' ? 4 : -3 },
    });
    const fb = (requestId: string, ts: number, mem: string, verdict: 'confirm' | 'reject') => ({
      request_id: requestId, action: 'reflection_feedback' as const, ts, project_id: 'P1',
      detail: { event: { recall_id: requestId, mem_id: mem, signal: 'explicit', verdict } },
    });
    await storage.appendAudit(row('r1', NOW - HOUR, 'm1', 'confirm'));
    await storage.appendAudit(fb('r1', NOW - HOUR + 1, 'm1', 'confirm'));
    await storage.appendAudit(row('r2', NOW - HOUR, 'm2', 'candidate'));
    await storage.appendAudit(fb('r2', NOW - HOUR + 1, 'm2', 'reject'));
    await storage.appendAudit(row('r3', NOW - HOUR, 'm3', 'confirm'));
    await storage.appendAudit(fb('r3', NOW - HOUR + 1, 'm3', 'reject'));
    await storage.appendAudit(row('r4', NOW - HOUR, 'm4', 'confirm'));
    const r = await reconcileAutoFeedback(storage, NOW, 14);
    expect(r).toMatchObject({ pairs: 3, agree: 2, disagree: 1, agreement: 0.667 });

    const empty = await reconcileAutoFeedback(new InMemoryStorage(), NOW, 14);
    expect(empty.agreement).toBeNull();
  });
});
