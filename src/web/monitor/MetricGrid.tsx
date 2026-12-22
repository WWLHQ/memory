// P6-T3 指标表（设计稿 12.1：8 组 22 项 · 搜索 / 只看异常 / 分组 / 行展开）
// 诚实口径：有真实值的显示真实值；没有真实口径的卡不显示数值，值位说「暂无数据」——
// 不把破折号当读数，也不伪造 0 / 100%。
// UI 铁律：整页人话；内部键只用于查表与 data-testid，不进可见文本。
import { useState } from 'react';
import type { MetricCard } from './types.ts';
import { groupMetrics, metricStatus, metricValueLabel } from './logic.ts';
import { monitorGroupText, monitorText } from '../growth/recallLabels.ts';

const GROUP_HINT: Record<string, string> = {
  '检索性能(1h)': '近 1 小时，证据不足看 1 天',
  'Agent 健康': '主进程拨测',
  'Agent 使用(7d)': '近 7 天 / 24 小时',
  '队列': '补炼队列与定时任务',
  '冷存储': '写入与指纹核对',
  '人工审核': '冲突队列现存量',
  '采集与备份': '主进程状态',
  '安全': '管理入口',
};

export function MetricGrid({ cards }: { cards: MetricCard[] }) {
  const [query, setQuery] = useState('');
  const [onlyBad, setOnlyBad] = useState(false);
  const [group, setGroup] = useState('all');
  const [open, setOpen] = useState<Set<string>>(new Set());

  const groups = groupMetrics(cards);
  const q = query.trim().toLowerCase();
  const matches = (c: MetricCard) => {
    if (onlyBad && c.level === 'ok') return false;
    if (!q) return true;
    const t = monitorText(c.metric);
    return [t.label, t.hint, c.metric, monitorGroupText(c.group)].some((s) => s.toLowerCase().includes(q));
  };

  // 依赖清理：groups/matches/q 都是每渲染重建，包进 useMemo 会让它每帧失效；
  // 过滤本身很轻（几十项），直接算，去掉 memo 以免依赖口径告警与无效缓存。
  const visible = groups
    .filter(([g]) => group === 'all' || g === group)
    .map(([g, list]) => [g, list.filter(matches)] as [string, MetricCard[]]);
  const shown = visible.reduce((n, [, list]) => n + list.length, 0);

  const toggle = (metric: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(metric)) next.delete(metric); else next.add(metric);
      return next;
    });
  };

  return (
    <section className="card" data-testid="metric-grid">
      <div className="card-hd">
        <h2>全部指标</h2>
        <span className="badge">{cards.length} 项 · {groups.length} 组</span>
        <div className="metric-tools">
          <input
            className="input"
            style={{ width: 190, height: 27, fontSize: 11 }}
            placeholder="搜索指标…"
            value={query}
            data-testid="metric-search"
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索指标"
          />
          <button
            type="button"
            className={`switch${onlyBad ? ' on' : ''}`}
            role="switch"
            aria-checked={onlyBad}
            data-testid="only-bad"
            onClick={() => setOnlyBad((v) => !v)}
          />
          <span className="mini">只看异常</span>
          <span className="mini">显示 {shown} / {cards.length} 项</span>
        </div>
      </div>
      <div className="card-bd tight metric-table">
      <div className="chips metric-groups" role="group" aria-label="指标分组">
        <button type="button" className={`chip${group === 'all' ? ' on' : ''}`} onClick={() => setGroup('all')}>全部</button>
        {groups.map(([g]) => (
          <button key={g} type="button" className={`chip${group === g ? ' on' : ''}`} onClick={() => setGroup(g)}>
            {monitorGroupText(g)}
          </button>
        ))}
      </div>

      <div className="metric-head" aria-hidden="true">
        <span>指标</span><span>当前值</span><span>阈值</span><span>状态</span><span />
      </div>

      {visible.filter(([, list]) => list.length > 0).map(([g, list]) => (
        <section key={g} className="metric-group" data-testid={`mgroup-${g}`}>
          <div className="metric-group-hd">
            <b>{monitorGroupText(g)}</b>
            <span className="mini">{GROUP_HINT[g] ?? '真实指标'}</span>
            <span className={`badge${list.some((c) => c.level !== 'ok') ? ' warn' : ''}`}>{list.length} 项</span>
          </div>
          {list.map((c) => {
            const t = monitorText(c.metric);
            const st = metricStatus(c);
            const empty = c.value === '未取数' && !c.parts;
            const isOpen = open.has(c.metric);
            return (
              <div
                key={c.metric}
                className={`metric-row${isOpen ? ' open' : ''}`}
                data-testid={`metric-${c.metric}`}
                data-level={c.level}
                onClick={() => toggle(c.metric)}
              >
                <div className="mname">
                  <span className={`sw ${empty || c.value === '无极简' ? 'none' : c.level === 'crit' ? 'bad' : c.level === 'warn' ? 'warn' : ''}`} />
                  <span>{t.label}</span>
                </div>
                <div className={`mval${empty ? ' none' : ''}`}>{metricValueLabel(c)}</div>
                <div className="mthr">{t.threshold} · {t.basis}</div>
                <div className="mstate"><span className={`badge ${st.cls}`}>{st.text}</span></div>
                <button
                  type="button"
                  className="arrow"
                  aria-label={`${isOpen ? '收起' : '展开'}${t.label}详情`}
                  aria-expanded={isOpen}
                  onClick={(e) => { e.stopPropagation(); toggle(c.metric); }}
                >›</button>
                <div className="metric-detail">
                  {t.hint}。依据：{t.basis}。
                  {c.metric === '精炼成功' && c.parts ? ` 另有 ${c.parts.skipped} 条因内容太少跳过。` : ''}
                </div>
              </div>
            );
          })}
        </section>
      ))}

      {shown === 0 && (
        <div className="empty sm" data-testid="metrics-empty">
          <div className="ec">0</div><b>当前筛选没有指标</b><span>换一个分组，或关闭「只看异常」。</span>
        </div>
      )}
      </div>
      <div className="card-ft"><span>「暂无数据」= 无真实样本</span><span className="right">点击行展开依据</span></div>
    </section>
  );
}
