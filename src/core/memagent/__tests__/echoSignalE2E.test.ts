// E1 · 信号 v2 端到端（真实 HTTP 8204 + 真实审计）：
// 召回签发回执 → 宿主把「用户纠正」POST 回 /recall/:id/receipt → 自动裁决引擎（真账本）消费 → S10 候选。
// 断言打到真实 echo_receipt 审计与 auto_feedback_decision 审计，不 mock 引擎。
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { runMcpHttpServer, type McpHttpHandle } from '../mcpHttp.ts';
import { InMemoryStorage } from '../storage.ts';
import { createTestVault } from './l0Kit.ts';
import { runAutoFeedbackPolicy } from '../autoFeedback.ts';

const TOKEN = 'echo-signal-test-token-0123456789';

type ToolBody = {
  result: {
    isError?: boolean;
    content: Array<{ text: string }>;
    structuredContent?: Record<string, unknown>;
  };
};

async function rpc(url: string, payload: Record<string, unknown>, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...payload }),
  });
  return { body: (await res.json()) as ToolBody, sid: res.headers.get('mcp-session-id') || '' };
}

const INIT = { method: 'initialize', params: { clientInfo: { name: 'echo-signal-test', version: '1.0' } } };
const call = (name: string, args: Record<string, unknown> = {}) => ({ method: 'tools/call', params: { name, arguments: args } });

describe('E1：回执 → 信号 v2（真实 HTTP + 真实账本）', () => {
  let handle: McpHttpHandle;
  let url = '';
  let base = '';
  let storage: InMemoryStorage;
  let sid = '';
  let memId = '';

  beforeAll(async () => {
    storage = new InMemoryStorage();
    const { vault } = await createTestVault();
    handle = runMcpHttpServer({ port: 0, token: TOKEN, storage, l0: vault });
    const port = await handle.ready;
    url = `http://127.0.0.1:${port}/mcp`;
    base = `http://127.0.0.1:${port}`;
    const init = await rpc(url, INIT, { 'x-memagent-client': 'e1-signal-client' });
    sid = init.sid;
    // 会话门禁：先召回一次解锁写工具（空账本召回零命中，属预期）
    const gate = await rpc(url, call('recall_memory', { project_id: 'P1', query: 'E1 门禁解锁' }),
      { 'Mcp-Session-Id': sid, 'x-memagent-client': 'e1-signal-client' });
    expect(gate.body.result.isError).toBe(false);
    const w = await rpc(url, call('write_memory', {
      content: 'E1 信号验证：纠正回执必须归因到本次命中的具体条目',
      project_id: 'P1', category: 'fact', source_agent: 'test',
    }), { 'Mcp-Session-Id': sid, 'x-memagent-client': 'e1-signal-client' });
    expect(w.body.result.isError).toBe(false);
  });
  afterAll(() => { handle?.stop(); });

  it('纠正回执 cited 归因 → S10 强负 → 生命周期候选（重复上报不重复计分）', async () => {
    const r = await rpc(url, call('recall_memory', { project_id: 'P1', query: 'E1 信号验证 纠正回执归因' }),
      { 'Mcp-Session-Id': sid, 'x-memagent-client': 'e1-signal-client' });
    expect(r.body.result.isError).toBe(false);
    const sc = r.body.result.structuredContent as {
      request_id: string;
      hits: Array<{ mem_id: string }>;
      display: { receipt: { receipt_id: string } | null };
    };
    expect(sc.hits.length).toBeGreaterThan(0);
    memId = sc.hits[0].mem_id;
    const receipt = sc.display.receipt!;
    expect(receipt?.receipt_id).toMatch(/^rcp_[0-9a-f]{32}$/);

    const post = async (body: unknown) => {
      const res = await fetch(`${base}/recall/${sc.request_id}/receipt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    const first = await post({
      receipt_id: receipt.receipt_id, recall_id: sc.request_id, kind: 'correction', cited: [1],
    });
    expect(first.status).toBe(200);
    expect(first.json.status).toBe('accepted');

    const out = await runAutoFeedbackPolicy(storage, { mode: 'active', actor: 'u1', now: Date.now(), force: true });
    expect(out.candidate).toBeGreaterThanOrEqual(1);
    const decisions = await storage.queryAudit({ action: 'auto_feedback_decision' });
    const row = decisions.find((a) => (a.detail as { mem_id?: string }).mem_id === memId);
    expect(row?.request_id).toBe(sc.request_id);
    expect((row?.detail as { decision?: string; signals?: Record<string, { count: number }> })).toMatchObject({
      decision: 'candidate',
      signals: { S10: { count: 1 } },
    });

    // 重复上报：幂等（duplicate）→ 不产生第二条回执，也不重复计分
    const again = await post({
      receipt_id: receipt.receipt_id, recall_id: sc.request_id, kind: 'correction', cited: [1],
    });
    expect(again.json.status).toBe('duplicate');
    const receipts = (await storage.queryAudit({ action: 'echo_receipt' }))
      .filter((a) => (a.detail as { kind?: string }).kind === 'correction');
    expect(receipts).toHaveLength(1);
    const out2 = await runAutoFeedbackPolicy(storage, { mode: 'active', actor: 'u1', now: Date.now() + 1000, force: true });
    expect(out2.candidate).toBe(0);
    expect(await storage.queryAudit({ action: 'auto_feedback_decision' })).toHaveLength(decisions.length);
  });
});
