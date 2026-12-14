// @vitest-environment node
// P5/P7 宿主接线回归锁：飞书 OAuth（state 一次性、密钥不落明文、401/过期走重授权）、
// 飞书/IMA 真传输走注入 fetch；IMA 凭据只能以密文落盘、200002 只调一次、正文不可读不冒充。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { knowledgeInvoke, type KnowledgeIpcDeps } from '../knowledgeIpc.ts';
import { KbStore } from '../../core/memagent/knowledge/store.ts';
import { InMemoryStorage } from '../../core/memagent/storage.ts';
import type { StorageBackend } from '../../core/memagent/types.ts';
import type { TokenCipher } from '../../core/memagent/knowledge/notionAuth.ts';

// 假加密器：base64 编码后原文不可见——用来验证「文件里没有明文」，而不是验证 safeStorage 本身
const enc = (plain: string) => `b64:${Buffer.from(plain, 'utf8').toString('base64')}`;
const CIPHER: TokenCipher = {
  encrypt: (plain) => ({ ciphertext: enc(plain), cipher: 'test-cipher' }),
  decrypt: (ciphertext) => {
    if (!ciphertext.startsWith('b64:')) throw new Error('bad cipher');
    return Buffer.from(ciphertext.slice(4), 'base64').toString('utf8');
  },
};

let dataRoot = '';
let clock = 1_800_000_000_000;

function deps(over: Partial<KnowledgeIpcDeps> = {}): KnowledgeIpcDeps {
  return {
    dataRoot,
    storage: new InMemoryStorage() as unknown as StorageBackend,
    requireSession: vi.fn(),
    pickDirectory: async () => null,
    channel: 'kb:invoke',
    cipher: CIPHER,
    fetchImpl: (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch,
    now: () => clock,
    ...over,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

interface FeishuOpts {
  spaces?: number;
  nodesForbidden?: boolean;
  unauthorized?: boolean;
  tokenBody?: Record<string, unknown>;
}

/** 假飞书服务：按路径分派，记录调用次数 */
function feishuFetch(opts: FeishuOpts = {}) {
  const calls: string[] = [];
  const impl = (async (url: string | URL | Request) => {
    const u = new URL(String(url));
    calls.push(`${u.pathname}`);
    if (u.pathname.endsWith('/authen/v2/oauth/token')) {
      return json(opts.tokenBody ?? {
        code: 0,
        access_token: 'at-new',
        refresh_token: 'rt-new',
        expires_in: 7200,
        scope: 'wiki:wiki:readonly docx:document:readonly',
      });
    }
    if (opts.unauthorized) return json({ code: 99991663, msg: 'invalid token' }, 401);
    if (u.pathname === '/open-apis/wiki/v2/spaces') {
      const count = opts.spaces ?? 1;
      return json({ code: 0, data: { items: Array.from({ length: count }, (_, i) => ({ space_id: `sp${i + 1}`, name: `空间${i + 1}` })), has_more: false } });
    }
    if (u.pathname.endsWith('/nodes')) {
      if (opts.nodesForbidden) return json({ code: 131006, msg: 'forbidden' }, 403);
      const parent = u.searchParams.get('parent_node_token');
      if (parent) return json({ code: 0, data: { items: [], has_more: false } });
      return json({
        code: 0,
        data: {
          items: [{ node_token: 'n1', obj_token: 'd1', obj_type: 'docx', title: '方案', has_child: false }],
          has_more: false,
        },
      });
    }
    if (u.pathname === '/open-apis/docx/v1/documents/d1') {
      return json({ code: 0, data: { document: { title: '方案', revision_id: 7 } } });
    }
    if (u.pathname === '/open-apis/docx/v1/documents/d1/blocks') {
      return json({
        code: 0,
        data: {
          items: [
            { block_id: 'b1', block_type: 3, heading1: { elements: [{ text_run: { content: '索引方案' } }] } },
            { block_id: 'b2', block_type: 2, text: { elements: [{ text_run: { content: '因此采用只读扫描。' } }] } },
          ],
          has_more: false,
        },
      });
    }
    return json({ code: 404, msg: 'not found' }, 404);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

/** 假 IMA 服务 */
function imaFetch(handler: (path: string, body: Record<string, unknown>) => Response) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ path: u.pathname, body });
    return handler(u.pathname, body);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

async function authorizeFeishu(fetchImpl: typeof fetch): Promise<void> {
  const begin = await knowledgeInvoke('feishuAuthBegin', {
    appId: 'cli_abc', appSecret: 'sec_xyz', scopes: ['wiki:wiki:readonly'],
  }, deps({ fetchImpl }));
  expect(begin.ok).toBe(true);
  const state = new URL((begin.data as { authorizeUrl: string }).authorizeUrl).searchParams.get('state');
  const done = await knowledgeInvoke('feishuAuthComplete', { code: 'code-1', state }, deps({ fetchImpl }));
  expect(done.ok).toBe(true);
}

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), 'kbcloud-'));
  clock = 1_800_000_000_000;
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
});

describe('P5 飞书授权与扫描', () => {
  it('未授权时如实报 missing；无加密器时明确「不可授权」而不是假装 ready', async () => {
    const noCipher = await knowledgeInvoke('feishuStatus', {}, deps({ cipher: undefined }));
    expect(noCipher.ok).toBe(true);
    const d1 = noCipher.data as { authorized: boolean; state: string; cipherReady: boolean; appSaved: boolean };
    expect(d1.authorized).toBe(false);
    expect(d1.state).toBe('missing');
    expect(d1.cipherReady).toBe(false);
    expect(d1.appSaved).toBe(false);
    expect(existsSync(join(dataRoot, 'knowledge', 'keys'))).toBe(false);
  });

  it('授权发起：缺加密器 / 缺 app 凭据都拒；正常时 URL 只带 client_id 与 state，不含 secret', async () => {
    const noCipher = await knowledgeInvoke('feishuAuthBegin', { appId: 'a', appSecret: 'b' }, deps({ cipher: undefined }));
    expect(noCipher).toMatchObject({ ok: false, code: 'cipher_unavailable' });

    const noApp = await knowledgeInvoke('feishuAuthBegin', { appId: '', appSecret: '' }, deps());
    expect(noApp).toMatchObject({ ok: false, code: 'missing_app' });

    const begin = await knowledgeInvoke('feishuAuthBegin', {
      appId: 'cli_abc', appSecret: 'sec_xyz', scopes: ['wiki:wiki:readonly'],
    }, deps());
    expect(begin.ok).toBe(true);
    const data = begin.data as { authorizeUrl: string; redirectUri: string };
    const url = new URL(data.authorizeUrl);
    expect(url.searchParams.get('client_id')).toBe('cli_abc');
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(data.authorizeUrl).not.toContain('sec_xyz');
    expect(data.redirectUri.startsWith('http://127.0.0.1:')).toBe(true);
    // app_secret 落密文：文件里读不到明文
    const appFile = readFileSync(join(dataRoot, 'knowledge', 'keys', 'feishu-app.json'), 'utf8');
    expect(appFile).not.toContain('sec_xyz');
    expect(appFile).toContain(enc('sec_xyz'));
  });

  it('回调 state 不匹配一律拒；正确回调后令牌落密文、状态 ready、只读 scope 判定为真', async () => {
    await knowledgeInvoke('feishuAuthBegin', {
      appId: 'cli_abc', appSecret: 'sec_xyz', scopes: ['wiki:wiki:readonly'],
    }, deps());
    const bad = await knowledgeInvoke('feishuAuthComplete', { code: 'c1', state: 'not-the-state' }, deps());
    expect(bad).toMatchObject({ ok: false, code: 'state_mismatch' });

    const begin2 = await knowledgeInvoke('feishuAuthBegin', {
      appId: 'cli_abc', appSecret: 'sec_xyz', scopes: ['wiki:wiki:readonly'],
    }, deps());
    const state2 = new URL((begin2.data as { authorizeUrl: string }).authorizeUrl).searchParams.get('state');
    const ok = await knowledgeInvoke('feishuAuthComplete', { code: 'c1', state: state2 }, deps({ fetchImpl: feishuFetch().impl }));
    expect(ok.ok).toBe(true);
    expect((ok.data as { readonlyScopes: boolean }).readonlyScopes).toBe(true);

    const tokenFile = readFileSync(join(dataRoot, 'knowledge', 'keys', 'feishu-user.json'), 'utf8');
    expect(tokenFile).not.toContain('at-new');
    expect(tokenFile).not.toContain('rt-new');

    const status = await knowledgeInvoke('feishuStatus', {}, deps());
    const data = status.data as { authorized: boolean; state: string; readonlyScopes: boolean; scopes: string[] };
    expect(data.authorized).toBe(true);
    expect(data.state).toBe('ready');
    expect(data.readonlyScopes).toBe(true);
    expect(data.scopes).toContain('wiki:wiki:readonly');
  });

  it('扫描：空间→节点→docx 正文入 catalog，标题与路径来自真实节点', async () => {
    const net = feishuFetch();
    await authorizeFeishu(net.impl);
    const scanned = await knowledgeInvoke('feishuScan', {}, deps({ fetchImpl: net.impl }));
    expect(scanned.ok).toBe(true);
    const data = scanned.data as {
      spaces: Array<{ space_id: string }>;
      fetched: { listed: number; bodies: number; denied: number };
      stats: { scanned: number; created: number; updated: number };
      changed: number;
    };
    expect(data.spaces[0]?.space_id).toBe('sp1');
    expect(data.fetched.listed).toBe(1);
    expect(data.fetched.bodies).toBe(1);
    expect(data.fetched.denied).toBe(0);
    expect(data.stats.created + data.stats.updated).toBeGreaterThanOrEqual(1);

    const docs = [...new KbStore(dataRoot).loadCatalog().values()];
    const doc = docs.find((d) => d.source_id.startsWith('feishu:'));
    expect(doc).toBeTruthy();
    expect(doc!.title).toBe('方案');
    expect(doc!.path).toContain('空间1/方案');
  });

  it('节点 403 只记 permission_denied，不产出文档也不删已有', async () => {
    const net = feishuFetch({ nodesForbidden: true });
    await authorizeFeishu(net.impl);
    const scanned = await knowledgeInvoke('feishuScan', {}, deps({ fetchImpl: net.impl }));
    expect(scanned.ok).toBe(false);
    expect(scanned.code).toBe('permission_denied');
    expect([...new KbStore(dataRoot).loadCatalog().values()].length).toBe(0);
  });

  it('令牌被拒（401）→ reauth_required，不拿坏 token 继续打', async () => {
    await authorizeFeishu(feishuFetch().impl);
    const net = feishuFetch({ unauthorized: true });
    const scanned = await knowledgeInvoke('feishuScan', {}, deps({ fetchImpl: net.impl }));
    expect(scanned).toMatchObject({ ok: false, code: 'reauth_required' });
    expect(net.calls.filter((c) => c.endsWith('/spaces')).length).toBeLessThanOrEqual(1);
  });

  it('access_token 过期但 refresh 有效：自动刷新并标 refreshed', async () => {
    await authorizeFeishu(feishuFetch().impl);
    // 2h 后：access 过期，refresh（30 天）仍有效
    clock += 3 * 3600 * 1000;
    const net = feishuFetch();
    const scanned = await knowledgeInvoke('feishuScan', {}, deps({ fetchImpl: net.impl }));
    expect(scanned.ok).toBe(true);
    expect((scanned.data as { refreshed: boolean }).refreshed).toBe(true);
    expect(net.calls).toContain('/open-apis/authen/v2/oauth/token');
    const tokenFile = readFileSync(join(dataRoot, 'knowledge', 'keys', 'feishu-user.json'), 'utf8');
    expect(tokenFile).toContain(enc('at-new'));
  });

  it('扫描是写操作：必须过会话闸门', async () => {
    const d = deps();
    await knowledgeInvoke('feishuScan', {}, d);
    expect(d.requireSession).toHaveBeenCalled();
  });
});

describe('P7 IMA 凭据与扫描', () => {
  it('未保存凭据时如实报 hasCredential=false，并把「正文读不到」写在能力矩阵里', async () => {
    const r = await knowledgeInvoke('imaStatus', {}, deps());
    expect(r.ok).toBe(true);
    const data = r.data as {
      hasCredential: boolean;
      fingerprint: string;
      capability: Record<string, { status: string; code?: number }>;
    };
    expect(data.hasCredential).toBe(false);
    expect(data.fingerprint).toBe('未保存');
    expect(data.capability.wiki_body.status).toBe('denied');
    expect(data.capability.wiki_body.code).toBe('220030');
    expect(data.capability.note_body.status).toBe('unverified');
  });

  it('保存 IMA 凭据：无加密器拒绝；成功时文件只有密文，回执不含 key', async () => {
    const noCipher = await knowledgeInvoke('imaKeySave', { clientId: 'cid-1', apiKey: 'k-123' }, deps({ cipher: undefined }));
    expect(noCipher).toMatchObject({ ok: false, code: 'cipher_unavailable' });

    const saved = await knowledgeInvoke('imaKeySave', { clientId: 'cid-1', apiKey: 'k-123' }, deps());
    expect(saved.ok).toBe(true);
    expect(JSON.stringify(saved.data)).not.toContain('k-123');
    const file = readFileSync(join(dataRoot, 'knowledge', 'keys', 'ima-default.json'), 'utf8');
    expect(file).not.toContain('k-123');
    expect(file).toContain(enc('k-123'));

    const status = await knowledgeInvoke('imaStatus', {}, deps());
    const data = status.data as { hasCredential: boolean; fingerprint: string };
    expect(data.hasCredential).toBe(true);
    expect(data.fingerprint).not.toContain('k-123');
  });

  it('未保存凭据就扫描：明确 missing，零网络调用', async () => {
    const net = imaFetch(() => json({ code: 0, data: { notes: [] } }));
    const r = await knowledgeInvoke('imaScan', {}, deps({ fetchImpl: net.impl }));
    expect(r).toMatchObject({ ok: false, code: 'missing' });
    expect(net.calls).toHaveLength(0);
  });

  it('200002（Key 失效）只调一次就停，提示重新生成 Key', async () => {
    await knowledgeInvoke('imaKeySave', { clientId: 'cid-1', apiKey: 'k-123' }, deps());
    const net = imaFetch(() => json({ code: 200002, message: 'invalid key' }));
    const r = await knowledgeInvoke('imaScan', {}, deps({ fetchImpl: net.impl }));
    expect(r).toMatchObject({ ok: false, code: 'auth_failed' });
    expect(net.calls).toHaveLength(1);
    expect(r.error).toContain('重新生成');
  });

  it('正常扫描：笔记正文入库；正文不可读只计 skipped_no_body', async () => {
    await knowledgeInvoke('imaKeySave', { clientId: 'cid-1', apiKey: 'k-123' }, deps());
    const net = imaFetch((path) => {
      if (path.endsWith('/list_note_by_folder_id')) {
        return json({
          code: 0,
          data: {
            notes: [
              { note_id: 'n1', title: '会议纪要', content_md: '# 会议纪要\n结论一句话。', updated_at: 123 },
              { note_id: 'n2', title: '只有标题的笔记', updated_at: 124 },
            ],
            has_more: false,
          },
        });
      }
      return json({ code: 0, data: {} });
    });
    const r = await knowledgeInvoke('imaScan', {}, deps({ fetchImpl: net.impl }));
    expect(r.ok).toBe(true);
    const data = r.data as { notes: number; noBody: number; stats: { added: number; skipped_no_body: number } };
    expect(data.notes).toBe(2);
    expect(data.noBody).toBe(1);
    expect(data.stats.added).toBe(1);
    expect(data.stats.skipped_no_body).toBe(1);

    const docs = [...new KbStore(dataRoot).loadCatalog().values()].filter((d) => d.source_id.startsWith('ima:'));
    expect(docs).toHaveLength(1);
    expect(docs[0].title).toBe('会议纪要');
  });

  it('请求头带 ima-openapi-clientid / apikey（凭据真的用上了）', async () => {
    await knowledgeInvoke('imaKeySave', { clientId: 'cid-1', apiKey: 'k-123' }, deps());
    const headers: Array<Record<string, string>> = [];
    const impl = (async (_url: string | URL | Request, init?: RequestInit) => {
      headers.push({ ...(init?.headers as Record<string, string>) });
      return json({ code: 0, data: { notes: [], has_more: false } });
    }) as unknown as typeof fetch;
    const r = await knowledgeInvoke('imaScan', {}, deps({ fetchImpl: impl }));
    expect(r.ok).toBe(true);
    expect(headers[0]['ima-openapi-clientid']).toBe('cid-1');
    expect(headers[0]['ima-openapi-apikey']).toBe('k-123');
  });
});
