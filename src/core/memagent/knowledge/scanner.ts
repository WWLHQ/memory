// 增量扫描编排（KB-MOUNT v1 §3.6 / §3.7）。
// 职责边界：本模块只读写旁表（knowledge/），产出「待写主表的条目」交给 ingest；
// 绝不写 vault、绝不直接改 Memory 主表。
// 关键取舍：
// - 快路径只 stat 不读文件（mtime+size 未变即跳过）；
// - 重命名按 content_hash 识别，保留 doc_id / chunk_id，只更新 path（§3.7）；
// - 源删除只标 stale、降权，不删 Memory 条目（§2.4 不变量 2）；
// - 每批一个事务、游标只随成功批次前进（§2.4 不变量 4）。
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { classifyDocument, isOptOut, isPrivate, mapCategory, producesItems, resolveProjectId, usesPostmortemTemplate } from './classify.ts';
import { chunkDocument } from './chunker.ts';
import { parseFrontmatter, resolveTitle, splitByHeadings } from './obsidianParse.ts';
import { listVaultFiles, revOf, scanOneFile } from './obsidianScan.ts';
import { splitDocument } from './split.ts';
import { chunkIdOf } from './chunker.ts';
import { ulid } from '../ulid.ts';
import { KbStore } from './store.ts';
import { touchSourceScan } from './sourceConfig.ts';
import {
  KB_MISSING_GRACE_DAYS,
  KB_PARSER_V,
  KB_PURGE_AFTER_DAYS,
  KB_TOMBSTONE_DAYS,
  KB_SPLIT_V,
} from './types.ts';
import type {
  DocumentStatus,
  KbChunk,
  KbDocument,
  KbItem,
  KbScanStats,
  KbSource,
  KbTombstone,
} from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 每批文件数与最长等待（§3.6 第 5 条：每批 200 份或 5 分钟） */
const BATCH_FILES = 200;
const BATCH_MS = 5 * 60 * 1000;

export interface ScanOptions {
  dataRoot: string;
  source: KbSource;
  /** 试扫（§3.2 第 5 步）：只统计，不写任何文件、不产条目 */
  dryRun?: boolean;
  now?: number;
  /** 生成 doc_id / item_id 的注入点（测试可固定） */
  newId?: () => string;
  /** 扫描发起进程 pid（锁归属） */
  pid?: number;
}

/** 待写主表的条目（由 ingest 消费） */
export interface PendingItem {
  item: KbItem;
  doc: KbDocument;
}

export interface ScanOutcome {
  stats: KbScanStats;
  pending: PendingItem[];
  /** 本次需要标 stale 的 mem_id 或 item_id（源被删除/大改） */
  staleItemIds: string[];
  /** 锁未取到时的持有者 pid */
  lockedBy: number | null;
}

/** 空统计 */
function emptyStats(): KbScanStats {
  return {
    scanned: 0,
    added: 0,
    changed: 0,
    unchanged: 0,
    renamed: 0,
    missing: 0,
    deleted: 0,
    excluded: {},
    chunks: 0,
    items_candidate: 0,
    items_rejected: 0,
    duration_ms: 0,
  };
}

/** 累加排除原因分布 */
function bumpExcluded(stats: KbScanStats, status: DocumentStatus): void {
  stats.excluded[status] = (stats.excluded[status] ?? 0) + 1;
}

/** 新建文档目录项 */
function newDocument(input: {
  docId: string;
  sourceId: string;
  relPath: string;
  now: number;
  size: number;
  mtimeMs: number;
  contentHash: string;
  title: string;
  cls: KbDocument['class'];
  projectId: string;
  categoryHint: string | null;
  sensitivity: KbDocument['sensitivity'];
  status: DocumentStatus;
}): KbDocument {
  return {
    doc_id: input.docId,
    source_id: input.sourceId,
    external_id: input.relPath,
    path: input.relPath,
    title: input.title,
    class: input.cls,
    project_id: input.projectId,
    category_hint: input.categoryHint,
    sensitivity: input.sensitivity,
    content_hash: input.contentHash,
    rev: revOf(input.mtimeMs, input.size),
    size: input.size,
    mtime_ms: input.mtimeMs,
    status: input.status,
    missing_count: 0,
    first_seen_at: input.now,
    last_seen_at: input.now,
    deleted_at: null,
    purge_after: null,
    parser_v: KB_PARSER_V,
  };
}

/**
 * 扫描一个 source。
 * dryRun=true 时不落任何文件（试扫只回统计），供 UI「N 份文档、预计 M 条、排除原因分布」。
 */
export async function scanSource(opts: ScanOptions): Promise<ScanOutcome> {
  const started = Date.now();
  const now = opts.now ?? started;
  const newId = opts.newId ?? (() => ulid());
  const pid = opts.pid ?? process.pid;
  const store = new KbStore(opts.dataRoot);
  const stats = emptyStats();

  if (!opts.dryRun) {
    store.ensure();
    const lock = store.tryAcquireLock(pid, now);
    if (!lock.ok) {
      return { stats, pending: [], staleItemIds: [], lockedBy: lock.heldBy };
    }
  }

  try {
    const { files } = await listVaultFiles(opts.source.root, opts.source.policy.includeTxt);
    const catalog = store.loadCatalog();
    const byPath = new Map<string, KbDocument>();
    for (const doc of catalog.values()) {
      if (doc.source_id === opts.source.source_id) byPath.set(doc.path, doc);
    }
    // content_hash → doc（仅 active，用于重命名识别；同 hash 多份取第一条）
    const byHash = new Map<string, KbDocument>();
    for (const doc of byPath.values()) {
      if (doc.status === 'active' && doc.content_hash !== '') {
        if (!byHash.has(doc.content_hash)) byHash.set(doc.content_hash, doc);
      }
    }

    const pending: PendingItem[] = [];
    const staleItemIds: string[] = [];
    const newChunks: KbChunk[] = [];
    const newItems: KbItem[] = [];
    const touched = new Map<string, KbDocument>();
    const seenPaths = new Set<string>();

    let batchStart = started;
    let batchCount = 0;

    const commitBatch = (): void => {
      if (opts.dryRun) return;
      stats.chunks += newChunks.length;
      store.appendChunks(newChunks.splice(0, newChunks.length));
      store.appendItems(newItems.splice(0, newItems.length));
      store.saveCatalog(catalog);
      const state = store.loadState();
      state.last_commit_seq += 1;
      state.last_scan_at = now;
      state.last_stats = { ...stats, duration_ms: Date.now() - started };
      store.saveState(state);
      batchStart = Date.now();
      batchCount = 0;
    };

    for (const relPath of files) {
      stats.scanned += 1;
      seenPaths.add(relPath);
      batchCount += 1;

      const existing = byPath.get(relPath);
      const abs = join(opts.source.root, ...relPath.split('/'));

      // 快路径：mtime+size 未变且上次是 active → 只更新 last_seen_at（§3.6 第 2 条）
      try {
        const st = await fs.stat(abs);
        if (
          existing
          && existing.status === 'active'
          && existing.rev === revOf(st.mtimeMs, st.size)
        ) {
          existing.last_seen_at = now;
          existing.missing_count = 0;
          touched.set(existing.doc_id, existing);
          stats.unchanged += 1;
          if (batchCount >= BATCH_FILES || Date.now() - batchStart >= BATCH_MS) commitBatch();
          continue;
        }
      } catch {
        // stat 失败交给 scanOneFile 统一判状态
      }

      const scanned = await scanOneFile(opts.source.root, relPath);
      // 读时变更：本轮丢弃，不动 catalog（§3.6 第 8 条）
      if (scanned.discard === true) continue;

      // 非可读状态：只记状态，不入 chunk
      if (scanned.status !== 'active' || scanned.normalized === null || scanned.content_hash === null) {
        bumpExcluded(stats, scanned.status);
        if (!opts.dryRun) {
          if (existing) {
            existing.status = scanned.status;
            existing.size = scanned.size;
            existing.mtime_ms = scanned.mtime_ms;
            existing.last_seen_at = now;
            touched.set(existing.doc_id, existing);
          } else {
            const doc = newDocument({
              docId: newId(),
              sourceId: opts.source.source_id,
              relPath,
              now,
              size: scanned.size,
              mtimeMs: scanned.mtime_ms,
              contentHash: '',
              title: relPath.split('/').pop() ?? relPath,
              cls: 'note',
              projectId: 'inbox',
              categoryHint: null,
              sensitivity: 'team',
              status: scanned.status,
            });
            catalog.set(doc.doc_id, doc);
            byPath.set(relPath, doc);
          }
        }
        if (batchCount >= BATCH_FILES || Date.now() - batchStart >= BATCH_MS) commitBatch();
        continue;
      }

      // 解析 frontmatter：private / optout 在读正文后判定，且 private 绝不入 chunk（§2.4 不变量 3）
      const fm = parseFrontmatter(scanned.normalized);
      if (isOptOut(fm.data)) {
        bumpExcluded(stats, 'excluded_optout');
        if (!opts.dryRun) {
          const doc = existing ?? newDocument({
            docId: newId(),
            sourceId: opts.source.source_id,
            relPath,
            now,
            size: scanned.size,
            mtimeMs: scanned.mtime_ms,
            contentHash: scanned.content_hash,
            title: relPath.split('/').pop() ?? relPath,
            cls: 'note',
            projectId: 'inbox',
            categoryHint: null,
            sensitivity: 'team',
            status: 'excluded_optout',
          });
          doc.status = 'excluded_optout';
          doc.content_hash = scanned.content_hash;
          doc.last_seen_at = now;
          catalog.set(doc.doc_id, doc);
          byPath.set(relPath, doc);
          touched.set(doc.doc_id, doc);
        }
        continue;
      }

      const sections = splitByHeadings(fm.body, relPath.split('/').pop() ?? relPath);
      const title = resolveTitle(fm.data, sections, relPath);
      const classification = classifyDocument({ path: relPath, title, frontmatter: fm.data });

      if (isPrivate(fm.data)) {
        bumpExcluded(stats, 'excluded_private');
        if (!opts.dryRun) {
          const doc = existing ?? newDocument({
            docId: newId(),
            sourceId: opts.source.source_id,
            relPath,
            now,
            size: scanned.size,
            mtimeMs: scanned.mtime_ms,
            contentHash: scanned.content_hash,
            title,
            cls: classification.class,
            projectId: resolveProjectId(fm.data, relPath),
            categoryHint: null,
            sensitivity: 'private',
            status: 'excluded_private',
          });
          doc.status = 'excluded_private';
          doc.sensitivity = 'private';
          doc.content_hash = scanned.content_hash;
          doc.size = scanned.size;
          doc.mtime_ms = scanned.mtime_ms;
          doc.title = title;
          doc.class = classification.class;
          doc.last_seen_at = now;
          doc.missing_count = 0;
          catalog.set(doc.doc_id, doc);
          byPath.set(relPath, doc);
          touched.set(doc.doc_id, doc);
        }
        continue;
      }

      // 分类白名单未勾选 → 记 excluded_optout（保留目录，不产条目、不入 chunk）
      if (!opts.source.policy.classes.includes(classification.class)) {
        bumpExcluded(stats, 'excluded_optout');
        if (!opts.dryRun) {
          const doc = existing ?? newDocument({
            docId: newId(),
            sourceId: opts.source.source_id,
            relPath,
            now,
            size: scanned.size,
            mtimeMs: scanned.mtime_ms,
            contentHash: scanned.content_hash,
            title,
            cls: classification.class,
            projectId: resolveProjectId(fm.data, relPath),
            categoryHint: typeof fm.data.type === 'string' ? fm.data.type : null,
            sensitivity: 'team',
            status: 'excluded_optout',
          });
          doc.status = 'excluded_optout';
          doc.content_hash = scanned.content_hash;
          doc.size = scanned.size;
          doc.mtime_ms = scanned.mtime_ms;
          doc.last_seen_at = now;
          doc.missing_count = 0;
          catalog.set(doc.doc_id, doc);
          byPath.set(relPath, doc);
          touched.set(doc.doc_id, doc);
        }
        continue;
      }

      // 重命名识别（§3.7）：新路径 + 已有同 content_hash 的 active 文档 → 复用 doc_id
      const renamedFrom = existing === undefined ? byHash.get(scanned.content_hash) : undefined;
      const doc: KbDocument = existing ?? renamedFrom ?? newDocument({
        docId: newId(),
        sourceId: opts.source.source_id,
        relPath,
        now,
        size: scanned.size,
        mtimeMs: scanned.mtime_ms,
        contentHash: scanned.content_hash,
        title,
        cls: classification.class,
        projectId: resolveProjectId(fm.data, relPath),
        categoryHint: typeof fm.data.type === 'string' ? fm.data.type : null,
        sensitivity: 'team',
        status: 'active',
      });

      const isRename = renamedFrom !== undefined;
      const isChange = existing !== undefined && existing.content_hash !== scanned.content_hash;
      if (isRename) stats.renamed += 1;
      else if (isChange) stats.changed += 1;
      else if (existing === undefined) stats.added += 1;
      else stats.unchanged += 1;

      if (!opts.dryRun) {
        doc.external_id = relPath;
        doc.path = relPath;
        doc.title = title;
        doc.class = classification.class;
        doc.project_id = resolveProjectId(fm.data, relPath);
        doc.category_hint = typeof fm.data.type === 'string' ? fm.data.type : null;
        doc.sensitivity = 'team';
        doc.content_hash = scanned.content_hash;
        doc.rev = revOf(scanned.mtime_ms, scanned.size);
        doc.size = scanned.size;
        doc.mtime_ms = scanned.mtime_ms;
        doc.status = 'active';
        doc.missing_count = 0;
        doc.deleted_at = null;
        doc.purge_after = null;
        doc.last_seen_at = now;
        doc.parser_v = KB_PARSER_V;
        catalog.set(doc.doc_id, doc);
        byPath.set(relPath, doc);
        byHash.set(scanned.content_hash, doc);
        touched.set(doc.doc_id, doc);
      }

      // 分块（手册也分块：可检索但不产条目，§3.4）
      const drafts = chunkDocument(sections);
      for (const draft of drafts) {
        const chunkId = chunkIdOf(doc.doc_id, draft.heading_path, draft.ordinal, draft.text_hash);
        if (!opts.dryRun) {
          newChunks.push({
            chunk_id: chunkId,
            doc_id: doc.doc_id,
            ordinal: draft.ordinal,
            heading_path: draft.heading_path,
            heading_level: draft.heading_level,
            text: draft.text,
            text_hash: draft.text_hash,
            token_count: draft.token_count,
            token_count_src: draft.token_count_src,
            chunker_v: draft.chunker_v,
            // P1 不产向量，统一 pending；P2 才把 ready 写回（§4.4）
            vector_status: 'pending',
            vector_model: null,
            vector_dim: null,
            vec_offset: null,
          });
        }
      }

      // 拆条（仅 spec/postmortem/note；manual 只登记，§3.4）
      if (producesItems(classification.class)) {
        const category = mapCategory(fm.data, classification.class);
        const confidence = classification.class === 'spec' || classification.class === 'postmortem' ? 0.7 : 0.5;
        const split = splitDocument({
          docId: doc.doc_id,
          docClass: classification.class,
          category,
          sections,
          confidence,
        });
        stats.items_candidate += split.items.length;
        stats.items_rejected += split.rejected.length;

        for (const draft of split.items) {
          const chunk = drafts.find((c) => c.heading_path === draft.section_path);
          const chunkId = chunk
            ? chunkIdOf(doc.doc_id, chunk.heading_path, chunk.ordinal, chunk.text_hash)
            : null;
          if (opts.dryRun) continue;
          const item: KbItem = {
            item_id: newId(),
            doc_id: doc.doc_id,
            chunk_id: chunkId,
            conclusion: draft.conclusion,
            reason: draft.reason,
            conditions: draft.conditions,
            quote: draft.quote,
            heading_path: draft.section_path,
            category: draft.category,
            confidence: draft.confidence,
            item_hash: draft.item_hash,
            gate_status: 'validated',
            reject_reason: draft.flags.includes('template_incomplete') ? 'template_incomplete' : null,
            mem_id: null,
          };
          newItems.push(item);
          pending.push({ item, doc });
        }
      }

      if (batchCount >= BATCH_FILES || Date.now() - batchStart >= BATCH_MS) commitBatch();
    }

    // ---- 缺失 / 删除 / 清除（§3.7）----
    const tombstones: KbTombstone[] = [];
    for (const doc of byPath.values()) {
      if (seenPaths.has(doc.path)) continue;
      if (doc.status !== 'active' && doc.status !== 'missing') continue;

      stats.missing += 1;
      const nextMissing = doc.missing_count + 1;
      const missingDays = (now - doc.last_seen_at) / DAY_MS;
      // 连续 2 次全量缺失，或首次缺失满 7 天 → deleted
      const shouldDelete = nextMissing >= 2 || missingDays >= KB_MISSING_GRACE_DAYS;

      if (!opts.dryRun) {
        doc.missing_count = nextMissing;
        if (shouldDelete) {
          doc.status = 'deleted';
          doc.deleted_at = now;
          doc.purge_after = now + KB_PURGE_AFTER_DAYS * DAY_MS;
          stats.deleted += 1;
          tombstones.push({
            entity: 'document',
            id: doc.doc_id,
            deleted_at: now,
            reason: 'source_missing',
            purge_after: now + KB_TOMBSTONE_DAYS * DAY_MS,
          });
          // 该文档已写入的条目全部标 stale（不删 Memory，只降权，§2.4 不变量 2）
          for (const item of store.loadItems()) {
            if (item.doc_id === doc.doc_id && item.gate_status === 'written') {
              staleItemIds.push(item.item_id);
            }
          }
        } else {
          doc.status = 'missing';
        }
        catalog.set(doc.doc_id, doc);
        touched.set(doc.doc_id, doc);
      }
    }

    // 彻底清除：deleted 且到 purge_after → purged（chunk/向量清除，Memory 不动）
    for (const doc of byPath.values()) {
      if (doc.status !== 'deleted') continue;
      if (doc.purge_after === null || now < doc.purge_after) continue;
      if (!opts.dryRun) {
        doc.status = 'purged';
        catalog.set(doc.doc_id, doc);
        touched.set(doc.doc_id, doc);
      }
    }

    if (!opts.dryRun) {
      if (tombstones.length > 0) store.appendTombstones(tombstones);
      // 收尾提交（剩余未满批的也落盘）
      stats.chunks += newChunks.length;
      store.appendChunks(newChunks.splice(0, newChunks.length));
      store.appendItems(newItems.splice(0, newItems.length));
      store.saveCatalog(catalog);
      const state = store.loadState();
      state.last_commit_seq += 1;
      state.last_scan_at = now;
      stats.duration_ms = Date.now() - started;
      state.last_stats = stats;
      store.saveState(state);
      // 批次124 A：每源回写最近成功扫描时间；页面「最近扫描」列读的就是它。
      // 只写本源、只在真扫且全量提交成功后写（试扫/半途失败不留「扫过」的假象）。
      touchSourceScan(opts.dataRoot, opts.source.source_id, now);
    }

    stats.duration_ms = Date.now() - started;
    return { stats, pending, staleItemIds, lockedBy: null };
  } finally {
    if (!opts.dryRun) store.releaseLock(pid);
  }
}

/** 供 UI 展示的「拆条规则版本」（写入 layer_specs） */
export const KB_L1_SPEC = KB_SPLIT_V;
/** 复盘模板判定是否启用 */
export { usesPostmortemTemplate };
