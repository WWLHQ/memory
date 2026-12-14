// P7 · IMA 扫描编排（KB-MOUNT v1 §6 / §13.3）。
// 与 Notion/飞书同一套生命周期（active→missing→deleted→purged，7/30 天），差异只有两处，且都是**如实**处理：
// 1) 正文拿不到（content_md=null）：计入 skipped_no_body 并登记 seen —— 不建 doc、也不算 missing，
//    否则会把「读不到」变成「源里没了」，最后借能力边界删掉用户的文档；
// 2) 知识库（wiki）只登记标题级元数据（wiki_meta_registered），**不进 catalog、不入 chunk、不进向量**；
//    正文 220030 属官方设计边界，不用标题冒充正文。
import {
  KB_MISSING_GRACE_DAYS, KB_PURGE_AFTER_DAYS, KB_TOMBSTONE_DAYS,
  type DocumentClass, type KbDocument, type KbSource, type KbTombstone, type Sensitivity,
} from './types.ts';
import { KbStore } from './store.ts';
import { contentHash, normalizeContent } from './obsidianParse.ts';
import {
  emptyImaStats, type ImaCursor, type ImaNoteProjection, type ImaScanStats, type ImaWikiEntry,
} from './imaTypes.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** IMA 专用 parser 版本（与 Obsidian/Notion 区分，便于追溯来源） */
export const IMA_PARSER_V = 'kb-obsidian-v1-ima-v1';

export interface ImaScanOptions {
  dataRoot: string;
  source: KbSource;
  /** 本批笔记（宿主经 OpenAPI 拉取并投影；传输不在内核内） */
  notes: ImaNoteProjection[];
  /** 知识库元数据（只有标题级；默认空） */
  wiki?: ImaWikiEntry[];
  cursor?: ImaCursor;
  now?: number;
  dryRun?: boolean;
  metaFor?: (note: ImaNoteProjection) => Pick<ImaDocInput, 'docClass' | 'projectId' | 'sensitivity' | 'categoryHint'>;
}

export interface ImaScanOutcome {
  stats: ImaScanStats;
  changedDocs: KbDocument[];
  changedIds: string[];
  staleDocIds: string[];
  /** 正文不可读而跳过的笔记 id（上层展示「N 篇正文当前不可读」，不是失败） */
  noBodyIds: string[];
  cursor: ImaCursor;
}

export interface ImaDocInput {
  sourceId: string;
  note: ImaNoteProjection;
  docClass: DocumentClass;
  projectId: string;
  sensitivity: Sensitivity;
  categoryHint: string | null;
  now: number;
}

function titleSlug(title: string): string {
  return title.trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 80) || 'untitled';
}

export function imaExternalId(note: Pick<ImaNoteProjection, 'note_id'>): string {
  return note.note_id;
}

/** rev：优先显式 revision，否则 updated_at（缺省 0 时必须配 hash 才能判未变） */
export function imaRevOf(note: Pick<ImaNoteProjection, 'rev' | 'updated_at'>): string {
  return `${note.rev}|${note.updated_at}`;
}

export function noteToDocument(input: ImaDocInput): KbDocument {
  const { note, sourceId, now } = input;
  const markdown = note.content_md ?? '';
  const normalized = normalizeContent(markdown);
  return {
    doc_id: `ima:${imaExternalId(note)}`,
    source_id: sourceId,
    external_id: imaExternalId(note),
    path: `${titleSlug(note.title)}.md`,
    title: note.title || titleSlug(note.note_id),
    class: input.docClass,
    project_id: input.projectId,
    category_hint: input.categoryHint,
    sensitivity: input.sensitivity,
    content_hash: contentHash(markdown),
    rev: imaRevOf(note),
    size: Buffer.byteLength(normalized, 'utf8'),
    mtime_ms: note.updated_at || now,
    status: 'active',
    missing_count: 0,
    first_seen_at: now,
    last_seen_at: now,
    deleted_at: null,
    purge_after: null,
    parser_v: IMA_PARSER_V,
  };
}

/** 增量判定：rev && hash **双命中**才算未变（与 P4 同一坑：只判 hash 会漏时间戳变更，只判 rev 会误重扫） */
export function noteUnchanged(
  prev: Pick<KbDocument, 'rev' | 'content_hash'> | undefined,
  note: ImaNoteProjection,
): boolean {
  if (!prev) return false;
  if (note.content_md === null) return false;
  return prev.rev === imaRevOf(note) && prev.content_hash === contentHash(note.content_md);
}

/** 缺失删除判定（与 P1/P4 同口径，2 次缺失或首缺满 7 天） */
export function shouldDeleteImaDoc(
  doc: Pick<KbDocument, 'missing_count' | 'last_seen_at'>,
  now: number,
): boolean {
  const nextMissing = doc.missing_count + 1;
  const missingDays = (now - doc.last_seen_at) / DAY_MS;
  return nextMissing >= 2 || missingDays >= KB_MISSING_GRACE_DAYS;
}

export function scanImaNotes(opts: ImaScanOptions): ImaScanOutcome {
  const now = opts.now ?? Date.now();
  const prevCursor: ImaCursor = opts.cursor ?? { folder_id: null, cursor: null, scanned_at: null };
  const store = new KbStore(opts.dataRoot);
  store.ensure();
  const catalog = store.loadCatalog();
  const stats = emptyImaStats();
  const changedDocs: KbDocument[] = [];
  const changedIds: string[] = [];
  const staleDocIds: string[] = [];
  const noBodyIds: string[] = [];
  const seen = new Set<string>();
  const sourceDocs = [...catalog.values()].filter(
    (d) => d.source_id === opts.source.source_id && d.parser_v === IMA_PARSER_V,
  );

  for (const note of opts.notes) {
    stats.notes_seen += 1;
    const docId = `ima:${imaExternalId(note)}`;
    // 正文不可读：登记 seen（防被当缺失），建 doc 会把标题当正文，禁止
    if (note.content_md === null) {
      seen.add(docId);
      stats.skipped_no_body += 1;
      noBodyIds.push(note.note_id);
      continue;
    }
    seen.add(docId);
    const prev = catalog.get(docId);
    if (noteUnchanged(prev, note)) {
      stats.unchanged += 1;
      continue;
    }
    const meta = opts.metaFor?.(note) ?? { docClass: 'note' as DocumentClass, projectId: 'inbox', sensitivity: 'team' as Sensitivity, categoryHint: null };
    const doc = noteToDocument({ sourceId: opts.source.source_id, note, now, ...meta });
    if (prev) {
      doc.first_seen_at = prev.first_seen_at;
      stats.changed += 1;
    } else {
      stats.added += 1;
    }
    changedDocs.push(doc);
    changedIds.push(docId);
    if (!opts.dryRun) catalog.set(docId, doc);
  }

  // 知识库元数据：只计数，不入 catalog（正文 220030 未开放）
  stats.wiki_meta_registered = (opts.wiki ?? []).length;

  const tombstones: KbTombstone[] = [];
  for (const doc of sourceDocs) {
    if (seen.has(doc.doc_id)) continue;
    if (doc.status !== 'active' && doc.status !== 'missing') continue;
    const del = shouldDeleteImaDoc(doc, now);
    if (del) staleDocIds.push(doc.doc_id);
    if (!opts.dryRun) {
      doc.missing_count += 1;
      if (del) {
        doc.status = 'deleted';
        doc.deleted_at = now;
        doc.purge_after = now + KB_PURGE_AFTER_DAYS * DAY_MS;
        tombstones.push({
          entity: 'document', id: doc.doc_id, deleted_at: now,
          reason: 'ima_missing', purge_after: now + KB_TOMBSTONE_DAYS * DAY_MS,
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

  stats.duration_ms = Date.now() - now;
  return {
    stats,
    changedDocs,
    changedIds,
    staleDocIds,
    noBodyIds,
    cursor: {
      folder_id: opts.notes[0]?.folder_id ?? prevCursor.folder_id,
      cursor: null,
      scanned_at: now,
    },
  };
}
