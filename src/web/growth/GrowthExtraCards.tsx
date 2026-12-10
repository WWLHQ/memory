// 净化生长页 · 设计稿补齐的只读卡片（阈值 / 红线 / 漂移 / 回诊 / 约束 / 成长审计）。
import { useState } from 'react';
import { recallDrift } from './evolutionTimeline.ts';
import type { DimWeights, LayerThresholds, RecallWeights, RegressionRecord } from './types.ts';
import type { ActivityKind, ActivityRow } from './growthActivity.ts';
import type { EvolutionConfig } from '../../shared/growthConfig.ts';

const LAYERS = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function fmtTime(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '时间未记录';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '时间未记录';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function signed(v: number, digits = 3): string {
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`;
}

function badge(ok: boolean, text: string) {
  return <span className={`badge ${ok ? 'ok' : 'warn'}`}>{text}</span>;
}

export function ThresholdCard({ thresholds }: { thresholds: LayerThresholds }) {
  return (
    <div className="card" data-testid="threshold-card">
      <div className="card-hd">
        <h2>判重阈值</h2>
        <span className="badge plain">6 层</span>
        <span className="right">由浅到深 6 层</span>
      </div>
      <div className="layer-grid">
        {LAYERS.map((l) => (
          <div className="layer" key={l}>
            <span>第{l.slice(1)}层</span>
            <b>{thresholds[l].toFixed(2)}</b>
            <i style={{ width: `${thresholds[l] * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="foot">范围 0–1 · 逐层单调不减。</div>
    </div>
  );
}

export function RedlineCard({
  weights, thresholds, thresholdOk, scheduleOk, audit,
}: {
  weights: DimWeights;
  thresholds: LayerThresholds;
  thresholdOk: boolean;
  scheduleOk: boolean;
  audit: { requestId?: string }[];
}) {
  const sum = Object.values(weights).reduce((a, v) => a + v, 0);
  const weightOk = Math.abs(sum - 1) <= 1e-6;
  const traceable = audit.length === 0
    ? '无审计记录'
    : audit.every((a) => typeof a.requestId === 'string' && a.requestId.length > 0)
      ? '可回查'
      : '存在缺审计号';
  const auditVerified = audit.length > 0 && traceable === '可回查';
  const rows: Array<[string, string, boolean | null]> = [
    ['五维权重和', sum.toFixed(3), weightOk],
    ['逐层阈值单调', `${thresholds.L1.toFixed(2)} → ${thresholds.L6.toFixed(2)}（由浅到深）`, thresholdOk],
    ['衰减调度保留', '每日 02:00', scheduleOk],
    ['审计可回查', traceable, audit.length === 0 ? null : traceable === '可回查'],
    ['空账本不补零', '按空态展示', true],
  ];
  const hardOk = weightOk && thresholdOk && scheduleOk;
  const allOk = hardOk && auditVerified;
  return (
    <div className="card" data-testid="growth-sec-check">
      <div className="card-hd">
        <h2>红线自检</h2>
        <span className={`badge ${allOk ? 'ok' : 'warn'}`}>{allOk ? '通过' : hardOk ? '待验证' : '待修正'}</span>
        <span className="right">只读</span>
      </div>
      <div className="line-list">
        {rows.map(([k, v, ok]) => (
          <div className="row" key={k}>
            <span className="k">{k}</span>
            <span className="v">{v} {ok === null ? <span className="badge plain">未验证</span> : badge(ok, ok ? '通过' : '检查')}</span>
          </div>
        ))}
      </div>
      <div className="note" data-testid="redline-status">
        权重和 {sum.toFixed(3)} {weightOk ? '✓' : '✗'} · 阈值单调 {thresholdOk ? '✓' : '✗'}
        {' '}· 调度 {scheduleOk ? '合法 ✓' : '待修正'} · 审计 {auditVerified ? '可回查 ✓' : '未验证'}
      </div>
    </div>
  );
}

export function DriftCard({
  current, baseline, maxDrift,
}: {
  current: RecallWeights;
  baseline: RecallWeights;
  maxDrift: number;
}) {
  const drift = recallDrift(current, baseline);
  const maxAbs = Math.max(0.01, ...drift.map((r) => Math.abs(r.drift)));
  const cumulative = drift.reduce((a, r) => a + Math.abs(r.drift), 0);
  return (
    <div className="card" data-testid="drift-card">
      <div className="card-hd">
        <h2>参数漂移</h2>
        <span className="badge plain">当前 − 基准</span>
        <span className="right">上限 {maxDrift.toFixed(2)}</span>
      </div>
      {drift.map((r) => (
        <div className="drift-row" key={r.key}>
          <span className="k">{r.label}</span>
          <div className="drift-bar">
            <i className="mid" />
            <i
              style={{
                left: r.drift >= 0 ? '50%' : undefined,
                right: r.drift < 0 ? '50%' : undefined,
                width: `${Math.min(50, (Math.abs(r.drift) / maxAbs) * 50)}%`,
                background: Math.abs(r.drift) < 1e-9 ? 'var(--line)' : r.drift > 0 ? 'var(--ok)' : 'var(--err)',
              }}
            />
          </div>
          <span className={`v ${r.drift > 0 ? 'up' : r.drift < 0 ? 'down' : ''}`}>{signed(r.drift)}</span>
        </div>
      ))}
      <div className="cum">
        <span>累计漂移</span>
        <span className="bar"><i style={{ width: `${Math.min(100, (cumulative / Math.max(1e-9, maxDrift)) * 100)}%` }} /></span>
        <b>{cumulative.toFixed(2)} / {maxDrift.toFixed(2)}</b>
      </div>
    </div>
  );
}

export function RollbackPlanCard({
  records, currentHitRate,
}: {
  records: RegressionRecord[];
  currentHitRate: number;
}) {
  const withPlan = records.find((r) => r.rollbackPlan);
  const plan = withPlan?.rollbackPlan;
  return (
    <div className="card" data-testid="rollback-plan-card">
      <div className="card-hd">
        <h2>回诊计划</h2>
        {plan ? <span className="badge warn">{fmtTime(plan.due_at)}</span> : <span className="badge plain">暂无</span>}
        <span className="right">采纳时锁定</span>
      </div>
      {plan ? (
        <div className="kv-list">
          <div className="kv"><span className="k">到期</span><span className="v">{fmtTime(plan.due_at)}</span></div>
          <div className="kv"><span className="k">最少样本</span><span className="v">{plan.min_samples} 条</span></div>
          <div className="kv"><span className="k">当前命中率</span><span className="v">{currentHitRate.toFixed(3)}</span></div>
          <div className="kv"><span className="k">回滚线</span><span className="v">{signed(-plan.max_drop)}</span></div>
        </div>
      ) : (
        <div className="note">尚无已采纳且携带回诊计划的记录。</div>
      )}
    </div>
  );
}

export function RunConstraintsCard({ evolution }: { evolution: EvolutionConfig }) {
  return (
    <div className="card" data-testid="run-constraints-card">
      <div className="card-hd">
        <h2>运行约束</h2>
        <span className="badge plain">护栏</span>
      </div>
      <div className="kv-list">
        <div className="kv"><span className="k">回诊等待</span><span className="v">{evolution.rollback.after_days} 天</span></div>
        <div className="kv"><span className="k">最少召回</span><span className="v">{evolution.rollback.min_recalls} 次</span></div>
        <div className="kv"><span className="k">单次步长</span><span className="v">≤ {evolution.guard.max_step}</span></div>
        <div className="kv"><span className="k">冷却期</span><span className="v">{evolution.guard.cooldown_days} 天</span></div>
        <div className="kv"><span className="k">漂移上限</span><span className="v">{evolution.guard.max_drift}</span></div>
      </div>
    </div>
  );
}

const AUDIT_FILTERS: Array<{ key: 'all' | ActivityKind; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'dedup', label: '净化' },
  { key: 'regress', label: '回归' },
  { key: 'evolve', label: '进化' },
  { key: 'schedule', label: '调度' },
];

export function GrowthAuditTable({ rows }: { rows: ActivityRow[] }) {
  const [filter, setFilter] = useState<'all' | ActivityKind>('all');
  const shown = (filter === 'all' ? rows : rows.filter((r) => r.kind === filter)).slice(0, 20);
  return (
    <div className="card" data-testid="growth-audit-table">
      <div className="card-hd">
        <h2>成长审计</h2>
        <span className="count">{shown.length} / {rows.length}</span>
        <div className="right audit-tools">
          {AUDIT_FILTERS.map((f) => (
            <button
              key={f.key} className={`fchip${filter === f.key ? ' on' : ''}`}
              data-testid={`audit-filter-${f.key}`} onClick={() => setFilter(f.key)}
            >{f.label}</button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <div className="p0-empty dashed" data-testid="growth-audit-empty">账本暂无成长审计。</div>
      ) : (
        <table className="ltable" data-testid="growth-audit-rows">
          <thead><tr><th>时间</th><th>事件</th><th>对象</th><th>结果</th><th>审计号</th></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} data-testid={`activity-${r.id}`}>
                <td>{fmtTime(r.ts)}</td>
                <td>{r.title}</td>
                <td>{r.target}</td>
                <td>{r.result}</td>
                <td className="mono" title={r.requestId}>{r.requestId}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
