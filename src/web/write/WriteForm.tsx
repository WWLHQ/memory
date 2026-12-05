// 写入表单（按设计稿「写入页_设计稿_按功能重构」重建）：
// 内容卡 → 三列字段（类别/来源/项目）→ 会话与标签 → 质量门条 → 写入行。
// 字段语义与内核契约不变；提示数字全部实算，不抄设计稿样值；不注入演示内容或预置标签。
import { useState } from 'react';
import type { MemoryCategory, MemoryDraft, SourceKind } from './types.ts';
import { estimateTokens, needsRefine, suggestTagsFromContent, validateDraft } from './logic.ts';
import { checkL0ToL1Quality } from '../../core/memagent/qualityGate.ts';
import { MIN_MEANINGFUL_WITHOUT_FACTS, meaningfulLength } from '../../core/memagent/layerRules.ts';

const CATEGORIES: MemoryCategory[] = ['decision', 'pitfall', 'preference', 'fact', 'project', 'feedback'];
const SOURCES: SourceKind[] = ['conversation', 'api', 'mcp'];

const CATEGORY_LABEL: Record<MemoryCategory, string> = {
  decision: '决策', pitfall: '踩坑', preference: '偏好',
  fact: '事实', project: '项目', feedback: '反馈',
};
const SOURCE_LABEL: Record<SourceKind, string> = {
  conversation: '会话', api: '接口', mcp: 'MCP',
};
const SOURCE_BADGE: Record<SourceKind, string> = {
  conversation: '会话写入', api: '接口写入', mcp: 'MCP 写入',
};

export function WriteForm({
  draft,
  onChange,
  onSubmit,
  onClear,
}: {
  draft: MemoryDraft;
  onChange: (d: MemoryDraft) => void;
  onSubmit: () => void;
  onClear?: () => void;
}) {
  const [attempted, setAttempted] = useState(false);
  const v = validateDraft(draft);
  const refine = needsRefine(draft.content);
  const gate = checkL0ToL1Quality(draft.content);
  const meaningful = meaningfulLength(draft.content);

  const addTag = (t: string) => {
    if (!draft.tags.includes(t)) onChange({ ...draft, tags: [...draft.tags, t] });
  };
  const removeTag = (t: string) => onChange({ ...draft, tags: draft.tags.filter((x) => x !== t) });
  // 中文候选只在质量门已通过时提取，避免把日常短句切成噪声标签；英文技术词不受影响。
  const suggestions = suggestTagsFromContent(draft.content, draft.tags, 8, gate.ok);

  const gateHint = draft.content.trim().length === 0
    ? `有效字 ≥${MIN_MEANINGFUL_WITHOUT_FACTS} 或含硬事实/技术证据`
    : gate.ok
      ? meaningful < MIN_MEANINGFUL_WITHOUT_FACTS
        ? '含硬事实/具体技术信息 · 豁免字数门槛'
        : `有效字 ${meaningful} · 过质量门`
      : '将被质量门拦截 · 请补充可核对的事实或技术信息';

  return (
    <section className="card" data-testid="write-form">
      <div className="card-hd">
        <h2>内容</h2>
        <div className="right">
          <span className="badge info">{SOURCE_BADGE[draft.source]}</span>
          <span className="mini" data-testid="draft-stat">
            {draft.content.length} 字 · ≈ {estimateTokens(draft.content)} tokens
          </span>
        </div>
      </div>
      <div className="card-bd">
        <label className="field" htmlFor="f-content">
          <span className="sr-only">记忆内容</span>
          <textarea
            className="textarea content-area"
            id="f-content"
            data-testid="write-content"
            aria-label="记忆内容"
            maxLength={4000}
            spellCheck={false}
            value={draft.content}
            placeholder="写入要记忆的内容…"
            onChange={(e) => onChange({ ...draft, content: e.target.value })}
          />
          <span className="hint" data-testid="content-hint">{gateHint}</span>
        </label>
        {refine && (
          <p className="note mt8" data-testid="refine-hint">
            将清洗脱敏为 L1；未接入 LLM 时 L2–L6 暂不生成。
          </p>
        )}

        <div className="form-row three mt10">
          <label className="field" htmlFor="f-category">
            <span>类别</span>
            <select
              className="select"
              id="f-category"
              data-testid="f-category"
              value={draft.category}
              onChange={(e) => onChange({ ...draft, category: e.target.value as MemoryCategory })}
            >
              {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
            </select>
          </label>
          <label className="field" htmlFor="f-source">
            <span>来源</span>
            <select
              className="select"
              id="f-source"
              data-testid="f-source"
              value={draft.source}
              onChange={(e) => onChange({ ...draft, source: e.target.value as SourceKind })}
            >
              {SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
            </select>
          </label>
          <label className="field" htmlFor="f-project">
            <span>项目</span>
            <input
              className="input"
              id="f-project"
              data-testid="f-project"
              value={draft.project_id}
              placeholder="如 P1"
              onChange={(e) => onChange({ ...draft, project_id: e.target.value })}
            />
            <span className="hint">必填，可修改</span>
          </label>
        </div>

        <div className="form-row mt10">
          <label className="field" htmlFor="f-session">
            <span>会话</span>
            <input className="input mono" id="f-session" data-testid="f-session" value={draft.session_id || '未登录'} readOnly />
            <span className="hint">{draft.session_id ? '只读，继承当前会话' : '未登录，无当前会话'}</span>
          </label>
          <div className="field">
            <span>标签</span>
            <div className="tagpick">
              {draft.tags.map((t) => (
                <button type="button" className="tag on" key={t} title="点击移除" onClick={() => removeTag(t)}>
                  {t} <span className="x">×</span>
                </button>
              ))}
              {suggestions.map((t) => (
                <button type="button" className="tag" key={t} data-testid={`suggest-${t}`} onClick={() => addTag(t)}>
                  + {t}
                </button>
              ))}
            </div>
            <span className="hint">本地联想 · 点击采纳或移除</span>
          </div>
        </div>

        {suggestions.length === 0 && draft.tags.length === 0 && (
          <p className="note mt8" data-testid="tags-empty">输入技术内容后，候选标签会出现在这里（本地提取，点击采纳）。</p>
        )}

        {attempted && v.errors.length > 0 && (
          <div className="notice bad mt10" data-testid="form-errors">
            <span className="ni">!</span>
            <span>{v.errors.join('；')}</span>
          </div>
        )}

        <div className="quality-strip mt10">
          <span>质量门 <b>{gate.ok ? '通过' : '待补充'}</b></span>
          <span>脱敏 <b>自动</b></span>
          <span>写入路径 <b>L0 → L1</b></span>
          <span>深层精炼 <b>{refine ? '待精炼' : '未触发'}</b></span>
        </div>

        <div className="row mt10">
          <button type="button" className="btn primary" data-testid="submit" onClick={() => { setAttempted(true); if (v.ok) onSubmit(); }}>
            写入记忆
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setAttempted(false);
              if (onClear) onClear();
              else onChange({ ...draft, content: '', tags: [] });
            }}
          >
            清空
          </button>
          <span className="mini" style={{ marginLeft: 'auto' }}>写入后立即返回回执</span>
        </div>
      </div>
    </section>
  );
}