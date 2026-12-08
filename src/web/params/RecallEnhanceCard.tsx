// S5（2026-12-08）· 参数页「召回增强」卡片：时间索引 / 实体图扩展。
//
// 两项都是**可选召回增强**，各有独立开关，关掉即回到未接入前的行为：
//  · 时间索引：调用方显式 `time_filter='as_of'` 时按 query_timestamp 过滤，并并列新旧版本；
//  · 实体图扩展：从命中出发补 1 跳共享实体邻居（会改变召回结果，默认关）。
import type { NormalConfig } from './types.ts';

interface Props {
  cfg: NormalConfig;
  onChange: (next: NormalConfig, changed: string) => void;
}

export function RecallEnhanceCard({ cfg, onChange }: Props) {
  const set = (patch: Partial<NormalConfig>, label: string) => onChange({ ...cfg, ...patch }, label);
  return (
    <div className="card" data-testid="recall-enhance">
      <b>召回增强</b>
      <div className="note">可选增强，各有独立开关；关闭后召回行为回到未接入前（不影响已有记忆）</div>

      <div className="row">
        <label>时间索引</label>
        <input
          type="checkbox" checked={cfg.time_index} data-testid="recall-time-index"
          onChange={(e) => set({ time_index: e.target.checked }, `时间索引=${e.target.checked ? '开' : '关'}`)}
        />
        <span className="dim">调用方按时间点查询（as_of）时过滤已失效版本，并并列新旧版本；关闭后该请求被忽略且审计注明</span>
      </div>

      <div className="row">
        <label>实体图扩展</label>
        <input
          type="checkbox" checked={cfg.graph_expand} data-testid="recall-graph-expand"
          onChange={(e) => set({ graph_expand: e.target.checked }, `实体图扩展=${e.target.checked ? '开' : '关'}`)}
        />
        <span className="dim">从命中出发补 1 跳共享实体邻居（≤2 条，分数按 0.6 折算）；默认关，开启会改变召回结果</span>
      </div>

      <div className="note" data-testid="recall-enhance-note">
        记忆的生效/失效时间由写入方提供（缺省按创建时间、长期有效）；两项都不改写记忆正文。
      </div>
    </div>
  );
}
