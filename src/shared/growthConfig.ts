// 生长配置单一真源（批次48 A23）：五维查重权重 / 逐层阈值 / 调度开关。
// 页面写、内核读；旧账本没有该记录 → 默认值（与此前规格常量一致），不做任何猜测性迁移。
// 校验口径：权重必须五维齐全、各 0–1、和 = 1（±1e-6）；阈值必须六层齐全、0–1、L1→L6 单调不减。
// 任何一项不合法 → 整块回退默认（不按比例偷偷修正，避免把坏配置改造成“看起来合理”的配置）。
import { nextDue, parseCron } from './cron.ts';

export const DIM_KEYS = ['semantic', 'keyword', 'entity', 'structure', 'llm_judge'] as const;
export type DimKey = (typeof DIM_KEYS)[number];
export type DimWeights = Record<DimKey, number>;

/**
 * 召回打分权重（批次61 GAP-1）：使用数据 → 召回排序参数的唯一配置入口。
 * 与五维查重权重（DimWeights）是两件事：前者决定「读出时怎么排序」，后者决定「写入时算不算重复」。
 * 历史上前者写死在 `forgetting.ts:SCORE_WEIGHTS`，全仓无写入点，导致自生长只影响写入、不影响读出。
 */
export const RECALL_KEYS = ['w_f', 'w_i', 'w_c', 'w_a'] as const;
export type RecallKey = (typeof RECALL_KEYS)[number];
export type RecallWeights = Record<RecallKey, number>;

export const LAYERS = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'] as const;
export type Layer = (typeof LAYERS)[number];
export type LayerThresholds = Record<Layer, number>;

export const SCHEDULE_KEYS = ['decay', 'verdict_reminder', 'self_growth', 'archive', 'sleep'] as const;
export type ScheduleKey = (typeof SCHEDULE_KEYS)[number];
export type ScheduleFlags = Record<ScheduleKey, boolean>;

export const DEFAULT_WEIGHTS: DimWeights = {
  semantic: 0.35, keyword: 0.20, entity: 0.15, structure: 0.10, llm_judge: 0.20,
};

/**
 * 反馈回灌策略（批次61 GAP-2）：把 `feedback` 的 reject 累计接进净化动作。
 *
 * 为什么必须 `enabled: false` 缺省：历史行为是「reject 只降 confidence，到 0.05 需连续 9 次，
 * 实际近乎不触发」。若默认开启，升级后老账本的记忆会开始自行降档——用户无法解释的漂移。
 * 故一律由用户显式启用，默认值与改造前逐字等价（AC B1）。
 */
export interface FeedbackPolicy {
  /** 总开关：false = 只改 confidence，行为与改造前完全一致 */
  enabled: boolean;
  /** 统计窗口（天）：只数窗口内的 reject，避免历史积压一启用就批量降档 */
  window_days: number;
  /** 窗口内累计 reject 达到该次数才降档 */
  reject_downgrade_threshold: number;
  /**
   * 自动回显反馈模式（2026-12-13）：
   *  · off    = 不跑自动裁决引擎（老账本行为）；
   *  · shadow = 只写 `auto_feedback_decision` 审计，不写任何反馈事件（观察档）；
   *  · active = 正向裁决写 implicit confirm 弱标签（不改 trust/生命周期），负向仍只出候选。
   *  缺省/非法 → DEFAULT_FEEDBACK_POLICY.auto_mode（见下方说明）。
   */
  auto_mode: FeedbackAutoMode;
}
/**
 * 自动反馈模式（与 `autoFeedbackPolicy.FeedbackAutoMode` 同值；shared 不能反向引用 core，
 * 故在此定义唯一真源，core 侧按结构兼容）。
 */
export type FeedbackAutoMode = 'off' | 'shadow' | 'active';
export const DEFAULT_FEEDBACK_POLICY: FeedbackPolicy = {
  // auto_mode 缺省 active：用户 2026-12-13 明确「人不参与、自动生效」；
  // active 只写弱隐式标签（trust 不变），负向只出生命周期候选，无破坏性副作用。
  enabled: false, window_days: 30, reject_downgrade_threshold: 3, auto_mode: 'active',
};

const isIntIn = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** 反馈策略合法：开关为布尔、窗口 1–365 天、阈值 1–50 次；任一不合法 → 整块回退默认（保持关闭） */
export function validFeedbackPolicy(v: unknown): v is FeedbackPolicy {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return typeof r.enabled === 'boolean'
    && isIntIn(r.window_days, 1, 365)
    && isIntIn(r.reject_downgrade_threshold, 1, 50)
    && (r.auto_mode === undefined || isValidFeedbackAutoMode(r.auto_mode));
}

/** 自动反馈模式白名单（缺省/非法值一律回落默认，不让一个坏字段废掉用户已启用的降档策略） */
export function isValidFeedbackAutoMode(v: unknown): v is FeedbackAutoMode {
  return v === 'off' || v === 'shadow' || v === 'active';
}

/** 旧账本没有 auto_mode：补默认值，其余字段逐字保留（不因新增字段把整块打回默认） */
export function normalizeFeedbackPolicy(raw: unknown): FeedbackPolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  // 基线三字段非法 → 整块回退默认（与改造前逐字一致）；
  // auto_mode 是后加字段，非法只回落它自己，不株连用户已启用的降档策略。
  if (typeof r.enabled !== 'boolean' || !isIntIn(r.window_days, 1, 365)
    || !isIntIn(r.reject_downgrade_threshold, 1, 50)) {
    return { ...DEFAULT_FEEDBACK_POLICY };
  }
  return {
    enabled: r.enabled,
    window_days: r.window_days,
    reject_downgrade_threshold: r.reject_downgrade_threshold,
    auto_mode: isValidFeedbackAutoMode(r.auto_mode) ? r.auto_mode : DEFAULT_FEEDBACK_POLICY.auto_mode,
  };
}

/**
 * 召回打分默认权重：与内核历史常量 `forgetting.ts:SCORE_WEIGHTS` 逐字一致。
 * 为什么在 shared 里再定义一份：shared 不能反向引用 core（依赖方向是 core → shared），
 * 故这里是真源，`forgetting.ts` 反过来引用本常量——两处永不漂移。
 */
export const DEFAULT_RECALL_WEIGHTS: RecallWeights = {
  w_f: 0.35, w_i: 0.30, w_c: 0.15, w_a: 0.20,
};

/**
 * 打分形状（2026-12-05 · 语义粗排收口）：把 `scoreMemory` 的两个可调旋钮从常量变成配置。
 *
 *   score = rel^(1 + κ·boost) × ((1-δ) + δ·(w_f·f + w_i·imp + w_c·conf + w_a·boost))
 *
 * 为什么必须可配、不能写死：δ 与 κ 的定标需要 30+ 条 dense-bge-m3 口径的召回样本，
 * 当前审计里只有 17 条有效样本（`mems_detail` 长度 ≥3）。在这个量级上定死等于把小样本噪声
 * 固化成产品行为，所以先固化**结构与缺口**，默认值只作临时值（2026-12-05 拍板 δ=0.10；κ 由 0.20 改为 0 ——
 * 门控把系数压到 ±10% 之后，rel 指数项变成负贡献：plain 池 rel-top1 保留率 0.838 → 0.974，hybrid 0.851 → 0.872，
 * dense 0.882 → 1.0）。P2 全量预热后样本上量，按「信噪比 ratio 与 rel-top1 保留率」重扫 δ∈{0.05,0.10,0.15}、κ∈{0,0.2,0.4}。
 *
 * 口径变更提示（不是兼容性 bug）：旧账本没有该字段 → 取本默认值，因此升级后**排序会发生一次
 * 有意的变化**（元数据从「乘性主权重」降为「±δ 微调」）。需要退回旧口径时把 δ 设为 1、κ 设为 0，
 * 此时公式逐位等于改造前的 `rel × 线性加权和`（单测钉住）。
 */
export interface ScoreShape {
  /** 门控幅度 δ：1 = 元数据全幅（旧口径），0 = 元数据完全退出排序 */
  gate_delta: number;
  /** rel 指数系数 κ：0 = 线性；>0 时 boost 越饱和，rel 之间的差距被放大得越多 */
  rel_exp_boost: number;
}

/**
 * 默认形状：δ=0.10（元数据 ±10% 微调）+ κ=0（不做 rel 指数放大）。
 * κ=0 是本轮离线重算的结论，不是省事：门控已经把系数压到窄带，再叠 rel 指数会让
 * 「rel 高的条目反而被 boost 低的那一项拖下去」，三池的 rel-top1 保留率全部下降。
 * 保留 κ 旋钮是为了 P2 样本上量后重扫，不是留个死字段。
 */
export const DEFAULT_SCORE_SHAPE: ScoreShape = {
  gate_delta: 0.10, rel_exp_boost: 0,
};

/** 旧口径形状：δ=1、κ=0 —— 供 A/B 对照与回退使用，逐位等于改造前公式 */
export const LEGACY_SCORE_SHAPE: ScoreShape = {
  gate_delta: 1, rel_exp_boost: 0,
};

export const DEFAULT_THRESHOLDS: LayerThresholds = {
  L1: 0.70, L2: 0.75, L3: 0.80, L4: 0.85, L5: 0.90, L6: 0.90,
};

export const DEFAULT_SCHEDULE_FLAGS: ScheduleFlags = {
  decay: true, verdict_reminder: true, self_growth: true, archive: true, sleep: true,
};

/**
 * 调度任务真源（批次48 A23.2）：主进程 cron 与页面展示共用同一份，避免「页面写 02:00、
 * 主进程跑 03:00」这类静默漂移。
 * - `expr` = 主进程实际执行的 5 段 cron（解释见 shared/cron.ts）；
 * - `when` = 页面展示口径（由同一规格人工维护，测试校验 expr 可解析）。
 */
export interface ScheduleTaskSpec {
  key: ScheduleKey;
  label: string;
  when: string;
  expr: string;
  /** 是否允许停用（衰减不可停，R5） */
  required: boolean;
}

export const SCHEDULE_TASKS: readonly ScheduleTaskSpec[] = [
  { key: 'decay', label: '记忆衰减（遗忘曲线推进）', when: '每日 02:00', expr: '0 2 * * *', required: true },
  { key: 'verdict_reminder', label: '冲突裁决提醒', when: '每日 08:00', expr: '0 8 * * *', required: false },
  { key: 'self_growth', label: '自生长（权重回归）', when: '每周日 03:00', expr: '0 3 * * 0', required: false },
  { key: 'archive', label: '冷记忆归档', when: '每月 1 日 04:00', expr: '0 4 1 * *', required: false },
  // ECHO-LOOP v2（E5）：睡眠闭环——回执补偿 / 效用重算 / T1 合并归档 / 冲突候选 / 复活 / GC 演算。
  // 与 decay（02:00）错开一小时：decay 先完成年龄口径的冷热迁移，睡眠轮再按新状态收敛。
  { key: 'sleep', label: '记忆睡眠闭环（回执补偿/效用重算/自动归档/复活）', when: '每日 03:00', expr: '0 3 * * *', required: false },
];

// ==================== M0：自我进化配置（可配项 + 护栏） ====================
//
// 默认 mode='suggest' 是硬约束：改造前「读取期召回权重只产建议、从不落地」。
// 默认值必须让旧账本行为逐字不变；auto 只能由用户显式开启。
// 安全方向：mode 非法 → 回退 suggest，**绝不回退 auto**。

export type EvolutionMode = 'off' | 'suggest' | 'auto';
export const EVOLUTION_MODES = ['off', 'suggest', 'auto'] as const;

/** 验证窗口（天）：判重 30 / 召回 7，与 regression.ts 的历史常量逐字对齐 */
export interface EvolutionWindow {
  dedup_days: number;
  recall_days: number;
  /**
   * 分流样本回看窗口（天）。2026-11-25 用户拍板独立新设：
   * mode_feedback 靠用户主动点 👍/👎 产生，密度远低于 recall，7 天窗口早期必然 0 样本。
   */
  dispatch_days: number;
}

/** 最小样本：不足即 insufficient，绝不猜 */
export interface EvolutionMinSamples {
  dedup_total: number;
  dedup_negatives: number;
  recall_count: number;
  recall_tagged: number;
  /** 分流回归的最小「有效标注样本」（👍 + 👎且原因=模式选错），默认 10（对齐 recall_tagged） */
  dispatch_tagged: number;
}

/**
 * 回诊与回滚。**采纳时刻算死**并写进 growth_op.rollback_plan：
 * 若跟着配置走，会出现「已过 10 天、用户改成 14 天 → 任务又变回未到期」，历史计划被篡改、审计不可回放。
 */
export interface EvolutionRollback {
  after_days: number;
  min_recalls: number;
  /** 回诊主指标跌破该值 → 自动回滚（仅 auto） */
  max_drop: number;
  /**
   * 分流命中率回诊允许跌幅（默认 0.10）。与 max_drop（NDCG，默认 0.03）量纲不同：
   * 命中率以 10 条样本为门槛，最小分辨率 0.1，共用会让单条反馈就能触发回滚（伪精确）。
   * 旧账本缺该键取默认，不因新键缺失把整块 evolution 打回默认。
   */
  mode_dispatch_max_drop: number;
}

/** 护栏：单次步长 / 累计漂移 / 冷却期 */
export interface EvolutionGuard {
  cooldown_days: number;
  max_step: number;
  max_drift: number;
}

export interface EvolutionConfig {
  mode: EvolutionMode;
  window: EvolutionWindow;
  /** 每次召回最多落多少条 per-hit 分量（10–50）：决定评估精度与审计体积 */
  sample_top_n: number;
  min_samples: EvolutionMinSamples;
  rollback: EvolutionRollback;
  guard: EvolutionGuard;
  /**
   * OPT-5（1–90，默认 14）：一条召回权重建议自**产出日**起多少天内可被 `adopt`。
   * 建议是某个评估窗口下的结论，窗口滑走后再采纳等于拿旧结论改新数据。
   * 过期后 `adopt` 默认拒绝（`suggestion_expired`），仅管理员可 `force:true` 显式越过（护栏仍生效）。
   * 旧账本缺该键 → 取 14，不因新键缺失把整块 evolution 打回默认。
   */
  suggestion_ttl_days: number;
}

/**
 * 默认值全部等于改造前的硬编码常量：
 * 判重 30 天 / 40 条 / 负例 10（regression.ts:REGRESSION_WINDOW_DAYS/MIN_SAMPLES/MIN_NEGATIVES）、
 * 召回 7 天 / 30 次（RECALL_SUGGEST_WINDOW_DAYS/RECALL_SUGGEST_MIN_RECALLS）。
 * `recall_tagged=10` 是 M2 评估器的最小带标签样本，改造前无对应常量（此前从未验证过召回权重）。
 */
export const DEFAULT_EVOLUTION: EvolutionConfig = {
  // 2026-12-09：用户要求「生长不要只出建议、从不采纳」——默认改为 auto。
  // 统计门槛、护栏、冷却期与回诊计划一条不改；只是不再要求用户再点一次「采纳」。
  mode: 'auto',
  window: { dedup_days: 30, recall_days: 7, dispatch_days: 30 },
  sample_top_n: 20,
  min_samples: { dedup_total: 40, dedup_negatives: 10, recall_count: 30, recall_tagged: 10, dispatch_tagged: 10 },
  rollback: { after_days: 7, min_recalls: 20, max_drop: 0.03, mode_dispatch_max_drop: 0.10 },
  guard: { cooldown_days: 7, max_step: 0.05, max_drift: 0.15 },
  // OPT-5：改造前建议永不过期（=Infinity）；14 天是新口径，与 recall 评估窗口（7 天），
  // 留一倍余量让「本周产的建议本周内一定能采纳」。
  suggestion_ttl_days: 14,
};

const isNumIn = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** 进化配置主体（除 mode）合法？任一字段越界 → 整块回退默认 */
function validEvolutionBody(r: Record<string, unknown>): boolean {
  const w = (r.window && typeof r.window === 'object' ? r.window : {}) as Record<string, unknown>;
  const m = (r.min_samples && typeof r.min_samples === 'object' ? r.min_samples : {}) as Record<string, unknown>;
  const rb = (r.rollback && typeof r.rollback === 'object' ? r.rollback : {}) as Record<string, unknown>;
  const g = (r.guard && typeof r.guard === 'object' ? r.guard : {}) as Record<string, unknown>;
  return isIntIn(w.dedup_days, 1, 180)
    && isIntIn(w.recall_days, 1, 90)
    // 2026-11-25 新增：旧账本无这两个键 → 视为合法（取默认），不因新键缺失把整块 evolution 打回默认
    && (w.dispatch_days === undefined || isIntIn(w.dispatch_days, 1, 365))
    && isIntIn(r.sample_top_n, 10, 50)
    && isIntIn(m.dedup_total, 1, 10000)
    && isIntIn(m.dedup_negatives, 1, 10000)
    && isIntIn(m.recall_count, 1, 10000)
    && isIntIn(m.recall_tagged, 1, 10000)
    && (m.dispatch_tagged === undefined || isIntIn(m.dispatch_tagged, 1, 100))
    && isIntIn(rb.after_days, 1, 90)
    && isIntIn(rb.min_recalls, 0, 10000)
    && isNumIn(rb.max_drop, 0.01, 0.20)
    && (rb.mode_dispatch_max_drop === undefined || isNumIn(rb.mode_dispatch_max_drop, 0.05, 0.30))
    && isIntIn(g.cooldown_days, 1, 90)
    && isNumIn(g.max_step, 0.01, 0.20)
    && isNumIn(g.max_drift, 0.05, 0.50)
    // OPT-5 新增：旧账本无该键 → 视为合法（取默认 14），不因新键缺失把整块打回默认
    && (r.suggestion_ttl_days === undefined || isIntIn(r.suggestion_ttl_days, 1, 90));
}

export function validEvolutionConfig(v: unknown): v is EvolutionConfig {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  if (!(EVOLUTION_MODES as readonly string[]).includes(r.mode as string)) return false;
  return validEvolutionBody(r);
}

/** 深拷贝默认块（避免页面改一处把共享常量也改了） */
export function cloneDefaultEvolution(mode: EvolutionMode = DEFAULT_EVOLUTION.mode): EvolutionConfig {
  return {
    mode,
    window: { ...DEFAULT_EVOLUTION.window },
    sample_top_n: DEFAULT_EVOLUTION.sample_top_n,
    min_samples: { ...DEFAULT_EVOLUTION.min_samples },
    rollback: { ...DEFAULT_EVOLUTION.rollback },
    guard: { ...DEFAULT_EVOLUTION.guard },
    suggestion_ttl_days: DEFAULT_EVOLUTION.suggestion_ttl_days,
  };
}

/**
 * 归一化：mode 单独处理（非法 → suggest，绝不 auto）；其余字段任一非法 → 整块回退默认。
 * 保留合法 mode 是有意为之：用户显式选了 auto/off，不应因别的字段脏了就被改成 suggest。
 * 输出逐字段重建，绝不把账本里的未知字段带回来。
 */
export function normalizeEvolutionConfig(raw: unknown): EvolutionConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const mode: EvolutionMode =
    r.mode === undefined ? DEFAULT_EVOLUTION.mode
      : r.mode === 'off' || r.mode === 'auto' || r.mode === 'suggest' ? r.mode : 'suggest';
  if (!validEvolutionBody(r)) return cloneDefaultEvolution(mode);
  const w = r.window as unknown as EvolutionWindow;
  const m = r.min_samples as unknown as EvolutionMinSamples;
  const rb = r.rollback as unknown as EvolutionRollback;
  const g = r.guard as unknown as EvolutionGuard;
  return {
    mode,
    window: {
      dedup_days: w.dedup_days,
      recall_days: w.recall_days,
      // 旧账本缺该键 → 默认 30 天（不是 0/undefined，避免下游算出「零窗口」）
      dispatch_days: isIntIn(w.dispatch_days, 1, 365) ? w.dispatch_days : DEFAULT_EVOLUTION.window.dispatch_days,
    },
    sample_top_n: r.sample_top_n as number,
    min_samples: {
      dedup_total: m.dedup_total, dedup_negatives: m.dedup_negatives,
      recall_count: m.recall_count, recall_tagged: m.recall_tagged,
      dispatch_tagged: isIntIn(m.dispatch_tagged, 1, 100) ? m.dispatch_tagged : DEFAULT_EVOLUTION.min_samples.dispatch_tagged,
    },
    rollback: {
      after_days: rb.after_days, min_recalls: rb.min_recalls, max_drop: rb.max_drop,
      // 旧账本缺键 → 默认 0.10（不与 NDCG 的 0.03 混用）
      mode_dispatch_max_drop: isNumIn(rb.mode_dispatch_max_drop, 0.05, 0.30)
        ? rb.mode_dispatch_max_drop : DEFAULT_EVOLUTION.rollback.mode_dispatch_max_drop,
    },
    guard: { cooldown_days: g.cooldown_days, max_step: g.max_step, max_drift: g.max_drift },
    // 旧账本缺键 → 默认 14（与 dispatch_days 同一处理口径，绝不回退成 0/undefined）
    suggestion_ttl_days: isIntIn(r.suggestion_ttl_days, 1, 90)
      ? r.suggestion_ttl_days : DEFAULT_EVOLUTION.suggestion_ttl_days,
  };
}

// ==================== M0：调度表达式可配 ====================

/**
 * 调度表达式（M0）：允许用户改「多久跑一次」。
 * 默认值 = SCHEDULE_TASKS.expr，逐字一致；旧账本无该字段 → 默认，行为不变。
 */
export type ScheduleExprs = Record<ScheduleKey, string>;

export const DEFAULT_SCHEDULE_EXPRS: ScheduleExprs = SCHEDULE_TASKS.reduce<ScheduleExprs>(
  (acc, t) => { acc[t.key] = t.expr; return acc; },
  {} as ScheduleExprs,
);

/**
 * 各任务允许的最短间隔（分钟）：防把回归改成每分钟跑，打爆 CPU 与审计表。
 * 自生长/归档 给 1 天：进化轮要读全量审计并做离线评估，过密无意义且会污染审计。
 */
export const SCHEDULE_MIN_INTERVAL_MIN: Record<ScheduleKey, number> = {
  decay: 15, verdict_reminder: 15, self_growth: 1440, archive: 1440, sleep: 1440,
};

/** 连续取 4 次到期，返回最小相邻间隔（分钟）；非法/不可达 → null */
export function minIntervalMinutes(expr: string, tzOffsetMin = 480): number | null {
  let cur = Date.UTC(2026, 0, 1, 0, 0, 0);
  const points: number[] = [];
  for (let i = 0; i < 4; i++) {
    const next = nextDue(expr, cur, tzOffsetMin);
    if (next === null) return null;
    points.push(next);
    cur = next;
  }
  let min = Number.POSITIVE_INFINITY;
  for (let i = 1; i < points.length; i++) min = Math.min(min, points[i] - points[i - 1]);
  return Number.isFinite(min) ? Math.round(min / 60000) : null;
}

/** 表达式集合有限，缓存避免热路径（每次召回都会 normalize）反复做日期搜索 */
const MIN_INTERVAL_CACHE = new Map<string, number | null>();
function cachedMinInterval(expr: string): number | null {
  const hit = MIN_INTERVAL_CACHE.get(expr);
  if (hit !== undefined) return hit;
  const v = minIntervalMinutes(expr);
  MIN_INTERVAL_CACHE.set(expr, v);
  return v;
}

export interface ScheduleExprCheck {
  ok: boolean;
  reason?: string;
  /** 该任务要求的最短间隔（分钟） */
  min_interval_min: number;
  /** 实际最小间隔（分钟）；不可解析 → null */
  actual_min: number | null;
}

/** 保存前校验：语法 + 最短间隔。页面用它拦下过密表达式（AC M0-6） */
export function validateScheduleExpr(key: ScheduleKey, expr: string): ScheduleExprCheck {
  const need = SCHEDULE_MIN_INTERVAL_MIN[key];
  if (typeof expr !== 'string' || parseCron(expr) === null) {
    return {
      ok: false, reason: '表达式非法：需要 5 段 cron（分 时 日 月 周）',
      min_interval_min: need, actual_min: null,
    };
  }
  const actual = cachedMinInterval(expr.trim());
  if (actual === null) {
    return {
      ok: false, reason: '表达式不可达（8 年内无到期时刻）',
      min_interval_min: need, actual_min: null,
    };
  }
  if (actual < need) {
    return {
      ok: false,
      reason: `间隔过密：当前约 ${actual} 分钟一次，该任务最短 ${need} 分钟`,
      min_interval_min: need, actual_min: actual,
    };
  }
  return { ok: true, min_interval_min: need, actual_min: actual };
}

/**
 * 逐 key 归一化：非法 key 单独回退该 key 默认，不牵连其他任务。
 * 硬护栏：即使有人直接改账本写入过密表达式，也在这里被拦回默认——
 * 过密值永远不生效（UI 保存路径会先经 validateScheduleExpr 给出明确原因，不是静默回退）。
 */
export function normalizeScheduleExprs(v: unknown): ScheduleExprs {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_SCHEDULE_EXPRS };
  for (const k of SCHEDULE_KEYS) {
    const cur = r[k];
    if (typeof cur !== 'string') continue;
    const trimmed = cur.trim();
    if (parseCron(trimmed) === null) continue;
    const actual = cachedMinInterval(trimmed);
    if (actual === null || actual < SCHEDULE_MIN_INTERVAL_MIN[k]) continue;
    out[k] = trimmed;
  }
  return out;
}

/** 主进程取实际表达式：脏值/缺字段 → 该任务默认。调度与页面展示共用此函数 */
export function resolveScheduleExpr(key: ScheduleKey, exprs?: Partial<ScheduleExprs> | null): string {
  const v = exprs?.[key];
  return typeof v === 'string' && parseCron(v) !== null ? v : DEFAULT_SCHEDULE_EXPRS[key];
}

/**
 * P2-9-③：召回模式分流热更块，统一放 growth:v1 的 mode_dispatch 命名空间。
 * 与 core/recallModes.ts 的类型逐字段映射（shared 不反向依赖 core），校验在 shared 完成，
 * 任一字段非法 → 整块 null（调用方回退内核基线），绝不部分生效。
 */
export const MODE_DISPATCH_MODES = ['top_insight', 'fact_first', 'event_replay', 'pattern_reasoning', 'minimal'] as const;
export type ModeDispatchMode = (typeof MODE_DISPATCH_MODES)[number];

export interface ModeDispatchFeatureWords { words: string[]; high_conf: string[] }
export interface ModeDispatchWeight { w_f: number; w_i: number; w_c: number; w_a: number }
export interface ModeDispatchSnapshot {
  min_len_zh: number;
  min_len_en: number;
  hit_threshold: number;
  feature_words: Record<ModeDispatchMode, ModeDispatchFeatureWords>;
  mode_weights: Record<ModeDispatchMode, ModeDispatchWeight>;
}

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 40);
const validModeWeight = (v: unknown): v is ModeDispatchWeight => {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  const ks = ['w_f', 'w_i', 'w_c', 'w_a'] as const;
  let sum = 0;
  for (const k of ks) { if (!isUnit(r[k])) return false; sum += r[k] as number; }
  return Math.abs(sum - 1) <= 1e-6;
};

/** 整块校验：词表/阈值/权重任一非法 → null；不按比例修正、不静默用部分值。 */
export function normalizeModeDispatch(v: unknown): ModeDispatchSnapshot | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (!isIntIn(r.min_len_zh, 5, 200) || !isIntIn(r.min_len_en, 2, 60) || !isIntIn(r.hit_threshold, 1, 5)) return null;
  const fwRaw = r.feature_words;
  const mwRaw = r.mode_weights;
  if (!fwRaw || typeof fwRaw !== 'object' || !mwRaw || typeof mwRaw !== 'object') return null;
  const fw = fwRaw as Record<string, unknown>;
  const mw = mwRaw as Record<string, unknown>;
  const words = {} as Record<ModeDispatchMode, ModeDispatchFeatureWords>;
  const weights = {} as Record<ModeDispatchMode, ModeDispatchWeight>;
  for (const m of MODE_DISPATCH_MODES) {
    const w = fw[m];
    if (!w || typeof w !== 'object') return null;
    const wObj = w as Record<string, unknown>;
    if (!isStringArray(wObj.words) || !isStringArray(wObj.high_conf)) return null;
    if (!validModeWeight(mw[m])) return null;
    words[m] = { words: [...wObj.words], high_conf: [...wObj.high_conf] };
    weights[m] = { ...(mw[m] as ModeDispatchWeight) };
  }
  return {
    min_len_zh: r.min_len_zh, min_len_en: r.min_len_en, hit_threshold: r.hit_threshold,
    feature_words: words, mode_weights: weights,
  };
}

/* ==================== ECHO-LOOP v2（2026-12-15，specs/tasks/ECHO-LOOP-V2.md §6.3） ==================== */

/** 布尔型档位：off = 不跑；shadow = 只写审计不生效；active = 生效 */
export type EchoSwitchMode = 'off' | 'shadow' | 'active';

export interface EchoLifecycleAuto {
  /** 总闸：off/shadow/active；off 时自动层零写入且行为与改造前逐字一致（V2-10） */
  mode: EchoSwitchMode;
  /** T0 低风险即时动作（utility 投影 / 冷热降档 / 候选抑制） */
  t0: 'off' | 'active';
  /** T1 中风险动作（精确合并 / 冷归档 / 过时隔离）：shadow 24h 后自动 */
  t1: 'shadow' | 'active';
  /** T2 高风险动作：永不由自动层执行 */
  t2: 'manual';
  daily_quota_per_project: number;
  daily_impact_ratio: number;
  per_memory_cooldown_h: number;
  verify_days: number;
}

export interface EchoLoopConfig {
  /** 回执协议 ERP-1（E0）：off 不签票；shadow 签票+审计但不计分；active 正常消费 */
  receipt_mode: EchoSwitchMode;
  /** 能力档案 ACP-1（E0）：shadow 只审计协商结果，active 才让档案影响判档 */
  agent_profile: EchoSwitchMode;
  /** 回显文风（E3）：classic = 改造前七段；glance-v2 = 六态优先（默认 classic，验收后再切） */
  echo_style: 'classic' | 'glance-v2';
  /** 效用分投影（E2）：off/shadow/active；默认 shadow（只写快照不改排序） */
  projection: EchoSwitchMode;
  /** 探索流量比例（D3 建议 5%） */
  explore_ratio: number;
  lifecycle_auto: EchoLifecycleAuto;
  /** 用户/项目画像卡（D4 默认关） */
  profile_derive: boolean;
  /** 画像注入召回（E6 收尾，默认关）：只作背景、不参与排序与 [n]，硬上限 200t */
  profile_inject: boolean;
}

export const DEFAULT_ECHO_LOOP: EchoLoopConfig = {
  receipt_mode: 'shadow',
  agent_profile: 'shadow',
  echo_style: 'classic',
  projection: 'shadow',
  explore_ratio: 0.05,
  lifecycle_auto: {
    mode: 'shadow', t0: 'active', t1: 'shadow', t2: 'manual',
    daily_quota_per_project: 20, daily_impact_ratio: 0.02,
    per_memory_cooldown_h: 24, verify_days: 7,
  },
  profile_derive: false,
  profile_inject: false,
};

const isEchoMode = (v: unknown): v is EchoSwitchMode => v === 'off' || v === 'shadow' || v === 'active';

/** 逐字段归一化：新键缺失/非法只回落该键默认，不把用户已调好的其它开关打回默认 */
export function normalizeEchoLoop(raw: unknown): EchoLoopConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const la = (r.lifecycle_auto && typeof r.lifecycle_auto === 'object' ? r.lifecycle_auto : {}) as Record<string, unknown>;
  const d = DEFAULT_ECHO_LOOP;
  return {
    receipt_mode: isEchoMode(r.receipt_mode) ? r.receipt_mode : d.receipt_mode,
    agent_profile: isEchoMode(r.agent_profile) ? r.agent_profile : d.agent_profile,
    echo_style: r.echo_style === 'glance-v2' || r.echo_style === 'classic' ? r.echo_style : d.echo_style,
    projection: isEchoMode(r.projection) ? r.projection : d.projection,
    explore_ratio: isNumIn(r.explore_ratio, 0, 1) ? r.explore_ratio : d.explore_ratio,
    lifecycle_auto: {
      mode: isEchoMode(la.mode) ? la.mode : d.lifecycle_auto.mode,
      t0: la.t0 === 'off' || la.t0 === 'active' ? la.t0 : d.lifecycle_auto.t0,
      t1: la.t1 === 'shadow' || la.t1 === 'active' ? la.t1 : d.lifecycle_auto.t1,
      t2: 'manual',
      daily_quota_per_project: isIntIn(la.daily_quota_per_project, 1, 200)
        ? la.daily_quota_per_project : d.lifecycle_auto.daily_quota_per_project,
      daily_impact_ratio: isNumIn(la.daily_impact_ratio, 0, 0.2)
        ? la.daily_impact_ratio : d.lifecycle_auto.daily_impact_ratio,
      per_memory_cooldown_h: isIntIn(la.per_memory_cooldown_h, 1, 168)
        ? la.per_memory_cooldown_h : d.lifecycle_auto.per_memory_cooldown_h,
      verify_days: isIntIn(la.verify_days, 1, 90) ? la.verify_days : d.lifecycle_auto.verify_days,
    },
    profile_derive: typeof r.profile_derive === 'boolean' ? r.profile_derive : d.profile_derive,
    profile_inject: typeof r.profile_inject === 'boolean' ? r.profile_inject : d.profile_inject,
  };
}

export interface GrowthConfig {
  weights: DimWeights;
  thresholds: LayerThresholds;
  schedule: ScheduleFlags;
  /**
   * 召回打分权重（批次61 GAP-1）。缺省/非法 → DEFAULT_RECALL_WEIGHTS（= 历史常量），
   * 因此旧账本读出来与改造前逐字一致；只有显式保存过才改变读出排序。
   */
  recall_weights: RecallWeights;
  /**
   * 打分形状（2026-12-05）。缺省/非法 → DEFAULT_SCORE_SHAPE（δ=0.10 / κ=0）。
   * 注意：这不是「旧行为兼容」字段——旧账本读出来会按新形状排序，属有意变更；
   * 回退旧口径需显式写 { gate_delta: 1, rel_exp_boost: 0 }。
   */
  score_shape: ScoreShape;
  /**
   * 反馈回灌策略（批次61 GAP-2）。缺省/非法 → DEFAULT_FEEDBACK_POLICY（enabled:false），
   * 即「reject 只降 confidence」，与改造前逐字一致；只有用户显式启用才改变净化动作。
   */
  feedback_policy: FeedbackPolicy;
  /**
   * 自我进化可配项（M0）。缺省/非法 → DEFAULT_EVOLUTION（mode='suggest'），
   * 页面与调度行为与改造前逐字一致；只有用户显式开启 auto 才会自动采纳参数。
   */
  evolution: EvolutionConfig;
  /**
   * 调度表达式（M0）。缺省/非法 → DEFAULT_SCHEDULE_EXPRS（= SCHEDULE_TASKS.expr），
   * 主进程调度与页面展示共用；改它即改实际执行节奏。
   */
  schedule_exprs: ScheduleExprs;
  /** P2-9-③：模式分流热更块；缺省/非法 → null（回退内核基线），不新立独立快照。 */
  mode_dispatch?: ModeDispatchSnapshot | null;
  /** ECHO-LOOP v2（E0–E6）：回执 / 能力档案 / 回显文风 / 效用投影 / 自动执行层。缺省按 §6.3 默认值。 */
  echo: EchoLoopConfig;
}

const isUnit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

/** 权重合法：五维齐全、各 0–1、和 = 1（±1e-6） */
export function validWeights(v: unknown): v is DimWeights {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  let sum = 0;
  for (const k of DIM_KEYS) {
    if (!isUnit(r[k])) return false;
    sum += r[k] as number;
  }
  return Math.abs(sum - 1) <= 1e-6;
}

/** 召回权重合法：四维齐全、各 0–1、和 = 1（±1e-6）——与五维查重权重同一校验口径，坏块整块回退 */
export function validRecallWeights(v: unknown): v is RecallWeights {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  let sum = 0;
  for (const k of RECALL_KEYS) {
    if (!isUnit(r[k])) return false;
    sum += r[k] as number;
  }
  return Math.abs(sum - 1) <= 1e-6;
}

/** 打分形状合法：两个旋钮都是 0–1 的有限数；缺一个或越界 → 整块回退默认（不按比例修正） */
export function validScoreShape(v: unknown): v is ScoreShape {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return isUnit(r.gate_delta) && isUnit(r.rel_exp_boost);
}

/** 阈值合法：六层齐全、各 0–1、L1→L6 单调不减 */
export function validThresholds(v: unknown): v is LayerThresholds {  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  for (let i = 0; i < LAYERS.length; i++) {
    const cur = r[LAYERS[i]];
    if (!isUnit(cur)) return false;
    if (i > 0 && (cur as number) < (r[LAYERS[i - 1]] as number)) return false;
  }
  return true;
}

/** 调度开关：缺失/非布尔 → 该键取默认；衰减不可停（R5）恒 true */
export function normalizeScheduleFlags(v: unknown): ScheduleFlags {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_SCHEDULE_FLAGS };
  for (const k of SCHEDULE_KEYS) {
    if (k === 'decay') continue;
    if (typeof r[k] === 'boolean') out[k] = r[k] as boolean;
  }
  return out;
}

/** 任意账本/页面输入 → 合法配置；坏块回退默认，绝不“修正”成看似合理的值 */
export function normalizeGrowthConfig(raw: unknown): GrowthConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<GrowthConfig>;
  return {
    weights: validWeights(r.weights) ? { ...r.weights } : { ...DEFAULT_WEIGHTS },
    thresholds: validThresholds(r.thresholds) ? { ...r.thresholds } : { ...DEFAULT_THRESHOLDS },
    schedule: normalizeScheduleFlags(r.schedule),
    recall_weights: validRecallWeights(r.recall_weights) ? { ...r.recall_weights } : { ...DEFAULT_RECALL_WEIGHTS },
    score_shape: validScoreShape(r.score_shape) ? { ...r.score_shape } : { ...DEFAULT_SCORE_SHAPE },
    feedback_policy: normalizeFeedbackPolicy(r.feedback_policy),
    evolution: normalizeEvolutionConfig(r.evolution),
    schedule_exprs: normalizeScheduleExprs(r.schedule_exprs),
    mode_dispatch: normalizeModeDispatch(r.mode_dispatch),
    echo: normalizeEchoLoop(r.echo),
  };
}
