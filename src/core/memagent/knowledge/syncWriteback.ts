// 写回编排（KB-MOUNT v1 §7.3）：plan → confirm → apply → 回读校验 →（可选）undo。
// 五条硬口径：
// 1) 无人工确认的「前 10 次」一律拒写（E_CONFIRM_REQUIRED），这是 A5 的自动化判据；
// 2) confirm 记下**计划文本哈希**（plan_hash）与**计划时的外部正文哈希**（before_hash）；
//    apply 时两者都复核：文本被替换 → E_PLAN_TAMPERED；目标被别人改过 → E_TARGET_CHANGED；
// 3) 写入前必须快照（revisions/<doc_id>/ 最多 5 版）；写入后重新读目标重算 hash，
//    不一致记 verify_failed 进补偿队列，**不回滚已写入内容**（§7.3 第 5 条）；
// 4) 批量 >20 整批拒，不静默截断（§7.5）；
// 5) undo 只按 job_id 从快照恢复，同样回读校验。
import { contentHash } from './obsidianParse.ts';
import { saveSnapshot, findSnapshot, restoreSnapshot } from './egressJob.ts';
import { checkWritebackGate, checkBatchLimit, markWritten, type GateDecision } from './syncGate.ts';
import { docStateOf, loadSyncLedger, saveSyncLedger, writeSyncAudit } from './syncLedger.ts';
import { mergeDocument } from './syncMerge.ts';
import type { StorageBackend } from '../types.ts';
import type { FieldMerge, KbSyncJob, SyncSuggestion } from './syncTypes.ts';

export interface WritebackPlan {
  plan_id: string;
  doc_id: string;
  /** 三方合并是否冲突：冲突时 text=null，必须走 openConflict，不写 */
  conflict: boolean;
  conflictKind: 'body' | 'frontmatter' | null;
  text: string | null;
  /** 计划时的外部正文 hash（apply 并发保护的基线） */
  base_hash: string;
  /** 内容未变（无需写回，也不是错误） */
  changed: boolean;
  bytes: number;
  fields: FieldMerge[];
  suggestions: SyncSuggestion[];
  /** 本条是否必须人工确认（前 10 次） */
  requireHuman: boolean;
  gate: GateDecision;
}

export interface WritebackDeps {
  dataRoot: string;
  storage: Pick<StorageBackend, 'appendAudit'>;
  /** 读目标原文 */
  readText: (docId: string) => string;
  /** 写目标原文（仅 apply/undo 调用） */
  writeText: (docId: string, text: string) => void;
  now?: number;
  newId?: () => string;
  projectId?: string;
  skipAudit?: boolean;
}

/** ① 计划：纯计算，不写盘、不写目标（§7.3 第 3 条） */
export function planWriteback(args: {
  dataRoot: string;
  docId: string;
  baseText: string;
  localText: string;
  externalText: string;
  externalTitle?: string;
  localTitle?: string;
  whitelisted: boolean;
  humanConfirmed: boolean;
  /** 本批条数（>20 整批拒，§7.5） */
  batchSize?: number;
  now?: number;
  newId?: () => string;
}): WritebackPlan {
  const ledger = loadSyncLedger(args.dataRoot);
  const state = docStateOf(ledger, args.docId);
  const now = args.now ?? Date.now();
  const baseGate = checkWritebackGate({
    whitelisted: args.whitelisted,
    state,
    writebackTotal: ledger.writeback_total,
    humanConfirmed: args.humanConfirmed,
    now,
  });
  const batch = checkBatchLimit(args.batchSize ?? 1);
  const gate: GateDecision = batch.ok ? baseGate : { allow: false, reason: batch.reason, requireHuman: baseGate.requireHuman };
  const merged = mergeDocument({
    baseText: args.baseText,
    localText: args.localText,
    externalText: args.externalText,
    externalTitle: args.externalTitle,
    localTitle: args.localTitle,
  });
  return {
    plan_id: `sync_plan_${args.newId?.() ?? ''}`,
    doc_id: args.docId,
    conflict: merged.conflict,
    conflictKind: merged.conflictKind,
    text: merged.text,
    base_hash: contentHash(args.externalText),
    changed: merged.changed,
    bytes: merged.text === null ? 0 : Buffer.byteLength(merged.text, 'utf8'),
    fields: merged.fields,
    suggestions: merged.suggestions,
    requireHuman: gate.requireHuman,
    gate,
  };
}

/** ② 确认：登记任务（status=confirmed），记计划文本哈希与外部正文基线 */
export function confirmWriteback(args: {
  dataRoot: string;
  plan: WritebackPlan;
  now?: number;
  newId?: () => string;
}): { ok: boolean; reason?: string; job?: KbSyncJob } {
  if (args.plan.conflict) return { ok: false, reason: 'E_CONFLICT_UNRESOLVED' };
  if (!args.plan.gate.allow) return { ok: false, reason: args.plan.gate.reason };
  if (args.plan.text === null) return { ok: false, reason: 'E_NO_TEXT' };
  if (!args.plan.changed) return { ok: false, reason: 'E_NO_CHANGE' };
  const now = args.now ?? Date.now();
  const ledger = loadSyncLedger(args.dataRoot);
  const job: KbSyncJob = {
    job_id: `sync_job_${args.newId?.() ?? ''}`,
    doc_id: args.plan.doc_id,
    status: 'confirmed',
    snapshot: null,
    plan_hash: contentHash(args.plan.text),
    before_hash: args.plan.base_hash,
    after_hash: null,
    verify: null,
    human_confirmed: args.plan.requireHuman,
    created_at: now,
    applied_at: null,
    audit_id: null,
  };
  ledger.jobs.push(job);
  saveSyncLedger(args.dataRoot, ledger);
  return { ok: true, job };
}

export interface SyncApplyOutcome {
  ok: boolean;
  reason?: string;
  jobId: string | null;
  verify: 'ok' | 'failed' | null;
  snapshot: string | null;
  /** 计划文本与任务记录不一致（被换过内容） */
  tampered?: boolean;
}

/** ③ 执行：复核 → 快照 → 写 → 回读校验 → 更新基线 / 进补偿 */
export async function applyWriteback(
  deps: WritebackDeps,
  args: {
    jobId: string;
    plan: WritebackPlan;
    externalRev?: string | null;
    humanConfirmed: boolean;
  },
): Promise<SyncApplyOutcome> {
  const now = deps.now ?? Date.now();
  const ledger = loadSyncLedger(deps.dataRoot);
  const job = ledger.jobs.find((j) => j.job_id === args.jobId);
  const audit = (detail: Record<string, unknown>) =>
    writeSyncAudit({
      storage: deps.storage, action: 'kb.sync.writeback', detail, now,
      newId: deps.newId, projectId: deps.projectId, skip: deps.skipAudit,
    });

  if (!job) {
    await audit({ reason: 'E_JOB_NOT_FOUND', job_id: args.jobId });
    return { ok: false, reason: 'E_JOB_NOT_FOUND', jobId: null, verify: null, snapshot: null };
  }
  if (job.status !== 'confirmed') {
    await audit({ reason: 'E_JOB_NOT_CONFIRMED', job_id: args.jobId, status: job.status });
    return { ok: false, reason: 'E_JOB_NOT_CONFIRMED', jobId: job.job_id, verify: null, snapshot: null };
  }
  const text = args.plan.text;
  if (text === null) {
    return { ok: false, reason: 'E_NO_TEXT', jobId: job.job_id, verify: null, snapshot: null };
  }
  if (job.plan_hash === null || contentHash(text) !== job.plan_hash) {
    await audit({ reason: 'E_PLAN_TAMPERED', job_id: job.job_id });
    return { ok: false, reason: 'E_PLAN_TAMPERED', jobId: job.job_id, verify: null, snapshot: null, tampered: true };
  }
  // 闸门二次判定：confirm 之后可能开了冲突 / 进了暂停
  const gate = checkWritebackGate({
    whitelisted: true,
    state: docStateOf(ledger, job.doc_id),
    writebackTotal: ledger.writeback_total,
    humanConfirmed: args.humanConfirmed,
    now,
  });
  if (!gate.allow) {
    await audit({ reason: gate.reason, job_id: job.job_id });
    return { ok: false, reason: gate.reason, jobId: job.job_id, verify: null, snapshot: null };
  }

  // 并发保护：目标当前正文必须仍是计划时的外部正文
  const current = deps.readText(job.doc_id);
  if (contentHash(current) !== job.before_hash) {
    await audit({ reason: 'E_TARGET_CHANGED', job_id: job.job_id, before_hash: job.before_hash });
    return { ok: false, reason: 'E_TARGET_CHANGED', jobId: job.job_id, verify: null, snapshot: null };
  }

  const snapshot = saveSnapshot({ dataRoot: deps.dataRoot, docId: job.doc_id, jobId: job.job_id, original: current, now });
  deps.writeText(job.doc_id, text);
  const after = deps.readText(job.doc_id);
  const verify: 'ok' | 'failed' = contentHash(after) === contentHash(text) ? 'ok' : 'failed';
  const afterHash = contentHash(after);

  const fresh = loadSyncLedger(deps.dataRoot);
  const freshJob = fresh.jobs.find((j) => j.job_id === job.job_id);
  if (freshJob) {
    freshJob.snapshot = snapshot;
    freshJob.after_hash = afterHash;
    freshJob.verify = verify;
    freshJob.applied_at = now;
    freshJob.status = verify === 'ok' ? 'applied' : 'verify_failed';
  }
  if (verify === 'ok') {
    fresh.docs[job.doc_id] = markWritten({
      state: docStateOf(fresh, job.doc_id),
      afterHash,
      externalRev: args.externalRev ?? null,
      now,
    });
    fresh.writeback_total += 1;
  } else {
    fresh.compensation.push({
      job_id: job.job_id, doc_id: job.doc_id, reason: 'writeback_verify_failed', created_at: now,
    });
  }
  const auditId = await audit({
    job_id: job.job_id,
    doc_id: job.doc_id,
    verify,
    before_hash: job.before_hash,
    after_hash: afterHash,
    snapshot: freshJob?.snapshot ?? null,
    bytes: Buffer.byteLength(text, 'utf8'),
  });
  if (freshJob) freshJob.audit_id = auditId;
  saveSyncLedger(deps.dataRoot, fresh);

  return {
    ok: verify === 'ok',
    reason: verify === 'ok' ? undefined : 'E_WRITEBACK_VERIFY_FAILED',
    jobId: job.job_id,
    verify,
    snapshot,
  };
}

/** ④ 撤销：按 job_id 从快照恢复（§7.6） */
export async function undoWriteback(
  deps: WritebackDeps,
  args: { jobId: string },
): Promise<{ ok: boolean; reason?: string; restored: boolean }> {
  const ledger = loadSyncLedger(deps.dataRoot);
  const job = ledger.jobs.find((j) => j.job_id === args.jobId);
  if (!job) return { ok: false, reason: 'E_JOB_NOT_FOUND', restored: false };
  if (job.status === 'undone') return { ok: false, reason: 'E_ALREADY_UNDONE', restored: false };
  const snapshotPath = job.snapshot ?? findSnapshot(deps.dataRoot, job.doc_id, job.job_id);
  if (snapshotPath === null) return { ok: false, reason: 'E_NO_SNAPSHOT', restored: false };

  const original = restoreSnapshot(snapshotPath);
  deps.writeText(job.doc_id, original);
  const after = deps.readText(job.doc_id);
  const ok = contentHash(after) === contentHash(original);

  const fresh = loadSyncLedger(deps.dataRoot);
  const freshJob = fresh.jobs.find((j) => j.job_id === args.jobId);
  if (freshJob) {
    freshJob.status = 'undone';
    freshJob.after_hash = contentHash(after);
    freshJob.verify = ok ? 'ok' : 'failed';
  }
  const state = docStateOf(fresh, job.doc_id);
  state.base_hash = contentHash(original);
  state.last_write_hash = contentHash(original);
  fresh.writeback_total = Math.max(0, fresh.writeback_total - 1);
  saveSyncLedger(deps.dataRoot, fresh);

  await writeSyncAudit({
    storage: deps.storage,
    action: 'kb.sync.undo',
    detail: { job_id: args.jobId, doc_id: job.doc_id, verify: ok ? 'ok' : 'failed' },
    now: deps.now,
    newId: deps.newId,
    projectId: deps.projectId,
    skip: deps.skipAudit,
  });
  return { ok, reason: ok ? undefined : 'E_UNDO_VERIFY_FAILED', restored: ok };
}
