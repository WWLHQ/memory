// P5-T3 普通配置卡（17.6 文案化，G7 不暴露参数名）
// 批次63：按真实使用场景拆成两段——「增长与遗忘」与「成本与配额」，两段共用同一份 cfg 状态与校验。
import type { NormalConfig } from './types.ts';
import { IMPORTANCE_LABEL, RETENTION_LABEL, SPEED_LABEL } from './defaults.ts';
import { retentionToArchive, speedToHalfLife } from './logic.ts';

interface Props {
  cfg: NormalConfig;
  onChange: (next: NormalConfig, changed: string) => void;
  /** 只渲染某一段；缺省 = 两段都渲染（保持旧调用方行为） */
  section?: 'growth' | 'cost';
}

export function NormalConfigCard({ cfg, onChange, section }: Props) {
  const set = (patch: Partial<NormalConfig>, label: string) => onChange({ ...cfg, ...patch }, label);
  const showGrowth = section !== 'cost';
  const showCost = section !== 'growth';

  return (
    <div className="card" data-testid={section === 'cost' ? 'cost-config' : 'normal-config'}>
      <b>{section === 'cost' ? '成本与配额（单价 / 日配额）' : section === 'growth' ? '增长与遗忘' : '普通配置'}</b>
      {showCost && (
        <div className="note" data-testid="cost-scope-note">首页与召回共用</div>
      )}
      {showGrowth && (
        <>
          <div className="row">
            <label>遗忘速度</label>
            {(['slow', 'mid', 'fast'] as const).map((s) => (
              <label key={s} style={{ cursor: 'pointer' }}>
                <input
                  type="radio" name="forget" checked={cfg.forget_speed === s}
                  data-testid={`speed-${s}`}
                  onChange={() => set({ forget_speed: s }, `遗忘速度=${SPEED_LABEL[s]}`)}
                />{' '}
                {SPEED_LABEL[s]}
              </label>
            ))}
            <span className="dim">约 {speedToHalfLife(cfg.forget_speed)} 天减淡一半</span>
          </div>
          <div className="row">
            <label>保留时长</label>
            {(['long', 'months', 'weeks', 'short'] as const).map((r) => (
              <label key={r} style={{ cursor: 'pointer' }}>
                <input
                  type="radio" name="retention" checked={cfg.retention === r}
                  data-testid={`retention-${r}`}
                  onChange={() => set({ retention: r }, `保留时长=${RETENTION_LABEL[r]}`)}
                />{' '}
                {RETENTION_LABEL[r]}
              </label>
            ))}
            <span className="dim">约 {retentionToArchive(cfg.retention)} 天后归档</span>
          </div>
          <div className="row">
            <label>自动整理</label>
            <input
              type="checkbox" checked={cfg.auto_organize} data-testid="auto-organize"
              onChange={(e) => set({ auto_organize: e.target.checked }, `自动整理=${e.target.checked ? '开' : '关'}`)}
            />
            <span className="dim">关闭后不再自动合并旧记忆</span>
          </div>
          <div className="row">
            <label>语义召回</label>
            <label style={{ cursor: 'pointer' }}>
              <input
                type="checkbox" checked={cfg.hybrid_enabled}
                data-testid="hybrid-enabled"
                onChange={(e) => set({ hybrid_enabled: e.target.checked }, `语义召回=${e.target.checked ? '开' : '关'}`)}
              />{' '}
              {cfg.hybrid_enabled ? '开' : '关'}
            </label>
            <span className="dim">{cfg.hybrid_enabled ? '按意思 + 按关键词一起找 · 出错时只用关键词' : '只按关键词查找'}</span>
          </div>
          {cfg.hybrid_enabled && (
            <div className="row">
              <label>语义重排（实验）</label>
              <label style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox" checked={cfg.hybrid_mmr}
                  data-testid="hybrid-mmr"
                  onChange={(e) => set({ hybrid_mmr: e.target.checked }, `语义重排=${e.target.checked ? '开' : '关'}`)}
                />{' '}
                {cfg.hybrid_mmr ? '开' : '关'}
              </label>
              <span className="dim">只在关键场景生效</span>
            </div>
          )}
          <div className="row">
            <label>重要程度</label>
            {(['normal', 'important', 'locked'] as const).map((i) => (
              <label key={i} style={{ cursor: 'pointer' }}>
                <input
                  type="radio" name="importance" checked={cfg.importance === i}
                  data-testid={`importance-${i}`}
                  onChange={() => set({ importance: i }, `重要程度=${IMPORTANCE_LABEL[i]}`)}
                />{' '}
                {IMPORTANCE_LABEL[i]}
              </label>
            ))}
            <span className="dim">锁定后不会被自动清理</span>
          </div>
        </>
      )}
      {showCost && (
        <>
          <div className="note" data-testid="cost-set-count">
            已设置 <b>{[cfg.cost_cny_per_mtok, cfg.proxy_price_cny_per_kcall, cfg.proxy_daily_quota].filter((v) => v !== null).length} / 3</b>
          </div>
          <div className="row">
            <label>每百万用量单价（元）</label>
            <input
              type="number" min={0} step={0.1} style={{ width: 96 }}
              value={cfg.cost_cny_per_mtok ?? ''}
              data-testid="cost-price"
              onChange={(e) => {
                const raw = e.target.value.trim();
                const v = raw === '' ? null : Number(raw);
                set({ cost_cny_per_mtok: Number.isFinite(v) ? v : null }, `成本单价=${raw === '' ? '未设置' : `¥${raw}/百万用量`}`);
              }}
            />
            <span className="dim">按本地估算，不是厂商账单 · 留空不显示金额</span>
          </div>
          <div className="row">
            <label>中转单价（元 / 千次）</label>
            <input
              type="number" min={0} step={0.01} style={{ width: 96 }}
              value={cfg.proxy_price_cny_per_kcall ?? ''}
              placeholder="未设置"
              data-testid="proxy-price"
              onChange={(e) => {
                const raw = e.target.value.trim();
                const v = raw === '' ? null : Number(raw);
                set({ proxy_price_cny_per_kcall: Number.isFinite(v) ? v : null }, `中转单价=${raw === '' ? '未设置' : `¥${raw}/千次`}`);
              }}
            />
            <span className="dim">留空不参与线路选择</span>
          </div>
          <div className="row">
            <label>中转每日上限（次）</label>
            <input
              type="number" min={1} step={1} style={{ width: 96 }}
              value={cfg.proxy_daily_quota ?? ''}
              placeholder="未设置"
              data-testid="proxy-quota"
              onChange={(e) => {
                const raw = e.target.value.trim();
                const v = raw === '' ? null : Number(raw);
                set({ proxy_daily_quota: Number.isFinite(v) ? v : null }, `中转每日上限=${raw === '' ? '未设置' : `${raw} 次/日`}`);
              }}
            />
            <span className="dim">留空不限</span>
          </div>
        </>
      )}
    </div>
  );
}
