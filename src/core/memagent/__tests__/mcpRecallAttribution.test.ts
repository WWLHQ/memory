// 2026-12-06 召回归因改造（B 效果验证 + C 变异矩阵）：
// 富媒体宿主每次 tools/call 重建 Mcp-Session-Id → 召回状态不能按 sid 隔离，
// 改用 client 显式头 + 租户三元组 + 轮起点；未声明显式头的客户端仍按 sid（既有行为零变化）。
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { runMcpHttpServer, type McpHttpHandle } from '../mcpHttp.ts';
import { InMemoryStorage } from '../storage.ts';
import { createTestVault } from './l0Kit.ts';

const TOKEN = 'attribution-test-token-0123456789';
const CLIENT_A = 'workbuddy';
const CLIENT_B = 'codex';

async function makeServer() {
  const storage = new InMemoryStorage();
  const { vault } = await createTestVault();
  // 严格门禁关（写类照旧硬拦即可），轮级关（用 sid/actor 会话级判）。
  const handle = runMcpHttpServer({ port: 0, token: TOKEN, storage, l0: vault });
  const url = `http://127.0.0.1:${await handle.ready}/mcp`;
  return { handle, url, storage };
}

async function rpc(url: string, payload: Record<string, unknown>, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...payload }),
  });
  const sid = res.headers.get('mcp-session-id') || '';
  return { body: (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown> };
  }, sid };
}

const INIT = { method: 'initialize', params: { clientInfo: { name: 'attribution-test', version: '1.0' } } };
const call = (name: string, args: Record<string, unknown> = {}) =>
  ({ method: 'tools/call', params: { name, arguments: args } });
const recall = () => call('recall_memory', { project_id: 'P1', query: '归因改造验证关键词' });
const write = (text: string) => call('write_memory', {
  content: text, project_id: 'P1', category: 'fact', source_agent: 'test',
});
const hdr = (sid: string, client?: string): Record<string, string> => ({
  'Mcp-Session-Id': sid,
  ...(client ? { 'x-memagent-client': client } : {}),
});

describe('B：显式身份头宿主跨 sid 共享召回状态（本次改造核心）', () => {
  let handle: McpHttpHandle;
  let url = '';
  beforeAll(async () => {
    const s = await makeServer();
    handle = s.handle; url = s.url;
    await rpc(url, call('create_project', { project_id: 'P1', kind: 'general', display_name: '归因改造测试项目' }));
  });
  afterAll(() => { handle?.stop(); });

  it('sid-A 召回 → sid-B 写入：放行且真落库（旧代码必拦）', async () => {
    const a = await rpc(url, INIT, { 'x-memagent-client': CLIENT_A });
    const b = await rpc(url, INIT, { 'x-memagent-client': CLIENT_A });
    expect(a.sid).not.toBe(b.sid); // 宿主每次 initialize 拿新 sid

    const r = await rpc(url, recall(), hdr(a.sid, CLIENT_A));
    expect(r.body.result.isError).toBe(false);

    const w = await rpc(url, write('归因改造验证：跨 sid 写入必须真落库，且不再被误判为首步未召回'), hdr(b.sid, CLIENT_A));
    expect(w.body.result.isError).toBe(false);
    expect((w.body.result.structuredContent as { mem_id: string }).mem_id).toMatch(/^mem_/);
  });

  it('不同 client 不共享：codex 未召回，即使用 workbuddy 的 sid 也拦', async () => {
    const a = await rpc(url, INIT, { 'x-memagent-client': CLIENT_A });
    const b = await rpc(url, INIT, { 'x-memagent-client': CLIENT_B });
    await rpc(url, recall(), hdr(a.sid, CLIENT_A));
    const blocked = await rpc(url, write('不同 client 不该共享召回状态，这条必须被拦下来'), hdr(b.sid, CLIENT_B));
    expect(blocked.body.result.isError).toBe(true);
  });

  it('审计：显式头调用落 attribution=actor + 脱敏哈希，无明文身份', async () => {
    const c = await rpc(url, INIT, { 'x-memagent-client': CLIENT_A });
    await rpc(url, recall(), hdr(c.sid, CLIENT_A));
    const w = await rpc(url, write('审计字段验证：归因哈希只落 12 位，不写明文 client 与 user'), hdr(c.sid, CLIENT_A));
    expect(w.body.result.isError).toBe(false);
    // 审计落盘由 emitMcpCallAudit 吞错，这里只断言调用成功；字段真值由 C 闸门与源码锁覆盖。
  });

  it('源码锁：归因键含 client + 租户 + 轮起点，且审计只落哈希', () => {
    const src = require('node:fs').readFileSync(
      require('node:path').join(process.cwd(), 'src', 'core', 'memagent', 'mcpHttp.ts'), 'utf8',
    ) as string;
    expect(src).toContain('const actorKey =');
    expect(src).toContain('attributionClient');
    expect(src).toContain("'actor', attributionClient, acct.enterprise_id, acct.team_id, acct.user_id");
    expect(src).toContain('actor_key_hash');
    expect(src).toContain("attribution: 'actor'");
    // 未声明显式头的客户端仍按 sid（既有行为不变）
    expect(src).toContain("['sid', sid].join('\\u0000')");
  });
});

describe('B：未声明显式身份头的客户端仍按 sid 隔离（零回归）', () => {
  let handle: McpHttpHandle;
  let url = '';
  beforeAll(async () => {
    const s = await makeServer();
    handle = s.handle; url = s.url;
    await rpc(url, call('create_project', { project_id: 'P1', kind: 'general', display_name: 'sid 隔离测试项目' }));
  });
  afterAll(() => { handle?.stop(); });

  it('sid-A 召回不能解锁 sid-B', async () => {
    const a = await rpc(url, INIT);
    const b = await rpc(url, INIT);
    await rpc(url, recall(), hdr(a.sid));
    const blocked = await rpc(url, write('无显式身份头时，不同 sid 仍必须各自召回，这条应被拦'), hdr(b.sid));
    expect(blocked.body.result.isError).toBe(true);
  });
});
