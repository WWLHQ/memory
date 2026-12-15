// P14 自我净化与生长页（REQ-009 6.1/6.2/7.1/7.2/13.3）数据模型
// 权重/阈值/层号类型单一真源在 shared/growthConfig.ts（内核与页面共用，避免两套定义漂移）
import type {
  DimKey, DimWeights, Layer, LayerThresholds, RecallWeights, FeedbackPolicy,
} from '../../shared/growthConfig.ts';
export type { DimKey, DimWeights, Layer, LayerThresholds, RecallWeights, FeedbackPolicy };

/** 判重样本：五维得分 + 目标写入层。null = 内核/账本无该维的可信测量，绝不拿中性值冒充 */
export interface DedupSample {
  id: string;
  label: string;
  dims: Record<DimKey, number | null>;
  target: Layer;
}

/** 短路嫁接流程步骤（6.2） */
export interface ShortCircuitStep {
  /** '新建' 表示全层未命中的终态 */
  layer: Layer | '新建';
  /** 该层查重是否命中 */
  hit: boolean;
  /** 命中后的动作（合并/停止） */
  action?: string;
}

/** 自生长反馈指标（7.1，只读） */
export interface GrowthMetrics {
  hit_rate: number;
  /** 命中率分母：真实 recall / cold_recall 审计条数；0 = 未采样，不能与真实 0% 混用 */
  recall_samples: number;
  /** 命中率分子：真实召回中 hits>0 的条数 */
  recall_hits: number;
  confirmed: number;
  rejected: number;
  low_quality_ratio: number;
  level_stats_L6: number;
  /** 阶段5-F：真实 recall 审计 detail.latency_ms 的平均值；无样本为 0（配 latency_samples 判空） */
  latency_ms: number;
  /** 阶段5-F：真实延迟样本条数；0 = 未采集 / 历史缺字段，UI 显示「—」而非 0ms */
  latency_samples: number;
}

export type OptState = 'triggered' | 'running' | 'idle';

/** 五项自动优化（7.2） */
export interface OptimizationItem {
  key: 'lower_threshold' | 'refine_keyword' | 'accelerate_decay' | 'pre_index' | 'regress_weights';
  title: string;
  condition: string;
  action: string;
  auditName: string;
  state: OptState;
  triggeredBy: string;
}

/** 调度项（13.3） */
export interface ScheduleItem {
  key: 'decay' | 'verdict_reminder' | 'self_growth' | 'archive' | 'sleep';
  label: string;
  cron: string;
  /** 是否允许停用（衰减不可停，R5） */
  required: boolean;
  enabled: boolean;
  /**
   * 批次48 A23.2：账本里真实存在的最近一次 schedule_run 记录（无记录 = null = 未运行）。
   * 全部字段只来自审计，不从 cron 推算「应该运行过」。
   */
  run?: ScheduleRunInfo | null;
}

/** 一次真实调度执行记录（action='schedule_run' 的 detail 投影） */
export interface ScheduleRunInfo {
  task: 'decay' | 'verdict_reminder' | 'self_growth' | 'archive' | 'sleep';
  /** 执行宿主（如 electron-main）；未知记录不冒充 */
  host: string;
  status: 'ok' | 'skipped' | 'error';
  trigger?: string;
  duration_ms: number | null;
  next_due_at: number | null;
  error: string | null;
  result: Record<string, unknown>;
  ts: number;
}

/**
 * 批次48 A23.3：自生长回归的**四种可区分状态**（页面不允许把它们混成「无变化」）：
 *   never_run            未到运行时间（账本无任何回归记录）
 *   insufficient_samples 样本不足（正在积累样本，非故障）
 *   not_adopted          已评估但未达门槛（不改配置）
 *   adopted              已采纳（权重/阈值已写入 growth:v1）
 */
export interface RegressionOutcome {
  kind: 'never_run' | 'insufficient_samples' | 'not_adopted' | 'adopted';
  ts: number | null;
  counts?: { total: number; positives: number; negatives: number; window_days: number };
  reason?: string;
  /** 测试集指标（before/after 都来自审计，缺失不编造） */
  before?: { f1: number; precision: number };
  after?: { f1: number; precision: number };
}

/**
 * 一次真实回归的账本记录（回归评估表逐行呈现）。
 * 全部字段只取真实审计 detail；缺字段保持 undefined，不用 0 / 假值补齐。
 */
export interface RegressionRecord {
  requestId: string;
  ts: number;
  kind: 'insufficient_samples' | 'not_adopted' | 'adopted';
  counts?: { total: number; positives: number; negatives: number; window_days: number };
  before?: { f1: number; precision: number };
  after?: { f1: number; precision: number };
  reason?: string;
  /** true = 已采纳并把新权重/阈值写入 growth:v1 账本；false = 未改动任何配置 */
  applied: boolean;
  /** 采纳时权重前后对照（仅 adopted 分支的审计 detail.before/after 含权重；其余分支不含） */
  weightsBefore?: DimWeights;
  weightsAfter?: DimWeights;
  /** 采纳时六层阈值前后对照 */
  thresholdsBefore?: LayerThresholds;
  thresholdsAfter?: LayerThresholds;
  /** 采纳时写死的回诊计划（M5-4）；无计划 = undefined，不补默认值 */
  rollbackPlan?: {
    due_at: number;
    min_samples: number;
    max_drop: number;
    baseline_test_f1: number;
  };
}

/** 手动触发的真实审计回执（request_id + 动作 + 该动作账本累计条数） */
export interface GrowthReceipt {
  requestId: string;
  action: string;
  total: number;
  at: number;
}

/**
 * Δ 口径：两种来源数值范围不同、不可直接比较，UI/审计需据此分离展示。
 * `none` = **没有任何基线**（从未 weight_tuned 采纳过参数）：
 * 此时不存在「改善量」，页面必须显式说"无基线"，不得把当前命中率当 Δ 显示（2026-11-14 事故）。
 */
export type DeltaMetric = 'f1_gain' | 'hitrate_delta' | 'none';

/** 自生长收益曲线点（7.2 / 13.3） */
export interface DeltaPoint {
  day: string;
  delta: number;
  /** 是否 weight_tuned 触发点（每周日 03:00） */
  is_tuned: boolean;
  /** 口径来源：f1_gain=测试集 F1 提升（判重回归采纳）；hitrate_delta=调权重前后命中率差（手动/历史优化）。未标注时按来源推断。 */
  metric?: DeltaMetric;
}

/**
 * 召回权重建议（页面视图，批次61 GAP-1 补「采纳」闭环）。
 * 只来自 `growth_op` 审计里 event='recall_weight_suggested' 的 payload；
 * 无建议 → null（不猜、不显示 0 冒充「已评估」）。建议本身 `applied:false`，必须用户点采纳才落配置。
 */
export interface RecallSuggestionView {
  at: number;
  /** 建议来源批次（审计 request_id） */
  requestId: string;
  from: RecallWeights;
  to: RecallWeights;
  reason: string;
  /** 窗口内真实召回样本数（<30 不产建议）；审计未带 → undefined，页面写「未记录」 */
  recalls?: number;
}

/**
 * 反馈信号画像（页面视图，批次61 GAP-2 补「可观测」）。
 * 来自最新一条 `gc` 审计的 `detail.signal_summary`（ok=true 时）；无记录 → null。
 */
export interface FeedbackSignalView {
  at: number;
  window_days: number;
  recalls: number;
  // 审计没写的字段保持 undefined，页面写「未记录」，不补 0。
  evidence_thin?: number;
  verdicts?: { confirm: number; reject: number; disputed: number };
  reject_ratio?: number;
  rejected_mem_ids?: number;
}

/** 审计条目（R2 / G6 / 4.3） */
export interface GrowthAuditEntry {
  event: string;
  action: string;
  payload: string;
  at: number;
  /**
   * 账本 request_id（2026-11-14）：原始 payload **禁止上屏**，页面只给「审计 ID + 时间」供回查；
   * 旧式 entry 里没有这个字段 → undefined，页面写「账本未带审计 ID」，不编。
   */
  requestId?: string;
}
