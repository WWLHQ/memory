// REQ-011 T3 过滤区（§2.1 六维）：字段竖排 + 级别分段 + 动作分组弹层。
// 搜索 / 级别 / 端 / 时间窗 / 动作多选 / 仅异常 / 重置；真实动作全部可筛。
import { useEffect, useRef, useState } from 'react';
import type { LogAction, LogFilter, LogForm } from './types.ts';
import { ACTION_GROUPS, ACTION_LABEL, FORM_LABEL } from './labels.ts';

interface Props {
  filter: LogFilter;
  onChange: (f: LogFilter) => void;
  onReset?: () => void;
  count: number;
}

const LEVELS: { value: LogFilter['level']; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'info', label: '信息' },
  { value: 'warn', label: '警告' },
  { value: 'error', label: '错误' },
];
const FORMS: LogForm[] = ['desktop', 'web', 'mobile', 'mac', 'linux', 'cli', 'collector', 'unknown'];

export function LogFilterBar({ filter, onChange, onReset, count }: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const toggleAction = (a: string) => {
    const actions = filter.actions.includes(a as LogAction)
      ? filter.actions.filter((x) => x !== a)
      : [...filter.actions, a as LogAction];
    onChange({ ...filter, actions });
  };

  return (
    <div className="cx-panel lf-panel" data-testid="log-filter">
      <div className="lf-toolbar">
        <label className="lf-field lf-search">
          <span>搜索</span>
          <span className="lf-input-wrap">
            <span className="lf-ico" aria-hidden="true">⌕</span>
            <input
              className="cx-input" data-testid="lf-kw" placeholder="消息 / 请求 ID / Agent"
              value={filter.keyword}
              onChange={(e) => onChange({ ...filter, keyword: e.target.value })}
            />
          </span>
        </label>

        <div className="lf-field lf-level">
          <span>级别</span>
          <div className="lf-seg" data-testid="lf-level" role="group" aria-label="级别">
            {LEVELS.map((l) => (
              <button
                key={l.value} type="button" data-testid={`lf-level-${l.value}`}
                className={`${filter.level === l.value ? 'on' : ''}${l.value === 'error' ? ' err' : ''}`}
                aria-pressed={filter.level === l.value}
                onClick={() => onChange({ ...filter, level: l.value })}
              >
                {l.label}
              </button>
            ))}
          </div>
        </div>

        <label className="lf-field">
          <span>端</span>
          <select className="cx-select" data-testid="lf-form" value={filter.form}
            onChange={(e) => onChange({ ...filter, form: e.target.value as LogFilter['form'] })}>
            <option value="all">全部</option>
            {FORMS.map((f) => <option key={f} value={f}>{FORM_LABEL[f]}</option>)}
          </select>
        </label>

        <label className="lf-field">
          <span>时间窗</span>
          <select className="cx-select" data-testid="lf-window" value={filter.window}
            onChange={(e) => onChange({ ...filter, window: e.target.value as LogFilter['window'] })}>
            <option value="5min">近 5 分钟</option>
            <option value="1h">近 1 小时</option>
            <option value="24h">近 24 小时</option>
            <option value="7d">近 7 天</option>
          </select>
        </label>

        <div className="lf-field lf-act-wrap" ref={wrapRef}>
          <span>动作</span>
          <button
            type="button" className="lf-act-btn" data-testid="lf-actions"
            aria-expanded={open} onClick={() => setOpen((v) => !v)}
          >
            <span>{filter.actions.length ? `已选 ${filter.actions.length}` : '全部'}</span>
            <span className="caret" aria-hidden="true">▾</span>
          </button>
          {open && (
            <div className="lf-act-pop" role="group" aria-label="动作">
              {ACTION_GROUPS.map((g) => (
                <div className="lf-act-group" key={g.name}>
                  <h4>{g.name}</h4>
                  <div className="lf-act-grid">
                    {g.items.map((a) => (
                      <label key={a}>
                        <input type="checkbox" checked={filter.actions.includes(a as LogAction)} onChange={() => toggleAction(a)} />
                        <span>{ACTION_LABEL[a] ?? a}</span>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <label className="lf-check">
          <input type="checkbox" data-testid="lf-abnormal" checked={filter.onlyAbnormal}
            onChange={(e) => onChange({ ...filter, onlyAbnormal: e.target.checked })} />
          仅异常
        </label>

        {onReset && <button type="button" className="lf-reset" onClick={onReset}>重置</button>}
        <span className="lf-sr" data-testid="log-count">命中 <b>{count}</b> 条</span>
      </div>
    </div>
  );
}
