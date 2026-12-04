// 生命周期页（REQ-006 / P4）选中项详情：真实字段 + 状态迁移轨 + 回执。
// stale/deprecated 没有内核持久字段：stale 不展示为可迁移；deprecated 只由 merged_into 派生且只读。
import type { LifecycleRecord, MemoryStatus } from './types.ts';
import { canMigrate } from './logic.ts';
import { N_DAYS, M_DAYS } from './constants.ts';
import { isPersistedStatus, statusLabel, tempLabel } from './labels.ts';

export function LifecycleCard({
  rec,
  onMigrate,
  receipt,
}: {
  rec: LifecycleRecord;
  onMigrate: (target: MemoryStatus) => void;
  receipt?: string;
}) {
  const present = rec.present ?? {
    half_life_days: true, confidence: true, importance: true, access_count: true, reinforce_count: true,
  };
  const value = (n: number, has: boolean, suffix = '') => (has ? `${n}${suffix}` : '未记录');
  const order: MemoryStatus[] = ['active', 'hibernating', 'dormant', 'archived', 'deprecated', 'stale'];

  return (
    <div className="detail-card" data-testid="status-card">
      <div className="detail-hd">
        <span className="id" title={rec.id}>{rec.id}</span>
        <span className={`status ${rec.status}`} data-testid="status-chip">
          {statusLabel(rec.status)} <span className="mini">({rec.status})</span>
        </span>
      </div>
      <div className="sel-content" title={rec.content}>{rec.content}</div>

      <div className="meta-grid">
        <div className="m"><label>温度</label><b><span className={`temp ${rec.decay_class}`}>{tempLabel(rec.decay_class)}</span></b></div>
        <div className="m"><label>年龄</label><b>{rec.ageDays} 天</b></div>
        <div className="m"><label>半衰期</label><b>{value(rec.half_life_days, present.half_life_days, ' 天')}</b></div>
        <div className="m"><label>重要度</label><b>{present.importance ? `${rec.importance.toFixed(2)} · L${level(rec.importance)}` : '未记录'}</b></div>
        <div className="m"><label>访问</label><b>{value(rec.access_count, present.access_count)}</b></div>
        <div className="m"><label>强化</label><b>{value(rec.reinforce_count, present.reinforce_count)}</b></div>
      </div>

      <div className="kv-row"><span className="k">阈值</span><span className="v">休眠 {N_DAYS} 天 · 归档 {M_DAYS} 天</span></div>
      {rec.replaced_by ? (
        <div className="kv-row">
          <span className="k">替代关系</span>
          <span className="v">
            已被 <a href="/memory.html" data-testid="replaced-link">{rec.replaced_by}</a> 合并
          </span>
        </div>
      ) : null}

      {rec.locked ? <div className="locked-hint show" data-testid="locked-hint">已锁定 · 仅可解锁</div> : null}

      <div className="sec-label">状态迁移 <span className="right">仅真实目标</span></div>
      <div className="state-rail" data-testid="state-rail">
        {order.map((s) => {
          const current = s === rec.status;
          const legal = !current && isPersistedStatus(s) && !rec.replaced_by && canMigrate(rec.status, s);
          return (
            <button
              key={s}
              type="button"
              className={`state-chip${current ? ' current' : ''}${legal ? ' legal' : ''}`}
              data-testid={legal ? `mig-${s}` : `state-${s}`}
              disabled={!legal}
              title={s === 'deprecated' ? '由 merged_into 派生，只读' : !isPersistedStatus(s) ? '内核无独立持久状态' : rec.replaced_by ? '已合并记录只读' : undefined}
              onClick={() => { if (legal) onMigrate(s); }}
            >
              {statusLabel(s)}
            </button>
          );
        })}
      </div>

      <div className="receipt" data-testid="receipt">
        <span>本次回执</span><span className="rv" title={receipt || undefined}>{receipt || '尚无回执'}</span>
      </div>
    </div>
  );
}

function level(v: number): number {
  if (v >= 0.9) return 5;
  if (v >= 0.7) return 4;
  if (v >= 0.5) return 3;
  if (v >= 0.3) return 2;
  return 1;
}
