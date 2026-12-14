// 出站主编排（KB-MOUNT v1 §5）：preview → confirm → apply → undo，默认 deny。
// 不变量（§2.4-5）：任何出站先 plan 再 confirm_token 再 apply；无确认不写。
// 审计（§5.4）：kb.egress.plan / apply / undo / blocked 复用 storage.appendAudit → audit.jsonl，
//   detail 只含 id / 计数 / 哈希 / 快照路径，**绝不把出站正文或命中原文写进审计**。
// P3 范围（§5.5）：只有 obsidian 走 apply（标记块 POC）；飞书/Notion/IMA 只 preview。
import type { AuditRecord, AuditAction, StorageBackend } from '../types.ts';
import { DEFAULT_MCP_ACCOUNT } from '../mcpAuth.ts';
import {
  buildPlan, appendBlockToNote, type EgressPlan, type EgressDiff,
} from './egressPlan.ts';
import {
  capabilitiesOf, screenCandidate, withinLimit,
  type EgressCandidate, type EgressConfig, type EgressTarget,
  type EgressBlockCode,
} from './egressPolicy.ts';
import {
  createJob, confirmJob, consumeToken, finishJob, getJob,
  saveSnapshot, findSnapshot, restoreSnapshot, assertCanWrite,
} from './egressJob.ts';

/** 审计三元组（与 ingest 一致；缺省本机单租户引导账户） */
type AccountTriple = { user_id: string; team_id: string; enterprise_id: string };

export interface EgressOptions {
  dataRoot: string;
  target: EgressTarget;
  config: EgressConfig;
  storage: Pick<StorageBackend, 'appendAudit'>;
  /** 目标路径解析（obsidian = vault 内相对路径；其余为展示用 id） */
  pathOf: (id: string) => string;
  /** 读目标原文（apply/undo 用；preview 不调用 → 保证 C3 mtime 不变） */
  readNote?: (path: string) => string;
  /** 写目标原文（apply/undo 用；仅 obsidian 提供且仅在 confirm 后调用） */
  writeNote?: (path: string, text: string) => void;
  now?: number;
  newId?: () => string;
  account?: AccountTriple;
  projectId?: string;
  /** 仅测试用：关闭审计（生产不得关） */
  skipAudit?: boolean;
}

export interface PreviewOutcome {
  ok: boolean;
  reason?: string;
  plan: EgressPlan | null;
  /** 被拦条目（只给 id + 原因码，不给正文） */
  blocked: Array<{ id: string; code: EgressBlockCode; hits: string[] }>;
  /** 超限被拒（整批拦，不静默截断） */
  overLimit: boolean;
  auditId: string | null;
}

export interface ApplyOutcome {
  ok: boolean;
  reason?: string;
  jobId: string | null;
  /** 逐条结果（§5.3 verify）：失败不回滚已成功项，留补偿 */
  results: Array<{ id: string; path: string; ok: boolean; reason?: string; snapshot?: string }>;
  auditId: string | null;
}

export interface UndoOutcome {
  ok: boolean;
  reason?: string;
  restored: Array<{ path: string; ok: boolean; reason?: string }>;
  auditId: string | null;
}

function auditOf(opts: EgressOptions): AccountTriple {
  return opts.account ?? {
    user_id: DEFAULT_MCP_ACCOUNT.user_id,
    team_id: DEFAULT_MCP_ACCOUNT.team_id,
    enterprise_id: DEFAULT_MCP_ACCOUNT.enterprise_id,
  };
}

async function writeAudit(opts: EgressOptions, action: AuditAction, detail: Record<string, unknown>): Promise<string | null> {
  if (opts.skipAudit) return null;
  const id = `req_kb_egress_${opts.newId?.() ?? ''}`;
  const account = auditOf(opts);
  const rec: AuditRecord = {
    request_id: id,
    action,
    ts: opts.now ?? Date.now(),
    project_id: opts.projectId ?? 'P1',
    ...account,
    detail,
  };
  await opts.storage.appendAudit(rec);
  return id;
}

/** ① 预览（C3：全程只读，不调 readNote/writeNote，不碰 fs 目标文件） */
export async function previewEgress(opts: EgressOptions, items: EgressCandidate[]): Promise<PreviewOutcome> {
  const cfg = opts.config.targets[opts.target];
  if (!cfg || !cfg.enabled) {
    const auditId = await writeAudit(opts, 'kb.egress.blocked', {
      target: opts.target, code: 'E_EGRESS_DISABLED', count: items.length,
    });
    return { ok: false, reason: 'E_EGRESS_DISABLED', plan: null, blocked: [], overLimit: false, auditId };
  }
  const overLimit = !withinLimit(opts.config, opts.target, items.length);
  if (overLimit) {
    const auditId = await writeAudit(opts, 'kb.egress.blocked', {
      target: opts.target, code: 'E_EGRESS_LIMIT', count: items.length, max_items: cfg.max_items,
    });
    return { ok: false, reason: 'E_EGRESS_LIMIT', plan: null, blocked: [], overLimit: true, auditId };
  }

  const accepted: Array<{ id: string; text: string; origin: string }> = [];
  const blocked: PreviewOutcome['blocked'] = [];
  for (const item of items) {
    const r = screenCandidate(opts.config, opts.target, item);
    if (r.ok) accepted.push({ id: item.id, text: r.text, origin: item.origin ?? `kb:${opts.target}` });
    else blocked.push({ id: item.id, code: r.code, hits: r.hits });
  }
  if (blocked.length > 0) {
    await writeAudit(opts, 'kb.egress.blocked', {
      target: opts.target, code: 'AGGREGATE', blocked_count: blocked.length,
      codes: [...new Set(blocked.map((b) => b.code))],
    });
  }

  const planId = `egress_plan_${opts.newId?.() ?? 'x'}`;
  // P3 不开放 auto（§5.5）：即便外部塞入 auto 也按 preview 处理，绝不静默自动写回。
  const effectiveMode: 'preview' | 'confirm' = cfg.mode === 'confirm' ? 'confirm' : 'preview';
  const plan = buildPlan({
    planId,
    target: opts.target,
    mode: effectiveMode,
    now: opts.now ?? Date.now(),
    pathOf: opts.pathOf,
    accepted,
  });
  // 建任务（旁表写入，不碰目标文件）
  createJob({
    dataRoot: opts.dataRoot,
    jobId: planId,
    target: opts.target,
    items: accepted.map((a) => a.id),
    mode: effectiveMode,
  });
  const auditId = await writeAudit(opts, 'kb.egress.plan', {
    plan_id: planId,
    target: opts.target,
    mode: effectiveMode,
    accepted: accepted.length,
    blocked: blocked.length,
    estimated_bytes: plan.estimated_bytes,
    // 不含 diff 正文：只记 id 列表与路径哈希用途的计数
    item_ids: accepted.map((a) => a.id),
  });
  return { ok: true, plan, blocked, overLimit: false, auditId };
}

/** ② 确认（C4）：签发一次性 token；require_confirm 恒 true（P3 不支持 auto） */
export async function confirmEgress(opts: EgressOptions, planId: string): Promise<{
  ok: boolean; reason?: string; token: string | null; expires_at: number | null;
}> {
  const job = getJob(opts.dataRoot, planId);
  if (!job) return { ok: false, reason: 'job_not_found', token: null, expires_at: null };
  if (job.mode !== 'confirm') {
    return { ok: false, reason: 'E_EGRESS_MODE_NOT_CONFIRM', token: null, expires_at: null };
  }
  const token = `egress_tok_${opts.newId?.() ?? 'x'}_${planId}`;
  const ttl = opts.config.require_confirm ? opts.config.confirm_ttl_sec : 600;
  const r = confirmJob({
    dataRoot: opts.dataRoot,
    jobId: planId,
    token,
    now: opts.now ?? Date.now(),
    ttlSec: ttl,
  });
  if (!r.ok) return { ok: false, reason: r.reason, token: null, expires_at: null };
  return { ok: true, token, expires_at: r.expires_at ?? null };
}

/** ③ apply（C4/C5）：consume token → 逐条写回 + 快照 → verify 结果 */
export async function applyEgress(opts: EgressOptions, args: {
  planId: string;
  token: string;
  diffs: EgressDiff[];
}): Promise<ApplyOutcome> {
  const caps = capabilitiesOf(opts.target);
  if (!caps.write || !opts.writeNote || !opts.readNote) {
    const auditId = await writeAudit(opts, 'kb.egress.blocked', {
      target: opts.target, code: 'E_EGRESS_CAPABILITY', plan_id: args.planId,
    });
    return { ok: false, reason: 'E_EGRESS_CAPABILITY', jobId: null, results: [], auditId };
  }
  assertCanWrite(caps);

  const check = consumeToken({ dataRoot: opts.dataRoot, token: args.token, now: opts.now ?? Date.now() });
  if (!check.ok) {
    const auditId = await writeAudit(opts, 'kb.egress.blocked', {
      target: opts.target, code: `E_EGRESS_TOKEN_${check.reason.toUpperCase()}`, plan_id: args.planId,
    });
    return { ok: false, reason: check.reason, jobId: null, results: [], auditId };
  }
  if (check.job.job_id !== args.planId) {
    finishJob({ dataRoot: opts.dataRoot, jobId: check.job.job_id, status: 'failed', auditId: null });
    return { ok: false, reason: 'token_job_mismatch', jobId: args.planId, results: [], auditId: null };
  }

  // 用真 job_id 重算块（预览阶段用 plan_id 占位）
  const jobId = check.job.job_id;
  const results: ApplyOutcome['results'] = [];
  for (const diff of args.diffs) {
    try {
      const original = opts.readNote(diff.target_path);
      const snapshot = saveSnapshot({
        dataRoot: opts.dataRoot,
        docId: diff.id,
        jobId,
        original,
        now: opts.now,
      });
      const block = diff.block.replace(/job_id=[^\s]+ -->/, `job_id=${jobId} -->`);
      const next = appendBlockToNote(original, block, jobId);
      if (next.changed) opts.writeNote(diff.target_path, next.text);
      results.push({ id: diff.id, path: diff.target_path, ok: true, snapshot });
    } catch (err) {
      // 失败不回滚已成功项，留补偿（§5.3 verify）
      results.push({ id: diff.id, path: diff.target_path, ok: false, reason: String(err) });
    }
  }
  const succeeded = results.filter((r) => r.ok).length;
  const auditId = await writeAudit(opts, 'kb.egress.apply', {
    job_id: jobId,
    plan_id: args.planId,
    target: opts.target,
    succeeded,
    failed: results.length - succeeded,
    snapshot_paths: results.filter((r) => r.ok).map((r) => r.snapshot),
    // 不含正文：只记路径与 id
    paths: results.map((r) => r.path),
  });
  finishJob({
    dataRoot: opts.dataRoot,
    jobId,
    status: succeeded === results.length ? 'applied' : 'failed',
    auditId,
  });
  return {
    ok: succeeded === results.length && results.length > 0,
    jobId,
    results,
    auditId,
  };
}

/** ④ 撤销（C5/C6）：按 job_id 找快照恢复原文；undo 走同一审计链 */
export async function undoEgress(opts: EgressOptions, jobId: string, docIds: string[]): Promise<UndoOutcome> {
  const job = getJob(opts.dataRoot, jobId);
  if (!job) return { ok: false, reason: 'job_not_found', restored: [], auditId: null };
  if (job.status !== 'applied' && job.status !== 'failed') {
    return { ok: false, reason: 'job_not_applied', restored: [], auditId: null };
  }
  const restored: UndoOutcome['restored'] = [];
  for (const docId of docIds) {
    const path = opts.pathOf(docId);
    const snap = findSnapshot(opts.dataRoot, docId, jobId);
    if (!snap) {
      restored.push({ path, ok: false, reason: 'snapshot_missing' });
      continue;
    }
    try {
      const original = restoreSnapshot(snap);
      if (opts.writeNote) opts.writeNote(path, original);
      restored.push({ path, ok: true });
    } catch (err) {
      restored.push({ path, ok: false, reason: String(err) });
    }
  }
  const auditId = await writeAudit(opts, 'kb.egress.undo', {
    job_id: jobId,
    target: opts.target,
    restored: restored.filter((r) => r.ok).length,
    failed: restored.filter((r) => !r.ok).length,
    paths: restored.map((r) => r.path),
  });
  const allOk = restored.length > 0 && restored.every((r) => r.ok);
  finishJob({
    dataRoot: opts.dataRoot,
    jobId,
    status: allOk ? 'rolled_back' : 'failed',
    auditId,
  });
  return { ok: allOk, restored, auditId };
}
