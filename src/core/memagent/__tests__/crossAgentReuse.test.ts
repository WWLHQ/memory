// 跨 Agent 复用（首页第 5 张效果证据卡）纯函数用例。
// 口径：记忆产生者 created_by_agent ≠ 本次召回调用方 detail.client 的命中次数；
// 两端缺任一即跳过（不补 0、不编造），名字 trim + 小写归一后再比较。
import { describe, expect, test } from 'vitest';
import { computeCrossAgentReuse } from '../onboardGains.ts';
import type { AuditRecord, Memory } from '../types.ts';

function mem(mem_id: string, created_by_agent?: string): Memory {
  return { mem_id, project_id: 'P1', created_by_agent } as unknown as Memory;
}

function recall(consumer: string | undefined, mems: string[], agent?: string): AuditRecord {
  const detail: Record<string, unknown> = { mems };
  if (consumer !== undefined) detail.client = consumer;
  return {
    request_id: `req_${Math.random().toString(36).slice(2, 8)}`,
    action: 'recall',
    ts: 1,
    detail,
    agent,
  } as unknown as AuditRecord;
}

describe('computeCrossAgentReuse（跨 Agent 复用卡口径）', () => {
  test('A 写、B 用 → 计入跨 Agent 复用，并统计两端 Agent 数', () => {
    const r = computeCrossAgentReuse(
      [recall('agent-b', ['m1', 'm2'])],
      [mem('m1', 'agent-a'), mem('m2', 'agent-a')],
    );
    expect(r.count).toBe(2);
    expect(r.sampled).toBe(2);
    expect(r.producers).toBe(1);
    expect(r.consumers).toBe(1);
  });

  test('同一 Agent 自己写自己用 → 采样有值但不计入跨 Agent', () => {
    const r = computeCrossAgentReuse([recall('agent-a', ['m1'])], [mem('m1', 'agent-a')]);
    expect(r).toEqual({ count: 0, sampled: 1, producers: 1, consumers: 1 });
  });

  test('大小写 / 前后空格不同仍视为同一 Agent（trim + 小写归一）', () => {
    const r = computeCrossAgentReuse([recall(' Agent-A ', ['m1'])], [mem('m1', 'agent-a')]);
    expect(r.count).toBe(0);
    expect(r.sampled).toBe(1);
  });

  test('召回审计没记调用方 → 整条跳过，不把它算成跨 Agent', () => {
    const r = computeCrossAgentReuse([recall(undefined, ['m1'])], [mem('m1', 'agent-a')]);
    expect(r).toEqual({ count: 0, sampled: 0, producers: 0, consumers: 0 });
  });

  test('命中不在记忆表 / 记忆没写来源 Agent → 跳过（卡片如实「未取数」）', () => {
    const r = computeCrossAgentReuse([recall('agent-b', ['ghost', 'm2'])], [mem('m2', undefined)]);
    expect(r).toEqual({ count: 0, sampled: 0, producers: 0, consumers: 0 });
  });

  test('空账本 → 全 0，不抛错也不伪造读数', () => {
    expect(computeCrossAgentReuse([], [])).toEqual({ count: 0, sampled: 0, producers: 0, consumers: 0 });
  });
});
