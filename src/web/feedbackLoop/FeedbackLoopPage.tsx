// 反馈闭环验收看板 · 一页 UI（只读）
// 数据全部来自本机账本：audit.jsonl（召回/反馈/生长）+ memories 表（生命周期分布）+ growth:v1 配置
// + gcFull(dry_run=true) 真实演算。取不到的分母显示「不可核算」，绝不补 0、不造演示值。
import { useCallback, useEffect, useState } from 'react';
import { getKernel, getKernelStorage } from '../kernel.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { uiLog } from '../shared/actionLog.ts';
import { collectFeedbackLoopSnapshot, type FeedbackLoopSnapshot, type MetricValue } from './metrics.ts';
import './feedbackLoopPage.css';

const QUALITY_LABEL: Record<MetricValue['quality'], string> = {
  actual: '账本实数', derived: '派生', estimated: '估算', unavailable: '不可用',
};

function fmt(value: number | null, unit: MetricValue['unit']): string {
  if (value === null) return '不可核算';
  return unit === 'percent' ? `${value}%` : value.toLocaleString('zh-CN');
}

function toneOf(metricKey: string, m: MetricValue): 'ok' | 'warn' | 'bad' | 'muted' {
  if (m.quality === 'unavailable' || m.value === null) return 'muted';
  const v = m.value;
  switch (metricKey) {
    case 'coverage': return v >= 15 ? 'ok' : v > 0 ? 'warn' : 'bad';
    case 'strong_labels': return v >= 100 ? 'ok' : v > 0 ? 'warn' : 'bad';
    case 'evidence_thin': return v <= 5 ? 'ok' : v <= 10 ? 'warn' : 'bad';
    case 'reject_rate': return v <= 10 ? 'ok' : v <= 20 ? 'warn' : 'bad';
    case 'attributable': return v >= 100 ? 'ok' : 'bad';
    case 'feedback_driven_purification': return v >= 1 ? 'ok' : 'warn';
    case 'implicit_capture': return v > 0 ? 'ok' : 'warn';
    case 'board_applied': return v > 0 ? 'ok' : 'muted';
    case 'board_rolled_back': return v > 0 ? 'warn' : 'ok';
    case 'board_candidate': return v > 0 ? 'warn' : 'ok';
    default: return 'ok';
  }
}

export function FeedbackLoopPage() {
  useHostTheme();
  const [snap, setSnap] = useState<FeedbackLoopSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const storage = getKernelStorage();
      const ma = getKernel();
      const next = await collectFeedbackLoopSnapshot(
        storage,
        () => ma.gcFull({ project_id: 'P1', dry_run: true }) as Promise<{ report?: Record<string, number> }>,
      );
      setSnap(next);
      setError(null);
      uiLog('ui', 'feedback-loop:loaded', { metrics: next.metrics.length });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="fl-page">
      <header className="fl-head">
        <div>
          <h1>反馈闭环验收看板</h1>
          <p>
            口径：召回回显反馈 → 事件 → 净化/生长提案 → 生命周期执行；数字取自本机账本，缺数据一律显示「不可核算」。
            {snap && <> · 统计窗口 {snap.windowDays} 天 · 生成于 {new Date(snap.generatedAt).toLocaleString('zh-CN', { hour12: false })}</>}
          </p>
        </div>
        <button type="button" className="fl-btn" onClick={() => void load()} disabled={busy}>
          {busy ? '读取中…' : '刷新读数'}
        </button>
      </header>

      {error && <div className="fl-notice bad" role="alert">读取失败：{error}</div>}

      {!snap && !error && <div className="fl-notice">正在读取账本…</div>}

      {snap && (
        <>
          <section className="fl-grid">
            {snap.metrics.map((m) => (
              <article key={m.key} className={`fl-card tone-${toneOf(m.key, m.metric)}`}>
                <header>
                  <span className="fl-label">{m.label}</span>
                  <span className="fl-target">目标 {m.target}</span>
                </header>
                <div className="fl-value">{fmt(m.metric.value, m.metric.unit)}</div>
                <div className="fl-meta">
                  <span className={`fl-tag ${m.metric.quality}`}>{QUALITY_LABEL[m.metric.quality]}</span>
                  <span>{m.metric.source}</span>
                </div>
                <p className="fl-note">{m.note}</p>
                {m.metric.reason && <p className="fl-reason">原因：{m.metric.reason}</p>}
              </article>
            ))}
          </section>

          <section className="fl-row">
            <article className="fl-card wide">
              <header><span className="fl-label">记忆生命周期分布</span><span className="fl-tag actual">账本实数</span></header>
              <ul className="fl-bars">
                {snap.lifecycle.map((row) => {
                  const max = Math.max(1, ...snap.lifecycle.map((x) => x.count));
                  return (
                    <li key={row.cls}>
                      <span className="fl-cls">{row.cls}</span>
                      <span className="fl-bar"><i style={{ width: `${Math.round((row.count / max) * 100)}%` }} /></span>
                      <span className="fl-count">{row.count.toLocaleString('zh-CN')}</span>
                    </li>
                  );
                })}
              </ul>
              <p className="fl-note">
                合计 {snap.lifecycle.reduce((s, x) => s + x.count, 0).toLocaleString('zh-CN')} 条；档位迁移由衰减周期与反馈降档共同驱动。
              </p>
            </article>

            <article className="fl-card wide">
              <header><span className="fl-label">当前策略状态</span><span className={`fl-tag ${snap.policy.source === 'growth:v1' ? 'actual' : 'unavailable'}`}>{snap.policy.source === 'growth:v1' ? 'growth:v1' : '默认值（未保存）'}</span></header>
              <dl className="fl-dl">
                <div><dt>反馈降档策略</dt><dd>{snap.policy.enabled ? '已启用' : '未启用（仅记录事件，不改档位）'}</dd></div>
                <div><dt>统计窗口</dt><dd>{snap.policy.windowDays} 天</dd></div>
                <div><dt>降档阈值</dt><dd>{snap.policy.rejectDowngradeThreshold} 次 reject</dd></div>
                <div><dt>进化模式</dt><dd>{snap.policy.evolutionMode}</dd></div>
                <div><dt>召回权重</dt><dd>f {snap.policy.weights.w_f} · i {snap.policy.weights.w_i} · c {snap.policy.weights.w_c} · a {snap.policy.weights.w_a}</dd></div>
                <div><dt>净化演算</dt><dd>{snap.purification.error ? `不可用：${snap.purification.error}` : 'gcFull(dry_run=true) 已演算，零写入'}</dd></div>
              </dl>
            </article>
          </section>

          <section className="fl-card wide fl-board-wrap">
            <header>
              <span className="fl-label">生命周期四列：候选 → 批准 → 生效 → 回滚</span>
              <span className="fl-tag derived">派生 + 账本实数</span>
            </header>
            <div className="fl-board">
              {snap.lifecycleBoard.columns.map((col) => (
                <div key={col.key} className={`fl-col fl-col-${col.key}`}>
                  <div className="fl-col-head">{col.label}</div>
                  <div className={`fl-col-value tone-${toneOf(`board_${col.key}`, col.metric)}`}>
                    {fmt(col.metric.value, col.metric.unit)}
                  </div>
                  <div className="fl-meta"><span className={`fl-tag ${col.metric.quality}`}>{QUALITY_LABEL[col.metric.quality]}</span></div>
                  <p className="fl-note">{col.note}</p>
                </div>
              ))}
            </div>
            <p className="fl-note">
              阻断 {snap.lifecycleBoard.blocked}（含 locked/pinned 候选与执行拒绝） · 冲突 {snap.lifecycleBoard.conflict}（目标版本已变，绝不覆盖） ·
              审批签名覆盖 {snap.lifecycleBoard.signature.signed}/{snap.lifecycleBoard.signature.signed + snap.lifecycleBoard.signature.unsigned}
              （未签名 {snap.lifecycleBoard.signature.unsigned} 条：执行器尚未开启 requireSignature，属当前真实状态）
            </p>
          </section>

          <p className="fl-foot">
            说明：反馈覆盖率 = 窗口内被反馈归因的召回 / 总召回；强标签只数显式 recall_feedback；
            implicit 弱信号不计入强标签；净化数字来自 dry-run 演算，与桌面端 02:00 cron 是两条独立入口，勿同时执行以免双计。
          </p>
        </>
      )}
    </div>
  );
}
