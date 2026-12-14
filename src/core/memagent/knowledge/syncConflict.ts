// 冲突登记与裁决（KB-MOUNT v1 §7.2 / §7.6）。
// 一条铁律：**不静默择一**。三方合并判定冲突时必须走这里 ——
//   1) 记 conflicts.json（status=open），暂停该文档自动写回（避免抖动）；
//   2) 有旁车目录时把 base/local/external 三份原文落到 .memagent-conflicts/<conflict_id>/；
//   3) 只有人工裁决（local/external/merge/ignored）才改 status；该文档没有 open 冲突后自动恢复写回。
// 审计 kb.sync.conflict 只记 id / 文档 / 种类 / 决策，不记正文。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync } from '../atomicFile.ts';
import {
  docStateOf, loadConflicts, loadSyncLedger, saveConflicts, saveSyncLedger, writeSyncAudit,
  type SyncConflictRecord,
} from './syncLedger.ts';
import type { StorageBackend } from '../types.ts';
import type { SyncConflictDecision } from './syncTypes.ts';

export interface ConflictDeps {
  dataRoot: string;
  storage: Pick<StorageBackend, 'appendAudit'>;
  now?: number;
  newId?: () => string;
  projectId?: string;
  skipAudit?: boolean;
}

/** 旁车目录（§7 差异表第 3 条：`<vault>/.memagent-conflicts/`），调用方传 vault 路径 */
export function conflictSidecarDir(vaultRoot: string, conflictId: string): string {
  return join(vaultRoot, '.memagent-conflicts', conflictId);
}

/** 登记冲突并暂停该文档写回；返回记录本身（调用方据此展示待裁决） */
export async function openConflict(
  deps: ConflictDeps,
  args: {
    docId: string;
    kind: 'body' | 'frontmatter' | string;
    baseRev?: string | null;
    localRev?: string | null;
    externalRev?: string | null;
    /** 旁车目录（不传则只记 conflicts.json，不落旁车文件） */
    sidecarDir?: string | null;
    texts?: { base?: string; local?: string; external?: string };
  },
): Promise<SyncConflictRecord> {
  const now = deps.now ?? Date.now();
  const id = `conflict_${deps.newId?.() ?? ''}`;
  let sidecar: string | null = null;
  if (args.sidecarDir) {
    const dir = join(args.sidecarDir, id);
    mkdirSync(dir, { recursive: true });
    const t = args.texts ?? {};
    if (t.base !== undefined) atomicWriteFileSync(join(dir, 'base.md'), t.base);
    if (t.local !== undefined) atomicWriteFileSync(join(dir, 'local.md'), t.local);
    if (t.external !== undefined) atomicWriteFileSync(join(dir, 'external.md'), t.external);
    // 裁决说明固定占位，人工填写后仍是纯文本，便于版本库对比
    writeFileSync(join(dir, 'README.txt'), '冲突待裁决：人工选 local / external / merge 后写回，禁止静默择一。\n', 'utf8');
    sidecar = dir;
  }

  const record: SyncConflictRecord = {
    conflict_id: id,
    doc_id: args.docId,
    kind: args.kind,
    local_rev: args.localRev ?? '',
    external_rev: args.externalRev ?? '',
    base_rev: args.baseRev ?? null,
    status: 'open',
    created_at: now,
    sidecar,
    resolved_at: null,
    resolved_by: null,
    note: null,
  };
  const items = loadConflicts(deps.dataRoot);
  items.push(record);
  saveConflicts(deps.dataRoot, items);

  const ledger = loadSyncLedger(deps.dataRoot);
  const state = docStateOf(ledger, args.docId);
  state.suspended = true;
  state.suspended_reason = `conflict:${id}`;
  saveSyncLedger(deps.dataRoot, ledger);

  await writeSyncAudit({
    storage: deps.storage,
    action: 'kb.sync.conflict',
    detail: { op: 'open', conflict_id: id, doc_id: args.docId, kind: args.kind, sidecar: sidecar !== null },
    now, newId: deps.newId, projectId: deps.projectId, skip: deps.skipAudit,
  });
  return record;
}

export function listOpenConflicts(dataRoot: string, docId?: string): SyncConflictRecord[] {
  return loadConflicts(dataRoot).filter(
    (c) => c.status === 'open' && (docId === undefined || c.doc_id === docId),
  );
}

/** 人工裁决：写 status 与裁决信息；该文档无 open 冲突后恢复自动写回 */
export async function resolveConflict(
  deps: ConflictDeps,
  args: { conflictId: string; decision: SyncConflictDecision; note?: string | null },
): Promise<{ ok: boolean; reason?: string; resumed: boolean }> {
  const now = deps.now ?? Date.now();
  const items = loadConflicts(deps.dataRoot);
  const hit = items.find((c) => c.conflict_id === args.conflictId);
  if (!hit) return { ok: false, reason: 'E_CONFLICT_NOT_FOUND', resumed: false };
  if (hit.status !== 'open') return { ok: false, reason: 'E_CONFLICT_CLOSED', resumed: false };
  hit.status = args.decision;
  hit.resolved_at = now;
  hit.resolved_by = 'human';
  hit.note = args.note ?? null;
  saveConflicts(deps.dataRoot, items);

  const stillOpen = items.some((c) => c.doc_id === hit.doc_id && c.status === 'open');
  const ledger = loadSyncLedger(deps.dataRoot);
  const state = docStateOf(ledger, hit.doc_id);
  if (!stillOpen) {
    state.suspended = false;
    state.suspended_reason = null;
    saveSyncLedger(deps.dataRoot, ledger);
  }

  await writeSyncAudit({
    storage: deps.storage,
    action: 'kb.sync.conflict',
    detail: { op: 'resolve', conflict_id: hit.conflict_id, doc_id: hit.doc_id, decision: args.decision, resumed: !stillOpen },
    now, newId: deps.newId, projectId: deps.projectId, skip: deps.skipAudit,
  });
  return { ok: true, resumed: !stillOpen };
}
