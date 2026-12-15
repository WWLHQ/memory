// T0/T1 自动执行层（ECHO-LOOP v2 · E4，specs/tasks/ECHO-LOOP-V2.md §6/§6.1）。
//
// 只做「把既有候选按风险分档 + 限额 + 可撤销地执行」，不复制任何判定：
//   · 候选仍由 buildLifecycleProposals 纯演算得出；本层不新增候选、不改正文；
//   · T0（trust_adjustment）：低风险、可逆、即时；
//   · T1（archive / merge / quarantine）：必须有 24h 影子 + rollback_plan，满 24h 才执行；
//   · T2（delete / L0 改写 / 解除 locked·pinned / 跨项目 / 派生记录 revoke…）：本层永不调用。
//
// 硬边界：
//   · mode='off' 零写入、零审计，行为与改造前逐字一致（V2-10）；
//   · mode='shadow' 只写影子决策（detail.status='shadow'），不改任何记忆；
//   · 审批身份 subject='system:auto'，用 keys/lifecycle-approval.key 做 HMAC 签名，
//     无密钥时 blocked（绝不生成不可验签的「自动审批」）；
//   · 单项目每日 ≤ quota 个动作、影响面 ≤ floor(项目记忆数 × ratio)、同一记忆 24h 一次、
//     同类动作 7 天一次；locked/pinned/墓碑/L0 待迁移一律 blocked；
//   · 每个动作带 rollback_plan（due_at + undo_until + baseline + restore_patch），
//     撤销走 version+1 逐字节恢复（restore_patch 只回滚本层改过的元数据字段）；
//   · 验证：due_at 到期、期间无撤销/无 S10/无再次 reject → verified；有负向信号 → 自动回滚。
import type { AuditRecord, DecayClass, Memory, StorageBackend } from './types.ts';
import { sha256hex } from './sync.ts';
import {
  approveLifecycleProposal, applyLifecycleProposal, buildLifecycleProposals,
  type LifecycleAction,
  type LifecycleProposal,
} from './lifecycleProposal.ts';

const DAY_MS = 24 * 3600_000;

/** 自动层审批主体（唯一身份，审计里可据此筛出「不是人批的」） */
export const AUTO_APPROVER_SUBJECT = 'system:auto';
/** T1 影子时长：首次见到候选 → 24h 后才允许执行 */
export const T1_SHADOW_MS = DAY_MS;
/** T1 撤销窗口：漏洞是「用户当下没用到 ≠ 以后不用」，留 7 天一键恢复 */
export const AUTO_UNDO_TTL_MS = 7 * DAY_MS;
/** 同一记忆同类动作冷却 */
export const AUTO_ACTION_COOLDOWN_MS = 7 * DAY_MS;
/** 召回链路旁路触发节流（force 可跳过，供 cron / 测试） */
export const AUTO_RUN_MIN_GAP_MS = 10 * 60_000;
/** 单轮最多执行多少动作（防一次补齐把审计刷爆；影子行不受此限） */
export const AUTO_MAX_APPLY_PER_RUN = 50;

export type AutoTier = 'T0' | 'T1' | 'T2';

/**
 * 风险分档（§6 表）：T2 是「永不自动」集合，包含一切 delete / L0 / 解除保护 / 跨项目动作。
 * 注意 trust_adjustment 只改 confidence 一个数，可逆且不改正文，归 T0。
 */
export function autoTier(action: LifecycleAction | string): AutoTier {
  if (action === 'trust_adjustment') return 'T0';
  if (action === 'archive' || action === 'merge' || action === 'quarantine') return 'T1';
  return 'T2';
}

/** 自动层允许的动作白名单（V2-8：T2 一律不进执行分支；本函数是唯一判据） */
export function isAutoExecutable(action: string): boolean {
  return autoTier(action) !== 'T2';
}

export interface AutoRollbackPlan {
  /** 验证到期：此时进入 verified / 回滚检查 */
  due_at: number;
  /** 撤销窗口截止：过期后只允许看审计，不允许再自动/手工撤销 */
  undo_until: number;
  baseline: {
    version: number;
    content_hash: string;
    decay_class: DecayClass;
    confidence: number | null;
    merged_into: string | null;
    /** E6 误伤核算：动作前保护状态（用于看板「受保护记忆被自动改动 = 0」的实测口径） */
    locked: boolean;
    pinned: boolean;
  };
  /** 只回滚本层改过的元数据字段；正文与 trust 之外的一切都不在补丁里 */
  restore_patch: { decay_class?: DecayClass; confidence?: number; clear_merged_into?: boolean };
}

/** 构造回滚计划（纯函数）：baseline 取动作前的真实记忆，restore_patch 只描述本层会改的字段 */
export function buildRollbackPlan(
  proposal: LifecycleProposal, memory: Memory, now: number, verifyDays: number,
): AutoRollbackPlan {
  const restore: AutoRollbackPlan['restore_patch'] = {};
  if (proposal.action === 'trust_adjustment') {
    restore.confidence = typeof memory.confidence === 'number' ? memory.confidence : 0.5;
  } else if (proposal.action === 'archive' || proposal.action === 'quarantine') {
    restore.decay_class = memory.decay_class;
  } else if (proposal.action === 'merge') {
    restore.clear_merged_into = true;
  }
  return {
    due_at: now + Math.max(1, verifyDays) * DAY_MS,
    undo_until: now + AUTO_UNDO_TTL_MS,
    baseline: {
      version: memory.version,
      content_hash: sha256hex(memory.content),
      decay_class: memory.decay_class,
      confidence: typeof memory.confidence === 'number' ? memory.confidence : null,
      merged_into: typeof memory.merged_into === 'string' ? memory.merged_into : null,
      locked: memory.locked === true,
      pinned: memory.pinned === true,
    },
    restore_patch: restore,
  };
}

export interface LifecycleAutoInput {
  mode: 'off' | 'shadow' | 'active';
  t0: 'off' | 'active';
  t1: 'shadow' | 'active';
  now: number;
  dailyQuotaPerProject?: number;
  dailyImpactRatio?: number;
  perMemoryCooldownH?: number;
  verifyDays?: number;
  /** keys/lifecycle-approval.key；缺省 = 自动层不执行（blocked，不退化签名） */
  approvalKeyFile?: string;
  /** 跳过 10 分钟节流（cron / 测试） */
  force?: boolean;
}

export interface LifecycleAutoDecision {
  proposal_id: string;
  mem_id: string;
  project_id: string;
  action: LifecycleAction;
  tier: AutoTier;
  status: 'applied' | 'shadow' | 'shadow_wait' | 'blocked' | 'skipped';
  reason: string;
}

export interface LifecycleAutoResult {
  mode: LifecycleAutoInput['mode'];
  evaluated: number;
  shadow: number;
  applied: number;
  blocked: number;
  verified: number;
  rolled_back: number;
  decisions: LifecycleAutoDecision[];
  error?: string;
}

interface EchoActionRow {
  request_id: string;
  ts: number;
  detail: Record<string, unknown>;
}

function echoActionRows(audits: AuditRecord[]): EchoActionRow[] {
  return audits
    .filter((a) => a.action === 'echo_action' && typeof a.ts === 'number')
    .map((a) => ({ request_id: a.request_id, ts: a.ts, detail: (a.detail ?? {}) as Record<string, unknown> }));
}

function readRollbackPlan(raw: unknown): AutoRollbackPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<AutoRollbackPlan>;
  if (typeof r.due_at !== 'number' || typeof r.undo_until !== 'number') return null;
  if (!r.restore_patch || typeof r.restore_patch !== 'object') return null;
  return r as AutoRollbackPlan;
}

let lastAutoRunAt = 0;

/** 供测试重置进程内节流（不在生产路径调用） */
export function resetLifecycleAutoThrottle(): void {
  lastAutoRunAt = 0;
}

/**
 * 一轮自动执行：读全量记忆 + 审计 → 重新演算候选 → 分档限额 → 影子/执行 → 到期验证。
 * 全程失败不抛（自动层必须 fail-open，不阻断调用方），内部错误写进 result.error。
 */
export async function runLifecycleAuto(
  storage: StorageBackend, input: LifecycleAutoInput,
): Promise<LifecycleAutoResult> {
  const out: LifecycleAutoResult = {
    mode: input.mode, evaluated: 0, shadow: 0, applied: 0, blocked: 0,
    verified: 0, rolled_back: 0, decisions: [],
  };
  // V2-10：off 直接返回，一个 I/O 都不做
  if (input.mode === 'off') return out;
  if (!input.force && input.now - lastAutoRunAt < AUTO_RUN_MIN_GAP_MS) return out;
  lastAutoRunAt = input.now;
  const quota = input.dailyQuotaPerProject ?? 20;
  const impactRatio = input.dailyImpactRatio ?? 0.02;
  const cooldownMs = (input.perMemoryCooldownH ?? 24) * 3600_000;
  const verifyDays = input.verifyDays ?? 7;
  try {
    const [memories, audits] = await Promise.all([
      storage.listMemories({}),
      storage.queryAudit({}),
    ]);
    const proposals = buildLifecycleProposals(memories as Memory[], audits as AuditRecord[], input.now);
    out.evaluated = proposals.length;
    const memById = new Map(memories.map((m) => [m.mem_id, m] as const));
    const projectMemCount = new Map<string, number>();
    for (const m of memories) {
      projectMemCount.set(m.project_id, (projectMemCount.get(m.project_id) ?? 0) + 1);
    }
    const rows = echoActionRows(audits);
    const dayAgo = input.now - DAY_MS;
    const appliedIn24h = new Map<string, number>();
    const lastAppliedByMem = new Map<string, number>();
    const lastAppliedByMemAction = new Map<string, number>();
    /** proposal_id → 最近一次影子行的到期时间；用于 T1「满 24h 才执行」 */
    const shadowDue = new Map<string, number>();
    for (const row of rows) {
      const d = row.detail;
      const project = typeof d.project_id === 'string' ? d.project_id : '';
      if (d.status === 'applied' && project && row.ts >= dayAgo) {
        appliedIn24h.set(project, (appliedIn24h.get(project) ?? 0) + 1);
      }
      if (d.status === 'applied' && typeof d.mem_id === 'string') {
        const prev = lastAppliedByMem.get(d.mem_id);
        if (prev === undefined || row.ts > prev) lastAppliedByMem.set(d.mem_id, row.ts);
        const key = `${d.mem_id}|${String(d.action ?? '')}`;
        const prevA = lastAppliedByMemAction.get(key);
        if (prevA === undefined || row.ts > prevA) lastAppliedByMemAction.set(key, row.ts);
      }
      if (d.status === 'shadow' && typeof d.proposal_id === 'string' && typeof d.shadow_until === 'number') {
        shadowDue.set(d.proposal_id, d.shadow_until);
      }
    }
    /** 本轮已写过的影子/阻断行：同一提案同一原因 24h 内只留一条，避免 10 分钟一轮刷屏 */
    const writtenKeys = new Set<string>();
    const alreadyWritten = (status: string, proposalId: string, reason: string): boolean => {
      const key = `${status}|${proposalId}|${reason}`;
      if (writtenKeys.has(key)) return true;
      return rows.some((r) => r.ts >= dayAgo && r.detail.status === status
        && r.detail.proposal_id === proposalId && r.detail.reason === reason);
    };
    const markWritten = (status: string, proposalId: string, reason: string): void => {
      writtenKeys.add(`${status}|${proposalId}|${reason}`);
    };
    let approval: {
      loadOrCreateApprovalKey: (f: string) => Promise<string>;
      signApproval: typeof import('./lifecycleApproval.ts').signApproval;
      verifyApprovalSignature: typeof import('./lifecycleApproval.ts').verifyApprovalSignature;
    } | null = null;
    const audit = async (
      status: string, proposal: LifecycleProposal, reason: string, extra: Record<string, unknown> = {},
    ): Promise<void> => {
      await storage.appendAudit({
        request_id: `req_auto_${sha256hex(`${proposal.proposal_id}:${status}:${reason}:${input.now}`).slice(0, 32)}`,
        action: 'echo_action',
        ts: input.now,
        project_id: proposal.project_id,
        detail: {
          status, reason, proposal_id: proposal.proposal_id, mem_id: proposal.mem_id,
          target_reflection_id: proposal.target_reflection_id,
          action: proposal.action, tier: autoTier(proposal.action),
          target_version: proposal.target_version, target_content_hash: proposal.target_content_hash,
          proposed_patch: proposal.proposed_patch, mode: input.mode,
          ...extra,
        },
      });
    };

    for (const p of proposals) {
      const tier = autoTier(p.action);
      const mem = memById.get(p.mem_id);
      if (tier === 'T2') {
        // V2-8：T2（delete / L0 / 解除保护 / 跨项目）在本层零调用——只记决策，不写审计、不碰存储。
        out.decisions.push({
          proposal_id: p.proposal_id, mem_id: p.mem_id, project_id: p.project_id,
          action: p.action, tier, status: 'skipped', reason: 't2_manual',
        });
        continue;
      }
      if (p.stage === 'blocked') continue; // 受保护记忆的候选：留给人工，自动层不碰
      if (!mem) continue;
      const block = (reason: string): void => {
        out.blocked += 1;
        out.decisions.push({
          proposal_id: p.proposal_id, mem_id: p.mem_id, project_id: p.project_id,
          action: p.action, tier, status: 'blocked', reason,
        });
        if (!alreadyWritten('blocked', p.proposal_id, reason)) {
          markWritten('blocked', p.proposal_id, reason);
          void audit('blocked', p, reason).catch(() => { /* 观测旁路失败不影响召回 */ });
        }
      };
      if (mem.deleted) { block('memory_missing'); continue; }
      if (mem.locked || mem.pinned) { block('protected_memory'); continue; }
      if (mem.l0_migration_pending) { block('l0_pending'); continue; }
      if (p.action === 'merge' && typeof mem.merged_into === 'string'
        && mem.merged_into === p.proposed_patch.merge_into) { block('already_merged'); continue; }
      const projectCount = projectMemCount.get(p.project_id) ?? 0;
      const impactLimit = Math.max(0, Math.floor(projectCount * impactRatio));
      if ((appliedIn24h.get(p.project_id) ?? 0) >= quota) { block('daily_quota'); continue; }
      if ((appliedIn24h.get(p.project_id) ?? 0) >= impactLimit) { block('daily_impact_ratio'); continue; }
      const lastMem = lastAppliedByMem.get(p.mem_id);
      if (lastMem !== undefined && input.now - lastMem < cooldownMs) { block('memory_cooldown'); continue; }
      const lastAction = lastAppliedByMemAction.get(`${p.mem_id}|${p.action}`);
      if (lastAction !== undefined && input.now - lastAction < AUTO_ACTION_COOLDOWN_MS) {
        block('action_cooldown'); continue;
      }

      // 档位：总闸 shadow 时所有档位都只观察（14 天影子期）；active 时按 t0/t1 分档
      const tierMode = input.mode === 'shadow' ? 'shadow' : (tier === 'T0' ? input.t0 : input.t1);
      if (tierMode === 'off') continue;
      const plan = buildRollbackPlan(p, mem, input.now, verifyDays);
      if (tierMode === 'shadow') {
        out.shadow += 1;
        out.decisions.push({
          proposal_id: p.proposal_id, mem_id: p.mem_id, project_id: p.project_id,
          action: p.action, tier, status: 'shadow', reason: 'tier_shadow',
        });
        if (!alreadyWritten('shadow', p.proposal_id, 'tier_shadow')) {
          markWritten('shadow', p.proposal_id, 'tier_shadow');
          shadowDue.set(p.proposal_id, input.now + T1_SHADOW_MS);
          await audit('shadow', p, 'tier_shadow', {
            shadow_until: input.now + T1_SHADOW_MS, rollback_plan: plan,
          });
        }
        continue;
      }
      if (tier === 'T1') {
        const due = shadowDue.get(p.proposal_id);
        if (due === undefined) {
          // 首次见到 T1 候选：先落影子，24h 后才允许执行（V2-7：缺影子即不执行）
          out.shadow += 1;
          out.decisions.push({
            proposal_id: p.proposal_id, mem_id: p.mem_id, project_id: p.project_id,
            action: p.action, tier, status: 'shadow', reason: 't1_shadow_started',
          });
          if (!alreadyWritten('shadow', p.proposal_id, 't1_shadow_started')) {
            markWritten('shadow', p.proposal_id, 't1_shadow_started');
            shadowDue.set(p.proposal_id, input.now + T1_SHADOW_MS);
            await audit('shadow', p, 't1_shadow_started', {
              shadow_until: input.now + T1_SHADOW_MS, rollback_plan: plan,
            });
          }
          continue;
        }
        if (due > input.now) {
          out.decisions.push({
            proposal_id: p.proposal_id, mem_id: p.mem_id, project_id: p.project_id,
            action: p.action, tier, status: 'shadow_wait', reason: 't1_shadow_wait',
          });
          continue;
        }
      }
      // 执行：system:auto 签名审批（无密钥 = blocked，绝不无签名执行）
      if (!input.approvalKeyFile) { block('approval_key_unavailable'); continue; }
      if (!approval) {
        const mod = await import('./lifecycleApproval.ts');
        approval = {
          loadOrCreateApprovalKey: mod.loadOrCreateApprovalKey,
          signApproval: mod.signApproval,
          verifyApprovalSignature: mod.verifyApprovalSignature,
        };
      }
      if (out.applied >= AUTO_MAX_APPLY_PER_RUN) break;
      const key = await approval.loadOrCreateApprovalKey(input.approvalKeyFile);
      const signature = approval.signApproval(p, AUTO_APPROVER_SUBJECT, input.now, key);
      let result;
      try {
        const approved = approveLifecycleProposal(p, AUTO_APPROVER_SUBJECT, input.now, signature);
        result = await applyLifecycleProposal(storage, approved, AUTO_APPROVER_SUBJECT, input.now, {
          requireSignature: true,
          verifyApproval: (x: LifecycleProposal) => approval!.verifyApprovalSignature(x, key),
        });
      } catch (error) {
        block(`apply_error:${String(error)}`);
        continue;
      }
      if (result.status === 'applied') {
        out.applied += 1;
        appliedIn24h.set(p.project_id, (appliedIn24h.get(p.project_id) ?? 0) + 1);
        lastAppliedByMem.set(p.mem_id, input.now);
        lastAppliedByMemAction.set(`${p.mem_id}|${p.action}`, input.now);
        await audit('applied', p, 'auto_applied', {
          rollback_plan: plan,
          approval_subject: AUTO_APPROVER_SUBJECT,
          approval_proposal_hash: signature.proposal_hash,
          signature_status: 'signed',
          before_version: plan.baseline.version,
          after_version: result.memory?.version ?? null,
          before_hash: plan.baseline.content_hash,
          after_hash: result.memory ? sha256hex(result.memory.content) : null,
        });
        out.decisions.push({
          proposal_id: p.proposal_id, mem_id: p.mem_id, project_id: p.project_id,
          action: p.action, tier, status: 'applied', reason: 'auto_applied',
        });
      } else {
        block(`apply_${result.status}`);
      }
    }
    // 到期验证：只读 + 必要的回滚；失败留待下一轮重试（不写「已验证」冒充）
    if (input.mode === 'active') {
      const verified = await verifyDueAutoActions(storage, audits as AuditRecord[], input.now, verifyDays);
      out.verified = verified.verified;
      out.rolled_back = verified.rolled_back;
    }
  } catch (error) {
    lastAutoRunAt = 0;
    out.error = String(error);
  }
  return out;
}

export interface UndoAutoActionOptions {
  actor: string;
  /** 内部验证回滚可越过撤销窗口（验证到期与撤销窗口同为 7 天，边界上要能自愈） */
  allowExpired?: boolean;
}

export interface UndoAutoActionResult {
  status: 'rolled_back' | 'already' | 'not_found' | 'expired' | 'blocked' | 'conflict';
  proposal_id: string;
  mem_id: string | null;
  reason?: string;
  version?: { before: number; after: number } | null;
}

/**
 * 撤销一次自动动作：按审计里的 rollback_plan.restore_patch 做 version+1 的逐字节恢复。
 * 只允许在 undo_until 前撤销；已撤销过返回 already；没有可撤销动作返回 not_found。
 */
export async function undoAutoAction(
  storage: StorageBackend, proposalId: string, now: number, opts: UndoAutoActionOptions,
): Promise<UndoAutoActionResult> {
  const rows = echoActionRows(await storage.queryAudit({ action: 'echo_action' }))
    .filter((r) => r.detail.proposal_id === proposalId)
    .sort((a, b) => a.ts - b.ts);
  if (rows.length === 0) return { status: 'not_found', proposal_id: proposalId, mem_id: null };
  const applied = [...rows].reverse().find((r) => r.detail.status === 'applied');
  if (!applied) return { status: 'not_found', proposal_id: proposalId, mem_id: null };
  const memId = typeof applied.detail.mem_id === 'string' ? applied.detail.mem_id : null;
  if (rows.some((r) => r.ts > applied.ts
    && (r.detail.status === 'rolled_back' || r.detail.status === 'verified'))) {
    return { status: 'already', proposal_id: proposalId, mem_id: memId, reason: 'already_closed' };
  }
  const plan = readRollbackPlan(applied.detail.rollback_plan);
  if (!plan) return { status: 'blocked', proposal_id: proposalId, mem_id: memId, reason: 'rollback_plan_missing' };
  if (!opts.allowExpired && now > plan.undo_until) {
    return { status: 'expired', proposal_id: proposalId, mem_id: memId, reason: 'undo_window_closed' };
  }
  if (!memId) return { status: 'blocked', proposal_id: proposalId, mem_id: null, reason: 'mem_id_missing' };
  const current = await storage.getMemory(memId);
  if (!current) return { status: 'blocked', proposal_id: proposalId, mem_id: memId, reason: 'memory_missing' };
  if (current.locked || current.pinned) {
    return { status: 'blocked', proposal_id: proposalId, mem_id: memId, reason: 'protected_memory' };
  }
  if (!storage.compareAndSwapMemory) {
    return { status: 'blocked', proposal_id: proposalId, mem_id: memId, reason: 'cas_not_supported' };
  }
  const next: Memory = { ...current, version: current.version + 1, updated_at: now };
  if (plan.restore_patch.decay_class) next.decay_class = plan.restore_patch.decay_class;
  if (typeof plan.restore_patch.confidence === 'number') next.confidence = plan.restore_patch.confidence;
  if (plan.restore_patch.clear_merged_into) delete next.merged_into;
  if (!await storage.compareAndSwapMemory(current, next)) {
    return { status: 'conflict', proposal_id: proposalId, mem_id: memId, reason: 'cas_failed' };
  }
  await storage.appendAudit({
    request_id: `req_undo_${sha256hex(`${proposalId}:${opts.actor}:${now}`).slice(0, 32)}`,
    action: 'echo_action',
    ts: now,
    project_id: typeof applied.detail.project_id === 'string' ? applied.detail.project_id : undefined,
    detail: {
      status: 'rolled_back', reason: opts.allowExpired ? 'verification_failed' : 'manual_undo',
      proposal_id: proposalId, mem_id: memId, action: applied.detail.action ?? null,
      actor: opts.actor, undo_of: applied.request_id,
      before_version: current.version, after_version: next.version,
      before_hash: sha256hex(current.content), after_hash: sha256hex(next.content),
    },
  });
  return {
    status: 'rolled_back', proposal_id: proposalId, mem_id: memId,
    version: { before: current.version, after: next.version },
  };
}

/** 验证窗口内的负向信号（S10 纠正 / 显式 reject / 再被 memory_op reject） */
function hasNegativeSignalSince(
  audits: AuditRecord[], memId: string, since: number,
): boolean {
  for (const a of audits) {
    if (typeof a.ts !== 'number' || a.ts <= since) continue;
    const d = (a.detail ?? {}) as Record<string, unknown>;
    if (a.action === 'reflection_feedback') {
      const e = d.event as { mem_id?: unknown; verdict?: unknown } | undefined;
      if (e && e.mem_id === memId && e.verdict === 'reject') return true;
    } else if (a.action === 'memory_op') {
      if (d.mem_id === memId && d.op === 'reject') return true;
    } else if (a.action === 'echo_receipt') {
      const cited = Array.isArray(d.cited) ? (d.cited as unknown[]) : [];
      if (d.kind === 'correction' && cited.includes(memId)) return true;
    } else if (a.action === 'auto_feedback_decision') {
      if (d.mem_id === memId && d.verdict === 'reject') return true;
    }
  }
  return false;
}

/** 到期验证（§6.1）：无撤销 + 无 S10 + 未被再次 reject → verified；否则自动回滚 */
export async function verifyDueAutoActions(
  storage: StorageBackend, audits: AuditRecord[], now: number, verifyDays = 7,
): Promise<{ verified: number; rolled_back: number }> {
  const out = { verified: 0, rolled_back: 0 };
  const rows = echoActionRows(audits).sort((a, b) => a.ts - b.ts);
  const closed = new Set<string>();
  for (const r of rows) {
    if ((r.detail.status === 'rolled_back' || r.detail.status === 'verified')
      && typeof r.detail.proposal_id === 'string') closed.add(r.detail.proposal_id);
  }
  const dueMap = new Map<string, EchoActionRow>();
  for (const r of rows) {
    if (r.detail.status !== 'applied') continue;
    const id = typeof r.detail.proposal_id === 'string' ? r.detail.proposal_id : '';
    if (!id || closed.has(id)) continue;
    const plan = readRollbackPlan(r.detail.rollback_plan);
    const due = plan?.due_at ?? r.ts + Math.max(1, verifyDays) * DAY_MS;
    if (due <= now) dueMap.set(id, r);
  }
  for (const [proposalId, applied] of dueMap) {
    const memId = typeof applied.detail.mem_id === 'string' ? applied.detail.mem_id : '';
    if (!memId) continue;
    if (hasNegativeSignalSince(audits, memId, applied.ts)) {
      const undo = await undoAutoAction(storage, proposalId, now, {
        actor: AUTO_APPROVER_SUBJECT, allowExpired: true,
      }).catch(() => null);
      if (undo?.status === 'rolled_back') out.rolled_back += 1;
      continue;
    }
    await storage.appendAudit({
      request_id: `req_verify_${sha256hex(`${proposalId}:${now}`).slice(0, 32)}`,
      action: 'echo_action',
      ts: now,
      project_id: typeof applied.detail.project_id === 'string' ? applied.detail.project_id : undefined,
      detail: {
        status: 'verified', reason: 'verify_window_passed', proposal_id: proposalId,
        mem_id: memId, action: applied.detail.action ?? null, verify_days: verifyDays,
        applied_request_id: applied.request_id,
      },
    });
    out.verified += 1;
  }
  return out;
}
