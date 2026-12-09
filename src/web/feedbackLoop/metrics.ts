// 反馈闭环验收看板 · 真实数据聚合（只读）
//
// 口径（与 specs/tasks/REFLECT-MEMORY.md 的 R8/R9/R10 一致）：
//   · 全部数字来自本机账本 audit.jsonl + memories 表 + growth:v1 配置，不补零、不演算假值；
//   · 取不到的分母/分子一律 quality='unavailable' 并给出 reason，页面显示「不可核算」；
//   · 净化数字走内核 gcFull(dry_run=true) 的真实演算，不写记忆、不写审计。
import type { AuditRecord, Memory, StorageBackend } from '../../core/memagent/types.ts';
import { findGrowthMemory, growthConfigFromLedger, isInternalPrefRow } from '../../core/memagent/paramsSnapshot.ts';
import { buildLifecycleProposals } from '../../core/memagent/lifecycleProposal.ts';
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

export interface FeedbackLoopSnapshot {
  windowDays: number;
  generatedAt: number;
  metrics: AcceptanceMetric[];
  lifecycle: { cls: string; count: number }[];
  /** T5：生命周期四列 + 审批签名覆盖 */
  lifecycleBoard: LifecycleBoard;
  policy: {
    enabled: boolean;
    windowDays: number;
    rejectDowngradeThreshold: number;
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
  const rejectRate = pct(reject, confirm + reject + disputed);

  const attributable = verdictOps.filter((a) => {
    const client = detailOf(a).client;
    return typeof client === 'string' && client.trim().length > 0;
  }).length;
  const attributableRate = pct(attributable, verdictOps.length);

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
      { key: 'candidate', label: '候选', metric: count(candidates, input.lifecyclePlan ? 'lifecycle:op plan（同快照，含派生记录）' : 'buildLifecycleProposals（零写入演算）'),
        note: input.lifecyclePlan
          ? '与生命周期页同一次 plan 演算（含派生记录 refresh/supersede/revoke 候选）；候选不落盘、不改记忆'
          : '显式 reject ≥2 次不同召回才入列；未取到 plan 时不含派生记录候选，候选不落盘、不改记忆' },
      { key: 'approved', label: '批准', metric: count(approvedOps.length, 'lifecycle_op 审计带 approval'),
        note: '审批动作本身不单独立审计，此列数「带审批痕迹的执行尝试」（含后续被阻断的）' },
      { key: 'applied', label: '生效', metric: count(appliedOps.length, 'lifecycle_op 审计 status=applied'),
        note: `其中 ${signedOps.length} 条带 HMAC 审批签名` },
      { key: 'rolled_back', label: '回滚', metric: count(rolledBackOps.length, 'lifecycle_op 审计 status=rolled_back'),
        note: '审计写失败时 CAS 回滚记忆；回滚数应恒为生效失败子集' },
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
      metric: { ...coverage, source: 'recall + recall_feedback 审计' },
      note: `窗口内 ${covered.size}/${recalls.length} 次召回有反馈归因`,
    },
    {
      key: 'strong_labels',
      label: '强标签样本量',
      target: '≥ 100 条/月',
      metric: count(strongLabels, 'memory_op + reflection_feedback 审计'),
      note: `显式反馈 ${strongLabels} 条；隐式只进弱标签`,
    },
    {
      key: 'evidence_thin',
      label: '证据不足率',
      target: '≤ 5%',
      metric: { ...thinRate, source: 'recall 审计 detail.evidence_thin' },
      note: `${evidenceThin} 次召回被判证据不足`,
    },
    {
      key: 'reject_rate',
      label: 'reject 占比',
      target: '≤ 10%',
      metric: { ...rejectRate, source: 'memory_op 审计' },
      note: `confirm ${confirm} · reject ${reject} · disputed ${disputed}`,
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
      metric: count(implicitSignals, 'reflection_feedback 审计 signal=implicit'),
      note: implicitSignals === 0
        ? '尚无隐式事件：Stop 钩子未接线或回答未引用 [n]；显式强标签不受影响'
        : `${implicitSignals} 条隐式 / ${explicitSignals} 条显式；隐式只作弱信号，不改 trust / 档位 / 生命周期`,
    },
    {
      key: 'feedback_driven_purification',
      label: '反馈驱动净化',
      target: '≥ 1 次/周期',
      metric: count(rejectDowngrades, 'growth_op 审计 event=reject_downgrade'),
      note: '反馈触发的降档事件数；总净化量占比不可核算（净化按批次迁移，非逐条事件）',
    },
    {
      key: 'conflict_detection',
      label: '冲突自动检测',
      target: '引擎自动配对',
      metric: {
        value: null, unit: 'count', quality: 'unavailable', source: '冲突页 / conflict.ts',
        reason: '内核未实现 detect_conflicts 检测引擎：不伪造 conflict_score / conflict_type',
      },
      note: '未接入自动检测；disputed 仍会挂 conflict_id，配对规则为「同项目 live + 向量相似度 ≥ 0.75」，需人工在冲突页裁决',
    },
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
    policy: {
      enabled: growth.feedback_policy?.enabled === true,
      windowDays: growth.feedback_policy?.window_days ?? 0,
      rejectDowngradeThreshold: growth.feedback_policy?.reject_downgrade_threshold ?? 0,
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
  });
}
