// P14-T3 自净化侧组件：五维评分卡 + 短路嫁接流程 + 24h 统计 + 开发者调参（6.1/6.2，G7）
import type { DedupSample, DimKey, DimWeights, LayerThresholds, ShortCircuitStep } from './types.ts';
import { DIM_LABELS, LAYERS } from './spec.ts';
import { isDuplicate, layerThresholdOf, weightedScore } from './logic.ts';

export function DedupCard({
  sample, weights, thresholds, onResample,
}: {
  sample: DedupSample | null;
  weights: DimWeights;
  thresholds: LayerThresholds;
  onResample: () => void;
}) {
  if (!sample) {
    return (
      <div className="card" data-testid="dedup-card">
        <div className="card-hd"><h2>五维判重</h2><span className="badge plain">无样本</span></div>
        <div className="empty" data-testid="dedup-empty">
          当前记忆账本为空，暂不能判重。先写入一条记忆，本卡会自动取最近 4 条作样本。
        </div>
        <button className="btn sm" data-testid="resample-btn" onClick={onResample}>重新判重</button>
      </div>
    );
  }
  const score = weightedScore(sample.dims, weights);
  const threshold = layerThresholdOf(sample.target, thresholds);
  const dup = isDuplicate(score, threshold);

  return (
    <div className="card" data-testid="dedup-card">
      <div className="card-hd">
        <h2>五维判重</h2><span className="badge info">真实样本</span>
        <span className="right">第{sample.target.slice(1)}层 · 阈值 {threshold.toFixed(2)}</span>
      </div>
      <div className="sample">
        <div className="txt" data-testid="sample-label">{sample.label}</div>
        <div className="meta"><span>样本=最近 4 条真实记忆</span><span>· 未测量维度不填数</span></div>
      </div>
      {(Object.keys(DIM_LABELS) as DimKey[]).map((k) => {
        const v = sample.dims[k];
        return (
          <div className={`dim${v === null ? ' na' : ''}`} key={k}>
            <span className="dn">{DIM_LABELS[k]}</span>
            <div className="bar"><i style={{ width: `${(v ?? 0) * 100}%` }} /></div>
            <span className="dv" data-testid={`dim-${k}`}>{v === null ? '未测量' : v.toFixed(2)}</span>
            <span className="dw">×{weights[k]}</span>
          </div>
        );
      })}
      <div className="score">
        <span className="sv" data-testid="dedup-score">综合分 <b>{score.toFixed(3)}</b></span>
        <span className="th" data-testid="dedup-target">目标第 {sample.target.slice(1)} 层 · 阈值 {threshold.toFixed(2)}</span>
        <span className={`badge ${dup ? 'warn' : 'ok'}`} data-testid="dedup-verdict">
          {dup ? '判定为重复 → 合并' : '未命中 → 短路嫁接'}
        </span>
      </div>
    </div>
  );
}

export function ShortCircuitFlow({ steps, stats }: { steps: ShortCircuitStep[]; stats: { short_circuit_hits: number; merged: number; avg_cost_ms: number; avg_cost_samples: number } }) {
  return (
    <div className="card" data-testid="short-circuit-card">
      <div className="card-hd">
        <h2>短路嫁接</h2><span className="badge plain">逐层查重</span>
        <span className="right">命中即停</span>
      </div>
      <div className="flow" data-testid="sc-flow">
        <div className="flow-node new"><small>写入</small><b>新记忆</b></div>
        {steps.map((s, i) => (
          <span key={`${s.layer}-${i}`} style={{ display: 'contents' }}>
            <div className="flow-arrow">›</div>
            <div className={`flow-node ${s.hit ? 'hit' : 'miss'}`}>
              <small>第{s.layer.slice(1)}层</small><b>{s.hit ? '合并·停止' : '未命中'}</b>
            </div>
          </span>
        ))}
      </div>
      {steps.length > 0 && steps[steps.length - 1].action && (
        <div className="flow-skip run">{steps[steps.length - 1].action}</div>
      )}
      <div className="strip sc-strip" data-testid="stats-24h">
        <div className="s"><label>拦截</label><b>{stats.short_circuit_hits}<em>次</em></b><small>真实写入审计</small></div>
        <div className="s"><label>嫁接</label><b>{stats.merged}<em>次</em></b><small>真实嫁接审计</small></div>
        <div className="s"><label>平均查重</label><b>{stats.avg_cost_samples > 0 ? Math.round(stats.avg_cost_ms) : '未采样'}<em>{stats.avg_cost_samples > 0 ? 'ms' : ''}</em></b><small>{stats.avg_cost_samples > 0 ? `${stats.avg_cost_samples} 条写入` : '账本未采样'}</small></div>
      </div>
    </div>
  );
}

export function DevTunePanel({
  devMode, weights, thresholds, onWeights, onThresholds, onSave,
}: {
  devMode: boolean;
  weights: DimWeights;
  thresholds: LayerThresholds;
  onWeights: (k: DimKey, v: number) => void;
  onThresholds: (l: (typeof LAYERS)[number], v: number) => void;
  onSave: () => void;
}) {
  if (!devMode) {
    return (
      <div className="card" data-testid="dev-tune-collapsed">
        <div className="card-hd"><h2>判重参数</h2><span className="badge plain">开发者</span></div>
        <div className="note">开启页头「开发者模式」后可调权重与阈值。</div>
      </div>
    );
  }
  return (
    <div className="card" data-testid="dev-tune-panel">
      <b>判重参数 · 开发者模式（17.6）</b>
      <div className="sec-title">五维权重</div>
      <div className="dev-grid">
        {(Object.keys(DIM_LABELS) as DimKey[]).map((k) => (
          <label key={k} className="dev-row">
            <span className="k">{DIM_LABELS[k]}</span>
            <span className="field"><input data-testid={`w-${k}`} type="number" min={0} max={1} step={0.05} value={weights[k]} onChange={(e) => onWeights(k, Number(e.target.value))} /></span>
            <span className="r">权重</span>
          </label>
        ))}
      </div>
      <div className="sec-title">逐层阈值</div>
      <div className="th-grid">
        {LAYERS.map((l) => (
          <label key={l} className="fitem">
            <span>{l}</span>
            <span className="field"><input data-testid={`th-${l}`} type="number" min={0} max={1} step={0.01} value={thresholds[l]} onChange={(e) => onThresholds(l, Number(e.target.value))} /></span>
          </label>
        ))}
      </div>
      <div className="note" style={{ marginTop: 8 }}>R1：权重和=1.0；六层阈值由浅到深单调不减。</div>
      <div className="form-foot">
        <button className="btn primary sm" data-testid="save-growth-config" onClick={onSave}>保存到内核</button>
        <span className="right foot">写入本机配置</span>
      </div>
      <div className="note" style={{ marginTop: 4 }}>
        未点保存 = 仅本地草稿；内核查重仍按账本里已保存的配置执行。
      </div>
    </div>
  );
}
