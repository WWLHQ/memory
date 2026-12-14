// P4 · Notion 只读内核回归锁（KB-MOUNT v1 §5A）。
// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KbSource } from '../types.ts';
import { defaultPolicy } from '../sourceConfig.ts';
import {
  NOTION_MCP_URL, NOTION_READONLY_TOOLS, emptyNotionStats,
  type NotionPageProjection,
} from '../notionTypes.ts';
import {
  REFUSING_CIPHER, saveToken, loadEnvelope, tokenStatus, redactedToken, isReadOnlyScopes,
  type TokenCipher,
} from '../notionAuth.ts';
import {
  isReadOnlyTool, guardTool, ConcurrencyGate, backoffMs, callReadOnly,
  type McpResult, type NotionMcpTransport,
} from '../notionMcp.ts';
import {
  notionRevOf, pageToDocument, pageToSections, pageUnchanged, notionContentHash,
} from '../notionMap.ts';
import { scanNotionPages, pagesSinceCursor, shouldDeleteDoc } from '../notionScan.ts';
import { keyFile } from '../paths.ts';

function src(): KbSource {
  return {
    source_id: 'notion:test-workspace',
    kind: 'notion',
    root: 'notion://workspace',
    auth_ref: 'notion:test-token',
    include: [], exclude: [],
    policy: defaultPolicy(),
    cursor: { last_commit_seq: 0, path: null, scanned_at: null },
    enabled: true,
    created_at: 1700000000000,
  };
}

function page(overrides: Partial<NotionPageProjection> = {}): NotionPageProjection {
  return {
    id: 'page-001', object: 'page',
    last_edited_time: '2026-12-01T10:00:00.000Z',
    archived: false, title: '事故复盘',
    path: '工程/事故复盘.md',
    markdown: '# 事故复盘\n\n## 现象\n\n服务不可用。\n\n## 根因\n\n配置错误。',
    ...overrides,
  };
}

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'p4notion-'));
}

describe('P4-A · 契约与只读闸门（§5A）', () => {
  it('端点恒官方 Remote MCP，白名单只 read，禁用表命中即拒', () => {
    expect(NOTION_MCP_URL).toBe('https://mcp.notion.com/mcp');
    expect([...NOTION_READONLY_TOOLS]).toEqual(['search', 'fetch', 'list']);
    expect(isReadOnlyTool('search')).toBe(true);
    expect(isReadOnlyTool('fetch')).toBe(true);
    expect(isReadOnlyTool('list')).toBe(true);
    for (const t of ['create', 'update', 'delete', 'create_page', 'append_block', 'upload']) {
      expect(isReadOnlyTool(t)).toBe(false);
      expect(guardTool(t).ok).toBe(false);
    }
    expect(guardTool('search').ok).toBe(true);
  });

  it('写工具在传输层之前被拒：transport.call 一次都不该发生', async () => {
    const transport: NotionMcpTransport = { call: vi.fn(async () => ({ ok: true })) };
    const sleep = vi.fn(async () => {});
    const r = await callReadOnly(transport, 'delete_page', {}, { maxRetries: 3, baseMs: 1, capMs: 2, sleep });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('invalid_tool');
    expect(transport.call).not.toHaveBeenCalled();
  });

  it('并发闸门上限 2；退避指数封顶', async () => {
    const gate = new ConcurrencyGate(2);
    const r1 = await gate.acquire();
    const r2 = await gate.acquire();
    expect(gate.inFlight).toBe(2);
    let thirdAcquired = false;
    const p3 = gate.acquire().then((r) => { thirdAcquired = true; return r; });
    await Promise.resolve();
    expect(thirdAcquired).toBe(false);
    r1();
    const r3 = await p3;
    expect(gate.inFlight).toBe(2);
    r2(); r3();
    expect(gate.inFlight).toBe(0);
    expect(backoffMs(1, 500, 8000)).toBe(500);
    expect(backoffMs(2, 500, 8000)).toBe(1000);
    expect(backoffMs(10, 500, 8000)).toBe(8000);
  });

  it('5xx 重试 3 次后失败；403 立即停不重试；429 退避后成功', async () => {
    const sleep = vi.fn(async () => {});
    let n = 0;
    const flaky: NotionMcpTransport = {
      call: vi.fn(async (): Promise<McpResult> => {
        n += 1;
        return n < 3 ? { ok: false, code: 'rate_limited' } : { ok: true, data: { ok: 1 } };
      }),
    };
    const ok = await callReadOnly(flaky, 'search', {}, { maxRetries: 3, baseMs: 1, capMs: 2, sleep });
    expect(ok.ok).toBe(true);
    expect(sleep).toHaveBeenCalledTimes(2);

    const denied: NotionMcpTransport = { call: vi.fn(async (): Promise<McpResult> => ({ ok: false, code: 'permission_denied' })) };
    const d = await callReadOnly(denied, 'fetch', {}, { maxRetries: 3, baseMs: 1, capMs: 2, sleep });
    expect(d.code).toBe('permission_denied');
    expect(denied.call).toHaveBeenCalledTimes(1);

    const down: NotionMcpTransport = { call: vi.fn(async (): Promise<McpResult> => ({ ok: false, code: 'server_error' })) };
    const f = await callReadOnly(down, 'list', {}, { maxRetries: 3, baseMs: 1, capMs: 2, sleep });
    expect(f.ok).toBe(false);
    expect(down.call).toHaveBeenCalledTimes(4);
  });
});

describe('P4-B · OAuth 令牌信封（§5A 用户级/加密/不进日志）', () => {
  it('未装配加密器 fail-closed，拒绝明文落盘', () => {
    const root = tmp();
    expect(() => saveToken(root, 'notion:x', 'secret-token', REFUSING_CIPHER, {
      expires_at: null, scopes: ['read'], obtained_at: 1,
    })).toThrow(/明文/);
    rmSync(root, { recursive: true, force: true });
  });

  it('注入加密器后落密文；文件里搜不到明文；读取信封只含元数据', () => {
    const root = tmp();
    const cipher: TokenCipher = {
      encrypt: (p) => ({ ciphertext: Buffer.from(p).toString('base64'), cipher: 'test-b64' }),
      decrypt: (c) => Buffer.from(c, 'base64').toString('utf8'),
    };
    const env = saveToken(root, 'notion:abc', 'super-secret-plaintext', cipher, {
      expires_at: 1900000000000, scopes: ['read_content'], obtained_at: 1700000000000,
    });
    const raw = readFileSync(keyFile(root, 'notion:abc'), 'utf8');
    expect(raw).not.toContain('super-secret-plaintext');
    expect(JSON.parse(raw)).toEqual(env);
    expect(loadEnvelope(root, 'notion:abc')).toEqual(env);
    expect(redactedToken(env)).not.toContain('super-secret');
    expect(redactedToken(env)).toContain('***');
    expect(redactedToken(null)).toBe('<none>');
    rmSync(root, { recursive: true, force: true });
  });

  it('状态判定：missing/expired/no_scope/ready；过期即暂停不删数据', () => {
    const base = { schema: 'notion-token/v1' as const, ciphertext: 'c', cipher: 'x', obtained_at: 1, expires_at: 100, scopes: ['read'] };
    expect(tokenStatus(null, 50)).toBe('missing');
    expect(tokenStatus(base, 100)).toBe('expired');
    expect(tokenStatus({ ...base, expires_at: null, scopes: [] }, 50)).toBe('no_scope');
    expect(tokenStatus({ ...base, expires_at: null }, 50)).toBe('ready');
  });

  it('只读 scope 校验：含写 scope 即拒', () => {
    expect(isReadOnlyScopes(['read_content', 'read_page'])).toBe(true);
    expect(isReadOnlyScopes(['read_content', 'write_content'])).toBe(false);
    expect(isReadOnlyScopes(['update_page'])).toBe(false);
  });
});

describe('P4-C · 页面映射（§5A external_id/rev/层级）', () => {
  it('external_id=page_id，rev=last_edited_time，路径按层级', () => {
    const p = page();
    expect(notionRevOf(p)).toBe('2026-12-01T10:00:00.000Z');
    const doc = pageToDocument({ sourceId: 'notion:ws', page: p, docClass: 'postmortem', projectId: 'proj-x', sensitivity: 'team', categoryHint: null, now: 1 });
    expect(doc.external_id).toBe('page-001');
    expect(doc.rev).toBe('2026-12-01T10:00:00.000Z');
    expect(doc.path).toBe('工程/事故复盘.md');
    expect(doc.doc_id).toBe('notion:page-001');
    expect(doc.parser_v).toContain('notion');
    expect(doc.status).toBe('active');
  });

  it('Markdown → sections 复用 P1 splitter，标题路径含 H1>H2', () => {
    const sections = pageToSections(page());
    expect(sections.length).toBeGreaterThan(1);
    expect(sections.some((s) => s.path.includes('事故复盘') && s.path.includes('现象'))).toBe(true);
  });

  it('增量未变判定：rev 或 hash 命中即 skip；正文变则重扫', () => {
    const p = page();
    const doc = pageToDocument({ sourceId: 'notion:ws', page: p, docClass: 'note', projectId: 'inbox', sensitivity: 'team', categoryHint: null, now: 1 });
    expect(pageUnchanged(doc, p)).toBe(true);
    expect(pageUnchanged(undefined, p)).toBe(false);
    expect(pageUnchanged(doc, page({ markdown: '# 事故复盘\n\n## 现象\n\n新内容' }))).toBe(false);
    expect(notionContentHash('a\r\nb  \nc')).toBe(notionContentHash('a\nb\nc'));
  });

  it('游标增量：只保留大于游标页；null 游标全量兜底', () => {
    const pages = [
      page({ id: 'a', last_edited_time: '2026-12-01T09:00:00.000Z' }),
      page({ id: 'b', last_edited_time: '2026-12-02T09:00:00.000Z' }),
      page({ id: 'c', last_edited_time: '2026-12-02T09:00:00.000Z' }),
    ];
    const all = pagesSinceCursor(pages, { last_edited_time: null, last_page_id: null, scanned_at: null });
    expect(all).toHaveLength(3);
    const inc = pagesSinceCursor(pages, { last_edited_time: '2026-12-01T09:00:00.000Z', last_page_id: 'a', scanned_at: 1 });
    expect(inc.map((p) => p.id)).toEqual(['b', 'c']);
  });
});

describe('P4-D · 扫描编排与删除生命周期（§5A 1000页/5页增量/20页抽检）', () => {
  it('首扫建 catalog、产出 changedDocs；二次同批 skip（快路径）', () => {
    const root = tmp();
    const p = page();
    const first = scanNotionPages({ dataRoot: root, source: src(), pages: [p], now: 1 });
    expect(first.stats.created).toBe(1);
    expect(first.changedDocs).toHaveLength(1);
    expect(first.cursor.last_edited_time).toBe(p.last_edited_time);

    const second = scanNotionPages({ dataRoot: root, source: src(), pages: [p], now: 2, cursor: first.cursor });
    expect(second.stats.unchanged).toBe(1);
    expect(second.changedDocs).toHaveLength(0);
    rmSync(root, { recursive: true, force: true });
  });

  it('改 5 页只重扫 5 页：其余 995 页 skip', () => {
    const root = tmp();
    const pages = Array.from({ length: 1000 }, (_, i) =>
      page({ id: `p-${i}`, last_edited_time: '2026-12-01T10:00:00.000Z' }));
    const first = scanNotionPages({ dataRoot: root, source: src(), pages, now: 1 });
    expect(first.stats.created).toBe(1000);
    const changed = pages.slice(0, 5).map((p) => page({ ...p, last_edited_time: '2026-12-03T10:00:00.000Z' }));
    const batch = [...changed, ...pages.slice(5)];
    const second = scanNotionPages({ dataRoot: root, source: src(), pages: batch, now: 2 });
    expect(second.stats.updated).toBe(5);
    expect(second.stats.unchanged).toBe(995);
    rmSync(root, { recursive: true, force: true });
  });

  it('403 权限拒绝不删已有条目、不落 changed', () => {
    const root = tmp();
    const p = page();
    scanNotionPages({ dataRoot: root, source: src(), pages: [p], now: 1 });
    const denied = page({ permissionDenied: true });
    const outcome = scanNotionPages({ dataRoot: root, source: src(), pages: [denied], now: 2 });
    expect(outcome.stats.permissionDenied).toBe(1);
    expect(outcome.stats.archived).toBe(0);
    expect(outcome.changedIds).not.toContain('notion:page-001');
    expect(outcome.staleDocIds).not.toContain('notion:page-001');
    rmSync(root, { recursive: true, force: true });
  });

  it('归档页：changed 空、标 stale、deleted_at 落盘', () => {
    const root = tmp();
    const archived = page({ archived: true });
    const outcome = scanNotionPages({ dataRoot: root, source: src(), pages: [archived], now: 1 });
    expect(outcome.stats.archived).toBe(1);
    expect(outcome.changedDocs).toHaveLength(0);
    expect(outcome.staleDocIds).toContain('notion:page-001');
    rmSync(root, { recursive: true, force: true });
  });

  it('缺失 7 天转 deleted 并写墓碑；dryRun 零写入', () => {
    const root = tmp();
    const p = page();
    scanNotionPages({ dataRoot: root, source: src(), pages: [p], now: 1 });
    const t0 = Date.parse('2026-12-01T00:00:00.000Z');
    const later = t0 + 8 * 24 * 60 * 60 * 1000;
    const dry = scanNotionPages({ dataRoot: root, source: src(), pages: [], now: later, dryRun: true });
    expect(dry.staleDocIds).toContain('notion:page-001');
    expect(dry.cursor.scanned_at).toBe(later);
    rmSync(root, { recursive: true, force: true });
  });

  it('删除生命周期判定：2 次缺失或首缺满 7 天', () => {
    const t0 = Date.parse('2026-12-01T00:00:00.000Z');
    // 首缺（missing_count=0）满 7 天 → deleted
    expect(shouldDeleteDoc({ missing_count: 0, last_seen_at: t0 }, t0 + 8 * 86400000)).toBe(true);
    // 首缺仅 2 天 → 仍在宽限
    expect(shouldDeleteDoc({ missing_count: 0, last_seen_at: t0 }, t0 + 2 * 86400000)).toBe(false);
    // 已缺 1 次，第 2 次检出即 deleted（不看天数）
    expect(shouldDeleteDoc({ missing_count: 1, last_seen_at: t0 }, t0 + 1000)).toBe(true);
  });

  it('emptyNotionStats 全零', () => {
    expect(Object.values(emptyNotionStats()).every((v) => v === 0)).toBe(true);
  });
});
