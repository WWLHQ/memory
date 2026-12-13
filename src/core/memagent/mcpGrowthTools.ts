// MCP 自进化工具编排（批次 B/C/D + OPT-5）：growth_evolve = status | adopt | preview | profile | policy | rollback。
// TCP(8202) 与 HTTP(8204) 共用同一份校验与审计口径，避免两端漂移。
//
// 红线：
// ① status/profile/preview 只读配置（preview 只写一条预估审计，不改任何配置）；adopt/policy 走 growth:v1 显式链路（存历史 + growth_op 审计）；
// ② adopt 只采纳审计里真实存在的建议 + 重过护栏，绝不现场现算建议替用户决定；
// ③ profile 是召回审计的只读派生物，可删（删审计即消失），只提示不改配置；
// ④ policy 仍是**全局** FeedbackPolicy（growth:v1 单实例真源）——按项目粒度需多实例配置，本轮不做，
//    如实记录（诚实边界，不假装已按项目隔离）。
import { ulid } from './ulid.ts';
import { growthConfigFromLedger, saveGrowthConfigToLedger } from './paramsSnapshot.ts';
import { adoptSuggestedModeDispatch, adoptSuggestedRecallWeights, runDispatchRollbackCheck, type DispatchRollbackResult } from './evolution/loop.ts';
import { validDispatchProposal, type DispatchProposal } from './evolution/modeDispatchRegression.ts';
import {
  PREVIEW_DEFAULT_WINDOW_DAYS, PREVIEW_MAX_WINDOW_DAYS, previewRecallWeights, suggestionExpiry,
  type PreviewResult, type SuggestionExpiry,
} from './evolution/recallPreview.ts';
import { buildSceneProfile, type SceneProfile } from './evolution/sceneProfile.ts';
import { McpToolError } from './mcpRecall.ts';
import { isAdmin, type McpAccount } from './mcpAuth.ts';
import { auditInAccountScope, memoryInAccountScope } from './mcpAuth.ts';
import type { AuditRecord, Form, Memory, StorageBackend } from './types.ts';
import { isValidFeedbackAutoMode, validFeedbackPolicy, type FeedbackPolicy, type GrowthConfig, type ModeDispatchSnapshot, type RecallWeights } from '../../shared/growthConfig.ts';

const ACTIONS = ['status', 'adopt', 'profile', 'policy', 'rollback', 'preview'] as const;
type GrowthAction = (typeof ACTIONS)[number];

/** adopt 可定向的进化族；缺省 recall_weights（与历史行为逐字一致） */
const ADOPT_FAMILIES = ['recall_weights', 'mode_dispatch'] as const;
type AdoptFamily = (typeof ADOPT_FAMILIES)[number];

const DAY = 24 * 3600_000;

/** growth_op 里 recall_weights 进化条目的中文事件表（唯一真源，别处不得再写第二套） */
const EV_EVENT_ZH: Record<string, string> = {
  adopted: '已采纳',
  suggest_recall_weights: '已产建议待采纳',
  insufficient: '样本不足',
  not_adopted: '未触发调整',
  guarded: '护栏拦截',
  rolled_back: '已回滚',
  rollback_kept: '回诊通过',
  // OPT-5：过期拒绝与预估试算
  adopt_rejected: '建议已过期未采纳',
  preview: '采纳前预估',
};

/** 近窗 reject 降档计数（growth_op.reject_downgrade，payload JSON 里的 mem_id/from/to） */
export function countRejectDowngrades(growthAudits: AuditRecord[], since: number): number {
  let n = 0;
  for (const a of growthAudits) {
    if (a.ts < since) continue;
    const d = a.detail as { entry?: { event?: unknown } } | undefined;
    if (d?.entry?.event === 'reject_downgrade') n += 1;
  }
  return n;
}

/**
 * 批次 B：卡片 summary 的「进化」行（富媒体宿主专用，纯函数）。
 * 数字与状态全部来自 growth:v1 配置与 growth_op 真实审计：取不到如实写「暂无」，绝不编造。
 */
export function growthCardSummary(
  mems: Memory[],
  growthAudits: AuditRecord[],
  now: number,
): { label: string; value: string } {
  const cfg: GrowthConfig = growthConfigFromLedger(mems);
  const latest = latestEvolutionEntry(growthAudits);
  const evalZh = latest ? (EV_EVENT_ZH[latest.event] ?? latest.event) : '暂无评估记录';
  const downgrades = countRejectDowngrades(growthAudits, now - 7 * DAY);
  const value = `模式 ${cfg.evolution.mode} ｜ 上轮评估：${evalZh}`
    + (downgrades > 0 ? ` ｜ 近 7 天反馈降档 ${downgrades} 条` : '');
  return { label: '进化', value };
}

/** 最近一条 recall_weights 进化族 growth_op（phase=evolution），无则 null */
function latestEvolutionEntry(growthAudits: AuditRecord[]): { event: string; status?: unknown; reason?: unknown; ts: number } | null {
  let latest: { event: string; status?: unknown; reason?: unknown; ts: number } | null = null;
  for (const a of growthAudits) {
    const d = a.detail as { phase?: unknown; family?: unknown; event?: unknown; status?: unknown; reason?: unknown } | undefined;
    if (d?.phase !== 'evolution' || d.family !== 'recall_weights') continue;
    const event = typeof d.event === 'string' ? d.event : 'unknown';
    if (!latest || a.ts > latest.ts) latest = { event, status: d.status, reason: d.reason, ts: a.ts };
  }
  return latest;
}

export interface GrowthEvolveResult {
  action: GrowthAction;
  request_id: string;
  // status
  mode?: string;
  weights?: Record<string, number>;
  latest_eval?: { event: string; status?: unknown; reason?: unknown; ts: number } | null;
  suggestion?: ({ from: Record<string, number>; to: Record<string, number>; ts: number; reason?: unknown } & SuggestionExpiry) | null;
  /** status：最近一条分流建议（来自审计，不现算）+ 采纳时的基底来源 */
  dispatch_suggestion?: { dispatch: DispatchProposal; ts: number } | null;
  dispatch_baseline?: 'ledger' | 'kernel';
  /** OPT-5：status/adopt 随建议返回的有效期派生字段（由 ts + ttl 算出，不写库） */
  expires_at?: number;
  expired?: boolean;
  ttl_days?: number;
  days_left?: number;
  /** OPT-5：adopt 时用户显式越过过期门（仅真的越过时才出现） */
  forced?: boolean;
  suggestion_ts?: number;
  /** OPT-5：status 的建议有效期配置原值（1–90；status/adopt/preview 共用口径） */
  suggestion_ttl_days?: number;
  /** preview */
  preview?: PreviewResult;
  // adopt
  family?: AdoptFamily;
  applied?: boolean;
  reason?: string;
  from?: Record<string, number>;
  to?: Record<string, number>;
  history_saved?: boolean;
  /** adopt(family=mode_dispatch)：被采纳的建议 + 采纳后的整块快照 */
  dispatch?: DispatchProposal;
  to_snapshot?: ModeDispatchSnapshot;
  baseline_source?: 'ledger' | 'kernel';
  // profile
  profile?: SceneProfile;
  // policy
  feedback_policy?: FeedbackPolicy;
  // rollback
  force?: boolean;
  rollback?: DispatchRollbackResult;
}

/**
 * 最近一条 recall_weights 建议（来自 growth_op 审计，**绝不现算**）。
 * status / adopt / preview 共用这一个取建议口径，避免三处各写一份筛选条件后漂移。
 * 同 ts 取先出现者（审计按 ts 升序返回，等价于「最后写入的那条」）。
 */
export function latestRecallSuggestion(
  growthAudits: AuditRecord[],
): { from: Record<string, number>; to: Record<string, number>; ts: number; reason?: unknown } | null {
  let best: { from: Record<string, number>; to: Record<string, number>; ts: number; reason?: unknown } | null = null;
  for (const a of growthAudits) {
    const d = a.detail as { event?: unknown; family?: unknown; from?: unknown; to?: unknown; reason?: unknown } | undefined;
    if (d?.family !== 'recall_weights' || d.event !== 'suggest_recall_weights') continue;
    if (!d.from || !d.to || typeof d.from !== 'object' || typeof d.to !== 'object') continue;
    const cand = { from: d.from as Record<string, number>, to: d.to as Record<string, number>, ts: a.ts, reason: d.reason };
    if (!best || cand.ts > best.ts) best = cand;
  }
  return best;
}

/** 用户反馈策略启用/停用（批次 C3；全局真源，与参数页同一份 growth:v1） */
export async function runGrowthEvolveTool(
  storage: StorageBackend,
  args: Record<string, unknown>,
  opts: { form: Form; now?: number; account?: McpAccount },
): Promise<GrowthEvolveResult> {
  const action = args.action;
  if (typeof action !== 'string' || !ACTIONS.includes(action as GrowthAction)) {
    throw new McpToolError(`growth_evolve.action 非法：${String(action)}（允许：${ACTIONS.join('/')}）`);
  }
  const act = action as GrowthAction;
  // growth:v1 是全局配置；只有管理员可以采纳/回滚/修改。status/profile 对非 admin
  // 只呈现其有权看到的审计派生数据，绝不把全库画像/建议暴露给受限令牌。
  // 未传 account 的进程内/旧测试调用保持原行为；MCP HTTP/TCP 必须显式传真实账户。
  if (opts.account && (act === 'adopt' || act === 'policy' || act === 'rollback' || act === 'preview') && !isAdmin(opts.account)) {
    throw new McpToolError(act === 'preview'
      ? 'growth_evolve(action=preview) 仅管理员可用（会写一条 growth_op 预估审计）'
      : `growth_evolve(action=${act}) 会修改全局进化配置，仅管理员可用`);
  }
  const account = opts.account;
  const requestId = `req_${ulid()}`;
  const now = opts.now ?? Date.now();
  const loopOpts = { requestId, form: opts.form, now } as const;

  if (act === 'status') {
    const allForConfig = await storage.listMemories({});
    const cfg = growthConfigFromLedger(account && !isAdmin(account)
      ? allForConfig.filter((m) => memoryInAccountScope(m, account))
      : allForConfig);
    const growthAudits = (await storage.queryAudit({ action: 'growth_op' }))
      .filter((a) => !account || auditInAccountScope(a, account));
    const latest = latestEvolutionEntry(growthAudits);
    let dispatchSuggestion: GrowthEvolveResult['dispatch_suggestion'] = null;
    for (const a of growthAudits) {
      const d = a.detail as { event?: unknown; family?: unknown; dispatch?: unknown } | undefined;
      // 分流族：只回放审计里真实存在的建议；形状不过就当没有（不猜、不现算）
      if (d?.family === 'mode_dispatch' && d.event === 'suggest_mode_dispatch' && validDispatchProposal(d.dispatch)) {
        if (!dispatchSuggestion || a.ts > dispatchSuggestion.ts) {
          dispatchSuggestion = { dispatch: d.dispatch, ts: a.ts };
        }
      }
    }
    // OPT-5：建议有效期 = 产出日 + evolution.suggestion_ttl_days（派生字段，不改审计）
    const pending = latestRecallSuggestion(growthAudits);
    const expiry: SuggestionExpiry | null = pending
      ? suggestionExpiry(pending.ts, cfg.evolution.suggestion_ttl_days, now) : null;
    const suggestion: GrowthEvolveResult['suggestion'] = pending && expiry
      ? { ...pending, ...expiry }
      : null;
    return {
      action: act, request_id: requestId, mode: cfg.evolution.mode,
      weights: { ...cfg.recall_weights }, latest_eval: latest, suggestion,
      suggestion_ttl_days: cfg.evolution.suggestion_ttl_days,
      dispatch_suggestion: dispatchSuggestion,
      dispatch_baseline: cfg.mode_dispatch ? 'ledger' : 'kernel',
    };
  }

  if (act === 'adopt') {
    const rawFamily = args.family;
    const family = rawFamily === undefined ? 'recall_weights' : rawFamily;
    if (typeof family !== 'string' || !ADOPT_FAMILIES.includes(family as AdoptFamily)) {
      throw new McpToolError(
        `growth_evolve.family 非法：${String(rawFamily)}（允许：${ADOPT_FAMILIES.join('/')}；省略即 recall_weights）`,
      );
    }
    const fam = family as AdoptFamily;
    if (fam === 'mode_dispatch') {
      const r = await adoptSuggestedModeDispatch(storage, loopOpts);
      return {
        action: act, request_id: requestId, family: fam, applied: r.applied, reason: r.reason,
        ...(r.dispatch ? { dispatch: r.dispatch } : {}),
        ...(r.to ? { to_snapshot: r.to } : {}),
        ...(r.baseline_source ? { baseline_source: r.baseline_source } : {}),
        ...(r.history_saved !== undefined ? { history_saved: r.history_saved } : {}),
      };
    }
    // OPT-5：建议 TTL 门（先于护栏：过期的建议默认连护栏都不必过，直接拒绝）。
    // 管理员可 force:true 显式越过——越过的是「过期」这一道，护栏/冷却期照常生效；审计记 forced:true。
    // 建议只存在审计里，TTL 由 ts + evolution.suggestion_ttl_days 派生，不写库。
    if (args.force !== undefined && typeof args.force !== 'boolean') {
      throw new McpToolError('growth_evolve.force 须为布尔值（action=adopt 时）');
    }
    const force = args.force === true;
    const adoptCfg = growthConfigFromLedger(await storage.listMemories({}));
    const pending = latestRecallSuggestion(await storage.queryAudit({ action: 'growth_op' }));
    let forced = false;
    if (pending) {
      const expiry = suggestionExpiry(pending.ts, adoptCfg.evolution.suggestion_ttl_days, now);
      if (expiry.expired && !force) {
        await storage.appendAudit({
          request_id: requestId, action: 'growth_op', ts: now, project_id: 'P_SYSTEM', user_id: 'system',
          detail: {
            phase: 'evolution', event: 'adopt_rejected', family: 'recall_weights', applied: false,
            reason: `建议已过有效期（产出后 ${expiry.ttl_days} 天内可采纳，现已过期）。如确需采纳，管理员可用 force:true 显式越过（护栏仍生效）`,
            from: pending.from, to: pending.to,
            expires_at: expiry.expires_at, ttl_days: expiry.ttl_days, days_left: expiry.days_left, forced: false,
          },
        });
        return {
          action: act, request_id: requestId, family: fam,
          applied: false, reason: 'suggestion_expired',
          from: pending.from as Record<string, number>, to: pending.to as Record<string, number>,
          suggestion_ts: pending.ts,
          expires_at: expiry.expires_at, expired: true, ttl_days: expiry.ttl_days, days_left: 0,
        };
      }
      forced = expiry.expired && force;
    }
    const r = await adoptSuggestedRecallWeights(storage, { ...loopOpts, forced });
    return {
      action: act, request_id: requestId, family: fam, applied: r.applied, reason: r.reason,
      ...(r.from ? { from: r.from as Record<string, number> } : {}),
      ...(r.to ? { to: r.to as Record<string, number> } : {}),
      ...(r.history_saved !== undefined ? { history_saved: r.history_saved } : {}),
      ...(forced ? { forced: true } : {}),
    };
  }

  if (act === 'rollback') {
    // 只支持 mode_dispatch 族（其它族回诊走既有 runRollbackCheck / runDedupRollbackCheck）
    if (args.family !== 'mode_dispatch') {
      throw new McpToolError('growth_evolve(action=rollback) 目前仅支持 family=mode_dispatch；recall_weights/dedup 回诊仍由进化轮自动执行');
    }
    if (args.force !== undefined && typeof args.force !== 'boolean') {
      throw new McpToolError('growth_evolve.force 须为布尔值（action=rollback 时）');
    }
    const result = await runDispatchRollbackCheck(storage, { ...loopOpts, force: args.force === true });
    return { action: act, request_id: requestId, family: 'mode_dispatch', force: args.force === true, rollback: result };
  }

  if (act === 'profile') {
    const rawDays = args.window_days;
    let windowDays = 30;
    if (rawDays !== undefined) {
      if (typeof rawDays !== 'number' || !Number.isInteger(rawDays) || rawDays < 1 || rawDays > 365) {
        throw new McpToolError('growth_evolve.window_days 须为 1–365 的整数（天）');
      }
      windowDays = rawDays;
    }
    const recallAudits = (await storage.queryAudit({ action: 'recall' }))
      .filter((a) => !account || auditInAccountScope(a, account));
    return { action: act, request_id: requestId, profile: buildSceneProfile(recallAudits, now, windowDays) };
  }

  if (act === 'preview') {
    // OPT-5：采纳前预估（管理员专属、配置只读）：用账本里真实的 recall per-hit 分量（M1-2 埋点）
    // 在同一批候选上换权重重排——复用 recallEval 的 rankIds/ndcgAtK，与在线打分同源，不重跑检索。
    // 红线：不改任何配置；只写一条 growth_op preview 审计（不含配置变更）。
    const rawDays = args.window_days;
    let windowDays = PREVIEW_DEFAULT_WINDOW_DAYS;
    if (rawDays !== undefined) {
      if (typeof rawDays !== 'number' || !Number.isInteger(rawDays) || rawDays < 1 || rawDays > PREVIEW_MAX_WINDOW_DAYS) {
        throw new McpToolError(`growth_evolve.window_days 须为 1–${PREVIEW_MAX_WINDOW_DAYS} 的整数（天，action=preview）`);
      }
      windowDays = rawDays;
    }
    const cfg = growthConfigFromLedger(await storage.listMemories({}));
    const pending = latestRecallSuggestion(await storage.queryAudit({ action: 'growth_op' }));
    if (!pending) {
      throw new McpToolError('growth_evolve(action=preview) 没有可预估的建议：账本里尚无 suggest_recall_weights 审计（先跑一轮进化产建议）');
    }
    const recallAudits = await storage.queryAudit({ action: 'recall' });
    const feedbackAudits = [
      ...(await storage.queryAudit({ action: 'recall_feedback' })),
      ...(await storage.queryAudit({ action: 'reflection_feedback' })),
    ];
    const preview = previewRecallWeights({
      recallAudits,
      feedbackAudits,
      current: cfg.recall_weights,
      proposed: pending.to as RecallWeights,
      windowDays,
      now,
      minTagged: cfg.evolution.min_samples.recall_tagged,
    });
    await storage.appendAudit({
      request_id: requestId, action: 'growth_op', ts: now, project_id: 'P_SYSTEM', user_id: 'system',
      detail: {
        phase: 'evolution', event: 'preview', family: 'recall_weights', applied: false,
        window_days: preview.window_days, samples: preview.samples, labels: preview.labels,
        metric: preview.metric, current: preview.current, proposed: preview.proposed,
        delta: preview.delta, rank_churn: preview.rank_churn, insufficient: preview.insufficient,
        quality: 'derived', reason: preview.reason,
        from: cfg.recall_weights, to: pending.to,
      },
    });
    return { action: act, request_id: requestId, family: 'recall_weights', preview };
  }

  // action === 'policy'：批次 C3 反馈降档策略开关（全局真源，与参数页同源）
  const enabled = args.enabled;
  if (typeof enabled !== 'boolean') {
    throw new McpToolError('growth_evolve.enabled 必填且须为布尔值（action=policy 时）');
  }
  const cfg = growthConfigFromLedger(await storage.listMemories({}));
  const cur = cfg.feedback_policy;
  const next: FeedbackPolicy = {
    enabled,
    window_days: args.window_days !== undefined ? (args.window_days as number) : cur.window_days,
    reject_downgrade_threshold:
      args.reject_downgrade_threshold !== undefined ? (args.reject_downgrade_threshold as number) : cur.reject_downgrade_threshold,
    // 2026-12-13：自动回显反馈模式（off/shadow/active）；缺省沿用现值，不静默改档
    auto_mode: isValidFeedbackAutoMode(args.auto_mode) ? args.auto_mode : cur.auto_mode,
  };
  if (args.auto_mode !== undefined && !isValidFeedbackAutoMode(args.auto_mode)) {
    throw new McpToolError('growth_evolve.auto_mode 非法（允许：off/shadow/active）');
  }
  if (!validFeedbackPolicy(next)) {
    throw new McpToolError('growth_evolve 反馈策略非法：window_days 须 1–365 整数、reject_downgrade_threshold 须 1–50 整数（整单拒绝，不静默钳制）');
  }
  if (typeof next.window_days !== 'number' || typeof next.reject_downgrade_threshold !== 'number') {
    throw new McpToolError('growth_evolve.window_days / reject_downgrade_threshold 须为数字');
  }
  const saved = await saveGrowthConfigToLedger(storage, { ...cfg, feedback_policy: next }, {
    requestId, form: opts.form,
  });
  await storage.appendAudit({
    request_id: requestId, action: 'growth_op', ts: now, project_id: 'P_SYSTEM', user_id: 'system',
    detail: {
      phase: 'evolution', event: 'policy_saved', family: 'feedback_policy', applied: true,
      reason: enabled
        ? `用户显式启用反馈降档（窗口 ${next.window_days} 天 / 阈值 ${next.reject_downgrade_threshold} 次）`
        : '用户显式停用反馈降档（reject 只改 confidence，行为与改造前一致）',
      from: cur, to: next, saved_mem_id: saved.mem_id,
    },
  });
  return {
    action: act, request_id: requestId, applied: true,
    reason: next.enabled
      ? `反馈降档已启用（窗口 ${next.window_days} 天 / 阈值 ${next.reject_downgrade_threshold} 次；只降不升、不推 dormant）`
      : '反馈降档已停用（reject 只改 confidence，行为与改造前一致）',
    feedback_policy: next,
  };
}
