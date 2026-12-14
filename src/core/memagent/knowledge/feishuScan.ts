// P5 · 飞书只读扫描编排（KB-MOUNT v1 §6.6）。
// §6.6：增量按 obj_edit_time；删除=节点消失/进回收站/父节点消失 → missing；7 天 deleted；30 天清除；
//       403 标 permission_denied 不重试轰炸，不删已有条目。
// 复用 P1 的删除生命周期常量与 KbStore；不直接写 Memory 主表（提炼仍走 P1 ingest，§2.4 不变量 2）。
import {
  KB_MISSING_GRACE_DAYS,
  KB_PURGE_AFTER_DAYS,
  KB_TOMBSTONE_DAYS,
  type KbDocument,
  type KbSource,
  type KbTombstone,
} from './types.ts';
import { KbStore } from './store.ts';
import { emptyFeishuStats, feishuDocId, type FeishuCursor, type FeishuNodeProjection, type FeishuScanStats } from './feishuTypes.ts';
import {
  FEISHU_PARSER_V,
  nodeToDocument,
  nodeUnchanged,
  walkFeishuTree,
  type FeishuDocInput,
} from './feishuMap.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface FeishuScanOptions {
  dataRoot: string;
  source: KbSource;
  /** 本批节点（宿主经 wiki nodes 拉取并投影；网络不在内核内） */
  nodes: FeishuNodeProjection[];
  cursor?: FeishuCursor;
  now?: number;
  dryRun?: boolean;
  /** 深度上限（默认 20，§6.3） */
  maxDepth?: number;
  /** 由上层按节点类型/路径判定的分类/项目/敏感级（§6.4 默认 team，不自动判 private） */
  metaFor?: (node: FeishuNodeProjection) => Pick<FeishuDocInput, 'docClass' | 'projectId' | 'sensitivity' | 'categoryHint'>;
}

export interface FeishuScanOutcome {
  stats: FeishuScanStats;
  changedDocs: KbDocument[];
  changedIds: string[];
  /** 降权条目 doc_id（标 stale，不删 Memory） */
  staleDocIds: string[];
  cursor: FeishuCursor;
}

function defaultMeta(node: FeishuNodeProjection): Pick<FeishuDocInput, 'docClass' | 'projectId' | 'sensitivity' | 'categoryHint'> {
  return {
    docClass: 'note',
    projectId: `feishu:${node.space_id}`,
    sensitivity: 'team',
    categoryHint: null,
  };
}

/** 与 P1 scanner / P4 notionScan 同一删除口径：连续 2 次缺失或首缺满 7 天 */
export function shouldDeleteFeishuDoc(
  doc: Pick<KbDocument, 'missing_count' | 'last_seen_at'>,
  now: number,
): boolean {
  const nextMissing = doc.missing_count + 1;
  const missingDays = (now - doc.last_seen_at) / DAY_MS;
  return nextMissing >= 2 || missingDays >= KB_MISSING_GRACE_DAYS;
}

/**
 * 扫描一个飞书空间。
 * - 树遍历先做深度/环闸：超深只计 depth_clipped，不无限下钻（§6.3）。
 * - in_trash：直接 deleted + purge_after + 墓碑，条目降权（§6.6）。
 * - permission_denied：只计状态，不产出、不删、不降权（D5）。
 * - markdown=null（本批只拿元数据）：不算未变，产出变更以便下次取正文；不改已有正文。
 */
export function scanFeishuSpace(opts: FeishuScanOptions): FeishuScanOutcome {
  const now = opts.now ?? Date.now();
  const prevCursor: FeishuCursor = opts.cursor ?? { last_edit_time: null, last_node_token: null, scanned_at: null };
  const store = new KbStore(opts.dataRoot);
  store.ensure();
  const catalog = store.loadCatalog();
  const stats = emptyFeishuStats();
  const changedDocs: KbDocument[] = [];
  const changedIds: string[] = [];
  const staleDocIds: string[] = [];

  const walked = walkFeishuTree(opts.nodes, opts.maxDepth);
  stats.depth_clipped = walked.depthClipped;
  stats.cycles = walked.cycles;

  const sourceDocs = [...catalog.values()].filter(
    (d) => d.source_id === opts.source.source_id && d.parser_v === FEISHU_PARSER_V,
  );
  const seen = new Set<string>();

  for (const node of walked.ordered) {
    stats.scanned += 1;
    const docId = feishuDocId(node.space_id, node.node_token);
    if (node.permission_denied === true) {
      // 403：节点在树里存在，只是读不到正文 —— 必须算「本批见到」，
      // 否则会被删除生命周期误判成 missing/deleted，等于用权限问题删用户数据（§6.6 明令禁止）。
      // 也不产出变更、不降权：已有条目的正文与置信度保持原样。
      seen.add(docId);
      stats.permission_denied += 1;
      continue;
    }
    seen.add(docId);
    const prev = catalog.get(docId);

    if (node.in_trash) {
      stats.trashed += 1;
      staleDocIds.push(docId);
      const doc = prev
        ? { ...prev, status: 'deleted' as const, deleted_at: now, purge_after: now + KB_PURGE_AFTER_DAYS * DAY_MS }
        : nodeToDocument({ sourceId: opts.source.source_id, node, now, ...(opts.metaFor?.(node) ?? defaultMeta(node)) });
      changedIds.push(docId);
      if (!opts.dryRun) catalog.set(docId, doc);
      continue;
    }

    if (nodeUnchanged(prev, node)) {
      stats.unchanged += 1;
      continue;
    }
    const doc = nodeToDocument({
      sourceId: opts.source.source_id,
      node,
      now,
      ...(opts.metaFor?.(node) ?? defaultMeta(node)),
    });
    if (prev) {
      doc.first_seen_at = prev.first_seen_at;
      // 本批只拿到元数据：保留旧正文与 hash，避免「没取正文」被当成「正文变空」
      if (node.markdown === null) {
        doc.content_hash = prev.content_hash;
        doc.size = prev.size;
      }
      stats.updated += 1;
    } else {
      stats.created += 1;
    }
    changedDocs.push(doc);
    changedIds.push(docId);
    if (!opts.dryRun) catalog.set(docId, doc);
  }

  // 缺失 / 删除 / 清除（§6.6 与 P1 §3.7 同口径）
  const tombstones: KbTombstone[] = [];
  for (const doc of sourceDocs) {
    if (seen.has(doc.doc_id)) continue;
    if (doc.status !== 'active' && doc.status !== 'missing') continue;
    const del = shouldDeleteFeishuDoc(doc, now);
    if (del) staleDocIds.push(doc.doc_id);
    if (del) stats.deleted += 1;
    else stats.missing += 1;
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
          reason: 'feishu_missing',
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

  const last = walked.ordered.reduce<FeishuNodeProjection | null>((acc, n) => {
    const cur = n.obj_edit_time ?? '';
    const prevBest = acc?.obj_edit_time ?? '';
    return cur > prevBest ? n : acc;
  }, null);
  return {
    stats,
    changedDocs,
    changedIds,
    staleDocIds,
    cursor: {
      last_edit_time: last?.obj_edit_time ?? prevCursor.last_edit_time,
      last_node_token: last?.node_token ?? null,
      scanned_at: now,
    },
  };
}
