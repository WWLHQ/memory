// P4 · Notion 只读扫描编排（KB-MOUNT v1 §5A）。
// §5A：增量优先 last_edited_time + 本地游标；403=permission_denied 不删已有条目；
//       归档/不可见=删除，7 天 deleted、30 天清除；OAuth 过期暂停不删数据。
// 复用 P1 的删除生命周期常量与 KbStore；不直接写 Memory 主表（提炼仍走 P1 ingest）。

import {
  KB_MISSING_GRACE_DAYS,
  KB_PURGE_AFTER_DAYS,
  KB_TOMBSTONE_DAYS,
  type KbDocument,
  type KbTombstone,
  type KbSource,
} from './types.ts';
import { KbStore } from './store.ts';
import {
  emptyNotionStats,
  type NotionCursor,
  type NotionPageProjection,
  type NotionScanStats,
} from './notionTypes.ts';
import { pageToDocument, pageUnchanged, type NotionDocInput } from './notionMap.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface NotionScanOptions {
  dataRoot: string;
  source: KbSource;
  /** 本批页面（由宿主经 MCP search/fetch 拉取并投影；传输不在内核内） */
  pages: NotionPageProjection[];
  /** Notion 增量游标（由宿主持久化；不塞进 KbSource.cursor 的通用结构） */
  cursor?: NotionCursor;
  now?: number;
  dryRun?: boolean;
  /** 由上层按 Notion 页面属性判定的分类/项目/敏感级（默认规则：note/inbox/team） */
  metaFor?: (page: NotionPageProjection) => Pick<NotionDocInput, 'docClass' | 'projectId' | 'sensitivity' | 'categoryHint'>;
}

export interface NotionScanOutcome {
  stats: NotionScanStats;
  /** 需要交给 P1 ingest 的文档（新增/变更）；未变的不产出，避免快路径误导 */
  changedDocs: KbDocument[];
  changedIds: string[];
  /** 归档/权限导致的 stale 条目 doc_id（上层标 stale，不删 Memory，§2.4 不变量 2） */
  staleDocIds: string[];
  cursor: NotionCursor;
}

function defaultMeta(): Pick<NotionDocInput, 'docClass' | 'projectId' | 'sensitivity' | 'categoryHint'> {
  return { docClass: 'note', projectId: 'inbox', sensitivity: 'team', categoryHint: null };
}

/** 归档/不可见/权限拒绝是否触发 7 天宽限（与 P1 scanner 同一口径） */
export function shouldDeleteDoc(
  doc: Pick<KbDocument, 'missing_count' | 'last_seen_at'>,
  now: number,
): boolean {
  const nextMissing = doc.missing_count + 1;
  const missingDays = (now - doc.last_seen_at) / DAY_MS;
  return nextMissing >= 2 || missingDays >= KB_MISSING_GRACE_DAYS;
}

/**
 * 扫描一批 Notion 页面（纯内核编排）。
 * - 权限拒绝页：标 permission_denied，绝不动已有 document/条目（§5A）。
 * - 未变页：rev 或 hash 命中即 skip，不重复产出 chunk/item。
 * - 缺失页（本批未见）：走 active→missing→deleted→purged，条目标 stale 不删 Memory。
 */
export function scanNotionPages(opts: NotionScanOptions): NotionScanOutcome {
  const now = opts.now ?? Date.now();
  const prevCursor: NotionCursor = opts.cursor ?? { last_edited_time: null, last_page_id: null, scanned_at: null };
  const store = new KbStore(opts.dataRoot);
  store.ensure();
  const catalog = store.loadCatalog();
  const stats = emptyNotionStats();
  const changedDocs: KbDocument[] = [];
  const changedIds: string[] = [];
  const staleDocIds: string[] = [];
  const seen = new Set<string>();
  const sourceDocs = [...catalog.values()].filter(
    (d) => d.source_id === opts.source.source_id && d.parser_v?.includes('notion'),
  );

  for (const page of opts.pages) {
    stats.scanned += 1;
    if (page.permissionDenied) {
      stats.permissionDenied += 1;
      continue;
    }
    const docId = `notion:${page.id}`;
    seen.add(docId);
    const prev = catalog.get(docId);
    if (pageUnchanged(prev, page)) {
      stats.unchanged += 1;
      continue;
    }
    const meta = opts.metaFor?.(page) ?? defaultMeta();
    const doc = pageToDocument({
      sourceId: opts.source.source_id,
      page,
      now,
      ...meta,
    });
    if (prev) {
      doc.first_seen_at = prev.first_seen_at;
      stats.updated += 1;
    } else {
      stats.created += 1;
    }
    if (page.archived) {
      doc.status = 'deleted';
      doc.deleted_at = now;
      doc.purge_after = now + KB_PURGE_AFTER_DAYS * DAY_MS;
      stats.archived += 1;
      changedIds.push(docId);
      staleDocIds.push(docId);
    } else {
      changedDocs.push(doc);
      changedIds.push(docId);
    }
    if (!opts.dryRun) catalog.set(docId, doc);
  }

  // 缺失 / 删除 / 清除（§5A 与 P1 §3.7 同口径）
  const tombstones: KbTombstone[] = [];
  for (const doc of sourceDocs) {
    if (seen.has(doc.doc_id)) continue;
    if (doc.status !== 'active' && doc.status !== 'missing') continue;
    const del = shouldDeleteDoc(doc, now);
    // staleDocIds 是只读结果，dryRun 也要回报（供上层预览「哪些条目会因源缺失被降权」）；写入才受 dryRun 闸。
    if (del) staleDocIds.push(doc.doc_id);
    if (!opts.dryRun) {
      doc.missing_count += 1;
      if (del) {
        doc.status = 'deleted';
        doc.deleted_at = now;
        doc.purge_after = now + KB_PURGE_AFTER_DAYS * DAY_MS;
        tombstones.push({
          entity: 'document',
          id: doc.doc_id,
          deleted_at: now,
          reason: 'notion_missing',
          purge_after: now + KB_TOMBSTONE_DAYS * DAY_MS,
        });
      } else {
        doc.status = 'missing';
      }
      catalog.set(doc.doc_id, doc);
    }
  }
  for (const doc of sourceDocs) {
    if (doc.status !== 'deleted' || doc.purge_after === null || now < doc.purge_after) continue;
    if (!opts.dryRun) {
      doc.status = 'purged';
      catalog.set(doc.doc_id, doc);
    }
  }

  if (!opts.dryRun) {
    store.saveCatalog(catalog);
    if (tombstones.length > 0) store.appendTombstones(tombstones);
  }

  const last = opts.pages.reduce<NotionPageProjection | null>(
    (acc, p) => (!acc || p.last_edited_time > acc.last_edited_time ? p : acc),
    null,
  );
  return {
    stats,
    changedDocs,
    changedIds,
    staleDocIds,
    cursor: {
      last_edited_time: last?.last_edited_time ?? prevCursor.last_edited_time,
      last_page_id: last?.id ?? null,
      scanned_at: now,
    },
  };
}

/**
 * 增量判定：只保留 last_edited_time > 游标（同刻用 page_id 稳定排序）的页。
 * 全量对账兜底：传 cursor=null 时不过滤（§5A）。
 */
export function pagesSinceCursor(
  pages: NotionPageProjection[],
  cursor: NotionCursor,
): NotionPageProjection[] {
  const since = cursor.last_edited_time;
  if (since === null) return [...pages];
  const sincePage = cursor.last_page_id ?? '';
  return pages
    .filter((p) => p.last_edited_time > since
      || (p.last_edited_time === since && p.id > sincePage))
    .sort((a, b) => a.last_edited_time.localeCompare(b.last_edited_time) || a.id.localeCompare(b.id));
}
