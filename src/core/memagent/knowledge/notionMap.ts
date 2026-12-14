// P4 · Notion 页面 → document/chunk 映射（KB-MOUNT v1 §5A）。
// §5A：page/database/block → document/chunk；external_id=page_id；rev=last_edited_time；路径按页面层级。
// 纯函数：不持有 token、不发网络；Markdown 复用 P1 splitter 生成 HeadingSection 供 chunker/split 用。

import { createHash } from 'node:crypto';
import { splitByHeadings, normalizeContent, type HeadingSection } from './obsidianParse.ts';
import { KB_PARSER_V } from './types.ts';
import type { KbDocument, DocumentClass, Sensitivity } from './types.ts';
import type { NotionPageProjection } from './notionTypes.ts';

/** Notion 专用 parser 版本（与 Obsidian 区分，便于追溯来源） */
export const NOTION_PARSER_V = `${KB_PARSER_V}-notion-v1`;

/** external_id = page_id（§5A）；这里保持原样，不做路径化 */
export function externalIdOf(page: Pick<NotionPageProjection, 'id'>): string {
  return page.id;
}

/** rev = last_edited_time（§5A）；用 ISO 串做快路径版本号，不混 mtime-size */
export function notionRevOf(page: Pick<NotionPageProjection, 'last_edited_time'>): string {
  return page.last_edited_time;
}

/** 规范化正文 hash（去 BOM/CRLF/行尾空白），与 P1 同口径 */
export function notionContentHash(markdown: string): string {
  return createHash('sha256').update(normalizeContent(markdown)).digest('hex');
}

/** 标题 slug（仅用于根页面路径拼接，不改 external_id） */
function titleSlug(title: string): string {
  return title.trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 80) || 'untitled';
}

/** 页面层级路径：父链已由宿主拼好则直接用；否则用 title slug 兜底（§5A 路径按页面层级） */
export function pathOf(page: NotionPageProjection): string {
  if (page.path && page.path.trim()) {
    return page.path.replace(/^\/+|\/+$/g, '');
  }
  return `${titleSlug(page.title)}.md`;
}

export interface NotionDocInput {
  sourceId: string;
  page: NotionPageProjection;
  /** 文档分类（由上层 frontmatter-equivalent 规则判定；Notion 无 frontmatter，默认 note） */
  docClass: DocumentClass;
  projectId: string;
  sensitivity: Sensitivity;
  categoryHint: string | null;
  now: number;
}

/** 页面 → KbDocument（status 由上层按 archived/权限覆盖；此处默认 active） */
export function pageToDocument(input: NotionDocInput): KbDocument {
  const { page, sourceId, now } = input;
  const normalized = normalizeContent(page.markdown);
  return {
    doc_id: `notion:${externalIdOf(page)}`,
    source_id: sourceId,
    external_id: externalIdOf(page),
    path: pathOf(page),
    title: page.title || titleSlug(page.id),
    class: input.docClass,
    project_id: input.projectId,
    category_hint: input.categoryHint,
    sensitivity: input.sensitivity,
    content_hash: notionContentHash(page.markdown),
    rev: notionRevOf(page),
    size: Buffer.byteLength(normalized, 'utf8'),
    mtime_ms: Date.parse(page.last_edited_time) || now,
    status: 'active',
    missing_count: 0,
    first_seen_at: now,
    last_seen_at: now,
    deleted_at: null,
    purge_after: null,
    parser_v: NOTION_PARSER_V,
  };
}

/** Markdown → HeadingSection[]（复用 P1 splitter，保证与 Obsidian 分块口径一致） */
export function pageToSections(page: NotionPageProjection): HeadingSection[] {
  const body = normalizeContent(page.markdown);
  const sections = splitByHeadings(body, page.title || page.id);
  return sections;
}

/** 判定两页在增量语义下是否未变（rev 优先，hash 兜底；§5A last_edited_time 增量） */
export function pageUnchanged(
  prev: Pick<KbDocument, 'rev' | 'content_hash'> | undefined,
  page: NotionPageProjection,
): boolean {
  if (!prev) return false;
  // rev 为主信号，hash 为防御兜底：两者都命中才算未变。
  // 只判 hash 会让「改了 last_edited_time 但正文恰好相同」漏过；只判 rev 会在 rev 缺失时误重扫。
  return prev.rev === notionRevOf(page)
    && prev.content_hash === notionContentHash(page.markdown);
}
