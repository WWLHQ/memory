// 自我净化与生长页（REQ-009 / P14）· 真实数据接真版
// 设计约定（与记忆库管理页一致）：数据真相 = 内核账本（桌面 Electron 下 = 主进程
// FileStorage 持久库；浏览器降级 = 内存态，未写入过即空账本 → 诚实空态，绝不伪造数据）。
// 本页所有展示数字均由 loadRealGrowth() 从真实账本实算（见 useGrowthReal.ts）：
//   · 指标卡 = 真实召回审计 + 真实记忆表
//   · 判重样本 = 真实记忆内容（最近 4 条），五维只填有可信测量的维度（缺的显示「未测量」）
//   · 24h 统计 = 真实 merge / filtered 审计条数
//   · Δ 曲线 = 真实 weight_tuned / growth_op 审计事件（无记录则空态）
//   · 调度 / 权重 / 阈值 = 真实配置（非演示数据）
import { useEffect, useMemo, useRef, useState } from 'react';
import { uiLog } from '../shared/actionLog.ts';
import type {
  DeltaMetric, DeltaPoint, DimKey, DimWeights, GrowthAuditEntry, GrowthMetrics, GrowthReceipt,
  Layer, LayerThresholds, ScheduleItem,
} from './types.ts';
import type { RealGrowth } from './useGrowthReal.ts';
import {
  DEFAULT_SCHEDULE, DEFAULT_THRESHOLDS, DEFAULT_WEIGHTS,
} from './spec.ts';
import {
  evaluateOptimizations, growthDelta,
  shortCircuitPath, validateSchedule, validateThresholds, validateWeights,
} from './logic.ts';
import {
  coreGrowthAudit, coreLoadGrowthConfig, coreRunEvolution, coreRunGrowthRegression, coreSaveGrowthConfig,
} from './coreGrowth.ts';
import {
  DEFAULT_EVOLUTION, DEFAULT_FEEDBACK_POLICY, DEFAULT_RECALL_WEIGHTS,
  DEFAULT_SCHEDULE_EXPRS, DEFAULT_SCHEDULE_FLAGS, RECALL_KEYS,
  type EvolutionConfig, type FeedbackPolicy, type RecallWeights,
  type ScheduleExprs, type ScheduleFlags,
} from '../../shared/growthConfig.ts';
import { useGrowthMirror } from './useGrowthMirror.ts';
import { newRequestId } from '../kernel.ts';
import { hostCapability } from '../../desktop/hostBridge.ts';
import { loadRealGrowthData } from './useGrowthReal.ts';
import { summarizeAgentUsage, type AgentUsageSummary } from '../../core/memagent/agentUsage.ts';
import { DedupCard, DevTunePanel, ShortCircuitFlow } from './DedupCards.tsx';
import {
  AgentUsageCard, DeltaPanel, FeedbackLoopCard, GrowthCards, OptimizationList, RecallWeightCard,
  RegressionTable, ScheduleTimeline, EvolutionEffectCard,
} from './GrowthPanels.tsx';
import { EvolutionSettingsCard } from './EvolutionSettingsCard.tsx';
import { EvolutionTimelineCard } from './EvolutionTimelineCard.tsx';
import { GrowthAuditTable, RedlineCard, RollbackPlanCard, RunConstraintsCard, ThresholdCard } from './GrowthExtraCards.tsx';
import { activityRows } from './growthActivity.ts';
import { useToast } from './useToast.tsx';
import { useHostTheme } from '../shared/hostTheme.ts';
import '../shared/afPage.css';
import '../shared/p7Growth.css';
import '../shared/p7Compat.css';

const EMPTY_METRICS: GrowthMetrics = {
  hit_rate: 0, recall_samples: 0, recall_hits: 0, confirmed: 0, rejected: 0,
  low_quality_ratio: 0, level_stats_L6: 0, latency_ms: 0, latency_samples: 0,
};

const EVOLUTION_MODE_LABEL: Record<EvolutionConfig['mode'], string> = {
  off: '关闭', suggest: '只出建议', auto: '自动采纳',
};

const TAB_LABELS = ['概览', '净化判重', '生长效果', '进化回诊', '调度策略', '使用审计'] as const;

const EVOLUTION_DECISION_LABEL: Record<string, string> = {
  adopted: '已采纳', rejected: '未采纳', insufficient: '样本不足', guarded: '护栏拦截', suggested: '已出建议',
};
const ROLLBACK_STATUS_LABEL: Record<string, string> = {
  none: '无需回诊', not_due: '未到期', insufficient: '样本不足', ok: '正常', rolled_back: '已回滚', skipped: '已跳过',
};

/**
 * 把底层异常还原成可读原因。进化轮属于「必须能自我诊断」的链路：
 * 只写「内核暂不可达」会把真因（如 2026-11-14 的 request_id 非法）永久吞掉。
 */
const errText = (e: unknown): string => String((e as Error)?.message ?? e);

/** 回归四态 → 人话（与 RegressionTable / DeltaPanel 同一份真实审计口径） */
const REGRESSION_LABEL: Record<string, string> = {
  never_run: '未到运行时间',
  insufficient_samples: '样本不足（积累中）',
  not_adopted: '已评估未达门槛',
  adopted: '已采纳',
};

export function GrowthPage() {
  useHostTheme();
  const [weights, setWeights] = useState<DimWeights>({ ...DEFAULT_WEIGHTS });
  const [thresholds, setThresholds] = useState<LayerThresholds>({ ...DEFAULT_THRESHOLDS });
  // 批次61 GAP-1/GAP-2：召回权重与反馈策略也从 growth:v1 读写（默认值 = 历史常量 / 策略关闭）
  const [recallWeights, setRecallWeights] = useState<RecallWeights>({ ...DEFAULT_RECALL_WEIGHTS });
  const [feedbackPolicy, setFeedbackPolicy] = useState<FeedbackPolicy>({ ...DEFAULT_FEEDBACK_POLICY });
  // M0-5：自生长进化配置 + 调度频率表达式（与判重配置独立读写，避免被「改判重」顺手重置）
  const [evolution, setEvolution] = useState<EvolutionConfig>({ ...DEFAULT_EVOLUTION });
  const [scheduleExprs, setScheduleExprs] = useState<ScheduleExprs>({ ...DEFAULT_SCHEDULE_EXPRS });
  const [devMode, setDevMode] = useState(false);
  // 结构照定稿：6 个页签（概览 / 净化判重 / 生长效果 / 进化回诊 / 调度策略 / 使用审计），只渲染当前页签
  const [tab, setTab] = useState(0);
  const [schedule, setSchedule] = useState<ScheduleItem[]>([]);
  const [audit, setAudit] = useState<GrowthAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  // 「打不开」多半是账本大、读取久：超过 12 秒给出明确进度话术与手动重读，而不是一片空白
  const [slowLoad, setSlowLoad] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [real, setReal] = useState<RealGrowth | null>(null);
  const [receipt, setReceipt] = useState<GrowthReceipt | null>(null);
  const [sampleIdx, setSampleIdx] = useState(0);
  // M5-2：手动跑一轮进化的运行态与真实回执文案
  const [evoRunning, setEvoRunning] = useState(false);
  const [evoReceipt, setEvoReceipt] = useState<string | null>(null);
  // 2026-12-10：手动触发的运行态与卡内常驻结果（不依赖 2.2s 的 toast）
  const [manualRunning, setManualRunning] = useState(false);
  const [manualNote, setManualNote] = useState<string | null>(null);
  const { node: toast, show } = useToast();
  const reportMirror = useGrowthMirror();

  // 深链：?tab=0..5 与设计稿 6 页签一一对应；无参数 = 概览
  useEffect(() => {
    const t = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('tab') : null;
    const n = t === null ? NaN : Number(t);
    if (Number.isInteger(n) && n >= 0 && n <= 5) setTab(n);
  }, []);

  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
  }, []);

  /** 场景卡动作：切页签并滚到真实面板（按钮本身只做导航，不改任何业务状态） */
  const jumpTo = (index: number, testid: string) => {
    setTab(index);
    if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current = setTimeout(() => {
      jumpTimerRef.current = null;
      const el = document.querySelector(`[data-testid="${testid}"]`);
      if (el && typeof (el as HTMLElement).scrollIntoView === 'function') {
        (el as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 60);
  };

  // 挂载：加载真实账本（记忆表 + 全量审计 + growth_op 历史）+ 已保存的生长配置（权重/阈值/调度）
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        setLoadError(null);
        const [r, cfg] = await Promise.all([loadRealGrowthData(), coreLoadGrowthConfig()]);
        if (!alive) return;
        setReal(r);
        setAudit(r.growthAudit.slice().reverse());
        setWeights(cfg.weights);
        setThresholds(cfg.thresholds);
        setRecallWeights(cfg.recall_weights);
        setFeedbackPolicy(cfg.feedback_policy);
        setEvolution(cfg.evolution);
        setScheduleExprs(cfg.schedule_exprs);
        setSchedule(DEFAULT_SCHEDULE.map((s) => ({
          ...s,
          enabled: s.key === 'decay' ? true : cfg.schedule[s.key],
          run: r.scheduleRuns[s.key] ?? null,
        })));
      } catch (e) {
        // 读取失败 ≠ 空账本：保留错误态，禁止用 0 条冒充“账本为空”
        if (alive) setLoadError(errText(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!loading) { setSlowLoad(false); return; }
    const t = setTimeout(() => setSlowLoad(true), 12000);
    return () => clearTimeout(t);
  }, [loading]);

  const metrics = useMemo<GrowthMetrics>(() => real?.metrics ?? EMPTY_METRICS, [real]);
  // GAP-3：未加载/空账本时给一份「全空」画像 —— 卡片据此显示「暂无数据」，而不是 0
  const agentUsage = useMemo<AgentUsageSummary>(
    () => real?.agentUsage ?? summarizeAgentUsage([], Date.now(), 7),
    [real],
  );
  const dedupStats = real?.dedupStats ?? { short_circuit_hits: 0, merged: 0, avg_cost_ms: 0, avg_cost_samples: 0 };
  const samples = real?.samples ?? [];
  const series: DeltaPoint[] = real?.deltaSeries ?? [];
  const empty = real ? !real.available : true;

  // ── 摘要 / 场景卡的真实读数（全部由 real + growth:v1 派生；取不到就写未采样） ──
  const regressionKind = real?.regression.kind ?? 'never_run';
  const regressionText = REGRESSION_LABEL[regressionKind] ?? regressionKind;
  const enabledSchedules = schedule.filter((s) => s.enabled).length;
  // 0% 是真实读数；只有 recall_samples=0 才写“未采样”
  const hitRateText = metrics.recall_samples > 0 ? `${(metrics.hit_rate * 100).toFixed(1)}%` : '未采样';
  const dedupCostText = dedupStats.avg_cost_samples > 0 ? `${Math.round(dedupStats.avg_cost_ms)}ms` : '未采样';
  const lastAudit = audit[0] ?? null;
  const regressionRecords = real?.regressionRecords ?? [];
  const lastRegression = regressionRecords[0];
  const rollbackRecord = regressionRecords.find((r) => r.rollbackPlan);
  const modeText = EVOLUTION_MODE_LABEL[evolution.mode];
  const suggestionApplied = real?.recallSuggestion
    ? RECALL_KEYS.every((k) => Math.abs(recallWeights[k] - real.recallSuggestion!.to[k]) < 1e-9)
    : false;
  const pendingRecall = real?.recallSuggestion && !suggestionApplied ? 1 : 0;
  const pendingFeedback = feedbackPolicy.enabled ? 0 : 1;
  const sampleTotal = real?.regression.counts?.total ?? null;
  const sampleNeed = sampleTotal !== null ? Math.max(0, evolution.min_samples.dedup_total - sampleTotal) : null;
  const pendingSamples = sampleNeed !== null && sampleNeed > 0 ? 1 : 0;
  const pendingTotal = pendingRecall + pendingFeedback + pendingSamples;
  const activity = useMemo(
    // Q-01：`regressionRecords` 是 `real?.regressionRecords ?? []` 的每渲染新数组，
    // 放进依赖会让 memo 每帧失效；体内直接内联 ?? []，依赖放 real 里的稳定引用
    () => activityRows(audit, real?.regressionRecords ?? [], real?.evolutionTimeline ?? [], schedule),
    [audit, real?.regressionRecords, real?.evolutionTimeline, schedule],
  );

  /** 重新读真实账本 + growth:v1（只读刷新，不写审计、不改配置） */
  async function reloadAll() {
    try {
      setLoadError(null);
      const [fresh, cfg] = await Promise.all([loadRealGrowthData(), coreLoadGrowthConfig()]);
      setReal(fresh);
      setAudit(fresh.growthAudit.slice().reverse());
      setWeights(cfg.weights);
      setThresholds(cfg.thresholds);
      setRecallWeights(cfg.recall_weights);
      setFeedbackPolicy(cfg.feedback_policy);
      setEvolution(cfg.evolution);
      setScheduleExprs(cfg.schedule_exprs);
      show(`已重新读取真实账本：记忆 ${fresh.memCount} 条 / 审计 ${fresh.auditCount} 条`);
    } catch (e) {
      setLoadError(errText(e));
      show(`刷新失败：${errText(e)}`);
    }
  }

  const sample = samples.length > 0 ? samples[sampleIdx % samples.length] : null;
  const opts = useMemo(() => evaluateOptimizations(metrics), [metrics]);
  const steps = useMemo(
    () => (sample ? shortCircuitPath(sample, weights, thresholds) : []),
    [sample, weights, thresholds],
  );
  // R3：Δ 取自真实反馈；历史 weight_tuned 必须真有 delta_before 才可算差，否则按“无基线”。
  const lastTuned = audit.filter((a) => a.event === 'weight_tuned').slice(0, 1)[0];
  const deltaBefore = lastTuned ? extractDeltaBefore(lastTuned) : null;
  const adopted = regressionRecords.find((r) => r.kind === 'adopted' && r.before && r.after);
  // 已评估但未采纳：账本里仍有真实测试集 F1（before/after），属于「有基线、无改善」。
  // 2026-12-06 用户问「自生长基线 F1 怎么没有」——旧口径只认 adopted，把这些真实基线全藏掉了。
  const lastEval = regressionRecords.find((r) => r.kind === 'not_adopted' && r.before);
  const evalCount = regressionRecords.filter((r) => r.kind === 'not_adopted').length;
  const hasF1Baseline = Boolean(adopted?.before && adopted.after);
  const deltaMetric: DeltaMetric = hasF1Baseline ? 'f1_gain'
    : lastTuned && deltaBefore !== null ? 'hitrate_delta' : 'none';
  const delta = useMemo(() => {
    if (adopted?.before && adopted.after) {
      return Math.round((adopted.after.f1 - adopted.before.f1) * 1000) / 1000;
    }
    if (!lastTuned || deltaBefore === null) return 0;
    return growthDelta(deltaBefore, metrics.hit_rate);
  }, [adopted, lastTuned, deltaBefore, metrics.hit_rate]);
  const deltaBig = deltaMetric === 'none' ? '无基线'
    : `${delta > 0 ? '+' : delta < 0 ? '-' : ''}${Math.abs(delta).toFixed(3)}`;
  const deltaDesc = adopted?.before && adopted.after
    ? `F1 ${adopted.before.f1.toFixed(3)} → ${adopted.after.f1.toFixed(3)}`
    : deltaMetric === 'hitrate_delta' ? '命中率差'
      : '尚未调参';
  const deltaSrc = adopted?.ts ? `${new Date(adopted.ts).toLocaleDateString('zh-CN')} 已采纳` : '无对比基线';
  /** 2026-12-06（用户：F1 要真正出现 Δ）：未采纳的回归同样有真实 after.f1，
      Δ = 本次评估的前后差（配置未改动，所以卡片注明「未采纳」，不冒充已生效收益）。 */
  const evalDelta = lastEval?.before && lastEval?.after
    ? Math.round((lastEval.after.f1 - lastEval.before.f1) * 1000) / 1000
    : null;
  const hasEvalDelta = evalDelta !== null;
  const gainBig = deltaMetric === 'none' && !hasEvalDelta ? '无基线' : deltaBig;
  const gainDeltaBig = hasEvalDelta && deltaMetric === 'none'
    ? `${evalDelta! > 0 ? '+' : evalDelta! < 0 ? '-' : ''}${Math.abs(evalDelta!).toFixed(3)}`
    : gainBig;
  const gainDesc = deltaMetric === 'none' && hasEvalDelta
    ? `F1 ${lastEval!.before!.f1.toFixed(3)} → ${lastEval!.after!.f1.toFixed(3)}`
    : deltaDesc;
  const gainSrc = deltaMetric === 'none' && hasEvalDelta
    ? `${new Date(lastEval!.ts).toLocaleDateString('zh-CN')} 未采纳`
    : deltaSrc;

  const wCheck = validateWeights(weights);
  const tCheck = validateThresholds(thresholds);
  const sCheck = validateSchedule(schedule);

  function handleResample() {
    if (samples.length > 1) setSampleIdx((i) => (i + 1) % samples.length);
  }

  function patchWeights(k: DimKey, v: number) {
    setWeights((w) => ({ ...w, [k]: v }));
  }
  function patchThresholds(l: Layer, v: number) {
    setThresholds((t) => ({ ...t, [l]: v }));
  }

  /** 调度项 → 内核开关（衰减恒开，R5） */
  function flagsOf(items: ScheduleItem[]): ScheduleFlags {
    const out = { ...DEFAULT_SCHEDULE_FLAGS, decay: true };
    for (const s of items) if (s.key !== 'decay') out[s.key] = s.enabled;
    return out;
  }

  async function handleSaveConfig() {
    const bad = !wCheck.ok ? wCheck.msg : !tCheck.ok ? tCheck.msg : !sCheck.ok ? sCheck.msg : null;
    if (bad) { show(bad); return; }
    const requestId = newRequestId('req');
    try {
      await coreSaveGrowthConfig({ weights, thresholds, schedule: flagsOf(schedule) }, requestId);
      show('判重参数已保存到本机配置（已写审计）· 下次写入即按新配置查重');
    } catch {
      show('保存失败：内核暂不可达');
    }
  }

  /**
   * 批次61 GAP-1：采纳召回权重建议 —— 用户显式确认后才写 growth:v1.recall_weights。
   * 其余配置（判重五维 / 阈值 / 调度 / 反馈策略）一并带上现值，避免被页面旧状态覆盖。
   */
  async function handleApplyRecallWeights(to: RecallWeights) {
    const requestId = newRequestId('req');
    const at = Date.now();
    try {
      await coreSaveGrowthConfig(
        { weights, thresholds, schedule: flagsOf(schedule), recall_weights: to },
        requestId,
      );
      const entry: GrowthAuditEntry = {
        event: 'recall_weight_applied', action: 'apply_recall_weights',
        payload: JSON.stringify({ from: recallWeights, to, at }), at,
      };
      await coreGrowthAudit(entry, requestId);
      reportMirror('recall_weight_applied', requestId, entry);
      const [fresh, cfg] = await Promise.all([loadRealGrowthData(), coreLoadGrowthConfig()]);
      setReal(fresh);
      setRecallWeights(cfg.recall_weights);
      setAudit(fresh.growthAudit.slice().reverse());
      show('已采纳召回权重建议：已保存到本机配置，下次召回按新权重做细微调序（相关性仍主导排序）');
    } catch {
      show('采纳失败：内核暂不可达');
    }
  }

  /**
   * 批次61 GAP-2：保存反馈策略（含启用开关）—— 写 growth:v1.feedback_policy。
   * 关闭 = 与改造前逐字一致；开启后 coreFeedback 才按窗口/阈值触发降档。
   */
  async function handleSaveFeedbackPolicy(next: FeedbackPolicy) {
    const requestId = newRequestId('req');
    const at = Date.now();
    try {
      await coreSaveGrowthConfig(
        { weights, thresholds, schedule: flagsOf(schedule), feedback_policy: next },
        requestId,
      );
      const entry: GrowthAuditEntry = {
        event: 'feedback_policy_changed',
        action: next.enabled ? 'enable_feedback_downgrade' : 'disable_feedback_downgrade',
        payload: JSON.stringify(next), at,
      };
      await coreGrowthAudit(entry, requestId);
      reportMirror('feedback_policy_changed', requestId, entry);
      setFeedbackPolicy(next);
      show(`反馈策略已${next.enabled ? '启用' : '停用'}：已保存到本机配置`);
    } catch {
      show('反馈策略保存失败：内核暂不可达');
    }
  }

  async function handleManualTrigger() {
    // 手动触发 = 跑**真实**回归（与主进程 cron 同一核心算法）；
    // 三种结果由 core 落审计，页面只转述真实结论，不再手写 weight_tuned。
    // 2026-12-10：点击后立刻在卡内给「运行中」与结果（toast 只活 2.2 秒，长任务看着像没反应）。
    if (manualRunning) return;
    setManualRunning(true);
    setManualNote('正在跑真实回归评估…（样本多时需要几秒，请稍等）');
    try {
      const { result: r, receipt: rc } = await coreRunGrowthRegression();
      setReceipt(rc);
      const msg = r.status === 'insufficient_samples'
        ? `样本不足（累计 ${r.counts.total} 条 / 负例 ${r.counts.negatives} 条）· 正在积累样本，非故障`
        : r.status === 'not_adopted'
          ? `已评估未达门槛（${r.reason}）· 未改动权重/阈值`
          : `已采纳：测试集 F1 ${r.before.test.f1} → ${r.after.test.f1}（F1 升 ≥0.02 且 precision 降 ≤0.05）`;
      setManualNote(msg);
      show(msg);
      // 真实重载：曲线/指标/权重/阈值全部来自账本，不手工拼点
      const [fresh, cfg] = await Promise.all([loadRealGrowthData(), coreLoadGrowthConfig()]);
      setReal(fresh);
      setWeights(cfg.weights);
      setThresholds(cfg.thresholds);
      setAudit(fresh.growthAudit.slice().reverse());
    } catch (e) {
      // 2026-12-10：区分「权限被拒」与「真的连不上」，不再一律说成内核不可达
      const raw = String((e as Error)?.message ?? e);
      uiLog('growth', 'manual-trigger:error', { error: raw });
      const denied = /E_AUTH|无权限|仅管理员|只有管理员|denied|forbidden/i.test(raw);
      const msg = denied
        ? '这次操作需要管理员权限：净化生长会写系统审计与配置，请换管理员账号再试'
        : `触发失败：${raw.slice(0, 120)}`;
      setManualNote(msg);
      show(msg);
    } finally {
      setManualRunning(false);
    }
  }

  async function handleToggle(key: ScheduleItem['key']) {
    const next = schedule.map((s) => (s.key === key ? { ...s, enabled: !s.enabled } : s));
    const check = validateSchedule(next);
    if (!check.ok) {
      show(check.msg);
      return;
    }
    const entry: GrowthAuditEntry = {
      event: 'schedule_changed', action: `toggle_${key}`,
      payload: JSON.stringify({ key, enabled: next.find((s) => s.key === key)?.enabled }),
      at: Date.now(),
    };
    const requestId = newRequestId('req');
    try {
      // 先落配置（内核下次写入即生效），再落审计；两步都成功才改页面状态
      await coreSaveGrowthConfig({ weights, thresholds, schedule: flagsOf(next) }, newRequestId('req'));
      await coreGrowthAudit(entry, requestId);
      reportMirror('schedule_changed', requestId, entry);
      setSchedule(next);
      show(`调度已更新：${key} ${next.find((s) => s.key === key)?.enabled ? '启用' : '停用'}（真实审计 schedule_changed）`);
    } catch {
      show('调度更新失败：内核暂不可达');
    }
  }

  /**
   * M0-5：保存自生长进化设置（mode / 窗口 / 最小样本 / 回滚 / 护栏 / 调度频率表达式）。
   * 只改这两块的保存不得重置判重权重/阈值/调度开关/召回权重/反馈策略（coreSaveGrowthConfig 继承账本现值）；
   * 写入真审计 evolution_settings_changed，重进页面不丢历史。
   */
  async function handleSaveEvolution(nextEvolution: EvolutionConfig, nextExprs: ScheduleExprs) {
    const requestId = newRequestId('req');
    const at = Date.now();
    try {
      await coreSaveGrowthConfig(
        { weights, thresholds, schedule: flagsOf(schedule), evolution: nextEvolution, schedule_exprs: nextExprs },
        requestId,
      );
      const entry: GrowthAuditEntry = {
        event: 'evolution_settings_changed', action: 'save_evolution_settings',
        payload: JSON.stringify({ evolution: nextEvolution, schedule_exprs: nextExprs }), at,
      };
      await coreGrowthAudit(entry, requestId);
      reportMirror('evolution_settings_changed', requestId, entry);
      const [fresh, cfg] = await Promise.all([loadRealGrowthData(), coreLoadGrowthConfig()]);
      setReal(fresh);
      setEvolution(cfg.evolution);
      setScheduleExprs(cfg.schedule_exprs);
      setAudit(fresh.growthAudit.slice().reverse());
      show('自生长进化设置已保存（已写审计）');
    } catch {
      show('进化设置保存失败：内核暂不可达');
    }
  }

  /**
   * M5-2：手动跑一轮进化（与每周日 03:00 cron 同一套函数：进化轮 + 回诊）。
   * 回执只说真实结果：mode=off → 零审计；无样本 → 明确「还需 N 次」；有采纳/回滚 → 报真实状态。
   */
  async function handleRunEvolution() {
    setEvoRunning(true);
    setEvoReceipt(null);
    try {
      const r = await coreRunEvolution({ force: true });
      if (r.mode === 'off') {
        const msg = '进化已关闭：本轮没有运行，也没有写任何审计';
        setEvoReceipt(msg);
        show(msg);
        return;
      }
      const recall = r.round.decisions.find((d) => d.family === 'recall_weights');
      const parts: string[] = [`本轮新增 ${r.added} 条生长审计`];
      if (recall) parts.push(`召回权重：${EVOLUTION_DECISION_LABEL[recall.status] ?? recall.status}（${recall.reason}）`);
      parts.push(`回诊：${ROLLBACK_STATUS_LABEL[r.rollback.status] ?? r.rollback.status}`);
      const msg = parts.join(' · ');
      setEvoReceipt(msg);
      show(msg);
      // 真实重载：时间线/漂移/审计全部来自账本，不手工拼点
      const [fresh, cfg] = await Promise.all([loadRealGrowthData(), coreLoadGrowthConfig()]);
      setReal(fresh);
      setRecallWeights(cfg.recall_weights);
      setAudit(fresh.growthAudit.slice().reverse());
    } catch (e) {
      // 报真因：本轮已在 core 内做过审计形状自检，异常文本本身就是可执行的排查线索。
      const msg = `手动进化触发失败：${errText(e)}`;
      setEvoReceipt(msg);
      show(msg);
    } finally {
      setEvoRunning(false);
    }
  }

  // 旧账本条目可能缺 at（只有 event）：无效时间一律说「时间未记录」，不许印 NaN
  function fmtWhen(ts: number | null | undefined): string {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return '时间未记录';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '时间未记录';
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  if (loading) {
    return (
      <div className="p7-page growth7-page" data-testid="growth-page">
        <div>
          <div className="card">
            <div className="empty">
              正在读取真实账本…{slowLoad ? '（记忆库较大时会更久，仍在读取，请稍等）' : ''}
            </div>
            {slowLoad && (
              <button className="btn sm" data-testid="growth-slow-retry" onClick={() => void reloadAll()}>重新读取</button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="p7-page growth7-page" data-testid="growth-page">
        <div>
          <div className="card" data-testid="growth-load-error">
            <div className="card-hd"><h2>账本读取失败</h2><span className="badge bad">不可用</span></div>
            <div className="empty">这不是“账本为空”。错误：{loadError}</div>
            <button className="btn primary sm" data-testid="growth-retry" onClick={() => void reloadAll()}>重试读取</button>
          </div>
        </div>
      </div>
    );
  }

  const rollbackPlan = rollbackRecord?.rollbackPlan;
  const regressionCounts = real?.regression.counts;
  const regressionSub = regressionCounts
    ? `${regressionCounts.total} 条 · 负例 ${regressionCounts.negatives}`
    : '尚无样本计数';
  const auditSub = lastAudit ? `最近 ${fmtWhen(lastAudit.at)}` : '账本暂无动作';
  const pendingText = [
    pendingRecall ? '召回建议' : '',
    pendingFeedback ? '反馈策略' : '',
    pendingSamples ? '判重样本' : '',
  ].filter(Boolean).join(' · ') || '无';

  return (
    <div className="p7-page growth7-page" data-testid="growth-page">
      <div>
        <div className="page-head">
          <div>
            <h1>净化生长</h1>
            <div className="page-sub">
              <span className="dot" style={{ background: empty ? 'var(--dim)' : 'var(--ok)' }} />
              <span>{empty ? '账本为空' : '账本已连接'}</span>
              <span className="sep" />
              <span>记忆 <b>{real?.memCount ?? 0}</b></span>
              <span className="sep" />
              <span>审计 <b>{real?.auditCount ?? 0}</b></span>
              <span className="sep" />
              <span>净化判重 <b>{dedupStats.short_circuit_hits + dedupStats.merged}</b> 次/24h</span>
            </div>
          </div>
          <div className="ph-actions">
            <span className="badge plain" data-testid="growth-schedule-summary">调度 {enabledSchedules}/{schedule.length}</span>
            <button className="btn sm" data-testid="growth-refresh" onClick={() => void reloadAll()}>刷新</button>
            <label className="devctl">
              <input type="checkbox" data-testid="dev-mode" checked={devMode} onChange={(e) => setDevMode(e.target.checked)} />
              <span className="label">开发者模式</span>
            </label>
          </div>
        </div>

        {devMode && (!wCheck.ok || !tCheck.ok) && (
          <div className="card" data-testid="tune-errors">
            {!wCheck.ok && <div>R1 五维权重不合法：{wCheck.msg}</div>}
            {!tCheck.ok && <div>R2 阈值不合法：{tCheck.msg}</div>}
          </div>
        )}

        <div className="tabs" role="tablist">
          {TAB_LABELS.map((label, i) => (
            <button
              key={label} role="tab" aria-selected={tab === i}
              data-testid={`gtab-${i}`} className={`tab${tab === i ? ' active' : ''}`}
              onClick={() => jumpTo(i, `growth-panel-${i}`)}
            >
              {label}
              {i === 3 && pendingTotal > 0 && <span className="num">{pendingTotal}</span>}
            </button>
          ))}
        </div>

        <div className="panel show" data-testid={`growth-panel-${tab}`}>
          {tab === 0 && (
            <>
              <div className="gains">
                <div className="gain" data-testid="growth-gain-hit">
                  <h3>检索命中率</h3>
                  <div className={`big${metrics.recall_samples > 0 ? '' : ' ink'}`}>{hitRateText}</div>
                  <div className="desc">命中 {metrics.recall_hits} · 未命中 {Math.max(0, metrics.recall_samples - metrics.recall_hits)}</div>
                  <div className="src">召回审计 · {metrics.recall_samples} 次</div>
                </div>
                <div className="gain" data-testid="growth-gain-dedup">
                  <h3>净化判重</h3>
                  <div className="big">{dedupStats.short_circuit_hits + dedupStats.merged}<span className="unit"> 次</span></div>
                  <div className="desc">拦截 {dedupStats.short_circuit_hits} · 嫁接 {dedupStats.merged}</div>
                  <div className="src">24h 写入审计</div>
                </div>
                <div className="gain" data-testid="growth-gain-delta">
                  <h3>自生长 F1</h3>
                  <div className={`big ${deltaMetric === 'none' && !hasEvalDelta ? 'ink' : ''}`}>{gainDeltaBig}</div>
                  <div className="desc">{gainDesc}</div>
                  <div className="src">{gainSrc}</div>
                </div>
                <div className="gain" data-testid="growth-gain-pending">
                  <h3>待处理</h3>
                  <div className={`big ${pendingTotal > 0 ? 'warn' : ''}`}>{pendingTotal}<span className="unit"> 项</span></div>
                  <div className="desc">{pendingText}</div>
                  <div className="src">需要人工确认</div>
                </div>
              </div>

              <div className="dash-grid">
                <div className="card" data-testid="growth-run-status">
                  <div className="card-hd"><h2>运行状态</h2><span className="badge plain">实时</span><span className="right">账本派生</span></div>
                  <div className="status">
                    <span className="nm">判重样本</span><span className="vv">{samples.length} / 4</span>
                    <span className="sub">最近真实记忆</span>
                    <span className="act"><span className={`badge ${samples.length > 0 ? 'ok' : 'plain'}`}>{samples.length > 0 ? '可判重' : '未采样'}</span></span>
                  </div>
                  <div className="status">
                    <span className="nm">最近回归</span><span className="vv">{regressionText}</span>
                    <span className="sub">{regressionSub}</span>
                    <span className="act"><span className="badge plain">{lastRegression ? fmtWhen(lastRegression.ts) : '无记录'}</span></span>
                  </div>
                  <div className="status">
                    <span className="nm">进化模式</span><span className="vv">{modeText}</span>
                    <span className="sub">默认自动采纳，过门槛与护栏才写；可切回只出建议</span>
                    <span className="act"><span className={`badge ${evolution.mode === 'auto' ? 'warn' : 'plain'}`}>{evolution.mode === 'auto' ? '默认·自动' : evolution.mode === 'off' ? '停用' : '只出建议'}</span></span>
                  </div>
                  <div className="status">
                    <span className="nm">调度</span><span className="vv">{enabledSchedules} / {schedule.length}</span>
                    <span className="sub">每日 02:00 衰减保留</span>
                    <span className="act"><span className={`badge ${sCheck.ok ? 'ok' : 'bad'}`}>{sCheck.ok ? '正常' : '待修正'}</span></span>
                  </div>
                  <div className="status">
                    <span className="nm">回诊计划</span><span className="vv">{rollbackPlan ? fmtWhen(rollbackPlan.due_at) : '未安排'}</span>
                    <span className="sub">{rollbackPlan ? `最少 ${rollbackPlan.min_samples} 条样本` : '采纳后生成'}</span>
                    <span className="act"><span className="badge plain">{rollbackPlan ? '待到期' : '无计划'}</span></span>
                  </div>
                  <div className="status">
                    <span className="nm">成长审计</span><span className="vv">{audit.length}</span>
                    <span className="sub">{auditSub}</span>
                    <span className="act"><span className="badge plain">{audit.length > 0 ? '可回查' : '无记录'}</span></span>
                  </div>
                </div>

                <div className="card" data-testid="growth-next-steps">
                  <div className="card-hd"><h2>下一步</h2><span className="count">{pendingTotal}</span><span className="right">按影响排序</span></div>
                  {pendingTotal === 0 ? (
                    <div className="empty">暂无待处理项。</div>
                  ) : (
                    <>
                      {pendingRecall > 0 && (
                        <div className="todo">
                          <span className="t">采纳召回权重建议</span>
                          <span className="m">当前命中率 {hitRateText} · 建议未落地</span>
                          <span className="r"><button className="btn sm" data-testid="todo-recall" onClick={() => jumpTo(2, 'recall-weight-card')}>去处理</button></span>
                        </div>
                      )}
                      {pendingFeedback > 0 && (
                        <div className="todo">
                          <span className="t">启用反馈回灌策略</span>
                          <span className="m">默认关闭，拒绝暂不降档</span>
                          <span className="r"><button className="btn sm" data-testid="todo-feedback" onClick={() => jumpTo(2, 'feedback-loop-card')}>去处理</button></span>
                        </div>
                      )}
                      {pendingSamples > 0 && (
                        <div className="todo">
                          <span className="t">继续积累判重样本</span>
                          <span className="m">还差 {sampleNeed} 条达最小样本</span>
                          <span className="r"><button className="btn sm" data-testid="todo-samples" onClick={() => jumpTo(3, 'regression-table')}>查看回归</button></span>
                        </div>
                      )}
                    </>
                  )}
                  <div className="badges">
                    <button className="btn sm" data-testid="growth-jump-dedup" onClick={() => jumpTo(1, 'dedup-card')}>净化判重</button>
                    <button className="btn sm" data-testid="growth-jump-effect" onClick={() => jumpTo(2, 'growth-cards')}>生长效果</button>
                    <button className="btn sm" data-testid="growth-jump-schedule" onClick={() => jumpTo(4, 'schedule-timeline')}>调度策略</button>
                  </div>
                </div>
              </div>

              <div className="card" data-testid="growth-recent-actions">
                <div className="card-hd"><h2>最近动作</h2><span className="count">{activity.length}</span><span className="right">真实审计</span></div>
                {activity.length === 0 ? (
                  <div className="empty">账本暂无动作。</div>
                ) : (
                  <table className="ltable">
                    <thead><tr><th>时间</th><th>动作</th><th>审结</th><th>目标</th></tr></thead>
                    <tbody>
                      {activity.slice(0, 5).map((r) => (
                        <tr key={r.id}>
                          <td>{fmtWhen(r.ts)}</td><td className="name">{r.title}</td>
                          <td>{r.result}</td><td className="mono">{r.target}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}

          {tab === 1 && (
            <>
              <div className="card" data-testid="growth-24h">
                <div className="card-hd">
                  <h2>24h 净化判重</h2><span className="badge plain">真实审计</span>
                  <span className="right"><button className="btn sm" data-testid="growth-refresh-dedup" onClick={() => void reloadAll()}>刷新</button></span>
                </div>
                <div className="strip">
                  <div className="s"><label>拦截</label><b>{dedupStats.short_circuit_hits}<em>次</em></b><small>写入审计</small></div>
                  <div className="s"><label>嫁接</label><b>{dedupStats.merged}<em>次</em></b><small>嫁接审计</small></div>
                  <div className="s"><label>平均查重</label><b>{dedupCostText}</b><small>{dedupStats.avg_cost_samples > 0 ? `${dedupStats.avg_cost_samples} 条采样` : '账本未采样'}</small></div>
                  <div className="s"><label>判重样本</label><b>{sampleTotal === null ? '未记录' : sampleTotal}</b><small>{sampleTotal === null ? '无回归计数' : '最近回归窗口'}</small></div>
                </div>
              </div>
              <div className="cols-main wide">
                <DedupCard sample={sample} weights={weights} thresholds={thresholds} onResample={handleResample} />
                <ShortCircuitFlow steps={steps} stats={dedupStats} />
              </div>
              <div className="cols-main wide">
                <ThresholdCard thresholds={thresholds} />
                <RedlineCard weights={weights} thresholds={thresholds} thresholdOk={tCheck.ok} scheduleOk={sCheck.ok} audit={audit} />
              </div>
              <DevTunePanel devMode={devMode} weights={weights} thresholds={thresholds} onWeights={patchWeights} onThresholds={patchThresholds} onSave={handleSaveConfig} />
            </>
          )}

          {tab === 2 && (
            <>
              <EvolutionEffectCard
                records={regressionRecords}
                minTotal={evolution.min_samples.dedup_total}
                minNeg={evolution.min_samples.dedup_negatives}
              />
              <GrowthCards m={metrics} empty={empty} />
              <div className="cols-main">
                <DeltaPanel
                  series={series} delta={delta} deltaMetric={deltaMetric}
                  currentHitRate={metrics.recall_samples > 0 ? metrics.hit_rate : undefined}
                  audit={audit} onManualTrigger={handleManualTrigger} regression={real?.regression ?? { kind: 'never_run', ts: null }}
                  manualRunning={manualRunning} manualNote={manualNote}
                  receipt={receipt}
                  baseline={lastEval?.before ? {
                    f1: lastEval.before.f1, at: lastEval.ts, reason: lastEval.reason,
                    afterF1: lastEval.after?.f1 ?? null,
                  } : null}
                  evalCount={evalCount}
                />
                <OptimizationList opts={opts} />
              </div>
              <div className="cols-main">
                <RecallWeightCard current={recallWeights} suggestion={real?.recallSuggestion ?? null} ttlDays={evolution.suggestion_ttl_days} onApply={handleApplyRecallWeights} />
                <FeedbackLoopCard policy={feedbackPolicy} signal={real?.feedbackSignal ?? null} onSave={handleSaveFeedbackPolicy} />
              </div>
            </>
          )}

          {tab === 3 && (
            <>
              <div className="cols-main">
                <EvolutionTimelineCard
                  entries={real?.evolutionTimeline ?? []}
                  current={recallWeights}
                  onRun={() => void handleRunEvolution()}
                  running={evoRunning}
                  lastRun={evoReceipt ?? undefined}
                />
                <div className="col">
                  <RollbackPlanCard records={regressionRecords} currentHitRate={metrics.hit_rate} />
                  <RunConstraintsCard evolution={evolution} />
                </div>
              </div>
              <RegressionTable records={regressionRecords} />
            </>
          )}

          {tab === 4 && (
            <>
              <ScheduleTimeline schedule={schedule} onToggle={handleToggle} hostKind={hostCapability()} />
              <div className="cols-main">
                <EvolutionSettingsCard
                  evolution={evolution}
                  scheduleExprs={scheduleExprs}
                  audit={real?.sampleAudits ?? []}
                  onSave={handleSaveEvolution}
                />
                <RunConstraintsCard evolution={evolution} />
              </div>
            </>
          )}

          {tab === 5 && (
            <>
              <AgentUsageCard usage={agentUsage} />
              <GrowthAuditTable rows={activity} />
              <RedlineCard weights={weights} thresholds={thresholds} thresholdOk={tCheck.ok} scheduleOk={sCheck.ok} audit={audit} />
            </>
          )}
        </div>

        {toast}
      </div>
    </div>
  );
}

/** 从真实 weight_tuned 审计的 payload 提取调权重前命中率（R3 真实差值来源） */
function extractDeltaBefore(entry: GrowthAuditEntry): number | null {
  try {
    const p = JSON.parse(entry.payload) as { delta_before?: unknown };
    return typeof p.delta_before === 'number' && Number.isFinite(p.delta_before)
      ? p.delta_before
      : null;
  } catch {
    return null;
  }
}
