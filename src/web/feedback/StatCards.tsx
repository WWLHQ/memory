// 反馈统计 KPI（按设计稿重建）：确认 / 拒绝 / 争议 / 信任累计 / 平均评分。
// 全部由账本真实反馈行计算；未评分不计入均分。
import type { FeedbackStats } from './logic.ts';

export function StatCards({ stats }: { stats: FeedbackStats }) {
  const pct = (n: number) => (stats.total ? Math.round((n / stats.total) * 100) : 0);
  const rated = stats.ratingDist.reduce((s, n) => s + n, 0);
  const avgText = rated > 0 ? stats.avgRating : '未取数';
  return (
    <div className="kpis five" data-testid="stat-cards">
      <article className="kpi">
        <div className="k">确认</div>
        <div className="v" data-testid="stat-confirm">{stats.confirm}<em>条</em></div>
        <div className="d">占 {pct(stats.confirm)}%</div>
      </article>
      <article className="kpi">
        <div className="k">拒绝</div>
        <div className="v" data-testid="stat-reject">{stats.reject}<em>条</em></div>
        <div className="d">占 {pct(stats.reject)}%</div>
      </article>
      <article className="kpi">
        <div className="k">争议</div>
        <div className="v" data-testid="stat-disputed">{stats.disputed}<em>条</em></div>
        <div className="d">已转人工裁决</div>
      </article>
      <article className="kpi">
        <div className="k">信任累计</div>
        <div className="v" data-testid="stat-trust">{stats.trustTotal >= 0 ? '+' : ''}{stats.trustTotal}</div>
        <div className="d">净变化 · 不含未裁决</div>
      </article>
      <article className="kpi">
        <div className="k">平均评分</div>
        <div className="v" data-testid="stat-avg"><span className="sr-only">均分 </span>{avgText}{rated > 0 ? <em> / 5</em> : null}</div>
        <div className="d">仅统计已评分 {rated} 条</div>
      </article>
    </div>
  );
}