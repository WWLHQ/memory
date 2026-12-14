// P6 宿主层 · 写回接线（KB-MOUNT v1 §7.3 / §7.6）。
// 内核（syncWriteback / syncConflict / syncGate）已经会判定；这里补上三件宿主才能做的事：
//   1) **读目标与写目标**：只对 Obsidian 源的真文件；doc_id → catalog → source.root + doc.path；
//   2) **计划缓存**：plan 的文本只放主进程内存（正文不进旁表），apply 时按 plan_id 取回并复核 plan_hash，
//      渲染层拿不到、也换不掉计划文本（换不掉就不是「可信确认」）；
//   3) **冲突旁车**：标记块畸形/多块时不再猜，直接登记 conflicts.json + `<vault>/.memagent-conflicts/`。
// 一道显式闸：写回白名单 = 该源 policy.egress ≠ deny（默认 deny，须用户在页面上显式开）。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync } from '../core/memagent/atomicFile.ts';
import { KbStore } from '../core/memagent/knowledge/store.ts';
import { getSource } from '../core/memagent/knowledge/sourceConfig.ts';
import {
  SYNC_BLOCK_BEGIN, SYNC_BLOCK_END, type KbSyncJob, type SyncConflictDecision,
} from '../core/memagent/knowledge/syncTypes.ts';
import {
  planWriteback, confirmWriteback, applyWriteback, undoWriteback,
  type WritebackPlan,
} from '../core/memagent/knowledge/syncWriteback.ts';
import { loadSyncLedger, loadConflicts, docStateOf } from '../core/memagent/knowledge/syncLedger.ts';
import { checkWritebackGate } from '../core/memagent/knowledge/syncGate.ts';
import { openConflict, resolveConflict, conflictSidecarDir, listOpenConflicts } from '../core/memagent/knowledge/syncConflict.ts';
import { ulid } from '../core/memagent/ulid.ts';
import type { KbItem, KbSource } from '../core/memagent/knowledge/types.ts';
import type { StorageBackend } from '../core/memagent/types.ts';

export interface SyncIpcDeps {
  dataRoot: string;
  storage: Pick<StorageBackend, 'appendAudit'>;
  now?: () => number;
}

export interface SyncOpResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
  code?: string;
}

interface CachedPlan {
  plan: WritebackPlan;
  filePath: string;
  docId: string;
  createdAt: number;
  /** 计划时的白名单判定（确认时按同一值复核，避免中途改策略绕过） */
  whitelisted: boolean;
}

/** 计划缓存：只放内存（正文不落旁表），最多 50 条，进程重启即失效 */
const planCache = new Map<string, CachedPlan>();
const PLAN_CACHE_LIMIT = 50;

/** 测试用：清空计划缓存（生产不需要） */
export function resetSyncPlanCache(): void {
  planCache.clear();
}

function rememberPlan(entry: CachedPlan): void {
  planCache.set(entry.plan.plan_id, entry);
  while (planCache.size > PLAN_CACHE_LIMIT) {
    const oldest = planCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    planCache.delete(oldest);
  }
}

/** doc_id → 真文件路径（只认 Obsidian 源；云源没有本地可写目标） */
function resolveLocalDoc(
  dataRoot: string,
  docId: string,
): { ok: true; filePath: string; source: KbSource; docPath: string } | { ok: false; code: string; error: string } {
  const store = new KbStore(dataRoot);
  const doc = store.loadCatalog().get(docId);
  if (!doc) return { ok: false, code: 'doc_not_found', error: '未找到该文档（先扫描一次）' };
  const source = getSource(dataRoot, doc.source_id);
  if (!source) return { ok: false, code: 'source_not_found', error: '文档所属的接入源已不存在' };
  if (source.kind !== 'obsidian') {
    return { ok: false, code: 'not_writable_target', error: '该源不是本地 Markdown 源，P6 写回暂只开 Obsidian 标记块' };
  }
  const filePath = join(source.root, doc.path);
  if (!existsSync(filePath)) return { ok: false, code: 'file_missing', error: '目标文件已不在磁盘上（先重新扫描）' };
  return { ok: true, filePath, source, docPath: doc.path };
}

function readVaultText(filePath: string): string {
  return readFileSync(filePath, 'utf8');
}

/** 标记块写入：唯一允许本地贡献的正文区域；畸形/多块一律拒（交给人裁决） */
export function applyMemoryBlock(
  text: string,
  blockBody: string,
): { ok: true; text: string; created: boolean } | { ok: false; code: 'E_BLOCK_MALFORMED' | 'E_BLOCK_INVALID'; error: string } {
  if (blockBody.includes(SYNC_BLOCK_BEGIN) || blockBody.includes(SYNC_BLOCK_END)) {
    return { ok: false, code: 'E_BLOCK_INVALID', error: '标记块内容里不能再出现 begin/end 标记' };
  }
  const beginCount = countOf(text, SYNC_BLOCK_BEGIN);
  const endCount = countOf(text, SYNC_BLOCK_END);
  if (beginCount > 1 || endCount > 1) {
    return { ok: false, code: 'E_BLOCK_MALFORMED', error: `标记块出现 ${beginCount} 个 begin / ${endCount} 个 end，需人工裁决` };
  }
  const block = `${SYNC_BLOCK_BEGIN}\n${blockBody.replace(/\s+$/, '')}\n${SYNC_BLOCK_END}`;
  if (beginCount === 0 && endCount === 0) {
    const base = text.endsWith('\n') ? text : `${text}\n`;
    return { ok: true, text: `${base}\n${block}\n`, created: true };
  }
  if (beginCount !== endCount) {
    return { ok: false, code: 'E_BLOCK_MALFORMED', error: `标记块不配对（begin ${beginCount} / end ${endCount}），需人工裁决` };
  }
  const beginAt = text.indexOf(SYNC_BLOCK_BEGIN);
  const endAt = text.indexOf(SYNC_BLOCK_END);
  if (endAt < beginAt) {
    return { ok: false, code: 'E_BLOCK_MALFORMED', error: '标记块顺序颠倒（end 在 begin 之前），需人工裁决' };
  }
  const next = `${text.slice(0, beginAt)}${block}${text.slice(endAt + SYNC_BLOCK_END.length)}`;
  return { ok: true, text: next, created: false };
}

function countOf(text: string, needle: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at < 0) return count;
    count += 1;
    from = at + needle.length;
  }
}

/** 默认块内容：该文档已写入的 L1 结论（没有就拒，不编造） */
export function buildBlockFromItems(items: readonly KbItem[]): string | null {
  const usable = items.filter((i) => i.gate_status === 'written' && i.conclusion.trim().length > 0);
  if (usable.length === 0) return null;
  const lines = [
    '> 本区块由 memagent 生成并维护，请勿手改；要改请改上方正文。',
    '',
  ];
  for (const item of usable.slice(0, 12)) {
    lines.push(`- **${item.category}** ${item.conclusion.trim()}${item.mem_id ? ` （mem ${item.mem_id}）` : ''}`);
  }
  return lines.join('\n');
}

export async function syncInvoke(
  op: unknown,
  body: Record<string, unknown>,
  deps: SyncIpcDeps,
): Promise<SyncOpResult> {
  const now = deps.now?.() ?? Date.now();
  const auditDeps = {
    dataRoot: deps.dataRoot, storage: deps.storage, now, newId: ulid,
  };

  switch (op) {
    case 'syncStatus': {
      // 只读：不写盘、不建库
      const ledger = loadSyncLedger(deps.dataRoot);
      const conflicts = loadConflicts(deps.dataRoot);
      return {
        ok: true,
        data: {
          writebackTotal: ledger.writeback_total,
          /** 前 10 次必须人工确认 */
          confirmFirstN: 10,
          jobs: ledger.jobs.slice(-50).map(publicJob),
          compensation: ledger.compensation.slice(-20),
          suspended: Object.values(ledger.docs)
            .filter((d) => d.suspended)
            .map((d) => ({ doc_id: d.doc_id, reason: d.suspended_reason, base_rev: d.base_rev })),
          conflicts: conflicts.slice(-100).map((c) => ({
            conflict_id: c.conflict_id,
            doc_id: c.doc_id,
            kind: c.kind,
            status: c.status,
            sidecar: c.sidecar,
            created_at: c.created_at,
            resolved_at: c.resolved_at,
            note: c.note,
          })),
          openCount: listOpenConflicts(deps.dataRoot).length,
          pendingPlans: planCache.size,
        },
      };
    }

    case 'syncPlan': {
      const docId = typeof body.docId === 'string' ? body.docId : '';
      if (!docId) return { ok: false, code: 'bad_request', error: '缺 docId' };
      const resolved = resolveLocalDoc(deps.dataRoot, docId);
      if (!resolved.ok) return { ok: false, code: resolved.code, error: resolved.error };

      const store = new KbStore(deps.dataRoot);
      const blockText = typeof body.blockText === 'string' && body.blockText.trim().length > 0
        ? body.blockText
        : buildBlockFromItems(store.loadItems().filter((i) => i.doc_id === docId));
      if (blockText === null) {
        return { ok: false, code: 'no_items', error: '该文档还没有已写入的记忆结论：先提炼，再写回' };
      }

      const external = readVaultText(resolved.filePath);
      const local = applyMemoryBlock(external, blockText);
      const whitelisted = resolved.source.policy.egress !== 'deny';
      if (!local.ok) {
        // 标记块畸形：不猜，登记冲突交人裁决
        const record = await openConflict(auditDeps, {
          docId,
          kind: 'body',
          sidecarDir: conflictSidecarDir(resolved.source.root, ''),
          texts: { local: blockText, external },
        });
        return {
          ok: false,
          code: local.code === 'E_BLOCK_INVALID' ? 'block_invalid' : 'E_CONFLICT_OPENED',
          error: local.error,
          data: { conflictId: record.conflict_id, sidecar: record.sidecar },
        };
      }

      const plan = planWriteback({
        dataRoot: deps.dataRoot,
        docId,
        baseText: external,
        localText: local.text,
        externalText: external,
        whitelisted,
        humanConfirmed: body.humanConfirmed === true,
        batchSize: 1,
        now,
        newId: ulid,
      });
      if (plan.conflict) {
        const record = await openConflict(auditDeps, {
          docId,
          kind: plan.conflictKind ?? 'body',
          sidecarDir: conflictSidecarDir(resolved.source.root, ''),
          texts: { local: local.text, external },
        });
        return {
          ok: false,
          code: 'E_CONFLICT_OPENED',
          error: '三方合并判为冲突，已登记待裁决（不静默择一）',
          data: { conflictId: record.conflict_id, sidecar: record.sidecar },
        };
      }

      rememberPlan({ plan, filePath: resolved.filePath, docId, createdAt: now, whitelisted });
      return {
        ok: true,
        data: {
          planId: plan.plan_id,
          docId,
          changed: plan.changed,
          bytes: plan.bytes,
          requireHuman: plan.requireHuman,
          gate: plan.gate,
          whitelisted,
          blockCreated: local.created,
          filePath: resolved.filePath,
          fields: plan.fields,
          suggestions: plan.suggestions,
          /** 预览只给摘要，不回整篇正文 */
          preview: plan.text === null ? null : plan.text.slice(0, 800),
        },
      };
    }

    case 'syncConfirm': {
      const planId = typeof body.planId === 'string' ? body.planId : '';
      const cached = planCache.get(planId);
      if (!cached) return { ok: false, code: 'E_PLAN_NOT_FOUND', error: '计划已失效（进程重启或超过缓存上限）：请重新生成计划' };
      // 「确认」这一次点击**就是**人工确认：闸门在这里用 humanConfirmed=true 重算，
      // 该源未开写回 / 文档暂停 / 10 秒节流仍然会挡（其余条件不因点击而消失）。
      const ledger = loadSyncLedger(deps.dataRoot);
      const gate = checkWritebackGate({
        whitelisted: cached.whitelisted,
        state: docStateOf(ledger, cached.plan.doc_id),
        writebackTotal: ledger.writeback_total,
        humanConfirmed: true,
        now,
      });
      const confirmed = confirmWriteback({
        dataRoot: deps.dataRoot,
        plan: { ...cached.plan, gate, requireHuman: gate.requireHuman },
        now,
        newId: ulid,
      });
      if (!confirmed.ok || !confirmed.job) {
        return { ok: false, code: confirmed.reason ?? 'E_CONFIRM_FAILED', error: gateMessage(confirmed.reason) };
      }
      return { ok: true, data: { job: publicJob(confirmed.job) } };
    }

    case 'syncApply': {
      const jobId = typeof body.jobId === 'string' ? body.jobId : '';
      const planId = typeof body.planId === 'string' ? body.planId : '';
      const ledger = loadSyncLedger(deps.dataRoot);
      const job = ledger.jobs.find((j) => j.job_id === jobId);
      if (!job) return { ok: false, code: 'E_JOB_NOT_FOUND', error: '未找到该写回任务' };
      const cached = planCache.get(planId) ?? findPlanByDoc(job.doc_id);
      if (!cached) return { ok: false, code: 'E_PLAN_NOT_FOUND', error: '计划已失效：请重新生成并确认' };
      const resolved = resolveLocalDoc(deps.dataRoot, job.doc_id);
      if (!resolved.ok) return { ok: false, code: resolved.code, error: resolved.error };

      const outcome = await applyWriteback(
        {
          dataRoot: deps.dataRoot,
          storage: deps.storage,
          readText: () => readVaultText(resolved.filePath),
          writeText: (_docId, text) => atomicWriteFileSync(resolved.filePath, text),
          now,
          newId: ulid,
        },
        // 人工确认发生在 confirm 那一步：apply 以任务记录的 human_confirmed 为准，
        // 不接受渲染层「再声明一次已确认」来绕过前 10 次闸门。
        { jobId, plan: cached.plan, humanConfirmed: job.human_confirmed },
      );
      if (outcome.ok) planCache.delete(cached.plan.plan_id);
      return {
        ok: outcome.ok,
        code: outcome.ok ? undefined : outcome.reason,
        error: outcome.ok ? undefined : gateMessage(outcome.reason),
        data: { jobId: outcome.jobId, verify: outcome.verify, snapshot: outcome.snapshot, tampered: outcome.tampered === true },
      };
    }

    case 'syncUndo': {
      const jobId = typeof body.jobId === 'string' ? body.jobId : '';
      const ledger = loadSyncLedger(deps.dataRoot);
      const job = ledger.jobs.find((j) => j.job_id === jobId);
      if (!job) return { ok: false, code: 'E_JOB_NOT_FOUND', error: '未找到该写回任务' };
      const resolved = resolveLocalDoc(deps.dataRoot, job.doc_id);
      if (!resolved.ok) return { ok: false, code: resolved.code, error: resolved.error };
      const outcome = await undoWriteback(
        {
          dataRoot: deps.dataRoot,
          storage: deps.storage,
          readText: () => readVaultText(resolved.filePath),
          writeText: (_docId, text) => atomicWriteFileSync(resolved.filePath, text),
          now,
          newId: ulid,
        },
        { jobId },
      );
      return {
        ok: outcome.ok,
        code: outcome.ok ? undefined : outcome.reason,
        error: outcome.ok ? undefined : gateMessage(outcome.reason),
        data: { restored: outcome.restored },
      };
    }

    case 'conflictResolve': {
      const conflictId = typeof body.conflictId === 'string' ? body.conflictId : '';
      const decision = body.decision;
      const allowed: SyncConflictDecision[] = ['resolved_local', 'resolved_external', 'resolved_merge', 'ignored'];
      if (!allowed.includes(decision as SyncConflictDecision)) {
        return { ok: false, code: 'bad_request', error: '裁决必须是 resolved_local / resolved_external / resolved_merge / ignored' };
      }
      const result = await resolveConflict(auditDeps, {
        conflictId,
        decision: decision as SyncConflictDecision,
        note: typeof body.note === 'string' ? body.note : null,
      });
      return result.ok
        ? { ok: true, data: { resumed: result.resumed } }
        : { ok: false, code: result.reason, error: result.reason === 'E_CONFLICT_NOT_FOUND' ? '未找到该冲突' : '该冲突已裁决过' };
    }

    default:
      return { ok: false, code: 'unsupported_op', error: `不支持的操作: ${String(op)}` };
  }
}

function findPlanByDoc(docId: string): CachedPlan | null {
  let hit: CachedPlan | null = null;
  for (const entry of planCache.values()) {
    if (entry.docId === docId) hit = entry;
  }
  return hit;
}

/** 任务对外投影：不含正文，只给判断需要的字段 */
function publicJob(job: KbSyncJob) {
  return {
    job_id: job.job_id,
    doc_id: job.doc_id,
    status: job.status,
    verify: job.verify,
    human_confirmed: job.human_confirmed,
    created_at: job.created_at,
    applied_at: job.applied_at,
    snapshot: job.snapshot,
    before_hash: job.before_hash,
    after_hash: job.after_hash,
  };
}

const GATE_MESSAGES: Record<string, string> = {
  E_NOT_WHITELISTED: '该源未开启写回（出站仍为 deny）：先在「出站」里显式允许',
  E_DOC_SUSPENDED: '该文档有未裁决冲突，写回已暂停',
  E_WRITEBACK_LOOP: '检测到自写环，已跳过',
  E_RATE_LIMITED: '距上次写回不足 10 秒，触发了节流',
  E_CONFIRM_REQUIRED: '前 10 次写回必须人工确认',
  E_BATCH_OVER_LIMIT: '单批超过 20 条，整批拒绝',
  E_CONFLICT_UNRESOLVED: '仍有未裁决冲突',
  E_NO_CHANGE: '内容没有变化，无需写回',
  E_NO_TEXT: '计划里没有可写文本',
  E_TARGET_CHANGED: '确认后目标文件被别人改过：拒绝覆盖，请重新生成计划',
  E_PLAN_TAMPERED: '计划文本与确认时不一致：拒绝执行',
  E_WRITEBACK_VERIFY_FAILED: '写入后回读不一致：已进补偿队列，未回滚',
  E_JOB_NOT_CONFIRMED: '任务不是「已确认」状态，不能执行',
  E_NO_SNAPSHOT: '找不到写前快照，无法撤销',
  E_ALREADY_UNDONE: '该任务已撤销过',
  E_PLAN_NOT_FOUND: '计划已失效：请重新生成',
  E_JOB_NOT_FOUND: '未找到该写回任务',
};

export function gateMessage(reason: string | undefined): string {
  if (!reason) return '操作失败';
  return GATE_MESSAGES[reason] ?? `操作失败（${reason}）`;
}
