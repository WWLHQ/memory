// P7 · IMA OpenAPI 调用层（POST + JSON；认证头 ima-openapi-clientid / ima-openapi-apikey）。
// 四条纪律（与飞书调用层同口径）：
// 1) 401/403 与 200002（Key 失效）**立即停**，不重试 —— 让用户去重新授权，而不是把账号打到风控；
// 2) 220030（正文无权限）不是失败重试项，直接映射 body_denied 并返回，绝不当「限流」反复打；
// 3) 429 尊重 Retry-After；5xx 退避重试 3 次（共 4 次尝试）；
// 4) 分页有 maxPages 硬封顶，避免无限翻页把配额烧光（配额未公开，按最坏情况自保）。
import {
  IMA_API_KEY_HEADER, IMA_CLIENT_ID_HEADER, IMA_MAX_PAGES, IMA_OPENAPI_BASE, IMA_PAGE_LIMIT,
  mapImaError, type ImaCredential, type ImaErrorCode, type ImaNoteProjection, type ImaWikiEntry,
} from './imaTypes.ts';

export interface ImaCallOptions {
  credential: ImaCredential;
  fetchImpl: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
  /** 5xx 重试次数（默认 3 → 共 4 次调用） */
  retries?: number;
  maxPages?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ImaResult<T> {
  ok: boolean;
  data?: T;
  code?: ImaErrorCode;
  message?: string;
  httpStatus?: number;
  attempts: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface RawEnvelope {
  code?: number | string;
  message?: string;
  msg?: string;
  data?: unknown;
}

/** 单次调用（含重试策略）；所有上层接口都走这里，禁止各处自己 fetch */
export async function callIma<T>(
  opts: ImaCallOptions,
  path: string,
  body: Record<string, unknown>,
  attempt = 1,
): Promise<ImaResult<T>> {
  const base = opts.baseUrl ?? IMA_OPENAPI_BASE;
  const url = `${base}/${path.replace(/^\//, '')}`;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const retries = opts.retries ?? 3;
  const sleep = opts.sleep ?? defaultSleep;

  if (!opts.credential.client_id || !opts.credential.api_key) {
    return { ok: false, code: 'auth_failed', message: 'missing_credential', attempts: 0 };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await opts.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [IMA_CLIENT_ID_HEADER]: opts.credential.client_id,
        [IMA_API_KEY_HEADER]: opts.credential.api_key,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    if (attempt <= retries) {
      await sleep(300 * attempt);
      return callIma<T>(opts, path, body, attempt + 1);
    }
    return { ok: false, code: 'network_error', message: 'fetch_failed', attempts: attempt };
  }
  clearTimeout(timer);

  if (res.status === 429) {
    if (attempt <= 2) {
      const retryAfter = Number(res.headers.get('retry-after') ?? '');
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * attempt;
      await sleep(wait);
      return callIma<T>(opts, path, body, attempt + 1);
    }
    return { ok: false, code: 'rate_limited', httpStatus: 429, attempts: attempt };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, code: 'auth_failed', httpStatus: res.status, attempts: attempt };
  }
  if (res.status >= 500) {
    if (attempt <= retries) {
      await sleep(400 * attempt);
      return callIma<T>(opts, path, body, attempt + 1);
    }
    return { ok: false, code: 'server_error', httpStatus: res.status, attempts: attempt };
  }

  let env: RawEnvelope;
  try {
    env = (await res.json()) as RawEnvelope;
  } catch {
    return { ok: false, code: 'bad_response', httpStatus: res.status, attempts: attempt };
  }
  const code = env.code;
  const numeric = typeof code === 'string' ? Number(code) : code;
  if (typeof numeric === 'number' && numeric !== 0) {
    const mapped = mapImaError(numeric, res.status);
    return {
      ok: false,
      code: mapped,
      message: env.message ?? env.msg ?? `code_${numeric}`,
      httpStatus: res.status,
      attempts: attempt,
    };
  }
  if (!res.ok) {
    return { ok: false, code: mapImaError(undefined, res.status), httpStatus: res.status, attempts: attempt };
  }
  return { ok: true, data: env.data as T, attempts: attempt, httpStatus: res.status };
}

/** 响应形态容错：官方返回键在不同接口不一致（note_list / notes / info_list） */
function pickArray(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    for (const key of ['note_list', 'notes', 'info_list', 'knowledge_list', 'items', 'list']) {
      const v = obj[key];
      if (Array.isArray(v)) return v;
    }
  }
  return [];
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v !== '') return v;
  }
  return null;
}

function pickNumber(obj: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

/** 单条笔记投影：正文取不到就是 null（用标题冒充正文属造假，禁止） */
function toNoteProjection(raw: unknown): ImaNoteProjection | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = pickString(obj, ['note_id', 'noteId', 'id', 'doc_id']);
  if (id === null) return null;
  const title = pickString(obj, ['title', 'name']) ?? '未命名笔记';
  const body = pickString(obj, ['content', 'markdown', 'content_md', 'text']);
  const updated = pickNumber(obj, ['update_time', 'updated_at', 'edit_time', 'mtime']);
  const folder = pickString(obj, ['folder_id', 'folderId', 'parent_id']);
  const rev = pickString(obj, ['revision', 'rev', 'version']) ?? String(updated ?? 0);
  return {
    note_id: id,
    title,
    content_md: body,
    rev,
    updated_at: updated ?? 0,
    folder_id: folder,
  };
}

/** 列笔记（分页续取，硬封顶） */
export async function collectNotes(
  opts: ImaCallOptions,
  args: { folderId?: string | null; limit?: number } = {},
): Promise<{ ok: boolean; code?: ImaErrorCode; notes: ImaNoteProjection[]; pages: number; truncated: boolean; message?: string }> {
  const maxPages = opts.maxPages ?? IMA_MAX_PAGES;
  const limit = args.limit ?? IMA_PAGE_LIMIT;
  const notes: ImaNoteProjection[] = [];
  let cursor = '';
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await callIma<unknown>(opts, 'openapi/note/v1/list_note_by_folder_id', {
      folder_id: args.folderId ?? '',
      cursor,
      limit,
    });
    if (!res.ok) {
      return { ok: false, code: res.code, notes, pages: page, truncated: false, message: res.message };
    }
    for (const raw of pickArray(res.data)) {
      const p = toNoteProjection(raw);
      if (p) notes.push(p);
    }
    const data = (res.data ?? {}) as Record<string, unknown>;
    const next = pickString(data, ['next_cursor', 'cursor', 'next']);
    const hasMore = data.has_more === true || data.hasMore === true;
    if (!next || next === cursor || (!hasMore && next === null)) break;
    cursor = next;
    if (page === maxPages) return { ok: true, notes, pages: page, truncated: true };
  }
  return { ok: true, notes, pages: Math.min(maxPages, Math.ceil(notes.length / limit) || 1), truncated: false };
}

/** 搜索笔记（标题级） */
export async function searchNotes(
  opts: ImaCallOptions,
  query: string,
  range: { start?: number; end?: number } = {},
): Promise<{ ok: boolean; code?: ImaErrorCode; notes: ImaNoteProjection[] }> {
  const res = await callIma<unknown>(opts, 'openapi/note/v1/search_note_book', {
    search_type: 0,
    query_info: { title: query },
    start: range.start ?? 0,
    end: range.end ?? 20,
  });
  if (!res.ok) return { ok: false, code: res.code, notes: [] };
  return { ok: true, notes: pickArray(res.data).map(toNoteProjection).filter((n): n is ImaNoteProjection => n !== null) };
}

/** 知识库元数据（标题级）：正文不在能力内，返回项只用于清单展示 */
export async function collectKnowledgeMeta(
  opts: ImaCallOptions,
  args: { knowledgeBaseId: string; limit?: number },
): Promise<{ ok: boolean; code?: ImaErrorCode; entries: ImaWikiEntry[] }> {
  const res = await callIma<unknown>(opts, 'openapi/wiki/v1/get_knowledge_list', {
    knowledge_base_id: args.knowledgeBaseId,
    cursor: '',
    limit: args.limit ?? IMA_PAGE_LIMIT,
  });
  if (!res.ok) return { ok: false, code: res.code, entries: [] };
  const entries: ImaWikiEntry[] = [];
  for (const raw of pickArray(res.data)) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const title = pickString(obj, ['title', 'name']);
    if (title === null) continue;
    entries.push({
      knowledge_base_id: args.knowledgeBaseId,
      title,
      media_type: pickNumber(obj, ['media_type', 'mediaType']) ?? 0,
      updated_at: pickNumber(obj, ['update_time', 'updated_at']),
    });
  }
  return { ok: true, entries };
}

/**
 * 尝试读知识库正文（预期失败，保留此函数是为了**运行时复核边界**而不是为了用）。
 * 220030 → body_denied；成功则说明官方能力有变化，调用方应更新能力矩阵与台账。
 */
export async function tryReadWikiBody(
  opts: ImaCallOptions,
  args: { mediaId: string },
): Promise<{ ok: boolean; code?: ImaErrorCode; markdown: string | null }> {
  const res = await callIma<unknown>(opts, 'openapi/wiki/v1/get_media_info', { media_id: args.mediaId });
  if (!res.ok) return { ok: false, code: res.code, markdown: null };
  const data = (res.data ?? {}) as Record<string, unknown>;
  const md = pickString(data, ['content', 'markdown', 'text']);
  return { ok: md !== null, code: md === null ? 'bad_response' : undefined, markdown: md };
}

/** 写回（P6 用；本批只有能力登记，未接自动写回） */
export async function importNote(
  opts: ImaCallOptions,
  content: string,
): Promise<{ ok: boolean; code?: ImaErrorCode; noteId: string | null }> {
  const res = await callIma<unknown>(opts, 'openapi/note/v1/import_doc', { content_format: 1, content });
  if (!res.ok) return { ok: false, code: res.code, noteId: null };
  const data = (res.data ?? {}) as Record<string, unknown>;
  return { ok: true, noteId: pickString(data, ['note_id', 'noteId', 'id']) };
}
