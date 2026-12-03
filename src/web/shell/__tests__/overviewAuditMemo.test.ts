// 首页「最近审计」人话摘要：真实动作必须有可读摘要，不能把有 detail 的记录写成「账本无明细字段」。
import { describe, expect, it } from 'vitest';
import { auditMemo } from '../overview.ts';
import type { AuditRecord } from '../../../core/memagent/types.ts';

function rec(action: AuditRecord['action'], detail: Record<string, unknown>): AuditRecord {
  return { request_id: 'req_test', action, ts: 1, detail };
}

describe('首页最近审计摘要', () => {
  it('采集探针/分流/安全/定时/MCP 均按真实 detail 出摘要', () => {
    expect(auditMemo(rec('agent_probe', { connectivityRate: 100, circuit: 'CLOSED', avgLatencyMs: 1 })))
      .toBe('连通 100% · CLOSED · 1ms');
    expect(auditMemo(rec('mode_dispatch', { applied_mode: 'auto', scene: 'task_start' })))
      .toBe('分流 auto · task_start');
    expect(auditMemo(rec('security_change', { op: 'l0_write_unlock_member' })))
      .toBe('L0 写密钥解锁（成员）');
    expect(auditMemo(rec('schedule_run', { task: 'verdict_reminder', status: 'ok', duration_ms: 20 })))
      .toBe('verdict_reminder · ok · 20ms');
    expect(auditMemo(rec('mcp_timing', { gate_ms: 5, tool_ms: 52, total_ms: 58 })))
      .toBe('总 58ms（门禁 5 / 工具 52）');
    expect(auditMemo(rec('mcp_call', { tool: 'recall_memory', first_call: true })))
      .toBe('recall_memory · 首调');
  });

  it('写入区分成功/质量门拦下/分支嫁接；召回带命中与查询', () => {
    expect(auditMemo(rec('write', { dedup: 'new' }))).toBe('入库成功');
    expect(auditMemo(rec('write', { action: 'filtered_l0_to_l1', code: 'narration' })))
      .toBe('质量门拦下 · narration');
    expect(auditMemo(rec('write', { dedup: 'grafted' }))).toBe('入库成功 · 分支嫁接');
    expect(auditMemo(rec('graft', { layer: 'L3' }))).toBe('分支嫁接到已有记忆 · L3');
    expect(auditMemo(rec('recall', { hits: 2, query: '端口约定' }))).toBe('命中 2 · 端口约定');
  });

  it('没有可读字段时才回退「账本无明细字段」，不编造', () => {
    expect(auditMemo(rec('agent_onboard', {}))).toBe('账本无明细字段');
  });
});
