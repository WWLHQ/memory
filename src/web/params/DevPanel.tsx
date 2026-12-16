// P5-T3 开发者模式（折叠面板，暴露底层参数；2.4.3 / 2.4.1 / 15.3 / 9.10 / 15.1）
import type { DevParams } from './types.ts';
import { LEVEL_MAPPING } from './defaults.ts';
import { payloadOrdered, validateNM, validateWeights } from './logic.ts';

interface Props {
  dev: DevParams;
  onChange: (next: DevParams, changed: string) => void;
}

const WK = ['w_f', 'w_i', 'w_c', 'w_a'] as const;
const WK_LABEL: Record<(typeof WK)[number], string> = {
  w_f: '事实', w_i: '重要度', w_c: '置信', w_a: '活跃提升',
};

export function DevPanel({ dev, onChange }: Props) {
  const setW = (k: (typeof WK)[number], v: number) => {
    const weights = { ...dev.weights, [k]: v };
    onChange({ ...dev, weights }, `${WK_LABEL[k]}权重=${v}`);
  };
  const PAYLOAD_LABEL: Record<keyof DevParams['payload'], string> = { soft: '载荷软上限', warn: '载荷告警', break: '载荷熔断' };
  const COLD_LABEL: Record<keyof DevParams['cold'], string> = {
    cold_sim: '冷门相似度门槛', dormant_sim: '休眠相似度门槛', top1_min: '首选分数门槛', l2_max_tokens: '摘要字数上限',
  };
  const setP = (k: keyof DevParams['payload'], v: number) =>
    onChange({ ...dev, payload: { ...dev.payload, [k]: v } }, `${PAYLOAD_LABEL[k]}=${v}`);
  const setC = (k: keyof DevParams['cold'], v: number) =>
    onChange({ ...dev, cold: { ...dev.cold, [k]: v } }, `${COLD_LABEL[k]}=${v}`);

  const wErr = validateWeights(dev.weights);
  const pErr = payloadOrdered(dev.payload);
  const nmErr = validateNM(dev.n_days, dev.m_days);

  return (
    <details className="card" data-testid="dev-panel" open>
      <summary style={{ cursor: 'pointer' }}>
        <b>高级选项</b> <span className="dim">权重 · 上限 · 补查 · 老化（一般无需改动）</span>
      </summary>
      <div className="row" style={{ marginTop: 10 }}>
        <b>模式权重（合计 1.0）</b>
        {WK.map((k) => (
          <label key={k} style={{ fontSize: 12 }}>
            {WK_LABEL[k]}
            <input
              type="number" step={0.05} min={0} max={1} value={dev.weights[k]} style={{ width: 64 }}
              data-testid={`w-${k}`}
              onChange={(e) => setW(k, Number(e.target.value))}
            />
          </label>
        ))}
        <span className={wErr ? 'status deprecated' : 'dim'} data-testid="w-sum">
          和 {(dev.weights.w_f + dev.weights.w_i + dev.weights.w_c + dev.weights.w_a).toFixed(2)}
          {wErr ? `（${wErr}）` : ' ✓'}
        </span>
      </div>

      <div className="row">
        <b>载荷三档（软上限 / 告警 / 熔断）</b>
        {(['soft', 'warn', 'break'] as const).map((k) => (
          <label key={k} style={{ fontSize: 12 }}>
            {{ soft: '软上限', warn: '告警', break: '熔断' }[k]}
            <input
              type="number" min={100} value={dev.payload[k]} style={{ width: 72 }}
              data-testid={`payload-${k}`}
              onChange={(e) => setP(k, Number(e.target.value))}
            />
          </label>
        ))}
        <span className={pErr ? 'status deprecated' : 'dim'} data-testid="payload-check">{pErr ?? '递增 ✓'}</span>
      </div>

      <div className="row">
        <b>冷门与休眠内容补查</b>
        <label style={{ fontSize: 12 }}>冷门相似度≥<input type="number" step={0.01} value={dev.cold.cold_sim} style={{ width: 56 }} data-testid="cold-sim" onChange={(e) => setC('cold_sim', Number(e.target.value))} /></label>
        <label style={{ fontSize: 12 }}>休眠相似度≥<input type="number" step={0.01} value={dev.cold.dormant_sim} style={{ width: 56 }} data-testid="dormant-sim" onChange={(e) => setC('dormant_sim', Number(e.target.value))} /></label>
        <label style={{ fontSize: 12 }}>首选分数≥<input type="number" step={0.1} value={dev.cold.top1_min} style={{ width: 48 }} data-testid="top1-min" onChange={(e) => setC('top1_min', Number(e.target.value))} /></label>
        <label style={{ fontSize: 12 }}>摘要最多<input type="number" value={dev.cold.l2_max_tokens} style={{ width: 56 }} data-testid="l2-max" onChange={(e) => setC('l2_max_tokens', Number(e.target.value))} />预算单位</label>
        <span className="dim">休眠门槛须不低于冷门</span>
      </div>

      <div className="row">
        <b>老化天数</b>
        <label style={{ fontSize: 12 }}>初次老化（天）<input type="number" value={dev.n_days} style={{ width: 56 }} data-testid="n-days" onChange={(e) => onChange({ ...dev, n_days: Number(e.target.value) }, `初次老化=${e.target.value}天`)} /></label>
        <label style={{ fontSize: 12 }}>再次老化（天）<input type="number" value={dev.m_days} style={{ width: 56 }} data-testid="m-days" onChange={(e) => onChange({ ...dev, m_days: Number(e.target.value) }, `再次老化=${e.target.value}天`)} /></label>
        <span className={nmErr ? 'status deprecated' : 'dim'} data-testid="nm-check">{nmErr ?? '顺序正确 ✓'}</span>
      </div>

      <div className="note" data-testid="level-mapping">
        <b>等级映射</b>
        <table className="ltable dev-levels">
          <thead><tr><th>等级</th><th>权重</th><th>衰减</th><th>可清除</th></tr></thead>
          <tbody>
            {LEVEL_MAPPING.map((l) => (
              <tr key={l.level}>
                <td>第 {l.level} 层</td><td>{l.weight}</td><td>{l.decay}</td><td>{l.clearable ? '是' : '否'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <span className="dim">等级 5 永不清除</span>
      </div>
    </details>
  );
}
