// REQ-011 T3 过滤区（§2.1 六维）· 批次 E 按设计稿收成一条紧凑工具栏。
// 搜索 / 级别 / 端 / 时间窗 / 动作多选 / 仅异常 / 重置；动作多选收进下拉，不再铺满一屏。
import type { LogAction, LogFilter, LogForm, LogLevel } from './types.ts';
import { ACTION_LABEL, FORM_LABEL } from './labels.ts';

interface Props {
  filter: LogFilter;
  onChange: (f: LogFilter) => void;
  onReset?: () => void;
  count: number;
}

const LEVELS: LogLevel[] = ['info', 'warn', 'error'];
const FORMS: LogForm[] = ['desktop', 'web', 'mobile', 'mac', 'linux', 'cli'];
const ACTIONS: LogAction[] = [
  'recall', 'write', 'graft', 'gc', 'sync_up', 'sync_down', 'sync_fail', 'sync_reconcile',
  'conflict_resolve', 'llm_proxy', 'llm_fallback', 'l0_view', 'l0_auth_request', 'l0_auth_grant',
  'l0_auth_revoke', 'security_change', 'login', 'team_assign',
];

export function LogFilterBar({ filter, onChange, onReset, count }: Props) {
  const toggleAction = (a: LogAction) => {
    const actions = filter.actions.includes(a) ? filter.actions.filter((x) => x !== a) : [...filter.actions, a];
    onChange({ ...filter, actions });
  };
  return (
    <div className="cx-panel lf-panel" data-testid="log-filter">
      <div className="lf-toolbar">
        <div className="lf-search">
          <span className="lf-ico" aria-hidden="true">⌕</span>
          <input
            className="cx-input" data-testid="lf-kw" placeholder="搜索 request_id / 消息 / Agent"
            value={filter.keyword}
            onChange={(e) => onChange({ ...filter, keyword: e.target.value })}
          />
        </div>
        <label className="lf-field">
          <span>级别</span>
          <select className="cx-select" data-testid="lf-level" value={filter.level}
            onChange={(e) => onChange({ ...filter, level: e.target.value as LogFilter['level'] })}>
            <option value="all">全部</option>
            {LEVELS.map((l) => <option key={l} value={l}>{l === 'info' ? '信息' : l === 'warn' ? '警告' : '错误'}</option>)}
          </select>
        </label>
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
        <details className="lf-actions" data-testid="lf-actions">
          <summary>动作 {filter.actions.length > 0 ? `(${filter.actions.length})` : '全部'}<span aria-hidden="true">▾</span></summary>
          <div className="lf-action-list">
            {ACTIONS.map((a) => (
              <label key={a}>
                <input type="checkbox" checked={filter.actions.includes(a)} onChange={() => toggleAction(a)} />
                {ACTION_LABEL[a]}
              </label>
            ))}
          </div>
        </details>
        <label className="lf-check">
          <input type="checkbox" data-testid="lf-abnormal" checked={filter.onlyAbnormal}
            onChange={(e) => onChange({ ...filter, onlyAbnormal: e.target.checked })} />
          仅异常
        </label>
        <span className="lf-count" data-testid="log-count">命中 <b>{count}</b> 条</span>
        {onReset && <button type="button" className="cx-btn lf-reset" onClick={onReset}>重置</button>}
      </div>
    </div>
  );
}