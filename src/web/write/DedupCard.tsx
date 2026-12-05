// 写入页右栏「查重」卡（按设计稿重建）：实时词面分 + 阈值条 + 最接近记忆。
// 候选全部来自真实账本（空库即无候选），只做提示，不自动改写；判重仍由内核写路径执行。
import { requestShellView } from '../shared/shellNavigate.ts';
import type { DedupResult } from './types.ts';

export function DedupCard({
  result, hasContent = true, onRecalc,
}: {
  result: DedupResult;
  hasContent?: boolean;
  onRecalc?: () => void;
}) {
  const { score, layer, threshold, is_duplicate, matched } = result;
  const pct = `${Math.round(score * 100)}%`;

  return (
    <section className={`card${hasContent && is_duplicate ? ' hit' : ''}`} data-testid="dedup-card">
      <div className="card-hd">
        <h2>查重</h2>
        <div className="right">
          <span className="badge plain">实时</span>
          <button type="button" className="btn xs ghost" onClick={onRecalc} disabled={!onRecalc}>重算</button>
        </div>
      </div>
      <div className="card-bd">
        {hasContent ? (
          <>
            <div className="dedup-score" data-testid="dedup-score">
              <b>{score.toFixed(2)}</b>
              <span>词面相似度 · 阈值 {threshold.toFixed(2)} · {layer}</span>
            </div>
            <div className="meter" data-testid="dedup-bar" aria-label={`相似度 ${score.toFixed(2)}`}>
              <i style={{ width: pct }} />
            </div>
            <div className="row" style={{ marginTop: 6 }}>
              <span className={`badge ${is_duplicate ? 'warn' : 'ok'}`} data-testid="dedup-verdict">
                {`词面 ${score.toFixed(2)} / 阈值 ${threshold.toFixed(2)} · ${is_duplicate ? '预览提示可能重复' : '预览未见重复'}`}
              </span>
              <span className="mini">{is_duplicate ? '提交时预计走嫁接' : '将新建条目，不合并'}</span>
            </div>
            {matched && (
              <div className="match">
                <b>最接近的记忆</b>
                <div>{matched.content.length > 44 ? `${matched.content.slice(0, 44)}…` : matched.content}</div>
                <span className="id">
                  记忆 {matched.id} · 相似 {score.toFixed(2)} · 层 {layer}
                  {matched.project_id ? ` · 项目 ${matched.project_id}` : ''}
                </span>
              </div>
            )}
            <div className="row mt8">
              {matched && (
                <a className="btn xs" href={`/memory.html?memory_id=${encodeURIComponent(matched.id)}`} data-testid="matched-link">查看候选</a>
              )}
              <span className="mini">只做提示，不自动改写</span>
            </div>
          </>
        ) : (
          <div className="empty sm" data-testid="dedup-empty">
            <div className="ec">0</div>
            <b>等待输入</b>
            <span>输入内容后按当前候选实算词面相似度；候选来自真实账本。</span>
          </div>
        )}
        <p className="note mt8" data-testid="dedup-note">
          {hasContent ? (is_duplicate ? '高于阈值，预计判重 · ' : '低于阈值，预计不判重 · ') : ''}
          当前分数是本地词面预览；提交时由内核判重，结果四选一：新建 / 嫁接 / 保留 / 拦截。
        </p>
        <button type="button" className="btn xs mt8" onClick={() => requestShellView('growth')}>
          查看净化生长 →
        </button>
      </div>
    </section>
  );
}