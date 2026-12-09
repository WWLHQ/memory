import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { runReflectTool } from '../mcpReflectTool.ts';
import { MCP_TOOLS } from '../mcpSchema.ts';
import { runMcpHttpServer } from '../mcpHttp.ts';
import { DEFAULT_MCP_ACCOUNT } from '../mcpAuth.ts';
import type { MemAgent } from '../types.ts';
import { FakeReflectionProvider, reflectMemoryRow } from './reflectionFixtures.ts';

const output = JSON.stringify({
  answer: '本地优先',
  conclusions: [{ text: '本地存储', support: { kind: 'single_source', method: 'evidence_coverage_v1', evidence_count: 1, contradiction_count: 0, calibrated_probability: null }, evidence_refs: ['E1'] }],
  uncertainties: [], conflicts: [],
});

function agent(row = reflectMemoryRow()): MemAgent {
  return {
    recall: async () => ({
      hits: [{ mem_id: row.mem_id, content: row.content, layer: row.layer, decay_class: row.decay_class, pinned: false, locked: false, score: 0.9, evidence_ref: 'src:test' }],
      payload_tokens: 1, pipeline_llm_tokens: 0, budget: { soft: 1500, warn: 2000, hard: 3000, status: 'ok' },
      mode: 'auto', hit_keywords: [], secondary_mode_hint: null, dispatch: null, request_id: 'r1', scanned_memories: 1,
      background: { items: [], tokens: 0, candidates: 0 },
      savings: { corpus_tokens: 1, payload_tokens: 1, background_tokens: 0, injected_tokens: 1, budget_trimmed_tokens: 0, saved_tokens: 0 },
    }),
  } as unknown as MemAgent;
}

describe('R3 reflect_memory MCP 编排', () => {
  it('tools/list 注册 reflect_memory，且要求先过 Recall 门禁', () => {
    const tool = MCP_TOOLS.find((item) => item.name === 'reflect_memory');
    expect(tool).toBeDefined();
    expect(tool!.inputSchema.required).toEqual(['query']);
    expect(tool!.description).toContain('只读');
  });

  it('成功结果不伪装成召回回显，project_id 与审计真实', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    const out = await runReflectTool(agent(), storage, { query: '如何存储', project_id: 'P1' }, {
      provider: () => new FakeReflectionProvider([output]),
      client: 'workbuddy/1.4.2',
    }, DEFAULT_MCP_ACCOUNT);
    expect(out.payload).toMatchObject({ ok: true, project_id: 'P1', resolved_from: 'explicit' });
    expect(out.payload).not.toHaveProperty('display');
    const audits = await storage.queryAudit({ action: 'reflect' });
    expect(audits.length).toBe(1);
    // 2026-12-06：调用方落 reflect 审计，供页面「客户端」列显示（不传则不写该字段）
    expect((audits[0].detail as Record<string, unknown>).client).toBe('workbuddy/1.4.2');
    // S0-1：租户/用户归属写顶层，供 tenant fail-closed 读侧使用
    expect(audits[0]).toMatchObject({ user_id: DEFAULT_MCP_ACCOUNT.user_id, team_id: DEFAULT_MCP_ACCOUNT.team_id, enterprise_id: DEFAULT_MCP_ACCOUNT.enterprise_id });
  });

  it('S0-1：参数解析失败也写 INVALID_ARGUMENT 审计', async () => {
    const storage = new InMemoryStorage();
    await expect(runReflectTool(agent(), storage, { query: '', project_id: 'P1' }, { provider: () => null }))
      .rejects.toBeInstanceOf(Error);
    const audits = await storage.queryAudit({ action: 'reflect' });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      user_id: DEFAULT_MCP_ACCOUNT.user_id,
      detail: { ok: false, code: 'INVALID_ARGUMENT', phase: 'parse' },
    });
  });

  it('无真实模型明确报错，不返回模板答案', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await expect(runReflectTool(agent(), storage, { query: '如何存储', project_id: 'P1' }, { provider: () => null }))
      .rejects.toMatchObject({ code: 'LLM_UNAVAILABLE' });
  });

  it('HTTP 端到端：严格门禁先 Recall 再 Reflect，成功结果不带 display 卡片', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    const token = 'reflect-http-token-0123456789abcdef0123456789abcdef';
    const handle = runMcpHttpServer({
      port: 0, token, storage, strictRecallGate: true,
      reflectionProvider: () => new FakeReflectionProvider([output]),
    });
    try {
      const port = await handle.ready;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const init = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      });
      const sid = init.headers.get('mcp-session-id');
      expect(sid).toBeTruthy();
      const sessionHeaders = { ...headers, 'Mcp-Session-Id': sid! };
      const call = (name: string, args: Record<string, unknown>) => fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST', headers: sessionHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }),
      }).then((r) => r.json());
      const blocked = await call('reflect_memory', { query: '项目如何存储', project_id: 'P1' });
      expect(blocked.result.isError).toBe(true);
      await call('recall_memory', { query: '项目如何存储', project_id: 'P1' });
      const result = await call('reflect_memory', { query: '项目如何存储', project_id: 'P1' });
      expect(result.result.isError).not.toBe(true);
      expect(result.result.structuredContent.ok).toBe(true);
      expect(result.result.structuredContent).not.toHaveProperty('display');
    } finally {
      handle.stop();
    }
  });

  it('HTTP 反馈事件：重复点击幂等，不改 trust/版本/强化数，也不污染 display', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    const token = 'feedback-event-http-token-0123456789abcdef';
    const handle = runMcpHttpServer({ port: 0, token, storage, strictRecallGate: true });
    try {
      const port = await handle.ready;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const call = (id: number, name: string, args: Record<string, unknown>) => fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST', headers,
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
      }).then((r) => r.json());
      const recall = await call(1, 'recall_memory', { query: '项目如何存储', project_id: 'P1' });
      const recallId = recall.result.structuredContent.request_id as string;
      const before = await storage.getMemory('m1');
      const args = { recall_id: recallId, mem_id: 'm1', verdict: 'reject', event_mode: true, source: 'recall_card' };
      const first = (await call(2, 'feedback', args)).result;
      const second = (await call(3, 'feedback', args)).result;
      expect(first.structuredContent).toMatchObject({ ok: true, event_status: 'accepted', trust_delta: 0 });
      expect(second.structuredContent).toMatchObject({ ok: true, event_status: 'duplicate', trust_delta: 0 });
      expect(second.structuredContent.event_id).toBe(first.structuredContent.event_id);
      expect(await storage.getMemory('m1')).toEqual(before);
      expect(first).not.toHaveProperty('display');
      expect(first.structuredContent).not.toHaveProperty('display');
      expect(await storage.queryAudit({ action: 'reflection_feedback' })).toHaveLength(1);
    } finally {
      handle.stop();
    }
  });

  it('general 池未授权项目不再被拦，但没有通过校验的证据就如实 NO_EVIDENCE', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await expect(runReflectTool(agent(), storage, { query: 'q', project_id: 'P_OTHER' }, {
      provider: () => new FakeReflectionProvider([output]),
    }, { ...DEFAULT_MCP_ACCOUNT, scope_project_ids: ['P1'] })).rejects.toMatchObject({ code: 'NO_EVIDENCE' });
  });

  it('他人私有池仍被作用域拦在 Recall 之前', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    await storage.putMemory(reflectMemoryRow({ mem_id: 'm9', project_id: 'P-u2', content: 'u2 私有池内容一' }));
    await storage.putMemory(reflectMemoryRow({ mem_id: 'm10', project_id: 'P-u2', content: 'u2 私有池内容二' }));
    await expect(runReflectTool(agent(), storage, { query: 'q', project_id: 'P-u2' }, {
      provider: () => new FakeReflectionProvider([output]),
    }, { ...DEFAULT_MCP_ACCOUNT, is_admin: false, user_id: 'u1', scope_project_ids: ['P1'] })).rejects.toMatchObject({ message: expect.stringContaining('作用域不含') });
  });

  it('2026-12-09：general 池（P1）不再被成员 scope 拦死——反思页可跑', async () => {
    // 本机成员账号 scope 只有 P-shared / P-<自己>，旧判据让反思页永远报「作用域不含项目 P1」
    const storage = new InMemoryStorage();
    await storage.putMemory(reflectMemoryRow());
    const r = await runReflectTool(agent(), storage, { query: 'q' }, {
      provider: () => new FakeReflectionProvider([output]),
    }, { ...DEFAULT_MCP_ACCOUNT, scope_project_ids: ['P-shared'] }) as { payload: { answer?: string } };
    expect(r.payload.answer).toBeTruthy();
  });
});
