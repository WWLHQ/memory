// E6 收尾 · 审计广播载荷：只广播白名单动作、只带最小字段（不含 detail/正文）。
import { describe, expect, it } from 'vitest';
import { AUDIT_TICK_ACTIONS, broadcastAuditTick, buildAuditTickPayload } from '../auditTick.ts';

const NOW = 1_800_000_000_000;

describe('E6 · buildAuditTickPayload', () => {
  it('9 类关注动作全部放行，返回最小载荷', () => {
    expect(AUDIT_TICK_ACTIONS).toHaveLength(9);
    for (const action of AUDIT_TICK_ACTIONS) {
      const p = buildAuditTickPayload({ action, request_id: 'req_1', ts: NOW }, NOW);
      expect(p).toEqual({ action, request_id: 'req_1', ts: NOW });
      // 不带 detail / 正文：载荷键只有三个
      expect(Object.keys(p!).sort()).toEqual(['action', 'request_id', 'ts']);
    }
  });

  it('非关注动作 → null（不刷屏、不泄隐私）', () => {
    expect(buildAuditTickPayload({ action: 'memory_op', request_id: 'x', ts: NOW }, NOW)).toBeNull();
    expect(buildAuditTickPayload({ action: 'login', ts: NOW }, NOW)).toBeNull();
  });

  it('缺 request_id/ts 时给安全缺省（空串 / now），不抛错', () => {
    expect(buildAuditTickPayload({ action: 'recall' }, NOW)).toEqual({ action: 'recall', request_id: '', ts: NOW });
  });
});

describe('E6 · broadcastAuditTick', () => {
  it('广播给所有窗口；单个窗口抛错不影响其它窗口', () => {
    const got: Array<{ channel: string; payload: unknown }> = [];
    let calls = 0;
    const ok = broadcastAuditTick({ action: 'recall', request_id: 'req_9', ts: NOW }, [
      { send: (channel, payload) => { calls += 1; got.push({ channel, payload }); } },
      { send: () => { throw new Error('window destroyed'); } },
      { send: (channel, payload) => { calls += 1; got.push({ channel, payload }); } },
    ], 'storage:audit-tick', NOW);
    expect(ok).toBe(true);
    expect(calls).toBe(2);
    expect(got.every((x) => x.channel === 'storage:audit-tick')).toBe(true);
    expect(got[0].payload).toEqual({ action: 'recall', request_id: 'req_9', ts: NOW });
  });

  it('非白名单动作 → 不广播（返回 false）', () => {
    let calls = 0;
    const ok = broadcastAuditTick({ action: 'memory_op' }, [
      { send: () => { calls += 1; } },
    ], 'storage:audit-tick', NOW);
    expect(ok).toBe(false);
    expect(calls).toBe(0);
  });
});
