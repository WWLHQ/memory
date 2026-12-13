// P14-T3 自生长侧组件：指标卡 + 五项优化 + Δ 收益曲线 + 调度时间轴（7.1/7.2/13.3）
import { useEffect, useState } from 'react';
import type {
  DeltaMetric, DeltaPoint, GrowthAuditEntry, GrowthMetrics, GrowthReceipt, OptimizationItem, RegressionOutcome,
  RegressionRecord, ScheduleItem, ScheduleRunInfo, RecallSuggestionView, FeedbackSignalView,
  RecallWeights, FeedbackPolicy, DimKey, Layer,
} from './types.ts';
import type { AgentUsageSummary } from '../../core/memagent/agentUsage.ts';
import { RECALL_KEYS } from '../../shared/growthConfig.ts';
import { RECALL_KEY_LABEL, fmtRecallWeights } from './recallLabels.ts';

export function GrowthCards({ m, empty }: { m: GrowthMetrics; empty?: boolean }) {
  const items: Array<[string, string, string, string]> = [
    ['hit_rate', '检索命中率', m.recall_samples > 0 ? `${(m.hit_rate * 100).toFixed(1)}%` : '未采样', 'm-hit-rate'],
    ['confirmed', '确认数', String(m.confirmed), 'm-confirmed'],
    ['rejected', '拒绝数', String(m.rejected), 'm-rejected'],
    ['low_quality', '低质占比', empty ? '未记录' : `${(m.low_quality_ratio * 100).toFixed(0)}%`, 'm-lowq'],
    ['level_L6', '深层命中占比', empty ? '未记录' : `${(m.level_stats_L6 * 100).toFixed(0)}%`, 'm-l6'],
    ['latency', '检索耗时', m.latency_samples > 0 ? `${Math.round(m.latency_ms)}ms` : '未取数', 'm-latency'],
  ];
  return (
    <div className="card" data-testid="growth-cards">
      <div className="card-hd">
        <h2>反馈指标</h2><span className="badge plain">真实账本</span>
        <span className="right">只读</span>
      </div>
      <div className="metrics">
        {items.map(([key, label, val, tid]) => (
          <div className="metric" key={key} data-testid={tid}>
            <label>{label}</label><b>{val}</b>
            <small>{key === 'hit_rate'
              ? `${m.recall_hits} / ${m.recall_samples || 0} 次召回`
              : key === 'latency' ? '按账本记录实算' : '账本实算'}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

const OPT_ACTION_TEXT: Record<string, string> = {
  'adjust_threshold(lower)': '下调判重阈值',
  refine_keyword_extraction: '优化关键词提取',
  accelerate_decay: '加速低质记忆衰减',
  build_pre_index: '建高频查询预索引',
  regress_mode_weights: '回归判重权重',
};
const OPT_AUDIT_TEXT: Record<string, string> = {
  '阈值变更': '阈值变更', keyword_refined: '关键词规则更新', '衰减变更': '衰减参数更新',
  '索引构建': '索引构建', weight_tuned: '权重回归',
};

const STATE_BADGE: Record<OptimizationItem['state'], { text: string; color: string }> = {
  triggered: { text: '已触发', color: 'var(--danger,#ff5d5d)' },
  running: { text: '执行中', color: 'var(--warn,#ffb84d)' },
  idle: { text: '待命', color: 'var(--muted,#a9b6c4)' },
};

export function OptimizationList({ opts }: { opts: OptimizationItem[] }) {
  return (
    <div className="card" data-testid="opt-list">
      <div className="card-hd">
        <h2>自动优化</h2><span className="badge plain">5 项</span>
        <span className="right">全部写审计</span>
      </div>
      <table className="ltable opt-table" data-testid="opt-rows">
        <colgroup><col style={{ width: '50%' }} /><col style={{ width: '35%' }} /><col style={{ width: '15%' }} /></colgroup>
        <thead><tr><th>优化项</th><th>动作 / 审计</th><th>状态</th></tr></thead>
        <tbody>
          {opts.map((o) => (
            <tr key={o.key} data-testid={`opt-${o.key}`}>
              <td className="name"><b>{o.title}</b><div className="foot">{o.condition}</div></td>
              <td><b>{OPT_ACTION_TEXT[o.action] ?? '动作名未记录'}</b><div className="foot">审计：{OPT_AUDIT_TEXT[o.auditName] ?? '名称未映射'}</div></td>
              <td style={{ textAlign: 'center' }}>
                <span
                  data-testid={`opt-state-${o.key}`} className="state"
                  style={{ color: STATE_BADGE[o.state].color, fontWeight: 700 }}
                >
                  {STATE_BADGE[o.state].text}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 批次48 A23.3：回归四态文案（四者必须可区分，绝不合并成「无变化」） */
export function regressionStatusText(r: RegressionOutcome): string {
  if (r.kind === 'never_run') return '未到运行时间：每周日 03:00（账本暂无回归记录）';
  if (r.kind === 'insufficient_samples') {
    const c = r.counts;
    return c
      ? `样本不足：累计 ${c.total} 条（负例 ${c.negatives} 条，窗口 ${c.window_days} 天）· 正在积累样本，非故障`
      : '样本不足：继续积累样本，非故障';
  }
  const metricsText = r.before && r.after
    ? `测试集 F1 ${r.before.f1} → ${r.after.f1}，precision ${r.before.precision} → ${r.after.precision}`
    : '指标缺失';
  if (r.kind === 'not_adopted') {
    return `已评估未达门槛（${r.reason ?? '未给出原因'}）· ${metricsText} · 未采纳，配置未改动`;
  }
  return `已采纳：${metricsText} · 权重/阈值已写入本机配置`;
}

const REGRESSION_VERDICT: Record<RegressionRecord['kind'], { text: string; cls: string }> = {
  insufficient_samples: { text: '样本不足', cls: '' },
  not_adopted: { text: '未采纳', cls: 'warn' },
  adopted: { text: '已采纳', cls: 'ok' },
};

const REASON_TEXT: Record<string, string> = {
  f1_gain_below_threshold: '测试集 F1 提升未达 ≥0.02',
  precision_drop_over_threshold: '精确率下降 > 0.05',
  test_split_degenerate: '测试集切分退化（全正/全负或样本不足 10）',
  invalid_proposal: '候选权重/阈值不合法，已回滚',
};

function signed(v: number, digits = 3): string {
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`;
}

/** 回归评估表：每次真实回归一行；字段缺失显示「未记录」，不编造结论 */
export function RegressionTable({ records }: { records: RegressionRecord[] }) {
  return (
    <div className="card" data-testid="regression-table">
      <div className="card-hd">
        <h2>回归评估</h2><span className="badge plain">逐条账本</span>
        <span className="right">仅采纳才改配置</span>
      </div>
      {records.length === 0 ? (
        <div className="p0-empty dashed" data-testid="regression-empty">
          账本暂无回归记录。周日 03:00 自动跑一轮，也可手动触发。
        </div>
      ) : (
        <table className="ltable" data-testid="regression-rows">
          <thead>
            <tr>
              <th>批次（request_id）</th>
              <th>触发时间</th>
              <th>样本</th>
              <th>基线 F1</th>
              <th>新 F1</th>
              <th>精确率 Δ</th>
              <th>结论</th>
              <th>裁决</th>
              <th>配置生效</th>
            </tr>
          </thead>
          <tbody>
            {records.map((r) => {
              const verdict = REGRESSION_VERDICT[r.kind];
              const gain = r.before && r.after ? r.after.f1 - r.before.f1 : null;
              const precDelta = r.before && r.after ? r.after.precision - r.before.precision : null;
              const conclusion = r.kind === 'insufficient_samples'
                ? `累计 ${r.counts?.total ?? '未记录'} / 40 · 负例 ${r.counts?.negatives ?? '未记录'} / 10`
                : r.kind === 'not_adopted'
                  ? (REASON_TEXT[r.reason ?? ''] ?? (r.reason ?? '未给出原因'))
                  : `测试集 F1 ${signed(gain ?? 0)} · 精确率 Δ ${signed(precDelta ?? 0)}`;
              return (
                <tr key={`${r.requestId}-${r.ts}`} data-testid={`regression-row-${r.requestId}`}>
                  <td className="mono" title={r.requestId}>{r.requestId}</td>
                  <td>{fmtTime(r.ts)}</td>
                  <td>{r.counts ? `${r.counts.total}（正 ${r.counts.positives} / 负 ${r.counts.negatives}）` : '未记录'}</td>
                  <td>{r.before ? r.before.f1.toFixed(3) : '未取数'}</td>
                  <td>{r.after ? r.after.f1.toFixed(3) : '未取数'}</td>
                  <td>{precDelta === null ? '未取数' : signed(precDelta)}</td>
                  <td>{conclusion}</td>
                  <td>
                    <span className={`badge ${verdict.cls || 'plain'}`} data-testid={`regression-verdict-${r.requestId}`}>
                      {verdict.text}
                    </span>
                  </td>
                  <td>{r.applied ? '配置已改' : '未修改'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

interface SuggestionAuditView {
  from: RecallWeights;
  to: RecallWeights;
  reason: string;
  windowDays?: number;
  recalls?: number;
  thin?: number;
  thinRatio?: number;
}

/**
 * 把一条「召回权重建议」审计的 payload 还原成人话；解析不出结构就返回 null，
 * 调用方退回「事件名 + 原始字段」的兜底渲染（绝不因为格式变化而显示空白）。
 */
function suggestionAuditOf(payload: string): SuggestionAuditView | null {
  let raw: unknown;
  try { raw = JSON.parse(payload); } catch { return null; }
  const o = raw as {
    suggestion?: { from?: unknown; to?: unknown; reason?: unknown };
    metrics?: Record<string, unknown>;
  } | null;
  const s = o?.suggestion;
  // 四维必须都是数字，否则 weightChangeRows 的 toFixed 会抛错把整张卡带崩 ——
  // 结构不全就如实退回兜底渲染，不猜、不补默认值。
  const isWeights = (w: unknown): w is RecallWeights =>
    !!w && typeof w === 'object'
    && RECALL_KEYS.every((k) => typeof (w as Record<string, unknown>)[k] === 'number');
  const from = s?.from;
  const to = s?.to;
  if (!isWeights(from) || !isWeights(to)) return null;
  const m = o?.metrics ?? {};
  const num = (v: unknown): number | undefined =>
    (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return {
    from,
    to,
    reason: typeof s?.reason === 'string' ? s.reason : '',
    windowDays: num(m.window_days),
    recalls: num(m.recalls),
    thin: num(m.evidence_thin),
    thinRatio: num(m.evidence_thin_ratio),
  };
}

/** 真的变了的维度 → 人话；没变的单独列，避免用户以为「全都改了」 */
function weightChangeRows(
  from: RecallWeights, to: RecallWeights,
): { changed: string[]; unchanged: string[] } {
  const changed: string[] = [];
  const unchanged: string[] = [];
  for (const k of RECALL_KEYS) {
    const d = to[k] - from[k];
    if (Math.abs(d) < 1e-9) { unchanged.push(RECALL_KEY_LABEL[k]); continue; }
    changed.push(`${RECALL_KEY_LABEL[k]} ${from[k].toFixed(2)} → ${to[k].toFixed(2)}（${d > 0 ? '+' : ''}${d.toFixed(2)}）`);
  }
  return { changed, unchanged };
}

/**
 * 把建议审计翻成一句人话（2026-11-14 用户诉求：红框里那坨 JSON 看不懂）。
 * 纪律：只翻译**账本真写过**的字段，缺的写「未记录」，不猜、不补零、不美化。
 */
function suggestionText(v: SuggestionAuditView, event: string): string {
  const head = event.includes('suggest')
    ? '召回权重建议（仅建议，未改动配置）：'
    : '召回权重变更：';
  const scope = v.windowDays !== undefined ? `最近 ${v.windowDays} 天` : '评估窗口未记进审计';
  const recalls = v.recalls !== undefined ? `${v.recalls} 次召回` : '召回次数未记进审计';
  const thin = v.thin !== undefined && v.thinRatio !== undefined
    ? `里有 ${v.thin} 次（${(v.thinRatio * 100).toFixed(1)}%）证据不足`
    : '的证据不足比例未记进审计';
  const { changed, unchanged } = weightChangeRows(v.from, v.to);
  const body = changed.length > 0 ? changed.join('、') : '四个维度权重都没变';
  const keep = unchanged.length > 0 ? `；${unchanged.join('、')}不变` : '';
  return `${head}${scope} ${recalls}${thin} → ${body}${keep}。`;
}

/**
 * 账本事件名 → 人话（2026-11-14 用户硬性要求：整页人话，不出现英文事件名/原始 JSON）。
 * 词表没有的事件如实写「未登记的审计事件」，绝不把原名当正文糊上去。
 */
export const GROWTH_EVENT_LABEL: Record<string, string> = {
  recall_weight_suggested: '召回权重建议',
  recall_weight_no_suggestion: '召回权重无需调整',
  recall_weight_applied: '召回权重已采纳',
  feedback_policy_changed: '反馈策略已更新',
  schedule_changed: '调度开关已更新',
  evolution_settings_changed: '进化设置已保存',
  weight_tuned: '权重调优已采纳',
  keyword_refined: '关键词提取已精炼',
  阈值变更: '判重阈值已变更',
  衰减变更: '遗忘衰减已变更',
  索引构建: '预索引已构建',
};

export function DeltaPanel({
  series, delta, deltaMetric, currentHitRate, audit, onManualTrigger, regression, receipt, baseline, evalCount,
  manualRunning, manualNote,
}: {
  series: DeltaPoint[];
  delta: number;
  /** Δ 口径来源：决定副标题文案与用户如何解读这个数字；`none` = 没有基线（不存在改善量） */
  deltaMetric?: DeltaMetric;
  /** 无基线时用来说明「这是现状、不是改善量」的真实命中率（原样展示，不美化） */
  currentHitRate?: number;
  audit: GrowthAuditEntry[];
  onManualTrigger: () => void;
  /** 真实回归最近一次结果（四态；无记录 = 未到运行时间） */
  regression: RegressionOutcome;
  /** 手动触发的真实审计回执（request_id / action / 账本累计条数） */
  receipt: GrowthReceipt | null;
  /** 最近一次「已评估未采纳」回归的真实测试集基线 F1（无采纳时用它说明有基线、只是没改善） */
  baseline?: { f1: number; at: number; reason?: string; afterF1?: number | null } | null;
  /** 账本里「已评估未采纳」的条数（只说真实跑过几次，不推断原因以外的东西） */
  evalCount?: number;
  /** 手动触发是否正在运行（2026-12-10：点击后立刻有反馈，不再只靠 2.2s 的 toast） */
  manualRunning?: boolean;
  /** 手动触发的卡内常驻结果文案 */
  manualNote?: string | null;
}) {
  // M0-3：方向判定（带浮点噪声阈值，避免 -0.0001 误判为「变差」）。
  // 语义：ok/danger 表达「效果好/坏」，不套股市红涨绿跌。
  // 2026-11-14：新增 none = 无基线（从未调过参数）——此时 Δ 不存在，不得把当前值当改善量。
  type DeltaDir = 'good' | 'bad' | 'flat' | 'none';
  const noBaseline = deltaMetric === 'none';
  const dirOf = (v: number): DeltaDir =>
    v > 0.0005 ? 'good' : v < -0.0005 ? 'bad' : 'flat';
  const colorOf = (dir: DeltaDir): string =>
    dir === 'good' ? 'var(--ok,#5dd39e)'
      : dir === 'bad' ? 'var(--danger,#ff5d5d)'
      : 'var(--muted,#a9b6c4)';
  const deltaDir: DeltaDir = noBaseline ? 'none' : dirOf(delta);
  // 有「已评估未采纳」的真实回归 → 基线 F1 是实测值（不是改善量），照实展示；没有才写「无基线」。
  const baselineF1 = typeof baseline?.f1 === 'number' && Number.isFinite(baseline.f1) ? baseline.f1 : null;
  const baselineReason = baseline?.reason ? (REASON_TEXT[baseline.reason] ?? baseline.reason) : '未达采纳门槛';
  /** 2026-12-06（用户：F1 要真正出现 Δ）：未采纳的回归同样带真实 after.f1，
      Δ = 本次评估的 F1 变化（配置没动，所以它不是「已生效的改善量」，徽标恒「未采纳」）。 */
  const evalAfterF1 = typeof baseline?.afterF1 === 'number' && Number.isFinite(baseline.afterF1)
    ? baseline.afterF1 : null;
  const evalDelta = baselineF1 !== null && evalAfterF1 !== null
    ? Math.round((evalAfterF1 - baselineF1) * 1000) / 1000
    : null;
  const metricLabel = noBaseline
    ? (baselineF1 !== null && baseline
      ? (evalAfterF1 !== null
        ? `本次评估 F1 ${baselineF1.toFixed(3)} → ${evalAfterF1.toFixed(3)} · ${baselineReason}`
        : `上次评估 ${new Date(baseline.at).toLocaleDateString('zh-CN')} · ${baselineReason}`)
      : typeof currentHitRate === 'number' && Number.isFinite(currentHitRate)
        ? `当前命中率 ${(currentHitRate * 100).toFixed(1)}%`
        : '完成一次回归评估后才有对比基线')
    : deltaMetric === 'f1_gain' ? '测试集 F1 提升' : '调参前后命中率差';
  const verdictLabel = noBaseline ? (baselineF1 !== null ? '未采纳' : '无基线')
    : deltaDir === 'good' ? '改善'
      : deltaDir === 'bad' ? '变差'
        : '持平';
  // 无基线 → 不印数字（印任何数字都会被读成"改善量"）；
  // 有实测基线：未采纳时印本次评估的 Δ（真实前后差，徽标「未采纳」说明配置没改）。
  const deltaText = noBaseline
    ? (evalDelta !== null
      ? `Δ ${evalDelta > 0 ? '+' : evalDelta < 0 ? '-' : ''}${Math.abs(evalDelta).toFixed(3)}`
      : baselineF1 !== null ? `基线 F1 ${baselineF1.toFixed(3)}` : 'Δ 无基线')
    : `Δ ${delta > 0 ? '+' : delta < 0 ? '-' : ''}${Math.abs(delta).toFixed(3)}`;
  // 未采纳时的 Δ 不代表「已生效的收益」，颜色一律走中性；只有已采纳才按方向着色。
  const showDir: DeltaDir = noBaseline && evalDelta !== null ? 'flat' : deltaDir;
  const max = Math.max(0.06, ...series.map((p) => Math.abs(p.delta)));
  const W = 560, H = 120, PAD = 28;
  const step = (W - PAD * 2) / Math.max(1, series.length - 1);
  const pts = series.map((p, i) => `${PAD + i * step},${H - PAD - (p.delta / max) * (H - PAD * 1.6)}`);
  return (
    <div className="card" data-testid="delta-panel">
      <div className="card-hd">
        <h2>自生长收益</h2><span className="badge plain">真实账本</span>
        <span className="right">
          <button className="btn sm" data-testid="manual-trigger" onClick={onManualTrigger} disabled={manualRunning}>
            {manualRunning ? '运行中…' : '手动触发'}
          </button>
        </span>
      </div>
      {manualNote && (
        <div className="note" data-testid="manual-trigger-note" style={{ margin: '2px 0 6px', fontSize: 12, lineHeight: 1.6, opacity: .82 }}>
          {manualNote}
        </div>
      )}
      <div className="row" style={{ alignItems: 'baseline', gap: 12, marginTop: 4 }}>
        <span
          data-testid="delta-value" data-dir={showDir}
          style={{ fontSize: 26, fontWeight: 800, color: colorOf(showDir) }}
        >
          {deltaText}
        </span>
        <span data-testid="delta-verdict" data-dir={showDir} className={`badge ${showDir === 'good' ? 'ok' : showDir === 'bad' ? 'bad' : 'plain'}`}>
          {verdictLabel}
        </span>
        {metricLabel && <span className="dim">{metricLabel}</span>}
      </div>
      {series.length === 0 ? (
        <div data-testid="delta-empty" className="empty">
          {evalDelta !== null && evalAfterF1 !== null
            ? (evalDelta === 0 && baselineF1 !== null && baselineF1 >= 1
              ? `已有 ${evalCount ?? 1} 次真实评估，均未采纳：本次 Δ 0.000（F1 ${baselineF1.toFixed(3)} → ${evalAfterF1.toFixed(3)}，${baselineReason}）。测试集 F1 已到 1.000 上限，权重微调没有提升空间，不是没测到。`
              : `已有 ${evalCount ?? 1} 次真实评估，均未采纳：本次 Δ ${evalDelta > 0 ? '+' : evalDelta < 0 ? '-' : ''}${Math.abs(evalDelta).toFixed(3)}（F1 ${baselineF1!.toFixed(3)} → ${evalAfterF1.toFixed(3)}，${baselineReason}）。Δ 是本次评估的前后差，配置未改动。`)
            : baselineF1 !== null
              ? `已有 ${evalCount ?? 1} 次真实评估，均未采纳：基线 F1 ${baselineF1.toFixed(3)}（${baselineReason}）。账本只留下基线、没有 after 值，Δ 不可核算。`
              : '暂无真实调参记录。点击「手动触发」产生第一条，或等待周日 03:00 调度。'}
        </div>
      ) : (
        <svg data-testid="delta-chart" width="100%" viewBox={`0 0 ${W} ${H}`} style={{ marginTop: 8, maxWidth: W }}>
          <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} stroke="var(--border,#2a3442)" />
          <polyline points={pts.join(' ')} fill="none" stroke="var(--accent,#4f8cff)" strokeWidth="2" />
          {series.map((p, i) => (
            <g key={`${p.day}-${i}`}>
              <circle
                cx={PAD + i * step} cy={H - PAD - (p.delta / max) * (H - PAD * 1.6)}
                r={p.is_tuned ? 5 : 3}
                fill={colorOf(dirOf(p.delta))}
                data-testid={p.is_tuned ? 'tuned-point' : undefined}
              />
              <text x={PAD + i * step} y={H - 8} fontSize="10" fill="var(--muted,#a9b6c4)" textAnchor="middle">{p.day}</text>
            </g>
          ))}
        </svg>
      )}
      <div className="note">
        大点 = 调参触发 · 绿=变好 / 红=变坏 / 灰=持平 · 审计 {audit.length} 条
      </div>
      <div className="note" data-testid="regression-status" style={{ marginTop: 4 }}>
        自生长回归状态：{regressionStatusText(regression)}
      </div>
      {receipt && (
        <div className="note" data-testid="manual-receipt" style={{ marginTop: 4 }}>
          审计回执：request_id=<span className="mono">{receipt.requestId}</span> · action=<b>{receipt.action}</b>
          {' '}· 账本累计 {receipt.total} 条 · {fmtTime(receipt.at)}
        </div>
      )}
      {audit.length > 0 && (
        <div className="note" data-testid="growth-audit" style={{ marginTop: 6 }}>
          <div className="dim" style={{ marginBottom: 2 }}>
            最近 {Math.min(3, audit.length)} 条
          </div>
          {audit.slice(0, 3).map((a, i) => {
            const view = suggestionAuditOf(a.payload);
            const label = GROWTH_EVENT_LABEL[a.event];
            return (
              <div key={`${a.event}-${a.at}-${i}`} data-testid="audit-entry" style={{ marginTop: 4 }}>
                <div data-testid="audit-human">
                  {view
                    ? suggestionText(view, a.event)
                    : `${label ?? '未登记的审计事件'}：这条审计没有可翻译的明细，只记录发生时间。`}
                </div>
                {/* 只留人读得懂的元信息：审计 ID + 时间。原始 payload 与英文事件名一律不上屏 */}
                <div className="dim" data-testid="audit-meta" style={{ fontSize: 11 }}>
                  审计 ID {a.requestId ?? '账本未带'} · {fmtTime(a.at)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * M0-4：自生长效果结论卡 + 参数差异表（用户要能感知「好了还是坏了」）。
 * 结论卡四态（M0 阶段判重回归不会「恶化」——adopted 必然 F1 提升≥0.02）：
 *   改善 / 已评估未达门槛未改动 / 样本积累中 / 未到运行时间。
 * 参数差异表：五维权重 + 六层阈值 前→后对照，未变项也列出并标注原因（llm_judge 固定保留）。
 */
const DIM_LABEL: Record<DimKey, string> = {
  semantic: '语义', keyword: '关键词', entity: '实体', structure: '结构', llm_judge: 'LLM 裁决',
};

export function EvolutionEffectCard({ records, minTotal = 40, minNeg = 10 }: { records: RegressionRecord[]; minTotal?: number; minNeg?: number }) {
  // regressionRecordsFromLedger 已按 ts 倒序；最新一条决定结论卡主态
  const latest = records[0];
  const adopted = records.find((r) => r.kind === 'adopted' && r.weightsBefore && r.weightsAfter);

  // M0 阶段判重回归不会「恶化」（adopted 门槛保证 F1 提升）；恶化判定在 M2/M3 召回权重回滚时启用。
  let verdictDir: 'good' | 'flat' | 'empty';
  let verdictText: string;
  let verdictSub: string;
  if (!latest) {
    verdictDir = 'empty';
    verdictText = '账本暂无回归记录';
    verdictSub = '周日 03:00 自动跑；也可手动触发，无记录不编造效果。';
  } else if (latest.kind === 'insufficient_samples') {
    const total = latest.counts?.total ?? 0;
    const neg = latest.counts?.negatives ?? 0;
    verdictDir = 'empty';
    verdictText = `样本积累中：${total}/${minTotal} · 负例 ${neg}/${minNeg}`;
    verdictSub = '未达门槛，不是故障。';
  } else if (latest.kind === 'not_adopted') {
    verdictDir = 'flat';
    verdictText = `已评估但未达采纳门槛（${REASON_TEXT[latest.reason ?? ''] ?? latest.reason ?? '未给出原因'}），未改动任何配置`;
    verdictSub = '本轮评估认为改动不会让判重更准，账本保持原配置。';
  } else if (adopted && adopted.before && adopted.after) {
    const gain = adopted.after.f1 - adopted.before.f1;
    verdictDir = 'good';
    verdictText = `改善了判重：测试集 F1 ${signed(gain)}`;
    verdictSub = `F1 ${adopted.before.f1.toFixed(3)} → ${adopted.after.f1.toFixed(3)}`;
  } else {
    verdictDir = 'flat';
    verdictText = '最近一次为已采纳记录，但审计未携带参数前后对照（历史记录）';
    verdictSub = '新版本已落参数前后对照，后续采纳可见详细差异。';
  }

  const vDir = verdictDir === 'good' ? 'ok' : verdictDir === 'flat' ? 'flat' : 'empty';

  const bw = adopted?.weightsBefore;
  const aw = adopted?.weightsAfter;
  const tb = adopted?.thresholdsBefore;
  const ta = adopted?.thresholdsAfter;
  const dimRows = bw && aw ? (Object.keys(bw) as DimKey[]).map((k) => {
    const before = bw[k];
    const after = aw[k];
    const delta = after - before;
    return { k, before, after, delta, fixed: k === 'llm_judge', changed: Math.abs(delta) > 1e-9 };
  }) : [];
  const layerRows = tb && ta ? (Object.keys(tb) as Layer[]).map((l) => {
    const before = tb[l];
    const after = ta[l];
    const delta = after - before;
    return { l, before, after, delta, changed: Math.abs(delta) > 1e-9 };
  }) : [];

  return (
    <div className="card" data-testid="evolution-effect-card">
      <div className="card-hd">
        <h2>效果结论</h2>
        <span className={`badge ${verdictDir === 'good' ? 'ok' : verdictDir === 'flat' ? 'info' : 'plain'}`}>{verdictDir === 'good' ? '改善' : verdictDir === 'flat' ? '未采纳' : '待样本'}</span>
        <span className="right">真实账本</span>
      </div>
      <div className={`verdict-card ${vDir}`} data-testid="evolution-verdict" data-dir={verdictDir}>
        <span className="ic">{verdictDir === 'good' ? '✓' : verdictDir === 'flat' ? '!' : '·'}</span>
        <div className="hd"><b>{verdictText}</b><span>{verdictSub}</span></div>
      </div>

      {adopted && bw && aw ? (
        <>
          <div className="note">参数差异 · {fmtTime(adopted.ts)} 采纳</div>
          <table className="ltable" data-testid="param-diff-table" style={{ marginTop: 6 }}>
            <thead>
              <tr><th>五维判重权重</th><th>进化前</th><th>进化后</th><th>Δ</th><th>状态</th></tr>
            </thead>
            <tbody>
              {dimRows.map((r) => (
                <tr key={r.k} data-testid={`dim-row-${r.k}`}>
                  <td>{DIM_LABEL[r.k]}</td>
                  <td>{r.before.toFixed(2)}</td>
                  <td>{r.after.toFixed(2)}</td>
                  <td style={{ color: r.changed ? 'var(--accent,#4f8cff)' : 'var(--muted,#a9b6c4)' }}>{signed(r.delta, 2)}</td>
                  <td data-testid={`dim-status-${r.k}`}>
                    {r.fixed ? '固定保留（不参与调优）' : r.changed ? '已调整' : '未变化'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="ltable" data-testid="threshold-diff-table" style={{ marginTop: 8 }}>
            <thead>
              <tr><th>六层判重阈值</th><th>进化前</th><th>进化后</th><th>Δ</th><th>状态</th></tr>
            </thead>
            <tbody>
              {layerRows.map((r) => (
                <tr key={r.l} data-testid={`layer-row-${r.l}`}>
                  <td>第{r.l.slice(1)}层</td>
                  <td>{r.before.toFixed(2)}</td>
                  <td>{r.after.toFixed(2)}</td>
                  <td style={{ color: r.changed ? 'var(--accent,#4f8cff)' : 'var(--muted,#a9b6c4)' }}>{signed(r.delta, 2)}</td>
                  <td data-testid={`layer-status-${r.l}`}>{r.changed ? '已调整' : '未变化'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="note" style={{ marginTop: 6 }}>
            回诊与回滚按采纳记录中的计划执行；本页只读展示账本状态。
          </div>
        </>
      ) : (
        <div className="note" data-testid="param-diff-empty">
          暂无已采纳的参数前后对照。
        </div>
      )}
    </div>
  );
}

const HOST_LABEL: Record<'native' | 'bridge' | 'none', string> = {
  native: '主进程（Electron）',
  bridge: '主进程（Electron，宿主桥）',
  none: 'Web 端不调度',
};

/** 批次48 A23.4：调度架构说明（Web 端只能说明「调度由桌面端执行」，绝不呈现「已调度」） */
function scheduleArchText(hostKind: 'native' | 'bridge' | 'none'): string {
  if (hostKind === 'none') {
    return '调度由桌面端主进程执行；当前是 Web 环境，本页不调度，只读展示配置与账本记录。';
  }
  return '调度由桌面端主进程执行；本页只读展示账本运行记录，不自行调度。';
}

/** 调度宿主：优先取审计里真实的 host 字段，无记录时按当前端能力如实标注 */
function hostText(hostKind: 'native' | 'bridge' | 'none', run?: ScheduleRunInfo | null): string {
  if (run?.host === 'electron-main') return '主进程（Electron）';
  return HOST_LABEL[hostKind];
}

const RUN_STATUS_LABEL: Record<ScheduleRunInfo['status'], string> = {
  ok: '成功', skipped: '跳过', error: '失败',
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 本地时间展示（与调度审计 next_due_at 同一时间基准，不做时区转换）；缺时间时明确说未记录 */
function fmtTime(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '时间未记录';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '时间未记录';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 跳过/失败原因：错误文本优先，其次 result.reason / result.skipped_reason（都来自真实审计） */
function runReason(run: ScheduleRunInfo): string {
  if (run.error) return run.error;
  const r = run.result;
  if (typeof r?.reason === 'string') return r.reason;
  if (typeof r?.skipped_reason === 'string') return r.skipped_reason;
  return '';
}

export function ScheduleTimeline({
  schedule, onToggle, hostKind,
}: {
  schedule: ScheduleItem[];
  onToggle: (key: ScheduleItem['key']) => void;
  /** 当前端实际可用的调度宿主（native/bridge = 桌面主进程；none = 浏览器降级） */
  hostKind: 'native' | 'bridge' | 'none';
}) {
  return (
    <div className="card" data-testid="schedule-timeline">
      <div className="card-hd">
        <h2>调度时间轴</h2><span className="badge plain">桌面端执行</span>
        <span className="right">{schedule.filter((s) => s.enabled).length} / {schedule.length} 已启用</span>
      </div>
      <div className="note" data-testid="sched-arch">{scheduleArchText(hostKind)}</div>
      <table className="ltable sched-table">
        <thead><tr><th>任务</th><th>时刻</th><th>最近运行</th><th>下次到期</th><th>宿主</th><th>启用</th></tr></thead>
        <tbody>
          {schedule.map((s) => (
            <tr key={s.key} data-testid={`sched-${s.key}`}>
              <td className="name"><span className="sched-name"><span className="dot" />{s.label}{s.required ? '（不可停）' : ''}</span></td>
              <td className="mono">{s.cron}</td>
              <td data-testid={`sched-run-${s.key}`}>
                {s.run
                  ? `${fmtTime(s.run.ts)} · ${RUN_STATUS_LABEL[s.run.status]}`
                    + (s.run.duration_ms != null ? ` · ${s.run.duration_ms}ms` : '')
                    + (runReason(s.run) ? ` · ${runReason(s.run)}` : '')
                  : '尚无运行记录'}
              </td>
              <td data-testid={`sched-next-${s.key}`}>
                {s.run?.next_due_at ? fmtTime(s.run.next_due_at) : '无记录'}
              </td>
              <td data-testid={`sched-host-${s.key}`}>{hostText(hostKind, s.run)}</td>
              <td>
                <input
                  type="checkbox" className="switch"
                  data-testid={`sched-check-${s.key}`}
                  checked={s.enabled} disabled={s.required} onChange={() => onToggle(s.key)}
                  aria-label={`${s.label} 启用`}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}



/**
 * 批次61 GAP-3：Agent 侧使用卡（审计实算 · 非实时）。
 * 红线：
 *  · 空审计显示「暂无数据」，不显示 0 制造「已采集」假象（AC C4）；
 *  · verdict 分布只能到项目级 —— memory_op 审计没有 client 字段，界面上必须写明不可拆分；
 *  · 缺 client 的调用以「未标识」原样呈现，不猜成某个 Agent（AC C3）。
 */
export function AgentUsageCard({ usage }: { usage: AgentUsageSummary }) {
  const { totals, agents, verdicts } = usage;
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <div className="card" data-testid="agent-usage">
      <div className="card-hd">
        <h2>Agent 使用</h2><span className="badge plain">{usage.window_days} 天</span>
        <span className="right">审计实算 · 非实时</span>
      </div>
      <div className="note" data-testid="agent-usage-note">
        口径：窗口内召回 / 工具调用 / 记忆操作审计；缺 client 记「未标识」；裁决只到项目级。
      </div>
      {agents.length === 0 ? (
        <div className="p0-empty dashed" data-testid="agent-usage-empty">
          暂无数据：窗口内没有召回 / 工具调用审计。
        </div>
      ) : (
        <table className="ltable" data-testid="agent-usage-rows" style={{ marginTop: 8 }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Agent</th>
              <th>召回</th>
              <th>省 tokens</th>
              <th>证据不足</th>
              <th>工具</th>
              <th>首调合规</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((a) => (
              <tr key={a.client} data-testid={`agent-row-${a.client}`}>
                <td style={{ textAlign: 'left' }}>{a.client}</td>
                <td>{a.recalls}</td>
                <td>{a.saved_tokens}</td>
                <td>{a.evidence_thin}</td>
                <td>{a.calls}</td>
                <td>
                  {a.reliable_first_calls > 0
                    ? `${a.first_call_recall}/${a.reliable_first_calls}`
                    : '无可靠会话'}
                </td>
              </tr>
            ))}
            <tr data-testid="agent-row-total" style={{ fontWeight: 700 }}>
              <td style={{ textAlign: 'left' }}>合计</td>
              <td>{totals.recalls}</td>
              <td>{totals.saved_tokens}</td>
              <td>{totals.evidence_thin}</td>
              <td>{totals.calls}</td>
              <td>
                {totals.first_call_compliance === null
                  ? '无可靠会话'
                  : pct(totals.first_call_compliance)}
              </td>
            </tr>
          </tbody>
        </table>
      )}
      <div className="foot" data-testid="agent-usage-verdicts">
        反馈裁决（项目级，不可按 Agent 拆分）·
        {verdicts.confirm + verdicts.reject + verdicts.disputed === 0
          ? '窗口内无裁决记录'
          : `确认 ${verdicts.confirm} · 拒绝 ${verdicts.reject} · 待裁决 ${verdicts.disputed}`}
      </div>
      <div className="foot" data-testid="agent-usage-concurrency">口径提示：MCP 与定时任务可能双计，核对时只保留一个入口。</div>
    </div>
  );
}

function fmtWeights(w: RecallWeights): string {
  // 2026-11-14：UI 不出 w_f/w_i 这类字段名（用户要求整页人话），统一走唯一一份中文名映射
  return fmtRecallWeights(w);
}

/**
 * 批次61 GAP-1（补齐「用户确认 → 应用」闭环）：召回权重卡。
 * 红线：
 *  · 自生长只**产建议**（applied:false），此处不自动应用；只有用户点「采纳建议」才写 growth:v1.recall_weights；
 *  · 无建议时显「暂无建议」，不显示 0 冒充「已评估」；
 *  · 当前权重已等于建议值时按钮置灰（幂等，不重复写账本）；
 *  · OPT-5：建议带有效期（evolution.suggestion_ttl_days，派生自建议 ts，不写库）——
 *    未过期显「剩余 N 天」，过期后按钮变「需强制采纳」，须二次确认才落库（与 MCP adopt 的 force 门同口径）。
 */
export function RecallWeightCard({
  current, suggestion, ttlDays, onApply,
}: {
  current: RecallWeights;
  suggestion: RecallSuggestionView | null;
  /** OPT-5：evolution.suggestion_ttl_days（1–90，缺省 14）；账本没带时按默认 14 展示，不冒充「永不过期」 */
  ttlDays?: number;
  onApply: (to: RecallWeights) => void;
}) {
  const applied = suggestion
    ? RECALL_KEYS.every((k) => Math.abs(current[k] - suggestion.to[k]) < 1e-9)
    : false;
  const [forceArmed, setForceArmed] = useState(false);
  // 建议换新（或清空）时退出强制确认态，避免上一次的「已武装」跑到新建议上
  useEffect(() => { setForceArmed(false); }, [suggestion?.at]);
  if (!suggestion) {
    return (
      <div className="card" data-testid="recall-weight-card">
        <div className="card-hd">
          <h2>召回权重</h2><span className="badge plain">本机配置</span>
          <span className="right">只建议，不自动改</span>
        </div>
        <div className="note" data-testid="recall-weight-current">当前：{fmtWeights(current)}</div>
        <div className="note" data-testid="recall-weight-empty">
          暂无建议：召回样本不足 30 次，或权重已无调整空间。
        </div>
      </div>
    );
  }
  const ttl = typeof ttlDays === 'number' && Number.isInteger(ttlDays) && ttlDays >= 1 && ttlDays <= 90
    ? ttlDays : 14;
  const DAY = 24 * 3600_000;
  const expiresAt = suggestion.at + ttl * DAY;
  const expired = Date.now() > expiresAt;
  const daysLeft = expired ? 0 : Math.ceil((expiresAt - Date.now()) / DAY);
  const expiryText = expired ? '已过期' : `剩余 ${daysLeft} 天`;
  return (
    <div className="card" data-testid="recall-weight-card">
      <div className="card-hd">
        <h2>召回权重</h2><span className="badge plain">本机配置</span>
        <span className="right">只建议，不自动改</span>
      </div>
      <div className="note" data-testid="recall-weight-current">当前：{fmtWeights(current)}</div>
      <div data-testid="recall-weight-suggestion">
        <div className="foot">最新建议 · {fmtTime(suggestion.at)} · {typeof suggestion.recalls === 'number' ? `${suggestion.recalls} 次召回` : '审计未带召回数'} · 有效期 {ttl} 天（{expiryText}）</div>
        {RECALL_KEYS.map((k) => {
          const from = suggestion.from[k];
          const to = suggestion.to[k];
          const changed = Math.abs(to - from) > 1e-9;
          return (
            <div className={`weight-row${changed ? '' : ' adopted'}`} key={k}>
              <span className="k">{RECALL_KEY_LABEL[k]}{' '}</span>
              <div className="wbars">
                <i className="cur" style={{ width: `${from * 100}%` }} />
                <i className="sug" style={{ width: `${to * 100}%` }} />
              </div>
              <span className="wv">{from.toFixed(2)} → {to.toFixed(2)}</span>
              <span className={`d ${changed ? 'up' : 'flat'}`}>{changed ? signed(to - from, 2) : '未变'}</span>
            </div>
          );
        })}
        <div className="foot">建议：{fmtWeights(suggestion.to)}</div>
        <div className="foot">理由：{suggestion.reason || '未给出理由'}</div>
        {expired && (
          <div className="note" data-testid="recall-weight-expired" style={{ color: 'var(--warn,#e6a23c)' }}>
            该建议已过有效期（产出后 {ttl} 天内有效）：过期后再采纳等于拿旧评估结论改新数据。确需采纳请二次确认强制执行，护栏与冷却期仍会生效。
          </div>
        )}
        <div className="weight-actions">
          <span className="reason">采纳后写入本机配置</span>
          <div className="right">
            {!expired ? (
              <button className="btn primary sm" data-testid="recall-weight-apply" disabled={applied} onClick={() => onApply(suggestion.to)}>
                {applied ? '已采纳' : '采纳建议'}
              </button>
            ) : forceArmed ? (
              <>
                <button className="btn sm" data-testid="recall-weight-force-cancel" onClick={() => setForceArmed(false)}>取消</button>
                <button className="btn primary sm" data-testid="recall-weight-force" onClick={() => onApply(suggestion.to)}>
                  确认强制采纳
                </button>
              </>
            ) : (
              <button className="btn sm" data-testid="recall-weight-force-arm" onClick={() => setForceArmed(true)}>
                需强制采纳
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const POLICY_WINDOW_MIN = 1;
const POLICY_WINDOW_MAX = 365;
const POLICY_THRESHOLD_MIN = 1;
const POLICY_THRESHOLD_MAX = 50;

/**
 * 批次61 GAP-2（补齐「策略 → 启用」闭环 + signal_summary 可观测）：反馈闭环卡。
 * 红线：
 *  · 缺省关闭（与改造前逐字一致）；开启后窗口内累计 reject 达阈才降档（hot→warm→cold，不推 dormant）；
 *  · 保存才写 growth:v1.feedback_policy，未改动时按钮置灰；
 *  · 无 signal_summary 审计时显「暂无数据」，不显示 0 冒充「没有反馈」。
 */
export function FeedbackLoopCard({
  policy, signal, onSave,
}: {
  policy: FeedbackPolicy;
  signal: FeedbackSignalView | null;
  onSave: (next: FeedbackPolicy) => void;
}) {
  const [draft, setDraft] = useState<FeedbackPolicy>(policy);
  // 保存后重载 → 外部策略变化，草稿跟随（避免页面状态与账本分叉）
  useEffect(() => { setDraft(policy); }, [policy]);

  const dirty = draft.enabled !== policy.enabled
    || draft.window_days !== policy.window_days
    || draft.reject_downgrade_threshold !== policy.reject_downgrade_threshold
    || draft.auto_mode !== policy.auto_mode;
  const pctText = typeof signal?.reject_ratio === 'number' ? `${Math.round(signal.reject_ratio * 100)}%` : '未记录';
  const evidenceText = typeof signal?.evidence_thin === 'number' ? `${signal.evidence_thin} 次` : '未记录';
  const rejectedText = typeof signal?.rejected_mem_ids === 'number' ? `${signal.rejected_mem_ids} 条` : '未记录';
  const rejectCountText = typeof signal?.verdicts?.reject === 'number' ? String(signal.verdicts.reject) : '未记录';
  const valid = Number.isInteger(draft.window_days)
    && draft.window_days >= POLICY_WINDOW_MIN && draft.window_days <= POLICY_WINDOW_MAX
    && Number.isInteger(draft.reject_downgrade_threshold)
    && draft.reject_downgrade_threshold >= POLICY_THRESHOLD_MIN
    && draft.reject_downgrade_threshold <= POLICY_THRESHOLD_MAX;

  return (
    <div className="card" data-testid="feedback-loop-card">
      <div className="card-hd">
        <h2>反馈闭环</h2><span className={`badge ${policy.enabled ? 'ok' : 'plain'}`}>{policy.enabled ? '已启用' : '未启用'}</span>
        <span className="right">拒绝累计 → 降档</span>
      </div>
      <label className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
        <span>启用拒绝降档</span>
        <input type="checkbox" className="switch" data-testid="feedback-enabled" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
      </label>
      <div className="field-grid">
        <label className="fitem">
          <span>窗口（天）</span>
          <span className="field"><input type="number" min={POLICY_WINDOW_MIN} max={POLICY_WINDOW_MAX} data-testid="feedback-window" value={draft.window_days} onChange={(e) => setDraft({ ...draft, window_days: Number(e.target.value) })} /></span>
        </label>
        <label className="fitem">
          <span>阈值（次）</span>
          <span className="field"><input type="number" min={POLICY_THRESHOLD_MIN} max={POLICY_THRESHOLD_MAX} data-testid="feedback-threshold" value={draft.reject_downgrade_threshold} onChange={(e) => setDraft({ ...draft, reject_downgrade_threshold: Number(e.target.value) })} /></span>
        </label>
      </div>
      {!valid && <div className="note" data-testid="feedback-invalid">窗口 1–365 天 · 阈值 1–50 次</div>}
      <label className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
        <span>自动回显反馈</span>
        <span className="field">
          <select
            data-testid="feedback-auto-mode"
            value={draft.auto_mode}
            onChange={(e) => setDraft({ ...draft, auto_mode: e.target.value as FeedbackPolicy['auto_mode'] })}
          >
            <option value="active">active（自动采信，正向只写弱标签）</option>
            <option value="shadow">shadow（只算不写，观察）</option>
            <option value="off">off（不跑自动裁决）</option>
          </select>
        </span>
      </label>
      <div className="form-foot">
        <span className="foot" data-testid="feedback-policy-state">
          {policy.enabled ? '已启用' : '未启用（默认）'} · 窗口 {policy.window_days} 天 · 阈值 {policy.reject_downgrade_threshold} 次 · 自动 {policy.auto_mode}
        </span>
        <span className="right"><button className="btn primary sm" data-testid="feedback-save" disabled={!dirty || !valid} onClick={() => onSave(draft)}>保存策略</button></span>
      </div>
      <div className="signal-grid" data-testid="feedback-signal">
        {signal ? (
          <>
            <div className="signal"><label>召回</label><b>{signal.recalls}<em>次</em></b></div>
            <div className="signal"><label>拒绝占比</label><b className="warn">{pctText}</b></div>
            <div className="signal"><label>证据不足</label><b>{evidenceText}</b></div>
            <div className="signal"><label>被拒记忆</label><b>{rejectedText}</b></div>
            <div className="foot">
              召回 {signal.recalls} 次 · 拒绝 {rejectCountText} · 拒绝占比 {pctText} · {fmtTime(signal.at)}
            </div>
          </>
        ) : (
          <span className="note" data-testid="feedback-signal-empty">暂无数据：尚无净化周期信号审计。</span>
        )}
      </div>
    </div>
  );
}
