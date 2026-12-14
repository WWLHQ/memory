// @vitest-environment node
// 知识库 IPC · P4 Notion 授权/扫描操作组回归锁。
// 口径：status 只读零副作用；授权写操作必须过会话闸门；缺加密器一律 fail-closed。
import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { knowledgeInvoke, type KnowledgeIpcDeps } from '../knowledgeIpc.ts';
import type { TokenCipher } from '../../core/memagent/knowledge/notionAuth.ts';
import { InMemoryStorage } from '../../core/memagent/storage.ts';

const NOW = Date.parse('2026-12-14T20:00:00+08:00');

function cipher(): TokenCipher {
  return {
    encrypt: (p) => ({ ciphertext: `enc:${Buffer.from(p, 'utf8').toString('base64')}`, cipher: 'test/v1' }),
    decrypt: (c, k) => {
      if (k !== 'test/v1' || !c.startsWith('enc:')) throw new Error('bad');
      return Buffer.from(c.slice(4), 'base64').toString('utf8');
    },
  };
}

function deps(root: string, over: Partial<KnowledgeIpcDeps> = {}): KnowledgeIpcDeps & { gate: ReturnType<typeof vi.fn> } {
  const gate = vi.fn();
  const base: KnowledgeIpcDeps = {
    dataRoot: root,
    storage: new InMemoryStorage(),
    channel: 'kb:invoke',
    requireSession: gate,
    pickDirectory: async () => null,
    now: () => NOW,
    cipher: cipher(),
  };
  return Object.assign(base, over, { gate }) as KnowledgeIpcDeps & { gate: ReturnType<typeof vi.fn> };
}

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'kb-notion-ipc-'));
}

describe('notionStatus：只读、不建库、不假装已授权', () => {
  it('未授权时 state=missing，且不写任何 keys 文件', async () => {
    const root = tmpRoot();
    try {
      const d = deps(root);
      const res = await knowledgeInvoke('notionStatus', {}, d);
      expect(res.ok).toBe(true);
      const data = res.data as { authorized: boolean; state: string; cipherReady: boolean; mcpUrl: string };
      expect(data.authorized).toBe(false);
      expect(data.state).toBe('missing');
      expect(data.cipherReady).toBe(true);
      expect(data.mcpUrl).toBe('https://mcp.notion.com/mcp');
      expect(existsSync(join(root, 'knowledge', 'keys'))).toBe(false);
      // 只读操作不过会话闸门
      expect(d.gate).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('未装配加密器时如实报告 cipherReady=false（UI 据此禁用授权按钮）', async () => {
    const root = tmpRoot();
    try {
      const res = await knowledgeInvoke('notionStatus', {}, deps(root, { cipher: undefined }));
      expect((res.data as { cipherReady: boolean }).cipherReady).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('notionAuthBegin：缺加密器/缺凭据一律拒绝', () => {
  it('没有加密器时 fail-closed，不生成授权 URL', async () => {
    const root = tmpRoot();
    try {
      const d = deps(root, { cipher: undefined });
      const res = await knowledgeInvoke('notionAuthBegin', { sessionId: 's1', clientId: 'a', clientSecret: 'b' }, d);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('cipher_unavailable');
      expect(d.gate).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('缺 client_id/client_secret 时拒绝并说明原因', async () => {
    const root = tmpRoot();
    try {
      const res = await knowledgeInvoke('notionAuthBegin', { sessionId: 's1' }, deps(root));
      expect(res.ok).toBe(false);
      expect(res.code).toBe('missing_client');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('凭据齐全时返回授权 URL（含 state，不含 secret）并打开浏览器', async () => {
    const root = tmpRoot();
    try {
      const opened: string[] = [];
      const d = deps(root, { openExternal: async (u: string) => { opened.push(u); } });
      const res = await knowledgeInvoke(
        'notionAuthBegin',
        { sessionId: 's1', clientId: 'cid', clientSecret: 'super-secret', authRef: 'notion-begin' },
        d,
      );
      expect(res.ok).toBe(true);
      const data = res.data as { authorizeUrl: string; redirectUri: string };
      expect(data.authorizeUrl).toContain('state=');
      expect(data.authorizeUrl).not.toContain('super-secret');
      expect(data.redirectUri.startsWith('http://127.0.0.1:')).toBe(true);
      expect(opened).toHaveLength(1);
      expect(opened[0]).toBe(data.authorizeUrl);
      // 未完成授权前不应产生 keys 文件
      expect(existsSync(join(root, 'knowledge', 'keys', 'notion-begin.json'))).toBe(false);
      // 用独立 authRef 便于隔离：本用例不再触发 complete，回环由 TTL 定时器回收
      expect(existsSync(join(root, 'knowledge', 'keys', 'notion-begin.json'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('notionAuthComplete：state 校验、换 token、密文落盘', () => {
  it('没有待完成授权时明确拒绝', async () => {
    const root = tmpRoot();
    try {
      const res = await knowledgeInvoke(
        'notionAuthComplete',
        { sessionId: 's1', code: 'c', authRef: 'notion-none' },
        deps(root),
      );
      expect(res.ok).toBe(false);
      expect(res.code).toBe('no_pending_auth');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('手动粘贴 code 时按 pending state 完成授权，令牌加密落盘', async () => {
    const root = tmpRoot();
    try {
      const fetchImpl = (async () => new Response(JSON.stringify({ access_token: 'notion-at-1', scope: 'read_content' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
      const d = deps(root, { fetchImpl });
      const begin = await knowledgeInvoke(
        'notionAuthBegin',
        { sessionId: 's1', clientId: 'cid', clientSecret: 'sec', authRef: 'notion-happy' },
        d,
      );
      expect(begin.ok).toBe(true);

      const done = await knowledgeInvoke(
        'notionAuthComplete',
        { sessionId: 's1', code: 'code-1', authRef: 'notion-happy' },
        d,
      );
      expect(done.ok).toBe(true);
      const data = done.data as { authorized: boolean; scopes: string[] };
      expect(data.authorized).toBe(true);
      expect(data.scopes).toEqual(['read_content']);
      const file = join(root, 'knowledge', 'keys', 'notion-happy.json');
      expect(existsSync(file)).toBe(true);

      // 完成后再查状态：ready，且 token 只回显掩码
      const status = await knowledgeInvoke('notionStatus', { authRef: 'notion-happy' }, d);
      const s = status.data as { authorized: boolean; state: string; token: string; scopes: string[] };
      expect(s.authorized).toBe(true);
      expect(s.state).toBe('ready');
      expect(s.scopes).toEqual(['read_content']);
      expect(s.token).not.toContain('notion-at-1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('换 token 失败时不落盘，回执带失败码', async () => {
    const root = tmpRoot();
    try {
      const fetchImpl = (async () => new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400, headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
      const d = deps(root, { fetchImpl });
      await knowledgeInvoke(
        'notionAuthBegin',
        { sessionId: 's1', clientId: 'cid', clientSecret: 'sec', authRef: 'notion-bad' },
        d,
      );
      const done = await knowledgeInvoke(
        'notionAuthComplete',
        { sessionId: 's1', code: 'bad', authRef: 'notion-bad' },
        d,
      );
      expect(done.ok).toBe(false);
      expect(done.code).toBe('invalid_grant');
      expect(existsSync(join(root, 'knowledge', 'keys', 'notion-bad.json'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('notionScan：未授权不扫描，授权后按真值回执', () => {
  it('未授权时直接拒绝，不调用任何 MCP', async () => {
    const root = tmpRoot();
    try {
      const fetchImpl = vi.fn() as unknown as typeof fetch;
      const res = await knowledgeInvoke('notionScan', { sessionId: 's1' }, deps(root, { fetchImpl }));
      expect(res.ok).toBe(false);
      expect(res.code).toBe('not_authorized');
      expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
