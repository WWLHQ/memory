// P6 旁表读写（KB-MOUNT v1 §1.3 / §7）：sync.json（基线+任务+补偿）、conflicts.json（待裁决）。
// 纪律：旁表可删可重建，Memory 主表是唯一账本；审计只写 id/哈希/计数，绝不写正文。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWriteFileSync } from '../atomicFile.ts';
import type { AuditAction, AuditRecord, StorageBackend } from '../types.ts';
import { DEFAULT_MCP_ACCOUNT } from '../mcpAuth.ts';
import { KB_FILES, knowledgePath } from './paths.ts';
import { emptyDocState, type KbSyncJob, type SyncCompensation, type SyncDocState } from './syncTypes.ts';
import type { KbConflict } from './types.ts';

/** conflicts.json 条目：KbConflict 的超集（加旁车路径与裁决信息） */
export interface SyncConflictRecord extends KbConflict {
  /** 旁车目录（<vault>/.memagent-conflicts/<conflict_id>/），未提供时为 null */
  sidecar: string | null;
  resolved_at: number | null;
  resolved_by: 'human' | null;
  /** 裁决理由（人工填写，可空） */
  note: string | null;
}

export interface SyncLedger {
  docs: Record<string, SyncDocState>;
  jobs: KbSyncJob[];
  compensation: SyncCompensation[];
  /** 累计写回次数（跨文档，决定前 10 次人工确认是否已过） */
  writeback_total: number;
}

export function emptySyncLedger(): SyncLedger {
  return { docs: {}, jobs: [], compensation: [], writeback_total: 0 };
}

function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    const raw = readFileSync(path, 'utf8');
    if (raw.trim() === '') return fallback;
    return JSON.parse(raw) as T;
  } catch {
    // 旁表损坏不致命：丢索引不丢记忆，按空表重建（§2.4 不变量 6）
    return fallback;
  }
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  atomicWriteFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function loadSyncLedger(dataRoot: string): SyncLedger {
  const obj = readJson<Partial<SyncLedger>>(knowledgePath(dataRoot, KB_FILES.sync), emptySyncLedger());
  return {
    docs: obj.docs && typeof obj.docs === 'object' ? obj.docs : {},
    jobs: Array.isArray(obj.jobs) ? obj.jobs : [],
    compensation: Array.isArray(obj.compensation) ? obj.compensation : [],
    writeback_total: typeof obj.writeback_total === 'number' ? obj.writeback_total : 0,
  };
}

export function saveSyncLedger(dataRoot: string, ledger: SyncLedger): void {
  // 任务只留最近 200 条：undo 只需要近因，避免旁表无界增长
  const trimmed: SyncLedger = { ...ledger, jobs: ledger.jobs.slice(-200), compensation: ledger.compensation.slice(-200) };
  writeJson(knowledgePath(dataRoot, KB_FILES.sync), trimmed);
}

/** 取（必要时初始化）单文档基线；不落盘，由调用方 save */
export function docStateOf(ledger: SyncLedger, docId: string): SyncDocState {
  const hit = ledger.docs[docId];
  if (hit) return hit;
  const fresh = emptyDocState(docId);
  ledger.docs[docId] = fresh;
  return fresh;
}

export function loadConflicts(dataRoot: string): SyncConflictRecord[] {
  const arr = readJson<SyncConflictRecord[]>(knowledgePath(dataRoot, KB_FILES.conflicts), []);
  return Array.isArray(arr) ? arr : [];
}

export function saveConflicts(dataRoot: string, items: SyncConflictRecord[]): void {
  writeJson(knowledgePath(dataRoot, KB_FILES.conflicts), items);
}

/** 审计：与 egress 同口径，detail 不含正文 */
export async function writeSyncAudit(args: {
  storage: Pick<StorageBackend, 'appendAudit'>;
  action: AuditAction;
  detail: Record<string, unknown>;
  now?: number;
  newId?: () => string;
  projectId?: string;
  account?: { user_id: string; team_id: string; enterprise_id: string };
  skip?: boolean;
}): Promise<string | null> {
  if (args.skip) return null;
  const id = `req_kb_sync_${args.newId?.() ?? ''}`;
  const acc = args.account ?? DEFAULT_MCP_ACCOUNT;
  const rec: AuditRecord = {
    request_id: id,
    action: args.action,
    ts: args.now ?? Date.now(),
    project_id: args.projectId ?? 'P1',
    user_id: acc.user_id,
    team_id: acc.team_id,
    enterprise_id: acc.enterprise_id,
    detail: args.detail,
  };
  await args.storage.appendAudit(rec);
  return id;
}
