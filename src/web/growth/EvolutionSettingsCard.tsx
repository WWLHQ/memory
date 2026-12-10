// M0-5：自生长进化设置卡 —— 频率可改（周期/时间）+ 参数可配 + 可行性预测。
// 让用户在「调度」页签内一站式调控进化节奏，并能感知当前配置是否足够触发进化。
import { useEffect, useState } from 'react';
import type { AuditRecord } from '../../core/memagent/types.ts';
import {
  EVOLUTION_MODES, SCHEDULE_KEYS, SCHEDULE_TASKS,
  type EvolutionConfig, type EvolutionMode, type ScheduleExprCheck, type ScheduleExprs, type ScheduleKey,
  validateScheduleExpr, resolveScheduleExpr,
} from '../../shared/growthConfig.ts';
import { nextDue } from '../../shared/cron.ts';

const SAMPLE_ACTIONS = new Set(['insufficient_samples', 'weight_regression', 'weight_tuned']);
const TZ_OFFSET_MIN = 480;

/** 下拉选项出中文（2026-11-14：UI 不上屏 off/suggest/auto 这类枚举值） */
const MODE_LABEL: Record<EvolutionMode, string> = {
  off: '关闭（不运行）',
  suggest: '只出建议（不自动改配置）',
  auto: '自动采纳（过门槛与护栏才写）',
};

function modeHint(m: EvolutionMode): string {
  // M5-2：off 现在连手动触发也零审计（与 M3-8「off 零审计」同口径），文案必须同步，否则页面撒谎
  if (m === 'off') return '关闭：进化轮与回诊都不运行，手动触发也不产记录';
  if (m === 'auto') return '自动：达门槛且过护栏才自动采纳参数；不达标保持原配置';
  return '建议：只产建议、不自动落地（默认，与改造前一致）';
}

function fmtLocal(ts: number | null): string {
  if (ts == null) return '不可达';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

interface NumFieldProps {
  testid: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}

function NumField({ testid, label, value, min, max, step, onChange }: NumFieldProps) {
  return (
    <label className="row" style={{ gap: 6, alignItems: 'center' }}>
      <span>{label}</span>
      <input
        data-testid={testid} type="number" value={value} min={min} max={max} step={step ?? 1}
        onChange={(e) => {
          if (e.target.value === '') return;
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(n);
        }}
      />
    </label>
  );
}

/**
 * 可行性：只读**最近一次回归审计**里的真实 counts（total/negatives）。
 * 不能用「审计条数」当样本数，也不能把多次审计的 negatives 累加（那是重复计数）。
 */
function latestRegressionCounts(audit: AuditRecord[]): { total: number; neg: number; windowDays: number } | null {
  const latest = audit
    .filter((a) => SAMPLE_ACTIONS.has(a.action))
    .slice()
    .sort((a, b) => b.ts - a.ts)[0];
  if (!latest) return null;
  const d = latest.detail as Record<string, unknown> | undefined;
  const c = d?.counts as Record<string, unknown> | undefined;
  const total = typeof d?.total === 'number' ? d.total : (typeof c?.total === 'number' ? c.total : undefined);
  const neg = typeof d?.negatives === 'number' ? d.negatives : (typeof c?.negatives === 'number' ? c.negatives : undefined);
  const windowDays = typeof d?.window_days === 'number' ? d.window_days : (typeof c?.window_days === 'number' ? c.window_days : undefined);
  return total !== undefined && neg !== undefined
    ? { total, neg, windowDays: windowDays ?? 0 }
    : null;
}

export function EvolutionSettingsCard({
  evolution, scheduleExprs, audit, onSave,
}: {
  evolution: EvolutionConfig;
  scheduleExprs: ScheduleExprs;
  audit: AuditRecord[];
  onSave: (evolution: EvolutionConfig, exprs: ScheduleExprs) => void;
}) {
  const [draftE, setDraftE] = useState<EvolutionConfig>(evolution);
  const [draftX, setDraftX] = useState<ScheduleExprs>(scheduleExprs);
  const [saved, setSaved] = useState<string | null>(null);

  // props 重载（保存后 GrowthPage setEvolution/setScheduleExprs）时同步草稿，避免显示与实际不符
  useEffect(() => { setDraftE(evolution); setDraftX(scheduleExprs); }, [evolution, scheduleExprs]);

  const exprChecks = SCHEDULE_KEYS.reduce((acc, k) => {
    acc[k] = validateScheduleExpr(k, draftX[k]);
    return acc;
  }, {} as Record<ScheduleKey, ScheduleExprCheck>);
  const exprAllOk = SCHEDULE_KEYS.every((k) => exprChecks[k].ok);

  const f = latestRegressionCounts(audit);
  const needTotal = f ? Math.max(0, draftE.min_samples.dedup_total - f.total) : null;
  const needNeg = f ? Math.max(0, draftE.min_samples.dedup_negatives - f.neg) : null;

  const patchE = (p: Partial<EvolutionConfig>) => { setDraftE((d) => ({ ...d, ...p })); setSaved(null); };
  const patchWin = (p: Partial<EvolutionConfig['window']>) => { setDraftE((d) => ({ ...d, window: { ...d.window, ...p } })); setSaved(null); };
  const patchRollback = (p: Partial<EvolutionConfig['rollback']>) => { setDraftE((d) => ({ ...d, rollback: { ...d.rollback, ...p } })); setSaved(null); };
  const patchGuard = (p: Partial<EvolutionConfig['guard']>) => { setDraftE((d) => ({ ...d, guard: { ...d.guard, ...p } })); setSaved(null); };
  const patchMin = (p: Partial<EvolutionConfig['min_samples']>) => { setDraftE((d) => ({ ...d, min_samples: { ...d.min_samples, ...p } })); setSaved(null); };
  const patchExpr = (k: ScheduleKey, v: string) => { setDraftX((x) => ({ ...x, [k]: v })); setSaved(null); };

  const doSave = () => { if (!exprAllOk) return; onSave(draftE, draftX); setSaved('已保存'); };

  return (
    <div className="card" data-testid="evolution-settings-card">
      <div className="card-hd">
        <h2>进化设置</h2><span className="badge plain">{MODE_LABEL[draftE.mode].split('（')[0]}</span>
        <span className="right">频率与护栏</span>
      </div>
      <div className="note">默认只出建议；自动采纳需显式开启。</div>

      <div className="fitem" style={{ marginTop: 8, gridTemplateColumns: '72px 1fr' }}>
        <span>进化总闸</span>
        <select data-testid="evolution-mode" value={draftE.mode} onChange={(e) => patchE({ mode: e.target.value as EvolutionMode })}>
          {EVOLUTION_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
      </div>
      <div className="note" data-testid="evolution-mode-hint">{modeHint(draftE.mode)}</div>

      <div style={{ marginTop: 12 }}>
        <b>调度频率（可改）</b>
        <div className="note" data-testid="expr-format-hint" style={{ marginTop: 2 }}>
          输入是 5 段式 cron：<b>分 时 日 月 周</b>，<b>*</b> 表示「任意」。
          例：<code>0 2 * * *</code> = 每天 02:00（分 0、时 2，日 / 月 / 周任意）。
        </div>
        {SCHEDULE_TASKS.map((t) => {
          const check = exprChecks[t.key];
          const next = nextDue(resolveScheduleExpr(t.key, draftX), Date.now(), TZ_OFFSET_MIN);
          return (
            <div key={t.key} className="sched-edit">
              <span className="k">{t.label}{t.required ? '（必跑）' : ''}</span>
              <span className="field"><input
                data-testid={`expr-input-${t.key}`} value={draftX[t.key]}
                onChange={(e) => patchExpr(t.key, e.target.value)}
                style={{ borderColor: check.ok ? undefined : 'var(--danger,#ff5d5d)' }}
              /></span>
              <span data-testid={`expr-check-${t.key}`} className={check.ok ? 'hint' : 'hint down'}>
                {check.ok ? `下次约 ${fmtLocal(next)}` : check.reason}
              </span>
            </div>
          );
        })}
      </div>

      <div className="row" style={{ marginTop: 12, gap: 16, flexWrap: 'wrap' }}>
        <NumField testid="window-dedup-days" label="判重窗口(天)" value={draftE.window.dedup_days} min={1} max={180} onChange={(v) => patchWin({ dedup_days: v })} />
        <NumField testid="window-recall-days" label="召回窗口(天)" value={draftE.window.recall_days} min={1} max={90} onChange={(v) => patchWin({ recall_days: v })} />
        <NumField testid="window-dispatch-days" label="分流窗口(天)" value={draftE.window.dispatch_days} min={1} max={365} onChange={(v) => patchWin({ dispatch_days: v })} />
        <NumField testid="sample-top-n" label="采样条数" value={draftE.sample_top_n} min={10} max={50} onChange={(v) => patchE({ sample_top_n: v })} />
        {/* OPT-5：建议有效期（1–90，默认 14）。过期后 adopt 默认拒绝，需强制采纳（护栏仍生效） */}
        <NumField testid="suggestion-ttl-days" label="建议有效期(天)" value={draftE.suggestion_ttl_days} min={1} max={90} onChange={(v) => patchE({ suggestion_ttl_days: v })} />
      </div>
      <div className="note" data-testid="suggestion-ttl-hint">建议自产出日起 {draftE.suggestion_ttl_days} 天内可直接采纳；过期后默认拒绝，需强制采纳（护栏与冷却期仍生效）。</div>

      <div className="row" style={{ marginTop: 8, gap: 16, flexWrap: 'wrap' }}>
        <NumField testid="rollback-after-days" label="回滚天数" value={draftE.rollback.after_days} min={1} max={90} onChange={(v) => patchRollback({ after_days: v })} />
        <NumField testid="rollback-min-recalls" label="回滚最少召回" value={draftE.rollback.min_recalls} min={0} max={10000} onChange={(v) => patchRollback({ min_recalls: v })} />
        <NumField testid="rollback-max-drop" label="回滚跌破" value={draftE.rollback.max_drop} min={0.01} max={0.20} step={0.01} onChange={(v) => patchRollback({ max_drop: v })} />
      </div>

      <details className="row" style={{ marginTop: 8 }} data-testid="evolution-advanced">
        <summary>高级（最小样本 / 护栏）</summary>
        <div className="row" style={{ gap: 16, flexWrap: 'wrap', marginTop: 8 }}>
          <NumField testid="min-dedup-total" label="最小样本(总)" value={draftE.min_samples.dedup_total} min={1} max={10000} onChange={(v) => patchMin({ dedup_total: v })} />
          <NumField testid="min-dedup-neg" label="最小负例" value={draftE.min_samples.dedup_negatives} min={1} max={10000} onChange={(v) => patchMin({ dedup_negatives: v })} />
          <NumField testid="min-recall-count" label="最小召回次数" value={draftE.min_samples.recall_count} min={1} max={10000} onChange={(v) => patchMin({ recall_count: v })} />
          <NumField testid="min-recall-tagged" label="最小带标签" value={draftE.min_samples.recall_tagged} min={1} max={10000} onChange={(v) => patchMin({ recall_tagged: v })} />
          <NumField testid="min-dispatch-tagged" label="分流最小标注" value={draftE.min_samples.dispatch_tagged} min={1} max={100} onChange={(v) => patchMin({ dispatch_tagged: v })} />
          <NumField testid="rollback-dispatch-max-drop" label="分流回诊跌幅" value={draftE.rollback.mode_dispatch_max_drop} min={0.05} max={0.30} step={0.01} onChange={(v) => patchRollback({ mode_dispatch_max_drop: v })} />
          <NumField testid="guard-cooldown" label="冷却(天)" value={draftE.guard.cooldown_days} min={1} max={90} onChange={(v) => patchGuard({ cooldown_days: v })} />
          <NumField testid="guard-max-step" label="最大步长" value={draftE.guard.max_step} min={0.01} max={0.20} step={0.01} onChange={(v) => patchGuard({ max_step: v })} />
          <NumField testid="guard-max-drift" label="最大漂移" value={draftE.guard.max_drift} min={0.05} max={0.50} step={0.01} onChange={(v) => patchGuard({ max_drift: v })} />
        </div>
      </details>

      <div data-testid="feasibility" style={{ marginTop: 10 }}>
        {!f ? (
          <div className="note">可行性：尚无回归样本审计，无法判断样本缺口。</div>
        ) : (
          <>
            <div className="prog">
              <span className="k">判重样本</span>
              <div className="bar"><i style={{ width: `${Math.min(100, (f.total / Math.max(1, draftE.min_samples.dedup_total)) * 100)}%` }} /></div>
              <span className="v">{f.total} / {draftE.min_samples.dedup_total}</span>
            </div>
            <div className="prog">
              <span className="k">负例</span>
              <div className="bar"><i style={{ width: `${Math.min(100, (f.neg / Math.max(1, draftE.min_samples.dedup_negatives)) * 100)}%` }} /></div>
              <span className="v">{f.neg} / {draftE.min_samples.dedup_negatives}</span>
            </div>
            <div className="note" style={{ marginTop: 6 }}>
              {needTotal === 0 && needNeg === 0
                ? '已达最小样本，下次回归可评估。'
                : `距最小样本还差 ${needTotal} 条 / 负例 ${needNeg} 条。`}
              {f.windowDays > 0 ? ` 最近审计窗口 ${f.windowDays} 天。` : ''}
            </div>
          </>
        )}
      </div>

      <div className="row" style={{ marginTop: 10, gap: 12, alignItems: 'center' }}>
        <button className="btn" data-testid="evolution-save" disabled={!exprAllOk} onClick={doSave}>保存进化设置</button>
        {saved && <span className="dim" data-testid="evolution-saved">{saved}</span>}
      </div>
    </div>
  );
}
