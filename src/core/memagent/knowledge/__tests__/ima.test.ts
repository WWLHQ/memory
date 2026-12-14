// P7 · IMA 接入内核回归锁（KB-MOUNT v1 §6 / §13.3）。
// 重点不是「接口通不通」，而是**能力边界不被悄悄放宽**：
// 知识库正文 220030 必须映射 body_denied；正文拿不到的笔记必须计 skipped_no_body 且不被当缺失删除。
// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KbSource } from '../types.ts';
import { defaultPolicy } from '../sourceConfig.ts';
import {
  IMA_CAPABILITY, IMA_CLIENT_ID_HEADER, IMA_API_KEY_HEADER, mapImaError, emptyImaStats,
  type ImaCredential, type ImaNoteProjection,
} from '../imaTypes.ts';
import {
  callIma, collectNotes, searchNotes, collectKnowledgeMeta, tryReadWikiBody, importNote,
  type ImaCallOptions,
} from '../imaApi.ts';
import { scanImaNotes, noteUnchanged, imaRevOf, IMA_PARSER_V } from '../imaScan.ts';
import { KbStore } from '../store.ts';

const cred: ImaCredential = { client_id: 'cid_test', api_key: 'key_test' };

interface FakeRes {
  ok: boolean;
  status: number;
  headers: { get: (k: string) => string | null };
  json: () => Promise<unknown>;
}

function res(body: unknown, status = 200, headers: Record<string, string> = {}): FakeRes {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    json: async () => body,
  };
}

function fetchSeq(seq: Array<FakeRes | (() => FakeRes)>): {
  fn: typeof fetch;
  calls: Array<{ url: string; init: RequestInit }>;
} {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let i = 0;
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const item = seq[Math.min(i, seq.length - 1)]!;
    i += 1;
    return typeof item === 'function' ? item() : item;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function opts(fn: typeof fetch, extra: Partial<ImaCallOptions> = {}): ImaCallOptions {
  return { credential: cred, fetchImpl: fn, sleep: async () => {}, retries: 3, ...extra };
}

function source(): KbSource {
  return {
    source_id: 'ima:kb-1',
    kind: 'ima',
    root: 'ima://notes',
    auth_ref: 'ima:test',
    include: [],
    exclude: [],
    policy: defaultPolicy(),
    cursor: { last_commit_seq: 0, path: null, scanned_at: null },
    enabled: true,
    created_at: 1700000000000,
  };
}

function note(over: Partial<ImaNoteProjection> = {}): ImaNoteProjection {
  return {
    note_id: 'n-1',
    title: '接入笔记',
    content_md: '# 标题\n\n正文一句。\n',
    rev: 'r1',
    updated_at: 1_800_000_000_000,
    folder_id: 'f-1',
    ...over,
  };
}

describe('能力矩阵（不得把未验证写成可用）', () => {
  it('知识库正文：denied + 220030', () => {
    expect(IMA_CAPABILITY.wiki_body?.status).toBe('denied');
    expect(IMA_CAPABILITY.wiki_body?.code).toBe('220030');
  });

  it('知识库元数据：只读', () => {
    expect(IMA_CAPABILITY.wiki_meta?.status).toBe('metadata_only');
  });

  it('笔记正文：未验证（unverified），不冒充可用', () => {
    expect(IMA_CAPABILITY.note_body?.status).toBe('unverified');
    expect(IMA_CAPABILITY.note_meta?.status).toBe('available');
    expect(IMA_CAPABILITY.note_write?.status).toBe('available');
  });

  it('错误码映射：200002→auth_failed、220030→body_denied、429、5xx', () => {
    expect(mapImaError(200002)).toBe('auth_failed');
    expect(mapImaError('220030')).toBe('body_denied');
    expect(mapImaError(429)).toBe('rate_limited');
    expect(mapImaError(503)).toBe('server_error');
    expect(mapImaError(undefined, 401)).toBe('auth_failed');
    expect(mapImaError(undefined, 200)).toBe('bad_response');
  });
});

describe('调用层（认证头 / 重试边界）', () => {
  it('带 ima-openapi-clientid 与 ima-openapi-apikey 两个头', async () => {
    const f = fetchSeq([res({ code: 0, data: { note_list: [] } })]);
    const r = await callIma(opts(f.fn), 'openapi/note/v1/list_note_by_folder_id', {});
    expect(r.ok).toBe(true);
    const headers = f.calls[0]!.init.headers as Record<string, string>;
    expect(headers[IMA_CLIENT_ID_HEADER]).toBe('cid_test');
    expect(headers[IMA_API_KEY_HEADER]).toBe('key_test');
    expect(headers.authorization).toBeUndefined();
    expect(f.calls[0]!.url).toContain('ima.qq.com/openapi/note/v1/list_note_by_folder_id');
  });

  it('200002（Key 失效）只调用 1 次，不重试', async () => {
    const f = fetchSeq([res({ code: 200002, message: 'skill auth failed' })]);
    const r = await callIma(opts(f.fn), 'openapi/note/v1/list_note_by_folder_id', {});
    expect(r.code).toBe('auth_failed');
    expect(f.calls).toHaveLength(1);
  });

  it('220030（正文无权限）映射 body_denied 且不重试', async () => {
    const f = fetchSeq([res({ code: 220030, message: 'no permission' })]);
    const r = await callIma(opts(f.fn), 'openapi/wiki/v1/get_media_info', { media_id: 'x' });
    expect(r.code).toBe('body_denied');
    expect(f.calls).toHaveLength(1);
  });

  it('5xx 退避重试 3 次（共 4 次）后返回 server_error', async () => {
    const f = fetchSeq([res({}, 500)]);
    const r = await callIma(opts(f.fn), 'openapi/note/v1/list_note_by_folder_id', {});
    expect(r.code).toBe('server_error');
    expect(f.calls).toHaveLength(4);
  });

  it('429 按 Retry-After 重试后成功', async () => {
    const f = fetchSeq([res({}, 429, { 'retry-after': '1' }), res({ code: 0, data: { notes: [] } })]);
    const r = await callIma(opts(f.fn), 'openapi/note/v1/list_note_by_folder_id', {});
    expect(r.ok).toBe(true);
    expect(f.calls).toHaveLength(2);
  });

  it('缺凭据：零网络调用', async () => {
    const f = fetchSeq([res({ code: 0 })]);
    const r = await callIma({ ...opts(f.fn), credential: { client_id: '', api_key: '' } }, 'openapi/note/v1/list_note_by_folder_id', {});
    expect(r.code).toBe('auth_failed');
    expect(f.calls).toHaveLength(0);
  });
});

describe('分页与解析', () => {
  it('两页续取，笔记投影字段容错（note_list / info_list）', async () => {
    const f = fetchSeq([
      res({ code: 0, data: { note_list: [{ note_id: 'n1', title: 'A', content: '# a' }], next_cursor: 'c2', has_more: true } }),
      res({ code: 0, data: { info_list: [{ noteId: 'n2', name: 'B' }], next_cursor: null } }),
    ]);
    const r = await collectNotes(opts(f.fn));
    expect(r.ok).toBe(true);
    expect(r.notes.map((n) => n.note_id)).toEqual(['n1', 'n2']);
    expect(r.notes[0]!.content_md).toBe('# a');
    // 没正文就是 null：不许拿标题冒充
    expect(r.notes[1]!.content_md).toBeNull();
  });

  it('maxPages 封顶回报 truncated', async () => {
    const f = fetchSeq([res({ code: 0, data: { note_list: [{ note_id: 'n1' }], next_cursor: 'c2', has_more: true } })]);
    const r = await collectNotes(opts(f.fn, { maxPages: 1 }));
    expect(r.truncated).toBe(true);
    expect(f.calls).toHaveLength(1);
  });

  it('401 立即停，不续页', async () => {
    const f = fetchSeq([res({}, 401)]);
    const r = await collectNotes(opts(f.fn));
    expect(r.ok).toBe(false);
    expect(r.code).toBe('auth_failed');
    expect(f.calls).toHaveLength(1);
  });

  it('searchNotes / collectKnowledgeMeta / importNote 正常解析', async () => {
    const f = fetchSeq([
      res({ code: 0, data: { notes: [{ note_id: 's1', title: '搜到的' }] } }),
      res({ code: 0, data: { knowledge_list: [{ title: '研报', media_type: 99 }] } }),
      res({ code: 0, data: { note_id: 'new-1' } }),
    ]);
    expect((await searchNotes(opts(f.fn), 'RAG')).notes[0]!.note_id).toBe('s1');
    const kb = await collectKnowledgeMeta(opts(f.fn), { knowledgeBaseId: 'kb' });
    expect(kb.entries[0]).toMatchObject({ title: '研报', media_type: 99 });
    expect((await importNote(opts(f.fn), '# x')).noteId).toBe('new-1');
  });

  it('tryReadWikiBody：220030 → body_denied，markdown=null', async () => {
    const f = fetchSeq([res({ code: 220030 })]);
    const r = await tryReadWikiBody(opts(f.fn), { mediaId: 'm1' });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('body_denied');
    expect(r.markdown).toBeNull();
  });
});

describe('扫描（正文不可读不得当缺失删除）', () => {
  it('新笔记入库；无正文笔记计 skipped_no_body 且不建 doc', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-ima-'));
    try {
      const out = scanImaNotes({
        dataRoot: root, source: source(),
        notes: [note(), note({ note_id: 'n-2', title: '只有标题', content_md: null })],
        now: 1_800_000_000_000,
      });
      expect(out.stats.notes_seen).toBe(2);
      expect(out.stats.added).toBe(1);
      expect(out.stats.skipped_no_body).toBe(1);
      expect(out.noBodyIds).toEqual(['n-2']);
      expect(out.changedDocs.map((d) => d.doc_id)).toEqual(['ima:n-1']);
      const catalog = new KbStore(root).loadCatalog();
      expect(catalog.has('ima:n-2')).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('已有文档本轮正文不可读：不被判缺失、不被标 deleted', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-ima-'));
    try {
      const now = 1_800_000_000_000;
      scanImaNotes({ dataRoot: root, source: source(), notes: [note()], now });
      const out = scanImaNotes({
        dataRoot: root, source: source(),
        notes: [note({ content_md: null })], now: now + 1000,
      });
      expect(out.stats.skipped_no_body).toBe(1);
      expect(out.staleDocIds).toEqual([]);
      const doc = new KbStore(root).loadCatalog().get('ima:n-1');
      expect(doc?.status).toBe('active');
      // 连续两轮读不到，也不删除（能力边界不是删除依据）
      const out2 = scanImaNotes({
        dataRoot: root, source: source(), notes: [note({ content_md: null })], now: now + 2000,
      });
      expect(out2.staleDocIds).toEqual([]);
      expect(new KbStore(root).loadCatalog().get('ima:n-1')?.status).toBe('active');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('rev && hash 双命中才算未变', () => {
    const doc = {
      rev: imaRevOf(note()), content_hash: 'h',
    };
    // hash 不同 → 变化
    expect(noteUnchanged({ ...doc, content_hash: 'other' }, note())).toBe(false);
    // rev 不同 → 变化
    expect(noteUnchanged({ rev: 'old|1', content_hash: doc.content_hash }, note())).toBe(false);
  });

  it('第二轮相同内容 unchanged；改正文则 changed', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-ima-'));
    try {
      const now = 1_800_000_000_000;
      scanImaNotes({ dataRoot: root, source: source(), notes: [note()], now });
      const same = scanImaNotes({ dataRoot: root, source: source(), notes: [note()], now: now + 1 });
      expect(same.stats.unchanged).toBe(1);
      const changed = scanImaNotes({
        dataRoot: root, source: source(),
        notes: [note({ content_md: '# 标题\n\n正文改了。\n', rev: 'r2' })], now: now + 2,
      });
      expect(changed.stats.changed).toBe(1);
      expect(changed.stats.unchanged).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('知识库元数据只计数，不入 catalog（正文 220030 不入库）', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-ima-'));
    try {
      const out = scanImaNotes({
        dataRoot: root, source: source(), notes: [note()],
        wiki: [{ knowledge_base_id: 'kb', title: '研报合集', media_type: 99, updated_at: null }],
        now: 1_800_000_000_000,
      });
      expect(out.stats.wiki_meta_registered).toBe(1);
      const catalog = new KbStore(root).loadCatalog();
      expect([...catalog.values()].every((d) => d.parser_v === IMA_PARSER_V)).toBe(true);
      expect([...catalog.keys()].some((k) => k.includes('研报合集'))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('dryRun 不落盘', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-ima-'));
    try {
      const out = scanImaNotes({
        dataRoot: root, source: source(), notes: [note()], dryRun: true, now: 1_800_000_000_000,
      });
      expect(out.stats.added).toBe(1);
      expect(new KbStore(root).loadCatalog().size).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('缺失笔记走 7 天宽限后才 deleted（与 P1 同口径）', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-ima-'));
    try {
      const day = 24 * 60 * 60 * 1000;
      const now = 1_800_000_000_000;
      scanImaNotes({ dataRoot: root, source: source(), notes: [note()], now });
      const first = scanImaNotes({ dataRoot: root, source: source(), notes: [], now: now + day });
      expect(first.staleDocIds).toEqual([]);
      expect(new KbStore(root).loadCatalog().get('ima:n-1')?.status).toBe('missing');
      const second = scanImaNotes({ dataRoot: root, source: source(), notes: [], now: now + 2 * day });
      expect(second.staleDocIds).toEqual(['ima:n-1']);
      const doc = new KbStore(root).loadCatalog().get('ima:n-1');
      expect(doc?.status).toBe('deleted');
      expect(doc?.purge_after).toBe(now + 2 * day + 30 * day);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('emptyImaStats 全零（不显示假成功）', () => {
    const s = emptyImaStats();
    expect(Object.values(s).every((v) => v === 0)).toBe(true);
  });
});
