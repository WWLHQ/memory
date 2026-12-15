// E0 · ERP-1 端到端（HTTP 8204）：能力声明头判档 → 召回回执下发 → 回执 POST 消费 → 幂等。
// 断言全部打在真实 HTTP 与真实审计上；UI/客户端零改动即可回传（机器对机器，Bearer 令牌）。
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { runMcpHttpServer, type McpHttpHandle } from '../mcpHttp.ts';
import { InMemoryStorage } from '../storage.ts';
import { createTestVault } from './l0Kit.ts';

const TOKEN = 'echo-receipt-test-token-0123456789';

type ToolBody = {
  result: {
    isError?: boolean;
    content: Array<{ text: string }>;
    structuredContent?: Record<string, unknown>;
  };
};

async function makeServer() {
  const storage = new InMemoryStorage();
  const { vault } = await createTestVault();
  const handle = runMcpHttpServer({ port: 0, token: TOKEN, storage, l0: vault });
  const port = await handle.ready;
  return { handle, storage, url: `http://127.0.0.1:${port}/mcp`, base: `http://127.0.0.1:${port}` };
}

async function rpc(url: string, payload: Record<string, unknown>, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...payload }),
  });
  return { body: (await res.json()) as ToolBody, sid: res.headers.get('mcp-session-id') || '' };
}

const INIT = { method: 'initialize', params: { clientInfo: { name: 'echo-receipt-test', version: '1.0' } } };
const call = (name: string, args: Record<string, unknown> = {}) => ({ method: 'tools/call', params: { name, arguments: args } });

describe('E0：回执签发与消费（真实 HTTP + 真实审计）', () => {
  let handle: McpHttpHandle;
  let url = '';
  let base = '';
  let storage: InMemoryStorage;
  let sid = '';

  beforeAll(async () => {
    const s = await makeServer();
    handle = s.handle; url = s.url; base = s.base; storage = s.storage;
    const init = await rpc(url, INIT, { 'x-memagent-client': 'echo-cap-client', 'x-memagent-capabilities': 'fold' });
    sid = init.sid;
  });
  afterAll(() => { handle?.stop(); });

  it('未 declare 的客户端声明 fold → 判档 bubble-details；回执随 display 下发', async () => {
    const r = await rpc(url, call('recall_memory', { project_id: 'P1', query: '回执协议首次召回' }),
      { 'Mcp-Session-Id': sid, 'x-memagent-client': 'echo-cap-client', 'x-memagent-capabilities': 'fold' });
    expect(r.body.result.isError).toBe(false);
    const sc = r.body.result.structuredContent as {
      display: { mode: string; receipt: { receipt_id: string; signal_policy: string } | null };
    };
    expect(sc.display.mode).toBe('bubble-details');
    expect(sc.display.receipt?.receipt_id).toMatch(/^rcp_[0-9a-f]{32}$/);
    expect(sc.display.receipt?.signal_policy).toBe('silent'); // 零命中 → silent
  });

  it('召回 → 写入 → 再召回：命中回执可被 POST 消费，重复上报幂等', async () => {
    const w = await rpc(url, call('write_memory', {
      content: '回执协议验证：这条记忆用于确认 cited 序号能映射回 mem_id',
      project_id: 'P1', category: 'fact', source_agent: 'test',
    }), { 'Mcp-Session-Id': sid, 'x-memagent-client': 'echo-cap-client', 'x-memagent-capabilities': 'fold' });
    expect(w.body.result.isError).toBe(false);

    const r = await rpc(url, call('recall_memory', { project_id: 'P1', query: '回执协议验证 cited 序号映射' }),
      { 'Mcp-Session-Id': sid, 'x-memagent-client': 'echo-cap-client', 'x-memagent-capabilities': 'fold' });
    expect(r.body.result.isError).toBe(false);
    const sc = r.body.result.structuredContent as {
      request_id: string;
      display: { receipt: { receipt_id: string; signal_policy: string } | null };
    };
    expect(sc.display.receipt).not.toBeNull();
    const receipt = sc.display.receipt!;
    expect(receipt.signal_policy).toBe('auto');

    const post = async (body: unknown, token = TOKEN) => {
      const res = await fetch(`${base}/recall/${sc.request_id}/receipt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    const first = await post({
      receipt_id: receipt.receipt_id, kind: 'cited', cited: [1],
      payload: { answer_hash: 'e'.repeat(32) }, answer: '这段回答正文不得进审计',
    });
    expect(first.status).toBe(200);
    expect(first.json.status).toBe('accepted');
    const audits = await storage.queryAudit({ action: 'echo_receipt' });
    expect(audits.length).toBe(1);
    expect(JSON.stringify(audits[0].detail)).not.toContain('这段回答正文');

    const again = await post({
      receipt_id: receipt.receipt_id, kind: 'cited', cited: [1],
      payload: { answer_hash: 'e'.repeat(32) },
    });
    expect(again.status).toBe(200);
    expect(again.json.status).toBe('duplicate');
    expect((await storage.queryAudit({ action: 'echo_receipt' })).length).toBe(1);
  });

  it('令牌缺失/错误 → 401，零写入', async () => {
    const before = (await storage.queryAudit({ action: 'echo_receipt' })).length;
    const res = await fetch(`${base}/recall/01JABCDEFGHJKMNPQRSTVWXYZ0/receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
      body: JSON.stringify({ receipt_id: 'rcp_' + 'f'.repeat(32), kind: 'cited' }),
    });
    expect(res.status).toBe(401);
    expect((await storage.queryAudit({ action: 'echo_receipt' })).length).toBe(before);
  });

  it('未声明的普通客户端：档位保持 compact（ACP-2），回执照常签发（shadow）', async () => {
    const plain = await rpc(url, INIT, { 'x-memagent-client': 'codex' });
    const r = await rpc(url, call('recall_memory', { project_id: 'P1', query: '回执协议验证' }),
      { 'Mcp-Session-Id': plain.sid, 'x-memagent-client': 'codex' });
    const sc = r.body.result.structuredContent as { display: { mode: string; receipt: unknown } };
    expect(sc.display.mode).toBe('markdown-compact');
    expect(sc.display.receipt).not.toBeNull();
  });

  it('回执头注入（桥接 S9）：后续 tools/call 只计一次 turn_continued', async () => {
    const r = await rpc(url, call('recall_memory', { project_id: 'P1', query: '回执头注入验证' }),
      { 'Mcp-Session-Id': sid, 'x-memagent-client': 'echo-cap-client', 'x-memagent-capabilities': 'fold' });
    const sc = r.body.result.structuredContent as {
      request_id: string; display: { receipt: { receipt_id: string } | null };
    };
    const rid = sc.display.receipt!.receipt_id;
    for (let i = 0; i < 2; i += 1) {
      await rpc(url, call('list_projects', {}), {
        'Mcp-Session-Id': sid, 'x-memagent-client': 'echo-cap-client',
        'x-memagent-receipt': rid, 'x-memagent-recall': sc.request_id,
        'x-memagent-turn': String(i + 2),
      });
    }
    await new Promise((r2) => setTimeout(r2, 50));
    const rows = (await storage.queryAudit({ action: 'echo_receipt' }))
      .filter((a) => (a.detail as { kind?: string }).kind === 'turn_continued');
    expect(rows.length).toBe(1);
  });
});
