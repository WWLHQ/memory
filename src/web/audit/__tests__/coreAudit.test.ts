// 审计页真实账本映射测试：动作/对象/耗时/Agent/来源/结果只取真实字段，缺值不补默认。
import { describe, it, expect, beforeEach } from 'vitest';
import { resetKernelForTests, getKernelStorage } from '../../kernel.ts';
import { coreLoadAudit } from '../coreAudit.ts';

async function seed(records: Array<Parameters<ReturnType<typeof getKernelStorage>['appendAudit']>[0]>) {
  const storage = getKernelStorage();
  for (const r of records) await storage.appendAudit(r);
}

describe('coreAudit 真实字段映射', () => {
  beforeEach(() => resetKernelForTests());

  it('cost_ms / latency_ms / total_ms 进入耗时列；source_agent 进入 Agent', async () => {
    await seed([
      {
        request_id: 'req_write', action: 'write', ts: Date.now(),
        detail: { mem_id: 'mem_1', status: 'ok', cost_ms: 147, source_agent: 'workbuddy', source: 'collector' },
      },
      {
        request_id: 'req_recall', action: 'recall', ts: Date.now() + 1,
        detail: { mems: ['mem_2'], latency_ms: 61, result: 'ok' },
      },
      {
        request_id: 'req_timing', action: 'mcp_timing', ts: Date.now() + 2,
        detail: { total_ms: 61799, tool: 'recall_memory' },
      },
    ]);
    const rows = await coreLoadAudit({});
    const write = rows.find((r) => r.request_id === 'req_write')!;
    expect(write.duration_ms).toBe(147);
    expect(write.agent).toBe('workbuddy');
    expect(write.resource_id).toBe('mem_1');
    expect(write.resource_type).toBe('memory');
    expect(write.result).toBe('ok');
    const recall = rows.find((r) => r.request_id === 'req_recall')!;
    expect(recall.duration_ms).toBe(61);
    expect(recall.resource_id).toBe('mem_2');
    const timing = rows.find((r) => r.request_id === 'req_timing')!;
    expect(timing.duration_ms).toBe(61799);
  });

  it('detail.client 进入 Agent（recall/mode_dispatch 的调用方身份），逐行取本行真实字段', async () => {
    await seed([
      {
        request_id: 'req_rc', action: 'recall', ts: Date.now(), form: 'desktop',
        detail: { client: 'workbuddy', source: 'auto', hits: 3 },
      },
      {
        request_id: 'req_hook', action: 'mode_dispatch', ts: Date.now() + 1, form: 'desktop',
        detail: { client: 'codebuddy-recall-hook', source: 'auto', mode: 'minimal' },
      },
    ]);
    const rows = await coreLoadAudit({});
    expect(rows.find((r) => r.request_id === 'req_rc')?.agent).toBe('workbuddy');
    expect(rows.find((r) => r.request_id === 'req_hook')?.agent).toBe('codebuddy-recall-hook');
  });

  it('缺企业/用户/IP/耗时/Token 时留空，不回落当前租户、不补 0、不写 fake memory', async () => {
    await seed([
      {
        request_id: 'req_probe', action: 'agent_probe', ts: Date.now(),
        detail: { avgLatencyMs: 6, connectivityRate: 100 },
      },
    ]);
    const [row] = await coreLoadAudit({ request_id: 'req_probe' });
    expect(row.enterprise_id).toBe('');
    expect(row.user_id).toBe('');
    expect(row.ip_address).toBe('');
    expect(row.resource_type).toBe('agent');
    expect(row.resource_id).toBe('');
    expect(row.duration_ms).toBe(6);
    expect(row.payload_tokens).toBeUndefined();
    expect(row.pipeline_llm_tokens).toBeUndefined();
    expect(row.note).toContain('连通 100%');
  });
});