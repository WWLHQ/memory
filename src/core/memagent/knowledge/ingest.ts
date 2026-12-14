// 知识库条目写入 Memory 主表（KB-MOUNT v1 §3.3.3 字段映射）。
// 三条硬口径：
// 1) 写入的是「结论型 L1」：content = 结论句（≤120 字），原文全文只在 chunk 层，
//    逐字引句记在 source_excerpt —— L1 不承担「保留原文」职责（§3.3.3 关键取舍）；
// 2) evidence_ref 必填，形如 `obsidian://<vault_id>/<path>#<heading_path>`，保证可回读原文；
// 3) 幂等靠 item_hash（写入 Memory.sha256）：同一批重放 N 次，Memory 条数不变（A8）。
// 源删除不改这里的任何字段（deleted 恒 false），stale 由旁表 + tags 降权（§3.7）。
import { createHash } from 'node:crypto';
import type { Category, DecayClass, Memory, StorageBackend } from '../types.ts';
import { DEFAULT_MCP_ACCOUNT } from '../mcpAuth.ts';
import { KbStore } from './store.ts';
import type { PendingItem } from './scanner.ts';
import { KB_SPLIT_V } from './types.ts';

/** 知识库结论的衰减档：决策/踩坑要能被召回，事实/上下文可冷存 */
const DECAY_BY_CATEGORY: Record<Category, DecayClass> = {
  decision: 'warm',
  pitfall: 'warm',
  fact: 'cold',
  insight: 'warm',
  preference: 'cold',
  context: 'cold',
};

export interface IngestOptions {
  dataRoot: string;
  /** 接入源 id，形如 `obsidian:<vault_uuid>`；用于拼 evidence_ref（§3.3.3） */
  sourceId: string;
  now?: number;
  newId: () => string;
  /**
   * 主表已有的 sha256 集合（旁表被删后重建时的兜底去重）。
   * 不传则只靠旁表 items.jsonl 的 written 记录去重。
   */
  existingHashes?: Set<string>;
  /** 审计三元组；缺省用本机单租户引导账户 */
  account?: { user_id: string; team_id: string; enterprise_id: string };
  /** 关闭审计（仅测试用；生产不得关） */
  skipAudit?: boolean;
}

export interface IngestOutcome {
  written: number;
  duplicates: number;
  failed: { item_id: string; reason: string }[];
  /** 本次新写入的 mem_id */
  memIds: string[];
}

/** 路径 hash 前 8 位（tags 里的 `src:`，§3.3.3） */
function pathHash8(path: string): string {
  return createHash('sha256').update(path, 'utf8').digest('hex').slice(0, 8);
}

/** 从 source_id 解析 vault uuid：`obsidian:<uuid>` */
function vaultIdOf(sourceId: string): string {
  const idx = sourceId.indexOf(':');
  return idx >= 0 ? sourceId.slice(idx + 1) : sourceId;
}

/** 构造 evidence_ref（§3.3.3） */
export function evidenceRefOf(sourceId: string, path: string, headingPath: string): string {
  return `obsidian://${vaultIdOf(sourceId)}/${path}#${headingPath}`;
}

/** 构造 tags（§3.3.3：kb:obsidian、kb:<class>、project:<id>、src:<hash8>，去重小写） */
function tagsOf(sourceKind: string, cls: string, projectId: string, path: string): string[] {
  const tags = [`kb:${sourceKind}`, `kb:${cls}`, `project:${projectId}`, `src:${pathHash8(path)}`];
  return [...new Set(tags.map((t) => t.toLowerCase()))];
}

/**
 * 把一批待写条目落到 Memory 主表。
 * 失败的条目留在 gate_status='validated'，可下一轮重试；成功的改 written 并记 mem_id。
 */
export async function ingestPending(
  storage: StorageBackend,
  pending: PendingItem[],
  opts: IngestOptions,
): Promise<IngestOutcome> {
  const now = opts.now ?? Date.now();
  const account = opts.account ?? DEFAULT_MCP_ACCOUNT;
  const store = new KbStore(opts.dataRoot);

  // 旁表里已 written 的 item_hash → mem_id（正常路径去重，读一遍即可）
  const writtenByHash = new Map<string, string>();
  for (const row of store.loadItems()) {
    if (row.gate_status === 'written' && row.mem_id !== null) {
      writtenByHash.set(row.item_hash, row.mem_id);
    }
  }

  const outcome: IngestOutcome = { written: 0, duplicates: 0, failed: [], memIds: [] };
  const updatedItems = [];

  for (const { item, doc } of pending) {
    const existingMemId = writtenByHash.get(item.item_hash);
    if (existingMemId !== undefined) {
      outcome.duplicates += 1;
      updatedItems.push({ ...item, gate_status: 'written' as const, mem_id: existingMemId });
      continue;
    }
    if (opts.existingHashes?.has(item.item_hash) === true) {
      outcome.duplicates += 1;
      continue;
    }

    const evidenceRef = evidenceRefOf(opts.sourceId, doc.path, item.heading_path);
    const memId = opts.newId();
    const mem: Memory = {
      mem_id: memId,
      project_id: doc.project_id,
      user_id: account.user_id,
      enterprise_id: account.enterprise_id,
      team_id: account.team_id,
      category: item.category,
      layer: 'L1',
      // 结论型 L1：正文是结论句，不是原文（§3.3.3 关键取舍）
      content: item.conclusion,
      content_l1: item.conclusion,
      // 结构化原件留作溯源/查重；已脱敏（正文来自本地笔记，未含 L0）
      content_orig: JSON.stringify({
        conclusion: item.conclusion,
        reason: item.reason,
        conditions: item.conditions,
        evidence_ref: evidenceRef,
        doc_id: doc.doc_id,
        heading_path: item.heading_path,
      }),
      source_excerpt: item.quote,
      tags: tagsOf('obsidian', doc.class, doc.project_id, doc.path),
      confidence: item.confidence,
      importance: item.category === 'decision' || item.category === 'pitfall' ? 0.7 : 0.5,
      sensitivity: 'team',
      decay_class: DECAY_BY_CATEGORY[item.category] ?? 'cold',
      pinned: false,
      locked: false,
      version: 1,
      vclock: { local: 1 },
      origin: 'local',
      // 无 LLM 时只落 L1，不伪造成 llm（§3.5 无 LLM 降级）
      refined_by: 'stub',
      layer_specs: { L1: KB_SPLIT_V },
      // 知识库来源不是会话，不设置 session_id（§3.3.3），避免污染会话视图
      created_by_agent: 'kb:obsidian',
      created_at: now,
      updated_at: now,
      sha256: item.item_hash,
      // 源删除也不改这两个字段：stale 走旁表 + tags 降权（§3.7）
      deleted: false,
      deleted_at: undefined,
    };

    try {
      await storage.putMemory(mem);
      outcome.written += 1;
      outcome.memIds.push(memId);
      writtenByHash.set(item.item_hash, memId);
      updatedItems.push({ ...item, gate_status: 'written' as const, mem_id: memId });

      if (opts.skipAudit !== true) {
        await storage.appendAudit({
          request_id: `req_kb_${memId}`,
          action: 'write',
          ts: now,
          project_id: doc.project_id,
          enterprise_id: account.enterprise_id,
          team_id: account.team_id,
          user_id: account.user_id,
          detail: {
            source: 'kb:obsidian',
            doc_id: doc.doc_id,
            path: doc.path,
            heading_path: item.heading_path,
            item_hash: item.item_hash,
            category: item.category,
          },
        });
      }
    } catch (err) {
      outcome.failed.push({
        item_id: item.item_id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 回写 item 的 gate_status / mem_id（追加写，读时后写覆盖）
  if (updatedItems.length > 0) store.appendItems(updatedItems);

  return outcome;
}
