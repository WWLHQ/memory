// 记忆反馈表单（按设计稿重建）：选择记忆 → 判断卡 → 星级 → 原因 → 提交。
// 候选与记忆摘要来自真实账本；不预置评分、不允许空评论。
import { useEffect, useState } from 'react';
import type { FeedbackDraft, FeedbackAction } from './types.ts';
import { getTenant } from '../kernel.ts';
import { coreListMemoryOptions, type MemoryOption } from './coreFeedback.ts';

interface Props {
  draft: FeedbackDraft;
  onChange: (next: FeedbackDraft) => void;
  onSubmit: () => void;
  onReset?: () => void;
}

const ACTIONS: Array<{ id: FeedbackAction; label: string; note: string; delta: string; tone: string }> = [
  { id: 'confirm', label: '确认', note: '内容正确，可以继续使用', delta: '信任 +0.1', tone: '' },
  { id: 'reject', label: '拒绝', note: '不再使用这条记忆', delta: '信任 −0.05', tone: 'reject' },
  { id: 'disputed', label: '有争议', note: '与另一条说法冲突', delta: '转人工裁决', tone: 'dispute' },
];

export function FeedbackForm({ draft, onChange, onSubmit, onReset }: Props) {
  const [options, setOptions] = useState<MemoryOption[]>([]);

  useEffect(() => {
    let alive = true;
    void coreListMemoryOptions()
      .then((opts) => { if (alive) setOptions(opts); })
      .catch(() => { if (alive) setOptions([]); });
    return () => { alive = false; };
  }, []);

  const selected = options.find((o) => o.id === draft.memory_id);
  const tenant = getTenant();
  return (
    <section className="card" data-testid="feedback-form">
      <div className="card-hd">
        <h2>给一条记忆反馈</h2>
        <div className="right">
          <span className="badge info">显式反馈</span>
          <span className="mini">必填：记忆、判断、评分、原因</span>
        </div>
      </div>
      <div className="card-bd">
        <label className="field" htmlFor="f-memory">
          <span>选择记忆</span>
          <select
            className="select"
            id="f-memory"
            data-testid="f-memory"
            value={draft.memory_id}
            onChange={(e) => onChange({ ...draft, memory_id: e.target.value })}
          >
            <option value="">— 请选择 —</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.id} · {o.summary}</option>)}
          </select>
        </label>

        <div className="memory-summary" data-testid="memory-summary">
          {selected ? (
            <>
              <b>{selected.summary}</b>
              <div className="meta">
                <span className="badge mono">{selected.id}</span>
                <span className="sep" />
                <span>摘要与来源以账本为准</span>
              </div>
            </>
          ) : (
            <span className="note">选择一条记忆后，这里显示账本中的真实摘要与来源。</span>
          )}
        </div>

        <div className="field mt10">
          <span>判断</span>
          <div className="action-cards" data-testid="action-group">
            {ACTIONS.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`action ${a.tone}${draft.action === a.id ? ' on' : ''}`}
                data-testid={`action-${a.id}`}
                aria-pressed={draft.action === a.id}
                onClick={() => onChange({ ...draft, action: a.id })}
              >
                <b>{a.label}</b>
                <span>{a.note}</span>
                <em>{a.delta}</em>
              </button>
            ))}
          </div>
        </div>
        {draft.action === 'disputed' && (
          <div className="notice warn mt8" data-testid="disputed-hint">
            <span className="ni">!</span>
            <span>提交后会挂起一条冲突记录，进入冲突裁决；在裁决前不会改变信任分。</span>
          </div>
        )}

        <div className="field mt10">
          <span>评分</span>
          <div className="stars" data-testid="rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                className={`star${n <= draft.rating ? ' on' : ''}`}
                data-testid={`star-${n}`}
                aria-label={`${n} 星`}
                aria-pressed={n <= draft.rating}
                onClick={() => onChange({ ...draft, rating: n })}
              >
                ★
              </button>
            ))}
            <span className="lbl" data-testid="rating-text">{draft.rating > 0 ? `${draft.rating}/5` : '未评分'}</span>
          </div>
        </div>

        <label className="field mt10" htmlFor="f-comment">
          <span>原因</span>
          <textarea
            className="textarea"
            id="f-comment"
            data-testid="f-comment"
            rows={3}
            maxLength={500}
            value={draft.comment}
            placeholder="写清楚为什么确认、拒绝或有争议；会写入审计。"
            onChange={(e) => onChange({ ...draft, comment: e.target.value })}
          />
          <span className="hint">不允许空评论；拒绝时尤其需要原因，便于后续归因。</span>
        </label>

        <span className="sr-only" data-testid="ctx-user">{tenant.user_id}</span>
        <span className="sr-only" data-testid="ctx-enterprise">{tenant.enterprise_id}</span>

        <div className="row mt10">
          <button type="button" className="btn primary" data-testid="fb-submit" onClick={onSubmit}>提交反馈</button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              if (onReset) onReset();
              else onChange({ memory_id: '', action: 'confirm', rating: 0, comment: '' });
            }}
          >
            重置
          </button>
          <span className="mini" style={{ marginLeft: 'auto' }}><span data-testid="injected-ctx">身份来自登录态 · 禁手填</span> · 提交后立即落审计，不改原文</span>
        </div>
      </div>
    </section>
  );
}