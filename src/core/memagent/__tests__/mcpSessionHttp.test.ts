// Phase 2 接线验收：HTTP 8204 上四个会话工具真的可调；handoff_context 可作为首步召回等价入口并解锁后续写工具。
// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMcpHttpServer, type McpHttpHandle } from '../mcpHttp.ts';
import { SqliteStorage } from '../sqliteStorage.ts';
import { SessionStore } from '../sessionStore.ts';
import type { SessionTurnInput } from '../sessionTypes.ts';

const TOKEN = 'mcp-session-http-token-0123456789abcdef0123456789';

let dir = '';
let storage: SqliteStorage;
let store: SessionStore;
let handle: McpHttpHandle;
let sid = '';
let port = 0;

function turn(seq: number, role: 'user' | 'assistant', content: string): SessionTurnInput {
  return {
    session_key: 'http-key',
    project_id: 'P1',
    source_agent: 'codex',
    source_locator: 'http.jsonl',
    owner_user_id: 'u1',
    team_id: 't1',
    enterprise_id: 'e1',
    visibility: 'private',
    seq,
    role,
    content,
    ts: 1_800_000_000_000 + seq,
  };
}

async function rpc(method: string, params: Record<string, unknown> = {}, useSid = true): Promise<Record<string, unknown>> {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
      ...(useSid && sid ? { 'Mcp-Session-Id': sid } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return await res.json() as Record<string, unknown>;
}

beforeAll(async () => {
  dir = join(tmpdir(), `memagent-session-http-${randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  storage = new SqliteStorage(join(dir, 'test.sqlite.db'));
  store = new SessionStore(storage.getSessionDb(), { now: () => 1_800_000_000_100 });
  store.appendTurns([
    turn(0, 'user', '项目：跨 Agent 会话共享。已定：复用现有记忆层，不新建第二个库。'),
    turn(1, 'assistant', '下一步：实现 handoff_context。关键文件 src/core/memagent/sessionHandoff.ts'),
  ]);
  handle = runMcpHttpServer({ port: 0, token: TOKEN, storage, sessionStore: store, maxBodyBytes: 256 * 1024 });
  // ready 返回实际端口（port:0 由系统分配），后续请求统一用它。
  port = await handle.ready;
});

afterAll(() => {
  handle?.stop();
  try { storage?.close(); } catch { /* ignore */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('MCP HTTP 会话工具接线（Phase 2）', () => {
  it('tools/list 含 5 个会话工具；handoff_context 可作为首步调用并解锁 share_session', async () => {
    const init = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    sid = String(init.headers.get('mcp-session-id') ?? '');
    expect(sid).not.toBe('');

    const list = await rpc('tools/list');
    const names = (list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([
      'list_sessions', 'get_session', 'handoff_context', 'share_session', 'forget_session',
    ]));

    // 未先 recall，直接 handoff_context：必须放行（召回等价入口）
    const handoff = await rpc('tools/call', {
      name: 'handoff_context', arguments: { project_id: 'P1', target_agent: 'agent-b' },
    });
    const h = handoff.result as { isError: boolean; structuredContent: { pack_id: string; sessions: unknown[] } };
    expect(h.isError).toBe(false);
    expect(h.structuredContent.pack_id).toMatch(/^pack_/);
    expect(h.structuredContent.sessions.length).toBeGreaterThan(0);

    // handoff 成功后应解锁写工具 share_session
    const share = await rpc('tools/call', {
      name: 'share_session', arguments: { session_id: (h.structuredContent.sessions[0] as { session_id: string }).session_id, pinned: true },
    });
    const s = share.result as { isError: boolean; structuredContent: { ok: boolean; pinned: boolean } };
    expect(s.isError).toBe(false);
    expect(s.structuredContent.ok).toBe(true);
    expect(s.structuredContent.pinned).toBe(true);

    const got = await rpc('tools/call', {
      name: 'get_session',
      arguments: { session_id: (h.structuredContent.sessions[0] as { session_id: string }).session_id },
    });
    const g = got.result as { isError: boolean; structuredContent: { summary: { goal: string }; warnings: string[]; turns: unknown[] } };
    expect(g.isError).toBe(false);
    expect(g.structuredContent.summary.goal).toContain('跨 Agent');
    expect(g.structuredContent.turns.length).toBeGreaterThan(0);

    const listed = await rpc('tools/call', { name: 'list_sessions', arguments: { project_id: 'P1' } });
    const l = listed.result as { isError: boolean; structuredContent: { ok: boolean; items: unknown[] } };
    expect(l.isError).toBe(false);
    expect(l.structuredContent.ok).toBe(true);
    expect(l.structuredContent.items.length).toBeGreaterThan(0);
  });
});