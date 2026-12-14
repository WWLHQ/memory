// P4 宿主层 · 从 Notion MCP 拉取页面并投影（KB-MOUNT v1 §5A）。
// 口径声明：官方 Remote MCP 的 search/fetch 返回结构以官方文档为准；本模块做**容错解析**，
// 认不出结构时返回空集合并给原因，绝不猜字段、不伪造页面正文。
import type { NotionMcpTransport } from '../core/memagent/knowledge/notionMcp.ts';
import type { NotionPageProjection } from '../core/memagent/knowledge/notionTypes.ts';

export interface CollectOptions {
  /** 最多收多少页（防止一次把整个工作区拉下来） */
  maxPages?: number;
  /** 已知 rev 表：doc_id → rev；命中且未变可不取正文（省调用） */
  knownRev?: Map<string, string>;
  /** 单页 fetch 失败不阻塞整批（§5A 单页失败隔离） */
  onPageError?: (pageId: string, detail: string) => void;
}

export interface CollectResult {
  pages: NotionPageProjection[];
  /** 解析不出结构时的说明（空 pages 时必有值） */
  note: string | null;
  fetched: number;
  failed: number;
}

interface RawPage {
  id?: unknown;
  title?: unknown;
  last_edited_time?: unknown;
  archived?: unknown;
  parent?: unknown;
  properties?: unknown;
  url?: unknown;
}

/** 从 search 结果里取页面数组：兼容 `results` / `pages` / 直接数组三种形状 */
export function readSearchResults(data: unknown): RawPage[] {
  if (Array.isArray(data)) return data as RawPage[];
  const d = (data ?? {}) as Record<string, unknown>;
  for (const key of ['results', 'pages', 'items']) {
    const v = d[key];
    if (Array.isArray(v)) return v as RawPage[];
  }
  return [];
}

/** 标题提取：兼容 `title` 字符串、`title` 数组、`properties.title.title[].plain_text` */
export function titleOf(page: RawPage): string {
  if (typeof page.title === 'string' && page.title.trim()) return page.title.trim();
  if (Array.isArray(page.title)) {
    const text = page.title
      .map((t) => (t && typeof t === 'object' ? String((t as { plain_text?: string }).plain_text ?? '') : ''))
      .join('')
      .trim();
    if (text) return text;
  }
  const props = page.properties as Record<string, unknown> | undefined;
  const titleProp = props?.title ?? props?.Title ?? props?.名称;
  if (titleProp && typeof titleProp === 'object') {
    const arr = (titleProp as { title?: unknown[] }).title;
    if (Array.isArray(arr)) {
      const text = arr
        .map((t) => (t && typeof t === 'object' ? String((t as { plain_text?: string }).plain_text ?? '') : ''))
        .join('')
        .trim();
      if (text) return text;
    }
  }
  return '';
}

/** fetch 结果转 Markdown：字符串直接用；结构化则取 content[].text 拼接 */
export function markdownOf(data: unknown): string {
  if (typeof data === 'string') return data;
  const d = data as { content?: unknown; markdown?: unknown; text?: unknown } | null;
  if (!d || typeof d !== 'object') return '';
  if (typeof d.markdown === 'string') return d.markdown;
  if (typeof d.text === 'string') return d.text;
  if (Array.isArray(d.content)) {
    return d.content
      .map((c) => (c && typeof c === 'object' ? String((c as { text?: string }).text ?? '') : ''))
      .join('\n')
      .trim();
  }
  return '';
}

/**
 * 拉一批页面：search 列页 → 逐页 fetch 取正文。
 * - 403 的单页记 failed 并跳过，其余继续（§5A 单页失败隔离）。
 * - 解析不出页面数组时返回空 + note，调用方据此显示「接口返回结构未识别」，不假装扫到 0 篇。
 */
export async function collectNotionPages(
  transport: NotionMcpTransport,
  opts: CollectOptions = {},
): Promise<CollectResult> {
  const maxPages = opts.maxPages ?? 200;
  const listed = await transport.call('search', { query: '', page_size: Math.min(maxPages, 100) });
  if (!listed.ok) {
    return { pages: [], note: listed.detail ?? `search 失败（${listed.code ?? 'unknown'}）`, fetched: 0, failed: 0 };
  }
  const raw = readSearchResults(listed.data).slice(0, maxPages);
  if (raw.length === 0) {
    return {
      pages: [],
      note: 'search 返回 0 条：若工作区确有页面，可能是 MCP 返回结构与本解析器不一致（见边界台账）',
      fetched: 0,
      failed: 0,
    };
  }

  const pages: NotionPageProjection[] = [];
  let fetched = 0;
  let failed = 0;
  for (const item of raw) {
    const id = typeof item.id === 'string' ? item.id : '';
    if (!id) {
      failed += 1;
      continue;
    }
    const title = titleOf(item) || id;
    const lastEdited = typeof item.last_edited_time === 'string' ? item.last_edited_time : new Date().toISOString();
    const archived = item.archived === true;

    // 已入库且 rev 未变：省一次 fetch（§5A 增量优先）
    if (opts.knownRev?.get(`notion:${id}`) === lastEdited) {
      pages.push({
        id, object: 'page', title, path: title, last_edited_time: lastEdited, markdown: '', archived, permissionDenied: false,
      });
      continue;
    }

    const detail = await transport.call('fetch', { id });
    if (!detail.ok) {
      failed += 1;
      opts.onPageError?.(id, detail.detail ?? detail.code ?? 'fetch 失败');
      pages.push({
        id, object: 'page', title, path: title, last_edited_time: lastEdited, markdown: '', archived,
        permissionDenied: detail.code === 'permission_denied',
      });
      continue;
    }
    fetched += 1;
    pages.push({
      id,
      object: 'page',
      title,
      path: title,
      last_edited_time: lastEdited,
      markdown: markdownOf(detail.data),
      archived,
      permissionDenied: false,
    });
  }
  return { pages, note: null, fetched, failed };
}
