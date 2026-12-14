// 出站任务与快照（KB-MOUNT v1 §5.3 apply/undo、§2.1 egress_job、§5.1 可撤销）。
// 三条硬口径：
// 1) plan 先落任务（status=planned），confirm 才发 token，apply 校验 token 一次性 + 10 分钟过期（C4）；
// 2) apply 前把目标原文存入 revisions/<doc_id>/，最多 5 版（§5.1 / §1.3）；undo 从快照恢复原文（C5）；
// 3) 任务存 knowledge/egress.json（旁表，可删可重建），审计另走 audit.jsonl（不新增审计文件）。
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWriteFileSync } from '../atomicFile.ts';
import { KB_FILES, knowledgePath, revisionsDir } from './paths.ts';
import type { KbEgressJob } from './types.ts';
import type { EgressTarget } from './egressPolicy.ts';

/** egress.json 结构：任务数组 + 预览计划快照（apply 后重算 diff 用不到计划，仅留存审计反查） */
export interface EgressLedger {
  jobs: KbEgressJob[];
  /** token → job_id 的一次性映射（apply 后即删，不复用） */
  tokens: Record<string, { job_id: string; expires_at: number; mode: string }>;
}

export function emptyLedger(): EgressLedger {
  return { jobs: [], tokens: {} };
}

function loadLedger(dataRoot: string): EgressLedger {
  const path = knowledgePath(dataRoot, KB_FILES.egress);
  if (!existsSync(path)) return emptyLedger();
  try {
    const raw = readFileSync(path, 'utf8');
    if (raw.trim() === '') return emptyLedger();
    const obj = JSON.parse(raw) as Partial<EgressLedger>;
    return {
      jobs: Array.isArray(obj.jobs) ? obj.jobs : [],
      tokens: obj.tokens && typeof obj.tokens === 'object' ? obj.tokens : {},
    };
  } catch {
    return emptyLedger();
  }
}

function saveLedger(dataRoot: string, ledger: EgressLedger): void {
  const path = knowledgePath(dataRoot, KB_FILES.egress);
  mkdirSync(dirname(path), { recursive: true });
  atomicWriteFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
}

/** 创建 planned 任务（plan 阶段调用；不发 token） */
export function createJob(args: {
  dataRoot: string;
  jobId: string;
  target: EgressTarget;
  items: string[];
  mode: 'preview' | 'confirm';
}): KbEgressJob {
  const ledger = loadLedger(args.dataRoot);
  const job: KbEgressJob = {
    job_id: args.jobId,
    target: args.target,
    items: args.items,
    mode: args.mode,
    status: 'planned',
    confirm_token: null,
    audit_id: null,
  };
  ledger.jobs.push(job);
  saveLedger(args.dataRoot, ledger);
  return job;
}

/** confirm：签发一次性 token（不覆盖已有 token；重复 confirm 返回既有 token，避免绕过审计） */
export function confirmJob(args: {
  dataRoot: string;
  jobId: string;
  token: string;
  now: number;
  ttlSec: number;
}): { ok: boolean; reason?: string; expires_at?: number } {
  const ledger = loadLedger(args.dataRoot);
  const job = ledger.jobs.find((j) => j.job_id === args.jobId);
  if (!job) return { ok: false, reason: 'job_not_found' };
  if (job.status === 'applied' || job.status === 'rolled_back') return { ok: false, reason: 'job_final' };
  if (job.confirm_token !== null && ledger.tokens[job.confirm_token]) {
    return { ok: false, reason: 'already_confirmed' };
  }
  const expiresAt = args.now + Math.floor(args.ttlSec) * 1000;
  ledger.tokens[args.token] = { job_id: args.jobId, expires_at: expiresAt, mode: job.mode };
  job.confirm_token = args.token;
  job.status = 'confirmed';
  saveLedger(args.dataRoot, ledger);
  return { ok: true, expires_at: expiresAt };
}

export type TokenCheck = { ok: true; job: KbEgressJob } | { ok: false; reason: string };

/**
 * 校验 token（C4）：不存在/过期一律拒绝；**校验通过即消费**（一次性）。
 * 消费发生在 apply 之前，因此 token 即使后续 apply 失败也不复用 —— 需重新 confirm。
 */
export function consumeToken(args: {
  dataRoot: string;
  token: string | null | undefined;
  now: number;
}): TokenCheck {
  if (!args.token || typeof args.token !== 'string') return { ok: false, reason: 'token_missing' };
  const ledger = loadLedger(args.dataRoot);
  const rec = ledger.tokens[args.token];
  if (!rec) return { ok: false, reason: 'token_unknown_or_used' };
  if (args.now > rec.expires_at) return { ok: false, reason: 'token_expired' };
  const job = ledger.jobs.find((j) => j.job_id === rec.job_id);
  if (!job) return { ok: false, reason: 'job_not_found' };
  if (job.status === 'applied' || job.status === 'rolled_back') return { ok: false, reason: 'job_final' };
  delete ledger.tokens[args.token];
  job.confirm_token = null;
  saveLedger(args.dataRoot, ledger);
  return { ok: true, job };
}

/** 标记任务为 applied / failed（附审计 id，便于按 job_id 串审计链） */
export function finishJob(args: {
  dataRoot: string;
  jobId: string;
  status: 'applied' | 'failed' | 'rolled_back';
  auditId: string | null;
}): boolean {
  const ledger = loadLedger(args.dataRoot);
  const job = ledger.jobs.find((j) => j.job_id === args.jobId);
  if (!job) return false;
  job.status = args.status;
  job.audit_id = args.auditId;
  saveLedger(args.dataRoot, ledger);
  return true;
}

export function getJob(dataRoot: string, jobId: string): KbEgressJob | null {
  return loadLedger(dataRoot).jobs.find((j) => j.job_id === jobId) ?? null;
}

export function listJobs(dataRoot: string): KbEgressJob[] {
  return loadLedger(dataRoot).jobs;
}

// ---- 快照（revisions/<doc_id>/，最多 5 版，§5.1） ----

const MAX_REVISIONS = 5;

/** 写 apply 前快照：返回快照文件路径；写后自动淘汰最旧的，恒 ≤5 版 */
export function saveSnapshot(args: {
  dataRoot: string;
  docId: string;
  jobId: string;
  original: string;
  now?: number;
}): string {
  const dir = revisionsDir(args.dataRoot, args.docId);
  mkdirSync(dir, { recursive: true });
  const stamp = new Date(args.now ?? Date.now()).toISOString().replace(/[:.]/g, '-');
  const path = join(dir, `${stamp}-${args.jobId}.txt`);
  atomicWriteFileSync(path, args.original);

  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.txt'))
    .sort();
  for (const old of files.slice(0, Math.max(0, files.length - MAX_REVISIONS))) {
    unlinkSync(join(dir, old));
  }
  return path;
}

/** 按 jobId 找快照（文件名以 `-<jobId>.txt` 结尾） */
export function findSnapshot(dataRoot: string, docId: string, jobId: string): string | null {
  const dir = revisionsDir(dataRoot, docId);
  if (!existsSync(dir)) return null;
  const hit = readdirSync(dir)
    .filter((f) => f.endsWith(`-${jobId}.txt`))
    .sort();
  return hit.length === 0 ? null : join(dir, hit[hit.length - 1]!);
}

/** undo：读回原文并恢复（C5）；返回恢复后的文本，调用方负责写回目标文件 */
export function restoreSnapshot(path: string): string {
  return readFileSync(path, 'utf8');
}

/** 支持 write 能力的目标（能力矩阵来自 egressPolicy.capabilitiesOf，由调用方判定） */
export function assertCanWrite(caps: { write: boolean }): void {
  if (!caps.write) throw new Error('E_EGRESS_CAPABILITY: 目标不支持 write，P3 仅 preview');
}
