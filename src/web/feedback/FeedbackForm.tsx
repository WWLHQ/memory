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
  error?: string;
  /** 父级刷新后递增：重新拉取真实记忆候选 */
  reloadKey?: number;
}

const DECAY_LABEL: Record<string, string> = { hot: '热', warm: '温', cold: '冷', archived: '归档' };
const MAX_OPTIONS = 200;

const ACTIONS: Array<{ id: FeedbackAction; label: string; note: string; delta: string; tone: string }> = [
  { id: 'confirm', label: '确认', note: '内容正确，可以继续使用', delta: '信任 +0.1', tone: '' },
  { id: 'reject', label: '拒绝', note: '不再使用这条记忆', delta: '信任 −0.05', tone: 'reject' },
  { id: 'disputed', label: '有争议', note: '与另一条说法冲突', delta: '转人工裁决', tone: 'dispute' },
];

export function FeedbackForm({ draft, onChange, onSubmit, onReset, error, reloadKey = 0 }: Props) {
  const [options, setOptions] = useState<MemoryOption[]>([]);
  const [query, setQuery] = useState('');
  const [loadError, setLoadError] = useState('');
  const [localReload, setLocalReload] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoadError('');
    void coreListMemoryOptions()
      .then((opts) => { if (alive) setOptions(opts); })
      .catch((e) => {
        if (!alive) return;
        setOptions([]);
        setLoadError(e instanceof Error ? e.message : String(e));
      });
    return () => { alive = false; };
  }, [reloadKey, localReload]);

  const selected = options.find((o) => o.id === draft.memory_id);
  const tenant = getTenant();
  const q = query.trim().toLowerCase();
  const matched = q
    ? options.filter((o) => o.id.toLowerCase().includes(q) || o.summary.toLowerCase().includes(q))
    : options;
  const limited = matched.slice(0, MAX_OPTIONS);
  const visible = selected && !limited.some((o) => o.id === selected.id) ? [selected, ...limited] : limited;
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
        <label className="field" htmlFor="f-memory-search">
          <span>搜索记忆</span>
          <input
            className="input"
            id="f-memory-search"
            data-testid="f-memory-search"
            value={query}
            placeholder="按 ID 或内容筛选"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>

        <label className="field mt8" htmlFor="f-memory">
          <span>选择记忆</span>
          <select
            className="select"
            id="f-memory"
            data-testid="f-memory"
            value={draft.memory_id}
            onChange={(e) => onChange({ ...draft, memory_id: e.target.value })}
          >
            <option value="">— 请选择 —</option>
            {visible.map((o) => <option key={o.id} value={o.id}>{o.id} · {o.summary}</option>)}
          </select>
          <span className="hint">
            {loadError ? '候选读取失败' : options.length === 0 ? '账本暂无记忆' : `共 ${options.length} 条 · 显示 ${visible.length} 条`}
            {!loadError && matched.length > MAX_OPTIONS ? `（仅前 ${MAX_OPTIONS} 条，请用搜索缩小）` : ''}
          </span>
        </label>

        {loadError && (
          <div className="notice bad mt8" data-testid="feedback-memory-error">
            <span className="ni">!</span><span>记忆候选读取失败：{loadError}</span>
            <button type="button" className="btn xs" style={{ marginLeft: 'auto' }} onClick={() => setLocalReload((n) => n + 1)}>重试</button>
          </div>
        )}

        <div className="memory-summary" data-testid="memory-summary">
          {selected ? (
            <>
              <b>{selected.summary}</b>
              <div className="meta">
                <span className="badge mono">{selected.id}</span>
                <span className="badge plain">{selected.project_id}</span>
                <span className="badge plain">{DECAY_LABEL[selected.decay_class] ?? selected.decay_class}</span>
                <span>版本 {selected.version}</span>
                <span>信任 {selected.confidence === null ? '未记录' : selected.confidence.toFixed(2)}</span>
                <span>近召回 {selected.recent_recalls} 次</span>
              </div>
            </>
          ) : (
            <span className="note">选择后显示摘要、项目、档位与版本。</span>
          )}
        </div>

        {error && <div className="notice bad mt8" data-testid="feedback-submit-error"><span className="ni">!</span><span>{error}</span></div>}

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
            <span>提交后转冲突裁决；裁决前不改信任分。</span>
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
          <span className="hint">拒绝时建议写明原因，便于归因。</span>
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
          <span className="mini" style={{ marginLeft: 'auto' }}><span data-testid="injected-ctx">身份来自登录态 · 禁手填</span> · 落审计，不改原文</span>
        </div>
      </div>
    </section>
  );
}