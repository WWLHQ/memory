// 生命周期页（REQ-006 / P4）调参面板：本地即时预览，页面层合并写入。
// 账本缺字段时显示「未记录」，滑杆值仅作为调参初值，不冒充真实读数。
import { useEffect, useState } from 'react';
import type { LifecycleRecord } from './types.ts';
import { freshnessPreview } from './logic.ts';

type DraftKey = 'half_life_days' | 'confidence' | 'importance';
type Patch = Partial<Pick<LifecycleRecord, DraftKey | 'pinned' | 'locked'>>;

export function ParamPanel({
  rec,
  onParam,
}: {
  rec: LifecycleRecord;
  onParam: (patch: Patch) => void;
}) {
  const present = rec.present ?? {
    half_life_days: true, confidence: true, importance: true, access_count: true, reinforce_count: true,
  };
  const [draft, setDraft] = useState({
    half_life_days: rec.half_life_days,
    confidence: rec.confidence,
    importance: rec.importance,
  });

  useEffect(() => {
    setDraft({
      half_life_days: rec.half_life_days,
      confidence: rec.confidence,
      importance: rec.importance,
    });
  }, [rec.id, rec.half_life_days, rec.confidence, rec.importance]);

  const fresh = freshnessPreview(rec.ageDays, draft.half_life_days);
  const lockDisabled = rec.locked;

  const slider = (
    label: string,
    key: DraftKey,
    min: number, max: number, step: number,
    has: boolean,
  ) => (
    <div className="slider-row" key={key}>
      <label>{label}</label>
      <input
        type="range"
        min={min} max={max} step={step}
        value={draft[key]}
        disabled={lockDisabled}
        data-testid={`sl-${key}`}
        onChange={(e) => {
          const v = Number(e.target.value);
          setDraft((d) => ({ ...d, [key]: v }));
          onParam({ [key]: v });
        }}
      />
      <span className="v" title={has ? String(draft[key]) : '账本未记录，滑杆仅作调参初值'}>
        {has ? draft[key] : '未记录'}
      </span>
    </div>
  );

  return (
    <div className={`params${rec.locked ? ' locked' : ''}`} data-testid="param-panel">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>调参面板 · <span className="mid">{rec.id}</span></b>
        <span className={`temp ${rec.decay_class}`}>{tempOf(rec)} <span className="mini">({rec.decay_class})</span></span>
      </div>

      {rec.locked && (
        <div className="locked-hint show" data-testid="locked-hint">已锁定，先解锁才能调参</div>
      )}

      {slider('半衰期（天）', 'half_life_days', 1, 365, 1, present.half_life_days)}
      {slider('置信度', 'confidence', 0.05, 1, 0.05, present.confidence)}
      {slider('重要度', 'importance', 0.1, 1, 0.1, present.importance)}

      <div className="fresh-box" data-testid="freshness">
        <div className="fl">新鲜度</div>
        <div className="fv">{fresh.toFixed(2)}</div>
        <div className="fb"><i style={{ width: `${Math.max(0, Math.min(100, fresh * 100))}%` }} /></div>
        <div className="ff">0.5^(年龄/半衰期)，下限 0.05</div>
      </div>

      <div className="kv-row">
        <span className="k">访问 / 强化</span>
        <span className="v">
          {present.access_count ? rec.access_count : '未记录'} / {present.reinforce_count ? rec.reinforce_count : '未记录'}
        </span>
      </div>

      <div className="switch-rows">        <div className="switch-row">
          <span>置顶</span>
          <span className="sw">
            <input type="checkbox" checked={rec.pinned} disabled={lockDisabled} data-testid="sw-pinned"
              onChange={(e) => onParam({ pinned: e.target.checked })} />
            <label className="track" />
          </span>
        </div>
        <div className="switch-row">
          <span>锁定</span>
          <span className="sw">
            <input type="checkbox" checked={rec.locked} data-testid="sw-locked"
              onChange={(e) => onParam({ locked: e.target.checked })} />
            <label className="track" />
          </span>
        </div>
      </div>
    </div>
  );
}

function tempOf(rec: LifecycleRecord): string {
  return ({ hot: '热', warm: '温', cold: '冷', archived: '归档', dormant: '休眠' } as const)[rec.decay_class];
}
