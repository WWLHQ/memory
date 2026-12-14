// @vitest-environment node
// P4 宿主层装配回归锁：safeStorage 加密器 / MCP Streamable HTTP / OAuth 全链路。
import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import {
  SAFE_STORAGE_CIPHER_ID, cipherAvailability, createSafeStorageCipher, type SafeStorageLike,
} from '../notionCipher.ts';
import {
  NotionMcpHttpClient, classifyHttpStatus, parseSseMessages, unwrapToolResult,
} from '../notionMcpClient.ts';
import {
  buildAuthorizeUrl, buildTokenExchange, completeAuthorization, makeState, parseTokenResponse,
  pkcePair, startLoopbackServer, verifyCallback,
} from '../notionOAuth.ts';
import { loadEnvelope, REFUSING_CIPHER } from '../../core/memagent/knowledge/notionAuth.ts';
import type { TokenCipher } from '../../core/memagent/knowledge/notionAuth.ts';

const NOW = Date.parse('2026-12-14T20:00:00+08:00');

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'kb-notion-host-'));
}

/** 假 safeStorage：可逆异或，够验证「密文落盘 + 可解回」；不冒充真实密钥环 */
function fakeSafe(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (s: string) => Buffer.from(s.split('').map((c) => String.fromCharCode(c.charCodeAt(0) ^ 0x5a)).join(''), 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8').split('').map((c) => String.fromCharCode(c.charCodeAt(0) ^ 0x5a)).join(''),
  };
}

function fakeCipher(): TokenCipher {
  return {
    encrypt: (p) => ({ ciphertext: `enc:${Buffer.from(p, 'utf8').toString('base64')}`, cipher: 'test/v1' }),
    decrypt: (c, cipher) => {
      if (cipher !== 'test/v1' || !c.startsWith('enc:')) throw new Error('bad');
      return Buffer.from(c.slice(4), 'base64').toString('utf8');
    },
  };
}

// ------------------------------------------------------------ safeStorage 加密器

describe('safeStorage 加密器：能加密才落 token，否则 fail-closed', () => {
  it('可用时往返一致，密文带 base64 与固定 cipher 标识', () => {
    const cipher = createSafeStorageCipher(fakeSafe(true));
    const sealed = cipher.encrypt('secret-token-value');
    expect(sealed.cipher).toBe(SAFE_STORAGE_CIPHER_ID);
    expect(sealed.ciphertext).not.toContain('secret-token-value');
    expect(cipher.decrypt(sealed.ciphertext, sealed.cipher)).toBe('secret-token-value');
  });

  it('不可用/未注入时返回拒绝型加密器（写 token 直接抛错，不落明文）', () => {
    expect(createSafeStorageCipher(null)).toBe(REFUSING_CIPHER);
    expect(createSafeStorageCipher(undefined)).toBe(REFUSING_CIPHER);
    expect(createSafeStorageCipher(fakeSafe(false))).toBe(REFUSING_CIPHER);
    expect(() => createSafeStorageCipher(fakeSafe(false)).encrypt('x')).toThrow(/未装配 safeStorage/);
  });

  it('探活给出可读原因，UI 据此提前禁用授权按钮', () => {
    expect(cipherAvailability(fakeSafe(true))).toEqual({ ok: true });
    expect(cipherAvailability(null).ok).toBe(false);
    expect(cipherAvailability(null).reason).toContain('主进程');
    expect(cipherAvailability(fakeSafe(false)).reason).toContain('密钥环');
    const throwing: SafeStorageLike = {
      isEncryptionAvailable: () => { throw new Error('boom'); },
      encryptString: () => Buffer.alloc(0),
      decryptString: () => '',
    };
    expect(cipherAvailability(throwing).ok).toBe(false);
  });

  it('解密失败按「需重新授权」报错，不返回半截明文', () => {
    const cipher = createSafeStorageCipher(fakeSafe(true));
    expect(() => cipher.decrypt('not-base64-ciphertext', SAFE_STORAGE_CIPHER_ID)).not.toThrow();
    const broken: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: () => Buffer.from('abc'),
      decryptString: () => { throw new Error('keyring mismatch'); },
    };
    expect(() => createSafeStorageCipher(broken).decrypt('YWJj', SAFE_STORAGE_CIPHER_ID)).toThrow(/重新授权/);
  });
});

// ------------------------------------------------------------ MCP 客户端

describe('MCP Streamable HTTP 客户端', () => {
  it('状态码映射：401/403 权限、429 限流、5xx 服务端、4xx 其它', () => {
    expect(classifyHttpStatus(200)).toBeNull();
    expect(classifyHttpStatus(202)).toBeNull();
    expect(classifyHttpStatus(401)?.code).toBe('permission_denied');
    expect(classifyHttpStatus(403)?.code).toBe('permission_denied');
    expect(classifyHttpStatus(429)?.code).toBe('rate_limited');
    expect(classifyHttpStatus(503)?.code).toBe('server_error');
    expect(classifyHttpStatus(400)?.code).toBe('server_error');
  });

  it('SSE 解析只取 data 行的 JSON，忽略心跳与坏行', () => {
    const body = [
      ': ping',
      'event: message',
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}',
      '',
      'data: not-json',
      'data: [DONE]',
    ].join('\n');
    const msgs = parseSseMessages(body);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].id).toBe(1);
  });

  it('tools/call 结果解包：JSON 转结构化、纯文本原样、isError 报错不泄正文', () => {
    expect(unwrapToolResult({ content: [{ type: 'text', text: '{"a":1}' }] }).data).toEqual({ a: 1 });
    expect(unwrapToolResult({ content: [{ type: 'text', text: 'plain' }] }).data).toBe('plain');
    const err = unwrapToolResult({ isError: true, content: [{ type: 'text', text: '机密页面内容' }] });
    expect(err.ok).toBe(false);
    expect(err.detail).not.toContain('机密页面内容');
    expect(unwrapToolResult({ content: [] }).data).toBeNull();
  });

  it('initialize 发一次后 memini；tools/call 回传 Mcp-Session-Id 并走同一会话', async () => {
    const seen: Array<{ url: string; body: Record<string, unknown>; sid: string | null; auth: string | null }> = [];
    let calls = 0;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seen.push({
        url: String(url),
        body,
        sid: headers.get('mcp-session-id'),
        auth: headers.get('authorization'),
      });
      calls += 1;
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18' } }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' },
        });
      }
      if (body.method === 'notifications/initialized') return new Response('', { status: 202 });
      return new Response(JSON.stringify({
        jsonrpc: '2.0', id: body.id,
        result: { content: [{ type: 'text', text: '{"pages":[{"id":"p1"}]}' }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    const client = new NotionMcpHttpClient({ url: 'https://mcp.notion.com/mcp', token: () => 'tk-1', fetchImpl });
    const res = await client.call('search', { query: 'x' });
    expect(res.ok).toBe(true);
    expect(res.data).toEqual({ pages: [{ id: 'p1' }] });
    expect(client.session).toBe('sess-1');
    // initialize → initialized 通知 → tools/call，共 3 次
    expect(calls).toBe(3);
    expect(seen[0].auth).toBe('Bearer tk-1');
    expect(seen[2].sid).toBe('sess-1');
    expect(seen[2].body.method).toBe('tools/call');
  });

  it('SSE 响应体同样能路由到对应 id', async () => {
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string };
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      if (body.method === 'notifications/initialized') return new Response('', { status: 202 });
      const sse = `event: message\ndata: {"jsonrpc":"2.0","id":${body.id},"result":{"content":[{"type":"text","text":"ok"}]}}\n\n`;
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;
    const client = new NotionMcpHttpClient({ url: 'https://x/mcp', token: () => 't', fetchImpl });
    const res = await client.call('fetch', { id: 'p1' });
    expect(res.ok).toBe(true);
    expect(res.data).toBe('ok');
  });

  it('无 token 直接判未授权，不发请求', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const client = new NotionMcpHttpClient({ url: 'https://x/mcp', token: () => null, fetchImpl });
    const res = await client.call('search', {});
    expect(res.ok).toBe(false);
    expect(res.code).toBe('permission_denied');
    expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(0);
  });

  it('握手 403 保留权限判定码；真网络故障才是 network_error（不抛异常）', async () => {
    const denied = (async () => new Response('', { status: 403 })) as unknown as typeof fetch;
    const c1 = new NotionMcpHttpClient({ url: 'https://x/mcp', token: () => 't', fetchImpl: denied });
    const r1 = await c1.call('search', {});
    expect(r1.ok).toBe(false);
    expect(r1.code).toBe('permission_denied');

    const down = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    const c2 = new NotionMcpHttpClient({ url: 'https://x/mcp', token: () => 't', fetchImpl: down });
    const r2 = await c2.call('search', {});
    expect(r2.ok).toBe(false);
    expect(r2.code).toBe('network_error');
  });
});

// ------------------------------------------------------------ OAuth

describe('Notion OAuth：state/PKCE/回环/交换', () => {
  it('PKCE challenge = base64url(sha256(verifier))，且不含 +/=', () => {
    const pkce = pkcePair();
    const expectChallenge = createHash('sha256').update(pkce.verifier).digest('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(pkce.challenge).toBe(expectChallenge);
    expect(pkce.method).toBe('S256');
    expect(pkce.verifier).not.toMatch(/[+/=]/);
    expect(makeState()).not.toMatch(/[+/=]/);
    expect(makeState()).not.toBe(makeState());
  });

  it('授权 URL 只带 client_id/state/PKCE，绝不含 client_secret', () => {
    const url = buildAuthorizeUrl(
      { clientId: 'cid', redirectUri: 'http://127.0.0.1:1234/oauth/notion/callback', scopes: ['read_content'] },
      { verifier: 'verifier-should-not-leak', challenge: 'ch', method: 'S256' },
      'st-1',
    );
    expect(url.startsWith('https://api.notion.com/v1/oauth/authorize?')).toBe(true);
    expect(url).toContain('state=st-1');
    expect(url).toContain('code_challenge=ch');
    expect(url).toContain('owner=user');
    expect(url).not.toContain('secret');
    // verifier 只留在本地（换 token 时才出示），绝不能出现在授权 URL
    expect(url).not.toContain('verifier-should-not-leak');
  });

  it('回调校验：state 不符/过期/拒绝/缺 code 全部拒绝', () => {
    const pending = { state: 'st-1', expiresAt: NOW + 60000 };
    expect(verifyCallback(pending, { state: 'st-1', code: 'c' }, NOW)).toEqual({ ok: true, code: 'c' });
    expect(verifyCallback(pending, { state: 'st-2', code: 'c' }, NOW).ok).toBe(false);
    expect(verifyCallback(pending, { state: 'st-1', code: 'c' }, NOW + 120000)).toEqual(
      expect.objectContaining({ ok: false, code: 'expired' }),
    );
    expect(verifyCallback(pending, { state: 'st-1', error: 'access_denied' }, NOW)).toEqual(
      expect.objectContaining({ ok: false, code: 'denied' }),
    );
    expect(verifyCallback(pending, { state: 'st-1' }, NOW)).toEqual(
      expect.objectContaining({ ok: false, code: 'missing_code' }),
    );
  });

  it('token 交换请求用 Basic 认证且只含必要字段', () => {
    const built = buildTokenExchange(
      { clientId: 'cid', clientSecret: 'sec', redirectUri: 'http://127.0.0.1:1/cb' },
      { code: 'code-1', verifier: 'ver-1' },
    );
    expect(built.url).toBe('https://api.notion.com/v1/oauth/token');
    expect(built.headers.authorization).toBe(`Basic ${Buffer.from('cid:sec').toString('base64')}`);
    expect(built.body).toMatchObject({ grant_type: 'authorization_code', code: 'code-1', code_verifier: 'ver-1' });
  });

  it('token 响应解析：成功/scopes/有效期、错误分类', () => {
    const ok = parseTokenResponse({ access_token: 'at', scope: 'read_content read_user', expires_in: 3600 }, NOW);
    expect(ok).toMatchObject({ ok: true, accessToken: 'at', scopes: ['read_content', 'read_user'], expiresAt: NOW + 3600000 });
    expect(parseTokenResponse({ access_token: 'at' }, NOW).expiresAt).toBeNull();
    expect(parseTokenResponse({ error: 'invalid_grant', error_description: 'bad code' }, NOW).code).toBe('invalid_grant');
    expect(parseTokenResponse({}, NOW).code).toBe('no_token');
    expect(parseTokenResponse(null, NOW).ok).toBe(false);
  });

  it('回环服务器只监听 127.0.0.1 且只认约定路径', async () => {
    const server = await startLoopbackServer({ timeoutMs: 3000 });
    expect(server.redirectUri.startsWith('http://127.0.0.1:')).toBe(true);
    const waiting = server.waitForCallback();
    const url = `${server.redirectUri}?state=st-9&code=code-9`;
    const res = await fetch(url);
    expect(res.status).toBe(200);
    const query = await waiting;
    expect(query.state).toBe('st-9');
    expect(query.code).toBe('code-9');
  });

  it('回环服务器对其它路径返回 404', async () => {
    const server = await startLoopbackServer({ timeoutMs: 3000 });
    const base = server.redirectUri.replace('/oauth/notion/callback', '');
    const res = await fetch(`${base}/other`);
    expect(res.status).toBe(404);
    server.close();
  });

  it('授权完成：换 token → 加密落盘，文件内无明文', async () => {
    const root = tmpRoot();
    try {
      const fetchImpl = (async () => new Response(JSON.stringify({ access_token: 'secret_at_123', scope: 'read_content' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
      const out = await completeAuthorization({
        dataRoot: root,
        authRef: 'notion-user-1',
        cfg: { clientId: 'cid', clientSecret: 'sec', redirectUri: 'http://127.0.0.1:1/cb' },
        pending: { state: 'st-1', verifier: 'ver-1', expiresAt: NOW + 60000 },
        query: { state: 'st-1', code: 'code-1' },
        cipher: fakeCipher(),
        fetchImpl,
        now: NOW,
      });
      expect(out.ok).toBe(true);
      const file = join(root, 'knowledge', 'keys', 'notion-user-1.json');
      expect(existsSync(file)).toBe(true);
      const raw = readFileSync(file, 'utf8');
      expect(raw).not.toContain('secret_at_123');
      expect(loadEnvelope(root, 'notion-user-1')?.scopes).toEqual(['read_content']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('state 不符时不发网络请求（防拿别人的 code 换 token）', async () => {
    const root = tmpRoot();
    try {
      const fetchImpl = vi.fn() as unknown as typeof fetch;
      const out = await completeAuthorization({
        dataRoot: root,
        authRef: 'notion-user-1',
        cfg: { clientId: 'cid', clientSecret: 'sec', redirectUri: 'http://127.0.0.1:1/cb' },
        pending: { state: 'st-1', verifier: 'ver-1', expiresAt: NOW + 60000 },
        query: { state: 'other', code: 'code-1' },
        cipher: fakeCipher(),
        fetchImpl,
        now: NOW,
      });
      expect(out.ok).toBe(false);
      expect(out.code).toBe('state_mismatch');
      expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(0);
      expect(existsSync(join(root, 'knowledge', 'keys', 'notion-user-1.json'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('换 token 失败不产生信封（不留半授权状态）', async () => {
    const root = tmpRoot();
    try {
      const fetchImpl = (async () => new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400, headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
      const out = await completeAuthorization({
        dataRoot: root,
        authRef: 'notion-user-1',
        cfg: { clientId: 'cid', clientSecret: 'sec', redirectUri: 'http://127.0.0.1:1/cb' },
        pending: { state: 'st-1', verifier: 'ver-1', expiresAt: NOW + 60000 },
        query: { state: 'st-1', code: 'code-1' },
        cipher: fakeCipher(),
        fetchImpl,
        now: NOW,
      });
      expect(out.ok).toBe(false);
      expect(out.code).toBe('invalid_grant');
      expect(existsSync(join(root, 'knowledge', 'keys', 'notion-user-1.json'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
