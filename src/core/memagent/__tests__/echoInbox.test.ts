// E6 · 回执收件箱侧栏模型（specs/tasks/ECHO-LOOP-V2.md §4.7）：
// 覆盖率/零点击/待撤销/成功率 + 回执行归因（通道与缺口不冒充）+ 动作撤销窗口。
import { describe, expect, it } from 'vitest';
import { buildReceiptInbox } from '../echoInbox.ts';
import type { AuditRecord } from '../types.ts';

const NOW = 1_800_000_000_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

function a(over: Partial<AuditRecord> & { detail?: Record<string, unknown> }): AuditRecord {
  return { request_id: `r-${Math.random().toString(36).slice(2, 8)}`, action: 'recall', ts: NOW - HOUR, ...over } as AuditRecord;
}

describe('E6 · 空账本：覆盖率与成功率不可核算，不补 0', () => {
  it('percent 全为 null，行与动作空', () => {
    const m = buildReceiptInbox([], NOW);
    expect(m.coverage).toEqual({ recalls: 0, with_receipt: 0, percent: null });
    expect(m.zero_click.percent).toBeNull();
    expect(m.auto_success.percent).toBeNull();
    expect(m.pending_undo).toBe(0);
    expect(m.rows).toEqual([]);
    expect(m.actions).toEqual([]);
  });
});

describe('E6 · 回执行：通道来自真实 kind / 缺口原因，不冒充已归因', () => {
  it('钩子回执、过期缺口、未上报、零命中静默四类各自归因', () => {
    const audits = [
      a({ request_id: 'rc-hook', detail: { mems: ['m1', 'm2'], hits: 2, injected_tokens: 120, saved_tokens: 40, client: 'qoder' } }),
      a({ request_id: 'rc-hook', action: 'echo_receipt', ts: NOW - 2 * HOUR, detail: { kind: 'cited', cited: ['m1'] } }),
      a({ request_id: 'rc-gap', detail: { mems: ['m1'], hits: 1, client: 'dsh' } }),
      a({ request_id: 'rc-gap', action: 'coverage_gap', ts: NOW - 3 * HOUR, detail: { recall_id: 'rc-gap', reason: 'expired' } }),
      a({ request_id: 'rc-none', detail: { mems: ['m3'], hits: 1, client: 'dsh' } }),
      a({ request_id: 'rc-empty', detail: { mems: [], hits: 0, client: 'qoder' } }),
      a({ request_id: 'rc-hook', action: 'echo_state', ts: NOW - 2 * HOUR, detail: { state: 'ok' } }),
    ];
    const m = buildReceiptInbox(audits, NOW);
    expect(m.coverage).toEqual({ recalls: 4, with_receipt: 1, percent: 25 });
    const byId = new Map(m.rows.map((r) => [r.recall_id, r]));
    expect(byId.get('rc-hook')).toMatchObject({
      channel: '钩子', state: 'ok', hits: 2, client: 'qoder',
      summary: '命中 2 条 · 注入 120t · 省 40t',
    });
    expect(byId.get('rc-gap')!.channel).toBe('过期未回执');
    expect(byId.get('rc-none')!.channel).toBe('未上报');
    expect(byId.get('rc-empty')!.channel).toBe('静默（零命中）');
  });
});

describe('E6 · 待撤销与成功率（只认 applied + 未过期 + 非 T2）', () => {
  it('applied 3（1 条过期、1 条 T2）+ rolled_back 1 → 待撤销 1、成功率 66.7%', () => {
    const plan = (until: number) => ({ due_at: until, undo_until: until, baseline: { version: 1 }, restore_patch: {} });
    const audits = [
      a({ action: 'echo_action', detail: { status: 'applied', tier: 'T0', action: 'trust_adjustment', proposal_id: 'p1', rollback_plan: plan(NOW + 3 * DAY) } }),
      a({ action: 'echo_action', detail: { status: 'applied', tier: 'T1', action: 'archive', proposal_id: 'p2', rollback_plan: plan(NOW - DAY) } }),
      a({ action: 'echo_action', detail: { status: 'applied', tier: 'T2', action: 'delete', proposal_id: 'p3', rollback_plan: plan(NOW + DAY) } }),
      a({ action: 'echo_action', detail: { status: 'rolled_back', tier: 'T0', action: 'trust_adjustment', proposal_id: 'p1' } }),
    ];
    const m = buildReceiptInbox(audits, NOW);
    expect(m.pending_undo).toBe(1);
    expect(m.auto_success).toMatchObject({ applied: 3, rolled_back: 1, percent: 66.7 });
    const find = (id: string, status: string) => m.actions.find((x) => x.proposal_id === id && x.status === status)!;
    expect(find('p1', 'applied').can_undo).toBe(true);
    expect(find('p2', 'applied').can_undo).toBe(false);
    expect(find('p3', 'applied').can_undo).toBe(false);
  });
});

describe('E6 · 零点击占比（自动 confirm / 自动 + 人工显式）', () => {
  it('自动 2 + 人工 1 → 66.7%；没有标签时 null', () => {
    const audits = [
      a({ action: 'auto_feedback_decision', detail: { decision: 'confirm' } }),
      a({ action: 'auto_feedback_decision', detail: { decision: 'confirm' } }),
      a({ action: 'reflection_feedback', detail: { event: { signal: 'explicit' } } }),
    ];
    expect(buildReceiptInbox(audits, NOW).zero_click).toEqual({ auto: 2, explicit: 1, percent: 66.7 });
    expect(buildReceiptInbox([], NOW).zero_click.percent).toBeNull();
  });
});
