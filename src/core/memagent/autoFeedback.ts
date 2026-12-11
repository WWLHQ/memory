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
