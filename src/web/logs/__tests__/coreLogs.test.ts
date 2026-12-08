import { describe, it, expect } from 'vitest';
import type { AuditRecord } from '../../../core/memagent/types.ts';
import { toLogEntry } from '../coreLogs.ts';
import { ACTION_LABEL } from '../labels.ts';
import { classifyError } from '../logic.ts';

function rec(action: string, detail: Record<string, unknown>, extra: Partial<AuditRecord> = {}): AuditRecord {
  return {
    request_id: `req_${action}`,
    action,
    ts: Date.parse('2026-12-05T02:30:14.000Z'),
    detail,
    ...extra,
  } as AuditRecord;
}

describe('真实账本映射（无 message/level/form 的历史行）', () => {
  it('detail.error 判 error；缺 form 时从 detail.source 兜底显示采集器；agent 从 detail 取', () => {
    const e = toLogEntry(rec('write', {
      source: 'collector',
      agent: 'workbuddy-projects',
      error: '[E_L0_LOCKED] L0 写密钥未解锁',
      mem_id: 'mem_01TEST',
    }));
    expect(e.level).toBe('error');
    expect(e.form).toBe('collector');
    expect(e.agent).toBe('workbuddy-projects');
    expect(e.message).toContain('E_L0_LOCKED');
    expect(e.message).not.toContain('{"');
    expect(e.extra?.mem_id).toBe('mem_01TEST');
  });

  it('端兜底只认已知 form 取值：未知 source 仍 unknown，绝不伪造；行内 form 优先', () => {
    expect(toLogEntry(rec('write', { source: 'mystery-backend' })).form).toBe('unknown');
    expect(toLogEntry(rec('write', { source: 'collector' })).form).toBe('collector');
    expect(toLogEntry(rec('write', { source: 'collector' }, { form: 'desktop' as AuditRecord['form'] })).form).toBe('desktop');
  });

  it('recall 用 hits/latency 生成人话，不回落 JSON', () => {
    const e = toLogEntry(rec('recall', { hits: 6, latency_ms: 29445, mode: 'fact_first' }));
    expect(e.level).toBe('info');
    expect(e.message).toBe('召回命中 6 条 · 事实优先 · 29445ms');
    expect(e.form).toBe('unknown');
  });

  it('真实动作有中文标签：mcp_call / agent_probe / log_view / schedule_run', () => {
    for (const [action, text] of [
      ['mcp_call', 'MCP 调用'], ['agent_probe', 'Agent 探测'],
      ['log_view', '日志查阅'], ['schedule_run', '定时任务'],
    ] as const) {
      expect(ACTION_LABEL[action]).toBe(text);
    }
    const e = toLogEntry(rec('mcp_call', { tool: 'recall_memory', first_call: true }));
    expect(e.message).toContain('MCP recall_memory');
    expect(e.message).not.toContain('mcp_call');
  });

  it('真实错误码归入 L0 类（旧实现只认 extra.kind 会漏）', () => {
    const e = toLogEntry(rec('write', { error: '[E_L0_LOCKED] L0 写密钥未解锁' }));
    expect(classifyError(e)).toBe('l0_decrypt_fail');
  });

  it('时间保持 ISO，由展示层统一 UTC+08:00', () => {
    const e = toLogEntry(rec('write', { mem_id: 'm1' }));
    expect(e.ts).toBe('2026-12-05T02:30:14.000Z');
  });
});
