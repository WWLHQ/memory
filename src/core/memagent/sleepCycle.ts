// 睡眠闭环（ECHO-LOOP v2 · E5，specs/tasks/ECHO-LOOP-V2.md §7.1/§7.3）：
// 每晚一次把「白天产生的真实审计」收敛成可验证的状态，不新增任何判定引擎。
//
// 八步（顺序固定，逐步可关；报告如实反映每一步做了多少）：
//   ① 回执补偿：补齐过期且无任何回执的召回，记 coverage_gap（只记 client + 原因，不记正文）
//   ② utility 重算 + 投影（T0）：复用 echoUtility.refreshUtilityProjection，shadow 只写快照
//   ③ 精确重复合并 / 冷归档（T1）：复用 lifecycleAuto.runLifecycleAuto（影子 24h + 签名 + 限额）
//   ④ 冲突检测：只出候选（echo_action status=candidate, tier=T2），绝不自动改记忆
//   ⑤ 冷归档：由 ③ 的 archive 候选覆盖（cold + 90 天无引用），本层不另写一套
//   ⑥ 复活：archived/dormant 被冷层补查命中（sim ≥0.8）且词面重合 ≥2 → warm（可逆）
//   ⑦ GC 演算：coreGc(dry_run=true)，只演算不落库
//   ⑧ 回滚检查：由 ③ 的 verifyDueAutoActions 覆盖（到期无负向 → verified，有负向 → 自动回滚）
//
// 硬边界：
//   · 全部开关（回执/投影/自动层）都是 off 时整轮零 I/O、零审计（V2-10 同口径）；
//   · 复活只改 decay_class 与 last_access_time，不改 content / trust / L0 / locked·pinned；
//   · 30 天内复活 2 次且无独立信号 → 不再复活并冷却 30 天（防抖动，§7.3）；
//   · 冲突只作候选（T2 人工裁决），不写 superseded_by；候选按 conflict_id 7 天去重；
//   · 任何一步失败都不阻断后续步骤，错误汇总进 report.error，绝不伪造「已完成」。
import type { AuditAction, AuditRecord, Memory, StorageBackend } from './types.ts';
import { ulid } from './ulid.ts';
import { sha256hex } from './sync.ts';
import { tokenize } from './vector.ts';
import { collectUtilitySamples, computeUtility, refreshUtilityProjection } from './echoUtility.ts';
import { ECHO_RECEIPT_TTL_MS, recordCoverageGap } from './echoReceipt.ts';
import { detectConflicts } from './conflict.ts';
import { runLifecycleAuto } from './lifecycleAuto.ts';
import { coreGc } from './memories.ts';
import { deriveUserProfile } from './echoProfileCard.ts';
import type { EchoLifecycleAuto, EchoSwitchMode } from '../../shared/growthConfig.ts';

const DAY_MS = 24 * 3600_000;

/** 回执补偿回看窗口：只看最近一天（更老的召回已在当日轮次补过，缺口行可长期留档） */
export const SLEEP_RECEIPT_WINDOW_MS = DAY_MS;
/** 单轮最多补多少条缺口（防止历史积压把审计刷爆；超出的下一轮继续） */
export const SLEEP_MAX_GAPS_PER_RUN = 200;
/** 复活门槛：冷层补查相似度 ≥0.8 且与查询词面重合 ≥2 */
export const RESURRECT_MIN_SIM = 0.8;
export const RESURRECT_MIN_OVERLAP = 2;
/** 单轮最多复活多少条（一次只恢复 top 结果，避免批量回温把冷层搬空） */
export const RESURRECT_MAX_PER_RUN = 10;
/** 复活后的观察窗口：期间再被弃用即视为「复活无效」，由后续候选与负向信号自然收敛 */
export const RESURRECT_OBSERVE_MS = 7 * DAY_MS;
/** 抖动护栏：30 天内复活 2 次仍无独立信号 → 不再复活，冷却 30 天 */
export const RESURRECT_FLAP_WINDOW_MS = 30 * DAY_MS;
export const RESURRECT_FLAP_COUNT = 2;
export const RESURRECT_REARCHIVE_COOLDOWN_MS = 30 * DAY_MS;
/** 冲突候选单轮上限与去重窗口 */
export const CONFLICT_CANDIDATE_MAX = 50;
export const CONFLICT_CANDIDATE_DEDUP_MS = 7 * DAY_MS;

export interface SleepCycleInput {
  now: number;
  /** 回执总闸（echo.receipt_mode）：off 不补缺口 */
  receiptMode: EchoSwitchMode;
  /** 效用投影（echo.projection）：off 不投影 */
  projection: EchoSwitchMode;
  /** 自动执行层配置（echo.lifecycle_auto）：off 时连候选都不写 */
  lifecycle: EchoLifecycleAuto;
  /** keys/lifecycle-approval.key；缺省 = T1 执行会 blocked（与 E4 同口径） */
  approvalKeyFile?: string;
  /** E6 画像：默认 false；true 时每周落一条 echo_profile_card（睡眠轮每日调，靠 7 天闸门收敛） */
  profileDerive?: boolean;
  /** 跳过内部节流（cron / 测试） */
  force?: boolean;
}

interface ReceiptCompensation {
  scanned: number;
  compensated: number;
  covered: number;
  silent: number;
  pending: number;
  capped: boolean;
}

export interface SleepCycleReport {
  request_id: string;
  mode: 'off' | 'mixed';
  receipts: ReceiptCompensation;
  utility: { mode: EchoSwitchMode; evaluated: number; written: number; moved: number } | null;
  lifecycle: {
    mode: EchoLifecycleAuto['mode']; evaluated: number; shadow: number; applied: number;
    blocked: number; verified: number; rolled_back: number;
  } | null;
  conflicts: { detected: number; candidates_written: number; auto_supersede_eligible: number };
  revival: { candidates: number; warmed: number; shadowed: number; rearchived: number; held: number };
  gc: { would_decay: number } | null;
  /** E6 画像：关闭时 null（零 I/O）；开启时如实给 skipped/empty/written 与卡数 */
  profile: { status: 'skipped' | 'empty' | 'written'; cards: number; reason?: string } | null;
  error?: string;
}

export interface ResurrectionCandidate {
  mem_id: string;
  project_id: string;
  recall_id: string;
  sim: number;
  overlap: number;
  decay_class: 'archived' | 'dormant';
}

interface BackfillRow {
  recall_id: string;
  ts: number;
  project_id: string;
  query: string;
  mem_id: string;
  sim: number;
}

/** 从 recall 审计里读冷层补查事实（只认 agent.ts 真实写入的 cold_backfill 数组） */
function coldBackfillRows(audits: AuditRecord[], since: number): BackfillRow[] {
  const out: BackfillRow[] = [];
  for (const a of audits) {
    if (a.action !== 'recall' || typeof a.ts !== 'number' || a.ts < since) continue;
    const d = (a.detail ?? {}) as Record<string, unknown>;
    const rows = Array.isArray(d.cold_backfill) ? (d.cold_backfill as Array<Record<string, unknown>>) : [];
    if (rows.length === 0) continue;
    const query = typeof d.query === 'string' ? d.query : '';
    for (const row of rows) {
      const memId = typeof row.mem_id === 'string' ? row.mem_id : '';
      const sim = typeof row.sim === 'number' ? row.sim : Number.NaN;
      if (!memId || !Number.isFinite(sim)) continue;
      out.push({
        recall_id: a.request_id, ts: a.ts, query, mem_id: memId, sim,
        project_id: typeof a.project_id === 'string' ? a.project_id : '',
      });
    }
  }
  return out;
}

/** 词面重合数（与召回分词同源；不做语义推断） */
export function lexicalOverlap(query: string, content: string): number {
  if (!query || !content) return 0;
  const q = new Set(tokenize(query));
  const doc = new Set(tokenize(content));
  let n = 0;
  for (const t of q) if (doc.has(t)) n += 1;
  return n;
}

/**
 * 复活候选（纯函数）：archived/dormant 被冷层补查命中且相似度/词面双达标。
 * 同一记忆取最高 sim；locked/pinned/墓碑不参与（不恢复保护状态，也不复活已删条目）。
 */
export function detectResurrectionCandidates(
  memories: Memory[], audits: AuditRecord[], now: number, windowMs = SLEEP_RECEIPT_WINDOW_MS,
): ResurrectionCandidate[] {
  const byId = new Map(memories.map((m) => [m.mem_id, m] as const));
  const best = new Map<string, ResurrectionCandidate>();
  for (const row of coldBackfillRows(audits, now - windowMs)) {
    const m = byId.get(row.mem_id);
    if (!m || m.deleted || m.locked || m.pinned) continue;
    if (m.decay_class !== 'archived' && m.decay_class !== 'dormant') continue;
    if (!(row.sim >= RESURRECT_MIN_SIM)) continue;
    const overlap = lexicalOverlap(row.query, m.content ?? '');
    if (overlap < RESURRECT_MIN_OVERLAP) continue;
    const prev = best.get(m.mem_id);
    if (prev && prev.sim >= row.sim) continue;
    best.set(m.mem_id, {
      mem_id: m.mem_id, project_id: m.project_id, recall_id: row.recall_id,
      sim: Math.round(row.sim * 1000) / 1000, overlap, decay_class: m.decay_class,
    });
  }
  return [...best.values()]
    .sort((a, b) => b.sim - a.sim)
    .slice(0, RESURRECT_MAX_PER_RUN);
}

export type ResurrectionDecision = 'warm' | 'rearchive' | 'hold';

/**
 * 复活裁决（纯函数，§7.3）：
 *  · 冷却期内（上次拒绝复活 <30 天）→ hold；
 *  · 30 天内已复活 ≥2 次且独立信号 <3 → rearchive（不再回温，冷却 30 天）；
 *  · 其余 → warm。
 */
export function decideResurrection(input: {
  priorResurrections: number;
  independentSignals: number;
  rearchivedAt: number | null;
  now: number;
}): ResurrectionDecision {
  const { priorResurrections, independentSignals, rearchivedAt, now } = input;
  if (rearchivedAt !== null && now - rearchivedAt < RESURRECT_REARCHIVE_COOLDOWN_MS) return 'hold';
  if (priorResurrections >= RESURRECT_FLAP_COUNT && independentSignals < 3) return 'rearchive';
  return 'warm';
}

function readResurrectionHistory(audits: AuditRecord[], now: number): {
  prior: Map<string, number>;
  rearchivedAt: Map<string, number>;
} {
  const prior = new Map<string, number>();
  const rearchivedAt = new Map<string, number>();
  for (const a of audits) {
    if (a.action !== 'echo_action' || typeof a.ts !== 'number') continue;
    const d = (a.detail ?? {}) as Record<string, unknown>;
    const memId = typeof d.mem_id === 'string' ? d.mem_id : '';
    if (!memId) continue;
    if (d.status === 'resurrect' && d.action === 'resurrect' && now - a.ts <= RESURRECT_FLAP_WINDOW_MS) {
      prior.set(memId, (prior.get(memId) ?? 0) + 1);
    } else if (d.status === 'resurrect_rearchived') {
      const prev = rearchivedAt.get(memId);
      if (prev === undefined || a.ts > prev) rearchivedAt.set(memId, a.ts);
    }
  }
  return { prior, rearchivedAt };
}

/** 回执补偿：过期且无回执、无缺口行的召回 → 记一条 coverage_gap（失败静默，旁路） */
async function compensateReceipts(
  storage: StorageBackend, now: number, audits: AuditRecord[], windowMs: number,
): Promise<ReceiptCompensation> {
  const out: ReceiptCompensation = {
    scanned: 0, compensated: 0, covered: 0, silent: 0, pending: 0, capped: false,
  };
  const since = now - windowMs;
  const recalled = audits.filter((a) => a.action === 'recall' && typeof a.ts === 'number' && a.ts >= since);
  out.scanned = recalled.length;
  if (recalled.length === 0) return out;
  const consumed = new Set(audits
    .filter((a) => a.action === 'echo_receipt' && typeof a.request_id === 'string')
    .map((a) => a.request_id));
  const gapped = new Set<string>();
  for (const a of audits) {
    if (a.action !== 'coverage_gap') continue;
    const id = (a.detail as { recall_id?: unknown })?.recall_id;
    if (typeof id === 'string' && id) gapped.add(id);
  }
  for (const recall of recalled) {
    const d = (recall.detail ?? {}) as Record<string, unknown>;
    const mems = Array.isArray(d.mems) ? d.mems : [];
    if (mems.length === 0) { out.silent += 1; continue; }
    if (consumed.has(recall.request_id)) { out.covered += 1; continue; }
    const issued = typeof recall.ts === 'number' ? recall.ts : 0;
    if (now <= issued + ECHO_RECEIPT_TTL_MS) { out.pending += 1; continue; }
    if (gapped.has(recall.request_id)) continue;
    if (out.compensated >= SLEEP_MAX_GAPS_PER_RUN) { out.capped = true; break; }
    const clientId = typeof d.client === 'string' && d.client ? d.client : 'unknown';
    await recordCoverageGap(storage, { client_id: clientId, reason: 'expired', recall_id: recall.request_id }, now);
    gapped.add(recall.request_id);
    out.compensated += 1;
  }
  return out;
}

interface ConflictCandidateAudit {
  conflict_id: string;
  old_id: string;
  new_id: string;
  conflict_score: number | null;
  conflict_type: string | null;
  auto_supersede_eligible: boolean;
}

/**
 * 冲突候选（§7.1 第 4 步，默认 shadow）：只写候选审计，不改任何记忆。
 * 「自动替代」判据只作标注：新者置信 ≥0.85 且旧者 30 天未被引用；
 * 真正落 superseded_by 属 T2 人工裁决，本层永不自动执行。
 */
async function recordConflictCandidates(
  storage: StorageBackend, memories: Memory[], audits: AuditRecord[], now: number, mode: EchoLifecycleAuto['mode'],
): Promise<{ detected: number; candidates_written: number; auto_supersede_eligible: number }> {
  const out = { detected: 0, candidates_written: 0, auto_supersede_eligible: 0 };
  if (mode === 'off') return out;
  const pairs = detectConflicts(memories, { limit: CONFLICT_CANDIDATE_MAX });
  out.detected = pairs.length;
  if (pairs.length === 0) return out;
  const byId = new Map(memories.map((m) => [m.mem_id, m] as const));
  const referencedAt = new Map<string, number>();
  for (const a of audits) {
    if (a.action !== 'recall' || typeof a.ts !== 'number') continue;
    const mems = Array.isArray(a.detail?.mems) ? (a.detail.mems as unknown[]) : [];
    for (const id of mems) {
      if (typeof id !== 'string') continue;
      const prev = referencedAt.get(id);
      if (prev === undefined || a.ts > prev) referencedAt.set(id, a.ts);
    }
  }
  const recent = new Set<string>();
  for (const a of audits) {
    if (a.action !== 'echo_action' || typeof a.ts !== 'number') continue;
    if (now - a.ts > CONFLICT_CANDIDATE_DEDUP_MS) continue;
    const d = (a.detail ?? {}) as Record<string, unknown>;
    if (d.status === 'candidate' && typeof d.conflict_id === 'string') recent.add(d.conflict_id);
  }
  const candidates: ConflictCandidateAudit[] = [];
  for (const pair of pairs) {
    const oldMem = byId.get(pair.old_id);
    const newMem = byId.get(pair.new_id);
    if (!oldMem || !newMem) continue;
    const newer = oldMem.created_at <= newMem.created_at ? newMem : oldMem;
    const older = newer === newMem ? oldMem : newMem;
    const oldRef = referencedAt.get(older.mem_id) ?? null;
    const eligible = (newer.confidence ?? 0.5) >= 0.85
      && (oldRef === null || now - oldRef > 30 * DAY_MS);
    if (eligible) out.auto_supersede_eligible += 1;
    if (recent.has(pair.conflict_id)) continue;
    candidates.push({
      conflict_id: pair.conflict_id, old_id: pair.old_id, new_id: pair.new_id,
      conflict_score: pair.conflict_score, conflict_type: pair.conflict_type,
      auto_supersede_eligible: eligible,
    });
  }
  for (const c of candidates) {
    await storage.appendAudit({
      request_id: `req_cfc_${sha256hex(`${c.conflict_id}:${now}`).slice(0, 32)}`,
      action: 'echo_action' as AuditAction,
      ts: now,
      project_id: byId.get(c.old_id)?.project_id ?? 'P_SYSTEM',
      detail: {
        status: 'candidate', action: 'supersede', tier: 'T2', mode,
        conflict_id: c.conflict_id, old_id: c.old_id, new_id: c.new_id,
        conflict_score: c.conflict_score, conflict_type: c.conflict_type,
        auto_supersede_eligible: c.auto_supersede_eligible,
        reason: '冲突只出候选：落 superseded_by 属 T2 人工裁决（保留原文）',
      },
    });
    out.candidates_written += 1;
  }
  return out;
}

/** 复活：只改 decay_class/last_access_time（version+1）；shadow 只写影子行 */
async function runRevival(
  storage: StorageBackend, memories: Memory[], audits: AuditRecord[], now: number,
  lifecycle: EchoLifecycleAuto,
): Promise<SleepCycleReport['revival']> {
  const out = { candidates: 0, warmed: 0, shadowed: 0, rearchived: 0, held: 0 };
  if (lifecycle.mode === 'off') return out;
  const candidates = detectResurrectionCandidates(memories, audits, now);
  out.candidates = candidates.length;
  if (candidates.length === 0) return out;
  const byId = new Map(memories.map((m) => [m.mem_id, m] as const));
  const history = readResurrectionHistory(audits, now);
  const samples = collectUtilitySamples(audits);
  for (const c of candidates) {
    const mem = byId.get(c.mem_id);
    if (!mem) continue;
    const independent = computeUtility(samples.get(c.mem_id) ?? [], now).independent;
    const decision = decideResurrection({
      priorResurrections: history.prior.get(c.mem_id) ?? 0,
      independentSignals: independent,
      rearchivedAt: history.rearchivedAt.get(c.mem_id) ?? null,
      now,
    });
    const base = {
      mem_id: c.mem_id, action: 'resurrect', tier: 'T0', mode: lifecycle.mode,
      recall_id: c.recall_id, sim: c.sim, overlap: c.overlap,
      before_decay_class: mem.decay_class,
    };
    if (decision === 'hold') { out.held += 1; continue; }
    if (decision === 'rearchive') {
      out.rearchived += 1;
      await storage.appendAudit({
        request_id: `req_res_${sha256hex(`${c.mem_id}:rearchive:${now}`).slice(0, 32)}`,
        action: 'echo_action', ts: now, project_id: mem.project_id,
        detail: {
          ...base, status: 'resurrect_rearchived', reason: 'flap_no_independent_signal',
          prior_resurrections: history.prior.get(c.mem_id) ?? 0, independent_signals: independent,
          cooldown_until: now + RESURRECT_REARCHIVE_COOLDOWN_MS,
        },
      });
      continue;
    }
    const shadowOnly = lifecycle.mode === 'shadow' || lifecycle.t0 === 'off';
    if (shadowOnly) {
      out.shadowed += 1;
      await storage.appendAudit({
        request_id: `req_res_${sha256hex(`${c.mem_id}:shadow:${now}`).slice(0, 32)}`,
        action: 'echo_action', ts: now, project_id: mem.project_id,
        detail: {
          ...base, status: 'resurrect_shadow', reason: 'shadow_mode',
          after_decay_class: 'warm', observe_until: now + RESURRECT_OBSERVE_MS,
        },
      });
      continue;
    }
    const next: Memory = {
      ...mem, decay_class: 'warm', last_access_time: now, version: mem.version + 1,
    };
    if (storage.compareAndSwapMemory) {
      if (!await storage.compareAndSwapMemory(mem, next)) { out.held += 1; continue; }
    } else {
      await storage.putMemory(next);
    }
    out.warmed += 1;
    await storage.appendAudit({
      request_id: `req_res_${sha256hex(`${c.mem_id}:warm:${now}`).slice(0, 32)}`,
      action: 'echo_action', ts: now, project_id: mem.project_id,
      detail: {
        ...base, status: 'resurrect', after_decay_class: 'warm',
        before_version: mem.version, after_version: next.version,
        observe_until: now + RESURRECT_OBSERVE_MS,
        reason: '冷层补查命中（sim≥0.8 且词面重合≥2），恢复为 warm；原归档理由保留',
      },
    });
  }
  return out;
}

/**
 * 一轮睡眠闭环。任何单步失败都不阻断后续步骤；失败只写进 report.error（不伪造完成）。
 * 三个总闸全 off → 直接返回（零 I/O、零审计）。
 */
export async function runSleepCycle(
  storage: StorageBackend, input: SleepCycleInput,
): Promise<SleepCycleReport> {
  const requestId = `req_sleep_${ulid(input.now)}`;
  const report: SleepCycleReport = {
    request_id: requestId,
    mode: 'off',
    receipts: { scanned: 0, compensated: 0, covered: 0, silent: 0, pending: 0, capped: false },
    utility: null,
    lifecycle: null,
    conflicts: { detected: 0, candidates_written: 0, auto_supersede_eligible: 0 },
    revival: { candidates: 0, warmed: 0, shadowed: 0, rearchived: 0, held: 0 },
    gc: null,
    profile: null,
  };
  const allOff = input.receiptMode === 'off' && input.projection === 'off'
    && input.lifecycle.mode === 'off' && input.profileDerive !== true;
  if (allOff) return report;
  report.mode = 'mixed';

  let audits: AuditRecord[] = [];
  try {
    audits = (await storage.queryAudit({}))
      .filter((a) => typeof a.ts !== 'number' || a.ts <= input.now);
  } catch (e) {
    report.error = `audit_read:${String((e as Error)?.message ?? e)}`;
  }

  // ① 回执补偿
  if (input.receiptMode !== 'off') {
    try {
      report.receipts = await compensateReceipts(storage, input.now, audits, SLEEP_RECEIPT_WINDOW_MS);
    } catch (e) {
      report.error = `${report.error ? `${report.error};` : ''}receipts:${String((e as Error)?.message ?? e)}`;
    }
  }

  // ② utility 重算 + 投影（T0；off 时 refreshUtilityProjection 自身零 I/O，这里显式跳过）
  if (input.projection !== 'off') {
    try {
      const r = await refreshUtilityProjection(storage, {
        mode: input.projection, now: input.now, force: input.force === true,
      });
      report.utility = { mode: input.projection, evaluated: r.evaluated, written: r.written, moved: r.moved };
    } catch (e) {
      report.error = `${report.error ? `${report.error};` : ''}utility:${String((e as Error)?.message ?? e)}`;
    }
  }

  // ③ T1 合并/归档 + ⑧ 到期验证/回滚（全在 runLifecycleAuto 内，同源判定）
  if (input.lifecycle.mode !== 'off') {
    try {
      const r = await runLifecycleAuto(storage, {
        mode: input.lifecycle.mode,
        t0: input.lifecycle.t0,
        t1: input.lifecycle.t1,
        now: input.now,
        dailyQuotaPerProject: input.lifecycle.daily_quota_per_project,
        dailyImpactRatio: input.lifecycle.daily_impact_ratio,
        perMemoryCooldownH: input.lifecycle.per_memory_cooldown_h,
        verifyDays: input.lifecycle.verify_days,
        ...(input.approvalKeyFile ? { approvalKeyFile: input.approvalKeyFile } : {}),
        force: input.force === true,
      });
      report.lifecycle = {
        mode: input.lifecycle.mode, evaluated: r.evaluated, shadow: r.shadow, applied: r.applied,
        blocked: r.blocked, verified: r.verified, rolled_back: r.rolled_back,
      };
      if (r.error) report.error = `${report.error ? `${report.error};` : ''}lifecycle:${r.error}`;
    } catch (e) {
      report.error = `${report.error ? `${report.error};` : ''}lifecycle:${String((e as Error)?.message ?? e)}`;
    }
  }

  let memories: Memory[] = [];
  try {
    memories = await storage.listMemories({});
    audits = (await storage.queryAudit({})).filter((a) => typeof a.ts !== 'number' || a.ts <= input.now);
  } catch (e) {
    report.error = `${report.error ? `${report.error};` : ''}memories:${String((e as Error)?.message ?? e)}`;
  }

  // ④ 冲突候选（只写候选；T2 人工裁决）
  if (memories.length > 0) {
    try {
      report.conflicts = await recordConflictCandidates(
        storage, memories, audits, input.now, input.lifecycle.mode,
      );
    } catch (e) {
      report.error = `${report.error ? `${report.error};` : ''}conflicts:${String((e as Error)?.message ?? e)}`;
    }
  }

  // ⑥ 复活（archived/dormant → warm，可逆）
  if (memories.length > 0) {
    try {
      report.revival = await runRevival(storage, memories, audits, input.now, input.lifecycle);
    } catch (e) {
      report.error = `${report.error ? `${report.error};` : ''}revival:${String((e as Error)?.message ?? e)}`;
    }
  }

  // ⑨ 画像派生（E6 §7.4；默认关，开启后每周一条 echo_profile_card）
  if (input.profileDerive === true) {
    try {
      const r = await deriveUserProfile(storage, { now: input.now, enabled: true, force: input.force === true });
      report.profile = {
        status: r.status === 'off' || r.status === 'skipped' ? 'skipped'
          : r.status === 'empty' ? 'empty' : 'written',
        cards: r.snapshot?.cards.length ?? 0,
        ...(r.reason ? { reason: r.reason } : {}),
      };
    } catch (e) {
      report.error = `${report.error ? `${report.error};` : ''}profile:${String((e as Error)?.message ?? e)}`;
    }
  }

  // ⑦ GC 演算（dry_run=true：不落记忆、不写审计、不碰索引）
  try {
    const gc = await coreGc(
      { project_id: '', dry_run: true },
      { storage, request_id: `req_gcdry_${ulid(input.now)}`, now: input.now },
    );
    report.gc = { would_decay: gc.decayed };
  } catch (e) {
    report.error = `${report.error ? `${report.error};` : ''}gc:${String((e as Error)?.message ?? e)}`;
  }

  // 汇总审计：一夜一条，供看板与 schedule_run 结果对齐
  try {
    await storage.appendAudit({
      request_id: requestId,
      action: 'sleep_cycle',
      ts: input.now,
      project_id: 'P_SYSTEM',
      detail: { ...report },
    });
  } catch (e) {
    report.error = `${report.error ? `${report.error};` : ''}audit:${String((e as Error)?.message ?? e)}`;
  }
  return report;
}
