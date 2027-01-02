// 反馈闭环验收看板 · 真实数据聚合（只读）
//
// 口径（与 specs/tasks/REFLECT-MEMORY.md 的 R8/R9/R10 一致）：
//   · 全部数字来自本机账本 audit.jsonl + memories 表 + growth:v1 配置，不补零、不演算假值；
//   · 取不到的分母/分子一律 quality='unavailable' 并给出 reason，页面显示「不可核算」；
//   · 净化数字走内核 gcFull(dry_run=true) 的真实演算，不写记忆、不写审计。
import type { AuditRecord, Memory, StorageBackend } from '../../core/memagent/types.ts';
import { findGrowthMemory, growthConfigFromLedger, isInternalPrefRow } from '../../core/memagent/paramsSnapshot.ts';
import { buildLifecycleProposals } from '../../core/memagent/lifecycleProposal.ts';
import { detectConflicts } from '../../core/memagent/conflict.ts';
import type { GrowthConfig } from '../../shared/growthConfig.ts';

export type Quality = 'actual' | 'derived' | 'estimated' | 'unavailable';

export interface MetricValue {
  /** null = 不可核算/不可用，页面不得显示成 0 */
  value: number | null;
  unit: 'count' | 'percent';
  quality: Quality;
  source: string;
  reason?: string;
}

export interface AcceptanceMetric {
  key: string;
  label: string;
  target: string;
  metric: MetricValue;
  note: string;
}

export interface PurificationSnapshot {
  dryRun: true;
  scanned: number | null;
  migrated: number | null;
  summariesCreated: number | null;
  mergedOriginals: number | null;
  compressed: number | null;
  error?: string;
}

export interface LifecycleBoard {
  /** T5 四列：候选 → 批准 → 生效 → 回滚（列内数字都可追溯到账本/提案演算） */
  columns: Array<{ key: 'candidate' | 'approved' | 'applied' | 'rolled_back'; label: string; metric: MetricValue; note: string }>;
  blocked: number;
  conflict: number;
  signature: { signed: number; unsigned: number };
}

/** E6：自动动作流水一行（只含 id/动作/状态/时间与回滚窗口，不含正文） */
export interface EchoActionItem {
  proposal_id: string;
  mem_id: string;
  project_id: string;
  action: string;
  tier: string;
  status: string;
  reason: string | null;
  ts: number;
  undo_until: number | null;
  conflict_id?: string;
  auto_supersede_eligible?: boolean;
}

/** E6：回显闭环看板（ERP-1 的 KPI 全部来自真实审计；分母为 0 一律 unavailable） */
export interface EchoLoopBoard {
  /** 回执覆盖率窗口（小时）：ERP-1 定义为 24h */
  receiptWindowHours: number;
  receiptCoverage: MetricValue;
  zeroClickShare: MetricValue;
  independentShare: MetricValue;
  reaskRate: MetricValue;
  correctionRate: MetricValue;
  purificationThroughput: MetricValue;
  autoRollbackRate: MetricValue;
  mistouch: MetricValue;
  revivalSuccessRate: MetricValue;
  auditDailyBytes: MetricValue;
  /** 六态分布（glance-v2 已判态才有行；classic 恒空） */
  states: Array<{ state: string; count: number }>;
  stateTotal: number;
  /** 当前回显文风（来自 growth:v1.echo.echo_style），空态文案据此说明，不再硬写 classic */
  echoStyle: 'classic' | 'glance-v2';
  /** 当前生命周期自动档位（来自 growth:v1.echo.lifecycle_auto），用于解释净化吞吐为何为 0 */
  lifecycleAuto: { mode: string; t0: string; t1: 'shadow' | 'active' };
  /** T0/T1/T2 动作流水（最新在前，最多 50 条） */
  actions: EchoActionItem[];
}

export interface FeedbackLoopSnapshot {
  windowDays: number;
  generatedAt: number;
  metrics: AcceptanceMetric[];
  lifecycle: { cls: string; count: number }[];
  /** T5：生命周期四列 + 审批签名覆盖 */
  lifecycleBoard: LifecycleBoard;
  /** E6：回显闭环看板（六态分布 / ERP-1 KPI / 自动动作流水 + 撤销入口） */
  echoLoop: EchoLoopBoard;
  policy: {
    enabled: boolean;
    windowDays: number;
    rejectDowngradeThreshold: number;
    /** 2026-12-13：自动回显反馈模式（off/shadow/active），看板据此解释自动裁决行为 */
    autoMode: string;
    evolutionMode: string;
    weights: Record<string, number>;
    source: 'growth:v1' | 'default';
  };
  purification: PurificationSnapshot;
  /** 窗口内没有任何审计行：设计稿的独立空态 */
  empty: boolean;
}

interface GcFields {
  scanned?: number;
  migrated?: number;
  summaries_created?: number;
  merged_originals?: number;
  compressed?: number;
}
interface GcLikeReport extends GcFields {
  /** 兼容旧包装；coreGcFull 实际返回扁平字段 */
  report?: GcFields;
}
type GcRunner = () => Promise<GcLikeReport>;

const DAY = 24 * 3600 * 1000;
/**
 * OPT-6（2026-12-08）：看板统计窗口单一真源。
 * 与生长（`evolution.window.recall_days` 默认 30）同口径，避免同一页面「反馈覆盖率」与「生长样本」看的不是同一段时间。
 * 页面文案、查询 `since`、返回的 `windowDays` 三处都取它，不许各处再写 7。
 */
export const FEEDBACK_WINDOW_DAYS = 30;
const VERDICTS = new Set(['confirm', 'reject', 'disputed']);
const DECAY_CLASSES = ['hot', 'warm', 'cold', 'archived', 'dormant'] as const;

function pct(numerator: number, denominator: number): MetricValue {
  if (denominator <= 0) {
    return { value: null, unit: 'percent', quality: 'unavailable', source: 'audit', reason: '窗口内无召回，分母为 0' };
  }
  return { value: Math.round((numerator / denominator) * 1000) / 10, unit: 'percent', quality: 'actual', source: 'audit' };
}

function count(value: number, source = 'audit'): MetricValue {
  return { value, unit: 'count', quality: 'actual', source };
}

function detailOf(a: AuditRecord): Record<string, unknown> {
  return (a.detail ?? {}) as Record<string, unknown>;
}

/** 自证信号（引用/复用）：不计入「独立信号占比」的分子（与 autoFeedbackPolicy 同源） */
const SELF_EVIDENCE_CODES = new Set(['S1', 'S2', 'S9', 'S11']);
const RECEIPT_WINDOW_HOURS = 24;
const PURIFICATION_WINDOW_MS = 7 * DAY;
const REVIVAL_EVAL_MS = 30 * DAY;

function unavailable(source: string, reason: string): MetricValue {
  return { value: null, unit: 'count', quality: 'unavailable', source, reason };
}

/**
 * E6：回显闭环看板（纯函数、只读）。所有口径直接对应 specs/tasks/ECHO-LOOP-V2.md §9.1：
 *  · 回执覆盖率 = 24h 内被消费回执的召回 / 24h 内总召回；
 *  · 零点击标签占比 = 自动裁决 confirm /（自动 confirm + 人工显式反馈）；
 *  · 独立信号占比 = 含非自证信号的 confirm / 全部自动 confirm；
 *  · 重问率 = 含 S4 的自动裁决 / 窗口内召回；纠错率 = correction 回执 / 窗口内召回；
 *  · 净化吞吐 = 近 7 天 T1 applied 动作；自动回滚率 = rolled_back / applied；
 *  · 误伤 = applied 动作里动作前 locked/pinned 的条数（目标 0；无 applied 时不可核算）；
 *  · 复活成功率 = 满 30 天的 resurrect 中当前仍 warm 的比例（不足 30 天不可核算）；
 *  · 审计体积（2027-01-01）：主进程 digestAuditRows 顺手累出当日行 JSON 字节合计下发；
 *    调用方没接 digest 时如实 unavailable，不编数。
 */
/** auto_feedback_decision.detail.signals 实际落账为对象映射 {S2:{count,weighted}, S12:{...}}；
 *  旧数组形态（单元测试/历史行）也兼容。返回信号码列表。 */
function signalCodes(detail: Record<string, unknown>): string[] {
  const s = detail.signals;
  if (Array.isArray(s)) return s.filter((x): x is string => typeof x === 'string');
  if (s && typeof s === 'object') return Object.keys(s as Record<string, unknown>);
  return [];
}

export function buildEchoLoopBoard(input: {
  audits: AuditRecord[];
  memories: Memory[];
  now: number;
  windowDays?: number;
  echoStyle?: 'classic' | 'glance-v2';
  lifecycleAuto?: { mode: string; t0: string; t1: 'shadow' | 'active' };
  /**
   * 今日账本字节增量（2027-01-01）：来自主进程 digestAuditRows 的 bytesToday（当日行 JSON 体积合计）。
   * 缺省 = 调用方没接 digest，保持不可核算，不编数。
   */
  auditBytesToday?: number | null;
}): EchoLoopBoard {
  const windowDays = input.windowDays ?? FEEDBACK_WINDOW_DAYS;
  const echoStyle = input.echoStyle ?? 'classic';
  const lifecycleAuto = input.lifecycleAuto ?? { mode: 'shadow', t0: 'active', t1: 'shadow' as const };
  const since = input.now - windowDays * DAY;
  const now = input.now;
  const rows = input.audits.filter((a) => typeof a.ts === 'number');
  const inWindow = rows.filter((a) => (a.ts as number) >= since && (a.ts as number) <= now);
  const recalls = inWindow.filter((a) => a.action === 'recall');
  const recalls24 = rows.filter((a) => a.action === 'recall'
    && (a.ts as number) >= now - RECEIPT_WINDOW_HOURS * 3600_000 && (a.ts as number) <= now);
  const receipts = inWindow.filter((a) => a.action === 'echo_receipt');
  const receipts24 = receipts.filter((a) => (a.ts as number) >= now - RECEIPT_WINDOW_HOURS * 3600_000);
  const consumed24 = new Set(receipts24.map((a) => a.request_id));
  const receiptCoverage = pct(consumed24.size, recalls24.length);
  if (recalls24.length === 0) receiptCoverage.reason = '24 小时内无召回，分母为 0';

  const autoDecisions = inWindow.filter((a) => a.action === 'auto_feedback_decision');
  const confirms = autoDecisions.filter((a) => detailOf(a).decision === 'confirm');
  const withIndependent = confirms.filter((a) => signalCodes(detailOf(a)).some((c) => !SELF_EVIDENCE_CODES.has(c)));
  const explicitEvents = inWindow.filter((a) => a.action === 'reflection_feedback'
    && (detailOf(a).event as { signal?: unknown } | undefined)?.signal === 'explicit');
  const zeroClickShare = pct(confirms.length, confirms.length + explicitEvents.length);
  if (confirms.length + explicitEvents.length === 0) zeroClickShare.reason = '窗口内没有任何标签（自动或人工），分母为 0';
  const independentShare = pct(withIndependent.length, confirms.length);
  if (confirms.length === 0) independentShare.reason = '窗口内没有自动 confirm，分母为 0';

  const reask = autoDecisions.filter((a) => signalCodes(detailOf(a)).includes('S4'));
  const reaskRate = pct(reask.length, recalls.length);
  if (recalls.length === 0) reaskRate.reason = '窗口内无召回，分母为 0';
  const corrections = receipts.filter((a) => detailOf(a).kind === 'correction');
  const correctionRate = pct(corrections.length, recalls.length);
  if (recalls.length === 0) correctionRate.reason = '窗口内无召回，分母为 0';

  const actions = inWindow.filter((a) => a.action === 'echo_action');
  const applied = actions.filter((a) => detailOf(a).status === 'applied');
  const rolledBack = actions.filter((a) => detailOf(a).status === 'rolled_back');
  const t1applied7d = applied.filter((a) => detailOf(a).tier === 'T1'
    && (a.ts as number) >= now - PURIFICATION_WINDOW_MS);
  const purificationThroughput: MetricValue = count(t1applied7d.length, 'echo_action（tier=T1, status=applied, 近 7 天）');
  if (lifecycleAuto.mode !== 'active' || lifecycleAuto.t1 !== 'active') {
    purificationThroughput.reason = lifecycleAuto.t1 === 'shadow'
      ? 'T1 当前为影子档（只观察不执行）：候选只写 shadow 行，切到启用后才会产生 applied'
      : `生命周期自动总闸为 ${lifecycleAuto.mode}，未启用自动执行`;
  }
  const autoRollbackRate = pct(rolledBack.length, applied.length);
  if (applied.length === 0) autoRollbackRate.reason = '窗口内没有自动执行动作，分母为 0';

  const protectedTouched = applied.filter((a) => {
    const plan = detailOf(a).rollback_plan as { baseline?: { locked?: unknown; pinned?: unknown } } | undefined;
    return plan?.baseline?.locked === true || plan?.baseline?.pinned === true;
  });
  const mistouch: MetricValue = applied.length === 0
    ? unavailable('echo_action（rollback_plan.baseline）', '窗口内没有自动执行动作，无法核算误伤')
    : count(protectedTouched.length, 'echo_action（rollback_plan.baseline.locked/pinned）');

  const byId = new Map(input.memories.map((m) => [m.mem_id, m] as const));
  // 复活成功率独立于 30 天统计窗口：只看「满 30 天、90 天内」的 resurrect 行（分母不足 = 不可核算）
  const dueRevivals = rows.filter((a) => a.action === 'echo_action'
    && detailOf(a).status === 'resurrect' && detailOf(a).action === 'resurrect'
    && (a.ts as number) <= now - REVIVAL_EVAL_MS && (a.ts as number) >= now - 90 * DAY);
  const stillWarm = dueRevivals.filter((a) => {
    const mem = byId.get(String(detailOf(a).mem_id ?? ''));
    return mem?.decay_class === 'warm' && !mem.deleted;
  });
  const revivalSuccessRate = pct(stillWarm.length, dueRevivals.length);
  if (dueRevivals.length === 0) {
    // 2027-01-01（用户）：不可核算也要讲清数据在哪——账本里到底有没有复活事件、最早一次多久之前。
    const revivalsAll = rows.filter((a) => a.action === 'echo_action'
      && detailOf(a).status === 'resurrect' && detailOf(a).action === 'resurrect');
    revivalSuccessRate.reason = revivalsAll.length === 0
      ? '账本还没有任何复活事件（自动复活或手动复活后产生 echo_action=resurrect 行）；出现第一笔后满 30 天观察期自动核算成功率'
      : `已复活 ${revivalsAll.length} 次（最早一次 ${Math.max(1, Math.round((now - Math.min(...revivalsAll.map((a) => a.ts as number))) / DAY))} 天前）；满 30 天观察期后自动核算成功率`;
  }

  const stateRows = inWindow.filter((a) => a.action === 'echo_state');
  const stateCount = new Map<string, number>();
  for (const a of stateRows) {
    const s = detailOf(a).state;
    if (typeof s !== 'string' || !s) continue;
    stateCount.set(s, (stateCount.get(s) ?? 0) + 1);
  }
  const states = [...stateCount.entries()]
    .map(([state, n]) => ({ state, count: n }))
    .sort((a, b) => b.count - a.count);

  const items: EchoActionItem[] = actions
    .slice()
    .sort((a, b) => (b.ts as number) - (a.ts as number))
    .slice(0, 50)
    .map((a) => {
      const d = detailOf(a);
      const plan = d.rollback_plan as { undo_until?: unknown } | undefined;
      return {
        proposal_id: String(d.proposal_id ?? ''),
        mem_id: String(d.mem_id ?? ''),
        project_id: typeof a.project_id === 'string' ? a.project_id : (typeof d.project_id === 'string' ? d.project_id : ''),
        action: String(d.action ?? ''),
        tier: String(d.tier ?? ''),
        status: String(d.status ?? ''),
        reason: typeof d.reason === 'string' ? d.reason : null,
        ts: a.ts as number,
        undo_until: typeof plan?.undo_until === 'number' ? plan.undo_until : null,
        ...(typeof d.conflict_id === 'string' ? { conflict_id: d.conflict_id } : {}),
        ...(typeof d.auto_supersede_eligible === 'boolean'
          ? { auto_supersede_eligible: d.auto_supersede_eligible } : {}),
      };
    });

  return {
    receiptWindowHours: RECEIPT_WINDOW_HOURS,
    receiptCoverage, zeroClickShare, independentShare, reaskRate, correctionRate,
    purificationThroughput, autoRollbackRate, mistouch, revivalSuccessRate,
    // 2027-01-01：审计日增体积接真值——主进程 digest 顺手算出的当日行字节合计（估算口径，与落盘 JSONL 同构）
    auditDailyBytes: typeof input.auditBytesToday === 'number' && input.auditBytesToday >= 0
      ? { value: Math.round(input.auditBytesToday), unit: 'count', quality: 'estimated', source: '账本行 JSON 字节合计（主进程 digest）' }
      : unavailable('账本文件大小', '渲染层不读取账本文件，无法核算日增体积'),
    states, stateTotal: states.reduce((a, s) => a + s.count, 0), echoStyle, lifecycleAuto, actions: items,
  };
}

function evolutionModeOf(cfg: GrowthConfig): string {
  return cfg.evolution?.mode ?? 'suggest';
}

function weightsOf(cfg: GrowthConfig): Record<string, number> {
  const w = cfg.recall_weights;
  return { w_f: w.w_f, w_i: w.w_i, w_c: w.w_c, w_a: w.w_a };
}

export function buildFeedbackLoopSnapshot(input: {
  memories: Memory[];
  audits: AuditRecord[];
  growth: GrowthConfig;
  growthFromLedger: boolean;
  purification: PurificationSnapshot;
  now: number;
  windowDays?: number;
  /**
   * S3-5：看板与生命周期页同快照——候选数取 `lifecycle:op plan` 的同一份演算结果
   * （含派生记录 refresh/supersede/revoke 候选），而不是在这里再算一遍少了派生记录的版本。
   */
  lifecyclePlan?: { candidate: number; blocked: number };
  /** 今日账本字节增量（来自 queryAuditDigest().bytesToday）；缺省保持不可核算 */
  auditBytesToday?: number | null;
}): FeedbackLoopSnapshot {
  const windowDays = input.windowDays ?? FEEDBACK_WINDOW_DAYS;
  const since = input.now - windowDays * DAY;
  const { memories, audits, growth, purification, now } = input;

  const inWindow = audits.filter((a) => typeof a.ts === 'number' && a.ts >= since);
  const recalls = inWindow.filter((a) => a.action === 'recall');
  const recallFeedback = inWindow.filter((a) => a.action === 'recall_feedback');
  const verdictOps = inWindow.filter((a) => a.action === 'memory_op' && VERDICTS.has(String(detailOf(a).op ?? '')));
  const activeMemories = memories.filter((m) => !m.deleted && !m.merged_into && !isInternalPrefRow(m));

  const scoredRecalls = new Set(recallFeedback.map((a) => String(detailOf(a).recall_id ?? '')).filter(Boolean));
  const coveredRecalls = new Set(
    verdictOps.map((a) => String(detailOf(a).recall_id ?? '')).filter(Boolean),
  );
  // 反馈覆盖率：只要有 recall_feedback 或 memory_op 归到该召回，就算已反馈
  const covered = new Set([...scoredRecalls, ...coveredRecalls]);
  const coverage = pct(covered.size, recalls.length);

  const evidenceThin = recalls.filter((a) => detailOf(a).evidence_thin === true).length;
  const thinRate = pct(evidenceThin, recalls.length);

  const confirm = verdictOps.filter((a) => detailOf(a).op === 'confirm').length;
  const reject = verdictOps.filter((a) => detailOf(a).op === 'reject').length;
  const disputed = verdictOps.filter((a) => detailOf(a).op === 'disputed').length;
  const verdictTotal = confirm + reject + disputed;
  const rejectRate = pct(reject, verdictTotal);
  // 2027-01-01：拒绝占比/可归因的分母是「明确反馈裁决」，不是召回数——
  // pct() 缺省原因写「窗口内无召回」会误导，这里按真实分母覆写。
  if (verdictTotal === 0) rejectRate.reason = '窗口内没有明确反馈裁决（有用 / 不适用 / 有争议），无法核算';

  const attributable = verdictOps.filter((a) => {
    const client = detailOf(a).client;
    return typeof client === 'string' && client.trim().length > 0;
  }).length;
  const attributableRate = pct(attributable, verdictOps.length);
  if (verdictOps.length === 0) {
    attributableRate.reason = '窗口内没有明确反馈裁决，没有可归因对象；先有裁决再看归因比例';
  }

  const rejectDowngrades = inWindow.filter(
    (a) => a.action === 'growth_op'
      && String((detailOf(a).entry as { event?: string } | undefined)?.event ?? '') === 'reject_downgrade',
  ).length;

  // T3：隐式采信只进弱标签。显式事件与隐式事件互不混算（强标签口径不变）。
  const feedbackEvents = inWindow.filter((a) => a.action === 'reflection_feedback')
    .map((a) => detailOf(a).event as { signal?: string } | undefined)
    .filter((e): e is { signal?: string } => typeof e === 'object' && e !== null);
  const implicitSignals = feedbackEvents.filter((e) => e.signal === 'implicit').length;
  const explicitSignals = feedbackEvents.filter((e) => e.signal === 'explicit').length;
  // 强标签 = 全部显式反馈：memory_op 裁决 + reflection_feedback explicit。
  // recall_feedback 只是「有召回归因」的子集，不能拿它当强标签总数（否则反馈页提交永远不计）。
  const strongLabels = verdictOps.length + explicitSignals;

  // T5：生命周期四列。候选来自提案演算（纯函数、零写入）；批准/生效/回滚只数窗口内 lifecycle_op。
  const lifecycleOps = inWindow.filter((a) => a.action === 'lifecycle_op');
  const opStatus = (a: AuditRecord): string => String(detailOf(a).status ?? '');
  const opProposal = (a: AuditRecord): { approval?: { signature?: string } | null } | null => {
    const p = detailOf(a).proposal;
    return typeof p === 'object' && p !== null ? (p as { approval?: { signature?: string } | null }) : null;
  };
  const proposals = buildLifecycleProposals(activeMemories, inWindow, now);
  // S3-5：调用方给了同一次 plan 的读数就用它（含派生记录候选），否则退回本地只算记忆候选。
  const candidates = input.lifecyclePlan
    ? input.lifecyclePlan.candidate
    : proposals.filter((p) => p.stage === 'candidate').length;
  const blockedProposals = input.lifecyclePlan
    ? input.lifecyclePlan.blocked
    : proposals.filter((p) => p.stage === 'blocked').length;
  const approvedOps = lifecycleOps.filter((a) => opProposal(a)?.approval != null);
  const signedOps = approvedOps.filter((a) => typeof opProposal(a)?.approval?.signature === 'string'
    && (opProposal(a)?.approval?.signature ?? '').length > 0);
  const appliedOps = lifecycleOps.filter((a) => opStatus(a) === 'applied');
  const rolledBackOps = lifecycleOps.filter((a) => opStatus(a) === 'rolled_back');
  const blockedOps = lifecycleOps.filter((a) => opStatus(a) === 'blocked');
  const conflictOps = lifecycleOps.filter((a) => opStatus(a) === 'conflict');
  const lifecycleBoard: LifecycleBoard = {
    columns: [
      { key: 'candidate', label: '候选', metric: count(candidates, input.lifecyclePlan ? '生命周期候选演算（同快照，含派生记录）' : '生命周期候选演算（零写入）'),
        note: input.lifecyclePlan
          ? '与生命周期页同一次只读演算（含派生记录的复核/取代/撤销候选）；候选不落盘、不改记忆'
          : '同一记忆被 2 次不同判定的拒绝才入列；未取到完整演算时不含派生记录候选，候选不落盘、不改记忆' },
      { key: 'approved', label: '批准', metric: count(approvedOps.length, '生命周期审计（带审批痕迹）'),
        note: '审批动作本身不单独记账，此列数「带审批痕迹的执行尝试」（含后续被阻断的）' },
      { key: 'applied', label: '生效', metric: count(appliedOps.length, '生命周期审计（状态=已生效）'),
        note: `其中 ${signedOps.length} 条带审批签名` },
      { key: 'rolled_back', label: '回滚', metric: count(rolledBackOps.length, '生命周期审计（状态=已回滚）'),
        note: '记账失败时按版本号回滚记忆；回滚数应恒为生效失败的子集' },
    ],
    blocked: blockedOps.length + blockedProposals,
    conflict: conflictOps.length,
    signature: { signed: signedOps.length, unsigned: approvedOps.length - signedOps.length },
  };

  const metrics: AcceptanceMetric[] = [
    {
      key: 'coverage',
      label: '反馈覆盖率',
      target: '≥ 15%',
      metric: { ...coverage, source: '召回与反馈审计' },
      note: covered.size === 0 && recalls.length > 0
        ? `窗口内 ${covered.size}/${recalls.length} 次召回有明确反馈归因（0% 是真实使用现状：没有人工提交判定，不是统计故障）；自动弱标签另见「自动回显覆盖率」`
        : `窗口内 ${covered.size}/${recalls.length} 次召回有明确反馈归因`,
    },
    {
      key: 'strong_labels',
      label: '明确反馈量',
      target: '≥ 100 条/月',
      metric: count(strongLabels, '记忆反馈与反思反馈审计'),
      note: `明确反馈 ${strongLabels} 条；隐式采信只算弱信号`,
    },
    {
      key: 'evidence_thin',
      label: '证据不足率',
      target: '≤ 5%',
      metric: { ...thinRate, source: '召回审计（证据不足标记）' },
      note: `${evidenceThin} 次召回被判证据不足`,
    },
    {
      key: 'reject_rate',
      label: '拒绝占比',
      target: '≤ 10%',
      metric: { ...rejectRate, source: '记忆反馈审计' },
      note: `有用 ${confirm} · 不适用 ${reject} · 有争议 ${disputed}`,
    },
    {
      key: 'attributable',
      label: '反馈可归因',
      target: '100% 带 client',
      metric: { ...attributableRate, source: '反馈审计' },
      note: verdictOps.length === 0
        ? '暂无反馈裁决'
        : attributable === 0
          ? '反馈未带调用方'
          : `${attributable}/${verdictOps.length} 条带调用方`,
    },
    {
      key: 'implicit_capture',
      label: '隐式采信自动提交',
      target: '≥ 1 条/周期，且不进强标签',
      metric: count(implicitSignals, '反思反馈审计（隐式信号）'),
      note: implicitSignals === 0
        ? '尚无隐式事件：Stop 钩子未接线或回答未引用 [n]；显式强标签不受影响'
        : `${implicitSignals} 条隐式 / ${explicitSignals} 条显式；隐式只作弱信号，不改 trust / 档位 / 生命周期`,
    },
    {
      key: 'feedback_driven_purification',
      label: '反馈驱动净化',
      target: '≥ 1 次/周期',
      metric: count(rejectDowngrades, '生长审计（反馈降档事件）'),
      note: rejectDowngrades === 0
        ? `0 次是因果链断了第一环：反馈驱动净化需要先有「不适用」明确反馈 → 累计到阈值才降档；窗口内明确反馈 0 条（见反馈覆盖率），故事件为 0；总净化量占比不可核算（净化按批次迁移，非逐条事件）`
        : '反馈触发的降档事件数；总净化量占比不可核算（净化按批次迁移，非逐条事件）',
    },
    {
      key: 'conflict_detection',
      label: '冲突自动检测',
      target: '引擎自动配对',
      metric: {
        value: detectConflicts(activeMemories).length, unit: 'count', quality: 'derived',
        source: '内核 detectConflicts（确定性启发式）',
        reason: '同项目/同类别 + 否定极性相反 + 词面 Jaccard≥0.55；只报可解释对',
      },
      note: '分值即 Jaccard，类型固定 polarity_mismatch；不调用模型、不写库，需人工在冲突页裁决',
    },
    {
      key: 'auto_feedback_coverage',
      label: '自动回显覆盖率',
      target: '≥ 30% 召回带弱标签',
      metric: { ...pct(implicitSignals, recalls.length), source: '召回 + 隐式反馈审计' },
      note: recalls.length === 0
        ? '窗口内无召回，覆盖率不可核算'
        : `${implicitSignals}/${recalls.length} 次召回有隐式弱标签；真实使用后按 30 天窗口自然累积`,
    },
    (() => {
      // 2026-12-13：自动裁决（无需人工点击）——正向只写弱标签、负向只出生命周期候选。
      const decisions = inWindow.filter((a) => a.action === 'auto_feedback_decision');
      const confirm = decisions.filter((a) => String(detailOf(a).decision ?? '') === 'confirm').length;
      const candidate = decisions.filter((a) => String(detailOf(a).decision ?? '') === 'candidate').length;
      const signalRows = inWindow.filter((a) => a.action === 'auto_feedback_signal').length;
      const mode = growth.feedback_policy?.auto_mode ?? 'active';
      return {
        key: 'auto_feedback_decisions',
        label: '自动裁决（无需人工）',
        target: '正向自动采信 ≥ 1 条/周期',
        metric: count(confirm + candidate, '自动裁决审计（auto_feedback_decision）'),
        note: `确认 ${confirm} · 生命周期候选 ${candidate} · 独立信号 ${signalRows} · 模式 ${mode}；`
          + '仅自证信号（引用/复用）不判定正向，负向只出候选不自动执行',
      };
    })(),
    (() => {
      const hasPurification = [purification.scanned, purification.migrated, purification.summariesCreated,
        purification.mergedOriginals, purification.compressed].some((v) => typeof v === 'number');
      const unavailable = purification.error ?? (hasPurification ? null : '净化演算未返回读数');
      return {
        key: 'purification_cycle',
        label: '单周期净化（只读）',
        target: '只演算，不落库',
        metric: unavailable
          ? { value: null, unit: 'count', quality: 'unavailable', source: '净化演算（只读）', reason: unavailable }
          : count(purification.migrated ?? 0, '净化演算（只读）'),
        note: unavailable
          ? `不可用：${unavailable}`
          : `扫描 ${purification.scanned ?? '未记录'} · 迁移 ${purification.migrated ?? '未记录'} · 摘要 ${purification.summariesCreated ?? '未记录'} · 合并 ${purification.mergedOriginals ?? '未记录'} · 压缩 ${purification.compressed ?? '未记录'}`,
      };
    })(),
  ];

  const lifecycle = DECAY_CLASSES.map((cls) => ({
    cls,
    count: activeMemories.filter((m) => m.decay_class === cls).length,
  }));

  return {
    windowDays,
    generatedAt: now,
    metrics,
    lifecycle,
    lifecycleBoard,
    echoLoop: buildEchoLoopBoard({
      audits, memories, now, windowDays,
      echoStyle: growth.echo?.echo_style ?? 'classic',
      lifecycleAuto: growth.echo?.lifecycle_auto,
      auditBytesToday: input.auditBytesToday,
    }),
    policy: {
      enabled: growth.feedback_policy?.enabled === true,
      windowDays: growth.feedback_policy?.window_days ?? 0,
      rejectDowngradeThreshold: growth.feedback_policy?.reject_downgrade_threshold ?? 0,
      autoMode: growth.feedback_policy?.auto_mode ?? 'active',
      evolutionMode: evolutionModeOf(growth),
      weights: weightsOf(growth),
      source: input.growthFromLedger ? 'growth:v1' : 'default',
    },
    purification,
    empty: inWindow.length === 0,
  };
}

/** 读取真实账本 + 配置 + 净化演算，产出看板快照（只读） */
export async function collectFeedbackLoopSnapshot(
  storage: StorageBackend,
  gc: GcRunner,
  now = Date.now(),
  lifecyclePlan?: { candidate: number; blocked: number },
  /** 2027-01-01：今日账本字节增量（queryAuditDigest().bytesToday）；取不到如实不可核算 */
  auditBytesToday?: number | null,
): Promise<FeedbackLoopSnapshot> {
  // 批次81：看板是统计页，审计走只读投影（同一过滤语义、detail 只带白名单字段），
  // 不再把 35MB 整本账本拉进渲染层；记忆仍取全量（分层/类别/正文摘要都要用真实行）。
  // OPT-6：窗口下推到存储层（since 进 SQL），只取 30 天内的行，不再全表拉取后内存过滤；
  // 内存里的 inWindow 过滤保留为兜底（两侧同一 since，结果逐条等价，见 metrics.test AC-OPT6-3）。
  const since = now - FEEDBACK_WINDOW_DAYS * DAY;
  const audits = await (storage.queryAuditLite
    ? storage.queryAuditLite({ since })
    : storage.queryAudit({ since }));
  const memories = await storage.listMemories({});
  const growth = growthConfigFromLedger(memories);
  let purification: PurificationSnapshot = {
    dryRun: true, scanned: null, migrated: null, summariesCreated: null, mergedOriginals: null, compressed: null,
    error: '未执行演算',
  };
  try {
    const r = await gc();
    const report = r.report ?? r;
    purification = {
      dryRun: true,
      scanned: report.scanned ?? null,
      migrated: report.migrated ?? null,
      summariesCreated: report.summaries_created ?? null,
      mergedOriginals: report.merged_originals ?? null,
      compressed: report.compressed ?? null,
    };
    if (![purification.scanned, purification.migrated, purification.summariesCreated,
      purification.mergedOriginals, purification.compressed].some((v) => typeof v === 'number')) {
      purification.error = '净化演算未返回读数';
    }
  } catch (err) {
    purification.error = err instanceof Error ? err.message : String(err);
  }
  return buildFeedbackLoopSnapshot({
    memories, audits, growth, growthFromLedger: findGrowthMemory(memories) !== null, purification, now, lifecyclePlan,
    auditBytesToday,
  });
}
