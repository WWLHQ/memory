// REQ-012 T5 命中上下文（§4）：正文 → 命中原因 → 只读参数 → 查看/反馈。
// 只展示真实命中字段：命中词取 Hit.matched_terms；L2 原文片段取 source_excerpt，没有就如实留空。
import { useState } from 'react';
import type { RetrievalHit } from './types.ts';

interface Props {
  hit: RetrievalHit | null;
  query: string;
  onView?: (id: string) => void;
  onFeedback?: (id: string) => void;
  onLifecycle?: (id: string) => void;
  onAudit?: (id: string) => void;
}

export function ContextPanel({ hit, query, onView, onFeedback, onLifecycle, onAudit }: Props) {
  const [revealed, setRevealed] = useState(false);
  if (!hit) return null;
  const isExcerpt = hit.l2_only && !revealed;
  const body = isExcerpt
    ? `[L2 摘要] ${hit.content}`
    : (hit.source_excerpt && hit.l2_only ? `[原文片段] ${hit.source_excerpt}` : hit.content);
  const terms = hit.matched_terms ?? [];
  const related = hit.merged_from ?? [];

  return (
    <div className="ret-ctx" data-testid="context-panel">
      <div className="ret-sec-hd">
        <h3>命中详情</h3>
        <span className={`ret-tempo ${hit.decay_class}`}>{hit.decay_class === 'hot' ? '热' : hit.decay_class === 'warm' ? '温' : '冷'}</span>
        <span className="ret-ctx-id mono">{hit.memory_id}</span>
      </div>

      <div className="ret-snippet" data-testid="ctx-content">{body}</div>

      {hit.l2_only && !revealed && (
        hit.source_excerpt
          ? <button type="button" className="ret-btn ret-mini-btn" data-testid="ctx-reveal" onClick={() => setRevealed(true)}>展开原文片段</button>
          : <div className="ret-note" data-testid="ctx-no-excerpt">未提供原文片段，不展示 L2 正文。</div>
      )}

      <div className="ret-ctx-block">
        <span className="ret-ctx-k">命中原因</span>
        <span className="ret-note" data-testid="ctx-why">
          {terms.length > 0 ? `命中 ${terms.map((t) => `「${t}」`).join('、')}` : '内核未记录命中词'}
        </span>
      </div>

      <div className="ret-param-grid" data-testid="ctx-params">
        <div><span>记忆编号</span><b className="mono">{hit.memory_id}</b></div>
        <div><span>项目</span><b>{hit.project_id ?? '未记录'}</b></div>
        <div><span>相关度</span><b className="mono">{hit.score.toFixed(2)}</b></div>
        <div><span>置信</span><b className="mono">{hit.confidence.toFixed(2)}</b></div>
      </div>

      {related.length > 0 && (
        <div className="ret-chips">
          <span className="ret-chips-k">合并自</span>
          {related.map((id) => <span key={id} className="ret-chip mono">{id}</span>)}
        </div>
      )}

      <div className="ret-ctx-foot">
        <span className="ret-note">{query.trim() ? '只读参数' : '未填写查询'}</span>
        <span className="ret-ctx-btns">
          {onView && <button type="button" className="ret-btn ret-mini-btn" data-testid="ctx-view" onClick={() => onView(hit.memory_id)}>查看记忆</button>}
          {onFeedback && <button type="button" className="ret-btn ret-mini-btn" data-testid="ctx-feedback" onClick={() => onFeedback(hit.memory_id)}>去反馈</button>}
          {onLifecycle && <button type="button" className="ret-btn ret-mini-btn" data-testid="ctx-lifecycle" onClick={() => onLifecycle(hit.memory_id)}>生命周期</button>}
          {onAudit && <button type="button" className="ret-btn ret-mini-btn" data-testid="ctx-audit" onClick={() => onAudit(hit.memory_id)}>审计</button>}
        </span>
      </div>
    </div>
  );
}
