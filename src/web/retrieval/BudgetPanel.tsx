// REQ-012 T5 右侧栏三块：Token 预算（R9 三档 + 分段量表）· 召回漏斗 · 裁剪明细。
// 拆成三个独立卡片导出，页面按需要排序（预算 → 最近召回 → 漏斗 → 裁剪明细）；
// BudgetPanel 仍保留为三者叠放的兼容壳。
// 所有数字来自内核真实计数（payload / scanned / background / injected / trimmed）；
// 审计快照里没采集的字段一律不渲染该行，不写「—」冒充读数，也不拿命中数冒充注入条数。
import type { BudgetData } from './types.ts';
import { BUDGET_HARD, budgetUsageLevel } from './logic.ts';

/** 场景上限卡的三段：<60% 正常 · 60–85% 警戒 · >85% 已超限 */
const SAFE_PCT = 60;
const WARN_PCT = 85;

interface BudgetProps {
  data: BudgetData;
  /** 数据来源标注（本次召回 / 最近一次召回 + 时间），保证读者不会把历史当本次 */
  sourceNote?: string;
  onOpenSource?: () => void;
  /** 审计快照没有「场景裁剪后的注入集」，改看内核合计 / 硬熔断 */
  kernelScope?: boolean;
}

/** Token 预算卡：payload 占比 + R9 分段量表 */
export function TokenBudgetCard({ data, sourceNote, onOpenSource, kernelScope = false }: BudgetProps) {
  const hardCap = data.hard_cap_tokens ?? BUDGET_HARD;
  const sceneCap = data.budget_tokens && data.budget_tokens > 0 ? data.budget_tokens : BUDGET_HARD;
  const cap = kernelScope ? hardCap : sceneCap;
  // 本次：场景上限裁剪后的注入集；审计快照：内核合计（payload + 背景）对硬熔断
  const used = Math.max(0, kernelScope
    ? data.injected_total_tokens ?? data.payload_tokens
    : data.injected_tokens ?? data.injected_total_tokens ?? data.payload_tokens);
  const remaining = Math.max(0, cap - used);
  const pct = Math.min(100, Math.round((used / cap) * 100));
  const level = budgetUsageLevel(pct);
  const levelLabel = level === 'ok' ? '正常' : level === 'warn' ? '警戒' : used > cap ? '已超限' : '接近上限';

  return (
    <section className="ret-card ret-budget" data-testid="budget-panel">
      <div className="ret-budget-hd">
        <h3>Token 预算</h3>
        <span className={`ret-level ${level}`} data-testid="budget-level">
          {levelLabel}
        </span>
      </div>

      {sourceNote && (
        <div className="ret-budget-src" data-testid="budget-source">
          {sourceNote}
          {onOpenSource && (
            <button type="button" className="ret-linkbtn" data-testid="budget-source-open" onClick={onOpenSource}>
              按 id 查审计 →
            </button>
          )}
        </div>
      )}

      <div className="ret-budget-nums">
        <div><span>{kernelScope ? '内核注入' : '已注入'}</span><b className="mono">{used}</b></div>
        <div><span>{kernelScope ? '内核上限' : '本次上限'}</span><b className="mono">{cap}</b></div>
        <div><span>剩余</span><b className="mono">{remaining}</b></div>
      </div>

      <div className="ret-budget-pct" data-testid="budget-pct">
        <b>{pct}</b><span>%</span>
      </div>

      <div className="ret-budget-track" title={`实际注入占本次上限 ${cap}t`}>
        <i className={`ret-budget-fill ${level}`} style={{ width: `${pct}%` }} data-testid="budget-bar" />
      </div>

      <div className="ret-legend">
        <span className="safe">正常 &lt;{SAFE_PCT}%</span>
        <span className="warn">警戒 {SAFE_PCT}–{WARN_PCT}%</span>
        <span className="breach">超限 &gt;{WARN_PCT}%</span>
      </div>
      <div className="ret-budget-hard">内核硬熔断 {hardCap}t</div>

      {data.budget_breach && (
        <div className="ret-breach" data-testid="breach-detail">
          内核裁剪：{data.trimmed_tokens ? `${data.trimmed_tokens}t` : data.breach_detail?.join(' · ') ?? '未提供明细'}
        </div>
      )}
    </section>
  );
}

/** 召回漏斗：扫描 → 候选 → 注入（审计快照没有注入条数时如实写「命中」） */
export function FunnelCard({ data }: { data: BudgetData }) {
  const scanned = data.scanned_count;
  const candidates = data.background_count;
  const hits = data.stage1_count;
  const hasInjectedCount = data.injected_count !== undefined;
  const flowCount = data.injected_count ?? hits;
  const shown = (n: number | undefined) => n === undefined ? '未记录' : String(n);
  const barPct = (n: number | undefined) => (
    n !== undefined && scanned !== undefined && scanned > 0
      ? Math.min(100, Math.max(n > 0 ? 2 : 0, (n / scanned) * 100))
      : 0
  );

  return (
    <section className="ret-card ret-funnel-card" data-testid="funnel">
      <div className="ret-sec-hd"><h3>召回漏斗</h3><span className="ret-note">本轮</span></div>
      <div className="ret-funnel-row">
        <span className="ret-funnel-k">扫描</span>
        <span className="ret-funnel-track"><i style={{ width: `${barPct(scanned)}%` }} /></span>
        <span className="ret-funnel-n mono">{shown(scanned)}</span>
      </div>
      <div className="ret-funnel-row">
        <span className="ret-funnel-k">背景候选</span>
        <span className="ret-funnel-track"><i style={{ width: `${barPct(candidates)}%` }} /></span>
        <span className="ret-funnel-n mono">{shown(candidates)}</span>
      </div>
      <div className="ret-funnel-row">
        <span className="ret-funnel-k">{hasInjectedCount ? '注入' : '命中'}</span>
        <span className="ret-funnel-track"><i style={{ width: `${barPct(flowCount)}%` }} /></span>
        <span className="ret-funnel-n mono">{shown(flowCount)}</span>
      </div>
    </section>
  );
}

/** 裁剪明细：背景 / 命中 / 合计 + 熔断裁掉（有值才出行）+ 未注入条数（本次才知道） */
export function TrimCard({ data }: { data: BudgetData }) {
  // 内核合计对照硬熔断，不能拿场景上限（800/1200/…）当分母
  const hardCap = data.hard_cap_tokens ?? BUDGET_HARD;
  const used = Math.max(0, data.injected_total_tokens ?? data.payload_tokens);
  const pct = Math.min(100, Math.round((used / hardCap) * 100));
  const candidates = data.stage1_count;
  const background = data.background_tokens;
  const hitTokens = data.payload_tokens;
  const dropped = data.dropped_count;
  const trimmed = data.trimmed_tokens;
  const flowCount = data.injected_count ?? candidates;

  return (
    <section className="ret-card ret-trim" data-testid="trim-detail">
      <h3>裁剪明细</h3>
      <div className="ret-trim-line">
        项目背景 {background === undefined ? '未记录' : `${background}t`} · 命中 {candidates === undefined ? '未记录' : `${candidates} 条 ${hitTokens}t`}
      </div>
      <div className="ret-trim-line">
        合计 {used}t · 占硬熔断 {pct}%
      </div>
      {trimmed !== undefined && trimmed > 0 && (
        <div className="ret-trim-line muted" data-testid="trim-trimmed">熔断裁掉 {trimmed}t</div>
      )}
      {dropped !== undefined && (
        <div className="ret-trim-line muted" data-testid="trim-dropped">
          未注入 {dropped} 条（注入 {flowCount ?? '未记录'} 条）
        </div>
      )}
    </section>
  );
}

/** 兼容壳：三块按「预算 → 漏斗 → 裁剪明细」叠放 */
export function BudgetPanel({ data, sourceNote, onOpenSource }: BudgetProps) {
  return (
    <div className="ret-rail-stack">
      <TokenBudgetCard data={data} sourceNote={sourceNote} onOpenSource={onOpenSource} />
      <FunnelCard data={data} />
      <TrimCard data={data} />
    </div>
  );
}
