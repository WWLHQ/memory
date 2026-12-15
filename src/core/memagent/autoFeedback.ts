// 自动回显反馈（2026-12-09）：不等人点，用真实行为生成弱信号与分流标签。
//
// 设计边界：
//  · 只写 `reflection_feedback`（signal=implicit / confirm）与 `mode_feedback`（auto=true），
//    **不改 trust / 温度 / 生命周期 / 强化计数**；强标签仍只来自显式反馈。
//  · 归因必须真实：复用信号只指向账本里真存在、且 `detail.mems` 含该记忆的旧 recall；
//    旧 recall 的证据快照版本对不上时由 `recordFeedbackEvent` 判 stale，本模块不伪造。
//  · 幂等：事件层由 recordFeedbackEvent 去重；mode_feedback 同一 request_id 只写一条。
//  · 全部失败静默（调用方是召回主链路，自动反馈不能拖慢或阻断召回）。
import type { AuditRecord, StorageBackend } from './types.ts';
import { recordFeedbackEvent } from './reflectionFeedback.ts';
import {
  CROSS_AGENT_REUSE_WINDOW_MS, HALF_LIFE_DAYS, beijingDayKey, decideAutoFeedback, isRepeatQuery,
  isValidFeedbackAutoMode, type AutoSignalCode, type AutoSignalSample, type FeedbackAutoMode,
} from './autoFeedbackPolicy.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 同一条记忆在 14 天内被再次召回，才算「复用」；更久远的不再当作连续行为 */
export const REUSE_WINDOW_DAYS = 14;
/** 两次召回至少间隔 10 分钟，避免同一次提问的连续重试被算成复用 */
export const REUSE_MIN_GAP_MS = 10 * 60 * 1000;
/** 单次召回最多补 2 条弱信号，防止一个大召回刷出几十条事件 */
export const REUSE_MAX_PER_RECALL = 2;

export interface AutoFeedbackResult {
  reused: Array<{ mem_id: string; recall_id: string }>;
  skipped: number;
  mode_feedback: number;
}

/** 纯函数：从账本里挑出「本次命中、且近期在旧召回里出现过」的归因对（按旧召回从新到旧） */
export function pickReusePairs(
  audits: AuditRecord[],
  current: { recall_id: string; project_id: string; mem_ids: string[]; ts: number },
  max = REUSE_MAX_PER_RECALL,
): Array<{ mem_id: string; recall_id: string }> {
  const from = current.ts - REUSE_WINDOW_DAYS * DAY_MS;
  const wanted = new Set(current.mem_ids);
  const out: Array<{ mem_id: string; recall_id: string }> = [];
  const seenMem = new Set<string>();
  const recalls = audits
    .filter((a) => a.action === 'recall'
      && a.request_id !== current.recall_id
      && a.ts >= from
      && a.ts <= current.ts - REUSE_MIN_GAP_MS
      && (a.project_id === undefined || a.project_id === current.project_id)
      && Array.isArray(a.detail.mems))
    .sort((a, b) => b.ts - a.ts);
  for (const a of recalls) {
    for (const raw of a.detail.mems as unknown[]) {
      if (typeof raw !== 'string' || !wanted.has(raw) || seenMem.has(raw)) continue;
      seenMem.add(raw);
      out.push({ mem_id: raw, recall_id: a.request_id });
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** 给旧召回补一条自动分流正标签（mode_feedback）。同一 request_id 只写一次。 */
async function ensureAutoModeFeedback(
  storage: StorageBackend,
  recallId: string,
  input: { projectId: string; actor: string; now: number; source: string },
): Promise<boolean> {
  const all = await storage.queryAudit({ action: 'mode_feedback' });
  if (all.some((a) => a.request_id === recallId)) return false;
  const dispatch = (await storage.queryAudit({ request_id: recallId, action: 'mode_dispatch' }))[0];
  if (!dispatch) return false;
  await storage.appendAudit({
    request_id: recallId,
    action: 'mode_feedback',
    ts: input.now,
    project_id: input.projectId,
    user_id: input.actor,
    detail: { verdict: 'up', reason: null, auto: true, source: input.source },
  });
  return true;
}

/**
 * 召回成功后调用：把「本次命中在近期旧召回里也出现过」转成隐式 confirm + 自动分流正标签。
 * 不抛错；调用方应 `void ...`，不要 await 在主链路上。
 */
export async function autoFeedbackOnRecall(
  storage: StorageBackend,
  input: {
    recall_id: string;
    project_id: string;
    mem_ids: string[];
    actor: string;
    now: number;
    max?: number;
  },
): Promise<AutoFeedbackResult> {
  const out: AutoFeedbackResult = { reused: [], skipped: 0, mode_feedback: 0 };
  try {
    if (input.mem_ids.length === 0) return out;
    const audits = await storage.queryAudit({ action: 'recall' });
    const pairs = pickReusePairs(audits, {
      recall_id: input.recall_id, project_id: input.project_id,
      mem_ids: input.mem_ids, ts: input.now,
    }, input.max ?? REUSE_MAX_PER_RECALL);
    out.skipped = Math.max(0, Math.min(input.mem_ids.length, input.max ?? REUSE_MAX_PER_RECALL) - pairs.length);
    for (const pair of pairs) {
      const r = await recordFeedbackEvent(storage, {
        recall_id: pair.recall_id,
        mem_id: pair.mem_id,
        verdict: 'confirm',
        signal: 'implicit',
        actor: input.actor,
        source: 'stop_hook',
        note: 'auto:reuse',
      });
      if (r.status === 'accepted' || r.status === 'duplicate') {
        out.reused.push({ mem_id: pair.mem_id, recall_id: pair.recall_id });
        // 复用的同时给旧召回补一条模式正标签；只有 accepted 的复用才补，避免重复刷样本
        if (r.status === 'accepted'
          && await ensureAutoModeFeedback(storage, pair.recall_id, {
            projectId: input.project_id, actor: input.actor, now: input.now, source: 'auto_reuse',
          })) out.mode_feedback += 1;
      } else {
        out.skipped += 1;
      }
    }
  } catch {
    // 自动反馈是旁路：任何异常都不影响召回结果
  }
  return out;
}

/** 只读诊断：最近窗口内自动反馈与分流标签的真实计数（看板用；不写任何东西） */
/** 每日真实覆盖率快照（幂等：同一天只写一条）。用于形成长期曲线，不用单测冒充运行数据。 */
export async function recordCoverageSnapshot(storage: StorageBackend, now: number): Promise<boolean> {
  const day = new Date(now).toISOString().slice(0, 10);
  const existing = await storage.queryAudit({ action: 'auto_feedback_coverage' });
  if (existing.some((a) => (a.detail as { day?: string }).day === day)) return false;
  const s = await autoFeedbackStats(storage, now, 30);
  await storage.appendAudit({
    request_id: `cov_${day}`, action: 'auto_feedback_coverage', ts: now,
    detail: { day, window_days: 30, ...s },
  });
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// 自动裁决引擎（P0，2026-12-13）：把真实行为信号折算成弱标签 / 生命周期候选。
// 与上面的「复用 → 隐式 confirm」老路径并存：老路径保持逐字不变，新引擎另有开关与审计。
// ─────────────────────────────────────────────────────────────────────────────

export interface AutoPolicyRunInput {
  mode: FeedbackAutoMode | string;
  actor: string;
  now: number;
  /** 只评估最近多少天内的召回（默认 3 天；更老的信号已过 14 天半衰，价值低且量大） */
  lookbackDays?: number;
  /** 单轮最多评估多少个 (recall, mem) 对（默认 240，防止一次补齐把审计刷爆） */
  maxPairs?: number;
  /** 测试/手工触发时跳过节流（生产调用保持 10 分钟一次） */
  force?: boolean;
}

export interface AutoPolicyRunResult {
  mode: FeedbackAutoMode;
  evaluated: number;
  confirm: number;
  candidate: number;
  written: number;
  skipped: number;
}

/** 进程内节流：召回链路很热（单日可达数千次），裁决扫描最多 10 分钟一次 */
const POLICY_MIN_GAP_MS = 10 * 60 * 1000;
let policyLastRunAt = 0;

interface RecallRow {
  id: string;
  ts: number;
  mems: string[];
  query: string;
  project_id: string | undefined;
  /** E1（S12）：调用方身份，跨 Agent 复用按「不同 client」判定；缺省 = 不可判，不猜 */
  client: string | undefined;
}

function readRecallRow(a: AuditRecord): RecallRow | null {
  if (a.action !== 'recall' || typeof a.ts !== 'number') return null;
  const mems = Array.isArray(a.detail?.mems) ? (a.detail.mems as unknown[]).filter((m): m is string => typeof m === 'string') : [];
  if (mems.length === 0) return null;
  return {
    id: a.request_id, ts: a.ts, mems,
    query: typeof a.detail?.query === 'string' ? a.detail.query : '',
    project_id: typeof a.project_id === 'string' ? a.project_id : undefined,
    client: typeof a.detail?.client === 'string' && a.detail.client ? a.detail.client : undefined,
  };
}

/**
 * 自动裁决主入口：读最近账本 → 逐 (recall, mem) 收集信号 → 纯函数裁决 → 写审计/弱标签。
 * shadow 只写审计（不写反馈事件）；active 对 confirm 再写一条 implicit confirm（trust 不变）。
 * 负向只写 `auto_feedback_decision`（decision=candidate），由生命周期页作为候选读取，绝不自动执行。
 * 全程失败静默——调用方是召回旁路，不能影响召回本身。
 */
export async function runAutoFeedbackPolicy(
  storage: StorageBackend, input: AutoPolicyRunInput,
): Promise<AutoPolicyRunResult> {
  const mode: FeedbackAutoMode = isValidFeedbackAutoMode(input.mode) ? input.mode : 'shadow';
  const out: AutoPolicyRunResult = { mode, evaluated: 0, confirm: 0, candidate: 0, written: 0, skipped: 0 };
  if (mode === 'off') return out;
  if (!input.force && input.now - policyLastRunAt < POLICY_MIN_GAP_MS) return out;
  policyLastRunAt = input.now;
  try {
    const lookbackMs = Math.max(1, input.lookbackDays ?? 3) * DAY_MS;
    const since = input.now - Math.max(lookbackMs, HALF_LIFE_DAYS * DAY_MS);
    const audits = (await storage.queryAudit({ since }))
      .filter((a) => typeof a.ts === 'number' && a.ts <= input.now);

    const recalls = audits.map(readRecallRow).filter((r): r is RecallRow => r !== null).sort((a, b) => a.ts - b.ts);
    const recallsByMem = new Map<string, RecallRow[]>();
    for (const r of recalls) {
      for (const mem of r.mems) {
        const list = recallsByMem.get(mem) ?? [];
        list.push(r);
        recallsByMem.set(mem, list);
      }
    }
    // S3：召回后写入被去重嫁接回该记忆（graft_to 是写入审计里的真实目标）
    const grafts: Array<{ mem_id: string; ts: number }> = [];
    // S7：记忆被归档/遗忘/删除；S8：记忆被合并/取代
    const hardOps = new Map<string, Array<{ op: string; ts: number }>>();
    // S1：隐式确认事件；显式事件用于「显式优先」让位
    const implicitByKey = new Map<string, number>();
    const explicitKeys = new Set<string>();
    // S5：明细页被打开（auto_feedback_signal, signal=S5）
    const viewsByKey = new Map<string, number>();
    // 已裁决过的 (recall, mem)：同一条不重复裁决
    const decided = new Set<string>();
    const key = (recallId: string, mem: string): string => `${recallId}|${mem}`;
    const recallById = new Map(recalls.map((r) => [r.id, r]));
    // E1：ERP-1 回执（echo_receipt）→ 信号。同一 (recall, mem) 每种信号只计一次（幂等去重后仍可能
    // 与旧路径并存，如 Stop 钩子的 implicit S1 与回执 cited S1，不能重复加分）。
    const receiptSignals = new Map<string, Map<AutoSignalCode, number>>();
    const addReceiptSignal = (recallId: string, mem: string, code: AutoSignalCode, at: number): void => {
      const k = key(recallId, mem);
      const m = receiptSignals.get(k) ?? new Map<AutoSignalCode, number>();
      if (!m.has(code)) m.set(code, at);
      receiptSignals.set(k, m);
    };

    for (const a of audits) {
      if (a.action === 'write') {
        const d = a.detail as { graft_to?: unknown };
        if (typeof d.graft_to === 'string') grafts.push({ mem_id: d.graft_to, ts: a.ts });
      } else if (a.action === 'memory_op') {
        const d = a.detail as { op?: unknown; mem_id?: unknown };
        if (typeof d.mem_id === 'string' && typeof d.op === 'string'
          && ['archive', 'forget', 'delete'].includes(d.op)) {
          const list = hardOps.get(d.mem_id) ?? [];
          list.push({ op: d.op, ts: a.ts });
          hardOps.set(d.mem_id, list);
        }
      } else if (a.action === 'merge') {
        const d = a.detail as { old_id?: unknown; new_id?: unknown };
        for (const id of [d.old_id, d.new_id]) {
          if (typeof id !== 'string') continue;
          const list = hardOps.get(id) ?? [];
          list.push({ op: 'merge', ts: a.ts });
          hardOps.set(id, list);
        }
      } else if (a.action === 'reflection_feedback') {
        const e = a.detail?.event as { recall_id?: unknown; mem_id?: unknown; signal?: unknown; verdict?: unknown } | undefined;
        if (e && typeof e.recall_id === 'string' && typeof e.mem_id === 'string') {
          const k = key(e.recall_id, e.mem_id);
          if (e.signal === 'explicit') explicitKeys.add(k);
          if (e.signal === 'implicit' && e.verdict === 'confirm') implicitByKey.set(k, a.ts);
        }
      } else if (a.action === 'auto_feedback_signal') {
        const d = a.detail as { signal?: unknown; recall_id?: unknown; mem_ids?: unknown };
        if (d.signal === 'S5' && typeof d.recall_id === 'string' && Array.isArray(d.mem_ids)) {
          for (const mem of d.mem_ids) if (typeof mem === 'string') viewsByKey.set(key(d.recall_id, mem), a.ts);
        }
      } else if (a.action === 'echo_receipt') {
        // E1：消费 ERP-1 回执。kind → 信号；cited 指明具体命中时只给那几条，
        // 未指明时只对「整次召回级」信号（明细页/会话继续/会话收尾）扇出到全部命中；
        // cited（S1）与 downstream_overlap/correction 不扇出、不猜（规格 §8.5）。
        const d = a.detail as { kind?: unknown; cited?: unknown };
        const kind = typeof d.kind === 'string' ? d.kind : '';
        const code: AutoSignalCode | null =
          kind === 'cited' ? 'S1'
            : kind === 'detail_view' ? 'S5'
              : kind === 'turn_continued' ? 'S9'
                : kind === 'session_end' ? 'S11'
                  : kind === 'downstream_overlap' ? 'S13'
                    : kind === 'correction' ? 'S10'
                      : null;
        const recall = recallById.get(a.request_id);
        if (code && recall) {
          const cited = Array.isArray(d.cited)
            ? (d.cited as unknown[]).filter((x): x is string => typeof x === 'string')
            : [];
          const fanout = kind === 'detail_view' || kind === 'turn_continued' || kind === 'session_end';
          const scoped = cited.filter((m) => recall.mems.includes(m));
          const mems = scoped.length ? scoped : (fanout ? recall.mems : []);
          for (const mem of mems) addReceiptSignal(recall.id, mem, code, a.ts);
        }
      } else if (a.action === 'auto_feedback_decision') {
        const d = a.detail as { mem_id?: unknown };
        if (typeof d.mem_id === 'string') decided.add(key(a.request_id, d.mem_id));
      }
    }

    const maxPairs = Math.max(1, input.maxPairs ?? 240);
    const evalFrom = input.now - lookbackMs;
    const targets = recalls.filter((r) => r.ts >= evalFrom);
    outer: for (const recall of targets) {
      for (const mem of recall.mems) {
        if (out.evaluated >= maxPairs) break outer;
        const k = key(recall.id, mem);
        if (decided.has(k)) { out.skipped += 1; continue; }
        const samples: AutoSignalSample[] = [];
        // S1：本召回已被 Stop 钩子采到的隐式确认
        const s1 = implicitByKey.get(k);
        if (s1 !== undefined) samples.push({ code: 'S1', at: s1 });
        // S2：14 天内既往召回复用（不算本次、不算 10 分钟内连续重试）
        const prevRecalls = (recallsByMem.get(mem) ?? []).filter((r) => r.id !== recall.id
          && r.ts <= recall.ts - REUSE_MIN_GAP_MS && r.ts >= recall.ts - REUSE_WINDOW_DAYS * DAY_MS);
        for (const r of prevRecalls.slice(-REUSE_MAX_PER_RECALL)) samples.push({ code: 'S2', at: r.ts });
        // S3：召回之后，写入被去重嫁接回该记忆
        for (const g of grafts) {
          if (g.mem_id === mem && g.ts >= recall.ts && g.ts <= recall.ts + REUSE_WINDOW_DAYS * DAY_MS) {
            samples.push({ code: 'S3', at: g.ts });
            break;
          }
        }
        // S5：本召回的明细页被真实打开过
        const s5 = viewsByKey.get(k);
        if (s5 !== undefined) samples.push({ code: 'S5', at: s5 });
        // E1：回执信号（S1/S5/S9/S10/S11/S13）——与旧路径同码时不重复计分
        const receiptForPair = receiptSignals.get(k);
        if (receiptForPair) {
          for (const [code, at] of receiptForPair) {
            if (code === 'S1' && s1 !== undefined) continue;
            if (code === 'S5' && s5 !== undefined) continue;
            samples.push({ code, at });
          }
        }
        // S12：24h 内另一 Agent（不同 client 标识）也召回了同一条记忆 = 跨 Agent 复用
        if (recall.client) {
          const cross = (recallsByMem.get(mem) ?? []).find((r) => r.id !== recall.id
            && r.client !== undefined && r.client !== recall.client
            && r.ts > recall.ts && r.ts - recall.ts <= CROSS_AGENT_REUSE_WINDOW_MS);
          if (cross) samples.push({ code: 'S12', at: cross.ts });
        }
        // S4：同会话 10 分钟内几乎相同的问题重问（只看本次召回之后的召回）
        if (recall.query) {
          for (const r2 of recalls) {
            if (r2.ts <= recall.ts) continue;
            if (r2.ts - recall.ts > 10 * 60 * 1000) break;
            if (r2.query && isRepeatQuery(recall.query, r2.query, r2.ts - recall.ts)) {
              samples.push({ code: 'S4', at: r2.ts });
              break;
            }
          }
        }
        // S7/S8：召回之后该记忆被归档/删除/合并
        for (const op of hardOps.get(mem) ?? []) {
          if (op.ts < recall.ts) continue;
          samples.push({ code: op.op === 'merge' ? 'S8' : 'S7', at: op.ts });
        }
        if (samples.length === 0) continue;
        out.evaluated += 1;
        const decision = decideAutoFeedback({ samples, now: input.now, hasExplicit: explicitKeys.has(k) });
        if (decision.decision !== 'confirm' && decision.decision !== 'candidate') continue;
        if (decision.decision === 'confirm') out.confirm += 1; else out.candidate += 1;
        // 先写弱标签再写裁决审计：事件写失败时本轮不留裁决行，下轮仍会重试（事件本身幂等）。
        if (decision.decision === 'confirm' && mode === 'active') {
          await recordFeedbackEvent(storage, {
            recall_id: recall.id,
            mem_id: mem,
            verdict: 'confirm',
            signal: 'implicit',
            actor: input.actor,
            source: 'stop_hook',
            note: 'auto:policy',
          }, input.now);
        }
        await storage.appendAudit({
          request_id: recall.id,
          action: 'auto_feedback_decision',
          ts: input.now,
          project_id: recall.project_id,
          user_id: input.actor,
          detail: {
            mem_id: mem,
            decision: decision.decision,
            score: decision.score,
            signals: decision.signals,
            reasons: decision.reasons,
            mode,
            day: beijingDayKey(input.now),
            self_evidence_only: decision.self_evidence_only,
          },
        });
        out.written += 1;
      }
    }
  } catch {
    policyLastRunAt = 0;
  }
  return out;
}

export async function autoFeedbackStats(
  storage: StorageBackend,
  now: number,
  windowDays = 30,
): Promise<{ implicit: number; auto_mode_feedback: number; recall_total: number; coverage: number | null }> {
  const from = now - windowDays * DAY_MS;
  const audits = await storage.queryAudit({});
  const inWindow = audits.filter((a) => a.ts >= from);
  const recalls = inWindow.filter((a) => a.action === 'recall').length;
  const implicit = inWindow.filter((a) => a.action === 'reflection_feedback'
    && (a.detail.event as { signal?: string } | undefined)?.signal === 'implicit').length;
  const autoMode = inWindow.filter((a) => a.action === 'mode_feedback'
    && (a.detail as { auto?: boolean }).auto === true).length;
  return {
    implicit,
    auto_mode_feedback: autoMode,
    recall_total: recalls,
    coverage: recalls > 0 ? Math.round((implicit / recalls) * 1000) / 1000 : null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 影子对账（E1，只读）：自动裁决 vs 显式反馈，逐 (recall, mem) 对照。
// 没有可对照的显式标签时 agreement=null（不可核算，不补 0）；不写任何审计。
// ─────────────────────────────────────────────────────────────────────────────

export interface AutoReconcileResult {
  window_days: number;
  auto_confirm: number;
  auto_candidate: number;
  /** 既有自动裁决又有显式 confirm/reject 的对数（disputed/withdraw 不参与对照） */
  pairs: number;
  agree: number;
  disagree: number;
  agreement: number | null;
}

export async function reconcileAutoFeedback(
  storage: StorageBackend,
  now: number,
  windowDays = 14,
): Promise<AutoReconcileResult> {
  const out: AutoReconcileResult = {
    window_days: windowDays, auto_confirm: 0, auto_candidate: 0, pairs: 0, agree: 0, disagree: 0, agreement: null,
  };
  try {
    const from = now - Math.max(1, windowDays) * DAY_MS;
    const audits = (await storage.queryAudit({ since: from }))
      .filter((a) => typeof a.ts === 'number' && a.ts <= now);
    const auto = new Map<string, 'confirm' | 'candidate'>();
    const explicit = new Map<string, 'confirm' | 'reject'>();
    for (const a of audits) {
      const k = (recallId: unknown, mem: unknown): string | null =>
        (typeof recallId === 'string' && typeof mem === 'string' ? `${recallId}|${mem}` : null);
      if (a.action === 'auto_feedback_decision') {
        const d = a.detail as { mem_id?: unknown; decision?: unknown };
        const key = k(a.request_id, d.mem_id);
        if (!key) continue;
        if (d.decision === 'confirm') { auto.set(key, 'confirm'); out.auto_confirm += 1; }
        else if (d.decision === 'candidate') { auto.set(key, 'candidate'); out.auto_candidate += 1; }
      } else if (a.action === 'reflection_feedback') {
        const e = a.detail?.event as { recall_id?: unknown; mem_id?: unknown; signal?: unknown; verdict?: unknown } | undefined;
        if (!e || e.signal !== 'explicit') continue;
        const key = k(e.recall_id, e.mem_id);
        if (!key) continue;
        if (e.verdict === 'confirm' || e.verdict === 'reject') explicit.set(key, e.verdict);
      }
    }
    for (const [key, decision] of auto) {
      const ev = explicit.get(key);
      if (!ev) continue;
      out.pairs += 1;
      const agreed = (decision === 'confirm' && ev === 'confirm') || (decision === 'candidate' && ev === 'reject');
      if (agreed) out.agree += 1; else out.disagree += 1;
    }
    if (out.pairs > 0) out.agreement = Math.round((out.agree / out.pairs) * 1000) / 1000;
  } catch {
    // 只读对账：任何异常保持不可核算，不抛给调用方
  }
  return out;
}
